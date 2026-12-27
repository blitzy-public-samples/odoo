import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { openCrmOfflineStore } from "@crm/offline/crm_offline_store";
import { CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { Chatter } from "@mail/chatter/web_portal_project/chatter";
import { after, expect, globals, test, waitFor, waitForNone } from "@odoo/hoot";
import { effect, proxy, signal } from "@odoo/owl";
import {
    makeMockServer,
    makeTestApp,
    mockService,
    mountView,
    patchWithCleanup,
} from "@web/../tests/web_test_helpers";
import { importReadKey } from "@web/core/crypto";
import {
    endOfflineOwner,
    getOfflineJournal,
    registerOnlineOwner,
} from "@web/core/offline/offline_scope";

const LEAD = "crm.lead";

defineCrmModels();

function column(value, records, extra = {}) {
    return proxy({
        groupByField: { type: "many2one" },
        value,
        count: 12,
        ...extra,
        list: { records, offset: 4, limit: 8 },
        get records() {
            return this.list.records;
        },
    });
}

test("Pipeline capture reads nested pages in order without subscribing to the records", () => {
    const first = column(1, [{ resId: 9 }, { resId: false }, { resId: 4 }], {
        crmUnprojectedRecords: [{ resId: 9 }, { resId: 4 }, { resId: 8 }],
    });
    const folded = column(2, [{ resId: 6 }], { isFolded: true });
    const root = proxy({
        groups: [first, folded],
        config: { context: {}, orderBy: [], groupBy: ["stage_id"], domain: [] },
        offset: 0,
        limit: 2,
    });
    const model = Object.create(CrmKanbanModel.prototype);
    const token = { openingInfo: { expanded: true } };
    const stop = effect(() => expect.step(model._snapshotCrmPipeline(root, token).leadIds));
    after(stop);
    first.list.records.push({ resId: 11 });
    expect.verifySteps([[9, 4]]);
    const nested = column(3, [{ resId: 5 }, { resId: 3 }]);
    nested.list.groups = [column(4, [{ resId: 5 }], { isFolded: true }), column(5, [{ resId: 3 }])];
    root.groups.push(nested);
    const { extent, leadIds } = model._snapshotCrmPipeline(root, token);
    expect(leadIds).toEqual([9, 4, 11, 3]);
    expect(extent.openingInfo).toEqual(token.openingInfo);
    expect(
        extent.columns.map(({ loadedCount, offset, limit }) => [loadedCount, offset, limit])
    ).toEqual([
        [3, 4, 8],
        [1, 4, 8],
        [2, 4, 8],
    ]);
});

test("Pipeline capture writes only added and removed IndexedDB references", async () => {
    const nativeCrypto = Reflect.get(globals, "crypto", window);
    patchWithCleanup(window, {
        get crypto() {
            return nativeCrypto;
        },
    });
    const factory = window.indexedDB;
    const names = new Map();
    const suffix = nativeCrypto.randomUUID();
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (!["offline_queue", "crm_offline"].includes(name)) {
                return super.open(name, ...args);
            }
            const request = super.open(`${name}-${suffix}`, ...args);
            request.addEventListener("success", () => names.set(name, request.result));
            return request;
        },
    });
    after(async () => {
        await endOfflineOwner();
        for (const db of names.values()) {
            db.close();
            await new Promise((resolve, reject) => {
                const request = factory.deleteDatabase(db.name);
                request.onsuccess = resolve;
                request.onerror = () => reject(request.error);
            });
        }
    });
    await makeMockServer();
    const owner = await registerOnlineOwner();
    const journal = await getOfflineJournal();
    const { revision } = await journal.getKeys(owner);
    await journal.updateKeys(owner, { readKey: await importReadKey("31".repeat(32)) }, revision);
    const store = await openCrmOfflineStore({ owner, getCompanyIds: () => [1] });
    const ids = Array.from({ length: 35 }, (_, i) => i + 1);
    const board = { path: "/odoo/crm", viewType: "kanban", teamId: 1, leadIds: ids };
    expect(await store.savePipeline(board, { savedAt: 1 })).toBe(true);
    const decoder = new TextDecoder();
    patchWithCleanup(SubtleCrypto.prototype, {
        sign(algorithm, key, data) {
            if (algorithm === "HMAC") {
                const [kind, , id] = JSON.parse(decoder.decode(data));
                if (kind === "lead") {
                    expect.step(["lookup", id]);
                }
            }
            return super.sign(algorithm, key, data);
        },
    });
    patchWithCleanup(IDBObjectStore.prototype, {
        put(row, ...args) {
            if (row.key?.at(-3) === "pipelineRef") {
                expect.step("put");
            }
            return super.put(row, ...args);
        },
        delete(key) {
            if (Array.isArray(key) && key.at(-3) === "pipelineRef") {
                expect.step("delete");
            }
            return super.delete(key);
        },
    });
    const reordered = { ...board, leadIds: ids.slice().reverse() };
    expect(await store.savePipeline(reordered, { savedAt: 2 })).toBe(true);
    expect.verifySteps([]);
    expect((await store.getPipeline(board)).leadIds).toEqual(reordered.leadIds);
    const paged = { ...board, leadIds: [...ids.slice(1), 36, 36] };
    expect(await store.savePipeline(paged, { savedAt: 3 })).toBe(true);
    expect.verifySteps([["lookup", 36], "put", ["lookup", 1], "delete"]);
    expect((await store.getRetainedLeadIds()).ids.sort((a, b) => a - b)).toEqual([
        ...ids.slice(1),
        36,
    ]);
    await store.invalidateLeads([1]);
    expect((await store.getPipeline(board)).leadIds).toEqual(paged.leadIds);
    await store.invalidateLeads([36]);
    expect(await store.getPipeline(board)).toBe(undefined);
    expect.verifySteps([
        ["lookup", 1],
        ["lookup", 36],
    ]);
});

test("Connected lead defers status setup and history templates until needed", async () => {
    const visible = signal(false);
    const history = signal(null);
    mockService("crm_offline", {
        getStatus: () => ({ visible: visible(), ownerActive: true, reason: "Saved data" }),
    });
    patchWithCleanup(CrmOfflineStatus.prototype, {
        setup() {
            expect.step("status setup");
            super.setup();
        },
    });
    patchWithCleanup(Chatter.prototype, { crmOfflineHistory: () => history() });
    const server = await makeMockServer();
    const [resId] = server.env[LEAD].create([{ name: "Harbor" }]);
    const app = await makeTestApp();
    patchWithCleanup(app, {
        getTemplate(name) {
            if (name === "crm.OfflineHistoryAges") {
                expect.step("history ages");
            }
            return super.getTemplate(name);
        },
    });
    await mountView({
        type: "form",
        resModel: LEAD,
        resId,
        config: { cache: false },
        arch: `<form js_class="crm_form"><sheet><field name="name"/></sheet><chatter/></form>`,
    });
    await waitFor(".o-mail-Chatter-topbar");
    expect(".o_crm_offline_status").toHaveCount(0);
    expect.verifySteps([]);
    visible.set(true);
    await waitFor(".o_crm_offline_status");
    expect(".o_crm_offline_status").toHaveText("Saved data");
    expect.verifySteps(["status setup"]);
    visible.set(false);
    await waitForNone(".o_crm_offline_status");
    expect(".o_crm_offline_status").toHaveCount(0);
    visible.set(true);
    await waitFor(".o_crm_offline_status");
    expect(".o_crm_offline_status").toHaveText("Saved data");
    expect.verifySteps([]);
    history.set({ age: "Saved at 10:42" });
    await waitFor(".o_crm_offline_history_age");
    expect(".o_crm_offline_history_age").toHaveText("History: Saved at 10:42");
    expect.verifySteps(["history ages"]);
});
