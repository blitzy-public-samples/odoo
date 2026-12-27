import { onWillStart } from "@odoo/owl";
import { user } from "@web/core/user";
import { RottingColumnProgress } from "@mail/js/rotting_mixin/rotting_column_progress";
import { _t } from "@web/core/l10n/translation";
import { ConnectionLostError } from "@web/core/network/rpc";
import { readCachedRPC } from "@web/core/network/rpc_cache";
import { CRM_OFFLINE_ACTIONS } from "../../offline/crm_offline_capabilities";
import { crmOfflineReasons } from "../../offline/crm_offline_reasons";

export class CrmColumnProgress extends RottingColumnProgress {
    static template = "crm.ColumnProgress";
    setup() {
        super.setup();
        this.showRecurringRevenue = false;

        onWillStart(async () => {
            if (this.props.progressBarState.progressAttributes.recurring_revenue_sum_field) {
                this.showRecurringRevenue = await this.canShowRecurringRevenue();
            }
        });
    }

    async canShowRecurringRevenue() {
        const group = "crm.group_use_recurring_revenues";
        const offline = this.env.crmOffline;
        if (!offline?.isDegraded()) {
            try {
                return await user.hasGroup(group);
            } catch (error) {
                if (!offline || !(error instanceof ConnectionLostError)) {
                    throw error;
                }
            }
        }
        if (offline.canUseSavedData()) {
            const { generation } = offline;
            const saved = await readCachedRPC("/web/dataset/call_kw/res.users/has_group", {
                model: "res.users",
                method: "has_group",
                args: [user.userId, group],
                kwargs: { context: user.context },
            });
            return saved === true && offline.isCurrent(generation) && offline.canUseSavedData();
        }
        return false;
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

    get crmProgressFilterBlocked() {
        const offline = this.env.crmOffline;
        return offline?.isDegraded() && offline.isCrmAction();
    }

    get offlineProgressFilterLabel() {
        return crmOfflineReasons.progress_filter;
    }

    getOfflineProgressSegmentLabel(bar) {
        return _t("%(filter)s unavailable: %(segment)s", {
            filter: this.offlineProgressFilterLabel,
            segment: this.getColumnProgressTooltip(bar),
        });
    }

    _refuseOfflineFilter() {
        if (!this.crmProgressFilterBlocked) {
            return false;
        }
        const offline = this.env.crmOffline;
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
