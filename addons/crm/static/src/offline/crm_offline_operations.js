import {
    getCrmSaveValuesRefusal,
    getCrmUnsafePathRefusal,
} from "@crm/offline/crm_offline_capabilities";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { x2ManyCommands } from "@web/core/orm_plugin";
import { user } from "@web/core/user";
import { isObject } from "@web/core/utils/objects";

export const CRM_OFFLINE_HANDLER = "crm";

const LEAD = "crm.lead";
const ACTIVITY = "mail.activity";
const MESSAGE = "mail.message";
const CALL_KW_METHODS = new Set([
    "web_save",
    "web_save_multi",
    "web_unlink",
    "action_archive",
    "action_unarchive",
]);
const BUTTON_METHODS = new Set(["action_set_won_rainbowman", "action_restore"]);
const LEAD_STATE_METHODS = new Set([
    ...BUTTON_METHODS,
    "web_unlink",
    "action_archive",
    "action_unarchive",
]);
export const SAVE_METHODS = new Set(["web_save", "web_save_multi"]);
const PARTNER_FIELDS = { email_from: "partner_email", phone: "partner_phone" };
const NOTE_ONLINE_ONLY = [
    "attachment_ids",
    "attachment_tokens",
    "partner_ids",
    "partner_cc_ids",
    "partner_emails",
    "partner_cc_emails",
    "role_ids",
];
const INLINE_NOTE_IMAGE = /data:image\/[a-z]+;base64,[a-z0-9+/\n]{3,}=*\n*['"]/i;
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
const RETRYABLE_GUARD_REFUSALS = new Set(["state", "onchange", "unsafe"]);
const NONRETRYABLE_GUARD_REFUSALS = new Set(["mismatch", "invalid", "unsupported"]);
const SETTLED_POLICY_REFUSALS = new Set(["invalid", "unsupported", "onchange", "unsafe"]);
const BUSINESS_REFUSALS = new Set([
    "AccessDenied",
    "AccessError",
    "LockError",
    "MissingError",
    "NotFound",
    "RedirectWarning",
    "UserError",
    "ValidationError",
]);
const PENDING = { state: "pending", reason: "server_error" };

export function buildCrmLostOperation({ leadIds, reasonId, feedback, context, offline = false }) {
    if (offline) {
        context = {
            ...context,
            active_model: LEAD,
            active_id: leadIds[0],
            active_ids: leadIds,
            default_lead_ids: leadIds,
        };
    }
    return {
        kind: "lost",
        params: {
            lead_ids: leadIds,
            lost_reason_id: reasonId || false,
            lost_feedback: String(feedback || "") || false,
            context,
        },
    };
}

export function buildCrmPendingStageOperation({
    placeholder,
    stageId,
    stageLabel,
    context,
    specification,
}) {
    return {
        kind: "call_kw",
        dependency: placeholder,
        stageLabel,
        params: {
            model: LEAD,
            method: "web_save",
            args: [[placeholder], { stage_id: stageId }],
            kwargs: { context: { ...user.context, ...context }, specification },
        },
    };
}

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
            const lead = shown[field] ?? values[field];
            const partner = shown[partnerField] === false ? "" : shown[partnerField];
            const comparable = typeof lead === "string" && lead.length <= 254;
            expect[field] = comparable ? lead : "";
            if (comparable && typeof partner === "string" && partner.length <= 254) {
                expect[partnerField] = partner;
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

function isDependentStageSave([ids, values], { next_id: nextId }, dependency) {
    return ids.length === 1 && ids[0] === dependency && isStageMove(values) && !nextId;
}

function prepare(op) {
    if (!matches(op)) {
        return;
    }
    const {
        kind,
        params,
        dependency,
        augmentation,
        activityThread,
        pendingStageId,
        stageComputes,
    } = op;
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
        return {
            kind,
            request: { url: "/crm/offline/message_post", params },
            ...(op.noteText !== undefined && { noteText: op.noteText }),
        };
    }
    const { model, method, args, kwargs } = params;
    const save = model === LEAD && method === "web_save";
    const [ids, values] = args;
    if (dependency && !(save && isDependentStageSave(args, kwargs, dependency))) {
        return;
    }
    const creates = save && !ids.length;
    const expect =
        save && ids.length === 1 && augmentation && augmentedExpect(augmentation, values);
    const computedScores =
        save &&
        ids.length === 1 &&
        isId(ids[0]) &&
        stageComputes?.length &&
        Object.hasOwn(values, "stage_id")
            ? ["automated_probability", "probability"].filter(
                  (field) => stageComputes.includes(field) && Object.hasOwn(values, field)
              )
            : [];
    const requestArgs = computedScores.length
        ? [
              ids,
              Object.fromEntries(
                  Object.entries(values).filter(([field]) => !computedScores.includes(field))
              ),
              ...args.slice(2),
          ]
        : args;
    return {
        kind,
        request: {
            url: `/crm/offline/${kind}/${model}/${method}`,
            params: { model, method, args: requestArgs, kwargs },
        },
        ...(creates && { creates, ...(pendingStageId && { pendingStageId }) }),
        ...(dependency && { dependency }),
        ...(dependency && op.stageLabel && { stageLabel: op.stageLabel }),
        ...(expect && { expect }),
        ...(computedScores.length && { stageComputes: computedScores }),
        ...(model === ACTIVITY && { activityLeadId: activityThread.id }),
    };
}

export const getCrmLeadSaveEdits = function* (value, includesLead) {
    const { params } = value.request;
    if (params.model !== LEAD || !SAVE_METHODS.has(params.method)) {
        return;
    }
    const [ids, values] = params.args;
    for (const [index, id] of ids.entries()) {
        if (includesLead(id)) {
            const patch = params.method === "web_save" ? values : values[index];
            yield [
                id,
                Object.fromEntries(
                    Object.entries(patch).filter(([field]) => isOperationField(value, field))
                ),
            ];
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
        return new Map(
            [...saved, ...(records ?? [])]
                .filter((record) => record.display_name !== undefined)
                .map((record) => [record.id, record])
        );
    };
    const [stage_id, user_id, tag_ids] = await Promise.all([
        read("crm.stage", stages, primed?.stages),
        read("res.users", users, primed?.salespeople),
        read("crm.tag", tags),
    ]);
    return { stage_id, user_id, tag_ids };
}

function relatedValue(id, saved, spec, optionalField) {
    if (!spec) {
        return saved ?? { id };
    }
    if (!spec.fields) {
        return id;
    }
    const fields = Object.keys(spec.fields).filter((field) => field !== "id");
    if (fields.every((field) => field === optionalField || saved?.[field] !== undefined)) {
        return {
            id,
            ...Object.fromEntries(
                fields
                    .filter((field) => saved?.[field] !== undefined)
                    .map((field) => [field, saved[field]])
            ),
        };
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
    const values = ids.map((id) =>
        original.has(id) ? original.get(id) : relatedValue(id, tags.get(id), spec, "color")
    );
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
            const saved = previous?.id === value ? previous : choices[field].get(value);
            projected = relatedValue(
                value,
                saved,
                spec,
                field === "user_id" ? "write_date" : undefined
            );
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

function validateIntake({ kind, request: { params } }) {
    if (
        kind === "call_kw" &&
        SAVE_METHODS.has(params.method) &&
        !isObject(params.kwargs?.specification)
    ) {
        return getCrmOfflineReason("unsupported");
    }
}

function hasOnlineOnlyNoteInput(postData) {
    return (
        INLINE_NOTE_IMAGE.test(postData.body ?? "") ||
        NOTE_ONLINE_ONLY.some((key) => {
            const values = postData[key] ?? [];
            return !Array.isArray(values) || values.length > 0;
        })
    );
}

function hasOnlineOnlyInput(kind, params) {
    if (kind === "lost") {
        return params.lead_ids.length !== 1;
    }
    if (kind === "message_post") {
        return hasOnlineOnlyNoteInput(params.post_data);
    }
    return Boolean(
        params.kwargs?.attachment_ids?.length || params.kwargs?.attachment_tokens?.length
    );
}

function checkEligibility(value, assurance, intake, policy) {
    const {
        kind,
        request: { params },
    } = value;
    const path = operationPath(value);
    const ids = params.args?.[0];
    const intent =
        path === "crm.lead.web_save"
            ? {
                  creates: !ids.length,
                  values: params.args[1],
                  hasAttachments:
                      ids.length <= 1 && params.kwargs.context?.pending_attachment_ids?.length,
              }
            : undefined;
    const intakeReason =
        policy?.keyAvailable === false
            ? "key_unavailable"
            : getCrmUnsafePathRefusal(assurance, path, intent);
    if (intakeReason) {
        return getCrmOfflineReason(intakeReason);
    }
    if (intake === "offline" && hasOnlineOnlyInput(kind, params)) {
        return getCrmOfflineReason("needs_connection");
    }
    if (kind === "call_kw" && SAVE_METHODS.has(params.method)) {
        const [ids, data] = params.args;
        const singleSave = params.method === "web_save";
        if (
            intake === "online" &&
            singleSave &&
            ids.length === 1 &&
            Object.hasOwn(data, "stage_id") &&
            assurance.onchange_fields?.includes("stage_id")
        ) {
            return getCrmOfflineReason(
                value.stageComputes?.length ? "field_unavailable" : "onchange"
            );
        }
        const values = singleSave ? [data] : data;
        const { quickCreate, ...choices } = policy ?? {};
        const context = {
            ...choices,
            readiness: assurance,
            degraded: intake === "offline",
            checkChoices: Boolean(policy),
        };
        const stageOnly = ids.length > 1 || !singleSave;
        for (const vals of values) {
            const reason = getCrmSaveValuesRefusal(vals, context, { quickCreate, stageOnly });
            if (reason) {
                return getCrmOfflineReason(reason);
            }
        }
    }
}

function pendingStateTargets({ kind, request: { params } }) {
    if (kind === "lost") {
        return params.lead_ids;
    }
    return params.model === LEAD && LEAD_STATE_METHODS.has(params.method) ? params.args[0] : [];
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

function businessFailureReason(entry, code, rejection) {
    const accessOrMissing =
        code === "MissingError" || code === "AccessError" || code === "AccessDenied";
    if (entry.creates && accessOrMissing) {
        return "server_error";
    }
    if (rejection === "business") {
        return "refused";
    }
    if (accessOrMissing) {
        return entry.value.request.params.model === ACTIVITY
            ? "activity_unavailable"
            : "lead_unavailable";
    }
    if (code === "NotFound") {
        return entry.value.kind === "message_post" ? "lead_unavailable" : "server_error";
    }
    return "refused";
}

function classifyError(entry, error) {
    const { arguments: args, context } = error.data ?? {};
    const argument = args?.[0];
    const proof = context?.offline_refusal;
    if (error.code !== (proof?.code === "NotFound" ? 404 : 0)) {
        return PENDING;
    }
    if (error.exceptionName === `${GUARD}OfflineGuardUnavailable`) {
        return { state: "unavailable", reason: argument === "changed" ? "changed" : "not_ready" };
    }
    if (error.exceptionName === `${GUARD}OfflineOwnerMismatch`) {
        return { state: "paused", reason: "owner_mismatch" };
    }
    const guardError = error.exceptionName === `${GUARD}OfflineOperationRefused`;
    if (
        !isObject(proof) ||
        Object.keys(proof).length !== 3 ||
        proof.key !== entry.key ||
        typeof proof.replay !== "boolean"
    ) {
        return guardError &&
            !proof &&
            !context?.crm_offline_settled &&
            !context?.crm_offline_rejection &&
            (argument === "onchange" || argument === "unsafe")
            ? { state: "unavailable", reason: argument }
            : PENDING;
    }
    const { code, replay } = proof;
    if (guardError || context.crm_offline_rejection === "guard") {
        if (argument !== code) {
            return PENDING;
        }
        if (code === "stale") {
            return { state: "retired", reason: "stale" };
        }
        if (context.crm_offline_settled === true) {
            return replay && !context.crm_offline_rejection && SETTLED_POLICY_REFUSALS.has(code)
                ? { state: "retired", reason: "policy_settled", withheld: true }
                : PENDING;
        }
        const retryable = RETRYABLE_GUARD_REFUSALS.has(code);
        return retryable || NONRETRYABLE_GUARD_REFUSALS.has(code)
            ? { state: "rejected", reason: code, retryable }
            : PENDING;
    }
    if (BUSINESS_REFUSALS.has(code)) {
        return {
            state: "rejected",
            reason: businessFailureReason(entry, code, context.crm_offline_rejection),
            retryable: true,
            ...(!replay && { businessError: error }),
        };
    }
    return PENDING;
}

function isId(id) {
    return Number.isInteger(id) && id > 0 && id <= 2147483647;
}

function hasReceiptShape(receipt) {
    return (
        isObject(receipt) &&
        Object.keys(receipt).length === 3 &&
        isObject(receipt.res_ids) &&
        Object.keys(receipt.res_ids).length === 1 &&
        typeof receipt.withheld === "boolean"
    );
}

function hasExpectedReceiptIds(ids, targets, count, withheld) {
    return (
        Array.isArray(ids) &&
        ids.every(isId) &&
        new Set(ids).size === ids.length &&
        (!targets || ids.every((id) => targets.includes(id))) &&
        !(withheld ? ids.length >= count : ids.length !== count)
    );
}

function classifyReceipt(entry, receipt) {
    const {
        kind,
        request: { params },
    } = entry.value;
    const returnsMessage = kind === "message_post" || params.model === ACTIVITY;
    const ids = receipt?.res_ids?.[returnsMessage ? MESSAGE : LEAD];
    const targets = !returnsMessage && !entry.creates && (params.lead_ids ?? params.args[0]);
    const count = targets ? targets.length : 1;
    if (
        !hasReceiptShape(receipt) ||
        !hasExpectedReceiptIds(ids, targets, count, receipt.withheld)
    ) {
        return PENDING;
    }
    return (entry.creates || kind === "message_post") && ids.length
        ? { state: "retired", resId: ids[0] }
        : { state: "retired", withheld: receipt.withheld };
}

function matchesSavedRecord(record, targets, index, fields) {
    return (
        isObject(record) &&
        isId(record.id) &&
        (!targets.length || record.id === targets[index]) &&
        fields.every((field) => Object.hasOwn(record, field))
    );
}

function classifySave(entry, result, resend) {
    const { args, kwargs } = entry.value.request.params;
    const nextId = !resend && kwargs.next_id;
    const targets = nextId ? [nextId] : args[0];
    const fields = resend ? [] : Object.keys(kwargs.specification ?? {});
    if (
        !Array.isArray(result) ||
        result.length !== (targets.length || 1) ||
        !result.every((record, index) => matchesSavedRecord(record, targets, index, fields))
    ) {
        return PENDING;
    }
    return entry.creates && !nextId
        ? { state: "retired", resId: result[0].id }
        : { state: "retired" };
}

function hasPostedMessage(rows, messageId, model, id) {
    return (
        Array.isArray(rows) &&
        rows.some((row) => row?.id === messageId && row.model === model && row.res_id === id)
    );
}

function isPostedNote(result, { thread_model, thread_id }) {
    const rows = result?.store_data?.[MESSAGE];
    return (
        isObject(result) &&
        isObject(result.store_data) &&
        isId(result.message_id) &&
        hasPostedMessage(rows, result.message_id, thread_model, thread_id)
    );
}

function classify({ entry, error, result, resend }) {
    if (!entry?.key) {
        return PENDING;
    }
    if (error) {
        return classifyError(entry, error);
    }
    if (isObject(result) && Object.hasOwn(result, "offline_applied")) {
        return Object.keys(result).length === 1
            ? classifyReceipt(entry, result.offline_applied)
            : PENDING;
    }
    const {
        kind,
        request: { params },
    } = entry.value;
    if (SAVE_METHODS.has(params.method)) {
        return classifySave(entry, result, resend);
    }
    if (params.model === ACTIVITY && result === false) {
        return { state: "rejected", reason: "activity_already_done", retryable: true };
    }
    if (kind === "message_post") {
        return isPostedNote(result, params)
            ? { state: "retired", resId: result.message_id }
            : PENDING;
    }
    const valid =
        kind === "lost" || params.method === "action_restore"
            ? result === false
            : params.method === "action_set_won_rainbowman"
            ? result === false ||
              (isObject(result) &&
                  result.effect?.type === "rainbow_man" &&
                  typeof result.effect.message === "string")
            : params.method === "web_unlink"
            ? result === true
            : params.model === ACTIVITY
            ? isId(result)
            : ["action_archive", "action_unarchive"].includes(params.method) && result === null;
    return valid ? { state: "retired" } : PENDING;
}

function retirementDetails({ value }, result) {
    if (value.kind !== "message_post") {
        return;
    }
    const receipt = result.offline_applied;
    const messageId = receipt ? receipt.res_ids[MESSAGE][0] : result.message_id;
    const { context, thread_id: leadId } = value.request.params;
    return { leadId, messageId, companies: context.allowed_company_ids };
}

export function getCrmOperationLeadIds({ kind, request: { params }, activityLeadId }) {
    return (
        params.lead_ids ??
        (kind === "message_post"
            ? [params.thread_id]
            : params.model === ACTIVITY
            ? [activityLeadId]
            : params.args[0])
    );
}

function operationAction(value, creates, values) {
    if (value.kind === "lost" || value.kind === "message_post") {
        return value.kind === "lost" ? "lost" : "note";
    }
    if (values) {
        return creates ? "create" : values.every(isStageMove) ? "move" : "edit";
    }
    return ACTIONS[value.request.params.method];
}

function operationValues({ method, args }) {
    return SAVE_METHODS.has(method) ? (method === "web_save" ? [args[1]] : args[1]) : undefined;
}

function project(value, creates) {
    const { params } = value.request;
    const context = params.kwargs?.context ?? params.context;
    const ids = getCrmOperationLeadIds(value);
    const values = operationValues(params);
    return {
        action: operationAction(value, creates, values),
        companies: context?.allowed_company_ids,
        ids,
        fields:
            values &&
            values.map((vals) =>
                Object.keys(vals).filter((field) => isOperationField(value, field))
            ),
        ...(creates && {
            stage: values[0].stage_id ?? value.pendingStageId ?? context?.default_stage_id,
            team: values[0].team_id ?? context?.default_team_id,
        }),
    };
}

function isOperationField({ expect, stageComputes }, field) {
    return !Object.hasOwn(expect ?? {}, field) && !stageComputes?.includes(field);
}

const FEEDBACK_TOKEN =
    /<!--[\s\S]*?(?:-->|$)|<\/?([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>|&([a-z][a-z\d]*|#\d+|#x[\da-f]+);|[^<&]+|[<&]/gi;
const FEEDBACK_BLOCK_TAG = /^(?:blockquote|div|h[1-6]|hr|li|p|pre|td|th|tr)$/i;
const FEEDBACK_ENTITIES = new Map([
    ["amp", "&"],
    ["apos", "'"],
    ["gt", ">"],
    ["lt", "<"],
    ["nbsp", "\u00a0"],
    ["quot", '"'],
]);

function decodeFeedbackEntity(token, entity) {
    if (entity[0] !== "#") {
        return FEEDBACK_ENTITIES.get(entity) ?? token;
    }
    const hex = entity[1].toLowerCase() === "x";
    const codePoint = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff)
        ? String.fromCodePoint(codePoint)
        : "\ufffd";
}

function projectFeedbackText(html) {
    let text = "";
    let blockBreak = false;
    for (const [token, tag, entity] of html.matchAll(FEEDBACK_TOKEN)) {
        if (tag?.toLowerCase() === "br") {
            text += blockBreak && text && !text.endsWith("\n") ? "\n\n" : "\n";
            blockBreak = false;
        } else if (tag) {
            blockBreak ||= FEEDBACK_BLOCK_TAG.test(tag);
        } else if (!token.startsWith("<!--")) {
            const content = (entity ? decodeFeedbackEntity(token, entity) : token).replace(
                /\r\n?/g,
                "\n"
            );
            if (blockBreak && content.trim()) {
                if (text && !text.endsWith("\n") && !content.startsWith("\n")) {
                    text += "\n";
                }
                blockBreak = false;
            }
            text += content;
        }
    }
    return text.trim();
}

function describe({ creates, state, time, reason, value }) {
    const {
        kind,
        request: { params },
    } = value;
    const { method, kwargs } = params;
    const ids = getCrmOperationLeadIds(value);
    const values = operationValues(params);
    const pending = state === "pending";
    const batch = pending && ids.length > 1;
    let input;
    if (kind === "lost") {
        input = {
            lost_reason_id: params.lost_reason_id,
            lostFeedbackText: params.lost_feedback ? projectFeedbackText(params.lost_feedback) : "",
        };
    } else if (kind === "message_post") {
        const { body } = params.post_data;
        const noteText =
            value.noteText === undefined && body ? projectFeedbackText(body) : value.noteText;
        if (value.noteText !== undefined || noteText) {
            input = { noteText };
        }
    } else if (method === "action_feedback") {
        input = { feedback: kwargs.feedback };
    } else if (state === "blocked" && values?.every(isStageMove)) {
        input = {
            values: [{ stage_id: value.stageLabel ?? String(getCrmOfflineReason("not_saved")) }],
        };
    } else if (values && !batch) {
        input = {
            values: values.map((vals) =>
                Object.fromEntries(
                    Object.entries(vals).filter(([field]) => isOperationField(value, field))
                )
            ),
        };
    }
    const leadId = pending && ids.length === 1 && typeof ids[0] === "number" ? ids[0] : undefined;
    return {
        action: operationAction(value, creates, values),
        time,
        state,
        reason,
        leadId,
        input: batch ? undefined : input,
        ...(batch && {
            targets: SAVE_METHODS.has(method)
                ? Array.from(
                      getCrmLeadSaveEdits(value, () => true),
                      ([id, patch]) => ({
                          id,
                          fields: Object.keys(patch),
                      })
                  )
                : ids.map((id) => ({ id, fields: [] })),
        }),
        ...(state === "blocked" && { blockedBy: "create" }),
    };
}

export function canRetryCrmOperation({ state, retryable }) {
    return state === "rejected" && retryable === true;
}

export const crmOfflineOperations = {
    legacyExcludedModels: [LEAD],
    canRetry: canRetryCrmOperation,
    matches,
    prepare,
    validateIntake,
    checkEligibility,
    pendingStateTargets,
    intakeReason: getCrmOfflineReason,
    rewriteDependency,
    classify,
    retirementDetails,
    describe,
    project,
    reason: (code) => getCrmOfflineReason(code === "not_ready" ? "guard_unavailable" : code),
};
