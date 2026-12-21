import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_FIELDS,
    CRM_OFFLINE_STATUS as S,
    getCrmOfflineCapability,
    getCrmOfflineFieldDecision,
} from "@crm/offline/crm_offline_capabilities";
import { installCrmOfflineGate } from "@crm/offline/crm_offline_gate";
import { CrmOfflineHelper } from "@crm/offline/crm_offline_helper";
import { CrmColumnProgress } from "@crm/views/crm_kanban/crm_column_progress";
import { CrmKanbanRenderer } from "@crm/views/crm_kanban/crm_kanban_renderer";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
import { crmListView } from "@crm/views/crm_list/crm_list_view";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { after, expect, getFixture, test } from "@odoo/hoot";
import { animationFrame, click, queryFirst, waitFor, waitForNone } from "@odoo/hoot-dom";
import { Component, t, useProps, xml } from "@odoo/owl";
import {
    allowTranslations,
    Command,
    defineModels,
    fields,
    findComponent,
    getService,
    makeTestApp,
    mockOffline,
    mockService,
    models,
    mountView,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
} from "@web/../tests/web_test_helpers";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { renderOfflineBootFallback } from "@web/core/offline/offline_scope";

const firstOutage = {
    degraded: true,
    protectOnline: false,
    secureContext: true,
    ownerActive: true,
    storageAvailable: true,
    strictDurability: true,
    keyAvailable: false,
    registryHash: "current",
    canWrite: true,
    recordKnown: true,
};

const readiness = {
    ready: true,
    v: 1,
    registry_hash: "current",
    unsafe_paths: [],
    onchange_fields: [],
};

test("Desktop protected controls need session readiness before a queue key", () => {
    const actions = [
        [A.QUICK_CREATE, { columnSaved: true, quickCreateViewSaved: true }],
        [A.KANBAN_PRIORITY, {}],
        [A.FORM_FIELD, { fieldName: "priority", fieldType: "selection" }],
        [A.STATUSBAR_STAGE, {
            record: { active: true, type: "opportunity", won_status: "pending" },
            stagesSaved: true,
        }],
    ];
    for (const [action, facts] of actions) {
        const context = { ...firstOutage, ...facts };
        expect(getCrmOfflineCapability(action, { ...context, degraded: false }).status).toBe(S.ONLINE);
        expect(getCrmOfflineCapability(action, context)).toEqual({
            status: S.UNAVAILABLE,
            reason: "not_ready",
        });
        expect(getCrmOfflineCapability(action, {
            ...context, readiness: { ...readiness, registry_hash: "previous" },
        }).reason).toBe("not_ready");
        expect(getCrmOfflineCapability(action, { ...context, readiness }).reason).toBe("key_unavailable");
        expect(getCrmOfflineCapability(action, { ...context, readiness, keyAvailable: true }).status).toBe(
            S.PROTECTED_WRITE
        );
    }
});

test("A refused form priority star exposes the field eligibility reason", () => {
    allowTranslations();
    const fixture = getFixture();
    fixture.innerHTML = `
        <div class="o_action o_form_view">
            <div class="o_field_widget" name="priority">
                <span class="o_priority_star" role="radio" tabindex="0" aria-checked="false"/>
            </div>
        </div>`;
    const star = fixture.querySelector(".o_priority_star");
    const reason = "The server can't receive offline changes yet.";
    const removeGate = installCrmOfflineGate({
        isActive: () => true,
        decide(action) {
            if (action === A.FORM_FIELD) {
                return getCrmOfflineFieldDecision("priority", { ...firstOutage, fieldType: "selection" });
            }
            return getCrmOfflineCapability(action, firstOutage);
        },
        announceReason: (message) => expect.step(String(message)),
    });
    after(removeGate);
    star.addEventListener("click", () => expect.step("activated"));
    star.click();
    expect(star.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(star.getAttribute("aria-describedby"))?.textContent).toBe(reason);
    expect.verifySteps([reason]);
});

const ready = { ...firstOutage, readiness, keyAvailable: true };
const opportunity = { active: true, type: "opportunity", won_status: "pending" };
const lost = { ...opportunity, active: false, won_status: "lost" };
const stageMove = { groupBy: "stage_id", recordsLoaded: true, targetStageSaved: true, stagesSaved: true };

function assertDecision(action, facts, status, reason = null) {
    expect(getCrmOfflineCapability(action, { ...ready, ...facts })).toEqual({ status, reason });
}

for (const action of [A.PIPELINE, A.LIST, A.SAVED_STATE, A.TEAM, A.LEAD, A.HISTORY, A.ACTIVITIES]) {
    test(`Saved ${action} requires a copy and the active owner`, () => {
        assertDecision(action, { saved: true, keyAvailable: false }, S.SUPPORTED_READ);
        assertDecision(action, { saved: false }, S.UNAVAILABLE, "not_saved");
        assertDecision(action, { saved: true, ownerActive: false }, S.UNAVAILABLE, "key_unavailable");
    });
}

const supportedWrites = [
    [A.FORM_SAVE, { values: { name: "Harbor", expected_revenue: 25 } }, { recordKnown: false }, "not_available"],
    [A.STATUSBAR_STAGE, { record: opportunity, stagesSaved: true }, { stagesSaved: false }, "not_saved"],
    [A.KANBAN_PRIORITY, {}, { canWrite: false }, "not_available"],
    [A.KANBAN_SALESPERSON, { salespeopleSaved: true }, { salespeopleSaved: false }, "not_saved"],
    [A.STAGE_MOVE, stageMove, { targetStageSaved: false }, "not_saved"],
    [A.QUICK_CREATE, { columnSaved: true, quickCreateViewSaved: true, values: { name: "Harbor" } }, { quickCreateViewSaved: false }, "not_saved"],
    [A.PENDING_STAGE_MOVE, { ...stageMove, pendingCreate: true }, { pendingCreate: false }, "pending_create"],
    [A.WON, { record: opportunity }, { record: { ...opportunity, type: "lead" } }, "not_available"],
    [A.RESTORE, { record: lost }, { record: opportunity }, "not_available"],
    [A.LOST, { record: opportunity, lostReasonsSaved: true }, { lostReasonsSaved: false }, "not_saved"],
    [A.ARCHIVE, { record: opportunity }, { record: lost }, "not_available"],
    [A.UNARCHIVE, { record: lost }, { record: opportunity }, "not_available"],
    [A.DELETE, {}, { recordKnown: false }, "not_available"],
    [A.NOTE, { threadSaved: true }, { threadSaved: false }, "not_saved"],
    [A.ACTIVITY_DONE, { activitySaved: true }, { activitySaved: false }, "not_saved"],
];
for (const [action, facts, missing, reason] of supportedWrites) {
    test(`Protected ${action} requires its saved facts and permissions`, () => {
        assertDecision(action, facts, S.PROTECTED_WRITE);
        assertDecision(action, { ...facts, ...missing }, S.UNAVAILABLE, reason);
        assertDecision(action, { ...facts, canWrite: false }, S.UNAVAILABLE, "not_available");
    });
}

test("Only a loaded card can move to a saved stage", () => {
    assertDecision(A.STAGE_DRAG, stageMove, S.LOCAL);
    assertDecision(A.STAGE_MOVE, { ...stageMove, recordsLoaded: false }, S.UNAVAILABLE, "not_saved");
    assertDecision(A.STAGE_DRAG, { ...stageMove, groupBy: "user_id" }, S.UNAVAILABLE, "not_available");
    assertDecision(A.PENDING_LEAD, { pendingCreate: true, saved: true }, S.SUPPORTED_READ);
    assertDecision(A.LEAD, { pendingCreate: true, saved: true }, S.UNAVAILABLE, "pending_create");
    assertDecision(A.FORM_SAVE, { pendingCreate: true }, S.UNAVAILABLE, "pending_create");
});

test("An outstanding state change blocks repeat actions on the lead", () => {
    for (const [action, record] of [
        [A.WON, opportunity], [A.RESTORE, lost], [A.LOST, opportunity],
        [A.ARCHIVE, opportunity], [A.UNARCHIVE, lost], [A.DELETE, opportunity],
    ]) {
        assertDecision(action, { record, pendingStateAction: true }, S.UNAVAILABLE, "pending_state_action");
    }
});

test("The durable journal and current guard report control protected intake", () => {
    for (const [facts, reason] of [
        [{ secureContext: false }, "insecure_context"],
        [{ ownerActive: false }, "key_unavailable"],
        [{ storageAvailable: false }, "storage_unavailable"],
        [{ strictDurability: false }, "durability"],
        [{ readiness: { ...readiness, ready: false } }, "not_ready"],
        [{ readiness: { ...readiness, v: 2 } }, "not_ready"],
        [{ readiness: { ...readiness, unsafe_paths: ["crm.lead.web_save"] } }, "unsafe"],
    ]) {
        assertDecision(A.FORM_SAVE, facts, S.UNAVAILABLE, reason);
        assertDecision(A.FORM_SAVE, { ...facts, degraded: false, protectOnline: true }, S.ONLINE);
    }
    const unsafeMulti = { ...readiness, unsafe_paths: ["crm.lead.web_save_multi"] };
    assertDecision(A.STAGE_MOVE, { ...stageMove, readiness: unsafeMulti }, S.PROTECTED_WRITE);
    assertDecision(A.STAGE_MOVE, { ...stageMove, readiness: unsafeMulti, multi: true }, S.UNAVAILABLE, "unsafe");
    assertDecision(A.FORM_CREATE, { degraded: false, protectOnline: true }, S.PROTECTED_WRITE);
    assertDecision(A.FORM_CREATE, {}, S.UNAVAILABLE, "needs_connection");
});

const fieldChoices = [
    ["stage_id", "many2one", "stagesSaved"],
    ["user_id", "many2one", "salespeopleSaved"],
    ["tag_ids", "many2many", "tagsSaved"],
    ["email_from", "char"], ["phone", "char"], ["priority", "selection"],
    ["name", "char"], ["expected_revenue", "monetary"],
];

test("Offline fields need the right type, saved choices and live onchange eligibility", () => {
    expect([...CRM_OFFLINE_FIELDS].sort()).toEqual(fieldChoices.map(([name]) => name).sort());
    for (const [name, fieldType, prerequisite] of fieldChoices) {
        const facts = { fieldType, ...(prerequisite ? { [prerequisite]: true } : {}) };
        const decide = (extra) => getCrmOfflineFieldDecision(name, { ...ready, ...facts, ...extra });
        expect(decide({ on_change: true })).toEqual({ status: S.PROTECTED_WRITE, reason: null });
        expect(decide({ fieldType: "one2many" }).reason).toBe("field_unavailable");
        expect(decide({ fieldReadonly: true }).reason).toBe("field_unavailable");
        expect(decide({ createsRelated: true }).reason).toBe("field_unavailable");
        expect(decide({ readiness: { ...readiness, onchange_fields: [name] } }).reason).toBe("onchange");
        if (prerequisite) {
            expect(decide({ [prerequisite]: false }).reason).toBe("not_saved");
        }
    }
    for (const [fieldName, fieldType] of [
        ["partner_id", "many2one"], ["team_id", "many2one"], ["company_id", "many2one"],
        ["type", "selection"], ["probability", "float"], ["source_id", "many2one"],
        ["lead_properties", "properties"], ["order_ids", "one2many"],
    ]) {
        assertDecision(A.FORM_FIELD, { fieldName, fieldType }, S.UNAVAILABLE, "field_unavailable");
    }
});

test("Tags link or unlink existing records and quick create cannot edit related records", () => {
    const facts = { fieldName: "tag_ids", fieldType: "many2many", tagsSaved: true };
    const tagCommands = [Command.link(7), Command.unlink(8)];
    assertDecision(A.FORM_FIELD, { ...facts, tagCommands }, S.PROTECTED_WRITE);
    assertDecision(A.FORM_SAVE, { ...facts, values: { tag_ids: tagCommands } }, S.PROTECTED_WRITE);
    for (const command of [Command.create({ name: "Extra" }), Command.set([7]), Command.clear(), Command.delete(7)]) {
        assertDecision(A.FORM_FIELD, { ...facts, tagCommands: [command] }, S.UNAVAILABLE, "field_unavailable");
    }
    const create = { columnSaved: true, quickCreateViewSaved: true, stagesSaved: true };
    assertDecision(A.QUICK_CREATE, { ...create, values: { name: "Harbor", expected_revenue: 5, priority: "2", email_from: "rep@example.test", phone: "555-0100" } }, S.PROTECTED_WRITE);
    assertDecision(A.QUICK_CREATE, { ...create, values: { stage_id: 1 } }, S.UNAVAILABLE, "field_unavailable");
});

test("Offline-only refusals do not change the healthy desktop path", () => {
    for (const [action, reason] of [
        [A.LIST_WRITE, "list_write"], [A.FORM_NEW, "needs_connection"],
        [A.RELATED_CREATE, "field_unavailable"], [A.SEARCH, "search_unavailable"],
        [A.LOAD_MORE, "not_saved"], [A.PROGRESS_FILTER, "search_unavailable"],
        [A.UNAVAILABLE_VIEW, "not_available"], [A.CONNECTION_ACTION, "needs_connection"],
    ]) {
        assertDecision(action, {}, S.UNAVAILABLE, reason);
        assertDecision(action, { degraded: false }, S.ONLINE);
    }
    assertDecision(A.RECOVERY, { ownerActive: false }, S.LOCAL);
    for (const action of [A.RAINBOWMAN, A.IMAGE]) {
        assertDecision(action, {}, S.OMITTED);
        assertDecision(action, { degraded: false }, S.ONLINE);
    }
    assertDecision(A.NOTE, { threadSaved: true, hasAttachments: true }, S.UNAVAILABLE, "needs_connection");
    assertDecision(A.ACTIVITY_DONE, { activitySaved: true, hasAttachments: true }, S.UNAVAILABLE, "needs_connection");
});

const pipeline = {
    path: "/odoo/crm",
    actionId: 17,
    viewType: "kanban",
    teamId: false,
    search: { key: "all", facets: [] },
    searchState: {},
    savedAt: 1,
};
const crmAction = { id: pipeline.actionId, res_model: "crm.lead", xml_id: "crm.crm_lead_action_pipeline" };

defineCrmModels();
class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
    _records = [{ id: 1, name: "New" }, { id: 2, name: "Qualified" }];
}
class CapabilityLead extends models.Model {
    _name = "crm.lead";
    stage_id = fields.Many2one({ relation: "crm.stage" });
    active = fields.Boolean({ default: true });
    type = fields.Selection({ selection: [["opportunity", "Opportunity"], ["lead", "Lead"]] });
    won_status = fields.Selection({ selection: [["pending", "Pending"], ["won", "Won"], ["lost", "Lost"]] });
}
defineModels([Stage, CapabilityLead]);

async function setupCoordinator({ readSaved } = {}) {
    allowTranslations();
    mockService("crm_offline", {
        secureContext: true,
        strictDurability: true,
        get ownerActive() {
            return this.state.ownerActive;
        },
        getStore: () => null,
        ...(readSaved && { readSaved }),
    });
    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    let controller = { action: crmAction };
    patchWithCleanup(getService("action"), {
        get currentController() {
            return controller;
        },
        get currentAction() {
            return Promise.resolve({ res_model: "res.partner" });
        },
    });
    const offline = getService(OfflinePlugin);
    let report = { ...readiness, lost_action_id: 42 };
    let quickCreateSaved = false;
    patchWithCleanup(offline, {
        getKeyedReadiness: () => report,
        isAvailableOffline(actionId, viewType) {
            return actionId === pipeline.actionId && viewType === "kanban_quick_create"
                ? quickCreateSaved
                : super.isAvailableOffline(...arguments);
        },
    });
    crm.verifiedHash = readiness.registry_hash;
    Object.assign(crm.state, {
        ownerActive: true,
        availability: true,
        keyAvailable: true,
        pipelines: [pipeline],
        lists: { stages: [{ id: 1 }, { id: 2 }], lostReasons: [{ id: 3 }] },
    });
    return {
        crm,
        setAction(action) {
            controller = { action };
            crm.syncGate();
        },
        setDegraded(degraded) {
            crm.state.crmLost = degraded;
            crm.syncGate();
        },
        setReport(next) {
            report = next;
        },
        saveQuickCreateView() {
            quickCreateSaved = true;
        },
    };
}

function activate(target, type = "click", options = {}) {
    const EventType = type === "submit" ? SubmitEvent : type === "keydown" ? KeyboardEvent : MouseEvent;
    return target.dispatchEvent(new EventType(type, { bubbles: true, cancelable: true, ...options }));
}

test("The CRM gate stops unsupported controls before they change state", async () => {
    const { crm, setAction, setDegraded } = await setupCoordinator();
    const fixture = getFixture();
    fixture.innerHTML = `
        <div class="o_action">
            <span id="original-hint">Online help</span>
            <a href="/odoo/crm" id="saved">Saved pipeline</a>
            <a href="/odoo/crm/999" id="unsaved" aria-describedby="original-hint">Unsaved lead</a>
            <a href="/odoo/crm?view_type=graph" id="graph">Graph</a>
            <button id="convert" data-hotkey="v" data-available-offline="">Convert</button>
            <form id="form"><button id="submit" type="submit">Schedule meeting</button></form>
        </div>
        <div class="o_menu_systray">
            <button id="activity">Activities</button><button id="share">Share</button>
        </div>
        <div class="o_burger_menu">
            <button class="o_sidebar_close" id="mobile-close">Close</button>
            <a class="o_app" href="/odoo/contacts" id="other-app">Contacts</a>
            <a role="menuitem" id="company">Switch company</a>
        </div>
        <div class="o-overlay-container">
            <button accesskey="g" id="generate">Generate leads</button>
            <div class="o-dropdown--kanban-record-menu"><a role="menuitem" id="card">Edit color</a></div>
            <a role="menuitem" id="review" data-available-offline="" data-crm-offline-action="recovery">Review</a>
            <button id="retry" data-available-offline="" data-crm-offline-action="recovery">Try again</button>
            <button id="install" data-available-offline="" data-crm-offline-action="recovery">Install CRM</button>
            <div class="o_dialog o_inactive_modal">
                <form id="lost-form" data-available-offline="" data-crm-offline-action="lost">
                    <button id="lost-confirm" type="submit" data-available-offline="" data-crm-offline-action="lost">Mark as Lost</button>
                </form>
                <button id="dialog-close" data-available-offline="" data-crm-offline-action="recovery">Close</button>
            </div>
        </div>
        <button id="outside">Outside CRM</button>`;
    const effects = [];
    for (const control of fixture.querySelectorAll("a,button,form")) {
        for (const type of ["click", "auxclick", "submit"]) {
            control.addEventListener(type, (ev) => {
                ev.preventDefault();
                if (ev.target === control) {
                    effects.push([control.id, type]);
                }
            });
        }
    }
    const keys = [];
    const recordKey = (ev) => keys.push(ev.key);
    window.addEventListener("keydown", recordKey);
    after(() => window.removeEventListener("keydown", recordKey));

    setDegraded(true);
    expect(crm.isCrmAction()).toBe(true);
    for (const id of ["convert", "activity", "share", "other-app", "company", "card", "graph"]) {
        expect(activate(queryFirst(`#${id}`))).toBe(false);
    }
    const unsaved = queryFirst("#unsaved");
    expect(activate(unsaved, "auxclick", { button: 1 })).toBe(false);
    expect(unsaved.getAttribute("aria-disabled")).toBe("true");
    const [originalId, reasonId] = unsaved.getAttribute("aria-describedby").split(" ");
    expect(originalId).toBe("original-hint");
    expect(document.getElementById(reasonId).textContent).toBe("Not saved on this device.");
    expect(String(crm.state.reason)).toBe("Not saved on this device.");
    expect(activate(queryFirst("#form"), "submit", { submitter: queryFirst("#submit") })).toBe(false);
    const altKey = !/Mac/i.test(navigator.userAgent);
    for (const key of ["v", "g"]) {
        expect(activate(window, "keydown", { key, code: `Key${key.toUpperCase()}`, altKey, ctrlKey: !altKey })).toBe(false);
        expect(String(crm.state.reason)).toBe("Needs a connection.");
    }
    expect(activate(unsaved, "keydown", { key: "Enter" })).toBe(false);
    expect(keys).toEqual([]);
    expect(effects).toEqual([]);

    queryFirst(".o_inactive_modal").classList.remove("o_inactive_modal");
    const allowed = ["saved", "mobile-close", "review", "retry", "install", "lost-confirm", "dialog-close", "outside"];
    for (const id of allowed) {
        activate(queryFirst(`#${id}`));
    }
    activate(queryFirst("#lost-form"), "submit", { submitter: queryFirst("#lost-confirm") });
    expect(effects).toEqual([...allowed.map((id) => [id, "click"]), ["lost-form", "submit"]]);
    setAction({ res_model: "res.partner" });
    expect(crm.isCrmAction()).toBe(false);
    expect(unsaved.getAttribute("aria-describedby")).toBe("original-hint");
    expect(unsaved.hasAttribute("aria-disabled")).toBe(false);
    expect(document.getElementById(reasonId)).toBe(null);
    activate(queryFirst("#other-app"));
    expect(effects.at(-1)).toEqual(["other-app", "click"]);
    setAction(crmAction);
    setDegraded(false);
    activate(queryFirst("#convert"));
    activate(window, "keydown", { key: "g" });
    expect(effects.at(-1)).toEqual(["convert", "click"]);
    expect(keys).toEqual(["g"]);
});

const readForm = `<form><sheet><field name="name"/></sheet></form>`;
function leadForm(header) {
    return `<form><header>${header}</header><sheet>
        <field name="active" invisible="1"/><field name="type" invisible="1"/>
        <field name="won_status" invisible="1"/><field name="name"/>
    </sheet></form>`;
}

test("Form buttons use the exact Lost action from readiness", async () => {
    const { crm, setDegraded, setReport } = await setupCoordinator();
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form", resModel: "crm.lead", resId: id,
        arch: leadForm(`
            <button name="42" type="action" string="Lost" class="btn-secondary" data-hotkey="l"/>
            <button name="43" type="action" string="Other action" class="btn-secondary" data-hotkey="o"/>
            <button name="action_set_won_rainbowman" type="object" string="Won" data-hotkey="w"/>`),
    });
    const lostButton = 'button[name="42"]';
    const otherButton = 'button[name="43"]';
    const wonButton = 'button[name="action_set_won_rainbowman"]';
    const small = getService("ui").isSmall;
    const overflow = ".o_statusbar_buttons .o-dropdown-caret";
    async function openOverflow() {
        if (small && !queryFirst(otherButton)) {
            await click(overflow);
            await waitFor(otherButton);
        }
    }
    expect(`${lostButton}.btn-secondary[data-hotkey="l"]`).toHaveCount(1);
    expect(`${lostButton}[data-crm-offline-action]`).toHaveCount(0);
    await openOverflow();
    setDegraded(true);
    await animationFrame();
    expect(`${lostButton}[data-available-offline][data-crm-offline-action="lost"][data-hotkey="l"]`).toHaveCount(1);
    expect(`${otherButton}.btn-secondary[data-hotkey="o"]:not([data-crm-offline-action])`).toHaveCount(1);
    expect(`${wonButton}[data-crm-offline-action="won"]`).toHaveCount(1);
    setReport({ ...readiness, lost_action_id: 43 });
    setDegraded(false);
    await animationFrame();
    await openOverflow();
    setDegraded(true);
    await animationFrame();
    expect(`${lostButton}[data-crm-offline-action]`).toHaveCount(0);
    expect(`${otherButton}[data-crm-offline-action="lost"]`).toHaveCount(1);
    crm.state.keyAvailable = false;
    await animationFrame();
    expect(`${otherButton}[data-crm-offline-action]`).toHaveCount(0);
});

test("The statusbar marks saved destinations, not the current stage", async () => {
    const { crm, setDegraded, setReport } = await setupCoordinator();
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", stage_id: 1, ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form", resModel: "crm.lead", resId: id,
        arch: leadForm(`<field name="stage_id" widget="statusbar" options="{'clickable': '1'}"/>`),
    });
    const small = getService("ui").isSmall;
    const stageToggle = ".o_statusbar_status button.dropdown-toggle:visible";
    const stageMarker = '[data-crm-offline-action="statusbar_stage"]';
    setDegraded(true);
    await animationFrame();
    if (small) {
        const button = queryFirst(stageToggle);
        expect(button.getAttribute("data-crm-offline-action")).toBe(A.STATUSBAR_STAGE);
        await click(button);
        const next = await waitFor(".o-dropdown-item:contains(Qualified)");
        expect(next.getAttribute("data-crm-offline-action")).toBe(A.STATUSBAR_STAGE);
        expect(`.o-dropdown-item${stageMarker}:contains(New)`).toHaveCount(0);
        crm.state.checking = true;
        expect(activate(next)).toBe(false);
        expect(next.getAttribute("aria-disabled")).toBe("true");
        crm.state.checking = false;
        setDegraded(false);
        if (next.isConnected) {
            await click(stageToggle);
        }
        await waitForNone(".o-dropdown-item:contains(Qualified)");
    } else {
        expect('button[role="radio"][aria-checked="true"]:not([data-crm-offline-action])').toHaveCount(1);
        expect(`button[data-value="2"]${stageMarker}`).toHaveCount(1);
    }
    setReport({ ...readiness, onchange_fields: ["stage_id"] });
    setDegraded(false);
    await animationFrame();
    setDegraded(true);
    await animationFrame();
    expect(stageMarker).toHaveCount(0);
});

test("Shared templates keep the web button rule outside CRM", async () => {
    const setOffline = mockOffline();
    const { setAction } = await setupCoordinator();
    setAction({ res_model: "res.partner" });
    const [id] = await getService("orm").create("res.partner", [{ name: "Customer" }]);
    await mountView({
        type: "form", resModel: "res.partner", resId: id,
        arch: `<form><header><button name="42" type="action" string="Other action" data-hotkey="l"/>
            </header><sheet><field name="name"/></sheet></form>`,
    });
    const button = 'button[name="42"][data-hotkey="l"]';
    expect(`${button}:enabled`).toHaveCount(1);
    expect(`${button}[data-crm-offline-action], ${button}[data-available-offline]`).toHaveCount(0);
    await setOffline(true);
    expect(`${button}.o_disabled_offline`).toHaveCount(1);
    expect(`${button}[data-crm-offline-action]`).toHaveCount(0);
});

const kanban = `<kanban quick_create="1">
    <templates><t t-name="card"><field name="name"/></t></templates>
</kanban>`;

test("Quick add gets a marker only for a saved view and open column", async () => {
    const { crm, setDegraded, saveQuickCreateView } = await setupCoordinator();
    await getService("orm").create("crm.lead", [{ name: "Harbor", stage_id: 1, ...opportunity }]);
    await mountView({
        type: "kanban", resModel: "crm.lead", groupBy: ["stage_id"],
        arch: kanban.replace("<kanban ", '<kanban js_class="crm_kanban" '),
        config: { actionId: pipeline.actionId },
    });
    const add = ".o_kanban_quick_add";
    expect(add).toHaveCount(1);
    setDegraded(true);
    await animationFrame();
    expect(`${add}[data-crm-offline-action]`).toHaveCount(0);
    saveQuickCreateView();
    setDegraded(false);
    await animationFrame();
    setDegraded(true);
    await animationFrame();
    expect(`${add}[data-available-offline][data-crm-offline-action="quick_create"]`).toHaveCount(1);
    crm.state.pipelines = [];
    await animationFrame();
    expect(`${add}[data-crm-offline-action]`).toHaveCount(0);
});

test("Progress and rotting handlers refuse direct calls only in degraded CRM", async () => {
    const { crm, setAction, setDegraded } = await setupCoordinator();
    const progress = Object.create(CrmColumnProgress.prototype);
    Object.defineProperties(progress, {
        env: { value: { crmOffline: crm } },
        props: { value: {
            group: { id: "stage" },
            onBarClicked: (bar) => expect.step(bar),
            onRotIconClicked: (group) => expect.step(group.id),
        } },
    });
    onRpc("crm.lead", () => expect.step("lead RPC"));
    setDegraded(true);
    for (const [method, args] of [["onBarClick", ["planned"]], ["onRottingIconClick", []]]) {
        crm.state.reason = "";
        await progress[method](...args);
        expect(String(crm.state.reason)).toBe("Search needs a connection.");
    }
    expect.verifySteps([]);
    setAction({ res_model: "res.partner" });
    await progress.onBarClick("planned");
    await progress.onRottingIconClick();
    expect.verifySteps(["planned", "stage"]);
    setAction(crmAction);
    setDegraded(false);
    await progress.onBarClick("today");
    await progress.onRottingIconClick();
    expect.verifySteps(["today", "stage"]);
});

test("After regrouping on a phone, only valid stage drops move cards", async () => {
    const { crm, setDegraded } = await setupCoordinator();
    const fixture = getFixture();
    fixture.innerHTML = `<div id="source"><div data-id="card"></div></div><div id="target" data-id="stage-2" class="o_kanban_hover"></div>`;
    const source = queryFirst("#source");
    const target = queryFirst("#target");
    const element = source.firstElementChild;
    const card = { id: "card" };
    const list = {
        resModel: "crm.lead", context: {}, isGrouped: true, orderBy: [], records: [card],
        groups: [{ value: 1, records: [card] }, { value: 2, records: [] }],
        groupByField: { name: "user_id", type: "many2one" },
        fields: { stage_id: {}, user_id: {} },
        model: {},
        moveRecords: (...args) => expect.step(args),
    };
    const archInfo = { fieldNodes: {}, recordsDraggable: true, groupsDraggable: true };
    const renderer = Object.create(CrmKanbanRenderer.prototype);
    Object.defineProperties(renderer, {
        env: { value: { crmOffline: crm } },
        props: { value: { list, archInfo } },
        uiService: { value: { isSmall: true } },
        toggleProcessing: { value: (id, processing) => expect.step([id, processing]) },
    });
    expect(renderer.canUseSortable).toBe(true);
    expect(renderer.canMoveRecords).toBe(false);
    setDegraded(true);
    expect(renderer.canMoveRecords).toBe(false);
    list.groupByField = { name: "stage_id", type: "many2one" };
    expect(renderer.canResequenceGroups).toBe(false);
    expect(renderer.canMoveRecords).toBe(true);
    archInfo.recordsDraggable = false;
    expect(renderer.canMoveRecords).toBe(false);
    archInfo.recordsDraggable = true;
    list.fields.stage_id.readonly = true;
    expect(renderer.canMoveRecords).toBe(false);
    list.fields.stage_id.readonly = false;

    source.classList.add("o_kanban_hover");
    await renderer.sortGroupDrop("stage-1", { element: source, parent: target });
    await renderer.sortRecordDrop("card", { element, parent: source });
    await renderer.sortRecordDrop("card", { element, parent: null });
    await renderer.sortRecordDrop("stale", { element, parent: target });
    expect.verifySteps([]);
    expect(source.contains(element)).toBe(true);
    await renderer.sortRecordDrop("card", { element, parent: target });
    expect.verifySteps([["card", true], [["card"], null, "stage-2"], ["card", false]]);
});

test("List and kanban search handlers refuse changes offline", async () => {
    const { crm, setDegraded } = await setupCoordinator();
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", stage_id: 1, ...opportunity }]);
    const common = {
        resModel: "crm.lead", config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
    };
    const listView = await mountView({ ...common, type: "list", arch: '<list js_class="crm_list" editable="bottom"><field name="name"/></list>' });
    const kanbanView = await mountView({
        ...common, type: "kanban", groupBy: ["stage_id"],
        arch: kanban.replace("<kanban ", '<kanban js_class="crm_kanban" '),
    });
    const list = findComponent(listView, (component) => component instanceof crmListView.Controller);
    const controller = findComponent(kanbanView, (component) => component instanceof crmKanbanView.Controller);
    const search = controller.env.searchModel;
    const root = controller.model.root;
    const [card] = root.records;
    expect(search instanceof CrmSearchModel).toBe(true);
    const writes = [];
    onRpc("crm.lead", /^(web_save|web_save_multi|web_unlink|action_archive|action_unarchive)$/, ({ method }) => writes.push(method));
    setDegraded(true);
    expect(list.model.listReadonly()).toBe(true);
    expect(list.isNewButtonAvailableOffline).toBe(false);
    expect(await list.createRecord()).toBe(false);
    expect(list.onClickSave()).toBe(false);
    expect(list.onDeleteSelectedRecords()).toBe(false);
    expect(search.search()).toBe(false);
    expect(String(crm.state.reason)).toBe("Search needs a connection.");
    expect(await search._updateSwitcherSelection(999)).toBe(false);
    expect(search.state.switcherTeamId).not.toBe(999);
    expect(await root._moveRecords([card.id], null, "missing-stage")).toBe(false);
    expect(await root._moveRecords(["retired-card"], null, card.group.id)).toBe(false);
    expect(await root._moveRecords([card.id], null, card.group.id)).toBe(false);
    expect(root.records).toEqual([card]);
    expect(writes).toEqual([]);
    expect((await getService("orm").read("crm.lead", [id], ["name"]))[0].name).toBe("Harbor");
});

for (const [reason, copy, alternatives] of [
    ["missing_pipeline", "This pipeline isn't saved on this device.", true],
    ["missing_lead", "This lead isn't saved on this device.", true],
    ["missing_history", "History isn't saved on this device.", false],
    ["history_gap", "Older messages aren't saved on this device.", false],
]) {
    test(`The missing-data helper shows ${reason} without a spinner`, async () => {
        const { crm, setDegraded } = await setupCoordinator();
        const token = crm.beginLoad();
        class Helper extends Component {
            static components = { CrmOfflineHelper };
            static template = xml`<div class="o_action">
                <span t-if="!this.props.alternatives">Lead details</span>
                <CrmOfflineHelper reason="this.props.reason" token="this.props.token" onBack="this.props.onBack"/>
            </div>`;
            props = useProps({
                reason: t.string(), token: t.object(), onBack: t.function().optional(), alternatives: t.boolean(),
            });
        }
        setDegraded(true);
        await mountWithCleanup(Helper, {
            props: { reason, token, alternatives, ...(alternatives && { onBack: () => expect.step("Back") }) },
        });
        expect(".o_crm_offline_helper [role=status]").toHaveText(copy);
        expect(".o_crm_offline_helper a[data-crm-offline-action=saved_state]").toHaveCount(Number(alternatives));
        if (alternatives) {
            await click(".o_crm_offline_helper button[data-available-offline]");
            expect.verifySteps(["Back"]);
        } else {
            expect(".o_action > span").toHaveText("Lead details");
        }
    });
}


test("A held lead read shows recovery controls before the server answers", async () => {
    const { crm, setDegraded } = await setupCoordinator({ readSaved: async () => undefined });
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor" }]);
    const respond = Promise.withResolvers();
    after(respond.resolve);
    onRpc("crm.lead", "web_read", async ({ parent }) => {
        setDegraded(true);
        await respond.promise;
        return parent();
    });
    onRpc("crm.lead", "web_onchange", () => expect.step("Unexpected create"));
    const mounting = mountView({
        type: "form", resModel: "crm.lead", resId: id,
        arch: readForm.replace("<form>", '<form js_class="crm_form">'),
    });
    await waitFor(".o_crm_offline_helper [role=status]");
    const view = await mounting;
    expect(".o_crm_offline_helper [role=status]").toHaveText("This needs the connection.");
    expect(".o_crm_offline_helper button[data-available-offline]").toHaveText("Back");
    expect(".o_crm_offline_helper a[data-available-offline]").toHaveCount(1);
    expect('.o_field_widget[name="name"] input').toHaveCount(0);
    const controller = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    expect(controller.create()).toBe(false);
    expect(String(crm.state.reason)).toBe("Needs a connection.");
    expect.verifySteps([]);
    respond.resolve();
    await waitFor('.o_field_widget[name="name"] input');
    expect('.o_field_widget[name="name"] input').toHaveValue("Harbor");
    expect(".o_crm_offline_helper").toHaveCount(0);
});

test("The boot fallback offers a marked Try again button", async () => {
    allowTranslations();
    const fixture = getFixture();
    const { lang, dir } = document.documentElement;
    after(() => Object.assign(document.documentElement, { lang, dir }));
    patchWithCleanup(document.body, { replaceChildren: (...children) => fixture.replaceChildren(...children) });
    await renderOfflineBootFallback();
    expect("main h1").toHaveText("The CRM can't open offline on this device yet. Open it once while connected.");
    expect("main button[data-available-offline]:enabled").toHaveText("Try again");
});


test("Chatter marks text notes and feedback, not messages or Schedule Next", async () => {
    let history;
    const { crm, setDegraded } = await setupCoordinator({
        readSaved: async (method) => method === "getHistory" ? history : undefined,
    });
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor" }]);
    const activityId = 11;
    const activity = { id: activityId, res_model: "crm.lead", res_id: id, summary: "Call Harbor", can_write: true, state: "planned" };
    history = { fields: {}, activities: { value: [activity], savedAt: Date.now() } };
    onRpc("/mail/store", async (request) => {
        const { params } = await request.json();
        const reads = params.fetch_params.filter((entry) => Array.isArray(entry));
        if (!reads.some(([kind]) => kind === "mail.thread")) {
            return;
        }
        return {
            "mail.thread": [{ id, model: "crm.lead", hasReadAccess: true, hasWriteAccess: true, activities: [activityId] }],
            "mail.activity": [activity],
            DataResponse: reads.filter(([kind]) => kind === "/mail/thread/messages").map(([, , id]) => ({ id, _resolve: true, messages: [] })),
        };
    });
    onRpc("/mail/message/post", () => expect.step("Unexpected message"));
    onRpc("mail.activity", "action_feedback", () => expect.step("Unexpected feedback"));
    await mountView({ type: "form", resModel: "crm.lead", resId: id, arch: readForm.replace("</form>", "<chatter/></form>") });
    await waitFor(".o-mail-Activity-markDone");
    crm.state.leadIds = new Set([id]);
    crm.state.historyControls = { leadId: id, activityIds: [activityId] };
    setDegraded(true);
    await animationFrame();
    expect('.o-mail-Chatter-logNote[data-available-offline][data-crm-offline-action="note"]').toHaveCount(1);
    expect('.o-mail-Chatter-sendMessage[data-crm-offline-action]').toHaveCount(0);
    await click(".o-mail-Chatter-logNote");
    const editor = '[data-crm-offline-editor="note"] .odoo-editor-editable, textarea[data-crm-offline-action="note"]';
    await waitFor(editor);
    expect(activate(queryFirst(editor), "keydown", { key: "a" })).toBe(true);
    expect('.o-mail-Activity-markDone[data-available-offline][data-crm-offline-action="activity_done"]').toHaveCount(1);
    await click(".o-mail-Activity-markDone");
    await waitFor(".o-mail-ActivityMarkAsDone");
    expect('.o-mail-ActivityMarkAsDone textarea[data-crm-offline-action="activity_done"]').toHaveCount(1);
    expect('.o-mail-ActivityMarkAsDone button[aria-label="Done"][data-available-offline]').toHaveCount(1);
    const schedule = queryFirst('.o-mail-ActivityMarkAsDone button[aria-label="Done and Schedule Next"]');
    expect(schedule.hasAttribute("data-crm-offline-action")).toBe(false);
    expect(activate(schedule)).toBe(false);
    expect.verifySteps([]);
});


test("A saved empty pipeline is not reported missing", async () => {
    let saved;
    const { crm, setDegraded } = await setupCoordinator({
        readSaved: async (method) => method === "getPipeline" ? saved : undefined,
    });
    const options = {
        type: "list", resModel: "crm.lead", className: "o_last_seen_list",
        arch: '<list js_class="crm_list"><field name="name"/></list>',
        config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
    };
    const online = await mountView(options);
    const controller = findComponent(online, (component) => component instanceof crmListView.Controller);
    const { config } = controller.model.root;
    saved = {
        ...pipeline,
        viewType: "list",
        searchState: controller.env.searchModel.exportState(),
        extent: { offset: config.offset, limit: config.limit },
        domain: config.domain,
        groupBy: config.groupBy,
        orderBy: config.orderBy,
    };
    crm.state.pipelines = [saved];
    setDegraded(true);
    const offline = await mountView(options);
    const restored = findComponent(offline, (component) => component instanceof crmListView.Controller);
    expect(restored.model.root.records).toEqual([]);
    expect(restored.model.helperReason()).toBe(undefined);
    expect(restored.model.crmRendered.root).toBe(restored.model.root);
    expect(".o_last_seen_list:last .o_list_renderer th[data-name=name]").toHaveCount(1);
    expect(".o_last_seen_list:last .o_data_row, .o_last_seen_list:last .o_crm_offline_helper").toHaveCount(0);
});
