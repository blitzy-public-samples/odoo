import {
    asyncComputed,
    Component,
    computed,
    onPatched,
    onWillDestroy,
    onWillPatch,
    shallowEqual,
    signal,
    t,
    useOnChange,
    useProps,
} from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import { formatList } from "@web/core/l10n/utils/format_list";
import { useLayoutEffect } from "@web/owl2/utils";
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
    const lostReason =
        input.lost_reason_id && formatReviewField("lost_reason_id", input.lost_reason_id);
    if (input.lostFeedbackText) {
        return [
            lostReason,
            ...input.lostFeedbackText.split("\n").filter((line) => line.trim()),
        ].filter(Boolean);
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

const inertOwners = new WeakMap();

export function isolateCrmModalBackground(modal) {
    const branches = [];
    const overlay = modal.closest(".o-overlay-container");
    const owned = new Set();
    for (
        let branch = modal;
        branch.parentElement && branch !== modal.ownerDocument.body;
        branch = branch.parentElement
    ) {
        branches.push([branch, branch.parentElement]);
    }
    const release = (element) => {
        owned.delete(element);
        const remaining = inertOwners.get(element) - 1;
        if (remaining) {
            inertOwners.set(element, remaining);
        } else {
            inertOwners.delete(element);
            element.removeAttribute("inert");
        }
    };
    const update = () => {
        const covered = new Set();
        for (const [branch, parent] of branches) {
            if (branch.parentElement !== parent) {
                continue;
            }
            const end = parent === overlay ? branch : null;
            for (
                let sibling = parent.firstElementChild;
                sibling && sibling !== end;
                sibling = sibling.nextElementSibling
            ) {
                if (sibling !== branch) {
                    covered.add(sibling);
                }
            }
        }
        for (const element of owned) {
            if (!covered.has(element)) {
                release(element);
            }
        }
        for (const element of covered) {
            const count = inertOwners.get(element) ?? 0;
            if (!owned.has(element) && (count || !element.hasAttribute("inert"))) {
                inertOwners.set(element, count + 1);
                owned.add(element);
                element.toggleAttribute("inert", true);
            }
        }
    };
    update();
    const observer = new MutationObserver(update);
    for (const [, parent] of branches) {
        observer.observe(parent, { childList: true });
    }
    return () => {
        observer.disconnect();
        for (const element of owned) {
            release(element);
        }
    };
}

export class CrmOfflineReview extends Component {
    static template = "crm.OfflineReview";
    static components = { Dialog };

    props = useProps({
        dialog: t.boolean().optional(false),
        close: t.function(),
    });
    modalRef = signal.ref();
    pageHeading = signal.ref();
    guidanceRef = signal.ref();
    cursors = signal([0]);
    requestedPage = signal(null);
    actionFocus = null;
    rowActions = signal(new Map());
    labels = crmOfflineReasons;

    setup() {
        const offline = this.env.crmOffline;
        this.pageRequest = computed(() => ({
            after: this.cursors().at(-1),
            scope: offline.reviewLeadScope(),
            owner: offline.ownerActive && offline.owner.epoch,
            paused: offline.state.pauseReason,
            revision: offline.state.queueRevision,
            localEntries: offline.queueProjection
                ? null
                : offline.state.entries.map(({ key, state }) => `${key}:${state}`),
        }));
        this.page = asyncComputed(async () => {
            const request = this.pageRequest();
            this.requestedPage.set(request);
            return { request, ...(await offline.getReviewPage(request.after)) };
        });
        this.snapshot = computed(() => {
            const status = offline.getStatus();
            if (!status.ownerActive || status.paused) {
                return { guidance: formatQueueStatus(status)[0], entries: [] };
            }
            const request = this.pageRequest();
            const page = this.page();
            const loading = this.requestedPage() !== request || this.page.loading();
            const failed = !loading && (Boolean(this.page.error()) || page?.request !== request);
            const current = !loading && !failed;
            return {
                entries: current ? page.entries.filter(({ state }) => state !== "paused") : [],
                loading,
                failed,
                previous: !loading && request.after !== 0,
                next: current && page.next,
                persistence: status.persistence,
                evicted: status.evicted,
                sendingKey: status.sending?.key,
            };
        });
        this.actionScope = computed(
            () =>
                this.snapshot().guidance || !offline.ownerActive
                    ? []
                    : [offline.owner.epoch, offline.companySelection],
            { equals: shallowEqual }
        );
        const clearActions = () => this.rowActions.set(new Map());
        useOnChange(() => [this.actionScope()], clearActions, { initialRun: false });
        onWillDestroy(() => {
            clearActions();
            this.clearActionFocus();
        });
        this.leadTargets = computed(
            () => ({
                scope: offline.reviewLeadScope(),
                ids: [
                    ...new Set(
                        this.snapshot().entries.flatMap(({ leadId, targets }) =>
                            leadId ? [leadId] : targets?.map(({ id }) => id) ?? []
                        )
                    ),
                ],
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
        if (this.props.dialog) {
            useLayoutEffect(
                (modal) => {
                    if (modal) {
                        modal.setAttribute("aria-label", String(this.labels.review));
                        return isolateCrmModalBackground(modal);
                    }
                },
                () => [this.modalRef()]
            );
            useLayoutEffect(
                (modal, active) => {
                    if (active) {
                        modal?.setAttribute("aria-modal", "true");
                    } else {
                        modal?.removeAttribute("aria-modal");
                    }
                },
                () => [this.modalRef(), this.env.dialogData.isActive]
            );
        }
        let focusedInPage;
        onWillPatch(() => {
            const target = this.pageHeading() ?? this.guidanceRef();
            focusedInPage = target?.parentElement.contains(target.ownerDocument.activeElement);
        });
        onPatched(() => {
            const target = this.pageHeading() ?? this.guidanceRef();
            const doc = target.ownerDocument;
            if (focusedInPage && doc.activeElement === doc.body) {
                if (target === this.pageHeading()) {
                    this.focusPageHeading();
                } else {
                    target.focus();
                }
            }
            const parked = this.actionFocus;
            if (!parked) {
                return;
            }
            const request = this.pageRequest();
            if (
                doc.activeElement !== this.pageHeading() ||
                parked.scope !== this.actionScope() ||
                parked.leadScope !== request.scope ||
                parked.cursor !== request.after
            ) {
                this.clearActionFocus();
                return;
            }
            const { entries, loading, failed } = this.snapshot();
            if (loading || failed) {
                return;
            }
            const rowIndex = entries.findIndex(({ key }) => key === parked.key);
            if (rowIndex < 0) {
                this.clearActionFocus();
                return;
            }
            const rows = target.parentElement.querySelector(
                ".o_crm_offline_review_entries"
            )?.children;
            const button = rows?.[rowIndex]?.querySelector(
                `[data-review-action="${parked.action}"]`
            );
            if (button && !button.disabled) {
                this.clearActionFocus();
                button.focus();
            }
        });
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
                        leadLabel = formatList(
                            targets.map(({ id }) => labels.get(id)).filter(Boolean)
                        );
                    } else {
                        leadLabel = labels?.get(leadId) ?? entry.pendingCreateName;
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
                        ? key === sendingKey
                            ? this.labels.sending
                            : this.labels.pending
                        : this.labels.not_sent,
                    leadLabel,
                    reasonText:
                        state === "blocked"
                            ? formatBlockedReason(
                                  crmOfflineReviewActions[
                                      entry.dependencyAction ?? blockedBy ?? "create"
                                  ]
                              )
                            : reason && getCrmOfflineReason(reason),
                    inputLines: canDiscard(entry) ? getInputLines(input) : [],
                    canOpen: pending && Boolean(labels?.has(leadId)),
                    canRetry: canRetry(entry),
                    canDiscard: canDiscard(entry),
                };
            }),
        };
    });

    focusPageHeading() {
        const heading = this.pageHeading();
        heading.setAttribute("data-review-parking-focus", "");
        heading.focus();
        heading.removeAttribute("data-review-parking-focus");
    }

    previousPage() {
        if (this.snapshot().previous) {
            this.focusPageHeading();
            this.cursors.set(this.cursors().slice(0, -1));
        }
    }

    nextPage() {
        const next = this.snapshot().next;
        if (next) {
            this.focusPageHeading();
            this.cursors.set([...this.cursors(), next]);
        }
    }

    clearActionFocus() {
        this.actionFocus = null;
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

    async _runAction(key, button, permission, execute, error, closeOnSuccess = false) {
        const scope = this.actionScope();
        const current = this.rowActions().get(key);
        const allowed = () => {
            const entry = this.env.crmOffline.getReviewEntry(key);
            return entry && permission(entry);
        };
        if (!scope.length || (current?.scope === scope && current.busy) || !allowed()) {
            return;
        }
        if (button.ownerDocument.activeElement === button) {
            const { scope: leadScope, after: cursor } = this.pageRequest();
            this.focusPageHeading();
            this.actionFocus = {
                key,
                action: button.dataset.reviewAction,
                scope,
                leadScope,
                cursor,
            };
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

    open(key, button) {
        return this._runAction(
            key,
            button,
            (entry) =>
                entry.state === "pending" &&
                this.review().entries.some((row) => row.key === entry.key && row.canOpen),
            () => this.env.crmOffline.openReviewLead(key),
            this.labels.open_failed,
            true
        );
    }

    tryAgain(key, button) {
        return this._runAction(
            key,
            button,
            canRetry,
            async () => !(await this.env.crmOffline.tryAgain(key)).refused,
            this.labels.retry_failed
        );
    }

    discard(key, button) {
        return this._runAction(
            key,
            button,
            canDiscard,
            () => this.env.crmOffline.discard(key),
            this.labels.discard_failed
        );
    }
}
