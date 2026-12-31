import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_MENU_XML_ID,
    CRM_OFFLINE_FIELDS,
    CRM_OFFLINE_STATUS as S,
    getCrmOfflineCapability,
    getCrmOfflineFieldDecision,
} from "@crm/offline/crm_offline_capabilities";
import "@crm/offline/crm_install_item";
import { CrmKanbanRecord } from "@crm/offline/crm_kanban_record";
import { installCrmOfflineGate } from "@crm/offline/crm_offline_gate";
import { CrmOfflineHelper } from "@crm/offline/crm_offline_helper";
import { submitCrmOperation } from "@crm/offline/crm_keyed_orm";
import { CRM_OFFLINE_HANDLER } from "@crm/offline/crm_offline_operations";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { openCrmOfflineStore } from "@crm/offline/crm_offline_store";
import { CrmControlPanel } from "@crm/views/crm_control_panel";
import { CrmColumnProgress } from "@crm/views/crm_kanban/crm_column_progress";
import { CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { CrmKanbanRenderer } from "@crm/views/crm_kanban/crm_kanban_renderer";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
import { crmListView } from "@crm/views/crm_list/crm_list_view";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { crmModels, defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { defineMailModels, insertText } from "@mail/../tests/mail_test_helpers";
import { Store as MailStoreData } from "@mail/../tests/mock_server/store";
import { ActivityMenu } from "@mail/core/web/activity_menu";
import { LONG_PRESS_DELAY } from "@mail/utils/common/hooks";
import {
    after,
    beforeEach,
    describe,
    expect,
    getFixture,
    globals,
    mockLocation,
    mockTouch,
    press,
    test,
    waitUntil,
} from "@odoo/hoot";
import {
    animationFrame,
    click,
    drag,
    pointerDown,
    pointerUp,
    queryAllTexts,
    queryFirst,
    rightClick,
    select,
    waitFor,
    waitForNone,
} from "@odoo/hoot-dom";
import { advanceTime, mockMatchMedia, runAllTimers } from "@odoo/hoot-mock";
import { Component, markRaw, signal, t, useProps, xml } from "@odoo/owl";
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
    mountViewInDialog,
    mountWebClient,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
    preloadBundle,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { CRYPTO_ALGO } from "@web/core/crypto";
import { isMobileOS } from "@web/core/browser/feature_detection";
import { emojiLoader } from "@web/core/emoji_picker/emoji_loader";
import { ConnectionLostError, rpc, rpcBus, RPCError } from "@web/core/network/rpc";
import { RPCCache } from "@web/core/network/rpc_cache";
import { NotificationContainer } from "@web/core/notifications/notification_container";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    registerOnlineOwner,
    renderOfflineBootFallback,
    retainOfflineMenuScope,
} from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { ActionMenus } from "@web/search/action_menus/action_menus";
import { UIPlugin } from "@web/core/ui/ui_plugin";
import { user } from "@web/core/user";
import { _OriginalIndexedDB as IndexedDB } from "@web/core/utils/indexed_db";
import { session } from "@web/session";
import { QuickCreateState } from "@web/views/kanban/kanban_record_quick_create";
import { ShareTargetDialog } from "@web/webclient/share_target/share_target_dialog";
import { ShareTargetItem } from "@web/webclient/share_target/share_target_item";
import { WebClient } from "@web/webclient/webclient";

for (const [path, mode, scoped] of [
    ["/scoped_app/crm", "standalone", true],
    ["/scoped_app/crm", "browser", false],
    ["/scoped_app/crm-other", "standalone", false],
    ["/odoo/crm", "standalone", false],
]) {
    test(`CRM worker startup on ${path} in ${mode} mode`, async () => {
        mockLocation.assign(path);
        mockMatchMedia({ "display-mode": mode });
        const ready = Promise.withResolvers();
        const registration = {
            active: { state: "activated" },
            scope: `${mockLocation.origin}${scoped ? "/scoped_app/crm" : "/odoo"}`,
        };
        patchWithCleanup(navigator, {
            serviceWorker: {
                controller: null,
                ready: ready.promise,
                register: async (script, { scope }) => {
                    expect.step([script, scope]);
                    return registration;
                },
            },
        });
        const onClear = () => expect.step("clear caches");
        rpcBus.addEventListener("CLEAR-CACHES", onClear);
        after(() => rpcBus.removeEventListener("CLEAR-CACHES", onClear));
        WebClient.prototype.registerServiceWorker.call({
            env: { services: { pwa: { isScopedApp: path.startsWith("/scoped_app/") } } },
            serviceWorkerActivationResolvers: { resolve: () => expect.step("active") },
        });
        await animationFrame();
        expect.verifySteps(scoped ? [] : [["/web/service-worker.js", "/odoo"], "active"]);
        ready.resolve(registration);
        await animationFrame();
        expect.verifySteps(scoped ? ["active"] : ["clear caches"]);
    });
}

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
        [
            A.STATUSBAR_STAGE,
            {
                record: { active: true, type: "opportunity", won_status: "pending" },
                stagesSaved: true,
            },
        ],
    ];
    for (const [action, facts] of actions) {
        const context = { ...firstOutage, ...facts };
        expect(getCrmOfflineCapability(action, { ...context, degraded: false }).status).toBe(
            S.ONLINE
        );
        expect(getCrmOfflineCapability(action, context)).toEqual({
            status: S.UNAVAILABLE,
            reason: "not_ready",
        });
        expect(
            getCrmOfflineCapability(action, {
                ...context,
                readiness: { ...readiness, registry_hash: "previous" },
            }).reason
        ).toBe("not_ready");
        expect(getCrmOfflineCapability(action, { ...context, readiness }).reason).toBe(
            "key_unavailable"
        );
        expect(
            getCrmOfflineCapability(action, { ...context, readiness, keyAvailable: true }).status
        ).toBe(S.PROTECTED_WRITE);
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
                return getCrmOfflineFieldDecision("priority", {
                    ...firstOutage,
                    fieldType: "selection",
                });
            }
            return getCrmOfflineCapability(action, firstOutage);
        },
        announceReason: (message) => expect.step(String(message)),
    });
    after(removeGate);
    star.addEventListener("click", () => expect.step("activated"));
    star.click();
    expect(star.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(star.getAttribute("aria-describedby"))?.textContent).toBe(
        reason
    );
    expect.verifySteps([reason]);
});

test("The gate explains unavailable app, activity and share actions", () => {
    allowTranslations();
    const fixture = getFixture();
    fixture.innerHTML = `
        <div class="o_navbar"><a class="o_app" data-menu-xmlid="mail.menu_root_discuss" href="#">Discuss</a></div>
        <div class="o-overlay-container">
            <div class="o-mail-ActivityMenu"><span class="list-group-item" role="button" tabindex="0">View all activities</span></div>
            <div class="o_dialog"><button data-hotkey="s" data-crm-offline-action="unavailable_view" disabled="">Create</button></div>
        </div>`;
    const removeGate = installCrmOfflineGate({
        isActive: () => true,
        decide: (action) => getCrmOfflineCapability(action, firstOutage),
        announceReason: (message) => expect.step(String(message)),
    });
    after(removeGate);
    const reason = "Not available offline.";
    for (const control of fixture.querySelectorAll("a,span,button")) {
        expect(control.getAttribute("aria-disabled")).toBe("true");
        expect(document.getElementById(control.getAttribute("aria-describedby"))?.textContent).toBe(
            reason
        );
        control.addEventListener("click", () => expect.step("activated"));
        if (control.disabled) {
            const options = { key: "s", code: "KeyS", cancelable: true };
            window.dispatchEvent(
                new KeyboardEvent(
                    "keydown",
                    Object.assign(
                        options,
                        /Mac/i.test(navigator.userAgent) ? { ctrlKey: true } : { altKey: true }
                    )
                )
            );
        } else {
            control.click();
        }
    }
    expect.verifySteps([reason, reason, reason]);
});

for (const dispose of [false, true]) {
    test(`Phone gate defers passive annotations and ${
        dispose ? "discards a disposed scan" : "enforces actions before idle"
    }`, async () => {
        allowTranslations();
        const fixture = getFixture();
        fixture.innerHTML = `
            <div class="o_action">
                <a href="#" class="o_crm_test_activation">Activate</a>
                <a href="#" class="o_crm_test_focus">Focus</a>
                <a href="#" class="o_crm_test_passive">Passive</a>
            </div>`;
        const activation = fixture.querySelector(".o_crm_test_activation");
        const focused = fixture.querySelector(".o_crm_test_focus");
        const passive = fixture.querySelector(".o_crm_test_passive");
        const idle = [];
        const removeGate = installCrmOfflineGate({
            isActive: () => true,
            decide: (action) => getCrmOfflineCapability(action, firstOutage),
            announceReason: (message) => expect.step(String(message)),
            scheduleIdle: (callback) => idle.push(callback),
        });
        if (!dispose) {
            after(removeGate);
        }
        expect(activation.getAttribute("aria-disabled")).toBe(null);
        expect(passive.getAttribute("aria-disabled")).toBe(null);
        activation.addEventListener("click", () => expect.step("activated"));
        activation.click();
        focused.focus();
        expect(activation.getAttribute("aria-disabled")).toBe("true");
        expect(focused.getAttribute("aria-disabled")).toBe("true");
        expect(passive.getAttribute("aria-disabled")).toBe(null);
        expect.verifySteps(["Not saved on this device."]);
        if (dispose) {
            removeGate();
        }
        expect(idle).toHaveLength(1);
        idle.shift()();
        await Promise.resolve();
        expect(passive.getAttribute("aria-disabled")).toBe(dispose ? null : "true");
    });
}

test("Phone form mutations defer passive annotations without delaying refusals", async () => {
    allowTranslations();
    const fixture = getFixture();
    fixture.innerHTML = `<div class="o_action"><div class="o_form_renderer"/></div>`;
    const idle = [];
    const removeGate = installCrmOfflineGate({
        isActive: () => true,
        decide: (action) => getCrmOfflineCapability(action, firstOutage),
        announceReason: (message) => expect.step(String(message)),
        scheduleIdle: (callback) => idle.push(callback),
    });
    after(removeGate);
    const form = fixture.querySelector(".o_form_renderer");
    form.innerHTML = `<a href="#">Activate</a><a href="#">First</a><a href="#">Second</a>`;
    const [activation, first, second] = form.querySelectorAll("a");
    await Promise.resolve();
    expect(first.getAttribute("aria-disabled")).toBe(null);
    expect(second.getAttribute("aria-disabled")).toBe(null);
    activation.addEventListener("click", () => expect.step("activated"));
    activation.click();
    expect.verifySteps(["Not saved on this device."]);
    expect(activation.getAttribute("aria-disabled")).toBe("true");
    idle.shift()({ timeRemaining: () => 0 });
    await Promise.resolve();
    expect(second.getAttribute("aria-disabled")).toBe(null);
    expect(idle).toHaveLength(1);
    idle.shift()({ timeRemaining: () => 50 });
    await Promise.resolve();
    expect(first.getAttribute("aria-disabled")).toBe("true");
    expect(second.getAttribute("aria-disabled")).toBe("true");
});

const ready = { ...firstOutage, readiness, keyAvailable: true };
const opportunity = { active: true, type: "opportunity", won_status: "pending" };
const lost = { ...opportunity, active: false, won_status: "lost" };
const stageMove = {
    groupBy: "stage_id",
    recordsLoaded: true,
    targetStageSaved: true,
    stagesSaved: true,
};

function assertDecision(action, facts, status, reason = null) {
    expect(getCrmOfflineCapability(action, { ...ready, ...facts })).toEqual({ status, reason });
}

for (const action of [A.PIPELINE, A.LIST, A.SAVED_STATE, A.TEAM, A.LEAD, A.HISTORY, A.ACTIVITIES]) {
    test(`Saved ${action} requires a copy and the active owner`, () => {
        assertDecision(action, { saved: true, keyAvailable: false }, S.SUPPORTED_READ);
        assertDecision(action, { saved: false }, S.UNAVAILABLE, "not_saved");
        assertDecision(
            action,
            { saved: true, ownerActive: false },
            S.UNAVAILABLE,
            "key_unavailable"
        );
    });
}

const supportedWrites = [
    [
        A.FORM_SAVE,
        { values: { name: "Harbor", expected_revenue: 25 } },
        { recordKnown: false },
        "not_available",
    ],
    [
        A.STATUSBAR_STAGE,
        { record: opportunity, stagesSaved: true },
        { stagesSaved: false },
        "not_saved",
    ],
    [A.KANBAN_PRIORITY, {}, { canWrite: false }, "not_available"],
    [A.KANBAN_SALESPERSON, { salespeopleSaved: true }, { salespeopleSaved: false }, "not_saved"],
    [A.STAGE_MOVE, stageMove, { targetStageSaved: false }, "not_saved"],
    [
        A.QUICK_CREATE,
        { columnSaved: true, quickCreateViewSaved: true, values: { name: "Harbor" } },
        { quickCreateViewSaved: false },
        "not_saved",
    ],
    [
        A.PENDING_STAGE_MOVE,
        { ...stageMove, pendingCreate: true },
        { pendingCreate: false },
        "pending_create",
    ],
    [A.WON, { record: opportunity }, { record: { ...opportunity, type: "lead" } }, "not_available"],
    [A.RESTORE, { record: lost }, { record: opportunity }, "not_available"],
    [
        A.LOST,
        { record: opportunity, lostReasonsSaved: true },
        { lostReasonsSaved: false },
        "not_saved",
    ],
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
    assertDecision(
        A.STAGE_MOVE,
        { ...stageMove, recordsLoaded: false },
        S.UNAVAILABLE,
        "not_saved"
    );
    assertDecision(
        A.STAGE_DRAG,
        { ...stageMove, groupBy: "user_id" },
        S.UNAVAILABLE,
        "not_available"
    );
    assertDecision(A.PENDING_LEAD, { pendingCreate: true, saved: true }, S.SUPPORTED_READ);
    assertDecision(A.LEAD, { pendingCreate: true, saved: true }, S.UNAVAILABLE, "pending_create");
    assertDecision(A.FORM_SAVE, { pendingCreate: true }, S.UNAVAILABLE, "pending_create");
});

test("An outstanding state change blocks repeat actions on the lead", () => {
    for (const [action, record] of [
        [A.WON, opportunity],
        [A.RESTORE, lost],
        [A.LOST, opportunity],
        [A.ARCHIVE, opportunity],
        [A.UNARCHIVE, lost],
        [A.DELETE, opportunity],
    ]) {
        assertDecision(
            action,
            { record, pendingStateAction: true },
            S.UNAVAILABLE,
            "pending_state_action"
        );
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
    assertDecision(
        A.STAGE_MOVE,
        { ...stageMove, readiness: unsafeMulti, multi: true },
        S.UNAVAILABLE,
        "unsafe"
    );
    assertDecision(A.FORM_CREATE, { degraded: false, protectOnline: true }, S.PROTECTED_WRITE);
    assertDecision(A.FORM_CREATE, {}, S.UNAVAILABLE, "needs_connection");
});

test("Save intent readiness blocks only the matching control", () => {
    const report = {
        ...readiness,
        unsafe_paths: [
            "crm.lead.web_save:create",
            "crm.lead.web_save:field:stage_id",
            "crm.lead.web_save_multi",
            "crm.lead.web_save:other_assignee",
            "crm.lead.web_save:pending_attachments",
        ],
    };
    for (const [action, facts] of [
        [A.STAGE_DRAG, stageMove],
        [A.STAGE_MOVE, stageMove],
        [A.STAGE_MOVE, { ...stageMove, multi: true }],
        [A.PENDING_STAGE_MOVE, { ...stageMove, pendingCreate: true }],
        [A.STATUSBAR_STAGE, { record: opportunity, stagesSaved: true }],
        [A.FORM_FIELD, { stagesSaved: true, fieldName: "stage_id", fieldType: "many2one" }],
        [A.FORM_SAVE, { values: { stage_id: 2, name: "Harbor" } }],
        [A.FORM_CREATE, {}],
        [A.QUICK_CREATE, { columnSaved: true, quickCreateViewSaved: true }],
    ]) {
        assertDecision(action, { ...facts, readiness: report }, S.UNAVAILABLE, "unsafe");
        if (action !== A.PENDING_STAGE_MOVE) {
            assertDecision(
                action,
                { ...facts, readiness: report, degraded: false, protectOnline: true },
                S.ONLINE
            );
        }
    }
    assertDecision(
        A.FORM_FIELD,
        {
            readiness: report,
            fieldName: "name",
            fieldType: "char",
        },
        S.PROTECTED_WRITE
    );
    assertDecision(
        A.FORM_SAVE,
        {
            readiness: report,
            values: { priority: "2", expected_revenue: 25 },
        },
        S.PROTECTED_WRITE
    );
    assertDecision(
        A.FORM_SAVE,
        {
            readiness: report,
            values: { priority: "2" },
            hasAttachments: true,
        },
        S.UNAVAILABLE,
        "unsafe"
    );
    const otherAssignee = user.userId === 2 ? 3 : 2;
    for (const [action, facts] of [
        [A.KANBAN_SALESPERSON, { salespeopleSaved: true }],
        [A.FORM_FIELD, { salespeopleSaved: true, fieldName: "user_id", fieldType: "many2one" }],
    ]) {
        assertDecision(action, { ...facts, readiness: report }, S.PROTECTED_WRITE);
        assertDecision(
            action,
            { ...facts, readiness: report, values: { user_id: user.userId } },
            S.PROTECTED_WRITE
        );
        assertDecision(
            action,
            { ...facts, readiness: report, values: { user_id: otherAssignee } },
            S.UNAVAILABLE,
            "unsafe"
        );
    }
});

const fieldChoices = [
    ["stage_id", "many2one", "stagesSaved"],
    ["user_id", "many2one", "salespeopleSaved"],
    ["tag_ids", "many2many", "tagsSaved"],
    ["email_from", "char"],
    ["phone", "char"],
    ["priority", "selection"],
    ["name", "char"],
    ["expected_revenue", "monetary"],
];

test("Offline fields need the right type, saved choices and live onchange eligibility", () => {
    expect([...CRM_OFFLINE_FIELDS].sort()).toEqual(fieldChoices.map(([name]) => name).sort());
    for (const [name, fieldType, prerequisite] of fieldChoices) {
        const facts = { fieldType, ...(prerequisite ? { [prerequisite]: true } : {}) };
        const decide = (extra) =>
            getCrmOfflineFieldDecision(name, { ...ready, ...facts, ...extra });
        expect(decide({ on_change: true })).toEqual({ status: S.PROTECTED_WRITE, reason: null });
        expect(decide({ fieldType: "one2many" }).reason).toBe("field_unavailable");
        expect(decide({ fieldReadonly: true }).reason).toBe("field_unavailable");
        expect(decide({ createsRelated: true }).reason).toBe("field_unavailable");
        expect(decide({ readiness: { ...readiness, onchange_fields: [name] } }).reason).toBe(
            "onchange"
        );
        if (prerequisite) {
            expect(decide({ [prerequisite]: false }).reason).toBe("not_saved");
        }
    }
    for (const [fieldName, fieldType] of [
        ["partner_id", "many2one"],
        ["team_id", "many2one"],
        ["company_id", "many2one"],
        ["type", "selection"],
        ["probability", "float"],
        ["source_id", "many2one"],
        ["lead_properties", "properties"],
        ["order_ids", "one2many"],
    ]) {
        assertDecision(A.FORM_FIELD, { fieldName, fieldType }, S.UNAVAILABLE, "field_unavailable");
    }
});

test("Tags link or unlink existing records and quick create cannot edit related records", () => {
    const facts = { fieldName: "tag_ids", fieldType: "many2many", tagsSaved: true };
    const tagCommands = [Command.link(7), Command.unlink(8)];
    assertDecision(A.FORM_FIELD, { ...facts, tagCommands }, S.PROTECTED_WRITE);
    assertDecision(A.FORM_SAVE, { ...facts, values: { tag_ids: tagCommands } }, S.PROTECTED_WRITE);
    for (const command of [
        Command.create({ name: "Extra" }),
        Command.set([7]),
        Command.clear(),
        Command.delete(7),
    ]) {
        assertDecision(
            A.FORM_FIELD,
            { ...facts, tagCommands: [command] },
            S.UNAVAILABLE,
            "field_unavailable"
        );
    }
    const create = { columnSaved: true, quickCreateViewSaved: true, stagesSaved: true };
    assertDecision(
        A.QUICK_CREATE,
        {
            ...create,
            values: {
                name: "Harbor",
                expected_revenue: 5,
                priority: "2",
                email_from: "rep@example.test",
                phone: "555-0100",
            },
        },
        S.PROTECTED_WRITE
    );
    assertDecision(
        A.QUICK_CREATE,
        { ...create, values: { stage_id: 1 } },
        S.UNAVAILABLE,
        "field_unavailable"
    );
});

test("Offline-only refusals do not change the healthy desktop path", () => {
    for (const [action, reason] of [
        [A.LIST_WRITE, "list_write"],
        [A.FORM_NEW, "needs_connection"],
        [A.RELATED_CREATE, "field_unavailable"],
        [A.SEARCH, "search_unavailable"],
        [A.LOAD_MORE, "not_saved"],
        [A.PROGRESS_FILTER, "search_unavailable"],
        [A.UNAVAILABLE_VIEW, "not_available"],
        [A.CONNECTION_ACTION, "needs_connection"],
    ]) {
        assertDecision(action, {}, S.UNAVAILABLE, reason);
        assertDecision(action, { degraded: false }, S.ONLINE);
    }
    assertDecision(A.RECOVERY, { ownerActive: false }, S.LOCAL);
    for (const action of [A.RAINBOWMAN, A.IMAGE]) {
        assertDecision(action, {}, S.OMITTED);
        assertDecision(action, { degraded: false }, S.ONLINE);
    }
    assertDecision(
        A.NOTE,
        { threadSaved: true, hasAttachments: true },
        S.UNAVAILABLE,
        "needs_connection"
    );
    assertDecision(
        A.ACTIVITY_DONE,
        { activitySaved: true, hasAttachments: true },
        S.UNAVAILABLE,
        "needs_connection"
    );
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
const crmAction = {
    id: pipeline.actionId,
    res_model: "crm.lead",
    xml_id: "crm.crm_lead_action_pipeline",
};

defineCrmModels();
class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
    _records = [
        { id: 1, name: "New" },
        { id: 2, name: "Qualified" },
    ];
}
class CapabilityLead extends models.Model {
    _name = "crm.lead";
    stage_id = fields.Many2one({ relation: "crm.stage" });
    user_id = fields.Many2one({ relation: "res.users" });
    sequence = fields.Integer();
    partner_id = fields.Many2one({ relation: "res.partner" });
    active = fields.Boolean({ default: true });
    type = fields.Selection({
        selection: [
            ["opportunity", "Opportunity"],
            ["lead", "Lead"],
        ],
    });
    won_status = fields.Selection({
        selection: [
            ["pending", "Pending"],
            ["won", "Won"],
            ["lost", "Lost"],
        ],
    });
    _views = {
        "form,capability_quick_create": '<form><field name="name"/></form>',
        kanban: `<kanban js_class="crm_kanban" default_group_by="stage_id" quick_create_view="capability_quick_create">
            <templates><t t-name="card"><field name="name"/></t></templates>
        </kanban>`,
    };
}
class LostReason extends models.Model {
    _name = "crm.lost.reason";
    name = fields.Char();
    _records = [{ id: 3, name: "Budget" }];
}
class LostWizard extends models.Model {
    _name = "crm.lead.lost";
    lost_reason_id = fields.Many2one({ relation: "crm.lost.reason" });
}
defineModels([Stage, CapabilityLead, LostReason, LostWizard]);

let releaseCapabilityScope;
beforeEach(() => {
    const { localStorage, Storage } = browser;
    patchWithCleanup(browser, {
        requestIdleCallback: (callback) => queueMicrotask(callback),
        Storage: {
            [Symbol.hasInstance]: (storage) =>
                storage === localStorage || storage instanceof Storage,
        },
    });
    const releaseScope = retainOfflineMenuScope();
    releaseCapabilityScope = () => {
        releaseCapabilityScope = null;
        releaseScope();
    };
    after(() => releaseCapabilityScope?.());
});

function bindCapabilityOwner() {
    const factory = window.indexedDB;
    const crypto = Reflect.get(globals, "crypto", window);
    const { BroadcastChannel } = window;
    const dbName = `hoot-crm-capability-${crypto.randomUUID()}`;
    const databases = new Map([
        ["offline_queue", dbName],
        ["crm_offline", `${dbName}-records`],
        ["offline", `${dbName}-reads`],
    ]);
    const channels = new Set();
    const journalConnections = new Set();
    const transactions = new Set();
    let closing = false;
    patchWithCleanup(window, {
        crypto,
        BroadcastChannel: class extends BroadcastChannel {
            constructor(name) {
                super(`${dbName}-${name}`);
                channels.add(this);
            }
        },
    });
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (!databases.has(name)) {
                return super.open(name, ...args);
            }
            const request = super.open(databases.get(name), ...args);
            request.addEventListener("success", () => {
                const connection = request.result;
                if (name === "offline_queue") {
                    if (closing) {
                        connection.close();
                        return;
                    }
                    journalConnections.add(connection);
                }
                const transaction = connection.transaction.bind(connection);
                connection.transaction = (...args) => {
                    const tx = transaction(...args);
                    const { promise, resolve } = Promise.withResolvers();
                    transactions.add(promise);
                    const finish = () => {
                        transactions.delete(promise);
                        resolve();
                    };
                    tx.addEventListener("complete", finish);
                    tx.addEventListener("abort", finish);
                    return tx;
                };
            });
            return request;
        },
    });
    after(async () => {
        closing = true;
        destroyApp();
        releaseCapabilityScope();
        while (transactions.size) {
            await Promise.all(transactions);
        }
        // Deletion must fire versionchange to release the CRM store's cached connection.
        for (const connection of journalConnections) {
            connection.close();
        }
        for (const channel of channels) {
            channel.close();
        }
        for (const name of databases.values()) {
            await new Promise((resolve, reject) => {
                const request = factory.deleteDatabase(name);
                request.onsuccess = resolve;
                request.onerror = () => reject(request.error);
                request.onblocked = () => reject(new Error(`Test database is still open: ${name}`));
            });
        }
    });
    return registerOnlineOwner();
}

function useNativeReadCache(offline) {
    patchWithCleanup(offline, {
        _idb: markRaw(new IndexedDB("offline", session.registry_hash + CRYPTO_ALGO)),
    });
}

async function setupCoordinator({
    readSaved,
    scopeChecked = false,
    store = null,
    standalone = true,
    scopedStore = false,
    durableOwner = scopedStore,
} = {}) {
    if (durableOwner) {
        await bindCapabilityOwner();
    } else {
        patchWithCleanup(window, { indexedDB: undefined });
    }
    allowTranslations();
    patchWithCleanup(OfflinePlugin.prototype, { revalidateKeyed: async () => null });
    const serviceMock = {
        secureContext: true,
        strictDurability: true,
        ...(durableOwner && { isPhoneOrApp: () => false }),
        ...(!scopedStore && { getStore: () => store }),
        refreshEntries: async () => {},
        restoreIntakeReadiness: async () => {},
        ...(readSaved && { readSaved }),
    };
    if (!durableOwner) {
        Object.defineProperty(serviceMock, "ownerActive", {
            configurable: true,
            enumerable: true,
            get() {
                return this.state.ownerActive;
            },
        });
    }
    mockService("crm_offline", serviceMock);
    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    const mail = getService("mail.store");
    await Promise.all([mail.isReadyPromise, mail.messagingMenu.initializeCountersFetcher.fetch()]);
    if (store && !durableOwner) {
        crm.owner = { db: "crm-capability", uid: 1, epoch: "capability-test", state: "active" };
    }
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
    const { offline } = crm;
    let report;
    function setReport(next, companyIds = crm.companySelection) {
        report = next;
        crm.state.intakeReadiness = next
            ? { ...next, registryHash: next.registry_hash, companyIds }
            : null;
    }
    patchWithCleanup(offline, {
        getKeyedReadiness: () => report,
        getKeyedIntakeReadiness: (_name, degraded) => (degraded ? crm.getOfflineIntake() : report),
    });
    crm.verifiedHash = readiness.registry_hash;
    crm.checkedCompanies = true;
    setReport({ ...readiness, lost_action_id: 42 });
    Object.assign(crm.state, {
        ...(scopeChecked && { awaitingScope: false, checkingOnlineBoot: false }),
        ownerActive: true,
        availability: true,
        keyAvailable: true,
        pipelines: standalone ? [pipeline] : [],
        lists: { stages: [{ id: 1 }, { id: 2 }], lostReasons: [{ id: 3 }] },
    });
    crm.syncGate();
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
        setReport,
    };
}

test("Saved-data scope is checked only while degraded", async () => {
    const { crm } = await setupCoordinator();
    for (const [degraded, ownerActive, requiresNetworkRead, allowed, checks] of [
        [false, true, false, false, []],
        [true, false, false, false, ["owner"]],
        [true, true, true, false, ["owner", "scope"]],
        [true, true, false, true, ["owner", "scope"]],
    ]) {
        const scope = {
            isDegraded: () => degraded,
            get ownerActive() {
                expect.step("owner");
                return ownerActive;
            },
            requiresNetworkRead() {
                expect.step("scope");
                return requiresNetworkRead;
            },
        };
        expect(crm.canUseSavedData.call(scope)).toBe(allowed);
        expect.verifySteps(checks);
    }
});

test("A CRM write checks unsafe paths once at intake and falls back only while healthy", async () => {
    const { crm, setDegraded, setReport } = await setupCoordinator({ durableOwner: true });
    patchWithCleanup(crm, { isPhoneOrApp: () => true });
    expect(crm.ownerActive).toBe(true);
    after(crm.setViewContext({ operationFacts: () => ({ canWrite: true, recordKnown: true }) }));
    const unsafeReport = { ...readiness, owner: crm.owner, unsafe_paths: ["crm.lead.web_save"] };
    const config = crm.offline._keyedConfigs.get(CRM_OFFLINE_HANDLER);
    config.assurance = unsafeReport;
    setReport(unsafeReport);
    const unsafePaths = () => {
        expect.step("unsafe paths");
        return ["crm.lead.web_save"];
    };
    patchWithCleanup(unsafeReport, {
        get unsafe_paths() {
            return unsafePaths();
        },
    });
    patchWithCleanup(crm.state.intakeReadiness, {
        get unsafe_paths() {
            return unsafePaths();
        },
    });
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
            kwargs: {
                context: { allowed_company_ids: crm.companySelection },
                specification: { name: {} },
            },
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

class CapabilityTag extends models.Model {
    _name = "crm.tag";
    name = fields.Char();
    color = fields.Integer();
}

class ChoiceLead extends models.Model {
    _name = "crm.lead";
    user_id = fields.Many2one({ relation: "res.users", string: "Salesperson" });
    tag_ids = fields.Many2many({ relation: "crm.tag", string: "Tags" });
}

for (const [field, widget, relation, name] of [
    ["user_id", "many2one_avatar_user", "res.users", "Saved salesperson"],
    ["tag_ids", "many2many_tags", "crm.tag", "Saved tag"],
]) {
    test.tags("mobile");
    test(`A degraded phone form selects an existing ${field} without fetching or creating it`, async () => {
        defineModels([ChoiceLead, CapabilityTag]);
        const { crm, setDegraded } = await setupCoordinator();
        crm.owner ??= { db: "crm", uid: 7, epoch: "active-epoch", state: "active" };
        Object.assign(crm.state, { awaitingScope: false, checking: false });
        const orm = getService("orm");
        const [choiceId] = await orm.create(relation, [{ name }]);
        const [lead] = await orm.create("crm.lead", [{ name: "Harbor", ...opportunity }]);
        const choice = { id: choiceId, display_name: name };
        patchWithCleanup(crm.offline, {
            async searchMany2XRecords(model) {
                return model === relation ? [choice] : [];
            },
            async readMany2XRecords(model, ids) {
                return model === relation && ids.includes(choiceId) ? [choice] : [];
            },
        });
        const view = await mountView({
            type: "form",
            resModel: "crm.lead",
            resId: lead,
            arch: `<form js_class="crm_form"><field name="${field}" widget="${widget}"/></form>`,
        });
        const controller = findComponent(
            view,
            (component) => typeof component.getOfflineLeadHelper === "function"
        );
        const fieldSelector = `.o_field_widget[name='${field}']`;
        expect(`${fieldSelector} input[readonly]`).toHaveCount(1);
        onRpc(relation, ({ method }) => expect.step(method));
        setDegraded(true);
        const input = `${fieldSelector} input.o-autocomplete--input:not([readonly])`;
        await waitFor(input);
        await click(input);
        const option = `${fieldSelector} [role=option]:text('${name}')`;
        await waitFor(option);
        expect(`${option} img`).toHaveCount(0);
        expect(`${fieldSelector} .o_m2o_dropdown_option_search_more`).toHaveCount(0);
        expect(`${fieldSelector} .o_m2o_dropdown_option_create`).toHaveCount(0);
        await click(option);
        await animationFrame();
        const record = controller.model.root;
        if (field === "tag_ids") {
            expect(record.data.tag_ids.currentIds).toEqual([choiceId]);
            expect(record._getChanges().tag_ids.map(([operation, id]) => [operation, id])).toEqual([
                [4, choiceId],
            ]);
        } else {
            expect(record.data.user_id).toEqual(choice);
        }
        expect.verifySteps([]);
    });
}

function activate(target, type = "click", options = {}) {
    const EventType =
        type === "submit" ? SubmitEvent : type === "keydown" ? KeyboardEvent : MouseEvent;
    return target.dispatchEvent(
        new EventType(type, { bubbles: true, cancelable: true, ...options })
    );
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
    for (const control of fixture.querySelectorAll(
        "a,button,form,input,[role=button],[data-menu=company],.o-checkbox,#company-heading"
    )) {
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
    await animationFrame();
    const unavailable = "Not available offline.";
    for (const id of [
        "activity",
        "share",
        "other-app",
        "menu-more",
        "company-heading",
        "company",
        "company-switch",
        "company-check",
        "select-all",
        "company-search",
        "company-confirm",
        "desktop-company-search",
    ]) {
        const control = getControl(id);
        expect(control).toHaveAttribute("aria-disabled", "true");
        expect(document.getElementById(control.getAttribute("aria-describedby"))).toHaveText(
            unavailable
        );
        crm.state.reason = "";
        expect(activate(control)).toBe(false);
        expect(String(crm.state.reason)).toBe(unavailable);
    }
    for (const [id, key] of [
        ["menu-more", "Enter"],
        ["company", " "],
        ["company-search", "a"],
    ]) {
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
    expect(String(crm.getStatus().reason)).toBe("Not saved on this device.");
    expect(activate(queryFirst("#form"), "submit", { submitter: queryFirst("#submit") })).toBe(
        false
    );
    const altKey = !/Mac/i.test(navigator.userAgent);
    for (const key of ["v", "g"]) {
        expect(
            activate(window, "keydown", {
                key,
                code: `Key${key.toUpperCase()}`,
                altKey,
                ctrlKey: !altKey,
            })
        ).toBe(false);
        expect(String(crm.state.reason)).toBe("Needs a connection.");
    }
    expect(activate(unsaved, "keydown", { key: "Enter" })).toBe(false);
    expect(keys).toEqual([]);
    expect(effects).toEqual([]);

    queryFirst(".o_inactive_modal").classList.remove("o_inactive_modal");
    const allowed = [
        "saved",
        "mobile-close",
        "review",
        "retry",
        "install",
        "lost-confirm",
        "dialog-close",
        "outside",
    ];
    for (const id of allowed) {
        activate(getControl(id));
    }
    activate(queryFirst("#lost-form"), "submit", { submitter: queryFirst("#lost-confirm") });
    expect(effects).toEqual([...allowed.map((id) => [id, "click"]), ["lost-form", "submit"]]);
    const app = { id: 25, xmlid: CRM_MENU_XML_ID };
    const configuration = [
        { id: 51, res_model: "crm.stage" },
        { id: 52, res_model: "crm.lost.reason" },
    ];
    patchWithCleanup(getService("menu"), {
        getCurrentApp: () => app,
        getAll: () => configuration.map(({ id }) => ({ appID: app.id, actionID: id })),
    });
    for (const action of configuration) {
        setAction(action);
        expect(crm.isCrmAction()).toBe(true);
        expect(activate(queryFirst("#lost-confirm"))).toBe(false);
        expect(activate(queryFirst("#convert"))).toBe(false);
    }
    setAction({ id: 53, res_model: "res.partner" });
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

test("The CRM gate annotates overlapping DOM changes once and rechecks activation", async () => {
    allowTranslations();
    const fixture = getFixture();
    const overlay = document.createElement("div");
    overlay.className = "o-overlay-container";
    const button = document.createElement("span");
    button.setAttribute("role", "button");
    const marked = document.createElement("span");
    marked.dataset.crmOfflineAction = A.CONNECTION_ACTION;
    const checked = [];
    let allowRecovery = true;
    after(
        installCrmOfflineGate({
            isActive: () => true,
            decide(action, { target }) {
                if (target === button || target === marked) {
                    checked.push(target);
                }
                return allowRecovery && action === A.RECOVERY
                    ? { status: S.LOCAL }
                    : { status: S.UNAVAILABLE, reason: "needs_connection" };
            },
            announceReason: (message) => expect.step(String(message)),
        })
    );

    fixture.append(overlay);
    overlay.append(button, marked);
    button.dataset.availableOffline = "";
    await animationFrame();
    expect(checked.filter((target) => target === button)).toHaveLength(1);
    expect(checked.filter((target) => target === marked)).toHaveLength(1);
    for (const target of [button, marked]) {
        expect(target).toHaveAttribute("aria-disabled", "true");
        expect(document.getElementById(target.getAttribute("aria-describedby"))).toHaveText(
            "Needs a connection."
        );
    }

    checked.length = 0;
    overlay.dataset.crmOfflineEditor = A.NOTE;
    button.dataset.crmOfflineAction = A.RECOVERY;
    delete marked.dataset.crmOfflineAction;
    await animationFrame();
    expect(checked).toEqual([button]);
    for (const target of [button, marked]) {
        expect(target).not.toHaveAttribute("aria-disabled");
        expect(target).not.toHaveAttribute("aria-describedby");
    }

    allowRecovery = false;
    expect(activate(button)).toBe(false);
    expect(checked).toEqual([button, button]);
    expect.verifySteps(["Needs a connection."]);
});

test("The CRM gate batches eager refusal descriptions without delaying focus or activation", async () => {
    allowTranslations();
    const surface = document.createElement("div");
    surface.className = "o_action";
    surface.innerHTML = `
        <button>Native control</button>
        ${'<span role="button" tabindex="0">Custom control</span>'.repeat(140)}`;
    const native = surface.firstElementChild;
    const [first] = surface.querySelectorAll('[role="button"]');
    const focused = surface.lastElementChild;
    const deferred = focused.previousElementSibling;
    deferred.id = "deferred-control";
    const checked = [];
    after(
        installCrmOfflineGate({
            isActive: () => true,
            decide(_action, { target }) {
                checked.push(target);
                return { status: S.UNAVAILABLE, reason: "needs_connection" };
            },
            announceReason: (reason) => expect.step(String(reason)),
        })
    );
    getFixture().append(surface);
    native.addEventListener("click", () => expect.step("native click"));
    await Promise.resolve();
    expect(checked).toEqual([]);

    focused.focus();
    expect(focused).toHaveAttribute("aria-disabled", "true");
    expect(activate(native)).toBe(false);
    expect(checked).toEqual([focused, native]);
    expect.verifySteps(["Needs a connection."]);

    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(first).toHaveAttribute("aria-disabled", "true");
    expect(deferred).not.toHaveAttribute("aria-disabled");
    await waitFor('#deferred-control[aria-disabled="true"]');
    expect(document.getElementById(deferred.getAttribute("aria-describedby"))).toHaveText(
        "Needs a connection."
    );
    expect(native).not.toHaveAttribute("aria-describedby");
    expect(checked.filter((target) => target === native)).toHaveLength(1);
});

test("A pending Kanban preview does not inherit a disabled card root", async () => {
    allowTranslations();
    getFixture().innerHTML = `<div class="o_action">
        <article class="o_kanban_record"><button type="button">Pending opportunity</button></article>
    </div>`;
    const article = queryFirst("article.o_kanban_record");
    const preview = article.querySelector("button");
    after(
        installCrmOfflineGate({
            isActive: () => true,
            decide: (action) =>
                action === A.PENDING_LEAD
                    ? { status: S.SUPPORTED_READ }
                    : { status: S.UNAVAILABLE, reason: "not_saved" },
            announceReason: (reason) => expect.step(String(reason)),
        })
    );
    expect(article).toHaveAttribute("aria-disabled", "true");
    article.dataset.crmPendingPreview = "true";
    await animationFrame();
    expect(article).not.toHaveAttribute("aria-disabled");
    expect(document.getElementById(article.getAttribute("aria-describedby"))).toHaveText(
        "Not saved on this device."
    );

    preview.dataset.availableOffline = "";
    preview.dataset.crmOfflineAction = A.PENDING_LEAD;
    preview.addEventListener("click", () => expect.step("preview"));
    expect(activate(article, "keydown", { key: "Enter" })).toBe(true);
    expect(activate(preview, "keydown", { key: " " })).toBe(true);
    expect(activate(preview)).toBe(true);
    expect.verifySteps(["preview"]);
});

test("Destroying a degraded CRM mount removes its document gate without a worker", async () => {
    patchWithCleanup(navigator.serviceWorker, { controller: null });
    const { crm, setDegraded } = await setupCoordinator();
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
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

test("Standalone generic opportunity Save announces the offline refusal before changing the draft", async () => {
    const setOffline = mockOffline();
    const { crm, setAction } = await setupCoordinator();
    setAction({ id: 51, res_model: "crm.lead" });
    onRpc("crm.lead", "web_save", () => expect.step("unprotected write"));
    onRpc("/crm/offline/call_kw/crm.lead/web_save", () => expect.step("guarded write"));
    const view = await mountView({
        type: "form",
        resModel: "crm.lead",
        arch: '<form><field name="name" required="1"/></form>',
    });
    const record = findComponent(
        view,
        (component) => component.model?.root?.resModel === "crm.lead"
    ).model.root;
    const name = ".o_field_widget[name=name] input";
    const save = ".o_form_button_save[aria-label='Save manually']";
    const alert = ".o_notification[role=alert]";
    const draft = "Unsaved opportunity";
    await contains(name).edit(draft);
    expect(record.data.name).toBe(draft);
    expect(await record.checkValidity()).toBe(true);
    expect(crm.view).toBe(undefined);
    expect(".o_crm_offline_status").toHaveCount(0);

    await setOffline(true);
    expect(save).toBeEnabled();
    expect(alert).toHaveCount(0);
    patchWithCleanup(record, {
        save() {
            expect.step("record save");
            return super.save(...arguments);
        },
    });
    await contains(save).click();
    const reason = "This change needs a connection. It was not saved.";
    const pointerAlert = await waitFor(alert);
    expect(pointerAlert).toHaveText(reason);
    const accessModifier = /Mac/i.test(navigator.userAgent) ? { ctrlKey: true } : { altKey: true };
    expect(
        activate(queryFirst(name), "keydown", { key: "s", code: "KeyS", ...accessModifier })
    ).toBe(false);
    await waitUntil(() => !pointerAlert.isConnected);
    expect(await waitFor(alert)).toHaveText(reason);
    expect(alert).toHaveCount(1);
    expect(record.isNew).toBe(true);
    expect(record.dirty).toBe(true);
    expect(record.data.name).toBe(draft);
    expect(name).toHaveValue(draft);
    expect(save).toBeEnabled();
    expect(".o_form_button_cancel").toBeEnabled();
    expect(crm.offline._ormToSync()).toEqual({});
    expect.verifySteps([]);
});

test("The degraded gate classifies stock CRM mutations without relabeling other controls", async () => {
    const { crm, setAction, setDegraded } = await setupCoordinator();
    setAction({ id: 51, res_model: "crm.lead" });
    crm.action.currentController.props = { type: "list" };
    getFixture().innerHTML = `
        <div class="o_action o_list_view">
            <button class="o_list_button_save">Save list edits</button>
            <div class="o_selection_container">
                <div class="o_cp_action_menus">
                    <button data-hotkey="u" aria-expanded="true">Actions</button>
                    <button data-hotkey="shift+u" aria-expanded="false">Print</button>
                </div>
            </div>
        </div>
        <div class="o-overlay-container">
            <div class="o-dropdown--menu" role="menu">
                <span id="merge-item" class="o-dropdown-item o_menu_item o_crm_offline_stock_merge" role="menuitem">Prospects zusammenführen</span>
                <span id="archive-item" class="o-dropdown-item o_menu_item" role="menuitem"><i data-icon="archive"></i>Archive</span>
                <span id="print-item" class="o-dropdown-item o_menu_item" role="menuitem"><i data-icon="print"></i>Print</span>
                <a id="other-link" class="o-dropdown-item o_menu_item" role="menuitem" href="/odoo/other">Merge Leads/Opportunities</a>
            </div>
            <span id="other-item" class="o-dropdown-item o_menu_item" role="menuitem">Unrelated menu entry</span>
            <div class="o_dialog">
                <div class="o_field_widget" name="opportunity_ids">
                    <table><tbody><tr>
                        <td class="o_data_cell"><a id="lead-link" href="/odoo/crm/1">Lead</a></td>
                        <td class="o_list_record_remove"><button id="remove-row" name="delete"></button></td>
                        <td class="o_field_x2many_list_row_add"><button id="add-row"></button></td>
                    </tr></tbody></table>
                </div>
                <button type="object" name="action_merge" data-hotkey="q"><span id="merge-submit">Merge</span></button>
                <button id="discard" class="o_form_button_cancel">Discard</button>
            </div>
            <div class="o_dialog o_inactive_modal">
                <button id="other-merge" type="object" name="action_merge">Merge</button>
                <button id="other-save" class="o_form_button_save">Save another record</button>
            </div>
        </div>`;
    const decision = (action, selector) => crm.gateDecision(action, queryFirst(selector));
    const refused = { status: S.UNAVAILABLE, reason: "change_not_saved" };
    const items = ["#merge-item", "#archive-item"];
    const wizard = ["#merge-submit", "#remove-row", "#add-row"];
    for (const selector of [...items, ...wizard]) {
        expect(decision(A.CONNECTION_ACTION, selector).status).toBe(S.ONLINE);
    }

    setDegraded(true);
    patchWithCleanup(crm.notification, {
        add(text) {
            expect.step(String(text));
            return super.add(...arguments);
        },
    });
    for (const selector of [...items, ...wizard]) {
        expect(decision(A.CONNECTION_ACTION, selector)).toEqual(refused);
        const control = queryFirst(selector);
        control.addEventListener("click", () => expect.step("activated"));
        expect(activate(control)).toBe(false);
    }
    const accessModifier = /Mac/i.test(navigator.userAgent) ? { ctrlKey: true } : { altKey: true };
    expect(
        activate(queryFirst("#discard"), "keydown", { key: "q", code: "KeyQ", ...accessModifier })
    ).toBe(false);
    expect.verifySteps(Array(6).fill("This change needs a connection. It was not saved."));

    for (const [action, selector, reason] of [
        [A.LIST_WRITE, ".o_list_button_save", "list_write"],
        [A.CONNECTION_ACTION, "#print-item", "needs_connection"],
        [A.CONNECTION_ACTION, "#other-item", "needs_connection"],
        [A.CONNECTION_ACTION, "#other-merge", "needs_connection"],
        [A.SAVED_STATE, "#other-link", "not_saved"],
        [A.SAVED_STATE, "#lead-link", "not_saved"],
    ]) {
        expect(decision(action, selector).reason).toBe(reason);
    }
    expect(decision(A.RECOVERY, "#discard").status).toBe(S.LOCAL);
    expect(decision(A.FORM_SAVE, "#other-save").reason).not.toBe(refused.reason);

    const mergeItem = queryFirst("#merge-item");
    mergeItem.classList.remove("o_crm_offline_stock_merge");
    expect(decision(A.CONNECTION_ACTION, "#merge-item").reason).toBe("needs_connection");
    mergeItem.classList.add("o_crm_offline_stock_merge");

    crm.setViewContext({});
    for (const selector of items) {
        expect(decision(A.CONNECTION_ACTION, selector).reason).toBe("needs_connection");
    }
    for (const selector of wizard) {
        expect(decision(A.CONNECTION_ACTION, selector)).toEqual(refused);
    }
});

for (const [small, menuName] of [
    [false, "Actions"],
    [true, "Cog"],
]) {
    test(`One stock ${menuName} menu distinguishes verified Merge from Send email and other bindings`, () =>
        checkStockMergeMenu(small));
}

async function checkStockMergeMenu(small) {
    mockTouch(small);
    class MergeWizard extends models.Model {
        _name = "crm.merge.opportunity";
        _views = {
            form: '<form><footer><button special="cancel" string="Cancel"/></footer></form>',
        };
    }
    defineModels([MergeWizard]);
    CapabilityLead._views = { ...CapabilityLead._views, list: '<list><field name="name"/></list>' };
    const bindings = [
        {
            id: 806,
            name: "Send email",
            xml_id: "crm.action_lead_mass_mail",
            model: "mail.compose.message",
        },
        {
            id: 719,
            name: "Prospects zusammenführen",
            xml_id: "crm.action_merge_opportunities",
            model: "crm.merge.opportunity",
        },
        {
            id: 407,
            name: "Another merge wizard",
            xml_id: "custom.another_merge",
            model: "crm.merge.opportunity",
        },
    ];
    const [email, merge, custom] = bindings;
    CapabilityLead._toolbar = {
        action: bindings.map(({ id, name }) => ({ id, name, binding_view_types: "list,kanban" })),
    };
    const listId = 55;
    defineActions([
        { id: listId, name: "Stock CRM list", res_model: "crm.lead", views: [[false, "list"]] },
        ...bindings.map(({ id, name, xml_id, model }) => ({
            id,
            name,
            xml_id,
            res_model: model,
            type: "ir.actions.act_window",
            target: "new",
            views: [[false, "form"]],
        })),
    ]);
    onRpc("/web/action/load", async (request) => {
        const { params } = await request.json();
        if (params.action_id !== listId) {
            expect.step(params.action_id);
        }
    });
    const { crm, setDegraded } = await setupCoordinator({ standalone: false });
    getService(UIPlugin).isSmall.set(small);
    const leads = MockServer.env["crm.lead"];
    leads.create([{ name: "Harbor" }, { name: "Bay" }]);
    const ids = leads.search([]);
    await mountWebClient();
    await getService("action").doAction(listId);

    const selection = ".o_list_view .o_selection_container";
    const toggle = '.o_cp_action_menus button[data-hotkey="u"]';
    const desktopToggle = `${selection} ${toggle}`;
    const actionsToggle = small
        ? `.o_list_view ${toggle}:has([data-icon="more_vert"])`
        : desktopToggle;
    const item = ({ name }) => `.o-dropdown--menu .o_menu_item:contains(${name})`;
    const openActions = async () => {
        if (!getFixture().querySelector(selection)) {
            if (small) {
                for (const index of [0, 1]) {
                    const { drop } = await contains(`.o_list_view .o_data_row:eq(${index})`).drag();
                    await drop();
                }
            } else {
                await contains(".o_list_view thead .o_list_record_selector input").click();
            }
        }
        await contains(actionsToggle).click();
    };
    const closeWizard = async () => {
        await contains(".o_dialog .btn-close").click();
        await waitForNone(".o_dialog");
    };
    const noWrites = watchRequests(
        (url) =>
            url.startsWith("/crm/offline/") ||
            /\/(?:call_button|web_save|web_save_multi|action_merge|action_send_mail)(?:\/|$)/.test(
                url
            )
    );
    const assertRefusal = (binding, reason) => {
        const control = queryFirst(item(binding));
        expect(control).toHaveAttribute("aria-disabled", "true");
        expect(document.getElementById(control.getAttribute("aria-describedby"))).toHaveText(
            reason
        );
        expect(activate(control)).toBe(false);
        expect(activate(control, "keydown", { key: "Enter" })).toBe(false);
    };
    const connection = "Needs a connection.";

    await openActions();
    expect(selection).toHaveCount(1);
    expect(desktopToggle).toHaveCount(small ? 0 : 1);
    expect(item(merge)).not.toHaveClass("o_crm_offline_stock_merge");
    setDegraded(true);
    await waitFor(`${item(merge)}[aria-disabled="true"]`);
    for (const binding of bindings) {
        assertRefusal(binding, connection);
    }
    expect.verifySteps([]);

    setDegraded(false);
    await waitFor(`${item(merge)}:not([aria-disabled])`);
    await contains(item(custom)).click();
    await closeWizard();
    await openActions();
    await contains(item(email)).click();
    await closeWizard();
    await openActions();
    await contains(item(merge)).click();
    await closeWizard();
    expect.verifySteps([custom.id, email.id, merge.id]);

    await openActions();
    expect(item(merge)).toHaveClass("o_crm_offline_stock_merge");
    expect(item(email)).not.toHaveClass("o_crm_offline_stock_merge");
    expect(item(custom)).not.toHaveClass("o_crm_offline_stock_merge");
    setDegraded(true);
    await waitFor(`${item(merge)}[aria-disabled="true"]`);
    assertRefusal(merge, "This change needs a connection. It was not saved.");
    assertRefusal(email, connection);
    assertRefusal(custom, connection);
    expect(".o_dialog").toHaveCount(0);
    expect(crm.offline._ormToSync()).toEqual({});
    expect(noWrites).toEqual([]);
    expect(leads.search([])).toEqual(ids);
    expect.verifySteps([]);

    setDegraded(false);
    for (const binding of bindings) {
        await waitFor(`${item(binding)}:not([aria-disabled])`);
    }
    expect(item(merge)).not.toHaveAttribute("aria-describedby");
    await contains(item(email)).click();
    expect(".o_dialog").toHaveCount(1);
    expect.verifySteps([]);
}

test("Stock CRM dialog Save keeps a valid draft and announces Alt+S offline", async () => {
    const setOffline = mockOffline();
    const { crm } = await setupCoordinator();
    onRpc("crm.lead", "web_save", () => expect.step("unprotected write"));
    onRpc("/crm/offline/call_kw/crm.lead/web_save", () => expect.step("guarded write"));
    await mountViewInDialog({
        type: "form",
        resModel: "crm.lead",
        arch: '<form><field name="name" required="1"/></form>',
    });
    const name = ".o_dialog .o_field_widget[name=name] input";
    const draft = "Unsaved opportunity";
    await contains(name).edit(draft);
    await setOffline(true);
    const button = await waitFor(
        ".o_dialog .o_form_button_save.o_disabled_offline[data-crm-offline-refusal=change_not_saved]"
    );
    expect(button.disabled).toBe(true);
    const modifier = /Mac/i.test(navigator.userAgent) ? { ctrlKey: true } : { altKey: true };
    expect(activate(queryFirst(name), "keydown", { key: "s", ...modifier })).toBe(false);
    expect(button.closest(".o_dialog").querySelector(".o_crm_offline_overlay_status")).toHaveText(
        "This change needs a connection. It was not saved."
    );
    expect(name).toHaveValue(draft);
    expect(crm.offline._ormToSync()).toEqual({});
    expect.verifySteps([]);
});

for (const [label, buttonMarkup, hotkey] of [
    [
        "stock dialog Save",
        '<button class="o_form_button_save o_disabled_offline" data-crm-offline-refusal="change_not_saved" data-hotkey="s" disabled>Save</button>',
        "s",
    ],
    [
        "Merge",
        '<button class="o_disabled_offline" name="action_merge" type="object" data-hotkey="q" disabled><span>Merge</span></button>',
        "q",
    ],
    [
        "Merge row",
        '<div class="o_field_widget" name="opportunity_ids"><button class="o_disabled_offline" disabled>Remove</button></div><button hidden name="action_merge" type="object"></button>',
    ],
]) {
    test(`The CRM dialog explains a native-disabled ${label} without receiving a click`, () => {
        allowTranslations();
        getFixture().innerHTML = `<div class="o_dialog"><div class="modal-footer">${buttonMarkup}</div></div>`;
        const dialog = queryFirst(".o_dialog");
        const button = queryFirst(".o_disabled_offline");
        const target = button.firstElementChild ?? button;
        const reason = "This change needs a connection. It was not saved.";
        after(
            installCrmOfflineGate({
                isActive: () => true,
                decide: () => ({ status: S.UNAVAILABLE, reason: "change_not_saved" }),
                announceReason: () => expect.step("outside the dialog"),
            })
        );
        const status = dialog.querySelector("[role=status]");
        button.addEventListener("click", () => expect.step("button handler"));
        const pointer = (type, pointerId) =>
            target.dispatchEvent(
                new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    isPrimary: true,
                    pointerId,
                })
            );

        pointer("pointerdown", 1);
        pointer("pointercancel", 1);
        pointer("pointerup", 1);
        expect(status).toHaveText("");
        pointer("pointerdown", 2);
        pointer("pointerup", 2);
        expect(status).toHaveText(reason);
        expect(button.disabled).toBe(true);
        expect(document.getElementById(button.getAttribute("aria-describedby"))).toHaveText(reason);
        button.click();
        if (hotkey) {
            status.textContent = "";
            const modifier = /Mac/i.test(navigator.userAgent)
                ? { ctrlKey: true }
                : { altKey: true };
            expect(activate(dialog, "keydown", { key: hotkey, ...modifier })).toBe(false);
            expect(status).toHaveText(reason);
        }
        expect.verifySteps([]);
    });
}

for (const openOffline of [true, false]) {
    test(`Stock CRM List Actions announces refusals when opened ${
        openOffline ? "offline" : "online"
    }`, async () => {
        const setOffline = mockOffline();
        await setupCoordinator();
        if (openOffline) {
            await setOffline(true);
        }
        const surface = document.createElement("div");
        surface.className = "o_action o_list_view";
        getFixture().append(surface);
        await mountWithCleanup(ActionMenus, {
            target: surface,
            componentEnv: { config: { viewType: "list" } },
            props: {
                resModel: "crm.lead",
                context: {},
                getActiveIds: () => [1, 2],
                items: {
                    action: [{ description: "Merge", callback: () => expect.step("merged") }],
                },
            },
        });
        await contains(".o_cp_action_menus button[data-hotkey=u]").click();
        const selector = ".o-dropdown-item.o_menu_item";
        const entry = await waitFor(selector);
        expect(entry).toHaveText("Merge");
        const menu = entry.closest("[role=menu]");
        const statusSelector = '[role="status"][aria-live="polite"]';
        if (!openOffline) {
            expect(menu.querySelector(statusSelector)).toBe(null);
            expect(entry.hasAttribute("aria-disabled")).toBe(false);
            await setOffline(true);
        }
        await waitFor(`${selector}[aria-disabled=true]`);
        expect(queryFirst(selector)).toBe(entry);
        expect(getComputedStyle(entry).pointerEvents).toBe("auto");
        const { x, y, width, height } = entry.getBoundingClientRect();
        const hit = document.elementFromPoint(x + width / 2, y + height / 2);
        expect(hit?.closest(selector)).toBe(entry);
        const reason = document.getElementById(entry.getAttribute("aria-describedby")).textContent;
        const status = menu.querySelector(statusSelector);
        expect(status).toHaveText("");
        await click(hit);
        expect(status).toHaveText(reason);
        status.textContent = "";
        entry.focus();
        await press("Enter");
        expect(status).toHaveText(reason);
        expect.verifySteps([]);

        await setOffline(false);
        expect(queryFirst(selector)).toBe(entry);
        expect(entry.hasAttribute("aria-disabled")).toBe(false);
        expect(entry.hasAttribute("aria-describedby")).toBe(false);
        expect(menu.querySelector(statusSelector)).toBe(null);
        expect(entry.classList.contains("pe-auto")).toBe(false);
        expect(getComputedStyle(entry).pointerEvents).toBe("auto");
        await click(entry);
        expect.verifySteps(["merged"]);
    });
}

for (const resModel of ["crm.stage", "crm.lost.reason"]) {
    test(`Open ${resModel} configuration explains offline refusals`, async () => {
        const { setAction, setDegraded } = await setupCoordinator();
        const app = { id: 25, xmlid: CRM_MENU_XML_ID };
        const action = { id: 51, res_model: resModel };
        patchWithCleanup(getService("menu"), {
            getCurrentApp: () => app,
            getAll: () => [{ appID: app.id, actionID: action.id }],
        });
        await mountWithCleanup(NotificationContainer, { noMainContainer: true });
        getFixture().insertAdjacentHTML(
            "beforeend",
            `
            <div class="o_action o_list_view">
                <button type="button" class="btn btn-primary o_list_button_add" aria-describedby="online-hint" data-hotkey="c">New</button>
                <span id="online-hint">Online help</span>
                <div class="o_data_row" tabindex="0">Configuration row</div>
            </div>`
        );
        const create = queryFirst(".o_list_button_add");
        const row = queryFirst(".o_data_row");
        const effects = [];
        create.addEventListener("click", () => effects.push("new"));
        row.addEventListener("click", () => effects.push("row"));
        const alert = ".o_notification[role=alert]";
        const reason = "Not available offline.";
        setAction(action);
        create.focus();
        expect(activate(create)).toBe(true);
        expect(alert).toHaveCount(0);

        setDegraded(true);
        expect(await waitFor(alert)).toHaveText(reason);
        expect(create).toBeFocused();
        expect(create).toHaveClass("o_crm_offline_refused_native");
        expect(create).toHaveStyle({ cursor: "not-allowed" });
        expect(create.getAttribute("aria-disabled")).toBe("true");
        const [hintId, reasonId] = create.getAttribute("aria-describedby").split(" ");
        expect(hintId).toBe("online-hint");
        expect(document.getElementById(reasonId)).toHaveText(reason);
        expect(row.getAttribute("aria-describedby")).toBe(reasonId);
        expect(activate(create, "keydown", { key: "Tab" })).toBe(true);
        expect(activate(create, "keydown", { key: "Enter" })).toBe(false);
        expect(activate(create)).toBe(false);
        expect(activate(row)).toBe(false);
        expect(effects).toEqual(["new"]);
        expect(alert).toHaveCount(1);

        await click(`${alert} .o_notification_close`);
        await waitForNone(alert);
        const altKey = !/Mac/i.test(navigator.userAgent);
        expect(
            activate(window, "keydown", { key: "c", code: "KeyC", altKey, ctrlKey: !altKey })
        ).toBe(false);
        expect(await waitFor(alert)).toHaveText(reason);
        expect(effects).toEqual(["new"]);

        setAction({ id: 53, res_model: "res.partner" });
        await waitForNone(alert);
        expect(create).not.toHaveClass("o_crm_offline_refused_native");
        expect(create.hasAttribute("aria-disabled")).toBe(false);
        expect(create.getAttribute("aria-describedby")).toBe("online-hint");
        expect(document.getElementById(reasonId)).toBe(null);
        expect(activate(create)).toBe(true);
        setAction(action);
        expect(await waitFor(alert)).toHaveText(reason);
        setDegraded(false);
        await waitForNone(alert);
        expect(activate(row)).toBe(true);
        expect(effects).toEqual(["new", "new", "row"]);
    });
}

const readForm = `<form><sheet><field name="name"/></sheet></form>`;
function leadForm(header) {
    return `<form js_class="crm_form"><header>${header}</header><sheet>
        <field name="active" invisible="1"/><field name="type" invisible="1"/>
        <field name="won_status" invisible="1"/><field name="name"/>
    </sheet></form>`;
}

test("Manual Save previews a dirty stage before activation", async () => {
    const { crm, setDegraded, setReport } = await setupCoordinator({ scopeChecked: true });
    const [id] = await getService("orm").create("crm.lead", [
        { name: "Harbor", stage_id: 1, ...opportunity },
    ]);
    crm.state.leadIds = new Set([id]);
    const view = await mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
        arch: leadForm(`<field name="stage_id"/>`),
    });
    const controller = findComponent(
        view,
        (component) => typeof component.crmActionFacts === "function"
    );
    const { root } = controller.model;
    const save = 'button.o_form_button_save[aria-label="Save manually"]';
    const requests = watchRequests((url) => WRITE_ROUTE.test(url));
    const queued = recordQueuedRequests(crm);
    setReport({ ...readiness, unsafe_paths: ["crm.lead.web_save:field:stage_id"] });
    await root.update({ name: "Harbor draft" });
    setDegraded(true);
    await waitFor(`${save}:visible:enabled[data-available-offline]`);
    setDegraded(false);
    await root.update(
        { stage_id: { id: 2, display_name: "Qualified" } },
        { withoutOnchange: true }
    );
    await waitFor(`${save}:visible:enabled[data-available-offline]`);
    expect(controller.crmActionFacts(A.FORM_SAVE).values).toBe(undefined);
    setDegraded(true);
    await waitFor(
        `${save}:visible:disabled[data-crm-offline-refusal="unsafe"]:not([data-available-offline])`
    );
    expect(root._getChanges()).toEqual({ name: "Harbor draft", stage_id: 2 });
    expect(
        crm
            .getUnavailableReasons()
            .some(({ kind, reasons }) => kind === A.FORM_SAVE && reasons.includes("unsafe"))
    ).toBe(true);
    expect(queued).toEqual([]);
    expect(requests).toEqual([]);
});

test("Form buttons use the exact Lost action from readiness", async () => {
    const { crm, setDegraded, setReport } = await setupCoordinator({ scopeChecked: true });
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
        arch: leadForm(`
            <button name="42" type="action" string="Lost" class="btn-secondary" data-hotkey="l"
                    invisible="won_status != 'pending' or not active"/>
            <button name="43" type="action" string="Other action" class="btn-secondary" data-hotkey="o"/>
            <button name="action_set_won_rainbowman" type="object" string="Won" data-hotkey="w"/>`).replace(
            "<form>",
            '<form js_class="crm_form">'
        ),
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
    expect(
        `${lostButton}[data-available-offline][data-crm-offline-action="lost"][data-hotkey="l"]`
    ).toHaveCount(1);
    expect(
        `${otherButton}.btn-secondary[data-hotkey="o"]:not([data-crm-offline-action])`
    ).toHaveCount(1);
    expect(`${wonButton}[data-crm-offline-action="won"]`).toHaveCount(1);
    setReport({ ...readiness, lost_action_id: 43 });
    setDegraded(false);
    await animationFrame();
    await openOverflow();
    setDegraded(true);
    await animationFrame();
    expect(`${lostButton}[data-crm-offline-action="lost"]`).toHaveCount(1);
    expect(`${otherButton}[data-crm-offline-action="lost"]`).toHaveCount(0);
    crm.state.keyAvailable = false;
    await animationFrame();
    expect(`${lostButton}[data-crm-offline-action]`).toHaveCount(0);
    expect(`${otherButton}[data-crm-offline-action]`).toHaveCount(0);
});

function watchRequests(matches = () => true) {
    const requests = [];
    const listener = ({ detail: { url, data } }) => {
        if (matches(url, data.params)) {
            requests.push(url);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", listener);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", listener));
    return requests;
}

function isNotLeadListRead(url, params) {
    return (
        url !== "/web/dataset/call_kw/crm.lead/web_search_read" ||
        params?.model !== "crm.lead" ||
        params?.method !== "web_search_read"
    );
}

function recordQueuedRequests(crm) {
    const requests = [];
    crm.owner ??= { db: "crm", uid: 7, epoch: "active-epoch", state: "active" };
    patchWithCleanup(crm.offline, {
        submit(handler, op) {
            expect(handler).toBe(CRM_OFFLINE_HANDLER);
            expect(op.intake).toBe("offline");
            return super.submit(handler, op);
        },
        async _intakeKeyed(handler, prepared, { onQueued }) {
            const { creates = false, dependency, ...value } = structuredClone(prepared);
            requests.push(value.request);
            onQueued({
                ...crm.owner,
                key: `queued-${requests.length}`,
                state: "pending",
                creates,
                dependency,
                value: { ...value, name: handler, intake: "offline" },
            });
            return { queued: true };
        },
    });
    return requests;
}

const WRITE_ROUTE =
    /\/crm\/offline\/|\/(web_save|web_save_multi|web_unlink|action_archive|action_unarchive|name_create|create|write)$|\/mail\/message\/post$/;

for (const [label, method, values, invisible, commits] of [
    [
        "Won",
        "action_set_won_rainbowman",
        opportunity,
        "won_status == 'won' or type == 'lead' or not active",
        true,
    ],
    [
        "Restore",
        "action_restore",
        { ...opportunity, active: false, won_status: "lost" },
        "won_status != 'lost'",
        true,
    ],
    [
        "Won",
        "action_set_won_rainbowman",
        opportunity,
        "won_status == 'won' or type == 'lead' or not active",
        false,
    ],
    [
        "Restore",
        "action_restore",
        { ...opportunity, active: false, won_status: "lost" },
        "won_status != 'lost'",
        false,
    ],
]) {
    test(`${label} ${
        commits ? "queues after saving" : "refuses when it cannot save"
    } a lead opened before the cut`, async () => {
        const writing = Promise.withResolvers();
        const commit = Promise.withResolvers();
        const captured = Promise.withResolvers();
        const snapshots = new Map();
        const { crm, setDegraded } = await setupCoordinator({
            scopeChecked: true,
            store: {
                getAccessVersion: async () => ({ version: "current" }),
                async saveLead(id, data, { savedAt }) {
                    writing.resolve();
                    await commit.promise;
                    if (commits) {
                        snapshots.set(id, { data, savedAt });
                    }
                    return commits;
                },
                getLead: async (id) => snapshots.get(id),
                getEvictionNotice: async () => false,
            },
        });
        patchWithCleanup(crm, {
            async capture(method, args) {
                const saved = await super.capture(...arguments);
                if (method === "saveLead") {
                    captured.resolve({ id: args[0], saved });
                }
                return saved;
            },
        });
        const setOffline = mockOffline();
        const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...values }]);
        const queued = recordQueuedRequests(crm);
        const writes = watchRequests((url) => url.includes("/call_button/crm.lead/"));
        const view = await mountView({
            type: "form",
            resModel: "crm.lead",
            resId: id,
            context: { active_test: false },
            config: { cache: false },
            arch: leadForm(
                `<button name="${method}" type="object" string="${label}" invisible="${invisible}"/>`
            ),
        });
        await writing.promise;
        const button = `button[name="${method}"]`;
        const refused = `${button}:disabled[data-crm-offline-refusal="not_available"]`;
        const controller = findComponent(
            view,
            (component) => typeof component.crmActionFacts === "function"
        );
        expect(button).toBeEnabled();
        expect(button).not.toHaveAttribute("data-available-offline");

        setDegraded(true);
        await setOffline(true);
        expect(refused).toHaveCount(1);
        expect(await controller.beforeExecuteActionButton({ type: "object", name: method })).toBe(
            false
        );
        expect(queued).toEqual([]);
        expect(writes).toEqual([]);

        commit.resolve();
        expect(await captured.promise).toEqual({ id, saved: commits });
        if (!commits) {
            expect(refused).toHaveCount(1);
            expect(
                await controller.beforeExecuteActionButton({ type: "object", name: method })
            ).toBe(false);
            expect(queued).toEqual([]);
            expect(writes).toEqual([]);
            return;
        }
        await waitFor(`${button}:visible:enabled[data-available-offline]`);
        await click(button);
        await waitUntil(() => queued.length > 0);
        await animationFrame();
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({
            url: `/crm/offline/call_button/crm.lead/${method}`,
            params: { model: "crm.lead", method, args: [[id]] },
        });
        expect(writes).toEqual([]);
    });
}

for (const [cause, error, peer] of [
    ["failed capture", "NotReadableError", false],
    ["quota eviction", "QuotaExceededError", false],
    ["peer quota eviction", "QuotaExceededError", true],
]) {
    test(`Won refuses stale snapshot membership after ${cause}`, async () => {
        const { crm, setDegraded } = await setupCoordinator({
            scopeChecked: true,
            scopedStore: true,
        });
        const [id, otherId] = await getService("orm").create("crm.lead", [
            { name: "Harbor", ...opportunity },
            { name: "Summit", ...opportunity },
        ]);
        const method = "action_set_won_rainbowman";
        const button = `button[name="${method}"]`;
        const queued = recordQueuedRequests(crm);
        const setOffline = mockOffline();
        const view = await mountView({
            type: "form",
            resModel: "crm.lead",
            resId: id,
            config: { cache: false },
            arch: leadForm(`<button name="${method}" type="object" string="Won"/>`),
        });
        const controller = findComponent(
            view,
            (component) => typeof component.crmActionFacts === "function"
        );
        const { token } = controller.model.crmFormLoad;
        const store = await crm.getStore();
        await waitUntil(() => crm.state.leadIds.has(id));
        const { data, savedAt } = await store.getLead(id);
        setDegraded(true);
        await setOffline(true);
        await waitFor(`${button}:visible:enabled[data-available-offline]`);

        let fail = true;
        patchWithCleanup(IDBObjectStore.prototype, {
            put(row) {
                if (fail && this.name === "records" && row.key?.at(-2) === "lead") {
                    fail = false;
                    throw new DOMException("Snapshot write failed", error);
                }
                return super.put(...arguments);
            },
        });
        const evicts = error === "QuotaExceededError";
        const target = evicts ? otherId : id;
        const records = evicts
            ? [{ ...data.records[0], id: otherId, name: "Summit" }]
            : data.records;
        const requests = watchRequests(
            (url) => url.includes("/call_button/crm.lead/") || url.endsWith("/crm.lead/web_read")
        );
        if (peer) {
            const channel = new browser.BroadcastChannel("odoo-crm-offline-read-invalidation");
            const peerStore = await openCrmOfflineStore({
                owner: crm.owner,
                getCompanyIds: () => crm.companySelection,
                onLeadEviction: () => channel.postMessage(`evicted:${crm.owner.epoch}`),
            });
            expect(
                await peerStore.saveLead(target, { ...data, records }, { savedAt: savedAt + 1 })
            ).toBe(true);
        } else {
            expect(
                await crm.capture("saveLead", [target, { ...data, records }], token, savedAt + 1)
            ).toBe(evicts);
        }
        expect(Boolean(await store.getLead(id))).toBe(!evicts);
        if (evicts) {
            expect((await store.getLead(otherId))?.data.records).toEqual(records);
            if (!peer) {
                expect(crm.state.leadIds.has(otherId)).toBe(true);
            }
        }

        await waitFor(`${button}:disabled[data-crm-offline-refusal="not_available"]`);
        expect(crm.state.leadIds.has(id)).toBe(false);
        expect(await controller.beforeExecuteActionButton({ type: "object", name: method })).toBe(
            false
        );
        expect(button).not.toHaveAttribute("data-available-offline");
        if (!evicts) {
            expect((await crm.readSaved("getLead", [id], token))?.data).toEqual(data);
            await waitFor(`${button}:visible:enabled[data-available-offline]`);
        }
        expect(queued).toEqual([]);
        expect(requests).toEqual([]);
    });
}

test("An unsaved opportunity cannot queue Won after losing the connection", async () => {
    const { crm, setDegraded } = await setupCoordinator({ scopeChecked: true });
    const method = "action_set_won_rainbowman";
    const button = `button[name="${method}"]`;
    const queued = recordQueuedRequests(crm);
    const writes = watchRequests(
        (url) => WRITE_ROUTE.test(url) || url.includes("/call_button/crm.lead/")
    );
    const setOffline = mockOffline();
    const view = await mountView({
        type: "form",
        resModel: "crm.lead",
        arch: leadForm(`<button name="${method}" type="object" string="Won"/>`),
    });
    expect(button).toBeEnabled();
    setDegraded(true);
    await setOffline(true);
    expect(`${button}:disabled`).toHaveCount(1);
    expect(button).not.toHaveAttribute("data-available-offline");
    const controller = findComponent(
        view,
        (component) => typeof component.crmActionFacts === "function"
    );
    expect(await controller.beforeExecuteActionButton({ type: "object", name: method })).toBe(
        false
    );
    expect(queued).toEqual([]);
    expect(writes).toEqual([]);
});

test("A mounted CRM form saves an editable field without editing or creating a partner", async () => {
    const { crm, setDegraded } = await setupCoordinator({ scopeChecked: true });
    const orm = getService("orm");
    const [id] = await orm.create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    const partnerIds = MockServer.env["res.partner"].search([]);
    const queued = recordQueuedRequests(crm);
    const context = { active_test: false };
    const view = await mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
        context,
        config: { cache: false },
        arch: '<form js_class="crm_form"><field name="name"/><field name="partner_id"/></form>',
    });
    const controller = findComponent(
        view,
        (component) => typeof component.crmOperationFacts === "function"
    );
    const { root } = controller.model;
    expect(controller.model.crmRecordFacts()).toMatchObject({ canWrite: true, recordKnown: true });
    const name = '.o_field_widget[name="name"] input';
    const partner = '.o_field_widget[name="partner_id"] input';
    let create;
    if (!getService("ui").isSmall) {
        await contains(partner).edit("A new offline contact", { confirm: false });
        await runAllTimers();
        create = await waitFor('.o_m2o_dropdown_option_create_edit [role="option"]');
    }
    const partnerInput = queryFirst(partner);
    const requests = watchRequests();

    setDegraded(true);
    expect(activate(partnerInput, "keydown", { key: "a" })).toBe(false);
    expect(String(crm.state.reason)).toBe(
        "This updates other information. Change it when connected."
    );
    if (create) {
        expect(activate(create)).toBe(false);
        expect(String(crm.state.reason)).toBe(
            "This updates other information. Change it when connected."
        );
    }
    await expect(
        root.update({ partner_id: { id: false, display_name: "A new offline contact" } })
    ).rejects.toThrow("This updates other information. Change it when connected.");
    await animationFrame();
    expect(partner).toHaveCount(0);
    expect(
        ".o_dialog, .o_m2o_dropdown_option_create, .o_m2o_dropdown_option_create_edit"
    ).toHaveCount(0);
    expect(root.data.partner_id).toBe(false);
    expect(queued).toEqual([]);
    expect(requests).toEqual([]);

    await contains(name).edit("Harbor West");
    expect(root.data.name).toBe("Harbor West");
    await contains(".o_form_button_save").click();
    await waitUntil(() => queued.length === 1 && !root.dirty);
    expect(queued).toHaveLength(1);
    const [{ url, params }] = queued;
    expect(url).toBe("/crm/offline/call_kw/crm.lead/web_save");
    expect(params).toMatchObject({ model: "crm.lead", method: "web_save" });
    expect(params.args).toEqual([[id], { name: "Harbor West" }]);
    expect(params.kwargs.context).toEqual({ ...user.context, ...context });
    expect(root.data.partner_id).toBe(false);
    expect(requests.filter((route) => WRITE_ROUTE.test(route))).toEqual([]);
    expect((await orm.read("crm.lead", [id], ["name", "partner_id"]))[0]).toMatchObject({
        name: "Harbor",
        partner_id: false,
    });
    expect(MockServer.env["res.partner"].search([])).toEqual(partnerIds);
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
            type: "form",
            resModel: "crm.lead",
            resId: id,
            actionMenus: {},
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
        expect(
            await orm.read("crm.lead", [id], ["active"], { context: { active_test: false } })
        ).toEqual([{ id, active }]);
    });
}

for (const [title, lostId, otherLabel, otherHotkey] of [
    [
        "The CRM form marks Lost from native header metadata, not the label or hotkey alone",
        42,
        "Close as lost",
        "l",
    ],
    ["Form buttons mark the exact Lost action only with a ready guard", 43, "Other action", "o"],
]) {
    test(title, async () => {
        const { crm, setDegraded, setReport } = await setupCoordinator();
        const otherId = lostId === 42 ? 43 : 42;
        setReport({ ...readiness, lost_action_id: lostId });
        const [id] = await getService("orm").create("crm.lead", [
            { name: "Harbor", ...opportunity },
        ]);
        crm.state.leadIds = new Set([id]);
        const view = await mountView({
            type: "form",
            resModel: "crm.lead",
            resId: id,
            arch: leadForm(`
                <button name="${lostId}" type="action" string="Close as lost" class="btn-secondary" data-hotkey="l"
                        invisible="won_status != 'pending' or not active"/>
                <button name="${otherId}" type="action" string="${otherLabel}" class="btn-secondary" data-hotkey="${otherHotkey}"/>
                <button name="action_set_won_rainbowman" type="object" string="Won" data-hotkey="w"/>`).replace(
                "<form>",
                '<form js_class="crm_form">'
            ),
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
        expect(
            `${otherButton}.btn-secondary[data-hotkey="${otherHotkey}"]:not([data-crm-offline-action])`
        ).toHaveCount(1);
        expect(`${wonButton}[data-crm-offline-action="won"]`).toHaveCount(1);
        const controller = findComponent(
            view,
            (component) => typeof component.canExecuteCrmAction === "function"
        );
        expect(await controller.beforeExecuteActionButton({ special: "save" })).toBe(true);
        expect(
            await controller.beforeExecuteActionButton({ type: "action", name: String(otherId) })
        ).toBe(false);
        for (const ready of [false, true]) {
            setReport({ ...readiness, ready, lost_action_id: lostId });
            setDegraded(false);
            await animationFrame();
            setDegraded(true);
            await animationFrame();
            expect(lostMarker).toHaveCount(Number(ready));
            expect(`${otherButton}[data-crm-offline-action]`).toHaveCount(0);
        }
        setReport({ ...readiness, lost_action_id: otherId });
        setDegraded(false);
        await animationFrame();
        if (getService("ui").isSmall && !queryFirst(otherButton)) {
            await click(overflow);
            await waitFor(otherButton);
        }
        setDegraded(true);
        await animationFrame();
        expect(lostMarker).toHaveCount(1);
        expect(`${otherButton}[data-crm-offline-action]`).toHaveCount(0);
        crm.state.keyAvailable = false;
        await animationFrame();
        expect(`${lostButton}[data-crm-offline-action]`).toHaveCount(0);
        crm.state.keyAvailable = true;
        setReport({ ...readiness, lost_action_id: otherId }, [...crm.companySelection, 999]);
        await animationFrame();
        expect(`${lostButton}:not([data-crm-offline-action])`).toHaveCount(1);
        expect(`${otherButton}:not([data-crm-offline-action])`).toHaveCount(1);
        expect(`${wonButton}:not([data-crm-offline-action])`).toHaveCount(1);
    });
}

test.tags("mobile");
test("Closed CRM header More gives access to Lost, not unsupported actions, offline", async () => {
    const setOffline = mockOffline();
    const { crm, setDegraded } = await setupCoordinator();
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
        arch: leadForm(`
            <button name="action_set_won_rainbowman" type="object" string="Won"/>
            <button name="42" type="action" string="Lost" data-hotkey="l"
                    invisible="won_status != 'pending' or not active"/>
            <button name="43" type="action" string="Other action"/>`).replace(
            "<form>",
            '<form js_class="crm_form">'
        ),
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
    expect(
        `${dialog} select:enabled, ${dialog} textarea:enabled, ${dialog} button[type=submit]:enabled`
    ).toHaveCount(3);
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
        type: "form",
        resModel: "crm.lead",
        resId: id,
        arch: leadForm(`
            <button name="42" type="action" string="Lost" data-hotkey="l"
                    invisible="won_status != 'pending' or not active"/>
            <button name="action_set_won_rainbowman" type="object" string="Won"/>
            <button name="convert" type="object" string="Convert"/>`).replace(
            "<form>",
            '<form js_class="crm_form">'
        ),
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

test.tags("desktop");
test("Desktop cold-offline Why discloses a named region after closing Review", async () => {
    const { crm } = await setupCoordinator();
    crm.owner = { db: "crm-capability", uid: 1, epoch: "capability-test", state: "active" };
    crm.state.bootOffline = true;
    crm.state.persistence = false;
    crm.syncGate();
    const surface = document.createElement("div");
    surface.className = "o_action";
    surface.innerHTML = '<button type="button">Online only</button>';
    getFixture().append(surface);
    await mountWithCleanup(CrmOfflineStatus, { target: surface });
    const review = ".o_crm_offline_status button[aria-haspopup=menu]";
    await contains(review).click();
    const menu = ".o_crm_offline_review_menu";
    await contains(`${menu} button:text('Close')`).click();
    await waitForNone(menu);
    expect(review).toBeFocused();

    const name = "Why are some actions unavailable?";
    const why = await waitFor(`button:text('${name}')`);
    expect(why).toHaveAttribute("aria-expanded", "false");
    await contains(why).click();
    expect(why).toHaveAttribute("aria-expanded", "true");
    const id = why.getAttribute("aria-controls");
    const region = document.getElementById(id);
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("aria-label", name);
    expect(region).not.toHaveAttribute("tabindex");
    expect(region.querySelector("li bdi")).toHaveText("Needs a connection.");
    await press("Enter");
    await animationFrame();
    expect(why).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById(id)).toBe(null);
    await press("Enter");
    await animationFrame();
    expect(why).toHaveAttribute("aria-expanded", "true");
    expect(why).toHaveAttribute("aria-controls", id);
    expect(why).toBeFocused();
});

test("Desktop Lost uses reason choices loaded by the wizard for the current company set", async () => {
    const { crm, setDegraded } = await setupCoordinator();
    crm.state.lists = {};
    const captured = [];
    const captureComplete = Promise.withResolvers();
    patchWithCleanup(crm, {
        isPhoneOrApp: () => false,
        async saveLostReasons() {
            await super.saveLostReasons(...arguments);
            if (this.state.lists.lostReasons) {
                captureComplete.resolve();
            }
        },
        getStore: () => ({
            getAccessVersion: async () => ({ version: null }),
            async savePrimedList(name, values, { isCurrent }) {
                if (isCurrent()) {
                    captured.push({ name, values });
                    return true;
                }
                return false;
            },
        }),
    });
    await mountView({
        type: "form",
        resModel: "crm.lead.lost",
        arch: '<form js_class="crm_lead_lost_form"><field name="lost_reason_id" widget="badges_many2one"/></form>',
    });
    await captureComplete.promise;
    const reasons = [{ id: 3, name: "Budget" }];
    expect(captured).toEqual([{ name: "lostReasons", values: reasons }]);

    onRpc("crm.lost.reason", "name_search", () => [[4, "Other company"]]);
    const { companySelection } = crm;
    await getService("orm").call("crm.lost.reason", "name_search", ["", []], {
        context: { allowed_company_ids: [...companySelection, 999] },
    });
    setDegraded(true);
    expect(crm.getPrimedList("lostReasons")).toEqual(reasons);
    const facts = { recordKnown: true, canWrite: true, record: opportunity };
    expect(crm.getCapability(A.LOST, { ...facts, lostReasonId: 3 }).status).toBe(S.PROTECTED_WRITE);
    expect(crm.getCapability(A.LOST, { ...facts, lostReasonId: 4 }).reason).toBe("not_saved");
});

test("The compact CRM header opens offline without enabling unsupported actions", async () => {
    const { crm, setDegraded } = await setupCoordinator();
    getService(UIPlugin).isSmall.set(true);
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
        arch: leadForm(`
            <button name="action_set_won_rainbowman" type="object" string="Won"/>
            <button name="42" type="action" string="Lost" data-hotkey="l"
                    invisible="won_status != 'pending' or not active"/>
            <button name="43" type="action" string="Other action"/>`).replace(
            "<form>",
            '<form js_class="crm_form">'
        ),
    });
    const more = '.o_statusbar_buttons button[title="More"]';
    expect(`${more}:not([data-available-offline])`).toHaveCount(1);
    setDegraded(true);
    await waitFor(`${more}[data-available-offline][data-crm-offline-action="recovery"]`);
    await click(more);
    await waitFor('button[name="42"][data-available-offline][data-crm-offline-action="lost"]');
    expect('button[name="43"]:not([data-available-offline])').toHaveCount(1);
    expect(activate(queryFirst('button[name="43"]'))).toBe(false);
});

test("The statusbar marks saved destinations, not the current stage", async () => {
    const { crm, setDegraded, setReport } = await setupCoordinator({ scopeChecked: true });
    const [id] = await getService("orm").create("crm.lead", [
        { name: "Harbor", stage_id: 1, ...opportunity },
    ]);
    crm.state.leadIds = new Set([id]);
    await mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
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
        expect(
            'button[role="radio"][aria-checked="true"]:not([data-crm-offline-action])'
        ).toHaveCount(1);
        expect(`button[data-value="2"]${stageMarker}`).toHaveCount(1);
    }
    setReport({ ...readiness, onchange_fields: ["stage_id"] });
    setDegraded(false);
    await animationFrame();
    setDegraded(true);
    await animationFrame();
    expect(stageMarker).toHaveCount(0);

    setReport({ ...readiness, unsafe_paths: ["crm.lead.web_save:field:stage_id"] });
    const unavailableStage = small ? stageToggle : 'button[data-value="2"]';
    await waitFor(`${unavailableStage}:disabled[data-crm-offline-refusal="unsafe"]`);
    expect(
        crm
            .getUnavailableReasons()
            .some(({ kind, reasons }) => kind === A.STATUSBAR_STAGE && reasons.includes("unsafe"))
    ).toBe(true);
    expect(stageMarker).toHaveCount(0);
});

for (const [label, cached, connectionLost] of [
    ["keeps the saved stage list when its refresh loses the connection", true, true],
    ["keeps the selected stage on a cache miss when the connection drops", false, true],
    ["reports an unexpected refresh error even with a saved stage list", true, false],
]) {
    test(`The CRM statusbar ${label}`, async () => {
        await setupCoordinator({ scopeChecked: true, durableOwner: true });
        const [id] = await getService("orm").create("crm.lead", [
            { name: "Harbor", stage_id: 1, ...opportunity },
        ]);
        const props = {
            type: "form",
            resModel: "crm.lead",
            resId: id,
            arch: leadForm(`<field name="stage_id" widget="statusbar"/>`),
        };
        const cache = new RPCCache(
            `crm-stage-test-${window.crypto.randomUUID()}`,
            1,
            "00".repeat(32)
        );
        rpc.setCache(cache);
        after(async () => {
            rpc.setCache(null);
            await cache.indexedDB.deleteDatabase();
        });
        if (cached) {
            const written = Promise.withResolvers();
            patchWithCleanup(cache.indexedDB, {
                async write(table) {
                    const result = await super.write(...arguments);
                    if (table === "search_read") {
                        written.resolve();
                    }
                    return result;
                },
            });
            await mountView(props);
            await written.promise;
            cache.ramCache.invalidate("search_read");
        }
        const route = "/web/dataset/call_kw/crm.stage/search_read";
        const started = Promise.withResolvers();
        const response = Promise.withResolvers();
        after(() => response.resolve([]));
        patchWithCleanup(rpc, {
            _rpc(url, params, settings) {
                if (url === route && !settings.cache) {
                    started.resolve();
                    return response.promise;
                }
                return super._rpc(url, params, settings);
            },
        });
        const error = connectionLost
            ? new ConnectionLostError(route)
            : new RPCError("Stage refresh failed");
        const mounting = mountView(props);
        await started.promise;
        const stageIds = (view) =>
            findComponent(view, (component) => typeof component.getAllItems === "function")
                .getAllItems()
                .map(({ value }) => value);
        if (cached) {
            const view = await mounting;
            expect(stageIds(view)).toEqual([1, 2]);
        }
        if (!connectionLost) {
            expect.errors(1);
        }
        response.reject(error);
        const view = await mounting;
        if (connectionLost) {
            await animationFrame();
            expect(".o_error_dialog").toHaveCount(0);
        } else {
            await expect.waitForErrors([error.message]);
        }
        expect(stageIds(view)).toEqual(cached ? [1, 2] : [1]);
    });
}

for (const [label, values, attributes, edit] of [
    ["lost", { won_status: "lost" }, `readonly="won_status == 'lost' or not active"`, true],
    ["archived", { active: false }, `readonly="won_status == 'lost' or not active"`, true],
    ["readonly field", {}, 'readonly="1"', true],
    ["non-clickable field", {}, null, true],
    ["readonly form", {}, "", false],
]) {
    test(`The native statusbar does not report an offline refusal for a ${label} fixture`, async () => {
        const { crm, setDegraded, setReport } = await setupCoordinator({ scopeChecked: true });
        const [id] = await getService("orm").create("crm.lead", [
            { name: "Harbor", stage_id: 1, ...opportunity, ...values },
        ]);
        crm.state.leadIds = new Set([id]);
        const field = `<field name="stage_id" widget="statusbar" options="{'clickable': ${
            attributes === null ? "False" : "True"
        }}" ${attributes ?? ""}/>`;
        await mountView({
            type: "form",
            resModel: "crm.lead",
            resId: id,
            arch: leadForm(field).replace(
                '<form js_class="crm_form">',
                `<form js_class="crm_form" edit="${edit ? "1" : "0"}">`
            ),
        });
        const statusbar = ".o_statusbar_status";
        const stage = getService("ui").isSmall
            ? "button.dropdown-toggle:visible"
            : 'button[data-value="2"]';
        await waitFor(`${statusbar} ${stage}:disabled`);
        setReport({ ...readiness, unsafe_paths: ["crm.lead.web_save:field:stage_id"] });
        setDegraded(true);
        await animationFrame();
        expect(`${statusbar} ${stage}:disabled`).toHaveCount(1);
        expect(
            `${statusbar} [data-crm-offline-refusal], ${statusbar} [data-crm-offline-action]`
        ).toHaveCount(0);
        expect(
            crm
                .getUnavailableReasons()
                .some(
                    ({ kind, reasons }) => kind === A.STATUSBAR_STAGE && reasons.includes("unsafe")
                )
        ).toBe(false);
    });
}

for (const small of [false, true]) {
    test(
        small
            ? "The compact header keeps More unavailable outside CRM"
            : "Shared templates keep the web button rule outside CRM",
        async () => {
            const setOffline = mockOffline();
            const { setAction } = await setupCoordinator();
            setAction({ res_model: "res.partner" });
            getService(UIPlugin).isSmall.set(small);
            const [id] = await getService("orm").create("res.partner", [{ name: "Customer" }]);
            await mountView({
                type: "form",
                resModel: "res.partner",
                resId: id,
                arch: `<form><header><button name="42" type="action" string="Other action" data-hotkey="l"/>
                <button name="43" type="action" string="Another action"/>
                </header><sheet><field name="name"/></sheet></form>`,
            });
            const button = 'button[name="42"][data-hotkey="l"]';
            const controls = small
                ? [button, '.o_statusbar_buttons button[title="More"]']
                : [button];
            for (const selector of controls) {
                expect(`${selector}:enabled`).toHaveCount(1);
                expect(
                    `${selector}[data-crm-offline-action], ${selector}[data-available-offline]`
                ).toHaveCount(0);
            }
            await setOffline(true);
            for (const selector of controls) {
                expect(`${selector}.o_disabled_offline`).toHaveCount(1);
                expect(`${selector}[data-crm-offline-action]`).toHaveCount(0);
            }
        }
    );
}

const kanban = `<kanban quick_create="1">
    <templates><t t-name="card"><field name="name"/></t></templates>
</kanban>`;

for (const [label, attributes, configured] of [
    ["configured action", 'type="object" action="card_probe"', true],
    ["disabled opening", 'can_open="false"', false],
]) {
    test(`A saved Kanban card refuses ${label} while degraded`, async () => {
        const { crm, setDegraded } = await setupCoordinator({
            store: {
                getAccessVersion: () => ({ version: 1 }),
                getSnapshotMembership: (ids) => ids,
            },
        });
        const [leadId] = await getService("orm").create("crm.lead", [
            { name: "Harbor", ...opportunity },
        ]);
        const buttonRoute = "/web/dataset/call_button/crm.lead/card_probe";
        onRpc(buttonRoute, () => {
            expect.step("Configured action");
            return false;
        });
        const view = await mountView({
            type: "kanban",
            resModel: "crm.lead",
            arch: `<kanban js_class="crm_kanban" ${attributes}>
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            selectRecord: () => expect.step("Opened lead"),
        });
        const controller = findComponent(
            view,
            (component) => component instanceof crmKanbanView.Controller
        );
        const requests = watchRequests((url) => url === buttonRoute);
        const card = queryFirst("article.o_kanban_record");
        setDegraded(true);
        await waitUntil(
            () => crm.isLeadSaved(leadId) && card.getAttribute("aria-disabled") === "true"
        );
        expect(controller.crmCardFacts(A.LEAD, card)).toBe(undefined);
        expect(activate(card)).toBe(false);
        await animationFrame();
        expect(requests).toEqual([]);
        expect("article.o_kanban_record").toHaveText("Harbor");
        expect(".o_crm_offline_helper").toHaveCount(0);
        expect.verifySteps([]);

        setDegraded(false);
        await animationFrame();
        await click(card);
        if (configured) {
            await waitUntil(() => requests.length > 0);
        }
        expect(requests).toEqual(configured ? [buttonRoute] : []);
        expect.verifySteps(configured ? ["Configured action"] : []);
    });
}

test("A cold Kanban card without a saved form opens the local lead helper and returns to the same card", async () => {
    const { crm, setDegraded } = await setupCoordinator({ scopedStore: true });
    const [leadId] = await getService("orm").create("crm.lead", [
        { name: "Never opened", ...opportunity },
    ]);
    const view = await mountView({
        type: "kanban",
        resModel: "crm.lead",
        arch: `<kanban js_class="crm_kanban"><templates><t t-name="card"><field name="name"/></t></templates></kanban>`,
        selectRecord: () => expect.step("Opened a form"),
    });
    const controller = findComponent(
        view,
        (component) => component instanceof crmKanbanView.Controller
    );
    const [record] = controller.model.root.records;
    const card = `article.o_kanban_record[data-id="${record.id}"]`;
    const helper = ".o_crm_offline_helper";
    const back = `${helper} button[data-crm-offline-action='recovery']`;
    const href = location.href;
    const requests = watchRequests((url) => /\/crm\.lead\/(web_read|get_views)$/.test(url));
    crm.state.bootOffline = true;
    setDegraded(true);
    await waitFor(`${card}[data-crm-offline-action='recovery']`);
    expect(card).not.toHaveAttribute("aria-disabled", "true");
    expect(card).not.toHaveClass("o_disabled_offline");
    queryFirst(card).focus();
    await press("Enter");
    await waitFor(back);
    expect(`${helper} [role=status]`).toHaveText("This lead isn't saved on this device.");
    expect(back).toHaveText("Back");
    expect(back).toBeFocused();
    expect(card).toHaveCount(0);
    await click(back);
    await waitFor(card);
    expect(card).toBeFocused();
    expect(helper).toHaveCount(0);
    expect(location.href).toBe(href);

    crm.state.revokedLeadIds = new Set([leadId]);
    await waitForNone(card);
    await controller.openRecord(record);
    expect(helper).toHaveCount(0);
    expect(requests).toEqual([]);
    expect.verifySteps([]);
});

test("Kanban distinguishes saved and never-opened leads during a membership refill", async () => {
    const { crm, setDegraded } = await setupCoordinator({ scopedStore: true });
    const [savedId, missingId] = await getService("orm").create("crm.lead", [
        { name: "Harbor", ...opportunity },
        { name: "Never opened", ...opportunity },
    ]);
    const store = await crm.getStore();
    expect(
        await store.saveLead(savedId, {
            specification: { name: {} },
            records: [{ id: savedId, name: "Harbor" }],
        })
    ).toBe(true);

    const release = Promise.withResolvers();
    after(release.resolve);
    let refill;
    patchWithCleanup(crm, {
        refreshVisibleLeadIds(ids, token) {
            return (refill ??= release.promise.then(() => super.refreshVisibleLeadIds(ids, token)));
        },
    });
    const opened = [];
    const view = await mountView({
        type: "kanban",
        resModel: "crm.lead",
        arch: `<kanban js_class="crm_kanban"><templates><t t-name="card"><field name="name"/></t></templates></kanban>`,
        selectRecord: (id) => opened.push(id),
    });
    const controller = findComponent(
        view,
        (component) => component instanceof crmKanbanView.Controller
    );
    const card = (id) => {
        const record = controller.model.root.records.find(({ resId }) => resId === id);
        return `article.o_kanban_record[data-id="${record.id}"][data-crm-offline-action='recovery']`;
    };
    const helper = ".o_crm_offline_helper";
    const requests = watchRequests((url) => /\/crm\.lead\/(web_read|get_views)$/.test(url));
    crm.state.bootOffline = true;
    setDegraded(true);
    await waitUntil(() => Boolean(refill));
    expect(crm.isLeadSaved(savedId)).toBe(false);

    await click(await waitFor(card(missingId)));
    const back = await waitFor(`${helper} button[data-crm-offline-action='recovery']`);
    expect(`${helper} [role=status]`).toHaveText("This lead isn't saved on this device.");
    expect(requests).toEqual([]);
    expect(opened).toEqual([]);
    await click(back);
    await click(await waitFor(card(savedId)));
    await waitUntil(() => opened.length);
    expect(helper).toHaveCount(0);
    expect(opened).toEqual([savedId]);
    expect(crm.isLeadSaved(savedId)).toBe(false);
    expect(requests).toEqual([]);

    release.resolve();
    await refill;
    expect(crm.isLeadSaved(savedId)).toBe(true);
    expect(crm.isLeadSaved(missingId)).toBe(false);
});

test("A retired Kanban card snapshot read neither opens the lead nor shows the missing-lead helper", async () => {
    const { crm, setDegraded } = await setupCoordinator({ scopedStore: true });
    const [savedId, leadId] = await getService("orm").create("crm.lead", [
        { name: "Harbor", ...opportunity },
        { name: "Never opened", ...opportunity },
    ]);
    const store = await crm.getStore();
    expect(
        await store.saveLead(savedId, {
            specification: { name: {} },
            records: [{ id: savedId, name: "Harbor" }],
        })
    ).toBe(true);

    const release = Promise.withResolvers();
    after(release.resolve);
    patchWithCleanup(crm, {
        async refreshVisibleLeadIds(ids, token) {
            await release.promise;
            return super.refreshVisibleLeadIds(ids, token);
        },
    });
    const view = await mountView({
        type: "kanban",
        resModel: "crm.lead",
        arch: `<kanban js_class="crm_kanban"><templates><t t-name="card"><field name="name"/></t></templates></kanban>`,
        selectRecord: () => expect.step("Opened a form"),
    });
    const controller = findComponent(
        view,
        (component) => component instanceof crmKanbanView.Controller
    );
    const token = controller.model.crmLoad;
    const record = controller.model.root.records.find(({ resId }) => resId === leadId);
    const card = `article.o_kanban_record[data-id="${record.id}"]`;
    const { href } = location;
    const requests = watchRequests((url) => /\/crm\.lead\/(web_read|get_views)$/.test(url));
    const started = Promise.withResolvers();
    patchWithCleanup(store, {
        async getSnapshotMembership(ids, options) {
            if (ids.length !== 1 || ids[0] !== leadId) {
                return super.getSnapshotMembership(ids, options);
            }
            started.resolve(options.accessVersion);
            await release.promise;
            const result = await super.getSnapshotMembership(ids, options);
            expect(result).toBe(undefined);
            return result;
        },
    });

    crm.state.bootOffline = true;
    setDegraded(true);
    await waitFor(`${card}[data-crm-offline-action='recovery']`);
    expect(crm.isLeadMembershipUnresolved(leadId, token)).toBe(true);
    const opening = controller.openRecord(record);
    const accessVersion = await started.promise;
    expect(await store.clearReadData({ accessVersion })).toBe(true);
    expect((await store.getAccessVersion()).version).not.toBe(accessVersion);
    expect(crm.isLoadCurrent(token)).toBe(true);
    expect(controller.crmIsCurrentLead(record)).toBe(true);
    release.resolve();
    await opening;
    await animationFrame();

    expect(controller.crmMissingLeadSelection()).toBe(null);
    expect(".o_crm_offline_helper").toHaveCount(0);
    expect(card).toHaveText("Never opened");
    expect(location.href).toBe(href);
    expect(requests).toEqual([]);
    expect.verifySteps([]);
});

test("Kanban card gate lookups reuse the index and drop replaced page and overlay records", async () => {
    const { crm, setDegraded } = await setupCoordinator({
        store: { getAccessVersion: () => ({ version: 1 }), getSnapshotMembership: (ids) => ids },
    });
    const [leadId] = await getService("orm").create("crm.lead", [
        { name: "Harbor", stage_id: 1, ...opportunity },
    ]);
    const view = await mountView({
        type: "kanban",
        resModel: "crm.lead",
        groupBy: ["stage_id"],
        arch: `<kanban js_class="crm_kanban"><templates><t t-name="card"><field name="name"/></t></templates></kanban>`,
    });
    const controller = findComponent(
        view,
        (component) => component instanceof crmKanbanView.Controller
    );
    const { root } = controller.model;
    const [record] = root.records;
    const { list } = record.group;
    const card = queryFirst(`article.o_kanban_record[data-id="${record.id}"]`);
    setDegraded(true);
    await waitUntil(() => crm.isLeadSaved(leadId));

    let reads = 0;
    patchWithCleanup(root, {
        get records() {
            reads++;
            return super.records;
        },
    });
    list.records = [...list.records];
    const lookups = Array.from(
        { length: 401 },
        () => controller.crmCardFacts(A.LEAD, card)?.leadId
    );
    expect(lookups.every((id) => id === leadId)).toBe(true);
    expect(reads).toBe(1);
    list.records.splice(0, 1);
    expect(controller.crmCardFacts(A.LEAD, card)).toBe(undefined);
    list.records = [record];
    expect(controller.crmCardFacts(A.LEAD, card)).toEqual({ leadId });

    const pending = document.createElement("article");
    pending.className = "o_kanban_record";
    pending.dataset.id = "pending-preview";
    pending.innerHTML = '<button data-crm-offline-action="pending_lead"></button>';
    for (const moveKey of [undefined, "local-move"]) {
        root.crmPendingCards = [
            {
                id: pending.dataset.id,
                crmPlaceholder: "local-key",
                crmPendingMove: moveKey && { key: moveKey },
            },
        ];
        expect(controller.crmCardFacts(A.PENDING_LEAD, pending)).toEqual({
            pendingCreate: true,
            placeholder: "local-key",
            ...(moveKey && { pendingMoveKey: moveKey }),
        });
    }
    root.crmPendingCards = [];
    expect(controller.crmCardFacts(A.PENDING_LEAD, pending)).toBe(undefined);
    controller.model.root = null;
    expect(controller.crmCardFacts(A.LEAD, card)).toBe(undefined);
    controller.model.root = root;
    expect(controller.crmCardFacts(A.LEAD, card)).toEqual({ leadId });
    crm.state.ownerActive = false;
    expect(controller.crmCardFacts(A.LEAD, card)).toBe(undefined);
});

test("Degraded card editing checks admission before auto-save mutates the record", async () => {
    const setOffline = mockOffline();
    const { crm, setReport } = await setupCoordinator();
    patchWithCleanup(crm, {
        owner: crm.owner ?? {
            db: session.db,
            uid: user.userId,
            epoch: "card-edit",
            state: "active",
        },
    });
    await getService("orm").create("crm.lead", [{ name: "Harbor", stage_id: 1, ...opportunity }]);
    const view = await mountView({
        type: "kanban",
        resModel: "crm.lead",
        groupBy: ["stage_id"],
        arch: `<kanban js_class="crm_kanban">
            <templates><t t-name="card"><field name="name" on_change="1"/><field name="user_id"/></t></templates>
        </kanban>`,
        config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
    });
    const { model } = findComponent(
        view,
        (component) => component instanceof crmKanbanView.Controller
    );
    const [card] = model.root.records;
    const mail = getService("mail.store");
    mail.ensureInitialized();
    await mail.isReadyPromise;
    const withoutOnchange = [];
    patchWithCleanup(card, {
        _update(changes, options) {
            withoutOnchange.push(options.withoutOnchange);
            return super._update(changes, options);
        },
        _save: () => expect.step("save"),
        _getOnchangeValues: () => expect.step("onchange"),
    });
    expect(card instanceof CrmKanbanModel.Record).toBe(true);
    expect(card.canSaveOnUpdate && !card.isInEdition).toBe(true);
    await setOffline(true);
    expect(crm.isDegraded()).toBe(true);
    setReport({ ...readiness, onchange_fields: ["name"] });
    await expect(card.update({ name: "Refused" })).rejects.toThrow(
        "This change has to be made while connected."
    );
    expect(card.dirty).toBe(false);
    expect(card.data.name).toBe("Harbor");
    expect.verifySteps([]);

    setReport(readiness);
    await card.switchMode("edit");
    await card.update({ name: "Allowed" });
    expect(card.data.name).toBe("Allowed");
    expect.verifySteps([]);
    await card.discard();
    await card.switchMode("readonly");

    const choice = Promise.withResolvers();
    const reading = Promise.withResolvers();
    after(choice.resolve);
    patchWithCleanup(model.offlinePlugin, {
        readMany2XRecords: (resModel, ids) => {
            expect([resModel, ids]).toEqual(["res.users", [42]]);
            reading.resolve();
            return choice.promise;
        },
    });
    const update = card.update({ user_id: { id: 42, display_name: "Salesperson" } });
    await Promise.race([reading.promise, update]);
    expect(card.dirty).toBe(false);
    crm.retireLoads();
    choice.resolve([{ id: 42 }]);
    await expect(update).rejects.toThrow("Not available offline.");
    expect(card.dirty).toBe(false);
    expect.verifySteps([]);
    expect(withoutOnchange).toEqual([true, false, true]);
});

for (const [title, warmView, savedColumn, lateVisit, removeSavedColumn] of [
    ["Column Quick Add refuses a cold view offline", false, true],
    ["Column Quick Add refuses a warmed view when the column is not saved offline", true, false],
    ["Column Quick Add uses the same warmed button to queue a create offline", true, true],
    [
        "Column Quick Add enables the same warmed button after the cached visit loads offline",
        true,
        true,
        true,
    ],
    ["Quick add gets a marker only for a saved view and open column", true, true, true, true],
]) {
    test(title, async () => {
        defineActions([
            {
                ...crmAction,
                path: "crm",
                name: "Pipeline",
                cache: true,
                views: [
                    [false, "kanban"],
                    [false, "form"],
                ],
            },
        ]);
        const setOffline = mockOffline();
        let savedPipeline;
        let rendered;
        const { crm } = await setupCoordinator({
            standalone: false,
            durableOwner: true,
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
                listPipelineChoices: () => (savedPipeline ? [savedPipeline] : []),
                getSnapshotMembership: (ids) =>
                    ids.filter((id) => savedPipeline?.leadIds.includes(id)),
                getEvictionNotice: () => null,
                getPrimedList: () => [],
                savePrimedList: () => true,
            },
        });
        useNativeReadCache(crm.offline);
        crm.checkedCompanies = true;
        crm.primed = true;
        const quickCreateVisit = Promise.withResolvers();
        patchWithCleanup(crm.offline, {
            async setAvailableOffline(actionId, viewType, params) {
                await super.setAvailableOffline(actionId, viewType, params);
                if (actionId === pipeline.actionId && viewType === "kanban_quick_create") {
                    quickCreateVisit.resolve();
                }
            },
        });
        const cachedVisit = Promise.withResolvers();
        if (lateVisit) {
            after(cachedVisit.resolve);
            patchWithCleanup(crm.offline, {
                async _populateVisited() {
                    await cachedVisit.promise;
                    return super._populateVisited();
                },
            });
        }
        const orm = getService("orm");
        const existingIds = await orm.create("crm.lead", [
            { name: "Harbor", stage_id: 1, ...opportunity },
        ]);
        const view = await mountWebClient();
        await getService("action").doAction(pipeline.actionId);
        const controller = findComponent(
            view,
            (component) => component instanceof crmKanbanView.Controller
        );
        await waitUntil(() => rendered, { message: "The rendered pipeline was not captured" });
        if (!savedColumn) {
            existingIds.push(
                ...(await orm.create("crm.lead", [
                    { name: "Orchard", stage_id: 2, ...opportunity },
                ]))
            );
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
            await quickCreateVisit.promise;
            await contains(`${quickForm} .o_kanban_cancel`).click();
            await waitForNone(quickForm);
        }
        if (lateVisit) {
            crm.offline.retireSavedReadState();
        }
        const target = await waitFor(add);
        expect(add).toHaveCount(1);
        const actionMarker = `${add}[data-crm-offline-action]`;
        const marker = `${add}[data-available-offline][data-crm-offline-action="quick_create"]`;
        const available = warmView && savedColumn;
        expect(marker).toHaveCount(0);
        const queued = recordQueuedRequests(crm);
        const writes = watchRequests(
            (url) => WRITE_ROUTE.test(url) || /\/(web_)?onchange$/.test(url)
        );
        await setOffline(true);
        expect(queryFirst(add)).toBe(target);
        expect(controller.env.searchModel.getSavedPipeline()?.extent.columns).toEqual(
            savedPipeline?.extent.columns
        );
        if (lateVisit) {
            expect(target).toHaveClass("o_disabled_offline");
            expect(marker).toHaveCount(0);
            expect(actionMarker).toHaveCount(0);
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
                scope: crm.savedPipelineScope(),
                pipeline: { ...savedPipeline, extent: { ...savedPipeline.extent, columns: [] } },
            };
            await waitFor(`${add}.o_disabled_offline`);
            expect(queryFirst(add)).toBe(target);
            expect(marker).toHaveCount(0);
            expect(actionMarker).toHaveCount(0);
            expect(activate(target)).toBe(false);
            expect(String(crm.state.reason)).toBe("Not saved on this device.");
            expect(quickForm).toHaveCount(0);
            expect(queued).toEqual([]);
        } else if (available) {
            expect(target).not.toHaveAttribute("aria-disabled", "true");
            await contains(target).click();
            await contains(`${quickForm} .o_field_widget[name=name] input`).edit(
                "New Harbor lead",
                { confirm: false }
            );
            await contains(`${quickForm} .o_kanban_add`).click();
            await waitForNone(quickForm);
            expect(queued).toHaveLength(1);
            expect(queued[0]).toMatchObject({
                url: "/crm/offline/call_kw/crm.lead/web_save",
                params: {
                    model: "crm.lead",
                    method: "web_save",
                    args: [[], { name: "New Harbor lead" }],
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

test("Kanban salesperson uses scoped choices loaded online on desktop", async () => {
    let id;
    const { crm, setDegraded } = await setupCoordinator({
        store: {
            getAccessVersion: async () => ({ version: 1 }),
            getSnapshotMembership: async (ids) => ids.filter((leadId) => leadId === id),
        },
    });
    patchWithCleanup(crm, { isPhoneOrApp: () => false });
    const people = [{ id: 3, display_name: "Sales rep" }];
    let saved;
    patchWithCleanup(crm.offline, {
        cacheMany2XSearch(model, records, { storageKey, isCurrent }) {
            expect(model).toBe("res.users");
            expect(storageKey).toBe("crm.lead.user_id");
            expect(isCurrent()).toBe(true);
            saved = records;
        },
        searchMany2XRecords: async (model) => (model === "crm.lead.user_id" ? saved : []),
    });
    const orm = getService("orm");
    [id] = await orm.create("crm.lead", [{ name: "Harbor", ...opportunity }]);
    const view = await mountView({
        type: "kanban",
        resModel: "crm.lead",
        arch: '<kanban js_class="crm_kanban"><templates><t t-name="card"><field name="user_id"/></t></templates></kanban>',
    });
    const controller = findComponent(
        view,
        (component) => component instanceof crmKanbanView.Controller
    );
    const { companySelection } = crm;
    onRpc("res.users", "web_name_search", ({ kwargs }) =>
        kwargs.context.allowed_company_ids.length === companySelection.length
            ? people
            : [{ id: 4, display_name: "Other company" }]
    );
    await orm.call("res.users", "web_name_search", ["", []]);
    await orm.call("res.users", "web_name_search", ["", []], {
        context: { allowed_company_ids: [...companySelection, 999] },
    });
    setDegraded(true);
    await waitUntil(() => controller.crmSavedSalespeople.length && crm.state.leadIds.has(id));
    expect(controller.crmSavedSalespeople).toEqual(people);
    expect(crm.getPrimedList("salespeople")).toBe(undefined);
    const decision = (userId) =>
        crm.getWriteDecision({
            kind: "call_kw",
            params: {
                model: "crm.lead",
                method: "web_save",
                args: [[id], { user_id: userId }],
                kwargs: { context: { allowed_company_ids: companySelection } },
            },
        });
    expect(decision(3).status).toBe(S.PROTECTED_WRITE);
    expect(decision(4)).toEqual({ status: S.UNAVAILABLE, reason: "not_saved" });
});

test("Kanban Assign saves its online choices through the owner-scoped offline plugin", async () => {
    expect((await bindCapabilityOwner())?.state).toBe("active");

    mockService("crm_offline", { isPhoneOrApp: () => false });
    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    expect(crm.ownerActive).toBe(true);
    expect(crm.offline).toBeInstanceOf(OfflinePlugin);
    useNativeReadCache(crm.offline);

    const orm = getService("orm");
    const [userId] = await orm.create("res.users", [{ name: "Harbor Sales Rep" }]);
    await orm.create("crm.lead", [
        { name: "Harbor", ...opportunity },
        { name: "Assigned Harbor", user_id: userId, ...opportunity },
    ]);
    const storageKey = "crm.lead.user_id";
    const choices = [{ id: userId, display_name: "Harbor Sales Rep" }];
    onRpc("res.users", "web_name_search", ({ kwargs }) =>
        kwargs.name === "Harbor" ? choices : []
    );
    expect(await crm.offline.searchMany2XRecords(storageKey, "")).toEqual([]);

    const view = await mountView({
        type: "kanban",
        resModel: "crm.lead",
        arch: `<kanban js_class="crm_kanban"><templates><t t-name="card">
            <field name="user_id" widget="many2one_avatar_user"/>
        </t></templates></kanban>`,
    });
    const controller = findComponent(
        view,
        (component) => component instanceof crmKanbanView.Controller
    );
    const assignee = ".o_kanban_record .o_field_widget[name=user_id]";
    expect(`${assignee} img[data-src^="/web/image/res.users/${userId}/avatar_128"]`).toHaveCount(1);
    expect(`${assignee} bdi`).toHaveCount(0);
    expect(`${assignee} a.o_quick_assign`).toHaveCount(1);
    const reply = await orm.call("res.users", "web_name_search", [], {
        name: "Harbor",
        specification: { display_name: {} },
    });
    expect(reply).toEqual(choices);
    await crm.offline.cacheMany2XSearch("res.users", reply);
    expect(await crm.offline.searchMany2XRecords("res.users", "")).toEqual(choices);
    expect(await crm.offline.searchMany2XRecords(storageKey, "")).toEqual(choices);

    crm.state.crmLost = true;
    await controller.loadSavedSalespeople();
    expect(crm.getPrimedList("salespeople")).toBe(undefined);
    expect(controller.crmSavedSalespeople).toEqual(choices);
});

test("Kanban Assign queues the selected saved salesperson while offline", async () => {
    const setOffline = mockOffline();
    let leadId;
    const { crm } = await setupCoordinator({
        store: {
            getAccessVersion: () => ({ version: 1 }),
            getSnapshotMembership: (ids) => ids.filter((id) => id === leadId),
        },
    });
    const orm = getService("orm");
    const [userId] = await orm.create("res.users", [{ name: "Saved Sales Rep" }]);
    [leadId] = await orm.create("crm.lead", [{ name: "Harbor", user_id: false, ...opportunity }]);
    const person = { id: userId, display_name: "Saved Sales Rep" };
    crm.state.lists.salespeople = [person];
    const queued = recordQueuedRequests(crm);
    const view = await mountView({
        type: "kanban",
        resModel: "crm.lead",
        arch: `<kanban js_class="crm_kanban"><templates><t t-name="card">
            <field name="user_id" widget="many2one_avatar_user"/>
        </t></templates></kanban>`,
    });
    const controller = findComponent(
        view,
        (component) => component instanceof crmKanbanView.Controller
    );
    await setOffline(true);
    await waitUntil(() => crm.state.leadIds.has(leadId));
    await click(".o_kanban_record a.o_quick_assign");
    const picker = 'select[aria-label="Assign"][data-crm-offline-action="kanban_salesperson"]';
    expect(await waitFor(`${picker} option[value="${userId}"]`)).toHaveText(person.display_name);
    await select(String(userId), { target: picker });
    const [card] = controller.model.root.records;
    await waitUntil(() => queued.length && !card.dirty);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
        url: "/crm/offline/call_kw/crm.lead/web_save",
        params: { model: "crm.lead", method: "web_save", args: [[leadId], { user_id: userId }] },
    });
    expect(card.data.user_id).toEqual(person);
    const assignee = ".o_kanban_record .o_field_widget[name=user_id]";
    expect(await waitFor(`${assignee} bdi`)).toHaveText(person.display_name);
    expect(`${assignee} img`).toHaveCount(0);
    expect(picker).toHaveCount(0);
    expect(".o_error_dialog").toHaveCount(0);
    expect.verifyErrors([]);
});

for (const [scenario, initialDegraded, hoverDegraded] of [
    ["healthy", false, false],
    ["without the CRM service", undefined, undefined],
    ["degraded", true, true],
    ["degraded during the hover delay", false, true],
]) {
    test.tags("desktop");
    test(`CRM stage tooltip: ${scenario}`, async () => {
        let degraded = initialDegraded;
        onRpc("crm.stage", "read", ({ args }) => {
            expect.step(args);
            return [{ id: 1, display_name: "New", requirements: "Call the lead" }];
        });
        await mountWithCleanup(CrmKanbanRenderer.components.KanbanHeader, {
            componentEnv: {
                crmOffline: degraded === undefined ? undefined : { isDegraded: () => degraded },
            },
            props: {
                activeActions: {},
                canQuickCreate: false,
                deleteGroup: () => expect.step("delete group"),
                dialogClose: [],
                group: {
                    groupByField: { name: "stage_id", type: "many2one", relation: "crm.stage" },
                    value: 1,
                    displayName: "New",
                    count: 1,
                },
                list: { model: {} },
                quickCreateState: new QuickCreateState("kanban"),
                scrollTop: () => expect.step("scroll"),
                tooltipInfo: { stage_id: { requirements: "Description" } },
            },
        });

        await contains(".o_kanban_header .o_column_title").hover();
        await advanceTime(200);
        expect.verifySteps([]);
        degraded = hoverDegraded;
        await advanceTime(400);

        if (degraded) {
            expect(".o-tooltip").toHaveCount(0);
            expect.verifySteps([]);
        } else {
            expect(await waitFor(".o-tooltip")).toHaveText("Description\nCall the lead");
            expect.verifySteps([[[1], ["display_name", "requirements"]]]);
        }
    });
}

for (const coldBoot of [true, false]) {
    test(`Offline column progress shows the saved total without a permission request on ${
        coldBoot ? "cold boot" : "connection loss"
    }`, async () => {
        const { crm, setDegraded } = await setupCoordinator();
        if (coldBoot) {
            crm.state.bootOffline = true;
        } else {
            setDegraded(true);
        }
        onRpc("res.users", "has_group", ({ args }) => {
            if (args[1] === "crm.group_use_recurring_revenues") {
                expect.step("Network permission check");
            }
        });
        await mountWithCleanup(CrmColumnProgress, {
            componentEnv: { crmOffline: crm },
            props: {
                aggregate: { value: 129 },
                group: { count: 1, _config: { fields: {} } },
                onRotIconClicked: () => {},
                progressBar: { bars: [], isReady: true },
                progressBarState: {
                    progressAttributes: {
                        recurring_revenue_sum_field: "recurring_revenue_monthly",
                    },
                    getAggregateValue: () => ({ value: 20, title: "Recurring Revenue" }),
                },
            },
        });
        expect(".o_column_progress").toHaveCount(1);
        expect(".o_animated_number").toHaveCount(1);
        expect(".o_animated_number").toHaveText("129");
        expect.verifySteps([]);
    });
}

test("Progress and rotting handlers refuse direct calls only in degraded CRM", async () => {
    const { crm, setAction, setDegraded } = await setupCoordinator();
    const progress = Object.create(CrmColumnProgress.prototype);
    Object.defineProperties(progress, {
        env: { value: { crmOffline: crm } },
        props: {
            value: {
                group: { id: "stage" },
                onBarClicked: (bar) => expect.step(bar),
                onRotIconClicked: (group) => expect.step(group.id),
            },
        },
    });
    onRpc("crm.lead", () => expect.step("lead RPC"));
    setDegraded(true);
    for (const [method, args] of [
        ["onBarClick", ["planned"]],
        ["onRottingIconClick", []],
    ]) {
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

test("A lifted offline CRM stage card lets the pointer reach the drop column", () => {
    getFixture().innerHTML = `
        <article class="o_kanban_record o_disabled_offline" data-crm-stage-drag="true">
            <span class="o_disabled_offline">Offline card control</span>
            <button type="button" data-available-offline="">Open pending lead</button>
        </article>`;
    const card = queryFirst("article");
    const contents = [card, ...card.children];
    expect(contents).toHaveStyle({ pointerEvents: "auto" });

    card.classList.add("o_dragged");
    expect(contents).toHaveStyle({ pointerEvents: "none" });

    card.classList.remove("o_dragged");
    expect(contents).toHaveStyle({ pointerEvents: "auto" });

    card.removeAttribute("data-crm-stage-drag");
    card.classList.add("o_dragged");
    expect(contents).toHaveStyle({ pointerEvents: "auto" });
});

for (const [label, groupBy] of [
    ["grouped by salesperson", ["user_id"]],
    ["ungrouped", []],
]) {
    test(`A degraded board ${label} does not start a card drag or clear selection`, async () => {
        mockTouch(false);
        const { crm, setDegraded } = await setupCoordinator();
        crm.owner = { db: "crm-capability", uid: 1, epoch: "stage-selection", state: "active" };
        const orm = getService("orm");
        const [userId] = await orm.create("res.users", [{ name: "Salesperson" }]);
        await orm.create("crm.lead", [
            { name: "Harbor", sequence: 1, user_id: userId, ...opportunity },
            { name: "Depot", sequence: 2, user_id: userId, ...opportunity },
        ]);
        const view = await mountView({
            type: "kanban",
            resModel: "crm.lead",
            groupBy,
            arch: `<kanban js_class="crm_kanban" default_order="sequence">
                <templates><t t-name="card">
                    <field name="sequence" widget="handle"/><field name="name"/>
                </t></templates>
            </kanban>`,
            config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
        });
        const renderer = findComponent(view, (component) => component instanceof CrmKanbanRenderer);
        const { list } = renderer.props;
        const harbor = ".o_kanban_record:contains(Harbor)";
        const depot = ".o_kanban_record:contains(Depot)";
        const selected = list.records.find(({ data }) => data.name === "Harbor");
        await selected.toggleSelection(true);
        await animationFrame();
        expect([queryFirst(harbor), queryFirst(depot)]).toHaveClass("o_draggable");
        const onlineDrag = await drag(depot);
        await onlineDrag.moveTo(harbor);
        await animationFrame();
        expect(depot).toHaveClass("o_dragged");
        expect(list.selection).toEqual([]);
        await onlineDrag.cancel();

        await selected.toggleSelection(true);
        setDegraded(true);
        await animationFrame();
        expect(renderer.canMoveRecords).toBe(false);
        expect([queryFirst(harbor), queryFirst(depot)]).not.toHaveClass("o_draggable");
        const { moveTo, drop } = await drag(depot);
        await moveTo(harbor);
        await animationFrame();
        expect(".o_kanban_record.o_dragged").toHaveCount(0);
        expect(list.selection).toEqual([selected]);
        await drop();
        expect(harbor).toHaveClass("o_record_selected");
        expect(list.selection).toEqual([selected]);
    });
}

test("CRM drag listeners follow connectivity and screen size", async () => {
    const { setDegraded } = await setupCoordinator();
    const { isSmall } = getService(UIPlugin);
    isSmall.set(false);

    const captureTypes = ["click", "pointercancel", "pointerdown", "pointermove", "pointerup"];
    const listeners = new Map();
    const isDragListener = (target, type, options) =>
        (target === window &&
            options?.capture &&
            captureTypes.includes(type) &&
            (type !== "click" || options.passive === false)) ||
        (type === "scroll" && target.classList?.contains("o_kanban_renderer"));
    const trackListeners = () => ({
        addEventListener(type, listener, options) {
            if (isDragListener(this, type, options)) {
                listeners.set(listener, type);
            }
            super.addEventListener(type, listener, options);
        },
        removeEventListener(type, listener, options) {
            listeners.delete(listener);
            super.removeEventListener(type, listener, options);
        },
    });
    patchWithCleanup(window, trackListeners());
    patchWithCleanup(EventTarget.prototype, trackListeners());
    await getService("orm").create("crm.lead", [{ name: "Harbor", stage_id: 1, ...opportunity }]);
    await mountView({
        type: "kanban",
        resModel: "crm.lead",
        groupBy: ["stage_id"],
        config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
    });

    const activeTypes = [...captureTypes, "scroll"];
    expect([...listeners.values()]).toEqual([]);
    for (const [degraded, small, expected] of [
        [true, false, activeTypes],
        [false, false, []],
        [false, true, activeTypes],
        [true, true, activeTypes],
        [false, true, activeTypes],
        [false, false, []],
        [true, false, activeTypes],
    ]) {
        setDegraded(degraded);
        isSmall.set(small);
        await animationFrame();
        expect([...listeners.values()].sort()).toEqual(expected);
    }
    destroyApp();
    expect([...listeners.values()]).toEqual([]);
});

for (const [pointerType, initialTravel] of [
    ["mouse", 4],
    ["touch", 24],
]) {
    test(`A non-stage CRM card drag reports its offline refusal by ${pointerType}`, async () => {
        mockTouch(pointerType === "touch");
        const { crm, setDegraded, setReport } = await setupCoordinator({
            store: {
                getAccessVersion: () => ({ version: 1 }),
                getSnapshotMembership: (ids) => ids,
                listPipelineChoices: () => [],
                savePipeline: () => false,
            },
        });
        const orm = getService("orm");
        const [userId] = await orm.create("res.users", [{ name: "Salesperson" }]);
        const [leadId] = await orm.create("crm.lead", [
            { name: "Harbor", user_id: userId, ...opportunity },
            { name: "Depot", user_id: false, ...opportunity },
        ]);
        const view = await mountView({
            type: "kanban",
            resModel: "crm.lead",
            groupBy: ["user_id"],
            arch: `<kanban js_class="crm_kanban">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
            selectRecord: (id) => expect.step(id),
        });
        const {
            props: { list },
        } = findComponent(view, (component) => component instanceof CrmKanbanRenderer);
        const harbor = findComponent(
            view,
            (component) =>
                component instanceof CrmKanbanRecord && component.props.record.resId === leadId
        );
        setDegraded(true);
        await waitUntil(() => crm.isLeadSaved(leadId));
        await animationFrame();
        const card = harbor.rootRef();
        const grouping = () => list.groups.map(({ records }) => records.map(({ resId }) => resId));
        const originalGrouping = grouping();
        expect(originalGrouping).toHaveLength(2);
        const expectedReason = "The board must be grouped by stage to move cards.";
        const announcement = `.o_crm_offline_status_text[role=status] span:text("${expectedReason}")`;
        const requests = watchRequests();
        patchWithCleanup(crm.offline, {
            submit(...args) {
                expect.step("CRM queue intake");
                return super.submit(...args);
            },
            scheduleORM(...args) {
                expect.step("Web queue intake");
                return super.scheduleORM(...args);
            },
        });
        const sendPointer = (type, x, timeStamp) => {
            const event = new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                isPrimary: true,
                pointerId: 1,
                pointerType,
                clientX: x,
                clientY: 200,
                button: 0,
                buttons: type === "pointerup" ? 0 : 1,
            });
            Object.defineProperty(event, "timeStamp", { value: timeStamp });
            return card.dispatchEvent(event);
        };
        const sendTouch = (type) =>
            card.dispatchEvent(
                new TouchEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    touches:
                        type === "touchend" ? [] : [new Touch({ identifier: 1, target: card })],
                })
            );
        expect(card).not.toHaveClass("o_draggable");
        expect(sendPointer("pointerdown", 150, 0)).toBe(true);
        expect(sendPointer("pointermove", 150 + initialTravel, 30)).toBe(true);
        if (pointerType === "touch") {
            expect(sendTouch("touchmove")).toBe(true);
            expect(sendPointer("pointermove", 190, 400)).toBe(true);
        }
        expect(sendPointer("pointerup", 150 + initialTravel, 450)).toBe(true);
        expect(String(crm.state.reason)).toBe("");

        sendPointer("pointerdown", 150, 500);
        const hold = harbor.LONG_TOUCH_THRESHOLD + 1;
        if (pointerType === "touch") {
            expect(sendTouch("touchstart")).toBe(true);
            await advanceTime(hold);
            await list.model.mutex.getUnlockedDef();
            expect(harbor.props.record.selected).toBe(false);
        }
        expect(sendPointer("pointermove", 175, 500 + hold)).toBe(true);
        if (pointerType === "touch") {
            expect(sendTouch("touchmove")).toBe(false);
        }
        sendPointer("pointerup", 175, 525 + hold);
        if (pointerType === "touch") {
            expect(sendTouch("touchend")).toBe(true);
        }
        expect(
            card.dispatchEvent(
                new MouseEvent("click", {
                    bubbles: true,
                    cancelable: true,
                    detail: 1,
                })
            )
        ).toBe(false);
        await animationFrame();
        expect(".o_kanban_record.o_dragged,.o_kanban_hover,.o_form_view").toHaveCount(0);
        expect(list.selection.length).toBe(0);
        expect(grouping()).toEqual(originalGrouping);
        expect(announcement).toHaveText(expectedReason);
        expect.verifySteps([]);
        if (pointerType === "touch") {
            await click(card);
            expect.verifySteps([leadId]);
        }
        await click('button:text("Why are some actions unavailable?")');
        const row = '.o_crm_offline_status_reasons li:has(strong:text("Move to another stage:"))';
        await waitFor(`${row} bdi`);
        expect(`${row} bdi`).toHaveText(expectedReason);
        if (pointerType === "mouse") {
            setReport(null);
            crm.state.reason = "";
            card.focus();
            await press("Space");
            expect(String(crm.state.reason)).toBe(expectedReason);
            expect(announcement).toHaveText(expectedReason);
            expect(card).not.toHaveClass("o_record_selected");
        }
        expect(requests).toEqual([]);
    });
}

test("After regrouping on a phone, only valid stage drops move cards", async () => {
    const { crm, setDegraded } = await setupCoordinator();
    const fixture = getFixture();
    fixture.innerHTML = `
        <div class="o_kanban_renderer">
            <div id="source" data-id="stage-1" class="o_kanban_group"><div data-id="card"></div></div>
            <div id="target" data-id="stage-2" class="o_kanban_group"></div>
            <div id="other" data-id="stage-3" class="o_kanban_group"></div>
        </div>`;
    let root = queryFirst(".o_kanban_renderer");
    const source = queryFirst("#source");
    const target = queryFirst("#target");
    const other = queryFirst("#other");
    const element = source.firstElementChild;
    let hit;
    patchWithCleanup(document, { elementFromPoint: (x, y) => (x === 10 && y === 20 ? hit : null) });
    const card = { id: "card" };
    const savedStages = new Set([1, 2]);
    const list = {
        resModel: "crm.lead",
        context: {},
        isGrouped: true,
        orderBy: [],
        records: [card],
        groups: [
            { value: 1, records: [card] },
            { value: 2, records: [] },
            { value: 3, records: [] },
        ],
        groupByField: { name: "user_id", type: "many2one" },
        fields: { stage_id: {}, user_id: {} },
        model: {},
        crmSavedStageIds: () => savedStages,
        moveRecords: (...args) => expect.step(args),
        resequence: (...args) => expect.step(args),
    };
    const archInfo = { fieldNodes: {}, recordsDraggable: true, groupsDraggable: true };
    const renderer = Object.create(CrmKanbanRenderer.prototype);
    Object.defineProperties(renderer, {
        env: { value: { crmOffline: crm } },
        props: { value: { list, archInfo } },
        rootRef: { value: () => root },
        uiService: { value: { isSmall: true } },
        toggleProcessing: { value: (id, processing) => expect.step([id, processing]) },
    });
    expect(renderer.canUseSortable).toBe(true);
    expect(renderer.canMoveRecords).toBe(false);
    setDegraded(true);
    expect(renderer.canMoveRecords).toBe(false);
    expect(renderer.canResequenceRecords).toBe(true);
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
    expect(list.groups.map(({ value }) => value)).toEqual([1, 2, 3]);
    expect(source.nextElementSibling).toBe(target);
    expect(requests).toEqual([]);

    const dragParams = { element, group: source };
    crm.state.reason = "";
    element.setAttribute("data-crm-stage-drag", "true");
    renderer.sortStart(dragParams);
    renderer.sortRecordGroupEnter({ group: target });
    expect(target).toHaveClass("o_kanban_hover");
    element.removeAttribute("data-crm-stage-drag");
    root = null;
    renderer.sortStop(dragParams);
    expect(".o_kanban_hover").toHaveCount(0);
    expect(element).not.toHaveClass("shadow");
    expect(element.parentElement).toBe(source);
    expect(String(crm.state.reason)).toBe("");
    expect(requests).toEqual([]);
    expect.verifySteps([]);

    const drop = (recordId, parent, releaseHit) => {
        hit = releaseHit;
        parent?.classList.add("o_kanban_hover");
        return renderer.sortRecordDrop(recordId, { element, parent, x: 10, y: 20 });
    };
    for (const [label, parent, releaseHit] of [
        ["Release in the source column", source, element],
        ["Release outside the board", target, null],
        ["Release in a different column from the placeholder", target, other],
        ["Release without a placeholder column", null, target],
    ]) {
        crm.state.reason = "";
        await drop("card", parent, releaseHit);
        expect(String(crm.state.reason)).toBe("", { message: label });
        expect(".o_kanban_hover").toHaveCount(0, { message: label });
        expect.verifySteps([], { message: label });
    }
    await drop("stale", target, target);
    expect(String(crm.state.reason)).toBe("Not available offline.");
    expect.verifySteps([]);
    expect(source.contains(element)).toBe(true);
    await drop("card", target, target);
    expect.verifySteps([
        ["card", true],
        [["card"], null, "stage-2"],
        ["card", false],
    ]);

    savedStages.clear();
    await drop("card", target, target);
    expect(String(crm.state.reason)).toBe("Not saved on this device.");
    expect.verifySteps([]);

    setDegraded(false);
    renderer.uiService.isSmall = false;
    renderer.sortStart(dragParams);
    await drop("card", source, element);
    renderer.sortStop(dragParams);
    expect.verifySteps([
        ["card", true],
        [["card"], null, "stage-1"],
        ["card", false],
    ]);
});

for (const [label, scrolls, reaims, stage] of [
    ["an adjacent stage", false, false, "working"],
    ["a stage substituted by edge scroll", true, false, null],
    ["a distant stage chosen after edge travel", true, true, "won"],
]) {
    test(`CRM touch drop accepts only a highlighted target: ${label}`, async () => {
        const { crm, setDegraded } = await setupCoordinator();
        setDegraded(true);
        getFixture().innerHTML = `
            <div class="o_kanban_renderer o_kanban_grouped">
                <div data-id="inbox" class="o_kanban_group">
                    <article class="o_draggable" data-id="lead" data-crm-stage-drag="true"></article>
                </div>
                <div data-id="working" class="o_kanban_group"></div>
                <div data-id="won" class="o_kanban_group"></div>
            </div>`;
        const root = queryFirst(".o_kanban_renderer");
        const [source, adjacent, distant] = root.children;
        const element = source.firstElementChild;
        let hit = source;
        patchWithCleanup(document, { elementFromPoint: () => hit });
        const renderer = Object.create(CrmKanbanRenderer.prototype);
        Object.defineProperties(renderer, {
            env: { value: { crmOffline: crm } },
            props: {
                value: {
                    list: {
                        isGrouped: true,
                        records: [{ id: "lead" }],
                        moveRecords: (...args) => expect.step(args),
                    },
                },
            },
            rootRef: { value: () => root },
            canMoveRecords: { value: true },
            toggleProcessing: { value: (id, processing) => expect.step([id, processing]) },
        });
        const drag = { element, group: source, x: 180, y: 548 };
        renderer.trackStageTouch({
            target: element,
            isPrimary: true,
            pointerType: "touch",
            pointerId: 1,
            button: 0,
        });
        renderer.sortStart(drag);
        expect(root).toHaveClass("o_crm_touch_stage_drag");
        hit = adjacent;
        renderer.updateTouchStageTarget(356, 548);
        expect(adjacent).toHaveClass("o_kanban_hover");
        if (scrolls) {
            hit = distant;
            renderer.sortRecordGroupEnter({ group: distant });
            expect(distant).not.toHaveClass("o_kanban_hover");
            renderer.checkTouchStageTarget();
            renderer.updateTouchStageTarget(355, 548);
            expect(".o_kanban_hover").toHaveCount(0);
        }
        if (reaims) {
            renderer.updateTouchStageTarget(260, 548);
            expect(distant).toHaveClass("o_kanban_hover");
        }
        renderer.stageTouch.released = true;
        await renderer.sortRecordDrop("lead", { ...drag, parent: hit, x: reaims ? 260 : 356 });
        expect.verifySteps(
            stage
                ? [
                      ["lead", true],
                      [["lead"], null, stage],
                      ["lead", false],
                  ]
                : []
        );
        renderer.sortStop(drag);
        expect(root).not.toHaveClass("o_crm_touch_stage_drag");
        expect(".o_kanban_hover").toHaveCount(0);
    });
}

test("A degraded drop checks the exact selection and current saved extent before writing", async () => {
    const setOffline = mockOffline();
    const { crm } = await setupCoordinator();
    patchWithCleanup(crm, { owner: crm.owner ?? { epoch: "stage-drop" } });
    const [id, otherId] = await getService("orm").create("crm.lead", [
        { name: "Harbor", stage_id: 1, ...opportunity },
        { name: "Depot", stage_id: 2, ...opportunity },
    ]);
    const view = await mountView({
        type: "kanban",
        resModel: "crm.lead",
        groupBy: ["stage_id"],
        arch: kanban.replace("<kanban ", '<kanban js_class="crm_kanban" '),
        config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
    });
    const {
        model,
        env: { searchModel },
    } = findComponent(view, (component) => component instanceof crmKanbanView.Controller);
    const { root } = model;
    const card = root.records.find(({ resId }) => resId === id);
    const target = root.groups.find(({ value }) => value === 2);
    const saved = {
        ...pipeline,
        domain: root.domain,
        groupBy: root.groupBy,
        extent: { columns: [{ value: 1 }] },
    };
    patchWithCleanup(searchModel, { getSavedPipeline: () => saved });
    const observed = new Error("stage write reached protected intake");
    patchWithCleanup(model.offlinePlugin, {
        submit(handler, { params: { model, method, args } }) {
            expect.step([handler, model, method, ...args]);
            throw observed;
        },
    });
    crm.state.lists.stages = [];
    await setOffline(true);
    const move = (ids = [card.id], groupId = target.id) => root.moveRecords(ids, null, groupId);
    await move();
    expect(String(crm.state.reason)).toBe("Not saved on this device.");
    saved.extent.columns.push({ value: 2, folded: true });
    await move();
    saved.extent.columns.at(-1).folded = false;
    await move([card.id], card.group.id);
    await move([card.id, "retired"]);
    await move([card.id, card.id]);
    saved.teamId = 20;
    await move();
    expect.verifySteps([]);
    expect(card.group.value).toBe(1);

    saved.teamId = false;
    expect(crm.state.leadIds.has(id)).toBe(false);
    expect(model.root === root && model._canRefreshCrmLoad(model.crmLoad)).toBe(true);
    expect(root.crmStageMoveFacts([card], [target.value])).toEqual({
        groupBy: "stage_id",
        canWrite: true,
        recordKnown: true,
        recordsLoaded: true,
        targetStageSaved: true,
        stagesSaved: true,
        pendingCreate: false,
        multi: false,
    });
    await expect(move()).rejects.toThrow(observed.message);
    expect.verifySteps([["crm", "crm.lead", "web_save", [id], { stage_id: 2 }]]);

    saved.extent.columns.shift();
    const splitMove = model.orm.webSaveMulti(
        "crm.lead",
        [id, otherId],
        [{ stage_id: 2 }, { stage_id: 1 }],
        { context: root.context }
    );
    await expect(splitMove).rejects.toThrow("Not saved on this device.");
    await expect(
        model.orm.webSave(
            "crm.lead",
            [999],
            { stage_id: 2 },
            {
                context: root.context,
            }
        )
    ).rejects.toThrow("Not saved on this device.");
    expect.verifySteps([]);
});

test("List and kanban search handlers refuse changes offline", async () => {
    const { crm, setDegraded } = await setupCoordinator();
    const [id] = await getService("orm").create("crm.lead", [
        { name: "Harbor", stage_id: 1, ...opportunity },
    ]);
    const common = {
        resModel: "crm.lead",
        config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
    };
    const listView = await mountView({
        ...common,
        type: "list",
        arch: '<list js_class="crm_list" editable="bottom"><field name="name"/></list>',
    });
    const kanbanView = await mountView({
        ...common,
        type: "kanban",
        groupBy: ["stage_id"],
        arch: kanban.replace("<kanban ", '<kanban js_class="crm_kanban" '),
    });
    const list = findComponent(
        listView,
        (component) => component instanceof crmListView.Controller
    );
    const controller = findComponent(
        kanbanView,
        (component) => component instanceof crmKanbanView.Controller
    );
    const search = controller.env.searchModel;
    const root = controller.model.root;
    const [card] = root.records;
    expect(search instanceof CrmSearchModel).toBe(true);
    const writes = [];
    onRpc(
        "crm.lead",
        /^(web_save|web_save_multi|web_unlink|action_archive|action_unarchive)$/,
        ({ method }) => writes.push(method)
    );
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
            { name: "Harbor", ...opportunity },
            { name: "Orchard", ...opportunity },
        ]);
        const view = await mountView({
            type: "list",
            resModel: "crm.lead",
            limit: 1,
            actionMenus: {},
            arch: '<list js_class="crm_list"><field name="name"/><field name="active" column_invisible="1"/></list>',
        });
        const list = findComponent(
            view,
            (component) => component instanceof crmListView.Controller
        );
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
        const requests = watchRequests(isNotLeadListRead);
        setDegraded(true);
        expect(activate(target)).toBe(false);
        const { items, shouldExecuteAction } = list.actionMenuProps;
        const action = items.action.find(({ key }) => key === item);
        expect(shouldExecuteAction(action)).toBe(false);
        expect(String(crm.state.reason)).toBe("Change this from the lead while you're offline.");
        expect(await action.callback()).toBe(false);
        expect(await (item === "archive" ? root.archive(true) : root._deleteRecords([]))).toBe(
            false
        );
        await animationFrame();
        expect(".o_dialog").toHaveCount(0);
        expect(root.isDomainSelected).toBe(scope === "domain");
        expect(root.selection.map(({ resId }) => resId)).toEqual([first]);
        expect(requests).toEqual([]);
        expect(await orm.read("crm.lead", [first, second], ["active"])).toEqual([
            { id: first, active: true },
            { id: second, active: true },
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
        const [id] = await getService("orm").create("crm.lead", [
            { name: "Harbor", ...opportunity },
        ]);
        crm.state.leadIds = new Set([id]);
        const control = link
            ? `<a name="${name}" type="object" role="button">
                <img class="o_lead_opportunity_form_AI_switch_img" alt="AI"/>
            </a>`
            : `<button name="${name}" type="object" string="${label}"/>`;
        const view = await mountView({
            type: "form",
            resModel: "crm.lead",
            resId: id,
            arch: `<form js_class="crm_form"><sheet>${control}<field name="name"/></sheet></form>`,
        });
        const mail = getService("mail.store");
        mail.ensureInitialized();
        await mail.isReadyPromise;
        const target = queryFirst(`.o_form_view ${link ? "a" : "button"}[name="${name}"]`);
        const controller = findComponent(
            view,
            (component) => typeof component.crmOperationFacts === "function"
        );
        const root = controller.model.root;
        const requests = watchRequests((url) => url !== "/mail/store");
        const reason = "Needs a connection.";
        setDegraded(true);
        expect(target).not.toHaveAttribute("data-available-offline");
        expect(activate(link ? target.querySelector("img") : target)).toBe(false);
        expect(String(crm.state.reason)).toBe(reason);
        if (link) {
            expect(target).toHaveAttribute("href", "#");
            expect(target).toHaveAttribute("type", "object");
            expect(target).toHaveAttribute("aria-disabled", "true");
            expect(document.getElementById(target.getAttribute("aria-describedby"))).toHaveText(
                reason
            );
            crm.state.reason = "";
            expect(activate(target, "keydown", { key: "Enter" })).toBe(false);
            expect(String(crm.state.reason)).toBe(reason);
        }
        crm.state.reason = "";
        expect(await controller.beforeExecuteActionButton({ name, type: "object" })).toBe(false);
        expect(String(crm.state.reason)).toBe(reason);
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
            type: "list",
            resModel: "crm.lead",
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

async function expectMountedRefusal(
    { crm, setDegraded },
    selector,
    { matches, checkLocalState } = {}
) {
    const target = await waitFor(selector);
    await animationFrame();
    const requests = watchRequests(matches);
    setDegraded(true);
    expect(activate(target)).toBe(false);
    expect(String(crm.state.reason)).toBe("Needs a connection.");
    checkLocalState?.();
    await animationFrame();
    expect(requests).toEqual([]);
}

for (const [label, actionId, actionXmlId, header, icon] of [
    ["CRM list Email", 201, "crm.action_lead_mail_compose", false, "mail"],
    ["CRM SMS selection header", 202, "crm_sms.crm_lead_act_window_sms_composer_single", true],
    ["CRM SMS row", 203, "crm_sms.crm_lead_act_window_sms_composer_multi", false, "forum"],
]) {
    test(`The mounted ${label} button refuses offline and dispatches online`, async () => {
        defineActions([
            {
                id: actionId,
                xml_id: actionXmlId,
                type: "ir.actions.client",
                tag: "display_notification",
                params: { message: label },
            },
        ]);
        const accessSignature = "a1".repeat(32);
        onRpc("/crm/offline/ready", () => ({
            ...readiness,
            registry_hash: session.registry_hash,
            access_signature: accessSignature,
            wrap_key: "12".repeat(32),
        }));
        const coordinator = await setupCoordinator({
            durableOwner: true,
            store: {
                getAccessSignature: () => accessSignature,
                purgeRevokedCompanies: () => true,
                saveAccessSignature: () => true,
                getAccessVersion: () => ({ version: 1 }),
                listCompanyScopes: () => [],
                forCompanyScope() {
                    return this;
                },
                getRetainedLeadIds: () => ({ ids: [], next: null }),
                getSnapshotMembership: () => [],
                getLeadRefresh: () => undefined,
                getHistoryRefresh: () => undefined,
                savePipeline: () => false,
                getPipeline: () => undefined,
                listPipelineChoices: () => [],
                getEvictionNotice: () => null,
                getPrimedList: () => [],
            },
        });
        const { crm } = coordinator;
        expect(crm.owner).toMatchObject({ db: session.db, uid: user.userId, state: "active" });
        const resumeRead = Promise.withResolvers();
        after(resumeRead.resolve);
        onRpc("crm.lead", "web_search_read", async ({ parent }) => {
            if (crm.isDegraded()) {
                await resumeRead.promise;
            }
            return parent();
        });
        const id = MockServer.env["crm.lead"].create({ name: "Harbor", won_status: "pending" });
        const string = icon === "mail" ? "Email" : "SMS";
        const rowAttributes = header
            ? ""
            : ` icon="${icon}" icon_class="oi-filled" invisible="won_status == 'lost'"`;
        const button = `<button name="${actionId}" type="action" string="${string}"${rowAttributes}/>`;
        const view = await mountView({
            type: "list",
            resModel: "crm.lead",
            config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id },
            arch: `<list js_class="crm_list">
                ${header ? `<header>${button}</header>` : button}
                <field name="name"/><field name="won_status" column_invisible="True"/>
            </list>`,
        });
        const controller = findComponent(
            view,
            (component) => component instanceof crmListView.Controller
        );
        const { model } = controller;
        const { root } = model;
        const small = getService("ui").isSmall;
        const scope = header
            ? small
                ? ".o-overlay-container"
                : ".o_selection_container"
            : ".o_data_row";
        const target = `${scope} button[name="${actionId}"]`;
        const selectForHeader = async () => {
            if (!model.root.selection.some(({ resId }) => resId === id)) {
                if (small) {
                    const { drop } = await contains(".o_data_row").drag();
                    await drop();
                } else {
                    await contains(".o_data_row .o_list_record_selector input").click();
                }
            }
            if (small && !queryFirst(target)) {
                await contains('.o_cp_action_menus button[aria-label="Actions menu"]').click();
            }
        };
        if (header) {
            await selectForHeader();
            expect(root.selection.map(({ resId }) => resId)).toEqual([id]);
        }
        await expectMountedRefusal(coordinator, target, {
            matches: isNotLeadListRead,
            checkLocalState: () => {
                expect(model.root === root).toBe(true);
                expect(root.records.map(({ resId, data }) => [resId, data.name])).toEqual([
                    [id, "Harbor"],
                ]);
                expect(root.selection.map(({ resId }) => resId)).toEqual(header ? [id] : []);
            },
        });
        expect(".o_dialog").toHaveCount(0);

        onRpc("/web/action/load", async (request) => {
            const { params } = await request.json();
            expect.step([
                Number(params.action_id),
                params.context.active_model,
                params.context.active_ids,
            ]);
        });
        const companies = user.context.allowed_company_ids;
        crm.beginRevalidation();
        const verifiedScope = await crm.revalidate({
            owner: crm.owner,
            companyIds: companies,
            allowedCompanyIds: companies,
            revokedCompanyIds: [],
            registryHash: session.registry_hash,
            registryChanged: false,
        });
        resumeRead.resolve();
        expect(verifiedScope?.ready).toBe(true);
        await waitFor(".o_data_row");
        expect(model.crmRendered?.source?.source).toBe("network");
        expect(model.root.records.map(({ resId, data }) => [resId, data.name])).toEqual([
            [id, "Harbor"],
        ]);
        if (header) {
            await selectForHeader();
        }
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
        readSaved: async (method) => {
            if (method === "getHistoryMetadata" || method === "getHistoryPage") {
                return structuredClone(history);
            }
        },
    });
    patchWithCleanup(coordinator.crm, {
        canCapture: () => !coordinator.crm.isDegraded(),
        async capture(method, args, token, savedAt) {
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
        activity_type_id: activityType.id,
        can_write: true,
        res_model: "crm.lead",
        res_id: id,
        summary: "Contact Harbor",
        state: "planned",
    });
    const attachmentId = pyEnv["ir.attachment"].create({
        name: "contract.txt",
        mimetype: "text/plain",
        res_model: "crm.lead",
        res_id: id,
    });
    const partnerId = pyEnv["res.partner"].create({ name: "Harbor contact" });
    const followerId = pyEnv["mail.followers"].create({
        partner_id: partnerId,
        is_active: true,
        res_model: "crm.lead",
        res_id: id,
    });
    const messageId = pyEnv["mail.message"].create({
        author_id: mail.self.id,
        body: "Harbor contract",
        message_type: "comment",
        model: "crm.lead",
        res_id: id,
        subtype_id: mail.mt_note.id,
    });
    pyEnv["mail.message.reaction"].create({
        message_id: messageId,
        content: "👍",
        partner_id: mail.self.id,
    });
    mail.emailActivityTypeId = activityType.id;
    await mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
        arch: readForm.replace(
            "</form>",
            `<chatter ${openAttachments ? 'open_attachments="True"' : ""}/></form>`
        ),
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
        const dialogs = Number(
            target === cancelActivity || target === attachmentConfirm || target === messageConfirm
        );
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
        label,
        `.o-mail-ActivityListPopover .${className}`,
        `<div class="o-mail-ActivityListPopover"><button class="${className}">${label}</button></div>`,
    ]),
    [
        "Schedule kanban activity",
        ".o-mail-ActivityListPopover-footer button",
        '<div class="o-mail-ActivityListPopover-footer"><button>Schedule an activity</button></div>',
    ],
    ...[
        ["Card edit", "open", "Edit"],
        ["Card delete", "delete", "Delete"],
    ].map(([label, type, text]) => [
        label,
        `.o-dropdown--kanban-record-menu a[type=${type}]`,
        `<div class="o-dropdown--kanban-record-menu"><a type="${type}" class="dropdown-item" role="menuitem">${text}</a></div>`,
    ]),
    [
        "Column settings",
        ".o_group_config button",
        '<div class="o_group_config"><button tabindex="-1"><i data-icon="settings"/></button></div>',
    ],
    [
        "Fold column",
        ".o-dropdown--group-config-menu .o_kanban_toggle_fold",
        '<div class="o-dropdown--group-config-menu"><span class="o-dropdown-item o_kanban_toggle_fold" role="menuitem">Fold</span></div>',
    ],
    [
        "Unfold column",
        ".o_kanban_header .o_column_unfold",
        '<div class="o_kanban_header"><button class="o_column_unfold">Unfold</button></div>',
    ],
    [
        "Bulk print",
        ".o_cp_action_menus button[data-hotkey='shift+u']",
        '<div class="o_cp_action_menus"><button data-hotkey="shift+u">Print</button></div>',
    ],
    ...[
        ["Import", "o_import_menu"],
        ["Export", "o_export_all_menu"],
        ["Duplicate", "o_menu_item"],
        ["Run server action", "o_menu_item"],
    ].map(([label, className]) => [
        label,
        `.o-dropdown--menu .o-dropdown-item.${className}`,
        `<div class="o-dropdown--menu"><span class="o-dropdown-item ${className}" role="menuitem">${label}</span></div>`,
    ]),
    ...[
        ["Forecast", "crm_menu_forecast"],
        ["Reporting", "crm_menu_report"],
        ["Configuration", "crm_menu_config"],
    ].map(([label, id]) => [
        label,
        `.o_menu_sections [data-menu-xmlid="crm.${id}"]`,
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
        await mountWithCleanup(CrmOfflineStatus, { componentEnv: { crmOffline: crm } });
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
        await animationFrame();
        expect('.o_crm_offline_status_text[role="status"][aria-live="polite"]:visible').toHaveText(
            reason
        );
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
        const { crm, setDegraded } = await setupCoordinator({
            scopeChecked: reason === "missing_lead",
            async readSaved(method) {
                expect.step(method);
                return [pipeline];
            },
        });
        const token = crm.beginLoad();
        class Helper extends Component {
            static components = { CrmOfflineHelper };
            static template = xml`<div class="o_action">
                <span t-if="!this.props.alternatives">Lead details</span>
                <CrmOfflineHelper reason="this.props.reason" token="this.props.token" onBack="this.props.onBack"/>
            </div>`;
            props = useProps({
                reason: t.string(),
                token: t.object(),
                onBack: t.function().optional(),
                alternatives: t.boolean(),
            });
        }
        setDegraded(true);
        await mountWithCleanup(Helper, {
            props: {
                reason,
                token,
                alternatives,
                ...(alternatives && { onBack: () => expect.step("Back") }),
            },
        });
        expect(".o_crm_offline_helper [role=status]").toHaveText(copy);
        const savedView = ".o_crm_offline_helper a[data-crm-offline-action=saved_state]";
        if (alternatives) {
            await waitFor(savedView);
        }
        expect(savedView).toHaveCount(Number(alternatives));
        expect.verifySteps(alternatives ? ["listPipelineChoices"] : []);
        if (alternatives) {
            await click(".o_crm_offline_helper button[data-available-offline]");
            expect.verifySteps(["Back"]);
        } else {
            expect(".o_action > span").toHaveText("Lead details");
        }
    });
}

test("A held lead read shows recovery controls before the server answers", async () => {
    const { crm, setDegraded } = await setupCoordinator({
        readSaved: async (method) => (method === "listPipelineChoices" ? [pipeline] : undefined),
    });
    crm.state.awaitingScope = false;
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor" }]);
    const respond = Promise.withResolvers();
    const checkingScope = Promise.withResolvers();
    const finishScopeCheck = Promise.withResolvers();
    after(() => {
        respond.resolve();
        finishScopeCheck.resolve();
    });
    patchWithCleanup(crm.offline, {
        async revalidateKeyed() {
            crm.beginRevalidation();
            checkingScope.resolve();
            await finishScopeCheck.promise;
            setDegraded(false);
            crm.finishRevalidation();
        },
    });
    let reads = 0;
    onRpc("crm.lead", "web_read", async ({ parent }) => {
        if (++reads === 1) {
            setDegraded(true);
            await respond.promise;
        }
        return parent();
    });
    onRpc("crm.lead", "web_onchange", () => expect.step("Unexpected create"));
    const mounting = mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
        arch: readForm.replace("<form>", '<form js_class="crm_form">'),
    });
    await waitFor(".o_crm_offline_helper [role=status]");
    const view = await mounting;
    expect(".o_crm_offline_helper [role=status]").toHaveText("This needs the connection.");
    expect(".o_crm_offline_helper button[data-available-offline]").toHaveText("Back");
    await waitFor(".o_crm_offline_helper a[data-available-offline]");
    expect(".o_crm_offline_helper a[data-available-offline]").toHaveCount(1);
    expect('.o_field_widget[name="name"] input').toHaveCount(0);
    const controller = findComponent(
        view,
        (component) => typeof component.getOfflineLeadHelper === "function"
    );
    expect(controller.create()).toBe(false);
    expect(String(crm.state.reason)).toBe("Needs a connection.");
    expect.verifySteps([]);
    respond.resolve();
    await checkingScope.promise;
    await animationFrame();
    expect('.o_field_widget[name="name"] input').toHaveCount(0);
    expect(".o_crm_offline_helper [role=status]").toHaveText("This needs the connection.");
    expect(".o_crm_offline_helper a[data-available-offline]").toHaveCount(0);
    expect(reads).toBe(1);
    finishScopeCheck.resolve();
    await waitFor('.o_field_widget[name="name"] input');
    expect('.o_field_widget[name="name"] input').toHaveValue("Harbor");
    expect(".o_crm_offline_helper").toHaveCount(0);
    expect(reads).toBe(2);
});

test("The boot fallback offers a marked Try again button", async () => {
    allowTranslations();
    const fixture = getFixture();
    const { lang, dir } = document.documentElement;
    after(() => Object.assign(document.documentElement, { lang, dir }));
    patchWithCleanup(document.body, {
        replaceChildren: (...children) => fixture.replaceChildren(...children),
    });
    await renderOfflineBootFallback();
    expect("main h1").toHaveText(
        "The CRM can't open offline on this device yet. Open it once while connected."
    );
    expect("main button[data-available-offline]:enabled").toHaveText("Try again");
});

preloadBundle("web.assets_emoji");

test("Chatter marks text notes and feedback, not messages or Schedule Next", async () => {
    let history;
    const { crm, setDegraded } = await setupCoordinator({
        scopeChecked: true,
        readSaved: async (method) => (method === "getHistoryMetadata" ? history : undefined),
    });
    const [id] = await getService("orm").create("crm.lead", [{ name: "Harbor" }]);
    const activityId = 11;
    const activity = {
        id: activityId,
        res_model: "crm.lead",
        res_id: id,
        summary: "Call Harbor",
        can_write: true,
        state: "planned",
    };
    const savedAt = Date.now();
    history = {
        fields: Object.fromEntries(
            ["hasReadAccess", "hasWriteAccess"].map((name) => [
                name,
                {
                    savedAt,
                    value: { values: { [name]: true }, related: {} },
                },
            ])
        ),
        activities: { value: [activity], savedAt },
    };
    onRpc("/mail/store", async (request) => {
        const { params } = await request.json();
        const reads = params.fetch_params.filter((entry) => Array.isArray(entry));
        if (!reads.some(([kind]) => kind === "mail.thread")) {
            return;
        }
        return {
            "mail.thread": [
                {
                    id,
                    model: "crm.lead",
                    hasReadAccess: true,
                    hasWriteAccess: true,
                    activities: [activityId],
                },
            ],
            "mail.activity": [activity],
            DataResponse: reads
                .filter(([kind]) => kind === "/mail/thread/messages")
                .map(([, , id]) => ({ id, _resolve: true, messages: [] })),
        };
    });
    onRpc("/mail/message/post", () => expect.step("Unexpected message"));
    onRpc("mail.activity", "action_feedback", () => expect.step("Unexpected feedback"));
    await mountView({
        type: "form",
        resModel: "crm.lead",
        resId: id,
        arch: readForm.replace("</form>", "<chatter/></form>"),
    });
    await waitFor(".o-mail-Activity-markDone");
    await emojiLoader.load();
    crm.state.leadIds = new Set([id]);
    crm.state.historyControls = { leadId: id, activityIds: [activityId] };
    setDegraded(true);
    await animationFrame();
    expect(
        '.o-mail-Chatter-logNote[data-available-offline][data-crm-offline-action="note"]'
    ).toHaveCount(1);
    expect(".o-mail-Chatter-sendMessage[data-crm-offline-action]").toHaveCount(0);
    expect(activate(queryFirst(".o-mail-Chatter-sendMessage"))).toBe(false);
    expect(String(crm.state.reason)).toBe("Needs a connection.");
    expect(".o-mail-Composer").toHaveCount(0);
    await click(".o-mail-Chatter-logNote");
    const editor =
        '[data-crm-offline-editor="note"] .odoo-editor-editable, textarea[data-crm-offline-action="note"]';
    await waitFor(editor);
    expect(activate(queryFirst(editor), "keydown", { key: "a" })).toBe(true);
    const queued = recordQueuedRequests(crm);
    const writeRequests = watchRequests((url) => WRITE_ROUTE.test(url));
    await insertText(editor, "Call Harbor after renewal");
    const send =
        '.o-mail-Composer-send[data-available-offline][data-crm-offline-action="note"]:enabled';
    (await waitFor(send)).click();
    await waitUntil(() => queued.length === 1);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
        url: "/crm/offline/message_post",
        params: {
            thread_model: "crm.lead",
            thread_id: id,
            context: user.context,
            post_data: { subtype_xmlid: "mail.mt_note" },
        },
    });
    expect(typeof queued[0].params.context.temporary_id).toBe("number");
    const note = new DOMParser().parseFromString(queued[0].params.post_data.body, "text/html");
    expect(note.body.textContent).toBe("Call Harbor after renewal");
    expect(writeRequests).toEqual([]);
    expect(
        '.o-mail-Activity-markDone[data-available-offline][data-crm-offline-action="activity_done"]'
    ).toHaveCount(1);
    await click(".o-mail-Activity-markDone");
    await waitFor(".o-mail-ActivityMarkAsDone");
    expect(
        '.o-mail-ActivityMarkAsDone textarea[data-crm-offline-action="activity_done"]'
    ).toHaveCount(1);
    expect(
        '.o-mail-ActivityMarkAsDone button[aria-label="Done"][data-available-offline]'
    ).toHaveCount(1);
    const schedule = queryFirst(
        '.o-mail-ActivityMarkAsDone button[aria-label="Done and Schedule Next"]'
    );
    expect(schedule.hasAttribute("data-crm-offline-action")).toBe(false);
    expect(activate(schedule)).toBe(false);
    expect.verifySteps([]);
});

test("A saved empty pipeline is not reported missing", async () => {
    const setOffline = mockOffline();
    let saved;
    const { crm } = await setupCoordinator({
        store: {
            getAccessVersion: () => ({ version: 1 }),
            getSnapshotMembership: () => [],
            savePipeline(state) {
                saved = state;
                return true;
            },
            getPipeline: () => saved,
            listPipelineChoices: () => (saved ? [saved] : []),
            listPipelines: () => (saved ? [saved] : []),
            getEvictionNotice: () => null,
            getPrimedList: () => [],
            savePrimedList: () => true,
        },
    });
    crm.checkedCompanies = true;
    crm.primed = true;
    const view = await mountView({
        type: "list",
        resModel: "crm.lead",
        className: "o_last_seen_list",
        arch: '<list js_class="crm_list"><field name="name"/></list>',
        config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id, cache: true },
    });
    const controller = findComponent(
        view,
        (component) => component instanceof crmListView.Controller
    );
    const { model } = controller;
    await waitUntil(() => saved, { message: "The empty online list was not saved" });
    expect(saved.leadIds).toEqual([]);
    const { savedAt } = saved;
    expect(savedAt).toBeGreaterThan(0);
    await setOffline(true);
    await waitUntil(() => ["ram", "disk"].includes(model.crmRendered?.source?.source));
    expect(model.root.records).toEqual([]);
    expect(model.helperReason()).toBe(undefined);
    expect(model.crmRendered.root).toBe(model.root);
    expect(model.crmRendered.source.savedAt).toBe(savedAt);
    expect(".o_last_seen_list .o_list_renderer th[data-name=name]").toHaveCount(1);
    expect(
        ".o_last_seen_list .o_data_row, .o_last_seen_list .o_content .o_crm_offline_helper"
    ).toHaveCount(0);

    const savedView = '.o_last_seen_list .o_control_panel nav[aria-label="Saved views"] a';
    await waitFor(savedView);
    expect(savedView).toHaveCount(1);

    const refusal =
        '.o_last_seen_list [data-crm-offline-action="search"][role="button"][data-hotkey="q"]';
    const control = await waitFor(`${refusal}[aria-disabled="true"]`);
    const reason = "Search needs a connection.";
    expect(control).toHaveText(reason);
    expect(control).toHaveAttribute("tabindex", "0");
    expect(document.getElementById(control.getAttribute("aria-describedby"))?.textContent).toBe(
        reason
    );

    const live = '.o_last_seen_list .o_crm_offline_status_text[role="status"][aria-live="polite"]';
    expect(live).toHaveText(/Saved (at|\w{3}) \d{2}:\d{2}/);
    const search = controller.env.searchModel.getCurrentSearch();
    const reads = watchRequests((url) => url.endsWith("/crm.lead/web_search_read"));
    expect(live).not.toHaveText(/Search needs a connection\./);
    control.focus();
    expect(control).toBeFocused();
    await press("Enter");
    expect(await waitFor(`${live} span:text('${reason}')`)).toHaveText(reason);
    expect(controller.env.searchModel.getCurrentSearch()).toEqual(search);
    expect(reads).toEqual([]);
});

describe("List controls", () => {
    const SELECTOR = ".o_list_record_selector";

    defineModels(crmModels, { mode: "replace" });

    for (const allowSelectors of [true, false]) {
        test.tags("desktop");
        test(`CRM List selectors follow read-only state (allowSelectors: ${allowSelectors})`, async () => {
            const readonly = signal(false);
            patchWithCleanup(crmListView.Model.prototype, { listReadonly: () => readonly() });
            await makeTestApp();
            await getService("orm").create("crm.lead", [{ name: "Harbor" }, { name: "Orchard" }]);
            await mountView({
                type: "list",
                resModel: "crm.lead",
                arch: `<list js_class="crm_list"><field name="name"/></list>`,
                allowSelectors,
            });

            expect(`thead ${SELECTOR} input`).toHaveCount(allowSelectors ? 1 : 0);
            expect(`tbody ${SELECTOR} input`).toHaveCount(allowSelectors ? 2 : 0);
            if (allowSelectors) {
                await contains(`thead ${SELECTOR} input`).click();
                expect(`tbody ${SELECTOR} input:checked`).toHaveCount(2);
                await contains(`thead ${SELECTOR} input`).click();
            }

            readonly.set(true);
            await animationFrame();
            expect(`.o_data_row`).toHaveCount(2);
            expect(SELECTOR).toHaveCount(0);
            for (const key of ["space", "ArrowDown"]) {
                queryFirst(".o_data_cell").focus();
                await press(["Shift", key]);
                await animationFrame();
                expect(".o_data_row_selected").toHaveCount(0);
            }

            readonly.set(false);
            await animationFrame();
            expect(`thead ${SELECTOR} input`).toHaveCount(allowSelectors ? 1 : 0);
            expect(`tbody ${SELECTOR} input`).toHaveCount(allowSelectors ? 2 : 0);
        });
    }

    async function mountListWithPendingMembership() {
        const setOffline = mockOffline();
        const bulk = Promise.withResolvers();
        const singleReads = [];
        after(() => {
            bulk.resolve([]);
            for (const { resolve } of singleReads) {
                resolve();
            }
        });
        onRpc(["crm.stage", "crm.lost.reason", "res.users"], "search_read", () => []);
        let saved;
        const { crm, setAction } = await setupCoordinator({
            scopeChecked: true,
            store: {
                getAccessVersion: () => ({ version: 1 }),
                getSnapshotMembership(ids) {
                    if (ids.length !== 1) {
                        return bulk.promise;
                    }
                    const check = Promise.withResolvers();
                    singleReads.push({ id: ids[0], resolve: check.resolve });
                    return check.promise;
                },
                savePipeline(state) {
                    saved = state;
                    return true;
                },
                getPipeline: () => saved,
                listPipelineChoices: () => (saved ? [saved] : []),
                listPipelines: () => (saved ? [saved] : []),
                getEvictionNotice: () => null,
                getPrimedList: () => [],
                savePrimedList: () => true,
            },
        });
        const ids = await getService("orm").create("crm.lead", [
            { name: "Harbor" },
            { name: "Orchard" },
        ]);
        const opened = [];
        const view = await mountView({
            type: "list",
            resModel: "crm.lead",
            domain: [["id", "in", ids]],
            arch: '<list js_class="crm_list"><field name="name"/></list>',
            config: { actionId: pipeline.actionId, actionXmlId: crmAction.xml_id, cache: true },
            selectRecord: (id, options) => opened.push({ id, options }),
        });
        const controller = findComponent(
            view,
            (component) => component instanceof crmListView.Controller
        );
        const { model } = controller;
        await waitUntil(() => saved, { message: "The online List was not saved" });
        await setOffline(true);
        await waitUntil(
            () => {
                const read = crm.state.visibleLeadRead;
                return (
                    read?.token === model.crmRendered?.token &&
                    ids.every((id) => read?.pending?.has(id))
                );
            },
            { message: "The rendered List did not start its bulk membership read" }
        );
        const cell = (id) => {
            const row = model.root.records.find(({ resId }) => id === resId);
            return queryFirst(`.o_data_row[data-id="${row.id}"] .o_data_cell[name=name]`);
        };
        return { crm, controller, ids, cell, opened, singleReads, bulk, setAction };
    }

    test("Degraded CRM List capture defers opening only from record cells", async () => {
        const {
            crm,
            ids: [id],
            cell,
            opened,
            singleReads,
        } = await mountListWithPendingMembership();
        const target = cell(id);
        const row = target.closest(".o_data_row");
        expect(row).not.toHaveAttribute("aria-disabled", "true");
        expect(activate(row)).toBe(false);
        expect(activate(target, "keydown", { key: " " })).toBe(false);
        expect(activate(target, "keydown", { key: "Enter", shiftKey: true })).toBe(false);
        expect(String(crm.state.navigationReason)).toBe("Not saved on this device.");
        expect(singleReads).toEqual([]);
        expect(opened).toEqual([]);
    });

    for (const [outcome, gesture, reason] of [
        ["saved", "click", ""],
        ["missing", "Enter", "Not saved on this device."],
        ["indeterminate", "Enter", "This needs the connection."],
    ]) {
        test(`Degraded CRM List checks the lead while bulk membership is pending (${outcome} snapshot)`, async () => {
            const {
                crm,
                controller,
                ids: [id],
                cell,
                opened,
                singleReads,
            } = await mountListWithPendingMembership();
            const activeIds = controller.model.root.records.map(({ resId }) => resId);
            const target = cell(id);
            expect(crm.isLeadSaved(id)).toBe(false);
            expect(target.closest(".o_data_row")).not.toHaveClass("o_disabled_offline");
            const requests = watchRequests((url) => /\/crm\.lead\/(web_read|get_views)$/.test(url));
            if (gesture === "click") {
                await click(target);
            } else {
                target.focus();
                await press("Enter");
            }
            await waitUntil(() => singleReads.length === 1);
            expect(singleReads[0].id).toBe(id);
            expect(opened).toEqual([]);
            expect(String(crm.state.navigationReason || "")).toBe("");
            singleReads[0].resolve(
                outcome === "saved" ? [id] : outcome === "missing" ? [] : undefined
            );
            await waitUntil(() =>
                outcome === "saved"
                    ? opened.length === 1
                    : String(crm.state.navigationReason) === reason
            );
            expect(opened).toEqual(
                outcome === "saved" ? [{ id, options: { newWindow: false, activeIds } }] : []
            );
            expect(String(crm.state.navigationReason || "")).toBe(reason);
            expect(crm.state.visibleLeadRead.pending.has(id)).toBe(true);
            expect(requests).toEqual([]);
        });
    }

    for (const [notice, expectedNavigation] of [
        ["no other notice", "This needs the connection."],
        ["a scope notice", ""],
        ["a newer navigation notice", "Not saved on this device."],
    ]) {
        test(`Degraded CRM List retires a missing-row notice before a deferred read (${notice})`, async () => {
            let opening;
            patchWithCleanup(crmListView.Controller.prototype, {
                openRecord(...args) {
                    opening = super.openRecord(...args);
                    return opening;
                },
            });
            const {
                crm,
                ids: [id, otherId],
                cell,
                opened,
                singleReads,
            } = await mountListWithPendingMembership();
            const scopeReason =
                notice === "a scope notice" ? "That page isn't saved on this device." : "";
            await click(cell(id));
            await waitUntil(() => singleReads.length === 1);
            expect(singleReads[0].id).toBe(id);
            if (scopeReason) {
                crm.announce("unsaved_page");
            }
            singleReads[0].resolve([]);
            expect(await opening).toBe(false);
            expect(String(crm.state.navigationReason)).toBe("Not saved on this device.");

            await click(cell(otherId));
            await waitUntil(() => singleReads.length === 2);
            expect(singleReads[1].id).toBe(otherId);
            expect(String(crm.state.navigationReason || "")).toBe("");
            expect(String(crm.state.reason || "")).toBe(scopeReason);
            if (notice === "a newer navigation notice") {
                crm.announce("not_saved", { navigation: true });
            }
            singleReads[1].resolve(undefined);
            expect(await opening).toBe(false);
            expect(String(crm.state.navigationReason || "")).toBe(expectedNavigation);
            expect(String(crm.state.reason || "")).toBe(scopeReason);
            expect(opened).toEqual([]);
        });
    }

    for (const [invalidation, reason] of [
        ["a newer row activation", ""],
        ["a refused newer row activation", "Not saved on this device."],
        ["a different controller", ""],
    ]) {
        test(`Degraded CRM List discards a pending lead open after ${invalidation}`, async () => {
            const {
                crm,
                controller,
                ids: [id, otherId],
                cell,
                opened,
                singleReads,
                bulk,
                setAction,
            } = await mountListWithPendingMembership();
            const first = controller.model.root.records.find(({ resId }) => resId === id);
            const opening = controller.openRecord(first);
            await waitUntil(() => singleReads.length === 1);
            if (invalidation === "a newer row activation") {
                await click(cell(otherId));
                await waitUntil(() => singleReads.length === 2);
                singleReads[1].resolve([otherId]);
                await waitUntil(() => opened.length === 1);
            } else if (invalidation === "a refused newer row activation") {
                bulk.resolve([id]);
                await waitUntil(
                    () => crm.isLeadSaved(id) && crm.state.visibleLeadRead?.pending === null
                );
                expect(activate(cell(otherId))).toBe(false);
                expect(singleReads).toHaveLength(1);
            } else {
                setAction({ id: 53, res_model: "res.partner" });
            }
            singleReads[0].resolve([id]);
            expect(await opening).toBe(false);
            expect(opened.map(({ id }) => id)).toEqual(
                invalidation === "a newer row activation" ? [otherId] : []
            );
            expect(String(crm.state.navigationReason || "")).toBe(reason);
        });
    }

    test("CRM List New works online without advertising offline availability", async () => {
        await makeTestApp();
        patchWithCleanup(getService(OfflinePlugin), {
            isAvailableOffline(actionId, viewType, resId) {
                return (
                    (actionId === 42 && viewType === "form" && resId === false) ||
                    super.isAvailableOffline(...arguments)
                );
            },
        });
        await mountView({
            type: "list",
            resModel: "crm.lead",
            arch: `<list js_class="crm_list"><field name="name"/></list>`,
            config: { actionId: 42 },
            createRecord: () => expect.step("create record"),
        });

        expect(".o_list_button_add").not.toHaveAttribute("data-available-offline");
        await contains(".o_list_button_add").click();
        expect.verifySteps(["create record"]);
    });
});

describe("Offline overlay refusals", () => {
    defineModels([], { mode: "replace" });
    defineMailModels();

    const STATUS = ".o_crm_offline_overlay_status[role=status][aria-live=polite]";
    const REASON = "Not available offline.";
    const FOCUS_ENTRY = "o_crm_offline_refused_overlay_entry";
    const ACTIVITIES = ".o-dropdown--menu.o-mail-DiscussSystray";
    const ACTIVITY_ENTRY = `${ACTIVITIES} > .o-mail-ActivityMenu > [name=activityGroups] > span.list-group-item`;
    const CREATE = '.o_dialog .modal-footer button[data-hotkey="s" i]';
    const CANCEL = '.o_dialog .modal-footer button[data-hotkey="c" i]';

    function startGate() {
        return installCrmOfflineGate({
            isActive: () => true,
            decide: (action) => getCrmOfflineCapability(action, { degraded: true }),
            announceReason: () => expect.step("announced on the CRM view"),
        });
    }

    class StockActivitiesSystray extends Component {
        static components = { ActivityMenu };
        static template = xml`<div class="o_menu_systray"><ActivityMenu/></div>`;
    }

    for (const [name, surface, role, markup] of [
        ["Activities", ACTIVITIES, "button"],
        [
            "All Apps sidebar",
            ".o_app_menu_sidebar",
            "link",
            `
            <div class="o_app_menu_sidebar o-app-menu-sidebar-enter">
                <div class="o_sidebar_topbar">
                    <a href="/odoo" class="btn btn-primary">All Apps</a>
                    <button class="o_sidebar_close o_test_before_entry" data-available-offline>Close menu</button>
                </div>
                <nav class="o_burger_menu_content o_burger_menu_app overflow-auto">
                    <ul class="list-unstyled">
                        <li class="o_app fw-bolder py-2 o_disabled_offline" data-menu-xmlid="mail.menu_root_discuss">
                            <div class="d-flex align-items-center">Discuss</div>
                        </li>
                    </ul>
                </nav>
            </div>`,
        ],
        [
            "Home Menu",
            ".o-dropdown--menu",
            "menuitem",
            `
            <button class="o_test_before_entry">Previous control</button>
            <div class="o-overlay-container">
                <div class="o-dropdown--menu show" role="menu">
                    <a class="o_app o-dropdown-item dropdown-item o-navigable" role="menuitem" href="#" tabindex="0" data-menu-xmlid="mail.menu_root_discuss">Discuss</a>
                </div>
            </div>`,
        ],
    ]) {
        test(`${name} keeps Tab and Enter refusals in the open menu`, async () => {
            allowTranslations();
            const fixture = getFixture();
            fixture.innerHTML = `
                <div class="o_action">
                    <span class="list-group-item list-group-item-action cursor-pointer">Another row</span>
                    <ul><li class="o_app" data-menu-xmlid="mail.menu_root_discuss">Another app entry</li></ul>
                </div>
                ${markup ?? ""}`;
            let beforeEntry = fixture.querySelector(".o_test_before_entry");
            let control;
            if (markup) {
                control = fixture.querySelector(`${surface} .o_app`);
            } else {
                patchWithCleanup(ActivityMenu.prototype, {
                    openMyActivities: () => expect.step("opened activities"),
                });
                await mountWithCleanup(StockActivitiesSystray);
                beforeEntry = await waitFor(".o_menu_systray button:has(> i[data-icon=schedule])");
                beforeEntry.click();
                control = await waitFor(ACTIVITY_ENTRY);
                await waitFor(
                    ".o_menu_systray button[aria-expanded=true]:has(> i[data-icon=schedule])"
                );
            }
            const overlay = control.closest(surface);
            const controlName = markup ? "Discuss" : "View all activities";
            const stockTabIndex = role === "menuitem" ? "0" : null;
            const stockRole = role === "menuitem" ? role : null;
            expect(control.getAttribute("tabindex")).toBe(stockTabIndex);
            expect(control.getAttribute("role")).toBe(stockRole);
            expect(overlay.querySelector(STATUS)).toBe(null);
            control.addEventListener("click", () => expect.step("activated"));
            control.addEventListener("keydown", () => expect.step("handled key"));

            let dispose = startGate();
            after(() => dispose?.());
            const status = overlay.querySelector(`:scope > ${STATUS}`);
            expect(status).toHaveText("");
            expect(getComputedStyle(status).display).not.toBe("none");
            expect(control).toHaveAttribute("tabindex", "0");
            expect(control).toHaveAttribute("role", role);
            expect(control).toHaveAttribute("aria-disabled", "true");
            expect(control).toHaveClass(FOCUS_ENTRY);
            expect(control).toHaveText(controlName);
            expect(control).not.toHaveAttribute("aria-label");
            expect(control).not.toHaveAttribute("aria-labelledby");
            const reasonId = control.getAttribute("aria-describedby");
            const description = document.getElementById(reasonId);
            expect(description).not.toBe(status);
            expect(description).toHaveText(REASON);
            for (const other of fixture.querySelectorAll(
                ".o_action :is(span.list-group-item,li.o_app)"
            )) {
                expect(other).not.toHaveAttribute("tabindex");
                expect(other).not.toHaveAttribute("role");
                expect(other).not.toHaveClass(FOCUS_ENTRY);
            }

            (control.firstElementChild ?? control).click();
            expect(status).toHaveText(REASON);
            expect(status).toBeVisible();
            expect.verifySteps([]);
            status.replaceChildren();
            beforeEntry.focus();
            await press("Tab");
            expect(control).toBeFocused();
            await press("Enter");
            expect(status).toHaveText(REASON);
            expect(control).toBeFocused();
            if (!markup) {
                control.blur();
                await press("Tab");
                expect(control).toBeFocused();
            }
            expect(control).toHaveAttribute("aria-describedby", reasonId);
            expect(description).toHaveText(REASON);
            expect.verifySteps([]);

            const container = control.parentElement;
            control.remove();
            await animationFrame();
            expect(control.getAttribute("tabindex")).toBe(stockTabIndex);
            expect(control.getAttribute("role")).toBe(stockRole);
            expect(control.getAttribute("aria-describedby")).toBe(null);
            expect(control).not.toHaveClass(FOCUS_ENTRY);
            container.append(control);
            await animationFrame();
            expect(control).toHaveAttribute("tabindex", "0");
            expect(control).toHaveAttribute("role", role);
            expect(control).toHaveClass(FOCUS_ENTRY);
            dispose();
            dispose = null;
            expect(control.getAttribute("tabindex")).toBe(stockTabIndex);
            expect(control.getAttribute("role")).toBe(stockRole);
            expect(control).not.toHaveAttribute("aria-describedby");
            expect(control).not.toHaveClass(FOCUS_ENTRY);
            expect(overlay.querySelector(STATUS)).toBe(null);
        });
    }

    class ShareItemWithEditor extends ShareTargetItem {
        static name = "Lead";
        static template = xml`<input class="o_test_share_editor" name="team_id" aria-label="Sales team"/>`;
    }

    test("Share explains disabled Create and keeps Tab and dismissal in the dialog", async () => {
        allowTranslations();
        const setOffline = mockOffline();
        patchWithCleanup(OfflinePlugin.prototype, { revalidateKeyed: async () => null });
        patchWithCleanup(registry.category("share_target_items"), {
            getAll: () => [ShareItemWithEditor],
        });
        patchWithCleanup(ShareTargetDialog.prototype, {
            save() {
                expect.step("submitted Share");
            },
        });
        await mountWithCleanup(
            "<button class='o_test_outside_share' data-available-offline=''>Outside</button>"
        );
        const files = [new File([new Uint8Array(1)], "share.png", { type: "image/png" })];
        const openShare = () => getService("dialog").add(ShareTargetDialog, { files });
        openShare();
        const create = await waitFor(CREATE);
        const cancel = await waitFor(CANCEL);
        const editor = await waitFor(".o_dialog .o_test_share_editor");
        const dialog = create.closest(".o_dialog");
        const body = editor.closest(".modal-body");
        const outside = document.querySelector(".o_test_outside_share");
        expect(dialog.querySelector(STATUS)).toBe(null);
        expect(create).toHaveText("Create");
        expect(cancel).toHaveText("Cancel");
        expect(create.disabled).toBe(false);
        create.focus();
        create.addEventListener("focusout", (event) => {
            if (!dialog.contains(event.relatedTarget)) {
                expect.step("Create lost focus outside Share");
            }
        });

        const offline = setOffline(true);
        let dispose = startGate();
        after(() => dispose?.());
        await offline;
        const status = dialog.querySelector(`.modal-content > ${STATUS}`);
        expect(status.nextElementSibling).toBe(create.closest(".modal-footer"));
        expect(create.disabled).toBe(true);
        expect(cancel.disabled).toBe(false);
        expect(dialog.contains(document.activeElement)).toBe(true);
        expect(status).toBeVisible();
        expect(status).toHaveText(REASON);
        expect(document.getElementById(create.getAttribute("aria-describedby"))).toHaveText(REASON);
        create.click();
        expect(status).toHaveText(REASON);

        status.replaceChildren();
        const shortcutModifier = /Mac/i.test(navigator.userAgent)
            ? { ctrlKey: true }
            : { altKey: true };
        cancel.focus();
        expect(cancel).toBeFocused();
        await press("s", { ...shortcutModifier, code: "KeyS" });
        expect(status).toHaveText(REASON);
        expect(cancel).toBeFocused();

        const first = body.tabIndex === 0 ? body : editor;
        editor.focus();
        editor.addEventListener("keydown", (event) => {
            if (event.key === "Tab") {
                expect.step("editor handled Tab");
            }
        });
        await press("Tab", { shiftKey: true });
        expect(first === editor ? cancel : first).toBeFocused();
        editor.focus();
        await press("Tab");
        expect(cancel).toBeFocused();
        await press("Tab");
        expect(first).toBeFocused();
        outside.focus();
        expect(outside).toBeFocused();
        await press("Tab", { shiftKey: true });
        expect(cancel).toBeFocused();

        cancel.click();
        await waitForNone(".o_dialog");
        expect(status.isConnected).toBe(false);
        openShare();
        await waitFor(`.o_dialog ${STATUS}`);
        await press("Escape");
        await waitForNone(".o_dialog");
        openShare();
        await waitFor(`.o_dialog ${STATUS}`);
        dispose();
        dispose = null;
        expect(STATUS).toHaveCount(0);
        expect(CANCEL).not.toHaveAttribute("data-available-offline");
        expect(CREATE).not.toHaveAttribute("aria-describedby");
        expect.verifySteps([]);
    });
});

describe("Saved tag disclosure", () => {
    const tags = Array.from({ length: 10 }, (_, index) => ({
        id: index + 1,
        name: `Checkpoint Tag ${String(index + 1).padStart(2, "0")}`,
        color: 1,
    }));

    class CrmTag extends models.Model {
        _name = "crm.tag";
        name = fields.Char();
        color = fields.Integer();
        _records = tags;
    }

    class CrmLead extends models.Model {
        _name = "crm.lead";
        name = fields.Char();
        tag_ids = fields.Many2many({ relation: "crm.tag" });
        other_tag_ids = fields.Many2many({ relation: "crm.tag" });
        _records = [
            {
                id: 3,
                name: "Harbor",
                tag_ids: tags.map(({ id }) => id),
                other_tag_ids: tags.map(({ id }) => id),
            },
        ];
    }

    defineModels([CrmLead, CrmTag], { mode: "replace" });
    defineMailModels();

    test.tags("mobile");
    test("A degraded saved lead shows all its tags without fetching them", async () => {
        allowTranslations();
        patchWithCleanup(window, { indexedDB: undefined });
        await makeTestApp();
        const crm = getService("crm_offline");
        await crm.initialization;
        await mountView({
            type: "form",
            resModel: "crm.lead",
            resId: 3,
            config: { cache: false },
            arch: `<form js_class="crm_form" disable_autofocus="1">
                <field name="tag_ids" widget="many2many_tags"
                    options="{'color_field': 'color', 'on_tag_click': 'edit_color', 'no_create_edit': True}"/>
                <field name="other_tag_ids" widget="many2many_tags" readonly="1"/>
            </form>`,
        });

        const tagField = '.o_field_widget[name="tag_ids"]';
        const otherField = '.o_field_widget[name="other_tag_ids"]';
        const counter = ".o_m2m_avatar_empty";
        const labels = tags.map(({ name }) => name);
        const tagText = (field) => queryAllTexts(`${field} .o_tag_badge_text`);
        const truncated = [...labels.slice(0, 7), "+3"];
        expect(tagText(tagField)).toEqual(truncated);
        expect(tagText(otherField)).toEqual(truncated);

        onRpc("crm.tag", ({ method }) => expect.step(`crm.tag.${method}`));
        onRpc("crm.lead", ({ method }) => expect.step(`crm.lead.${method}`));
        crm.state.crmLost = true;
        await animationFrame();
        expect(tagText(tagField)).toEqual(labels);
        expect(`${tagField} ${counter}`).toHaveCount(0);
        expect(tagText(otherField)).toEqual(truncated);
        expect.verifySteps([]);

        crm.state.crmLost = false;
        await animationFrame();
        expect(tagText(tagField)).toEqual(truncated);
        await contains(`${tagField} ${counter}`).click();
        expect(tagText(tagField)).toEqual(labels);
    });
});
