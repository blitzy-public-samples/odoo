import { Component, t, useProps, xml } from "@odoo/owl";
import { isDisplayStandalone } from "@web/core/browser/feature_detection";
import { _t } from "@web/core/l10n/translation";
import {
    CRM_OFFLINE_SCOPE,
    CRM_SCOPED_APP_ID,
    getOfflineWorkerScope,
} from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { patch } from "@web/core/utils/patch";
import { WebClient } from "@web/webclient/webclient";

patch(WebClient.prototype, {
    registerServiceWorker() {
        if (getOfflineWorkerScope() !== CRM_OFFLINE_SCOPE || !isDisplayStandalone()) {
            return super.registerServiceWorker();
        }
        navigator.serviceWorker?.ready.then(({ scope }) => {
            if (new URL(scope).pathname === CRM_OFFLINE_SCOPE) {
                this.serviceWorkerActivationResolvers.resolve();
            }
        });
    },
});

const INSTALL_URL = `/scoped_app?${new URLSearchParams({
    app_id: CRM_SCOPED_APP_ID,
    path: CRM_OFFLINE_SCOPE.slice(1),
})}`;

class CrmInstallItem extends Component {
    static template = xml`
        <a class="d-block py-3" style="color: var(--body-color)" t-att-href="this.url" target="_blank" rel="noopener"
            data-menu="crm_install" data-available-offline="" data-crm-offline-action="recovery"
            t-on-click.stop="this.onClick" t-out="this.label"/>
    `;
    props = useProps({ onMenuClicked: t.function().optional() });
    url = INSTALL_URL;
    label = _t("Install CRM");

    onClick(ev) {
        this.props.onMenuClicked?.(ev);
    }
}

function crmInstallItem() {
    const ui = useService("ui");
    const pwa = useService("pwa");
    return {
        type: "component",
        id: "crm_install",
        contentComponent: CrmInstallItem,
        hide: !ui.isSmall || !pwa.isSupportedOnBrowser || isDisplayStandalone(),
        sequence: 66,
    };
}

registry.category("user_menuitems").add("crm_install", crmInstallItem);
