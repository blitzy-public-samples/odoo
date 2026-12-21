import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { x2ManyCommands } from "@web/core/orm_plugin";

export const CRM_OFFLINE_HANDLER = "crm";

const LEAD = "crm.lead";
const ACTIVITY = "mail.activity";
const CALL_KW_METHODS = new Set([
    "web_save",
    "web_save_multi",
    "web_unlink",
    "action_archive",
    "action_unarchive",
]);
const BUTTON_METHODS = new Set(["action_set_won_rainbowman", "action_restore"]);
export const SAVE_METHODS = new Set(["web_save", "web_save_multi"]);
const LEAD_FIELDS = new Set([
    "stage_id",
    "user_id",
    "tag_ids",
    "email_from",
    "phone",
    "priority",
    "name",
    "expected_revenue",
]);
const PARTNER_FIELDS = { email_from: "partner_email", phone: "partner_phone" };
const ACTIONS = {
    web_unlink: "delete",
    action_archive: "archive",
    action_unarchive: "unarchive",
    action_set_won_rainbowman: "won",
    action_restore: "restore",
    action_set_lost: "lost",
    message_post: "note",
    action_feedback: "activity_done",
};
const GUARD = "odoo.addons.crm.controllers.offline.";
const GUARD_REFUSALS = new Set([
    "state",
    "onchange",
    "unsafe",
    "mismatch",
    "invalid",
    "unsupported",
]);

function matches({ kind, params, activityThread }) {
    if (kind === "lost") {
        return Boolean(params.lead_ids?.length);
    }
    if (kind === "message_post") {
        return (
            params.thread_model === LEAD &&
            params.post_data?.subtype_xmlid === "mail.mt_note" &&
            (params.post_data.message_type ?? "comment") === "comment"
        );
    }
    if (kind === "call_button") {
        return params.model === LEAD && BUTTON_METHODS.has(params.method);
    }
    return (
        kind === "call_kw" &&
        ((params.model === LEAD && CALL_KW_METHODS.has(params.method)) ||
            (params.model === ACTIVITY &&
                params.method === "action_feedback" &&
                activityThread?.model === LEAD &&
                Number.isInteger(activityThread.id) &&
                activityThread.id > 0))
    );
}

function augmentedExpect({ forcedFields, shown }, values) {
    const expect = {};
    for (const [field, partnerField] of Object.entries(PARTNER_FIELDS)) {
        if (forcedFields.includes(field) && Object.hasOwn(values, field)) {
            expect[field] = shown[field] ?? values[field];
            if (Object.hasOwn(shown, partnerField)) {
                expect[partnerField] = shown[partnerField] === false ? "" : shown[partnerField];
            }
        }
    }
    if (Object.keys(expect).length) {
        // The guard drops a forced value when its partner comparison is missing.
        return { ...expect, partner_id: shown.partner_id };
    }
}

function isStageMove(values) {
    return Object.keys(values).length === 1 && Object.hasOwn(values, "stage_id");
}

function prepare(op) {
    if (!matches(op)) {
        return;
    }
    const { kind, params, dependency, augmentation, activityThread } = op;
    if (kind === "lost") {
        const { lead_ids, lost_reason_id, lost_feedback, context } = params;
        return {
            kind,
            request: {
                url: "/crm/offline/lost",
                params: {
                    lead_ids: [...lead_ids].sort((a, b) => a - b),
                    lost_reason_id,
                    lost_feedback,
                    context,
                },
            },
        };
    }
    if (kind === "message_post") {
        return { kind, request: { url: "/crm/offline/message_post", params } };
    }
    const { model, method, args, kwargs } = params;
    const save = model === LEAD && method === "web_save";
    const ids = args[0];
    if (
        dependency &&
        !(
            save &&
            ids.length === 1 &&
            ids[0] === dependency &&
            isStageMove(args[1]) &&
            !kwargs.next_id
        )
    ) {
        return;
    }
    const creates = save && !ids.length;
    const expect =
        save && ids.length === 1 && augmentation && augmentedExpect(augmentation, args[1]);
    return {
        kind,
        request: {
            url: `/crm/offline/${kind}/${model}/${method}`,
            params: { model, method, args, kwargs },
        },
        ...(creates && { creates }),
        ...(dependency && { dependency }),
        ...(expect && { expect }),
        ...(model === ACTIVITY && { activityLeadId: activityThread.id }),
    };
}

export const getCrmLeadSaveEdits = function* ({ request: { params }, expect }, includesLead) {
    if (params.model !== LEAD || !SAVE_METHODS.has(params.method)) {
        return;
    }
    const [ids, values] = params.args;
    for (const [index, id] of ids.entries()) {
        if (includesLead(id)) {
            const patch = params.method === "web_save" ? values : values[index];
            yield [id, Object.fromEntries(
                Object.entries(patch).filter(([field]) => !Object.hasOwn(expect ?? {}, field))
            )];
        }
    }
};

export async function readCrmSaveChoices(offline, patches, primed) {
    const stages = new Set();
    const users = new Set();
    const tags = new Set();
    for (const { stage_id, user_id, tag_ids } of patches) {
        if (primed && stage_id) {
            stages.add(stage_id);
        }
        if (user_id) {
            users.add(user_id);
        }
        for (const [command, id] of tag_ids ?? []) {
            if (command === x2ManyCommands.LINK) {
                tags.add(id);
            }
        }
    }
    const read = async (model, ids, saved = []) => {
        const records = ids.size ? await offline.readMany2XRecords(model, [...ids]) : [];
        return new Map([...saved, ...(records ?? [])].map((record) => [record.id, record]));
    };
    const [stage_id, user_id, tag_ids] = await Promise.all([
        read("crm.stage", stages, primed?.stages),
        read("res.users", users, primed?.salespeople),
        read("crm.tag", tags),
    ]);
    return { stage_id, user_id, tag_ids };
}

function relatedValue(id, saved, spec) {
    if (!spec) {
        return saved ?? { id };
    }
    if (!spec.fields) {
        return id;
    }
    const fields = Object.keys(spec.fields).filter((field) => field !== "id");
    if (fields.every((field) => saved?.[field] !== undefined)) {
        return { id, ...Object.fromEntries(fields.map((field) => [field, saved[field]])) };
    }
}

function projectTags(previous, commands, choices, spec) {
    const original = new Map(previous.map((tag) => [tag.id ?? tag, tag]));
    const tags = new Map(original);
    for (const [command, id] of commands) {
        if (command === x2ManyCommands.LINK) {
            tags.set(id, original.get(id) ?? choices.get(id));
        } else {
            tags.delete(id);
        }
    }
    if (spec?.limit != null && Math.max(previous.length, tags.size) > spec.limit) {
        return;
    }
    const ids = spec?.order ? [...original.keys()].filter((id) => tags.has(id)) : [...tags.keys()];
    if (ids.length !== tags.size) {
        return;
    }
    const values = ids.map((id) => original.has(id) ? original.get(id) : relatedValue(id, tags.get(id), spec));
    if (!values.includes(undefined)) {
        return values;
    }
}

export function projectCrmSaveValues(data, patch, choices, specification) {
    const values = {};
    for (const [field, value] of Object.entries(patch)) {
        if (specification && !Object.hasOwn(specification, field)) {
            continue;
        }
        const spec = specification?.[field];
        let projected = value;
        if (field === "tag_ids" && (specification || data.tag_ids)) {
            if (data.tag_ids) {
                projected = projectTags(data.tag_ids, value, choices.tag_ids, spec);
            } else {
                continue;
            }
        } else if (value && (field === "stage_id" || field === "user_id")) {
            const previous = data[field];
            projected = relatedValue(value, previous?.id === value ? previous : choices[field].get(value), spec);
        }
        if (projected !== undefined) {
            values[field] = projected;
        }
    }
    return values;
}

function operationPath({ kind, request: { params } }) {
    if (kind === "lost") {
        return `${LEAD}.action_set_lost`;
    }
    if (kind === "message_post") {
        return `${LEAD}.message_post`;
    }
    return `${params.model}.${params.method}`;
}

function areSupportedValues(values) {
    return (
        Object.keys(values).every((field) => LEAD_FIELDS.has(field)) &&
        (!Object.hasOwn(values, "tag_ids") ||
            (Array.isArray(values.tag_ids) &&
                values.tag_ids.every(
                    (command) =>
                        command?.[0] === x2ManyCommands.LINK ||
                        command?.[0] === x2ManyCommands.UNLINK
                )))
    );
}

function checkEligibility(value, assurance, intake) {
    if (!assurance?.ready) {
        return getCrmOfflineReason("not_ready");
    }
    if (assurance.unsafe_paths?.includes(operationPath(value))) {
        return getCrmOfflineReason("unsafe");
    }
    const {
        kind,
        request: { params },
    } = value;
    const payload = kind === "message_post" ? params.post_data : params.kwargs;
    if (
        intake === "offline" &&
        (payload?.attachment_ids?.length || payload?.attachment_tokens?.length)
    ) {
        return getCrmOfflineReason("needs_connection");
    }
    if (kind === "call_kw" && SAVE_METHODS.has(params.method)) {
        const [ids, data] = params.args;
        const values = params.method === "web_save" ? [data] : data;
        const stageOnly = ids.length > 1 || params.method === "web_save_multi";
        if (values.some((vals) => (stageOnly ? !isStageMove(vals) : !areSupportedValues(vals)))) {
            return getCrmOfflineReason("field_unavailable");
        }
        if (
            intake === "offline" &&
            assurance.onchange_fields?.some((field) =>
                values.some((vals) => Object.hasOwn(vals, field))
            )
        ) {
            return getCrmOfflineReason("onchange");
        }
    }
}

function rewriteDependency(value, createKey, realId) {
    const { request } = value;
    const { params } = request;
    const [ids, ...args] = params.args;
    return {
        ...value,
        request: {
            ...request,
            params: {
                ...params,
                args: [ids.map((id) => (id === createKey ? realId : id)), ...args],
            },
        },
    };
}

function classifyError(entry, error) {
    const code = error.data?.arguments?.[0];
    switch (error.exceptionName) {
        case `${GUARD}OfflineGuardUnavailable`:
            return { state: "unavailable", reason: code === "changed" ? "changed" : "not_ready" };
        case `${GUARD}OfflineOwnerMismatch`:
            return { state: "paused", reason: "owner_mismatch" };
        case `${GUARD}OfflineOperationRefused`:
            return code === "stale"
                ? { state: "retired", reason: "stale" }
                : { state: "rejected", reason: GUARD_REFUSALS.has(code) ? code : "server_error" };
        case "odoo.exceptions.MissingError":
        case "odoo.exceptions.AccessError":
            return {
                state: "rejected",
                reason:
                    entry.value.request.params.model === ACTIVITY
                        ? "activity_unavailable"
                        : "lead_unavailable",
                businessError: error,
            };
        case "werkzeug.exceptions.NotFound":
            return {
                state: "rejected",
                reason: entry.value.kind === "message_post" ? "lead_unavailable" : "server_error",
            };
        case "odoo.exceptions.UserError":
        case "odoo.exceptions.ValidationError":
            return { state: "rejected", reason: "refused", businessError: error };
        default:
            return { state: "rejected", reason: "server_error" };
    }
}

function classify({ entry, error, result }) {
    if (error) {
        return classifyError(entry, error);
    }
    const { params } = entry.value.request;
    const receipt = result?.offline_applied;
    if (receipt) {
        const resId = entry.creates ? receipt.res_ids?.[LEAD]?.[0] : undefined;
        return receipt.withheld || (entry.creates && !resId)
            ? { state: "retired", withheld: true }
            : { state: "retired", ...(resId && { resId }) };
    }
    if (params.model === ACTIVITY && result === false) {
        return { state: "rejected", reason: "activity_already_done" };
    }
    // A save-and-next result identifies the next lead, not the one just created.
    const resId = entry.creates && !params.kwargs.next_id ? result?.[0]?.id : undefined;
    return { state: "retired", ...(resId && { resId }) };
}

function describe({ creates, state, time, reason, value }) {
    const {
        kind,
        request: { params },
    } = value;
    const { method, args, kwargs } = params;
    const ids =
        params.lead_ids ??
        (kind === "message_post"
            ? [params.thread_id]
            : params.model === ACTIVITY
            ? [value.activityLeadId]
            : args[0]);
    let action = ACTIONS[method];
    let input;
    if (kind === "lost") {
        action = "lost";
        input = { lost_reason_id: params.lost_reason_id, lost_feedback: params.lost_feedback };
    } else if (kind === "message_post") {
        action = "note";
        input = { body: params.post_data.body };
    } else if (method === "action_feedback") {
        input = { feedback: kwargs.feedback };
    } else if (SAVE_METHODS.has(method)) {
        const values = method === "web_save" ? [args[1]] : args[1];
        action = creates ? "create" : values.every(isStageMove) ? "move" : "edit";
        input = {
            values: values.map((vals) =>
                Object.fromEntries(
                    Object.entries(vals).filter(
                        ([field]) => !Object.hasOwn(value.expect ?? {}, field)
                    )
                )
            ),
        };
    }
    const leadId =
        state === "pending" && ids.length === 1 && typeof ids[0] === "number" ? ids[0] : undefined;
    return { action, time, state, reason, leadId, input };
}

export const crmOfflineOperations = {
    legacyExcludedModels: [LEAD],
    matches,
    prepare,
    checkEligibility,
    rewriteDependency,
    classify,
    describe,
    reason: (code) => getCrmOfflineReason(code === "not_ready" ? "guard_unavailable" : code),
};
