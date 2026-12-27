import {
    makeCrmKeyedOrm,
    refuseCrmUrgentBeacon,
    warnCrmUrgentSave,
} from "@crm/offline/crm_keyed_orm";
import {
    CRM_OFFLINE_ACTIONS,
    CRM_OFFLINE_FIELDS,
    CRM_OFFLINE_STATUS,
} from "@crm/offline/crm_offline_capabilities";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { ConnectionLostError } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { RelationalModel } from "@web/model/relational_model/relational_model";
import {
    KanbanQuickCreateController,
    KanbanRecordQuickCreate,
} from "@web/views/kanban/kanban_record_quick_create";

const ACTION = CRM_OFFLINE_ACTIONS.QUICK_CREATE;
const PROTECTED = CRM_OFFLINE_STATUS.PROTECTED_WRITE;
const INPUT_FIELDS = new Set(["name", "email_from", "phone", "expected_revenue", "priority"]);

function quickCreateDecision(crmOffline, context, values, fields) {
    const facts = crmOffline?.view?.quickCreateFacts?.(context.default_stage_id);
    return (
        crmOffline?.getCapability(ACTION, {
            ...facts,
            values,
            fieldTypes:
                values &&
                Object.fromEntries(Object.keys(values).map((name) => [name, fields[name]?.type])),
        }) ?? { reason: "change_not_saved" }
    );
}

class CrmQuickCreateRecord extends RelationalModel.Record {
    async _update(changes, options) {
        if (this.model.isDegraded()) {
            const decision = this.model.quickCreateDecision(this.context, changes, this.fields);
            if (decision.status !== PROTECTED) {
                this.model.crmOffline?.announce(decision.reason);
                return;
            }
            return super._update(changes, { ...options, withoutOnchange: true });
        }
        return super._update(...arguments);
    }

    _getChanges(changes = this._changes, options) {
        const values = super._getChanges(changes, options);
        if (!this.isNew || !(this.config.crmOfflineDraft || this.model.isDegraded())) {
            return values;
        }
        return Object.fromEntries(
            Object.entries(values).filter(([name]) => Object.hasOwn(changes, name))
        );
    }

    protectedCreateValues(values) {
        return Object.fromEntries(
            Object.entries(values).filter(
                ([name]) => CRM_OFFLINE_FIELDS.includes(name) || Object.hasOwn(this._changes, name)
            )
        );
    }

    _offlineSave() {
        if (this.resModel !== "crm.lead") {
            return super._offlineSave();
        }
        const entry = this.model.orm.consumeQueuedCrmSave?.(this);
        if (!entry?.creates) {
            this.model.crmOffline?.announce("change_not_saved");
            return false;
        }
        this.queuedCreateKey = entry.key;
        this._commitSave();
        return true;
    }

    async _save() {
        if (this.resModel === "crm.lead" && refuseCrmUrgentBeacon(this)) {
            return warnCrmUrgentSave(this);
        }
        return super._save(...arguments);
    }
}

export class CrmQuickCreateModel extends RelationalModel {
    static Record = CrmQuickCreateRecord;

    setup() {
        super.setup(...arguments);
        this.crmOffline = this.env.crmOffline;
        if (this.crmOffline) {
            this.orm = makeCrmKeyedOrm(this.orm, this, {
                crmOffline: this.crmOffline,
                recordSaves: true,
                prepareFormSave: (params, { degraded }) => {
                    const [ids, values] = params.args;
                    if (!degraded && !ids.length) {
                        return {
                            params: {
                                ...params,
                                args: [ids, this.root.protectedCreateValues(values)],
                            },
                        };
                    }
                },
            });
        }
    }

    isDegraded() {
        return this.crmOffline?.isDegraded() ?? this.offlinePlugin.isOffline();
    }

    quickCreateDecision(context, values, fields) {
        return quickCreateDecision(this.crmOffline, context, values, fields);
    }

    async _loadNewRecord(config) {
        config.crmOfflineDraft = this.isDegraded();
        if (!config.crmOfflineDraft) {
            return super._loadNewRecord(...arguments);
        }
        const { activeFields, context } = config;
        const decision = this.quickCreateDecision(context);
        if (decision.status !== PROTECTED) {
            throw new OfflineUnavailableError(getCrmOfflineReason(decision.reason));
        }
        return Object.fromEntries(
            [...INPUT_FIELDS]
                .filter((name) => name in activeFields && Object.hasOwn(context, `default_${name}`))
                .map((name) => [name, context[`default_${name}`]])
        );
    }
}

class CrmQuickCreateController extends KanbanQuickCreateController {
    async _validate(mode) {
        const { crmOffline, root } = this.model;
        const view = crmOffline?.view;
        if (this.model.isDegraded() && mode === "edit") {
            crmOffline?.announce("needs_connection");
            return false;
        }
        try {
            const result = await super._validate(mode);
            const key = root.queuedCreateKey;
            root.queuedCreateKey = undefined;
            if (!key) {
                return result;
            }
            if (this.props.quickCreateState.isOpen) {
                await this.props.quickCreateState.closeQuickCreate();
            }
            if (crmOffline.ownerActive && crmOffline.view === view) {
                await view?.refreshOverlays?.(key);
            }
            return true;
        } catch (error) {
            if (crmOffline && error instanceof OfflineUnavailableError) {
                if (this.model.isDegraded()) {
                    crmOffline.announceReason(error.message);
                } else {
                    this.model.notification.add(error.message, { type: "warning" });
                }
                return false;
            }
            throw error;
        } finally {
            this.state.disabled = false;
        }
    }

    showFormDialogInError(error) {
        if (this.model.isDegraded()) {
            this.model.crmOffline?.announce("change_not_saved");
            return false;
        }
        return super.showFormDialogInError(error);
    }
}

export class CrmKanbanRecordQuickCreate extends KanbanRecordQuickCreate {
    static components = { KanbanQuickCreateController: CrmQuickCreateController };

    async getQuickCreateProps(props) {
        const { crmOffline } = this.env;
        const { quickCreateState } = props;
        const groupId = quickCreateState.id;
        const unavailable = this.unsavedQuickCreateReason(props);
        if (unavailable) {
            return this.closeUnsavedQuickCreate(quickCreateState, unavailable);
        }
        try {
            await super.getQuickCreateProps(props);
        } catch (error) {
            if (!(error instanceof ConnectionLostError) || !crmOffline?.isDegraded()) {
                throw error;
            }
            if (quickCreateState.id === groupId) {
                return this.closeUnsavedQuickCreate(quickCreateState, "not_saved");
            }
            return;
        }
        if (quickCreateState.id !== groupId) {
            return;
        }
        const reason = this.unsavedQuickCreateReason(props);
        if (reason) {
            return this.closeUnsavedQuickCreate(quickCreateState, reason);
        }
        this.quickCreateProps.Model = CrmQuickCreateModel;
    }

    unsavedQuickCreateReason({ context, quickCreateState }) {
        const { crmOffline } = this.env;
        if (crmOffline?.isDegraded()) {
            const decision = quickCreateState.view && quickCreateDecision(crmOffline, context);
            if (decision?.status !== PROTECTED) {
                return decision?.reason ?? "not_saved";
            }
        }
    }

    closeUnsavedQuickCreate(quickCreateState, reason) {
        this.env.crmOffline.announce(reason);
        return quickCreateState.closeQuickCreate();
    }
}
