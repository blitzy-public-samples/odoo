import {
    computed,
    effect,
    markRaw,
    onMounted,
    onPatched,
    onWillDestroy,
    onWillUnmount,
    proxy,
    signal,
    toRaw,
    untrack,
    useEffect,
    useListener,
} from "@odoo/owl";
import { makeCrmKeyedOrm } from "@crm/offline/crm_keyed_orm";
import { openCrmBootPipelineLead } from "@crm/offline/crm_offline_boot_check";
import { CRM_OFFLINE_ACTIONS as A } from "@crm/offline/crm_offline_capabilities";
import {
    cacheCrmMany2XChoices,
    canPreviewCrmPipeline,
    CrmOfflineHelper,
    crmPipelineReadErrorPolicy,
    getCrmPipelineRefresh,
    handleCrmPipelineRefreshError,
    isCrmReadRetired,
    useCrmReadPresentation,
} from "@crm/offline/crm_offline_helper";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { CrmControlPanel, withCrmPreloadedViewId } from "@crm/views/crm_control_panel";
import { CrmSearchBar, CrmSearchRefusal } from "@crm/views/crm_kanban/crm_kanban_view";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { router } from "@web/core/browser/router";
import { getActiveHotkey } from "@web/core/hotkeys/hotkey_utils";
import { ConnectionLostError } from "@web/core/network/rpc";
import { rpcWithReadScope } from "@web/core/network/rpc_cache";
import { markKeyedRevalidationRequest } from "@web/core/offline/offline_plugin";
import { offlineBusyKey } from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { deepCopy } from "@web/core/utils/objects";
import { listView } from "@web/views/list/list_view";
import { LeadGenerationDropdown } from "../../components/lead_generation_dropdown/lead_generation_dropdown";

const PIPELINE = "crm.crm_lead_action_pipeline";
const retiredLoad = Symbol("retired CRM list load");
const listRootUpdate = Symbol("CRM list root update");
const listReadMethods = new Set(["web_search_read", "web_read_group"]);
const listReadAttempts = new WeakMap();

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
            return this.model.allowListWrite()
                ? super.toggleArchiveWithConfirmation(...args)
                : false;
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
            if (
                !this.model.allowListWrite() ||
                (owner && localStorage.getItem(offlineBusyKey(owner)) !== null)
            ) {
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
        this.crmPresentRead = useCrmReadPresentation(crmOffline);
        const model = this;
        const orm = makeCrmKeyedOrm(this.orm, this, { crmOffline, list: true });
        this.orm = Object.assign(Object.create(orm), {
            rpc(url, params, settings) {
                const attempt = listReadAttempts.get(settings?.cache);
                const uncachedRevalidation =
                    !settings?.cache &&
                    model.crmLoad?.pending &&
                    model.crmLoad.revalidating &&
                    listReadMethods.has(params.method);
                const revalidating = attempt?.revalidating || uncachedRevalidation;
                const send = (url, params, settings) =>
                    orm.rpc(
                        url,
                        revalidating ? markKeyedRevalidationRequest(params) : params,
                        settings
                    );
                const read = attempt
                    ? rpcWithReadScope(send, url, params, settings, attempt.isCurrentRead)
                    : send(url, params, settings);
                if (attempt) {
                    attempt.refresh = getCrmPipelineRefresh(url, params)?.then(
                        ({ error, result, savedAt }) => {
                            const confirmed = !error && attempt.isCurrentRead();
                            if (confirmed) {
                                attempt.network ??= { source: "network", savedAt };
                            }
                            attempt.confirmed.resolve(confirmed ? result : undefined);
                            return confirmed;
                        }
                    );
                }
                return read;
            },
        });
        this.rootLoads = new WeakMap();
        this.readState = proxy({ load: null, rendered: null });
        const ready = this.isReady;
        this.isReady = Object.assign(
            computed(() => ready() && !this.hideList()),
            { set: ready.set }
        );
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATED", async () => {
            const token = this.crmLoad;
            if (token?.held()) {
                await token.completion;
            }
            if (token && (!this.isCurrentLoad(token) || token.reason)) {
                void this.reloadCurrentList(token, { revalidated: true });
            }
        });
        this.listSettlement = signal(null);
        useListener(this.env.bus, "CRM_OFFLINE:LEADS_SETTLED", ({ detail }) => {
            if (!detail.appliedOnFirstAttempt) {
                this.queueListSettlement(detail.ids);
            }
        });
        onWillDestroy(
            effect(() => {
                const settlement = this.listSettlement();
                if (
                    settlement &&
                    (!this.isListSettlementCurrent(settlement) ||
                        !this.hasListDraft(settlement.root))
                ) {
                    untrack(() => void this.flushListSettlement(settlement));
                }
            })
        );
        let { readRevision } = crmOffline.state;
        let degraded = crmOffline.isDegraded();
        onWillDestroy(
            effect(() => {
                const nextRevision = crmOffline.state.readRevision;
                const nextDegraded = crmOffline.isDegraded();
                if (nextRevision !== readRevision || nextDegraded !== degraded) {
                    const shouldReload = nextRevision !== readRevision || nextDegraded;
                    queueMicrotask(() => {
                        if (!this.crmIsAlive()) {
                            return;
                        }
                        this.notify();
                        const token = this.crmLoad;
                        if (
                            shouldReload &&
                            token &&
                            (nextRevision !== token.readRevision ||
                                (token === this.crmRendered?.token &&
                                    this.crmRendered.source?.source === "network"))
                        ) {
                            void this.reloadCurrentList(token);
                        }
                    });
                }
                readRevision = nextRevision;
                degraded = nextDegraded;
            })
        );
    }

    get crmLoad() {
        return this.readState?.load;
    }

    get crmRendered() {
        return this.readState?.rendered;
    }

    async reloadCurrentList(token, { revalidated = false } = {}) {
        if (token.held()) {
            await token.completion;
        }
        await token.attempt?.refresh;
        return this.mutex.exec(async () => {
            const crm = this.crmOffline;
            if (
                !this.crmIsAlive() ||
                token !== this.crmLoad ||
                crm.checkingPipelineScope ||
                crm.revokedSelection ||
                (crm.owner && !crm.ownerActive) ||
                (revalidated && this.isCurrentLoad(token) && !token.reason)
            ) {
                return;
            }
            const update = token.rootUpdate;
            if (update) {
                if (
                    update.options?.settlement ||
                    !revalidated ||
                    !this.canResumeUpdate(update) ||
                    !this.isUpdateTarget(update)
                ) {
                    return;
                }
                await this.updateListRoot(this.root.config, update.patch, update.options, token);
            } else {
                this.crmReloadingList = { token, revalidated };
                await this.load(token.searchParams);
            }
            if (this.crmIsAlive()) {
                this.notify();
            }
        });
    }

    hasListDraft(root) {
        return root.records.some((record) => record.isInEdition || record.dirty);
    }

    isListSettlementCurrent({ root, token, generation, scope }) {
        const crm = this.crmOffline;
        return (
            root === this.root &&
            generation === crm.generation &&
            scope === crm.savedPipelineScope() &&
            this.mayPublish(token) &&
            !this.listReadonly() &&
            !this.useSampleModel
        );
    }

    queueListSettlement(ids) {
        const { root, crmLoad: token, crmOffline } = this;
        const scope = crmOffline.savedPipelineScope();
        const { generation } = crmOffline;
        if (!this.isReady() || !this.isListSettlementCurrent({ root, token, generation, scope })) {
            return;
        }
        const visibleIds = root.records.map(({ resId }) => resId).filter((id) => ids.includes(id));
        if (!visibleIds.length) {
            return;
        }
        let settlement = this.listSettlement();
        if (!settlement || !this.isListSettlementCurrent(settlement)) {
            settlement = { root, token, generation, scope, ids: new Set(), running: false };
            this.listSettlement.set(settlement);
        }
        visibleIds.forEach((id) => settlement.ids.add(id));
        void this.flushListSettlement(settlement);
    }

    async flushListSettlement(settlement) {
        if (settlement !== this.listSettlement()) {
            return;
        }
        if (!this.isListSettlementCurrent(settlement)) {
            this.listSettlement.set(null);
            return;
        }
        const { root, token, ids } = settlement;
        if (settlement.running || this.hasListDraft(root)) {
            return;
        }
        settlement.running = true;
        try {
            if (token.pending) {
                await token.completion;
            }
            await this.mutex.exec(async () => {
                if (!this.isListSettlementCurrent(settlement) || this.hasListDraft(root)) {
                    return;
                }
                const targets = new Set(ids);
                ids.clear();
                if (!root.records.some(({ resId }) => targets.has(resId))) {
                    return;
                }
                await this.updateListRoot(
                    root.config,
                    {},
                    {
                        settlement,
                        deferSettlement: () => targets.forEach((id) => ids.add(id)),
                        commit: (data) => {
                            const selected = new Set(
                                root.isDomainSelected
                                    ? []
                                    : root.selection.map(({ resId }) => resId)
                            );
                            root._setData(data);
                            for (const record of root.records) {
                                if (selected.has(record.resId)) {
                                    record._toggleSelection(true);
                                }
                            }
                            this.notify();
                        },
                    }
                );
            });
        } finally {
            settlement.running = false;
            if (settlement === this.listSettlement()) {
                if (!ids.size || !this.isListSettlementCurrent(settlement)) {
                    this.listSettlement.set(null);
                } else if (!this.hasListDraft(root)) {
                    void this.flushListSettlement(settlement);
                }
            }
        }
    }

    isUpdateTarget({ rootId, loadId }) {
        return this.root.id === rootId && this.root.config.loadId === loadId;
    }

    canResumeUpdate({ ownerEpoch, companies }) {
        const crm = this.crmOffline;
        return (
            !crm.isDegraded() &&
            !crm.checkingPipelineScope &&
            !crm.revokedSelection &&
            crm.checkedCompanies &&
            crm.isCurrent(crm.generation) &&
            ownerEpoch === crm.owner?.epoch &&
            companies.length === crm.companySelection.length &&
            companies.every((id, index) => id === crm.companySelection[index])
        );
    }

    listReadonly() {
        return Boolean(
            this.crmOffline?.isDegraded() ||
                (this.crmOffline?.owner && !this.crmOffline.ownerActive)
        );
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
        return Boolean(
            token &&
                this.crmLoad === token &&
                this.crmIsAlive() &&
                (crm.isLoadCurrent(token) ||
                    (!crm.owner &&
                        !crm.isDegraded() &&
                        token.generation === crm.generation &&
                        token.readRevision === crm.state.readRevision))
        );
    }

    mayPublish(token) {
        const crm = this.crmOffline;
        return (
            this.isCurrentLoad(token) &&
            !token.attempt?.denied &&
            !crm.checkingPipelineScope &&
            !crm.revokedSelection
        );
    }

    hideList() {
        const crm = this.crmOffline;
        const rendered = this.crmRendered;
        if (this.crmLoad?.held()) {
            return true;
        }
        if (
            !crm.isReadDegraded() &&
            !crm.state.checking &&
            !crm.state.awaitingScope &&
            !crm.revokedSelection &&
            (!crm.owner || crm.ownerActive) &&
            (!rendered ||
                (rendered.token.generation === crm.generation &&
                    rendered.token.readRevision === crm.state.readRevision))
        ) {
            return false;
        }
        return !rendered || !crm.canUseSavedData() || !this.isCurrentLoad(rendered.token);
    }

    get couldNotLoadRootOffline() {
        return this.crmOffline ? Boolean(this.helperReason()) : this.listConnectionLost;
    }

    set couldNotLoadRootOffline(value) {
        this.listConnectionLost = value;
    }

    helperReason() {
        const token = this.crmLoad;
        if (token && (token.held() || (this.crmOffline.isDegraded() && this.hideList()))) {
            return (!token.pending && this.isCurrentLoad(token) && token.reason) || "held_read";
        }
    }

    _getCacheParams(config, rootLoadProm) {
        const update = config[listRootUpdate];
        if (update) {
            delete config[listRootUpdate];
            if (
                !this.isUpdateTarget(update.request) ||
                update.previous !== this.crmLoad ||
                (update.retryOf
                    ? !this.canResumeUpdate(update.request)
                    : !this.mayPublish(update.previous))
            ) {
                throw retiredLoad;
            }
        }
        const cache = super._getCacheParams(config, rootLoadProm);
        if (!this.crmOffline || this.orm.isSample || !config.isRoot || config.isMonoRecord) {
            return cache;
        }
        const crm = this.crmOffline;
        const reload = this.crmReloadingList;
        const reloading =
            update?.retryOf ?? (reload?.token === this.crmLoad ? reload?.token : null);
        const token = crm.beginPipelineLoad(this.env.config);
        token.revalidating = Boolean(update?.retryOf || (reloading && reload?.revalidated));
        token.held = signal(Boolean(reloading?.held()));
        token.diskData = new Map();
        this.crmReloadingList = null;
        token.firstLoad = !this.isReady();
        token.checkedScope =
            crm.checkingPipelineScope ||
            Boolean(reloading && !crm.isDegraded()) ||
            Boolean(update?.request.options?.settlement);
        token.onlinePreview = canPreviewCrmPipeline(crm, token);
        this.rootLoads.set(config, token);
        const settlement = update?.request.options?.settlement;
        if (settlement) {
            settlement.token = token;
        }
        this.readState.load = token;
        if (update) {
            const { context, countLimit, domain, groupBy, limit, offset, orderBy } = config;
            Object.assign(
                update.request.patch,
                deepCopy({ context, countLimit, domain, groupBy, limit, offset, orderBy })
            );
            token.rootUpdate = update.request;
            token.pending = true;
            update.issue(token);
        }
        return (
            cache && {
                ...cache,
                ...((token.held() || token.checkedScope || crm.requiresNetworkRead()) && {
                    noCache: true,
                }),
                onDiskRead: (reference) => token.diskData.set("root", reference),
                callback: (result, changed, attempt) =>
                    this.refreshRoot(config, rootLoadProm, token, result, changed, attempt),
            }
        );
    }

    _cacheMany2X(config, data) {
        cacheCrmMany2XChoices(this.crmOffline, this.offlinePlugin, () =>
            super._cacheMany2X(config, data)
        );
    }

    async refreshRoot(config, rootLoadProm, token, result, changed, attempt) {
        const current = () => this.mayPublish(token) && token.attempt === attempt;
        if (!current()) {
            return;
        }
        const { root, loadId } = await rootLoadProm;
        if (
            !current() ||
            loadId !== root.config.loadId ||
            (root.id !== this.root.id && !this.useSampleModel)
        ) {
            return;
        }
        if (changed && !attempt.usedNetworkResult) {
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
        const root = this.root;
        const rendered = this.crmRendered;
        if (
            rendered?.token === token &&
            ((rendered.root === root && rendered.source === source) ||
                (rendered.source?.source === "network" && source?.source !== "network"))
        ) {
            return;
        }
        if (source) {
            this.crmOffline.cacheOptions(token).onSource(source);
        }
        this.readState.rendered = markRaw({ token, root, source });
        token.held.set(false);
    }

    async load(params) {
        if (!this.crmOffline || this.orm.isSample) {
            return super.load(...arguments);
        }
        const load = super.load(...arguments);
        const token = this.crmLoad;
        if (!token) {
            return load;
        }
        token.searchParams = params;
        return this.presentListRead(load, token);
    }

    presentListRead(read, token) {
        token.pending = true;
        token.completion = read
            .then(
                () => this.publishRoot(token),
                (error) => {
                    if (error !== retiredLoad) {
                        throw error;
                    }
                }
            )
            .finally(() => {
                token.pending = false;
                if (token.reason && this.isCurrentLoad(token)) {
                    this.notify();
                }
            });
        if (token !== this.crmLoad || !this.crmIsAlive() || this.env.config.crmAwaitBootData?.()) {
            return token.completion;
        }
        return this.crmPresentRead(token.completion, token, {
            onRelease: () => {
                if (this.crmLoad === token && this.crmRendered?.token !== token) {
                    token.held.set(true);
                    this.notify();
                }
            },
        });
    }

    hasData() {
        return (
            this.crmOffline?.isDegraded() ||
            this.crmLoad?.pending ||
            this.crmLoad?.reason ||
            (this.crmOffline && this.hideList()) ||
            super.hasData()
        );
    }

    _createRoot(config, data) {
        const token = this.rootLoads?.get(config);
        if (token && !this.mayPublishListPage(config, token)) {
            throw retiredLoad;
        }
        return super._createRoot(config, data);
    }

    async _updateConfig(config, patch, options) {
        if (!this.crmOffline || this.orm.isSample || options?.reload === false) {
            return super._updateConfig(...arguments);
        }
        if (this.listReadonly()) {
            return false;
        }
        if (!config.isRoot) {
            return super._updateConfig(...arguments);
        }
        if (toRaw(this.root.config) === toRaw(config)) {
            return this.updateListRoot(config, patch, options);
        }
    }

    async updateListRoot(config, patch, options, retryOf) {
        const crm = this.crmOffline;
        const staged = { ...config };
        const issued = Promise.withResolvers();
        const request = {
            rootId: this.root.id,
            loadId: config.loadId,
            ownerEpoch: crm.owner?.epoch,
            companies: [...crm.companySelection],
            patch: { ...patch },
            options,
        };
        const tracedPatch = {
            ...patch,
            [listRootUpdate]: { request, previous: this.crmLoad, retryOf, issue: issued.resolve },
        };
        const update = super._updateConfig(staged, tracedPatch, {
            ...options,
            commit: (data) => {
                const token = this.crmLoad;
                if (
                    token?.rootUpdate !== request ||
                    !this.mayPublishListPage(staged, token) ||
                    !this.isUpdateTarget(request) ||
                    (options?.settlement && !this.isListSettlementCurrent(options.settlement))
                ) {
                    throw retiredLoad;
                }
                if (options?.settlement && this.hasListDraft(this.root)) {
                    options.deferSettlement();
                    throw retiredLoad;
                }
                Object.assign(config, staged);
                options?.commit?.(data);
                token.rootUpdate = null;
            },
        });
        try {
            const token = await Promise.race([issued.promise, update]);
            if (token) {
                return this.presentListRead(update, token);
            }
        } catch (error) {
            if (error !== retiredLoad) {
                throw error;
            }
        }
    }

    async _loadData(config, cache) {
        const token = this.rootLoads?.get(config);
        if (!token || this.orm.isSample) {
            return super._loadData(...arguments);
        }
        const crm = this.crmOffline;
        if (!token.attempt) {
            if (crm.isDegraded()) {
                this.restoreSavedExtent(config);
            }
        } else if (token.emptyPage && crm.isDegraded()) {
            config.offset = token.emptyPage.offset;
            return this.resolveListPage(config, token.emptyPage.result, token);
        }
        const attempt = { confirmed: Promise.withResolvers(), revalidating: token.revalidating };
        token.attempt = attempt;
        const savedPage = crm.isDegraded() && this.matchesSavedExtent(config);
        const isCurrentRead = () =>
            this.crmIsAlive() &&
            token === this.crmLoad &&
            token.attempt === attempt &&
            !attempt.denied &&
            token.readRevision === crm.state.readRevision &&
            !isCrmReadRetired(crm, token);
        attempt.isCurrentRead = isCurrentRead;
        const options = cache && {
            ...cache,
            ...(savedPage && this.offlinePlugin.isOffline() && { update: "once" }),
            noCache:
                token.checkedScope ||
                (crm.isDegraded() ? !savedPage : cache.noCache || !token.onlinePreview),
            errorPolicy: crmPipelineReadErrorPolicy(crm, () => {
                if (
                    attempt.initial?.source !== "network" &&
                    token.attempt === attempt &&
                    this.mayPublish(token)
                ) {
                    attempt.denied = true;
                    token.held.set(true);
                    token.reason = "held_read";
                    crm.state.ages[token.channel] = null;
                    this.notify();
                }
            }),
            onSource: (info) => {
                if (this.isCurrentLoad(token) && token.attempt === attempt) {
                    attempt.initial ??= info;
                    if (info.source === "network") {
                        attempt.network = info;
                    }
                }
            },
            onRefreshError: (error) =>
                !isCurrentRead() || handleCrmPipelineRefreshError(crm, token, error),
            callback: (result, changed) => {
                attempt.confirmed.resolve(result);
                return cache.callback(result, changed, attempt);
            },
        };
        if (options) {
            listReadAttempts.set(options, attempt);
        }
        let data;
        try {
            data = await super._loadData(config, options);
        } catch (error) {
            if (attempt.denied) {
                throw retiredLoad;
            }
            if (!(error instanceof ConnectionLostError)) {
                throw error;
            }
            attempt.confirmed.resolve();
            token.held.set(true);
            token.reason = "held_read";
            throw retiredLoad;
        }
        const page = await this.resolveListPage(config, data, token);
        if (attempt.denied) {
            throw retiredLoad;
        }
        token.reason = undefined;
        return page !== data && config.groupBy.length
            ? this._postprocessReadGroup(config, page)
            : page;
    }

    mayPublishListPage(config, token) {
        const crm = this.crmOffline;
        return (
            this.mayPublish(token) &&
            (token.attempt?.initial?.source === "network" ||
                (!token.checkedScope &&
                    (crm.isDegraded()
                        ? this.matchesSavedExtent(config)
                        : token.onlinePreview &&
                          !token.held() &&
                          canPreviewCrmPipeline(crm, token))))
        );
    }

    async resolveListPage(config, data, token) {
        const crm = this.crmOffline;
        if (crm.checkingPipelineScope) {
            await crm.waitForPipelineScope(token);
        }
        if (!this.mayPublish(token)) {
            throw retiredLoad;
        }
        const latest = token.attempt;
        latest.initial ??= latest.network ?? { source: "network", savedAt: Date.now() };
        if (this.mayPublishListPage(config, token)) {
            return data;
        }
        token.reason = "held_read";
        token.held.set(true);
        latest.usedNetworkResult = true;
        if (!(await latest.refresh)) {
            latest.confirmed.resolve();
            throw retiredLoad;
        }
        const result = await latest.confirmed.promise;
        if (crm.checkingPipelineScope) {
            await crm.waitForPipelineScope(token);
        }
        if (!this.mayPublish(token)) {
            throw retiredLoad;
        }
        latest.initial = latest.network;
        return deepCopy(result);
    }

    async _loadUngroupedList(config, cache) {
        let result = await super._loadUngroupedList(...arguments);
        const token = this.rootLoads?.get(config);
        if (token && config.offset && !result.records.length) {
            result = await this.resolveListPage(config, result, token);
            if (!result.records.length && this.crmOffline.isDegraded()) {
                token.emptyPage = { offset: config.offset, result };
            }
        }
        return result;
    }

    async _postprocessReadGroup(config, data) {
        const token = this.rootLoads?.get(config);
        if (!token) {
            return super._postprocessReadGroup(config, data);
        }
        const page = await this.resolveListPage(config, data, token);
        const nextConfig = {
            ...config,
            fields: { ...config.fields },
            activeFields: { ...config.activeFields },
            groups: copyGroups(config.groups),
        };
        const result = await super._postprocessReadGroup(nextConfig, page);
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
        return (
            saved?.extent &&
            saved.extent.limit === config.limit &&
            saved.extent.offset === config.offset &&
            ["domain", "groupBy", "orderBy"].every(
                (key) =>
                    saved[key] == null || JSON.stringify(saved[key]) === JSON.stringify(config[key])
            )
        );
    }

    restoreSavedExtent(config) {
        const pipeline = this.savedPipeline();
        if (!pipeline?.extent) {
            return false;
        }
        Object.assign(config, pipeline.extent, {
            domain: pipeline.domain ?? config.domain,
            groupBy: pipeline.groupBy ?? config.groupBy,
            orderBy: pipeline.orderBy ?? config.orderBy,
            context: pipeline.readContext ?? config.context,
        });
        return true;
    }
}

function copyGroups(groups) {
    return Object.fromEntries(
        Object.entries(groups || {}).map(([key, group]) => [
            key,
            { ...group, list: { ...group.list, groups: copyGroups(group.list.groups) } },
        ])
    );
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
        const { model } = this.env;
        this.props = {
            get token() {
                return model.crmLoad;
            },
            get reason() {
                return model.helperReason();
            },
            get held() {
                return model.crmLoad?.held();
            },
        };
    }
}

class CrmListSavedSearch extends CrmListOfflineHelper {
    static template = "crm.ListSavedSearch";
    static components = { CrmSearchRefusal };

    get hasCurrentList() {
        const { model } = this.env;
        return model.isReady() && model.crmLoad && this.isCurrent(model.crmLoad);
    }

    get showSearchRefusal() {
        const { config, model } = this.env;
        return model.crmOffline && (config.actionXmlId === PIPELINE || this.hasCurrentList);
    }

    canUseAlternatives() {
        return this.hasCurrentList && this.env.crmOffline.canUseSavedData();
    }

    get canGoBack() {
        return false;
    }
}

class CrmListMultiRecordButton extends baseComponents.MultiRecordViewButton {
    onClick(...args) {
        return this.props.list.model.allowListWrite() ? super.onClick(...args) : false;
    }
}

class CrmListController extends BaseController {
    static template = "crm.ListView";
    static components = {
        ...baseComponents,
        MultiRecordViewButton: CrmListMultiRecordButton,
        OfflineActionHelper: CrmListOfflineHelper,
        OfflineSearchBar: CrmListSavedSearch,
        SearchBar: CrmSearchBar,
        LeadGenerationDropdown,
    };

    setup() {
        super.setup();
        if (!this.model.crmOffline) {
            return;
        }
        const { crmOffline } = this.env;
        let release;
        onMounted(() => {
            release = crmOffline.setViewContext({
                controlFacts: (action, { target, event }) =>
                    this.crmControlFacts(action, target, event),
            });
            this.afterListRender();
        });
        onPatched(() => this.afterListRender());
        onWillUnmount(() => release?.());
        useEffect(() => {
            if (this.model.crmRendered?.source?.source === "network" && this.rootRef()) {
                untrack(() => this.captureListRender());
            }
        });
        useEffect(() => {
            const rendered = this.model.crmRendered;
            if (crmOffline.canUseSavedData() && rendered && !this.model.hideList()) {
                const ids = rendered.root.records.map(({ resId }) => resId).filter((id) => id > 0);
                untrack(() => void crmOffline.refreshVisibleLeadIds(ids, rendered.token));
            }
        });
    }

    get modelOptions() {
        const options = super.modelOptions;
        return this.env.config.crmAwaitBootData?.() ? { ...options, lazy: false } : options;
    }

    get crmUsesSavedSearch() {
        return this.env.config.actionXmlId === PIPELINE && this.model.crmOffline?.isDegraded();
    }

    get editable() {
        return this.model?.listReadonly() ? false : this.listEditable;
    }

    set editable(value) {
        this.listEditable = value;
    }

    get isNewButtonAvailableOffline() {
        return false;
    }

    get hasSelectedRecords() {
        return !this.model.listReadonly() && super.hasSelectedRecords;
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

    crmLeadReadToken(root) {
        const { crmRendered } = this.model;
        if (
            crmRendered &&
            crmRendered.root === root &&
            this.model.root === root &&
            this.model.isReady() &&
            !this.model.useSampleModel &&
            this.model.mayPublish(crmRendered.token)
        ) {
            return crmRendered.token;
        }
    }

    async openRecord(record, options) {
        if (!this.model.listReadonly()) {
            this.crmLeadActivation = undefined;
            return super.openRecord(...arguments);
        }
        const activation = (this.crmLeadActivation = Symbol());
        const { crmOffline } = this.env;
        const { root } = this.model;
        const { resId } = record;
        const token = this.crmLeadReadToken(root);
        const controller = crmOffline.action.currentController;
        const action = controller?.action;
        const route = router.current;
        const { href } = location;
        const isSelectionCurrent = () =>
            this.crmLeadActivation === activation &&
            crmOffline.action.currentController === controller &&
            controller?.action === action &&
            router.current === route &&
            location.href === href &&
            token &&
            this.crmLeadReadToken(root) === token &&
            crmOffline.canUseSavedData() &&
            !crmOffline.isLeadRevoked(resId) &&
            record.resId === resId &&
            root.records.includes(record);
        if (!isSelectionCurrent()) {
            crmOffline.announce("not_saved", { navigation: true });
            return false;
        }
        let saved = crmOffline.isLeadSaved(resId);
        if (!saved && crmOffline.isLeadMembershipUnresolved(resId, token)) {
            if (crmOffline.state.navigationReason === getCrmOfflineReason("not_saved")) {
                crmOffline.state.navigationReason = "";
            }
            saved = await crmOffline.hasSavedLeadSnapshot(resId, token);
            if (!isSelectionCurrent()) {
                return false;
            }
            if (saved === undefined) {
                if (!crmOffline.state.reason && !crmOffline.state.navigationReason) {
                    crmOffline.announce("held_read", { navigation: true });
                }
                return false;
            }
        }
        if (!saved) {
            crmOffline.announce("not_saved", { navigation: true });
            return false;
        }
        const selection = { ...options, activeIds: root.records.map(({ resId }) => resId) };
        const opening = openCrmBootPipelineLead(crmOffline, resId, {
            ...selection,
            isSelectionCurrent,
        });
        if (!opening || ((await opening) === false && isSelectionCurrent())) {
            this.props.selectRecord(resId, selection);
        }
    }

    crmControlFacts(action, target, event) {
        if (
            action !== A.LEAD ||
            !this.model.isReady() ||
            this.model.useSampleModel ||
            !this.rootRef()?.contains(target)
        ) {
            return;
        }
        const { root } = this.model;
        const rowId = target.closest(".o_data_row[data-id]")?.dataset.id;
        const record = rowId && root.records.find(({ id }) => id === rowId);
        if (!record) {
            return;
        }
        const inspection = !event || event.type === "focusin";
        const opener = ".o_data_cell:is([data-column-id], .o_list_button)";
        const opensLead =
            !this.archInfo.noOpen &&
            !root.editedRecord &&
            !(this.model.multiEdit && record.selected) &&
            (target.matches(opener) ||
                (inspection &&
                    target.matches(".o_data_row") &&
                    target.querySelector(`:scope > ${opener}`)));
        const activates =
            event?.type === "keydown"
                ? getActiveHotkey(event) === "enter"
                : ((event?.type === "click" && event.button === 0) ||
                      (event?.type === "auxclick" && event.button === 1)) &&
                  !event.target.special_click;
        if (opensLead && activates) {
            this.crmLeadActivation = undefined;
        }
        const checkLeadMembership =
            opensLead &&
            (inspection || activates) &&
            this.env.crmOffline.isLeadMembershipUnresolved(
                record.resId,
                this.crmLeadReadToken(root)
            );
        return { leadId: record.resId, ...(checkLeadMembership && { checkLeadMembership }) };
    }

    afterListRender() {
        const { crmOffline } = this.model;
        const discard = this.rootRef()?.querySelector(".o_list_button_discard");
        if (discard && crmOffline.isDegraded()) {
            discard.dataset.crmOfflineAction = A.RECOVERY;
            discard.setAttribute("data-available-offline", "");
        } else if (discard?.dataset.crmOfflineAction === A.RECOVERY) {
            delete discard.dataset.crmOfflineAction;
            discard.removeAttribute("data-available-offline");
        }
        this.captureListRender();
    }

    captureListRender() {
        const { crmOffline, crmRendered } = this.model;
        const root = crmRendered?.root;
        if (
            !this.model.isReady() ||
            !root ||
            this.lastCapture === crmRendered ||
            (this.model.useSampleModel ? root.count !== 0 : root.id !== this.model.root.id) ||
            crmRendered.source?.source !== "network" ||
            !crmOffline.canCapture() ||
            !this.model.mayPublish(crmRendered.token)
        ) {
            return;
        }
        this.lastCapture = crmRendered;
        const { countLimit, context, domain, groupBy, limit, offset, orderBy } = root.config;
        void this.env.searchModel.recordPipelineRender(
            {
                extent: { countLimit, limit, offset },
                leadIds: root.records.map(({ resId }) => resId),
                domain,
                groupBy,
                orderBy,
                readContext: context,
                savedAt: crmRendered.source.savedAt,
            },
            crmRendered.token
        );
    }
}

class CrmListRenderer extends listView.Renderer {
    isRecordAvailable(record) {
        const { model } = this.props.list;
        const { crmOffline } = model;
        return crmOffline?.isDegraded()
            ? crmOffline.isLeadSaved(record.resId) ||
                  (!this.props.archInfo.noOpen &&
                      crmOffline.isLeadMembershipUnresolved(record.resId, model.crmRendered?.token))
            : super.isRecordAvailable(record);
    }

    get showNoContentHelper() {
        const { list, noContentHelp } = this.props;
        return list.model.listReadonly()
            ? noContentHelp && !list.hasData
            : super.showNoContentHelper;
    }

    get hasSelectors() {
        return !this.props.list.model.listReadonly() && super.hasSelectors;
    }

    get canSelectRecord() {
        return !this.props.list.model.listReadonly() && super.canSelectRecord;
    }

    expandCheckboxes(record, direction) {
        return !this.props.list.model.listReadonly() && super.expandCheckboxes(record, direction);
    }
}

export const crmListView = {
    ...listView,
    props: withCrmPreloadedViewId(listView.props),
    Model: CrmListModel,
    Controller: CrmListController,
    Renderer: CrmListRenderer,
    ControlPanel: CrmControlPanel,
    SearchModel: CrmSearchModel,
    buttonTemplate: "crm.List.Buttons",
};

registry.category("views").add("crm_list", crmListView);
