import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import {
    CrmKanbanRecordQuickCreate,
    CrmQuickCreateModel,
} from "@crm/offline/crm_kanban_quick_create";
import { CrmKanbanRecord } from "@crm/offline/crm_kanban_record";
import { crmOfflineReasons } from "@crm/offline/crm_offline_reasons";
import { CrmKanbanRenderer } from "@crm/views/crm_kanban/crm_kanban_renderer";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import {
    after,
    animationFrame,
    before,
    expect,
    globals,
    mockTouch,
    press,
    queryAll,
    queryOne,
    test,
    waitFor,
    waitForNone,
    waitUntil,
} from "@odoo/hoot";
import {
    contains,
    defineActions,
    defineMenus,
    defineModels,
    destroyApp,
    fields,
    findComponent,
    getService,
    mockOffline,
    MockServer,
    mockService,
    models,
    mountWebClient,
    onRpc,
    patchWithCleanup,
    serverState,
    webModels,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { ConnectionLostError } from "@web/core/network/rpc";
import { RPCCache } from "@web/core/network/rpc_cache";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
import { getOfflineJournal } from "@web/core/offline/offline_scope";
import { user } from "@web/core/user";
import { KanbanQuickCreateController } from "@web/views/kanban/kanban_record_quick_create";

const LEAD = "crm.lead";
const READY = "/crm/offline/ready";
const SAVE = "/crm/offline/call_kw/crm.lead/web_save";
const PIPELINE = "crm.crm_lead_action_pipeline";
const HASH = "05500d71e084497829aa807e3caa2e7e9782ff702c15b2f57f87f2d64d049bd0";
const DEFAULTS = { default_type: "opportunity", default_name: "New project" };
const FORM = ".o_kanban_quick_create";
const ADD = `${FORM} .o_kanban_add`;
const PREVIEW = "button[data-crm-offline-action='pending_lead']";
const BACK = ".modal-footer button[data-crm-offline-action='recovery']";
const STAGE_BUTTON = ".modal fieldset button";
const CARD = `.o_kanban_record:has(${PREVIEW})`;
const BADGE = ".o_crm_offline_card_status";
const STATUS = ".o_crm_offline_status_text";

class Team extends models.Model {
    _name = "crm.team";
    name = fields.Char();
}

class CrmUser extends webModels.ResUsers {
    crm_team_ids = fields.Many2many({ relation: "crm.team" });
}

class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
    sequence = fields.Integer();
    is_won = fields.Boolean();
    team_ids = fields.Many2many({ relation: "crm.team" });
    _records = [
        { id: 1, name: "New" },
        { id: 2, name: "Qualified" },
    ];
}

class Lead extends models.Model {
    _name = LEAD;
    name = fields.Char({ required: true });
    city = fields.Char();
    email_from = fields.Char();
    phone = fields.Char();
    expected_revenue = fields.Monetary({ currency_field: "company_currency" });
    company_currency = fields.Many2one({ relation: "res.currency" });
    priority = fields.Selection({
        selection: [
            ["0", "Normal"],
            ["1", "High"],
        ],
    });
    stage_id = fields.Many2one({ relation: "crm.stage" });
    type = fields.Selection({ selection: [["opportunity", "Opportunity"]] });
    _records = [
        { id: 11, name: "First lead", stage_id: 1 },
        { id: 12, name: "Second lead", stage_id: 1 },
        { id: 21, name: "Qualified lead", stage_id: 2 },
    ];
    _views = {
        kanban: `
            <kanban js_class="crm_kanban" default_group_by="stage_id" default_order="priority desc, id desc" limit="2"
                on_create="quick_create" quick_create_view="form">
                <field name="email_from"/>
                <field name="phone"/>
                <field name="expected_revenue"/>
                <field name="company_currency"/>
                <field name="priority"/>
                <templates>
                    <t t-name="card"><field name="name"/></t>
                    <t t-name="menu"><button type="edit">Edit</button></t>
                </templates>
            </kanban>`,
        form: `
            <form><group>
                <field name="name" on_change="1"/>
                <field name="email_from" on_change="1"/>
                <field name="phone" on_change="1"/>
                <field name="expected_revenue" widget="float" on_change="1"/>
                <field name="priority" widget="priority" on_change="1"/>
            </group></form>`,
        search: "<search/>",
    };
}

class LostReason extends models.Model {
    _name = "crm.lost.reason";
    name = fields.Char();
    active = fields.Boolean();
}

defineCrmModels();
defineModels([Team, CrmUser, Stage, Lead, LostReason]);
defineActions(
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((id) => ({
        id,
        xml_id: PIPELINE,
        path: "crm",
        name: "Pipeline",
        res_model: LEAD,
        cache: true,
        context: { ...DEFAULTS, test_pipeline: id, ...(id === 9 && { default_team_id: 1 }) },
        views: [
            [false, "kanban"],
            [false, "form"],
        ],
    }))
);

function field(name) {
    return `${FORM} [name='${name}'] input`;
}

async function isolateStorage() {
    const nativeCrypto = Reflect.get(globals, "crypto", window);
    const nativeNavigator = Reflect.get(globals, "navigator", window);
    const factory = window.indexedDB;
    const open = factory.open.bind(factory);
    const prefix = `hoot-crm-create-${nativeCrypto.randomUUID()}`;
    const databases = new Set();
    const connections = new Set();
    const transactions = new Set();
    let closing = false;
    const ownStores = new Set([
        "offline_queue",
        "crm_offline",
        "offline",
        "mockRpc",
        "webclient_menu",
    ]);
    const localName = (name) => (ownStores.has(name) ? `${prefix}-${name}` : name);
    const { localStorage, Storage } = browser;
    patchWithCleanup(browser, {
        Storage: {
            [Symbol.hasInstance]: (storage) =>
                storage === localStorage || storage instanceof Storage,
        },
    });
    patchWithCleanup(window, {
        get crypto() {
            return nativeCrypto;
        },
    });
    patchWithCleanup(navigator.locks, {
        request(name, ...args) {
            return nativeNavigator.locks.request(`${prefix}-${name}`, ...args);
        },
    });
    patchWithCleanup(factory, {
        open(name, ...args) {
            const request = open(localName(name), ...args);
            if (ownStores.has(name)) {
                databases.add(localName(name));
                request.addEventListener("success", () => {
                    const connection = request.result;
                    if (closing) {
                        connection.close();
                        return;
                    }
                    connections.add(connection);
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
            }
            return request;
        },
        deleteDatabase(name) {
            return super.deleteDatabase(localName(name));
        },
    });
    after(async () => {
        closing = true;
        destroyApp();
        while (transactions.size) {
            await Promise.all(transactions);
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
                        request.onblocked = () =>
                            reject(
                                new Error(
                                    `Test database still open (${name.slice(prefix.length + 1)})`
                                )
                            );
                    })
            )
        );
    });
    const journal = await openOfflineJournal();
    journal.close();
    return Object.getPrototypeOf(journal);
}

let journalPrototype;
before(async () => {
    journalPrototype = await isolateStorage();
});

async function setup(
    actionId,
    {
        offline = true,
        warm = true,
        saveQuickCreate = warm,
        warmSource = false,
        extraSourceLeads = 0,
        extraTarget = false,
        phone = false,
        onchange,
        withPipelineMenu = false,
    } = {}
) {
    if (withPipelineMenu) {
        defineMenus([
            { id: 99, xmlid: "crm.menu_crm_opportunities", name: "Pipeline", actionID: actionId },
        ]);
    }
    const setOffline = mockOffline();
    const calls = { onchange: [], online: [], ready: [], writes: [], reads: [] };
    const wire = new Map();
    let holdIntake;
    let intakeStarted;
    let failIntake = false;
    patchWithCleanup(journalPrototype, {
        async intake() {
            if (holdIntake) {
                intakeStarted.resolve();
                await holdIntake.promise;
            }
            if (failIntake) {
                failIntake = false;
                throw new DOMException("Test quota exhausted", "QuotaExceededError");
            }
            return super.intake(...arguments);
        },
    });
    mockService("crm_offline", { isPhoneOrApp: () => phone });
    onRpc("/web/session/get_session_info", () => ({
        db: serverState.db,
        uid: serverState.userId,
        registry_hash: HASH,
        is_internal_user: true,
        user_companies: {
            allowed_companies: Object.fromEntries(serverState.companies.map((c) => [c.id, c])),
            current_company: serverState.companies[0].id,
        },
    }));
    onRpc(READY, async (request) => {
        const { params } = await request.json();
        expect(params).toEqual({ owner: `${serverState.db}:${serverState.userId}` });
        calls.ready.push(true);
        return {
            ready: true,
            registry_hash: HASH,
            v: 1,
            unsafe_paths: [],
            onchange_fields: [],
            access_signature: "a1".repeat(32),
            wrap_key: "12".repeat(32),
        };
    });
    for (const [method, requests] of [
        ["onchange", calls.onchange],
        ["web_onchange", calls.onchange],
        ["web_save", calls.online],
        ["web_read", calls.reads],
    ]) {
        onRpc(LEAD, method, (params) => {
            requests.push({ ...params, args: [...params.args] });
            if (method === "onchange") {
                return onchange?.(params);
            }
        });
    }
    onRpc(SAVE, async (request) => {
        const { id, params } = await request.json();
        const key = params.offline.op;
        calls.writes.push(params);
        if (!wire.has(key)) {
            wire.set(key, {
                id,
                specification: params.kwargs.specification,
                ...Promise.withResolvers(),
            });
        }
        const result = await wire.get(key).promise;
        if (result === "stale") {
            return new Response(
                JSON.stringify({
                    jsonrpc: "2.0",
                    id,
                    error: {
                        code: 0,
                        message: "Odoo Server Error",
                        data: {
                            name: "odoo.addons.crm.controllers.offline.OfflineOperationRefused",
                            message: "stale",
                            arguments: ["stale"],
                            timestamp: Math.floor(Date.now() / 1000),
                            debug: "",
                            context: { offline_refusal: { key, code: "stale", replay: false } },
                        },
                    },
                }),
                { headers: { "Content-Type": "application/json; charset=utf-8" } }
            );
        }
        return result;
    });
    after(() => {
        holdIntake?.resolve();
        for (const reply of wire.values()) {
            reply.resolve(false);
        }
    });
    const client = await mountWebClient();
    for (let i = 0; i < extraSourceLeads; i++) {
        MockServer.env[LEAD].create({ name: `New stage lead ${i + 1}`, stage_id: 1 });
    }
    let extraStageId;
    if (extraTarget) {
        extraStageId = MockServer.env["crm.stage"].create({ name: "Proposition" });
        MockServer.env[LEAD].create({ name: "Proposition lead", stage_id: extraStageId });
    }
    const crm = getService("crm_offline");
    await crm.initialization;
    const journal = await getOfflineJournal();
    if (offline && !phone) {
        await crm.offline.revalidateKeyed("crm");
    }
    if (offline || phone) {
        expect(crm.ownerActive).toBe(true);
        expect(crm.offline.getKeyedReadiness("crm")).toMatchObject({
            ready: true,
            owner: crm.owner,
        });
    }
    let priming;
    if (phone) {
        patchWithCleanup(crm, {
            prime() {
                priming = super.prime(...arguments);
                return priming;
            },
        });
    }
    await getService("action").doAction(actionId);
    await waitFor(".o_kanban_record");
    if (phone) {
        await waitUntil(() => Boolean(priming), {
            message: "Phone pipeline priming did not start",
        });
        await priming;
    }
    const controller = findComponent(
        client,
        (component) => component instanceof crmKanbanView.Controller
    );
    const renderer = findComponent(client, (component) => component instanceof CrmKanbanRenderer);
    if (offline) {
        expect(crm.ownerActive).toBe(true);
        expect(crm.offline.getKeyedReadiness("crm")?.ready).toBe(true);
        await waitUntil(
            () => crm.state.pipelines.some((pipeline) => pipeline.actionId === actionId),
            {
                message: "The pipeline was not saved",
            }
        );
        if (warmSource) {
            await controller.model.root.groups[0].list.load();
        }
        if (!saveQuickCreate) {
            patchWithCleanup(crm.offline, {
                async setAvailableOffline(id, viewType) {
                    if (id !== actionId || viewType !== "kanban_quick_create") {
                        return super.setAvailableOffline(...arguments);
                    }
                },
            });
        }
        if (warm) {
            await contains(".o-kanban-button-new").click();
            await waitFor(FORM);
            await contains(`${FORM} .o_kanban_cancel`).click();
            await waitForNone(FORM);
        }
        await controller.model.mutex.getUnlockedDef();
        await waitUntil(
            () => {
                const saved = controller.env.searchModel._recordedPipeline;
                return (
                    saved?.scope === crm.savedPipelineScope() &&
                    saved.pipeline.actionId === actionId
                );
            },
            { message: "The search model has not recorded the saved pipeline" }
        );
        await setOffline(true);
        if (saveQuickCreate) {
            await waitUntil(() => crm.offline.isAvailableOffline(actionId, "kanban_quick_create"), {
                message: "The quick-create view was not saved",
            });
        }
        calls.onchange.length = 0;
        calls.reads.length = 0;
    }
    after(async () => {
        const store = await crm.getStore();
        await store?.clearReadData({ allCompanies: true });
        if (journal) {
            const entries = await journal.list(crm.owner);
            for (const { key, state, creates, dependency } of entries) {
                if (state === "pending" && !dependency) {
                    await journal.settle(crm.owner, key, { state: "retired", withheld: creates });
                }
            }
            for (const { key, state } of await journal.list(crm.owner)) {
                if (state === "rejected" || state === "blocked") {
                    await journal.discard(crm.owner, key);
                }
            }
        }
    });
    return {
        client,
        crm,
        controller,
        renderer,
        calls,
        wire,
        lead: MockServer.env[LEAD],
        extraStageId,
        pauseIntake() {
            holdIntake = Promise.withResolvers();
            intakeStarted = Promise.withResolvers();
            return { started: intakeStarted.promise, release: holdIntake.resolve };
        },
        failNextIntake() {
            failIntake = true;
        },
        entries: () => journal.list(crm.owner),
        disconnect: () => setOffline(true),
        reconnect: () => setOffline(false),
    };
}

async function openQuickCreate({ client }, stage = 1) {
    await contains(`.o_kanban_group:eq(${stage - 1}) .o_kanban_quick_add`).click();
    await waitFor(FORM);
    const quick = findComponent(client, (c) => c instanceof CrmKanbanRecordQuickCreate);
    const form = findComponent(quick, (c) => c instanceof KanbanQuickCreateController);
    expect(form.model).toBeInstanceOf(CrmQuickCreateModel);
    return form;
}

function columnHas(stage, selector) {
    return `.o_kanban_group:eq(${stage - 1}) ${selector}`;
}

async function reconnectAndRefreshBeforeSending(
    { controller: { model }, reconnect },
    beforeSending
) {
    const previousLoad = model.crmLoad;
    const senderLocked = Promise.withResolvers();
    const releaseSender = Promise.withResolvers();
    after(releaseSender.resolve);
    const senderLock = navigator.locks.request("offline-keyed-send", () => {
        senderLocked.resolve();
        return releaseSender.promise;
    });
    await senderLocked.promise;
    try {
        await reconnect();
        await waitUntil(
            () => {
                const load = model.crmLoad;
                return load !== previousLoad && load?.network && !load.pending;
            },
            { message: "Pipeline did not refresh before the sender was released" }
        );
        await beforeSending?.();
    } finally {
        releaseSender.resolve();
        await senderLock;
    }
}

async function stageMove(fixture, key) {
    const { controller } = fixture;
    const root = controller.model.root;
    await root.moveRecords([key], null, root.groups.find(({ value }) => value === 2).id);
    await waitFor(columnHas(2, PREVIEW));
}

test("A pipeline card can move before its lead details have been opened", async () => {
    const fixture = await setup(1, { warm: false });
    const { calls, crm, controller } = fixture;
    const { root } = controller.model;
    const card = root.records.find(({ resId }) => resId === 11);
    const target = root.groups.find(({ value }) => value === 2);
    expect(crm.state.leadIds.has(card.resId)).toBe(false);

    const intake = fixture.pauseIntake();
    const move = root.moveRecords([card.id], null, target.id);
    await Promise.race([intake.started, move]);
    expect(card.group.value).toBe(1);
    expect(await fixture.entries()).toEqual([]);
    intake.release();
    await move;

    const entries = await fixture.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0].value.request.params.args).toEqual([[11], { stage_id: 2 }]);
    expect(entries[0].dependency).toBe(undefined);
    const queuedCard = columnHas(2, `.o_kanban_record[data-id="${card.id}"]`);
    const pending = await waitFor(`${queuedCard} ${BADGE}`);
    expect(pending).toHaveText(String(crmOfflineReasons.pending));
    expect(queuedCard).not.toHaveClass("o_disabled_offline");
    await contains(queuedCard).click();
    const helperStatus = await waitFor(".o_crm_offline_helper [role='status']");
    expect(helperStatus).toHaveText("This lead isn't saved on this device.");
    expect(".o_crm_offline_helper button[data-crm-offline-action='recovery']").toHaveText("Back");
    expect(".o_form_view").toHaveCount(0);
    expect(calls.online).toEqual([]);
    expect(calls.writes).toEqual([]);
});

test("A connected phone shows a queued stage move before the sender is free", async () => {
    const fixture = await setup(1, { offline: false, phone: true });
    const { calls, crm, controller } = fixture;
    const { root } = controller.model;
    const card = root.records.find(({ resId }) => resId === 11);
    const target = root.groups.find(({ value }) => value === 2);
    const releaseSender = Promise.withResolvers();
    const senderLocked = Promise.withResolvers();
    const senderLock = navigator.locks.request("offline-keyed-send", () => {
        senderLocked.resolve();
        return releaseSender.promise;
    });
    try {
        await senderLocked.promise;
        await crm.refreshEntries(crm.offline.keyedRevision());
        expect(crm.isDegraded()).toBe(false);
        expect(crm.getStatus().pending).toBe(0);

        await root.moveRecords([card.id], null, target.id);

        const [entry] = await fixture.entries();
        expect(entry.value.request.params.args).toEqual([[11], { stage_id: 2 }]);
        const moved = await waitFor(
            columnHas(2, `.o_kanban_record[data-id="${card.id}"] ${BADGE}`)
        );
        expect(moved).toHaveText(String(crmOfflineReasons.pending));
        expect(calls.writes).toEqual([]);
    } finally {
        releaseSender.resolve();
        await senderLock;
    }
});

test("Healthy quick create uses the online save and reloads by ID", async () => {
    const fixture = await setup(1, { offline: false });
    const { calls, crm, controller, renderer } = fixture;
    const form = await openQuickCreate(fixture, 2);
    expect(renderer.constructor.components.KanbanRecord).toBe(CrmKanbanRecord);
    expect(field("name")).toHaveValue(DEFAULTS.default_name);
    const validated = [];
    patchWithCleanup(form.props, {
        onValidate(id, mode) {
            validated.push([id, mode]);
            return super.onValidate(id, mode);
        },
    });
    await contains(field("name")).edit("Online visit", { confirm: "tab" });
    await contains(ADD).click();
    await waitFor(columnHas(2, ".o_kanban_record:contains('Online visit')"));
    const created = controller.model.root.records.find(({ data }) => data.name === "Online visit");
    expect(typeof created.resId).toBe("number");
    expect(validated).toEqual([[created.resId, "add"]]);
    expect(calls.onchange.length).toBeGreaterThan(0);
    expect(calls.online).toHaveLength(1);
    expect(calls.online[0].kwargs.context.default_stage_id).toBe(2);
    expect(calls.ready).toEqual([]);
    expect(calls.writes).toEqual([]);
    expect(PREVIEW).toHaveCount(0);
    expect(crm.getEntries()).toEqual([]);
});

test("Healthy quick create propagates an unrelated error with the same text as an offline refusal", async () => {
    const fixture = await setup(1, { offline: false });
    const form = await openQuickCreate(fixture, 2);
    const error = new TypeError(String(crmOfflineReasons.storage_failed));
    patchWithCleanup(form.model.orm, {
        async webSave() {
            throw error;
        },
    });
    await contains(field("name")).edit("Keep the online draft", { confirm: "tab" });
    expect(await form._validate("add").catch((reason) => reason)).toBe(error);
    expect(field("name")).toHaveValue("Keep the online draft");
    expect(".o_notification").toHaveCount(0);
    expect(form.state.disabled).toBe(false);
});

test("Protected healthy quick create sends native defaults and onchange values", async () => {
    patchWithCleanup(Lead._views, {
        form: Lead._views.form.replace(
            "</group>",
            '<field name="type" invisible="1"/><field name="city" invisible="1"/></group>'
        ),
    });
    const defaults = {
        name: DEFAULTS.default_name,
        email_from: "sales@example.invalid",
        expected_revenue: 250,
    };
    const onchange = { phone: "5550112", priority: "1" };
    const fixture = await setup(1, {
        offline: false,
        phone: true,
        onchange: ({ args }) => ({
            value: args[2].length ? onchange : { ...defaults, type: "opportunity", city: false },
        }),
    });
    const { calls, crm, lead, wire } = fixture;
    const form = await openQuickCreate(fixture, 2);
    expect(crm.isDegraded()).toBe(false);
    expect(form.model.root.data.type).toBe("opportunity");
    expect(field("email_from")).toHaveValue(defaults.email_from);
    await contains(field("name")).edit("Protected visit", { confirm: "tab" });
    await waitUntil(() => document.querySelector(field("phone")).value === onchange.phone);
    const saving = form.validate("add");
    const request = await waitUntil(() => calls.writes[0]);
    expect(request.offline).toMatchObject({ intake: "online", resend: false });
    expect(request.args).toEqual([[], { ...defaults, ...onchange, name: "Protected visit" }]);
    const columnContext = Object.fromEntries(
        Object.entries(request.kwargs.context).filter(([key]) => key.startsWith("default_"))
    );
    expect(columnContext).toEqual({ ...DEFAULTS, default_stage_id: 2 });
    expect(calls.online).toEqual([]);
    expect(await fixture.entries()).toMatchObject([{ key: request.offline.op, state: "pending" }]);
    expect(await crm.getOverlays()).toEqual([]);
    expect(PREVIEW).toHaveCount(0);
    const id = lead.create({ ...request.args[1], stage_id: 2 });
    wire.get(request.offline.op).resolve([{ id }]);
    expect(await saving).toBe(true);
    await waitFor(columnHas(2, ".o_kanban_record:contains('Protected visit')"));
    await waitUntil(() => !crm.offline._senderRunning);
    expect(await fixture.entries()).toEqual([]);
    expect(calls.writes).toHaveLength(1);
    expect(PREVIEW).toHaveCount(0);
});

test("Healthy phone quick create preserves an online-only edit on the native path", async () => {
    patchWithCleanup(Lead._views, {
        form: Lead._views.form.replace(
            "</group>",
            '<field name="type" invisible="1"/><field name="city"/></group>'
        ),
    });
    const fixture = await setup(1, { offline: false, phone: true });
    const { calls } = fixture;
    const form = await openQuickCreate(fixture, 2);
    await contains(field("name")).edit("Visit with a city", { confirm: "tab" });
    await contains(field("city")).edit("Brussels", { confirm: "tab" });
    expect(await form.validate("add")).toBe(true);
    expect(calls.online).toHaveLength(1);
    expect(calls.online[0].args).toMatchObject([
        [],
        { name: "Visit with a city", type: "opportunity", city: "Brussels" },
    ]);
    expect(calls.online[0].kwargs.context.default_stage_id).toBe(2);
    expect(calls.writes).toEqual([]);
    expect(await fixture.entries()).toEqual([]);
});

for (const draft of ["title only", "with an earlier email edit", "with an earlier stage edit"]) {
    test(`Online quick-create draft ${draft} is checked after going offline`, async () => {
        patchWithCleanup(Lead._views, {
            form: Lead._views.form.replace("</group>", '<field name="stage_id"/></group>'),
        });
        const email = "sales@example.invalid";
        const fixture = await setup(1, {
            offline: false,
            phone: true,
            onchange: ({ args }) => ({
                value: args[2].length
                    ? {}
                    : {
                          name: DEFAULTS.default_name,
                          email_from: email,
                          stage_id: { id: 2, display_name: "Qualified" },
                      },
            }),
        });
        const { calls, crm, controller } = fixture;
        const setOffline = mockOffline();
        const form = await openQuickCreate(fixture, 2);
        const { root } = form.model;
        const values = { name: "Visit after connection loss" };
        const unsafe = draft === "with an earlier stage edit";
        expect(crm.isDegraded()).toBe(false);
        expect(root.data.stage_id.id).toBe(2);
        expect(field("email_from")).toHaveValue(email);
        if (unsafe) {
            await root.update({ stage_id: { id: 1, display_name: "New" } });
        } else if (draft === "with an earlier email edit") {
            values.email_from = "rep@example.invalid";
            await contains(field("email_from")).edit(values.email_from, { confirm: "tab" });
        }
        await waitUntil(
            () => controller.env.searchModel._recordedPipeline?.pipeline.actionId === 1
        );
        await setOffline(true);
        await waitUntil(() => {
            const { columnSaved, quickCreateViewSaved } = crm.view.quickCreateFacts(2);
            return columnSaved && quickCreateViewSaved;
        });
        expect(crm.isDegraded()).toBe(true);
        expect(form.model.root).toBe(root);
        calls.onchange.length = 0;
        await contains(field("name")).edit(values.name, { confirm: "tab" });
        expect(await form.validate("add")).toBe(!unsafe);
        if (unsafe) {
            expect(crm.state.reason).toBe(String(crmOfflineReasons.field_unavailable));
            expect(root.data.stage_id.id).toBe(1);
            expect(field("name")).toHaveValue(values.name);
            expect(await fixture.entries()).toEqual([]);
        } else {
            await waitForNone(FORM);
            const entries = await fixture.entries();
            expect(entries).toHaveLength(1);
            const { args, kwargs } = entries[0].value.request.params;
            expect(args).toEqual([[], values]);
            expect(
                Object.fromEntries(
                    Object.entries(kwargs.context).filter(([key]) => key.startsWith("default_"))
                )
            ).toEqual({ ...DEFAULTS, default_stage_id: 2 });
        }
        expect(calls.onchange).toEqual([]);
        expect(calls.online).toEqual([]);
        expect(calls.writes).toEqual([]);
    });
}

for (const state of ["ended", "busy", "allowed", "degraded"]) {
    test(`Urgent quick create with ${state} ownership preserves the native unload contract`, async () => {
        const fixture = await setup(1, { offline: state === "degraded" });
        const { crm } = fixture;
        const { model } = await openQuickCreate(fixture);
        await model.root.update({ name: "Urgent draft" });
        const beacons = [];
        patchWithCleanup(navigator, {
            sendBeacon(url, data) {
                beacons.push({ url, data });
                return true;
            },
        });
        const notices = [];
        patchWithCleanup(model.notification, {
            add(message, options) {
                notices.push({ message: String(message), options });
                return super.add(message, options);
            },
        });
        expect(crm.ownerActive).toBe(true);
        expect(crm.isDegraded()).toBe(state === "degraded");
        if (state === "ended") {
            crm.state.ownerActive = false;
        } else if (state === "busy") {
            const { db, uid } = crm.owner;
            const key = `crm_offline_busy:${db}:${uid}`;
            browser.localStorage.setItem(key, "1");
            after(() => browser.localStorage.removeItem(key));
        }
        const permitted = state === "allowed";
        expect(await model.root.urgentSave()).toBe(permitted);
        expect(await model.root.isDirty()).toBe(!permitted);
        expect(beacons).toHaveLength(Number(permitted));
        if (permitted) {
            expect(beacons[0].url).toBe(`/web/dataset/call_kw/${LEAD}/web_save`);
            expect(notices).toEqual([]);
        } else {
            expect(notices[0].message).toMatch(
                /recent changes cannot be saved automatically.*button now/
            );
            expect(notices[0].options.sticky).toBe(true);
        }
    });
}

test("An unsaved quick-create view leaves no pending card", async () => {
    const fixture = await setup(2, { saveQuickCreate: false });
    const { controller, calls, crm } = fixture;
    const group = await waitUntil(() => controller.crmCurrentRoot?.groups[0]);
    expect(Boolean(crm.offline.isAvailableOffline(2, "kanban_quick_create"))).toBe(false);
    await controller.quickCreateState.openQuickCreate(group.id);
    expect(crm.state.reason).toBe(crmOfflineReasons.not_saved);
    expect(FORM).toHaveCount(0);
    expect(await fixture.entries()).toEqual([]);
    expect(calls.onchange).toEqual([]);
    expect(calls.online).toEqual([]);
    expect(calls.writes).toEqual([]);
});

for (const failure of [
    "missing prerequisite",
    "offline cache miss",
    "programming error",
    "online connection error",
]) {
    test(`Quick-create view load handles ${failure}`, async () => {
        const loadError =
            failure === "programming error"
                ? new TypeError("Broken view load")
                : new ConnectionLostError("/web/dataset/call_kw/crm.lead/get_views");
        const closed = Promise.withResolvers();
        const notices = [];
        let loadCalls = 0;
        const component = Object.assign(Object.create(CrmKanbanRecordQuickCreate.prototype), {
            env: {
                crmOffline: {
                    isDegraded: () => failure !== "online connection error",
                    getCapability: () => ({ status: "protected_write" }),
                    announce: (reason) => notices.push(reason),
                },
            },
            viewService: {
                async loadViews() {
                    loadCalls++;
                    throw loadError;
                },
            },
        });
        const quickCreateState = {
            view: failure === "missing prerequisite" ? undefined : "quick.create.view",
            id: "group_1",
            closeQuickCreate: () => closed.promise,
        };
        const loading = component.getQuickCreateProps({
            resModel: LEAD,
            quickCreateState,
            context: {},
        });
        if (["programming error", "online connection error"].includes(failure)) {
            expect(await loading.catch((error) => error)).toBe(loadError);
            expect(notices).toEqual([]);
        } else {
            let finished = false;
            const result = loading.then(() => (finished = true));
            await animationFrame();
            expect(notices).toEqual(["not_saved"]);
            expect(finished).toBe(false);
            closed.resolve();
            expect(await result).toBe(true);
        }
        expect(loadCalls).toBe(failure === "missing prerequisite" ? 0 : 1);
    });
}

test("Failed intake keeps the draft and sends nothing", async () => {
    const fixture = await setup(7);
    const { calls, crm } = fixture;
    await openQuickCreate(fixture);
    fixture.failNextIntake();
    await contains(field("name")).edit("Keep this draft", { confirm: "tab" });
    await contains(ADD).click();
    await waitUntil(() => String(crm.state.reason) === String(crmOfflineReasons.storage_failed));
    expect(field("name")).toHaveValue("Keep this draft");
    expect(PREVIEW).toHaveCount(0);
    expect(await fixture.entries()).toEqual([]);
    expect(calls.online).toEqual([]);
    expect(calls.writes).toEqual([]);
    expect(
        `${STATUS} span:text(${JSON.stringify(String(crmOfflineReasons.storage_failed))})`
    ).toHaveCount(1);
});

test("A phone sees the exact quick-create intake refusal while connected", async () => {
    const fixture = await setup(7, { offline: false, phone: true });
    const { calls, crm } = fixture;
    expect(crm.isDegraded()).toBe(false);
    await openQuickCreate(fixture);
    fixture.failNextIntake();
    await contains(field("name")).edit("Keep this phone draft", { confirm: "tab" });
    await contains(ADD).click();
    await waitFor(".o_notification_content");
    expect(".o_notification_content").toHaveText(String(crmOfflineReasons.storage_failed));
    expect(field("name")).toHaveValue("Keep this phone draft");
    expect(PREVIEW).toHaveCount(0);
    expect(await fixture.entries()).toEqual([]);
    expect(calls.online).toEqual([]);
    expect(calls.writes).toEqual([]);
});

test("Quick create keeps its editor open when acceptance does not match the draft", async () => {
    const fixture = await setup(7);
    const { crm, calls } = fixture;
    const form = await openQuickCreate(fixture);
    patchWithCleanup(crm.offline, {
        submit(name, op) {
            return super.submit(name, {
                ...op,
                onQueued(entry) {
                    const other = structuredClone(entry);
                    other.value.request.params.kwargs.context.default_stage_id = 2;
                    op.onQueued(other);
                },
            });
        },
    });
    await contains(field("name")).edit("Keep this opportunity", { confirm: "tab" });
    expect(await form.validate("add")).toBe(false);
    expect(await form.model.root.isDirty()).toBe(true);
    expect(field("name")).toHaveValue("Keep this opportunity");
    expect(PREVIEW).toHaveCount(0);
    expect(await fixture.entries()).toMatchObject([
        {
            state: "pending",
            creates: true,
            value: {
                request: {
                    url: SAVE,
                    params: {
                        args: [[], { name: "Keep this opportunity" }],
                        kwargs: { context: { default_stage_id: 1 } },
                    },
                },
            },
        },
    ]);
    expect(calls.online).toEqual([]);
    expect(calls.writes).toEqual([]);
});

test("A pending card appears only after intake and opens without edit controls", async () => {
    const fixture = await setup(3);
    const { calls, crm, controller, renderer } = fixture;
    const form = await openQuickCreate(fixture);
    expect(field("name")).toHaveValue(DEFAULTS.default_name);
    expect(form.model.root.context.default_stage_id).toBe(1);
    expect(form.model.root.context.default_type).toBe("opportunity");
    const values = {
        name: "Dock upgrade",
        email_from: "rep@example.invalid",
        phone: "5550100",
        expected_revenue: 360,
        priority: "1",
    };
    for (const [name, value] of Object.entries(values)) {
        if (name !== "priority") {
            await contains(field(name)).edit(String(value), { confirm: "tab" });
        }
    }
    await form.model.root.update({ priority: "1" });
    const intake = fixture.pauseIntake();
    await contains(ADD).click();
    await intake.started;
    expect(PREVIEW).toHaveCount(0);
    expect(await fixture.entries()).toEqual([]);
    expect(calls.writes).toEqual([]);
    intake.release();
    const preview = await waitFor(PREVIEW);
    const [{ key, value, creates }] = await fixture.entries();
    expect(creates).toBe(true);
    expect(value.request.params.args).toEqual([[], values]);
    const context = value.request.params.kwargs.context;
    expect(
        Object.fromEntries(Object.entries(context).filter(([key]) => key.startsWith("default_")))
    ).toEqual({ ...DEFAULTS, default_stage_id: 1 });
    expect(calls.onchange).toEqual([]);
    const card = queryOne(CARD);
    expect(card.dataset.id).toBe(key);
    expect(key).toMatch(/^[\da-f-]{36}$/);
    expect(`${CARD} ${BADGE}`).toHaveText(String(crmOfflineReasons.pending));
    expect(`${CARD} .o_dropdown_kanban, ${CARD} [role='link']`).toHaveCount(0);
    expect(preview.getAttribute("aria-haspopup")).toBe("dialog");
    expect(card.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))).toBe(
        false
    );
    const badge = card.querySelector(BADGE);
    expect(document.getElementById(preview.getAttribute("aria-describedby"))).toBe(badge);
    expect(BACK).toHaveCount(0);
    expect(preview).toHaveText(values.name);
    expect(preview).toBeEnabled();
    expect(preview.closest("[aria-disabled=true]")).toBe(null);
    card.focus();
    expect(document.activeElement).toBe(preview);
    const focusHalo = parseFloat(getComputedStyle(document.documentElement).fontSize) / 4;
    expect(
        badge.getBoundingClientRect().top - preview.getBoundingClientRect().bottom
    ).toBeGreaterThan(focusHalo);
    expect(
        preview.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: " ",
                bubbles: true,
                cancelable: true,
            })
        )
    ).toBe(true);
    await press(" ");
    await press("Enter");
    await waitFor(BACK);
    await contains(BACK).click();
    await waitForNone(BACK);
    expect(preview).toBeFocused();

    const { records } = renderer.props.list;
    const pending = records.find(({ crmPlaceholder }) => crmPlaceholder === key);
    const last = records.at(-1);
    expect(pending.crmPlaceholder).toBe(key);
    expect(pending.selected).toBe(false);
    renderer.toggleSelection(records[0]);
    renderer.toggleSelection(last, true);
    await controller.model.mutex.getUnlockedDef();
    expect(last.selected).toBe(true);
    expect(pending.selected).toBe(false);

    preview.blur();
    expect(document.activeElement).toBe(document.body);
    preview
        .querySelector("bdi")
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await waitFor(BACK);
    await contains(BACK).click();
    await waitForNone(BACK);
    expect(preview).toBeFocused();

    mockTouch(true);
    await contains(PREVIEW).click();
    const back = await waitFor(BACK);
    const modal = queryOne('.modal[role="dialog"]');
    const close = modal.querySelector(".btn-close");
    expect(close).toHaveAttribute("aria-label", "Close");
    if (window.matchMedia("(max-width: 767.98px)").matches) {
        for (const button of [preview, back, close]) {
            const { width, height } = button.getBoundingClientRect();
            expect(width >= 44 && height >= 44).toBe(true, {
                message: `${button.textContent.trim() || button.title}: ${width}×${height}`,
            });
        }
    }
    const title = modal.querySelector("h4.modal-title");
    expect(document.getElementById(modal.getAttribute("aria-labelledby"))).toBe(title);
    expect(title).toHaveText("New opportunity");
    const namedDialog = queryAll('[role="dialog"]:visible').find((dialog) => {
        const name = dialog.ariaLabelledByElements
            ?.map((label) => label.innerText)
            .join(" ")
            .replace(/\s+/g, " ")
            .trim();
        return name === "New opportunity";
    });
    expect(namedDialog).toBe(modal);
    expect(".modal").toHaveText(
        /Dock upgrade.*Waiting to send.*rep@example\.invalid.*Other actions are available after this opportunity is sent\./s
    );
    expect(".modal input, .modal textarea, .modal [contenteditable=true]").toHaveCount(0);
    await contains(close).click();
    await waitForNone(BACK);
    expect(preview).toBeFocused();
    await contains(PREVIEW).click();
    await waitFor(BACK);
    crm.state.awaitingScope = true;
    await animationFrame();
    expect(".modal").toHaveText(/This lead is no longer available to you\./);
    expect(".modal dd").toHaveCount(0);
    expect(PREVIEW).toHaveCount(0);
    expect(calls.reads).toEqual([]);
    expect(calls.writes).toEqual([]);
});

test("Healthy desktop refuses a move of a held create and moves the resolved row online", async () => {
    onRpc(LEAD, "get_rainbowman_message", () => false);
    const fixture = await setup(7, { warmSource: true });
    const { calls, controller, crm, lead, wire } = fixture;
    await openQuickCreate(fixture);
    await contains(field("name")).edit("Dock move", { confirm: "tab" });
    await contains(ADD).click();
    await waitFor(PREVIEW);
    const [create] = await fixture.entries();
    const { model } = controller;
    let savedLeadRefresh;
    patchWithCleanup(crm, {
        refreshSavedLeads(...args) {
            savedLeadRefresh = super.refreshSavedLeads(...args);
            return savedLeadRefresh;
        },
    });
    // A late reconnect read can wake a stalled send.
    await reconnectAndRefreshBeforeSending(fixture, async () => {
        await waitUntil(() => Boolean(savedLeadRefresh), {
            message: "Saved lead refresh did not start",
        });
        await savedLeadRefresh;
        expect(calls.writes).toEqual([]);
    });
    const reply = await waitUntil(() => wire.get(create.key));
    await waitUntil(() => !crm.isDegraded() && crm.pendingCreate(create.key));
    expect(
        crm.getWriteDecision({
            kind: "call_kw",
            dependency: create.key,
            params: {
                model: LEAD,
                method: "web_save",
                args: [[create.key], { stage_id: 2 }],
                kwargs: { context: create.value.request.params.kwargs.context },
            },
        })
    ).toEqual({ status: "unavailable", reason: "pending_create" });
    const target = () => model.root.groups.find(({ value }) => value === 2);
    const placeholder = await waitUntil(() =>
        model.root.records.find(({ crmPlaceholder }) => crmPlaceholder === create.key)
    );
    const facts = model.root.crmStageMoveFacts([placeholder], target(), create.key);
    expect(crm.getCapability("pending_stage_move", facts)).toEqual({
        status: "unavailable",
        reason: "pending_create",
    });
    await model.root.moveRecords([create.key], null, target().id);
    await waitFor(".o_notification:contains('Available after this opportunity is sent.')");
    expect((await fixture.entries()).map(({ key }) => key)).toEqual([create.key]);
    expect(calls.writes.map(({ offline }) => offline.op)).toEqual([create.key]);
    expect(calls.online).toEqual([]);
    await waitFor(columnHas(1, PREVIEW));
    expect(columnHas(1, PREVIEW)).toHaveCount(1);

    const id = lead.create({ name: "Dock move", stage_id: 1 });
    reply.resolve(lead.web_read([id], reply.specification));
    await waitUntil(() => !crm.getEntries().some(({ key }) => key === create.key), {
        timeout: 3000,
        message: "The held create did not retire",
    });
    expect(await fixture.entries()).toEqual([]);
    await waitForNone(PREVIEW, { timeout: 3000 });
    const record = await waitUntil(() => model.root.records.find(({ resId }) => resId === id), {
        timeout: 3000,
        message: () =>
            `Settled opportunity ${id} missing from ${model.root.records.map(
                ({ resId }) => resId
            )}; ` +
            `capture allowed: ${crm.canCapture()}; replay keys: ${model.crmReplay?.keys.size ?? 0}`,
    });
    await model.root.moveRecords([record.id], null, target().id);
    await waitFor(columnHas(2, ".o_kanban_record:contains('Dock move')"));
    expect(calls.online.map(({ args }) => args)).toEqual([[[id], { stage_id: 2 }]]);
    expect(calls.online[0].offline).toBe(undefined);
    expect(calls.writes.map(({ offline }) => offline.op)).toEqual([create.key]);
    expect(await fixture.entries()).toEqual([]);
});

test("A degraded column reports the saved extent without counting pending cards", async () => {
    const fixture = await setup(3, { extraSourceLeads: 12 });
    const notice = ".o_crm_kanban_unsaved_count";
    await waitFor(columnHas(1, notice));
    expect(columnHas(1, notice)).toHaveText("12 more not saved on this device.");
    expect(columnHas(2, notice)).toHaveCount(0);
    expect(columnHas(1, ".o_kanban_load_more")).toHaveCount(0);
    expect(columnHas(1, ".o_kanban_record")).toHaveCount(2);

    await openQuickCreate(fixture);
    await contains(field("name")).edit("Not a saved row", { confirm: "tab" });
    await contains(ADD).click();
    await waitFor(columnHas(1, PREVIEW));
    expect(columnHas(1, ".o_kanban_record")).toHaveCount(3);
    expect(columnHas(1, notice)).toHaveText("12 more not saved on this device.");
});

async function useCommittedBoardReads(controller, needsNetwork = () => false) {
    await waitUntil(() => controller.model.crmLoad.diskData.get("root")?.committed(), {
        message: "The grouped pipeline read did not commit to disk",
    });
    patchWithCleanup(RPCCache.prototype, {
        read(table, key, fallback, settings) {
            if (table === "web_read_group") {
                const { params } = JSON.parse(key);
                if (params.model === LEAD && !needsNetwork(params.kwargs.domain)) {
                    return this.readDiskOnly(table, key, settings);
                }
            }
            return super.read(table, key, fallback, settings);
        },
    });
}

function reopenLoadedBoard() {
    const action = getService("action");
    const descriptor = JSON.parse(action.currentController.action._originalAction);
    return action.doAction(descriptor, { clearBreadcrumbs: true });
}

test("A new offline board opens persisted opportunity cards before any journal revision", async () => {
    const { client, controller, crm, calls, entries } = await setup(3, {
        warm: false,
        withPipelineMenu: true,
    });
    await useCommittedBoardReads(controller);
    for (const values of [
        { name: "Saved stage visit", stage_id: 2 },
        { name: "Unstaged visit", email_from: "rep@example.invalid" },
    ]) {
        const answer = await crm.offline.submit("crm", {
            kind: "call_kw",
            intake: "offline",
            params: {
                model: LEAD,
                method: "web_save",
                args: [[], values],
                kwargs: {
                    context: { ...user.context, default_type: "opportunity" },
                    specification: {},
                },
            },
        });
        expect(answer.queued).toBe(true);
    }
    const [, unstaged] = await entries();
    crm.offline.keyedRevision.set(0);
    await crm.refreshEntries(0);
    await reopenLoadedBoard();
    const reopened = findComponent(client, (c) => c instanceof crmKanbanView.Controller);
    expect(reopened.model).not.toBe(controller.model);
    expect(crm.offline.keyedRevision()).toBe(0);
    const lane = ".o_crm_pending_lane";
    const open = await waitFor(`${lane} ${PREVIEW}`);
    expect(`${lane} h2`).toHaveText("Pending opportunities");
    expect(`${lane} ${CARD}`).toHaveAttribute("data-id", unstaged.key);
    expect(`${lane} .o_draggable`).toHaveCount(0);
    expect(columnHas(2, PREVIEW)).toHaveText("Saved stage visit");
    expect(open).toHaveText("Unstaged visit");
    expect(open).toBeEnabled();
    expect(open.closest("[aria-disabled=true]")).toBe(null);
    open.focus();
    expect(open).toBeFocused();
    await contains(`${lane} ${PREVIEW}`).click();
    await waitFor(BACK);
    expect(".modal").toHaveText(/Unstaged visit.*Waiting to send.*rep@example\.invalid/s);
    expect(".modal dt:text('Stage'), .modal input, .modal textarea").toHaveCount(0);
    expect(calls.writes).toEqual([]);
});

test("A cold pipeline without a saved page opens pending previews alongside recovery", async () => {
    const { client, controller, crm, calls, entries } = await setup(9, {
        warm: false,
        withPipelineMenu: true,
    });
    const context = { ...user.context, default_type: "opportunity", default_team_id: 1 };
    const submit = (args, options = {}, requestContext = context) =>
        crm.offline.submit("crm", {
            kind: "call_kw",
            intake: "offline",
            params: {
                model: LEAD,
                method: "web_save",
                args,
                kwargs: { context: requestContext, specification: {} },
            },
            ...options,
        });
    expect((await submit([[], { name: "Staged visit", stage_id: 1 }])).queued).toBe(true);
    expect(
        (await submit([[], { name: "Unstaged visit", email_from: "rep@example.invalid" }])).queued
    ).toBe(true);
    const [staged, unstaged] = await entries();
    expect((await submit([[staged.key], { stage_id: 2 }], { dependency: staged.key })).queued).toBe(
        true
    );
    expect(
        (await submit([[], { name: "Other team" }], {}, { ...context, default_team_id: 2 })).queued
    ).toBe(true);
    expect(
        (
            await submit(
                [[], { name: "Other companies" }],
                {},
                { ...context, allowed_company_ids: [400] }
            )
        ).queued
    ).toBe(true);

    const saved = controller.env.searchModel.getSavedPipeline();
    const uncachedDomain = [["id", ">", 0]];
    const isUncached = (domain) => JSON.stringify(domain) === JSON.stringify(uncachedDomain);
    await useCommittedBoardReads(controller, isUncached);
    const response = Promise.withResolvers();
    after(() => response.resolve(new Response("", { status: 502 })));
    let heldRequests = 0;
    onRpc("/web/dataset/call_kw/crm.lead/web_read_group", async (request) => {
        const { params } = await request.json();
        if (isUncached(params.kwargs.domain)) {
            heldRequests++;
            return response.promise;
        }
    });
    let missing = true;
    patchWithCleanup(CrmSearchModel.prototype, {
        getSavedPipeline() {
            return {
                ...saved,
                teamId: 1,
                domain: missing ? uncachedDomain : saved.domain,
            };
        },
    });
    crm.offline.keyedRevision.set(0);
    const mounting = reopenLoadedBoard();
    const helper = ".o_crm_offline_helper";
    const lane = ".o_crm_pending_lane";
    await waitFor(`${helper} [role=status]:text('This needs the connection.')`);
    await mounting;
    const { model } = findComponent(
        client,
        (component) => component instanceof crmKanbanView.Controller
    );
    expect(model).not.toBe(controller.model);
    expect(crm.offline.keyedRevision()).toBe(0);
    expect(heldRequests).toBe(1);
    expect(`${helper} button[data-available-offline]`).toHaveText("Back");
    await waitFor(`${helper} nav a[data-available-offline]`);
    expect(`${helper} nav a[data-available-offline]`).toHaveCount(1);
    expect(".o_kanban_group").toHaveCount(0);
    await waitFor(`${lane} ${CARD}[data-id="${unstaged.key}"]`);
    expect(".o_crm_offline_status_actions button:text('Review')").toHaveCount(1);
    expect(`${lane} h2`).toHaveText("Pending opportunities");
    expect(`${lane} ${CARD}`).toHaveCount(2);
    expect(`${lane} .o_draggable`).toHaveCount(0);
    expect(model.crmRecoveryCards.map(({ resId }) => resId)).toEqual([false, false]);

    for (const [entry, title, detail] of [
        [staged, "Staged visit", ""],
        [unstaged, "Unstaged visit", "rep@example.invalid"],
    ]) {
        await contains(`${lane} [data-id="${entry.key}"] ${PREVIEW}`).click();
        await waitFor(BACK);
        expect(".modal .fw-bold").toHaveText(title);
        expect(".modal p[role=status]").toHaveText("Waiting to send");
        expect(".modal").toHaveText(/Other actions are available after this opportunity is sent\./);
        if (detail) {
            expect(".modal dd").toHaveText(detail);
        }
        expect(".modal dt:text('Stage'), .modal input, .modal textarea").toHaveCount(0);
        await contains(BACK).click();
        await waitForNone(BACK);
    }

    response.resolve(new Response("", { status: 502 }));
    await waitUntil(() => !model.crmLoad.pending);
    expect(`${helper} [role=status]`).toHaveText("This needs the connection.");
    expect(`${lane} ${CARD}`).toHaveCount(2);
    missing = false;
    await model.load();
    await waitFor(columnHas(2, `[data-id="${staged.key}"] ${PREVIEW}`));
    expect(helper).toHaveCount(0);
    expect(`${CARD}[data-id="${staged.key}"]`).toHaveCount(1);
    expect(`${lane} ${CARD}[data-id="${unstaged.key}"]`).toHaveCount(1);
    expect(PREVIEW).toHaveCount(2);
    expect(calls.writes).toEqual([]);
});

async function focusPendingStage(preview) {
    preview.focus();
    expect(preview).toBeFocused();
    await press("Enter");
    const target = await waitFor(STAGE_BUTTON);
    const dialogBody = target.closest(".modal-body");
    await waitUntil(() => [dialogBody, target].includes(document.activeElement), {
        message: "The pending card dialog did not receive focus",
    });
    if (document.activeElement === dialogBody) {
        await press("Tab");
    }
    expect(target).toBeFocused();
    return target;
}

test("Move a pending card to another saved stage by keyboard", async () => {
    patchWithCleanup(Lead._views, {
        kanban: Lead._views.kanban.replace(
            '<field name="priority"/>',
            '<field name="priority"/><field name="stage_id"/>'
        ),
    });
    const [company] = serverState.companies;
    const otherCompany = { ...company, id: company.id + 1, name: "Other company" };
    serverState.companies = [company, otherCompany];
    const fixture = await setup(8, { extraTarget: true });
    const { calls, client, controller, crm, extraStageId } = fixture;
    const { searchModel } = controller.env;
    patchWithCleanup(searchModel, {
        getSavedPipeline() {
            const saved = super.getSavedPipeline(...arguments);
            return (
                saved && {
                    ...saved,
                    extent: {
                        ...saved.extent,
                        columns: saved.extent.columns.filter(({ value }) => value !== extraStageId),
                    },
                }
            );
        },
    });
    await openQuickCreate(fixture);
    await contains(field("name")).edit("Keyboard move", { confirm: "tab" });
    await contains(ADD).click();
    const preview = await waitFor(columnHas(1, PREVIEW));
    const [create] = await fixture.entries();
    const { root } = controller.model;
    const unsaved = root.groups.find(({ value }) => value === extraStageId);
    await root.moveRecords([create.key], null, unsaved.id);
    expect(await fixture.entries()).toHaveLength(1);
    expect(columnHas(extraStageId, PREVIEW)).toHaveCount(0);
    const target = await focusPendingStage(preview);
    const dialog = findComponent(
        client,
        (component) => component.constructor.template === "crm.PendingKanbanLeadDialog"
    );
    expect(".modal dd").toHaveText("New");
    expect(STAGE_BUTTON).toHaveCount(1);
    expect(target).toHaveText("Qualified");
    expect(target).toHaveAttribute("data-available-offline");
    expect(target).not.toHaveAttribute("aria-disabled", "true");
    await press("Enter");
    const movedPreview = await waitFor(columnHas(2, PREVIEW));
    const [, dependent] = await fixture.entries();
    expect(dependent.dependency).toBe(create.key);
    expect(dependent.value.request.params.args).toEqual([[create.key], { stage_id: 2 }]);
    expect(columnHas(1, PREVIEW)).toHaveCount(0);
    expect(columnHas(2, `${CARD} ${BADGE}`)).toHaveText(String(crmOfflineReasons.pending));
    expect(movedPreview.closest(CARD)).not.toHaveClass("o_draggable");
    expect(".modal dd").toHaveText("Qualified");
    expect(".modal p[role=status]").toHaveText(String(crmOfflineReasons.pending));
    expect(STAGE_BUTTON).toHaveCount(0);
    expect(BACK).toBeFocused();
    const source = root.groups.find(({ value }) => value === 1);
    await dialog.props.moveToStage(source.id);
    await contains(BACK).click();
    await waitForNone(BACK);
    await waitUntil(() => document.activeElement === movedPreview, {
        message: "Focus did not return to the moved pending card",
    });
    await press("Enter");
    await waitFor(BACK);
    expect(".modal dd").toHaveText("Qualified");
    expect(STAGE_BUTTON).toHaveCount(0);
    const load = controller.model.crmLoad;
    expect(crm.isLoadCurrent(load)).toBe(true);
    expect(user.context.allowed_company_ids).toEqual([company.id]);
    await user.activateCompanies([otherCompany.id], {
        includeChildCompanies: false,
        reload: false,
    });
    expect(user.context.allowed_company_ids).toEqual([otherCompany.id]);
    expect(crm.isLoadCurrent(load)).toBe(false);
    await waitForNone(BACK);
    expect(PREVIEW).toHaveCount(0);
    expect(".modal dd").toHaveCount(0);
    expect(await fixture.entries()).toHaveLength(2);
    expect(calls.online).toEqual([]);
    expect(calls.writes).toEqual([]);
});

test("A refused keyboard stage move keeps the pending card and button focus", async () => {
    const fixture = await setup(10);
    const { calls, crm } = fixture;
    await openQuickCreate(fixture);
    await contains(ADD).click();
    const preview = await waitFor(columnHas(1, PREVIEW));
    const [create] = await fixture.entries();
    const journal = await openOfflineJournal();
    after(() => journal.close());
    const before = await journal.journalState(crm.owner);
    patchWithCleanup(IDBObjectStore.prototype, {
        put(counter) {
            const request = super.put(...arguments);
            const tx = this.transaction;
            if (this.name === "counters" && counter.journal === before.journal) {
                request.addEventListener("success", () => {
                    expect.step(tx.durability);
                    tx.abort();
                });
            }
            return request;
        },
    });

    const target = await focusPendingStage(preview);
    await press("Enter");
    await waitFor(
        `.modal [role='status']:text(${JSON.stringify(String(crmOfflineReasons.storage_failed))})`
    );
    expect.verifySteps(["strict"]);
    expect(target).toBeFocused();
    expect(target).toHaveText("Qualified");
    expect(target).not.toHaveAttribute("aria-disabled", "true");
    expect(columnHas(1, PREVIEW)).toHaveCount(1);
    expect(columnHas(2, PREVIEW)).toHaveCount(0);
    expect(".o_error_dialog").toHaveCount(0);
    expect(await fixture.entries()).toEqual([create]);
    expect(await journal.journalState(crm.owner)).toEqual(before);
    expect(calls.online).toEqual([]);
    expect(calls.writes).toEqual([]);
});

test("Reconcile a settled dependent move on re-entering the Pipeline", async () => {
    const fixture = await setup(12);
    const { client, controller, crm, lead, wire } = fixture;
    await openQuickCreate(fixture);
    const name = "Replayed opportunity";
    await contains(field("name")).edit(name, { confirm: "tab" });
    await contains(ADD).click();
    const preview = await waitFor(columnHas(1, PREVIEW));
    const [create] = await fixture.entries();
    await focusPendingStage(preview);
    await press("Enter");
    await waitFor(columnHas(2, PREVIEW));
    await contains(BACK).click();
    await waitForNone(BACK);
    const [, move] = await fixture.entries();
    expect(move.dependency).toBe(create.key);

    const readiness = Promise.withResolvers();
    after(readiness.resolve);
    onRpc(READY, () => readiness.promise);
    await fixture.reconnect();
    const action = getService("action");
    await action.switchView("form", { resId: 11 });
    await waitFor(".o_form_view");
    await waitForNone(".o_kanban_view");
    expect(wire.size).toBe(0);
    readiness.resolve();
    await waitUntil(() => crm.canCapture() && crm.offline.getKeyedReadiness("crm")?.ready, {
        message: "CRM did not complete reconnect revalidation",
    });
    const createReply = await waitUntil(() => wire.get(create.key), {
        message: "The sender did not dispatch the pending create",
    });
    lead.unlink([12]);
    const id = lead.create({ name, stage_id: 1 });
    createReply.resolve(lead.web_read([id], createReply.specification));
    const moveReply = await waitUntil(() => wire.get(move.key), {
        message: "The sender did not dispatch the rewritten stage move",
    });
    const [rewritten] = await fixture.entries();
    expect(rewritten.value.request.params.args).toEqual([[id], { stage_id: 2 }]);

    const release = Promise.withResolvers();
    after(release.resolve);
    let snapshot;
    let staleReadReleased = false;
    let groupedReads = 0;
    onRpc(LEAD, "web_read_group", async ({ parent }) => {
        if (++groupedReads === 1) {
            snapshot = await parent();
            await release.promise;
            staleReadReleased = true;
            return snapshot;
        }
    });
    let retired = false;
    patchWithCleanup(journalPrototype, {
        async settle(owner, key, outcome) {
            const settled = await super.settle(...arguments);
            if (key === move.key && outcome.state === "retired" && settled) {
                retired = true;
            }
            return settled;
        },
    });
    const returning = action.switchView("kanban");
    await waitUntil(() => snapshot, { message: "Pipeline did not start its grouped read" });
    const sourceGroup = snapshot.groups.find(({ stage_id }) => stage_id?.[0] === 1);
    expect(sourceGroup?.__records.some((record) => record.id === id)).toBe(true);
    expect((await fixture.entries()).map(({ key }) => key)).toEqual([move.key]);
    lead.write([id], { stage_id: 2 });
    moveReply.resolve(lead.web_read([id], moveReply.specification));
    await waitUntil(() => retired, { message: "The move did not retire during the grouped read" });
    expect(await fixture.entries()).toEqual([]);
    expect(staleReadReleased).toBe(false);
    release.resolve();
    await returning;

    await waitUntil(() => groupedReads >= 2, {
        message: "Pipeline did not refresh its grouped read after the move retired",
    });
    const card = `.o_kanban_record:contains('${name}')`;
    await waitFor(`${columnHas(2, card)}:not(:has(${BADGE}))`);
    await waitUntil(() => crm.getEntries().length === 0, {
        message: "CRM did not clear the retired move from its status",
    });
    const pipeline = findComponent(client, (c) => c instanceof crmKanbanView.Controller);
    expect(pipeline).not.toBe(controller);
    expect(pipeline.model.root.records.find(({ resId }) => resId === id)?.group.value).toBe(2);
    expect(groupedReads).toBe(2);
    expect(card).toHaveCount(1);
    expect(columnHas(1, card)).toHaveCount(0);
    expect(PREVIEW).toHaveCount(0);
    expect(BADGE).toHaveCount(0);
});

test("A refused create closes its preview and remains in Review", async () => {
    const fixture = await setup(11);
    const { calls, crm, wire } = fixture;
    await openQuickCreate(fixture);
    await contains(field("name")).edit("Dock upgrade", { confirm: "tab" });
    await contains(ADD).click();
    await waitFor(PREVIEW);
    const [{ key }] = await fixture.entries();
    await fixture.reconnect();
    const reply = await waitUntil(() => wire.get(key));
    await contains(PREVIEW).click();
    await waitFor(BACK);
    const refusal = {
        jsonrpc: "2.0",
        id: reply.id,
        error: {
            code: 0,
            message: "Odoo Server Error",
            data: {
                name: "odoo.exceptions.ValidationError",
                message: "Cannot create this opportunity",
                arguments: ["Cannot create this opportunity"],
                context: { offline_refusal: { key, code: "ValidationError", replay: false } },
            },
        },
    };
    reply.resolve(new Response(JSON.stringify(refusal)));
    await waitForNone(BACK);
    await waitForNone(PREVIEW);
    expect(await fixture.entries()).toMatchObject([{ key, state: "rejected", reason: "refused" }]);
    const review = await waitFor(".o_crm_offline_status_actions button:text('Review')");
    await waitUntil(() => document.activeElement === review, {
        message: "Focus did not return to Review after the pending card disappeared",
    });
    await contains(review).click();
    await waitFor(".o_crm_offline_review_entry");
    expect(".o_crm_offline_review_entry").toHaveText(/Odoo refused this change/);
    expect(".o_crm_offline_review_entry").not.toHaveText(/Cannot create this opportunity/);
    expect(getService("action").currentController.view.type).toBe("kanban");
    expect(calls.reads).toEqual([]);
    expect(crm.ownerActive).toBe(true);
});

test("Review shows the chosen stage for a blocked move and discards it with its create", async () => {
    const fixture = await setup(11);
    await openQuickCreate(fixture);
    await contains(field("name")).edit("Dock upgrade", { confirm: "tab" });
    await contains(ADD).click();
    await contains(columnHas(1, PREVIEW)).click();
    const { context: viewContext } = fixture.controller.model.root;
    patchWithCleanup(user, {
        get context() {
            return { ...super.context, test_pipeline: 0, test_user: true };
        },
    });
    await contains(`${STAGE_BUTTON}:text('Qualified')`).click();
    await waitFor(columnHas(2, PREVIEW));
    await contains(BACK).click();
    await waitForNone(BACK);

    const [create, dependent] = await fixture.entries();
    expect(dependent.dependency).toBe(create.key);
    expect(dependent.value.stageLabel).toBe("Qualified");
    expect(dependent.value.request).toEqual({
        url: SAVE,
        params: {
            model: LEAD,
            method: "web_save",
            args: [[create.key], { stage_id: 2 }],
            kwargs: {
                context: { ...user.context, ...viewContext, test_pipeline: 11 },
                specification: {
                    company_currency: { fields: { display_name: {} } },
                    email_from: {},
                    expected_revenue: {},
                    is_rotting: {},
                    name: {},
                    phone: {},
                    priority: {},
                },
            },
        },
    });
    expect(JSON.stringify(dependent.value.request.params)).not.toMatch(/Qualified/);

    const row = ".o_crm_offline_review_entry";
    const move = `${row}:has(strong:text('Move to another stage'))`;
    const parent = `${row}:has(strong:text('Create an opportunity'))`;
    const review = ".o_crm_offline_status_actions button:text('Review')";
    await contains(review).click();
    await waitFor(move);
    expect(`${parent} bdi`).toHaveText("Dock upgrade");
    expect(`${move} bdi`).toHaveText("Dock upgrade");
    expect(`${move} time[datetime]`).toHaveCount(1);
    expect(move).toHaveText(/Waiting to send/);
    await contains(
        ".o_crm_offline_review button:text('Close'), .modal:has(.o_crm_offline_review) button:text('Close')"
    ).click();

    await fixture.reconnect();
    const reply = await waitUntil(() => fixture.wire.get(create.key));
    const message = "Cannot create hidden opportunity";
    const refusal = {
        jsonrpc: "2.0",
        id: reply.id,
        error: {
            code: 0,
            message: "Odoo Server Error",
            data: {
                name: "odoo.exceptions.ValidationError",
                message,
                arguments: [message],
                context: {
                    offline_refusal: { key: create.key, code: "ValidationError", replay: false },
                },
            },
        },
    };
    reply.resolve(new Response(JSON.stringify(refusal)));
    await waitUntil(() =>
        fixture.crm
            .getEntries()
            .some(({ key, state }) => key === dependent.key && state === "blocked")
    );
    await contains(review).click();
    await waitFor(`${move} p:text('Waits for: Create an opportunity')`);
    expect(`${move} .o_crm_offline_review_input`).toHaveText("Stage: Qualified");
    expect(move).not.toHaveText(/Stage: 2\b|Dock upgrade|Qualified lead|hidden opportunity/);
    expect(queryOne(move).textContent).not.toInclude(create.key);
    expect(`${move} button:text('Open'), ${move} button:text('Try again')`).toHaveCount(0);
    expect(`${move} button:text('Discard')`).toBeEnabled();

    await contains(`${parent} button:text('Discard')`).click();
    await waitForNone(row);
    expect(await fixture.entries()).toEqual([]);
    expect([...fixture.wire.keys()]).toEqual([create.key]);
    expect(fixture.calls.online).toEqual([]);
});

const settlements = [
    [4, "save", "Send the move after a successful create"],
    [5, "receipt", "Send the move using the ID in a duplicate receipt"],
    [6, "withheld", "Refuse the move when a receipt withholds the ID"],
    [8, "stale", "Keep one real card when the committed move returns stale"],
];
for (const [actionId, outcome, title] of settlements) {
    test(title, async () => {
        const fixture = await setup(actionId, { warmSource: true });
        const { calls, client, controller, crm, lead, wire } = fixture;
        await openQuickCreate(fixture);
        await contains(field("name")).edit("Dock upgrade", { confirm: "tab" });
        await contains(ADD).click();
        await waitFor(PREVIEW);
        const [create] = await fixture.entries();
        expect(create.value.request.params.args).toEqual([[], { name: "Dock upgrade" }]);
        const model = controller.model;
        await model.root.moveRecords([create.key], null, "unsaved");
        expect(crm.state.reason).toBe(crmOfflineReasons.not_available);
        expect(await fixture.entries()).toHaveLength(1);
        await stageMove(fixture, create.key);
        const [, dependent] = await fixture.entries();
        expect(dependent.dependency).toBe(create.key);
        expect(dependent.value.request.params.args).toEqual([[create.key], { stage_id: 2 }]);
        const source = model.root.groups.find(({ value }) => value === 1);
        await source.list.load();
        await model.refreshCrmOverlays();
        await waitFor(columnHas(2, PREVIEW));
        expect(PREVIEW).toHaveCount(1);
        expect(columnHas(1, PREVIEW)).toHaveCount(0);
        expect(`${CARD} ${BADGE}`).toHaveText(String(crmOfflineReasons.pending));
        expect(calls.writes).toEqual([]);

        await reconnectAndRefreshBeforeSending(fixture);
        const createReply = await waitUntil(() => wire.get(create.key), {
            message: "The sender did not dispatch the pending create",
        });
        await contains(PREVIEW).click();
        await waitFor(BACK);
        expect(".modal").toHaveText(/Dock upgrade.*Waiting to send/s);
        const previewUpdates = [];
        const observer = new MutationObserver((mutations) => {
            for (const { addedNodes } of mutations) {
                previewUpdates.push(...Array.from(addedNodes, (node) => node.textContent));
            }
        });
        observer.observe(queryOne(".modal .modal-body"), { childList: true, subtree: true });
        after(() => observer.disconnect());
        expect([...wire.keys()]).toEqual([create.key]);
        expect(calls.writes[0].args).toEqual([[], { name: "Dock upgrade" }]);
        const createdCard = ".o_kanban_record:contains('Dock upgrade')";
        const id =
            outcome === "withheld" ? null : lead.create({ name: "Dock upgrade", stage_id: 1 });
        const savedRecord = () => lead.web_read([id], createReply.specification);
        const createResult = {
            save: savedRecord,
            stale: savedRecord,
            receipt: () => ({
                offline_applied: { key: create.key, res_ids: { [LEAD]: [id] }, withheld: false },
            }),
            withheld: () => ({
                offline_applied: { key: create.key, res_ids: { [LEAD]: [] }, withheld: true },
            }),
        };
        createReply.resolve(createResult[outcome]());
        if (!id) {
            await waitForNone(BACK);
            await waitUntil(() => crm.state.entries.some(({ state }) => state === "rejected"));
            const [refused] = await fixture.entries();
            expect(refused.key).toBe(dependent.key);
            expect(refused.reason).toBe("create_withheld");
            expect(refused.value.request.params.args[0]).toEqual([create.key]);
            await contains(".o_crm_offline_status_actions button:text('Review')").click();
            await waitFor(".o_crm_offline_review_entry");
            expect(
                ".o_crm_offline_review_entry p:text('The new opportunity is no longer available to you.')"
            ).toHaveCount(1);
            expect(".o_crm_offline_review_entry button:text('Try again')").toHaveCount(0);
            await contains(
                ".o_crm_offline_review button:text('Close'), .modal:has(.o_crm_offline_review) button:text('Close')"
            ).click();
        } else {
            const moveReply = await waitUntil(() => wire.get(dependent.key), {
                message: "The create reply did not release the dependent move",
            });
            const [rewritten] = await fixture.entries();
            expect(rewritten.key).toBe(dependent.key);
            expect(rewritten.dependency).toBe(undefined);
            expect(rewritten.value.request.params.args).toEqual([[id], { stage_id: 2 }]);
            await waitUntil(() =>
                model.root.records.some(
                    ({ crmPlaceholder, crmPendingMove }) =>
                        crmPlaceholder === create.key && crmPendingMove?.key === dependent.key
                )
            );
            await waitFor(columnHas(2, `${createdCard}:has(${BADGE})`));
            expect(columnHas(1, createdCard)).toHaveCount(0);
            expect(crm.pendingCreate(create.key)).toBe(false);
            expect(crm.getReviewEntry(dependent.key)).toMatchObject({
                action: "move",
                state: "pending",
                leadId: id,
            });
            expect(BACK).toHaveCount(1);
            expect(".modal").toHaveText(/Dock upgrade.*Waiting to send/s);
            expect(STAGE_BUTTON).toHaveCount(0);

            await fixture.disconnect();
            expect(crm.isDegraded()).toBe(true);
            expect(BACK).toHaveCount(1);
            await contains(BACK).click();
            await waitForNone(BACK);
            const opener = await waitFor(columnHas(2, PREVIEW));
            await contains(opener).click();
            await waitFor(BACK);
            expect(".modal").toHaveText(/Dock upgrade.*Waiting to send/s);
            expect(STAGE_BUTTON).toHaveCount(0);
            expect(".modal input, .modal textarea, .modal [contenteditable=true]").toHaveCount(0);

            const dialog = findComponent(
                client,
                ({ constructor }) => constructor.template === "crm.PendingKanbanLeadDialog"
            );
            const { revokedLeadIds } = crm.state;
            crm.state.revokedLeadIds = new Set([...revokedLeadIds, id]);
            expect(crm.getReviewEntry(dependent.key).leadId).toBe(undefined);
            expect(crm.gateDecision("pending_lead", opener).status).toBe("unavailable");
            expect(dialog.pendingLead()).toBe(undefined);
            crm.state.revokedLeadIds = revokedLeadIds;

            lead.write([id], { stage_id: 2 });
            moveReply.resolve(
                outcome === "stale" ? "stale" : lead.web_read([id], moveReply.specification)
            );
            await waitUntil(() => crm.state.entries.length === 0, {
                message: `The ${outcome} move reply did not retire the journal entry`,
            });
            await waitForNone(BACK);
            expect(await fixture.entries()).toEqual([]);
            await fixture.reconnect();
        }
        expect(previewUpdates.join(" ")).not.toMatch(/This lead is no longer available to you/);
        expect(getService("action").currentController.view.type).toBe("kanban");
        if (id) {
            await waitFor(columnHas(2, `${createdCard}:not(:has(${BADGE}))`));
            expect(
                model.root.records
                    .filter(({ resId }) => resId === id)
                    .map(({ group }) => group.value)
            ).toEqual([2]);
        } else {
            await waitForNone(createdCard);
        }
        await animationFrame();
        expect(PREVIEW).toHaveCount(0);
        expect(createdCard).toHaveCount(id ? 1 : 0);
        expect(columnHas(2, createdCard)).toHaveCount(id ? 1 : 0);
        expect(BADGE).toHaveCount(0);
        expect([...wire.keys()]).toEqual(id ? [create.key, dependent.key] : [create.key]);
        expect(calls.writes.map(({ args }) => args)).toEqual(
            calls.writes.map(({ offline }) =>
                offline.op === create.key ? [[], { name: "Dock upgrade" }] : [[id], { stage_id: 2 }]
            )
        );
        expect(calls.online).toEqual([]);
        const readIds = calls.reads.flatMap(({ args }) => args[0]);
        expect(readIds.every(Number.isInteger)).toBe(true);
        if (id) {
            expect(readIds.includes(id)).toBe(false);
            await contains(columnHas(2, createdCard)).click();
            await waitFor(".o_form_view");
            expect(getService("action").currentController.view.type).toBe("form");
            expect(calls.reads.at(-1).args[0]).toEqual([id]);
        }
    });
}
