import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
} from "@crm/offline/crm_offline_capabilities";
import {
    CrmQueuedError,
    makeCrmButtonRpc,
    makeCrmKeyedOrm,
    submitCrmOperation,
} from "@crm/offline/crm_keyed_orm";
import {
    CRM_OFFLINE_HANDLER,
    crmOfflineOperations,
    projectCrmSaveValues,
} from "@crm/offline/crm_offline_operations";
import { CrmOfflineReview } from "@crm/offline/crm_offline_review";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import {
    after, animationFrame, beforeEach, expect, getFixture, globals, mockLocation, mockSendBeacon, resize, test, unload, waitFor, waitUntil,
} from "@odoo/hoot";
import { Resource } from "@odoo/owl";
import {
    contains,
    defineActions,
    defineModels,
    destroyApp,
    fields,
    findComponent,
    getService,
    makeTestApp,
    mockOffline,
    MockServer,
    mockService,
    models,
    mountView,
    mountWebClient,
    mountWithCleanup,
    onRpc,
    patchTranslations,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { router } from "@web/core/browser/router";
import { ConnectionLostError, RPCError, rpc, rpcBus } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import * as offlineScope from "@web/core/offline/offline_scope";
import { ORM, x2ManyCommands } from "@web/core/orm_plugin";
import { Registry } from "@web/core/registry";
import { services } from "@web/core/services";
import { user } from "@web/core/user";
import { Mutex } from "@web/core/utils/concurrency";
import { _OriginalIndexedDB as IndexedDB } from "@web/core/utils/indexed_db";
import { session } from "@web/session";

const WRAP_KEY = "12".repeat(32);
const OTHER_WRAP_KEY = "34".repeat(32);
const WRITE_FACTS = { canWrite: true, recordKnown: true };

defineCrmModels();

beforeEach(() => {
    patchWithCleanup(browser, { requestIdleCallback: (callback) => queueMicrotask(callback) });
});

let storage;

function removeDatabase(factory, name) {
    return new Promise((resolve, reject) => {
        const request = factory.deleteDatabase(name);
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
    });
}

function readRows(database, name) {
    return new Promise((resolve, reject) => {
        const request = database.transaction(name).objectStore(name).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function clearStores(database, stores) {
    return new Promise((resolve, reject) => {
        const tx = database.transaction(stores, "readwrite");
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        for (const store of stores) {
            tx.objectStore(store).clear();
        }
    });
}

async function closeStorage({ journal, channels, connections, databases, factory, prefix }) {
    journal?.close();
    for (const channel of channels) {
        channel.close();
    }
    for (const database of connections) {
        database.close();
    }
    for (const name of databases.keys()) {
        await removeDatabase(factory, prefix + name);
    }
}

after(() => storage && closeStorage(storage));

function makeCrmOfflineTestPage() {
    const { loader } = odoo;
    const modules = {
        "@web/core/registry": { registry: new Registry() },
        "@web/core/services": { services: new Resource() },
    };
    const load = (name, imports = {}) => (modules[name] = loader.factories.get(name).fn((dependency) =>
        imports[dependency] ?? modules[dependency] ?? loader.require(dependency)
    ));
    load("@web/core/network/rpc");
    const scope = load("@web/core/offline/offline_scope", {
        "@web/core/browser/browser": {
            browser: new Proxy(browser, {
                get(target, key) {
                    if (["addEventListener", "requestIdleCallback", "setTimeout"].includes(key)) {
                        return Reflect.get(target, key, target)?.bind(target);
                    }
                    return key === "location" ? mockLocation : Reflect.get(target, key, target);
                },
            }),
        },
    });
    const { OfflinePlugin } = load("@web/core/offline/offline_plugin");
    load("@crm/offline/crm_offline_store");
    const { crmOfflineService } = load("@crm/offline/crm_offline_service");
    OfflinePlugin.id = "IsolatedCrmTestOfflinePlugin";
    services.add(OfflinePlugin);
    after(() => services.delete(OfflinePlugin));
    return { scope, crmOfflineService, OfflinePlugin };
}

function makeExpiryTestPage() {
    const factory = odoo.loader.factories.get("@web/core/offline/offline_scope");
    const { fn } = factory;
    factory.fn = (require) => fn((name) => name === "@web/core/browser/browser"
        ? { ...require(name), location: mockLocation }
        : require(name));
    try {
        return makeCrmOfflineTestPage();
    } finally {
        factory.fn = fn;
    }
}

async function startReadyCrm({ phone = true, ready = true, onchangeFields = [], mount, freshPage = false } = {}) {
    const crypto = Reflect.get(globals, "crypto", window);
    const NativeBroadcastChannel = globals.BroadcastChannel;
    const factory = Reflect.get(globals, "indexedDB", window);
    const locks = Reflect.get(globals, "navigator", window).locks;
    const open = factory.open.bind(factory);
    const makeStorage = () => ({
        factory,
        prefix: `hoot-crm-key-${crypto.randomUUID()}-`,
        databases: new Map(),
        connections: new Set(),
        channels: new Set(),
    });
    const pageStorage = freshPage ? makeStorage() : (storage ??= makeStorage());
    patchWithCleanup(browser, {
        get crypto() {
            return crypto;
        },
        BroadcastChannel: class {
            constructor(name) {
                const channel = new NativeBroadcastChannel(pageStorage.prefix + name);
                pageStorage.channels.add(channel);
                return channel;
            }
        },
    });
    const legacySync = new Mutex();
    patchWithCleanup(browser.navigator.locks, {
        request(name, ...args) {
            if (name === "db-sync") {
                return legacySync.exec(args.at(-1));
            }
            return locks.request(pageStorage.prefix + name, ...args);
        },
    });
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (!["offline_queue", "crm_offline", "webclient_menu"].includes(name)) {
                return open(name, ...args);
            }
            const request = open(pageStorage.prefix + name, ...args);
            request.addEventListener("success", () => {
                pageStorage.databases.set(name, request.result);
                pageStorage.connections.add(request.result);
            });
            return request;
        },
    });
    const page = freshPage ? makeExpiryTestPage() : null;
    after(async () => {
        destroyApp();
        await legacySync.getUnlockedDef();
        if (page) {
            await closeStorage(pageStorage);
            return;
        }
        const journal = pageStorage.databases.get("offline_queue");
        const reads = pageStorage.databases.get("crm_offline");
        if (journal) {
            await clearStores(journal, ["queue", "counters", "placeholders", "trace"]);
        }
        const owner = offlineScope.getBoundOfflineOwner();
        if (owner && storage.journal) {
            await storage.journal.clearIfEmpty(owner);
        }
        if (reads) {
            await clearStores(reads, ["records"]);
        }
    });
    const report = {
        ready,
        v: 1,
        registry_hash: session.registry_hash,
        access_signature: "test-access",
        onchange_fields: onchangeFields,
        unsafe_paths: [],
        wrap_key: WRAP_KEY,
    };
    onRpc("/crm/offline/ready", () => report);
    onRpc("/web/session/get_session_info", () => ({
        db: session.db,
        uid: user.userId,
        is_internal_user: true,
        registry_hash: report.registry_hash,
        user_companies: {
            allowed_companies: Object.fromEntries(
                serverState.companies.map((company) => [company.id, company])
            ),
            current_company: serverState.companies[0].id,
        },
    }));
    const device = {
        ...(phone !== null && { isPhoneOrApp: () => phone }),
        isCrmAction() {
            return Boolean(this.view) || super.isCrmAction();
        },
    };
    mockService("crm_offline", page ? (env, dependencies) => {
        const crm = page.crmOfflineService.start(env, dependencies);
        patchWithCleanup(crm, device);
        return crm;
    } : device);
    await (mount ? mount() : makeTestApp());
    const crm = getService("crm_offline");
    await crm.initialization;
    if (!mount) {
        after(crm.setViewContext({
            operationFacts: ({ params }) => ({
                ...WRITE_FACTS,
                record: {
                    active: params.method !== "action_unarchive",
                    type: "opportunity",
                    won_status: params.method === "action_restore" ? "lost" : "pending",
                },
            }),
        }));
        patchWithCleanup(crm.mail, {
            crmChatterWriteFacts: () => ({ canWrite: true }),
        });
    }
    const scope = page?.scope ?? offlineScope;
    pageStorage.journal ??= await scope.getOfflineJournal();
    return { crm, journal: pageStorage.journal, report, scope, database: pageStorage.databases.get("offline_queue") };
}

for (const pending of [false, true]) {
    test(`Desktop boot ${pending ? "revalidates pending work" : "does not check guard readiness while idle"}`, async () => {
        await resize({ width: 1366, height: 768 });
        const wire = writesTo(SAVE, BASELINE);
        const routes = [];
        const observe = ({ detail: { url } }) => {
            if (["/web/session/get_session_info", "/crm/offline/ready", SAVE, BASELINE].includes(url)) {
                routes.push(url);
            }
        };
        rpcBus.addEventListener("RPC:REQUEST", observe);
        after(() => rpcBus.removeEventListener("RPC:REQUEST", observe));
        let key;
        const { crm, journal } = await startReadyCrm({ phone: null, async mount() {
            if (pending) {
                const owner = await offlineScope.registerOnlineOwner();
                await offlineScope.prepareQueueKey(WRAP_KEY);
                const journal = await offlineScope.getOfflineJournal();
                const entry = await journal.intake(owner, {
                    value: { ...crmOfflineOperations.prepare(edit()), name: HANDLER, intake: "offline" },
                }, { assured: true });
                key = entry.key;
            }
            await makeTestApp();
        } });
        expect(crm.isPhoneOrApp()).toBe(false);
        expect(Boolean(crm.offline.getKeyedReadiness(HANDLER)?.ready)).toBe(pending);
        if (pending) {
            const attempt = await wire.at(0);
            expect(attempt.url).toBe(SAVE);
            expect(attempt.params.offline).toMatchObject({ op: key });
            expect(attempt.params.args).toEqual(edit().params.args);
            await settle(crm.offline, () => attempt.succeed([{ id: RECORD_ID, name: "Renewal" }]));
            expect(routes).toEqual(["/web/session/get_session_info", "/crm/offline/ready", SAVE]);
            expect(wire.calls).toHaveLength(1);
            expect(await journal.list(crm.owner)).toEqual([]);
        } else {
            expect(routes).toEqual([]);
            expect(wire.calls).toEqual([]);
            const { queueKey, wrappedKey, recoveryKey } = await journal.getKeys(crm.owner);
            expect([queueKey, wrappedKey, recoveryKey]).toEqual([undefined, undefined, undefined]);
        }
    });
}

test("A CRM write checks unsafe paths once when submitting directly", async () => {
    const { crm } = await startReadyCrm();
    const { offline } = crm;
    const config = offline._keyedConfigs.get(HANDLER);
    const unsafePaths = () => {
        expect.step("unsafe paths");
        return ["crm.lead.web_save"];
    };
    config.assurance = { ...config.assurance, get unsafe_paths() { return unsafePaths(); } };
    crm.state.intakeReadiness = {
        ...crm.state.intakeReadiness,
        get unsafe_paths() { return unsafePaths(); },
    };
    const result = [{ id: RECORD_ID, name: "Harbor" }];
    const submit = () => submitCrmOperation(crm, offline, edit("Harbor"), {
        send: async () => {
            expect.step("baseline write");
            return result;
        },
    });

    expect(await submit()).toEqual({ applied: true, result });
    expect.verifySteps(["unsafe paths", "baseline write"]);

    crm.state.crmLost = true;
    expect(await submit()).toMatchObject({ refused: true });
    expect.verifySteps(["unsafe paths"]);

    config.assurance = null;
    crm.state.intakeReadiness = null;
    expect(await submit()).toMatchObject({ refused: true });
    expect.verifySteps([]);

    crm.state.crmLost = false;
    expect(await submit()).toEqual({ applied: true, result });
    expect.verifySteps(["baseline write"]);
});

test("CRM readiness prepares and recovers the queue key without enqueuing work", async () => {
    const { crm, journal, report } = await startReadyCrm();
    const { owner, offline } = crm;
    const renewal = Promise.withResolvers();
    patchWithCleanup(crm, {
        async ensureQueueKey(scope) {
            await super.ensureQueueKey(scope);
            renewal.resolve();
        },
    });
    const assurance = offline.getKeyedReadiness(CRM_OFFLINE_HANDLER);
    const savedReadiness = await journal.getIntakeReadiness(owner, assurance.companyIds, assurance.registryHash);
    expect(assurance).toMatchObject({ ready: true });
    expect(savedReadiness).toMatchObject({ ready: true });
    expect(assurance.wrap_key).toBe(undefined);
    expect(savedReadiness.wrap_key).toBe(undefined);
    expect(crm.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS).status).toBe(S.PROTECTED_WRITE);
    const preparedKeys = await journal.getKeys(owner);
    expect(preparedKeys.queueKey.extractable).toBe(false);
    expect(preparedKeys.wrappedKey.wrappedKey).toBeInstanceOf(ArrayBuffer);
    expect(preparedKeys.recoveryKey).toBe(undefined);
    expect(await journal.list(owner)).toEqual([]);

    const args = [[1], { priority: "1" }];
    onRpc("/crm/offline/call_kw/crm.lead/web_save", async (request) => {
        const { params } = await request.json();
        expect.step("guarded write");
        const [entry] = await journal.list(owner);
        expect(entry).toMatchObject({ key: params.offline.op, state: "pending" });
        expect(params.kwargs).toEqual({ context: user.context, specification: { priority: {} } });
        const keys = await journal.getKeys(owner);
        expect(keys.queueKey.extractable).toBe(false);
        expect(keys.wrappedKey).toEqual(preparedKeys.wrappedKey);
        expect(keys.recoveryKey).toBe(undefined);
        return [{ id: 1, priority: "1" }];
    });
    expect(
        await offline.submit(CRM_OFFLINE_HANDLER, leadCall("web_save", args, { specification: { priority: {} } }))
    ).toEqual({ applied: true, result: [{ id: 1, priority: "1" }] });
    expect.verifySteps(["guarded write"]);
    expect(await journal.list(owner)).toEqual([]);
    await renewal.promise;
    expect(browser.localStorage.getItem(`crm_offline_busy:${owner.db}:${owner.uid}`)).toBe(null);

    const { queueKey, wrappedKey, revision } = await journal.getKeys(owner);
    expect(queueKey.extractable).toBe(false);
    expect(wrappedKey.wrappedKey).toBeInstanceOf(ArrayBuffer);
    expect(await journal.updateKeys(owner, { queueKey: null }, revision)).toBe(true);
    report.wrap_key = OTHER_WRAP_KEY;
    expect(await offline.revalidateKeyed(CRM_OFFLINE_HANDLER)).toBe(null);
    crm.state.crmLost = true;
    expect(crm.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS)).toEqual({
        status: S.UNAVAILABLE,
        reason: "key_unavailable",
    });
    expect((await journal.getKeys(owner)).queueKey).toBe(undefined);

    report.wrap_key = WRAP_KEY;
    await offline.revalidateKeyed(CRM_OFFLINE_HANDLER);
    const recovered = await journal.getKeys(owner);
    expect(recovered.queueKey.extractable).toBe(false);
    expect(recovered.wrappedKey).toEqual(wrappedKey);
    expect(crm.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS).status).toBe(S.PROTECTED_WRITE);

    const requested = Promise.withResolvers();
    const respond = Promise.withResolvers();
    onRpc("/web/session/get_session_info", () => {
        requested.resolve(true);
        return respond.promise;
    });
    const check = offline.revalidateKeyed(CRM_OFFLINE_HANDLER);
    expect(await Promise.race([requested.promise, check])).toBe(true);
    destroyApp();
    respond.resolve(new Response("", { status: 502 }));
    await expect(check).resolves.toBe(null);

    const button = document.createElement("button");
    getFixture().appendChild(button);
    await animationFrame();
    expect(button.disabled).toBe(false);
});

async function saveBootMenus(owner, menus) {
    const debug = Boolean(odoo.debug);
    const version = offlineScope.getOfflineMenuVersion();
    const key = offlineScope.serializeOfflineMenuKey(debug, owner);
    await new IndexedDB("webclient_menu", version).write("menu", []);
    const db = new offlineScope.OfflineMenuDB(version, { epoch: owner.epoch });
    await db.write("menu", key, menus);
    expect((await offlineScope.readOfflineMenuCache(debug, owner)).payload).toBe(menus);
}

for (const [scope, noteDenial] of [
    ["matching readiness"],
    ["matching readiness for a note", "not_ready"],
    ["matching readiness for a note when the readiness route returns 404", "404"],
    ["another company set"],
    ["another registry"],
    ["no usable key"],
]) {
    test(`Cold CRM intake with ${scope}`, async () => {
        const { crm, journal, report } = await startReadyCrm();
        const { owner } = crm;
        const isNote = Boolean(noteDenial);
        const seen = [];
        const listen = ({ detail }) => seen.push(detail.url);
        rpcBus.addEventListener("RPC:REQUEST", listen);
        after(() => rpcBus.removeEventListener("RPC:REQUEST", listen));
        const wire = isNote ? writesTo(NOTE, "/mail/message/post") : writesTo(SAVE, BASELINE);
        const menus = JSON.stringify(Object.fromEntries(getService("menu").getAll().map((menu) => [menu.id, menu])));
        destroyApp();

        const { allowed_company_ids: companyIds } = user.context;
        if (scope === "another company set") {
            user.updateContext({ allowed_company_ids: [...companyIds, Math.max(...companyIds) + 1] });
            after(() => user.updateContext({ allowed_company_ids: companyIds }));
        } else if (scope === "another registry") {
            const { registry_hash: registryHash } = report;
            const saved = await journal.getIntakeReadiness(owner, companyIds, registryHash);
            expect(saved).toMatchObject({ ready: true, registryHash });
            await journal.setIntakeReadiness(owner, companyIds, registryHash, null);
            await journal.setIntakeReadiness(owner, companyIds, `${registryHash}-other`, saved);
        } else if (scope === "no usable key") {
            const { revision } = await journal.getKeys(owner);
            expect(await journal.updateKeys(owner, { queueKey: null }, revision)).toBe(true);
        }
        await saveBootMenus(owner, menus);
        const epoch = "data-odoo-offline-epoch";
        const bootGeneration = "data-odoo-offline-generation";
        const generation = browser.crypto.randomUUID();
        mockLocation.assign("/odoo/crm");
        expect(await journal.setBootReady(owner, "/odoo", {
            generation, registryHash: session.registry_hash, resources: [],
        })).toBe(true);
        const heldReads = Promise.withResolvers();
        onRpc(["/mail/store", "/web/webclient/version_info"], () => heldReads.promise);
        document.documentElement.setAttribute(epoch, owner.epoch);
        document.documentElement.setAttribute(bootGeneration, generation);
        patchWithCleanup(session, { browser_cache_secret: undefined });
        after(async () => {
            destroyApp();
            document.documentElement.removeAttribute(epoch);
            document.documentElement.removeAttribute(bootGeneration);
            heldReads.resolve({});
            await journal.setBootReady(owner, "/odoo", false, generation);
        });
        expect(await offlineScope.hasTrustedOfflineBinding(owner)).toBe(true);
        await makeTestApp();
        const cold = getService("crm_offline");
        await cold.initialization;
        expect({ scope: offlineScope.getOfflineWorkerScope(), ownerActive: cold.ownerActive }).toEqual({
            scope: "/odoo", ownerActive: true,
        });
        expect(cold.isDegraded()).toBe(true);
        expect(cold.offline.getKeyedReadiness(HANDLER)).toBe(undefined);

        const allowed = scope === "matching readiness" || isNote;
        expect(cold.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS)).toEqual(allowed
            ? { status: S.PROTECTED_WRITE, reason: null }
            : { status: S.UNAVAILABLE, reason: "not_ready" });
        const result = await cold.offline.submit(HANDLER, { ...(isNote ? note() : edit()), intake: "offline" });
        const entries = await journal.list(owner);
        if (allowed) {
            expect(result).toEqual({ queued: true });
            expect(entries).toMatchObject([{ state: "pending", value: { intake: "offline" } }]);
        } else {
            expect(result.refused).toBe(true);
            expect(entries).toEqual([]);
        }
        await animationFrame();
        expect(wire.calls).toEqual([]);
        expect(seen).not.toInclude(`${GUARD}/ready`);
        expect(seen).not.toInclude("/web/session/get_session_info");
        if (isNote) {
            const { offline } = cold;
            await mountWithCleanup(CrmOfflineStatus);
            const status = ".o_crm_offline_status_text";
            const denied = `${status} span:text("The server can't receive offline changes yet. They will be sent when it can.")`;
            await waitFor(`${status} span:text('1 change waiting to send')`);
            expect(`${status} span:text('Waiting for the connection.')`).toHaveCount(1);
            expect(denied).toHaveCount(0);

            report.ready = false;
            if (noteDenial === "404") {
                onRpc(`${GUARD}/ready`, () => report.ready ? report : new Response("Not found", { status: 404 }));
            }
            offline.setOffline(false);
            await offline.revalidateKeyed(HANDLER);
            await waitFor(denied);
            expect(offline.isOffline()).toBe(false);
            expect(wire.calls).toEqual([]);

            report.ready = true;
            offline.setOffline(false);
            await offline.revalidateKeyed(HANDLER);
            const request = await wire.at(0);
            expect(request.url).toBe(NOTE);
            expect(request.params.offline.op).toBe(entries[0].key);
            expect(request.params.post_data.body).toBe("Call next week");
            expect(Object.hasOwn(request.params, "noteText")).toBe(false);
            await settle(offline, () => request.refuse(`${GUARD_ERROR}OfflineOperationRefused`, "unsafe"));
            await waitFor(`${status} span:text('1 change could not be sent')`);
            const { entries: refused } = await cold.getReviewPage();
            expect(refused).toMatchObject([{
                action: "note", state: "rejected", reason: "unsafe",
            }]);
            expect(refused[0].input).toEqual({ noteText: "Call next week" });
            expect(refused[0].leadId).toBe(undefined);
            expect(wire.calls).toHaveLength(1);
        }
    });
}

const LEAD = "crm.lead";
const ACTIVITY = "mail.activity";
const HANDLER = CRM_OFFLINE_HANDLER;
const GUARD_ERROR = "odoo.addons.crm.controllers.offline.";
const GUARD = "/crm/offline";
const BASELINE = "/web/dataset/call_kw/crm.lead/web_save";
const SAVE = `${GUARD}/call_kw/crm.lead/web_save`;
const FEEDBACK = `${GUARD}/call_kw/mail.activity/action_feedback`;
const NOTE = `${GUARD}/message_post`;
const LOST = `${GUARD}/lost`;
const WON = `${GUARD}/call_button/${LEAD}/action_set_won_rainbowman`;
const RECORD_ID = 41;
const NEXT_ID = 83;

function savedExtent(teamId, leadIds) {
    return { teamId, leadIds, actionId: 1, path: "/odoo/crm", viewType: "kanban" };
}

for (const purge of ["clearReadData", "purgeRevokedCompanies"]) {
    test(`CRM reconnect with a failed durable ${purge}`, async () => {
        const { crm, report } = await startReadyCrm();
        const store = await crm.getStore();
        const signature = report.access_signature;
        if (purge === "clearReadData") {
            report.access_signature = "changed-access";
        }
        patchWithCleanup(store, {
            [purge]: async () => false,
            async saveAccessSignature() {
                expect.step("signature committed");
                return super.saveAccessSignature(...arguments);
            },
        });
        expect(await crm.offline.revalidateKeyed(HANDLER)).toBe(null);
        expect(await store.getAccessSignature()).toBe(signature);
        expect(crm.state.awaitingScope).toBe(false);
        expect(crm.isDegraded()).toBe(false);
        expect(crm.requiresNetworkRead()).toBe(true);
        expect(crm.getStatus({ onCrmView: true }).reason).toMatch(/couldn't check your saved CRM data/);
        crm.state.crmLost = true;
        expect(crm.canUseSavedData()).toBe(false);
        expect(crm.getOfflineIntake()).toBe(null);
        expect.verifySteps([]);
    });
}

test("CRM reconnect checks pipeline-only IDs in bounded pages across ordered company sets", async () => {
    const { crm, report } = await startReadyCrm();
    const store = await crm.getStore();
    const companyIds = crm.companySelection;
    const other = [...companyIds, Math.max(...companyIds) + 1];
    const otherStore = await store.forCompanyScope(other);
    const ids = Array.from({ length: 105 }, (_, i) => i + 1);
    expect(await store.savePipeline(savedExtent(1, ids))).toBe(true);
    expect(await otherStore.savePipeline(savedExtent(2, [1001]))).toBe(true);
    const requests = [];
    patchWithCleanup(crm.orm, {
        async search(_model, [[, , ids]], { context }) {
            expect(context.active_test).toBe(false);
            requests.push({ companies: context.allowed_company_ids, ids });
            return ids.filter((id) => id !== 1001);
        },
    });
    const finish = crm.beginRevalidation();
    crm.state.crmLost = true;
    expect(crm.canUseSavedData()).toBe(false);
    const checked = await crm.revalidateData(store, {
        companyIds, allowedCompanyIds: other, revokedCompanyIds: [], registryHash: report.registry_hash,
    }, report, () => true);
    expect(checked.scopes).toHaveLength(2);
    expect(requests.map(({ companies, ids }) => [companies, ids.length])).toEqual([
        [companyIds, 100], [companyIds, 5], [other, 1],
    ]);
    expect(requests.slice(0, 2).flatMap(({ ids }) => ids).sort((a, b) => a - b)).toEqual(ids);
    expect(await otherStore.getPipeline(null)).toBe(undefined);
    expect(await store.getPipeline(null)).toMatchObject({ leadIds: ids });
    finish();
    expect(crm.canUseSavedData()).toBe(false);
});

test("CRM reconnect withholds company data added after the scope catalog read", async () => {
    const [company] = serverState.companies;
    const otherId = company.id + 1;
    serverState.companies = [company, { ...company, id: otherId, name: "Other company" }];
    const original = [company.id, otherId];
    const late = [otherId, company.id];
    const switchCompanies = (ids) => user.activateCompanies([...ids], {
        includeChildCompanies: false, reload: false,
    });
    await switchCompanies(original);
    const { crm } = await startReadyCrm();
    const { offline } = crm;
    const store = await crm.getStore();
    const lateStore = await store.forCompanyScope(late);
    const records = [{ id: 42, name: "Saved opportunity" }];
    const activities = [{ id: 12, res_model: LEAD, res_id: 42 }];
    const reasons = [{ id: 7, name: "No budget" }];
    expect(await store.savePipeline(savedExtent(1, [41]))).toBe(true);
    onRpc("/mail/store", async (request) => {
        const { params } = await request.json();
        if (params.context?.allowed_company_ids?.join() === late.join() &&
            params.fetch_params.some(([name, { thread_model, thread_id, request_list }]) =>
                name === "mail.thread" && thread_model === LEAD && thread_id === 42 &&
                request_list?.includes("activities"))) {
            return {
                "mail.thread": [{ model: LEAD, id: 42, hasReadAccess: true, activities: [12] }],
                [ACTIVITY]: activities,
            };
        }
    });
    let refresh;
    patchWithCleanup(crm, {
        refreshSavedLeads(...args) {
            return (refresh = super.refreshSavedLeads(...args));
        },
    });
    let added = false;
    patchWithCleanup(store, {
        async listCompanyScopes(options) {
            const scopes = await super.listCompanyScopes(options);
            if (!added) {
                added = true;
                expect(scopes).toEqual([original]);
                expect(await lateStore.savePipeline(savedExtent(2, [42]), options)).toBe(true);
                expect(await lateStore.saveLead(42, { specification: { name: {} }, records }, options)).toBe(true);
                expect(await lateStore.saveHistory(42, { activities }, options)).toBe(true);
                expect(await lateStore.savePrimedList("lostReasons", reasons, options)).toBe(true);
                expect((await lateStore.getAccessVersion()).version).toBe(options.accessVersion);
            }
            return scopes;
        },
    });
    const checks = [];
    const lateCheck = Promise.withResolvers();
    after(() => lateCheck.resolve());
    patchWithCleanup(crm.orm, {
        async search(_model, [[, , ids]], { context }) {
            checks.push([context.allowed_company_ids, ids]);
            if (ids.includes(42)) {
                await lateCheck.promise;
            }
            return ids;
        },
        webRead: async () => records,
    });

    expect(await offline.revalidateKeyed(HANDLER)).toMatchObject({ ready: true });
    expect(checks).toEqual([[original, [41]]]);
    offline.setOffline(true);
    expect(await crm.readSaved("getPipeline", [null])).toMatchObject({ leadIds: [41] });
    await switchCompanies(late);
    expect(crm.requiresNetworkRead()).toBe(true);
    expect(await crm.readSaved("getPipeline", [null])).toBe(undefined);
    expect(await crm.readSaved("getLead", [42])).toBe(undefined);
    expect(await crm.readSaved("getHistory", [42])).toBe(undefined);
    expect(crm.getPrimedList("lostReasons")).toBe(undefined);
    expect(crm.getCapability(A.LEAD, { saved: true }).status).toBe(S.UNAVAILABLE);
    await switchCompanies(original);
    expect(await crm.readSaved("getPipeline", [null])).toMatchObject({ leadIds: [41] });

    offline.setOffline(false);
    await switchCompanies(late);
    await waitUntil(() => checks.some(([, ids]) => ids.includes(42)));
    expect(checks[1]).toEqual([late, [42]]);
    expect(crm.requiresNetworkRead()).toBe(true);
    expect(crm.getCapability(A.LEAD, { saved: true }).status).toBe(S.ONLINE);
    const checking = offline.revalidateKeyed(HANDLER);
    lateCheck.resolve();
    expect(await checking).toMatchObject({ ready: true, companyIds: late });
    await refresh;
    await waitUntil(() => crm.state.lists.lostReasons);

    offline.setOffline(true);
    expect(await crm.readSaved("getPipeline", [null])).toMatchObject({ leadIds: [42] });
    expect(await crm.readSaved("getLead", [42])).toMatchObject({ data: { records } });
    expect(await crm.readSaved("getHistory", [42])).toMatchObject({ activities: { value: activities } });
    expect(crm.getPrimedList("lostReasons")).toEqual(reasons);
    expect(crm.getCapability(A.LEAD, { saved: true }).status).toBe(S.SUPPORTED_READ);
});

test("CRM reconnect releases assurance before batched refresh and keeps checked data on a second drop", async () => {
    const { crm } = await startReadyCrm();
    const store = await crm.getStore();
    const ids = [1, 2, 3, 4, 5, 6];
    for (const id of ids) {
        const specification = id % 2 ? { name: {}, phone: {} } : { phone: {}, name: {} };
        await store.saveLead(id, { specification, records: [{ id, name: "Saved" }] });
    }
    patchWithCleanup(crm, { isPhoneOrApp: () => false });
    await crm.recordPipelineRender(savedExtent(1, [5, 6]), crm.beginLoad());
    await store.savePipeline(savedExtent(2, [1, 2]), { savedAt: Date.now() + 1 });
    expect(await store.getPipeline(null)).toMatchObject({ teamId: 2 });
    const sent = [];
    const refresh = [Promise.withResolvers(), Promise.withResolvers()];
    let work;
    patchWithCleanup(crm, {
        refreshSavedLeads(...args) {
            return (work = super.refreshSavedLeads(...args));
        },
    });
    patchWithCleanup(crm.orm, {
        search: async (_model, [[, , ids]]) => ids,
        async webRead(_model, ids) {
            const reply = refresh[sent.length];
            sent.push(ids);
            await reply.promise;
            return ids.map((id) => ({ id, name: "Refreshed" }));
        },
    });
    expect(await crm.offline.revalidateKeyed(HANDLER)).toMatchObject({ ready: true });
    await waitUntil(() => sent.length === 1);
    expect(sent[0]).toEqual([5, 6]);
    refresh[0].resolve();
    await waitUntil(() => sent.length === 2);
    expect([...sent[1]].sort()).toEqual([1, 2, 3, 4]);
    crm.offline.setOffline(true);
    expect(crm.canUseSavedData()).toBe(true);
    expect(await crm.readSaved("getLead", [1])).toMatchObject({ data: { records: [{ id: 1, name: "Saved" }] } });
    refresh[1].resolve();
    await work;
    expect(await store.getLead(1)).toMatchObject({ data: { records: [{ id: 1, name: "Saved" }] } });
    expect(await store.getLead(5)).toMatchObject({ data: { records: [{ id: 5, name: "Refreshed" }] } });
});

test("CRM failed background eviction prevents publication of a still-pending sender assurance", async () => {
    const { crm, journal } = await startReadyCrm();
    const store = await crm.getStore();
    await store.saveLead(1, { specification: { name: {} }, records: [{ id: 1, name: "Saved" }] });
    patchWithCleanup(store, {
        forCompanyScope: async () => store,
        invalidateLeads: async () => undefined,
    });
    const answerRead = Promise.withResolvers();
    const resuming = Promise.withResolvers();
    const resumed = Promise.withResolvers();
    after(() => {
        answerRead.resolve([]);
        resumed.resolve();
    });
    patchWithCleanup(crm.orm, {
        search: async (_model, [[, , ids]]) => ids,
        webRead: () => answerRead.promise,
    });
    patchWithCleanup(journal, {
        async resume(...args) {
            resuming.resolve();
            await resumed.promise;
            return super.resume(...args);
        },
    });
    const check = crm.offline.revalidateKeyed(HANDLER, { resume: true });
    await resuming.promise;
    answerRead.resolve([]);
    await waitUntil(() => crm.state.savedScopeBlocked);
    resumed.resolve();
    expect(await check).toBe(null);
    expect(crm.offline.getKeyedReadiness(HANDLER)).toBe(null);
    expect(crm.getOfflineIntake()).toBe(null);
});

test("CRM reconnect isolates a related chatter denial without dropping the lead", async () => {
    const { crm } = await startReadyCrm();
    const store = await crm.getStore();
    const ids = [1, 2];
    const specification = { name: {} };
    for (const id of ids) {
        await store.saveLead(id, { specification, records: [{ id, name: "Saved" }] });
        const fields = { contact_fields: { values: { partner_fields: ["old"] } } };
        if (id === 1) {
            fields.followers = { values: { followersCount: 2 } };
        }
        await store.saveHistory(id, { fields });
    }
    const batches = [];
    onRpc("/mail/store", async (request) => {
        const { id: rpcId, params } = await request.json();
        batches.push(params.fetch_params.map(([, { thread_id }]) => thread_id));
        if (params.fetch_params.some(([, { thread_id, request_list }]) =>
            thread_id === 1 && request_list.includes("contact_fields"))) {
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpcId, error: {
                code: 200, message: "Private contact", data: { name: "odoo.exceptions.AccessError" },
            } }));
        }
        return { "mail.thread": params.fetch_params.map(([, { thread_id }]) => ({
            model: LEAD, id: thread_id, hasReadAccess: true,
            ...(thread_id === 1 ? { followersCount: 1 } : { partner_fields: ["current"] }),
        })) };
    });
    patchWithCleanup(crm.orm, {
        webRead: async (_model, ids) => ids.map((id) => ({ id, name: "Refreshed" })),
        search: async (_model, [[, , ids]]) => ids,
    });
    const access = await store.getAccessVersion();
    await crm.refreshLeadBatch({ store, selected: true, context: user.context }, ids,
        { accessVersion: access.version }, () => true);
    expect(batches).toEqual([[1, 2], [1], [1, 1], [1], [1], [2]]);
    expect(await store.getLead(1)).toMatchObject({ data: { records: [{ id: 1, name: "Refreshed" }] } });
    const history = await store.getHistoryMetadata(1);
    expect(history.fields.contact_fields).toBe(undefined);
    expect(history.fields.followers.value.values).toEqual({ followersCount: 1 });
    expect(await store.getHistoryMetadata(2)).toMatchObject({
        fields: { contact_fields: { value: { values: { partner_fields: ["current"] } } } },
    });
    expect(crm.isLeadRevoked(1)).toBe(false);
});

test("Unsafe prepared save intents never enter the CRM journal", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, journal, report } = await startReadyCrm();
    const { offline, owner } = crm;
    report.unsafe_paths = [
        `${LEAD}.web_save:create`, `${LEAD}.web_save:field:stage_id`,
        `${LEAD}.web_save:other_assignee`, `${LEAD}.web_save:pending_attachments`,
    ];
    await offline.revalidateKeyed(HANDLER);
    const send = async () => {
        expect.step("baseline sender");
        return [{ id: RECORD_ID }];
    };
    const blocked = [
        leadCall("web_save", [[RECORD_ID], { stage_id: 2, name: "Harbor" }]),
        leadCall("web_save", [[], { name: "New opportunity" }]),
        leadCall("web_save", [[RECORD_ID], { user_id: user.userId + 1 }]),
        leadCall("web_save", [[RECORD_ID], { priority: "2" }], {
            context: { ...user.context, pending_attachment_ids: [7] },
        }),
    ];
    for (const op of blocked) {
        expect(await submitCrmOperation(crm, offline, op, { send })).toMatchObject({ applied: true });
        expect.verifySteps(["baseline sender"]);
    }
    crm.state.crmLost = true;
    offline.setOffline(true);
    const placeholder = browser.crypto.randomUUID();
    const dependent = { ...leadCall("web_save", [[placeholder], { stage_id: 2 }]), dependency: placeholder };
    for (const op of [...blocked, dependent]) {
        const answer = await offline.submit(HANDLER, { ...op, intake: "offline" });
        expect(answer.refused).toBe(true);
        expect(answer.error.message).toBe("This change has to be made while connected.");
    }
    expect(await journal.list(owner)).toEqual([]);
    expect(wire.calls).toHaveLength(0);

    const plain = leadCall("web_save", [[RECORD_ID], { user_id: user.userId, priority: "2" }], {
        context: { ...user.context, pending_attachment_ids: [] },
    });
    expect(await offline.submit(HANDLER, { ...plain, intake: "offline" })).toEqual({ queued: true });
    expect(await journal.list(owner)).toHaveLength(1);
    expect(wire.calls).toHaveLength(0);
});

test("Only the combined notification and push effects refuse a save before journaling", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, journal, report } = await startReadyCrm();
    const { offline, owner } = crm;
    report.unsafe_paths = [
        `${LEAD}.web_save:notifies:field:stage_id`,
        `${LEAD}.web_save:enables_push:field:email_from`,
    ];
    await offline.revalidateKeyed(HANDLER);
    crm.state.crmLost = true;
    offline.setOffline(true);
    const submit = (values) => offline.submit(HANDLER, {
        ...leadCall("web_save", [[RECORD_ID], values]), intake: "offline",
    });
    const stage = { stage_id: 2 };
    const contact = { email_from: "contact@example.test" };
    expect(await submit({ ...stage, ...contact })).toMatchObject({ refused: true });
    expect(await journal.list(owner)).toEqual([]);
    for (const values of [stage, contact]) {
        expect(await submit(values)).toEqual({ queued: true });
    }
    const entries = await journal.list(owner);
    expect(entries.map((entry) => entry.value.request.params.args[1])).toEqual([stage, contact]);
    const mixed = await submit({ ...contact, ...stage });
    expect(mixed.refused).toBe(true);
    expect(mixed.error.message).toBe("This change has to be made while connected.");
    expect((await journal.list(owner)).map((entry) => entry.key)).toEqual(entries.map((entry) => entry.key));
    expect(wire.calls).toHaveLength(0);
});

test("CRM internal cache clear retires source tokens without cancelling its reconnect check", async () => {
    const { crm } = await startReadyCrm();
    const finish = crm.beginRevalidation();
    const token = crm.beginLoad();
    const { onSource } = crm.cacheOptions(token);
    crm.invalidateReads([]);
    expect(crm.isCurrent(token.generation)).toBe(true);
    expect(crm.isLoadCurrent(token)).toBe(false);
    expect(crm.state.checking).toBe(true);
    finish();
    onSource({ source: "disk", savedAt: Date.now() });
    expect(crm.state.ages).toEqual({});
});

function leadCall(method, args, kwargs = {}, kind = "call_kw") {
    return {
        kind,
        params: {
            model: LEAD, method, args,
            kwargs: { context: user.context, ...(method.startsWith("web_save") && { specification: {} }), ...kwargs },
        },
    };
}

function edit(name = "Renewal") {
    return leadCall("web_save", [[RECORD_ID], { name }], { specification: { name: {} } });
}

function note(context = user.context) {
    return {
        kind: "message_post",
        params: {
            thread_model: LEAD,
            thread_id: RECORD_ID,
            context,
            post_data: { body: "Call next week", subtype_xmlid: "mail.mt_note", message_type: "comment" },
            canned_response_ids: [14],
        },
    };
}

function feedback(attachmentIds = []) {
    return {
        kind: "call_kw",
        activityThread: { model: LEAD, id: RECORD_ID },
        params: {
            model: ACTIVITY,
            method: "action_feedback",
            args: [[18]],
            kwargs: { context: user.context, feedback: "Called", attachment_ids: attachmentIds },
        },
    };
}

function writesTo(...routes) {
    const calls = [];
    onRpc(
        routes,
        async (request) => {
            const { id, params } = await request.json();
            const response = Promise.withResolvers();
            const raw = (body, status = 200) => response.resolve(new Response(body, { status }));
            const reply = (data) => raw(JSON.stringify({ jsonrpc: "2.0", id, ...data }));
            const reject = (name, argument, { context = {}, args = [argument], responseId = id } = {}) => {
                const [code, message] = {
                    "werkzeug.exceptions.NotFound": [404, "404: Not Found"],
                    "odoo.http.session.SessionExpiredException": [100, "Odoo Session Expired"],
                    "odoo.http.session.CheckIdentityException": [100, "Odoo Session Expired"],
                }[name] ?? [0, "Odoo Server Error"];
                reply({ id: responseId, error: {
                    code, message,
                    data: { name, message: argument, arguments: args, context, timestamp: 1, debug: "" },
                } });
            };
            calls.push({
                id,
                url: new URL(request.url).pathname,
                params,
                respond: response.resolve,
                reply,
                succeed: (result) => reply({ result }),
                reject,
                refuse(name, argument, { code = argument, replay = false, context = {}, args } = {}) {
                    const reason = name === `${GUARD_ERROR}OfflineOperationRefused`
                        ? "guard"
                        : code === "NotFound"
                        ? "note"
                        : ["AccessDenied", "AccessError", "MissingError"].includes(code)
                        ? "target"
                        : "business";
                    const settled = context.crm_offline_settled || code === "stale" || code === "mismatch";
                    reject(name, argument, {
                        context: {
                            ...(!settled && { crm_offline_rejection: reason }),
                            ...context,
                            offline_refusal: { key: params.offline.op, code, replay },
                        },
                        args,
                    });
                },
            });
            return response.promise;
        },
        { pure: true }
    );
    after(() => {
        for (const call of calls) {
            call.respond(Response.error());
        }
    });
    return {
        calls,
        at(index) {
            return waitUntil(() => calls[index]);
        },
    };
}

async function settle(offline, reply) {
    const revision = offline.keyedRevision();
    reply();
    await waitUntil(() => offline.keyedRevision() > revision);
}

test("Desktop replay retires the last queue key without requesting readiness again", async () => {
    const { crm, journal, report } = await startReadyCrm({ phone: false });
    const { owner, offline } = crm;
    let readinessRequests = 0;
    onRpc(`${GUARD}/ready`, () => {
        readinessRequests++;
        return report;
    });
    const wire = writesTo(SAVE);
    const busy = offlineScope.offlineBusyKey(owner);
    expect(await journal.getKeys(owner)).toMatchObject({
        queueKey: undefined, wrappedKey: undefined, recoveryKey: undefined,
    });
    expect(await journal.list(owner)).toEqual([]);
    expect(wire.calls).toEqual([]);

    offline.setOffline(true);
    offline.setOffline(false);
    await waitUntil(() => offline.getKeyedReadiness(HANDLER));
    expect(readinessRequests).toBe(1);

    offline.setOffline(true);
    const op = { ...edit(), intake: "offline" };
    expect(await offline.submit(HANDLER, op)).toEqual({ queued: true });
    const [entry] = await journal.list(owner);
    expect(wire.calls).toHaveLength(0);
    offline.setOffline(false);
    const attempt = await wire.at(0);
    expect(attempt.params.offline.op).toBe(entry.key);
    attempt.succeed([{ id: RECORD_ID, name: op.params.args[1].name }]);
    await waitUntil(() => !browser.localStorage.getItem(busy) && !offline._senderRunning);
    expect(await journal.list(owner)).toEqual([]);
    const { queueKey, wrappedKey, recoveryKey } = await journal.getKeys(owner);
    expect([queueKey, wrappedKey, recoveryKey]).toEqual([undefined, undefined, undefined]);
    expect(readinessRequests).toBe(2);
    expect(crm.getWriteDecision(edit())).toEqual({ status: S.ONLINE });

    offline.setOffline(true);
    expect(crm.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS)).toEqual({
        status: S.UNAVAILABLE,
        reason: "key_unavailable",
    });
    expect((await submitCrmOperation(crm, offline, edit())).refused).toBe(true);
    expect(browser.localStorage.getItem(busy)).toBe(null);
    expect(await journal.list(owner)).toEqual([]);
    expect(wire.calls).toHaveLength(1);
    expect(readinessRequests).toBe(2);

    offline.setOffline(false);
    await waitUntil(() => offline.getKeyedReadiness(HANDLER));
    expect(readinessRequests).toBe(3);
    expect((await journal.getKeys(owner)).queueKey.extractable).toBe(false);
});

test("A transient CRM scope error only blocks saved reads and replay", async () => {
    const { crm } = await startReadyCrm();
    const { offline } = crm;
    crm.state.crmLost = true;
    const responses = writesTo(`${GUARD}/ready`);
    const check = offline.revalidateKeyed(HANDLER);
    expect(crm.state.awaitingScope).toBe(true);
    (await responses.at(0)).reject("odoo.exceptions.UserError", "Readiness temporarily unavailable");
    expect(await check).toBe(null);
    expect(crm.state.awaitingScope).toBe(false);
    expect(crm.isReadDegraded()).toBe(false);
    expect(crm.requiresNetworkRead()).toBe(true);
    expect(crm.canUseSavedData()).toBe(false);
    expect(offline.getKeyedReadiness(HANDLER)).toBe(null);
    const { visible, reason } = crm.getStatus({ onCrmView: true });
    expect(visible).toBe(true);
    expect(String(reason)).toBe("Odoo couldn't check your saved CRM data. Use CRM while connected to check again.");
});

for (const [label, params] of [
    ["team read", { model: "crm.team", method: "get_team_switcher_data" }],
    ["Lost wizard", { model: "crm.lead.lost", method: "action_lost_reason_apply" }],
    ["lead activity", { model: ACTIVITY, method: "action_feedback", args: [[18]] }],
]) {
    test(`CRM ${label} loss survives unrelated success and an untrusted readiness reply`, async () => {
        const { crm, report } = await startReadyCrm();
        const { offline } = crm;
        if (params.model === ACTIVITY) {
            crm.mail[ACTIVITY].insert({ id: 18, res_model: LEAD, res_id: RECORD_ID });
        }
        const target = `/web/dataset/call_kw/${params.model}/${params.method}`;
        const responses = writesTo(target, `${GUARD}/ready`);
        const unrelated = "/crm-test/unrelated-success";
        onRpc(unrelated, () => true);
        const read = rpc(target, params).catch((error) => error);
        const first = await responses.at(0);
        first.respond(new Response("", { status: 502 }));
        expect(await read).toBeInstanceOf(ConnectionLostError);
        expect(crm.state.crmLost).toBe(true);
        await rpc(unrelated);
        const readiness = await responses.at(1);
        expect(offline.isOffline()).toBe(false);
        expect(crm.isDegraded()).toBe(true);
        const check = offline.revalidateKeyed(HANDLER);
        readiness.succeed({ ...report, registry_hash: "different-registry" });
        expect(await check).toBe(null);
        expect(crm.isDegraded()).toBe(true);
        expect(crm.isReadDegraded()).toBe(false);
        expect(crm.requiresNetworkRead()).toBe(true);
        expect(crm.getStatus({ onCrmView: true }).reason).toMatch(/couldn't check/);
        browser.dispatchEvent(new Event("online"));
        const retry = await responses.at(2);
        expect(retry.url).toBe(`${GUARD}/ready`);
        const retried = offline.revalidateKeyed(HANDLER);
        retry.succeed(report);
        expect(await retried).toMatchObject({ ready: true });
        expect(crm.isDegraded()).toBe(false);
        expect(crm.requiresNetworkRead()).toBe(false);
    });
}

for (const [label, url, operation, success] of [
    ["Lost", `${GUARD}/lost`, () => ({ kind: "lost", params: {
        lead_ids: [RECORD_ID], lost_reason_id: false, lost_feedback: "No budget", context: user.context,
    } }), false],
    ["activity", FEEDBACK, feedback, 23],
]) {
    test(`CRM guarded ${label} uses connectivity only from its current resend`, async () => {
        const wire = writesTo(url);
        const { crm, journal } = await startReadyCrm();
        const { offline, owner } = crm;
        const unrelated = "/crm-test/unrelated-success";
        onRpc(unrelated, () => true);
        const sending = offline.submit(HANDLER, operation());
        const original = await wire.at(0);
        await rpc(unrelated);
        const resend = await wire.at(1);
        expect(resend.params.offline).toMatchObject({ op: original.params.offline.op, resend: true });
        await sending;
        await settle(offline, () => resend.succeed(success));
        expect(await journal.list(owner)).toEqual([]);
        const loss = Promise.withResolvers();
        const listener = ({ detail }) => {
            if (detail.error instanceof ConnectionLostError && detail.data?.params?.offline) {
                loss.resolve();
            }
        };
        rpcBus.addEventListener("RPC:RESPONSE", listener);
        after(() => rpcBus.removeEventListener("RPC:RESPONSE", listener));
        original.respond(new Response("", { status: 502 }));
        await loss.promise;
        expect(crm.isDegraded()).toBe(false);
        const next = offline.submit(HANDLER, operation());
        const current = await wire.at(2);
        current.respond(new Response("", { status: 502 }));
        expect(await next).toEqual({ queued: true });
        expect(crm.state.crmLost).toBe(true);
        expect(offline.isOffline()).toBe(true);
    });
}

function forbidLegacyQueue(offline) {
    patchWithCleanup(offline, {
        scheduleORM() {
            expect.step("Legacy queue used");
            throw new Error("CRM work reached the legacy queue");
        },
    });
}

function traceEnvelope(offline, owner, registryHash) {
    expect(offline).toMatchObject({
        v: 1,
        owner: `${owner.db}:${owner.uid}`,
        ready: registryHash,
    });
    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
    expect(offline.op).toMatch(uuid);
    expect(offline.journal).toMatch(uuid);
    expect(offline.time).toBeOfType("number");
    expect(offline.trace.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(offline.trace.span_id).toMatch(/^[0-9a-f]{16}$/);
}

const leadWrites = [
    ["Edit lead", "web_save", [[41], { name: "Renewal", expected_revenue: 850 }]],
    ["Set stage", "web_save", [[41], { stage_id: 5 }]],
    ["Set priority", "web_save", [[41], { priority: "2" }]],
    ["Assign salesperson", "web_save", [[41], { user_id: 23 }]],
    ["Link and unlink tags", "web_save", [[41], { tag_ids: [x2ManyCommands.link(7), x2ManyCommands.unlink(9)] }]],
    ["Quick create", "web_save", [[], { name: "New lead", expected_revenue: 120 }]],
    ["Create from form", "web_save", [[], { name: "New lead", email_from: "lead@example.invalid", phone: "5550101" }]],
    ["Move a card", "web_save", [[41], { stage_id: 7 }]],
    ["Move cards to one stage", "web_save", [[41, 14], { stage_id: 7 }]],
    ["Move cards to different stages", "web_save_multi", [[41, 14], [{ stage_id: 7 }, { stage_id: 4 }]]],
    ["Delete lead", "web_unlink", [[41]], true],
    ["Archive lead", "action_archive", [[41]], null],
    ["Unarchive lead", "action_unarchive", [[41]], null],
];

for (const [label, method, args, returned] of leadWrites) {
    test(`${label} keeps the ORM request`, async () => {
        const guarded = `${GUARD}/call_kw/${LEAD}/${method}`;
        const baseline = `/web/dataset/call_kw/${LEAD}/${method}`;
        const wire = writesTo(guarded, baseline);
        const { crm, report } = await startReadyCrm();
        const { offline } = crm;
        const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: offline }, { crmOffline: crm });
        const viewContext = {
            allowed_company_ids: [...user.context.allowed_company_ids],
            default_team_id: 11,
            default_stage_id: 7,
            pending_attachment_ids: [13],
            lang: "en_US",
        };
        const save = method.startsWith("web_save");
        const values = method === "web_save_multi" ? args[1] : [args[1]];
        const specification = values[0]?.stage_id
            ? { name: {}, stage_id: { fields: { display_name: {} } } }
            : { name: {} };
        const kwargs = { context: viewContext, ...(save && { specification }) };
        const input = leadCall(method, args, { ...kwargs, context: { ...user.context, ...viewContext } });
        expect(crm.getWriteDecision(input)).toMatchObject({ status: "protected_write" });
        const pending = method === "web_save_multi"
            ? orm.webSaveMulti(LEAD, ...args, kwargs)
            : orm.call(LEAD, method, args, kwargs);
        const request = await wire.at(0);
        const { offline: envelope = {}, ...params } = request.params;
        expect(request.url).toBe(guarded);
        expect(params).toEqual({
            model: LEAD, method, args,
            kwargs: { ...kwargs, context: { ...user.context, ...viewContext } },
        });
        traceEnvelope(envelope, crm.owner, report.registry_hash);
        expect(envelope).toMatchObject({ seq: 1, settled: 0, resend: false, intake: "online" });
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            { key: envelope.op, state: "pending", ...(save && !args[0].length && { creates: true }) },
        ]);
        const names = { 41: "Harbor", 14: "Lakeside" };
        const result = save ? (args[0].length ? args[0] : [57]).map((id, index) => {
            const vals = values[method === "web_save_multi" ? index : 0];
            return {
                id, name: vals.name ?? names[id],
                ...(specification.stage_id && {
                    stage_id: { id: vals.stage_id, display_name: `Stage ${vals.stage_id}` },
                }),
            };
        }) : returned;
        request.succeed(result);
        expect(await pending).toEqual(result);
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

const wonEffect = {
    type: "rainbow_man", message: "Congratulations!", fadeout: "slow", img_url: "/web/static/img/smile.svg",
};
for (const [label, method, effect] of [
    ["Mark won", "action_set_won_rainbowman", wonEffect],
    ["Mark won no-op", "action_set_won_rainbowman"],
    ["Restore", "action_restore"],
]) {
    test(`${label} sends the final button context`, async () => {
        const guarded = `${GUARD}/call_button/${LEAD}/${method}`;
        const baseline = `/web/dataset/call_button/${LEAD}/${method}`;
        const wire = writesTo(guarded, baseline);
        const effects = [];
        mockService("effect", { add: (effect) => effects.push(effect) });
        const { crm } = await startReadyCrm();
        const context = { ...user.context, default_team_id: 11, partner_id: 52 };
        const buttonContext = { active_id: RECORD_ID, partner_id: 63 };
        const pending = getService("action").doActionButton({
            type: "object", name: method, resId: RECORD_ID, resModel: LEAD,
            context, buttonContext, buttonRpc: makeCrmButtonRpc(crm, crm.offline),
        });
        const request = await wire.at(0);
        const { offline, ...params } = request.params;
        expect(request.url).toBe(guarded);
        expect(offline.resend).toBe(false);
        expect(params).toEqual({
            model: LEAD, method, args: [[RECORD_ID]],
            kwargs: { context: { ...context, ...buttonContext } },
        });
        request.succeed(effect ? { type: "ir.actions.act_window_close", effect } : false);
        await pending;
        expect(effects).toEqual(effect ? [effect] : []);
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

const noteRow = { id: 72, model: LEAD, res_id: RECORD_ID, body: ["markup", "<p>Call next week</p>"] };
const noteResult = { store_data: { "mail.message": [noteRow] }, message_id: noteRow.id };
for (const [label, route, makeIntent, result] of [
    ["Lost", LOST, () => {
        const params = { lead_ids: [41, 14], lost_reason_id: 3, lost_feedback: "Budget cut", context: { ...user.context, default_team_id: 11 } };
        return [{ kind: "lost", params }, { ...params, lead_ids: [14, 41] }];
    }, false],
    ["Note", NOTE, () => {
        const op = note({ ...user.context, mail_create_nosubscribe: true });
        return [op, op.params];
    }, noteResult],
    ["Activity feedback", FEEDBACK, () => {
        const op = feedback([17]);
        return [op, op.params];
    }, 76],
]) {
    test(`${label} sends one guarded intent`, async () => {
        const wizard = "/web/dataset/call_kw/crm.lead.lost/web_save";
        const baseline = route === NOTE ? "/mail/message/post" : `/web/dataset/call_kw/${ACTIVITY}/action_feedback`;
        const wire = writesTo(route, wizard, baseline);
        const { crm } = await startReadyCrm();
        const [operation, expected] = makeIntent();
        const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: crm.offline }, {
            crmOffline: crm, activityThread: operation.activityThread,
        });
        const sending = route === FEEDBACK
            ? orm.call(ACTIVITY, "action_feedback", expected.args, expected.kwargs)
            : submitCrmOperation(crm, crm.offline, operation, {
                send: () => rpc(baseline, operation.params),
            });
        const request = await wire.at(0);
        const { offline, ...params } = request.params;
        expect(request.url).toBe(route);
        expect(offline.intake).toBe("online");
        expect(params).toEqual(expected);
        request.succeed(result);
        expect(await sending).toEqual({ applied: true, result });
        expect(wire.calls).toHaveLength(1);
    });
}
test("Offline intake refuses online-only note and Lost inputs before journaling", async () => {
    const wire = writesTo(NOTE, LOST, "/mail/message/post");
    const { crm, journal } = await startReadyCrm();
    const notes = [
        ["attachment_ids", [17]],
        ["attachment_tokens", ["attachment-token"]],
        ["partner_ids", [14]],
        ["partner_cc_ids", [15]],
        ["partner_emails", ["note-to@example.test"]],
        ["partner_cc_emails", ["note-cc@example.test"]],
        ["role_ids", [3]],
        ["body", '<p><img src="data:image/png;base64,AAAA"></p>'],
    ].map(([field, value]) => {
        const operation = note();
        operation.params.post_data[field] = value;
        return operation;
    });
    const lost = { kind: "lost", params: { lead_ids: [RECORD_ID, NEXT_ID], context: user.context } };
    for (const operation of [...notes, lost]) {
        const result = await crm.offline.submit(HANDLER, { ...operation, intake: "offline" });
        expect(result.refused).toBe(true);
        expect(result.error).toBeInstanceOf(OfflineUnavailableError);
        expect(result.error.message).toBe("Needs a connection.");
    }
    expect(await journal.list(crm.owner)).toEqual([]);
    expect(wire.calls).toHaveLength(0);
});

for (const [label, raw, guardCode] of [
    ["Connection loss", () => Response.error()],
    ["HTTP 502", () => new Response("Bad gateway", { status: 502 })],
    ["Non-JSON reply", () => new Response("No JSON")],
    ["HTTP 404", () => new Response("Not found", { status: 404 }), "not_ready"],
    ["Guard not ready", null, "not_ready"],
    ["Registry changed", null, "changed"],
]) {
    test(`${label} keeps the entry for a guarded resend`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, report } = await startReadyCrm();
        const { offline } = crm;
        forbidLegacyQueue(offline);
        const context = { ...user.context, default_team_id: 11, pending_attachment_ids: [13] };
        const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: offline }, { crmOffline: crm });
        const args = [[RECORD_ID], { name: "Renewal" }];
        const kwargs = { context, specification: { name: {} }, next_id: NEXT_ID };
        const pending = orm.webSave(LEAD, ...args, kwargs).catch((error) => error);
        const initial = await wire.at(0);
        expect(initial.url).toBe(SAVE);
        expect(initial.params.kwargs).toEqual(kwargs);
        expect(initial.params.args).toEqual(args);
        expect(initial.params.offline.resend).toBe(false);
        if (guardCode) {
            report.ready = false;
        }
        if (raw) {
            initial.respond(raw());
        } else {
            initial.reject(`${GUARD_ERROR}OfflineGuardUnavailable`, guardCode);
        }
        expect(await pending).toBeInstanceOf(CrmQueuedError);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            { key: initial.params.offline.op, state: "pending" },
        ]);
        await crm.refreshEntries(offline.keyedRevision());
        const status = crm.getStatus({ onCrmView: true });
        expect(status.pending).toBe(1);
        expect(String(status.guardUnavailable)).toBe(guardCode
            ? "The server can't receive offline changes yet. They will be sent when it can."
            : "");
        if (guardCode) {
            await offline.revalidateKeyed(HANDLER);
            expect(offline.getKeyedReadiness(HANDLER)).toBe(null);
        } else {
            expect(offline.isOffline()).toBe(true);
        }
        await animationFrame();
        expect(wire.calls).toHaveLength(1);
        report.ready = true;
        if (guardCode === "changed") {
            report.registry_hash += "-updated";
        }
        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const retry = await wire.at(1);
        expect(retry.url).toBe(SAVE);
        expect(retry.params.kwargs).toEqual({ context, specification: {} });
        expect(retry.params.args).toEqual(initial.params.args);
        expect(retry.params.offline).toEqual({
            ...initial.params.offline,
            ready: report.registry_hash,
            resend: true,
            trace: retry.params.offline.trace,
        });
        expect(retry.params.offline.trace).not.toEqual(initial.params.offline.trace);
        await settle(offline, () => retry.succeed({ offline_applied: {
            key: initial.params.offline.op, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false,
        } }));
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE]);
        expect.verifySteps([]);
    });
}

test("A held write does not fall back to the baseline route", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm } = await startReadyCrm();
    const { offline } = crm;
    forbidLegacyQueue(offline);
    let answered = false;
    const pending = submitCrmOperation(crm, offline, edit(), { send: () => rpc(BASELINE) }).then((answer) => {
        answered = true;
        return answer;
    });
    const request = await wire.at(0);
    try {
        expect(request.params.kwargs).toEqual({ context: user.context, specification: { name: {} } });
        await animationFrame();
        expect(answered).toBe(false);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            { key: request.params.offline.op, state: "pending" },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
    } finally {
        request.succeed([{ id: RECORD_ID, name: "Renewal" }]);
        await pending;
    }
    expect(await pending).toEqual({ applied: true, result: [{ id: RECORD_ID, name: "Renewal" }] });
    expect.verifySteps([]);
});

test("A receipt for an already-retired key does not stop the queued sender", async () => {
    const wire = writesTo(SAVE);
    const { crm, journal } = await startReadyCrm();
    const { offline } = crm;
    const committed = Promise.withResolvers();
    const release = Promise.withResolvers();
    let firstKey;
    patchWithCleanup(journal, {
        async settle(owner, key, ...args) {
            const changed = await super.settle(owner, key, ...args);
            if (key === firstKey && changed) {
                committed.resolve();
                await release.promise;
            }
            return changed;
        },
    });
    const initial = offline.submit(HANDLER, edit());
    try {
        const first = await wire.at(0);
        firstKey = first.params.offline.op;
        const other = leadCall("web_save", [[RECORD_ID], { priority: "1" }]);
        expect(await offline.submit(HANDLER, other)).toEqual({ queued: true });
        onRpc("/web/webclient/version_info", () => ({}));
        await offline.checkConnection();
        await initial;
        const retry = await wire.at(1);
        expect(retry.params.offline.op).toBe(firstKey);
        first.succeed([{ id: RECORD_ID, name: "Renewal" }]);
        await committed.promise;
        retry.succeed({ offline_applied: { key: firstKey, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false } });
        const next = await wire.at(2);
        expect(next.params.offline.op).not.toBe(firstKey);
        expect(next.params.offline.seq).toBe(first.params.offline.seq + 1);
        await settle(offline, () => next.succeed([{ id: RECORD_ID, priority: "1" }]));
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
    } finally {
        release.resolve();
    }
});

test("A superseded guarded failure does not leave CRM degraded", async () => {
    const wire = writesTo(SAVE);
    const { crm, journal } = await startReadyCrm();
    const { offline } = crm;
    const initial = offline.submit(HANDLER, edit());
    const first = await wire.at(0);
    onRpc("/web/webclient/version_info", () => ({}));
    await offline.checkConnection();
    await initial;
    const retry = await wire.at(1);
    expect(retry.params.offline.op).toBe(first.params.offline.op);
    await settle(offline, () => retry.succeed([{ id: RECORD_ID }]));
    first.respond(Response.error());
    await waitUntil(async () => (await journal.listTraces(crm.owner)).some(
        ({ outcome }) => outcome === "connection_lost"
    ));
    expect(crm.isDegraded()).toBe(false);
    expect(await offline.keyedEntries(HANDLER)).toEqual([]);
});

test("A first receipt retires a save without returning record data", async () => {
    const wire = writesTo(SAVE);
    const { crm } = await startReadyCrm();
    const pending = submitCrmOperation(crm, crm.offline, edit());
    const request = await wire.at(0);
    request.succeed({ offline_applied: {
        key: request.params.offline.op, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false,
    } });
    const answer = await pending;
    expect(answer).toEqual({ queued: true, entry: answer.entry });
    expect(answer.entry.key).toBe(request.params.offline.op);
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
});

for (const withheld of [false, true]) {
    test(withheld ? "A withheld create ID rejects the move" : "A create receipt supplies the move ID", async () => {
        const wire = writesTo(SAVE);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        const create = leadCall("web_save", [[], { name: "New lead" }]);
        const pending = offline.submit(HANDLER, create);
        const first = await wire.at(0);
        expect(first.params.kwargs).toEqual({ context: user.context, specification: {} });
        const key = first.params.offline.op;
        const move = leadCall("web_save", [[key], { stage_id: 4 }]);
        expect(await offline.submit(HANDLER, { ...move, dependency: key })).toEqual({ queued: true });
        first.succeed({ offline_applied: {
            key, res_ids: { [LEAD]: withheld ? [] : [56] }, withheld,
        } });
        expect(await pending).toEqual({ queued: true });
        if (withheld) {
            const entries = await offline.keyedEntries(HANDLER);
            expect(entries).toMatchObject([{ state: "rejected", reason: "create_withheld" }]);
            expect(String(crmOfflineOperations.reason(entries[0].reason))).toBe(
                "The new opportunity is no longer available to you."
            );
            await animationFrame();
            expect(wire.calls).toHaveLength(1);
        } else {
            const second = await wire.at(1);
            expect(second.params.args).toEqual([[56], { stage_id: 4 }]);
            expect(second.params.kwargs).toEqual({ context: user.context, specification: {} });
            expect(second.params.offline.seq).toBe(first.params.offline.seq + 1);
            await settle(offline, () => second.succeed([{ id: 56 }]));
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        }
    });
}

test("Save and next does not treat the next lead as the created lead", () => {
    const params = leadCall("web_save", [[], { name: "New lead" }], {
        context: user.context, specification: { name: {} }, next_id: NEXT_ID,
    });
    const value = crmOfflineOperations.prepare(params);
    const entry = { key: "saved-key", value, creates: true };
    expect(crmOfflineOperations.classify({ entry, result: [{ id: NEXT_ID, name: "Next lead" }] }))
        .toEqual({ state: "retired" });
    expect(crmOfflineOperations.classify({
        entry, result: { offline_applied: { key: entry.key, res_ids: { [LEAD]: [56] }, withheld: false } },
    })).toEqual({ state: "retired", resId: 56 });
});

test("A waiting note caller gets the native guard error", async () => {
    const wire = writesTo(NOTE, "/mail/message/post");
    const { crm } = await startReadyCrm();
    const posting = crm.mail.doMessagePost(note().params).catch((error) => error);
    const attempt = await wire.at(0);
    const name = "werkzeug.exceptions.NotFound";
    const detail = "404 Not Found: The requested thread could not be found.";
    attempt.refuse(name, detail, { code: "NotFound", args: [] });
    const error = await posting;
    expect(error).toBeInstanceOf(RPCError);
    expect(error.exceptionName).toBe(name);
    expect(error.message).toBe("404: Not Found");
    expect(error.data.message).toBe(detail);
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
    expect(wire.calls.map(({ url }) => url)).toEqual([NOTE]);
});

const leadUnavailable = "This lead is no longer available to you.";
const refused = "Odoo refused this change. Open the lead when you're connected to see why.";
const connected = "This change has to be made while connected.";
const rejections = [
    ["Missing lead", edit, SAVE, "odoo.exceptions.MissingError", "Private lead name", "lead_unavailable", leadUnavailable],
    ["Hidden lead", edit, SAVE, "odoo.exceptions.AccessError", "Private lead name", "lead_unavailable", leadUnavailable],
    ["Missing note thread", note, NOTE, "werkzeug.exceptions.NotFound", "Private lead name", "lead_unavailable", leadUnavailable],
    ["Missing activity", feedback, FEEDBACK, "odoo.exceptions.MissingError", "Private activity name", "activity_unavailable", "This activity is no longer available to you."],
    ["Hidden activity", feedback, FEEDBACK, "odoo.exceptions.AccessError", "Private activity name", "activity_unavailable", "This activity is no longer available to you."],
    ["Activity done elsewhere", feedback, FEEDBACK, null, false, "activity_already_done", "This activity was already marked done. Your note was not added."],
    ["Business refusal", edit, SAVE, "odoo.exceptions.UserError", "Private lead name", "refused", refused],
    ["Business redirect", edit, SAVE, "odoo.exceptions.RedirectWarning", "Private lead name", "refused", refused],
    ["Invalid values", edit, SAVE, "odoo.exceptions.ValidationError", "Private lead name", "refused", refused],
    ["Durable subclass", edit, SAVE, "odoo.addons.crm.tests.CustomValidationError", "Private lead name", "refused", refused],
    [
        "State changed",
        () => leadCall("action_set_won_rainbowman", [[RECORD_ID]], { context: user.context }, "call_button"),
        WON, `${GUARD_ERROR}OfflineOperationRefused`, "state", "state",
        "This lead has changed, so this action no longer applies.",
    ],
    ["Onchange required", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "onchange", "onchange", connected],
    ["Unsafe path", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "unsafe", "unsafe", connected],
    ["Mismatched request", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "mismatch", "mismatch", "This change could not be matched with the one already recorded."],
    ...["invalid", "unsupported"].map((code) => [
        `Permanently ${code} request`, edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, code, code,
        "The server could not process this change.",
    ]),
];

for (const [label, makeOp, url, error, payload, reason, copy] of rejections) {
    test(`${label} keeps only safe review data`, async () => {
        const wire = writesTo(url);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        const op = makeOp();
        expect(await offline.submit(HANDLER, { ...op, intake: "offline" })).toEqual({ queued: true });
        const request = await wire.at(0);
        const [pending] = await offline.keyedEntries(HANDLER);
        expect(crmOfflineOperations.describe(pending).leadId).toBe(RECORD_ID);
        await settle(offline, () => {
            if (error) {
                const code = error === `${GUARD_ERROR}OfflineOperationRefused`
                    ? payload
                    : error.endsWith(".CustomValidationError")
                    ? "ValidationError"
                    : error.split(".").at(-1);
                const guardError = error === `${GUARD_ERROR}OfflineOperationRefused`;
                request.refuse(error, payload, { code, ...(guardError ? {} : { args: [] }) });
            } else {
                request.succeed(payload);
            }
        });
        const [entry] = await offline.keyedEntries(HANDLER);
        expect(entry).toMatchObject({ key: request.params.offline.op, reason });
        const retryable = !["mismatch", "invalid", "unsupported"].includes(reason);
        expect(crmOfflineOperations.canRetry(entry)).toBe(retryable);
        if (!retryable) {
            expect((await offline.retryKeyed(HANDLER, entry.key)).refused).toBe(true);
        }
        expect(crmOfflineOperations.describe(entry)).toEqual({
            ...crmOfflineOperations.describe(pending), state: "rejected", reason, leadId: undefined,
        });
        expect(String(crmOfflineOperations.reason(reason))).toBe(copy);
        if (error && error !== `${GUARD_ERROR}OfflineOperationRefused`) {
            expect(JSON.stringify(entry)).not.toInclude(payload);
        }
        expect(wire.calls).toHaveLength(1);
    });
}

test("Review unseals authored refusals only on the requested page and in the active company set", async () => {
    const { crm } = await startReadyCrm();
    const { offline } = crm;
    const companies = crm.companySelection;
    const newEntry = (seq, op, reason) => {
        const value = crmOfflineOperations.prepare(op);
        return {
            key: String(seq), name: HANDLER, seq, value, reason, state: "rejected",
            time: Date.now(), route: crmOfflineOperations.project(value),
        };
    };
    const ownNote = { ...note(), noteText: "Own <note>\nFollow up" };
    ownNote.params.post_data.body = '<p>Own &lt;note&gt;</p><a href="/odoo/crm/98765">Follow up</a>';
    const lostLead = newEntry(1, ownNote, "lead_unavailable");
    const otherCompanyNote = {
        ...note({ ...user.context, allowed_company_ids: [98765] }),
        noteText: "Call next week",
    };
    const otherCompany = newEntry(2, otherCompanyNote, "lead_unavailable");
    const lostActivity = newEntry(21, feedback(), "activity_unavailable");
    const entries = [lostLead, otherCompany, ...Array.from({ length: 18 }, (_, i) => ({
        ...otherCompany, key: String(i + 3), seq: i + 3,
    })), lostActivity];
    const revision = offline.keyedRevision() + 1;
    const payloadReads = [];
    patchWithCleanup(offline, {
        keyedProjection: async () => ({ reset: true, revision, entries: entries.map(({ value, ...entry }) => entry) }),
        keyedReviewKeys: async (name, after, limit) => entries.filter((entry) => entry.name === name && entry.seq > after)
            .slice(0, limit).map(({ key }) => key),
        keyedEntries: async (_name, { keys }) => {
            payloadReads.push(keys);
            return entries.filter(({ key }) => keys.includes(key));
        },
    });
    patchWithCleanup(crm, {
        readReviewLeads() {
            throw new Error("Refused entries must not look up lead names");
        },
    });
    expect(lostLead.route.companies).toEqual(companies);
    crm.state.revokedLeadIds.add(RECORD_ID);
    offline.keyedRevision.set(revision);
    await crm.refreshEntries(revision);
    expect(payloadReads).toEqual([]);
    await mountWithCleanup(CrmOfflineReview, { props: { close() {} } });
    const input = ".o_crm_offline_review_input";
    await waitFor(`${input}:text('Follow up')`);
    expect(`${input}:text('Own <note>')`).toHaveCount(1);
    expect(input).toHaveCount(2);
    expect(`${input} a, ${input} note, button:text('Open')`).toHaveCount(0);
    expect(payloadReads).toEqual([[lostLead.key]]);
    expect(crm.getReviewEntry(lostLead.key).leadId).toBe(undefined);
    await contains("button:text('Next changes')").click();
    await waitFor(`${input}:text('Called')`);
    expect(input).toHaveCount(1);
    expect(payloadReads).toEqual([[lostLead.key], [lostActivity.key]]);
    expect(crm.getReviewEntry(lostActivity.key).leadId).toBe(undefined);
    await crm.onOwnerEnded(crm.owner, "versionchange");
    await waitFor(".o_crm_offline_review p:text('Sign in again to send your changes')");
    expect(input).toHaveCount(0);
    expect(payloadReads).toEqual([[lostLead.key], [lostActivity.key]]);
});

for (const error of ["builtins.RuntimeError", "odoo.exceptions.ValidationError"]) {
    test(`Unproven ${error} stays pending and resends with the original key`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, journal } = await startReadyCrm();
        const { offline } = crm;
        const waiting = offline.submit(HANDLER, edit());
        const first = await wire.at(0);
        const { op: key } = first.params.offline;
        await settle(offline, () => first.reject(error, "Private lead name"));
        expect(await waiting).toEqual({ queued: true });
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "pending" }]);
        expect(await journal.listTraces(crm.owner)).toMatchObject([
            { key, outcome: "server_error", acknowledged: true },
        ]);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect(wire.calls).toHaveLength(1);

        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const resend = await wire.at(1);
        expect(resend.params.offline).toMatchObject({ op: key, resend: true });
        await settle(offline, () => resend.succeed({ offline_applied: {
            key, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false,
        } }));
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE]);
    });
}

for (const code of ["unsafe", "onchange"]) {
    test(`An unproven ${code} refusal keeps an applied key pending until a receipt is allowed`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, journal, report } = await startReadyCrm();
        const { offline } = crm;
        const sending = offline.submit(HANDLER, { ...edit(), intake: "offline" });
        const first = await wire.at(0);
        const { op: key } = first.params.offline;
        await settle(offline, () => first.respond(new Response("Bad gateway", { status: 502 })));
        expect(await sending).toEqual({ queued: true });

        if (code === "unsafe") {
            report.unsafe_paths = ["crm.lead.web_save"];
        } else {
            report.onchange_fields = ["name"];
        }
        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const blocked = await wire.at(1);
        expect(blocked.params.offline).toMatchObject({ op: key, resend: true });
        await settle(offline, () => blocked.reject(`${GUARD_ERROR}OfflineOperationRefused`, code));
        expect(offline.getKeyedReadiness(HANDLER)).toBe(null);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "pending" }]);
        expect(await offline.discardKeyed(HANDLER, key)).toBe(false);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect(wire.calls).toHaveLength(2);

        report.unsafe_paths = [];
        report.onchange_fields = [];
        await offline.revalidateKeyed(HANDLER);
        const resend = await wire.at(2);
        expect(resend.params.offline).toMatchObject({ op: key, resend: true });
        await settle(offline, () => resend.succeed({ offline_applied: {
            key, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false,
        } }));
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(await journal.listTraces(crm.owner)).toMatchObject([
            { key, outcome: "connection_lost", acknowledged: false },
            { key, outcome: code, acknowledged: true },
            { key, outcome: "retired", acknowledged: true },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE, SAVE]);
    });
}

for (const code of ["unsafe", "onchange"]) {
    test(`A settled ${code} create unblocks the next independent change without an ID`, async () => {
        const archive = `${GUARD}/call_kw/${LEAD}/action_archive`;
        const wire = writesTo(SAVE, archive, BASELINE);
        const { crm, journal, report } = await startReadyCrm();
        const { offline } = crm;
        const create = leadCall("web_save", [[], { name: "New opportunity" }]);
        const sending = offline.submit(HANDLER, { ...create, intake: "offline" });
        const first = await wire.at(0);
        const { op: key, journal: journalId } = first.params.offline;
        const move = leadCall("web_save", [[key], { stage_id: 4 }]);
        expect(await offline.submit(HANDLER, { ...move, dependency: key })).toEqual({ queued: true });
        expect(await offline.submit(HANDLER, leadCall("action_archive", [[NEXT_ID]]))).toEqual({ queued: true });
        const [, dependent, independent] = await offline.keyedEntries(HANDLER);
        expect(wire.calls).toHaveLength(1);
        await settle(offline, () => first.respond(Response.error()));
        expect(await sending).toEqual({ queued: true });

        if (code === "unsafe") {
            report.unsafe_paths = ["crm.lead.web_save"];
        } else {
            report.onchange_fields = ["name"];
        }
        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const retry = await wire.at(1);
        expect(retry.params.args).toEqual(first.params.args);
        expect(retry.params.offline).toMatchObject({ op: key, journal: journalId, seq: 1, resend: true });
        await settle(offline, () => retry.refuse(`${GUARD_ERROR}OfflineOperationRefused`, code, {
            replay: true, context: { crm_offline_settled: true },
        }));
        const tail = await wire.at(2);
        expect(tail.params.args).toEqual([[NEXT_ID]]);
        expect(tail.params.offline).toMatchObject({ op: independent.key, journal: journalId, seq: 3, settled: 1, resend: false });
        await settle(offline, () => tail.succeed(null));
        const [unavailable] = await offline.keyedEntries(HANDLER);
        expect(unavailable).toMatchObject({ key: dependent.key, state: "rejected", reason: "create_withheld" });
        expect(unavailable.value.request.params.args).toEqual(move.params.args);
        expect(await offline.keyedEntries(HANDLER)).toHaveLength(1);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect((await offline.retryKeyed(HANDLER, dependent.key)).refused).toBe(true);
        expect(await journal.listTraces(crm.owner)).toMatchObject([
            { outcome: "connection_lost", acknowledged: false },
            { outcome: "policy_settled", acknowledged: true },
            { outcome: "retired", acknowledged: true },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE, archive]);
    });
}

test("A recorded unsafe head does not hold back a later independent change", async () => {
    const archive = `${GUARD}/call_kw/${LEAD}/action_archive`;
    const wire = writesTo(SAVE, archive, BASELINE);
    const { crm, journal } = await startReadyCrm();
    const { offline } = crm;
    expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({ queued: true });
    const head = await wire.at(0);
    const key = head.params.offline.op;
    const next = leadCall("action_archive", [[NEXT_ID]]);
    expect(await offline.submit(HANDLER, { ...next, intake: "offline" })).toEqual({ queued: true });

    await settle(offline, () => head.refuse(`${GUARD_ERROR}OfflineOperationRefused`, "unsafe"));
    const tail = await wire.at(1);
    expect(tail.params.offline).toMatchObject({ seq: 2, settled: 0, resend: false });
    await settle(offline, () => tail.succeed(null));
    expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "rejected", reason: "unsafe" }]);
    expect(await journal.listTraces(crm.owner)).toMatchObject([
        { outcome: "unsafe", acknowledged: true },
        { outcome: "retired", acknowledged: true },
    ]);
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, archive]);
});

for (const [label, name, reason, copy] of [
    ["Session expired", "odoo.http.session.SessionExpiredException", "session_expired", "Sign in again to send your changes."],
    ["Identity check", "odoo.http.session.CheckIdentityException", "check_identity", "Confirm your identity to send your changes."],
    ["Owner mismatch", `${GUARD_ERROR}OfflineOwnerMismatch`, "owner_mismatch", "Sign in as yourself to send these changes."],
]) {
    test(`${label} pauses work without an unkeyed retry`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const endsPage = reason === "session_expired";
        const { crm, journal, database, scope } = await startReadyCrm({ freshPage: endsPage });
        const { offline, owner } = crm;
        const message = "Sign in again to send your changes";
        const guidance = endsPage ? "Reconnectez-vous pour envoyer vos modifications" : copy;
        if (endsPage) {
            patchTranslations({ crm: { [message]: guidance } });
        }
        await mountWithCleanup(CrmOfflineStatus, { componentEnv: { crmOffline: crm } });
        expect(crm.ownerActive).toBe(true);
        expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({ queued: true });
        const request = await wire.at(0);
        const laterName = "Later edit";
        const later = edit(laterName);
        expect(await offline.submit(HANDLER, { ...later, intake: "offline" })).toEqual({ queued: true });
        const entries = await journal.list(owner);
        if (endsPage) {
            expect(entries).toMatchObject([
                { key: request.params.offline.op, seq: 1, state: "pending" },
                { seq: 2, state: "pending" },
            ]);
        }
        const expected = [
            { key: request.params.offline.op, state: "paused", reason },
            endsPage ? { key: entries[1].key, state: "paused", reason } : { key: entries[1].key, state: "pending" },
        ];
        const signIn = endsPage && scope.navigateAfterOfflineSignOut(message);
        const responseId = reason === "owner_mismatch" ? request.id : null;
        await settle(offline, () => request.reject(name, "Sign in", { responseId }));
        let traces;
        if (endsPage) {
            await waitUntil(() => !crm.ownerActive);
            await signIn;
            const login = new URL(mockLocation.href);
            expect(login.pathname).toBe("/web/login");
            expect([...login.searchParams]).toEqual([["message", message]]);
            const paused = await readRows(database, "queue");
            expect(paused.sort((a, b) => a.seq - b.seq)).toMatchObject(expected);
            traces = await readRows(database, "trace");
            expect(await journal.getActiveOwner()).toBe(null);
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
            const answer = await submitCrmOperation(crm, offline, edit("Another edit"), {
                send: () => rpc(BASELINE),
            });
            expect(answer.refused).toBe(true);
        } else {
            expect(await offline.keyedEntries(HANDLER)).toMatchObject(expected);
            traces = await journal.listTraces(owner);
            expect(offline.getKeyedReadiness(HANDLER)).toBe(null);
        }
        expect(traces).toMatchObject([{ outcome: reason, acknowledged: true }]);
        expect(String(crmOfflineOperations.reason(reason))).toBe(copy);
        const status = '.o_crm_offline_status_text[role="status"][aria-live="polite"]';
        await waitFor(`${status} span:text(${JSON.stringify(guidance)})`);
        expect(status).toHaveText(guidance);
        expect('.o_crm_offline_status button:text("Review")').toHaveCount(0);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
        if (!endsPage) {
            const readiness = await (reason === "check_identity"
                ? crm.resumeAfterIdentityCheck()
                : offline.revalidateKeyed(HANDLER));
            expect(readiness).toMatchObject({ ready: true, owner });
            for (const [index, entry] of entries.entries()) {
                const replay = await wire.at(index + 1);
                const resend = index === 0;
                expect(replay.params.offline).toMatchObject({ op: entry.key, resend });
                expect(replay.params.kwargs.specification).toEqual(resend ? {} : { name: {} });
                const result = resend ? { id: RECORD_ID } : { id: RECORD_ID, name: laterName };
                await settle(offline, () => replay.succeed([result]));
            }
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
            expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE, SAVE]);
        }
    });
}

for (const label of ["Stale key", "Receipt for another key"]) {
    test(`${label} does not return a business result`, async () => {
        const wire = writesTo(SAVE);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        const sending = offline.submit(HANDLER, edit());
        const request = await wire.at(0);
        const key = request.params.offline.op;
        const stale = label === "Stale key";
        if (stale) {
            request.refuse(`${GUARD_ERROR}OfflineOperationRefused`, "stale");
        } else {
            crm.state.crmLost = true;
            request.succeed({ offline_applied: { key: "another-key", res_ids: {}, withheld: false } });
        }
        expect(await sending).toEqual({ queued: true });
        const entries = await offline.keyedEntries(HANDLER);
        if (stale) {
            expect(entries).toEqual([]);
        } else {
            expect(entries).toMatchObject([{ key, state: "pending" }]);
            expect(crm.state.crmLost).toBe(true);
        }
    });
}

test("A save with a missing or non-object specification is refused before intake", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, journal } = await startReadyCrm();
    const { offline, owner } = crm;
    const keys = await journal.getKeys(owner);
    for (const specification of [undefined, null, [], "name"]) {
        const op = edit();
        op.params.kwargs.specification = specification;
        const answer = await submitCrmOperation(crm, offline, op, { send: () => rpc(BASELINE, op.params) });
        expect(answer).toMatchObject({ refused: true });
        expect(answer.error.message).toBe("The server could not process this change.");
    }
    expect(await journal.list(owner)).toEqual([]);
    expect(await journal.getKeys(owner)).toEqual(keys);
    expect(wire.calls).toHaveLength(0);
});

test("A fenced refusal of a legacy malformed save releases the next journal entry", async () => {
    const wire = writesTo(SAVE);
    const { crm, journal } = await startReadyCrm();
    const { offline, owner } = crm;
    offline.setOffline(true);
    const later = edit("Later change");
    await offlineScope.prepareQueueKey(WRAP_KEY, { create: true });
    const malformed = edit();
    malformed.params.kwargs.specification = [];
    const legacy = await journal.intake(owner, {
        value: { ...crmOfflineOperations.prepare(malformed), name: HANDLER, intake: "online" },
    }, { assured: true });
    await journal.startTrace(owner, legacy.key);
    expect(await offline.submit(HANDLER, { ...later, intake: "offline" })).toEqual({ queued: true });
    offline.setOffline(false);
    await offline.revalidateKeyed(HANDLER);
    const first = await wire.at(0);
    expect(first.params.offline).toMatchObject({ op: legacy.key, resend: true });
    expect(first.params.kwargs.specification).toEqual([]);
    first.refuse(`${GUARD_ERROR}OfflineOperationRefused`, "unsupported", { replay: true });
    const next = await wire.at(1);
    expect(next.params.args).toEqual(later.params.args);
    await settle(offline, () => next.succeed([{ id: RECORD_ID, name: "Later change" }]));
    const [rejected] = await offline.keyedEntries(HANDLER);
    expect(rejected).toMatchObject({ key: legacy.key, state: "rejected", reason: "unsupported" });
    expect(crmOfflineOperations.canRetry(rejected)).toBe(false);
    expect((await offline.retryKeyed(HANDLER, legacy.key)).refused).toBe(true);
    expect(wire.calls).toHaveLength(2);
});

const saveReceipt = (key, resIds) => ({ offline_applied: { key, res_ids: resIds, withheld: false } });
for (const [label, reply, makeOperation = edit, url = SAVE] of [
    ["Parsed reply with no result or error", (request) => request.reply({})],
    ["Null JSON-RPC body", (request) => request.respond(new Response("null", { status: 200 }))],
    ["Reply with both a result and an error", (request) => request.reply({
        result: [{ id: RECORD_ID, name: "Renewal" }], error: null,
    })],
    ...[
        ["absent", () => undefined],
        ["non-numeric", String],
        ["foreign", (id) => id + 1],
    ].map(([label, responseId]) => [
        `Save result with reply ID: ${label}`, (request) => request.reply({
            id: responseId(request.id), result: [{ id: RECORD_ID, name: "Renewal" }],
        }),
    ]),
    ["Fenced stale refusal with a foreign reply ID", (request, key) => request.reject(
        `${GUARD_ERROR}OfflineOperationRefused`, "stale", {
            responseId: request.id + 1,
            context: { offline_refusal: { key, code: "stale", replay: false } },
        }
    )],
    ["Receipt for another key", (request) => request.succeed(saveReceipt(
        "89b21906-a49a-4d56-83f7-21c2a3eda448", { [LEAD]: [RECORD_ID] }
    ))],
    ["Receipt for another lead", (request, key) => request.succeed(saveReceipt(key, { [LEAD]: [NEXT_ID] }))],
    ["Receipt with malformed IDs", (request, key) => request.succeed(saveReceipt(key, { [LEAD]: RECORD_ID }))],
    ["Receipt mixed with another result", (request, key) => request.succeed({
        ...saveReceipt(key, { [LEAD]: [RECORD_ID] }), message_id: 11,
    })],
    ["Policy settlement without keyed proof", (request) => request.reject(
        `${GUARD_ERROR}OfflineOperationRefused`, "unsafe", { context: { crm_offline_settled: true } }
    )],
    ["Fenced refusal with the wrong outer code", (request, key) => request.reply({ error: {
        code: 200,
        message: "Odoo Server Error",
        data: { name: `${GUARD_ERROR}OfflineOperationRefused`, arguments: ["stale"],
            context: { offline_refusal: { key, code: "stale", replay: false } } },
    } })],
    ["Save result for another lead", (request) => request.succeed([{ id: NEXT_ID, name: "Another lead" }])],
    ["Save result without requested fields", (request) => request.succeed([{ id: RECORD_ID }])],
    ["Unexpected error", (request) => request.reject("builtins.RuntimeError", "Private lead name")],
    ["Unproven unsupported refusal", (request) => request.reject(`${GUARD_ERROR}OfflineOperationRefused`, "unsupported")],
    ["Unproven business refusal", (request) => request.reject("odoo.exceptions.ValidationError", "Private lead name")],
    ["Business refusal for another key", (request) => request.reject("odoo.exceptions.ValidationError", "Private lead name", {
        context: { offline_refusal: { key: "89b21906-a49a-4d56-83f7-21c2a3eda448", code: "ValidationError", replay: false } },
    })],
    ["Note result without a message ID", (request) => request.succeed({ store_data: {} }), note, NOTE],
    ...[
        ["empty store data", {}],
        ["another message ID", { "mail.message": [{ ...noteRow, id: noteRow.id + 1 }] }],
        ["another lead's message", { "mail.message": [{ ...noteRow, res_id: RECORD_ID + 1 }] }],
    ].map(([label, store_data]) => [
        `Note result with ${label}`, (request) => request.succeed({ ...noteResult, store_data }), note, NOTE,
    ]),
]) {
    test(`${label} leaves work pending for a same-key resend`, async () => {
        const baseline = url === NOTE ? "/mail/message/post" : BASELINE;
        const wire = writesTo(url, baseline);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        forbidLegacyQueue(offline);
        const operation = makeOperation();
        const sending = submitCrmOperation(crm, offline, operation, { send: () => rpc(baseline, operation.params) });
        const request = await wire.at(0);
        const key = request.params.offline.op;
        expect(request.params).toEqual({ ...operation.params, offline: request.params.offline });
        reply(request, key);
        expect(await sending).toMatchObject({ queued: true, entry: { key } });
        await waitUntil(() => offline.isOffline());
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "pending" }]);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect(wire.calls.map(({ url }) => url)).toEqual([url]);

        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const resend = await wire.at(1);
        expect(resend.params.offline).toMatchObject({ op: key, resend: true });
        if (url === SAVE) {
            expect(resend.params.args).toEqual(request.params.args);
            expect(resend.params.kwargs).toEqual({ context: user.context, specification: {} });
        } else {
            expect(resend.params).toEqual({ ...operation.params, offline: resend.params.offline });
        }
        await settle(offline, () => resend.succeed(url === NOTE ? noteResult : [{ id: RECORD_ID }]));
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls.map(({ url }) => url)).toEqual([url, url]);
        expect.verifySteps([]);
    });
}

for (const replay of [false, true]) {
    test(replay ? "Replayed unlink refusal stays safe in Review" : "First unlink refusal preserves the native error", async () => {
        const url = `${GUARD}/call_kw/${LEAD}/web_unlink`;
        const wire = writesTo(url, `/web/dataset/call_kw/${LEAD}/web_unlink`);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: offline }, { crmOffline: crm });
        const sending = orm.call(LEAD, "web_unlink", [[RECORD_ID]]).catch((error) => error);
        const first = await wire.at(0);
        expect(first.params).toMatchObject({ model: LEAD, method: "web_unlink", args: [[RECORD_ID]] });
        const key = first.params.offline.op;
        if (replay) {
            first.respond(Response.error());
            expect(await sending).toBe(true);
            await waitUntil(() => offline.isOffline());
            offline.setOffline(false);
            await offline.revalidateKeyed(HANDLER);
            const resend = await wire.at(1);
            expect(resend.params.offline).toMatchObject({ op: key, resend: true });
            await settle(offline, () => resend.refuse("odoo.exceptions.ValidationError", "", {
                code: "ValidationError", replay: true,
            }));
            const [entry] = await offline.keyedEntries(HANDLER);
            expect(entry).toMatchObject({ key, state: "rejected", reason: "refused", retryable: true });
            expect(crmOfflineOperations.describe(entry).leadId).toBe(undefined);
            expect(String(crmOfflineOperations.reason(entry.reason))).toBe(refused);
        } else {
            const name = "odoo.addons.web.models.models.UnlinkBlockedError";
            const message = "The operation cannot be completed: this record is used by Calendar Event";
            const context = {
                archivable: true, model_name: "Calendar Event", res_model: LEAD,
                res_ids: [RECORD_ID], blocked_ids: [RECORD_ID],
            };
            first.refuse(name, message, { code: "ValidationError", context });
            const error = await sending;
            expect(error).toBeInstanceOf(RPCError);
            expect(error.exceptionName).toBe(name);
            expect(error.code).toBe(0);
            expect(error.message).toBe("Odoo Server Error");
            expect(error.data).toMatchObject({
                name, message, arguments: [message], context: {
                    ...context, crm_offline_rejection: "business",
                    offline_refusal: { key, code: "ValidationError", replay: false },
                },
            });
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        }
        expect(wire.calls.map(({ url }) => url)).toEqual(replay ? [url, url] : [url]);
    });
}

for (const [method, result] of [
    ["web_save", undefined], ["web_save_multi", undefined], ["web_unlink", true],
    ["action_archive", false], ["action_unarchive", false],
]) {
    test(`Queued ${method} consumes the accepted entry`, async () => {
        const accepted = Promise.withResolvers();
        const received = Promise.withResolvers();
        const model = { offlinePlugin: {
            submit(name, op) {
                expect(name).toBe(HANDLER);
                received.resolve(op);
                return accepted.promise.then((entry) => {
                    op.onQueued(entry);
                    return { queued: true };
                });
            },
        } };
        const crm = { isDegraded: () => true, getWriteDecision: () => ({ status: "protected_write" }) };
        const baselineCalls = [];
        const orm = makeCrmKeyedOrm({ rpc: (...args) => baselineCalls.push(args) }, model, { crmOffline: crm });
        const values = method === "web_save_multi" ? [{ stage_id: 4 }] : { stage_id: 4 };
        const op = leadCall(method, method.startsWith("web_save") ? [[RECORD_ID], values] : [[RECORD_ID]]);
        const sending = orm.rpc(`/web/dataset/call_kw/${LEAD}/${method}`, op.params).catch((error) => {
            expect(model._crmQueuedSave).toBe(error.entry);
            return error;
        });
        const submitted = await received.promise;
        expect(submitted.intake).toBe("offline");
        expect(model._crmQueuedSave).toBe(undefined);
        const entry = { key: "accepted", value: crmOfflineOperations.prepare(submitted) };
        accepted.resolve(entry);
        const answer = await sending;
        if (method.startsWith("web_save")) {
            expect(answer).toBeInstanceOf(CrmQueuedError);
            expect(answer).toBeInstanceOf(ConnectionLostError);
            expect(answer.entry).toBe(entry);
        } else {
            expect(answer).toBe(result);
            expect(model._crmQueuedSave).toBe(undefined);
        }
        expect(baselineCalls).toEqual([]);
    });
}

for (const mismatch of [null, "values", "context", "epoch", "owner", "companies", "state", "record"]) {
    test(`A record save uses its acceptance once (${mismatch ?? "matching intent"})`, async () => {
        let companies = [1, 2];
        patchWithCleanup(user, {
            get context() {
                return { ...super.context, allowed_company_ids: companies };
            },
        });
        const owner = { db: "crm-test", uid: 9, epoch: "epoch-1" };
        const crm = {
            owner,
            ownerActive: true,
            isDegraded: () => true,
            getWriteDecision: () => ({ status: "protected_write" }),
        };
        let entry;
        const model = {
            hooks: { onWillSaveRecord() {} },
            offlinePlugin: {
                async submit(name, op) {
                    entry = { ...owner, key: "accepted", state: "pending", value: structuredClone(crmOfflineOperations.prepare(op)) };
                    const params = entry.value.request.params;
                    if (mismatch === "values") {
                        params.args[1].name = "A different edit";
                    } else if (mismatch === "context") {
                        params.kwargs.context.pending_attachment_ids = [14];
                    } else if (mismatch === "state") {
                        entry.state = "rejected";
                    }
                    op.onQueued(entry);
                    return { queued: true };
                },
            },
        };
        const orm = makeCrmKeyedOrm(new ORM(), model, { crmOffline: crm, recordSaves: true });
        const record = { resModel: LEAD, resId: RECORD_ID, isNew: false };
        const values = { name: "Renewal" };
        model.hooks.onWillSaveRecord(record, values);
        const answer = await orm.webSave(LEAD, [RECORD_ID], values, {
            context: { pending_attachment_ids: [13] }, specification: { name: {} },
        }).catch((error) => error);
        expect(answer).toBeInstanceOf(CrmQueuedError);
        if (mismatch === "epoch") {
            crm.owner = { ...owner, epoch: "epoch-2" };
        } else if (mismatch === "owner") {
            crm.ownerActive = false;
        } else if (mismatch === "companies") {
            companies = [2, 1];
        }
        const consumer = mismatch === "record" ? { ...record } : record;
        expect(orm.consumeQueuedCrmSave(consumer)).toBe(mismatch ? undefined : entry);
        expect(orm.consumeQueuedCrmSave(consumer)).toBe(undefined);
    });
}

test("A queued reply without acceptance cannot commit an edit", async () => {
    await startReadyCrm({ phone: false });
    const model = { offlinePlugin: { submit: async () => ({ queued: true }) } };
    const crm = { isDegraded: () => true, getWriteDecision: () => ({ status: "protected_write" }) };
    const orm = makeCrmKeyedOrm({}, model, { crmOffline: crm });
    const failure = await orm.rpc(BASELINE, edit().params).catch((error) => error);
    expect(failure).toBeInstanceOf(OfflineUnavailableError);
    expect(failure).not.toBeInstanceOf(ConnectionLostError);
    expect(model._crmQueuedSave).toBe(undefined);
});

for (const [label, phone, ready, loseReply, list = false] of [
    ["Healthy desktop", false, true, false],
    ["Unready phone", true, false, false],
    ["Phone list", true, true, false, true],
    ["Unconfirmed desktop write", false, true, true],
]) {
    test(`${label} sends only the baseline request`, async () => {
        const wire = writesTo(BASELINE, SAVE);
        const seen = [];
        const listen = ({ detail }) => seen.push(detail.url);
        rpcBus.addEventListener("RPC:REQUEST", listen);
        after(() => rpcBus.removeEventListener("RPC:REQUEST", listen));
        const { crm, journal } = await startReadyCrm({ phone, ready });
        const { offline } = crm;
        if (!phone) {
            expect(seen).not.toInclude(`${GUARD}/ready`);
        }
        seen.length = 0;
        forbidLegacyQueue(offline);
        const model = { offlinePlugin: offline };
        const orm = makeCrmKeyedOrm(getService(ORM), model, { crmOffline: crm, list });
        const kwargs = { context: { ...user.context, default_team_id: 4 }, specification: { name: {} } };
        const args = [[RECORD_ID], { name: "Renewal" }];
        const pending = orm.webSave(LEAD, ...args, kwargs).catch((error) => error);
        const request = await wire.at(0);
        expect(request.url).toBe(BASELINE);
        expect(request.params).toEqual({ model: LEAD, method: "web_save", args, kwargs });
        await animationFrame();
        expect(seen).toEqual([BASELINE]);
        if (loseReply) {
            request.respond(new Response("Bad gateway", { status: 502 }));
            const error = await pending;
            expect(error).toBeInstanceOf(OfflineUnavailableError);
            expect(error).not.toBeInstanceOf(ConnectionLostError);
            expect(error.cause).toBe(undefined);
            expect(error.message).toBe("The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.");
        } else {
            request.succeed([{ id: RECORD_ID, name: "Renewal" }]);
            expect(await pending).toEqual([{ id: RECORD_ID, name: "Renewal" }]);
        }
        await animationFrame();
        expect(seen).toEqual([BASELINE]);
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(await journal.listTraces(crm.owner)).toEqual([]);
        expect(model._crmQueuedSave).toBe(undefined);
        expect.verifySteps([]);
    });
}

test("A CRM write checks unsafe paths once at intake and falls back only while healthy", async () => {
    const { crm, journal, report } = await startReadyCrm();
    const { offline, owner } = crm;
    const { params } = edit("Harbor West");
    const result = [{ id: RECORD_ID, name: "Harbor West" }];
    const requests = [];
    onRpc([SAVE, BASELINE], async (request) => {
        const route = new URL(request.url).pathname;
        requests.push(route);
        expect.step(route);
        expect((await request.json()).params).toEqual(params);
        return result;
    });
    forbidLegacyQueue(offline);
    expect(await journal.getActiveOwner()).toEqual(owner);
    const assurance = offline.getKeyedReadiness(HANDLER);
    expect(assurance).toMatchObject({ owner, ready: true });
    const unsafePaths = () => {
        expect.step("unsafe paths");
        return ["crm.lead.web_save"];
    };
    patchWithCleanup(assurance, { get unsafe_paths() { return unsafePaths(); } });
    patchWithCleanup(crm.state.intakeReadiness, { get unsafe_paths() { return unsafePaths(); } });
    const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: offline }, { crmOffline: crm });
    const save = () => orm.webSave(LEAD, ...params.args, params.kwargs);

    expect(await save()).toEqual(result);
    expect.verifySteps(["unsafe paths", BASELINE]);

    crm.state.crmLost = true;
    await expect(save()).rejects.toThrow("This change has to be made while connected.");
    expect.verifySteps(["unsafe paths"]);

    crm.state.crmLost = false;
    report.ready = false;
    expect(await offline.revalidateKeyed(HANDLER)).toBe(null);
    crm.state.crmLost = true;
    await expect(save()).rejects.toThrow("The server can't receive offline changes yet.");
    expect.verifySteps([]);

    crm.state.crmLost = false;
    expect(await save()).toEqual(result);
    expect.verifySteps([BASELINE]);
    expect(requests).toEqual([BASELINE, BASELINE]);
    expect(await journal.list(owner)).toEqual([]);
    expect(await journal.listTraces(owner)).toEqual([]);
});

test("Conflicting protected Lost intake uses the CRM waiting-change reason", async () => {
    const wire = writesTo(LOST, WON);
    const { crm, journal } = await startReadyCrm();
    crm.offline.setOffline(true);
    const lost = {
        intake: "offline",
        kind: "lost",
        params: { lead_ids: [RECORD_ID], lost_reason_id: false, lost_feedback: "Closing note", context: user.context },
    };
    expect(await crm.offline.submit(HANDLER, lost)).toEqual({ queued: true });
    const won = leadCall("action_set_won_rainbowman", [[RECORD_ID]], undefined, "call_button");
    const answer = await crm.offline.submit(HANDLER, won);
    expect(answer.refused).toBe(true);
    expect(answer.error.message).toBe("A change to this lead is waiting to be sent");
    expect(await journal.list(crm.owner)).toMatchObject([{ seq: 1, value: { kind: "lost" } }]);
    expect(wire.calls).toEqual([]);
});

test("Overlapping Try again calls enqueue one new guarded intent", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, journal } = await startReadyCrm();
    const { offline, owner } = crm;
    expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({ queued: true });
    const request = await wire.at(0);
    await settle(offline, () => request.refuse("odoo.exceptions.ValidationError", "Cannot save", {
        code: "ValidationError",
    }));
    const [original] = await journal.list(owner);
    expect(original).toMatchObject({
        key: request.params.offline.op, state: "rejected", reason: "refused", retryable: true,
    });
    offline.setOffline(true);
    expect(await offline.submit(HANDLER, edit("Later change"))).toEqual({ queued: true });
    const answers = await Promise.all([
        offline.retryKeyed(HANDLER, original.key), offline.retryKeyed(HANDLER, original.key),
    ]);
    expect(answers.filter(({ queued }) => queued)).toHaveLength(1);
    const [refused] = answers.filter((answer) => answer.refused);
    expect(refused.error.message).toBe("This change still could not be sent.");
    const [later, retry] = await journal.list(owner);
    expect([later.seq, retry.seq]).toEqual([2, 3]);
    expect(retry.key).not.toBe(original.key);
    expect(retry.value.request).toEqual(original.value.request);
    expect((await journal.journalState(owner)).settled).toBe(1);
    await waitUntil(() => crm.getEntries().some(({ key }) => key === retry.key));
    const { entries } = await crm.getReviewPage();
    expect(entries.map(({ key }) => key)).toEqual([later.key, retry.key]);
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
});

test("A degraded list refuses writes before making a request", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm } = await startReadyCrm();
    crm.state.crmLost = true;
    const model = { offlinePlugin: crm.offline };
    const orm = makeCrmKeyedOrm(getService(ORM), model, { crmOffline: crm, list: true });
    await expect(orm.webSave(LEAD, [RECORD_ID], { name: "Renewal" }, { specification: { name: {} } })).rejects.toThrow(
        "Change this from the lead while you're offline."
    );
    await animationFrame();
    expect(wire.calls).toEqual([]);
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
});

const partner = { id: 64, display_name: "Buyer", email: "buyer@example.invalid", phone: "5550120" };
const contact = {
    id: RECORD_ID,
    name: "Harbor",
    email_from: "lead@example.invalid",
    phone: "5550101",
    partner_email_update: true,
    partner_phone_update: true,
    partner_id: { id: partner.id, display_name: partner.display_name },
};

async function mountContactForm({ phone = true, readPartner } = {}) {
    onRpc(LEAD, "web_read", () => [structuredClone(contact)]);
    onRpc("res.partner", "read", ({ args, kwargs }) => {
        if (args[0].includes(partner.id)) {
            return readPartner
                ? readPartner(args, kwargs)
                : [{ id: partner.id, ...Object.fromEntries(args[1].map((field) => [field, partner[field]])) }];
        }
    });
    let view;
    const { crm } = await startReadyCrm({
        phone,
        async mount() {
            view = await mountView({
                type: "form",
                resModel: LEAD,
                resId: RECORD_ID,
                arch: `<form js_class="crm_form">
                    <field name="name"/>
                    <field name="email_from"/>
                    <field name="phone"/>
                    <field name="partner_id"/>
                    <field name="partner_email_update" invisible="1"/>
                    <field name="partner_phone_update" invisible="1"/>
                </form>`,
            });
        },
    });
    const form = findComponent(view, (component) => component.model?.root?.resModel === LEAD);
    const { model } = form;
    await waitUntil(() => model.crmRecordFacts().canWrite, {
        message: "The mounted contact form did not receive authorized lead data",
    });
    if (phone && !readPartner) {
        await waitUntil(() => model.getCrmPartnerSnapshot(model.root)?.values);
    }
    return { crm, record: model.root, model };
}

for (const missing of [false, true]) {
    test(`Reconnect refreshes a mounted form only from a current network read (${missing ? "missing" : "authorized"})`, async () => {
        const nameInput = '.o_field_widget[name="name"] input';
        onRpc(LEAD, "web_read", () => [{ id: RECORD_ID, name: "Harbor", display_name: "Harbor" }]);
        let view;
        let displayName;
        const { crm, report } = await startReadyCrm({
            phone: false,
            async mount() {
                view = await mountView({
                    type: "form", resModel: LEAD, resId: RECORD_ID,
                    arch: '<form js_class="crm_form"><field name="name"/></form>',
                    config: { cache: false, setDisplayName: (value) => { displayName = value; } },
                });
            },
        });
        const { model } = findComponent(view, (component) => component.model?.root?.resModel === LEAD);
        const { root, crmFormLoad: previous } = model;
        expect(nameInput).toHaveValue("Harbor");
        const read = Promise.withResolvers();
        after(() => read.resolve([]));
        let reads = 0;
        onRpc(LEAD, "web_read", () => {
            reads++;
            return read.promise;
        });
        crm.state.crmLost = true;
        report.access_signature = "new-access";
        expect(await crm.offline.revalidateKeyed(HANDLER)).toMatchObject({ ready: true });
        await waitUntil(() => reads > 0);
        expect(crm.isLoadCurrent(previous.token)).toBe(false);
        previous.onSource({ source: "disk", savedAt: Date.now() });
        expect(previous.source.source).toBe("network");
        await waitFor(".o_crm_offline_helper");
        expect(nameInput).toHaveCount(0);
        expect(displayName).toBe("");
        model.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
        read.resolve(missing ? [] : [{ id: RECORD_ID, name: "Harbor West", display_name: "Harbor West" }]);
        await model.mutex.getUnlockedDef();
        expect(reads).toBe(1);
        if (missing) {
            await waitFor('.o_crm_offline_helper p:text("This lead is no longer available to you.")');
            expect(nameInput).toHaveCount(0);
            expect(displayName).toBe("");
        } else {
            await waitUntil(() => document.querySelector(nameInput)?.value === "Harbor West");
            expect(model.root).toBe(root);
            expect(displayName).toBe("Harbor West");
            expect(crm.isLoadCurrent(model.crmFormLoad.token)).toBe(true);
        }
    });
}

for (const receipt of [true, false]) {
    test(`The native sender updates a mounted form after ${receipt ? "a receipt" : "a MissingError resend"}`, async () => {
        const wire = writesTo(SAVE);
        let name = "Harbor";
        let displayName;
        onRpc(LEAD, "search", () => [RECORD_ID]);
        onRpc(LEAD, "web_read", () => [{ id: RECORD_ID, name, display_name: name, phone: "5550101" }]);
        const { crm } = await startReadyCrm({
            mount: () => mountView({
                type: "form", resModel: LEAD, resId: RECORD_ID,
                arch: '<form js_class="crm_form"><field name="name"/><field name="phone"/></form>',
                config: { cache: false, setDisplayName: (value) => { displayName = value; } },
            }),
        });
        const { offline } = crm;
        const phone = '.o_field_widget[name="phone"] input';
        expect(displayName).toBe("Harbor");
        expect(phone).toHaveValue("5550101");
        const sending = offline.submit(HANDLER, edit("Harbor West"));
        const first = await wire.at(0);
        const { op: key } = first.params.offline;
        if (receipt) {
            name = "Harbor West";
            first.succeed(saveReceipt(key, { [LEAD]: [RECORD_ID] }));
            expect(await sending).toMatchObject({ queued: true });
            const nameInput = '.o_field_widget[name="name"] input';
            await waitUntil(() => displayName === name && document.querySelector(nameInput)?.value === name);
            expect(nameInput).toHaveValue(name);
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        } else {
            first.respond(Response.error());
            expect(await sending).toMatchObject({ queued: true });
            offline.setOffline(false);
            await offline.revalidateKeyed(HANDLER);
            const resend = await wire.at(1);
            expect(resend.params.offline).toMatchObject({ op: key, resend: true });
            resend.refuse("odoo.exceptions.MissingError", "", { code: "MissingError", args: [] });
            const helper = ".o_crm_offline_helper";
            await waitFor(`${helper} p:text('This lead is no longer available to you.')`);
            expect(`${helper} button`).toHaveText("Back");
            expect(displayName).toBe("");
            expect(phone).toHaveCount(0);
            expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "rejected", reason: "lead_unavailable" }]);
        }
    });
}

for (const mode of ["protected", "partner unreadable", "degrades while waiting", "unprotected desktop"]) {
    test(`Form save with an unresolved partner snapshot: ${mode}`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const read = Promise.withResolvers();
        const requested = Promise.withResolvers();
        const phone = mode !== "unprotected desktop";
        const { crm, record } = await mountContactForm({
            phone,
            readPartner(args, kwargs) {
                expect.step("partner read");
                requested.resolve({ args, kwargs });
                return read.promise;
            },
        });
        after(() => read.resolve([]));
        if (phone) {
            const { args, kwargs } = await requested.promise;
            expect(args).toEqual([[partner.id], ["email", "phone"]]);
            expect(kwargs.context.allowed_company_ids).toEqual(user.context.allowed_company_ids);
        }
        patchWithCleanup(record.model.hooks, {
            onWillSaveRecord(...args) {
                expect.step("save started");
                return super.onWillSaveRecord(...args);
            },
        });
        patchWithCleanup(crm.offline, {
            submit(...args) {
                expect.step("journal intake");
                return super.submit(...args);
            },
        });
        await record.update({ name: "Renewal" });
        const saving = record.save();
        if (phone) {
            await animationFrame();
            expect.verifySteps(["partner read", "save started"]);
            expect(wire.calls).toEqual([]);
            expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        }
        if (mode === "degrades while waiting") {
            crm.offline.setOffline(true);
            expect(await saving).toBe(true);
            expect.verifySteps(["journal intake"]);
            const [entry] = await crm.offline.keyedEntries(HANDLER);
            expect(entry.value).toMatchObject({ intake: "offline", expect: {
                partner_id: partner.id, email_from: contact.email_from, phone: contact.phone,
            } });
            expect(Object.keys(entry.value.expect)).toHaveLength(3);
            expect(wire.calls).toEqual([]);
            return;
        }
        if (phone) {
            read.resolve(mode === "protected" ? [{ id: partner.id, email: false, phone: "" }] : []);
        }
        const request = await wire.at(0);
        expect(request.url).toBe(phone ? SAVE : BASELINE);
        expect(request.params.args).toEqual([[RECORD_ID], {
            name: "Renewal", email_from: contact.email_from, phone: contact.phone,
        }]);
        if (phone) {
            expect(request.params.offline.expect).toEqual({
                partner_id: partner.id,
                email_from: contact.email_from,
                phone: contact.phone,
                ...(mode === "protected" && { partner_email: "", partner_phone: "" }),
            });
        } else {
            expect(request.params.offline).toBe(undefined);
        }
        request.succeed([{ ...contact, name: "Renewal" }]);
        expect(await saving).toBe(true);
        expect.verifySteps(phone ? ["journal intake"] : ["save started"]);
        expect(wire.calls).toHaveLength(1);
    });
}

class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
}

class StageLead extends models.Model {
    _name = LEAD;
    stage_id = fields.Many2one({ relation: "crm.stage" });
    probability = fields.Float();
    automated_probability = fields.Float({ readonly: true });
}

const computedStage = { stage_id: 2, probability: 50, automated_probability: 50 };
for (const [label, phone, extraEdit, route, values, onchangeFields] of [
    ["ready phone", true, {}, SAVE, computedStage],
    ["ready phone with another supported edit", true, { name: "Rep title" }, SAVE, { ...computedStage, name: "Rep title" }],
    ["ready phone with an explicit probability edit", true, { probability: 42 }, BASELINE, { ...computedStage, probability: 42 }],
    ["healthy phone with a registered stage onchange", true, {}, BASELINE, computedStage, ["stage_id"]],
    ["healthy desktop", false, {}, BASELINE, computedStage],
    ["a phone whose journal is full", true, {}, null],
]) {
    test(`Stage save preserves edit provenance on ${label}`, async () => {
        defineModels([Stage, StageLead]);
        const wire = writesTo(SAVE, BASELINE);
        onRpc(LEAD, "web_read", () => [{
            id: RECORD_ID,
            name: "Harbor",
            stage_id: { id: 1, display_name: "New" },
            probability: 10,
            automated_probability: 10,
        }]);
        onRpc(LEAD, "onchange", ({ args }) => ({
            value: { probability: args[1].probability === 42 ? 42 : 50, automated_probability: 50 },
        }));
        let view;
        const { crm, journal } = await startReadyCrm({
            phone,
            onchangeFields,
            async mount() {
                view = await mountView({
                    type: "form",
                    resModel: LEAD,
                    resId: RECORD_ID,
                    arch: `<form js_class="crm_form">
                        <field name="name"/>
                        <field name="stage_id" on_change="1"/>
                        <field name="probability"/>
                        <field name="automated_probability" invisible="1" force_save="1"/>
                    </form>`,
                });
            },
        });
        const { model } = findComponent(view, (component) => component.model?.root?.resModel === LEAD);
        await waitUntil(() => model.crmRecordFacts().canWrite, {
            message: "The mounted stage form did not receive authorized lead data",
        });
        const { root: record } = model;
        if (Object.keys(extraEdit).length) {
            await record.update({ ...extraEdit });
        }
        await record.update({ stage_id: { id: 2, display_name: "Qualified" } });
        expect(record.data.automated_probability).toBe(50);
        if (route === null) {
            patchWithCleanup(journal, {
                async intake() {
                    throw new DOMException("Test quota exhausted", "QuotaExceededError");
                },
            });
            expect(await record.save()).toBe(false);
            await animationFrame();
            expect(".o_notification_content").toHaveText(
                "This change could not be saved on this device. It was not sent."
            );
            expect(await record.isDirty()).toBe(true);
            expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
            expect(wire.calls).toEqual([]);
            return;
        }
        const saving = record.save({ onError: () => false });
        const request = await wire.at(0);
        expect(request.url).toBe(route);
        expect(request.params.args).toEqual([[RECORD_ID], values]);
        const entries = await crm.offline.keyedEntries(HANDLER);
        expect(entries).toHaveLength(route === SAVE ? 1 : 0);
        if (route === SAVE) {
            expect(entries[0].value.request.params.args).toEqual([[RECORD_ID], values]);
            expect(entries[0].value.stageComputes).toEqual(["automated_probability", "probability"]);
            request.refuse("odoo.exceptions.ValidationError", "Cannot save", { code: "ValidationError" });
        } else {
            request.reject("odoo.exceptions.ValidationError", "Cannot save");
        }
        expect(await saving).toBe(false);
        expect(wire.calls).toHaveLength(1);
    });
}

for (const [label, phone, changed, route, values] of [
    ["ready phone", true, {}, SAVE, { name: "New harbor" }],
    ["phone with an explicit probability edit", true, { probability: 42 }, BASELINE, { name: "New harbor", probability: 42, automated_probability: 50 }],
    ["healthy desktop", false, {}, BASELINE, { name: "New harbor", probability: 50, automated_probability: 50 }],
]) {
    test(`Full form creation distinguishes edits from defaults on a ${label}`, async () => {
        defineModels([Stage, StageLead]);
        const wire = writesTo(SAVE, BASELINE);
        onRpc(LEAD, "onchange", () => ({ value: { probability: 50, automated_probability: 50 } }));
        let view;
        const { crm } = await startReadyCrm({
            phone,
            async mount() {
                view = await mountView({
                    type: "form",
                    resModel: LEAD,
                    context: { default_type: "opportunity" },
                    arch: `<form js_class="crm_form">
                        <field name="name"/>
                        <field name="probability"/>
                        <field name="automated_probability" invisible="1" force_save="1"/>
                    </form>`,
                });
            },
        });
        const { model } = findComponent(view, (component) => component.model?.root?.resModel === LEAD);
        const { root: record } = model;
        expect(record.data.automated_probability).toBe(50);
        await record.update({ name: "New harbor", ...changed });
        const saving = record.save({ onError: () => false });
        const request = await wire.at(0);
        expect(request.url).toBe(route);
        expect(request.params.args).toEqual([[], values]);
        expect(request.params.kwargs.context.default_type).toBe("opportunity");
        expect(await crm.offline.keyedEntries(HANDLER)).toHaveLength(route === SAVE ? 1 : 0);
        if (route === SAVE) {
            request.refuse("odoo.exceptions.ValidationError", "Cannot save", { code: "ValidationError" });
        } else {
            request.reject("odoo.exceptions.ValidationError", "Cannot save");
        }
        expect(await saving).toBe(false);
        expect(wire.calls).toHaveLength(1);
    });
}

for (const ownerActive of [false, true]) {
    test(`Healthy urgent form save respects ${ownerActive ? "active" : "ended"} ownership`, async () => {
        const { crm, record } = await mountContactForm();
        const beacons = [];
        patchWithCleanup(navigator, {
            sendBeacon(url) {
                beacons.push(url);
                return true;
            },
        });
        await record.update({ name: "Urgent form draft" });
        crm.state.ownerActive = ownerActive;
        expect(crm.isDegraded()).toBe(false);
        expect(await record.urgentSave()).toBe(ownerActive);
        expect(await record.isDirty()).toBe(!ownerActive);
        expect(beacons).toEqual(ownerActive ? [BASELINE] : []);
    });
}

for (const edited of ["email_from", "phone"]) {
    test(`Form save keeps an edited ${edited} separate from the synced value`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, record } = await mountContactForm();
        const value = edited === "email_from" ? "new@example.invalid" : "5550138";
        await record.update({ [edited]: value });
        expect(await record.isDirty()).toBe(true);
        const pending = record.save({ onError: () => false });
        const request = await wire.at(0);
        const synced = edited === "email_from" ? "phone" : "email_from";
        const partnerField = synced === "phone" ? "phone" : "email";
        expect(request.url).toBe(SAVE);
        expect(request.params.args).toEqual([[RECORD_ID], { [edited]: value, [synced]: contact[synced] }]);
        expect(request.params.offline.expect).toEqual({
            partner_id: contact.partner_id.id,
            [synced]: contact[synced],
            [`partner_${partnerField}`]: partner[partnerField],
        });
        request.refuse("odoo.exceptions.ValidationError", "Cannot save", { code: "ValidationError" });
        expect(await pending).toBe(false);
        expect(await record.isDirty()).toBe(true);
        expect(await record.getChanges()).toEqual({ [edited]: value });
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

for (const [label, dirty, degraded, busy, blocked] of [
    ["degraded", true, true, null, true],
    ["current owner busy", true, false, "current", true],
    ["other owner busy", true, false, "other", false],
    ["healthy", true, false, null, false],
    ["clean phone form with partner sync", false, false, null, false],
]) {
    test(`CRM form beforeunload: ${label}`, async () => {
        const beacons = [];
        mockSendBeacon((url, body) => {
            beacons.push({ url, body });
            return true;
        });
        const wire = writesTo(SAVE, BASELINE);
        const { crm, record } = await mountContactForm();
        forbidLegacyQueue(crm.offline);
        const { db, uid } = crm.owner;
        const busyKey = `crm_offline_busy:${db}:${busy === "other" ? uid + 1 : uid}`;
        expect(browser.localStorage.getItem(`crm_offline_busy:${db}:${uid}`)).toBe(null);
        if (busy) {
            browser.localStorage.setItem(busyKey, "1");
            after(() => browser.localStorage.removeItem(busyKey));
        }
        if (dirty) {
            await record.update({ name: "Draft name" });
        }
        expect(record.isNew).toBe(false);
        expect(record.dirty).toBe(dirty);
        expect(record.data).toMatchObject({ partner_email_update: true, partner_phone_update: true });
        crm.state.crmLost = degraded;
        expect(crm.offline.isOffline()).toBe(false);

        const [event] = await unload();
        await animationFrame();
        expect(event.defaultPrevented).toBe(blocked);
        expect(record.dirty).toBe(blocked);
        expect(await record.getChanges()).toEqual(blocked ? { name: "Draft name" } : {});
        expect(beacons).toHaveLength(dirty && !blocked ? 1 : 0);
        if (beacons.length) {
            const [{ url, body }] = beacons;
            expect(url).toBe(BASELINE);
            expect(JSON.parse(await body.text())).toEqual({
                jsonrpc: "2.0", method: "call", params: {
                    model: LEAD, method: "web_save",
                    args: [[RECORD_ID], { name: "Draft name", email_from: contact.email_from, phone: contact.phone }],
                    kwargs: { context: record.context, specification: {} },
                },
            });
        }
        expect(wire.calls).toEqual([]);
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect.verifySteps([]);
    });
}

for (const edited of [false, true]) {
    test(`Urgent navigation with a ${edited ? "dirty" : "clean"} contact form does not send a beacon`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, record } = await mountContactForm();
        const { db, uid } = crm.owner;
        const key = `crm_offline_busy:${db}:${uid}`;
        browser.localStorage.setItem(key, "1");
        after(() => browser.localStorage.removeItem(key));
        patchWithCleanup(window.navigator, {
            sendBeacon() {
                expect.step("beacon");
                return true;
            },
        });
        if (edited) {
            await record.update({ name: "Renewal" });
        }
        expect(await record.urgentSave()).toBe(!edited);
        expect(await record.getChanges()).toEqual(edited ? { name: "Renewal" } : {});
        expect(wire.calls).toEqual([]);
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect.verifySteps([]);
    });
}

test("Form save commits locally only after the journal accepts it", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, record } = await mountContactForm();
    forbidLegacyQueue(crm.offline);
    await record.update({ name: "Renewal" });
    const saving = record.save();
    const request = await wire.at(0);
    expect(record.dirty).toBe(true);
    expect(await crm.offline.keyedEntries(HANDLER)).toMatchObject([
        { key: request.params.offline.op, state: "pending" },
    ]);
    request.respond(new Response("Bad gateway", { status: 502 }));
    expect(await saving).toBe(true);
    expect(record.dirty).toBe(false);
    expect(record.data.name).toBe("Renewal");
    await animationFrame();
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
    expect.verifySteps([]);
});

test("Form save keeps its draft when acceptance describes a different edit", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, record } = await mountContactForm();
    patchWithCleanup(crm.offline, {
        submit(name, op) {
            return super.submit(name, {
                ...op,
                onQueued(entry) {
                    const other = structuredClone(entry);
                    other.value.request.params.args[1].name = "Not this draft";
                    op.onQueued(other);
                },
            });
        },
    });
    await record.update({ name: "Keep this draft" });
    const saving = record.save();
    (await wire.at(0)).respond(new Response("Bad gateway", { status: 502 }));
    expect(await saving).toBe(false);
    expect(record.dirty).toBe(true);
    expect(record.data.name).toBe("Keep this draft");
    expect(record._values.name).toBe(contact.name);
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
});

async function callStockLeadModel(method, args, kwargs) {
    const { fetch } = globals;
    const response = await fetch(`/web/dataset/call_kw/${LEAD}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "call", params: { model: LEAD, method, args, kwargs },
        }),
    });
    const { result, error } = await response.json();
    if (!response.ok || error || !result) {
        throw new Error(error?.data?.message ?? `CRM ${method} failed (${response.status})`);
    }
    return result;
}

test("A phone full-form create with a lost reply returns to its pending pipeline card", async () => {
    await resize({ width: 375, height: 667 });
    serverState.lang = "en_US";
    serverState.timezone = "UTC";
    const setOffline = mockOffline();
    const actionContext = { default_type: "opportunity" };
    const { value: { stage_id: stage } } = await callStockLeadModel("onchange", [[], {}, [], {
        type: {}, user_id: {}, team_id: {}, stage_id: { fields: { display_name: {} } },
    }], { context: actionContext });
    class PipelineStage extends models.Model {
        _name = "crm.stage";
        name = fields.Char();
        sequence = fields.Integer();
        fold = fields.Boolean();
        _records = [{ id: stage.id, name: stage.display_name, sequence: 1 }];
    }
    class PipelineLead extends models.ServerModel {
        _name = LEAD;
        stage_id = fields.Many2one({ relation: "crm.stage" });
        _records = [{ id: RECORD_ID, name: "Harbor", type: "opportunity", stage_id: stage.id }];
        _views = {
            kanban: `<kanban js_class="crm_kanban" default_group_by="stage_id" quick_create="0">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            search: "<search/>",
        };
    }
    defineModels([PipelineStage, PipelineLead]);
    const actionId = 19;
    defineActions([{
        id: actionId, xml_id: "crm.crm_lead_action_pipeline", path: "crm", name: "Pipeline",
        res_model: LEAD, views: [[false, "kanban"], [false, "form"]], cache: true,
        context: actionContext,
    }]);
    const stock = await callStockLeadModel("get_views", [], {
        views: [[false, "form"]], options: { mobile: true },
        context: { form_view_ref: "crm.crm_lead_view_form" },
    });
    onRpc(LEAD, "get_views", ({ kwargs }) => {
        if (kwargs.views.some(([, viewType]) => viewType === "form")) {
            const otherViews = kwargs.views.filter(([, type]) => type !== "form");
            const { models, views } = MockServer.env[LEAD].get_views(otherViews, kwargs.options);
            return {
                models: { ...models, ...stock.models, [LEAD]: {
                    fields: { ...models[LEAD]?.fields, ...stock.models[LEAD].fields },
                } },
                views: { ...views, ...stock.views },
            };
        }
    });
    onRpc("crm.lost.reason", "search_read", () => []);
    const defaults = [];
    onRpc(LEAD, "onchange", ({ args, kwargs }) => {
        if (!args[2].length) {
            defaults.push({ args, context: kwargs.context });
        }
        return callStockLeadModel("onchange", args, kwargs);
    });
    const reads = [];
    const writes = [];
    const inspectLeadRpc = ({ detail: { url, data } }) => {
        if (data.params?.model !== LEAD) {
            return;
        }
        if (data.params.method === "web_read") {
            reads.push(...data.params.args[0]);
        } else if (["web_save", "web_save_multi", "create", "write"].includes(data.params.method)) {
            writes.push(url);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", inspectLeadRpc);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", inspectLeadRpc));
    const wire = writesTo(SAVE, BASELINE);
    let client;
    const { crm, journal } = await startReadyCrm({ phone: null, async mount() { client = await mountWebClient(); } });
    forbidLegacyQueue(crm.offline);
    expect(crm.isPhoneOrApp()).toBe(true);
    const action = getService("action");
    await action.doAction(actionId);
    await waitUntil(() => crm.state.pipelines.some((pipeline) => pipeline.actionId === actionId));
    await contains(".o-kanban-button-new").click();
    await waitFor(".o_lead_opportunity_form");
    const form = findComponent(client, (component) => component.model?.root?.resModel === LEAD && component.model.root.isNew);
    const { root: record } = form.model;
    expect(defaults).toHaveLength(1);
    expect(defaults[0].args.slice(0, 3)).toEqual([[], {}, []]);
    expect(defaults[0].context).toMatchObject({ default_type: "opportunity" });
    expect(record.data).toMatchObject({ type: "opportunity", active: true, stage_id: { id: stage.id } });
    expect(record.data.company_id.id).toBeOfType("number");
    expect(record.data.automated_probability).toBeOfType("number");
    expect(record.isNew).toBe(true);
    await contains('.o_lead_opportunity_form .o_field_widget[name="name"] textarea').edit("Phone renewal", { confirm: "tab" });

    const saving = contains(".o_form_button_save").click();
    const request = await wire.at(0);
    expect(request.url).toBe(SAVE);
    expect(request.params.args).toEqual([[], { name: "Phone renewal" }]);
    expect(request.params.kwargs).toMatchObject({ context: { default_type: "opportunity" }, specification: { name: {} } });
    const key = request.params.offline.op;
    expect(await journal.list(crm.owner)).toMatchObject([{ key, creates: true, state: "pending" }]);
    const preview = '[data-crm-offline-action="pending_lead"]';
    expect(preview).toHaveCount(0);
    const offline = setOffline(true);
    request.respond(Response.error());
    await Promise.all([offline, saving]);

    await waitFor(preview);
    expect(preview).toHaveCount(1);
    expect(preview).toHaveText("Phone renewal");
    expect(`.o_kanban_record:has(${preview}) .o_crm_offline_card_status`).toHaveText("Waiting to send");
    expect(".o_lead_opportunity_form").toHaveCount(0);
    expect(action.currentController.view.type).toBe("kanban");
    const pipeline = findComponent(client, (component) => component.model?.root?.isGrouped)?.model.root;
    const pending = pipeline.records.find((lead) => lead.crmPlaceholder === key);
    expect(pending.id).toBe(key);
    expect(Number.isInteger(pending.resId)).toBe(false);
    expect(record.resId).toBe(false);
    expect(record.dirty).toBe(false);
    expect(router.current.resId).toBe(undefined);
    expect(reads.every((id) => id === RECORD_ID)).toBe(true);
    expect(form.model.crmFormState.pendingCreate).toBe(key);
    const entries = await journal.list(crm.owner);
    expect(entries).toMatchObject([{ key, creates: true, state: "pending" }]);
    expect(writes).toEqual([SAVE]);
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);

    const status = '.o_crm_offline_status_text[role="status"][aria-live="polite"]';
    const review = '.o_crm_offline_status button:text("Review")';
    const dialog = '.o_dialog [role="dialog"][aria-label="Review"]';
    const row = `${dialog} .o_crm_offline_review_entry`;
    await waitFor(`${status} span:text("1 change waiting to send")`);
    await contains(review).click();
    await waitFor(row);
    expect(`${row} strong`).toHaveText("Create an opportunity");
    expect(`${row} span:text("Phone renewal")`).toHaveCount(1);
    expect(`${row} time`).toHaveAttribute("datetime", new Date(entries[0].time).toISOString());
    expect(`${row} .fw-semibold`).toHaveText("Waiting to send");
    expect(`${row} button`).toHaveCount(0);
    await contains(`${dialog} button:text("Close")`).click();

    await setOffline(false);
    const replay = await wire.at(1);
    await waitFor(`${status} span:text("Sending 1 of 1")`);
    await contains(review).click();
    await waitFor(`${row} span.fw-semibold:text("Sending")`);
    expect(`${row} span.fw-semibold`).toHaveText("Sending");
    await settle(crm.offline, () => replay.refuse("odoo.exceptions.ValidationError", "Private server detail", {
        code: "ValidationError", replay: true,
    }));
    await waitFor(`${status} span:text("1 change could not be sent")`);
    await waitFor(`${row} span.fw-semibold:text("Not sent")`);
    expect(`${row} span.fw-semibold`).toHaveText("Not sent");
    expect(`${row} .o_crm_offline_review_input`).toHaveText("Name: Phone renewal");
    expect(row).not.toHaveText(/Private server detail/);
    expect(`${row} button:text("Open")`).toHaveCount(0);
    expect(`${row} button:has(span:text("Try again")):enabled`).toHaveCount(1);
    expect(`${row} button:text("Discard"):enabled`).toHaveCount(1);
    expect(writes).toEqual(wire.calls.map(({ url }) => url));
    for (const attempt of wire.calls.slice(1)) {
        expect(attempt.url).toBe(SAVE);
        expect(attempt.params.offline).toMatchObject({ op: key, resend: true });
        expect(attempt.params.args).toEqual(request.params.args);
    }
    expect(await journal.list(crm.owner)).toMatchObject([{ key, state: "rejected", reason: "refused" }]);
    expect.verifySteps([]);
});

async function prepareSavedForm() {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, model } = await mountContactForm();
    const mail = getService("mail.store");
    await Promise.all([mail.isReadyPromise, mail.messagingMenu.initializeCountersFetcher.fetch()]);
    const store = await crm.getStore();
    await store.saveLead(RECORD_ID, {
        specification: model.crmFormLoad.specification,
        records: [contact],
    });
    const saving = crm.offline.submit(HANDLER, edit("Harbor North"));
    const first = await wire.at(0);
    onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }), { pure: true });
    first.respond(Response.error());
    expect(await saving).toEqual({ queued: true });
    const read = Promise.withResolvers();
    after(() => read.resolve([structuredClone(contact)]));
    onRpc(LEAD, "web_read", () => read.promise);
    return { crm, model, store, wire };
}

test("Reopening a saved lead shows its pending edits in intake order without dirtying it", async () => {
    const { crm, model, store, wire } = await prepareSavedForm();
    const context = user.context;
    await crm.offline.submit(HANDLER, leadCall("web_save", [[RECORD_ID], {
        name: "Harbor West", expected_revenue: 50,
    }], { context }));
    await crm.offline.submit(HANDLER, leadCall("web_save", [[NEXT_ID], { name: "Other lead" }], { context }));
    await model.load({ resId: RECORD_ID });
    expect(model.root.data.name).toBe("Harbor West");
    expect(model.root.data.expected_revenue).toBe(undefined);
    expect(await model.root.isDirty()).toBe(false);
    expect((await store.getLead(RECORD_ID)).data.records[0].name).toBe(contact.name);
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
});

test("Reopening a saved lead includes an edit queued during its overlay read", async () => {
    const { crm, model } = await prepareSavedForm();
    const { offline } = crm;
    const fetched = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(() => release.resolve());
    patchWithCleanup(offline, {
        async keyedEntries(name, options) {
            const entries = await super.keyedEntries(name, options);
            if (options?.keys?.length) {
                fetched.resolve(entries);
                await release.promise;
            }
            return entries;
        },
    });
    const reopening = model.load({ resId: RECORD_ID });
    expect(await fetched.promise).toHaveLength(1);
    const revision = offline.keyedRevision();
    const scope = crm.reviewLeadScope();
    const token = model.crmFormLoad.token;
    await offline.checkConnection();
    expect(offline.isOffline()).toBe(true);
    expect(await offline.submit(HANDLER, edit("Harbor West"))).toEqual({ queued: true });
    expect(offline.keyedRevision()).toBeGreaterThan(revision);
    expect(crm.reviewLeadScope()).toBe(scope);
    expect(crm.isLoadCurrent(token)).toBe(true);
    release.resolve();
    await reopening;
    expect(model.root.data.name).toBe("Harbor West");
    expect(await model.root.isDirty()).toBe(false);
});

for (const scope of ["load", "owner"]) {
    test(`A saved form ignores pending edits after its ${scope} changes`, async () => {
        const { crm, model } = await prepareSavedForm();
        const fetched = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(() => release.resolve());
        patchWithCleanup(crm, {
            async getOverlays(token, scope) {
                const entries = await super.getOverlays(token, scope);
                fetched.resolve(entries);
                await release.promise;
                return entries;
            },
        });
        const reopening = model.load({ resId: RECORD_ID });
        expect(await fetched.promise).toMatchObject([{ state: "pending", uid: crm.owner.uid }]);
        if (scope === "owner") {
            crm.owner = { ...crm.owner, uid: crm.owner.uid + 1, epoch: "next-owner" };
            crm.state.ownerActive = false;
        } else {
            crm.beginLoad("view");
        }
        release.resolve();
        await reopening;
        expect(model.root.data.name).toBe("");
    });
}

test("Project only relations that the saved form can represent", () => {
    const data = { user_id: { id: 3, display_name: "Previous" }, tag_ids: [{ id: 1, display_name: "Hot", color: 3 }] };
    const choices = {
        user_id: new Map([[4, { id: 4, display_name: "Next" }]]),
        tag_ids: new Map([[2, { id: 2, display_name: "Cold" }]]),
    };
    const spec = { user_id: { fields: { display_name: {} } }, tag_ids: { fields: { display_name: {}, color: {} } } };
    expect(projectCrmSaveValues(data, { user_id: 4, tag_ids: [x2ManyCommands.link(3)] }, choices, spec))
        .toEqual({ user_id: { id: 4, display_name: "Next" } });
    expect(projectCrmSaveValues(data, { tag_ids: [x2ManyCommands.link(2)] }, choices, spec))
        .toEqual({ tag_ids: [...data.tag_ids, { id: 2, display_name: "Cold" }] });
    expect(projectCrmSaveValues(data, { user_id: false, tag_ids: [x2ManyCommands.unlink(1)] }, choices, spec))
        .toEqual({ user_id: false, tag_ids: [] });
    expect(projectCrmSaveValues({ tag_ids: [1] }, { tag_ids: [x2ManyCommands.link(2)] }, choices, { tag_ids: {} }))
        .toEqual({ tag_ids: [1, 2] });
});
