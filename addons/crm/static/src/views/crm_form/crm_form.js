import { effect as observe, markRaw, markup, onMounted, onWillDestroy, onWillUnmount, proxy, useListener } from "@odoo/owl";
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
import { FetchRecordError } from "@web/model/relational_model/errors";
import { formView } from "@web/views/form/form_view";

const LEAD = "crm.lead";
const PIPELINE = "crm.crm_lead_action_pipeline";
const MOBILE_BACK = "button.o_back_button[data-available-offline]";
const retiredLoad = new Error("CRM form load retired");
const stateActions = { archive: A.ARCHIVE, unarchive: A.UNARCHIVE, delete: A.DELETE };
const stateActionClass = (action) => `o_crm_offline_${action}`;

function leadReadDenied(error) {
    return (
        error instanceof FetchRecordError ||
        ["odoo.exceptions.AccessError", "odoo.exceptions.MissingError"].includes(error.exceptionName)
    );
}

class CrmFormRecord extends formView.Model.Record {
    _augmentPartnerFields() {
        const { _changes: changes, _values: values } = this;
        const partner = values.partner_id;
        const shown = { partner_id: partner?.id };
        const forcedFields = [];
        for (const [field, partnerField, flag] of [
            ["email_from", "email", "partner_email_update"],
            ["phone", "phone", "partner_phone_update"],
        ]) {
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
        return { forcedFields, shown };
    }

    _refuseUrgentBeacon() {
        const { crmOffline: crm, env, useSendBeaconToSaveUrgently, _urgentSave } = this.model;
        if (!_urgentSave || !useSendBeaconToSaveUrgently || env.inDialog) {
            return false;
        }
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
                    `Heads up! Your recent changes cannot be saved automatically while you are offline. Please click the %(uploadIcon)s button now to ensure your work is saved before you exit this tab.`,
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
                    crm.announce(decision.reason);
                    throw new OfflineUnavailableError(getCrmOfflineReason(decision.reason));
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
            getAugmentation: ({ args }) => {
                const save = this.crmSave;
                if (save?.resId && args[0][0] === save.resId && save.augmentation.forcedFields.length) {
                    return save.augmentation;
                }
            },
        });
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
                void this.reloadCrmLead(load);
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

    async reloadCrmLead(load, { keepEdits = false } = {}) {
        await this.mutex.getUnlockedDef();
        if (!this.crmIsAlive() || !load || this.crmFormLoad !== load || this.crmOffline.isLeadRevoked(load.id)) {
            return;
        }
        if (keepEdits && this.root?.dirty) {
            return;
        }
        await this.load({ resId: load.id });
        if (this.crmIsAlive()) {
            this.notify();
        }
    }

    startCrmFormLoad(id) {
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

class CrmFormRenderer extends formView.Renderer {
    static components = { ...formView.Renderer.components, Field: CrmFormField };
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
    static components = { ...formView.Controller.components, CrmOfflineStatus, CrmOfflineHelper };

    setup() {
        super.setup();
        if (!this.model.crmOffline) {
            return;
        }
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

    crmHeaderAction({ name, type, special }) {
        if (!special && type === "object") {
            if (name === "action_set_won_rainbowman") {
                return A.WON;
            }
            if (name === "action_restore") {
                return A.RESTORE;
            }
        }
        const lostId = this.offlinePlugin.getKeyedReadiness(CRM_OFFLINE_HANDLER)?.lost_action_id;
        if (!special && type === "action" && lostId && String(name) === String(lostId)) {
            return A.LOST;
        }
    }

    canExecuteCrmAction(action) {
        const crm = this.model.crmOffline;
        const decision = crm.getCapability(action, this.crmActionFacts(action));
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
        const action = this.crmHeaderAction(clickParams);
        if ((action || crm.isDegraded()) &&
            !this.canExecuteCrmAction(action ?? (clickParams.special === "save" ? A.FORM_SAVE : A.CONNECTION_ACTION))) {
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
            const buttonContext = makeContext([clickParams.context], record.evalContext);
            const context = makeContext([user.context, record.context, buttonContext, clickParams.buttonContext]);
            this.dialogService.add(CrmLostOfflineDialog, { leadId: record.resId, context });
            return false;
        }
        if ((action === A.WON || action === A.RESTORE) &&
            crm.getCapability(action, this.model.crmRecordFacts()).status === S.PROTECTED_WRITE) {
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
        const crm = this.model.crmOffline;
        if (crm?.isDegraded()) {
            for (const [name, action] of Object.entries(stateActions)) {
                const item = items[name];
                item.availableOffline = crm.getCapability(action, this.crmActionFacts(action)).status === S.PROTECTED_WRITE;
                item.class = [item.class, stateActionClass(action)].filter(Boolean).join(" ");
            }
            items.archive.callback = () => this.dialogService.add(CrmFormConfirmation, this.archiveDialogProps);
        }
        return items;
    }

    async shouldExecuteAction(item) {
        const crm = this.model.crmOffline;
        const action = item.callback && stateActions[item.key];
        if (crm && (action || crm.isDegraded()) && !this.canExecuteCrmAction(action ?? A.CONNECTION_ACTION)) {
            return false;
        }
        return super.shouldExecuteAction(item);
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
});
