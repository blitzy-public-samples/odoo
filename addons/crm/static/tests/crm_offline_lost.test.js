import { crmModels } from "@crm/../tests/crm_test_helpers";
import { CrmLostOfflineDialog } from "@crm/offline/crm_lost_offline_dialog";
import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { CrmOfflineReview } from "@crm/offline/crm_offline_review";
import {
    after,
    animationFrame,
    before,
    expect,
    globals,
    press,
    queryFirst,
    queryOne,
    test,
    waitFor,
    waitUntil,
} from "@odoo/hoot";
import { makeErrorFromResponse } from "@web/core/network/rpc";
import { getOfflineJournal } from "@web/core/offline/offline_scope";
import { user } from "@web/core/user";
import { session } from "@web/session";
import {
    MockServer,
    allowTranslations,
    contains,
    defineActions,
    defineModels,
    fields,
    getService,
    isSmall,
    mockOffline,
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
const LEAD_HEADING = ".o_form_view .oe_title h1";
const ACTIONS = ".o_cp_action_menus button.dropdown-toggle";
const OVERFLOW_LOST = `.o-dropdown--menu button[name="${LOST_ACTION}"]`;
const OFFLINE_DIALOG = ".o_crm_lost_offline_dialog";
const OFFLINE_REASON = `${OFFLINE_DIALOG} select[name=lost_reason_id]`;
const OFFLINE_NOTE = `${OFFLINE_DIALOG} textarea[name=lost_feedback]`;
const OFFLINE_APPLY = `${OFFLINE_DIALOG} button[type=submit]`;
const OFFLINE_CANCEL = `${OFFLINE_DIALOG} button:contains(Cancel)`;
const OFFLINE_CLOSE = `${OFFLINE_DIALOG} .modal-header button[aria-label=Close]`;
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
    _views = {
        form: `
            <form js_class="crm_form">
                <header><button name="${LOST_ACTION}" string="Lost" type="action" data-hotkey="l"
                                context="{'screen_lead': name}" invisible="won_status != 'pending' or not active"/>
                    <button name="action_set_won_rainbowman" string="Won" type="object"
                            context="{'screen_lead': name}" invisible="won_status == 'won' or type == 'lead' or not active"/>
                    <button name="action_restore" string="Restore" type="object"
                            context="{'screen_lead': name}" invisible="won_status != 'lost'"/>
                </header>
                <div class="oe_title"><h1><field name="name"/></h1></div>
                <field name="active" invisible="1"/>
                <field name="type" invisible="1"/>
                <field name="won_status" invisible="1"/>
            </form>`,
        list: `
            <list js_class="crm_list">
                <header><button name="${LOST_ACTION}" type="action" string="Mark Lost"/></header>
                <field name="name"/>
            </list>`,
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

onRpc("/web/webclient/load_menus", async function (request) {
    const ownerHeader = "X-Odoo-Menu-Owner";
    if (request.headers.get(ownerHeader) !== "1") {
        return;
    }
    const { db, userId } = MockServer.state;
    return Response.json(await this.loadMenus(), {
        headers: { [ownerHeader]: JSON.stringify([db, userId]) },
    });
});

function isolateOfflineStorage() {
    const crypto = Reflect.get(globals, "crypto", window);
    const factory = Reflect.get(globals, "indexedDB", window);
    const open = factory.open.bind(factory);
    const prefix = `hoot-crm-lost-${crypto.randomUUID()}-`;
    const databases = new Set();
    const connections = new Set();
    const pendingStorage = new Set();
    function trackStorageWork(target, ...events) {
        const { promise, resolve } = Promise.withResolvers();
        pendingStorage.add(promise);
        const finish = () => {
            pendingStorage.delete(promise);
            resolve();
        };
        for (const event of events) {
            target.addEventListener(event, finish, { once: true });
        }
    }
    patchWithCleanup(window, {
        get crypto() {
            return crypto;
        },
    });
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (!["offline_queue", "crm_offline"].includes(name)) {
                return open(name, ...args);
            }
            const scopedName = prefix + name;
            databases.add(scopedName);
            const request = open(scopedName, ...args);
            request.addEventListener(
                "success",
                () => {
                    const connection = request.result;
                    connections.add(connection);
                    const transaction = connection.transaction.bind(connection);
                    connection.transaction = (...args) => {
                        const tx = transaction(...args);
                        trackStorageWork(tx, "complete", "abort");
                        return tx;
                    };
                },
                { once: true }
            );
            trackStorageWork(request, "success", "error");
            return request;
        },
    });
    after(async () => {
        while (pendingStorage.size) {
            await Promise.all(pendingStorage);
        }
        for (const connection of connections) {
            connection.close();
        }
        await Promise.all(
            [...databases].map(
                (name) =>
                    new Promise((resolve, reject) => {
                        const request = factory.deleteDatabase(name);
                        request.onsuccess = resolve;
                        request.onerror = () => reject(request.error);
                        request.onblocked = () => reject(new Error("Test database still open"));
                    })
            )
        );
    });
}

before(isolateOfflineStorage);

async function openLead({
    phone = false,
    ready = true,
    list = false,
    wizardSaveReply,
    wizardApplyReply = false,
    lost = false,
    overflow = false,
    lostRead,
} = {}) {
    const checkReadiness = phone && !ready;
    let usePhoneMode = checkReadiness;
    if (overflow) {
        patchWithCleanup(Lead._toolbar, {
            action: [{ id: LOST_ACTION, name: "Mark Lost", type: "ir.actions.act_window" }],
        });
        patchWithCleanup(Lead._views, {
            form: Lead._views.form.replace(
                "<header>",
                `<header>
                <button name="first_action" string="Other Action" type="object"/>`
            ),
        });
    }
    const calls = [];
    const readinessChecks = [];
    const submissions = [];
    const registryHash = checkReadiness ? session.registry_hash : "lost-dialog-registry";
    const readiness = {
        ready,
        v: 1,
        registry_hash: registryHash,
        unsafe_paths: [],
        onchange_fields: [],
        wrap_key: "12".repeat(32),
        access_signature: "a1".repeat(32),
    };
    if (checkReadiness) {
        onRpc("/web/session/get_session_info", () => ({
            db: session.db,
            uid: serverState.userId,
            is_internal_user: true,
            registry_hash: registryHash,
            user_companies: {
                current_company: serverState.companies[0].id,
                allowed_companies: Object.fromEntries(
                    serverState.companies.map((company) => [company.id, company])
                ),
            },
        }));
    }
    allowTranslations();
    mockService("crm_offline", {
        isPhoneOrApp: () => usePhoneMode,
        get ownerActive() {
            return checkReadiness ? super.ownerActive : this.state.ownerActive;
        },
        getStore() {
            return checkReadiness ? super.getStore() : null;
        },
    });
    let cut = false;
    const interruptedReads = [];
    function onLostRead() {
        if (cut) {
            interruptedReads.push(lostRead);
            return new Response("", { status: 502 });
        }
    }
    onRpc("/crm/offline/ready", () => {
        if (checkReadiness) {
            readinessChecks.push(readiness.ready);
        } else {
            calls.push({ route: "/crm/offline/ready" });
        }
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
        return wizardSaveReply;
    });
    onRpc(applyRoute, async (request) => {
        calls.push({ route: applyRoute, params: (await request.json()).params });
        return wizardApplyReply;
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
    const ownerHeader = "X-Odoo-Menu-Owner";
    onRpc("/web/webclient/load_menus", async (request) => {
        if (request.headers.get(ownerHeader) === "1") {
            return Response.json(await MockServer.current.loadMenus(), {
                headers: { [ownerHeader]: JSON.stringify([session.db, user.userId]) },
            });
        }
    });

    await mountWebClient();
    const crm = getService("crm_offline");
    await crm.initialization;
    usePhoneMode = phone;
    const accepted = Promise.withResolvers();
    after(() => accepted.resolve(ACCESS_REFUSAL));
    if (checkReadiness) {
        expect(readinessChecks).toEqual([false]);
        expect(crm.ownerActive).toBe(true);
        expect(crm.offline.getKeyedReadiness(CRM_OFFLINE_HANDLER)).toBe(null);
        patchWithCleanup(crm.offline, {
            async submit(name, op) {
                const answer = await super.submit(name, op);
                submissions.push({ name, kind: op.kind, ineligible: answer.ineligible });
                return answer;
            },
        });
    } else {
        patchWithCleanup(crm.offline, {
            getKeyedReadiness: () => readiness,
            getKeyedIntakeReadiness: (_name, degraded) =>
                degraded ? crm.getOfflineIntake() : readiness,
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
        crm.checkedCompanies = true;
        crm.secureContext = true;
        crm.strictDurability = true;
        Object.assign(crm.state, {
            ownerActive: true,
            awaitingScope: false,
            availability: true,
            keyAvailable: true,
            intakeReadiness: {
                ...readiness,
                owner: crm.owner,
                registryHash,
                companyIds: [...crm.companySelection],
            },
        });
    }
    if (lost) {
        MockServer.env["crm.lead"].write([LEAD], { active: false, won_status: "lost" });
    }
    await getService("action").doAction(list ? 71 : 70);
    return {
        crm,
        readiness,
        calls,
        submissions,
        accepted,
        companies: [...crm.companySelection],
        interruptedReads,
        cutWizardRead: () => {
            cut = true;
        },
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

async function showPendingLost(crm, request) {
    const revision = crm.offline.keyedRevision() + 1;
    patchWithCleanup(crm.offline, {
        keyedProjection: async () => ({
            reset: true,
            revision,
            entries: [
                {
                    key: "lost-entry",
                    name: CRM_OFFLINE_HANDLER,
                    seq: 1,
                    state: "pending",
                    route: crmOfflineOperations.project({ kind: "lost", request }),
                },
            ],
        }),
    });
    crm.offline.keyedRevision.set(revision);
    await crm.refreshEntries(revision);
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

async function openListLost() {
    const row = ".o_data_row";
    if (isSmall()) {
        const { drop } = await contains(row).drag();
        await drop();
        await contains(".o_cp_action_menus [aria-label='Actions menu']").click();
    } else {
        await contains(`${row} .o_list_record_selector input`).click();
    }
    const direct = `button[name='${LOST_ACTION}']:text('Mark Lost')`;
    if (queryFirst(direct)) {
        await contains(direct).click();
    } else {
        if (!isSmall()) {
            await contains(
                ".o_selection_container .o_cp_action_menus button[data-hotkey=u]"
            ).click();
        }
        await contains(".o-dropdown--menu .o_menu_item:contains(Mark Lost)").click();
    }
}

for (const [label, method, lost, updates, result] of [
    [
        "Won",
        "action_set_won_rainbowman",
        false,
        { won_status: "won" },
        {
            type: "ir.actions.act_window_close",
            effect: { type: "rainbow_man", message: "Opportunity won", fadeout: "no" },
        },
    ],
    ["Restore", "action_restore", true, { active: true, won_status: "pending" }, false],
]) {
    for (const loseReply of [false, true]) {
        test.tags("desktop");
        test(`Desktop ${label} ${
            loseReply
                ? "warns without queueing if its reply is lost"
                : "keeps the native request and result"
        }`, async () => {
            const route = `/web/dataset/call_button/crm.lead/${method}`;
            const callsToButton = [];
            onRpc(route, async (request) => {
                callsToButton.push((await request.json()).params);
                MockServer.env["crm.lead"].write([LEAD], updates);
                return loseReply ? new Response(null, { status: 502 }) : result;
            });
            const { crm, calls } = await openLead({ lost });
            patchWithCleanup(crm.offline, {
                scheduleORM() {
                    expect.step("legacy queue used");
                },
            });
            const button = `.o_statusbar_buttons button[name="${method}"]`;
            await contains(button).click();
            if (loseReply) {
                const warning = await waitFor(
                    ".o_notification_content:contains(It was not queued)"
                );
                expect(warning).toHaveText(
                    "The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online."
                );
                expect(".o_reward").toHaveCount(0);
            } else {
                await waitUntil(() => !document.querySelector(button));
                if (!lost) {
                    expect(await waitFor(".o_reward")).toHaveText("Opportunity won");
                }
                expect(".o_notification_content").toHaveCount(0);
            }
            expect(callsToButton).toHaveLength(1);
            expect(callsToButton[0]).toMatchObject({
                model: "crm.lead",
                method,
                args: [[LEAD]],
                kwargs: { context: { ...FORM_CONTEXT, screen_lead: "Renewal" } },
            });
            expect(callsToButton[0].offline).toBe(undefined);
            expect(calls).toEqual([]);
            expect.verifySteps([]);
        });
    }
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
        const opener = queryOne(trigger);
        const modal = queryOne(OFFLINE_DIALOG).closest("[role=dialog]");
        expect(modal).toHaveAttribute("aria-modal", "true");
        expect(Boolean(opener.closest("[inert]"))).toBe(true);
        for (const selector of [OFFLINE_REASON, OFFLINE_NOTE]) {
            const input = queryOne(selector);
            expect(input).toBeEnabled();
            expect(input.closest('[aria-disabled="true"], [inert], [aria-hidden="true"]')).toBe(
                null
            );
        }
        expect(`${OFFLINE_DIALOG} main`).not.toHaveAttribute("aria-describedby");
        await contains(OFFLINE_REASON).select("6");
        await contains(OFFLINE_NOTE).fill(NOTE);
        await contains(OFFLINE_CANCEL).click();
        expect(OFFLINE_DIALOG).toHaveCount(0);
        expect(opener.closest("[inert]")).toBe(null);
        expect(trigger).toBeFocused();
        await contains(trigger).click();
        await contains(choice).click();
        await press("Escape");
        await waitUntil(() => !document.querySelector(OFFLINE_DIALOG));
        expect(trigger).toBeFocused();
        expect(calls).toEqual([]);
    });
}

test.tags("mobile");
test("Offline Lost keeps focus on the lead heading when pending work disables More", async () => {
    const setOffline = mockOffline();
    const { crm, calls, accepted } = await openLead({ phone: true, overflow: true });
    await degrade(crm);
    await setOffline(true);
    expect(MORE).toBeEnabled();
    await contains(MORE).click();
    await contains(OVERFLOW_LOST).click();
    await contains(OFFLINE_NOTE).fill(NOTE);
    await contains(OFFLINE_APPLY).click();
    await waitUntil(() => calls.length === 1);
    accepted.resolve({ queued: true });
    await waitUntil(() => !document.querySelector(OFFLINE_DIALOG));
    expect(LEAD_HEADING).toBeFocused();
    await showPendingLost(crm, calls[0]);
    await waitFor(".o_crm_offline_status_text:contains(1 change waiting to send)");
    await waitUntil(() => queryOne(MORE).disabled);
    expect(LEAD_HEADING).toBeFocused();
});

for (const [stage, lostRead, trigger, choice, reasons = true] of [
    ["loading the action from More", "/web/action/load", MORE, OVERFLOW_LOST],
    [
        "loading the action from Actions",
        "/web/action/load",
        ACTIONS,
        ".o-dropdown--menu .o_menu_item:contains(Mark Lost)",
    ],
    [
        "loading warmed wizard defaults",
        "/web/dataset/call_kw/crm.lead.lost/onchange",
        MORE,
        OVERFLOW_LOST,
    ],
    [
        "loading warmed wizard reasons",
        "/web/dataset/call_kw/crm.lost.reason/name_search",
        MORE,
        OVERFLOW_LOST,
    ],
    ["loading the action without saved reasons", "/web/action/load", MORE, OVERFLOW_LOST, false],
]) {
    test.tags("mobile");
    test(`The Lost opening handoff handles connection loss while ${stage}`, async () => {
        const warmFirst = lostRead !== "/web/action/load";
        const { crm, calls, accepted, cutWizardRead, interruptedReads } = await openLead({
            phone: true,
            overflow: true,
            lostRead,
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
            params: {
                lead_ids: [LEAD],
                lost_reason_id: 6,
                lost_feedback: `<div data-oe-version="2.0">${NOTE}</div>`,
            },
        });
        if (trigger === MORE) {
            expect(calls[1].params.context.screen_lead).toBe("Renewal");
        }
        accepted.resolve({ queued: true });
        await waitUntil(() => !document.querySelector(OFFLINE_DIALOG));
        expect(LEAD_HEADING).toBeFocused();
    });
}

test("Offline Lost waits for the queue and submits one note with the saved reason", async () => {
    const { crm, calls, accepted, companies } = await openLead();
    await degrade(crm);
    expect(LOST_BUTTON).toHaveAttribute("data-crm-offline-action", "lost");
    await contains(LOST_BUTTON).click();
    const form = queryOne(`${OFFLINE_DIALOG} form`);
    const modal = form.closest("[role=dialog]");
    const opener = queryOne(LOST_BUTTON);
    expect(modal).toHaveAttribute("aria-modal", "true");
    expect(document.getElementById(modal.getAttribute("aria-labelledby"))).toHaveText("Lost Lead");
    expect(Boolean(opener.closest("[inert]"))).toBe(true);
    expect(modal.closest("[inert]")).toBe(null);
    opener.focus();
    expect(modal.contains(document.activeElement)).toBe(true);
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
    const note = "Price < limit\nNo budget & no sponsor for \"Plan A\", 'Plan B' or `Plan C`";
    await contains(OFFLINE_NOTE).fill(note, { instantly: true });
    await contains(OFFLINE_APPLY).click();
    form.requestSubmit();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
        url: "/crm/offline/lost",
        intake: "offline",
        params: {
            lead_ids: [LEAD],
            lost_reason_id: 6,
            lost_feedback:
                '<div data-oe-version="2.0">Price &lt; limit</div>' +
                "<div>No budget &amp; no sponsor for &quot;Plan A&quot;, &#x27;Plan B&#x27; or &#x60;Plan C&#x60;</div>",
            context: {
                ...FORM_CONTEXT,
                ...SUBJECT_CONTEXT,
                allowed_company_ids: companies,
                screen_lead: "Renewal",
            },
        },
    });
    const review = crmOfflineOperations.describe({
        state: "rejected",
        value: { kind: "lost", request: calls[0] },
    });
    expect(review.input.lostFeedbackText).toBe(note);
    expect(form).toHaveAttribute("aria-busy", "true");
    expect(OFFLINE_CANCEL).not.toBeEnabled();
    expect(".o_crm_offline_status_text").not.toHaveText(/1 change waiting to send/);
    await showPendingLost(crm, calls[0]);
    accepted.resolve({ queued: true });
    await waitUntil(() => !document.querySelector(OFFLINE_DIALOG));
    expect(".o_crm_offline_status_text").toHaveText(/1 change waiting to send/);
    expect(LEAD_HEADING).toBeFocused();
});

const stackedLost = {
    component: CrmLostOfflineDialog,
    props: { leadId: LEAD, context: {} },
    content: OFFLINE_DIALOG,
    focus: "textarea",
};
const stackedReview = {
    component: CrmOfflineReview,
    props: { dialog: true },
    content: ".o_dialog .o_crm_offline_review",
    focus: ".modal-footer button",
};
for (const [label, lowerDialog, upperDialog] of [
    ["Offline Lost", stackedLost, stackedLost],
    ["Lost under Review", stackedLost, stackedReview],
    ["Review under Lost", stackedReview, stackedLost],
]) {
    for (const closeUpperFirst of [true, false]) {
        test(`${label} preserves modal isolation when the ${
            closeUpperFirst ? "upper" : "lower"
        } dialog closes first`, async () => {
            const { crm, calls } = await openLead();
            await degrade(crm);
            const actionManager = queryOne(".o_action_manager");
            const alreadyInert = document.createElement("div");
            alreadyInert.setAttribute("inert", "inert");
            actionManager.after(alreadyInert);
            after(() => alreadyInert.remove());

            const dialogService = getService("dialog");
            const removeLower = dialogService.add(lowerDialog.component, lowerDialog.props);
            const lower = (await waitFor(lowerDialog.content)).closest("[role=dialog]");
            const lowerFocus = lower.querySelector(lowerDialog.focus);
            lowerFocus.focus();
            const removeUpper = dialogService.add(upperDialog.component, upperDialog.props);
            const upper = await waitUntil(() =>
                [...document.querySelectorAll(upperDialog.content)]
                    .map((content) => content.closest("[role=dialog]"))
                    .find((modal) => modal !== lower)
            );
            expect(lower).not.toHaveAttribute("aria-modal");
            expect(Boolean(lower.closest("[inert]"))).toBe(true);
            expect(upper).toHaveAttribute("aria-modal", "true");
            expect(upper.closest("[inert]")).toBe(null);
            expect(upper.contains(document.activeElement)).toBe(true);
            expect(actionManager).toHaveAttribute("inert");

            const isolationChanges = [];
            const observer = new MutationObserver((records) => isolationChanges.push(...records));
            observer.observe(actionManager, { attributeFilter: ["inert"] });
            after(() => observer.disconnect());
            if (closeUpperFirst) {
                await press("Escape");
                await waitUntil(() => !upper.isConnected);
                expect(lower).toHaveAttribute("aria-modal", "true");
                expect(lowerFocus).toBeFocused();
            } else {
                await removeLower();
                await waitUntil(() => !lower.isConnected);
                expect(upper).toHaveAttribute("aria-modal", "true");
                expect(upper.contains(document.activeElement)).toBe(true);
            }
            expect(actionManager).toHaveAttribute("inert");
            expect(isolationChanges.concat(observer.takeRecords())).toHaveLength(0);
            observer.disconnect();
            expect(alreadyInert).toHaveAttribute("inert", "inert");
            await (closeUpperFirst ? removeLower : removeUpper)();
            await waitUntil(() => !lower.isConnected && !upper.isConnected);
            expect(actionManager).not.toHaveAttribute("inert");
            expect(alreadyInert).toHaveAttribute("inert", "inert");
            expect(calls).toEqual([]);
        });
    }
}

test("Offline Lost keeps both inputs when the queue refuses the change", async () => {
    const { crm, calls, accepted } = await openLead();
    await degrade(crm);
    await contains(LOST_BUTTON).click();
    await contains(OFFLINE_REASON).select("7");
    await contains(OFFLINE_NOTE).fill(NOTE);
    await contains(OFFLINE_APPLY).click();
    await waitUntil(() => calls.length === 1);
    expect(OFFLINE_CLOSE).not.toBeEnabled();
    expect(OFFLINE_CANCEL).not.toBeEnabled();
    queryOne(OFFLINE_CLOSE).click();
    queryOne(OFFLINE_CANCEL).click();
    await animationFrame();
    expect(OFFLINE_DIALOG).toHaveCount(1);
    const events = await press("Escape");
    expect(events.get("keydown")?.defaultPrevented).toBe(true);
    await animationFrame();
    expect(OFFLINE_DIALOG).toHaveCount(1);

    accepted.resolve(ACCESS_REFUSAL);
    const alert = await waitFor(`${OFFLINE_DIALOG} [role=alert]`);
    expect(alert).toHaveText("This lead is no longer available to you.");
    expect(OFFLINE_REASON).toHaveValue("7");
    expect(OFFLINE_NOTE).toHaveValue(NOTE);
    expect(OFFLINE_APPLY).toBeEnabled();
    expect(OFFLINE_CANCEL).toBeEnabled();
    expect(OFFLINE_CLOSE).toBeEnabled();
    await contains(OFFLINE_CANCEL).click();
    expect(OFFLINE_DIALOG).toHaveCount(0);
    expect(calls).toHaveLength(1);
});

test.tags("mobile");
test("Offline Lost uses the dialog direction for an empty note and auto direction for mixed text", async () => {
    const { crm } = await openLead({ phone: true });
    await degrade(crm);
    await contains(LOST_BUTTON).click();
    const note = await waitFor(OFFLINE_NOTE);
    note.closest("[role=dialog]").dir = "rtl";
    expect(note).not.toHaveAttribute("dir");
    expect(note).toHaveStyle({ direction: "rtl", textAlign: "start" });
    expect(getComputedStyle(note, "::placeholder").textAlign).toBe("start");
    for (const [value, dir, expected] of [
        ["   ", undefined, "rtl"],
        ["تغيّرت Budget", "auto", "rtl"],
        ["Budget تغيّرت", "auto", "ltr"],
        ["", undefined, "rtl"],
    ]) {
        await contains(OFFLINE_NOTE).edit(value);
        expect(note).toHaveValue(value);
        if (dir) {
            expect(note).toHaveAttribute("dir", dir);
        } else {
            expect(note).not.toHaveAttribute("dir");
        }
        expect(note).toHaveStyle({ direction: expected });
    }
    await contains(OFFLINE_CANCEL).click();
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
        params: {
            lead_ids: [LEAD],
            lost_reason_id: false,
            lost_feedback: '<div data-oe-version="2.0">&nbsp; &nbsp;</div>',
        },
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

for (const [name, invalidate, notice] of [
    [
        "Offline Lost does not submit after its owner ends",
        (crm) => crm.onOwnerEnded(crm.owner, "session_expired"),
        [".o_crm_offline_status_text", /Sign in again to send your changes/],
    ],
    [
        "Offline Lost discards its open draft when access to the lead is revoked",
        (crm) => crm.invalidateReads([LEAD]),
        [".o_crm_offline_helper", /This lead is no longer available to you\./],
    ],
    [
        "Offline Lost discards its open draft when the company selection changes",
        (crm, companies) => {
            after(() => user.updateContext({ allowed_company_ids: companies }));
            user.updateContext({ allowed_company_ids: [Math.max(...companies) + 1, ...companies] });
            crm.onCompaniesChanged();
        },
    ],
]) {
    test(name, async () => {
        const { crm, calls, companies } = await openLead();
        await degrade(crm);
        await contains(LOST_BUTTON).click();
        await contains(OFFLINE_REASON).select("6");
        await contains(OFFLINE_NOTE).fill(NOTE);
        const form = queryOne(`${OFFLINE_DIALOG} form`);
        invalidate(crm, companies);
        form.requestSubmit();
        await waitUntil(() => !document.querySelector(OFFLINE_DIALOG));
        expect(OFFLINE_NOTE).toHaveCount(0);
        expect(OFFLINE_REASON).toHaveCount(0);
        expect(".o_action_manager").not.toHaveAttribute("inert");
        expect(calls).toEqual([]);
        if (notice) {
            expect(notice[0]).toHaveText(notice[1]);
        }
    });
}

test("Offline Lost withholds a pending draft on revocation and ignores the late refusal", async () => {
    const { crm, calls, accepted } = await openLead();
    await degrade(crm);
    await contains(LOST_BUTTON).click();
    await contains(OFFLINE_NOTE).fill(NOTE);
    await contains(OFFLINE_APPLY).click();
    expect(calls).toHaveLength(1);
    crm.invalidateReads([LEAD]);
    await waitUntil(() => !document.querySelector(OFFLINE_DIALOG));
    expect(OFFLINE_NOTE).toHaveCount(0);
    accepted.resolve(ACCESS_REFUSAL);
    await animationFrame();
    expect(OFFLINE_DIALOG).toHaveCount(0);
    expect(calls).toHaveLength(1);
});

for (const [label, note] of [
    ["one line", "Fixture closing note"],
    ["multiple paragraphs", "First\nSecond\nThird"],
    ["blank paragraphs", "\n\nFirst\n\nSecond\n\n"],
    ["repeated spaces", "  First  middle   end  \n Second  "],
    ["angle brackets and ampersands", "<offer> & terms"],
    ["only spaces", "   "],
    ["only paragraph breaks", "\n\n"],
    ["no input", ""],
]) {
    test.tags("mobile");
    test(`Offline Lost matches the mounted wizard for ${label}`, async () => {
        const { crm, calls, accepted } = await openLead({ phone: true });
        await contains(LOST_BUTTON).click();
        await contains(WIZARD_NOTE).click();
        const editor = queryOne(WIZARD_NOTE);
        for (const char of note) {
            if (char === "\n") {
                editor.dispatchEvent(
                    new InputEvent("beforeinput", {
                        inputType: "insertParagraph",
                        bubbles: true,
                        cancelable: true,
                    })
                );
            } else {
                editor.ownerDocument.execCommand("insertText", false, char);
            }
        }
        await contains(WIZARD_APPLY).click();
        await waitUntil(() => calls.at(-1)?.url === "/crm/offline/lost");
        const online = calls.at(-1).params.lost_feedback;
        accepted.resolve({ queued: true });
        await waitUntil(() => !document.querySelector(WIZARD));

        await degrade(crm);
        await contains(LOST_BUTTON).click();
        if (note) {
            await contains(OFFLINE_NOTE).fill(note, { instantly: true });
        }
        await contains(OFFLINE_APPLY).click();
        expect(calls.at(-1)).toMatchObject({
            url: "/crm/offline/lost",
            intake: "offline",
            params: { lost_feedback: online },
        });
    });
}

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

async function expectUnreadyLostFallback(crm, submissions) {
    expect(submissions).toEqual([{ name: CRM_OFFLINE_HANDLER, kind: "lost", ineligible: true }]);
    const journal = await getOfflineJournal();
    expect(await journal.hasBacklog(crm.owner)).toBe(false);
}

for (const [label, setup] of [
    ["desktop", {}],
    ["an unready phone", { phone: true, ready: false }],
    ["a single list selection on a phone", { phone: true, list: true }],
]) {
    test(`The Lost wizard saves and applies on ${label} without an envelope`, async () => {
        const { crm, calls, submissions } = await openLead(setup);
        if (setup.ready === false) {
            patchWithCleanup(crm.offline, {
                scheduleORM() {
                    expect.step("legacy queue used");
                },
            });
        }
        if (setup.list) {
            await openListLost();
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
        if (setup.ready === false) {
            await expectUnreadyLostFallback(crm, submissions);
            expect.verifySteps([]);
        }
    });

    test(`The Lost wizard does not queue or apply after losing its save reply on ${label}`, async () => {
        const reply = Promise.withResolvers();
        after(() => reply.resolve(new Response(null, { status: 502 })));
        const { crm, calls, submissions } = await openLead({
            ...setup,
            wizardSaveReply: reply.promise,
        });
        patchWithCleanup(crm.offline, {
            scheduleORM() {
                expect.step("legacy queue used");
            },
        });
        if (setup.list) {
            await openListLost();
        } else {
            await contains(LOST_BUTTON).click();
        }
        await editWizard();
        await contains(WIZARD_APPLY).click();
        const save = await waitUntil(() => calls[1]);
        expect(save.route).toBe("/web/dataset/call_kw/crm.lead.lost/web_save");
        expect(save.params.args[0]).toEqual([]);
        expect(save.params.args[1]).toMatchObject({ lost_reason_id: 6 });
        expect(save.params.args[1].lost_feedback).toMatch(new RegExp(`>${NOTE}<`));
        expect(save.params.offline).toBe(undefined);
        expect(WIZARD).toHaveCount(1);

        reply.resolve(new Response(null, { status: 502 }));
        await waitFor(".o_notification_content:contains(It was not queued; check the lead)");
        expect(WIZARD).toHaveCount(1);
        expect(WIZARD_REASON).toHaveClass("active");
        expect(WIZARD_NOTE).toHaveText(NOTE);
        expect(calls.map(({ route }) => route)).toEqual([
            "/web/action/load",
            "/web/dataset/call_kw/crm.lead.lost/web_save",
        ]);
        if (setup.ready === false) {
            await expectUnreadyLostFallback(crm, submissions);
        }
        expect.verifySteps([]);
    });
}

for (const [label, setup] of [
    ["healthy desktop", {}],
    ["a list selection", { phone: true, list: true }],
]) {
    test(`The Lost wizard warns without queueing after losing its apply reply on ${label}`, async () => {
        const reply = Promise.withResolvers();
        after(() => reply.resolve(new Response(null, { status: 502 })));
        const { crm, calls } = await openLead({ ...setup, wizardApplyReply: reply.promise });
        patchWithCleanup(crm.offline, {
            scheduleORM() {
                expect.step("legacy queue used");
            },
        });
        if (setup.list) {
            await openListLost();
        } else {
            await contains(LOST_BUTTON).click();
        }
        await editWizard();
        await contains(WIZARD_APPLY).click();
        const apply = await waitUntil(() => calls[2]);
        expect(calls.map(({ route }) => route)).toEqual([
            "/web/action/load",
            "/web/dataset/call_kw/crm.lead.lost/web_save",
            "/web/dataset/call_button/crm.lead.lost/action_lost_reason_apply",
        ]);
        expect(apply.params).toMatchObject({
            model: "crm.lead.lost",
            method: "action_lost_reason_apply",
            args: [[1]],
            kwargs: {
                context: {
                    active_model: "crm.lead",
                    active_ids: [LEAD],
                    default_lead_ids: [LEAD],
                    button_source: "wizard",
                    ...(setup.list ? { active_domain: [] } : { active_id: LEAD }),
                },
            },
        });
        expect(apply.params.offline).toBe(undefined);
        expect(WIZARD).toHaveCount(1);
        reply.resolve(new Response(null, { status: 502 }));
        expect(
            await waitFor(".o_notification_content:contains(It was not queued; check the lead)")
        ).toHaveText(
            "The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online."
        );
        expect(WIZARD).toHaveCount(1);
        expect(WIZARD_REASON).toHaveClass("active");
        expect(WIZARD_NOTE).toHaveText(NOTE);
        expect(calls).toHaveLength(3);
        expect.verifySteps([]);
    });
}

test("A list Lost wizard cannot apply after the connection drops", async () => {
    let connectionLost = false;
    onRpc("/web/dataset/call_kw/crm.lead/web_search_read", () => {
        if (connectionLost) {
            return new Response("", { status: 502 });
        }
    });
    const { crm, calls } = await openLead({ phone: true, list: true });
    await openListLost();
    await editWizard();
    connectionLost = true;
    await degrade(crm);
    queryOne(WIZARD_APPLY).click();
    await animationFrame();
    expect(WIZARD).toHaveCount(1);
    await contains(
        ".o_dialog .modal-header button.btn-close, .o_dialog .modal-header button[data-icon=arrow_back]"
    ).click();
    expect(WIZARD).toHaveCount(0);
    await contains("button:contains(Why are some actions unavailable?)").click();
    expect(".o_crm_offline_status_reasons").toHaveText(
        /Change this from the lead while you're offline\./
    );
    expect(calls.map(({ route }) => route)).toEqual(["/web/action/load"]);
});
