import {
    advanceTime,
    after,
    animationFrame,
    expect,
    freezeTime,
    globals,
    mockLocation,
    test,
    waitUntil,
} from "@odoo/hoot";
import { App, effect, EventBus, Resource } from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { CRYPTO_ALGO, Crypto, unwrapQueueKey } from "@web/core/crypto";
import { ConnectionLostError, RPCError, rpc, rpcBus } from "@web/core/network/rpc";
import { openOfflineJournal, retireOfflineShell } from "@web/core/offline/offline_journal";
import { OfflinePlugin, OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import {
    endOfflineOwner,
    getOfflineJournal,
    prepareQueueKey,
    registerOnlineOwner,
    retainOfflineMenuScope,
} from "@web/core/offline/offline_scope";
import { Registry, registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { IndexedDB, _OriginalIndexedDB as NativeIndexedDB } from "@web/core/utils/indexed_db";
import { session } from "@web/session";
import { WebClient } from "@web/webclient/webclient";
import {
    contains,
    defineModels,
    destroyApp,
    fields,
    getService,
    makeMockServer,
    makeTestApp,
    models,
    mountView,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";

const HANDLER = "keyed_queue_test";
const MODEL = "crm.lead";
const GUARD = "/crm/offline/call_kw/crm.lead/web_save";
const READ = "/keyed-queue-test/read";
const SESSION_INFO = "/web/session/get_session_info";
const READY = "/crm/offline/ready";
const PING = "/web/webclient/version_info";
const SESSION_EXPIRED = "odoo.http.session.SessionExpiredException";
const BASELINE = "/web/dataset/call_kw";
const ERROR_PREFIX = "odoo.addons.crm.controllers.offline.";
const SYSTRAY = ".o_menu_systray .o_offline_systray";
const LEGACY_TABLE = OfflinePlugin.ORM_SYNC_TABLE_NAME;
const TEST_WRAP_KEY = "42".repeat(32);

const handler = {
    legacyExcludedModels: [MODEL],
    prepare({ target, label, creates = false, dependency }) {
        return {
            creates,
            dependency,
            request: {
                url: GUARD,
                params: {
                    model: MODEL,
                    method: "web_save",
                    args: [creates ? [] : [target], { name: label }],
                    kwargs: {
                        context: { ...user.context, default_team_id: 2 },
                        specification: { id: {} },
                        next_id: 90,
                    },
                },
            },
        };
    },
    rewriteDependency(value, _placeholder, id) {
        const { request } = value;
        const { params } = request;
        return {
            ...value,
            request: { ...request, params: { ...params, args: [[id], params.args[1]] } },
        };
    },
    classify({ entry, error, result }) {
        switch (error?.exceptionName) {
            case `${ERROR_PREFIX}OfflineGuardUnavailable`:
                return { state: "unavailable", reason: error.data.message };
            case `${ERROR_PREFIX}OfflineOwnerMismatch`:
                return { state: "paused", reason: "owner_mismatch" };
            case `${ERROR_PREFIX}OfflineOperationRefused`:
                return { state: "retired", reason: "stale" };
        }
        if (error) {
            return { state: "rejected", reason: "refused", businessError: error };
        }
        return entry.creates
            ? { state: "retired", resId: result.offline_applied?.res_ids.id ?? result[0].id }
            : { state: "retired" };
    },
    reason: () => "Odoo refused this change.",
    intakeReason: (code) =>
        ({
            not_ready: "The server can't receive offline changes yet.",
            storage_failed: "This change could not be saved on this device. It was not sent.",
        }[code]),
};

function registerHandler() {
    const handlers = registry.category("offline_handlers");
    const unregister = () => handlers.remove(HANDLER);
    handlers.add(HANDLER, handler);
    handlers.entries = null;
    after(unregister);
    return unregister;
}

function nativeStorage(databases) {
    const nativeCrypto = Object.getOwnPropertyDescriptor(globals, "crypto").get.call(window);
    const namespace = `hoot-keyed-${nativeCrypto.randomUUID()}`;
    const factory = window.indexedDB;
    const open = factory.open.bind(factory);
    const remove = factory.deleteDatabase.bind(factory);
    const name = (database) =>
        databases.includes(database) ? `${namespace}-${database}` : database;
    patchWithCleanup(browser, {
        get crypto() {
            return nativeCrypto;
        },
    });
    patchWithCleanup(factory, {
        open(database, ...args) {
            return open(name(database), ...args);
        },
        deleteDatabase(database) {
            return remove(name(database));
        },
    });
    after(async () => {
        for (const database of databases) {
            const request = remove(name(database));
            await new Promise((resolve, reject) => {
                request.onsuccess = resolve;
                request.onerror = () => reject(request.error);
                request.onblocked = () => reject(new Error("Test database still open"));
            });
        }
    });
    return { name, namespace };
}

function scopedLocks(namespace) {
    const nativeNavigator = Object.getOwnPropertyDescriptor(globals, "navigator").get.call(window);
    const locks = nativeNavigator.locks;
    const prefix = `${namespace}:`;
    const local = (entries) =>
        entries
            .filter(({ name }) => name.startsWith(prefix))
            .map((entry) => ({ ...entry, name: entry.name.slice(prefix.length) }));
    patchWithCleanup(browser.navigator.locks, {
        request(name, ...args) {
            return locks.request(prefix + name, ...args);
        },
        async query() {
            const { held, pending } = await locks.query();
            return { held: local(held), pending: local(pending) };
        },
    });
    return browser.navigator.locks;
}

function setupWire(routes, onRequestReceived) {
    const requests = [];
    let requestArrived = Promise.withResolvers();
    const sent = new Map();
    const received = new Map();
    const aborts = [];
    const onRequest = ({ detail }) => {
        if (routes.includes(detail.url)) {
            sent.set(detail.data.id, detail);
        }
    };
    const onResponse = ({ detail }) => {
        if (sent.has(detail.data.id)) {
            received.set(detail.data.id, detail);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", onRequest);
    rpcBus.addEventListener("RPC:RESPONSE", onResponse);
    patchWithCleanup(browser.XMLHttpRequest.prototype, {
        abort() {
            aborts.push(this);
            return super.abort();
        },
    });
    onRpc(
        routes,
        async (request) => {
            const body = await request.json();
            const url = new URL(request.url).pathname;
            const deferred = Promise.withResolvers();
            const raw = (text, status) => deferred.resolve(new Response(text, { status }));
            const reply = (data) =>
                deferred.resolve(
                    new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...data }), {
                        headers: { "Content-Type": "application/json; charset=utf-8" },
                    })
                );
            const call = {
                body,
                url,
                method: request.method,
                sentAt: Date.now(),
                request: sent.get(body.id),
                raw,
                disconnect: () => deferred.reject(new TypeError("Failed to fetch")),
                succeed: (result) => reply({ result }),
                fail: (name, message) =>
                    reply({ error: { code: 200, message, data: { name, message } } }),
            };
            requests.push(call);
            requestArrived.resolve();
            requestArrived = Promise.withResolvers();
            onRequestReceived?.(call);
            return deferred.promise;
        },
        { pure: true }
    );
    after(() => {
        rpcBus.removeEventListener("RPC:REQUEST", onRequest);
        rpcBus.removeEventListener("RPC:RESPONSE", onResponse);
        for (const call of requests) {
            call.succeed(false);
        }
    });
    const taken = new Set();
    return {
        requests,
        received,
        aborts,
        async at(index) {
            while (!requests[index]) {
                await requestArrived.promise;
            }
            return requests[index];
        },
        async take(...urls) {
            let call;
            while (!(call = requests.find((call) => urls.includes(call.url) && !taken.has(call)))) {
                await requestArrived.promise;
            }
            taken.add(call);
            return call;
        },
    };
}

function configure(plugin, readiness, prepareKey = () => prepareQueueKey(TEST_WRAP_KEY)) {
    plugin.configureKeyed(HANDLER, {
        readinessRoute: READY,
        async revalidate() {
            const xhr = new browser.XMLHttpRequest();
            const result = await rpc(READY, {}, { silent: true, xhr }).catch((error) => {
                if (xhr.status !== 404) {
                    throw error;
                }
                return {};
            });
            const { ready, registry_hash: registryHash, v } = result;
            return { ready, registryHash, v };
        },
        prepareQueueKey: prepareKey,
        renewQueueKey: prepareKey,
        onResponse: ({ data }) => readiness?.responses.push(data.id),
    });
}

function sessionInfo(registryHash) {
    return {
        db: session.db,
        uid: user.userId,
        is_internal_user: true,
        registry_hash: registryHash,
        user_companies: {
            allowed_companies: Object.fromEntries(
                serverState.companies.map((company) => [company.id, company])
            ),
            current_company: serverState.companies[0].id,
        },
    };
}

async function disconnectAfterDrain({ plugin, busy, locks, prepareKey }) {
    await locks.request("offline-keyed-send", () => {});
    expect(browser.localStorage.getItem(busy)).toBe(null);
    expect(await prepareKey()).toBeInstanceOf(CryptoKey);
    plugin.setOffline(true);
}

function inspect(call) {
    const { body, request } = call;
    expect(call.method).toBe("POST");
    expect(request.data).toEqual(body);
    expect(request.url).toBe(GUARD);
    expect(Object.keys(request.settings).sort()).toEqual(["silent", "xhr"]);
    expect(request.settings.silent).toBe(true);
    expect(request.settings.xhr).toBeInstanceOf(browser.XMLHttpRequest);
    return body.params.offline;
}

async function turn(plugin, rpcCall) {
    const revision = plugin.keyedRevision();
    const changed = Promise.withResolvers();
    const dispose = effect(() => {
        if (plugin.keyedRevision() > revision) {
            changed.resolve();
        }
    });
    after(dispose);
    try {
        rpcCall();
        await changed.promise;
    } finally {
        dispose();
    }
}

function observeKeyedReplies(plugin) {
    const replies = new Map();
    patchWithCleanup(plugin, {
        async _receiveKeyed(attempt, ...args) {
            try {
                await super._receiveKeyed(attempt, ...args);
                replies.get(attempt.rpcId)?.resolve();
            } catch (error) {
                replies.get(attempt.rpcId)?.reject(error);
                throw error;
            }
        },
    });
    return async (call, reply) => {
        const { id } = call.body;
        const response = Promise.withResolvers();
        replies.set(id, response);
        try {
            reply();
            await response.promise;
        } finally {
            replies.delete(id);
        }
    };
}

function seedRow(model, label, timeStamp) {
    return {
        model,
        method: "web_save",
        args: [[], { name: label }],
        kwargs: { context: { default_team_id: 2 }, specification: {} },
        extras: { timeStamp, displayName: label, changes: { name: label } },
    };
}

test("The legacy queue hides claimed rows and sends other models in timestamp order", async () => {
    serverState.db = "";
    const { namespace } = nativeStorage(["offline"]);
    scopedLocks(namespace);
    registerHandler();
    const older = seedRow("lead", "First change", 10);
    const newer = seedRow("res.partner", "Second change", 20);
    older.args[1].nested = { model: MODEL };
    older.args[1].note = `Literal text: "model": "${MODEL}"`;
    const excluded = seedRow(MODEL, "Claimed change", 0);
    const { model, ...payload } = excluded;
    const rows = {
        "opaque-a": JSON.stringify(newer),
        "opaque-b": JSON.stringify(excluded),
        "opaque-c": JSON.stringify(older),
        "opaque-d": JSON.stringify({ ...payload, model }).replace(
            /"model":"crm\.lead"}$/,
            String.raw`"mo\u0064el" : "crm\u002Elead" }`
        ),
    };
    const claimedRows = [rows["opaque-b"], rows["opaque-d"]];
    const entries = Object.entries(rows).map(([key, value]) => ({ key, value }));
    const version = session.registry_hash + CRYPTO_ALGO;
    const db = new NativeIndexedDB("offline", version);
    await db.write(LEGACY_TABLE, entries);
    const parsed = [];
    patchWithCleanup(JSON, {
        parse(text, ...args) {
            const entry = entries.find(({ value }) => value === text);
            if (entry) {
                parsed.push(entry.key);
            }
            return super.parse(text, ...args);
        },
    });
    patchWithCleanup(OfflinePlugin.prototype, {
        setup() {
            this._idb = db;
            return super.setup();
        },
    });
    const routes = [older, newer, excluded].map(
        ({ model, method }) => `${BASELINE}/${model}/${method}`
    );
    const wire = setupWire(routes);
    onRpc("/web/webclient/version_info", () => true);
    freezeTime();
    const started = Promise.withResolvers();
    patchWithCleanup(browser, {
        setTimeout(fn, timeout, ...args) {
            const timer = super.setTimeout(fn, timeout, ...args);
            if (timeout === 3000) {
                started.resolve();
            }
            return timer;
        },
    });
    await mountWithCleanup(WebClient);
    const plugin = getService(OfflinePlugin);
    await started.promise;
    expect(parsed.sort()).toEqual(["opaque-a", "opaque-c"]);
    expect(Object.keys(plugin._ormToSync()).sort()).toEqual(["opaque-a", "opaque-c"]);
    expect(() => {
        plugin.scheduleORM(MODEL, "web_save", [], {}, { extras: {} });
        expect.step("local write");
    }).toThrow(OfflineUnavailableError);
    expect.verifySteps([]);

    await contains(SYSTRAY).click();
    expect(".o_offline_systray_content .o-dropdown-item").toHaveCount(2);
    expect(".o_offline_systray_content span:contains(Claimed change)").toHaveCount(0);
    await advanceTime(2999);
    expect(wire.requests).toEqual([]);
    await advanceTime(1);
    const first = await wire.take(...routes);
    expect(first.url).toBe(routes[0]);
    expect(first.body.params).toEqual({
        model: older.model,
        method: older.method,
        args: older.args,
        kwargs: { ...older.kwargs, context: { ...user.context, ...older.kwargs.context } },
    });
    first.fail("odoo.exceptions.UserError", "Cannot save this contact");
    await waitUntil(() => plugin._ormToSync()["opaque-c"].value.extras.error);
    await advanceTime(999);
    expect(wire.requests).toHaveLength(1);
    await advanceTime(1);
    const second = await wire.take(...routes);
    expect(second.url).toBe(routes[1]);
    expect(second.body.params).toEqual({
        model: newer.model,
        method: newer.method,
        args: newer.args,
        kwargs: { ...newer.kwargs, context: { ...user.context, ...newer.kwargs.context } },
    });
    expect(second.sentAt - first.sentAt).toBe(1000);
    second.succeed([{ id: 8 }]);
    await waitUntil(() => !plugin.syncingORM());
    const fresh = new NativeIndexedDB("offline", version);
    const backed = new Map(
        (await fresh.getAllEntries(LEGACY_TABLE)).map(({ key, value }) => [key, value])
    );
    expect(parsed.filter((key) => claimedRows.includes(rows[key]))).toHaveLength(0);
    expect([backed.get("opaque-b"), backed.get("opaque-d")]).toEqual(claimedRows);
    expect(JSON.parse(backed.get("opaque-c")).extras.error).toBe(
        "odoo.exceptions.UserError - Cannot save this contact"
    );
    expect(backed.has("opaque-a")).toBe(false);
    expect(wire.requests.map(({ url }) => url)).toEqual(routes.slice(0, 2));

    await contains(".o_offline_systray_content button[data-icon='delete']").click();
    await contains(".modal-footer button:contains(Discard)").click();
    expect(await fresh.getAllKeys(LEGACY_TABLE)).toEqual(["opaque-b", "opaque-d"]);
    await animationFrame();
    expect(SYSTRAY).toHaveCount(0);
});

test("Saving a generic form offline warns once and keeps the claimed model draft", async () => {
    class CrmLead extends models.Model {
        _name = MODEL;
        name = fields.Char({ required: true });
    }
    defineModels([CrmLead]);
    serverState.db = "";
    registerHandler();
    freezeTime();
    const fail = () => new Response("", { status: 502 });
    onRpc(PING, fail, { pure: true });
    onRpc(`${BASELINE}/${MODEL}/web_save`, fail, { pure: true });
    onRpc(GUARD, () => expect.step("guarded write"), { pure: true });
    await mountView({ resModel: MODEL, type: "form", arch: `<form><field name="name"/></form>` });
    const name = ".o_field_widget[name=name] input";
    const save = ".o_form_button_save";
    const message = "This change needs a connection. It was not saved.";
    await contains(name).edit("Valid unsaved opportunity");
    await expect(rpc(PING)).rejects.toThrow(ConnectionLostError);
    const plugin = getService(OfflinePlugin);
    expect(plugin.isOffline()).toBe(true);

    expect.errors(1);
    await contains(save).click();
    await animationFrame();
    expect.verifyErrors([`Error: ${message}`]);
    expect(".o_notification[role=alert]").toHaveCount(1);
    expect(".o_notification_content").toHaveText(message);
    expect(".o_dialog").toHaveCount(0);
    expect(name).toHaveValue("Valid unsaved opportunity");
    expect(save).toBeEnabled();
    expect(".o_form_button_cancel").toBeEnabled();
    expect(plugin._ormToSync()).toEqual({});
    expect(await plugin._idb.getAllKeys(LEGACY_TABLE)).toEqual([]);
    expect.verifySteps([]);
});

test("A lost reply to a generic form save warns without queuing or committing the draft", async () => {
    class CrmLead extends models.Model {
        _name = MODEL;
        name = fields.Char({ required: true });
        _records = [{ id: 1, name: "Original opportunity" }];
    }
    defineModels([CrmLead]);
    const { namespace } = nativeStorage(["offline_queue"]);
    const locks = scopedLocks(namespace);
    patchWithCleanup(session, { browser_cache_secret: "31".repeat(32) });
    registerHandler();
    freezeTime();
    const baseline = `${BASELINE}/${MODEL}/web_save`;
    const wire = setupWire([baseline, GUARD]);
    after(retainOfflineMenuScope());
    let reachable = false;
    onRpc(PING, () => reachable || new Response("", { status: 502 }));
    await mountView({
        resModel: MODEL,
        resId: 1,
        type: "form",
        arch: `<form><field name="name"/></form>`,
    });
    const owner = await registerOnlineOwner();
    const journal = await getOfflineJournal();
    const plugin = getService(OfflinePlugin);
    const name = ".o_field_widget[name=name] input";
    const save = ".o_form_button_save";
    const draft = "Edited opportunity";
    const unconfirmed =
        "The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.";
    const unsent = "This change needs a connection. It was not saved.";

    await contains(name).edit(draft);
    expect(plugin.isOffline()).toBe(false);
    expect.errors(2);
    await contains(save).click();
    const request = await wire.take(baseline, GUARD);
    expect(request.url).toBe(baseline);
    expect(request.body.params.args).toEqual([[1], { name: draft }]);
    expect(Object.hasOwn(request.body.params, "offline")).toBe(false);

    await plugin.checkConnection();
    expect(plugin.isOffline()).toBe(true);
    request.disconnect();
    await animationFrame();
    expect(wire.received.get(request.body.id)?.error).toBeInstanceOf(ConnectionLostError);
    expect(".o_notification_content").toHaveText(unconfirmed);
    expect(name).toHaveValue(draft);
    expect(save).toBeEnabled();

    await contains(save).click();
    await animationFrame();
    expect.verifyErrors([`Error: ${unconfirmed}`, `Error: ${unsent}`]);
    expect(".o_notification_content").toHaveCount(2);
    expect(".o_dialog").toHaveCount(0);
    expect(name).toHaveValue(draft);
    reachable = true;
    await plugin.checkConnection();
    expect(plugin.isOffline()).toBe(false);
    await locks.request("db-sync", () => {});
    expect(wire.requests.map(({ url }) => url)).toEqual([baseline]);
    expect(plugin._ormToSync()).toEqual({});
    expect(await plugin._idb.getAllKeys(LEGACY_TABLE)).toEqual([]);
    expect(await journal.list(owner)).toEqual([]);
    await contains(".o_form_button_cancel").click();
    expect(name).toHaveValue("Original opportunity");
});

test("An unavailable legacy queue read rejects without publishing a list", async () => {
    freezeTime();
    await makeTestApp();
    const plugin = getService(OfflinePlugin);
    await plugin._updateScheduledORMList();
    plugin.scheduleORM("res.partner", "web_save", [[], { name: "Pending" }], {}, { extras: {} });
    expect(plugin.hasScheduledCalls).toBe(true);

    patchWithCleanup(plugin._idb, { getAllEntries: () => Promise.resolve(undefined) });
    await expect(plugin._updateScheduledORMList()).rejects.toThrow(TypeError);
    expect(plugin.hasScheduledCalls).toBe(true);
});

for (const destroyBeforeRead of [true, false]) {
    const phase = destroyBeforeRead ? "during the queue read" : "during the startup delay";
    test(`Destroying the app ${phase} skips legacy queue sync`, async () => {
        freezeTime();
        const rows = Promise.withResolvers();
        patchWithCleanup(OfflinePlugin.prototype, {
            setup() {
                patchWithCleanup(this._idb, { getAllEntries: () => rows.promise });
                return super.setup();
            },
            _syncORM() {
                expect.step("legacy queue sync");
            },
        });
        const app = await makeTestApp();
        const plugin = getService(OfflinePlugin);
        if (destroyBeforeRead) {
            destroyApp(app);
        }

        rows.resolve([
            { key: "pending", value: JSON.stringify(seedRow("res.partner", "Pending", 1)) },
        ]);
        await animationFrame();
        expect(plugin.hasScheduledCalls).toBe(!destroyBeforeRead);
        if (!destroyBeforeRead) {
            destroyApp(app);
        }

        await advanceTime(3000);
        expect.verifySteps([]);
    });
}

function mockLegacyLists(...lists) {
    patchWithCleanup(IndexedDB.prototype, {
        getAllEntries(table) {
            if (this.name === "offline" && table === LEGACY_TABLE && lists.length) {
                expect.step("read legacy list");
                return Promise.resolve(lists.shift());
            }
            return super.getAllEntries(table);
        },
    });
}

for (const [phase, result] of [
    ["an unavailable startup read", undefined],
    [
        "a populated startup read",
        [{ key: "legacy", value: JSON.stringify(seedRow("res.partner", "Pending", 10)) }],
    ],
    ["the startup delay", []],
]) {
    test(`The legacy queue does not start replay after teardown during ${phase}`, async () => {
        serverState.db = "";
        freezeTime();
        const list = Promise.withResolvers();
        mockLegacyLists(list.promise);
        patchWithCleanup(navigator.locks, {
            request(name, ...args) {
                if (name === "db-sync") {
                    expect.step("request legacy lock");
                    return Promise.resolve();
                }
                return super.request(name, ...args);
            },
        });

        const app = await makeTestApp();
        const plugin = getService(OfflinePlugin);
        if (phase === "the startup delay") {
            list.resolve(result);
            await animationFrame();
        }
        destroyApp(app);
        list.resolve(result);
        await animationFrame();
        await advanceTime(3000);

        expect(plugin._ormToSync()).toEqual({});
        expect.verifySteps(["read legacy list"]);
    });
}

test("The legacy queue does not publish a replay list received after teardown", async () => {
    serverState.db = "";
    const locks = scopedLocks("legacy-replay-after-teardown");
    freezeTime();
    const list = Promise.withResolvers();
    mockLegacyLists([], list.promise);
    onRpc("res.partner", "web_save", () => {
        expect.step("send legacy row");
        return true;
    });
    const app = await makeTestApp();
    const plugin = getService(OfflinePlugin);
    await animationFrame();
    await advanceTime(3000);
    await waitUntil(() => plugin.syncingORM());

    destroyApp(app);
    list.resolve([{ key: "legacy", value: JSON.stringify(seedRow("res.partner", "Pending", 10)) }]);
    await locks.request("db-sync", () => {});

    expect(plugin._ormToSync()).toEqual({});
    expect(plugin.syncingORM()).toBe(false);
    expect.verifySteps(["read legacy list", "read legacy list"]);
});

test("The legacy queue rejects a replay with an unavailable list and sends on a later read", async () => {
    serverState.db = "";
    scopedLocks("legacy-replay-unavailable-list");
    freezeTime();
    mockLegacyLists([], undefined);
    onRpc("res.partner", "web_save", () => {
        expect.step("send legacy row");
        return true;
    });
    await makeTestApp();
    const plugin = getService(OfflinePlugin);
    const { model, method, args, kwargs, extras } = seedRow("res.partner", "Pending", 10);
    const key = plugin.scheduleORM(model, method, args, kwargs, { extras });

    await expect(plugin._syncORM()).rejects.toThrow(TypeError);
    expect(Object.keys(plugin._ormToSync())).toEqual([key]);
    expect.verifySteps(["read legacy list", "read legacy list"]);

    await plugin._syncORM();
    expect(plugin._ormToSync()).toEqual({});
    expect(plugin.syncingORM()).toBe(false);
    expect.verifySteps(["send legacy row"]);
});

async function confirmRead(wire, params) {
    const response = rpc(READ, params);
    (await wire.take(READ)).succeed(true);
    await response;
}

async function findTrace(journal, owner, envelope) {
    return (await journal.listTraces(owner)).find(
        ({ span_id }) => span_id === envelope.trace.span_id
    );
}

const invalidFrames = [
    () => null,
    () => [],
    (id) => ({ id, result: true }),
    (id) => ({ jsonrpc: "2.0", id: String(id), result: true }),
    (id) => ({ jsonrpc: "2.0", id: id + 1, result: true }),
    (id) => ({ jsonrpc: "2.0", id }),
    (id) => ({ jsonrpc: "2.0", id, error: null }),
    (id) => ({ jsonrpc: "2.0", id, error: { code: "100", message: "Invalid error" } }),
    (id) => ({ jsonrpc: "2.0", id, error: { code: 100, message: 42 } }),
    (id) => ({ jsonrpc: "2.0", id, result: true, error: { code: 100, message: "Both" } }),
]
    .map((frame) => [(id) => JSON.stringify(frame(id)), false])
    .concat([
        [() => "", true],
        [() => "{", true],
    ]);

async function checkInvalidKeyedFrame(
    { journal, locks, owner, plugin, readiness, submit, wire, respond },
    frame,
    connectionLost
) {
    const pending = submit({ target: 12, label: "Keep the change until a proven reply" });
    const call = await wire.take(GUARD);
    const envelope = inspect(call);
    const responses = readiness.responses.length;
    call.raw(frame(call.body.id), 200);
    expect(await pending).toEqual({ queued: true });
    expect(await findTrace(journal, owner, envelope)).toMatchObject({
        acknowledged: false,
        outcome: connectionLost ? "connection_lost" : "ambiguous",
    });
    expect(wire.received.has(call.body.id)).toBe(connectionLost);
    expect(readiness.responses).toHaveLength(responses + Number(connectionLost));
    expect(plugin.isOffline()).toBe(connectionLost);
    expect((await journal.next(owner)).key).toBe(envelope.op);
    await locks.request("offline-keyed-send", () => {});
    plugin.setOffline(true);
    await confirmRead(wire);
    const retry = await wire.take(GUARD);
    expect(inspect(retry).op).toBe(envelope.op);
    await respond(retry, () => retry.succeed(true));
}

async function checkKeyedResult({ journal, owner, submit, wire }, result) {
    const response = submit({ target: 12, label: "Receive the original result" });
    const call = await wire.take(GUARD);
    call.succeed(result);
    expect(await response).toEqual({ applied: true, result });
    expect((await findTrace(journal, owner, inspect(call))).acknowledged).toBe(true);
    expect(wire.requests.every(({ url }) => [GUARD, READ].includes(url))).toBe(true);
    expect(wire.aborts).toEqual([]);
}

async function checkFailedKeyedSetup({ journal, locks, owner, plugin, submit, wire, respond }) {
    const request = Promise.withResolvers();
    const count = wire.requests.length;
    const onRequest = ({ detail }) => {
        if (detail.url === GUARD) {
            request.resolve(detail.data);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", onRequest);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", onRequest));
    let failOpen = true;
    patchWithCleanup(browser.XMLHttpRequest.prototype, {
        open(method, url) {
            if (failOpen && url === GUARD) {
                failOpen = false;
                throw new DOMException("XHR setup failed", "InvalidStateError");
            }
            return super.open(method, url);
        },
    });
    const pending = submit({ target: 12, label: "Keep the change after failed setup" });
    const {
        id,
        params: { offline: envelope },
    } = await request.promise;
    rpcBus.removeEventListener("RPC:REQUEST", onRequest);
    expect(Number.isInteger(id)).toBe(true);
    expect(await pending).toEqual({ queued: true });
    expect(wire.received.has(id)).toBe(false);
    expect(wire.requests).toHaveLength(count);
    expect(await findTrace(journal, owner, envelope)).toMatchObject({
        acknowledged: false,
        outcome: "ambiguous",
    });
    expect(plugin.isOffline()).toBe(false);
    expect((await journal.next(owner)).key).toBe(envelope.op);
    await locks.request("offline-keyed-send", () => {});
    plugin.setOffline(true);
    await confirmRead(wire);
    const retry = await wire.take(GUARD);
    expect(inspect(retry).op).toBe(envelope.op);
    await respond(retry, () => retry.succeed(true));
    expect(await journal.next(owner)).toBe(null);
}

async function checkTraceFailures({ journal, locks, name, owner, plugin, submit, wire, respond }) {
    const database = name("offline_queue");
    let failStart = true;
    let finishFailure;
    patchWithCleanup(IDBObjectStore.prototype, {
        add(...args) {
            if (failStart && this.name === "trace" && this.transaction.db.name === database) {
                failStart = false;
                throw new DOMException("Trace storage quota exceeded", "QuotaExceededError");
            }
            return super.add(...args);
        },
        put(record, ...args) {
            if (
                finishFailure &&
                this.name === "trace" &&
                this.transaction.db.name === database &&
                finishFailure.spanId === record.span_id
            ) {
                const { name } = finishFailure;
                finishFailure = null;
                throw new DOMException("Could not finish trace", name);
            }
            return super.put(record, ...args);
        },
    });
    const sent = wire.requests.length;
    expect(await submit({ target: 12, label: "Wait until the trace can be saved" })).toEqual({
        queued: true,
    });
    expect(failStart).toBe(false);
    expect(plugin.keyedStorageUnavailable()).toBe(true);
    expect(wire.requests).toHaveLength(sent);
    expect(await journal.listTraces(owner)).toEqual([]);
    const head = await journal.next(owner);
    expect(head).toMatchObject({ state: "pending", attempted: false });

    await confirmRead(wire);
    const call = await wire.take(GUARD);
    const envelope = inspect(call);
    expect(envelope).toMatchObject({ op: head.key, resend: false });
    expect(envelope.trace.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(envelope.trace.span_id).toMatch(/^[0-9a-f]{16}$/);
    expect(await findTrace(journal, owner, envelope)).toMatchObject({ key: head.key });
    await respond(call, () => call.succeed(true));
    expect(await journal.next(owner)).toBe(null);

    for (const [failure, lost] of [
        ["QuotaExceededError", false],
        ["AbortError", true],
    ]) {
        await locks.request("offline-keyed-send", () => {});
        const pending = submit({
            target: 12,
            label: "Handle the result despite trace storage failure",
        });
        const attempt = await wire.take(GUARD);
        const envelope = inspect(attempt);
        finishFailure = { spanId: envelope.trace.span_id, name: failure };
        if (lost) {
            attempt.raw("Bad gateway", 502);
            expect(await pending).toEqual({ queued: true });
            expect(plugin.isOffline()).toBe(true);
            expect((await journal.next(owner)).key).toBe(envelope.op);
            await confirmRead(wire);
            const retry = await wire.take(GUARD);
            expect(inspect(retry).op).toBe(envelope.op);
            await respond(retry, () => retry.succeed(true));
        } else {
            attempt.succeed(true);
            expect(await pending).toEqual({ applied: true, result: true });
        }
        expect(finishFailure).toBe(null);
        const trace = await findTrace(journal, owner, envelope);
        expect(trace).toMatchObject({ outcome: "unresolved", acknowledged: !lost });
        expect(trace.endedAt >= trace.startedAt).toBe(true);
        expect(await journal.next(owner)).toBe(null);
    }
    await locks.request("offline-keyed-send", () => {});
    const waiting = submit({ target: 12, label: "Keep the receipt if retirement fails" });
    const replied = await wire.take(GUARD);
    const replyEnvelope = inspect(replied);
    let abortSettlement = true;
    patchWithCleanup(IDBObjectStore.prototype, {
        delete(key) {
            const request = super.delete(key);
            const tx = this.transaction;
            if (
                abortSettlement &&
                this.name === "queue" &&
                tx.db.name === database &&
                key[2] === replyEnvelope.op
            ) {
                abortSettlement = false;
                request.addEventListener("success", () => tx.abort());
            }
            return request;
        },
    });
    replied.succeed(true);
    expect(await waiting).toEqual({ queued: true });
    expect(abortSettlement).toBe(false);
    expect(await journal.next(owner)).toMatchObject({
        key: replyEnvelope.op,
        state: "pending",
        attempted: true,
    });
    expect(await findTrace(journal, owner, replyEnvelope)).toMatchObject({ acknowledged: true });
    await confirmRead(wire);
    const receipt = await wire.take(GUARD);
    expect(inspect(receipt)).toMatchObject({ op: replyEnvelope.op, resend: true });
    await respond(receipt, () => receipt.succeed({ offline_applied: { key: replyEnvelope.op } }));
    expect(await journal.next(owner)).toBe(null);

    await locks.request("offline-keyed-send", () => {});
    journal.close();
    const reopened = await openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
    after(() => reopened.close());
    expect(await reopened.markInterrupted(owner)).toBe(0);
}

async function checkCancelledLaunch({ journal, locks, owner, plugin, submit, wire, respond }) {
    const prepared = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(() => release.resolve());
    let hold = true;
    patchWithCleanup(journal, {
        async _appendTrace(owner, record) {
            const resend = await super._appendTrace(owner, record);
            if (hold) {
                hold = false;
                prepared.resolve(record);
                await release.promise;
            }
            return resend;
        },
    });
    const sent = wire.requests.length;
    const pending = submit({ target: 12, label: "Preserve the first send options" });
    const preparedTrace = await prepared.promise;
    plugin.setOffline(true);
    release.resolve();
    expect(await pending).toEqual({ queued: true });
    await locks.request("offline-keyed-send", () => {});
    expect(wire.requests).toHaveLength(sent);
    const head = await journal.next(owner);
    expect(head.attempted).toBe(false);
    expect(
        (await journal.listTraces(owner)).find(({ attempt }) => attempt === preparedTrace.attempt)
            .outcome
    ).toBe("cancelled");

    await confirmRead(wire);
    const first = await wire.take(GUARD);
    expect(inspect(first)).toMatchObject({ op: head.key, resend: false });
    expect(first.body.params.kwargs).toMatchObject({ specification: { id: {} }, next_id: 90 });
    await respond(first, () => first.succeed(true));
}

async function checkSupersededExpiry({ journal, owner, submit, wire, respond }) {
    for (const retired of [false, true]) {
        const pending = submit({ target: 12, label: "Keep the current owner active" });
        const stale = await wire.take(GUARD);
        await confirmRead(wire);
        const current = await wire.take(GUARD);
        expect(await pending).toEqual({ queued: true });
        if (retired) {
            await respond(current, () => current.succeed(true));
        }
        await respond(stale, () => stale.fail(SESSION_EXPIRED, "Session expired"));
        expect(await journal.getActiveOwner()).toEqual(owner);
        if (!retired) {
            expect((await journal.next(owner)).key).toBe(inspect(current).op);
            await respond(current, () => current.succeed(true));
        }
    }
}

async function checkKeyedDelivery({ journal, locks, owner, readiness, submit, wire, respond }) {
    const pending = submit({ target: 12, label: "Keep the change while the guard is unavailable" });
    let key;
    for (const code of ["not_ready", 404]) {
        const call = await wire.take(GUARD);
        const envelope = inspect(call);
        key ??= envelope.op;
        expect(envelope.op).toBe(key);
        readiness.ready = false;
        if (code === 404) {
            call.raw("Not found", 404);
        } else {
            call.fail(`${ERROR_PREFIX}OfflineGuardUnavailable`, code);
        }
        expect(await pending).toEqual({ queued: true });
        await locks.request("offline-keyed-send", () => {});
        expect((await findTrace(journal, owner, envelope)).acknowledged).toBe(code !== 404);
        expect((await journal.next(owner)).key).toBe(key);
        readiness.ready = true;
        await confirmRead(wire);
    }
    const retry = await wire.take(GUARD);
    expect(inspect(retry).op).toBe(key);
    await respond(retry, () => retry.succeed(true));
}

async function checkGuardUnavailable(fixture, code) {
    const { bootChecks, journal, owner, plugin, readiness, scopeWire, submit, wire, respond } =
        fixture;
    const pending = submit({ target: 12, label: "Retain this change" });
    const initial = await wire.take(GUARD);
    const envelope = inspect(initial);
    const guarded = () => wire.requests.filter(({ url }) => url === GUARD);
    const count = guarded().length;
    let checks = scopeWire.requests.length;
    readiness.ready = false;
    bootChecks.held = code === "changed";
    if (code === 404) {
        initial.raw("Not found", 404);
    } else {
        initial.fail(`${ERROR_PREFIX}OfflineGuardUnavailable`, code);
    }
    expect(await pending).toEqual({ queued: true });
    const response = wire.received.get(initial.body.id);
    expect(initial.request.settings.xhr.status).toBe(code === 404 ? 404 : 200);
    if (code === 404) {
        expect(response).toBe(undefined);
    } else {
        expect(response.error).toBeInstanceOf(RPCError);
    }
    expect(plugin.getKeyedReadiness(HANDLER)).toBe(null);
    expect(await submit({ target: 12, label: "Do not accept this change" })).toEqual({
        refused: true,
        error: new OfflineUnavailableError("The server can't receive offline changes yet."),
    });
    if (code !== "changed") {
        expect(scopeWire.requests).toHaveLength(checks);
    }
    expect(guarded()).toHaveLength(count);
    expect(plugin.isOffline()).toBe(false);
    const pendingEntry = [[envelope.op, "pending"]];
    const entries = async () =>
        (await plugin.keyedEntries(HANDLER)).map(({ key, state }) => [key, state]);
    expect(await entries()).toEqual(pendingEntry);

    readiness.ready = true;
    if (code === "changed") {
        const scope = await scopeWire.at(checks);
        expect(scope.url).toBe(SESSION_INFO);
        expect(await journal.senderHold(owner)).toMatchObject({ reason: "changed", v: envelope.v });
        scope.succeed(sessionInfo(readiness.hash));
        const incompatible = await scopeWire.at(checks + 1);
        expect(incompatible.url).toBe(READY);
        const checking = plugin.revalidateKeyed(HANDLER);
        incompatible.succeed({ ready: true, registry_hash: readiness.hash, v: envelope.v + 1 });
        expect(await checking).toBe(null);
        bootChecks.held = false;
        expect(plugin.getKeyedReadiness(HANDLER)).toBe(null);
        expect(await journal.senderHold(owner)).toMatchObject({ reason: "changed", v: envelope.v });
        expect(await entries()).toEqual(pendingEntry);
        checks += 2;
        readiness.v = envelope.v;
        await advanceTime(3500);
        expect(scopeWire.requests).toHaveLength(checks);
        expect(guarded()).toHaveLength(count);
        await confirmRead(wire);
    } else {
        readiness.hash += "-next";
        await confirmRead(wire);
    }

    const takeReplay = async () => {
        const retry = await wire.take(GUARD);
        expect(scopeWire.requests.slice(checks).map(({ url }) => url)).toEqual([
            SESSION_INFO,
            READY,
        ]);
        const retried = inspect(retry);
        expect(retried).toEqual({
            ...envelope,
            ready: readiness.hash,
            resend: true,
            trace: retried.trace,
        });
        expect(await journal.senderHold(owner)).toBe(undefined);
        expect(retry.body.params.args).toEqual(initial.body.params.args);
        expect(retry.body.params.kwargs).toEqual({
            context: initial.body.params.kwargs.context,
            specification: {},
        });
        return retry;
    };
    let retry = await takeReplay();
    if (code === "changed") {
        expect(readiness.hash).toBe(envelope.ready);
        checks += 2;
        await respond(retry, () => retry.fail(`${ERROR_PREFIX}OfflineGuardUnavailable`, code));
        expect(await entries()).toEqual(pendingEntry);
        await advanceTime(2000);
        expect(scopeWire.requests).toHaveLength(checks);
        expect(guarded()).toHaveLength(count + 1);
        await confirmRead(wire);
        retry = await takeReplay();
    }
    await respond(retry, () => retry.succeed([{ id: 12 }]));
    expect(await entries()).toEqual([]);
}

async function checkLateReplies(
    { plugin, submit, wire, journal, owner, readiness, respond },
    scenario,
    readParams
) {
    const firstWins = scenario === "original_wins";
    const lateFailure = scenario === "original_fails";
    const responseStart = readiness.responses.length;
    const earlier = rpc(READ);
    const oldRead = await wire.take(READ);
    const waiting = submit({ target: 12, label: "Wait for a reply" });
    const initial = await wire.take(GUARD);
    const first = inspect(initial);
    expect(oldRead.body.id).toBeLessThan(initial.body.id);
    oldRead.succeed(true);
    await earlier;
    const failedRead = rpc(READ).catch((error) => error);
    (await wire.take(READ)).fail("odoo.exceptions.UserError", "Read refused");
    expect(await failedRead).toBeInstanceOf(RPCError);
    expect(plugin.keyedSending()).toEqual({ name: HANDLER, key: first.op, resend: false });
    expect(await submit({ target: 13, label: "Wait for the previous change" })).toEqual({
        queued: true,
    });
    expect((await journal.list(owner)).map(({ seq }) => seq)).toEqual([first.seq, first.seq + 1]);

    await confirmRead(wire, readParams);
    expect(await waiting).toEqual({ queued: true });
    const replay = await wire.take(GUARD);
    const duplicate = inspect(replay);
    expect(replay.body.id).not.toBe(initial.body.id);
    expect(duplicate).toEqual({ ...first, resend: true, trace: duplicate.trace });
    expect(duplicate.trace.trace_id).not.toBe(first.trace.trace_id);
    const receipt = { offline_applied: { key: first.op, res_ids: { id: 12 }, withheld: false } };
    const winner = firstWins ? initial : replay;
    const late = firstWins ? replay : initial;
    winner.succeed(firstWins ? [{ id: 12 }] : receipt);
    const following = await wire.take(GUARD);
    expect(following.body.params.args[0]).toEqual([13]);
    expect(inspect(following).settled).toBe(first.seq);
    await respond(late, () => {
        if (lateFailure) {
            late.raw("Bad gateway", 502);
        } else {
            late.succeed(firstWins ? receipt : [{ id: 12 }]);
        }
    });
    const lateResponse = wire.received.get(late.body.id);
    expect(plugin.isKeyedRpc(lateResponse)).toBe(true);
    if (lateFailure) {
        expect(lateResponse.error).toBeInstanceOf(ConnectionLostError);
    }
    expect(plugin.keyedSending().key).toBe(following.body.params.offline.op);
    expect((await journal.list(owner)).map(({ seq }) => seq)).toEqual([first.seq + 1]);
    await respond(following, () => following.succeed([{ id: 13 }]));
    expect(await journal.list(owner)).toEqual([]);
    expect(plugin.isOffline()).toBe(false);
    expect(readiness.responses.slice(responseStart)).toEqual(
        firstWins ? [following.body.id] : [replay.body.id, following.body.id]
    );
    for (const [call, envelope] of [
        [initial, first],
        [replay, duplicate],
    ]) {
        expect(wire.received.get(call.body.id).data.id).toBe(call.body.id);
        const traces = await journal.listTraces(owner);
        const trace = traces.find(({ span_id }) => span_id === envelope.trace.span_id);
        expect(trace.key).toBe(first.op);
        expect(trace.trace_id).toMatch(/^[a-f0-9]{32}$/);
        expect(trace.trace_id).toBe(envelope.trace.trace_id);
        expect(Number.isFinite(trace.endedAt) && trace.endedAt >= trace.startedAt).toBe(true);
        expect(trace.acknowledged).toBe(!(lateFailure && call === late));
        expect(Object.keys(trace).sort()).toEqual([
            "acknowledged",
            "attempt",
            "db",
            "endedAt",
            "epoch",
            "id",
            "key",
            "outcome",
            "span_id",
            "startedAt",
            "trace_id",
            "uid",
            "writer",
        ]);
    }
}

async function checkDependencyOrder(fixture) {
    const { plugin, submit, journal, owner, wire, respond } = fixture;
    await disconnectAfterDrain(fixture);
    expect(await submit({ label: "Create first", creates: true })).toEqual({ queued: true });
    const [create] = await journal.list(owner);
    expect(
        await submit({ target: create.key, label: "Move second", dependency: create.key })
    ).toEqual({ queued: true });
    expect(await submit({ target: 15, label: "Edit third" })).toEqual({ queued: true });
    const snapshot = await journal.list(owner);
    expect(snapshot.map(({ seq }) => seq)).toEqual([create.seq, create.seq + 1, create.seq + 2]);
    expect(snapshot[1].dependency).toBe(create.key);
    const count = wire.requests.filter(({ url }) => url === GUARD).length;
    expect(plugin.keyedSending()).toBe(null);
    await confirmRead(wire);
    const initial = await wire.take(GUARD);
    expect(inspect(initial)).toEqual({
        ...initial.body.params.offline,
        seq: create.seq,
        op: create.key,
        intake: "offline",
    });
    expect(wire.requests.filter(({ url }) => url === GUARD)).toHaveLength(count + 1);
    initial.succeed([{ id: 85 }]);
    const dependent = await wire.take(GUARD);
    expect(inspect(dependent).seq).toBe(create.seq + 1);
    expect(dependent.body.params.args[0]).toEqual([85]);
    dependent.succeed([{ id: 85 }]);
    const independent = await wire.take(GUARD);
    expect(inspect(independent).seq).toBe(create.seq + 2);
    await respond(independent, () => independent.succeed([{ id: 15 }]));
    expect(await journal.list(owner)).toEqual([]);
}

async function checkPeerCoordination({ plugin, submit, journal, owner, wire, locks, respond }) {
    const peer = new browser.BroadcastChannel("odoo-offline-scope");
    after(() => peer.close());
    const messages = [];
    peer.addEventListener("message", ({ data }) => messages.push(data));
    const notice = (kind, token, startedAt, epoch = owner.epoch) => ({
        type: "offline_keyed_sender",
        epoch,
        kind,
        token,
        ...(startedAt !== undefined && { startedAt }),
    });
    const send = (...args) => peer.postMessage(notice(...args));
    const proofFor = (watch) =>
        messages.find(({ kind, token }) => kind === "success" && token === watch);
    let now = browser.performance.now() + 10;
    const restoreClock = patchWithCleanup(browser.performance, { now: () => now });
    const tick = () => browser.performance.timeOrigin + ++now;

    const read = rpc(READ);
    const earlier = await wire.take(READ);
    const watch = browser.crypto.randomUUID();
    const dispatched = tick();
    const tiedRead = rpc(READ);
    const tied = await wire.take(READ);
    const laterStart = tick();
    const laterRead = rpc(READ);
    const later = await wire.take(READ);
    send("watch_flight", watch, dispatched);
    await waitUntil(() => plugin._peerKeyedWatches.get("watch_flight")?.token === watch);
    earlier.succeed(true);
    tied.succeed(true);
    await Promise.all([read, tiedRead]);
    expect(plugin._peerKeyedWatches.get("watch_flight")?.token).toBe(watch);
    expect(proofFor(watch)).toBe(undefined);
    later.succeed(true);
    await laterRead;
    expect(await waitUntil(() => proofFor(watch))).toEqual(notice("success", watch, laterStart));

    const delayed = browser.crypto.randomUUID();
    const slowerRead = rpc(READ);
    const slower = await wire.take(READ);
    const delayedDispatch = tick();
    const completedStart = tick();
    await confirmRead(wire);
    slower.succeed(true);
    await slowerRead;
    send("watch_flight", delayed, delayedDispatch);
    expect(await waitUntil(() => proofFor(delayed))).toEqual(
        notice("success", delayed, completedStart)
    );
    restoreClock();

    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    const competingSender = locks.request("offline-keyed-send", async () => {
        held.resolve();
        await release.promise;
    });
    await held.promise;
    const count = wire.requests.length;
    expect(
        await submit({ target: 12, label: "Accepted while another sender holds the lock" })
    ).toEqual({ queued: true });
    const [entry] = await journal.list(owner);
    expect(wire.requests).toHaveLength(count);
    await waitUntil(() => messages.some(({ kind }) => kind === "revision"));
    expect(messages.find(({ kind }) => kind === "revision")).toEqual(notice("revision"));

    const revision = plugin.keyedRevision();
    send("revision", undefined, undefined, browser.crypto.randomUUID());
    await animationFrame();
    expect(plugin.keyedRevision()).toBe(revision);
    send("revision");
    await waitUntil(() => plugin.keyedRevision() > revision);
    expect((await plugin.keyedEntries(HANDLER)).map(({ key }) => key)).toEqual([entry.key]);
    release.resolve();
    await competingSender;

    const initial = await wire.take(GUARD);
    const flight = await waitUntil(() => messages.find(({ kind }) => kind === "watch_flight"));
    expect(flight).toEqual(notice("watch_flight", flight.token, flight.startedAt));
    expect(flight.startedAt).toBeGreaterThan(0);
    expect(inspect(initial).op).toBe(entry.key);
    const peerStarted = flight.startedAt + 1;
    send("success", flight.token, peerStarted, browser.crypto.randomUUID());
    send("success", browser.crypto.randomUUID(), peerStarted);
    for (const timestamp of [
        undefined,
        `${peerStarted}`,
        Infinity,
        flight.startedAt - 1,
        flight.startedAt,
    ]) {
        send("success", flight.token, timestamp);
    }
    await animationFrame();
    expect(wire.requests).toHaveLength(count + 1);
    send("success", flight.token, peerStarted);
    const replay = await wire.take(GUARD);
    expect(inspect(replay).op).toBe(entry.key);
    expect(inspect(replay).resend).toBe(true);
    await respond(replay, () => replay.succeed(true));
    await respond(initial, () => initial.succeed(true));
    expect(await journal.list(owner)).toEqual([]);
}

async function checkOfflineBootTraces({ plugin, submit, journal, owner, wire, respond }) {
    plugin.setOffline(true);
    await submit({ target: 12, label: "Leave a trace open before boot" });
    const head = await journal.next(owner);
    const openWriter = () => openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
    const [liveWriter, abandonedWriter] = await Promise.all([openWriter(), openWriter()]);
    after(() => liveWriter.close());
    after(() => abandonedWriter.close());
    const live = await liveWriter.startTrace(owner, head.key);
    const abandoned = await abandonedWriter.startTrace(owner, head.key);
    abandonedWriter.close();
    const requests = wire.requests.length;
    await plugin.bootKeyed(HANDLER, owner);
    const traces = await journal.listTraces(owner);
    expect(traces.find(({ attempt }) => attempt === live.attempt).endedAt).toBe(undefined);
    expect(traces.find(({ attempt }) => attempt === abandoned.attempt)).toMatchObject({
        outcome: "interrupted",
        acknowledged: false,
    });
    expect(plugin.isOffline()).toBe(true);
    expect(wire.requests).toHaveLength(requests);
    liveWriter.close();
    await confirmRead(wire);
    const resumed = await wire.take(GUARD);
    expect(inspect(resumed).op).toBe(head.key);
    await respond(resumed, () => resumed.succeed(true));
}

async function checkStorageRecovery({ locks, plugin, submit, journal, owner, wire, respond }) {
    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    const holdingSender = locks.request("offline-keyed-send", () => {
        held.resolve();
        return release.promise;
    });
    await held.promise;
    let fail = true;
    patchWithCleanup(journal, {
        next(...args) {
            if (fail) {
                fail = false;
                throw new DOMException("Could not read the head", "AbortError");
            }
            return super.next(...args);
        },
    });
    const earlier = rpc(READ);
    const early = await wire.take(READ);
    const sent = wire.requests.length;
    expect(await submit({ target: 12, label: "Read the head again" })).toEqual({ queued: true });
    release.resolve();
    await holdingSender;
    expect(await waitUntil(() => plugin.keyedStorageUnavailable())).toBe(true);
    const [head] = await journal.list(owner);
    early.succeed(true);
    await earlier;
    await Promise.race([locks.request("offline-keyed-send", () => {}), wire.at(sent)]);
    expect(wire.requests).toHaveLength(sent);
    await confirmRead(wire);
    const attempt = await wire.take(GUARD);
    expect(inspect(attempt).op).toBe(head.key);
    expect(inspect(attempt).resend).toBe(false);
    await respond(attempt, () => attempt.succeed(true));
    expect(plugin.keyedStorageUnavailable()).toBe(false);
}

async function checkReviewOutcomes(fixture) {
    const { plugin, submit, journal, owner, wire, respond, locks, page } = fixture;
    const waiting = submit({ target: 12, label: "Return the online error" });
    const immediate = await wire.take(GUARD);
    const key = inspect(immediate).op;
    expect(await plugin.keyedEntries(HANDLER, { keys: [key] })).toMatchObject([{ key }]);
    expect(
        await plugin.keyedEntries(HANDLER, { keys: [key], includeAwaitingResponse: false })
    ).toEqual([]);
    immediate.fail("odoo.exceptions.UserError", "The original error");
    const refusal = await waiting;
    expect(refusal.refused).toBe(true);
    expect(refusal.error).toBeInstanceOf(RPCError);
    expect(refusal.error.message).toBe("The original error");
    expect(await plugin.keyedEntries(HANDLER)).toEqual([]);

    await disconnectAfterDrain(fixture);
    await submit({ label: "Reject this create", creates: true });
    const [parent] = await journal.list(owner);
    await submit({ target: parent.key, dependency: parent.key, label: "Block this move" });
    await submit({ target: 12, label: "Pause this change" });
    await submit({ target: 13, label: "Send this change" });
    await confirmRead(wire);
    const rejected = await wire.take(GUARD);
    expect(inspect(rejected).op).toBe(parent.key);
    rejected.fail("odoo.exceptions.UserError", "Do not store this error in review");
    const paused = await wire.take(GUARD);
    expect(inspect(paused).seq).toBe(parent.seq + 2);
    const sent = wire.requests.length;
    await respond(paused, () =>
        paused.fail(`${ERROR_PREFIX}OfflineOwnerMismatch`, "Different session user")
    );
    expect(wire.requests).toHaveLength(sent);
    expect(plugin.getKeyedReadiness(HANDLER)).toBe(null);
    expect((await journal.senderHold(owner)).reason).toBe("owner_mismatch");
    const staleIntake = await journal
        .intake(
            owner,
            {
                value: {
                    ...handler.prepare({ target: 14, label: "Stale peer assurance" }),
                    name: HANDLER,
                    intake: "online",
                },
            },
            { assured: true }
        )
        .catch((error) => error.code);
    expect(staleIntake).toBe("not_ready");
    const entries = await plugin.keyedEntries(HANDLER);
    expect(entries.map(({ state, reason }) => [state, reason])).toEqual([
        ["rejected", "refused"],
        ["blocked", undefined],
        ["paused", "owner_mismatch"],
        ["pending", undefined],
    ]);
    expect(JSON.stringify(entries)).not.toInclude("Do not store this error in review");
    expect(await plugin.discardKeyed(HANDLER, entries[2].key)).toBe(false);
    expect(await plugin.discardKeyed(HANDLER, parent.key)).toBe(true);
    await confirmRead(wire);
    await locks.request("offline-keyed-send", () => {});
    expect(wire.requests).toHaveLength(sent + 1);
    expect((await journal.senderHold(owner)).reason).toBe("owner_mismatch");

    mockLocation.assign("/odoo");
    await page.scope.logoutWithOfflineOwner("/web/session/logout", async (confirm) => {
        await confirm(`${mockLocation.origin}/web/login`);
    });
    expect(await journal.getOwnerEnd(owner.epoch)).toBe("signed_out");
    destroyApp(page.app);
    const signedIn = await makeSenderPage(TEST_WRAP_KEY);
    expect(signedIn.owner).toMatchObject({ db: owner.db, uid: owner.uid });
    expect(signedIn.owner.epoch).not.toBe(owner.epoch);
    const reply = observeKeyedReplies(signedIn.plugin);
    await signedIn.plugin.bootKeyed(HANDLER, signedIn.owner);
    const resumed = await wire.take(GUARD);
    expect(inspect(resumed).op).toBe(inspect(paused).op);
    await reply(resumed, () => resumed.succeed([{ id: 12 }]));
    const later = await wire.take(GUARD);
    expect(inspect(later).seq).toBe(parent.seq + 3);
    await reply(later, () => later.fail(`${ERROR_PREFIX}OfflineOperationRefused`, "stale"));
    expect(await signedIn.journal.list(signedIn.owner)).toEqual([]);
}

async function makeNativeSender({ checkInitialReadiness = false, loseTraceEvidence = false } = {}) {
    const { name, namespace } = nativeStorage(
        checkInitialReadiness ? ["offline_queue", "webclient_menu"] : ["offline_queue"]
    );
    if (checkInitialReadiness) {
        await new NativeIndexedDB("webclient_menu", session.registry_hash).write("menu", []);
    }
    const locks = scopedLocks(namespace);
    patchWithCleanup(session, { browser_cache_secret: "31".repeat(32) });
    const unregisterHandler = registerHandler();
    const handlers = registry.category("offline_handlers");
    expect(handlers.getEntries().map(([key]) => key)).toEqual([HANDLER]);
    const wire = setupWire([
        GUARD,
        READ,
        `${BASELINE}/${MODEL}/web_save`,
        "/web/dataset/call_button",
        "/mail/message/post",
    ]);
    const readiness = { ready: false, hash: session.registry_hash, pings: 0, v: 1, responses: [] };
    const bootChecks = { held: false };
    const readyReply = () => ({
        ready: readiness.ready,
        registry_hash: readiness.hash,
        v: readiness.v,
    });
    const scopeWire = setupWire([SESSION_INFO, READY], (call) => {
        if (!bootChecks.held) {
            call.succeed(call.url === SESSION_INFO ? sessionInfo(readiness.hash) : readyReply());
        }
    });
    let requestTime = browser.performance.now();
    patchWithCleanup(browser.performance, { now: () => ++requestTime });
    onRpc(PING, () => {
        readiness.pings++;
        return true;
    });
    freezeTime();
    let plugin;
    let journal;
    let page;
    let prepareKey = () => prepareQueueKey(TEST_WRAP_KEY);
    if (checkInitialReadiness) {
        await makeTestApp();
        plugin = getService(OfflinePlugin);
        journal = await getOfflineJournal();
        after(() => journal.close());
    } else {
        await makeMockServer();
        page = await makeSenderPage(TEST_WRAP_KEY);
        ({ plugin, journal } = page);
        prepareKey = () => page.scope.prepareQueueKey(TEST_WRAP_KEY);
    }
    const storageTasks = [];
    const trackStorage = (task) => {
        storageTasks.push(task);
        return task;
    };
    patchWithCleanup(journal, {
        noteTraceOutcome(...args) {
            return trackStorage(super.noteTraceOutcome(...args));
        },
    });
    const prepareTrackedKey = () => trackStorage(prepareKey());
    const respond = observeKeyedReplies(plugin);
    const submit = (op) => plugin.submit(HANDLER, op);
    const unavailable = {
        refused: true,
        error: new OfflineUnavailableError("The server can't receive offline changes yet."),
    };
    if (checkInitialReadiness) {
        expect(await submit({ target: 12, label: "No readiness check" })).toEqual(unavailable);
    }
    configure(plugin, readiness, prepareTrackedKey);
    after(() => (loseTraceEvidence ? Promise.allSettled(storageTasks) : Promise.all(storageTasks)));
    if (checkInitialReadiness) {
        expect(await plugin.revalidateKeyed(HANDLER)).toBe(null);
        expect(await submit({ target: 12, label: "Server not ready" })).toEqual(unavailable);
        expect(wire.requests).toEqual([]);
    }
    const owner = await journal.getActiveOwner();
    expect(await journal.list(owner)).toEqual([]);
    readiness.ready = true;
    const assurance = await plugin.revalidateKeyed(HANDLER);
    expect(assurance).toEqual({ ready: true, owner, registryHash: readiness.hash, v: readiness.v });
    if (!assurance) {
        throw new Error("The test owner could not establish guard readiness");
    }
    expect(await prepareTrackedKey()).toBeInstanceOf(CryptoKey);

    const busy = `crm_offline_busy:${owner.db}:${owner.uid}`;
    after(() => {
        browser.localStorage.removeItem(busy);
        expect(wire.requests.every(({ url }) => [GUARD, READ].includes(url))).toBe(true);
        expect(wire.aborts).toEqual([]);
    });
    return {
        plugin,
        submit,
        readiness,
        scopeWire,
        wire,
        journal,
        name,
        owner,
        locks,
        busy,
        respond,
        bootChecks,
        readyReply,
        unregisterHandler,
        handlers,
        prepareKey: prepareTrackedKey,
        page,
    };
}

test("The keyed sender keeps CRM writes durable, ordered and bound to their owner", async () => {
    const fixture = await makeNativeSender({ checkInitialReadiness: true });
    const {
        readiness,
        scopeWire,
        wire,
        journal,
        name,
        owner,
        locks,
        busy,
        bootChecks,
        readyReply,
        unregisterHandler,
        handlers,
    } = fixture;
    let { plugin, respond } = fixture;
    const submit = (op) => plugin.submit(HANDLER, op);

    let interruptIntake = true;
    patchWithCleanup(IDBObjectStore.prototype, {
        add(...args) {
            if (
                interruptIntake &&
                this.name === "queue" &&
                this.transaction.db.name === name("offline_queue")
            ) {
                interruptIntake = false;
                throw new DOMException("Journal quota reached", "QuotaExceededError");
            }
            return super.add(...args);
        },
    });
    expect(await submit({ target: 12, label: "The local transaction aborts" })).toEqual({
        refused: true,
        error: new OfflineUnavailableError(
            "This change could not be saved on this device. It was not sent."
        ),
    });
    expect(await journal.journalState(owner)).toBe(null);
    expect(wire.requests).toEqual([]);
    await locks.request("offline-keyed-send", () => {});

    const legacyHold = Promise.withResolvers();
    const holdingLegacy = locks.request("db-sync", () => legacyHold.promise);
    after(() => legacyHold.resolve());
    const committed = Promise.withResolvers();
    let locksAtCommit;
    let observeIntake = true;
    patchWithCleanup(IDBDatabase.prototype, {
        transaction(stores, mode, options) {
            const tx = super.transaction(stores, mode, options);
            if (
                observeIntake &&
                this.name === name("offline_queue") &&
                mode === "readwrite" &&
                stores.includes("counters")
            ) {
                observeIntake = false;
                expect(tx.durability).toBe("strict");
                tx.addEventListener("complete", () => {
                    locksAtCommit = locks.query();
                    expect.step("intake committed");
                    committed.resolve();
                });
            }
            return tx;
        },
    });
    const observeRequest = ({ detail }) => {
        if (detail.url === GUARD) {
            expect.step("first request sent");
            rpcBus.removeEventListener("RPC:REQUEST", observeRequest);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", observeRequest);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", observeRequest));
    const waiting = submit({ target: 12, label: "First accepted change" });
    expect(browser.localStorage.getItem(busy)).toBe("1");
    await committed.promise;
    expect((await locksAtCommit).held.map(({ name }) => name)).toInclude("offline-keyed-send");
    const [stored] = await journal.list(owner);
    expect(stored.seq).toBe(1);
    const first = await wire.take(GUARD);
    const envelope = inspect(first);
    expect.verifySteps(["intake committed", "first request sent"]);
    expect(envelope).toEqual({
        v: 1,
        op: stored.key,
        owner: `${owner.db}:${owner.uid}`,
        journal: stored.journal,
        seq: 1,
        settled: 0,
        time: stored.time,
        resend: false,
        intake: "online",
        ready: readiness.hash,
        trace: envelope.trace,
    });
    expect(first.body.params.args).toEqual([[12], { name: "First accepted change" }]);
    expect(first.body.params.kwargs).toEqual({
        context: { ...user.context, default_team_id: 2 },
        specification: { id: {} },
        next_id: 90,
    });
    const { held: activeLocks } = await locks.query();
    expect(activeLocks.map(({ name }) => name).sort()).toEqual([
        "db-sync",
        "offline-keyed-send",
        activeLocks.find(({ name }) => name.startsWith("offline-keyed-trace:")).name,
    ]);
    await locks.request("offline-keyed-send", { ifAvailable: true }, (lock) => {
        expect(lock).toBe(null);
    });
    const [trace] = await journal.listTraces(owner);
    expect(trace.key).toBe(stored.key);
    expect(trace.span_id).toBe(envelope.trace.span_id);
    expect(trace.endedAt).toBe(undefined);
    first.succeed([{ id: 90 }]);
    expect(await waiting).toEqual({ applied: true, result: [{ id: 90 }] });
    await locks.request("offline-keyed-send", () => {});
    expect(browser.localStorage.getItem(busy)).toBe(null);
    expect(await journal.list(owner)).toEqual([]);
    legacyHold.resolve();
    await holdingLegacy;

    await checkDependencyOrder(fixture);

    plugin.setOffline(true);
    await submit({ target: 12, label: "Recover after a page restarts" });
    const head = await journal.next(owner);
    const previousPage = await openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
    after(() => previousPage.close());
    const interrupted = await previousPage.startTrace(owner, head.key);
    previousPage.close();
    unregisterHandler();
    destroyApp();
    registry.category("offline_handlers").remove(HANDLER);
    registerHandler();
    expect(handlers.getEntries().map(([key]) => key)).toEqual([HANDLER]);
    await makeTestApp();
    plugin = getService(OfflinePlugin);
    respond = observeKeyedReplies(plugin);
    configure(plugin, readiness, fixture.prepareKey);
    expect(plugin.isOffline()).toBe(false);
    browser.localStorage.removeItem(busy);

    bootChecks.held = true;
    const sentBeforeBoot = wire.requests.length;
    const checksBeforeBoot = scopeWire.requests.length;
    const boot = plugin.bootKeyed(HANDLER, owner);
    const sessionCheck = await scopeWire.at(checksBeforeBoot);
    expect(sessionCheck.url).toBe(SESSION_INFO);
    await locks.request("offline-keyed-send", () => {});
    expect(scopeWire.received.has(sessionCheck.body.id)).toBe(false);
    expect(scopeWire.requests).toHaveLength(checksBeforeBoot + 1);
    expect(plugin.getKeyedReadiness(HANDLER)).toBe(null);
    expect((await journal.next(owner)).key).toBe(head.key);
    expect(wire.requests).toHaveLength(sentBeforeBoot);
    sessionCheck.succeed(sessionInfo(readiness.hash));

    const readyCheck = await scopeWire.at(checksBeforeBoot + 1);
    expect(readyCheck.url).toBe(READY);
    await locks.request("offline-keyed-send", () => {});
    expect(scopeWire.received.has(readyCheck.body.id)).toBe(false);
    expect(plugin.getKeyedReadiness(HANDLER)).toBe(null);
    expect(wire.requests).toHaveLength(sentBeforeBoot);
    bootChecks.held = false;
    readyCheck.succeed(readyReply());
    await boot;
    expect(browser.localStorage.getItem(busy)).toBe("1");
    const pausedAgain = await wire.take(GUARD);
    expect(pausedAgain.body.id).toBeGreaterThan(readyCheck.body.id);
    expect(pausedAgain.body.params.offline.op).toBe(head.key);
    expect(pausedAgain.body.params.args[0]).toEqual([12]);
    await respond(pausedAgain, () =>
        pausedAgain.fail("odoo.http.session.CheckIdentityException", "Confirm your identity")
    );
    expect((await plugin.keyedEntries(HANDLER)).map(({ reason }) => reason)).toEqual([
        "check_identity",
    ]);
    await plugin.revalidateKeyed(HANDLER, { resume: true });
    const resumed = await wire.take(GUARD);
    expect(inspect(resumed).op).toBe(head.key);
    expect(inspect(resumed).resend).toBe(true);
    const traceAfterBoot = (await journal.listTraces(owner)).find(
        ({ attempt }) => attempt === interrupted.attempt
    );
    expect(traceAfterBoot.outcome).toBe("interrupted");
    expect(traceAfterBoot.acknowledged).toBe(false);
    await respond(resumed, () => resumed.succeed([{ id: 12 }]));
    expect(await plugin.keyedEntries(HANDLER)).toEqual([]);

    const ending = submit({ target: 13, label: "The owner signs out" });
    const late = await wire.take(GUARD);
    const lastAttempt = inspect(late);
    await endOfflineOwner();
    expect(await ending).toEqual({ queued: true });
    expect(browser.localStorage.getItem(busy)).toBe(null);
    const other = (await journal.activateOwner({ db: owner.db, uid: owner.uid + 1 })).owner;
    await respond(late, () => late.succeed([{ id: 13 }]));
    await confirmRead(wire);
    expect(await plugin.keyedEntries(HANDLER)).toEqual([]);
    expect(await journal.list(other)).toEqual([]);
    expect(await journal.list(owner).catch((error) => error.code)).toBe("owner_changed");
    const recoveredOwner = (await journal.activateOwner(owner)).owner;
    const { revision, wrappedKey } = await journal.getKeys(recoveredOwner);
    const queueKey = await unwrapQueueKey(wrappedKey, TEST_WRAP_KEY);
    expect(await journal.updateKeys(recoveredOwner, { queueKey }, revision)).toBe(true);
    const retained = (await journal.list(recoveredOwner)).find(({ key }) => key === lastAttempt.op);
    expect(retained.state).toBe("pending");
    const lateTrace = (await journal.listTraces(recoveredOwner)).find(
        ({ span_id }) => span_id === lastAttempt.trace.span_id
    );
    expect(lateTrace.endedAt).toBe(undefined);
    expect(wire.requests.every(({ url }) => [GUARD, READ].includes(url))).toBe(true);
    expect(wire.aborts).toEqual([]);
});

for (const [index, [frame, connectionLost]] of invalidFrames.entries()) {
    test(`The keyed sender retains an operation after invalid reply frame ${
        index + 1
    }`, async () => {
        const fixture = await makeNativeSender();
        await checkInvalidKeyedFrame(fixture, frame, connectionLost);
        await fixture.locks.request("offline-keyed-send", () => {});
    });
}

test("A successful read recovers from a failed connection while its guarded trace is being saved", async () => {
    const { journal, locks, owner, plugin, submit, wire, respond } = await makeNativeSender();
    const writing = Promise.withResolvers();
    const release = Promise.withResolvers();
    const submitted = submit({ target: 12, label: "Keep the change until a confirmed reply" });
    const original = await wire.take(GUARD);
    const envelope = inspect(original);
    patchWithCleanup(journal, {
        async noteTraceOutcome(owner, span, outcome) {
            if (span.span_id === envelope.trace.span_id) {
                writing.resolve();
                await release.promise;
            }
            return super.noteTraceOutcome(owner, span, outcome);
        },
    });
    const replied = respond(original, () => original.raw("Bad gateway", 502));
    try {
        await writing.promise;
        expect(plugin.isOffline()).toBe(true);
        await confirmRead(wire);
        expect(plugin.isOffline()).toBe(false);
        expect((await findTrace(journal, owner, envelope)).endedAt).toBe(undefined);
        expect(wire.requests.filter(({ url }) => url === GUARD)).toEqual([original]);
    } finally {
        release.resolve();
    }
    await replied;
    expect(await submitted).toEqual({ queued: true });
    expect(await findTrace(journal, owner, envelope)).toMatchObject({
        outcome: "connection_lost",
        acknowledged: false,
    });
    const replay = await wire.take(GUARD);
    expect(inspect(replay)).toMatchObject({ op: envelope.op, resend: true });
    await respond(replay, () => replay.succeed(true));
    await locks.request("offline-keyed-send", () => {});
    expect(await journal.next(owner)).toBe(null);
});

for (const result of [false, null]) {
    test(`The keyed sender returns a valid ${result} result`, async () => {
        const fixture = await makeNativeSender();
        await checkKeyedResult(fixture, result);
        await fixture.locks.request("offline-keyed-send", () => {});
    });
}

for (const scenario of ["original_wins", "replay_wins", "original_fails"]) {
    test(`The keyed sender settles the right operation when ${scenario}`, async () => {
        const fixture = await makeNativeSender();
        const readParams =
            scenario === "replay_wins" ? fixture.page.markKeyedRevalidationRequest({}) : undefined;
        await checkLateReplies(fixture, scenario, readParams);
        await fixture.locks.request("offline-keyed-send", () => {});
    });
}

for (const code of [404, "not_ready", "changed"]) {
    test(`The keyed sender rechecks guard readiness after ${code}`, async () => {
        const fixture = await makeNativeSender();
        await checkGuardUnavailable(fixture, code);
        await fixture.locks.request("offline-keyed-send", () => {});
    });
}

for (const newerHold of [false, true]) {
    test(`A changed guard refreshes without a read and ${
        newerHold ? "preserves a newer hold" : "resends with the new hash"
    }`, async () => {
        const {
            bootChecks,
            journal,
            locks,
            owner,
            plugin,
            readiness,
            scopeWire,
            submit,
            wire,
            respond,
        } = await makeNativeSender();
        const submitted = submit({ target: 12 });
        const first = await wire.take(GUARD);
        const envelope = inspect(first);
        const start = scopeWire.requests.length;
        bootChecks.held = true;
        readiness.hash += "-next";
        await respond(first, () => first.fail(`${ERROR_PREFIX}OfflineGuardUnavailable`, "changed"));
        expect(await submitted).toEqual({ queued: true });

        const scope = await scopeWire.at(start);
        expect(scope.url).toBe(SESSION_INFO);
        const hold = await journal.senderHold(owner);
        expect(hold).toMatchObject({ reason: "changed", v: envelope.v });
        scope.succeed(sessionInfo(readiness.hash));
        const ready = await scopeWire.at(start + 1);
        expect(ready.url).toBe(READY);
        const checking = plugin.revalidateKeyed(HANDLER);
        const replacement = { ...hold, token: browser.crypto.randomUUID() };
        if (newerHold) {
            await journal.senderHold(owner, replacement);
        }
        ready.succeed({ ready: true, registry_hash: readiness.hash, v: envelope.v });
        if (newerHold) {
            expect(await checking).toBe(null);
            await locks.request("offline-keyed-send", () => {});
            expect(await journal.senderHold(owner)).toEqual(replacement);
            expect((await journal.next(owner)).key).toBe(envelope.op);
            expect(wire.requests).toEqual([first]);
        } else {
            const replay = await wire.take(GUARD);
            expect(inspect(replay)).toMatchObject({
                op: envelope.op,
                ready: readiness.hash,
                v: envelope.v,
                resend: true,
            });
            await respond(replay, () => replay.succeed(true));
            await locks.request("offline-keyed-send", () => {});
            expect(await journal.list(owner)).toEqual([]);
        }
        expect(scopeWire.requests.slice(start).map(({ url }) => url)).toEqual([
            SESSION_INFO,
            READY,
        ]);
    });
}

for (const [title, check] of [
    ["retains work after XHR setup fails", checkFailedKeyedSetup],
    ["ignores expiry from superseded attempts", checkSupersededExpiry],
    ["retains work while the guard is unavailable", checkKeyedDelivery],
    ["settles operations despite trace write failures", checkTraceFailures],
    ["does not mark a cancelled launch as attempted", checkCancelledLaunch],
    ["coordinates replay with peer tabs", checkPeerCoordination],
    ["reconciles abandoned traces on boot", checkOfflineBootTraces],
    ["recovers from a journal read failure", checkStorageRecovery],
    ["keeps refused, blocked and paused outcomes distinct", checkReviewOutcomes],
]) {
    test(`The keyed sender ${title}`, async () => {
        const fixture = await makeNativeSender();
        await check(fixture);
        await fixture.locks.request("offline-keyed-send", () => {});
    });
}

for (const receipt of [false, true]) {
    test(`The keyed sender settles ${
        receipt ? "a matching receipt" : "a committed result"
    } when all reply evidence writes fail`, async () => {
        const { journal, locks, name, owner, plugin, submit, wire, respond } =
            await makeNativeSender({ loseTraceEvidence: true });
        const submitted = submit({ target: 12 });
        const first = await wire.take(GUARD);
        const envelope = inspect(first);
        const { attempt, writer } = await findTrace(journal, owner, envelope);
        const peer = await openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
        after(() => peer.close());
        const abandoned = await peer.startTrace(owner, envelope.op);
        const abandonedRow = (await peer.listTraces(owner)).find(
            (row) => row.attempt === abandoned.attempt
        );
        peer.close();
        await locks.request(`offline-keyed-trace:${abandonedRow.writer}`, () => {});
        expect(await submit({ target: 13 })).toEqual({ queued: true });
        const [, next] = await journal.list(owner);
        const failures = [];
        const watermarkWrites = [];
        let failEvidence = true;
        patchWithCleanup(IDBObjectStore.prototype, {
            put(record, key) {
                if (failEvidence && this.transaction.db.name === name("offline_queue")) {
                    if (
                        (this.name === "trace" && record.attempt === attempt) ||
                        (this.name === "scope" &&
                            key?.[2] === "trace-outcome" &&
                            key.at(-1) === attempt)
                    ) {
                        failures.push(this.name);
                        throw new DOMException("Reply evidence could not be written", "AbortError");
                    }
                    if (this.name === "counters" && record.settled === envelope.seq) {
                        watermarkWrites.push(record.settled);
                    }
                }
                return super.put(...arguments);
            },
        });
        const warnings = [];
        patchWithCleanup(console, {
            warn(message, details) {
                if (details?.span_id === envelope.trace.span_id) {
                    warnings.push(message);
                } else {
                    super.warn(...arguments);
                }
            },
        });
        const result = [{ id: 12 }];
        await respond(first, () =>
            first.succeed(
                receipt
                    ? {
                          offline_applied: {
                              key: envelope.op,
                              res_ids: { id: 12 },
                              withheld: false,
                          },
                      }
                    : result
            )
        );
        expect(await submitted).toEqual(receipt ? { queued: true } : { applied: true, result });
        expect(failures).toEqual(["trace", "trace", "scope"]);
        expect(watermarkWrites).toEqual([envelope.seq]);
        expect(warnings).toEqual([
            "offline_queue: trace_finish_failed",
            "offline_queue: trace_outcome_unavailable",
        ]);
        expect(plugin.keyedStorageUnavailable()).toBe(false);
        expect((await findTrace(journal, owner, envelope)).endedAt).toBe(undefined);

        const second = await wire.take(GUARD);
        expect(inspect(second)).toMatchObject({
            op: next.key,
            seq: envelope.seq + 1,
            settled: envelope.seq,
        });
        await respond(second, () => second.succeed(true));
        await locks.request("offline-keyed-send", () => {});
        expect(await journal.list(owner)).toEqual([]);

        failEvidence = false;
        journal.close();
        await locks.request(`offline-keyed-trace:${writer}`, () => {});
        const rebooted = await openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
        after(() => rebooted.close());
        expect(await rebooted.markInterrupted(owner)).toBe(1);
        expect(await findTrace(rebooted, owner, envelope)).toMatchObject({
            outcome: "unresolved",
            acknowledged: false,
        });
        const recovered = (await rebooted.listTraces(owner)).find(
            (row) => row.attempt === abandoned.attempt
        );
        expect(recovered).toMatchObject({
            key: envelope.op,
            outcome: "interrupted",
            acknowledged: false,
        });
        expect(await rebooted.markInterrupted(owner)).toBe(0);
    });
}

test("The keyed sender retries a connection loss without returning a receipt as a business result", async () => {
    const { plugin, submit, wire, journal, owner, respond, locks } = await makeNativeSender();
    const replyOnly = submit({ target: 12, label: "Receipt is not a business result" });
    const receipt = await wire.take(GUARD);
    plugin.setOffline(true);
    receipt.succeed({
        offline_applied: { key: inspect(receipt).op, res_ids: { id: 12 }, withheld: false },
    });
    expect(await replyOnly).toEqual({ queued: true });
    expect(plugin.isOffline()).toBe(true);
    await confirmRead(wire);
    await plugin._keyedConfigs.get(HANDLER).check;
    expect(plugin.getKeyedReadiness(HANDLER)).not.toBe(null);

    const connectionLost = submit({ target: 12, label: "Connection drops" });
    const lost = await wire.take(GUARD);
    lost.disconnect();
    expect(await connectionLost).toEqual({ queued: true });
    expect(wire.received.get(lost.body.id).error).toBeInstanceOf(ConnectionLostError);
    expect(plugin.isOffline()).toBe(true);
    const lostEnvelope = inspect(lost);
    expect(await findTrace(journal, owner, lostEnvelope)).toMatchObject({
        acknowledged: false,
        outcome: "connection_lost",
    });
    await confirmRead(wire);
    const recovered = await wire.take(GUARD);
    const recoveredEnvelope = inspect(recovered);
    const { op } = recoveredEnvelope;
    expect(op).toBe(lostEnvelope.op);
    await respond(recovered, () =>
        recovered.raw(
            JSON.stringify({
                jsonrpc: "2.0",
                id: lost.body.id,
                result: [{ id: 12 }],
            }),
            200
        )
    );
    expect(wire.received.has(recovered.body.id)).toBe(false);
    expect((await journal.list(owner)).map(({ key, state }) => [key, state])).toEqual([
        [op, "pending"],
    ]);
    expect(await findTrace(journal, owner, recoveredEnvelope)).toMatchObject({
        acknowledged: false,
        outcome: "ambiguous",
    });
    expect(plugin.isOffline()).toBe(false);
    await locks.request("offline-keyed-send", () => {});
    plugin.setOffline(true);
    await confirmRead(wire);
    const resend = await wire.take(GUARD);
    expect(inspect(resend)).toMatchObject({ op, resend: true });
    await respond(resend, () => resend.succeed([{ id: 12 }]));
    expect(await journal.list(owner)).toEqual([]);

    await locks.request("offline-keyed-send", () => {});
});

function pageModule(name, overrides) {
    const { loader } = odoo;
    return loader.factories
        .get(name)
        .fn((dependency) =>
            Object.hasOwn(overrides, dependency)
                ? overrides[dependency]
                : loader.require(dependency)
        );
}

async function makeSenderPage(
    wrapKey,
    { onReady, warmOffline = false, offlineBoot = false, project } = {}
) {
    const { timeOrigin } = browser.performance;
    const requestStart = browser.performance.now();
    const performance = {
        timeOrigin,
        getEntriesByType: () => [{ requestStart, responseStart: requestStart }],
    };
    const pageRegistry = new Registry();
    pageRegistry.category("offline_handlers").add(HANDLER, { ...handler, project });
    const pageBus = new EventBus();
    const forward = ({ type, detail }) => pageBus.trigger(type, detail);
    for (const type of ["RPC:REQUEST", "RPC:RESPONSE", "CLEAR-CACHES"]) {
        rpcBus.addEventListener(type, forward);
        after(() => rpcBus.removeEventListener(type, forward));
    }
    const imports = {
        "@web/core/network/rpc": { rpc, rpcBus: pageBus, ConnectionLostError },
        "@web/core/registry": { registry: pageRegistry },
    };
    const scope = pageModule("@web/core/offline/offline_scope", {
        ...imports,
        "@web/core/browser/browser": {
            location: mockLocation,
            browser: new Proxy(browser, {
                get(target, key) {
                    if (key === "performance") {
                        return performance;
                    }
                    if (key === "addEventListener") {
                        return target.addEventListener.bind(target);
                    }
                    return key === "location" ? mockLocation : Reflect.get(target, key, target);
                },
            }),
        },
    });
    const services = new Resource();
    const { OfflinePlugin: PagePlugin, markKeyedRevalidationRequest } = pageModule(
        "@web/core/offline/offline_plugin",
        {
            ...imports,
            "@web/core/offline/offline_scope": scope,
            "@web/core/services": { services },
        }
    );
    const app = new App({ plugins: services, config: { env: { bus: new EventBus() } } });
    await app.pluginManager.ready;
    const plugin = app.pluginManager.getPlugin(PagePlugin);
    const journal = await scope.getOfflineJournal();
    after(() => {
        destroyApp(app);
        journal.close();
    });
    const owner = await (offlineBoot ? scope.getActiveOwner() : scope.registerOnlineOwner());
    const prepareQueueKey = () => scope.prepareQueueKey(wrapKey);
    plugin.configureKeyed(HANDLER, {
        async revalidate({ registryHash }) {
            await scope.prepareQueueKey(wrapKey, { create: warmOffline });
            await onReady?.(journal, owner);
            return { ready: true, registryHash };
        },
        prepareQueueKey,
    });
    return { app, journal, owner, plugin, scope, markKeyedRevalidationRequest };
}

async function readJournalStore(name, query) {
    const read = (request) =>
        new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    const db = await read(indexedDB.open("offline_queue"));
    try {
        return await read(query(db.transaction(name).objectStore(name)));
    } finally {
        db.close();
    }
}

function storedKeyRecords() {
    const range = IDBKeyRange.bound(["key"], ["key", []], false, true);
    return readJournalStore("scope", (store) => store.getAll(range));
}

test("A trusted cold boot starts authenticated replay on the normal ping without waiting for a form patch", async () => {
    const { namespace } = nativeStorage(["offline_queue"]);
    const locks = scopedLocks(namespace);
    const wire = setupWire([GUARD, PING, SESSION_INFO, READY]);
    freezeTime();
    await makeMockServer();
    const { app, journal, owner, scope } = await makeSenderPage(TEST_WRAP_KEY);
    after(() => browser.localStorage.removeItem(`crm_offline_busy:${owner.db}:${owner.uid}`));
    expect(await scope.prepareQueueKey(TEST_WRAP_KEY)).toBeInstanceOf(CryptoKey);
    const registryHash = session.registry_hash;
    const companies = sessionInfo(registryHash).user_companies;
    const companyIds = user.context.allowed_company_ids || [companies.current_company];
    const generation = browser.crypto.randomUUID();
    await journal.setBootReady(owner, "/odoo", { generation, registryHash, resources: [] });
    await journal.setIntakeReadiness(owner, companyIds, registryHash, { ready: true, v: 1 });
    const { request } = handler.prepare({ target: 11, label: "Accepted before restart" });
    const pending = await journal.intake(
        owner,
        {
            value: { name: HANDLER, intake: "offline", request },
            v: 1,
        },
        { assured: true }
    );
    destroyApp(app);
    journal.close();

    mockLocation.assign("/odoo/crm");
    for (const [name, value] of [
        ["epoch", owner.epoch],
        ["generation", generation],
    ]) {
        const key = `data-odoo-offline-${name}`;
        document.documentElement.setAttribute(key, value);
        after(() => document.documentElement.removeAttribute(key));
    }
    const cold = await makeSenderPage(TEST_WRAP_KEY, { offlineBoot: true });
    const readiness = await cold.journal.getIntakeReadiness(cold.owner, companyIds, registryHash);
    const intake = { ...readiness, owner: cold.owner, companyIds };
    const paint = Promise.withResolvers();
    after(paint.resolve);
    let checking = false;
    cold.plugin.configureKeyed(HANDLER, {
        getOfflineIntake: () => intake,
        onCheckStart({ onlineBoot }) {
            expect(onlineBoot).toBe(false);
            checking = true;
            return () => {
                checking = false;
            };
        },
        onScopeCheck: () => paint.promise,
        revalidate({ owner: verifiedOwner }) {
            expect(checking).toBe(true);
            expect(verifiedOwner).toBe(cold.owner);
            return rpc(READY);
        },
    });
    cold.plugin.setOffline(true);
    const op = { target: 12, label: "Keep working after an offline restart" };
    expect(await cold.plugin.submit(HANDLER, op)).toMatchObject({ refused: true });
    await cold.plugin.bootKeyed(HANDLER, await cold.journal.getActiveOwner());
    expect(await cold.plugin.submit(HANDLER, op)).toEqual({ queued: true });
    const [restored, entry] = await cold.journal.list(cold.owner);
    expect(restored.key).toBe(pending.key);
    expect(cold.plugin.getKeyedReadiness(HANDLER)).toBe(undefined);
    expect(wire.requests).toEqual([]);

    await advanceTime(2000);
    const ping = await wire.take(PING);
    expect(cold.plugin.isOffline()).toBe(true);
    ping.succeed(true);
    const sessionCheck = await wire.take(SESSION_INFO);
    expect(wire.requests.map(({ url }) => url)).toEqual([PING, SESSION_INFO]);
    sessionCheck.succeed(sessionInfo(registryHash));
    const guardCheck = await wire.take(READY);
    expect(wire.requests.map(({ url }) => url)).toEqual([PING, SESSION_INFO, READY]);
    guardCheck.succeed({ ready: true, registryHash, v: 1 });
    const send = await wire.take(GUARD);
    expect(inspect(send)).toMatchObject({
        op: pending.key,
        owner: `${owner.db}:${owner.uid}`,
        intake: "offline",
        ready: registryHash,
    });
    expect(cold.scope.getOfflineBootEpoch()).toBe(owner.epoch);
    await turn(cold.plugin, () => send.succeed(true));
    const later = await wire.take(GUARD);
    expect(inspect(later)).toMatchObject({
        op: entry.key,
        seq: pending.seq + 1,
        settled: pending.seq,
    });
    await turn(cold.plugin, () => later.succeed(true));
    await locks.request("offline-keyed-send", () => {});
    expect(await cold.journal.list(cold.owner)).toEqual([]);
});

test("The keyed sender projects settlement without reopening unrelated payloads", async () => {
    const { namespace } = nativeStorage(["offline_queue"]);
    const locks = scopedLocks(namespace);
    const wire = setupWire([GUARD, READ]);
    onRpc(SESSION_INFO, () => sessionInfo(session.registry_hash));
    freezeTime();
    await makeMockServer();
    const { journal, owner, plugin } = await makeSenderPage(TEST_WRAP_KEY, {
        warmOffline: true,
        project: ({ request }) => ({ target: request.params.args[0][0] }),
    });
    after(() => browser.localStorage.removeItem(`crm_offline_busy:${owner.db}:${owner.uid}`));
    await plugin.bootKeyed(HANDLER, owner, { eager: true });
    plugin.setOffline(true);
    for (const target of [12, 13]) {
        expect(await plugin.submit(HANDLER, { target, label: `Private input ${target}` })).toEqual({
            queued: true,
        });
    }
    const readKeys = [];
    patchWithCleanup(journal, {
        list(owner, options) {
            readKeys.push(options?.keys);
            return super.list(owner, options);
        },
    });
    const { revision, entries } = await plugin.keyedProjection();
    const [first, second] = entries.sort((left, right) => left.seq - right.seq);
    expect(entries.map(({ route, value }) => [route.target, value])).toEqual([
        [12, undefined],
        [13, undefined],
    ]);
    expect(await plugin.keyedReviewKeys(HANDLER, first.seq, 1)).toEqual([second.key]);
    await confirmRead(wire);
    const send = await wire.take(GUARD);
    expect(inspect(send).op).toBe(first.key);
    await turn(plugin, () => send.succeed(true));
    const next = await wire.take(GUARD);
    const delta = await plugin.keyedProjection(revision);
    expect(delta).toMatchObject({ reset: false, entries: [{ key: first.key }] });
    expect(Object.keys(delta.entries[0])).toEqual(["key"]);
    expect(readKeys).toEqual([]);
    const details = await plugin.keyedEntries(HANDLER, { keys: [second.key] });
    expect(details.map(({ key }) => key)).toEqual([second.key]);
    expect(readKeys).toEqual([[second.key]]);
    await turn(plugin, () => next.succeed(true));
    await locks.request("offline-keyed-send", () => {});
});

test("First guarded dispatch reuses the committed head before reading the next entry", async () => {
    const { busy, journal, locks, owner, submit, wire } = await makeNativeSender();
    await locks.request("offline-keyed-send", () => {});
    const prior = await journal.intake(owner, { value: {} }, { assured: true });
    expect(await journal.settle(owner, prior.key, { state: "retired" })).toBe(true);

    let headReads = 0;
    patchWithCleanup(journal, {
        next(...args) {
            headReads++;
            return super.next(...args);
        },
    });
    const save = submit({ target: 12, label: "Fresh change" });
    const request = await wire.take(GUARD);
    const result = [{ id: 90 }];
    try {
        expect(headReads).toBe(0);
        const envelope = inspect(request);
        expect(envelope).toMatchObject({
            journal: prior.journal,
            seq: prior.seq + 1,
            settled: prior.seq,
            resend: false,
        });
        expect(request.body.params).toMatchObject({
            args: [[12], { name: "Fresh change" }],
            kwargs: { specification: { id: {} }, next_id: 90 },
        });
        expect(await journal.list(owner)).toMatchObject([
            { key: envelope.op, state: "pending", attempted: true },
        ]);
        expect(await journal.listTraces(owner)).toMatchObject([
            { key: envelope.op, ...envelope.trace },
        ]);
    } finally {
        request.succeed(result);
    }
    expect(await save).toEqual({ applied: true, result });
    expect(headReads).toBe(1);
    expect(await journal.list(owner)).toEqual([]);
    expect(browser.localStorage.getItem(busy)).toBe(null);
});

test("A shell retired during reservation prevents the keyed request from leaving", async () => {
    const { namespace } = nativeStorage(["offline_queue", "webclient_menu"]);
    await new NativeIndexedDB("webclient_menu", session.registry_hash).write("menu", []);
    const locks = scopedLocks(namespace);
    const wire = setupWire([GUARD]);
    onRpc(SESSION_INFO, () => sessionInfo(session.registry_hash));
    freezeTime();
    await makeMockServer();
    const { app, journal, owner, plugin, scope } = await makeSenderPage(TEST_WRAP_KEY);
    let busyCleanup;
    patchWithCleanup(plugin, {
        _clearEndedBusyFlag(...args) {
            return (busyCleanup = super._clearEndedBusyFlag(...args));
        },
    });
    after(() => browser.localStorage.removeItem(`crm_offline_busy:${owner.db}:${owner.uid}`));
    after(async () => {
        destroyApp(app);
        await Promise.all([busyCleanup, scope.readOfflineMenuCache(false)]);
        const cache = await window.caches.open("odoo-sw-cache");
        await cache.delete(`/.odoo-offline-worker/v1/${owner.epoch}/retired/`);
    });
    await plugin.bootKeyed(HANDLER, owner, { eager: true });
    const reserved = Promise.withResolvers();
    const release = Promise.withResolvers();
    patchWithCleanup(journal, {
        async _appendTrace(expectedOwner, record) {
            const resend = await super._appendTrace(expectedOwner, record);
            reserved.resolve(record);
            await release.promise;
            return resend;
        },
    });
    const pending = plugin.submit(HANDLER, { target: 12, label: "Wait until sign-in" });
    let record;
    try {
        record = await reserved.promise;
        await retireOfflineShell(owner.epoch);
        expect(await journal.getActiveOwner()).toEqual(owner);
        expect(scope.getBoundOfflineOwner()).toEqual(owner);
    } finally {
        release.resolve();
    }
    expect(await pending).toEqual({ queued: true });
    await locks.request("offline-keyed-send", () => {});
    expect(wire.requests).toHaveLength(0);
    const entry = await journal.next(owner);
    expect(entry).toMatchObject({ key: record.key, state: "pending", attempted: false });
    expect(await scope.getActiveOwner()).toBe(null);
});

for (const expiryRoute of ["guarded", "ordinary"]) {
    test(`Session expiry on ${expiryRoute} RPC hides work until its owner signs in again`, async () => {
        const { namespace } = nativeStorage(["offline_queue"]);
        const locks = scopedLocks(namespace);
        const ordinaryRead = `${BASELINE}/${MODEL}/web_read`;
        const wire = setupWire([GUARD, READ, ordinaryRead]);
        onRpc(SESSION_INFO, () => sessionInfo(session.registry_hash));
        patchWithCleanup(session, { browser_cache_secret: "31".repeat(32) });
        freezeTime();
        await makeMockServer();
        const { app, journal, owner, plugin, scope } = await makeSenderPage(TEST_WRAP_KEY, {
            warmOffline: true,
        });
        const busyKey = `crm_offline_busy:${owner.db}:${owner.uid}`;
        after(() => browser.localStorage.removeItem(busyKey));
        await plugin.bootKeyed(HANDLER, owner, { eager: true });
        expect(plugin.getKeyedReadiness(HANDLER).owner).toEqual(owner);
        plugin.setOffline(true);
        for (const target of [12, 13]) {
            expect(await plugin.submit(HANDLER, { target, label: `Change ${target}` })).toEqual({
                queued: true,
            });
        }
        const queued = await journal.list(owner);
        expect(queued.map(({ seq, state }) => [seq, state])).toEqual([
            [1, "pending"],
            [2, "pending"],
        ]);
        expect(await scope.getReadKey()).toBeInstanceOf(CryptoKey);
        expect(await scope.getQueueKey()).toBeInstanceOf(CryptoKey);
        expect(
            (await storedKeyRecords()).filter((record) => record instanceof CryptoKey)
        ).toHaveLength(2);

        const purged = Promise.withResolvers();
        after(scope.registerPurge((endedOwner, reason) => purged.resolve({ endedOwner, reason })));
        const message = "Sign in again to send your changes";
        const signIn = scope.navigateAfterOfflineSignOut(message);
        const expiryFrame = JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: 100, message: "Session expired", data: { name: SESSION_EXPIRED } },
        });
        let expired;
        if (expiryRoute === "guarded") {
            await confirmRead(wire);
            expired = await wire.take(GUARD);
            expect(inspect(expired).op).toBe(queued[0].key);
            expect(scope.isKeyedRequest(expired.request.settings.xhr)).toBe(true);
            expired.raw(expiryFrame, 200);
        } else {
            const response = rpc(ordinaryRead, {
                model: MODEL,
                method: "web_read",
                args: [[12], { id: {} }],
                kwargs: {},
            });
            expired = await wire.take(ordinaryRead);
            expect(Object.hasOwn(expired.body.params, "offline")).toBe(false);
            expect(scope.isKeyedRequest(expired.request.settings.xhr)).toBe(false);
            expired.raw(expiryFrame, 200);
            await expect(response).rejects.toThrow(RPCError);
        }
        expect(await purged.promise).toEqual({ endedOwner: owner, reason: "session_expired" });
        await signIn;
        const login = new URL(mockLocation.href);
        expect(login.pathname).toBe("/web/login");
        expect([...login.searchParams]).toEqual([
            ["db", owner.db],
            ["message", message],
        ]);
        const paused = await readJournalStore("queue", (store) => store.getAll());
        expect(
            paused
                .sort((left, right) => left.seq - right.seq)
                .map(({ key, seq, state, reason }) => [key, seq, state, reason])
        ).toEqual(queued.map(({ key, seq }) => [key, seq, "paused", "session_expired"]));
        await locks.request("offline-keyed-send", () => {});
        const response = wire.received.get(expired.body.id);
        expect(response.data.id).toBe(expired.body.id);
        expect(response.error.exceptionName).toBe(SESSION_EXPIRED);
        expect(await journal.getActiveOwner()).toBe(null);
        expect(await journal.getOwnerEnd(owner.epoch)).toBe("signed_out");
        expect(await scope.getActiveOwner()).toBe(null);
        expect(await scope.getReadKey()).toBe(null);
        expect(await scope.getQueueKey()).toBe(null);
        const endedRecords = await storedKeyRecords();
        expect(endedRecords.filter((record) => record instanceof CryptoKey)).toHaveLength(0);
        expect(
            endedRecords.filter((record) => record?.wrappedKey instanceof ArrayBuffer)
        ).toHaveLength(1);
        expect(await plugin.keyedEntries(HANDLER)).toEqual([]);
        expect(await journal.list(owner).catch((error) => error.code)).toBe("owner_changed");
        const beforeSignIn = wire.requests
            .filter(({ url }) => url === GUARD)
            .map(({ body }) => body.params.offline.op);
        expect(beforeSignIn).toEqual(expiryRoute === "guarded" ? [queued[0].key] : []);
        destroyApp(app);

        serverState.userId = owner.uid + 1;
        const other = await makeSenderPage("24".repeat(32));
        expect(other.owner.uid).toBe(owner.uid + 1);
        await other.plugin.bootKeyed(HANDLER, other.owner, { eager: true });
        expect(other.plugin.getKeyedReadiness(HANDLER).owner).toEqual(other.owner);
        expect(await other.scope.getQueueKey()).toBe(null);
        expect(await other.plugin.keyedEntries(HANDLER)).toEqual([]);
        expect(await other.journal.list(other.owner)).toEqual([]);
        expect(wire.requests.filter(({ url }) => url === GUARD)).toHaveLength(beforeSignIn.length);
        destroyApp(other.app);

        serverState.userId = owner.uid;
        const signedIn = await makeSenderPage(TEST_WRAP_KEY, {
            async onReady(journal, recoveredOwner) {
                expect(
                    (await journal.list(recoveredOwner)).map(({ key, seq, state, reason }) => [
                        key,
                        seq,
                        state,
                        reason,
                    ])
                ).toEqual(queued.map(({ key, seq }) => [key, seq, "paused", "session_expired"]));
            },
        });
        expect(signedIn.owner.uid).toBe(owner.uid);
        expect(signedIn.owner.epoch).not.toBe(owner.epoch);
        expect(await signedIn.scope.getQueueKey()).toBe(null);
        await signedIn.plugin.bootKeyed(HANDLER, signedIn.owner);
        expect(await signedIn.scope.getQueueKey()).toBeInstanceOf(CryptoKey);
        const replayed = [];
        for (const entry of queued) {
            const replay = await wire.take(GUARD);
            const envelope = inspect(replay);
            replayed.push(envelope.op);
            expect(envelope).toMatchObject({
                journal: entry.journal,
                owner: `${owner.db}:${owner.uid}`,
                seq: entry.seq,
                resend: expiryRoute === "guarded" && entry.seq === 1,
            });
            await turn(signedIn.plugin, () => replay.succeed(true));
        }
        await locks.request("offline-keyed-send", () => {});
        expect(replayed).toEqual(queued.map(({ key }) => key));
        expect(await signedIn.plugin.keyedEntries(HANDLER)).toEqual([]);
        expect(await signedIn.journal.list(signedIn.owner)).toEqual([]);
    });
}

test("Only a matching create receipt releases its dependent move", async () => {
    const { namespace } = nativeStorage(["offline_queue"]);
    const locks = scopedLocks(namespace);
    const wire = setupWire([GUARD, READ]);
    onRpc(SESSION_INFO, () => sessionInfo(session.registry_hash));
    freezeTime();
    await makeMockServer();
    const { journal, owner, plugin, scope } = await makeSenderPage(TEST_WRAP_KEY, {
        warmOffline: true,
    });
    after(() => browser.localStorage.removeItem(`crm_offline_busy:${owner.db}:${owner.uid}`));
    await plugin.bootKeyed(HANDLER, owner, { eager: true });
    const submit = (operation) => plugin.submit(HANDLER, operation);
    for (const kind of ["matching", "wrong key", "empty"]) {
        await locks.request("offline-keyed-send", () => {});
        expect(await scope.prepareQueueKey(TEST_WRAP_KEY)).toBeInstanceOf(CryptoKey);
        plugin.setOffline(true);
        expect(await submit({ creates: true, label: "Create an opportunity" })).toEqual({
            queued: true,
        });
        const [create] = await journal.list(owner);
        const move = {
            target: create.key,
            dependency: create.key,
            label: "Move the pending opportunity",
        };
        expect(await submit(move)).toEqual({ queued: true });
        const [, dependent] = await journal.list(owner);
        expect(dependent).toMatchObject({ dependency: create.key, state: "pending" });
        await confirmRead(wire);
        const attempt = await wire.take(GUARD);
        const envelope = inspect(attempt);
        expect(envelope.op).toBe(create.key);
        const sent = wire.requests.filter(({ url }) => url === GUARD).length;
        const receipt = { key: create.key, res_ids: { id: 85 }, withheld: false };
        const offline_applied =
            kind === "empty"
                ? null
                : kind === "wrong key"
                ? { ...receipt, key: dependent.key }
                : receipt;

        await turn(plugin, () => attempt.succeed({ offline_applied }));
        if (kind === "matching") {
            const moved = await wire.take(GUARD);
            expect(inspect(moved).op).toBe(dependent.key);
            expect(moved.body.params.args[0]).toEqual([85]);
            await turn(plugin, () => moved.succeed(true));
            expect(await journal.list(owner)).toEqual([]);
        } else {
            await locks.request("offline-keyed-send", () => {});
            const entries = await plugin.keyedEntries(HANDLER);
            expect(entries.map(({ key, state, reason }) => [key, state, reason])).toEqual([
                [create.key, "pending", undefined],
                [dependent.key, "pending", undefined],
            ]);
            expect(await journal.next(owner)).toMatchObject({
                key: create.key,
                journal: create.journal,
                seq: create.seq,
            });
            expect(entries[1].dependency).toBe(create.key);
            expect(entries[1].value.request.params.args[0]).toEqual([create.key]);
            const slot = [owner.db, owner.uid, owner.epoch, create.key];
            expect(await readJournalStore("placeholders", (store) => store.getKey(slot))).toBe(
                undefined
            );
            expect(await findTrace(journal, owner, envelope)).toMatchObject({
                acknowledged: true,
                outcome: "mismatch",
            });
            expect(plugin.isOffline()).toBe(false);
            plugin.setOffline(true);
            expect(await submit({ ...move, intake: "offline" })).toEqual({ queued: true });
            await locks.request("offline-keyed-send", () => {});
            const lateDependent = (await journal.list(owner)).at(-1);
            expect(lateDependent).toMatchObject({ dependency: create.key, state: "pending" });
            expect(lateDependent.value.request.params.args[0]).toEqual([create.key]);
            expect(wire.requests.filter(({ url }) => url === GUARD)).toHaveLength(sent);

            await confirmRead(wire);
            const replay = await wire.take(GUARD);
            const resent = inspect(replay);
            expect(resent).toEqual({ ...envelope, resend: true, trace: resent.trace });
            replay.succeed({ offline_applied: receipt });
            for (const entry of [dependent, lateDependent]) {
                const moved = await wire.take(GUARD);
                expect(inspect(moved).op).toBe(entry.key);
                expect(moved.body.params.args[0]).toEqual([85]);
                await turn(plugin, () => moved.succeed(true));
            }
            await locks.request("offline-keyed-send", () => {});
            expect(await journal.list(owner)).toEqual([]);
        }
    }
});

test("An assured page queues through a second outage without storing an idle wrapped copy", async () => {
    const { namespace } = nativeStorage(["offline_queue"]);
    const locks = scopedLocks(namespace);
    const wire = setupWire([GUARD, READ, READY]);
    onRpc(SESSION_INFO, () => sessionInfo(session.registry_hash));
    freezeTime();
    await makeMockServer();
    const { journal, owner, plugin, scope } = await makeSenderPage(TEST_WRAP_KEY, {
        warmOffline: true,
    });
    const busy = `crm_offline_busy:${owner.db}:${owner.uid}`;
    after(() => browser.localStorage.removeItem(busy));
    await plugin.bootKeyed(HANDLER, owner, { eager: true });
    const { wrappedKey } = await journal.getKeys(owner);
    const readWrappedCopies = async () =>
        (await readJournalStore("scope", (store) => store.getAll())).filter(
            (row) => row.wrappedKey instanceof ArrayBuffer
        );

    for (const seq of [1, 2]) {
        const target = 10 + seq;
        const label = `Change ${seq}`;
        const requestsBeforeCut = wire.requests.length;
        plugin.setOffline(true);
        expect(await plugin.submit(HANDLER, { target, label })).toEqual({ queued: true });
        expect(wire.requests).toHaveLength(requestsBeforeCut);
        const [pending] = await readJournalStore("queue", (store) => store.getAll());
        expect(pending).toMatchObject({ seq, state: "pending" });
        const recovery = await readWrappedCopies();
        expect(recovery).toEqual([wrappedKey]);
        const key = await unwrapQueueKey(recovery[0], TEST_WRAP_KEY);
        expect(await new Crypto(key).decrypt(pending.ciphertext)).toMatchObject({
            value: { request: { params: { args: [[target], { name: label }] } } },
        });

        await confirmRead(wire);
        const attempt = await wire.take(GUARD);
        expect(inspect(attempt)).toMatchObject({ op: pending.key, seq, settled: seq - 1 });
        await turn(plugin, () => attempt.succeed(true));
        await locks.request("offline-keyed-send", () => {});
        expect(await journal.list(owner)).toEqual([]);
        expect(await readWrappedCopies()).toEqual([]);
        expect((await scope.getQueueKey()).extractable).toBe(false);
        expect(browser.localStorage.getItem(busy)).toBe(null);
    }
    expect(wire.requests.map(({ url }) => url)).toEqual([READ, GUARD, READ, GUARD]);
});

async function moveAfterDrain(loseKey) {
    const { namespace } = nativeStorage(["offline_queue"]);
    const locks = scopedLocks(namespace);
    const wire = setupWire([GUARD]);
    onRpc(SESSION_INFO, () => sessionInfo(session.registry_hash));
    freezeTime();
    await makeMockServer();
    const sender = await makeSenderPage(TEST_WRAP_KEY);
    const peer = await makeSenderPage(TEST_WRAP_KEY);
    const { owner, journal } = sender;
    const busy = `crm_offline_busy:${owner.db}:${owner.uid}`;
    after(() => browser.localStorage.removeItem(busy));
    await sender.plugin.bootKeyed(HANDLER, owner, { eager: true });
    await peer.plugin.bootKeyed(HANDLER, peer.owner, { eager: true });

    const submitted = sender.plugin.submit(HANDLER, { creates: true, label: "New opportunity" });
    const create = await wire.take(GUARD);
    const { op, seq, journal: journalId } = inspect(create);
    const preflight = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(() => release.resolve());
    let attempts = 0;
    patchWithCleanup(peer.journal, {
        async intake(...args) {
            if (++attempts === 1) {
                preflight.resolve();
                await release.promise;
            }
            try {
                return await super.intake(...args);
            } catch (error) {
                expect.step(error.code);
                throw error;
            }
        },
    });
    const moving = peer.plugin.submit(HANDLER, {
        target: op,
        dependency: op,
        label: "Move the still-rendered card",
        intake: "offline",
    });
    await preflight.promise;
    expect(await peer.scope.getQueueKey()).toBeInstanceOf(CryptoKey);
    create.succeed([{ id: 85 }]);
    expect(await submitted).toEqual({ applied: true, result: [{ id: 85 }] });
    await locks.request("offline-keyed-send", () => {});
    expect(await peer.scope.getQueueKey()).toBeInstanceOf(CryptoKey);
    expect(await journal.journalState(owner)).toEqual({ journal: journalId, seq, settled: seq });
    if (loseKey) {
        const { revision } = await journal.getKeys(owner);
        expect(await journal.updateKeys(owner, { queueKey: null }, revision)).toBe(true);
        expect(await peer.scope.getQueueKey()).toBe(null);
    }

    release.resolve();
    expect(await moving).toEqual({ queued: true });
    expect.verifySteps(loseKey ? ["intake_key_unavailable"] : []);
    expect(attempts).toBe(loseKey ? 2 : 1);
    const moved = await wire.take(GUARD);
    expect(browser.localStorage.getItem(busy)).toBe("1");
    expect(await journal.journalState(owner)).toEqual({
        journal: journalId,
        seq: seq + 1,
        settled: seq,
    });
    expect(inspect(moved)).toMatchObject({ journal: journalId, seq: seq + 1 });
    expect(moved.body.params.args[0]).toEqual([85]);
    await turn(sender.plugin, () => moved.succeed(true));
    await locks.request("offline-keyed-send", () => {});
    expect(await journal.list(owner)).toEqual([]);
    expect(await peer.scope.getQueueKey()).toBeInstanceOf(CryptoKey);
    expect(browser.localStorage.getItem(busy)).toBe(null);
}

for (const [loseKey, condition] of [
    [false, "key retained"],
    [true, "key lost"],
]) {
    test(`A peer accepts a dependent move after drain: ${condition}`, () =>
        moveAfterDrain(loseKey));
}

for (const [outcome, abortMarker, cancelLaunch] of [
    ["aborted before launch", true, false],
    ["cancelled after commit", false, true],
    ["committed before the reply was lost", false, false],
]) {
    test(`Restart classifies an attempt marker ${outcome}`, async () => {
        const { name, namespace } = nativeStorage(["offline_queue"]);
        const locks = scopedLocks(namespace);
        const wire = setupWire([GUARD]);
        onRpc(SESSION_INFO, () => sessionInfo(session.registry_hash));
        freezeTime();
        await makeMockServer();
        const first = await makeSenderPage(TEST_WRAP_KEY);
        const { journal, owner, plugin } = first;
        after(() => browser.localStorage.removeItem(`crm_offline_busy:${owner.db}:${owner.uid}`));
        await plugin.bootKeyed(HANDLER, owner, { eager: true });
        let observe = true;
        const aborted = Promise.withResolvers();
        patchWithCleanup(IDBObjectStore.prototype, {
            put(row, ...args) {
                const request = super.put(row, ...args);
                const tx = this.transaction;
                if (
                    observe &&
                    this.name === "queue" &&
                    tx.db.name === name("offline_queue") &&
                    row.attemptMarker
                ) {
                    observe = false;
                    expect(tx.durability).toBe("strict");
                    tx.addEventListener("complete", () => {
                        expect.step("marker committed");
                        if (cancelLaunch) {
                            plugin.setOffline(true);
                        }
                    });
                    if (abortMarker) {
                        request.addEventListener("success", () => tx.abort());
                        tx.addEventListener("abort", () => {
                            expect.step("marker aborted");
                            aborted.resolve();
                        });
                    }
                }
                return request;
            },
        });
        const onRequest = ({ detail }) => {
            if (detail.url === GUARD) {
                expect.step("guard request started");
            }
        };
        rpcBus.addEventListener("RPC:REQUEST", onRequest);
        after(() => rpcBus.removeEventListener("RPC:REQUEST", onRequest));
        const pending = plugin.submit(HANDLER, { target: 12, label: "Survive a restart" });
        let unanswered;
        if (abortMarker || cancelLaunch) {
            if (abortMarker) {
                await aborted.promise;
            }
            expect(await pending).toEqual({ queued: true });
            expect(wire.requests).toEqual([]);
            expect.verifySteps([abortMarker ? "marker aborted" : "marker committed"]);
        } else {
            unanswered = await wire.take(GUARD);
            expect.verifySteps(["marker committed", "guard request started"]);
            expect(unanswered.body.params.kwargs).toMatchObject({
                specification: { id: {} },
                next_id: 90,
            });
        }
        const head = await journal.next(owner);
        const resend = Boolean(unanswered);
        expect(head.attempted).toBe(resend);
        const traces = await journal.listTraces(owner);
        expect(traces).toHaveLength(abortMarker ? 0 : 1);
        if (cancelLaunch) {
            expect(traces[0].outcome).toBe("cancelled");
        }
        destroyApp(first.app);
        expect(await pending).toEqual({ queued: true });

        const restarted = await makeSenderPage(TEST_WRAP_KEY);
        expect(restarted.owner).toEqual(owner);
        await restarted.plugin.bootKeyed(HANDLER, restarted.owner);
        const replay = await wire.take(GUARD);
        expect.verifySteps(["guard request started"]);
        expect(inspect(replay)).toMatchObject({ op: head.key, seq: head.seq, resend });
        const { context, specification, next_id: nextId } = replay.body.params.kwargs;
        expect(context).toEqual({ ...user.context, default_team_id: 2 });
        expect([specification, nextId]).toEqual(resend ? [{}, undefined] : [{ id: {} }, 90]);
        await turn(restarted.plugin, () => replay.succeed(true));
        await locks.request("offline-keyed-send", () => {});
        expect(await restarted.journal.list(owner)).toEqual([]);
        if (unanswered) {
            const envelope = unanswered.body.params.offline;
            expect(envelope.trace.span_id).not.toBe(replay.body.params.offline.trace.span_id);
            expect((await findTrace(journal, owner, envelope)).endedAt).toBe(undefined);
            const respond = observeKeyedReplies(plugin);
            await respond(unanswered, () => unanswered.succeed(true));
            const trace = await findTrace(journal, owner, envelope);
            expect(Number.isFinite(trace?.endedAt) && trace.endedAt >= trace.startedAt).toBe(true);
        }
        journal.close();
        restarted.journal.close();
    });
}

test("Retry appends a refused change after the same owner signs in again", async () => {
    const { namespace } = nativeStorage(["offline_queue", "webclient_menu"]);
    await new NativeIndexedDB("webclient_menu", session.registry_hash).write("menu", []);
    const locks = scopedLocks(namespace);
    const wire = setupWire([GUARD, READ]);
    onRpc(SESSION_INFO, () => sessionInfo(session.registry_hash));
    freezeTime();
    await makeMockServer();
    const prior = await makeSenderPage(TEST_WRAP_KEY, { warmOffline: true });
    const { owner, journal, plugin, scope } = prior;
    after(() => browser.localStorage.removeItem(`crm_offline_busy:${owner.db}:${owner.uid}`));
    await plugin.bootKeyed(HANDLER, owner, { eager: true });
    plugin.setOffline(true);
    expect(
        await plugin.submit(HANDLER, { target: 12, label: "Retain the refused intent" })
    ).toEqual({ queued: true });
    const [original] = await journal.list(owner);
    await confirmRead(wire);
    const refusal = await wire.take(GUARD);
    expect(inspect(refusal).op).toBe(original.key);
    await turn(plugin, () => refusal.fail("odoo.exceptions.UserError", "Not accepted"));
    await locks.request("offline-keyed-send", () => {});

    plugin.setOffline(true);
    expect(await plugin.submit(HANDLER, { target: 13, label: "A later accepted change" })).toEqual({
        queued: true,
    });
    const [rejected, later] = await journal.list(owner);
    expect(rejected).toMatchObject({ state: "rejected", key: original.key, epoch: owner.epoch });
    const { wrappedKey } = await journal.getKeys(owner);
    expect(wrappedKey.wrappedKey).toBeInstanceOf(ArrayBuffer);
    mockLocation.assign("/odoo");
    await scope.logoutWithOfflineOwner("/web/session/logout", async (confirm) => {
        expect(await journal.getOwnerEnd(owner.epoch)).toBe("logout_pending");
        await confirm(`${mockLocation.origin}/web/login`);
    });
    expect(await journal.getOwnerEnd(owner.epoch)).toBe("signed_out");
    expect(await scope.getQueueKey()).toBe(null);
    destroyApp(prior.app);
    journal.close();

    const signedIn = await makeSenderPage(TEST_WRAP_KEY);
    expect(signedIn.owner).toMatchObject({ db: owner.db, uid: owner.uid });
    expect(signedIn.owner.epoch).not.toBe(owner.epoch);
    expect(await signedIn.journal.getKeys(signedIn.owner)).toMatchObject({
        wrappedKey,
        queueKey: undefined,
    });
    await signedIn.plugin.bootKeyed(HANDLER, signedIn.owner);
    expect(await signedIn.scope.getQueueKey()).toBeInstanceOf(CryptoKey);
    const first = await wire.take(GUARD);
    expect(inspect(first)).toMatchObject({ op: later.key, seq: later.seq });
    expect(await signedIn.plugin.retryKeyed(HANDLER, original.key)).toEqual({ queued: true });
    const [progress, replacement] = await signedIn.journal.list(signedIn.owner);
    expect(progress.key).toBe(later.key);
    expect(replacement).toMatchObject({
        journal: original.journal,
        seq: later.seq + 1,
        epoch: signedIn.owner.epoch,
        state: "pending",
    });
    expect(replacement.key).not.toBe(original.key);
    expect(replacement.value.request).toEqual(original.value.request);

    await turn(signedIn.plugin, () => first.succeed(true));
    const retry = await wire.take(GUARD);
    expect(inspect(retry)).toMatchObject({
        op: replacement.key,
        seq: later.seq + 1,
        resend: false,
    });
    expect(retry.body.params.args).toEqual(refusal.body.params.args);
    await turn(signedIn.plugin, () => retry.succeed(true));
    await locks.request("offline-keyed-send", () => {});
    expect(await signedIn.journal.list(signedIn.owner)).toEqual([]);
    expect(
        wire.requests.filter(({ url }) => url === GUARD).map(({ body }) => body.params.offline.op)
    ).toEqual([original.key, later.key, replacement.key]);
});

const escapedContact = "\x01".repeat(254);
const multibyteContact = "漢".repeat(254);
const withoutPartnerEmail = {
    partner_id: 5,
    email_from: escapedContact,
    phone: multibyteContact,
    partner_phone: "漢".repeat(160),
};
const contactSnapshot = { ...withoutPartnerEmail, partner_email: "a@example.com" };
for (const [scenario, snapshot, bounded, version] of [
    ["keeps a comparison that fits", contactSnapshot, contactSnapshot, 1],
    [
        "drops only the comparison that does not fit",
        { ...contactSnapshot, partner_email: escapedContact },
        withoutPartnerEmail,
        42,
    ],
    [
        "keeps both forced markers when neither comparison fits",
        {
            ...contactSnapshot,
            phone: escapedContact,
            partner_email: escapedContact,
            partner_phone: escapedContact,
        },
        { partner_id: 5, email_from: "", phone: "" },
        1,
    ],
]) {
    test(`Keyed intake ${scenario}`, async () => {
        const { journal, locks, owner, plugin, readiness, respond, submit, wire } =
            await makeNativeSender();
        readiness.v = version;
        await plugin.revalidateKeyed(HANDLER);
        const edits = {
            name: "Keep explicit edit",
            email_from: snapshot.email_from,
            phone: snapshot.phone,
        };
        patchWithCleanup(plugin._keyedHandlers.get(HANDLER), {
            prepare(op) {
                const value = super.prepare(op);
                value.expect = snapshot;
                value.request.params.args[1] = edits;
                return value;
            },
        });

        const size = (envelope) => new TextEncoder().encode(JSON.stringify(envelope)).length;
        const result = submit({ target: 12 });
        const first = await wire.take(GUARD);
        const envelope = inspect(first);
        expect(envelope.v).toBe(version);
        const [pending] = await journal.list(owner);
        expect(pending.value.expect).toEqual(bounded);
        expect(pending.value.request.params.args).toEqual([[12], edits]);
        expect(envelope.expect).toEqual(bounded);
        expect(
            size({
                ...envelope,
                seq: 2147483647,
                settled: 2147483646,
                time: 253402300799999,
                ready: "\0".repeat(128),
            })
        ).toBeWithin(0, 4096);
        expect(size(envelope)).toBeWithin(0, 4096);

        first.raw("Bad gateway", 502);
        expect(await result).toEqual({ queued: true });
        await confirmRead(wire);
        const replay = await wire.take(GUARD);
        expect(inspect(replay)).toMatchObject({
            op: envelope.op,
            expect: bounded,
            v: version,
            resend: true,
        });
        expect(replay.body.params.args).toEqual([[12], edits]);
        expect(replay.body.params.kwargs.context).toEqual(first.body.params.kwargs.context);
        await respond(replay, () => replay.succeed(true));
        await locks.request("offline-keyed-send", () => {});
        expect(await journal.list(owner)).toEqual([]);
    });
}

for (const status of [404, 200]) {
    test(`An unavailable readiness response (${status}) waits for a later ordinary request`, async () => {
        const fixture = await makeNativeSender();
        const {
            bootChecks,
            journal,
            locks,
            owner,
            page,
            plugin,
            readiness,
            scopeWire,
            submit,
            wire,
            respond,
        } = fixture;
        await disconnectAfterDrain(fixture);
        expect(await submit({ target: 12, label: "Keep the accepted change" })).toEqual({
            queued: true,
        });
        const [entry] = await journal.list(owner);
        const start = scopeWire.requests.length;
        bootChecks.held = true;
        await confirmRead(wire);
        const scope = await scopeWire.at(start);
        expect(scope.url).toBe(SESSION_INFO);
        scope.succeed(sessionInfo(readiness.hash));
        const unavailable = await scopeWire.at(start + 1);
        expect(unavailable.url).toBe(READY);
        const checking = plugin.revalidateKeyed(HANDLER);
        const earlyRead = rpc(READ);
        const early = await wire.take(READ);
        if (status === 404) {
            unavailable.raw("Not found", status);
        } else {
            unavailable.succeed({ ready: false, registry_hash: readiness.hash, v: readiness.v });
        }
        expect(await checking).toBe(null);
        early.succeed(true);
        await earlyRead;
        bootChecks.held = false;
        await advanceTime(8000);
        expect(readiness.pings).toBe(0);
        expect(plugin.isOffline()).toBe(false);
        expect(scopeWire.requests).toHaveLength(start + 2);
        expect((await journal.next(owner)).key).toBe(entry.key);

        await plugin.checkConnection();
        await rpc(SESSION_INFO);
        await rpc(READY);
        const refresh = rpc(READ, page.markKeyedRevalidationRequest({}));
        (await wire.take(READ)).succeed(true);
        await refresh;
        expect(scopeWire.requests).toHaveLength(start + 4);
        expect(wire.requests.filter(({ url }) => url === GUARD)).toEqual([]);
        await confirmRead(wire);
        const send = await wire.take(GUARD);
        expect(scopeWire.requests.slice(start + 4).map(({ url }) => url)).toEqual([
            SESSION_INFO,
            READY,
        ]);
        expect(inspect(send)).toMatchObject({
            op: entry.key,
            ready: readiness.hash,
            resend: false,
        });
        await respond(send, () => send.succeed(true));
        await locks.request("offline-keyed-send", () => {});
        expect(await journal.list(owner)).toEqual([]);
    });
}

for (const readFails of [false, true]) {
    test(`An invalidated guard check ignores a ${
        readFails ? "failed" : "completed"
    } backlog read`, async () => {
        const fixture = await makeNativeSender();
        const { journal, owner, plugin, readiness, submit, wire } = fixture;
        await disconnectAfterDrain(fixture);
        expect(await submit({ target: 12 })).toEqual({ queued: true });
        const [entry] = await journal.list(owner);
        const backlogRead = Promise.withResolvers();
        const releaseRead = Promise.withResolvers();
        patchWithCleanup(journal, {
            async hasBacklog(...args) {
                const backlog = await super.hasBacklog(...args);
                backlogRead.resolve(backlog);
                await releaseRead.promise;
                if (readFails) {
                    throw new DOMException("Backlog read failed", "UnknownError");
                }
                return backlog;
            },
        });
        readiness.ready = false;
        await confirmRead(wire);
        const checking = plugin.revalidateKeyed(HANDLER);
        expect(await Promise.race([backlogRead.promise, checking])).toBe(true);
        plugin.invalidateKeyedReadiness(HANDLER);
        releaseRead.resolve();

        expect(await checking).toBe(null);
        expect(plugin._keyedConfigs.get(HANDLER).recovery).toBe(null);
        expect(plugin.keyedStorageUnavailable()).toBe(false);
        expect((await journal.next(owner)).key).toBe(entry.key);
    });
}

test("Reconnect and an identity check do not release an owner-mismatch hold", async () => {
    const { journal, locks, owner, plugin, scopeWire, submit, wire, respond } =
        await makeNativeSender();
    const submitted = submit({ target: 12, label: "Keep this change with its owner" });
    const attempt = await wire.take(GUARD);
    const { op } = inspect(attempt);
    await respond(attempt, () =>
        attempt.fail(`${ERROR_PREFIX}OfflineOwnerMismatch`, "Different session user")
    );
    expect(await submitted).toEqual({ queued: true });
    const hold = await journal.senderHold(owner);
    expect(hold.reason).toBe("owner_mismatch");

    const start = scopeWire.requests.length;
    plugin.setOffline(true);
    await confirmRead(wire);
    expect(await plugin.revalidateKeyed(HANDLER)).toBe(null);
    expect(await plugin.revalidateKeyed(HANDLER, { resume: true })).toBe(null);
    await confirmRead(wire);
    await locks.request("offline-keyed-send", () => {});
    expect(scopeWire.requests.slice(start).map(({ url }) => url)).toEqual([
        SESSION_INFO,
        SESSION_INFO,
    ]);
    expect(wire.requests.filter(({ url }) => url === GUARD)).toEqual([attempt]);
    expect(plugin.getKeyedPauseReason(HANDLER)).toBe("owner_mismatch");
    expect(await journal.senderHold(owner)).toEqual(hold);
    expect(await journal.list(owner)).toMatchObject([
        { key: op, state: "paused", reason: "owner_mismatch" },
    ]);
});

for (const [reason, exception] of [
    ["check_identity", "odoo.http.session.CheckIdentityException"],
    ["owner_mismatch", `${ERROR_PREFIX}OfflineOwnerMismatch`],
]) {
    test(`Ordinary requests cannot release ${reason} when trace writes fail`, async () => {
        const { journal, name, locks, owner, plugin, scopeWire, submit, wire, respond } =
            await makeNativeSender();
        const submitted = submit({ target: 12, label: "Keep this change paused" });
        const attempt = await wire.take(GUARD);
        const envelope = inspect(attempt);
        const tracing = Promise.withResolvers();
        const release = Promise.withResolvers();
        let writes = 0;
        patchWithCleanup(journal, {
            async noteTraceOutcome(...args) {
                tracing.resolve();
                await release.promise;
                return super.noteTraceOutcome(...args);
            },
        });
        patchWithCleanup(IDBObjectStore.prototype, {
            put(record, ...args) {
                if (
                    this.name === "trace" &&
                    this.transaction.db.name === name("offline_queue") &&
                    record.span_id === envelope.trace.span_id
                ) {
                    writes++;
                    throw new DOMException("Trace store is not writable", "AbortError");
                }
                return super.put(record, ...args);
            },
        });
        const reply = respond(attempt, () => attempt.fail(exception, "Pause this owner"));
        const checks = scopeWire.requests.length;
        let hold;
        try {
            await tracing.promise;
            hold = await journal.senderHold(owner);
            expect(hold).toMatchObject({ reason });
            expect(await journal.list(owner)).toMatchObject([
                { key: envelope.op, state: "paused", reason },
            ]);
            await confirmRead(wire);
        } finally {
            release.resolve();
            await reply;
        }
        expect(await submitted).toEqual({ queued: true });
        expect(writes).toBe(2);
        await confirmRead(wire);
        await locks.request("offline-keyed-send", () => {});
        expect(scopeWire.requests).toHaveLength(checks);
        expect(wire.requests.filter(({ url }) => url === GUARD)).toEqual([attempt]);
        expect(plugin.getKeyedPauseReason(HANDLER)).toBe(reason);
        expect(await journal.senderHold(owner)).toEqual(hold);
    });
}

test("Serial replay reaches the next guarded send without a separate owner read before the hold check", async () => {
    const fixture = await makeNativeSender();
    const { journal, locks, owner, submit, wire, respond } = fixture;
    await disconnectAfterDrain(fixture);
    for (const target of [12, 13]) {
        expect(await submit({ target, label: `Queued change ${target}` })).toEqual({
            queued: true,
        });
    }
    const [first, second] = await journal.list(owner);
    await confirmRead(wire);
    const original = await wire.take(GUARD);
    expect(inspect(original).op).toBe(first.key);
    const checks = [];
    patchWithCleanup(journal, {
        assertOwner(...args) {
            checks.push("owner");
            return super.assertOwner(...args);
        },
        senderHold(...args) {
            checks.push("hold");
            return super.senderHold(...args);
        },
    });
    await animationFrame();
    expect(wire.requests.filter(({ url }) => url === GUARD)).toEqual([original]);
    await respond(original, () => original.succeed(true));
    const replay = await wire.take(GUARD);
    expect(inspect(replay)).toMatchObject({
        op: second.key,
        seq: first.seq + 1,
        settled: first.seq,
    });
    expect(checks).toEqual(["owner", "owner", "hold", "owner"]);
    await respond(replay, () => replay.succeed(true));
    await locks.request("offline-keyed-send", () => {});
    expect(await journal.list(owner)).toEqual([]);
});
