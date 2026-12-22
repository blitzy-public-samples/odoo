import { Component, onMounted, signal, t, useEffect, useProps } from "@odoo/owl";
import { CRM_OFFLINE_ACTIONS, CRM_OFFLINE_STATUS } from "@crm/offline/crm_offline_capabilities";
import { crmOfflineReasons } from "@crm/offline/crm_offline_reasons";
import { Dialog } from "@web/core/dialog/dialog";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { getFormattedRecord, KanbanRecord } from "@web/views/kanban/kanban_record";

const PREVIEW_FIELDS = ["stage_id", "email_from", "phone", "expected_revenue", "priority"];

function findPendingCreate(crm, placeholder) {
    return crm.state.entries.find(
        ({ key, state, creates }) => key === placeholder && state === "pending" && creates
    );
}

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

    pendingEntry() {
        const { crmPlaceholder, model } = this.props.record;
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
            return findPendingCreate(crm, crmPlaceholder);
        }
    }

    pendingLead(record = this.props.record, entry = this.pendingEntry()) {
        if (!entry) {
            return;
        }
        const values = entry.value.request.params.args[1];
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
            !this.props.canResequence || this.props.readonly ||
            root.groupByField?.name !== "stage_id" || root.isDomainSelected ||
            root.context.forecast_field || !root.groups.includes(source)
        ) {
            return [];
        }
        const targets = root.groups.filter(({ value }) => value && value !== source.value);
        const crm = this.env.crmOffline;
        if (targets.length) {
            const facts = root.crmStageMoveFacts([record], targets[0], record.crmPlaceholder);
            const decision = crm.getCapability(CRM_OFFLINE_ACTIONS.PENDING_STAGE_MOVE, facts);
            if (decision.status === CRM_OFFLINE_STATUS.PROTECTED_WRITE) {
                return targets;
            }
        }
        return [];
    }

    openPendingLead() {
        if (!this.pendingEntry()) {
            return;
        }
        const { crmPlaceholder, model } = this.props.record;
        const { root, crmLoad } = model;
        const crm = this.env.crmOffline;
        const readCurrent = () => {
            const entry = this.pendingEntry();
            if (entry?.key === crmPlaceholder && model.root === root && model.crmLoad === crmLoad) {
                const record = root.records.find((record) => record.crmPlaceholder === crmPlaceholder);
                if (record) {
                    return { entry, record };
                }
            }
        };
        this.dialog.add(
            PendingKanbanLeadDialog,
            {
                isPending: () => crm.ownerActive && Boolean(findPendingCreate(crm, crmPlaceholder)),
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
            const classes = super.getCardClasses();
            return this.offlineStatus() ? `${classes} flex-column` : classes;
        }
        const classes = `o_card_record d-flex flex-column o_kanban_record ${this.props.archInfo.cardClassName}`;
        const canMove = this.props.canResequence && this.props.groupByField?.name === "stage_id";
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
        if (!this.isPendingCreate() && !this.isLeadWithheld()) {
            return super.onGlobalClick(ev, newWindow);
        }
    }

    onTouchStart() {
        if (!this.isPendingCreate() && !this.isLeadWithheld()) {
            super.onTouchStart();
        }
    }
}
