import "@mail/chatter/web/chatter_patch";
import { Chatter } from "@mail/chatter/web_portal_project/chatter";
import { Activity } from "@mail/core/common/activity_model";
import { Composer } from "@mail/core/common/composer";
import { Message as MailMessage } from "@mail/core/common/message";
import { Message } from "@mail/core/common/message_model";
import { Store } from "@mail/core/common/store_service";
import { SUGGESTION_DELIMITERS } from "@mail/core/common/suggestion_hook";
import { Thread as MailThread } from "@mail/core/common/thread";
import { Thread } from "@mail/core/common/thread_model";
import "@mail/core/web/activity_model_patch";
import { generateEmojisOnHtml } from "@mail/utils/common/format";
import {
    htmlEscape,
    markRaw,
    markup,
    onMounted,
    onPatched,
    onWillDestroy,
    onWillUnmount,
    signal,
    status,
    useListener,
    useOnChange,
} from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { emojiLoader } from "@web/core/emoji_picker/emoji_loader";
import { ConnectionLostError, RPCError, rpc } from "@web/core/network/rpc";
import {
    markKeyedRevalidationRequest,
    OfflineUnavailableError,
} from "@web/core/offline/offline_plugin";
import { user } from "@web/core/user";
import { htmlJoin, isHtmlEmpty, isMarkup } from "@web/core/utils/html";
import { patch } from "@web/core/utils/patch";
import { getCrmRefusalMessage, makeCrmKeyedOrm, submitCrmOperation } from "./crm_keyed_orm";
import { CrmOfflineHelper } from "./crm_offline_helper";
import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "./crm_offline_operations";
import { formatSavedAge, getCrmOfflineReason } from "./crm_offline_reasons";
import { nextHistoryRequestOrder } from "./crm_offline_store";

const LEAD = "crm.lead";
const THREAD = "mail.thread";
const MESSAGE = "mail.message";
const ACTIVITY = "mail.activity";
const ATTACHMENT = "ir.attachment";
const THREAD_MESSAGES = "/mail/thread/messages";
const CRM_OPENING_MESSAGE_LIMIT = 3;
const CRM_OPENING_CONTINUATION = Symbol();
const NOTE_ROUTE = "/mail/message/post";
const ACCESS_ERROR = "odoo.exceptions.AccessError";
const SESSION_ERRORS = new Set([
    "odoo.http.session.SessionExpiredException",
    "odoo.http.session.CheckIdentityException",
]);
const RECIPIENTS = "suggestedRecipients";
const THREAD_ACCESS = ["hasReadAccess", "hasWriteAccess", "canPostOnReadonly"];
const METADATA_FIELDS = {
    attachments: ["attachments", "areAttachmentsLoaded", "isLoadingAttachments"],
    contact_fields: ["primary_email_field", "partner_fields"],
    followers: ["followers", "followersCount", "selfFollower", "recipients", "recipientsCount"],
};
const RELATED_MODELS = {
    [THREAD]: {
        attachments: "ir.attachment",
        followers: "mail.followers",
        selfFollower: "mail.followers",
        recipients: "mail.followers",
        scheduledMessages: "mail.scheduled.message",
    },
    [ACTIVITY]: {
        activity_type_id: "mail.activity.type",
        attachment_ids: "ir.attachment",
        create_uid: "res.users",
        mail_template_ids: "mail.template",
        role_id: "res.role",
        user_id: "res.users",
    },
    [MESSAGE]: {
        attachment_ids: "ir.attachment",
        author_guest_id: "mail.guest",
        author_id: "res.partner",
        message_link_preview_ids: "mail.link.preview",
        notification_ids: "mail.notification",
        partner_cc_ids: "res.partner",
        partner_ids: "res.partner",
        subtype_id: "mail.message.subtype",
    },
    "mail.followers": { partner_id: "res.partner" },
    "mail.notification": { res_partner_id: "res.partner" },
    "mail.scheduled.message": { author_id: "res.partner", attachment_ids: "ir.attachment" },
    "res.partner": { main_user_id: "res.users" },
    "res.users": { partner_id: "res.partner" },
};
const pendingNotes = new WeakMap();
const noteThreadMounts = new WeakMap();
const queuedNoteCallbacks = new WeakSet();
const submittingNotes = new WeakSet();
const composerNoteTexts = new WeakMap();
const noteTextsByRequest = new WeakMap();
const withheldFormHistory = new WeakMap();

class RetiredCrmThreadError extends DOMException {
    constructor() {
        super("CRM thread retired", "AbortError");
    }
}

function relationIds(value) {
    if (!Array.isArray(value)) {
        return value ? [value] : [];
    }
    return value.flatMap((item) => (Array.isArray(item) ? item[1] : [item]));
}

function relatedRows(data, model, row, result = {}) {
    for (const [field, target] of Object.entries(RELATED_MODELS[model] ?? {})) {
        const ids = new Set(relationIds(row[field]));
        for (const related of data[target] ?? []) {
            if (!ids.has(related.id)) {
                continue;
            }
            const rows = (result[target] ??= []);
            if (!rows.includes(related)) {
                rows.push(related);
                relatedRows(data, target, related, result);
            }
        }
    }
    return result;
}

function withRelatedRows(data, model, row) {
    return { ...row, related: relatedRows(data, model, row) };
}

function isThreadRow(row, id) {
    return (row.model ?? row.thread?.model) === LEAD && (row.res_id ?? row.thread?.id) === id;
}

function primaryThread(data, id) {
    return data[THREAD]?.find((row) => row.model === LEAD && row.id === id);
}

function requestsCrmRecipients(request) {
    return (
        Array.isArray(request) &&
        request[0] === THREAD &&
        request[1]?.thread_model === LEAD &&
        request[1].request_list?.includes(RECIPIENTS)
    );
}

async function recoverCrmRecipients(fetchParams, send, isLiveScope, error) {
    const candidates = fetchParams.filter(requestsCrmRecipients);
    const data = await send(
        fetchParams.map((request) => {
            if (!requestsCrmRecipients(request)) {
                return request;
            }
            const [name, params, ...rest] = request;
            return [
                name,
                {
                    ...params,
                    request_list: params.request_list.filter((name) => name !== RECIPIENTS),
                },
                ...rest,
            ];
        })
    );
    const threads = candidates.map(([, params]) => primaryThread(data, params.thread_id));
    if (!isLiveScope() || threads.some((thread) => thread?.hasReadAccess !== true)) {
        throw error;
    }
    for (const [index, [name, params]] of candidates.entries()) {
        let recipients = [];
        if (candidates.length > 1) {
            let result;
            try {
                result = await send([[name, { ...params, request_list: [RECIPIENTS] }]]);
            } catch (sliceError) {
                if (sliceError.exceptionName !== ACCESS_ERROR) {
                    throw sliceError;
                }
            }
            if (!isLiveScope()) {
                throw error;
            }
            if (result) {
                const thread = primaryThread(result, params.thread_id);
                if (thread?.hasReadAccess !== true) {
                    throw error;
                }
                recipients = thread[RECIPIENTS] ?? [];
            }
        }
        threads[index][RECIPIENTS] = recipients;
    }
    return data;
}

export function captureChatterMetadata(data, id, requestList) {
    const thread = primaryThread(data, id);
    if (thread?.hasReadAccess !== true) {
        return;
    }
    const fields = {};
    for (const name of [...THREAD_ACCESS, ...requestList]) {
        if (name === "activities") {
            continue;
        }
        const values = Object.fromEntries(
            (METADATA_FIELDS[name] ?? [name])
                .filter((field) => Object.hasOwn(thread, field))
                .map((field) => [field, thread[field]])
        );
        fields[name] = { values, related: relatedRows(data, THREAD, values) };
    }
    const result = { fields };
    if (requestList.includes("activities") && Array.isArray(thread.activities)) {
        const ids = new Set(relationIds(thread.activities));
        result.activities = (data[ACTIVITY] ?? [])
            .filter((row) => ids.has(row.id) && row.res_model === LEAD && row.res_id === id)
            .map((row) => withRelatedRows(data, ACTIVITY, row));
    }
    return result;
}

export function captureChatterWindow(data, id, requestId, { before, after, around, limit }) {
    const response = data.DataResponse?.find((row) => row.id === requestId);
    if (!Array.isArray(response?.messages)) {
        return;
    }
    const messageData = { ...data };
    delete messageData[ATTACHMENT];
    const rows = new Map((data[MESSAGE] ?? []).map((row) => [row.id, row]));
    const messages = relationIds(response.messages).map((messageId) => rows.get(messageId));
    if (messages.some((row) => !row || !isThreadRow(row, id))) {
        return;
    }
    return {
        window: {
            before,
            after,
            around,
            limit,
            messages: messages
                .sort((a, b) => b.id - a.id)
                .map((row) => withRelatedRows(messageData, MESSAGE, row)),
        },
    };
}

function isUnfiltered(fetchParams) {
    return !fetchParams?.search_term && !fetchParams?.search_filter;
}

function isBackgroundHistoryError(error) {
    return (
        error instanceof ConnectionLostError ||
        error instanceof RetiredCrmThreadError ||
        (error instanceof RPCError && !SESSION_ERRORS.has(error.exceptionName))
    );
}

function isSavedThread(crm, id) {
    return crm?.canUseSavedData() && !crm.isLeadRevoked(id);
}

export function prepareSavedChatter(crm, id) {
    if (!isSavedThread(crm, id)) {
        return;
    }
    const token = crm.beginHistoryLoad(id);
    const limit = crm.mail.FETCH_LIMIT;
    let publishControls;
    const read = (method, args, options) =>
        crm.readSaved(method, args, token, options).then(
            (value) => ({ value }),
            (error) => ({ error })
        );
    return {
        token,
        page: read("getHistoryPage", [id, { limit }]),
        metadata: read("getHistoryMetadata", [id], {
            deferHistoryControls: (publish) => (publishControls = publish),
        }),
        publishControls: () => publishControls?.(),
    };
}

async function readPreparedChatterPart(part) {
    const { value, error } = await part;
    if (error) {
        throw error;
    }
    return value;
}

function insertSavedRows(store, model, rows) {
    if (!rows.length) {
        return;
    }
    store.MAKE_UPDATE(() => {
        for (const { related, ...row } of rows) {
            const data = { ...related, [model]: [row] };
            if (model === MESSAGE) {
                delete data[ATTACHMENT];
            }
            store.insert(data, { broadcast: false });
        }
    });
}

function restoreActivities(store, thread, activities) {
    const ids = new Set(activities.map(({ id }) => id));
    for (const activity of thread?.activities ?? []) {
        if (!ids.has(activity.id)) {
            activity.remove({ broadcast: false });
        }
    }
    insertSavedRows(store, ACTIVITY, activities);
    return [...ids];
}

async function restoreThread(store, crm, id, requestList = [], prepared) {
    const token = prepared?.token ?? crm.beginHistoryLoad(id);
    const history =
        isSavedThread(crm, id) &&
        (prepared
            ? await readPreparedChatterPart(prepared.metadata)
            : await crm.readSaved("getHistoryMetadata", [id], token));
    if (prepared ? !prepared.isCurrent() : !crm.isLoadCurrent(token) || !isSavedThread(crm, id)) {
        return;
    }
    prepared?.publishControls();
    return store.MAKE_UPDATE(() => {
        const data = { model: LEAD, id };
        for (const name of [...THREAD_ACCESS, ...requestList]) {
            const snapshot = history?.fields[name]?.value;
            if (snapshot) {
                store.insert(snapshot.related, { broadcast: false });
                Object.assign(data, snapshot.values);
            }
        }
        const existing = store[THREAD].get(data);
        if (requestList.includes("activities")) {
            data.activities = restoreActivities(store, existing, history?.activities?.value ?? []);
            if (existing) {
                existing.crmOfflineActivities = undefined;
            }
        }
        if (!history) {
            return;
        }
        const thread = store[THREAD].insert(data);
        if (requestList.includes("attachments")) {
            thread.crmSavedHistoryAttachments = Array.isArray(data.attachments)
                ? markRaw({ token, ids: new Set(relationIds(data.attachments)) })
                : undefined;
        }
        if (requestList.includes("activities")) {
            thread.crmOfflineActivities = { token, savedAt: history.activities?.savedAt };
        }
        return thread;
    });
}

const preparedHistoryPages = new WeakMap();

async function restoreMessages(thread, crm, { fetchParams = {}, routeParams = {} } = {}) {
    const id = thread.id;
    const prepared = preparedHistoryPages.get(thread);
    preparedHistoryPages.delete(thread);
    const token = prepared?.token ?? crm.beginHistoryLoad(id);
    const unfiltered = isUnfiltered({ ...routeParams, ...fetchParams });
    const limit = fetchParams.limit ?? thread.initialFetchLimit;
    const page = { ...fetchParams, limit: unfiltered ? limit : 0 };
    const history =
        isSavedThread(crm, id) &&
        (prepared?.page
            ? await readPreparedChatterPart(prepared.page)
            : await crm.readSaved("getHistoryPage", [id, page], token));
    if (!thread.exists()) {
        throw new RetiredCrmThreadError();
    }
    if (prepared ? !prepared.isCurrent() : !crm.isLoadCurrent(token) || !isSavedThread(crm, id)) {
        return { messages: [] };
    }
    const { messages = [], savedAt, missing = true, gaps = [] } = history || {};
    const opening = prepared?.stage && !missing && messages.length > CRM_OPENING_MESSAGE_LIMIT;
    const visible = opening ? messages.slice(0, CRM_OPENING_MESSAGE_LIMIT) : messages;
    if (opening) {
        prepared.remaining = messages.slice(CRM_OPENING_MESSAGE_LIMIT);
    }
    insertSavedRows(thread.store, MESSAGE, visible);
    if (unfiltered) {
        const previous = thread.crmOfflineHistoryState;
        const current = previous && crm.isLoadCurrent(previous.token) ? previous : {};
        const { before, after, around } = fetchParams;
        const paging = (before != null || after != null) && around == null;
        const oldest = messages.at(-1)?.id;
        const endsAtGap = oldest && gaps[0]?.lower === 1 && gaps[0].upper === oldest - 1;
        if (!(paging && missing && current.token)) {
            thread.crmOfflineHistoryState = {
                token,
                savedAt:
                    paging && current.savedAt != null
                        ? Math.min(current.savedAt, savedAt ?? current.savedAt)
                        : savedAt,
                missing,
                gaps,
                newest:
                    before == null && around == null
                        ? messages[0]?.id ?? current.newest
                        : current.newest,
                oldest:
                    after == null && around == null && (endsAtGap || messages.length < limit)
                        ? oldest ?? current.oldest ?? thread.oldestPersistentMessage?.id
                        : current.oldest,
            };
        }
    }
    return { messages: visible.map(({ id }) => thread.store[MESSAGE].get(id)) };
}

const historyRequests = new WeakMap();
const revalidatingThreads = new WeakSet();
const historyReplies = new WeakMap();

function beginLiveHistoryLoad(crm, id, thread) {
    const token = crm.beginHistoryLoad(id);
    token.thread = thread;
    token.liveOwner = crm.owner;
    token.companies = user.context.allowed_company_ids;
    token.readRevision = crm.state.readRevision;
    token.onlineBoot = crm.state.checkingOnlineBoot;
    return token;
}

function requestCrmOpeningPage(store, token, route, params, requestId, silent) {
    const request = markRaw(params);
    token.requestOrder = nextHistoryRequestOrder();
    historyRequests.set(request, token);
    return store._fetchStoreDataRpc([[route, request, requestId]], silent);
}

export function prepareLiveCrmChatter(crm, id) {
    const store = crm.mail;
    const limit = Math.min(CRM_OPENING_MESSAGE_LIMIT, store.FETCH_LIMIT);
    const token = beginLiveHistoryLoad(crm, id);
    const response = store.DataResponse.createRequest();
    const requestId = response.id;
    response.delete();
    const params = { thread_id: id, thread_model: LEAD, fetch_params: { limit } };
    const page = requestCrmOpeningPage(store, token, THREAD_MESSAGES, params, requestId).then(
        (value) => ({ value }),
        (error) => ({ error })
    );
    return { page, token, requestId, limit };
}

async function fetchCrmOpeningContinuation(
    thread,
    crm,
    { fetchParams: { before, limit }, routeParams }
) {
    const { store } = thread;
    const token = beginLiveHistoryLoad(crm, thread.id, thread);
    const response = store.DataResponse.createRequest();
    const params = {
        ...thread.getFetchParams(),
        ...routeParams,
        fetch_params: { before, limit },
    };
    try {
        const data = await requestCrmOpeningPage(
            store,
            token,
            thread.getFetchRoute(),
            params,
            response.id,
            true
        );
        store.insert(data);
        return await response._resultResolvers.promise;
    } finally {
        if (response.exists()) {
            response.delete();
        }
    }
}

function isHistoryOwnerScopeCurrent(crm, token) {
    return (
        !crm.disposed &&
        (!crm.owner || crm.ownerActive) &&
        (!token.liveOwner || crm.owner === token.liveOwner) &&
        token.companies === user.context.allowed_company_ids &&
        !crm.isLeadRevoked(token.historyId) &&
        (!token.thread || token.thread.exists())
    );
}

function isHistoryScopeCurrent(crm, token) {
    return (
        isHistoryOwnerScopeCurrent(crm, token) &&
        token.revision === crm.historyRevision &&
        token.readRevision === crm.state.readRevision
    );
}

function isLiveHistoryLoad(crm, token, retry = false) {
    return (
        isHistoryScopeCurrent(crm, token) &&
        (crm.isLoadCurrent(token) ||
            ((token.held || retry) &&
                crm.state.checking &&
                crm.generation === token.generation + (token.held ? 0 : 1)))
    );
}

function getCrmOpeningPageFailure(crm, thread) {
    const failure = thread.crmOpeningPageFailure;
    return failure &&
        thread.exists() &&
        !crm.isReadDegraded() &&
        isLiveHistoryLoad(crm, failure.token) &&
        thread.loadOlder &&
        thread.oldestPersistentMessage?.id === failure.before
        ? failure
        : undefined;
}

function clearHistoryLoadingFailure(thread) {
    thread.hasLoadingFailed = false;
    thread.hasLoadingFailedError = undefined;
}

function isOnlineDesktopHistory(crm) {
    return (
        !crm.isPhoneOrApp() &&
        !crm.isDegraded() &&
        !crm.state.checking &&
        !crm.state.awaitingScope &&
        !crm.revokedSelection &&
        !crm.disposed &&
        (!crm.owner || crm.ownerActive)
    );
}

function usesNativeHistoryAttachments(crm, thread) {
    if (
        !thread.exists() ||
        !isOnlineDesktopHistory(crm) ||
        crm.isLeadRevoked(thread.id) ||
        thread.hasReadAccess === false ||
        thread.crmOfflineHistoryState ||
        thread.crmOfflineActivities
    ) {
        return false;
    }
    const refreshed = thread.crmNativeHistoryAttachments;
    return (
        (!thread.crmHistoryAttachmentScoped && !crm.requiresNetworkRead()) ||
        Boolean(
            refreshed &&
                isLiveHistoryLoad(crm, refreshed) &&
                historyAttachmentRead(crm, thread)?.ids
        )
    );
}

function historyAttachmentRead(crm, thread) {
    if (crm.isReadDegraded()) {
        const saved = thread.crmSavedHistoryAttachments;
        return saved && isSavedThread(crm, thread.id) && crm.isLoadCurrent(saved.token)
            ? saved
            : undefined;
    }
    const live = thread.crmLiveHistoryAttachments;
    return live && isLiveHistoryLoad(crm, live.token) ? live : undefined;
}

function canShowHistoryResource(url, allowedIds) {
    const resource = url?.match(/\/web\/(?:image|content)(?:\/([^?#]+))?(?:\?([^#]*))?(?:#|$)/);
    if (!resource) {
        return true;
    }
    const [, path, query] = resource;
    const [modelOrId, recordId, field] = path?.split("/") ?? [];
    const params = new URLSearchParams(query);
    const model =
        field && /^[a-z_][\w.]*$/i.test(modelOrId) && /^\d+$/.test(recordId)
            ? modelOrId
            : !path && params.get("model");
    if (model && model !== ATTACHMENT) {
        return true;
    }
    const id = modelOrId === ATTACHMENT ? recordId : modelOrId?.split("-")[0] ?? params.get("id");
    return /^\d+$/.test(id) && Boolean(allowedIds?.has(Number(id)));
}

function canShowHistoryMessage(message, allowedIds) {
    return [message, message.parent_id].every((row) => {
        if (!row) {
            return true;
        }
        if (row.attachment_ids.some(({ id }) => !allowedIds?.has(id))) {
            return false;
        }
        const references =
            row.bodyEl?.querySelectorAll("[data-attachment-id], [src], [href]") ?? [];
        return [...references].every((node) => {
            const id = node.getAttribute("data-attachment-id");
            return (
                (id === null || allowedIds?.has(Number(id))) &&
                [node.getAttribute("src"), node.getAttribute("href")].every((url) =>
                    canShowHistoryResource(url, allowedIds)
                )
            );
        });
    });
}

function isRecipientRetryInScope(crm, token) {
    return (
        !crm.isReadDegraded() &&
        isHistoryOwnerScopeCurrent(crm, token) &&
        crm.generation === token.generation
    );
}

function canStartRecipientRetry(crm, token) {
    return (
        isRecipientRetryInScope(crm, token) ||
        (!crm.isReadDegraded() && isLiveHistoryLoad(crm, token, true))
    );
}

function isRecipientRetryCurrent(crm, token) {
    return (
        !crm.isReadDegraded() &&
        (isLiveHistoryLoad(crm, token) ||
            (isHistoryScopeCurrent(crm, token) &&
                crm.generation === token.generation &&
                (crm.state.checkingOnlineBoot ||
                    (token.onlineBoot && !crm.state.checking && !crm.state.awaitingScope))))
    );
}

function recordLiveHistory(store, crm, data, requests, getToken) {
    for (const [name, params, requestId] of requests) {
        const token = getToken(params);
        if (!isLiveHistoryLoad(crm, token)) {
            continue;
        }
        const id = token.historyId;
        const thread = store[THREAD].get({ model: LEAD, id });
        if (!thread) {
            continue;
        }
        if (name === THREAD && primaryThread(data, id)?.hasReadAccess === true) {
            thread.crmLiveHistoryAccess = token;
        } else if (name === THREAD_MESSAGES) {
            const { before, after, around } = params.fetch_params;
            if (
                before == null &&
                after == null &&
                around == null &&
                isUnfiltered(params.fetch_params) &&
                !thread.persistentMessages.length &&
                data.DataResponse?.some(
                    ({ id, messages }) => id === requestId && Array.isArray(messages)
                )
            ) {
                thread.crmLiveHistoryPage = token;
            }
        }
    }
}

function isCrmHistoryRequest(name, params) {
    return (
        (name === THREAD || name === THREAD_MESSAGES) &&
        params?.thread_model === LEAD &&
        params.thread_id > 0
    );
}

function leadOfRow(model, row) {
    if (model === THREAD) {
        return row.model === LEAD ? row.id : undefined;
    }
    if ((row.res_model ?? row.model ?? row.thread?.model) === LEAD) {
        return row.res_id ?? row.thread?.id;
    }
}

function fenceCrmAttachmentRows(store, crm, data) {
    if (!data[ATTACHMENT]?.length || !data[MESSAGE]?.length) {
        return data;
    }
    const withheld = new Set();
    const kept = new Set();
    for (const row of data[MESSAGE]) {
        const ids = relationIds(row.attachment_ids);
        if (!ids.length) {
            continue;
        }
        const lead = leadOfRow(MESSAGE, row);
        const thread = lead && store[THREAD].get({ model: LEAD, id: lead });
        const native = !lead || (thread && usesNativeHistoryAttachments(crm, thread));
        const allowed = !native && thread && historyAttachmentRead(crm, thread)?.ids;
        for (const id of ids) {
            (native || allowed?.has(id) ? kept : withheld).add(id);
        }
    }
    if (!withheld.size) {
        return data;
    }
    for (const row of data[THREAD] ?? []) {
        if (row.model !== LEAD) {
            for (const id of relationIds(row.attachments)) {
                kept.add(id);
            }
        }
    }
    return {
        ...data,
        [ATTACHMENT]: data[ATTACHMENT].filter(({ id }) => !withheld.has(id) || kept.has(id)),
    };
}

function fenceHistoryReply(store, data, requests, retired) {
    if (retired.length === requests.length) {
        return {};
    }
    const retiredLeads = new Set(retired.map(([, params]) => params.thread_id));
    const retiredRequests = new Set(retired.map(([, , id]) => id));
    const responses = (data.DataResponse ?? []).filter(({ id }) => !retiredRequests.has(id));
    const retiredMessages = new Set(
        (data.DataResponse ?? [])
            .filter(({ id }) => retiredRequests.has(id))
            .flatMap(({ messages }) => relationIds(messages))
    );
    const rowsByModel = Object.entries(data).filter(([, rows]) => Array.isArray(rows));
    const directlyRetired = (model, row) =>
        retiredLeads.has(leadOfRow(model, row)) ||
        (model === MESSAGE && retiredMessages.has(row.id));
    const relatedTo = (model, row, visited, skip) => {
        if (visited.has(row) || skip(model, row)) {
            return;
        }
        visited.add(row);
        const relations = new Map([
            ...Object.entries(RELATED_MODELS[model] ?? {}),
            ...(store[model]?._?.fieldsTargetModel ?? []),
        ]);
        for (const [field, target] of relations) {
            if (!Array.isArray(data[target]) || !row[field]) {
                continue;
            }
            const keyOf = (ref) =>
                target === THREAD ? `${ref?.model}:${ref?.id}` : ref?.id ?? ref;
            const refs = new Set(relationIds(row[field]).map(keyOf));
            for (const candidate of data[target]) {
                if (refs.has(keyOf(candidate))) {
                    relatedTo(target, candidate, visited, skip);
                }
            }
        }
    };
    const stale = new Set();
    const live = new Set();
    for (const [model, rows] of rowsByModel) {
        for (const row of rows) {
            if (
                directlyRetired(model, row) ||
                (model === "DataResponse" && retiredRequests.has(row.id))
            ) {
                relatedTo(model, row, stale, () => false);
            }
        }
    }
    for (const [model, rows] of rowsByModel) {
        for (const row of rows) {
            if (model !== "DataResponse" && !stale.has(row)) {
                relatedTo(model, row, live, directlyRetired);
            }
        }
    }
    for (const response of responses) {
        relatedTo("DataResponse", response, live, directlyRetired);
    }
    for (const request of requests) {
        if (!Array.isArray(request) || retired.includes(request)) {
            continue;
        }
        const [name, params] = request;
        const model = name === "avatar_card" ? params?.model : name;
        if (!Array.isArray(data[model])) {
            continue;
        }
        for (const row of data[model]) {
            if (row.id === params?.id || params?.ids?.includes(row.id)) {
                relatedTo(model, row, live, directlyRetired);
            }
        }
    }
    const result = { ...data };
    for (const [model, rows] of rowsByModel) {
        result[model] = rows.filter((row) => !stale.has(row) || live.has(row));
    }
    const removedMessages = new Set(
        (data[MESSAGE] ?? []).filter((row) => stale.has(row) && !live.has(row)).map(({ id }) => id)
    );
    result.DataResponse = responses.map((row) => {
        const ids = relationIds(row.messages);
        return ids.some((id) => removedMessages.has(id))
            ? { ...row, messages: ids.filter((id) => !removedMessages.has(id)) }
            : row;
    });
    return result;
}

function offlineRefusal(reason) {
    return new OfflineUnavailableError(getCrmOfflineReason(reason));
}

function guardedChatterRefusal(answer) {
    if (answer.error instanceof OfflineUnavailableError && !answer.safeMessage) {
        return answer.error;
    }
    return new OfflineUnavailableError(getCrmRefusalMessage(answer));
}

function showPendingNote(thread, key, text, state) {
    const { store } = thread;
    return store.MAKE_UPDATE(() => {
        const notes = pendingNotes.get(thread) ?? new Map();
        pendingNotes.set(thread, notes);
        let pending = notes.get(key);
        if (!pending) {
            const message = store[MESSAGE].insert({
                id: store.getNextTemporaryId(),
                model: LEAD,
                res_id: thread.id,
                message_type: "comment",
                subtype_id: store.mt_note,
                author_id: store.self,
                body: htmlJoin((text ?? "").split("\n"), markup`<br/>`),
                isPending: true,
                thread,
            });
            pending = { message };
            notes.set(key, pending);
        }
        pending.message.crmOfflineNoteState = state;
        thread.transientMessages.add(pending.message);
        thread.messages.add(pending.message);
        return pending;
    });
}

patch(Message.prototype, {
    computeIsEmpty() {
        return !this.crmOfflineNoteState && super.computeIsEmpty(...arguments);
    },
});

patch(MailMessage.prototype, {
    getAuthorAttClass() {
        const classes = super.getAuthorAttClass(...arguments);
        return this.message.crmOfflineNoteState ? { ...classes, "opacity-50": false } : classes;
    },
});

function canShowPending(thread, crm) {
    return (
        thread?.model === LEAD &&
        thread.id > 0 &&
        crm?.ownerActive &&
        !crm.state.checking &&
        !crm.state.awaitingScope &&
        !crm.state.pauseReason &&
        !crm.isLeadRevoked(thread.id)
    );
}

async function fetchRetiredNote(thread, messageId, isCurrent) {
    try {
        const { messages } = await thread.fetchMessagesData({
            fetchParams: { around: messageId, limit: 2 },
        });
        const message = messages.find((message) => message.id === messageId);
        if (message && isCurrent()) {
            thread.addOrReplaceMessage(message);
        }
    } catch (error) {
        if (
            !(error instanceof ConnectionLostError || error instanceof RetiredCrmThreadError) &&
            isCurrent()
        ) {
            throw error;
        }
    }
}

function removePendingNote(thread, key) {
    const notes = pendingNotes.get(thread);
    const pending = notes?.get(key);
    if (pending) {
        thread.transientMessages.delete(pending.message);
        thread.messages.delete(pending.message);
        pending.message.delete();
        notes.delete(key);
        if (!notes.size) {
            pendingNotes.delete(thread);
        }
    }
}

function syncPendingNotes(thread, entries) {
    for (const { key, state, text } of entries) {
        showPendingNote(thread, key, text, state === "pending" ? "pending" : "not_sent");
    }
    const keys = new Set(entries.map(({ key }) => key));
    for (const key of pendingNotes.get(thread)?.keys() ?? []) {
        if (!keys.has(key)) {
            removePendingNote(thread, key);
        }
    }
}

patch(Thread, {
    async getOrFetch(data, fieldNames = []) {
        const { crmOffline: crm } = this.store.env;
        if (data.model === LEAD && data.id > 0 && crm?.isReadDegraded()) {
            return restoreThread(this.store, crm, data.id, fieldNames);
        }
        return super.getOrFetch(...arguments);
    },
});

patch(Thread.prototype, {
    _enrichMessagesWithTransient() {
        if (this.model === LEAD && pendingNotes.has(this)) {
            for (const { message } of pendingNotes.get(this).values()) {
                this.messages.delete(message);
            }
        }
        return super._enrichMessagesWithTransient(...arguments);
    },

    async fetchThreadData(requestList, { messageFetchRouteParams = {} } = {}) {
        const { crmOffline: crm } = this.store.env;
        if (this.model !== LEAD || !this.id || !crm) {
            return super.fetchThreadData(...arguments);
        }
        if (!this.exists()) {
            return;
        }
        const token = beginLiveHistoryLoad(crm, this.id, this);
        this.isLoadingAttachments ||= requestList.includes("attachments");
        if (requestList.includes("messages")) {
            this.fetchNewMessages({ routeParams: messageFetchRouteParams });
        }
        await this.store.fetchStoreData(THREAD, {
            access_params: this.rpcParams,
            request_list: requestList.filter((name) => name !== "messages"),
            thread_id: this.id,
            thread_model: this.model,
        });
        if (
            isLiveHistoryLoad(crm, token) &&
            !this.message_main_attachment_id &&
            this.attachmentsInWebClientView.length
        ) {
            this.setMainAttachmentFromIndex(0);
        }
    },

    async fetchMessagesData(options) {
        const { crmOffline: crm } = this.store.env;
        if (this.model !== LEAD || !(this.id > 0) || !crm) {
            return super.fetchMessagesData(...arguments);
        }
        if (crm.isReadDegraded()) {
            return restoreMessages(this, crm, options);
        }
        let result;
        try {
            result = options?.fetchParams?.[CRM_OPENING_CONTINUATION]
                ? await fetchCrmOpeningContinuation(this, crm, options)
                : await super.fetchMessagesData(...arguments);
        } catch (error) {
            if (error instanceof ConnectionLostError && crm.isReadDegraded()) {
                return restoreMessages(this, crm, options);
            }
            throw error;
        }
        if (!this.exists()) {
            throw new RetiredCrmThreadError();
        }
        return result;
    },

    async fetchMoreMessages(options) {
        const { crmOffline: crm } = this.store.env;
        const failure = crm && options?.epoch !== "newer" && getCrmOpeningPageFailure(crm, this);
        await super.fetchMoreMessages(...arguments);
        if (
            !failure ||
            !this.exists() ||
            this.crmOpeningPageFailure !== failure ||
            !isLiveHistoryLoad(crm, failure.token)
        ) {
            return;
        }
        if (
            getCrmOpeningPageFailure(crm, this) === failure &&
            this.hasLoadingFailed &&
            isBackgroundHistoryError(this.hasLoadingFailedError)
        ) {
            clearHistoryLoadingFailure(this);
        } else if (
            !this.hasLoadingFailed &&
            this.status === "ready" &&
            (!this.loadOlder || this.oldestPersistentMessage?.id !== failure.before)
        ) {
            this.crmOpeningPageFailure = undefined;
        }
    },
});

patch(Store.prototype, {
    fetchStoreData(name, params, options) {
        const { crmOffline: crm } = this.env;
        if (!crm || !isCrmHistoryRequest(name, params)) {
            return super.fetchStoreData(...arguments);
        }
        const id = params.thread_id;
        if (crm.isReadDegraded()) {
            return name === THREAD
                ? restoreThread(this, crm, id, params.request_list).then(() => undefined)
                : Promise.resolve({ count: 0, messages: [] });
        }
        const request = markRaw({ ...params });
        const thread = this[THREAD].get({ model: LEAD, id });
        const token = beginLiveHistoryLoad(crm, id, thread);
        token.revalidating = revalidatingThreads.has(thread);
        if (thread && token.held) {
            thread.crmHistoryAttachmentScoped = true;
        }
        if (name === THREAD_MESSAGES && isUnfiltered(params.fetch_params)) {
            token.requestOrder = nextHistoryRequestOrder();
        }
        historyRequests.set(request, token);
        const pending =
            thread &&
            name === THREAD &&
            request.request_list.includes("attachments") &&
            markRaw({
                token,
                pending: true,
                pendingActivities: request.request_list.includes("activities"),
            });
        if (pending) {
            thread.crmLiveHistoryAttachments = pending;
        }
        const result =
            name === THREAD && token.revalidating && !options?.requestData
                ? this._fetchStoreDataRpc([[name, request]], options?.silent ?? true).then(
                      (data) => {
                          this.insert(data);
                      }
                  )
                : super.fetchStoreData(name, request, options);
        return pending
            ? result.finally(() => {
                  if (thread.exists() && thread.crmLiveHistoryAttachments === pending) {
                      thread.crmLiveHistoryAttachments = markRaw({ token });
                  }
              })
            : result;
    },

    projectCrmChatter(name, data, id, params, requestId, requestOrder) {
        if (name === THREAD) {
            return captureChatterMetadata(data, id, params.request_list);
        }
        const payload = captureChatterWindow(data, id, requestId, params.fetch_params);
        if (payload) {
            payload.window.requestOrder = requestOrder;
        }
        return payload;
    },

    crmChatterWriteFacts({ kind, params, activityThread }, history) {
        if (kind === "message_post") {
            const thread = this[THREAD].get({ model: LEAD, id: params.thread_id });
            return {
                canWrite: Boolean(thread?.canPostMessage),
                threadSaved: history?.leadId === params.thread_id,
                hasAttachments: Boolean(
                    params.post_data.attachment_ids?.length ||
                        params.post_data.attachment_tokens?.length
                ),
            };
        }
        if (activityThread?.model === LEAD) {
            const [id] = params.args[0];
            const activity = this[ACTIVITY].get(id);
            return {
                canWrite:
                    activity?.res_model === LEAD &&
                    activity.res_id === activityThread.id &&
                    activity.can_write &&
                    activity.active !== false &&
                    activity.state !== "done",
                activitySaved:
                    history?.leadId === activityThread.id && history.activityIds.includes(id),
                hasAttachments: Boolean(params.kwargs.attachment_ids?.length),
            };
        }
    },

    _fetchStoreDataRpc(fetchParams, silent = this.fetchSilent) {
        const { crmOffline: crm } = this.env;
        const requests = crm && fetchParams.filter((request) => historyRequests.has(request[1]));
        if (!requests?.length) {
            return super._fetchStoreDataRpc(...arguments);
        }
        const sent = fetchParams.filter(([, params]) => {
            const token = historyRequests.get(params);
            return !token || isLiveHistoryLoad(crm, token);
        });
        let xhr;
        let response;
        const revalidating =
            sent.length && sent.every(([, params]) => historyRequests.get(params)?.revalidating);
        const capture =
            crm.canCapture() &&
            sent.some(
                ([, params]) => historyRequests.has(params) && isUnfiltered(params.fetch_params)
            );
        const storeParams = (fetch_params, context) => {
            const params = { fetch_params, context };
            return revalidating ? markKeyedRevalidationRequest(params) : params;
        };
        if (capture || revalidating) {
            xhr = capture ? new browser.XMLHttpRequest() : undefined;
            response = rpc("/mail/store", storeParams(sent, user.context), {
                silent,
                ...(xhr && { xhr }),
            });
        } else {
            response = sent.length ? super._fetchStoreDataRpc(sent) : Promise.resolve({});
        }
        let recovered;
        let retryTokens;
        if (sent.some(requestsCrmRecipients)) {
            const context = user.context;
            const sameCompanies = () =>
                context.allowed_company_ids === user.context.allowed_company_ids;
            const send = (fetchParams) =>
                rpc("/mail/store", storeParams(fetchParams, context), { silent });
            response = response.catch(async (error) => {
                if (
                    error.exceptionName !== ACCESS_ERROR ||
                    !sameCompanies() ||
                    !sent.every(([, params]) => {
                        const token = historyRequests.get(params);
                        return !token || canStartRecipientRetry(crm, token);
                    })
                ) {
                    throw error;
                }
                xhr = undefined;
                retryTokens = new Map();
                for (const [, params] of sent) {
                    const token = historyRequests.get(params);
                    if (token) {
                        retryTokens.set(
                            params,
                            beginLiveHistoryLoad(crm, token.historyId, token.thread)
                        );
                    }
                }
                const isRetryInScope = () =>
                    sameCompanies() &&
                    [...retryTokens.values()].every((token) => isRecipientRetryInScope(crm, token));
                const data = await recoverCrmRecipients(sent, send, isRetryInScope, error);
                if (crm.canCapture()) {
                    recovered = structuredClone(data);
                }
                return data;
            });
        }
        return response.then((data) => {
            historyReplies.set(data, {
                requests,
                sent,
                xhr,
                recovered,
                retryTokens,
                savedAt: Date.now(),
            });
            return data;
        });
    },

    insert(data, options) {
        const batch = historyReplies.get(data);
        if (!batch) {
            return super.insert(...arguments);
        }
        historyReplies.delete(data);
        const { crmOffline: crm } = this.env;
        const { requests, sent, xhr, recovered, retryTokens, savedAt } = batch;
        const getLiveToken = (params) => retryTokens?.get(params) ?? historyRequests.get(params);
        const isLive = retryTokens ? isRecipientRetryCurrent : isLiveHistoryLoad;
        const sentRetired = requests.filter(
            (request) => sent.includes(request) && !isLive(crm, getLiveToken(request[1]))
        );
        const delivered = sentRetired.length
            ? fenceHistoryReply(this, data, sent, sentRetired)
            : data;
        const empty = requests.flatMap(([, , id]) =>
            id !== undefined && !delivered.DataResponse?.some((row) => row.id === id)
                ? [{ id, _resolve: true, count: 0, messages: [] }]
                : []
        );
        for (const request of requests) {
            const [name, params] = request;
            if (
                name !== THREAD ||
                !params.request_list.includes("attachments") ||
                !sent.includes(request) ||
                sentRetired.includes(request)
            ) {
                continue;
            }
            const thread = this[THREAD].get({ model: LEAD, id: params.thread_id });
            if (thread?.crmLiveHistoryAttachments?.token === historyRequests.get(params)) {
                const row = primaryThread(delivered, params.thread_id);
                const ids =
                    row?.hasReadAccess === true && Array.isArray(row.attachments)
                        ? new Set(relationIds(row.attachments))
                        : undefined;
                thread.crmLiveHistoryAttachments = markRaw({ token: getLiveToken(params), ids });
            }
        }
        const visible = fenceCrmAttachmentRows(this, crm, delivered);
        const result = super.insert(
            empty.length
                ? { ...visible, DataResponse: [...(visible.DataResponse ?? []), ...empty] }
                : visible,
            options
        );
        if (crm.state.checking) {
            recordLiveHistory(
                this,
                crm,
                delivered,
                requests.filter((request) => sent.includes(request)),
                getLiveToken
            );
        }
        if ((xhr || recovered) && crm.canCapture()) {
            let transport = xhr;
            let source = recovered;
            for (const [name, params, requestId] of requests) {
                const token = historyRequests.get(params);
                if (
                    !isHistoryScopeCurrent(crm, token) ||
                    !crm.isLoadCurrent(token) ||
                    !isUnfiltered(params.fetch_params)
                ) {
                    continue;
                }
                void crm
                    .capture(
                        "saveHistory",
                        () => {
                            if (!isHistoryScopeCurrent(crm, token)) {
                                return;
                            }
                            if (!source) {
                                source = JSON.parse(transport.responseText).result;
                                transport = undefined;
                            }
                            const payload = this.projectCrmChatter(
                                name,
                                source,
                                token.historyId,
                                params,
                                requestId,
                                token.requestOrder
                            );
                            return payload && [token.historyId, payload];
                        },
                        token,
                        savedAt
                    )
                    .then((saved) => {
                        if (
                            saved &&
                            isLiveHistoryLoad(crm, token) &&
                            isSavedThread(crm, token.historyId)
                        ) {
                            this.env.bus.trigger("CRM_OFFLINE:HISTORY_CAPTURED", token.historyId);
                        }
                    });
            }
        }
        return result;
    },

    async getMessagePostParams({ body, postData, thread }) {
        const { crmOffline: crm } = this.env;
        if (thread.model !== LEAD || !crm) {
            return super.getMessagePostParams(...arguments);
        }
        const degraded = crm.isDegraded();
        if (!postData.isNote) {
            if (degraded) {
                throw offlineRefusal("needs_connection");
            }
            return super.getMessagePostParams(...arguments);
        }
        if (!degraded && !crm.isPhoneOrApp()) {
            return super.getMessagePostParams(...arguments);
        }
        const params = degraded
            ? await this.getOfflineCrmNotePostParams(body, postData, thread)
            : await super.getMessagePostParams(...arguments);
        const text =
            composerNoteTexts.get(postData) ?? (typeof body === "string" ? body.trim() : undefined);
        if (text !== undefined) {
            noteTextsByRequest.set(params, text);
        }
        return params;
    },

    async getOfflineCrmNotePostParams(body, postData, thread) {
        const {
            attachments,
            cannedResponseIds,
            emailAddSignature,
            mentionedPartners,
            mentionedRoles,
            subject,
        } = postData;
        if (attachments?.length) {
            throw offlineRefusal("needs_connection");
        }
        const mentions = this.getMentionsFromText(body, {
            mentionedPartners,
            mentionedRoles,
            thread,
        });
        if (
            mentions?.partners.length ||
            mentions?.roles.length ||
            mentions?.specialMentions.length
        ) {
            throw offlineRefusal("needs_connection");
        }
        const params = {
            thread_id: thread.id,
            thread_model: thread.model,
            post_data: {
                body: await generateEmojisOnHtml(htmlEscape(body), { allowEmojiLoading: false }),
                email_add_signature: emailAddSignature,
                message_type: "comment",
                subtype_xmlid: "mail.mt_note",
                subject,
            },
            ...(cannedResponseIds?.length && { canned_response_ids: cannedResponseIds }),
        };
        return params;
    },

    async doMessagePost(params) {
        const { crmOffline: crm } = this.env;
        if (params.thread_model !== LEAD || !crm) {
            return super.doMessagePost(...arguments);
        }
        const op = { kind: "message_post", params };
        if (!crm.isDegraded() && (!crm.isPhoneOrApp() || !crmOfflineOperations.matches(op))) {
            try {
                return await super.doMessagePost(...arguments);
            } catch (error) {
                if (error instanceof ConnectionLostError) {
                    throw offlineRefusal("unprotected_write");
                }
                throw error;
            }
        }
        op.noteText = noteTextsByRequest.get(params);
        return this.messagePostMutex.exec(async () => {
            const owner = crm.owner;
            const companies = user.context.allowed_company_ids;
            const answer = await submitCrmOperation(crm, crm.offline, op, {
                send: () => rpc(NOTE_ROUTE, params, { silent: true }),
            });
            if (answer.refused) {
                throw guardedChatterRefusal(answer);
            }
            if (
                answer.entry?.state === "pending" &&
                crm.owner === owner &&
                user.context.allowed_company_ids === companies
            ) {
                const thread = this[THREAD].get({ model: LEAD, id: params.thread_id });
                if (noteThreadMounts.has(thread) && crm.canReadNoteThread(thread)) {
                    const { input } = crmOfflineOperations.describe(answer.entry);
                    showPendingNote(thread, answer.entry.key, input?.noteText ?? "", "pending");
                }
            }
            return answer.result;
        });
    },
});

const activitySubmissions = new WeakSet();

function pendingActivityEntries(entries, leadId, offline) {
    const pending = new Map();
    for (const { key, state, value } of entries) {
        if (
            state === "pending" &&
            value.activityLeadId === leadId &&
            !offline?.isKeyedFirstAttempt(key)
        ) {
            pending.set(key, value.request.params.args[0][0]);
        }
    }
    return pending;
}

async function readPendingActivityEntries(crm, leadId, scope, revision) {
    const isCurrent = () =>
        crm.reviewLeadScope() === scope &&
        !crm.isLeadRevoked(leadId) &&
        crm.state.queueRevision === revision &&
        crm.offline.keyedRevision() === revision;
    if (!isCurrent()) {
        return;
    }
    const keys = crm
        .getTargetEntries([leadId])
        .filter(({ route, state }) => route.action === "activity_done" && state === "pending")
        .map(({ key }) => key);
    const entries = keys.length
        ? await crm.offline.keyedEntries(CRM_OFFLINE_HANDLER, { keys })
        : [];
    return isCurrent() ? entries : undefined;
}

function crmDraftService(component) {
    return component.crmDraftThread && component.env.crmOffline;
}

function crmDraftScope(component, crm) {
    const thread = component.crmDraftThread;
    const generation = crm.generation;
    const revision = crm.state.readRevision;
    return {
        id: thread.id,
        isCurrent: () =>
            thread.exists() &&
            crm.isCurrent(generation) &&
            crm.state.readRevision === revision &&
            !crm.historyClear &&
            crm.canReadNoteThread(thread),
        getStore: () => crm.getStore(),
    };
}

async function accessCrmDraft(scope, method, ...args) {
    if (!scope.isCurrent()) {
        return;
    }
    const store = await scope.getStore();
    if (scope.isCurrent()) {
        return store?.[method](scope.id, ...args, { isCurrent: scope.isCurrent });
    }
}

patch(Composer.prototype, {
    setup() {
        super.setup(...arguments);
        const { thread, message } = this.props.composer;
        if (this.env.inChatter && this.env.crmOffline && thread?.model === LEAD && !message) {
            this.crmDraftThread = thread;
        }
    },

    get navigableListProps() {
        const props = super.navigableListProps;
        if (
            this.props.type === "note" &&
            crmDraftService(this)?.isDegraded() &&
            this.suggestion.detection.delimiter === SUGGESTION_DELIMITERS.EMOJI &&
            !emojiLoader.loaded
        ) {
            props.isLoading = false;
        }
        return props;
    },

    saveContent() {
        const crm = crmDraftService(this);
        if (!crm) {
            return super.saveContent(...arguments);
        }
        const { composer } = this.props;
        const { active, isFullComposerOpen } = this.state;
        if (!active || (composer.restoredFromFullComposer && !isFullComposerOpen)) {
            return;
        }
        const scope = crmDraftScope(this, crm);
        const save = ({ composerHtml, emailAddSignature, replyToMessageId }, fromFullComposer) =>
            isHtmlEmpty(composerHtml)
                ? accessCrmDraft(scope, "deleteChatterDraft")
                : accessCrmDraft(scope, "saveChatterDraft", {
                      composerHtml: isMarkup(composerHtml)
                          ? ["markup", String(composerHtml)]
                          : composerHtml,
                      emailAddSignature,
                      replyToMessageId,
                      fromFullComposer,
                  });
        if (isFullComposerOpen) {
            let saving;
            this.fullComposerBus.trigger("SAVE_CONTENT", {
                onSaveContent: (draft) => (saving = save(draft, true)),
            });
            return saving;
        }
        return save(
            {
                composerHtml: composer.composerHtml,
                emailAddSignature: true,
                replyToMessageId: composer.replyToMessage?.id,
            },
            false
        );
    },

    async restoreContent() {
        const crm = crmDraftService(this);
        if (!crm) {
            return super.restoreContent(...arguments);
        }
        const { composer } = this.props;
        const { composerHtml } = composer;
        const scope = crmDraftScope(this, crm);
        const draft = await accessCrmDraft(scope, "getChatterDraft");
        if (
            !draft ||
            status(this) === "destroyed" ||
            !scope.isCurrent() ||
            this.props.composer !== composer ||
            composer.composerHtml !== composerHtml
        ) {
            return;
        }
        composer.restoredFromFullComposer = draft.fromFullComposer;
        composer.emailAddSignature = draft.emailAddSignature;
        composer.composerHtml = draft.composerHtml;
        if (Number.isInteger(draft.replyToMessageId) && !composer.replyToMessage) {
            composer.replyToMessage = this.store[MESSAGE].insert(draft.replyToMessageId);
        }
    },

    async processMessage(callback) {
        const crm = crmDraftService(this);
        if (
            this.props.type !== "note" ||
            !(crm?.isDegraded() || crm?.isPhoneOrApp()) ||
            !this.state.active
        ) {
            return super.processMessage(...arguments);
        }
        const scope = crmDraftScope(this, crm);
        const saving = this.saveContent();
        submittingNotes.add(this);
        let submitted = false;
        try {
            return await super.processMessage(async (body) => {
                await saving;
                if (!scope.isCurrent()) {
                    throw offlineRefusal("not_available");
                }
                await callback(body);
                submitted = true;
            });
        } catch (error) {
            if (status(this) !== "destroyed") {
                this.state.active = true;
                this.ref()?.focus();
            }
            if (error instanceof OfflineUnavailableError) {
                this.notification.add(error.message, { type: "warning" });
                return;
            }
            throw error;
        } finally {
            submittingNotes.delete(this);
            if (submitted) {
                await accessCrmDraft(scope, "deleteChatterDraft");
            }
        }
    },

    _sendMessage(body, postData) {
        const crm = crmDraftService(this);
        if (postData.isNote && (crm?.isDegraded() || crm?.isPhoneOrApp())) {
            composerNoteTexts.set(postData, this.props.composer.composerText.trim());
        }
        const { crmOffline, inChatter } = this.env;
        const isCrmChatterNote =
            crmOffline &&
            inChatter &&
            this.webComposerProps?.withMessageFields &&
            this.thread?.model === LEAD &&
            postData.isNote;
        const sending = super._sendMessage(...arguments);
        if (!isCrmChatterNote) {
            return sending;
        }
        return sending.then((message) => {
            if (!message) {
                queuedNoteCallbacks.add(inChatter);
            }
            return message;
        });
    },

    async deleteSavedContent() {
        const crm = crmDraftService(this);
        if (!crm) {
            return super.deleteSavedContent(...arguments);
        }
        if (!submittingNotes.has(this)) {
            await accessCrmDraft(crmDraftScope(this, crm), "deleteChatterDraft");
        }
    },
});

patch(Activity.prototype, {
    async markAsDone(attachmentIds = []) {
        const {
            crmOffline: crm,
            services: { orm },
        } = this.store.env;
        if (this.res_model !== LEAD || !crm) {
            return super.markAsDone(...arguments);
        }
        if (activitySubmissions.has(this)) {
            return;
        }
        const feedback = this.feedback;
        activitySubmissions.add(this);
        try {
            const scope = crm.reviewLeadScope();
            const pendingForLead =
                scope &&
                crm
                    .getTargetEntries([this.res_id])
                    .some(
                        ({ route, state }) =>
                            route.action === "activity_done" && state === "pending"
                    );
            if (scope && (crm.isDegraded() || pendingForLead)) {
                const revision = crm.offline.keyedRevision();
                await crm.refreshEntries(revision);
                const entries = await readPendingActivityEntries(crm, this.res_id, scope, revision);
                if (
                    !entries ||
                    crm.reviewLeadScope() !== scope ||
                    crm.offline.keyedRevision() !== revision
                ) {
                    throw offlineRefusal("not_available");
                }
                if ([...pendingActivityEntries(entries, this.res_id).values()].includes(this.id)) {
                    return;
                }
            }
            if (!crm.isDegraded() && !crm.isPhoneOrApp()) {
                try {
                    return await super.markAsDone(...arguments);
                } catch (error) {
                    if (error instanceof ConnectionLostError) {
                        throw offlineRefusal("unprotected_write");
                    }
                    throw error;
                }
            }
            const activityThread = { model: LEAD, id: this.res_id };
            const keyedOrm = makeCrmKeyedOrm(
                orm,
                { offlinePlugin: crm.offline },
                { crmOffline: crm, activityThread }
            );
            const answer = await keyedOrm.call(ACTIVITY, "action_feedback", [[this.id]], {
                attachment_ids: attachmentIds,
                feedback,
            });
            if (answer.refused) {
                throw guardedChatterRefusal(answer);
            }
            if (answer.queued) {
                if (answer.entry?.state === "pending") {
                    this.store.env.bus.trigger("CRM_OFFLINE:ACTIVITY_QUEUED", {
                        thread: activityThread,
                        id: this.id,
                        key: answer.entry.key,
                    });
                }
                return;
            }
            if (!answer.unprotected && answer.result === false) {
                throw offlineRefusal("activity_already_done");
            }
            this.store.activityBroadcastChannel?.postMessage({
                type: "RELOAD_CHATTER",
                payload: activityThread,
            });
        } finally {
            activitySubmissions.delete(this);
        }
    },
});

Chatter.components.CrmOfflineHelper = CrmOfflineHelper;
patch(Chatter.prototype, {
    get subEnv() {
        const env = super.subEnv;
        const { crmOffline: crm } = this.env;
        if (crm && this.threadModel() === LEAD) {
            env.crmFilterHistoryMessages = (messages) => {
                const thread = this.thread();
                if (
                    thread?.model !== LEAD ||
                    !thread.id ||
                    usesNativeHistoryAttachments(crm, thread)
                ) {
                    return messages;
                }
                const allowedIds = historyAttachmentRead(crm, thread)?.ids;
                return messages.filter((message) => canShowHistoryMessage(message, allowedIds));
            };
        }
        return env;
    },

    changeThread(threadModel, threadId) {
        if (
            threadModel === LEAD &&
            this.env.crmOffline &&
            (!this.env.chatter || this.env.chatter.fetchThreadData)
        ) {
            const thread = this.store[THREAD].get({ model: LEAD, id: threadId });
            if (thread) {
                thread.crmLiveHistoryAttachments = undefined;
            }
        }
        return super.changeThread(...arguments);
    },

    get crmCanShowAttachmentBox() {
        const { crmOffline: crm } = this.env;
        const thread = this.thread();
        return (
            thread?.model !== LEAD ||
            !thread.id ||
            !crm ||
            usesNativeHistoryAttachments(crm, thread) ||
            Boolean(historyAttachmentRead(crm, thread)?.ids)
        );
    },

    get hasParentReloadOnMessagePosted() {
        return !queuedNoteCallbacks.has(this.state) && super.hasParentReloadOnMessagePosted;
    },

    onPostCallback() {
        try {
            return super.onPostCallback(...arguments);
        } finally {
            queuedNoteCallbacks.delete(this.state);
        }
    },

    setup() {
        super.setup(...arguments);
        const { chatter, crmFormController, crmOffline: crm } = this.env;
        if (!crm || this.threadModel() !== LEAD) {
            return;
        }
        let pendingRead;
        let noteRead;
        let notesThread;
        const setNotesThread = (thread) => {
            if (notesThread === thread) {
                return;
            }
            if (notesThread) {
                const mounts = noteThreadMounts.get(notesThread) - 1;
                if (mounts) {
                    noteThreadMounts.set(notesThread, mounts);
                } else {
                    noteThreadMounts.delete(notesThread);
                    syncPendingNotes(notesThread, []);
                }
            }
            notesThread = thread;
            if (thread) {
                noteThreadMounts.set(thread, (noteThreadMounts.get(thread) ?? 0) + 1);
            }
        };
        let refreshRequest = null;
        if (crmFormController) {
            const withheld = withheldFormHistory.get(crmFormController);
            if (withheld && withheld.id === this.threadId() && !chatter.fetchThreadData) {
                refreshRequest = withheld;
            }
            withheldFormHistory.delete(crmFormController);
            onWillUnmount(() => {
                const id = this.threadId();
                if (id && crmFormController.getOfflineLeadHelper()?.reason === "held_read") {
                    const request = this.crmHistoryRefreshRequest();
                    const nativeAttachments =
                        request?.id === id &&
                        request.nativeAttachments &&
                        isOnlineDesktopHistory(crm);
                    withheldFormHistory.set(crmFormController, markRaw({ id, nativeAttachments }));
                }
            });
        }
        this.crmHistoryRefreshRequest = signal(refreshRequest);
        this.crmHistoryReplacement = signal(null);
        this.crmHistoryFailure = signal(null);
        this.crmHistoryRestoring = signal(null);
        this.crmOfflineActivityRefresh = signal(null);
        this.crmPendingActivities = signal(null);
        useOnChange(
            () => {
                const thread = this.thread();
                const active = canShowPending(thread, crm);
                const scope = active && crm.reviewLeadScope();
                const revision = scope && crm.offline.keyedRevision();
                return [
                    thread,
                    scope,
                    revision,
                    scope && crm.state.queueRevision === revision,
                    active && !crm.isReadDegraded(),
                ];
            },
            async (thread, scope, revision, ready, online) => {
                const read = (pendingRead = {});
                const previous = this.crmPendingActivities();
                if (!scope || previous?.thread !== thread) {
                    this.crmPendingActivities.set(null);
                    this.crmOfflineActivityRefresh.set(null);
                }
                if (!ready) {
                    return;
                }
                const entries = await readPendingActivityEntries(crm, thread.id, scope, revision);
                if (
                    entries &&
                    pendingRead === read &&
                    status(this) !== "destroyed" &&
                    this.thread() === thread &&
                    crm.reviewLeadScope() === scope &&
                    crm.offline.keyedRevision() === revision
                ) {
                    const prior = previous?.thread === thread ? previous : undefined;
                    this.crmPendingActivities.set(
                        this.syncOfflineActivities(thread, entries, prior, online)
                    );
                }
            }
        );
        useOnChange(
            () => {
                const thread = this.thread();
                const readable = crm.canReadNoteThread(thread);
                return [
                    thread,
                    readable && crm.reviewLeadScope(),
                    readable && crm.offline.keyedRevision(),
                ];
            },
            async (thread, scope, revision) => {
                const read = (noteRead = {});
                setNotesThread(scope ? thread : undefined);
                if (!scope) {
                    return;
                }
                const entries = await crm.getChatterEntries(thread.id);
                if (
                    noteRead === read &&
                    status(this) !== "destroyed" &&
                    this.thread() === thread &&
                    crm.canReadNoteThread(thread) &&
                    crm.reviewLeadScope() === scope &&
                    crm.offline.keyedRevision() === revision
                ) {
                    const notes = entries.filter(
                        ({ action, state, key }) =>
                            action === "note" &&
                            ["pending", "rejected"].includes(state) &&
                            !crm.offline.isKeyedFirstAttempt(key)
                    );
                    syncPendingNotes(
                        thread,
                        notes.map(({ key, state, input }) => ({
                            key,
                            state,
                            text: input?.noteText ?? "",
                        }))
                    );
                }
            }
        );
        useOnChange(
            () => [crm.canUseSavedData()],
            (saved) => {
                const thread = this.thread();
                if (saved && thread?.model === LEAD && thread.id) {
                    void this.load(thread, this.initialRequestList);
                }
            },
            { initialRun: false }
        );
        useOnChange(
            () => {
                const id = this.threadModel() === LEAD && this.threadId();
                const request = this.crmHistoryRefreshRequest();
                const online =
                    id && !crm.isReadDegraded() && !crm.state.checking && !crm.state.awaitingScope;
                const thread = online && !request && this.thread();
                const saved =
                    thread?.model === LEAD &&
                    thread.id === id &&
                    (thread.crmOfflineHistoryState || thread.crmOfflineActivities);
                return [id, request, online, Boolean(saved)];
            },
            (id, request, online, saved) => {
                if (request && online && request.id === id) {
                    queueMicrotask(() => this.replaceCrmHistory(request));
                } else if ((request && request.id !== id) || saved) {
                    queueMicrotask(() => {
                        if (
                            status(this) === "destroyed" ||
                            this.crmHistoryRefreshRequest() !== request
                        ) {
                            return;
                        }
                        if (
                            request &&
                            (this.threadModel() !== LEAD || request.id !== this.threadId())
                        ) {
                            this.crmHistoryRefreshRequest.set(null);
                        } else if (saved && this.threadId() === id && this.threadModel() === LEAD) {
                            this.crmHistoryRefreshRequest.set({ id });
                        }
                    });
                }
            }
        );
        this.crmRetiredNotes = new Map();
        onWillDestroy(() => {
            pendingRead = noteRead = undefined;
            setNotesThread(undefined);
            this.crmRetiredNotes.clear();
        });
        useListener(this.env.bus, "CRM_OFFLINE:ACTIVITY_QUEUED", ({ detail }) => {
            const thread = this.thread();
            if (!canShowPending(thread, crm) || thread.id !== detail.thread.id) {
                return;
            }
            const current = this.crmPendingActivities();
            const pending = new Map(current?.thread === thread ? current.pending : []);
            pending.set(detail.key, detail.id);
            this.crmPendingActivities.set({ thread, pending });
        });
        const lostHistoryLead = signal(null);
        useListener(this.env.bus, "CRM_OFFLINE:LEADS_SETTLED", ({ detail }) => {
            const id = this.threadId();
            if (detail.kind === "lost" && detail.ids.includes(id)) {
                lostHistoryLead.set(id);
            }
        });
        useOnChange(
            () => {
                const id = lostHistoryLead();
                const thread = id && this.thread();
                const ready =
                    thread?.id === id &&
                    thread.status !== "loading" &&
                    crm.canReadNoteThread(thread) &&
                    !crm.isReadDegraded() &&
                    this.crmHistoryRefreshRequest()?.id !== id;
                return [id, this.threadId(), thread, ready];
            },
            (id, currentId, thread, ready) => {
                if (id && id !== currentId) {
                    lostHistoryLead.set(null);
                } else if (ready) {
                    queueMicrotask(() => {
                        if (
                            status(this) !== "destroyed" &&
                            this.thread()?.eq(thread) &&
                            lostHistoryLead() === id &&
                            thread.status !== "loading" &&
                            this.crmHistoryRefreshRequest()?.id !== id &&
                            crm.canReadNoteThread(thread) &&
                            !crm.isReadDegraded()
                        ) {
                            lostHistoryLead.set(null);
                            void thread.fetchNewMessages({
                                routeParams: this.messageFetchRouteParams,
                            });
                        }
                    });
                }
            }
        );
        const refreshHistory = ({ detail, type }) => {
            if (type !== "CRM_OFFLINE:REVALIDATED") {
                for (const [messageId, leadId] of this.crmRetiredNotes) {
                    if (!detail?.ids || detail.ids.includes(leadId)) {
                        this.crmRetiredNotes.delete(messageId);
                    }
                }
            }
            const id = this.threadId();
            if (this.threadModel() === LEAD && id && (!detail?.ids || detail.ids.includes(id))) {
                const previous = this.crmHistoryRefreshRequest();
                const nativeAttachments =
                    isOnlineDesktopHistory(crm) &&
                    ((type === "CRM_OFFLINE:READ_DATA_INVALIDATED" && !detail?.ids) ||
                        (type === "CRM_OFFLINE:REVALIDATED" &&
                            previous?.id === id &&
                            previous.nativeAttachments));
                const request = markRaw({ id, nativeAttachments });
                this.crmHistoryRefreshRequest.set(request);
                if (type !== "CRM_OFFLINE:REVALIDATED" && crm.canUseSavedData()) {
                    queueMicrotask(() => this.replaceCrmHistory(request, { saved: true }));
                }
            }
        };
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATED", refreshHistory);
        useListener(this.env.bus, "CRM_OFFLINE:READ_DATA_INVALIDATED", refreshHistory);
        useListener(this.env.bus, "CRM_OFFLINE:HISTORY_INVALIDATED", refreshHistory);
        useListener(this.env.bus, "CRM_OFFLINE:HISTORY_CAPTURED", ({ detail: id }) => {
            const thread = this.thread();
            if (thread?.model === LEAD && thread.id === id && isSavedThread(crm, id)) {
                void this.load(thread, this.initialRequestList);
            }
        });
        useListener(this.env.bus, "OFFLINE:KEYED_RETIRED", ({ detail }) => {
            removePendingNote(this.thread(), detail.key);
        });
        useListener(this.env.bus, "CRM_OFFLINE:NOTE_RETIRED", ({ detail }) => {
            if (this.threadModel() !== LEAD || this.threadId() !== detail.leadId) {
                return;
            }
            this.crmRetiredNotes.set(detail.messageId, detail.leadId);
            if (this.crmHistoryRefreshRequest()?.id !== detail.leadId) {
                this.fetchCrmRetiredNotes(this.thread());
            }
        });
    },

    fetchCrmRetiredNotes(thread) {
        const { crmOffline: crm } = this.env;
        if (!crm.canReadNoteThread(thread) || crm.isDegraded()) {
            return;
        }
        const generation = crm.generation;
        for (const [messageId, leadId] of this.crmRetiredNotes) {
            this.crmRetiredNotes.delete(messageId);
            const isCurrent = () =>
                status(this) !== "destroyed" &&
                this.thread()?.eq(thread) &&
                thread?.id === leadId &&
                crm.canReadNoteThread(thread) &&
                !crm.isDegraded() &&
                crm.isCurrent(generation);
            if (isCurrent() && !thread.messages.some(({ id }) => id === messageId)) {
                void fetchRetiredNote(thread, messageId, isCurrent);
            }
        }
    },

    get activities() {
        const activities = super.activities;
        const { crmOffline: crm } = this.env;
        const thread = this.thread();
        if (
            thread?.model === LEAD &&
            crm &&
            historyAttachmentRead(crm, thread)?.pendingActivities
        ) {
            return [];
        }
        if (!activities.length || !canShowPending(thread, crm)) {
            return activities;
        }
        const saved = thread.crmOfflineActivities;
        if (crm.isReadDegraded() && (!saved || !crm.isLoadCurrent(saved.token))) {
            return [];
        }
        const current = this.crmPendingActivities();
        const pending = current?.thread === thread ? current.pending : null;
        const refresh = this.crmOfflineActivityRefresh();
        const refreshingIds = refresh?.thread === thread ? refresh.ids : null;
        if (!pending?.size && !refreshingIds?.size) {
            return activities;
        }
        const pendingIds = pending?.size ? new Set(pending.values()) : null;
        return activities.filter(
            (activity) => !pendingIds?.has(activity.id) && !refreshingIds?.has(activity.id)
        );
    },

    syncOfflineActivities(thread, entries, previous, online) {
        const { crmOffline: crm } = this.env;
        const pending = pendingActivityEntries(entries, thread.id, crm.offline);
        const settled = [...(previous?.pending ?? [])]
            .filter(([key]) => !pending.has(key))
            .map(([, id]) => id);
        const currentRefresh = this.crmOfflineActivityRefresh();
        if (settled.length || (online && currentRefresh?.deferred)) {
            const ids = new Set([...(currentRefresh?.ids ?? []), ...settled]);
            const refresh = { thread, ids, deferred: !online };
            this.crmOfflineActivityRefresh.set(refresh);
            if (online) {
                this.store.activityBroadcastChannel?.postMessage({
                    type: "RELOAD_CHATTER",
                    payload: { model: LEAD, id: thread.id },
                });
                void this.load(thread, this.initialRequestList, { background: true }).finally(
                    () => {
                        if (this.crmOfflineActivityRefresh() === refresh) {
                            this.crmOfflineActivityRefresh.set(
                                crm.isDegraded() ? { ...refresh, deferred: true } : null
                            );
                        }
                    }
                );
            }
        }
        return { thread, pending };
    },

    async replaceCrmHistory(request, { saved = false } = {}) {
        const { crmOffline: crm } = this.env;
        const { id } = request;
        if (
            status(this) === "destroyed" ||
            this.crmHistoryRefreshRequest() !== request ||
            this.threadModel() !== LEAD ||
            this.threadId() !== id ||
            (saved ? !crm.canUseSavedData() : crm.isDegraded())
        ) {
            return;
        }
        const token = beginLiveHistoryLoad(crm, id);
        if (!crm.isLoadCurrent(token)) {
            return;
        }
        this.closeSearch();
        if (saved) {
            this.changeThread(LEAD, id);
            await this.load(this.thread(), this.initialRequestList);
            return;
        }
        this.crmHistoryReplacement.set(token);
        if (this.thread()?.exists()) {
            crm.dropMail([id]);
        }
        this.changeThread(LEAD, id);
        const thread = this.thread();
        const isCurrent = () =>
            status(this) !== "destroyed" &&
            thread.exists() &&
            this.crmHistoryRefreshRequest() === request &&
            this.crmHistoryReplacement() === token &&
            this.thread()?.eq(thread) &&
            isHistoryScopeCurrent(crm, token) &&
            crm.isLoadCurrent(token) &&
            !crm.isDegraded();
        const onReadError = (part) => (error) => {
            if (!isBackgroundHistoryError(error)) {
                throw error;
            }
            if (isCurrent()) {
                this.setCrmHistoryFailure(thread, token, part);
            }
        };
        const revalidate = (read) => {
            revalidatingThreads.add(thread);
            try {
                return read();
            } finally {
                revalidatingThreads.delete(thread);
            }
        };
        const loadPage = () =>
            revalidate(() =>
                thread.fetchMessages({
                    routeParams: this.messageFetchRouteParams,
                })
            )
                .then((messages) => {
                    if (isCurrent()) {
                        this.publishCrmMessages(thread, messages);
                        thread.crmOfflineHistoryState = undefined;
                        thread.crmOfflineActivities = undefined;
                        thread.crmHistoryReplaced = { request, token };
                    }
                })
                .catch(onReadError("history"));
        thread.crmHistoryAttachmentScoped = true;
        try {
            const metadata = revalidate(() => this.load(thread, this.requestList))
                .then(() => {
                    if (isCurrent() && thread.hasReadAccess === false) {
                        this.setCrmHistoryFailure(thread, token, "history");
                    }
                })
                .catch(onReadError("metadata"));
            if (request.nativeAttachments && isOnlineDesktopHistory(crm)) {
                await metadata;
                if (isCurrent() && thread.hasReadAccess !== false) {
                    if (isOnlineDesktopHistory(crm) && historyAttachmentRead(crm, thread)?.ids) {
                        thread.crmNativeHistoryAttachments = token;
                    }
                    await loadPage();
                }
            } else {
                await Promise.all([loadPage(), metadata]);
            }
        } finally {
            if (isCurrent()) {
                this.crmHistoryRefreshRequest.set(null);
                this.fetchCrmRetiredNotes(thread);
            }
            if (this.crmHistoryReplacement() === token) {
                this.crmHistoryReplacement.set(null);
            }
        }
    },

    setCrmHistoryFailure(thread, token, part) {
        const previous = this.crmHistoryFailure();
        if (part === "metadata" && previous?.token === token && previous.part === "history") {
            return;
        }
        this.crmHistoryFailure.set({ thread, token, part });
    },

    async load(thread, requestList, { background = false } = {}) {
        const { crmOffline: crm } = this.env;
        if (thread?.model !== LEAD || !thread.id || !crm || revalidatingThreads.has(thread)) {
            return super.load(thread, requestList);
        }
        const isMounted = () =>
            status(this) !== "destroyed" && thread.exists() && this.thread()?.eq(thread);
        const readDegraded = () => crm.isReadDegraded?.() ?? crm.isDegraded();
        const loadsMessages = requestList.includes("messages");
        const formModel = this.env.crmFormController?.model;
        const formLoad = formModel?.crmFormLoad;
        if (!readDegraded()) {
            const activities = requestList.includes("activities");
            const attachments = requestList.includes("attachments");
            const read = (activities || attachments) && beginLiveHistoryLoad(crm, thread.id);
            if (read) {
                this.crmMetadataLoad = read;
            }
            const isCurrent = () =>
                read &&
                this.crmMetadataLoad === read &&
                isMounted() &&
                isLiveHistoryLoad(crm, read);
            try {
                const opening = loadsMessages && formLoad?.id === thread.id && formLoad.liveChatter;
                if (
                    opening &&
                    isLiveHistoryLoad(crm, opening.token) &&
                    !Object.keys(this.messageFetchRouteParams).length &&
                    !Object.keys(thread.rpcParams).length
                ) {
                    delete formLoad.liveChatter;
                    const canPublish = () =>
                        isMounted() &&
                        formLoad.authorized &&
                        formModel.canPaintCrmLead(formLoad) &&
                        !readDegraded() &&
                        !crm.requiresNetworkRead() &&
                        isLiveHistoryLoad(crm, opening.token) &&
                        thread.hasReadAccess !== false &&
                        !this.crmHistoryFailure()?.thread.eq(thread);
                    const [page, metadata] = await Promise.allSettled([
                        this.showCrmOpeningPage(thread, opening, canPublish),
                        super.load(
                            thread,
                            requestList.filter((name) => name !== "messages")
                        ),
                    ]);
                    if (page.status === "rejected") {
                        throw page.reason;
                    }
                    if (metadata.status === "rejected") {
                        if (!page.value || metadata.reason.exceptionName !== ACCESS_ERROR) {
                            throw metadata.reason;
                        }
                        if (isCurrent()) {
                            this.setCrmHistoryFailure(thread, read, "metadata");
                        }
                        return;
                    }
                } else {
                    await super.load(thread, requestList);
                }
                if (
                    activities &&
                    attachments &&
                    isCurrent() &&
                    this.crmHistoryFailure()?.thread.eq(thread)
                ) {
                    this.crmHistoryFailure.set(null);
                }
                return;
            } catch (error) {
                if (!(error instanceof ConnectionLostError && readDegraded())) {
                    if (
                        !(
                            (read && error.exceptionName === ACCESS_ERROR) ||
                            (background && isBackgroundHistoryError(error))
                        )
                    ) {
                        throw error;
                    }
                    if (isCurrent()) {
                        this.setCrmHistoryFailure(thread, read, "history");
                    }
                    return;
                }
            }
        }
        if (!isMounted()) {
            return;
        }
        const history = thread.crmOfflineHistoryState;
        if (
            queuedNoteCallbacks.has(this.state) &&
            history &&
            !history.missing &&
            !thread.loadNewer &&
            isSavedThread(crm, thread.id) &&
            crm.isLoadCurrent(history.token)
        ) {
            return;
        }
        const prewarm = formLoad?.id === thread.id && loadsMessages && formLoad.savedChatter;
        if (prewarm) {
            formLoad.savedChatter = undefined;
        }
        const token =
            prewarm && crm.isLoadCurrent(prewarm.token)
                ? prewarm.token
                : crm.beginHistoryLoad(thread.id);
        const isCurrent = () =>
            isMounted() &&
            crm.isLoadCurrent(token) &&
            isSavedThread(crm, thread.id) &&
            (!prewarm ||
                (status(this) === "mounted" &&
                    formLoad.authorized &&
                    formModel.canPaintCrmLead(formLoad)));
        if (!isCurrent()) {
            return;
        }
        const prepared = prewarm?.token === token ? { ...prewarm, isCurrent } : undefined;
        const messages =
            loadsMessages && this.restoreCrmMessages(thread, token, isCurrent, prepared);
        await Promise.all([
            messages,
            restoreThread(this.store, crm, thread.id, requestList, prepared),
        ]);
    },

    async showCrmOpeningPage(thread, opening, isCurrent) {
        const data = await readPreparedChatterPart(opening.page);
        if (!isCurrent()) {
            return;
        }
        const page = data.DataResponse?.find(({ id }) => id === opening.requestId)?.messages;
        const ids = relationIds(page);
        this.store.insert(data);
        if (Array.isArray(page)) {
            thread.crmLiveHistoryPage = opening.token;
        }
        const messages = ids
            .map((id) => this.store[MESSAGE].get(id))
            .filter(Boolean)
            .reverse();
        this.publishCrmMessages(thread, messages);
        thread.isLoaded = true;
        clearHistoryLoadingFailure(thread);
        thread.crmOpeningPageFailure = undefined;
        const before = thread.oldestPersistentMessage?.id;
        const limit = thread.initialFetchLimit - opening.limit;
        if (ids.length === opening.limit && before && limit > 0) {
            const schedule = browser.requestIdleCallback ?? browser.requestAnimationFrame;
            schedule.call(browser, () =>
                this.finishCrmOpeningPage(
                    thread,
                    { before, limit, token: opening.token },
                    isCurrent
                )
            );
        }
        return Array.isArray(page);
    },

    async finishCrmOpeningPage(thread, { before, limit, token }, isCurrent) {
        const stillCurrent = () => isCurrent() && thread.oldestPersistentMessage?.id === before;
        if (!stillCurrent()) {
            return;
        }
        if (thread.status === "loading") {
            thread.loadOlder = true;
            return;
        }
        let messages;
        try {
            messages = await thread.fetchMessages({
                fetchParams: { before, limit, [CRM_OPENING_CONTINUATION]: true },
                routeParams: this.messageFetchRouteParams,
            });
        } catch (error) {
            if (stillCurrent()) {
                if (!isBackgroundHistoryError(error)) {
                    throw error;
                }
                thread.crmOpeningPageFailure = markRaw({ token, before });
                clearHistoryLoadingFailure(thread);
                thread.loadOlder = true;
            }
            return;
        }
        if (stillCurrent()) {
            const known = new Set(thread.messages.map(({ id }) => id));
            thread.messages.unshift(...messages.filter(({ id }) => !known.has(id)));
            thread.loadOlder = messages.length === limit;
            thread._enrichMessagesWithTransient();
        }
    },

    async restoreCrmMessages(thread, token, isCurrent, prepared) {
        this.crmHistoryRestoring.set(token);
        try {
            const routeParams = this.messageFetchRouteParams;
            const stage =
                this.env.crmOffline.isPhoneOrApp() &&
                !thread.highlightMessage &&
                typeof thread.scrollTop !== "number";
            if ((prepared || stage) && isUnfiltered(routeParams)) {
                prepared ??= { token, isCurrent };
                prepared.stage = stage;
                preparedHistoryPages.set(thread, prepared);
            }
            const messages = await thread.fetchMessages({ routeParams });
            if (isCurrent() && this.crmHistoryRestoring() === token) {
                this.publishCrmMessages(thread, messages);
                if (prepared?.remaining) {
                    this.publishCrmSavedTail(thread, prepared.remaining, isCurrent);
                }
            }
        } catch (error) {
            if (!(error instanceof RetiredCrmThreadError)) {
                throw error;
            }
        } finally {
            if (this.crmHistoryRestoring() === token) {
                this.crmHistoryRestoring.set(null);
            }
        }
    },

    publishCrmSavedTail(thread, remaining, isCurrent) {
        const before = thread.oldestPersistentMessage?.id;
        const schedule = browser.requestIdleCallback ?? browser.requestAnimationFrame;
        schedule.call(browser, () => {
            if (
                !isCurrent() ||
                this.crmHistoryRestoring() ||
                thread.oldestPersistentMessage?.id !== before
            ) {
                return;
            }
            if (thread.status === "loading") {
                thread.loadOlder = true;
                return;
            }
            const batch = remaining.slice(0, CRM_OPENING_MESSAGE_LIMIT);
            insertSavedRows(this.store, MESSAGE, batch);
            thread.messages.unshift(
                ...batch.map(({ id }) => this.store[MESSAGE].get(id)).reverse()
            );
            if (remaining.length > batch.length) {
                this.publishCrmSavedTail(thread, remaining.slice(batch.length), isCurrent);
            } else {
                thread.loadOlder = thread.persistentMessages.length === thread.initialFetchLimit;
                thread._enrichMessagesWithTransient();
            }
        });
    },

    publishCrmMessages(thread, messages) {
        thread.messages = messages;
        thread.loadOlder = messages.length === thread.initialFetchLimit;
        thread.loadNewer = false;
        thread._enrichMessagesWithTransient();
    },

    get crmHistoryIncomplete() {
        const { crmOffline: crm } = this.env;
        const thread = this.thread();
        return crm && thread?.model === LEAD && Boolean(getCrmOpeningPageFailure(crm, thread));
    },

    crmOfflineHistory() {
        const { crmOffline: crm } = this.env;
        const thread = this.thread();
        if (thread?.model !== LEAD || !thread.id || !crm) {
            return;
        }
        const history = thread.crmOfflineHistoryState;
        const activities = thread.crmOfflineActivities;
        const degraded = crm.isReadDegraded();
        if (crm.isLeadRevoked(thread.id)) {
            return { withheld: "unavailable" };
        }
        const freshDuringCheck =
            crm.state.checking &&
            !degraded &&
            thread.exists() &&
            [thread.crmLiveHistoryAccess, thread.crmLiveHistoryPage].every(
                (token) => token && isLiveHistoryLoad(crm, token)
            );
        const request = this.crmHistoryRefreshRequest();
        const replaced = thread.crmHistoryReplaced;
        const waitingForPage =
            request?.id === thread.id &&
            (replaced?.request !== request || !crm.isLoadCurrent(replaced.token));
        if (
            ((crm.state.checking || crm.state.awaitingScope) && !freshDuringCheck) ||
            (degraded && !isSavedThread(crm, thread.id))
        ) {
            return { withheld: "refreshing" };
        }
        if (!degraded) {
            const failure = this.crmHistoryFailure();
            const failedPart =
                failure?.thread.eq(thread) && isLiveHistoryLoad(crm, failure.token) && failure.part;
            if (failedPart === "history") {
                return { withheld: "failed" };
            }
            if (waitingForPage || history || activities) {
                return { withheld: "refreshing" };
            }
            if (failedPart === "metadata") {
                return { metadataUnavailable: true };
            }
            if (!usesNativeHistoryAttachments(crm, thread)) {
                const access = historyAttachmentRead(crm, thread);
                if (
                    access &&
                    !access.pending &&
                    thread.messages.some((message) => !canShowHistoryMessage(message, access.ids))
                ) {
                    return { attachmentsUnavailable: true };
                }
            }
            return;
        }
        if (this.crmHistoryRestoring()?.historyId === thread.id) {
            return { withheld: "restoring" };
        }
        const activityAge =
            activities && crm.isLoadCurrent(activities.token)
                ? formatSavedAge(activities.savedAt)
                : "";
        if (!history || !crm.isLoadCurrent(history.token)) {
            return { missing: true, activityAge, token: crm.beginHistoryLoad(thread.id) };
        }
        return { ...history, age: formatSavedAge(history.savedAt), activityAge };
    },
});

const CRM_MESSAGES_PER_FRAME = 5;

patch(MailThread.prototype, {
    setup() {
        super.setup(...arguments);
        const { crmOffline: crm, crmFormController, inChatter } = this.env;
        if (
            !crmFormController ||
            !inChatter ||
            this.props.thread.model !== LEAD ||
            this.props.order !== "desc" ||
            !(crm?.isReadDegraded() || crm?.isPhoneOrApp())
        ) {
            return;
        }
        const limit = signal(CRM_MESSAGES_PER_FRAME);
        this.crmInitialMessageLimit = limit;
        let frame;
        const cancel = () => {
            if (frame !== undefined) {
                browser.cancelAnimationFrame(frame);
                frame = undefined;
            }
        };
        const mountMore = () => {
            if (!this.crmInitialMessageLimit) {
                return;
            }
            if (!this.crmMountingInitialMessages) {
                cancel();
                if (this.state.mountedAndLoaded && this.props.thread.messages.length) {
                    this.crmInitialMessageLimit = undefined;
                    this.crmPaintedMessageLimit = undefined;
                }
                return;
            }
            if (this.rootRef()?.getAttribute("aria-busy") !== "true") {
                return;
            }
            this.crmPaintedMessageLimit = limit();
            frame ??= browser.requestAnimationFrame(() => {
                frame = undefined;
                if (this.crmMountingInitialMessages) {
                    limit.set(limit() + CRM_MESSAGES_PER_FRAME);
                }
            });
        };
        onMounted(mountMore);
        onPatched(mountMore);
        onWillDestroy(cancel);
    },

    get crmCanStageInitialMessages() {
        if (!this.crmInitialMessageLimit || !this.state.mountedAndLoaded) {
            return false;
        }
        const { crmOffline: crm } = this.env;
        const { thread } = this.props;
        const history = thread.crmOfflineHistoryState;
        const replacement = thread.crmHistoryReplaced;
        const readablePage = history
            ? !history.missing && isSavedThread(crm, thread.id) && crm.isLoadCurrent(history.token)
            : !crm.isReadDegraded() &&
              ((replacement && crm.isLoadCurrent(replacement.token)) ||
                  (thread.crmLiveHistoryPage &&
                      isLiveHistoryLoad(crm, thread.crmLiveHistoryPage)) ||
                  (crm.isPhoneOrApp() && thread.hasReadAccess === true));
        return Boolean(
            readablePage &&
                !thread.loadNewer &&
                !thread.highlightMessage &&
                !this.messageHighlight?.highlightedMessageId &&
                (this.crmPaintedMessageLimit || typeof thread.scrollTop !== "number")
        );
    },

    get crmMountingInitialMessages() {
        return Boolean(
            this.crmCanStageInitialMessages &&
                this.props.thread.messages.length > this.crmInitialMessageLimit()
        );
    },

    get orderedMessages() {
        const messages = super.orderedMessages;
        const visible = this.env.crmFilterHistoryMessages?.(messages) ?? messages;
        return this.crmMountingInitialMessages
            ? visible.slice(0, this.crmInitialMessageLimit())
            : visible;
    },

    get showLoadOlder() {
        return !this.crmMountingInitialMessages && super.showLoadOlder;
    },

    get crmCanLoadOlderOffline() {
        const { crmOffline: crm, inChatter } = this.env;
        const { thread } = this.props;
        const history = thread.crmOfflineHistoryState;
        return Boolean(
            inChatter &&
                thread.model === LEAD &&
                history &&
                !history.missing &&
                crm?.canMarkLead(thread.id) &&
                crm.isLoadCurrent(history.token)
        );
    },

    get shouldTriggerLoadOnVisible() {
        const { crmOffline: crm, inChatter } = this.env;
        return (
            !(crm && inChatter && getCrmOpeningPageFailure(crm, this.props.thread)) &&
            super.shouldTriggerLoadOnVisible
        );
    },

    applyScrollContextually(thread) {
        if (
            this.crmPaintedMessageLimit &&
            this.crmCanStageInitialMessages &&
            this.crmInitialMessageLimit() > this.crmPaintedMessageLimit &&
            this.oldestPersistentMessage?.id === thread.oldestPersistentMessage?.id &&
            this.newestPersistentMessage?.id === thread.newestPersistentMessage?.id
        ) {
            this.saveScroll();
            return true;
        }
        return super.applyScrollContextually(thread);
    },

    crmOfflineTimeline(messages) {
        const { crmOffline: crm } = this.env;
        const { thread, order } = this.props;
        if (
            !this.env.inChatter ||
            order !== "desc" ||
            !crm?.isReadDegraded() ||
            thread.model !== LEAD
        ) {
            return;
        }
        const history = thread.crmOfflineHistoryState;
        if (!history?.gaps.length || history.missing || !crm.isLoadCurrent(history.token)) {
            return;
        }
        const visible = messages.filter(
            ({ persistent, isNotification, notificationHidden }) =>
                persistent && !(isNotification && notificationHidden)
        );
        const before = new Map();
        const end = [];
        let index = 0;
        for (let i = history.gaps.length - 1; i >= 0; i--) {
            const gap = history.gaps[i];
            while (visible[index]?.id > gap.upper) {
                index++;
            }
            if (visible[index]) {
                if (index || visible[0].id === history.newest) {
                    const id = visible[index].id;
                    if (!before.has(id)) {
                        before.set(id, []);
                    }
                    before.get(id).push(gap);
                }
            } else if (!visible.length || visible.at(-1).id === history.oldest) {
                end.push(gap);
            }
        }
        return { before, end };
    },
});
