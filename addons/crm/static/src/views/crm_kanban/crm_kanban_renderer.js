import { useListener } from "@odoo/owl";
import { CrmKanbanRecordQuickCreate } from "@crm/offline/crm_kanban_quick_create";
import { CrmKanbanRecord } from "@crm/offline/crm_kanban_record";
import { CRM_OFFLINE_ACTIONS, CRM_OFFLINE_STATUS } from "@crm/offline/crm_offline_capabilities";
import { CrmColumnProgress } from "./crm_column_progress";
import { RottingKanbanHeader } from "@mail/js/rotting_mixin/rotting_kanban_header";
import { RottingKanbanRenderer } from "@mail/js/rotting_mixin/rotting_kanban_renderer";

const PENDING_LEAD_BUTTON = "button[data-crm-offline-action='pending_lead']";

class CrmKanbanHeader extends RottingKanbanHeader {
    static components = {
        ...RottingKanbanHeader.components,
        ColumnProgress: CrmColumnProgress,
    };
}

export class CrmKanbanRenderer extends RottingKanbanRenderer {
    static components = {
        ...RottingKanbanRenderer.components,
        KanbanHeader: CrmKanbanHeader,
        KanbanRecord: CrmKanbanRecord,
        KanbanRecordQuickCreate: CrmKanbanRecordQuickCreate,
    };

    setup() {
        super.setup();
        useListener(this.rootRef, "focusin", ({ target }) => {
            if (target.matches(".o_kanban_record")) {
                target.querySelector(PENDING_LEAD_BUTTON)?.focus();
            }
        });
        useListener(this.rootRef, "keydown", (ev) => {
            if (ev.key === " " && ev.target.matches(PENDING_LEAD_BUTTON)) {
                ev.stopPropagation();
            }
        });
    }

    isCrmPipeline() {
        const { list } = this.props;
        return list.resModel === "crm.lead" && !list.context.forecast_field;
    }

    usesStageOnlyDrag() {
        const crm = this.env.crmOffline;
        return Boolean(
            crm && (crm.isDegraded() || (this.uiService.isSmall && this.isCrmPipeline()))
        );
    }

    get canUseSortable() {
        return super.canUseSortable || Boolean(this.env.crmOffline && this.isCrmPipeline());
    }

    get canResequenceRecords() {
        return (
            super.canResequenceRecords &&
            (!this.usesStageOnlyDrag() ||
                this.stageDragDecision().status !== CRM_OFFLINE_STATUS.UNAVAILABLE)
        );
    }

    get canResequenceGroups() {
        return !this.usesStageOnlyDrag() && super.canResequenceGroups;
    }

    stageDragDecision() {
        const { list, readonly } = this.props;
        const groupBy = list.groupByField?.name;
        if (!this.isCrmPipeline() || groupBy !== "stage_id" || list.isDomainSelected) {
            return { status: CRM_OFFLINE_STATUS.UNAVAILABLE, reason: "not_available" };
        }
        const crm = this.env.crmOffline;
        const canWrite =
            !readonly && !list.fields.stage_id.readonly && list.model.crmCanEdit !== false;
        if (!canWrite || list.model.useSampleModel) {
            return { status: CRM_OFFLINE_STATUS.UNAVAILABLE, reason: "not_available" };
        }
        return crm.getCapability(CRM_OFFLINE_ACTIONS.STAGE_DRAG, {
            groupBy,
            canWrite: !crm.isDegraded() || crm.canUseSavedData(),
            recordKnown: list.groups.some(({ isFolded, records }) => !isFolded && records.length),
            stagesSaved: list.groups.some(({ value }) => value),
        });
    }

    sortRecordDrop(dataRecordId, params) {
        if (this.usesStageOnlyDrag()) {
            const { element, parent } = params;
            if (
                !this.canMoveRecords ||
                !parent?.classList.contains("o_kanban_hover") ||
                parent === element.parentElement ||
                !this.props.list.records.some(({ id }) => id === dataRecordId)
            ) {
                this.env.crmOffline.announce(this.stageDragDecision().reason ?? "not_available");
                return;
            }
        }
        return super.sortRecordDrop(dataRecordId, params);
    }

    sortGroupDrop(dataGroupId, params) {
        if (this.usesStageOnlyDrag()) {
            const crm = this.env.crmOffline;
            crm.announce(crm.isDegraded() ? "needs_connection" : "not_available");
            return;
        }
        return super.sortGroupDrop(dataGroupId, params);
    }

    toggleSelection(record, isRange) {
        if (record && !record.crmPlaceholder) {
            super.toggleSelection(record, isRange);
        }
    }

    toggleRangeSelection(record) {
        const { records } = this.props.list;
        if (!records.some((value) => value.crmPlaceholder)) {
            return super.toggleRangeSelection(record);
        }
        const from = records.indexOf(this.lastCheckedRecord);
        const to = records.indexOf(record);
        if (from < 0 || to < 0) {
            record.toggleSelection();
            return;
        }
        const selected = !record.selected;
        for (const candidate of records.slice(Math.min(from, to), Math.max(from, to) + 1)) {
            if (!candidate.crmPlaceholder) {
                candidate.toggleSelection(selected);
            }
        }
    }
}
