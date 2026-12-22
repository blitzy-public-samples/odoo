import { effect as observe, onWillDestroy, useListener } from "@odoo/owl";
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
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { checkRainbowmanMessage } from "@crm/views/check_rainbowman_message";
import { ConnectionLostError } from "@web/core/network/rpc";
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
    if (source) {
        const from = layouts.get(source);
        const index = from.indexOf(record);
        if (index !== -1) {
            from.splice(index, 1);
        }
    }
    if (target) {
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
            return rpc(url, params, settings);
        };
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATED", () => {
            const token = this.crmLoad;
            void this.mutex.getUnlockedDef().then(async () => {
                if (
                    token &&
                    token === this.crmLoad &&
                    this.crmIsAlive() &&
                    !this.orm.isSample &&
                    crmOffline.canCapture() &&
                    !this._canRefreshCrmLoad(token)
                ) {
                    this.crmReloadAfterRevalidation = token;
                    await this.load(token.pendingParams);
                    if (this.crmIsAlive()) {
                        this.notify();
                    }
                }
            });
        });
        const stop = observe(() => {
            crmOffline.offline.keyedRevision();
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

    _getCacheParams(config, rootLoadProm) {
        const cache = super._getCacheParams(...arguments);
        if (!this.crmOffline || this.orm.isSample) {
            return cache;
        }
        const reloadAfterRevalidation =
            this.crmReloadAfterRevalidation && this.crmReloadAfterRevalidation === this.crmLoad;
        this.crmReloadAfterRevalidation = null;
        const crm = this.crmOffline;
        const token = crm.beginLoad("view");
        token.waitingForOwner = crm.isDegraded() && !crm.owner;
        token.awaitingScope = crm.state.awaitingScope || crm.state.checking;
        token.preserveRootOnDisconnect =
            reloadAfterRevalidation && this.isReady() && !this.crmPipelineMissing;
        this.crmRootLoads.set(config, token);
        this.crmLoad = token;
        if (!cache) {
            return cache;
        }
        const { onSource } = crm.cacheOptions(token);
        const options = {
            ...cache,
            ignoreOfflineRefreshError: true,
            ...(crm.canUseSavedData() && { noCache: false }),
            ...((reloadAfterRevalidation || token.awaitingScope) && { noCache: true }),
            onSource: (info) => {
                cache.onSource?.(info);
                if (this._canRefreshCrmLoad(token)) {
                    onSource(info);
                }
            },
            callback: async (result, hasChanged) => {
                if (!this._canRefreshCrmLoad(token)) {
                    return;
                }
                await rootLoadProm;
                if (!this._canRefreshCrmLoad(token)) {
                    return;
                }
                if (hasChanged) {
                    this._clearCrmOverlays();
                }
                await cache.callback(result, hasChanged);
                this._afterCrmLoad(token);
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
            !token.awaitingScope &&
            !crm.state.awaitingScope &&
            !crm.state.checking &&
            (crm.isLoadCurrent(token) || (!crm.owner && !crm.isDegraded()))
        );
    }

    _checkCrmLoad(token) {
        if (token && this.crmOffline.owner && !this._canRefreshCrmLoad(token)) {
            throw retiredCrmLoad;
        }
    }

    _createRoot(config, data) {
        this._checkCrmLoad(this.crmRootLoads?.get(config));
        return super._createRoot(config, data);
    }

    async load(params) {
        const load = super.load(params);
        const token = !this.orm.isSample && this.crmLoad;
        if (token) {
            token.pendingParams = params;
        }
        try {
            await load;
        } catch (error) {
            if (error !== retiredCrmLoad) {
                throw error;
            }
            return;
        }
        if (token) {
            token.pendingParams = undefined;
            this._afterCrmLoad(token, { cacheConfirmsRender: this.withCache });
        }
    }

    hasData() {
        return (
            this.crmOffline?.isDegraded() ||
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
            };
            return super._loadData(config, cache || pageCache || undefined);
        }
        this._checkCrmLoad(token);
        const preserveInsecureRoot =
            !crm.secureContext && !crm.owner && this.isReady() && !this.crmPipelineMissing;
        if (preserveInsecureRoot && crm.isDegraded()) {
            throw retiredCrmLoad;
        }
        const saved = crm.canUseSavedData() && this.env.searchModel?.getSavedPipeline?.();
        this.crmPipelineMissing = crm.isDegraded() && !saved;
        if (this.crmPipelineMissing) {
            return this._emptyCrmData(config);
        }
        if (saved?.extent && !token.savedExtent) {
            const { limit, offset } = saved.extent;
            token.savedExtent = saved.extent;
            Object.assign(config, { limit, offset, domain: saved.domain, orderBy: saved.orderBy });
        }
        try {
            if (
                config.groupBy[0] === "stage_id" &&
                crm.canCapture() &&
                (this.offlinePlugin.keyedSending()?.name === CRM_OFFLINE_HANDLER ||
                    crm.state.entries.some(({ state }) => state === "pending"))
            ) {
                token.stageReplay = await crm.getOverlays(token);
                if (!this._canRefreshCrmLoad(token) || !crm.isLoadCurrent(token)) {
                    throw retiredCrmLoad;
                }
            }
            const data = await super._loadData(config, cache);
            this._checkCrmLoad(token);
            if (!cache && this._canRefreshCrmLoad(token) && !crm.isDegraded()) {
                token.network = true;
            }
            if (token.savedExtent && crm.canUseSavedData()) {
                await this._restoreCrmExtent(config, data, token.savedExtent, token);
                this._checkCrmLoad(token);
            }
            return data;
        } catch (error) {
            this._checkCrmLoad(token);
            if (!(error instanceof ConnectionLostError) || !crm.isDegraded()) {
                throw error;
            }
            if (preserveInsecureRoot || token.preserveRootOnDisconnect) {
                throw retiredCrmLoad;
            }
            if (this._canRefreshCrmLoad(token)) {
                this.crmPipelineMissing = true;
            }
            return this._emptyCrmData(config);
        }
    }

    _emptyCrmData(config) {
        return config.groupBy.length ? { groups: [], length: 0 } : { records: [], length: 0 };
    }

    async _restoreCrmExtent(config, data, { columns }, token) {
        const extents = new Map(columns.map((column) => [column.value, column]));
        await Promise.all(
            (data.groups ?? []).map(async (group) => {
                const groupConfig = config.groups[group.value];
                const saved = extents.get(
                    getGroupServerValue(
                        groupConfig.fields[groupConfig.groupByFieldName],
                        group.value
                    )
                );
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
                    const page = await this._loadData(pageConfig);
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

    _afterCrmLoad(token, { cacheConfirmsRender = false } = {}) {
        if (!token || (cacheConfirmsRender && token.network) || !this._canRefreshCrmLoad(token)) {
            return;
        }
        if (token.network && token.stageReplay) {
            if (this.crmOffline.canCapture()) {
                this._trackCrmStageReplay(this.root, token.stageReplay);
            }
            token.stageReplay = undefined;
        }
        if (token.network && this.crmOffline.canCapture() && this.env.config?.actionId) {
            if (this.crmProjection?.length) {
                this._clearCrmOverlays();
            }
            const root = this.root;
            const columns = (root.groups ?? []).map((group) => ({
                value: getGroupServerValue(group.groupByField, group.value),
                count: group.count,
                loadedCount: group.records.length,
                offset: group.list.offset,
                limit: group.list.limit,
                folded: group.isFolded,
            }));
            const leadIds = root.records.map(({ resId }) => resId).filter(Number.isInteger);
            void this.env.searchModel?.recordPipelineRender?.(
                {
                    extent: {
                        columns,
                        offset: root.offset,
                        limit: root.limit,
                        openingInfo: token.openingInfo,
                    },
                    leadIds,
                    orderBy: root.config.orderBy,
                    savedAt: Date.now(),
                },
                token
            );
        }
        void this.refreshCrmOverlays();
    }

    _isCrmEntryCurrent(entry) {
        const crm = this.crmOffline;
        const owner = crm?.owner;
        return (
            entry?.state === "pending" &&
            crm.ownerActive &&
            owner &&
            entry.db === owner.db &&
            entry.uid === owner.uid &&
            entry.epoch === owner.epoch &&
            deepEqual(
                entry.value.request.params.kwargs.context.allowed_company_ids,
                user.context.allowed_company_ids
            )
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
            hasStageGroup(root) &&
            patches.every((patch) => Object.keys(patch).length === 1 && "stage_id" in patch)
        ) {
            const target = root.groups.find((group) => group.value === patches[0].stage_id);
            return {
                ...root.crmStageMoveFacts(records, target, dependency, multi),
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

    _clearCrmOverlays() {
        for (const restore of (this.crmProjection ?? []).reverse()) {
            restore();
        }
        this.crmProjection = [];
    }

    async refreshCrmOverlays() {
        const crm = this.crmOffline;
        const token = this.crmLoad;
        const root = this.root;
        const revision = this.offlinePlugin.keyedRevision();
        const refresh = (this.crmOverlayRefresh = {});
        const current = () =>
            this.crmOverlayRefresh === refresh &&
            root === this.root &&
            token === this.crmLoad &&
            this.crmIsAlive() &&
            crm.isLoadCurrent(token) &&
            !crm.state.checking &&
            !crm.state.awaitingScope &&
            revision === this.offlinePlugin.keyedRevision();
        if (!root || !token || !current() || this.orm.isSample || this.crmPipelineMissing) {
            this._clearCrmOverlays();
            if (token?.waitingForOwner && this.crmPipelineMissing && crm.canUseSavedData()) {
                token.waitingForOwner = false;
                void this.mutex.exec(
                    () => token === this.crmLoad && this.crmIsAlive() && this.load()
                );
            }
            return;
        }
        if (this.crmReplay && !this._isCrmReplayScope(this.crmReplay)) {
            this.crmReplay = null;
        }
        if (!revision && !this.crmProjection?.length && !this.crmReplay) {
            return;
        }
        const entries = await crm.getOverlays(token);
        if (!current()) {
            return;
        }
        const loadedIds = new Set(root.records.map(({ resId }) => resId));
        const patches = entries.flatMap(({ value }) =>
            Array.from(getCrmLeadSaveEdits(value, (id) => loadedIds.has(id)), ([, patch]) => patch)
        );
        const choices = await readCrmSaveChoices(this.offlinePlugin, patches);
        if (!current()) {
            return;
        }
        this._clearCrmOverlays();
        const pending = new Set(entries.map(({ key }) => key));
        const replay = this.crmReplay;
        if (replay && crm.canCapture() && [...replay.keys].some((key) => !pending.has(key))) {
            void this.mutex.exec(() => this._refreshCrmAfterReplay(root, token, replay));
            return;
        }
        if (entries.length) {
            this._trackCrmReplay(this._projectCrmEntries(root, entries, choices));
        }
        this._projectCrmRefusals(root, crm.state.entries);
    }

    _trackCrmStageReplay(root, entries) {
        const stages = new Map(root.groups.map((group) => [group.value, group]));
        const records = new Map(root.records.map((record) => [record.resId, record]));
        const creates = new Set();
        const keys = new Set();
        for (const { key, dependency, creates: isCreate, value } of entries) {
            const { model, method, args, kwargs } = value.request.params;
            if (model !== LEAD || method !== "web_save") {
                continue;
            }
            const [[id], values] = args;
            if (isCreate) {
                if (this._crmCreateTarget(values, kwargs.context, value.pendingStageId, stages)) {
                    creates.add(key);
                }
            } else if ("stage_id" in values) {
                const record = records.get(id);
                if (creates.has(dependency)) {
                    keys.add(dependency);
                    keys.add(key);
                } else if (
                    record &&
                    record.group.value !== values.stage_id &&
                    !this.crmOffline.isLeadRevoked(id)
                ) {
                    keys.add(key);
                }
            }
        }
        this._trackCrmReplay(keys);
    }

    _trackCrmReplay(keys) {
        if (keys.size) {
            const replay = this.crmReplay;
            const previous = replay && this._isCrmReplayScope(replay) ? replay.keys : [];
            this.crmReplay = {
                keys: new Set([...previous, ...keys]),
                epoch: this.crmOffline.owner.epoch,
                companies: user.context.allowed_company_ids,
            };
        }
    }

    _isCrmReplayScope(replay) {
        return (
            replay.epoch === this.crmOffline.owner?.epoch &&
            deepEqual(replay.companies, user.context.allowed_company_ids)
        );
    }

    _refreshCrmAfterReplay(root, token, replay) {
        if (
            this.crmReplay === replay && root === this.root && this._canRefreshCrmLoad(token) &&
            this.crmOffline.canCapture() && this._isCrmReplayScope(replay)
        ) {
            this.crmReplay = null;
            return this.load();
        }
    }

    _projectCrmRefusals(root, entries) {
        const refused = new Set();
        for (const { state, value } of entries) {
            const { model, method, args } = value.request.params;
            if (state === "rejected" && model === LEAD && PROJECTED_SAVES.has(method)) {
                args[0].forEach((id) => refused.add(id));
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

    _projectCrmEntries(root, entries, choices) {
        const loaded = new Map(root.records.map((record) => [record.resId, record]));
        const columns = hasStageGroup(root) ? root.groups : [];
        const stages = new Map(columns.map((group) => [group.value, group]));
        const layouts = new Map(columns.map((group) => [group, [...group.records]]));
        const keys = new Set();
        for (const entry of entries) {
            const { model, method, args, kwargs } = entry.value.request.params;
            if (model !== LEAD || !PROJECTED_SAVES.has(method)) {
                continue;
            }
            const [, values] = args;
            if (entry.creates) {
                if (
                    this._projectCrmCreate(
                        entry.key,
                        values,
                        kwargs.context,
                        entry.value.pendingStageId,
                        stages,
                        layouts,
                        loaded
                    )
                ) {
                    keys.add(entry.key);
                }
            } else {
                const includesLead = (id) => loaded.has(id) && !this.crmOffline.isLeadRevoked(id);
                for (const [id, patch] of getCrmLeadSaveEdits(entry.value, includesLead)) {
                    this._projectCrmSave(loaded.get(id), patch, stages, layouts, choices);
                    keys.add(entry.key);
                }
            }
        }
        for (const [group, records] of layouts) {
            this._projectCrmColumn(group, records);
        }
        return keys;
    }

    _crmCreateTarget(values, context, pendingStageId, stages) {
        const team = this.config.context.default_team_id;
        if (!team || team === context.default_team_id) {
            return stages.get(values.stage_id ?? pendingStageId ?? context.default_stage_id);
        }
    }

    _projectCrmCreate(key, values, context, pendingStageId, stages, layouts, loaded) {
        const target = this._crmCreateTarget(values, context, pendingStageId, stages);
        if (!target) {
            return;
        }
        const record = target.list._createRecordDatapoint({
            ...values,
            stage_id: stageValue(target),
        });
        record.id = key;
        record.crmPlaceholder = key;
        record.crmOfflineState = "pending";
        layouts.get(target).push(record);
        loaded.set(key, record);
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
        record._crmProjectValues(projectCrmSaveValues(data, patch, choices), this.crmProjection);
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
        list.records = records;
        const projection = list.records;
        list.count += delta;
        group.count += delta;
        this.crmProjection.push(() => {
            if (list.records === projection) {
                list.records = previous;
                list.count -= delta;
                group.count -= delta;
            }
        });
    }
}

class CrmKanbanRecord extends RelationalModel.Record {
    async _getOnchangeValues(changes) {
        const crm = this.model.crmOffline;
        if (!crm?.isDegraded() || this.resModel !== LEAD) {
            return super._getOnchangeValues(changes);
        }
        const salesperson = changes.user_id?.id;
        const savedChoice =
            salesperson &&
            (await this.model.offlinePlugin.readMany2XRecords("res.users", [salesperson]));
        for (const field of Object.keys(changes)) {
            const decision = crm.getFieldDecision(field, {
                ...(savedChoice &&
                    savedChoice.some(({ id }) => id === salesperson) && {
                        salespeopleSaved: true,
                    }),
                canWrite: this.model.crmCanEdit !== false,
                recordKnown: Boolean(this.resId) && !crm.isLeadRevoked(this.resId),
                fieldType: this.fields[field].type,
                fieldReadonly: this._isReadonly(field),
            });
            if (decision.status !== S.PROTECTED_WRITE) {
                throw new OfflineUnavailableError(getCrmOfflineReason(decision.reason));
            }
        }
        return {};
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
        if (
            !crm ||
            this.model.orm.isSample ||
            (!crm.isPhoneOrApp() &&
                !crm.isDegraded() &&
                !this.records.some((record) => record.crmPlaceholder))
        ) {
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
            this.crmStageMoveFacts(records, target, placeholder, multi)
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
            if (!(error instanceof CrmQueuedError) || error.entry !== model._crmQueuedSave) {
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

    crmStageMoveFacts(records, target, placeholder, multi = false) {
        const crm = this.model.crmOffline;
        const pendingCreates =
            placeholder &&
            crm
                .getEntries()
                .some(
                    ({ key, state, action }) =>
                        key === placeholder && state === "pending" && action === "create"
                );
        const known = records.every((record) => record && !crm.isLeadRevoked(record.resId));
        return {
            groupBy: "stage_id",
            canWrite:
                this.model.crmCanEdit !== false &&
                !this.groupByField.readonly &&
                records.every(
                    (record) => !record?.activeFields.stage_id || !record._isReadonly("stage_id")
                ),
            recordKnown: known,
            recordsLoaded: known && (!placeholder || pendingCreates),
            targetStageSaved: Boolean(target?.value),
            stagesSaved: this.groups.some((group) => group.value),
            pendingCreate: Boolean(pendingCreates),
            multi,
        };
    }
}

CrmKanbanModel.Record = CrmKanbanRecord;
CrmKanbanModel.DynamicGroupList = CrmKanbanDynamicGroupList;
CrmKanbanModel.services = [...RelationalModel.services, "effect"];
