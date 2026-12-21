import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { crmOfflineReasons } from "@crm/offline/crm_offline_reasons";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { CrmControlPanel } from "@crm/views/crm_control_panel";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
import {
    after,
    animationFrame,
    expect,
    freezeTime,
    mockDate,
    mockLocale,
    press,
    queryAllTexts,
    queryOne,
    queryRect,
    test,
    waitFor,
} from "@odoo/hoot";
import { Component, xml } from "@odoo/owl";
import {
    contains,
    defineModels,
    fields,
    findComponent,
    getService,
    makeMockServer,
    makeTestApp,
    mockOffline,
    mountView,
    mockService,
    mountWithCleanup,
    models,
    onRpc,
    patchWithCleanup,
} from "@web/../tests/web_test_helpers";
import { ConnectionLostError, rpcBus } from "@web/core/network/rpc";
import { RPCCache } from "@web/core/network/rpc_cache";

const LEAD = "crm.lead";
const STATUS = ".o_crm_offline_status";
const LIVE = `${STATUS} [role='status']`;
const REVIEW = `${STATUS} button:text('Review')`;
const WHY = `${STATUS} button:text('Why are some actions unavailable?')`;
const MENU = ".o-overlay-container .o_crm_offline_review_menu[role='menu']";
const DIALOG = ".o-overlay-container .o_dialog [role='dialog'][aria-label='Review']";
const SAVED_AT = "2026-02-04T10:42:00";
const EARLIER = "2026-02-03T10:42:00";
const LOCKED = "Sign in again to send your changes";
const STORAGE = "This browser may clear saved changes if the device runs low on space.";
const EVICTED = "Some older leads were removed from this device to free space";
const NOT_READY = "The server can't receive offline changes yet. They will be sent when it can.";
const OPEN = "button:text('Open')";
const RETRY = "button:has(span:text('Try again'))";
const DISCARD = "button:text('Discard')";

class StatusWithBlockedControl extends Component {
    static components = { CrmOfflineStatus };
    static template = xml`
        <div dir="rtl">
            <button disabled="disabled">Convert to opportunity</button>
            <CrmOfflineStatus/>
        </div>`;
}

defineCrmModels();

async function startStatus({ scopedApp = false } = {}) {
    mockLocale("en-GB");
    mockDate(SAVED_AT, "Etc/UTC");
    freezeTime();
    mockService("crm_offline", {
        getStore: () => null,
        isCrmAction: () => true,
        refreshEntries: async () => {},
    });
    const server = await makeMockServer();
    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    patchWithCleanup(luxon.Settings, { defaultLocale: "en-GB" });
    const scope = { db: "crm", uid: 7, epoch: "active-epoch", state: "active" };
    crm.owner = scope;
    crm.state.ownerActive = true;
    let ready = true;
    patchWithCleanup(crm, {
        get ownerActive() {
            return this.state.ownerActive && this.owner?.epoch === scope.epoch;
        },
        isCrmApp: () => scopedApp,
    });
    patchWithCleanup(crm.offline, {
        getKeyedReadiness: () => (ready ? { ready: true, registryHash: "registry" } : null),
    });
    return {
        crm,
        server,
        scope,
        setReady: (value) => (ready = value),
    };
}

function save(key, id, values = { name: "Opportunity" }, details = {}) {
    return {
        key,
        state: "pending",
        time: Date.parse(`${SAVED_AT}Z`),
        creates: !id,
        value: {
            kind: "call_kw",
            request: {
                params: { model: LEAD, method: "web_save", args: [id ? [id] : [], values], kwargs: {} },
            },
        },
        ...details,
    };
}

function refusedNote(key, body) {
    return {
        key,
        state: "rejected",
        reason: "lead_unavailable",
        time: Date.parse(`${SAVED_AT}Z`),
        value: {
            kind: "message_post",
            request: { params: { thread_id: 9, post_data: { body } } },
        },
    };
}

function mountPanel() {
    return mountWithCleanup(CrmControlPanel, {
        componentEnv: { config: { breadcrumbs: [], noBreadcrumbs: true, viewType: "kanban" } },
        props: { display: { adaptToScroll: false } },
    });
}

function liveMessages() {
    return queryAllTexts(`${LIVE} > span`);
}

function watchProtectedRequests() {
    const routes = [];
    const listen = ({ detail }) => {
        if (detail.url.startsWith("/crm/offline/")) {
            routes.push(detail.url);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", listen);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", listen));
    return routes;
}

test.tags("desktop");
test("Show nothing on healthy desktop until there is a backlog", async () => {
    const routes = watchProtectedRequests();
    const { crm, setReady } = await startStatus();
    await mountPanel();
    const { onSource } = crm.cacheOptions(crm.beginLoad());
    onSource({ source: "ram", savedAt: Date.now() });
    crm.state.entries = [save("first", 1)];
    crm.offline.keyedSending.set({ name: "crm", key: "first", resend: false });
    await animationFrame();
    expect(`.o_control_panel ${STATUS}`).toHaveCount(0);
    expect(routes).toEqual([]);

    crm.state.entries = [save("first", 1), save("second", 2), save("third", 3)];
    await animationFrame();
    expect(liveMessages()).toEqual(["Sending 1 of 3"]);
    crm.offline.keyedSending.set(null);
    crm.state.entries = [...crm.state.entries, refusedNote("refused", "Own input")];
    await animationFrame();
    expect(liveMessages()).toEqual(["3 changes waiting to send", "1 change could not be sent"]);

    setReady(false);
    crm.state.crmLost = true;
    await animationFrame();
    expect(liveMessages()).toEqual([
        "3 changes waiting to send",
        "1 change could not be sent",
        NOT_READY,
        "Saved at 10:42",
    ]);
    expect(LIVE).toHaveAttribute("aria-live", "polite");
    expect(routes).toEqual([]);
});

test.tags("desktop");
test("Show pending field labels in the lead form status slot", async () => {
    const routes = watchProtectedRequests();
    const { crm, server } = await startStatus();
    onRpc(LEAD, "web_save", ({ args }) => {
        expect.step(args);
    });
    const [lead, other] = server.env[LEAD].create([{ name: "Orchard" }, { name: "Harbor" }]);
    await mountView({
        type: "form",
        resModel: LEAD,
        resId: lead,
        arch: `<form js_class="crm_form"><field name="name"/><field name="expected_revenue"/></form>`,
        noBreadcrumbs: true,
    });
    await contains(".o_field_widget[name='name'] input").edit("Orchard West");
    await contains(".o_form_button_save").click();
    expect.verifySteps([[[lead], { name: "Orchard West" }]]);
    expect(routes).toEqual([]);
    crm.state.entries = [
        save("edit", lead, { name: "Orchard South", expected_revenue: 30 }),
        save("revenue", lead, { expected_revenue: 35 }),
        save("other-lead", other, { email_from: "other@example.invalid" }),
    ];
    await animationFrame();
    const formStatus = `.o_form_view_container .o_control_panel ${LIVE}`;
    expect(".o_form_view_container .o_control_panel").toHaveCount(1);
    expect(formStatus).toHaveCount(1);
    expect(queryAllTexts(`${formStatus} > span`)).toEqual([
        "3 changes waiting to send",
        "Waiting to send: Opportunity, Expected Revenue",
    ]);
});

function makeCache() {
    const cache = new RPCCache("crm-status-test", 1, "00".repeat(32));
    let nextWrite = Promise.withResolvers();
    patchWithCleanup(cache.indexedDB, {
        async write(...args) {
            const result = await super.write(...args);
            nextWrite.resolve();
            nextWrite = Promise.withResolvers();
            return result;
        },
    });
    after(() => cache.indexedDB.deleteDatabase());
    return { cache, waitForWrite: () => nextWrite.promise };
}

for (const { source, preset, seed, age } of [
    { source: "ram", preset: "mobile", seed: SAVED_AT, age: "Saved at 10:42" },
    { source: "disk", preset: "desktop", seed: EARLIER, age: "Saved Tue 10:42" },
]) {
    test.tags(preset);
    test(`Keep the ${source.toUpperCase()} age until the network confirms the same lead`, async () => {
        const { crm } = await startStatus({ scopedApp: preset === "desktop" });
        await mountWithCleanup(CrmOfflineStatus);
        const { cache, waitForWrite } = makeCache();
        const result = [{ id: 7, name: "Harbor" }];
        const read = (fallback, settings) => cache.read("web_read", "7", fallback, settings);
        const type = source === "disk" ? "disk" : "ram";
        mockDate(seed, "Etc/UTC");
        const initialWrite = waitForWrite();
        await read(() => Promise.resolve(result), { type });
        if (type === "disk") {
            await initialWrite;
            cache.ramCache.invalidate();
        }
        mockDate("2026-02-04T11:30:00", "Etc/UTC");
        const options = crm.cacheOptions(crm.beginLoad());
        const seen = [];
        const settings = {
            type,
            update: "always",
            ignoreOfflineRefreshError: true,
            onSource(info) {
                seen.push(info);
                options.onSource(info);
            },
        };
        const failed = Promise.withResolvers();
        after(() => failed.resolve(result));
        expect(await read(() => failed.promise, settings)).toEqual(result);
        await animationFrame();
        expect(seen).toEqual([{ source, savedAt: Date.parse(`${seed}Z`) }]);
        expect(liveMessages()).toEqual([age]);
        failed.reject(new ConnectionLostError());
        mockDate("2026-02-04T16:00:00", "Etc/UTC");
        await animationFrame();
        expect(liveMessages()).toEqual([age]);

        const refresh = Promise.withResolvers();
        after(() => refresh.resolve(result));
        const networkTime = Date.now();
        const refreshWrite = waitForWrite();
        expect(await read(() => refresh.promise, settings)).toEqual(result);
        expect(liveMessages()).toEqual([age]);
        refresh.resolve(result);
        if (type === "disk") {
            await refreshWrite;
        }
        await animationFrame();
        expect(seen.at(-1)).toEqual({ source: "network", savedAt: networkTime });
        expect(STATUS).toHaveCount(0);
    });
}

test.tags("mobile");
test("Ignore age reports for a retired load, company scope or owner", async () => {
    const { crm, scope } = await startStatus();
    await mountWithCleanup(CrmOfflineStatus);
    const disk = { source: "disk", savedAt: Date.parse(`${EARLIER}Z`) };
    const ram = { source: "ram", savedAt: Date.now() };
    const old = crm.cacheOptions(crm.beginLoad()).onSource;
    const current = crm.cacheOptions(crm.beginLoad()).onSource;
    current(ram);
    old(disk);
    old({ source: "network", savedAt: Date.now() });
    await animationFrame();
    expect(liveMessages()).toEqual(["Saved at 10:42"]);

    const companies = crm.companySelection;
    crm.companySelection = [8, ...companies];
    current(disk);
    await animationFrame();
    expect(liveMessages()).toEqual(["Saved at 10:42"]);
    crm.companySelection = companies;
    rpcBus.trigger("CLEAR-CACHES");
    current(disk);
    await animationFrame();
    expect(STATUS).toHaveCount(0);

    const next = crm.cacheOptions(crm.beginLoad()).onSource;
    next(disk);
    await animationFrame();
    expect(liveMessages()).toEqual(["Saved Tue 10:42"]);
    crm.state.crmLost = true;
    crm.onOwnerEnded(scope, "versionchange");
    next(ram);
    await animationFrame();
    expect(liveMessages()).toEqual([LOCKED]);
    expect(REVIEW).toHaveCount(0);
});

test.tags("mobile");
test("Keep reasons reachable when a native button is disabled", async () => {
    const { crm } = await startStatus();
    crm.owner = null;
    crm.secureContext = false;
    crm.state.crmLost = true;
    patchWithCleanup(crm, {
        getUnavailableReasons: () => ["Needs a connection.", "Needs a connection."],
    });
    await mountWithCleanup(StatusWithBlockedControl);
    expect(liveMessages()).toEqual(["Offline mode needs a secure (https) connection."]);
    expect("button:text('Convert to opportunity')").not.toBeEnabled();
    expect(WHY).toHaveAttribute("data-available-offline");
    expect(WHY).toHaveAttribute("aria-expanded", "false");
    expect(queryRect(WHY).height).toBeGreaterThan(43);
    expect(STATUS).toHaveStyle({ overflowWrap: "anywhere" });
    queryOne(WHY).focus();
    expect(WHY).toBeFocused();
    await contains(WHY).click();
    expect(WHY).toHaveAttribute("aria-expanded", "true");
    const reasons = `${STATUS} .o_crm_offline_status_reasons > li`;
    expect(reasons).toHaveCount(1);
    expect(reasons).toHaveAttribute("dir", "auto");
    expect(reasons).toHaveText("Needs a connection.");
    crm.announceReason("Needs a connection.");
    await animationFrame();
    expect(LIVE).toHaveAttribute("aria-live", "polite");
    expect(liveMessages()).toEqual(["Needs a connection."]);
});

function reviewRow(container, action) {
    return `${container} .o_crm_offline_review_entry:has(strong:text('${action}'))`;
}

class StatusStage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
}

class StatusLead extends models.Model {
    _name = LEAD;
    stage_id = fields.Many2one({ relation: "crm.stage" });
    priority = fields.Selection({ selection: [["0", "Normal"], ["1", "High"]] });
    is_rotting = fields.Boolean();
}

async function mountStatusKanban({ rotting = false } = {}) {
    defineModels([StatusStage, StatusLead]);
    const setOffline = mockOffline();
    const { crm, server } = await startStatus();
    const [stage] = server.env["crm.stage"].create([{ name: "New" }]);
    const [lead] = server.env[LEAD].create([
        { name: "Harbor", stage_id: stage, priority: "1", is_rotting: rotting },
        { name: "Orchard", stage_id: stage, priority: "0" },
    ]);
    const view = await mountView({
        type: "kanban",
        resModel: LEAD,
        groupBy: ["stage_id"],
        arch: `<kanban js_class="crm_kanban">
            <progressbar field="priority" colors='{"1":"success","0":"warning"}'/>
            <templates><t t-name="card"><field name="name"/></t></templates>
        </kanban>`,
        config: { actionId: 17, actionXmlId: "crm.crm_lead_action_pipeline" },
        noBreadcrumbs: true,
    });
    const controller = findComponent(view, (component) => component instanceof crmKanbanView.Controller);
    await waitFor(".o_column_progress .o_bar_has_records.bg-success");
    async function goOffline() {
        crm.state.entries = [save("edit", lead, { name: "Harbor West" })];
        const search = controller.env.searchModel;
        const { domain, groupBy } = controller.model.root;
        const pipeline = {
            actionId: 17, path: "/odoo/crm", viewType: "kanban", teamId: false,
            search: search.getCurrentSearch(), searchState: search.exportState(), domain, groupBy,
            savedAt: Date.now(),
        };
        search.state.savedPipeline = { generation: crm.generation, pipeline };
        await setOffline(true);
        crm.state.ages.view = pipeline.savedAt;
        await animationFrame();
    }
    return { crm, controller, lead, goOffline };
}

function centerHit(selector) {
    const { left, top, width, height } = queryRect(selector);
    return document.elementFromPoint(left + width / 2, top + height / 2);
}

test.tags("mobile");
test("Show saved age, reasons and Review in the degraded CRM kanban control panel", async () => {
    const { crm, lead, goOffline } = await mountStatusKanban();
    patchWithCleanup(crm, { readReviewLeads: async () => new Map([[lead, "Harbor"]]) });
    await goOffline();

    const kanbanLive = `.o_kanban_view .o_control_panel ${LIVE}`;
    expect(kanbanLive).toHaveCount(1);
    expect(kanbanLive).toHaveAttribute("aria-live", "polite");
    expect(liveMessages()).toEqual([
        "1 change waiting to send", "Waiting for the connection.", "Saved at 10:42",
    ]);
    expect(WHY).toHaveAttribute("data-available-offline");
    expect(WHY).toHaveAttribute("data-crm-offline-action", "recovery");
    expect(WHY).toHaveAttribute("aria-expanded", "false");
    const { width, height } = queryRect(WHY);
    expect(width >= 24 && height >= 24).toBe(true);
    expect(queryOne(WHY).contains(centerHit(WHY))).toBe(true);
    queryOne(WHY).focus();
    expect(WHY).toBeFocused();
    await press("Enter");
    await animationFrame();
    expect(WHY).toHaveAttribute("aria-expanded", "true");
    expect(`${STATUS} .o_crm_offline_status_reasons li:text('Search needs a connection.')`).toHaveCount(1);
    await contains(WHY).click();

    expect(REVIEW).toHaveAttribute("aria-haspopup", "dialog");
    expect(REVIEW).toHaveAttribute("data-available-offline");
    expect(REVIEW).toHaveAttribute("data-crm-offline-action", "recovery");
    await contains(REVIEW).click();
    const row = reviewRow(DIALOG, "Edit a lead");
    await waitFor(`${row} ${OPEN}`);
    expect(`${row} time`).toHaveAttribute("datetime", `${SAVED_AT}.000Z`);
    expect(`${row} span:text('Harbor')`).toHaveCount(1);
    expect(`${row} span:text('Waiting to send')`).toHaveCount(1);
    expect(`${row} button`).toHaveCount(1);
    expect(`${row} ${OPEN}`).toBeEnabled();
    expect(`${row} ${OPEN}`).toHaveAttribute("data-available-offline");
    expect(`${row} ${OPEN}`).toHaveAttribute("data-crm-offline-action", "recovery");
    const close = `${DIALOG} footer button:text('Close')`;
    expect(close).toHaveAttribute("data-available-offline");
    expect(close).toHaveAttribute("data-crm-offline-action", "recovery");
    await contains(close).click();
    expect(DIALOG).toHaveCount(0);
});

for (const hasCounts of [true, false]) {
    test.tags("mobile");
    test(`Refuse the offline progress filter ${hasCounts ? "with" : "without"} segment counts`, async () => {
        const { crm, controller, goOffline } = await mountStatusKanban();
        const { progressBarState } = controller;
        const loadedCounts = progressBarState._pbCounts;
        await goOffline();
        if (hasCounts) {
            progressBarState._pbCounts = loadedCounts;
        } else {
            await progressBarState.loadProgressBar(controller.model.root);
        }
        await animationFrame();
        const cards = ".o_kanban_group .o_kanban_record";
        const bar = `.o_kanban_group .o_column_progress .o_bar_has_records${hasCounts ? ".bg-success" : "[role='button']"}`;
        const before = queryAllTexts(cards);
        expect(before).toHaveLength(2);
        const target = queryOne(bar);
        expect(target.contains(centerHit(bar))).toBe(true);
        expect(bar).toHaveAttribute("aria-disabled", "true");
        expect(document.getElementById(target.getAttribute("aria-describedby"))).toHaveText("Search needs a connection.");
        await contains(bar).click();
        expect(liveMessages()).toEqual([
            "1 change waiting to send", "Search needs a connection.", "Saved at 10:42",
        ]);
        expect(".o_column_progress .progress-bar-striped").toHaveCount(0);
        expect(queryAllTexts(cards)).toEqual(before);
        crm.state.reason = "";
        target.focus();
        expect(bar).toBeFocused();
        await press("Enter");
        await animationFrame();
        expect(liveMessages()).toInclude("Search needs a connection.");
    });
}

test("Refuse the rotting badge filter while the CRM pipeline is degraded", async () => {
    const { crm, controller, goOffline } = await mountStatusKanban({ rotting: true });
    const badge = ".o_kanban_header .badge.text-bg-danger";
    const cards = ".o_kanban_group .o_kanban_record";
    const reason = String(crmOfflineReasons.search_unavailable);
    expect(badge).toHaveText("1");
    for (const attribute of ["role", "tabindex", "data-crm-offline-action", "aria-disabled", "aria-describedby"]) {
        expect(badge).not.toHaveAttribute(attribute);
    }

    const { progressBarState } = controller;
    const loadedCounts = progressBarState._pbCounts;
    await goOffline();
    progressBarState._pbCounts = loadedCounts;
    await animationFrame();
    const before = queryAllTexts(cards);
    expect(before).toHaveLength(2);
    const target = queryOne(badge);
    expect(target.contains(centerHit(badge))).toBe(true);
    expect(badge).toHaveAttribute("role", "button");
    expect(badge).toHaveAttribute("tabindex", "0");
    expect(badge).toHaveAttribute("aria-disabled", "true");
    expect(document.getElementById(target.getAttribute("aria-describedby"))?.textContent).toBe(reason);
    expect(LIVE).toHaveAttribute("aria-live", "polite");

    const requests = [];
    const listen = ({ detail }) => requests.push(detail.url);
    rpcBus.addEventListener("RPC:REQUEST", listen);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", listen));
    for (const activate of [() => contains(`${badge} b`).click(), () => press("Enter")]) {
        crm.state.reason = "";
        await animationFrame();
        expect(liveMessages()).not.toInclude(reason);
        target.focus();
        expect(badge).toBeFocused();
        await activate();
        await animationFrame();
        expect(liveMessages()).toInclude(reason);
        expect(progressBarState.rotIsFiltered).toEqual({});
        expect(queryAllTexts(cards)).toEqual(before);
        expect(requests).toEqual([]);
    }
});

test.tags("desktop");
test("Review authorized leads in the desktop menu and send a retry to the tail", async () => {
    const { crm } = await startStatus();
    const visible = save("visible", 1);
    const hidden = save("hidden", 2, { priority: "1" });
    const refused = save("create", null, { name: "Own opportunity" }, { state: "rejected", reason: "state" });
    const blocked = save("move", null, { stage_id: 8 }, {
        creates: false,
        state: "blocked",
        dependency: refused.key,
    });
    const note = refusedNote("note", "<p>&lt;em&gt;My note&lt;/em&gt;</p>");
    patchWithCleanup(crm, {
        readReviewLeads(ids) {
            expect.step(ids);
            return new Map([[1, "Harbor"]]);
        },
    });
    patchWithCleanup(crm.offline, {
        retryKeyed(handler, key) {
            expect.step([handler, key]);
            crm.state.entries = crm.state.entries.filter((entry) => entry.key !== key);
            crm.state.entries.push({ ...note, key: "new-note", state: "pending", reason: undefined });
            return Promise.resolve({ queued: true });
        },
        discardKeyed(handler, key) {
            expect.step([handler, key]);
            crm.state.entries = crm.state.entries.filter((entry) => entry.key !== key && entry.dependency !== key);
            return Promise.resolve(true);
        },
    });
    patchWithCleanup(crm.action, {
        doAction(action) {
            expect.step([action.res_model, action.res_id]);
        },
    });
    await mountPanel();
    crm.state.entries = [visible, hidden, refused, blocked, note];
    await animationFrame();
    expect(REVIEW).toHaveAttribute("data-available-offline");
    await contains(REVIEW).click();
    await waitFor(`${MENU} ${OPEN}`);
    expect.verifySteps([[1, 2]]);
    const visibleRow = `${reviewRow(MENU, "Edit a lead")}:has(span:text('Harbor'))`;
    const hiddenRow = `${reviewRow(MENU, "Edit a lead")}:not(:has(span:text('Harbor')))`;
    const refusedRow = reviewRow(MENU, "Create an opportunity");
    const blockedRow = reviewRow(MENU, "Move to another stage");
    const noteRow = reviewRow(MENU, "Log a note");
    expect(`${MENU} .o_crm_offline_review`).toHaveClass("text-start");
    expect(`${visibleRow} time`).toHaveAttribute("datetime", `${SAVED_AT}.000Z`);
    expect(`${visibleRow} span:text('Waiting to send')`).toHaveCount(1);
    expect(`${visibleRow} ${OPEN}`).toHaveAttribute("data-available-offline");
    expect(`${visibleRow} ${OPEN}`).toHaveClass("btn btn-secondary");
    expect(`${visibleRow} ${RETRY}, ${visibleRow} ${DISCARD}, ${hiddenRow} button`).toHaveCount(0);
    expect(queryAllTexts(`${blockedRow} p`)).toEqual(["Waits for: Create an opportunity", "Your input"]);
    expect(`${blockedRow} ${RETRY}, ${refusedRow} ${OPEN}, ${noteRow} ${OPEN}`).toHaveCount(0);
    expect(`${refusedRow} ${DISCARD}`).toHaveAttribute("data-available-offline");
    const noteInput = `${noteRow} .o_crm_offline_review_input`;
    expect(noteInput).toHaveText("<em>My note</em>");
    expect(noteInput).toHaveStyle({ whiteSpace: "pre-wrap" });
    expect(`${noteInput} em`).toHaveCount(0);
    expect(`${noteRow} span:text('Not sent')`).toHaveCount(1);
    expect(`${noteRow} p:text('This lead is no longer available to you.')`).toHaveCount(1);
    expect(`${noteRow} ${RETRY}`).toHaveAttribute("data-available-offline");
    expect(`${noteRow} span:text('Sends after your later changes.')`).toHaveCount(1);
    await contains(`${noteRow} ${RETRY}`).click();
    expect.verifySteps([["crm", "note"], [1, 2, 9]]);
    expect(`${noteRow} ${RETRY}, ${noteRow} ${DISCARD}`).toHaveCount(0);
    expect(crm.getEntries().at(-1).key).toBe("new-note");
    await contains(`${refusedRow} ${DISCARD}`).click();
    expect.verifySteps([["crm", "create"]]);
    expect(`${refusedRow}, ${blockedRow}`).toHaveCount(0);

    const close = `${MENU} button:text('Close')`;
    expect(close).toHaveAttribute("data-available-offline");
    queryOne(close).focus();
    expect(close).toBeFocused();
    await contains(close).click();
    expect(MENU).toHaveCount(0);
    await contains(REVIEW).click();
    await waitFor(`${visibleRow} ${OPEN}`);
    expect.verifySteps([[1, 2, 9]]);
    await contains(`${visibleRow} ${OPEN}`).click();
    expect.verifySteps([[1], [LEAD, 1]]);
    expect(MENU).toHaveCount(0);
});

test.tags("mobile");
test("Hide old lead names, work and storage notices in the mobile review", async () => {
    const { crm, scope } = await startStatus();
    crm.state.persistence = false;
    crm.state.evicted = true;
    const old = Promise.withResolvers();
    const fresh = Promise.withResolvers();
    after(() => {
        old.resolve(new Map());
        fresh.resolve(new Map());
    });
    const originalScope = crm.reviewLeadScope();
    patchWithCleanup(crm, {
        readReviewLeads(ids, reviewScope) {
            expect.step(ids);
            return reviewScope === originalScope ? old.promise : fresh.promise;
        },
    });
    await mountWithCleanup(CrmOfflineStatus);
    crm.state.entries = [save("waiting", 1)];
    await animationFrame();
    expect(REVIEW).toHaveAttribute("aria-haspopup", "dialog");
    await contains(REVIEW).click();
    await waitFor(DIALOG);
    expect.verifySteps([[1]]);
    expect(`${DIALOG} p:text('${STORAGE}')`).toHaveCount(1);
    expect(`${DIALOG} p:text('${EVICTED}')`).toHaveCount(1);
    expect(`${DIALOG} ${OPEN}, ${DIALOG} ${RETRY}, ${DIALOG} ${DISCARD}`).toHaveCount(0);
    crm.state.readRevision++;
    await animationFrame();
    expect.verifySteps([[1]]);
    old.resolve(new Map([[1, "Name from old scope"]]));
    await animationFrame();
    expect(`${DIALOG} span:text('Name from old scope'), ${DIALOG} ${OPEN}`).toHaveCount(0);

    crm.state.pauseReason = "session_expired";
    fresh.resolve(new Map([[1, "Private lead"]]));
    await animationFrame();
    expect(liveMessages()).toEqual([LOCKED]);
    expect(REVIEW).toHaveCount(0);
    expect(`${DIALOG} .o_crm_offline_review`).toHaveText(LOCKED);
    expect(`${DIALOG} .o_crm_offline_review_entry, ${DIALOG} ${OPEN}, ${DIALOG} ${RETRY}, ${DIALOG} ${DISCARD}`).toHaveCount(0);

    crm.onOwnerEnded(scope, "versionchange");
    await animationFrame();
    expect(`${DIALOG} .o_crm_offline_review`).toHaveText(LOCKED);
    expect(crm.getEntries()).toEqual([]);
    const close = `${DIALOG} footer button:text('Close')`;
    expect(close).toHaveAttribute("data-available-offline");
    await press("Tab");
    await animationFrame();
    expect(queryOne(DIALOG).contains(document.activeElement)).toBe(true);
    await contains(close).click();
    expect(DIALOG).toHaveCount(0);
});
