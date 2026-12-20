import {
    asyncComputed,
    Component,
    computed,
    shallowEqual,
    signal,
    t,
    useEffect,
    useProps,
} from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import {
    crmOfflineReasons,
    crmOfflineReviewActions,
    formatBlockedReason,
    formatQueueStatus,
    formatReviewField,
    formatReviewTime,
    getCrmOfflineReason,
} from "./crm_offline_reasons";

function getInputLines(input) {
    if (!input) {
        return [];
    }
    const lostReason = input.lost_reason_id && formatReviewField("lost_reason_id", input.lost_reason_id);
    const html = input.body || input.lost_feedback;
    if (html) {
        const template = document.createElement("template");
        template.innerHTML = html;
        for (const element of template.content.querySelectorAll("p, div, li, br")) {
            element.after("\n");
        }
        return [lostReason, ...template.content.textContent.trim().split("\n")].filter(Boolean);
    }
    if (input.values) {
        return input.values.flatMap((values) =>
            Object.entries(values)
                .map(([field, value]) => formatReviewField(field, value))
                .filter(Boolean)
        );
    }
    return [lostReason, input.feedback].filter(Boolean);
}

function canDiscard(entry) {
    return entry.state === "rejected" || entry.state === "blocked";
}

function canRetry(entry) {
    return entry.state === "rejected" && entry.reason !== "create_withheld";
}

function actionLabel(entry) {
    return crmOfflineReviewActions[entry?.action];
}

export class CrmOfflineReview extends Component {
    static template = "crm.OfflineReview";
    static components = { Dialog };

    props = useProps({
        dialog: t.boolean().optional(false),
        close: t.function(),
    });
    modalRef = signal.ref();
    labels = crmOfflineReasons;

    setup() {
        const offline = this.env.crmOffline;
        this.snapshot = computed(() => {
            const status = offline.getStatus();
            if (!status.ownerActive || status.paused) {
                return { guidance: formatQueueStatus(status)[0], entries: [] };
            }
            const entries = offline.getEntries().filter(({ state }) => state !== "paused");
            return { entries, persistence: status.persistence, evicted: status.evicted };
        });
        this.leadTargets = computed(
            () => ({
                scope: offline.reviewLeadScope(),
                ids: [...new Set(
                    this.snapshot().entries
                        .filter(({ state, leadId }) => state === "pending" && leadId)
                        .map(({ leadId }) => leadId)
                )],
            }),
            { equals: (a, b) => a.scope === b.scope && shallowEqual(a.ids, b.ids) }
        );
        this.leadLabels = asyncComputed(async () => {
            const targets = this.leadTargets();
            if (!targets.scope || !targets.ids.length) {
                return;
            }
            return { targets, labels: await offline.readReviewLeads(targets.ids, targets.scope) };
        });
        useEffect(() => this.modalRef()?.setAttribute("aria-label", String(this.labels.review)));
    }

    review = computed(() => {
        const { entries, ...status } = this.snapshot();
        const byKey = new Map(entries.map((entry) => [entry.key, entry]));
        const leadResult = this.leadLabels();
        const labels = leadResult?.targets === this.leadTargets() ? leadResult.labels : undefined;
        return {
            ...status,
            entries: entries.map((entry) => {
                const { key, state, time, reason, leadId, dependency, input } = entry;
                const pending = state === "pending";
                return {
                    key,
                    state,
                    actionLabel: actionLabel(entry),
                    timeLabel: formatReviewTime(time),
                    dateTime: time == null ? undefined : new Date(time).toISOString(),
                    statusLabel: pending ? this.labels.pending : this.labels.not_sent,
                    leadLabel: pending ? labels?.get(leadId) : undefined,
                    reasonText: state === "blocked"
                        ? formatBlockedReason(actionLabel(byKey.get(dependency)))
                        : reason && getCrmOfflineReason(reason),
                    inputLines: canDiscard(entry) ? getInputLines(input) : [],
                    canOpen: pending && Boolean(labels?.has(leadId)),
                    canRetry: canRetry(entry),
                    canDiscard: canDiscard(entry),
                };
            }),
        };
    });

    _allowedEntry(key, permission) {
        const offline = this.env.crmOffline;
        const { ownerActive, paused } = offline.getStatus();
        return (
            ownerActive && !paused &&
            offline.getEntries().some((entry) => entry.key === key && permission(entry))
        );
    }

    open(key) {
        if (this._allowedEntry(key, (entry) => entry.state === "pending" && entry.leadId)) {
            return this.env.crmOffline.openReviewLead(key, this.props.close);
        }
    }

    async tryAgain(key) {
        if (this._allowedEntry(key, canRetry)) {
            const offline = this.env.crmOffline;
            const result = await offline.tryAgain(key);
            if (result.refused && this._allowedEntry(key, canRetry)) {
                offline.announceReason(this.labels.retry_failed);
            }
        }
    }

    discard(key) {
        if (this._allowedEntry(key, canDiscard)) {
            return this.env.crmOffline.discard(key);
        }
    }
}
