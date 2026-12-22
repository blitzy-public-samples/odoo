import { crmModels } from "@crm/../tests/crm_test_helpers";
import { getCrmOfflineBootNotice } from "@crm/offline/crm_offline_boot_check";
import { openCrmOfflineStore } from "@crm/offline/crm_offline_store";
import { CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { after, animationFrame, before, expect, globals, queryAllTexts, queryOne, test, waitFor, waitUntil } from "@odoo/hoot";
import { mockFetch } from "@odoo/hoot-mock";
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
    makeMockServer,
    MockServer,
    mockService,
    models,
    mountWithCleanup,
    onRpc,
    pagerNext,
    patchWithCleanup,
    switchView,
} from "@web/../tests/web_test_helpers";
import { browser, location } from "@web/core/browser/browser";
import { Crypto, CRYPTO_ALGO } from "@web/core/crypto";
import { rpc } from "@web/core/network/rpc";
import { RPCCache } from "@web/core/network/rpc_cache";
import { getReadKey } from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { IndexedDB } from "@web/core/utils/indexed_db";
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
]);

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
            const scopedName = ["offline_queue", "crm_offline"].includes(name) ? prefix + name : name;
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

async function setupPipeline() {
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
        async recordPipelineRender(pipeline, token) {
            const saved = await super.recordPipelineRender(pipeline, token);
            if (saved) {
                acceptCapture?.(pipeline);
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
        open: (viewType, options, actionRequest = ACTION) =>
            action.doAction(actionRequest, { clearBreadcrumbs: true, viewType, ...options }),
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

test("Restore saved kanban filters, order and column openings", async () => {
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
    const saved = await h.capture(() => clickKanbanLoadMore(), ({ extent }) =>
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
    const loadMore = await waitFor(".o_kanban_load_more button");
    loadMore.click();
    await animationFrame();
    expect(".o_crm_offline_status_text").toHaveText(/Not saved on this device\./);
    expect(getKanbanRecordTexts()).toEqual(initial);
    expect(h.requests).toHaveLength(beforeRefusals);
});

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
    const h = await setupPipeline();
    const north = await h.capture(() => h.open("kanban"));
    expect(".o_cp_team_switcher").toHaveText("North");
    expect(h.search().context.default_team_id).toBe(1);
    expect(h.search().context.default_team_ids).toEqual([1]);
    const south = await h.capture(() => selectTeam("South"), ({ teamId }) => teamId === 2);
    expect(h.search().context.default_team_id).toBe(2);

    h.goOffline();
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
    expect(`${helper} [role=status]`).toHaveText("This pipeline isn't saved on this device.");
    expect(queryAllTexts(`${helper} nav a`)).toEqual(["Pipeline: South", "Pipeline: North"]);
    expect(h.search().getSavedPipeline()).toBe(undefined);
    await contains(`${helper} nav a:contains('North')`).click();
    await waitFor("[data-crm-pipeline-team='1'][aria-current='true']");
    expect(h.search().getSavedPipeline()).toEqual(north);
    expect(helper).toHaveCount(0);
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
    expect(".o_crm_offline_helper [role=status]").toHaveText("This pipeline isn't saved on this device.");
    expect(".o_crm_offline_helper nav a").toHaveCount(0);
});

async function warmRouteCache(registryHash) {
    const name = "crm-search-rpc";
    const key = await getReadKey();
    const codec = new Crypto(key);
    const disk = new IndexedDB(name, registryHash + CRYPTO_ALGO);
    const cache = RPCCache.forOfflineBoot(name, registryHash, key);
    const routeSlots = new Map();
    rpc.setCache({
        async read(table, key, fallback, settings) {
            if (!["/web/action/load", "get_views"].includes(table)) {
                return cache.read(table, key, fallback, settings);
            }
            const result = await fallback();
            const timestamp = Date.now();
            const entry = { data: await codec.encrypt(result), timestamp, expires: timestamp + 60000 };
            await disk.write(table, key, entry);
            routeSlots.set(table, { key, entry });
            return result;
        },
        invalidate: (tables) => cache.invalidate(tables),
    });
    after(() => rpc.setCache(null));
    return async (missing) => {
        if (missing) {
            const { key, entry } = routeSlots.get(missing);
            const request = JSON.parse(key);
            if (missing === "/web/action/load") {
                request.params.context.allowed_company_ids = [999];
            } else {
                request.params.kwargs.options.mobile = !request.params.kwargs.options.mobile;
            }
            await disk.write(missing, JSON.stringify(request), entry);
            await disk.delete(missing, key);
        }
        const cache = RPCCache.forOfflineBoot(name, registryHash, await getReadKey());
        rpc.setCache({
            read: (table, key, _fallback, settings) => cache.readDiskOnly(table, key, settings),
            invalidate: (tables) => cache.invalidate(tables),
        });
    };
}

for (const { title, request, warm, effective, missing, form, team, bothViewports } of [
    {
        title: "Redirect an unsaved CRM URL to the saved pipeline during boot checks",
        request: `${PATH}/999?debug=assets&view_type=form`,
        warm: "crm",
        effective: `${PATH}?debug=assets&view_type=kanban`,
        bothViewports: true,
    },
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
        effective: `/odoo/action-${PIPELINE}/1`,
        form: true,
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
]) {
    if (!bothViewports) {
        test.tags("desktop");
    }
    test(title, async () => {
        const h = await setupPipeline();
        const owner = h.crm.owner;
        const registryHash = "test-registry";
        const finishCapture = await warmRouteCache(registryHash);
        await h.capture(() => h.open("kanban", {}, warm));
        if (team) {
            await h.capture(() => selectTeam(team), ({ teamId }) => teamId === 2);
        }
        if (form) {
            expect(await h.store.saveLead(1, { records: [{ id: 1, name: "Quote A" }] })).toBe(true);
        }
        await finishCapture(missing);
        const context = {
            owner, scope: "/odoo", registryHash, resources: [], getCompanyIds: () => [1], readRouteRpc: rpc,
        };
        expect(await h.store.saveReadiness({ ...context, epoch: owner.epoch })).toBe(true);
        const root = document.documentElement;
        root.setAttribute("data-odoo-offline-epoch", owner.epoch);
        after(() => root.removeAttribute("data-odoo-offline-epoch"));
        // Hoot's history mock cannot change the native URL that the boot check reads.
        const history = Reflect.get(globals, "history", window);
        const original = { state: history.state, url: Reflect.get(globals, "location", window).href };
        history.replaceState(original.state, "", request);
        browser.history.replaceState(null, "", request);
        const bootCheck = registry.category("offline_boot_checks").get("crm");
        try {
            expect(await bootCheck({ ...context, owner: { ...owner, epoch: "stale-epoch" } })).toBe(false);
            expect(location.pathname + location.search).toBe(request);
            expect(await bootCheck(context)).toBe(!missing);
            const expected = new URL(effective ?? request, original.url);
            expect(location.pathname).toBe(expected.pathname);
            expect(location.search).toBe(expected.search);
        } finally {
            history.replaceState(original.state, "", original.url);
        }
        expect(String(getCrmOfflineBootNotice(owner))).toBe(effective?.includes("debug=assets")
            ? "That page isn't saved on this device." : "");
        expect(getCrmOfflineBootNotice({ ...owner, epoch: "stale-epoch" })).toBe("");
    });
}

test.tags("desktop");
test("Keep online team defaults and ordinary requests across pipeline views", async () => {
    browser.localStorage.setItem(LEGACY_TEAM, "999");
    const h = await setupPipeline();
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
});
