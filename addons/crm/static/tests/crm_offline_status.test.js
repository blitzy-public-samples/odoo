import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { CRM_OFFLINE_HANDLER } from "@crm/offline/crm_offline_operations";
import { crmOfflineReasons, formatSavedAge } from "@crm/offline/crm_offline_reasons";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { CrmControlPanel } from "@crm/views/crm_control_panel";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
import {
    after,
    animationFrame,
    expect,
    freezeTime,
    getFixture,
    globals,
    mockDate,
    mockLocale,
    press,
    queryAllTexts,
    queryOne,
    queryRect,
    test,
    waitFor,
    waitForNone,
    waitUntil,
} from "@odoo/hoot";
import { Component, xml } from "@odoo/owl";
import {
    allowTranslations,
    contains,
    defineActions,
    defineModels,
    destroyApp,
    fields,
    findComponent,
    getService,
    makeMockServer,
    makeTestApp,
    mockOffline,
    mountView,
    mountWebClient,
    mockService,
    mountWithCleanup,
    models,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { Crypto, importReadKey } from "@web/core/crypto";
import { ConnectionLostError, rpcBus } from "@web/core/network/rpc";
import { RPCCache } from "@web/core/network/rpc_cache";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
import { getOfflineJournal } from "@web/core/offline/offline_scope";
import { x2ManyCommands } from "@web/core/orm_plugin";
import { user } from "@web/core/user";
import { session } from "@web/session";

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
const PAUSED = "Sign in again to send your changes.";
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
    serverState.db = "";
    patchWithCleanup(window, { indexedDB: undefined });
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

function refusedNote(key, noteText, body = noteText) {
    return {
        key,
        state: "rejected",
        reason: "lead_unavailable",
        retryable: true,
        time: Date.parse(`${SAVED_AT}Z`),
        value: {
            kind: "message_post",
            noteText,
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

for (const [preset, panel] of [["desktop", MENU], ["mobile", DIALOG]]) {
    test.tags(preset);
    test(`Show authorized batch targets, a pending create, and the actual sending row in ${preset} Review`, async () => {
        const { crm } = await startStatus();
        const batch = save("batch", 1);
        Object.assign(batch.value.request.params, {
            method: "web_save_multi",
            args: [[1, 2, 3, 4], [{ stage_id: 8 }, { stage_id: 9 }, { stage_id: 8 }, { stage_id: 9 }]],
        });
        const blocked = save("blocked", "refused-create", { stage_id: 8 }, {
            state: "blocked",
            dependency: "refused-create",
        });
        patchWithCleanup(crm, {
            async readReviewLeads(ids) {
                expect.step(ids);
                return new Map([[1, "Orchard"], [4, "Harbor"]]);
            },
        });
        await mountWithCleanup(CrmOfflineStatus, {
            props: { leadId: 4, fields: { stage_id: { string: "Stage" } } },
        });
        crm.state.revokedLeadIds = new Set([2]);
        crm.state.entries = [batch, save("new", null, { name: "<New opportunity>" }), blocked];
        await animationFrame();
        const targets = [1, 3, 4].map((id) => ({ id, fields: ["stage_id"] }));
        expect(liveMessages()).toInclude("Waiting to send: Stage");
        expect(crm.getEntries()[0].targets).toEqual(targets);
        await contains(REVIEW).click();
        const moved = `${reviewRow(panel, "Move to another stage")}:has(span:text('Orchard and Harbor'))`;
        const created = reviewRow(panel, "Create an opportunity");
        await waitFor(moved);
        expect.verifySteps([[1, 3, 4]]);
        expect(`${moved} span[dir=auto]`).toHaveText("Orchard and Harbor");
        expect(`${moved} ${OPEN}, ${created} ${OPEN}`).toHaveCount(0);
        expect(`${created} span[dir=auto]`).toHaveText("<New opportunity>");
        expect(panel).toHaveText(/Waits for: Create an opportunity/);
        expect(`${moved} .fw-semibold`).toHaveText("Waiting to send");
        crm.offline.keyedSending.set({ name: "other", key: "batch", resend: true });
        await animationFrame();
        expect(`${moved} .fw-semibold`).toHaveText("Waiting to send");
        crm.offline.keyedSending.set({ name: "crm", key: "batch", resend: true });
        await animationFrame();
        expect(liveMessages()).toInclude("Sending 1 of 2");
        expect(`${moved} .fw-semibold`).toHaveText("Sending");
        expect(`${created} .fw-semibold`).toHaveText("Waiting to send");
        crm.offline.keyedSending.set(null);
        await animationFrame();
        expect(`${moved} .fw-semibold`).toHaveText("Waiting to send");

        const shared = save("shared", 1, { stage_id: 8 });
        shared.value.request.params.args[0] = [1, 2, 3, 4];
        crm.state.entries = [shared];
        await animationFrame();
        expect(crm.getEntries()[0].targets).toEqual(targets);
        expect(liveMessages()).toInclude("Waiting to send: Stage");
    });
}

test.tags("desktop");
test("Review keeps rejected selections and authored feedback as plain text", async () => {
    const { crm } = await startStatus();
    const feedback = "<p>First &amp; second<br/>Third</p><p>&lt;em&gt;Literal&lt;/em&gt;</p>";
    const loss = save("loss", 2, {}, {
        state: "rejected",
        reason: "lead_unavailable",
        value: {
            kind: "lost",
            request: { params: { lead_ids: [2], lost_reason_id: 7, lost_feedback: feedback } },
        },
    });
    patchWithCleanup(crm, {
        async readReviewLeads(ids) {
            expect.step(ids);
            return new Map();
        },
    });
    await mountPanel();
    crm.state.entries = [
        save("edit", 1, {
            stage_id: 8,
            user_id: 12,
            tag_ids: [x2ManyCommands.link(13), x2ManyCommands.unlink(14)],
        }, { state: "rejected", reason: "refused" }),
        loss,
        refusedNote("note", "Note with emphasis", "<p>Wire note with <strong>markup</strong></p>"),
        refusedNote("wire-only-note", undefined, "<p>Wire-only note</p>"),
    ];
    await contains(REVIEW).click();
    const input = ".o_crm_offline_review_input";
    expect(queryAllTexts(`${reviewRow(MENU, "Edit a lead")} ${input}`)).toEqual([
        "Stage: 8", "Salesperson: 12", "Tags: Add 13 and Remove 14",
    ]);
    expect(queryAllTexts(`${reviewRow(MENU, "Mark as lost")} ${input}`)).toEqual([
        "Lost Reason: 7", "First & second", "Third", "<em>Literal</em>",
    ]);
    const notes = reviewRow(MENU, "Log a note");
    expect(notes).toHaveCount(2);
    expect(queryAllTexts(`${notes} ${input}`)).toEqual(["Note with emphasis"]);
    expect(`${MENU} ${input} *`).toHaveCount(0);
    expect(`${MENU} ${OPEN}`).toHaveCount(0);
    expect.verifySteps([]);
    expect(loss.value.request.params.lost_feedback).toBe(feedback);
});

for (const { preset, panel, action, button, message, failure } of [
    { preset: "desktop", panel: MENU, action: "open", button: OPEN, message: "This lead could not be opened." },
    { preset: "desktop", panel: MENU, action: "discard", button: DISCARD, message: "This change could not be discarded.", failure: false },
    { preset: "mobile", panel: DIALOG, action: "retry", button: RETRY, message: "This change still could not be sent.", failure: { refused: true } },
]) {
    test.tags(preset);
    test(`Keep ${action} failures local and prevent repeat input in Review`, async () => {
        const { crm, scope } = await startStatus();
        const settlement = Promise.withResolvers();
        const afterOwnerEnd = Promise.withResolvers();
        let response = settlement.promise;
        const attempt = () => {
            expect.step(action);
            return response;
        };
        patchWithCleanup(crm, { readReviewLeads: async () => new Map([[1, "Orchard"]]) });
        patchWithCleanup(crm.action, { doAction: attempt });
        patchWithCleanup(crm.offline, { discardKeyed: attempt, retryKeyed: attempt });
        await mountWithCleanup(CrmOfflineStatus);
        crm.state.entries = [
            save("edit", 1),
            refusedNote("note", "Own note"),
        ];
        await contains(REVIEW).click();
        const row = reviewRow(panel, action === "open" ? "Edit a lead" : "Log a note");
        const control = `${row} ${button}`;
        const feedback = `${row} [role=status]`;
        const target = await waitFor(control);
        target.click();
        target.click();
        await animationFrame();
        expect.verifySteps([action]);
        expect(control).not.toBeEnabled();
        expect(`${row} [role=group]`).toHaveAttribute("aria-busy", "true");
        if (action === "open") {
            settlement.reject(new Error("Navigation failed"));
        } else {
            settlement.resolve(failure);
        }
        await animationFrame();
        expect(feedback).toHaveText(message);
        expect(control).toBeEnabled();
        expect(`${row} [role=group]`).toHaveAttribute("aria-busy", "false");
        expect(liveMessages()).not.toInclude(message);
        if (action === "retry") {
            expect(crm.isDegraded()).toBe(false);
            response = afterOwnerEnd.promise;
            await contains(control).click();
            expect.verifySteps([action]);
            expect(feedback).toHaveText("");
            crm.onOwnerEnded(scope, "versionchange");
            afterOwnerEnd.resolve(failure);
            await animationFrame();
            expect(`${panel} .o_crm_offline_review`).toHaveText(LOCKED);
            expect(`${panel} [role=status]`).toHaveCount(0);
        }
    });
}

test.tags("mobile");
test("Keep English Review paragraphs left to right in an RTL dialog", async () => {
    const setOffline = mockOffline();
    const { crm } = await startStatus();
    await mountWithCleanup(CrmOfflineStatus);
    crm.state.persistence = false;
    crm.state.evicted = true;
    await setOffline(true);
    await contains(REVIEW).click();
    const dialog = await waitFor(DIALOG);
    dialog.setAttribute("dir", "rtl");
    const paragraphs = `${DIALOG} .o_crm_offline_review p`;
    const expectEnglish = (texts) => {
        expect(queryAllTexts(paragraphs)).toEqual(texts);
        for (const text of texts) {
            const paragraph = `${paragraphs}:text('${text}')`;
            expect(paragraph).toHaveAttribute("dir", "auto");
            expect(paragraph).toHaveStyle({ direction: "ltr" });
        }
    };
    expect(dialog).toHaveStyle({ direction: "rtl" });
    expectEnglish([STORAGE, EVICTED]);
    expect(`${DIALOG} .o_crm_offline_review_entries`).toHaveCount(0);

    crm.state.entries = [refusedNote("refused", "Own note")];
    await animationFrame();
    expectEnglish([STORAGE, EVICTED, "This lead is no longer available to you.", "Your input"]);

    crm.onOwnerEnded(crm.owner, "versionchange");
    await animationFrame();
    expectEnglish([LOCKED]);
});

function isolateReviewStorage() {
    const factory = window.indexedDB;
    const { BroadcastChannel } = window;
    const prefix = `hoot-crm-review-${Reflect.get(globals, "crypto", window).randomUUID()}`;
    const connections = new Set();
    const channels = new Set();
    const names = new Set();
    patchWithCleanup(window, {
        BroadcastChannel: class extends BroadcastChannel {
            constructor(name) {
                super(`${prefix}-${name}`);
                channels.add(this);
            }
        },
    });
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (name !== "offline_queue" && name !== "crm_offline") {
                return super.open(name, ...args);
            }
            const localName = `${prefix}-${name}`;
            const request = super.open(localName, ...args);
            names.add(localName);
            request.addEventListener("success", () => connections.add(request.result));
            return request;
        },
    });
    after(async () => {
        for (const channel of channels) {
            channel.close();
        }
        for (const connection of connections) {
            connection.close();
        }
        await Promise.all([...names].map((name) => new Promise((resolve, reject) => {
            const request = factory.deleteDatabase(name);
            request.onsuccess = resolve;
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error(`Test database is still open: ${name}`));
        })));
    });
}

async function startDurableReview() {
    isolateReviewStorage();
    const crypto = Reflect.get(globals, "crypto", window);
    const readSecret = "31".repeat(32);
    patchWithCleanup(window, {
        get crypto() {
            return crypto;
        },
    });
    freezeTime();
    patchWithCleanup(session, { browser_cache_secret: readSecret });
    const setOffline = mockOffline();
    onRpc("/web/session/get_session_info", () => ({
        db: session.db,
        uid: user.userId,
        is_internal_user: true,
        registry_hash: session.registry_hash,
        user_companies: {
            allowed_companies: Object.fromEntries(serverState.companies.map((c) => [c.id, c])),
            current_company: serverState.companies[0].id,
        },
    }));
    onRpc("/crm/offline/ready", () => ({
        ready: true,
        v: 1,
        registry_hash: session.registry_hash,
        access_signature: "review-test",
        onchange_fields: [],
        unsafe_paths: [],
        wrap_key: "42".repeat(32),
    }));
    mockService("crm_offline", { isCrmAction: () => true });
    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    const { offline, owner } = crm;
    const journal = await getOfflineJournal();
    after(() => {
        destroyApp();
        journal.close();
    });
    expect(owner).toMatchObject({ db: session.db, uid: user.userId, state: "active" });
    const { revision } = await journal.getKeys(owner);
    expect(await journal.updateKeys(owner, { readKey: await importReadKey(readSecret) }, revision)).toBe(true);
    expect((await offline.revalidateKeyed(CRM_OFFLINE_HANDLER))?.ready).toBe(true);
    await setOffline(true);
    const reader = await openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
    after(() => reader.close());
    const read = () => reader.list(owner);
    async function enqueue(args, dependency) {
        let entry;
        expect(await offline.submit(CRM_OFFLINE_HANDLER, {
            kind: "call_kw",
            params: {
                model: LEAD,
                method: "web_save",
                args,
                kwargs: { context: user.context, specification: {} },
            },
            dependency,
            onQueued: (queued) => { entry = queued; },
        })).toEqual({ queued: true });
        return entry;
    }
    return { crm, journal, owner, read, enqueue };
}

test.tags("desktop");
test("Review retries after later journal entries and discards only refused work", async () => {
    const { crm, journal, owner, read, enqueue } = await startDurableReview();
    const edit = await enqueue([[1], { name: "Retry this change" }]);
    const create = await enqueue([[], { name: "Refused opportunity" }]);
    const move = await enqueue([[create.key], { stage_id: 8 }], create.key);
    const independent = await enqueue([[2], { priority: "1" }]);
    for (const entry of [edit, create]) {
        expect(await journal.settle(owner, entry.key, {
            state: "rejected",
            reason: "refused",
            retryable: true,
        })).toBe(true);
    }
    const entries = await read();
    expect(entries.map(({ key, state, retryable }) => [key, state, retryable])).toEqual([
        [edit.key, "rejected", true],
        [create.key, "rejected", true],
        [move.key, "blocked", undefined],
        [independent.key, "pending", undefined],
    ]);
    expect(entries[2].dependency).toBe(create.key);
    await crm.refreshEntries(crm.offline.keyedRevision());
    await mountPanel();
    await contains(REVIEW).click();
    const editRow = reviewRow(MENU, "Edit a lead");
    const refusedEditRow = `${editRow}:has(.fw-semibold:text('Not sent'))`;
    const pendingRow = `${editRow}:has(.fw-semibold:text('Waiting to send'))`;
    const createRow = reviewRow(MENU, "Create an opportunity");
    const moveRow = reviewRow(MENU, "Move to another stage");
    await waitFor(pendingRow);
    for (const row of [refusedEditRow, createRow]) {
        expect(`${row} ${RETRY}`).toBeEnabled();
        expect(queryAllTexts(`${row} ${RETRY} span`)).toEqual([
            "Try again", "Sends after your later changes.",
        ]);
        expect(`${row} ${DISCARD}`).toBeEnabled();
        expect(`${row} ${OPEN}`).toHaveCount(0);
    }
    expect(`${moveRow} p:text('Waits for: Create an opportunity')`).toHaveCount(1);
    expect(`${moveRow} ${DISCARD}`).toBeEnabled();
    expect(`${moveRow} ${RETRY}, ${moveRow} ${OPEN}`).toHaveCount(0);
    expect(`${pendingRow} ${RETRY}, ${pendingRow} ${DISCARD}`).toHaveCount(0);
    expect(await crm.discard(independent.key)).toBe(false);
    expect(await read()).toEqual(entries);

    await contains(`${refusedEditRow} ${RETRY}`).click();
    await waitUntil(() => crm.getEntries().length === entries.length + 1);
    const afterRetry = await read();
    const retry = afterRetry.at(-1);
    expect(afterRetry.slice(0, -1)).toEqual(entries);
    expect(entries.map(({ key }) => key)).not.toInclude(retry.key);
    expect(retry).toMatchObject({ seq: independent.seq + 1, state: "pending", value: edit.value });
    expect(retry.retryable).toBe(undefined);

    await contains(`${createRow} ${DISCARD}`).click();
    await waitForNone(`${createRow}, ${moveRow}`);
    expect(await read()).toEqual([entries[0], entries[3], retry]);

    expect(await journal.settle(owner, independent.key, { state: "paused", reason: "owner_mismatch" })).toBe(true);
    await crm.refreshEntries(crm.offline.keyedRevision());
    await waitForNone(REVIEW);
    expect(liveMessages()).toEqual(["Sign in as yourself to send these changes."]);
    expect(`${MENU} ${RETRY}, ${MENU} ${DISCARD}`).toHaveCount(0);
    expect(await crm.discard(independent.key)).toBe(false);
    expect(await read()).toEqual([
        entries[0], { ...entries[3], state: "paused", reason: "owner_mismatch" }, retry,
    ]);
});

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
    { source: "ram", preset: "mobile", seed: "2026-02-04T14:07:00", age: "Saved at 14:07" },
    { source: "disk", preset: "desktop", seed: "2026-02-03T00:05:00", age: "Saved Tue 00:05" },
]) {
    test.tags(preset);
    test(`Keep the ${source.toUpperCase()} age until the network confirms the same lead`, async () => {
        const { crm } = await startStatus({ scopedApp: preset === "desktop" });
        patchWithCleanup(luxon.Settings, { defaultLocale: "en-US" });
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
        mockDate("2026-02-04T15:30:00", "Etc/UTC");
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

test("Use the saved weekday in the user's locale", () => {
    allowTranslations();
    mockDate(SAVED_AT, "Etc/UTC");
    patchWithCleanup(luxon.Settings, { defaultLocale: "fr-FR" });
    expect(formatSavedAge(Date.parse(`${EARLIER}Z`))).toBe("Saved mar. 10:42");
});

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
        getUnavailableReasons: () => [{ kind: "connection_action", reasons: ["needs_connection"] }],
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
    expect(`${reasons} strong`).toHaveText("Other actions:");
    expect(`${reasons} bdi`).toHaveText("Needs a connection.");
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
    const reasons = `${STATUS} .o_crm_offline_status_reasons li`;
    expect(`${reasons}:has(strong:text('Search:')) bdi`).toHaveText("Search needs a connection.");
    expect(`${reasons}:has(strong:text('Progress filter:')) bdi`).toHaveText("Search needs a connection.");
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
test("Review authorized leads and route actions in the desktop menu", async () => {
    const { crm } = await startStatus();
    const visible = save("visible", 1);
    const hidden = save("hidden", 2, { priority: "1" });
    const refused = save("create", null, { name: "Own opportunity" }, { state: "rejected", reason: "state" });
    const blocked = save("move", null, { stage_id: 8 }, {
        creates: false,
        state: "blocked",
        dependency: refused.key,
    });
    const note = refusedNote("note", "<em>My note</em>", "<p>&lt;em&gt;My note&lt;/em&gt;</p>");
    const retriedNote = { ...note, key: "new-note", state: "pending", reason: undefined };
    patchWithCleanup(crm, {
        readReviewLeads(ids) {
            expect.step(ids);
            return new Map([[1, "Harbor"]]);
        },
    });
    patchWithCleanup(crm.offline, {
        retryKeyed(handler, key) {
            expect.step([handler, key]);
            crm.state.entries = [...crm.state.entries, retriedNote];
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
    expect(`${blockedRow} ${RETRY}, ${refusedRow} ${RETRY}, ${refusedRow} ${OPEN}, ${noteRow} ${OPEN}`).toHaveCount(0);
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
    const pendingNote = `${noteRow}:has(span:text('Waiting to send'))`;
    await waitFor(pendingNote);
    expect.verifySteps([[CRM_OFFLINE_HANDLER, note.key], [1, 2, 9]]);
    expect(`${pendingNote} ${RETRY}, ${pendingNote} ${DISCARD}`).toHaveCount(0);
    expect(`${noteRow}:has(span:text('Not sent')) ${RETRY}`).toHaveCount(1);
    expect(crm.getEntries().at(-1).key).toBe(retriedNote.key);
    await contains(`${refusedRow} ${DISCARD}`).click();
    await waitForNone(`${refusedRow}, ${blockedRow}`);
    expect.verifySteps([[CRM_OFFLINE_HANDLER, refused.key]]);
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
    await waitForNone(MENU);
    expect.verifySteps([[1], [LEAD, 1]]);
    expect(MENU).toHaveCount(0);
});

for (const input of ["pointer", "keyboard"]) {
    test.tags("mobile");
    test(`Open the saved pipeline form from Review by ${input}`, async () => {
        defineModels([StatusStage, StatusLead]);
        const actionId = 17;
        defineActions([{
            id: actionId,
            xml_id: "crm.crm_lead_action_pipeline",
            name: "Pipeline",
            res_model: LEAD,
            context: { default_type: "opportunity" },
            cache: true,
            views: [[false, "kanban"], [false, "form"]],
        }]);
        const setOffline = mockOffline();
        onRpc(LEAD, "get_views", ({ kwargs }) => {
            expect.step(kwargs.options.action_id);
        });
        const { crm, server } = await startStatus();
        const [id] = server.env[LEAD].create([{ name: "Harbor" }]);
        Object.assign(server.env[LEAD]._views, {
            kanban: `<kanban js_class="crm_kanban">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            form: `<form js_class="crm_form"><field name="name"/></form>`,
        });
        const webClient = await mountWebClient();
        await crm.action.doAction(actionId);
        await contains(".o_kanban_record:text('Harbor')").click();
        const name = ".o_form_view .o_field_widget[name='name']";
        await waitFor(`${name} input`);
        expect(`${name} input`).toHaveValue("Harbor");
        expect.verifySteps([actionId]);
        await crm.action.restore();
        const controller = findComponent(webClient, (c) => c instanceof crmKanbanView.Controller);
        const search = controller.env.searchModel;
        const { domain, groupBy } = controller.model.root;
        const pipeline = {
            actionId, path: "/odoo/crm", viewType: "kanban", teamId: false,
            search: search.getCurrentSearch(), searchState: search.exportState(), domain, groupBy,
            savedAt: Date.now(),
        };
        search.state.savedPipeline = { generation: crm.generation, pipeline };
        const snapshot = {
            data: { records: [{ id, name: "Harbor" }], specification: { name: {} } },
            savedAt: Date.now(),
        };
        patchWithCleanup(crm, {
            readSaved(method, args, ...rest) {
                if (method === "getLead" && args[0] === id && this.canUseSavedData()) {
                    return Promise.resolve(snapshot);
                }
                return super.readSaved(method, args, ...rest);
            },
        });
        crm.state.entries = [save("edit", id)];
        await setOffline(true);
        await contains(REVIEW).click();
        const open = `${DIALOG} ${OPEN}`;
        await waitFor(open);
        expect(open).toBeEnabled();
        expect(`${DIALOG} main`).not.toHaveAttribute("aria-disabled");
        if (input === "keyboard") {
            queryOne(open).focus();
            expect(open).toBeFocused();
            await press("Enter");
        } else {
            await contains(open).click();
        }
        await waitFor(name);
        expect(name).toHaveText("Harbor");
        await waitForNone(DIALOG);
        expect(DIALOG).toHaveCount(0);
        expect(crm.action.currentController.action.id).toBe(actionId);
        expect(crm.action.currentController.props.resId).toBe(id);
        expect.verifySteps([]);
    });
}

test.tags("desktop");
test("Status and the Review overlay follow Odoo dark context tokens", async () => {
    const { crm } = await startStatus();
    const fixture = getFixture();
    fixture.style.color = "var(--body-color)";
    fixture.style.backgroundColor = "var(--body-bg)";
    await mountPanel();
    crm.state.entries = [save("waiting", 1)];
    await contains(REVIEW).click();
    const panel = `${MENU} .o_crm_offline_review`;
    const row = reviewRow(MENU, "Edit a lead");
    await waitFor(row);
    queryOne(MENU).style.setProperty("--popover-bg", "var(--body-bg)");

    function expectTheme() {
        const { color, backgroundColor } = getComputedStyle(fixture);
        const inherited = { color, backgroundColor: "rgba(0, 0, 0, 0)" };
        expect(STATUS).toHaveStyle(inherited);
        expect(`${LIVE} > span`).toHaveStyle(inherited);
        expect(MENU).toHaveStyle({ color, backgroundColor });
        expect(panel).toHaveStyle(inherited);
        expect(`${row} strong`).toHaveStyle(inherited);
        return { color, backgroundColor };
    }

    const light = expectTheme();
    fixture.style.setProperty("--body-color", "var(--light)");
    fixture.style.setProperty("--body-bg", "var(--dark)");
    const dark = expectTheme();
    expect(dark.color).not.toBe(light.color);
    expect(dark.backgroundColor).not.toBe(light.backgroundColor);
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
    expect(liveMessages()).toEqual([PAUSED]);
    expect(REVIEW).toHaveCount(0);
    expect(`${DIALOG} .o_crm_offline_review`).toHaveText(PAUSED);
    expect(`${DIALOG} .o_crm_offline_review_entry, ${DIALOG} ${OPEN}, ${DIALOG} ${RETRY}, ${DIALOG} ${DISCARD}`).toHaveCount(0);

    crm.onOwnerEnded(scope, "versionchange");
    await animationFrame();
    expect(String(crm.state.reason)).toBe(LOCKED);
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
