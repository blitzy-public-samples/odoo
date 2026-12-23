import "@mail/chatter/web/chatter_patch";
import { Chatter } from "@mail/chatter/web_portal_project/chatter";
import { Activity } from "@mail/core/common/activity_model";
import { Composer } from "@mail/core/common/composer";
import { Message } from "@mail/core/common/message_model";
import { Store } from "@mail/core/common/store_service";
import { SUGGESTION_DELIMITERS } from "@mail/core/common/suggestion_hook";
import { Thread as MailThread } from "@mail/core/common/thread";
import { Thread } from "@mail/core/common/thread_model";
import "@mail/core/web/activity_model_patch";
import { htmlEscape, markRaw, markup, onWillUnmount, signal, status, useListener, useOnChange } from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { emojiLoader } from "@web/core/emoji_picker/emoji_loader";
import { ConnectionLostError, rpc } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { user } from "@web/core/user";
import { htmlJoin, htmlReplace, isHtmlEmpty, isMarkup } from "@web/core/utils/html";
import { escapeRegExp } from "@web/core/utils/strings";
import { patch } from "@web/core/utils/patch";
import { makeCrmKeyedOrm, submitCrmOperation } from "./crm_keyed_orm";
import { CrmOfflineHelper } from "./crm_offline_helper";
import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "./crm_offline_operations";
import { formatSavedAge, getCrmOfflineReason } from "./crm_offline_reasons";
import { nextHistoryRequestOrder } from "./crm_offline_store";

const LEAD = "crm.lead";
const THREAD = "mail.thread";
const MESSAGE = "mail.message";
const ACTIVITY = "mail.activity";
const THREAD_MESSAGES = "/mail/thread/messages";
const NOTE_ROUTE = "/mail/message/post";
const ACCESS_ERROR = "odoo.exceptions.AccessError";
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
    return Array.isArray(request) && request[0] === THREAD && request[1]?.thread_model === LEAD &&
        request[1].request_list?.includes(RECIPIENTS);
}

async function recoverCrmRecipients(fetchParams, send, isLiveScope, error) {
    const candidates = fetchParams.filter(requestsCrmRecipients);
    const data = await send(fetchParams.map((request) => {
        if (!requestsCrmRecipients(request)) {
            return request;
        }
        const [name, params, ...rest] = request;
        return [name, { ...params, request_list: params.request_list.filter((name) => name !== RECIPIENTS) }, ...rest];
    }));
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
                .map((row) => withRelatedRows(data, MESSAGE, row)),
        },
    };
}

function isUnfiltered(fetchParams) {
    return !fetchParams?.search_term && !fetchParams?.search_filter;
}

function isSavedThread(crm, id) {
    return crm?.canUseSavedData() && !crm.isLeadRevoked(id);
}

function insertSavedRows(store, model, rows) {
    for (const { related, ...row } of rows) {
        store.insert({ ...related, [model]: [row] }, { broadcast: false });
    }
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

async function restoreThread(store, crm, id, requestList = []) {
    const token = crm.beginHistoryLoad(id);
    const history = isSavedThread(crm, id) && (await crm.readSaved("getHistoryMetadata", [id], token));
    if (!crm.isLoadCurrent(token) || !isSavedThread(crm, id)) {
        return;
    }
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
    if (requestList.includes("activities")) {
        thread.crmOfflineActivities = { token, savedAt: history.activities?.savedAt };
    }
    return thread;
}

async function restoreMessages(thread, crm, { fetchParams = {}, routeParams = {} } = {}) {
    const id = thread.id;
    const token = crm.beginHistoryLoad(id);
    const unfiltered = isUnfiltered({ ...routeParams, ...fetchParams });
    const limit = fetchParams.limit ?? thread.initialFetchLimit;
    const page = { ...fetchParams, limit: unfiltered ? limit : 0 };
    const history = isSavedThread(crm, id) && (await crm.readSaved("getHistoryPage", [id, page], token));
    if (!thread.exists()) {
        throw new RetiredCrmThreadError();
    }
    if (!crm.isLoadCurrent(token) || !isSavedThread(crm, id)) {
        return { messages: [] };
    }
    const { messages = [], savedAt, missing = true, gaps = [] } = history || {};
    insertSavedRows(thread.store, MESSAGE, messages);
    if (unfiltered) {
        const previous = thread.crmOfflineHistoryState;
        const current = previous && crm.isLoadCurrent(previous.token) ? previous : {};
        const { before, after, around } = fetchParams;
        const oldest = messages.at(-1)?.id;
        const endsAtGap = oldest && gaps[0]?.lower === 1 && gaps[0].upper === oldest - 1;
        thread.crmOfflineHistoryState = {
            token, savedAt, missing, gaps,
            newest: !before && around == null ? messages[0]?.id ?? current.newest : current.newest,
            oldest: !after && around == null && (endsAtGap || messages.length < limit)
                ? oldest ?? thread.messages.findLast(({ persistent }) => persistent)?.id
                : current.oldest,
        };
    }
    return { messages: messages.map(({ id }) => thread.store[MESSAGE].get(id)) };
}

const historyRequests = new WeakMap();
const historyReplies = new WeakMap();

function beginLiveHistoryLoad(crm, id) {
    const token = crm.beginHistoryLoad(id);
    token.liveOwner = crm.owner;
    token.companies = user.context.allowed_company_ids;
    token.readRevision = crm.state.readRevision;
    token.onlineBoot = crm.state.checkingOnlineBoot;
    return token;
}

function isHistoryOwnerScopeCurrent(crm, token) {
    return !crm.disposed && (!crm.owner || crm.ownerActive) &&
        (!token.liveOwner || crm.owner === token.liveOwner) &&
        token.companies === user.context.allowed_company_ids && !crm.isLeadRevoked(token.historyId);
}

function isHistoryScopeCurrent(crm, token) {
    return isHistoryOwnerScopeCurrent(crm, token) &&
        token.revision === crm.historyRevision && token.readRevision === crm.state.readRevision;
}

function isLiveHistoryLoad(crm, token, retry = false) {
    return isHistoryScopeCurrent(crm, token) && (crm.isLoadCurrent(token) ||
        ((token.held || retry) && crm.state.checking &&
            crm.generation === token.generation + (token.held ? 0 : 1)));
}

function isRecipientRetryInScope(crm, token) {
    return !crm.isReadDegraded() && isHistoryOwnerScopeCurrent(crm, token) &&
        crm.generation === token.generation;
}

function canStartRecipientRetry(crm, token) {
    return isRecipientRetryInScope(crm, token) ||
        (!crm.isReadDegraded() && isLiveHistoryLoad(crm, token, true));
}

function isRecipientRetryCurrent(crm, token) {
    return !crm.isReadDegraded() && (isLiveHistoryLoad(crm, token) ||
        (isHistoryScopeCurrent(crm, token) && crm.generation === token.generation &&
            (crm.state.checkingOnlineBoot ||
                (token.onlineBoot && !crm.state.checking && !crm.state.awaitingScope))));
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
            if (before == null && after == null && around == null && isUnfiltered(params.fetch_params) &&
                !thread.persistentMessages.length &&
                data.DataResponse?.some(({ id, messages }) => id === requestId && Array.isArray(messages))) {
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
            if (directlyRetired(model, row) || (model === "DataResponse" && retiredRequests.has(row.id))) {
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

function normalizeColdNote(body) {
    body = htmlEscape(body);
    for (const [codepoints, ...aliases] of JSON.parse(COLD_NOTE_EMOJIS)) {
        for (const alias of aliases) {
            const source = htmlEscape(alias);
            if (body.includes(source)) {
                const match = new RegExp(`(\\s|^)(${escapeRegExp(source)})(?=\\s|$|<)`, "g");
                body = htmlReplace(body, match, (_, prefix) => prefix + codepoints);
            }
        }
    }
    return body;
}

function showPendingNote(thread, key, text, state) {
    const notes = pendingNotes.get(thread) ?? new Map();
    pendingNotes.set(thread, notes);
    let pending = notes.get(key);
    if (!pending) {
        const { store } = thread;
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
}

patch(Message.prototype, {
    computeIsEmpty() {
        return !this.crmOfflineNoteState && super.computeIsEmpty(...arguments);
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
        if (!(error instanceof ConnectionLostError || error instanceof RetiredCrmThreadError) && isCurrent()) {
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
            result = await super.fetchMessagesData(...arguments);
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
        const token = beginLiveHistoryLoad(crm, id);
        if (name === THREAD_MESSAGES && isUnfiltered(params.fetch_params)) {
            token.requestOrder = nextHistoryRequestOrder();
        }
        historyRequests.set(request, token);
        return super.fetchStoreData(name, request, options);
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

    _fetchStoreDataRpc(fetchParams) {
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
        if (
            crm.canCapture() &&
            sent.some(([, params]) => historyRequests.has(params) && isUnfiltered(params.fetch_params))
        ) {
            xhr = new browser.XMLHttpRequest();
            response = rpc(
                "/mail/store",
                { fetch_params: sent, context: user.context },
                { silent: this.fetchSilent, xhr }
            );
        } else {
            response = sent.length ? super._fetchStoreDataRpc(sent) : Promise.resolve({});
        }
        let recovered;
        let retryTokens;
        if (sent.some(requestsCrmRecipients)) {
            const context = user.context;
            const silent = this.fetchSilent;
            const sameCompanies = () => context.allowed_company_ids === user.context.allowed_company_ids;
            const send = (fetch_params) => rpc("/mail/store", { fetch_params, context }, { silent });
            response = response.catch(async (error) => {
                if (error.exceptionName !== ACCESS_ERROR || !sameCompanies() || !sent.every(([, params]) => {
                    const token = historyRequests.get(params);
                    return !token || canStartRecipientRetry(crm, token);
                })) {
                    throw error;
                }
                xhr = undefined;
                retryTokens = new Map();
                for (const [, params] of sent) {
                    const token = historyRequests.get(params);
                    if (token) {
                        retryTokens.set(params, beginLiveHistoryLoad(crm, token.historyId));
                    }
                }
                const isRetryInScope = () => sameCompanies() &&
                    [...retryTokens.values()].every((token) => isRecipientRetryInScope(crm, token));
                const data = await recoverCrmRecipients(sent, send, isRetryInScope, error);
                if (crm.canCapture()) {
                    recovered = structuredClone(data);
                }
                return data;
            });
        }
        return response.then((data) => {
            historyReplies.set(data, { requests, sent, xhr, recovered, retryTokens, savedAt: Date.now() });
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
        const delivered = sentRetired.length ? fenceHistoryReply(this, data, sent, sentRetired) : data;
        const empty = requests.flatMap(([, , id]) =>
            id !== undefined && !delivered.DataResponse?.some((row) => row.id === id)
                ? [{ id, _resolve: true, count: 0, messages: [] }]
                : []
        );
        const result = super.insert(
            empty.length
                ? { ...delivered, DataResponse: [...(delivered.DataResponse ?? []), ...empty] }
                : delivered,
            options
        );
        if (crm.state.checking) {
            recordLiveHistory(this, crm, delivered, requests.filter((request) => sent.includes(request)), getLiveToken);
        }
        if ((xhr || recovered) && crm.canCapture()) {
            let source = recovered;
            for (const [name, params, requestId] of requests) {
                const token = historyRequests.get(params);
                if (!isHistoryScopeCurrent(crm, token) || !crm.isLoadCurrent(token) ||
                    !isUnfiltered(params.fetch_params)) {
                    continue;
                }
                void crm.capture(
                    "saveHistory",
                    () => {
                        if (!isHistoryScopeCurrent(crm, token)) {
                            return;
                        }
                        source ??= JSON.parse(xhr.responseText).result;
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
                ).then((saved) => {
                    if (saved && isLiveHistoryLoad(crm, token) && isSavedThread(crm, token.historyId)) {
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
        const params = degraded && !emojiLoader.loaded
            ? this.getColdCrmNotePostParams(body, postData, thread)
            : await super.getMessagePostParams(...arguments);
        const text = composerNoteTexts.get(postData) ?? (typeof body === "string" ? body.trim() : undefined);
        if (text !== undefined) {
            noteTextsByRequest.set(params, text);
        }
        return params;
    },

    getColdCrmNotePostParams(body, postData, thread) {
        const { attachments, cannedResponseIds, emailAddSignature, mentionedPartners, mentionedRoles, subject } =
            postData;
        if (attachments?.length) {
            throw offlineRefusal("needs_connection");
        }
        const mentions = this.getMentionsFromText(body, { mentionedPartners, mentionedRoles, thread });
        if (mentions?.partners.length || mentions?.roles.length || mentions?.specialMentions.length) {
            throw offlineRefusal("needs_connection");
        }
        const params = {
            thread_id: thread.id,
            thread_model: thread.model,
            post_data: {
                body: normalizeColdNote(body),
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
            const answer = await submitCrmOperation(crm, crm.offline, op, {
                send: () => rpc(NOTE_ROUTE, params, { silent: true }),
            });
            if (answer.refused) {
                throw answer.error;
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

async function readPendingActivityEntries(crm, leadId) {
    const scope = crm.reviewLeadScope();
    if (!scope) {
        return [];
    }
    await crm.refreshEntries(crm.offline.keyedRevision());
    if (crm.reviewLeadScope() !== scope) {
        return [];
    }
    if (!crm.queueProjection) {
        return crm.state.entries.filter(({ value }) => value?.activityLeadId === leadId);
    }
    const keys = crm.getTargetEntries([leadId])
        .filter(({ route, state }) => route.action === "activity_done" && state === "pending")
        .map(({ key }) => key);
    if (!keys.length) {
        return [];
    }
    const entries = await crm.offline.keyedEntries(CRM_OFFLINE_HANDLER, { keys });
    return crm.reviewLeadScope() === scope ? entries : [];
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
            this.props.type === "note" && crmDraftService(this)?.isDegraded() &&
            this.suggestion.detection.delimiter === SUGGESTION_DELIMITERS.EMOJI && !emojiLoader.loaded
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
        return save({
            composerHtml: composer.composerHtml,
            emailAddSignature: true,
            replyToMessageId: composer.replyToMessage?.id,
        }, false);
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
            !draft || status(this) === "destroyed" || !scope.isCurrent() ||
            this.props.composer !== composer || composer.composerHtml !== composerHtml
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
        const isCrmChatterNote = crmOffline && inChatter && this.webComposerProps?.withMessageFields &&
            this.thread?.model === LEAD && postData.isNote;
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
            const pendingForLead = crm.getTargetEntries([this.res_id]).some(
                ({ route, state }) => route.action === "activity_done" && state === "pending"
            );
            if (crm.ownerActive && (crm.isDegraded() || pendingForLead)) {
                const generation = crm.generation;
                const entries = await readPendingActivityEntries(crm, this.res_id);
                if (!crm.isCurrent(generation)) {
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
                throw answer.error;
            }
            if (answer.queued) {
                if (answer.entry) {
                    await crm.refreshEntries(crm.offline.keyedRevision());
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
        if (!crm) {
            return;
        }
        let pendingRead;
        let noteRead;
        let refreshRequest = null;
        if (crmFormController && this.threadModel() === LEAD) {
            const id = this.threadId();
            if (id && withheldFormHistory.get(crmFormController) === id && !chatter.fetchThreadData) {
                refreshRequest = markRaw({ id });
            }
            withheldFormHistory.delete(crmFormController);
            onWillUnmount(() => {
                const id = this.threadId();
                if (id && crmFormController.getOfflineLeadHelper()?.reason === "held_read") {
                    withheldFormHistory.set(crmFormController, id);
                }
            });
        }
        this.crmHistoryRefreshRequest = signal(refreshRequest);
        this.crmHistoryReplacement = signal(null);
        this.crmHistoryRestoring = signal(null);
        this.crmOfflineActivityRefresh = signal(null);
        this.crmPendingActivities = signal(null);
        useOnChange(
            () => {
                const thread = this.thread();
                const active = canShowPending(thread, crm);
                return [
                    thread,
                    active && crm.reviewLeadScope(),
                    active && crm.offline.keyedRevision(),
                    active && !crm.isReadDegraded(),
                ];
            },
            async (thread, scope, revision, online) => {
                const read = (pendingRead = {});
                const previous = this.crmPendingActivities();
                if (!scope || previous?.thread !== thread) {
                    this.crmPendingActivities.set(null);
                    this.crmOfflineActivityRefresh.set(null);
                }
                if (!scope) {
                    return;
                }
                const entries = await readPendingActivityEntries(crm, thread.id);
                if (pendingRead === read && status(this) !== "destroyed" &&
                    this.thread() === thread && crm.reviewLeadScope() === scope &&
                    crm.offline.keyedRevision() === revision) {
                    const prior = previous?.thread === thread ? previous : undefined;
                    this.crmPendingActivities.set(this.syncOfflineActivities(thread, entries, prior, online));
                }
            }
        );
        useOnChange(
            () => {
                const thread = this.thread();
                const readable = crm.canReadNoteThread(thread);
                return [thread, readable && crm.reviewLeadScope(), readable && crm.offline.keyedRevision(),
                    readable && crm.state.entries];
            },
            async (thread, scope, revision) => {
                const read = (noteRead = {});
                if (!scope) {
                    syncPendingNotes(thread, []);
                    return;
                }
                const entries = await crm.getChatterEntries(thread.id);
                if (noteRead === read && status(this) !== "destroyed" && this.thread() === thread && crm.canReadNoteThread(thread) &&
                    crm.reviewLeadScope() === scope && crm.offline.keyedRevision() === revision) {
                    const notes = entries.filter(({ action, state, key }) =>
                        action === "note" && ["pending", "rejected"].includes(state) &&
                        !crm.offline.isKeyedFirstAttempt(key)
                    );
                    syncPendingNotes(thread, notes.map(({ key, state, input }) => ({
                        key, state, text: input?.noteText ?? "",
                    })));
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
                const online = id && !crm.isReadDegraded() && !crm.state.checking && !crm.state.awaitingScope;
                const thread = online && !request && this.thread();
                const saved = thread?.model === LEAD && thread.id === id &&
                    (thread.crmOfflineHistoryState || thread.crmOfflineActivities);
                return [id, request, online, Boolean(saved)];
            },
            (id, request, online, saved) => {
                if (request && online && request.id === id) {
                    queueMicrotask(() => this.replaceCrmHistory(request));
                } else if ((request && request.id !== id) || saved) {
                    queueMicrotask(() => {
                        if (status(this) === "destroyed" || this.crmHistoryRefreshRequest() !== request) {
                            return;
                        }
                        if (request && (this.threadModel() !== LEAD || request.id !== this.threadId())) {
                            this.crmHistoryRefreshRequest.set(null);
                        } else if (saved && this.threadId() === id && this.threadModel() === LEAD) {
                            this.crmHistoryRefreshRequest.set({ id });
                        }
                    });
                }
            }
        );
        this.crmRetiredNotes = new Map();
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
                const request = markRaw({ id });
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
                this.thread()?.eq(thread) && thread?.id === leadId &&
                crm.canReadNoteThread(thread) && !crm.isDegraded() && crm.isCurrent(generation);
            if (isCurrent() && !thread.messages.some(({ id }) => id === messageId)) {
                void fetchRetiredNote(thread, messageId, isCurrent);
            }
        }
    },

    get activities() {
        const activities = super.activities;
        const { crmOffline: crm } = this.env;
        const thread = this.thread();
        if (!activities.length || !canShowPending(thread, crm)) {
            return activities;
        }
        const current = this.crmPendingActivities();
        const pending = new Set(current?.thread === thread ? current.pending.values() : []);
        const refresh = this.crmOfflineActivityRefresh();
        const refreshingIds = refresh?.thread === thread ? refresh.ids : null;
        return activities.filter((activity) => !pending.has(activity.id) && !refreshingIds?.has(activity.id));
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
                void this.load(thread, this.initialRequestList).then(() => {
                    if (this.crmOfflineActivityRefresh() === refresh) {
                        this.crmOfflineActivityRefresh.set(
                            crm.isDegraded() ? { ...refresh, deferred: true } : null
                        );
                    }
                });
            }
        }
        return { thread, pending };
    },

    async replaceCrmHistory(request, { saved = false } = {}) {
        const { crmOffline: crm } = this.env;
        const { id } = request;
        if (
            status(this) === "destroyed" || this.crmHistoryRefreshRequest() !== request ||
            this.threadModel() !== LEAD || this.threadId() !== id ||
            (saved ? !crm.canUseSavedData() : crm.isDegraded())
        ) {
            return;
        }
        const token = crm.beginHistoryLoad(id);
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
        try {
            const [messages] = await Promise.all([
                thread.fetchMessages({ routeParams: this.messageFetchRouteParams }),
                this.load(thread, this.requestList),
            ]);
            if (
                this.crmHistoryRefreshRequest() === request && this.crmHistoryReplacement() === token &&
                this.thread()?.eq(thread) && crm.isLoadCurrent(token) && !crm.isDegraded()
            ) {
                thread.messages = messages;
                thread.loadOlder = messages.length === thread.initialFetchLimit;
                thread.loadNewer = false;
                thread._enrichMessagesWithTransient();
                thread.crmOfflineHistoryState = undefined;
                thread.crmOfflineActivities = undefined;
                this.crmHistoryRefreshRequest.set(null);
                this.fetchCrmRetiredNotes(thread);
            }
        } catch (error) {
            if (!(error instanceof ConnectionLostError || error instanceof RetiredCrmThreadError)) {
                throw error;
            }
        } finally {
            if (this.crmHistoryReplacement() === token) {
                this.crmHistoryReplacement.set(null);
            }
        }
    },

    async load(thread, requestList) {
        const { crmOffline: crm } = this.env;
        if (thread?.model !== LEAD || !thread.id || !crm) {
            return super.load(...arguments);
        }
        const readDegraded = () => crm.isReadDegraded?.() ?? crm.isDegraded();
        if (!readDegraded()) {
            try {
                return await super.load(...arguments);
            } catch (error) {
                if (!(error instanceof ConnectionLostError) || !readDegraded()) {
                    throw error;
                }
            }
        }
        const isMounted = () =>
            status(this) !== "destroyed" && thread.exists() && this.thread()?.eq(thread);
        if (!isMounted()) {
            return;
        }
        const loadsMessages = requestList.includes("messages");
        const token = crm.beginHistoryLoad(thread.id);
        if (loadsMessages) {
            this.crmHistoryRestoring.set(token);
        }
        try {
            await restoreThread(this.store, crm, thread.id, requestList);
            if (!isMounted() || !loadsMessages || !isSavedThread(crm, thread.id)) {
                return;
            }
            const messages = await thread.fetchMessages({ routeParams: this.messageFetchRouteParams });
            if (
                isMounted() && this.crmHistoryRestoring() === token &&
                crm.isLoadCurrent(token) && isSavedThread(crm, thread.id)
            ) {
                thread.messages = messages;
                thread.loadOlder = messages.length === thread.initialFetchLimit;
                thread.loadNewer = false;
                thread._enrichMessagesWithTransient();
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

    crmOfflineHistory() {
        const { crmOffline: crm } = this.env;
        const thread = this.thread();
        if (thread?.model !== LEAD || !thread.id || !crm) {
            return;
        }
        const history = thread.crmOfflineHistoryState;
        const activities = thread.crmOfflineActivities;
        const degraded = crm.isReadDegraded();
        if (crm.isLeadRevoked(thread.id) || (!degraded && thread.hasReadAccess === false)) {
            return { withheld: "unavailable" };
        }
        const freshDuringCheck = crm.state.checking && !degraded && thread.exists() &&
            [thread.crmLiveHistoryAccess, thread.crmLiveHistoryPage].every(
                (token) => token && isLiveHistoryLoad(crm, token)
            );
        if (
            ((crm.state.checking || crm.state.awaitingScope) && !freshDuringCheck) ||
            this.crmHistoryReplacement()?.historyId === thread.id ||
            (!degraded && (this.crmHistoryRefreshRequest()?.id === thread.id || history || activities)) ||
            (degraded && !isSavedThread(crm, thread.id))
        ) {
            return { withheld: "refreshing" };
        }
        if (!degraded) {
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

patch(MailThread.prototype, {
    crmOfflineTimeline(messages) {
        const { crmOffline: crm } = this.env;
        const { thread, order } = this.props;
        if (!this.env.inChatter || order !== "desc" || !crm?.isReadDegraded() || thread.model !== LEAD) {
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

/**
 * UNICODE, INC. LICENSE AGREEMENT - DATA FILES AND SOFTWARE
 *
 * See Terms of Use <https://www.unicode.org/copyright.html>
 * for definitions of Unicode Inc.’s Data Files and Software.
 *
 * NOTICE TO USER: Carefully read the following legal agreement.
 * BY DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING UNICODE INC.'S
 * DATA FILES ("DATA FILES"), AND/OR SOFTWARE ("SOFTWARE"),
 * YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
 * TERMS AND CONDITIONS OF THIS AGREEMENT.
 * IF YOU DO NOT AGREE, DO NOT DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE
 * THE DATA FILES OR SOFTWARE.
 *
 * COPYRIGHT AND PERMISSION NOTICE
 *
 * Copyright © 1991-2022 Unicode, Inc. All rights reserved.
 * Distributed under the Terms of Use in https://www.unicode.org/copyright.html.
 *
 * Permission is hereby granted, free of charge, to any person obtaining
 * a copy of the Unicode data files and any associated documentation
 * (the "Data Files") or Unicode software and any associated documentation
 * (the "Software") to deal in the Data Files or Software
 * without restriction, including without limitation the rights to use,
 * copy, modify, merge, publish, distribute, and/or sell copies of
 * the Data Files or Software, and to permit persons to whom the Data Files
 * or Software are furnished to do so, provided that either
 * (a) this copyright and permission notice appear with all copies
 * of the Data Files or Software, or
 * (b) this copyright and permission notice appear in associated
 * Documentation.
 *
 * THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF
 * ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT OF THIRD PARTY RIGHTS.
 * IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS
 * NOTICE BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL
 * DAMAGES, OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE,
 * DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
 * TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
 * PERFORMANCE OF THE DATA FILES OR SOFTWARE.
 *
 * Except as contained in this notice, the name of a copyright holder
 * shall not be used in advertising or otherwise to promote the sale,
 * use or other dealings in these Data Files or Software without prior
 * written authorization of the copyright holder.
 */
// Ordered shortcode and emoticon projection of web’s canonical emoji data.
const COLD_NOTE_EMOJIS = `[["😀",":grinning:"],["😃",":smiley:",":D",":-D","=D"],["😄",":smile:"],["😁",":grin:"],["😆",":laughing:","xD","XD"],
    ["😅",":sweat_smile:"],["🤣",":rofl:"],["😂",":joy:",":jpp:","x'D"],["🙂",":slight_smile:"],["🙃",":upside_down:"],
    ["😉",":wink:",";)",";-)"],["😊",":smiling_face_with_smiling_eyes:",":)",":-)","=)",":]"],
    ["😇",":innocent:",":halo:","o:)"],["🥰",":smiling_face_with_hearts:"],["😍",":heart_eyes:",":heart_eyes"],
    ["🤩",":star_struck:"],["😘",":kissing_heart:",":*",":-*"],["😗",":kissing:"],["😚",":kissing_closed_eyes:"],
    ["😙",":kissing_smiling_eyes:"],["😋",":yum:"],["😛",":stuck_out_tongue:",":p",":P",":-p",":-P","=P"],
    ["😜",":stuck_out_tongue_winking_eye:",";p",";P"],["🤪",":zany:"],
    ["😝",":stuck_out_tongue_closed_eyes:","xp","xP"],["🤑",":money_mouth:"],["🤗",":hugging_face:"],
    ["🤭",":hand_over_mouth:"],["🤫",":shush:"],["🤔",":thinking:"],["🤐",":zipper_mouth:"],
    ["🤨",":raised_eyebrow:",":skeptic:"],["😐",":neutral:",":|",":-|"],["😑",":expressionless:"],["😶",":no_mouth:"],
    ["😏",":smirk:"],["😒",":unamused_face:"],["🙄",":face_with_rolling_eyes:"],["😬",":grimacing_face:"],
    ["🤥",":lying_face:"],["😌",":relieved_face:"],["😔",":pensive_face:"],["😪",":sleepy_face:"],
    ["🤤",":drooling_face:"],["😴",":sleeping_face:"],["😷",":face_with_medical_mask:"],
    ["🤒",":face_with_thermometer:"],["🤕",":face_with_head-bandage:"],["🤢",":nauseated_face:"],
    ["🤮",":face_vomiting:"],["🤧",":sneezing_face:"],["🥵",":hot_face:"],["🥶",":cold_face:"],["🥴",":woozy_face:"],
    ["😵",":face_with_crossed-out_eyes:"],["🤯",":exploding_head:"],["🤠",":cowboy_hat_face:"],
    ["🥳",":partying_face:"],["😎",":smiling_face_with_sunglasses:","8)","B-)","8-)"],["🤓",":nerd_face:"],
    ["🧐",":face_with_monocle:"],["😕",":confused_face:",":/",":-/"],["😟",":worried_face:"],
    ["🙁",":slightly_frowning_face:"],["😮",":face_with_open_mouth:"],["😯",":hushed_face:"],
    ["😲",":astonished_face:",":O",":-O",":o",":-o"],["😳",":flushed_face:","o_o"],["🥺",":pleading_face:"],
    ["😦",":frowning_face_with_open_mouth:"],["😧",":anguished_face:"],["😨",":fearful_face:",":'o"],
    ["😰",":anxious_face_with_sweat:"],["😥",":sad_but_relieved_face:"],["😢",":crying_face:",":'("],
    ["😭",":loudly_crying_face:",":'-(",":\\"("],["😱",":face_screaming_in_fear:",":@"],["😖",":confounded_face:"],
    ["😣",":persevering_face:"],["😞",":disappointed_face:",":("],["😓",":downcast_face_with_sweat:"],
    ["😩",":weary_face:"],["😫",":tired_face:"],["🥱",":yawning_face:"],
    ["😤",":face_with_steam_from_nose:",":triumph:"],["😡",":enraged_face:"],["😠",":angry_face:","3:(",">:("],
    ["🤬",":face_with_symbols_on_mouth:"],["😈",":smiling_face_with_horns:","3:)",">:)"],
    ["👿",":angry_face_with_horns:"],["💀",":skull:",":skull"],["☠️",":skull_and_crossbones:"],
    ["💩",":pile_of_poo:",":poop"],["🤡",":clown_face:"],["👹",":ogre:"],["👺",":goblin:"],["👻",":ghost:",":ghost"],
    ["👽",":alien:",":et",":alien"],["👾",":alien_monster:"],["🤖",":robot:"],["😺",":grinning_cat:",":kitten"],
    ["😸",":grinning_cat_with_smiling_eyes:"],["😹",":cat_with_tears_of_joy:"],
    ["😻",":smiling_cat_with_heart-eyes:"],["😼",":cat_with_wry_smile:"],["😽",":kissing_cat:"],["🙀",":weary_cat:"],
    ["😿",":crying_cat:"],["😾",":pouting_cat:"],["🙈",":see_no_evil:",":see-no-evil_monkey:",":no_see"],
    ["🙉",":hear_no_evil:",":hear-no-evil_monkey:",":no_hear"],
    ["🙊",":speak_no_evil:",":speak-no-evil_monkey:",":no_speak"],["💋",":kiss_mark:"],["💌",":love_letter:"],
    ["💘",":heart_with_arrow:"],["💝",":heart_with_ribbon:"],["💖",":sparkling_heart:"],["💗",":growing_heart:"],
    ["💓",":beating_heart:"],["💞",":revolving_hearts:"],["💕",":two_hearts:"],["💟",":heart_decoration:"],
    ["❣️",":heart_exclamation:"],["💔",":broken_heart:","</3","&lt;/3"],["❤️",":red_heart:","<3","&lt;3",":heart"],
    ["🧡",":orange_heart:"],["💛",":yellow_heart:"],["💚",":green_heart:"],["💙",":blue_heart:"],
    ["💜",":purple_heart:"],["🤎",":brown_heart:"],["🖤",":black_heart:"],["🤍",":white_heart:"],
    ["💯",":100:",":hundred_points:"],["💢",":anger_symbol:"],["💥",":collision:"],["💫",":dizzy:"],
    ["💦",":sweat_droplets:"],["💨",":dashing_away:"],["🕳️",":hole:"],["💣",":bomb:"],["💬",":speech_balloon:"],
    ["👁️‍🗨️",":eye_in_speech_bubble:"],["🗨️",":left_speech_bubble:"],["🗯️",":right_anger_bubble:"],
    ["💭",":thought_balloon:"],["💤",":ZZZ:"],["👋",":wave:",":waving_hand:"],["🤚",":raised_back_of_hand:"],
    ["🖐️",":hand_with_fingers_splayed:"],["✋",":raised_hand:"],["🖖",":vulcan_salute:"],["👌",":OK_hand:",":ok"],
    ["🤏",":pinching_hand:"],["✌️",":victory_hand:"],["🤞",":crossed_fingers:"],["🤟",":love-you_gesture:"],
    ["🤘",":sign_of_the_horns:"],["🤙",":call_me_hand:"],["👈",":backhand_index_pointing_left:"],
    ["👉",":backhand_index_pointing_right:"],["👆",":backhand_index_pointing_up:"],["🖕",":middle_finger:"],
    ["👇",":backhand_index_pointing_down:"],["☝️",":index_pointing_up:"],["👍",":+1:",":thumbs_up:",":+1"],
    ["👎",":thumbs_down:",":-1"],["✊",":raised_fist:"],["👊",":oncoming_fist:"],["🤛",":left-facing_fist:"],
    ["🤜",":right-facing_fist:"],["👏",":clapping_hands:"],["🙌",":raising_hands:"],["👐",":open_hands:"],
    ["🤲",":palms_up_together:"],["🤝",":handshake:"],["🙏",":pray:",":folded_hands:"],["✍️",":writing_hand:"],
    ["💅",":nail_polish:"],["🤳",":selfie:"],["💪",":flexed_biceps:",":muscle:"],["🦾",":mechanical_arm:"],
    ["🦿",":mechanical_leg:"],["🦵",":leg:"],["🦶",":foot:"],["👂",":ear:"],["🦻",":ear_with_hearing_aid:"],
    ["👃",":nose:"],["🧠",":brain:"],["🦷",":tooth:"],["🦴",":bone:"],["👀",":eyes:"],["👁️",":eye:"],["👅",":tongue:"],
    ["👄",":mouth:"],["👶",":baby:"],["🧒",":child:"],["👦",":boy:"],["👧",":girl:"],["🧑",":person:"],
    ["👱",":person:_blond_hair:"],["👨",":man:"],["🧔",":person:_beard:"],["👨‍🦰",":man:_red_hair:"],
    ["👨‍🦱",":man:_curly_hair:"],["👨‍🦳",":man:_white_hair:"],["👨‍🦲",":man:_bald:"],["👩",":woman:"],
    ["👩‍🦰",":woman:_red_hair:"],["👩‍🦱",":woman:_curly_hair:"],["👩‍🦳",":woman:_white_hair:"],
    ["👩‍🦲",":woman:_bald:"],["👱‍♀️",":woman:_blond_hair:"],["👱‍♂️",":man:_blond_hair:"],["🧓",":older_person:"],
    ["👴",":old_man:"],["👵",":old_woman:"],["🙍",":person_frowning:"],["🙍‍♂️",":man_frowning:"],
    ["🙍‍♀️",":woman_frowning:"],["🙎",":person_pouting:"],["🙎‍♂️",":man_pouting:"],["🙎‍♀️",":woman_pouting:"],
    ["🙅",":person_gesturing_NO:"],["🙅‍♂️",":man_gesturing_NO:"],["🙅‍♀️",":woman_gesturing_NO:"],
    ["🙆",":person_gesturing_OK:"],["🙆‍♂️",":man_gesturing_OK:"],["🙆‍♀️",":woman_gesturing_OK:"],
    ["💁",":person_tipping_hand:"],["💁‍♂️",":man_tipping_hand:"],["💁‍♀️",":woman_tipping_hand:"],
    ["🙋",":person_raising_hand:"],["🙋‍♂️",":man_raising_hand:"],["🙋‍♀️",":woman_raising_hand:"],
    ["🧏",":deaf_person:"],["🧏‍♂️",":deaf_man:"],["🧏‍♀️",":deaf_woman:"],["🙇",":person_bowing:"],
    ["🙇‍♂️",":man_bowing:"],["🙇‍♀️",":woman_bowing:"],["🤦",":person_facepalming:"],["🤦‍♂️",":man_facepalming:"],
    ["🤦‍♀️",":woman_facepalming:"],["🤷",":person_shrugging:"],["🤷‍♂️",":man_shrugging:"],
    ["🤷‍♀️",":woman_shrugging:"],["👨‍⚕️",":man_health_worker:"],["👩‍⚕️",":woman_health_worker:"],
    ["👨‍🎓",":man_student:"],["👩‍🎓",":woman_student:"],["👨‍🏫",":man_teacher:"],["👩‍🏫",":woman_teacher:"],
    ["👨‍⚖️",":man_judge:"],["👩‍⚖️",":woman_judge:"],["👨‍🌾",":man_farmer:"],["👩‍🌾",":woman_farmer:"],
    ["👨‍🍳",":man_cook:"],["👩‍🍳",":woman_cook:"],["👨‍🔧",":man_mechanic:"],["👩‍🔧",":woman_mechanic:"],
    ["👨‍🏭",":man_factory_worker:"],["👩‍🏭",":woman_factory_worker:"],["👨‍💼",":man_office_worker:"],
    ["👩‍💼",":woman_office_worker:"],["👨‍🔬",":man_scientist:"],["👩‍🔬",":woman_scientist:"],
    ["👨‍💻",":man_technologist:"],["👩‍💻",":woman_technologist:"],["👨‍🎤",":man_singer:"],["👩‍🎤",":woman_singer:"],
    ["👨‍🎨",":man_artist:"],["👩‍🎨",":woman_artist:"],["👨‍✈️",":man_pilot:"],["👩‍✈️",":woman_pilot:"],
    ["👨‍🚀",":man_astronaut:"],["👩‍🚀",":woman_astronaut:"],["👨‍🚒",":man_firefighter:"],
    ["👩‍🚒",":woman_firefighter:"],["👮",":police_officer:"],["👮‍♂️",":man_police_officer:"],
    ["👮‍♀️",":woman_police_officer:"],["🕵️",":detective:"],["🕵️‍♂️",":man_detective:"],
    ["🕵️‍♀️",":woman_detective:"],["💂",":guard:"],["💂‍♂️",":man_guard:"],["💂‍♀️",":woman_guard:"],
    ["👷",":construction_worker:"],["👷‍♂️",":man_construction_worker:"],["👷‍♀️",":woman_construction_worker:"],
    ["🤴",":prince:"],["👸",":princess:"],["👳",":person_wearing_turban:",":turban"],["👳‍♂️",":man_wearing_turban:"],
    ["👳‍♀️",":woman_wearing_turban:"],["👲",":person_with_skullcap:"],["🧕",":woman_with_headscarf:"],
    ["🤵",":person_in_tuxedo:"],["👰",":person_with_veil:"],["🤰",":pregnant_woman:"],["🤱",":breast-feeding:"],
    ["👼",":baby_angel:"],["🎅",":Santa_Claus:"],["🤶",":Mrs._Claus:"],["🦸",":superhero:"],
    ["🦸‍♂️",":man_superhero:"],["🦸‍♀️",":woman_superhero:"],["🦹",":supervillain:"],["🦹‍♂️",":man_supervillain:"],
    ["🦹‍♀️",":woman_supervillain:"],["🧙",":mage:"],["🧙‍♂️",":man_mage:"],["🧙‍♀️",":woman_mage:"],["🧚",":fairy:"],
    ["🧚‍♂️",":man_fairy:"],["🧚‍♀️",":woman_fairy:"],["🧛",":vampire:"],["🧛‍♂️",":man_vampire:"],
    ["🧛‍♀️",":woman_vampire:"],["🧜",":merperson:"],["🧜‍♂️",":merman:"],["🧜‍♀️",":mermaid:"],["🧝",":elf:"],
    ["🧝‍♂️",":man_elf:"],["🧝‍♀️",":woman_elf:"],["🧞",":genie:"],["🧞‍♂️",":man_genie:"],["🧞‍♀️",":woman_genie:"],
    ["🧟",":zombie:"],["🧟‍♂️",":man_zombie:"],["🧟‍♀️",":woman_zombie:"],["💆",":person_getting_massage:"],
    ["💆‍♂️",":man_getting_massage:"],["💆‍♀️",":woman_getting_massage:"],["💇",":person_getting_haircut:"],
    ["💇‍♂️",":man_getting_haircut:"],["💇‍♀️",":woman_getting_haircut:"],["🚶",":person_walking:"],
    ["🚶‍♂️",":man_walking:"],["🚶‍♀️",":woman_walking:"],["🧍",":person_standing:"],["🧍‍♂️",":man_standing:"],
    ["🧍‍♀️",":woman_standing:"],["🧎",":person_kneeling:"],["🧎‍♂️",":man_kneeling:"],["🧎‍♀️",":woman_kneeling:"],
    ["👨‍🦯",":man_with_white_cane:"],["👩‍🦯",":woman_with_white_cane:"],["👨‍🦼",":man_in_motorized_wheelchair:"],
    ["👩‍🦼",":woman_in_motorized_wheelchair:"],["👨‍🦽",":man_in_manual_wheelchair:"],
    ["👩‍🦽",":woman_in_manual_wheelchair:"],["🏃",":person_running:",":run"],["🏃‍♂️",":man_running:"],
    ["🏃‍♀️",":woman_running:"],["💃",":woman_dancing:"],["🕺",":man_dancing:"],["🕴️",":person_in_suit_levitating:"],
    ["👯",":people_with_bunny_ears:"],["👯‍♂️",":men_with_bunny_ears:"],["👯‍♀️",":women_with_bunny_ears:"],
    ["🧖",":person_in_steamy_room:"],["🧖‍♂️",":man_in_steamy_room:"],["🧖‍♀️",":woman_in_steamy_room:"],
    ["🧗",":person_climbing:"],["🧗‍♂️",":man_climbing:"],["🧗‍♀️",":woman_climbing:"],["🤺",":person_fencing:"],
    ["🏇",":horse_racing:"],["⛷️",":skier:"],["🏂",":snowboarder:"],["🏌️",":person_golfing:"],
    ["🏌️‍♂️",":man_golfing:"],["🏌️‍♀️",":woman_golfing:"],["🏄",":person_surfing:"],["🏄‍♂️",":man_surfing:"],
    ["🏄‍♀️",":woman_surfing:"],["🚣",":person_rowing_boat:"],["🚣‍♂️",":man_rowing_boat:"],
    ["🚣‍♀️",":woman_rowing_boat:"],["🏊",":person_swimming:"],["🏊‍♂️",":man_swimming:"],
    ["🏊‍♀️",":woman_swimming:"],["⛹️",":person_bouncing_ball:"],["⛹️‍♂️",":man_bouncing_ball:"],
    ["⛹️‍♀️",":woman_bouncing_ball:"],["🏋️",":person_lifting_weights:"],["🏋️‍♂️",":man_lifting_weights:"],
    ["🏋️‍♀️",":woman_lifting_weights:"],["🚴",":person_biking:"],["🚴‍♂️",":man_biking:"],["🚴‍♀️",":woman_biking:"],
    ["🚵",":person_mountain_biking:"],["🚵‍♂️",":man_mountain_biking:"],["🚵‍♀️",":woman_mountain_biking:"],
    ["🤸",":person_cartwheeling:"],["🤸‍♂️",":man_cartwheeling:"],["🤸‍♀️",":woman_cartwheeling:"],
    ["🤼",":people_wrestling:"],["🤼‍♂️",":men_wrestling:"],["🤼‍♀️",":women_wrestling:"],
    ["🤽",":person_playing_water_polo:"],["🤽‍♂️",":man_playing_water_polo:"],["🤽‍♀️",":woman_playing_water_polo:"],
    ["🤾",":person_playing_handball:"],["🤾‍♂️",":man_playing_handball:"],["🤾‍♀️",":woman_playing_handball:"],
    ["🤹",":person_juggling:"],["🤹‍♂️",":man_juggling:"],["🤹‍♀️",":woman_juggling:"],
    ["🧘",":person_in_lotus_position:"],["🧘‍♂️",":man_in_lotus_position:"],["🧘‍♀️",":woman_in_lotus_position:"],
    ["🛀",":person_taking_bath:"],["🛌",":person_in_bed:"],["🧑‍🤝‍🧑",":people_holding_hands:"],
    ["👭",":women_holding_hands:"],["👫",":woman_and_man_holding_hands:"],["👬",":men_holding_hands:"],
    ["💏",":kiss:"],["👩‍❤️‍💋‍👨",":kiss:_woman,_man:"],["👨‍❤️‍💋‍👨",":kiss:_man,_man:"],
    ["👩‍❤️‍💋‍👩",":kiss:_woman,_woman:"],["💑",":couple_with_heart:"],["👩‍❤️‍👨",":couple_with_heart:_woman,_man:"],
    ["👨‍❤️‍👨",":couple_with_heart:_man,_man:"],["👩‍❤️‍👩",":couple_with_heart:_woman,_woman:"],["👪",":family:"],
    ["👨‍👩‍👦",":family:_man,_woman,_boy:"],["👨‍👩‍👧",":family:_man,_woman,_girl:"],
    ["👨‍👩‍👧‍👦",":family:_man,_woman,_girl,_boy:"],["👨‍👩‍👦‍👦",":family:_man,_woman,_boy,_boy:"],
    ["👨‍👩‍👧‍👧",":family:_man,_woman,_girl,_girl:"],["👨‍👨‍👦",":family:_man,_man,_boy:"],
    ["👨‍👨‍👧",":family:_man,_man,_girl:"],["👨‍👨‍👧‍👦",":family:_man,_man,_girl,_boy:"],
    ["👨‍👨‍👦‍👦",":family:_man,_man,_boy,_boy:"],["👨‍👨‍👧‍👧",":family:_man,_man,_girl,_girl:"],
    ["👩‍👩‍👦",":family:_woman,_woman,_boy:"],["👩‍👩‍👧",":family:_woman,_woman,_girl:"],
    ["👩‍👩‍👧‍👦",":family:_woman,_woman,_girl,_boy:"],["👩‍👩‍👦‍👦",":family:_woman,_woman,_boy,_boy:"],
    ["👩‍👩‍👧‍👧",":family:_woman,_woman,_girl,_girl:"],["👨‍👦",":family:_man,_boy:"],
    ["👨‍👦‍👦",":family:_man,_boy,_boy:"],["👨‍👧",":family:_man,_girl:"],["👨‍👧‍👦",":family:_man,_girl,_boy:"],
    ["👨‍👧‍👧",":family:_man,_girl,_girl:"],["👩‍👦",":family:_woman,_boy:"],["👩‍👦‍👦",":family:_woman,_boy,_boy:"],
    ["👩‍👧",":family:_woman,_girl:"],["👩‍👧‍👦",":family:_woman,_girl,_boy:"],
    ["👩‍👧‍👧",":family:_woman,_girl,_girl:"],["🗣️",":speaking_head:"],["👤",":bust_in_silhouette:"],
    ["👥",":busts_in_silhouette:"],["👣",":footprints:"],["🐵",":monkey_face:"],["🐒",":monkey:"],["🦍",":gorilla:"],
    ["🦧",":orangutan:"],["🐶",":dog_face:"],["🐕",":dog:"],["🦮",":guide_dog:"],["🐕‍🦺",":service_dog:"],
    ["🐩",":poodle:"],["🐺",":wolf:"],["🦊",":fox:"],["🦝",":raccoon:"],["🐱",":cat_face:"],["🐈",":cat:"],
    ["🦁",":lion:"],["🐯",":tiger_face:"],["🐅",":tiger:"],["🐆",":leopard:"],["🐴",":horse_face:"],["🐎",":horse:"],
    ["🦄",":unicorn:"],["🦓",":zebra:"],["🦌",":deer:"],["🐮",":cow_face:"],["🐂",":ox:"],["🐃",":water_buffalo:"],
    ["🐄",":cow:"],["🐷",":pig_face:"],["🐖",":pig:"],["🐗",":boar:",":boar"],["🐽",":pig_nose:"],["🐏",":ram:"],
    ["🐑",":ewe:"],["🐐",":goat:"],["🐪",":camel:"],["🐫",":two-hump_camel:"],["🦙",":llama:"],["🦒",":giraffe:"],
    ["🐘",":elephant:"],["🦏",":rhinoceros:"],["🦛",":hippopotamus:"],["🐭",":mouse_face:"],["🐁",":mouse:"],
    ["🐀",":rat:"],["🐹",":hamster:"],["🐰",":rabbit_face:"],["🐇",":rabbit:"],["🐿️",":chipmunk:"],["🦔",":hedgehog:"],
    ["🦇",":bat:"],["🐻",":bear:",":bear"],["🐨",":koala:"],["🐼",":panda:"],["🦥",":sloth:"],["🦦",":otter:"],
    ["🦨",":skunk:"],["🦘",":kangaroo:"],["🦡",":badger:"],["🐾",":paw_prints:"],["🦃",":turkey:"],["🐔",":chicken:"],
    ["🐓",":rooster:"],["🐣",":hatching_chick:"],["🐤",":baby_chick:"],["🐥",":front-facing_baby_chick:"],
    ["🐦",":bird:"],["🐧",":penguin:"],["🕊️",":dove:"],["🦅",":eagle:"],["🦆",":duck:"],["🦢",":swan:"],["🦉",":owl:"],
    ["🦩",":flamingo:"],["🦚",":peacock:"],["🦜",":parrot:"],["🐸",":frog:"],["🐊",":crocodile:"],["🐢",":turtle:"],
    ["🦎",":lizard:"],["🐍",":snake:"],["🐲",":dragon_face:"],["🐉",":dragon:"],["🦕",":dinosaur:",":sauropod:"],
    ["🦖",":dinosaur:",":T-Rex:"],["🐳",":spouting_whale:"],["🐋",":whale:"],["🐬",":dolphin:"],["🐟",":fish:"],
    ["🐠",":tropical_fish:"],["🐡",":blowfish:"],["🦈",":shark:"],["🐙",":octopus:"],["🐚",":spiral_shell:"],
    ["🐌",":snail:",":snail"],["🦋",":butterfly:"],["🐛",":bug:"],["🐜",":ant:"],["🐝",":honeybee:"],
    ["🐞",":lady_beetle:",":bug"],["🦗",":cricket:"],["🕷️",":spider:"],["🕸️",":spider_web:"],["🦂",":scorpion:"],
    ["🦟",":mosquito:"],["🦠",":microbe:"],["💐",":bouquet:"],["🌸",":cherry_blossom:"],["💮",":white_flower:"],
    ["🏵️",":rosette:"],["🌹",":rose:",":sunflower"],["🥀",":wilted_flower:"],["🌺",":hibiscus:"],["🌻",":sunflower:"],
    ["🌼",":blossom:"],["🌷",":tulip:"],["🌱",":seedling:"],["🌲",":evergreen_tree:"],["🌳",":deciduous_tree:"],
    ["🌴",":palm_tree:"],["🌵",":cactus:"],["🌾",":sheaf_of_rice:"],["🌿",":herb:"],["☘️",":shamrock:"],
    ["🍀",":four_leaf_clover:",":clover"],["🍁",":maple_leaf:"],["🍂",":fallen_leaf:"],
    ["🍃",":leaf_fluttering_in_wind:"],["🍇",":grapes:"],["🍈",":melon:"],["🍉",":watermelon:"],["🍊",":tangerine:"],
    ["🍋",":lemon:"],["🍌",":banana:",":banana"],["🍍",":pineapple:"],["🥭",":mango:"],["🍎",":red_apple:"],
    ["🍏",":green_apple:"],["🍐",":pear:"],["🍑",":peach:"],["🍒",":cherries:"],["🍓",":strawberry:"],
    ["🥝",":kiwi_fruit:"],["🍅",":tomato:"],["🥥",":coconut:"],["🥑",":avocado:"],["🍆",":eggplant:"],["🥔",":potato:"],
    ["🥕",":carrot:"],["🌽",":ear_of_corn:"],["🌶️",":hot_pepper:"],["🥒",":cucumber:"],["🥬",":leafy_green:"],
    ["🥦",":broccoli:"],["🧄",":garlic:"],["🧅",":onion:"],["🍄",":mushroom:"],["🥜",":peanuts:"],["🌰",":chestnut:"],
    ["🍞",":bread:"],["🥐",":croissant:"],["🥖",":baguette_bread:"],["🥨",":pretzel:"],["🥯",":bagel:"],
    ["🥞",":pancakes:"],["🧇",":waffle:"],["🧀",":cheese_wedge:",":cheese"],["🍖",":meat_on_bone:"],
    ["🍗",":poultry_leg:"],["🥩",":cut_of_meat:"],["🥓",":bacon:"],["🍔",":hamburger:",":hamburger"],
    ["🍟",":french_fries:",":fries"],["🍕",":pizza:",":pizza"],["🌭",":hot_dog:"],["🥪",":sandwich:"],["🌮",":taco:"],
    ["🌯",":burrito:"],["🥙",":stuffed_flatbread:"],["🧆",":falafel:"],["🥚",":egg:"],["🍳",":cooking:"],
    ["🥘",":shallow_pan_of_food:"],["🍲",":pot_of_food:"],["🥣",":bowl_with_spoon:"],["🥗",":green_salad:"],
    ["🍿",":popcorn:"],["🧈",":butter:"],["🧂",":salt:"],["🥫",":canned_food:"],["🍱",":bento_box:"],
    ["🍘",":rice_cracker:"],["🍙",":rice_ball:",":rice_ball"],["🍚",":cooked_rice:"],["🍛",":curry_rice:"],
    ["🍜",":steaming_bowl:"],["🍝",":spaghetti:"],["🍠",":roasted_sweet_potato:"],["🍢",":oden:"],
    ["🍣",":sushi:",":sushi"],["🍤",":fried_shrimp:"],["🍥",":fish_cake_with_swirl:"],["🥮",":moon_cake:"],
    ["🍡",":dango:"],["🥟",":dumpling:"],["🥠",":fortune_cookie:"],["🥡",":takeout_box:"],["🦀",":crab:"],
    ["🦞",":lobster:"],["🦐",":shrimp:"],["🦑",":squid:"],["🦪",":oyster:"],["🍦",":soft_ice_cream:"],
    ["🍧",":shaved_ice:"],["🍨",":ice_cream:"],["🍩",":doughnut:"],["🍪",":cookie:",":cookie"],
    ["🎂",":birthday_cake:",":cake"],["🍰",":shortcake:",":cake_part"],["🧁",":cupcake:"],["🥧",":pie:"],
    ["🍫",":chocolate_bar:"],["🍬",":candy:"],["🍭",":lollipop:"],["🍮",":custard:"],["🍯",":honey_pot:"],
    ["🍼",":baby_bottle:"],["🥛",":glass_of_milk:"],["☕",":coffee:",":hot_beverage:",":coffee"],
    ["🍵",":teacup_without_handle:"],["🍶",":sake:"],["🍾",":bottle_with_popping_cork:"],
    ["🍷",":wine_glass:",":wine"],["🍸",":cocktail_glass:",":cocktail"],["🍹",":tropical_drink:",":tropical"],
    ["🍺",":beer_mug:",":beer"],["🍻",":clinking_beer_mugs:",":beers"],["🥂",":clinking_glasses:"],
    ["🥃",":tumbler_glass:"],["🥤",":cup_with_straw:"],["🧃",":beverage_box:"],["🧉",":mate:"],["🧊",":ice:"],
    ["🥢",":chopsticks:"],["🍽️",":fork_and_knife_with_plate:"],["🍴",":fork_and_knife:"],["🥄",":spoon:"],
    ["🔪",":kitchen_knife:"],["🏺",":amphora:"],["🌍",":globe_showing_Europe-Africa:"],
    ["🌎",":globe_showing_Americas:"],["🌏",":globe_showing_Asia-Australia:"],["🌐",":globe_with_meridians:"],
    ["🗺️",":world_map:"],["🗾",":map_of_Japan:"],["🧭",":compass:"],["🏔️",":snow-capped_mountain:"],
    ["⛰️",":mountain:"],["🌋",":volcano:"],["🗻",":mount_fuji:"],["🏕️",":camping:"],["🏖️",":beach_with_umbrella:"],
    ["🏜️",":desert:"],["🏝️",":desert_island:"],["🏞️",":national_park:"],["🏟️",":stadium:"],
    ["🏛️",":classical_building:"],["🏗️",":building_construction:"],["🧱",":brick:"],["🏘️",":houses:"],
    ["🏚️",":derelict_house:"],["🏠",":house:"],["🏡",":house_with_garden:"],["🏢",":office_building:"],
    ["🏣",":Japanese_post_office:"],["🏤",":post_office:"],["🏥",":hospital:"],["🏦",":bank:"],["🏨",":hotel:"],
    ["🏩",":love_hotel:"],["🏪",":convenience_store:"],["🏫",":school:"],["🏬",":department_store:"],
    ["🏭",":factory:"],["🏯",":Japanese_castle:"],["🏰",":castle:"],["💒",":wedding:"],["🗼",":Tokyo_tower:"],
    ["🗽",":Statue_of_Liberty:"],["⛪",":church:"],["🕌",":mosque:"],["🛕",":hindu_temple:"],["🕍",":synagogue:"],
    ["⛩️",":shinto_shrine:"],["🕋",":kaaba:"],["⛲",":fountain:"],["⛺",":tent:"],["🌁",":foggy:"],
    ["🌃",":night_with_stars:"],["🏙️",":cityscape:"],["🌄",":sunrise_over_mountains:"],["🌅",":sunrise:"],
    ["🌆",":cityscape_at_dusk:"],["🌇",":sunset:"],["🌉",":bridge_at_night:"],["♨️",":hot_springs:"],
    ["🎠",":carousel_horse:"],["🎡",":ferris_wheel:"],["🎢",":roller_coaster:"],["💈",":barber_pole:"],
    ["🎪",":circus_tent:"],["🚂",":locomotive:"],["🚃",":railway_car:"],["🚄",":high-speed_train:"],
    ["🚅",":bullet_train:"],["🚆",":train:"],["🚇",":metro:"],["🚈",":light_rail:"],["🚉",":station:"],["🚊",":tram:"],
    ["🚝",":monorail:"],["🚞",":mountain_railway:"],["🚋",":tram_car:"],["🚌",":bus:"],["🚍",":oncoming_bus:"],
    ["🚎",":trolleybus:"],["🚐",":minibus:"],["🚑",":ambulance:"],["🚒",":fire_engine:"],["🚓",":police_car:"],
    ["🚔",":oncoming_police_car:"],["🚕",":taxi:"],["🚖",":oncoming_taxi:"],["🚗",":automobile:"],
    ["🚘",":oncoming_automobile:"],["🚙",":sport_utility_vehicle:"],["🚚",":delivery_truck:"],
    ["🚛",":articulated_lorry:"],["🚜",":tractor:"],["🏎️",":racing_car:"],["🏍️",":motorcycle:"],
    ["🛵",":motor_scooter:"],["🦽",":manual_wheelchair:"],["🦼",":motorized_wheelchair:"],["🛺",":auto_rickshaw:"],
    ["🚲",":bicycle:",":bike"],["🛴",":kick_scooter:"],["🛹",":skateboard:"],["🚏",":bus_stop:"],["🛣️",":motorway:"],
    ["🛤️",":railway_track:"],["🛢️",":oil_drum:"],["⛽",":fuel_pump:"],["🚨",":rotating_light",":police_car_light:"],
    ["🚥",":horizontal_traffic_light:"],["🚦",":vertical_traffic_light:"],["🛑",":stop_sign:"],
    ["🚧",":construction:"],["⚓",":anchor:"],["⛵",":sailboat:"],["🛶",":canoe:"],["🚤",":speedboat:"],
    ["🛳️",":passenger_ship:"],["⛴️",":ferry:"],["🛥️",":motor_boat:"],["🚢",":ship:"],["✈️",":airplane:"],
    ["🛩️",":small_airplane:"],["🛫",":airplane_departure:"],["🛬",":airplane_arrival:"],["🪂",":parachute:"],
    ["💺",":seat:"],["🚁",":helicopter:"],["🚟",":suspension_railway:"],["🚠",":mountain_cableway:"],
    ["🚡",":aerial_tramway:"],["🛰️",":satellite:"],["🚀",":rocket:"],["🛸",":flying_saucer:"],
    ["🛎️",":bellhop_bell:"],["🧳",":luggage:"],["⌛",":hourglass_done:"],["⏳",":hourglass_not_done:"],
    ["⌚",":watch:"],["⏰",":alarm_clock:"],["⏱️",":stopwatch:"],["⏲️",":timer_clock:"],
    ["🕰️",":mantelpiece_clock:"],["🕛",":twelve_o’clock:"],["🕧",":twelve-thirty:"],["🕐",":one_o’clock:"],
    ["🕜",":one-thirty:"],["🕑",":two_o’clock:"],["🕝",":two-thirty:"],["🕒",":three_o’clock:"],
    ["🕞",":three-thirty:"],["🕓",":four_o’clock:"],["🕟",":four-thirty:"],["🕔",":five_o’clock:"],
    ["🕠",":five-thirty:"],["🕕",":six_o’clock:"],["🕡",":six-thirty:"],["🕖",":seven_o’clock:"],
    ["🕢",":seven-thirty:"],["🕗",":eight_o’clock:"],["🕣",":eight-thirty:"],["🕘",":nine_o’clock:"],
    ["🕤",":nine-thirty:"],["🕙",":ten_o’clock:"],["🕥",":ten-thirty:"],["🕚",":eleven_o’clock:"],
    ["🕦",":eleven-thirty:"],["🌑",":new_moon:"],["🌒",":waxing_crescent_moon:"],["🌓",":first_quarter_moon:"],
    ["🌔",":waxing_gibbous_moon:"],["🌕",":full_moon:"],["🌖",":waning_gibbous_moon:"],["🌗",":last_quarter_moon:"],
    ["🌘",":waning_crescent_moon:"],["🌙",":crescent_moon:"],["🌚",":new_moon_face:"],
    ["🌛",":first_quarter_moon_face:"],["🌜",":last_quarter_moon_face:"],["🌡️",":thermometer:"],
    ["☀️",":sun:",":sun"],["🌝",":full_moon_face:"],["🌞",":sun_with_face:"],["🪐",":ringed_planet:"],
    ["⭐",":star:",":star"],["🌟",":glowing_star:"],["🌠",":shooting_star:"],["🌌",":milky_way:"],
    ["☁️",":cloud:",":cloud"],["⛅",":sun_behind_cloud:",":partly_sunny:"],
    ["⛈️",":cloud_with_lightning_and_rain:"],["🌤️",":sun_behind_small_cloud:"],["🌥️",":sun_behind_large_cloud:"],
    ["🌦️",":sun_behind_rain_cloud:"],["🌧️",":cloud_with_rain:"],["🌨️",":cloud_with_snow:"],
    ["🌩️",":cloud_with_lightning:"],["🌪️",":tornado:"],["🌫️",":fog:"],["🌬️",":wind_face:"],["🌀",":cyclone:"],
    ["🌈",":rainbow:",":rainbow"],["🌂",":closed_umbrella:"],["☂️",":umbrella:"],["☔",":umbrella_with_rain_drops:"],
    ["⛱️",":umbrella_on_ground:"],["⚡",":zap:",":high_voltage:",":zap"],["❄️",":snowflake:"],["☃️",":snowman:"],
    ["⛄",":snowman_without_snow:"],["☄️",":comet:"],["🔥",":fire:",":fire"],["💧",":droplet:"],
    ["🌊",":ocean:",":water_wave:"],["🎃",":jack-o-lantern:"],["🎄",":Christmas_tree:"],["🎆",":fireworks:"],
    ["🎇",":sparkler:"],["🧨",":firecracker:"],["✨",":sparkles:"],["🎈",":balloon:"],["🎉",":party_popper:",":party"],
    ["🎊",":confetti_ball:"],["🎋",":tanabata_tree:"],["🎍",":pine_decoration:"],["🎎",":Japanese_dolls:"],
    ["🎏",":carp_streamer:"],["🎐",":wind_chime:"],["🎑",":moon_viewing_ceremony:"],["🧧",":red_envelope:"],
    ["🎀",":ribbon:"],["🎁",":wrapped_gift:"],["🎗️",":reminder_ribbon:"],["🎟️",":admission_tickets:"],
    ["🎫",":ticket:"],["🎖️",":military_medal:"],["🏆",":trophy:",":trophy"],["🏅",":sports_medal:"],
    ["🥇",":1st_place_medal:"],["🥈",":2nd_place_medal:"],["🥉",":3rd_place_medal:"],["⚽",":soccer_ball:",":soccer"],
    ["⚾",":baseball:"],["🥎",":softball:"],["🏀",":basketball:"],["🏐",":volleyball:"],
    ["🏈",":american_football:",":football"],["🏉",":rugby_football:"],["🎾",":tennis:"],["🥏",":flying_disc:"],
    ["🎳",":bowling:"],["🏏",":cricket_game:"],["🏑",":field_hockey:"],["🏒",":ice_hockey:"],["🥍",":lacrosse:"],
    ["🏓",":ping_pong:"],["🏸",":badminton:"],["🥊",":boxing_glove:"],["🥋",":martial_arts_uniform:"],
    ["🥅",":goal_net:"],["⛳",":flag_in_hole:"],["⛸️",":ice_skate:"],["🎣",":fishing_pole:"],["🤿",":diving_mask:"],
    ["🎽",":running_shirt:"],["🎿",":skis:"],["🛷",":sled:"],["🥌",":curling_stone:"],["🎯",":bullseye:"],
    ["🪀",":yo-yo:"],["🪁",":kite:"],["🎱",":pool_8_ball:",":8ball"],["🔮",":crystal_ball:"],["🧿",":nazar_amulet:"],
    ["🎮",":video_game:"],["🕹️",":joystick:"],["🎰",":slot_machine:"],["🎲",":game_die:"],["🧩",":puzzle_piece:"],
    ["🧸",":teddy_bear:"],["♠️",":spade_suit:"],["♥️",":heart_suit:"],["♦️",":diamond_suit:"],["♣️",":club_suit:"],
    ["♟️",":chess_pawn:"],["🃏",":joker:"],["🀄",":mahjong_red_dragon:"],["🎴",":flower_playing_cards:"],
    ["🎭",":performing_arts:"],["🖼️",":framed_picture:"],["🎨",":artist_palette:"],["🧵",":thread:"],["🧶",":yarn:"],
    ["👓",":glasses:"],["🕶️",":sunglasses:"],["🥽",":goggles:"],["🥼",":lab_coat:"],["🦺",":safety_vest:"],
    ["👔",":necktie:"],["👕",":t-shirt:"],["👖",":jeans:"],["🧣",":scarf:"],["🧤",":gloves:"],["🧥",":coat:"],
    ["🧦",":socks:"],["👗",":dress:"],["👘",":kimono:"],["🥻",":sari:"],["🩱",":one-piece_swimsuit:"],["🩲",":briefs:"],
    ["🩳",":shorts:"],["👙",":bikini:"],["👚",":woman’s_clothes:"],["👛",":purse:"],["👜",":handbag:"],
    ["👝",":clutch_bag:"],["🛍️",":shopping_bags:"],["🎒",":backpack:"],["👞",":man’s_shoe:"],["👟",":running_shoe:"],
    ["🥾",":hiking_boot:"],["🥿",":flat_shoe:"],["👠",":high-heeled_shoe:"],["👡",":woman’s_sandal:"],
    ["🩰",":ballet_shoes:"],["👢",":woman’s_boot:"],["👑",":crown:"],["👒",":woman’s_hat:"],["🎩",":top_hat:"],
    ["🎓",":graduation_cap:"],["🧢",":billed_cap:"],["⛑️",":rescue_worker’s_helmet:"],["📿",":prayer_beads:"],
    ["💄",":lipstick:"],["💍",":ring:"],["💎",":gem_stone:"],["🔇",":muted_speaker:"],["🔈",":speaker_low_volume:"],
    ["🔉",":speaker_medium_volume:"],["🔊",":speaker_high_volume:"],["📢",":loudspeaker:"],["📣",":megaphone:"],
    ["📯",":postal_horn:",":postal_horn"],["🔔",":bell:"],["🔕",":bell_with_slash:"],["🎼",":musical_score:"],
    ["🎵",":musical_note:",":music"],["🎶",":musical_notes:"],["🎙️",":studio_microphone:"],["🎚️",":level_slider:"],
    ["🎛️",":control_knobs:"],["🎤",":microphone:",":microphone"],["🎧",":headphone:"],["📻",":radio:"],
    ["🎷",":saxophone:"],["🎸",":guitar:",":guitar"],["🎹",":musical_keyboard:"],["🎺",":trumpet:",":trumpet"],
    ["🎻",":violin:"],["🪕",":banjo:"],["🥁",":drum:"],["📱",":mobile_phone:"],["📲",":mobile_phone_with_arrow:"],
    ["☎️",":telephone:"],["📞",":telephone_receiver:"],["📟",":pager:"],["📠",":fax_machine:"],["🔋",":battery:"],
    ["🔌",":electric_plug:"],["💻",":laptop:"],["🖥️",":desktop_computer:"],["🖨️",":printer:"],["⌨️",":keyboard:"],
    ["🖱️",":computer_mouse:"],["🖲️",":trackball:"],["💽",":computer_disk:"],["💾",":floppy_disk:"],
    ["💿",":optical_disk:"],["📀",":dvd:"],["🧮",":abacus:"],["🎥",":movie_camera:"],["🎞️",":film_frames:"],
    ["📽️",":film_projector:"],["🎬",":clapper_board:",":clapper"],["📺",":television:"],["📷",":camera:"],
    ["📸",":camera_with_flash:"],["📹",":video_camera:"],["📼",":videocassette:"],
    ["🔍",":magnifying_glass_tilted_left:"],["🔎",":magnifying_glass_tilted_right:"],["🕯️",":candle:"],
    ["💡",":light_bulb:"],["🔦",":flashlight:"],["🏮",":red_paper_lantern:"],["🪔",":diya_lamp:"],
    ["📔",":notebook_with_decorative_cover:"],["📕",":closed_book:"],["📖",":open_book:"],["📗",":green_book:"],
    ["📘",":blue_book:"],["📙",":orange_book:"],["📚",":books:"],["📓",":notebook:"],["📒",":ledger:"],
    ["📃",":page_with_curl:"],["📜",":scroll:"],["📄",":page_facing_up:"],["📰",":newspaper:"],
    ["🗞️",":rolled-up_newspaper:"],["📑",":bookmark_tabs:"],["🔖",":bookmark:"],["🏷️",":label:"],
    ["💰",":money_bag:"],["💴",":yen_banknote:"],["💵",":dollar_banknote:"],["💶",":euro_banknote:"],
    ["💷",":pound_banknote:"],["💸",":money_with_wings:"],["💳",":credit_card:"],["🧾",":receipt:"],
    ["💹",":chart_increasing_with_yen:"],["✉️",":envelope:"],["📧",":e-mail:"],["📨",":incoming_envelope:"],
    ["📩",":envelope_with_arrow:"],["📤",":outbox_tray:"],["📥",":inbox_tray:"],["📦",":package:"],
    ["📫",":closed_mailbox_with_raised_flag:"],["📪",":closed_mailbox_with_lowered_flag:"],
    ["📬",":open_mailbox_with_raised_flag:"],["📭",":open_mailbox_with_lowered_flag:"],["📮",":postbox:"],
    ["🗳️",":ballot_box_with_ballot:"],["✏️",":pencil:"],["✒️",":black_nib:"],["🖋️",":fountain_pen:"],
    ["🖊️",":pen:"],["🖌️",":paintbrush:"],["🖍️",":crayon:"],["📝",":memo:"],["💼",":briefcase:"],
    ["📁",":file_folder:"],["📂",":open_file_folder:"],["🗂️",":card_index_dividers:"],["📅",":calendar:"],
    ["📆",":tear-off_calendar:"],["🗒️",":spiral_notepad:"],["🗓️",":spiral_calendar:"],["📇",":card_index:"],
    ["📈",":chart_increasing:"],["📉",":chart_decreasing:"],["📊",":bar_chart:"],["📋",":clipboard:"],
    ["📌",":pushpin:",":pin"],["📍",":round_pushpin:"],["📎",":paperclip:"],["🖇️",":linked_paperclips:"],
    ["📏",":straight_ruler:"],["📐",":triangular_ruler:"],["✂️",":scissors:"],["🗃️",":card_file_box:"],
    ["🗄️",":file_cabinet:"],["🗑️",":wastebasket:"],["🔒",":locked:"],["🔓",":unlocked:"],["🔏",":locked_with_pen:"],
    ["🔐",":locked_with_key:"],["🔑",":key:",":key"],["🗝️",":old_key:"],["🔨",":hammer:"],["🪓",":axe:"],
    ["⛏️",":pick:"],["⚒️",":hammer_and_pick:"],["🛠️",":hammer_and_wrench:"],["🗡️",":dagger:"],
    ["⚔️",":crossed_swords:"],["🔫",":water_pistol:"],["🏹",":bow_and_arrow:"],["🛡️",":shield:"],["🔧",":wrench:"],
    ["🔩",":nut_and_bolt:"],["⚙️",":gear:"],["🗜️",":clamp:"],["⚖️",":balance_scale:"],["🦯",":white_cane:"],
    ["🔗",":link:"],["⛓️",":chains:"],["🧰",":toolbox:"],["🧲",":magnet:"],["⚗️",":alembic:"],["🧪",":test_tube:"],
    ["🧫",":petri_dish:"],["🧬",":dna:"],["🔬",":microscope:"],["🔭",":telescope:"],["📡",":satellite_antenna:"],
    ["💉",":syringe:"],["🩸",":drop_of_blood:"],["💊",":pill:"],["🩹",":adhesive_bandage:"],["🩺",":stethoscope:"],
    ["🚪",":door:"],["🛏️",":bed:"],["🛋️",":couch_and_lamp:"],["🪑",":chair:"],["🚽",":toilet:"],["🚿",":shower:"],
    ["🛁",":bathtub:"],["🪒",":razor:"],["🧴",":lotion_bottle:"],["🧷",":safety_pin:"],["🧹",":broom:"],
    ["🧺",":basket:"],["🧻",":roll_of_paper:"],["🧼",":soap:"],["🧽",":sponge:"],["🧯",":fire_extinguisher:"],
    ["🛒",":shopping_cart:"],["🚬",":cigarette:"],["⚰️",":coffin:"],["⚱️",":funeral_urn:"],["🗿",":moai:"],
    ["🏧",":ATM_sign:"],["🚮",":litter_in_bin_sign:"],["🚰",":potable_water:"],["♿",":wheelchair_symbol:"],
    ["🚹",":men’s_room:"],["🚺",":women’s_room:"],["🚻",":restroom:"],["🚼",":baby_symbol:"],["🚾",":water_closet:"],
    ["🛂",":passport_control:"],["🛃",":customs:"],["🛄",":baggage_claim:"],["🛅",":left_luggage:"],
    ["⚠️",":warning:"],["🚸",":children_crossing:"],["⛔",":no_entry:"],["🚫",":prohibited:"],["🚳",":no_bicycles:"],
    ["🚭",":no_smoking:"],["🚯",":no_littering:"],["🚱",":non-potable_water:"],["🚷",":no_pedestrians:"],
    ["📵",":no_mobile_phones:"],["🔞",":no_one_under_eighteen:"],["☢️",":radioactive:"],["☣️",":biohazard:"],
    ["⬆️",":up_arrow:"],["↗️",":up-right_arrow:"],["➡️",":right_arrow:"],["↘️",":down-right_arrow:"],
    ["⬇️",":down_arrow:"],["↙️",":down-left_arrow:"],["⬅️",":left_arrow:"],["↖️",":up-left_arrow:"],
    ["↕️",":up-down_arrow:"],["↔️",":left-right_arrow:"],["↩️",":right_arrow_curving_left:"],
    ["↪️",":left_arrow_curving_right:"],["⤴️",":right_arrow_curving_up:"],["⤵️",":right_arrow_curving_down:"],
    ["🔃",":clockwise_vertical_arrows:"],["🔄",":counterclockwise_arrows_button:"],["🔙",":BACK_arrow:"],
    ["🔚",":END_arrow:"],["🔛",":ON!_arrow:"],["🔜",":SOON_arrow:"],["🔝",":TOP_arrow:"],["🛐",":place_of_worship:"],
    ["⚛️",":atom_symbol:"],["🕉️",":om:"],["✡️",":star_of_David:"],["☸️",":wheel_of_dharma:"],["☯️",":yin_yang:"],
    ["✝️",":latin_cross:"],["☦️",":orthodox_cross:"],["☪️",":star_and_crescent:"],["☮️",":peace_symbol:"],
    ["🕎",":menorah:"],["🔯",":dotted_six-pointed_star:"],["♈",":Aries:"],["♉",":Taurus:"],["♊",":Gemini:"],
    ["♋",":Cancer:"],["♌",":Leo:"],["♍",":Virgo:"],["♎",":Libra:"],["♏",":Scorpio:"],["♐",":Sagittarius:"],
    ["♑",":Capricorn:"],["♒",":Aquarius:"],["♓",":Pisces:"],["⛎",":Ophiuchus:"],["🔀",":shuffle_tracks_button:"],
    ["🔁",":repeat_button:"],["🔂",":repeat_single_button:"],["▶️",":play_button:"],["⏩",":fast-forward_button:"],
    ["⏭️",":next_track_button:"],["⏯️",":play_or_pause_button:"],["◀️",":reverse_button:"],
    ["⏪",":fast_reverse_button:"],["⏮️",":last_track_button:"],["🔼",":upwards_button:"],["⏫",":fast_up_button:"],
    ["🔽",":downwards_button:"],["⏬",":fast_down_button:"],["⏸️",":pause_button:"],["⏹️",":stop_button:"],
    ["⏺️",":record_button:"],["⏏️",":eject_button:"],["🎦",":cinema:"],["🔅",":dim_button:"],
    ["🔆",":bright_button:"],["📶",":antenna_bars:"],["📳",":vibration_mode:"],["📴",":mobile_phone_off:"],
    ["♀️",":female_sign:"],["♂️",":male_sign:"],["✖️",":multiply:"],["➕",":plus:"],["➖",":minus:"],
    ["➗",":divide:"],["♾️",":infinity:"],["‼️",":double_exclamation_mark:"],["⁉️",":exclamation_question_mark:"],
    ["❓",":red_question_mark:"],["❔",":white_question_mark:"],["❕",":white_exclamation_mark:"],
    ["❗",":red_exclamation_mark:"],["〰️",":wavy_dash:"],["💱",":currency_exchange:"],["💲",":heavy_dollar_sign:"],
    ["⚕️",":medical_symbol:"],["♻️",":recycling_symbol:"],["⚜️",":fleur-de-lis:"],["🔱",":trident_emblem:"],
    ["📛",":name_badge:"],["🔰",":Japanese_symbol_for_beginner:"],["⭕",":hollow_red_circle:"],
    ["✅",":check_mark_button:"],["☑️",":check_box_with_check:"],["✔️",":check_mark:"],["❌",":cross_mark:"],
    ["❎",":cross_mark_button:"],["➰",":curly_loop:"],["➿",":double_curly_loop:"],["〽️",":part_alternation_mark:"],
    ["✳️",":eight-spoked_asterisk:"],["✴️",":eight-pointed_star:"],["❇️",":sparkle:"],["©️",":copyright:"],
    ["®️",":registered:"],["™️",":trade_mark:"],["#️⃣",":keycap:_#:"],["*️⃣",":keycap:_*:"],["0️⃣",":keycap:_0:"],
    ["1️⃣",":keycap:_1:"],["2️⃣",":keycap:_2:"],["3️⃣",":keycap:_3:"],["4️⃣",":keycap:_4:"],["5️⃣",":keycap:_5:"],
    ["6️⃣",":keycap:_6:"],["7️⃣",":keycap:_7:"],["8️⃣",":keycap:_8:"],["9️⃣",":keycap:_9:"],["🔟",":keycap:_10:"],
    ["🔠",":input_latin_uppercase:"],["🔡",":input_latin_lowercase:"],["🔢",":input_numbers:"],
    ["🔣",":input_symbols:"],["🔤",":input_latin_letters:"],["🅰️",":A_button_(blood_type):"],
    ["🆎",":AB_button_(blood_type):"],["🅱️",":B_button_(blood_type):"],["🆑",":CL_button:"],["🆒",":COOL_button:"],
    ["🆓",":FREE_button:"],["ℹ️",":information:"],["🆔",":ID_button:"],["Ⓜ️",":circled_M:"],["🆕",":NEW_button:"],
    ["🆖",":NG_button:"],["🅾️",":O_button_(blood_type):"],["🆗",":OK_button:"],["🅿️",":P_button:"],
    ["🆘",":SOS_button:"],["🆙",":UP!_button:"],["🆚",":VS_button:"],["🈁",":Japanese_“here”_button:"],
    ["🈂️",":Japanese_“service_charge”_button:"],["🈷️",":Japanese_“monthly_amount”_button:"],
    ["🈶",":Japanese_“not_free_of_charge”_button:"],["🈯",":Japanese_“reserved”_button:"],
    ["🉐",":Japanese_“bargain”_button:"],["🈹",":Japanese_“discount”_button:"],
    ["🈚",":Japanese_“free_of_charge”_button:"],["🈲",":Japanese_“prohibited”_button:"],
    ["🉑",":Japanese_“acceptable”_button:"],["🈸",":Japanese_“application”_button:"],
    ["🈴",":Japanese_“passing_grade”_button:"],["🈳",":Japanese_“vacancy”_button:"],
    ["㊗️",":Japanese_“congratulations”_button:"],["㊙️",":Japanese_“secret”_button:"],
    ["🈺",":Japanese_“open_for_business”_button:"],["🈵",":Japanese_“no_vacancy”_button:"],["🔴",":red_circle:"],
    ["🟠",":orange_circle:"],["🟡",":yellow_circle:"],["🟢",":green_circle:"],["🔵",":blue_circle:"],
    ["🟣",":purple_circle:"],["🟤",":brown_circle:"],["⚫",":black_circle:"],["⚪",":white_circle:"],
    ["🟥",":red_square:"],["🟧",":orange_square:"],["🟨",":yellow_square:"],["🟩",":green_square:"],
    ["🟦",":blue_square:"],["🟪",":purple_square:"],["🟫",":brown_square:"],["⬛",":black_large_square:"],
    ["⬜",":white_large_square:"],["◼️",":black_medium_square:"],["◻️",":white_medium_square:"],
    ["◾",":black_medium-small_square:"],["◽",":white_medium-small_square:"],["▪️",":black_small_square:"],
    ["▫️",":white_small_square:"],["🔶",":large_orange_diamond:"],["🔷",":large_blue_diamond:"],
    ["🔸",":small_orange_diamond:"],["🔹",":small_blue_diamond:"],["🔺",":red_triangle_pointed_up:"],
    ["🔻",":red_triangle_pointed_down:"],["💠",":diamond_with_a_dot:"],["🔘",":radio_button:"],
    ["🔳",":white_square_button:"],["🔲",":black_square_button:"],["🏁",":chequered_flag:"],
    ["🚩",":triangular_flag:"],["🎌",":crossed_flags:"],["🏴",":black_flag:"],["🏳️",":white_flag:"],
    ["🏳️‍🌈",":rainbow_flag:"],["🏴‍☠️",":pirate_flag:"]]`;
