import { registry } from "@web/core/registry";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { formView } from "@web/views/form/form_view";
import { submitCrmOperation } from "./crm_keyed_orm";
import { crmOfflineOperations } from "./crm_offline_operations";
import { getCrmOfflineReason } from "./crm_offline_reasons";

function isLeadFormOrigin(controller, context) {
    return (
        controller?.props?.type === "form" &&
        controller.props.resModel === "crm.lead" &&
        context.active_model === "crm.lead" &&
        Boolean(context.active_id) &&
        context.active_id === controller.currentState?.resId
    );
}

function lostIntent(record, context) {
    const { lead_ids, lost_reason_id, lost_feedback } = record.data;
    return {
        kind: "lost",
        params: {
            lead_ids: [...lead_ids.currentIds],
            lost_reason_id: lost_reason_id?.id || false,
            lost_feedback: String(lost_feedback || "") || false,
            context,
        },
    };
}

function refusalMessage(op, error) {
    if (error instanceof OfflineUnavailableError) {
        return error.message;
    }
    const { reason } = crmOfflineOperations.classify({
        entry: { value: crmOfflineOperations.prepare(op) },
        error,
    });
    return getCrmOfflineReason(reason);
}

class CrmLeadLostFormController extends formView.Controller {
    async beforeExecuteActionButton(clickParams) {
        if (clickParams.special || clickParams.name !== "action_lost_reason_apply") {
            return super.beforeExecuteActionButton(clickParams);
        }
        const { crmOffline } = this.env;
        const degraded = crmOffline?.isDegraded() ?? this.offlinePlugin.isOffline();
        const record = this.model.root;
        const fromLeadForm =
            this.env.inDialog &&
            isLeadFormOrigin(this.actionService.currentController, record.context);
        if (fromLeadForm && crmOffline?.isPhoneOrApp()) {
            const decision = crmOffline.getWriteDecision(lostIntent(record, record.context));
            if (decision.status === "protected_write") {
                if (!(await record.checkValidity({ displayNotification: true }))) {
                    return false;
                }
                // The button forward receives the evaluated context without saving the wizard.
                clickParams.buttonRpc = async (_url, { kwargs: { context } }) => {
                    const op = lostIntent(record, context);
                    const answer = await submitCrmOperation(crmOffline, this.offlinePlugin, op);
                    if (answer.applied || answer.queued) {
                        return answer.queued ? false : answer.result;
                    }
                    return {
                        type: "ir.actions.client",
                        tag: "display_notification",
                        params: { type: "warning", message: refusalMessage(op, answer.error) },
                    };
                };
                return true;
            }
            if (decision.status === "unavailable") {
                return this.refuseLost(decision.message ?? getCrmOfflineReason(decision.reason));
            }
        }
        if (degraded) {
            return this.refuseLost(
                getCrmOfflineReason(fromLeadForm ? "change_not_saved" : "list_write")
            );
        }
        return super.beforeExecuteActionButton(clickParams);
    }

    refuseLost(message) {
        this.env.services.notification.add(message, { type: "warning" });
        return false;
    }
}

registry.category("views").add("crm_lead_lost_form", {
    ...formView,
    Controller: CrmLeadLostFormController,
});
