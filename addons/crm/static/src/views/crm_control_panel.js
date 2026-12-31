import { onWillDestroy, signal, status, useApp } from "@odoo/owl";
import { ConnectionLostError } from "@web/core/network/rpc";
import { ControlPanel } from "@web/search/control_panel/control_panel";
import { CrmBreadcrumbs } from "@crm/components/breadcrumbs/crm_breadcrumbs"
import { previousCrmPipeline, recoverCrmPipeline } from "@crm/offline/crm_offline_helper";
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";

export function withCrmPreloadedViewId(getProps) {
    return (props, view, config) => {
        if ("crmPreloadedViewId" in props || props.crmAwaitBootData) {
            const {
                crmPreloadedViewId,
                crmSavedBoardRead,
                crmAwaitBootData,
                crmSavedInitialLimit,
                ...viewProps
            } = props;
            if ("crmPreloadedViewId" in props) {
                config.viewId = crmPreloadedViewId;
                if (crmSavedInitialLimit != null) {
                    viewProps.limit = crmSavedInitialLimit;
                }
                if (crmSavedBoardRead) {
                    config.crmSavedBoardRead = crmSavedBoardRead;
                }
            }
            if (crmAwaitBootData) {
                config.crmAwaitBootData = crmAwaitBootData;
            }
            return getProps(viewProps, view, config);
        }
        return getProps(props, view, config);
    };
}

export class CrmControlPanel extends ControlPanel {
    static template = "crm.ControlPanel";
    static components = {
        ...ControlPanel.components,
        Breadcrumbs: CrmBreadcrumbs,
        CrmOfflineStatus,
    };

    setup() {
        super.setup();
        if (this.isCrmPipeline && this.env.crmOffline?.secureContext === false) {
            this.app = useApp();
            onWillDestroy(() => this.insecureSwitchStatus?.destroy());
        }
    }

    get isCrmPipeline() {
        const { config } = this.env;
        return (
            config.actionXmlId === "crm.crm_lead_action_pipeline" &&
            ["kanban", "list"].includes(config.viewType)
        );
    }

    get crmPipelineSwitcher() {
        return this.isCrmPipeline && this.env.crmOffline?.isDegraded();
    }

    crmPipelineView(viewType) {
        if (this.crmPipelineSwitcher && ["kanban", "list"].includes(viewType)) {
            return viewType;
        }
    }

    isViewAvailable(view) {
        if (this.crmPipelineSwitcher) {
            return this.isSavedPipelineView(view.type);
        }
        return super.isViewAvailable(view);
    }

    mobilePipelineChoices = signal(null);

    async prepareMobilePipelineSwitcher() {
        const request = (this.mobilePipelineChoiceRequest = {});
        this.mobilePipelineChoices.set(null);
        const { crmOffline, model, config } = this.env;
        const token = model?.crmLoad;
        if (!token || !this.crmPipelineSwitcher || !crmOffline.canUseSavedData()) {
            return;
        }
        const controller = this.actionService.currentController;
        const scope = crmOffline.savedPipelineScope();
        const isCurrent = () =>
            this.mobilePipelineChoiceRequest === request &&
            status(this) === "mounted" &&
            this.actionService.currentController === controller &&
            model.crmLoad === token &&
            crmOffline.savedPipelineScope() === scope &&
            crmOffline.isLoadCurrent(token);
        const choices = await crmOffline.readSaved("listPipelineChoices", [], token);
        if (choices && isCurrent()) {
            const views = choices
                .filter(({ actionId }) => actionId === config.actionId)
                .map(({ viewType }) => viewType);
            this.mobilePipelineChoices.set({ isCurrent, views });
        }
    }

    isSavedPipelineView(viewType) {
        return Boolean(this.crmPipelineView(viewType) && this.canOpenPipelineSnapshot(viewType));
    }

    canOpenPipelineSnapshot(viewType) {
        if (!this.env.crmOffline.canOpenSavedPipelineView(viewType)) {
            return false;
        }
        if (!this.uiService.isSmall) {
            return true;
        }
        const choices = this.mobilePipelineChoices();
        return Boolean(choices?.isCurrent() && choices.views.includes(viewType));
    }

    isUnsavedPipelineView(viewType) {
        return Boolean(this.crmPipelineView(viewType) && !this.canOpenPipelineSnapshot(viewType));
    }

    switchView(viewType, newWindow) {
        const { config, crmOffline } = this.env;
        if (this.crmPipelineSwitcher) {
            if (newWindow || !this.crmPipelineView(viewType)) {
                crmOffline.announce("not_available");
                return;
            }
            if (!this.canOpenPipelineSnapshot(viewType)) {
                crmOffline.announce("not_saved", { navigation: true });
                return;
            }
            const controller = this.actionService.currentController;
            return recoverCrmPipeline(
                crmOffline,
                () => controller === this.actionService.currentController,
                {
                    previous: previousCrmPipeline(
                        crmOffline,
                        controller.action.controllers[viewType]
                    ),
                    choices: crmOffline.state.pipelines.filter(
                        ({ actionId, viewType: type }) =>
                            actionId === config.actionId && type === viewType
                    ),
                }
            );
        }
        if (
            !newWindow &&
            crmOffline &&
            this.isCrmPipeline &&
            ["kanban", "list"].includes(viewType)
        ) {
            if (!crmOffline.secureContext) {
                return this.actionService.switchView(viewType, {}, { newWindow }).catch((error) => {
                    if (!(error instanceof ConnectionLostError)) {
                        throw error;
                    }
                    return this.showInsecureSwitchStatus();
                });
            }
            const finish = crmOffline.trackPipelineSwitch(config.actionId, viewType);
            return this.actionService.switchView(viewType, {}, { newWindow }).finally(finish);
        }
        return super.switchView(viewType, newWindow);
    }

    showInsecureSwitchStatus() {
        const panel = this.root();
        const main = panel?.querySelector(":scope > .o_control_panel_main");
        if (
            !main ||
            !panel.isConnected ||
            this.insecureSwitchStatus ||
            !this.env.crmOffline.isDegraded() ||
            panel.querySelector(".o_crm_offline_status")
        ) {
            return;
        }
        // A failed native transition can leave the visible panel unable to render updates.
        this.insecureSwitchStatus = this.app.createRoot(CrmOfflineStatus, { env: this.env });
        return this.insecureSwitchStatus.mount(panel, { afterNode: main.nextSibling });
    }
};
