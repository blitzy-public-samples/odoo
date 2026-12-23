import {
    asyncComputed,
    Component,
    computed,
    onWillDestroy,
    shallowEqual,
    signal,
    t,
    useEffect,
    useOnChange,
    useProps,
} from "@odoo/owl";
import { parseHTML } from "@html_editor/utils/html";
import { Dialog } from "@web/core/dialog/dialog";
import { formatList } from "@web/core/l10n/utils/format_list";
import { canRetryCrmOperation as canRetry } from "./crm_offline_operations";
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
    if (input.noteText) {
        return input.noteText.split("\n").filter(Boolean);
    }
    const lostReason = input.lost_reason_id && formatReviewField("lost_reason_id", input.lost_reason_id);
    const html = input.lost_feedback ?? input.body;
    if (html) {
        const fragment = parseHTML(document, html);
        for (const element of fragment.querySelectorAll("p, div, li, br")) {
            element.after("\n");
        }
        return [lostReason, ...fragment.textContent.trim().split("\n")].filter(Boolean);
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
    cursors = signal([0]);
    rowActions = signal(new Map());
    labels = crmOfflineReasons;

    setup() {
        const offline = this.env.crmOffline;
        this.pageRequest = computed(() => ({
            after: this.cursors().at(-1),
            scope: offline.reviewLeadScope(),
            revision: offline.state.queueRevision,
            localEntries: offline.queueProjection ? null : offline.state.entries.map(({ key, state }) => `${key}:${state}`),
        }));
        this.page = asyncComputed(async () => {
            const request = this.pageRequest();
            return { request, ...await offline.getReviewPage(request.after) };
        });
        this.snapshot = computed(() => {
            const status = offline.getStatus();
            if (!status.ownerActive || status.paused) {
                return { guidance: formatQueueStatus(status)[0], entries: [] };
            }
            const page = this.page();
            const current = page?.request === this.pageRequest();
            return {
                entries: current ? page.entries.filter(({ state }) => state !== "paused") : [],
                loading: !current,
                previous: this.cursors().length > 1,
                next: current && page.next,
                persistence: status.persistence,
                evicted: status.evicted,
                sendingKey: status.sending?.key,
            };
        });
        this.actionScope = computed(
            () => this.snapshot().guidance || !offline.ownerActive
                ? []
                : [offline.owner.epoch, offline.companySelection],
            { equals: shallowEqual }
        );
        const clearActions = () => this.rowActions.set(new Map());
        useOnChange(() => [this.actionScope()], clearActions, { initialRun: false });
        onWillDestroy(clearActions);
        this.leadTargets = computed(
            () => ({
                scope: offline.reviewLeadScope(),
                ids: [...new Set(
                    this.snapshot().entries.flatMap(({ leadId, targets }) =>
                        leadId ? [leadId] : targets?.map(({ id }) => id) ?? []
                    )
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
        const { entries, sendingKey, ...status } = this.snapshot();
        const leadResult = this.leadLabels();
        const labels = leadResult?.targets === this.leadTargets() ? leadResult.labels : undefined;
        const scope = this.actionScope();
        const actions = this.rowActions();
        return {
            ...status,
            entries: entries.map((entry) => {
                const { key, state, time, reason, leadId, targets, blockedBy, input } = entry;
                const pending = state === "pending";
                let leadLabel;
                if (pending) {
                    if (entry.action === "create") {
                        leadLabel = input?.values?.[0]?.name;
                    } else if (targets && labels) {
                        leadLabel = formatList(targets.map(({ id }) => labels.get(id)).filter(Boolean));
                    } else {
                        leadLabel = labels?.get(leadId);
                    }
                }
                const actionState = actions.get(key);
                return {
                    key,
                    state,
                    busy: actionState?.scope === scope && actionState.busy,
                    error: actionState?.scope === scope ? actionState.error : undefined,
                    actionLabel: actionLabel(entry),
                    timeLabel: formatReviewTime(time),
                    dateTime: time == null ? undefined : new Date(time).toISOString(),
                    statusLabel: pending
                        ? (key === sendingKey ? this.labels.sending : this.labels.pending)
                        : this.labels.not_sent,
                    leadLabel,
                    reasonText: state === "blocked"
                        ? formatBlockedReason(crmOfflineReviewActions[entry.dependencyAction ?? blockedBy ?? "create"])
                        : reason && getCrmOfflineReason(reason),
                    inputLines: canDiscard(entry) ? getInputLines(input) : [],
                    canOpen: pending && Boolean(labels?.has(leadId)),
                    canRetry: canRetry(entry),
                    canDiscard: canDiscard(entry),
                };
            }),
        };
    });

    previousPage() {
        this.cursors.set(this.cursors().slice(0, -1));
    }

    nextPage() {
        const next = this.snapshot().next;
        if (next) {
            this.cursors.set([...this.cursors(), next]);
        }
    }

    _setRowAction(key, action) {
        const actions = new Map(this.rowActions());
        if (action) {
            actions.set(key, action);
        } else {
            actions.delete(key);
        }
        this.rowActions.set(actions);
    }

    async _runAction(key, permission, execute, error, closeOnSuccess = false) {
        const scope = this.actionScope();
        const current = this.rowActions().get(key);
        const allowed = () => {
            const entry = this.env.crmOffline.getReviewEntry(key);
            return entry && permission(entry);
        };
        if (!scope.length || (current?.scope === scope && current.busy) || !allowed()) {
            return;
        }
        const action = { scope, busy: true };
        this._setRowAction(key, action);
        let succeeded;
        try {
            succeeded = await execute();
        } catch {
            succeeded = false;
        }
        if (this.actionScope() !== scope || this.rowActions().get(key) !== action) {
            return;
        }
        this._setRowAction(key, !succeeded && allowed() ? { scope, error } : undefined);
        if (succeeded && closeOnSuccess) {
            this.props.close();
        }
    }

    open(key) {
        return this._runAction(
            key,
            (entry) => entry.state === "pending" && this.review().entries.some(
                (row) => row.key === entry.key && row.canOpen
            ),
            () => this.env.crmOffline.openReviewLead(key),
            this.labels.open_failed,
            true
        );
    }

    tryAgain(key) {
        return this._runAction(
            key,
            canRetry,
            async () => !(await this.env.crmOffline.tryAgain(key)).refused,
            this.labels.retry_failed
        );
    }

    discard(key) {
        return this._runAction(
            key,
            canDiscard,
            () => this.env.crmOffline.discard(key),
            this.labels.discard_failed
        );
    }
}
