import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import {
    CrmKanbanRecordQuickCreate,
    CrmQuickCreateModel,
} from "@crm/offline/crm_kanban_quick_create";
import { CrmKanbanRecord } from "@crm/offline/crm_kanban_record";
import { crmOfflineReasons } from "@crm/offline/crm_offline_reasons";
import { CrmKanbanRenderer } from "@crm/views/crm_kanban/crm_kanban_renderer";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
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
} from "@web/../tests/web_test_helpers";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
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

class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
    _records = [
        { id: 1, name: "New" },
        { id: 2, name: "Qualified" },
    ];
}

class Lead extends models.Model {
    _name = LEAD;
    name = fields.Char({ required: true });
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
            <kanban js_class="crm_kanban" default_group_by="stage_id"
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

defineCrmModels();
defineModels([Stage, Lead]);
defineActions(
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((id) => ({
        id,
        xml_id: PIPELINE,
        path: "crm",
        name: "Pipeline",
        res_model: LEAD,
        cache: true,
        context: { ...DEFAULTS, test_pipeline: id },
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

async function setup(actionId, { offline = true, warm = true, warmSource = false } = {}) {
    const setOffline = mockOffline();
    const calls = { onchange: [], online: [], ready: [], writes: [], reads: [] };
    const wire = new Map();
    let journal;
    let holdIntake;
    let intakeStarted;
    let failIntake = false;
    patchWithCleanup(journalPrototype, {
        async intake() {
            journal = this;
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
    mockService("crm_offline", { isPhoneOrApp: () => false });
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
    onRpc(READY, () => {
        calls.ready.push(true);
        return {
            ready: true,
            registry_hash: HASH,
            v: 1,
            unsafe_paths: [],
            onchange_fields: [],
            access_signature: "test-access",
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
            requests.push(params);
        });
    }
    onRpc(SAVE, async (request) => {
        const { id, params } = await request.json();
        const key = params.offline.op;
        calls.writes.push(params);
        if (!wire.has(key)) {
            wire.set(key, { id, specification: params.kwargs.specification, ...Promise.withResolvers() });
        }
        return wire.get(key).promise;
    });
    after(() => {
        holdIntake?.resolve();
        for (const reply of wire.values()) {
            reply.resolve(false);
        }
    });
    const client = await mountWebClient();
    const crm = getService("crm_offline");
    await crm.initialization;
    if (offline) {
        await crm.offline.revalidateKeyed("crm");
    }
    await getService("action").doAction(actionId);
    await waitFor(".o_kanban_record");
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
        if (warm) {
            await contains(".o-kanban-button-new").click();
            await waitFor(FORM);
            await contains(`${FORM} .o_kanban_cancel`).click();
        }
        await setOffline(true);
        if (warm) {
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
        pauseIntake() {
            holdIntake = Promise.withResolvers();
            intakeStarted = Promise.withResolvers();
            return { started: intakeStarted.promise, release: holdIntake.resolve };
        },
        failNextIntake() {
            failIntake = true;
        },
        entries: () => (journal ? journal.list(crm.owner) : []),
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

async function stageMove(fixture, key) {
    const { controller } = fixture;
    const root = controller.model.root;
    await root.moveRecords([key], null, root.groups.find(({ value }) => value === 2).id);
    await waitFor(columnHas(2, PREVIEW));
}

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

test("An unsaved quick-create view leaves no pending card", async () => {
    const fixture = await setup(2, { warm: false });
    const { controller, calls, crm } = fixture;
    const group = controller.model.root.groups[0];
    await controller.quickCreateState.openQuickCreate(group.id);
    expect(crm.state.reason).toBe(crmOfflineReasons.not_saved);
    expect(FORM).toHaveCount(0);
    expect(await fixture.entries()).toEqual([]);
    expect(calls.onchange).toEqual([]);
    expect(calls.online).toEqual([]);
    expect(calls.writes).toEqual([]);
});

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
    card.focus();
    expect(document.activeElement).toBe(preview);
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
    mockTouch(true);
    await contains(PREVIEW).click();
    await waitFor(BACK);
    const modal = queryOne('.modal[role="dialog"]');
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
        /Dock upgrade.*Waiting to send.*rep@example\.invalid.*Available after this opportunity is sent\./s
    );
    expect(".modal input, .modal textarea, .modal [contenteditable=true]").toHaveCount(0);
    await contains(BACK).click();
    await waitForNone(BACK);
    await contains(PREVIEW).click();
    crm.state.awaitingScope = true;
    await animationFrame();
    expect(".modal").toHaveText(/This lead is no longer available to you\./);
    expect(".modal dd").toHaveCount(0);
    expect(PREVIEW).toHaveCount(0);
    expect(calls.reads).toEqual([]);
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
    const fixture = await setup(8);
    const { calls, controller, crm } = fixture;
    await openQuickCreate(fixture);
    await contains(field("name")).edit("Keyboard move", { confirm: "tab" });
    await contains(ADD).click();
    const preview = await waitFor(columnHas(1, PREVIEW));
    const [create] = await fixture.entries();
    const target = await focusPendingStage(preview);
    expect(STAGE_BUTTON).toHaveCount(1);
    expect(target).toHaveText("Qualified");
    expect(target).toHaveAttribute("data-available-offline");
    expect(target).not.toHaveAttribute("aria-disabled", "true");
    await press("Enter");
    await waitFor(columnHas(2, PREVIEW));
    const [, dependent] = await fixture.entries();
    expect(dependent.dependency).toBe(create.key);
    expect(dependent.value.request.params.args).toEqual([[create.key], { stage_id: 2 }]);
    expect(columnHas(1, PREVIEW)).toHaveCount(0);
    expect(STAGE_BUTTON).toHaveCount(1);
    expect(STAGE_BUTTON).toHaveText("New");
    expect(BACK).toBeFocused();
    const staleTarget = queryOne(STAGE_BUTTON);
    crm.beginLoad("view");
    staleTarget.click();
    await controller.model.mutex.getUnlockedDef();
    await waitForNone(STAGE_BUTTON);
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
    const fixture = await setup(9);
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
    expect(snapshot.groups[0].__records.some((record) => record.id === id)).toBe(true);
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
    await contains(".o_crm_offline_status_actions button:text('Review')").click();
    await waitFor(".o_crm_offline_review_entry");
    expect(".o_crm_offline_review_entry").toHaveText(/Odoo refused this change/);
    expect(".o_crm_offline_review_entry").not.toHaveText(/Cannot create this opportunity/);
    expect(getService("action").currentController.view.type).toBe("kanban");
    expect(calls.reads).toEqual([]);
    expect(crm.ownerActive).toBe(true);
});

const settlements = [
    ["save", "Send the move after a successful create"],
    ["receipt", "Send the move using the ID in a duplicate receipt"],
    ["withheld", "Refuse the move when a receipt withholds the ID"],
];
for (const [index, [outcome, title]] of settlements.entries()) {
    test(title, async () => {
        const fixture = await setup(4 + index, { warmSource: true });
        const { calls, controller, crm, lead, wire } = fixture;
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

        const previousLoad = model.crmLoad;
        const senderLocked = Promise.withResolvers();
        const releaseSender = Promise.withResolvers();
        after(releaseSender.resolve);
        const senderLock = navigator.locks.request("offline-keyed-send", () => {
            senderLocked.resolve();
            return releaseSender.promise;
        });
        await senderLocked.promise;
        await fixture.reconnect();
        await waitUntil(() => model.crmLoad !== previousLoad && model.crmLoad?.network, {
            message: "Pipeline did not refresh before the sender was released",
        });
        releaseSender.resolve();
        await senderLock;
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
        const id =
            outcome === "withheld" ? null : lead.create({ name: "Dock upgrade", stage_id: 1 });
        createReply.resolve(
            outcome === "save"
                ? lead.web_read([id], createReply.specification)
                : {
                      offline_applied: {
                          key: create.key,
                          res_ids: { [LEAD]: id ? [id] : [] },
                          withheld: !id,
                      },
                  }
        );
        await waitForNone(BACK);
        expect(previewUpdates.join(" ")).not.toMatch(/This lead is no longer available to you/);
        expect(getService("action").currentController.view.type).toBe("kanban");
        if (!id) {
            await waitUntil(() => crm.state.entries.some(({ state }) => state === "rejected"));
            const [refused] = await fixture.entries();
            expect(refused.key).toBe(dependent.key);
            expect(refused.reason).toBe("create_withheld");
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
            const moveReply = await waitUntil(() => wire.get(dependent.key));
            const [rewritten] = await fixture.entries();
            expect(rewritten.key).toBe(dependent.key);
            expect(rewritten.dependency).toBe(undefined);
            expect(rewritten.value.request.params.args).toEqual([[id], { stage_id: 2 }]);
            lead.write([id], { stage_id: 2 });
            moveReply.resolve(lead.web_read([id], moveReply.specification));
            await waitUntil(() => crm.state.entries.length === 0);
            expect(await fixture.entries()).toEqual([]);
        }
        const createdCard = ".o_kanban_record:contains('Dock upgrade')";
        await model.load();
        if (id) {
            await waitFor(columnHas(2, createdCard));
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
