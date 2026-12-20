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
};
