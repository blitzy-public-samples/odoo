import { formatDate, formatDateTime, today } from "@web/core/l10n/dates";
import { _t } from "@web/core/l10n/translation";
import { formatList } from "@web/core/l10n/utils";
import { x2ManyCommands } from "@web/core/orm_plugin";
import { CRM_OFFLINE_ACTIONS as A } from "./crm_offline_capabilities";

const { DateTime, Settings } = luxon;
const connectedOnly = _t("This change has to be made while connected.");
const serverError = _t("The server could not process this change.");
const guardUnavailable = _t(
    "The server can't receive offline changes yet. They will be sent when it can."
);

export const crmOfflineReasons = Object.freeze({
    insecure_context: _t("Offline mode needs a secure (https) connection."),
    durability: _t("This browser can't save offline changes reliably."),
    storage_unavailable: _t("This device can't save offline changes."),
    storage_failed: _t("This change could not be saved on this device. It was not sent."),
    key_unavailable: _t("Sign in while connected before saving offline changes."),
    not_ready: _t("The server can't receive offline changes yet."),
    guard_unavailable: guardUnavailable,
    changed: guardUnavailable,
    connection_lost: _t("Waiting for the connection."),
    scope_unverified: _t("Odoo couldn't check your saved CRM data. Reopen CRM online."),
    scope_refresh_failed: _t("Odoo couldn't refresh all your saved CRM data."),
    unprotected_write: _t(
        "The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online."
    ),
    session_expired: _t("Sign in again to send your changes."),
    owner_ended: _t("Sign in again to send your changes"),
    check_identity: _t("Confirm your identity to send your changes."),
    owner_mismatch: _t("Sign in as yourself to send these changes."),
    lead_unavailable: _t("This lead is no longer available to you."),
    activity_unavailable: _t("This activity is no longer available to you."),
    activity_already_done: _t("This activity was already marked done. Your note was not added."),
    refused: _t("Odoo refused this change. Open the lead when you're connected to see why."),
    state: _t("This lead has changed, so this action no longer applies."),
    onchange: connectedOnly,
    unsafe: connectedOnly,
    mismatch: _t("This change could not be matched with the one already recorded."),
    invalid: serverError,
    unsupported: serverError,
    server_error: serverError,
    create_withheld: _t("The new opportunity is no longer available to you."),
    retry_at_tail: _t("Sends after your later changes."),
    retry_failed: _t("This change still could not be sent."),
    open_failed: _t("This lead could not be opened."),
    discard_failed: _t("This change could not be discarded."),
    pending: _t("Waiting to send"),
    sending: _t("Sending"),
    not_sent: _t("Not sent"),
    pending_state_action: _t("A change to this lead is waiting to be sent"),
    pending_create: _t("Available after this opportunity is sent."),
    missing_pipeline: _t("This pipeline isn't saved on this device."),
    pipeline_loading: _t("Loading pipeline results..."),
    pipeline_access_denied: _t("You don't have permission to view these pipeline results."),
    missing_lead: _t("This lead isn't saved on this device."),
    missing_history: _t("History isn't saved on this device."),
    history_gap: _t("Older messages aren't saved on this device."),
    held_read: _t("This needs the connection."),
    unsaved_page: _t("That page isn't saved on this device."),
    evicted: _t("Some older leads were removed from this device to free space"),
    persistence_not_granted: _t(
        "This browser may clear saved changes if the device runs low on space."
    ),
    list_write: _t("Change this from the lead while you're offline."),
    needs_connection: _t("Needs a connection."),
    change_not_saved: _t("This change needs a connection. It was not saved."),
    field_unavailable: _t("This updates other information. Change it when connected."),
    search_unavailable: _t("Search needs a connection."),
    stage_group_required: _t("The board must be grouped by stage to move cards."),
    progress_filter: _t("Progress filter"),
    not_saved: _t("Not saved on this device."),
    not_available: _t("Not available offline."),
    review: _t("Review"),
    why_unavailable: _t("Why are some actions unavailable?"),
    try_again: _t("Try again"),
    open: _t("Open"),
    discard: _t("Discard"),
    close: _t("Close"),
    back: _t("Back"),
});

export function getCrmOfflineReason(reason) {
    return Object.hasOwn(crmOfflineReasons, reason) ? crmOfflineReasons[reason] : serverError;
}

function formatCount(count) {
    return new Intl.NumberFormat(Settings.defaultLocale ?? undefined, {
        numberingSystem: Settings.defaultNumberingSystem ?? undefined,
    }).format(count);
}

export function formatSavedAge(savedAt) {
    if (savedAt == null) {
        return "";
    }
    const saved = DateTime.fromMillis(savedAt);
    const time = saved.toFormat("HH:mm");
    if (saved.hasSame(today(), "day")) {
        return _t("Saved at %s", time);
    }
    return _t("Saved %(weekday)s %(time)s", {
        weekday: formatDate(saved, { format: "ccc" }),
        time,
    });
}

export const crmOfflineReviewActions = Object.freeze({
    create: _t("Create an opportunity"),
    edit: _t("Edit a lead"),
    move: _t("Move to another stage"),
    delete: _t("Delete a lead"),
    archive: _t("Archive a lead"),
    unarchive: _t("Unarchive a lead"),
    won: _t("Mark as won"),
    restore: _t("Restore a lead"),
    lost: _t("Mark as lost"),
    note: _t("Log a note"),
    activity_done: _t("Mark an activity done"),
});

const controlLabels = new Map([
    [A.SAVED_STATE, _t("Navigation")],
    [A.TEAM, _t("Sales Team")],
    [A.LEAD, _t("Open lead")],
    [A.PENDING_LEAD, _t("Pending opportunity")],
    [A.FORM_FIELD, _t("Edit fields")],
    [A.FORM_SAVE, _t("Save")],
    [A.STATUSBAR_STAGE, _t("Stage")],
    [A.STAGE_DRAG, _t("Move to another stage")],
    [A.KANBAN_PRIORITY, _t("Priority")],
    [A.KANBAN_SALESPERSON, _t("Salesperson")],
    [A.QUICK_CREATE, _t("Quick Create")],
    [A.WON, _t("Won")],
    [A.RESTORE, _t("Restore")],
    [A.LOST, _t("Lost")],
    [A.ARCHIVE, _t("Archive")],
    [A.UNARCHIVE, _t("Unarchive")],
    [A.DELETE, _t("Delete")],
    [A.NOTE, _t("Log note")],
    [A.ACTIVITY_DONE, _t("Mark Done")],
    [A.FORM_NEW, _t("New")],
    [A.LIST_WRITE, _t("Edit in list")],
    [A.SEARCH, _t("Search")],
    [A.LOAD_MORE, _t("Load more")],
    [A.PROGRESS_FILTER, crmOfflineReasons.progress_filter],
    [A.RELATED_CREATE, _t("Add linked records")],
    [A.UNAVAILABLE_VIEW, _t("Switch view")],
]);

export function formatControlReasonRow({ kind, label, reasons }) {
    return {
        kind,
        label: _t("%s:", label ?? controlLabels.get(kind) ?? _t("Other actions")),
        reasons: [...new Set(reasons.map((reason) => String(getCrmOfflineReason(reason))))],
    };
}

const reviewFieldLabels = {
    stage_id: _t("Stage"),
    user_id: _t("Salesperson"),
    tag_ids: _t("Tags"),
    email_from: _t("Email"),
    phone: _t("Phone"),
    priority: _t("Priority"),
    name: _t("Name"),
    expected_revenue: _t("Expected Revenue"),
    lost_reason_id: _t("Lost Reason"),
};

export function formatReviewField(field, value) {
    const label = Object.hasOwn(reviewFieldLabels, field) && reviewFieldLabels[field];
    if (!label) {
        return "";
    }
    if (value === false || value === "") {
        return _t("Cleared: %s", label);
    }
    if (field === "tag_ids") {
        const delta = value.map(([command, id]) =>
            command === x2ManyCommands.LINK
                ? _t("Add %s", formatCount(id))
                : _t("Remove %s", formatCount(id))
        );
        if (!delta.length) {
            return "";
        }
        value = formatList(delta);
    } else if (
        field === "user_id" ||
        field === "lost_reason_id" ||
        (field === "stage_id" && typeof value === "number")
    ) {
        value = formatCount(value);
    }
    return _t("%(field)s: %(value)s", { field: label, value });
}

export function formatSavedPipelineLabel(viewType, teamName) {
    return _t("%(view)s: %(team)s", {
        view: viewType === "kanban" ? _t("Pipeline") : _t("List"),
        team: teamName || _t("All Teams"),
    });
}

export function formatReviewTime(time) {
    return formatDateTime(time == null ? null : DateTime.fromMillis(time));
}

export function formatPendingFields(fieldLabels) {
    if (!fieldLabels.length) {
        return "";
    }
    const list = new Intl.ListFormat(Settings.defaultLocale ?? undefined, {
        type: "unit",
        style: "short",
    }).format(fieldLabels.map(String));
    return _t("Waiting to send: %s", list);
}

export function formatBlockedReason(actionLabel) {
    return _t("Waits for: %s", actionLabel);
}

export function formatUnsavedCount(count) {
    return count > 0 ? _t("%s more not saved on this device.", formatCount(count)) : "";
}

export function formatQueueStatus({
    pending = 0,
    rejected = 0,
    sending,
    paused,
    ownerActive = true,
}) {
    if (!ownerActive) {
        return [crmOfflineReasons.owner_ended];
    }
    if (paused === "check_identity" || paused === "owner_mismatch") {
        return [crmOfflineReasons[paused]];
    }
    if (paused) {
        return [crmOfflineReasons.session_expired];
    }
    const labels = [];
    if (sending) {
        labels.push(
            _t("Sending %(current)s of %(total)s", {
                current: formatCount(sending.current),
                total: formatCount(sending.total),
            })
        );
    } else if (pending > 0) {
        const count = formatCount(pending);
        labels.push(
            pending === 1
                ? _t("%s change waiting to send", count)
                : _t("%s changes waiting to send", count)
        );
    }
    if (rejected > 0) {
        const count = formatCount(rejected);
        labels.push(
            rejected === 1
                ? _t("%s change could not be sent", count)
                : _t("%s changes could not be sent", count)
        );
    }
    return labels;
}
