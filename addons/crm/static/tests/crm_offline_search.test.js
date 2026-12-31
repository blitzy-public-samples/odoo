import { crmModels, defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { captureChatterMetadata } from "@crm/offline/crm_chatter_offline";
import { CrmKanbanRecord } from "@crm/offline/crm_kanban_record";
import {
    bindCrmOfflineBootRoute,
    fenceCrmActionRecovery,
    getCrmOfflineBootNotice,
    PIPELINE_ACTION_URL,
    PIPELINE_VIEWS_URL,
} from "@crm/offline/crm_offline_boot_check";
import { CrmOfflineHelper, recoverCrmPipeline } from "@crm/offline/crm_offline_helper";
import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { getCrmBootResources } from "@crm/offline/crm_offline_service";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { openCrmOfflineStore } from "@crm/offline/crm_offline_store";
import { CrmControlPanel } from "@crm/views/crm_control_panel";
import { CrmColumnProgress } from "@crm/views/crm_kanban/crm_column_progress";
import { CrmKanbanDynamicGroupList, CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { CrmKanbanRenderer } from "@crm/views/crm_kanban/crm_kanban_renderer";
import { crmListView } from "@crm/views/crm_list/crm_list_view";
import { clearCrmTeamSelection, CrmSearchModel } from "@crm/views/crm_search_model";
import { defineMailModels } from "@mail/../tests/mail_test_helpers";
import { Chatter } from "@mail/chatter/web_portal_project/chatter";
import {
    after,
    animationFrame,
    before,
    beforeEach,
    describe,
    expect,
    freezeTime,
    getCurrent,
    getFixture,
    globals,
    microTick,
    mockDate,
    mockLocation,
    press,
    queryAllTexts,
    queryOne,
    resize,
    test,
    unfreezeTime,
    waitFor,
    waitForNone,
    waitUntil,
} from "@odoo/hoot";
import { mockFetch } from "@odoo/hoot-mock";
import {
    Component,
    effect,
    EventBus,
    onMounted,
    onWillRender,
    onWillStart,
    proxy,
    Resource,
    signal,
    xml,
} from "@odoo/owl";
import {
    contains,
    defineActions,
    defineModels,
    defineParams,
    destroyApp,
    editSearch,
    fields,
    findComponent,
    getKanbanRecordTexts,
    getPagerLimit,
    getPagerValue,
    getService,
    getTestApp,
    makeMockServer,
    makeServerError,
    makeTestApp,
    mockOffline,
    MockServer,
    mockService,
    models,
    mountView,
    mountWithCleanup,
    onRpc,
    pagerNext,
    patchWithCleanup,
    switchView,
    useTestClientAction,
    validateSearch,
    waitUntilIdle,
} from "@web/../tests/web_test_helpers";
import { loadBundle } from "@web/core/assets";
import { browser, location } from "@web/core/browser/browser";
import { router } from "@web/core/browser/router";
import { CRYPTO_ALGO, importReadKey } from "@web/core/crypto";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import {
    getRPCDiskReference,
    prepareRPCDiskHandoff,
    readCachedRPC,
    RPC_ACCESS_STAMP,
    RPCCache,
    setRPCCache,
} from "@web/core/network/rpc_cache";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    endOfflineOwner,
    getOfflineJournal,
    getReadKey,
    isOwnerActive,
    offlineBusyKey,
    prepareQueueKey,
    readRPCBootRows,
    readRPCDiskEntries,
    registerOnlineOwner,
} from "@web/core/offline/offline_scope";
import { x2ManyCommands } from "@web/core/orm_plugin";
import { Registry, registry } from "@web/core/registry";
import { services } from "@web/core/services";
import { user, userBus } from "@web/core/user";
import { _OriginalIndexedDB as IndexedDB, VERSION_TABLE } from "@web/core/utils/indexed_db";
import { deepCopy } from "@web/core/utils/objects";
import { RelationalModel } from "@web/model/relational_model/relational_model";
import { SearchBar } from "@web/search/search_bar/search_bar";
import { session } from "@web/session";
import { Field } from "@web/views/fields/field";
import { KanbanRecord } from "@web/views/kanban/kanban_record";
import { ListRenderer } from "@web/views/list/list_renderer";
import { ViewButton } from "@web/views/view_button/view_button";
import { provideViewButtonHandler } from "@web/views/view_button/view_button_hook";
import { WebClient } from "@web/webclient/webclient";

const ACTION = 1;
const LIST_VIEW_ID = 42;
const PIPELINE = "crm.crm_lead_action_pipeline";
const PATH = "/odoo/crm";
const LEGACY_TEAM = "crm.switcher_team_id";
const FILTER_DOMAIN = [["name", "ilike", "Quote"]];
const GROUPED_READ = "web_read_group";
const PAGE_READ = "web_search_read";

class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
    _records = [{ id: 1, name: "New" }];
}

class Team extends models.Model {
    _name = "crm.team";
    name = fields.Char();
    _records = [
        { id: 1, name: "North" },
        { id: 2, name: "South" },
        { id: 3, name: "East" },
        { id: 4, name: "West" },
    ];

    get_team_switcher_data() {
        return {
            available: true,
            teams: this._filter([]).map(({ id, name }) => ({
                id,
                name,
                switcher_domain: [["team_id", "=", id]],
            })),
        };
    }
}

class Lead extends models.Model {
    _name = "crm.lead";
    name = fields.Char();
    stage_id = fields.Many2one({ relation: "crm.stage" });
    team_id = fields.Many2one({ relation: "crm.team" });
    _records = [
        ...["A", "B", "C", "D", "E"].map((letter, index) => ({
            id: index + 1,
            name: `Quote ${letter}`,
            stage_id: 1,
            team_id: 1,
        })),
        { id: 6, name: "South lead", stage_id: 1, team_id: 2 },
        { id: 7, name: "East lead", stage_id: 1, team_id: 3 },
        { id: 8, name: "North lead", stage_id: 1, team_id: 1 },
    ];
    _views = {
        kanban: `
            <kanban js_class="crm_kanban" default_group_by="stage_id" default_order="name desc" limit="2">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
        [`list,${LIST_VIEW_ID}`]: `
            <list js_class="crm_list" default_order="name desc" limit="2">
                <field name="name"/>
                <field name="team_id" optional="hide"/>
            </list>`,
        form: `<form js_class="crm_form"><field name="name"/></form>`,
        search: `<search><field name="name"/><filter name="quotes" string="Quotes" domain="[('name', 'ilike', 'Quote')]"/></search>`,
    };
}

defineModels({ ...crmModels, CrmLead: Lead, Stage, Team });
defineActions([
    {
        id: ACTION,
        xml_id: PIPELINE,
        path: "crm",
        name: "Pipeline",
        res_model: "crm.lead",
        context: { show_team_switcher: true },
        cache: true,
        mobile_view_mode: "kanban",
        views: [
            [false, "kanban"],
            [false, "list"],
            [false, "form"],
        ],
    },
    {
        id: 2,
        xml_id: "crm.crm_lead_all_leads",
        name: "Leads",
        res_model: "crm.lead",
        context: { show_team_switcher: true },
        cache: true,
        views: [[false, "list"]],
    },
]);

const viewFixtures = new WeakSet();
function describeViewFixture(name, register) {
    describe(name, () => {
        viewFixtures.add(getCurrent().suite);
        defineParams({ actions: [], models: [] });
        register();
    });
}

beforeEach((test) => {
    if (viewFixtures.has(test.parent)) {
        return;
    }
    const { localStorage, Storage } = browser;
    patchWithCleanup(browser, {
        requestIdleCallback: (callback) => queueMicrotask(callback),
        Storage: {
            [Symbol.hasInstance]: (storage) =>
                storage === localStorage || storage instanceof Storage,
        },
    });
    isolateNativeDatabases(["rpc"]);
});

before(isolateReadDatabases);

function isolateReadDatabases() {
    const crypto = Reflect.get(globals, "crypto", window);
    patchWithCleanup(window, {
        get crypto() {
            return crypto;
        },
    });
    isolateNativeDatabases(["offline_queue", "crm_offline"]);
}

function isolateNativeDatabases(names) {
    const crypto = Reflect.get(globals, "crypto", window);
    const factory = Reflect.get(globals, "indexedDB", window);
    const prefix = `hoot-crm-search-${crypto.randomUUID()}-`;
    const databases = new Set();
    const connections = new WeakSet();
    const pending = new Set();
    const scopedName = (name) => (names.includes(name) ? prefix + name : name);
    function track(target, ...events) {
        const { promise, resolve } = Promise.withResolvers();
        pending.add(promise);
        const finish = () => {
            pending.delete(promise);
            resolve();
        };
        for (const event of events) {
            target.addEventListener(event, finish, { once: true });
        }
    }
    function watchConnection({ target: { result: connection } }) {
        if (!connections.has(connection)) {
            connections.add(connection);
            connection.addEventListener("versionchange", () => connection.close(), { once: true });
            const transaction = connection.transaction.bind(connection);
            connection.transaction = (...args) => {
                const tx = transaction(...args);
                track(tx, "complete", "abort");
                return tx;
            };
        }
    }
    patchWithCleanup(factory, {
        open(name, ...args) {
            const scoped = scopedName(name);
            const request = super.open(scoped, ...args);
            if (scoped !== name) {
                databases.add(scoped);
                request.addEventListener("upgradeneeded", watchConnection, { once: true });
                request.addEventListener("success", watchConnection, { once: true });
                track(request, "success", "error");
            }
            return request;
        },
        deleteDatabase(name) {
            const scoped = scopedName(name);
            const request = super.deleteDatabase(scoped);
            if (scoped !== name) {
                track(request, "success", "error");
            }
            return request;
        },
    });
    after(async () => {
        while (databases.size || pending.size) {
            while (pending.size) {
                await Promise.all(pending);
            }
            const used = [...databases];
            databases.clear();
            await Promise.all(
                used.map(
                    (name) =>
                        new Promise((resolve, reject) => {
                            const request = factory.deleteDatabase(name);
                            request.onsuccess = resolve;
                            request.onerror = () => reject(request.error);
                        })
                )
            );
        }
    });
}

async function warmTeamPreference(owner, value) {
    const journal = await getOfflineJournal();
    await journal.withOwner(owner, () => browser.localStorage.setItem(LEGACY_TEAM, value));
}

function waitForMountedPipelineAction({ actionId, viewType }) {
    const action = getService("action");
    return waitUntil(
        () => {
            const controller = action.currentController;
            return (
                controller?.isMounted &&
                controller.action.id === actionId &&
                controller.props.type === viewType &&
                controller.action
            );
        },
        { message: `The captured ${viewType} pipeline did not mount` }
    );
}

async function setupPipeline({ withDisk = false } = {}) {
    const initialTeam = browser.localStorage.getItem(LEGACY_TEAM);
    let search;
    let kanban;
    let acceptCapture;
    let capturedPipeline;
    let held;
    let disk;
    const requests = [];
    const reads = [];
    const caches = new Set();
    after(async () => {
        if (caches.size) {
            for (const cache of caches) {
                cache.retire();
            }
            setRPCCache(null);
        }
        held?.resolve();
        await disk?.mutex?.getUnlockedDef();
    });
    patchWithCleanup(CrmSearchModel.prototype, {
        setup() {
            super.setup(...arguments);
            search = this;
        },
    });
    patchWithCleanup(CrmKanbanModel.prototype, {
        setup() {
            super.setup(...arguments);
            kanban = this;
        },
    });
    mockService("crm_offline", {
        isPhoneOrApp: () => false,
        async capture(method, args, token, savedAt) {
            const saved = await super.capture(method, args, token, savedAt);
            if (saved && method === "savePipeline") {
                acceptCapture?.(args[0]);
            }
            return saved;
        },
        readSaved(method, args, token) {
            reads.push([method, args]);
            return super.readSaved(method, args, token);
        },
    });
    onRpc("/*", (request) => {
        const path = new URL(request.url).pathname;
        if (path.startsWith("/crm/offline/") || path.includes("get_team_switcher_data")) {
            requests.push(path);
        }
    });
    for (const method of [GROUPED_READ, PAGE_READ]) {
        onRpc("crm.lead", method, async ({ kwargs }) => {
            requests.push({ method, kwargs });
            await held?.promise;
        });
    }
    await makeMockServer();
    const diskWrites = new Set();
    const resetRpcCache = (readKey = session.browser_cache_secret) => {
        const cache = new RPCCache("rpc", session.registry_hash, readKey);
        cache.indexedDB = disk;
        caches.add(cache);
        setRPCCache(cache);
    };
    if (withDisk) {
        disk = new IndexedDB("rpc", session.registry_hash + CRYPTO_ALGO);
        await disk.invalidate();
        patchWithCleanup(disk, {
            async write(table, key, value) {
                await super.write(table, key, value);
                diskWrites.add(key);
            },
        });
        resetRpcCache();
    }
    await mountWithCleanup(WebClient);
    const crm = getService("crm_offline");
    await crm.initialization;
    const store = await crm.getStore();
    await store.clearReadData({ allCompanies: true });
    await crm.refreshSavedFacts(store, crm.generation);
    if (initialTeam !== null) {
        await warmTeamPreference(crm.owner, initialTeam);
    }
    const action = getService("action");
    return {
        crm,
        store,
        requests,
        reads,
        search: () => search,
        kanban: () => kanban,
        loadMoreInFirstColumn(remaining) {
            const [{ id }] = kanban.root.groups;
            const button = remaining ? `button:contains('${remaining} remaining')` : "button";
            return contains(
                `.o_kanban_group[data-id="${id}"] .o_kanban_load_more ${button}`
            ).click();
        },
        disk,
        resetRpcCache,
        async useDiskOnlyCache(observe, { holdGroupedMiss = false } = {}) {
            onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }), {
                pure: true,
            });
            const cache = RPCCache.forOfflineBoot("rpc", session.registry_hash, await getReadKey());
            cache.indexedDB = disk;
            caches.add(cache);
            rpc.setCache({
                read(table, key, fallback, settings) {
                    observe?.(table, key);
                    const saved = cache.readDiskOnly(table, key, settings);
                    return holdGroupedMiss && table === GROUPED_READ
                        ? saved.catch((error) => {
                              if (!(error instanceof ConnectionLostError)) {
                                  throw error;
                              }
                              return fallback();
                          })
                        : saved;
                },
                invalidate: (tables) => cache.invalidate(tables),
            });
            return cache;
        },
        open: (viewType, options, selector = ACTION) =>
            action.doAction(selector, { clearBreadcrumbs: true, viewType, ...options }),
        async waitForSavedGroupRead(teamId) {
            const { kwargs } = requests.findLast(
                ({ method, kwargs }) =>
                    method === GROUPED_READ && kwargs.context.default_team_id === teamId
            );
            const key = rpcKey(`/web/dataset/call_kw/crm.lead/${GROUPED_READ}`, {
                model: "crm.lead",
                method: GROUPED_READ,
                args: [],
                kwargs,
            });
            await waitUntil(() => diskWrites.has(key), {
                message: "The grouped read did not reach the RPC disk cache",
            });
            return key;
        },
        waitForSavedDiskData(references) {
            return waitUntil(
                () => references.length && references.every(({ key }) => diskWrites.has(key)),
                {
                    message: "The captured pipeline reads did not reach the RPC disk cache",
                }
            );
        },
        async saveBootReadiness(scope = "/odoo", proof) {
            const { owner } = crm;
            const registryHash = session.registry_hash;
            const readKey = await getReadKey();
            if (!proof) {
                const pipeline = capturedPipeline;
                const data = await getPipelineDiskReads(crm, pipeline);
                const pipelineAction = await waitForMountedPipelineAction(pipeline);
                const references = crm.pipelineBootReferences(pipeline, null, pipelineAction);
                proof = await readBootProof(crm, pipeline, data, references, registryHash, readKey);
                if (!proof) {
                    throw new Error("The captured pipeline has no exact committed boot proof");
                }
            }
            const { actionParams, viewParams, inputs } = proof;
            const generation = browser.crypto.randomUUID();
            const resources = [];
            const context = {
                owner,
                scope,
                generation,
                registryHash,
                resources,
                readRouteRpc: rpc,
                readRouteViews: getService("view").loadViews,
                getCompanyIds: () => user.context.allowed_company_ids,
            };
            const currentStore = await crm.getStore();
            expect(
                await currentStore.saveReadiness({
                    ...context,
                    epoch: owner.epoch,
                    actionParams,
                    viewParams,
                    inputs,
                })
            ).toBe(true);
            const journal = await getOfflineJournal();
            expect(
                await journal.setBootReady(owner, scope, { generation, registryHash, resources })
            ).toBe(true);
            return { context, actionParams, viewParams, inputs };
        },
        async capture(
            run,
            matches = () => true,
            message = "The requested pipeline state was not saved"
        ) {
            let captured;
            acceptCapture = (pipeline) => {
                if (!captured && matches(pipeline)) {
                    captured = pipeline;
                    capturedPipeline = pipeline;
                }
            };
            try {
                await run();
                return await waitUntil(() => captured, { message });
            } finally {
                acceptCapture = null;
            }
        },
        goOffline() {
            held ??= Promise.withResolvers();
            crm.state.crmLost = true;
        },
        goOnline() {
            held?.resolve();
            held = undefined;
            crm.state.crmLost = false;
        },
    };
}

test.tags("desktop");
test("Publish the lazy Kanban before mount and prepare only the latest rendered board at idle", async () => {
    const h = await setupPipeline({ withDisk: true });
    const idle = [];
    let holdIdle = true;
    patchWithCleanup(browser, {
        requestIdleCallback(callback) {
            return holdIdle ? idle.push(callback) : super.requestIdleCallback(callback);
        },
    });
    const prepared = [];
    const serialized = [];
    patchWithCleanup(CrmKanbanModel.prototype, {
        _snapshotCrmPipeline(root) {
            prepared.push(root.id);
            return super._snapshotCrmPipeline(...arguments);
        },
    });
    patchWithCleanup(CrmSearchModel.prototype, {
        recordPipelineRender(pipeline) {
            serialized.push(pipeline.leadIds);
            return super.recordPipelineRender(...arguments);
        },
    });
    const panelStarted = Promise.withResolvers();
    const allowPanel = Promise.withResolvers();
    after(() => allowPanel.resolve());
    patchWithCleanup(CrmControlPanel.prototype, {
        setup() {
            super.setup(...arguments);
            onWillStart(() => {
                panelStarted.resolve();
                return allowPanel.promise;
            });
        },
    });
    const opening = h.open("kanban");
    await panelStarted.promise;
    const model = h.kanban();
    await waitUntil(() => model.crmLoad?.rendered);
    expect(model.env.crmKanbanController.modelOptions.lazy).toBe(true);
    expect(h.crm.isDegraded()).toBe(false);
    expect(model.root.records.map(({ data }) => data.name)).toInclude("Quote E");
    expect(model.crmLoad.kanbanMounted).toBe(undefined);
    expect(".o_kanban_record").toHaveCount(0);
    expect(prepared).toEqual([]);
    expect(serialized).toEqual([]);

    allowPanel.resolve();
    await opening;
    await waitFor(".o_kanban_record:text('Quote E')");
    expect(model.crmLoad.kanbanMounted).toBe(true);
    expect(".o_crm_offline_helper").toHaveCount(0);
    await selectTeam("South");
    await waitFor(".o_kanban_record:text('South lead')");
    expect(prepared).toEqual([]);
    expect(serialized).toEqual([]);

    const saved = await h.capture(() => {
        holdIdle = false;
        idle.forEach((callback) => callback());
        expect(prepared).toEqual([model.root.id]);
        expect(serialized).toEqual([[6]]);
    });
    expect(saved).toMatchObject({ teamId: 2, leadIds: [6] });
});

function pipelineRevalidationScope({ owner, companySelection }) {
    return {
        owner,
        registryHash: session.registry_hash,
        companyIds: companySelection,
        allowedCompanyIds: companySelection,
        revokedCompanyIds: [],
        registryChanged: false,
    };
}

for (const first of ["local", "peer"]) {
    test.tags("desktop");
    test(`Save the revalidated Kanban without waiting for idle (${first} check finishes first)`, async () => {
        const h = await setupPipeline();
        const { crm } = h;
        const previous = await h.capture(() => h.open("kanban"));
        const scope = pipelineRevalidationScope(crm);
        const peer = new crm.constructor({ ...crm.env, bus: new EventBus() }, crm.env.services, {
            offline: crm.offline,
        });
        peer.owner = crm.owner;
        peer.state.ownerActive = true;
        const peerStore = await peer.getStore();
        const signature = "3a".repeat(32);
        expect(await peerStore.clearReadData({ allCompanies: true })).toBe(true);
        expect(await peerStore.saveAccessSignature(signature)).toBe(true);
        crm.onPeerReadInvalidation(crm.owner.epoch);
        mockGuardReadiness(scope, signature);

        const idle = [];
        let captured;
        patchWithCleanup(browser, {
            requestIdleCallback: (callback) => idle.push(callback),
        });
        patchWithCleanup(crm, {
            async recordPipelineRender() {
                captured = await super.recordPipelineRender(...arguments);
                return captured;
            },
        });
        let model;
        const saved = await h.capture(async () => {
            const checks = Object.entries({ local: crm, peer }).map(([name, tab]) => {
                const gate = Promise.withResolvers();
                after(gate.resolve);
                patchWithCleanup(tab, {
                    async requestReadiness() {
                        await gate.promise;
                        return super.requestReadiness(...arguments);
                    },
                });
                tab.beginRevalidation();
                return { name, gate, tab, task: tab.revalidate(scope) };
            });
            const early = checks.find(({ name }) => name === first);
            const late = checks.find(({ name }) => name !== first);
            for (const { gate, tab, task } of [early, late]) {
                expect(tab.canCapture()).toBe(false);
                gate.resolve();
                expect((await task)?.registryHash).toBe(scope.registryHash);
            }
            model = h.kanban();
            await waitUntil(() => captured !== undefined || model.crmPipelineCaptureScheduled);
            expect(idle).toHaveLength(0);
            if (idle.length) {
                idle.shift()();
                await waitUntil(() => captured !== undefined || idle.length);
                idle.splice(0).forEach((callback) => callback());
            }
        });
        expect(crm.isLoadCurrent(model.crmLoad)).toBe(true);
        expect(await peerStore.getPipeline(previous)).toEqual(saved);
    });
}

test("A changed reconnect signature purges the Pipeline and fences a stale tab", async () => {
    const h = await setupPipeline();
    const { crm, store } = h;
    const stale = await h.capture(() => h.open("kanban"));
    const scope = pipelineRevalidationScope(crm);
    const peer = await store.forCompanyScope(scope.companyIds);
    const { version: accessVersion } = await peer.getAccessVersion();
    expect(await peer.saveAccessSignature("3a".repeat(32))).toBe(true);
    const signature = "4b".repeat(32);
    mockGuardReadiness(scope, signature);
    const network = Promise.withResolvers();
    after(network.resolve);
    onRpc("crm.lead", GROUPED_READ, () => network.promise);

    crm.beginRevalidation();
    expect(crm.canUseSavedData()).toBe(false);
    expect((await crm.revalidate(scope))?.registryHash).toBe(scope.registryHash);
    expect(await peer.getAccessSignature()).toBe(signature);
    expect((await peer.getAccessVersion()).version).not.toBe(accessVersion);
    expect(await peer.getPipeline(stale)).toBe(undefined);
    expect(await peer.savePipeline(stale, { accessVersion })).toBe(false);
    expect(await peer.getPipeline(stale)).toBe(undefined);
    const fresh = await h.capture(() => network.resolve());
    expect(await peer.getPipeline(stale)).toEqual(fresh);
});

for (const firstSource of ["network", "disk"]) {
    test(`Save the Kanban render after the boot scope check completes (${firstSource} first)`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const { owner } = h.crm;
        const registryHash = session.registry_hash;
        const companies = user.context.allowed_company_ids;
        const signature = "6c".repeat(32);
        await h.store.saveAccessSignature(signature);
        const releaseScope = Promise.withResolvers();
        after(releaseScope.resolve);
        let revalidation;
        const checkScope = () => {
            onRpc("/crm/offline/ready", async () => {
                await releaseScope.promise;
                return guardReadiness(registryHash, signature);
            });
            h.crm.beginRevalidation({ onlineBoot: true });
            revalidation = h.crm.revalidate({
                owner,
                registryHash,
                companyIds: companies,
                allowedCompanyIds: companies,
                revokedCompanyIds: [],
                registryChanged: false,
            });
        };
        let kanbanCaptures = 0;
        const observeCaptures = () =>
            patchWithCleanup(h.store, {
                async savePipeline(pipeline, ...args) {
                    const saved = await super.savePipeline(pipeline, ...args);
                    if (saved && pipeline.viewType === "kanban") {
                        kanbanCaptures++;
                    }
                    return saved;
                },
            });
        let opening;
        if (firstSource === "disk") {
            const previous = await h.capture(() => h.open("kanban"));
            expect(previous.teamId).toBe(1);
            await h.waitForSavedGroupRead(previous.teamId);
            await h.capture(
                () => switchView("list"),
                ({ viewType }) => viewType === "list"
            );
            h.resetRpcCache();
            MockServer.env["crm.lead"].write([5], { name: "Quote E revised" });
            observeCaptures();
            const releaseReply = Promise.withResolvers();
            after(releaseReply.resolve);
            onRpc("crm.lead", GROUPED_READ, () => releaseReply.promise);
            opening = switchView("kanban");
            await waitUntil(() => h.kanban()?.crmLoad?.initialSource?.source === "disk", {
                message: "The Kanban did not load from disk",
            });
            await waitFor(".o_kanban_record:contains(Quote E)");
            expect(getKanbanRecordTexts()).toEqual(["Quote E", "Quote D"]);
            const load = h.kanban().crmLoad;
            checkScope();
            releaseReply.resolve();
            await waitUntil(() => load.networkSource?.source === "network", {
                message: "The disk-first Kanban did not receive its network reply",
            });
        } else {
            observeCaptures();
            patchWithCleanup(CrmKanbanModel.prototype, {
                _afterCrmLoad(token) {
                    if (!revalidation && token?.networkSource) {
                        checkScope();
                    }
                    return super._afterCrmLoad(...arguments);
                },
            });
            opening = h.open("kanban");
            await waitUntil(() => Boolean(revalidation));
        }
        expect(h.crm.state.checkingOnlineBoot).toBe(true);
        expect((await h.store.getPipeline())?.viewType).toBe(
            firstSource === "disk" ? "list" : undefined
        );
        expect(kanbanCaptures).toBe(0);
        const saved = await h.capture(async () => {
            releaseScope.resolve();
            expect((await revalidation).registryHash).toBe(registryHash);
            await opening;
        });
        if (firstSource === "disk") {
            await waitFor(".o_kanban_record:contains(Quote E revised)");
            expect(getKanbanRecordTexts()).toEqual(["Quote E revised", "Quote D"]);
        }
        expect(saved.actionId).toBe(ACTION);
        expect(saved.viewType).toBe("kanban");
        expect(saved.bootData.map(({ table }) => table)).toInclude(GROUPED_READ);
        expect(await h.store.getPipeline()).toEqual(saved);
        expect(kanbanCaptures).toBe(1);
    });
}

test.tags("mobile");
test("Phone opens a lead when a scope refresh replaces the first pipeline read", async () => {
    const { crm, kanban, open } = await setupPipeline();
    const { owner, companySelection: companies } = crm;
    const registryHash = session.registry_hash;
    patchWithCleanup(crm, { isPhoneOrApp: () => true });
    onRpc("/web/session/get_session_info", () => ({
        db: owner.db,
        uid: owner.uid,
        is_internal_user: true,
        registry_hash: registryHash,
        user_companies: {
            current_company: user.activeCompany.id,
            allowed_companies: Object.fromEntries(companies.map((id) => [id, { id }])),
        },
    }));
    mockGuardReadiness({ owner, registryHash }, "4c".repeat(32));
    onRpc("crm.lost.reason", "search_read", () => []);
    crm.beginRevalidation({ onlineBoot: true });
    await crm.revalidate({
        owner,
        registryHash,
        companyIds: companies,
        allowedCompanyIds: companies,
        revokedCompanyIds: [],
        registryChanged: false,
    });
    expect(crm.canCapture()).toBe(true);

    const firstRequest = Promise.withResolvers();
    const firstReply = Promise.withResolvers();
    after(firstReply.resolve);
    let reads = 0;
    onRpc("crm.lead", GROUPED_READ, async () => {
        if (++reads === 1) {
            firstRequest.resolve();
            await firstReply.promise;
        }
    });
    const opening = open("kanban");
    await firstRequest.promise;
    const firstLoad = kanban().crmLoad;
    expect(firstLoad.held()).toBe(false);
    rpcBus.trigger("CLEAR-CACHES");
    await crm.historyClear;
    await waitUntil(() => kanban().crmLoad !== firstLoad && kanban().crmLoad.rendered);
    const card = ".o_kanban_record:contains(Quote E)";
    await waitFor(card);
    await opening;
    await contains(card).click();
    expect(await waitFor(".o_form_view .o_field_widget[name='name'] input")).toHaveValue("Quote E");
});

for (const title of [
    "Kanban opens a saved lead without a generic form visit and refuses a history-only card",
    "Kanban opens a saved lead and shows the local helper for a history-only card",
]) {
    test.tags("mobile");
    test(title, checkHistoryOnlyKanbanCard);
}

async function checkHistoryOnlyKanbanCard() {
    const setOffline = mockOffline();
    const h = await setupPipeline();
    const savedCard = ".o_kanban_record:contains(Quote E)";
    const historyOnlyCard = ".o_kanban_record:contains(Quote D)";
    const leadName = ".o_form_view .o_field_widget[name='name']";
    const status = ".o_crm_offline_status_text";
    const openQuotes = () => h.open("kanban", { additionalContext: { search_default_quotes: 1 } });
    let leadCaptured = false;
    patchWithCleanup(h.crm, {
        async capture(method, args) {
            const saved = await super.capture(...arguments);
            if (saved && method === "saveLead" && args[0] === 5) {
                leadCaptured = true;
            }
            return saved;
        },
    });

    await h.capture(openQuotes);
    await contains(savedCard).click();
    expect(await waitFor(`${leadName} input`)).toHaveValue("Quote E");
    await waitUntil(() => leadCaptured);
    expect((await h.store.getLead(5))?.data.records[0]).toMatchObject({ id: 5, name: "Quote E" });
    expect(await h.store.saveHistory(4, { fields: {} })).toBe(true);
    expect(await h.store.getLead(4)).toBe(undefined);

    await h.capture(openQuotes);
    await waitFor(historyOnlyCard);
    patchWithCleanup(h.crm.offline, {
        isAvailableOffline(actionId, viewType, resId) {
            if (actionId === ACTION && viewType === "form" && resId) {
                return resId === 4;
            }
            return super.isAvailableOffline(...arguments);
        },
    });
    await setOffline(true);
    await waitUntil(() => h.crm.isLeadSaved(5) && h.crm.state.visibleLeadRead?.pending === null);
    await animationFrame();
    expect(savedCard).not.toHaveClass("o_disabled_offline");
    expect(savedCard).not.toHaveAttribute("aria-disabled", "true");
    expect(historyOnlyCard).not.toHaveClass("o_disabled_offline");
    expect(historyOnlyCard).not.toHaveAttribute("aria-disabled", "true");
    expect(historyOnlyCard).toHaveAttribute("data-crm-offline-action", "recovery");
    const board = h.crm.action.currentController;
    const boardCards = getKanbanRecordTexts();
    const formRequests = [];
    const onRequest = ({ detail: { url } }) => {
        if (/\/crm\.lead\/(web_read|get_views)$/.test(url)) {
            formRequests.push(url);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", onRequest);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", onRequest));

    const helper = ".o_crm_offline_helper";
    const back = `${helper} button[data-crm-offline-action='recovery']`;
    const openHelperAndGoBack = async () => {
        await contains(historyOnlyCard).click();
        await waitFor(back);
        expect(`${helper} [role='status']`).toHaveText("This lead isn't saved on this device.");
        expect(back).toHaveText("Back");
        expect(".o_form_view, .o-mail-Chatter").toHaveCount(0);
        expect(leadName).toHaveCount(0);
        expect(h.crm.action.currentController).toBe(board);
        await contains(back).click();
        await waitFor(historyOnlyCard);
        expect(helper).toHaveCount(0);
        expect(getKanbanRecordTexts()).toEqual(boardCards);
        expect(h.crm.action.currentController).toBe(board);
        expect(formRequests).toEqual([]);
    };

    h.crm.announce("unsaved_page");
    await openHelperAndGoBack();
    await contains(".o_crm_offline_status_actions button[aria-expanded]").click();
    expect(status).toHaveText(/That page isn't saved on this device\./);
    expect(status).not.toHaveText(/Not saved on this device\./);

    h.crm.announce("search_unavailable");
    await openHelperAndGoBack();
    expect(status).toHaveText(/Search needs a connection\./);
    await contains(savedCard).click();
    expect(await waitFor(leadName)).toHaveText("Quote E");
    expect(status).toHaveText(/Saved (at|\w{3}) \d{2}:\d{2}/);
    expect(status).not.toHaveText(/Search needs a connection\./);
    expect(status).not.toHaveText(/Not saved on this device\./);
}

for (const outcome of ["saved", "missing", "unavailable", "retired"]) {
    test(`An immediate Kanban card tap without RAM membership: ${outcome}`, async () => {
        const setOffline = mockOffline();
        const h = await setupPipeline();
        const openQuotes = () =>
            h.open("kanban", { additionalContext: { search_default_quotes: 1 } });
        const targetId = outcome === "missing" ? 4 : 5;
        const card = `.o_kanban_record:contains(Quote ${outcome === "missing" ? "D" : "E"})`;
        const lead = ".o_form_view .o_field_widget[name='name']";
        const helper = ".o_crm_offline_helper";
        const membership = Promise.withResolvers();
        const release = Promise.withResolvers();
        const bulk = Promise.withResolvers();
        after(() => {
            release.resolve();
            bulk.resolve();
        });

        await h.capture(openQuotes);
        await contains(".o_kanban_record:contains(Quote E)").click();
        expect(await waitFor(`${lead} input`)).toHaveValue("Quote E");
        await waitUntil(() => h.crm.state.leadIds.has(5), {
            message: "The online form did not save Quote E",
        });
        if (!(await h.store.getLead(5))) {
            throw new Error("Quote E has no saved lead snapshot");
        }
        await h.capture(openQuotes);
        patchWithCleanup(h.store, {
            async getSnapshotMembership(ids, options) {
                if (ids.length === 1 && ids[0] === targetId) {
                    membership.resolve();
                    await release.promise;
                    if (outcome === "unavailable") {
                        return;
                    }
                } else {
                    await bulk.promise;
                }
                return super.getSnapshotMembership(ids, options);
            },
        });
        h.crm.state.leadIds.clear();
        await setOffline(true);
        await waitUntil(() => h.crm.state.visibleLeadRead?.pending?.has(targetId));
        expect(card).not.toHaveAttribute("aria-disabled", "true");
        if (outcome === "unavailable") {
            await press(["Alt", "q"]);
            await waitFor(".o_crm_offline_status_text:contains('Search needs a connection.')");
        }
        if (outcome === "saved") {
            queryOne(card).focus();
            await press("Enter");
        } else {
            await contains(card).click();
        }
        expect(".o_crm_offline_status_text").not.toHaveText(/Not saved on this device\./);
        await membership.promise;
        expect(lead).toHaveCount(0);
        expect(helper).toHaveCount(0);
        if (outcome === "retired") {
            h.crm.beginLoad();
        }
        release.resolve();
        if (outcome === "saved") {
            expect(await waitFor(lead)).toHaveText("Quote E");
        } else if (outcome === "missing") {
            expect(await waitFor(`${helper} [role=status]`)).toHaveText(
                "This lead isn't saved on this device."
            );
            expect(lead).toHaveCount(0);
            const back = `${helper} button[data-crm-offline-action='recovery']`;
            expect(back).toHaveText("Back");
            await contains(back).click();
            await waitFor(card);
            expect(helper).toHaveCount(0);
            expect(card).toHaveAttribute("data-crm-offline-action", "recovery");
            expect(card).not.toHaveAttribute("aria-disabled", "true");
        } else {
            await animationFrame();
            expect(lead).toHaveCount(0);
            expect(helper).toHaveCount(0);
            expect(".o_crm_offline_status_text").not.toHaveText(/Not saved on this device\./);
            if (outcome === "unavailable") {
                expect(".o_crm_offline_status_text").toHaveText(/Search needs a connection\./);
            }
        }
    });
}

for (const scenario of [
    "successful cache clear during readiness",
    "failed cache clear during readiness",
    "cache clear before readiness",
]) {
    test.tags("mobile");
    test(`Phone boot with a ${scenario}`, async () => {
        const clearFirst = scenario === "cache clear before readiness";
        const clearFails = scenario === "failed cache clear during readiness";
        const setOffline = mockOffline();
        const h = await setupPipeline();
        const { crm, store } = h;
        const companies = user.context.allowed_company_ids;
        const firstRequested = Promise.withResolvers();
        const firstReply = Promise.withResolvers();
        const nextReply = Promise.withResolvers();
        const finishClear = Promise.withResolvers();
        after(() => {
            firstReply.resolve();
            nextReply.resolve();
            finishClear.resolve();
        });
        expect(await store.saveHistory(4, { fields: {} })).toBe(true);
        let requests = 0;
        patchWithCleanup(crm, { isPhoneOrApp: () => true });
        patchWithCleanup(store, {
            async clearReadData(options) {
                if (options.preserveAccessSignature) {
                    if (clearFails) {
                        return false;
                    }
                    if (clearFirst) {
                        await finishClear.promise;
                    }
                }
                return super.clearReadData(options);
            },
        });
        onRpc("/web/session/get_session_info", () => ({
            db: session.db,
            uid: user.userId,
            is_internal_user: true,
            registry_hash: session.registry_hash,
            user_companies: {
                allowed_companies: Object.fromEntries(companies.map((id) => [id, { id }])),
                current_company: companies[0],
            },
        }));
        onRpc("/crm/offline/ready", async () => {
            if (++requests === 1) {
                firstRequested.resolve();
                await firstReply.promise;
            } else {
                await nextReply.promise;
            }
            return { ...guardReadiness(session.registry_hash, "a1".repeat(32)), ready: true };
        });
        onRpc("crm.lost.reason", "search_read", () => []);

        if (clearFails) {
            await h.open("kanban");
            await waitFor(".o_kanban_renderer .o_kanban_record:contains(Quote E)");
        }
        if (clearFirst) {
            rpcBus.trigger("CLEAR-CACHES");
        }
        const boot = crm.offline.revalidateKeyed(CRM_OFFLINE_HANDLER, { onlineBoot: true });
        if (!clearFirst) {
            await firstRequested.promise;
        }
        const opening = clearFails ? undefined : h.open("kanban");
        await waitUntil(() => h.kanban()?.crmLoad);
        if (!clearFirst) {
            rpcBus.trigger("CLEAR-CACHES");
        }
        finishClear.resolve();
        await crm.historyClear;
        if (clearFirst) {
            await firstRequested.promise;
            expect(crm.state.checking).toBe(true);
        } else {
            firstReply.resolve();
            await boot;
        }
        expect(crm.isDegraded()).toBe(false);
        expect(crm.requiresNetworkRead()).toBe(true);
        expect(crm.canUseSavedData()).toBe(false);
        expect(crm.checkedCompanies).toBe(false);

        if (clearFails) {
            expect(String(crm.state.scopeReason)).toBe(
                "Odoo couldn't check your saved CRM data. Reopen CRM online."
            );
            expect(await store.getHistoryMetadata(4)).toMatchObject({ fields: {} });
            expect(requests).toBe(1);
            await setOffline(true);
            expect(crm.isDegraded()).toBe(true);
            expect(crm.canUseSavedData()).toBe(false);
            expect(await crm.readSaved("getHistoryMetadata", [4])).toBe(undefined);
        } else {
            expect(".o_kanban_renderer").toHaveCount(0);
            const expected = clearFirst ? 1 : 2;
            await waitUntil(() => requests === expected, {
                message: "The expected readiness check did not start",
            });
            firstReply.resolve();
            nextReply.resolve();
            await opening;
            await waitFor(".o_kanban_renderer .o_kanban_record:contains(Quote E)");
            expect(getKanbanRecordTexts()).toEqual(["South lead", "Quote E"]);
            expect(crm.checkedCompanies).toBe(true);
            expect(crm.requiresNetworkRead()).toBe(false);
            expect(".o_crm_offline_helper").toHaveCount(0);
            expect(requests).toBe(expected);
        }
    });
}

for (const signatureChanged of [false, true]) {
    test.tags("mobile");
    test(`Mobile warm after a late cache clear and ${
        signatureChanged ? "changed" : "unchanged"
    } access`, async () => {
        const setOffline = mockOffline();
        const h = await setupPipeline();
        const { crm, store } = h;
        const { owner, companySelection: companies } = crm;
        const registryHash = session.registry_hash;
        const scope = {
            owner,
            registryHash,
            companyIds: companies,
            allowedCompanyIds: companies,
            revokedCompanyIds: [],
            registryChanged: false,
        };
        const id = 5;
        const card = ".o_kanban_record:contains(Quote E)";
        const name = ".o_form_view .o_field_widget[name='name']";
        const openQuotes = () =>
            h.open("kanban", { additionalContext: { search_default_quotes: 1 } });
        const searches = [];
        const captured = Promise.withResolvers();
        let refresh;
        let signature = "a1".repeat(32);
        patchWithCleanup(crm, {
            isPhoneOrApp: () => true,
            async capture(method, args) {
                const saved = await super.capture(...arguments);
                if (saved && method === "saveLead" && args[0] === id) {
                    captured.resolve();
                }
                return saved;
            },
            refreshSavedLeads(...args) {
                return (refresh = super.refreshSavedLeads(...args));
            },
        });
        mockGuardReadiness(scope, () => signature);
        onRpc("crm.lost.reason", "search_read", () => []);
        onRpc("crm.lead", "search", ({ args, kwargs }) => {
            const [[field, operator, ids]] = args[0];
            searches.push([
                field,
                operator,
                ids.toSorted((a, b) => a - b),
                kwargs.context.active_test,
            ]);
        });
        async function revalidate() {
            crm.beginRevalidation({ onlineBoot: true });
            expect((await crm.revalidate(scope))?.registryHash).toBe(registryHash);
            await refresh;
        }

        await revalidate();
        expect(await store.saveHistory(4, { fields: {} })).toBe(true);
        const beforeClear = await store.getAccessVersion();
        rpcBus.trigger("CLEAR-CACHES");
        await crm.historyClear;
        const afterClear = await store.getAccessVersion();
        expect(afterClear.version).not.toBe(beforeClear.version);
        expect(await store.getHistoryMetadata(4)).toBe(undefined);
        expect(await store.getAccessSignature()).toBe(signature);

        await h.capture(openQuotes);
        await contains(card).click();
        await captured.promise;
        expect((await store.getLead(id))?.data.records[0]).toMatchObject({ id, name: "Quote E" });
        expect(await store.saveHistory(id, { fields: {} })).toBe(true);
        await h.capture(openQuotes);

        if (signatureChanged) {
            signature = "b2".repeat(32);
        }
        await revalidate();
        expect(await store.getAccessSignature()).toBe(signature);
        if (signatureChanged) {
            expect(await store.getLead(id)).toBe(undefined);
            expect(await store.getHistoryMetadata(id)).toBe(undefined);
            expect((await store.getAccessVersion()).version).not.toBe(afterClear.version);
            expect(searches).toEqual([]);
        } else {
            expect(searches).toEqual([["id", "in", [4, id], false]]);
            expect((await store.getAccessVersion()).version).toBe(afterClear.version);
            expect(await store.getHistoryMetadata(id)).toMatchObject({ fields: {} });
            await setOffline(true);
            await waitUntil(() => crm.isLeadSaved(id));
            await contains(card).click();
            expect(await waitFor(`${name}:contains(Quote E)`)).toHaveText("Quote E");
        }
    });
}

function rpcKey(url, params) {
    return getRPCDiskReference(url, params).key;
}

function guardReadiness(registryHash, accessSignature) {
    return {
        v: 1,
        ready: false,
        registry_hash: registryHash,
        access_signature: accessSignature,
        unsafe_paths: [],
        onchange_fields: [],
        wrap_key: "12".repeat(32),
    };
}

function mockGuardReadiness({ owner, registryHash }, signature) {
    onRpc("/crm/offline/ready", async (request) => {
        const { params } = await request.json();
        expect(params).toEqual({ owner: `${owner.db}:${owner.uid}` });
        return guardReadiness(
            registryHash,
            typeof signature === "function" ? signature() : signature
        );
    });
}

function markOfflineBoot({ owner, generation }) {
    const root = document.documentElement;
    root.setAttribute("data-odoo-offline-epoch", owner.epoch);
    root.setAttribute("data-odoo-offline-generation", generation);
    after(() => {
        root.removeAttribute("data-odoo-offline-epoch");
        root.removeAttribute("data-odoo-offline-generation");
    });
}

for (const outcome of ["initialization", "revalidation", "navigation away"]) {
    test.tags("desktop");
    test(`Capture the direct kanban entry after delayed ownership: ${outcome}`, async () => {
        const binding = Promise.withResolvers();
        after(() => binding.resolve());
        let mayCapture = false;
        const renders = [];
        mockService("crm_offline", {
            isPhoneOrApp: () => false,
            async bindOwner() {
                await binding.promise;
                return super.bindOwner();
            },
            canCapture() {
                return mayCapture && super.canCapture();
            },
            recordPipelineRender(pipeline) {
                renders.push(pipeline);
                return super.recordPipelineRender(...arguments);
            },
        });
        let reads = 0;
        onRpc("crm.lead", GROUPED_READ, () => {
            reads++;
        });
        mockDate("2026-02-04T10:42:00", "Etc/UTC");
        freezeTime();
        const responseTime = Date.now();
        await makeMockServer();
        const owner = await registerOnlineOwner();
        const store = await openCrmOfflineStore({
            owner,
            getCompanyIds: () => user.context.allowed_company_ids,
        });
        await store.clearReadData({ allCompanies: true });
        mockLocation.assign(PATH);
        await mountWithCleanup(WebClient);
        await waitFor(".o_kanban_record:contains(Quote E)");
        const crm = getService("crm_offline");
        expect(location.pathname).toBe(PATH);
        expect(getKanbanRecordTexts()).toEqual(["South lead", "Quote E"]);
        expect(crm.ownerActive).toBe(false);
        expect(renders).toEqual([]);

        mockDate("2026-02-04T11:42:00", "Etc/UTC");
        expect(Date.now()).toBeGreaterThan(responseTime);
        binding.resolve();
        await crm.binding;
        expect(crm.canCapture()).toBe(false);
        if (outcome === "initialization") {
            mayCapture = true;
        }
        await crm.initialization;
        if (outcome !== "initialization") {
            expect(await store.getPipeline()).toBe(undefined);
            expect(renders).toEqual([]);
            if (outcome === "navigation away") {
                await getService("action").doAction(2, { clearBreadcrumbs: true });
                await waitFor(".o_list_view");
            }
            crm.beginRevalidation({ onlineBoot: true });
            mayCapture = true;
            crm.state.savedScopeBlocked = false;
            crm.state.savedCompanyScopeChecked = true;
            crm.finishRevalidation();
        }
        if (outcome === "navigation away") {
            await animationFrame();
            expect(await store.getPipeline()).toBe(undefined);
            expect(renders).toEqual([]);
        } else {
            await waitUntil(() => crm.state.pipelines.length, {
                message: "The initial kanban render was not saved after authorization",
            });
            expect(await store.getPipeline()).toMatchObject({
                path: PATH,
                viewType: "kanban",
                teamId: false,
                leadIds: [6, 5],
                savedAt: responseTime,
                extent: { columns: [{ loadedCount: 2 }] },
            });
            expect(renders).toHaveLength(1);
        }
        expect(reads).toBe(1);
    });
}

for (const bindBeforeSample of [true, false]) {
    test.tags("desktop");
    const name = bindBeforeSample
        ? "Save the real empty pipeline when ownership binds during the sample load"
        : "Save the real empty pipeline when direct entry renders samples before ownership";
    test(name, async () => {
        const binding = Promise.withResolvers();
        const sampleLoading = Promise.withResolvers();
        const releaseSample = Promise.withResolvers();
        after(() => {
            binding.resolve();
            releaseSample.resolve();
        });
        patchWithCleanup(CrmKanbanModel.prototype, {
            async _loadData(config) {
                if (!this.orm.isSample) {
                    return super._loadData(...arguments);
                }
                const data = await super._loadData(...arguments);
                sampleLoading.resolve({ model: this, root: this.root, config });
                await releaseSample.promise;
                return data;
            },
        });
        let renders = 0;
        mockService("crm_offline", {
            isPhoneOrApp: () => false,
            async bindOwner() {
                await binding.promise;
                return super.bindOwner();
            },
            recordPipelineRender() {
                renders++;
                return super.recordPipelineRender(...arguments);
            },
        });
        onRpc("crm.lead", "get_views", async ({ parent }) => {
            const result = await parent();
            if (result.views.kanban) {
                const view = result.views.kanban;
                view.arch = view.arch.replace("<kanban ", '<kanban sample="1" ');
            }
            return result;
        });
        const emptyPage = {
            groups: [
                {
                    stage_id: [1, "New"],
                    __count: 0,
                    __records: [],
                    __extra_domain: [["stage_id", "=", 1]],
                },
            ],
            length: 1,
        };
        const reads = [];
        onRpc("crm.lead", GROUPED_READ, () => {
            reads.push(GROUPED_READ);
            return emptyPage;
        });
        onRpc("crm.lead", PAGE_READ, () => {
            reads.push(PAGE_READ);
        });
        mockDate("2026-02-04T10:42:00", "Etc/UTC");
        freezeTime();
        const responseTime = Date.now();
        await makeMockServer();
        const owner = await registerOnlineOwner();
        const store = await openCrmOfflineStore({
            owner,
            getCompanyIds: () => user.context.allowed_company_ids,
        });
        await store.clearReadData();
        const cache = new RPCCache("rpc", session.registry_hash, session.browser_cache_secret);
        setRPCCache(cache);
        after(() => setRPCCache(null));
        mockLocation.assign(PATH);
        await mountWithCleanup(WebClient);
        const cards = ".o_kanban_group .o_kanban_record";
        const { model, root, config } = await sampleLoading.promise;
        expect(root.hasData).toBe(false);
        expect(model.crmLoad.sampleTransition.config).toBe(config);
        if (!bindBeforeSample) {
            releaseSample.resolve();
            await waitFor(`.o_view_sample_data ${cards}`);
            expect(model.root).not.toBe(root);
        }
        const crm = getService("crm_offline");
        expect(location.pathname).toBe(PATH);
        expect(crm.ownerActive).toBe(false);
        expect(await store.getPipeline()).toBe(undefined);
        expect(reads).toEqual([GROUPED_READ]);

        mockDate("2026-02-04T11:42:00", "Etc/UTC");
        expect(Date.now()).toBeGreaterThan(responseTime);
        binding.resolve();
        await crm.initialization;
        if (bindBeforeSample) {
            expect(model.orm.isSample).toBe(true);
            expect(model.root).toBe(root);
            expect(model.crmLoad.kanbanMounted).toBe(undefined);
            expect(await store.getPipeline()).toBe(undefined);
            releaseSample.resolve();
            await waitFor(`.o_view_sample_data ${cards}`);
        }
        const rootRead = await waitUntil(() => crm.pipelineShell?.data[0], {
            message:
                "The empty online response was not saved after ownership bound and Kanban rendered",
        });
        const saved = await store.getPipeline();
        expect(saved).toMatchObject({
            path: PATH,
            viewType: "kanban",
            savedAt: responseTime,
            leadIds: [],
            extent: {
                columns: [
                    { value: 1, count: 0, loadedCount: 0, offset: 0, limit: 2, folded: false },
                ],
            },
        });
        expect(saved.bootData).toHaveLength(1);
        const [{ table, key }] = saved.bootData;
        expect(table).toBe(GROUPED_READ);
        await rootRead.committed();
        const disk = await cache.readDisk(table, key, Date.now(), (data, savedAt) => ({
            data,
            savedAt,
        }));
        expect(disk).toEqual({ data: emptyPage, savedAt: responseTime });
        expect(".o_view_sample_data").toHaveCount(1);

        unfreezeTime();
        const action = getService("action");
        const original = action.currentController;
        const reopenedReads = [];
        patchWithCleanup(cache, {
            async readDiskOnly(table, key, settings) {
                if (table === GROUPED_READ) {
                    reopenedReads.push({ key, noCache: settings.noCache });
                }
                return super.readDiskOnly(...arguments);
            },
        });
        crm.state.crmLost = true;
        setRPCCache(cache, { diskOnly: true });
        await action.doAction(original.action.path, { clearBreadcrumbs: true });
        expect(action.currentController).not.toBe(original);
        expect(crm.isDegraded()).toBe(true);
        await waitFor(".o_kanban_renderer .o_column_title:contains(New)");
        expect(reopenedReads).toEqual([{ key, noCache: false }]);
        expect(cards).toHaveCount(0);
        expect(".o_view_sample_data").toHaveCount(0);
        expect(".o_crm_offline_helper").toHaveCount(0);
        expect(".o_crm_offline_status_text").toHaveText(/Saved.*10:42/);
        expect(reads).toEqual([GROUPED_READ]);
        expect(renders).toBe(1);
    });
}

for (const result of ["authorized", "missing on read", "missing on replay"]) {
    test.tags("desktop");
    test(`Reconnect withholds the open form when the lead is ${result}`, async () => {
        const h = await setupPipeline();
        const read = Promise.withResolvers();
        const requested = Promise.withResolvers();
        await h.capture(() => h.open("kanban"));
        await contains(".o_kanban_record:contains(Quote E)").click();
        const field = ".o_field_widget[name='name'] input";
        await waitFor(field);
        const title = getService("title");
        expect(title.current).toInclude("Quote E");
        onRpc("crm.lead", "web_read", async () => {
            requested.resolve();
            await read.promise;
            return result === "missing on read" ? [] : undefined;
        });
        after(() => read.resolve());
        h.goOffline();
        h.crm.beginRevalidation();
        h.goOnline();
        await waitFor(".o_crm_offline_helper");
        expect(field).toHaveCount(0);
        expect(queryAllTexts(".o_control_panel .breadcrumb-item").join(" ")).not.toInclude(
            "Quote E"
        );
        expect(title.current).not.toInclude("Quote E");

        h.crm.finishRevalidation();
        await requested.promise;
        expect(field).toHaveCount(0);
        if (result === "missing on replay") {
            const entry = {
                key: "61445448-c066-4164-8ee9-1181200d857c",
                epoch: h.crm.owner.epoch,
                value: {
                    kind: "call_kw",
                    request: {
                        params: {
                            model: "crm.lead",
                            method: "web_save",
                            args: [[5], { name: "Quote E renewal" }],
                            kwargs: { context: user.context },
                        },
                    },
                },
            };
            const error = makeServerError({
                type: "MissingError",
                context: {
                    crm_offline_rejection: "target",
                    offline_refusal: { key: entry.key, code: "MissingError", replay: true },
                },
            });
            h.crm.onWriteSettlement(
                entry,
                crmOfflineOperations.classify({ entry, error, resend: true })
            );
        }
        read.resolve();
        if (result === "authorized") {
            await waitFor(field);
            expect(title.current).toInclude("Quote E");
        } else {
            const unavailable =
                ".o_crm_offline_helper p:text('This lead is no longer available to you.')";
            await waitFor(unavailable);
            for (const offline of [true, false]) {
                offline ? h.goOffline() : h.goOnline();
                await animationFrame();
                expect(unavailable).toHaveCount(1);
                expect(field).toHaveCount(0);
                expect(queryAllTexts(".o_control_panel .breadcrumb-item").join(" ")).not.toInclude(
                    "Quote E"
                );
                expect(title.current).not.toInclude("Quote E");
            }
            await contains(".o_crm_offline_helper button:text(Back)").click();
            await waitFor(".o_kanban_view");
        }
    });
}

async function selectTeam(name) {
    await contains(".o_cp_team_switcher").click();
    await contains(`.crm_team_switcher_dropdown .dropdown-item:text('${name}')`).click();
}

for (const saved of [true, false]) {
    test.tags("mobile");
    test(`Mobile Back ${saved ? "restores" : "refuses"} the previous pipeline`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "2");
        const h = await setupPipeline({ withDisk: true });
        const south = await h.capture(() => h.open("kanban"));
        const north = await h.capture(
            () => selectTeam("North"),
            ({ teamId }) => teamId === 1
        );
        await h.waitForSavedGroupRead(north.teamId);
        await contains(".o_kanban_record:contains(Quote E)").click();
        const back = "button.o_back_button[data-available-offline]";
        await waitFor(`.o_navbar_breadcrumbs ${back}`);
        if (!saved) {
            expect(await h.store.clearReadData()).toBe(true);
        }
        expect(await h.store.savePipeline(south, { savedAt: north.savedAt + 1 })).toBe(true);
        await h.crm.refreshSavedFacts(h.store, h.crm.generation);
        expect((await h.store.getPipeline()).teamId).toBe(2);

        h.goOffline();
        await contains(back).click();
        if (saved) {
            await waitFor(".o_kanban_record:contains(Quote E)");
            expect(location.pathname).toBe(PATH);
            expect(h.search().getSavedPipeline().teamId).toBe(1);
        } else {
            expect(".o_crm_offline_status_text[role='status']").toHaveText(
                /Not saved on this device\./
            );
            expect(".o_form_view").toHaveCount(1);
            expect(location.pathname).toBe(`${PATH}/5`);
        }
    });
}

const headerBack = ".o_navbar_breadcrumbs button.o_back_button";
const helperBack = ".o_crm_offline_helper button:text(Back)";
for (const [title, selector, stale] of [
    [
        "Header Back recovers a directly opened Pipeline Form without a saved predecessor",
        headerBack,
        false,
    ],
    [
        "Helper Back recovers a directly opened Pipeline Form without a saved predecessor",
        helperBack,
        false,
    ],
    [
        "Only helper Back can recover a directly opened Pipeline Form without a saved predecessor",
        helperBack,
        true,
    ],
]) {
    test.tags("mobile");
    test(title, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const saved = await h.capture(() => h.open("kanban", {}, "crm"));
        const read = Promise.withResolvers();
        after(read.resolve);
        onRpc("crm.lead", "web_read", () => read.promise);
        h.goOffline();

        const action = getService("action");
        const formState = { action: "crm", resId: 3, view_type: "form" };
        expect(
            await action.loadState({
                ...formState,
                actionStack: [
                    { action: "crm", view_type: "kanban", displayName: "Pipeline" },
                    formState,
                ],
            })
        ).toBe(true);
        const form = action.currentController;
        expect(form.action.controllers.kanban).toBe(undefined);
        await waitFor(helperBack);
        if (stale) {
            expect(await h.store.clearReadData()).toBe(true);
            await contains(headerBack).click();
            await waitFor(
                ".o_crm_offline_status_text[role='status']:contains('Not saved on this device.')"
            );
            expect(".o_crm_offline_status_text[role='status']").toHaveText(
                /Not saved on this device\./
            );
            expect(action.currentController).toBe(form);
            expect(await h.store.savePipeline(saved, { savedAt: saved.savedAt })).toBe(true);
            await h.crm.refreshSavedFacts(h.store, h.crm.generation);
        }
        await contains(selector).click();
        await waitFor(".o_kanban_record:contains(Quote E)");
        expect(h.search().getSavedPipeline()).toEqual(saved);
        expect(location.pathname).toBe(PATH);
    });
}

for (const [mismatch, flat] of [
    [null, false],
    [null, true],
    ["domain", false],
    ["groupBy", false],
    ["orderBy", false],
    ["column window", false],
    ["column loaded count", false],
    ["offset", true],
    ["during restore", false],
]) {
    test.tags("desktop");
    test(`Kanban breadcrumb ${
        mismatch
            ? `rejects a replacement ${mismatch}`
            : `restores the ${flat ? "flat page" : "expanded column"}`
    }`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        if (flat) {
            patchWithCleanup(MockServer.env["crm.lead"], {
                get_views() {
                    const result = super.get_views(...arguments);
                    if (result.views.kanban) {
                        result.views.kanban.arch = result.views.kanban.arch.replace(
                            ' default_group_by="stage_id"',
                            ""
                        );
                    }
                    return result;
                },
            });
        }
        await h.capture(
            () => h.open("kanban"),
            ({ teamId }) => teamId === 1
        );
        const { crm } = h;
        const scope = crm.savedPipelineScope();
        const filter = Object.values(h.search().searchItems).find(({ name }) => name === "quotes");
        const filtered = await h.capture(
            () => h.search().toggleSearchItem(filter.id),
            ({ teamId, search }) =>
                crm.savedPipelineScope() === scope &&
                teamId === 1 &&
                search.facets.some(({ values }) => values.includes("Quotes")),
            "The Quotes filter was not saved"
        );
        await waitFor(".o_kanban_record:contains(Quote E)");
        const saved = await h.capture(
            () => (flat ? pagerNext() : h.loadMoreInFirstColumn(3)),
            ({ teamId, search, extent }) =>
                teamId === filtered.teamId &&
                search.key === filtered.search.key &&
                crm.savedPipelineScope() === scope &&
                (flat ? extent.offset === 2 : extent.columns[0]?.loadedCount === 4),
            "The filtered kanban extent was not saved"
        );
        await h.waitForSavedDiskData(saved.bootData);
        expect(saved.groupBy).toEqual(flat ? [] : ["stage_id"]);
        const card = `.o_kanban_record:contains(${flat ? "Quote C" : "Quote E"})`;
        await waitFor(card);
        const cards = getKanbanRecordTexts();
        await contains(card).click();
        await waitForMountedPipelineAction({ actionId: saved.actionId, viewType: "form" });
        await waitFor(".o_form_view .o_field_widget[name='name']");
        const action = getService("action");
        const form = action.currentController;
        const replace = async () => {
            const { domain, extent, orderBy } = saved;
            const [column] = extent.columns;
            const patch = {
                domain: { domain: [...domain, ["name", "=", "Quote E"]] },
                groupBy: { groupBy: [] },
                orderBy: { orderBy: orderBy.map((order) => ({ ...order, asc: !order.asc })) },
                "column window": {
                    extent: { ...extent, columns: [{ ...column, offset: 2, limit: 2 }] },
                },
                "column loaded count": {
                    extent: { ...extent, columns: [{ ...column, loadedCount: 2 }] },
                },
                offset: { extent: { ...extent, offset: 0 } },
                "during restore": {
                    extent: { ...extent, columns: [{ ...column, loadedCount: 2 }] },
                },
            }[mismatch];
            expect(
                await h.store.savePipeline({ ...saved, ...patch }, { savedAt: saved.savedAt + 1 })
            ).toBe(true);
        };
        let replacementDuringRestore;
        if (mismatch === "during restore") {
            patchWithCleanup(crm, {
                async loadPipelineViews() {
                    const views = await super.loadPipelineViews(...arguments);
                    await (replacementDuringRestore ??= replace());
                    return views;
                },
            });
        } else if (mismatch) {
            await replace();
        }
        await crm.refreshSavedFacts(h.store, crm.generation);
        await h.useDiskOnlyCache();
        h.goOffline();
        crm.offline.setOffline(true);

        await contains(".o_control_panel li.o_back_button > a:text('Pipeline')").click();
        if (mismatch === "during restore") {
            await waitUntil(() => replacementDuringRestore, {
                message: "The breadcrumb did not load the saved pipeline views",
            });
            await waitForMountedPipelineAction(saved);
            await waitFor(".o_crm_offline_helper");
            expect(h.search().getSavedPipeline()).toBe(undefined);
            expect(".o_kanban_record").toHaveCount(0);
        } else if (mismatch) {
            const status = ".o_crm_offline_status_text[role='status']";
            await waitUntil(() =>
                document.querySelector(status)?.textContent.includes("Not saved on this device.")
            );
            expect(action.currentController).toBe(form);
            expect(".o_form_view .o_field_widget[name='name']").toHaveCount(1);
        } else {
            await waitFor(card);
            expect(getKanbanRecordTexts()).toEqual(cards);
            expect(h.search().getSavedPipeline()).toEqual(saved);
            expect(JSON.parse(browser.sessionStorage.getItem("current_action")).globalState).toBe(
                undefined
            );
        }
    });
}

for (const explicitSelection of [false, true]) {
    test(`Native Back restores the refreshed saved team with ${
        explicitSelection ? "explicit" : "ordinary"
    } history`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const north = await h.capture(() => h.open("kanban"));
        await h.waitForSavedGroupRead(north.teamId);
        const card = ".o_kanban_record:contains(Quote E)";
        await contains(card).click();
        await waitFor(".o_form_view");
        if (explicitSelection) {
            browser.history.back();
            await waitFor(card);
            const state = browser.history.state;
            browser.history.replaceState(
                {
                    nextState: {
                        ...state.nextState,
                        globalState: { searchModel: JSON.stringify({ crmOfflinePipeline: north }) },
                    },
                },
                "",
                location.href
            );
            browser.history.forward();
            await waitFor(".o_form_view");
        }
        const current = await h.store.getPipeline(north);
        const refreshed = { ...current, savedAt: current.savedAt + 1 };
        expect(await h.store.savePipeline(refreshed, { savedAt: refreshed.savedAt })).toBe(true);
        expect(
            await h.store.savePipeline({ ...north, teamId: 2 }, { savedAt: refreshed.savedAt + 1 })
        ).toBe(true);
        patchWithCleanup(h.crm, { isDegraded: () => true });
        browser.history.back();
        await waitFor(card);
        await waitFor(".o_crm_offline_status_text[role='status']");
        expect(location.pathname).toBe(PATH);
        expect(h.search().getSavedPipeline()).toEqual(refreshed);
        expect(".o_crm_offline_status_text[role='status']").toHaveCount(1);
        expect(".o_crm_offline_helper").toHaveCount(0);
    });
}

for (const warm of [false, true]) {
    test(
        warm
            ? "Native Back restores the saved team when a cached group refresh loses the connection"
            : "Native Back restores the saved team when its first group read loses the connection",
        async () => {
            let h;
            let returning = false;
            const groupReads = [];
            const refresh = Promise.withResolvers();
            const groupRoute = `/web/dataset/call_kw/crm.lead/${GROUPED_READ}`;
            after(refresh.resolve);
            onRpc(
                groupRoute,
                async (request) => {
                    if (returning) {
                        const { params } = await request.json();
                        groupReads.push({
                            degraded: h.crm.isDegraded(),
                            context: params.kwargs.context,
                            key: rpcKey(groupRoute, params),
                        });
                        if (warm) {
                            await refresh.promise;
                        }
                        return new Response("", { status: 502 });
                    }
                },
                { pure: true }
            );
            onRpc(
                "/web/webclient/version_info",
                () => {
                    if (returning) {
                        return new Response("", { status: 502 });
                    }
                },
                { pure: true }
            );
            browser.localStorage.setItem(LEGACY_TEAM, "2");
            h = await setupPipeline({ withDisk: true });
            const south = await h.capture(() => h.open("kanban"));
            let north = await h.capture(
                () => selectTeam("North"),
                ({ teamId }) => teamId === 1
            );
            await h.waitForSavedGroupRead(north.teamId);
            const card = ".o_kanban_record:contains(Quote E)";
            await contains(card).click();
            await waitFor(".o_form_view");
            let warmedKey;
            if (warm) {
                north = await h.capture(
                    () => browser.history.back(),
                    ({ teamId }) => teamId === 1
                );
                await waitFor(card);
                warmedKey = await h.waitForSavedGroupRead(north.teamId);
                await contains(card).click();
                await waitFor(".o_form_view");
            }
            expect(await h.store.savePipeline(south, { savedAt: north.savedAt + 1 })).toBe(true);
            expect((await h.store.getPipeline()).teamId).toBe(2);

            h.resetRpcCache();
            returning = true;
            browser.history.back();
            if (warm) {
                await waitUntil(() => groupReads.length, {
                    message: "Native Back did not start the grouped refresh",
                });
                expect(groupReads[0].key).toBe(warmedKey);
                await waitFor(card);
                expect(h.crm.isDegraded()).toBe(false);
                refresh.resolve();
            }
            await waitUntil(() => h.crm.isDegraded());
            await waitFor("[data-crm-pipeline-team='1'][aria-current='true']");
            await waitFor(card);
            expect(groupReads[0]).toMatchObject({
                degraded: false,
                context: { default_team_id: 1 },
            });
            expect(groupReads.length).toBe(1);
            expect(h.crm.isDegraded()).toBe(true);
            expect(h.search().getSavedPipeline()).toEqual(north);
            expect(".o_crm_offline_status_text").toHaveText(/Saved/);
            expect(".o_crm_offline_helper").toHaveCount(0);
        }
    );
}

test("Refresh the kanban once when replay settles after the reconnect load", async () => {
    const h = await setupPipeline();
    await h.capture(() => h.open("kanban"));
    const model = h.kanban();
    const card = ".o_kanban_record:contains(Quote E revised)";
    const badge = ".o_crm_offline_card_status";
    const name = (root) => root.records.find(({ resId }) => resId === 5).data.name;
    const groupedReads = () => h.requests.filter(({ method }) => method === GROUPED_READ).length;
    const before = groupedReads();
    await model.refreshCrmOverlays();
    expect(groupedReads()).toBe(before);

    const entries = [
        {
            key: "rename",
            state: "pending",
            value: {
                request: {
                    params: {
                        model: "crm.lead",
                        method: "web_save",
                        args: [[5], { name: "Quote E revised" }],
                    },
                },
            },
        },
    ];
    const pendingOverlay = Promise.withResolvers();
    after(() => pendingOverlay.resolve([]));
    let overlays = entries;
    patchWithCleanup(model.crmOffline, { getOverlays: () => overlays });
    h.goOffline();
    model.offlinePlugin._notifyKeyed();
    await animationFrame();
    await model.refreshCrmOverlays();
    await waitUntil(() => name(model.root) === "Quote E revised", {
        message: "The edit was not projected",
    });
    const root = model.root;
    expect(root.records.find(({ resId }) => resId === 5).crmOfflineState).toBe("pending");

    overlays = pendingOverlay.promise;
    const beforeReconnect = groupedReads();
    h.goOnline();
    h.crm.retireLoads();
    await h.capture(() => model.env.bus.trigger("CRM_OFFLINE:REVALIDATED"));
    expect(h.kanban()).toBe(model);
    expect(model.root).not.toBe(root);
    expect(name(model.root)).toBe("Quote E");
    const beforeSettlement = groupedReads();
    expect(beforeSettlement).toBe(beforeReconnect + 1);

    MockServer.env["crm.lead"].write([5], { name: "Quote E revised" });
    overlays = [];
    model.offlinePlugin._notifyKeyed();
    pendingOverlay.resolve(entries);
    await waitFor(`${card}:not(:has(${badge}))`);
    await model.mutex.getUnlockedDef();
    await animationFrame();
    expect(groupedReads()).toBe(beforeSettlement + 1);
});

test("Pending Kanban text and field expressions return to the saved value together", async () => {
    patchWithCleanup(Lead._views, {
        kanban: Lead._views.kanban.replace(
            '<field name="name"/>',
            '<field name="name"/><span class="name-present" invisible="not name">Named</span>'
        ),
    });
    const h = await setupPipeline();
    await h.capture(() => h.open("kanban"));
    const model = h.kanban();
    const record = model.root.records.find(({ resId }) => resId === 5);
    const card = `.o_kanban_record[data-id="${record.id}"]`;
    const marker = `${card} .name-present`;
    let entries = [];
    patchWithCleanup(h.crm, { getOverlays: () => entries });
    h.goOffline();

    for (const name of ["Quote E revised", false, null, ""]) {
        entries = [
            {
                key: "rename",
                state: "pending",
                value: {
                    request: {
                        params: { model: "crm.lead", method: "web_save", args: [[5], { name }] },
                    },
                },
            },
        ];
        await model.refreshCrmOverlays();
        await animationFrame();
        expect(record.data.name).toBe(name || "");
        expect(record.evalContext.name).toBe(name);
        expect(record.evalContextWithVirtualIds.name).toBe(name);
        expect(marker).toHaveCount(name ? 1 : 0);
        expect(`${card} .o_crm_offline_card_status`).toHaveText("Waiting to send");

        entries = [];
        await model.refreshCrmOverlays();
        await animationFrame();
        expect(record.data.name).toBe("Quote E");
        expect(record.evalContext.name).toBe("Quote E");
        expect(record.evalContextWithVirtualIds.name).toBe("Quote E");
        expect(marker).toHaveCount(1);
        expect(`${card} .o_crm_offline_card_status`).toHaveCount(0);
    }
});

describe("Pending Kanban tags", () => {
    test("Restore the saved tag after ordered unlink and link, including on return", async () => {
        const savedTag = { id: 9, name: "<b>Priority</b>", color: 3 };
        const cachedTag = { id: 10, name: "Follow up", color: 6 };

        class Tag extends models.Model {
            _name = "crm.tag";
            name = fields.Char();
            color = fields.Integer();
            _records = [savedTag, cachedTag];
        }

        class TaggedLead extends models.Model {
            _name = "crm.lead";
            name = fields.Char();
            stage_id = fields.Many2one({ relation: "crm.stage" });
            team_id = fields.Many2one({ relation: "crm.team" });
            tag_ids = fields.Many2many({ relation: "crm.tag" });
            _records = [
                ...["A", "B", "C", "D", "E"].map((letter, index) => ({
                    id: index + 1,
                    name: `Quote ${letter}`,
                    stage_id: 1,
                    team_id: 1,
                })),
                { id: 6, name: "South lead", stage_id: 1, team_id: 2 },
                { id: 7, name: "East lead", stage_id: 1, team_id: 3 },
                { id: 8, name: "North lead", stage_id: 1, team_id: 1 },
            ];
            _views = {
                kanban: `
                    <kanban js_class="crm_kanban" default_group_by="stage_id" default_order="name desc" limit="2">
                        <templates><t t-name="card">
                            <field name="name"/>
                            <field name="tag_ids" widget="many2many_tags" options="{'color_field': 'color'}"/>
                        </t></templates>
                    </kanban>`,
                [`list,${LIST_VIEW_ID}`]: `
                    <list js_class="crm_list" default_order="name desc" limit="2">
                        <field name="name"/>
                        <field name="team_id" optional="hide"/>
                    </list>`,
                form: `<form js_class="crm_form"><field name="name"/></form>`,
                search: `<search><field name="name"/><filter name="quotes" string="Quotes" domain="[('name', 'ilike', 'Quote')]"/></search>`,
            };
        }

        defineModels({ ...crmModels, CrmLead: TaggedLead, Stage, Team, Tag }, { mode: "replace" });
        const h = await setupPipeline();
        MockServer.env["crm.lead"].write([5], { tag_ids: [x2ManyCommands.link(savedTag.id)] });
        await h.capture(() => h.open("kanban"));
        const card = ".o_kanban_record:contains(Quote E)";
        const tags = `${card} .o_tag`;
        const badge = `${card} .o_crm_offline_card_status:text('Waiting to send')`;
        const savedBadge = `${tags}[data-color='${savedTag.color}'] .o_tag_badge_text`;
        const cachedBadge = `${tags}[data-color='${cachedTag.color}'] .o_tag_badge_text`;
        expect(await waitFor(savedBadge)).toHaveText(savedTag.name);

        const entries = [];
        const { offline } = h.crm;
        patchWithCleanup(h.crm, { getOverlays: () => entries.toReversed() });
        patchWithCleanup(offline, {
            readMany2XRecords(model, ids) {
                if (model === "crm.tag") {
                    return ids.includes(cachedTag.id)
                        ? [{ ...cachedTag, display_name: cachedTag.name }]
                        : [];
                }
                return super.readMany2XRecords(...arguments);
            },
        });
        function appendTagEdit(command) {
            const seq = entries.length + 1;
            const value = crmOfflineOperations.prepare({
                kind: "call_kw",
                params: {
                    model: "crm.lead",
                    method: "web_save",
                    args: [[5], { tag_ids: [command] }],
                    kwargs: { context: user.context, specification: {} },
                },
            });
            entries.push({ key: `tag-edit-${seq}`, seq, state: "pending", value });
            offline._notifyKeyed();
        }
        const root = h.kanban().root;
        h.goOffline();
        appendTagEdit(x2ManyCommands.unlink(savedTag.id));
        await waitFor(badge);
        expect(tags).toHaveCount(0);

        appendTagEdit(x2ManyCommands.link(savedTag.id));
        expect(await waitFor(savedBadge)).toHaveText(savedTag.name);
        expect(`${savedBadge} b`).toHaveCount(0);
        appendTagEdit(x2ManyCommands.link(cachedTag.id));
        expect(await waitFor(cachedBadge)).toHaveText(cachedTag.name);

        await h.open("kanban");
        await waitFor(badge);
        expect(h.kanban().root).not.toBe(root);
        expect(savedBadge).toHaveText(savedTag.name);
        expect(`${savedBadge} b`).toHaveCount(0);
        expect(cachedBadge).toHaveText(cachedTag.name);
        expect(tags).toHaveCount(2);
    });
});

test("Hydrating individual cards does not replace the saved pipeline extent", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    const h = await setupPipeline();
    const saved = await h.capture(() => h.open("kanban"));
    await waitFor(".o_kanban_record");
    const initialCards = getKanbanRecordTexts();
    const captures = [];
    patchWithCleanup(h.search(), {
        recordPipelineRender(pipeline) {
            captures.push(pipeline.extent);
            return super.recordPipelineRender(...arguments);
        },
    });
    const [group] = h.kanban().root.groups;
    const leads = MockServer.env["crm.lead"].create([
        { name: "First new card", stage_id: 1, team_id: 1 },
        { name: "Second new card", stage_id: 1, team_id: 1 },
    ]);
    for (const id of leads) {
        await group.addExistingRecord(id, true);
    }
    expect(group.records).toHaveLength(saved.extent.columns[0].loadedCount + 2);
    expect(captures).toEqual([]);
    expect(await h.store.getPipeline()).toEqual(saved);

    h.goOffline();
    await h.open("kanban");
    await waitFor(".o_kanban_record");
    expect(getKanbanRecordTexts()).toEqual(initialCards);
    expect(".o_crm_offline_helper").toHaveCount(0);
});

for (const saved of [true, false]) {
    if (!saved) {
        test.tags("mobile");
    }
    test(
        saved
            ? "Mount saved grouped cards across frames without changing the loaded extent"
            : "Mount authorized phone cards across frames without changing the loaded extent",
        async () => {
            const h = await setupPipeline();
            await h.capture(() => h.open("kanban"));
            for (const count of [4, 6]) {
                await h.capture(
                    () => h.loadMoreInFirstColumn(),
                    ({ extent }) => extent.columns[0]?.loadedCount === count
                );
            }
            await animationFrame();
            const names = getKanbanRecordTexts();
            expect(names).toHaveLength(6);

            const frames = new Map();
            let handle = 0;
            patchWithCleanup(browser, {
                requestAnimationFrame(callback) {
                    frames.set(++handle, callback);
                    return handle;
                },
                cancelAnimationFrame(id) {
                    frames.delete(id);
                },
            });
            if (saved) {
                h.goOffline();
            } else {
                patchWithCleanup(h.crm, { isPhoneOrApp: () => true });
                patchWithCleanup(CrmKanbanModel.prototype, {
                    setup() {
                        super.setup(...arguments);
                        this.initialLimit = 6;
                    },
                });
            }
            await h.open("kanban");
            const first = await waitFor(`.o_kanban_record:contains('${names[0]}')`);
            if (!saved) {
                expect(h.kanban().crmLoad.loadedSource?.source).toBe("network");
            }
            expect(getKanbanRecordTexts()).toEqual(names.slice(0, 4));
            expect(h.kanban().root.groups[0].records).toHaveLength(names.length);
            const callbacks = [...frames.values()];
            frames.clear();
            callbacks.forEach((callback) => callback(performance.now()));
            await waitFor(`.o_kanban_record:contains('${names.at(-1)}')`);
            expect(getKanbanRecordTexts()).toEqual(names);
            expect(queryOne(`.o_kanban_record:contains('${names[0]}')`)).toBe(first);
        }
    );
}

for (const viewType of ["kanban", "list"]) {
    test(`${viewType}: keep search focus and refuse keyboard and pointer search offline`, async () => {
        const h = await setupPipeline();
        const input = ".o_searchview_input";
        const substitute = '[data-crm-offline-action="search"][data-hotkey="q"]';
        const live = '.o_crm_offline_status_text[role="status"][aria-live="polite"]';
        const reason = "Search needs a connection.";
        await h.capture(() => h.open(viewType));
        if (getService("ui").isSmall) {
            await contains('button:has([data-tooltip="Display search bar"])').click();
        }
        (await waitFor(input)).focus();
        expect(input).toBeFocused();
        expect(substitute).toHaveCount(0);
        const search = h.search().getCurrentSearch();

        h.goOffline();
        const refusal = await waitFor(substitute);
        await waitUntil(() => document.activeElement === refusal);
        expect(input).toHaveCount(0);
        expect(refusal).toHaveAttribute("role", "button");
        expect(refusal).toHaveAttribute("aria-disabled", "true");
        expect(document.getElementById(refusal.getAttribute("aria-describedby"))?.textContent).toBe(
            reason
        );
        const requestCount = h.requests.length;

        await press("x");
        expect(refusal).toBeFocused();
        await press("Tab");
        expect(refusal).not.toBeFocused();
        await press(["Shift", "Tab"]);
        expect(refusal).toBeFocused();

        for (const activate of [
            () => press("Enter"),
            () => press("Space"),
            () => press(["Alt", "q"]),
            () => contains(substitute).click(),
        ]) {
            h.crm.announce("not_saved", { navigation: true });
            await waitFor(`${live} span:text('Not saved on this device.')`);
            await activate();
            await waitFor(`${live} span:text('${reason}')`);
            expect(`${live} span:text('Not saved on this device.')`).toHaveCount(0);
        }
        expect(h.search().getCurrentSearch()).toEqual(search);
        expect(h.requests).toHaveLength(requestCount);
    });
}

test("Restore saved kanban filters, order and column openings", async () => {
    const loadMore = ".o_kanban_load_more button";
    const extentNotice = ".o_crm_kanban_unsaved_count";
    const h = await setupPipeline();
    await h.capture(() => h.open("kanban"));
    await h.capture(
        () => selectTeam("North"),
        ({ teamId }) => teamId === 1
    );
    const filter = Object.values(h.search().searchItems).find(({ name }) => name === "quotes");
    await h.capture(
        () => h.search().toggleSearchItem(filter.id),
        ({ search }) => search.facets.some(({ values }) => values.includes("Quotes"))
    );
    const [group] = h.kanban().root.groups;
    await h.capture(
        () => group.toggleAll(),
        ({ extent }) => extent.columns[0]?.folded === true
    );
    await h.capture(
        () => h.kanban().root.groups[0].toggleAll(),
        ({ extent }) => extent.columns[0]?.folded === false && Boolean(extent.openingInfo)
    );
    const { id } = h.kanban().root.groups[0];
    const openColumn = `.o_kanban_group[data-id="${id}"]:has(> .o_kanban_record)`;
    const currentLoadMore = `${openColumn} ${loadMore}`;
    await waitFor(currentLoadMore);
    expect(loadMore).toHaveCount(1);
    expect(extentNotice).toHaveCount(0);
    const saved = await h.capture(
        () => contains(currentLoadMore).click(),
        ({ extent }) => extent.columns[0]?.loadedCount === 4
    );
    await animationFrame();
    const initial = getKanbanRecordTexts();
    expect(saved).toMatchObject({
        path: PATH,
        actionId: ACTION,
        viewType: "kanban",
        teamId: 1,
        groupBy: ["stage_id"],
        orderBy: [{ name: "name", asc: false }],
        extent: { columns: [{ value: 1, count: 5, loadedCount: 4, offset: 0, limit: 4 }] },
    });
    expect(saved.domain).toInclude(FILTER_DOMAIN[0]);
    expect(saved.search.facets.map(({ values }) => values)).toEqual([["Quotes"], ["North"]]);
    expect(initial).toEqual(["Quote E", "Quote D", "Quote C", "Quote B"]);
    expect(await h.store.getPipeline()).toEqual(saved);

    browser.localStorage.setItem(LEGACY_TEAM, "3");
    const legacyReads = [];
    patchWithCleanup(browser.localStorage, {
        getItem(key) {
            if (key === LEGACY_TEAM) {
                legacyReads.push(key);
            }
            return super.getItem(key);
        },
    });
    const marker = h.requests.length;
    h.goOffline();
    await h.open("kanban");
    await waitFor(".o_kanban_record:contains('Quote E')");
    expect(legacyReads).toEqual([]);
    expect(h.reads).toInclude(["getPipeline", [null]]);
    expect(h.search().getSavedPipeline()).toEqual(saved);
    expect(h.search().getCurrentSearch()).toEqual(saved.search);
    expect(getKanbanRecordTexts()).toEqual(initial);
    expect(queryAllTexts(".o_crm_saved_facets .o_facet_value")).toEqual(["Quotes", "North"]);
    expect(h.kanban().root.groups[0].count).toBe(5);
    expect(
        h.requests
            .slice(marker)
            .some(
                ({ method, kwargs }) =>
                    method === GROUPED_READ &&
                    JSON.stringify(kwargs.opening_info) === JSON.stringify(saved.extent.openingInfo)
            )
    ).toBe(true);
    expect(".o_crm_offline_helper").toHaveCount(0);
    await waitFor("[data-crm-pipeline-team='1'][aria-current='true']");
    expect("[data-crm-pipeline-team='3']").toHaveCount(0);

    const beforeRefusals = h.requests.length;
    for (const method of [
        "addAutoCompletionValues",
        "createNewFilters",
        "createNewGroupBy",
        "createNewFavorite",
    ]) {
        expect(h.search()[method]()).toBe(false);
    }
    await animationFrame();
    expect(".o_crm_offline_status_text").toHaveText(/Search needs a connection\./);
    expect(h.search().getCurrentSearch()).toEqual(saved.search);
    expect(loadMore).toHaveCount(0);
    expect(extentNotice).toHaveText("1 more not saved on this device.");
    await contains(
        ".o_crm_offline_status_actions button:text('Why are some actions unavailable?')"
    ).click();
    if (getService("ui").isSmall) {
        await contains(".o_cp_switch_buttons .dropdown-toggle").click();
    }
    const list = await waitFor("[data-crm-pipeline-view='list'][aria-disabled='true']");
    const navigationReason =
        ".o_crm_offline_status_reasons li:has(strong:text('Navigation:')) > " +
        "bdi:text('Not saved on this device.')";
    await waitFor(navigationReason);
    expect(navigationReason).toHaveCount(1);
    list.click();
    await waitFor(
        ".o_crm_offline_status_text[role='status'] span:text('Not saved on this device.')"
    );
    expect(".o_crm_offline_status_text[role='status']").toHaveText(/Not saved on this device\./);
    expect(getKanbanRecordTexts()).toEqual(initial);
    expect(h.requests).toHaveLength(beforeRefusals);
});

for (const [withCache, losesConnection] of [
    [true, false],
    [false, false],
    [true, true],
    [false, true],
]) {
    const variant = `${withCache ? "RPC cache" : "direct RPC"}${
        losesConnection ? ", transport loss" : ""
    }`;
    test(`Grouped Pipeline permission refusals stay terminal across searches (${variant})`, async () => {
        const h = await setupPipeline({ withDisk: true });
        const { crm, store } = h;
        const helper = ".o_crm_offline_helper";
        const status = ".o_kanban_view [role=status]";
        const permissionMessage = "You don't have permission to view these pipeline results.";
        const connectionMessage = "This needs the connection.";
        const progress = `${status}:text('Loading pipeline results...')`;
        const connection = `${status}:text('${connectionMessage}')`;
        const withheld = ".o_kanban_record, .o_kanban_view [data-crm-offline-action='saved_state']";
        const applicationError = "Pipeline validation failed";
        const expectProgress = async () => {
            await waitFor(progress);
            expect(crm.isDegraded()).toBe(false);
            expect(`${connection}, ${helper}, ${withheld}`).toHaveCount(0);
        };
        const unfiltered = await h.capture(() => h.open("kanban"));
        await h.waitForSavedDiskData(unfiltered.bootData);
        const saved = await h.capture(() =>
            h.open("kanban", {
                additionalContext: { search_default_quotes: 1 },
            })
        );
        await h.waitForSavedDiskData(saved.bootData);
        const { key: groupKey } = saved.bootData.find(({ table }) => table === GROUPED_READ);
        const { owner, companySelection: companies } = crm;
        const registryHash = session.registry_hash;
        const signature = "a2".repeat(32);
        expect(await store.saveAccessSignature(signature)).toBe(true);
        mockGuardReadiness({ owner, registryHash }, signature);

        h.goOffline();
        await h.open("kanban");
        await waitFor(".o_kanban_record:text('Quote E')");
        const model = h.kanban();
        model.withCache = withCache;
        const started = Promise.withResolvers();
        const reply = Promise.withResolvers();
        const repeatReply = Promise.withResolvers();
        const validationReply = Promise.withResolvers();
        const replacementReply = Promise.withResolvers();
        const replies = [reply, repeatReply, validationReply, replacementReply];
        after(() => replies.forEach(({ resolve }) => resolve()));
        const groupedDomains = [];
        onRpc("crm.lead", GROUPED_READ, async ({ kwargs }) => {
            const response = replies[groupedDomains.length];
            groupedDomains.push(kwargs.domain);
            started.resolve();
            const outcome = response ? await response.promise : "denied";
            if (outcome === "denied") {
                throw makeServerError({
                    errorName: "odoo.exceptions.AccessError",
                    message: "Read refused",
                });
            }
            if (outcome === "validation") {
                throw makeServerError({
                    errorName: "odoo.exceptions.ValidationError",
                    message: applicationError,
                });
            }
            if (outcome === "loss") {
                return new Response("", { status: 502 });
            }
        });
        crm.beginRevalidation();
        h.goOnline();
        expect(
            (
                await crm.revalidate({
                    owner,
                    registryHash,
                    companyIds: companies,
                    allowedCompanyIds: companies,
                    revokedCompanyIds: [],
                    registryChanged: false,
                })
            )?.registryHash
        ).toBe(registryHash);
        await started.promise;
        await animationFrame();
        expect(".o_kanban_record").toHaveCount(0);
        const deniedLoad = model.crmLoad;
        expect(deniedLoad.revalidating).toBe(true);
        const discarded = Promise.withResolvers();
        if (withCache) {
            patchWithCleanup(RPCCache.prototype, {
                discardDiskEntry(table) {
                    const deletion = super.discardDiskEntry(...arguments);
                    if (table === GROUPED_READ) {
                        discarded.resolve(deletion);
                    }
                    return deletion;
                },
            });
        }
        reply.resolve("denied");
        await deniedLoad.completion;
        await animationFrame();
        expect(crm.isLoadCurrent(deniedLoad)).toBe(true);
        expect(crm.canNavigateHeldPipeline(deniedLoad)).toBe(false);
        expect(model.env.crmKanbanController.crmHelperReason).toBe("pipeline_access_denied");
        expect(crm.isDegraded()).toBe(false);
        expect(crm.savedAge()).toBe("");
        expect(
            ".o_kanban_record, .o_crm_offline_helper nav, .o_crm_offline_helper button"
        ).toHaveCount(0);
        expect(`${helper} [role=status]`).toHaveText(permissionMessage);
        expect(".o_error_dialog").toHaveCount(0);
        if (withCache) {
            await discarded.promise;
            expect(await h.disk.read(GROUPED_READ, groupKey)).toBe(undefined);
        }
        crm.invalidateReads([], { markRevoked: false, forward: false });
        model.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
        await animationFrame();
        expect(crm.isLoadCurrent(deniedLoad)).toBe(false);
        expect(groupedDomains).toHaveLength(1);
        expect(groupedDomains[0]).toInclude(FILTER_DOMAIN[0]);
        expect(model.crmLoad).toBe(deniedLoad);
        expect(`${helper} [role=status]`).toHaveText(permissionMessage);

        if (getService("ui").isSmall) {
            await contains('button:has([data-tooltip="Display search bar"])').click();
        }
        await contains(
            ".o_searchview_facet:has(.o_facet_value:text('Quotes')) .o_facet_remove"
        ).click();
        await waitUntil(() => groupedDomains.length === 2);
        const repeatedLoad = model.crmLoad;
        expect(groupedDomains[1]).toEqual(unfiltered.domain);
        expect(repeatedLoad.revalidating).toBe(false);
        expect(repeatedLoad.held()).toBe(false);
        await animationFrame();
        expect(model.crmRootWithheld).toBe(true);
        await expectProgress();
        repeatReply.resolve("denied");
        await repeatedLoad.completion;
        await animationFrame();
        expect(crm.isDegraded()).toBe(false);
        expect(model.crmRootWithheld).toBe(true);
        expect(`${helper} [role=status]`).toHaveText(permissionMessage);
        expect(
            `${progress}, ${connection}, ${withheld}, ${helper} nav, ${helper} button, .o_error_dialog`
        ).toHaveCount(0);
        model.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
        await animationFrame();
        expect(model.crmLoad).toBe(repeatedLoad);
        expect(groupedDomains).toHaveLength(2);

        const invalidDomain = [["name", "=", "Invalid search"]];
        h.search().createNewFilters([{ description: "Invalid search", domain: invalidDomain }]);
        await waitUntil(() => groupedDomains.length === 3);
        expect(groupedDomains[2]).toEqual(invalidDomain);
        await expectProgress();
        expect.errors(1);
        validationReply.resolve("validation");
        await expect.waitForErrors([applicationError]);
        await waitFor(".o_error_dialog");
        expect(".o_error_dialog [role=alert]").toHaveText(applicationError);
        expect(crm.offline.isOffline()).toBe(false);
        expect(crm.isDegraded()).toBe(false);
        expect(model.crmRootWithheld).toBe(true);
        expect(model.crmLoad.held()).toBe(false);
        expect(`${progress}, ${connection}, ${helper}, ${withheld}`).toHaveCount(0);
        await contains(".o_error_dialog button:text('Close')").click();
        expect(`${progress}, ${connection}, ${helper}, ${withheld}`).toHaveCount(0);
        expect(groupedDomains).toHaveLength(3);

        const authorizedDomain = [["name", "=", "Quote E"]];
        const domain = JSON.stringify(authorizedDomain);
        h.search().applySearch({
            ...unfiltered.search,
            teamId: unfiltered.teamId,
            domain,
            facets: [{ type: "filter", values: ["Quote E"], domain }],
        });
        await waitUntil(() => groupedDomains.length === 4);
        expect(groupedDomains[3]).toEqual(authorizedDomain);
        await expectProgress();
        if (losesConnection) {
            onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }), {
                pure: true,
            });
            replacementReply.resolve("loss");
            await waitFor(`${helper} [role=status]:text('${connectionMessage}')`);
            expect(crm.offline.isOffline()).toBe(true);
            expect(model.crmRootWithheld).toBe(true);
            expect(`${progress}, .o_kanban_record, .o_error_dialog`).toHaveCount(0);
            expect(groupedDomains).toHaveLength(4);
            return;
        }
        replacementReply.resolve();
        await waitFor(".o_kanban_record:text('Quote E')");
        expect(getKanbanRecordTexts()).toEqual(["Quote E"]);
        expect(model.crmRootWithheld).toBe(false);
        expect(`${helper}, ${progress}, ${connection}`).toHaveCount(0);

        await expect(model.load({ domain: [["name", "=", "Other lead"]] })).rejects.toThrow(
            "Read refused"
        );
        expect(groupedDomains).toHaveLength(5);
        expect(model.crmRootWithheld).toBe(false);
        expect(".o_crm_offline_helper").toHaveCount(0);
    });
}

for (const offset of [0, 1]) {
    test(`Reconnect keeps the saved kanban opening window at offset ${offset} with fresh rows`, async () => {
        const h = await setupPipeline();
        const { crm, store } = h;
        await h.capture(() => h.open("kanban"));
        await h.capture(
            () => selectTeam("North"),
            ({ teamId }) => teamId === 1
        );
        const filter = Object.values(h.search().searchItems).find(({ name }) => name === "quotes");
        await h.capture(
            () => h.search().toggleSearchItem(filter.id),
            ({ search }) => search.facets.some(({ values }) => values.includes("Quotes"))
        );
        const saved = await h.capture(
            () => h.kanban().root.groups[0].list.load({ offset, limit: 4 }),
            ({ extent }) =>
                extent.columns[0]?.loadedCount === 4 && extent.columns[0].offset === offset
        );
        const names = ["Quote E", "Quote D", "Quote C", "Quote B", "Quote A"].slice(
            offset,
            offset + 4
        );
        const signature = "a2".repeat(32);
        expect(saved.extent.openingInfo).toBe(undefined);
        expect(await store.saveAccessSignature(signature)).toBe(true);

        h.goOffline();
        await h.open("kanban");
        await waitFor(".o_kanban_record:text('Quote B')");
        expect(getKanbanRecordTexts()).toEqual(names);
        const model = h.kanban();
        const offlineRoot = model.root;
        const { owner, companySelection: companies } = crm;
        const registryHash = session.registry_hash;
        patchWithCleanup(crm, { isPhoneOrApp: () => true, prime: async () => {} });
        mockGuardReadiness({ owner, registryHash }, signature);
        const requested = Promise.withResolvers();
        const reply = Promise.withResolvers();
        after(reply.resolve);
        const marker = h.requests.length;
        onRpc("crm.lead", GROUPED_READ, async () => {
            requested.resolve();
            await reply.promise;
        });
        MockServer.env["crm.lead"].write([2], { name: "Quote B current" });
        h.goOnline();
        crm.beginRevalidation();
        expect(
            (
                await crm.revalidate({
                    owner,
                    registryHash,
                    companyIds: companies,
                    allowedCompanyIds: companies,
                    revokedCompanyIds: [],
                    registryChanged: false,
                })
            )?.registryHash
        ).toBe(registryHash);
        await requested.promise;
        await animationFrame();
        expect(".o_kanban_record").toHaveCount(0);
        reply.resolve();
        await waitUntil(() => model.root !== offlineRoot && model.crmLoad.rendered);
        await animationFrame();
        const reads = h.requests
            .slice(marker)
            .filter(({ method }) => method === GROUPED_READ || method === PAGE_READ);
        expect(reads).toHaveLength(1);
        expect(reads[0]).toMatchObject({
            method: GROUPED_READ,
            kwargs: {
                domain: saved.domain,
                context: { default_team_id: 1 },
                opening_info: [{ value: 1, offset, limit: 4, folded: false }],
            },
        });
        expect(model.root.groups[0].list.offset).toBe(offset);
        expect(getKanbanRecordTexts()).toEqual(
            names.map((name) => (name === "Quote B" ? "Quote B current" : name))
        );
        expect(crm.savedAge()).toBe("");

        const freshLoad = h.requests.length;
        const freshFilter = Object.values(h.search().searchItems).find(
            ({ name }) => name === "quotes"
        );
        await h.capture(
            () => h.search().toggleSearchItem(freshFilter.id),
            ({ search }) => !search.facets.some(({ values }) => values.includes("Quotes"))
        );
        await animationFrame();
        const { kwargs } = h.requests
            .slice(freshLoad)
            .find(({ method }) => method === GROUPED_READ);
        expect(kwargs.domain).not.toEqual(saved.domain);
        expect(kwargs.opening_info).toBe(undefined);
        expect(getKanbanRecordTexts()).toEqual(["Quote E", "Quote D"]);
    });
}

for (const invalidated of [false, true]) {
    test.tags("desktop");
    test(`Cold startup ${
        invalidated
            ? "withholds an invalidated bookmark"
            : "restores the grouped bookmark and its age"
    } after owner binding`, async () => {
        patchWithCleanup(browser.navigator, { serviceWorker: undefined });
        browser.localStorage.setItem(LEGACY_TEAM, "2");
        const h = await setupPipeline({ withDisk: true });
        const { crm } = h;
        await h.capture(
            () => h.open("kanban"),
            ({ teamId }) => teamId === 2
        );
        await h.capture(
            () => selectTeam("North"),
            ({ teamId }) => teamId === 1
        );
        const filter = Object.values(h.search().searchItems).find(({ name }) => name === "quotes");
        const filtered = await h.capture(
            () => h.search().toggleSearchItem(filter.id),
            ({ teamId, search }) =>
                teamId === 1 && search.facets.some(({ values }) => values.includes("Quotes")),
            "The Quotes filter was not saved"
        );
        await waitFor(".o_kanban_record:contains(Quote E)");
        await h.loadMoreInFirstColumn(3);
        const { data, pipeline: saved } = await waitUntil(
            () => {
                const shell = crm.pipelineShell;
                return (
                    shell?.pipeline.teamId === filtered.teamId &&
                    shell.pipeline.search.key === filtered.search.key &&
                    shell.pipeline.extent.columns[0]?.loadedCount === 4 &&
                    crm.isLoadCurrent(shell.token) &&
                    shell
                );
            },
            { message: "The bookmarked kanban was not captured for offline boot" }
        );
        expect(data.length).toBeGreaterThan(0);
        await h.waitForSavedDiskData(data);
        expect(
            await readRPCDiskEntries(data, session.registry_hash, await getReadKey())
        ).toHaveLength(data.length);
        expect(getKanbanRecordTexts()).toEqual(["Quote E", "Quote D", "Quote C", "Quote B"]);
        expect(".o_crm_offline_status").toHaveCount(0);

        const binding = Promise.withResolvers();
        const restoring = Promise.withResolvers();
        after(binding.resolve);
        patchWithCleanup(CrmSearchModel.prototype, {
            _restorePipeline() {
                const restore = super._restorePipeline(...arguments);
                if (!crm.owner) {
                    restoring.resolve();
                }
                return restore;
            },
        });
        const { owner } = crm;
        await h.useDiskOnlyCache();
        h.goOffline();
        crm.owner = undefined;
        crm.state.ownerActive = false;
        crm.state.bootOffline = true;
        crm.binding = crm.initialization = binding.promise.then(() => {
            crm.owner = owner;
            crm.state.ownerActive = true;
            return owner;
        });
        const opening = h.open("kanban");
        try {
            await Promise.race([
                restoring.promise,
                opening.then(() => {
                    throw new Error(
                        "The bookmarked kanban opened without restoring its search state"
                    );
                }),
            ]);
            expect(crm.ownerActive).toBe(false);
            if (invalidated) {
                expect(await h.store.clearReadData()).toBe(true);
            }
        } finally {
            binding.resolve();
        }
        await opening;
        const search = h.search();

        const helper = ".o_crm_offline_helper";
        const status = ".o_crm_offline_status_text";
        if (invalidated) {
            await waitFor(`${helper} [role=status]`);
            expect(".o_kanban_record").toHaveCount(0);
            expect(search.getSavedPipeline()).toBe(undefined);
            expect(status).not.toHaveText(/Saved (at |\w{3} )/);
        } else {
            await waitFor(".o_kanban_record:contains('Quote E')");
            expect(getKanbanRecordTexts()).toEqual(["Quote E", "Quote D", "Quote C", "Quote B"]);
            expect(search.getSavedPipeline()).toEqual(saved);
            expect(status).toHaveText(/Saved (at |\w{3} )/);
            expect(".o_crm_offline_status_actions button[aria-expanded]").toHaveText(
                "Why are some actions unavailable?"
            );
            expect(helper).toHaveCount(0);
        }
    });
}

test("Kanban shows a rejected edit only on the independently readable card", async () => {
    const h = await setupPipeline();
    const { crm } = h;
    const { offline, owner } = crm;
    const card = ".o_kanban_record:contains(Quote E)";
    const edited = ".o_kanban_record:contains(Unsent rename)";
    const badge = ".o_crm_offline_card_status";
    await h.capture(() => h.open("kanban"));
    await waitFor(card);
    h.goOffline();

    const value = crmOfflineOperations.prepare({
        kind: "call_kw",
        params: {
            model: "crm.lead",
            method: "web_save",
            args: [[5], { name: "Unsent rename" }],
            kwargs: { context: user.context },
        },
    });
    const entry = {
        key: browser.crypto.randomUUID(),
        epoch: owner.epoch,
        seq: 1,
        state: "pending",
        value,
    };
    const route = crmOfflineOperations.project(value);
    let rows = [
        { key: entry.key, seq: entry.seq, state: entry.state, name: CRM_OFFLINE_HANDLER, route },
    ];
    patchWithCleanup(offline, {
        keyedProjection: async () => ({
            reset: true,
            revision: offline.keyedRevision(),
            entries: rows,
        }),
        keyedEntries: async (_handler, { keys = [] } = {}) =>
            keys.includes(entry.key) ? [entry] : [],
    });
    offline._notifyKeyed();
    await waitFor(`${edited} ${badge}:text('Waiting to send')`);

    const error = makeServerError({
        type: "AccessError",
        context: {
            crm_offline_rejection: "target",
            offline_refusal: { key: entry.key, code: "AccessError", replay: true },
        },
    });
    const refusal = crmOfflineOperations.classify({ entry, error, resend: true });
    expect(refusal).toMatchObject({ state: "rejected", reason: "lead_unavailable" });
    rows = rows.map((row) => ({ ...row, ...refusal }));
    crm.onWriteSettlement(entry, refusal);
    offline._notifyKeyed();
    await animationFrame();
    expect(card).toHaveCount(0);
    expect(edited).toHaveCount(0);
    expect(badge).toHaveCount(0);

    crm.invalidateReads();
    h.goOnline();
    await h.capture(() => h.open("kanban"));
    await waitFor(card);
    expect(crm.getReviewEntry(entry.key)).toMatchObject({
        state: "rejected",
        reason: "lead_unavailable",
    });
    expect(crm.getReviewEntry(entry.key).leadId).toBe(undefined);
    await waitFor(`${card} ${badge}:text('Not sent')`);
    expect(edited).toHaveCount(0);
    expect(badge).toHaveCount(1);

    rows = [];
    offline._notifyKeyed();
    await waitFor(`${card}:not(:has(${badge}))`);
});

for (const recovery of ["Back", "saved link after resizing", "browser Back"]) {
    test.tags("desktop");
    test(`CRM helper recovery: ${recovery} restores saved Kanban from an unsaved List`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const { action } = h.crm;
        const loadState = action.loadState;
        const board = await h.capture(() => h.open("kanban"));
        await h.waitForSavedGroupRead(1);
        expect(getKanbanRecordTexts()).toEqual(["Quote E", "Quote D"]);

        h.goOffline();
        h.crm.offline.setOffline(true);
        await h.useDiskOnlyCache();
        await action.switchView("list");
        expect(action.loadState).toBe(loadState);
        const helper = ".o_crm_offline_helper:not(:has([data-crm-offline-action='search']))";
        await waitFor(`${helper} [role=status]`);
        expect(".o_data_row").toHaveCount(0);
        if (recovery === "browser Back") {
            browser.history.back();
        } else if (recovery === "Back") {
            await contains(`${helper} button:text(Back)`).click();
        } else {
            await resize({ width: 375, height: 667 });
            h.crm.announce("search_unavailable");
            h.crm.announce("not_saved", { navigation: true });
            await contains(`${helper} nav a:text('Pipeline: North')`).click();
        }
        await waitFor(".o_kanban_record:contains('Quote E')");
        expect(getKanbanRecordTexts()).toEqual(["Quote E", "Quote D"]);
        expect(h.search().getSavedPipeline()).toEqual(board);
        expect(`${helper}, .o_error_dialog`).toHaveCount(0);
        expect(action.loadState).toBe(loadState);
        if (recovery === "saved link after resizing") {
            expect(".o_crm_offline_status_text").toHaveText(/Search needs a connection\./);
            expect(".o_crm_offline_status_text").not.toHaveText(/Not saved on this device\./);
        }
    });
}

test.tags("desktop");
test("CRM helper recovery: a List limit override does not change the saved Kanban card limit", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    onRpc("crm.lead", "get_views", async ({ parent }) => {
        const result = await parent();
        const kanban = result.views.kanban;
        if (kanban) {
            kanban.arch = kanban.arch.replace(' limit="2"', "");
        }
        return result;
    });
    const h = await setupPipeline({ withDisk: true });
    const { action } = h.crm;
    const board = await h.capture(() => h.open("kanban"));
    await h.waitForSavedGroupRead(1);
    expect(board.extent.columns[0].limit).toBe(80);
    const cards = getKanbanRecordTexts();
    expect(cards).toHaveLength(6);
    const originalAction = await action.currentAction;

    h.goOffline();
    await h.useDiskOnlyCache();
    await h.open("list", {}, { ...originalAction, limit: 2 });
    expect(action.currentController.props).toMatchObject({ type: "list", limit: 2 });
    const helper = ".o_crm_offline_helper:not(:has([data-crm-offline-action='search']))";
    await contains(`${helper} nav a:text('Pipeline: North')`).click();

    await waitUntil(() => getKanbanRecordTexts().length === cards.length, {
        message: `Saved Kanban did not render exactly ${cards.length} cards`,
    });
    expect(action.currentController.props).toMatchObject({ type: "kanban", limit: 2 });
    expect(h.kanban().initialLimit).toBe(80);
    expect(getKanbanRecordTexts()).toEqual(cards);
    expect(h.search().getSavedPipeline()).toEqual(board);
    expect(`${helper}, .o_error_dialog`).toHaveCount(0);
});

test.tags("desktop");
test("CRM helper recovery: reopening a saved List keeps the normal Kanban limit after reconnect", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    onRpc("crm.lead", "get_views", async ({ parent }) => {
        const result = await parent();
        for (const type of ["kanban", "list"]) {
            const view = result.views[type];
            if (view) {
                view.arch = view.arch.replace(' limit="2"', "");
            }
        }
        return result;
    });
    const h = await setupPipeline({ withDisk: true });
    const { action } = h.crm;
    await h.capture(() => h.open("kanban"));
    const originalAction = await action.currentAction;
    const cards = getKanbanRecordTexts();
    expect(h.kanban().initialLimit).toBe(80);
    expect(cards).toHaveLength(6);

    const saved = await h.capture(() => h.open("list", {}, { ...originalAction, limit: 2 }));
    await h.waitForSavedDiskData(saved.bootData);
    const rows = queryAllTexts(".o_data_row td[name='name']");
    expect(saved.extent).toMatchObject({ offset: 0, limit: 2 });
    expect(rows).toHaveLength(2);
    await h.capture(() => h.open("kanban"));

    h.goOffline();
    await h.useDiskOnlyCache();
    const controller = action.currentController;
    expect(
        await recoverCrmPipeline(h.crm, () => action.currentController === controller, {
            choices: [saved],
        })
    ).toBe(true);
    await waitFor(".o_data_row td[name='name']");
    expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(rows);
    expect(h.search().getSavedPipeline()).toEqual(saved);
    const recoveredAction = await action.currentAction;

    h.resetRpcCache();
    h.goOnline();
    await h.capture(() => action.switchView("kanban"));
    expect(h.kanban().initialLimit).toBe(80);
    expect(getKanbanRecordTexts()).toEqual(cards);
    expect(recoveredAction.limit).toBe(originalAction.limit);
    expect(".o_error_dialog").toHaveCount(0);
});

test.tags("desktop");
test("CRM helper recovery: Back opens another saved team when the previous board was evicted", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "2");
    const h = await setupPipeline({ withDisk: true });
    const south = await h.capture(() => h.open("kanban"));
    await h.waitForSavedGroupRead(2);
    const southCards = getKanbanRecordTexts();
    expect(southCards).not.toHaveLength(0);
    const north = await h.capture(
        () => selectTeam("North"),
        ({ teamId }) => teamId === 1
    );
    const northRead = await h.waitForSavedGroupRead(1);
    await h.disk.delete(GROUPED_READ, northRead);
    expect(
        await readRPCDiskEntries(north.bootData, session.registry_hash, await getReadKey())
    ).toBe(undefined);
    h.goOffline();
    h.crm.offline.setOffline(true);
    await h.useDiskOnlyCache();

    await h.crm.action.switchView("list");
    const helper = ".o_crm_offline_helper:not(:has([data-crm-offline-action='search']))";
    await contains(`${helper} button:text(Back)`).click();
    await waitFor(".o_kanban_record");
    expect(getKanbanRecordTexts()).toEqual(southCards);
    expect(h.search().getSavedPipeline()).toEqual(south);
    expect(`${helper}, .o_error_dialog`).toHaveCount(0);
});

test.tags("desktop");
test("CRM helper recovery: Back opens the saved List when Kanban data was evicted", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    const h = await setupPipeline({ withDisk: true });
    const board = await h.capture(() => h.open("kanban"));
    const groupedRead = await h.waitForSavedGroupRead(1);
    const list = await h.capture(
        () => switchView("list"),
        ({ viewType }) => viewType === "list"
    );
    const records = queryAllTexts(".o_data_row td[name='name']");
    expect(records).toHaveLength(2);
    const readKey = await getReadKey();
    await h.waitForSavedDiskData(list.bootData);
    await h.disk.delete(GROUPED_READ, groupedRead);
    expect(await h.store.getPipeline(board)).toEqual(board);
    expect(await readRPCDiskEntries(board.bootData, session.registry_hash, readKey)).toBe(
        undefined
    );
    h.goOffline();
    h.crm.offline.setOffline(true);
    await h.useDiskOnlyCache();
    const { action } = h.crm;
    await action.switchView("kanban");
    const helper = ".o_crm_offline_helper:not(:has([data-crm-offline-action='search']))";
    await waitFor(`${helper} [role=status]`);
    await contains(`${helper} button:text(Back)`).click();
    await waitFor(".o_data_row");
    expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(records);
    expect(h.search().getSavedPipeline()).toEqual(list);
    expect(`${helper}, .o_error_dialog`).toHaveCount(0);
});

test("Open the saved list at its last page and refuse an unsaved view", async () => {
    const h = await setupPipeline({ withDisk: true });
    await h.capture(() => h.open("kanban"));
    await h.capture(
        () => selectTeam("North"),
        ({ teamId }) => teamId === 1
    );
    const isSmall = getService("ui").isSmall;
    h.goOffline();
    await animationFrame();
    let selector = ".o_switch_view.o_list";
    if (isSmall) {
        await contains(".o_cp_switch_buttons .dropdown-toggle").click();
        selector = ".o_cp_switch_buttons .o-dropdown-item:text('List')";
    }
    const unsaved = await waitFor(selector);
    expect(unsaved).not.toHaveAttribute("data-available-offline");
    expect(unsaved).toHaveAttribute("data-crm-pipeline-view", "list");
    unsaved.focus();
    expect(unsaved).toBeFocused();
    const queries = h.requests.filter(({ method }) => method === PAGE_READ).length;
    unsaved.click();
    await animationFrame();
    expect(unsaved.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(unsaved.getAttribute("aria-describedby"))?.textContent).toBe(
        "Not saved on this device."
    );
    expect(".o_data_row").toHaveCount(0);
    expect(h.requests.filter(({ method }) => method === PAGE_READ)).toHaveLength(queries);

    h.goOnline();
    await animationFrame();
    if (isSmall && document.querySelector(".o_cp_switch_buttons .o-dropdown-item")) {
        await contains(".o_cp_switch_buttons .dropdown-toggle").click();
    }
    await h.capture(() => switchView("list"));
    expect(".o_cp_team_switcher").toHaveText("North");
    const saved = await h.capture(
        () => pagerNext(),
        ({ extent }) => extent.offset === 2
    );
    await h.waitForSavedDiskData(saved.bootData);
    await animationFrame();
    const names = queryAllTexts(".o_data_row td[name='name']");
    expect(saved).toMatchObject({
        viewType: "list",
        teamId: 1,
        extent: { offset: 2, limit: 2 },
    });
    expect(names).toEqual(["Quote C", "Quote B"]);
    if (!isSmall) {
        expect(getPagerValue()).toEqual([3, 4]);
        expect(getPagerLimit()).toBe(6);
    }

    await h.capture(
        () => switchView("kanban"),
        ({ viewType }) => viewType === "kanban"
    );
    h.goOffline();
    await animationFrame();
    if (isSmall) {
        await contains(".o_cp_switch_buttons .dropdown-toggle").click();
        await waitFor(selector);
    }
    expect(selector).toHaveAttribute("data-available-offline");
    await contains(selector).click();
    await waitFor(".o_data_row td[name='name']:text('Quote C')");
    expect(h.search().getSavedPipeline()).toEqual(saved);
    expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(names);
    if (!isSmall) {
        expect(getPagerValue()).toEqual([3, 4]);
        expect(getPagerLimit()).toBe(6);
    }
    expect(".o_crm_offline_status_text").toHaveText(/Saved/);
});

for (const outcome of ["opened", "view unavailable", "data evicted during load", "newer refusal"]) {
    test.tags("desktop");
    test(`Saved Pipeline recovery after an unsaved List page (${outcome})`, async () => {
        const h = await setupPipeline({ withDisk: true });
        mockDate("2026-02-04T10:42:00", "Etc/UTC");
        await h.capture(() => h.open("kanban"));
        const board = await h.capture(
            () => selectTeam("West"),
            ({ teamId }) => teamId === 4
        );
        expect(board.leadIds).toEqual([]);
        await h.waitForSavedDiskData(board.bootData);
        mockDate("2026-02-04T10:43:00", "Etc/UTC");
        await h.capture(() => switchView("list"));
        await h.capture(
            () => selectTeam("North"),
            ({ teamId }) => teamId === 1
        );
        const list = await h.capture(
            () => pagerNext(),
            ({ extent }) => extent.offset === 2
        );
        await h.waitForSavedDiskData(list.bootData);

        h.goOffline();
        h.crm.offline.setOffline(true);
        await h.useDiskOnlyCache();
        await h.open("list");
        const savedChoice = 'a[data-crm-offline-action="saved_state"]:text("Pipeline: West")';
        const status = ".o_crm_offline_status_text";
        const rows = ".o_data_row td[name='name']";
        const notSaved = /Not saved on this device\./;
        await waitFor(savedChoice);
        const names = queryAllTexts(rows);
        const requestCount = h.requests.length;
        expect(getPagerValue()).toEqual([3, 4]);
        await pagerNext();
        expect(status).toHaveText(notSaved);
        expect(getPagerValue()).toEqual([3, 4]);
        expect(queryAllTexts(rows)).toEqual(names);

        const loading = Promise.withResolvers();
        const release = Promise.withResolvers();
        const activation = Promise.withResolvers();
        const presentation = Promise.withResolvers();
        after(release.resolve);
        patchWithCleanup(CrmOfflineHelper.prototype, {
            openAlternative(...args) {
                const open = super.openAlternative(...args);
                activation.resolve(open);
                return open;
            },
        });
        patchWithCleanup(h.crm, {
            async loadPipelineViews() {
                loading.resolve();
                await release.promise;
                if (outcome === "view unavailable") {
                    throw new ConnectionLostError(PIPELINE_VIEWS_URL);
                }
                if (outcome === "data evicted during load") {
                    const { table, key } = board.bootData.find(
                        ({ table }) => table === GROUPED_READ
                    );
                    await h.disk.delete(table, key);
                }
                return super.loadPipelineViews(...arguments);
            },
            onViewPresented(token) {
                if (outcome === "opened") {
                    presentation.resolve(() => super.onViewPresented(token));
                } else {
                    super.onViewPresented(token);
                }
            },
        });
        const open = contains(savedChoice).click();
        await loading.promise;
        expect(status).toHaveText(notSaved);
        if (outcome === "newer refusal") {
            await pagerNext();
        }
        release.resolve();
        await open;
        await activation.promise;
        if (outcome === "opened") {
            expect(h.crm.state.reason).toBe(getCrmOfflineReason("not_saved"));
            (await presentation.promise)();
        }
        if (outcome === "view unavailable") {
            expect(h.crm.state.navigationReason).toBe(getCrmOfflineReason("not_saved"));
            expect(h.crm.state.reason).toBe(getCrmOfflineReason("not_saved"));
            expect(getPagerValue()).toEqual([3, 4]);
            expect(queryAllTexts(rows)).toEqual(names);
        } else if (outcome === "data evicted during load") {
            await waitFor(".o_crm_offline_helper [role=status]");
            await animationFrame();
            expect(status).toHaveText(notSaved);
            expect(status).not.toHaveText(/Saved at/);
        } else {
            await waitFor(".o_kanban_group_nocontent");
            await animationFrame();
            expect(h.search().getSavedPipeline()).toEqual(board);
            expect(".o_kanban_record").toHaveCount(0);
            expect(status).toHaveText(/Saved at 10:42/);
            if (outcome === "opened") {
                expect(status).toHaveText(/Waiting for the connection\./);
                expect(status).not.toHaveText(notSaved);
            } else {
                expect(status).toHaveText(notSaved);
            }
        }
        expect(h.requests).toHaveLength(requestCount);
    });
}

for (const mobile of [false, true]) {
    for (const saved of [true, false]) {
        test.tags("desktop");
        test(`${mobile ? "Mobile Back" : "Pipeline breadcrumb"} ${
            saved ? "restores" : "refuses"
        } the prior filtered List page`, async () => {
            if (mobile) {
                await resize({ width: 375, height: 667 });
            }
            browser.localStorage.setItem(LEGACY_TEAM, "1");
            const h = await setupPipeline({ withDisk: true });
            await h.capture(() => h.open("kanban"));
            const filter = Object.values(h.search().searchItems).find(
                ({ name }) => name === "quotes"
            );
            await h.capture(() => h.search().toggleSearchItem(filter.id));
            await h.capture(
                () => switchView("list"),
                ({ viewType }) => viewType === "list"
            );
            const secondPage = await h.capture(
                () => pagerNext(),
                ({ extent }) => extent.offset === 2
            );
            expect(secondPage.leadIds).toInclude(3);
            const row = ".o_data_row:not(.o_disabled_offline) td[name='name']:text('Quote C')";
            const unsavedRow = ".o_data_row.o_disabled_offline td[name='name']:text('Quote B')";
            const field = ".o_form_view .o_field_widget[name='name']";
            const displayedName = () => {
                const widget = queryOne(field);
                return widget.querySelector("input")?.value ?? widget.textContent.trim();
            };
            const back = mobile
                ? ".o_navbar_breadcrumbs button.o_back_button"
                : ".o_control_panel li.o_back_button > a:text('Pipeline')";
            expect(
                await h.store.saveLead(3, {
                    specification: { name: {}, display_name: {} },
                    records: [{ id: 3, name: "Quote C", display_name: "Quote C" }],
                })
            ).toBe(true);
            const held = Promise.withResolvers();
            after(held.resolve);
            onRpc("crm.lead", "web_read", () => held.promise);
            await h.capture(
                () => switchView("kanban"),
                ({ viewType }) => viewType === "kanban"
            );
            h.goOffline();
            await animationFrame();
            await switchView("list");
            await waitFor(row);
            const unsavedLeadId = 2;
            const membership = await waitUntil(
                () => {
                    const read = h.crm.state.visibleLeadRead;
                    return (
                        read?.pending === null &&
                        read.ids.includes(unsavedLeadId) &&
                        h.crm.isLoadCurrent(read.token) &&
                        read
                    );
                },
                { message: "The restored List did not resolve Quote B's offline membership" }
            );
            expect(await h.crm.hasSavedLeadSnapshot(unsavedLeadId, membership.token)).toBe(false);
            await waitFor(unsavedRow);
            expect(unsavedRow).toHaveAttribute("aria-disabled", "true");
            await contains(row).click();
            const action = getService("action");
            await waitFor(field);
            expect(displayedName()).toBe("Quote C");
            expect(".o_crm_offline_status_text").toHaveText(/Saved (at|\w{3}) \d{2}:\d{2}/);
            if (!saved) {
                expect(
                    await h.store.savePipeline(
                        {
                            ...secondPage,
                            extent: { ...secondPage.extent, offset: 0 },
                        },
                        { savedAt: secondPage.savedAt + 1 }
                    )
                ).toBe(true);
                expect((await h.store.getPipeline(secondPage)).extent.offset).toBe(0);
            }
            await h.crm.refreshSavedFacts(h.store, h.crm.generation);
            const controller = getService("action").currentController;
            await contains(back).click();
            if (saved) {
                await waitFor(row);
                expect(h.search().getSavedPipeline()).toMatchObject({
                    teamId: 1,
                    extent: { offset: 2, limit: 2 },
                });
                expect(queryAllTexts(".o_data_row td[name='name']")).toEqual([
                    "Quote C",
                    "Quote B",
                ]);
                expect(queryAllTexts(".o_crm_saved_facets .o_facet_value")).toEqual([
                    "Quotes",
                    "North",
                ]);
                if (!mobile) {
                    expect(getPagerValue()).toEqual([3, 4]);
                }
            } else {
                const status = ".o_crm_offline_status_text[role='status']";
                await waitUntil(() =>
                    document
                        .querySelector(status)
                        ?.textContent.includes("Not saved on this device.")
                );
                expect(status).toHaveText(/Not saved on this device\./);
                expect(action.currentController).toBe(controller);
                expect(displayedName()).toBe("Quote C");

                h.crm.beginRevalidation();
                h.goOnline();
                await waitFor(".o_crm_offline_helper");
                expect(field).toHaveCount(0);
                MockServer.env["crm.lead"].write([3], { name: "Quote C updated" });
                h.crm.finishRevalidation();
                held.resolve();
                await waitFor(field);
                expect(displayedName()).toBe("Quote C updated");
            }
        });
    }
}

for (const view of ["list", "kanban"]) {
    test(`Use ${view} RPC previews only after online CRM revalidation`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const otherView = view === "list" ? "kanban" : "list";
        const method = view === "list" ? PAGE_READ : GROUPED_READ;
        const row = view === "list" ? ".o_data_row td[name='name']" : ".o_kanban_record";
        const pipeline = await h.capture(() => h.open("kanban"));
        const action = await waitForMountedPipelineAction(pipeline);
        const open = (type) => h.open(type, undefined, { ...action, mobile_view_mode: type });
        await h.capture(() => open(view));
        if (view === "kanban") {
            await h.waitForSavedGroupRead(h.kanban().root.config.context.default_team_id);
        }
        await h.capture(() => open(otherView));
        patchWithCleanup(h.crm, { isPhoneOrApp: () => true, prime: async () => {} });
        h.crm.checkedCompanies = false;

        let issued = Promise.withResolvers();
        let response = Promise.withResolvers();
        after(() => response.resolve());
        const route = `/web/dataset/call_kw/crm.lead/${method}`;
        onRpc(route, async (request) => {
            const { id, params } = await request.clone().json();
            issued.resolve({ id, key: rpcKey(route, params) });
            if (await response.promise) {
                throw makeServerError({
                    errorName: "odoo.exceptions.AccessError",
                    message: "Read refused",
                });
            }
        });
        const initial = open(view);
        await issued.promise;
        await animationFrame();
        expect(`${row}:text('Quote E')`).toHaveCount(0);
        expect(h.crm.savedAge()).toBe("");

        h.crm.checkedCompanies = true;
        response.resolve();
        await initial;
        await waitFor(`${row}:text('Quote E')`);
        expect(h.crm.savedAge()).toBe("");
        expect(h.reads.filter(([method]) => method === "getPipeline")).toEqual([]);
        await h.capture(() => open(otherView));

        issued = Promise.withResolvers();
        response = Promise.withResolvers();
        const refreshing = open(view);
        await issued.promise;
        await waitFor(`${row}:text('Quote E')`);
        expect(h.crm.savedAge()).toMatch(/Saved at/);
        h.crm.state.crmLost = true;
        await animationFrame();
        expect(`${row}:text('Quote E')`).toHaveCount(1);
        expect(h.crm.savedAge()).toMatch(/Saved at/);

        h.crm.state.crmLost = false;
        response.resolve();
        await refreshing;
        await waitUntil(() => h.crm.savedAge() === "");
        expect(`${row}:text('Quote E')`).toHaveCount(1);

        await h.capture(() => open(otherView));
        issued = Promise.withResolvers();
        response = Promise.withResolvers();
        const refused = open(view);
        const { id: deniedId, key: deniedKey } = await issued.promise;
        await waitFor(`${row}:text('Quote E')`);
        expect(h.crm.savedAge()).toMatch(/Saved at/);
        expect(await h.disk.read(method, deniedKey)).not.toBe(undefined);
        const evicted = Promise.withResolvers();
        patchWithCleanup(RPCCache.prototype, {
            discardDiskEntry(table, key) {
                const deletion = super.discardDiskEntry(...arguments);
                if (table === method && key === deniedKey) {
                    evicted.resolve(deletion);
                }
                return deletion;
            },
        });
        const received = Promise.withResolvers();
        const onResponse = ({ detail }) => {
            if (detail.data.id === deniedId) {
                received.resolve(detail);
            }
        };
        rpcBus.addEventListener("RPC:RESPONSE", onResponse);
        after(() => rpcBus.removeEventListener("RPC:RESPONSE", onResponse));
        response.resolve(true);
        const { error, result } = await received.promise;
        expect({
            code: error?.code,
            exceptionName: error?.exceptionName,
            message: error?.message,
        }).toEqual({
            code: 0,
            exceptionName: "odoo.exceptions.AccessError",
            message: "Read refused",
        });
        expect(result).toBe(undefined);
        await refused;
        await waitFor(".o_crm_offline_helper");
        expect(`${row}:text('Quote E')`).toHaveCount(0);
        expect(h.crm.savedAge()).toBe("");
        await evicted.promise;
        expect(await h.disk.read(method, deniedKey)).toBe(undefined);

        await h.capture(() => open(otherView));
        issued = Promise.withResolvers();
        response = Promise.withResolvers();
        const diskRead = Promise.withResolvers();
        patchWithCleanup(h.disk, {
            async read(table, key) {
                const value = await super.read(table, key);
                if (table === method && key === deniedKey) {
                    diskRead.resolve(value);
                }
                return value;
            },
        });
        MockServer.env["crm.lead"].write([5], { name: "Quote Z authorized" });
        const reopening = open(view);
        expect((await issued.promise).key).toBe(deniedKey);
        expect(await diskRead.promise).toBe(undefined);
        await animationFrame();
        expect(`${row}:text('Quote E')`).toHaveCount(0);
        expect(`${row}:text('Quote Z authorized')`).toHaveCount(0);
        expect(h.crm.savedAge()).toBe("");
        response.resolve();
        await reopening;
        await waitFor(`${row}:text('Quote Z authorized')`);
        expect(`${row}:text('Quote E')`).toHaveCount(0);
        expect(h.crm.savedAge()).toBe("");
    });
}

for (const timing of ["during the check", "after the check", "after retiring the first load"]) {
    test(`Phone Kanban shows the authorized first page ${timing}`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const { crm, store } = h;
        await h.capture(() => h.open("kanban"));
        await h.waitForSavedGroupRead(1);
        const pipeline = await h.capture(
            () => switchView("list"),
            ({ viewType }) => viewType === "list"
        );
        const action = await waitForMountedPipelineAction(pipeline);
        const { owner, companySelection: companies } = crm;
        const registryHash = session.registry_hash;
        const invalidates = timing === "after retiring the first load";
        const previousSignature = "a3".repeat(32);
        expect(await store.saveAccessSignature(previousSignature)).toBe(true);
        patchWithCleanup(crm, { isPhoneOrApp: () => true, prime: async () => {} });
        mockGuardReadiness(
            { owner, registryHash },
            invalidates ? "b3".repeat(32) : previousSignature
        );
        const requested = Promise.withResolvers();
        const firstReply = Promise.withResolvers();
        const firstResponse = invalidates && Promise.withResolvers();
        after(firstReply.resolve);
        let groupedReads = 0;
        onRpc("crm.lead", GROUPED_READ, async () => {
            if (++groupedReads === 1) {
                requested.resolve();
                await firstReply.promise;
            }
        });
        if (firstResponse) {
            let firstRpcId;
            const onRequest = ({ detail: { data } }) => {
                if (data.params.model === "crm.lead" && data.params.method === GROUPED_READ) {
                    firstRpcId = data.id;
                    rpcBus.removeEventListener("RPC:REQUEST", onRequest);
                }
            };
            const onResponse = ({ detail }) => {
                if (detail.data.id === firstRpcId) {
                    firstResponse.resolve(detail);
                }
            };
            rpcBus.addEventListener("RPC:REQUEST", onRequest);
            rpcBus.addEventListener("RPC:RESPONSE", onResponse);
            after(() => {
                rpcBus.removeEventListener("RPC:REQUEST", onRequest);
                rpcBus.removeEventListener("RPC:RESPONSE", onResponse);
            });
        }
        const currentCard = ".o_kanban_record:text('Quote Z current')";
        MockServer.env["crm.lead"].write([5], { name: "Quote Z current" });
        crm.beginRevalidation({ onlineBoot: true });
        const opening = h.open("kanban", undefined, { ...action, mobile_view_mode: "kanban" });
        await requested.promise;
        await opening;
        const model = h.kanban();
        const firstLoad = model.crmLoad;
        const helper = ".o_crm_offline_helper";
        await waitFor(helper);
        if (timing === "during the check") {
            firstReply.resolve();
            await waitUntil(() => firstLoad.networkSource?.source === "network");
            await animationFrame();
        }
        expect(".o_kanban_record").toHaveCount(0);
        expect(crm.savedAge()).toBe("");

        expect(
            (
                await crm.revalidate({
                    owner,
                    registryHash,
                    companyIds: companies,
                    allowedCompanyIds: companies,
                    revokedCompanyIds: [],
                    registryChanged: false,
                })
            )?.registryHash
        ).toBe(registryHash);
        if (timing === "after the check") {
            firstReply.resolve();
        }
        await waitFor(currentCard);
        expect(helper).toHaveCount(0);
        expect(crm.savedAge()).toBe("");
        expect(groupedReads).toBe(invalidates ? 2 : 1);
        if (invalidates) {
            expect(crm.isLoadCurrent(firstLoad)).toBe(false);
            expect(firstLoad.pending).toBe(true);
            MockServer.env["crm.lead"].write([5], { name: "Quote Z retired" });
            firstReply.resolve();
            const { result } = await firstResponse.promise;
            expect(
                result?.groups.flatMap((group) => group.__records ?? []).find(({ id }) => id === 5)
                    ?.name
            ).toBe("Quote Z retired");
            await animationFrame();
            expect(firstLoad.networkSource).toBe(undefined);
            expect(".o_kanban_record:text('Quote Z retired')").toHaveCount(0);
        }
        expect(currentCard).toHaveCount(1);
    });
}

test("A held List page shows recovery until its authorized reply arrives", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    const h = await setupPipeline();
    await h.capture(() => h.open("kanban"));
    await h.capture(() => switchView("list"));
    const accessSignature = "c3".repeat(32);
    expect(await h.store.saveAccessSignature(accessSignature)).toBe(true);
    const { db, uid } = h.crm.owner;
    const registryHash = session.registry_hash;
    const { allowed_company_ids: companies } = user.context;
    onRpc("/web/session/get_session_info", () => ({
        db,
        uid,
        is_internal_user: true,
        registry_hash: registryHash,
        user_companies: {
            current_company: companies[0],
            allowed_companies: Object.fromEntries(companies.map((id) => [id, { id }])),
        },
    }));
    mockGuardReadiness({ owner: h.crm.owner, registryHash }, accessSignature);
    let cut = true;
    onRpc(
        "/web/webclient/version_info",
        () => (cut ? new Response("", { status: 502 }) : undefined),
        { pure: true }
    );
    const started = Promise.withResolvers();
    const reply = Promise.withResolvers();
    after(reply.resolve);
    const offsets = [];
    onRpc("crm.lead", PAGE_READ, async ({ kwargs }) => {
        offsets.push(kwargs.offset);
        if (offsets.length === 1) {
            started.resolve();
            await reply.promise;
        }
    });
    const next = pagerNext();
    await started.promise;
    await h.crm.offline.checkConnection();
    const helper = ".o_crm_offline_helper";
    await waitFor(`${helper} [role=status]:text('This needs the connection.')`);
    expect(`${helper} button[data-crm-offline-action='recovery']`).toHaveText("Back");
    await waitFor(`${helper} nav a`);
    expect(`${helper} nav a`).toHaveCount(2);
    expect(".o_data_row").toHaveCount(0);

    cut = false;
    reply.resolve();
    await next;
    await waitFor(".o_data_row td[name='name']:text('Quote C')");
    expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(["Quote C", "Quote B"]);
    expect(helper).toHaveCount(0);
    expect(offsets).toEqual([2]);
});

describe("CRM List settlement", () => {
    describe.current.tags("desktop");

    async function openList(options) {
        let model;
        patchWithCleanup(crmListView.Model.prototype, {
            setup() {
                super.setup(...arguments);
                model = this;
            },
        });
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const saved = await h.capture(() => h.open("list", options));
        await waitFor(".o_data_row td[name='name']:text('Quote E')");
        return { h, model, saved, currentModel: () => model };
    }

    async function settle(crm, id, source = "local", appliedOnFirstAttempt = false) {
        const entry = {
            epoch: crm.owner.epoch,
            value: {
                kind: "call_kw",
                request: {
                    params: {
                        model: "crm.lead",
                        method: "web_save",
                        args: [[id], { name: "Quote C replayed" }],
                        kwargs: { context: user.context },
                    },
                },
            },
        };
        const outcome = { state: "retired" };
        if (source === "peer") {
            const notice = await crm.makeLeadSettlementNotice(
                crm.owner,
                entry,
                outcome,
                appliedOnFirstAttempt
            );
            await crm.onPeerLeadSettlement(crm.owner, notice.payload);
        } else {
            crm.onWriteSettlement(entry, outcome, { queued: true });
        }
    }

    for (const source of ["local", "peer"]) {
        for (const grouped of [false, true]) {
            test(`${source} replay refreshes the visible ${
                grouped ? "grouped" : "ungrouped"
            } page`, async () => {
                const { h, model } = await openList({
                    additionalContext: { search_default_quotes: 1 },
                });
                const search = h.search();
                let groupHeader;
                if (grouped) {
                    search.createNewGroupBy("team_id");
                    const header = await waitFor(".o_group_header");
                    if (!header.classList.contains("o_group_open")) {
                        await contains(header).click();
                    }
                    groupHeader = await waitFor(".o_group_header.o_group_open");
                }
                await pagerNext(groupHeader);
                const rows = ".o_data_row td[name='name']";
                await waitFor(`${rows}:text('Quote C')`);
                expect(queryAllTexts(rows)).toEqual(["Quote C", "Quote B"]);
                expect(getPagerValue(groupHeader)).toEqual([3, 4]);
                expect(getPagerLimit(groupHeader)).toBe(5);

                const { root } = model;
                const { domain } = search;
                expect(domain).toInclude(FILTER_DOMAIN[0]);
                const action = getService("action");
                const controller = action.currentController;
                const reads = [];
                onRpc("crm.lead", grouped ? GROUPED_READ : PAGE_READ, ({ kwargs }) => {
                    reads.push(kwargs);
                });
                MockServer.env["crm.lead"].write([3], { name: "Quote C replayed" });
                await settle(h.crm, 3, source);
                await waitFor(`${rows}:text('Quote C replayed')`);
                expect(queryAllTexts(rows)).toEqual(["Quote C replayed", "Quote B"]);
                expect(action.currentController).toBe(controller);
                expect(model.root).toBe(root);
                expect(root.config).toMatchObject({
                    domain,
                    groupBy: grouped ? ["team_id"] : [],
                    orderBy: [{ name: "name", asc: false }],
                });
                expect(reads).toHaveLength(1);
                if (grouped) {
                    expect(reads[0].opening_info).toMatchObject([
                        { folded: false, offset: 2, limit: 2 },
                    ]);
                    expect(root.groups[0].list.offset).toBe(2);
                } else {
                    expect(reads[0]).toMatchObject({ offset: 2, limit: 2 });
                    expect(root.offset).toBe(2);
                }
            });
        }
    }

    for (const grouped of [false, true]) {
        test(`Settlement retains visible checkbox selections in the ${
            grouped ? "grouped" : "ungrouped"
        } List`, async () => {
            const { h, model } = await openList();
            if (grouped) {
                h.search().createNewGroupBy("team_id");
                const header = await waitFor(".o_group_header");
                if (!header.classList.contains("o_group_open")) {
                    await contains(header).click();
                }
            }
            const rows = ".o_data_row";
            const checkbox = (name) => `${rows}:contains(${name}) .o_list_record_selector input`;
            await contains(checkbox("Quote E")).click();
            await contains(checkbox("Quote D")).click();
            const { root } = model;
            expect(root.selection.map(({ resId }) => resId)).toEqual([5, 4]);

            const leads = MockServer.env["crm.lead"];
            leads.write([5], { name: "Quote E replayed" });
            leads.unlink([4]);
            await settle(h.crm, 5);
            await waitFor(`${rows}:contains(Quote E replayed)`);
            expect(model.root).toBe(root);
            expect(checkbox("Quote E replayed")).toBeChecked();
            expect(checkbox("Quote C")).not.toBeChecked();
            expect(`${rows}:contains(Quote D)`).toHaveCount(0);
            expect(root.selection.map(({ resId }) => resId)).toEqual([5]);
        });
    }

    test("A pending rename leaves the List saved and restores the card after refusal and discard", async () => {
        const { h, saved, currentModel } = await openList();
        await h.waitForSavedDiskData(saved.bootData);
        await h.capture(() => h.open("kanban"));

        const { crm } = h;
        const { offline } = crm;
        h.goOffline();
        const value = crmOfflineOperations.prepare({
            kind: "call_kw",
            params: {
                model: "crm.lead",
                method: "web_save",
                args: [[5], { name: "Pending rename" }],
                kwargs: { context: user.context, specification: {} },
            },
        });
        const key = "pending-rename";
        const route = crmOfflineOperations.project(value);
        let state = "pending";
        patchWithCleanup(offline, {
            keyedProjection: () => ({
                revision: offline.keyedRevision(),
                reset: true,
                entries: state ? [{ name: CRM_OFFLINE_HANDLER, key, seq: 1, state, route }] : [],
            }),
            keyedEntries: (name, { keys } = {}) =>
                name === CRM_OFFLINE_HANDLER && state && (!keys || keys.includes(key))
                    ? [{ key, seq: 1, state, value }]
                    : [],
            async discardKeyed(name, discardedKey) {
                expect([name, discardedKey]).toEqual([CRM_OFFLINE_HANDLER, key]);
                state = null;
                this._notifyKeyed();
                return true;
            },
        });
        offline._notifyKeyed();
        await h.kanban().refreshCrmOverlays();
        await waitFor(".o_kanban_record:contains(Pending rename)");

        await h.useDiskOnlyCache();
        await crm.action.switchView("list");
        await waitFor(".o_data_row td[name='name']:text('Quote E')");
        const row = currentModel().root.records.find(({ resId }) => resId === 5);
        expect(row.evalContextWithVirtualIds.name).toBe(row.data.name);
        expect(crm.getEntries(5)).toMatchObject([{ key, state: "pending" }]);

        await crm.action.switchView("kanban");
        await waitFor(".o_kanban_record:contains(Pending rename)");
        const card = h.kanban().root.records.find(({ resId }) => resId === 5);
        const badge = `.o_kanban_record[data-id="${card.id}"] .o_crm_offline_card_status`;
        state = "rejected";
        offline._notifyKeyed();
        await waitFor(`${badge}:text('Not sent')`);
        expect(card.data.name).toBe("Quote E");
        expect(card.evalContextWithVirtualIds.name).toBe("Quote E");

        expect(await crm.discard(key)).toBe(true);
        await waitForNone(badge);
        expect(card.data.name).toBe("Quote E");
        expect(card.evalContextWithVirtualIds.name).toBe("Quote E");
    });

    test("Settlement preserves an unrelated dirty draft and repaints after discard", async () => {
        const { h, model } = await openList();
        const { root } = model;
        const [, draft] = root.records;
        await root.enterEditMode(draft);
        await draft.update({ name: "Unsaved inline change" });
        onRpc("crm.lead", PAGE_READ, () => expect.step("List read"));
        MockServer.env["crm.lead"].write([5], { name: "Quote E replayed" });
        await settle(h.crm, 5);
        await model.mutex.getUnlockedDef();
        await animationFrame();
        expect.verifySteps([]);
        expect(root.editedRecord).toBe(draft);
        expect(draft.dirty).toBe(true);
        expect(draft.data.name).toBe("Unsaved inline change");
        expect(root.records[0].data.name).toBe("Quote E");

        await contains(".o_list_button_discard").click();
        await waitFor(".o_data_row td[name='name']:text('Quote E replayed')");
        expect(root.editedRecord).toBe(undefined);
        expect(queryAllTexts(".o_data_row td[name='name']")).toEqual([
            "Quote E replayed",
            "Quote D",
        ]);
        expect.verifySteps(["List read"]);
    });

    test("A deferred settlement does not follow an edited List into a new query", async () => {
        const { h, model } = await openList();
        const { root } = model;
        const [, draft] = root.records;
        await root.enterEditMode(draft);
        await draft.update({ name: "Unsaved inline change" });
        const domains = [];
        onRpc("crm.lead", PAGE_READ, ({ kwargs }) => {
            domains.push(kwargs.domain);
        });
        await settle(h.crm, 5);
        const domain = [["id", "in", [4, 5]]];
        h.search().createNewFilters([{ description: "Selected leads", domain }]);
        await waitUntil(() => model.root !== root);
        await root.leaveEditMode({ discard: true });
        await animationFrame();
        await model.mutex.getUnlockedDef();
        expect(model.root.records.map(({ resId }) => resId)).toEqual([5, 4]);
        expect(domains).toEqual([["&", domain[0], ["team_id", "=", 1]]]);
    });

    for (const state of [
        "first peer attempt",
        "unrelated lead",
        "retired load",
        "destroyed List",
    ]) {
        test(`Settlement sends no List read for a ${state}`, async () => {
            const { h, model } = await openList();
            if (state === "retired load") {
                h.crm.retireLoad(model.crmLoad);
            } else if (state === "destroyed List") {
                await h.open("kanban");
                await waitFor(".o_kanban_record");
                expect(model.crmIsAlive()).toBe(false);
            }
            onRpc("crm.lead", PAGE_READ, () => expect.step("List read"));
            if (state === "first peer attempt") {
                await settle(h.crm, 5, "peer", true);
            } else {
                await settle(h.crm, state === "unrelated lead" ? 1 : 5);
            }
            await model.mutex.getUnlockedDef();
            await animationFrame();
            expect.verifySteps([]);
        });
    }

    for (const successor of ["new search", "inline edit", "retired load"]) {
        test(`A late List settlement read does not replace a ${successor}`, async () => {
            const { h, model } = await openList();
            const started = Promise.withResolvers();
            const reply = Promise.withResolvers();
            const stale = { records: [{ id: 5, name: "Late settlement value" }], length: 1 };
            after(() => reply.resolve(stale));
            let reads = 0;
            onRpc("crm.lead", PAGE_READ, () => {
                if (++reads === 1) {
                    started.resolve();
                    return reply.promise;
                }
            });
            const { root } = model;
            const [record, draft] = root.records;
            await settle(h.crm, record.resId);
            await started.promise;
            const search = h.search();
            const searchDomain = [["id", "=", 8]];
            if (successor === "new search") {
                search.createNewFilters([{ description: "North lead", domain: searchDomain }]);
                await waitFor(".o_data_row td[name='name']:text('North lead')");
            } else if (successor === "inline edit") {
                await root.enterEditMode(draft);
                expect(draft.isInEdition).toBe(true);
                MockServer.env["crm.lead"].write([record.resId], { name: "Quote E replayed" });
            } else {
                h.crm.retireLoad(model.crmLoad);
            }
            reply.resolve(stale);
            await model.mutex.getUnlockedDef();
            await animationFrame();
            expect(".o_data_row td[name='name']:text('Late settlement value')").toHaveCount(0);
            if (successor === "new search") {
                expect(search.domain).toInclude(searchDomain[0]);
                expect(model.root.config.domain).toEqual(search.domain);
                expect(".o_data_row td[name='name']").toHaveText("North lead");
            } else {
                expect(root.records[0]).toBe(record);
                expect(record.data.name).toBe("Quote E");
            }
            if (successor === "inline edit") {
                await draft.update({ name: "Unsaved inline change" });
                expect(root.editedRecord).toBe(draft);
                expect(draft.data.name).toBe("Unsaved inline change");
                expect(reads).toBe(1);
                await contains(".o_list_button_discard").click();
                await waitFor(".o_data_row td[name='name']:text('Quote E replayed')");
                expect(queryAllTexts(".o_data_row td[name='name']")).toEqual([
                    "Quote E replayed",
                    "Quote D",
                ]);
                expect(reads).toBe(2);
            }
        });
    }

    test("Replay refreshes a visible row after a paging read that started before settlement", async () => {
        const { h, model } = await openList();
        const started = Promise.withResolvers();
        const reply = Promise.withResolvers();
        const stale = {
            records: [
                { id: 5, name: "Quote E" },
                { id: 4, name: "Quote D" },
            ],
            length: 6,
        };
        after(() => reply.resolve(stale));
        let reads = 0;
        onRpc("crm.lead", PAGE_READ, () => {
            if (++reads === 1) {
                started.resolve();
                return reply.promise;
            }
        });
        const paging = model.root.load();
        await started.promise;
        MockServer.env["crm.lead"].write([5], { name: "Quote E replayed" });
        await settle(h.crm, 5);
        expect(reads).toBe(1);
        reply.resolve(stale);
        await paging;
        await waitFor(".o_data_row td[name='name']:text('Quote E replayed')");
        expect(reads).toBe(2);
    });
});

for (const route of ["explicit List", "implicit pipeline", "List with a newer Kanban save"]) {
    test(`Cold ${route} opens the exact favorite and List page`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        MockServer.env["crm.lead"]._filters = [
            {
                action_id: ACTION,
                id: 1,
                name: "Saved quotes",
                domain: "[('name', 'ilike', 'Quote')]",
                context: "{}",
                sort: '["name asc"]',
                user_ids: [],
                is_default: true,
            },
        ];
        await h.capture(() => h.open("kanban"));
        await h.capture(
            () => switchView("list"),
            ({ viewType }) => viewType === "list"
        );
        const saved = await h.capture(
            () => pagerNext(),
            ({ extent }) => extent.offset === 2
        );
        const favorite = saved.search.facets.find(({ type }) => type === "favorite");
        expect(favorite.values).toEqual(["Saved quotes"]);
        expect(saved.teamId).toBe(1);
        expect(saved.orderBy).toEqual([{ name: "name", asc: true }]);
        expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(["Quote C", "Quote D"]);
        expect(await h.store.getPipeline()).toEqual(saved);
        if (route === "List with a newer Kanban save") {
            const latest = await h.capture(
                () => switchView("kanban"),
                ({ viewType }) => viewType === "kanban"
            );
            expect(await h.store.getPipeline()).toEqual(latest);
        }

        const { context } = await h.saveBootReadiness();
        const search = h.search();
        const url = route === "implicit pipeline" ? PATH : `${PATH}?view_type=list`;
        const history = Reflect.get(globals, "history", window);
        const original = { state: history.state, url: browser.location.href };
        markOfflineBoot(context);
        setRPCCache(await h.useDiskOnlyCache(), { diskOnly: true });
        history.replaceState(original.state, "", url);
        browser.history.replaceState(null, "", url);
        h.goOffline();
        h.crm.offline.setOffline(true);
        try {
            expect(await registry.category("offline_boot_checks").get("crm")(context)).toBe(true);
            expect(router.current.view_type).toBe("list");
            const listKeys = new Set(saved.bootData.map(({ key }) => key));
            const diskReads = [];
            patchWithCleanup(h.disk, {
                async read(table, key) {
                    if (table === VERSION_TABLE) {
                        await animationFrame();
                    }
                    if (listKeys.has(key)) {
                        diskReads.push(key);
                    }
                    return super.read(table, key);
                },
            });
            const action = getService("action");
            bindCrmOfflineBootRoute(action, h.crm.offline);
            expect(await action.loadState()).toBe(true);
            expect(h.search()).not.toBe(search);
            await waitFor(".o_data_row td[name='name']:text('Quote C')");
            await waitFor(".o_crm_offline_status_text:contains(Saved)");
            expect(h.search().getSavedPipeline()).toEqual(saved);
            expect(h.search().getCurrentSearch()).toEqual(saved.search);
            expect(h.search().domain).toEqual(saved.domain);
            expect(h.search().context.default_team_id).toBe(1);
            expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(["Quote C", "Quote D"]);
            expect(diskReads).toEqual([]);
            expect(".o_crm_saved_facets .o_facet_value:text('Saved quotes')").toHaveCount(1);
            if (!getService("ui").isSmall) {
                expect(getPagerValue()).toEqual([3, 4]);
                expect(getPagerLimit()).toBe(5);
            }
        } finally {
            history.replaceState(original.state, "", original.url);
        }
    });
}

for (const selector of [ACTION, PIPELINE, "crm"]) {
    test(`Cold Kanban uses the exact disk RPC keys warmed by ${selector}`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        MockServer.env["crm.lead"]._filters = [
            {
                action_id: ACTION,
                id: 1,
                name: "Saved quotes",
                domain: "[('name', 'ilike', 'Quote')]",
                context: "{}",
                sort: '["name asc"]',
                user_ids: [],
                is_default: true,
            },
        ];
        await h.capture(() =>
            h.open("list", { additionalContext: { boot_probe: true } }, selector)
        );
        const saved = await h.capture(
            () => switchView("kanban"),
            ({ viewType }) => viewType === "kanban"
        );
        const { context, actionParams, viewParams } = await h.saveBootReadiness();
        expect(actionParams.action_id).toBe(selector);
        expect(actionParams.context.boot_probe).toBe(true);
        const action = getService("action");
        const history = Reflect.get(globals, "history", window);
        const original = { state: history.state, url: browser.location.href };
        const url = `${PATH}?view_type=kanban`;
        const search = h.search();
        markOfflineBoot(context);
        history.replaceState(original.state, "", url);
        browser.history.replaceState(null, "", url);
        const requested = [];
        onRpc(PIPELINE_ACTION_URL, () => expect.step("action network request"));
        onRpc("crm.lead", "get_views", () => expect.step("views network request"));
        await h.useDiskOnlyCache((table, key) => {
            if ([PIPELINE_ACTION_URL, "get_views"].includes(table)) {
                requested.push(key);
            }
        });
        h.goOffline();
        h.crm.offline.setOffline(true);
        try {
            expect(await registry.category("offline_boot_checks").get("crm")(context)).toBe(true);
            const bootCheckReads = requested.length;
            bindCrmOfflineBootRoute(action, h.crm.offline);
            expect(await action.loadState()).toBe(true);
            expect(h.search()).not.toBe(search);
            await waitFor(".o_kanban_record:contains(Quote A)");
            expect(h.search().getSavedPipeline()).toEqual(saved);
            expect(".o_crm_saved_facets .o_facet_value:text('Saved quotes')").toHaveCount(1);
            const expectedKeys = [
                rpcKey(PIPELINE_ACTION_URL, actionParams),
                rpcKey(PIPELINE_VIEWS_URL, viewParams),
            ];
            expect(requested.slice(0, 2)).toEqual(expectedKeys);
            expect([...new Set(requested)]).toEqual(expectedKeys);
            expect([...new Set(requested.slice(bootCheckReads))]).toEqual([expectedKeys[1]]);
            expect.verifySteps([]);
        } finally {
            history.replaceState(original.state, "", original.url);
        }
    });
}

for (const exactAvailable of [false, true]) {
    test(`Cold Kanban mounts ${
        exactAvailable ? "the current" : "the saved"
    } viewport view after a resize`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const ui = getService("ui");
        const targetIsSmall = ui.isSmall;
        let debug = "";
        patchWithCleanup(odoo, {
            get debug() {
                return debug;
            },
        });
        await resize({ width: targetIsSmall ? 1366 : 375 });
        await waitUntil(() => ui.isSmall !== targetIsSmall);
        const saved = await h.capture(() => h.open("kanban", {}, "crm"));
        const { context, inputs } = await h.saveBootReadiness();
        const { table, key: savedKey } = inputs.view;
        const { params } = JSON.parse(savedKey);
        expect(Boolean(params.kwargs.options.mobile)).toBe(!targetIsSmall);
        if (targetIsSmall) {
            params.kwargs.options.mobile = true;
        } else {
            delete params.kwargs.options.mobile;
        }
        const currentKey = rpcKey(PIPELINE_VIEWS_URL, params);
        if (exactAvailable) {
            await h.disk.write(table, currentKey, await h.disk.read(table, savedKey));
        } else {
            await h.disk.delete(table, currentKey);
        }
        await resize({ width: targetIsSmall ? 375 : 1366 });
        await waitUntil(() => ui.isSmall === targetIsSmall);

        const viewReads = [];
        patchWithCleanup(h.disk, {
            read(diskTable, key) {
                if (diskTable === table) {
                    viewReads.push(key);
                }
                return super.read(diskTable, key);
            },
        });
        const action = getService("action");
        const view = getService("view");
        const search = h.search();
        const loadState = action.loadState;
        const history = Reflect.get(globals, "history", window);
        const original = {
            state: history.state,
            url: Reflect.get(globals, "location", window).href,
        };
        const url = `${PATH}?view_type=kanban`;
        markOfflineBoot(context);
        onRpc(PIPELINE_ACTION_URL, () => expect.step("action network request"));
        onRpc("crm.lead", "get_views", () => expect.step("views network request"));
        onRpc("crm.lead", GROUPED_READ, () => expect.step("pipeline network request"));
        await h.useDiskOnlyCache();
        history.replaceState(original.state, "", url);
        browser.history.replaceState(null, "", url);
        h.goOffline();
        h.crm.offline.setOffline(true);
        try {
            const check = registry.category("offline_boot_checks").get("crm");
            debug = "assets";
            expect(await check(context)).toBe(false);
            debug = "";
            const routeChecks = [];
            expect(
                await check({ ...context, deferRouteCheck: (probe) => routeChecks.push(probe) })
            ).toBe(true);
            expect(routeChecks).toHaveLength(1);
            expect(
                await routeChecks[0]({ services: { action, view }, crmOffline: h.crm }, () => true)
            ).toBe(true);
            expect(viewReads.splice(0)).toEqual(
                exactAvailable ? [currentKey] : [currentKey, savedKey]
            );
            expect(await action.loadState()).toBe(true);
            expect(action.loadState).toBe(loadState);
            expect(h.search()).not.toBe(search);
            await waitFor(".o_kanban_record:contains(Quote E)");
            await waitFor(".o_crm_offline_status_text:contains(Saved)");
            expect(h.search().getSavedPipeline()).toEqual(saved);
            expect(viewReads).toEqual([exactAvailable ? currentKey : savedKey]);
            expect(Boolean(await h.disk.read(table, currentKey))).toBe(exactAvailable);
            expect.verifySteps([]);
        } finally {
            history.replaceState(original.state, "", original.url);
        }
    });
}

for (const viewType of ["kanban", "list"]) {
    for (const outcome of [
        "opens",
        "stays on the pipeline without view metadata",
        "reports a missing snapshot while views are loading",
        "is withheld when ownership cannot be confirmed",
    ]) {
        if (outcome === "opens") {
            test.config({ timeout: 60_000 });
        }
        test(`A saved lead from mixed-viewport ${viewType} ${outcome}`, async () => {
            const ownerUnavailable = outcome === "is withheld when ownership cannot be confirmed";
            const leadId = 5;
            const note = "Saved Quote E note";
            const lead =
                viewType === "kanban"
                    ? ".o_kanban_record:contains(Quote E)"
                    : ".o_data_row td[name='name']:text('Quote E')";
            const formName = ".o_form_view .o_field_widget[name='name']";
            const savedNote = `.o-mail-Message-body:text('${note}')`;
            patchWithCleanup(Lead._views, {
                form: `<form js_class="crm_form"><sheet><field name="name"/></sheet><chatter/></form>`,
            });
            browser.localStorage.setItem(LEGACY_TEAM, "1");
            onRpc(PIPELINE_ACTION_URL, async (request) => {
                const action = await MockServer.current.loadAction(request);
                return action.id === ACTION ? { ...action, mobile_view_mode: viewType } : action;
            });
            const h = await setupPipeline({ withDisk: true });
            MockServer.env["crm.lead"]._filters = [
                {
                    action_id: ACTION,
                    id: 1,
                    name: "Saved quotes",
                    domain: "[('name', 'ilike', 'Quote')]",
                    context: "{}",
                    sort: '["name desc"]',
                    user_ids: [],
                    is_default: true,
                },
            ];
            const ui = getService("ui");
            const targetIsSmall = ui.isSmall;
            await resize({ width: targetIsSmall ? 1366 : 375 });
            await waitUntil(() => ui.isSmall !== targetIsSmall);
            const savedPipeline = await h.capture(
                () => h.open(viewType, {}, "crm"),
                (pipeline) => pipeline.viewType === viewType
            );
            const { context, inputs, viewParams } = await h.saveBootReadiness();
            const action = getService("action");
            await action.doAction(useTestClientAction());
            const model = "crm.lead";
            expect(
                await h.store.saveLead(leadId, {
                    specification: { name: {} },
                    records: [{ id: leadId, name: "Quote E", display_name: "Quote E" }],
                })
            ).toBe(true);
            const thread = { model, id: leadId, hasReadAccess: true, hasWriteAccess: true };
            expect(
                await h.store.saveHistory(leadId, {
                    ...captureChatterMetadata({ "mail.thread": [thread] }, leadId, []),
                    window: {
                        limit: 30,
                        messages: [
                            {
                                id: 100,
                                model,
                                res_id: leadId,
                                body: ["markup", note],
                                message_type: "comment",
                                related: {},
                            },
                        ],
                    },
                })
            ).toBe(true);

            const { table, key: savedKey } = inputs.view;
            const currentParams = structuredClone(viewParams);
            if (targetIsSmall) {
                currentParams.kwargs.options.mobile = true;
            } else {
                delete currentParams.kwargs.options.mobile;
            }
            const currentKey = rpcKey(PIPELINE_VIEWS_URL, currentParams);
            expect(currentKey).not.toBe(savedKey);
            await h.disk.delete(table, currentKey);
            await resize({ width: targetIsSmall ? 375 : 1366 });
            await waitUntil(() => ui.isSmall === targetIsSmall);
            const history = Reflect.get(globals, "history", window);
            const original = {
                state: history.state,
                url: Reflect.get(globals, "location", window).href,
            };
            const url = `${PATH}?view_type=${viewType}`;
            markOfflineBoot(context);
            const cache = await h.useDiskOnlyCache();
            mockFetch((url) => {
                const path = new URL(url, location.href).pathname;
                if (
                    path === PIPELINE_VIEWS_URL ||
                    [GROUPED_READ, PAGE_READ].some((method) => path.endsWith(`/crm.lead/${method}`))
                ) {
                    expect.step(`Unexpected network read: ${path}`);
                }
                return new Response("", { status: 502 });
            });
            history.replaceState(original.state, "", url);
            browser.history.replaceState(null, "", url);
            h.goOffline();
            h.crm.state.bootOffline = true;
            h.crm.offline.setOffline(true);
            try {
                expect(await registry.category("offline_boot_checks").get("crm")(context)).toBe(
                    true
                );
                bindCrmOfflineBootRoute(action, h.crm.offline);
                expect(await action.loadState()).toBe(true);
                expect(await isOwnerActive(context.owner)).toBe(true);
                setRPCCache(cache);
                const controller = action.currentController;
                expect(controller.props.type).toBe(viewType);
                await waitFor(lead, { timeout: 3000 });
                const panel = queryOne(`.o_${viewType}_view .o_control_panel`);
                expect(await h.store.getSnapshotMembership([leadId])).toEqual([leadId]);
                await waitUntil(() => h.crm.state.leadIds.has(leadId), {
                    timeout: 3000,
                    message: "The mixed-viewport pipeline did not mark Quote E as saved",
                });
                let ownerCheckFailed = false;
                if (ownerUnavailable) {
                    let viewRead = false;
                    const journal = await getOfflineJournal();
                    patchWithCleanup(h.disk, {
                        async read(diskTable, key) {
                            const entry = await super.read(diskTable, key);
                            viewRead ||= diskTable === table && key === savedKey;
                            return entry;
                        },
                    });
                    patchWithCleanup(journal, {
                        async assertOwner(owner, options) {
                            if (viewRead && owner.epoch === context.owner.epoch) {
                                ownerCheckFailed = true;
                                throw new DOMException(
                                    "The owner record cannot be read",
                                    "InvalidStateError"
                                );
                            }
                            return super.assertOwner(owner, options);
                        },
                    });
                } else if (outcome !== "opens") {
                    await h.disk.delete(table, savedKey);
                }
                const snapshotMissing =
                    outcome === "reports a missing snapshot while views are loading";
                const releaseMembership = Promise.withResolvers();
                const releaseViews = Promise.withResolvers();
                let viewsStarted = false;
                if (snapshotMissing) {
                    const { snapshot } = await h.store.getLeadRefresh(leadId);
                    expect((await h.store.discardLeadDetails(leadId, snapshot, {})).changed).toBe(
                        true
                    );
                    expect(await h.store.getSnapshotMembership([leadId])).toEqual([]);
                    expect((await h.store.getHistory(leadId)).messages[0].id).toBe(100);
                    after(releaseMembership.resolve);
                    after(releaseViews.resolve);
                    patchWithCleanup(h.crm, {
                        async hasSavedLeadSnapshot(id, token) {
                            if (id === leadId) {
                                await releaseMembership.promise;
                            }
                            return super.hasSavedLeadSnapshot(id, token);
                        },
                        loadPipelineViews() {
                            viewsStarted = true;
                            return super
                                .loadPipelineViews(...arguments)
                                .finally(() => releaseViews.promise);
                        },
                    });
                }
                const readsBeforeOpening = h.reads.length;
                const leadReads = () =>
                    h.reads
                        .slice(readsBeforeOpening)
                        .filter(([method, args]) => method === "getLead" && args[0] === leadId);
                await contains(lead).click();
                if (snapshotMissing) {
                    await waitUntil(() => viewsStarted);
                    expect(action.currentController).toBe(controller);
                    releaseMembership.resolve();
                    await waitFor(
                        '.o_crm_offline_status_text span:text("This lead isn\'t saved on this device.")'
                    );
                    releaseViews.resolve();
                    expect(action.currentController).toBe(controller);
                    expect(".o_form_view, .o_error_dialog").toHaveCount(0);
                    expect(leadReads()).toEqual([]);
                } else if (ownerUnavailable) {
                    await waitUntil(() => ownerCheckFailed, { timeout: 3000 });
                    expect(action.currentController).toBe(controller);
                    expect(".o_form_view, .o_error_dialog").toHaveCount(0);
                } else if (outcome === "opens") {
                    await waitFor(formName, { timeout: 3000 });
                    expect(formName).toHaveText("Quote E");
                    expect(action.currentController.props.resId).toBe(leadId);
                    await waitFor(savedNote, { timeout: 3000 });
                    await waitFor(".o_crm_offline_history_age:contains(Saved)", { timeout: 3000 });
                    expect(".o_crm_offline_status_text").toHaveText(/Saved/);
                    expect(leadReads()).toEqual([["getLead", [leadId]]]);
                    const boardURL = new URL(router.stateToUrl(controller.state), location.origin)
                        .href;
                    expect(
                        await h.store.savePipeline(
                            { ...savedPipeline, teamId: 2 },
                            {
                                savedAt: savedPipeline.savedAt + 1,
                            }
                        )
                    ).toBe(true);
                    const nativeBack = targetIsSmall
                        ? "button.o_back_button[data-available-offline]"
                        : ".o_back_button a";
                    for (const [navigation, goBack] of [
                        ["The breadcrumb", () => contains(nativeBack).click()],
                        ["Browser Back", () => browser.history.back()],
                    ]) {
                        expect(location.pathname).toBe(`${new URL(boardURL).pathname}/${leadId}`);
                        expect(new URL(location.href).searchParams.has("globalState")).toBe(false);
                        await goBack();
                        await waitUntil(() => action.currentController === controller, {
                            timeout: 3000,
                            message: `${navigation} did not restore the saved board controller`,
                        });
                        await waitFor(lead, { timeout: 3000 });
                        expect(action.currentController).toBe(controller);
                        expect(location.href).toBe(boardURL);
                        expect(h.search().getSavedPipeline()).toEqual(savedPipeline);
                        expect(
                            ".o_crm_offline_helper:not(:has([data-crm-offline-action='search'])), .o_form_view, .o_error_dialog"
                        ).toHaveCount(0);
                        await waitUntil(() => h.crm.state.leadIds.has(leadId), {
                            timeout: 3000,
                            message: "The restored pipeline did not recheck Quote E membership",
                        });
                        await contains(lead).click();
                        await waitFor(formName, { timeout: 3000 });
                    }
                    const form = action.currentController;
                    const entry = await h.disk.read(table, savedKey);
                    await h.disk.write(table, savedKey, { ...entry, expires: Date.now() - 1 });
                    browser.history.back();
                    await waitFor(
                        ".o_crm_offline_status_text span:text('This needs the connection.')"
                    );
                    expect(action.currentController).toBe(form);
                    expect(formName).toHaveText("Quote E");
                    expect(".o_error_dialog").toHaveCount(0);
                } else {
                    await waitFor(
                        ".o_crm_offline_status_text span:text('This needs the connection.')"
                    );
                    expect(queryOne(`.o_${viewType}_view .o_control_panel`)).toBe(panel);
                    expect(lead).toHaveCount(1);
                    expect(".o_form_view, .o_error_dialog").toHaveCount(0);
                }
                expect(await isOwnerActive(context.owner)).toBe(!ownerUnavailable);
                expect(await h.disk.read(table, currentKey)).toBe(undefined);
                expect.verifySteps([]);
            } finally {
                history.replaceState(original.state, "", original.url);
            }
        });
    }
}

for (const outcome of [
    "opens and returns to the saved page",
    "explains missing views",
    "ignores a stale selection",
]) {
    test(`A desktop-warmed list at phone width ${outcome}`, async () => {
        const leadId = 3;
        const rows = ".o_data_row td[name='name']";
        const lead = `${rows}:text('Quote C')`;
        const form = ".o_form_view .o_field_widget[name='name']";
        const status = ".o_crm_offline_status_text";
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const ui = getService("ui");
        await resize({ width: 1366, height: 900 });
        await waitUntil(() => !ui.isSmall);
        MockServer.env["crm.lead"]._filters = [
            {
                action_id: ACTION,
                id: 1,
                name: "Saved quotes",
                domain: "[('name', 'ilike', 'Quote')]",
                context: "{}",
                sort: '["name asc"]',
                user_ids: [],
                is_default: true,
            },
        ];
        let capturedLead;
        patchWithCleanup(h.crm, {
            async capture(method, args) {
                const saved = await super.capture(...arguments);
                if (saved && method === "saveLead" && args[0] === leadId) {
                    capturedLead = true;
                }
                return saved;
            },
        });
        const openList = () => h.open("list", {}, "crm");
        await h.capture(openList);
        await h.capture(
            () => pagerNext(),
            ({ extent }) => extent.offset === 2
        );
        await contains(lead).click();
        expect(await waitFor(`${form} input`)).toHaveValue("Quote C");
        await waitUntil(() => capturedLead, { message: "The online form did not save Quote C" });
        await h.capture(openList);
        const saved = await h.capture(
            () => pagerNext(),
            ({ extent }) => extent.offset === 2
        );
        const {
            inputs: {
                view: { table, key: desktopKey },
            },
        } = await h.saveBootReadiness();
        const { params } = JSON.parse(desktopKey);
        expect(params.kwargs.options.mobile).toBe(undefined);
        params.kwargs.options.mobile = true;
        const phoneKey = rpcKey(PIPELINE_VIEWS_URL, params);
        expect(await h.disk.read(table, phoneKey)).toBe(undefined);
        if (outcome === "explains missing views") {
            await h.disk.delete(table, desktopKey);
        }
        h.resetRpcCache(await getReadKey());
        mockFetch((url) => {
            if (new URL(url, location.href).pathname === PIPELINE_VIEWS_URL) {
                expect.step("get_views network request");
            }
            return new Response("", { status: 502 });
        });
        h.goOffline();
        h.crm.offline.setOffline(true);
        await resize({ width: 375, height: 667 });
        await waitUntil(
            () =>
                ui.isSmall &&
                h.crm.isLeadSaved(leadId) &&
                h.crm.state.visibleLeadRead?.pending === null
        );
        await waitFor(lead);

        const action = getService("action");
        const list = action.currentController;
        const listURL = location.href;
        expect(list.props.type).toBe("list");
        expect(h.crm.state.bootOffline).toBe(false);
        let opening;
        patchWithCleanup(crmListView.Controller.prototype, {
            openRecord(...args) {
                opening = super.openRecord(...args);
                return opening;
            },
        });
        if (outcome === "ignores a stale selection") {
            const reading = Promise.withResolvers();
            const release = Promise.withResolvers();
            after(release.resolve);
            patchWithCleanup(h.disk, {
                async read(diskTable, key) {
                    if (diskTable === table && key === desktopKey) {
                        reading.resolve();
                        await release.promise;
                    }
                    return super.read(diskTable, key);
                },
            });
            await contains(lead).click();
            await reading.promise;
            const staleOpening = opening;
            const unsavedCell = queryOne(`${rows}:text('Quote D')`);
            unsavedCell.classList.remove("cursor-pointer");
            unsavedCell.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
            expect(String(h.crm.state.navigationReason)).toBe("Not saved on this device.");
            release.resolve();
            await staleOpening;
            await waitFor(`${status} span:text('Not saved on this device.')`);
            expect(action.currentController).toBe(list);
        } else if (outcome === "explains missing views") {
            await contains(lead).click();
            await opening;
            await waitFor(`${status} span:text('This needs the connection.')`);
            expect(action.currentController).toBe(list);
        } else {
            for (const goBack of [
                () => contains("button.o_back_button[data-available-offline]").click(),
                () => browser.history.back(),
            ]) {
                await contains(lead).click();
                await opening;
                expect(await waitFor(form, { timeout: 3000 })).toHaveText("Quote C");
                expect(action.currentController.props.resId).toBe(leadId);
                await goBack();
                await waitFor(lead, { timeout: 3000 });
                expect(action.currentController).toBe(list);
                expect(location.href).toBe(listURL);
                expect(h.search().getCurrentSearch()).toEqual(saved.search);
                const { offset, orderBy } = list.getLocalState().modelState.config;
                expect(offset).toBe(2);
                expect(orderBy).toEqual([{ name: "name", asc: true }]);
                expect(queryAllTexts(rows)).toEqual(["Quote C", "Quote D"]);
                expect(".o_crm_saved_facets .o_facet_value:text('Saved quotes')").toHaveCount(1);
                await waitUntil(() => h.crm.isLeadSaved(leadId));
            }
        }
        expect(`${form}, .o_error_dialog`).toHaveCount(0);
        expect(await h.disk.read(table, phoneKey)).toBe(undefined);
        expect.verifySteps([]);
    });
}

test("Cold boot restores a committed column expansion before shell proof republication", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    patchWithCleanup(Lead._views, {
        kanban: Lead._views.kanban.replace('limit="2"', 'limit="80"'),
    });
    await resize({ width: 375, height: 667 });
    const h = await setupPipeline({ withDisk: true });
    MockServer.env["crm.lead"].create(
        Array.from({ length: 114 }, (_, index) => ({
            name: `Stage card ${index + 1}`,
            stage_id: 1,
            team_id: 1,
        }))
    );
    const { crm } = h;
    const { owner, companySelection: companies } = crm;
    const registryHash = session.registry_hash;
    const action = getService("action");
    patchWithCleanup(crm, { isPhoneOrApp: () => getService("ui").isSmall });
    onRpc("/web/session/get_session_info", () => ({
        db: owner.db,
        uid: owner.uid,
        is_internal_user: true,
        registry_hash: registryHash,
        user_companies: {
            current_company: companies[0],
            allowed_companies: Object.fromEntries(companies.map((id) => [id, { id }])),
        },
    }));
    mockGuardReadiness({ owner, registryHash }, "a7".repeat(32));
    for (const model of ["crm.stage", "crm.lost.reason", "res.users"]) {
        onRpc(model, "search_read", () => []);
    }
    router.replaceState(router.urlToState(new URL(PATH, browser.location.origin)), {
        replace: true,
        sync: true,
    });
    after(crm.deferInitialPipelineRoute());
    const first = await h.capture(async () => {
        const loaded = action.loadState();
        await crm.offline.revalidateKeyed(CRM_OFFLINE_HANDLER, { onlineBoot: true });
        expect(await loaded).toBe(true);
    });
    const { context, inputs } = await h.saveBootReadiness();
    expect(first.extent.columns[0]).toMatchObject({ loadedCount: 80, count: 120 });
    const expanded = await h.capture(
        () => h.loadMoreInFirstColumn(),
        ({ extent }) => extent.columns[0].loadedCount === 120
    );
    await waitUntil(() => getKanbanRecordTexts().length === 120);
    const cards = getKanbanRecordTexts();
    expect(cards).toHaveLength(120);
    expect((await h.store.getPipeline()).bootData).toEqual(expanded.bootData);
    expect((await h.store.getReadiness(context)).inputs).toEqual(inputs);
    const page = expanded.bootData.find(
        ({ key }) => !inputs.data.some((entry) => entry.key === key)
    );
    expect(page.table).toBe(PAGE_READ);
    expect(JSON.parse(page.key).params.kwargs.limit).toBe(160);
    await h.waitForSavedDiskData(expanded.bootData);
    expect(
        await readRPCDiskEntries(expanded.bootData, context.registryHash, await getReadKey())
    ).toHaveLength(expanded.bootData.length);

    const history = Reflect.get(globals, "history", window);
    const original = { state: history.state, url: Reflect.get(globals, "location", window).href };
    const warmedModel = h.kanban();
    const probe = registry.category("offline_boot_checks").get("crm");
    await action.doAction(useTestClientAction());
    setRPCCache(await h.useDiskOnlyCache(), { diskOnly: true });
    markOfflineBoot(context);
    history.replaceState(original.state, "", PATH);
    browser.history.replaceState(null, "", PATH);
    h.crm.state.bootOffline = true;
    h.goOffline();
    h.crm.offline.setOffline(true);
    onRpc("crm.lead", GROUPED_READ, () => expect.step("network grouped read"));
    onRpc("crm.lead", PAGE_READ, () => expect.step("network column read"));
    try {
        const entry = await h.disk.read(page.table, page.key);
        await h.disk.delete(page.table, page.key);
        expect(await probe(context)).toBe(false);
        const savedAt = entry.timestamp + 100;
        await h.disk.write(page.table, page.key, { ...entry, savedAt });
        expect(await probe(context)).toBe(true);
        const bootKeys = new Set([inputs.view.key, ...expanded.bootData.map(({ key }) => key)]);
        const payloadReads = [];
        patchWithCleanup(h.disk, {
            async read(table, key) {
                if (table === VERSION_TABLE) {
                    await animationFrame();
                }
                if (bootKeys.has(key)) {
                    payloadReads.push(key);
                }
                return super.read(table, key);
            },
        });
        bindCrmOfflineBootRoute(action, h.crm.offline);
        expect(await action.loadState()).toBe(true);
        expect(h.kanban()).not.toBe(warmedModel);
        await waitFor(".o_crm_offline_status_text:contains(Saved)");
        await waitUntil(() => getKanbanRecordTexts().length === cards.length);
        expect(getKanbanRecordTexts()).toEqual(cards);
        expect(h.search().getSavedPipeline()).toEqual(expanded);
        expect(payloadReads).toEqual([inputs.view.key]);

        const { url, params } = JSON.parse(page.key);
        const sources = [];
        await rpc(url, params, {
            cache: { type: "disk", onSource: (source) => sources.push(source) },
        });
        expect(payloadReads).toEqual([inputs.view.key, page.key]);
        expect(sources).toEqual([{ source: "disk", savedAt }]);
        expect.verifySteps([]);
    } finally {
        history.replaceState(original.state, "", original.url);
    }
});

for (const outcome of ["finish", "pending edit", "cancel opening", "end owner", "switch company"]) {
    test(`Cold Kanban mounts the saved cards in stages: ${outcome}`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        patchWithCleanup(Lead._views, {
            kanban: Lead._views.kanban
                .replace('limit="2"', 'limit="40"')
                .replace('<field name="name"/>', '<field name="name" invisible="not name"/>'),
        });
        await resize({ width: 375, height: 667 });
        const h = await setupPipeline({ withDisk: true });
        MockServer.env["crm.lead"].create(
            Array.from({ length: 20 }, (_, index) => ({
                name: `Saved opportunity ${index}`,
                stage_id: 1,
                team_id: 1,
            }))
        );
        const { crm } = h;
        const action = getService("action");
        const saved = await h.capture(() => h.open("kanban", {}, "crm"));
        const { context } = await h.saveBootReadiness();
        const expected = getKanbanRecordTexts();
        expect(expected).toHaveLength(26);
        const first = Promise.withResolvers();
        patchWithCleanup(CrmKanbanRenderer.prototype, {
            setup() {
                super.setup(...arguments);
                onMounted(() => {
                    if (crm.state.bootOffline) {
                        const { records } = this.props.list;
                        first.resolve({
                            cards: getKanbanRecordTexts(),
                            busy: this.rootRef().getAttribute("aria-busy"),
                            loaded: records.length,
                            last: records.at(-1),
                            lastReady: records.at(-1)._isEvalContextReady,
                            controller: this.env.crmKanbanController,
                        });
                    }
                });
            },
        });
        await action.doAction(useTestClientAction());
        setRPCCache(await h.useDiskOnlyCache(), { diskOnly: true });
        const history = Reflect.get(globals, "history", window);
        const original = {
            state: history.state,
            url: Reflect.get(globals, "location", window).href,
        };
        const { allowed_company_ids: companies } = user.context;
        markOfflineBoot(context);
        history.replaceState(original.state, "", PATH);
        browser.history.replaceState(null, "", PATH);
        crm.state.bootOffline = true;
        h.goOffline();
        crm.offline.setOffline(true);
        onRpc("crm.lead", GROUPED_READ, () => expect.step("network grouped read"));
        try {
            expect(await registry.category("offline_boot_checks").get("crm")(context)).toBe(true);
            bindCrmOfflineBootRoute(action, crm.offline);
            expect(await action.loadState()).toBe(true);
            const { controller, last, ...initial } = await first.promise;
            expect(initial).toEqual({
                cards: expected.slice(0, 1),
                busy: "true",
                loaded: expected.length,
                lastReady: false,
            });
            if (outcome === "cancel opening") {
                const started = Promise.withResolvers();
                const check = Promise.withResolvers();
                after(check.resolve);
                const record = controller.crmCurrentRoot.records[0];
                patchWithCleanup(crm, {
                    isLeadMembershipUnresolved: (id) => id === record.resId,
                    hasSavedLeadSnapshot(id) {
                        expect(id).toBe(record.resId);
                        started.resolve();
                        return check.promise;
                    },
                });
                crm.state.leadIds.clear();
                const opening = controller.openRecord(record);
                await started.promise;
                const visible = getKanbanRecordTexts();
                expect(visible.length).toBeLessThan(expected.length);
                await animationFrame();
                await animationFrame();
                expect(getKanbanRecordTexts()).toEqual(visible);
                check.resolve();
                await opening;
                await waitUntil(() => getKanbanRecordTexts().length === expected.length);
                expect(getKanbanRecordTexts()).toEqual(expected);
                expect(".o_form_view").toHaveCount(0);
            } else if (outcome === "finish" || outcome === "pending edit") {
                const card = `.o_kanban_record[data-id="${last.id}"]`;
                if (outcome === "pending edit") {
                    expect(card).toHaveCount(0);
                    const value = crmOfflineOperations.prepare({
                        kind: "call_kw",
                        params: {
                            model: "crm.lead",
                            method: "web_save",
                            args: [[last.resId], { name: "Unsent late card" }],
                            kwargs: { context: user.context },
                        },
                    });
                    const entry = {
                        key: browser.crypto.randomUUID(),
                        epoch: crm.owner.epoch,
                        seq: 1,
                        state: "pending",
                        value,
                    };
                    let pending = true;
                    patchWithCleanup(crm, {
                        getOverlays: async (_token, { ids }) =>
                            pending && ids.includes(last.resId) ? [entry] : [],
                    });
                    await h.kanban().refreshCrmOverlays();
                    expect(last.data.name).toBe("Unsent late card");
                    expect(last._isEvalContextReady).toBe(true);
                    expect(last.evalContextWithVirtualIds.name).toBe("Unsent late card");
                    await waitFor(`${card} .o_crm_offline_card_status:text('Waiting to send')`);
                    expect(card).toHaveText(/Unsent late card/);
                    pending = false;
                    await h.kanban().refreshCrmOverlays();
                    await waitForNone(`${card} .o_crm_offline_card_status`);
                    expect(last.evalContextWithVirtualIds.name).toBe(last.data.name);
                }
                await waitUntil(() => getKanbanRecordTexts().length === expected.length);
                expect(getKanbanRecordTexts()).toEqual(expected);
                expect(last._isEvalContextReady).toBe(true);
                expect(".o_kanban_renderer").not.toHaveAttribute("aria-busy");
                expect(h.search().getSavedPipeline()).toEqual(saved);
                expect(".o_crm_offline_status_text").toHaveText(/Saved/);
            } else {
                expect(getKanbanRecordTexts().length).toBeLessThan(expected.length);
                if (outcome === "end owner") {
                    crm.onOwnerEnded(crm.owner, "signed_out");
                } else {
                    user.updateContext({ allowed_company_ids: [999, ...companies] });
                    userBus.trigger("ACTIVE_COMPANIES_CHANGED");
                }
                await waitForNone(".o_kanban_record");
                await animationFrame();
                expect(".o_kanban_record").toHaveCount(0);
            }
            expect.verifySteps([]);
        } finally {
            user.updateContext({ allowed_company_ids: companies });
            history.replaceState(original.state, "", original.url);
        }
    });
}

for (const change of ["model fields", "search filters", "company selection"]) {
    test.tags("desktop");
    test(`Cold Pipeline mounts after a same-key view replacement: ${change}`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const lead = MockServer.env["crm.lead"];
        const { search, ...views } = lead._views;
        patchWithCleanup(lead, { _views: { ...views, "search,43": search } });
        lead._filters = [
            {
                action_id: ACTION,
                id: 1,
                name: "Saved quotes",
                domain: "[('name', 'ilike', 'Quote')]",
                context: "{}",
                sort: "[]",
                user_ids: [],
                is_default: false,
            },
        ];
        const saved = await h.capture(() => h.open("list", {}, "crm"));
        const { context, inputs } = await h.saveBootReadiness();
        const { table, key } = inputs.view;
        const action = getService("action");
        const history = Reflect.get(globals, "history", window);
        const original = {
            state: history.state,
            url: Reflect.get(globals, "location", window).href,
        };
        const warmSearch = h.search();
        await action.doAction(useTestClientAction());
        const cache = await h.useDiskOnlyCache();
        setRPCCache(cache, { diskOnly: true });
        const entry = await h.disk.read(table, key);
        const reply = await cache.crypto.decrypt(entry.data);
        expect(reply.views.list.id).toBe(LIST_VIEW_ID);
        expect(reply.views.search.id).toBe(43);
        const replacement = structuredClone(reply);
        const field = replacement.models["crm.lead"].fields.name;
        const filters = replacement.views.search.filters;
        if (change === "search filters") {
            filters[0].name = "Refreshed quotes";
        } else {
            field.string = "Refreshed opportunity name";
        }
        const data = await cache.crypto.encrypt(replacement);
        const viewReads = [];
        patchWithCleanup(h.disk, {
            read(diskTable, diskKey) {
                if (diskTable === table) {
                    viewReads.push(diskKey);
                }
                return super.read(diskTable, diskKey);
            },
        });
        markOfflineBoot(context);
        history.replaceState(original.state, "", PATH);
        browser.history.replaceState(null, "", PATH);
        h.crm.state.bootOffline = true;
        h.goOffline();
        h.crm.offline.setOffline(true);
        onRpc("crm.lead", "get_views", () => expect.step("views network request"));
        const header = ".o_list_view th[data-name='name']";
        try {
            const check = registry.category("offline_boot_checks").get("crm");
            expect(await check(context)).toBe(true);
            expect(viewReads.splice(0)).toEqual([key]);
            const stamp = await h.disk.read(VERSION_TABLE, RPC_ACCESS_STAMP);
            await h.disk.write(table, key, { ...entry, data });
            expect(await h.disk.read(VERSION_TABLE, RPC_ACCESS_STAMP)).toBe(stamp);
            bindCrmOfflineBootRoute(action, h.crm.offline);
            if (change === "company selection") {
                patchWithCleanup(user, {
                    get context() {
                        const context = super.context;
                        return {
                            ...context,
                            allowed_company_ids: [...context.allowed_company_ids, 999],
                        };
                    },
                });
                await expect(action.loadState()).rejects.toThrow(ConnectionLostError);
                expect(viewReads).toEqual([]);
                expect(header).toHaveCount(0);
            } else {
                expect(await action.loadState()).toBe(true);
                expect(viewReads).toEqual([key]);
                expect(await waitFor(header)).toHaveText(field.string);
                expect(h.search()).not.toBe(warmSearch);
                expect(h.search().searchViewFields.name.string).toBe(field.string);
                expect(h.search().irFilters).toEqual(filters);
                expect(h.search().getSavedPipeline()).toEqual(saved);
            }
            expect.verifySteps([]);
        } finally {
            history.replaceState(original.state, "", original.url);
        }
    });
}

for (const scenario of [
    "current",
    "different key",
    "different route",
    "invalidated cache",
    "expired row",
    "changed stamp",
]) {
    test(`Cold pipeline proof disk read: ${scenario}`, async () => {
        const h = await setupPipeline({ withDisk: true });
        const pipeline = await h.capture(() => h.open("kanban"));
        const [reference] = pipeline.bootData;
        await h.waitForSavedDiskData([reference]);
        const cache = await h.useDiskOnlyCache();
        setRPCCache(cache, { diskOnly: true });
        const { registry_hash: registryHash } = session;
        const handoff = prepareRPCDiskHandoff(registryHash);
        const [row] = await readRPCBootRows([reference], registryHash, await getReadKey());
        const { url, params } = JSON.parse(row.key);
        const reads = [];
        patchWithCleanup(h.disk, {
            read(table, key) {
                if (table === row.table) {
                    reads.push(key);
                }
                return super.read(table, key);
            },
        });
        if (scenario === "invalidated cache") {
            cache.invalidateRAM();
        } else if (scenario === "expired row") {
            mockDate(new Date(row.expires + 1).toISOString(), "Etc/UTC");
        } else if (scenario === "changed stamp") {
            await h.disk.write(VERSION_TABLE, RPC_ACCESS_STAMP, browser.crypto.randomUUID());
        } else if (scenario === "different key") {
            params.kwargs.context.lang = "fr_FR";
        }
        const sources = [];
        const result = await handoff(
            [row],
            () => scenario !== "different route",
            () => readCachedRPC(url, params, (source) => sources.push(source))
        );
        const hasCopy = ["current", "different route", "invalidated cache"].includes(scenario);
        expect(result).toEqual(hasCopy ? row.data : undefined);
        expect(sources).toEqual(
            hasCopy ? [{ source: "disk", savedAt: row.savedAt ?? row.timestamp }] : []
        );
        expect(reads).toEqual(
            ["current", "changed stamp"].includes(scenario) ? [] : [rpcKey(url, params)]
        );
    });
}

for (const requestedSavedLead of [true, false]) {
    test(`A phone-warmed lead displays after offline tablet boot ${
        requestedSavedLead ? "on its route" : "after an unsaved route redirects"
    }`, async () => {
        const leadId = 5;
        const card = ".o_kanban_record:contains(Quote E)";
        const formName = ".o_form_view .o_field_widget[name='name']";
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        await resize({ width: 375, height: 667 });
        const h = await setupPipeline({ withDisk: true });
        expect(getService("ui").isSmall).toBe(true);
        await h.capture(() => h.open("kanban", {}, "crm"));
        const { context, inputs, viewParams } = await h.saveBootReadiness();
        expect(
            await h.store.saveLead(leadId, {
                specification: { name: {} },
                records: [{ id: leadId, name: "Quote E" }],
            })
        ).toBe(true);
        expect(viewParams.kwargs.options.mobile).toBe(true);
        delete viewParams.kwargs.options.mobile;
        const currentKey = rpcKey(PIPELINE_VIEWS_URL, viewParams);
        await h.disk.delete(inputs.view.table, currentKey);
        const action = getService("action");
        const view = getService("view");
        await action.doAction(useTestClientAction());
        const cache = await h.useDiskOnlyCache();
        const history = Reflect.get(globals, "history", window);
        const original = {
            state: history.state,
            url: Reflect.get(globals, "location", window).href,
        };
        const url = `${PATH}/${requestedSavedLead ? leadId : 999}`;
        history.replaceState(original.state, "", url);
        browser.history.replaceState(null, "", url);
        markOfflineBoot(context);
        h.crm.state.bootOffline = true;
        patchWithCleanup(h.crm, { presentedView: undefined });
        h.goOffline();
        h.crm.offline.setOffline(true);
        mockFetch((url) => {
            const path = new URL(url, location.href).pathname;
            if ([PIPELINE_ACTION_URL, PIPELINE_VIEWS_URL].includes(path)) {
                expect.step(`Unexpected network read: ${path}`);
            }
            return new Response("", { status: 502 });
        });
        try {
            await resize({ width: 768, height: 1024 });
            await waitUntil(() => !getService("ui").isSmall);
            const checks = [];
            const probe = registry.category("offline_boot_checks").get("crm");
            expect(
                await probe({ ...context, deferRouteCheck: (check) => checks.push(check) })
            ).toBe(true);
            expect(
                await checks[0]({ services: { action, view }, crmOffline: h.crm }, () => true)
            ).toBe(true);
            expect(await action.loadState()).toBe(true);
            setRPCCache(cache);
            if (!requestedSavedLead) {
                await waitFor(card);
                expect(String(h.crm.state.reason)).toBe("That page isn't saved on this device.");
                await waitUntil(() => h.crm.state.leadIds.has(leadId));
                await contains(card).click();
            }
            await waitFor(formName);
            expect(formName).toHaveText("Quote E");
            expect(location.pathname).toBe(`${PATH}/${leadId}`);
            expect(getCrmOfflineBootNotice(context.owner)).toBe("");
            expect(".o_crm_offline_status_text").not.toHaveText(/That page isn't saved/);
            const form = action.currentController;
            await resize({ width: 1280, height: 900 });
            await animationFrame();
            expect(action.currentController).toBe(form);
            expect(formName).toHaveText("Quote E");
            expect(await h.disk.read(inputs.view.table, currentKey)).toBe(undefined);
            expect.verifySteps([]);
        } finally {
            history.replaceState(original.state, "", original.url);
        }
    });
}

for (const recoveryKind of ["offline mount", "legacy action", "legacy breadcrumb"]) {
    test(`Same-tab owner handoff rejects CRM recovery in the same language (${recoveryKind})`, async () => {
        const title = "Prior owner's pipeline";
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        onRpc(PIPELINE_ACTION_URL, async (request) => ({
            ...(await MockServer.current.loadAction(request)),
            name: title,
        }));
        const h = await setupPipeline({ withDisk: true });
        await h.capture(() => h.open("kanban", {}, "crm"));
        const { context } = await h.saveBootReadiness();
        const history = Reflect.get(globals, "history", window);
        const original = {
            state: history.state,
            url: Reflect.get(globals, "location", window).href,
        };
        after(() => history.replaceState(original.state, "", original.url));
        history.replaceState(original.state, "", PATH);
        browser.history.replaceState(null, "", PATH);
        await h.useDiskOnlyCache();
        markOfflineBoot(context);
        h.crm.state.bootOffline = true;
        h.goOffline();
        h.crm.offline.setOffline(true);
        expect(await registry.category("offline_boot_checks").get("crm")(context)).toBe(true);
        const action = getService("action");
        bindCrmOfflineBootRoute(action, h.crm.offline);
        expect(await action.loadState()).toBe(true);
        const storage = browser.sessionStorage;
        const lang = user.lang;
        expect(JSON.parse(storage.getItem("current_action")).name).toBe(title);
        expect(JSON.parse(storage.getItem("current_state")).actionStack[0].displayName).toBe(title);
        expect(storage.getItem("current_lang")).toBe(lang);
        expect(storage.getItem("crm.offline.action_recovery_owner")).toBe(
            `offline:${JSON.stringify([session.db, user.userId])}`
        );
        document.documentElement.removeAttribute("data-odoo-offline-epoch");
        if (recoveryKind !== "offline mount") {
            storage.removeItem("crm.offline.action_recovery_owner");
        }
        if (recoveryKind === "legacy breadcrumb") {
            storage.removeItem("current_action");
        }
        const successor = user.userId + 1;
        patchWithCleanup(user, {
            get userId() {
                return successor;
            },
        });
        const recovery = fenceCrmActionRecovery();
        after(recovery.stop);
        expect(user.lang).toBe(lang);
        for (const key of ["current_action", "current_state", "current_lang"]) {
            expect(storage.getItem(key)).toBe(null);
        }
    });
}

for (const scenario of [
    "online startup",
    "offline startup",
    "unscoped",
    "mixed stack",
    "different database",
    "stale CRM",
]) {
    test(`Tab recovery cleans only stale shortcuts after CRM reconnects (${scenario})`, async () => {
        const h = await setupPipeline();
        const { offline, owner } = h.crm;
        const { db, uid } = owner;
        const registryHash = session.registry_hash;
        const companyIds = user.context.allowed_company_ids;
        onRpc("/web/session/get_session_info", () => ({
            db,
            uid,
            is_internal_user: true,
            registry_hash: registryHash,
            user_companies: {
                current_company: user.activeCompany.id,
                allowed_companies: Object.fromEntries(companyIds.map((id) => [id, { id }])),
            },
        }));
        mockGuardReadiness({ owner, registryHash }, "f6".repeat(32));
        await h.open("kanban", {}, "crm");
        const storage = browser.sessionStorage;
        const marker = "crm.offline.action_recovery_owner";
        const identity = JSON.stringify([session.db, user.userId]);
        expect(storage.getItem(marker)).toBe(identity);
        const ping = "/web/webclient/version_info";
        onRpc(ping, () => new Response("", { status: 502 }));
        await offline.checkConnection();
        await animationFrame();
        expect(storage.getItem(marker)).toBe(`offline:${identity}`);

        const { bus } = h.crm.env;
        const revalidated = Promise.withResolvers();
        const onRevalidated = ({ detail }) => {
            if (
                detail?.onlineBoot === false &&
                !h.crm.isDegraded() &&
                !h.crm.state.savedScopeBlocked
            ) {
                revalidated.resolve();
            }
        };
        bus.addEventListener("CRM_OFFLINE:REVALIDATED", onRevalidated);
        after(() => bus.removeEventListener("CRM_OFFLINE:REVALIDATED", onRevalidated));
        onRpc(ping, () => ({}));
        await offline.checkConnection();
        await revalidated.promise;
        const mixed = scenario === "mixed stack";
        const staleCrm = scenario === "stale CRM";
        if (!staleCrm) {
            await getService("action").doAction(
                {
                    type: "ir.actions.act_window",
                    res_model: "res.partner",
                    name: "Contacts",
                    path: "contacts",
                    views: [[false, "list"]],
                },
                { clearBreadcrumbs: !mixed }
            );
        }
        const action = storage.getItem("current_action");
        const state = storage.getItem("current_state");
        const lang = storage.getItem("current_lang");
        expect(JSON.parse(action).res_model).toBe(staleCrm ? "crm.lead" : "res.partner");
        expect(JSON.parse(state).actionStack.map(({ action }) => action)).toEqual(
            staleCrm ? ["crm"] : mixed ? ["crm", "contacts"] : ["contacts"]
        );
        expect(lang).toBe(user.lang);
        expect(storage.getItem(marker)).toBe(`offline:${identity}`);

        const foreign = scenario === "different database";
        const offlineBoot = scenario === "offline startup";
        if (foreign) {
            patchWithCleanup(session, { db: `${session.db}_other` });
        } else if (offlineBoot) {
            markOfflineBoot({ owner: h.crm.owner, generation: browser.crypto.randomUUID() });
        } else if (scenario === "unscoped") {
            storage.removeItem(marker);
        }
        after(fenceCrmActionRecovery().stop);
        const keep = !foreign && !staleCrm;
        expect(storage.getItem("current_action")).toBe(keep ? action : null);
        expect(storage.getItem("current_state")).toBe(keep && !mixed ? state : null);
        expect(storage.getItem("current_lang")).toBe(keep ? lang : null);
    });
}

test("Cold bootstrap rejects missing, expired, mismatched and foreign RPC keys", async () => {
    const h = await setupPipeline({ withDisk: true });
    const companies = [1, 2];
    patchWithCleanup(user, {
        get context() {
            return { ...super.context, allowed_company_ids: companies };
        },
    });
    h.crm.onCompaniesChanged();
    h.store = await h.crm.getStore();
    await h.capture(() => h.open("kanban"));
    const { context, actionParams, viewParams, inputs } = await h.saveBootReadiness();
    context.getCompanyIds = () => companies;
    const { owner } = context;
    const history = Reflect.get(globals, "history", window);
    const original = { state: history.state, url: browser.location.href };
    const actionKey = rpcKey(PIPELINE_ACTION_URL, actionParams);
    const viewKey = rpcKey(PIPELINE_VIEWS_URL, viewParams);
    const probe = registry.category("offline_boot_checks").get("crm");
    markOfflineBoot(context);
    await h.useDiskOnlyCache();
    history.replaceState(original.state, "", PATH);
    browser.history.replaceState(null, "", PATH);
    try {
        expect(await probe({ ...context, owner: { ...owner, epoch: "ended" } })).toBe(false);
        expect(await probe({ ...context, owner: { ...owner, uid: owner.uid + 1 } })).toBe(false);
        expect(await probe({ ...context, getCompanyIds: () => [2, 1] })).toBe(false);
        expect(await probe({ ...context, registryHash: "stale-registry" })).toBe(false);
        expect(await probe({ ...context, generation: browser.crypto.randomUUID() })).toBe(false);
        const wrongView = {
            ...viewParams,
            kwargs: {
                ...viewParams.kwargs,
                options: { ...viewParams.kwargs.options, toolbar: false },
            },
        };
        expect(
            await h.store.saveReadiness({
                ...context,
                epoch: owner.epoch,
                actionParams,
                viewParams: wrongView,
                inputs,
            })
        ).toBe(true);
        expect(await probe(context)).toBe(false);
        expect(
            await h.store.saveReadiness({
                ...context,
                epoch: owner.epoch,
                actionParams,
                viewParams,
                inputs,
            })
        ).toBe(true);
        const action = await h.disk.read(PIPELINE_ACTION_URL, actionKey);
        await h.disk.delete(PIPELINE_ACTION_URL, actionKey);
        expect(await probe(context)).toBe(false);
        await h.disk.write(PIPELINE_ACTION_URL, actionKey, action);
        const view = await h.disk.read("get_views", viewKey);
        await h.disk.write("get_views", viewKey, { ...view, expires: Date.now() - 1 });
        expect(await probe(context)).toBe(false);
        await h.disk.delete("get_views", viewKey);
        expect(await probe(context)).toBe(false);
        await h.disk.write("get_views", viewKey, view);
        expect(await probe(context)).toBe(true);
    } finally {
        history.replaceState(original.state, "", original.url);
    }
});

test("An offline desktop reconnect keeps boot request keys when a saved lead loses access", async () => {
    const h = await setupPipeline({ withDisk: true });
    const pipeline = await h.capture(() => h.open("kanban"));
    const { context, inputs } = await h.saveBootReadiness();
    const { owner, generation, registryHash, scope } = context;
    const [hiddenLead] = pipeline.leadIds;
    const history = Reflect.get(globals, "history", window);
    const original = { state: history.state, url: browser.location.href };
    after(() => history.replaceState(original.state, "", original.url));
    history.replaceState(original.state, "", PATH);
    browser.history.replaceState(null, "", PATH);
    markOfflineBoot({ owner, generation });
    h.crm.bootActionRead = null;
    h.crm.bootViewRead = null;
    h.crm.pipelineActionRequest = null;
    h.crm.pipelineViewRequest = null;
    const signature = "d4".repeat(32);
    await h.store.saveAccessSignature(signature);
    mockGuardReadiness({ owner, registryHash }, signature);
    onRpc("crm.lead", "search", ({ args }) => args[0][0][2].filter((id) => id !== hiddenLead));

    h.crm.beginRevalidation();
    expect((await h.crm.revalidate(pipelineRevalidationScope(h.crm)))?.registryHash).toBe(
        registryHash
    );
    expect(await h.store.getReadiness(context)).toBe(undefined);
    const journal = await getOfflineJournal();
    expect(await journal.getBootReadiness(scope, owner.epoch)).toBe(undefined);
    expect(await h.disk.read(inputs.view.table, inputs.view.key)).toBe(undefined);
    expect(h.crm.pipelineBootAction?.views).toInclude(inputs.view);
});

for (const mismatch of [
    null,
    "action",
    "context",
    "registry",
    "worker scope",
    "superseded publication",
]) {
    const superseded = mismatch === "superseded publication";
    const rejectsProof = mismatch && !superseded;
    const title = superseded
        ? "Discard a staged CRM row when its boot generation cannot publish"
        : rejectsProof
        ? `Invalidating revalidation does not refill mismatched ${mismatch}`
        : "Invalidating revalidation refills the exact action and view disk entries";
    test(title, async () => {
        const h = await setupPipeline({ withDisk: true });
        await h.capture(() => h.open("kanban"));
        const { context, actionParams, viewParams } = await h.saveBootReadiness();
        const { owner, registryHash } = context;
        const companies = context.getCompanyIds();
        const actionKey = rpcKey(PIPELINE_ACTION_URL, actionParams);
        const viewKey = rpcKey(PIPELINE_VIEWS_URL, viewParams);
        const action = getService("action");
        const initial = action.currentController;
        const state = { action: "crm", view_type: "kanban" };
        h.crm.pipelineActionRequest = null;
        h.crm.pipelineViewRequest = null;
        h.resetRpcCache();
        const requests = [];
        onRpc(PIPELINE_ACTION_URL, async (request) => {
            requests.push(rpcKey(PIPELINE_ACTION_URL, (await request.json()).params));
        });
        onRpc("crm.lead", "get_views", ({ model, method, args, kwargs }) => {
            requests.push(rpcKey(PIPELINE_VIEWS_URL, { model, method, args, kwargs }));
        });
        await h.capture(() => action.loadState({ ...state, actionStack: [state] }));
        expect(action.currentController).not.toBe(initial);
        expect(h.crm.pipelineActionRequest).toBe(null);
        expect(requests.splice(0)).toEqual([viewKey]);
        if (rejectsProof) {
            h.crm.bootActionRead = null;
            h.crm.bootViewRead = null;
            h.crm.pipelineViewRequest = null;
        }
        const { options } = viewParams.kwargs;
        const savedViewParams = {
            ...viewParams,
            kwargs: {
                ...viewParams.kwargs,
                options: { ...options, toolbar: !options.toolbar },
            },
        };
        const saved = { ...context, epoch: owner.epoch, actionParams, viewParams: savedViewParams };
        if (mismatch === "action") {
            saved.actionParams = { ...actionParams, action_id: ACTION + 1 };
        } else if (mismatch === "context") {
            saved.actionParams = {
                ...actionParams,
                context: { ...actionParams.context, boot_probe: true },
            };
        } else if (mismatch === "registry") {
            saved.registryHash = "old-registry";
        } else if (mismatch === "worker scope") {
            await h.store.clearReadData({ allCompanies: true });
            saved.scope = "/scoped_app/crm";
        }
        expect(await h.store.saveReadiness(saved)).toBe(true);
        const history = Reflect.get(globals, "history", window);
        const original = { state: history.state, url: browser.location.href };
        after(() => history.replaceState(original.state, "", original.url));
        history.replaceState(original.state, "", PATH);
        browser.history.replaceState(null, "", PATH);
        await h.store.saveAccessSignature("d4".repeat(32));
        mockGuardReadiness({ owner, registryHash }, "e5".repeat(32));
        h.crm.beginRevalidation();
        expect(
            (
                await h.crm.revalidate({
                    owner,
                    registryHash,
                    companyIds: companies,
                    allowedCompanyIds: companies,
                    revokedCompanyIds: [],
                    registryChanged: false,
                })
            ).registryHash
        ).toBe(registryHash);
        const { scope } = context;
        const journal = await getOfflineJournal();
        expect(await h.store.getReadiness(context)).toBe(undefined);
        expect(await journal.getBootReadiness(scope, owner.epoch)).toBe(undefined);
        expect(await h.disk.read(PIPELINE_ACTION_URL, actionKey)).toBe(undefined);
        expect(await h.disk.read("get_views", viewKey)).toBe(undefined);

        const generation = browser.crypto.randomUUID();
        const resources = [new URL("/web/static/img/logo.png", browser.location.href).href];
        patchWithCleanup(h.crm, { bootAssets: resources.map((url) => ({ url, kind: "image" })) });
        const checks = registry.category("offline_boot_checks");
        patchWithCleanup(checks, {
            get(key) {
                return ["web.menus", "web.translations"].includes(key)
                    ? () => true
                    : super.get(key);
            },
        });
        const staged = Promise.withResolvers();
        const messages = [];
        const refillComplete = Promise.withResolvers();
        const pendingRefills = new Set([actionKey, viewKey]);
        patchWithCleanup(h.disk, {
            async write(table, key, value) {
                await super.write(table, key, value);
                if (pendingRefills.delete(key) && !pendingRefills.size) {
                    refillComplete.resolve();
                }
            },
        });
        const workers = Object.assign(new EventTarget(), {
            controller: {
                postMessage(message, [port] = []) {
                    messages.push(message);
                    if (message.type === "offline_precache") {
                        staged.resolve({ message, port });
                    }
                },
            },
        });
        patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
        patchWithCleanup(browser.navigator, {
            get serviceWorker() {
                return workers;
            },
        });
        const preparations = [];
        patchWithCleanup(h.crm, {
            prepareShell(token) {
                const preparation = super.prepareShell(token);
                preparations.push(preparation);
                return preparation;
            },
        });
        await h.capture(
            () => h.loadMoreInFirstColumn(),
            ({ extent }) => extent.columns[0]?.loadedCount === 4
        );
        expect(preparations.length).toBeGreaterThan(0);
        const preparation = Promise.all(preparations);
        const stage = await Promise.race([staged.promise, preparation.then(() => null)]);
        expect(Boolean(stage)).toBe(!rejectsProof);
        if (stage) {
            const {
                message: { epoch, requestId, urls },
                port,
            } = stage;
            expect(messages[0]).toMatchObject({ type: "offline_session", epoch, requestId });
            expect(urls).toEqual(resources);
            if (superseded) {
                const peer = { generation: browser.crypto.randomUUID(), registryHash, resources };
                expect(
                    await h.store.saveReadiness({ ...peer, epoch, scope, actionParams, viewParams })
                ).toBe(true);
                expect(await journal.setBootReady(owner, scope, peer, null)).toBe(true);
            }
            const previous = await journal.getBootReadiness(scope, epoch);
            if (superseded) {
                expect(await journal.setBootReady(owner, scope, false, previous.generation)).toBe(
                    true
                );
            }
            if (!rejectsProof) {
                await refillComplete.promise;
            }
            port.postMessage({
                type: "offline_precache_ack",
                scope,
                ready: true,
                epoch,
                requestId,
                registryHash,
                generation,
                resources: urls,
                previousGeneration: previous?.generation ?? null,
            });
        }
        await preparation;
        if (stage) {
            expect(messages.at(-1)).toEqual({
                type: "offline_precache_settled",
                epoch: owner.epoch,
                requestId: stage.message.requestId,
                generation,
            });
        }
        const readiness = await h.store.getReadiness({
            generation,
            registryHash,
            scope,
            resources,
        });
        const published = await journal.getBootReadiness(scope, owner.epoch);
        if (rejectsProof || superseded) {
            expect(requests.sort()).toEqual(superseded ? [actionKey, viewKey].sort() : []);
            expect(readiness).toBe(undefined);
            expect(published).toBe(undefined);
        } else {
            expect(requests.sort()).toEqual([actionKey, viewKey].sort());
            expect(readiness).toEqual({
                epoch: owner.epoch,
                generation,
                registryHash,
                scope: "/odoo",
                resources,
                actionParams,
                viewParams,
                inputs: {
                    action: getRPCDiskReference(PIPELINE_ACTION_URL, actionParams),
                    view: getRPCDiskReference(PIPELINE_VIEWS_URL, viewParams),
                    data: h.crm.pipelineShell.pipeline.bootData,
                },
            });
            expect(published).toEqual({ generation, registryHash, resources });
        }
    });
}

test("A healthy desktop cache clear does not refill missing cold-start inputs", async () => {
    const h = await setupPipeline({ withDisk: true });
    const { crm } = h;
    const history = Reflect.get(globals, "history", window);
    const original = { state: history.state, url: browser.location.href };
    after(() => history.replaceState(original.state, "", original.url));
    history.replaceState(original.state, "", PATH);
    browser.history.replaceState(null, "", PATH);
    await h.capture(() => h.open("kanban"));
    rpcBus.trigger("CLEAR-CACHES");
    await crm.historyClear;
    expect(crm.isDegraded()).toBe(false);

    const prepareShell = crm.prepareShell.bind(crm);
    const captured = Promise.withResolvers();
    patchWithCleanup(browser.navigator, {
        get serviceWorker() {
            return { controller: {} };
        },
    });
    patchWithCleanup(crm, {
        prepareShell: captured.resolve,
        async verifyPipelineDisk() {
            expect.step("check cleared inputs");
        },
        async refreshPipelineBootEntries() {
            expect.step("refill action and view");
            return false;
        },
    });
    await h.capture(() => h.open("kanban"));
    await prepareShell(await captured.promise);
    expect.verifySteps(["check cleared inputs"]);
});

test("Publish the verified shell when a different action alias arrives during precache", async () => {
    const h = await setupPipeline({ withDisk: true });
    const prepareShell = h.crm.prepareShell.bind(h.crm);
    const captured = Promise.withResolvers();
    patchWithCleanup(h.crm, { prepareShell: captured.resolve });
    await h.capture(() => h.open("kanban"));
    const shell = await captured.promise;
    const { owner } = h.crm;
    const registryHash = session.registry_hash;
    const readKey = await getReadKey();
    const action = await waitForMountedPipelineAction(shell.pipeline);
    const bootReferences = () => h.crm.pipelineBootReferences(shell.pipeline, null, action);
    const {
        actions: [actionRead],
        views: [viewRead],
    } = bootReferences();
    if (!actionRead || !viewRead) {
        throw new Error("The mounted pipeline has no action or view disk reference");
    }
    await h.waitForSavedDiskData([actionRead, viewRead, ...shell.data]);
    const readProof = () =>
        readBootProof(h.crm, shell.pipeline, shell.data, bootReferences(), registryHash, readKey);
    const proof = await readProof();
    expect(Boolean(proof)).toBe(true);

    const history = Reflect.get(globals, "history", window);
    const original = { state: history.state, url: browser.location.href };
    after(() => history.replaceState(original.state, "", original.url));
    history.replaceState(original.state, "", PATH);
    browser.history.replaceState(null, "", PATH);
    const scope = "/odoo";
    const resources = [new URL("/web/static/img/logo.png", browser.location.href).href];
    patchWithCleanup(h.crm, { bootAssets: resources.map((url) => ({ url, kind: "image" })) });
    const checks = registry.category("offline_boot_checks");
    patchWithCleanup(checks, {
        get(key) {
            return ["web.menus", "web.translations"].includes(key) ? () => true : super.get(key);
        },
    });
    const staged = Promise.withResolvers();
    const workers = Object.assign(new EventTarget(), {
        controller: {
            postMessage(message, [port] = []) {
                if (message.type === "offline_precache") {
                    staged.resolve({ message, port });
                }
            },
        },
    });
    patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
    patchWithCleanup(browser.navigator, {
        get serviceWorker() {
            return workers;
        },
    });
    const preparation = prepareShell(shell);
    const stage = await Promise.race([staged.promise, preparation.then(() => null)]);
    expect(Boolean(stage)).toBe(true);
    const {
        message: { epoch, requestId, urls },
        port,
    } = stage;
    expect(urls).toEqual(resources);
    const actionAlias = proof.actionParams.action_id === "crm" ? ACTION : "crm";
    const aliasParams = { ...proof.actionParams, action_id: actionAlias };
    const aliasRead = getRPCDiskReference(PIPELINE_ACTION_URL, aliasParams);
    const releaseAliasWrite = Promise.withResolvers();
    let aliasWriteStarted = false;
    after(releaseAliasWrite.resolve);
    patchWithCleanup(h.disk, {
        async write(table, key, value) {
            if (table === aliasRead.table && key === aliasRead.key) {
                aliasWriteStarted = true;
                await releaseAliasWrite.promise;
            }
            return super.write(table, key, value);
        },
    });
    try {
        await rpc(PIPELINE_ACTION_URL, aliasParams, { cache: { type: "disk", noCache: true } });
        await waitUntil(() => aliasWriteStarted, { message: "The alias disk write did not start" });
        expect(await h.disk.read(aliasRead.table, aliasRead.key)).toBe(undefined);
    } finally {
        releaseAliasWrite.resolve();
    }
    await h.waitForSavedDiskData([aliasRead]);
    const next = await readProof();
    expect(next.actionParams.action_id).toBe(actionAlias);
    expect(next.inputs.action).not.toEqual(proof.inputs.action);

    const generation = browser.crypto.randomUUID();
    port.postMessage({
        type: "offline_precache_ack",
        scope,
        ready: true,
        epoch,
        requestId,
        registryHash,
        generation,
        resources,
        previousGeneration: null,
    });
    await preparation;
    const saved = await h.store.getReadiness({ generation, registryHash, scope, resources });
    expect(saved?.inputs).toEqual(proof.inputs);
    const journal = await getOfflineJournal();
    expect(await journal.getBootReadiness(scope, owner.epoch)).toEqual({
        generation,
        registryHash,
        resources,
    });
});

for (const fence of ["degraded", "owner ended"]) {
    test(`Fence non-pipeline team storage and late switcher work when ${fence}`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline();
        await getService("action").doAction(2, { clearBreadcrumbs: true });
        const search = h.search();
        expect(search.isTeamSwitcherEnabled).toBe(true);
        expect(search.state.switcherTeamId).toBe(1);
        search._updateSwitcherSelection(2, false);
        await waitUntil(() => browser.localStorage.getItem(LEGACY_TEAM) === "2");
        expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe("2");
        search._updateSwitcherSelection(undefined, false);
        await waitUntil(() => browser.localStorage.getItem(LEGACY_TEAM) === null);
        expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe(null);

        const storage = [];
        patchWithCleanup(browser.localStorage, {
            getItem(key) {
                if (key === LEGACY_TEAM) {
                    storage.push("get");
                }
                return super.getItem(key);
            },
            setItem(key, value) {
                if (key === LEGACY_TEAM) {
                    storage.push("set");
                }
                return super.setItem(key, value);
            },
            removeItem(key) {
                if (key === LEGACY_TEAM) {
                    storage.push("remove");
                }
                return super.removeItem(key);
            },
        });
        const response = Promise.withResolvers();
        let refresh;
        patchWithCleanup(search, {
            orm: {
                cache({ callback }) {
                    refresh = callback;
                    return { call: () => response.promise };
                },
            },
        });
        const context = search._actionContext;
        const pending = search._initSwitcher({ context });
        const originalTeams = search.state.switcherTeams;
        if (fence === "degraded") {
            h.crm.state.crmLost = true;
        } else {
            h.crm.state.ownerActive = false;
        }
        const result = { available: true, teams: [{ id: 7, name: "Late team" }] };
        refresh(result, true);
        response.resolve(result);
        await pending;
        await search._initSwitcher({ context });
        search._initSwitcherSelection(true);
        expect(search._updateSwitcherSelection(7)).toBe(false);
        expect(search._updateSwitcherSelection(undefined)).toBe(false);
        expect(search.state.switcherTeams).toBe(originalTeams);
        expect(storage).toEqual([]);
    });
}

for (const title of [
    "Check the stock leave veto before fetching insecure Pipeline view metadata",
    "An insecure Pipeline switch makes no view request when the stock leave check vetoes it",
]) {
    test(title, checkInsecurePipelineLeaveVeto);
}

async function checkInsecurePipelineLeaveVeto() {
    onRpc("crm.lead", "get_views", () => expect.step("get_views"));
    const h = await setupPipeline();
    h.crm.secureContext = false;
    h.crm.owner = null;
    rpc.setCache(null);
    await h.open("kanban");
    expect.verifySteps(["get_views"]);

    const panel = queryOne(".o_kanban_view .o_control_panel");
    const { bus } = h.kanban().env;
    const veto = ({ detail }) =>
        detail.push(() => {
            expect.step("beforeLeave");
            return false;
        });
    bus.addEventListener("CLEAR-UNCOMMITTED-CHANGES", veto);
    after(() => bus.removeEventListener("CLEAR-UNCOMMITTED-CHANGES", veto));
    await switchView("list");
    await animationFrame();

    expect.verifySteps(["beforeLeave"]);
    expect(queryOne(".o_kanban_view .o_control_panel")).toBe(panel);
    expect(".o_list_view").toHaveCount(0);
    expect(location.pathname).toBe(PATH);
}

for (const title of [
    "Keep saved optional List columns when switching to the resolved view on insecure HTTP",
    "Keep saved optional List columns after a stock switch on insecure HTTP",
]) {
    test(title, checkInsecurePipelineOptionalColumns);
}

async function checkInsecurePipelineOptionalColumns() {
    const requests = [];
    onRpc("crm.lead", "get_views", ({ kwargs }) => {
        requests.push(kwargs.views);
    });
    const h = await setupPipeline();
    rpc.setCache(null);
    await h.open("kanban");
    await switchView("list");
    await waitFor(".o_list_view th[data-name='name']");
    const optionalColumn = ".o_list_view th[data-name='team_id']";
    expect(optionalColumn).toHaveCount(0);
    expect(h.search().env.config.viewId).toBe(LIST_VIEW_ID);
    await contains(".o_optional_columns button").click();
    await contains(".o_optional_columns_dropdown [name='team_id']").click();
    expect(optionalColumn).toHaveCount(1);
    const storageKey = `optional_fields,crm.lead,list,${LIST_VIEW_ID},name,team_id`;
    expect(browser.localStorage.getItem(storageKey)).toBe("team_id");

    await switchView("kanban");
    await waitFor(".o_kanban_view .o_control_panel");
    h.crm.secureContext = false;
    h.crm.owner = null;
    const before = requests.length;
    await switchView("list");
    await waitFor(".o_list_view th[data-name='name']");

    expect(requests.slice(before)).toEqual([
        [
            [false, "kanban"],
            [false, "list"],
            [false, "form"],
            [false, "search"],
        ],
    ]);
    expect(h.search().env.config.viewId).toBe(LIST_VIEW_ID);
    expect(optionalColumn).toHaveCount(1);
}

for (const title of [
    "Keep the insecure pipeline status mounted when switching views loses get_views",
    "Show the insecure Pipeline status when a stock view switch loses the connection",
]) {
    test(title, checkInsecurePipelineStatus);
}

async function checkInsecurePipelineStatus() {
    expect.errors(1);
    const h = await setupPipeline();
    const { crm } = h;
    crm.secureContext = false;
    crm.owner = null;
    patchWithCleanup(crm.offline, { revalidateKeyed: async () => null });
    rpc.setCache(null);
    await h.open("kanban");
    const controlPanel = queryOne(".o_kanban_view .o_control_panel");
    const cards = getKanbanRecordTexts();
    const newButton = ".o_kanban_view .o-kanban-button-new";
    const live = ".o_crm_offline_status [role=status][aria-live=polite]";
    expect(live).toHaveCount(0);
    expect(newButton).toBeEnabled();

    const views = "/web/dataset/call_kw/crm.lead/get_views";
    const probe = "/web/webclient/version_info";
    const calls = [];
    mockFetch((url) => {
        calls.push(url);
        if (url === probe) {
            return { result: true };
        }
        throw new Error();
    });
    await switchView("list");
    await waitFor(`${live}:text('Offline mode needs a secure (https) connection.')`);
    const lostViews = `Connection to "${views}" couldn't be established`;
    await expect.waitForErrors([lostViews]);
    expect(queryOne(".o_kanban_view .o_control_panel")).toBe(controlPanel);
    expect(".o_list_view, .o_error_dialog").toHaveCount(0);
    expect(newButton).not.toBeEnabled();
    expect(calls).toEqual([views, views]);
    expect(crm.getCapability("form_create", { canWrite: true }).reason).toBe("insecure_context");
    expect(h.requests).not.toInclude("/crm/offline/ready");

    expect(crm.offline.isOffline()).toBe(true);
    await crm.offline.checkConnection();
    await animationFrame();
    expect(calls).toEqual([views, views, probe]);
    expect(crm.offline.isOffline()).toBe(false);
    expect(crm.isDegraded()).toBe(false);
    expect(live).toHaveCount(0);
    expect(newButton).toBeEnabled();
    expect(queryOne(".o_kanban_view .o_control_panel")).toBe(controlPanel);
    expect(getKanbanRecordTexts()).toEqual(cards);
}

test("Use only saved teams and restore trusted facets from the helper", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    const h = await setupPipeline({ withDisk: true });
    const north = await h.capture(() => h.open("kanban"));
    expect(".o_cp_team_switcher").toHaveText("North");
    expect(h.search().context.default_team_id).toBe(1);
    expect(h.search().context.default_team_ids).toEqual([1]);
    const south = await h.capture(
        () => selectTeam("South"),
        ({ teamId }) => teamId === 2
    );
    expect(h.search().context.default_team_id).toBe(2);
    await h.waitForSavedGroupRead(north.teamId);
    const southPageKey = await h.waitForSavedGroupRead(south.teamId);

    h.goOffline();
    h.crm.offline.setOffline(true);
    await h.useDiskOnlyCache(undefined, { holdGroupedMiss: true });
    await h.open("kanban");
    await contains("[data-crm-pipeline-team='1']").click();
    await waitFor("[data-crm-pipeline-team='1'][aria-current='true']");
    expect("[data-crm-pipeline-team='3']").toHaveCount(0);
    expect(h.search().context.default_team_id).toBe(1);
    expect(h.search().getCurrentSearch()).toEqual(north.search);
    expect(h.reads).toInclude(["getPipeline", [{ path: PATH, viewType: "kanban", teamId: 1 }]]);

    expect(
        await h.search().applySearch({
            ...south,
            search: { ...south.search, facets: north.search.facets },
            domain: north.domain,
            searchState: north.searchState,
        })
    ).toBe(true);
    expect(h.search().getCurrentSearch()).toEqual(south.search);
    expect(h.search().domain).toEqual(south.domain);
    expect(h.search().context.default_team_id).toBe(2);

    const unsaved = { ...south, teamId: 3 };
    await h.open("kanban", {
        props: { globalState: { searchModel: JSON.stringify({ crmOfflinePipeline: unsaved }) } },
    });
    const helper = ".o_crm_offline_helper";
    await waitFor(`${helper} nav a:contains('North')`);
    expect(`${helper} [role=status]`).toHaveText("This needs the connection.");
    expect(queryAllTexts(`${helper} nav a`)).toEqual(["Pipeline: South", "Pipeline: North"]);
    expect(h.search().getSavedPipeline()).toBe(undefined);
    await contains(`${helper} nav a:contains('North')`).click();
    await waitFor("[data-crm-pipeline-team='1'][aria-current='true']");
    expect(h.search().getSavedPipeline()).toEqual(north);
    expect(helper).toHaveCount(0);
    expect(
        h.reads.filter(([method, args]) => method === "getPipeline" && args[0]?.teamId === 3)
    ).toHaveLength(1);

    await h.disk.delete(GROUPED_READ, southPageKey);
    const beforeMiss = h.requests.length;
    await contains("[data-crm-pipeline-team='2']").click();
    await waitUntil(() =>
        h.requests
            .slice(beforeMiss)
            .some(
                ({ method, kwargs }) =>
                    method === GROUPED_READ && kwargs.context.default_team_id === 2
            )
    );
    await waitFor(`${helper} [role=status]:text('This needs the connection.')`);
    expect(h.search().getSavedPipeline()).toEqual(south);
    expect(`${helper} button[data-crm-offline-action='recovery']`).toHaveText("Back");
    await waitFor(`${helper} nav a:contains('North')`);
    expect(queryAllTexts(`${helper} nav a`)).toEqual(["Pipeline: South", "Pipeline: North"]);
});

async function evictPipelinePayload({ savedAt }) {
    const request = indexedDB.open("crm_offline");
    const db = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    try {
        await new Promise((resolve, reject) => {
            const tx = db.transaction("records", "readwrite");
            const records = tx.objectStore("records");
            const rows = records.index("pipelineByTime").getAll();
            rows.onsuccess = () => {
                const matches = rows.result.filter((row) => row.savedAt === savedAt);
                expect(matches).toHaveLength(1);
                for (const { key } of matches) {
                    records.delete(key);
                }
                const choices = records.index("choiceByTime").getAll();
                choices.onsuccess = () => {
                    expect(choices.result.some((row) => row.savedAt === savedAt)).toBe(true);
                };
            };
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

test.tags("desktop");
test("A validated recovery read removes an evicted List from the standard switcher", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    mockDate("2026-02-04T10:42:00", "Etc/UTC");
    const h = await setupPipeline({ withDisk: true });
    const kanban = await h.capture(() => h.open("kanban"));
    const cards = getKanbanRecordTexts();
    mockDate("2026-02-04T10:43:00", "Etc/UTC");
    const list = await h.capture(() => h.open("list"));
    await h.waitForSavedGroupRead(kanban.teamId);

    h.goOffline();
    h.crm.offline.setOffline(true);
    await h.useDiskOnlyCache(undefined, { holdGroupedMiss: true });
    await waitUntil(() => h.crm.state.pipelines.some(({ viewType }) => viewType === "list"));
    await h.open("kanban", {
        props: {
            globalState: {
                searchModel: JSON.stringify({ crmOfflinePipeline: { ...kanban, teamId: 3 } }),
            },
        },
    });
    const listSwitcher = "[data-crm-pipeline-view='list']";
    const savedList = ".o_crm_offline_helper nav a:contains('List')";
    const savedKanban = ".o_crm_offline_helper nav a:contains('Pipeline')";
    const status = ".o_crm_offline_status_text";
    await waitFor(savedList);
    expect(listSwitcher).toHaveAttribute("data-available-offline");

    await evictPipelinePayload(list);
    expect(await h.store.getPipeline(list)).toBe(undefined);
    expect(listSwitcher).toHaveAttribute("data-available-offline");
    await contains(savedList).click();
    await waitFor(`${listSwitcher}[aria-disabled='true']`);
    expect(listSwitcher).not.toHaveAttribute("data-available-offline");
    expect(savedList).toHaveCount(0);
    expect(savedKanban).toHaveCount(1);
    expect(status).toHaveText(/Not saved on this device\./);

    await contains(savedKanban).click();
    await waitFor(".o_kanban_record");
    expect(getKanbanRecordTexts()).toEqual(cards);
    expect(".o_crm_offline_helper").toHaveCount(0);
    expect(listSwitcher).toHaveAttribute("aria-disabled", "true");
    expect(status).not.toHaveText(/Not saved on this device\./);
});

for (const evicted of [false, true]) {
    test.tags("mobile");
    test(`The first mobile Switch view shows a ${
        evicted ? "missing" : "saved"
    } List accurately`, async () => {
        const setOffline = mockOffline();
        const h = await setupPipeline();
        mockDate("2026-02-04T10:42:00", "Etc/UTC");
        await h.capture(
            () => h.open("kanban"),
            ({ viewType }) => viewType === "kanban"
        );
        mockDate("2026-02-04T10:43:00", "Etc/UTC");
        const list = await h.capture(
            () => switchView("list"),
            ({ viewType }) => viewType === "list"
        );
        mockDate("2026-02-04T10:44:00", "Etc/UTC");
        await h.capture(
            () => switchView("kanban"),
            ({ viewType }) => viewType === "kanban"
        );
        await setOffline(true);
        expect(h.crm.state.pipelines.some(({ viewType }) => viewType === "list")).toBe(true);
        if (evicted) {
            await evictPipelinePayload(list);
            expect(await h.store.getPipeline(list)).toBe(undefined);
            expect(h.crm.state.pipelines.some(({ viewType }) => viewType === "list")).toBe(true);
        }

        const release = Promise.withResolvers();
        after(release.resolve);
        let checking = false;
        patchWithCleanup(h.crm, {
            async readSaved(method, args, token) {
                if (method === "listPipelineChoices" && token === h.kanban().crmLoad) {
                    checking = true;
                    await release.promise;
                }
                return super.readSaved(method, args, token);
            },
        });
        const switcher = 'button:has([data-tooltip="Switch view"])';
        const listChoice = '[role="menuitem"][data-crm-pipeline-view="list"]';
        const kanbanChoice = '[role="menuitem"][data-crm-pipeline-view="kanban"]';
        const requestCount = h.requests.length;
        expect(".o_crm_offline_helper").toHaveCount(0);
        await contains(switcher).click();
        await waitUntil(() => checking, {
            message: "The mobile switcher did not check saved choices",
        });
        expect(listChoice).toHaveCount(0);
        release.resolve();
        const item = await waitFor(listChoice);
        expect(kanbanChoice).toHaveAttribute("data-available-offline");
        if (evicted) {
            expect(item).toHaveAttribute("aria-disabled", "true");
            expect(item).not.toHaveAttribute("data-available-offline");
        } else {
            expect(item).not.toHaveAttribute("aria-disabled");
            expect(item).toHaveAttribute("data-available-offline");
        }
        expect(h.requests).toHaveLength(requestCount);
    });
}

for (const check of ["on mount", "on activation", "when the store is unavailable on activation"]) {
    const evictWhileMounted = check !== "on mount";
    const storeUnavailable = check === "when the store is unavailable on activation";
    test(`Saved views rechecks an evicted pipeline ${check}`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        mockDate("2026-02-04T10:42:00", "Etc/UTC");
        const h = await setupPipeline({ withDisk: true });
        const north = await h.capture(() => h.open("kanban"));
        mockDate("2026-02-04T10:43:00", "Etc/UTC");
        const south = await h.capture(
            () => selectTeam("South"),
            ({ teamId }) => teamId === 2
        );
        await h.waitForSavedGroupRead(north.teamId);
        await h.waitForSavedGroupRead(south.teamId);
        const helper = ".o_crm_offline_helper";
        const northLink = `${helper} nav a:contains('North')`;
        const southLink = `${helper} nav a:contains('South')`;
        const status = ".o_crm_offline_status_text";
        const openMissing = (choice) =>
            h.open("kanban", {
                props: {
                    globalState: { searchModel: JSON.stringify({ crmOfflinePipeline: choice }) },
                },
            });

        h.goOffline();
        h.crm.offline.setOffline(true);
        await h.useDiskOnlyCache(undefined, { holdGroupedMiss: true });
        await waitUntil(() => h.crm.state.pipelines.some(({ teamId }) => teamId === north.teamId));
        if (evictWhileMounted) {
            await openMissing({ ...north, teamId: 3 });
            await waitFor(northLink);
        }

        await evictPipelinePayload(north);
        expect(await h.store.getPipeline(north)).toBe(undefined);
        expect(h.crm.state.pipelines.some(({ teamId }) => teamId === north.teamId)).toBe(true);

        if (evictWhileMounted) {
            if (storeUnavailable) {
                const load = h.kanban().crmLoad;
                patchWithCleanup(h.crm, {
                    async readSaved(method, args, token) {
                        if (method === "listPipelineChoices" && token === load) {
                            return;
                        }
                        return super.readSaved(method, args, token);
                    },
                });
            }
            h.crm.announce("search_unavailable");
            await contains(northLink).click();
            await waitUntil(() =>
                queryOne(status).textContent.includes("Not saved on this device.")
            );
            expect(String(h.crm.state.reason)).toBe("Search needs a connection.");
            if (storeUnavailable) {
                expect(`${northLink}, ${southLink}`).toHaveCount(0);
                return;
            }
        } else {
            await openMissing(north);
        }
        await waitFor(southLink);
        expect(northLink).toHaveCount(0);
        if (evictWhileMounted) {
            expect(status).toHaveText(/Not saved on this device\./);
        } else {
            h.crm.state.reason = getCrmOfflineReason("unsaved_page");
            await waitUntil(() =>
                queryOne(status).textContent.includes("That page isn't saved on this device.")
            );
            expect(status).toHaveText(/That page isn't saved on this device\./);
        }
        await contains(southLink).click();
        await waitFor(".o_kanban_record:contains(South lead)");
        expect(h.search().getSavedPipeline()).toEqual(south);
        expect(helper).toHaveCount(0);
        expect(status).toHaveText(/Saved (at|\w{3}) \d{2}:\d{2}/);
        expect(status).not.toHaveText(/isn't saved on this device|Not saved on this device/);
        if (evictWhileMounted) {
            expect(status).toHaveText(/Search needs a connection\./);
        }
    });
}

test("Restore the live team menu without replacing the saved selection", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "2");
    const h = await setupPipeline({ withDisk: true });
    const { crm, store } = h;
    await h.capture(() => h.open("kanban"));
    await h.capture(
        () => selectTeam("North"),
        ({ teamId }) => teamId === 1
    );
    await h.waitForSavedGroupRead(2);
    await h.waitForSavedGroupRead(1);

    h.goOffline();
    await h.useDiskOnlyCache(undefined, { holdGroupedMiss: true });
    await h.open("kanban");
    await contains("[data-crm-pipeline-team='2']").click();
    await waitFor("[data-crm-pipeline-team='2'][aria-current='true']");
    const search = h.search();
    expect(".o_cp_team_switcher").toHaveCount(0);
    expect(search.state.switcherTeams.map(({ id }) => id)).toEqual([2]);
    expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe("1");

    const reply = Promise.withResolvers();
    after(reply.resolve);
    let teamRequests = 0;
    onRpc("crm.team", "get_team_switcher_data", () => {
        teamRequests++;
        return reply.promise;
    });
    const { owner, companySelection: companies } = crm;
    const registryHash = session.registry_hash;
    const signature = "a4".repeat(32);
    await store.saveAccessSignature(signature);
    mockGuardReadiness({ owner, registryHash }, signature);
    h.resetRpcCache();
    const capture = h.capture(
        async () => {
            crm.beginRevalidation();
            h.goOnline();
            expect(".o_cp_team_switcher").toHaveCount(0);
            expect(teamRequests).toBe(0);
            expect(
                (
                    await crm.revalidate({
                        owner,
                        registryHash,
                        companyIds: companies,
                        allowedCompanyIds: companies,
                        revokedCompanyIds: [],
                        registryChanged: false,
                    })
                )?.registryHash
            ).toBe(registryHash);
        },
        ({ teamId }) => teamId === 2
    );
    await waitUntil(() => teamRequests === 1);
    expect(".o_cp_team_switcher").toHaveCount(0);
    h.search().env.bus.trigger("CRM_OFFLINE:REVALIDATED");
    reply.resolve();
    expect((await capture).searchState.teamSwitcherState.teams.map(({ id }) => id)).toEqual([2]);

    const menu = ".crm_team_switcher_dropdown .overflow-auto .dropdown-item";
    await waitFor(".o_cp_team_switcher:text('South')");
    await contains(".o_cp_team_switcher").click();
    expect(h.search()).toBe(search);
    expect("[data-crm-pipeline-team]").toHaveCount(0);
    expect(queryAllTexts(menu)).toEqual(["All Teams", "North", "South", "East", "West"]);
    expect(`${menu}.selected`).toHaveText("South");
    expect(search.context.default_team_id).toBe(2);
    expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe("1");
    expect(teamRequests).toBe(1);
});

test("Separate saved pipelines by ordered companies and reject a foreign owner", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    const h = await setupPipeline();
    const north = await h.capture(() => h.open("kanban"));
    const south = await h.capture(
        () => selectTeam("South"),
        ({ teamId }) => teamId === 2
    );
    const owner = h.crm.owner;
    let companies = [1, 2];
    const forward = await openCrmOfflineStore({ owner, getCompanyIds: () => companies });
    const reverse = await openCrmOfflineStore({ owner, getCompanyIds: () => [2, 1] });
    expect(await forward.savePipeline(north)).toBe(true);
    expect(await reverse.savePipeline(south)).toBe(true);
    expect((await forward.listPipelines()).map(({ teamId }) => teamId)).toEqual([1]);
    expect((await reverse.listPipelines()).map(({ teamId }) => teamId)).toEqual([2]);
    expect((await h.store.getPipeline()).teamId).toBe(2);
    companies = [2, 1];
    expect(await forward.getPipeline()).toBe(undefined);
    for (const forged of [
        { ...owner, db: `${owner.db}_other` },
        { ...owner, uid: owner.uid + 1 },
        { ...owner, epoch: "stale-epoch" },
    ]) {
        const store = await openCrmOfflineStore({ owner: forged, getCompanyIds: () => [2, 1] });
        expect(await store.getPipeline()).toBe(undefined);
        expect(await store.savePipeline(north)).toBe(false);
    }
    expect((await reverse.getPipeline()).teamId).toBe(2);
});

test("Show a saved empty pipeline with its age, then show the helper after clearing it", async () => {
    const h = await setupPipeline({ withDisk: true });
    await h.capture(() => h.open("kanban"));
    onRpc("crm.lead", GROUPED_READ, ({ kwargs }) => {
        if (kwargs.context.default_team_id === 4 && !h.crm.isDegraded()) {
            h.requests.push({ method: GROUPED_READ, kwargs });
            return {
                groups: [
                    {
                        stage_id: [1, "New"],
                        __count: 0,
                        __records: [],
                        __extra_domain: [["stage_id", "=", 1]],
                    },
                ],
                length: 1,
            };
        }
    });
    const empty = await h.capture(
        () => selectTeam("West"),
        ({ teamId }) => teamId === 4
    );
    expect(empty.leadIds).toEqual([]);
    await h.waitForSavedGroupRead(empty.teamId);
    h.goOffline();
    await h.open("kanban");
    await waitFor(".o_view_nocontent .o_view_nocontent_empty_folder");
    expect(h.search().getSavedPipeline()).toEqual(empty);
    expect(".o_kanban_group").toHaveCount(1);
    expect(".o_kanban_record").toHaveCount(0);
    expect(".o_crm_offline_helper").toHaveCount(0);
    expect(".o_crm_offline_status_text").toHaveText(/Saved/);
    expect(h.kanban().env.crmKanbanController.isNewButtonAvailableOffline).toBe(false);

    expect(await h.store.clearReadData()).toBe(true);
    await h.crm.refreshSavedFacts(h.store, h.crm.generation);
    await h.open("kanban");
    expect(h.search().getSavedPipeline()).toBe(undefined);
    expect(".o_crm_offline_helper [role=status]").toHaveText("This needs the connection.");
    expect(".o_crm_offline_helper nav a").toHaveCount(0);
});

test("Reopen a saved empty Kanban pipeline from disk", async () => {
    mockDate("2026-02-04T10:42:00", "Etc/UTC");
    const h = await setupPipeline({ withDisk: true });
    await h.capture(() => h.open("kanban"));
    const saved = await h.capture(
        () => selectTeam("West"),
        ({ teamId }) => teamId === 4
    );
    const onlineModel = h.kanban();
    expect(saved).toMatchObject({ groupBy: ["stage_id"], leadIds: [], extent: { columns: [] } });
    expect(await h.store.getPipeline()).toEqual(saved);

    const key = await h.waitForSavedGroupRead(saved.teamId);
    expect(
        await readRPCDiskEntries(
            [{ table: GROUPED_READ, key }],
            session.registry_hash,
            await getReadKey()
        )
    ).toEqual([{ groups: [], length: 0 }]);
    const { savedAt } = await h.disk.read(GROUPED_READ, key);

    mockDate("2026-02-04T10:52:00", "Etc/UTC");
    const groupedReads = [];
    await h.useDiskOnlyCache((table, key) => {
        if (table === GROUPED_READ) {
            groupedReads.push(key);
        }
    });
    h.goOffline();
    h.crm.offline.setOffline(true);
    await h.open("kanban");
    await waitFor(".o_kanban_group_nocontent");

    const model = h.kanban();
    const controller = model.env.crmKanbanController;
    expect(model).not.toBe(onlineModel);
    expect(groupedReads).toEqual([key]);
    expect(h.search().getSavedPipeline()).toEqual(saved);
    expect(model.crmLoad.loadedSource).toEqual({ source: "disk", savedAt });
    expect(model.root.groupBy).toEqual(["stage_id"]);
    expect(model.root.groups).toEqual([]);
    expect(model.root.records).toEqual([]);
    expect(controller.crmCurrentRoot).toBe(controller.model.root);
    expect(controller.crmHelperReason).toBe(undefined);
    expect(".o_kanban_record, .o_crm_offline_helper").toHaveCount(0);
    expect(".o_crm_offline_status_text").toHaveText(/Saved at 10:42/);
});

async function getPipelineDiskReads(crm, pipeline) {
    const shell = await waitUntil(
        () => crm.pipelineShell?.pipeline === pipeline && crm.pipelineShell
    );
    return shell.data;
}

async function readBootProof(crm, pipeline, data, references, registryHash, readKey) {
    if (await crm.pipelineDataAvailable(data, registryHash, readKey)) {
        return crm.verifyPipelineDisk(pipeline, references, registryHash, readKey);
    }
}

async function checkDiskCommit(crm, pipeline, references, disk, registryHash, readKey, proof) {
    const [first, ...remaining] = proof.inputs.data;
    const entry = await disk.read(first.table, first.key);
    await disk.delete(first.table, first.key);
    const commit = Promise.withResolvers();
    const waitingForData = Promise.withResolvers();
    after(() => commit.resolve());
    const data = [
        {
            ...first,
            committed() {
                waitingForData.resolve();
                return commit.promise;
            },
        },
        ...remaining,
    ];
    let verified = false;
    const verification = readBootProof(crm, pipeline, data, references, registryHash, readKey).then(
        (result) => {
            verified = true;
            return result;
        }
    );
    await Promise.race([verification, waitingForData.promise]);
    expect(verified).toBe(false);
    await disk.write(first.table, first.key, entry);
    commit.resolve(entry.timestamp);
    expect(await verification).toEqual(proof);
}

for (const locator of ["crm", ACTION]) {
    test(`Return from a form to a saved pipeline with only the ${
        typeof locator === "string" ? "path" : "menu"
    } cache entry`, async () => {
        const h = await setupPipeline({ withDisk: true });
        const action = getService("action");
        const pipeline = await h.capture(() => h.open("kanban", {}, locator));
        const context = { ...user.context };
        delete context.params;
        const actionReference = (action_id) =>
            getRPCDiskReference(PIPELINE_ACTION_URL, { action_id, context });
        await h.waitForSavedDiskData([actionReference(locator), ...pipeline.bootData]);
        for (const alias of ["crm", ACTION, PIPELINE].filter((alias) => alias !== locator)) {
            const { table, key } = actionReference(alias);
            expect(await h.disk.read(table, key)).toBe(undefined);
        }
        await action.doAction({
            type: "ir.actions.act_window",
            res_model: "crm.lead",
            res_id: 5,
            views: [[false, "form"]],
        });
        await waitFor(".o_field_widget[name='name'] input");
        h.goOffline();
        h.crm.env.bus.trigger("CRM_OFFLINE:READ_DATA_INVALIDATED", { ids: [5] });
        const back = ".o_crm_offline_helper button[data-crm-offline-action='recovery']";
        await waitFor(back);
        onRpc("/web/action/load", () => {
            expect.step("network action load");
        });
        await contains(back).click();
        await waitFor(".o_kanban_record:contains(Quote E)");
        expect(h.search().getSavedPipeline().actionId).toBe(ACTION);
        expect(location.pathname).toBe(PATH);
        expect.verifySteps([]);
    });
}

test.tags("desktop");
test("Back keeps a revoked form unavailable if the saved pipeline view cannot load", async () => {
    const h = await setupPipeline();
    await h.capture(() => h.open("kanban"));
    await contains(".o_kanban_record:contains(Quote E)").click();
    await waitFor(".o_form_view");
    h.crm.invalidateLead(5);
    const helper = ".o_crm_offline_helper";
    const back = `${helper} button:text(Back)`;
    await waitFor(back);
    let available = false;
    patchWithCleanup(h.crm, {
        loadPipelineViews() {
            if (!available) {
                h.goOffline();
                throw new ConnectionLostError("/web/dataset/call_kw/crm.lead/get_views");
            }
            return super.loadPipelineViews(...arguments);
        },
    });
    for (const degraded of [false, true]) {
        expect(h.crm.isDegraded()).toBe(degraded);
        await contains(back).click();
        await animationFrame();
        expect(location.pathname).toBe(`${PATH}/5`);
        expect(`${helper} [role=status]`).toHaveText("This lead is no longer available to you.");
        expect(".o_crm_offline_status_text[role=status]").toHaveText(/Not saved on this device/);
    }
    available = true;
    h.goOnline();
    await contains(back).click();
    await waitFor(".o_kanban_view");
    expect(location.pathname).toBe(PATH);
});

for (const {
    title,
    request,
    warm = "crm",
    effective,
    missing,
    form,
    team,
    bothViewports,
    actionContext,
    restore,
    scope = "/odoo",
} of [
    {
        title: "Open the saved CRM path directly during boot checks",
        request: PATH,
        effective: `${PATH}?view_type=kanban`,
        bothViewports: true,
    },
    ...["kanban", "list"].map((view) => ({
        title:
            "Redirect an unsaved CRM URL to the saved pipeline during boot checks" +
            (view === "list" ? " (list)" : ""),
        request: `${PATH}/999?debug=assets&view_type=form`,
        effective: `${PATH}?debug=assets&view_type=${view}`,
        bothViewports: true,
        restore: view,
    })),
    {
        title: "Use the saved action alias and selected team during boot checks",
        request: PATH,
        warm: ACTION,
        effective: `/odoo/action-${ACTION}?view_type=kanban`,
        team: "South",
    },
    {
        title: "Use the pipeline's preloaded views for a saved lead under the XML ID alias",
        request: `/odoo/action-${PIPELINE}/1`,
        warm: PIPELINE,
        form: true,
    },
    ...[
        ["/odoo", PATH],
        ["/scoped_app/crm", "/scoped_app/crm"],
    ].map(([scope, path]) => ({
        title: `Boot a saved lead in the form instead of the last pipeline view (${scope})`,
        request: `${path}/1`,
        scope,
        form: true,
        bothViewports: true,
    })),
    {
        title: "Open a saved form with the pipeline's exact action context",
        request: `/odoo/action-${PIPELINE}/1`,
        warm: PIPELINE,
        effective: `/odoo/action-${PIPELINE}/1`,
        form: true,
        actionContext: { boot_probe: true },
    },
    {
        title: "Reject an action slot saved for a different company before boot",
        request: PATH,
        warm: "crm",
        missing: "/web/action/load",
    },
    {
        title: "Reject a view slot saved for a different viewport before boot",
        request: `${PATH}/999`,
        warm: "crm",
        missing: "get_views",
    },
    {
        title: "Reject readiness pointing at an unrelated action alias with the pipeline result",
        request: PATH,
        warm: "crm",
        missing: "unrelated_action",
    },
]) {
    if (!bothViewports) {
        test.tags("desktop");
    }
    test(title, async () => {
        const h = await setupPipeline({ withDisk: true });
        let pipeline = await h.capture(() =>
            h.open("kanban", { additionalContext: actionContext }, warm)
        );
        if (restore === "list") {
            pipeline = await h.capture(
                () => switchView("list"),
                ({ viewType }) => viewType === "list"
            );
        }
        if (team) {
            pipeline = await h.capture(
                () => selectTeam(team),
                ({ teamId }) => teamId === 2
            );
        }
        const { registry_hash: registryHash } = session;
        const { disk } = h;
        const actionLoadParams = (action_id) => {
            const context = { ...user.context, ...actionContext };
            delete context.params;
            return { action_id, context };
        };
        const actionReference = getRPCDiskReference(PIPELINE_ACTION_URL, actionLoadParams(warm));
        const action = await waitForMountedPipelineAction(pipeline);
        const bootReads = h.crm.pipelineBootReferences(pipeline, null, action);
        bootReads.actions.unshift(actionReference);
        const readKey = await getReadKey();
        const [viewReference] = bootReads.views;
        if (!viewReference) {
            throw new Error("The captured pipeline has no matching boot view reference");
        }
        await h.waitForSavedDiskData([actionReference, viewReference, ...pipeline.bootData]);
        const proof = await readBootProof(
            h.crm,
            pipeline,
            pipeline.bootData,
            bootReads,
            registryHash,
            readKey
        );
        if (
            proof?.inputs.action.key !== actionReference.key ||
            proof.inputs.view.key !== viewReference.key
        ) {
            throw new Error(
                "The captured pipeline has no exact committed boot proof for the warmed action and view"
            );
        }
        const { inputs } = proof;
        const references = [inputs.action, inputs.view, ...inputs.data];
        const canonical = team && getRPCDiskReference(PIPELINE_ACTION_URL, actionLoadParams("crm"));
        if (canonical) {
            await rpc(PIPELINE_ACTION_URL, actionLoadParams("crm"), { cache: { type: "disk" } });
            await h.waitForSavedDiskData([canonical]);
        }
        if (bothViewports && !form) {
            await checkDiskCommit(h.crm, pipeline, bootReads, disk, registryHash, readKey, proof);
        }
        if (form) {
            expect(await h.store.saveLead(1, { records: [{ id: 1, name: "Quote A" }] })).toBe(true);
        }
        const { context, actionParams, viewParams } = await h.saveBootReadiness(scope, proof);
        const { owner } = context;
        if (actionContext) {
            expect(actionParams).toMatchObject({ action_id: warm, context: actionContext });
            const context = { ...user.context };
            delete context.params;
            for (const action_id of ["crm", ACTION, PIPELINE]) {
                await h.disk.delete(
                    PIPELINE_ACTION_URL,
                    rpcKey(PIPELINE_ACTION_URL, { action_id, context })
                );
            }
        }
        if (missing === "unrelated_action") {
            const alias = getRPCDiskReference(
                PIPELINE_ACTION_URL,
                actionLoadParams("crm.unrelated_action")
            );
            const { table, key } = inputs.action;
            await disk.write(alias.table, alias.key, await disk.read(table, key));
            const readiness = { ...context, epoch: owner.epoch, actionParams, viewParams };
            expect(
                await h.store.saveReadiness({
                    ...readiness,
                    inputs: { ...inputs, action: alias },
                    actionParams: JSON.parse(alias.key).params,
                })
            ).toBe(true);
        } else if (missing) {
            const actionMissing = missing === PIPELINE_ACTION_URL;
            const url = actionMissing ? PIPELINE_ACTION_URL : PIPELINE_VIEWS_URL;
            const params = actionMissing ? actionParams : viewParams;
            const { table, key } = getRPCDiskReference(url, params);
            const wrong = deepCopy(params);
            if (actionMissing) {
                wrong.context.allowed_company_ids = [999];
            } else {
                wrong.kwargs.options.mobile = !wrong.kwargs.options.mobile;
            }
            await disk.write(table, rpcKey(url, wrong), await disk.read(table, key));
            await disk.delete(table, key);
        }
        await h.useDiskOnlyCache();
        markOfflineBoot(context);
        const actionIds = [];
        context.readRouteRpc = async (url, ...args) => {
            const result = await rpc(url, ...args);
            if (url === PIPELINE_ACTION_URL) {
                actionIds.push(result.id);
            }
            return result;
        };
        // Hoot's history mock cannot change the native URL that the boot check reads.
        const history = Reflect.get(globals, "history", window);
        const original = {
            state: history.state,
            url: Reflect.get(globals, "location", window).href,
        };
        function visit(url) {
            history.replaceState(original.state, "", url);
            browser.history.replaceState(null, "", url);
        }
        visit(request);
        const bootCheck = registry.category("offline_boot_checks").get("crm");
        try {
            expect(await bootCheck({ ...context, owner: { ...owner, epoch: "stale-epoch" } })).toBe(
                false
            );
            expect(await bootCheck({ ...context, generation: "stale-generation" })).toBe(false);
            expect(location.pathname + location.search).toBe(request);
            if (bothViewports && !form) {
                for (const { table, key } of references) {
                    const entry = await disk.read(table, key);
                    await disk.delete(table, key);
                    const withoutEntry = await readBootProof(
                        h.crm,
                        pipeline,
                        pipeline.bootData,
                        bootReads,
                        registryHash,
                        readKey
                    );
                    if (table === inputs.action.table) {
                        expect(withoutEntry?.inputs.action.key).not.toBe(key);
                    } else {
                        expect(withoutEntry).toBe(undefined);
                    }
                    expect(await bootCheck(context)).toBe(false);
                    expect(location.pathname + location.search).toBe(request);
                    await disk.write(table, key, entry);
                }
            }
            expect(await bootCheck(context)).toBe(!missing);
            if (!missing) {
                expect(actionIds).toEqual([ACTION]);
            }
            const expected = new URL(effective ?? request, original.url);
            expect(location.pathname).toBe(expected.pathname);
            expect(location.search).toBe(expected.search);
            if (team) {
                expect((await h.store.getPipeline()).teamId).toBe(2);
                const readiness = { ...context, epoch: owner.epoch, ...proof };
                expect(
                    await h.store.saveReadiness({
                        ...readiness,
                        inputs: { ...inputs, action: canonical },
                        actionParams: JSON.parse(canonical.key).params,
                    })
                ).toBe(true);
                visit(request);
                expect(await bootCheck(context)).toBe(true);
                expect(location.pathname).toBe(PATH);
                expect(location.search).toBe(expected.search);
                expect(await h.store.saveReadiness(readiness)).toBe(true);
                await disk.delete(canonical.table, canonical.key);
                visit(request);
                expect(await bootCheck(context)).toBe(true);
                expect(location.pathname).toBe(`/odoo/action-${ACTION}`);
                expect(location.search).toBe(expected.search);
            }
            if (form && !actionContext) {
                const restored = [];
                const action = {
                    loadState: () => true,
                    doAction(description, options) {
                        expect(description).toMatchObject({ id: ACTION, res_model: "crm.lead" });
                        expect(options).toMatchObject({ viewType: "form", props: { resId: 1 } });
                    },
                };
                bindCrmOfflineBootRoute(action, {
                    withBootVisit({ actionId, viewType, resId }, load) {
                        restored.push([actionId, viewType, resId]);
                        return load();
                    },
                });
                expect(await action.loadState()).toBe(true);
                expect(await action.loadState()).toBe(true);
                expect(restored).toEqual([[pipeline.actionId, "form", 1]]);
                expect(location.pathname).toBe(expected.pathname);
                if (scope === "/odoo") {
                    expect(await bootCheck(context)).toBe(true);
                }
            }
            if (restore || team || (form && scope === "/odoo")) {
                const action = getService("action");
                const loadState = action.loadState;
                h.goOffline();
                h.crm.offline.setOffline(true);
                bindCrmOfflineBootRoute(action, h.crm.offline);
                expect(await action.loadState()).toBe(true);
                expect(action.loadState).toBe(loadState);
                if (restore) {
                    expect(action.currentController.props.type).toBe(restore);
                    expect(h.search().getSavedPipeline()).toEqual(pipeline);
                } else if (form) {
                    const name = ".o_form_view .o_field_widget[name='name']";
                    await waitFor(`${name}:text('Quote A')`);
                    expect(name).toHaveText("Quote A");
                    if (actionContext) {
                        expect(action.currentController.props.context).toMatchObject(actionContext);
                    }
                } else {
                    await waitFor("[data-crm-pipeline-team='2'][aria-current='true']");
                    expect(h.search().getSavedPipeline()?.teamId).toBe(2);
                }
            }
        } finally {
            history.replaceState(original.state, "", original.url);
        }
        expect(String(getCrmOfflineBootNotice(owner))).toBe(
            restore ? "That page isn't saved on this device." : ""
        );
        expect(getCrmOfflineBootNotice({ ...owner, epoch: "stale-epoch" })).toBe("");
    });
}

test("A warmed CRM shell restores intake without authorizing replay", async () => {
    const requests = [];
    const mailStartup = Promise.withResolvers();
    onRpc("/mail/store", () => mailStartup.promise);
    after(() => mailStartup.resolve({}));
    onRpc("/*", (request) => {
        const { pathname } = new URL(request.url);
        if (pathname.startsWith("/crm/offline/") || pathname === "/web/session/get_session_info") {
            requests.push(pathname);
            return new Response("", { status: 502 });
        }
    });
    await makeMockServer();
    const owner = await registerOnlineOwner();
    expect(await prepareQueueKey("03".repeat(32))).toBeInstanceOf(CryptoKey);
    const journal = await getOfflineJournal();
    const { registry_hash: registryHash } = session;
    const readiness = {
        ready: true,
        registry_hash: registryHash,
        registryHash,
        v: 1,
        onchange_fields: [],
        unsafe_paths: [],
    };
    await journal.setIntakeReadiness(owner, [1], registryHash, readiness);
    mockService("menu", () => ({ getCurrentApp: () => null }));
    mockLocation.assign(PATH);
    const generation = browser.crypto.randomUUID();
    expect(
        await journal.setBootReady(owner, "/odoo", { generation, registryHash, resources: [] })
    ).toBe(true);
    const root = document.documentElement;
    root.setAttribute("data-odoo-offline-epoch", owner.epoch);
    root.setAttribute("data-odoo-offline-generation", generation);
    after(async () => {
        root.removeAttribute("data-odoo-offline-epoch");
        root.removeAttribute("data-odoo-offline-generation");
        await journal.setBootReady(owner, "/odoo", false, generation);
    });

    let queued;
    after(async () => {
        if (queued) {
            await journal.settle(owner, queued.key, { state: "retired" });
        }
        await journal.setIntakeReadiness(owner, [1], registryHash, null);
        await journal.clearIfEmpty(owner, () =>
            browser.localStorage.removeItem(offlineBusyKey(owner))
        );
    });

    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    expect(crm.offline.isOffline()).toBe(true);
    expect(crm.getOfflineIntake()).toMatchObject({
        owner,
        companyIds: [1],
        ready: true,
        registryHash,
    });
    expect(Boolean(crm.offline.getKeyedReadiness(CRM_OFFLINE_HANDLER))).toBe(false);
    expect(
        await crm.offline.submit(CRM_OFFLINE_HANDLER, {
            kind: "call_kw",
            params: {
                model: "crm.lead",
                method: "web_save",
                args: [[1], { name: "Saved offline" }],
                kwargs: { context: { allowed_company_ids: [1] }, specification: {} },
            },
            intake: "offline",
            onQueued: (entry) => (queued = entry),
        })
    ).toEqual({ queued: true });
    expect(await journal.list(owner)).toMatchObject([{ seq: 1, state: "pending" }]);
    expect(requests).toEqual([]);
});

test.tags("desktop");
test("Keep online team defaults and ordinary requests across pipeline views", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "999");
    const h = await setupPipeline({ withDisk: true });
    onRpc(PIPELINE_ACTION_URL, () => expect.step("load action"));
    onRpc("crm.lead", "get_views", () => expect.step("load views"));
    await h.capture(() => h.open("kanban"));
    expect(".o_cp_team_switcher").toHaveText("All Teams");
    expect(h.search().context.default_team_id).toBe(undefined);
    expect(h.requests.filter((request) => typeof request === "string")).toEqual([
        "/web/dataset/call_kw/crm.team/get_team_switcher_data",
    ]);
    await h.capture(
        () => selectTeam("South"),
        ({ teamId }) => teamId === 2
    );
    expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe("2");
    await h.capture(() => switchView("list"));
    expect(".o_cp_team_switcher").toHaveText("South");
    expect(h.search().context.default_team_id).toBe(2);
    expect(h.search().context.default_team_ids).toEqual([2]);
    expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(["South lead"]);
    expect(
        h.requests.some(
            (request) => typeof request === "string" && request.startsWith("/crm/offline/")
        )
    ).toBe(false);
    expect(".o_crm_offline_status").toHaveCount(0);
    expect.verifySteps(["load action", "load views"]);
});

test.tags("desktop");
test("Use the startup owner proof for the first warm Pipeline query", async () => {
    await makeMockServer();
    const owner = await registerOnlineOwner();
    const journal = await getOfflineJournal();
    await journal.withOwner(owner, () => browser.localStorage.setItem(LEGACY_TEAM, "2"));
    patchWithCleanup(odoo, { isReady: false });
    patchWithCleanup(browser.navigator, { onLine: true });
    const idle = [];
    patchWithCleanup(browser, {
        requestIdleCallback(callback) {
            return idle.push(callback);
        },
    });
    const grouped = [];
    const checks = [];
    onRpc("crm.lead", GROUPED_READ, ({ kwargs }) => {
        grouped.push({ domain: kwargs.domain, team: kwargs.context.default_team_id });
    });
    onRpc("/*", (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/crm/offline/ready" || pathname === "/web/session/get_session_info") {
            checks.push(pathname);
        }
    });
    await mountWithCleanup(WebClient);
    const crm = getService("crm_offline");
    const preference = crm.takeTeamPreference();
    expect(await preference(() => true)).toBe("2");
    expect(crm.takeTeamPreference()).toBe(null);
    patchWithCleanup(crm, { takeTeamPreference: () => preference });

    await getService("action").doAction(ACTION);
    await animationFrame();
    expect(idle.length).toBeGreaterThan(0);
    expect(".o_cp_team_switcher").toHaveText("South");
    expect(grouped).toEqual([{ domain: [["team_id", "=", 2]], team: 2 }]);
    expect(checks).toEqual([]);
});

for (const onLine of [true, false]) {
    test.tags("desktop");
    test(`Restore a warm team after a fast team reply when navigator.onLine is ${onLine}`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "2");
        const h = await setupPipeline();
        patchWithCleanup(browser.navigator, { onLine });
        const proof = Promise.withResolvers();
        const teams = Promise.withResolvers();
        after(proof.resolve);
        patchWithCleanup(CrmSearchModel.prototype, {
            async _readLegacyTeam(...args) {
                await proof.promise;
                return super._readLegacyTeam(...args);
            },
        });
        onRpc("crm.team", "get_team_switcher_data", () => teams.resolve());
        const opening = h.open("kanban");
        await teams.promise;
        await animationFrame();
        proof.resolve();
        await opening;
        expect(".o_cp_team_switcher").toHaveText("South");
        expect(
            h.requests
                .filter(({ method }) => method === GROUPED_READ)
                .map(({ kwargs }) => ({
                    domain: kwargs.domain,
                    team: kwargs.context.default_team_id,
                }))
        ).toEqual([{ domain: [["team_id", "=", 2]], team: 2 }]);
        expect(h.requests.filter((request) => typeof request === "string")).toEqual([
            "/web/dataset/call_kw/crm.team/get_team_switcher_data",
        ]);
    });
}

function useUnboundTeamSearch() {
    const { loader } = odoo;
    const modules = loader.modules;
    const views = registry.category("views");
    try {
        loader.modules = new Map(modules);
        loader.modules.set("@web/core/registry", { registry: new Registry() });
        const scope = loader.startModule("@web/core/offline/offline_scope");
        const { CrmSearchModel: SearchModel } = loader.startModule("@crm/views/crm_search_model");
        patchWithCleanup(views.get("crm_kanban"), { SearchModel });
        after(scope.retainOfflineMenuScope());
        scope.registerPurge(clearCrmTeamSelection, {
            beforeOwnerTransition: clearCrmTeamSelection,
        });
        return scope;
    } finally {
        loader.modules = modules;
    }
}

for (const transition of ["foreign owner", "ended session"]) {
    test.tags("desktop");
    test(`Do not restore a team when the owner becomes ineligible during the team request: ${transition}`, async () => {
        isolateReadDatabases();
        await makeMockServer();
        const scope = useUnboundTeamSearch();
        const owner = await scope.registerOnlineOwner();
        const journal = await scope.getOfflineJournal();
        await journal.withOwner(owner, () => browser.localStorage.setItem(LEGACY_TEAM, "2"));
        mockService("crm_offline", { isPhoneOrApp: () => false });
        const fetchTeams = Promise.withResolvers();
        const teamReply = Promise.withResolvers();
        after(teamReply.resolve);
        onRpc("crm.team", "get_team_switcher_data", () => {
            fetchTeams.resolve();
            return teamReply.promise;
        });
        const grouped = [];
        onRpc("crm.lead", GROUPED_READ, ({ kwargs }) => {
            grouped.push(kwargs.domain);
        });
        await mountWithCleanup(WebClient);
        patchWithCleanup(getService("crm_offline"), { takeTeamPreference: () => null });
        const opening = getService("action").doAction(ACTION);
        await fetchTeams.promise;
        await animationFrame();
        if (transition === "foreign owner") {
            const { owner: successor } = await journal.activateOwner({
                ...owner,
                uid: owner.uid + 1,
            });
            await journal.withOwner(successor, () =>
                browser.localStorage.setItem(LEGACY_TEAM, "3")
            );
        } else {
            await journal.endOwner(owner.epoch, "signed_out");
        }
        teamReply.resolve();
        await opening;
        expect(".o_cp_team_switcher").toHaveText("All Teams");
        expect(grouped).toEqual([[]]);
    });
}

for (const binding of ["delayed and no saved team", "delayed and an unowned team", "unavailable"]) {
    test.tags("desktop");
    test(`Start the online Pipeline with owner binding ${binding}`, async () => {
        isolateReadDatabases();
        const idle = new Map();
        let nextIdleId = 0;
        const navigationAt = browser.performance.now();
        patchWithCleanup(browser.performance, {
            getEntriesByType(type) {
                return type === "navigation"
                    ? [{ requestStart: navigationAt, responseStart: navigationAt }]
                    : super.getEntriesByType(type);
            },
        });
        patchWithCleanup(browser, {
            requestIdleCallback(callback) {
                idle.set(++nextIdleId, callback);
                return nextIdleId;
            },
            cancelIdleCallback(id) {
                idle.delete(id);
            },
        });
        const hasLegacyTeam = binding !== "delayed and no saved team";
        const canBind = binding !== "unavailable";
        if (!canBind) {
            patchWithCleanup(browser, { indexedDB: undefined });
        }
        if (hasLegacyTeam) {
            browser.localStorage.setItem(LEGACY_TEAM, "2");
        }
        await makeMockServer();
        const scope = useUnboundTeamSearch();
        scope.captureOnlineOwner();
        scope.expectOnlineOwnerBinding();
        const requests = [];
        onRpc("/*", (request) => {
            const path = new URL(request.url).pathname;
            if (path.startsWith("/crm/offline/") || path.includes("get_team_switcher_data")) {
                requests.push(path);
            }
        });
        const grouped = [];
        onRpc("crm.lead", GROUPED_READ, ({ kwargs }) => {
            grouped.push({ domain: kwargs.domain, context: kwargs.context });
        });
        await mountWithCleanup(WebClient);
        await getService("action").doAction(ACTION);
        expect(scope.getBoundOfflineOwner()).toBe(null);
        expect(idle.size).toBeGreaterThan(0);
        expect(".o_cp_team_switcher").toHaveText("All Teams");
        expect(grouped).toHaveLength(1);
        expect(grouped[0].domain).toEqual([]);
        expect(grouped[0].context.default_team_id).toBe(undefined);
        expect(requests).toEqual(["/web/dataset/call_kw/crm.team/get_team_switcher_data"]);

        const owner = await scope.registerOnlineOwner();
        expect(Boolean(owner)).toBe(canBind);
        expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe(canBind ? null : "2");
        await animationFrame();
        expect(".o_cp_team_switcher").toHaveText("All Teams");
        expect(grouped).toHaveLength(1);
    });
}

async function mountExpiryWebClient(scope) {
    const name = "@web/start";
    const ModuleLoader = Object.getPrototypeOf(odoo.loader.constructor);
    const loader = new ModuleLoader();
    loader.modules = new Map(odoo.loader.modules);
    loader.modules.set("@web/core/offline/offline_scope", scope);
    loader.modules.set("@web/env", {
        async mountComponent(Client, target) {
            const root = await mountWithCleanup(Client, { target });
            return { app: getTestApp(), root };
        },
    });

    const frame = document.createElement("iframe");
    frame.hidden = true;
    getFixture().appendChild(frame);
    after(() => frame.remove());
    const page = frame.contentDocument;
    frame.contentWindow.odoo = {
        loader,
        define(moduleName, dependencies, factory) {
            if (moduleName === name) {
                loader.define(moduleName, dependencies, factory, true);
            }
        },
    };
    await loadBundle("web.assets_web", { css: false, targetDoc: page });
    if (!loader.factories.has(name)) {
        throw new Error(`web.assets_web did not register ${name}`);
    }
    after(() => setRPCCache(null));
    const { mountWebClient } = loader.startModule(name);
    const { app } = await mountWebClient(WebClient, null);
    return { app, page };
}

async function setupExpiryPage() {
    const { loader } = odoo;
    const scopeModule = "@web/core/offline/offline_scope";
    const journalModule = "@web/core/offline/offline_journal";
    const journalApi = loader.require(journalModule);
    const indexedDB = Reflect.get(globals, "indexedDB", window);
    const dbName = `hoot-crm-expiry-${browser.crypto.randomUUID()}`;
    const scopeBrowser = new Proxy(browser, {
        get(target, key) {
            if (key === "location") {
                return mockLocation;
            }
            if (key === "BroadcastChannel") {
                return undefined;
            }
            const value = Reflect.get(target, key, target);
            return ["addEventListener", "removeEventListener"].includes(key)
                ? value.bind(target)
                : value;
        },
    });
    const originalModules = loader.modules;
    loader.modules = new Map(originalModules);
    let rpc;
    let scope;
    let OfflinePlugin;
    let crmOfflineService;
    try {
        loader.modules.set("@web/core/registry", { registry: new Registry() });
        loader.modules.set("@web/core/services", { services: new Resource() });
        loader.modules.set("@web/core/browser/browser", {
            browser: scopeBrowser,
            location: mockLocation,
        });
        loader.modules.set(journalModule, {
            ...journalApi,
            openOfflineJournal(options) {
                const open = indexedDB.open;
                indexedDB.open = (_name, ...args) => open.call(indexedDB, dbName, ...args);
                try {
                    return journalApi.openOfflineJournal(options);
                } finally {
                    indexedDB.open = open;
                }
            },
        });
        ({ rpc } = loader.startModule("@web/core/network/rpc"));
        scope = loader.startModule(scopeModule);
        ({ OfflinePlugin } = loader.startModule("@web/core/offline/offline_plugin"));
        loader.startModule("@crm/offline/crm_offline_store");
        ({ crmOfflineService } = loader.startModule("@crm/offline/crm_offline_service"));
    } finally {
        loader.modules = originalModules;
    }
    OfflinePlugin.id = "SearchExpiryOfflinePlugin";
    services.add(OfflinePlugin);
    after(() => services.delete(OfflinePlugin));
    mockService("crm_offline", (env, dependencies) => {
        const crm = crmOfflineService.start(env, dependencies);
        patchWithCleanup(crm, { isPhoneOrApp: () => false });
        return crm;
    });

    await makeMockServer();
    const owner = await scope.registerOnlineOwner();
    const journal = await scope.getOfflineJournal();
    after(async () => {
        journal?.close();
        await new Promise((resolve, reject) => {
            const request = indexedDB.deleteDatabase(dbName);
            request.onsuccess = resolve;
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error("The expiry test database is still open"));
        });
    });
    const { app, page } = await mountExpiryWebClient(scope);
    const crm = getService("crm_offline");
    await crm.initialization;
    await getService("action").doAction(useTestClientAction());
    return { app, page, crm, journal, owner, rpc, scope };
}

for (const resumeNotice of [false, true]) {
    test(`An expired owner leaves a non-CRM screen ${
        resumeNotice ? "with" : "without"
    } a recovery notice`, async () => {
        const endpoint = "/web/session/get_session_info";
        const { app, page, crm, journal, owner, rpc, scope } = await setupExpiryPage();
        onRpc(endpoint, () => {
            throw makeServerError({
                code: 100,
                errorName: "odoo.http.session.SessionExpiredException",
                message: "Session expired",
            });
        });
        if (resumeNotice) {
            await scope.prepareQueueKey("03".repeat(32));
            await journal.intake(owner, { value: { name: "Private draft" } }, { assured: true });
        }
        const ended = Promise.withResolvers();
        after(scope.registerLocalOwnerEnd(ended.resolve));
        const login = Promise.withResolvers();
        patchWithCleanup(mockLocation, { assign: login.resolve });
        expect(crm.ownerActive).toBe(true);
        expect(crm.isCrmAction()).toBe(false);
        expect(page.querySelectorAll(".test_client_action")).toHaveLength(1);

        await expect(rpc(endpoint, {}, { silent: true })).rejects.toThrow("Session expired");
        expect(await ended.promise).toBe("session_expired");
        const recovery = await waitUntil(() => page.querySelector("main h1"));
        expect(app.destroyed).toBe(true);
        expect(page.querySelector(".test_client_action")).toBe(null);
        expect(recovery).toHaveText("Odoo is locked in this tab.");
        const url = new URL(await login.promise, mockLocation.origin);
        expect(await journal.getOwnerEnd(owner.epoch)).toBe("signed_out");
        expect(await journal.getActiveOwner()).toBe(null);
        expect(crm.getStatus()).toMatchObject({ ownerActive: false, pending: 0 });
        expect(await journal.getOwnerEndNotice(owner.epoch)).toBe(resumeNotice);
        expect(url.pathname).toBe("/web/login");
        expect([...url.searchParams].sort()).toEqual(
            resumeNotice
                ? [
                      ["db", owner.db],
                      ["message", "Sign in again to send your changes"],
                  ]
                : []
        );
    });
}

const pipelinePrimingModels = ["crm.stage", "crm.lost.reason", "res.users"];

function waitForPipelinePriming(crm) {
    return waitUntil(
        () =>
            ["stages", "lostReasons", "salespeople"].every((list) =>
                Array.isArray(crm.state.lists[list])
            ),
        {
            message: "The phone Pipeline did not save all three priming lists",
        }
    );
}

for (const outcome of [
    "access retirement",
    "an unverified readiness check",
    "a cache clear during readiness",
]) {
    test(`The first online pipeline dispatches once after ${outcome}`, async () => {
        const verified = outcome !== "an unverified readiness check";
        const clearDuringCheck = outcome === "a cache clear during readiness";
        const { crm, requests } = await setupPipeline({ withDisk: true });
        const action = getService("action");
        const state = router.urlToState(new URL(PATH, browser.location.origin));
        patchWithCleanup(router, {
            get current() {
                return state;
            },
        });
        patchWithCleanup(crm, { isPhoneOrApp: () => true });
        after(crm.deferInitialPipelineRoute());

        const checks = [];
        patchWithCleanup(crm.offline, {
            revalidateKeyed() {
                const check = super.revalidateKeyed(...arguments);
                checks.push(check);
                return check;
            },
        });
        const ready = "/crm/offline/ready";
        const scope = "/web/session/get_session_info";
        const { db, uid } = crm.owner;
        const registryHash = session.registry_hash;
        const companies = user.context.allowed_company_ids;
        onRpc(scope, () => {
            expect.step(scope);
            return {
                db,
                uid,
                is_internal_user: true,
                registry_hash: registryHash,
                user_companies: {
                    current_company: companies[0],
                    allowed_companies: Object.fromEntries(companies.map((id) => [id, {}])),
                },
            };
        });
        let initialDispatch = true;
        for (const metadata of [PIPELINE_ACTION_URL, PIPELINE_VIEWS_URL]) {
            onRpc(metadata, () => {
                if (initialDispatch) {
                    expect.step(metadata);
                }
            });
        }
        let readinessRequests = 0;
        const readinessReply = Promise.withResolvers();
        after(async () => {
            readinessReply.resolve();
            await Promise.allSettled(checks);
        });
        onRpc(ready, async (request) => {
            const { params } = await request.json();
            expect(params).toEqual({ owner: `${db}:${uid}` });
            expect.step(ready);
            readinessRequests++;
            await readinessReply.promise;
            return verified ? guardReadiness(registryHash, "a7".repeat(32)) : {};
        });
        const priming = [];
        onRpc(pipelinePrimingModels, "search_read", ({ model }) => {
            priming.push(model);
            return [];
        });
        const loaded = action.loadState();
        const readRevision = crm.state.readRevision;
        const checked = crm.offline.revalidateKeyed(CRM_OFFLINE_HANDLER, { onlineBoot: true });
        await waitUntil(() => readinessRequests === 1);
        expect.verifySteps([scope, ready]);
        expect(requests.some(({ method }) => method === GROUPED_READ)).toBe(false);
        if (clearDuringCheck) {
            rpcBus.trigger("CLEAR-CACHES");
            await crm.historyClear;
            await waitUntil(() => readinessRequests === 2);
            expect.verifySteps([scope, ready]);
            expect(requests.some(({ method }) => method === GROUPED_READ)).toBe(false);
        }
        readinessReply.resolve();
        await checked;
        if (clearDuringCheck) {
            await checks[1];
        }

        expect(await loaded).toBe(true);
        await animationFrame();
        expect(checks).toHaveLength(clearDuringCheck ? 2 : 1);
        expect.verifySteps([PIPELINE_ACTION_URL, PIPELINE_VIEWS_URL]);
        initialDispatch = false;
        expect(crm.state.readRevision > readRevision).toBe(verified);
        expect(crm.requiresNetworkRead()).toBe(!verified);
        expect(action.currentController.action.xml_id).toBe(PIPELINE);
        expect(requests.some(({ method }) => method === GROUPED_READ)).toBe(true);
        expect(getKanbanRecordTexts()).toHaveLength(2);
        expect(".o_crm_offline_helper").toHaveCount(0);

        if (!verified) {
            expect(crm.state.savedScopeBlocked).toBe(true);
            expect(crm.getOfflineIntake()).toBe(null);

            browser.dispatchEvent(new Event("online"));
            expect(checks).toHaveLength(2);
            await checks[1];
            expect.verifySteps([scope, ready]);

            await action.doAction(2);
            await animationFrame();
            expect(checks).toHaveLength(3);
            await checks[2];
            expect.verifySteps([scope, ready]);
        } else {
            await waitForPipelinePriming(crm);
        }
        expect(priming.toSorted()).toEqual(verified ? pipelinePrimingModels.toSorted() : []);
    });
}

describe("First authenticated CRM route", () => {
    class FirstRouteStage extends models.Model {
        _name = "crm.stage";
        name = fields.Char();
        _records = [{ id: 1, name: "New" }];
    }

    class FirstRouteLead extends models.Model {
        _name = "crm.lead";
        name = fields.Char();
        stage_id = fields.Many2one({ relation: "crm.stage" });
        _records = [{ id: 1, name: "First opportunity", stage_id: 1 }];
        _views = {
            kanban: `<kanban js_class="crm_kanban" default_group_by="stage_id">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            search: "<search/>",
        };
    }

    class FirstRouteTeam extends models.Model {
        _name = "crm.team";

        get_team_switcher_data() {
            return { available: false, teams: [] };
        }
    }

    defineModels(
        { ...crmModels, CrmLead: FirstRouteLead, FirstRouteStage, FirstRouteTeam },
        { mode: "replace" }
    );
    defineActions(
        [
            {
                id: 1,
                xml_id: PIPELINE,
                path: "crm",
                name: "Pipeline",
                res_model: "crm.lead",
                context: { show_team_switcher: true },
                cache: true,
                mobile_view_mode: "kanban",
                views: [
                    [false, "kanban"],
                    [false, "search"],
                ],
            },
        ],
        { mode: "replace" }
    );

    test("The first phone Pipeline waits for the scope check that replaces the boot check", async () => {
        const crypto = Reflect.get(globals, "crypto", window);
        const factory = Reflect.get(globals, "indexedDB", window);
        patchWithCleanup(window, {
            get crypto() {
                return crypto;
            },
        });
        const prefix = `hoot-crm-route-${crypto.randomUUID()}-`;
        const stores = new Set(["offline_queue", "crm_offline"]);
        const connections = new Set();
        patchWithCleanup(factory, {
            open(name, ...args) {
                if (!stores.has(name)) {
                    return super.open(name, ...args);
                }
                const request = super.open(prefix + name, ...args);
                request.addEventListener("success", () => connections.add(request.result));
                return request;
            },
        });
        after(async () => {
            for (const connection of connections) {
                connection.close();
            }
            await Promise.all(
                [...stores].map(
                    (name) =>
                        new Promise((resolve, reject) => {
                            const request = factory.deleteDatabase(prefix + name);
                            request.onsuccess = resolve;
                            request.onerror = () => reject(request.error);
                        })
                )
            );
        });
        await resize({ width: 375, height: 667 });
        mockLocation.assign("/odoo/crm");
        await makeMockServer();
        const owner = await registerOnlineOwner();
        const cache = new RPCCache(
            prefix + "rpc",
            session.registry_hash,
            session.browser_cache_secret
        );
        setRPCCache(cache);
        after(() => {
            cache.retire();
            setRPCCache(null);
        });

        const workerReady = Promise.withResolvers();
        const workers = Object.assign(new EventTarget(), {
            controller: null,
            ready: workerReady.promise,
            register: () => workerReady.promise,
            getRegistrations: async () => [],
        });
        patchWithCleanup(browser.navigator, { serviceWorker: workers });
        patchWithCleanup(navigator, { serviceWorker: workers });
        const scopeChecks = Array.from({ length: 2 }, () => ({
            started: Promise.withResolvers(),
            reply: Promise.withResolvers(),
        }));
        const companies = user.context.allowed_company_ids;
        const registryHash = session.registry_hash;
        onRpc("/web/session/get_session_info", () => ({
            db: owner.db,
            uid: owner.uid,
            is_internal_user: true,
            registry_hash: registryHash,
            user_companies: {
                current_company: companies[0],
                allowed_companies: Object.fromEntries(companies.map((id) => [id, {}])),
            },
        }));
        let readyCount = 0;
        onRpc("/crm/offline/ready", async () => {
            const { started, reply } = scopeChecks[readyCount++];
            started.resolve();
            return reply.promise;
        });
        const report = {
            v: 1,
            ready: false,
            registry_hash: registryHash,
            access_signature: "a7".repeat(32),
            unsafe_paths: [],
            onchange_fields: [],
            wrap_key: "12".repeat(32),
        };
        const viewStarted = Promise.withResolvers();
        const viewReply = Promise.withResolvers();
        after(() => {
            for (const { reply } of scopeChecks) {
                reply.resolve(report);
            }
            viewReply.resolve();
        });
        onRpc(PIPELINE_ACTION_URL, () => expect.step("action"));
        onRpc(PIPELINE_VIEWS_URL, async () => {
            expect.step("views");
            viewStarted.resolve();
            await viewReply.promise;
        });
        onRpc("crm.team", "get_team_switcher_data", () => expect.step("teams"));
        onRpc("crm.lead", "web_read_group", () => expect.step("groups"));
        onRpc(pipelinePrimingModels, "search_read", () => []);

        let crm;
        const card = ".o_kanban_view .o_kanban_record:not(.o_kanban_ghost)";
        const priming = [];
        const recordPriming = ({
            detail: {
                data: { params },
            },
        }) => {
            if (params?.method === "search_read" && pipelinePrimingModels.includes(params.model)) {
                priming.push([
                    params.model,
                    crm?.canCapture(),
                    queryAllTexts(card).includes("First opportunity"),
                ]);
            }
        };
        rpcBus.addEventListener("RPC:REQUEST", recordPriming);
        after(() => rpcBus.removeEventListener("RPC:REQUEST", recordPriming));

        const renderCard = Promise.withResolvers();
        after(renderCard.resolve);
        patchWithCleanup(CrmKanbanRecord.prototype, {
            setup() {
                super.setup(...arguments);
                onWillStart(() => renderCard.promise);
            },
        });
        const routed = Promise.withResolvers();
        let nativeLoads = 0;
        mockService("action", {
            loadState() {
                nativeLoads++;
                return super.loadState(...arguments);
            },
        });
        class FirstRouteWebClient extends WebClient {
            loadRouterState() {
                return super.loadRouterState().then(() => routed.resolve(null), routed.resolve);
            }
        }
        await mountWithCleanup(FirstRouteWebClient);
        crm = getService("crm_offline");
        const captured = Promise.withResolvers();
        let primingStarted = false;
        patchWithCleanup(crm, {
            async recordPipelineRender() {
                const saved = await super.recordPipelineRender(...arguments);
                if (saved) {
                    captured.resolve();
                }
                return saved;
            },
            prime() {
                primingStarted = true;
                return super.prime(...arguments);
            },
        });
        await scopeChecks[0].started.promise;
        workerReady.resolve({
            scope: browser.location.origin + "/odoo",
            active: { state: "activated" },
        });
        await scopeChecks[1].started.promise;
        scopeChecks[0].reply.resolve(report);
        await crm.initialization;
        const loadsBeforeProof = nativeLoads;
        if (loadsBeforeProof) {
            await viewStarted.promise;
        }
        expect(priming).toEqual([]);
        const validated = Promise.withResolvers();
        crm.env.bus.addEventListener("CRM_OFFLINE:REVALIDATED", validated.resolve, { once: true });
        scopeChecks[1].reply.resolve(report);
        await validated.promise;
        await viewStarted.promise;
        expect(priming).toEqual([]);
        viewReply.resolve();
        await captured.promise;
        expect(primingStarted).toBe(false);
        renderCard.resolve();

        const error = await routed.promise;
        expect(error?.cause?.message ?? error?.message).toBe(undefined);
        expect(loadsBeforeProof).toBe(0);
        expect(nativeLoads).toBe(1);
        expect(readyCount).toBe(2);
        expect.verifySteps(["action", "views", "teams", "groups"]);
        await waitFor(card);
        expect(card).toHaveText("First opportunity");
        await waitForPipelinePriming(crm);
        expect(priming.toSorted()).toEqual(
            pipelinePrimingModels.toSorted().map((model) => [model, true, true])
        );
    });
});

for (const outcome of [
    "route changes",
    "owner disappears",
    "connection drops",
    "action read fails",
]) {
    test(`The deferred initial pipeline uses the native route only when current: ${outcome}`, async () => {
        const { crm } = await setupPipeline();
        const action = getService("action");
        let state = router.urlToState(new URL(PATH, browser.location.origin));
        patchWithCleanup(router, {
            get current() {
                return state;
            },
        });
        patchWithCleanup(crm, { isPhoneOrApp: () => true });
        patchWithCleanup(action, {
            loadState() {
                expect.step(crm.isDegraded() ? "offline" : "online");
                if (outcome === "action read fails") {
                    throw new ConnectionLostError(PIPELINE_ACTION_URL);
                }
                return true;
            },
        });
        after(crm.deferInitialPipelineRoute());
        const loaded = action.loadState();
        expect.verifySteps([]);
        if (outcome === "route changes") {
            state = router.urlToState(new URL("/odoo/other", browser.location.origin));
        } else if (outcome === "owner disappears") {
            crm.state.ownerActive = false;
        } else if (outcome === "connection drops") {
            crm.state.crmLost = true;
        }
        if (outcome !== "connection drops") {
            crm.finishInitialRoutePreflight();
        }
        if (outcome === "action read fails") {
            await expect(loaded).rejects.toThrow(ConnectionLostError);
            expect.verifySteps(["online"]);
        } else {
            expect(await loaded).toBe(true);
            expect.verifySteps(outcome === "connection drops" ? ["offline"] : []);
        }
    });
}

function mockShellResourceTiming() {
    const entries = [];
    patchWithCleanup(browser.performance, {
        getEntriesByType(type) {
            return type === "resource" ? entries : super.getEntriesByType(type);
        },
    });
    const { loader } = odoo;
    const scopeModule = "@web/core/offline/offline_scope";
    const scope = loader.require(scopeModule);
    const isolatedRegistry = new Registry();
    const mocks = new Map([
        [
            "@web/core/browser/browser",
            {
                browser: new Proxy(browser, {
                    get(target, key) {
                        if (key === "PerformanceObserver") {
                            return undefined;
                        }
                        const value = Reflect.get(target, key, target);
                        return ["addEventListener", "removeEventListener"].includes(key)
                            ? value.bind(target)
                            : value;
                    },
                }),
            },
        ],
        ["@web/core/registry", { registry: isolatedRegistry }],
        ["@web/core/services", { services: new Resource() }],
        ["@web/webclient/webclient", { WebClient: class {} }],
        [
            scopeModule,
            {
                ...scope,
                offlineHandlers: isolatedRegistry.category("offline_handlers"),
                registerPurge(...args) {
                    const unregister = scope.registerPurge(...args);
                    after(unregister);
                    return unregister;
                },
            },
        ],
    ]);
    const factory = loader.factories.get("@crm/offline/crm_offline_service");
    const { crmOfflineService } = factory.fn((name) => mocks.get(name) ?? loader.require(name));
    mockService("crm_offline", crmOfflineService.start);
    return entries;
}

for (const [last, delayedTable, uncontrolled] of [
    ["worker controller", PIPELINE_ACTION_URL],
    ["action cache write", PIPELINE_ACTION_URL],
    ["view cache write", "get_views"],
    ["pipeline cache write", GROUPED_READ],
    ["action cache write", PIPELINE_ACTION_URL, true],
]) {
    const state = uncontrolled ? " without a controller" : "";
    test(`An ordinary pipeline prepares its shell when the ${last} arrives last${state}`, async () => {
        const timing = mockShellResourceTiming();
        const scope = "/odoo";
        const ready = Promise.withResolvers();
        const workers = Object.assign(new EventTarget(), {
            controller: null,
            ready: ready.promise,
            register: async () => ({ scope, active: { state: "activated" } }),
            getRegistrations: async () => [],
        });
        patchWithCleanup(browser.navigator, { serviceWorker: workers });
        patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
        const h = await setupPipeline({ withDisk: true });
        const { crm, disk } = h;
        const { owner } = crm;
        const { registry_hash: registryHash } = session;
        const journal = await getOfflineJournal();
        const history = Reflect.get(globals, "history", window);
        const original = {
            state: history.state,
            url: Reflect.get(globals, "location", window).href,
        };
        after(() => history.replaceState(original.state, "", original.url));
        history.replaceState(original.state, "", PATH);
        mockLocation.assign(PATH);

        const delayedWrite = Promise.withResolvers();
        const committed = Promise.withResolvers();
        after(delayedWrite.resolve);
        patchWithCleanup(disk, {
            async write(table, key, value) {
                if (table === delayedTable) {
                    await delayedWrite.promise;
                }
                await super.write(table, key, value);
                if (table === delayedTable) {
                    committed.resolve();
                }
            },
        });
        let actionRequests = 0;
        onRpc(PIPELINE_ACTION_URL, () => {
            actionRequests++;
        });
        const checks = registry.category("offline_boot_checks");
        patchWithCleanup(checks, {
            get(key) {
                return ["web.menus", "web.translations"].includes(key)
                    ? () => true
                    : super.get(key);
            },
        });
        const asset = {
            url: `${browser.location.origin}/scripts/pipeline-boot.js`,
            kind: "script",
        };
        const generation = browser.crypto.randomUUID();
        const messages = [];
        const worker = {
            postMessage(message, [port] = []) {
                if (message.type !== "offline_owner") {
                    messages.push(message);
                }
                if (message.type === "offline_precache") {
                    port.postMessage({
                        type: "offline_precache_ack",
                        scope,
                        epoch: owner.epoch,
                        registryHash,
                        requestId: message.requestId,
                        ready: true,
                        generation,
                        previousGeneration: null,
                        resources: message.urls.toSorted(),
                    });
                    port.close();
                }
            },
        };
        const connect = () => {
            workers.controller = worker;
            workers.dispatchEvent(new Event("controllerchange"));
        };
        if (uncontrolled) {
            ready.resolve({ scope: browser.location.origin + scope, active: worker });
            await workers.ready;
            await crm.historyClear;
        } else if (last !== "worker controller") {
            connect();
        }
        await h.capture(() => h.open("kanban", {}, "crm"));
        await waitUntil(() => crm.pipelineShell);
        if (last === "worker controller") {
            delayedWrite.resolve();
            await committed.promise;
        } else {
            await waitUntil(() => crm.shellCapture);
        }
        expect(messages).toEqual([]);
        expect(crm.bootAssets).toBe(undefined);

        timing.push({ name: asset.url, initiatorType: "script" });
        if (last === "worker controller") {
            connect();
        } else {
            delayedWrite.resolve();
        }
        await waitUntil(() => messages.some(({ type }) => type === "offline_precache_settled"));
        expect(messages.map(({ type }) => type)).toEqual([
            "offline_session",
            "offline_precache",
            "offline_precache_settled",
        ]);
        expect(messages[1].assets).toInclude(asset);
        expect(await journal.getBootReadiness(scope, owner.epoch)).toMatchObject({
            generation,
            registryHash,
            resources: messages[1].urls.toSorted(),
        });
        expect(workers.controller).toBe(uncontrolled ? null : worker);
        expect(actionRequests).toBe(1);
    });
}

for (const scenario of ["pipeline", "assets", "generation", "bookmark", "disk"]) {
    test(`Shell readiness after changing the ${scenario}`, async () => {
        const h = await setupPipeline({ withDisk: true });
        const { crm, store, disk } = h;
        const { owner } = crm;
        const { registry_hash: registryHash } = session;
        const captures = [];
        const prepareShell = crm.prepareShell.bind(crm);
        patchWithCleanup(crm, {
            prepareShell(shell) {
                captures.push(shell);
            },
        });
        const first = await h.capture(() => h.open("kanban"));
        const initial = await waitUntil(() =>
            captures.find(({ pipeline }) => pipeline.teamId === first.teamId)
        );
        const action = await waitForMountedPipelineAction(first);
        const readKey = await getReadKey();
        const readCommittedProof = async (pipeline, data, previous) => {
            const references = crm.pipelineBootReferences(pipeline, previous, action);
            const {
                actions: [actionRead],
                views: [viewRead],
            } = references;
            if (!actionRead || !viewRead) {
                throw new Error("The mounted pipeline has no action or view disk reference");
            }
            await h.waitForSavedDiskData([actionRead, viewRead, ...data]);
            const proof = await readBootProof(
                crm,
                pipeline,
                data,
                references,
                registryHash,
                readKey
            );
            if (!proof) {
                throw new Error("The captured pipeline has no committed boot proof");
            }
            return proof;
        };
        const initialProof = await readCommittedProof(first, initial.data, null);
        const initialInputs = initialProof.inputs;
        const next = await h.capture(
            () => selectTeam("South"),
            ({ teamId }) => teamId === 2
        );
        const capture = await waitUntil(() =>
            captures.findLast(
                (shell) => shell === crm.pipelineShell && shell.pipeline.teamId === next.teamId
            )
        );
        const proof = await readCommittedProof(next, capture.data, initialProof);
        const { inputs } = proof;
        expect(inputs.data).not.toEqual(initialInputs.data);

        const history = Reflect.get(globals, "history", window);
        const original = {
            state: history.state,
            url: Reflect.get(globals, "location", window).href,
        };
        after(() => history.replaceState(original.state, "", original.url));
        history.replaceState(null, "", PATH);
        mockLocation.assign(PATH);
        patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
        const scope = "/odoo";
        const { origin } = browser.location;
        const script = { url: `${origin}/scripts/boot.js`, kind: "script" };
        const font = { url: `${origin}/fonts/boot.woff2`, kind: "font" };
        patchWithCleanup(crm, { bootAssets: scenario === "assets" ? [font, script] : [script] });
        const journal = await getOfflineJournal();
        const generation = browser.crypto.randomUUID();
        const successor = browser.crypto.randomUUID();
        const ready = {
            scope,
            epoch: owner.epoch,
            generation,
            resources: [script.url],
            registryHash,
        };
        const newReady = { ...ready, generation: successor };
        expect(await journal.setBootReady(owner, scope, ready, null)).toBe(true);
        expect(await store.saveReadiness({ ...ready, ...initialProof })).toBe(true);
        const checks = registry.category("offline_boot_checks");
        patchWithCleanup(checks, {
            get(key, ...args) {
                return ["web.menus", "web.translations"].includes(key)
                    ? () => true
                    : super.get(key, ...args);
            },
        });
        const messages = [];
        const workers = Object.assign(new EventTarget(), {
            controller: {
                scriptURL: `${origin}/web/service-worker.js`,
                async postMessage(message, [port] = []) {
                    messages.push(message);
                    if (!port) {
                        return;
                    }
                    const verifying = Boolean(message.generation);
                    if (verifying && scenario === "generation") {
                        await journal.setBootReady(owner, scope, newReady, generation);
                    } else if (verifying && scenario === "bookmark") {
                        await store.savePipeline(first, { savedAt: next.savedAt + 1 });
                    } else if (verifying && scenario === "disk") {
                        const [{ table, key }] = inputs.data.filter(
                            ({ key }) =>
                                !initialInputs.data.some((reference) => reference.key === key)
                        );
                        await disk.delete(table, key);
                    }
                    port.postMessage({
                        type: "offline_precache_ack",
                        scope,
                        epoch: owner.epoch,
                        registryHash,
                        requestId: message.requestId,
                        ready: !verifying || scenario !== "assets",
                        generation: verifying ? generation : successor,
                        previousGeneration: generation,
                        resources: verifying
                            ? ready.resources
                            : crm.bootAssets.map(({ url }) => url),
                    });
                    port.close();
                },
            },
            getRegistrations: async () => [],
        });
        patchWithCleanup(browser.navigator, { serviceWorker: workers });

        patchWithCleanup(crm, { prepareShell });
        if (scenario === "pipeline") {
            const commit = Promise.withResolvers();
            const waiting = Promise.withResolvers();
            after(() => commit.resolve());
            const [firstRead, ...rest] = capture.data;
            capture.data = [
                {
                    ...firstRead,
                    committed() {
                        waiting.resolve();
                        return commit.promise;
                    },
                },
                ...rest,
            ];
            const pending = crm.prepareShell(capture);
            await Promise.race([waiting.promise, pending]);
            expect(messages).toEqual([]);
            expect((await store.getReadiness(ready)).inputs).toEqual(initialInputs);
            commit.resolve(await firstRead.committed?.());
            await pending;
            expect((await store.getReadiness(ready)).inputs).toEqual(inputs);
            let writes = 0;
            patchWithCleanup(store, {
                saveReadiness(...args) {
                    writes++;
                    return super.saveReadiness(...args);
                },
            });
            await crm.prepareShell(capture);
            expect(writes).toBe(0);
        } else {
            await crm.prepareShell(capture);
        }
        expect(
            messages
                .filter(({ type }) => type === "offline_precache")
                .map((message) => message.generation)
        ).toEqual(scenario === "assets" ? [generation, undefined] : [generation]);
        const published = await journal.getBootReadiness(scope, owner.epoch);
        const changedGeneration = ["assets", "generation"].includes(scenario);
        expect(published.generation).toBe(changedGeneration ? successor : generation);
        if (scenario === "assets") {
            expect(
                messages.find(
                    (message) => message.type === "offline_precache" && !message.generation
                ).assets
            ).toEqual([font, script]);
            expect((await store.getReadiness({ ...published, scope })).inputs).toEqual(inputs);
            expect(await store.getReadiness(ready)).toBe(undefined);
        } else if (scenario !== "pipeline") {
            expect((await store.getReadiness(ready)).inputs).toEqual(initialInputs);
            expect(await store.getReadiness(newReady)).toBe(undefined);
        }
    });
}

test("CRM includes declared boot assets without Resource Timing", () => {
    const { head } = document.implementation.createHTMLDocument();
    const origin = browser.location.origin;
    head.innerHTML = `
        <link rel="Shortcut ICON" href="${origin}/branding/favicon.ico">
        <link href="${origin}/branding/touch.png" rel="apple-touch-icon">
        <link rel="preload" as="font" href="${origin}/fonts/boot.woff2">
        <link rel="preload" as="style" href="${origin}/theme/boot.css">
        <link rel="modulepreload" href="${origin}/scripts/boot.js">
        <link rel="preload" as="fetch" href="${origin}/data.json">
        <link rel="modulepreload" as="worker" href="${origin}/scripts/optional.js">
        <link rel="prefetch" as="image" href="${origin}/branding/optional.png">
        <link rel="icon" href="https://other.example.test/favicon.ico">
        <link rel="preload" as="image" href="blob:${origin}/image">
        <link rel="preload" as="image" href="${origin}/web/image/res.partner/1/avatar_128">
        <link rel="preload" as="script" href="${origin}/web/assets/1/web.assets_backend_lazy.min.js">
        <link rel="icon" href="">
    `;
    expect(getCrmBootResources(head, new Map())).toEqual([
        { url: `${origin}/branding/favicon.ico`, kind: "image" },
        { url: `${origin}/branding/touch.png`, kind: "image" },
        { url: `${origin}/fonts/boot.woff2`, kind: "font" },
        { url: `${origin}/scripts/boot.js`, kind: "script" },
        { url: `${origin}/theme/boot.css`, kind: "style" },
    ]);
    expect(getCrmBootResources(head, new Map([[`${origin}/icons/css.svg`, "css"]]))).toInclude({
        url: `${origin}/icons/css.svg`,
        kind: "css",
    });
});

for (const transition of ["page sign-out", "worker sign-out", "replacement"]) {
    test.tags("desktop");
    test(`Fence the legacy team preference on ${transition}`, async () => {
        isolateReadDatabases();
        const obsoleteKey = "crm.switcher_team_owner";
        const journal = await openOfflineJournal({ beforeOwnerTransition: clearCrmTeamSelection });
        const { owner } = await journal.activateOwner({ db: "crm", uid: 1 });
        browser.localStorage.setItem(LEGACY_TEAM, "{");
        browser.localStorage.setItem(obsoleteKey, "{");

        const expectCleared = () => {
            expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe(null);
            expect(browser.localStorage.getItem(obsoleteKey)).toBe(null);
        };
        if (transition === "page sign-out") {
            expect(await journal.endOwner(owner.epoch, "logout_pending")).toBe(true);
            expectCleared();
        } else if (transition === "worker sign-out") {
            const workerJournal = await openOfflineJournal();
            expect(await workerJournal.endOwner(owner.epoch, "signed_out")).toBe(true);
            expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe("{");
            await journal.withEndedOwner(owner, clearCrmTeamSelection);
            expectCleared();
        }
        const { owner: successor } = await journal.activateOwner({
            db: owner.db,
            uid: owner.uid + Number(transition === "replacement"),
        });
        expect(successor.epoch).not.toBe(owner.epoch);
        await journal.withOwner(successor, expectCleared);
        await journal.withOwner(successor, () => browser.localStorage.setItem(LEGACY_TEAM, "1"));
        await expect(journal.withOwner(owner, clearCrmTeamSelection)).rejects.toThrow();
        await journal.withEndedOwner(owner, clearCrmTeamSelection);
        expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe("1");
    });
}

describeViewFixture("Kanban first mount", () => {
    class Lead extends models.Model {
        _name = "crm.lead";

        name = fields.Char();
        stage_id = fields.Many2one({ relation: "crm.stage" });

        _records = [
            { id: 1, name: "First opportunity", stage_id: 1 },
            { id: 2, name: "Second opportunity", stage_id: 1 },
        ];
    }

    class Stage extends models.Model {
        _name = "crm.stage";

        name = fields.Char();

        _records = [{ id: 1, name: "New" }];
    }

    defineMailModels();
    defineModels([Lead, Stage]);

    const SEARCH = ".o_control_panel input.o_searchview_input";
    const CARD = ".o_kanban_record";

    for (const replyDuringRender of [false, true]) {
        test.tags("desktop");
        test(`CRM sets up cards like stock Kanban with a ${
            replyDuringRender ? "fast" : "held"
        } reply`, async () => {
            let reply;
            let setups;
            let focusedAtSetup;
            onRpc("crm.lead", "web_read_group", async ({ parent }) => {
                await reply.promise;
                return parent();
            });
            patchWithCleanup(KanbanRecord.prototype, {
                setup() {
                    setups++;
                    focusedAtSetup &&= Boolean(document.activeElement?.matches(SEARCH));
                    super.setup();
                },
            });
            let releaseDuringRender;
            patchWithCleanup(SearchBar.prototype, {
                setup() {
                    super.setup();
                    onWillRender(() => releaseDuringRender?.());
                },
            });

            async function measure(jsClass) {
                reply = Promise.withResolvers();
                after(reply.resolve);
                releaseDuringRender = replyDuringRender ? reply.resolve : undefined;
                setups = 0;
                focusedAtSetup = true;
                await mountView({
                    type: "kanban",
                    resModel: "crm.lead",
                    groupBy: ["stage_id"],
                    config: { actionXmlId: "crm.crm_lead_action_pipeline", cache: true },
                    jsClass,
                    arch: `<kanban sample="1"><templates>
                    <t t-name="card"><field name="name"/></t>
                </templates></kanban>`,
                    searchViewArch: `<search><field name="name"/></search>`,
                });
                expect(SEARCH).toBeFocused();
                if (!replyDuringRender) {
                    expect(CARD).toHaveCount(0);
                    expect(setups).toBe(0);
                    reply.resolve();
                }
                await waitFor(`${CARD}:text(Second opportunity)`);
                expect(CARD).toHaveCount(2);
                expect(SEARCH).toBeFocused();
                destroyApp();
                return { setups, focusedAtSetup };
            }

            const stock = await measure();
            expect(stock.setups).toBe(2);
            expect(await measure("crm_kanban")).toEqual(stock);
        });
    }
});

describeViewFixture("Kanban render parity", () => {
    class Lead extends models.Model {
        _name = "crm.lead";

        name = fields.Char();
        stage_id = fields.Many2one({ relation: "crm.stage" });
        activity_state = fields.Selection({ selection: [["planned", "Planned"]] });

        _records = [
            { id: 1, name: "Match North", stage_id: 1, activity_state: "planned" },
            { id: 2, name: "Match South", stage_id: 2, activity_state: "planned" },
            { id: 3, name: "Other", stage_id: 2, activity_state: "planned" },
        ];
    }

    class Stage extends models.Model {
        _name = "crm.stage";

        name = fields.Char();

        _records = [
            { id: 1, name: "New" },
            { id: 2, name: "Qualified" },
        ];
    }

    defineMailModels();
    defineModels([Lead, Stage]);

    test.tags("desktop");
    test("the online CRM board sets up no more cards than stock on load or search", async () => {
        let setups = 0;
        patchWithCleanup(KanbanRecord.prototype, {
            setup() {
                setups++;
                super.setup();
            },
        });

        const measure = async (jsClass) => {
            setups = 0;
            await mountView({
                type: "kanban",
                resModel: "crm.lead",
                groupBy: ["stage_id"],
                config: { cache: true },
                jsClass,
                arch: `<kanban sample="1">
                <progressbar field="activity_state" colors='{"planned": "success"}'/>
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
                searchViewArch: `<search><field name="name"/></search>`,
            });
            await waitFor(".o_kanban_record:text(Other)");
            expect(getService("crm_offline").isDegraded()).toBe(false);
            expect(queryAllTexts(".o_kanban_record")).toEqual([
                "Match North",
                "Match South",
                "Other",
            ]);
            const load = setups;

            setups = 0;
            await editSearch("Match");
            await validateSearch();
            await waitUntil(() => queryAllTexts(".o_kanban_record").length === 2);
            expect(queryAllTexts(".o_kanban_record")).toEqual(["Match North", "Match South"]);
            const search = setups;
            destroyApp();
            return { load, search };
        };

        const stock = await measure();
        expect(stock.load).toBeGreaterThan(0);
        expect(stock.search).toBeGreaterThan(0);
        expect(await measure("crm_kanban")).toEqual(stock);
    });
});

describeViewFixture("List render parity", () => {
    class Lead extends models.Model {
        _name = "crm.lead";
        active = fields.Boolean({ default: true });
        name = fields.Char();
        priority = fields.Selection({
            selection: [
                ["0", "Low"],
                ["1", "High"],
            ],
        });
        _records = [
            { id: 1, name: "First", priority: "0" },
            { id: 2, name: "Second", priority: "1" },
        ];
        _views = {
            "list,1": '<list><field name="name"/><field name="priority" widget="priority"/></list>',
            "list,2":
                '<list js_class="crm_list"><field name="name"/><field name="priority" widget="priority"/></list>',
            search: "<search/>",
        };
    }

    defineModels({ ...crmModels, CrmLead: Lead });
    defineActions(
        [1, 2].map((id) => ({
            id,
            name: "Leads",
            cache: true,
            res_model: "crm.lead",
            views: [[id, "list"]],
        }))
    );

    describe.current.tags("desktop");

    function countListRenders() {
        let counts;
        const reset = () => (counts = { lists: 0, rows: 0, fields: 0 });
        reset();
        patchWithCleanup(ListRenderer.prototype, {
            setup() {
                super.setup(...arguments);
                onWillRender(() => counts.lists++);
            },
            getRowClass() {
                counts.rows++;
                return super.getRowClass(...arguments);
            },
        });
        patchWithCleanup(Field.prototype, {
            get classNames() {
                counts.fields++;
                return super.classNames;
            },
        });
        return reset;
    }

    async function mountHealthyDesktop() {
        const cache = new RPCCache(
            "crm_list_render",
            session.registry_hash,
            session.browser_cache_secret
        );
        setRPCCache(cache);
        after(() => {
            cache.retire();
            setRPCCache(null);
        });
        const webClient = await mountWithCleanup(WebClient);
        const crmOffline = getService("crm_offline");
        expect(crmOffline.isDegraded()).toBe(false);
        expect(crmOffline.isPhoneOrApp()).toBe(false);
        return webClient;
    }

    test("Healthy CRM list matches stock list render counts on load and archive", async () => {
        const reset = countListRenders();
        const webClient = await mountHealthyDesktop();
        const measure = async (actionId) => {
            const load = reset();
            await getService("action").doAction(actionId, { clearBreadcrumbs: true });
            await waitFor(".o_data_row:nth-child(2)");
            await waitUntilIdle(webClient);
            expect(".o_data_row").toHaveCount(2);
            await contains(".o_data_row:first-child .o_list_record_selector input").click();
            await contains(".o_cp_action_menus .dropdown-toggle").click();
            await contains(".o-dropdown--menu .o_menu_item:contains(Archive)").click();
            const archive = reset();
            await contains(".modal .modal-footer .btn-primary").click();
            await waitUntil(() => document.querySelectorAll(".o_data_row").length === 1);
            await waitUntilIdle(webClient);
            expect(".o_data_row").toHaveText("Second");
            return { load, archive };
        };
        const stock = await measure(1);
        MockServer.env["crm.lead"].write([1], { active: true });
        const crm = await measure(2);
        for (const step of ["load", "archive"]) {
            for (const count of Object.values(stock[step])) {
                expect(count).toBeGreaterThan(0);
            }
            expect(crm[step]).toEqual(stock[step], { message: step });
        }
    });

    test("Network confirmation without changed rows does not redraw a healthy CRM list", async () => {
        const reset = countListRenders();
        let confirm;
        const preview = { source: "ram", savedAt: Date.now() };
        patchWithCleanup(crmListView.Model.prototype, {
            publishRoot(token, source = token.attempt?.initial) {
                if (source?.source === "network") {
                    confirm = () => {
                        super.publishRoot(token, source);
                        return this.crmRendered.source;
                    };
                    return super.publishRoot(token, preview);
                }
                return super.publishRoot(token, source);
            },
        });
        const webClient = await mountHealthyDesktop();
        await getService("action").doAction(2, { clearBreadcrumbs: true });
        await waitFor(".o_data_row:nth-child(2)");
        await waitUntil(() => Boolean(confirm));
        await waitUntilIdle(webClient);
        const refresh = reset();
        expect(confirm()).toMatchObject({ source: "network" });
        await microTick();
        await waitUntilIdle(webClient);
        expect(refresh).toEqual({ lists: 0, rows: 0, fields: 0 });
    });
});

describeViewFixture("Pipeline paging and lead presentation", () => {
    const LEAD = "crm.lead";

    defineCrmModels();

    for (const source of ["network", "disk"]) {
        test.tags("desktop");
        test(`Related lists update the reactive parent of a ${source} card`, async () => {
            const model = Object.assign(Object.create(CrmKanbanModel.prototype), {
                env: {},
                orm: { isSample: false },
                crmOffline: {
                    state: { bootOffline: source === "disk" },
                    isPhoneOrApp: () => false,
                    isDegraded: () => source === "disk",
                },
                crmRootLoad: signal({ loadedSource: { source } }),
            });
            const record = new CrmKanbanModel.Record(
                model,
                {
                    resModel: LEAD,
                    resId: 1,
                    resIds: [1],
                    mode: "readonly",
                    context: {},
                    activeFields: { tag_ids: {} },
                    fields: { tag_ids: { type: "many2many", relation: "crm.tag" } },
                },
                { tag_ids: [] },
                { group: { id: "first-column" } }
            );
            patchWithCleanup(record, {
                _update(changes) {
                    expect(this).toBe(record);
                    expect(changes).toEqual({ tag_ids: [] });
                    this.dirty = true;
                },
            });
            after(effect(() => expect.step(record.dirty)));
            await record.data.tag_ids._onUpdate();
            expect.verifySteps([false, true]);
        });
    }

    function column(value, records, extra = {}) {
        return proxy({
            groupByField: { type: "many2one" },
            value,
            count: 12,
            ...extra,
            list: { records, offset: 4, limit: 8 },
            get records() {
                return this.list.records;
            },
        });
    }

    test("Pipeline capture reads nested pages in order without subscribing to the records", () => {
        const first = column(1, [{ resId: 9 }, { resId: false }, { resId: 4 }], {
            crmUnprojectedRecords: [{ resId: 9 }, { resId: 4 }, { resId: 8 }],
        });
        const folded = column(2, [{ resId: 6 }], { isFolded: true });
        const root = proxy({
            groups: [first, folded],
            config: { context: {}, orderBy: [], groupBy: ["stage_id"], domain: [] },
            offset: 0,
            limit: 2,
        });
        const model = Object.create(CrmKanbanModel.prototype);
        const token = { openingInfo: { expanded: true } };
        const stop = effect(() => expect.step(model._snapshotCrmPipeline(root, token).leadIds));
        after(stop);
        first.list.records.push({ resId: 11 });
        expect.verifySteps([[9, 4]]);
        const nested = column(3, [{ resId: 5 }, { resId: 3 }]);
        nested.list.groups = [
            column(4, [{ resId: 5 }], { isFolded: true }),
            column(5, [{ resId: 3 }]),
        ];
        root.groups.push(nested);
        const { extent, leadIds } = model._snapshotCrmPipeline(root, token);
        expect(leadIds).toEqual([9, 4, 11, 3]);
        expect(extent.openingInfo).toEqual(token.openingInfo);
        expect(
            extent.columns.map(({ loadedCount, offset, limit }) => [loadedCount, offset, limit])
        ).toEqual([
            [3, 4, 8],
            [1, 4, 8],
            [2, 4, 8],
        ]);
    });

    test("Pipeline capture writes only added and removed IndexedDB references", async () => {
        const nativeCrypto = Reflect.get(globals, "crypto", window);
        patchWithCleanup(window, {
            get crypto() {
                return nativeCrypto;
            },
        });
        const factory = window.indexedDB;
        const names = new Map();
        const suffix = nativeCrypto.randomUUID();
        patchWithCleanup(factory, {
            open(name, ...args) {
                if (!["offline_queue", "crm_offline"].includes(name)) {
                    return super.open(name, ...args);
                }
                const request = super.open(`${name}-${suffix}`, ...args);
                request.addEventListener("success", () => names.set(name, request.result));
                return request;
            },
        });
        after(async () => {
            await endOfflineOwner();
            for (const db of names.values()) {
                db.close();
                await new Promise((resolve, reject) => {
                    const request = factory.deleteDatabase(db.name);
                    request.onsuccess = resolve;
                    request.onerror = () => reject(request.error);
                });
            }
        });
        await makeMockServer();
        const owner = await registerOnlineOwner();
        const journal = await getOfflineJournal();
        const { revision } = await journal.getKeys(owner);
        await journal.updateKeys(
            owner,
            { readKey: await importReadKey("31".repeat(32)) },
            revision
        );
        const store = await openCrmOfflineStore({ owner, getCompanyIds: () => [1] });
        const ids = Array.from({ length: 35 }, (_, i) => i + 1);
        const board = { path: "/odoo/crm", viewType: "kanban", teamId: 1, leadIds: ids };
        expect(await store.savePipeline(board, { savedAt: 1 })).toBe(true);
        const decoder = new TextDecoder();
        patchWithCleanup(SubtleCrypto.prototype, {
            sign(algorithm, key, data) {
                if (algorithm === "HMAC") {
                    const [kind, , id] = JSON.parse(decoder.decode(data));
                    if (kind === "lead") {
                        expect.step(["lookup", id]);
                    }
                }
                return super.sign(algorithm, key, data);
            },
        });
        patchWithCleanup(IDBObjectStore.prototype, {
            put(row, ...args) {
                if (row.key?.at(-3) === "pipelineRef") {
                    expect.step("put");
                }
                return super.put(row, ...args);
            },
            delete(key) {
                if (Array.isArray(key) && key.at(-3) === "pipelineRef") {
                    expect.step("delete");
                }
                return super.delete(key);
            },
        });
        const reordered = { ...board, leadIds: ids.slice().reverse() };
        expect(await store.savePipeline(reordered, { savedAt: 2 })).toBe(true);
        expect.verifySteps([]);
        expect((await store.getPipeline(board)).leadIds).toEqual(reordered.leadIds);
        const paged = { ...board, leadIds: [...ids.slice(1), 36, 36] };
        expect(await store.savePipeline(paged, { savedAt: 3 })).toBe(true);
        expect.verifySteps([["lookup", 36], "put", ["lookup", 1], "delete"]);
        expect((await store.getRetainedLeadIds()).ids.sort((a, b) => a - b)).toEqual([
            ...ids.slice(1),
            36,
        ]);
        await store.invalidateLeads([1]);
        expect((await store.getPipeline(board)).leadIds).toEqual(paged.leadIds);
        await store.invalidateLeads([36]);
        expect(await store.getPipeline(board)).toBe(undefined);
        expect.verifySteps([
            ["lookup", 1],
            ["lookup", 36],
        ]);
    });

    test("Connected lead defers status setup and history templates until needed", async () => {
        const visible = signal(false);
        const history = signal(null);
        mockService("crm_offline", {
            getStatus: () => ({ visible: visible(), ownerActive: true, reason: "Saved data" }),
        });
        patchWithCleanup(CrmOfflineStatus.prototype, {
            setup() {
                expect.step("status setup");
                super.setup();
            },
        });
        patchWithCleanup(Chatter.prototype, { crmOfflineHistory: () => history() });
        const server = await makeMockServer();
        const [resId] = server.env[LEAD].create([{ name: "Harbor" }]);
        const app = await makeTestApp();
        patchWithCleanup(app, {
            getTemplate(name) {
                if (name === "crm.OfflineHistoryAges") {
                    expect.step("history ages");
                }
                return super.getTemplate(name);
            },
        });
        await mountView({
            type: "form",
            resModel: LEAD,
            resId,
            config: { cache: false },
            arch: `<form js_class="crm_form"><sheet><field name="name"/></sheet><chatter/></form>`,
        });
        await waitFor(".o-mail-Chatter-topbar");
        expect(".o_crm_offline_status").toHaveCount(0);
        expect.verifySteps([]);
        visible.set(true);
        await waitFor(".o_crm_offline_status");
        expect(".o_crm_offline_status").toHaveText("Saved data");
        expect.verifySteps(["status setup"]);
        visible.set(false);
        await waitForNone(".o_crm_offline_status");
        expect(".o_crm_offline_status").toHaveCount(0);
        visible.set(true);
        await waitFor(".o_crm_offline_status");
        expect(".o_crm_offline_status").toHaveText("Saved data");
        expect.verifySteps([]);
        history.set({ age: "Saved at 10:42" });
        await waitFor(".o_crm_offline_history_age");
        expect(".o_crm_offline_history_age").toHaveText("History: Saved at 10:42");
        expect.verifySteps(["history ages"]);
    });
});

describeViewFixture("In-page render parity", () => {
    class Lead extends models.Model {
        _name = "crm.lead";
        name = fields.Char();
        stage_id = fields.Many2one({ relation: "crm.stage" });
        activity_state = fields.Selection({
            selection: [
                ["planned", "Planned"],
                ["today", "Today"],
            ],
        });
        _records = [
            { id: 1, name: "First", stage_id: 1, activity_state: "planned" },
            { id: 2, name: "Second", stage_id: 1, activity_state: "today" },
        ];
    }

    class Stage extends models.Model {
        _name = "crm.stage";
        name = fields.Char();
        _records = [{ id: 1, name: "New" }];
    }

    defineMailModels();
    defineModels([Lead, Stage]);

    function mountBoard() {
        return mountView({
            type: "kanban",
            resModel: "crm.lead",
            groupBy: ["stage_id"],
            jsClass: "crm_kanban",
            arch: `<kanban>
            <progressbar field="activity_state" colors='{"planned": "success", "today": "warning"}'/>
            <templates><t t-name="card"><field name="name"/></t></templates>
        </kanban>`,
        });
    }

    test("Healthy cards share board state and skip offline work they do not display", async () => {
        const cardStates = new Map();
        let statusChecks = 0;
        let statusLookups = 0;
        let stageChecks = 0;
        let stageLookups = 0;
        let cardMarkers = 0;
        let progressRenders = 0;
        let progressChecks = 0;
        patchWithCleanup(CrmKanbanRecord.prototype, {
            cardState() {
                const state = super.cardState();
                cardStates.set(this.props.record.resId, state);
                statusChecks += Number(state.showStatus);
                stageChecks += Number(state.stageDrag);
                return state;
            },
            offlineStatus() {
                statusLookups++;
                return super.offlineStatus(...arguments);
            },
            usesStageDrag() {
                stageLookups++;
                return super.usesStageDrag(...arguments);
            },
            getCardOfflineAction() {
                cardMarkers++;
                return super.getCardOfflineAction(...arguments);
            },
        });
        patchWithCleanup(CrmColumnProgress.prototype, {
            setup() {
                super.setup(...arguments);
                onWillRender(() => progressRenders++);
            },
            get crmProgressFilterBlocked() {
                progressChecks++;
                return super.crmProgressFilterBlocked;
            },
        });
        await mountBoard();
        await waitFor(".o_column_progress .progress-bar[aria-valuenow='1']");
        const crm = getService("crm_offline");
        expect(crm.isDegraded()).toBe(false);
        expect(".o_kanban_record").toHaveCount(2);
        expect(cardStates.size).toBe(2);
        expect(cardStates.get(1)).toBe(cardStates.get(2));
        expect(statusLookups).toBe(statusChecks);
        expect(stageLookups).toBe(stageChecks);
        if (!crm.isPhoneOrApp()) {
            expect(statusLookups).toBe(0);
            expect(stageLookups).toBe(0);
        }
        expect(cardMarkers).toBe(0);
        expect(progressRenders).toBeGreaterThan(0);
        expect(progressChecks).toBe(progressRenders);
    });

    test("An already mounted card updates its offline marker with connectivity", async () => {
        patchWithCleanup(CrmKanbanRecord.prototype, {
            getCardOfflineAction() {
                return "connection_action";
            },
        });
        const probeStarted = Promise.withResolvers();
        const probeReply = Promise.withResolvers();
        after(() => probeReply.resolve({}));
        onRpc("/web/webclient/version_info", () => {
            probeStarted.resolve();
            return probeReply.promise;
        });
        const view = await mountBoard();
        const crm = getService("crm_offline");
        await crm.initialization;
        patchWithCleanup(crm, { isReadDegraded: () => false });
        const card = findComponent(
            view,
            (component) => component instanceof CrmKanbanRecord
        ).rootRef();
        expect(card).not.toHaveAttribute("data-crm-offline-action");
        crm.state.crmLost = true;
        await waitUntil(() => card.dataset.crmOfflineAction === "connection_action");
        expect(card).toHaveAttribute("data-crm-offline-action", "connection_action");

        crm.offline.setOffline(true);
        const reconnect = crm.offline.checkConnection();
        await probeStarted.promise;
        crm.state.crmLost = false;
        await microTick();
        expect(crm.offline.isOffline()).toBe(true);
        expect(crm.isDegraded()).toBe(true);
        expect(card).toHaveAttribute("data-crm-offline-action", "connection_action");

        probeReply.resolve({});
        await reconnect;
        await waitUntil(() => !crm.isDegraded() && !card.hasAttribute("data-crm-offline-action"));
        expect(card.isConnected).toBe(true);
        expect(card).not.toHaveAttribute("data-crm-offline-action");
    });

    test("An empty online journal does not inspect the board for overlays", async () => {
        let overlayLookups = 0;
        patchWithCleanup(CrmKanbanModel.prototype, {
            _getCrmOverlayRoot() {
                overlayLookups++;
                return super._getCrmOverlayRoot(...arguments);
            },
        });
        const view = await mountBoard();
        const { model } = findComponent(
            view,
            (component) => component.model instanceof CrmKanbanModel
        );
        expect(model.root.records).toHaveLength(2);
        expect(getService("crm_offline").state.entries).toHaveLength(0);
        await model.refreshCrmOverlays();
        expect(overlayLookups).toBe(0);
        await model.refreshCrmOverlays({ queuedMove: true });
        expect(overlayLookups).toBeGreaterThan(0);
    });

    test("View buttons read the CRM record only while their offline marker is needed", async () => {
        const degraded = signal(false);
        const record = { resModel: "crm.lead", context: {} };
        let recordLookups = 0;
        const crmFormController = {
            model: {
                get root() {
                    recordLookups++;
                    return record;
                },
            },
            crmHeaderMarker: () => ({ available: "won" }),
        };
        class FormButton extends Component {
            static components = { ViewButton };
            static template = xml`<ViewButton attrs="{}" clickParams="{name: 'action_set_won', type: 'object'}" record="this.record" string="'Won'"/>`;
            record = record;
            setup() {
                provideViewButtonHandler(() => expect.step("Executed the button"));
            }
        }
        await mountWithCleanup(FormButton, {
            componentEnv: { crmOffline: { isDegraded: degraded }, crmFormController },
        });
        const button = "button[name='action_set_won']";
        expect(button).not.toHaveAttribute("data-available-offline");
        expect(recordLookups).toBe(0);
        degraded.set(true);
        await waitFor(`${button}[data-available-offline='won']`);
        expect(button).toHaveAttribute("data-available-offline", "won");
        expect(recordLookups).toBe(1);
    });

    for (const release of ["idle", "saved read", "invalidated scope", "newer response"]) {
        test(`Root choice writes batch by relation until ${release}`, async () => {
            await mountBoard();
            const offline = getService(OfflinePlugin);
            const owner = { db: "crm", uid: 2, epoch: "crm-choices" };
            const capture = { owner, db: owner.db, uid: owner.uid, companies: [1], generation: 0 };
            const scope = { owner, generation: 0, table: "partner-choices", model: "res.partner" };
            const choices = [
                { id: 1, display_name: "Previous label" },
                { id: 1, display_name: "Current label" },
                { id: 2, display_name: "Another partner" },
                { id: 3, display_name: "Not authorized for capture" },
            ];
            const latest = { id: 1, display_name: "Edited label" };
            const authorized = [...choices.slice(0, 3), latest];
            const scheduled = new Map();
            let nextIdle = 0;
            patchWithCleanup(browser, {
                requestIdleCallback(callback) {
                    scheduled.set(++nextIdle, callback);
                    return nextIdle;
                },
                cancelIdleCallback(id) {
                    scheduled.delete(id);
                },
            });
            const generation = offline._readGeneration;
            const writes = [];
            patchWithCleanup(offline, {
                _ownerBackedReads: true,
                _choiceResults: new WeakMap(authorized.map((choice) => [choice, capture])),
                _readTable: () => scope.table,
                _matchesReadScope: () =>
                    offline._readGeneration === generation && !offline._destroyed,
                _isReadScopeCurrent: () => offline._readGeneration === generation,
                _getReadCrypto: () => ({}),
                async _writeMany2X(writeScope, rows) {
                    writes.push({ scope: writeScope, rows });
                },
            });
            offline.batchMany2XSearch(() => {
                for (const choice of choices) {
                    void offline.cacheMany2XSearch("res.partner", [choice]);
                }
            });
            expect(writes).toHaveLength(0);
            expect(scheduled.size).toBe(1);
            const batch = { scope, rows: choices.slice(1, 3) };
            if (release === "newer response") {
                await offline.cacheMany2XSearch("res.partner", [latest]);
                expect(scheduled.size).toBe(0);
                expect(writes).toEqual([batch, { scope, rows: [latest] }]);
                return;
            }
            if (release === "saved read") {
                await offline._readMany2X(scope, () => {
                    expect(writes).toHaveLength(1);
                    return [];
                });
                expect(scheduled.size).toBe(0);
            } else if (release === "invalidated scope") {
                offline.retireSavedReadState();
                expect(scheduled.size).toBe(0);
            } else {
                const [id, callback] = scheduled.entries().next().value;
                scheduled.delete(id);
                callback();
            }
            await waitUntil(() => !offline._many2XWrites.has(offline._many2XWriteKey(scope)));
            expect(writes).toEqual(release === "invalidated scope" ? [] : [batch]);
        });
    }

    for (const pending of [false, true]) {
        test(`The desktop drag guard does not subscribe to ${
            pending ? "pending" : "ordinary"
        } card data`, async () => {
            const record = { id: "datapoint_1" };
            const placeholder = { id: "local_create", crmPlaceholder: "local_create" };
            const root = proxy({
                records: [record, placeholder],
                model: {
                    crmOffline: {
                        isPhoneOrApp: () => false,
                        isDegraded: () => false,
                        pendingCreate: () => false,
                    },
                    orm: {},
                    notification: { add: () => expect.step("refused") },
                },
            });
            patchWithCleanup(RelationalModel.DynamicGroupList.prototype, {
                _moveRecords(ids) {
                    expect.step(ids);
                },
            });
            const ids = [pending ? placeholder.id : record.id];
            let move;
            const stop = effect(() => {
                move = CrmKanbanDynamicGroupList.prototype._moveRecords.call(
                    root,
                    ids,
                    null,
                    "target"
                );
            });
            try {
                await move;
                root.records.unshift({ id: "datapoint_2" });
                expect.verifySteps(pending ? ["refused"] : [ids]);
            } finally {
                stop();
            }
        });
    }

    for (const folded of [false, true]) {
        test(`The desktop drag fence ${folded ? "skips" : "finds"} a placeholder in a ${
            folded ? "folded" : "visible"
        } nested group`, async () => {
            const groupList = (groups) =>
                Object.assign(Object.create(RelationalModel.DynamicGroupList.prototype), {
                    groups,
                });
            const column = (list, isFolded = false) => ({
                isFolded,
                list,
                get records() {
                    return this.list.records;
                },
            });
            const placeholder = { id: "local_create", crmPlaceholder: "local_create" };
            const laterColumn = {
                isFolded: false,
                get list() {
                    expect.step("read later column");
                    return { records: [] };
                },
                get records() {
                    return this.list.records;
                },
            };
            const root = groupList([
                column(groupList([column({ records: [placeholder] }, folded)])),
                laterColumn,
            ]);
            root.model = {
                crmOffline: {
                    isPhoneOrApp: () => false,
                    isDegraded: () => false,
                    pendingCreate: () => false,
                },
                orm: {},
                notification: { add: () => expect.step("refused") },
            };
            patchWithCleanup(RelationalModel.DynamicGroupList.prototype, {
                _moveRecords() {
                    expect.step("stock move");
                },
            });
            await CrmKanbanDynamicGroupList.prototype._moveRecords.call(
                root,
                [placeholder.id],
                null,
                "target"
            );
            expect.verifySteps(folded ? ["read later column", "stock move"] : ["refused"]);
        });
    }

    test("A kanban snapshot samples the extent and IDs without subscribing to them", () => {
        const groups = [
            {
                value: 1,
                groupByField: { type: "many2one" },
                count: 3,
                records: [{ resId: 2 }, { resId: 3 }],
                list: { offset: 1, limit: 2 },
                isFolded: false,
            },
        ];
        const root = proxy({
            groups,
            config: { domain: [], groupBy: ["stage_id"], orderBy: [], context: {} },
            offset: 0,
            limit: 2,
            get records() {
                return this.groups.flatMap(({ records }) => records);
            },
        });
        const model = CrmKanbanModel.prototype;
        const snapshot = () => model._snapshotCrmPipeline(root, { openingInfo: {} });
        let captures = 0;
        const stop = effect(() => {
            snapshot();
            captures++;
        });
        try {
            const before = snapshot();
            root.groups[0].records.push({ resId: 4 });
            root.groups[0].list.limit = 3;
            expect(captures).toBe(1);
            expect(before.leadIds).toEqual([2, 3]);
            expect(before.extent.columns[0]).toMatchObject({ loadedCount: 2, offset: 1, limit: 2 });
            const after = snapshot();
            expect(after.leadIds).toEqual([2, 3, 4]);
            expect(after.extent.columns[0]).toMatchObject({ loadedCount: 3, offset: 1, limit: 3 });
        } finally {
            stop();
        }
    });
});
