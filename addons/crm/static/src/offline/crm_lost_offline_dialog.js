import { Component, htmlEscape, onMounted, proxy, signal, status, t, usePlugin, useProps } from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { getCrmRefusalMessage, submitCrmOperation } from "./crm_keyed_orm";
import { getCrmOfflineReason } from "./crm_offline_reasons";

function closingNote(feedback) {
    return feedback.trim()
        ? `<p>${String(htmlEscape(feedback)).replace(/\r\n?|\n/g, "<br>")}</p>`
        : false;
}

class CrmLostDialog extends Dialog {
    static template = "crm.LostDialog";
    isPending = useProps.static("isPending", t.function());

    dismiss() {
        if (!this.isPending()) {
            return super.dismiss();
        }
    }
}

export class CrmLostOfflineDialog extends Component {
    static template = "crm.LostOfflineDialog";
    static components = { CrmLostDialog };

    props = useProps({ leadId: t.number(), context: t.object(), close: t.function() });
    state = proxy({ reasonId: "", feedback: "", pending: false, error: "" });
    modalRef = signal.ref();
    offlinePlugin = usePlugin(OfflinePlugin);
    crmOffline = this.env.crmOffline;
    generation = this.crmOffline.generation;

    setup() {
        onMounted(() => {
            const modal = this.modalRef();
            const title = modal.querySelector(".modal-title");
            title.id = `crm_lost_offline_title_${this.env.dialogData.id}`;
            modal.setAttribute("aria-labelledby", title.id);
            modal.querySelector(".o_crm_lost_offline_dialog > .modal-body").dataset.crmOfflineAction = "recovery";
        });
    }

    savedReasons() {
        if (this.crmOffline.isCurrent(this.generation)) {
            return this.crmOffline.getPrimedList("lostReasons");
        }
    }

    get reasons() {
        return this.savedReasons() ?? [];
    }

    async submit(event) {
        event.preventDefault();
        if (this.state.pending) {
            return;
        }
        const reasons = this.savedReasons();
        const reason = reasons?.find(({ id }) => String(id) === this.state.reasonId);
        if (!reasons || (this.state.reasonId && !reason)) {
            this.state.error = getCrmOfflineReason(
                this.crmOffline.ownerActive ? "not_saved" : "session_expired"
            );
            return;
        }
        const { leadId, context } = this.props;
        const leadIds = [leadId];
        const op = {
            kind: "lost",
            params: {
                lead_ids: leadIds,
                lost_reason_id: reason?.id ?? false,
                lost_feedback: closingNote(this.state.feedback),
                context: {
                    ...context,
                    active_model: "crm.lead",
                    active_id: leadId,
                    active_ids: leadIds,
                    default_lead_ids: leadIds,
                },
            },
        };
        this.state.error = "";
        this.state.pending = true;
        try {
            const answer = await submitCrmOperation(this.crmOffline, this.offlinePlugin, op);
            if (status(this) === "destroyed") {
                return;
            }
            if (answer.applied || answer.queued) {
                await this.props.close();
            } else {
                this.state.error = getCrmRefusalMessage(answer);
            }
        } finally {
            if (status(this) !== "destroyed") {
                this.state.pending = false;
            }
        }
    }

    cancel() {
        if (!this.state.pending) {
            return this.props.close();
        }
    }
}
