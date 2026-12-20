import { Component, computed, signal, t, useProps } from "@odoo/owl";
import { Dropdown } from "@web/core/dropdown/dropdown";
import { useDropdownState } from "@web/core/dropdown/dropdown_hooks";
import { useOwnedDialogs, useService } from "@web/core/utils/hooks";
import { crmOfflineReasons, formatPendingFields, formatQueueStatus } from "./crm_offline_reasons";
import { CrmOfflineReview } from "./crm_offline_review";

const SCREEN_ACTIONS = {
    form: [
        "form_new",
        "related_create",
        "form_save",
        "statusbar_stage",
        "won",
        "restore",
        "lost",
        "note",
        "activity_done",
    ],
    kanban: [
        "search",
        "load_more",
        "progress_filter",
        "quick_create",
        "stage_move",
        "kanban_priority",
        "kanban_salesperson",
    ],
    list: ["search", "load_more", "list_write"],
};

export class CrmOfflineStatus extends Component {
    static template = "crm.OfflineStatus";
    static components = { CrmOfflineReview, Dropdown };

    props = useProps({
        leadId: t.number().optional(),
        fields: t.object().optional(),
    });
    labels = crmOfflineReasons;
    reasonsOpen = signal(false);

    setup() {
        this.ui = useService("ui");
        this.addDialog = useOwnedDialogs({ withScope: true });
        this.reviewDropdown = useDropdownState();
    }

    status = computed(() => {
        const offline = this.env.crmOffline;
        const projected = offline?.getStatus();
        if (!projected?.visible) {
            return { visible: false };
        }
        const { ownerActive, paused, pending, rejected, sending, reason, age, guardUnavailable } =
            projected;
        if (!ownerActive || paused) {
            return { visible: true, messages: formatQueueStatus({ ownerActive, paused }) };
        }
        const degraded = offline.isDegraded();
        return {
            visible: true,
            messages: formatQueueStatus({ ownerActive, pending, rejected, sending }),
            reason:
                reason ||
                (degraded && !sending && !guardUnavailable ? this.labels.connection_lost : ""),
            guardUnavailable,
            age,
            pendingFields: pending && this.props.leadId ? this.pendingFields() : "",
            canReview: Boolean(
                pending || rejected || projected.persistence === false || projected.evicted
            ),
            canExplain: degraded,
        };
    });

    pendingFields() {
        const { leadId, fields } = this.props;
        const labels = new Set();
        for (const entry of this.env.crmOffline.getEntries()) {
            if (entry.state === "pending" && entry.leadId === leadId) {
                for (const values of entry.input?.values ?? []) {
                    for (const field of Object.keys(values)) {
                        const label = fields?.[field]?.string;
                        if (label) {
                            labels.add(label);
                        }
                    }
                }
            }
        }
        return formatPendingFields([...labels]);
    }

    unavailableReasons() {
        const viewType = this.env.config?.viewType;
        const actions = [
            ...(SCREEN_ACTIONS[viewType] ?? []),
            "connection_action",
            "unavailable_view",
        ];
        const reasons = this.env.crmOffline.getUnavailableReasons(
            actions.map((action) => ({ action }))
        );
        return [...new Set(reasons.map(String))];
    }

    toggleReasons() {
        this.reasonsOpen.set(!this.reasonsOpen());
    }

    openReview() {
        if (this.status().canReview) {
            this.addDialog(CrmOfflineReview, { dialog: true });
        }
    }
}
