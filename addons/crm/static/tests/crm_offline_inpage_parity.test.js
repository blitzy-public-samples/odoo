import { CrmKanbanRecord } from "@crm/offline/crm_kanban_record";
import { CrmColumnProgress } from "@crm/views/crm_kanban/crm_column_progress";
import { CrmKanbanDynamicGroupList, CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { defineMailModels } from "@mail/../tests/mail_test_helpers";
import { after, expect, test } from "@odoo/hoot";
import { microTick, waitFor, waitUntil } from "@odoo/hoot-dom";
import { Component, effect, onWillRender, proxy, signal, xml } from "@odoo/owl";
import {
    defineModels,
    fields,
    findComponent,
    getService,
    models,
    mountView,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { RelationalModel } from "@web/model/relational_model/relational_model";
import { ViewButton } from "@web/views/view_button/view_button";
import { provideViewButtonHandler } from "@web/views/view_button/view_button_hook";

class Lead extends models.Model {
    _name = "crm.lead";
    name = fields.Char();
    stage_id = fields.Many2one({ relation: "crm.stage" });
    activity_state = fields.Selection({
        selection: [
            ["planned", "Planned"],
            ["today", "Today"],
        ],
    });
    _records = [
        { id: 1, name: "First", stage_id: 1, activity_state: "planned" },
        { id: 2, name: "Second", stage_id: 1, activity_state: "today" },
    ];
}

class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
    _records = [{ id: 1, name: "New" }];
}

defineMailModels();
defineModels([Lead, Stage]);

function mountBoard() {
    return mountView({
        type: "kanban",
        resModel: "crm.lead",
        groupBy: ["stage_id"],
        jsClass: "crm_kanban",
        arch: `<kanban>
            <progressbar field="activity_state" colors='{"planned": "success", "today": "warning"}'/>
            <templates><t t-name="card"><field name="name"/></t></templates>
        </kanban>`,
    });
}

test("Healthy card and column renders read their offline state once", async () => {
    let cardRenders = 0;
    let cardStatuses = 0;
    let cardMarkers = 0;
    let progressRenders = 0;
    let progressChecks = 0;
    patchWithCleanup(CrmKanbanRecord.prototype, {
        setup() {
            super.setup(...arguments);
            onWillRender(() => cardRenders++);
        },
        offlineStatus() {
            cardStatuses++;
            return super.offlineStatus(...arguments);
        },
        getCardOfflineAction() {
            cardMarkers++;
            return super.getCardOfflineAction(...arguments);
        },
    });
    patchWithCleanup(CrmColumnProgress.prototype, {
        setup() {
            super.setup(...arguments);
            onWillRender(() => progressRenders++);
        },
        get crmProgressFilterBlocked() {
            progressChecks++;
            return super.crmProgressFilterBlocked;
        },
    });
    await mountBoard();
    await waitFor(".o_column_progress .progress-bar[aria-valuenow='1']");
    expect(getService("crm_offline").isDegraded()).toBe(false);
    expect(".o_kanban_record").toHaveCount(2);
    expect(cardRenders).toBeGreaterThan(0);
    expect(cardStatuses).toBe(cardRenders);
    expect(cardMarkers).toBe(0);
    expect(progressRenders).toBeGreaterThan(0);
    expect(progressChecks).toBe(progressRenders);
});

test("An already mounted card updates its offline marker with connectivity", async () => {
    patchWithCleanup(CrmKanbanRecord.prototype, {
        getCardOfflineAction() {
            return "connection_action";
        },
    });
    const probeStarted = Promise.withResolvers();
    const probeReply = Promise.withResolvers();
    after(() => probeReply.resolve({}));
    onRpc("/web/webclient/version_info", () => {
        probeStarted.resolve();
        return probeReply.promise;
    });
    const view = await mountBoard();
    const crm = getService("crm_offline");
    await crm.initialization;
    patchWithCleanup(crm, { isReadDegraded: () => false });
    const card = findComponent(view, (component) => component instanceof CrmKanbanRecord).rootRef();
    expect(card).not.toHaveAttribute("data-crm-offline-action");
    crm.state.crmLost = true;
    await waitUntil(() => card.dataset.crmOfflineAction === "connection_action");
    expect(card).toHaveAttribute("data-crm-offline-action", "connection_action");

    crm.offline.setOffline(true);
    const reconnect = crm.offline.checkConnection();
    await probeStarted.promise;
    crm.state.crmLost = false;
    await microTick();
    expect(crm.offline.isOffline()).toBe(true);
    expect(crm.isDegraded()).toBe(true);
    expect(card).toHaveAttribute("data-crm-offline-action", "connection_action");

    probeReply.resolve({});
    await reconnect;
    await waitUntil(() => !crm.isDegraded());
    expect(card.isConnected).toBe(true);
    expect(card).not.toHaveAttribute("data-crm-offline-action");
});

test("An empty online journal does not inspect the board for overlays", async () => {
    let overlayLookups = 0;
    patchWithCleanup(CrmKanbanModel.prototype, {
        _getCrmOverlayRoot() {
            overlayLookups++;
            return super._getCrmOverlayRoot(...arguments);
        },
    });
    const view = await mountBoard();
    const { model } = findComponent(view, (component) => component.model instanceof CrmKanbanModel);
    expect(model.root.records).toHaveLength(2);
    expect(getService("crm_offline").state.entries).toHaveLength(0);
    await model.refreshCrmOverlays();
    expect(overlayLookups).toBe(0);
    await model.refreshCrmOverlays({ queuedMove: true });
    expect(overlayLookups).toBeGreaterThan(0);
});

test("View buttons read the CRM record only while their offline marker is needed", async () => {
    const degraded = signal(false);
    const record = { resModel: "crm.lead", context: {} };
    let recordLookups = 0;
    const crmFormController = {
        model: {
            get root() {
                recordLookups++;
                return record;
            },
        },
        crmHeaderMarker: () => ({ available: "won" }),
    };
    class FormButton extends Component {
        static components = { ViewButton };
        static template = xml`<ViewButton attrs="{}" clickParams="{name: 'action_set_won', type: 'object'}" record="this.record" string="'Won'"/>`;
        record = record;
        setup() {
            provideViewButtonHandler(() => expect.step("Executed the button"));
        }
    }
    await mountWithCleanup(FormButton, {
        componentEnv: { crmOffline: { isDegraded: degraded }, crmFormController },
    });
    const button = "button[name='action_set_won']";
    expect(button).not.toHaveAttribute("data-available-offline");
    expect(recordLookups).toBe(0);
    degraded.set(true);
    await waitFor(`${button}[data-available-offline='won']`);
    expect(button).toHaveAttribute("data-available-offline", "won");
    expect(recordLookups).toBe(1);
});

for (const release of ["idle", "saved read", "invalidated scope", "newer response"]) {
    test(`Root choice writes batch by relation until ${release}`, async () => {
        await mountBoard();
        const offline = getService(OfflinePlugin);
        const owner = { db: "crm", uid: 2, epoch: "crm-choices" };
        const capture = { owner, db: owner.db, uid: owner.uid, companies: [1], generation: 0 };
        const scope = { owner, generation: 0, table: "partner-choices", model: "res.partner" };
        const choices = [
            { id: 1, display_name: "Previous label" },
            { id: 1, display_name: "Current label" },
            { id: 2, display_name: "Another partner" },
            { id: 3, display_name: "Not authorized for capture" },
        ];
        const latest = { id: 1, display_name: "Edited label" };
        const authorized = [...choices.slice(0, 3), latest];
        const scheduled = new Map();
        let nextIdle = 0;
        patchWithCleanup(browser, {
            requestIdleCallback(callback) {
                scheduled.set(++nextIdle, callback);
                return nextIdle;
            },
            cancelIdleCallback(id) {
                scheduled.delete(id);
            },
        });
        const generation = offline._readGeneration;
        const writes = [];
        patchWithCleanup(offline, {
            _ownerBackedReads: true,
            _choiceResults: new WeakMap(authorized.map((choice) => [choice, capture])),
            _readTable: () => scope.table,
            _matchesReadScope: () => offline._readGeneration === generation && !offline._destroyed,
            _isReadScopeCurrent: () => offline._readGeneration === generation,
            _getReadCrypto: () => ({}),
            async _writeMany2X(writeScope, rows) {
                writes.push({ scope: writeScope, rows });
            },
        });
        offline.batchMany2XSearch(() => {
            for (const choice of choices) {
                void offline.cacheMany2XSearch("res.partner", [choice]);
            }
        });
        expect(writes).toHaveLength(0);
        expect(scheduled.size).toBe(1);
        const batch = { scope, rows: choices.slice(1, 3) };
        if (release === "newer response") {
            await offline.cacheMany2XSearch("res.partner", [latest]);
            expect(scheduled.size).toBe(0);
            expect(writes).toEqual([batch, { scope, rows: [latest] }]);
            return;
        }
        if (release === "saved read") {
            await offline._readMany2X(scope, () => {
                expect(writes).toHaveLength(1);
                return [];
            });
            expect(scheduled.size).toBe(0);
        } else if (release === "invalidated scope") {
            offline.retireSavedReadState();
            expect(scheduled.size).toBe(0);
        } else {
            const [id, callback] = scheduled.entries().next().value;
            scheduled.delete(id);
            callback();
        }
        await waitUntil(() => !offline._many2XWrites.has(offline._many2XWriteKey(scope)));
        expect(writes).toEqual(release === "invalidated scope" ? [] : [batch]);
    });
}

for (const pending of [false, true]) {
    test(`The desktop drag guard does not subscribe to ${
        pending ? "pending" : "ordinary"
    } card data`, async () => {
        const record = { id: "datapoint_1" };
        const placeholder = { id: "local_create", crmPlaceholder: "local_create" };
        const root = proxy({
            records: [record, placeholder],
            model: {
                crmOffline: {
                    isPhoneOrApp: () => false,
                    isDegraded: () => false,
                    pendingCreate: () => false,
                },
                orm: {},
                notification: { add: () => expect.step("refused") },
            },
        });
        patchWithCleanup(RelationalModel.DynamicGroupList.prototype, {
            _moveRecords(ids) {
                expect.step(ids);
            },
        });
        const ids = [pending ? placeholder.id : record.id];
        let move;
        const stop = effect(() => {
            move = CrmKanbanDynamicGroupList.prototype._moveRecords.call(root, ids, null, "target");
        });
        try {
            await move;
            root.records.unshift({ id: "datapoint_2" });
            expect.verifySteps(pending ? ["refused"] : [ids]);
        } finally {
            stop();
        }
    });
}

test("A kanban snapshot samples the extent and IDs without subscribing to them", () => {
    const groups = [
        {
            value: 1,
            groupByField: { type: "many2one" },
            count: 3,
            records: [{ resId: 2 }, { resId: 3 }],
            list: { offset: 1, limit: 2 },
            isFolded: false,
        },
    ];
    const root = proxy({
        groups,
        config: { domain: [], groupBy: ["stage_id"], orderBy: [], context: {} },
        offset: 0,
        limit: 2,
        get records() {
            return this.groups.flatMap(({ records }) => records);
        },
    });
    const model = CrmKanbanModel.prototype;
    const snapshot = () => model._snapshotCrmPipeline(root, { openingInfo: {} });
    let captures = 0;
    const stop = effect(() => {
        snapshot();
        captures++;
    });
    try {
        const before = snapshot();
        root.groups[0].records.push({ resId: 4 });
        root.groups[0].list.limit = 3;
        expect(captures).toBe(1);
        expect(before.leadIds).toEqual([2, 3]);
        expect(before.extent.columns[0]).toMatchObject({ loadedCount: 2, offset: 1, limit: 2 });
        const after = snapshot();
        expect(after.leadIds).toEqual([2, 3, 4]);
        expect(after.extent.columns[0]).toMatchObject({ loadedCount: 3, offset: 1, limit: 3 });
    } finally {
        stop();
    }
});
