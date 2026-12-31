import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
    getCrmOfflineCapability,
} from "@crm/offline/crm_offline_capabilities";
import { getCrmOfflineControlReasons, installCrmOfflineGate } from "@crm/offline/crm_offline_gate";
import { CrmKanbanRecord } from "@crm/offline/crm_kanban_record";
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
import { crmOfflineReasons } from "@crm/offline/crm_offline_reasons";
import { CrmOfflineReview } from "@crm/offline/crm_offline_review";
import "@crm/offline/crm_offline_service";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import "@crm/views/crm_form/crm_form";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
import {
    after,
    animationFrame,
    beforeEach,
    describe,
    expect,
    getFixture,
    globals,
    mockLocation,
    mockMatchMedia,
    mockSendBeacon,
    press,
    queryOne,
    resize,
    test,
    tick,
    unload,
    waitFor,
    waitUntil,
} from "@odoo/hoot";
import * as owl from "@odoo/owl";
import {
    allowTranslations,
    contains,
    defineActions,
    defineModels,
    destroyApp,
    fields,
    findComponent,
    getKanbanRecordTexts,
    getService,
    makeMockServer,
    makeServerError,
    makeTestApp,
    MockServer,
    mockOffline,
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
import * as network from "@web/core/network/rpc";
import { RPCCache, setRPCCache } from "@web/core/network/rpc_cache";
import { OfflinePlugin, OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import * as offlineScope from "@web/core/offline/offline_scope";
import { ORM, x2ManyCommands } from "@web/core/orm_plugin";
import { Registry, registry } from "@web/core/registry";
import { services } from "@web/core/services";
import { user, userBus } from "@web/core/user";
import { Mutex } from "@web/core/utils/concurrency";
import {
    _OriginalIndexedDB as IndexedDB,
    VERSION_KEY,
    VERSION_TABLE,
} from "@web/core/utils/indexed_db";
import { FetchRecordError } from "@web/model/relational_model/errors";
import { session } from "@web/session";

const { App, Component, EventBus, Resource, signal, xml } = owl;
const { ConnectionLostError, RPCError, rpc, rpcBus } = network;

const WRAP_KEY = "12".repeat(32);
const OTHER_WRAP_KEY = "34".repeat(32);
const WRITE_FACTS = { canWrite: true, recordKnown: true };

defineCrmModels();
const FORM_BEHAVIOR = "Form behavior";
beforeEach((test) => {
    if (test.parent.name === FORM_BEHAVIOR) {
        return;
    }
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

function makeCrmOfflineTestPage({ peer = false } = {}) {
    const { loader } = odoo;
    const ModuleLoader = Object.getPrototypeOf(loader.constructor);
    const page = new ModuleLoader();
    page.factories = new Map(loader.factories);
    page.modules = new Map(loader.modules);
    page.modules.set("@web/core/registry", { registry: new Registry() });
    const plugins = new Resource();
    page.modules.set("@web/core/services", { services: plugins });

    const browserModule = "@web/core/browser/browser";
    const scopeModule = "@web/core/offline/offline_scope";
    const pageBrowser = new Proxy(browser, {
        get(target, key) {
            if (key === "location") {
                return mockLocation;
            }
            const value = Reflect.get(target, key, target);
            return ["addEventListener", "requestIdleCallback", "setTimeout"].includes(key)
                ? value?.bind(target)
                : value;
        },
    });
    const scopeFactory = page.factories.get(scopeModule);
    page.factories.set(scopeModule, {
        ...scopeFactory,
        fn: (require) =>
            scopeFactory.fn((name) =>
                name === browserModule
                    ? { browser: pageBrowser, location: mockLocation }
                    : require(name)
            ),
    });
    page.startModule("@web/core/network/rpc");
    const scope = page.startModule(scopeModule);
    const { OfflinePlugin } = page.startModule("@web/core/offline/offline_plugin");
    page.startModule("@crm/offline/crm_offline_store");
    const { crmOfflineService } = page.startModule("@crm/offline/crm_offline_service");
    OfflinePlugin.id = "IsolatedCrmTestOfflinePlugin";
    if (!peer) {
        services.add(OfflinePlugin);
        after(() => services.delete(OfflinePlugin));
    }
    return { scope, crmOfflineService, OfflinePlugin, plugins };
}

async function startReadyCrm({
    phone = true,
    ready = true,
    onchangeFields = [],
    mount,
    freshPage = false,
    nativeRpcCache = false,
} = {}) {
    const crypto = Reflect.get(globals, "crypto", window);
    const NativeBroadcastChannel = globals.BroadcastChannel;
    const factory = Reflect.get(globals, "indexedDB", window);
    const locks = Reflect.get(globals, "navigator", window).locks;
    const open = factory.open.bind(factory);
    const deleteDatabase = factory.deleteDatabase.bind(factory);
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
    const stores = [
        "offline_queue",
        "crm_offline",
        "webclient_menu",
        ...(nativeRpcCache ? ["rpc"] : []),
    ];
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (!stores.includes(name)) {
                return open(name, ...args);
            }
            const request = open(pageStorage.prefix + name, ...args);
            request.addEventListener("success", () => {
                pageStorage.databases.set(name, request.result);
                pageStorage.connections.add(request.result);
            });
            return request;
        },
        ...(factory.databases && {
            async databases() {
                const databases = await super.databases();
                return stores.flatMap((name) =>
                    databases
                        .filter((database) => database.name === pageStorage.prefix + name)
                        .map((database) => ({ ...database, name }))
                );
            },
        }),
        ...(nativeRpcCache && {
            deleteDatabase: (name) =>
                deleteDatabase(name === "rpc" ? pageStorage.prefix + name : name),
        }),
    });
    const page = freshPage ? makeCrmOfflineTestPage() : null;
    let rpcCache;
    after(async () => {
        destroyApp();
        if (rpcCache) {
            rpcCache.retire();
            setRPCCache(null);
            await rpcCache.indexedDB.mutex.getUnlockedDef();
        }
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
        access_signature: "a1".repeat(32),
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
    mockService(
        "crm_offline",
        page
            ? (env, dependencies) => {
                  const crm = page.crmOfflineService.start(env, dependencies);
                  patchWithCleanup(crm, device);
                  return crm;
              }
            : device
    );
    if (nativeRpcCache) {
        const { localStorage, Storage } = browser;
        patchWithCleanup(browser, {
            Storage: {
                [Symbol.hasInstance]: (storage) =>
                    storage === localStorage || storage instanceof Storage,
            },
        });
        await makeMockServer();
        const { registry_hash: version, browser_cache_secret: secret } = session;
        rpcCache = new RPCCache("rpc", version, secret);
        rpcCache.indexedDB = new IndexedDB("rpc", rpcCache.diskVersion);
        setRPCCache(rpcCache);
    }
    await (mount ? mount({ report }) : makeTestApp());
    const crm = getService("crm_offline");
    await crm.initialization;
    if (!mount) {
        after(
            crm.setViewContext({
                operationFacts: ({ params }) => ({
                    ...WRITE_FACTS,
                    record: {
                        active: params.method !== "action_unarchive",
                        type: "opportunity",
                        won_status: params.method === "action_restore" ? "lost" : "pending",
                    },
                }),
            })
        );
        patchWithCleanup(crm.mail, {
            crmChatterWriteFacts: () => ({ canWrite: true }),
        });
    }
    const scope = page?.scope ?? offlineScope;
    pageStorage.journal ??= await scope.getOfflineJournal();
    return {
        crm,
        journal: pageStorage.journal,
        report,
        scope,
        database: pageStorage.databases.get("offline_queue"),
    };
}

test.tags("mobile");
test("Phone boot revalidation keeps a pending non-CRM navigation", async () => {
    class Quotation extends models.Model {
        _name = "sale.order";
        name = fields.Char();
        _views = { list: '<list><field name="name"/></list>' };
        _records = [{ id: 1, name: "Quotation from the server" }];
    }
    class Product extends models.Model {
        _name = "product.template";
        name = fields.Char();
        _views = { list: '<list><field name="name"/></list>' };
        _records = [{ id: 1, name: "Product from the server" }];
    }
    defineModels([Quotation, Product]);
    defineActions([
        { id: 17, name: "Quotations", res_model: "sale.order", views: [[false, "list"]] },
        { id: 18, name: "Products", res_model: "product.template", views: [[false, "list"]] },
    ]);
    const readinessRequested = Promise.withResolvers();
    const productViewsRequested = Promise.withResolvers();
    const readiness = Promise.withResolvers();
    const productViews = Promise.withResolvers();
    after(readiness.resolve);
    after(productViews.resolve);

    await startReadyCrm({
        phone: null,
        nativeRpcCache: true,
        async mount({ report }) {
            onRpc("/crm/offline/ready", async () => {
                readinessRequested.resolve();
                await readiness.promise;
                return report;
            });
            onRpc("sale.order", "get_views", () => expect.step("quotation views"));
            onRpc("product.template", "get_views", async () => {
                expect.step("product views");
                productViewsRequested.resolve();
                await productViews.promise;
            });
            await mountWebClient();
            const crm = getService("crm_offline");
            const action = getService("action");
            await action.doAction(17);
            await waitFor(".o_data_row:text('Quotation from the server')");
            await readinessRequested.promise;
            expect(crm.isPhoneOrApp()).toBe(true);
            expect(crm.isDegraded()).toBe(false);
            expect(crm.isCrmAction()).toBe(false);

            const opening = action.doAction(18).catch((error) => error);
            await productViewsRequested.promise;
            let cacheCleared = false;
            const onClear = () => {
                cacheCleared = true;
            };
            rpcBus.addEventListener("CLEAR-CACHES", onClear, { once: true });
            after(() => rpcBus.removeEventListener("CLEAR-CACHES", onClear));
            readiness.resolve();
            await crm.initialization;
            const store = await crm.getStore();
            expect(await store.getAccessSignature()).toBe(report.access_signature);
            expect(cacheCleared).toBe(true);
            productViews.resolve();
            expect(await opening).not.toBeInstanceOf(Error);
            expect(".o_data_row:text('Product from the server')").toHaveCount(1);
            expect.verifySteps(["quotation views", "product views"]);
        },
    });
});

for (const pending of [false, true]) {
    test(`Desktop boot ${
        pending ? "revalidates pending work" : "does not check guard readiness while idle"
    }`, async () => {
        await resize({ width: 1366, height: 768 });
        const wire = writesTo(SAVE, BASELINE);
        const routes = [];
        let key;
        const { crm, journal } = await startReadyCrm({
            phone: null,
            freshPage: !pending,
            async mount() {
                onRpc(
                    ["/web/session/get_session_info", "/crm/offline/ready", SAVE, BASELINE],
                    (request) => {
                        routes.push(new URL(request.url).pathname);
                    }
                );
                if (pending) {
                    const owner = await offlineScope.registerOnlineOwner();
                    await offlineScope.prepareQueueKey(WRAP_KEY);
                    const journal = await offlineScope.getOfflineJournal();
                    const entry = await journal.intake(
                        owner,
                        {
                            value: {
                                ...crmOfflineOperations.prepare(edit()),
                                name: HANDLER,
                                intake: "offline",
                            },
                        },
                        { assured: true }
                    );
                    key = entry.key;
                }
                await makeTestApp();
            },
        });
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
    config.assurance = {
        ...config.assurance,
        get unsafe_paths() {
            return unsafePaths();
        },
    };
    crm.state.intakeReadiness = {
        ...crm.state.intakeReadiness,
        get unsafe_paths() {
            return unsafePaths();
        },
    };
    const result = [{ id: RECORD_ID, name: "Harbor" }];
    const submit = () =>
        submitCrmOperation(crm, offline, edit("Harbor"), {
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
    const wire = writesTo(SAVE, BASELINE);
    const { crm, journal, report, scope, database } = await startReadyCrm({ freshPage: true });
    const { owner, offline } = crm;
    const busy = scope.offlineBusyKey(owner);
    const assurance = offline.getKeyedReadiness(HANDLER);
    const savedReadiness = await journal.getIntakeReadiness(
        owner,
        assurance.companyIds,
        assurance.registryHash
    );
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
    expect(wire.calls).toEqual([]);

    const args = [[1], { priority: "1" }];
    const saving = offline.submit(
        HANDLER,
        leadCall("web_save", args, { specification: { priority: {} } })
    );
    const first = await wire.at(0);
    expect(first.url).toBe(SAVE);
    expect(await journal.list(owner)).toMatchObject([
        { key: first.params.offline.op, state: "pending" },
    ]);
    expect(first.params.kwargs).toEqual({ context: user.context, specification: { priority: {} } });
    const keys = await journal.getKeys(owner);
    expect(keys.queueKey.extractable).toBe(false);
    expect(keys.wrappedKey).toEqual(preparedKeys.wrappedKey);
    expect(keys.recoveryKey).toBe(undefined);
    const firstResult = [{ id: 1, priority: "1" }];
    first.succeed(firstResult);
    expect(await saving).toEqual({ applied: true, result: firstResult });
    await waitUntil(() => !browser.localStorage.getItem(busy) && !offline._senderRunning);
    expect(await journal.list(owner)).toEqual([]);
    expect((await scope.getQueueKey()).extractable).toBe(false);
    expect(await journal.getKeys(owner)).toMatchObject({
        wrappedKey: undefined,
        recoveryKey: undefined,
    });

    offline.setOffline(true);
    const pending = edit("Offline renewal");
    expect(await offline.submit(HANDLER, { ...pending, intake: "offline" })).toEqual({
        queued: true,
    });
    const stored = await readRows(database, "queue");
    expect(stored).toMatchObject([{ epoch: owner.epoch, state: "pending" }]);
    const { wrappedKey, revision } = await journal.getKeys(owner);
    expect(wrappedKey.wrappedKey).toBeInstanceOf(ArrayBuffer);
    expect(await journal.updateKeys(owner, { queueKey: null }, revision)).toBe(true);
    report.wrap_key = OTHER_WRAP_KEY;
    offline.setOffline(false);
    expect(await offline.revalidateKeyed(HANDLER)).toBe(null);
    crm.state.crmLost = true;
    expect(crm.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS)).toEqual({
        status: S.UNAVAILABLE,
        reason: "key_unavailable",
    });
    expect((await journal.getKeys(owner)).queueKey).toBe(undefined);
    expect(await readRows(database, "queue")).toEqual(stored);
    expect(wire.calls).toHaveLength(1);

    report.wrap_key = WRAP_KEY;
    expect(await offline.revalidateKeyed(HANDLER)).toMatchObject({ ready: true });
    const recovered = await journal.getKeys(owner);
    expect(recovered.queueKey.extractable).toBe(false);
    expect(recovered.wrappedKey).toEqual(wrappedKey);
    expect(crm.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS).status).toBe(S.PROTECTED_WRITE);
    const replay = await wire.at(1);
    expect(replay.url).toBe(SAVE);
    expect(replay.params.offline).toMatchObject({ op: stored[0].key, intake: "offline" });
    expect(replay.params.args).toEqual(pending.params.args);
    expect(await journal.list(owner)).toMatchObject([{ key: stored[0].key, state: "pending" }]);
    replay.succeed([{ id: RECORD_ID, name: "Offline renewal" }]);
    await waitUntil(() => !browser.localStorage.getItem(busy) && !offline._senderRunning);
    expect(await journal.list(owner)).toEqual([]);
    expect(wire.calls).toHaveLength(2);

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
    const { loader } = odoo;
    const dependencies = {
        "@web/core/registry": { registry: new Registry() },
        "@web/core/utils/indexed_db": { IndexedDB, VERSION_KEY, VERSION_TABLE },
    };
    const load = (name) =>
        loader.factories
            .get(name)
            .fn((dependency) => dependencies[dependency] ?? loader.require(dependency));
    const { OfflineMenuDB, readOfflineMenuCache } = load("@web/core/offline/offline_scope");
    dependencies["@web/core/offline/offline_scope"] = {
        ...offlineScope,
        OfflineMenuDB,
        readOfflineMenuCache,
    };
    const { menuService } = load("@web/webclient/menus/menu_service");
    patchWithCleanup(registry.category("services").get("menu"), { start: menuService.start });

    const debug = Boolean(odoo.debug);
    const version = offlineScope.getOfflineMenuVersion();
    const key = offlineScope.serializeOfflineMenuKey(debug, owner);
    const previousVersion = await offlineScope.readOfflineMenuVersion();
    const db = new OfflineMenuDB(version, { epoch: owner.epoch, previousVersion });
    await db.write("menu", key, menus);
    expect((await readOfflineMenuCache(debug, owner)).payload).toBe(menus);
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
        const menus = JSON.stringify(
            Object.fromEntries(
                getService("menu")
                    .getAll()
                    .map((menu) => [menu.id, menu])
            )
        );
        destroyApp();

        const { allowed_company_ids: companyIds } = user.context;
        if (scope === "another company set") {
            user.updateContext({
                allowed_company_ids: [...companyIds, Math.max(...companyIds) + 1],
            });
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
        expect(
            await journal.setBootReady(owner, "/odoo", {
                generation,
                registryHash: session.registry_hash,
                resources: [],
            })
        ).toBe(true);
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
        expect({
            scope: offlineScope.getOfflineWorkerScope(),
            ownerActive: cold.ownerActive,
        }).toEqual({
            scope: "/odoo",
            ownerActive: true,
        });
        expect(cold.isDegraded()).toBe(true);
        expect(cold.offline.getKeyedReadiness(HANDLER)).toBe(undefined);

        const allowed = scope === "matching readiness" || isNote;
        expect(cold.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS)).toEqual(
            allowed
                ? { status: S.PROTECTED_WRITE, reason: null }
                : { status: S.UNAVAILABLE, reason: "not_ready" }
        );
        const result = await cold.offline.submit(HANDLER, {
            ...(isNote ? note() : edit()),
            intake: "offline",
        });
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
                onRpc(`${GUARD}/ready`, () =>
                    report.ready ? report : new Response("Not found", { status: 404 })
                );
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
            await settle(offline, () =>
                request.refuse(`${GUARD_ERROR}OfflineOperationRefused`, "unsafe")
            );
            await waitFor(`${status} span:text('1 change could not be sent')`);
            const { entries: refused } = await cold.getReviewPage();
            expect(refused).toMatchObject([
                {
                    action: "note",
                    state: "rejected",
                    reason: "unsafe",
                },
            ]);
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
            report.access_signature = "b2".repeat(32);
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
        expect(crm.getStatus({ onCrmView: true }).reason).toMatch(
            /couldn't check your saved CRM data/
        );
        crm.state.crmLost = true;
        expect(crm.canUseSavedData()).toBe(false);
        expect(crm.getOfflineIntake()).toBe(null);
        expect.verifySteps([]);
    });
}

for (const [device, phone, batchSizes] of [
    ["Phone", true, [300, 5]],
    ["Desktop", false, [100, 100, 100, 5]],
]) {
    test(`${device} reconnect checks pipeline-only IDs in bounded pages across ordered company sets`, async () => {
        const { crm, report } = await startReadyCrm();
        const store = await crm.getStore();
        const companyIds = crm.companySelection;
        const other = [...companyIds, Math.max(...companyIds) + 1];
        const otherStore = await store.forCompanyScope(other);
        const ids = Array.from({ length: 305 }, (_, i) => i + 1);
        expect(await store.savePipeline(savedExtent(1, ids))).toBe(true);
        expect(await otherStore.savePipeline(savedExtent(2, [1001]))).toBe(true);
        const requests = [];
        patchWithCleanup(crm, { isPhoneOrApp: () => phone });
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
        const checked = await crm.revalidateData(
            store,
            {
                companyIds,
                allowedCompanyIds: other,
                revokedCompanyIds: [],
                registryHash: report.registry_hash,
            },
            report,
            () => true
        );
        expect(checked.scopes).toHaveLength(2);
        expect(requests.map(({ companies, ids }) => [companies, ids.length])).toEqual([
            ...batchSizes.map((size) => [companyIds, size]),
            [other, 1],
        ]);
        expect(
            requests
                .slice(0, -1)
                .flatMap(({ ids }) => ids)
                .sort((a, b) => a - b)
        ).toEqual(ids);
        expect(await otherStore.getPipeline(null)).toBe(undefined);
        expect(await store.getPipeline(null)).toMatchObject({ leadIds: ids });
        finish();
        expect(crm.canUseSavedData()).toBe(false);
    });
}

for (const [device, phone, batchSizes] of [
    ["Phone", true, [300, 5]],
    ["Desktop", false, [100, 100, 100, 5]],
]) {
    test(`${device} online boot checks the entire saved extent before releasing data`, async () => {
        const { crm, report } = await startReadyCrm();
        const store = await crm.getStore();
        const companyIds = crm.companySelection;
        const other = [...companyIds, Math.max(...companyIds) + 1];
        const otherStore = await store.forCompanyScope(other);
        const ids = Array.from({ length: 305 }, (_, i) => i + 1);
        expect(await store.savePipeline(savedExtent(1, ids))).toBe(true);
        expect(await otherStore.savePipeline(savedExtent(2, [1001]))).toBe(true);
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(release.resolve);
        const requests = [];
        patchWithCleanup(crm, { isPhoneOrApp: () => phone });
        patchWithCleanup(crm.orm, {
            async search(model, [[field, operator, ids]], { context }) {
                expect([model, field, operator, context.active_test]).toEqual([
                    LEAD,
                    "id",
                    "in",
                    false,
                ]);
                requests.push({ companies: context.allowed_company_ids, ids });
                if (requests.length === 1) {
                    started.resolve();
                    await release.promise;
                }
                return ids.filter((id) => id !== 1001);
            },
        });
        crm.beginRevalidation({ onlineBoot: true });
        expect(crm.state.checkingOnlineBoot).toBe(true);
        crm.state.crmLost = true;
        const checking = crm.revalidateData(
            store,
            {
                companyIds,
                allowedCompanyIds: other,
                revokedCompanyIds: [],
                registryHash: report.registry_hash,
            },
            report,
            () => true
        );
        await started.promise;
        expect(crm.canUseSavedData()).toBe(false);
        release.resolve();
        expect((await checking).scopes).toHaveLength(2);
        expect(requests.map(({ companies, ids }) => [companies, ids.length])).toEqual([
            ...batchSizes.map((size) => [companyIds, size]),
            [other, 1],
        ]);
        expect(
            requests
                .slice(0, -1)
                .flatMap(({ ids }) => ids)
                .sort((a, b) => a - b)
        ).toEqual(ids);
        expect(await store.getPipeline(null)).toMatchObject({ leadIds: ids });
        expect(await otherStore.getPipeline(null)).toBe(undefined);
        crm.finishRevalidation();
    });
}

test("CRM reconnect withholds company data added after the scope catalog read", async () => {
    const [company] = serverState.companies;
    const otherId = company.id + 1;
    serverState.companies = [company, { ...company, id: otherId, name: "Other company" }];
    const original = [company.id, otherId];
    const late = [otherId, company.id];
    const switchCompanies = (ids) =>
        user.activateCompanies([...ids], {
            includeChildCompanies: false,
            reload: false,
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
        if (
            params.context?.allowed_company_ids?.join() === late.join() &&
            params.fetch_params.some(
                ([name, { thread_model, thread_id, request_list }]) =>
                    name === "mail.thread" &&
                    thread_model === LEAD &&
                    thread_id === 42 &&
                    request_list?.includes("activities")
            )
        ) {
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
                expect(
                    await lateStore.saveLead(42, { specification: { name: {} }, records }, options)
                ).toBe(true);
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
    expect(await crm.readSaved("getHistory", [42])).toMatchObject({
        activities: { value: activities },
    });
    expect(crm.getPrimedList("lostReasons")).toEqual(reasons);
    expect(crm.getCapability(A.LEAD, { saved: true }).status).toBe(S.SUPPORTED_READ);
});

test("CRM reconnect keeps checked data on a second drop but does not publish assurance", async () => {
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
    after(() => refresh.forEach(({ resolve }) => resolve()));
    patchWithCleanup(crm.orm, {
        search: async (_model, [[, , ids]]) => ids,
        async webRead(_model, ids) {
            const reply = refresh[sent.length];
            sent.push(ids);
            await reply.promise;
            return ids.map((id) => ({ id, name: "Refreshed" }));
        },
    });
    const checking = crm.offline.revalidateKeyed(HANDLER);
    await waitUntil(() => sent.length === 1);
    expect(sent[0]).toEqual([5, 6]);
    expect(crm.offline.getKeyedReadiness(HANDLER)).toBe(null);
    refresh[0].resolve();
    await waitUntil(() => sent.length === 2);
    expect([...sent[1]].sort()).toEqual([1, 2, 3, 4]);
    crm.offline.setOffline(true);
    await waitUntil(() => crm.canUseSavedData());
    expect(await crm.readSaved("getLead", [1])).toMatchObject({
        data: { records: [{ id: 1, name: "Saved" }] },
    });
    refresh[1].resolve();
    expect(await checking).toBe(null);
    expect(crm.offline.getKeyedReadiness(HANDLER)).toBe(null);
    expect(await store.getLead(1)).toMatchObject({ data: { records: [{ id: 1, name: "Saved" }] } });
    expect(await store.getLead(5)).toMatchObject({
        data: { records: [{ id: 5, name: "Refreshed" }] },
    });
});

for (const lost of [false, true]) {
    test(`CRM reconnect ${
        lost ? "keeps work pending when" : "does not send until"
    } saved history refresh ${lost ? "fails" : "finishes"}`, async () => {
        const wire = writesTo(SAVE);
        const { crm, journal } = await startReadyCrm();
        const { offline, owner } = crm;
        const store = await crm.getStore();
        await store.saveLead(RECORD_ID, {
            specification: { name: {} },
            records: [{ id: RECORD_ID, name: "Saved" }],
        });
        await store.saveHistory(RECORD_ID, { activities: [] });
        patchWithCleanup(crm.orm, {
            search: async (_model, [[, , ids]], { context }) => {
                expect(context.active_test).toBe(false);
                expect.step("authorized IDs");
                return ids;
            },
            webRead: async () => {
                expect.step("form read");
                return [{ id: RECORD_ID, name: "Refreshed" }];
            },
        });
        const started = Promise.withResolvers();
        const history = Promise.withResolvers();
        after(() => history.resolve(new Response(null, { status: 502 })));
        onRpc("/mail/store", async (request) => {
            const { params } = await request.json();
            if (
                params.fetch_params.some(
                    ([, { thread_model, thread_id, request_list }]) =>
                        thread_model === LEAD &&
                        thread_id === RECORD_ID &&
                        request_list?.includes("activities")
                )
            ) {
                expect.step("history read");
                started.resolve();
                return history.promise;
            }
        });
        offline.setOffline(true);
        expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({
            queued: true,
        });
        const [{ key }] = await journal.list(owner);
        offline.setOffline(false);
        const checking = offline.revalidateKeyed(HANDLER);
        await started.promise;
        expect.verifySteps(["authorized IDs", "form read", "history read"]);
        expect(crm.requiresNetworkRead()).toBe(true);
        expect(wire.calls).toHaveLength(0);
        if (lost) {
            history.resolve(new Response(null, { status: 502 }));
            expect(await checking).toBe(null);
            expect(wire.calls).toHaveLength(0);
            expect(await journal.list(owner)).toMatchObject([{ key, state: "pending" }]);
        } else {
            history.resolve({
                "mail.thread": [
                    { model: LEAD, id: RECORD_ID, hasReadAccess: true, activities: [] },
                ],
            });
            expect(await checking).toMatchObject({ ready: true });
            const attempt = await wire.at(0);
            expect(attempt.params.offline.op).toBe(key);
            await settle(offline, () => attempt.succeed([{ id: RECORD_ID, name: "Renewal" }]));
            expect(await journal.list(owner)).toEqual([]);
        }
    });
}

test("CRM failed refresh eviction prevents the sender from resuming", async () => {
    const { crm, journal } = await startReadyCrm();
    const store = await crm.getStore();
    await store.saveLead(1, { specification: { name: {} }, records: [{ id: 1, name: "Saved" }] });
    patchWithCleanup(store, {
        forCompanyScope: async () => store,
        invalidateLeads: async () => undefined,
    });
    patchWithCleanup(crm.orm, {
        search: async (_model, [[, , ids]]) => ids,
        webRead: async () => [],
    });
    patchWithCleanup(journal, {
        resume() {
            expect.step("resumed");
        },
    });
    expect(await crm.offline.revalidateKeyed(HANDLER, { resume: true })).toBe(null);
    expect.verifySteps([]);
    expect(crm.state.savedScopeBlocked).toBe(true);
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
        if (
            params.fetch_params.some(
                ([, { thread_id, request_list }]) =>
                    thread_id === 1 && request_list.includes("contact_fields")
            )
        ) {
            return new Response(
                JSON.stringify({
                    jsonrpc: "2.0",
                    id: rpcId,
                    error: {
                        code: 200,
                        message: "Private contact",
                        data: { name: "odoo.exceptions.AccessError" },
                    },
                })
            );
        }
        return {
            "mail.thread": params.fetch_params.map(([, { thread_id }]) => ({
                model: LEAD,
                id: thread_id,
                hasReadAccess: true,
                ...(thread_id === 1 ? { followersCount: 1 } : { partner_fields: ["current"] }),
            })),
        };
    });
    patchWithCleanup(crm.orm, {
        webRead: async (_model, ids) => ids.map((id) => ({ id, name: "Refreshed" })),
        search: async (_model, [[, , ids]]) => ids,
    });
    const access = await store.getAccessVersion();
    await crm.refreshLeadBatch(
        { store, selected: true, context: user.context },
        ids,
        { accessVersion: access.version },
        () => true
    );
    expect(batches).toEqual([[1, 2], [1], [1, 1], [1], [1], [2]]);
    expect(await store.getLead(1)).toMatchObject({
        data: { records: [{ id: 1, name: "Refreshed" }] },
    });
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
        `${LEAD}.web_save:create`,
        `${LEAD}.web_save:field:stage_id`,
        `${LEAD}.web_save:other_assignee`,
        `${LEAD}.web_save:pending_attachments`,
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
        expect(await submitCrmOperation(crm, offline, op, { send })).toMatchObject({
            applied: true,
        });
        expect.verifySteps(["baseline sender"]);
    }
    crm.state.crmLost = true;
    offline.setOffline(true);
    const placeholder = browser.crypto.randomUUID();
    const dependent = {
        ...leadCall("web_save", [[placeholder], { stage_id: 2 }]),
        dependency: placeholder,
    };
    expect(crmOfflineOperations.prepare(dependent)).toMatchObject({ dependency: placeholder });
    for (const [ids, values, output] of [
        [[RECORD_ID], { stage_id: 2 }],
        [[placeholder, RECORD_ID], { stage_id: 2 }],
        [[placeholder], { stage_id: 2, name: "Harbor" }],
        [[placeholder], { stage_id: 2 }, { next_id: RECORD_ID }],
    ]) {
        const bad = leadCall("web_save", [ids, values], output);
        expect(crmOfflineOperations.prepare({ ...bad, dependency: placeholder })).toBe(undefined);
    }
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
    expect(await offline.submit(HANDLER, { ...plain, intake: "offline" })).toEqual({
        queued: true,
    });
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
    const submit = (values) =>
        offline.submit(HANDLER, {
            ...leadCall("web_save", [[RECORD_ID], values]),
            intake: "offline",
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
    expect((await journal.list(owner)).map((entry) => entry.key)).toEqual(
        entries.map((entry) => entry.key)
    );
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

for (const failure of ["odoo.exceptions.AccessError", "odoo.exceptions.UserError"]) {
    test(`A cache-cleared mounted lead ignores a detached ${failure} reply`, async () => {
        const { crm } = await startReadyCrm();
        const { Model } = registry.category("views").get("crm_form");
        const model = Object.assign(Object.create(Model.prototype), {
            crmOffline: crm,
            crmFormState: {},
            crmIsAlive: () => true,
            notify() {},
        });
        const load = model.startCrmFormLoad(RECORD_ID);
        expect(load.isCurrentRead()).toBe(true);
        const request = Promise.withResolvers();
        expect(await model.loadSavedCrmLead(load, request.promise)).toEqual({});
        const helper = model.crmFormState.helper;
        expect(helper.reason).toBe("held_read");
        crm.internalClear = true;
        rpcBus.trigger("CLEAR-CACHES");
        crm.internalClear = false;
        expect(model.crmFormLoad).toBe(load);
        expect(crm.isLoadCurrent(load.token)).toBe(false);
        expect(load.isCurrentRead()).toBe(false);
        request.reject(makeServerError({ errorName: failure, message: "Private server detail" }));
        await animationFrame();
        expect(crm.isLeadRevoked(RECORD_ID)).toBe(false);
        expect(crm.state.ages).toEqual({});
        expect(model.crmFormState.helper).toBe(helper);
        expect(load.readFailed).toBe(undefined);
    });
}

function leadCall(method, args, kwargs = {}, kind = "call_kw") {
    return {
        kind,
        params: {
            model: LEAD,
            method,
            args,
            kwargs: {
                context: user.context,
                ...(method.startsWith("web_save") && { specification: {} }),
                ...kwargs,
            },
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
            post_data: {
                body: "Call next week",
                subtype_xmlid: "mail.mt_note",
                message_type: "comment",
            },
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
            const reject = (
                name,
                argument,
                { context = {}, args = [argument], responseId = id } = {}
            ) => {
                const [code, message] = {
                    "werkzeug.exceptions.NotFound": [404, "404: Not Found"],
                    "odoo.http.session.SessionExpiredException": [100, "Odoo Session Expired"],
                    "odoo.http.session.CheckIdentityException": [100, "Odoo Session Expired"],
                }[name] ?? [0, "Odoo Server Error"];
                reply({
                    id: responseId,
                    error: {
                        code,
                        message,
                        data: {
                            name,
                            message: argument,
                            arguments: args,
                            context,
                            timestamp: 1,
                            debug: "",
                        },
                    },
                });
            };
            calls.push({
                id,
                url: new URL(request.url).pathname,
                params,
                respond: response.resolve,
                disconnect: () => response.reject(new TypeError("Failed to fetch")),
                reply,
                succeed: (result) => reply({ result }),
                reject,
                refuse(
                    name,
                    argument,
                    { code = argument, replay = false, context = {}, args } = {}
                ) {
                    const reason =
                        name === `${GUARD_ERROR}OfflineOperationRefused`
                            ? "guard"
                            : code === "NotFound"
                            ? "note"
                            : ["AccessDenied", "AccessError", "MissingError"].includes(code)
                            ? "target"
                            : "business";
                    const settled =
                        context.crm_offline_settled || code === "stale" || code === "mismatch";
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

async function reconnect(offline, { interrupt = false } = {}) {
    const ping = "/web/webclient/version_info";
    if (interrupt) {
        onRpc(ping, () => new Response("Bad gateway", { status: 502 }));
        await offline.checkConnection();
        expect(offline.isOffline()).toBe(true);
    }
    onRpc(ping, () => ({}));
    await offline.checkConnection();
    expect(offline.isOffline()).toBe(false);
}

test("Desktop replay keeps the queue key for the next outage", async () => {
    let readinessRequests = 0;
    const wire = writesTo(SAVE, BASELINE);
    const { crm, journal, scope, database } = await startReadyCrm({
        phone: false,
        freshPage: true,
        async mount({ report }) {
            onRpc(`${GUARD}/ready`, () => {
                readinessRequests++;
                return report;
            });
            await makeTestApp();
        },
    });
    const { owner, offline } = crm;
    const busy = scope.offlineBusyKey(owner);
    expect(await journal.getKeys(owner)).toMatchObject({
        queueKey: undefined,
        wrappedKey: undefined,
        recoveryKey: undefined,
    });
    expect(await journal.list(owner)).toEqual([]);
    expect(wire.calls).toEqual([]);
    expect(readinessRequests).toBe(0);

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
    expect(attempt.url).toBe(SAVE);
    expect(attempt.params.offline).toMatchObject({ op: entry.key, seq: entry.seq });
    attempt.succeed([{ id: RECORD_ID, name: op.params.args[1].name }]);
    await waitUntil(() => !browser.localStorage.getItem(busy) && !offline._senderRunning);
    expect(await journal.list(owner)).toEqual([]);
    expect((await scope.getQueueKey()).extractable).toBe(false);
    expect(await journal.getKeys(owner)).toMatchObject({
        wrappedKey: undefined,
        recoveryKey: undefined,
    });
    expect(readinessRequests).toBe(2);
    expect(crm.getWriteDecision(edit())).toEqual({ status: S.ONLINE });

    const { params } = edit("Connected edit");
    const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: offline }, { crmOffline: crm });
    const saving = orm.call(params.model, params.method, params.args, params.kwargs);
    const ordinary = await wire.at(1);
    expect(ordinary.url).toBe(BASELINE);
    expect(ordinary.params).toEqual(params);
    const result = [{ id: RECORD_ID, name: "Connected edit" }];
    ordinary.succeed(result);
    expect(await saving).toEqual(result);
    expect(await journal.list(owner)).toEqual([]);
    expect(readinessRequests).toBe(2);

    const intakeDurabilities = [];
    patchWithCleanup(IDBObjectStore.prototype, {
        add(...args) {
            if (this.name === "queue" && this.transaction.db.name === database.name) {
                intakeDurabilities.push(this.transaction.durability);
            }
            return super.add(...args);
        },
    });
    offline.setOffline(true);
    const next = edit("Second offline edit");
    expect(await offline.submit(HANDLER, { ...next, intake: "offline" })).toEqual({ queued: true });
    expect(intakeDurabilities).toEqual(["strict"]);
    const stored = await readRows(database, "queue");
    expect(stored).toMatchObject([
        { seq: entry.seq + 1, journal: entry.journal, state: "pending" },
    ]);
    expect(stored[0].key).not.toBe(entry.key);
    expect((await journal.getKeys(owner)).wrappedKey.wrappedKey).toBeInstanceOf(ArrayBuffer);
    expect(browser.localStorage.getItem(busy)).toBe("1");
    expect(wire.calls).toHaveLength(2);
    expect(readinessRequests).toBe(2);

    offline.setOffline(false);
    const replay = await wire.at(2);
    expect(replay.url).toBe(SAVE);
    expect(replay.params.offline).toMatchObject({
        op: stored[0].key,
        seq: stored[0].seq,
        intake: "offline",
    });
    expect(replay.params.args).toEqual(next.params.args);
    replay.succeed([{ id: RECORD_ID, name: "Second offline edit" }]);
    await waitUntil(() => !browser.localStorage.getItem(busy) && !offline._senderRunning);
    expect(await journal.list(owner)).toEqual([]);
    expect((await scope.getQueueKey()).extractable).toBe(false);
    expect(await journal.getKeys(owner)).toMatchObject({
        wrappedKey: undefined,
        recoveryKey: undefined,
    });
    expect(readinessRequests).toBe(3);
    expect(wire.calls).toHaveLength(3);
});

test("A transient CRM scope error only blocks saved reads and replay", async () => {
    const { crm } = await startReadyCrm();
    const { offline } = crm;
    crm.state.crmLost = true;
    const responses = writesTo(`${GUARD}/ready`);
    const check = offline.revalidateKeyed(HANDLER);
    expect(crm.state.awaitingScope).toBe(true);
    (await responses.at(0)).reject(
        "odoo.exceptions.UserError",
        "Readiness temporarily unavailable"
    );
    expect(await check).toBe(null);
    expect(crm.state.awaitingScope).toBe(false);
    expect(crm.isReadDegraded()).toBe(false);
    expect(crm.requiresNetworkRead()).toBe(true);
    expect(crm.canUseSavedData()).toBe(false);
    expect(offline.getKeyedReadiness(HANDLER)).toBe(null);
    const { visible, reason } = crm.getStatus({ onCrmView: true });
    expect(visible).toBe(true);
    expect(String(reason)).toBe("Odoo couldn't check your saved CRM data. Reopen CRM online.");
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
    [
        "Lost",
        `${GUARD}/lost`,
        () => ({
            kind: "lost",
            params: {
                lead_ids: [RECORD_ID],
                lost_reason_id: false,
                lost_feedback: "No budget",
                context: user.context,
            },
        }),
        false,
    ],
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
        expect(resend.params.offline).toMatchObject({
            op: original.params.offline.op,
            resend: true,
        });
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
    [
        "Link and unlink tags",
        "web_save",
        [[41], { tag_ids: [x2ManyCommands.link(7), x2ManyCommands.unlink(9)] }],
    ],
    ["Quick create", "web_save", [[], { name: "New lead", expected_revenue: 120 }]],
    [
        "Create from form",
        "web_save",
        [[], { name: "New lead", email_from: "lead@example.invalid", phone: "5550101" }],
    ],
    ["Move a card", "web_save", [[41], { stage_id: 7 }]],
    ["Move cards to one stage", "web_save", [[41, 14], { stage_id: 7 }]],
    [
        "Move cards to different stages",
        "web_save_multi",
        [
            [41, 14],
            [{ stage_id: 7 }, { stage_id: 4 }],
        ],
    ],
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
        const orm = makeCrmKeyedOrm(
            getService(ORM),
            { offlinePlugin: offline },
            { crmOffline: crm }
        );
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
        const input = leadCall(method, args, {
            ...kwargs,
            context: { ...user.context, ...viewContext },
        });
        expect(crm.getWriteDecision(input)).toMatchObject({ status: "protected_write" });
        const pending =
            method === "web_save_multi"
                ? orm.webSaveMulti(LEAD, ...args, kwargs)
                : orm.call(LEAD, method, args, kwargs);
        const request = await wire.at(0);
        const { offline: envelope = {}, ...params } = request.params;
        expect(request.url).toBe(guarded);
        expect(params).toEqual({
            model: LEAD,
            method,
            args,
            kwargs: { ...kwargs, context: { ...user.context, ...viewContext } },
        });
        traceEnvelope(envelope, crm.owner, report.registry_hash);
        expect(envelope).toMatchObject({ seq: 1, settled: 0, resend: false, intake: "online" });
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            {
                key: envelope.op,
                state: "pending",
                ...(save && !args[0].length && { creates: true }),
            },
        ]);
        const names = { 41: "Harbor", 14: "Lakeside" };
        const result = save
            ? (args[0].length ? args[0] : [57]).map((id, index) => {
                  const vals = values[method === "web_save_multi" ? index : 0];
                  return {
                      id,
                      name: vals.name ?? names[id],
                      ...(specification.stage_id && {
                          stage_id: { id: vals.stage_id, display_name: `Stage ${vals.stage_id}` },
                      }),
                  };
              })
            : returned;
        request.succeed(result);
        expect(await pending).toEqual(result);
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

const wonEffect = {
    type: "rainbow_man",
    message: "Congratulations!",
    fadeout: "slow",
    img_url: "/web/static/img/smile.svg",
};

for (const earlierCompletesFirst of [true, false]) {
    test(`A desktop Won settlement replaces an unmounted snapshot when the earlier read replies ${
        earlierCompletesFirst ? "first" : "last"
    }`, async () => {
        const wire = writesTo(WON);
        const { crm, journal } = await startReadyCrm({ phone: false });
        const { offline, owner } = crm;
        expect(await offline.revalidateKeyed(HANDLER)).toMatchObject({ ready: true });
        const store = await crm.getStore();
        const specification = {
            stage_id: { fields: { display_name: {} } },
            won_status: {},
            probability: {},
        };
        const qualified = {
            id: RECORD_ID,
            stage_id: { id: 6, display_name: "Qualified" },
            won_status: "pending",
            probability: 8,
        };
        const won = {
            ...qualified,
            stage_id: { id: 8, display_name: "Won" },
            won_status: "won",
            probability: 100,
        };
        const saved = (record) => ({ specification, records: [record] });
        await store.saveLead(RECORD_ID, saved(qualified));
        const earlier = Promise.withResolvers();
        const confirmed = Promise.withResolvers();
        const earlierStarted = Promise.withResolvers();
        const confirmedStarted = Promise.withResolvers();
        const confirmedStored = Promise.withResolvers();
        after(() => {
            earlier.resolve([qualified]);
            confirmed.resolve([won]);
        });
        patchWithCleanup(store, {
            async saveLead(id, data, options) {
                const saved = await super.saveLead(id, data, options);
                if (options?.replaceOlder) {
                    confirmedStored.resolve(saved);
                }
                return saved;
            },
        });
        let mode = "reconnect";
        patchWithCleanup(crm.orm, {
            search: async (_model, [[, , ids]]) => ids,
            webRead(_model, ids, { context, specification: requested }) {
                expect(ids).toEqual([RECORD_ID]);
                expect(context.active_test).toBe(false);
                expect(requested).toEqual(specification);
                if (mode === "earlier") {
                    earlierStarted.resolve(Date.now());
                    return earlier.promise;
                }
                if (mode === "confirmed") {
                    confirmedStarted.resolve();
                    return confirmed.promise;
                }
                return [qualified];
            },
        });
        const leaveForm = crm.setViewContext(crm.view);
        offline.setOffline(true);
        const operation = leadCall(
            "action_set_won_rainbowman",
            [[RECORD_ID]],
            undefined,
            "call_button"
        );
        expect(await offline.submit(HANDLER, { ...operation, intake: "offline" })).toEqual({
            queued: true,
        });
        leaveForm();
        offline.setOffline(false);
        const request = await wire.at(0);
        const initial = await store.getLead(RECORD_ID);
        const access = await store.getAccessVersion();
        const generation = crm.generation;
        mode = "earlier";
        const olderRefresh = crm.refreshLeadBatch(
            { store, selected: true, context: { ...user.context, active_test: false } },
            [RECORD_ID],
            { accessVersion: access.version },
            () => crm.isCurrent(generation)
        );
        const startedAt = await earlierStarted.promise;
        await waitUntil(() => Date.now() > startedAt);
        mode = "confirmed";
        request.succeed({ type: "ir.actions.act_window_close", effect: wonEffect });
        await confirmedStarted.promise;
        if (earlierCompletesFirst) {
            earlier.resolve([qualified]);
            expect(await olderRefresh).toBe(true);
            expect((await store.getLead(RECORD_ID)).data).toEqual(saved(qualified));
        }
        confirmed.resolve([won]);
        expect(await confirmedStored.promise).toBe(true);
        if (!earlierCompletesFirst) {
            earlier.resolve([qualified]);
            expect(await olderRefresh).toBe(true);
        }
        expect(await journal.list(owner)).toEqual([]);
        offline.setOffline(true);
        const snapshot = await crm.readSaved("getLead", [RECORD_ID]);
        expect(snapshot.data).toEqual(saved(won));
        expect(snapshot.savedAt > initial.savedAt).toBe(true);
    });
}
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
            type: "object",
            name: method,
            resId: RECORD_ID,
            resModel: LEAD,
            context,
            buttonContext,
            buttonRpc: makeCrmButtonRpc(crm, crm.offline),
        });
        const request = await wire.at(0);
        const { offline, ...params } = request.params;
        expect(request.url).toBe(guarded);
        expect(offline.resend).toBe(false);
        expect(params).toEqual({
            model: LEAD,
            method,
            args: [[RECORD_ID]],
            kwargs: { context: { ...context, ...buttonContext } },
        });
        request.succeed(effect ? { type: "ir.actions.act_window_close", effect } : false);
        await pending;
        expect(effects).toEqual(effect ? [effect] : []);
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

for (const [label, phone, code, message] of [
    ["the protected validation message", true, "ValidationError", "Synthetic business detail"],
    ["the protected user error message", true, "UserError", "Synthetic business detail"],
    ["the safe reason for blank protected text", true, "ValidationError", ""],
    ["the native desktop refusal", false, "ValidationError", "Synthetic business detail"],
]) {
    test(`Won shows ${label}`, async () => {
        const method = "action_set_won_rainbowman";
        const baseline = `/web/dataset/call_button/${LEAD}/${method}`;
        const wire = writesTo(WON, baseline);
        const { crm } = await startReadyCrm({ phone });
        const pending = getService("action")
            .doActionButton({
                type: "object",
                name: method,
                resId: RECORD_ID,
                resModel: LEAD,
                context: user.context,
                buttonRpc: makeCrmButtonRpc(crm, crm.offline),
            })
            .catch((error) => error);
        const request = await wire.at(0);
        const name = `odoo.exceptions.${code}`;
        const context = { diagnostic: "Synthetic diagnostic" };
        expect(request.url).toBe(phone ? WON : baseline);
        if (phone) {
            request.refuse(name, message, { code, context });
            const error = await pending;
            expect(error).toBeInstanceOf(OfflineUnavailableError);
            expect(error.message).toBe(message || refused);
            expect(error.exceptionName).toBe(undefined);
            expect(error.data).toBe(undefined);
            expect(error.cause).toBe(undefined);
        } else {
            request.reject(name, message, { context });
            const error = await pending;
            expect(error).toBeInstanceOf(RPCError);
            expect(error.exceptionName).toBe(name);
            expect(error.data).toMatchObject({ message, context });
        }
        expect(wire.calls).toHaveLength(1);
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
    });
}

const noteRow = {
    id: 72,
    model: LEAD,
    res_id: RECORD_ID,
    body: ["markup", "<p>Call next week</p>"],
};
const noteResult = { store_data: { "mail.message": [noteRow] }, message_id: noteRow.id };
for (const [label, route, makeIntent, result] of [
    [
        "Lost",
        LOST,
        () => {
            const params = {
                lead_ids: [41, 14],
                lost_reason_id: 3,
                lost_feedback: "Budget cut",
                context: { ...user.context, default_team_id: 11 },
            };
            return [
                { kind: "lost", params },
                { ...params, lead_ids: [14, 41] },
            ];
        },
        false,
    ],
    [
        "Note",
        NOTE,
        () => {
            const op = note({ ...user.context, mail_create_nosubscribe: true });
            return [op, op.params];
        },
        noteResult,
    ],
    [
        "Activity feedback",
        FEEDBACK,
        () => {
            const op = feedback([17]);
            return [op, op.params];
        },
        76,
    ],
]) {
    test(`${label} sends one guarded intent`, async () => {
        const wizard = "/web/dataset/call_kw/crm.lead.lost/web_save";
        const baseline =
            route === NOTE
                ? "/mail/message/post"
                : `/web/dataset/call_kw/${ACTIVITY}/action_feedback`;
        const wire = writesTo(route, wizard, baseline);
        const { crm } = await startReadyCrm();
        const [operation, expected] = makeIntent();
        const orm = makeCrmKeyedOrm(
            getService(ORM),
            { offlinePlugin: crm.offline },
            {
                crmOffline: crm,
                activityThread: operation.activityThread,
            }
        );
        const sending =
            route === FEEDBACK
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
    const lost = {
        kind: "lost",
        params: { lead_ids: [RECORD_ID, NEXT_ID], context: user.context },
    };
    for (const operation of [...notes, lost]) {
        const result = await crm.offline.submit(HANDLER, { ...operation, intake: "offline" });
        expect(result.refused).toBe(true);
        expect(result.error).toBeInstanceOf(OfflineUnavailableError);
        expect(result.error.message).toBe("Needs a connection.");
    }
    expect(await journal.list(crm.owner)).toEqual([]);
    expect(wire.calls).toHaveLength(0);
});

for (const [label, reply, outcome, acknowledged = false] of [
    ["Connection loss", (request) => request.disconnect(), "connection_lost"],
    [
        "HTTP 502",
        (request) => request.respond(new Response("Bad gateway", { status: 502 })),
        "connection_lost",
    ],
    ["Non-JSON reply", (request) => request.respond(new Response("No JSON")), "connection_lost"],
    [
        "HTTP 404",
        (request) => request.respond(new Response("Not found", { status: 404 })),
        "not_ready",
    ],
    [
        "Guard not ready",
        (request) => request.reject(`${GUARD_ERROR}OfflineGuardUnavailable`, "not_ready"),
        "not_ready",
        true,
    ],
    [
        "Registry changed",
        (request) => request.reject(`${GUARD_ERROR}OfflineGuardUnavailable`, "changed"),
        "changed",
        true,
    ],
]) {
    test(`${label} keeps the entry for a guarded resend`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, journal, report } = await startReadyCrm();
        const { offline, owner } = crm;
        const guardCode = ["not_ready", "changed"].includes(outcome) ? outcome : null;
        forbidLegacyQueue(offline);
        const context = { ...user.context, default_team_id: 11, pending_attachment_ids: [13] };
        const orm = makeCrmKeyedOrm(
            getService(ORM),
            { offlinePlugin: offline },
            { crmOffline: crm }
        );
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
        reply(initial);
        expect(await pending).toBeInstanceOf(CrmQueuedError);
        expect(await journal.listTraces(owner)).toMatchObject([
            {
                key: initial.params.offline.op,
                outcome,
                acknowledged,
            },
        ]);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            { key: initial.params.offline.op, state: "pending" },
        ]);
        await crm.refreshEntries(offline.keyedRevision());
        const status = crm.getStatus({ onCrmView: true });
        expect(status.pending).toBe(1);
        expect(String(status.guardUnavailable)).toBe(
            guardCode
                ? "The server can't receive offline changes yet. They will be sent when it can."
                : ""
        );
        if (guardCode) {
            await offline.revalidateKeyed(HANDLER);
            expect(offline.getKeyedReadiness(HANDLER)).toBe(null);
        }
        const connectionLost = outcome === "connection_lost";
        expect(offline.isOffline()).toBe(connectionLost);
        expect(crm.isDegraded()).toBe(connectionLost);
        await animationFrame();
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
        report.ready = true;
        if (guardCode === "changed") {
            report.registry_hash += "-updated";
        }
        if (guardCode) {
            const read = "/web/dataset/call_kw/crm.lead/web_read";
            onRpc(read, () => [{ id: RECORD_ID }]);
            expect(await rpc(read, leadCall("web_read", [[RECORD_ID]]).params)).toEqual([
                { id: RECORD_ID },
            ]);
            expect(offline.isOffline()).toBe(false);
        } else {
            await reconnect(offline);
        }
        const retry = await wire.at(1);
        expect(offline.getKeyedReadiness(HANDLER)).toMatchObject({ ready: true });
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
        await settle(offline, () =>
            retry.succeed({
                offline_applied: {
                    key: initial.params.offline.op,
                    res_ids: { [LEAD]: [RECORD_ID] },
                    withheld: false,
                },
            })
        );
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
    const pending = submitCrmOperation(crm, offline, edit(), { send: () => rpc(BASELINE) }).then(
        (answer) => {
            answered = true;
            return answer;
        }
    );
    const request = await wire.at(0);
    try {
        expect(request.params.kwargs).toEqual({
            context: user.context,
            specification: { name: {} },
        });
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
        retry.succeed({
            offline_applied: { key: firstKey, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false },
        });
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
    const { op: key, trace } = first.params.offline;
    let disconnectRecorded = false;
    patchWithCleanup(journal, {
        async noteTraceOutcome(owner, attempt, result) {
            const saved = await super.noteTraceOutcome(owner, attempt, result);
            if (attempt.span_id === trace.span_id && result.outcome === "connection_lost") {
                disconnectRecorded = saved;
            }
            return saved;
        },
    });
    first.disconnect();
    await waitUntil(() => disconnectRecorded, {
        message: "The superseded attempt's connection loss was not recorded",
    });
    const traces = await journal.listTraces(crm.owner);
    expect(traces.find(({ span_id }) => span_id === trace.span_id)).toMatchObject({
        key,
        outcome: "connection_lost",
        acknowledged: false,
    });
    expect(crm.isDegraded()).toBe(false);
    expect(await offline.keyedEntries(HANDLER)).toEqual([]);
});

test("A first receipt retires a save without returning record data", async () => {
    const wire = writesTo(SAVE);
    const { crm } = await startReadyCrm();
    const pending = submitCrmOperation(crm, crm.offline, edit());
    const request = await wire.at(0);
    request.succeed({
        offline_applied: {
            key: request.params.offline.op,
            res_ids: { [LEAD]: [RECORD_ID] },
            withheld: false,
        },
    });
    const answer = await pending;
    expect(answer).toEqual({ queued: true, entry: answer.entry });
    expect(answer.entry.key).toBe(request.params.offline.op);
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
});

for (const withheld of [false, true]) {
    test(
        withheld
            ? "A withheld create ID rejects the move"
            : "A create receipt supplies the move ID",
        async () => {
            const wire = writesTo(SAVE);
            const { crm } = await startReadyCrm();
            const { offline } = crm;
            const create = leadCall("web_save", [[], { name: "New lead" }]);
            const pending = offline.submit(HANDLER, create);
            const first = await wire.at(0);
            expect(first.params.kwargs).toEqual({ context: user.context, specification: {} });
            const key = first.params.offline.op;
            const move = leadCall("web_save", [[key], { stage_id: 4 }]);
            expect(await offline.submit(HANDLER, { ...move, dependency: key })).toEqual({
                queued: true,
            });
            first.succeed({
                offline_applied: {
                    key,
                    res_ids: { [LEAD]: withheld ? [] : [56] },
                    withheld,
                },
            });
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
        }
    );
}

test("Save and next does not treat the next lead as the created lead", () => {
    const params = leadCall("web_save", [[], { name: "New lead" }], {
        context: user.context,
        specification: { name: {} },
        next_id: NEXT_ID,
    });
    const value = crmOfflineOperations.prepare(params);
    const entry = { key: "saved-key", value, creates: true };
    expect(
        crmOfflineOperations.classify({ entry, result: [{ id: NEXT_ID, name: "Next lead" }] })
    ).toEqual({ state: "retired" });
    expect(
        crmOfflineOperations.classify({
            entry,
            result: {
                offline_applied: { key: entry.key, res_ids: { [LEAD]: [56] }, withheld: false },
            },
        })
    ).toEqual({ state: "retired", resId: 56 });
});

test("A waiting note keeps the native sender refusal but gives Chatter a safe error", async () => {
    const wire = writesTo(NOTE, "/mail/message/post");
    const { crm } = await startReadyCrm();
    let senderAnswer;
    patchWithCleanup(crm.offline, {
        async submit(handler, op) {
            const answer = await super.submit(handler, op);
            if (handler === HANDLER && op.kind === "message_post") {
                senderAnswer = answer;
            }
            return answer;
        },
    });
    const posting = crm.mail.doMessagePost(note().params).catch((error) => error);
    const attempt = await wire.at(0);
    const name = "werkzeug.exceptions.NotFound";
    const detail = "404 Not Found: The requested thread could not be found.";
    attempt.refuse(name, detail, { code: "NotFound", args: [] });
    const error = await posting;
    expect(senderAnswer).toMatchObject({ refused: true });
    const nativeError = senderAnswer.error;
    expect(nativeError).toBeInstanceOf(RPCError);
    expect(nativeError.exceptionName).toBe(name);
    expect(nativeError.message).toBe("404: Not Found");
    expect(nativeError.data.message).toBe(detail);
    expect(nativeError.data.context.offline_refusal.key).toBe(attempt.params.offline.op);
    expect(error).toBeInstanceOf(OfflineUnavailableError);
    expect(error.message).toBe(leadUnavailable);
    expect(error.exceptionName).toBe(undefined);
    expect(error.data).toBe(undefined);
    expect(error.cause).toBe(undefined);
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
    expect(wire.calls.map(({ url }) => url)).toEqual([NOTE]);
});

const leadUnavailable = "This lead is no longer available to you.";
const refused = "Odoo refused this change. Open the lead when you're connected to see why.";
const connected = "This change has to be made while connected.";
const serverError = "The server could not process this change.";
const create = () => leadCall("web_save", [[], { name: "New lead" }]);
const rejections = [
    ...[
        ["AccessError", "server_error", serverError],
        ["AccessDenied", "server_error", serverError],
        ["MissingError", "server_error", serverError],
        ["ValidationError", "refused", refused],
    ].map(([code, reason, copy]) => [
        `Create refused with ${code}`,
        create,
        SAVE,
        `odoo.exceptions.${code}`,
        "Private server detail",
        reason,
        copy,
    ]),
    [
        "Missing lead",
        edit,
        SAVE,
        "odoo.exceptions.MissingError",
        "Private lead name",
        "lead_unavailable",
        leadUnavailable,
    ],
    [
        "Hidden lead",
        edit,
        SAVE,
        "odoo.exceptions.AccessError",
        "Private lead name",
        "lead_unavailable",
        leadUnavailable,
    ],
    [
        "Missing note thread",
        note,
        NOTE,
        "werkzeug.exceptions.NotFound",
        "Private lead name",
        "lead_unavailable",
        leadUnavailable,
    ],
    [
        "Missing activity",
        feedback,
        FEEDBACK,
        "odoo.exceptions.MissingError",
        "Private activity name",
        "activity_unavailable",
        "This activity is no longer available to you.",
    ],
    [
        "Hidden activity",
        feedback,
        FEEDBACK,
        "odoo.exceptions.AccessError",
        "Private activity name",
        "activity_unavailable",
        "This activity is no longer available to you.",
    ],
    [
        "Activity done elsewhere",
        feedback,
        FEEDBACK,
        null,
        false,
        "activity_already_done",
        "This activity was already marked done. Your note was not added.",
    ],
    [
        "Business refusal",
        edit,
        SAVE,
        "odoo.exceptions.UserError",
        "Private lead name",
        "refused",
        refused,
    ],
    [
        "Business redirect",
        edit,
        SAVE,
        "odoo.exceptions.RedirectWarning",
        "Private lead name",
        "refused",
        refused,
    ],
    [
        "Invalid values",
        edit,
        SAVE,
        "odoo.exceptions.ValidationError",
        "Private lead name",
        "refused",
        refused,
    ],
    [
        "Durable subclass",
        edit,
        SAVE,
        "odoo.addons.crm.tests.CustomValidationError",
        "Private lead name",
        "refused",
        refused,
    ],
    [
        "State changed",
        () =>
            leadCall(
                "action_set_won_rainbowman",
                [[RECORD_ID]],
                { context: user.context },
                "call_button"
            ),
        WON,
        `${GUARD_ERROR}OfflineOperationRefused`,
        "state",
        "state",
        "This lead has changed, so this action no longer applies.",
    ],
    [
        "Onchange required",
        edit,
        SAVE,
        `${GUARD_ERROR}OfflineOperationRefused`,
        "onchange",
        "onchange",
        connected,
    ],
    [
        "Unsafe path",
        edit,
        SAVE,
        `${GUARD_ERROR}OfflineOperationRefused`,
        "unsafe",
        "unsafe",
        connected,
    ],
    [
        "Mismatched request",
        edit,
        SAVE,
        `${GUARD_ERROR}OfflineOperationRefused`,
        "mismatch",
        "mismatch",
        "This change could not be matched with the one already recorded.",
    ],
    ...["invalid", "unsupported"].map((code) => [
        `Permanently ${code} request`,
        edit,
        SAVE,
        `${GUARD_ERROR}OfflineOperationRefused`,
        code,
        code,
        "The server could not process this change.",
    ]),
];

for (const [label, makeOp, url, error, payload, reason, copy] of rejections) {
    test(`${label} keeps only safe review data`, async () => {
        const wire = writesTo(url);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        const op = makeOp();
        expect(await offline.submit(HANDLER, { ...op, intake: "offline" })).toEqual({
            queued: true,
        });
        const request = await wire.at(0);
        const [pending] = await offline.keyedEntries(HANDLER);
        const creating = makeOp === create;
        expect(crmOfflineOperations.describe(pending).leadId).toBe(
            creating ? undefined : RECORD_ID
        );
        await settle(offline, () => {
            if (error) {
                const code =
                    error === `${GUARD_ERROR}OfflineOperationRefused`
                        ? payload
                        : error.endsWith(".CustomValidationError")
                        ? "ValidationError"
                        : error.split(".").at(-1);
                const guardError = error === `${GUARD_ERROR}OfflineOperationRefused`;
                request.refuse(error, payload, {
                    code,
                    ...(!guardError && { args: [] }),
                    ...(creating && { context: { crm_offline_rejection: "business" } }),
                });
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
            ...crmOfflineOperations.describe(pending),
            state: "rejected",
            reason,
            leadId: undefined,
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
            key: String(seq),
            name: HANDLER,
            seq,
            value,
            reason,
            state: "rejected",
            time: Date.now(),
            route: crmOfflineOperations.project(value),
        };
    };
    const ownNote = { ...note(), noteText: "Own <note>\nFollow up" };
    ownNote.params.post_data.body =
        '<p>Own &lt;note&gt;</p><a href="/odoo/crm/98765">Follow up</a>';
    const lostLead = newEntry(1, ownNote, "lead_unavailable");
    const otherCompanyNote = {
        ...note({ ...user.context, allowed_company_ids: [98765] }),
        noteText: "Call next week",
    };
    const otherCompany = newEntry(2, otherCompanyNote, "lead_unavailable");
    const lostActivity = newEntry(21, feedback(), "activity_unavailable");
    const entries = [
        lostLead,
        otherCompany,
        ...Array.from({ length: 18 }, (_, i) => ({
            ...otherCompany,
            key: String(i + 3),
            seq: i + 3,
        })),
        lostActivity,
    ];
    const revision = offline.keyedRevision() + 1;
    const payloadReads = [];
    patchWithCleanup(offline, {
        keyedProjection: async () => ({
            reset: true,
            revision,
            entries: entries.map(({ value, ...entry }) => entry),
        }),
        keyedReviewKeys: async (name, after, limit) =>
            entries
                .filter((entry) => entry.name === name && entry.seq > after)
                .slice(0, limit)
                .map(({ key }) => key),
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
        expect(offline.isOffline()).toBe(false);
        expect(crm.isDegraded()).toBe(false);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "pending" }]);
        expect(await journal.listTraces(crm.owner)).toMatchObject([
            { key, outcome: "server_error", acknowledged: true },
        ]);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);

        expect(await offline.revalidateKeyed(HANDLER)).toMatchObject({ ready: true });
        const resend = await wire.at(1);
        expect(resend.params.offline).toMatchObject({ op: key, resend: true });
        await settle(offline, () =>
            resend.succeed({
                offline_applied: {
                    key,
                    res_ids: { [LEAD]: [RECORD_ID] },
                    withheld: false,
                },
            })
        );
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
        await settle(offline, () =>
            resend.succeed({
                offline_applied: {
                    key,
                    res_ids: { [LEAD]: [RECORD_ID] },
                    withheld: false,
                },
            })
        );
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
        expect(await offline.submit(HANDLER, { ...move, dependency: key })).toEqual({
            queued: true,
        });
        expect(await offline.submit(HANDLER, leadCall("action_archive", [[NEXT_ID]]))).toEqual({
            queued: true,
        });
        const [, dependent, independent] = await offline.keyedEntries(HANDLER);
        expect(wire.calls).toHaveLength(1);
        await settle(offline, first.disconnect);
        expect(await sending).toEqual({ queued: true });
        expect(offline.isOffline()).toBe(true);

        if (code === "unsafe") {
            report.unsafe_paths = ["crm.lead.web_save"];
        } else {
            report.onchange_fields = ["name"];
        }
        await reconnect(offline);
        const retry = await wire.at(1);
        expect(retry.params.args).toEqual(first.params.args);
        expect(retry.params.offline).toMatchObject({
            op: key,
            journal: journalId,
            seq: 1,
            resend: true,
        });
        await settle(offline, () =>
            retry.refuse(`${GUARD_ERROR}OfflineOperationRefused`, code, {
                replay: true,
                context: { crm_offline_settled: true },
            })
        );
        const tail = await wire.at(2);
        expect(tail.params.args).toEqual([[NEXT_ID]]);
        expect(tail.params.offline).toMatchObject({
            op: independent.key,
            journal: journalId,
            seq: 3,
            settled: 1,
            resend: false,
        });
        await settle(offline, () => tail.succeed(null));
        const [unavailable] = await offline.keyedEntries(HANDLER);
        expect(unavailable).toMatchObject({
            key: dependent.key,
            state: "rejected",
            reason: "create_withheld",
        });
        expect(unavailable.value.request.params.args).toEqual(move.params.args);
        expect(await offline.keyedEntries(HANDLER)).toHaveLength(1);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect((await offline.retryKeyed(HANDLER, dependent.key)).refused).toBe(true);
        expect(await journal.listTraces(crm.owner)).toMatchObject([
            { key, outcome: "connection_lost", acknowledged: false },
            { key, outcome: "policy_settled", acknowledged: true },
            { key: independent.key, outcome: "retired", acknowledged: true },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE, archive]);
    });
}

for (const [code, copy, retryable] of [
    ["unsafe", connected, true],
    ["mismatch", "This change could not be matched with the one already recorded.", false],
    ["invalid", "The server could not process this change.", false],
]) {
    test(`A recorded ${code} head does not hold back a later independent change`, async () => {
        const archive = `${GUARD}/call_kw/${LEAD}/action_archive`;
        const wire = writesTo(SAVE, archive, BASELINE);
        const { crm, journal } = await startReadyCrm();
        const { offline } = crm;
        expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({
            queued: true,
        });
        const head = await wire.at(0);
        const key = head.params.offline.op;
        const next = leadCall("action_archive", [[NEXT_ID]]);
        expect(await offline.submit(HANDLER, { ...next, intake: "offline" })).toEqual({
            queued: true,
        });

        await settle(offline, () => head.refuse(`${GUARD_ERROR}OfflineOperationRefused`, code));
        const tail = await wire.at(1);
        expect(tail.params.offline).toMatchObject({ seq: 2, settled: 0, resend: false });
        expect(tail.params.offline.op).not.toBe(key);
        await settle(offline, () => tail.succeed(null));
        const entries = await offline.keyedEntries(HANDLER);
        expect(entries).toMatchObject([{ key, state: "rejected", reason: code }]);
        expect(crmOfflineOperations.canRetry(entries[0])).toBe(retryable);
        expect(String(crmOfflineOperations.reason(code))).toBe(copy);
        expect(await journal.listTraces(crm.owner)).toMatchObject([
            { outcome: code, acknowledged: true },
            { outcome: "retired", acknowledged: true },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, archive]);
    });
}

for (const [label, name, reason, copy] of [
    [
        "Session expired",
        "odoo.http.session.SessionExpiredException",
        "session_expired",
        "Sign in again to send your changes.",
    ],
    [
        "Identity check",
        "odoo.http.session.CheckIdentityException",
        "check_identity",
        "Confirm your identity to send your changes.",
    ],
    [
        "Owner mismatch",
        `${GUARD_ERROR}OfflineOwnerMismatch`,
        "owner_mismatch",
        "Sign in as yourself to send these changes.",
    ],
]) {
    test(`${label} pauses work without an unkeyed retry`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const endsPage = reason === "session_expired";
        const ownerMismatch = reason === "owner_mismatch";
        const { crm, journal, database, scope } = await startReadyCrm({
            freshPage: endsPage || ownerMismatch,
        });
        const { offline, owner } = crm;
        const message = "Sign in again to send your changes";
        const guidance = endsPage ? "Reconnectez-vous pour envoyer vos modifications" : copy;
        if (endsPage) {
            patchTranslations({ crm: { [message]: guidance } });
        }
        await mountWithCleanup(CrmOfflineStatus, { componentEnv: { crmOffline: crm } });
        expect(crm.ownerActive).toBe(true);
        expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({
            queued: true,
        });
        const request = await wire.at(0);
        const laterName = "Later edit";
        const later = edit(laterName);
        expect(await offline.submit(HANDLER, { ...later, intake: "offline" })).toEqual({
            queued: true,
        });
        const entries = await journal.list(owner);
        if (endsPage) {
            expect(entries).toMatchObject([
                { key: request.params.offline.op, seq: 1, state: "pending" },
                { seq: 2, state: "pending" },
            ]);
        }
        const expected = [
            { key: request.params.offline.op, state: "paused", reason },
            endsPage
                ? { key: entries[1].key, state: "paused", reason }
                : { key: entries[1].key, state: "pending" },
        ];
        const signIn = endsPage && scope.navigateAfterOfflineSignOut(message);
        const responseId = ownerMismatch ? request.id : null;
        await settle(offline, () => request.reject(name, "Sign in", { responseId }));
        let traces;
        if (endsPage) {
            await waitUntil(() => !crm.ownerActive);
            await signIn;
            const login = new URL(mockLocation.href);
            expect(login.pathname).toBe("/web/login");
            expect([...login.searchParams]).toEqual([
                ["db", owner.db],
                ["message", message],
            ]);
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
        if (ownerMismatch) {
            const read = "/web/dataset/call_kw/crm.lead/web_read";
            onRpc(read, () => [{ id: RECORD_ID }]);
            const hold = await journal.senderHold(owner);
            expect(hold.reason).toBe("owner_mismatch");
            expect(await rpc(read, leadCall("web_read", [[RECORD_ID]]).params)).toEqual([
                { id: RECORD_ID },
            ]);
            expect(await offline.revalidateKeyed(HANDLER)).toBe(null);
            expect(await journal.senderHold(owner)).toEqual(hold);
            expect(await journal.list(owner)).toMatchObject(expected);
            expect(status).toHaveText(guidance);
            expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
        } else if (!endsPage) {
            const readiness = await crm.resumeAfterIdentityCheck();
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
            request.succeed({
                offline_applied: { key: "another-key", res_ids: {}, withheld: false },
            });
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
        const answer = await submitCrmOperation(crm, offline, op, {
            send: () => rpc(BASELINE, op.params),
        });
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
    const legacy = await journal.intake(
        owner,
        {
            value: { ...crmOfflineOperations.prepare(malformed), name: HANDLER, intake: "online" },
        },
        { assured: true }
    );
    await journal.startTrace(owner, legacy.key);
    expect(await offline.submit(HANDLER, { ...later, intake: "offline" })).toEqual({
        queued: true,
    });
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

const saveReceipt = (key, resIds) => ({
    offline_applied: { key, res_ids: resIds, withheld: false },
});
for (const [label, reply, makeOperation = edit, url = SAVE] of [
    ["Parsed reply with no result or error", (request) => request.reply({})],
    ["Null JSON-RPC body", (request) => request.respond(new Response("null", { status: 200 }))],
    [
        "Reply with both a result and an error",
        (request) =>
            request.reply({
                result: [{ id: RECORD_ID, name: "Renewal" }],
                error: null,
            }),
    ],
    ...[
        ["absent", () => undefined],
        ["non-numeric", String],
        ["foreign", (id) => id + 1],
    ].map(([label, responseId]) => [
        `Save result with reply ID: ${label}`,
        (request) =>
            request.reply({
                id: responseId(request.id),
                result: [{ id: RECORD_ID, name: "Renewal" }],
            }),
    ]),
    [
        "Fenced stale refusal with a foreign reply ID",
        (request, key) =>
            request.reject(`${GUARD_ERROR}OfflineOperationRefused`, "stale", {
                responseId: request.id + 1,
                context: { offline_refusal: { key, code: "stale", replay: false } },
            }),
    ],
    [
        "Receipt for another key",
        (request) =>
            request.succeed(
                saveReceipt("89b21906-a49a-4d56-83f7-21c2a3eda448", { [LEAD]: [RECORD_ID] })
            ),
    ],
    [
        "Receipt for another lead",
        (request, key) => request.succeed(saveReceipt(key, { [LEAD]: [NEXT_ID] })),
    ],
    [
        "Receipt with malformed IDs",
        (request, key) => request.succeed(saveReceipt(key, { [LEAD]: RECORD_ID })),
    ],
    [
        "Receipt mixed with another result",
        (request, key) =>
            request.succeed({
                ...saveReceipt(key, { [LEAD]: [RECORD_ID] }),
                message_id: 11,
            }),
    ],
    [
        "Policy settlement without keyed proof",
        (request) =>
            request.reject(`${GUARD_ERROR}OfflineOperationRefused`, "unsafe", {
                context: { crm_offline_settled: true },
            }),
    ],
    [
        "Fenced refusal with the wrong outer code",
        (request, key) =>
            request.reply({
                error: {
                    code: 200,
                    message: "Odoo Server Error",
                    data: {
                        name: `${GUARD_ERROR}OfflineOperationRefused`,
                        arguments: ["stale"],
                        context: { offline_refusal: { key, code: "stale", replay: false } },
                    },
                },
            }),
    ],
    [
        "Save result for another lead",
        (request) => request.succeed([{ id: NEXT_ID, name: "Another lead" }]),
    ],
    ["Save result without requested fields", (request) => request.succeed([{ id: RECORD_ID }])],
    ["Unexpected error", (request) => request.reject("builtins.RuntimeError", "Private lead name")],
    [
        "Unproven unsupported refusal",
        (request) => request.reject(`${GUARD_ERROR}OfflineOperationRefused`, "unsupported"),
    ],
    [
        "Unproven business refusal",
        (request) => request.reject("odoo.exceptions.ValidationError", "Private lead name"),
    ],
    [
        "Business refusal for another key",
        (request) =>
            request.reject("odoo.exceptions.ValidationError", "Private lead name", {
                context: {
                    offline_refusal: {
                        key: "89b21906-a49a-4d56-83f7-21c2a3eda448",
                        code: "ValidationError",
                        replay: false,
                    },
                },
            }),
    ],
    [
        "Note result without a message ID",
        (request) => request.succeed({ store_data: {} }),
        note,
        NOTE,
    ],
    ...[
        ["empty store data", {}],
        ["another message ID", { "mail.message": [{ ...noteRow, id: noteRow.id + 1 }] }],
        ["another lead's message", { "mail.message": [{ ...noteRow, res_id: RECORD_ID + 1 }] }],
    ].map(([label, store_data]) => [
        `Note result with ${label}`,
        (request) => request.succeed({ ...noteResult, store_data }),
        note,
        NOTE,
    ]),
]) {
    test(`${label} leaves work pending for a same-key resend`, async () => {
        const baseline = url === NOTE ? "/mail/message/post" : BASELINE;
        const wire = writesTo(url, baseline);
        const { crm, journal } = await startReadyCrm();
        const { offline, owner } = crm;
        forbidLegacyQueue(offline);
        const operation = makeOperation();
        const sending = submitCrmOperation(crm, offline, operation, {
            send: () => rpc(baseline, operation.params),
        });
        const request = await wire.at(0);
        const key = request.params.offline.op;
        expect(request.params).toEqual({ ...operation.params, offline: request.params.offline });
        reply(request, key);
        expect(await sending).toMatchObject({ queued: true, entry: { key } });
        expect(offline.isOffline()).toBe(false);
        expect(crm.isDegraded()).toBe(false);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "pending" }]);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect(await offline.discardKeyed(HANDLER, key)).toBe(false);
        expect(wire.calls.map(({ url }) => url)).toEqual([url]);

        await reconnect(offline, { interrupt: true });
        const resend = await wire.at(1);
        expect(offline.getKeyedReadiness(HANDLER)).toMatchObject({ ready: true });
        expect(resend.params.offline).toMatchObject({ op: key, resend: true });
        if (url === SAVE) {
            expect(resend.params.args).toEqual(request.params.args);
            expect(resend.params.kwargs).toEqual({ context: user.context, specification: {} });
        } else {
            expect(resend.params).toEqual({ ...operation.params, offline: resend.params.offline });
        }
        await settle(offline, () =>
            resend.succeed(url === NOTE ? noteResult : [{ id: RECORD_ID }])
        );
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(await journal.listTraces(owner)).toMatchObject([
            { key, span_id: request.params.offline.trace.span_id },
            {
                key,
                span_id: resend.params.offline.trace.span_id,
                outcome: "retired",
                acknowledged: true,
            },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([url, url]);
        expect.verifySteps([]);
    });
}

for (const [label, phone, replay] of [
    ["First protected unlink refusal exposes only the safe reason", true, false],
    ["Replayed unlink refusal stays safe in Review", true, true],
    ["Baseline unlink refusal preserves the native error", false, false],
]) {
    test(label, async () => {
        const guarded = `${GUARD}/call_kw/${LEAD}/web_unlink`;
        const baseline = `/web/dataset/call_kw/${LEAD}/web_unlink`;
        const url = phone ? guarded : baseline;
        const wire = writesTo(guarded, baseline);
        const { crm } = await startReadyCrm({ phone });
        const { offline } = crm;
        const orm = makeCrmKeyedOrm(
            getService(ORM),
            { offlinePlugin: offline },
            { crmOffline: crm }
        );
        const sending = orm.call(LEAD, "web_unlink", [[RECORD_ID]]).catch((error) => error);
        const first = await wire.at(0);
        expect(first.params).toMatchObject({
            model: LEAD,
            method: "web_unlink",
            args: [[RECORD_ID]],
        });
        if (replay) {
            const key = first.params.offline.op;
            first.disconnect();
            expect(await sending).toBe(true);
            await waitUntil(() => offline.isOffline());
            await reconnect(offline);
            const resend = await wire.at(1);
            expect(resend.params.offline).toMatchObject({ op: key, resend: true });
            await settle(offline, () =>
                resend.refuse("odoo.exceptions.ValidationError", "", {
                    code: "ValidationError",
                    replay: true,
                })
            );
            const [entry] = await offline.keyedEntries(HANDLER);
            expect(entry).toMatchObject({
                key,
                state: "rejected",
                reason: "refused",
                retryable: true,
            });
            expect(crmOfflineOperations.describe(entry).leadId).toBe(undefined);
            expect(String(crmOfflineOperations.reason(entry.reason))).toBe(refused);
        } else {
            const name = "odoo.addons.web.models.models.UnlinkBlockedError";
            const message =
                "The operation cannot be completed: this record is used by Calendar Event";
            const context = {
                archivable: true,
                model_name: "Calendar Event",
                res_model: LEAD,
                res_ids: [RECORD_ID],
                blocked_ids: [RECORD_ID],
            };
            if (phone) {
                first.refuse(name, message, { code: "ValidationError", context });
                const error = await sending;
                expect(error).toBeInstanceOf(OfflineUnavailableError);
                expect(error.message).toBe(refused);
                expect(error.exceptionName).toBe(undefined);
                expect(error.data).toBe(undefined);
                expect(error.cause).toBe(undefined);
            } else {
                first.reject(name, message, { context });
                const error = await sending;
                expect(error).toBeInstanceOf(RPCError);
                expect(error.exceptionName).toBe(name);
                expect(error.code).toBe(0);
                expect(error.message).toBe("Odoo Server Error");
                expect(error.data).toMatchObject({ name, message, arguments: [message], context });
            }
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        }
        expect(wire.calls.map(({ url }) => url)).toEqual(replay ? [url, url] : [url]);
    });
}

for (const [method, result] of [
    ["web_save", undefined],
    ["web_save_multi", undefined],
    ["web_unlink", true],
    ["action_archive", false],
    ["action_unarchive", false],
]) {
    test(`Queued ${method} consumes the accepted entry`, async () => {
        const accepted = Promise.withResolvers();
        const received = Promise.withResolvers();
        const model = {
            offlinePlugin: {
                submit(name, op) {
                    expect(name).toBe(HANDLER);
                    received.resolve(op);
                    return accepted.promise.then((entry) => {
                        op.onQueued(entry);
                        return { queued: true };
                    });
                },
            },
        };
        const crm = {
            isDegraded: () => true,
            getWriteDecision: () => ({ status: "protected_write" }),
        };
        const baselineCalls = [];
        const orm = makeCrmKeyedOrm({ rpc: (...args) => baselineCalls.push(args) }, model, {
            crmOffline: crm,
        });
        const values = method === "web_save_multi" ? [{ stage_id: 4 }] : { stage_id: 4 };
        const op = leadCall(
            method,
            method.startsWith("web_save") ? [[RECORD_ID], values] : [[RECORD_ID]]
        );
        const sending = orm
            .rpc(`/web/dataset/call_kw/${LEAD}/${method}`, op.params)
            .catch((error) => {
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

for (const mismatch of [
    null,
    "values",
    "context",
    "epoch",
    "owner",
    "companies",
    "state",
    "record",
]) {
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
                    const prepared = crmOfflineOperations.prepare(op);
                    op.onPrepared(prepared);
                    entry = {
                        ...owner,
                        key: "accepted",
                        state: "pending",
                        value: structuredClone(prepared),
                    };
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
        const answer = await orm
            .webSave(LEAD, [RECORD_ID], values, {
                context: { pending_attachment_ids: [13] },
                specification: { name: {} },
            })
            .catch((error) => error);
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
        const kwargs = {
            context: { ...user.context, default_team_id: 4 },
            specification: { name: {} },
        };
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
            expect(error.message).toBe(
                "The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online."
            );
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
    patchWithCleanup(assurance, {
        get unsafe_paths() {
            return unsafePaths();
        },
    });
    patchWithCleanup(crm.state.intakeReadiness, {
        get unsafe_paths() {
            return unsafePaths();
        },
    });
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
        params: {
            lead_ids: [RECORD_ID],
            lost_reason_id: false,
            lost_feedback: "Closing note",
            context: user.context,
        },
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
    expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({
        queued: true,
    });
    const request = await wire.at(0);
    await settle(offline, () =>
        request.refuse("odoo.exceptions.ValidationError", "Cannot save", {
            code: "ValidationError",
        })
    );
    const [original] = await journal.list(owner);
    expect(original).toMatchObject({
        key: request.params.offline.op,
        state: "rejected",
        reason: "refused",
        retryable: true,
    });
    offline.setOffline(true);
    expect(await offline.submit(HANDLER, edit("Later change"))).toEqual({ queued: true });
    const answers = await Promise.all([
        offline.retryKeyed(HANDLER, original.key),
        offline.retryKeyed(HANDLER, original.key),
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
    await expect(
        orm.webSave(LEAD, [RECORD_ID], { name: "Renewal" }, { specification: { name: {} } })
    ).rejects.toThrow("Change this from the lead while you're offline.");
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

async function mountContactForm({ phone = true, readPartner, partnerSync = true } = {}) {
    onRpc(LEAD, "web_read", () => [
        {
            ...structuredClone(contact),
            partner_email_update: partnerSync,
            partner_phone_update: partnerSync,
        },
    ]);
    onRpc("res.partner", "read", ({ args, kwargs }) => {
        if (args[0].includes(partner.id)) {
            return readPartner
                ? readPartner(args, kwargs)
                : [
                      {
                          id: partner.id,
                          ...Object.fromEntries(args[1].map((field) => [field, partner[field]])),
                      },
                  ];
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

test("Peer cache revocation replaces an interrupted reconnect and reopens the mounted form", async () => {
    const { crm, model } = await mountContactForm();
    const { offline } = crm;
    const entered = Promise.withResolvers();
    const oldRead = Promise.withResolvers();
    after(() => oldRead.resolve());
    let checks = 0;
    patchWithCleanup(crm, {
        async refreshSavedLeads(...args) {
            if (++checks === 1) {
                entered.resolve();
                await oldRead.promise;
            }
            return super.refreshSavedLeads(...args);
        },
    });
    const updated = { ...contact, name: "Reopened after peer replay", active: true };
    onRpc(LEAD, "web_read", () => [updated]);
    patchWithCleanup(crm.orm, { search: async (_model, [[, , ids]]) => ids });
    const checking = offline.revalidateKeyed(HANDLER, { replace: true });
    await entered.promise;
    expect(model.crmFormState.helper.reason).toBe("held_read");
    crm.onPeerRPCCacheRevocation();
    await waitUntil(() => model.root.data.name === updated.name);
    expect(crm.state.savedScopeBlocked).toBe(false);
    expect(model.crmFormState.helper).toBe(null);
    oldRead.resolve();
    expect(await checking).toBe(null);
    expect(model.root.data.name).toBe(updated.name);
});

test("Quick Back keeps the authorized lead snapshot without repainting the retired form", async () => {
    const { crm, model } = await mountContactForm();
    const store = await crm.getStore();
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const stored = Promise.withResolvers();
    after(() => release.resolve());
    const next = { ...contact, id: NEXT_ID, name: "Pier" };
    onRpc(LEAD, "web_read", ({ args: [[id]] }) => [id === NEXT_ID ? next : contact]);
    patchWithCleanup(store, {
        async saveLead(id, data, options) {
            if (id !== NEXT_ID) {
                return super.saveLead(id, data, options);
            }
            entered.resolve();
            await release.promise;
            const saved = await super.saveLead(id, data, options);
            stored.resolve(saved);
            return saved;
        },
    });
    patchWithCleanup(model.hooks, {
        onRootLoaded(root) {
            if (root.resId === NEXT_ID) {
                crm.beginLoad("view");
            }
            return super.onRootLoaded(root);
        },
    });

    await model.load({ resId: NEXT_ID });
    expect(model.root.data.name).toBe("Pier");
    expect(await store.getLead(NEXT_ID)).toBe(undefined);
    const token = model.crmFormLoad.token;
    await model.load({ resId: RECORD_ID });
    await entered.promise;
    expect(crm.isLoadCurrent(token)).toBe(false);
    release.resolve();

    expect(await stored.promise).toBe(true);
    expect((await store.getLead(NEXT_ID)).data.records).toEqual([next]);
    expect(model.root.data.name).toBe("Harbor");
});

for (const fence of [
    "retired load",
    "settled load",
    "read revision",
    "access version",
    "newer response",
]) {
    test(`Lead capture honors the ${fence} fence`, async () => {
        const { crm } = await startReadyCrm();
        const store = await crm.getStore();
        const token = crm.beginLoad();
        const access = await token.access;
        const old = { specification: { name: {} }, records: [{ id: RECORD_ID, name: "Harbor" }] };
        const newer = { ...old, records: [{ id: RECORD_ID, name: "Pier" }] };
        const entered = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(() => release.resolve());
        patchWithCleanup(store, {
            async saveLead(id, data, options) {
                if (options.savedAt === 1) {
                    entered.resolve();
                    await release.promise;
                }
                return super.saveLead(id, data, options);
            },
        });
        if (fence === "retired load") {
            crm.beginLoad();
        }
        const capture = crm.capture("saveLead", [RECORD_ID, old], token, 1);
        if (fence !== "retired load") {
            await entered.promise;
            if (fence === "settled load") {
                crm.retireLoad(token);
            } else if (fence === "read revision") {
                crm.invalidateReads();
            } else if (fence === "access version") {
                await store.clearReadData({
                    allCompanies: true,
                    nextAccessVersion: "next-version",
                });
            } else {
                await store.saveLead(RECORD_ID, newer, {
                    accessVersion: access.version,
                    savedAt: 2,
                });
            }
            release.resolve();
        }
        expect(await capture).toBe(false);
        expect((await store.getLead(RECORD_ID))?.data).toEqual(
            fence === "newer response" ? newer : undefined
        );
    });
}

for (const missing of [false, true]) {
    test(`Reconnect refreshes a mounted form only from a current network read (${
        missing ? "missing" : "authorized"
    })`, async () => {
        const nameInput = '.o_field_widget[name="name"] input';
        onRpc(LEAD, "web_read", () => [{ id: RECORD_ID, name: "Harbor", display_name: "Harbor" }]);
        let view;
        let displayName;
        const { crm, report } = await startReadyCrm({
            phone: false,
            async mount() {
                view = await mountView({
                    type: "form",
                    resModel: LEAD,
                    resId: RECORD_ID,
                    arch: '<form js_class="crm_form"><field name="name"/></form>',
                    config: {
                        cache: false,
                        setDisplayName: (value) => {
                            displayName = value;
                        },
                    },
                });
            },
        });
        const { model } = findComponent(
            view,
            (component) => component.model?.root?.resModel === LEAD
        );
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
        report.access_signature = "c3".repeat(32);
        expect(await crm.offline.revalidateKeyed(HANDLER)).toMatchObject({ ready: true });
        await waitUntil(() => reads > 0);
        expect(crm.isLoadCurrent(previous.token)).toBe(false);
        previous.onSource({ source: "disk", savedAt: Date.now() });
        expect(previous.source.source).toBe("network");
        await waitFor(".o_crm_offline_helper");
        expect(nameInput).toHaveCount(0);
        expect(displayName).toBe("");
        model.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
        read.resolve(
            missing ? [] : [{ id: RECORD_ID, name: "Harbor West", display_name: "Harbor West" }]
        );
        await model.mutex.getUnlockedDef();
        expect(reads).toBe(1);
        if (missing) {
            await waitFor(
                '.o_crm_offline_helper p:text("This lead is no longer available to you.")'
            );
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

test("Two mounted CRM forms do not pass a retired reload back and forth", async () => {
    const { crm, model: first } = await mountContactForm({ phone: false });
    const older = Promise.withResolvers();
    const current = Promise.withResolvers();
    after(() => {
        older.resolve([]);
        current.resolve([]);
    });
    const reads = [];
    onRpc(LEAD, "web_read", ({ args: [[id]] }) => {
        reads.push(id);
        if (id === RECORD_ID) {
            return older.promise;
        }
        return reads.length === 2 ? [{ id, name: "Current lead" }] : current.promise;
    });
    crm.env.bus.trigger("CRM_OFFLINE:REVALIDATED", { onlineBoot: true });
    await waitUntil(() => reads.length === 1);
    const view = await mountView({
        type: "form",
        resModel: LEAD,
        resId: NEXT_ID,
        arch: '<form js_class="crm_form"><field name="name"/></form>',
        config: { cache: false },
    });
    const { model: second } = findComponent(
        view,
        (component) => component.model?.root?.resModel === LEAD
    );
    expect(first.crmIsActive()).toBe(false);
    expect(second.crmIsActive()).toBe(true);
    crm.env.bus.trigger("CRM_OFFLINE:REVALIDATED", { onlineBoot: true });
    await waitUntil(() => reads.length === 3);
    older.resolve([{ id: RECORD_ID, name: "Retired reply" }]);
    current.resolve([{ id: NEXT_ID, name: "Current replacement" }]);
    await Promise.all([first.mutex.getUnlockedDef(), second.mutex.getUnlockedDef()]);
    await animationFrame();
    expect(reads).toEqual([RECORD_ID, NEXT_ID, NEXT_ID]);
    expect(first.root.data.name).toBe(contact.name);
    expect(second.root.data.name).toBe("Current replacement");
    expect(crm.isLoadCurrent(second.crmFormLoad.token)).toBe(true);
});

for (const [response, relatedCode] of [
    ["a receipt"],
    ["a MissingError resend"],
    ["a related MissingError resend", "MissingError"],
    ["a related AccessError resend", "AccessError"],
]) {
    test(`The native sender updates a mounted form after ${response}`, async () => {
        const wire = writesTo(SAVE);
        let name = "Harbor";
        let displayName;
        onRpc(LEAD, "search", () => [RECORD_ID]);
        onRpc(LEAD, "web_read", () => [
            { id: RECORD_ID, name, display_name: name, phone: "5550101" },
        ]);
        const { crm } = await startReadyCrm({
            mount: () =>
                mountView({
                    type: "form",
                    resModel: LEAD,
                    resId: RECORD_ID,
                    arch: '<form js_class="crm_form"><field name="name"/><field name="phone"/></form>',
                    config: {
                        cache: false,
                        setDisplayName: (value) => {
                            displayName = value;
                        },
                    },
                }),
        });
        const { offline } = crm;
        const phone = '.o_field_widget[name="phone"] input';
        expect(displayName).toBe("Harbor");
        expect(phone).toHaveValue("5550101");
        const sending = offline.submit(HANDLER, edit("Harbor West"));
        const first = await wire.at(0);
        const { op: key } = first.params.offline;
        if (response === "a receipt") {
            name = "Harbor West";
            first.succeed(saveReceipt(key, { [LEAD]: [RECORD_ID] }));
            expect(await sending).toMatchObject({ queued: true });
            const nameInput = '.o_field_widget[name="name"] input';
            await waitUntil(
                () => displayName === name && document.querySelector(nameInput)?.value === name
            );
            expect(nameInput).toHaveValue(name);
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        } else {
            first.disconnect();
            expect(await sending).toMatchObject({ queued: true });
            await reconnect(offline);
            const resend = await wire.at(1);
            expect(resend.params.offline).toMatchObject({ op: key, resend: true });
            const helper = ".o_crm_offline_helper";
            if (relatedCode) {
                await settle(offline, () =>
                    resend.refuse(`odoo.exceptions.${relatedCode}`, "", {
                        code: relatedCode,
                        replay: true,
                        args: [],
                        context: { crm_offline_rejection: "business" },
                    })
                );
                expect(await offline.keyedEntries(HANDLER)).toMatchObject([
                    { key, state: "rejected", reason: "refused" },
                ]);
                expect(String(crmOfflineOperations.reason("refused"))).toBe(refused);
                expect(helper).toHaveCount(0);
                expect(crm.isLeadRevoked(RECORD_ID)).toBe(false);
                expect(phone).toHaveValue("5550101");
                return;
            }
            resend.refuse("odoo.exceptions.MissingError", "", { code: "MissingError", args: [] });
            await waitFor(`${helper} p:text('This lead is no longer available to you.')`);
            expect(`${helper} button`).toHaveText("Back");
            expect(displayName).toBe("");
            expect(phone).toHaveCount(0);
            expect(await offline.keyedEntries(HANDLER)).toMatchObject([
                { key, state: "rejected", reason: "lead_unavailable" },
            ]);
        }
    });
}

for (const mode of [
    "protected",
    "partner unreadable",
    "degrades while waiting",
    "unprotected desktop",
]) {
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
        for (const handler of new Set([
            crmOfflineOperations,
            crm.offline._keyedHandlers.get(HANDLER),
        ])) {
            patchWithCleanup(handler, {
                prepare(op) {
                    expect.step("prepare intent");
                    return super.prepare(op);
                },
            });
        }
        patchWithCleanup(crm.offline, {
            submit(name, op) {
                expect.step("journal intake");
                return super.submit(name, {
                    ...op,
                    onPrepared(intent) {
                        const { args, kwargs } = intent.request.params;
                        expect(
                            [intent, args[1], kwargs.context, intent.expect].every(Object.isFrozen)
                        ).toBe(true);
                        expect(Object.hasOwn(kwargs, "next_id")).toBe(false);
                        op.onPrepared(intent);
                    },
                });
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
            expect.verifySteps(["journal intake", "prepare intent"]);
            const [entry] = await crm.offline.keyedEntries(HANDLER);
            expect(entry.value).toMatchObject({
                intake: "offline",
                expect: {
                    partner_id: partner.id,
                    email_from: contact.email_from,
                    phone: contact.phone,
                },
            });
            expect(Object.keys(entry.value.expect)).toHaveLength(3);
            expect(wire.calls).toEqual([]);
            return;
        }
        if (phone) {
            read.resolve(mode === "protected" ? [{ id: partner.id, email: false, phone: "" }] : []);
        }
        const request = await wire.at(0);
        expect(request.url).toBe(phone ? SAVE : BASELINE);
        expect(request.params.args).toEqual([
            [RECORD_ID],
            {
                name: "Renewal",
                email_from: contact.email_from,
                phone: contact.phone,
            },
        ]);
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
        expect.verifySteps(phone ? ["journal intake", "prepare intent"] : ["save started"]);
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

test("A captured direct form accepts a stage change without reopening after the cut", async () => {
    defineModels([Stage, StageLead]);
    const setOffline = mockOffline();
    const stages = [
        { id: 1, display_name: "New" },
        { id: 2, display_name: "Qualified" },
    ];
    const lead = {
        id: RECORD_ID,
        name: "Harbor",
        active: true,
        type: "opportunity",
        won_status: "pending",
        stage_id: stages[0],
    };
    onRpc(LEAD, "web_read", () => [lead]);
    onRpc("crm.stage", "search_read", () => stages);
    let view;
    const { crm, journal } = await startReadyCrm({
        async mount() {
            view = await mountView({
                type: "form",
                resModel: LEAD,
                resId: RECORD_ID,
                arch: `<form js_class="crm_form">
                    <header><field name="stage_id" widget="statusbar" options="{'clickable': True}"/></header>
                    <field name="name"/><field name="active" invisible="1"/>
                    <field name="type" invisible="1"/><field name="won_status" invisible="1"/>
                </form>`,
            });
        },
    });
    const { model } = findComponent(view, (component) => component.model?.root?.resModel === LEAD);
    const { root: record } = model;
    await waitUntil(() => crm.state.leadIds.has(RECORD_ID) && record.crmStageIds?.includes(2));
    patchWithCleanup(crm, { isCrmLeadAction: () => true });
    const committed = Promise.withResolvers();
    patchWithCleanup(journal, {
        async intake(...args) {
            const entry = await super.intake(...args);
            committed.resolve();
            return entry;
        },
    });
    let target = '.o_statusbar_status button[data-value="2"][data-available-offline]';
    if (getService("ui").isSmall) {
        await contains(".o_statusbar_status .dropdown-toggle:visible").click();
        await waitFor('.o-dropdown-item:text("Qualified")');
        target = `.o-dropdown-item[data-crm-offline-action="${A.STATUSBAR_STAGE}"]:text("Qualified")`;
    }
    crm.state.leadIds.delete(RECORD_ID);
    await setOffline(true);
    await waitFor(target);
    await contains(target).click();
    expect(model.root).toBe(record);
    expect(record.data.stage_id.id).toBe(2);
    await contains(".o_form_button_save").click();
    await committed.promise;
    expect(await journal.list(crm.owner)).toMatchObject([
        {
            state: "pending",
            value: {
                request: {
                    params: { args: [[RECORD_ID], { stage_id: 2 }] },
                },
            },
        },
    ]);
});

for (const outcome of ["missing", "unavailable", "invalidated"]) {
    test(`Known leads stay navigable during a pipeline lookup that ends ${outcome}`, async () => {
        const { crm } = await startReadyCrm();
        const store = await crm.getStore();
        const snapshot = (id) => ({
            specification: { name: {} },
            records: [{ id, name: `Lead ${id}` }],
        });
        await store.saveLead(RECORD_ID, snapshot(RECORD_ID));
        await store.saveLead(NEXT_ID, snapshot(NEXT_ID));
        crm.state.crmLost = true;

        await crm.refreshVisibleLeadIds([RECORD_ID, NEXT_ID], crm.beginPipelineLoad());
        const form = crm.beginLoad();
        expect((await crm.readSaved("getLead", [RECORD_ID], form)).data).toEqual(
            snapshot(RECORD_ID)
        );
        expect(await crm.readSaved("getLead", [NEXT_ID + 1], form)).toBe(undefined);
        expect(crm.isLeadSaved(NEXT_ID)).toBe(true);

        const entered = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(() => release.resolve());
        patchWithCleanup(store, {
            async getSnapshotMembership(ids) {
                expect(ids).toEqual([NEXT_ID]);
                entered.resolve();
                return release.promise;
            },
        });
        const refresh = crm.refreshVisibleLeadIds([NEXT_ID], crm.beginPipelineLoad());
        await entered.promise;
        expect(crm.getCapability(A.LEAD, { saved: crm.isLeadSaved(NEXT_ID) }).status).toBe(
            S.SUPPORTED_READ
        );
        if (outcome === "invalidated") {
            crm.invalidateReads();
        }
        release.resolve(
            outcome === "missing" ? [] : outcome === "invalidated" ? [NEXT_ID] : undefined
        );
        await refresh;
        expect(crm.isLeadSaved(RECORD_ID)).toBe(outcome !== "invalidated");
        expect(crm.isLeadSaved(NEXT_ID)).toBe(outcome === "unavailable");
    });
}

const stageChange = { stage_id: 2 };
const computedStage = { ...stageChange, probability: 50, automated_probability: 50 };
for (const [label, phone, extraEdit, route, values, onchangeFields, replay] of [
    ["ready phone", true, {}, SAVE, stageChange],
    ["ready phone after a lost reply", true, {}, SAVE, stageChange, [], true],
    [
        "ready phone with another supported edit",
        true,
        { name: "Rep title" },
        SAVE,
        { ...stageChange, name: "Rep title" },
    ],
    [
        "ready phone with an explicit probability edit",
        true,
        { probability: 42 },
        BASELINE,
        { ...computedStage, probability: 42 },
    ],
    [
        "healthy phone with a registered stage onchange",
        true,
        {},
        BASELINE,
        computedStage,
        ["stage_id"],
    ],
    ["healthy desktop", false, {}, BASELINE, computedStage],
    ["a phone whose journal is full", true, {}, null],
]) {
    test(`Stage save preserves edit provenance on ${label}`, async () => {
        defineModels([Stage, StageLead]);
        const wire = writesTo(SAVE, BASELINE);
        onRpc(LEAD, "web_read", () => [
            {
                id: RECORD_ID,
                name: "Harbor",
                stage_id: { id: 1, display_name: "New" },
                probability: 10,
                automated_probability: 10,
            },
        ]);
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
        const { model } = findComponent(
            view,
            (component) => component.model?.root?.resModel === LEAD
        );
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
        const saving = record.save({ onError: () => false }).catch((error) => error);
        const request = await wire.at(0);
        expect(request.url).toBe(route);
        expect(request.params.args).toEqual([[RECORD_ID], values]);
        const entries = await crm.offline.keyedEntries(HANDLER);
        expect(entries).toHaveLength(route === SAVE ? 1 : 0);
        if (route === SAVE) {
            expect(entries[0].value.request.params.args).toEqual([[RECORD_ID], values]);
            expect(entries[0].value.stageComputes).toEqual([
                "automated_probability",
                "probability",
            ]);
            expect(Object.hasOwn(request.params, "stageComputes")).toBe(false);
            if (replay) {
                request.disconnect();
                expect(await saving).toBe(true);
                expect(await record.isDirty()).toBe(false);
                await reconnect(crm.offline);
                const resend = await wire.at(1);
                expect(resend.url).toBe(SAVE);
                expect(resend.params.offline).toMatchObject({
                    op: request.params.offline.op,
                    resend: true,
                });
                expect(resend.params.args).toEqual([[RECORD_ID], values]);
                await settle(crm.offline, () => resend.succeed([{ id: RECORD_ID }]));
                expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
                expect(wire.calls).toHaveLength(2);
                return;
            }
            request.refuse("odoo.exceptions.ValidationError", "Cannot save", {
                code: "ValidationError",
            });
            const error = await saving;
            expect(error).toBeInstanceOf(OfflineUnavailableError);
            expect(error.message).toBe("Cannot save");
            expect(await record.isDirty()).toBe(true);
        } else {
            request.reject("odoo.exceptions.ValidationError", "Cannot save");
            expect(await saving).toBe(false);
        }
        expect(wire.calls).toHaveLength(1);
    });
}

const stageWithExtraScore = { ...computedStage, x_extra_score: 25 };
const scoresWithoutStage = { automated_probability: 50, probability: 50 };
for (const [label, method, ids, values, stageComputes, expected] of [
    [
        "a stage edit without provenance",
        "web_save",
        [RECORD_ID],
        computedStage,
        undefined,
        computedStage,
    ],
    [
        "a stage edit with one derived score",
        "web_save",
        [RECORD_ID],
        computedStage,
        ["automated_probability"],
        { ...stageChange, probability: 50 },
    ],
    [
        "a stage edit with an extension score",
        "web_save",
        [RECORD_ID],
        stageWithExtraScore,
        ["automated_probability", "probability", "x_extra_score"],
        { ...stageChange, x_extra_score: 25 },
    ],
    [
        "a save without a stage edit",
        "web_save",
        [RECORD_ID],
        scoresWithoutStage,
        ["automated_probability", "probability"],
        scoresWithoutStage,
    ],
    [
        "a create",
        "web_save",
        [],
        computedStage,
        ["automated_probability", "probability"],
        computedStage,
    ],
    [
        "a multi-lead save",
        "web_save",
        [RECORD_ID, RECORD_ID + 1],
        computedStage,
        ["automated_probability", "probability"],
        computedStage,
    ],
    [
        "a positional save",
        "web_save_multi",
        [RECORD_ID],
        [computedStage],
        ["automated_probability", "probability"],
        [computedStage],
    ],
]) {
    test(`Protected stage normalization preserves unsupported input in ${label}`, () => {
        allowTranslations();
        const op = { ...leadCall(method, [ids, Object.freeze(values)]), stageComputes };
        const prepared = crmOfflineOperations.prepare(op);
        expect(prepared.request.params.args).toEqual([ids, expected]);
        expect(prepared.request.params.kwargs).toBe(op.params.kwargs);
        expect(op.params.args[1]).toBe(values);
        const reason = crmOfflineOperations.checkEligibility(
            prepared,
            { unsafe_paths: [], onchange_fields: [] },
            "online"
        );
        expect(String(reason)).toBe("This updates other information. Change it when connected.");
    });
}

for (const [label, phone, changed, route, values] of [
    ["ready phone", true, {}, SAVE, { name: "New harbor" }],
    [
        "phone with an explicit probability edit",
        true,
        { probability: 42 },
        BASELINE,
        { name: "New harbor", probability: 42, automated_probability: 50 },
    ],
    [
        "healthy desktop",
        false,
        {},
        BASELINE,
        { name: "New harbor", probability: 50, automated_probability: 50 },
    ],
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
        const { model } = findComponent(
            view,
            (component) => component.model?.root?.resModel === LEAD
        );
        const { root: record } = model;
        expect(record.data.automated_probability).toBe(50);
        await record.update({ name: "New harbor", ...changed });
        const saving = record.save({ onError: () => false }).catch((error) => error);
        const request = await wire.at(0);
        expect(request.url).toBe(route);
        expect(request.params.args).toEqual([[], values]);
        expect(request.params.kwargs.context.default_type).toBe("opportunity");
        expect(await crm.offline.keyedEntries(HANDLER)).toHaveLength(route === SAVE ? 1 : 0);
        if (route === SAVE) {
            request.refuse("odoo.exceptions.ValidationError", "Cannot save", {
                code: "ValidationError",
            });
            const error = await saving;
            expect(error).toBeInstanceOf(OfflineUnavailableError);
            expect(error.message).toBe("Cannot save");
            expect(record.isNew).toBe(true);
        } else {
            request.reject("odoo.exceptions.ValidationError", "Cannot save");
            expect(await saving).toBe(false);
        }
        expect(wire.calls).toHaveLength(1);
    });
}

test("New on an existing phone form journals the native create before opening its server result", async () => {
    await resize({ width: 375, height: 667 });
    defineModels([Stage, StageLead]);
    const defaults = {
        active: true,
        type: "opportunity",
        probability: 50,
        automated_probability: 50,
    };
    const edits = {
        name: "New harbor",
        expected_revenue: 655.5,
        email_from: "harbor@example.invalid",
        phone: "+12025550173",
    };
    const context = { default_type: "opportunity", pending_attachment_ids: [13] };
    onRpc(LEAD, "web_read", () => [{ id: RECORD_ID, name: "Harbor", ...defaults }]);
    onRpc(LEAD, "onchange", ({ args }) => ({
        value: args[2].length ? { phone_formatted: "+1 202-555-0173" } : defaults,
    }));
    const wire = writesTo(SAVE, BASELINE);
    let view;
    const { crm, journal } = await startReadyCrm({
        phone: null,
        async mount() {
            view = await mountView({
                type: "form",
                resModel: LEAD,
                resId: RECORD_ID,
                context,
                arch: `<form js_class="crm_form">
                    <field name="active" invisible="1"/>
                    <field name="type" invisible="1"/>
                    <field name="name"/>
                    <field name="expected_revenue"/>
                    <field name="email_from"/>
                    <field name="phone" on_change="1"/>
                    <field name="phone_formatted" readonly="1" invisible="1"/>
                    <field name="probability"/>
                    <field name="automated_probability" invisible="1" force_save="1"/>
                </form>`,
            });
        },
    });
    expect(crm.isPhoneOrApp()).toBe(true);
    const { model } = findComponent(view, (component) => component.model?.root?.resModel === LEAD);
    await contains(".o_form_button_create").click();
    await waitUntil(() => model.root.isNew);
    const draft = model.root;
    await draft.update(edits);
    expect(draft._getChanges()).toEqual({ ...defaults, ...edits });
    const saving = contains(".o_form_button_save").click();
    const request = await wire.at(0);
    expect(request.url).toBe(SAVE);
    expect(request.params.args).toEqual([[], edits]);
    expect(request.params.kwargs).toMatchObject({
        context: { ...user.context, ...context },
        specification: { name: {}, phone: {} },
    });
    expect(await journal.list(crm.owner)).toMatchObject([
        { key: request.params.offline?.op, creates: true, state: "pending" },
    ]);
    request.succeed([
        {
            id: NEXT_ID,
            ...defaults,
            ...edits,
            display_name: edits.name,
            phone_formatted: "+1 202-555-0173",
        },
    ]);
    await saving;
    await waitUntil(() => model.root.resId === NEXT_ID);
    expect(model.root.data).toMatchObject(edits);
    expect(await journal.list(crm.owner)).toEqual([]);
    expect(wire.calls).toHaveLength(1);
});

for (const ownerActive of [false, true]) {
    test(`Healthy urgent form save respects ${
        ownerActive ? "active" : "ended"
    } ownership`, async () => {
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
        const pending = record.save().catch((error) => error);
        const request = await wire.at(0);
        const synced = edited === "email_from" ? "phone" : "email_from";
        const partnerField = synced === "phone" ? "phone" : "email";
        expect(request.url).toBe(SAVE);
        expect(request.params.args).toEqual([
            [RECORD_ID],
            { [edited]: value, [synced]: contact[synced] },
        ]);
        expect(request.params.offline.expect).toEqual({
            partner_id: contact.partner_id.id,
            [synced]: contact[synced],
            [`partner_${partnerField}`]: partner[partnerField],
        });
        request.refuse("odoo.exceptions.ValidationError", "Cannot save", {
            code: "ValidationError",
        });
        const error = await pending;
        expect(error).toBeInstanceOf(OfflineUnavailableError);
        expect(error.message).toBe("Cannot save");
        expect(await record.isDirty()).toBe(true);
        expect(await record.getChanges()).toEqual({ [edited]: value });
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

for (const [label, dirty, degraded, busy, blocked, preBind] of [
    ["degraded", true, true, null, true],
    ["current owner busy", true, false, "current", true],
    ["other owner busy", true, false, "other", false],
    ["healthy", true, false, null, false],
    ["clean phone form with partner sync", false, false, null, false],
    ["current owner busy before desktop binding", true, false, "current", true, true],
    ["other user busy before desktop binding", true, false, "other", false, true],
    ["other database busy before desktop binding", true, false, "other db", false, true],
    ["no busy flag before desktop binding", true, false, null, false, true],
    [
        "clean form with current owner busy before desktop binding",
        false,
        false,
        "current",
        false,
        true,
    ],
]) {
    test(`CRM form beforeunload: ${label}`, async () => {
        const beacons = [];
        mockSendBeacon((url, body) => {
            beacons.push({ url, body });
            return true;
        });
        const wire = writesTo(SAVE, BASELINE);
        const partnerSync = !preBind || dirty;
        const { crm, record } = await mountContactForm({ phone: !preBind, partnerSync });
        forbidLegacyQueue(crm.offline);
        const { db } = session;
        const { userId: uid } = user;
        const busyKey = offlineScope.offlineBusyKey({
            db: busy === "other db" ? `${db}-other` : db,
            uid: busy === "other" ? uid + 1 : uid,
        });
        expect(browser.localStorage.getItem(offlineScope.offlineBusyKey({ db, uid }))).toBe(null);
        if (busy) {
            browser.localStorage.setItem(busyKey, "1");
            after(() => browser.localStorage.removeItem(busyKey));
        }
        if (dirty) {
            await record.update({ name: "Draft name" });
        }
        expect(record.isNew).toBe(false);
        expect(record.dirty).toBe(dirty);
        expect(record.data).toMatchObject({
            partner_email_update: partnerSync,
            partner_phone_update: partnerSync,
        });
        crm.state.crmLost = degraded;
        expect(crm.offline.isOffline()).toBe(false);
        if (preBind) {
            patchWithCleanup(crm, { owner: undefined });
            expect(crm.ownerActive).toBe(false);
        }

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
                jsonrpc: "2.0",
                method: "call",
                params: {
                    model: LEAD,
                    method: "web_save",
                    args: [
                        [RECORD_ID],
                        {
                            name: "Draft name",
                            email_from: contact.email_from,
                            phone: contact.phone,
                        },
                    ],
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
    test(`Urgent navigation with a ${
        edited ? "dirty" : "clean"
    } contact form does not send a beacon`, async () => {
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

test("Committed form feedback replaces a refusal before queue reconciliation finishes", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, record } = await mountContactForm();
    await crm.refreshEntries(crm.offline.keyedRevision());
    const reconcile = Promise.withResolvers();
    after(reconcile.resolve);
    patchWithCleanup(crm.offline, {
        async keyedProjection(revision) {
            await reconcile.promise;
            return super.keyedProjection(revision);
        },
    });
    crm.announce("not_available");
    await record.update({ name: "Renewal" });
    expect(crm.getEntries(RECORD_ID)).toEqual([]);
    const saving = record.save();
    const request = await wire.at(0);
    expect(request.url).toBe(SAVE);
    const { op: key, seq, time } = request.params.offline;
    const expected = [
        {
            key,
            seq,
            time,
            state: "pending",
            reason: undefined,
            action: "edit",
            leadId: RECORD_ID,
            fields: [["name"]],
            dependencyAction: undefined,
        },
    ];
    expect(crm.getEntries(RECORD_ID)).toEqual(expected);
    expect(crm.getStatus({ onCrmView: true })).toMatchObject({
        firstSubmission: true,
        visible: false,
        waiting: false,
    });
    request.respond(new Response("Bad gateway", { status: 502 }));
    expect(await saving).toBe(true);
    expect(crm.getEntries(RECORD_ID)).toMatchObject(expected);
    expect(crm.getStatus().reason).not.toBe(crmOfflineReasons.not_available);
    reconcile.resolve();
    await crm.refreshEntries(crm.offline.keyedRevision());
    expect(crm.getEntries(RECORD_ID)).toHaveLength(1);
    expect(crm.getEntries(RECORD_ID)).toMatchObject(expected);
});

test("Form save projects pending state once and reuses the serialized title edit", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, model, record } = await mountContactForm();
    let checkingRoute = false;
    let preparingSave = false;
    let pendingChecks = 0;
    let extraSerializations = 0;
    patchWithCleanup(crm, {
        getWriteDecision(...args) {
            checkingRoute = true;
            try {
                return super.getWriteDecision(...args);
            } finally {
                checkingRoute = false;
            }
        },
        hasPendingStateAction(ids) {
            if (checkingRoute) {
                pendingChecks++;
            }
            return super.hasPendingStateAction(ids);
        },
    });
    patchWithCleanup(model, {
        prepareCrmFormSave(...args) {
            preparingSave = true;
            try {
                return super.prepareCrmFormSave(...args);
            } finally {
                preparingSave = false;
            }
        },
    });
    patchWithCleanup(record, {
        _getChanges(...args) {
            if (preparingSave) {
                extraSerializations++;
            }
            return super._getChanges(...args);
        },
    });
    await record.update({ name: "Renewal" });
    const saving = record.save();
    const request = await wire.at(0);
    expect(pendingChecks).toBe(1);
    expect(extraSerializations).toBe(0);
    expect(request.params.args).toEqual([
        [RECORD_ID],
        {
            name: "Renewal",
            email_from: contact.email_from,
            phone: contact.phone,
        },
    ]);
    request.respond(new Response("Bad gateway", { status: 502 }));
    expect(await saving).toBe(true);
    expect(record.dirty).toBe(false);
    expect(record.evalContextWithVirtualIds.name).toBe("Renewal");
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

test("A phone full-form create with a lost reply returns to its pending pipeline card", async () => {
    await resize({ width: 375, height: 667 });
    serverState.lang = "en_US";
    serverState.timezone = "UTC";
    const setOffline = mockOffline();
    const actionContext = { default_type: "opportunity" };
    const stage = { id: 1, display_name: "New" };
    const { id: companyId, name: companyName } = serverState.companies[0];
    const company = { id: companyId, display_name: companyName };
    class PipelineStage extends models.Model {
        _name = "crm.stage";
        name = fields.Char();
        sequence = fields.Integer();
        fold = fields.Boolean();
        _records = [{ id: stage.id, name: stage.display_name, sequence: 1 }];
    }
    class PipelineLead extends models.Model {
        _name = LEAD;
        name = fields.Char({ required: true });
        type = fields.Selection({
            selection: [
                ["lead", "Lead"],
                ["opportunity", "Opportunity"],
            ],
        });
        active = fields.Boolean({ default: true });
        company_id = fields.Many2one({ relation: "res.company" });
        stage_id = fields.Many2one({ relation: "crm.stage" });
        automated_probability = fields.Float();
        _records = [{ id: RECORD_ID, name: "Harbor", type: "opportunity", stage_id: stage.id }];
        _views = {
            kanban: `<kanban js_class="crm_kanban" default_group_by="stage_id" quick_create="0">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            form: `<form class="o_lead_opportunity_form" js_class="crm_form">
                <sheet>
                    <field name="name" widget="text" on_change="1"/>
                    <field name="type" invisible="1"/>
                    <field name="active" invisible="1"/>
                    <field name="stage_id"/>
                    <field name="company_id" invisible="1"/>
                    <field name="automated_probability" readonly="1" force_save="1"/>
                </sheet>
            </form>`,
            search: "<search/>",
        };
    }
    defineModels([PipelineStage, PipelineLead]);
    const actionId = 19;
    defineActions([
        {
            id: actionId,
            xml_id: "crm.crm_lead_action_pipeline",
            path: "crm",
            name: "Pipeline",
            res_model: LEAD,
            views: [
                [false, "kanban"],
                [false, "form"],
            ],
            cache: true,
            context: actionContext,
        },
    ]);
    const viewRequests = [];
    onRpc(LEAD, "get_views", ({ kwargs, parent }) => {
        viewRequests.push(...kwargs.views.map(([, type]) => type));
        return parent();
    });
    onRpc("crm.lost.reason", "search_read", () => []);
    const defaults = [];
    const edits = [];
    onRpc(LEAD, "onchange", ({ args, kwargs }) => {
        const { context } = kwargs;
        if (args[2].length) {
            edits.push({ args, context });
            return { value: { automated_probability: 40 } };
        }
        defaults.push({ args, context });
        return {
            value: {
                type: context.default_type,
                active: true,
                stage_id: stage,
                company_id: company,
                automated_probability: 25,
            },
        };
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
    const { crm, journal, database } = await startReadyCrm({
        phone: null,
        nativeRpcCache: true,
        async mount() {
            client = await mountWebClient();
        },
    });
    forbidLegacyQueue(crm.offline);
    expect(crm.isPhoneOrApp()).toBe(true);
    const action = getService("action");
    await action.doAction(actionId);
    const readKey = await offlineScope.getReadKey();
    const { pipeline, data } = await waitUntil(
        () => {
            const shell = crm.pipelineShell;
            return shell?.pipeline.actionId === actionId && shell.data.length && shell;
        },
        { message: "The rendered pipeline did not save its grouped read references" }
    );
    await Promise.all(data.map(({ committed }) => committed()));
    const store = await crm.getStore();
    const saved = await store.getPipeline(pipeline);
    if (!saved?.bootData?.length) {
        throw new Error("The saved pipeline has no grouped read references");
    }
    if (!(await crm.pipelineDataAvailable(saved.bootData, session.registry_hash, readKey))) {
        throw new Error("The pipeline's grouped read did not reach the native RPC cache");
    }
    await contains(".o-kanban-button-new").click();
    await waitFor(".o_lead_opportunity_form");
    const form = findComponent(
        client,
        (component) => component.model?.root?.resModel === LEAD && component.model.root.isNew
    );
    const { root: record } = form.model;
    expect(viewRequests).toInclude("form");
    expect(defaults).toHaveLength(1);
    expect(defaults[0].args.slice(0, 3)).toEqual([[], {}, []]);
    expect(defaults[0].context).toMatchObject({ default_type: "opportunity" });
    expect(record.data).toMatchObject({
        type: "opportunity",
        active: true,
        stage_id: stage,
        company_id: company,
        automated_probability: 25,
    });
    expect(record.isNew).toBe(true);
    await contains('.o_lead_opportunity_form .o_field_widget[name="name"] textarea').edit(
        "Phone renewal",
        { confirm: "tab" }
    );
    await waitUntil(() => record.data.automated_probability === 40);
    expect(edits).toHaveLength(1);
    expect(edits[0].args.slice(0, 3)).toMatchObject([[], { name: "Phone renewal" }, ["name"]]);
    expect(edits[0].context).toMatchObject({ default_type: "opportunity" });

    const intake = [];
    patchWithCleanup(IDBObjectStore.prototype, {
        add(row, ...args) {
            if (this.name === "queue" && this.transaction.db.name === database.name) {
                intake.push([row.key, this.transaction.durability]);
            }
            return super.add(row, ...args);
        },
    });
    const saving = contains(".o_form_button_save").click();
    const request = await wire.at(0);
    expect(request.url).toBe(SAVE);
    expect(request.params.args).toEqual([[], { name: "Phone renewal" }]);
    expect(request.params.kwargs).toMatchObject({
        context: { default_type: "opportunity" },
        specification: { name: {} },
    });
    const { op: key, seq } = request.params.offline;
    expect(request.params.offline).toMatchObject({ intake: "online", resend: false });
    expect(intake).toEqual([[key, "strict"]]);
    expect(await journal.list(crm.owner)).toMatchObject([
        { key, seq, creates: true, state: "pending" },
    ]);
    const preview = '[data-crm-offline-action="pending_lead"]';
    expect(preview).toHaveCount(0);
    const offline = setOffline(true);
    request.disconnect();
    await Promise.all([offline, saving]);

    await waitFor(preview);
    expect(preview).toHaveCount(1);
    expect(preview).toHaveText("Phone renewal");
    expect(`.o_kanban_record:has(${preview}) .o_crm_offline_card_status`).toHaveText(
        "Waiting to send"
    );
    expect(".o_lead_opportunity_form").toHaveCount(0);
    expect(action.currentController.view.type).toBe("kanban");
    const pending = await waitUntil(
        () => {
            const card = getFixture().querySelector(preview)?.closest(".o_kanban_record");
            return (
                card &&
                findComponent(
                    client,
                    (component) =>
                        component instanceof CrmKanbanRecord && component.rootRef() === card
                )?.props.record
            );
        },
        { message: "Could not find the record for the rendered pending card" }
    );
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
    await settle(crm.offline, () =>
        replay.refuse("odoo.exceptions.ValidationError", "Private server detail", {
            code: "ValidationError",
            replay: true,
        })
    );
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
    expect(await journal.list(crm.owner)).toMatchObject([
        { key, state: "rejected", reason: "refused" },
    ]);
    expect.verifySteps([]);
});

for (const outcome of ["applied", "withheld", "unrelated", "other companies"]) {
    test(`Peer queue revision fences the mounted form only for a relevant ${outcome} settlement`, async () => {
        const wire = writesTo(SAVE);
        const { crm, model } = await mountContactForm();
        const peer = makeCrmOfflineTestPage({ peer: true });
        const app = new App({ plugins: peer.plugins, config: { env: { bus: new EventBus() } } });
        await app.pluginManager.ready;
        after(() => destroyApp(app));
        const sender = app.pluginManager.getPlugin(peer.OfflinePlugin);
        const owner = await peer.scope.registerOnlineOwner();
        expect(owner.epoch).toBe(crm.owner.epoch);
        sender.configureKeyed(HANDLER, {
            readinessRoute: "/crm/offline/ready",
            revalidate: ({ registryHash, companyIds }) => ({
                ready: true,
                registryHash,
                companyIds,
            }),
            prepareQueueKey: () => peer.scope.prepareQueueKey(WRAP_KEY),
            settlementNotice: (...args) => crm.makeLeadSettlementNotice(...args),
        });
        await sender.bootKeyed(HANDLER, owner, { eager: true });

        const held = Promise.withResolvers();
        const replacement = Promise.withResolvers();
        after(() => {
            held.resolve([]);
            replacement.resolve([]);
        });
        let reads = 0;
        onRpc(LEAD, "web_read", () => (++reads === 1 ? held.promise : replacement.promise));
        crm.beginRevalidation();
        crm.state.savedScopeBlocked = false;
        crm.finishRevalidation();
        await waitUntil(() => reads === 1);
        const load = model.crmFormLoad;
        const token = load.refreshToken;
        const revision = crm.offline.keyedRevision();
        const received = Promise.withResolvers();
        const unseal = Promise.withResolvers();
        let receivedCount = 0;
        after(() => unseal.resolve());
        patchWithCleanup(crm, {
            async onPeerLeadSettlement(owner, notice) {
                receivedCount++;
                received.resolve(notice);
                await unseal.promise;
                return super.onPeerLeadSettlement(owner, notice);
            },
        });
        const id = outcome === "unrelated" ? NEXT_ID : RECORD_ID;
        const context =
            outcome === "other companies"
                ? {
                      ...user.context,
                      allowed_company_ids: [...user.context.allowed_company_ids, 98765],
                  }
                : user.context;
        const sending = sender.submit(
            HANDLER,
            leadCall("web_save", [[id], { name: "Settled name" }], { context })
        );
        const request = await wire.at(0);
        const { op: key } = request.params.offline;
        request.succeed({
            offline_applied: {
                key,
                res_ids: { [LEAD]: outcome === "withheld" ? [] : [id] },
                withheld: outcome === "withheld",
            },
        });
        expect(await sending).toEqual({ queued: true });
        const notice = await received.promise;
        await waitUntil(() => crm.offline.keyedRevision() > revision);
        const stale = { id: RECORD_ID, name: "Old network name", display_name: "Old network name" };
        if (outcome !== "withheld") {
            held.resolve([stale]);
        }
        await animationFrame();
        expect(".o_crm_offline_helper").toHaveCount(1);
        expect(model.root.data.name).not.toBe(stale.name);
        unseal.resolve();
        if (outcome === "unrelated" || outcome === "other companies") {
            await model.mutex.getUnlockedDef();
            expect(reads).toBe(1);
            expect(model.root.data.name).toBe(stale.name);
        } else {
            await waitUntil(() => reads === 2);
            expect(crm.isLoadCurrent(token)).toBe(false);
            expect(".o_crm_offline_helper").toHaveCount(1);
            expect(model.root.data.name).not.toBe(stale.name);
            held.resolve([stale]);
            replacement.resolve(
                outcome === "withheld"
                    ? []
                    : [
                          {
                              ...stale,
                              name: "Settled name",
                              display_name: "Settled name",
                          },
                      ]
            );
            await model.mutex.getUnlockedDef();
            if (outcome === "withheld") {
                expect(crm.isLeadRevoked(RECORD_ID)).toBe(true);
                expect(model.root.data.name).toBe("");
            } else {
                expect(model.root.data.name).toBe("Settled name");
                expect(crm.isLeadRevoked(RECORD_ID)).toBe(false);
            }
            expect(reads).toBe(2);
        }
        expect(receivedCount).toBe(1);
        if (outcome === "applied") {
            const channel = new browser.BroadcastChannel("odoo-offline-scope");
            const witness = new browser.BroadcastChannel("odoo-offline-scope");
            after(() => {
                channel.close();
                witness.close();
            });
            const observed = Promise.withResolvers();
            const epoch = browser.crypto.randomUUID();
            witness.addEventListener("message", ({ data }) => {
                if (data.epoch === epoch) {
                    observed.resolve();
                }
            });
            channel.postMessage({
                type: "offline_keyed_sender",
                kind: "revision",
                epoch,
                token: { name: HANDLER, payload: notice },
            });
            await observed.promise;
            await animationFrame();
            expect(receivedCount).toBe(1);
            expect(reads).toBe(2);
        }
        const journal = await peer.scope.getOfflineJournal();
        expect(await journal.list(owner)).toEqual([]);
        expect(await journal.listTraces(owner)).toMatchObject([{ key, acknowledged: true }]);
        expect(wire.calls).toHaveLength(1);
    });
}

async function prepareSavedForm() {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, model } = await mountContactForm();
    const mail = getService("mail.store");
    await Promise.all([mail.isReadyPromise, mail.messagingMenu.initializeCountersFetcher.fetch()]);
    const store = await crm.getStore();
    await waitUntil(() => crm.state.leadIds.has(RECORD_ID), {
        message: "The authorized form read did not save the lead",
    });
    if (!(await store.getLead(RECORD_ID))?.data.specification?.name) {
        throw new Error("The authorized form read did not save its field specification");
    }
    const saving = crm.offline.submit(HANDLER, edit("Harbor North"));
    const first = await wire.at(0);
    onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }), { pure: true });
    first.disconnect();
    expect(await saving).toEqual({ queued: true });
    const read = Promise.withResolvers();
    after(() => read.resolve([structuredClone(contact)]));
    onRpc(LEAD, "web_read", () => read.promise);
    return { crm, model, store, wire };
}

test("Reopening a saved lead shows its pending edits in intake order without dirtying it", async () => {
    const { crm, model, store, wire } = await prepareSavedForm();
    const context = user.context;
    await crm.offline.submit(
        HANDLER,
        leadCall(
            "web_save",
            [
                [RECORD_ID],
                {
                    name: "Harbor West",
                    expected_revenue: 50,
                },
            ],
            { context }
        )
    );
    await crm.offline.submit(
        HANDLER,
        leadCall("web_save", [[NEXT_ID], { name: "Other lead" }], { context })
    );
    await model.load({ resId: RECORD_ID });
    expect(model.root.data.name).toBe("Harbor West");
    expect(model.root.evalContextWithVirtualIds.name).toBe("Harbor West");
    expect(model.root.data.expected_revenue).toBe(undefined);
    expect(await model.root.isDirty()).toBe(false);
    expect((await store.getLead(RECORD_ID)).data.records[0].name).toBe(contact.name);
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
});

for (const [change, phone, formatted] of [
    ["edited", "+12025550185", "+1 202-555-0185"],
    ["cleared", false, false],
]) {
    test(`The ${change} Phone stays visible on save and reopen until the server refreshes it`, async () => {
        const setOffline = mockOffline();
        const wire = writesTo(SAVE, BASELINE);
        const original = {
            id: RECORD_ID,
            name: "Harbor",
            display_name: "Harbor",
            phone: "+12025550177",
            phone_formatted: "+1 202-555-0177",
            phone_sanitized: "+12025550177",
        };
        let lead = original;
        onRpc(LEAD, "search", () => [RECORD_ID]);
        onRpc(LEAD, "web_read", () => [lead]);
        let view;
        const { crm, journal } = await startReadyCrm({
            async mount() {
                view = await mountView({
                    type: "form",
                    resModel: LEAD,
                    resId: RECORD_ID,
                    arch: `<form js_class="crm_form">
                        <field name="name"/>
                        <field name="phone" widget="phone" on_change="1"/>
                        <field name="phone_formatted" invisible="1"/>
                        <field name="phone_sanitized" invisible="1"/>
                    </form>`,
                    config: { cache: false },
                });
            },
        });
        const { model } = findComponent(
            view,
            (component) => component.model?.root?.resModel === LEAD
        );
        const store = await crm.getStore();
        await waitUntil(() => crm.state.leadIds.has(RECORD_ID));
        const input = '.o_field_widget[name="phone"] input[type="tel"]';
        const call = '.o_field_widget[name="phone"] .o_phone_form_link';
        expect(input).toHaveValue(original.phone_formatted);
        expect(call).toHaveAttribute("href", `tel:${original.phone_sanitized}`);

        await setOffline(true);
        await model.root.update({ phone });
        expect(await model.root.save()).toBe(true);
        await animationFrame();
        const pending = await journal.list(crm.owner);
        expect(pending).toMatchObject([
            {
                state: "pending",
                value: {
                    request: {
                        params: {
                            args: [[RECORD_ID], { phone }],
                        },
                    },
                },
            },
        ]);
        expect(wire.calls).toHaveLength(0);
        expect(input).toHaveValue(phone || "");
        expect(await model.root.isDirty()).toBe(false);

        await model.load({ resId: RECORD_ID });
        await animationFrame();
        expect(input).toHaveValue(phone || "");
        expect(await model.root.isDirty()).toBe(false);
        expect((await store.getLead(RECORD_ID)).data.records[0]).toEqual(original);
        if (phone) {
            expect(call).toHaveAttribute("aria-disabled", "true");
        } else {
            expect(call).toHaveCount(0);
        }

        let refreshedPhoneSaved = false;
        patchWithCleanup(store, {
            async saveLead(id, snapshot, options) {
                const saved = await super.saveLead(id, snapshot, options);
                if (saved && id === RECORD_ID && snapshot.records[0]?.phone === phone) {
                    refreshedPhoneSaved = true;
                }
                return saved;
            },
        });
        const savedLoad = model.crmFormLoad;
        await setOffline(false);
        const replay = await wire.at(0);
        expect(replay.url).toBe(SAVE);
        expect(replay.params.offline).toMatchObject({
            op: pending[0].key,
            intake: "offline",
            resend: false,
        });
        expect(replay.params.args).toEqual([[RECORD_ID], { phone }]);
        lead = { ...original, phone, phone_formatted: formatted, phone_sanitized: phone };
        await settle(crm.offline, () => replay.succeed([lead]));
        await waitUntil(
            () =>
                model.crmFormLoad !== savedLoad &&
                model.crmFormLoad.authorized &&
                document.querySelector(input)?.value === (formatted || ""),
            {
                message: "The form did not refresh its Phone from the authorized server read",
            }
        );
        await waitUntil(() => refreshedPhoneSaved, {
            message: "The refreshed Phone was not saved on the device",
        });
        expect((await store.getLead(RECORD_ID)).data.records[0]).toEqual(lead);
        expect(input).toHaveValue(formatted || "");
        if (phone) {
            expect(call).toHaveAttribute("href", `tel:${phone}`);
            expect(call).not.toHaveAttribute("aria-disabled");
        }
        expect(await journal.list(crm.owner)).toEqual([]);
        for (const attempt of wire.calls.slice(1)) {
            expect(attempt.url).toBe(SAVE);
            expect(attempt.params.offline).toMatchObject({ op: pending[0].key, resend: true });
            expect(attempt.params.args).toEqual(replay.params.args);
        }
    });
}

for (const lastReply of ["applied", "refused"]) {
    test(`An open form refreshes once after its replayed edits when the last edit is ${lastReply}`, async () => {
        const wire = writesTo(SAVE);
        const { crm, model, record } = await mountContactForm();
        const { offline } = crm;
        const unrelated = offline.submit(
            HANDLER,
            leadCall("web_save", [[NEXT_ID], { name: "Other lead" }])
        );
        const first = await wire.at(0);
        expect(await offline.submit(HANDLER, edit("Harbor North"))).toEqual({ queued: true });
        expect(await offline.submit(HANDLER, edit("Harbor West"))).toEqual({ queued: true });
        await crm.refreshEntries(offline.keyedRevision());

        let reads = 0;
        let name = contact.name;
        onRpc(LEAD, "web_read", () => {
            reads++;
            return [{ ...structuredClone(contact), name }];
        });
        first.succeed([{ id: NEXT_ID, name: "Other lead" }]);
        expect(await unrelated).toMatchObject({ applied: true });
        const north = await wire.at(1);
        name = "Harbor North";
        await settle(offline, () => north.succeed([{ ...contact, name }]));
        const west = await wire.at(2);
        await animationFrame();
        expect(reads).toBe(0);
        expect(model.root).toBe(record);

        await settle(offline, () => {
            if (lastReply === "refused") {
                west.refuse("odoo.exceptions.ValidationError", "Invalid lead name", {
                    code: "ValidationError",
                    replay: true,
                });
            } else {
                name = "Harbor West";
                west.succeed([{ ...contact, name }]);
            }
        });
        await waitUntil(() => model.root.data.name === name && model.crmFormLoad.authorized, {
            message: "The mounted form did not refresh from the authorized settlement response",
        });
        expect(reads).toBe(1);
        expect(model.root).toBe(record);
    });
}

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
    const data = {
        user_id: { id: 3, display_name: "Previous" },
        tag_ids: [{ id: 1, display_name: "Hot", color: 3 }],
    };
    const choices = {
        user_id: new Map([[4, { id: 4, display_name: "Next" }]]),
        tag_ids: new Map([[2, { id: 2, display_name: "Cold" }]]),
    };
    const spec = {
        user_id: { fields: { display_name: {} } },
        tag_ids: { fields: { display_name: {}, color: {} } },
    };
    expect(
        projectCrmSaveValues(data, { user_id: 4, tag_ids: [x2ManyCommands.link(3)] }, choices, spec)
    ).toEqual({ user_id: { id: 4, display_name: "Next" } });
    expect(
        projectCrmSaveValues(data, { tag_ids: [x2ManyCommands.link(2)] }, choices, spec)
    ).toEqual({ tag_ids: [...data.tag_ids, { id: 2, display_name: "Cold" }] });
    expect(
        projectCrmSaveValues(
            data,
            { user_id: false, tag_ids: [x2ManyCommands.unlink(1)] },
            choices,
            spec
        )
    ).toEqual({ user_id: false, tag_ids: [] });
    expect(
        projectCrmSaveValues({ tag_ids: [1] }, { tag_ids: [x2ManyCommands.link(2)] }, choices, {
            tag_ids: {},
        })
    ).toEqual({ tag_ids: [1, 2] });
});

describe(FORM_BEHAVIOR, () => {
    for (const [label, companyReloadPending, draft, steps, prevented] of [
        ["company recovery with a clean withdrawn root", true, null, [], false],
        [
            "voluntary unload of a withdrawn root",
            false,
            null,
            ["urgent save", "Missing required fields"],
            true,
        ],
        [
            "company recovery with a dirty withdrawn root",
            true,
            "withdrawn",
            ["urgent save", "Missing required fields"],
            true,
        ],
        [
            "company recovery with a replacement lead",
            true,
            "replacement",
            ["urgent save", "send beacon"],
            false,
        ],
    ]) {
        test(`CRM form unload: ${label}`, async () => {
            allowTranslations();
            const { Model, Controller } = registry.category("views").get("crm_form");
            const config = {
                resId: 66,
                resModel: "crm.lead",
                isMonoRecord: true,
                isRoot: true,
                context: {},
                fields: { name: { type: "char" }, description: { type: "char" } },
                activeFields: { name: { required: "True" }, description: {} },
            };
            const token = {};
            const model = Object.assign(Object.create(Model.prototype), {
                env: {},
                bus: new owl.EventBus(),
                useSendBeaconToSaveUrgently: true,
                offlinePlugin: { isOffline: () => false },
                crmOffline: {
                    companyReloadPending,
                    isLoadCurrent: (candidate) => candidate === token,
                    isPhoneOrApp: () => true,
                    isDegraded: () => false,
                },
                crmIsAlive: () => true,
                crmFormLoad: { id: config.resId, token },
                crmFormState: {},
                hooks: {
                    onRootUpdated: (root) => expect(root.data.name).toBe(""),
                    onRecordChanged: (root) => expect(root.dirty).toBe(true),
                },
                notification: {
                    add(message) {
                        expect.step(String(message));
                    },
                },
            });
            model.root = model._createRoot(config, { name: "Saved lead" });
            model.withholdCrmLead(config.resId, "lead_unavailable");
            if (draft === "replacement") {
                model.root = model._createRoot(config, { name: "Eligible lead" });
            }
            if (draft) {
                await model.root._update(
                    { description: "Unsaved edit" },
                    { withoutOnchange: true }
                );
            }
            model.bus.addEventListener("WILL_SAVE_URGENTLY", () => expect.step("urgent save"));
            mockSendBeacon((url) => {
                expect(url).toBe("/web/dataset/call_kw/crm.lead/web_save");
                expect.step("send beacon");
                return true;
            });

            const event = new Event("beforeunload", { cancelable: true });
            await Controller.prototype.beforeUnload.call({ model }, event);

            expect(event.defaultPrevented).toBe(prevented);
            expect(model.root.dirty).toBe(draft === "withdrawn");
            if (draft === "withdrawn") {
                expect(model.root.data.description).toBe("Unsaved edit");
            }
            expect.verifySteps(steps);
        });
    }

    const {
        Model: { prototype: form, Record },
        Controller: { prototype: controller },
        Renderer,
    } = registry.category("views").get("crm_form");
    const {
        StatusBarButtons: { prototype: statusBar },
    } = Renderer.components;

    test("Queued Won closes without reloading before the guarded write settles", async () => {
        const context = { allowed_company_ids: [1] };
        const method = "action_set_won_rainbowman";
        const params = { model: "crm.lead", method, args: [[41]], kwargs: { context } };
        const buttonRpc = makeCrmButtonRpc(
            {
                isDegraded: () => true,
                getWriteDecision: () => ({ status: S.PROTECTED_WRITE }),
            },
            {
                async submit(name, { kind, params, intake }) {
                    expect.step({ name, kind, params, intake });
                    return { queued: true };
                },
            }
        );
        expect(await buttonRpc(`/web/dataset/call_button/crm.lead/${method}`, params)).toEqual({
            type: "ir.actions.act_window_close",
            infos: { noReload: true },
        });
        expect.verifySteps([{ name: "crm", kind: "call_button", params, intake: "offline" }]);
    });

    for (const interruption of ["settled", "recut", "retired", "revoked", "navigated"]) {
        test(`A mounted form handles a ${interruption} reconnect read without painting its old result`, async () => {
            const waiting = Promise.withResolvers();
            const alsoWaiting = Promise.withResolvers();
            const stored = Promise.withResolvers();
            after(() => {
                waiting.resolve([]);
                alsoWaiting.resolve([]);
                stored.resolve(false);
            });
            const tokens = new Map();
            let revoked = false;
            let degraded = false;
            const owner = { epoch: "active" };
            const context = { ...user.context };
            const root = {
                resId: 41,
                config: { context, fields: {}, activeFields: {} },
                _values: {},
                _setData(data) {
                    expect.step(data);
                },
            };
            const phone = ["settled", "recut"].includes(interruption);
            const requests = [waiting, alsoWaiting];
            let reads = 0;
            const read = (kind) => {
                expect.step(kind);
                return requests[reads++].promise;
            };
            const orm = { webRead: () => read("settlement read") };
            const crm = {
                owner,
                generation: 1,
                revalidationOrm(baseOrm) {
                    expect(baseOrm).toBe(orm);
                    expect.step("scoped ORM");
                    return { webRead: () => read("scoped read") };
                },
                isCurrent: (generation) => generation === crm.generation,
                beginLoad(channel) {
                    const token = { channel };
                    tokens.set(channel, token);
                    return token;
                },
                isLoadCurrent: (token) => tokens.get(token.channel) === token,
                isDegraded: () => degraded,
                isFormReadWithheld: () => false,
                isLeadRevoked: () => revoked,
                cacheOptions: () => ({ onSource: () => {} }),
                isPhoneOrApp: () => phone,
                state: { queueRevision: 1 },
                canUseSavedData: () => false,
                getOverlays: async () => [],
                capture(method, [id, snapshot], token, savedAt) {
                    if (phone) {
                        expect(method).toBe("saveLead");
                        expect(id).toBe(root.resId);
                        expect(crm.isLoadCurrent(token)).toBe(true);
                        expect(savedAt > 0).toBe(true);
                        expect.step(["store", snapshot.records]);
                        return stored.promise;
                    }
                },
                invalidateLead: (id) => expect.step(["revoked", id]),
            };
            const model = Object.assign(Object.create(form), {
                root,
                crmOffline: crm,
                crmIsActive: () => true,
                crmIsAlive: () => true,
                crmFormState: {},
                mutex: new Mutex(),
                hooks: { onRootUpdated: () => {} },
                notify: () => {},
                orm,
            });
            const load = model.startCrmFormLoad(root.resId, { root });
            load.withheld = true;
            load.needsScopeRead = true;
            model.drainCrmLeadRead(load);
            await tick();
            expect(reads).toBe(1);
            expect.verifySteps(["scoped ORM", "scoped read"]);
            if (phone) {
                load.needsSettlementRead = true;
                model.drainCrmLeadRead(load);
                await tick();
                expect.verifySteps([]);
            } else {
                crm.beginLoad("view");
                revoked = interruption === "revoked";
                if (interruption === "navigated") {
                    model.startCrmFormLoad(42);
                }
            }
            waiting.resolve(phone ? [] : [{ id: 41, won_status: "pending" }]);
            if (phone) {
                await tick();
                expect(reads).toBe(2);
                expect.verifySteps(["settlement read"]);
                expect(model.crmFormState.helper.reason).toBe("held_read");
                expect.verifySteps([]);
                const won = { id: 41, name: "Applied name", won_status: "won" };
                alsoWaiting.resolve([won]);
                await tick();
                if (phone) {
                    expect.verifySteps([["store", [won]]]);
                    expect(model.crmFormState.helper.reason).toBe("held_read");
                    degraded = interruption === "recut";
                    stored.resolve(!degraded);
                    await model.mutex.getUnlockedDef();
                    if (degraded) {
                        expect(model.crmFormState.helper.reason).toBe("held_read");
                        expect.verifySteps([]);
                        return;
                    }
                }
                expect(model.crmFormLoad.authorized).toBe(true);
                expect(model.root).toBe(root);
                expect(model.crmFormState.helper).toBe(null);
                expect.verifySteps([won]);
            } else {
                await model.mutex.getUnlockedDef();
                expect(reads).toBe(1);
                expect.verifySteps([]);
            }
        });
    }

    for (const retired of [false, true]) {
        test(`A ${
            retired ? "retired" : "current"
        } detached lead read does not expose diagnostics`, async () => {
            let currentToken;
            const model = Object.assign(Object.create(form), {
                orm: {},
                crmFormState: {},
                crmLoadConfigs: new WeakMap(),
                crmIsAlive: () => true,
                crmOffline: {
                    owner: { epoch: "active" },
                    generation: 1,
                    beginLoad(channel) {
                        currentToken = { channel, generation: this.generation };
                        return currentToken;
                    },
                    isLoadCurrent: (token) => token === currentToken,
                    isFormReadWithheld: () => false,
                    isLeadRevoked: () => false,
                    cacheOptions: () => ({ onSource: () => {} }),
                    readSaved: async () => undefined,
                },
                canPaintCrmLead: () => false,
                showCrmLeadHelper: (_, reason) => expect.step(reason),
            });
            const rootLoad = Promise.withResolvers();
            model._getCacheParams({ isRoot: true, resId: 41 }, rootLoad.promise);
            const request = Promise.withResolvers();
            expect(await model.loadSavedCrmLead(model.crmFormLoad, request.promise)).toEqual({});
            expect.verifySteps(["held_read"]);
            if (retired) {
                model.startCrmFormLoad(42);
            }
            request.reject(new Error("Internal lead read failure"));
            await tick();
            expect.verifySteps(retired ? [] : ["held_read"]);
        });
    }

    test("A healthy desktop revisit keeps native missing-record handling after an RPC-cache hit", () => {
        allowTranslations();
        const load = { id: 41, saved: "rpc" };
        const model = Object.assign(Object.create(form), {
            crmFormLoad: load,
            crmIsAlive: () => true,
            crmFormState: {},
            crmOffline: {
                isDegraded: () => false,
                isLeadRevoked: () => false,
            },
        });
        expect(model.onCrmLeadReadError(load, new FetchRecordError([load.id]))).toBe(false);
    });

    for (const scoped of [false, true]) {
        test(`Cold form Back ${
            scoped ? "finds the known saved pipeline" : "rejects an unverified pipeline"
        }`, async () => {
            const destination = { actionId: 70, viewType: "kanban", path: "/odoo/crm" };
            const actionService = {
                currentController: {
                    action: {
                        xml_id: "crm.crm_lead_action_pipeline",
                        id: 70,
                        res_model: "crm.lead",
                    },
                },
            };
            const view = Object.assign(Object.create(controller), {
                model: {
                    crmOffline: {
                        action: actionService,
                        canUseSavedData: () => scoped,
                        isDegraded: () => true,
                        state: { pipelines: [destination] },
                    },
                },
                env: { config: { breadcrumbs: [{ jsId: "virtual" }, { jsId: "form" }] } },
                actionService,
                isPipelineBreadcrumbBack: () => true,
                returnToSavedPipeline(options) {
                    expect.step(this.findSavedBackPipeline(options));
                },
            });
            expect(view.crmControlFacts(A.SAVED_STATE, {})).toEqual({ savedBreadcrumb: scoped });
            if (scoped) {
                await view.onOfflineBreadcrumbBack({ preventDefault() {}, stopPropagation() {} });
                expect.verifySteps([{ destination }]);
            }
        });
    }

    for (const outcome of [
        "success",
        "server error",
        "lost reply",
        "lost reply after navigation",
        "already degraded",
        "degraded before dispatch",
    ]) {
        test(`Automated probability uses the native write contract: ${outcome}`, async () => {
            allowTranslations();
            const navigated = outcome === "lost reply after navigation";
            if (navigated) {
                await mountWebClient();
            }
            let degraded = outcome === "already degraded";
            const clickParams = { type: "object", name: "action_set_automated_probability" };
            const record = { resModel: "crm.lead", save: async () => true };
            const notification = navigated
                ? getService("notification")
                : {
                      add: (message, options) => expect.step([String(message), options]),
                  };
            const view = Object.assign(Object.create(controller), {
                model: {
                    root: record,
                    crmOffline: { isDegraded: () => degraded, leadHeaderAction: () => undefined },
                    notification,
                },
                props: { onSave: () => {} },
                env: { config: { setDisplayName: () => {} } },
                displayName: () => "Lead",
                canExecuteCrmAction(action) {
                    expect(action).toBe(A.CONNECTION_ACTION);
                    return !degraded;
                },
            });
            const url = `/web/dataset/call_button/crm.lead/${clickParams.name}`;
            const params = {
                model: "crm.lead",
                method: clickParams.name,
                args: [[41]],
                kwargs: { context: {} },
            };
            const warning =
                "The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.";
            const serverError = new RPCError();
            const reply = Promise.withResolvers();
            patchWithCleanup(rpc, {
                async _rpc(route, payload, settings) {
                    if (route !== url) {
                        return super._rpc(route, payload, settings);
                    }
                    expect.step([route, payload]);
                    if (navigated) {
                        return reply.promise;
                    }
                    if (outcome === "lost reply") {
                        throw new ConnectionLostError(url);
                    }
                    if (outcome === "server error") {
                        throw serverError;
                    }
                    return false;
                },
            });
            expect(await view.beforeExecuteActionButton(clickParams)).toBe(!degraded);
            if (degraded) {
                expect(clickParams.buttonRpc).toBe(undefined);
                expect.verifySteps([]);
            } else if (outcome === "degraded before dispatch") {
                degraded = true;
                await expect(clickParams.buttonRpc(url, params)).rejects.toThrow(
                    OfflineUnavailableError
                );
                expect.verifySteps([]);
            } else if (navigated) {
                const action = getService("action");
                action.doActionButton({
                    ...clickParams,
                    resModel: "crm.lead",
                    resId: 41,
                    onClose: () => expect.step("original action resumed"),
                });
                expect.verifySteps([[url, params]]);
                await action.doAction({ type: "ir.actions.act_window_close" });
                reply.reject(new ConnectionLostError(url));
                await animationFrame();
                expect(".o_notification_content").toHaveText(warning);
                expect.verifySteps([]);
            } else if (outcome === "lost reply") {
                expect(await clickParams.buttonRpc(url, params)).toEqual({
                    type: "ir.actions.act_window_close",
                    infos: { noReload: true },
                });
                expect.verifySteps([
                    [url, params],
                    [warning, { type: "warning" }],
                ]);
            } else {
                const result = clickParams.buttonRpc(url, params);
                if (outcome === "server error") {
                    expect(await result.catch((error) => error)).toBe(serverError);
                } else {
                    expect(await result).toBe(false);
                }
                expect.verifySteps([[url, params]]);
            }
        });
    }

    for (const [action, scoped, lostReasonsSaved, pendingStateAction, available] of [
        [A.WON, true, false, false, true],
        [A.WON, true, false, true, false],
        [A.LOST, true, false, false, false],
        [A.LOST, true, true, false, true],
        [A.LOST, false, true, false, false],
    ]) {
        test(`The native and More markers agree for ${[
            action,
            scoped,
            lostReasonsSaved,
            pendingStateAction,
        ].join("/")}`, () => {
            const crm = {
                isDegraded: () => true,
                canUseSavedData: () => scoped,
                markerFor(action, facts) {
                    const { status } = getCrmOfflineCapability(action, {
                        ...facts,
                        lostReasonsSaved,
                        pendingStateAction,
                        degraded: true,
                        secureContext: true,
                        ownerActive: true,
                        storageAvailable: true,
                        strictDurability: true,
                        keyAvailable: true,
                        registryHash: "current",
                        readiness: {
                            ready: true,
                            v: 1,
                            registry_hash: "current",
                            unsafe_paths: [],
                            onchange_fields: [],
                        },
                    });
                    return { available: status === S.PROTECTED_WRITE && action };
                },
            };
            const view = Object.assign(Object.create(controller), {
                model: { crmOffline: crm },
                crmHeaderAction: () => action,
                crmActionFacts: () => ({
                    recordKnown: true,
                    canWrite: true,
                    record: { active: true, won_status: "pending", type: "opportunity" },
                }),
            });
            const clickParams = {};
            const header = Object.assign(Object.create(statusBar), {
                env: { crmFormController: view },
                props: { slots: { overflow: { crmActionButton: { clickParams } } } },
            });
            expect(view.crmHeaderMarker(clickParams).available).toBe(available && action);
            expect(header.offlineSlotAction("overflow")).toBe(available && action);
        });
    }

    test("Contact access explains the read-only field separately from the partner link", async () => {
        allowTranslations();
        class Contact extends Component {
            static components = { FormLabel: Renderer.components.FormLabel };
            static template = xml`
            <div data-crm-offline-surface="">
                <FormLabel id="'partner_id'" fieldName="'partner_id'" string="'Contact'"
                    record="this.record" fieldInfo="{ field: {}, viewType: 'form', required: 'False' }"/>
                <a id="partner-link" href="/odoo/res.partner/41">Acme</a>
            </div>`;
            record = {
                resModel: "crm.lead",
                data: { partner_id: 41 },
                isFieldInvalid: () => false,
                evalContextWithVirtualIds: {},
                fields: { partner_id: {} },
                model: { crmOffline: { isDegraded: () => true } },
            };
        }
        await mountWithCleanup(Contact);
        const decide = () => ({ status: S.UNAVAILABLE, reason: "not_saved" });
        after(
            installCrmOfflineGate({
                isActive: () => true,
                decide,
                announceReason: (text, navigation) => expect.step([String(text), navigation]),
            })
        );
        const label = 'label[for="partner_id"]';
        const description = queryOne(label).getAttribute("aria-describedby");
        const reason = "This updates other information. Change it when connected.";
        expect(label).toHaveAttribute("tabindex", "0");
        expect(document.getElementById(description)?.textContent).toBe(reason);
        expect(getCrmOfflineControlReasons(decide)).toEqual([
            { kind: A.FORM_FIELD, reasons: ["field_unavailable"] },
            { kind: A.SAVED_STATE, reasons: ["not_saved"] },
        ]);
        await contains(label).click();
        queryOne(label).focus();
        await press("Enter");
        await contains("#partner-link").click();
        expect.verifySteps([
            [reason, false],
            [reason, false],
            ["Not saved on this device.", true],
        ]);
    });

    for (const accepted of [true, false]) {
        test(`The breadcrumb ${
            accepted ? "uses the accepted local name" : "does not publish the refused name"
        }`, () => {
            const values = { name: "Local name" };
            const model = {
                crmOffline: { announce: (reason) => expect.step(reason) },
                orm: {
                    consumeQueuedCrmSave: () =>
                        accepted && { value: { request: { params: { args: [[41], values] } } } },
                },
                hooks: { onRootUpdated: () => expect.step(controller.displayName.call(view)) },
            };
            const record = Object.assign(Object.create(Record.prototype), {
                _config: { resModel: "crm.lead", resId: 41, activeFields: {} },
                model,
                _values: { display_name: "Previous name", name: "Previous name" },
                _changes: { name: "Local name" },
                data: { display_name: "Previous name" },
            });
            model.root = record;
            model.crmSave = { record };
            const view = { model, getOfflineLeadHelper: () => undefined };
            expect(record._offlineSave()).toBe(accepted);
            expect(controller.displayName.call(view)).toBe(
                accepted ? "Local name" : "Previous name"
            );
            expect.verifySteps([accepted ? "Local name" : "change_not_saved"]);
        });
    }

    for (const [height, userScroll] of [
        [600, false],
        [240, false],
        [600, true],
    ]) {
        test(`Mobile reconnect ${
            userScroll
                ? "keeps deliberate scroll input"
                : `preserves scroll through ${height}px of authorized history`
        }`, async () => {
            const phase = signal("saved");
            const record = {};
            class ScrollableForm extends Component {
                static template = xml`
                <div t-ref="this.rootRef">
                    <div class="o_form_view_container overflow-auto" style="height: 100px; overflow-anchor: auto">
                        <div class="o_control_panel position-sticky top-0" t-att-style="this.phase() === 'saved' ? 'height: 20px' : 'height: 5px'"/>
                        <main class="o_content" style="height:100%">
                            <div t-if="this.getOfflineLeadHelper()" class="o_crm_form_helper">
                                <div class="o_crm_offline_helper">Waiting</div>
                            </div>
                            <div t-else="" class="o_form_renderer" t-att-style="'height: ' + this.height + 'px'">
                                <div class="o-mail-Chatter">
                                    <div t-if="this.phase() === 'saved' or this.phase() === 'authorized'" class="o-mail-Message" data-persistent="">
                                        <t t-out="this.phase()"/>
                                    </div>
                                </div>
                            </div>
                        </main>
                    </div>
                </div>`;
                rootRef = signal.ref();
                model = { root: record, crmFormLoad: { root: record } };
                phase = phase;
                reserveCrmScrollPosition = controller.reserveCrmScrollPosition;
                get height() {
                    return { saved: 600, loading: 120, metadata: 220, authorized: height }[
                        this.phase()
                    ];
                }
                getOfflineLeadHelper() {
                    return this.phase() === "held" && { reason: "held_read" };
                }
                setup() {
                    controller.setupCrmReconnectScroll.call(this);
                }
            }
            const view = await mountWithCleanup(ScrollableForm);
            const container = queryOne(".o_form_view_container");
            const panel = queryOne(".o_control_panel");
            container.scrollTop = 350;
            phase.set("held");
            view.env.bus.trigger("CRM_OFFLINE:REVALIDATING", { paint: [] });
            expect(container.style.overflowAnchor).toBe("none");
            expect(".o_form_renderer").toHaveCount(1);
            await animationFrame();
            expect(".o_form_renderer").toHaveCount(0);
            const helper = queryOne(".o_crm_offline_helper");
            expect(helper).toHaveClass("position-sticky");
            expect(helper.getBoundingClientRect().top).toBe(panel.getBoundingClientRect().bottom);
            expect(container.scrollTop).toBe(350);
            expect(container.style.overflowAnchor).toBe("none");
            if (userScroll) {
                container.dispatchEvent(new WheelEvent("wheel", { deltaY: -50 }));
                container.scrollTop = 300;
            }
            const top = userScroll ? 300 : 350;
            for (const partial of ["loading", "metadata"]) {
                phase.set(partial);
                await animationFrame();
                expect(".o_form_renderer").toHaveCount(1);
                expect(".o-mail-Message").toHaveCount(0);
                expect(panel.getBoundingClientRect().height).toBe(20);
                expect(container.scrollTop).toBe(top);
            }
            phase.set("authorized");
            await animationFrame();
            expect(".o-mail-Message").toHaveText("authorized");
            expect(".o_crm_reconnect_scroll_space").toHaveCount(0);
            expect(panel.style.minBlockSize).toBe("");
            expect(queryOne(".o_content").style.minBlockSize).toBe("");
            expect(container.style.overflowAnchor).toBe("auto");
            expect(container.scrollTop).toBe(
                Math.min(top, container.scrollHeight - container.clientHeight)
            );
        });
    }

    for (const current of [true, false]) {
        test(`Reconnect ${
            current
                ? "keeps the pending title over a fresh lead read"
                : "ignores an overlay from a retired read"
        }`, async () => {
            const overlays = Promise.withResolvers();
            const model = Object.assign(Object.create(form), {
                crmOffline: {
                    state: { queueRevision: 1 },
                    canUseSavedData: () => false,
                    getOverlays: () => overlays.promise,
                },
            });
            const data = {
                id: 41,
                name: "Previous name",
                display_name: "Previous name",
                stage_id: { id: 1 },
            };
            let isCurrent = true;
            const projected = model.projectCrmLead(
                { id: 41 },
                data,
                {
                    name: {},
                    display_name: {},
                    stage_id: {},
                },
                () => isCurrent
            );
            isCurrent = current;
            overlays.resolve([
                {
                    value: {
                        request: {
                            params: {
                                model: "crm.lead",
                                method: "web_save",
                                args: [[41], { name: "Pending name", stage_id: 2 }],
                            },
                        },
                    },
                },
            ]);
            expect(await projected).toEqual(
                current ? { ...data, name: "Pending name", display_name: "Pending name" } : data
            );
            expect(data.name).toBe("Previous name");
        });
    }

    for (const state of ["empty", "blocked"]) {
        test(`A saved form skips reading overlays for a current ${state} queue`, async () => {
            const model = Object.assign(Object.create(form), {
                offlinePlugin: { keyedRevision: () => 1 },
                crmOffline: {
                    state: { queueRevision: 1 },
                    canUseSavedData: () => true,
                    getTargetEntries: () =>
                        state === "blocked" ? [{ state, route: { action: "edit" } }] : [],
                    getOverlays: async () => {
                        expect.step("read overlays");
                        return [];
                    },
                },
            });
            const record = { id: 41, name: "Saved name" };
            expect(await model.projectCrmLead({ id: 41 }, record, { name: {} }, () => true)).toBe(
                record
            );
            expect.verifySteps([]);
        });
    }
});

describe("Readiness and replay preflight", () => {
    const READY = "/crm/offline/ready";
    const WRAP_KEY = "12".repeat(32);
    const ACCESS_VERSION = "checked-access-version";

    function makeCoordinator({ overrides = {}, pwa = {} } = {}) {
        const owner = { db: "crm_fixture", uid: 7, epoch: "test-epoch", state: "active" };
        const scope = { owner, registryHash: "current-registry", companyIds: [1] };
        const ready = {
            ready: true,
            registry_hash: scope.registryHash,
            v: 1,
            unsafe_paths: [],
            onchange_fields: [],
            access_signature: "a1".repeat(32),
            wrap_key: WRAP_KEY,
        };
        const harness = { reply: async () => ready, scope, ready, prepare: async () => ({}) };
        let active = owner;
        let assurance = scope;
        let readQueueKey = () => null;
        const offline = {
            configureKeyed(_name, config) {
                harness.config = config;
            },
            isOffline: () => false,
            getKeyedReadiness: () => assurance,
            invalidateKeyedReadiness() {
                assurance = null;
            },
        };
        const imports = {
            "@odoo/owl": {
                ...owl,
                effect: () => () => {},
                onWillDestroy: after,
                useListener: () => {},
                usePlugin: (plugin) => (plugin === OfflinePlugin ? offline : null),
            },
            "@web/core/browser/browser": {
                browser: {
                    XMLHttpRequest: browser.XMLHttpRequest,
                    navigator: {},
                    requestIdleCallback: () => 0,
                },
            },
            "@web/core/network/rpc": {
                ...network,
                rpc: async (route, params) => {
                    expect(route).toBe(READY);
                    expect(params).toEqual({ owner: `${owner.db}:${owner.uid}` });
                    return harness.reply(params);
                },
            },
            "@web/core/offline/offline_scope": {
                ...offlineScope,
                offlineHandlers: new Registry(),
                getOfflineBootEpoch: () => null,
                registerPurge: () => () => {},
                getBoundOfflineOwner: () => active,
                isOwnerActive: async (candidate) => candidate === active,
                getQueueKey: async () => readQueueKey(),
                prepareQueueKey: (secret) => {
                    expect(secret === WRAP_KEY).toBe(true);
                    expect.step("prepare queue key");
                    return harness.prepare();
                },
                endOfflineOwner: async (reason) => {
                    expect(reason).toBe("owner_changed");
                    active = null;
                },
            },
            "@web/core/registry": { registry: new Registry() },
            "@web/core/services": { services: new Resource() },
            "@web/core/user": {
                user: { userId: owner.uid, context: { allowed_company_ids: scope.companyIds } },
                userBus,
            },
            "@web/session": { session: { db: owner.db, registry_hash: scope.registryHash } },
        };
        const { loader } = odoo;
        const { crmOfflineService } = loader.factories
            .get("@crm/offline/crm_offline_service")
            .fn((name) => {
                const dependency = imports[name] ?? loader.require(name);
                return overrides[name] ? { ...dependency, ...overrides[name] } : dependency;
            });
        const crm = crmOfflineService.start(
            { bus: new owl.EventBus() },
            { action: {}, orm: {}, pwa, ui: {} }
        );
        crm.owner = owner;
        crm.state.ownerActive = crm.state.availability = crm.strictDurability = true;
        crm.getStore = async () => ({
            async getAccessVersion({ accessVersion }) {
                expect.step("check access version");
                expect(accessVersion).toBe(ACCESS_VERSION);
                return { version: ACCESS_VERSION };
            },
        });
        crm.revalidateData = async () => {
            expect.step("check saved IDs");
            return { scopes: [], accessVersion: ACCESS_VERSION };
        };
        crm.refreshSavedFacts = async () => {
            expect.step("refresh saved facts");
        };
        crm.refreshSavedLeads = async () => {
            expect.step("refresh saved leads");
            return true;
        };
        crm.saveIntakeReadiness = async (_scope, readiness) => {
            expect.step(readiness ? "save readiness" : "clear readiness");
            expect(Object.hasOwn(readiness ?? {}, "wrap_key")).toBe(false);
        };
        return {
            ...harness,
            crm,
            offline,
            setReply: (reply) => {
                harness.reply = reply;
            },
            setPrepare: (prepare) => {
                harness.prepare = prepare;
            },
            setQueueKey: (read) => {
                readQueueKey = read;
            },
        };
    }

    for (const [mode, pipelinePath] of [
        ["browser", "/odoo/crm"],
        ["standalone", "/scoped_app/crm"],
    ]) {
        for (const knownCompany of [true, false]) {
            const update = knownCompany ? "activation" : "cookie fallback";
            test(`Company revocation opens the ${mode} Pipeline after ${update}`, async () => {
                mockLocation.assign(`${pipelinePath}/66?view_type=form`);
                mockMatchMedia({ "display-mode": mode });
                const selection = knownCompany ? [2, 1] : [2, 3];
                const { crm, scope } = makeCoordinator({
                    pwa: { isScopedApp: mode === "standalone" },
                    overrides: {
                        "@web/core/browser/browser": {
                            browser: {
                                navigator: {},
                                location: {
                                    replace: (path) => expect.step(["navigate", path]),
                                    reload: () => expect.step("reload current record"),
                                },
                            },
                        },
                        "@web/core/browser/cookie": {
                            cookie: { set: (...args) => expect.step(["set cookie", ...args]) },
                        },
                        "@web/core/offline/offline_scope": {
                            invalidateBootReadiness: async () =>
                                expect.step("invalidate readiness"),
                        },
                        "@web/core/user": {
                            user: {
                                context: { allowed_company_ids: selection },
                                allowedCompanies: selection.map((id) => ({ id })),
                                async activateCompanies(ids, options) {
                                    await tick();
                                    expect.step(["activate", ids, options]);
                                },
                            },
                        },
                    },
                });
                crm.allowedCompanies = new Set(scope.companyIds);
                await crm.reloadRevokedCompanySelection(
                    { ...scope, revokedCompanyIds: selection.filter((id) => id !== 1) },
                    selection,
                    () => true
                );
                expect.verifySteps([
                    "invalidate readiness",
                    knownCompany
                        ? ["activate", [1], { includeChildCompanies: false, reload: false }]
                        : ["set cookie", "cids", "1"],
                    ["navigate", pipelinePath],
                ]);
            });
        }
    }

    for (const [field, value, description = field] of [
        ["ready", "true"],
        ["registry_hash", "other-registry"],
        ["v", "1"],
        ["unsafe_paths", [false]],
        ["onchange_fields", null],
        ["access_signature", ""],
        ["access_signature", "ab".repeat(31), "short access_signature"],
        ["access_signature", "AB".repeat(32), "uppercase access_signature"],
        ["access_signature", "xy".repeat(32), "non-hex access_signature"],
        ["wrap_key", undefined, "missing wrap_key"],
        ["wrap_key", "xx".repeat(32), "non-hex wrap_key"],
    ]) {
        test(`Readiness with invalid ${description} does not authorize replay`, async () => {
            const { crm, config, scope, ready, setReply } = makeCoordinator();
            setReply(async () => ({ ...ready, [field]: value }));
            config.onCheckStart({ onlineBoot: true });
            expect(await config.revalidate(scope, () => true)).toBe(null);
            expect(crm.state.guardUnavailable).toBe(true);
            expect.verifySteps(["clear readiness"]);
        });
    }

    for (const first of ["queue key", "saved IDs"]) {
        test(`Replay preflight waits for both checks with ${first} ready first`, async () => {
            const { crm, config, scope, ready, setReply, setPrepare } = makeCoordinator();
            const requestStarted = Promise.withResolvers();
            const response = Promise.withResolvers();
            const idsStarted = Promise.withResolvers();
            const ids = Promise.withResolvers();
            const keyStarted = Promise.withResolvers();
            const key = Promise.withResolvers();
            const refresh = Promise.withResolvers();
            const checked = {
                scopes: [{ context: { allowed_company_ids: scope.companyIds } }],
                accessVersion: ACCESS_VERSION,
            };
            after(() => {
                response.resolve(ready);
                ids.resolve(checked);
                key.resolve({});
                refresh.resolve(true);
            });
            setReply(async () => {
                requestStarted.resolve();
                return response.promise;
            });
            setPrepare(() => {
                keyStarted.resolve();
                return key.promise;
            });
            crm.revalidateData = async () => {
                expect.step("check saved IDs");
                idsStarted.resolve();
                return ids.promise;
            };
            crm.refreshSavedLeads = () => {
                expect.step("refresh saved leads");
                return refresh.promise;
            };

            config.onCheckStart({ onlineBoot: true });
            let finished = false;
            const replay = config
                .revalidate(scope, () => true)
                .then((report) => {
                    finished = true;
                    return report;
                });
            await requestStarted.promise;
            expect.verifySteps([]);
            response.resolve(ready);
            await Promise.all([idsStarted.promise, keyStarted.promise]);
            expect.verifySteps(["prepare queue key", "check saved IDs"]);
            if (first === "queue key") {
                key.resolve({});
            } else {
                ids.resolve(checked);
            }
            await tick();
            expect(finished).toBe(false);
            expect.verifySteps([]);
            ids.resolve(checked);
            key.resolve({});
            await tick();
            expect(finished).toBe(false);
            expect.verifySteps(["refresh saved leads"]);
            refresh.resolve(true);
            const report = await replay;
            expect(report.ready).toBe(true);
            expect(Object.hasOwn(report, "wrap_key")).toBe(false);
            expect.verifySteps(["save readiness", "check access version", "refresh saved facts"]);
        });
    }

    test("A valid unready reply checks saved IDs without preparing a queue key", async () => {
        const { config, scope, ready, setReply } = makeCoordinator();
        setReply(async () => ({ ...ready, ready: false }));
        config.onCheckStart({ onlineBoot: true });
        const report = await config.revalidate(scope, () => true);
        expect(report.ready).toBe(false);
        expect(Object.hasOwn(report, "wrap_key")).toBe(false);
        expect.verifySteps([
            "clear readiness",
            "check saved IDs",
            "refresh saved leads",
            "check access version",
            "refresh saved facts",
        ]);
    });

    for (const retained of [true, false]) {
        test(`Desktop reports a ${
            retained ? "retained" : "missing"
        } queue key after drain without readiness traffic`, async () => {
            const { crm, config, scope, ready, setQueueKey, setReply } = makeCoordinator();
            crm.state.keyAvailable = true;
            setQueueKey(() => {
                expect.step("read queue key");
                return retained ? {} : null;
            });
            setReply(async () => {
                expect.step("request readiness");
                return ready;
            });

            await config.renewQueueKey(scope);

            expect(crm.state.keyAvailable).toBe(retained);
            expect.verifySteps(["read queue key"]);
        });
    }

    for (const fence of ["owner ends", "assurance is invalidated"]) {
        test(`Desktop ignores a queue key read when the ${fence} during drain`, async () => {
            const { crm, config, scope, offline, setQueueKey } = makeCoordinator();
            const key = Promise.withResolvers();
            setQueueKey(() => {
                expect.step("read queue key");
                return key.promise;
            });

            const renewal = config.renewQueueKey(scope);
            if (fence === "owner ends") {
                crm.onOwnerEnded(scope.owner, "session_expired");
            } else {
                offline.invalidateKeyedReadiness();
            }
            key.resolve({});
            await renewal;

            expect(crm.state.keyAvailable).toBe(false);
            expect.verifySteps(["read queue key"]);
        });
    }

    test("Phone recovers a missing queue key through readiness after drain", async () => {
        const { crm, config, scope, ready, setReply } = makeCoordinator();
        crm.ui.isSmall = true;
        setReply(async () => {
            expect.step("request readiness");
            return ready;
        });

        await config.renewQueueKey(scope);

        expect.verifySteps(["request readiness", "prepare queue key"]);
    });

    test("Malformed readiness during key renewal withdraws the previous assurance", async () => {
        const { config, scope, ready, offline, setReply } = makeCoordinator();
        setReply(async () => ({ ...ready, wrap_key: null }));
        await config.prepareQueueKey(scope);
        expect(offline.getKeyedReadiness()).toBe(null);
        expect.verifySteps(["clear readiness"]);
    });

    for (const caller of ["revalidate", "prepareQueueKey"]) {
        test(`CRM ${caller} withholds readiness after an authenticated owner change`, async () => {
            const { crm, config, scope, setReply } = makeCoordinator();
            setReply(async () => {
                const error = new network.RPCError("Owner changed");
                error.exceptionName = "odoo.addons.crm.controllers.offline.OfflineOwnerMismatch";
                throw error;
            });
            if (caller === "revalidate") {
                config.onCheckStart({ onlineBoot: true });
                await expect(config.revalidate(scope, () => true)).rejects.toThrow("Owner changed");
            } else {
                await config.prepareQueueKey(scope);
            }
            expect(crm.ownerActive).toBe(false);
            expect.verifySteps([]);
        });
    }
});

describe("Pipeline board", () => {
    class PipelineStage extends Stage {
        _records = [
            { id: 1, name: "New" },
            { id: 2, name: "Qualified" },
        ];
    }

    class PipelineLead extends models.Model {
        _name = LEAD;
        name = fields.Char();
        stage_id = fields.Many2one({ relation: "crm.stage" });
        priority = fields.Selection({
            selection: [
                ["0", "Normal"],
                ["1", "High"],
            ],
        });
        is_rotting = fields.Boolean();
        _records = [
            { id: 1, name: "Still assigned to me", stage_id: 1, priority: "1", is_rotting: true },
            { id: 2, name: "Transferred opportunity", stage_id: 2, priority: "0" },
        ];
    }

    defineModels([PipelineStage, PipelineLead]);
    beforeEach(() => {
        const crypto = Reflect.get(globals, "crypto", window);
        patchWithCleanup(browser, {
            get crypto() {
                return crypto;
            },
        });
    });

    async function mountPipeline({ rotting = false } = {}) {
        const rottingFields = rotting
            ? `<field name="is_rotting"/>
               <progressbar field="priority" colors="{&quot;1&quot;:&quot;success&quot;,&quot;0&quot;:&quot;warning&quot;}"/>`
            : "";
        const view = await mountView({
            type: "kanban",
            resModel: LEAD,
            groupBy: ["stage_id"],
            config: { actionId: 1, actionXmlId: "crm.crm_lead_action_pipeline" },
            arch: `<kanban js_class="crm_kanban" default_order="id">
                ${rottingFields}
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
        });
        return findComponent(view, (component) => component instanceof crmKanbanView.Controller);
    }

    test.tags("desktop");
    test("A healthy multi-card move checks the first moved card for rainbowman", async () => {
        onRpc(LEAD, "web_save", ({ args }) => expect.step(["save", args]));
        onRpc(LEAD, "get_rainbowman_message", ({ args }) => {
            expect.step(["rainbowman", args]);
            return false;
        });
        await makeTestApp();
        MockServer.env[LEAD].create([{ name: "Another opportunity", stage_id: 1, priority: "0" }]);
        const { model } = await mountPipeline();
        await waitFor(".o_kanban_record:contains(Another opportunity)");
        const { root } = model;
        const [source, target] = root.groups;
        const records = [...source.records];
        const ids = records.map(({ resId }) => resId);
        await root.moveRecords(records.map(({ id }) => id).reverse(), null, target.id);
        expect(source.records).toHaveLength(0);
        expect(target.records.map(({ resId }) => resId)).toEqual([...ids, 2]);
        expect.verifySteps([
            ["save", [ids, { stage_id: 2 }]],
            ["rainbowman", [[ids[0]]]],
        ]);
    });

    test.tags("desktop");
    test("A healthy rotting filter applies and clears with native column reads", async () => {
        const domains = [];
        onRpc(LEAD, "web_search_read", ({ kwargs }) => {
            domains.push(kwargs.domain);
        });
        await makeTestApp();
        MockServer.env[LEAD].create([{ name: "Another opportunity", stage_id: 1, priority: "0" }]);
        await mountPipeline({ rotting: true });
        const badge = ".o_kanban_header .badge.text-bg-danger";
        await waitFor(badge);
        expect(getKanbanRecordTexts(0)).toEqual(["Still assigned to me", "Another opportunity"]);
        await contains(badge).click();
        expect(getKanbanRecordTexts(0)).toEqual(["Still assigned to me"]);
        await contains(badge).click();
        expect(getKanbanRecordTexts(0)).toEqual(["Still assigned to me", "Another opportunity"]);
        expect(domains).toEqual([
            ["&", ["stage_id", "=", 1], ["is_rotting", "=", true]],
            [["stage_id", "=", 1]],
        ]);
    });

    test.tags("desktop");
    test("A healthy board withholds a revoked card without replacing the other cards", async () => {
        await mountPipeline();
        const first = await waitFor("article.o_kanban_record:text('Still assigned to me')");
        const secondSelector = "article.o_kanban_record:text('Transferred opportunity')";
        const second = await waitFor(secondSelector);
        const crm = getService("crm_offline");
        expect(crm.isDegraded()).toBe(false);

        crm.state.revokedLeadIds = new Set([1]);
        await waitUntil(() => !first.isConnected);
        expect(queryOne(secondSelector)).toBe(second);
        expect(crm.isDegraded()).toBe(false);
    });

    for (const supersedeRead of [false, true]) {
        test.tags("desktop");
        test(`Mounted Pipeline recovers after ${
            supersedeRead
                ? "a newer replay invalidation supersedes a pending read"
                : "a late replay invalidation"
        }`, async () => {
            mockService("crm_offline", {
                bindOwner: async () => null,
                get ownerActive() {
                    return this.state.ownerActive;
                },
                getStore: () => null,
            });
            const reads = [];
            let replaying = false;
            onRpc(LEAD, "web_read_group", async ({ parent, request }) => {
                if (replaying) {
                    const data = parent();
                    const { id } = await request.json();
                    const reply = Promise.withResolvers();
                    reads.push({ id, ...reply });
                    await reply.promise;
                    return data;
                }
            });
            after(() => reads.forEach(({ resolve }) => resolve()));
            await makeTestApp();
            const crm = getService("crm_offline");
            crm.owner = { epoch: "kanban-replay" };
            crm.state.ownerActive = true;
            const { model } = await mountPipeline();
            await waitFor(".o_kanban_record:contains(Transferred opportunity)");
            expect(getKanbanRecordTexts()).toEqual([
                "Still assigned to me",
                "Transferred opportunity",
            ]);

            const removeAccess = () => MockServer.env[LEAD].unlink([2]);
            replaying = true;
            crm.finishRevalidation();
            await animationFrame();
            expect(reads).toHaveLength(0);
            if (!supersedeRead) {
                removeAccess();
            }
            crm.invalidateReads(supersedeRead ? [] : [2], { forward: false });
            await waitUntil(() => reads.length > 0);
            const loading = '[role="status"]:contains(Loading pipeline results...)';
            await waitFor(loading);
            expect(".o_kanban_record").toHaveCount(0);

            if (supersedeRead) {
                removeAccess();
                crm.invalidateReads([2], { forward: false });
                await waitUntil(() => reads.length > 1);
            }
            const expectedReads = supersedeRead ? 2 : 1;
            crm.finishRevalidation();
            await animationFrame();
            expect(reads).toHaveLength(expectedReads);
            reads.at(-1).resolve();
            await waitFor(".o_kanban_record:contains(Still assigned to me)");
            expect(model.crmLoad.readRevision).toBe(crm.state.readRevision);
            expect(loading).toHaveCount(0);
            expect(getKanbanRecordTexts()).toEqual(["Still assigned to me"]);

            if (supersedeRead) {
                const received = Promise.withResolvers();
                const onResponse = ({ detail }) => {
                    if (detail.data.id === reads[0].id) {
                        received.resolve();
                    }
                };
                rpcBus.addEventListener("RPC:RESPONSE", onResponse);
                after(() => rpcBus.removeEventListener("RPC:RESPONSE", onResponse));
                reads[0].resolve();
                await received.promise;
                await animationFrame();
                expect(getKanbanRecordTexts()).toEqual(["Still assigned to me"]);
            }
            expect(reads).toHaveLength(expectedReads);
        });
    }
});
