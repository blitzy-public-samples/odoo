import { computed, effect, markRaw, onMounted, onPatched, onWillDestroy, onWillUnmount, proxy, useListener } from "@odoo/owl";
import { makeCrmKeyedOrm } from "@crm/offline/crm_keyed_orm";
import { CRM_OFFLINE_ACTIONS as A } from "@crm/offline/crm_offline_capabilities";
import { CrmOfflineHelper } from "@crm/offline/crm_offline_helper";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { CrmControlPanel, withCrmPreloadedViewId } from "@crm/views/crm_control_panel";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { ConnectionLostError } from "@web/core/network/rpc";
import { registry } from "@web/core/registry";
import { listView } from "@web/views/list/list_view";
import { LeadGenerationDropdown } from "../../components/lead_generation_dropdown/lead_generation_dropdown";

const retiredLoad = Symbol("retired CRM list load");

const BaseModel = listView.Model;

function withReadonlyList(List) {
    return class extends List {
        async enterEditMode(record) {
            if (!this.model.allowListWrite()) {
                return false;
            }
            return (await super.enterEditMode(record)) && !this.model.listReadonly();
        }

        _multiSave(...args) {
            return this.model.allowListWrite() ? super._multiSave(...args) : false;
        }

        _saveRecords(...args) {
            return this.model.allowListWrite() ? super._saveRecords(...args) : false;
        }

        _deleteRecords(...args) {
            return this.model.allowListWrite() ? super._deleteRecords(...args) : false;
        }

        _duplicateRecords(...args) {
            return this.model.allowListWrite() ? super._duplicateRecords(...args) : false;
        }

        _toggleArchive(...args) {
            return this.model.allowListWrite() ? super._toggleArchive(...args) : false;
        }

        toggleArchiveWithConfirmation(...args) {
            return this.model.allowListWrite() ? super.toggleArchiveWithConfirmation(...args) : false;
        }

        canResequence() {
            return !this.model.listReadonly() && super.canResequence();
        }

        selectDomain(value) {
            return !value || !this.model.listReadonly() ? super.selectDomain(value) : false;
        }

        async leaveEditMode({ discard } = {}) {
            if (!discard && this.editedRecord && this.model.listReadonly()) {
                return false;
            }
            return super.leaveEditMode(...arguments);
        }

        _selectDomain(value) {
            if (!value || !this.model.listReadonly()) {
                return super._selectDomain(value);
            }
            return false;
        }
    };
}

class CrmListModel extends BaseModel {
    static DynamicGroupList = withReadonlyList(BaseModel.DynamicGroupList);

    static DynamicRecordList = class extends withReadonlyList(BaseModel.DynamicRecordList) {
        addNewRecord(atFirstPosition = false) {
            if (!this.model.crmOffline) {
                return super.addNewRecord(atFirstPosition);
            }
            return this.model.mutex.exec(async () => {
                if (!this.model.allowListWrite()) {
                    return false;
                }
                if (this.model.useSampleModel) {
                    this._setData({ records: [], length: 0 });
                    this.model.useSampleModel = false;
                }
                try {
                    return await this._addNewRecord(atFirstPosition);
                } catch (error) {
                    if (error !== retiredLoad) {
                        throw error;
                    }
                    return false;
                }
            });
        }

        fetchCount() {
            return this.model.listReadonly() ? this.count : super.fetchCount();
        }
    };

    static Group = class extends BaseModel.Group {
        addNewRecord(...args) {
            return this.model.allowListWrite() ? super.addNewRecord(...args) : false;
        }

        _deleteRecords(...args) {
            return this.model.allowListWrite() ? super._deleteRecords(...args) : false;
        }
    };

    static Record = class extends BaseModel.Record {
        async save(...args) {
            return this.model.allowListWrite() ? super.save(...args) : false;
        }

        _switchMode(mode) {
            return mode !== "edit" || this.model.allowListWrite() ? super._switchMode(mode) : false;
        }

        async setInvalidField(fieldName) {
            return this.model.allowListWrite() ? super.setInvalidField(fieldName) : false;
        }

        _save(...args) {
            return this.model.allowListWrite() ? super._save(...args) : false;
        }

        _update(...args) {
            return this.model.allowListWrite() ? super._update(...args) : false;
        }

        _toggleArchive(...args) {
            return this.model.allowListWrite() ? super._toggleArchive(...args) : false;
        }

        delete() {
            return this.model.allowListWrite() ? super.delete() : false;
        }

        urgentSave() {
            const { crmOffline } = this.model;
            const owner = crmOffline?.owner;
            if (!this.model.allowListWrite() ||
                (owner && localStorage.getItem(`crm_offline_busy:${owner.db}:${owner.uid}`) !== null)) {
                crmOffline.announce("change_not_saved");
                return false;
            }
            return super.urgentSave();
        }
    };

    setup(params) {
        super.setup(...arguments);
        const { crmOffline } = this.env;
        if (!crmOffline || this.config.resModel !== "crm.lead") {
            return;
        }
        this.crmOffline = crmOffline;
        this.crmIsAlive = params.isAlive ?? (() => true);
        this.orm = makeCrmKeyedOrm(this.orm, this, { crmOffline, list: true });
        this.rootLoads = new WeakMap();
        this.readState = proxy({ load: null, rendered: null });
        const ready = this.isReady;
        this.isReady = Object.assign(computed(() => ready() && !this.hideList()), { set: ready.set });
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATED", () => {
            const token = this.crmLoad;
            if (token && (!this.isCurrentLoad(token) || token.withheld || token.reason)) {
                this.reloadCurrentList(token);
            }
        });
        let { readRevision } = crmOffline.state;
        let degraded = crmOffline.isDegraded();
        onWillDestroy(effect(() => {
            const nextRevision = crmOffline.state.readRevision;
            const nextDegraded = crmOffline.isDegraded();
            if (nextRevision !== readRevision || (nextDegraded && !degraded)) {
                queueMicrotask(() => {
                    const token = this.crmLoad;
                    if (token && (nextRevision !== token.readRevision ||
                        (token === this.crmRendered?.token &&
                            this.crmRendered.source?.source === "network"))) {
                        this.reloadCurrentList(token);
                    }
                });
            }
            readRevision = nextRevision;
            degraded = nextDegraded;
        }));
    }

    get crmLoad() {
        return this.readState?.load;
    }

    get crmRendered() {
        return this.readState?.rendered;
    }

    reloadCurrentList(token) {
        void this.mutex.exec(async () => {
            if (this.crmIsAlive() && token === this.crmLoad) {
                await this.load(token.searchParams);
                if (this.crmIsAlive()) {
                    this.notify();
                }
            }
        });
    }

    listReadonly() {
        return Boolean(this.crmOffline?.isDegraded() ||
            (this.crmOffline?.owner && !this.crmOffline.ownerActive));
    }

    allowListWrite() {
        if (!this.listReadonly()) {
            return true;
        }
        this.crmOffline.announce(this.crmOffline.getCapability(A.LIST_WRITE).reason);
        return false;
    }

    async _loadNewRecord(...args) {
        if (!this.allowListWrite()) {
            throw retiredLoad;
        }
        const result = await super._loadNewRecord(...args);
        if (!this.allowListWrite()) {
            throw retiredLoad;
        }
        return result;
    }

    isCurrentLoad(token) {
        const crm = this.crmOffline;
        return Boolean(token && this.crmLoad === token && this.crmIsAlive() &&
            (crm.isLoadCurrent(token) || (!crm.owner && !crm.isDegraded())));
    }

    mayPublish(token) {
        const crm = this.crmOffline;
        return this.isCurrentLoad(token) && !token.withheld && !crm.state.checking &&
            !crm.state.awaitingScope && !crm.revokedSelection;
    }

    hideList() {
        const crm = this.crmOffline;
        const rendered = this.crmRendered;
        if (!crm.isDegraded() && !crm.state.checking && !crm.state.awaitingScope &&
            !crm.revokedSelection && (!crm.owner || crm.ownerActive) &&
            (!rendered || rendered.token.generation === crm.generation)) {
            return false;
        }
        return !rendered || !crm.canUseSavedData() || !this.isCurrentLoad(rendered.token);
    }

    helperReason() {
        if (!this.crmOffline || !this.hideList() || !this.crmLoad) {
            return;
        }
        return this.crmLoad.reason || "held_read";
    }

    _getCacheParams(config, rootLoadProm) {
        const cache = super._getCacheParams(config, rootLoadProm);
        if (!this.crmOffline || this.orm.isSample || !config.isRoot || config.isMonoRecord) {
            return cache;
        }
        const crm = this.crmOffline;
        const token = crm.beginLoad("view");
        token.firstLoad = !this.isReady();
        token.readRevision = crm.state.readRevision;
        token.withheld = crm.state.awaitingScope || crm.state.checking || crm.revokedSelection;
        this.rootLoads.set(config, token);
        this.readState.load = token;
        return cache && {
            ...cache,
            ...((crm.state.awaitingScope || crm.state.checking || crm.revokedSelection) && { noCache: true }),
            callback: (result, changed, attempt) =>
                this.refreshRoot(config, rootLoadProm, token, result, changed, attempt),
        };
    }

    async refreshRoot(config, rootLoadProm, token, result, changed, attempt) {
        const current = () => this.mayPublish(token) && token.attempt === attempt;
        if (!current()) {
            return;
        }
        const { root, loadId } = await rootLoadProm;
        if (!current() || loadId !== root.config.loadId ||
            (root.id !== this.root.id && !this.useSampleModel)) {
            return;
        }
        if (changed) {
            let data = result;
            if (root.config.groupBy.length) {
                const target = this.root.config;
                const refreshConfig = {
                    ...target,
                    fields: { ...target.fields },
                    activeFields: { ...target.activeFields },
                    groups: {},
                };
                if (root.id === this.root.id && !token.firstLoad) {
                    refreshConfig.groups = copyGroups(target.groups);
                }
                data = await this._postprocessReadGroup(refreshConfig, result);
                if (!current() || loadId !== root.config.loadId) {
                    return;
                }
                const { groups, fields, activeFields } = refreshConfig;
                Object.assign(target, { groups, fields, activeFields });
            }
            this.useSampleModel = false;
            this.root._setData(data);
            this.hooks.onRootUpdated(this.root);
        }
        this._setAvailableOffline(config, result);
        this._cacheMany2X(config, result);
        this.publishRoot(token, attempt.network);
    }

    publishRoot(token, source = token?.attempt?.initial) {
        if (!this.mayPublish(token) || this.useSampleModel || token.reason) {
            return;
        }
        if (this.crmRendered?.token === token && this.crmRendered.source?.source === "network" &&
            source?.source !== "network") {
            return;
        }
        if (source) {
            this.crmOffline.cacheOptions(token).onSource(source);
        }
        this.readState.rendered = markRaw({ token, root: this.root, source });
        this.notify();
    }

    async load(params) {
        if (!this.crmOffline || this.orm.isSample) {
            return super.load(...arguments);
        }
        const load = super.load(...arguments);
        const token = this.crmLoad;
        if (token) {
            token.searchParams = params;
        }
        try {
            await load;
        } catch (error) {
            if (error !== retiredLoad) {
                throw error;
            }
            this.notify();
            return;
        }
        this.publishRoot(token);
    }

    hasData() {
        return this.crmOffline?.isDegraded() || this.crmLoad?.reason ||
            (this.crmOffline && this.hideList()) || super.hasData();
    }

    _createRoot(config, data) {
        const token = this.rootLoads?.get(config);
        if (token && !this.mayPublish(token)) {
            throw retiredLoad;
        }
        return super._createRoot(config, data);
    }

    async _updateConfig(config, patch, options) {
        if (!this.crmOffline || this.orm.isSample || options?.reload === false) {
            return super._updateConfig(...arguments);
        }
        if (this.crmOffline.isDegraded()) {
            return false;
        }
        const update = super._updateConfig(...arguments);
        const token = this.crmLoad;
        try {
            await update;
        } catch (error) {
            if (error !== retiredLoad) {
                throw error;
            }
            this.notify();
            return false;
        }
        if (config.isRoot) {
            this.publishRoot(token);
        }
    }

    async _loadData(config, cache) {
        const token = this.rootLoads?.get(config);
        if (!token || this.orm.isSample) {
            return super._loadData(...arguments);
        }
        const crm = this.crmOffline;
        if (!token.attempt) {
            if (crm.isDegraded() && !this.restoreSavedExtent(config)) {
                token.reason = "missing_pipeline";
                throw retiredLoad;
            }
        } else if (token.emptyPage && crm.isDegraded()) {
            config.offset = token.emptyPage.offset;
            return token.emptyPage.result;
        }
        const attempt = { startedAt: Date.now() };
        token.attempt = attempt;
        const options = cache && {
            ...cache,
            ignoreOfflineRefreshError: true,
            ...(crm.canUseSavedData() && { noCache: false }),
            onSource: (info) => {
                if (this.isCurrentLoad(token) && token.attempt === attempt) {
                    attempt.initial ??= info;
                    if (info.source === "network") {
                        attempt.network = info;
                    }
                }
            },
            callback: (result, changed) => cache.callback(result, changed, attempt),
        };
        let data;
        try {
            data = await super._loadData(config, options);
        } catch (error) {
            if (!(error instanceof ConnectionLostError) || !crm.isDegraded()) {
                throw error;
            }
            token.reason = "missing_pipeline";
            throw retiredLoad;
        }
        if (!this.mayPublish(token)) {
            throw retiredLoad;
        }
        const latest = token.attempt;
        latest.initial ??= { source: "network", savedAt: latest.startedAt };
        if (latest.initial.source !== "network" && crm.isDegraded() &&
            !this.matchesSavedExtent(config)) {
            token.reason = "missing_pipeline";
            throw retiredLoad;
        }
        return data;
    }

    async _loadUngroupedList(config, cache) {
        const result = await super._loadUngroupedList(...arguments);
        const token = this.rootLoads?.get(config);
        if (token && config.offset && !result.records.length && this.crmOffline.isDegraded()) {
            token.emptyPage = { offset: config.offset, result };
        }
        return result;
    }

    async _postprocessReadGroup(config, data) {
        const token = this.rootLoads?.get(config);
        if (!token) {
            return super._postprocessReadGroup(config, data);
        }
        if (!this.mayPublish(token)) {
            throw retiredLoad;
        }
        const nextConfig = {
            ...config,
            fields: { ...config.fields },
            activeFields: { ...config.activeFields },
            groups: copyGroups(config.groups),
        };
        const result = await super._postprocessReadGroup(nextConfig, data);
        if (!this.mayPublish(token)) {
            throw retiredLoad;
        }
        Object.assign(config, nextConfig);
        return result;
    }

    savedPipeline() {
        if (!this.crmOffline.canUseSavedData()) {
            return;
        }
        const pipeline = this.env.searchModel?.getSavedPipeline?.();
        if (pipeline?.viewType === "list" && pipeline.actionId === this.env.config.actionId) {
            return pipeline;
        }
    }

    matchesSavedExtent(config) {
        const saved = this.savedPipeline();
        return saved?.extent && saved.extent.limit === config.limit &&
            saved.extent.offset === config.offset && ["domain", "groupBy", "orderBy"].every((key) =>
                JSON.stringify(saved[key]) === JSON.stringify(config[key])
            );
    }

    restoreSavedExtent(config) {
        const pipeline = this.savedPipeline();
        if (!pipeline?.extent) {
            return false;
        }
        Object.assign(config, pipeline.extent, {
            domain: pipeline.domain,
            groupBy: pipeline.groupBy,
            orderBy: pipeline.orderBy,
        });
        return true;
    }
}

function copyGroups(groups) {
    return Object.fromEntries(Object.entries(groups || {}).map(([key, group]) => [
        key,
        { ...group, list: { ...group.list, groups: copyGroups(group.list.groups) } },
    ]));
}

const BaseController = listView.Controller;
const baseComponents = BaseController.components;

class CrmListOfflineHelper extends CrmOfflineHelper {
    constructor(node) {
        // The inherited list fallback is mounted without props.
        const props = node.props;
        const defaults = { token: {} };
        node.props = defaults;
        try {
            super(node);
        } finally {
            node.props = props;
        }
        node.defaultProps = defaults;
        const { model, config } = this.env;
        this.props = {
            get token() {
                return model.crmLoad;
            },
            get reason() {
                return model.helperReason();
            },
            onBack: () => config.historyBack(),
        };
    }
}

class CrmListSavedSearch extends CrmListOfflineHelper {
    offlineAction = A.SEARCH;

    get message() {
        const { model } = this.env;
        return model.isReady() && model.crmLoad && this.isCurrent(model.crmLoad)
            ? getCrmOfflineReason("search_unavailable")
            : "";
    }

    get alternatives() {
        return this.message && this.env.crmOffline.canUseSavedData() ? this.savedChoices() : [];
    }

    setup() {
        delete this.props.onBack;
    }
}

class CrmListMultiRecordButton extends baseComponents.MultiRecordViewButton {
    onClick(...args) {
        return this.props.list.model.allowListWrite() ? super.onClick(...args) : false;
    }
}

class CrmListController extends BaseController {
    static components = {
        ...baseComponents,
        MultiRecordViewButton: CrmListMultiRecordButton,
        OfflineActionHelper: CrmListOfflineHelper,
        OfflineSearchBar: CrmListSavedSearch,
        LeadGenerationDropdown,
    };

    setup() {
        super.setup();
        const { crmOffline } = this.model;
        if (!crmOffline) {
            return;
        }
        const OfflineToggler = this.searchBarToggler.offlineComponent;
        this.searchBarToggler.offlineComponent = class extends OfflineToggler {
            static template = "web.BlankComponent";
        };
        let release;
        onMounted(() => {
            release = crmOffline.setViewContext({
                controlFacts: (action, { target }) => this.crmControlFacts(action, target),
            });
            this.afterListRender();
        });
        onPatched(() => this.afterListRender());
        onWillUnmount(() => release?.());
    }

    get editable() {
        return this.model?.listReadonly() ? false : this.listEditable;
    }

    set editable(value) {
        this.listEditable = value;
    }

    get isNewButtonAvailableOffline() {
        return !this.model.listReadonly() && super.isNewButtonAvailableOffline;
    }

    get actionMenuProps() {
        const props = super.actionMenuProps;
        return {
            ...props,
            shouldExecuteAction: (...args) =>
                this.model.allowListWrite() && (props.shouldExecuteAction?.(...args) ?? true),
        };
    }

    getStaticActionMenuItems() {
        const items = super.getStaticActionMenuItems();
        if (this.model.listReadonly()) {
            for (const key of ["archive", "unarchive", "delete"]) {
                items[key].availableOffline = false;
            }
        }
        return items;
    }

    async createRecord(...args) {
        if (!this.model.allowListWrite()) {
            return false;
        }
        if (!this.model.isReady() && !this.model.config.groupBy.length && this.editable) {
            await this.model.whenReady.promise;
            if (!this.model.allowListWrite()) {
                return false;
            }
        }
        return super.createRecord(...args);
    }

    onClickSave() {
        return this.model.allowListWrite() ? super.onClickSave() : false;
    }

    onDeleteSelectedRecords() {
        return this.model.allowListWrite() ? super.onDeleteSelectedRecords() : false;
    }

    onSelectionChanged() {
        if (!this.model.listReadonly()) {
            return super.onSelectionChanged();
        }
    }

    onPageChange() {
        if (this.model.isReady() && !this.model.listReadonly()) {
            return super.onPageChange();
        }
    }

    beforeExecuteActionButton(clickParams) {
        return clickParams.special === "cancel" || this.model.allowListWrite()
            ? super.beforeExecuteActionButton(clickParams)
            : false;
    }

    onWillSaveRecord(...args) {
        return this.model.allowListWrite() ? super.onWillSaveRecord(...args) : false;
    }

    onWillSaveMulti(...args) {
        return this.model.allowListWrite() ? super.onWillSaveMulti(...args) : false;
    }

    async onAskMultiSaveConfirmation(...args) {
        if (!this.model.allowListWrite()) {
            return false;
        }
        const confirmed = await super.onAskMultiSaveConfirmation(...args);
        return confirmed && this.model.allowListWrite();
    }

    async openRecord(record, options) {
        if (!this.model.listReadonly()) {
            return super.openRecord(...arguments);
        }
        const { crmOffline, root } = this.model;
        if (!this.model.isReady() || this.model.useSampleModel ||
            !root.records.some((row) => row.id === record.id) ||
            !crmOffline.canUseSavedData() || !crmOffline.state.leadIds.has(record.resId) ||
            crmOffline.isLeadRevoked(record.resId)) {
            crmOffline.announce("not_saved");
            return false;
        }
        const activeIds = root.records.map(({ resId }) => resId);
        this.props.selectRecord(record.resId, { ...options, activeIds });
    }

    crmControlFacts(action, target) {
        if (action !== A.LEAD || !this.model.isReady() || this.model.useSampleModel ||
            !this.rootRef()?.contains(target)) {
            return;
        }
        const rowId = target.closest(".o_data_row[data-id]")?.dataset.id;
        const record = rowId && this.model.root.records.find(({ id }) => id === rowId);
        return record && { leadId: record.resId };
    }

    afterListRender() {
        const { crmOffline, crmRendered } = this.model;
        const discard = this.rootRef()?.querySelector(".o_list_button_discard");
        if (discard && crmOffline.isDegraded()) {
            discard.dataset.crmOfflineAction = A.RECOVERY;
            discard.setAttribute("data-available-offline", "");
        } else if (discard?.dataset.crmOfflineAction === A.RECOVERY) {
            delete discard.dataset.crmOfflineAction;
            discard.removeAttribute("data-available-offline");
        }
        const root = crmRendered?.root;
        if (!this.model.isReady() || !root || this.lastCapture === crmRendered ||
            (this.model.useSampleModel ? root.count !== 0 : root.id !== this.model.root.id) ||
            crmRendered.source?.source !== "network" || !crmOffline.canCapture() ||
            !this.model.mayPublish(crmRendered.token)) {
            return;
        }
        this.lastCapture = crmRendered;
        void this.env.searchModel.recordPipelineRender({
            extent: { limit: root.limit, offset: root.offset },
            leadIds: root.records.map(({ resId }) => resId),
            orderBy: root.orderBy,
            savedAt: crmRendered.source.savedAt,
        }, crmRendered.token);
    }
}

export const crmListView = {
    ...listView,
    props: withCrmPreloadedViewId(listView.props),
    Model: CrmListModel,
    Controller: CrmListController,
    ControlPanel: CrmControlPanel,
    SearchModel: CrmSearchModel,
    buttonTemplate: "crm.List.Buttons",
};

registry.category("views").add("crm_list", crmListView);
