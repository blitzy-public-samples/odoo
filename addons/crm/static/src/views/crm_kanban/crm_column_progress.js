import { onWillStart } from "@odoo/owl";
import { user } from "@web/core/user";
import { RottingColumnProgress } from "@mail/js/rotting_mixin/rotting_column_progress";
import { _t } from "@web/core/l10n/translation";
import { CRM_OFFLINE_ACTIONS } from "../../offline/crm_offline_capabilities";

export class CrmColumnProgress extends RottingColumnProgress {
    static template = "crm.ColumnProgress";
    setup() {
        super.setup();
        this.showRecurringRevenue = false;

        onWillStart(async () => {
            if (this.props.progressBarState.progressAttributes.recurring_revenue_sum_field) {
                this.showRecurringRevenue = await user.hasGroup("crm.group_use_recurring_revenues");
            }
        });
    }

    onBarClick() {
        if (this._refuseOfflineFilter()) {
            return Promise.resolve();
        }
        return super.onBarClick(...arguments);
    }

    onRottingIconClick() {
        if (this._refuseOfflineFilter()) {
            return Promise.resolve();
        }
        return super.onRottingIconClick(...arguments);
    }

    _refuseOfflineFilter() {
        const offline = this.env.crmOffline;
        if (!offline?.isCrmAction() || !offline.isDegraded()) {
            return false;
        }
        const { reason } = offline.getCapability(CRM_OFFLINE_ACTIONS.PROGRESS_FILTER);
        offline.announce(reason);
        return true;
    }

    getRecurringRevenueGroupAggregate(group) {
        if (!this.showRecurringRevenue) {
            return {};
        }
        const rrField = this.props.progressBarState.progressAttributes.recurring_revenue_sum_field;
        return this.props.progressBarState.getAggregateValue(group, rrField);
    }

    getColumnProgressTooltip(bar) {
        const barString = typeof bar.value === 'symbol' ? _t('Without activities scheduled') : bar.string;
        return `${bar.count} ${barString}`;
    }
}
