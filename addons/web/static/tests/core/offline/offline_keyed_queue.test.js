import {
    advanceTime,
    after,
    animationFrame,
    expect,
    freezeTime,
    globals,
    test,
    waitUntil,
} from "@odoo/hoot";
import { browser } from "@web/core/browser/browser";
import { CRYPTO_ALGO, Crypto, unwrapQueueKey } from "@web/core/crypto";
import { ConnectionLostError, RPCError, rpc, rpcBus } from "@web/core/network/rpc";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
import { OfflinePlugin, OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import {
    endOfflineOwner,
    getOfflineJournal,
    prepareQueueKey,
} from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { _OriginalIndexedDB as NativeIndexedDB } from "@web/core/utils/indexed_db";
import { session } from "@web/session";
import { WebClient } from "@web/webclient/webclient";
import {
    contains,
    destroyApp,
    getService,
    makeTestApp,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";

const HANDLER = "keyed_queue_test";
const MODEL = "crm.lead";
const GUARD = "/crm/offline/call_kw/crm.lead/web_save";
const READ = "/keyed-queue-test/read";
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
};

function registerHandler() {
    const handlers = registry.category("offline_handlers");
    handlers.add(HANDLER, handler);
    handlers.entries = null;
    after(() => handlers.remove(HANDLER));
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

function setupWire(routes) {
    const requests = [];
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
                raw(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...data }), 200);
            const call = {
                body,
                url,
                method: request.method,
                sentAt: Date.now(),
                request: sent.get(body.id),
                raw,
                succeed: (result) => reply({ result }),
                fail: (name, message) =>
                    reply({ error: { code: 200, message, data: { name, message } } }),
            };
            requests.push(call);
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
        async take(...urls) {
            const call = await waitUntil(
                () => requests.find((call) => urls.includes(call.url) && !taken.has(call)),
                { message: `No request to ${urls.join(" or ")}` }
            );
            taken.add(call);
            return call;
        },
    };
}

function configure(plugin, readiness) {
    plugin.configureKeyed(HANDLER, {
        revalidate: ({ registryHash }) => ({ ready: readiness.ready, registryHash }),
        prepareQueueKey: () => prepareQueueKey(TEST_WRAP_KEY),
    });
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

function turn(plugin, rpcCall) {
    const revision = plugin.keyedRevision();
    rpcCall();
    return waitUntil(() => plugin.keyedRevision() > revision);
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
    const excluded = seedRow(MODEL, "Claimed change", 0);
    const rows = { "opaque-a": newer, "opaque-b": excluded, "opaque-c": older };
    const version = session.registry_hash + CRYPTO_ALGO;
    const db = new NativeIndexedDB("offline", version);
    await db.write(
        LEGACY_TABLE,
        Object.entries(rows).map(([key, value]) => ({
            key,
            value: JSON.stringify(value),
        }))
    );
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
        (await fresh.getAllEntries(LEGACY_TABLE)).map(({ key, value }) => [key, JSON.parse(value)])
    );
    expect(backed.get("opaque-b")).toEqual(excluded);
    expect(backed.get("opaque-c").extras.error).toBe(
        "odoo.exceptions.UserError - Cannot save this contact"
    );
    expect(backed.has("opaque-a")).toBe(false);
    expect(wire.requests.map(({ url }) => url)).toEqual(routes.slice(0, 2));

    await contains(".o_offline_systray_content button[data-icon='delete']").click();
    await contains(".modal-footer button:contains(Discard)").click();
    expect(await fresh.getAllKeys(LEGACY_TABLE)).toEqual(["opaque-b"]);
    await animationFrame();
    expect(SYSTRAY).toHaveCount(0);
});

async function confirmRead(wire) {
    const response = rpc(READ);
    (await wire.take(READ)).succeed(true);
    await response;
}

async function checkGuardUnavailable(fixture, code) {
    const { plugin, readiness, submit, wire } = fixture;
    const pending = submit({ target: 12, label: "Retain this change" });
    const initial = await wire.take(GUARD);
    const envelope = inspect(initial);
    const count = wire.requests.filter(({ url }) => url === GUARD).length;
    readiness.ready = false;
    if (code === 404) {
        initial.raw("Not found", 404);
    } else {
        initial.fail(`${ERROR_PREFIX}OfflineGuardUnavailable`, code);
    }
    expect(await pending).toEqual({ queued: true });
    const response = wire.received.get(initial.body.id);
    expect(response.settings.xhr.status).toBe(code === 404 ? 404 : 200);
    expect(response.error).toBeInstanceOf(code === 404 ? ConnectionLostError : RPCError);
    await confirmRead(wire);
    await plugin.revalidateKeyed(HANDLER);
    expect(plugin.getKeyedReadiness(HANDLER)).toBe(null);
    expect(await submit({ target: 12, label: "Do not accept this change" })).toEqual({
        refused: true,
        error: new OfflineUnavailableError("The server can't receive offline changes yet."),
    });
    expect(wire.requests.filter(({ url }) => url === GUARD)).toHaveLength(count);
    expect(plugin.isOffline()).toBe(false);
    expect((await plugin.keyedEntries(HANDLER)).map(({ key, state }) => [key, state])).toEqual([
        [envelope.op, "pending"],
    ]);

    readiness.ready = true;
    readiness.hash += "-next";
    await plugin.revalidateKeyed(HANDLER);
    const retry = await wire.take(GUARD);
    const retried = inspect(retry);
    expect(retried).toEqual({
        ...envelope,
        ready: readiness.hash,
        resend: true,
        trace: retried.trace,
    });
    expect(retry.body.params.args).toEqual(initial.body.params.args);
    expect(retry.body.params.kwargs).toEqual({
        context: initial.body.params.kwargs.context,
        specification: {},
    });
    await turn(plugin, () => retry.succeed([{ id: 12 }]));
    expect(await plugin.keyedEntries(HANDLER)).toEqual([]);
}

async function checkLateReplies({ plugin, submit, wire, journal, owner }, firstWins) {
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

    await confirmRead(wire);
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
    late.succeed(firstWins ? receipt : [{ id: 12 }]);
    await waitUntil(() => wire.received.has(late.body.id));
    expect(plugin.keyedSending().key).toBe(following.body.params.offline.op);
    expect((await journal.list(owner)).map(({ seq }) => seq)).toEqual([first.seq + 1]);
    await turn(plugin, () => following.succeed([{ id: 13 }]));
    expect(await journal.list(owner)).toEqual([]);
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
        expect(trace.acknowledged).toBe(true);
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

async function checkDependencyOrder({ plugin, submit, journal, owner, wire }) {
    plugin.setOffline(true);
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
    await turn(plugin, () => independent.succeed([{ id: 15 }]));
    expect(await journal.list(owner)).toEqual([]);
}

async function checkReviewOutcomes({ plugin, submit, journal, owner, wire }) {
    const waiting = submit({ target: 12, label: "Return the online error" });
    const immediate = await wire.take(GUARD);
    immediate.fail("odoo.exceptions.UserError", "The original error");
    const refusal = await waiting;
    expect(refusal.refused).toBe(true);
    expect(refusal.error).toBeInstanceOf(RPCError);
    expect(refusal.error.message).toBe("The original error");
    expect(await plugin.keyedEntries(HANDLER)).toEqual([]);

    plugin.setOffline(true);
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
    paused.fail(`${ERROR_PREFIX}OfflineOwnerMismatch`, "Different session user");
    const later = await wire.take(GUARD);
    expect(inspect(later).seq).toBe(parent.seq + 3);
    await turn(plugin, () => later.fail(`${ERROR_PREFIX}OfflineOperationRefused`, "stale"));
    const entries = await plugin.keyedEntries(HANDLER);
    expect(entries.map(({ state, reason }) => [state, reason])).toEqual([
        ["rejected", "refused"],
        ["blocked", undefined],
        ["paused", "owner_mismatch"],
    ]);
    expect(JSON.stringify(entries)).not.toInclude("Do not store this error in review");
    expect(await plugin.discardKeyed(HANDLER, entries[2].key)).toBe(false);
    expect(await plugin.discardKeyed(HANDLER, parent.key)).toBe(true);
    expect((await journal.list(owner)).map(({ state }) => state)).toEqual(["paused"]);
}

test("The keyed sender keeps CRM writes durable, ordered and bound to their owner", async () => {
    const { name, namespace } = nativeStorage(["offline_queue"]);
    const locks = scopedLocks(namespace);
    patchWithCleanup(session, { browser_cache_secret: "31".repeat(32) });
    registerHandler();
    const wire = setupWire([
        GUARD,
        READ,
        `${BASELINE}/${MODEL}/web_save`,
        "/web/dataset/call_button",
        "/mail/message/post",
    ]);
    const readiness = { ready: false, hash: session.registry_hash };
    onRpc("/web/session/get_session_info", () => ({
        db: session.db,
        uid: user.userId,
        is_internal_user: true,
        registry_hash: readiness.hash,
        user_companies: {
            allowed_companies: Object.fromEntries(
                serverState.companies.map((company) => [company.id, company])
            ),
            current_company: serverState.companies[0].id,
        },
    }));
    freezeTime();
    await makeTestApp();
    let plugin = getService(OfflinePlugin);
    const submit = (op) => plugin.submit(HANDLER, op);
    const unavailable = {
        refused: true,
        error: new OfflineUnavailableError("The server can't receive offline changes yet."),
    };
    expect(await submit({ target: 12, label: "No readiness check" })).toEqual(unavailable);
    configure(plugin, readiness);
    expect(await plugin.revalidateKeyed(HANDLER)).toBe(null);
    expect(await submit({ target: 12, label: "Server not ready" })).toEqual(unavailable);
    expect(wire.requests).toEqual([]);
    const journal = await getOfflineJournal();
    after(() => journal.close());
    const owner = await journal.getActiveOwner();
    expect(await journal.list(owner)).toEqual([]);
    readiness.ready = true;
    const assurance = await plugin.revalidateKeyed(HANDLER);
    expect(assurance).toEqual({ ready: true, owner, registryHash: readiness.hash });
    if (!assurance) {
        throw new Error("The test owner could not establish guard readiness");
    }
    expect(await prepareQueueKey(TEST_WRAP_KEY)).toBeInstanceOf(CryptoKey);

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

    const legacyHold = Promise.withResolvers();
    const holdingLegacy = locks.request("db-sync", () => legacyHold.promise);
    after(() => legacyHold.resolve());
    const committed = Promise.withResolvers();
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
    const busy = `crm_offline_busy:${owner.db}:${owner.uid}`;
    expect(browser.localStorage.getItem(busy)).toBe("1");
    after(() => browser.localStorage.removeItem(busy));
    await committed.promise;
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
    await waitUntil(() => !browser.localStorage.getItem(busy));
    expect(await journal.list(owner)).toEqual([]);
    legacyHold.resolve();
    await holdingLegacy;

    const fixture = { plugin, submit, readiness, wire, journal, owner };
    await checkLateReplies(fixture, true);
    await checkLateReplies(fixture, false);
    for (const code of [404, "not_ready", "changed"]) {
        await checkGuardUnavailable(fixture, code);
    }
    await checkDependencyOrder(fixture);

    const replyOnly = submit({ target: 12, label: "Receipt is not a business result" });
    const receipt = await wire.take(GUARD);
    plugin.setOffline(true);
    receipt.succeed({
        offline_applied: { key: inspect(receipt).op, res_ids: { id: 12 }, withheld: false },
    });
    expect(await replyOnly).toEqual({ queued: true });
    expect(plugin.isOffline()).toBe(true);
    await confirmRead(wire);
    await waitUntil(() => plugin.getKeyedReadiness(HANDLER));

    const connectionLost = submit({ target: 12, label: "Connection drops" });
    const lost = await wire.take(GUARD);
    lost.raw("Bad gateway", 502);
    expect(await connectionLost).toEqual({ queued: true });
    expect(wire.received.get(lost.body.id).error).toBeInstanceOf(ConnectionLostError);
    expect(plugin.isOffline()).toBe(true);
    await confirmRead(wire);
    const recovered = await wire.take(GUARD);
    expect(inspect(recovered).op).toBe(inspect(lost).op);
    const { op, trace: recoveredTrace } = inspect(recovered);
    await turn(plugin, () => recovered.raw(JSON.stringify({
        jsonrpc: "2.0", id: lost.body.id, result: [{ id: 12 }],
    }), 200));
    expect(wire.received.get(recovered.body.id).error).toBeInstanceOf(ConnectionLostError);
    expect((await journal.list(owner)).map(({ key, state }) => [key, state])).toEqual([[op, "pending"]]);
    expect((await journal.listTraces(owner)).find(({ span_id }) => span_id === recoveredTrace.span_id).acknowledged).toBe(false);
    await confirmRead(wire);
    const resend = await wire.take(GUARD);
    expect(inspect(resend)).toMatchObject({ op, resend: true });
    await turn(plugin, () => resend.succeed([{ id: 12 }]));
    expect(await journal.list(owner)).toEqual([]);

    await checkReviewOutcomes(fixture);
    plugin.setOffline(true);
    await submit({ target: 12, label: "Recover after a page restarts" });
    const head = await journal.next(owner);
    const previousPage = await openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
    after(() => previousPage.close());
    const interrupted = await previousPage.startTrace(owner, head.key);
    previousPage.close();
    destroyApp();
    registry.category("offline_handlers").remove(HANDLER);
    registerHandler();
    await makeTestApp();
    plugin = getService(OfflinePlugin);
    configure(plugin, readiness);
    await plugin.revalidateKeyed(HANDLER);
    const pausedAgain = await wire.take(GUARD);
    expect(pausedAgain.body.params.args[0]).toEqual([12]);
    pausedAgain.fail("odoo.http.session.CheckIdentityException", "Confirm your identity");
    const resumed = await wire.take(GUARD);
    expect(inspect(resumed).op).toBe(head.key);
    expect(inspect(resumed).resend).toBe(true);
    const traceAfterBoot = (await journal.listTraces(owner)).find(
        ({ attempt }) => attempt === interrupted.attempt
    );
    expect(traceAfterBoot.outcome).toBe("interrupted");
    expect(traceAfterBoot.acknowledged).toBe(false);
    await turn(plugin, () => resumed.succeed([{ id: 12 }]));
    expect((await plugin.keyedEntries(HANDLER)).map(({ reason }) => reason)).toEqual([
        "check_identity",
    ]);

    const ending = submit({ target: 13, label: "The owner signs out" });
    const late = await wire.take(GUARD);
    const lastAttempt = inspect(late);
    await endOfflineOwner();
    expect(await ending).toEqual({ queued: true });
    const other = (await journal.activateOwner({ db: owner.db, uid: owner.uid + 1 })).owner;
    late.succeed([{ id: 13 }]);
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
