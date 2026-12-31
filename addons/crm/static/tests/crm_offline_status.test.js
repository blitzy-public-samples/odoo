import { crmModels, defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { getCrmOfflineControlReasons } from "@crm/offline/crm_offline_gate";
import { useCrmReadPresentation } from "@crm/offline/crm_offline_helper";
import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import {
    crmOfflineReasons,
    formatControlReasonRow,
    formatSavedAge,
} from "@crm/offline/crm_offline_reasons";
import { getCrmBootResources } from "@crm/offline/crm_offline_service";
import { openCrmOfflineStore } from "@crm/offline/crm_offline_store";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { CrmControlPanel } from "@crm/views/crm_control_panel";
import { crmKanbanView } from "@crm/views/crm_kanban/crm_kanban_view";
import { crmListView } from "@crm/views/crm_list/crm_list_view";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { mailModels } from "@mail/../tests/mail_test_helpers";
import {
    advanceFrame,
    after,
    animationFrame,
    before,
    beforeEach,
    click,
    describe,
    expect,
    freezeTime,
    getFixture,
    globals,
    mockDate,
    mockLocale,
    mockLocation,
    mockMatchMedia,
    mockTouch,
    press,
    queryAll,
    queryAllTexts,
    queryOne,
    queryRect,
    resize,
    test,
    waitFor,
    waitForNone,
    waitUntil,
} from "@odoo/hoot";
import { Component, onPatched, signal, xml } from "@odoo/owl";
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
    mockOffline,
    MockServer,
    mockService,
    models,
    mountView,
    mountWebClient,
    mountWithCleanup,
    onRpc,
    pagerNext,
    patchWithCleanup,
    serverState,
    switchView,
    waitUntilIdle,
} from "@web/../tests/web_test_helpers";
import { browser, location } from "@web/core/browser/browser";
import { router } from "@web/core/browser/router";
import { Crypto, importReadKey } from "@web/core/crypto";
import { Dialog } from "@web/core/dialog/dialog";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import { isRetiredRPCRead, RPCCache, setRPCCache } from "@web/core/network/rpc_cache";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    getOfflineJournal,
    registerOnlineOwner,
    retainOfflineMenuScope,
    withOfflineFirstView,
} from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { x2ManyCommands } from "@web/core/orm_plugin";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { SearchModel } from "@web/search/search_model";
import { WebClient } from "@web/webclient/webclient";

const LEAD = "crm.lead";
const ACCESS_SIGNATURE = "a1".repeat(32);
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

async function startStatus({ scopedApp = false, trackAction = false, projectQueue = false } = {}) {
    durableStorage.setup();
    const crypto = Reflect.get(globals, "crypto", window);
    const readSecret = "31".repeat(32);
    patchWithCleanup(window, {
        get crypto() {
            return crypto;
        },
    });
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
        access_signature: ACCESS_SIGNATURE,
        wrap_key: "12".repeat(32),
    }));
    mockService("crm_offline", {
        ...(!trackAction && { isCrmAction: () => true }),
        ...(!projectQueue && { refreshEntries: async () => {} }),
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
        getKeyedReadiness: () =>
            crm.ownerActive
                ? { ready: true, owner: scope, registryHash: session.registry_hash }
                : null,
    });
    crm.env.bus.trigger("ACTION_MANAGER:UI-UPDATED");
    return { app, crm, server, scope };
}

for (const first of ["initial route", "another view", "lazy view", "connection loss"]) {
    test(`Desktop startup waits for the first view unless the link drops: ${first}`, async () => {
        await resize({ width: 1440 });
        patchWithCleanup(odoo, { isReady: false });
        const route = Promise.withResolvers();
        after(route.resolve);
        const setOffline = mockOffline();
        mockService("crm_offline", {
            bindOwner() {
                expect.step("bind owner");
                return null;
            },
        });
        class HeldRoute extends WebClient {
            loadRouterState() {
                return route.promise;
            }
        }
        const client = await mountWithCleanup(withOfflineFirstView(HeldRoute));
        const crm = getService("crm_offline");
        await animationFrame();
        expect(crm.desktopIdleScheduled).toBe(undefined);
        expect.verifySteps([]);

        if (first === "connection loss") {
            await setOffline(true);
        } else if (first === "another view") {
            client.env.bus.trigger("ACTION_MANAGER:UI-UPDATED", "current");
        } else if (first === "lazy view") {
            const render = Promise.withResolvers();
            after(render.resolve);
            crm.setViewContext({ firstRender: render.promise });
            route.resolve();
            await animationFrame();
            expect(crm.desktopIdleScheduled).toBe(undefined);
            expect.verifySteps([]);
            render.resolve();
        } else {
            route.resolve();
        }
        await crm.initialization;
        expect.verifySteps(["bind owner"]);
        route.resolve();
        await animationFrame();
        expect.verifySteps([]);
    });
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
                params: {
                    model: LEAD,
                    method: "web_save",
                    args: [id ? [id] : [], values],
                    kwargs: {},
                },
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

class ReviewStatusFixture extends Component {
    static components = { CrmOfflineStatus };
    static template = xml`
        <section class="o_test_review_background">
            <button type="button">Background action</button>
            <div class="o_test_review_already_inert" inert="">Already hidden</div>
            <CrmOfflineStatus/>
        </section>`;
}

class ReviewStackedDialog extends Component {
    static components = { Dialog };
    static template = xml`
        <Dialog title="'Stacked dialog'">
            <button type="button" class="o_test_review_stacked_action" t-on-click="this.activate">
                Stacked action
            </button>
        </Dialog>`;

    activate() {
        expect.step("Stacked action");
    }
}

test.tags("mobile");
test("Review keeps covered content inert through a stacked dialog and restores focus through both closes", async () => {
    const { crm } = await startStatus();
    crm.state.entries = [save("waiting", 1)];
    await mountWithCleanup(ReviewStatusFixture);
    const background = ".o_test_review_background";
    const close = `${DIALOG} .modal-footer button:text('Close')`;
    const stackedAction = ".o_test_review_stacked_action";
    await contains(REVIEW).click();
    expect(DIALOG).toHaveAttribute("aria-modal", "true");
    expect(background).toHaveAttribute("inert", "");
    (await waitFor(close)).focus();
    const removeStacked = getService("dialog").add(ReviewStackedDialog);
    await waitFor(stackedAction);
    expect(DIALOG).not.toHaveAttribute("aria-modal");
    expect(background).toHaveAttribute("inert", "");
    const action = queryOne(stackedAction);
    expect(action.closest("[inert]")).toBe(null);
    expect(action.closest(".modal").contains(document.activeElement)).toBe(true);
    action.focus();
    expect(stackedAction).toBeFocused();
    await press("Enter");
    expect.verifySteps(["Stacked action"]);
    await removeStacked();
    await waitForNone(stackedAction);
    expect(DIALOG).toHaveAttribute("aria-modal", "true");
    expect(background).toHaveAttribute("inert", "");
    expect(close).toBeFocused();
    await press("Escape");
    await waitForNone(DIALOG);
    expect(REVIEW).toBeFocused();
    expect(background).not.toHaveAttribute("inert");
    expect(".o_test_review_already_inert").toHaveAttribute("inert", "");
    await contains(REVIEW).click();
    await contains(close).click();
    expect(REVIEW).toBeFocused();
});

const REVIEW_LOADING = ".o_crm_offline_review [role=status]:text('Loading changes...')";
const REVIEW_READ_ERROR =
    ".o_crm_offline_review [role=status]:text('Could not load changes. Close Review and open it again.')";

for (const preset of ["desktop", "mobile"]) {
    test.tags(preset);
    test(`Review keeps keyboard focus before the next and previous rows on ${preset}`, async () => {
        const { crm } = await startStatus();
        const first = refusedNote("first", "First page");
        const second = refusedNote("second", "Second page");
        crm.state.entries = [first, second];
        const rows = crm.getEntries();
        const laterPage = Promise.withResolvers();
        after(() => laterPage.resolve({ entries: [rows[1]] }));
        patchWithCleanup(crm, {
            getReviewPage: (after) =>
                after ? laterPage.promise : { entries: [rows[0]], next: 20 },
        });
        await mountWithCleanup(CrmOfflineStatus);
        const panel = preset === "mobile" ? DIALOG : MENU;
        const heading = `${panel} .o_crm_offline_review h2`;
        const retry = `${panel} ${RETRY}`;
        const discard = `${panel} ${DISCARD}`;
        const next = `${panel} button:text('Next changes')`;
        const previous = `${panel} button:text('Previous changes')`;
        queryOne(REVIEW).focus();
        await press("Enter");
        await waitFor(next);
        expect(heading).not.toHaveClass("o-navigable");
        expect(heading).toHaveAttribute("tabindex", "-1");
        if (preset === "desktop") {
            await press("Tab");
            await animationFrame();
            expect(retry).toBeFocused();
            expect(heading).not.toHaveAttribute("aria-selected");
            await press("ArrowDown");
            await animationFrame();
            expect(discard).toBeFocused();
            await press("Tab");
            await animationFrame();
            expect(next).toBeFocused();
        } else {
            queryOne(next).focus();
        }
        await press("Enter");
        await waitFor(REVIEW_LOADING);
        expect(heading).toBeFocused();
        expect(retry).toHaveCount(0);
        laterPage.resolve({ entries: [rows[1]] });
        await waitFor(previous);
        expect(heading).toBeFocused();
        if (preset === "desktop") {
            await press("Tab");
            await animationFrame();
            expect(retry).toBeFocused();
            await press("Tab");
            await press("Tab");
            await animationFrame();
            expect(previous).toBeFocused();
        } else {
            queryOne(previous).focus();
        }
        await press("Enter");
        await waitFor(next);
        expect(heading).toBeFocused();
        if (preset === "desktop") {
            await press("Tab");
            await animationFrame();
            expect(retry).toBeFocused();
        }
    });
}

for (const movesFocus of [false, true]) {
    test.tags("mobile");
    test(`Review ${
        movesFocus ? "honors moved focus" : "restores Retry focus"
    } across a deferred revision`, async () => {
        const { crm } = await startStatus();
        crm.state.entries = [refusedNote("retry", "Own note")];
        const page = { entries: crm.getEntries() };
        const refresh = Promise.withResolvers();
        const result = Promise.withResolvers();
        after(() => {
            result.resolve({ refused: true });
            refresh.resolve(page);
        });
        patchWithCleanup(crm, {
            getReviewPage: () => (crm.state.queueRevision ? refresh.promise : page),
            tryAgain() {
                expect.step("Retry");
                return result.promise;
            },
        });
        await mountWithCleanup(CrmOfflineStatus);
        await contains(REVIEW).click();
        const retry = `${DIALOG} ${RETRY}`;
        const heading = `${DIALOG} .o_crm_offline_review h2`;
        const close = `${DIALOG} .modal-footer button:text('Close')`;
        const former = await waitFor(retry);
        former.focus();
        await press("Enter");
        await animationFrame();
        expect(retry).not.toBeEnabled();
        expect(heading).toBeFocused();
        const { x, y, width, height } = former.firstElementChild.getBoundingClientRect();
        const hit = former.ownerDocument.elementFromPoint(x + width / 2, y + height / 2);
        expect(former.contains(hit)).toBe(true);
        const events = await click(hit, { interactive: false });
        expect(events.get("pointerdown")?.defaultPrevented).toBe(true);
        expect(heading).toBeFocused();
        expect.verifySteps(["Retry"]);
        crm.state.queueRevision = 1;
        await waitFor(REVIEW_LOADING);
        expect(former.isConnected).toBe(false);
        expect(heading).toBeFocused();
        if (movesFocus) {
            queryOne(close).focus();
        }
        result.resolve({ refused: true });
        refresh.resolve(page);
        await waitFor(`${DIALOG} [role=status]:text('This change still could not be sent.')`);
        expect(retry).toBeEnabled();
        expect(movesFocus ? close : retry).toBeFocused();
    });
}

test.tags("mobile");
test("Review ignores a late read error from a retired scope", async () => {
    const { crm } = await startStatus();
    const retiredRead = Promise.withResolvers();
    after(() => retiredRead.resolve({ entries: [] }));
    crm.state.entries = [refusedNote("current", "Keep this note")];
    patchWithCleanup(crm, {
        getReviewPage: () =>
            crm.state.queueRevision ? { entries: crm.getEntries() } : retiredRead.promise,
    });
    await mountWithCleanup(CrmOfflineStatus);
    await contains(REVIEW).click();
    await waitFor(REVIEW_LOADING);
    const heading = `${DIALOG} .o_crm_offline_review h2`;
    const row = reviewRow(DIALOG, "Log a note");
    queryOne(heading).focus();
    crm.state.ownerActive = false;
    const guidance = await waitFor(`${DIALOG} .o_crm_offline_review p:text('${LOCKED}')`);
    expect(guidance).toBeFocused();
    expect(heading).toHaveCount(0);
    expect(row).toHaveCount(0);
    crm.state.ownerActive = true;
    crm.state.queueRevision = 1;
    await waitFor(row);
    retiredRead.reject(new Error("Retired page read"));
    await animationFrame();
    expect(REVIEW_READ_ERROR).toHaveCount(0);
    expect(row).toHaveCount(1);
});

test.tags("mobile");
test("Review keeps Previous and a focus target after discarding the last later-page row", async () => {
    const { crm } = await startStatus();
    const first = refusedNote("first", "First note");
    const last = refusedNote("last", "Last note");
    crm.state.entries = [first, last];
    patchWithCleanup(crm, {
        getReviewPage: (cursor) => ({
            entries: crm.getEntries().filter(({ key }) => key === (cursor ? last : first).key),
            next: cursor ? undefined : 20,
        }),
        async discard(key) {
            crm.state.entries = crm.state.entries.filter((entry) => entry.key !== key);
            crm.state.queueRevision = 1;
            return true;
        },
    });
    await mountWithCleanup(CrmOfflineStatus);
    await contains(REVIEW).click();
    await contains(`${DIALOG} button:text('Next changes')`).click();
    const lastRow = `${reviewRow(DIALOG, "Log a note")}:has(li:text('Last note'))`;
    (await waitFor(`${lastRow} ${DISCARD}`)).focus();
    await press("Enter");
    await waitFor(`${DIALOG} p:text('No changes on this page.')`);
    expect(`${DIALOG} h2`).toBeFocused();
    expect(`${DIALOG} p:text('No changes to review.')`).toHaveCount(0);
    await contains(`${DIALOG} button:text('Previous changes')`).click();
    const firstRow = `${reviewRow(DIALOG, "Log a note")}:has(li:text('First note'))`;
    await waitFor(firstRow);
    expect(firstRow).toHaveCount(1);
});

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

for (const [preset, panel] of [
    ["desktop", MENU],
    ["mobile", DIALOG],
]) {
    test.tags(preset);
    test(`Show authorized batch targets, a pending create, and the actual sending row in ${preset} Review`, async () => {
        const { crm } = await startStatus();
        const batch = save("batch", 1);
        Object.assign(batch.value.request.params, {
            method: "web_save_multi",
            args: [
                [1, 2, 3, 4],
                [{ stage_id: 8 }, { stage_id: 9 }, { stage_id: 8 }, { stage_id: 9 }],
            ],
        });
        const blocked = save(
            "blocked",
            "refused-create",
            { stage_id: 8 },
            {
                state: "blocked",
                dependency: "refused-create",
            }
        );
        const leadLookups = [];
        patchWithCleanup(crm, {
            async readReviewLeads(ids) {
                leadLookups.push(ids);
                return new Map([
                    [1, "Orchard"],
                    [4, "Harbor"],
                ]);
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
        const moved = `${reviewRow(
            panel,
            "Move to another stage"
        )}:has(span:text('Orchard and Harbor'))`;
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

for (const width of [768, 1280, 1920]) {
    test.tags("desktop");
    test(`Wide touch Review focuses the named menu and keeps Close visible at ${width}px`, async () => {
        await resize({ width, height: 667 });
        mockTouch(true);
        const { crm } = await startStatus();
        crm.state.entries = Array.from({ length: 5 }, (_, i) =>
            refusedNote(`note-${i}`, "Follow up with this customer. ".repeat(15))
        );
        await mountWithCleanup(CrmOfflineStatus);
        expect(getService("ui").isSmall).toBe(false);
        expect(REVIEW).toHaveAttribute("aria-haspopup", "menu");
        expect(REVIEW).not.toBeFocused();
        queryOne(REVIEW).click();
        await waitFor(`${MENU} .o_crm_offline_review_entry`);
        expect(MENU).toHaveAttribute("aria-label", "Review");
        expect(MENU).toBeFocused();
        expect(".o-overlay-container [role='dialog']").toHaveCount(0);
        expect(REVIEW).toHaveAttribute("aria-expanded", "true");

        const body = queryOne(`${MENU} .o_crm_offline_review_body`);
        const close = `${MENU} button:text('Close')`;
        const { top, bottom } = queryRect(close);
        const menuRect = queryRect(MENU);
        expect(top >= menuRect.top && bottom <= menuRect.bottom && bottom <= 667).toBe(true);
        expect(MENU).toHaveStyle({ overflowY: "hidden" });
        expect(body.clientHeight).toBeGreaterThan(0);
        expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
        expect(body.scrollTop).toBe(0);
        await contains(body).scroll(body.scrollHeight);
        expect(body.scrollTop).toBeGreaterThan(0);
        expect(queryRect(close).top).toBe(top);
        expect(queryOne(MENU).scrollTop).toBe(0);

        expect(close).toHaveAttribute("data-available-offline");
        await contains(close).click();
        await waitForNone(MENU);
        expect(REVIEW).toHaveAttribute("aria-expanded", "false");
        expect(REVIEW).toBeFocused();
    });
}

test.tags("mobile");
test("Keyboard focus is visible on the scrollable Review body", async () => {
    const { crm } = await startStatus();
    crm.state.entries = Array.from({ length: 5 }, (_, i) =>
        refusedNote(`note-${i}`, "Follow up with this customer. ".repeat(15))
    );
    await mountWithCleanup(CrmOfflineStatus);
    queryOne(REVIEW).focus();
    await press("Enter");
    await waitFor(`${DIALOG} .o_crm_offline_review_input`);
    const body = queryOne(`${DIALOG} main`);
    queryOne(`${DIALOG} footer button:text('Close')`).focus();
    await press("Tab");
    expect(body).toBeFocused();
    expect(body.matches(":focus-visible")).toBe(true);
    expect(body).toHaveStyle({ outlineStyle: "solid", overflowY: "auto" });
    const { outlineWidth, outlineOffset, outlineColor } = getComputedStyle(body);
    expect(parseFloat(outlineWidth)).toBeGreaterThan(0);
    expect(parseFloat(outlineOffset)).toBeLessThan(0);
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
    const fixture = getFixture();
    fixture.style.color = "var(--body-color)";
    fixture.style.setProperty("--body-color", "var(--light)");
    expect(body).toHaveStyle({ outlineColor: getComputedStyle(fixture).color });
    expect(getComputedStyle(body).outlineColor).not.toBe(outlineColor);
});

for (const [direction, name] of [
    ["ltr", `Follow up ${"X".repeat(120)} متابعة`],
    ["rtl", `متابعة ${"س".repeat(120)} Follow up`],
]) {
    test.tags("desktop");
    test(`Desktop Review contains long retained input in ${direction.toUpperCase()}`, async () => {
        getFixture().style.direction = direction;
        const { crm } = await startStatus();
        crm.state.entries = [save("refused", 1, { name }, { state: "rejected", reason: "state" })];
        await mountWithCleanup(CrmOfflineStatus);
        await contains(REVIEW).click();
        const input = await waitFor(`${MENU} .o_crm_offline_review_input`);
        const menu = queryOne(MENU);
        expect(menu).toHaveStyle({ direction });
        expect(menu.getBoundingClientRect().width <= 460).toBe(true, {
            message: "Review stays within the Odoo small dialog width",
        });
        expect(input).toHaveText(`Name: ${name}`);
        expect(input).toHaveStyle({ overflowWrap: "anywhere" });
        expect(input.getBoundingClientRect().height).toBeGreaterThan(
            parseFloat(getComputedStyle(input).lineHeight)
        );
        expect(input.scrollWidth).toBe(input.clientWidth);
        expect(menu.scrollWidth).toBe(menu.clientWidth);
    });
}

test.tags("desktop");
test("Review keeps rejected selections and authored feedback as plain text", async () => {
    const { crm } = await startStatus();
    const feedback = "<p>First &amp; second<br/>Third</p><p>&lt;em&gt;Literal&lt;/em&gt;</p>";
    const loss = save(
        "loss",
        2,
        {},
        {
            state: "rejected",
            reason: "lead_unavailable",
            value: {
                kind: "lost",
                request: { params: { lead_ids: [2], lost_reason_id: 7, lost_feedback: feedback } },
            },
        }
    );
    patchWithCleanup(crm, {
        async readReviewLeads(ids) {
            expect.step(ids);
            return new Map();
        },
    });
    await mountPanel();
    crm.state.entries = [
        save(
            "edit",
            1,
            {
                stage_id: 8,
                user_id: 12,
                tag_ids: [x2ManyCommands.unlink(14), x2ManyCommands.link(13)],
            },
            { state: "rejected", reason: "refused" }
        ),
        loss,
        refusedNote("note", "Note with emphasis", "<p>Wire note with <strong>markup</strong></p>"),
        refusedNote("wire-only-note", undefined, "<p>Wire-only note</p>"),
    ];
    await contains(REVIEW).click();
    const input = ".o_crm_offline_review_input";
    expect(queryAllTexts(`${reviewRow(MENU, "Edit a lead")} ${input}`)).toEqual([
        "Stage: 8",
        "Salesperson: 12",
        "Tags: Remove a tag and Add a tag",
    ]);
    expect(queryAllTexts(`${reviewRow(MENU, "Mark as lost")} ${input}`)).toEqual([
        "Lost Reason: 7",
        "First & second",
        "Third",
        "<em>Literal</em>",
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
            "<div>Estimate&nbsp;&quot;Caf&#233;&quot;</div>Next</div><ul><li>Call</li><li>Check &#x1f642;</li></ul>",
    ];
    const legacy = refusedNote(
        "legacy",
        undefined,
        '<div data-preview="legacy">Call <strong>next</strong> week</div>' +
            '<!-- draft metadata --><div><a href="/crm/notes/123">Review plans</a> &amp;lt; later</div>'
    );
    legacy.value.request.params.context = { allowed_company_ids: crm.companySelection };
    crm.state.entries = [
        ...feedbacks.map((lostFeedback, index) =>
            save(
                `loss-${index}`,
                index + 1,
                {},
                {
                    state: "rejected",
                    reason: "lead_unavailable",
                    value: {
                        kind: "lost",
                        request: {
                            params: {
                                lead_ids: [index + 1],
                                lost_reason_id: 7,
                                lost_feedback: lostFeedback,
                            },
                        },
                    },
                }
            )
        ),
        legacy,
    ];
    await contains(REVIEW).click();
    const rows = reviewRow(MENU, "Mark as lost");
    const input = `${rows} .o_crm_offline_review_input`;
    await waitFor(input);
    expect(rows).toHaveCount(2);
    expect(queryAll(input).map(({ textContent }) => textContent)).toEqual([
        "Lost Reason: 7",
        "Approval: <limit> & 'terms'",
        "Keep &lt; literal",
        "Lost Reason: 7",
        "Approval: offer",
        'Estimate\u00a0"Café"',
        "Next",
        "Call",
        "Check 🙂",
    ]);
    expect(`${input} *`).toHaveCount(0);
    const noteInput = `${reviewRow(MENU, "Log a note")} .o_crm_offline_review_input`;
    expect(queryAllTexts(noteInput)).toEqual(["Call next week", "Review plans &lt; later"]);
    expect(`${noteInput} *`).toHaveCount(0);
    expect(parsedFeedback).toEqual([]);
});

for (const { preset, panel, action, button, message, failure } of [
    {
        preset: "desktop",
        panel: MENU,
        action: "open",
        button: OPEN,
        message: "This lead could not be opened.",
    },
    {
        preset: "desktop",
        panel: MENU,
        action: "discard",
        button: DISCARD,
        message: "This change could not be discarded.",
        failure: false,
    },
    {
        preset: "mobile",
        panel: DIALOG,
        action: "retry",
        button: RETRY,
        message: "This change still could not be sent.",
        failure: { refused: true },
    },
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
        crm.state.entries = [save("edit", 1), refusedNote("note", "Own note")];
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
const WORKER_LIFECYCLE = "Worker lifecycle and boot resources";
beforeEach((test) => {
    if (test.parent.name === WORKER_LIFECYCLE) {
        return;
    }
    const { localStorage, Storage } = browser;
    patchWithCleanup(browser, {
        Storage: {
            [Symbol.hasInstance]: (storage) =>
                storage === localStorage || storage instanceof Storage,
        },
    });
});

function isolateDurableStorage() {
    const factory = window.indexedDB;
    const NativeBroadcastChannel = Reflect.get(globals, "BroadcastChannel", window);
    const prefix = `hoot-crm-status-${Reflect.get(globals, "crypto", window).randomUUID()}`;
    const databases = new Map([
        ["offline_queue", null],
        ["crm_offline", null],
    ]);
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
        await Promise.all(
            [...databases.keys()].map(
                (name) =>
                    new Promise((resolve, reject) => {
                        const request = factory.deleteDatabase(`${prefix}-${name}`);
                        request.onsuccess = resolve;
                        request.onerror = () => reject(request.error);
                        request.onblocked = () =>
                            reject(new Error(`Test database is still open: ${name}`));
                    })
            )
        );
    });
    return {
        setup() {
            const { BroadcastChannel } = window;
            patchWithCleanup(window, {
                BroadcastChannel: class extends BroadcastChannel {
                    constructor(name) {
                        if (name === "odoo-offline-scope") {
                            return (scopeChannel ??= new NativeBroadcastChannel(
                                `${prefix}-${name}`
                            ));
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
        connectPeer() {
            const peer = new NativeBroadcastChannel(`${prefix}-odoo-offline-scope`);
            after(() => peer.close());
            return (notice) => {
                const marker = Reflect.get(globals, "crypto", window).randomUUID();
                return new Promise((resolve) => {
                    const received = ({ data }) => {
                        if (data.marker === marker) {
                            scopeChannel.removeEventListener("message", received);
                            resolve();
                        }
                    };
                    scopeChannel.addEventListener("message", received);
                    peer.postMessage({ type: "offline_keyed_sender", ...notice, marker });
                });
            };
        },
        getCrmDatabase() {
            return databases.get("crm_offline");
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

async function startDurableReview({ startOnline = false } = {}) {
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
        access_signature: "b2".repeat(32),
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
    expect(
        await journal.updateKeys(owner, { readKey: await importReadKey(readSecret) }, revision)
    ).toBe(true);
    expect((await offline.revalidateKeyed(CRM_OFFLINE_HANDLER))?.ready).toBe(true);
    if (!startOnline) {
        await setOffline(true);
    }
    const reader = await openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
    after(() => reader.close());
    const read = () => reader.list(owner);
    async function enqueue(args, dependency) {
        let entry;
        expect(
            await offline.submit(CRM_OFFLINE_HANDLER, {
                kind: "call_kw",
                params: {
                    model: LEAD,
                    method: "web_save",
                    args,
                    kwargs: { context: user.context, specification: {} },
                },
                dependency,
                onQueued: (queued) => {
                    entry = queued;
                },
            })
        ).toEqual({ queued: true });
        return entry;
    }
    return { crm, journal, owner, read, enqueue, setOffline };
}

test.tags("mobile");
test("A cut-link Save commits before idle form choice reads", async () => {
    const { crm, read, setOffline } = await startDurableReview({ startOnline: true });
    const currentController = { action: { res_model: LEAD } };
    patchWithCleanup(crm.action, {
        get currentController() {
            return currentController;
        },
    });
    const [lead] = MockServer.env[LEAD].create([{ name: "Harbor" }]);
    await mountView({
        type: "form",
        resModel: LEAD,
        resId: lead,
        arch: '<form js_class="crm_form"><field name="name" widget="text"/></form>',
    });
    const idle = [];
    patchWithCleanup(browser, { requestIdleCallback: (callback) => idle.push(callback) });
    const models = [];
    patchWithCleanup(crm.offline, {
        async searchMany2XRecords(model) {
            models.push(model);
            return super.searchMany2XRecords(...arguments);
        },
    });

    await setOffline(true);
    await waitFor(LIVE);
    await contains('.o_field_widget[name="name"] textarea').edit("Harbor West", { confirm: false });
    queryOne(".o_form_button_save").click();
    await waitFor(`${LIVE} span:text("Waiting to send: Opportunity")`);
    expect(models).toEqual([]);
    expect(await read()).toMatchObject([
        {
            state: "pending",
            value: { request: { params: { args: [[lead], { name: "Harbor West" }] } } },
        },
    ]);

    for (const resume of idle.splice(0)) {
        resume();
    }
    await waitUntil(() => models.length >= 2);
    expect([...new Set(models)].sort()).toEqual(["crm.tag", "res.users"]);
});

for (const abort of [false, true]) {
    test(`Manual Save ${
        abort
            ? "retains the draft when intake aborts"
            : "publishes after durable intake without replacing form data"
    }`, async () => {
        const { crm, journal, read, setOffline } = await startDurableReview({ startOnline: true });
        const currentController = { action: { res_model: LEAD } };
        patchWithCleanup(crm.action, {
            get currentController() {
                return currentController;
            },
        });
        const [lead] = MockServer.env[LEAD].create([{ name: "Harbor" }]);
        const view = await mountView({
            type: "form",
            resModel: LEAD,
            resId: lead,
            arch: `<form js_class="crm_form"><field name="name" widget="text"/></form>`,
        });
        const controller = findComponent(view, (component) => "getOfflineLeadHelper" in component);
        const record = controller.model.root;
        const data = record.data;
        await setOffline(true);
        await waitFor(LIVE);
        const entered = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(release.resolve);
        patchWithCleanup(journal, {
            async intake() {
                entered.resolve();
                await release.promise;
                if (abort) {
                    throw new DOMException("", "AbortError");
                }
                return super.intake(...arguments);
            },
        });
        const routes = watchProtectedRequests();
        const name = '.o_field_widget[name="name"] textarea';
        await contains(name).edit("Harbor West", { confirm: false });
        expect(name).toHaveValue("Harbor West");
        expect(controller.statusIndicator.props().isDirty).toBe(true);
        expect(".o_form_status_indicator_buttons").not.toHaveClass("invisible");
        const button = queryOne(".o_form_button_save");
        button.click();
        await entered.promise;
        expect(record.dirty).toBe(true);
        expect(record._values.name).toBe("Harbor");
        expect(liveMessages()).not.toInclude("Waiting to send: Opportunity");
        expect(await read()).toEqual([]);
        release.resolve();
        if (abort) {
            await waitFor(
                '.o_notification:contains("This change could not be saved on this device")'
            );
            expect(record.dirty).toBe(true);
            expect(liveMessages()).not.toInclude("Waiting to send: Opportunity");
            expect(await read()).toEqual([]);
        } else {
            await waitFor(`${LIVE} span:text("Waiting to send: Opportunity")`);
            expect(record.dirty).toBe(false);
            expect(record._values.name).toBe("Harbor West");
            expect(record.data).toBe(data);
            expect(await read()).toMatchObject([
                {
                    state: "pending",
                    value: { request: { params: { args: [[lead], { name: "Harbor West" }] } } },
                },
            ]);
        }
        expect(routes).toEqual([]);
        expect(crm.isDegraded()).toBe(true);
    });
}

test.tags("desktop");
test("A passive CRM tab follows the owner’s peer replay through stale notices, loss and retirement", async () => {
    const { crm, journal, owner, enqueue } = await startDurableReview();
    const { offline } = crm;
    patchWithCleanup(offline, { _wakeKeyed() {} });
    const entries = [];
    for (const value of [100, 200, 300]) {
        entries.push(await enqueue([[1], { expected_revenue: value }]));
    }
    await crm.refreshEntries(offline.keyedRevision());
    const post = durableStorage.connectPeer();
    const send = async (notice) => {
        await post({ epoch: owner.epoch, ...notice });
        await waitUntilIdle(status);
    };
    let now = browser.performance.now();
    patchWithCleanup(browser.performance, { now: () => now });
    const tick = () => browser.performance.timeOrigin + ++now;
    const start = (key) => ({
        kind: "watch_flight",
        token: window.crypto.randomUUID(),
        startedAt: tick(),
        details: { name: CRM_OFFLINE_HANDLER, key, first: false },
    });
    const clear = ({ token }, connection, observedAt = tick()) =>
        send({ kind: "watch_end", token, details: { connection, observedAt } });
    const refresh = async () => {
        const previous = offline.keyedRevision();
        await post({ epoch: owner.epoch, kind: "revision" });
        await waitUntil(() => crm.state.queueRevision > previous);
        await waitUntilIdle(status);
    };
    const status = await mountWithCleanup(CrmOfflineStatus, {
        props: { leadId: 1, fields: { expected_revenue: { string: "Expected Revenue" } } },
    });
    const loss = "Waiting for the connection.";
    const fields = "Waiting to send: Expected Revenue";
    tick();
    crm.onCrmResponse({ error: new ConnectionLostError() });
    crm.state.navigationReason = crmOfflineReasons.connection_lost;
    await animationFrame();
    expect(liveMessages()).toEqual(["3 changes waiting to send", loss, fields]);
    const first = start(entries[0].key);
    await send({ ...first, epoch: window.crypto.randomUUID() });
    expect(liveMessages()).toEqual(["3 changes waiting to send", loss, fields]);
    await send(first);
    expect(offline.keyedSending()).toBe(null);
    expect(liveMessages()).toEqual(["Sending 1 of 3", fields]);

    await clear(first, "lost");
    expect(liveMessages()).toEqual(["3 changes waiting to send", loss, fields]);
    await send(first);
    expect(liveMessages()).toEqual(["3 changes waiting to send", loss, fields]);
    const retry = start(entries[0].key);
    await send(retry);
    expect(liveMessages()).toEqual(["Sending 1 of 3", fields]);
    await clear(retry, "connected");
    expect(liveMessages()).toEqual(["3 changes waiting to send", fields]);
    expect(await journal.settle(owner, entries[0].key, { state: "retired" })).toBe(true);
    await refresh();
    expect(liveMessages()).toEqual(["2 changes waiting to send", fields]);
    const second = start(entries[1].key);
    await send(second);
    await clear(retry, "lost");
    await send(first);
    expect(liveMessages()).toEqual(["Sending 2 of 3", fields]);

    await clear(second, "lost");
    expect(liveMessages()).toEqual(["2 changes waiting to send", loss, fields]);
    const retrySecond = start(entries[1].key);
    await send(retrySecond);
    crm.state.awaitingScope = true;
    await animationFrame();
    expect(liveMessages()).toEqual(["Sending 2 of 3"]);
    crm.state.awaitingScope = false;
    await clear(retrySecond, "connected");
    expect(await journal.settle(owner, entries[1].key, { state: "retired" })).toBe(true);
    await refresh();
    expect(liveMessages()).toEqual(["1 change waiting to send", fields]);
    const blocked = start(entries[2].key);
    await send(blocked);
    await send({ kind: "watch_end", token: blocked.token });
    const hold = { reason: "not_ready", token: window.crypto.randomUUID() };
    await journal.senderHold(owner, hold);
    await refresh();
    expect(offline.hasKeyedGuardHold(CRM_OFFLINE_HANDLER)).toBe(true);
    expect(liveMessages()).toEqual(["1 change waiting to send", NOT_READY, fields]);
    await journal.resume(owner, { holdToken: hold.token });
    await refresh();
    const third = start(entries[2].key);
    await send(third);
    expect(liveMessages()).toEqual(["Sending 3 of 3"]);

    offline.isOffline.set(false);
    await animationFrame();
    tick();
    offline.isOffline.set(true);
    await animationFrame();
    expect(liveMessages()).toEqual(["Sending 3 of 3"]);
    expect(await journal.settle(owner, entries[2].key, { state: "retired" })).toBe(true);
    await refresh();
    expect(liveMessages()).toEqual([loss]);
    await clear(third, "connected");
    await send(third);
    expect(crm.getStatus()).toMatchObject({ pending: 0, sending: null, waiting: false });
    expect(offline.isOffline()).toBe(true);
    expect(crm.isDegraded()).toBe(true);
    expect(liveMessages()).toEqual([]);
    tick();
    crm.onCrmResponse({ error: new ConnectionLostError() });
    await animationFrame();
    expect(liveMessages()).toEqual([loss]);

    crm.onOwnerEnded(owner, "session_expired");
    await send(start(entries[2].key));
    expect(crm.getStatus()).toMatchObject({ pending: 0, sending: null });
    expect(liveMessages()).toEqual([LOCKED]);
});

test.tags("desktop");
test("Discarding a refusal does not drop a peer guard hold", async () => {
    const { crm, journal, owner, enqueue } = await startDurableReview();
    const { offline } = crm;
    await enqueue([[1], { expected_revenue: 100 }]);
    const refused = await enqueue([[1], { expected_revenue: 200 }]);
    const peer = await openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
    after(() => peer.close());
    expect(await peer.settle(owner, refused.key, { state: "rejected", reason: "refused" })).toBe(
        true
    );
    const hold = { reason: "not_ready", token: window.crypto.randomUUID() };
    await peer.senderHold(owner, hold);

    const readStarted = Promise.withResolvers();
    const releaseRead = Promise.withResolvers();
    after(releaseRead.resolve);
    let holdFirstRead = true;
    patchWithCleanup(journal, {
        async senderHold() {
            const result = await super.senderHold(...arguments);
            if (holdFirstRead) {
                holdFirstRead = false;
                readStarted.resolve();
                await releaseRead.promise;
            }
            return result;
        },
    });
    const refreshes = [];
    patchWithCleanup(offline, {
        _refreshKeyedFromPeer() {
            const refresh = super._refreshKeyedFromPeer(...arguments);
            refreshes.push(refresh);
            return refresh;
        },
    });
    const status = await mountWithCleanup(CrmOfflineStatus);
    const post = durableStorage.connectPeer();
    await post({ epoch: owner.epoch, kind: "revision" });
    await readStarted.promise;
    expect(await offline.discardKeyed(CRM_OFFLINE_HANDLER, refused.key)).toBe(true);
    releaseRead.resolve();
    await Promise.all(refreshes);
    await waitUntil(() => crm.state.queueRevision === offline.keyedRevision());
    const { pending, rejected, guardUnavailable } = crm.getStatus();
    expect([pending, rejected, String(guardUnavailable)]).toEqual([1, 0, NOT_READY]);
    await waitUntilIdle(status);
    expect(liveMessages()).toEqual(["1 change waiting to send", NOT_READY]);
});

test.tags("desktop");
test("A peer's healthy first attempt is not shown as backlog", async () => {
    const { crm, scope } = await startStatus();
    const age = signal("");
    patchWithCleanup(crm, { savedAge: age });
    const post = durableStorage.connectPeer();
    const flight = {
        epoch: scope.epoch,
        kind: "watch_flight",
        token: window.crypto.randomUUID(),
        startedAt: 1,
        details: { name: CRM_OFFLINE_HANDLER, key: "first", first: true },
    };
    await mountWithCleanup(CrmOfflineStatus, {
        props: { leadId: 1, fields: { name: { string: "Name" } } },
    });
    await post(flight);
    crm.state.entries = [save("first", 1)];
    await animationFrame();
    expect(crm.getStatus()).toMatchObject({ pending: 1, visible: false });
    expect(STATUS).toHaveCount(0);

    age.set("Saved at 10:42");
    await animationFrame();
    expect(liveMessages()).toEqual(["Sending 1 of 1", "Saved at 10:42"]);
    crm.state.sending = null;
    await animationFrame();
    expect(liveMessages()).toEqual(["Saved at 10:42"]);
    age.set("");

    await post({
        epoch: scope.epoch,
        kind: "watch_end",
        token: flight.token,
        details: { connection: "lost", observedAt: 2 },
    });
    await animationFrame();
    expect(liveMessages()).toEqual([
        "1 change waiting to send",
        "Waiting for the connection.",
        "Waiting to send: Name",
    ]);
});

test.tags("desktop");
test("A peer reply observed before a newer local loss cannot clear the waiting label", async () => {
    const { crm, scope } = await startStatus();
    const post = durableStorage.connectPeer();
    const token = window.crypto.randomUUID();
    let now = browser.performance.now();
    patchWithCleanup(browser.performance, { now: () => now });
    const tick = () => browser.performance.timeOrigin + ++now;
    crm.state.entries = [save("queued", 1)];
    await mountWithCleanup(CrmOfflineStatus);
    await post({
        epoch: scope.epoch,
        kind: "watch_flight",
        token,
        startedAt: tick(),
        details: { name: CRM_OFFLINE_HANDLER, key: "queued", first: false },
    });
    await animationFrame();
    expect(liveMessages()).toEqual(["Sending 1 of 1"]);
    const observedAt = tick();
    tick();
    crm.onCrmResponse({ error: new ConnectionLostError() });
    await animationFrame();
    expect(liveMessages()).toEqual(["Sending 1 of 1"]);
    await post({
        epoch: scope.epoch,
        kind: "watch_end",
        token,
        details: { connection: "connected", observedAt },
    });
    await animationFrame();
    expect(liveMessages()).toEqual(["1 change waiting to send", "Waiting for the connection."]);
});

for (const mode of ["cold empty", "warm", "cold with stored work"]) {
    test(`Publish a committed offline save without waiting for a ${mode} projection`, async () => {
        const { crm, journal, owner, read, enqueue } = await startDurableReview();
        const { offline } = crm;
        await crm.refreshEntries(offline.keyedRevision());
        const earlier = mode === "cold empty" ? null : await enqueue([[2], { name: "Earlier" }]);
        if (mode !== "warm") {
            crm.queueProjection = null;
            crm.queueRefresh = null;
            crm.state.entries = [];
            crm.state.queueRevision = undefined;
        }
        const status = await mountWithCleanup(CrmOfflineStatus, {
            props: { leadId: 1, fields: { priority: { string: "Priority" } } },
        });
        const release = Promise.withResolvers();
        after(release.resolve);
        const reads = [];
        patchWithCleanup(offline, {
            async keyedProjection(after) {
                reads.push(after);
                await release.promise;
                return super.keyedProjection(after);
            },
        });
        const existing = earlier ? [{ key: earlier.key, state: "pending" }] : [];
        expect(await read()).toMatchObject(existing);
        expect(liveMessages()).not.toInclude("Waiting to send: Priority");
        const queued = await enqueue([[1], { priority: "1" }]);
        expect(await read()).toMatchObject([...existing, { key: queued.key, state: "pending" }]);
        await waitUntilIdle(status);
        expect(liveMessages()).toInclude("Waiting to send: Priority");
        const projected = crm.state.entries.find(({ key }) => key === queued.key);
        if (mode === "cold with stored work") {
            expect(reads).toEqual([undefined]);
            expect(crm.state.queueRevision).toBe(undefined);
        } else {
            expect(reads).toEqual([]);
            expect(crm.state.queueRevision).toBe(offline.keyedRevision());
        }
        release.resolve();
        await crm.refreshEntries(offline.keyedRevision());
        expect(crm.getStatus().pending).toBe(earlier ? 2 : 1);
        if (mode !== "cold with stored work") {
            expect(crm.state.entries.find(({ key }) => key === queued.key)).toBe(projected);
        }

        expect(
            await journal.settle(owner, queued.key, { state: "rejected", reason: "refused" })
        ).toBe(true);
        offline.keyedRevision.set(offline.keyedRevision() + 1);
        await crm.refreshEntries(offline.keyedRevision());
        await waitUntilIdle(status);
        expect(liveMessages()).not.toInclude("Waiting to send: Priority");
        expect(liveMessages()).toInclude("1 change could not be sent");
    });
}

for (const outcome of ["lose its reply", "refuse the save"]) {
    test(`Keep a first online save in flight until it can ${outcome}`, async () => {
        const locks = Reflect.get(globals, "navigator", window).locks;
        const namespace = Reflect.get(globals, "crypto", window).randomUUID();
        patchWithCleanup(browser.navigator.locks, {
            request(name, ...args) {
                return locks.request(`${namespace}:${name}`, ...args);
            },
        });
        const { crm, journal, read } = await startDurableReview({ startOnline: true });
        const { offline } = crm;
        const wire = Promise.withResolvers();
        const reply = Promise.withResolvers();
        const traceWrite = Promise.withResolvers();
        const releaseTrace = Promise.withResolvers();
        after(() => {
            reply.resolve(new Response("", { status: 502 }));
            releaseTrace.resolve();
        });
        onRpc("/crm/offline/call_kw/crm.lead/web_save", async (request) => {
            wire.resolve(await request.json());
            return reply.promise;
        });
        patchWithCleanup(journal, {
            async noteTraceOutcome(owner, trace, result) {
                if (result.outcome === "connection_lost") {
                    traceWrite.resolve();
                    await releaseTrace.promise;
                }
                return super.noteTraceOutcome(...arguments);
            },
        });
        await mountWithCleanup(CrmOfflineStatus, {
            props: { leadId: 1, fields: { priority: { string: "Priority" } } },
        });
        let queued;
        const save = offline.submit(CRM_OFFLINE_HANDLER, {
            kind: "call_kw",
            params: {
                model: LEAD,
                method: "web_save",
                args: [[1], { priority: "1" }],
                kwargs: { context: user.context, specification: {} },
            },
            onQueued: (entry) => (queued = entry),
        });
        const {
            id,
            params: {
                offline: { op: key, resend, intake },
            },
        } = await wire.promise;
        expect({ resend, intake }).toEqual({ resend: false, intake: "online" });
        expect(await read()).toMatchObject([{ key, state: "pending", attempted: true }]);
        await waitUntil(() => crm.getStatus().pending === 1);
        await animationFrame();
        expect(liveMessages()).not.toInclude("Waiting to send: Priority");
        expect(offline.isKeyedFirstAttempt(key)).toBe(true);
        expect(queued).toBe(undefined);
        offline.isOffline.set(true);
        await animationFrame();
        expect(liveMessages()).not.toInclude("1 change waiting to send");
        expect(liveMessages()).not.toInclude("Waiting to send: Priority");
        offline.isOffline.set(false);
        if (outcome === "lose its reply") {
            reply.resolve(new Response("", { status: 502 }));
            await traceWrite.promise;
            await waitFor(`${LIVE} span:text("Waiting to send: Priority")`);
            expect(queued).toBe(undefined);
            releaseTrace.resolve();
            expect(await save).toEqual({ queued: true });
            expect(queued.key).toBe(key);
            expect(await read()).toMatchObject([{ key, state: "pending", attempted: true }]);
        } else {
            const message = "The rep cannot save this change";
            const refusal = {
                jsonrpc: "2.0",
                id,
                error: {
                    code: 0,
                    message: "Odoo Server Error",
                    data: {
                        name: "odoo.exceptions.ValidationError",
                        message,
                        arguments: [message],
                        context: {
                            crm_offline_rejection: "business",
                            offline_refusal: { key, code: "ValidationError", replay: false },
                        },
                    },
                },
            };
            reply.resolve(new Response(JSON.stringify(refusal)));
            const result = await save;
            expect(result).toMatchObject({ refused: true });
            expect(result.error?.data.message).toBe(message);
            expect(queued).toBe(undefined);
            expect(await read()).toEqual([]);
            await waitForNone(REVIEW);
            expect(liveMessages()).not.toInclude("Waiting to send: Priority");
        }
    });
}

for (const hold of ["before the read starts", "with the read in flight"]) {
    test.tags("desktop");
    test(`Reconcile a peer retirement ${hold} when an older local intake is published last`, async () => {
        const { crm, journal, owner, read, enqueue } = await startDurableReview();
        const { offline } = crm;
        await crm.refreshEntries(offline.keyedRevision());
        const status = await mountWithCleanup(CrmOfflineStatus, {
            props: { leadId: 1, fields: { priority: { string: "Priority" } } },
        });
        const committed = Promise.withResolvers();
        const publishLocal = Promise.withResolvers();
        const peerRefresh = Promise.withResolvers();
        const publishRead = Promise.withResolvers();
        const peerSignal = offline.keyedRevision() + 1;
        const beforeRead = hold === "before the read starts";
        after(() => {
            publishLocal.resolve();
            publishRead.resolve();
        });
        patchWithCleanup(journal, {
            async intake() {
                const entry = await super.intake(...arguments);
                committed.resolve(entry);
                await publishLocal.promise;
                return entry;
            },
        });
        if (beforeRead) {
            patchWithCleanup(crm, {
                async refreshEntries(signal) {
                    if (signal === peerSignal) {
                        peerRefresh.resolve();
                        await publishRead.promise;
                    }
                    return super.refreshEntries(signal);
                },
            });
        }
        patchWithCleanup(offline, {
            async keyedProjection(after) {
                const result = await super.keyedProjection(after);
                if (!beforeRead) {
                    peerRefresh.resolve(result);
                }
                await publishRead.promise;
                return result;
            },
        });

        const save = enqueue([[1], { priority: "1" }]);
        const { key, projection } = await committed.promise;
        expect(await read()).toMatchObject([{ key, state: "pending" }]);
        expect(REVIEW).toHaveCount(0);

        const peer = await openOfflineJournal({ makeCodec: (key) => new Crypto(key) });
        after(() => peer.close());
        expect(await peer.settle(owner, key, { state: "retired" })).toBe(true);
        const post = durableStorage.connectPeer();
        await post({ epoch: owner.epoch, kind: "revision" });
        const readResult = await peerRefresh.promise;
        if (!beforeRead) {
            expect(readResult).toMatchObject({
                revision: projection.revision + 1,
                entries: [{ key }],
            });
        }

        publishLocal.resolve();
        expect((await save).key).toBe(key);
        await waitUntilIdle(status);
        expect(liveMessages()).toInclude("Waiting to send: Priority");
        expect(REVIEW).toHaveCount(1);

        publishRead.resolve();
        await crm.refreshEntries(offline.keyedRevision());
        await waitUntilIdle(status);
        expect(await read()).toEqual([]);
        expect(crm.getStatus().pending).toBe(0);
        expect(liveMessages()).not.toInclude("Waiting to send: Priority");
        expect(REVIEW).toHaveCount(0);
        expect(await crm.getReviewPage()).toEqual({ entries: [], next: undefined });
    });
}

test("Pending state controls check only state actions on the requested lead", async () => {
    const { crm, journal, owner, read, enqueue } = await startDurableReview();
    await enqueue([[1], { priority: "1" }]);
    await enqueue([[1], { expected_revenue: 500 }]);
    await enqueue([[2], { priority: "2" }]);
    expect(
        await crm.offline.submit(CRM_OFFLINE_HANDLER, {
            kind: "call_kw",
            params: {
                model: LEAD,
                method: "action_archive",
                args: [[1]],
                kwargs: { context: user.context },
            },
        })
    ).toEqual({ queued: true });
    await crm.refreshEntries(crm.offline.keyedRevision());
    const archive = (await read()).at(-1);
    const checked = [];
    patchWithCleanup(crm, {
        _canShowEntryDetail(entry) {
            checked.push(entry.key);
            return super._canShowEntryDetail(...arguments);
        },
    });
    expect(crm.hasPendingStateAction([2])).toBe(false);
    expect(crm.hasPendingStateAction([1])).toBe(true);
    expect(checked).toEqual([archive.key]);

    crm.state.savedCompanyScopeChecked = false;
    expect(crm.hasPendingStateAction([1])).toBe(false);
    crm.state.savedCompanyScopeChecked = true;
    expect(await journal.settle(owner, archive.key, { state: "rejected", reason: "refused" })).toBe(
        true
    );
    const revision = crm.offline.keyedRevision() + 1;
    crm.offline.keyedRevision.set(revision);
    await crm.refreshEntries(revision);
    expect(crm.hasPendingStateAction([1])).toBe(false);
    expect(checked).toEqual([archive.key]);
});

for (const [part, method] of [
    ["metadata", "reviewKeys"],
    ["details", "list"],
    ["projection", "projection"],
]) {
    test.tags("mobile");
    test(`Review reports a journal ${part} failure and reloads the existing change after reopening`, async () => {
        const { crm, journal, owner, read, enqueue } = await startDurableReview();
        const edit = await enqueue([[1], { name: "Kept offline" }]);
        expect(
            await journal.settle(owner, edit.key, {
                state: "rejected",
                reason: "refused",
                retryable: true,
            })
        ).toBe(true);
        const revise = () => crm.offline.keyedRevision.set(crm.offline.keyedRevision() + 1);
        revise();
        await crm.refreshEntries(crm.offline.keyedRevision());
        if (method === "projection") {
            crm.state.persistence = false;
        }
        await mountWithCleanup(CrmOfflineStatus);
        const row = reviewRow(DIALOG, "Edit a lead");
        const close = `${DIALOG} .modal-footer button:text('Close')`;
        await contains(REVIEW).click();
        await waitFor(`${row} ${RETRY}`);
        const readStarted = Promise.withResolvers();
        const heldRead = Promise.withResolvers();
        after(() => heldRead.resolve());
        const providerJournal = await getOfflineJournal();
        const original = providerJournal[method];
        let failing = true;
        patchWithCleanup(providerJournal, {
            async [method](...args) {
                if (failing) {
                    readStarted.resolve();
                    await heldRead.promise;
                }
                return original.apply(this, args);
            },
        });
        revise();
        await readStarted.promise;
        if (method !== "projection") {
            await waitFor(REVIEW_LOADING);
            expect(row).toHaveCount(0);
        }
        heldRead.reject(new DOMException("Private journal failure detail", "AbortError"));
        await waitFor(REVIEW_READ_ERROR);
        expect(REVIEW_LOADING).toHaveCount(0);
        expect(row).toHaveCount(0);
        expect(`${DIALOG} .o_crm_offline_review`).not.toHaveText(
            /Private journal failure detail|No changes to review/
        );
        expect(crm.offline.keyedStorageUnavailable()).toBe(true);
        if (method === "list") {
            expect(
                await crm.offline.keyedEntries(CRM_OFFLINE_HANDLER, { keys: [edit.key] })
            ).toEqual([]);
        }
        expect((await read()).map(({ key }) => key)).toEqual([edit.key]);
        await contains(close).click();
        await waitForNone(DIALOG);
        failing = false;
        await contains(REVIEW).click();
        await waitFor(`${row} ${RETRY}`);
        expect(REVIEW_READ_ERROR).toHaveCount(0);
        expect(`${row} .o_crm_offline_review_input`).toHaveText("Name: Kept offline");
    });
}

test.tags("mobile");
test("Strict Review metadata falls back when the journal can no longer verify the owner", async () => {
    const { crm, owner, enqueue } = await startDurableReview();
    await enqueue([[1], { name: "Offline edit" }]);
    await crm.refreshEntries(crm.offline.keyedRevision());
    const started = Promise.withResolvers();
    const heldRead = Promise.withResolvers();
    after(() => heldRead.resolve([]));
    let canVerifyOwner = true;
    patchWithCleanup(await getOfflineJournal(), {
        async assertOwner(expected, options) {
            if (!canVerifyOwner && expected.epoch === owner.epoch) {
                throw new DOMException("Cannot verify the owner", "AbortError");
            }
            return super.assertOwner(expected, options);
        },
        reviewKeys() {
            started.resolve();
            return heldRead.promise;
        },
    });
    const keys = crm.offline.keyedReviewKeys(CRM_OFFLINE_HANDLER, 0, 1);
    await started.promise;
    canVerifyOwner = false;
    heldRead.reject(new DOMException("Retired journal read", "AbortError"));
    expect(await keys).toEqual([]);
    expect(crm.offline.keyedStorageUnavailable()).toBe(false);
});

test.tags("desktop");
test("Review names a pending move only while its create is visible and pending", async () => {
    const { crm, journal, owner, enqueue } = await startDurableReview();
    const name = "<Harbor opportunity>";
    const create = await enqueue([[], { name }]);
    const move = await enqueue([[create.key], { stage_id: 8 }], create.key);
    await crm.refreshEntries(crm.offline.keyedRevision());
    const { entries } = await crm.getReviewPage(create.seq);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ key: move.key, pendingCreateName: name });

    after(crm.setViewContext({}));
    await mountPanel();
    await contains(REVIEW).click();
    const row = reviewRow(MENU, "Move to another stage");
    const label = `${row} span[dir=auto]`;
    await waitFor(label);
    expect(label).toHaveText(name);
    expect(`${row} ${OPEN}`).toHaveCount(0);

    crm.state.savedCompanyScopeChecked = false;
    await waitForNone(label);
    expect((await crm.getReviewPage(create.seq)).entries[0].pendingCreateName).toBe(undefined);
    crm.state.savedCompanyScopeChecked = true;
    await waitFor(label);
    expect(await journal.settle(owner, create.key, { state: "rejected", reason: "refused" })).toBe(
        true
    );
    crm.offline.keyedRevision.set(crm.offline.keyedRevision() + 1);
    await waitFor(`${row} p:text('Waits for: Create an opportunity')`);
    expect(label).toHaveCount(0);
});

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
        expect(
            await journal.settle(owner, entry.key, {
                state: "rejected",
                reason: "refused",
                retryable: true,
            })
        ).toBe(true);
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
            "Try again",
            "Sends after your later changes.",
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
    expect(afterRetry.slice(0, -1)).toEqual(
        entries.slice(1).map((entry) => ({ ...entry, settled: edit.seq }))
    );
    expect(entries.map(({ key }) => key)).not.toInclude(retry.key);
    expect(retry).toMatchObject({ seq: independent.seq + 1, state: "pending", value: edit.value });
    expect(retry.retryable).toBe(undefined);

    await contains(`${createRow} ${DISCARD}`).click();
    await waitForNone(`${createRow}, ${moveRow}`);
    const settled = independent.seq - 1;
    const remaining = { ...entries[3], settled };
    const queuedRetry = { ...retry, settled };
    expect(await read()).toEqual([remaining, queuedRetry]);

    expect(
        await journal.settle(owner, independent.key, { state: "paused", reason: "owner_mismatch" })
    ).toBe(true);
    await refreshProjection();
    await waitForNone(REVIEW);
    expect(liveMessages()).toEqual(["Sign in as yourself to send these changes."]);
    expect(`${MENU} ${RETRY}, ${MENU} ${DISCARD}`).toHaveCount(0);
    expect(await crm.discard(independent.key)).toBe(false);
    expect(await read()).toEqual([
        { ...remaining, state: "paused", reason: "owner_mismatch" },
        queuedRetry,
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
    patchWithCleanup(crm.offline, { isKeyedFirstAttempt: (key) => key === "first" });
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
    crm.state.entries = crm.state.entries.slice(1);
    crm.offline.keyedSending.set({ name: "crm", key: "second", resend: true });
    await animationFrame();
    expect(liveMessages()).toEqual(["Sending 2 of 3"]);
    crm.offline.keyedSending.set(null);
    crm.state.entries = [
        ...crm.state.entries,
        save("fourth", 4),
        refusedNote("refused", "Own input"),
    ];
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
test("Hide a healthy mobile first flight until another status condition holds", async () => {
    const { crm } = await startStatus();
    patchWithCleanup(crm.offline, { isKeyedFirstAttempt: (key) => key === "first" });
    await mountWithCleanup(CrmOfflineStatus);
    crm.state.entries = [save("first", 1)];
    crm.offline.keyedSending.set({ name: "crm", key: "first", resend: false });
    await animationFrame();
    expect(crm.isDegraded()).toBe(false);
    expect(STATUS).toHaveCount(0);
    const { onSource } = crm.cacheOptions(crm.beginLoad());
    onSource({ source: "disk", savedAt: Date.now() });
    await animationFrame();
    expect(liveMessages()).toEqual(["Sending 1 of 1", "Saved at 10:42"]);
    expect(LIVE).toHaveAttribute("aria-live", "polite");
    onSource({ source: "network", savedAt: Date.now() });
    crm.state.entries = [];
    crm.offline.keyedSending.set(null);
    await animationFrame();
    expect(STATUS).toHaveCount(0);
});

for (const resend of [false, true]) {
    const title = resend
        ? "Announce a mobile replay without disconnected copy after reconnection"
        : "Announce the first send of a queued mobile change while its reply is outstanding";
    test.tags("mobile");
    test(title, async () => {
        const { crm } = await startStatus();
        const { offline } = crm;
        await mountWithCleanup(CrmOfflineStatus);
        crm.state.entries = [save("first", 1)];
        if (resend) {
            crm.state.crmLost = true;
            await animationFrame();
            expect(liveMessages()).toEqual([
                "1 change waiting to send",
                "Waiting for the connection.",
            ]);
            crm.state.crmLost = false;
        }
        offline.keyedSending.set({ name: "crm", key: "first", resend });
        await animationFrame();
        expect(crm.isDegraded()).toBe(false);
        expect(liveMessages()).toEqual(["Sending 1 of 1"]);
        expect(LIVE).toHaveAttribute("aria-live", "polite");
        crm.state.crmLost = true;
        await animationFrame();
        expect(liveMessages()).toEqual(["Sending 1 of 1"]);
        offline.isOffline.set(true);
        await animationFrame();
        expect(liveMessages()).toEqual(["1 change waiting to send", "Waiting for the connection."]);
        crm.state.entries = [];
        offline.keyedSending.set(null);
        crm.state.crmLost = false;
        offline.isOffline.set(false);
        await animationFrame();
        expect(STATUS).toHaveCount(0);
    });
}

for (const total of [1, 9]) {
    test.tags("mobile");
    test(`Show every first dispatch in a replay of ${total} queued changes`, async () => {
        const { crm } = await startStatus();
        const { offline } = crm;
        await mountWithCleanup(CrmOfflineStatus);
        crm.state.entries = Array.from({ length: total }, (_, index) =>
            save(`queued-${index + 1}`, index + 1, undefined, { seq: index + 1 })
        );
        crm.state.crmLost = true;
        crm.state.reason = crmOfflineReasons.connection_lost;
        for (let current = 1; current <= total; current++) {
            offline.keyedSending.set({
                name: CRM_OFFLINE_HANDLER,
                key: `queued-${current}`,
                resend: false,
            });
            await animationFrame();
            expect(liveMessages()).toEqual([`Sending ${current} of ${total}`]);
            if (current === 1) {
                crm.state.crmLost = false;
                await animationFrame();
                expect(liveMessages()).toEqual([`Sending 1 of ${total}`]);
            }
            offline.keyedSending.set(null);
            crm.state.entries = crm.state.entries.slice(1);
        }
        await animationFrame();
        expect(STATUS).toHaveCount(0);
    });
}

for (const total of [9, 50]) {
    test.tags("mobile");
    test(`Restart progress for ${total} queued changes after the first online send is lost`, async () => {
        const { crm } = await startStatus();
        const { offline } = crm;
        const leadId = 1;
        const fields = { stage_id: { string: "Stage" }, priority: { string: "Priority" } };
        await mountWithCleanup(CrmOfflineStatus, { props: { leadId, fields } });
        const entries = [
            save("first", leadId, { stage_id: 2 }, { seq: 1 }),
            save("second", leadId, { priority: "2" }, { seq: 2 }),
            ...Array.from({ length: total - 2 }, (_, index) =>
                save(`queued-${index + 3}`, index + 2, undefined, { seq: index + 3 })
            ),
        ];
        let firstCaller = true;
        patchWithCleanup(offline, {
            isKeyedFirstAttempt(key) {
                offline.keyedRevision();
                return firstCaller && key === entries[0].key;
            },
        });
        crm.state.entries = entries.slice(0, 1);
        offline.keyedSending.set({ name: CRM_OFFLINE_HANDLER, key: entries[0].key, resend: false });
        await animationFrame();
        expect(STATUS).toHaveCount(0);

        crm.onCrmResponse({ error: new ConnectionLostError() });
        offline.isOffline.set(true);
        firstCaller = false;
        offline.keyedRevision.set(offline.keyedRevision() + 1);
        await animationFrame();
        expect(liveMessages()).toEqual([
            "1 change waiting to send",
            "Waiting for the connection.",
            "Waiting to send: Stage",
        ]);
        offline.keyedSending.set(null);
        crm.state.entries = entries;
        await animationFrame();
        expect(liveMessages()).toEqual([
            `${total} changes waiting to send`,
            "Waiting for the connection.",
            "Waiting to send: Stage, Priority",
        ]);
        offline.isOffline.set(false);
        await animationFrame();
        expect(liveMessages()).toEqual([
            `${total} changes waiting to send`,
            "Waiting for the connection.",
            "Waiting to send: Stage, Priority",
        ]);
        crm.state.crmLost = false;

        for (const [index, { key }] of entries.entries()) {
            offline.keyedSending.set({ name: CRM_OFFLINE_HANDLER, key, resend: index === 0 });
            await animationFrame();
            expect(liveMessages()).toEqual([
                `Sending ${index + 1} of ${total}`,
                ...(index === 0 ? ["Waiting to send: Priority"] : []),
            ]);
            offline.keyedSending.set(null);
            crm.state.entries = entries.slice(index + 1);
        }
        await animationFrame();
        expect(STATUS).toHaveCount(0);
    });
}

for (const outcome of ["retired", "queued"]) {
    test.tags("mobile");
    test(`A first submission that ${
        outcome === "retired" ? "retires" : "queues"
    } while status projection lags`, async () => {
        const { crm, scope } = await startStatus({ projectQueue: true });
        const { offline } = crm;
        const entry = save("first", 1);
        const projected = {
            key: entry.key,
            seq: 1,
            name: CRM_OFFLINE_HANDLER,
            state: "pending",
            route: crmOfflineOperations.project(entry.value, entry.creates),
        };
        const delayed = Promise.withResolvers();
        let hasCaller = true;
        patchWithCleanup(offline, {
            isKeyedFirstAttempt: (key) => hasCaller && key === entry.key,
            keyedProjection: (after) =>
                after === 1
                    ? delayed.promise
                    : Promise.resolve({ revision: 1, reset: true, entries: [projected] }),
        });
        const revision = offline.keyedRevision() + 1;
        offline.keyedRevision.set(revision);
        await crm.refreshEntries(revision);
        await mountWithCleanup(CrmOfflineStatus);
        expect(crm.getStatus().pending).toBe(1);
        expect(STATUS).toHaveCount(0);
        offline.keyedSending.set({ name: CRM_OFFLINE_HANDLER, key: entry.key, resend: false });
        await animationFrame();
        expect(STATUS).toHaveCount(0);

        const retired = outcome === "retired";
        if (retired) {
            crm.onKeyedRetired({ owner: scope, key: entry.key });
        }
        hasCaller = false;
        offline.keyedRevision.set(revision + 1);
        offline.keyedSending.set(null);
        await animationFrame();
        expect(crm.state.queueRevision).toBe(revision);
        expect(STATUS).toHaveCount(retired ? 0 : 1);
        expect(liveMessages()).toEqual(retired ? [] : ["1 change waiting to send"]);

        delayed.resolve({ revision: 2, entries: retired ? [{ key: entry.key }] : [] });
        await crm.refreshEntries(revision + 1);
        expect(crm.getStatus().pending).toBe(retired ? 0 : 1);
    });
}

test("Projected pending fields follow intake order and the current lead scope", async () => {
    const { crm, scope } = await startStatus({ projectQueue: true });
    const { offline } = crm;
    const companies = user.context.allowed_company_ids ?? [];
    const rows = [
        ["late", 3, 1, { priority: "2", name: "Later name" }, companies],
        ["first", 1, 1, { name: "New name" }, companies],
        ["other-lead", 2, 2, { phone: "5550102" }, companies],
        ["other-company", 4, 1, { phone: "5550103" }, [98765]],
        ["second", 5, 1, { expected_revenue: 50 }, companies],
    ].map(([key, seq, id, values, allowed_company_ids]) => {
        const { value, creates } = save(key, id, values);
        value.request.params.kwargs.context = { allowed_company_ids };
        return {
            key,
            seq,
            name: CRM_OFFLINE_HANDLER,
            state: "pending",
            route: crmOfflineOperations.project(value, creates),
        };
    });
    patchWithCleanup(offline, {
        keyedProjection: (after) =>
            Promise.resolve({
                revision: 1,
                reset: after === undefined,
                entries: after ? [] : rows,
            }),
    });
    const revision = offline.keyedRevision() + 1;
    offline.keyedRevision.set(revision);
    await crm.refreshEntries(revision);
    await mountWithCleanup(CrmOfflineStatus, {
        props: {
            leadId: 1,
            fields: {
                name: { string: "Name" },
                priority: { string: "Priority" },
                phone: { string: "Phone" },
                expected_revenue: { string: "Expected Revenue" },
            },
        },
    });
    expect(liveMessages()).toInclude("Waiting to send: Name, Priority, Expected Revenue");
    crm.onKeyedRetired({ owner: scope, key: "first" });
    await animationFrame();
    expect(liveMessages()).toInclude("Waiting to send: Priority, Name, Expected Revenue");
    offline.keyedSending.set({ name: CRM_OFFLINE_HANDLER, key: "late", resend: true });
    await animationFrame();
    expect(liveMessages()).toInclude("Waiting to send: Expected Revenue");
    crm.state.revokedLeadIds = new Set([1]);
    await animationFrame();
    expect(liveMessages().some((message) => message.startsWith("Waiting to send:"))).toBe(false);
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

    const missing = crm.cacheOptions(crm.beginLoad());
    crm.announce("not_saved", { navigation: true });
    const alternate = crm.cacheOptions(crm.beginLoad());
    missing.onSource({ source: "disk", savedAt: Date.now() });
    await animationFrame();
    expect(liveMessages()).toEqual(["Not saved on this device."]);
    alternate.onSource({ source: "disk", savedAt: Date.now() });
    await animationFrame();
    expect(liveMessages()).toEqual(["Waiting for the connection.", "Saved at 10:42"]);
});

for (const failure of ["evicted", "outdated"]) {
    test(`Omit saved choices with an ${failure} pipeline payload`, async () => {
        const { crm } = await startStatus();
        const store = await crm.getStore();
        const savedAt = Date.now();
        const pipeline = {
            path: "/odoo/crm",
            actionId: 101,
            viewType: "kanban",
            teamId: false,
            search: { facets: [], key: "" },
            searchState: {},
        };
        expect(await store.savePipeline(pipeline, { savedAt })).toBe(true);
        expect(
            await store.savePipeline({ ...pipeline, viewType: "list" }, { savedAt: savedAt + 1 })
        ).toBe(true);
        expect((await store.listPipelineChoices()).map(({ viewType }) => viewType)).toEqual([
            "list",
            "kanban",
        ]);
        await new Promise((resolve, reject) => {
            const tx = durableStorage.getCrmDatabase().transaction("records", "readwrite");
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
            const request = tx
                .objectStore("records")
                .index("pipelineByTime")
                .openCursor(null, "prev");
            request.onsuccess = () => {
                const cursor = request.result;
                if (failure === "evicted") {
                    cursor.delete();
                } else {
                    cursor.update({ ...cursor.value, savedAt: savedAt - 1 });
                }
            };
        });
        expect((await store.listPipelineChoices()).map(({ viewType }) => viewType)).toEqual([
            "kanban",
        ]);
    });
}

test("Only changed or newly resolved saved lead membership refreshes gate annotations", async () => {
    const { crm } = await startStatus();
    const refreshLeadMembership = () => expect.step("refresh");
    patchWithCleanup(crm, { removeGate: Object.assign(() => {}, { refreshLeadMembership }) });
    crm.state.leadIds = new Set([1]);
    crm.updateLeadMembership(1, true);
    crm.updateLeadMembership(2, false);
    expect.verifySteps([]);
    crm.state.visibleLeadRead = { pending: new Set([1]) };
    crm.updateLeadMembership(1, true);
    expect(crm.state.visibleLeadRead.pending.size).toBe(0);
    crm.updateLeadMembership(2, true);
    crm.updateLeadMembership(1, false);
    expect([...crm.state.leadIds]).toEqual([2]);
    expect.verifySteps(["refresh", "refresh", "refresh"]);
});

test.tags("mobile");
test("A readonly phone field does not evaluate offline edit eligibility", async () => {
    const { crm, setOffline } = await startDurableReview({ startOnline: true });
    const [lead] = MockServer.env[LEAD].create([{ name: "Harbor" }]);
    const evaluated = new Set();
    patchWithCleanup(crm, {
        getFieldDecision(name) {
            evaluated.add(name);
            return super.getFieldDecision(...arguments);
        },
    });
    await mountView({
        type: "form",
        resModel: LEAD,
        resId: lead,
        arch: `<form js_class="crm_form"><field name="name" readonly="1"/><field name="expected_revenue"/></form>`,
    });
    await setOffline(true);
    await waitFor(LIVE);
    expect(".o_field_widget[name='name']").toHaveText("Harbor");
    expect(".o_field_widget[name='name'] input").toHaveCount(0);
    expect(evaluated.has("name")).toBe(false);
    expect(evaluated.has("expected_revenue")).toBe(true);
});

test.tags("mobile");
test("A waiting label updates without invalidating the phone form's status slot", async () => {
    const { crm, server } = await startStatus();
    const [lead] = server.env[LEAD].create([{ name: "Harbor" }]);
    const controller = registry.category("views").get("crm_form").Controller.prototype;
    let formRenders = 0;
    patchWithCleanup(controller, {
        setup() {
            super.setup();
            onPatched(() => formRenders++);
        },
    });
    await mountView({
        type: "form",
        resModel: LEAD,
        resId: lead,
        arch: `<form js_class="crm_form"><field name="name"/></form>`,
    });
    await animationFrame();
    expect(STATUS).toHaveCount(0);
    const renders = formRenders;
    crm.state.entries = [save("edit", lead, { name: "Harbor West" })];
    await waitFor(`${LIVE} span:text("Waiting to send: Opportunity")`);
    expect(formRenders).toBe(renders);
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

test.tags("desktop");
test("A superseded scope read does not restart for every queued lead edit", async () => {
    const { crm, server, scope } = await startStatus();
    const [lead] = server.env[LEAD].create([{ name: "Harbor" }]);
    const view = await mountView({
        type: "form",
        resModel: LEAD,
        resId: lead,
        arch: '<form js_class="crm_form"><field name="name"/></form>',
        config: { cache: false },
    });
    const { model } = findComponent(view, (component) => "getOfflineLeadHelper" in component);
    const started = Promise.withResolvers();
    const stale = Promise.withResolvers();
    after(stale.resolve);
    let reads = 0;
    onRpc(LEAD, "web_read", async ({ parent }) => {
        const result = await parent();
        if (++reads === 1) {
            started.resolve();
            await stale.promise;
            throw new ConnectionLostError();
        }
        return result;
    });
    let pending = true;
    patchWithCleanup(crm, { hasPendingLeadEdits: (id) => id === lead && pending });
    crm.beginRevalidation();
    await crm.scopePaint;
    crm.finishRevalidation();
    await started.promise;

    const settle = (key, name) => {
        server.env[LEAD].write([lead], { name });
        const entry = save(key, lead, { name }, { epoch: scope.epoch });
        entry.value.request.params.kwargs.context = user.context;
        const result = saveReceipt(entry, lead);
        crm.onWriteSettlement(entry, crmOfflineOperations.classify({ entry, result }));
    };
    settle("first", "Harbor interim");
    stale.resolve();
    await model.mutex.getUnlockedDef();
    await animationFrame();
    expect(reads).toBe(1);
    expect(crm.isDegraded()).toBe(false);
    expect('.o_crm_offline_helper [role="status"]').toHaveText("This needs the connection.");

    pending = false;
    settle("last", "Harbor West");
    await waitFor('.o_field_widget[name="name"] input');
    expect('.o_field_widget[name="name"] input').toHaveValue("Harbor West");
    expect(reads).toBe(2);
});

for (const receipt of [true, false]) {
    test.tags("desktop");
    test(`Refresh the mounted form after ${
        receipt ? "receipt-only" : "boot-dispatched"
    } retirement`, async () => {
        const { crm, server, scope } = await startStatus();
        const [lead] = server.env[LEAD].create([{ name: "Harbor", expected_revenue: 50 }]);
        let displayName;
        const view = await mountView({
            type: "form",
            resModel: LEAD,
            resId: lead,
            arch: `<form js_class="crm_form"><field name="name"/><field name="expected_revenue"/></form>`,
            config: {
                cache: false,
                setDisplayName: (name) => {
                    displayName = name;
                },
            },
        });
        const controller = findComponent(
            view,
            (component) => typeof component.getOfflineLeadHelper === "function"
        );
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
    const [lead] = server.env[LEAD].create([
        {
            name: "Harbor",
            email_from: "old@example.test",
            phone: "5550100",
        },
    ]);
    const view = await mountView({
        type: "form",
        resModel: LEAD,
        resId: lead,
        arch: `<form js_class="crm_form">
            <header><button name="action_set_won_rainbowman" type="object" string="Won"
                invisible="email_from != 'draft@example.test' or phone != '5550101'"/></header>
            <field name="name"/><field name="email_from" widget="email"/><field name="phone" widget="phone"/>
        </form>`,
        config: { cache: false },
    });
    const { model } = findComponent(
        view,
        (component) => typeof component.getOfflineLeadHelper === "function"
    );
    const root = model.root;
    const email = '.o_field_widget[name="email_from"] input';
    const phone = '.o_field_widget[name="phone"] input';
    const button = '.o_form_view button[name="action_set_won_rainbowman"]';
    expect(button).toHaveCount(0);
    await contains(email).edit("draft@example.test");
    await contains(phone).edit("5550101");
    expect(button).toHaveCount(1);

    server.env[LEAD].write([lead], {
        name: "Harbor West",
        email_from: "new@example.test",
        phone: "5550102",
    });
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
        type: "form",
        resModel: LEAD,
        resId: lead,
        arch: '<form js_class="crm_form"><field name="name"/></form>',
        config: {
            cache: false,
            setDisplayName: (name) => {
                displayName = name;
            },
        },
    });
    await firstRead.promise;
    server.env[LEAD].write([lead], { name: "Harbor West" });
    const entry = save("boot-settlement", lead, { name: "Harbor West" }, { epoch: scope.epoch });
    entry.value.request.params.kwargs.context = user.context;
    crm.onWriteSettlement(entry, crmOfflineOperations.classify({ entry, result: [{ id: lead }] }));
    release.resolve();
    const view = await mounting;
    const controller = findComponent(
        view,
        (component) => typeof component.getOfflineLeadHelper === "function"
    );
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
    const view = await mountView({
        type: "form",
        resModel: LEAD,
        resId: lead,
        arch: '<form js_class="crm_form"><field name="name"/></form>',
        config: { cache: false },
    });
    const {
        model,
        env: { config },
    } = findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    const root = model.root;
    const title = ".o_last_breadcrumb_item";
    const name = '.o_field_widget[name="name"] input';
    const helper = ".o_crm_offline_helper [role=status]";
    expect(title).toHaveText("Harbor");
    const publishedNames = [];
    patchWithCleanup(config, {
        setDisplayName(value) {
            publishedNames.push(value);
            super.setDisplayName(value);
        },
    });
    const firstRead = Promise.withResolvers();
    const staleReply = Promise.withResolvers();
    const freshReply = Promise.withResolvers();
    after(() => {
        staleReply.resolve();
        freshReply.resolve();
    });
    let reads = 0;
    onRpc(LEAD, "web_read", async ({ parent }) => {
        const read = ++reads;
        const result = await parent();
        if (read === 1) {
            firstRead.resolve();
            await staleReply.promise;
        } else if (read === 2) {
            await freshReply.promise;
        }
        return result;
    });
    server.env[LEAD].write([lead], { name: "Harbor interim" });
    const loading = root.load();
    await firstRead.promise;
    server.env[LEAD].write([lead], { name: "Harbor West" });
    const entry = save("during-record-load", lead, { name: "Harbor West" }, { epoch: scope.epoch });
    entry.value.request.params.kwargs.context = user.context;
    crm.onWriteSettlement(
        entry,
        crmOfflineOperations.classify({ entry, result: saveReceipt(entry, lead) })
    );
    expect(reads).toBe(1);
    staleReply.resolve();
    await loading;
    await waitUntil(() => reads === 2);
    await animationFrame();
    expect(title).toHaveText("Lead");
    expect(helper).toHaveText("This needs the connection.");
    expect(name).toHaveCount(0);
    expect(root.data.name).toBe(undefined);
    freshReply.resolve();
    await model.mutex.getUnlockedDef();
    await animationFrame();
    expect(reads).toBe(2);
    expect(model.root).toBe(root);
    expect(name).toHaveValue("Harbor West");
    expect(title).toHaveText("Harbor West");
    expect(publishedNames).toInclude("Harbor West");
    expect(publishedNames).not.toInclude("Harbor interim");
});

test.tags("desktop");
test("A form read started during scope check cannot restore the form", async () => {
    const { crm, server } = await startStatus();
    const [lead] = server.env[LEAD].create([{ name: "Harbor" }]);
    const view = await mountView({
        type: "form",
        resModel: LEAD,
        resId: lead,
        config: { cache: false },
        arch: `<form js_class="crm_form"><field name="name"/></form>`,
    });
    const controller = findComponent(
        view,
        (component) => typeof component.getOfflineLeadHelper === "function"
    );
    const field = ".o_field_widget[name='name'] input";
    await waitFor(field);
    const duringScope = Promise.withResolvers();
    const afterScope = Promise.withResolvers();
    const firstRead = Promise.withResolvers();
    const secondRead = Promise.withResolvers();
    after(() => {
        duringScope.resolve();
        afterScope.resolve();
    });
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
    await waitUntil(() => reads === 1, {
        message: "The Form read did not start during the scope check",
    });
    await firstRead.promise;
    duringScope.resolve();
    await pending;
    crm.finishRevalidation();
    await waitUntil(() => reads === 2, {
        message: "The Form did not reload after the scope check",
    });
    await secondRead.promise;
    await animationFrame();
    expect(field).toHaveCount(0);
    expect(".o_crm_offline_helper [role=status]").toHaveText("This needs the connection.");
    afterScope.resolve();
    await waitFor(field);
    expect(field).toHaveValue("Harbor");
});

function firstCrmReadReply(method, lead) {
    const reply = Promise.withResolvers();
    let requestId;
    const onRequest = ({ detail: { data } }) => {
        const { model, method: rpcMethod, args } = data.params;
        if (model === LEAD && rpcMethod === method && (lead === undefined || args[0][0] === lead)) {
            requestId = data.id;
            rpcBus.removeEventListener("RPC:REQUEST", onRequest);
        }
    };
    const onResponse = ({ detail }) => {
        if (detail.data.id === requestId) {
            reply.resolve(detail);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", onRequest);
    rpcBus.addEventListener("RPC:RESPONSE", onResponse);
    after(() => {
        rpcBus.removeEventListener("RPC:REQUEST", onRequest);
        rpcBus.removeEventListener("RPC:RESPONSE", onResponse);
    });
    return reply.promise;
}

for (const retired of [false, true]) {
    test(`Form held read: ${
        retired ? "ignore an older RPC loss" : "handle an unexpected RPC failure"
    }`, async () => {
        const { crm, server } = await startStatus();
        const [lead, replacement] = server.env[LEAD].create([
            { name: "Harbor" },
            { name: "Harbor West" },
        ]);
        const started = Promise.withResolvers();
        const reply = Promise.withResolvers();
        after(reply.resolve);
        let requests = 0;
        const firstReply = firstCrmReadReply("web_read", lead);
        onRpc(LEAD, "web_read", async ({ parent }) => {
            if (++requests === 1) {
                started.resolve();
                await reply.promise;
                if (retired) {
                    return new Response("", { status: 502 });
                }
                throw new Error("Private RPC diagnostics");
            }
            return parent();
        });
        const opening = mountView({
            type: "form",
            resModel: LEAD,
            resId: lead,
            config: { cache: false },
            arch: '<form js_class="crm_form"><field name="name"/></form>',
        });
        await started.promise;
        crm.state.crmLost = true;
        const view = await opening;
        const helper = ".o_crm_offline_helper";
        const field = ".o_field_widget[name='name'] input";
        await waitFor(`${helper} [role=status]:text('This needs the connection.')`);
        if (retired) {
            const { model } = findComponent(
                view,
                (component) => typeof component.getOfflineLeadHelper === "function"
            );
            crm.state.crmLost = false;
            await model.load({ resId: replacement });
            await waitFor(field);
            expect(field).toHaveValue("Harbor West");
        }
        const { transportLoss } = crm.state;
        reply.resolve();
        const failure = await firstReply;
        expect(failure.error).toBeInstanceOf(retired ? ConnectionLostError : Error);
        expect(isRetiredRPCRead(failure)).toBe(retired);
        await animationFrame();
        expect(crm.offline.isOffline()).toBe(false);
        expect(crm.isDegraded()).toBe(!retired);
        expect(crm.state.transportLoss).toBe(transportLoss);
        expect(helper).toHaveCount(retired ? 0 : 1);
        expect(".o_error_dialog").toHaveCount(0);
    });
}

for (const state of ["saved", "blank", "saved without display name"]) {
    const saved = state !== "blank";
    const nameOnly = state === "saved without display name";
    test.tags(nameOnly ? "mobile" : "desktop");
    test(`Revalidation refreshes a still-current ${state} form opened offline`, async () => {
        const { crm, server } = await startStatus();
        const [lead] = server.env[LEAD].create([{ name: "Harbor West" }]);
        const store = await crm.getStore();
        let initialCapture;
        let keepLeadUnsaved = !saved;
        if (saved) {
            patchWithCleanup(crm, {
                async readSaved(method, args, token) {
                    if (
                        method === "getLead" &&
                        args[0] === lead &&
                        this.canUseSavedData() &&
                        this.isLoadCurrent(token)
                    ) {
                        return {
                            data: {
                                specification: { name: {}, ...(!nameOnly && { display_name: {} }) },
                                records: [
                                    {
                                        id: lead,
                                        name: "Saved Harbor",
                                        ...(!nameOnly && { display_name: "Saved Harbor" }),
                                    },
                                ],
                            },
                            savedAt: Date.now(),
                        };
                    }
                    return super.readSaved(...arguments);
                },
            });
        } else {
            patchWithCleanup(browser, {
                requestIdleCallback: (callback) => queueMicrotask(callback),
            });
            patchWithCleanup(store, {
                async saveLead(id) {
                    if (keepLeadUnsaved && id === lead) {
                        return false;
                    }
                    return super.saveLead(...arguments);
                },
            });
            patchWithCleanup(crm, {
                capture(method, args) {
                    const capture = super.capture(...arguments);
                    if (method === "saveLead" && args[0] === lead) {
                        initialCapture ??= capture;
                    }
                    return capture;
                },
            });
        }
        let displayName;
        const view = await mountView({
            type: "form",
            resModel: LEAD,
            resId: lead,
            arch: '<form js_class="crm_form"><field name="name"/></form>',
            config: {
                cache: false,
                setDisplayName: (name) => {
                    displayName = name;
                },
            },
        });
        if (!saved) {
            expect(
                await waitUntil(() => Boolean(initialCapture), {
                    message: "The online form did not start snapshot capture",
                })
            ).toBe(true);
            expect(await initialCapture).toBe(false);
            expect(await store.getLead(lead)).toBe(undefined);
        }
        const controller = findComponent(
            view,
            (component) => typeof component.getOfflineLeadHelper === "function"
        );
        const { model } = controller;
        const offlineStarted = Promise.withResolvers();
        const revalidationStarted = Promise.withResolvers();
        const offlineRead = Promise.withResolvers();
        const freshRead = Promise.withResolvers();
        const lateResponse = Promise.withResolvers();
        const staleName = "Old reply";
        const onResponse = ({
            detail: {
                data: { params },
                result,
            },
        }) => {
            if (
                params.model === LEAD &&
                params.method === "web_read" &&
                result?.[0]?.id === lead &&
                result[0].name === staleName
            ) {
                lateResponse.resolve();
            }
        };
        rpcBus.addEventListener("RPC:RESPONSE", onResponse);
        after(() => {
            rpcBus.removeEventListener("RPC:RESPONSE", onResponse);
            offlineRead.resolve();
            freshRead.resolve();
        });
        let reads = 0;
        onRpc(LEAD, "*", async ({ method, args, kwargs, parent }) => {
            if (saved) {
                expect.step(method);
            }
            if (method !== "web_read" || args[0][0] !== lead) {
                return parent();
            }
            expect(kwargs.context.allowed_company_ids).toEqual(user.context.allowed_company_ids);
            reads++;
            if (!saved && reads === 1) {
                offlineStarted.resolve();
                await offlineRead.promise;
                return [{ id: lead, name: staleName, display_name: staleName }];
            }
            if (saved && (crm.isDegraded() || crm.isFormReadWithheld())) {
                return parent();
            }
            expect(args[0]).toEqual([lead]);
            revalidationStarted.resolve();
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
            expect(displayName).toBe("Saved Harbor");
            expect(liveMessages()).toInclude("Saved at 10:42");
            if (nameOnly) {
                crm.state.keyAvailable = true;
                patchWithCleanup(crm.offline, {
                    getKeyedIntakeReadiness: () => ({
                        ready: true,
                        v: 1,
                        registry_hash: session.registry_hash,
                        unsafe_paths: [],
                        onchange_fields: [],
                    }),
                });
                await initialRoot.update({ name: "Draft Harbor" });
                expect(initialRoot.data.name).toBe("Draft Harbor");
                expect(controller.displayName()).toBe("Saved Harbor");
                await initialRoot.discard();
            }
        } else {
            expect(helper).toHaveText("This needs the connection.");
        }
        expect(model.isCrmFormLoadCurrent(model.crmFormLoad)).toBe(true);
        if (saved) {
            expect.verifySteps([]);
            crm.beginRevalidation();
        } else {
            await offlineStarted.promise;
        }

        keepLeadUnsaved = false;
        crm.state.crmLost = false;
        if (saved) {
            await waitFor(helper);
            expect(nameWidget).toHaveCount(0);
            expect(displayName).toBe("");
            expect.verifySteps([]);
        }
        crm.finishRevalidation();
        await revalidationStarted.promise;
        await waitFor(helper);
        expect(nameWidget).toHaveCount(0);
        expect(displayName).toBe("");
        freshRead.resolve();
        await waitFor(field);
        expect(model.root).toBe(initialRoot);
        expect(field).toHaveValue("Harbor West");
        expect(displayName).toBe("Harbor West");

        if (saved) {
            expect(liveMessages()).not.toInclude("Saved at 10:42");
            expect.verifySteps(["web_read"]);
        } else {
            offlineRead.resolve();
            await lateResponse.promise;
            await animationFrame();
            expect(field).toHaveValue("Harbor West");
            expect(displayName).toBe("Harbor West");
            expect(reads).toBe(2);
        }
    });
}

for (const invalidated of [false, true]) {
    test.tags("desktop");
    test(`A saved lead read ${
        invalidated ? "discards the snapshot after invalidation" : "returns the current snapshot"
    }`, async () => {
        const { crm, server } = await startStatus();
        const [id] = server.env[LEAD].create([{ name: "Harbor" }]);
        const store = await crm.getStore();
        const data = { specification: { name: {} }, records: [{ id, name: "Harbor" }] };
        expect(await store.saveLead(id, data)).toBe(true);
        crm.state.crmLost = true;
        expect(crm.canUseSavedData()).toBe(true);

        const read = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(release.resolve);
        patchWithCleanup(store, {
            async getLead() {
                const snapshot = await super.getLead(...arguments);
                read.resolve(snapshot);
                await release.promise;
                return snapshot;
            },
        });
        const snapshot = crm.readSaved("getLead", [id]);
        expect((await read.promise)?.data).toEqual(data);
        if (invalidated) {
            crm.state.readRevision++;
        }
        release.resolve();
        expect((await snapshot)?.data).toEqual(invalidated ? undefined : data);
    });
}

for (const replay of [false, true]) {
    test.tags("desktop");
    test(`An open form withholds an unavailable lead after ${
        replay ? "replay" : "revalidation"
    }`, async () => {
        const { crm, server, scope } = await startStatus();
        const [lead] = server.env[LEAD].create([{ name: "Harbor", phone: "5550100" }]);
        const view = await mountView({
            type: "form",
            resModel: LEAD,
            resId: lead,
            arch: '<form js_class="crm_form"><field name="name"/><field name="phone"/></form>',
            config: { cache: false, historyBack: () => expect.step("Back") },
        });
        const {
            env: { config },
        } = findComponent(
            view,
            (component) => typeof component.getOfflineLeadHelper === "function"
        );
        const title = ".o_last_breadcrumb_item";
        const phone = '.o_field_widget[name="phone"] input';
        const helper = ".o_crm_offline_helper";
        expect(phone).toHaveValue("5550100");
        expect(title).toHaveText("Harbor");
        const withheld = crm.beginRevalidation();
        expect(config.getDisplayName()).toBe("");
        expect(withheld).toBeInstanceOf(Function);
        await animationFrame();
        expect(title).toHaveText("Lead");
        expect(phone).toHaveCount(0);
        expect(`${helper} [role=status]`).toHaveText("This needs the connection.");
        crm.state.awaitingScope = false;
        if (replay) {
            const entry = save("deleted", lead, { name: "Harbor" }, { epoch: scope.epoch });
            entry.value.request.params.kwargs.context = user.context;
            const error = {
                code: 0,
                exceptionName: "odoo.exceptions.MissingError",
                data: {
                    arguments: [],
                    context: {
                        crm_offline_rejection: "target",
                        offline_refusal: { key: entry.key, code: "MissingError", replay: false },
                    },
                },
            };
            crm.onWriteSettlement(
                entry,
                crmOfflineOperations.classify({ entry, error, resend: true })
            );
        } else {
            crm.invalidateReads([lead]);
        }
        crm.finishRevalidation();
        for (const degraded of [false, true]) {
            crm.state.crmLost = degraded;
            await animationFrame();
            expect(config.getDisplayName()).toBe("");
            expect(title).toHaveText("Lead");
            expect(phone).toHaveCount(0);
            expect(`${helper} [role=status]`).toHaveText(
                "This lead is no longer available to you."
            );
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
        type: "form",
        resModel: LEAD,
        resId: lead,
        config: { cache: false },
        arch: `<form js_class="crm_form"><field name="name"/></form>`,
    });
    const controller = findComponent(
        view,
        (component) => typeof component.getOfflineLeadHelper === "function"
    );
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

for (const changed of [false, true]) {
    test.tags("desktop");
    test(`A desktop CRM form ${
        changed ? "replaces a changed preview" : "does not reparse an equal preview"
    }`, async () => {
        const { crm, server } = await startStatus();
        const [lead, other] = server.env[LEAD].create([{ name: "Harbor" }, { name: "Pier" }]);
        const { cache } = makeCache();
        setRPCCache(cache);
        after(() => setRPCCache(null));
        const reply = Promise.withResolvers();
        after(reply.resolve);
        let hold = false;
        onRpc(LEAD, "web_read", async ({ args, parent }) => {
            if (hold && args[0][0] === lead) {
                await reply.promise;
            }
            return parent();
        });
        const view = await mountView({
            type: "form",
            resModel: LEAD,
            resId: lead,
            config: { cache: true },
            arch: '<form js_class="crm_form"><field name="name"/></form>',
        });
        const { model } = findComponent(
            view,
            (component) => typeof component.getOfflineLeadHelper === "function"
        );
        await waitUntil(() => model.crmFormLoad.token.network);
        await model.load({ resId: other });
        await waitUntil(() => model.crmFormLoad.token.network);
        hold = true;
        await model.load({ resId: lead });
        expect(model.crmFormLoad.saved).toBe("rpc");
        const parsed = [];
        const published = [];
        let notifications = 0;
        patchWithCleanup(model.root, {
            _setData(data) {
                parsed.push(data.name);
                return super._setData(...arguments);
            },
        });
        patchWithCleanup(model.hooks, {
            onRootUpdated() {
                published.push(model.root.data.name);
                return super.onRootUpdated(...arguments);
            },
        });
        patchWithCleanup(model, {
            notify() {
                notifications++;
                return super.notify(...arguments);
            },
        });
        const capture = Promise.withResolvers();
        patchWithCleanup(crm, {
            capture(method, args) {
                if (method === "saveLead" && args[0] === lead) {
                    capture.resolve(args[1]);
                }
                return super.capture(...arguments);
            },
        });
        if (changed) {
            server.env[LEAD].write([lead], { name: "Harbor West" });
        }
        reply.resolve();
        await waitUntil(() => model.crmFormLoad.token.network);
        const name = changed ? "Harbor West" : "Harbor";
        expect(model.root.data.name).toBe(name);
        expect(parsed).toEqual(changed ? [name] : []);
        expect(published).toEqual(changed ? [name] : []);
        expect(notifications).toBe(0);
        expect((await capture.promise).records[0].name).toBe(name);
    });
}

test.tags("desktop");
test("A saved form does not publish prepared history after the details read retires", async () => {
    const { crm, server } = await startStatus();
    const [id] = server.env[LEAD].create([{ name: "Harbor" }]);
    const store = await crm.getStore();
    const data = { specification: { name: {} }, records: [{ id, name: "Saved Harbor" }] };
    expect(await store.saveLead(id, data)).toBe(true);
    crm.state.crmLost = true;
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    patchWithCleanup(store, {
        async getLead() {
            const snapshot = await super.getLead(...arguments);
            started.resolve();
            await release.promise;
            return snapshot;
        },
    });
    const history = [];
    patchWithCleanup(crm, {
        readSaved(method, [lead], token) {
            if (method === "getHistoryPage" || method === "getHistoryMetadata") {
                history.push([method, lead, token]);
            }
            return super.readSaved(...arguments);
        },
    });
    const opening = mountView({
        type: "form",
        resModel: LEAD,
        resId: id,
        config: { cache: false },
        arch: '<form js_class="crm_form"><field name="name"/><chatter/></form>',
    });
    await started.promise;
    expect(history.map(([method, lead]) => [method, lead])).toEqual([
        ["getHistoryPage", id],
        ["getHistoryMetadata", id],
    ]);
    expect(history[0][2]).toBe(history[1][2]);
    crm.beginRevalidation();
    release.resolve();
    await opening;
    await waitFor(".o_crm_form_helper");
    expect('.o_field_widget[name="name"] input').toHaveCount(0);
    expect(".o-mail-Chatter").toHaveCount(0);
    expect(history).toHaveLength(2);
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
        type: "form",
        resModel: LEAD,
        resId: lead,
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
        ready: true,
        v: 1,
        registry_hash: "registry",
        unsafe_paths: [],
        onchange_fields: [],
    };
    crm.checkedCompanies = true;
    crm.verifiedHash = readiness.registry_hash;
    Object.assign(crm.state, {
        awaitingScope: false,
        checking: false,
        availability: true,
        keyAvailable: true,
    });
    patchWithCleanup(crm, { secureContext: true, strictDurability: true });
    patchWithCleanup(crm.offline, {
        getKeyedReadiness: () => readiness,
        async submit(handler, operation) {
            expect(handler).toBe("crm");
            expect(operation.intake).toBe(undefined);
            expect(operation).toMatchObject({
                kind: "call_kw",
                params: { model: LEAD, method: "web_save", args: [[lead], { phone: "555 0142" }] },
            });
            expect.step("submit protected save");
            return { applied: true, result: [{ id: lead, name: "Harbor", phone: "+1 555 0142" }] };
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
        type: "form",
        resModel: LEAD,
        resId: lead,
        arch: `<form js_class="crm_form"><field name="name"/><field name="phone"/></form>`,
    });
    const controller = findComponent(
        view,
        (component) => typeof component.getOfflineLeadHelper === "function"
    );
    await initialCapture.promise;
    expect(snapshot.data.records[0].phone).toBe("0124");
    const routes = watchProtectedRequests();
    await contains(".o_field_widget[name='phone'] input").edit("555 0142");
    expect(await controller.model.root.save()).toBe(true);
    expect(snapshot.data.records[0].phone).toBe("+1 555 0142");
    await setOffline(true);
    await controller.model.root.load();
    expect(controller.model.root.data.phone).toBe("+1 555 0142");
    expect.verifySteps(["submit protected save"]);
    expect(routes).toEqual([]);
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

for (const cleared of [true, false]) {
    test.tags("desktop");
    test(`A desktop scope recheck waits for a ${
        cleared ? "successful" : "failed"
    } cache clear`, async () => {
        const { crm } = await startStatus();
        const result = Promise.withResolvers();
        after(() => result.resolve(cleared));
        patchWithCleanup(crm, { getStore: () => ({ clearReadData: () => result.promise }) });
        patchWithCleanup(crm.offline, {
            async revalidateKeyed() {
                expect.step("revalidate");
            },
        });

        expect(crm.isDegraded()).toBe(false);
        rpcBus.trigger("CLEAR-CACHES");
        const pendingClear = crm.historyClear;
        const recheck = crm.recheckScope();
        expect(crm.requiresNetworkRead()).toBe(true);
        expect.verifySteps([]);

        result.resolve(cleared);
        await pendingClear;
        await recheck;
        expect(crm.requiresNetworkRead()).toBe(!cleared);
        expect.verifySteps(cleared ? [] : ["revalidate"]);
    });
}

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

test.tags("desktop");
test("Refresh open reasons only for changes on the CRM surfaces", async () => {
    const { crm } = await startStatus();
    crm.state.crmLost = true;
    let scans = 0;
    patchWithCleanup(crm, {
        isCrmLeadAction: () => true,
        getUnavailableReasons() {
            scans++;
            return super.getUnavailableReasons();
        },
    });
    await mountWithCleanup(
        class extends Component {
            static components = { CrmOfflineStatus };
            static template = xml`
            <div>
                <div class="o_action reasons_test_view"><CrmOfflineStatus/></div>
                <header class="o_navbar reasons_test_navbar"/>
                <div class="o-overlay-container reasons_test_overlay"/>
                <div class="reasons_test_unrelated"/>
            </div>`;
        }
    );
    const addBlocked = (parent, kind) => {
        const control = document.createElement("button");
        control.dataset.crmOfflineAction = kind;
        control.textContent = "Example control";
        queryOne(parent).append(control);
        return control;
    };
    const row = (label) => `${STATUS} .o_crm_offline_status_reasons strong:text('${label}')`;
    expect(scans).toBe(0);
    await contains(WHY).click();
    await animationFrame();
    const initialScans = scans;
    addBlocked(".reasons_test_unrelated", "search");
    await animationFrame();
    await advanceFrame(2);
    expect(scans).toBe(initialScans);
    expect(row("Search:")).toHaveCount(0);

    const inView = addBlocked(".reasons_test_view", "search");
    addBlocked(".reasons_test_navbar", "connection_action");
    const inOverlay = addBlocked(".reasons_test_overlay", "unavailable_view");
    await animationFrame();
    await advanceFrame(2);
    expect(row("Search:")).toHaveCount(1);
    expect(row("Other actions:")).toHaveCount(1);
    expect(row("Switch view:")).toHaveCount(1);
    expect(scans).toBe(initialScans + 1);

    inView.hidden = true;
    inOverlay.remove();
    await animationFrame();
    await advanceFrame(2);
    expect(row("Search:")).toHaveCount(0);
    expect(row("Switch view:")).toHaveCount(0);
    await contains(WHY).click();
    const closedScans = scans;
    inView.hidden = false;
    await animationFrame();
    await advanceFrame(2);
    expect(scans).toBe(closedScans);
    await contains(WHY).click();
    expect(row("Search:")).toHaveCount(1);
});

for (const portalClass of ["o_app_menu_sidebar", "o_burger_menu"]) {
    test(`Refresh open reasons for the ${portalClass} body portal`, async () => {
        const { crm } = await startStatus();
        crm.state.crmLost = true;
        let scans = 0;
        patchWithCleanup(crm, {
            isCrmLeadAction: () => true,
            getUnavailableReasons() {
                scans++;
                return super.getUnavailableReasons();
            },
        });
        const portal = document.createElement("div");
        portal.className = portalClass;
        const control = document.createElement("button");
        control.dataset.crmOfflineAction = "search";
        control.textContent = "Example control";
        portal.append(control);
        document.body.append(portal);
        after(() => portal.remove());
        await mountWithCleanup(CrmOfflineStatus);
        const row = `${STATUS} .o_crm_offline_status_reasons strong:text('Search:')`;
        const flushReasons = async () => {
            await animationFrame();
            await advanceFrame(2);
        };

        expect(scans).toBe(0);
        await contains(WHY).click();
        await flushReasons();
        expect(row).toHaveCount(1);
        const initialScans = scans;

        const unrelated = document.createElement("div");
        document.body.append(unrelated);
        unrelated.append(document.createElement("button"));
        unrelated.remove();
        await flushReasons();
        expect(scans).toBe(initialScans);

        control.hidden = true;
        await flushReasons();
        expect(row).toHaveCount(0);
        expect(scans).toBe(initialScans + 1);
        control.hidden = false;
        await flushReasons();
        expect(row).toHaveCount(1);

        portal.remove();
        await flushReasons();
        expect(row).toHaveCount(0);
        const detachedScans = scans;
        control.hidden = true;
        await flushReasons();
        expect(scans).toBe(detachedScans);

        control.hidden = false;
        document.body.append(portal);
        await flushReasons();
        expect(row).toHaveCount(1);
        expect(scans).toBe(detachedScans + 1);
        control.remove();
        await flushReasons();
        expect(row).toHaveCount(0);

        await contains(WHY).click();
        const closedScans = scans;
        portal.append(control);
        portal.remove();
        await flushReasons();
        expect(scans).toBe(closedScans);
    });
}

for (const width of [768, 1280, 1920]) {
    test.tags("desktop");
    test(`Give expanded form reasons their own row at ${width}px`, async () => {
        await resize({ width, height: 900 });
        const { crm, server } = await startStatus();
        const resIds = server.env[LEAD].create([{ name: "Orchard West" }, { name: "Harbor" }]);
        patchWithCleanup(crm, {
            isCrmLeadAction: () => true,
            getUnavailableReasons: () =>
                [
                    "search",
                    "team",
                    "load_more",
                    "form_new",
                    "form_field",
                    "related_create",
                    "unavailable_view",
                    "archive",
                    "delete",
                    "connection_action",
                ].map((kind) => ({ kind, reasons: ["needs_connection"] })),
        });
        await mountView({
            type: "form",
            resModel: LEAD,
            resId: resIds[0],
            resIds,
            arch: `<form js_class="crm_form"><sheet><field name="name"/></sheet></form>`,
            config: {
                breadcrumbs: [
                    { jsId: "pipeline", name: "Pipeline" },
                    { jsId: "lead", name: "Orchard West" },
                ],
            },
        });
        const panel = ".o_form_view_container > .o_control_panel";
        const breadcrumb = `${panel} .o_breadcrumb`;
        expect(STATUS).toHaveCount(0);
        crm.state.crmLost = true;
        await waitFor(WHY);
        const collapsedHeader = queryRect(panel);
        const collapsedBreadcrumb = queryRect(breadcrumb);
        queryOne(WHY).focus();
        await press("Enter");
        const region = `${panel} .o_crm_offline_status_reasons_container`;
        await waitFor(region);
        const reasons = queryRect(region);
        expect(`${region} li`).toHaveCount(10);
        expect(reasons.width).toBeGreaterThan(
            queryRect(`${panel} .o_control_panel_main`).width * 0.9
        );
        expect(reasons.top > queryRect(breadcrumb).bottom).toBe(true);
        expect(queryRect(breadcrumb).width >= collapsedBreadcrumb.width - 1).toBe(true);
        expect(queryRect(panel).height - collapsedHeader.height).toBeLessThan(250);
    });
}

test.tags("mobile");
test("Scroll the expanded reasons on a phone", async () => {
    const { crm } = await startStatus();
    crm.state.crmLost = true;
    const kinds = [
        "saved_state",
        "team",
        "lead",
        "form_field",
        "form_save",
        "statusbar_stage",
        "kanban_priority",
        "kanban_salesperson",
        "search",
        "load_more",
        "progress_filter",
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
    expect(region.clientHeight).toBeLessThan(window.innerHeight / 2);
    expect(region.scrollHeight).toBeGreaterThan(region.clientHeight);
    queryOne(WHY).focus();
    await press("Tab");
    expect(region).toBeFocused();
    region.scrollTop = region.scrollHeight;
    expect(region.scrollTop).toBeGreaterThan(0);
    const reasons = `${STATUS} .o_crm_offline_status_reasons > li`;
    for (const label of ["Move to another stage:", "Quick Create:"]) {
        expect(`${reasons}:has(strong:text('${label}')) bdi`).toHaveText(
            "This change has to be made while connected."
        );
    }
});

test.tags("mobile");
test("Keep a saved planned activity visible when the offline form panel would stick", async () => {
    const { crm, server } = await startStatus();
    const degraded = signal(false);
    const [lead] = server.env[LEAD].create([{ name: "Orchard West" }]);
    const activity = {
        id: 11,
        res_model: LEAD,
        res_id: lead,
        summary: "Call Orchard",
        can_write: true,
        state: "planned",
        date_deadline: "2026-02-06",
    };
    onRpc(LEAD, "get_views", async ({ parent }) => {
        const views = await parent();
        views.models[LEAD].has_activities = true;
        return views;
    });
    onRpc("/mail/store", async (request) => {
        const { params } = await request.json();
        const reads = params.fetch_params.filter(Array.isArray);
        if (reads.some(([kind, data]) => kind === "mail.thread" && data.thread_id === lead)) {
            return {
                "mail.thread": [
                    {
                        id: lead,
                        model: LEAD,
                        hasReadAccess: true,
                        hasWriteAccess: true,
                        activities: [activity.id],
                    },
                ],
                "mail.activity": [activity],
                DataResponse: reads
                    .filter(([kind]) => kind === "/mail/thread/messages")
                    .map(([, , id]) => ({ id, _resolve: true, messages: [] })),
            };
        }
    });
    const savedAt = Date.now();
    patchWithCleanup(crm, {
        isCrmLeadAction: () => true,
        isDegraded: degraded,
        readSaved(method, args = [], token) {
            if (args[0] === lead && method === "getHistoryMetadata") {
                return Promise.resolve({
                    fields: {},
                    activities: { value: [activity], savedAt },
                });
            }
            if (args[0] === lead && method === "getHistoryPage") {
                return Promise.resolve({
                    savedAt,
                    missing: false,
                    messages: [
                        {
                            id: 51,
                            model: LEAD,
                            res_id: lead,
                            message_type: "comment",
                            body: ["markup", `<p>${"Saved note<br/>".repeat(30)}</p>`],
                        },
                    ],
                });
            }
            return super.readSaved(method, args, token);
        },
    });
    await mountView({
        type: "form",
        resModel: LEAD,
        resId: lead,
        noBreadcrumbs: true,
        arch: `<form js_class="crm_form"><sheet><field name="name"/></sheet><chatter/></form>`,
    });
    const activityInfo = ".o-mail-Activity-info";
    await advanceFrame(2);
    await waitFor(activityInfo);
    const container = ".o_form_view_container";
    const panel = `${container} > .o_control_panel`;
    expect(STATUS).toHaveCount(0);

    Object.assign(crm.state, { savedScopeBlocked: false, savedCompanyScopeChecked: true });
    degraded.set(true);
    await waitFor(`${STATUS} [role="status"]`);
    await waitFor(".o-mail-Message-body:contains('Saved note')");
    await waitFor(".o_crm_offline_history_age");
    expect(".o_crm_offline_history_age").toHaveText("History: Saved at 10:42");
    expect(".o_crm_offline_activity_age").toHaveText("Activities: Saved at 10:42");
    expect(activityInfo).toHaveText(/Call Orchard/);
    const activityCard = ".o-mail-Activity";
    const scroller = queryOne(container);
    const { top, bottom } = queryRect(scroller);
    const { offsetTop, height } = window.visualViewport;
    const visibleTop = Math.max(top, offsetTop);
    const visibleBottom = Math.min(bottom, offsetTop + height);
    const viewportCenter = (visibleTop + visibleBottom) / 2;
    const card = queryRect(activityCard);
    const scrollToActivity = scroller.scrollTop + card.top + card.height / 2 - viewportCenter;
    await contains(scroller).scroll(scrollToActivity + queryRect(panel).height);
    await advanceFrame(2);
    await contains(scroller).scroll(scrollToActivity);
    expect(panel).toHaveClass("o_mobile_sticky");
    expect(panel).toHaveStyle({ position: "static" });
    const activityRect = queryRect(activityCard);
    expect(activityRect.top >= visibleTop && activityRect.bottom <= visibleBottom).toBe(true);
    expect(queryRect(panel).bottom <= activityRect.top).toBe(true);
    expect(queryOne(activityCard).contains(centerHit(activityCard))).toBe(true);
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
    priority = fields.Selection({
        selection: [
            ["0", "Normal"],
            ["1", "High"],
        ],
    });
    is_rotting = fields.Boolean();
}

test.tags("desktop");
test("A saved form keeps its pending stage and avatar salesperson through reload and reopen", async () => {
    defineModels([StatusStage, StatusLead]);
    const { crm, server } = await startStatus();
    const [previous, target] = server.env["crm.stage"].create([
        { name: "New" },
        { name: "Qualified" },
    ]);
    const [oldUser, newUser] = server.env["res.users"].create([{ name: "Lee" }, { name: "Pat" }]);
    const [lead] = server.env[LEAD].create([
        { name: "Harbor", stage_id: previous, user_id: oldUser },
    ]);
    const { cache } = makeCache();
    rpc.setCache(cache);
    after(() => rpc.setCache(null));
    const savedReads = new Map(
        ["get_views", "search_read"].map((method) => [method, Promise.withResolvers()])
    );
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
            return model === "res.users" && ids.includes(newUser)
                ? [{ id: newUser, display_name: "Pat" }]
                : [];
        },
    });
    const props = {
        type: "form",
        resModel: LEAD,
        resId: lead,
        noBreadcrumbs: true,
        arch: `<form js_class="crm_form">
            <header><field name="stage_id" widget="statusbar" options="{'clickable': true}"/></header>
            <field name="name"/><field name="user_id" widget="many2one_avatar_user"/>
        </form>`,
    };
    const findForm = (view) =>
        findComponent(view, (component) => typeof component.getOfflineLeadHelper === "function");
    const online = findForm(await mountView(props));
    await Promise.all([
        snapshotReady.promise,
        ...[...savedReads.values()].map(({ promise }) => promise),
    ]);
    expect(snapshot.data.records[0].stage_id.id).toBe(previous);
    cache.ramCache.invalidate();
    const held = Promise.withResolvers();
    after(() => held.resolve());
    for (const [model, method] of [
        [LEAD, "get_views"],
        [LEAD, "web_read"],
        ["crm.stage", "search_read"],
    ]) {
        onRpc(model, method, async ({ parent }) => {
            await held.promise;
            return parent();
        });
    }
    crm.state.crmLost = true;
    crm.state.entries = [
        save("edit", lead, { stage_id: target, user_id: newUser }),
        {
            ...refusedNote("note", "Visited"),
            state: "pending",
            value: {
                kind: "message_post",
                request: {
                    params: { thread_id: lead, thread_model: LEAD, post_data: { body: "Visited" } },
                },
            },
        },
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
    patchWithCleanup(crm.action, {
        get currentController() {
            return currentController;
        },
    });
    const [stage] = server.env["crm.stage"].create([{ name: "New" }]);
    const [lead] = server.env[LEAD].create([
        { name: "Harbor", stage_id: stage, priority: "1", is_rotting: rotting },
        { name: "Orchard", stage_id: stage, priority: "0" },
    ]);
    const { cache } = makeCache();
    setRPCCache(cache);
    after(() => setRPCCache(null));
    const capturedPipeline = Promise.withResolvers();
    let pipeline;
    const store = {
        getAccessVersion: async () => ({ version: 1 }),
        getSnapshotMembership: async () => [],
        getPipeline: async () => pipeline,
        listPipelineChoices: async () => (pipeline ? [pipeline] : []),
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
    const controller = findComponent(
        view,
        (component) => component instanceof crmKanbanView.Controller
    );
    await waitFor(".o_column_progress .o_bar_has_records.bg-success");
    const { crmLoad } = controller.model;
    const disk = crmLoad.diskData.get("root");
    expect(disk?.table).toBe("web_read_group");
    const savedAt = await disk.committed();
    await capturedPipeline.promise;
    async function goOffline() {
        const { model } = controller;
        const liveRoot = model.root;
        expect(model.crmLoad.loadedSource.source).toBe("network");
        crm.state.entries = [save("edit", lead, { name: "Harbor West" })];
        await setOffline(true);
        expect(model.root).toBe(liveRoot);
        expect(crm.savedAge()).toBe("");

        cache.ramCache.invalidate();
        await model.load();
        await model.crmLoad.completion;
        await waitFor(".o_kanban_group .o_kanban_record", { count: 2 });
        expect(model.root).not.toBe(liveRoot);
        expect(crm.isLoadCurrent(model.crmLoad)).toBe(true);
        expect(model.crmLoad.loadedSource).toEqual({ source: "disk", savedAt });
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
    const { crm, lead, goOffline } = await mountStatusKanban({ rotting: true });
    patchWithCleanup(crm, { readReviewLeads: async () => new Map([[lead, "Harbor"]]) });
    await goOffline();

    const kanbanLive = `.o_kanban_view .o_control_panel ${LIVE}`;
    await waitFor(`${kanbanLive} > span:text('Saved at 10:42')`);
    expect(".o_kanban_header .badge[data-crm-offline-action='progress_filter']").toHaveText("1");
    expect(kanbanLive).toHaveCount(1);
    expect(kanbanLive).toHaveAttribute("aria-live", "polite");
    expect(liveMessages()).toEqual([
        "1 change waiting to send",
        "Waiting for the connection.",
        "Saved at 10:42",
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
    expect(`${reasons}:has(strong:text('Progress filter:')) bdi`).toHaveText(
        "Search needs a connection."
    );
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
    const title = hasCounts
        ? "Refuse the offline progress filter with segment counts"
        : "A populated offline column without segment counts has no progress filter tab stop";
    test(title, async () => {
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
        const before = queryAllTexts(cards);
        expect(before).toHaveLength(2);
        const progress = ".o_kanban_group:has(.o_kanban_record) .o_column_progress";
        if (!hasCounts) {
            expect(progress).toHaveCount(1);
            expect(`${progress} .progress-bar.o_bar_has_records`).toHaveCount(0);
            expect(`${progress} :is(button, [role='button'], [tabindex])`).toHaveCount(0);
            expect(`${progress} :focusable`).toHaveCount(0);
            return;
        }
        const bar = `${progress} .progress-bar.o_bar_has_records.bg-success`;
        const target = queryOne(bar);
        expect(target.contains(centerHit(bar))).toBe(true);
        expect(bar).toHaveAttribute("role", "button");
        expect(bar).not.toHaveAttribute("aria-valuenow");
        expect(bar).toHaveAttribute(
            "aria-label",
            `Progress filter unavailable: ${target.dataset.tooltip}`
        );
        expect(target.dataset.tooltip).toMatch(/^1 \S/);
        expect(bar).toHaveAttribute("aria-disabled", "true");
        expect(document.getElementById(target.getAttribute("aria-describedby"))).toHaveText(
            "Search needs a connection."
        );
        const requests = watchKanbanRequests();
        await contains(bar).click();
        expect(liveMessages()).toEqual([
            "1 change waiting to send",
            "Search needs a connection.",
            "Saved at 10:42",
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
    for (const attribute of [
        "role",
        "tabindex",
        "data-crm-offline-action",
        "aria-disabled",
        "aria-describedby",
    ]) {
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
    expect(document.getElementById(target.getAttribute("aria-describedby"))?.textContent).toBe(
        reason
    );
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
    const refused = save(
        "create",
        null,
        { name: "Own opportunity" },
        { state: "rejected", reason: "state" }
    );
    const blocked = save(
        "move",
        null,
        { stage_id: 8 },
        {
            creates: false,
            state: "blocked",
            dependency: refused.key,
        }
    );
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
            crm.state.entries = crm.state.entries.filter(
                (entry) => entry.key !== key && entry.dependency !== key
            );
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
    expect(queryAllTexts(`${blockedRow} p`)).toEqual([
        "Waits for: Create an opportunity",
        "Your input",
    ]);
    expect(
        `${blockedRow} ${RETRY}, ${refusedRow} ${RETRY}, ${refusedRow} ${OPEN}, ${noteRow} ${OPEN}`
    ).toHaveCount(0);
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
    expect.verifySteps([
        [CRM_OFFLINE_HANDLER, note.key],
        [1, 2, 9],
    ]);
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
    [
        "Review authorized leads in the desktop menu and send a retry to the tail",
        {
            refusedBeforePending: true,
            retainRefusedNote: false,
        },
    ],
    [
        "Review authorized leads and route actions in the desktop menu",
        {
            refusedBeforePending: false,
            retainRefusedNote: true,
        },
    ],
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
    let controller = {
        action: { type: "ir.actions.act_window", res_model: LEAD, views: [[false, "form"]] },
    };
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

for (const { input, preset, destination } of [
    { input: "pointer", preset: "mobile", destination: "saved pipeline form" },
    { input: "keyboard", preset: "mobile", destination: "saved pipeline form" },
    { input: "pointer", preset: "desktop", destination: "already mounted form" },
    { input: "keyboard", preset: "desktop", destination: "uncached pipeline form" },
]) {
    const testName =
        destination === "saved pipeline form"
            ? `Open the saved pipeline form from Review by ${input}`
            : `Review Open on the ${destination} by ${input} does not request views offline`;
    test.tags(preset);
    test(testName, async () => {
        defineModels([StatusStage, StatusLead]);
        const actionId = 17;
        defineActions([
            {
                id: actionId,
                xml_id: "crm.crm_lead_action_pipeline",
                name: "Pipeline",
                path: "crm",
                res_model: LEAD,
                context: { default_type: "opportunity" },
                cache: true,
                views: [
                    [false, "kanban"],
                    [false, "form"],
                ],
            },
        ]);
        const setOffline = mockOffline();
        const { crm, server } = await startStatus();
        const [id] = server.env[LEAD].create([{ name: "Harbor" }]);
        const store = await crm.getStore();
        const snapshot = { records: [{ id, name: "Harbor" }], specification: { name: {} } };
        expect(await store.saveLead(id, snapshot)).toBe(true);
        Object.assign(server.env[LEAD]._views, {
            kanban: `<kanban js_class="crm_kanban">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            form: `<form js_class="crm_form"><field name="name"/></form>`,
        });
        const { cache } = makeCache();
        setRPCCache(cache);
        after(() => setRPCCache(null));
        const webClient = await mountWebClient();
        await crm.action.doAction(actionId);
        await contains(".o_kanban_record:text('Harbor')").click();
        const name = ".o_form_view .o_field_widget[name='name']";
        const title =
            preset === "mobile"
                ? ".o_navbar_breadcrumbs .o_last_breadcrumb_item"
                : ".o_control_panel_breadcrumbs .o_last_breadcrumb_item";
        await waitFor(`${name} input`);
        expect(`${name} input`).toHaveValue("Harbor");
        expect(title).toHaveText("Harbor");
        if (destination !== "already mounted form") {
            await crm.action.restore();
            const controller = findComponent(
                webClient,
                (c) => c instanceof crmKanbanView.Controller
            );
            const search = controller.env.searchModel;
            const { domain, groupBy } = controller.model.root;
            const pipeline = {
                actionId,
                path: "/odoo/crm",
                viewType: "kanban",
                teamId: false,
                search: search.getCurrentSearch(),
                searchState: search.exportState(),
                domain,
                groupBy,
                savedAt: Date.now(),
            };
            search.state.savedPipeline = { generation: crm.generation, pipeline };
        }
        if (destination !== "saved pipeline form") {
            setRPCCache(makeCache().cache);
        }
        const entry =
            destination === "already mounted form"
                ? { ...refusedNote("note", "Call next week"), state: "pending", reason: undefined }
                : save("edit", id);
        if (entry.value.kind === "message_post") {
            entry.value.request.params.thread_id = id;
        }
        crm.state.entries = [entry];
        await setOffline(true);
        if (destination !== "already mounted form") {
            await waitUntil(() => crm.isLeadSaved(id));
        }
        const mounted = crm.action.currentController;
        patchWithCleanup(crm.action, {
            switchView(...args) {
                expect.step("switch view");
                return super.switchView(...args);
            },
        });
        const onRequest = ({ detail }) => {
            if (detail.data.params.model === LEAD && detail.data.params.method === "get_views") {
                expect.step("get_views");
            }
        };
        rpcBus.addEventListener("RPC:REQUEST", onRequest);
        after(() => rpcBus.removeEventListener("RPC:REQUEST", onRequest));
        await contains(REVIEW).click();
        const panel = preset === "mobile" ? DIALOG : MENU;
        const open = `${panel} ${OPEN}`;
        await waitFor(open);
        expect(open).toBeEnabled();
        if (preset === "mobile") {
            expect(`${DIALOG} main`).not.toHaveAttribute("aria-disabled");
        }
        if (input === "keyboard") {
            queryOne(open).focus();
            expect(open).toBeFocused();
            await press("Enter");
        } else {
            await contains(open).click();
        }
        if (destination === "uncached pipeline form") {
            const row = reviewRow(panel, "Edit a lead");
            await waitFor(`${row} [role=status]:text('This lead could not be opened.')`);
            expect(open).toBeEnabled();
            expect(`${row} [role=group]`).toHaveAttribute("aria-busy", "false");
            expect(crm.action.currentController).toBe(mounted);
        } else {
            await waitForNone(panel);
            await waitFor(name);
            expect(title).toHaveText("Harbor");
            expect(crm.action.currentController.action.id).toBe(actionId);
            expect(crm.action.currentController.getLocalState().resId).toBe(id);
            if (destination === "already mounted form") {
                expect(crm.action.currentController).toBe(mounted);
            } else {
                expect(name).toHaveText("Harbor");
            }
        }
        expect.verifySteps(destination === "saved pipeline form" ? ["switch view"] : []);
    });
}

class StatusLostReason extends models.Model {
    _name = "crm.lost.reason";
    name = fields.Char();
    active = fields.Boolean();
}

for (const [preset, control, goBack] of [
    ["desktop", "browser history", () => browser.history.back()],
    ["desktop", "the breadcrumb", () => contains(".o_control_panel li.o_back_button > a").click()],
    ["mobile", "Back", () => contains("button.o_back_button[data-available-offline]").click()],
]) {
    test.tags(preset);
    test(`Review opens another saved lead on ${preset} and returns via ${control}`, async () => {
        defineModels([StatusStage, StatusLead, StatusLostReason]);
        const actionId = 17;
        defineActions([
            {
                id: actionId,
                xml_id: "crm.crm_lead_action_pipeline",
                name: "Pipeline",
                path: "crm",
                res_model: LEAD,
                context: { default_type: "opportunity" },
                cache: true,
                views: [
                    [false, "kanban"],
                    [false, "form"],
                ],
            },
        ]);
        const setOffline = mockOffline();
        const { crm, server } = await startStatus();
        crm.checkedCompanies = true;
        const [stage] = server.env["crm.stage"].create([{ name: "New" }]);
        const [source, target] = server.env[LEAD].create([
            { name: "Harbor", stage_id: stage },
            { name: "Pier", stage_id: stage },
        ]);
        Object.assign(server.env[LEAD]._views, {
            kanban: `<kanban js_class="crm_kanban" default_group_by="stage_id">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            form: `<form js_class="crm_form"><field name="name"/></form>`,
        });
        const { cache } = makeCache();
        setRPCCache(cache);
        after(() => setRPCCache(null));
        const store = await crm.getStore();
        for (const [id, name] of [
            [source, "Harbor"],
            [target, "Pier"],
        ]) {
            const snapshot = { records: [{ id, name }], specification: { name: {} } };
            expect(await store.saveLead(id, snapshot)).toBe(true);
        }
        await mountWebClient();
        await crm.action.doAction(actionId);
        await waitUntil(() => crm.state.pipelines.some((entry) => entry.actionId === actionId));
        const pipeline = await store.getPipeline();
        expect(await store.savePipeline({ ...pipeline, bootData: [] })).toBe(true);
        await crm.action.switchView("form", { resId: source, resIds: [source, target] });
        const panel = preset === "mobile" ? DIALOG : MENU;
        const name = ".o_form_view .o_field_widget[name='name']";
        await waitFor(`${name} input`);
        expect(`${name} input`).toHaveValue("Harbor");
        const mounted = crm.action.currentController;
        crm.state.entries = [save("edit", target, { name: "Pier" })];
        await setOffline(true);

        const viewLoads = [];
        patchWithCleanup(getService("view"), {
            loadViews(...args) {
                viewLoads.push(args[0].resModel);
                return super.loadViews(...args);
            },
        });
        await contains(REVIEW).click();
        await contains(`${panel} ${OPEN}`).click();
        await waitForNone(panel);
        await waitFor(name);
        expect(queryAll(`${name} input`)[0]?.value ?? queryOne(name).textContent).toBe("Pier");
        expect(crm.action.currentController).toBe(mounted);
        expect(mounted.getLocalState().modelState.config.resIds).toEqual([target]);
        expect(location.pathname).toBe(`/odoo/crm/${target}`);
        expect(viewLoads).toEqual([]);

        await goBack();
        await waitUntil(() => crm.action.currentController.view.type === "kanban", {
            message: () =>
                `Pipeline did not reopen: ${crm.state.navigationReason || location.href}`,
        });
        await waitFor(".o_kanban_record:text('Harbor')");
        expect(".o_form_view").toHaveCount(0);
        expect(location.pathname).toBe("/odoo/crm");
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
    expect(
        `${DIALOG} .o_crm_offline_review_entry, ${DIALOG} ${OPEN}, ${DIALOG} ${RETRY}, ${DIALOG} ${DISCARD}`
    ).toHaveCount(0);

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
        priority = fields.Selection({
            selection: [
                ["0", "Normal"],
                ["1", "High"],
            ],
        });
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
        patchWithCleanup(window, {
            get crypto() {
                return crypto;
            },
            isSecureContext: true,
        });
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
                    allowed_companies: Object.fromEntries(
                        serverState.companies.map((company) => [company.id, company])
                    ),
                    current_company: serverState.companies[0].id,
                },
            };
            if (holdScope) {
                await scopeResponse.promise;
            }
            return info;
        });
        onRpc("/crm/offline/ready", () => ({
            ready: false,
            v: 1,
            registry_hash: session.registry_hash,
            access_signature: ACCESS_SIGNATURE,
            onchange_fields: [],
            unsafe_paths: [],
            wrap_key: "12".repeat(32),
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
        expect(
            await readJournal.updateKeys(
                owner,
                { readKey: await importReadKey(readSecret) },
                revision
            )
        ).toBe(true);
        const options = { isCurrent: () => crm.isCurrent(generation) };
        const pipeline = {
            path: "/odoo/crm",
            actionId: ACTION_ID,
            viewType: type,
            teamId: false,
            search: { facets: [], key: "" },
            searchState: {},
            savedAt: Date.now(),
        };
        const store = await crm.getStore();
        expect(await store?.listPipelineChoices(options)).toEqual([]);
        expect(await store?.clearReadData(options)).toBe(true);
        expect(await store.saveAccessSignature(ACCESS_SIGNATURE, options)).toBe(true);
        if (!(await store?.savePipeline(pipeline, options))) {
            throw new Error("Could not save the pipeline fixture for the active owner");
        }
        await crm.refreshSavedFacts(store, generation);
        let saved;
        patchWithCleanup(CrmSearchModel.prototype, {
            getSavedPipeline() {
                const { crmOffline } = this.env;
                if (
                    saved &&
                    crmOffline.canUseSavedData() &&
                    crmOffline.isCurrent(saved.generation)
                ) {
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
                    pipeline: {
                        ...pipeline,
                        domain,
                        groupBy,
                        orderBy,
                        extent: { limit, offset, columns: [] },
                    },
                };
            },
            mount: async (readDomain = domain, props) => {
                const view = await mountView({
                    type,
                    resModel: "crm.lead",
                    arch: views[type].arch,
                    domain: readDomain,
                    noContentHelp: "No opportunities match this search.",
                    ...props,
                    config: {
                        actionId: ACTION_ID,
                        actionXmlId: "crm.crm_lead_action_pipeline",
                        cache: true,
                        isReloadingController: true,
                    },
                });
                const controller = findComponent(
                    view,
                    (component) => component instanceof views[type].Controller
                );
                const roots = await Promise.all(
                    [...app.roots].map(async (root) => [await root.promise, root])
                );
                const root = roots.find(([component]) => component === view)[1];
                return { controller, unmount: () => root.destroy() };
            },
        };
    }

    test.tags("desktop");
    test("A cache clear during the first desktop kanban read waits for the server, not the saved page", async () => {
        const { crm, mount } = await setupRead("kanban");
        const diskStarted = Promise.withResolvers();
        const disk = Promise.withResolvers();
        const response = Promise.withResolvers();
        const purge = Promise.withResolvers();
        after(() => {
            disk.resolve();
            response.resolve();
            purge.resolve();
        });
        const store = await crm.getStore();
        patchWithCleanup(store, { clearReadData: () => purge.promise });
        patchWithCleanup(RPCCache.prototype, {
            async readDisk(table, key, now, onHit) {
                if (table !== "web_read_group") {
                    return super.readDisk(...arguments);
                }
                diskStarted.resolve();
                await disk.promise;
                onHit(
                    {
                        groups: [
                            {
                                stage_id: [1, "New"],
                                __count: 1,
                                __records: [{ id: 12, name: "Old copy" }],
                                __extra_domain: [["stage_id", "=", 1]],
                            },
                        ],
                        length: 1,
                    },
                    Date.now()
                );
            },
        });
        let reads = 0;
        onRpc(LEAD, "web_read_group", async ({ parent }) => {
            reads++;
            await response.promise;
            return parent();
        });
        const opening = mount();
        await diskStarted.promise;
        rpcBus.trigger("CLEAR-CACHES");
        const clear = crm.historyClear;
        disk.resolve();
        await animationFrame();
        expect(".o_kanban_record:contains('Old copy')").toHaveCount(0);
        expect(HELPER).toHaveCount(0);
        response.resolve();
        await opening;
        await waitFor(views.kanban.record);
        expect(crm.requiresNetworkRead()).toBe(true);
        expect(reads).toBe(1);
        expect(".o_kanban_record:contains('Old copy')").toHaveCount(0);
        expect(HELPER).toHaveCount(0);
        expect(STATUS).toHaveCount(0);
        purge.resolve(true);
        await clear;
    });

    for (const storage of ["pending", "overlapping", "unavailable", "checking at boot"]) {
        test.tags("desktop");
        test(`Quick create keeps the desktop board when the worker clears ${storage} storage`, async () => {
            const { crm, mount } = await setupRead("kanban");
            Lead._views = { form: '<form><field name="name"/></form>' };
            MockServer.env[LEAD].unlink([1]);
            const store = await crm.getStore();
            const purge = Promise.withResolvers();
            const activated = Promise.withResolvers();
            const registered = Promise.withResolvers();
            after(() => {
                purge.resolve();
                activated.resolve();
            });
            let clears = 0;
            if (storage === "unavailable") {
                patchWithCleanup(crm, { getStore: () => null });
            } else {
                patchWithCleanup(store, {
                    async clearReadData(options) {
                        clears++;
                        await purge.promise;
                        return storage !== "checking at boot" && super.clearReadData(options);
                    },
                });
            }
            const installing = new EventTarget();
            patchWithCleanup(browser.navigator, {
                serviceWorker: {
                    controller: null,
                    ready: activated.promise,
                    register(path, options) {
                        registered.resolve([path, options]);
                        return Promise.resolve({ installing });
                    },
                    getRegistrations: async () => [],
                },
            });
            const calls = [];
            for (const route of ["/web/session/get_session_info", "/crm/offline/ready"]) {
                onRpc(route, ({ parent }) => {
                    calls.push(route);
                    return parent();
                });
            }
            onRpc(LEAD, "web_read_group", () => {
                calls.push("web_read_group");
                return {
                    groups: [
                        {
                            stage_id: [1, "New"],
                            __count: 0,
                            __records: [],
                            __extra_domain: [["stage_id", "=", 1]],
                        },
                    ],
                    length: 1,
                };
            });
            onRpc(LEAD, "web_save", async ({ parent }) => {
                const result = await parent();
                calls.push("web_save");
                activated.resolve();
                await waitUntil(() =>
                    storage === "unavailable" ? crm.requiresNetworkRead() : clears > 0
                );
                if (storage === "overlapping") {
                    rpcBus.trigger("CLEAR-CACHES");
                }
                return result;
            });
            onRpc(LEAD, "web_read", ({ parent }) => {
                calls.push("web_read");
                return parent();
            });
            const arch = views.kanban.arch.replace(
                "<kanban ",
                '<kanban sample="1" on_create="quick_create" quick_create_view="form" '
            );
            const {
                controller: { env, model },
            } = await mount([], { arch });
            WebClient.prototype.registerServiceWorker.call({
                env,
                serviceWorkerActivationResolvers: Promise.withResolvers(),
            });
            expect(await registered.promise).toEqual([
                "/web/service-worker.js",
                { scope: "/odoo" },
            ]);
            await waitFor(".o_view_sample_data .o_kanban_record");
            const finish =
                storage === "checking at boot" ? crm.beginRevalidation({ onlineBoot: true }) : null;
            const { crmLoad, root } = model;
            await contains(".o-kanban-button-new").click();
            await contains(".o_kanban_quick_create [name=name] input").edit("New from the server", {
                confirm: "tab",
            });
            await contains(".o_kanban_add").click();
            await waitFor(".o_kanban_record:contains('New from the server')");
            expect(crm.requiresNetworkRead()).toBe(true);
            expect(await crm.readSaved("getPipeline", [null], crmLoad)).toBe(undefined);
            expect(HELPER).toHaveCount(0);
            expect(STATUS).toHaveCount(0);
            browser.dispatchEvent(new Event("online"));
            purge.resolve();
            await crm.historyClear;
            finish?.();
            await animationFrame();
            expect(calls).toEqual(["web_read_group", "web_save", "web_read"]);
            expect(crm.requiresNetworkRead()).toBe(
                ["unavailable", "checking at boot"].includes(storage)
            );
            expect(model.root).toBe(root);
            expect(model.crmLoad).toBe(crmLoad);
            expect(".o_kanban_record:contains('New from the server')").toHaveCount(1);
            expect(HELPER).toHaveCount(0);
            expect(STATUS).toHaveCount(0);
            if (storage === "overlapping") {
                expect(clears).toBe(2);
            }
        });
    }

    test.tags("desktop");
    test("Load more saves the expanded kanban after a healthy cache clear", async () => {
        const { crm, mount } = await setupRead("kanban");
        MockServer.env[LEAD].create(
            Array.from({ length: 6 }, (_, index) => ({
                name: `Opportunity ${index + 2}`,
                stage_id: 1,
            }))
        );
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

        const {
            controller: { model },
        } = await mount([]);
        await waitUntil(() => captures.length === 1);
        expect(await captures[0]).toBe(true);
        const { root, crmLoad } = model;
        const more = ".o_kanban_load_more button";
        const columnExtent = (loadedCount) => ({
            extent: { columns: [{ count: 7, loadedCount, offset: 0 }] },
        });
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
            "web_read_group",
            ["web_search_read", 4, 0],
            ["web_search_read", 6, 0],
            ["web_search_read", 8, 0],
        ]);
    });

    for (const fence of [
        "saved source",
        "targeted clear",
        "prior access change",
        "later access change",
        "company switch",
    ]) {
        test.tags("desktop");
        test(`Cache clear does not restore a pipeline after a ${fence}`, async () => {
            const { crm } = await setupRead("list");
            const store = await crm.getStore();
            const originalScope = await store.forCompanyScope(crm.companySelection);
            const pipeline = { ...(await store.getPipeline(null)), domain, leadIds: [1] };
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
                        recapture = hold.promise.then(() =>
                            super.capture(method, args, token, savedAt, access)
                        );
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
                    user.updateContext({
                        allowed_company_ids: [Math.max(...companies) + 1, ...companies],
                    });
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
                        firstSave = pendingSave.promise.then(() =>
                            super.savePipeline(pipeline, options)
                        );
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
            const props =
                type === "kanban"
                    ? {
                          arch: views.kanban.arch.replace(
                              "<templates>",
                              `<progressbar field="priority" colors='{"1":"success"}'/><templates>`
                          ),
                      }
                    : undefined;
            const { controller } = await mount(domain, props);
            const { model } = controller;
            await waitFor(record);
            await waitUntil(
                () => model.crmLoad?.network && !model.crmLoad.pending && Boolean(firstSave)
            );
            const { crmLoad, root } = model;
            const previousAccess = await crmLoad.access;
            const previousHistory = crm.beginHistoryLoad(1);
            expect(crm.isLoadCurrent(previousHistory)).toBe(true);
            const expectedCounts = Object.fromEntries(reads.map((name) => [name, 1]));
            expect(counts).toEqual(expectedCounts);
            crm.env.bus.addEventListener("CRM_OFFLINE:REVALIDATED", () =>
                expect.step("revalidated")
            );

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
            expect(await store.getPipeline(null)).toMatchObject({
                domain,
                leadIds: [1],
                bootData: [],
            });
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
                const seed = await mount(
                    state === "unsaved" ? domain : [["name", "=", "Metadata seed"]]
                );
                seed.unmount();
                if (state !== "unsaved") {
                    remember({
                        domain,
                        groupBy: type === "kanban" ? ["stage_id"] : [],
                        orderBy: [],
                        limit: 2,
                        offset: 0,
                    });
                }
                const response = Promise.withResolvers();
                const replacement = Promise.withResolvers();
                const firstReply = Promise.withResolvers();
                const checkCurrentKanban = type === "kanban" && state === "missing page";
                const replaceRetiredKanban = type === "kanban" && state === "revalidated";
                after(response.resolve);
                after(replacement.resolve);
                let requests = 0;
                onRpc("crm.lead", method, async ({ parent }) => {
                    const first = ++requests === 1;
                    await (first ? response.promise : replacement.promise);
                    const result = await parent();
                    if (first) {
                        firstReply.resolve();
                    }
                    return result;
                });
                crm.state.crmLost = true;
                const mounting = mount();
                await waitFor(`${HELPER} [role=status]`);
                const { controller } = await mounting;
                const { model } = controller;
                const held = model.crmLoad;
                expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
                expect(`${HELPER} button[data-available-offline]`).toHaveText("Back");
                await waitFor(`${HELPER} nav a[data-available-offline]`);
                expect(`${HELPER} nav a[data-available-offline]`).toHaveCount(1);
                expect(record).toHaveCount(0);
                expect(requests).toBe(1);

                crm.state.crmLost = false;
                await animationFrame();
                expect(crm.isDegraded()).toBe(false);
                expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
                expect(record).toHaveCount(0);
                expect(requests).toBe(1);

                if (checkCurrentKanban || replaceRetiredKanban) {
                    crm.state.checking = true;
                }
                if (state === "retired" || state === "revalidated") {
                    crm.retireLoads();
                    if (state === "revalidated") {
                        crm.state.readRevision++;
                        if (!replaceRetiredKanban) {
                            controller.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
                        }
                    }
                    await animationFrame();
                    expect(`${HELPER} button, ${HELPER} nav`).toHaveCount(0);
                    expect(requests).toBe(1);
                }
                if (replaceRetiredKanban) {
                    expect(crm.isLoadCurrent(held)).toBe(false);
                    crm.state.checking = false;
                    controller.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
                    await waitUntil(() => requests === 2);
                    await waitFor(`${HELPER} button[data-available-offline]`);
                    expect(model.crmLoad).not.toBe(held);
                    await waitFor(`${HELPER} nav a[data-available-offline]`);
                    expect(`${HELPER} nav a[data-available-offline]`).toHaveCount(1);
                }

                response.resolve();
                if (checkCurrentKanban) {
                    expect(held.savedExtent).toEqual({ limit: 2, offset: 0, columns: [] });
                    await waitUntil(() => held.networkSource?.source === "network");
                    await animationFrame();
                    expect(held.pending).toBe(true);
                    expect(`${HELPER} button, ${HELPER} nav`).toHaveCount(0);
                    expect(record).toHaveCount(0);
                    expect(requests).toBe(1);
                    crm.state.checking = false;
                    controller.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
                }
                if (state === "revalidated") {
                    await waitUntil(() => requests === 2);
                    await firstReply.promise;
                    await animationFrame();
                    expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
                    expect(record).toHaveCount(0);
                    replacement.resolve();
                }
                if (state === "retired") {
                    await waitUntil(() => !model.crmLoad.pending);
                    expect(record).toHaveCount(0);
                } else {
                    await waitFor(record);
                    expect(HELPER).toHaveCount(0);
                }
                if (checkCurrentKanban) {
                    expect(model.crmLoad).toBe(held);
                    expect(held.loadedSource.source).toBe("network");
                    expect(crm.savedAge()).toBe("");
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
                await waitFor(`${HELPER} nav a[data-available-offline]`);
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

        for (const retired of [false, true]) {
            test(`${type}: ${
                retired
                    ? "a retired RPC loss leaves the new read online"
                    : "a late RPC error stays in the held helper"
            }`, async () => {
                const { crm, mount } = await setupRead(type);
                const started = Promise.withResolvers();
                const reply = Promise.withResolvers();
                after(reply.resolve);
                let requests = 0;
                onRpc(LEAD, method, async ({ parent }) => {
                    if (++requests === 1) {
                        started.resolve();
                        await reply.promise;
                        if (retired) {
                            return new Response("", { status: 502 });
                        }
                        throw new Error("Private RPC diagnostics");
                    }
                    return parent();
                });
                const mounting = mount();
                await started.promise;
                crm.state.crmLost = true;
                const held = await mounting;
                const token = held.controller.model.crmLoad;
                await waitFor(`${HELPER} [role=status]:text('This needs the connection.')`);
                expect(record).toHaveCount(0);

                if (retired) {
                    held.unmount();
                    crm.state.crmLost = false;
                    await mount([]);
                    await waitFor(record);
                }
                const { transportLoss, reason } = crm.state;
                reply.resolve();
                await token.completion;
                await animationFrame();
                expect(crm.offline.isOffline()).toBe(false);
                expect(crm.isDegraded()).toBe(!retired);
                expect(crm.state.transportLoss).toBe(transportLoss);
                expect(crm.state.reason).toBe(retired ? reason : crmOfflineReasons.held_read);
                expect(record).toHaveCount(retired ? 1 : 0);
                expect(HELPER).toHaveCount(retired ? 0 : 1);
                expect(".o_error_dialog").toHaveCount(0);
                expect(requests).toBe(retired ? 2 : 1);
            });
        }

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
        MockServer.env[LEAD].create(
            Array.from({ length: 6 }, (_, index) => ({ name: `Deal ${index + 1}` }))
        );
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
        onRpc("/web/webclient/version_info", () =>
            connectionCut ? new Response("", { status: 502 }) : {}
        );
        onRpc("/crm/offline/ready", async () => {
            await authorized.promise;
            return {
                ready: false,
                v: 1,
                registry_hash: session.registry_hash,
                access_signature: ACCESS_SIGNATURE,
                onchange_fields: [],
                unsafe_paths: [],
                wrap_key: "12".repeat(32),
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
        await waitFor(`${HELPER} nav a[data-available-offline]`);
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
        const firstReply = firstCrmReadReply("web_search_read");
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
            db: session.db,
            uid: user.userId,
            is_internal_user: true,
            registry_hash: session.registry_hash,
            user_companies: {
                allowed_companies: Object.fromEntries(companies.map((id) => [id, { id }])),
                current_company: companies[0],
            },
        }));
        onRpc("/crm/offline/ready", async () => {
            await ready.promise;
            return {
                ready: false,
                v: 1,
                registry_hash: session.registry_hash,
                access_signature: ACCESS_SIGNATURE,
                onchange_fields: [],
                unsafe_paths: [],
                wrap_key: "12".repeat(32),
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
        await waitFor(`${HELPER} nav a[data-available-offline]`);
        expect(`${HELPER} nav a[data-available-offline]`).toHaveCount(1);
        expect(".o_data_row").toHaveCount(0);

        refresh.resolve();
        const { error } = await firstReply;
        expect(error).toBeInstanceOf(ConnectionLostError);
        expect(error.message).toBe(
            new ConnectionLostError("/web/dataset/call_kw/crm.lead/web_search_read").message
        );
        await token.completion;
        expect(token.pending).toBe(false);
        expect(crm.isDegraded()).toBe(true);
        expect(requests).toBe(1);
        expect(`${HELPER} [role=status]`).toHaveText("This needs the connection.");
        expect(".o_error_dialog").toHaveCount(0);

        await rpc("/web/webclient/version_info");
        await waitUntil(() => crm.state.checking);
        expect(requests).toBe(1);
        expect(model.crmLoad).toBe(token);
        expect(".o_data_row").toHaveCount(0);
        const revalidation = crm.offline.revalidateKeyed("crm");
        ready.resolve();
        await revalidation;
        await waitUntil(() => !crm.state.checking && crm.checkedCompanies, {
            message: () =>
                `The List scope did not verify after reconnect: ${crm.state.scopeReason}`,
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

    for (const retired of [false, true]) {
        test(`CRM held read settlement: ${
            retired ? "ignore a retired loss after success" : "localize a current unexpected error"
        }`, async () => {
            const { crm } = await setupRead("list");
            let present;
            class ReadHarness extends Component {
                static template = xml`<div/>`;
                setup() {
                    present = useCrmReadPresentation(crm);
                }
            }
            await mountWithCleanup(ReadHarness);
            const read = Promise.withResolvers();
            after(read.resolve);
            const token = crm.beginPipelineLoad();
            const initialReason = crm.state.reason;
            crm.state.crmLost = true;
            await present(read.promise, token, { onRelease: () => expect.step("helper shown") });
            expect.verifySteps(["helper shown"]);

            if (retired) {
                crm.state.crmLost = false;
                const next = crm.beginPipelineLoad();
                await present(Promise.resolve(), next, {
                    onRelease: () => expect.step("another helper"),
                });
                expect(crm.isLoadCurrent(next)).toBe(true);
                expect.verifySteps([]);
                read.reject(
                    new ConnectionLostError("/web/dataset/call_kw/crm.lead/web_search_read")
                );
            } else {
                read.reject(new Error("RPC diagnostics"));
            }
            await token.completion;
            await animationFrame();
            expect(crm.isDegraded()).toBe(!retired);
            expect(crm.state.reason).toBe(retired ? initialReason : crmOfflineReasons.held_read);
            expect(".o_error_dialog").toHaveCount(0);
        });
    }

    test.tags("mobile");
    test("a grouped kanban restores navigation scroll only after the renderer mounts", async () => {
        const { crm, mount } = await setupRead("kanban");
        const stages = MockServer.env["crm.stage"].create([
            { name: "Review" },
            { name: "Qualified" },
            { name: "Won" },
        ]);
        for (const stage_id of stages) {
            MockServer.env["crm.lead"].create([
                { name: "First opportunity", stage_id },
                { name: "Second opportunity", stage_id },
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

const inventory = () => getCrmOfflineControlReasons(() => undefined);

function displayedReasons() {
    return inventory()
        .map(formatControlReasonRow)
        .map(({ label, reasons }) => [String(label), reasons]);
}

test("Why names visible CRM actions once without including their hidden or online-disabled copies", () => {
    allowTranslations();
    getFixture().innerHTML = `
        <div class="o_action o_form_view">
            <button name="action_convert_to_opportunity" type="object" class="o_disabled_offline" disabled>
                <span>Convert to Opportunity</span>
            </button>
            <button name="action_sale_quotations_new" type="object" class="o_disabled_offline" disabled>
                <span>New Quotation</span>
            </button>
            <button class="o_phone_form_link o_disabled_offline" title="SMS" disabled><i></i></button>
            <button name="action_view_sale_quotation" type="object" class="oe_stat_button o_disabled_offline" disabled>
                <span class="o_stat_value">7</span><span class="o_stat_text">Quotations</span>
            </button>
            <button name="unavailable_online" type="object" disabled>Already disabled online</button>
            <div hidden><button name="hidden" type="object">Hidden action</button></div>
            <div inert><button name="inert" type="object">Inactive action</button></div>
            <div aria-hidden="true"><button name="aria_hidden" type="object">Hidden from assistive technology</button></div>
            <button name="css_hidden" type="object" style="display: none">CSS-hidden action</button>
            <div class="o-autocomplete">
                <ul role="menu">
                    <li class="o_m2o_dropdown_option_create">
                        <a href="#" role="option">Create "Prospect"</a>
                    </li>
                    <li class="o_m2o_dropdown_option_create_edit">
                        <a href="#" role="option">Create and edit...</a>
                    </li>
                </ul>
            </div>
        </div>
        <div class="o-overlay-container">
            <div class="o-dropdown-item-unstyled-button">
                <button name="action_sale_quotations_new" type="object" class="o_disabled_offline" disabled>
                    New   Quotation
                </button>
            </div>
            <div class="o_lead_mining_menu_choices">
                <button class="o_lead_mining_element o_disabled_offline" disabled aria-label="Import &lt;CSV&gt;">
                    Import description
                </button>
            </div>
        </div>
        <button name="outside_crm" type="object">Other application</button>`;

    expect(displayedReasons()).toEqual([
        ["Convert to Opportunity:", ["Needs a connection."]],
        ["New Quotation:", ["Needs a connection."]],
        ["SMS:", ["Needs a connection."]],
        ["Quotations:", ["Needs a connection."]],
        ["Add linked records:", ["This updates other information. Change it when connected."]],
        ["Import <CSV>:", ["Needs a connection."]],
    ]);
    expect(inventory().map(({ reasons }) => reasons)).toEqual([
        ...Array.from({ length: 4 }, () => ["needs_connection"]),
        ["field_unavailable"],
        ["needs_connection"],
    ]);
    expect(getFixture().querySelector("button[name=action_convert_to_opportunity]").disabled).toBe(
        true
    );
});

test("Why lists Generate when mobile More is open at the cut and after it closes", () => {
    allowTranslations();
    const fixture = getFixture();
    fixture.innerHTML = `
        <style>
            [data-why-mobile-toolbar] > [data-hotkey=c],
            [data-why-mobile-toolbar] > [data-hotkey=c].d-none ~ [title=More] {
                display: none !important;
            }
        </style>
        <div class="o_action o_crm_kanban_view">
            <div class="o_control_panel_main_buttons" data-why-mobile-toolbar>
                <button data-crm-offline-action="recovery">New</button>
                <button data-hotkey="c" class="o-dropdown-caret o_disabled_offline" disabled>Generate</button>
                <button class="o-dropdown o-dropdown-caret o-control-panel-adaptive-dropdown o_disabled_offline"
                        title="More" aria-expanded="true" disabled></button>
            </div>
        </div>
        <div class="o-overlay-container">
            <div class="o-control-panel-adaptive-dropdown" role="menu">
                <button accesskey="c" class="o-dropdown-caret o-dropdown--has-parent o_disabled_offline" disabled>
                    Generate
                </button>
                <button name="hidden_action" type="action" style="visibility: hidden">Hidden shortcut</button>
            </div>
        </div>`;
    const original = fixture.querySelector("[data-hotkey=c]");
    const clone = fixture.querySelector("[accesskey=c]");
    const more = fixture.querySelector("[title=More]");
    const generateReasons = () =>
        displayedReasons().filter(([label]) => label !== "Other actions:");

    expect(getComputedStyle(original).display).toBe("none");
    expect(original.getClientRects().length).toBe(0);
    expect(clone.getClientRects().length).toBe(1);
    expect(more.getClientRects().length).toBe(1);
    expect(generateReasons()).toEqual([["Generate:", ["Needs a connection."]]]);

    clone.closest("[role=menu]").remove();
    more.setAttribute("aria-expanded", "false");
    expect(clone.isConnected).toBe(false);
    expect(more.disabled).toBe(true);
    expect(more.getClientRects().length).toBe(1);
    expect(generateReasons()).toEqual([["Generate:", ["Needs a connection."]]]);

    original.classList.add("d-none");
    expect(more.getClientRects().length).toBe(0);
    expect(generateReasons()).toEqual([]);
});

describe(WORKER_LIFECYCLE, () => {
    for (const { name, path, mode, scoped } of [
        { name: "installed CRM", path: "/scoped_app/crm", mode: "standalone", scoped: true },
        { name: "nested CRM page", path: "/scoped_app/crm/42", mode: "standalone", scoped: true },
        { name: "CRM tab", path: "/scoped_app/crm", mode: "browser", scoped: false },
        { name: "root app", path: "/odoo/crm", mode: "standalone", scoped: false },
        {
            name: "other scoped app",
            path: "/scoped_app/crm_other",
            mode: "standalone",
            scoped: false,
        },
    ]) {
        test(`${name} uses the correct worker activation lifecycle`, async () => {
            mockLocation.assign(path);
            mockMatchMedia({ "display-mode": mode });
            const ready = Promise.withResolvers();
            const active = Object.assign(new EventTarget(), {
                state: scoped ? "activating" : "activated",
            });
            const registration = {
                active,
                scope: `${mockLocation.origin}${scoped ? "/scoped_app/crm" : "/odoo"}`,
            };
            const registrations = [];
            patchWithCleanup(navigator, {
                serviceWorker: {
                    controller: null,
                    ready: ready.promise,
                    async register(url, { scope }) {
                        registrations.push([url, scope]);
                        return registration;
                    },
                },
            });
            let cacheClears = 0;
            const onClear = () => cacheClears++;
            rpcBus.addEventListener("CLEAR-CACHES", onClear);
            after(() => rpcBus.removeEventListener("CLEAR-CACHES", onClear));
            const client = {
                env: { services: { pwa: { isScopedApp: path.startsWith("/scoped_app/") } } },
                serviceWorkerActivationResolvers: Promise.withResolvers(),
            };
            let activated = false;
            const activation = client.serviceWorkerActivationResolvers.promise.then(() => {
                activated = true;
            });
            expect(WebClient.prototype.registerServiceWorker.call(client)).toBe(undefined);
            expect(registrations).toEqual(scoped ? [] : [["/web/service-worker.js", "/odoo"]]);
            ready.resolve(registration);
            await ready.promise;
            if (scoped) {
                expect(activated).toBe(false);
                active.state = "activated";
                active.dispatchEvent(new Event("statechange"));
            }
            await activation;
            expect(activated).toBe(true);
            expect(cacheClears).toBe(scoped ? 0 : 1);
        });
    }

    for (const [device, claims] of ["desktop", "mobile"].flatMap((device) =>
        [true, false].map((claims) => [device, claims])
    )) {
        test(`The ${device} Pipeline checks for a controller after activation when the worker ${
            claims ? "claims" : "does not claim"
        }`, async () => {
            mockLocation.assign("/odoo/crm");
            patchWithCleanup(router, {
                get current() {
                    return { action: "crm" };
                },
            });
            const ready = Promise.withResolvers();
            const activation = Promise.withResolvers();
            const active = Object.assign(new EventTarget(), { state: "activating" });
            const registration = { active, scope: `${mockLocation.origin}/odoo` };
            const workers = {
                controller: null,
                ready: ready.promise,
                async register(url, options) {
                    expect.step([url, options.scope]);
                    return registration;
                },
            };
            patchWithCleanup(navigator, { serviceWorker: workers });
            const onClear = () => expect.step("clear caches");
            rpcBus.addEventListener("CLEAR-CACHES", onClear);
            after(() => rpcBus.removeEventListener("CLEAR-CACHES", onClear));
            WebClient.prototype.registerServiceWorker.call({
                env: {
                    crmOffline: {
                        isPhoneOrApp: () => device === "mobile",
                        isPipelineActionRequest: (action) => action === "crm",
                    },
                },
                serviceWorkerActivationResolvers: activation,
            });
            ready.resolve(registration);
            await animationFrame();
            expect.verifySteps([["/web/service-worker.js", "/odoo"]]);
            workers.controller = claims ? active : null;
            active.state = "activated";
            active.dispatchEvent(new Event("statechange"));
            await activation.promise;
            expect.verifySteps(claims ? [] : ["clear caches"]);
        });
    }

    for (const initiator of ["link", "css"]) {
        test(`Boot inventory includes a font loaded by ${initiator} but not interactive emoji`, () => {
            const { head } = document.implementation.createHTMLDocument();
            const { origin } = browser.location;
            const font = `${origin}/web/assets/0123456/web.odoo_ui_icons.min.woff2`;
            const emoji = `${origin}/web/assets/1234567/web.assets_emoji.min.js`;
            const icon = `${origin}/web/static/img/favicon.ico`;
            head.innerHTML = `<script src="${emoji}"></script><link rel="icon" href="${icon}">`;
            const timing = new Map([
                [font, initiator],
                [emoji, "script"],
                [icon, "link"],
            ]);
            expect(getCrmBootResources(head, timing)).toEqual([
                { url: font, kind: "font" },
                { url: icon, kind: "image" },
            ]);
        });
    }

    test.tags("desktop");
    test("A healthy insecure Pipeline switch loads views after the stock leave check", async () => {
        class Lead extends models.Model {
            _name = "crm.lead";
            name = fields.Char();
            _records = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: `Lead ${i + 1}` }));
            _views = {
                kanban: `<kanban js_class="crm_kanban">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
                list: '<list js_class="crm_list"><field name="name"/></list>',
                search: "<search/>",
            };
        }
        defineModels({ ...mailModels, Lead }, { mode: "replace" });
        patchWithCleanup(browser, { isSecureContext: false });
        mockService("crm_offline", {
            trackPipelineSwitch() {
                expect.step("trackPipelineSwitch");
                return super.trackPipelineSwitch(...arguments);
            },
        });
        onRpc("crm.lead", "get_views", () => expect.step("get_views"));
        const {
            env: { bus },
        } = await mountWithCleanup(WebClient);
        rpc.setCache(null);
        const action = getService("action");
        await action.doAction({
            xml_id: "crm.crm_lead_action_pipeline",
            name: "Pipeline",
            res_model: "crm.lead",
            type: "ir.actions.act_window",
            views: [
                [false, "kanban"],
                [false, "list"],
            ],
        });
        expect.verifySteps(["get_views"]);

        patchWithCleanup(action, {
            switchView(viewType, props) {
                expect.step("switchView");
                expect(viewType).toBe("list");
                expect(props).toEqual({});
                return super.switchView(...arguments);
            },
        });
        const beforeLeave = ({ detail }) =>
            detail.push(() => {
                expect.step("beforeLeave");
                return true;
            });
        bus.addEventListener("CLEAR-UNCOMMITTED-CHANGES", beforeLeave);
        after(() => bus.removeEventListener("CLEAR-UNCOMMITTED-CHANGES", beforeLeave));

        await switchView("list");
        expect(".o_list_view .o_data_row").toHaveCount(8);
        expect.verifySteps(["switchView", "beforeLeave", "get_views"]);
    });
});

describe("Lead snapshot capture", () => {
    const form = registry.category("views").get("crm_form").Model.prototype;

    for (const event of [
        "navigation",
        "retired reply",
        "scope invalidation",
        "owner change",
        "access version change",
        "capture failure",
    ]) {
        test(`An online lead snapshot handles ${event} before a saved reopen`, async () => {
            await makeTestApp();
            const crm = getService("crm_offline");
            const owner = {};
            let version = "original";
            let degraded = false;
            const data = { specification: { name: {} }, records: [{ id: 41, name: "Harbor" }] };
            const previous = event === "capture failure" ? { data, savedAt: 1200 } : undefined;
            let stored = previous;
            const store = {
                getAccessVersion: async () => ({ version }),
                async saveLead(id, data, options) {
                    expect(id).toBe(41);
                    if (event === "capture failure") {
                        throw new Error("Capture failed");
                    }
                    if (options.isCurrent() && options.accessVersion === version) {
                        stored = { data, savedAt: options.savedAt };
                        return true;
                    }
                    return false;
                },
                getLead: async () => stored ?? false,
                getEvictionNotice: async () => false,
            };
            patchWithCleanup(crm, {
                owner,
                get ownerActive() {
                    return true;
                },
                isCurrent: (generation) => generation === crm.generation,
                isDegraded: () => degraded,
                isPhoneOrApp: () => false,
                getStore: async () => store,
            });
            let idle;
            patchWithCleanup(browser, {
                requestIdleCallback(callback) {
                    idle = callback;
                    return 1;
                },
                cancelIdleCallback: () => {},
            });
            const token = crm.beginLoad();
            if (event === "retired reply") {
                crm.beginLoad();
            }
            const capture = crm
                .capture("saveLead", [41, data], token, 1234)
                .catch((error) => error);
            expect(stored).toBe(previous);
            crm.beginLoad();
            if (event === "scope invalidation") {
                crm.retireLoads();
            } else if (event === "owner change") {
                crm.owner = {};
            } else if (event === "access version change") {
                await token.access;
                version = "changed";
            }
            degraded = true;
            const reopened = await crm.readSaved("getLead", [41], crm.beginLoad());
            expect(reopened).toEqual(event === "navigation" ? { data, savedAt: 1234 } : previous);
            idle?.();
            const result = await capture;
            expect(event === "capture failure" ? result.message : result).toBe(
                event === "capture failure" ? "Capture failed" : event === "navigation"
            );
        });
    }

    describe("Lead capture during cache invalidation", () => {
        const data = { specification: { name: {} }, records: [{ id: 41, name: "Harbor" }] };
        const activities = [{ id: 15, res_model: "crm.lead", res_id: 41, summary: "Call Harbor" }];
        const board = { path: "/odoo/crm", viewType: "kanban", teamId: 1, leadIds: [41] };

        before(() => {
            const nativeCrypto = Reflect.get(globals, "crypto", window);
            const factory = window.indexedDB;
            const connections = new Map();
            const suffix = nativeCrypto.randomUUID();
            patchWithCleanup(window, {
                get crypto() {
                    return nativeCrypto;
                },
            });
            patchWithCleanup(factory, {
                open(name, ...args) {
                    if (!["offline_queue", "crm_offline"].includes(name)) {
                        return super.open(name, ...args);
                    }
                    const request = super.open(`${name}-${suffix}`, ...args);
                    request.addEventListener("success", () =>
                        connections.set(name, request.result)
                    );
                    return request;
                },
            });
            const releaseScope = retainOfflineMenuScope();
            after(async () => {
                releaseScope();
                for (const [name, db] of connections) {
                    if (name === "offline_queue") {
                        db.close();
                    }
                    await new Promise((resolve, reject) => {
                        const request = factory.deleteDatabase(db.name);
                        request.onsuccess = resolve;
                        request.onerror = () => reject(request.error);
                    });
                }
            });
        });

        async function setup() {
            onRpc("ir.filters", "create_filter", () => [7]);
            await resize({ width: 1024, height: 768 });
            await makeMockServer();
            const owner = await registerOnlineOwner();
            const journal = await getOfflineJournal();
            const { revision } = await journal.getKeys(owner);
            expect(
                await journal.updateKeys(
                    owner,
                    { readKey: await importReadKey("31".repeat(32)) },
                    revision
                )
            ).toBe(true);
            await makeTestApp();
            const crm = getService("crm_offline");
            await crm.initialization;
            const store = await openCrmOfflineStore({ owner, getCompanyIds: () => [1] });
            const scopes = [store, await store.forCompanyScope([2])];
            let degraded = false;
            patchWithCleanup(crm, {
                getStore: async () => store,
                isDegraded: () => degraded,
            });
            expect(await store.clearReadData({ allCompanies: true })).toBe(true);
            for (const scope of scopes) {
                expect(await scope.saveHistory(41, { activities }, { savedAt: 1220 })).toBe(true);
                expect(await scope.savePipeline(board)).toBe(true);
            }
            return {
                crm,
                scopes,
                store,
                setDegraded: () => (degraded = true),
                saveFavorite: () =>
                    SearchModel.prototype._createIrFilters.call(
                        { orm: getService("orm") },
                        { name: "Harbor", model_id: "crm.lead" }
                    ),
            };
        }

        for (const scenario of ["view clear committed", "view clear pending", "peer full purge"]) {
            test(`Reopen an admitted lead after Back and a favorite (${scenario})`, async () => {
                const { crm, scopes, store, setDegraded, saveFavorite } = await setup();
                const accessChanged = scenario === "peer full purge";
                const held = scenario === "view clear pending";
                const releaseView = Promise.withResolvers();
                after(releaseView.resolve);
                let refreshedHistory;
                if (held) {
                    crm.env.bus.addEventListener(
                        "CRM_OFFLINE:HISTORY_INVALIDATED",
                        () => (refreshedHistory = crm.readSaved("getHistoryMetadata", [41])),
                        { once: true }
                    );
                    patchWithCleanup(store, {
                        async clearReadData(options) {
                            await releaseView.promise;
                            return super.clearReadData(options);
                        },
                    });
                }
                let runIdle;
                patchWithCleanup(browser, {
                    requestIdleCallback(callback) {
                        runIdle = callback;
                        return 1;
                    },
                    cancelIdleCallback: () => {},
                });
                after(() => runIdle?.());
                const form = crm.beginLoad();
                const capture = crm.capture("saveLead", [41, data], form, 1234);
                const { version } = await form.access;
                expect(await store.getLead(41)).toBe(undefined);
                const back = crm.beginPipelineLoad();
                const { onSource } = crm.cacheOptions(back);
                await saveFavorite();
                const viewClear = crm.historyClear;
                if (!held) {
                    expect(await viewClear).toBe(true);
                }
                expect(crm.isLoadCurrent(form)).toBe(false);
                expect(crm.isLoadCurrent(back)).toBe(false);
                onSource({ source: "disk", savedAt: 1234 });
                expect(crm.state.ages[back.channel]).toBe(undefined);
                expect(await crm.capture("saveLead", [41, data], form, 1240)).toBe(false);
                if (accessChanged) {
                    expect(await scopes[1].clearReadData({ allCompanies: true })).toBe(true);
                }
                setDegraded();
                const reopened = crm.readSaved("getLead", [41], crm.beginLoad());
                expect(await reopened).toEqual(accessChanged ? undefined : { data, savedAt: 1234 });
                expect(await capture).toBe(!accessChanged);
                if (held) {
                    expect(await crm.readSaved("getPipeline", [board])).toBe(undefined);
                    releaseView.resolve();
                    expect(await viewClear).toBe(true);
                }
                for (const scope of scopes) {
                    expect(await scope.getPipeline(board)).toBe(undefined);
                    expect(await scope.savePipeline(board, { accessVersion: version })).toBe(false);
                    expect(await scope.saveLead(41, data, { accessVersion: version })).toBe(false);
                }
                const history = await (held
                    ? refreshedHistory
                    : crm.readSaved("getHistoryMetadata", [41]));
                expect(history?.activities).toEqual(
                    accessChanged ? undefined : { value: activities, savedAt: 1220 }
                );
            });
        }

        for (const first of ["full", "view"]) {
            for (const fullFails of [false, true]) {
                test(`A ${first}-first overlap ${
                    fullFails
                        ? "withholds saved data if the full purge fails"
                        : "purges lead and chatter data"
                }`, async () => {
                    const { crm, scopes, store, setDegraded, saveFavorite } = await setup();
                    for (const scope of scopes) {
                        expect(await scope.saveLead(41, data, { savedAt: 1234 })).toBe(true);
                    }
                    const fullStarted = Promise.withResolvers();
                    const releaseFull = Promise.withResolvers();
                    const viewStarted = Promise.withResolvers();
                    const releaseView = Promise.withResolvers();
                    after(() => {
                        releaseFull.resolve();
                        releaseView.resolve();
                    });
                    patchWithCleanup(store, {
                        async clearReadData(options) {
                            if (options.viewsOnly) {
                                viewStarted.resolve();
                                await releaseView.promise;
                            } else {
                                fullStarted.resolve();
                                await releaseFull.promise;
                                if (fullFails) {
                                    return false;
                                }
                            }
                            return super.clearReadData(options);
                        },
                    });
                    let viewClear;
                    if (first === "view") {
                        await saveFavorite();
                        viewClear = crm.viewsClear;
                        await viewStarted.promise;
                    }
                    rpcBus.trigger("CLEAR-CACHES");
                    const fullClear = crm.historyClear;
                    await fullStarted.promise;
                    if (first === "full") {
                        await saveFavorite();
                    }
                    expect(crm.historyClear).toBe(fullClear);
                    expect(crm.requiresNetworkRead()).toBe(true);
                    expect(await crm.capture("saveLead", [41, data], crm.beginLoad())).toBe(false);
                    releaseView.resolve();
                    if (viewClear) {
                        expect(await viewClear).toBe(false);
                    }
                    releaseFull.resolve();
                    expect(await fullClear).toBe(!fullFails);
                    if (fullFails) {
                        await saveFavorite();
                        expect(await crm.viewsClear).toBe(true);
                    }
                    for (const scope of scopes) {
                        expect(await scope.getPipeline(board)).toBe(undefined);
                        expect(await scope.getLead(41)).toEqual(
                            fullFails ? { data, savedAt: 1234 } : undefined
                        );
                        expect(Boolean(await scope.getHistoryMetadata(41))).toBe(fullFails);
                    }
                    setDegraded();
                    expect(crm.canUseSavedData()).toBe(!fullFails);
                    expect(await crm.readSaved("getLead", [41], crm.beginLoad())).toBe(undefined);
                    expect(await crm.readSaved("getHistoryMetadata", [41])).toBe(undefined);
                    if (fullFails) {
                        expect(await crm.capture("saveLead", [41, data], crm.beginLoad())).toBe(
                            false
                        );
                    }
                });
            }
        }
    });

    for (const saved of [true, false]) {
        test(`A degraded form ${
            saved ? "opens a snapshot without RPC" : "starts a read on a miss"
        }`, async () => {
            allowTranslations();
            const record = { id: 41, name: "Harbor" };
            const config = { resId: 41, isRoot: true, isMonoRecord: true, context: {} };
            const load = { id: 41, token: {} };
            const model = Object.assign(Object.create(form), {
                crmFormLoad: load,
                crmFormState: {},
                crmLoadConfigs: new WeakMap([[config, load]]),
                crmIsAlive: () => true,
                crmCanPrepareHistory: () => true,
                canPaintCrmLead: () => true,
                crmOffline: {
                    state: { readRevision: 0 },
                    mail: { FETCH_LIMIT: 30 },
                    canUseSavedData: () => true,
                    isReadDegraded: () => true,
                    isLeadRevoked: () => false,
                    beginHistoryLoad: () => ({}),
                    cacheOptions: () => ({
                        onSource: ({ savedAt }) => expect.step(["age", savedAt]),
                    }),
                    async readSaved(method) {
                        expect.step(method);
                        if (method === "getLead" && saved) {
                            return { data: { records: [record] }, savedAt: 1234 };
                        }
                    },
                },
                showCrmLeadHelper: (_, reason) => expect.step(reason),
                refreshCrmFieldChoices: () => {},
            });
            patchWithCleanup(Object.getPrototypeOf(form), {
                _loadData() {
                    expect.step("network");
                    return Promise.resolve(record);
                },
            });
            expect(await model._loadData(config)).toEqual(saved ? record : {});
            expect(Boolean(config.loadId)).toBe(true);
            expect.verifySteps([
                "held_read",
                "getLead",
                "getHistoryPage",
                "getHistoryMetadata",
                ...(saved ? [["age", 1234]] : ["held_read", "network"]),
            ]);
        });
    }

    for (const changed of [false, true]) {
        test(`A ${
            changed ? "changed" : "fresh"
        } Web response keeps its snapshot separate from form parsing`, async () => {
            const records = [{ id: 41, name: "Harbor" }];
            const rootLoad = Promise.withResolvers();
            const token = {};
            const saved = [];
            const config = { isRoot: true, resId: 41, isMonoRecord: true, context: user.context };
            const root = { config: { loadId: "root" }, _values: {} };
            const model = Object.assign(Object.create(form), {
                withCache: true,
                orm: {},
                offlinePlugin: { isOffline: () => false },
                root,
                crmFormState: {},
                crmLoadConfigs: new WeakMap(),
                crmIsAlive: () => true,
                drainCrmLeadRead: () => {},
                captureCrmPartnerSnapshot: () => {},
                crmOffline: {
                    beginLoad: () => token,
                    isLeadRevoked: () => false,
                    isLoadCurrent: () => true,
                    isReadDegraded: () => false,
                    isFormReadWithheld: () => false,
                    requiresNetworkRead: () => false,
                    isPhoneOrApp: () => false,
                    cacheOptions: () => ({ onSource: () => {} }),
                    capture(_method, [, snapshot]) {
                        saved.push(snapshot.records);
                    },
                },
            });
            patchWithCleanup(Object.getPrototypeOf(form), {
                _getCacheParams() {
                    return {
                        callback(data, update) {
                            expect(data === records).toBe(!changed);
                            expect(update).toBe(changed);
                            if (update) {
                                data[0].name = "Parsed";
                            }
                        },
                    };
                },
            });
            const cache = model._getCacheParams(config, rootLoad.promise);
            model.crmFormLoad.specification = { name: {} };
            rootLoad.resolve({ root, loadId: root.config.loadId });
            await cache.callback(records, changed);
            expect(saved[0]).toBe(records);
            expect(saved[0][0].name).toBe("Harbor");
        });
    }
});
