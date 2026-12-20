import { onMounted, onWillUnmount } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { CRM_OFFLINE_ACTIONS as A } from "@crm/offline/crm_offline_capabilities";
import { CrmControlPanel } from "@crm/views/crm_control_panel";
import { CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { CrmKanbanArchParser } from "@crm/views/crm_kanban/crm_kanban_arch_parser";
import { CrmKanbanRenderer } from "@crm/views/crm_kanban/crm_kanban_renderer";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { rottingKanbanView } from "@mail/js/rotting_mixin/rotting_kanban_view";
import { LeadGenerationDropdown } from "../../components/lead_generation_dropdown/lead_generation_dropdown";

export const crmKanbanView = {
    ...rottingKanbanView,
    ArchParser: CrmKanbanArchParser,
    // Makes it easier to patch
    Controller: class extends rottingKanbanView.Controller {
        static components = {
            ...rottingKanbanView.Controller.components,
            LeadGenerationDropdown,
        }

        setup() {
            super.setup();
            const { crmOffline } = this.env;
            if (!crmOffline || this.props.resModel !== "crm.lead") {
                return;
            }
            this.model.crmCanEdit = this.props.archInfo.activeActions.edit && !this.props.readonly;
            let clearViewContext;
            onMounted(() => {
                clearViewContext = crmOffline.setViewContext({
                    controlFacts: (action, { target }) => this.crmControlFacts(action, target),
                    operationFacts: (op) => this.crmOperationFacts(op),
                    quickCreateFacts: (stageId) => this.crmQuickCreateFacts(stageId),
                    refreshOverlays: (key) => this.model.refreshCrmOverlays(key),
                });
            });
            onWillUnmount(() => clearViewContext?.());
        }

        crmControlFacts(action, target) {
            const { root, useSampleModel } = this.model;
            if (!root || useSampleModel || !this.rootRef()?.contains(target)) {
                return;
            }
            if (action === A.QUICK_CREATE) {
                const groupId = target.closest(".o_kanban_group")?.dataset.id;
                const group = root.groups?.find(({ id }) => id === groupId);
                return this.crmQuickCreateFacts(group?.value);
            }
            if (
                ![A.LEAD, A.PENDING_LEAD, A.STAGE_DRAG, A.KANBAN_PRIORITY, A.KANBAN_SALESPERSON].includes(action)
            ) {
                return;
            }
            const cardId = target.closest(".o_kanban_record[data-id]")?.dataset.id;
            const record = cardId && root.records.find(({ id }) => id === cardId);
            if (action === A.PENDING_LEAD) {
                if (
                    record?.crmPlaceholder && target.matches("button[data-crm-offline-action='pending_lead']")
                ) {
                    return { pendingCreate: true, placeholder: record.crmPlaceholder };
                }
                return;
            }
            const leadId = record?.resId;
            if (!leadId || record.crmPlaceholder) {
                return;
            }
            if (action === A.LEAD) {
                return { leadId };
            }
            const { crmOffline } = this.env;
            const pendingStateAction = crmOffline.hasPendingStateAction([leadId]);
            if (action === A.STAGE_DRAG) {
                if (root.groupByField?.name === "stage_id") {
                    return { ...root.crmStageMoveFacts([record]), pendingStateAction };
                }
                return;
            }
            const field = action === A.KANBAN_PRIORITY ? "priority" : "user_id";
            return {
                canWrite: this.model.crmCanEdit && Boolean(record.activeFields[field]) && !record._isReadonly(field),
                recordKnown: !crmOffline.isLeadRevoked(leadId),
                pendingStateAction,
            };
        }

        crmQuickCreateFacts(stageId) {
            const { actionId } = this.env.config;
            const root = this.model.root;
            const group =
                stageId && root?.groupByField?.name === "stage_id" &&
                root.groups.find(({ value }) => value === stageId);
            const pipeline = group && this.env.searchModel?.getSavedPipeline?.();
            return {
                canWrite: this.canQuickCreate && !this.props.readonly,
                quickCreateViewSaved: Boolean(
                    this.quickCreateState.view &&
                    this.offlinePlugin.isAvailableOffline(actionId, "kanban_quick_create")
                ),
                columnSaved: Boolean(
                    group && !group.isFolded && !this.model.useSampleModel &&
                    pipeline?.viewType === "kanban" && pipeline.actionId === actionId &&
                    pipeline.extent?.columns.some(({ value }) => value === stageId)
                ),
            };
        }

        crmOperationFacts(op) {
            const { model, method, args, kwargs } = op.params;
            const quickCreate = this.quickCreateState;
            if (model === "crm.lead" && method === "web_save" && !args[0].length && quickCreate.isOpen) {
                const group = this.model.root?.groups?.find(({ id }) => id === quickCreate.id);
                const stageId = kwargs.context.default_stage_id;
                if (stageId && group?.value === stageId && group.groupByField.name === "stage_id") {
                    return { action: A.QUICK_CREATE, ...this.crmQuickCreateFacts(stageId) };
                }
            }
            return this.model.crmOperationFacts(op);
        }

        get progressBarAggregateFields() {
            const res = super.progressBarAggregateFields;
            const progressAttributes = this.props.archInfo.progressAttributes;
            if (progressAttributes && progressAttributes.recurring_revenue_sum_field) {
                res.push(progressAttributes.recurring_revenue_sum_field);
            }
            return res;
        }

        get isNewButtonAvailableOffline() {
            const { crmOffline } = this.env;
            if (!crmOffline?.isDegraded()) {
                return super.isNewButtonAvailableOffline;
            }
            const { activeActions, onCreate } = this.props.archInfo;
            if (!this.canQuickCreate || onCreate !== "quick_create") {
                return false;
            }
            const { groups } = this.model.root;
            const group = groups?.find((group) => !group.isFolded) || groups?.[0];
            return Boolean(
                group && crmOffline.quickAddMarker(group, activeActions, this.env.config.actionId)
            );
        }
    },
    ControlPanel: CrmControlPanel,
    Model: CrmKanbanModel,
    Renderer: CrmKanbanRenderer,
    SearchModel: CrmSearchModel,
    buttonTemplate: "crm.Kanban.Buttons",
};

registry.category("views").add("crm_kanban", crmKanbanView);
