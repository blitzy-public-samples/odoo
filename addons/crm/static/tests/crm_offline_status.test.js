import { crmModels, defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { crmOfflineReasons, formatSavedAge } from "@crm/offline/crm_offline_reasons";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { CrmControlPanel } from "@crm/views/crm_control_panel";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
import { crmListView } from "@crm/views/crm_list/crm_list_view";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import {
    after,
    animationFrame,
    before,
    describe,
    expect,
    freezeTime,
    getFixture,
    globals,
    mockDate,
    mockLocale,
    press,
    queryAll,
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
    fields,
    findComponent,
    getService,
    makeMockServer,
    makeTestApp,
    MockServer,
    mockOffline,
    mountView,
    mountWebClient,
    mockService,
    mountWithCleanup,
    models,
    onRpc,
    pagerNext,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { Crypto, importReadKey } from "@web/core/crypto";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import { RPCCache } from "@web/core/network/rpc_cache";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { getOfflineJournal, registerOnlineOwner } from "@web/core/offline/offline_scope";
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

async function startStatus({ scopedApp = false, trackAction = false } = {}) {
    durableStorage.setup();
    const crypto = Reflect.get(globals, "crypto", window);
    const readSecret = "31".repeat(32);
    patchWithCleanup(window, { get crypto() { return crypto; } });
    patchWithCleanup(session, { browser_cache_secret: readSecret });
    mockLocale("en-GB");
    mockDate(SAVED_AT, "Etc/UTC");
    freezeTime();
    patchWithCleanup(OfflinePlugin.prototype, { revalidateKeyed: async () => null });
    onRpc("/web/session/get_session_info", () => ({
        db: session.db,
        uid: user.userId,
        is_internal_user: true,
        registry_hash: session.registry_hash,
        user_companies: {
            allowed_companies: Object.fromEntries(
                serverState.companies.map((company) => [company.id, company])
            ),
            current_company: serverState.companies[0].id,
        },
    }));
    onRpc("/crm/offline/ready", () => ({
        ready: true,
        registry_hash: session.registry_hash,
        v: 1,
        onchange_fields: [],
        unsafe_paths: [],
        access_signature: "test-access",
        wrap_key: "12".repeat(32),
    }));
    mockService("crm_offline", {
        ...(!trackAction && { isCrmAction: () => true }),
        refreshEntries: async () => {},
        restoreIntakeReadiness: async () => {},
    });
    const server = await makeMockServer();
    const scope = await registerOnlineOwner();
    const journal = await durableStorage.getJournal();
    const { revision } = await journal.getKeys(scope);
    await journal.updateKeys(scope, { readKey: await importReadKey(readSecret) }, revision);
    const app = await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    patchWithCleanup(luxon.Settings, { defaultLocale: "en-GB" });
    patchWithCleanup(crm, { isCrmApp: () => scopedApp });
    patchWithCleanup(crm.offline, {
        getKeyedReadiness: () => crm.ownerActive
            ? { ready: true, owner: scope, registryHash: session.registry_hash }
            : null,
    });
    crm.env.bus.trigger("ACTION_MANAGER:UI-UPDATED");
    return { app, crm, server, scope };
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

function saveReceipt({ key }, id) {
    return { offline_applied: { key, res_ids: { [LEAD]: [id] }, withheld: false } };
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
        const leadLookups = [];
        patchWithCleanup(crm, {
            async readReviewLeads(ids) {
                leadLookups.push(ids);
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
        expect(leadLookups).toInclude([1, 3, 4]);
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
        for (const ids of leadLookups) {
            expect(ids).toEqual([1, 3, 4]);
        }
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

test.tags("desktop");
test("Review projects Lost feedback and legacy notes without parsing their wire HTML", async () => {
    const { crm } = await startStatus();
    await mountPanel();
    const parsedFeedback = [];
    const recordParse = (value, api) => {
        if (/Approval:|data-preview="legacy"/.test(String(value))) {
            parsedFeedback.push(api);
        }
    };
    patchWithCleanup(DOMParser.prototype, {
        parseFromString(value, type) {
            recordParse(value, "DOMParser");
            return super.parseFromString(value, type);
        },
    });
    patchWithCleanup(Element.prototype, {
        set innerHTML(value) {
            recordParse(value, "innerHTML");
            super.innerHTML = value;
        },
    });
    const feedbacks = [
        "<p>Approval: &lt;limit&gt; &amp; &#x27;terms&#x27;<br><br>Keep &amp;lt; literal</p>",
        '<div title="Price > cost">Approval: <strong>offer</strong><br class="line" />' +
            '<div>Estimate&nbsp;&quot;Caf&#233;&quot;</div>Next</div><ul><li>Call</li><li>Check &#x1f642;</li></ul>',
    ];
    const legacy = refusedNote("legacy", undefined,
        '<div data-preview="legacy">Call <strong>next</strong> week</div>' +
        '<!-- draft metadata --><div><a href="/crm/notes/123">Review plans</a> &amp;lt; later</div>');
    legacy.value.request.params.context = { allowed_company_ids: crm.companySelection };
    crm.state.entries = [...feedbacks.map((lostFeedback, index) => save(`loss-${index}`, index + 1, {}, {
        state: "rejected",
        reason: "lead_unavailable",
        value: {
            kind: "lost",
            request: { params: { lead_ids: [index + 1], lost_reason_id: 7, lost_feedback: lostFeedback } },
        },
    })), legacy];
    await contains(REVIEW).click();
    const rows = reviewRow(MENU, "Mark as lost");
    const input = `${rows} .o_crm_offline_review_input`;
    await waitFor(input);
    expect(rows).toHaveCount(2);
    expect(queryAll(input).map(({ textContent }) => textContent)).toEqual([
        "Lost Reason: 7", "Approval: <limit> & 'terms'", "Keep &lt; literal",
        "Lost Reason: 7", "Approval: offer", 'Estimate\u00a0"Café"', "Next", "Call", "Check 🙂",
    ]);
    expect(`${input} *`).toHaveCount(0);
    const noteInput = `${reviewRow(MENU, "Log a note")} .o_crm_offline_review_input`;
    expect(queryAllTexts(noteInput)).toEqual(["Call next week", "Review plans &lt; later"]);
    expect(`${noteInput} *`).toHaveCount(0);
    expect(parsedFeedback).toEqual([]);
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
    expectEnglish([STORAGE, EVICTED, "No changes to review."]);
    expect(`${DIALOG} .o_crm_offline_review_entries`).toHaveCount(0);

    crm.state.entries = [refusedNote("refused", "Own note")];
    await animationFrame();
    expectEnglish([STORAGE, EVICTED, "This lead is no longer available to you.", "Your input"]);

    crm.onOwnerEnded(crm.owner, "versionchange");
    await animationFrame();
    expectEnglish([LOCKED]);
});

let durableStorage;
before(() => {
    durableStorage = isolateDurableStorage();
});

function isolateDurableStorage() {
    const factory = window.indexedDB;
    const NativeBroadcastChannel = Reflect.get(globals, "BroadcastChannel", window);
    const prefix = `hoot-crm-status-${Reflect.get(globals, "crypto", window).randomUUID()}`;
    const databases = new Map([["offline_queue", null], ["crm_offline", null]]);
    const connections = new Set();
    const pending = new Set();
    let journal;
    let scopeChannel;
    function track(target, ...events) {
        const { promise, resolve } = Promise.withResolvers();
        pending.add(promise);
        const finish = () => {
            pending.delete(promise);
            resolve();
        };
        for (const event of events) {
            target.addEventListener(event, finish, { once: true });
        }
    }
    async function drainStorage() {
        while (pending.size) {
            await Promise.all(pending);
        }
    }
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (!databases.has(name)) {
                return super.open(name, ...args);
            }
            const request = super.open(`${prefix}-${name}`, ...args);
            track(request, "success", "error");
            request.addEventListener("success", () => {
                const db = request.result;
                const transaction = db.transaction.bind(db);
                db.transaction = (...args) => {
                    const tx = transaction(...args);
                    track(tx, "complete", "abort");
                    return tx;
                };
                connections.add(db);
                if (!databases.get(name)) {
                    databases.set(name, db);
                }
            });
            return request;
        },
    });
    after(async () => {
        await drainStorage();
        scopeChannel?.close();
        journal?.close();
        for (const connection of connections) {
            connection.close();
        }
        await Promise.all([...databases.keys()].map((name) => new Promise((resolve, reject) => {
            const request = factory.deleteDatabase(`${prefix}-${name}`);
            request.onsuccess = resolve;
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error(`Test database is still open: ${name}`));
        })));
    });
    return {
        setup() {
            const { BroadcastChannel } = window;
            patchWithCleanup(window, {
                BroadcastChannel: class extends BroadcastChannel {
                    constructor(name) {
                        if (name === "odoo-offline-scope") {
                            return (scopeChannel ??= new NativeBroadcastChannel(`${prefix}-${name}`));
                        }
                        super(name);
                    }
                },
            });
            after(async () => {
                await drainStorage();
                for (const db of databases.values()) {
                    if (db) {
                        await clearDurableFixtureRows(db);
                    }
                }
            });
        },
        async getJournal() {
            return (journal ??= await getOfflineJournal());
        },
    };
}

function clearDurableFixtureRows(db) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(db.objectStoreNames, "readwrite");
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error ?? new DOMException("", "AbortError"));
        for (const name of tx.objectStoreNames) {
            const store = tx.objectStore(name);
            if (name === "scope") {
                const activeOwnerKey = ["active"];
                store.delete(IDBKeyRange.upperBound(activeOwnerKey, true));
                store.delete(IDBKeyRange.lowerBound(activeOwnerKey, true));
            } else {
                store.clear();
            }
        }
    });
}

async function startDurableReview() {
    durableStorage.setup();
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
    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    const { offline, owner } = crm;
    const journal = await durableStorage.getJournal();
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
    async function refreshProjection() {
        const revision = crm.offline.keyedRevision() + 1;
        crm.offline.keyedRevision.set(revision);
        await crm.refreshEntries(revision);
    }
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
    await refreshProjection();
    expect(crm.getStatus().visible).toBe(false);
    expect(STATUS).toHaveCount(0);
    after(crm.setViewContext({}));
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
    await waitForNone(refusedEditRow);
    const afterRetry = await read();
    const retry = afterRetry.at(-1);
    expect(afterRetry.slice(0, -1)).toEqual(entries.slice(1).map((entry) => ({ ...entry, settled: edit.seq })));
    expect(entries.map(({ key }) => key)).not.toInclude(retry.key);
    expect(retry).toMatchObject({ seq: independent.seq + 1, state: "pending", value: edit.value });
    expect(retry.retryable).toBe(undefined);

    await contains(`${createRow} ${DISCARD}`).click();
    await waitForNone(`${createRow}, ${moveRow}`);
    const settled = independent.seq - 1;
    const remaining = { ...entries[3], settled };
    const queuedRetry = { ...retry, settled };
    expect(await read()).toEqual([remaining, queuedRetry]);

    expect(await journal.settle(owner, independent.key, { state: "paused", reason: "owner_mismatch" })).toBe(true);
    await refreshProjection();
    await waitForNone(REVIEW);
    expect(liveMessages()).toEqual(["Sign in as yourself to send these changes."]);
    expect(`${MENU} ${RETRY}, ${MENU} ${DISCARD}`).toHaveCount(0);
    expect(await crm.discard(independent.key)).toBe(false);
    expect(await read()).toEqual([
        { ...remaining, state: "paused", reason: "owner_mismatch" }, queuedRetry,
    ]);
});

test("Show degraded status for the rendering CRM model and stop tracking when the action changes", async () => {
    const { app, crm } = await startStatus({ trackAction: true });
    let controller;
    patchWithCleanup(getService("action"), {
        get currentController() {
            return controller;
        },
    });
    crm.state.crmLost = true;
    expect(STATUS).toHaveCount(0);
    const model = { crmOffline: crm, config: { resModel: LEAD } };
    expect(crm.getStatus(model).visible).toBe(true);
    expect(crm.getStatus().visible).toBe(false);
    const detach = crm.setViewContext({});
    after(detach);
    expect(crm.getStatus().visible).toBe(true);
    const panel = await mountPanel();
    await waitFor(WHY);

    controller = { action: { res_model: "res.partner" } };
    detach();
    crm.env.bus.trigger("ACTION_MANAGER:UI-UPDATED");
    const roots = await Promise.all([...app.roots].map(async (root) => [await root.promise, root]));
    roots.find(([component]) => component === panel)[1].destroy();
    await waitForNone(STATUS);
    expect(crm.getStatus().visible).toBe(false);
});

test.tags("desktop");
test("Show nothing on healthy desktop until there is a backlog", async () => {
    const routes = watchProtectedRequests();
    const { crm } = await startStatus();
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
    expect(liveMessages()).toEqual(["Sending 1 of 3", "Waiting for the connection."]);
    crm.offline.keyedSending.set(null);
    crm.state.entries = [...crm.state.entries, refusedNote("refused", "Own input")];
    await animationFrame();
    expect(liveMessages()).toEqual(["3 changes waiting to send", "1 change could not be sent"]);

    crm.state.crmLost = true;
    await animationFrame();
    expect(liveMessages()).toEqual([
        "3 changes waiting to send",
        "1 change could not be sent",
        "Waiting for the connection.",
        "Saved at 10:42",
    ]);
    crm.state.guardUnavailable = true;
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

test.tags("mobile");
test("Announce a durable first flight on mobile while its reply is outstanding", async () => {
    const { crm } = await startStatus();
    await mountWithCleanup(CrmOfflineStatus);
    crm.state.entries = [save("first", 1)];
    crm.offline.keyedSending.set({ name: "crm", key: "first", resend: false });
    await animationFrame();
    expect(crm.isDegraded()).toBe(false);
    expect(liveMessages()).toEqual(["Sending 1 of 1", "Waiting for the connection."]);
    expect(LIVE).toHaveAttribute("aria-live", "polite");
    crm.state.entries = [];
    crm.offline.keyedSending.set(null);
    await animationFrame();
    expect(STATUS).toHaveCount(0);
});

test("Show the saved status when the CRM action finishes mounting", async () => {
    const { crm } = await startStatus();
    let active = false;
    patchWithCleanup(crm, { isCrmAction: () => active });
    crm.env.bus.trigger("ACTION_MANAGER:UPDATE");
    crm.state.crmLost = true;
    crm.state.reason = crmOfflineReasons.unsaved_page;
    crm.cacheOptions(crm.beginLoad()).onSource({ source: "disk", savedAt: Date.now() });
    expect(crm.getStatus().visible).toBe(false);
    expect(STATUS).toHaveCount(0);

    await mountPanel();
    expect(liveMessages()).toEqual(["That page isn't saved on this device.", "Saved at 10:42"]);
    active = true;
    crm.env.bus.trigger("ACTION_MANAGER:UI-UPDATED");
    await animationFrame();
    expect(liveMessages()).toEqual(["That page isn't saved on this device.", "Saved at 10:42"]);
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

for (const receipt of [true, false]) {
    test.tags("desktop");
    test(`Refresh the mounted form after ${receipt ? "receipt-only" : "boot-dispatched"} retirement`, async () => {
        const { crm, server, scope } = await startStatus();
        const [lead] = server.env[LEAD].create([{ name: "Harbor", expected_revenue: 50 }]);
        let displayName;
        const view = await mountView({
            type: "form", resModel: LEAD, resId: lead,
            arch: `<form js_class="crm_form"><field name="name"/><field name="expected_revenue"/></form>`,
            config: { cache: false, setDisplayName: (name) => { displayName = name; } },
        });
        const controller = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
        const model = controller.model;
        const root = model.root;
        expect(displayName).toBe("Harbor");
        await root.update({ expected_revenue: 80 });
        server.env[LEAD].write([lead], { name: "Harbor West" });
        const entry = save("settling", lead, { name: "Harbor West" }, { epoch: scope.epoch });
        entry.value.request.params.kwargs.context = user.context;
        const result = receipt ? saveReceipt(entry, lead) : [{ id: lead }];
        crm.onWriteSettlement(entry, crmOfflineOperations.classify({ entry, result }));
        await model.mutex.getUnlockedDef();
        expect(model.root === root).toBe(true);
        expect(root.data.name).toBe("Harbor West");
        expect(displayName).toBe("Harbor West");
        expect(root.data.expected_revenue).toBe(80);
        expect(root.dirty).toBe(true);
    });
}

test.tags("desktop");
test("Settlement keeps the Email and Phone drafts in form expressions until discard", async () => {
    const { crm, server, scope } = await startStatus();
    const [lead] = server.env[LEAD].create([{
        name: "Harbor", email_from: "old@example.test", phone: "5550100",
    }]);
    const view = await mountView({
        type: "form", resModel: LEAD, resId: lead,
        arch: `<form js_class="crm_form">
            <header><button name="action_set_won_rainbowman" type="object" string="Won"
                invisible="email_from != 'draft@example.test' or phone != '5550101'"/></header>
            <field name="name"/><field name="email_from" widget="email"/><field name="phone" widget="phone"/>
        </form>`,
        config: { cache: false },
    });
    const { model } = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    const root = model.root;
    const email = '.o_field_widget[name="email_from"] input';
    const phone = '.o_field_widget[name="phone"] input';
    const button = '.o_form_view button[name="action_set_won_rainbowman"]';
    expect(button).toHaveCount(0);
    await contains(email).edit("draft@example.test");
    await contains(phone).edit("5550101");
    expect(button).toHaveCount(1);

    server.env[LEAD].write([lead], { name: "Harbor West", email_from: "new@example.test", phone: "5550102" });
    const entry = save("settled-with-draft", lead, { name: "Harbor West" }, { epoch: scope.epoch });
    entry.value.request.params.kwargs.context = user.context;
    crm.onWriteSettlement(entry, crmOfflineOperations.classify({ entry, result: [{ id: lead }] }));
    await model.mutex.getUnlockedDef();
    await animationFrame();
    expect(root.data.name).toBe("Harbor West");
    expect(email).toHaveValue("draft@example.test");
    expect(phone).toHaveValue("5550101");
    expect(root.evalContext.email_from).toBe("draft@example.test");
    expect(root.evalContext.phone).toBe("5550101");
    expect(root.dirty).toBe(true);
    expect(button).toHaveCount(1);

    await root.discard();
    await animationFrame();
    expect(email).toHaveValue("new@example.test");
    expect(phone).toHaveValue("5550102");
    expect(root.evalContext.email_from).toBe("new@example.test");
    expect(root.evalContext.phone).toBe("5550102");
    expect(button).toHaveCount(0);
});

test.tags("desktop");
test("Boot settlement refreshes a form whose first lead read is still pending", async () => {
    const { crm, server, scope } = await startStatus();
    const [lead] = server.env[LEAD].create([{ name: "Harbor" }]);
    const firstRead = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    let reads = 0;
    onRpc(LEAD, "web_read", async ({ parent }) => {
        const result = await parent();
        if (++reads === 1) {
            firstRead.resolve();
            await release.promise;
        }
        return result;
    });
    let displayName;
    const mounting = mountView({
        type: "form", resModel: LEAD, resId: lead,
        arch: '<form js_class="crm_form"><field name="name"/></form>',
        config: { cache: false, setDisplayName: (name) => { displayName = name; } },
    });
    await firstRead.promise;
    server.env[LEAD].write([lead], { name: "Harbor West" });
    const entry = save("boot-settlement", lead, { name: "Harbor West" }, { epoch: scope.epoch });
    entry.value.request.params.kwargs.context = user.context;
    crm.onWriteSettlement(entry, crmOfflineOperations.classify({ entry, result: [{ id: lead }] }));
    release.resolve();
    const view = await mounting;
    const controller = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    await controller.model.mutex.getUnlockedDef();
    await animationFrame();
    expect('.o_field_widget[name="name"] input').toHaveValue("Harbor West");
    expect(displayName).toBe("Harbor West");
    expect(reads).toBe(2);
});

test.tags("desktop");
test("Settlement during a native record load refreshes the mounted form after commit", async () => {
    const { crm, server, scope } = await startStatus();
    const [lead] = server.env[LEAD].create([{ name: "Harbor" }]);
    let displayName;
    const view = await mountView({
        type: "form", resModel: LEAD, resId: lead,
        arch: '<form js_class="crm_form"><field name="name"/></form>',
        config: { cache: false, setDisplayName: (name) => { displayName = name; } },
    });
    const { model } = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    const root = model.root;
    const firstRead = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    let reads = 0;
    onRpc(LEAD, "web_read", async ({ parent }) => {
        expect.step(root.data.name);
        const result = await parent();
        if (++reads === 1) {
            firstRead.resolve();
            await release.promise;
        }
        return result;
    });
    server.env[LEAD].write([lead], { name: "Harbor interim" });
    const loading = root.load();
    await firstRead.promise;
    server.env[LEAD].write([lead], { name: "Harbor West" });
    const entry = save("during-record-load", lead, { name: "Harbor West" }, { epoch: scope.epoch });
    entry.value.request.params.kwargs.context = user.context;
    crm.onWriteSettlement(entry, crmOfflineOperations.classify({ entry, result: saveReceipt(entry, lead) }));
    expect(reads).toBe(1);
    release.resolve();
    await loading;
    await model.mutex.getUnlockedDef();
    await animationFrame();
    expect.verifySteps(["Harbor", "Harbor interim"]);
    expect(model.root).toBe(root);
    expect('.o_field_widget[name="name"] input').toHaveValue("Harbor West");
    expect(displayName).toBe("Harbor West");
});

test.tags("desktop");
test("A form read started during scope check cannot restore the form", async () => {
    const { crm, server } = await startStatus();
    const [lead] = server.env[LEAD].create([{ name: "Harbor" }]);
    const view = await mountView({
        type: "form", resModel: LEAD, resId: lead, config: { cache: false },
        arch: `<form js_class="crm_form"><field name="name"/></form>`,
    });
    const controller = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    const field = ".o_field_widget[name='name'] input";
    await waitFor(field);
    const duringScope = Promise.withResolvers();
    const afterScope = Promise.withResolvers();
    const firstRead = Promise.withResolvers();
    const secondRead = Promise.withResolvers();
    after(() => { duringScope.resolve(); afterScope.resolve(); });
    let reads = 0;
    onRpc(LEAD, "web_read", async () => {
        if (++reads === 1) {
            firstRead.resolve();
            await duringScope.promise;
            return [{ id: lead, name: "Before validation", display_name: "Before validation" }];
        }
        secondRead.resolve();
        await afterScope.promise;
    });
    crm.beginRevalidation();
    const pending = controller.model.root.load();
    await waitUntil(() => reads === 1, { message: "The Form read did not start during the scope check" });
    await firstRead.promise;
    duringScope.resolve();
    await pending;
    crm.finishRevalidation();
    await waitUntil(() => reads === 2, { message: "The Form did not reload after the scope check" });
    await secondRead.promise;
    await animationFrame();
    expect(field).toHaveCount(0);
    expect(".o_crm_offline_helper [role=status]").toHaveText("This needs the connection.");
    afterScope.resolve();
    await waitFor(field);
    expect(field).toHaveValue("Harbor");
});

for (const saved of [true, false]) {
    test.tags("desktop");
    test(`Revalidation refreshes a still-current ${saved ? "saved" : "blank"} form opened offline`, async () => {
        const { crm, server } = await startStatus();
        const [lead] = server.env[LEAD].create([{ name: "Harbor West" }]);
        let keepLeadUnsaved = !saved;
        if (saved) {
            patchWithCleanup(crm, {
                async readSaved(method, args, token) {
                    if (method === "getLead" && args[0] === lead && this.canUseSavedData() && this.isLoadCurrent(token)) {
                        return {
                            data: {
                                specification: { name: {}, display_name: {} },
                                records: [{ id: lead, name: "Saved Harbor", display_name: "Saved Harbor" }],
                            },
                            savedAt: Date.now(),
                        };
                    }
                    return super.readSaved(...arguments);
                },
            });
        } else {
            patchWithCleanup(await crm.getStore(), {
                async saveLead(id) {
                    if (keepLeadUnsaved && id === lead) {
                        return false;
                    }
                    return super.saveLead(...arguments);
                },
            });
        }
        let displayName;
        const view = await mountView({
            type: "form", resModel: LEAD, resId: lead,
            arch: '<form js_class="crm_form"><field name="name"/></form>',
            config: { cache: false, setDisplayName: (name) => { displayName = name; } },
        });
        const { model } = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
        const offlineRead = Promise.withResolvers();
        const freshRead = Promise.withResolvers();
        after(() => { offlineRead.resolve(); freshRead.resolve(); });
        let reads = 0;
        onRpc(LEAD, "web_read", async ({ kwargs, parent }) => {
            expect(kwargs.context.allowed_company_ids).toEqual(user.context.allowed_company_ids);
            if (++reads === 1) {
                await offlineRead.promise;
                return [{ id: lead, name: "Old reply", display_name: "Old reply" }];
            }
            await freshRead.promise;
            return parent();
        });
        crm.state.crmLost = true;
        expect(crm.canUseSavedData()).toBe(true);
        await model.root.load();
        const initialRoot = model.root;
        const nameWidget = '.o_field_widget[name="name"]';
        const field = `${nameWidget} input`;
        const helper = ".o_crm_offline_helper [role=status]";
        await animationFrame();
        expect(Boolean(model.crmFormLoad.saved)).toBe(saved);
        if (saved) {
            expect(model.root.data.name).toBe("Saved Harbor");
            expect(nameWidget).toHaveCount(1);
        } else {
            expect(helper).toHaveText("This needs the connection.");
        }
        expect(model.isCrmFormLoadCurrent(model.crmFormLoad)).toBe(true);

        keepLeadUnsaved = false;
        crm.state.crmLost = false;
        crm.finishRevalidation();
        await waitUntil(() => reads === 2);
        await waitFor(helper);
        expect(nameWidget).toHaveCount(0);
        expect(displayName).toBe("");
        freshRead.resolve();
        await waitFor(field);
        expect(model.root).toBe(initialRoot);
        expect(field).toHaveValue("Harbor West");
        expect(displayName).toBe("Harbor West");

        offlineRead.resolve();
        await animationFrame();
        expect(field).toHaveValue("Harbor West");
        expect(reads).toBe(2);
    });
}

for (const replay of [false, true]) {
    test.tags("desktop");
    test(`An open form withholds an unavailable lead after ${replay ? "replay" : "revalidation"}`, async () => {
        const { crm, server, scope } = await startStatus();
        const [lead] = server.env[LEAD].create([{ name: "Harbor", phone: "5550100" }]);
        let displayName;
        await mountView({
            type: "form", resModel: LEAD, resId: lead,
            arch: '<form js_class="crm_form"><field name="name"/><field name="phone"/></form>',
            config: {
                cache: false,
                setDisplayName: (name) => { displayName = name; },
                historyBack: () => expect.step("Back"),
            },
        });
        const phone = '.o_field_widget[name="phone"] input';
        const helper = ".o_crm_offline_helper";
        expect(phone).toHaveValue("5550100");
        expect(displayName).toBe("Harbor");
        const withheld = crm.beginRevalidation();
        expect(displayName).toBe("");
        expect(withheld).toBeInstanceOf(Function);
        await animationFrame();
        expect(phone).toHaveCount(0);
        expect(`${helper} [role=status]`).toHaveText("This needs the connection.");
        crm.state.awaitingScope = false;
        if (replay) {
            const entry = save("deleted", lead, { name: "Harbor" }, { epoch: scope.epoch });
            entry.value.request.params.kwargs.context = user.context;
            const error = {
                code: 0,
                exceptionName: "odoo.exceptions.MissingError",
                data: { arguments: [], context: {
                    crm_offline_rejection: "target",
                    offline_refusal: { key: entry.key, code: "MissingError", replay: false },
                } },
            };
            crm.onWriteSettlement(entry, crmOfflineOperations.classify({ entry, error, resend: true }));
        } else {
            crm.invalidateReads([lead]);
        }
        crm.finishRevalidation();
        for (const degraded of [false, true]) {
            crm.state.crmLost = degraded;
            await animationFrame();
            expect(displayName).toBe("");
            expect(phone).toHaveCount(0);
            expect(`${helper} [role=status]`).toHaveText("This lead is no longer available to you.");
            expect(`${helper} button`).toHaveText("Back");
        }
        crm.state.crmLost = false;
        await animationFrame();
        await contains(`${helper} button`).click();
        expect.verifySteps(["Back"]);
    });
}

test.tags("desktop");
test("An uncached CRM form reload reads from the network without enabling the RPC cache", async () => {
    const { crm, server } = await startStatus();
    const [lead] = server.env[LEAD].create([{ name: "Harbor" }]);
    const captured = Promise.withResolvers();
    patchWithCleanup(crm, {
        async capture(method, [id, data]) {
            captured.resolve([method, id, data.records[0].name]);
        },
    });
    const view = await mountView({
        type: "form", resModel: LEAD, resId: lead, config: { cache: false },
        arch: `<form js_class="crm_form"><field name="name"/></form>`,
    });
    const controller = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    const model = controller.model;
    expect(await captured.promise).toEqual(["saveLead", lead, "Harbor"]);
    patchWithCleanup(model.orm, {
        rpc(url, params, settings) {
            if (params.model === LEAD && params.method === "web_read") {
                expect.step(settings.cache);
            }
            return super.rpc(...arguments);
        },
    });
    server.env[LEAD].write([lead], { name: "Harbor West" });
    await model.root.load();
    expect(model.root.data.name).toBe("Harbor West");
    expect.verifySteps([false]);
});

test.tags("mobile");
test("A healthy phone displays a network read during boot and saves a fresh read after verification", async () => {
    const { crm, server } = await startStatus();
    const [lead] = server.env[LEAD].create([{ name: "Harbor" }]);
    const saved = Promise.withResolvers();
    const snapshots = [];
    const store = {
        getAccessVersion: async () => ({ version: 1 }),
        getEvictionNotice: async () => false,
        async saveLead(id, { records }) {
            snapshots.push([id, records[0].name]);
            saved.resolve();
            return true;
        },
    };
    patchWithCleanup(crm, { getStore: () => store });
    crm.state.awaitingScope = false;
    crm.beginRevalidation({ onlineBoot: true });
    await mountView({
        type: "form", resModel: LEAD, resId: lead,
        arch: `<form js_class="crm_form"><field name="name"/></form>`,
    });
    const name = '.o_field_widget[name="name"] input';
    await animationFrame();
    expect(name).toHaveValue("Harbor");
    expect(".o_crm_offline_helper").toHaveCount(0);
    expect(snapshots).toEqual([]);

    server.env[LEAD].write([lead], { name: "Harbor West" });
    crm.checkedCompanies = true;
    Object.assign(crm.state, { savedScopeBlocked: false, savedCompanyScopeChecked: true });
    crm.finishRevalidation();
    await saved.promise;
    await animationFrame();
    expect(name).toHaveValue("Harbor West");
    expect(snapshots).toEqual([[lead, "Harbor West"]]);
});

test.tags("mobile");
test("A confirmed save refreshes the lead snapshot used by a degraded record reload", async () => {
    const setOffline = mockOffline();
    const { crm, server } = await startStatus();
    const [lead] = server.env[LEAD].create([{ name: "Harbor", phone: "0124" }]);
    const initialCapture = Promise.withResolvers();
    let snapshot;
    const readiness = {
        ready: true, v: 1, registry_hash: "registry", unsafe_paths: [], onchange_fields: [],
    };
    crm.checkedCompanies = true;
    crm.verifiedHash = readiness.registry_hash;
    Object.assign(crm.state, { awaitingScope: false, checking: false, availability: true, keyAvailable: true });
    patchWithCleanup(crm, { secureContext: true, strictDurability: true });
    patchWithCleanup(crm.offline, {
        getKeyedReadiness: () => readiness,
        async submit(handler, operation) {
            const { url, params } = crmOfflineOperations.prepare(operation).request;
            expect(handler).toBe("crm");
            expect(operation.intake).toBe(undefined);
            return { applied: true, result: await rpc(url, params) };
        },
    });
    patchWithCleanup(crm, {
        async capture(method, [id, data], token, savedAt) {
            expect(method).toBe("saveLead");
            expect(id).toBe(lead);
            expect(this.isLoadCurrent(token)).toBe(true);
            snapshot = { data, savedAt };
            initialCapture.resolve();
        },
        async readSaved(method) {
            return method === "getLead" ? snapshot : undefined;
        },
    });
    const view = await mountView({
        type: "form", resModel: LEAD, resId: lead,
        arch: `<form js_class="crm_form"><field name="name"/><field name="phone"/></form>`,
    });
    const controller = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    await initialCapture.promise;
    expect(snapshot.data.records[0].phone).toBe("0124");
    onRpc("/crm/offline/call_kw/crm.lead/web_save", async (request) => {
        const { params: { args } } = await request.json();
        expect.step("guarded save");
        return [{ id: lead, name: "Harbor", phone: `+1 ${args[1].phone}` }];
    });
    await contains(".o_field_widget[name='phone'] input").edit("555 0142");
    expect(await controller.model.root.save()).toBe(true);
    expect(snapshot.data.records[0].phone).toBe("+1 555 0142");
    await setOffline(true);
    await controller.model.root.load();
    expect(controller.model.root.data.phone).toBe("+1 555 0142");
    expect.verifySteps(["guarded save"]);
});

function makeCache() {
    const cache = new RPCCache(`crm-status-test-${window.crypto.randomUUID()}`, 1, "00".repeat(32));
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
        expect.errors(1);
        const error = new ConnectionLostError();
        const response = { data: { params: { model: LEAD, method: "web_read" } }, settings: {} };
        rpcBus.trigger("RPC:RESPONSE", { ...response, error });
        failed.reject(error);
        await expect.waitForErrors([error.message]);
        mockDate("2026-02-04T16:00:00", "Etc/UTC");
        await animationFrame();
        expect(liveMessages()).toEqual(["Waiting for the connection.", age]);

        const refresh = Promise.withResolvers();
        after(() => refresh.resolve(result));
        const networkTime = Date.now();
        const refreshWrite = waitForWrite();
        expect(await read(() => refresh.promise, settings)).toEqual(result);
        expect(liveMessages()).toEqual(["Waiting for the connection.", age]);
        rpcBus.trigger("RPC:RESPONSE", { ...response, result });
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
    const store = {
        clearReadData: async () => true,
        getAccessVersion: async () => ({ version: null }),
    };
    patchWithCleanup(crm, { getStore: () => store });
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

test.tags("mobile");
test("Scroll the expanded reasons on a phone", async () => {
    const { crm } = await startStatus();
    crm.state.crmLost = true;
    const kinds = [
        "saved_state", "team", "lead", "form_field", "form_save", "statusbar_stage",
        "kanban_priority", "kanban_salesperson", "search", "load_more", "progress_filter",
    ];
    patchWithCleanup(crm, {
        getUnavailableReasons: () => [
            ...kinds.map((kind) => ({ kind, reasons: ["needs_connection"] })),
            { kind: "stage_drag", reasons: ["unsafe"] },
            { kind: "quick_create", reasons: ["unsafe"] },
        ],
    });
    await mountWithCleanup(CrmOfflineStatus);
    await contains(WHY).click();

    const region = queryOne(`${STATUS} [role="region"]`);
    expect(region).toHaveAttribute("aria-label", "Why are some actions unavailable?");
    expect(region).toHaveStyle({ overflowY: "auto" });
    expect(region.clientHeight).toBeLessThan(Math.ceil(window.innerHeight / 4) + 1);
    expect(region.scrollHeight).toBeGreaterThan(region.clientHeight);
    queryOne(WHY).focus();
    await press("Tab");
    expect(region).toBeFocused();
    region.scrollTop = region.scrollHeight;
    expect(region.scrollTop).toBeGreaterThan(0);
    const reasons = `${STATUS} .o_crm_offline_status_reasons > li`;
    for (const label of ["Move to another stage:", "Quick Create:"]) {
        expect(`${reasons}:has(strong:text('${label}')) bdi`).toHaveText("This change has to be made while connected.");
    }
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
    stage_id = fields.Many2one({ relation: "crm.stage", string: "Stage" });
    user_id = fields.Many2one({ relation: "res.users", string: "Salesperson" });
    priority = fields.Selection({ selection: [["0", "Normal"], ["1", "High"]] });
    is_rotting = fields.Boolean();
}

test.tags("desktop");
test("A saved form keeps its pending stage and avatar salesperson through reload and reopen", async () => {
    defineModels([StatusStage, StatusLead]);
    const { crm, server } = await startStatus();
    const [previous, target] = server.env["crm.stage"].create([{ name: "New" }, { name: "Qualified" }]);
    const [oldUser, newUser] = server.env["res.users"].create([{ name: "Lee" }, { name: "Pat" }]);
    const [lead] = server.env[LEAD].create([{ name: "Harbor", stage_id: previous, user_id: oldUser }]);
    const { cache } = makeCache();
    rpc.setCache(cache);
    after(() => rpc.setCache(null));
    const savedReads = new Map(["get_views", "search_read"].map((method) => [method, Promise.withResolvers()]));
    patchWithCleanup(cache.indexedDB, {
        async write(table) {
            const result = await super.write(...arguments);
            savedReads.get(table)?.resolve();
            return result;
        },
    });
    const snapshotReady = Promise.withResolvers();
    let snapshot;
    patchWithCleanup(crm, {
        async capture(method, [id, data], token, savedAt) {
            if (method === "saveLead" && id === lead && this.isLoadCurrent(token)) {
                snapshot = { data, savedAt };
                snapshotReady.resolve();
            }
        },
        async readSaved(method) {
            return method === "getLead" ? snapshot : undefined;
        },
        async getOverlays() {
            return this.state.entries;
        },
    });
    patchWithCleanup(crm.offline, {
        async readMany2XRecords(model, ids) {
            return model === "res.users" && ids.includes(newUser) ? [{ id: newUser, display_name: "Pat" }] : [];
        },
    });
    const props = {
        type: "form", resModel: LEAD, resId: lead, noBreadcrumbs: true,
        arch: `<form js_class="crm_form">
            <header><field name="stage_id" widget="statusbar" options="{'clickable': true}"/></header>
            <field name="name"/><field name="user_id" widget="many2one_avatar_user"/>
        </form>`,
    };
    const findForm = (view) => findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    const online = findForm(await mountView(props));
    await Promise.all([snapshotReady.promise, ...[...savedReads.values()].map(({ promise }) => promise)]);
    expect(snapshot.data.records[0].stage_id.id).toBe(previous);
    cache.ramCache.invalidate();
    const held = Promise.withResolvers();
    after(() => held.resolve());
    for (const [model, method] of [[LEAD, "get_views"], [LEAD, "web_read"], ["crm.stage", "search_read"]]) {
        onRpc(model, method, async ({ parent }) => {
            await held.promise;
            return parent();
        });
    }
    crm.state.crmLost = true;
    crm.state.entries = [
        save("edit", lead, { stage_id: target, user_id: newUser }),
        { ...refusedNote("note", "Visited"), state: "pending", value: {
            kind: "message_post",
            request: { params: { thread_id: lead, thread_model: LEAD, post_data: { body: "Visited" } } },
        } },
    ];
    expect(crm.getPrimedList("stages")).toBe(undefined);
    await online.model.root.load();
    await waitFor(`.o_statusbar_status [data-value='${target}'][aria-checked='true']`);
    const reopened = findForm(await mountView(props));
    expect(reopened.model.root.data.user_id).toEqual({ id: newUser, display_name: "Pat" });
    const selected = `.o_form_view_container:last [data-value='${target}'][aria-checked='true']`;
    await waitFor(selected);
    expect(selected).toHaveText("Qualified");
    for (const form of [online, reopened]) {
        expect(form.model.root.data.stage_id).toEqual({ id: target, display_name: "Qualified" });
        expect(form.model.root.data.user_id.display_name).toBe("Pat");
    }
    expect(liveMessages()).toInclude("Waiting to send: Stage, Salesperson");
});

async function mountStatusKanban({ rotting = false } = {}) {
    defineModels([StatusStage, StatusLead]);
    const setOffline = mockOffline();
    const { crm, server } = await startStatus();
    const action = { id: 17, xml_id: "crm.crm_lead_action_pipeline", res_model: LEAD };
    const currentController = { action };
    patchWithCleanup(crm.action, { get currentController() { return currentController; } });
    const [stage] = server.env["crm.stage"].create([{ name: "New" }]);
    const [lead] = server.env[LEAD].create([
        { name: "Harbor", stage_id: stage, priority: "1", is_rotting: rotting },
        { name: "Orchard", stage_id: stage, priority: "0" },
    ]);
    const groupedReads = new Map();
    rpc.setCache({
        async read(table, key, fallback, { onSource, callback }) {
            if (table !== "web_read_group") {
                return fallback();
            }
            if (crm.isDegraded()) {
                const saved = groupedReads.get(key);
                if (!saved) {
                    return fallback();
                }
                onSource?.({ source: "disk", savedAt: saved.savedAt });
                return structuredClone(saved.value);
            }
            const value = await fallback();
            const savedAt = Date.now();
            groupedReads.set(key, { value: structuredClone(value), savedAt });
            onSource?.({ source: "network", savedAt });
            callback?.(structuredClone(value), false);
            return value;
        },
    });
    after(() => rpc.setCache(null));
    const capturedPipeline = Promise.withResolvers();
    let pipeline;
    const store = {
        getAccessVersion: async () => ({ version: 1 }),
        getSnapshotMembership: async () => [],
        getPipeline: async () => pipeline,
        listPipelineChoices: async () => pipeline ? [pipeline] : [],
    };
    crm.checkedCompanies = true;
    patchWithCleanup(crm, {
        getStore: () => store,
        async recordPipelineRender(snapshot, token) {
            if (!this.isLoadCurrent(token)) {
                return false;
            }
            pipeline = snapshot;
            capturedPipeline.resolve();
            return true;
        },
    });
    const view = await mountView({
        type: "kanban",
        resModel: LEAD,
        arch: `<kanban js_class="crm_kanban" default_group_by="stage_id">
            <field name="is_rotting"/>
            <progressbar field="priority" colors='{"1":"success","0":"warning"}'/>
            <templates><t t-name="card"><field name="name"/></t></templates>
        </kanban>`,
        config: { actionId: action.id, actionXmlId: action.xml_id, cache: true },
        noBreadcrumbs: true,
    });
    const controller = findComponent(view, (component) => component instanceof crmKanbanView.Controller);
    await waitFor(".o_column_progress .o_bar_has_records.bg-success");
    await capturedPipeline.promise;
    async function goOffline() {
        crm.state.entries = [save("edit", lead, { name: "Harbor West" })];
        await setOffline(true);
        await controller.model.load();
        await waitFor(".o_kanban_group .o_kanban_record", { count: 2 });
        expect(crm.isLoadCurrent(controller.model.crmLoad)).toBe(true);
        expect(crm.savedAge()).toBe("Saved at 10:42");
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
    await waitFor(`${kanbanLive} > span:text('Saved at 10:42')`);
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

function watchKanbanRequests() {
    const requests = [];
    const listen = ({ detail }) => requests.push(detail.url);
    rpcBus.addEventListener("RPC:REQUEST", listen);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", listen));
    return requests;
}

for (const hasCounts of [true, false]) {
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
        if (hasCounts) {
            expect(bar).toHaveAttribute("aria-valuenow", "1");
        } else {
            expect(bar).toHaveAttribute("aria-label", "Progress filter");
            expect(".o_column_progress .progress-bar.o_bar_has_records").toHaveCount(0);
        }
        expect(bar).toHaveAttribute("aria-disabled", "true");
        expect(document.getElementById(target.getAttribute("aria-describedby"))).toHaveText("Search needs a connection.");
        const requests = watchKanbanRequests();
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
        expect(progressBarState.activeBars).toEqual({});
        expect(queryAllTexts(cards)).toEqual(before);
        expect(requests).toEqual([]);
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
    expect(badge).toHaveText("1");
    const target = queryOne(badge);
    expect(target.contains(centerHit(badge))).toBe(true);
    expect(badge).toHaveAttribute("role", "button");
    expect(badge).toHaveAttribute("tabindex", "0");
    expect(badge).toHaveAttribute("aria-disabled", "true");
    expect(document.getElementById(target.getAttribute("aria-describedby"))?.textContent).toBe(reason);
    expect(LIVE).toHaveAttribute("aria-live", "polite");

    const requests = watchKanbanRequests();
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

async function checkDesktopReview({ refusedBeforePending, retainRefusedNote }) {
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
    let discarding = false;
    const discardReads = [];
    patchWithCleanup(crm, {
        readReviewLeads(ids) {
            if (discarding) {
                discardReads.push(ids);
            } else {
                expect.step(ids);
            }
            return new Map([[1, "Harbor"]]);
        },
    });
    patchWithCleanup(crm.offline, {
        retryKeyed(handler, key) {
            expect.step([handler, key]);
            const previous = retainRefusedNote
                ? crm.state.entries
                : crm.state.entries.filter((entry) => entry.key !== key);
            crm.state.entries = [...previous, retriedNote];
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
    crm.state.entries = refusedBeforePending
        ? [note, visible, hidden, refused, blocked]
        : [visible, hidden, refused, blocked, note];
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
    expect(`${noteRow}:has(span:text('Not sent')) ${RETRY}`).toHaveCount(retainRefusedNote ? 1 : 0);
    if (!retainRefusedNote) {
        expect(`${noteRow} ${RETRY}, ${noteRow} ${DISCARD}`).toHaveCount(0);
    }
    expect(crm.getEntries().at(-1).key).toBe(retriedNote.key);
    discarding = true;
    await contains(`${refusedRow} ${DISCARD}`).click();
    await waitForNone(`${refusedRow}, ${blockedRow}`);
    await waitFor(`${visibleRow} ${OPEN}`);
    expect.verifySteps([[CRM_OFFLINE_HANDLER, refused.key]]);
    for (const ids of discardReads) {
        expect(ids).toEqual([1, 2, 9]);
    }
    expect(`${refusedRow}, ${blockedRow}`).toHaveCount(0);
    discarding = false;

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
}

for (const [title, options] of [
    ["Review authorized leads in the desktop menu and send a retry to the tail", {
        refusedBeforePending: true, retainRefusedNote: false,
    }],
    ["Review authorized leads and route actions in the desktop menu", {
        refusedBeforePending: false, retainRefusedNote: true,
    }],
]) {
    test.tags("desktop");
    test(title, () => checkDesktopReview(options));
}

test("Only sign-in guidance remains in CRM when the session expires", async () => {
    const { crm, scope } = await startStatus();
    await mountWithCleanup(CrmOfflineStatus);
    crm.state.entries = [save("pending", 1)];
    await animationFrame();
    expect(liveMessages()).toEqual(["1 change waiting to send"]);
    expect(REVIEW).toHaveCount(1);

    crm.onOwnerEnded(scope, "session_expired");
    await animationFrame();
    expect(liveMessages()).toEqual([LOCKED]);
    expect(REVIEW).toHaveCount(0);
    expect(crm.getEntries()).toEqual([]);
});

test("Review refuses a saved Form open if the controller changes during authorization", async () => {
    const { crm } = await startStatus();
    crm.state.crmLost = true;
    crm.state.entries = [save("waiting", 7)];
    const read = Promise.withResolvers();
    after(() => read.resolve(new Map()));
    let controller = { action: { type: "ir.actions.act_window", res_model: LEAD, views: [[false, "form"]] } };
    patchWithCleanup(crm, { readReviewLeads: () => read.promise });
    patchWithCleanup(crm.action, {
        get currentController() {
            return controller;
        },
        switchView(viewType, props) {
            expect.step([viewType, props]);
        },
        doAction() {
            expect.step("Open a new action");
        },
    });
    const opened = crm.openReviewLead("waiting");
    controller = { ...controller };
    read.resolve(new Map([[7, "Harbor"]]));
    expect(await opened).toBe(false);
    expect.verifySteps([]);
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

test("A secure scoped CRM app without StorageManager reports nonpersistent storage", async () => {
    const { crm } = await startStatus({ scopedApp: true });
    patchWithCleanup(browser.navigator, { storage: undefined });
    crm.secureContext = true;
    expect(crm.state.persistence).toBe(null);
    await crm.requestPersistence(crm.generation);
    expect(crm.state.persistence).toBe(false);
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
    expect(String(crm.state.reason)).toBe(PAUSED);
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

describe("Pipeline reads", () => {
    const ACTION_ID = 7;
    const HELPER = ".o_crm_offline_helper";
    const domain = [["name", "=", "Harbor"]];

    class Stage extends models.Model {
        _name = "crm.stage";
        name = fields.Char();
        _records = [{ id: 1, name: "New" }];
    }

    class Lead extends models.Model {
        _name = "crm.lead";
        name = fields.Char();
        stage_id = fields.Many2one({ relation: "crm.stage" });
        priority = fields.Selection({ selection: [["0", "Normal"], ["1", "High"]] });
        _records = [{ id: 1, name: "Harbor", stage_id: 1, priority: "1" }];
    }

    defineModels({ ...crmModels, CrmLead: Lead, Stage }, { mode: "replace" });

    const views = {
        kanban: {
            Controller: crmKanbanView.Controller,
            arch: `<kanban js_class="crm_kanban" default_group_by="stage_id" limit="2">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            method: "web_read_group",
            record: ".o_kanban_record:contains(Harbor)",
        },
        list: {
            Controller: crmListView.Controller,
            arch: '<list js_class="crm_list" limit="2"><field name="name"/></list>',
            method: "web_search_read",
            record: ".o_data_row:contains(Harbor)",
        },
    };

    async function setupRead(type, { holdScope = false } = {}) {
        durableStorage.setup();
        const crypto = Reflect.get(globals, "crypto", window);
        const readSecret = "31".repeat(32);
        patchWithCleanup(window, { get crypto() { return crypto; }, isSecureContext: true });
        patchWithCleanup(session, { browser_cache_secret: readSecret });
        const scopeResponse = Promise.withResolvers();
        after(scopeResponse.resolve);
        onRpc("/web/session/get_session_info", async () => {
            const info = {
                db: session.db,
                uid: user.userId,
                is_internal_user: true,
                registry_hash: session.registry_hash,
                user_companies: {
                    allowed_companies: Object.fromEntries(serverState.companies.map((company) => [company.id, company])),
                    current_company: serverState.companies[0].id,
                },
            };
            if (holdScope) {
                await scopeResponse.promise;
            }
            return info;
        });
        onRpc("/crm/offline/ready", () => ({
            ready: false, v: 1, registry_hash: session.registry_hash, access_signature: "test-access",
            onchange_fields: [], unsafe_paths: [],
        }));
        mockService("crm_offline", { isPhoneOrApp: () => false });
        const app = await makeTestApp();
        const crm = getService("crm_offline");
        await crm.initialization;
        const readJournal = await durableStorage.getJournal();
        const { generation, owner } = crm;
        expect(owner).toMatchObject({ db: session.db, uid: user.userId, state: "active" });
        expect(await readJournal.hasBacklog(owner)).toBe(false);
        const { revision } = await readJournal.getKeys(owner);
        expect(await readJournal.updateKeys(owner, { readKey: await importReadKey(readSecret) }, revision)).toBe(true);
        const options = { isCurrent: () => crm.isCurrent(generation) };
        const pipeline = {
            path: "/odoo/crm", actionId: ACTION_ID, viewType: type, teamId: false,
            search: { facets: [], key: "" }, searchState: {}, savedAt: Date.now(),
        };
        const store = await crm.getStore();
        expect(await store?.listPipelineChoices(options)).toEqual([]);
        expect(await store?.clearReadData(options)).toBe(true);
        expect(await store.saveAccessSignature("test-access", options)).toBe(true);
        if (!(await store?.savePipeline(pipeline, options))) {
            throw new Error("Could not save the pipeline fixture for the active owner");
        }
        await crm.refreshSavedFacts(store, generation);
        let saved;
        patchWithCleanup(CrmSearchModel.prototype, {
            getSavedPipeline() {
                const { crmOffline } = this.env;
                if (saved && crmOffline.canUseSavedData() && crmOffline.isCurrent(saved.generation)) {
                    return saved.pipeline;
                }
            },
        });
        return {
            crm,
            releaseScope: scopeResponse.resolve,
            remember(config) {
                const { domain, groupBy, orderBy, limit, offset } = config;
                saved = {
                    generation: crm.generation,
                    pipeline: { ...pipeline, domain, groupBy, orderBy, extent: { limit, offset, columns: [] } },
                };
            },
            mount: async (readDomain = domain, props) => {
                const view = await mountView({
                    type, resModel: "crm.lead", arch: views[type].arch, domain: readDomain,
                    noContentHelp: "No opportunities match this search.",
                    ...props,
                    config: {
                        actionId: ACTION_ID,
                        actionXmlId: "crm.crm_lead_action_pipeline",
                        cache: true,
                        isReloadingController: true,
                    },
                });
                const controller = findComponent(view, (component) => component instanceof views[type].Controller);
                const roots = await Promise.all([...app.roots].map(async (root) => [await root.promise, root]));
                const root = roots.find(([component]) => component === view)[1];
                return { controller, unmount: () => root.destroy() };
            },
        };
    }

    test.tags("desktop");
    test("Load more saves the expanded kanban after a healthy cache clear", async () => {
        const { crm, mount } = await setupRead("kanban");
        MockServer.env[LEAD].create(Array.from({ length: 6 }, (_, index) => ({
            name: `Opportunity ${index + 2}`, stage_id: 1,
        })));
        const store = await crm.getStore();
        const captures = [];
        patchWithCleanup(crm, {
            recordPipelineRender(pipeline, token) {
                const saved = super.recordPipelineRender(pipeline, token);
                captures.push(saved);
                return saved;
            },
        });
        const requests = [];
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(release.resolve);
        onRpc(LEAD, "web_read_group", ({ parent }) => {
            requests.push("web_read_group");
            return parent();
        });
        onRpc(LEAD, "web_search_read", async ({ kwargs, parent }) => {
            requests.push(["web_search_read", kwargs.limit, kwargs.offset]);
            if (kwargs.limit === 6) {
                started.resolve();
                await release.promise;
            }
            return parent();
        });

        const { controller: { model } } = await mount([]);
        await waitUntil(() => captures.length === 1);
        expect(await captures[0]).toBe(true);
        const { root, crmLoad } = model;
        const more = ".o_kanban_load_more button";
        const columnExtent = (loadedCount) => ({ extent: { columns: [{ count: 7, loadedCount, offset: 0 }] } });
        expect(await store.getPipeline(null)).toMatchObject(columnExtent(2));

        rpcBus.trigger("CLEAR-CACHES");
        await crm.historyClear;
        await waitUntil(() => crm.state.pipelines.length === 1);
        expect(requests).toEqual(["web_read_group"]);
        await contains(more).click();
        await waitUntil(() => captures.length === 2);
        expect(await captures[1]).toBe(true);
        expect(await store.getPipeline(null)).toMatchObject({ ...columnExtent(4), bootData: [] });
        await waitFor(`${more}:contains(3 remaining)`);
        expect(model.crmLoad).toBe(crmLoad);
        expect(model.root).toBe(root);
        expect(".o_kanban_record").toHaveCount(4);

        await contains(more).click();
        await started.promise;
        rpcBus.trigger("CLEAR-CACHES");
        await crm.historyClear;
        await waitUntil(() => crm.state.pipelines.length === 1);
        release.resolve();
        await waitFor(`${more}:contains(1 remaining)`);
        await model.mutex.getUnlockedDef();
        expect(".o_kanban_record").toHaveCount(6);
        expect(captures).toHaveLength(2);
        expect(await store.getPipeline(null)).toMatchObject(columnExtent(4));

        expect(await store.clearReadData({ allCompanies: true })).toBe(true);
        await contains(more).click();
        await waitUntil(() => captures.length === 3);
        expect(await captures[2]).toBe(false);
        expect(await store.getPipeline(null)).toBe(undefined);
        expect(".o_kanban_record").toHaveCount(7);
        expect(requests).toEqual([
            "web_read_group", ["web_search_read", 4, 0], ["web_search_read", 6, 0], ["web_search_read", 8, 0],
        ]);
    });

    for (const fence of ["saved source", "targeted clear", "prior access change", "later access change", "company switch"]) {
        test.tags("desktop");
        test(`Cache clear does not restore a pipeline after a ${fence}`, async () => {
            const { crm } = await setupRead("list");
            const store = await crm.getStore();
            const originalScope = await store.forCompanyScope(crm.companySelection);
            const pipeline = { ...await store.getPipeline(null), domain, leadIds: [1] };
            const token = crm.beginPipelineLoad();
            const { onSource } = crm.cacheOptions(token);
            if (fence === "saved source") {
                onSource({ source: "disk", savedAt: Date.now() });
            }
            onSource({ source: "network", savedAt: Date.now() });
            expect(await crm.recordPipelineRender(pipeline, token)).toBe(true);
            if (fence === "prior access change") {
                expect(await store.clearReadData({ allCompanies: true })).toBe(true);
            }
            const hold = Promise.withResolvers();
            after(hold.resolve);
            let recapture;
            patchWithCleanup(crm, {
                capture(method, args, token, savedAt, access) {
                    if (access) {
                        recapture = hold.promise.then(() => super.capture(method, args, token, savedAt, access));
                        return recapture;
                    }
                    return super.capture(...arguments);
                },
            });
            rpcBus.trigger("CLEAR-CACHES", fence === "targeted clear" ? "get_views" : undefined);
            await crm.historyClear;
            if (fence === "later access change" || fence === "company switch") {
                expect(Boolean(recapture)).toBe(true);
                if (fence === "later access change") {
                    expect(await store.clearReadData({ allCompanies: true })).toBe(true);
                } else {
                    const { allowed_company_ids: companies } = user.context;
                    after(() => user.updateContext({ allowed_company_ids: companies }));
                    user.updateContext({ allowed_company_ids: [Math.max(...companies) + 1, ...companies] });
                    crm.onCompaniesChanged();
                    expect(crm.isLoadCurrent(token)).toBe(false);
                    expect(await (await crm.getStore()).getPipeline(null)).toBe(undefined);
                }
                hold.resolve();
                expect(await recapture).toBe(false);
            } else {
                expect(recapture).toBe(undefined);
            }
            expect(await originalScope.listPipelineChoices()).toEqual([]);
            expect(crm.state.pipelines).toEqual([]);
        });
    }

    for (const [type, { method, record }] of Object.entries(views)) {
        test.tags("desktop");
        test(`${type}: a healthy cold-start cache clear keeps the network page without another read`, async () => {
            const { crm, mount } = await setupRead(type);
            const store = await crm.getStore();
            const stale = await store.getPipeline(null);
            expect(await store.savePipeline({ ...stale, teamId: 99 })).toBe(true);
            const pendingSave = Promise.withResolvers();
            after(pendingSave.resolve);
            let firstSave;
            patchWithCleanup(store, {
                savePipeline(pipeline, options) {
                    if (!firstSave) {
                        firstSave = pendingSave.promise.then(() => super.savePipeline(pipeline, options));
                        return firstSave;
                    }
                    return super.savePipeline(pipeline, options);
                },
            });
            const reads = [method, ...(type === "kanban" ? ["read_progress_bar"] : [])];
            const counts = Object.fromEntries(reads.map((name) => [name, 0]));
            for (const name of reads) {
                onRpc(LEAD, name, ({ parent }) => {
                    counts[name]++;
                    return parent();
                });
            }
            const props = type === "kanban" ? {
                arch: views.kanban.arch.replace("<templates>",
                    `<progressbar field="priority" colors='{"1":"success"}'/><templates>`),
            } : undefined;
            const { controller } = await mount(domain, props);
            const { model } = controller;
            await waitFor(record);
            await waitUntil(() => model.crmLoad?.network && !model.crmLoad.pending && Boolean(firstSave));
            const { crmLoad, root } = model;
            const previousAccess = await crmLoad.access;
            const previousHistory = crm.beginHistoryLoad(1);
            expect(crm.isLoadCurrent(previousHistory)).toBe(true);
            const expectedCounts = Object.fromEntries(reads.map((name) => [name, 1]));
            expect(counts).toEqual(expectedCounts);
            crm.env.bus.addEventListener("CRM_OFFLINE:REVALIDATED", () => expect.step("revalidated"));

            rpcBus.trigger("CLEAR-CACHES");
            expect(crm.requiresNetworkRead()).toBe(true);
            await crm.historyClear;
            pendingSave.resolve();
            expect(Boolean(await firstSave)).toBe(false);
            await waitUntil(() => crm.state.pipelines.length === 1);
            await animationFrame();
            await model.mutex.getUnlockedDef();
            expect(crm.isLoadCurrent(previousHistory)).toBe(false);
            expect(await store.getAccessVersion()).not.toEqual(previousAccess);
            const choices = await store.listPipelineChoices({ isCurrent: () => crm.ownerActive });
            expect(choices).toHaveLength(1);
            expect(choices[0]).toMatchObject({ teamId: false, viewType: type });
            expect(await store.getPipeline(null)).toMatchObject({ domain, leadIds: [1], bootData: [] });
            expect(crm.state.savedScopeBlocked).toBe(false);
            expect.verifySteps([]);
            expect(model.crmLoad).toBe(crmLoad);
            expect(model.root).toBe(root);
            expect(record).toHaveCount(1);
            expect(counts).toEqual(expectedCounts);
        });

        for (const state of ["unsaved", "missing page", "retired", "revalidated"]) {
            test(`${type}: a held ${state} read shows recovery controls without starting a second read`, async () => {
                const { crm, remember, mount } = await setupRead(type);
                const seed = await mount(state === "unsaved" ? domain : [["name", "=", "Metadata seed"]]);
                seed.unmount();
                if (state !== "unsaved") {
                    remember({ domain, groupBy: type === "kanban" ? ["stage_id"] : [], orderBy: [], limit: 2, offset: 0 });
                }
                const response = Promise.withResolvers();
                const replacement = Promise.withResolvers();
                after(response.resolve);
                after(replacement.resolve);
                let requests = 0;
                onRpc("crm.lead", method, async ({ parent }) => {
                    await (++requests === 1 ? response.promise : replacement.promise);
                    return parent();
                });
                crm.state.crmLost = true;
                const mounting = mount();
                await waitFor(`${HELPER} [role=status]`);
                const { controller } = await mounting;
                expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
                expect(`${HELPER} button[data-available-offline]`).toHaveText("Back");
                expect(`${HELPER} nav a[data-available-offline]`).toHaveCount(1);
                expect(record).toHaveCount(0);
                expect(requests).toBe(1);

                crm.state.crmLost = false;
                await animationFrame();
                expect(crm.isDegraded()).toBe(false);
                expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
                expect(record).toHaveCount(0);
                expect(requests).toBe(1);

                if (state === "retired" || state === "revalidated") {
                    crm.retireLoads();
                    if (state === "revalidated") {
                        crm.state.readRevision++;
                        controller.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
                    }
                    await animationFrame();
                    expect(`${HELPER} button, ${HELPER} nav`).toHaveCount(0);
                    expect(requests).toBe(1);
                }

                response.resolve();
                if (state === "revalidated") {
                    await waitUntil(() => requests === 2);
                    await animationFrame();
                    expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
                    expect(record).toHaveCount(0);
                    replacement.resolve();
                }
                if (state === "retired") {
                    await waitUntil(() => !controller.model.crmLoad.pending);
                    expect(record).toHaveCount(0);
                } else {
                    await waitFor(record);
                    expect(HELPER).toHaveCount(0);
                }
                expect(requests).toBe(state === "revalidated" ? 2 : 1);
            });
        }

        for (const when of ["during switch", "after dispatch"]) {
            test(`${type}: a transport loss ${when} survives a same-turn success`, async () => {
                const { crm, mount, releaseScope } = await setupRead(type, { holdScope: true });
                const requested = Promise.withResolvers();
                const response = Promise.withResolvers();
                after(response.resolve);
                let requests = 0;
                onRpc("crm.lead", method, async ({ parent }) => {
                    requests++;
                    requested.resolve();
                    await response.promise;
                    return parent();
                });
                const flap = () => {
                    const data = { params: {} };
                    rpcBus.trigger("RPC:RESPONSE", { data, error: new ConnectionLostError() });
                    rpcBus.trigger("RPC:RESPONSE", { data, result: {} });
                    expect(crm.isDegraded()).toBe(false);
                };
                if (when === "during switch") {
                    after(crm.trackPipelineSwitch(ACTION_ID, type));
                    flap();
                }
                const mounting = mount();
                await requested.promise;
                if (when === "after dispatch") {
                    flap();
                }
                const { controller } = await mounting;
                await waitFor(`${HELPER} [role=status]`);
                expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
                expect(`${HELPER} button, ${HELPER} nav`).toHaveCount(0);
                releaseScope();
                await waitUntil(() => !crm.state.checking && crm.checkedCompanies, {
                    message: "The same-turn recovery did not verify the saved scope",
                });
                await animationFrame();
                expect(`${HELPER} button[data-available-offline]`).toHaveText("Back");
                expect(`${HELPER} nav a[data-available-offline]`).toHaveCount(1);
                expect(".o_kanban_renderer, .o_list_renderer").toHaveCount(0);
                expect(requests).toBe(1);
                const token = controller.model.crmLoad;
                crm.state.checking = true;
                response.resolve();
                await animationFrame();
                expect(token.pending).toBe(true);
                expect(record).toHaveCount(0);
                expect(`${HELPER} button, ${HELPER} nav`).toHaveCount(0);
                crm.state.checking = false;
                await waitFor(record);
                expect(controller.model.crmLoad).toBe(token);
                expect(HELPER).toHaveCount(0);
                expect(requests).toBe(1);
            });
        }

        test(`${type}: healthy initial loading does not show the offline helper`, async () => {
            const { mount } = await setupRead(type);
            const requested = Promise.withResolvers();
            const response = Promise.withResolvers();
            after(response.resolve);
            onRpc("crm.lead", method, async ({ parent }) => {
                requested.resolve();
                await response.promise;
                return parent();
            });
            const mounting = mount();
            await requested.promise;
            await animationFrame();
            expect(HELPER).toHaveCount(0);
            expect(record).toHaveCount(0);
            response.resolve();
            await mounting;
            expect(record).toHaveCount(1);
            expect(HELPER).toHaveCount(0);
        });

        test(`${type}: a saved empty page is still a page while the refresh is held`, async () => {
            const { crm, remember, mount } = await setupRead(type);
            const response = Promise.withResolvers();
            after(response.resolve);
            let requests = 0;
            onRpc("crm.lead", method, async ({ parent }) => {
                if (++requests > 1) {
                    await response.promise;
                }
                return parent();
            });
            const emptyDomain = [["name", "=", "No opportunities"]];
            const online = await mount(emptyDomain);
            remember(online.controller.model.root.config);
            online.unmount();
            crm.state.crmLost = true;
            const { controller } = await mount(emptyDomain);
            await waitUntil(() => Boolean(crm.savedAge()) && controller.model.isReady());
            expect(controller.model.isReady()).toBe(true);
            expect(controller.model.root.records).toHaveLength(0);
            if (type === "list") {
                expect(".o_view_nocontent").toHaveText(/No opportunities match this search/);
            }
            expect(HELPER).toHaveCount(0);
            expect(requests).toBe(2);
            response.resolve();
        });
    }

    test("List reconnects to the native pager's reset third page", async () => {
        const { crm, mount, remember } = await setupRead("list");
        MockServer.env[LEAD].create(Array.from({ length: 6 }, (_, index) => ({ name: `Deal ${index + 1}` })));
        const deals = [["name", "ilike", "Deal"]];
        const { controller } = await mount(deals, { allowSelectors: true });
        const { model } = controller;
        await pagerNext();
        await waitFor(".o_data_row:contains(Deal 3)");
        const rootId = model.root.id;
        const previous = model.crmLoad;
        remember(model.root.config);
        expect(model.root.offset).toBe(2);
        expect(".o_list_record_selector input").toHaveCount(getService("ui").isSmall ? 0 : 3);

        const requested = Promise.withResolvers();
        const reset = Promise.withResolvers();
        const authorized = Promise.withResolvers();
        const replacement = Promise.withResolvers();
        after(reset.resolve);
        after(authorized.resolve);
        after(replacement.resolve);
        patchWithCleanup(Object.getPrototypeOf(crmListView.Model.prototype), {
            async _updateConfig(config, patch) {
                if (patch.offset === 4) {
                    await animationFrame();
                }
                return super._updateConfig(...arguments);
            },
        });
        const legacySearches = Promise.withResolvers();
        after(() => legacySearches.resolve([]));
        let legacySearchReads = 0;
        patchWithCleanup(crm.offline, {
            getAvailableSearches() {
                legacySearchReads++;
                return legacySearches.promise;
            },
        });
        let connectionCut = true;
        onRpc("/web/webclient/version_info", () => connectionCut ? new Response("", { status: 502 }) : ({}));
        onRpc("/crm/offline/ready", async () => {
            await authorized.promise;
            return {
                ready: false, v: 1, registry_hash: session.registry_hash, access_signature: "test-access",
                onchange_fields: [], unsafe_paths: [],
            };
        });
        const reads = [];
        onRpc(LEAD, "web_search_read", async ({ kwargs, parent }) => {
            const { context, domain, limit, offset, order } = kwargs;
            reads.push({ context, domain, limit, offset, order });
            if (reads.length === 1) {
                requested.resolve();
                await reset.promise;
                return new Response("", { status: 502 });
            }
            await replacement.promise;
            return parent();
        });

        const next = pagerNext();
        await requested.promise;
        const token = model.crmLoad;
        expect(token).not.toBe(previous);
        expect(token.pending).toBe(true);
        expect(reads).toMatchObject([{ domain: deals, limit: 2, offset: 4 }]);
        expect(".o_data_row:contains(Deal 3)").toHaveCount(1);
        expect(HELPER).toHaveCount(0);

        await crm.offline.checkConnection();
        await waitFor(`${HELPER} [role=status]:text('This needs the connection.')`);
        expect(`${HELPER} button[data-available-offline]`).toHaveText("Back");
        expect(`${HELPER} nav a[data-available-offline]`).toHaveCount(1);
        expect(".o_list_renderer, .o_list_record_selector input").toHaveCount(0);
        expect(legacySearchReads).toBe(0);
        expect(token.pending).toBe(true);
        expect(reads).toHaveLength(1);
        reset.resolve();
        await next;
        await waitUntil(() => !token.pending);
        expect(model.root.offset).toBe(2);
        expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");

        connectionCut = false;
        await rpc("/web/webclient/version_info");
        await waitUntil(() => crm.state.checking);
        expect(reads).toHaveLength(1);
        expect(".o_list_renderer").toHaveCount(0);
        authorized.resolve();
        await waitUntil(() => reads.length === 2);
        expect(model.crmLoad).not.toBe(token);
        expect(reads).toEqual([reads[0], reads[0]]);
        expect(".o_list_renderer").toHaveCount(0);
        replacement.resolve();
        await waitFor(".o_data_row:contains(Deal 5)");
        expect(queryAllTexts(".o_data_row td[name='name']")).toEqual(["Deal 5", "Deal 6"]);
        expect(model.root.id).toBe(rootId);
        expect(model.root.offset).toBe(4);
        expect(HELPER).toHaveCount(0);
        expect(reads).toHaveLength(2);
    });

    test("List recovers after an unusable cached read's refresh fails", async () => {
        const { crm, remember, mount } = await setupRead("list");
        const seed = await mount();
        remember(seed.controller.model.root.config);
        seed.unmount();

        const refresh = Promise.withResolvers();
        const ready = Promise.withResolvers();
        const replacement = Promise.withResolvers();
        after(refresh.resolve);
        after(ready.resolve);
        after(replacement.resolve);
        let requests = 0;
        onRpc("crm.lead", "web_search_read", async ({ parent }) => {
            if (++requests === 1) {
                await refresh.promise;
                return new Response("", { status: 502 });
            }
            await replacement.promise;
            const result = await parent();
            result.records[0].name = "Harbor after reconnect";
            return result;
        });
        patchWithCleanup(crmListView.Model.prototype, {
            async _loadUngroupedList(config, cache) {
                const result = await super._loadUngroupedList(config, cache);
                if (result.records[0]?.name === "Harbor") {
                    remember({ ...config, limit: config.limit + 1 });
                    crm.state.crmLost = true;
                }
                return result;
            },
        });

        const companies = user.context.allowed_company_ids;
        onRpc("/web/webclient/version_info", () => ({}));
        onRpc("/web/session/get_session_info", () => ({
            db: session.db, uid: user.userId, is_internal_user: true, registry_hash: session.registry_hash,
            user_companies: {
                allowed_companies: Object.fromEntries(companies.map((id) => [id, { id }])),
                current_company: companies[0],
            },
        }));
        onRpc("/crm/offline/ready", async () => {
            await ready.promise;
            return {
                ready: false, v: 1, registry_hash: session.registry_hash, access_signature: "test-access",
                onchange_fields: [], unsafe_paths: [],
            };
        });

        const { controller } = await mount();
        const { model } = controller;
        const token = model.crmLoad;
        await waitFor(`${HELPER} [role=status]`);
        await waitUntil(() => requests === 1);
        expect(token.attempt.initial.source).toBe("ram");
        expect(token.pending).toBe(true);
        expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
        expect(`${HELPER} button[data-available-offline]`).toHaveText("Back");
        expect(`${HELPER} nav a[data-available-offline]`).toHaveCount(1);
        expect(".o_data_row").toHaveCount(0);

        expect.errors(1);
        refresh.resolve();
        const error = new ConnectionLostError("/web/dataset/call_kw/crm.lead/web_search_read");
        await expect.waitForErrors([error.message]);
        expect(token.pending).toBe(false);
        expect(crm.isDegraded()).toBe(true);
        expect(requests).toBe(1);

        await rpc("/web/webclient/version_info");
        await waitUntil(() => crm.state.checking);
        expect(requests).toBe(1);
        expect(model.crmLoad).toBe(token);
        expect(".o_data_row").toHaveCount(0);
        const revalidation = crm.offline.revalidateKeyed("crm");
        ready.resolve();
        await revalidation;
        await waitUntil(() => !crm.state.checking && crm.checkedCompanies, {
            message: () => `The List scope did not verify after reconnect: ${crm.state.scopeReason}`,
        });
        expect(crm.checkedCompanies).toBe(true);
        await waitUntil(() => requests === 2);
        expect(model.crmLoad).not.toBe(token);
        expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
        expect(".o_data_row").toHaveCount(0);

        replacement.resolve();
        await waitFor(".o_data_row:contains(Harbor after reconnect)");
        expect(HELPER).toHaveCount(0);
        expect(requests).toBe(2);
    });

    test.tags("mobile");
    test("a grouped kanban restores navigation scroll only after the renderer mounts", async () => {
        const { crm, mount } = await setupRead("kanban");
        const stages = MockServer.env["crm.stage"].create([
            { name: "Review" }, { name: "Qualified" }, { name: "Won" },
        ]);
        for (const stage_id of stages) {
            MockServer.env["crm.lead"].create([
                { name: "First opportunity", stage_id }, { name: "Second opportunity", stage_id },
            ]);
        }
        const requested = Promise.withResolvers();
        const response = Promise.withResolvers();
        after(response.resolve);
        onRpc("crm.lead", "web_read_group", async ({ parent }) => {
            requested.resolve();
            await response.promise;
            return parent();
        });
        const mounting = mount([], {
            arch: `<kanban js_class="crm_kanban" default_group_by="stage_id" limit="2" group_create="false">
                <templates><t t-name="card"><div style="height: 500px"><field name="name"/></div></t></templates>
            </kanban>`,
            state: { scrollPositions: { scrollLeft: 656, columnScrollTops: [[stages[1], 200]] } },
        });
        await requested.promise;
        crm.state.crmLost = true;
        await waitFor(`${HELPER} [role=status]`);
        const { controller } = await mounting;
        expect(controller.model.isReady()).toBe(true);
        expect(controller.model.root.isGrouped).toBe(true);
        expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
        expect(".o_kanban_renderer").toHaveCount(0);

        crm.state.crmLost = false;
        response.resolve();
        await controller.model.crmLoad.completion;
        await animationFrame();
        expect(HELPER).toHaveCount(0);
        expect(".o_kanban_group").toHaveCount(4);
        expect(".o_kanban_renderer").toHaveProperty("scrollLeft", 656);
        const qualified = controller.model.root.groups.find(({ value }) => value === stages[1]);
        expect(`.o_kanban_group[data-id="${qualified.id}"]`).toHaveProperty("scrollTop", 200);
    });
});
