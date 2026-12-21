import { ControlPanel } from "@web/search/control_panel/control_panel";
import { CrmBreadcrumbs } from "@crm/components/breadcrumbs/crm_breadcrumbs"
import { CrmOfflineStatus } from "@crm/offline/crm_offline_status";

export class CrmControlPanel extends ControlPanel {
    static template = "crm.ControlPanel";
    static components = {
        ...ControlPanel.components,
        Breadcrumbs: CrmBreadcrumbs,
        CrmOfflineStatus,
    };

    get crmPipelineSwitcher() {
        const { config, crmOffline } = this.env;
        return config.actionXmlId === "crm.crm_lead_action_pipeline" &&
            ["kanban", "list"].includes(config.viewType) && crmOffline?.isDegraded();
    }

    crmPipelineView(viewType) {
        if (this.crmPipelineSwitcher && ["kanban", "list"].includes(viewType)) {
            return viewType;
        }
    }

    isViewAvailable(view) {
        return Boolean(this.crmPipelineView(view.type)) || super.isViewAvailable(view);
    }

    switchView(viewType, newWindow) {
        if (this.crmPipelineSwitcher) {
            const { crmOffline } = this.env;
            if (newWindow || !this.crmPipelineView(viewType)) {
                crmOffline.announce("not_available");
                return;
            }
            if (!crmOffline.canOpenSavedPipelineView(viewType)) {
                crmOffline.announce("not_saved");
                return;
            }
        }
        return super.switchView(viewType, newWindow);
    }
};
