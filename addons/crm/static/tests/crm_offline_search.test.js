import { crmModels } from "@crm/../tests/crm_test_helpers";
import { captureChatterMetadata } from "@crm/offline/crm_chatter_offline";
import {
    bindCrmOfflineBootRoute, getCrmOfflineBootNotice, PIPELINE_ACTION_URL, PIPELINE_VIEWS_URL,
} from "@crm/offline/crm_offline_boot_check";
import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { getCrmBootResources } from "@crm/offline/crm_offline_service";
import { openCrmOfflineStore } from "@crm/offline/crm_offline_store";
import { CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import {
    after, animationFrame, before, beforeEach, expect, freezeTime, globals, mockDate, mockLocation,
    queryAllTexts, queryOne, resize, test, unfreezeTime, waitFor, waitUntil,
} from "@odoo/hoot";
import { mockFetch } from "@odoo/hoot-mock";
import { Resource } from "@odoo/owl";
import { globalCachedFetch } from "@web/../tests/_framework/module_set.hoot";
import {
    clickKanbanLoadMore,
    contains,
    defineActions,
    defineModels,
    fields,
    getKanbanRecordTexts,
    getPagerLimit,
    getPagerValue,
    getService,
    getTestApp,
    makeMockServer,
    makeServerError,
    makeTestApp,
    MockServer,
    mockOffline,
    mockService,
    models,
    mountWithCleanup,
    onRpc,
    pagerNext,
    patchWithCleanup,
    switchView,
    useTestClientAction,
} from "@web/../tests/web_test_helpers";
import { browser, location } from "@web/core/browser/browser";
import { router } from "@web/core/browser/router";
import { CRYPTO_ALGO } from "@web/core/crypto";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import { getRPCDiskReference, RPCCache, setRPCCache } from "@web/core/network/rpc_cache";
import {
    getOfflineJournal,
    getReadKey,
    isOwnerActive,
    offlineBusyKey,
    prepareQueueKey,
    readRPCDiskEntries,
    registerOnlineOwner,
} from "@web/core/offline/offline_scope";
import { Registry, registry } from "@web/core/registry";
import { services } from "@web/core/services";
import { user } from "@web/core/user";
import { _OriginalIndexedDB as IndexedDB } from "@web/core/utils/indexed_db";
import { session } from "@web/session";
import { requestAction } from "@web/webclient/actions/action_plugin";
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
            teams: this._filter([]).map(({ id, name }) => ({ id, name, switcher_domain: [["team_id", "=", id]] })),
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
            id: index + 1, name: `Quote ${letter}`, stage_id: 1, team_id: 1,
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
        views: [[false, "kanban"], [false, "list"], [false, "form"]],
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

beforeEach(() => {
    patchWithCleanup(browser, { requestIdleCallback: (callback) => queueMicrotask(callback) });
});

before(() => {
    const crypto = Reflect.get(globals, "crypto", window);
    const factory = Reflect.get(globals, "indexedDB", window);
    const open = factory.open.bind(factory);
    const prefix = `hoot-crm-search-${crypto.randomUUID()}-`;
    const databases = new Set();
    const connections = new Set();
    patchWithCleanup(window, { get crypto() { return crypto; } });
    patchWithCleanup(factory, {
        open(name, ...args) {
            const scopedName = ["offline_queue", "crm_offline", "rpc"].includes(name) ? prefix + name : name;
            const request = open(scopedName, ...args);
            if (scopedName !== name) {
                databases.add(scopedName);
                request.addEventListener("success", () => connections.add(request.result));
            }
            return request;
        },
    });
    after(async () => {
        for (const connection of connections) {
            connection.close();
        }
        await Promise.all([...databases].map((name) => new Promise((resolve, reject) => {
            const request = factory.deleteDatabase(name);
            request.onsuccess = resolve;
            request.onerror = () => reject(request.error);
        })));
    });
});

async function setupPipeline({ withDisk = false } = {}) {
    let search;
    let kanban;
    let acceptCapture;
    let held;
    const requests = [];
    const reads = [];
    after(() => held?.resolve());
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
    const disk = withDisk && new IndexedDB("rpc", session.registry_hash + CRYPTO_ALGO);
    const diskWrites = new Map();
    function diskWrite(key) {
        if (!diskWrites.has(key)) {
            diskWrites.set(key, Promise.withResolvers());
        }
        return diskWrites.get(key);
    }
    if (disk) {
        patchWithCleanup(disk, {
            async write(table, key, value) {
                await super.write(table, key, value);
                diskWrite(key).resolve();
            },
        });
    }
    const resetRpcCache = () => {
        const cache = new RPCCache("rpc", session.registry_hash, session.browser_cache_secret);
        cache.indexedDB = disk;
        setRPCCache(cache);
    };
    if (withDisk) {
        resetRpcCache();
        after(() => setRPCCache(null));
    }
    await mountWithCleanup(WebClient);
    const crm = getService("crm_offline");
    await crm.initialization;
    const store = await crm.getStore();
    await store.clearReadData({ allCompanies: true });
    await crm.refreshSavedFacts(store, crm.generation);
    const action = getService("action");
    return {
        crm,
        store,
        requests,
        reads,
        search: () => search,
        kanban: () => kanban,
        clickCurrentColumnLoadMore() {
            const [group] = kanban.root.groups;
            return contains(`.o_kanban_group[data-id="${group.id}"] .o_kanban_load_more button`).click();
        },
        disk,
        resetRpcCache,
        async useDiskOnlyCache(observe, { holdGroupedMiss = false } = {}) {
            onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }), { pure: true });
            const cache = RPCCache.forOfflineBoot("rpc", session.registry_hash, await getReadKey());
            cache.indexedDB = disk;
            rpc.setCache({
                read(table, key, fallback, settings) {
                    observe?.(table, key);
                    const saved = cache.readDiskOnly(table, key, settings);
                    return holdGroupedMiss && table === GROUPED_READ ? saved.catch((error) => {
                        if (!(error instanceof ConnectionLostError)) {
                            throw error;
                        }
                        return fallback();
                    }) : saved;
                },
                invalidate: (tables) => cache.invalidate(tables),
            });
            return cache;
        },
        open: (viewType, options, selector = ACTION) =>
            action.doAction(selector, { clearBreadcrumbs: true, viewType, ...options }),
        async waitForSavedGroupRead(teamId) {
            const { kwargs } = requests.findLast(({ method, kwargs }) =>
                method === GROUPED_READ && kwargs.context.default_team_id === teamId);
            const key = rpcKey(`/web/dataset/call_kw/crm.lead/${GROUPED_READ}`, {
                model: "crm.lead", method: GROUPED_READ, args: [], kwargs,
            });
            await diskWrite(key).promise;
            return key;
        },
        async saveBootReadiness(scope = "/odoo", proof) {
            const { owner } = crm;
            const registryHash = session.registry_hash;
            const readKey = await getReadKey();
            const { actionParams, viewParams, inputs } = proof ?? await waitUntil(async () => {
                const store = await crm.getStore();
                const pipeline = await store.getPipeline();
                return pipeline && readBootProof(crm, pipeline, pipeline.bootData,
                    crm.pipelineBootReferences(pipeline, null, action.currentController.action), registryHash, readKey);
            });
            const generation = browser.crypto.randomUUID();
            const resources = [];
            const context = {
                owner, scope, generation, registryHash, resources, readRouteRpc: rpc,
                readRouteViews: getService("view").loadViews,
                getCompanyIds: () => user.context.allowed_company_ids,
            };
            const currentStore = await crm.getStore();
            expect(await currentStore.saveReadiness({ ...context, epoch: owner.epoch, actionParams, viewParams, inputs })).toBe(true);
            const journal = await getOfflineJournal();
            expect(await journal.setBootReady(owner, scope, { generation, registryHash, resources })).toBe(true);
            return { context, actionParams, viewParams, inputs };
        },
        async capture(run, matches = () => true) {
            const capture = Promise.withResolvers();
            acceptCapture = (pipeline) => {
                if (matches(pipeline)) {
                    capture.resolve(pipeline);
                }
            };
            try {
                await run();
                return await capture.promise;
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

test.tags("mobile");
test("Kanban opens a saved lead without a generic form visit and refuses a history-only card", async () => {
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
    await waitUntil(() => h.crm.isLeadSaved(5));
    await animationFrame();
    expect(savedCard).not.toHaveClass("o_disabled_offline");
    expect(savedCard).not.toHaveAttribute("aria-disabled", "true");
    expect(historyOnlyCard).toHaveClass("o_disabled_offline");
    expect(historyOnlyCard).toHaveAttribute("aria-disabled", "true");
    const description = queryOne(historyOnlyCard).getAttribute("aria-describedby");
    expect(document.getElementById(description)?.textContent).toBe("Not saved on this device.");
    h.crm.announce("unsaved_page");
    await contains(historyOnlyCard).click();
    expect(status).toHaveText(/Not saved on this device\./);
    expect(leadName).toHaveCount(0);

    await contains(".o_crm_offline_status_actions button[aria-expanded]").click();
    expect(status).toHaveText(/That page isn't saved on this device\./);
    expect(status).not.toHaveText(/Not saved on this device\./);

    h.crm.announce("search_unavailable");
    await contains(historyOnlyCard).click();
    expect(status).toHaveText(/Not saved on this device\./);
    await contains(savedCard).click();
    expect(await waitFor(leadName)).toHaveText("Quote E");
    expect(status).toHaveText(/Saved (at|\w{3}) \d{2}:\d{2}/);
    expect(status).toHaveText(/Search needs a connection\./);
    expect(status).not.toHaveText(/Not saved on this device\./);
});

for (const signatureChanged of [false, true]) {
    test.tags("mobile");
    test(`Mobile warm after a late cache clear and ${signatureChanged ? "changed" : "unchanged"} access`, async () => {
        const setOffline = mockOffline();
        const h = await setupPipeline();
        const { crm, store } = h;
        const { owner, companySelection: companies } = crm;
        const registryHash = session.registry_hash;
        const scope = {
            owner, registryHash, companyIds: companies, allowedCompanyIds: companies,
            revokedCompanyIds: [], registryChanged: false,
        };
        const id = 5;
        const card = ".o_kanban_record:contains(Quote E)";
        const name = ".o_form_view .o_field_widget[name='name']";
        const openQuotes = () => h.open("kanban", { additionalContext: { search_default_quotes: 1 } });
        const searches = [];
        const captured = Promise.withResolvers();
        let refresh;
        let signature = "first-access";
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
        onRpc("/crm/offline/ready", () => ({
            v: 1, ready: false, registry_hash: registryHash, access_signature: signature,
            unsafe_paths: [], onchange_fields: [],
        }));
        onRpc("crm.lost.reason", "search_read", () => []);
        onRpc("crm.lead", "search", ({ args, kwargs }) => {
            const [[field, operator, ids]] = args[0];
            searches.push([field, operator, ids.toSorted((a, b) => a - b), kwargs.context.active_test]);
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
            signature = "changed-access";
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
    return JSON.stringify({ url, params });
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
        onRpc("crm.lead", GROUPED_READ, () => { reads++; });
        mockDate("2026-02-04T10:42:00", "Etc/UTC");
        freezeTime();
        const responseTime = Date.now();
        await makeMockServer();
        const owner = await registerOnlineOwner();
        const store = await openCrmOfflineStore({ owner, getCompanyIds: () => user.context.allowed_company_ids });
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
            groups: [{
                stage_id: [1, "New"],
                __count: 0,
                __records: [],
                __extra_domain: [["stage_id", "=", 1]],
            }],
            length: 1,
        };
        const reads = [];
        onRpc("crm.lead", GROUPED_READ, () => {
            reads.push(GROUPED_READ);
            return emptyPage;
        });
        onRpc("crm.lead", PAGE_READ, () => { reads.push(PAGE_READ); });
        mockDate("2026-02-04T10:42:00", "Etc/UTC");
        freezeTime();
        const responseTime = Date.now();
        await makeMockServer();
        const owner = await registerOnlineOwner();
        const store = await openCrmOfflineStore({ owner, getCompanyIds: () => user.context.allowed_company_ids });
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
        const rootRead = await waitUntil(() => crm.pipelineShell?.data[0], {
            message: "The empty online response was not saved after ownership bound",
        });
        const saved = await store.getPipeline();
        expect(saved).toMatchObject({
            path: PATH,
            viewType: "kanban",
            savedAt: responseTime,
            leadIds: [],
            extent: { columns: [{ value: 1, count: 0, loadedCount: 0, offset: 0, limit: 2, folded: false }] },
        });
        expect(saved.bootData).toHaveLength(1);
        const [{ table, key }] = saved.bootData;
        expect(table).toBe(GROUPED_READ);
        await rootRead.committed();
        const disk = await cache.readDisk(table, key, Date.now(), (data, savedAt) => ({ data, savedAt }));
        expect(disk).toEqual({ data: emptyPage, savedAt: responseTime });
        if (bindBeforeSample) {
            expect(model.orm.isSample).toBe(true);
            expect(model.root).toBe(root);
            releaseSample.resolve();
            await waitFor(`.o_view_sample_data ${cards}`);
        }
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
        expect(queryAllTexts(".o_control_panel .breadcrumb-item").join(" ")).not.toInclude("Quote E");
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
                    request: { params: { model: "crm.lead", method: "web_save", args: [[5], { name: "Quote E renewal" }], kwargs: { context: user.context } } },
                },
            };
            const error = {
                code: 0,
                exceptionName: "odoo.exceptions.MissingError",
                data: { arguments: [], context: {
                    crm_offline_rejection: "target",
                    offline_refusal: { key: entry.key, code: "MissingError", replay: true },
                } },
            };
            h.crm.onWriteSettlement(entry, crmOfflineOperations.classify({ entry, error, resend: true }));
        }
        read.resolve();
        if (result === "authorized") {
            await waitFor(field);
            expect(title.current).toInclude("Quote E");
        } else {
            const unavailable = ".o_crm_offline_helper p:text('This lead is no longer available to you.')";
            await waitFor(unavailable);
            for (const offline of [true, false]) {
                offline ? h.goOffline() : h.goOnline();
                await animationFrame();
                expect(unavailable).toHaveCount(1);
                expect(field).toHaveCount(0);
                expect(queryAllTexts(".o_control_panel .breadcrumb-item").join(" ")).not.toInclude("Quote E");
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
        const h = await setupPipeline();
        const south = await h.capture(() => h.open("kanban"));
        const north = await h.capture(() => selectTeam("North"), ({ teamId }) => teamId === 1);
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
            expect(".o_crm_offline_status_text[role='status']").toHaveText(/Not saved on this device\./);
            expect(".o_form_view").toHaveCount(1);
            expect(location.pathname).toBe(`${PATH}/5`);
        }
    });
}

test.tags("mobile");
test("Only helper Back can recover a directly opened Pipeline Form without a saved predecessor", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    const h = await setupPipeline({ withDisk: true });
    const saved = await h.capture(() => h.open("kanban", {}, "crm"));
    const read = Promise.withResolvers();
    after(read.resolve);
    onRpc("crm.lead", "web_read", () => read.promise);
    h.goOffline();

    const action = getService("action");
    const formState = { action: "crm", resId: 3, view_type: "form" };
    expect(await action.loadState({
        ...formState,
        actionStack: [{ action: "crm", view_type: "kanban", displayName: "Pipeline" }, formState],
    })).toBe(true);
    const form = action.currentController;
    expect(form.action.controllers.kanban).toBe(undefined);
    const helperBack = ".o_crm_offline_helper button:text(Back)";
    await waitFor(helperBack);

    await contains(".o_navbar_breadcrumbs button.o_back_button").click();
    expect(".o_crm_offline_status_text[role='status']").toHaveText(/Not saved on this device\./);
    expect(action.currentController).toBe(form);
    await contains(helperBack).click();
    await waitFor(".o_kanban_record:contains(Quote E)");
    expect(h.search().getSavedPipeline()).toEqual(saved);
    expect(location.pathname).toBe(PATH);
});

for (const [mismatch, flat] of [
    [null, false], [null, true], ["domain", false], ["groupBy", false], ["orderBy", false],
    ["column window", false], ["column loaded count", false], ["offset", true], ["during restore", false],
]) {
    test.tags("desktop");
    test(`Kanban breadcrumb ${mismatch ? `rejects a replacement ${mismatch}` : `restores the ${flat ? "flat page" : "expanded column"}`}`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        if (flat) {
            patchWithCleanup(MockServer.env["crm.lead"], {
                get_views() {
                    const result = super.get_views(...arguments);
                    if (result.views.kanban) {
                        result.views.kanban.arch = result.views.kanban.arch.replace(' default_group_by="stage_id"', "");
                    }
                    return result;
                },
            });
        }
        await h.capture(() => h.open("kanban"));
        const filter = Object.values(h.search().searchItems).find(({ name }) => name === "quotes");
        await h.capture(() => h.search().toggleSearchItem(filter.id));
        const saved = flat
            ? await h.capture(() => pagerNext(), ({ extent }) => extent.offset === 2)
            : await h.capture(h.clickCurrentColumnLoadMore, ({ extent }) => extent.columns[0]?.loadedCount === 4);
        expect(saved.groupBy).toEqual(flat ? [] : ["stage_id"]);
        const card = `.o_kanban_record:contains(${flat ? "Quote C" : "Quote E"})`;
        await waitFor(card);
        const cards = getKanbanRecordTexts();
        await contains(card).click();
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
                "column window": { extent: { ...extent, columns: [{ ...column, offset: 2, limit: 2 }] } },
                "column loaded count": { extent: { ...extent, columns: [{ ...column, loadedCount: 2 }] } },
                offset: { extent: { ...extent, offset: 0 } },
                "during restore": { extent: { ...extent, columns: [{ ...column, loadedCount: 2 }] } },
            }[mismatch];
            expect(await h.store.savePipeline({ ...saved, ...patch }, { savedAt: saved.savedAt + 1 })).toBe(true);
        };
        if (mismatch === "during restore") {
            patchWithCleanup(h.crm, {
                async loadPipelineViews() {
                    await replace();
                    return super.loadPipelineViews(...arguments);
                },
            });
        } else if (mismatch) {
            await replace();
        }
        await h.crm.refreshSavedFacts(h.store, h.crm.generation);
        h.goOffline();

        await contains(".o_control_panel li.o_back_button > a:text('Pipeline')").click();
        if (mismatch === "during restore") {
            await waitFor(".o_crm_offline_helper");
            expect(h.search().getSavedPipeline()).toBe(undefined);
            expect(".o_kanban_record").toHaveCount(0);
        } else if (mismatch) {
            const status = ".o_crm_offline_status_text[role='status']";
            await waitUntil(() => document.querySelector(status)?.textContent.includes("Not saved on this device."));
            expect(action.currentController).toBe(form);
            expect(".o_form_view .o_field_widget[name='name']").toHaveCount(1);
        } else {
            await waitFor(card);
            expect(getKanbanRecordTexts()).toEqual(cards);
            expect(h.search().getSavedPipeline()).toEqual(saved);
            expect(JSON.parse(browser.sessionStorage.getItem("current_action")).globalState).toBe(undefined);
        }
    });
}

for (const explicitSelection of [false, true]) {
    test(`Native Back restores the refreshed saved team with ${explicitSelection ? "explicit" : "ordinary"} history`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline();
        const north = await h.capture(() => h.open("kanban"));
        const card = ".o_kanban_record:contains(Quote E)";
        await contains(card).click();
        await waitFor(".o_form_view");
        if (explicitSelection) {
            browser.history.back();
            await waitFor(card);
            const state = browser.history.state;
            browser.history.replaceState({
                nextState: {
                    ...state.nextState,
                    globalState: { searchModel: JSON.stringify({ crmOfflinePipeline: north }) },
                },
            }, "", location.href);
            browser.history.forward();
            await waitFor(".o_form_view");
        }
        const current = await h.store.getPipeline(north);
        const refreshed = { ...current, savedAt: current.savedAt + 1 };
        expect(await h.store.savePipeline(refreshed, { savedAt: refreshed.savedAt })).toBe(true);
        expect(await h.store.savePipeline({ ...north, teamId: 2 }, { savedAt: refreshed.savedAt + 1 })).toBe(true);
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

test("Native Back restores the saved team when its first group read loses the connection", async () => {
    let h;
    let returning = false;
    const groupReads = [];
    onRpc("/web/dataset/call_kw/crm.lead/web_read_group", async (request) => {
        if (returning) {
            const { params: { kwargs } } = await request.json();
            groupReads.push({ degraded: h.crm.isDegraded(), context: kwargs.context });
            return new Response("", { status: 502 });
        }
    }, { pure: true });
    onRpc("/web/webclient/version_info", () => {
        if (returning) {
            return new Response("", { status: 502 });
        }
    }, { pure: true });
    browser.localStorage.setItem(LEGACY_TEAM, "2");
    h = await setupPipeline({ withDisk: true });
    const south = await h.capture(() => h.open("kanban"));
    const north = await h.capture(() => selectTeam("North"), ({ teamId }) => teamId === 1);
    await h.waitForSavedGroupRead(north.teamId);
    const card = ".o_kanban_record:contains(Quote E)";
    await contains(card).click();
    await waitFor(".o_form_view");
    expect(await h.store.savePipeline(south, { savedAt: north.savedAt + 1 })).toBe(true);
    expect((await h.store.getPipeline()).teamId).toBe(2);

    h.resetRpcCache();
    returning = true;
    browser.history.back();
    await waitFor("[data-crm-pipeline-team='1'][aria-current='true']");
    await waitFor(card);
    expect(groupReads[0]).toMatchObject({ degraded: false, context: { default_team_id: 1 } });
    expect(groupReads.length).toBe(1);
    expect(h.crm.isDegraded()).toBe(true);
    expect(h.search().getSavedPipeline()).toEqual(north);
    expect(".o_crm_offline_status_text").toHaveText(/Saved/);
    expect(".o_crm_offline_helper").toHaveCount(0);
});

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

    const entries = [{
        key: "rename",
        state: "pending",
        value: { request: { params: {
            model: "crm.lead", method: "web_save", args: [[5], { name: "Quote E revised" }],
        } } },
    }];
    const pendingOverlay = Promise.withResolvers();
    after(() => pendingOverlay.resolve([]));
    let overlays = entries;
    patchWithCleanup(model.crmOffline, { getOverlays: () => overlays });
    h.goOffline();
    model.offlinePlugin._notifyKeyed();
    await animationFrame();
    await model.refreshCrmOverlays();
    await waitUntil(() => name(model.root) === "Quote E revised", { message: "The edit was not projected" });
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

test("Restore saved kanban filters, order and column openings", async () => {
    const loadMore = ".o_kanban_load_more button";
    const extentNotice = ".o_crm_kanban_unsaved_count";
    const h = await setupPipeline();
    await h.capture(() => h.open("kanban"));
    await h.capture(() => selectTeam("North"), ({ teamId }) => teamId === 1);
    const filter = Object.values(h.search().searchItems).find(({ name }) => name === "quotes");
    await h.capture(() => h.search().toggleSearchItem(filter.id));
    const group = h.kanban().root.groups[0];
    await h.capture(() => group.toggleAll());
    await h.capture(() => h.kanban().root.groups[0].toggleAll(), ({ extent }) =>
        Boolean(extent.openingInfo)
    );
    await waitFor(loadMore);
    expect(loadMore).toHaveCount(1);
    expect(extentNotice).toHaveCount(0);
    const saved = await h.capture(h.clickCurrentColumnLoadMore, ({ extent }) =>
        extent.columns[0]?.loadedCount === 4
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
    expect(h.requests.slice(marker).some(({ method, kwargs }) =>
        method === GROUPED_READ && JSON.stringify(kwargs.opening_info) === JSON.stringify(saved.extent.openingInfo)
    )).toBe(true);
    expect(".o_crm_offline_helper").toHaveCount(0);
    await waitFor("[data-crm-pipeline-team='1'][aria-current='true']");
    expect("[data-crm-pipeline-team='3']").toHaveCount(0);

    const beforeRefusals = h.requests.length;
    for (const method of ["addAutoCompletionValues", "createNewFilters", "createNewGroupBy", "createNewFavorite"]) {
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
    const navigationReason = ".o_crm_offline_status_reasons li:has(strong:text('Navigation:')) > " +
        "bdi:text('Not saved on this device.')";
    await waitFor(navigationReason);
    expect(navigationReason).toHaveCount(1);
    list.click();
    await waitFor(".o_crm_offline_status_text[role='status'] span:text('Not saved on this device.')");
    expect(".o_crm_offline_status_text[role='status']").toHaveText(/Not saved on this device\./);
    expect(getKanbanRecordTexts()).toEqual(initial);
    expect(h.requests).toHaveLength(beforeRefusals);
});

for (const invalidated of [false, true]) {
    test.tags("desktop");
    test(`Cold startup ${invalidated ? "withholds an invalidated bookmark" : "restores the grouped bookmark and its age"} after owner binding`, async () => {
        patchWithCleanup(browser.navigator, { serviceWorker: undefined });
        const h = await setupPipeline();
        const readKey = await getReadKey();
        const { registry_hash: registryHash } = session;
        const makeCache = () => {
            const cache = new RPCCache("rpc", registryHash, readKey);
            cache.indexedDB = new IndexedDB("rpc", registryHash + CRYPTO_ALGO);
            rpc.setCache(cache);
        };
        makeCache();
        after(() => rpc.setCache(null));
        await h.capture(() => h.open("kanban"));
        await h.capture(() => selectTeam("North"), ({ teamId }) => teamId === 1);
        const filter = Object.values(h.search().searchItems).find(({ name }) => name === "quotes");
        await h.capture(() => h.search().toggleSearchItem(filter.id));
        const saved = await h.capture(h.clickCurrentColumnLoadMore, ({ extent }) =>
            extent.columns[0]?.loadedCount === 4
        );
        await waitUntil(async () => Boolean(await readRPCDiskEntries(saved.bootData, registryHash, readKey)));
        expect(getKanbanRecordTexts()).toEqual(["Quote E", "Quote D", "Quote C", "Quote B"]);
        expect(".o_crm_offline_status").toHaveCount(0);

        const binding = Promise.withResolvers();
        const restoring = Promise.withResolvers();
        after(() => binding.resolve());
        patchWithCleanup(CrmSearchModel.prototype, {
            _restorePipeline() {
                restoring.resolve();
                return super._restorePipeline(...arguments);
            },
        });
        const { crm } = h;
        const { owner } = crm;
        h.goOffline();
        crm.owner = undefined;
        crm.state.ownerActive = false;
        crm.state.bootOffline = true;
        crm.binding = crm.initialization = binding.promise.then(() => {
            crm.owner = owner;
            crm.state.ownerActive = true;
            return owner;
        });
        makeCache();
        const opening = h.open("kanban");
        await restoring.promise;
        expect(crm.ownerActive).toBe(false);
        if (invalidated) {
            expect(await h.store.clearReadData()).toBe(true);
        }
        binding.resolve();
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
            expect(".o_crm_offline_status_actions button[aria-expanded]").toHaveText("Why are some actions unavailable?");
            expect(helper).toHaveCount(0);
        }
    });
}

test("Open the saved list at its last page and refuse an unsaved view", async () => {
    const h = await setupPipeline();
    await h.capture(() => h.open("kanban"));
    await h.capture(() => selectTeam("North"), ({ teamId }) => teamId === 1);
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
    const saved = await h.capture(() => pagerNext(), ({ extent }) => extent.offset === 2);
    await animationFrame();
    const names = queryAllTexts(".o_data_row td[name='name']");
    expect(saved).toMatchObject({
        viewType: "list", teamId: 1, extent: { offset: 2, limit: 2 },
    });
    expect(names).toEqual(["Quote C", "Quote B"]);
    if (!isSmall) {
        expect(getPagerValue()).toEqual([3, 4]);
        expect(getPagerLimit()).toBe(6);
    }

    await h.capture(() => switchView("kanban"), ({ viewType }) => viewType === "kanban");
    h.goOffline();
    await animationFrame();
    if (isSmall) {
        await contains(".o_cp_switch_buttons .dropdown-toggle").click();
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

for (const mobile of [false, true]) {
    for (const saved of [true, false]) {
        test.tags("desktop");
        test(`${mobile ? "Mobile Back" : "Pipeline breadcrumb"} ${saved ? "restores" : "refuses"} the prior filtered List page`, async () => {
            if (mobile) {
                await resize({ width: 375, height: 667 });
            }
            browser.localStorage.setItem(LEGACY_TEAM, "1");
            const h = await setupPipeline({ withDisk: true });
            await h.capture(() => h.open("kanban"));
            const filter = Object.values(h.search().searchItems).find(({ name }) => name === "quotes");
            await h.capture(() => h.search().toggleSearchItem(filter.id));
            await h.capture(() => switchView("list"), ({ viewType }) => viewType === "list");
            const secondPage = await h.capture(() => pagerNext(), ({ extent }) => extent.offset === 2);
            expect(secondPage.leadIds).toInclude(3);
            const row = ".o_data_row:not(.o_disabled_offline) td[name='name']:text('Quote C')";
            const unsavedRow = ".o_data_row.o_disabled_offline td[name='name']:text('Quote B')";
            const field = ".o_form_view .o_field_widget[name='name']";
            const displayedName = () => {
                const widget = queryOne(field);
                return widget.querySelector("input")?.value ?? widget.textContent.trim();
            };
            const back = mobile ? ".o_navbar_breadcrumbs button.o_back_button" :
                ".o_control_panel li.o_back_button > a:text('Pipeline')";
            expect(await h.store.saveLead(3, {
                specification: { name: {}, display_name: {} },
                records: [{ id: 3, name: "Quote C", display_name: "Quote C" }],
            })).toBe(true);
            const held = Promise.withResolvers();
            after(held.resolve);
            onRpc("crm.lead", "web_read", () => held.promise);
            await h.capture(() => switchView("kanban"), ({ viewType }) => viewType === "kanban");
            h.goOffline();
            await animationFrame();
            await switchView("list");
            await waitFor(row);
            expect(unsavedRow).toHaveAttribute("aria-disabled", "true");
            await contains(row).click();
            const action = getService("action");
            await waitFor(field);
            expect(displayedName()).toBe("Quote C");
            expect(".o_crm_offline_status_text").toHaveText(/Saved (at|\w{3}) \d{2}:\d{2}/);
            if (!saved) {
                expect(await h.store.savePipeline({
                    ...secondPage, extent: { ...secondPage.extent, offset: 0 },
                }, { savedAt: secondPage.savedAt + 1 })).toBe(true);
                expect((await h.store.getPipeline(secondPage)).extent.offset).toBe(0);
            }
            await h.crm.refreshSavedFacts(h.store, h.crm.generation);
            const controller = getService("action").currentController;
            await contains(back).click();
            if (saved) {
                await waitFor(row);
                expect(h.search().getSavedPipeline()).toMatchObject({ teamId: 1, extent: { offset: 2, limit: 2 } });
                expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(["Quote C", "Quote B"]);
                expect(queryAllTexts(".o_crm_saved_facets .o_facet_value")).toEqual(["Quotes", "North"]);
                if (!mobile) {
                    expect(getPagerValue()).toEqual([3, 4]);
                }
            } else {
                const status = ".o_crm_offline_status_text[role='status']";
                await waitUntil(() => document.querySelector(status)?.textContent.includes("Not saved on this device."));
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

test("A held List page shows recovery until its authorized reply arrives", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    const h = await setupPipeline();
    await h.capture(() => h.open("kanban"));
    await h.capture(() => switchView("list"));
    expect(await h.store.saveAccessSignature("list-page")).toBe(true);
    const { db, uid } = h.crm.owner;
    const registryHash = session.registry_hash;
    onRpc("/web/session/get_session_info", () => ({
        db, uid, is_internal_user: true, registry_hash: registryHash,
        user_companies: { allowed_companies: Object.fromEntries(user.context.allowed_company_ids.map((id) => [id, {}])) },
    }));
    onRpc("/crm/offline/ready", () => ({
        v: 1, ready: false, registry_hash: registryHash, access_signature: "list-page",
        unsafe_paths: [], onchange_fields: [],
    }));
    let cut = true;
    onRpc("/web/webclient/version_info", () => cut ? new Response("", { status: 502 }) : undefined, { pure: true });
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

for (const route of ["explicit List", "implicit pipeline", "List with a newer Kanban save"]) {
    test(`Cold ${route} opens the exact favorite and List page`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        MockServer.env["crm.lead"]._filters = [{
            action_id: ACTION,
            id: 1,
            name: "Saved quotes",
            domain: "[('name', 'ilike', 'Quote')]",
            context: "{}",
            sort: '["name asc"]',
            user_ids: [],
            is_default: true,
        }];
        await h.capture(() => h.open("kanban"));
        await h.capture(() => switchView("list"), ({ viewType }) => viewType === "list");
        const saved = await h.capture(() => pagerNext(), ({ extent }) => extent.offset === 2);
        const favorite = saved.search.facets.find(({ type }) => type === "favorite");
        expect(favorite.values).toEqual(["Saved quotes"]);
        expect(saved.teamId).toBe(1);
        expect(saved.orderBy).toEqual([{ name: "name", asc: true }]);
        expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(["Quote C", "Quote D"]);
        expect(await h.store.getPipeline()).toEqual(saved);
        if (route === "List with a newer Kanban save") {
            const latest = await h.capture(() => switchView("kanban"), ({ viewType }) => viewType === "kanban");
            expect(await h.store.getPipeline()).toEqual(latest);
        }

        const { context } = await h.saveBootReadiness();
        const search = h.search();
        const url = route === "implicit pipeline" ? PATH : `${PATH}?view_type=list`;
        const history = Reflect.get(globals, "history", window);
        const original = { state: history.state, url: browser.location.href };
        markOfflineBoot(context);
        await h.useDiskOnlyCache();
        history.replaceState(original.state, "", url);
        browser.history.replaceState(null, "", url);
        h.goOffline();
        h.crm.offline.setOffline(true);
        try {
            expect(await registry.category("offline_boot_checks").get("crm")(context)).toBe(true);
            expect(router.current.view_type).toBe("list");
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
        MockServer.env["crm.lead"]._filters = [{
            action_id: ACTION, id: 1, name: "Saved quotes", domain: "[('name', 'ilike', 'Quote')]",
            context: "{}", sort: '["name asc"]', user_ids: [], is_default: true,
        }];
        await h.capture(() => h.open("list", { additionalContext: { boot_probe: true } }, selector));
        const saved = await h.capture(() => switchView("kanban"), ({ viewType }) => viewType === "kanban");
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
            bindCrmOfflineBootRoute(action, h.crm.offline);
            expect(await action.loadState()).toBe(true);
            expect(h.search()).not.toBe(search);
            await waitFor(".o_kanban_record:contains(Quote A)");
            expect(h.search().getSavedPipeline()).toEqual(saved);
            expect(".o_crm_saved_facets .o_facet_value:text('Saved quotes')").toHaveCount(1);
            const expectedKeys = [rpcKey(PIPELINE_ACTION_URL, actionParams), rpcKey(PIPELINE_VIEWS_URL, viewParams)];
            expect(requested.slice(0, 2)).toEqual(expectedKeys);
            expect([...new Set(requested.slice(2))]).toEqual(expectedKeys);
            expect.verifySteps([]);
        } finally {
            history.replaceState(original.state, "", original.url);
        }
    });
}

for (const exactAvailable of [false, true]) {
    test(`Cold Kanban mounts ${exactAvailable ? "the current" : "the saved"} viewport view after a resize`, async () => {
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        const h = await setupPipeline({ withDisk: true });
        const ui = getService("ui");
        const targetIsSmall = ui.isSmall;
        let debug = "";
        patchWithCleanup(odoo, { get debug() { return debug; } });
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
        const original = { state: history.state, url: Reflect.get(globals, "location", window).href };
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
            expect(await check({ ...context, deferRouteCheck: (probe) => routeChecks.push(probe) })).toBe(true);
            expect(routeChecks).toHaveLength(1);
            expect(await routeChecks[0]({ services: { action, view }, crmOffline: h.crm }, () => true)).toBe(true);
            expect(viewReads.splice(0)).toEqual(exactAvailable ? [currentKey] : [currentKey, savedKey]);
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
    for (const outcome of ["opens", "stays on the pipeline without view metadata", "is withheld when ownership cannot be confirmed"]) {
        if (outcome === "opens") {
            test.config({ timeout: 60_000 });
        }
        test(`A saved lead from mixed-viewport ${viewType} ${outcome}`, async () => {
            const ownerUnavailable = outcome === "is withheld when ownership cannot be confirmed";
            const leadId = 5;
            const note = "Saved Quote E note";
            const lead = viewType === "kanban" ? ".o_kanban_record:contains(Quote E)" : ".o_data_row td[name='name']:text('Quote E')";
            const formName = ".o_form_view .o_field_widget[name='name']";
            const savedNote = `.o-mail-Message-body:text('${note}')`;
            patchWithCleanup(Lead._views, { form: `<form js_class="crm_form"><sheet><field name="name"/></sheet><chatter/></form>` });
            browser.localStorage.setItem(LEGACY_TEAM, "1");
            onRpc(PIPELINE_ACTION_URL, async (request) => {
                const action = await MockServer.current.loadAction(request);
                return action.id === ACTION ? { ...action, mobile_view_mode: viewType } : action;
            });
            const h = await setupPipeline({ withDisk: true });
            MockServer.env["crm.lead"]._filters = [{
                action_id: ACTION, id: 1, name: "Saved quotes", domain: "[('name', 'ilike', 'Quote')]",
                context: "{}", sort: '["name desc"]', user_ids: [], is_default: true,
            }];
            const ui = getService("ui");
            const targetIsSmall = ui.isSmall;
            await resize({ width: targetIsSmall ? 1366 : 375 });
            await waitUntil(() => ui.isSmall !== targetIsSmall);
            const savedPipeline = await h.capture(() => h.open(viewType, {}, "crm"), (pipeline) => pipeline.viewType === viewType);
            const { context, inputs, viewParams } = await h.saveBootReadiness();
            const action = getService("action");
            await action.doAction(useTestClientAction());
            const model = "crm.lead";
            expect(await h.store.saveLead(leadId, {
                specification: { name: {} }, records: [{ id: leadId, name: "Quote E", display_name: "Quote E" }],
            })).toBe(true);
            const thread = { model, id: leadId, hasReadAccess: true, hasWriteAccess: true };
            expect(await h.store.saveHistory(leadId, {
                ...captureChatterMetadata({ "mail.thread": [thread] }, leadId, []),
                window: { limit: 30, messages: [{
                    id: 100, model, res_id: leadId, body: ["markup", note], message_type: "comment", related: {},
                }] },
            })).toBe(true);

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
            const original = { state: history.state, url: Reflect.get(globals, "location", window).href };
            const url = `${PATH}?view_type=${viewType}`;
            markOfflineBoot(context);
            const cache = await h.useDiskOnlyCache();
            mockFetch((url) => {
                const path = new URL(url, location.href).pathname;
                if (path === PIPELINE_VIEWS_URL || [GROUPED_READ, PAGE_READ].some((method) => path.endsWith(`/crm.lead/${method}`))) {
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
                expect(await registry.category("offline_boot_checks").get("crm")(context)).toBe(true);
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
                    timeout: 3000, message: "The mixed-viewport pipeline did not mark Quote E as saved",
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
                                throw new DOMException("The owner record cannot be read", "InvalidStateError");
                            }
                            return super.assertOwner(owner, options);
                        },
                    });
                } else if (outcome !== "opens") {
                    await h.disk.delete(table, savedKey);
                }
                await contains(lead).click();
                if (ownerUnavailable) {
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
                    const boardURL = new URL(router.stateToUrl(controller.state), location.origin).href;
                    expect(await h.store.savePipeline({ ...savedPipeline, teamId: 2 }, {
                        savedAt: savedPipeline.savedAt + 1,
                    })).toBe(true);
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
                            timeout: 3000, message: `${navigation} did not restore the saved board controller`,
                        });
                        await waitFor(lead, { timeout: 3000 });
                        expect(action.currentController).toBe(controller);
                        expect(location.href).toBe(boardURL);
                        expect(h.search().getSavedPipeline()).toEqual(savedPipeline);
                        expect(".o_crm_offline_helper:not(:has([data-crm-offline-action='search'])), .o_form_view, .o_error_dialog").toHaveCount(0);
                        await waitUntil(() => h.crm.state.leadIds.has(leadId), {
                            timeout: 3000, message: "The restored pipeline did not recheck Quote E membership",
                        });
                        await contains(lead).click();
                        await waitFor(formName, { timeout: 3000 });
                    }
                    const form = action.currentController;
                    const entry = await h.disk.read(table, savedKey);
                    await h.disk.write(table, savedKey, { ...entry, expires: Date.now() - 1 });
                    browser.history.back();
                    await waitFor(".o_crm_offline_status_text span:text('This needs the connection.')");
                    expect(action.currentController).toBe(form);
                    expect(formName).toHaveText("Quote E");
                    expect(".o_error_dialog").toHaveCount(0);
                } else {
                    await waitFor(".o_crm_offline_status_text span:text('This needs the connection.')");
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

test("Cold bootstrap rejects missing, expired, mismatched and foreign RPC keys", async () => {
    const h = await setupPipeline({ withDisk: true });
    const companies = [1, 2];
    patchWithCleanup(user, { get context() { return { ...super.context, allowed_company_ids: companies }; } });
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
        const wrongView = { ...viewParams, kwargs: {
            ...viewParams.kwargs, options: { ...viewParams.kwargs.options, toolbar: false },
        } };
        expect(await h.store.saveReadiness({ ...context, epoch: owner.epoch, actionParams, viewParams: wrongView, inputs })).toBe(true);
        expect(await probe(context)).toBe(false);
        expect(await h.store.saveReadiness({ ...context, epoch: owner.epoch, actionParams, viewParams, inputs })).toBe(true);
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

for (const mismatch of [null, "action", "context", "registry", "worker scope", "superseded publication"]) {
    const superseded = mismatch === "superseded publication";
    const rejectsProof = mismatch && !superseded;
    const title = superseded ? "Discard a staged CRM row when its boot generation cannot publish" :
        rejectsProof ? `Invalidating revalidation does not refill mismatched ${mismatch}` :
        "Invalidating revalidation refills the exact action and view disk entries";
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
        const savedViewParams = { ...viewParams, kwargs: {
            ...viewParams.kwargs, options: { ...options, toolbar: !options.toolbar },
        } };
        const saved = { ...context, epoch: owner.epoch, actionParams, viewParams: savedViewParams };
        if (mismatch === "action") {
            saved.actionParams = { ...actionParams, action_id: ACTION + 1 };
        } else if (mismatch === "context") {
            saved.actionParams = { ...actionParams, context: { ...actionParams.context, boot_probe: true } };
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
        await h.store.saveAccessSignature("old-signature");
        onRpc("/crm/offline/ready", () => ({
            v: 1, ready: false, registry_hash: registryHash, access_signature: "new-signature",
            unsafe_paths: [], onchange_fields: [],
        }));
        h.crm.beginRevalidation();
        expect((await h.crm.revalidate({
            owner, registryHash, companyIds: companies, allowedCompanyIds: companies,
            revokedCompanyIds: [], registryChanged: false,
        })).registryHash).toBe(registryHash);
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
                return ["web.menus", "web.translations"].includes(key) ? () => true : super.get(key);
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
        const workers = Object.assign(new EventTarget(), { controller: {
            postMessage(message, [port] = []) {
                messages.push(message);
                if (message.type === "offline_precache") {
                    staged.resolve({ message, port });
                }
            },
        } });
        patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
        patchWithCleanup(browser.navigator, { get serviceWorker() { return workers; } });
        const preparations = [];
        patchWithCleanup(h.crm, {
            prepareShell(token) {
                const preparation = super.prepareShell(token);
                preparations.push(preparation);
                return preparation;
            },
        });
        await h.capture(() => clickKanbanLoadMore(), ({ extent }) => extent.columns[0]?.loadedCount === 4);
        expect(preparations.length).toBeGreaterThan(0);
        const preparation = Promise.all(preparations);
        const stage = await Promise.race([staged.promise, preparation.then(() => null)]);
        expect(Boolean(stage)).toBe(!rejectsProof);
        if (stage) {
            const { message: { epoch, requestId, urls }, port } = stage;
            expect(messages[0]).toMatchObject({ type: "offline_session", epoch, requestId });
            expect(urls).toEqual(resources);
            if (superseded) {
                const peer = { generation: browser.crypto.randomUUID(), registryHash, resources };
                expect(await h.store.saveReadiness({ ...peer, epoch, scope, actionParams, viewParams })).toBe(true);
                expect(await journal.setBootReady(owner, scope, peer, null)).toBe(true);
            }
            const previous = await journal.getBootReadiness(scope, epoch);
            if (superseded) {
                expect(await journal.setBootReady(owner, scope, false, previous.generation)).toBe(true);
            }
            if (!rejectsProof) {
                await refillComplete.promise;
            }
            port.postMessage({
                type: "offline_precache_ack", scope, ready: true, epoch, requestId,
                registryHash, generation, resources: urls, previousGeneration: previous?.generation ?? null,
            });
        }
        await preparation;
        if (stage) {
            expect(messages.at(-1)).toEqual({
                type: "offline_precache_settled", epoch: owner.epoch, requestId: stage.message.requestId, generation,
            });
        }
        const readiness = await h.store.getReadiness({ generation, registryHash, scope, resources });
        const published = await journal.getBootReadiness(scope, owner.epoch);
        if (rejectsProof || superseded) {
            expect(requests.sort()).toEqual(superseded ? [actionKey, viewKey].sort() : []);
            expect(readiness).toBe(undefined);
            expect(published).toBe(undefined);
        } else {
            expect(requests.sort()).toEqual([actionKey, viewKey].sort());
            expect(readiness).toEqual({
                epoch: owner.epoch, generation, registryHash, scope: "/odoo", resources, actionParams, viewParams,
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

for (const fence of ["degraded", "owner ended"]) {
    test(`Fence non-pipeline team storage and late switcher work when ${fence}`, async () => {
        const h = await setupPipeline();
        browser.localStorage.setItem(LEGACY_TEAM, "1");
        await getService("action").doAction(2, { clearBreadcrumbs: true });
        const search = h.search();
        expect(search.isTeamSwitcherEnabled).toBe(true);
        expect(search.state.switcherTeamId).toBe(1);
        search._updateSwitcherSelection(2, false);
        expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe("2");
        search._updateSwitcherSelection(undefined, false);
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

test("Check the stock leave veto before fetching insecure Pipeline view metadata", async () => {
    onRpc("crm.lead", "get_views", () => expect.step("get_views"));
    const h = await setupPipeline();
    h.crm.secureContext = false;
    h.crm.owner = null;
    rpc.setCache(null);
    await h.open("kanban");
    expect.verifySteps(["get_views"]);

    const panel = queryOne(".o_kanban_view .o_control_panel");
    const { bus } = h.kanban().env;
    const veto = ({ detail }) => detail.push(() => {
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
});

test("Keep saved optional List columns when switching to the resolved view on insecure HTTP", async () => {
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

    expect(requests.slice(before)).toEqual([[[false, "kanban"], [false, "list"], [false, "form"], [false, "search"]]]);
    expect(h.search().env.config.viewId).toBe(LIST_VIEW_ID);
    expect(optionalColumn).toHaveCount(1);
});

test("Keep the insecure pipeline status mounted when switching views loses get_views", async () => {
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
    expect(queryOne(".o_kanban_view .o_control_panel")).toBe(controlPanel);
    expect(".o_list_view").toHaveCount(0);
    expect(newButton).not.toBeEnabled();
    expect(calls).toEqual([views]);
    expect(crm.getCapability("form_create", { canWrite: true }).reason).toBe("insecure_context");
    expect(h.requests).not.toInclude("/crm/offline/ready");

    expect(crm.offline.isOffline()).toBe(true);
    await crm.offline.checkConnection();
    await animationFrame();
    expect(calls).toEqual([views, probe]);
    expect(crm.offline.isOffline()).toBe(false);
    expect(crm.isDegraded()).toBe(false);
    expect(live).toHaveCount(0);
    expect(newButton).toBeEnabled();
    expect(queryOne(".o_kanban_view .o_control_panel")).toBe(controlPanel);
    expect(getKanbanRecordTexts()).toEqual(cards);
});

test("Use only saved teams and restore trusted facets from the helper", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    const h = await setupPipeline({ withDisk: true });
    const north = await h.capture(() => h.open("kanban"));
    expect(".o_cp_team_switcher").toHaveText("North");
    expect(h.search().context.default_team_id).toBe(1);
    expect(h.search().context.default_team_ids).toEqual([1]);
    const south = await h.capture(() => selectTeam("South"), ({ teamId }) => teamId === 2);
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

    expect(await h.search().applySearch({
        ...south,
        search: { ...south.search, facets: north.search.facets },
        domain: north.domain,
        searchState: north.searchState,
    })).toBe(true);
    expect(h.search().getCurrentSearch()).toEqual(south.search);
    expect(h.search().domain).toEqual(south.domain);
    expect(h.search().context.default_team_id).toBe(2);

    const unsaved = { ...south, teamId: 3 };
    await h.open("kanban", { props: { globalState: { searchModel: JSON.stringify({ crmOfflinePipeline: unsaved }) } } });
    const helper = ".o_crm_offline_helper";
    await waitFor(`${helper} nav a:contains('North')`);
    expect(`${helper} [role=status]`).toHaveText("This needs the connection.");
    expect(queryAllTexts(`${helper} nav a`)).toEqual(["Pipeline: South", "Pipeline: North"]);
    expect(h.search().getSavedPipeline()).toBe(undefined);
    await contains(`${helper} nav a:contains('North')`).click();
    await waitFor("[data-crm-pipeline-team='1'][aria-current='true']");
    expect(h.search().getSavedPipeline()).toEqual(north);
    expect(helper).toHaveCount(0);
    expect(h.reads.filter(([method, args]) => method === "getPipeline" && args[0]?.teamId === 3))
        .toHaveLength(1);

    await h.disk.delete(GROUPED_READ, southPageKey);
    const beforeMiss = h.requests.length;
    await contains("[data-crm-pipeline-team='2']").click();
    await waitUntil(() => h.requests.slice(beforeMiss).some(({ method, kwargs }) =>
        method === GROUPED_READ && kwargs.context.default_team_id === 2));
    await waitFor(`${helper} [role=status]:text('This needs the connection.')`);
    expect(h.search().getSavedPipeline()).toEqual(south);
    expect(`${helper} button[data-crm-offline-action='recovery']`).toHaveText("Back");
    expect(queryAllTexts(`${helper} nav a`)).toEqual(["Pipeline: South", "Pipeline: North"]);
});


test("Separate saved pipelines by ordered companies and reject a foreign owner", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "1");
    const h = await setupPipeline();
    const north = await h.capture(() => h.open("kanban"));
    const south = await h.capture(() => selectTeam("South"), ({ teamId }) => teamId === 2);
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
        { ...owner, epoch: 'stale-epoch' },
    ]) {
        const store = await openCrmOfflineStore({ owner: forged, getCompanyIds: () => [2, 1] });
        expect(await store.getPipeline()).toBe(undefined);
        expect(await store.savePipeline(north)).toBe(false);
    }
    expect((await reverse.getPipeline()).teamId).toBe(2);
});

test("Show a saved empty pipeline with its age, then show the helper after clearing it", async () => {
    const h = await setupPipeline();
    await h.capture(() => h.open("kanban"));
    const empty = await h.capture(() => selectTeam("West"), ({ teamId }) => teamId === 4);
    expect(empty.leadIds).toEqual([]);
    h.goOffline();
    await h.open("kanban");
    await waitFor(".o_view_nocontent");
    expect(h.search().getSavedPipeline()).toEqual(empty);
    expect(".o_kanban_record").toHaveCount(0);
    expect(".o_crm_offline_helper").toHaveCount(0);
    expect(".o_crm_offline_status_text").toHaveText(/Saved/);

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
    const saved = await h.capture(() => selectTeam("West"), ({ teamId }) => teamId === 4);
    const onlineModel = h.kanban();
    expect(saved).toMatchObject({ groupBy: ["stage_id"], leadIds: [], extent: { columns: [] } });
    expect(await h.store.getPipeline()).toEqual(saved);

    const key = await h.waitForSavedGroupRead(saved.teamId);
    expect(await readRPCDiskEntries([{ table: GROUPED_READ, key }], session.registry_hash, await getReadKey()))
        .toEqual([{ groups: [], length: 0 }]);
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
    const data = [{
        ...first,
        committed() {
            waitingForData.resolve();
            return commit.promise;
        },
    }, ...remaining];
    let verified = false;
    const verification = readBootProof(crm, pipeline, data, references, registryHash, readKey).then((result) => {
        verified = true;
        return result;
    });
    await Promise.race([verification, waitingForData.promise]);
    expect(verified).toBe(false);
    await disk.write(first.table, first.key, entry);
    commit.resolve(entry.timestamp);
    expect(await verification).toEqual(proof);
}

function makePipelineCache() {
    const cache = new RPCCache(`crm-search-actions-${crypto.randomUUID()}`, 1, "00".repeat(32));
    setRPCCache(cache);
    after(async () => {
        setRPCCache(null);
        await cache.indexedDB.deleteDatabase();
    });
    return cache;
}

for (const locator of ["crm", ACTION]) {
    test(`Return from a form to a saved pipeline with only the ${typeof locator === "string" ? "path" : "menu"} cache entry`, async () => {
        const h = await setupPipeline();
        const action = getService("action");
        const cache = makePipelineCache();
        const groupedReadSaved = Promise.withResolvers();
        patchWithCleanup(cache.indexedDB, {
            async write(table, ...args) {
                await super.write(table, ...args);
                if (table === GROUPED_READ) {
                    groupedReadSaved.resolve();
                }
            },
        });
        await h.capture(() => action.doAction(locator, { clearBreadcrumbs: true, viewType: "kanban" }));
        await groupedReadSaved.promise;
        await action.doAction({
            type: "ir.actions.act_window", res_model: "crm.lead", res_id: 5, views: [[false, "form"]],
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
    title, request, warm = "crm", effective, missing, form, team, bothViewports, actionContext, restore, scope = "/odoo",
} of [
    {
        title: "Open the saved CRM path directly during boot checks",
        request: PATH,
        effective: `${PATH}?view_type=kanban`,
        bothViewports: true,
    },
    ...["kanban", "list"].map((view) => ({
        title: "Redirect an unsaved CRM URL to the saved pipeline during boot checks" + (view === "list" ? " (list)" : ""),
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
    ...[["/odoo", PATH], ["/scoped_app/crm", "/scoped_app/crm"]].map(([scope, path]) => ({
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
        let pipeline = await h.capture(() => h.open("kanban", { additionalContext: actionContext }, warm));
        if (restore === "list") {
            pipeline = await h.capture(() => switchView("list"));
        }
        if (team) {
            pipeline = await h.capture(() => selectTeam(team), ({ teamId }) => teamId === 2);
        }
        const { registry_hash: registryHash } = session;
        const { disk } = h;
        const actionReference = requestAction(warm, actionContext ?? {}, getRPCDiskReference);
        const bootReads = h.crm.pipelineBootReferences(pipeline, null, getService("action").currentController.action);
        bootReads.actions.unshift(actionReference);
        const readKey = await getReadKey();
        const proof = await waitUntil(async () => {
            const proof = await readBootProof(h.crm, pipeline, pipeline.bootData, bootReads, registryHash, readKey);
            return proof?.inputs.action.key === actionReference.key && proof;
        });
        const { inputs } = proof;
        const references = [inputs.action, inputs.view, ...inputs.data];
        const canonical = team && requestAction("crm", {}, getRPCDiskReference);
        if (canonical) {
            await requestAction("crm", {});
            await waitUntil(() => readRPCDiskEntries([canonical], registryHash, readKey));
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
                await h.disk.delete(PIPELINE_ACTION_URL, rpcKey(PIPELINE_ACTION_URL, { action_id, context }));
            }
        }
        if (missing === "unrelated_action") {
            const alias = requestAction("crm.unrelated_action", {}, getRPCDiskReference);
            const { table, key } = inputs.action;
            await disk.write(alias.table, alias.key, await disk.read(table, key));
            const readiness = { ...context, epoch: owner.epoch, actionParams, viewParams };
            expect(await h.store.saveReadiness({
                ...readiness,
                inputs: { ...inputs, action: alias },
                actionParams: JSON.parse(alias.key).params,
            })).toBe(true);
        } else if (missing) {
            const actionMissing = missing === PIPELINE_ACTION_URL;
            const url = actionMissing ? PIPELINE_ACTION_URL : PIPELINE_VIEWS_URL;
            const params = actionMissing ? actionParams : viewParams;
            const { table, key } = getRPCDiskReference(url, params);
            const wrong = JSON.parse(JSON.stringify(params));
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
        const original = { state: history.state, url: Reflect.get(globals, "location", window).href };
        function visit(url) {
            history.replaceState(original.state, "", url);
            browser.history.replaceState(null, "", url);
        }
        visit(request);
        const bootCheck = registry.category("offline_boot_checks").get("crm");
        try {
            expect(await bootCheck({ ...context, owner: { ...owner, epoch: "stale-epoch" } })).toBe(false);
            expect(await bootCheck({ ...context, generation: "stale-generation" })).toBe(false);
            expect(location.pathname + location.search).toBe(request);
            if (bothViewports && !form) {
                for (const { table, key } of references) {
                    const entry = await disk.read(table, key);
                    await disk.delete(table, key);
                    const withoutEntry = await readBootProof(h.crm, pipeline, pipeline.bootData, bootReads, registryHash, readKey);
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
                expect(await h.store.saveReadiness({
                    ...readiness,
                    inputs: { ...inputs, action: canonical },
                    actionParams: JSON.parse(canonical.key).params,
                })).toBe(true);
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
                const action = { loadState: () => true };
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
        expect(String(getCrmOfflineBootNotice(owner))).toBe(restore
            ? "That page isn't saved on this device." : "");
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
    expect(await journal.setBootReady(owner, "/odoo", { generation, registryHash, resources: [] })).toBe(true);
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
        await journal.clearIfEmpty(owner, () => browser.localStorage.removeItem(offlineBusyKey(owner)));
    });

    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    expect(crm.offline.isOffline()).toBe(true);
    expect(crm.getOfflineIntake()).toMatchObject({ owner, companyIds: [1], ready: true, registryHash });
    expect(Boolean(crm.offline.getKeyedReadiness(CRM_OFFLINE_HANDLER))).toBe(false);
    expect(await crm.offline.submit(CRM_OFFLINE_HANDLER, {
        kind: "call_kw",
        params: {
            model: "crm.lead",
            method: "web_save",
            args: [[1], { name: "Saved offline" }],
            kwargs: { context: { allowed_company_ids: [1] }, specification: {} },
        },
        intake: "offline",
        onQueued: (entry) => (queued = entry),
    })).toEqual({ queued: true });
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
    await h.capture(() => selectTeam("South"), ({ teamId }) => teamId === 2);
    expect(browser.localStorage.getItem(LEGACY_TEAM)).toBe("2");
    await h.capture(() => switchView("list"));
    expect(".o_cp_team_switcher").toHaveText("South");
    expect(h.search().context.default_team_id).toBe(2);
    expect(h.search().context.default_team_ids).toEqual([2]);
    expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(["South lead"]);
    expect(h.requests.some((request) => typeof request === "string" && request.startsWith("/crm/offline/"))).toBe(false);
    expect(".o_crm_offline_status").toHaveCount(0);
    expect.verifySteps(["load action", "load views"]);
});

async function loadWebStartup(requireModule) {
    const response = await globalCachedFetch("/web/assets/debug/web.assets_web.js");
    const source = await response.text();
    const header = /^\*  Filepath: \/web\/static\/src\/start\.js +\*\n\*  Lines: (\d+) +\*\n\*+\/\n/m;
    const match = header.exec(source);
    if (!response.ok || !match) {
        throw new Error(`Could not load start.js from the web bundle (HTTP ${response.status})`);
    }
    const moduleSource = source.slice(match.index + match[0].length)
        .split("\n", Number(match[1]) + 1).join("\n");
    return new Function("define", moduleSource.replace(/^odoo\.define\(/, "return define("))(
        (_name, _deps, factory) => factory(requireModule)
    );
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
            return key === "addEventListener" ? value.bind(target) : value;
        },
    });
    const modules = {
        "@web/core/registry": { registry: new Registry() },
        "@web/core/services": { services: new Resource() },
        [journalModule]: {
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
        },
        "@web/env": {
            async mountComponent(Client) {
                const root = await mountWithCleanup(Client);
                return { app: getTestApp(), root };
            },
        },
    };
    const requireModule = (name) => modules[name] ?? loader.require(name);
    const load = (name) => (modules[name] = loader.factories.get(name).fn(requireModule));
    const { rpc } = load("@web/core/network/rpc");
    const scope = (modules[scopeModule] = loader.factories.get(scopeModule).fn((name) =>
        name === "@web/core/browser/browser" ? { browser: scopeBrowser, location: mockLocation } : requireModule(name)
    ));
    const { OfflinePlugin } = load("@web/core/offline/offline_plugin");
    load("@crm/offline/crm_offline_store");
    const { crmOfflineService } = load("@crm/offline/crm_offline_service");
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
    const { mountWebClient } = await loadWebStartup(requireModule);
    patchWithCleanup(odoo, { isReady: odoo.isReady });
    const { app } = await mountWebClient(WebClient);
    const crm = getService("crm_offline");
    await crm.initialization;
    await getService("action").doAction(useTestClientAction());
    return { app, crm, journal, owner, rpc, scope };
}

for (const resumeNotice of [false, true]) {
    test.config({ timeout: 60_000 });
    test(`An expired owner leaves a non-CRM screen ${resumeNotice ? "with" : "without"} a recovery notice`, async () => {
        const endpoint = "/web/session/get_session_info";
        const { app, crm, journal, owner, rpc, scope } = await setupExpiryPage();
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
        const previousBody = [...document.body.childNodes];
        after(() => document.body.replaceChildren(...previousBody));
        let login;
        patchWithCleanup(mockLocation, { assign: (url) => (login = url) });
        expect(crm.ownerActive).toBe(true);
        expect(crm.isCrmAction()).toBe(false);
        expect(".test_client_action").toHaveCount(1);

        await expect(rpc(endpoint, {}, { silent: true })).rejects.toThrow("Session expired");
        const recovery = await waitUntil(() => document.body.querySelector("main h1"));
        expect(app.destroyed).toBe(true);
        expect(document.body.querySelector(".test_client_action")).toBe(null);
        expect(recovery).toHaveText("Odoo is locked in this tab.");
        expect(crm.getStatus()).toMatchObject({ ownerActive: false, pending: 0 });
        expect(await journal.getOwnerEndNotice(owner.epoch)).toBe(resumeNotice);

        const url = new URL(await waitUntil(() => login, { message: "The ended tab did not open login" }), mockLocation.origin);
        expect(url.pathname).toBe("/web/login");
        expect([...url.searchParams]).toEqual(resumeNotice ? [["message", "Sign in again to send your changes"]] : []);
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
        const initial = await waitUntil(() => captures.find(({ pipeline }) => pipeline.teamId === first.teamId));
        const action = getService("action").currentController.action;
        const readKey = await getReadKey();
        const initialProof = await waitUntil(() => readBootProof(crm, first, initial.data,
            crm.pipelineBootReferences(first, null, action), registryHash, readKey));
        const initialInputs = initialProof.inputs;
        const next = await h.capture(() => selectTeam("South"), ({ teamId }) => teamId === 2);
        const capture = await waitUntil(() => captures.findLast((shell) =>
            shell === crm.pipelineShell && shell.pipeline.teamId === next.teamId
        ));
        const proof = await waitUntil(() => readBootProof(crm, next, capture.data,
            crm.pipelineBootReferences(next, initialProof, action), registryHash, readKey));
        const { inputs } = proof;
        expect(inputs.data).not.toEqual(initialInputs.data);

        const history = Reflect.get(globals, "history", window);
        const original = { state: history.state, url: Reflect.get(globals, "location", window).href };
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
        const ready = { scope, epoch: owner.epoch, generation, resources: [script.url], registryHash };
        const newReady = { ...ready, generation: successor };
        expect(await journal.setBootReady(owner, scope, ready, null)).toBe(true);
        expect(await store.saveReadiness({ ...ready, ...initialProof })).toBe(true);
        const checks = registry.category("offline_boot_checks");
        patchWithCleanup(checks, {
            get(key, ...args) {
                return ["web.menus", "web.translations"].includes(key) ? () => true : super.get(key, ...args);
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
                        const [{ table, key }] = inputs.data.filter(({ key }) =>
                            !initialInputs.data.some((reference) => reference.key === key)
                        );
                        await disk.delete(table, key);
                    }
                    port.postMessage({
                        type: "offline_precache_ack", scope, epoch: owner.epoch, registryHash,
                        requestId: message.requestId, ready: !verifying || scenario !== "assets",
                        generation: verifying ? generation : successor, previousGeneration: generation,
                        resources: verifying ? ready.resources : crm.bootAssets.map(({ url }) => url),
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
            capture.data = [{
                ...firstRead,
                committed() {
                    waiting.resolve();
                    return commit.promise;
                },
            }, ...rest];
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
        expect(messages.filter(({ type }) => type === "offline_precache").map((message) => message.generation))
            .toEqual(scenario === "assets" ? [generation, undefined] : [generation]);
        const published = await journal.getBootReadiness(scope, owner.epoch);
        const changedGeneration = ["assets", "generation"].includes(scenario);
        expect(published.generation).toBe(changedGeneration ? successor : generation);
        if (scenario === "assets") {
            expect(messages.find((message) => message.type === "offline_precache" && !message.generation).assets)
                .toEqual([font, script]);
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
