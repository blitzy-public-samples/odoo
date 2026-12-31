import {
    computed,
    effect as observe,
    onWillDestroy,
    proxy,
    signal,
    toRaw,
    untrack,
    useListener,
} from "@odoo/owl";
import { CrmQueuedError, makeCrmKeyedOrm, submitCrmOperation } from "@crm/offline/crm_keyed_orm";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
} from "@crm/offline/crm_offline_capabilities";
import {
    buildCrmPendingStageOperation,
    CRM_OFFLINE_HANDLER,
    getCrmLeadSaveEdits,
    projectCrmSaveValues,
    readCrmSaveChoices,
    SAVE_METHODS as PROJECTED_SAVES,
} from "@crm/offline/crm_offline_operations";
import {
    cacheCrmMany2XChoices,
    canPreviewCrmPipeline,
    crmPipelineReadErrorPolicy,
    handleCrmPipelineRefreshError,
    isCrmReadRetired,
    matchesCrmPipelineReadState,
    useCrmReadPresentation,
} from "@crm/offline/crm_offline_helper";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { checkRainbowmanMessage } from "@crm/views/check_rainbowman_message";
import { browser } from "@web/core/browser/browser";
import { ConnectionLostError } from "@web/core/network/rpc";
import { readCachedRPC, rpcWithReadScope } from "@web/core/network/rpc_cache";
import {
    markKeyedRevalidationRequest,
    OfflineUnavailableError,
} from "@web/core/offline/offline_plugin";
import { user } from "@web/core/user";
import { deepEqual, omit, pick } from "@web/core/utils/objects";
import { FetchRecordError } from "@web/model/relational_model/errors";
import { RelationalModel } from "@web/model/relational_model/relational_model";
import {
    getBasicEvalContext,
    getFieldsSpec,
    getGroupServerValue,
} from "@web/model/relational_model/utils";

const LEAD = "crm.lead";
const retiredCrmLoad = new Error("CRM kanban load retired");
const noBootSampleGroups = Object.freeze([]);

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

function hasInvalidCrmDropSelection(records, placeholder) {
    return (
        !records.length ||
        records.some((record) => !record) ||
        new Set(records).size !== records.length ||
        (placeholder && records.length !== 1)
    );
}

function* crmLoadedRecordBatches(list) {
    list = toRaw(list);
    const groups = toRaw(list?.groups);
    if (groups) {
        for (const group of groups) {
            const column = toRaw(group);
            if (!column.isFolded) {
                yield* crmLoadedRecordBatches(column.list);
            }
        }
    } else if (list) {
        yield toRaw(list.records);
    }
}

function hasDraggedCrmPlaceholder(list, recordIds) {
    let selected;
    for (const records of crmLoadedRecordBatches(list)) {
        if (
            records.some((record) => {
                const { id, crmPlaceholder } = toRaw(record);
                return crmPlaceholder && (selected ??= new Set(recordIds)).has(id);
            })
        ) {
            return true;
        }
    }
    return false;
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
        this.crmProjection = [];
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
            const reloading = this.crmLoad?.pending && this.crmLoad.revalidating;
            const revalidating =
                token?.revalidating ||
                (params.method === "read_progress_bar" &&
                    (this.crmReloadAfterRevalidation || reloading)) ||
                (!settings?.cache &&
                    reloading &&
                    ["web_read_group", "web_search_read"].includes(params.method));
            const send = revalidating
                ? (url, params, settings) =>
                      rpc(url, markKeyedRevalidationRequest(params), settings)
                : rpc;
            return token
                ? rpcWithReadScope(send, url, params, settings, token.isCurrentRead)
                : send(url, params, settings);
        };
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATED", () => void this._recoverCrmRead());
        void crmOffline.initialization.then(() => this._publishCrmPipeline());
        let { readRevision } = crmOffline.state;
        const stop = observe(() => {
            const revision = crmOffline.state.readRevision;
            if (revision !== readRevision) {
                readRevision = revision;
                untrack(() => void this._recoverCrmRead());
            }
            if (!this._needsCrmOverlayRefresh() && !this.crmOverlayRefresh) {
                return;
            }
            this.crmLoad?.held();
            this.isReady();
            crmOffline.offline.keyedRevision();
            crmOffline.state.awaitingScope;
            crmOffline.state.checking;
            crmOffline.ownerActive;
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

    async _recoverCrmRead() {
        const crm = this.crmOffline;
        const token = this.crmLoad;
        const revision = crm.state.readRevision;
        const pending = this.crmReadRecovery;
        if (!this.crmIsAlive() || (pending?.revision === revision && pending.token === token)) {
            return;
        }
        const recovery = (this.crmReadRecovery = { token, revision });
        try {
            await this.mutex.getUnlockedDef();
            if (token?.pending && token.held() && this._canRefreshCrmLoad(token)) {
                await token.completion;
            }
            if (this.crmReadRecovery !== recovery || !this.crmIsAlive()) {
                return;
            }
            if (
                token &&
                token === this.crmLoad &&
                !this.orm.isSample &&
                crm.canCapture() &&
                token.presentation() !== "pipeline_access_denied" &&
                (token.readFailed ||
                    (token.held() && !token.rendered) ||
                    !this._canRefreshCrmLoad(token))
            ) {
                this.crmReloadAfterRevalidation = token;
                const reload = this.load(token.searchParams);
                const replacement = this.crmLoad;
                token.followReplacement?.(reload);
                await reload;
                if (this.crmIsAlive() && replacement === this.crmLoad) {
                    this.notify();
                }
            }
            this._publishCrmPipeline();
        } finally {
            if (this.crmReadRecovery === recovery) {
                this.crmReadRecovery = null;
            }
        }
    }

    _getNextConfig(currentConfig, params) {
        if (!this.crmReloadAfterRevalidation || this.orm.isSample || !this.root?.isGrouped) {
            return super._getNextConfig(...arguments);
        }
        const root = this.root;
        const displayed = this.crmRootLoads.get(toRaw(root.config));
        if (!displayed?.rendered) {
            return super._getNextConfig(...arguments);
        }
        const crm = this.crmOffline;
        const { domain = currentConfig.domain, ...query } = params;
        if (
            crm.ownerActive &&
            displayed.ownerEpoch === crm.owner?.epoch &&
            deepEqual(displayed.companies, crm.companySelection) &&
            deepEqual(domain, currentConfig.domain)
        ) {
            const next = super._getNextConfig(currentConfig, query);
            if (
                deepEqual(next.groupBy, currentConfig.groupBy) &&
                deepEqual(next.orderBy, currentConfig.orderBy) &&
                deepEqual(next.context, currentConfig.context)
            ) {
                next.groups = Object.fromEntries(
                    root.groups.map(({ value, config }) => [
                        value,
                        { ...config, list: { ...config.list } },
                    ])
                );
                delete next.currentGroups;
                next.crmRevalidationOpening = true;
                return next;
            }
        }
        return super._getNextConfig(
            {
                ...currentConfig,
                groups: undefined,
                currentGroups: undefined,
                sendOpeningInfo: false,
            },
            params
        );
    }

    _cacheMany2X(config, data) {
        cacheCrmMany2XChoices(this.crmOffline, this.offlinePlugin, () =>
            super._cacheMany2X(config, data)
        );
    }

    _webReadGroup(config, cache) {
        if (config.crmRevalidationOpening) {
            delete config.crmRevalidationOpening;
            return super._webReadGroup({ ...config, sendOpeningInfo: true }, cache);
        }
        return super._webReadGroup(config, cache);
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
        const recoveringSavedRead =
            previous &&
            crm.isLoadCurrent(previous) &&
            (previous === this.crmRefreshRecovery || (previous.savedDiskOnly && previous.pending));
        this.crmRefreshRecovery = undefined;
        const token = crm.beginPipelineLoad(this.env.config);
        token.waitForKanbanMount = token.pipeline;
        token.revalidating = Boolean(reloadAfterRevalidation);
        token.replacingWithheldRoot = this.crmRootWithheld;
        token.diskData = new Map();
        token.presentation = signal(
            reloadAfterRevalidation && previous.held() ? "held_read" : null
        );
        token.held = () => token.presentation() === "held_read";
        token.waitingForOwner = crm.isDegraded() && !crm.owner;
        token.checkedScope = crm.checkingPipelineScope;
        token.onlinePreview = canPreviewCrmPipeline(crm, token);
        token.preserveRootOnDisconnect =
            reloadAfterRevalidation && this.isReady() && !this.crmPipelineMissing;
        token.ownerEpoch = crm.owner?.epoch;
        token.companies = [...crm.companySelection];
        token.teamId = config.context.default_team_id;
        token.savedDiskOnly = Boolean(
            !token.replacingWithheldRoot &&
                recoveringSavedRead &&
                previous.teamId === token.teamId &&
                crm.canUseSavedData()
        );
        this.crmRootLoads.set(config, token);
        this.crmRootLoad.set(token);
        this.crmPendingPipelineCapture = undefined;
        if (!cache) {
            token.networkOnly = token.replacingWithheldRoot || !crm.canUseSavedData();
            return cache;
        }
        const isCurrentRead = () =>
            this.crmIsAlive() &&
            token === this.crmLoad &&
            !token.readDenied &&
            token.readRevision === crm.state.readRevision &&
            !isCrmReadRetired(crm, token);
        token.isCurrentRead = isCurrentRead;
        token.ignoreInvalidatedHit = config.isRoot && !crm.isPhoneOrApp() && !crm.isDegraded();
        const options = {
            ...cache,
            ignoreConnectionLostOnHit: Boolean(config.groupBy.length),
            ignoreInvalidatedHit: token.ignoreInvalidatedHit,
            ...(this.offlinePlugin.isOffline() && { update: "once" }),
            noCache:
                token.replacingWithheldRoot ||
                token.checkedScope ||
                reloadAfterRevalidation ||
                reloadAfterReplay ||
                (!crm.canUseSavedData() && (cache.noCache || !token.onlinePreview)),
            onDiskRead: (reference) => token.diskData.set("root", reference),
            errorPolicy: crmPipelineReadErrorPolicy(
                crm,
                (error) => {
                    if (
                        !this._settleCrmGroupAccessError(config, token, error) &&
                        token.initialSource?.source !== "network" &&
                        this._canRefreshCrmLoad(token)
                    ) {
                        token.readFailed = true;
                        token.readDenied = true;
                        token.presentation.set("held_read");
                        crm.state.ages[token.channel] = null;
                    }
                },
                token.pipeline &&
                    ((error) => this._canSettleCrmGroupAccessError(config, token, error))
            ),
            onSource: (info) => {
                if (isCurrentRead()) {
                    token.initialSource ??= info;
                    if (info.source === "network") {
                        token.networkSource = info;
                    }
                }
            },
            onRefreshError: (error) => {
                if (!isCurrentRead()) {
                    return true;
                }
                if (
                    error instanceof ConnectionLostError &&
                    !token.savedExtent &&
                    crm.canUseSavedData()
                ) {
                    void this._restoreCrmPipelineAfterRefreshLoss(token);
                }
                return handleCrmPipelineRefreshError(crm, token, error);
            },
            callback: async (result, hasChanged) => {
                if (this._isCrmOnlineBootLoad(token) && !this._canUseDesktopBootNetwork(token)) {
                    await crm.waitForPipelineScope(token);
                    if (!crm.canCapture()) {
                        return;
                    }
                }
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
                try {
                    await cache.callback(result, hasChanged);
                } catch (error) {
                    if (error === retiredCrmLoad) {
                        return;
                    }
                    throw error;
                }
                if (!this._canRefreshCrmLoad(token)) {
                    return;
                }
                this._setCrmLoadSource(token, token.networkSource);
                const showingSamples =
                    this.orm.isSample || (this.useSampleModel && root !== this.root);
                if (
                    config.isRoot &&
                    token.networkSource?.source === "network" &&
                    !token.savedExtent &&
                    !token.savedDiskOnly &&
                    (!showingSamples || !hasChanged)
                ) {
                    token.networkRendered = true;
                }
                this._afterCrmLoad(token, {
                    root: showingSamples ? root : this.root,
                    capturePipeline: !showingSamples || !hasChanged,
                });
            },
        };
        token.networkOnly = options.noCache && !token.savedDiskOnly;
        this.crmRootLoads.set(options.onSource, token);
        return options;
    }

    _canSettleCrmGroupAccessError(config, token, error) {
        const crm = this.crmOffline;
        return (
            error?.exceptionName === "odoo.exceptions.AccessError" &&
            token.pipeline &&
            config.groupBy.length &&
            this._canRefreshCrmLoad(token) &&
            crm.isLoadCurrent(token) &&
            (token.replacingWithheldRoot ||
                token.revalidating ||
                token.held() ||
                crm.isDegraded() ||
                (crm.isPhoneOrApp() &&
                    token.initialSource &&
                    token.initialSource.source !== "network"))
        );
    }

    _settleCrmGroupAccessError(config, token, error) {
        if (!this._canSettleCrmGroupAccessError(config, token, error)) {
            return false;
        }
        token.readDenied = true;
        this.crmWithheldRootId = this.root?.id;
        token.presentation.set("pipeline_access_denied");
        this.crmOffline.state.ages[token.channel] = null;
        this._clearCrmOverlays();
        return true;
    }

    _canRefreshCrmLoad(token) {
        return (
            token &&
            !token.readDenied &&
            this.crmLoad === token &&
            this.crmIsAlive() &&
            this._canRefreshCrmScope(token)
        );
    }

    _canRefreshCrmScope(token) {
        const crm = this.crmOffline;
        return (
            (!crm.checkingPipelineScope || this._canUseDesktopBootNetwork(token)) &&
            !crm.revokedSelection &&
            (crm.isLoadCurrent(token) ||
                (!crm.owner &&
                    !crm.isDegraded() &&
                    token.generation === crm.generation &&
                    token.readRevision === crm.state.readRevision))
        );
    }

    _isCrmOnlineBootLoad(token) {
        const crm = this.crmOffline;
        return (
            crm.state.checkingOnlineBoot &&
            !crm.isDegraded() &&
            token === this.crmLoad &&
            this.crmIsAlive() &&
            crm.isLoadCurrent(token)
        );
    }

    _canUseDesktopBootNetwork(token) {
        const crm = this.crmOffline;
        return (
            crm.state.checkingOnlineBoot &&
            !crm.isPhoneOrApp() &&
            !crm.isDegraded() &&
            !token.savedExtent &&
            !token.savedDiskOnly &&
            !token.readFailed &&
            !token.readDenied &&
            (token.networkRendered ||
                (token.initialSource
                    ? token.initialSource.source === "network"
                    : token.networkOnly || token.networkSource?.source === "network"))
        );
    }

    _setCrmLoadSource(token, source) {
        if (source && this._canRefreshCrmLoad(token)) {
            token.loadedSource = source;
            if (!token.network) {
                this.crmOffline.cacheOptions(token).onSource(source);
            }
        }
    }

    _checkCrmRootSource(token) {
        this._checkCrmLoad(token);
        const source = token.initialSource ?? token.networkSource;
        if (source?.source === "network") {
            return;
        }
        const crm = this.crmOffline;
        const offlineSaved = crm.canUseSavedData() && !token.checkedScope && token.savedExtent;
        if (
            !offlineSaved &&
            (token.savedExtent ||
                (source && !(token.onlinePreview && canPreviewCrmPipeline(crm, token))))
        ) {
            token.readFailed = true;
            token.presentation.set("held_read");
            throw retiredCrmLoad;
        }
    }

    _checkCrmLoad(token, dispatching = false) {
        const crm = this.crmOffline;
        if (
            token &&
            (token !== this.crmLoad ||
                !this.crmIsAlive() ||
                token.readDenied ||
                token.generation !== crm.generation ||
                token.readRevision !== crm.state.readRevision ||
                (crm.owner &&
                    !(dispatching ? crm.isLoadCurrent(token) : this._canRefreshCrmScope(token))))
        ) {
            throw retiredCrmLoad;
        }
    }

    _createRoot(config, data) {
        const token = this.crmRootLoads?.get(config);
        if (token) {
            this._checkCrmRootSource(token);
            if (!token.savedExtent && !token.savedDiskOnly) {
                token.networkRendered =
                    (token.initialSource ?? token.networkSource)?.source === "network";
            }
        }
        return super._createRoot(config, data);
    }

    async _postprocessReadGroup(config, data) {
        const token = toRaw(this.root?.config) === toRaw(config) ? this.crmLoad : undefined;
        const result = await super._postprocessReadGroup(config, data);
        if (token) {
            if (this.crmOffline.checkingPipelineScope && !this._canUseDesktopBootNetwork(token)) {
                await this.crmOffline.waitForPipelineScope(token);
            }
            this._checkCrmLoad(token);
        }
        return result;
    }

    async load(params) {
        if (this.orm.isSample) {
            const { crmLoad: token, root } = this;
            if (
                token &&
                root?.hasData === false &&
                this.crmRootLoads.get(toRaw(root.config)) === token
            ) {
                token.sampleTransition = { root };
                if (this.crmOffline.isPhoneOrApp()) {
                    token.sampleTransition.snapshot = this._snapshotCrmPipeline(root, token);
                }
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
        token.searchParams = params;
        token.pending = true;
        token.completion = load
            .then(
                () => {
                    if (this._canRefreshCrmLoad(token)) {
                        token.rendered = true;
                        token.presentation.set(null);
                    }
                    this._afterCrmLoad(token, { cacheConfirmsRender: this.withCache });
                },
                (error) => {
                    if (error !== retiredCrmLoad) {
                        throw error;
                    }
                }
            )
            .finally(() => {
                token.pending = false;
            });
        const coldSavedBoot = crm.state.bootOffline && token.savedExtent && crm.canUseSavedData();
        const presentation = coldSavedBoot
            ? token.completion
            : this.crmPresentRead(token.completion, token, {
                  canWaitForNetwork: () => this._canUseDesktopBootNetwork(token),
                  onRelease: () => {
                      if (!token.rendered && !token.readDenied) {
                          token.presentation.set("held_read");
                      }
                  },
                  onLateRead: () => {
                      if (this._canRefreshCrmLoad(token)) {
                          this.notify();
                      }
                  },
              });
        if (this.isReady()) {
            return presentation;
        }
        const replacement = Promise.withResolvers();
        let nextLoad;
        token.followReplacement = (load) => {
            nextLoad = load;
            replacement.resolve(load);
        };
        return Promise.race([presentation.then(() => nextLoad), replacement.promise]);
    }

    exportState() {
        const state = super.exportState();
        if (
            this.crmOffline &&
            this.env.config?.actionXmlId === "crm.crm_lead_action_pipeline" &&
            this.root?.isGrouped
        ) {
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
                        if (config.isRoot) {
                            this._checkCrmRootSource(updateToken);
                        }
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
                capturePipeline:
                    !config.isMonoRecord &&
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
            const useSavedData = crm.canUseSavedData();
            const pageCache = this.withCache && {
                type: "disk",
                noCache: !useSavedData,
                ignoreConnectionLostOnHit: useSavedData,
                onDiskRead: (reference) =>
                    token.diskData.set(JSON.stringify(config.domain), reference),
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
        if (!token.replacingWithheldRoot && crm.canUseSavedData() && !token.savedExtent) {
            await this._restoreCrmPipelineConfig(config, token);
        }
        token.missingPipeline = crm.isDegraded() && !token.savedExtent;
        this.crmPipelineMissing = token.missingPipeline;
        if (crm.state.bootOffline && token.savedExtent && crm.canUseSavedData()) {
            this.initialSampleGroups ??= noBootSampleGroups;
        } else if (this.initialSampleGroups === noBootSampleGroups) {
            this.initialSampleGroups = undefined;
        }
        if (cache && token.missingPipeline) {
            cache = { ...cache, noCache: true };
        }
        try {
            const canTrackStageReplay =
                config.groupBy.length === 1 && config.groupBy[0] === "stage_id" && crm.canCapture();
            const flight = canTrackStageReplay && this.offlinePlugin.keyedSending();
            const activeKey = flight?.name === CRM_OFFLINE_HANDLER && flight.key;
            const trackStageReplay =
                canTrackStageReplay &&
                (activeKey || (crm.state.entries.length && crm.getStatus().pending));
            const team = config.context.default_team_id;
            if (trackStageReplay) {
                token.stageReplay = await this._readCrmStageReplay(token, team, activeKey);
                this._checkCrmLoad(token);
            }
            let data;
            let loss;
            try {
                data = await super._loadData(config, cache);
            } catch (error) {
                if (!(error instanceof ConnectionLostError)) {
                    throw error;
                }
                loss = error;
            }
            if (!cache && !loss) {
                token.networkSource = { source: "network", savedAt: Date.now() };
            }
            if (crm.checkingPipelineScope && !this._canUseDesktopBootNetwork(token)) {
                await crm.waitForPipelineScope(token);
            }
            this._checkCrmLoad(token);
            const cachedDuringLoss =
                token.initialSource && !token.networkSource && crm.canUseSavedData();
            if (
                (loss || cachedDuringLoss) &&
                cache &&
                !token.replacingWithheldRoot &&
                !token.savedExtent &&
                !token.savedDiskOnly &&
                crm.canUseSavedData()
            ) {
                token.savedDiskOnly = true;
                await this._restoreCrmPipelineConfig(config, token);
                if (!token.savedExtent) {
                    throw loss ?? new ConnectionLostError();
                }
                token.initialSource = undefined;
                token.networkSource = undefined;
                data = await super._loadData(config, cache);
            } else if (loss) {
                throw loss;
            }
            if (trackStageReplay && data.groups?.length) {
                const entries = await crm.getOverlays(token, {
                    ids: data.groups.flatMap(({ records }) => (records ?? []).map(({ id }) => id)),
                    stages: data.groups.map(({ value }) => value),
                    team,
                });
                this._checkCrmLoad(token);
                token.stageReplay = [
                    ...new Map(
                        [...token.stageReplay, ...entries].map((entry) => [entry.key, entry])
                    ).values(),
                ].sort((a, b) => a.seq - b.seq);
            }
            this._checkCrmRootSource(token);
            const source = token.initialSource ?? token.networkSource;
            if (
                source?.source !== "network" &&
                token.savedExtent?.columns?.length &&
                data.groups?.length
            ) {
                await this._restoreCrmExtent(
                    config,
                    data,
                    token.savedExtent,
                    token,
                    token.savedDiskOnly ? cache : undefined
                );
                this._checkCrmRootSource(token);
            }
            this._setCrmLoadSource(token, source);
            this.crmPipelineMissing = false;
            return data;
        } catch (error) {
            if (this._settleCrmGroupAccessError(config, token, error)) {
                throw retiredCrmLoad;
            }
            if (!(error instanceof ConnectionLostError)) {
                this._checkCrmLoad(token);
                throw error;
            }
            token.readFailed = true;
            if (
                !preserveInsecureRoot &&
                !token.preserveRootOnDisconnect &&
                this._canRefreshCrmLoad(token)
            ) {
                this.crmPipelineMissing = true;
            }
            throw retiredCrmLoad;
        }
    }

    async _readCrmStageReplay(token, team, activeKey) {
        const root = this.root;
        const overlays =
            hasStageGroup(root) && root.context.default_team_id === team
                ? this.crmOffline.getOverlays(token, {
                      ids: root.records.map(({ resId }) => resId).filter(Number.isInteger),
                      stages: root.groups.map(({ value }) => value),
                      team,
                  })
                : [];
        const active = activeKey
            ? this.offlinePlugin.keyedEntries(CRM_OFFLINE_HANDLER, { keys: [activeKey] })
            : [];
        const [entries, [sending]] = await Promise.all([overlays, active]);
        if (this._isCrmEntryCurrent(sending) && !entries.some(({ key }) => key === sending.key)) {
            return [...entries, sending].sort((a, b) => a.seq - b.seq);
        }
        return entries;
    }

    async _restoreCrmPipelineAfterRefreshLoss(token) {
        const crm = this.crmOffline;
        let recovery = token;
        try {
            await token.completion;
            if (!this._canRefreshCrmLoad(token) || token.savedExtent || !crm.canUseSavedData()) {
                return;
            }
            const search = this.env.searchModel;
            await search?.restoreSavedPipelineForLoad?.(token, token.teamId ?? false);
            if (!this._canRefreshCrmLoad(token) || !crm.canUseSavedData()) {
                return;
            }
            const saved = search?.getSavedPipeline?.();
            const root = this._getCrmOverlayRoot(token);
            const read = token.diskData.get("root");
            if (
                token.rendered &&
                root &&
                read &&
                token.loadedSource &&
                token.loadedSource.source !== "network" &&
                saved?.viewType === "kanban" &&
                saved.actionId === this.env.config.actionId &&
                saved.teamId === (token.teamId ?? false) &&
                saved.bootData?.some(
                    ({ table, key }) => table === read.table && key === read.key
                ) &&
                deepEqual(saved.readContext, root.context) &&
                deepEqual(saved.extent?.openingInfo, token.openingInfo) &&
                matchesCrmPipelineReadState(saved, this._snapshotCrmPipeline(root, token))
            ) {
                token.savedExtent = saved.extent;
                return;
            }
            this.crmRefreshRecovery = token;
            const load = this.load();
            recovery = this.crmLoad;
            await load;
            if (this._canRefreshCrmLoad(recovery)) {
                this.notify();
            }
        } catch {
            if (this._canRefreshCrmLoad(recovery)) {
                crm.announce("held_read");
            }
        }
    }

    async _restoreCrmPipelineConfig(config, token) {
        const search = this.env.searchModel;
        let saved = search?.getSavedPipeline?.();
        const restoration = !saved && search?.restoreSavedPipelineForLoad?.(token);
        if (restoration) {
            saved = await restoration;
            this._checkCrmLoad(token);
        }
        if (
            saved?.viewType !== "kanban" ||
            saved.actionId !== this.env.config.actionId ||
            !saved.extent ||
            !this.crmOffline.canUseSavedData()
        ) {
            return;
        }
        const { limit, offset } = saved.extent;
        token.savedExtent = saved.extent;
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
                const value = getGroupServerValue(
                    groupConfig.fields[groupConfig.groupByFieldName],
                    group.value
                );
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
                    Object.assign(
                        group,
                        groupConfig.list.groupBy.length ? { groups: [] } : { records: [] }
                    );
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

    _crmPipelineColumns(root, useUnprojected = false) {
        return (toRaw(toRaw(root).groups) ?? []).map((group) => {
            group = toRaw(group);
            const list = toRaw(group.list);
            const records = toRaw(group.records);
            const unprojected = toRaw(group.crmUnprojectedRecords) ?? records;
            let loadedCount = 0;
            for (const record of unprojected) {
                if (Number.isInteger(toRaw(record).resId)) {
                    loadedCount++;
                }
            }
            return {
                value: getGroupServerValue(group.groupByField, group.value),
                count: useUnprojected
                    ? group.count + unprojected.length - records.length
                    : group.count,
                loadedCount,
                offset: list.offset,
                limit: list.limit,
                folded: group.isFolded,
            };
        });
    }

    _afterCrmLoad(
        token,
        { cacheConfirmsRender = false, capturePipeline = true, root = this.root } = {}
    ) {
        if (!token || (cacheConfirmsRender && token.cacheCallback)) {
            return;
        }
        const crm = this.crmOffline;
        const canRefresh = this._canRefreshCrmLoad(token);
        const source = cacheConfirmsRender ? token.initialSource : token.networkSource;
        if (!canRefresh && !(source?.source === "network" && this._isCrmOnlineBootLoad(token))) {
            return;
        }
        if (canRefresh && token.network && token.stageReplay) {
            if (crm.isCurrent(token.generation) && crm.canCapture()) {
                this._trackCrmStageReplay(root, token.stageReplay, token);
            }
            token.stageReplay = undefined;
        }
        if (
            capturePipeline &&
            source?.source === "network" &&
            this.env.config?.actionId &&
            this._isCrmPipelineCaptureRoot(token, root)
        ) {
            if (canRefresh && this.crmProjection?.length) {
                this._clearCrmOverlays();
            }
            const capture = { token, root, source, provenanceRevision: crm.provenanceRevision };
            if (crm.isPhoneOrApp()) {
                const sample = token.sampleTransition;
                capture.snapshot =
                    (sample?.root === root && sample.snapshot) ||
                    this._snapshotCrmPipeline(root, token);
            }
            this.crmPendingPipelineCapture = capture;
            this._publishCrmPipeline();
        }
        if (canRefresh && (this._needsCrmOverlayRefresh() || this.crmOverlayRefresh)) {
            void this.refreshCrmOverlays();
        }
    }

    _isCrmPipelineCaptureRoot(token, root) {
        if (this.orm.isSample || this.useSampleModel) {
            const config = toRaw(this.root?.config);
            if (this.crmRootLoads.get(config) !== token) {
                const sample = token.sampleTransition;
                return sample && sample.config === config && sample.root === root;
            }
        }
        return root === this.root;
    }

    _snapshotCrmPipeline(root, token, useUnprojected = false) {
        root = toRaw(root);
        const { domain, groupBy, orderBy, context: readContext } = toRaw(root.config);
        const leadIds = [];
        const collect = (list, parent) => {
            const groups = toRaw(list.groups);
            if (groups) {
                for (const group of groups) {
                    const column = toRaw(group);
                    if (!column.isFolded) {
                        collect(toRaw(column.list), column);
                    }
                }
            } else {
                const original = useUnprojected && parent?.crmUnprojectedRecords;
                for (const record of toRaw(original || (parent ? parent.records : list.records))) {
                    const { resId } = toRaw(record);
                    if (Number.isInteger(resId)) {
                        leadIds.push(resId);
                    }
                }
            }
        };
        collect(root);
        return {
            extent: {
                columns: this._crmPipelineColumns(root, useUnprojected),
                offset: root.offset,
                limit: root.limit,
                openingInfo: token.openingInfo,
            },
            leadIds,
            domain,
            groupBy,
            orderBy,
            readContext,
        };
    }

    confirmCrmPipelineRender(token, root) {
        if (token !== this.crmLoad || root !== this.root) {
            return;
        }
        if (!token.kanbanMounted) {
            token.kanbanMounted = true;
            const prime = token.primeAfterKanbanMount;
            delete token.primeAfterKanbanMount;
            prime?.();
        }
        if (token.kanbanRenderedRoot !== root) {
            token.kanbanRenderedRoot = root;
            if (!this.crmOffline.isPhoneOrApp()) {
                this._publishCrmPipeline();
            }
        }
    }

    _publishCrmPipeline() {
        const capture = this.crmPendingPipelineCapture;
        if (!capture) {
            return;
        }
        if (capture.snapshot) {
            this._recordCrmPipelineCapture(capture);
            return;
        }
        const { token } = capture;
        if (token.revalidating || token.checkedScope) {
            if (this._hasCrmPipelineRender(token)) {
                queueMicrotask(() => this._recordCrmPipelineCapture(capture));
            }
            return;
        }
        if (!this.crmPipelineCaptureScheduled && this._hasCrmPipelineRender(token)) {
            this.crmPipelineCaptureScheduled = true;
            const publish = () => {
                this.crmPipelineCaptureScheduled = false;
                const latest = this.crmPendingPipelineCapture;
                if (latest && this._hasCrmPipelineRender(latest.token)) {
                    this._recordCrmPipelineCapture(latest);
                }
            };
            if (browser.requestIdleCallback) {
                browser.requestIdleCallback(publish);
            } else {
                queueMicrotask(publish);
            }
        }
    }

    _hasCrmPipelineRender(token) {
        return token.pipeline && !this.orm.isSample && token.kanbanRenderedRoot === this.root;
    }

    _recordCrmPipelineCapture(capture) {
        if (capture !== this.crmPendingPipelineCapture) {
            return;
        }
        const { token, root, source, snapshot, provenanceRevision } = capture;
        const crm = this.crmOffline;
        if (
            !this.crmIsAlive() ||
            token !== this.crmLoad ||
            token.readDenied ||
            !this._isCrmPipelineCaptureRoot(token, root) ||
            token.generation !== crm.generation ||
            token.readRevision !== crm.state.readRevision ||
            (!snapshot &&
                (token.readFailed ||
                    token.networkSource?.savedAt !== source.savedAt ||
                    token.transportLoss !== crm.state.transportLoss ||
                    provenanceRevision !== crm.provenanceRevision))
        ) {
            this.crmPendingPipelineCapture = undefined;
            return;
        }
        if (!crm.ownerActive || !crm.isLoadCurrent(token) || !crm.canCapture()) {
            return;
        }
        this.crmPendingPipelineCapture = undefined;
        this._setCrmLoadSource(token, source);
        if (token.network) {
            const pipeline = snapshot ?? this._snapshotCrmPipeline(root, token, true);
            void this.env.searchModel?.recordPipelineRender?.(
                { ...pipeline, savedAt: source.savedAt },
                token
            );
        }
    }

    _isCrmEntryCurrent(entry) {
        const crm = this.crmOffline;
        const owner = crm?.owner;
        const params = entry?.value.request.params;
        return (
            entry?.state === "pending" &&
            params?.model === LEAD &&
            PROJECTED_SAVES.has(params.method) &&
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
            ids.length &&
            hasStageGroup(root) &&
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
        return projection &&
            this.crmOffline.isLoadCurrent(projection.token) &&
            this._canRefreshCrmLoad(projection.token)
            ? projection.cards
            : [];
    }

    get crmRootWithheld() {
        return this.crmWithheldRootId !== undefined && this.root?.id === this.crmWithheldRootId;
    }

    _getCrmOverlayRoot(token) {
        const root = this.root;
        if (
            root &&
            this.isReady() &&
            !this.crmRootWithheld &&
            !token.held() &&
            !this.crmPipelineMissing &&
            root.context.default_team_id === token.teamId
        ) {
            return root;
        }
        return null;
    }

    _clearCrmOverlays() {
        this.crmRecoveryProjection?.set(null);
        const projection = (this.crmProjection ??= []);
        for (let i = projection.length - 1; i >= 0; i--) {
            projection[i]();
        }
        projection.length = 0;
    }

    _needsCrmOverlayRefresh() {
        const crm = this.crmOffline;
        const { entries } = crm.state;
        return (
            crm.isDegraded() ||
            entries.length ||
            this.crmProjection?.length ||
            this.crmReplay ||
            this.crmRecoveryProjection()
        );
    }

    async refreshCrmOverlays({ queuedMove = false } = {}) {
        if (!queuedMove && !this._needsCrmOverlayRefresh()) {
            this.crmOverlayRefresh = undefined;
            return;
        }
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
            void this.mutex.exec(() => token === this.crmLoad && this.crmIsAlive() && this.load());
        }
        if (!token || !current() || this.orm.isSample) {
            this._clearCrmOverlays();
            return;
        }
        if (!queuedMove && !crm.isDegraded() && !this.crmProjection?.length && !this.crmReplay) {
            const { pending, rejected } = crm.getStatus();
            if (!pending && !rejected) {
                return;
            }
        }
        const loadedIds = new Set();
        for (const records of crmLoadedRecordBatches(root)) {
            for (const record of records) {
                const { resId } = toRaw(record);
                if (Number.isInteger(resId)) {
                    loadedIds.add(resId);
                }
            }
        }
        const grouped = hasStageGroup(root);
        const team = token.teamId;
        const creates = grouped
            ? []
            : crm
                  .getEntries()
                  .filter(({ key, action }) => action === "create" && crm.pendingCreate(key))
                  .map(({ key }) => key);
        const replay = this._getCrmReplay(token);
        const moves = grouped ? [...replay.moves.keys()] : [];
        const [overlays, recovery, rewritten] = await Promise.all([
            crm.getOverlays(token, {
                ids: [...loadedIds, ...creates],
                stages: grouped ? [undefined, ...root.groups.map(({ value }) => value)] : [],
                team,
            }),
            creates.length
                ? this.offlinePlugin.keyedEntries(CRM_OFFLINE_HANDLER, { keys: creates })
                : [],
            moves.length
                ? this.offlinePlugin.keyedEntries(CRM_OFFLINE_HANDLER, { keys: moves })
                : [],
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
            Array.from(
                getCrmLeadSaveEdits(value, (id) => loadedIds.has(id)),
                ([, patch]) => patch
            )
        );
        const choices = await readCrmSaveChoices(this.offlinePlugin, patches, {
            salespeople:
                this.env.crmKanbanController?.crmSavedSalespeople ??
                crm.getPrimedList("salespeople"),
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
        if (root && crm.getStatus().rejected) {
            this._projectCrmRefusals(root);
        }
        if (replay.keys.size) {
            this.crmReplay = replay;
        }
    }

    _getCrmReplay(token) {
        const replay = this.crmReplay;
        return replay && this._isCrmReplayScope(replay)
            ? replay
            : {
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
        const stages = new Map(
            root.groups.filter(({ value }) => value).map((group) => [group.value, group])
        );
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
                if (
                    "stage_id" in patch &&
                    records.get(id).group.value !== patch.stage_id &&
                    !this.crmOffline.isLeadRevoked(id)
                ) {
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

    _projectCrmRefusals(root) {
        const records = root.records.filter(
            ({ resId, crmOfflineState }) => Number.isInteger(resId) && !crmOfflineState
        );
        const refused = this.crmOffline.getRefusedEditLeadIds(records.map(({ resId }) => resId));
        for (const record of records) {
            if (refused.has(record.resId)) {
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
        const savedTagChoices = new Map();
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
                replay.keys.add(key);
                if (this.offlinePlugin.isKeyedFirstAttempt(key)) {
                    continue;
                }
                const record = this._projectCrmCreate(entry, placement.target, layouts);
                loaded.set(key, record);
                creates.set(key, entry);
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
                this._projectCrmSave(
                    loaded.get(id),
                    patch,
                    stages,
                    layouts,
                    choices,
                    savedTagChoices
                );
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
        const {
            args,
            kwargs: { context },
        } = entry.value.request.params;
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

    _projectCrmSave(record, patch, stages, layouts, choices, savedTagChoices) {
        const stage = stages.get(patch.stage_id);
        if (stages.size && "stage_id" in patch && stage !== record.group) {
            const group = record.group;
            moveRecord(record, stage, layouts);
            this.crmProjection.push(() => (record.group = group));
        }
        const data = {
            ...record.data,
            ...(stage && { stage_id: stageValue(stage) }),
            ...(patch.tag_ids &&
                record.data.tag_ids && {
                    tag_ids: record.data.tag_ids.records.map((tag) => ({
                        ...tag.data,
                        id: tag.resId,
                    })),
                }),
        };
        let saveChoices = choices;
        if (patch.tag_ids && data.tag_ids) {
            if (!savedTagChoices.has(record)) {
                const savedTags = new Map(data.tag_ids.map((tag) => [tag.id, tag]));
                savedTagChoices.set(record, {
                    ...choices,
                    tag_ids: { get: (id) => savedTags.get(id) ?? choices.tag_ids.get(id) },
                });
            }
            saveChoices = savedTagChoices.get(record);
        }
        const values = projectCrmSaveValues(data, patch, saveChoices);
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
    setup(config, data, options) {
        const record = toRaw(this);
        const { model } = record;
        if (model.crmOffline?.state.bootOffline && model.crmLoad?.loadedSource?.source === "disk") {
            if (
                options?.group &&
                config.resModel === LEAD &&
                config.mode === "readonly" &&
                config.resId &&
                model.env.config?.crmAwaitBootData &&
                model.env.crmKanbanController?.uiService.isSmall
            ) {
                record._setEvalContext = record._deferCrmEvalContext;
            }
            return super.setup.call(record, config, data, options);
        }
        const crm = model.crmOffline;
        if (
            options?.group &&
            config.resModel === LEAD &&
            config.mode === "readonly" &&
            Number.isInteger(config.resId) &&
            config.resId > 0 &&
            !model.orm.isSample &&
            crm &&
            !crm.isPhoneOrApp() &&
            !crm.isDegraded()
        ) {
            return super.setup.call(record, config, data, options);
        }
        return super.setup(...arguments);
    }

    _deferCrmEvalContext() {
        const record = this;
        const contexts = {
            evalContext: record.evalContext,
            evalContextWithVirtualIds: record.evalContextWithVirtualIds,
        };
        record._setEvalContext = function () {
            delete record._setEvalContext;
            for (const key in contexts) {
                delete record[key];
                record[key] = contexts[key];
            }
            superSetEvalContext.call(this);
        };
        const superSetEvalContext = super._setEvalContext;
        for (const key in contexts) {
            Object.defineProperty(record, key, {
                configurable: true,
                enumerable: true,
                get() {
                    record._setEvalContext();
                    return record[key];
                },
            });
        }
    }

    _createStaticListDatapoint() {
        // Related records and their update callbacks must retain the reactive parent.
        return super._createStaticListDatapoint.apply(proxy(this), arguments);
    }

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
        const savedChoice =
            salesperson &&
            isCurrent() &&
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
                ...(field === "user_id" &&
                    salesperson && {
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
        const textValues = pick(this._textValues, ...Object.keys(this._changes));
        this._commitSave();
        this._crmRestoreValues(values, textValues, (this.model.crmProjection ??= []));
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

    _crmRestoreValues(values, textValues, restores) {
        const projected = this._values;
        const previousTextValues = pick(this._initialTextValues, ...Object.keys(textValues));
        const applyTextValues = (values) => {
            Object.assign(this._initialTextValues, values);
            Object.assign(this._textValues, omit(values, ...Object.keys(this._changes)));
        };
        applyTextValues(textValues);
        const priorStatus = this.crmOfflineState;
        this.crmOfflineState = "pending";
        restores.push(() => {
            if (this._values === projected) {
                this._values = values;
                this.data = { ...values, ...this._changes };
                applyTextValues(previousTextValues);
                this._setEvalContext();
            }
            this.crmOfflineState = priorStatus;
        });
    }

    _crmProjectValues(values, restores) {
        const authoritative = this._values;
        this._values = { ...authoritative, ...this._parseServerValues(values) };
        this.data = { ...this._values, ...this._changes };
        this._crmRestoreValues(authoritative, this._getTextValues(values), restores);
        this._setEvalContext();
    }
}

export class CrmKanbanDynamicGroupList extends RelationalModel.DynamicGroupList {
    crmRecordsById = computed(() => new Map(this.records.map((record) => [record.id, record])));

    async moveRecords(recordIds, refId, targetGroupId) {
        let movedLead;
        if (hasStageGroup(this)) {
            const targetGroup = this.groups.find((group) => group.id === targetGroupId);
            if (targetGroup) {
                for (const records of crmLoadedRecordBatches(this)) {
                    movedLead = records.find((record) => {
                        const { id, group } = toRaw(record);
                        return recordIds.includes(id) && toRaw(group) !== toRaw(targetGroup);
                    });
                    if (movedLead) {
                        break;
                    }
                }
            }
        }

        const result = await super.moveRecords(...arguments);

        if (result !== false && movedLead && hasStageGroup(this)) {
            const recordId = result?.crmStageRecordId ?? movedLead.resId;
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
            if (
                recordIds.some((id) => crm.pendingCreate(id)) ||
                (this.model.crmProjection?.length !== 0 &&
                    hasDraggedCrmPlaceholder(this, recordIds))
            ) {
                this.model.notification.add(getCrmOfflineReason("pending_create"), {
                    type: "warning",
                });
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
            hasInvalidCrmDropSelection(records, placeholder)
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
        const moves = placeholder
            ? []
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
        const specification = getFieldsSpec(activeFields, fields, getBasicEvalContext(config));
        if (placeholder) {
            const op = buildCrmPendingStageOperation({
                placeholder,
                stageId: target.value,
                stageLabel: target.displayName,
                context,
                specification,
            });
            const answer = await submitCrmOperation(crm, model.offlinePlugin, op);
            if (answer.refused) {
                throw answer.error;
            }
            await model.refreshCrmOverlays();
            return false;
        }
        const ids = records.map((record) => record.resId);
        const kwargs = { context, specification };
        let result;
        try {
            result = multi
                ? await model.orm.webSaveMulti(LEAD, ids, moves, kwargs)
                : await model.orm.webSave(LEAD, ids, first, kwargs);
        } catch (error) {
            if (
                !(error instanceof CrmQueuedError) ||
                error.entry.key !== model._crmQueuedSave?.key
            ) {
                throw error;
            }
            if (model._isCrmEntryCurrent(error.entry)) {
                await model.refreshCrmOverlays({ queuedMove: true });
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
        if (
            !model._canRefreshCrmLoad(token) ||
            model._getCrmOverlayRoot(token) !== this ||
            !hasStageGroup(this)
        ) {
            return new Set();
        }
        const { config, searchModel } = model.env;
        const pipeline = searchModel?.getSavedPipeline?.();
        if (
            pipeline?.viewType !== "kanban" ||
            pipeline.actionId !== config?.actionId ||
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
        const loaded = this.crmRecordsById();
        const recordKnown =
            records.length > 0 &&
            records.every((record) => {
                if (!record || loaded.get(record.id) !== record) {
                    return false;
                }
                return record.crmPlaceholder
                    ? record.crmPlaceholder === placeholder && pendingCreate
                    : Boolean(record.resId) && !crm.isLeadRevoked(record.resId);
            });
        const stages = this.crmSavedStageIds();
        const targetStageSaved =
            stageIds.length > 0 &&
            stageIds.every(
                (id) =>
                    stages.has(id) &&
                    this.groups.some((group) => group.value === id && !group.isFolded)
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
