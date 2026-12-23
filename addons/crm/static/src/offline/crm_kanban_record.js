import { Component, onMounted, signal, t, useEffect, useProps } from "@odoo/owl";
import { CRM_OFFLINE_ACTIONS, CRM_OFFLINE_STATUS } from "@crm/offline/crm_offline_capabilities";
import { crmOfflineReasons } from "@crm/offline/crm_offline_reasons";
import { Dialog } from "@web/core/dialog/dialog";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { getFormattedRecord, KanbanRecord } from "@web/views/kanban/kanban_record";

const PREVIEW_FIELDS = ["stage_id", "email_from", "phone", "expected_revenue", "priority"];

class PendingKanbanLeadDialog extends Component {
    static template = "crm.PendingKanbanLeadDialog";
    static components = { Dialog };

    props = useProps({
        close: t.function(),
        isPending: t.function(),
        readLead: t.function(),
        moveToStage: t.function(),
    });
    reasons = crmOfflineReasons;
    moving = signal(false);
    refusal = signal("");
    backRef = signal.ref();
    modalRef = signal.ref();

    setup() {
        onMounted(() => {
            const modal = this.modalRef();
            const title = modal.querySelector(".modal-title");
            title.id = `crm_pending_lead_title_${this.env.dialogData.id}`;
            modal.setAttribute("aria-labelledby", title.id);
        });
        useEffect(() => {
            if (!this.props.isPending()) {
                void this.props.close();
            }
        });
    }

    pendingLead() {
        return this.props.readLead();
    }

    async moveToStage(groupId, button) {
        if (this.moving()) {
            return;
        }
        this.moving.set(true);
        this.refusal.set("");
        try {
            await this.props.moveToStage(groupId);
            if (
                document.activeElement === button &&
                !this.pendingLead()?.targets.some(({ id }) => id === groupId)
            ) {
                this.backRef()?.focus();
            }
        } catch (error) {
            if (!(error instanceof OfflineUnavailableError)) {
                throw error;
            }
            this.refusal.set(error.message);
        } finally {
            this.moving.set(false);
        }
    }
}

export class CrmKanbanRecord extends KanbanRecord {
    static template = "crm.KanbanRecord";

    isPendingCreate() {
        return Boolean(this.props.record.crmPlaceholder);
    }

    get pendingPreviewReasonId() {
        return `crm_pending_preview_reason_${this.props.record.id}`;
    }

    get pendingPreviewReason() {
        return crmOfflineReasons.not_saved;
    }

    get usesStageDrag() {
        const { crmOffline, crmKanbanController } = this.env;
        return this.props.canResequence && this.props.groupByField?.name === "stage_id" &&
            (crmOffline?.isDegraded() ||
                (crmKanbanController?.uiService.isSmall && !this.props.record.context.forecast_field));
    }

    isLeadWithheld() {
        const crm = this.env.crmOffline;
        return Boolean(
            crm && ((crm.owner && !crm.ownerActive) || crm.isLeadRevoked(this.props.record.resId))
        );
    }

    canShowJournalState() {
        const crm = this.env.crmOffline;
        return (
            crm?.ownerActive &&
            !crm.state.checking &&
            !crm.state.awaitingScope &&
            !this.isLeadWithheld()
        );
    }

    pendingEntry(record = this.props.record) {
        const { crmPlaceholder, model } = record;
        const crm = this.env.crmOffline;
        if (
            !crmPlaceholder ||
            !model.crmLoad ||
            !this.canShowJournalState() ||
            !crm.isLoadCurrent(model.crmLoad)
        ) {
            return;
        }
        const capability = crm.getCapability("pending_lead", { saved: true, pendingCreate: true });
        if (capability.status === "supported_read") {
            return record.crmPendingMove
                ? crm.getReviewEntry(record.crmPendingMove.key)?.state === "pending"
                : crm.pendingCreate(crmPlaceholder);
        }
    }

    pendingLead(record = this.props.record, entry = this.pendingEntry(record)) {
        if (!entry || !record.crmPlaceholderValues) {
            return;
        }
        const values = record.crmPlaceholderValues;
        const data = {
            email_from: values.email_from,
            phone: values.phone,
            expected_revenue: values.expected_revenue,
            priority: values.priority,
            stage_id: record.data.stage_id,
            company_currency: record.data.company_currency,
        };
        const fieldNames = PREVIEW_FIELDS.filter(
            (field) => record.fields[field] && data[field] != null && data[field] !== false
        );
        const formatted = getFormattedRecord({ data, fields: record.fields, fieldNames });
        return {
            name: String(values.name ?? record.data.name ?? ""),
            fields: fieldNames.map((key) => ({
                key,
                label: record.fields[key].string,
                value: String(formatted[key].value ?? ""),
            })),
        };
    }

    offlineStatus() {
        const { crmOfflineState: state } = this.props.record;
        const crm = this.env.crmOffline;
        if (!state || !this.canShowJournalState()) {
            return;
        }
        const visible = this.isPendingCreate()
            ? this.pendingEntry()
            : crm.isDegraded() || crm.isPhoneOrApp() || crm.getStatus().visible;
        if (visible) {
            const refused = state === "rejected";
            return {
                text: refused ? crmOfflineReasons.not_sent : crmOfflineReasons.pending,
                refused,
            };
        }
    }

    pendingStageTargets(root, record) {
        const source = record.group;
        if (
            (!this.env.crmOffline.isPhoneOrApp() && !this.env.crmOffline.isDegraded()) ||
            !this.props.canResequence || this.props.readonly ||
            root?.groupByField?.name !== "stage_id" || root.isDomainSelected ||
            root.context.forecast_field || !root.groups.includes(source)
        ) {
            return [];
        }
        const crm = this.env.crmOffline;
        return root.groups.filter(({ value }) => {
            if (!value || value === source.value) {
                return false;
            }
            const facts = root.crmStageMoveFacts([record], [value], record.crmPlaceholder);
            return crm.getCapability(CRM_OFFLINE_ACTIONS.PENDING_STAGE_MOVE, facts).status ===
                CRM_OFFLINE_STATUS.PROTECTED_WRITE;
        });
    }

    openPendingLead(ev) {
        const { crmPlaceholder, crmPendingMove, model } = this.props.record;
        if (crmPendingMove || !this.pendingEntry()) {
            return;
        }
        const button = ev?.currentTarget;
        if (
            button?.matches("button[data-crm-offline-action='pending_lead']") &&
            this.rootRef()?.contains(button)
        ) {
            button.focus({ preventScroll: true });
        }
        const { root, crmLoad } = model;
        const crm = this.env.crmOffline;
        const readCurrent = () => {
            if (model.root !== root || model.crmLoad !== crmLoad || !crm.isLoadCurrent(crmLoad)) {
                return;
            }
            const matches = (record) => record.crmPlaceholder === crmPlaceholder && !record.crmPendingMove;
            const record = model._getCrmOverlayRoot(crmLoad)
                ? root.records.find(matches) ?? root.crmPendingCards?.find(matches)
                : model.crmRecoveryCards.find(matches);
            const entry = record && this.pendingEntry(record);
            if (entry) {
                return { entry, record };
            }
        };
        this.dialog.add(
            PendingKanbanLeadDialog,
            {
                isPending: () => model.root === root && model.crmLoad === crmLoad &&
                    crm.isLoadCurrent(crmLoad) && crm.getReviewEntry(crmPlaceholder)?.state === "pending",
                readLead: () => {
                    const current = readCurrent();
                    if (current) {
                        const { entry, record } = current;
                        return {
                            ...this.pendingLead(record, entry),
                            targets: this.pendingStageTargets(root, record),
                        };
                    }
                },
                moveToStage: (groupId) => {
                    const current = readCurrent();
                    if (current && this.pendingStageTargets(root, current.record).some(({ id }) => id === groupId)) {
                        return root.moveRecords([current.record.id], null, groupId);
                    }
                    crm.announce("not_available");
                },
            },
            { rootRef: this.rootRef }
        );
    }

    getCardClasses() {
        if (!this.isPendingCreate()) {
            const { crmOffline } = this.env;
            const { record } = this.props;
            let classes = super.getCardClasses();
            if (crmOffline?.isDegraded() && !record.model.useSampleModel) {
                const cardClasses = classes.split(" ").filter((name) => name !== "o_disabled_offline");
                if (!crmOffline.isLeadSaved(record.resId)) {
                    cardClasses.push("o_disabled_offline");
                }
                classes = cardClasses.join(" ");
            }
            return this.offlineStatus() ? `${classes} flex-column` : classes;
        }
        const classes = `o_card_record d-flex flex-column o_kanban_record ${this.props.archInfo.cardClassName}`;
        const canMove =
            !this.props.record.crmPendingMove &&
            this.props.canResequence &&
            this.props.groupByField?.name === "stage_id";
        return canMove ? `${classes} o_draggable` : classes;
    }

    triggerAction(params) {
        if (this.isLeadWithheld()) {
            return;
        }
        if (!this.isPendingCreate()) {
            return super.triggerAction(params);
        }
        if (params.type === "open") {
            return this.openPendingLead();
        }
        if (this.pendingLead()) {
            this.env.crmOffline.announce("pending_create");
        }
    }

    onGlobalClick(ev, newWindow) {
        if (this.isPendingCreate()) {
            ev.preventDefault();
            return;
        }
        if (!this.isLeadWithheld()) {
            return super.onGlobalClick(ev, newWindow);
        }
    }

    onTouchStart() {
        if (!this.isPendingCreate() && !this.isLeadWithheld()) {
            super.onTouchStart();
        }
    }
}
