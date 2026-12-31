import { onMounted, onWillDestroy, providePlugins, usePlugin } from "@odoo/owl";
import { rpc } from "@web/core/network/rpc";
import { ORM } from "@web/core/orm_plugin";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { formView } from "@web/views/form/form_view";
import {
    getCrmRefusalMessage,
    handleUnprotectedCrmReply,
    submitCrmOperation,
} from "./crm_keyed_orm";
import { buildCrmLostOperation } from "./crm_offline_operations";
import { getCrmOfflineReason } from "./crm_offline_reasons";
import { useCrmChoiceResponses } from "./crm_offline_service";

function isLeadFormOrigin(controller, context) {
    return (
        controller?.props?.type === "form" &&
        controller.props.resModel === "crm.lead" &&
        context.active_model === "crm.lead" &&
        Boolean(context.active_id) &&
        context.active_id === controller.currentState?.resId
    );
}

function refusalAction(message) {
    return {
        type: "ir.actions.client",
        tag: "display_notification",
        params: { type: "warning", message },
    };
}

class CrmLeadLostWizardOrm extends ORM {
    static id = ORM.id;

    rpc = (url, params, settings) => {
        if (
            (params.model === "crm.lead.lost" && params.method === "onchange") ||
            (params.model === "crm.lost.reason" && params.method === "name_search")
        ) {
            return rpc(url, params, { ...settings, cache: false });
        }
        return rpc(url, params, settings);
    };
}

class CrmLeadLostRecord extends formView.Model.Record {
    _offlineSave() {
        if (this.resModel !== "crm.lead.lost") {
            return super._offlineSave();
        }
        this.model.notification.add(getCrmOfflineReason("unprotected_write"), { type: "warning" });
        return false;
    }
}

class CrmLeadLostFormModel extends formView.Model {
    static Record = CrmLeadLostRecord;
}

class CrmLeadLostFormController extends formView.Controller {
    setup() {
        const liveOpening =
            this.env.inDialog &&
            this.env.crmOffline?.isPhoneOrApp() &&
            isLeadFormOrigin(useService("action").currentController, this.props.context);
        if (liveOpening) {
            providePlugins([CrmLeadLostWizardOrm]);
        }
        super.setup();
        if (liveOpening) {
            this.model.orm = usePlugin(ORM);
        }
        const { crmOffline } = this.env;
        if (crmOffline && !crmOffline.isPhoneOrApp()) {
            const rendered = Promise.withResolvers();
            onMounted(() => rendered.resolve(true));
            onWillDestroy(() => rendered.resolve(false));
            useCrmChoiceResponses(
                crmOffline,
                "crm.lost.reason",
                "name_search",
                async (reasons, isCurrent) => {
                    if ((await rendered.promise) && isCurrent()) {
                        await crmOffline.saveLostReasons(reasons, isCurrent);
                    }
                }
            );
        }
    }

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
            if (!(await record.checkValidity({ displayNotification: true }))) {
                return false;
            }
            clickParams.buttonRpc = async (url, params) => {
                const send = async () => {
                    if ((await super.beforeExecuteActionButton(clickParams)) === false) {
                        return refusalAction(getCrmOfflineReason("change_not_saved"));
                    }
                    return rpc(url, { ...params, args: [[record.resId], ...params.args.slice(1)] });
                };
                const { lead_ids, lost_reason_id, lost_feedback } = record.data;
                const op = buildCrmLostOperation({
                    leadIds: [...lead_ids.currentIds],
                    reasonId: lost_reason_id?.id,
                    feedback: lost_feedback,
                    context: params.kwargs.context,
                });
                const answer = await submitCrmOperation(crmOffline, this.offlinePlugin, op, {
                    send,
                });
                return answer.refused ? refusalAction(getCrmRefusalMessage(answer)) : answer.result;
            };
            return true;
        }
        if (degraded) {
            return this.refuseLost(
                getCrmOfflineReason(fromLeadForm ? "change_not_saved" : "list_write")
            );
        }
        const saved = await super.beforeExecuteActionButton(clickParams);
        if (saved !== false) {
            clickParams.buttonRpc = (url, params) =>
                handleUnprotectedCrmReply(rpc(url, params), refusalAction);
        }
        return saved;
    }

    refuseLost(message) {
        this.env.services.notification.add(message, { type: "warning" });
        return false;
    }
}

registry.category("views").add("crm_lead_lost_form", {
    ...formView,
    Model: CrmLeadLostFormModel,
    Controller: CrmLeadLostFormController,
});
