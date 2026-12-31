import {
    Component,
    computed,
    effect as observe,
    markRaw,
    onMounted,
    onPatched,
    onWillDestroy,
    onWillPatch,
    onWillUnmount,
    providePlugins,
    proxy,
    status,
    t,
    toRaw,
    useListener,
    useProps,
} from "@odoo/owl";
import { prepareLiveCrmChatter, prepareSavedChatter } from "@crm/offline/crm_chatter_offline";
import {
    makeCrmButtonRpc,
    makeCrmKeyedOrm,
    refuseCrmUrgentBeacon,
    warnCrmUrgentSave,
} from "@crm/offline/crm_keyed_orm";
import { CrmLostOfflineDialog } from "@crm/offline/crm_lost_offline_dialog";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
} from "@crm/offline/crm_offline_capabilities";
import { clearCrmOfflineBootNotice } from "@crm/offline/crm_offline_boot_check";
import {
    cacheCrmMany2XChoices,
    CrmOfflineHelper,
    isCrmPipelineReadDenied,
    isCrmReadRetired,
    matchesCrmPipelineReadState,
    previousCrmPipeline,
    recoverCrmPipeline,
} from "@crm/offline/crm_offline_helper";
import {
    CRM_OFFLINE_HANDLER,
    getCrmLeadSaveEdits,
    projectCrmSaveValues,
    readCrmSaveChoices,
} from "@crm/offline/crm_offline_operations";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { checkRainbowmanMessage } from "@crm/views/check_rainbowman_message";
import { withCrmPreloadedViewId } from "@crm/views/crm_control_panel";
import {
    ConfirmationDialog,
    deleteConfirmationMessage,
} from "@web/core/confirmation_dialog/confirmation_dialog";
import { browser } from "@web/core/browser/browser";
import { router } from "@web/core/browser/router";
import { makeContext } from "@web/core/context";
import { _t } from "@web/core/l10n/translation";
import { normalize } from "@web/core/l10n/utils";
import { ConnectionLostError, rpc } from "@web/core/network/rpc";
import { rpcWithReadScope } from "@web/core/network/rpc_cache";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { ORM } from "@web/core/orm_plugin";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { shallowEqual } from "@web/core/utils/arrays";
import { deepCopy, deepEqual } from "@web/core/utils/objects";
import { FetchRecordError } from "@web/model/relational_model/errors";
import { getBasicEvalContext, getFieldsSpec, getId } from "@web/model/relational_model/utils";
import { useSubEnv } from "@web/owl2/utils";
import { formView } from "@web/views/form/form_view";
import {
    provideViewButtonHandler,
    useViewButtonHandler,
} from "@web/views/view_button/view_button_hook";
import { clearUncommittedChanges } from "@web/webclient/actions/action_plugin";

const LEAD = "crm.lead";
const PIPELINE = "crm.crm_lead_action_pipeline";
const BREADCRUMB_BACK =
    ".o_breadcrumb :is(button.o_back_button[data-available-offline], li.o_back_button)";
const ACTIONS_TOGGLE = ".o_cp_action_menus button.dropdown-toggle";
const lostHeaderTrigger = (name) =>
    `.o_statusbar_buttons button[name="${CSS.escape(
        name
    )}"], .o_statusbar_buttons .dropdown-toggle-split`;

function lostButtonContext(clickParams, evalContext) {
    return makeContext([
        makeContext([clickParams.context], evalContext),
        clickParams.buttonContext,
    ]);
}
const retiredLoad = new Error("CRM form load retired");
const crmFormChanges = new WeakMap();
const scoringFields = new Set(["automated_probability", "probability"]);
const partnerSyncFields = [
    ["email_from", "email", "partner_email_update"],
    ["phone", "phone", "partner_phone_update"],
];

function partnerSnapshotSource(lead) {
    return [lead.partner_id?.id, lead.email_from, lead.phone];
}

function clearCrmPhoneProjection(data, changes) {
    for (const field of ["phone_formatted", "phone_sanitized"]) {
        if (Object.hasOwn(data, field)) {
            changes[field] = false;
        }
    }
}

const stateActions = { archive: A.ARCHIVE, unarchive: A.UNARCHIVE, delete: A.DELETE };
const stateActionClass = (action) => `o_crm_offline_${action}`;

function leadReadDenied(error) {
    return error instanceof FetchRecordError || isCrmPipelineReadDenied(error);
}

class CrmFormRecord extends formView.Model.Record {
    _setData(data, options) {
        const { model } = this;
        if (!this.config.isRoot || this.resModel !== LEAD || !model.crmOffline) {
            return super._setData(...arguments);
        }
        const dirty = this.dirty;
        const draftText =
            options?.keepChanges &&
            Object.keys(this._getTextValues(this._changes)).map((name) => [
                name,
                this._textValues[name],
            ]);
        super._setData(...arguments);
        if (options?.keepChanges) {
            this.dirty = dirty;
            if (draftText.length) {
                Object.assign(this._textValues, Object.fromEntries(draftText));
                this._setEvalContext();
                if (!this.isNew && this.isInEdition) {
                    this._checkValidity();
                }
            }
        }
        if (!options?.keepChanges && data?.id && data.id === this.resId) {
            model.captureCrmPartnerSnapshot(model.crmFormLoad, data.id, this._values, this.context);
        }
    }

    _applyChanges(changes, serverChanges = {}) {
        const undo = super._applyChanges(...arguments);
        if (this.resModel !== LEAD || !this.model.crmOffline) {
            return undo;
        }
        const previous = crmFormChanges.get(this._changes);
        const fields = Object.keys(changes);
        const inputs = new Set([...(previous?.inputs ?? []), ...fields]);
        const stageComputes = new Set(previous?.stageComputes);
        const stageOnly = fields.length === 1 && fields[0] === "stage_id";
        if (!this.isNew) {
            for (const field of scoringFields) {
                if (inputs.has(field)) {
                    stageComputes.delete(field);
                } else if (Object.hasOwn(serverChanges, field)) {
                    if (stageOnly) {
                        stageComputes.add(field);
                    } else {
                        stageComputes.delete(field);
                    }
                }
            }
        }
        crmFormChanges.set(this._changes, { inputs, stageComputes });
        return () => {
            undo();
            if (previous) {
                crmFormChanges.set(this._changes, previous);
            }
        };
    }

    _addSavePoint() {
        super._addSavePoint(...arguments);
        if (this.resModel === LEAD && this.model.crmOffline) {
            this._savePoint.crmChanges = crmFormChanges.get(this._changes);
        }
    }

    _discard() {
        const previous = this._savePoint?.crmChanges;
        super._discard(...arguments);
        if (previous) {
            crmFormChanges.set(this._changes, previous);
        }
    }

    getStageComputes(values) {
        const computed = crmFormChanges.get(this._changes)?.stageComputes;
        if (computed?.size && Object.hasOwn(values, "stage_id")) {
            const fields = [...computed].filter((field) => Object.hasOwn(values, field));
            return fields.length ? fields : undefined;
        }
    }

    protectedSaveValues(values, recordValues) {
        if (!this.isNew && Object.hasOwn(values, "stage_id")) {
            return values;
        }
        const inputs = crmFormChanges.get(this._changes)?.inputs ?? new Set();
        if (
            !this.isNew &&
            !Object.keys(values).some((field) => scoringFields.has(field) && !inputs.has(field))
        ) {
            return values;
        }
        recordValues ??= this._getChanges();
        const defaults = this.isNew && this._getChanges({});
        const readiness = this.model.offlinePlugin.getKeyedReadiness(CRM_OFFLINE_HANDLER);
        const hasCustomOnchange = readiness?.onchange_fields?.some((field) => inputs.has(field));
        return Object.fromEntries(
            Object.entries(values).filter(([field, value]) => {
                if (inputs.has(field) || !deepEqual(value, recordValues[field])) {
                    return true;
                }
                if (scoringFields.has(field) && !hasCustomOnchange) {
                    return false;
                }
                return !defaults || !deepEqual(value, defaults[field]);
            })
        );
    }

    previewCrmSaveValues() {
        const changes = { ...this._changes };
        this._augmentPartnerFields(changes);
        const values = this._getChanges(changes);
        return this.protectedSaveValues(values, values);
    }

    _augmentPartnerFields(changes = this._changes) {
        const values = this._values;
        const partner = values.partner_id;
        const shown = { partner_id: partner?.id };
        const forcedFields = [];
        for (const [field, partnerField, flag] of partnerSyncFields) {
            const sync = changes[flag] === undefined ? values[flag] : changes[flag];
            if (sync && changes[field] === undefined && values[field]) {
                forcedFields.push(field);
                shown[field] = values[field];
                if (partner && Object.hasOwn(partner, partnerField)) {
                    shown[`partner_${partnerField}`] = partner[partnerField];
                }
                changes[field] = values[field];
            }
        }
        return {
            forcedFields,
            shown,
            source: forcedFields.length && partnerSnapshotSource(values),
        };
    }

    _isUrgentBeaconSave() {
        const { env, useSendBeaconToSaveUrgently, _urgentSave } = this.model;
        return _urgentSave && useSendBeaconToSaveUrgently && !env.inDialog;
    }

    async _save() {
        if (this.resModel !== LEAD) {
            return super._save(...arguments);
        }
        const { model } = this;
        if (this.isNew && model.crmFormState?.pendingCreate) {
            return true;
        }
        if (
            this._isUrgentBeaconSave() &&
            model.crmOffline?.isPhoneOrApp() &&
            !this.isNew &&
            !Object.keys(this._getChanges()).some((field) => field !== "id")
        ) {
            return super._save(...arguments);
        }
        const augmentation = this._augmentPartnerFields();
        const changeStage =
            "stage_id" in this._changes && this._values.stage_id !== this.data.stage_id;
        const save = markRaw({ record: this, resId: this.resId, augmentation, queued: false });
        const previous = model.crmSave;
        try {
            if (refuseCrmUrgentBeacon(this)) {
                return warnCrmUrgentSave(this);
            }
            model.crmSave = save;
            const result = await super._save(...arguments);
            const reward =
                result &&
                changeStage &&
                !save.queued &&
                !model.crmOffline?.isDegraded() &&
                checkRainbowmanMessage(model.orm, model.effect, this.resId);
            let capture;
            if (result && this.resId && !save.queued && model.crmOffline) {
                const { crmOffline: crm } = model;
                const current =
                    save.response &&
                    model.crmFormLoad === save.response.load &&
                    crm.isCurrent(save.response.generation);
                if (this.resId !== save.resId) {
                    const load = model.startCrmFormLoad(this.resId, { root: this });
                    load.authorized = true;
                    model.captureCrmPartnerSnapshot(load, this.resId, this._values, this.context);
                }
                if (current && save.response.records[0]?.id === this.resId) {
                    const snapshot = model.captureCrmFormResponse(model.crmFormLoad, save.response);
                    if (crm.isPhoneOrApp()) {
                        capture = snapshot;
                    }
                }
            }
            if (capture) {
                await Promise.all([reward, capture]);
            } else if (reward) {
                await reward;
            }
            return result;
        } catch (error) {
            if (!(error instanceof OfflineUnavailableError) || error.code !== "storage_failed") {
                throw error;
            }
            model.notification.add(error.message, { type: "warning" });
            return false;
        } finally {
            for (const field of augmentation.forcedFields) {
                if (this._changes[field] === augmentation.shown[field]) {
                    delete this._changes[field];
                }
            }
            if (model.crmSave === save) {
                model.crmSave = previous;
            }
        }
    }

    _offlineSave() {
        if (this.resModel !== LEAD) {
            return super._offlineSave();
        }
        const { crmSave, crmOffline: crm, orm } = this.model;
        const entry = orm.consumeQueuedCrmSave?.(this);
        if (!entry || crmSave?.record !== this) {
            crm?.announce("change_not_saved");
            return false;
        }
        crmSave.queued = true;
        const values = entry.value.request.params.args[1];
        const renamed =
            Object.hasOwn(values, "name") && Object.hasOwn(this._values, "display_name");
        if (renamed) {
            this._changes.display_name = values.name;
        }
        if (Object.hasOwn(values, "phone") && !Object.hasOwn(entry.value.expect ?? {}, "phone")) {
            clearCrmPhoneProjection(this.data, this._changes);
        }
        if (entry.creates) {
            this._commitSave();
        } else {
            this._commitQueuedCrmEdit();
        }
        if (renamed && this === this.model.root) {
            this.model.hooks.onRootUpdated(this);
        }
        if (entry.creates) {
            this.model.crmFormState.pendingCreate = entry.key;
            this.model.notify();
        }
        return true;
    }

    _commitQueuedCrmEdit() {
        const changes = this._changes;
        this._values = markRaw({ ...this._values, ...changes });
        for (const name in this.activeFields) {
            const { type, relatedPropertyField } = this.fields[name];
            if ((type === "one2many" || type === "many2many") && !relatedPropertyField) {
                this._values[name]?._clearCommands();
            }
        }
        this._changes = markRaw({});
        Object.assign(this.data, changes);
        this.dirty = false;
    }

    resolveProjectedCrmStage(stages) {
        const { crmFormLoad: load, crmOffline: crm } = this.model;
        const stage = this._values.stage_id;
        if (
            !stage ||
            stage.display_name !== undefined ||
            !load?.saved ||
            load.id !== this.resId ||
            this !== this.model.root ||
            !this.model.canPaintCrmLead(load) ||
            !crm.canUseSavedData()
        ) {
            return;
        }
        const choice = stages.find(({ id }) => id === stage.id);
        if (choice?.display_name !== undefined) {
            const value = { ...stage, display_name: choice.display_name };
            this._values.stage_id = value;
            if (!Object.hasOwn(this._changes, "stage_id")) {
                this.data.stage_id = value;
            }
        }
    }

    async _completeMany2OneValue(value, fieldName, resModel) {
        if (
            this.resModel === LEAD &&
            fieldName === "user_id" &&
            this.model.crmOffline?.isDegraded() &&
            value.id &&
            value.display_name !== undefined
        ) {
            return value;
        }
        return super._completeMany2OneValue(...arguments);
    }

    async _update(changes, options) {
        const { crmOffline: crm } = this.model;
        if (this.resModel === LEAD && crm?.isDegraded()) {
            for (const [name, value] of Object.entries(changes)) {
                const facts = this.model.crmFieldFacts(this, name, value);
                const decision = crm.getFieldDecision(name, facts);
                if (decision.status !== S.PROTECTED_WRITE) {
                    const keepUrgentDraft =
                        this._isUrgentBeaconSave() &&
                        crm.isPhoneOrApp() &&
                        crm.ownerActive &&
                        facts.canWrite &&
                        ["char", "float", "integer", "monetary", "text"].includes(facts.fieldType);
                    if (!keepUrgentDraft) {
                        crm.announce(decision.reason);
                        throw new OfflineUnavailableError(getCrmOfflineReason(decision.reason));
                    }
                }
            }
            return super._update(changes, { ...options, withoutOnchange: true });
        }
        return super._update(...arguments);
    }
}

class CrmFormModel extends formView.Model {
    static Record = CrmFormRecord;
    static services = [...formView.Model.services, "effect"];

    setup(params, services) {
        super.setup(...arguments);
        this.effect = services.effect;
        const { crmOffline } = this.env;
        if (!crmOffline || this.config.resModel !== LEAD) {
            return;
        }
        this.crmOffline = crmOffline;
        this.crmFormState = proxy({ helper: null, pendingCreate: null, choices: {} });
        this.crmIsAlive = params.isAlive ?? (() => true);
        this.crmIsActive = () => false;
        this.crmCanPrepareHistory = params.crmCanPrepareHistory;
        this.crmLoadConfigs = markRaw(new WeakMap());
        this.orm = makeCrmKeyedOrm(this.orm, this, {
            crmOffline,
            recordSaves: true,
            prepareFormSave: (params, options) => this.prepareCrmFormSave(params, options),
        });
        onWillDestroy(() => this.releaseCrmPartnerWait?.());
        const rpc = this.orm.rpc;
        this.orm.rpc = (url, params, settings) => {
            if (params.model !== LEAD) {
                return rpc(url, params, settings);
            }
            const { specification } = params.kwargs;
            const load = this.crmReadingForm;
            if (load && params.method === "web_read") {
                load.specification = specification;
                if (!settings?.cache) {
                    const request = rpcWithReadScope(
                        rpc,
                        url,
                        params,
                        settings,
                        load.isCurrentRead
                    );
                    const response = request.then((records) => {
                        load.onSource({ source: "network", savedAt: Date.now() });
                        void load.onNetwork(records);
                        return records;
                    });
                    response.abort = request.abort;
                    return response;
                }
            }
            const save = this.crmSave;
            if (
                params.method === "web_save" &&
                save?.record.config.isRoot &&
                Object.keys(specification).length
            ) {
                const load = this.crmFormLoad;
                const generation = crmOffline.generation;
                const request = rpc(url, params, settings);
                const response = request.then((records) => {
                    if (crmOffline.canCapture() && crmOffline.isCurrent(generation)) {
                        save.response = {
                            load,
                            generation,
                            specification,
                            records: deepCopy(records),
                            savedAt: Date.now(),
                        };
                    }
                    return records;
                });
                response.abort = request.abort;
                return response;
            }
            return rpc(url, params, settings);
        };
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATING", () => {
            const id = this.crmFormLoad?.id;
            if (id) {
                this.crmFormLoad.releaseRead?.();
                this.withholdCrmLead(
                    id,
                    crmOffline.isLeadRevoked(id) ? "lead_unavailable" : "held_read"
                );
            }
        });
        useListener(this.env.bus, "CRM_OFFLINE:LEAD_MEMBERSHIP_INVALIDATED", () => {
            void this.refreshCrmFieldChoices(crmOffline.state.readRevision);
        });
        useListener(this.env.bus, "CRM_OFFLINE:READ_DATA_INVALIDATED", ({ detail }) => {
            const id = this.crmFormLoad?.id;
            if (
                !detail.ids &&
                crmOffline.state.checkingOnlineBoot &&
                !crmOffline.revokedSelection &&
                !crmOffline.isDegraded()
            ) {
                return;
            }
            if (id && (!detail.ids || detail.ids.includes(id))) {
                this.withholdCrmLead(
                    id,
                    crmOffline.isLeadRevoked(id) ? "lead_unavailable" : "held_read"
                );
            } else if (this.crmFormLoad?.withheld && this.crmFormState.helper) {
                this.showCrmLeadHelper(this.crmFormLoad, this.crmFormState.helper.reason);
            }
        });
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATED", ({ detail }) => {
            const load = this.crmFormLoad;
            if (
                !load?.id ||
                crmOffline.isLeadRevoked(load.id) ||
                (load.refreshToken &&
                    crmOffline.isLoadCurrent(load.refreshToken) &&
                    !detail?.onlineBoot)
            ) {
                return;
            }
            const needsNetworkData = load.saved || !load.authorized;
            if (
                needsNetworkData ||
                load.withheld ||
                !this.isCrmFormLoadCurrent(load) ||
                detail?.onlineBoot
            ) {
                if (load.saved && !load.withheld && !crmOffline.isDegraded()) {
                    this.withholdCrmLead(load.id, "held_read");
                }
                load.needsScopeRead = true;
                this.drainCrmLeadRead(load);
            }
        });
        useListener(this.env.bus, "CRM_OFFLINE:LEADS_SETTLED", ({ detail }) =>
            this.onCrmLeadSettlement(detail)
        );
        onWillDestroy(
            observe(() => {
                // A rejection or pause can unblock a read even without a successful settlement.
                const { queueRevision, guardUnavailable, pauseReason } = crmOffline.state;
                const load = this.crmFormLoad;
                if (load?.coalesceSettlementRead) {
                    queueMicrotask(() => {
                        if (
                            queueRevision === crmOffline.state.queueRevision &&
                            guardUnavailable === crmOffline.state.guardUnavailable &&
                            pauseReason === crmOffline.state.pauseReason
                        ) {
                            this.drainCrmLeadRead(load);
                        }
                    });
                }
            })
        );
        onWillDestroy(
            observe(() => {
                const usable = crmOffline.canUseSavedData();
                const revision = crmOffline.state.readRevision;
                if (crmOffline.owner && !crmOffline.ownerActive) {
                    queueMicrotask(() => {
                        if (this.crmIsAlive() && this.root && !crmOffline.ownerActive) {
                            const config = this.root.config;
                            this.root = this._createRoot(config, {});
                            this.withholdCrmLead(config.resId, "lead_unavailable");
                            this.hooks.onRootUpdated(this.root);
                        }
                    });
                } else if (usable) {
                    const refresh = () => this.refreshCrmFieldChoices(revision);
                    if (crmOffline.isPhoneOrApp() && browser.requestIdleCallback) {
                        browser.requestIdleCallback(refresh);
                    } else {
                        queueMicrotask(refresh);
                    }
                }
            })
        );
    }

    prepareCrmFormSave(params, { degraded }) {
        const save = this.crmSave;
        const [ids, values] = params.args;
        if (
            !save ||
            toRaw(save.record) !== toRaw(this.root) ||
            ids.length !== Number(Boolean(save.resId)) ||
            ids[0] !== (save.resId || undefined)
        ) {
            return;
        }
        const { forcedFields, shown, source } = save.augmentation;
        const protectedValues = save.record.protectedSaveValues(values);
        const stageComputes = save.resId && save.record.getStageComputes(protectedValues);
        const current = () => this.getCrmPartnerSnapshot(save.record);
        const snapshot = forcedFields.length ? current() : undefined;
        const matches = snapshot && shallowEqual(snapshot.source, source);
        const prepare = (useSnapshot) => {
            const partnerValues =
                useSnapshot && matches && current() === snapshot && snapshot.values;
            return {
                params: { ...params, args: [ids, protectedValues] },
                augmentation: forcedFields.length && {
                    forcedFields,
                    shown: { ...partnerValues, ...shown },
                },
                stageComputes,
                pendingStageId: !save.resId && (values.stage_id || undefined),
            };
        };
        if (
            !degraded &&
            matches &&
            snapshot.pending &&
            partnerSyncFields.some(
                ([field, partnerField]) =>
                    forcedFields.includes(field) &&
                    Object.hasOwn(protectedValues, field) &&
                    !Object.hasOwn(shown, `partner_${partnerField}`) &&
                    snapshot.fields.includes(partnerField)
            )
        ) {
            return {
                waitForSnapshot: this.waitForCrmPartnerSnapshot(save.record, snapshot),
                prepare,
            };
        }
        return prepare(true);
    }

    captureCrmPartnerSnapshot(load, id, lead, context) {
        const crm = this.crmOffline;
        if (load?.id !== id || !load.authorized || load.saved) {
            return;
        }
        if (
            !crm.isPhoneOrApp() ||
            crm.isDegraded() ||
            !this.canPaintCrmLead(load) ||
            !this.isCrmFormLoadCurrent(load)
        ) {
            return;
        }
        const source = partnerSnapshotSource(lead);
        if (load.partnerSnapshot) {
            if (shallowEqual(load.partnerSnapshot.source, source)) {
                return;
            }
            this.releaseCrmPartnerWait?.();
            delete load.partnerSnapshot;
        }
        const [partnerId] = source;
        const fields =
            partnerId &&
            partnerSyncFields
                .filter(
                    ([field, partnerField]) =>
                        lead[field] && !Object.hasOwn(lead.partner_id, partnerField)
                )
                .map(([, partnerField]) => partnerField);
        if (!fields?.length) {
            return;
        }
        const snapshot = { source, fields };
        load.partnerSnapshot = snapshot;
        snapshot.pending = this.orm.silent
            .read("res.partner", [partnerId], fields, { context })
            .catch(() => [])
            .then((records) => {
                snapshot.pending = undefined;
                const partner = records?.[0];
                if (
                    partner?.id === partnerId &&
                    !crm.isDegraded() &&
                    load.partnerSnapshot === snapshot &&
                    this.isCrmFormLoadCurrent(load) &&
                    this.canPaintCrmLead(load)
                ) {
                    snapshot.values = Object.fromEntries(
                        fields.map((field) => [`partner_${field}`, partner[field]])
                    );
                }
            });
    }

    getCrmPartnerSnapshot(record) {
        const load = this.crmFormLoad;
        const snapshot = load?.partnerSnapshot;
        if (
            toRaw(record) === toRaw(this.root) &&
            load?.id === record.resId &&
            snapshot &&
            this.isCrmFormLoadCurrent(load) &&
            this.canPaintCrmLead(load) &&
            shallowEqual(snapshot.source, partnerSnapshotSource(record._values))
        ) {
            return snapshot;
        }
    }

    waitForCrmPartnerSnapshot(record, snapshot) {
        const crm = this.crmOffline;
        const interrupted = Promise.withResolvers();
        this.releaseCrmPartnerWait = interrupted.resolve;
        const stop = observe(() => {
            crm.state.readRevision;
            if (
                crm.isDegraded() ||
                !crm.isPhoneOrApp() ||
                this.getCrmPartnerSnapshot(record) !== snapshot
            ) {
                interrupted.resolve(false);
            }
        });
        return Promise.race([snapshot.pending.then(() => true), interrupted.promise]).finally(
            () => {
                stop();
                this.releaseCrmPartnerWait = undefined;
            }
        );
    }

    _cacheMany2X(config, data) {
        cacheCrmMany2XChoices(this.crmOffline, this.offlinePlugin, () =>
            super._cacheMany2X(config, data)
        );
    }

    async refreshCrmFieldChoices(revision) {
        const crm = this.crmOffline;
        const load = this.crmFormLoad;
        if (
            revision !== crm.state.readRevision ||
            !load?.authorized ||
            !this.canPaintCrmLead(load) ||
            !crm.canUseSavedData()
        ) {
            return;
        }
        const [people, tags] = await Promise.all([
            this.offlinePlugin.searchMany2XRecords("res.users", ""),
            this.offlinePlugin.searchMany2XRecords("crm.tag", ""),
            !crm.isLeadSaved(load.id) && crm.readSaved("getLead", [load.id], load.token),
        ]);
        if (
            this.canPaintCrmLead(load) &&
            crm.canUseSavedData() &&
            revision === crm.state.readRevision
        ) {
            this.crmFormState.choices = {
                salespeopleSaved: Boolean(people?.length),
                tagsSaved: Boolean(tags?.length),
            };
        }
    }

    canRefreshCrmLead(load) {
        const crm = this.crmOffline;
        return (
            this.crmFormLoad === load &&
            this.crmIsActive() &&
            !load.pending &&
            toRaw(load.root) === toRaw(this.root) &&
            this.root?.resId === load.id &&
            crm.isCurrent(crm.generation) &&
            !crm.isDegraded() &&
            !crm.isFormReadWithheld() &&
            !crm.isLeadRevoked(load.id) &&
            (!load.ownerEpoch || load.ownerEpoch === crm.owner?.epoch) &&
            shallowEqual(load.companies, user.context.allowed_company_ids ?? [])
        );
    }

    onCrmLeadSettlement({ ids, formSave, withheld }) {
        const load = this.crmFormLoad;
        const crm = this.crmOffline;
        if (
            !ids.includes(load?.id) ||
            (load.ownerEpoch && load.ownerEpoch !== crm.owner?.epoch) ||
            !shallowEqual(load.companies, user.context.allowed_company_ids ?? [])
        ) {
            return;
        }
        load.coalesceSettlementRead =
            formSave && !withheld && (!load.needsSettlementRead || load.coalesceSettlementRead);
        load.needsSettlementRead = true;
        crm.retireLoad(load.refreshToken ?? load.token);
        load.releaseRead?.();
        if (withheld) {
            this.withholdCrmLead(load.id, "held_read");
        }
        this.drainCrmLeadRead(load);
    }

    canDrainCrmLeadRead(load) {
        return (
            (load.needsScopeRead || load.needsSettlementRead) &&
            this.canRefreshCrmLead(load) &&
            (load.needsScopeRead ||
                !load.coalesceSettlementRead ||
                !this.crmOffline.hasPendingLeadEdits(load.id))
        );
    }

    drainCrmLeadRead(load) {
        if (load.refreshing || !this.canDrainCrmLeadRead(load)) {
            return;
        }
        load.refreshing = true;
        void this.mutex
            .exec(() => this.reloadCrmLead(load))
            .finally(() => {
                load.refreshing = false;
                delete load.refreshToken;
                this.drainCrmLeadRead(load);
            });
    }

    async reloadCrmLead(load) {
        if (!this.canDrainCrmLeadRead(load)) {
            return;
        }
        const { id, root, needsScopeRead, needsSettlementRead } = load;
        const crm = this.crmOffline;
        const token = (load.refreshToken = crm.beginLoad("view"));
        load.needsScopeRead = false;
        load.needsSettlementRead = false;
        load.coalesceSettlementRead = false;
        if (needsScopeRead && (load.withheld || this.crmFormState.helper)) {
            this.showCrmLeadHelper(load, "held_read");
        }
        const { context, activeFields, fields } = root.config;
        const specification = getFieldsSpec(activeFields, fields, getBasicEvalContext(root.config));
        const canApply = () =>
            this.canRefreshCrmLead(load) &&
            crm.isLoadCurrent(token) &&
            !load.needsScopeRead &&
            !load.needsSettlementRead;
        const release = Promise.withResolvers();
        load.releaseRead = release.resolve;
        try {
            const orm = needsScopeRead ? crm.revalidationOrm(this.orm, canApply) : this.orm;
            const request = orm.webRead(LEAD, [id], { context, specification });
            const records = await Promise.race([request, release.promise]);
            if (!records || !canApply()) {
                return;
            }
            const data = records.find((record) => record.id === id);
            if (!data) {
                throw new FetchRecordError([id]);
            }
            const savedAt = Date.now();
            const snapshot = { specification, records: deepCopy(records) };
            const projected = await this.projectCrmLead(load, data, specification, canApply, token);
            if (crm.peerLeadSettlement) {
                await crm.waitForPeerLeadSettlements();
            }
            if (!canApply()) {
                return;
            }
            const captureBeforePaint = needsSettlementRead && crm.isPhoneOrApp();
            if (captureBeforePaint) {
                await crm.capture("saveLead", [id, snapshot], token, savedAt);
                if (crm.peerLeadSettlement) {
                    await crm.waitForPeerLeadSettlements();
                }
                if (!canApply()) {
                    return;
                }
            }
            root._setData(projected, { keepChanges: true });
            const refreshed = this.startCrmFormLoad(id, { root, token });
            refreshed.authorized = true;
            this.hooks.onRootUpdated(root);
            this.notify();
            crm.cacheOptions(token).onSource({ source: "network" });
            if (!captureBeforePaint) {
                void this.captureCrmFormResponse(refreshed, { ...snapshot, savedAt });
            }
            this.captureCrmPartnerSnapshot(refreshed, id, root._values, context);
        } catch (error) {
            if (canApply()) {
                if (leadReadDenied(error)) {
                    crm.invalidateLead(id);
                } else {
                    this.showCrmLeadHelper(load, "held_read");
                }
            }
        } finally {
            delete load.releaseRead;
        }
    }

    startCrmFormLoad(
        id,
        { root, token = this.crmOffline.beginLoad("view"), context = root?.context } = {}
    ) {
        this.releaseCrmPartnerWait?.();
        const load = markRaw({
            id,
            root,
            token,
            pending: !root,
            ownerEpoch: this.crmOffline.owner?.epoch,
            companies: [
                ...(context?.allowed_company_ids ?? user.context.allowed_company_ids ?? []),
            ],
        });
        load.isCurrentRead = () => this.isCrmFormReadCurrent(load);
        this.crmFormLoad = load;
        this.crmFormState.helper = null;
        this.crmFormState.choices = {};
        return load;
    }

    withholdCrmLead(id, reason) {
        const load = this.crmFormLoad?.id === id ? this.crmFormLoad : this.startCrmFormLoad(id);
        load.withheld = true;
        load.authorized = false;
        if (reason === "lead_unavailable" && this.root?.resId === id) {
            this.root = this._createRoot(this.root.config, {});
            load.withdrawnRoot = this.root;
        }
        this.showCrmLeadHelper(load, reason);
    }

    isCrmFormLoadCurrent(load) {
        return (
            this.crmFormLoad === load &&
            this.crmIsAlive() &&
            this.crmOffline.isLoadCurrent(load.token)
        );
    }

    isCrmFormReadCurrent(load) {
        return (
            this.crmFormLoad === load &&
            this.crmIsAlive() &&
            !load.withheld &&
            !load.needsScopeRead &&
            !load.needsSettlementRead &&
            !isCrmReadRetired(this.crmOffline, load.token)
        );
    }

    canPaintCrmLead(load) {
        const crm = this.crmOffline;
        return (
            this.crmFormLoad === load &&
            this.crmIsAlive() &&
            !load.withheld &&
            !crm.isFormReadWithheld() &&
            !crm.isLeadRevoked(load.id) &&
            (this.isCrmFormLoadCurrent(load) || (!crm.owner && !crm.isDegraded()))
        );
    }

    showCrmLeadHelper(load, reason) {
        if (this.crmFormLoad === load && this.crmIsAlive()) {
            const crm = this.crmOffline;
            const token = crm.isLoadCurrent(load.token) ? load.token : crm.beginLoad("form_helper");
            this.crmFormState.helper = { reason, token };
            if (this.root) {
                this.hooks.onRootUpdated(this.root);
            }
            this.notify();
        }
    }

    _getCacheParams(config, rootLoadPromise) {
        const cache = super._getCacheParams(...arguments);
        const crm = this.crmOffline;
        if (!crm || !config.isRoot || !config.resId || this.orm.isSample) {
            return cache;
        }
        const load = this.startCrmFormLoad(config.resId, { context: config.context });
        load.withheld = crm.isFormReadWithheld();
        this.crmLoadConfigs.set(config, load);
        void rootLoadPromise.then(({ root, loadId }) => {
            if (this.crmFormLoad === load && root === this.root && root.config.loadId === loadId) {
                load.root = root;
                load.pending = false;
                if (
                    load.saved &&
                    this.canPaintCrmLead(load) &&
                    (load.saved !== "snapshot" || crm.canUseSavedData())
                ) {
                    if (load.authorized && crm.canUseSavedData()) {
                        clearCrmOfflineBootNotice(crm);
                    }
                    this.hooks.onRootUpdated(root);
                    this.notify();
                }
                this.drainCrmLeadRead(load);
            }
        });
        const { onSource } = crm.cacheOptions(load.token);
        load.onSource = (source) => {
            if (!this.canPaintCrmLead(load) || load.needsScopeRead || load.needsSettlementRead) {
                return;
            }
            load.initialSource ??= source.source;
            load.source = source;
            if (source.source !== "network") {
                onSource(source);
            }
        };
        load.onNetwork = async (records, hasChanged) => {
            const canApply = () =>
                this.canPaintCrmLead(load) && !load.needsScopeRead && !load.needsSettlementRead;
            if (!canApply()) {
                return;
            }
            const latest = records.find(({ id }) => id === load.id);
            if (latest) {
                void this.captureCrmFormResponse(load, {
                    specification: load.specification,
                    records: cache ? records : deepCopy(records),
                    savedAt: load.source?.savedAt,
                });
            }
            const { root, loadId } = await rootLoadPromise;
            if (crm.peerLeadSettlement) {
                await crm.waitForPeerLeadSettlements();
            }
            if (!canApply() || root !== this.root || root.config.loadId !== loadId) {
                return;
            }
            if (!latest) {
                if (
                    !this.onCrmLeadReadError(load, new FetchRecordError([load.id]), {
                        detached: load.released || crm.isPhoneOrApp(),
                    })
                ) {
                    await cache?.callback(records, hasChanged);
                }
                return;
            }
            const restoring = Boolean(
                this.crmFormState.helper || load.saved === "snapshot" || load.projected
            );
            const recovering = restoring || load.saved;
            if (cache) {
                const update = Boolean(hasChanged || restoring);
                await cache.callback(update ? deepCopy(records) : records, update);
            } else if (recovering) {
                root._setData(latest, { keepChanges: true });
            }
            if (canApply()) {
                load.authorized = true;
                load.saved = false;
                load.withheld = false;
                this.crmFormState.helper = null;
                onSource({ source: "network" });
                this.captureCrmPartnerSnapshot(load, load.id, root._values, config.context);
                if (recovering && (!cache || restoring || crm.isDegraded() || crm.isPhoneOrApp())) {
                    this.hooks.onRootUpdated(root);
                    this.notify();
                }
            }
        };
        return (
            cache && {
                ...cache,
                noCache:
                    crm.isReadDegraded() ||
                    crm.isFormReadWithheld() ||
                    crm.requiresNetworkRead() ||
                    (crm.isPhoneOrApp()
                        ? !this.isCrmFormLoadCurrent(load) ||
                          !shallowEqual(load.companies, user.context.allowed_company_ids ?? [])
                        : cache.noCache),
                onSource: load.onSource,
                isCurrentRead: load.isCurrentRead,
                onRefreshError: (error) =>
                    !load.isCurrentRead() ||
                    this.onCrmLeadReadError(load, error, {
                        detached: load.released || crm.isPhoneOrApp(),
                    }),
                callback: load.onNetwork,
            }
        );
    }

    captureCrmFormResponse(load, { specification, records, savedAt }) {
        if (
            load &&
            specification &&
            this.isCrmFormLoadCurrent(load) &&
            shallowEqual(load.companies, user.context.allowed_company_ids ?? [])
        ) {
            return this.crmOffline.capture(
                "saveLead",
                [load.id, { specification, records }],
                load.token,
                savedAt
            );
        }
    }

    _loadRecords(config) {
        if (
            !config.isRoot &&
            config.resModel === "crm.tag" &&
            config.resIds?.length &&
            this.crmOffline?.isDegraded()
        ) {
            return this.loadSavedCrmTags(config.resIds);
        }
        const previous = this.crmReadingForm;
        this.crmReadingForm = this.crmLoadConfigs?.get(config);
        try {
            return super._loadRecords(...arguments);
        } finally {
            this.crmReadingForm = previous;
        }
    }

    canUseCrmFormChoices(load) {
        return Boolean(load && this.canPaintCrmLead(load) && this.crmOffline.canUseSavedData());
    }

    async loadSavedCrmTags(ids) {
        const load = this.crmFormLoad;
        const tags =
            this.canUseCrmFormChoices(load) &&
            (await this.offlinePlugin.readMany2XRecords("crm.tag", ids));
        if (
            !this.canUseCrmFormChoices(load) ||
            tags?.length !== ids.length ||
            tags.some((tag) => tag.display_name === undefined)
        ) {
            this.crmOffline.announce("not_saved");
            throw new OfflineUnavailableError(getCrmOfflineReason("not_saved"));
        }
        return tags;
    }

    async _loadData(config, cache) {
        const load = this.crmLoadConfigs?.get(config);
        if (!load) {
            return super._loadData(...arguments);
        }
        const crm = this.crmOffline;
        const read = () => super._loadData(config, cache);
        if (crm.isReadDegraded() && crm.canUseSavedData()) {
            config.loadId = getId("load");
            return this.loadSavedCrmLead(load, undefined, read);
        }
        const request = read();
        if (
            !this.root &&
            crm.isPhoneOrApp() &&
            this.crmCanPrepareHistory?.() &&
            crm.canCapture() &&
            this.canPaintCrmLead(load) &&
            shallowEqual(load.companies, user.context.allowed_company_ids ?? []) &&
            !config.context?.highlight_message_id &&
            !router.current.highlight_message_id
        ) {
            load.liveChatter = prepareLiveCrmChatter(crm, load.id);
        }
        const fallback = Promise.withResolvers();
        load.releaseRead = () => fallback.resolve(null);
        const stop = observe(() => {
            if (crm.isReadDegraded() || crm.isFormReadWithheld()) {
                fallback.resolve(null);
            }
        });
        try {
            let record = await Promise.race([request, fallback.promise]);
            if (record === null) {
                return await this.loadSavedCrmLead(load, request);
            }
            const saved = Boolean(load.initialSource && load.initialSource !== "network");
            if (saved && crm.canUseSavedData() && this.canPaintCrmLead(load)) {
                const current = () => this.canPaintCrmLead(load) && crm.canUseSavedData();
                const projected = await this.projectCrmLead(
                    load,
                    record,
                    load.specification,
                    current
                );
                load.projected = projected !== record;
                record = projected;
            }
            if (crm.peerLeadSettlement) {
                await crm.waitForPeerLeadSettlements();
            }
            if (
                this.canPaintCrmLead(load) &&
                !load.needsScopeRead &&
                !load.needsSettlementRead &&
                (!saved || !crm.requiresNetworkRead())
            ) {
                load.authorized = true;
                load.saved = saved && "rpc";
                return record;
            }
            if (this.crmFormLoad === load && this.crmIsAlive()) {
                load.withheld = true;
                this.showCrmLeadHelper(
                    load,
                    crm.isLeadRevoked(load.id) ? "lead_unavailable" : "held_read"
                );
                return {};
            }
            throw retiredLoad;
        } catch (error) {
            if (this.onCrmLeadReadError(load, error)) {
                return {};
            }
            throw error;
        } finally {
            delete load.releaseRead;
            stop();
        }
    }

    async loadSavedCrmLead(load, request, readOnMiss) {
        const crm = this.crmOffline;
        load.released = true;
        const watchRead = (pending) => {
            void pending.catch((error) => {
                if (this.isCrmFormReadCurrent(load)) {
                    this.onCrmLeadReadError(load, error, { detached: true });
                }
            });
        };
        if (request) {
            watchRead(request);
        }
        this.showCrmLeadHelper(load, crm.isLeadRevoked(load.id) ? "lead_unavailable" : "held_read");
        const current = () =>
            this.canPaintCrmLead(load) && crm.canUseSavedData() && !load.needsSettlementRead;
        const details = crm.readSaved("getLead", [load.id], load.token);
        const savedChatter =
            current() && this.crmCanPrepareHistory?.() && prepareSavedChatter(crm, load.id);
        const snapshot = await details;
        if (crm.peerLeadSettlement) {
            await crm.waitForPeerLeadSettlements();
        }
        if (this.crmFormLoad !== load || !this.crmIsAlive()) {
            throw retiredLoad;
        }
        if (current() && load.readFailed !== "lead_unavailable") {
            const record = snapshot?.data.records.find(({ id }) => id === load.id);
            if (record) {
                const projected = await this.projectCrmLead(
                    load,
                    record,
                    snapshot.data.specification,
                    current
                );
                if (crm.peerLeadSettlement) {
                    await crm.waitForPeerLeadSettlements();
                }
                if (this.crmFormLoad !== load || !this.crmIsAlive()) {
                    throw retiredLoad;
                }
                if (!current() || load.readFailed === "lead_unavailable") {
                    return {};
                }
                load.authorized = true;
                load.saved = "snapshot";
                load.savedChatter = savedChatter;
                this.crmFormState.helper = null;
                crm.cacheOptions(load.token).onSource({
                    source: "disk",
                    savedAt: snapshot.savedAt,
                });
                void this.refreshCrmFieldChoices(crm.state.readRevision);
                return projected;
            }
            this.showCrmLeadHelper(load, load.readFailed ?? "held_read");
        }
        if (readOnMiss && this.isCrmFormReadCurrent(load) && !crm.isLeadRevoked(load.id)) {
            watchRead(readOnMiss());
        }
        return {};
    }

    async projectCrmLead(load, record, specification, current, token = load.token) {
        if (!specification || !current()) {
            return record;
        }
        const crm = this.crmOffline;
        const revision = crm.state.queueRevision;
        if (
            crm.canUseSavedData() &&
            revision !== undefined &&
            revision === this.offlinePlugin.keyedRevision() &&
            !crm
                .getTargetEntries([load.id])
                .some(
                    ({ state, route }) =>
                        state === "pending" && ["edit", "move", "create"].includes(route.action)
                )
        ) {
            return record;
        }
        const entries = await crm.getOverlays(token, { ids: [load.id] });
        if (!current() || !entries.length) {
            return record;
        }
        const savedChoices = crm.canUseSavedData();
        const patch = {};
        for (const { value } of entries) {
            for (const [, fields] of getCrmLeadSaveEdits(value, (id) => id === load.id)) {
                for (const [field, value] of Object.entries(fields)) {
                    if (
                        Object.hasOwn(specification, field) &&
                        (savedChoices || !["stage_id", "user_id", "tag_ids"].includes(field))
                    ) {
                        patch[field] =
                            field === "tag_ids" ? [...(patch[field] ?? []), ...value] : value;
                    }
                }
            }
        }
        if (!Object.keys(patch).length) {
            return record;
        }
        const choices =
            savedChoices &&
            (await readCrmSaveChoices(this.offlinePlugin, [patch], {
                stages: crm
                    .getPrimedList("stages")
                    ?.map(({ id, name }) => ({ id, display_name: name })),
                salespeople: crm.getPrimedList("salespeople"),
            }));
        if (!current()) {
            return record;
        }
        const projected = projectCrmSaveValues(record, patch, choices, specification);
        if (patch.stage_id && !Object.hasOwn(projected, "stage_id")) {
            projected.stage_id = { id: patch.stage_id };
        }
        if (Object.hasOwn(projected, "name") && Object.hasOwn(record, "display_name")) {
            projected.display_name = projected.name;
        }
        if (Object.hasOwn(projected, "phone")) {
            clearCrmPhoneProjection(record, projected);
        }
        return { ...record, ...projected };
    }

    onCrmLeadReadError(load, error, { detached = false } = {}) {
        const crm = this.crmOffline;
        if (
            this.crmFormLoad !== load ||
            !this.crmIsAlive() ||
            load.withheld ||
            load.needsSettlementRead ||
            (detached && !this.isCrmFormLoadCurrent(load))
        ) {
            return true;
        }
        if (
            !detached &&
            !crm.isDegraded() &&
            !crm.isLeadRevoked(load.id) &&
            !this.crmFormState.helper
        ) {
            return false;
        }
        if (leadReadDenied(error)) {
            load.readFailed = "lead_unavailable";
            crm.invalidateLead(load.id);
            this.showCrmLeadHelper(load, load.readFailed);
        } else if (error instanceof ConnectionLostError) {
            load.readFailed = "missing_lead";
            if (!load.saved) {
                this.showCrmLeadHelper(load, load.readFailed);
            }
        } else if (detached || crm.isDegraded()) {
            load.readFailed = "held_read";
            this.showCrmLeadHelper(load, load.readFailed);
        } else {
            return false;
        }
        return true;
    }

    async load() {
        try {
            await super.load(...arguments);
        } catch (error) {
            if (error !== retiredLoad) {
                throw error;
            }
        }
    }

    crmRootPendingStateAction = computed(() =>
        this.crmOffline?.hasPendingStateAction([this.root?.resId])
    );

    crmRecordFacts(record = this.root, { action, includePendingState = true } = {}) {
        const crm = this.crmOffline;
        const load = this.crmFormLoad;
        const id = record?.resId;
        const requiresSnapshot = (action === A.WON || action === A.RESTORE) && crm.isDegraded();
        const recordKnown = Boolean(
            id &&
                record === this.root &&
                load?.id === id &&
                load.authorized &&
                this.canPaintCrmLead(load) &&
                !this.crmFormState.helper &&
                (!requiresSnapshot ||
                    (!load.pending &&
                        crm.canMarkLead(id) &&
                        shallowEqual(load.companies, crm.companySelection) &&
                        crm.state.leadIds.has(id)))
        );
        return {
            canWrite: Boolean(
                this.crmCanEdit?.() &&
                    record?.isInEdition &&
                    (record.isNew ? !this.crmFormState.pendingCreate : recordKnown)
            ),
            recordKnown,
            record: recordKnown ? record.data : undefined,
            ...(includePendingState && {
                pendingStateAction:
                    record === this.root
                        ? this.crmRootPendingStateAction()
                        : crm.hasPendingStateAction([id]),
            }),
            pendingCreate: Boolean(this.crmFormState.pendingCreate),
            stagesSaved: Boolean(
                record?.crmStageIds?.length || crm.getPrimedList("stages")?.length
            ),
            salespeopleSaved: Boolean(
                this.crmFormState.choices.salespeopleSaved ||
                    crm.getPrimedList("salespeople")?.length
            ),
            tagsSaved: Boolean(
                this.crmFormState.choices.tagsSaved || record?.data.tag_ids?.currentIds.length
            ),
        };
    }

    crmFieldFacts(record, name, value, fieldReadonly) {
        const field = record.fields[name];
        return {
            ...this.crmRecordFacts(record),
            fieldType: field?.type,
            fieldReadonly: fieldReadonly || !record.activeFields[name] || record._isReadonly(name),
            createsRelated: field?.type === "many2one" && Boolean(value && !value.id),
            ...(name === "user_id" && value?.id && { values: { user_id: value.id } }),
            ...(name === "tag_ids" && value !== undefined && { tagCommands: value }),
        };
    }
}

class CrmFormStageOrm extends ORM {
    static id = ORM.id;

    rpc = (url, params, settings) => {
        if (params.model === "crm.stage" && params.method === "search_read" && settings?.cache) {
            settings = {
                ...settings,
                cache: { ...settings.cache, ignoreConnectionLostOnHit: true },
            };
        }
        return rpc(url, params, settings);
    };
}

const stageWidgets = new WeakMap();
const choiceWidgets = new WeakMap();

function savedChoiceAutocomplete(Autocomplete) {
    return class extends Autocomplete {
        static template = "crm.FormSavedChoiceAutocomplete";

        get savedOnly() {
            return this.env.model.crmOffline.isDegraded();
        }

        get sources() {
            return this.savedOnly ? [this.optionsSource] : super.sources;
        }

        get actionSuggestions() {
            return this.savedOnly ? [] : super.actionSuggestions;
        }

        async memoizedSearch(name) {
            if (!this.savedOnly) {
                return super.memoizedSearch(name);
            }
            const model = this.env.model;
            const { crmFormLoad: load, crmOffline: crm } = model;
            if (!model.canUseCrmFormChoices(load)) {
                return [];
            }
            const { resModel, searchLimit } = this.props;
            const saved = await this.offlinePlugin.searchMany2XRecords(resModel, name);
            if (!model.canUseCrmFormChoices(load)) {
                return [];
            }
            const primed = resModel === "res.users" ? crm.getPrimedList("salespeople") ?? [] : [];
            const search = normalize(name);
            const choices = new Map(
                primed
                    .filter(({ display_name }) => normalize(display_name).includes(search))
                    .map((choice) => [choice.id, choice])
            );
            for (const choice of saved ?? []) {
                choices.set(choice.id, choice);
            }
            return [...choices.values()].slice(0, searchLimit);
        }

        async suggest() {
            const savedOnly = this.savedOnly;
            const options = await super.suggest(...arguments);
            return savedOnly === this.savedOnly ? options : [];
        }

        buildRecordSuggestion(request, record) {
            const option = super.buildRecordSuggestion(request, record);
            const savedOnly = this.savedOnly;
            const model = this.env.model;
            const load = model.crmFormLoad;
            return {
                ...option,
                onSelect: () => {
                    if (
                        savedOnly === this.savedOnly &&
                        (!savedOnly || model.canUseCrmFormChoices(load))
                    ) {
                        return option.onSelect();
                    }
                },
            };
        }
    };
}

function savedChoiceWidget(Widget) {
    if (!choiceWidgets.has(Widget)) {
        const { components } = Widget;
        const selector = ["Many2XAutocomplete", "Many2OneAvatarUser", "Many2One"].find(
            (name) => components?.[name]
        );
        if (!selector) {
            return Widget;
        }
        const Child = components[selector];
        const Replacement =
            selector === "Many2XAutocomplete"
                ? savedChoiceAutocomplete(Child)
                : savedChoiceWidget(Child);
        choiceWidgets.set(
            Widget,
            class extends Widget {
                static components = { ...components, [selector]: Replacement };
                static template =
                    Widget.template === "mail.Many2OneAvatarUserField"
                        ? "crm.FormSavedSalesperson"
                        : Widget.template;
            }
        );
    }
    return choiceWidgets.get(Widget);
}

class CrmFormField extends formView.Renderer.components.Field {
    setup() {
        super.setup();
        const { record, name } = this.props;
        if (record.resModel !== LEAD || !record.model.crmOffline) {
            return;
        }
        const Widget = this.field.component;
        if (name === "user_id" || name === "tag_ids") {
            this.field = { ...this.field, component: savedChoiceWidget(Widget) };
            return;
        }
        if (name !== "stage_id" || typeof Widget.prototype.getAllItems !== "function") {
            return;
        }
        if (!stageWidgets.has(Widget)) {
            stageWidgets.set(
                Widget,
                class extends Widget {
                    setup() {
                        providePlugins([CrmFormStageOrm]);
                        super.setup();
                        let stopWatchingStages;
                        onMounted(() => {
                            stopWatchingStages = observe(() => {
                                const { record } = this.props;
                                const stages = this.specialData?.data;
                                if (Array.isArray(stages)) {
                                    const ids = stages.map(({ id }) => id);
                                    if (!shallowEqual(ids, record.crmStageIds || [])) {
                                        record.crmStageIds = ids;
                                    }
                                    record.resolveProjectedCrmStage(stages);
                                }
                            });
                        });
                        onWillDestroy(() => stopWatchingStages?.());
                    }

                    get crmStageMarker() {
                        const { record, isDisabled, readonly } = this.props;
                        return record.model.crmOffline.stageMarker(
                            record,
                            this.specialData?.data,
                            isDisabled,
                            readonly
                        );
                    }
                }
            );
        }
        this.isCrmStatusbar = true;
        this.field = { ...this.field, component: stageWidgets.get(Widget) };
    }

    get fieldComponentProps() {
        const props = super.fieldComponentProps;
        const { record, name } = this.props;
        const crm = record.model.crmOffline;
        if (
            record.resModel !== LEAD ||
            (!crm?.isDegraded() && !record.model.crmFormState?.pendingCreate)
        ) {
            return props;
        }
        const readonly =
            props.readonly ||
            crm.getFieldDecision(name, record.model.crmFieldFacts(record, name)).status !==
                S.PROTECTED_WRITE;
        return {
            ...props,
            readonly: this.isCrmStatusbar ? props.readonly || props.isDisabled : readonly,
            ...("isDisabled" in props && { isDisabled: props.isDisabled || readonly }),
            ...(name === "tag_ids" &&
                this.type === "many2many_tags" &&
                record === record.model.root &&
                !record.isNew &&
                crm.isDegraded() && { tagLimit: 0 }),
            ...("canCreate" in props && { canCreate: false }),
            ...("canQuickCreate" in props && { canQuickCreate: false }),
            ...("canCreateEdit" in props && { canCreateEdit: false }),
        };
    }
}

class CrmFormCompiler extends formView.Compiler {
    compileHeader(...args) {
        const header = super.compileHeader(...args);
        for (const slot of header.querySelectorAll("StatusBarButtons > t[t-set-slot]")) {
            const button = slot.firstElementChild;
            if (button?.tagName === "ViewButton" && button.hasAttribute("clickParams")) {
                const clickParams = button.getAttribute("clickParams");
                const disabled = button.getAttribute("disabled") || "false";
                slot.setAttribute(
                    "crmActionButton",
                    `{ clickParams: ${clickParams}, disabled: ${disabled} }`
                );
            }
        }
        return header;
    }
}

class CrmFormStatusBarButtons extends formView.Renderer.components.StatusBarButtons {
    static template = "crm.FormStatusBarButtons";

    get canOpenOffline() {
        return (
            this.env.crmFormController?.model.crmOffline.isDegraded() &&
            this.visibleSlotNames.slice(1).some((slot) => this.offlineSlotAction(slot))
        );
    }

    offlineSlotAction(slot) {
        const controller = this.env.crmFormController;
        if (!controller?.model.crmOffline.isDegraded()) {
            return;
        }
        const button = this.props.slots[slot].crmActionButton;
        if (button && !button.disabled) {
            return controller.crmHeaderMarker(button.clickParams)?.available;
        }
    }

    selectOfflineSlot({ currentTarget }) {
        const button = currentTarget.querySelector("button[data-crm-offline-action]");
        if (button && button.dataset.crmOfflineAction === currentTarget.dataset.crmOfflineAction) {
            button.click();
        }
    }
}

class CrmFormLabel extends formView.Renderer.components.FormLabel {
    static template = "crm.FormLabel";

    get offlineReason() {
        const { fieldName, record } = this.props;
        return fieldName === "partner_id" &&
            record.resModel === LEAD &&
            record.model.crmOffline?.isDegraded()
            ? "field_unavailable"
            : undefined;
    }
}

class CrmFormRenderer extends formView.Renderer {
    static components = {
        ...formView.Renderer.components,
        Field: CrmFormField,
        FormLabel: CrmFormLabel,
        StatusBarButtons: CrmFormStatusBarButtons,
    };

    setup() {
        super.setup();
        const controller = this.env.crmFormController;
        const crm = controller?.model.crmOffline;
        if (!crm) {
            return;
        }
        const handleButton = useViewButtonHandler();
        provideViewButtonHandler((params) => {
            const { clickParams, getResParams } = params;
            if (
                crm.isDegraded() ||
                !crm.isPhoneOrApp() ||
                controller.crmHeaderAction(clickParams) !== A.LOST
            ) {
                return handleButton(params);
            }
            return controller.withMobileLostHandoff(
                lostHeaderTrigger(clickParams.name),
                (opening) =>
                    handleButton({
                        ...params,
                        getResParams() {
                            const resParams = getResParams();
                            opening(() => lostButtonContext(clickParams, resParams.evalContext));
                            return resParams;
                        },
                    })
            );
        });
    }
}

class CrmFormCogMenu extends formView.Controller.components.CogMenu {
    static template = "crm.FormCogMenu";

    executeAction(action) {
        const controller = this.env.crmFormController;
        if (
            controller?.model.crmOffline.isPhoneOrApp() &&
            controller.crmHeaderAction({ type: "action", name: action.id }) === A.LOST
        ) {
            return controller.withMobileLostHandoff(ACTIONS_TOGGLE, (opening) => {
                opening(() => ({}));
                return super.executeAction(action);
            });
        }
        return super.executeAction(action);
    }
}

class CrmFormConfirmation extends ConfirmationDialog {
    setup() {
        super.setup();
        onMounted(() => {
            const cancel = this.modalRef()?.querySelector(".modal-footer button + button");
            if (cancel) {
                cancel.dataset.crmOfflineAction = A.RECOVERY;
            }
        });
    }
}

class CrmFormStatusIndicator extends formView.Controller.components.FormStatusIndicator {
    static template = "crm.FormStatusIndicator";
}

class CrmFormSaveIndicator extends Component {
    static template = "crm.FormSaveIndicator";
    static components = { CrmFormStatusIndicator };
    props = useProps({ getIndicatorProps: t.function() });
}

class CrmPhoneFormOfflineStatus extends Component {
    static template = "crm.PhoneFormOfflineStatus";
    static components = { CrmOfflineStatus };
    props = useProps({ leadId: t.number().optional(), fields: t.object().optional() });

    shouldMount() {
        const { crmOffline, model } = this.env;
        return (this.mountedStatus ||= crmOffline.getStatus({ onCrmView: true, model }).visible);
    }
}

class CrmFormController extends formView.Controller {
    static template = "crm.FormView";
    static components = {
        ...formView.Controller.components,
        CogMenu: CrmFormCogMenu,
        CrmFormSaveIndicator,
        CrmPhoneFormOfflineStatus,
        CrmOfflineStatus,
        CrmOfflineHelper,
    };

    get modelParams() {
        return {
            ...super.modelParams,
            crmCanPrepareHistory: () =>
                !this.env.inDialog && Boolean(this.archInfo.xmlDoc.querySelector("chatter")),
        };
    }

    crmOfflineStatusVisible = computed(
        () => this.model.crmOffline?.getStatus({ onCrmView: true, model: this.model }).visible
    );

    shouldMountCrmOfflineStatus() {
        // Keep ownership of an open review dialog if the status becomes hidden.
        return (this.crmOfflineStatusMounted ||= this.crmOfflineStatusVisible());
    }

    setup() {
        super.setup();
        if (!this.model.crmOffline) {
            return;
        }
        useSubEnv({ crmFormController: this });
        const { breadcrumbs, crmBootPipelineBack } = this.env.config;
        const previous = breadcrumbs?.at(-2);
        if (crmBootPipelineBack && previous) {
            const onSelected = previous.onSelected;
            previous.onSelected = () => crmBootPipelineBack(previous.jsId) ?? onSelected();
        }
        this.crmSavePreview = proxy({ revision: 0 });
        this.model.crmCanEdit = () => this.canEdit && !this.props.readonly;
        let pendingPaint;
        const releasePaint = () => {
            pendingPaint?.resolve();
            pendingPaint = undefined;
        };
        onPatched(releasePaint);
        onWillUnmount(releasePaint);
        useListener(document, "visibilitychange", () => {
            if (document.hidden) {
                releasePaint();
            }
        });
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATING", ({ detail }) => {
            const root = this.rootRef();
            if (root && this.model.crmFormLoad?.id) {
                root.querySelector(".o_form_renderer .o-mail-Chatter")?.classList.add("invisible");
                if (!document.hidden) {
                    pendingPaint ??= Promise.withResolvers();
                    detail.paint.push(pendingPaint.promise);
                }
            }
        });
        useListener(document.body, "click", (event) => this.onOfflineBreadcrumbBack(event), {
            capture: true,
        });
        const crm = this.model.crmOffline;
        const view = {
            controlFacts: (action, { target }) => this.crmControlFacts(action, target),
            operationFacts: (op) => this.crmOperationFacts(op),
            ...(!this.env.inDialog && { openSavedLead: this.openSavedLead.bind(this) }),
        };
        this.model.crmIsActive = () => this.model.crmIsAlive() && crm.view === view;
        let disposeViewContext;
        onMounted(() => {
            disposeViewContext = crm.setViewContext(view);
            const load = this.model.crmFormLoad;
            if (load) {
                this.model.drainCrmLeadRead(load);
            }
        });
        onWillUnmount(() => disposeViewContext?.());
        this.setupCrmReconnectScroll();
    }

    setupCrmReconnectScroll() {
        const viewports = [".o_form_view_container", ".o_content"];
        const selectors = [...viewports, ".o-mail-Chatter", ".o-mail-Thread"];
        const historyRendered =
            ".o-mail-Chatter :is(.o-mail-Message[data-persistent], .o-mail-Thread-empty > *, .o-mail-Thread-error)";
        let saved;
        let observer;
        let cancel;
        const setStyle = (element, name, value) => {
            const previous = element.style.getPropertyValue(name);
            const priority = element.style.getPropertyPriority(name);
            element.style.setProperty(name, value);
            return () => element.style.setProperty(name, previous, priority);
        };
        const clear = () => {
            observer?.disconnect();
            cancel?.abort();
            saved?.releaseHelper?.();
            saved?.releaseContent?.();
            saved?.releasePanel?.();
            for (const { viewport, spacer, releaseAnchor } of saved?.positions.values() ?? []) {
                spacer?.remove();
                if (viewport) {
                    viewport.getBoundingClientRect();
                    releaseAnchor();
                }
            }
            observer = undefined;
            cancel = undefined;
            saved = undefined;
        };
        const restore = () => {
            const root = this.rootRef();
            const helper = this.getOfflineLeadHelper();
            if (
                !saved ||
                !root ||
                saved.record !== this.model.root ||
                (helper && helper.reason !== "held_read")
            ) {
                clear();
                return;
            }
            const waiting = helper || (saved.hadChatter && !root.querySelector(historyRendered));
            const helperElement =
                helper && root.querySelector(".o_crm_form_helper > .o_crm_offline_helper");
            const panelBottom =
                root.querySelector(".o_control_panel")?.getBoundingClientRect().bottom ?? 0;
            if (helperElement !== saved.helper) {
                saved.releaseHelper?.();
                saved.helper = helperElement;
                if (helperElement) {
                    const frame = helperElement.parentElement;
                    helperElement.classList.add("position-sticky", "z-1");
                    saved.releaseHelper = () => {
                        helperElement.classList.remove("position-sticky", "z-1");
                        helperElement.style.removeProperty("inset-block-start");
                        frame.style.removeProperty("min-block-size");
                    };
                } else {
                    saved.releaseHelper = undefined;
                }
            }
            for (const [selector, position] of saved.positions) {
                const { top, viewport } = position;
                const element = root.querySelector(selector);
                if (viewport && element === viewport && waiting) {
                    if (helperElement && element.contains(helperElement)) {
                        const frame = helperElement.parentElement;
                        const viewportTop = element.getBoundingClientRect().top;
                        const frameStart =
                            frame.getBoundingClientRect().top -
                            viewportTop +
                            element.scrollTop -
                            element.clientTop;
                        frame.style.minBlockSize = `${Math.max(0, position.extent - frameStart)}px`;
                        helperElement.style.insetBlockStart = `${Math.max(
                            0,
                            panelBottom - viewportTop
                        )}px`;
                    } else if (!helper && element !== saved.stableViewport) {
                        this.reserveCrmScrollPosition(element, position);
                    }
                }
                if (!saved.interacted && element && (element === viewport || !waiting)) {
                    element.scrollTop = top;
                }
            }
            if (!waiting || !saved.positions.size) {
                clear();
            }
        };
        const reserve = () => {
            const helper = this.getOfflineLeadHelper();
            const root = this.rootRef();
            if (
                (helper && helper.reason !== "held_read") ||
                (saved && saved.record !== this.model.root)
            ) {
                clear();
            } else if (
                !saved &&
                root &&
                helper?.reason === "held_read" &&
                this.model.crmFormLoad?.root === this.model.root &&
                root.querySelector(".o_form_renderer")
            ) {
                const positions = new Map();
                const [outer, content] = viewports.map((selector) => root.querySelector(selector));
                const mobile =
                    outer &&
                    content &&
                    ["auto", "scroll"].includes(getComputedStyle(outer).overflowY);
                for (const selector of selectors) {
                    const element = root.querySelector(selector);
                    if (element && (element.scrollTop > 0 || (mobile && element === outer))) {
                        const viewport = viewports.includes(selector) && element;
                        positions.set(selector, {
                            top: element.scrollTop,
                            extent: element.scrollHeight,
                            viewport,
                            releaseAnchor:
                                viewport && setStyle(viewport, "overflow-anchor", "none"),
                        });
                    }
                }
                if (positions.size) {
                    saved = {
                        positions,
                        record: this.model.root,
                        hadChatter: Boolean(root.querySelector(".o-mail-Chatter")),
                    };
                }
                if (mobile) {
                    const panel = root.querySelector(".o_control_panel");
                    const contentStart =
                        content.getBoundingClientRect().top -
                        outer.getBoundingClientRect().top +
                        outer.scrollTop -
                        outer.clientTop;
                    saved.stableViewport = outer;
                    saved.releaseContent = setStyle(
                        content,
                        "min-block-size",
                        `${Math.max(0, outer.scrollHeight - contentStart)}px`
                    );
                    if (panel) {
                        saved.releasePanel = setStyle(
                            panel,
                            "min-block-size",
                            `${panel.getBoundingClientRect().height}px`
                        );
                    }
                }
            }
        };
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATING", reserve);
        onWillPatch(reserve);
        onPatched(() => {
            const root = this.rootRef();
            if (saved && root) {
                if (!observer) {
                    observer = new MutationObserver(restore);
                    observer.observe(root, { childList: true, subtree: true });
                    cancel = new AbortController();
                    for (const type of ["wheel", "touchmove", "pointerdown", "keydown"]) {
                        root.addEventListener(
                            type,
                            () => {
                                saved.interacted = true;
                            },
                            { capture: true, passive: true, signal: cancel.signal }
                        );
                    }
                }
                restore();
            }
        });
        onWillUnmount(clear);
    }

    reserveCrmScrollPosition(viewport, position) {
        const { top } = position;
        const spacer = (position.spacer ??= document.createElement("div"));
        if (!spacer.parentElement) {
            spacer.setAttribute("aria-hidden", "true");
            spacer.className = "o_crm_reconnect_scroll_space flex-shrink-0";
            viewport.append(spacer);
        }
        const offset =
            spacer.getBoundingClientRect().top -
            viewport.getBoundingClientRect().top +
            viewport.scrollTop -
            viewport.clientTop;
        spacer.style.blockSize = `${Math.max(0, top + viewport.clientHeight - offset)}px`;
    }

    crmControlFacts(action, target) {
        const record = this.model.root;
        if (action === A.FORM_FIELD && this.rootRef()?.contains(target)) {
            const name = target.closest(".o_field_widget[name]")?.getAttribute("name");
            return this.model.crmFieldFacts(
                record,
                name,
                undefined,
                target.readOnly || target.disabled
            );
        }
        if (action === A.SAVED_STATE && this.isPipelineBreadcrumbBack(target)) {
            const selection = this.findSavedBackPipeline({ recovery: true });
            return { savedBreadcrumb: Boolean(selection) };
        }
        return this.crmActionFacts(action);
    }

    isPipelineBreadcrumbBack(target) {
        const back = target?.closest?.(BREADCRUMB_BACK);
        return (
            back &&
            !this.env.inDialog &&
            (back.closest(".o_navbar_breadcrumbs") || this.rootRef()?.contains(back))
        );
    }

    findSavedBackPipeline({ recovery = false } = {}) {
        const crm = this.model.crmOffline;
        if (!crm.canUseSavedData()) {
            return;
        }
        const action = this.actionService.currentController?.action;
        const isPipeline = action?.xml_id === PIPELINE;
        const breadcrumb = this.env.config.breadcrumbs.at(-2);
        const previous =
            isPipeline &&
            breadcrumb &&
            [action.controllers?.kanban, action.controllers?.list].find(
                (controller) => controller?.jsId === breadcrumb.jsId
            );
        const selection = previousCrmPipeline(crm, previous);
        if (selection || !recovery) {
            return selection;
        }
        const destination = crm.state.pipelines.find(
            (pipeline) => !isPipeline || pipeline.actionId === action.id
        );
        return destination && { destination };
    }

    crmOperationFacts({ kind, params }) {
        const record = this.model.root;
        const ids = kind === "lost" ? params.lead_ids : params.args?.[0];
        if (
            !ids ||
            !record ||
            record.resModel !== LEAD ||
            (record.isNew
                ? kind !== "call_kw" || ids.length
                : ids.length !== 1 || ids[0] !== record.resId)
        ) {
            return;
        }
        const action =
            kind === "call_button"
                ? this.crmHeaderAction({ type: "object", name: params.method })
                : {
                      web_unlink: A.DELETE,
                      action_archive: A.ARCHIVE,
                      action_unarchive: A.UNARCHIVE,
                  }[params.method];
        return this.crmActionFacts(action, { includePendingState: false });
    }

    onRecordChanged(record) {
        super.onRecordChanged(...arguments);
        if (record === this.model.root && this.model.crmOffline?.isDegraded()) {
            this.crmSavePreview.revision++;
        }
    }

    get crmSaveUnsafe() {
        const crm = this.model.crmOffline;
        if (!crm?.isDegraded()) {
            return false;
        }
        this.crmSavePreview.revision;
        return crm.getCapability(A.FORM_SAVE, this.crmActionFacts(A.FORM_SAVE)).reason === "unsafe";
    }

    crmActionFacts(action, { includePendingState } = {}) {
        const facts = this.model.crmRecordFacts(this.model.root, { action, includePendingState });
        if (action === A.DELETE) {
            facts.canWrite &&= this.archInfo.activeActions.delete;
        } else if (action === A.ARCHIVE || action === A.UNARCHIVE) {
            facts.canWrite &&= this.archiveEnabled;
        } else if (action === A.FORM_SAVE) {
            const record = this.model.root;
            facts.hasAttachments = Boolean(record?.context.pending_attachment_ids?.length);
            if (record && this.model.crmOffline.isDegraded()) {
                facts.values = record.previewCrmSaveValues();
            }
        }
        return facts;
    }

    getOfflineLeadHelper() {
        const { crmOffline: crm, crmFormState, crmFormLoad: load } = this.model;
        if (!crm || !load) {
            return;
        }
        crm.state.readRevision;
        if (crm.isLeadRevoked(load.id)) {
            return { reason: "lead_unavailable", token: crmFormState.helper?.token ?? load.token };
        }
        if (crmFormState.helper) {
            return crmFormState.helper;
        }
        if (
            load.withheld ||
            crm.isFormReadWithheld() ||
            (crm.isDegraded() && load.pending) ||
            (load.saved && (crm.requiresNetworkRead() || !this.model.canPaintCrmLead(load))) ||
            (load.saved === "snapshot" && !crm.canUseSavedData())
        ) {
            return { reason: "held_read", token: load.token };
        }
    }

    displayName() {
        if (this.getOfflineLeadHelper()) {
            return "";
        }
        const title = super.displayName();
        const { crmOffline: crm, crmFormLoad: load, root } = this.model;
        if (!title && load?.saved && load.id === root.resId && crm.isDegraded()) {
            return (root._values.name || "").split("\n")[0];
        }
        return title;
    }

    async openSavedLead(leadId, isCurrent) {
        const controller = this.actionService.currentController;
        const { root } = this.model;
        if (
            !isCurrent() ||
            !(await clearUncommittedChanges(this.env.bus)) ||
            !isCurrent() ||
            this.model.root !== root
        ) {
            return false;
        }
        await this.model.load({ resId: leadId, resIds: [leadId] });
        if (!isCurrent() || this.model.root.resId !== leadId || this.getOfflineLeadHelper()) {
            return false;
        }
        this.props.updateActionState({ resId: leadId });
        router.replaceState(controller.state, { replace: true, sync: true });
        return true;
    }

    async beforeLeave(options) {
        const helper = this.getOfflineLeadHelper();
        if (helper) {
            return (
                options?.forceLeave ||
                helper.reason === "lead_unavailable" ||
                !this.model.root.dirty
            );
        }
        return super.beforeLeave(options);
    }

    async beforeUnload(ev) {
        const { crmOffline, crmFormLoad, root } = this.model;
        if (
            crmOffline?.companyReloadPending &&
            crmFormLoad?.withheld &&
            crmFormLoad.withdrawnRoot &&
            toRaw(root) === toRaw(crmFormLoad.withdrawnRoot) &&
            !root.dirty
        ) {
            return;
        }
        return super.beforeUnload(ev);
    }

    async beforeVisibilityChange() {
        if (!this.getOfflineLeadHelper()) {
            return super.beforeVisibilityChange();
        }
    }

    async onOfflineBreadcrumbBack(event) {
        const crm = this.model.crmOffline;
        if (!crm.isDegraded() || !this.isPipelineBreadcrumbBack(event.target)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        return this.returnToSavedPipeline({ recovery: true });
    }

    async returnToSavedPipeline({ recovery = false } = {}) {
        const { breadcrumbs, crmBootPipelineBack } = this.env.config;
        const crm = this.model.crmOffline;
        const controller = this.actionService.currentController;
        const generation = crm.generation;
        const scope = crm.savedPipelineScope();
        const isCurrent = () =>
            status(this) === "mounted" &&
            controller === this.actionService.currentController &&
            crm.isCurrent(generation) &&
            crm.savedPipelineScope() === scope;
        const mixedViewportBack = crmBootPipelineBack?.(breadcrumbs?.at(-2)?.jsId);
        if (mixedViewportBack) {
            await mixedViewportBack;
            if (!recovery || !isCurrent()) {
                return;
            }
        }
        const previous = this.findSavedBackPipeline();
        const { destination, readState } = previous ?? {};
        if (this.model.crmFormState?.pendingCreate && destination?.viewType === "kanban") {
            const saved = await crm.readSaved("getPipeline", [destination]);
            if (
                isCurrent() &&
                crm.canUseSavedData() &&
                saved?.extent &&
                matchesCrmPipelineReadState(saved, readState)
            ) {
                return this.actionService.restore(breadcrumbs.at(-2).jsId);
            }
        }
        const choices = recovery
            ? crm.state.pipelines.filter(
                  ({ actionId }) =>
                      controller?.action.xml_id !== PIPELINE || controller.action.id === actionId
              )
            : [];
        return recoverCrmPipeline(crm, isCurrent, { previous, choices });
    }

    async onOfflineHelperBack({ allowVirtualPredecessor = true } = {}) {
        if (this.env.inDialog) {
            return this.env.dialogData.close();
        }
        const crm = this.model.crmOffline;
        const controller = this.actionService.currentController;
        if (crm?.isDegraded()) {
            const recovery = allowVirtualPredecessor || controller?.action.xml_id !== PIPELINE;
            return this.returnToSavedPipeline({ recovery });
        }
        if (
            this.getOfflineLeadHelper()?.reason === "lead_unavailable" &&
            controller?.action.xml_id === PIPELINE
        ) {
            try {
                await crm.loadPipelineViews(controller.action);
            } catch (error) {
                if (!(error instanceof ConnectionLostError)) {
                    throw error;
                }
                if (controller === this.actionService.currentController) {
                    crm.announce("not_saved");
                }
                return;
            }
            if (controller !== this.actionService.currentController) {
                return;
            }
        }
        return this.env.config.historyBack();
    }

    crmHeaderAction(clickParams) {
        return this.model.crmOffline.leadHeaderAction(clickParams, this.model.root);
    }

    crmMenuAction(item) {
        if (!item.callback) {
            return this.crmHeaderAction({ type: "action", name: item.action?.id });
        }
        return Object.hasOwn(stateActions, item.key) ? stateActions[item.key] : undefined;
    }

    crmHeaderMarker(clickParams) {
        const action = this.crmHeaderAction(clickParams);
        if (action) {
            const crm = this.model.crmOffline;
            const facts = this.crmActionFacts(action);
            facts.recordKnown &&= crm.canUseSavedData();
            return crm.markerFor(action, facts);
        }
    }

    crmActionAvailable(action) {
        return (
            this.model.crmOffline.getCapability(action, this.crmActionFacts(action)).status ===
            S.PROTECTED_WRITE
        );
    }

    openOfflineLost(record, context, trigger) {
        const controller = this.actionService.currentController;
        this.dialogService.add(
            CrmLostOfflineDialog,
            {
                leadId: record.resId,
                context: makeContext([user.context, record.context, context]),
            },
            {
                onClose: (outcome) => {
                    if (
                        outcome?.authorityLost ||
                        status(this) !== "mounted" ||
                        record !== this.model.root ||
                        controller !== this.actionService.currentController
                    ) {
                        return;
                    }
                    const root = this.rootRef();
                    if (outcome?.accepted) {
                        const heading = root?.querySelector(".oe_title h1");
                        if (heading && !heading.hasAttribute("tabindex")) {
                            heading.tabIndex = -1;
                        }
                        heading?.focus({ preventScroll: true });
                    } else {
                        root?.querySelector(trigger)?.focus({ preventScroll: true });
                    }
                },
            }
        );
    }

    async withMobileLostHandoff(trigger, openWizard) {
        const { crmOffline: crm, root: record } = this.model;
        const generation = crm.generation;
        const controller = this.actionService.currentController;
        const isCurrent = () =>
            status(this) === "mounted" &&
            record === this.model.root &&
            controller === this.actionService.currentController &&
            crm.isCurrent(generation);
        let getContext;
        let failedToOpen = false;
        try {
            await openWizard((openingContext) => {
                getContext = openingContext;
            });
        } catch (error) {
            if (
                !getContext ||
                !crm.isDegraded() ||
                !(
                    error instanceof ConnectionLostError ||
                    error?.cause instanceof ConnectionLostError
                )
            ) {
                throw error;
            }
            failedToOpen = true;
        }
        if (!getContext || !crm.isDegraded() || !isCurrent()) {
            return;
        }
        if (!failedToOpen) {
            await this.actionService.doAction({
                type: "ir.actions.act_window_close",
                infos: { noReload: true },
            });
        }
        if (crm.isDegraded() && isCurrent() && this.canExecuteCrmAction(A.LOST)) {
            this.openOfflineLost(record, getContext(), trigger);
        }
    }

    canExecuteCrmAction(action, { beforeSave = false } = {}) {
        const { crmOffline: crm, root, crmFormState } = this.model;
        const degraded = crm.isDegraded();
        const facts =
            degraded || crm.isPhoneOrApp()
                ? this.crmActionFacts(action)
                : {
                      pendingCreate: Boolean(crmFormState.pendingCreate),
                      pendingStateAction: crm.hasPendingStateAction([root?.resId]),
                  };
        const decision =
            action === A.LOST || (beforeSave && degraded)
                ? crm.getCapability(action, facts)
                : crm.getWriteRoute(action, facts);
        if (decision.status === S.UNAVAILABLE) {
            crm.announce(decision.reason);
            return false;
        }
        return true;
    }

    async beforeExecuteActionButton(clickParams) {
        const { crmOffline: crm, root: record } = this.model;
        if (!crm || clickParams.special === "cancel") {
            return super.beforeExecuteActionButton(clickParams);
        }
        const nativeWrite =
            record?.resModel === LEAD &&
            clickParams.type === "object" &&
            clickParams.name === "action_set_automated_probability";
        const action = crm.leadHeaderAction(clickParams, record);
        if (
            (action || crm.isDegraded()) &&
            !this.canExecuteCrmAction(
                action ?? (clickParams.special === "save" ? A.FORM_SAVE : A.CONNECTION_ACTION),
                { beforeSave: Boolean(action) }
            )
        ) {
            return false;
        }
        const saved = await super.beforeExecuteActionButton(clickParams);
        if (saved === false || (!action && !nativeWrite)) {
            return saved;
        }
        if (
            record !== this.model.root ||
            !this.canExecuteCrmAction(action ?? A.CONNECTION_ACTION)
        ) {
            return false;
        }
        if (action === A.LOST && crm.isDegraded()) {
            this.openOfflineLost(
                record,
                lostButtonContext(clickParams, record.evalContext),
                lostHeaderTrigger(clickParams.name)
            );
            return false;
        }
        if (nativeWrite) {
            const { notification } = this.model;
            clickParams.buttonRpc = async (...args) => {
                if (crm.isDegraded()) {
                    throw new OfflineUnavailableError(getCrmOfflineReason("change_not_saved"));
                }
                try {
                    return await rpc(...args);
                } catch (error) {
                    if (!(error instanceof ConnectionLostError)) {
                        throw error;
                    }
                    notification.add(getCrmOfflineReason("unprotected_write"), { type: "warning" });
                    return { type: "ir.actions.act_window_close", infos: { noReload: true } };
                }
            };
        } else if (action === A.WON || action === A.RESTORE) {
            clickParams.buttonRpc = makeCrmButtonRpc(crm, this.offlinePlugin);
        }
        return saved;
    }

    get isNewButtonAvailableOffline() {
        return !this.model.crmOffline?.isDegraded() && super.isNewButtonAvailableOffline;
    }

    create() {
        if (this.model.crmOffline?.isDegraded()) {
            this.model.crmOffline.announce("needs_connection");
            return false;
        }
        return super.create(...arguments);
    }

    async save(params) {
        const saved = await super.save(params);
        if (saved && this.model.crmFormState?.pendingCreate && !this.env.inDialog) {
            await this.onOfflineHelperBack({ allowVirtualPredecessor: false });
        }
        return saved;
    }

    getStaticActionMenuItems() {
        const items = super.getStaticActionMenuItems();
        const { callback } = items.archive;
        items.archive.callback = (...args) =>
            this.model.crmOffline?.isDegraded()
                ? this.dialogService.add(CrmFormConfirmation, this.archiveDialogProps)
                : callback(...args);
        return items;
    }

    async shouldExecuteAction(item) {
        const crm = this.model.crmOffline;
        const action = crm && this.crmMenuAction(item);
        if (
            crm &&
            ((action && action !== A.LOST) || crm.isDegraded()) &&
            !this.canExecuteCrmAction(action ?? A.CONNECTION_ACTION, {
                beforeSave: Boolean(action && !item.skipSave),
            })
        ) {
            return false;
        }
        if (action !== A.LOST) {
            return super.shouldExecuteAction(item);
        }
        const record = this.model.root;
        if (!(await super.shouldExecuteAction(item)) || record !== this.model.root) {
            return false;
        }
        if (!crm.isDegraded()) {
            return true;
        }
        if (this.canExecuteCrmAction(action)) {
            this.openOfflineLost(record, {}, ACTIONS_TOGGLE);
        }
        return false;
    }

    crmConfirmationProps(props, action, defaultClass) {
        if (!this.model.crmOffline?.isDegraded()) {
            return props;
        }
        const record = this.model.root;
        return {
            ...props,
            confirmClass: `${defaultClass} ${stateActionClass(action)}`,
            confirm: () =>
                record === this.model.root && this.canExecuteCrmAction(action) && props.confirm(),
        };
    }

    get archiveDialogProps() {
        return this.crmConfirmationProps(super.archiveDialogProps, A.ARCHIVE, "btn-primary");
    }

    async deleteRecord() {
        if (!this.model.crmOffline?.isDegraded()) {
            return super.deleteRecord();
        }
        if (this.canExecuteCrmAction(A.DELETE)) {
            this.dialogService.add(
                CrmFormConfirmation,
                this.crmConfirmationProps(
                    {
                        ...super.deleteConfirmationDialogProps,
                        body: deleteConfirmationMessage,
                        cancel: () => {},
                        cancelLabel: _t("No, keep it"),
                        confirmLabel: _t("Delete"),
                        title: _t("Bye-bye, record!"),
                    },
                    A.DELETE,
                    "btn-danger"
                )
            );
        }
    }
}

registry.category("views").add("crm_form", {
    ...formView,
    props: withCrmPreloadedViewId((props, view, config) => {
        if ("crmBootPipelineBack" in props) {
            const { crmBootPipelineBack, ...formProps } = props;
            config.crmBootPipelineBack = crmBootPipelineBack;
            return formView.props(formProps, view);
        }
        return formView.props(props, view);
    }),
    Model: CrmFormModel,
    Controller: CrmFormController,
    Renderer: CrmFormRenderer,
    Compiler: CrmFormCompiler,
});
