import { useListener } from "@odoo/owl";
import { CrmKanbanRecordQuickCreate } from "@crm/offline/crm_kanban_quick_create";
import { CrmKanbanRecord } from "@crm/offline/crm_kanban_record";
import { CRM_OFFLINE_ACTIONS, CRM_OFFLINE_STATUS } from "@crm/offline/crm_offline_capabilities";
import { formatUnsavedCount } from "@crm/offline/crm_offline_reasons";
import { CrmColumnProgress } from "./crm_column_progress";
import { RottingKanbanHeader } from "@mail/js/rotting_mixin/rotting_kanban_header";
import { RottingKanbanRenderer } from "@mail/js/rotting_mixin/rotting_kanban_renderer";
import { getGroupServerValue } from "@web/model/relational_model/utils";

const PENDING_LEAD_BUTTON = "button[data-crm-offline-action='pending_lead']";

class CrmKanbanHeader extends RottingKanbanHeader {
    static components = {
        ...RottingKanbanHeader.components,
        ColumnProgress: CrmColumnProgress,
    };
}

export class CrmKanbanRenderer extends RottingKanbanRenderer {
    static template = "crm.KanbanRenderer";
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

    get pendingCrmCards() {
        const { list } = this.props;
        const { model } = list;
        const crm = this.env.crmOffline;
        if (
            list.crmPendingCards?.length &&
            list === model.root &&
            model.crmLoad &&
            crm?.isLoadCurrent(model.crmLoad) &&
            !crm.state.checking &&
            !crm.state.awaitingScope &&
            !crm.revokedSelection
        ) {
            return list.crmPendingCards;
        }
    }

    get savedCrmColumnNotices() {
        const { list } = this.props;
        const { crmLoad } = list.model;
        const crm = this.env.crmOffline;
        if (
            !list.isGrouped ||
            list !== list.model.root ||
            !crm?.isDegraded() ||
            !crm.canUseSavedData() ||
            !crmLoad ||
            !crm.isLoadCurrent(crmLoad)
        ) {
            return;
        }
        const extent = crmLoad.savedExtent ?? this.env.searchModel?.getSavedPipeline?.()?.extent;
        return new Map(
            (extent?.columns ?? []).map(({ value, count, loadedCount }) => [
                JSON.stringify(value),
                formatUnsavedCount(count - loadedCount),
            ])
        );
    }

    crmColumnNotice(group, notices) {
        return notices?.get(JSON.stringify(getGroupServerValue(group.groupByField, group.value)));
    }

    get showNoContentHelper() {
        return !this.pendingCrmCards?.length && super.showNoContentHelper;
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

    get canMoveRecords() {
        return (
            super.canMoveRecords &&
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
        const stages = crm.isDegraded() && list.crmSavedStageIds?.();
        return crm.getCapability(CRM_OFFLINE_ACTIONS.STAGE_DRAG, {
            groupBy,
            canWrite: !crm.isDegraded() || crm.canUseSavedData(),
            recordKnown: list.groups.some(({ isFolded, records }) => !isFolded && records.length),
            stagesSaved: Boolean(stages?.size),
        });
    }

    sortStart(params) {
        this.stageDragRoot = params.element.hasAttribute("data-crm-stage-drag") ? this.rootRef() : null;
        return super.sortStart(params);
    }

    sortStop(params) {
        const root = this.stageDragRoot;
        if (root) {
            this.stageDragRoot = null;
            for (const column of root.querySelectorAll(":scope > .o_kanban_group.o_kanban_hover")) {
                column.classList.remove("o_kanban_hover");
            }
        }
        return super.sortStop(params);
    }

    sortRecordDrop(dataRecordId, params) {
        if (this.usesStageOnlyDrag()) {
            const { element, parent, x, y } = params;
            const hitGroup = element.ownerDocument.elementFromPoint(x, y)?.closest(".o_kanban_group");
            if (!parent || parent !== hitGroup || parent === element.parentElement) {
                parent?.classList.remove("o_kanban_hover");
                return;
            }
            if (!this.canMoveRecords || !this.props.list.records.some(({ id }) => id === dataRecordId)) {
                parent.classList.remove("o_kanban_hover");
                this.env.crmOffline.announce(this.stageDragDecision().reason ?? "not_available");
                return;
            }
            parent.classList.add("o_kanban_hover");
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
