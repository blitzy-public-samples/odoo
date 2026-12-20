import { captureChatterMetadata, captureChatterWindow } from "@crm/offline/crm_chatter_offline";
import { crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { formatSavedAge } from "@crm/offline/crm_offline_reasons";
import { openCrmOfflineStore } from "@crm/offline/crm_offline_store";
import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import {
    contains,
    listenStoreFetch,
    openFormView,
    start,
    startServer,
    waitStoreFetch,
} from "@mail/../tests/mail_test_helpers";
import { after, before, expect, globals, mockDate, test } from "@odoo/hoot";
import { advanceFrame } from "@odoo/hoot-dom";
import { getService, mockService, onRpc, patchWithCleanup } from "@web/../tests/web_test_helpers";

const LEAD = "crm.lead";
const THREAD = "mail.thread";
const MESSAGE = "mail.message";
const ACTIVITY = "mail.activity";
const MESSAGES_ROUTE = "/mail/thread/messages";
const NOTE_ROUTE = "/mail/message/post";
const MORNING = "2026-02-03T09:00:00Z";
const AFTERNOON = "2026-02-03T14:00:00Z";
const CHATTER_FORM = `<form><sheet><field name="name"/></sheet><chatter/></form>`;

defineCrmModels();

before(() => {
    const crypto = Reflect.get(globals, "crypto", window);
    const factory = Reflect.get(globals, "indexedDB", window);
    const open = factory.open.bind(factory);
    const prefix = `hoot-crm-chatter-${crypto.randomUUID()}-`;
    const dbs = new Set();
    const connections = new Set();
    patchWithCleanup(window, {
        get crypto() {
            return crypto;
        },
    });
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (!["offline_queue", "crm_offline"].includes(name)) {
                return open(name, ...args);
            }
            const scopedName = prefix + name;
            dbs.add(scopedName);
            const request = open(scopedName, ...args);
            request.addEventListener("success", () => connections.add(request.result));
            return request;
        },
    });
    after(async () => {
        for (const connection of connections) {
            connection.close();
        }
        await Promise.all(
            [...dbs].map(
                (name) =>
                    new Promise((resolve, reject) => {
                        const request = factory.deleteDatabase(name);
                        request.onsuccess = resolve;
                        request.onerror = () => reject(request.error);
                    })
            )
        );
    });
});

function message(id, resId, body, model = LEAD) {
    return { id, model, res_id: resId, body: ["markup", body], message_type: "comment" };
}

function activity(id, resId, summary, model = LEAD) {
    return { id, res_model: model, res_id: resId, summary, can_write: true, state: "planned" };
}

async function setupChatter() {
    const captures = [];
    const captureTimes = [];
    mockService("crm_offline", {
        isPhoneOrApp: () => false,
        capture(method, args, token, savedAt) {
            const result = super.capture(method, args, token, savedAt);
            if (method === "saveHistory") {
                captures.push(result);
                captureTimes.push(savedAt);
            }
            return result;
        },
    });
    const pyEnv = await startServer();
    const [lead, other] = pyEnv[LEAD].create([{ name: "Harbor" }, { name: "Hill" }]);
    const partner = pyEnv["res.partner"].create({ name: "Garden" });
    await start();
    const crm = getService("crm_offline");
    await crm.initialization;
    const mail = getService("mail.store");
    const store = await crm.getStore();
    after(async () => {
        await Promise.all(captures);
        if (store) {
            await store.evictLeads([lead, other]);
        }
    });
    return { lead, other, partner, crm, mail, store, captures, captureTimes };
}

function captureReply(requests, reply) {
    onRpc("/mail/store", async (request) => {
        const { params } = await request.json();
        const chatter = params.fetch_params.filter(
            (entry) => Array.isArray(entry) && [THREAD, MESSAGES_ROUTE].includes(entry[0])
        );
        if (chatter.length) {
            requests.push(...chatter);
            return reply(chatter);
        }
    });
}

function threadRow(id, extra = {}) {
    return { model: LEAD, id, hasReadAccess: true, hasWriteAccess: true, ...extra };
}

function messageIds({ messages }) {
    return messages.map(({ id }) => id);
}

test("Capture only the requested lead fields and message window", () => {
    const data = {
        [THREAD]: [
            threadRow(1, {
                defaultSubject: "Harbor",
                suggestedSubject: "Not requested",
                activities: [11],
            }),
            threadRow(2, { defaultSubject: "Hill", activities: [12] }),
        ],
        [ACTIVITY]: [activity(11, 1, "Call Harbor"), activity(12, 2, "Call Hill")],
        [MESSAGE]: [message(31, 2, "Hill note"), message(32, 1, "Harbor note")],
        DataResponse: [
            { id: 4, messages: [31] },
            { id: 5, messages: [32] },
            { id: 6, messages: [] },
        ],
    };
    const metadata = captureChatterMetadata(data, 1, ["defaultSubject", "activities"]);
    expect(metadata.fields.defaultSubject.values).toEqual({ defaultSubject: "Harbor" });
    expect(Object.hasOwn(metadata.fields, "suggestedSubject")).toBe(false);
    expect(metadata.activities.map(({ id }) => id)).toEqual([11]);
    const bounds = { before: 35, after: 20, around: undefined, limit: 2 };
    const { window } = captureChatterWindow(data, 1, 5, bounds);
    expect(window).toEqual({ ...bounds, messages: [{ ...data[MESSAGE][1], related: {} }] });
    expect(captureChatterWindow(data, 1, 6, bounds).window.messages).toEqual([]);
    expect(captureChatterWindow(data, 1, 4, bounds)).toBe(undefined);
    expect(captureChatterWindow(data, 1, 7, bounds)).toBe(undefined);
});

test("Save batched chatter by lead and replay only saved ranges", async () => {
    const { lead, other, partner, crm, mail, store, captures, captureTimes } = await setupChatter();
    const requests = [];
    let page = [40, 35, 30];
    let activities = [activity(11, lead, "Call Harbor"), activity(12, lead, "Write to Harbor")];
    captureReply(requests, (chatter) => ({
        [THREAD]: [
            threadRow(lead, {
                defaultSubject: "Harbor",
                suggestedSubject: "Not requested",
                activities: activities.map(({ id }) => id),
            }),
            threadRow(other, { defaultSubject: "Hill", activities: [13] }),
            { model: "res.partner", id: partner, hasReadAccess: true, defaultSubject: "Garden" },
        ],
        [ACTIVITY]: [...activities, activity(13, other, "Call Hill")],
        [MESSAGE]: [
            ...page.map((id) => message(id, lead, `Harbor note ${id}`)),
            message(50, other, "Hill note"),
        ],
        DataResponse: chatter
            .filter(([name]) => name === MESSAGES_ROUTE)
            .map(([, params, id]) => ({
                id,
                _resolve: true,
                messages: params.thread_id === other ? [50] : page,
            })),
    }));
    mockDate(MORNING);
    listenStoreFetch(THREAD);
    const leadKey = { model: LEAD, id: lead };
    const thread = await mail[THREAD].getOrFetch(leadKey, ["defaultSubject", "activities"]);
    await waitStoreFetch(THREAD);
    expect(requests[0][1].request_list).toEqual(["defaultSubject", "activities"]);
    await Promise.all(captures.splice(0));
    const second = mail[THREAD].get({ model: LEAD, id: other });
    await Promise.all([
        thread.fetchMessagesData({ fetchParams: { after: 20, before: 41, limit: 5 } }),
        second.fetchMessagesData({ fetchParams: { after: 49, before: 52, limit: 5 } }),
    ]);
    await Promise.all(captures.splice(0));
    const original = await store.getHistory(lead);
    expect(original.activities.savedAt).toBe(captureTimes[0]);
    expect(original.fields.defaultSubject.savedAt).toBe(captureTimes[0]);
    expect(Object.hasOwn(original.fields, "suggestedSubject")).toBe(false);
    expect((await store.getHistory(other)).messages.map(({ id }) => id)).toEqual([50]);
    expect((await store.getHistory(other)).activities).toBe(undefined);

    mockDate(AFTERNOON);
    activities = [activities[1]];
    await mail.fetchStoreData(THREAD, {
        thread_model: LEAD,
        thread_id: lead,
        request_list: ["activities"],
    });
    await waitStoreFetch(THREAD);
    await Promise.all(captures.splice(0));
    page = [40, 38];
    await thread.fetchMessagesData({ fetchParams: { after: 33, before: 45, limit: 5 } });
    await Promise.all(captures.splice(0));
    page = [];
    await thread.fetchMessagesData({ fetchParams: { after: 51, before: 60, limit: 5 } });
    await Promise.all(captures.splice(0));
    const history = await store.getHistory(lead);
    expect(history.messages.map(({ id }) => id)).toEqual([40, 38, 30]);
    expect(history.windows.map(({ after, before, savedAt }) => [after, before, savedAt])).toEqual([
        [20, 41, captureTimes[1]],
        [33, 45, captureTimes[4]],
        [51, 60, captureTimes[5]],
    ]);
    expect(history.gaps).toInclude({ lower: 45, upper: 51 });
    expect(history.activities.value.map(({ id }) => id)).toEqual([12]);
    expect(history.activities.savedAt).toBe(captureTimes[3]);
    expect(history.activities.savedAt).toBeGreaterThan(original.activities.savedAt);

    const companyStore = await openCrmOfflineStore({
        owner: crm.owner,
        getCompanyIds: () => [2, 1],
    });
    const foreignStore = await openCrmOfflineStore({
        owner: { ...crm.owner, uid: crm.owner.uid + 1 },
        getCompanyIds: () => [1],
    });
    expect(await companyStore.getHistory(lead)).toBe(undefined);
    expect(await foreignStore.getHistory(lead)).toBe(undefined);

    crm.state.crmLost = true;
    const before = requests.length;
    const restored = await mail[THREAD].getOrFetch(leadKey, ["defaultSubject", "activities"]);
    await waitStoreFetch([]);
    expect(restored.defaultSubject).toBe("Harbor");
    expect(restored.activities.map(({ id }) => id)).toEqual([12]);
    expect(
        messageIds(await restored.fetchMessagesData({ fetchParams: { before: 41, limit: 5 } }))
    ).toEqual([40, 38, 30]);
    expect(messageIds(await second.fetchMessagesData({}))).toEqual([50]);
    expect(requests).toHaveLength(before);

    await mail[THREAD].getOrFetch({ model: "res.partner", id: partner }, ["suggestedSubject"]);
    await waitStoreFetch(THREAD);
    expect(requests.slice(before).map(([, params]) => params.thread_model)).toEqual([
        "res.partner",
    ]);
    expect(captures).toEqual([]);
});

function mountReply(requests, lead, getMessages = () => [], getActivities = () => []) {
    captureReply(requests, (chatter) => {
        const rows = getMessages();
        const activities = getActivities();
        return {
            [THREAD]: [threadRow(lead, { activities: activities.map(({ id }) => id) })],
            [ACTIVITY]: activities,
            [MESSAGE]: rows,
            DataResponse: chatter
                .filter(([name]) => name === MESSAGES_ROUTE)
                .map(([, , id]) => ({ id, _resolve: true, messages: rows.map((row) => row.id) })),
        };
    });
}

test("Show separate history ages, saved notes, gaps, and evicted history", async () => {
    const { lead, other, crm, store } = await setupChatter();
    const requests = [];
    mountReply(requests, lead);
    mockDate(AFTERNOON);
    const metadata = captureChatterMetadata(
        { [THREAD]: [threadRow(lead, { activities: [] })] },
        lead,
        ["activities"]
    );
    const savedMessage = message(40, lead, "Harbor note");
    const { window } = captureChatterWindow(
        { [MESSAGE]: [savedMessage], DataResponse: [{ id: 1, messages: [40] }] },
        lead,
        1,
        { after: 34, limit: 2 }
    );
    expect(await store.saveHistory(lead, { window }, { savedAt: Date.parse(MORNING) })).toBe(true);
    expect(await store.saveHistory(lead, metadata, { savedAt: Date.parse(AFTERNOON) })).toBe(true);
    patchWithCleanup(crm, { isDegraded: () => true });
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Message-body", { text: "Harbor note" });
    expect(".o_crm_offline_history_age").toHaveText(
        `History: ${formatSavedAge(Date.parse(MORNING))}`
    );
    expect(".o_crm_offline_activity_age").toHaveText(
        `Activities: ${formatSavedAge(Date.parse(AFTERNOON))}`
    );
    await contains(".o_crm_offline_helper", {
        text: "Older messages aren't saved on this device.",
    });
    await openFormView(LEAD, other, { arch: CHATTER_FORM });
    await contains(".o_crm_offline_helper", { text: "History isn't saved on this device." });
    expect(".o-mail-Message-body").toHaveCount(0);
    expect(await store.evictLeads([lead])).toBe(true);
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o_crm_offline_helper", { text: "History isn't saved on this device." });
    expect(
        ".o-mail-Message-body, .o_crm_offline_history_age, .o_crm_offline_activity_age"
    ).toHaveCount(0);
    expect(requests).toEqual([]);
});

function noteParams(id, body, model = LEAD) {
    return {
        thread_model: model,
        thread_id: id,
        post_data: { subtype_xmlid: "mail.mt_note", message_type: "comment", body },
        context: { allowed_company_ids: [1], lang: "en" },
    };
}

function installSender(crm, submit) {
    patchWithCleanup(crm, {
        isPhoneOrApp: () => true,
        getWriteDecision(op, { degraded }) {
            const prepared = crmOfflineOperations.prepare(op);
            const message = crmOfflineOperations.checkEligibility(
                prepared,
                { ready: true },
                degraded ? "offline" : "online"
            );
            return message ? { status: "unavailable", message } : { status: "protected_write" };
        },
    });
    patchWithCleanup(crm.offline, {
        submit(name, op) {
            expect(name).toBe("crm");
            return submit(crmOfflineOperations.prepare(op), op);
        },
    });
}

test("Keep guarded notes inside the mail post mutex", async () => {
    const { lead, other, crm, mail } = await setupChatter();
    const held = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const first = noteParams(lead, "First note");
    const second = noteParams(other, "Second note");
    const result = { store_data: { [MESSAGE]: [message(80, lead, "First note")] }, message_id: 80 };
    const seen = [];
    const unkeyed = [];
    onRpc(NOTE_ROUTE, () => unkeyed.push(NOTE_ROUTE));
    installSender(crm, ({ request }) => {
        seen.push(request);
        entered.resolve();
        return request.params.thread_id === lead
            ? held.promise
            : Promise.resolve({ applied: true, result: false });
    });
    const posting = mail.doMessagePost(first);
    const waiting = mail.doMessagePost(second);
    try {
        await entered.promise;
        await advanceFrame();
        expect(seen).toEqual([{ url: "/crm/offline/message_post", params: first }]);
        expect(unkeyed).toEqual([]);
    } finally {
        held.resolve({ applied: true, result });
        await Promise.all([posting, waiting]);
    }
    expect(await posting).toBe(result);
    expect(await waiting).toBe(false);
    expect(seen).toEqual([
        { url: "/crm/offline/message_post", params: first },
        { url: "/crm/offline/message_post", params: second },
    ]);
    expect(unkeyed).toEqual([]);
});

test("Keep healthy desktop and non-CRM notes on the normal mail route", async () => {
    const { lead, partner, crm, mail } = await setupChatter();
    const requests = [];
    const reply = { store_data: {}, message_id: 80 };
    onRpc(NOTE_ROUTE, async (request) => {
        requests.push((await request.json()).params);
        return reply;
    });
    patchWithCleanup(crm.offline, { submit: () => expect.step("Unexpected protected submit") });
    const desktop = noteParams(lead, "Desktop note");
    const otherApp = noteParams(partner, "Partner note", "res.partner");
    expect(await mail.doMessagePost(desktop)).toEqual(reply);
    crm.state.crmLost = true;
    expect(await mail.doMessagePost(otherApp)).toEqual(reply);
    expect(requests).toEqual([desktop, otherApp]);
    expect.verifySteps([]);
});

test("Show accepted notes once and replace them with the sent message", async () => {
    const { lead, other, crm, mail } = await setupChatter();
    const requests = [];
    const held = Promise.withResolvers();
    const entered = Promise.withResolvers();
    let rows = [];
    mountReply(requests, lead, () => rows);
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Thread");
    const otherThread = mail[THREAD].insert(threadRow(other));
    const params = noteParams(lead, "Accepted note");
    installSender(crm, async (value, op) => {
        entered.resolve();
        await held.promise;
        const entry = { key: "note-1", state: "pending", time: Date.now(), value };
        op.onQueued(entry);
        crm.state.entries = [entry];
        return { queued: true };
    });
    onRpc(NOTE_ROUTE, () => expect.step("Unexpected mail retry"));
    const posting = mail.doMessagePost(params);
    try {
        await entered.promise;
        expect(".o_crm_offline_note_status").toHaveCount(0);
    } finally {
        held.resolve();
        await posting;
    }
    expect(await posting).toBe(undefined);
    await contains(".o-mail-Message-header .o_crm_offline_note_status", {
        text: "Waiting to send",
        count: 1,
    });
    const thread = mail[THREAD].get({ model: LEAD, id: lead });
    expect(thread.transientMessages).toHaveLength(1);
    expect(otherThread.messages).toHaveLength(0);
    rows = [message(80, lead, "Accepted note")];
    crm.state.entries = [];
    await contains(".o-mail-Message[data-persistent] .o-mail-Message-body", {
        text: "Accepted note",
        count: 1,
    });
    expect(".o_crm_offline_note_status").toHaveCount(0);
    expect(thread.messages.map(({ id }) => id)).toEqual([80]);
    expect(thread.transientMessages).toHaveLength(0);

    expect(await mail.doMessagePost(noteParams(lead, "Unsent note"))).toBe(undefined);
    await contains(".o-mail-Message-header .o_crm_offline_note_status", {
        text: "Waiting to send",
    });
    const beforeRefusal = requests.length;
    crm.state.entries = [
        { ...crm.state.entries[0], state: "rejected", reason: "lead_unavailable" },
    ];
    await contains(".o-mail-Message-header .o_crm_offline_note_status", { text: "Not sent" });
    expect(".o-mail-Message .btn[title^='Failed to post']").toHaveCount(0);
    expect(requests).toHaveLength(beforeRefusal);
    expect(otherThread.messages).toHaveLength(0);
    expect.verifySteps([]);
});

test("Refuse a note without exposing the server error or offering a mail retry", async () => {
    const { lead, other, crm, mail } = await setupChatter();
    const thread = mail[THREAD].insert(threadRow(lead));
    const otherThread = mail[THREAD].insert(threadRow(other));
    const message = "This lead is no longer available to you.";
    installSender(crm, (value) => {
        const verdict = crmOfflineOperations.classify({
            entry: { value },
            error: {
                exceptionName: "werkzeug.exceptions.NotFound",
                message: "Internal server detail",
            },
        });
        return Promise.resolve({
            refused: true,
            error: new Error(crmOfflineOperations.reason(verdict.reason)),
        });
    });
    onRpc(NOTE_ROUTE, () => expect.step("Unexpected mail retry"));
    await expect(mail.doMessagePost(noteParams(lead, "Refused note"))).rejects.toThrow(message);
    expect(thread.messages).toHaveLength(0);
    expect(otherThread.messages).toHaveLength(0);
    expect.verifySteps([]);
});

function observeActivityBroadcast(mail) {
    const broadcasts = [];
    patchWithCleanup(mail, {
        activityBroadcastChannel: {
            postMessage(message) {
                if (message.type === "RELOAD_CHATTER") {
                    broadcasts.push(message);
                }
            },
        },
    });
    return broadcasts;
}

test("Send activity feedback with its attachments and reload only on success", async () => {
    const { lead, other, partner, crm, mail } = await setupChatter();
    const broadcasts = observeActivityBroadcast(mail);
    const target = mail[ACTIVITY].insert(
        { ...activity(11, lead, "Call Harbor"), feedback: "Spoke to Harbor" },
        { broadcast: false }
    );
    const untouched = mail[ACTIVITY].insert(activity(12, other, "Call Hill"), { broadcast: false });
    const outsideCrm = mail[ACTIVITY].insert(activity(13, partner, "Call Garden", "res.partner"), {
        broadcast: false,
    });
    const requests = [];
    const online = [];
    let result = 80;
    installSender(crm, ({ request }) => {
        requests.push(request);
        return Promise.resolve({ applied: true, result });
    });
    onRpc("action_feedback", ({ args }) => online.push(args));
    expect(await target.markAsDone([9])).toBe(undefined);
    expect(requests[0]).toEqual({
        url: "/crm/offline/call_kw/mail.activity/action_feedback",
        params: {
            model: ACTIVITY,
            method: "action_feedback",
            args: [[target.id]],
            kwargs: {
                context: requests[0].params.kwargs.context,
                attachment_ids: [9],
                feedback: "Spoke to Harbor",
            },
        },
    });
    expect(requests[0].params.kwargs.context.allowed_company_ids).toEqual([1]);
    expect(broadcasts).toEqual([{ type: "RELOAD_CHATTER", payload: { model: LEAD, id: lead } }]);
    result = false;
    await expect(target.markAsDone()).rejects.toThrow(
        "This activity was already marked done. Your note was not added."
    );
    expect(
        crmOfflineOperations.classify({ entry: { value: { request: requests[1] } }, result })
    ).toEqual({
        state: "rejected",
        reason: "activity_already_done",
    });
    crm.state.crmLost = true;
    await expect(target.markAsDone([9])).rejects.toThrow("Needs a connection.");
    expect(requests).toHaveLength(2);
    expect(broadcasts).toHaveLength(1);
    expect(mail[MESSAGE].get(80)).toBe(undefined);
    await outsideCrm.markAsDone();
    expect(online).toEqual([[[outsideCrm.id]]]);
    expect(broadcasts.at(-1)).toEqual({
        type: "RELOAD_CHATTER",
        payload: { model: "res.partner", id: partner },
    });
    expect(untouched.exists()).toBe(true);
});

test("Reload a mounted lead's activities only after the pending entry retires", async () => {
    const { lead, other, crm, mail } = await setupChatter();
    const targetRow = activity(11, lead, "Call Harbor");
    const otherRow = activity(12, other, "Call Hill");
    let rows = [targetRow];
    const requests = [];
    mountReply(
        requests,
        lead,
        () => [],
        () => rows
    );
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Activity", { text: "Call Harbor" });
    const broadcasts = observeActivityBroadcast(mail);
    mail[ACTIVITY].insert(otherRow, { broadcast: false });
    const target = mail[ACTIVITY].get(targetRow.id);
    const prepared = [];
    installSender(crm, (value, op) => {
        prepared.push(value);
        const entry = { key: "activity-1", state: "pending", time: Date.now(), value };
        op.onQueued(entry);
        crm.state.entries = [entry];
        return Promise.resolve({ queued: true });
    });
    const before = requests.length;
    await target.markAsDone();
    await advanceFrame();
    expect(prepared[0].request.params.kwargs.attachment_ids).toEqual([]);
    expect(broadcasts).toEqual([]);
    expect(requests).toHaveLength(before);
    expect(".o-mail-Activity").toHaveText(/Call Harbor/);
    rows = [];
    crm.state.entries = [];
    await contains(".o-mail-Activity", { count: 0 });
    expect(broadcasts).toEqual([{ type: "RELOAD_CHATTER", payload: { model: LEAD, id: lead } }]);
    expect(requests.slice(before).filter(([name]) => name === THREAD)).toHaveLength(1);
    expect(mail[ACTIVITY].get(otherRow.id).exists()).toBe(true);
});
