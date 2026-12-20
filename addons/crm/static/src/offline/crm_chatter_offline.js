import { Chatter } from "@mail/chatter/web_portal_project/chatter";
import { Activity } from "@mail/core/common/activity_model";
import { Store } from "@mail/core/common/store_service";
import { Thread } from "@mail/core/common/thread_model";
import "@mail/core/web/activity_model_patch";
import { status, useListener, useOnChange } from "@odoo/owl";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { patch } from "@web/core/utils/patch";
import { makeCrmKeyedOrm, submitCrmOperation } from "./crm_keyed_orm";
import { CrmOfflineHelper } from "./crm_offline_helper";
import { crmOfflineOperations } from "./crm_offline_operations";
import { formatSavedAge, getCrmOfflineReason } from "./crm_offline_reasons";

const LEAD = "crm.lead";
const THREAD = "mail.thread";
const MESSAGE = "mail.message";
const ACTIVITY = "mail.activity";
const THREAD_MESSAGES = "/mail/thread/messages";
const NOTE_ROUTE = "/mail/message/post";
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

export function captureChatterMetadata(data, id, requestList) {
    const thread = data[THREAD]?.find((row) => row.model === LEAD && row.id === id);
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

function historyLoad(crm, id, part) {
    return crm.beginLoad(`history:${id}:${part}`);
}

function reportAge(crm, token, savedAt) {
    if (savedAt != null) {
        crm.cacheOptions(token).onSource({ source: "disk", savedAt });
    }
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
    const token = historyLoad(crm, id, "metadata");
    const history = isSavedThread(crm, id) && (await crm.readSaved("getHistory", [id], token));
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

function savedMessagePage(messages, { before, after, around, limit }) {
    if (around != null) {
        const half = Math.floor(limit / 2);
        return half
            ? [
                  ...messages.filter(({ id }) => id > around).slice(-half),
                  ...messages.filter(({ id }) => id <= around).slice(0, half),
              ]
            : [];
    }
    const page = messages.filter(({ id }) => (!before || id < before) && (!after || id > after));
    return after ? page.slice(-limit) : page.slice(0, limit);
}

async function restoreMessages(thread, crm, { fetchParams = {}, routeParams = {} } = {}) {
    const id = thread.id;
    const token = historyLoad(crm, id, "messages");
    const history = isSavedThread(crm, id) && (await crm.readSaved("getHistory", [id], token));
    if (!crm.isLoadCurrent(token) || !isSavedThread(crm, id)) {
        return { messages: [] };
    }
    const windows = history?.windows ?? [];
    const gaps = history?.gaps ?? [];
    const options = { limit: thread.initialFetchLimit, ...fetchParams };
    options.limit ??= thread.initialFetchLimit;
    const rows = isUnfiltered({ ...routeParams, ...fetchParams })
        ? savedMessagePage(history?.messages ?? [], options)
        : [];
    const ids = new Set(rows.map(({ id }) => id));
    const ages = windows.filter(
        ({ messages }) => !rows.length || messages.some(({ id }) => ids.has(id))
    );
    const savedAt = ages.length ? Math.min(...ages.map(({ savedAt }) => savedAt)) : undefined;
    insertSavedRows(thread.store, MESSAGE, rows);
    reportAge(crm, token, savedAt);
    thread.crmOfflineHistoryState = { token, missing: !windows.length, gaps };
    return { messages: rows.map(({ id }) => thread.store[MESSAGE].get(id)) };
}

function captureEntries(crm, requests) {
    return requests.flatMap(([name, params, requestId]) => {
        if (
            params?.thread_model !== LEAD ||
            !(params.thread_id > 0) ||
            crm.isLeadRevoked(params.thread_id)
        ) {
            return [];
        }
        const id = params.thread_id;
        if (name === THREAD) {
            const token = historyLoad(crm, id, "metadata");
            return [
                {
                    id,
                    token,
                    project: (data) => captureChatterMetadata(data, id, params.request_list),
                },
            ];
        }
        if (name === THREAD_MESSAGES && isUnfiltered(params.fetch_params)) {
            const token = historyLoad(crm, id, "messages");
            return [
                {
                    id,
                    token,
                    project: (data) =>
                        captureChatterWindow(data, id, requestId, params.fetch_params),
                },
            ];
        }
        return [];
    });
}

function offlineRefusal(reason) {
    return new OfflineUnavailableError(getCrmOfflineReason(reason));
}

function noteText(body) {
    const template = document.createElement("template");
    template.innerHTML = String(body ?? "");
    for (const line of template.content.querySelectorAll("br, p, div, li")) {
        line.after("\n");
    }
    return template.content.textContent.trim();
}

function showPendingNote(thread, key, body, state, tempId) {
    const notes = pendingNotes.get(thread) ?? new Map();
    pendingNotes.set(thread, notes);
    let pending = notes.get(key);
    if (!pending) {
        const { store } = thread;
        const message = store[MESSAGE].insert({
            id: tempId ?? store.getNextTemporaryId(),
            model: LEAD,
            res_id: thread.id,
            message_type: "comment",
            subtype_id: store.mt_note,
            author_id: store.self,
            body: noteText(body),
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

async function replacePendingNote(thread, crm, pending) {
    if (!pending.messageId) {
        return thread.fetchNewMessages();
    }
    const { messages } = await thread.fetchMessagesData({
        fetchParams: { around: pending.messageId, limit: 2 },
    });
    const message = messages.find(({ id }) => id === pending.messageId);
    if (message && canShowPending(thread, crm)) {
        thread.addOrReplaceMessage(message);
    }
}

function syncPendingNotes(thread, crm, active, entries) {
    for (const entry of entries) {
        const displayed = pendingNotes.get(thread)?.has(entry.key);
        if (
            entry.action === "note" &&
            entry.state !== "paused" &&
            (entry.leadId === thread.id || displayed)
        ) {
            const state = entry.state === "pending" ? "pending" : "not_sent";
            showPendingNote(thread, entry.key, entry.input.body, state).observed = true;
        }
    }
    const notes = pendingNotes.get(thread);
    const keys = new Set(entries.map(({ key }) => key));
    for (const [key, pending] of notes ?? []) {
        if (keys.has(key) || (active && !pending.observed && !pending.messageId)) {
            continue;
        }
        const { message } = pending;
        const wasWaiting = message.crmOfflineNoteState === "pending";
        thread.transientMessages.delete(message);
        thread.messages.delete(message);
        message.delete();
        notes.delete(key);
        if (active && wasWaiting && !crm.isDegraded()) {
            void replacePendingNote(thread, crm, pending).catch((error) => {
                if (!(error instanceof ConnectionLostError) && canShowPending(thread, crm)) {
                    throw error;
                }
            });
        }
    }
}

patch(Thread, {
    async getOrFetch(data, fieldNames = []) {
        const { crmOffline: crm } = this.store.env;
        if (data.model === LEAD && data.id > 0 && crm?.isDegraded()) {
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
        if (crm.isDegraded()) {
            return restoreMessages(this, crm, options);
        }
        try {
            return await super.fetchMessagesData(...arguments);
        } catch (error) {
            if (error instanceof ConnectionLostError && crm.isDegraded()) {
                return restoreMessages(this, crm, options);
            }
            throw error;
        }
    },
});

patch(Store.prototype, {
    fetchStoreData(name, params) {
        const { crmOffline: crm } = this.env;
        if (
            name === THREAD &&
            params?.thread_model === LEAD &&
            params.thread_id > 0 &&
            crm?.isDegraded()
        ) {
            return restoreThread(this, crm, params.thread_id, params.request_list).then(
                () => undefined
            );
        }
        return super.fetchStoreData(...arguments);
    },

    projectCrmChatter(name, data, id, params, requestId) {
        return name === THREAD
            ? captureChatterMetadata(data, id, params.request_list)
            : captureChatterWindow(data, id, requestId, params.fetch_params);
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
        const captures = crm?.canCapture()
            ? captureEntries(crm, fetchParams.filter(Array.isArray))
            : [];
        const response = super._fetchStoreDataRpc(...arguments);
        if (!captures.length) {
            return response;
        }
        return response.then((data) => {
            const savedAt = Date.now();
            for (const { id, token, project } of captures) {
                const payload = crm.isLoadCurrent(token) && project(data);
                if (payload && !crm.isLeadRevoked(id)) {
                    // Mail insertion can replace response relations with live model records.
                    void crm.capture("saveHistory", [id, structuredClone(payload)], token, savedAt);
                }
            }
            return data;
        });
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
        return this.messagePostMutex.exec(async () => {
            const thread = this[THREAD].get({ model: LEAD, id: params.thread_id });
            const answer = await submitCrmOperation(crm, crm.offline, op, {
                send: () => rpc(NOTE_ROUTE, params, { silent: true }),
            });
            if (answer.refused) {
                throw answer.error;
            }
            if (answer.queued && answer.entry && canShowPending(thread, crm)) {
                showPendingNote(
                    thread,
                    answer.entry.key,
                    params.post_data.body,
                    "pending",
                    params.context.temporary_id
                );
            }
            return answer.result;
        });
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
            feedback: this.feedback,
        });
        if (answer.refused) {
            throw answer.error;
        }
        if (answer.queued) {
            return;
        }
        if (answer.result === false) {
            throw offlineRefusal("activity_already_done");
        }
        this.store.activityBroadcastChannel?.postMessage({
            type: "RELOAD_CHATTER",
            payload: activityThread,
        });
    },
});

Chatter.components.CrmOfflineHelper = CrmOfflineHelper;
patch(Chatter.prototype, {
    setup() {
        super.setup(...arguments);
        const { crmOffline: crm } = this.env;
        if (!crm) {
            return;
        }
        let pendingActivities;
        useOnChange(
            () => {
                const thread = this.thread();
                const active = canShowPending(thread, crm);
                return [thread, active, active ? crm.state.entries : null];
            },
            (thread, active) => {
                const entries = active ? crm.getEntries() : [];
                syncPendingNotes(thread, crm, active, entries);
                if (active) {
                    pendingActivities = this.syncOfflineActivities(
                        thread,
                        entries,
                        pendingActivities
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
        useListener(this.env.bus, "CRM_OFFLINE:REVALIDATED", () => {
            queueMicrotask(() => {
                const id = this.threadId();
                if (
                    status(this) === "destroyed" ||
                    this.threadModel() !== LEAD ||
                    !id ||
                    !crm.canCapture() ||
                    crm.isLeadRevoked(id)
                ) {
                    return;
                }
                const thread = this.thread();
                if (!thread?.exists()) {
                    this.changeThread(LEAD, id);
                }
                if (thread?.exists() || this.env.chatter?.fetchThreadData === false) {
                    void this.load(this.thread(), this.initialRequestList);
                }
            });
        });
        useListener(rpcBus, "RPC:RESPONSE", ({ detail }) => {
            const params = detail.data?.params;
            const thread = this.thread();
            if (
                params?.thread_model !== LEAD ||
                params.thread_id !== thread?.id ||
                !canShowPending(thread, crm)
            ) {
                return;
            }
            const key = params.offline?.op;
            const pending = key && pendingNotes.get(thread)?.get(key);
            if (pending && detail.result) {
                const receipt = detail.result.offline_applied;
                pending.messageId =
                    receipt?.key === key
                        ? receipt.res_ids?.[MESSAGE]?.[0]
                        : detail.result.message_id;
            }
        });
    },

    syncOfflineActivities(thread, entries, previous) {
        const { crmOffline: crm } = this.env;
        const pending = entries
            .filter(
                ({ action, leadId, state }) =>
                    action === "activity_done" && leadId === thread.id && state === "pending"
            )
            .map(({ key }) => key);
        if (
            !crm.isDegraded() &&
            previous?.id === thread.id &&
            previous.pending.some((key) => !entries.some((entry) => entry.key === key))
        ) {
            this.store.activityBroadcastChannel?.postMessage({
                type: "RELOAD_CHATTER",
                payload: { model: LEAD, id: thread.id },
            });
            void this.load(thread, this.initialRequestList);
        }
        return { id: thread.id, pending };
    },

    async load(thread, requestList) {
        const { crmOffline: crm } = this.env;
        if (thread?.model !== LEAD || !thread.id || !crm) {
            return super.load(...arguments);
        }
        if (!crm.isDegraded()) {
            try {
                return await super.load(...arguments);
            } catch (error) {
                if (!(error instanceof ConnectionLostError) || !crm.isDegraded()) {
                    throw error;
                }
            }
        }
        if (!this.thread()?.eq(thread)) {
            return;
        }
        await restoreThread(this.store, crm, thread.id, requestList);
        if (
            !this.thread()?.eq(thread) ||
            !requestList.includes("messages") ||
            !isSavedThread(crm, thread.id)
        ) {
            return;
        }
        const messages = await thread.fetchMessages({ routeParams: this.messageFetchRouteParams });
        const token = thread.crmOfflineHistoryState?.token;
        if (
            this.thread()?.eq(thread) &&
            token &&
            crm.isLoadCurrent(token) &&
            isSavedThread(crm, thread.id)
        ) {
            thread.messages = messages;
            thread.loadOlder = messages.length === thread.initialFetchLimit;
            thread.loadNewer = false;
            thread._enrichMessagesWithTransient();
        }
    },

    crmOfflineHistory() {
        const { crmOffline: crm } = this.env;
        const thread = this.thread();
        if (thread?.model !== LEAD || !thread.id || !crm) {
            return;
        }
        const history = thread.crmOfflineHistoryState;
        if (
            crm.isLeadRevoked(thread.id) ||
            (history && (crm.state.checking || crm.state.awaitingScope))
        ) {
            return { withheld: true, gaps: [] };
        }
        if (!crm.isDegraded()) {
            return;
        }
        if (!isSavedThread(crm, thread.id)) {
            return { withheld: true, gaps: [] };
        }
        const activities = thread.crmOfflineActivities;
        const activityAge =
            activities && crm.isLoadCurrent(activities.token)
                ? formatSavedAge(activities.savedAt)
                : "";
        if (!history || !crm.isLoadCurrent(history.token)) {
            return { gaps: [], activityAge };
        }
        return { ...history, age: crm.savedAge(history.token.channel), activityAge };
    },
});
