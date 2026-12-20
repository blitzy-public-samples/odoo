import { Component, xml } from "@odoo/owl";
import { isDisplayStandalone } from "@web/core/browser/feature_detection";
import { DropdownItem } from "@web/core/dropdown/dropdown_item";
import { _t } from "@web/core/l10n/translation";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";

const INSTALL_URL = "/scoped_app?app_id=crm&path=scoped_app%2Fcrm";

class CrmInstallItem extends Component {
    static components = { DropdownItem };
    static template = xml`
        <DropdownItem
            class="'px-0 py-3 text-body text-wrap'"
            attrs="this.attrs"
            onSelected="this.openInstallPage"
            t-out="this.label"
        />
    `;

    attrs = {
        href: INSTALL_URL,
        target: "_blank",
        rel: "noopener",
        "data-menu": "crm_install",
        "data-available-offline": "",
        "data-crm-offline-action": "recovery",
    };
    label = _t("Install CRM");

    openInstallPage() {
        window.open(INSTALL_URL, "_blank", "noopener");
    }
}

function crmInstallItem() {
    const ui = useService("ui");
    const pwa = useService("pwa");
    const menu = useService("menu");
    return {
        type: "component",
        contentComponent: CrmInstallItem,
        hide:
            !ui.isSmall ||
            !pwa.isSupportedOnBrowser ||
            pwa.isScopedApp ||
            isDisplayStandalone() ||
            menu.getCurrentApp()?.xmlid !== "crm.crm_menu_root",
        sequence: 66,
    };
}

registry.category("user_menuitems").add("crm_install", crmInstallItem);
