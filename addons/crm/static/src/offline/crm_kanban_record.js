import { Component, t, useProps } from "@odoo/owl";
import { crmOfflineReasons } from "@crm/offline/crm_offline_reasons";
import { Dialog } from "@web/core/dialog/dialog";
import { getFormattedRecord, KanbanRecord } from "@web/views/kanban/kanban_record";

const PREVIEW_FIELDS = ["stage_id", "email_from", "phone", "expected_revenue", "priority"];

class PendingKanbanLeadDialog extends Component {
    static template = "crm.PendingKanbanLeadDialog";
    static components = { Dialog };

    props = useProps({ close: t.function(), readLead: t.function() });
    reasons = crmOfflineReasons;

    pendingLead() {
        return this.props.readLead();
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
            return crm.state.entries.find(
                ({ key, state, creates }) =>
                    key === crmPlaceholder && state === "pending" && creates
            );
        }
    }

    pendingLead() {
        const entry = this.pendingEntry();
        if (!entry) {
            return;
        }
        const { record } = this.props;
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

    openPendingLead() {
        const { record } = this.props;
        const { crmPlaceholder, model } = record;
        const token = model.crmLoad;
        if (this.pendingEntry()) {
            this.dialog.add(
                PendingKanbanLeadDialog,
                {
                    readLead: () =>
                        this.props.record.crmPlaceholder === crmPlaceholder &&
                        model.crmLoad === token &&
                        this.pendingLead(),
                },
                { rootRef: this.rootRef }
            );
        }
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
