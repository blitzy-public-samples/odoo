import { effect as observe, onWillDestroy, signal, toRaw, useListener } from "@odoo/owl";
import { CrmQueuedError, makeCrmKeyedOrm, submitCrmOperation } from "@crm/offline/crm_keyed_orm";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
} from "@crm/offline/crm_offline_capabilities";
import {
    CRM_OFFLINE_HANDLER,
    getCrmLeadSaveEdits,
    projectCrmSaveValues,
    readCrmSaveChoices,
    SAVE_METHODS as PROJECTED_SAVES,
} from "@crm/offline/crm_offline_operations";
import { useCrmReadPresentation } from "@crm/offline/crm_offline_helper";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { checkRainbowmanMessage } from "@crm/views/check_rainbowman_message";
import { ConnectionLostError } from "@web/core/network/rpc";
import { readCachedRPC } from "@web/core/network/rpc_cache";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { user } from "@web/core/user";
import { deepEqual } from "@web/core/utils/objects";
import { FetchRecordError } from "@web/model/relational_model/errors";
import { RelationalModel } from "@web/model/relational_model/relational_model";
import {
    getBasicEvalContext,
    getFieldsSpec,
    getGroupServerValue,
} from "@web/model/relational_model/utils";

const LEAD = "crm.lead";
const retiredCrmLoad = new Error("CRM kanban load retired");

function moveRecord(record, target, layouts) {
    const source = record.group;
    if (source === target) {
        return;
    }
    const from = layouts.get(source);
    const index = from?.indexOf(record) ?? -1;
    if (index !== -1) {
        from.splice(index, 1);
    }
    if (target || record.crmPlaceholder) {
        layouts.get(target).push(record);
    }
    record.group = target;
}

function hasStageGroup(root) {
    return root?.isGrouped && root.groupByField.name === "stage_id";
}

function stageValue(group) {
    return { id: group.value, display_name: group.displayName };
}

export class CrmKanbanModel extends RelationalModel {
    setup(params, { effect }) {
        super.setup(...arguments);
        this.effect = effect;
        const crmOffline = this.env.crmOffline;
        if (!crmOffline || this.config.resModel !== LEAD) {
            return;
        }
        this.crmOffline = crmOffline;
        this.crmIsAlive = params.isAlive ?? (() => true);
        this.crmPresentRead = useCrmReadPresentation(crmOffline);
        this.crmRootLoad = signal(null);
        this.crmRecoveryProjection = signal(null);
        this.crmRootLoads = new WeakMap();
        this.orm = makeCrmKeyedOrm(this.orm, this, { crmOffline });
        const rpc = this.orm.rpc;
        this.orm.rpc = (url, params, settings) => {
            const token = this.crmRootLoads.get(settings?.cache?.onSource);
            if (token && params.method === "web_read_group") {
                if (token.savedExtent) {
                    params.kwargs.opening_info = token.savedExtent.openingInfo;
                }
                token.openingInfo = params.kwargs.opening_info;
            }
            if (token?.savedDiskOnly) {
                this._checkCrmLoad(token);
                if (!token.savedExtent || !crmOffline.canUseSavedData()) {
                    throw new ConnectionLostError(url);
                }
                return readCachedRPC(url, params, (info) => {
                    if (!token.initialSource && crmOffline.canUseSavedData()) {
                        settings.cache.onSource(info);
                    }
                }).then((data) => {
                    this._checkCrmLoad(token);
                    if (data === undefined || !crmOffline.canUseSavedData()) {
                        throw new ConnectionLostError(url);
                    }
                    return data;
                });
            }
            return rpc(url, params, settings);
        };
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATED", () => {
            const token = this.crmLoad;
            void this.mutex.getUnlockedDef().then(async () => {
                if (token?.held()) {
                    await token.completion;
                }
                if (
                    token &&
                    token === this.crmLoad &&
                    this.crmIsAlive() &&
                    !this.orm.isSample &&
                    crmOffline.canCapture() &&
                    (token.readFailed || !this._canRefreshCrmLoad(token))
                ) {
                    this.crmReloadAfterRevalidation = token;
                    await this.load(token.pendingParams);
                    if (this.crmIsAlive()) {
                        this.notify();
                    }
                }
                this._publishCrmPipeline();
            });
        });
        void crmOffline.initialization.then(() => this._publishCrmPipeline());
        const stop = observe(() => {
            this.crmLoad?.held();
            this.isReady();
            crmOffline.offline.keyedRevision();
            crmOffline.isDegraded();
            crmOffline.state.readRevision;
            this.crmOffline.state.awaitingScope;
            this.crmOffline.state.checking;
            this.crmOffline.state.entries;
            this.crmOffline.ownerActive;
            queueMicrotask(() => {
                if (this.crmIsAlive()) {
                    void this.refreshCrmOverlays();
                }
            });
        });
        onWillDestroy(stop);
    }

    get crmLoad() {
        return this.crmRootLoad?.();
    }

    _getCacheParams(config, rootLoadProm) {
        const cache = super._getCacheParams(...arguments);
        const previous = this.crmLoad;
        if (this.orm.isSample) {
            const sample = previous?.sampleTransition;
            if (sample && !sample.config) {
                sample.config = config;
            }
            return cache;
        }
        if (!this.crmOffline) {
            return cache;
        }
        const reloadAfterRevalidation = previous && this.crmReloadAfterRevalidation === previous;
        const reloadAfterReplay = previous && this.crmReloadAfterReplay === previous;
        this.crmReloadAfterRevalidation = null;
        this.crmReloadAfterReplay = null;
        const crm = this.crmOffline;
        const recoveringSavedRead = previous?.savedDiskOnly && previous.pending && crm.isLoadCurrent(previous);
        const token = crm.beginPipelineLoad(this.env.config);
        token.diskData = new Map();
        token.held = signal(Boolean(reloadAfterRevalidation && previous.held()));
        token.waitingForOwner = crm.isDegraded() && !crm.owner;
        token.checkedScope = crm.checkingPipelineScope;
        token.preserveRootOnDisconnect =
            reloadAfterRevalidation && this.isReady() && !this.crmPipelineMissing;
        token.teamId = config.context.default_team_id;
        token.savedDiskOnly = Boolean(recoveringSavedRead &&
            previous.teamId === token.teamId && crm.canUseSavedData());
        this.crmRootLoads.set(config, token);
        this.crmRootLoad.set(token);
        this.crmPendingPipelineCapture = undefined;
        if (!cache) {
            return cache;
        }
        const { onSource } = crm.cacheOptions(token);
        const options = {
            ...cache,
            ignoreConnectionLostOnHit: Boolean(config.groupBy.length),
            ...(crm.canUseSavedData() && { noCache: false }),
            ...(this.offlinePlugin.isOffline() && { update: "once" }),
            ...((crm.requiresNetworkRead() || reloadAfterRevalidation || reloadAfterReplay || token.checkedScope) && { noCache: true }),
            onDiskRead: (reference) => token.diskData.set("root", reference),
            onSource: (info) => {
                token.initialSource ??= info;
                if (info.source === "network") {
                    token.networkSource = info;
                }
                cache.onSource?.(info);
                if (this._canRefreshCrmLoad(token)) {
                    token.loadedSource = info;
                    onSource(info);
                }
            },
            callback: async (result, hasChanged) => {
                if (!this._canRefreshCrmLoad(token)) {
                    return;
                }
                token.cacheCallback = true;
                const { root } = await rootLoadProm;
                if (!this._canRefreshCrmLoad(token)) {
                    return;
                }
                if (hasChanged) {
                    this._clearCrmOverlays();
                }
                await cache.callback(result, hasChanged);
                const showingSamples = this.orm.isSample || (this.useSampleModel && root !== this.root);
                this._afterCrmLoad(token, {
                    root: showingSamples ? root : this.root,
                    capturePipeline: !showingSamples || !hasChanged,
                });
            },
        };
        this.crmRootLoads.set(options.onSource, token);
        return options;
    }

    _canRefreshCrmLoad(token) {
        const crm = this.crmOffline;
        return (
            token &&
            this.crmLoad === token &&
            this.crmIsAlive() &&
            !crm.checkingPipelineScope &&
            !crm.revokedSelection &&
            (crm.isLoadCurrent(token) || (!crm.owner && !crm.isDegraded()))
        );
    }

    _checkCrmLoad(token, dispatching = false) {
        const crm = this.crmOffline;
        if (token && (token !== this.crmLoad || !this.crmIsAlive() ||
            (crm.owner && !(dispatching ? crm.isLoadCurrent(token) : this._canRefreshCrmLoad(token))))) {
            throw retiredCrmLoad;
        }
    }

    _createRoot(config, data) {
        this._checkCrmLoad(this.crmRootLoads?.get(config));
        return super._createRoot(config, data);
    }

    async load(params) {
        if (this.orm.isSample) {
            const { crmLoad: token, root } = this;
            if (token && root?.hasData === false && this.crmRootLoads.get(toRaw(root.config)) === token) {
                token.sampleTransition = { root, snapshot: this._snapshotCrmPipeline(root, token) };
            }
            return super.load(params);
        }
        const crm = this.crmOffline;
        if (crm?.isDegraded() && !crm.owner) {
            const generation = crm.generation;
            await crm.binding;
            if (!this.crmIsAlive() || crm.generation !== generation) {
                return;
            }
        }
        const load = super.load(params);
        const token = this.crmLoad;
        if (!token) {
            return load;
        }
        token.pendingParams = params;
        token.pending = true;
        token.completion = load.then(() => {
            token.pendingParams = undefined;
            if (this._canRefreshCrmLoad(token)) {
                token.rendered = true;
                token.held.set(false);
            }
            this._afterCrmLoad(token, { cacheConfirmsRender: this.withCache });
        }, (error) => {
            if (error !== retiredCrmLoad) {
                throw error;
            }
        }).finally(() => { token.pending = false; });
        return this.crmPresentRead(token.completion, token, {
            onRelease: () => {
                if (!token.rendered) {
                    token.held.set(true);
                }
            },
            onLateRead: () => {
                if (this._canRefreshCrmLoad(token)) {
                    this.notify();
                }
            },
        });
    }

    exportState() {
        const state = super.exportState();
        if (this.crmOffline && this.env.config?.actionXmlId === "crm.crm_lead_action_pipeline" && this.root?.isGrouped) {
            state.crmPipelineColumns = this._crmPipelineColumns(this.root);
        }
        return state;
    }

    hasData() {
        return (
            this.crmOffline?.isDegraded() ||
            this.crmLoad?.pending ||
            this.crmLoad?.held() ||
            (this.crmOffline?.owner && this.crmLoad && !this._canRefreshCrmLoad(this.crmLoad)) ||
            super.hasData()
        );
    }

    async _updateConfig(config, patch, options) {
        const root = this.root;
        const token = this.crmLoad;
        if (!token || (options?.reload === false && !("isFolded" in patch))) {
            return super._updateConfig(config, patch, options);
        }
        const { provenanceRevision } = this.crmOffline;
        const commit = options?.commit;
        let updateToken = token;
        try {
            const update = super._updateConfig(config, patch, {
                ...options,
                commit:
                    commit &&
                    ((data) => {
                        if (this._canRefreshCrmLoad(updateToken)) {
                            this._clearCrmOverlays();
                            commit(data);
                        }
                    }),
            });
            if (config.isRoot && options?.reload !== false) {
                updateToken = this.crmLoad;
            }
            await update;
        } catch (error) {
            if (error !== retiredCrmLoad) {
                throw error;
            }
            return;
        }
        if (root === this.root) {
            this._afterCrmLoad(updateToken, {
                cacheConfirmsRender: config.isRoot && this.withCache,
                capturePipeline: !config.isMonoRecord &&
                    (config.isRoot || provenanceRevision === this.crmOffline.provenanceRevision),
            });
        }
    }

    async _loadData(config, cache) {
        const token = config.isRoot ? this.crmRootLoads?.get(config) : this.crmLoad;
        const crm = this.crmOffline;
        if (!token || this.orm.isSample || config.resModel !== LEAD) {
            return super._loadData(...arguments);
        }
        if (!config.isRoot) {
            const pageCache = this.withCache && {
                type: "disk",
                noCache: !crm.canUseSavedData(),
                onDiskRead: (reference) => token.diskData.set(JSON.stringify(config.domain), reference),
            };
            return super._loadData(config, cache || pageCache || undefined);
        }
        this._checkCrmLoad(token, true);
        const preserveInsecureRoot =
            !crm.secureContext && !crm.owner && this.isReady() && !this.crmPipelineMissing;
        if (preserveInsecureRoot && crm.isDegraded()) {
            token.readFailed = true;
            throw retiredCrmLoad;
        }
        if (crm.canUseSavedData() && !token.savedExtent) {
            await this._restoreCrmPipelineConfig(config, token);
        }
        token.missingPipeline = crm.isDegraded() && !token.savedExtent;
        this.crmPipelineMissing = token.missingPipeline;
        if (cache && token.missingPipeline) {
            cache = { ...cache, noCache: true };
        }
        try {
            const canTrackStageReplay = config.groupBy.length === 1 && config.groupBy[0] === "stage_id" && crm.canCapture();
            const flight = canTrackStageReplay && this.offlinePlugin.keyedSending();
            const activeKey = flight?.name === CRM_OFFLINE_HANDLER && flight.key;
            const trackStageReplay = canTrackStageReplay && (activeKey || crm.getStatus().pending);
            const team = config.context.default_team_id;
            if (trackStageReplay) {
                token.stageReplay = await this._readCrmStageReplay(token, team, activeKey);
                this._checkCrmLoad(token);
            }
            let data;
            try {
                data = await super._loadData(config, cache);
            } catch (error) {
                if (!(error instanceof ConnectionLostError) || !cache || token.savedExtent ||
                    token.savedDiskOnly || !crm.canUseSavedData()) {
                    throw error;
                }
                this._checkCrmLoad(token);
                token.savedDiskOnly = true;
                await this._restoreCrmPipelineConfig(config, token);
                if (!token.savedExtent) {
                    throw error;
                }
                data = await super._loadData(config, cache);
            }
            if (!cache) {
                token.networkSource = { source: "network", savedAt: Date.now() };
            }
            if (crm.checkingPipelineScope) {
                await crm.waitForPipelineScope(token);
            }
            this._checkCrmLoad(token);
            if (trackStageReplay && data.groups?.length) {
                const entries = await crm.getOverlays(token, {
                    ids: data.groups.flatMap(({ records }) => (records ?? []).map(({ id }) => id)),
                    stages: data.groups.map(({ value }) => value),
                    team,
                });
                this._checkCrmLoad(token);
                token.stageReplay = [...new Map([...token.stageReplay, ...entries].map((entry) => [entry.key, entry]))
                    .values()].sort((a, b) => a.seq - b.seq);
            }
            if (token.checkedScope && token.initialSource && token.initialSource.source !== "network") {
                token.readFailed = true;
                throw retiredCrmLoad;
            }
            if (!cache && this._canRefreshCrmLoad(token)) {
                token.network = true;
            } else if (token.initialSource?.source === "network" && this._canRefreshCrmLoad(token)) {
                crm.cacheOptions(token).onSource(token.initialSource);
            }
            if (token.savedExtent && crm.canUseSavedData()) {
                await this._restoreCrmExtent(config, data, token.savedExtent, token, token.savedDiskOnly ? cache : undefined);
                this._checkCrmLoad(token);
            }
            if (this._canRefreshCrmLoad(token)) {
                if (token.savedExtent && crm.canUseSavedData()) {
                    crm.cacheOptions(token).onSource(token.loadedSource ?? { source: "disk", savedAt: token.savedAt });
                }
                this.crmPipelineMissing = false;
            }
            return data;
        } catch (error) {
            if (!(error instanceof ConnectionLostError)) {
                this._checkCrmLoad(token);
                throw error;
            }
            token.readFailed = true;
            if (!preserveInsecureRoot && !token.preserveRootOnDisconnect && this._canRefreshCrmLoad(token)) {
                this.crmPipelineMissing = true;
            }
            throw retiredCrmLoad;
        }
    }

    async _readCrmStageReplay(token, team, activeKey) {
        const root = this.root;
        const overlays = hasStageGroup(root) && root.context.default_team_id === team
            ? this.crmOffline.getOverlays(token, {
                ids: root.records.map(({ resId }) => resId).filter(Number.isInteger),
                stages: root.groups.map(({ value }) => value),
                team,
            }) : [];
        const active = activeKey ? this.offlinePlugin.keyedEntries(CRM_OFFLINE_HANDLER, { keys: [activeKey] }) : [];
        const [entries, [sending]] = await Promise.all([overlays, active]);
        if (this._isCrmEntryCurrent(sending) && !entries.some(({ key }) => key === sending.key)) {
            return [...entries, sending].sort((a, b) => a.seq - b.seq);
        }
        return entries;
    }

    async _restoreCrmPipelineConfig(config, token) {
        const search = this.env.searchModel;
        let saved = search?.getSavedPipeline?.();
        const restoration = !saved && search?.restoreSavedPipelineForLoad?.(token);
        if (restoration) {
            saved = await restoration;
            this._checkCrmLoad(token);
        }
        if (saved?.viewType !== "kanban" || saved.actionId !== this.env.config.actionId ||
            !saved.extent || !this.crmOffline.canUseSavedData()) {
            return;
        }
        const { limit, offset } = saved.extent;
        token.savedExtent = saved.extent;
        token.savedAt = saved.savedAt;
        const groupBy = saved.groupBy ?? config.groupBy;
        if (!deepEqual(config.groupBy, groupBy)) {
            delete config.groups;
            delete config.sendOpeningInfo;
        }
        Object.assign(config, {
            context: saved.readContext ?? (restoration ? search.context : config.context),
            domain: saved.domain ?? config.domain,
            groupBy,
            orderBy: saved.orderBy ?? config.orderBy,
            limit: limit ?? config.limit,
            offset: offset ?? config.offset,
        });
        token.teamId = config.context.default_team_id;
    }

    async _restoreCrmExtent(config, data, { columns = [] }, token, cache) {
        const extents = new Map(columns.map((column) => [JSON.stringify(column.value), column]));
        await Promise.all(
            (data.groups ?? []).map(async (group) => {
                const groupConfig = config.groups[group.value];
                const value = getGroupServerValue(groupConfig.fields[groupConfig.groupByFieldName], group.value);
                const saved = extents.get(JSON.stringify(value));
                if (!saved) {
                    return;
                }
                const pageConfig = {
                    ...groupConfig.list,
                    limit: saved.limit,
                    offset: saved.offset,
                };
                if (saved.folded && !saved.loadedCount) {
                    Object.assign(group, groupConfig.list.groupBy.length ? { groups: [] } : { records: [] });
                } else if (
                    saved.offset !== groupConfig.list.offset ||
                    saved.loadedCount > (group.records?.length ?? 0)
                ) {
                    const page = await this._loadData(pageConfig, cache);
                    if (!this.crmOffline.isLoadCurrent(token)) {
                        return;
                    }
                    Object.assign(group, page);
                }
                Object.assign(groupConfig.list, pageConfig);
                groupConfig.isFolded = saved.folded;
            })
        );
    }

    _crmPipelineColumns(root) {
        return (root.groups ?? []).map((group) => ({
            value: getGroupServerValue(group.groupByField, group.value),
            count: group.count,
            loadedCount: (group.crmUnprojectedRecords ?? group.records).filter(({ resId }) => Number.isInteger(resId)).length,
            offset: group.list.offset,
            limit: group.list.limit,
            folded: group.isFolded,
        }));
    }

    _afterCrmLoad(token, { cacheConfirmsRender = false, capturePipeline = true, root = this.root } = {}) {
        if (!token || (cacheConfirmsRender && token.cacheCallback) || !this._canRefreshCrmLoad(token)) {
            return;
        }
        const crm = this.crmOffline;
        if (token.network && token.stageReplay) {
            if (crm.isCurrent(token.generation) && crm.canCapture()) {
                this._trackCrmStageReplay(root, token.stageReplay, token);
            }
            token.stageReplay = undefined;
        }
        const source = cacheConfirmsRender ? token.initialSource : token.networkSource;
        if (capturePipeline && source?.source === "network" && this.env.config?.actionId &&
            this._isCrmPipelineCaptureRoot(token, root)) {
            if (this.crmProjection?.length) {
                this._clearCrmOverlays();
            }
            const sample = token.sampleTransition;
            const snapshot = sample?.root === root
                ? sample.snapshot
                : this._snapshotCrmPipeline(root, token);
            this.crmPendingPipelineCapture = {
                token, root, source, generation: token.generation,
                pipeline: { ...snapshot, savedAt: source.savedAt },
            };
            this._publishCrmPipeline();
        }
        void this.refreshCrmOverlays();
    }

    _isCrmPipelineCaptureRoot(token, root) {
        const config = toRaw(this.root?.config);
        if ((this.orm.isSample || this.useSampleModel) && this.crmRootLoads.get(config) !== token) {
            const sample = token.sampleTransition;
            return sample && sample.config === config && sample.root === root;
        }
        return root === this.root;
    }

    _snapshotCrmPipeline(root, token) {
        const { domain, groupBy, orderBy, context: readContext } = root.config;
        return {
            extent: {
                columns: this._crmPipelineColumns(root),
                offset: root.offset,
                limit: root.limit,
                openingInfo: token.openingInfo,
            },
            leadIds: root.records.map(({ resId }) => resId).filter(Number.isInteger),
            domain, groupBy, orderBy, readContext,
        };
    }

    _publishCrmPipeline() {
        const capture = this.crmPendingPipelineCapture;
        if (!capture) {
            return;
        }
        const { token, root, source, generation, pipeline } = capture;
        const crm = this.crmOffline;
        if (!this.crmIsAlive() || token !== this.crmLoad || !this._isCrmPipelineCaptureRoot(token, root) ||
            generation !== crm.generation || token.readRevision !== crm.state.readRevision) {
            this.crmPendingPipelineCapture = undefined;
            return;
        }
        if (!crm.ownerActive || !crm.isLoadCurrent(token) || !crm.canCapture()) {
            return;
        }
        this.crmPendingPipelineCapture = undefined;
        crm.cacheOptions(token).onSource(source);
        void this.env.searchModel?.recordPipelineRender?.(pipeline, token);
    }

    _isCrmEntryCurrent(entry) {
        const crm = this.crmOffline;
        const owner = crm?.owner;
        const params = entry?.value.request.params;
        return (
            entry?.state === "pending" &&
            params?.model === LEAD && PROJECTED_SAVES.has(params.method) &&
            crm.ownerActive &&
            owner &&
            entry.db === owner.db &&
            entry.uid === owner.uid &&
            entry.epoch === owner.epoch &&
            deepEqual(params.kwargs.context.allowed_company_ids, user.context.allowed_company_ids)
        );
    }

    crmOperationFacts({ params, dependency }) {
        const root = this.root;
        if (!root || params.model !== LEAD || !PROJECTED_SAVES.has(params.method)) {
            return;
        }
        const [ids, values] = params.args;
        const multi = params.method === "web_save_multi";
        const patches = multi ? values : [values];
        const records = ids.map((id) =>
            root.records.find((record) => (record.crmPlaceholder ?? record.resId) === id)
        );
        if (
            ids.length && hasStageGroup(root) &&
            patches.every((patch) => Object.keys(patch).length === 1 && "stage_id" in patch)
        ) {
            const stageIds = patches.map(({ stage_id }) => stage_id);
            return {
                ...root.crmStageMoveFacts(records, stageIds, dependency, multi),
                action: dependency ? A.PENDING_STAGE_MOVE : A.STAGE_MOVE,
            };
        }
        if (ids.length) {
            return {
                canWrite: this.crmCanEdit !== false,
                recordKnown: records.every(
                    (record) => record && !this.crmOffline.isLeadRevoked(record.resId)
                ),
            };
        }
    }

    get crmRecoveryCards() {
        const projection = this.crmRecoveryProjection?.();
        return projection && this.crmOffline.isLoadCurrent(projection.token) &&
            this._canRefreshCrmLoad(projection.token) ? projection.cards : [];
    }

    _getCrmOverlayRoot(token) {
        const root = this.root;
        if (root && this.isReady() && !token.held() && !this.crmPipelineMissing &&
            root.context.default_team_id === token.teamId) {
            return root;
        }
        return null;
    }

    _clearCrmOverlays() {
        this.crmRecoveryProjection?.set(null);
        for (const restore of (this.crmProjection ?? []).reverse()) {
            restore();
        }
        this.crmProjection = [];
    }

    async refreshCrmOverlays() {
        const crm = this.crmOffline;
        const token = this.crmLoad;
        const root = token && this._getCrmOverlayRoot(token);
        const epoch = crm.owner?.epoch;
        const revision = this.offlinePlugin.keyedRevision();
        const refresh = (this.crmOverlayRefresh = Symbol());
        const current = () =>
            epoch &&
            epoch === crm.owner?.epoch &&
            this.crmOverlayRefresh === refresh &&
            token === this.crmLoad &&
            root === this._getCrmOverlayRoot(token) &&
            this.crmIsAlive() &&
            crm.isCurrent(token.generation) &&
            crm.isLoadCurrent(token) &&
            !crm.state.checking &&
            !crm.state.awaitingScope &&
            !crm.revokedSelection &&
            revision === this.offlinePlugin.keyedRevision();
        if (this.crmReplay && !this._isCrmReplayScope(this.crmReplay)) {
            this.crmReplay = null;
        }
        if (token?.waitingForOwner && this.crmPipelineMissing && crm.canUseSavedData()) {
            token.waitingForOwner = false;
            void this.mutex.exec(
                () => token === this.crmLoad && this.crmIsAlive() && this.load()
            );
        }
        if (!token || !current() || this.orm.isSample) {
            this._clearCrmOverlays();
            return;
        }
        if (!crm.isDegraded() && !crm.getStatus().pending && !crm.getStatus().rejected &&
            !this.crmProjection?.length && !this.crmReplay) {
            return;
        }
        const loadedIds = new Set(root?.records.map(({ resId }) => resId).filter(Number.isInteger));
        const grouped = hasStageGroup(root);
        const team = token.teamId;
        const creates = grouped ? [] : crm.getEntries().filter(({ key, action }) =>
            action === "create" && crm.pendingCreate(key)
        ).map(({ key }) => key);
        const replay = this._getCrmReplay(token);
        const moves = grouped ? [...replay.moves.keys()] : [];
        const [overlays, recovery, rewritten] = await Promise.all([
            crm.getOverlays(token, {
                ids: [...loadedIds, ...creates],
                stages: grouped ? [undefined, ...root.groups.map(({ value }) => value)] : [],
                team,
            }),
            creates.length ? this.offlinePlugin.keyedEntries(CRM_OFFLINE_HANDLER, { keys: creates }) : [],
            moves.length ? this.offlinePlugin.keyedEntries(CRM_OFFLINE_HANDLER, { keys: moves }) : [],
        ]);
        const entriesByKey = new Map(overlays.map((entry) => [entry.key, entry]));
        for (const entry of recovery) {
            if (entry.state === "pending" && crm.pendingCreate(entry.key)) {
                entriesByKey.set(entry.key, entry);
            }
        }
        for (const entry of rewritten) {
            if (this._isCrmEntryCurrent(entry) && !entry.dependency) {
                entriesByKey.set(entry.key, entry);
            }
        }
        const entries = [...entriesByKey.values()].sort((a, b) => a.seq - b.seq);
        if (!current()) {
            return;
        }
        const patches = entries.flatMap(({ value }) =>
            Array.from(getCrmLeadSaveEdits(value, (id) => loadedIds.has(id)), ([, patch]) => patch)
        );
        const choices = await readCrmSaveChoices(this.offlinePlugin, patches, {
            salespeople: this.env.crmKanbanController?.crmSavedSalespeople ?? crm.getPrimedList("salespeople"),
        });
        if (!current()) {
            return;
        }
        if (root && replay.keys.size && crm.canCapture()) {
            const pending = new Set(entries.map(({ key }) => key));
            const moving = new Set(
                entries.map(({ key, dependency }) => dependency ?? replay.moves.get(key)?.key)
            );
            const settled = [...replay.keys].filter((key) => !pending.has(key) && !moving.has(key));
            if (settled.length) {
                void this.mutex.exec(async () => {
                    if (current() && this.crmReplay === replay && crm.canCapture()) {
                        await this._refreshCrmAfterReplay(root, replay, settled);
                    }
                });
                return;
            }
        }
        this._clearCrmOverlays();
        if (entries.length) {
            this._projectCrmEntries(root, entries, choices, replay);
        }
        if (root) {
            this._projectCrmRefusals(root, crm.getTargetEntries(loadedIds));
        }
        if (replay.keys.size) {
            this.crmReplay = replay;
        }
    }

    _getCrmReplay(token) {
        const replay = this.crmReplay;
        return replay && this._isCrmReplayScope(replay) ? replay : {
            keys: new Set(),
            moves: new Map(),
            epoch: this.crmOffline.owner.epoch,
            companies: user.context.allowed_company_ids,
            team: token.teamId,
        };
    }

    _trackCrmStageReplay(root, entries, token) {
        if (!hasStageGroup(root)) {
            return;
        }
        const replay = this._getCrmReplay(token);
        const stages = new Map(root.groups.filter(({ value }) => value).map((group) => [group.value, group]));
        const records = new Map(root.records.map((record) => [record.resId, record]));
        const creates = new Map();
        for (const entry of entries) {
            const { key, dependency, value } = entry;
            const { model, method } = value.request.params;
            if (model !== LEAD || !PROJECTED_SAVES.has(method)) {
                continue;
            }
            if (entry.creates) {
                if (this._crmCreatePlacement(entry, stages, replay.team)) {
                    creates.set(key, entry);
                }
                continue;
            }
            const parent = creates.get(dependency);
            if (parent) {
                replay.moves.set(key, parent);
                replay.keys.add(dependency);
                replay.keys.add(key);
                continue;
            }
            for (const [id, patch] of getCrmLeadSaveEdits(value, (id) => records.has(id))) {
                if ("stage_id" in patch && records.get(id).group.value !== patch.stage_id &&
                    !this.crmOffline.isLeadRevoked(id)) {
                    replay.keys.add(key);
                }
            }
        }
        if (replay.keys.size) {
            this.crmReplay = replay;
        }
    }

    _isCrmReplayScope(replay) {
        return (
            this.crmOffline.ownerActive &&
            replay.epoch === this.crmOffline.owner?.epoch &&
            replay.team === this.crmLoad?.teamId &&
            deepEqual(replay.companies, user.context.allowed_company_ids)
        );
    }

    async _refreshCrmAfterReplay(root, replay, settled) {
        for (const key of settled) {
            replay.keys.delete(key);
        }
        this.crmReloadAfterReplay = this.crmLoad;
        const load = this.load();
        const token = this.crmLoad;
        try {
            await load;
        } finally {
            if (this.crmReplay === replay && this._isCrmReplayScope(replay)) {
                if (root !== this.root && token.network && this._canRefreshCrmLoad(token)) {
                    for (const key of settled) {
                        replay.moves.delete(key);
                    }
                    if (!replay.keys.size) {
                        this.crmReplay = null;
                    }
                    this.notify();
                } else {
                    settled.forEach((key) => replay.keys.add(key));
                }
            }
        }
    }

    _projectCrmRefusals(root, entries) {
        const refused = new Set();
        for (const { state, route } of entries) {
            if (state === "rejected" && ["edit", "move"].includes(route.action)) {
                route.ids.forEach((id) => refused.add(id));
            }
        }
        for (const record of root.records) {
            if (
                refused.has(record.resId) &&
                !record.crmOfflineState &&
                !this.crmOffline.isLeadRevoked(record.resId)
            ) {
                record.crmOfflineState = "rejected";
                this.crmProjection.push(() => (record.crmOfflineState = undefined));
            }
        }
    }

    _projectCrmEntries(root, entries, choices, replay) {
        const loaded = new Map(root?.records.map((record) => [record.resId, record]));
        const stageGrouped = hasStageGroup(root);
        const columns = stageGrouped ? root.groups : [];
        const savedStages = stageGrouped && this.crmOffline.isDegraded() && root.crmSavedStageIds();
        const stages = new Map(
            columns
                .filter(({ value }) => value && (!savedStages || savedStages.has(value)))
                .map((group) => [group.value, group])
        );
        const layouts = new Map(columns.map((group) => [group, [...group.records]]));
        const pendingCards = [];
        layouts.set(undefined, pendingCards);
        const creates = new Map();
        for (const entry of entries) {
            const { key, dependency } = entry;
            const { model, method, args } = entry.value.request.params;
            if (model !== LEAD || !PROJECTED_SAVES.has(method)) {
                continue;
            }
            const [ids, values] = args;
            if (entry.creates) {
                const placement = this._crmCreatePlacement(entry, stages, replay.team);
                if (!placement) {
                    continue;
                }
                const record = this._projectCrmCreate(entry, placement.target, layouts);
                loaded.set(key, record);
                creates.set(key, entry);
                replay.keys.add(key);
                continue;
            }
            const parent = creates.get(dependency) ?? replay.moves.get(key);
            if (parent) {
                replay.moves.set(key, parent);
                replay.keys.add(key);
                const [id] = ids;
                if (!dependency && !loaded.has(id) && !this.crmOffline.isLeadRevoked(id)) {
                    const record =
                        loaded.get(parent.key) ??
                        this._projectCrmCreate(parent, stages.get(values.stage_id), layouts, key);
                    loaded.set(parent.key, record);
                    loaded.set(id, record);
                }
            }
            const includesLead = (id) => loaded.has(id) && !this.crmOffline.isLeadRevoked(id);
            for (const [id, patch] of getCrmLeadSaveEdits(entry.value, includesLead)) {
                this._projectCrmSave(loaded.get(id), patch, stages, layouts, choices);
                replay.keys.add(key);
            }
        }
        for (const group of columns) {
            this._projectCrmColumn(group, layouts.get(group));
        }
        if (pendingCards.length) {
            if (root) {
                root.crmPendingCards = pendingCards;
                this.crmProjection.push(() => (root.crmPendingCards = undefined));
            } else {
                this.crmRecoveryProjection.set({ token: this.crmLoad, cards: pendingCards });
            }
        }
    }

    _crmCreatePlacement(entry, stages, team) {
        const { args, kwargs: { context } } = entry.value.request.params;
        const values = args[1];
        if (team && team !== (values.team_id ?? context.default_team_id)) {
            return;
        }
        const stageId = values.stage_id ?? entry.value.pendingStageId ?? context.default_stage_id;
        const target = stages.get(stageId);
        if (target || (values.type ?? context.default_type) === "opportunity") {
            return { target };
        }
    }

    _projectCrmCreate(entry, target, layouts, moveKey) {
        const { activeFields, fields, resModel } = this.config;
        const { args, kwargs } = entry.value.request.params;
        const values = args[1];
        const record = new this.constructor.Record(
            this,
            {
                activeFields,
                fields,
                resModel,
                context: kwargs.context,
                resId: false,
                resIds: [],
                isMonoRecord: true,
                mode: "readonly",
            },
            { ...values, stage_id: target ? stageValue(target) : false },
            { group: target }
        );
        record.id = entry.key;
        record.crmPlaceholder = entry.key;
        record.crmPlaceholderValues = values;
        record.crmOfflineState = "pending";
        if (moveKey) {
            record.crmPendingMove = { key: moveKey, values };
        }
        layouts.get(target).push(record);
        return record;
    }

    _projectCrmSave(record, patch, stages, layouts, choices) {
        const stage = stages.get(patch.stage_id);
        if (stages.size && "stage_id" in patch && stage !== record.group) {
            const group = record.group;
            moveRecord(record, stage, layouts);
            this.crmProjection.push(() => (record.group = group));
        }
        const data = {
            ...record.data,
            ...(stage && { stage_id: stageValue(stage) }),
            ...(patch.tag_ids && record.data.tag_ids && {
                tag_ids: record.data.tag_ids.records.map((tag) => ({ ...tag.data, id: tag.resId })),
            }),
        };
        const values = projectCrmSaveValues(data, patch, choices);
        if (record.crmPlaceholder && "stage_id" in patch && !stage) {
            values.stage_id = false;
        }
        record._crmProjectValues(values, this.crmProjection);
    }

    _projectCrmColumn(group, records) {
        const list = group.list;
        const previous = list.records;
        if (
            previous.length === records.length &&
            previous.every((record, i) => record === records[i])
        ) {
            return;
        }
        const delta = records.length - previous.length;
        group.crmUnprojectedRecords = previous;
        list.records = records;
        const projection = list.records;
        list.count += delta;
        group.count += delta;
        this.crmProjection.push(() => {
            delete group.crmUnprojectedRecords;
            if (list.records === projection) {
                list.records = previous;
                list.count -= delta;
                group.count -= delta;
            }
        });
    }
}

class CrmKanbanRecord extends RelationalModel.Record {
    async _update(changes, options) {
        const { crmOffline: crm, crmLoad, offlinePlugin } = this.model;
        if (!crm?.isDegraded() || this.resModel !== LEAD) {
            return super._update(...arguments);
        }
        const isCurrent = () =>
            crm.canUseSavedData() &&
            this.model._canRefreshCrmLoad(crmLoad) &&
            this.model.root?.records.includes(this);
        const salesperson = changes.user_id?.id;
        const controller = this.model.env.crmKanbanController;
        const savedChoice = salesperson && isCurrent() &&
            (controller?.crmSavedSalespeople.some(({ id }) => id === salesperson) ||
                (await offlinePlugin.readMany2XRecords("res.users", [salesperson]))?.some(
                    ({ id, display_name }) => id === salesperson && display_name !== undefined
                ));
        if (!isCurrent()) {
            throw new OfflineUnavailableError(getCrmOfflineReason("not_available"));
        }
        for (const [field, value] of Object.entries(changes)) {
            const fieldType = this.fields[field]?.type;
            const decision = crm.getFieldDecision(field, {
                ...(field === "user_id" && salesperson && {
                    salespeopleSaved: Boolean(savedChoice),
                }),
                ...(field === "tag_ids" && { tagCommands: value }),
                canWrite: this.model.crmCanEdit !== false,
                recordKnown: Boolean(this.resId) && !crm.isLeadRevoked(this.resId),
                pendingStateAction: crm.hasPendingStateAction([this.resId]),
                fieldType,
                fieldReadonly: !this.activeFields[field] || this._isReadonly(field),
                createsRelated: fieldType === "many2one" && Boolean(value && !value.id),
            });
            if (decision.status !== S.PROTECTED_WRITE) {
                throw new OfflineUnavailableError(getCrmOfflineReason(decision.reason));
            }
        }
        return super._update(changes, { ...options, withoutOnchange: true });
    }

    _offlineSave() {
        const entry = this.model._crmQueuedSave;
        // A multi-save consumes the same slot for each record in one synchronous catch.
        queueMicrotask(() => {
            if (this.model._crmQueuedSave === entry) {
                this.model._crmQueuedSave = undefined;
            }
        });
        if (!this._matchesCrmSave(entry)) {
            throw new OfflineUnavailableError(getCrmOfflineReason("change_not_saved"));
        }
        const values = this._values;
        this._commitSave();
        this._crmRestoreValues(values, (this.model.crmProjection ??= []));
        return true;
    }

    _matchesCrmSave(entry) {
        if (!this.model._isCrmEntryCurrent(entry)) {
            return false;
        }
        const { model, method, args } = entry.value.request.params;
        const [ids, values] = args;
        const index = ids.indexOf(this.resId);
        const changes = method === "web_save_multi" ? values[index] : values;
        return (
            model === this.resModel &&
            PROJECTED_SAVES.has(method) &&
            (this.resId ? index >= 0 : entry.creates) &&
            deepEqual(changes, this._getChanges())
        );
    }

    _crmRestoreValues(values, restores) {
        const projected = this._values;
        const priorStatus = this.crmOfflineState;
        this.crmOfflineState = "pending";
        restores.push(() => {
            if (this._values === projected) {
                this._values = values;
                this.data = { ...values, ...this._changes };
                this._setEvalContext();
            }
            this.crmOfflineState = priorStatus;
        });
    }

    _crmProjectValues(values, restores) {
        const authoritative = this._values;
        this._values = { ...authoritative, ...this._parseServerValues(values) };
        this.data = { ...this._values, ...this._changes };
        this._setEvalContext();
        this._crmRestoreValues(authoritative, restores);
    }
}

export class CrmKanbanDynamicGroupList extends RelationalModel.DynamicGroupList {
    async moveRecords(recordIds, refId, targetGroupId) {
        const targetGroup = this.groups.find((group) => group.id === targetGroupId);
        const movedLeads = this.records.filter(
            (r) => recordIds.includes(r.id) && r.group !== targetGroup
        );

        const result = await super.moveRecords(...arguments);

        if (result !== false && targetGroup && movedLeads.length && hasStageGroup(this)) {
            const recordId = result?.crmStageRecordId ?? movedLeads[0].resId;
            if (recordId && !this.model.crmOffline?.isDegraded()) {
                await checkRainbowmanMessage(this.model.orm, this.model.effect, recordId);
            }
        }
    }

    async _moveRecords(recordIds, refId, targetGroupId) {
        const { crmOffline: crm } = this.model;
        if (!crm || this.model.orm.isSample) {
            return super._moveRecords(...arguments);
        }
        if (!crm.isPhoneOrApp() && !crm.isDegraded()) {
            const selected = new Set(recordIds);
            if (this.records.some(({ id, crmPlaceholder }) => crmPlaceholder && selected.has(id)) ||
                recordIds.some((id) => crm.pendingCreate(id))) {
                this.model.notification.add(getCrmOfflineReason("pending_create"), { type: "warning" });
                return false;
            }
            return super._moveRecords(...arguments);
        }
        const target = this.groups.find((group) => group.id === targetGroupId);
        const loaded = new Map(this.records.map((record) => [record.id, record]));
        const records = recordIds.map((id) => loaded.get(id));
        const placeholder = records.find((record) => record?.crmPlaceholder)?.crmPlaceholder;
        if (!crm.isDegraded() && !placeholder && !hasStageGroup(this)) {
            return super._moveRecords(...arguments);
        }
        if (!this._checkCrmDrop(records, target, placeholder)) {
            return false;
        }
        const moved = records.filter((record) => record.group !== target);
        if (!moved.length) {
            return !placeholder && !crm.isDegraded() ? super._moveRecords(...arguments) : false;
        }
        return this._saveCrmDrop(moved, target, refId, placeholder, recordIds);
    }

    _checkCrmDrop(records, target, placeholder) {
        if (
            this !== this.model.root ||
            !hasStageGroup(this) ||
            !target?.value ||
            !records.length ||
            records.some((record) => !record) ||
            new Set(records).size !== records.length ||
            (placeholder && records.length !== 1)
        ) {
            this.model.crmOffline.announce("not_available");
            return false;
        }
        return true;
    }

    async _saveCrmDrop(records, target, refId, placeholder, recordIds) {
        const { model, context } = this;
        const crm = model.crmOffline;
        const token = model.crmLoad;
        const ids = records.map((record) => record.crmPlaceholder ?? record.resId);
        const moves = placeholder
            ? [{ stage_id: target.value }]
            : records.map((record) => record._getChanges({ stage_id: stageValue(target) }));
        const [first] = moves;
        const multi = moves.some((values) => !deepEqual(first, values));
        const decision = crm.getWriteRoute(
            placeholder ? A.PENDING_STAGE_MOVE : A.STAGE_MOVE,
            this.crmStageMoveFacts(records, [target.value], placeholder, multi)
        );
        if (decision.status === S.ONLINE && !placeholder) {
            return super._moveRecords(recordIds, refId, target.id);
        }
        if (decision.status !== S.PROTECTED_WRITE || !model._canRefreshCrmLoad(token)) {
            crm.announce(decision.reason ?? "not_available");
            return false;
        }
        if (
            !placeholder &&
            !records.every((record) => record._checkValidity({ displayNotification: true }))
        ) {
            return false;
        }
        const [{ activeFields, fields, config }] = records;
        const kwargs = {
            context,
            specification: getFieldsSpec(activeFields, fields, getBasicEvalContext(config)),
        };
        if (placeholder) {
            const answer = await submitCrmOperation(model.crmOffline, model.offlinePlugin, {
                kind: "call_kw",
                dependency: placeholder,
                params: {
                    model: LEAD,
                    method: "web_save",
                    args: [ids, { stage_id: target.value }],
                    kwargs: { ...kwargs, context: { ...user.context, ...context } },
                },
            });
            if (answer.refused) {
                throw answer.error;
            }
            await model.refreshCrmOverlays();
            return false;
        }
        let result;
        try {
            result = multi
                ? await model.orm.webSaveMulti(LEAD, ids, moves, kwargs)
                : await model.orm.webSave(LEAD, ids, first, kwargs);
        } catch (error) {
            if (!(error instanceof CrmQueuedError) || error.entry.key !== model._crmQueuedSave?.key) {
                throw error;
            }
            if (model._isCrmEntryCurrent(error.entry)) {
                await model.refreshCrmOverlays();
            }
            return false;
        } finally {
            model._crmQueuedSave = undefined;
        }
        if (model.root !== this || !model._canRefreshCrmLoad(token)) {
            return false;
        }
        await this._applyCrmDrop(records, target, refId, result);
        return { crmStageRecordId: ids[0] };
    }

    async _applyCrmDrop(records, target, refId, values) {
        const byId = new Map(values.map((record) => [record.id, record]));
        const missing = records.filter(({ resId }) => !byId.has(resId));
        if (missing.length) {
            throw new FetchRecordError(missing.map(({ resId }) => resId));
        }
        this.model._clearCrmOverlays();
        const sources = new Set(records.map((record) => record.group));
        const ids = records.map((record) => record.id);
        for (const group of sources) {
            await group._removeRecords(ids);
        }
        const start = target.records.findIndex((record) => record.id === refId) + 1;
        records.forEach((record, index) => {
            record._setData(byId.get(record.resId));
            target._addRecord(record, start + index);
        });
        this.model.hooks.onSavedMulti(records);
        await Promise.all(
            [...sources]
                .filter(({ list }) => list.count > list.offset + list.limit)
                .map(({ list }) => list._load(list.offset, list.limit, list.orderBy, list.domain))
        );
    }

    crmSavedStageIds() {
        const { model } = this;
        const token = model.crmLoad;
        if (!model._canRefreshCrmLoad(token) || model._getCrmOverlayRoot(token) !== this || !hasStageGroup(this)) {
            return new Set();
        }
        const { config, searchModel } = model.env;
        const pipeline = searchModel?.getSavedPipeline?.();
        if (
            pipeline?.viewType !== "kanban" || pipeline.actionId !== config?.actionId ||
            pipeline.teamId !== (this.context.default_team_id || false) ||
            !deepEqual(pipeline.domain, this.domain) ||
            !deepEqual(pipeline.groupBy, this.groupBy)
        ) {
            return new Set();
        }
        return new Set(
            pipeline.extent?.columns
                ?.filter(({ value, folded }) => value && !folded)
                .map(({ value }) => value)
        );
    }

    crmStageMoveFacts(records, stageIds = [], placeholder, multi = false) {
        const { model } = this;
        const crm = model.crmOffline;
        const pendingCreate = Boolean(placeholder && crm.pendingCreate(placeholder));
        const loaded = new Set(this.records);
        const recordKnown = records.length > 0 && records.every((record) => {
            if (!loaded.has(record)) {
                return false;
            }
            return record.crmPlaceholder
                ? record.crmPlaceholder === placeholder && pendingCreate
                : Boolean(record.resId) && !crm.isLeadRevoked(record.resId);
        });
        const stages = this.crmSavedStageIds();
        const targetStageSaved = stageIds.length > 0 && stageIds.every((id) =>
            stages.has(id) && this.groups.some((group) => group.value === id && !group.isFolded)
        );
        return {
            groupBy: this.groupByField.name,
            canWrite:
                model.root === this &&
                model._canRefreshCrmLoad(model.crmLoad) &&
                model.crmCanEdit !== false &&
                !this.isDomainSelected &&
                !this.groupByField.readonly &&
                records.every(
                    (record) => !record?.activeFields.stage_id || !record._isReadonly("stage_id")
                ),
            recordKnown,
            recordsLoaded: recordKnown && new Set(records).size === records.length,
            targetStageSaved,
            stagesSaved: stages.size > 0,
            pendingCreate,
            multi,
        };
    }
}

CrmKanbanModel.Record = CrmKanbanRecord;
CrmKanbanModel.DynamicGroupList = CrmKanbanDynamicGroupList;
CrmKanbanModel.services = [...RelationalModel.services, "effect"];
