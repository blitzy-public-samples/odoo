import { x2ManyCommands } from "@web/core/orm_plugin";
import { user } from "@web/core/user";

export const CRM_OFFLINE_STATUS = Object.freeze({
    ONLINE: "online",
    SUPPORTED_READ: "supported_read",
    PROTECTED_WRITE: "protected_write",
    LOCAL: "local",
    UNAVAILABLE: "unavailable",
    OMITTED: "omitted",
});

export const CRM_MENU_XML_ID = "crm.crm_menu_root";

export const CRM_OFFLINE_ACTIONS = Object.freeze({
    PIPELINE: "pipeline",
    LIST: "list",
    SAVED_STATE: "saved_state",
    TEAM: "team",
    LEAD: "lead",
    HISTORY: "history",
    ACTIVITIES: "activities",
    PENDING_LEAD: "pending_lead",
    FORM_FIELD: "form_field",
    FORM_SAVE: "form_save",
    FORM_CREATE: "form_create",
    STATUSBAR_STAGE: "statusbar_stage",
    KANBAN_PRIORITY: "kanban_priority",
    KANBAN_SALESPERSON: "kanban_salesperson",
    STAGE_DRAG: "stage_drag",
    STAGE_MOVE: "stage_move",
    QUICK_CREATE: "quick_create",
    PENDING_STAGE_MOVE: "pending_stage_move",
    WON: "won",
    RESTORE: "restore",
    LOST: "lost",
    ARCHIVE: "archive",
    UNARCHIVE: "unarchive",
    DELETE: "delete",
    NOTE: "note",
    ACTIVITY_DONE: "activity_done",
    RECOVERY: "recovery",
    FORM_NEW: "form_new",
    LIST_WRITE: "list_write",
    SEARCH: "search",
    LOAD_MORE: "load_more",
    PROGRESS_FILTER: "progress_filter",
    RELATED_CREATE: "related_create",
    CONNECTION_ACTION: "connection_action",
    UNAVAILABLE_VIEW: "unavailable_view",
    RAINBOWMAN: "rainbowman",
    IMAGE: "image",
});

const A = CRM_OFFLINE_ACTIONS;
const S = CRM_OFFLINE_STATUS;
const savedReads = new Set([
    A.PIPELINE,
    A.LIST,
    A.SAVED_STATE,
    A.TEAM,
    A.LEAD,
    A.HISTORY,
    A.ACTIVITIES,
]);
const decorations = new Set([A.RAINBOWMAN, A.IMAGE]);
const refusalReasons = new Map([
    [A.FORM_NEW, "needs_connection"],
    [A.LIST_WRITE, "list_write"],
    [A.SEARCH, "search_unavailable"],
    [A.LOAD_MORE, "not_saved"],
    [A.PROGRESS_FILTER, "search_unavailable"],
    [A.RELATED_CREATE, "field_unavailable"],
    [A.CONNECTION_ACTION, "needs_connection"],
]);

const fieldRules = new Map([
    ["stage_id", { type: "many2one", requires: "stagesSaved" }],
    ["user_id", { type: "many2one", requires: "salespeopleSaved" }],
    ["tag_ids", { type: "many2many", requires: "tagsSaved" }],
    ["email_from", { type: "char", quickCreate: true }],
    ["phone", { type: "char", quickCreate: true }],
    ["priority", { type: "selection", quickCreate: true }],
    ["name", { type: "char", quickCreate: true }],
    ["expected_revenue", { type: "monetary", quickCreate: true }],
]);
export const CRM_OFFLINE_FIELDS = Object.freeze([...fieldRules.keys()]);

const leadSave = { path: "crm.lead.web_save", record: true };
const stageDrag = { path: leadSave.path, field: "stage_id", stageGroup: true };
const stageMove = { ...stageDrag, requires: ["recordsLoaded", "targetStageSaved"] };
const writes = new Map([
    [A.FORM_FIELD, leadSave],
    [A.FORM_SAVE, leadSave],
    [A.FORM_CREATE, { path: leadSave.path }],
    [A.STATUSBAR_STAGE, { ...leadSave, field: "stage_id" }],
    [A.KANBAN_PRIORITY, { ...leadSave, field: "priority" }],
    [A.KANBAN_SALESPERSON, { ...leadSave, field: "user_id", requires: ["salespeopleSaved"] }],
    [A.STAGE_DRAG, stageDrag],
    [A.STAGE_MOVE, stageMove],
    [A.QUICK_CREATE, { path: leadSave.path, requires: ["quickCreateViewSaved", "columnSaved"] }],
    [A.PENDING_STAGE_MOVE, stageMove],
    [A.WON, { path: "crm.lead.action_set_won_rainbowman", record: true }],
    [A.RESTORE, { path: "crm.lead.action_restore", record: true }],
    [A.LOST, { path: "crm.lead.action_set_lost", record: true, requires: ["lostReasonsSaved"] }],
    [A.ARCHIVE, { path: "crm.lead.action_archive", record: true }],
    [A.UNARCHIVE, { path: "crm.lead.action_unarchive", record: true }],
    [A.DELETE, { path: "crm.lead.web_unlink", record: true }],
    [A.NOTE, { path: "crm.lead.message_post", requires: ["threadSaved"], textOnly: true }],
    [
        A.ACTIVITY_DONE,
        { path: "mail.activity.action_feedback", requires: ["activitySaved"], textOnly: true },
    ],
]);

function decision(status, reason = null) {
    return { status, reason };
}

function scopeRefusal({ secureContext, ownerActive }) {
    if (!secureContext) {
        return "insecure_context";
    }
    return ownerActive ? null : "key_unavailable";
}

function storageRefusal({ storageAvailable, strictDurability }) {
    if (!storageAvailable) {
        return "storage_unavailable";
    }
    return strictDurability ? null : "durability";
}

export function getCrmUnsafePathRefusal(
    readiness,
    path,
    { creates, values = {}, field, hasAttachments } = {}
) {
    const blocked = readiness.unsafe_paths;
    if (blocked?.includes(path)) {
        return "unsafe";
    }
    if (!blocked || path !== leadSave.path) {
        return null;
    }
    const suffixes = creates ? ["create"] : Object.keys(values).map((name) => `field:${name}`);
    if (!creates && field) {
        suffixes.push(`field:${field}`);
    }
    if (values.user_id && values.user_id !== user.userId) {
        suffixes.push("other_assignee");
    }
    if (hasAttachments) {
        suffixes.push("pending_attachments");
    }
    const isBlocked = (suffix) => blocked.includes(`${path}:${suffix}`);
    if (
        suffixes.some(isBlocked) ||
        (suffixes.some((suffix) => isBlocked(`notifies:${suffix}`)) &&
            suffixes.some((suffix) => isBlocked(`enables_push:${suffix}`)))
    ) {
        return "unsafe";
    }
    return null;
}

function previewAssuranceRefusal({ keyAvailable, readiness, registryHash }, path, intent) {
    if (
        !readiness?.ready ||
        readiness.v !== 1 ||
        !registryHash ||
        readiness.registry_hash !== registryHash ||
        !Array.isArray(readiness.unsafe_paths) ||
        !Array.isArray(readiness.onchange_fields)
    ) {
        return "not_ready";
    }
    if (!keyAvailable) {
        return "key_unavailable";
    }
    return getCrmUnsafePathRefusal(readiness, path, intent);
}

function isTagDelta(command) {
    if (!Array.isArray(command) || command.length < 2 || command.length > 3) {
        return false;
    }
    const [code, id, unused] = command;
    return (
        (code === x2ManyCommands.LINK || code === x2ManyCommands.UNLINK) &&
        Number.isInteger(id) &&
        id > 0 &&
        id <= 2147483647 &&
        (command.length === 2 || unused === false || unused === 0)
    );
}

function fieldRefusal(name, context, { type, value, checkValue, quickCreate } = {}) {
    const rule = fieldRules.get(name);
    if (!rule || type !== rule.type || (quickCreate && !rule.quickCreate)) {
        return "field_unavailable";
    }
    if (checkValue && name === "tag_ids" && !(Array.isArray(value) && value.every(isTagDelta))) {
        return "field_unavailable";
    }
    if (context.degraded !== false) {
        if (context.readiness.onchange_fields?.includes(name)) {
            return "onchange";
        }
        if (context.checkChoices !== false && rule.requires && !context[rule.requires]) {
            return "not_saved";
        }
    }
    return null;
}

export function getCrmSaveValuesRefusal(values, context, { quickCreate, stageOnly } = {}) {
    if (stageOnly && !(Object.keys(values).length === 1 && Object.hasOwn(values, "stage_id"))) {
        return "field_unavailable";
    }
    for (const [name, value] of Object.entries(values)) {
        const reason = fieldRefusal(name, context, {
            type: context.fieldTypes?.[name] ?? fieldRules.get(name)?.type,
            value,
            checkValue: true,
            quickCreate: quickCreate && context.degraded !== false,
        });
        if (reason) {
            return reason;
        }
    }
    return null;
}

function stateAllows(action, record) {
    const { active, type, won_status } = record ?? {};
    switch (action) {
        case A.WON:
        case A.STATUSBAR_STAGE:
            return (
                active === true &&
                type === "opportunity" &&
                (won_status === "pending" || won_status === (action === A.WON ? "lost" : "won"))
            );
        case A.RESTORE:
            return won_status === "lost";
        case A.LOST:
            return active === true && won_status === "pending";
        case A.ARCHIVE:
            return active === true;
        case A.UNARCHIVE:
            return active === false;
        default:
            return true;
    }
}

function actionRefusal(action, rule, context, hasAttachments) {
    const { canWrite, recordKnown, record, groupBy } = context;
    if (action === A.FORM_CREATE && context.degraded !== false) {
        return "needs_connection";
    }
    if (!canWrite || (rule.record && !recordKnown) || !stateAllows(action, record)) {
        return "not_available";
    }
    if (rule.stageGroup && context.degraded !== false && groupBy !== "stage_id") {
        return "not_available";
    }
    if (rule.textOnly && context.degraded !== false && hasAttachments) {
        return "needs_connection";
    }
    if (context.degraded !== false && rule.requires?.some((fact) => !context[fact])) {
        return "not_saved";
    }
    return null;
}

function previewFieldRefusal(action, rule, context) {
    if (action === A.FORM_FIELD) {
        return context.fieldReadonly || context.createsRelated
            ? "field_unavailable"
            : fieldRefusal(context.fieldName, context, {
                  type: context.fieldType,
                  value: context.tagCommands,
                  checkValue: context.tagCommands !== undefined,
              });
    }
    if (rule.field) {
        return fieldRefusal(rule.field, context, { type: fieldRules.get(rule.field).type });
    }
    return null;
}

function previewWriteRefusal(action, rule, context) {
    const path = action === A.STAGE_MOVE && context.multi ? "crm.lead.web_save_multi" : rule.path;
    const intent = {
        creates: action === A.FORM_CREATE || action === A.QUICK_CREATE,
        field: action === A.FORM_FIELD ? context.fieldName : rule.field,
        values: context.values,
        hasAttachments: context.hasAttachments,
    };
    return (
        scopeRefusal(context) ||
        storageRefusal(context) ||
        previewAssuranceRefusal(context, path, intent) ||
        actionRefusal(action, rule, context, context.hasAttachments) ||
        previewFieldRefusal(action, rule, context) ||
        getCrmSaveValuesRefusal(context.values ?? {}, context, {
            quickCreate: action === A.QUICK_CREATE,
        })
    );
}

function routeWriteRefusal(action, rule, context) {
    return scopeRefusal(context) || storageRefusal(context) || actionRefusal(action, rule, context);
}

function decideCapability(action, context, refuseWrite) {
    const rule = writes.get(action);
    const dependentMove = action === A.PENDING_STAGE_MOVE;
    const pendingRead = action === A.PENDING_LEAD;
    const online = context.degraded === false && !dependentMove && !pendingRead;
    if (rule && context.pendingStateAction) {
        return decision(S.UNAVAILABLE, scopeRefusal(context) ?? "pending_state_action");
    }
    if ((rule || savedReads.has(action)) && context.pendingCreate && !dependentMove) {
        return decision(S.UNAVAILABLE, scopeRefusal(context) ?? "pending_create");
    }
    if (online && (!rule || !context.protectOnline)) {
        return decision(S.ONLINE);
    }
    if (decorations.has(action)) {
        return decision(S.OMITTED);
    }
    if (action === A.RECOVERY) {
        return decision(S.LOCAL);
    }
    if (pendingRead || savedReads.has(action)) {
        const reason =
            scopeRefusal(context) ||
            (!(context.saved && (!pendingRead || context.pendingCreate)) && "not_saved");
        return reason ? decision(S.UNAVAILABLE, reason) : decision(S.SUPPORTED_READ);
    }
    if (!rule) {
        return decision(S.UNAVAILABLE, refusalReasons.get(action) ?? "not_available");
    }
    if (
        dependentMove &&
        (!context.pendingCreate || (context.degraded === false && !context.protectOnline))
    ) {
        return decision(S.UNAVAILABLE, "pending_create");
    }
    const reason = refuseWrite(
        action,
        rule,
        dependentMove ? { ...context, degraded: true } : context
    );
    if (reason) {
        return online ? decision(S.ONLINE) : decision(S.UNAVAILABLE, reason);
    }
    return decision(action === A.STAGE_DRAG ? S.LOCAL : S.PROTECTED_WRITE);
}

/** Saved facts must come from the active owner's authorized view and company scope. */
export function getCrmOfflineCapability(action, context = {}) {
    return decideCapability(action, context, previewWriteRefusal);
}

export function getCrmOfflineWriteRoute(action, context) {
    return decideCapability(action, context, routeWriteRefusal);
}

export function getCrmOfflineFieldDecision(name, context = {}) {
    return getCrmOfflineCapability(A.FORM_FIELD, { ...context, fieldName: name });
}
