import { Component, computed, signal, t, useEffect, useProps } from "@odoo/owl";
import { Dropdown } from "@web/core/dropdown/dropdown";
import { useDropdownState } from "@web/core/dropdown/dropdown_hooks";
import { useOwnedDialogs, useService } from "@web/core/utils/hooks";
import {
    crmOfflineReasons,
    formatControlReasonRow,
    formatPendingFields,
    formatQueueStatus,
} from "./crm_offline_reasons";
import { CrmOfflineReview } from "./crm_offline_review";

export class CrmOfflineStatus extends Component {
    static template = "crm.OfflineStatus";
    static components = { CrmOfflineReview, Dropdown };

    props = useProps({
        leadId: t.number().optional(),
        fields: t.object().optional(),
    });
    labels = crmOfflineReasons;
    reasonsOpen = signal(false);
    reasonsRevision = signal(null);

    setup() {
        this.ui = useService("ui");
        this.addDialog = useOwnedDialogs({ withScope: true });
        this.reviewDropdown = useDropdownState();
        useEffect(() => {
            if (!this.reasonsOpen() || !this.status().canExplain) {
                return;
            }
            const observer = new MutationObserver((mutations) => {
                if (mutations.some(({ target }) => !target.closest(".o_crm_offline_status"))) {
                    this.reasonsRevision.set({});
                }
            });
            observer.observe(document.body, {
                attributes: true,
                attributeFilter: [
                    "class", "style", "hidden", "inert", "aria-hidden", "disabled", "role",
                    "href", "data-available-offline", "data-crm-offline-action",
                    "data-crm-offline-editor", "data-crm-offline-refusal", "data-crm-offline-refused-kind",
                    "data-crm-pipeline-view",
                ],
                childList: true,
                subtree: true,
            });
            return () => observer.disconnect();
        });
    }

    status = computed(() => {
        const offline = this.env.crmOffline;
        const projected = offline?.getStatus({ onCrmView: true, model: this.env.model });
        if (!projected?.visible) {
            return { visible: false };
        }
        const { ownerActive, paused, pending, rejected, sending, waiting, reason, age, guardUnavailable } =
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
                ((waiting || degraded) && !guardUnavailable ? this.labels.connection_lost : ""),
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
        for (const entry of this.env.crmOffline.getEntries(leadId)) {
            if (entry.state !== "pending") {
                continue;
            }
            const names = entry.fields?.flat() ?? (entry.leadId === leadId
                ? entry.input?.values?.flatMap(Object.keys)
                : entry.targets?.find(({ id }) => id === leadId)?.fields);
            for (const field of names ?? []) {
                const label = fields?.[field]?.string;
                if (label) {
                    labels.add(label);
                }
            }
        }
        return formatPendingFields([...labels]);
    }

    unavailableReasons() {
        this.reasonsRevision();
        return this.env.crmOffline.getUnavailableReasons().map(formatControlReasonRow);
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
