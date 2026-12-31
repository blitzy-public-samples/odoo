import { Component, computed, signal, t, useEffect, useProps } from "@odoo/owl";
import { Dropdown } from "@web/core/dropdown/dropdown";
import { useDropdownState } from "@web/core/dropdown/dropdown_hooks";
import { uniqueId } from "@web/core/utils/functions";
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
    reviewMenu = signal.ref();
    reviewToggle = signal.ref();
    reasonsOpen = signal(false);
    reasonsRevision = signal(0);
    reasonsId = uniqueId("o_crm_offline_reasons_");
    reasonsRegion = signal.ref();
    reviewNavigationOptions = {
        isNavigationAvailable: ({ target }) =>
            this.reviewDropdown.isOpen && !target?.hasAttribute?.("data-review-parking-focus"),
    };

    setup() {
        this.ui = useService("ui");
        this.addDialog = useOwnedDialogs({ withScope: true });
        this.reviewDropdown = useDropdownState();
        useEffect(() => {
            const statusRoot = this.reasonsRegion()?.closest(".o_crm_offline_status");
            if (!statusRoot) {
                return;
            }
            const view = statusRoot.closest(".o_view_controller, .o_action");
            const { ownerDocument } = statusRoot;
            const { body } = ownerDocument;
            const chrome = ownerDocument.querySelectorAll(".o_navbar, .o-overlay-container");
            const isMenuPortal = (node) =>
                node instanceof Element && node.matches(".o_app_menu_sidebar, .o_burger_menu");
            let portals;
            let frame = null;
            const observer = new MutationObserver((mutations) => {
                const portalsChanged = mutations.some(
                    ({ target, addedNodes, removedNodes }) =>
                        target === body &&
                        ([...addedNodes].some(isMenuPortal) ||
                            [...removedNodes].some((node) => portals.has(node)))
                );
                if (portalsChanged) {
                    observer.disconnect();
                    observeSurfaces();
                }
                if (
                    frame === null &&
                    (portalsChanged ||
                        mutations.some(
                            ({ target }) => target !== body && !statusRoot.contains(target)
                        ))
                ) {
                    frame = requestAnimationFrame(() => {
                        frame = null;
                        this.reasonsRevision.set(this.reasonsRevision() + 1);
                    });
                }
            });
            const observeSurfaces = () => {
                portals = new Set([...body.children].filter(isMenuPortal));
                observer.observe(body, { childList: true });
                for (const surface of [view, ...chrome, ...portals]) {
                    if (surface) {
                        observer.observe(surface, {
                            attributes: true,
                            attributeFilter: [
                                "class",
                                "style",
                                "hidden",
                                "inert",
                                "aria-hidden",
                                "disabled",
                                "role",
                                "href",
                                "data-available-offline",
                                "data-crm-offline-action",
                                "data-crm-offline-editor",
                                "data-crm-offline-refusal",
                                "data-crm-offline-refused-kind",
                                "data-crm-pipeline-view",
                            ],
                            childList: true,
                            subtree: true,
                        });
                    }
                }
            };
            observeSurfaces();
            return () => {
                observer.disconnect();
                if (frame !== null) {
                    cancelAnimationFrame(frame);
                }
            };
        });
    }

    status = computed(() => {
        const offline = this.env.crmOffline;
        const projected = offline?.getStatus({ onCrmView: true, model: this.env.model });
        if (!projected?.visible) {
            return { visible: false };
        }
        const {
            ownerActive,
            paused,
            rejected,
            reason,
            age,
            guardUnavailable,
            firstSubmission,
            sending,
        } = projected;
        if (!ownerActive || paused) {
            return { visible: true, messages: formatQueueStatus({ ownerActive, paused }) };
        }
        const pending = firstSubmission && !sending ? 0 : projected.pending;
        return {
            visible: true,
            messages: formatQueueStatus({ ownerActive, pending, rejected, sending }),
            reason,
            guardUnavailable,
            age,
            pendingFields: pending && this.props.leadId ? this.pendingFields(sending?.key) : "",
            canReview: Boolean(
                pending || rejected || projected.persistence === false || projected.evicted
            ),
            canExplain: offline.isDegraded(),
        };
    });

    pendingFields(sendingKey) {
        const { leadId, fields } = this.props;
        const labels = new Set();
        for (const field of this.env.crmOffline.getPendingLeadFields(leadId, sendingKey)) {
            const label = fields?.[field]?.string;
            if (label) {
                labels.add(label);
            }
        }
        return formatPendingFields([...labels]);
    }

    unavailableReasons = computed(() => {
        this.reasonsRevision();
        return this.env.crmOffline.getUnavailableReasons().map(formatControlReasonRow);
    });

    toggleReasons() {
        const open = !this.reasonsOpen();
        if (open) {
            this.reasonsRevision.set(this.reasonsRevision() + 1);
        }
        this.reasonsOpen.set(open);
    }

    focusReviewToggle() {
        this.reviewToggle()?.focus({ preventScroll: true });
    }

    focusReviewMenu() {
        const menu = this.reviewMenu();
        menu.setAttribute("aria-label", String(this.labels.review));
        menu.tabIndex = -1;
        menu.focus({ preventScroll: true });
    }

    openReview() {
        if (this.status().canReview) {
            this.addDialog(CrmOfflineReview, { dialog: true });
        }
    }
}
