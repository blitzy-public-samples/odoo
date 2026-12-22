import { effect as observe, markRaw, markup, onMounted, onWillDestroy, onWillUnmount, proxy, status, useListener } from "@odoo/owl";
import { makeCrmButtonRpc, makeCrmKeyedOrm } from "@crm/offline/crm_keyed_orm";
import { CrmLostOfflineDialog } from "@crm/offline/crm_lost_offline_dialog";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
} from "@crm/offline/crm_offline_capabilities";
import { CrmOfflineHelper as OfflineHelper } from "@crm/offline/crm_offline_helper";
import {
    CRM_OFFLINE_HANDLER,
    getCrmLeadSaveEdits,
    projectCrmSaveValues,
    readCrmSaveChoices,
} from "@crm/offline/crm_offline_operations";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";
import { checkRainbowmanMessage } from "@crm/views/check_rainbowman_message";
import { browser } from "@web/core/browser/browser";
import { ConfirmationDialog, deleteConfirmationMessage } from "@web/core/confirmation_dialog/confirmation_dialog";
import { makeContext } from "@web/core/context";
import { _t } from "@web/core/l10n/translation";
import { ConnectionLostError } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { shallowEqual } from "@web/core/utils/arrays";
import { deepEqual, pick } from "@web/core/utils/objects";
import { FetchRecordError } from "@web/model/relational_model/errors";
import { useSubEnv } from "@web/owl2/utils";
import { formView } from "@web/views/form/form_view";
import { provideViewButtonHandler, useViewButtonHandler } from "@web/views/view_button/view_button_hook";

const LEAD = "crm.lead";
const PIPELINE = "crm.crm_lead_action_pipeline";
const MOBILE_BACK = "button.o_back_button[data-available-offline]";
const ACTIONS_TOGGLE = ".o_cp_action_menus button.dropdown-toggle";
const lostHeaderTrigger = (name) =>
    `.o_statusbar_buttons button[name="${CSS.escape(name)}"], .o_statusbar_buttons .dropdown-toggle-split`;

function lostButtonContext(clickParams, evalContext) {
    return makeContext([makeContext([clickParams.context], evalContext), clickParams.buttonContext]);
}
const retiredLoad = new Error("CRM form load retired");
const crmFormInputs = new WeakMap();
const scoringFields = new Set(["automated_probability", "probability"]);
const partnerSyncFields = [
    ["email_from", "email", "partner_email_update"],
    ["phone", "phone", "partner_phone_update"],
];

function partnerSnapshotSource(lead) {
    return [lead.partner_id?.id, lead.email_from, lead.phone];
}
const stateActions = { archive: A.ARCHIVE, unarchive: A.UNARCHIVE, delete: A.DELETE };
const stateActionClass = (action) => `o_crm_offline_${action}`;

function leadReadDenied(error) {
    return (
        error instanceof FetchRecordError ||
        ["odoo.exceptions.AccessError", "odoo.exceptions.MissingError"].includes(error.exceptionName)
    );
}

class CrmFormRecord extends formView.Model.Record {
    _setData(data) {
        super._setData(...arguments);
        const { model } = this;
        if (this.config.isRoot && this.resModel === LEAD && data?.id && data.id === this.resId) {
            model.captureCrmPartnerSnapshot(model.crmFormLoad, data.id, this._values, this.context);
        }
    }

    _applyChanges(changes) {
        const undo = super._applyChanges(...arguments);
        if (!this.model.crmOffline) {
            return undo;
        }
        const previous = crmFormInputs.get(this._changes) ?? new Set();
        crmFormInputs.set(this._changes, new Set([...previous, ...Object.keys(changes)]));
        return () => {
            undo();
            crmFormInputs.set(this._changes, previous);
        };
    }

    _addSavePoint() {
        super._addSavePoint(...arguments);
        this._savePoint.crmInputs = crmFormInputs.get(this._changes);
    }

    _discard() {
        const inputs = this._savePoint?.crmInputs;
        super._discard(...arguments);
        if (inputs) {
            crmFormInputs.set(this._changes, inputs);
        }
    }

    protectedSaveValues(values) {
        const inputs = crmFormInputs.get(this._changes) ?? new Set();
        const recordValues = this._getChanges();
        const defaults = this.isNew && this._getChanges({});
        const readiness = this.model.offlinePlugin.getKeyedReadiness(CRM_OFFLINE_HANDLER);
        const hasCustomOnchange = readiness?.onchange_fields?.some((field) => inputs.has(field));
        return Object.fromEntries(Object.entries(values).filter(([field, value]) => {
            if (inputs.has(field) || !deepEqual(value, recordValues[field])) {
                return true;
            }
            if (scoringFields.has(field) && !hasCustomOnchange) {
                return false;
            }
            return !defaults || !deepEqual(value, defaults[field]);
        }));
    }

    _augmentPartnerFields() {
        const { _changes: changes, _values: values } = this;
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
        return { forcedFields, shown, source: forcedFields.length && partnerSnapshotSource(values) };
    }

    _isUrgentBeaconSave() {
        const { env, useSendBeaconToSaveUrgently, _urgentSave } = this.model;
        return _urgentSave && useSendBeaconToSaveUrgently && !env.inDialog;
    }

    _refuseUrgentBeacon() {
        if (!this._isUrgentBeaconSave()) {
            return false;
        }
        const { crmOffline: crm } = this.model;
        const owner = crm?.ownerActive && crm.owner;
        const blocked = crm?.isDegraded() ||
            (owner && browser.localStorage.getItem(`crm_offline_busy:${owner.db}:${owner.uid}`) !== null);
        return Boolean(blocked && (this.isNew || Object.keys(this._getChanges()).some((key) => key !== "id")));
    }

    async _save() {
        if (this.resModel !== LEAD) {
            return super._save(...arguments);
        }
        const { model } = this;
        if (this.isNew && model.crmFormState?.pendingCreate) {
            return true;
        }
        if (this._isUrgentBeaconSave() && model.crmOffline?.isPhoneOrApp() &&
            !this.isNew && !Object.keys(this._getChanges()).length) {
            return super._save(...arguments);
        }
        const augmentation = this._augmentPartnerFields();
        const changeStage = "stage_id" in this._changes && this._values.stage_id !== this.data.stage_id;
        const save = markRaw({ record: this, resId: this.resId, augmentation, queued: false });
        const previous = model.crmSave;
        try {
            if (this._refuseUrgentBeacon()) {
                return this._warnCrmUrgentSave();
            }
            model.crmSave = save;
            model._crmQueuedSave = undefined;
            const result = await super._save(...arguments);
            if (result && this.resId && this.resId !== save.resId && model.crmOffline && !save.queued) {
                const load = model.startCrmFormLoad(this.resId);
                load.authorized = true;
                load.pending = false;
                model.captureCrmPartnerSnapshot(load, this.resId, this._values, this.context);
            }
            if (result && changeStage && !save.queued && !model.crmOffline?.isDegraded()) {
                await checkRainbowmanMessage(model.orm, model.effect, this.resId);
            }
            return result;
        } finally {
            for (const field of augmentation.forcedFields) {
                if (this._changes[field] === augmentation.shown[field]) {
                    delete this._changes[field];
                }
            }
            if (model.crmSave === save) {
                model.crmSave = previous;
                model._crmQueuedSave = undefined;
            }
        }
    }

    _warnCrmUrgentSave() {
        const { model } = this;
        if (this._checkValidity({ displayNotification: true })) {
            model._closeUrgentSaveNotification?.();
            model._closeUrgentSaveNotification = model.notification.add(
                _t(
                    "Heads up! Your recent changes cannot be saved automatically while you are offline. Please click the %(uploadIcon)s button now to ensure your work is saved before you exit this tab.",
                    { uploadIcon: markup`<i class="oi oi-fw" data-icon="cloud_upload"></i>` }
                ),
                { sticky: true }
            );
        }
        return false;
    }

    _offlineSave() {
        if (this.resModel !== LEAD) {
            return super._offlineSave();
        }
        const { crmSave, _crmQueuedSave: entry, crmOffline: crm } = this.model;
        this.model._crmQueuedSave = undefined;
        const params = entry?.value.request.params;
        if (crmSave?.record !== this || params?.model !== LEAD || params.method !== "web_save" ||
            params.args[0].length !== Number(Boolean(crmSave.resId)) ||
            params.args[0][0] !== (crmSave.resId || undefined) || !crm?.ownerActive) {
            crm?.announce("change_not_saved");
            return false;
        }
        crmSave.queued = true;
        this._commitSave();
        if (entry.creates) {
            this.model.crmFormState.pendingCreate = entry.key;
            this.model.notify();
        }
        return true;
    }

    async _update(changes, options) {
        const { crmOffline: crm } = this.model;
        if (this.resModel === LEAD && crm?.isDegraded()) {
            for (const [name, value] of Object.entries(changes)) {
                const facts = this.model.crmFieldFacts(this, name, value);
                const decision = crm.getFieldDecision(name, facts);
                if (decision.status !== S.PROTECTED_WRITE) {
                    const keepUrgentDraft = this._isUrgentBeaconSave() && crm.isPhoneOrApp() &&
                        crm.ownerActive && facts.canWrite &&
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
        this.crmFormState = proxy({ leadId: null, helper: null, pendingCreate: null, choices: {} });
        this.crmIsAlive = params.isAlive ?? (() => true);
        this.crmLoadOptions = markRaw(new WeakMap());
        this.crmLoadConfigs = markRaw(new WeakMap());
        this.orm = makeCrmKeyedOrm(this.orm, this, {
            crmOffline,
            prepareFormSave: (params, options) => this.prepareCrmFormSave(params, options),
        });
        onWillDestroy(() => this.releaseCrmPartnerWait?.());
        const rpc = this.orm.rpc;
        this.orm.rpc = (url, params, settings) => {
            const load = this.crmLoadOptions.get(settings?.cache);
            if (load && params.model === LEAD && params.method === "web_read") {
                load.specification = params.kwargs.specification;
            }
            return rpc(url, params, settings);
        };
        useListener(this.env.bus, "CRM_OFFLINE:READ_DATA_INVALIDATED", ({ detail }) => {
            const id = this.crmFormLoad?.id;
            if (id && (!detail.ids || detail.ids.includes(id))) {
                this.withholdCrmLead(id, crmOffline.isLeadRevoked(id) ? "lead_unavailable" : "held_read");
            }
        });
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATED", () => {
            const load = this.crmFormLoad;
            if (load?.id && (!this.isCrmFormLoadCurrent(load) || load.withheld)) {
                void this.reloadCrmLead(load, { mergeDraft: true });
            }
        });
        let previousLead;
        let pending = [];
        onWillDestroy(observe(() => {
            const { leadId } = this.crmFormState;
            if (previousLead !== leadId || !crmOffline.ownerActive) {
                pending = [];
                previousLead = leadId;
            }
            if (!leadId || crmOffline.state.checking || crmOffline.state.awaitingScope) {
                return;
            }
            if (!crmOffline.isDegraded() && !pending.length) {
                return;
            }
            const entries = crmOffline.getEntries().filter(({ leadId: target, state }) =>
                target === leadId && state === "pending"
            );
            const settled = pending.some((key) => !entries.some((entry) => entry.key === key));
            pending = entries.map(({ key }) => key);
            if (settled && !crmOffline.isDegraded()) {
                void this.reloadCrmLead(this.crmFormLoad, { keepEdits: true });
            }
        }));
        onWillDestroy(observe(() => {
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
                queueMicrotask(() => this.refreshCrmFieldChoices(revision));
            }
        }));
    }

    prepareCrmFormSave(params, { degraded }) {
        const save = this.crmSave;
        const [ids, values] = params.args;
        if (!save || save.record !== this.root || ids.length !== Number(Boolean(save.resId)) ||
            ids[0] !== (save.resId || undefined)) {
            return;
        }
        const { forcedFields, shown, source } = save.augmentation;
        const protectedValues = save.record.protectedSaveValues(values);
        const current = () => this.getCrmPartnerSnapshot(save.record);
        const snapshot = forcedFields.length ? current() : undefined;
        const matches = snapshot && shallowEqual(snapshot.source, source);
        const prepare = (useSnapshot) => {
            const partnerValues = useSnapshot && matches && current() === snapshot && snapshot.values;
            return {
                params: { ...params, args: [ids, protectedValues] },
                augmentation: forcedFields.length && { forcedFields, shown: { ...partnerValues, ...shown } },
                pendingStageId: !save.resId && (values.stage_id || undefined),
            };
        };
        if (!degraded && matches && snapshot.pending && partnerSyncFields.some(([field, partnerField]) =>
            forcedFields.includes(field) && Object.hasOwn(protectedValues, field) &&
            !Object.hasOwn(shown, `partner_${partnerField}`) && snapshot.fields.includes(partnerField))) {
            return { waitForSnapshot: this.waitForCrmPartnerSnapshot(save.record, snapshot), prepare };
        }
        return prepare(true);
    }

    captureCrmPartnerSnapshot(load, id, lead, context) {
        const crm = this.crmOffline;
        if (load?.id !== id || !load.authorized || load.saved || !crm.isPhoneOrApp() ||
            crm.isDegraded() || !this.canPaintCrmLead(load) || !this.isCrmFormLoadCurrent(load)) {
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
        const fields = partnerId && partnerSyncFields
            .filter(([field, partnerField]) => lead[field] && !Object.hasOwn(lead.partner_id, partnerField))
            .map(([, partnerField]) => partnerField);
        if (!fields?.length) {
            return;
        }
        const snapshot = { source, fields };
        load.partnerSnapshot = snapshot;
        snapshot.pending = this.orm.silent.read("res.partner", [partnerId], fields, { context })
            .catch(() => [])
            .then((records) => {
                snapshot.pending = undefined;
                const partner = records?.[0];
                if (partner?.id === partnerId && !crm.isDegraded() && load.partnerSnapshot === snapshot &&
                    this.isCrmFormLoadCurrent(load) && this.canPaintCrmLead(load)) {
                    snapshot.values = Object.fromEntries(fields.map((field) => [`partner_${field}`, partner[field]]));
                }
            });
    }

    getCrmPartnerSnapshot(record) {
        const load = this.crmFormLoad;
        const snapshot = load?.partnerSnapshot;
        if (record === this.root && load?.id === record.resId && snapshot &&
            this.isCrmFormLoadCurrent(load) && this.canPaintCrmLead(load) &&
            shallowEqual(snapshot.source, partnerSnapshotSource(record._values))) {
            return snapshot;
        }
    }

    waitForCrmPartnerSnapshot(record, snapshot) {
        const crm = this.crmOffline;
        const interrupted = Promise.withResolvers();
        this.releaseCrmPartnerWait = interrupted.resolve;
        const stop = observe(() => {
            crm.state.readRevision;
            if (crm.isDegraded() || !crm.isPhoneOrApp() || this.getCrmPartnerSnapshot(record) !== snapshot) {
                interrupted.resolve(false);
            }
        });
        return Promise.race([snapshot.pending.then(() => true), interrupted.promise]).finally(() => {
            stop();
            this.releaseCrmPartnerWait = undefined;
        });
    }

    async refreshCrmFieldChoices(revision) {
        const crm = this.crmOffline;
        const load = this.crmFormLoad;
        if (!load || !this.canPaintCrmLead(load) || !crm.canUseSavedData()) {
            return;
        }
        const [people, tags] = await Promise.all([
            this.offlinePlugin.searchMany2XRecords("res.users", ""),
            this.offlinePlugin.searchMany2XRecords("crm.tag", ""),
        ]);
        if (this.canPaintCrmLead(load) && crm.canUseSavedData() && revision === crm.state.readRevision) {
            this.crmFormState.choices = { salespeopleSaved: Boolean(people?.length), tagsSaved: Boolean(tags?.length) };
        }
    }

    async reloadCrmLead(load, { keepEdits = false, mergeDraft = false } = {}) {
        await this.mutex.getUnlockedDef();
        if (!this.crmIsAlive() || !load || this.crmFormLoad !== load || this.crmOffline.isLeadRevoked(load.id)) {
            return;
        }
        const record = this.root;
        if (keepEdits && record?.dirty) {
            return;
        }
        if (mergeDraft && record?.dirty && record.resId === load.id) {
            try {
                await this._updateConfig(record.config, {}, {
                    commit: (values) => {
                        const refreshed = this.crmFormLoad;
                        const keepChanges = record.dirty && values.id === record.resId &&
                            refreshed.authorized && !refreshed.saved && this.canPaintCrmLead(refreshed);
                        const text = keepChanges && pick(record._textValues, ...Object.keys(record._changes));
                        record._setData(values, { keepChanges });
                        if (keepChanges) {
                            Object.assign(record._textValues, text);
                            record._setEvalContext();
                            record.dirty = true;
                        }
                    },
                });
            } catch (error) {
                if (error !== retiredLoad) {
                    throw error;
                }
            }
        } else {
            await this.load({ resId: load.id });
        }
        if (this.crmIsAlive()) {
            this.notify();
        }
    }

    startCrmFormLoad(id) {
        this.releaseCrmPartnerWait?.();
        const token = this.crmOffline.beginLoad("view");
        const load = markRaw({ id, token, pending: true });
        this.crmFormLoad = load;
        this.crmFormState.leadId = id;
        this.crmFormState.helper = null;
        this.crmFormState.choices = {};
        return load;
    }

    withholdCrmLead(id, reason) {
        const load = this.startCrmFormLoad(id);
        load.pending = false;
        load.withheld = true;
        this.showCrmLeadHelper(load, reason);
    }

    isCrmFormLoadCurrent(load) {
        return this.crmFormLoad === load && this.crmIsAlive() && this.crmOffline.isLoadCurrent(load.token);
    }

    canPaintCrmLead(load) {
        const crm = this.crmOffline;
        return this.crmFormLoad === load && this.crmIsAlive() &&
            !crm.state.checking && !crm.state.awaitingScope && !crm.isLeadRevoked(load.id) &&
            (this.isCrmFormLoadCurrent(load) || (!crm.owner && !crm.isDegraded()));
    }

    showCrmLeadHelper(load, reason) {
        if (this.crmFormLoad === load && this.crmIsAlive()) {
            this.crmFormState.helper = { reason, token: load.token };
            this.notify();
        }
    }

    _getCacheParams(config, rootLoadPromise) {
        const cache = super._getCacheParams(...arguments);
        const crm = this.crmOffline;
        if (!crm || !config.isRoot || !config.resId || this.orm.isSample) {
            return cache;
        }
        const load = this.startCrmFormLoad(config.resId);
        this.crmLoadConfigs.set(config, load);
        const { onSource } = crm.cacheOptions(load.token);
        const options = {
            ...cache,
            noCache: cache?.noCache || crm.isDegraded() || crm.state.checking || crm.state.awaitingScope,
            onSource: (source) => {
                if (this.canPaintCrmLead(load)) {
                    load.source = source;
                    onSource(source);
                }
            },
            callback: async (records, hasChanged) => {
                if (!this.canPaintCrmLead(load)) {
                    return;
                }
                await rootLoadPromise;
                if (!this.canPaintCrmLead(load)) {
                    return;
                }
                const latest = records.find(({ id }) => id === load.id);
                if (!latest) {
                    if (crm.isDegraded() || load.saved || this.crmFormState.helper) {
                        this.showCrmLeadHelper(load, "lead_unavailable");
                    } else {
                        await cache?.callback(records, hasChanged);
                    }
                    return;
                }
                const recovering = Boolean(this.crmFormState.helper) || load.saved;
                await cache?.callback(records, hasChanged || recovering);
                if (this.canPaintCrmLead(load)) {
                    load.authorized = true;
                    load.saved = false;
                    load.pending = false;
                    load.withheld = false;
                    this.crmFormState.helper = null;
                    if (load.specification && this.isCrmFormLoadCurrent(load)) {
                        void crm.capture("saveLead", [load.id, { specification: load.specification, records }], load.token, load.source?.savedAt);
                    }
                    this.captureCrmPartnerSnapshot(load, load.id, latest, config.context);
                    if (recovering) {
                        this.notify();
                    }
                }
            },
        };
        this.crmLoadOptions.set(options, load);
        return options;
    }

    async _loadData(config, cache) {
        const load = this.crmLoadConfigs?.get(config);
        if (!load) {
            return super._loadData(...arguments);
        }
        const crm = this.crmOffline;
        const request = super._loadData(config, cache);
        const fallback = Promise.withResolvers();
        const stop = observe(() => {
            if (crm.isDegraded() || crm.state.checking || crm.state.awaitingScope) {
                fallback.resolve(null);
            }
        });
        try {
            let record = await Promise.race([request, fallback.promise]);
            if (record === null) {
                return await this.loadSavedCrmLead(load, request);
            }
            const saved = load.source?.source !== "network";
            if (saved && crm.canUseSavedData() && this.canPaintCrmLead(load)) {
                record = await this.projectSavedCrmLead(load, record, load.specification);
            }
            if (this.canPaintCrmLead(load)) {
                load.authorized = true;
                load.saved = saved;
                return record;
            }
            if (this.crmFormLoad === load && this.crmIsAlive()) {
                load.withheld = true;
                this.showCrmLeadHelper(load, crm.isLeadRevoked(load.id) ? "lead_unavailable" : "held_read");
                return {};
            }
            throw retiredLoad;
        } catch (error) {
            if (this.onCrmLeadReadError(load, error)) {
                return {};
            }
            throw error;
        } finally {
            stop();
            load.pending = false;
        }
    }

    async loadSavedCrmLead(load, request) {
        const crm = this.crmOffline;
        load.withheld = crm.state.checking || crm.state.awaitingScope;
        void request.catch((error) => {
            if (!this.onCrmLeadReadError(load, error)) {
                throw error;
            }
        });
        this.showCrmLeadHelper(load, crm.isLeadRevoked(load.id) ? "lead_unavailable" : "held_read");
        const snapshot = await crm.readSaved("getLead", [load.id], load.token);
        if (this.crmFormLoad !== load || !this.crmIsAlive()) {
            throw retiredLoad;
        }
        if (this.canPaintCrmLead(load) && crm.canUseSavedData() && load.readFailed !== "lead_unavailable") {
            const record = snapshot?.data.records.find(({ id }) => id === load.id);
            if (record) {
                const projected = await this.projectSavedCrmLead(load, record, snapshot.data.specification);
                if (this.crmFormLoad !== load || !this.crmIsAlive()) {
                    throw retiredLoad;
                }
                if (!this.canPaintCrmLead(load) || !crm.canUseSavedData() || load.readFailed === "lead_unavailable") {
                    return {};
                }
                load.authorized = true;
                load.saved = true;
                this.crmFormState.helper = null;
                crm.cacheOptions(load.token).onSource({ source: "disk", savedAt: snapshot.savedAt });
                void this.refreshCrmFieldChoices(crm.state.readRevision);
                return projected;
            }
            this.showCrmLeadHelper(load, load.readFailed ?? "held_read");
        }
        return {};
    }

    async projectSavedCrmLead(load, record, specification) {
        if (!specification) {
            return record;
        }
        const crm = this.crmOffline;
        const revision = this.offlinePlugin.keyedRevision();
        const current = () => this.isCrmFormLoadCurrent(load) && this.canPaintCrmLead(load) &&
            crm.canUseSavedData() && revision === this.offlinePlugin.keyedRevision();
        if (!current()) {
            return record;
        }
        const entries = await crm.getOverlays(load.token);
        if (!current() || !entries.length) {
            return record;
        }
        const patch = {};
        for (const { value } of entries) {
            for (const [, fields] of getCrmLeadSaveEdits(value, (id) => id === load.id)) {
                for (const [field, value] of Object.entries(fields)) {
                    if (Object.hasOwn(specification, field)) {
                        patch[field] = field === "tag_ids" ? [...(patch[field] ?? []), ...value] : value;
                    }
                }
            }
        }
        if (!Object.keys(patch).length) {
            return record;
        }
        const choices = await readCrmSaveChoices(this.offlinePlugin, [patch], {
            stages: crm.getPrimedList("stages")?.map(({ id, name }) => ({ id, display_name: name })),
            salespeople: crm.getPrimedList("salespeople"),
        });
        return current() ? { ...record, ...projectCrmSaveValues(record, patch, choices, specification) } : record;
    }

    onCrmLeadReadError(load, error) {
        const crm = this.crmOffline;
        if (this.crmFormLoad !== load || !this.crmIsAlive()) {
            return true;
        }
        if (!crm.isDegraded() && !crm.isLeadRevoked(load.id) && !this.crmFormState.helper) {
            return false;
        }
        const reason = leadReadDenied(error) ? "lead_unavailable" :
            error instanceof ConnectionLostError ? "missing_lead" : null;
        if (!reason) {
            return false;
        }
        load.readFailed = reason;
        if (!load.saved || reason === "lead_unavailable") {
            this.showCrmLeadHelper(load, reason);
        }
        return true;
    }

    async load() {
        try {
            return await super.load(...arguments);
        } catch (error) {
            if (error !== retiredLoad) {
                throw error;
            }
        }
    }

    crmRecordFacts(record = this.root) {
        const crm = this.crmOffline;
        const load = this.crmFormLoad;
        const id = record?.resId;
        const recordKnown = Boolean(id && record === this.root && load?.id === id &&
            load.authorized && this.canPaintCrmLead(load) && !this.crmFormState.helper);
        return {
            canWrite: Boolean(this.crmCanEdit?.() && record?.isInEdition &&
                (record.isNew ? !this.crmFormState.pendingCreate : recordKnown)),
            recordKnown,
            record: recordKnown ? record.data : undefined,
            pendingStateAction: crm.hasPendingStateAction([id]),
            pendingCreate: Boolean(this.crmFormState.pendingCreate),
            stagesSaved: Boolean(record?.crmStageIds?.length || crm.getPrimedList("stages")?.length),
            salespeopleSaved: Boolean(this.crmFormState.choices.salespeopleSaved || crm.getPrimedList("salespeople")?.length),
            tagsSaved: Boolean(this.crmFormState.choices.tagsSaved || record?.data.tag_ids?.currentIds.length),
        };
    }

    crmFieldFacts(record, name, value, fieldReadonly) {
        const field = record.fields[name];
        return {
            ...this.crmRecordFacts(record),
            fieldType: field?.type,
            fieldReadonly: fieldReadonly || !record.activeFields[name] || record._isReadonly(name),
            createsRelated: field?.type === "many2one" && Boolean(value && !value.id),
            ...(name === "tag_ids" && value !== undefined && { tagCommands: value }),
        };
    }
}

const stageWidgets = new WeakMap();

class CrmFormField extends formView.Renderer.components.Field {
    setup() {
        super.setup();
        const { record, name } = this.props;
        if (name !== "stage_id" || record.resModel !== LEAD || !record.model.crmOffline ||
            typeof this.field.component.prototype.getAllItems !== "function") {
            return;
        }
        const Widget = this.field.component;
        if (!stageWidgets.has(Widget)) {
            stageWidgets.set(Widget, class extends Widget {
                setup() {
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
                            }
                        });
                    });
                    onWillDestroy(() => stopWatchingStages?.());
                }
            });
        }
        this.field = { ...this.field, component: stageWidgets.get(Widget) };
    }

    get fieldComponentProps() {
        const props = super.fieldComponentProps;
        const { record, name } = this.props;
        const crm = record.model.crmOffline;
        if (record.resModel !== LEAD || (!crm?.isDegraded() && !record.model.crmFormState?.pendingCreate)) {
            return props;
        }
        const facts = record.model.crmFieldFacts(record, name, undefined, props.readonly);
        const decision = crm.getFieldDecision(name, facts);
        const readonly = props.readonly || decision.status !== S.PROTECTED_WRITE;
        return {
            ...props,
            readonly,
            ...("isDisabled" in props && { isDisabled: props.isDisabled || readonly }),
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
                slot.setAttribute("crmActionButton", `{ clickParams: ${clickParams}, disabled: ${disabled} }`);
            }
        }
        return header;
    }
}

class CrmFormStatusBarButtons extends formView.Renderer.components.StatusBarButtons {
    static template = "crm.FormStatusBarButtons";

    get canOpenOffline() {
        return this.env.crmFormController?.model.crmOffline.isDegraded() &&
            this.visibleSlotNames.slice(1).some((slot) => this.offlineSlotAction(slot));
    }

    offlineSlotAction(slot) {
        const controller = this.env.crmFormController;
        if (!controller?.model.crmOffline.isDegraded()) {
            return;
        }
        const button = this.props.slots[slot].crmActionButton;
        const action = button && !button.disabled && controller.crmHeaderAction(button.clickParams);
        if (action && controller.crmActionAvailable(action)) {
            return action;
        }
    }

    selectOfflineSlot({ currentTarget }) {
        const button = currentTarget.querySelector("button[data-crm-offline-action]");
        if (button && button.dataset.crmOfflineAction === currentTarget.dataset.crmOfflineAction) {
            button.click();
        }
    }
}

class CrmFormRenderer extends formView.Renderer {
    static components = {
        ...formView.Renderer.components,
        Field: CrmFormField,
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
            if (crm.isDegraded() || !crm.isPhoneOrApp() || controller.crmHeaderAction(clickParams) !== A.LOST) {
                return handleButton(params);
            }
            return controller.withMobileLostHandoff(lostHeaderTrigger(clickParams.name), (opening) =>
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
        if (controller?.model.crmOffline.isPhoneOrApp() &&
            controller.crmHeaderAction({ type: "action", name: action.id }) === A.LOST) {
            return controller.withMobileLostHandoff(ACTIONS_TOGGLE, (opening) => {
                opening(() => ({}));
                return super.executeAction(action);
            });
        }
        return super.executeAction(action);
    }
}

class CrmOfflineHelper extends OfflineHelper {
    isCurrent(token) {
        return super.isCurrent(token) ||
            (token === this.props.token && this.env.crmOffline.isLoadCurrent(token) &&
                ["held_read", "lead_unavailable"].includes(this.props.reason));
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

class CrmFormController extends formView.Controller {
    static template = "crm.FormView";
    static components = {
        ...formView.Controller.components,
        CogMenu: CrmFormCogMenu,
        CrmOfflineStatus,
        CrmOfflineHelper,
    };

    setup() {
        super.setup();
        if (!this.model.crmOffline) {
            return;
        }
        useSubEnv({ crmFormController: this });
        this.model.crmCanEdit = () => this.canEdit && !this.props.readonly;
        useListener(() => this.ui.isSmall ? document.body : null, "click",
            (event) => this.onOfflineBreadcrumbBack(event), { capture: true });
        let disposeViewContext;
        onMounted(() => {
            disposeViewContext = this.model.crmOffline.setViewContext({
                controlFacts: (action, { target }) => this.crmControlFacts(action, target),
                operationFacts: (op) => this.crmOperationFacts(op),
            });
        });
        onWillUnmount(() => disposeViewContext?.());
    }

    crmControlFacts(action, target) {
        const record = this.model.root;
        if (action === A.FORM_FIELD && this.rootRef()?.contains(target)) {
            const name = target.closest(".o_field_widget[name]")?.getAttribute("name");
            return this.model.crmFieldFacts(record, name, undefined, target.readOnly || target.disabled);
        }
        if (action === A.SAVED_STATE && this.isMobileBreadcrumbBack(target)) {
            const destination = this.crmBackDestination();
            return this.findSavedBackPipeline(destination) ? destination : undefined;
        }
        return this.crmActionFacts(action);
    }

    isMobileBreadcrumbBack(target) {
        return target?.matches(MOBILE_BACK) &&
            (target.closest(".o_navbar_breadcrumbs") || this.rootRef()?.contains(target));
    }

    crmBackDestination() {
        const breadcrumb = this.env.config.breadcrumbs.at(-2);
        const action = this.actionService.currentController?.action;
        if (!breadcrumb || action?.xml_id !== PIPELINE) {
            return;
        }
        const previous = [action.controllers.kanban, action.controllers.list].find(
            (controller) => controller?.jsId === breadcrumb.jsId
        );
        const context = previous?.exportedState?.modelState?.config.context;
        if (!context) {
            return;
        }
        const { pathname } = new URL(breadcrumb.url, browser.location.href);
        return {
            actionId: action.id,
            path: pathname === "/scoped_app/crm" ? "/odoo/crm" : pathname,
            viewType: previous.view.type,
            teamId: context.default_team_id ?? false,
        };
    }

    findSavedBackPipeline(destination) {
        const crm = this.model.crmOffline;
        if (destination && crm.canUseSavedData()) {
            const { actionId, path, viewType, teamId } = destination;
            return crm.state.pipelines.find((pipeline) => pipeline.actionId === actionId &&
                pipeline.path === path && pipeline.viewType === viewType && pipeline.teamId === teamId);
        }
    }

    crmOperationFacts({ kind, params }) {
        const record = this.model.root;
        const ids = kind === "lost" ? params.lead_ids : params.args?.[0];
        if (!ids || !record || record.resModel !== LEAD ||
            (record.isNew ? kind !== "call_kw" || ids.length : ids.length !== 1 || ids[0] !== record.resId)) {
            return;
        }
        const action = { web_unlink: A.DELETE, action_archive: A.ARCHIVE, action_unarchive: A.UNARCHIVE }[params.method];
        return this.crmActionFacts(action);
    }

    crmActionFacts(action) {
        const facts = this.model.crmRecordFacts();
        if (action === A.DELETE) {
            facts.canWrite &&= this.archInfo.activeActions.delete;
        } else if (action === A.ARCHIVE || action === A.UNARCHIVE) {
            facts.canWrite &&= this.archiveEnabled;
        }
        return facts;
    }

    getOfflineLeadHelper() {
        const { crmOffline: crm, crmFormState, crmFormLoad: load } = this.model;
        if (!crm || !load) {
            return;
        }
        crm.state.readRevision;
        if (crmFormState.helper) {
            return crmFormState.helper;
        }
        if (crm.isLeadRevoked(load.id)) {
            return { reason: "lead_unavailable", token: load.token };
        }
        if ((crm.isDegraded() && load.pending) || (load.saved && !this.model.canPaintCrmLead(load))) {
            return { reason: "held_read", token: load.token };
        }
    }

    async onOfflineBreadcrumbBack(event) {
        const crm = this.model.crmOffline;
        if (!crm.isDegraded() || !this.isMobileBreadcrumbBack(event.target.closest?.(MOBILE_BACK))) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const destination = this.crmBackDestination();
        if (!this.findSavedBackPipeline(destination)) {
            return crm.announce("not_saved");
        }
        const controller = this.actionService.currentController;
        const [action, saved] = await Promise.all([
            this.actionService.currentAction,
            crm.readSaved("getPipeline", [destination]),
        ]);
        if (controller !== this.actionService.currentController || !crm.canUseSavedData()) {
            return;
        }
        if (!saved || saved.actionId !== destination.actionId) {
            return crm.announce("not_saved");
        }
        const { viewType } = saved;
        return this.actionService.doAction({
            ...action,
            ...this.crmSavedPipelineProps(saved),
            mobile_view_mode: viewType,
        }, { clearBreadcrumbs: true, viewType });
    }

    crmSavedPipelineProps({ path, actionId, viewType, teamId, search, savedAt }) {
        const crmOfflinePipeline = { path, actionId, viewType, teamId, search: { key: search.key }, savedAt };
        return { globalState: { searchModel: JSON.stringify({ crmOfflinePipeline }) } };
    }

    onOfflineHelperBack() {
        const crm = this.model.crmOffline;
        if (this.env.inDialog) {
            return this.env.dialogData.close();
        }
        if (crm?.isDegraded()) {
            const saved = crm.canUseSavedData() && crm.state.pipelines.find(
                ({ actionId }) => actionId === this.env.config.actionId
            );
            if (!saved) {
                return crm.announce("not_saved");
            }
            return this.actionService.switchView(saved.viewType, this.crmSavedPipelineProps(saved));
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

    crmActionAvailable(action) {
        return this.model.crmOffline.getCapability(action, this.crmActionFacts(action)).status === S.PROTECTED_WRITE;
    }

    openOfflineLost(record, context, trigger) {
        const controller = this.actionService.currentController;
        this.dialogService.add(CrmLostOfflineDialog, {
            leadId: record.resId,
            context: makeContext([user.context, record.context, context]),
        }, {
            onClose: () => {
                if (status(this) === "mounted" && record === this.model.root &&
                    controller === this.actionService.currentController) {
                    this.rootRef()?.querySelector(trigger)?.focus({ preventScroll: true });
                }
            },
        });
    }

    async withMobileLostHandoff(trigger, openWizard) {
        const { crmOffline: crm, root: record } = this.model;
        const generation = crm.generation;
        const controller = this.actionService.currentController;
        const isCurrent = () => status(this) === "mounted" && record === this.model.root &&
            controller === this.actionService.currentController && crm.isCurrent(generation);
        let getContext;
        let failedToOpen = false;
        try {
            await openWizard((openingContext) => { getContext = openingContext; });
        } catch (error) {
            if (!getContext || !crm.isDegraded() ||
                !(error instanceof ConnectionLostError || error?.cause instanceof ConnectionLostError)) {
                throw error;
            }
            failedToOpen = true;
        }
        if (!getContext || !crm.isDegraded() || !isCurrent()) {
            return;
        }
        if (!failedToOpen) {
            await this.actionService.doAction({ type: "ir.actions.act_window_close", infos: { noReload: true } });
        }
        if (crm.isDegraded() && isCurrent() && this.canExecuteCrmAction(A.LOST)) {
            this.openOfflineLost(record, getContext(), trigger);
        }
    }

    canExecuteCrmAction(action, { beforeSave = false } = {}) {
        const crm = this.model.crmOffline;
        const facts = this.crmActionFacts(action);
        const decision = action === A.LOST || (beforeSave && crm.isDegraded())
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
        const action = crm.leadHeaderAction(clickParams, record);
        if ((action || crm.isDegraded()) && !this.canExecuteCrmAction(
            action ?? (clickParams.special === "save" ? A.FORM_SAVE : A.CONNECTION_ACTION),
            { beforeSave: Boolean(action) }
        )) {
            return false;
        }
        const saved = await super.beforeExecuteActionButton(clickParams);
        if (saved === false || !action) {
            return saved;
        }
        if (record !== this.model.root || !this.canExecuteCrmAction(action)) {
            return false;
        }
        if (action === A.LOST && crm.isDegraded()) {
            this.openOfflineLost(
                record, lostButtonContext(clickParams, record.evalContext), lostHeaderTrigger(clickParams.name)
            );
            return false;
        }
        if ((action === A.WON || action === A.RESTORE) && (crm.isPhoneOrApp() || crm.isDegraded())) {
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
            await this.onOfflineHelperBack();
        }
        return saved;
    }

    getStaticActionMenuItems() {
        const items = super.getStaticActionMenuItems();
        const { callback } = items.archive;
        items.archive.callback = (...args) => this.model.crmOffline?.isDegraded()
            ? this.dialogService.add(CrmFormConfirmation, this.archiveDialogProps)
            : callback(...args);
        return items;
    }

    async shouldExecuteAction(item) {
        const crm = this.model.crmOffline;
        const action = crm && this.crmMenuAction(item);
        if (crm && ((action && action !== A.LOST) || crm.isDegraded()) && !this.canExecuteCrmAction(
            action ?? A.CONNECTION_ACTION,
            { beforeSave: Boolean(action && !item.skipSave) }
        )) {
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
            confirm: () => record === this.model.root && this.canExecuteCrmAction(action) && props.confirm(),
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
            this.dialogService.add(CrmFormConfirmation, this.crmConfirmationProps({
                ...super.deleteConfirmationDialogProps,
                body: deleteConfirmationMessage,
                cancel: () => {},
                cancelLabel: _t("No, keep it"),
                confirmLabel: _t("Delete"),
                title: _t("Bye-bye, record!"),
            }, A.DELETE, "btn-danger"));
        }
    }
}

registry.category("views").add("crm_form", {
    ...formView,
    Model: CrmFormModel,
    Controller: CrmFormController,
    Renderer: CrmFormRenderer,
    Compiler: CrmFormCompiler,
});
