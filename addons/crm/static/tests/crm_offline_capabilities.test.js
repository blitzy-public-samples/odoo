import { submitCrmOperation } from "@crm/offline/crm_keyed_orm";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_FIELDS,
    CRM_OFFLINE_STATUS as S,
    getCrmOfflineCapability,
    getCrmOfflineFieldDecision,
} from "@crm/offline/crm_offline_capabilities";
import { installCrmOfflineGate } from "@crm/offline/crm_offline_gate";
import { CrmOfflineHelper } from "@crm/offline/crm_offline_helper";
import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { CrmControlPanel } from "@crm/views/crm_control_panel";
import { CrmColumnProgress } from "@crm/views/crm_kanban/crm_column_progress";
import { CrmKanbanRenderer } from "@crm/views/crm_kanban/crm_kanban_renderer";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
import { crmListView } from "@crm/views/crm_list/crm_list_view";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { insertText } from "@mail/../tests/mail_test_helpers";
import { Store as MailStoreData } from "@mail/../tests/mock_server/store";
import { LONG_PRESS_DELAY } from "@mail/utils/common/hooks";
import { after, expect, getFixture, test, waitUntil } from "@odoo/hoot";
import { animationFrame, click, pointerDown, pointerUp, queryFirst, rightClick, waitFor, waitForNone } from "@odoo/hoot-dom";
import { advanceTime, runAllTimers } from "@odoo/hoot-mock";
import { Component, t, useProps, xml } from "@odoo/owl";
import {
    allowTranslations,
    Command,
    contains,
    defineActions,
    defineModels,
    destroyApp,
    fields,
    findComponent,
    getService,
    makeTestApp,
    MockServer,
    mockOffline,
    mockService,
    models,
    mountView,
    mountWebClient,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
    preloadBundle,
} from "@web/../tests/web_test_helpers";
import { isMobileOS } from "@web/core/browser/feature_detection";
import { emojiLoader } from "@web/core/emoji_picker/emoji_loader";
import { rpcBus } from "@web/core/network/rpc";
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
    partner_id = fields.Many2one({ relation: "res.partner" });
    active = fields.Boolean({ default: true });
    type = fields.Selection({ selection: [["opportunity", "Opportunity"], ["lead", "Lead"]] });
    won_status = fields.Selection({ selection: [["pending", "Pending"], ["won", "Won"], ["lost", "Lost"]] });
    _views = {
        "form,capability_quick_create": '<form><field name="name"/></form>',
        kanban: `<kanban js_class="crm_kanban" default_group_by="stage_id" quick_create_view="capability_quick_create">
            <templates><t t-name="card"><field name="name"/></t></templates>
        </kanban>`,
    };
}
defineModels([Stage, CapabilityLead]);

async function setupCoordinator({ readSaved, store = null, standalone = true } = {}) {
    patchWithCleanup(window, { indexedDB: undefined });
    allowTranslations();
    mockService("crm_offline", {
        secureContext: true,
        strictDurability: true,
        get ownerActive() {
            return this.state.ownerActive;
        },
        getStore: () => store,
        ...(readSaved && { readSaved }),
    });
    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    let controller = { action: crmAction };
    if (standalone) {
        patchWithCleanup(getService("action"), {
            get currentController() {
                return controller;
            },
            get currentAction() {
                return Promise.resolve({ res_model: "res.partner" });
            },
        });
    }
    const offline = getService(OfflinePlugin);
    let report = readiness;
    patchWithCleanup(offline, { getKeyedReadiness: () => report });
    crm.verifiedHash = readiness.registry_hash;
    Object.assign(crm.state, {
        ownerActive: true,
        availability: true,
        keyAvailable: true,
        pipelines: standalone ? [pipeline] : [],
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
    };
}

test("A CRM write checks unsafe paths once at intake and falls back only while healthy", async () => {
    const { crm, setDegraded, setReport } = await setupCoordinator();
    patchWithCleanup(crm, { isPhoneOrApp: () => true });
    crm.owner = { db: "crm-capability", uid: 1, epoch: "intake" };
    after(crm.setViewContext({ operationFacts: () => ({ canWrite: true, recordKnown: true }) }));
    const unsafeReport = {
        ...readiness,
        get unsafe_paths() {
            expect.step("unsafe paths");
            return ["crm.lead.web_save"];
        },
    };
    const config = crm.offline._keyedConfigs.get("crm");
    config.assurance = unsafeReport;
    setReport(unsafeReport);
    const result = [{ id: 1, name: "Harbor" }];
    const send = async () => {
        expect.step("baseline write");
        return result;
    };
    const op = {
        kind: "call_kw",
        params: {
            model: "crm.lead",
            method: "web_save",
            args: [[1], { name: "Harbor" }],
            kwargs: { context: { allowed_company_ids: crm.companySelection }, specification: { name: {} } },
        },
    };
    const submit = () => submitCrmOperation(crm, crm.offline, op, { send });

    expect(await submit()).toEqual({ applied: true, result });
    expect.verifySteps(["unsafe paths", "baseline write"]);

    setDegraded(true);
    expect(await submit()).toMatchObject({ refused: true });
    expect.verifySteps(["unsafe paths"]);

    config.assurance = null;
    setReport(null);
    expect(await submit()).toMatchObject({ refused: true });
    expect.verifySteps([]);

    setDegraded(false);
    expect(await submit()).toEqual({ applied: true, result });
    expect.verifySteps(["baseline write"]);
});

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
        <div class="o_main_navbar">
            <div class="o_menu_sections"><div class="o_menu_sections_more">
                <button class="dropdown-toggle" title="More Menu" id="menu-more"><i data-icon="add"></i></button>
            </div></div>
            <div class="o_menu_systray">
                <button id="activity">Activities</button><button id="share">Share</button>
            </div>
        </div>
        <div class="o_burger_menu">
            <button class="o_sidebar_close" id="mobile-close">Close</button>
            <a class="o_app" href="/odoo/contacts" data-menu-xmlid="contacts.menu_contacts" id="other-app">Contacts</a>
            <nav class="o_burger_menu_content">
                <div class="o_burger_menu_companies">
                    <div class="w-100" id="company-heading"><span>Companies</span></div>
                    <div class="o-checkbox" id="select-all"><input type="checkbox" aria-label="Select all"/></div>
                    <input role="searchbox" id="company-search"/>
                    <div class="o_switch_company_menu_items">
                        <span class="o_switch_company_item dropdown-item" data-menu="company" tabindex="0" id="company">
                            <div class="o-checkbox"><input type="checkbox" id="company-check"/></div>
                            <div role="button" class="log_into" id="company-switch"><span>Switch company</span></div>
                        </span>
                    </div>
                    <div class="o_switch_company_menu_buttons"><button id="company-confirm">Confirm</button></div>
                </div>
            </nav>
        </div>
        <div class="o-overlay-container">
            <div class="o_switch_company_menu_dropdown">
                <input role="searchbox" id="desktop-company-search"/>
            </div>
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
    for (const control of fixture.querySelectorAll("a,button,form,input,[role=button],[data-menu=company],.o-checkbox,#company-heading")) {
        for (const type of ["click", "auxclick", "submit"]) {
            control.addEventListener(type, (ev) => {
                ev.preventDefault();
                if (ev.target === control) {
                    effects.push([control.id, type]);
                }
            });
        }
    }
    const mobileMenu = fixture.querySelector(".o_burger_menu");
    document.body.append(mobileMenu);
    after(() => mobileMenu.remove());
    const getControl = (id) => document.getElementById(id);
    const keys = [];
    const recordKey = (ev) => keys.push(ev.key);
    window.addEventListener("keydown", recordKey);
    after(() => window.removeEventListener("keydown", recordKey));

    setDegraded(true);
    expect(crm.isCrmAction()).toBe(true);
    for (const id of ["convert", "card", "graph"]) {
        expect(activate(getControl(id))).toBe(false);
    }
    const unavailable = "Not available offline.";
    for (const id of [
        "activity", "share", "other-app", "menu-more", "company-heading", "company", "company-switch",
        "company-check", "select-all", "company-search", "company-confirm", "desktop-company-search",
    ]) {
        const control = getControl(id);
        expect(control).toHaveAttribute("aria-disabled", "true");
        expect(document.getElementById(control.getAttribute("aria-describedby"))).toHaveText(unavailable);
        crm.state.reason = "";
        expect(activate(control)).toBe(false);
        expect(String(crm.state.reason)).toBe(unavailable);
    }
    for (const [id, key] of [["menu-more", "Enter"], ["company", " "], ["company-search", "a"]]) {
        crm.state.reason = "";
        expect(activate(getControl(id), "keydown", { key })).toBe(false);
        expect(String(crm.state.reason)).toBe(unavailable);
    }
    expect(getControl("company-check").checked).toBe(false);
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
        activate(getControl(id));
    }
    activate(queryFirst("#lost-form"), "submit", { submitter: queryFirst("#lost-confirm") });
    expect(effects).toEqual([...allowed.map((id) => [id, "click"]), ["lost-form", "submit"]]);
    setAction({ res_model: "res.partner" });
    expect(crm.isCrmAction()).toBe(false);
    expect(unsaved.getAttribute("aria-describedby")).toBe("original-hint");
    expect(unsaved.hasAttribute("aria-disabled")).toBe(false);
    expect(document.getElementById(reasonId)).toBe(null);
    activate(getControl("other-app"));
    expect(effects.at(-1)).toEqual(["other-app", "click"]);
    setAction(crmAction);
    setDegraded(false);
    activate(queryFirst("#convert"));
    activate(window, "keydown", { key: "g" });
    expect(effects.at(-1)).toEqual(["convert", "click"]);
    expect(keys).toEqual(["g"]);
    for (const id of ["menu-more", "company-switch"]) {
        const control = getControl(id);
        expect(control).not.toHaveAttribute("aria-disabled");
        expect(control).not.toHaveAttribute("aria-describedby");
        activate(control);
        expect(effects.at(-1)).toEqual([id, "click"]);
    }
});

test("Destroying a degraded CRM mount removes its document gate without a worker", async () => {
    patchWithCleanup(navigator.serviceWorker, { controller: null });
    const { crm, setDegraded } = await setupCoordinator();
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form", resModel: "crm.lead", resId: id,
        arch: '<form js_class="crm_form"><field name="name"/></form>',
    });
    const surface = document.createElement("section");
    surface.className = "o_action";
    surface.innerHTML = `
        <span id="online-help">Online help</span>
        <a href="/odoo/crm/999" aria-describedby="online-help" aria-disabled="false">Unsaved lead</a>`;
    getFixture().append(surface);
    const blocked = surface.querySelector("a");
    setDegraded(true);
    expect(navigator.serviceWorker.controller).toBe(null);
    expect(crm.isCrmAction()).toBe(true);
    expect(crm.isDegraded()).toBe(true);
    expect(activate(blocked)).toBe(false);
    expect(activate(blocked, "keydown", { key: "Enter" })).toBe(false);
    expect(blocked).toHaveAttribute("aria-disabled", "true");
    const [helpId, reasonId] = blocked.getAttribute("aria-describedby").split(" ");
    expect(helpId).toBe("online-help");
    expect(document.getElementById(reasonId)).toHaveText("Not saved on this device.");

    destroyApp();
    expect(crm.isDegraded()).toBe(true);
    expect(crm.isCrmAction()).toBe(true);
    expect(blocked).toHaveAttribute("aria-disabled", "false");
    expect(blocked).toHaveAttribute("aria-describedby", "online-help");
    expect(document.getElementById(reasonId)).toBe(null);

    const fresh = document.createElement("button");
    fresh.textContent = "Edit contact";
    surface.replaceChildren(fresh);
    fresh.addEventListener("click", () => expect.step("click"));
    fresh.addEventListener("keydown", ({ key }) => expect.step(key));
    expect(activate(fresh)).toBe(true);
    expect(activate(fresh, "keydown", { key: "Enter" })).toBe(true);
    expect.verifySteps(["click", "Enter"]);
});

const readForm = `<form><sheet><field name="name"/></sheet></form>`;
function leadForm(header) {
    return `<form><header>${header}</header><sheet>
        <field name="active" invisible="1"/><field name="type" invisible="1"/>
        <field name="won_status" invisible="1"/><field name="name"/>
    </sheet></form>`;
}

function watchRequests(matches = () => true) {
    const requests = [];
    const listener = ({ detail: { url } }) => {
        if (matches(url)) {
            requests.push(url);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", listener);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", listener));
    return requests;
}

function recordQueuedRequests(crm) {
    const requests = [];
    patchWithCleanup(crm.offline, {
        async submit(handler, op) {
            expect(handler).toBe(CRM_OFFLINE_HANDLER);
            expect(op.intake).toBe("offline");
            const { request } = crmOfflineOperations.prepare(op);
            requests.push(request);
            op.onQueued({ key: `queued-${requests.length}`, value: { request } });
            return { queued: true };
        },
    });
    return requests;
}

const WRITE_ROUTE = /\/crm\/offline\/|\/(web_save|web_unlink|action_archive|action_unarchive|name_create|create)$|\/mail\/message\/post$/;

test("A mounted CRM form saves an editable field without editing or creating a partner", async () => {
    const { crm, setDegraded } = await setupCoordinator();
    const orm = getService("orm");
    const [id] = await orm.create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    const view = await mountView({
        type: "form", resModel: "crm.lead", resId: id,
        arch: '<form js_class="crm_form"><field name="name"/><field name="partner_id"/></form>',
    });
    const controller = findComponent(view, (component) => typeof component.crmOperationFacts === "function");
    const { root } = controller.model;
    const name = '.o_field_widget[name="name"] input';
    const partner = '.o_field_widget[name="partner_id"] input';
    let create;
    if (!getService("ui").isSmall) {
        await contains(partner).edit("A new offline contact", { confirm: false });
        await runAllTimers();
        create = await waitFor('.o_m2o_dropdown_option_create_edit [role="option"]');
    }
    const writeRequests = watchRequests((url) => WRITE_ROUTE.test(url));
    const queued = recordQueuedRequests(crm);

    setDegraded(true);
    expect(activate(queryFirst(partner), "keydown", { key: "a" })).toBe(false);
    expect(String(crm.state.reason)).toBe("This updates other information. Change it when connected.");
    if (create) {
        expect(activate(create)).toBe(false);
        expect(String(crm.state.reason)).toBe("This updates other information. Change it when connected.");
    }
    await expect(root.update({ partner_id: { id: false, display_name: "A new offline contact" } })).rejects.toThrow(
        "This updates other information. Change it when connected."
    );
    await animationFrame();
    expect(partner).toHaveCount(0);
    expect(".o_dialog, .o_m2o_dropdown_option_create, .o_m2o_dropdown_option_create_edit").toHaveCount(0);
    expect(root.data.partner_id).toBe(false);
    expect(queued).toEqual([]);
    expect(writeRequests).toEqual([]);

    await contains(name).edit("Harbor West");
    expect(root.data.name).toBe("Harbor West");
    await contains(".o_form_button_save").click();
    await waitUntil(() => queued.length === 1 && !root.dirty);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
        url: "/crm/offline/call_kw/crm.lead/web_save",
        params: { model: "crm.lead", method: "web_save", args: [[id], { name: "Harbor West" }] },
    });
    expect(root.data.partner_id).toBe(false);
    expect(writeRequests).toEqual([]);
    expect((await orm.read("crm.lead", [id], ["name", "partner_id"]))[0]).toMatchObject({
        name: "Harbor", partner_id: false,
    });
});

for (const [item, label, active, method, confirmation] of [
    ["archive", "Archive", true, "action_archive", true],
    ["unarchive", "Unarchive", false, "action_unarchive", false],
    ["delete", "Delete", true, "web_unlink", true],
]) {
    test(`A mounted CRM form queues ${item} only after the required confirmation`, async () => {
        const { crm, setDegraded } = await setupCoordinator();
        const orm = getService("orm");
        const [id] = await orm.create("crm.lead", [{ ...opportunity, name: "Harbor", active }]);
        crm.state.leadIds = new Set([id]);
        await mountView({
            type: "form", resModel: "crm.lead", resId: id, actionMenus: {},
            context: { active_test: false },
            arch: leadForm("").replace("<form>", '<form js_class="crm_form">'),
        });
        const queued = recordQueuedRequests(crm);
        const writeRequests = watchRequests((url) => WRITE_ROUTE.test(url));
        const toggle = '.o_form_view button[aria-label="Actions menu"]';
        const entry = `.o_menu_item:has([data-icon=${item}])`;
        async function openMenu() {
            await contains(toggle).click();
            const target = await waitFor(entry);
            expect(target).toHaveText(label);
            return target;
        }
        async function chooseAction(target) {
            expect(target).toHaveAttribute("data-crm-offline-action", item);
            expect(target).not.toHaveAttribute("aria-disabled", "true");
            await contains(target).click();
        }
        const target = await openMenu();
        expect(target).not.toHaveAttribute("data-crm-offline-action");
        setDegraded(true);
        await animationFrame();
        expect(queryFirst(entry)).toBe(target);
        await chooseAction(target);
        if (confirmation) {
            const confirm = `.o_dialog .modal-footer button.o_crm_offline_${item}`;
            await waitFor(confirm);
            expect(confirm).toHaveText(label);
            expect(queued).toEqual([]);
            expect(writeRequests).toEqual([]);
            await contains(".o_dialog .modal-footer button + button").click();
            expect(queued).toEqual([]);
            expect(".o_dialog").toHaveCount(0);
            await chooseAction(await openMenu());
            await contains(confirm).click();
        }
        await waitUntil(() => queued.length > 0);
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({
            url: `/crm/offline/call_kw/crm.lead/${method}`,
            params: { model: "crm.lead", method, args: [[id]] },
        });
        expect(".o_dialog").toHaveCount(0);
        expect(writeRequests).toEqual([]);
        expect(await orm.read("crm.lead", [id], ["active"], { context: { active_test: false } })).toEqual([{ id, active }]);
    });
}

for (const [title, lostId, otherLabel, otherHotkey] of [
    ["The CRM form marks Lost from native header metadata, not the label or hotkey alone", 42, "Close as lost", "l"],
    ["Form buttons mark the exact Lost action only with a ready guard", 43, "Other action", "o"],
]) {
    test(title, async () => {
        const { crm, setDegraded, setReport } = await setupCoordinator();
        const otherId = lostId === 42 ? 43 : 42;
        const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
        crm.state.leadIds = new Set([id]);
        const view = await mountView({
            type: "form", resModel: "crm.lead", resId: id,
            arch: leadForm(`
                <button name="${lostId}" type="action" string="Close as lost" class="btn-secondary" data-hotkey="l"
                        invisible="won_status != 'pending' or not active"/>
                <button name="${otherId}" type="action" string="${otherLabel}" class="btn-secondary" data-hotkey="${otherHotkey}"/>
                <button name="action_set_won_rainbowman" type="object" string="Won" data-hotkey="w"/>`
            ).replace("<form>", '<form js_class="crm_form">'),
        });
        const lostButton = `button[name="${lostId}"]`;
        const otherButton = `button[name="${otherId}"]`;
        const wonButton = 'button[name="action_set_won_rainbowman"]';
        const overflow = ".o_statusbar_buttons .o-dropdown-caret";
        expect(`${lostButton}.btn-secondary[data-hotkey="l"]`).toHaveCount(1);
        expect(`${lostButton}[data-crm-offline-action]`).toHaveCount(0);
        if (getService("ui").isSmall && !queryFirst(otherButton)) {
            await click(overflow);
            await waitFor(otherButton);
        }
        const lostMarker = `${lostButton}[data-available-offline][data-crm-offline-action="lost"][data-hotkey="l"]`;
        setDegraded(true);
        await animationFrame();
        expect(lostMarker).toHaveCount(1);
        expect(`${otherButton}.btn-secondary[data-hotkey="${otherHotkey}"]:not([data-crm-offline-action])`).toHaveCount(1);
        expect(`${wonButton}[data-crm-offline-action="won"]`).toHaveCount(1);
        const controller = findComponent(view, (component) => typeof component.canExecuteCrmAction === "function");
        expect(await controller.beforeExecuteActionButton({ special: "save" })).toBe(true);
        expect(await controller.beforeExecuteActionButton({ type: "action", name: String(otherId) })).toBe(false);
        for (const ready of [false, true]) {
            setReport({ ...readiness, ready });
            setDegraded(false);
            await animationFrame();
            setDegraded(true);
            await animationFrame();
            expect(lostMarker).toHaveCount(Number(ready));
            expect(`${otherButton}[data-crm-offline-action]`).toHaveCount(0);
        }
        crm.state.keyAvailable = false;
        await animationFrame();
        expect(`${lostButton}[data-crm-offline-action]`).toHaveCount(0);
    });
}

test.tags("mobile");
test("Closed CRM header More gives access to Lost, not unsupported actions, offline", async () => {
    const setOffline = mockOffline();
    const { crm, setDegraded } = await setupCoordinator();
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form", resModel: "crm.lead", resId: id,
        arch: leadForm(`
            <button name="action_set_won_rainbowman" type="object" string="Won"/>
            <button name="42" type="action" string="Lost" data-hotkey="l"
                    invisible="won_status != 'pending' or not active"/>
            <button name="43" type="action" string="Other action"/>`
        ).replace("<form>", '<form js_class="crm_form">'),
    });
    const more = '.o_statusbar_buttons button[title="More"]';
    const lost = '.o-dropdown-item:has(button[name="42"])';
    const other = '.o-dropdown-item:has(button[name="43"])';
    const dialog = ".o_crm_lost_offline_dialog";
    expect(`${more}[aria-expanded=false]:not([data-available-offline])`).toHaveCount(1);
    setDegraded(true);
    await setOffline(true);
    expect(`${more}:enabled[data-available-offline]`).toHaveCount(1);
    await click(more);
    await waitFor(lost);
    expect(`${lost}:not([aria-disabled=true]) button:enabled`).toHaveCount(1);
    expect(`${other}[aria-disabled=true] button:disabled`).toHaveCount(1);
    expect(activate(queryFirst(other))).toBe(false);
    await click(lost);
    await waitFor(dialog);
    expect(`${dialog} .modal-body[tabindex="0"]:not([aria-disabled=true])`).toHaveCount(1);
    expect(`${dialog} [aria-disabled=true]`).toHaveCount(0);
    expect(`${dialog} select:enabled, ${dialog} textarea:enabled, ${dialog} button[type=submit]:enabled`).toHaveCount(3);
    await click(`${dialog} .modal-footer button[type=button]`);
    await waitForNone(dialog);
    crm.state.keyAvailable = false;
    await animationFrame();
    expect(`${more}:disabled:not([data-available-offline])`).toHaveCount(1);
});

test.tags("desktop");
test("Explain only rendered offline refusals using the current form facts", async () => {
    const { crm, setDegraded } = await setupCoordinator();
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form", resModel: "crm.lead", resId: id,
        arch: leadForm(`
            <button name="42" type="action" string="Lost" data-hotkey="l"
                    invisible="won_status != 'pending' or not active"/>
            <button name="action_set_won_rainbowman" type="object" string="Won"/>
            <button name="convert" type="object" string="Convert"/>`).replace("<form>", '<form js_class="crm_form">'),
    });
    setDegraded(true);
    await animationFrame();
    const lost = 'button[name="42"]';
    const why = 'button:text("Why are some actions unavailable?")';
    const rows = ".o_crm_offline_status_reasons li";
    const lostRow = `${rows}:has(strong:text("Lost:"))`;
    const reason = `${rows} bdi:text("Not saved on this device.")`;
    expect(lost).toHaveAttribute("data-available-offline");
    await click(why);
    await waitFor(`${rows} bdi:text("Needs a connection.")`);
    expect(reason).toHaveCount(0);
    expect(lostRow).toHaveCount(0);

    crm.state.lists.lostReasons = null;
    await waitFor(`${lostRow} bdi:text("Not saved on this device.")`);
    expect(reason).toHaveCount(1);
    expect(lost).not.toHaveAttribute("data-available-offline");
    expect(lost).toHaveAttribute("data-crm-offline-refusal", "not_saved");
    expect('button[name="action_set_won_rainbowman"]').toHaveAttribute("data-available-offline");
    expect(`${rows}:has(strong:text("Won:"))`).toHaveCount(0);

    queryFirst(lost).hidden = true;
    await waitForNone(reason);
    expect(lostRow).toHaveCount(0);
    expect(why).toHaveAttribute("aria-expanded", "true");
});

test("Explain shared and distinct reasons once per refused control kind", async () => {
    const { setDegraded } = await setupCoordinator();
    class CurrentControls extends Component {
        static components = { CrmOfflineStatus };
        static template = xml`<div class="o_action">
            <input class="o_searchview_input" value="Harbor"/>
            <div class="o_column_progress">
                <button type="button">First segment</button>
                <button type="button">Second segment</button>
            </div>
            <button type="button" data-crm-offline-refused-kind="activity_done"
                    data-crm-offline-refusal="not_saved">Call Harbor</button>
            <button type="button" data-crm-offline-refused-kind="activity_done"
                    data-crm-offline-refusal="not_available">Call Orchard</button>
            <CrmOfflineStatus/>
        </div>`;
    }
    setDegraded(true);
    await mountWithCleanup(CurrentControls);
    await click('button:text("Why are some actions unavailable?")');
    const rows = ".o_crm_offline_status_reasons li";
    await waitFor(rows);
    expect(rows).toHaveCount(3);
    for (const kind of ["Search", "Progress filter"]) {
        const row = `${rows}:has(strong:text("${kind}:"))`;
        expect(row).toHaveCount(1);
        expect(`${row} bdi`).toHaveText("Search needs a connection.");
    }
    const activity = `${rows}:has(strong:text("Mark Done:"))`;
    expect(activity).toHaveCount(1);
    expect(`${activity} bdi`).toHaveCount(2);
    expect(`${activity} bdi:first-of-type`).toHaveText("Not saved on this device.");
    expect(`${activity} bdi:last-of-type`).toHaveText("Not available offline.");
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

for (const [title, warmView, savedColumn, lateVisit, removeSavedColumn] of [
    ["Column Quick Add refuses a cold view offline", false, true],
    ["Column Quick Add refuses a warmed view when the column is not saved offline", true, false],
    ["Column Quick Add uses the same warmed button to queue a create offline", true, true],
    ["Column Quick Add enables the same warmed button after the cached visit loads offline", true, true, true],
    ["Quick add gets a marker only for a saved view and open column", true, true, true, true],
]) {
    test(title, async () => {
        defineActions([{
            ...crmAction, path: "crm", name: "Pipeline", cache: true,
            views: [[false, "kanban"], [false, "form"]],
        }]);
        const setOffline = mockOffline();
        let savedPipeline;
        let rendered;
        const { crm } = await setupCoordinator({
            standalone: false,
            store: {
                getAccessVersion: () => ({ version: 1 }),
                savePipeline(pipeline) {
                    rendered = pipeline;
                    if (!savedColumn && pipeline.extent.columns.some(({ value }) => value === 2)) {
                        return false;
                    }
                    savedPipeline = pipeline;
                    return true;
                },
                getPipeline: () => savedPipeline,
                listPipelines: () => savedPipeline ? [savedPipeline] : [],
                getEvictionNotice: () => null,
                getPrimedList: () => [],
            },
        });
        crm.checkedCompanies = true;
        crm.primed = true;
        const visited = new Set();
        patchWithCleanup(crm.offline, {
            async setAvailableOffline(actionId, viewType) {
                if (!this.isOffline() && actionId === pipeline.actionId) {
                    visited.add(viewType);
                }
            },
            isAvailableOffline(actionId, viewType) {
                if (!lateVisit && actionId === pipeline.actionId) {
                    return this.isOffline() && visited.has(viewType);
                }
                return super.isAvailableOffline(...arguments);
            },
        });
        const cachedVisit = Promise.withResolvers();
        if (lateVisit) {
            after(cachedVisit.resolve);
            const scope = { table: "visited-pipeline" };
            patchWithCleanup(crm.offline, {
                _matchesReadScope: (candidate) => candidate === scope,
                async _populateVisited() {
                    await cachedVisit.promise;
                    this._recordVisited(scope, this._visited(), [
                        { action: pipeline.actionId, viewType: "kanban_quick_create" },
                    ]);
                },
            });
            crm.offline._recordVisited(scope, crm.offline._visited(), [
                { action: pipeline.actionId, viewType: "kanban" },
            ]);
        }
        const orm = getService("orm");
        const existingIds = await orm.create("crm.lead", [{ name: "Harbor", stage_id: 1, ...opportunity }]);
        const view = await mountWebClient();
        await getService("action").doAction(pipeline.actionId);
        const controller = findComponent(view, (component) => component instanceof crmKanbanView.Controller);
        await waitUntil(() => rendered, { message: "The rendered pipeline was not captured" });
        if (!savedColumn) {
            existingIds.push(...await orm.create("crm.lead", [{ name: "Orchard", stage_id: 2, ...opportunity }]));
            await controller.model.load();
            await waitUntil(() => rendered.extent.columns.some(({ value }) => value === 2));
        }
        expect(savedPipeline.extent.columns.map(({ value }) => value)).toEqual([1]);
        const column = savedColumn ? "New" : "Qualified";
        const add = `.o_kanban_group:has(.o_column_title:contains(${column})) .o_kanban_quick_add`;
        const quickForm = ".o_kanban_quick_create";
        if (warmView) {
            await contains(add).click();
            await waitFor(quickForm);
            await waitUntil(() => visited.has("kanban_quick_create"));
            await contains(`${quickForm} .o_kanban_cancel`).click();
            await waitForNone(quickForm);
        }
        const target = await waitFor(add);
        const marker = `${add}[data-available-offline][data-crm-offline-action="quick_create"]`;
        const available = warmView && savedColumn;
        expect(marker).toHaveCount(0);
        const queued = recordQueuedRequests(crm);
        const writes = watchRequests((url) => WRITE_ROUTE.test(url) || /\/(web_)?onchange$/.test(url));
        await setOffline(true);
        expect(queryFirst(add)).toBe(target);
        expect(controller.env.searchModel.getSavedPipeline()?.extent.columns).toEqual(savedPipeline?.extent.columns);
        if (lateVisit) {
            expect(target).toHaveClass("o_disabled_offline");
            expect(marker).toHaveCount(0);
            cachedVisit.resolve();
            await crm.offline.getVisitedStatus();
            const group = controller.crmCurrentRoot.groups.find(({ value }) => value === 1);
            expect(controller.crmQuickCreateDecision(group).status).toBe(S.PROTECTED_WRITE);
            await waitFor(`${marker}:enabled`, { timeout: 1000 });
            expect(queryFirst(add)).toBe(target);
            crm.state.keyAvailable = false;
            await waitFor(`${add}.o_disabled_offline`, { timeout: 1000 });
            expect(target).not.toHaveAttribute("data-available-offline");
            expect(target).not.toHaveAttribute("data-crm-offline-action");
            crm.state.keyAvailable = true;
            await waitFor(`${marker}:enabled`, { timeout: 1000 });
            expect(queryFirst(add)).toBe(target);
        }
        expect(marker).toHaveCount(Number(available));
        if (removeSavedColumn) {
            const search = controller.env.searchModel;
            search.state.savedPipeline = {
                generation: crm.generation,
                pipeline: { ...savedPipeline, extent: { ...savedPipeline.extent, columns: [] } },
            };
            await waitFor(`${add}.o_disabled_offline`);
            expect(queryFirst(add)).toBe(target);
            expect(marker).toHaveCount(0);
            expect(activate(target)).toBe(false);
            expect(String(crm.state.reason)).toBe("Not saved on this device.");
            expect(quickForm).toHaveCount(0);
            expect(queued).toEqual([]);
        } else if (available) {
            expect(target).not.toHaveAttribute("aria-disabled", "true");
            await contains(target).click();
            await contains(`${quickForm} .o_field_widget[name=name] input`).edit("New Harbor lead", { confirm: false });
            await contains(`${quickForm} .o_kanban_add`).click();
            await waitForNone(quickForm);
            expect(queued).toHaveLength(1);
            expect(queued[0]).toMatchObject({
                url: "/crm/offline/call_kw/crm.lead/web_save",
                params: {
                    model: "crm.lead", method: "web_save", args: [[], { name: "New Harbor lead" }],
                    kwargs: { context: { default_stage_id: 1 } },
                },
            });
        } else {
            expect(activate(target)).toBe(false);
            expect(String(crm.state.reason)).toBe("Not saved on this device.");
            expect(quickForm).toHaveCount(0);
            expect(queued).toEqual([]);
        }
        expect(writes).toEqual([]);
        expect(MockServer.env["crm.lead"].search([])).toEqual(existingIds);
    });
}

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
    fixture.innerHTML = `
        <div id="source" data-id="stage-1" class="o_kanban_group"><div data-id="card"></div></div>
        <div id="target" data-id="stage-2" class="o_kanban_group o_kanban_hover"></div>`;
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
        resequence: (...args) => expect.step(args),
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

    const requests = watchRequests();
    await renderer.sortGroupDrop(source.dataset.id, { element: source, previous: target });
    expect(String(crm.state.reason)).toBe("Needs a connection.");
    expect(list.groups.map(({ value }) => value)).toEqual([1, 2]);
    expect(source.nextElementSibling).toBe(target);
    expect(requests).toEqual([]);

    source.classList.add("o_kanban_hover");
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

for (const [scope, item] of [
    ["selection", "archive"],
    ["selection", "delete"],
    ["domain", "archive"],
    ["domain", "delete"],
]) {
    test(`Offline list ${item} cannot act on the ${scope}`, async () => {
        const { crm, setDegraded } = await setupCoordinator();
        const orm = getService("orm");
        const [first, second] = await orm.create("crm.lead", [
            { name: "Harbor", ...opportunity }, { name: "Orchard", ...opportunity },
        ]);
        const view = await mountView({
            type: "list", resModel: "crm.lead", limit: 1, actionMenus: {},
            arch: '<list js_class="crm_list"><field name="name"/><field name="active" column_invisible="1"/></list>',
        });
        const list = findComponent(view, (component) => component instanceof crmListView.Controller);
        const { root } = list.model;
        if (getService("ui").isSmall) {
            const { drop } = await contains(".o_data_row").drag();
            await drop();
        } else {
            await contains(".o_list_record_selector:not(th) input").click();
        }
        if (scope === "domain") {
            await contains(".o_select_domain").click();
        }
        expect(root.count).toBe(2);
        expect(root.isDomainSelected).toBe(scope === "domain");
        expect(root.selection.map(({ resId }) => resId)).toEqual([first]);
        await contains(".o_list_view .o_cp_action_menus button[data-hotkey=u]").click();
        const target = await waitFor(`.o_menu_item:has([data-icon=${item}])`);
        const requests = watchRequests();
        setDegraded(true);
        expect(activate(target)).toBe(false);
        const { items, shouldExecuteAction } = list.actionMenuProps;
        const action = items.action.find(({ key }) => key === item);
        expect(shouldExecuteAction(action)).toBe(false);
        expect(String(crm.state.reason)).toBe("Change this from the lead while you're offline.");
        expect(await action.callback()).toBe(false);
        expect(await (item === "archive" ? root.archive(true) : root._deleteRecords([]))).toBe(false);
        await animationFrame();
        expect(".o_dialog").toHaveCount(0);
        expect(root.isDomainSelected).toBe(scope === "domain");
        expect(root.selection.map(({ resId }) => resId)).toEqual([first]);
        expect(requests).toEqual([]);
        expect(await orm.read("crm.lead", [first, second], ["active"])).toEqual([
            { id: first, active: true }, { id: second, active: true },
        ]);
    });
}

for (const [label, name, link] of [
    ["Similar Leads", "action_show_potential_duplicates"],
    ["automated probability", "action_set_automated_probability", true],
    ["Enrich", "iap_enrich"],
    ["New Quotation", "action_sale_quotations_new"],
]) {
    test(`The CRM form refuses ${label} before executing its view button`, async () => {
        const { crm, setDegraded } = await setupCoordinator();
        const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
        crm.state.leadIds = new Set([id]);
        const control = link
            ? `<a name="${name}" type="object" role="button">
                <img class="o_lead_opportunity_form_AI_switch_img" alt="AI"/>
            </a>`
            : `<button name="${name}" type="object" string="${label}"/>`;
        const view = await mountView({
            type: "form", resModel: "crm.lead", resId: id,
            arch: `<form js_class="crm_form"><sheet>${control}<field name="name"/></sheet></form>`,
        });
        const target = queryFirst(`.o_form_view ${link ? "a" : "button"}[name="${name}"]`);
        const controller = findComponent(view, (component) => typeof component.crmOperationFacts === "function");
        const root = controller.model.root;
        const requests = watchRequests();
        const reason = "Needs a connection.";
        setDegraded(true);
        expect(target).not.toHaveAttribute("data-available-offline");
        expect(activate(link ? target.querySelector("img") : target)).toBe(false);
        expect(String(crm.state.reason)).toBe(reason);
        if (link) {
            expect(target).toHaveAttribute("href", "#");
            expect(target).toHaveAttribute("type", "object");
            expect(target).toHaveAttribute("aria-disabled", "true");
            expect(document.getElementById(target.getAttribute("aria-describedby"))).toHaveText(reason);
            crm.state.reason = "";
            expect(activate(target, "keydown", { key: "Enter" })).toBe(false);
            expect(String(crm.state.reason)).toBe(reason);
            expect(await controller.beforeExecuteActionButton({ name, type: "object" })).toBe(false);
            expect(String(crm.state.reason)).toBe(reason);
        }
        await animationFrame();
        expect(controller.model.root).toBe(root);
        expect(root.dirty).toBe(false);
        expect(".o_dialog").toHaveCount(0);
        expect(requests).toEqual([]);
    });
}

for (const type of ["pivot", "calendar", "activity"]) {
    test(`A mounted pipeline refuses switching to ${type}`, async () => {
        const { crm, setDegraded } = await setupCoordinator();
        const view = await mountView({
            type: "list", resModel: "crm.lead",
            config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
            arch: '<list js_class="crm_list"><field name="name"/></list>',
        });
        const panel = findComponent(view, (component) => component instanceof CrmControlPanel);
        const switches = [];
        patchWithCleanup(getService("action"), { switchView: (...args) => switches.push(args) });
        const requests = watchRequests();
        setDegraded(true);
        panel.switchView(type);
        expect(String(crm.state.reason)).toBe("Not available offline.");
        expect(switches).toEqual([]);
        expect(requests).toEqual([]);
    });
}

async function expectMountedRefusal({ crm, setDegraded }, selector) {
    const target = await waitFor(selector);
    await animationFrame();
    setDegraded(true);
    const requests = watchRequests();
    expect(activate(target)).toBe(false);
    expect(String(crm.state.reason)).toBe("Needs a connection.");
    await animationFrame();
    expect(requests).toEqual([]);
}

for (const [label, actionId, actionXmlId, header, icon] of [
    ["CRM list Email", 201, "crm.action_lead_mail_compose", false, "mail"],
    ["CRM SMS selection header", 202, "crm_sms.crm_lead_act_window_sms_composer_single", true],
    ["CRM SMS row", 203, "crm_sms.crm_lead_act_window_sms_composer_multi", false, "forum"],
]) {
    test(`The mounted ${label} button refuses offline and dispatches online`, async () => {
        defineActions([{
            id: actionId, xml_id: actionXmlId, type: "ir.actions.client",
            tag: "display_notification", params: { message: label },
        }]);
        const coordinator = await setupCoordinator();
        const id = MockServer.env["crm.lead"].create({ name: "Harbor", won_status: "pending" });
        const string = icon === "mail" ? "Email" : "SMS";
        const rowAttributes = header ? "" : ` icon="${icon}" icon_class="oi-filled" invisible="won_status == 'lost'"`;
        const button = `<button name="${actionId}" type="action" string="${string}"${rowAttributes}/>`;
        const view = await mountView({
            type: "list", resModel: "crm.lead",
            config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
            arch: `<list js_class="crm_list">
                ${header ? `<header>${button}</header>` : button}
                <field name="name"/><field name="won_status" column_invisible="True"/>
            </list>`,
        });
        const controller = findComponent(view, (component) => component instanceof crmListView.Controller);
        const root = controller.model.root;
        if (header) {
            if (getService("ui").isSmall) {
                const { drop } = await contains(".o_data_row").drag();
                await drop();
                await click('.o_cp_action_menus button[aria-label="Actions menu"]');
            } else {
                await click(".o_data_row .o_list_record_selector input");
            }
            expect(root.selection.map(({ resId }) => resId)).toEqual([id]);
        }
        const scope = header
            ? (getService("ui").isSmall ? ".o-overlay-container" : ".o_selection_container")
            : ".o_data_row";
        const target = `${scope} button[name="${actionId}"]`;
        await expectMountedRefusal(coordinator, target);
        expect(controller.model.root).toBe(root);
        expect(root.records.map(({ resId, data }) => [resId, data.name])).toEqual([[id, "Harbor"]]);
        expect(root.selection.map(({ resId }) => resId)).toEqual(header ? [id] : []);
        expect(".o_dialog").toHaveCount(0);

        onRpc("/web/action/load", async (request) => {
            const { params } = await request.json();
            expect.step([Number(params.action_id), params.context.active_model, params.context.active_ids]);
        });
        coordinator.setDegraded(false);
        await contains(target).click();
        await expect.waitForSteps([[actionId, "crm.lead", [id]]]);
    });
}

const editActivity = ".o-mail-Activity-edit";
const cancelActivity = '.o_dialog .modal-footer button[name="unlink"]';
const attachmentPanel = ".o-mail-AttachmentBox";
const attachmentRemove = `${attachmentPanel} [title="Remove"]`;
const attachmentConfirm = '.o_dialog .modal-footer button:text("Delete Attachment")';
const followersButton = ".o-mail-Followers-button";
const followerRemove = '.o-mail-Followers-dropdown [title="Remove this follower"]';
const messageSelector = ".o-mail-Message";
const messageEdit = '.o-overlay-container button.o-mail-ActionList-button[name="edit"]';
const messageDelete = '.o-overlay-container button.o-mail-ActionList-button[name="delete"]';
const messageConfirm = '.o_dialog .modal-footer button:text("Delete")';
const messageReaction = ".o-mail-MessageReaction";

async function mountInventoryChatter({ openAttachments, activityDialog }) {
    const history = { fields: {}, windows: [] };
    const coordinator = await setupCoordinator({
        readSaved: async (method) => method === "getHistory" ? structuredClone(history) : undefined,
    });
    patchWithCleanup(coordinator.crm, {
        canCapture: () => !coordinator.crm.isDegraded(),
        capture(method, args, token, savedAt) {
            if (method !== "saveHistory") {
                return;
            }
            const projection = typeof args === "function" ? args() : args;
            if (!projection) {
                return;
            }
            const [, { fields, activities, window }] = projection;
            for (const [name, value] of Object.entries(fields ?? {})) {
                history.fields[name] = { value, savedAt };
            }
            if (activities) {
                history.activities = { value: activities, savedAt };
            }
            if (window) {
                history.windows = [{ ...window, savedAt }];
                history.messages = window.messages;
            }
        },
    });
    const pyEnv = MockServer.env;
    const mail = getService("mail.store");
    const store = new MailStoreData();
    pyEnv["res.users"]._init_store_data(store);
    mail.insert(store.as_dict());
    if (activityDialog) {
        patchWithCleanup(pyEnv["mail.activity"]._views, {
            form: `<form><sheet><field name="summary"/><footer>
                <button string="Delete" type="object" name="unlink" icon="delete"/>
            </footer></sheet></form>`,
        });
    }
    const id = pyEnv["crm.lead"].create({ name: "Harbor" });
    const activityType = pyEnv["mail.activity.type"].find(({ name }) => name === "Email");
    const activityId = pyEnv["mail.activity"].create({
        activity_type_id: activityType.id, can_write: true, res_model: "crm.lead", res_id: id,
        summary: "Contact Harbor", state: "planned",
    });
    const attachmentId = pyEnv["ir.attachment"].create({
        name: "contract.txt", mimetype: "text/plain", res_model: "crm.lead", res_id: id,
    });
    const partnerId = pyEnv["res.partner"].create({ name: "Harbor contact" });
    const followerId = pyEnv["mail.followers"].create({
        partner_id: partnerId, is_active: true, res_model: "crm.lead", res_id: id,
    });
    const messageId = pyEnv["mail.message"].create({
        author_id: mail.self.id, body: "Harbor contract", message_type: "comment",
        model: "crm.lead", res_id: id, subtype_id: mail.mt_note.id,
    });
    pyEnv["mail.message.reaction"].create({ message_id: messageId, content: "👍", partner_id: mail.self.id });
    mail.emailActivityTypeId = activityType.id;
    await mountView({
        type: "form", resModel: "crm.lead", resId: id,
        arch: readForm.replace("</form>", `<chatter ${openAttachments ? 'open_attachments="True"' : ""}/></form>`),
    });
    await waitFor(".o-mail-Activity-edit");
    await waitFor('.o-mail-Message-content:text("Harbor contract")');
    const thread = mail["mail.thread"].get({ model: "crm.lead", id });
    const message = mail["mail.message"].get({ id: messageId });
    expect(thread.activities.map(({ id }) => id)).toEqual([activityId]);
    expect(message.editable).toBe(true);
    expect(message.deletable).toBe(true);
    expect(message.reactions.map(({ content }) => content)).toEqual(["👍"]);
    return { ...coordinator, thread, message, attachmentId, followerId };
}

for (const [label, target, open = [], remains] of [
    ["send a message", ".o-mail-Chatter-sendMessage"],
    ["compose an activity email", ".o-mail-Activity-composeEmail"],
    ["schedule an activity", ".o-mail-Chatter-activity"],
    ["edit an activity", editActivity],
    ["cancel an activity", cancelActivity, [editActivity], cancelActivity],
    ["attach files", ".o-mail-Chatter-attachFiles"],
    ["remove an attachment", attachmentRemove, [], attachmentPanel],
    ["confirm attachment removal", attachmentConfirm, [attachmentRemove], attachmentConfirm],
    ["manage followers", followersButton],
    ["remove a follower", followerRemove, [followersButton], followerRemove],
    ["edit a message", messageEdit, [], messageEdit],
    ["delete a message", messageDelete, [], messageDelete],
    ["confirm message deletion", messageConfirm, [messageDelete], messageConfirm],
    ["toggle a message reaction", messageReaction, [], messageReaction],
]) {
    test(`Mounted CRM chatter refuses to ${label} while degraded`, async () => {
        const activityDialog = target === cancelActivity;
        const openAttachments = target === attachmentRemove || target === attachmentConfirm;
        const coordinator = await mountInventoryChatter({ openAttachments, activityDialog });
        const { thread, message, attachmentId, followerId } = coordinator;
        if ([messageEdit, messageDelete, messageConfirm].includes(target)) {
            if (isMobileOS()) {
                await pointerDown(messageSelector);
                await advanceTime(LONG_PRESS_DELAY);
                await pointerUp(messageSelector);
            } else {
                await rightClick(messageSelector);
            }
        }
        for (const selector of open) {
            await contains(selector).click();
        }
        await waitFor(target);
        if (openAttachments) {
            expect(thread.attachments.map(({ id }) => id)).toEqual([attachmentId]);
        }
        if (target === followerRemove) {
            expect(thread.followers.map(({ id }) => id)).toEqual([followerId]);
        }
        const activityIds = thread.activities.map(({ id }) => id);
        const body = message.body;
        const dialogs = Number(target === cancelActivity || target === attachmentConfirm || target === messageConfirm);
        await expectMountedRefusal(coordinator, target);
        expect(".o_dialog").toHaveCount(dialogs);
        expect(".o-mail-Composer").toHaveCount(0);
        expect(".o-mail-Followers-dropdown").toHaveCount(Number(target === followerRemove));
        expect(attachmentPanel).toHaveCount(Number(openAttachments));
        expect(thread.activities.map(({ id }) => id)).toEqual(activityIds);
        expect(message.exists()).toBe(true);
        expect(message.body).toBe(body);
        expect(message.reactions.map(({ content }) => content)).toEqual(["👍"]);
        if (openAttachments) {
            expect(thread.attachments.map(({ id }) => id)).toEqual([attachmentId]);
        }
        if (target === followerRemove) {
            expect(thread.followers.map(({ id }) => id)).toEqual([followerId]);
        }
        if (remains) {
            expect(remains).toHaveCount(1);
        }
    });
}

const unavailableControls = [
    ...[
        ["Complete kanban activity", "o-mail-ActivityListPopoverItem-markAsDone"],
        ["Edit kanban activity", "o-mail-ActivityListPopoverItem-editbtn"],
    ].map(([label, className]) => [
        label, `.o-mail-ActivityListPopover .${className}`,
        `<div class="o-mail-ActivityListPopover"><button class="${className}">${label}</button></div>`,
    ]),
    ["Schedule kanban activity", ".o-mail-ActivityListPopover-footer button", '<div class="o-mail-ActivityListPopover-footer"><button>Schedule an activity</button></div>'],
    ...[["Card edit", "open", "Edit"], ["Card delete", "delete", "Delete"]].map(([label, type, text]) => [
        label, `.o-dropdown--kanban-record-menu a[type=${type}]`,
        `<div class="o-dropdown--kanban-record-menu"><a type="${type}" class="dropdown-item" role="menuitem">${text}</a></div>`,
    ]),
    ["Column settings", ".o_group_config button", '<div class="o_group_config"><button tabindex="-1"><i data-icon="settings"/></button></div>'],
    ["Fold column", ".o-dropdown--group-config-menu .o_kanban_toggle_fold", '<div class="o-dropdown--group-config-menu"><span class="o-dropdown-item o_kanban_toggle_fold" role="menuitem">Fold</span></div>'],
    ["Unfold column", ".o_kanban_header .o_column_unfold", '<div class="o_kanban_header"><button class="o_column_unfold">Unfold</button></div>'],
    ["Bulk print", ".o_cp_action_menus button[data-hotkey='shift+u']", '<div class="o_cp_action_menus"><button data-hotkey="shift+u">Print</button></div>'],
    ...[["Import", "o_import_menu"], ["Export", "o_export_all_menu"], ["Duplicate", "o_menu_item"], ["Run server action", "o_menu_item"]].map(([label, className]) => [
        label, `.o-dropdown--menu .o-dropdown-item.${className}`,
        `<div class="o-dropdown--menu"><span class="o-dropdown-item ${className}" role="menuitem">${label}</span></div>`,
    ]),
    ...[["Forecast", "crm_menu_forecast"], ["Reporting", "crm_menu_report"], ["Configuration", "crm_menu_config"]].map(([label, id]) => [
        label, `.o_menu_sections [data-menu-xmlid="crm.${id}"]`,
        `<nav class="o_main_navbar"><div class="o_menu_sections"><button class="dropdown-toggle" data-menu-xmlid="crm.${id}">${label}</button></div></nav>`,
        "Not available offline.",
    ]),
];

for (const [label, selector, markup, reason = "Needs a connection."] of unavailableControls) {
    test(`The degraded CRM gate refuses ${label} at its control`, async () => {
        const { crm, setDegraded } = await setupCoordinator();
        const mail = getService("mail.store");
        mail.ensureInitialized();
        await mail.isReadyPromise;
        getFixture().innerHTML = `<div class="o_action o-overlay-container">${markup}</div>`;
        const target = queryFirst(selector);
        const effects = [];
        target.addEventListener("click", (event) => {
            event.preventDefault();
            effects.push(label);
        });
        setDegraded(true);
        await animationFrame();
        const requests = watchRequests();
        expect(activate(target)).toBe(false);
        expect(String(crm.state.reason)).toBe(reason);
        await animationFrame();
        expect(effects).toEqual([]);
        expect(requests).toEqual([]);
        setDegraded(false);
        activate(target);
        expect(effects).toEqual([label]);
    });
}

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


preloadBundle("web.assets_emoji");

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
    await emojiLoader.load();
    crm.state.leadIds = new Set([id]);
    crm.state.historyControls = { leadId: id, activityIds: [activityId] };
    setDegraded(true);
    await animationFrame();
    expect('.o-mail-Chatter-logNote[data-available-offline][data-crm-offline-action="note"]').toHaveCount(1);
    expect('.o-mail-Chatter-sendMessage[data-crm-offline-action]').toHaveCount(0);
    expect(activate(queryFirst(".o-mail-Chatter-sendMessage"))).toBe(false);
    expect(String(crm.state.reason)).toBe("Needs a connection.");
    expect(".o-mail-Composer").toHaveCount(0);
    await click(".o-mail-Chatter-logNote");
    const editor = '[data-crm-offline-editor="note"] .odoo-editor-editable, textarea[data-crm-offline-action="note"]';
    await waitFor(editor);
    expect(activate(queryFirst(editor), "keydown", { key: "a" })).toBe(true);
    const queued = recordQueuedRequests(crm);
    const writeRequests = watchRequests((url) => WRITE_ROUTE.test(url));
    await insertText(editor, "Call Harbor after renewal");
    const send = '.o-mail-Composer-send[data-available-offline][data-crm-offline-action="note"]:enabled';
    (await waitFor(send)).click();
    await waitUntil(() => queued.length === 1);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
        url: "/crm/offline/message_post",
        params: { thread_model: "crm.lead", thread_id: id, post_data: { subtype_xmlid: "mail.mt_note" } },
    });
    const note = new DOMParser().parseFromString(queued[0].params.post_data.body, "text/html");
    expect(note.body.textContent).toBe("Call Harbor after renewal");
    expect(writeRequests).toEqual([]);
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
