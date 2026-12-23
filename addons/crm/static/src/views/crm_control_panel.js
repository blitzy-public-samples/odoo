import { markRaw } from "@odoo/owl";
import { ControlPanel } from "@web/search/control_panel/control_panel";
import { ConnectionLostError } from "@web/core/network/rpc";
import { KeepLast } from "@web/core/utils/concurrency";
import { clearUncommittedChanges } from "@web/webclient/actions/action_plugin";
import { CrmBreadcrumbs } from "@crm/components/breadcrumbs/crm_breadcrumbs"
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";

export function withCrmPreloadedViewId(getProps) {
    return (props, view, config) => {
        if ("crmPreloadedViewId" in props) {
            const { crmPreloadedViewId, crmSavedBoardRead, ...viewProps } = props;
            config.viewId = crmPreloadedViewId;
            if (crmSavedBoardRead) {
                config.crmSavedBoardRead = crmSavedBoardRead;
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

    get isCrmPipeline() {
        const { config } = this.env;
        return config.actionXmlId === "crm.crm_lead_action_pipeline" &&
            ["kanban", "list"].includes(config.viewType);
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

    isSavedPipelineView(viewType) {
        return Boolean(this.crmPipelineView(viewType) && this.env.crmOffline.canOpenSavedPipelineView(viewType));
    }

    isUnsavedPipelineView(viewType) {
        return Boolean(this.crmPipelineView(viewType) && !this.isSavedPipelineView(viewType));
    }

    switchView(viewType, newWindow) {
        const { config, crmOffline } = this.env;
        if (this.crmPipelineSwitcher) {
            if (newWindow || !this.crmPipelineView(viewType)) {
                crmOffline.announce("not_available");
                return;
            }
            if (!this.isSavedPipelineView(viewType)) {
                crmOffline.announce("not_saved");
                return;
            }
        } else if (
            this.isCrmPipeline && crmOffline?.secureContext === false && !newWindow &&
            ["kanban", "list"].includes(viewType) &&
            config.viewSwitcherEntries.some(({ type }) => type === viewType)
        ) {
            return this.switchInsecurePipelineView(viewType);
        }
        if (!newWindow && crmOffline && config.actionXmlId === "crm.crm_lead_action_pipeline" &&
            ["kanban", "list"].includes(config.viewType) && ["kanban", "list"].includes(viewType)) {
            const finish = crmOffline.trackPipelineSwitch(config.actionId, viewType);
            return this.actionService.switchView(viewType, {}, { newWindow }).finally(finish);
        }
        return super.switchView(viewType, newWindow);
    }

    async switchInsecurePipelineView(viewType) {
        const controller = this.actionService.currentController;
        const isCurrent = () => controller === this.actionService.currentController &&
            !this.env.crmOffline.isDegraded();
        this.viewLoads ??= new KeepLast();
        const canProceed = await this.viewLoads.add(clearUncommittedChanges(this.env.bus));
        if (!canProceed || !isCurrent()) {
            return;
        }
        const { action, config, props: { loadActionMenus, loadIrFilters } } = controller;
        const options = { actionId: action.id, loadActionMenus, loadIrFilters };
        if (config.currentEmbeddedActionId) {
            options.embeddedActionId = config.currentEmbeddedActionId;
            options.embeddedParentResId = action.context.active_id;
        }
        let result;
        try {
            result = await this.viewLoads.add(this.env.services.view.loadViews({
                context: action.context,
                resModel: action.res_model,
                views: action.views,
            }, options));
        } catch (error) {
            if (!(error instanceof ConnectionLostError)) {
                throw error;
            }
            return;
        }
        if (!isCurrent()) {
            return;
        }
        const view = result.views[viewType];
        const search = result.views.search;
        const fields = markRaw(result.fields);
        return this.actionService.switchView(viewType, {
            viewId: view.id,
            crmPreloadedViewId: view.id,
            arch: view.arch,
            actionMenus: view.actionMenus ?? {},
            fields,
            relatedModels: markRaw(result.relatedModels),
            searchViewId: search?.id,
            searchViewArch: search?.arch,
            searchViewFields: search && fields,
            irFilters: search?.irFilters ?? [],
        });
    }
};
