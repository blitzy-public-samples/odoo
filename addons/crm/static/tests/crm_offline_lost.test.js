import { crmModels } from "@crm/../tests/crm_test_helpers";
import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { after, animationFrame, expect, queryOne, test, waitFor, waitUntil } from "@odoo/hoot";
import { makeErrorFromResponse } from "@web/core/network/rpc";
import {
    allowTranslations,
    contains,
    defineActions,
    defineModels,
    fields,
    getService,
    isSmall,
    mockService,
    models,
    mountWebClient,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";

const LEAD = 41;
const LOST_ACTION = 72;
const LOST_BUTTON = ".o_form_view .o_statusbar_buttons button:contains(Lost)";
const MORE = ".o_statusbar_buttons button.dropdown-toggle-split";
const ACTIONS = ".o_cp_action_menus button.dropdown-toggle";
const OVERFLOW_LOST = `.o-dropdown--menu button[name="${LOST_ACTION}"]`;
const OFFLINE_DIALOG = ".o_crm_lost_offline_dialog";
const OFFLINE_REASON = `${OFFLINE_DIALOG} select[name=lost_reason_id]`;
const OFFLINE_NOTE = `${OFFLINE_DIALOG} textarea[name=lost_feedback]`;
const OFFLINE_APPLY = `${OFFLINE_DIALOG} button[type=submit]`;
const OFFLINE_CANCEL = `${OFFLINE_DIALOG} button:contains(Cancel)`;
const WIZARD = ".o_dialog .o_form_view";
const WIZARD_APPLY = ".o_dialog button[name=action_lost_reason_apply]";
const WIZARD_CANCEL = ".o_dialog button[special=cancel]";
const WIZARD_NOTE = `${WIZARD} [name=lost_feedback] .odoo-editor-editable`;
const WIZARD_REASON = `${WIZARD} .o_selection_badge:contains(Budget)`;
const NOTE = "Budget changed";
const FORM_CONTEXT = { sales_channel: "renewals", default_priority: "1" };
const SUBJECT_CONTEXT = {
    active_model: "crm.lead",
    active_id: LEAD,
    active_ids: [LEAD],
    default_lead_ids: [LEAD],
};
const ACCESS_REFUSAL = {
    refused: true,
    error: makeErrorFromResponse({
        code: 0,
        message: "Odoo Server Error",
        data: {
            name: "odoo.exceptions.AccessError",
            message: "Private error",
            arguments: ["Private error"],
            context: {
                offline_refusal: { key: crypto.randomUUID(), code: "AccessError", replay: false },
            },
        },
    }),
    safeMessage: "This lead is no longer available to you.",
};

class Lead extends models.Model {
    _name = "crm.lead";
    active = fields.Boolean();
    name = fields.Char();
    type = fields.Char();
    won_status = fields.Char();
    _records = [
        {
            id: LEAD,
            active: true,
            name: "Renewal",
            type: "opportunity",
            won_status: "pending",
        },
    ];
    _toolbar = { action: [{ id: LOST_ACTION, name: "Mark Lost" }] };
    _views = {
        form: `
            <form js_class="crm_form">
                <header><button name="${LOST_ACTION}" string="Lost" type="action" data-hotkey="l"
                                context="{'screen_lead': name}" invisible="won_status != 'pending' or not active"/></header>
                <field name="name"/>
                <field name="active" invisible="1"/>
                <field name="type" invisible="1"/>
                <field name="won_status" invisible="1"/>
            </form>`,
        list: `<list js_class="crm_list"><field name="name"/></list>`,
        search: "<search/>",
    };
}

class LostReason extends models.Model {
    _name = "crm.lost.reason";
    name = fields.Char();
    _records = [
        { id: 6, name: "Budget" },
        { id: 7, name: "Timing" },
        { id: 8, name: "Other company" },
    ];
}

class LostWizard extends models.Model {
    _name = "crm.lead.lost";
    lead_ids = fields.Many2many({ relation: "crm.lead" });
    lost_reason_id = fields.Many2one({ relation: "crm.lost.reason" });
    lost_feedback = fields.Html();
    _views = {
        form: `
            <form string="Lost Lead" js_class="crm_lead_lost_form">
                <field name="lead_ids" invisible="1"/>
                <field name="lost_reason_id" widget="badges_many2one"/>
                <group><field name="lost_feedback"/></group>
                <footer>
                    <button name="action_lost_reason_apply" string="Mark as Lost" type="object"
                            class="btn-primary" context="{'button_source': 'wizard'}"/>
                    <button string="Cancel" special="cancel" class="btn-secondary"/>
                </footer>
            </form>`,
    };
}

defineModels({ ...crmModels, CrmLead: Lead, LostReason, LostWizard });
defineActions([
    {
        id: 70,
        name: "Lead",
        res_model: "crm.lead",
        res_id: LEAD,
        views: [[false, "form"]],
        context: FORM_CONTEXT,
    },
    { id: 71, name: "Pipeline", res_model: "crm.lead", views: [[false, "list"]] },
    {
        id: LOST_ACTION,
        name: "Mark Lost",
        res_model: "crm.lead.lost",
        views: [[false, "form"]],
        target: "new",
        context: "{'dialog_size': 'medium', 'default_lead_ids': active_ids}",
    },
]);

async function openLead({ phone = false, ready = true, list = false, overflow = false, lostRead } = {}) {
    if (overflow) {
        patchWithCleanup(Lead._views, {
            form: Lead._views.form.replace("<header>", `<header>
                <button name="first_action" string="Other Action" type="object"/>
                <button name="action_set_won_rainbowman" string="Won" type="object"
                        invisible="won_status == 'won' or type == 'lead'"/>`),
        });
    }
    patchWithCleanup(window, { indexedDB: undefined });
    allowTranslations();
    mockService("crm_offline", {
        isPhoneOrApp: () => phone,
        get ownerActive() {
            return this.state.ownerActive;
        },
        getStore: () => null,
    });
    const calls = [];
    const registryHash = "lost-dialog-registry";
    const readiness = {
        ready,
        v: 1,
        registry_hash: registryHash,
        unsafe_paths: [],
        onchange_fields: [],
    };
    let cut = false;
    const interruptedReads = [];
    function onLostRead() {
        if (cut) {
            interruptedReads.push(lostRead);
            return new Response("", { status: 502 });
        }
    }
    onRpc("/crm/offline/ready", () => {
        calls.push({ route: "/crm/offline/ready" });
        return readiness;
    });
    onRpc("/web/action/load", async (request) => {
        const { params } = await request.json();
        if (![70, 71].includes(Number(params.action_id))) {
            calls.push({ route: "/web/action/load", params });
            if (lostRead === "/web/action/load" && Number(params.action_id) === LOST_ACTION) {
                return onLostRead();
            }
        }
    });
    if (lostRead && lostRead !== "/web/action/load") {
        onRpc(lostRead, onLostRead);
    }
    const saveRoute = "/web/dataset/call_kw/crm.lead.lost/web_save";
    const applyRoute = "/web/dataset/call_button/crm.lead.lost/action_lost_reason_apply";
    onRpc(saveRoute, async (request) => {
        calls.push({ route: saveRoute, params: (await request.json()).params });
    });
    onRpc(applyRoute, async (request) => {
        calls.push({ route: applyRoute, params: (await request.json()).params });
        return false;
    });
    onRpc("/crm/offline/lost", async (request) => {
        calls.push({
            route: "/crm/offline/lost",
            params: (await request.json()).params,
        });
        return false;
    });
    onRpc("crm.lead", "web_save", ({ args, kwargs }) => {
        calls.push({ route: "lead save", params: { args, kwargs } });
    });

    await mountWebClient();
    const crm = getService("crm_offline");
    await crm.initialization;
    const accepted = Promise.withResolvers();
    after(() => accepted.resolve(ACCESS_REFUSAL));
    patchWithCleanup(crm.offline, {
        getKeyedReadiness: () => readiness,
        submit(name, op) {
            expect(name).toBe(CRM_OFFLINE_HANDLER);
            if (!ready) {
                return super.submit(name, op);
            }
            calls.push({
                ...crmOfflineOperations.prepare(op).request,
                intake: op.intake,
            });
            return accepted.promise;
        },
    });
    crm.owner = {
        db: "crm-lost-hoot",
        uid: serverState.userId,
        epoch: "lost-hoot",
    };
    crm.verifiedHash = registryHash;
    crm.secureContext = true;
    crm.strictDurability = true;
    Object.assign(crm.state, {
        ownerActive: true,
        availability: true,
        keyAvailable: true,
    });
    await getService("action").doAction(list ? 71 : 70);
    return {
        crm,
        readiness,
        calls,
        accepted,
        companies: [...crm.companySelection],
        interruptedReads,
        cutWizardRead: () => { cut = true; },
    };
}

function primeLead(crm, reasons = true) {
    crm.state.leadIds = new Set([LEAD]);
    crm.state.lists = reasons
        ? {
              lostReasons: [
                  { id: 6, name: "Budget" },
                  { id: 7, name: "Timing" },
              ],
          }
        : {};
}

async function degrade(crm, { reasons = true } = {}) {
    primeLead(crm, reasons);
    crm.state.crmLost = true;
    crm.syncGate();
    await animationFrame();
}

async function editWizard() {
    await contains(WIZARD_REASON).click();
    await contains(WIZARD_NOTE).click();
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", NOTE);
    queryOne(WIZARD_NOTE).dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true })
    );
    await animationFrame();
}

function listLost() {
    return contains(".o-dropdown--menu .o_menu_item:contains(Mark Lost)");
}

async function selectLeadInList() {
    const row = ".o_data_row";
    if (isSmall()) {
        const { drop } = await contains(row).drag();
        await drop();
    } else {
        await contains(`${row} .o_list_record_selector input`).click();
    }
    await contains(".o_cp_action_menus .dropdown-toggle").click();
}

for (const [menu, trigger, choice] of [
    ["More", MORE, OVERFLOW_LOST],
    ["Actions", ACTIONS, ".o-dropdown--menu .o_menu_item:contains(Mark Lost)"],
]) {
    test.tags("mobile");
    test(`Offline Lost from ${menu} leaves its fields enabled and returns focus on cancel`, async () => {
        const { crm, calls } = await openLead({ phone: true, overflow: true });
        await degrade(crm);
        expect(trigger).toBeEnabled();
        await contains(trigger).click();
        if (trigger === MORE) {
            expect('.o-dropdown--menu button[name="action_set_won_rainbowman"]').toBeEnabled();
        }
        expect(choice).not.toHaveAttribute("aria-disabled");
        await contains(choice).click();
        for (const selector of [OFFLINE_REASON, OFFLINE_NOTE]) {
            const input = queryOne(selector);
            expect(input).toBeEnabled();
            expect(input.closest('[aria-disabled="true"], [inert], [aria-hidden="true"]')).toBe(null);
        }
        expect(`${OFFLINE_DIALOG} main`).not.toHaveAttribute("aria-describedby");
        await contains(OFFLINE_REASON).select("6");
        await contains(OFFLINE_NOTE).fill(NOTE);
        await contains(OFFLINE_CANCEL).click();
        expect(OFFLINE_DIALOG).toHaveCount(0);
        expect(trigger).toBeFocused();
        expect(calls).toEqual([]);
    });
}

for (const [stage, lostRead, trigger, choice, reasons = true] of [
    ["loading the action from More", "/web/action/load", MORE, OVERFLOW_LOST],
    ["loading the action from Actions", "/web/action/load", ACTIONS, ".o-dropdown--menu .o_menu_item:contains(Mark Lost)"],
    ["loading warmed wizard defaults", "/web/dataset/call_kw/crm.lead.lost/onchange", MORE, OVERFLOW_LOST],
    ["loading warmed wizard reasons", "/web/dataset/call_kw/crm.lost.reason/name_search", MORE, OVERFLOW_LOST],
    ["loading the action without saved reasons", "/web/action/load", MORE, OVERFLOW_LOST, false],
]) {
    test.tags("mobile");
    test(`The Lost opening handoff handles connection loss while ${stage}`, async () => {
        const warmFirst = lostRead !== "/web/action/load";
        const { crm, calls, accepted, cutWizardRead, interruptedReads } = await openLead({
            phone: true, overflow: true, lostRead,
        });
        primeLead(crm, reasons);
        if (warmFirst) {
            await contains(trigger).click();
            await contains(choice).click();
            await waitFor(WIZARD_REASON);
            await contains(WIZARD_CANCEL).click();
            expect(WIZARD).toHaveCount(0);
        }
        await contains(trigger).click();
        expect(crm.isDegraded()).toBe(false);
        cutWizardRead();
        await contains(choice).click();
        await waitUntil(() => crm.isDegraded());
        expect(interruptedReads).toInclude(lostRead);
        if (!reasons) {
            await waitFor(".o_crm_offline_status_text:contains(Not saved on this device.)");
            expect(OFFLINE_DIALOG).toHaveCount(0);
            expect(WIZARD).toHaveCount(0);
            expect(calls.map(({ route }) => route)).toEqual(["/web/action/load"]);
            return;
        }
        await waitFor(OFFLINE_DIALOG);
        expect(WIZARD).toHaveCount(0);
        expect(OFFLINE_DIALOG).toHaveCount(1);
        expect(calls.map(({ route }) => route)).toEqual(["/web/action/load"]);
        await contains(OFFLINE_REASON).select("6");
        await contains(OFFLINE_NOTE).fill(NOTE);
        await contains(OFFLINE_APPLY).click();
        expect(calls).toHaveLength(2);
        expect(calls[1]).toMatchObject({
            url: "/crm/offline/lost",
            intake: "offline",
            params: { lead_ids: [LEAD], lost_reason_id: 6, lost_feedback: `<p>${NOTE}</p>` },
        });
        if (trigger === MORE) {
            expect(calls[1].params.context.screen_lead).toBe("Renewal");
        }
        accepted.resolve({ queued: true });
        await waitUntil(() => !document.querySelector(OFFLINE_DIALOG));
        expect(trigger).toBeFocused();
    });
}

test("Offline Lost waits for the queue and submits one note with the saved reason", async () => {
    const { crm, calls, accepted, companies } = await openLead();
    await degrade(crm);
    expect(LOST_BUTTON).toHaveAttribute("data-crm-offline-action", "lost");
    await contains(LOST_BUTTON).click();
    const form = queryOne(`${OFFLINE_DIALOG} form`);
    const modal = form.closest("[role=dialog]");
    expect(document.getElementById(modal.getAttribute("aria-labelledby"))).toHaveText("Lost Lead");
    for (const [selector, text] of [
        [OFFLINE_REASON, "Lost Reason"],
        [OFFLINE_NOTE, "Closing Note"],
    ]) {
        const field = queryOne(selector);
        expect(field.labels[0]).toHaveText(text);
        expect(field).toHaveAttribute("data-available-offline");
    }
    expect([...queryOne(OFFLINE_REASON).options].map(({ text }) => text)).toEqual([
        "Select a Lost Reason...",
        "Budget",
        "Timing",
    ]);
    expect(queryOne(OFFLINE_APPLY).form).toBe(form);
    expect(OFFLINE_APPLY).toHaveAttribute("data-crm-offline-action", "lost");
    expect(OFFLINE_CANCEL).toHaveAttribute("data-crm-offline-action", "recovery");
    await contains(OFFLINE_REASON).select("6");
    await contains(OFFLINE_NOTE).focus();
    expect(OFFLINE_NOTE).toBeFocused();
    await contains(OFFLINE_NOTE).fill("Price < limit\nNo budget & no sponsor");
    await contains(OFFLINE_APPLY).click();
    form.requestSubmit();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
        url: "/crm/offline/lost",
        intake: "offline",
        params: {
            lead_ids: [LEAD],
            lost_reason_id: 6,
            lost_feedback: "<p>Price &lt; limit<br>No budget &amp; no sponsor</p>",
            context: {
                ...FORM_CONTEXT,
                ...SUBJECT_CONTEXT,
                allowed_company_ids: companies,
                screen_lead: "Renewal",
            },
        },
    });
    expect(form).toHaveAttribute("aria-busy", "true");
    expect(OFFLINE_CANCEL).not.toBeEnabled();
    expect(".o_crm_offline_status_text").not.toHaveText(/1 change waiting to send/);
    crm.state.entries = [
        {
            key: "lost-entry",
            state: "pending",
            value: { kind: "lost", request: calls[0] },
        },
    ];
    accepted.resolve({ queued: true });
    await waitUntil(() => !document.querySelector(OFFLINE_DIALOG));
    expect(".o_crm_offline_status_text").toHaveText(/1 change waiting to send/);
});

test("Offline Lost keeps both inputs when the queue refuses the change", async () => {
    const { crm, calls, accepted } = await openLead();
    await degrade(crm);
    await contains(LOST_BUTTON).click();
    await contains(OFFLINE_REASON).select("7");
    await contains(OFFLINE_NOTE).fill(NOTE);
    await contains(OFFLINE_APPLY).click();
    accepted.resolve(ACCESS_REFUSAL);
    const alert = await waitFor(`${OFFLINE_DIALOG} [role=alert]`);
    expect(alert).toHaveText("This lead is no longer available to you.");
    expect(OFFLINE_REASON).toHaveValue("7");
    expect(OFFLINE_NOTE).toHaveValue(NOTE);
    expect(OFFLINE_APPLY).toBeEnabled();
    await contains(OFFLINE_CANCEL).click();
    expect(OFFLINE_DIALOG).toHaveCount(0);
    expect(calls).toHaveLength(1);
});

test("Offline Lost cancels without a write and accepts blank inputs", async () => {
    const { crm, calls, accepted } = await openLead();
    await degrade(crm);
    await contains(LOST_BUTTON).click();
    await contains(OFFLINE_CANCEL).click();
    expect(OFFLINE_DIALOG).toHaveCount(0);
    expect(calls).toEqual([]);
    await contains(LOST_BUTTON).click();
    await contains(OFFLINE_NOTE).fill("   ");
    await contains(OFFLINE_APPLY).click();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
        url: "/crm/offline/lost",
        params: { lead_ids: [LEAD], lost_reason_id: false, lost_feedback: false },
    });
    accepted.resolve({ applied: true, result: false });
    await waitUntil(() => !document.querySelector(OFFLINE_DIALOG));
});

for (const [label, setup, reason] of [
    ["saved reasons are missing", { reasons: false }, "Not saved on this device."],
    ["the guard is not ready", { ready: false }, "The server can't receive offline changes yet."],
]) {
    test(`Offline Lost stays unavailable when ${label}`, async () => {
        const { crm, calls } = await openLead(setup);
        await degrade(crm, setup);
        expect(LOST_BUTTON).not.toHaveAttribute("data-available-offline");
        await contains("button:contains(Why are some actions unavailable?)").click();
        expect(".o_crm_offline_status_reasons").toHaveText(
            new RegExp(reason.replace(/[.?]/g, "\\$&"))
        );
        expect(OFFLINE_DIALOG).toHaveCount(0);
        expect(WIZARD).toHaveCount(0);
        expect(calls).toEqual([]);
    });
}

test("Offline Lost rejects a reason that is no longer saved", async () => {
    const { crm, calls } = await openLead();
    await degrade(crm);
    await contains(LOST_BUTTON).click();
    await contains(OFFLINE_REASON).select("6");
    crm.state.lists = {};
    await contains(OFFLINE_APPLY).click();
    expect(`${OFFLINE_DIALOG} [role=alert]`).toHaveText("Not saved on this device.");
    expect(calls).toEqual([]);
    await contains(OFFLINE_CANCEL).click();
});

test("An unavailable lead does not offer Lost", async () => {
    const { crm, calls } = await openLead();
    await degrade(crm);
    crm.state.revokedLeadIds = new Set([LEAD]);
    await animationFrame();
    expect(".o_crm_offline_helper").toHaveText(/This lead is no longer available to you\./);
    expect(LOST_BUTTON).toHaveCount(0);
    expect(OFFLINE_DIALOG).toHaveCount(0);
    expect(calls).toEqual([]);
});

test("Offline Lost does not submit after its owner ends", async () => {
    const { crm, calls } = await openLead();
    await degrade(crm);
    await contains(LOST_BUTTON).click();
    await contains(OFFLINE_REASON).select("6");
    crm.state.ownerActive = false;
    await animationFrame();
    queryOne(`${OFFLINE_DIALOG} form`).requestSubmit();
    await animationFrame();
    expect(calls).toEqual([]);
    expect(".o_crm_offline_status_text").toHaveText(/Sign in again to send your changes/);
    await contains(OFFLINE_CANCEL).click();
});

for (const [outcome, answer] of [
    ["applies", { applied: true, result: false }],
    ["queues", { queued: true }],
    ["refuses", ACCESS_REFUSAL],
]) {
    test.tags("mobile");
    test(`The mobile Lost wizard ${outcome} one intent from its unsaved values`, async () => {
        const { calls, accepted, companies } = await openLead({ phone: true });
        await contains(LOST_BUTTON).click();
        await editWizard();
        await contains(WIZARD_APPLY).click();
        await waitUntil(() => calls.length >= 2);
        expect(calls).toHaveLength(2);
        expect(calls[0]).toMatchObject({
            route: "/web/action/load",
            params: {
                context: {
                    active_model: "crm.lead",
                    active_id: LEAD,
                    active_ids: [LEAD],
                },
            },
        });
        expect(calls[1]).toMatchObject({
            url: "/crm/offline/lost",
            params: {
                lead_ids: [LEAD],
                lost_reason_id: 6,
                context: {
                    ...SUBJECT_CONTEXT,
                    sales_channel: "renewals",
                    allowed_company_ids: companies,
                    screen_lead: "Renewal",
                    button_source: "wizard",
                },
            },
        });
        expect(calls[1].params.lost_feedback).toMatch(new RegExp(`>${NOTE}<`));
        expect(WIZARD).toHaveCount(1);
        accepted.resolve(answer);
        if (answer.refused) {
            const notice = await waitFor(
                ".o_notification_content:contains(This lead is no longer available to you.)"
            );
            expect(notice).toHaveText("This lead is no longer available to you.");
            expect(WIZARD).toHaveCount(1);
            expect(WIZARD_REASON).toHaveClass("active");
            expect(WIZARD_NOTE).toHaveText(NOTE);
            await contains(WIZARD_CANCEL).click();
        } else {
            await waitUntil(() => !document.querySelector(WIZARD));
        }
        expect(WIZARD).toHaveCount(0);
        expect(calls).toHaveLength(2);
    });
}

test("Canceling the mobile Lost wizard sends no write", async () => {
    const { calls } = await openLead({ phone: true });
    await contains(LOST_BUTTON).click();
    await editWizard();
    await contains(WIZARD_CANCEL).click();
    expect(WIZARD).toHaveCount(0);
    expect(calls.map(({ route }) => route)).toEqual(["/web/action/load"]);
});

for (const [label, setup] of [
    ["desktop", {}],
    ["an unready phone", { phone: true, ready: false }],
    ["a single list selection on a phone", { phone: true, list: true }],
]) {
    test(`The Lost wizard saves and applies on ${label} without an envelope`, async () => {
        const { calls } = await openLead(setup);
        if (setup.list) {
            await selectLeadInList();
            await listLost().click();
        } else {
            await contains(LOST_BUTTON).click();
        }
        await editWizard();
        await contains(WIZARD_APPLY).click();
        await waitUntil(() => !document.querySelector(WIZARD));
        expect(calls.map(({ route }) => route)).toEqual([
            "/web/action/load",
            "/web/dataset/call_kw/crm.lead.lost/web_save",
            "/web/dataset/call_button/crm.lead.lost/action_lost_reason_apply",
        ]);
        const [, save, apply] = calls;
        expect(save.params.args[0]).toEqual([]);
        expect(save.params.args[1]).toMatchObject({ lost_reason_id: 6 });
        expect(save.params.args[1].lost_feedback).toMatch(new RegExp(`>${NOTE}<`));
        expect(save.params.kwargs.context.default_lead_ids).toEqual([LEAD]);
        expect(apply.params.args[0]).toEqual([1]);
        expect(apply.params.kwargs.context).toMatchObject({
            active_model: "crm.lead",
            active_ids: [LEAD],
            button_source: "wizard",
        });
        expect(save.params.offline).toBe(undefined);
        expect(apply.params.offline).toBe(undefined);
        expect(setup.list ? ".o_list_view" : ".o_form_view").toHaveCount(1);
    });
}

test("A list Lost wizard cannot apply after the connection drops", async () => {
    const { crm, calls } = await openLead({ phone: true, list: true });
    await selectLeadInList();
    await listLost().click();
    await editWizard();
    await degrade(crm);
    queryOne(WIZARD_APPLY).click();
    await animationFrame();
    expect(WIZARD).toHaveCount(1);
    await contains(
        ".o_dialog .modal-header button.btn-close, .o_dialog .modal-header button[data-icon=arrow_back]"
    ).click();
    await contains("button:contains(Why are some actions unavailable?)").click();
    expect(".o_crm_offline_status_reasons").toHaveText(
        /Change this from the lead while you're offline\./
    );
    expect(calls.map(({ route }) => route)).toEqual(["/web/action/load"]);
});
