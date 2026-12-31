import { captureChatterMetadata, captureChatterWindow } from "@crm/offline/crm_chatter_offline";
import { crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { formatSavedAge } from "@crm/offline/crm_offline_reasons";
import { openCrmOfflineStore } from "@crm/offline/crm_offline_store";
import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import { Chatter } from "@mail/chatter/web_portal_project/chatter";
import {
    click as clickMail,
    contains,
    insertText,
    listenStoreFetch,
    openFormView,
    start,
    startServer,
    waitStoreFetch,
} from "@mail/../tests/mail_test_helpers";
import { Store } from "@mail/model/store";
import { prettifyMessageText, trimEmptyBlocksAround } from "@mail/utils/common/format";
import {
    after,
    before,
    beforeEach,
    describe,
    expect,
    freezeTime,
    globals,
    mockDate,
    test,
    waitUntil,
} from "@odoo/hoot";
import { advanceFrame, click, queryAll } from "@odoo/hoot-dom";
import { markup, Resource, signal } from "@odoo/owl";
import {
    contains as containsWeb,
    destroyApp,
    getService,
    makeMockServer,
    makeServerError,
    makeTestApp,
    mockService,
    onRpc,
    patchWithCleanup,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { emojiLoader } from "@web/core/emoji_picker/emoji_loader";
import { ConnectionLostError, makeErrorFromResponse, rpc, rpcBus } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { getOfflineJournal, prepareQueueKey } from "@web/core/offline/offline_scope";
import { Registry, registry } from "@web/core/registry";
import { services } from "@web/core/services";
import { user } from "@web/core/user";
import { Mutex } from "@web/core/utils/concurrency";
import { IndexedDB } from "@web/core/utils/indexed_db";
import { deepCopy } from "@web/core/utils/objects";
import { session } from "@web/session";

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

beforeEach(() => {
    patchWithCleanup(browser, { requestIdleCallback: (callback) => queueMicrotask(callback) });
});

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

const legacySyncByCrm = new WeakMap();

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
        try {
            await Promise.all(captures);
            await store?.clearReadData({ allCompanies: true });
        } finally {
            destroyApp();
            const legacySync = legacySyncByCrm.get(crm);
            if (legacySync) {
                await legacySync.getUnlockedDef();
            }
        }
    });
    return { lead, other, partner, crm, mail, store, captures, captureTimes };
}

test("Deleting a missing chatter draft does not write to IndexedDB", async () => {
    const { lead, other, store } = await setupChatter();
    const draft = { composerHtml: "Draft" };
    expect(await store.saveChatterDraft(lead, draft)).toBe(true);
    expect(await store.saveChatterDraft(other, draft)).toBe(true);
    patchWithCleanup(IDBObjectStore.prototype, {
        delete(key) {
            if (this.name === "records" && key.at(-2) === "chatterDraft") {
                expect.step("delete draft");
            }
            return super.delete(key);
        },
    });
    await store.deleteChatterDraft(lead);
    await store.deleteChatterDraft(lead);
    expect(await store.getChatterDraft(lead)).toBe(undefined);
    expect(await store.getChatterDraft(other)).toEqual(draft);
    expect.verifySteps(["delete draft"]);
});

function captureReply(requests, reply) {
    onRpc("/mail/store", async (request) => {
        const { params } = await request.json();
        const chatter = params.fetch_params.filter(
            (entry) => Array.isArray(entry) && [THREAD, MESSAGES_ROUTE].includes(entry[0])
        );
        if (chatter.length) {
            requests.push(...chatter);
            return reply(chatter, params);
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
                attachments: [41],
            }),
            threadRow(2, { defaultSubject: "Hill", activities: [12] }),
        ],
        [ACTIVITY]: [activity(11, 1, "Call Harbor"), activity(12, 2, "Call Hill")],
        [MESSAGE]: [
            message(31, 2, "Hill note"),
            { ...message(32, 1, "Harbor note"), attachment_ids: [41] },
        ],
        "ir.attachment": [{ id: 41, name: "Harbor.txt" }],
        DataResponse: [
            { id: 4, messages: [31] },
            { id: 5, messages: [32] },
            { id: 6, messages: [] },
        ],
    };
    const metadata = captureChatterMetadata(data, 1, [
        "defaultSubject",
        "activities",
        "attachments",
    ]);
    expect(metadata.fields.defaultSubject.values).toEqual({ defaultSubject: "Harbor" });
    expect(metadata.fields.attachments.related["ir.attachment"]).toEqual([
        { id: 41, name: "Harbor.txt" },
    ]);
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
    let authorName = "Author at first capture";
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
            ...page.map((id) => ({
                ...message(id, lead, `Harbor note ${id}`),
                author_id: partner,
            })),
            message(50, other, "Hill note"),
        ],
        "res.partner": [{ id: partner, name: authorName }],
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
    authorName = "Author at second capture";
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
    const savedIds = [40, 38, 30];
    for (const id of savedIds) {
        mail[MESSAGE].get(id).delete();
    }
    const batches = [];
    patchWithCleanup(Store.prototype, {
        MAKE_UPDATE(fn) {
            if (this._ !== mail._ || this._.UPDATE) {
                return super.MAKE_UPDATE(fn);
            }
            const missing = savedIds.filter((id) => !mail[MESSAGE].get(id));
            const result = super.MAKE_UPDATE(fn);
            const inserted = missing.filter((id) => mail[MESSAGE].get(id));
            if (inserted.length) {
                batches.push(inserted);
            }
            return result;
        },
    });
    const pageResult = await restored.fetchMessagesData({ fetchParams: { before: 41, limit: 5 } });
    expect(messageIds(pageResult)).toEqual(savedIds);
    expect(batches).toEqual([savedIds]);
    expect(pageResult.messages.map(({ author_id }) => [author_id.id, author_id.name])).toEqual(
        savedIds.map(() => [partner, "Author at first capture"])
    );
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

function chatterRpcError(id, exceptionName, message) {
    return new Response(
        JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: 200, message, data: { name: exceptionName, message } },
        })
    );
}

for (const revoked of [false, true]) {
    test(
        revoked
            ? "Chatter keeps CRM guidance for a revoked lead"
            : "A healthy deletion leaves missing chatter to native Mail",
        async () => {
            const { lead, crm, mail } = await setupChatter();
            let readable = true;
            captureReply([], (chatter) => ({
                [THREAD]: [threadRow(lead, { hasReadAccess: readable, hasWriteAccess: readable })],
                DataResponse: chatter
                    .filter(([name]) => name === MESSAGES_ROUTE)
                    .map(([, , id]) => ({ id, _resolve: true, messages: [] })),
            }));
            await openFormView(LEAD, lead, { arch: CHATTER_FORM });
            await contains(".o-mail-Chatter-logNote:not([disabled])");
            if (!revoked) {
                await getService("orm").unlink(LEAD, [lead]);
            }
            readable = false;
            await mail.fetchStoreData(THREAD, {
                thread_model: LEAD,
                thread_id: lead,
                request_list: [],
            });
            await waitUntil(
                () => mail[THREAD].get({ model: LEAD, id: lead })?.hasReadAccess === false
            );
            if (revoked) {
                crm.state.revokedLeadIds = new Set([lead]);
                await contains(".o-mail-Chatter [role=status]", {
                    text: "This lead is no longer available to you.",
                });
                expect(".o-mail-Chatter-content").toHaveCount(0);
            } else {
                await contains(".o-mail-Chatter-logNote[disabled]");
                expect(".o-mail-Chatter-content").toHaveCount(1);
                expect(".o-mail-Chatter [role=status]").toHaveCount(0);
                expect(".o_crm_offline_helper").toHaveCount(0);
            }
        }
    );
}

for (const [suffix, startRevalidation] of [
    ["", false],
    [" during startup readiness", true],
]) {
    test(`A denied Contact suggestion does not block live CRM chatter${suffix}`, async () => {
        const { lead, crm, mail, store, captures } = await setupChatter();
        const key = { model: LEAD, id: lead };
        const suggestedRecipients = [{ name: "Old Contact" }];
        const thread = mail[THREAD].insert({ ...key, suggestedRecipients });
        await store.saveHistory(lead, {
            fields: { suggestedRecipients: { values: { suggestedRecipients } } },
        });
        const generation = crm.generation;
        const requests = [];
        onRpc("/mail/store", async (request) => {
            const { id, params } = await request.json();
            const current = params.fetch_params.filter(
                (entry) => Array.isArray(entry) && entry[1]?.thread_id === lead
            );
            if (!current.length) {
                return;
            }
            const requested = current.flatMap(([, params]) => params.request_list ?? []);
            requests.push(requested);
            if (requested.includes("suggestedRecipients")) {
                if (startRevalidation && !crm.state.checking) {
                    crm.beginRevalidation();
                }
                return chatterRpcError(id, "odoo.exceptions.AccessError", "Contact read denied");
            }
            return {
                [THREAD]: [
                    threadRow(lead, {
                        ...(requested.includes("activities") && { activities: [11] }),
                    }),
                ],
                [ACTIVITY]: [activity(11, lead, "Call Harbor")],
                [MESSAGE]: [message(40, lead, "Authorized note")],
                DataResponse: current
                    .filter(([name]) => name === MESSAGES_ROUTE)
                    .map(([, , id]) => ({ id, _resolve: true, messages: [40] })),
            };
        });
        await openFormView(LEAD, lead, { arch: CHATTER_FORM });
        await contains(".o-mail-Message-body", { text: "Authorized note" });
        await contains(".o-mail-Activity", { text: "Call Harbor" });
        await contains(".o-mail-Chatter-logNote:not([disabled])");
        expect(".modal").toHaveCount(0);
        expect(thread.hasReadAccess).toBe(true);
        expect(thread.suggestedRecipients).toEqual([]);
        await Promise.all(captures);
        expect(crm.state.checking).toBe(startRevalidation);
        expect(crm.generation).toBe(generation + Number(startRevalidation));
        expect(
            (await store.getHistoryMetadata(lead)).fields.suggestedRecipients.value.values
        ).toEqual({
            suggestedRecipients: startRevalidation ? suggestedRecipients : [],
        });
        const denied = requests.findIndex((fields) => fields.includes("suggestedRecipients"));
        expect(denied).toBeGreaterThan(-1);
        expect(requests[denied + 1]).toEqual(
            requests[denied].filter((field) => field !== "suggestedRecipients")
        );
    });
}

for (const transition of [
    "finishes before the denial",
    "finishes during the retry",
    "starts during the retry",
    "invalidates reads before the denial",
    "invalidates reads during the retry",
]) {
    test(`An optional Contact denial stays nonblocking when online boot ${transition}`, async () => {
        const { lead, crm, mail, store, captures } = await setupChatter();
        const suggestedRecipients = [{ name: "Old Contact" }];
        await store.saveHistory(lead, {
            fields: { suggestedRecipients: { values: { suggestedRecipients } } },
        });
        const startBoot = () => {
            crm.beginRevalidation({ onlineBoot: true });
            expect(crm.state.checkingOnlineBoot).toBe(true);
        };
        if (transition !== "starts during the retry") {
            startBoot();
        }
        const finishBoot = () => {
            crm.state.savedScopeBlocked = false;
            crm.finishRevalidation();
        };
        const requests = [];
        onRpc("/mail/store", async (request) => {
            const { id, params } = await request.json();
            const entry = params.fetch_params.find(
                (entry) => Array.isArray(entry) && entry[0] === THREAD
            );
            if (!entry) {
                return;
            }
            const { request_list: fields } = entry[1];
            requests.push(fields);
            if (fields.includes("suggestedRecipients")) {
                if (transition === "finishes before the denial") {
                    finishBoot();
                } else if (transition === "invalidates reads before the denial") {
                    crm.invalidateReads();
                }
                return chatterRpcError(id, "odoo.exceptions.AccessError", "Contact read denied");
            }
            if (transition === "finishes during the retry") {
                finishBoot();
            } else if (transition === "starts during the retry") {
                startBoot();
            } else if (transition === "invalidates reads during the retry") {
                crm.invalidateReads();
            }
            return {
                [THREAD]: [threadRow(lead, { activities: [11] })],
                [ACTIVITY]: [activity(11, lead, "Call Harbor")],
            };
        });
        await mail.fetchStoreData(THREAD, {
            thread_model: LEAD,
            thread_id: lead,
            request_list: ["suggestedRecipients", "activities"],
        });
        const thread = mail[THREAD].get({ model: LEAD, id: lead });
        if (transition === "invalidates reads during the retry") {
            expect(thread).toBe(undefined);
            expect(mail[ACTIVITY].get(11)).toBe(undefined);
        } else {
            expect(thread.hasReadAccess).toBe(true);
            expect(thread.activities.map(({ id }) => id)).toEqual([11]);
            expect(thread.suggestedRecipients).toEqual([]);
        }
        expect(requests).toEqual([["suggestedRecipients", "activities"], ["activities"]]);
        expect(captures).toEqual([]);
        expect(
            (await store.getHistoryMetadata(lead)).fields.suggestedRecipients.value.values
        ).toEqual({
            suggestedRecipients,
        });
    });
}

test("Recover a mixed CRM batch without removing authorized Contact suggestions", async () => {
    const { lead, other, mail } = await setupChatter();
    const requests = [];
    onRpc("/mail/store", async (request) => {
        const { id, params } = await request.json();
        const metadata = params.fetch_params.filter(
            (entry) => Array.isArray(entry) && entry[0] === THREAD
        );
        if (!metadata.length) {
            return;
        }
        const recipients = metadata.filter(([, params]) =>
            params.request_list.includes("suggestedRecipients")
        );
        requests.push(recipients.map(([, params]) => params.thread_id));
        if (recipients.some(([, params]) => params.thread_id === lead)) {
            return chatterRpcError(id, "odoo.exceptions.AccessError", "Contact read denied");
        }
        return {
            [THREAD]: metadata.map(([, params]) =>
                threadRow(params.thread_id, {
                    ...(params.request_list.includes("suggestedRecipients") && {
                        suggestedRecipients: [{ name: "Available Contact" }],
                    }),
                })
            ),
        };
    });
    await Promise.all(
        [lead, other].map((id) =>
            mail.fetchStoreData(THREAD, {
                thread_model: LEAD,
                thread_id: id,
                request_list: ["suggestedRecipients"],
            })
        )
    );
    expect(requests).toEqual([[lead, other], [], [lead], [other]]);
    expect(mail[THREAD].get({ model: LEAD, id: lead }).suggestedRecipients).toEqual([]);
    expect(mail[THREAD].get({ model: LEAD, id: other }).suggestedRecipients).toEqual([
        { name: "Available Contact" },
    ]);
});

for (const [label, model, exceptionName, attempts] of [
    ["primary lead denial", LEAD, "AccessError", 2],
    ["another model's denial", "res.partner", "AccessError", 1],
    ["other CRM errors", LEAD, "UserError", 1],
]) {
    test(`Live chatter preserves ${label}`, async () => {
        const { lead, partner, crm, mail } = await setupChatter();
        const recordId = model === LEAD ? lead : partner;
        const requests = [];
        onRpc("/mail/store", async (request) => {
            const { id, params } = await request.json();
            const entry = params.fetch_params.find(
                (entry) => Array.isArray(entry) && entry[0] === THREAD
            );
            if (!entry) {
                return;
            }
            const [, { request_list: fields }] = entry;
            requests.push(fields);
            if (fields.includes("suggestedRecipients")) {
                crm.beginRevalidation();
                return chatterRpcError(
                    id,
                    `odoo.exceptions.${exceptionName}`,
                    "Original chatter error"
                );
            }
            return {
                [THREAD]: [{ model, id: recordId, hasReadAccess: false, hasWriteAccess: false }],
            };
        });
        await expect(
            mail.fetchStoreData(THREAD, {
                thread_model: model,
                thread_id: recordId,
                request_list: ["suggestedRecipients"],
            })
        ).rejects.toThrow("Original chatter error");
        expect(requests).toHaveLength(attempts);
        expect(mail[THREAD].get({ model, id: recordId })).toBe(undefined);
    });
}

test("A denied non-CRM request still rejects a mixed chatter batch during startup readiness", async () => {
    const { lead, partner, crm, mail } = await setupChatter();
    const requests = [];
    onRpc("/mail/store", async (request) => {
        const { id, params } = await request.json();
        const metadata = params.fetch_params.filter(
            (entry) => Array.isArray(entry) && entry[0] === THREAD
        );
        if (!metadata.length) {
            return;
        }
        requests.push(
            metadata.map(([, { thread_model, request_list }]) => [thread_model, request_list])
        );
        if (requests.length === 1) {
            crm.beginRevalidation();
        }
        return chatterRpcError(
            id,
            "odoo.exceptions.AccessError",
            "Unrelated Contact thread denied"
        );
    });
    const results = await Promise.allSettled([
        mail.fetchStoreData(THREAD, {
            thread_model: LEAD,
            thread_id: lead,
            request_list: ["suggestedRecipients"],
        }),
        mail.fetchStoreData(THREAD, {
            thread_model: "res.partner",
            thread_id: partner,
            request_list: ["activities"],
        }),
    ]);
    expect(results.map(({ reason }) => reason?.message)).toEqual([
        "Unrelated Contact thread denied",
        "Unrelated Contact thread denied",
    ]);
    expect(requests).toEqual([
        [
            [LEAD, ["suggestedRecipients"]],
            ["res.partner", ["activities"]],
        ],
        [
            [LEAD, []],
            ["res.partner", ["activities"]],
        ],
    ]);
});

for (const scopeChange of ["owner ends", "companies switch", "lead is revoked"]) {
    test(`Live chatter discards the recovery reply if the ${scopeChange}`, async () => {
        const { lead, crm, mail } = await setupChatter();
        const requests = [];
        onRpc("/mail/store", async (request) => {
            const { id, params } = await request.json();
            const entry = params.fetch_params.find(
                (entry) => Array.isArray(entry) && entry[0] === THREAD
            );
            if (!entry) {
                return;
            }
            const { request_list: fields } = entry[1];
            requests.push(fields);
            if (fields.includes("suggestedRecipients")) {
                return chatterRpcError(id, "odoo.exceptions.AccessError", "Contact read denied");
            }
            if (scopeChange === "owner ends") {
                crm.state.ownerActive = false;
            } else if (scopeChange === "companies switch") {
                const companies = [...user.context.allowed_company_ids, 2];
                patchWithCleanup(user, {
                    get context() {
                        return { ...super.context, allowed_company_ids: companies };
                    },
                });
                crm.onCompaniesChanged();
            } else {
                crm.state.revokedLeadIds = new Set([lead]);
            }
            return { [THREAD]: [threadRow(lead)] };
        });
        await expect(
            mail.fetchStoreData(THREAD, {
                thread_model: LEAD,
                thread_id: lead,
                request_list: ["suggestedRecipients", "activities"],
            })
        ).rejects.toThrow("Contact read denied");
        expect(requests).toEqual([["suggestedRecipients", "activities"], ["activities"]]);
        expect(mail[THREAD].get({ model: LEAD, id: lead })).toBe(undefined);
    });
}

test("Destroying the web client clears lead notes without waiting for owner purges", async () => {
    const { lead, mail } = await setupChatter();
    const thread = mail[THREAD].insert(threadRow(lead));
    mail[MESSAGE].insert({ ...message(40, lead, "Harbor note"), thread });
    expect(String(mail[MESSAGE].get(40).body)).toBe("Harbor note");
    expect(mail[MESSAGE].get(40).thread).toBe(thread);

    destroyApp();

    expect(mail[MESSAGE].get(40)).toBe(undefined);
});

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
    const thread = getService("mail.store")[THREAD].get({ model: LEAD, id: lead });
    expect(messageIds(await thread.fetchMessagesData({ fetchParams: { before: 35 } }))).toEqual([]);
    await advanceFrame();
    expect(".o_crm_offline_history_age").toHaveText(
        `History: ${formatSavedAge(Date.parse(MORNING))}`
    );
    expect(".o_crm_offline_activity_age").toHaveText(
        `Activities: ${formatSavedAge(Date.parse(AFTERNOON))}`
    );
    expect(".o_crm_offline_history_gap").toHaveText("Older messages aren't saved on this device.");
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

for (const mode of ["saved", "invalidated", "healthy", "phone", "recovered"]) {
    test(`Mount a 30-note CRM form history: ${mode}`, async () => {
        const { lead, crm, mail, store } = await setupChatter();
        const recovered = mode === "recovered";
        const showsSaved = mode === "saved" || mode === "invalidated";
        if (mode === "phone" || recovered) {
            patchWithCleanup(crm, { isPhoneOrApp: () => true });
        }
        const windows = [100, 70].map((start) =>
            Array.from({ length: 15 }, (_, offset) => {
                const id = start - offset;
                return { ...message(id, lead, `Note ${id}`), related: {} };
            })
        );
        const rows = windows.flat();
        const notes = rows.map(({ id }) => `Note ${id}`);
        const requests = [];
        mountReply(requests, lead, () => rows);
        mockDate(AFTERNOON);
        const savedAt = Date.parse(MORNING);
        const network = Promise.withResolvers();
        if (showsSaved || recovered) {
            const details = { id: lead, display_name: "Saved Harbor", name: "Saved Harbor" };
            expect(
                await store.saveLead(lead, {
                    specification: { display_name: {}, name: {} },
                    records: [details],
                })
            ).toBe(true);
            const savedWindows = recovered
                ? [
                      {
                          window: {
                              limit: 30,
                              messages: [
                                  { ...message(80, lead, "Saved before recovery"), related: {} },
                              ],
                          },
                      },
                  ]
                : [
                      { window: { after: 85, limit: 30, messages: windows[0] } },
                      { window: { before: 71, limit: 30, messages: windows[1] } },
                  ];
            expect(await store.saveHistory(lead, savedWindows, { savedAt })).toBe(true);
            crm.state.bootOffline = true;
            after(network.resolve);
            onRpc(LEAD, "web_read", async ({ parent }) => {
                await network.promise;
                return parent();
            });
        }

        const frames = new Map();
        let handle = 0;
        patchWithCleanup(browser, {
            requestAnimationFrame(callback) {
                frames.set(++handle, callback);
                return handle;
            },
            cancelAnimationFrame(id) {
                frames.delete(id);
            },
        });
        const runFrame = () => {
            const callbacks = [...frames.values()];
            frames.clear();
            for (const callback of callbacks) {
                callback(performance.now());
            }
        };
        await openFormView(LEAD, lead, {
            arch: CHATTER_FORM.replace("<form>", '<form js_class="crm_form">'),
        });
        const body = ".o-mail-Thread .o-mail-Message-body";
        const busy = '.o-mail-Thread[aria-busy="true"]';
        const gap = ".o_crm_offline_history_gap";
        const noteTexts = () => queryAll(body).map((element) => element.textContent.trim());
        if (recovered) {
            await contains(body, { text: "Saved before recovery" });
            crm.beginRevalidation();
            await contains(".o-mail-Chatter", { count: 0 });
            crm.invalidateReads();
            expect(mail[THREAD].get({ model: LEAD, id: lead })).toBe(undefined);
            expect(requests).toEqual([]);
            Object.assign(crm.state, {
                bootOffline: false,
                savedScopeBlocked: false,
                savedCompanyScopeChecked: true,
            });
            crm.finishRevalidation();
            network.resolve();
        }
        await contains(body, { text: notes[0] });
        const [first] = queryAll(body);
        if (mode === "healthy") {
            expect(noteTexts()).toEqual(notes);
            expect(busy).toHaveCount(0);
            expect(requests.length).toBeGreaterThan(0);
            return;
        }

        const thread = mail[THREAD].get({ model: LEAD, id: lead });
        expect(thread.messages.map(({ id }) => id)).toEqual(rows.map(({ id }) => id).reverse());
        expect(noteTexts()).toEqual(notes.slice(0, 5));
        expect(busy).toHaveCount(1);
        expect(gap).toHaveCount(0);
        expect('.o-mail-Thread button:contains("Load More")').toHaveCount(0);
        const age = `History: ${formatSavedAge(savedAt)}`;
        const historyAge = ".o_crm_offline_history_age";
        if (showsSaved) {
            expect(historyAge).toHaveText(age);
        } else {
            expect(historyAge).toHaveCount(0);
            expect(requests.filter(([route]) => route === MESSAGES_ROUTE)).toHaveLength(1);
        }
        if (mode === "invalidated") {
            crm.beginRevalidation();
            await contains(busy, { count: 0 });
            runFrame();
            await advanceFrame();
            expect(body).toHaveCount(0);
            expect(".o_crm_offline_history_age").toHaveCount(0);
            expect(requests).toEqual([]);
            return;
        }

        const [timeline] = queryAll(busy);
        const chatter = timeline.closest(".o-mail-Chatter");
        chatter.style.maxHeight = "180px";
        chatter.style.overflowY = "auto";
        chatter.querySelector(".o-mail-Chatter-content").style.flexShrink = "0";
        timeline.focus({ preventScroll: true });
        chatter.scrollTop = 60;
        expect(chatter.scrollTop).toBe(60);
        for (let count = 10; count <= rows.length; count += 5) {
            await waitUntil(() => frames.size > 0);
            runFrame();
            await contains(body, { count });
            expect(noteTexts()).toEqual(notes.slice(0, count));
            expect(chatter.scrollTop).toBe(60);
        }
        expect(queryAll(body)[0]).toBe(first);
        expect(timeline).toBeFocused();
        expect(busy).toHaveCount(0);
        expect('.o-mail-Thread button:contains("Load More")').toHaveCount(1);
        if (showsSaved) {
            expect(gap).toHaveCount(1);
            const entries = queryAll(`${body}, ${gap}`).map((element) =>
                element.textContent.trim()
            );
            expect(entries).toEqual([
                ...notes.slice(0, 15),
                "Older messages aren't saved on this device.",
                ...notes.slice(15),
            ]);
            expect(historyAge).toHaveText(age);
            expect(requests).toEqual([]);
        } else {
            expect(gap).toHaveCount(0);
            expect(historyAge).toHaveCount(0);
            expect(requests.filter(([route]) => route === MESSAGES_ROUTE)).toHaveLength(1);
        }
    });
}

test("Load More reaches the oldest captured note through the offline gate", async () => {
    const { lead, crm, mail, store } = await setupChatter();
    patchWithCleanup(crm, { isPhoneOrApp: () => true });
    await store.saveLead(lead, {
        specification: { name: {}, display_name: {} },
        records: [{ id: lead, name: "Saved Harbor", display_name: "Saved Harbor" }],
    });
    const rows = Array.from({ length: 65 }, (_, index) => {
        const id = 65 - index;
        return message(id, lead, `Note ${id}`);
    });
    await store.saveHistory(lead, [
        { window: { limit: 30, messages: rows.slice(0, 30) } },
        { window: { before: 36, limit: 30, messages: rows.slice(30, 60) } },
        { window: { before: 6, limit: 30, messages: rows.slice(60) } },
    ]);
    const requests = [];
    mountReply(requests, lead);
    const detail = Promise.withResolvers();
    after(detail.resolve);
    onRpc(LEAD, "web_read", async ({ parent }) => {
        await detail.promise;
        return parent();
    });
    crm.state.bootOffline = true;
    await openFormView(LEAD, lead, {
        arch: CHATTER_FORM.replace("<form>", '<form js_class="crm_form">'),
    });
    const body = ".o-mail-Thread .o-mail-Message-body";
    await contains(body, { count: 30 });
    await Promise.all([mail.isReadyPromise, mail.messagingMenu.initializeCountersFetcher.fetch()]);
    onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }));
    await crm.offline.checkConnection();
    expect(crm.offline.isOffline()).toBe(true);

    const pager = '.o-mail-Thread:not([aria-busy="true"]) button:text("Load More")';
    const availablePager = `${pager}[data-available-offline][data-crm-offline-action="recovery"]:not(:disabled)`;
    for (const [beforeCount, afterCount] of [
        [30, 60],
        [60, 65],
    ]) {
        await contains(body, { count: beforeCount });
        await contains(availablePager);
        await click(availablePager);
        await contains(body, { count: afterCount });
    }
    expect(queryAll(body).map((node) => node.textContent.trim())).toEqual(
        rows.map(({ id }) => `Note ${id}`)
    );
    expect(pager).toHaveCount(0);
    expect(".o_crm_offline_history_gap").toHaveCount(0);
    expect(requests).toEqual([]);
});

for (const concurrent of [false, true]) {
    test(`Capture independent windows at idle from ${
        concurrent ? "out-of-order replies" : "one reply"
    }`, async () => {
        const { lead, partner, crm, mail, store, captures } = await setupChatter();
        const requests = [];
        const callbacks = [];
        const entered = Promise.withResolvers();
        const held = Promise.withResolvers();
        const thread = mail[THREAD].insert(threadRow(lead));
        patchWithCleanup(browser, { requestIdleCallback: (callback) => callbacks.push(callback) });
        mockDate(MORNING);
        captureReply(requests, async (chatter) => {
            if (concurrent && chatter[0][1].fetch_params.before === 40) {
                entered.resolve();
                await held.promise;
            }
            return {
                [MESSAGE]: [
                    {
                        ...message(30, lead, "Older page"),
                        author_id: partner,
                        thread: { model: LEAD, id: lead },
                    },
                    { ...message(80, lead, "Newer page"), author_id: partner },
                ],
                "res.partner": [{ id: partner, name: "Author at fetch" }],
                DataResponse: chatter.map(([, { fetch_params }, id]) => ({
                    id,
                    _resolve: true,
                    messages: [["ADD", [fetch_params.before === 40 ? 30 : 80]]],
                })),
            };
        });
        const channels = [...crm.loads.keys()];
        const ages = Object.keys(crm.state.ages);
        try {
            const older = thread.fetchMessagesData({
                fetchParams: { after: 20, before: 40, limit: 5 },
            });
            if (concurrent) {
                await entered.promise;
            }
            const newer = thread.fetchMessagesData({
                fetchParams: { after: 70, before: 90, limit: 5 },
            });
            if (concurrent) {
                await newer;
                held.resolve();
            }
            expect((await Promise.all([older, newer])).map(messageIds)).toEqual([[30], [80]]);
            expect(requests).toHaveLength(2);
            expect(await store.getHistory(lead)).toBe(undefined);
            expect(captures).toHaveLength(2);
            expect(mail[MESSAGE].get(30).author_id.name).toBe("Author at fetch");
            mail["res.partner"].get(partner).name = "Changed after insert";
            crm.state.crmLost = true;
        } finally {
            held.resolve();
            callbacks.forEach((callback) => callback());
        }
        await Promise.all(captures);
        const history = await store.getHistory(lead);
        expect(history.messages.map(({ id }) => id)).toEqual([80, 30]);
        expect(history.messages[1].related["res.partner"][0].name).toBe("Author at fetch");
        expect(history.messages[1].thread).toEqual({ model: LEAD, id: lead });
        expect(history.gaps).toInclude({ lower: 40, upper: 70 });
        expect([...crm.loads.keys()]).toEqual(channels);
        expect(Object.keys(crm.state.ages)).toEqual(ages);
    });
}

for (const clear of [false, true]) {
    test(
        clear
            ? "Do not restore a pre-drop idle reply after clearing the cache"
            : "Show the saved history age when an authorized idle capture commits after the drop",
        async () => {
            const { lead, crm, store, captures } = await setupChatter();
            const callbacks = [];
            const row = message(40, lead, "Note loaded before the drop");
            mockDate(MORNING);
            patchWithCleanup(browser, {
                requestIdleCallback: (callback) => callbacks.push(callback),
            });
            mountReply([], lead, () => [row]);
            try {
                await openFormView(LEAD, lead, { arch: CHATTER_FORM });
                await contains(".o-mail-Message-body", { text: row.body[1] });
                expect(await store.getHistoryPage(lead, { limit: 30 })).toBe(undefined);
                crm.state.crmLost = true;
                await contains(".o_crm_offline_helper", {
                    text: "History isn't saved on this device.",
                });
                if (clear) {
                    rpcBus.trigger("CLEAR-CACHES");
                    await crm.historyClear;
                }
            } finally {
                callbacks.splice(0).forEach((callback) => callback());
            }
            const saved = await Promise.all(captures);
            if (clear) {
                expect(saved).not.toInclude(true);
                expect(await store.getHistory(lead)).toBe(undefined);
                await contains(".o_crm_offline_helper", {
                    text: "History isn't saved on this device.",
                });
                expect(".o-mail-Message-body, .o_crm_offline_history_age").toHaveCount(0);
            } else {
                expect(saved).toInclude(true);
                const page = await store.getHistoryPage(lead, { limit: 30 });
                expect(messageIds(page)).toEqual([row.id]);
                await contains(".o-mail-Message-body", { text: row.body[1], count: 1 });
                expect(".o_crm_offline_history_age").toHaveText(
                    `History: ${formatSavedAge(page.savedAt)}`
                );
            }
        }
    );
}

test("Save and reopen a chatter window without native randomUUID", async () => {
    const { lead, crm, mail, captures, captureTimes } = await setupChatter();
    const thread = mail[THREAD].insert(threadRow(lead));
    const saved = message(40, lead, "Saved Harbor note");
    const requests = [];
    mountReply(requests, lead, () => [saved]);
    patchWithCleanup(crypto, { randomUUID: undefined });
    expect(crypto.randomUUID).toBe(undefined);

    expect(messageIds(await thread.fetchMessagesData())).toEqual([saved.id]);
    expect(await Promise.all(captures)).toEqual([true]);
    const reopened = await openCrmOfflineStore({ owner: crm.owner, getCompanyIds: () => [1] });
    expect(await reopened.getHistoryPage(lead, { limit: 30 })).toEqual({
        messages: [{ ...saved, related: {} }],
        missing: false,
        gaps: [],
        savedAt: captureTimes[0],
    });
    crm.state.crmLost = true;
    expect(messageIds(await thread.fetchMessagesData())).toEqual([saved.id]);
    expect(requests).toHaveLength(1);
});

for (const newestFirst of [true, false]) {
    test(`Keep a newer empty overlap when ${
        newestFirst ? "newer" : "older"
    } history saves first`, async () => {
        const { lead, crm, mail, store, captures, captureTimes } = await setupChatter();
        const requests = [];
        const callbacks = [];
        const entered = Promise.withResolvers();
        const held = Promise.withResolvers();
        const thread = mail[THREAD].insert(threadRow(lead));
        patchWithCleanup(browser, { requestIdleCallback: (callback) => callbacks.push(callback) });
        patchWithCleanup(performance, { now: () => 0 });
        mockDate(MORNING);
        captureReply(requests, async ([[, { fetch_params }, id]]) => {
            if (fetch_params.before === 41) {
                const snapshot = {
                    [MESSAGE]: [message(30, lead, "Still saved"), message(35, lead, "Deleted")],
                    DataResponse: [{ id, _resolve: true, messages: [35, 30] }],
                };
                entered.resolve();
                await held.promise;
                return snapshot;
            }
            return { DataResponse: [{ id, _resolve: true, messages: [] }] };
        });
        try {
            const older = thread.fetchMessagesData({
                fetchParams: { after: 20, before: 41, limit: 5 },
            });
            await entered.promise;
            const newer = thread.fetchMessagesData({
                fetchParams: { after: 33, before: 45, limit: 5 },
            });
            expect(messageIds(await newer)).toEqual([]);
            mockDate(AFTERNOON);
            held.resolve();
            expect(messageIds(await older)).toEqual([35, 30]);
            expect(requests).toHaveLength(2);
            expect(callbacks).toHaveLength(2);
            expect(await store.getHistory(lead)).toBe(undefined);
            for (const index of newestFirst ? [0, 1] : [1, 0]) {
                callbacks[index]();
                expect(await captures[index]).toBe(true);
            }
        } finally {
            held.resolve();
            callbacks.forEach((callback) => callback());
        }
        const reopened = await openCrmOfflineStore({ owner: crm.owner, getCompanyIds: () => [1] });
        const history = await reopened.getHistory(lead);
        expect(messageIds(history)).toEqual([30]);
        expect(captureTimes[0]).toBeLessThan(Date.parse(AFTERNOON));
        expect(captureTimes[1]).not.toBeLessThan(Date.parse(AFTERNOON));
        expect(history.windows.map(({ lower, upper, savedAt }) => [lower, upper, savedAt])).toEqual(
            [
                [21, 33, captureTimes[1]],
                [34, 44, captureTimes[0]],
            ]
        );
        crm.state.crmLost = true;
        expect(messageIds(await thread.fetchMessagesData())).toEqual([30]);
        expect(requests).toHaveLength(2);
    });
}

for (const change of ["access revocation", "company change", "load generation retirement"]) {
    test(`Settle filtered and unfiltered waiters without inserting retired CRM rows after ${change}`, async () => {
        const { lead, partner, crm, mail, store, captures } = await setupChatter();
        const received = Promise.withResolvers();
        const release = Promise.withResolvers();
        const thread = mail[THREAD].insert(threadRow(lead));
        const unrelated = mail[THREAD].insert({ ...threadRow(partner), model: "res.partner" });
        captureReply([], async (chatter) => {
            received.resolve(chatter);
            await release.promise;
            return {
                [THREAD]: [
                    threadRow(lead, { activities: [11] }),
                    { ...threadRow(partner), model: "res.partner" },
                ],
                [ACTIVITY]: [{ ...activity(11, lead, "Private activity"), attachment_ids: [43] }],
                [MESSAGE]: [
                    {
                        ...message(31, lead, "Private note"),
                        attachment_ids: [41],
                        author_id: partner,
                    },
                    {
                        ...message(32, partner, "Partner note", "res.partner"),
                        attachment_ids: [42],
                        author_id: partner,
                    },
                ],
                "ir.attachment": [
                    { id: 41, name: "Private attachment" },
                    { id: 42, name: "Partner attachment" },
                    { id: 43, name: "Private activity attachment" },
                ],
                "res.partner": [{ id: partner, name: "Shared author" }],
                DataResponse: chatter
                    .filter(([, , id]) => id)
                    .map(([, params, id]) => ({
                        id,
                        _resolve: true,
                        count: 1,
                        messages: [params.thread_model === LEAD ? 31 : 32],
                    })),
            };
        });
        const metadata = mail.fetchStoreData(THREAD, {
            thread_model: LEAD,
            thread_id: lead,
            request_list: ["activities"],
        });
        const page = mail.fetchStoreData(
            MESSAGES_ROUTE,
            {
                thread_model: LEAD,
                thread_id: lead,
                fetch_params: { limit: thread.initialFetchLimit },
            },
            { requestData: true }
        );
        const search = mail.fetchStoreData(
            MESSAGES_ROUTE,
            {
                thread_model: LEAD,
                thread_id: lead,
                fetch_params: { search_filter: "notes" },
            },
            { requestData: true }
        );
        const otherPage = unrelated.fetchMessagesData();
        try {
            expect(await received.promise).toHaveLength(4);
            if (change === "access revocation") {
                crm.invalidateReads([lead]);
            } else if (change === "company change") {
                patchWithCleanup(user, {
                    get context() {
                        return { ...super.context, allowed_company_ids: [2] };
                    },
                });
                crm.onCompaniesChanged();
            } else {
                crm.retireLoads();
                crm.dropMail([lead]);
            }
        } finally {
            release.resolve();
        }
        const [, stalePage, staleSearch, livePage] = await Promise.all([
            metadata,
            page,
            search,
            otherPage,
        ]);
        expect(messageIds(stalePage)).toEqual([]);
        expect(staleSearch.count).toBe(0);
        expect(messageIds(staleSearch)).toEqual([]);
        expect(messageIds(livePage)).toEqual([32]);
        expect(mail[THREAD].get({ model: LEAD, id: lead })).toBe(undefined);
        expect(mail[MESSAGE].get(31)).toBe(undefined);
        expect(mail[ACTIVITY].get(11)).toBe(undefined);
        expect(mail["ir.attachment"].get(41)).toBe(undefined);
        expect(mail["ir.attachment"].get(42).name).toBe("Partner attachment");
        expect(mail["ir.attachment"].get(43)).toBe(undefined);
        expect(livePage.messages[0].author_id.name).toBe("Shared author");
        expect(captures).toHaveLength(0);
        expect(await store.getHistory(lead)).toBe(undefined);
    });
}

test("A held CRM message reply cannot reach a retired thread", async () => {
    const { lead, crm, mail } = await setupChatter();
    const received = Promise.withResolvers();
    const release = Promise.withResolvers();
    const retired = mail[THREAD].insert(threadRow(lead));
    const key = { model: LEAD, id: lead };
    let row = message(31, lead, "Retired note");
    mountReply([], lead, () => [{ ...row, thread: key }]);
    patchWithCleanup(mail, {
        async fetchStoreData(name) {
            const result = await super.fetchStoreData(...arguments);
            if (name === MESSAGES_ROUTE && messageIds(result).includes(31)) {
                received.resolve();
                await release.promise;
            }
            return result;
        },
    });

    const loading = retired.fetchNewMessages();
    let successor;
    try {
        await received.promise;
        expect(String(mail[MESSAGE].get(31).body)).toBe("Retired note");
        crm.retireLoads();
        crm.dropMail([lead]);
        expect(retired.exists()).toBe(false);
        successor = mail[THREAD].insert(threadRow(lead));
        row = message(32, lead, "Authorized replacement");
        await successor.fetchNewMessages();
        expect(messageIds(successor)).toEqual([32]);
    } finally {
        release.resolve();
    }
    await loading;
    await advanceFrame();
    expect(".modal").toHaveCount(0);
    expect(messageIds(retired)).toEqual([]);
    expect(mail[MESSAGE].get(31)?.id).toBe(undefined);
    expect(mail[THREAD].get(key)?.eq(successor)).toBe(true);
    expect(messageIds(successor)).toEqual([32]);
    expect(successor.hasLoadingFailed).toBe(false);
});

for (const clear of [false, true]) {
    test(
        clear
            ? "Cache clear offline shows missing history, not an empty thread"
            : "Reconnect hides the saved timeline until an authorized message page arrives",
        async () => {
            const { lead, crm, mail, store } = await setupChatter();
            const entered = Promise.withResolvers();
            const release = Promise.withResolvers();
            const old = message(30, lead, "Saved older message");
            const recent = message(80, lead, "Saved recent message");
            for (const [row, after, before] of [
                [old, 20, 40],
                [recent, 70, 90],
            ]) {
                expect(
                    await store.saveHistory(lead, {
                        window: {
                            before,
                            after,
                            limit: 5,
                            messages: [{ ...row, related: {} }],
                        },
                    })
                ).toBe(true);
            }
            const degraded = signal(true);
            patchWithCleanup(crm, { isDegraded: degraded });
            captureReply([], async (chatter) => {
                const page = chatter.find(([name]) => name === MESSAGES_ROUTE);
                if (page) {
                    entered.resolve(page);
                }
                await release.promise;
                return {
                    [THREAD]: [threadRow(lead)],
                    [MESSAGE]: [message(95, lead, "Authorized replacement")],
                    DataResponse: chatter
                        .filter(([, , id]) => id)
                        .map(([, , id]) => ({
                            id,
                            _resolve: true,
                            messages: [95],
                        })),
                };
            });
            await openFormView(LEAD, lead, { arch: CHATTER_FORM });
            await contains(".o-mail-Message-body", { text: "Saved recent message" });
            const timeline = queryAll(
                ".o-mail-Thread-content .o-mail-Message-body, .o_crm_offline_history_gap"
            );
            expect(timeline.map((element) => element.textContent.trim())).toEqual([
                "Older messages aren't saved on this device.",
                "Saved recent message",
                "Older messages aren't saved on this device.",
                "Saved older message",
                "Older messages aren't saved on this device.",
            ]);
            if (clear) {
                rpcBus.trigger("CLEAR-CACHES");
                await contains(".o_crm_offline_helper", {
                    text: "History isn't saved on this device.",
                });
                expect(".o-mail-Thread-empty").not.toHaveText(/No messages yet/);
                expect(".o-mail-Message-body, .o_crm_offline_history_age").toHaveCount(0);
            } else {
                degraded.set(false);
                crm.state.awaitingScope = true;
                await contains("[role=status]", {
                    text: "Checking access and refreshing history…",
                });
                expect(".o-mail-Message-body, .o_crm_offline_history_age").toHaveCount(0);
                crm.state.checking = true;
                crm.state.awaitingScope = false;
                mail.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
                crm.state.checking = false;
                try {
                    const [, params] = await entered.promise;
                    expect(params.fetch_params.after).toBe(undefined);
                    await advanceFrame();
                    expect(".o-mail-Message-body").toHaveCount(0);
                } finally {
                    release.resolve();
                }
                await contains(".o-mail-Message-body", {
                    text: "Authorized replacement",
                    count: 1,
                });
                expect(".o-mail-Message-body").toHaveText("Authorized replacement");
            }
        }
    );
}

test("A healthy desktop lead shows the native transcript and all authorized message attachments", async () => {
    const { lead, mail } = await setupChatter();
    const requests = [];
    const attachments = [
        { id: 83, name: "Lead file.txt", mimetype: "text/plain" },
        { id: 84, name: "Linked file.txt", mimetype: "text/plain" },
    ];
    const messages = [
        { ...message(81, lead, "Note with both files"), attachment_ids: [83, 84] },
        message(80, lead, '<a href="/web/content/84" data-attachment-id="84">Linked file</a>'),
        message(79, lead, "Plain note"),
    ];
    captureReply(requests, (chatter) => ({
        [THREAD]: chatter
            .filter(([name]) => name === THREAD)
            .map(() => threadRow(lead, { attachments: [83] })),
        [MESSAGE]: messages,
        "ir.attachment": attachments,
        DataResponse: chatter
            .filter(([name]) => name === MESSAGES_ROUTE)
            .map(([, , id]) => ({
                id,
                _resolve: true,
                messages: messageIds({ messages }),
            })),
    }));
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    const bodies = ".o-mail-Message-body";
    await contains(bodies, { count: 3 });
    expect(queryAll(bodies).map((node) => node.textContent.trim())).toEqual([
        "Note with both files",
        "Linked file",
        "Plain note",
    ]);
    expect('.o-mail-Message-body a[href="/web/content/84"]').toHaveCount(1);
    for (const { name } of attachments) {
        expect(`.o-mail-Message .o-mail-AttachmentContainer[title="${name}"]`).toHaveCount(1);
    }
    expect(mail[THREAD].get({ model: LEAD, id: lead }).attachments.map(({ id }) => id)).toEqual([
        83,
    ]);
    expect(".o-mail-Chatter [role=status], .modal").toHaveCount(0);
    expect(requests.map(([name]) => name).sort()).toEqual([MESSAGES_ROUTE, THREAD]);
    expect(requests.find(([name]) => name === MESSAGES_ROUTE)[1].fetch_params).toEqual({
        limit: 30,
    });
});

test("A desktop history replacement drops retired replies and restores authorized file notes", async () => {
    const { lead, crm, mail } = await setupChatter();
    const receivedMetadata = Promise.withResolvers();
    const releaseMetadata = Promise.withResolvers();
    const receivedPage = Promise.withResolvers();
    const releasePage = Promise.withResolvers();
    after(() => {
        releaseMetadata.resolve();
        releasePage.resolve();
    });
    const key = { model: LEAD, id: lead };
    let stage = "initial";
    let retiredReplacement;
    patchWithCleanup(Chatter.prototype, {
        replaceCrmHistory() {
            const replacing = super.replaceCrmHistory(...arguments);
            if (stage === "retired") {
                retiredReplacement = replacing;
            }
            return replacing;
        },
    });
    patchWithCleanup(mail, {
        async fetchStoreData(name, params) {
            const hold = stage === "retired" && name === THREAD && params.thread_id === lead;
            const result = await super.fetchStoreData(...arguments);
            if (hold) {
                receivedMetadata.resolve();
                await releaseMetadata.promise;
            }
            return result;
        },
    });
    onRpc("/mail/store", async (request) => {
        const { id, params } = await request.json();
        const requests = params.fetch_params.filter(
            (item) =>
                Array.isArray(item) && item[1]?.thread_model === LEAD && item[1]?.thread_id === lead
        );
        if (!requests.length) {
            return;
        }
        const whenRequested = stage;
        const metadata = requests.some(([name]) => name === THREAD);
        const pages = requests.filter(([name]) => name === MESSAGES_ROUTE);
        if (metadata && whenRequested === "denied") {
            return chatterRpcError(id, "odoo.exceptions.AccessError", "Restricted details");
        }
        if (pages.length && whenRequested === "retired") {
            receivedPage.resolve();
            await releasePage.promise;
        }
        const [note, file, body] = {
            initial: [81, 83, "Initial file note"],
            retired: [85, 86, "Retired file note"],
            denied: [87, 88, "Denied file note"],
            recovered: [89, 90, "Recovered file note"],
        }[whenRequested];
        return {
            ...(metadata && { [THREAD]: [threadRow(lead, { attachments: [] })] }),
            ...(pages.length && {
                [MESSAGE]: [
                    message(91, lead, "Plain note"),
                    { ...message(note, lead, body), attachment_ids: [file] },
                ],
                "ir.attachment": [{ id: file, name: `${body}.txt`, mimetype: "text/plain" }],
                DataResponse: pages.map(([, , id]) => ({
                    id,
                    _resolve: true,
                    messages: [91, note],
                })),
            }),
        };
    });
    const body = ".o-mail-Message-body";
    const status = ".o-mail-Chatter [role=status]";
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(body, { text: "Initial file note" });

    stage = "retired";
    mail.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
    await Promise.all([receivedMetadata.promise, receivedPage.promise]);
    const retired = mail[THREAD].get(key);
    crm.invalidateReads([lead], { forward: false });
    expect(retired.exists()).toBe(false);
    await contains(status, { text: "This lead is no longer available to you." });
    expect(body).toHaveCount(0);

    stage = "denied";
    crm.state.revokedLeadIds = new Set();
    crm.onPeerReadInvalidation(crm.owner.epoch);
    await contains(status, { text: "Activities and other history details are unavailable." });
    await contains(body, { text: "Plain note", count: 1 });
    expect(body).toHaveCount(1);
    expect(mail["ir.attachment"].get(88)?.name).toBe(undefined);

    stage = "recovered";
    crm.onPeerRPCCacheRevocation();
    crm.onPeerReadInvalidation(crm.owner.epoch);
    expect(crm.requiresNetworkRead()).toBe(true);
    await contains(body, { text: "Recovered file note", count: 1 });
    await contains('.o-mail-Message .o-mail-AttachmentContainer[title="Recovered file note.txt"]');
    const recovered = mail[THREAD].get(key);
    releasePage.resolve();
    releaseMetadata.resolve();
    await retiredReplacement;
    await advanceFrame();
    expect(mail[THREAD].get(key).eq(recovered)).toBe(true);
    expect(mail[MESSAGE].get(85)).toBe(undefined);
    expect(mail["ir.attachment"].get(86)).toBe(undefined);
    expect(queryAll(body).map((node) => node.textContent.trim())).toEqual([
        "Plain note",
        "Recovered file note",
    ]);
    expect(`${status}, .modal`).toHaveCount(0);
});

for (const [flow, denied] of [
    ["reopen", "activities"],
    ["reopen", "attachments"],
    ["reconnect", "activities"],
    ["reconnect", "attachments"],
    ["reconnect", "messages"],
]) {
    test(`An authorized lead stays usable when ${denied} fail on ${flow}`, async () => {
        const { lead, other, crm, mail, captures } = await setupChatter();
        const degraded = signal(false);
        patchWithCleanup(crm, { isDegraded: degraded });
        const independentActivity =
            flow === "reconnect" &&
            denied === "attachments" &&
            activity(82, lead, "Independently loaded activity");
        let refused = false;
        const refusedRead = Promise.withResolvers();
        const releaseRefusal = Promise.withResolvers();
        after(releaseRefusal.resolve);
        onRpc("/mail/store", async (request) => {
            const { id, params } = await request.json();
            const chatter = params.fetch_params.filter(
                (item) => Array.isArray(item) && item[1]?.thread_model === LEAD
            );
            if (!chatter.length) {
                return;
            }
            const fails = chatter.some(
                ([name, data]) =>
                    data.thread_id === lead &&
                    (denied === "messages"
                        ? name === MESSAGES_ROUTE
                        : data.request_list?.includes(denied))
            );
            if (refused && fails) {
                refusedRead.resolve();
                await releaseRefusal.promise;
                return chatterRpcError(
                    id,
                    denied === "messages"
                        ? "odoo.exceptions.UserError"
                        : "odoo.exceptions.AccessError",
                    "Technical read details"
                );
            }
            return {
                [THREAD]: chatter
                    .filter(([name]) => name === THREAD)
                    .map(([, { thread_id }]) =>
                        threadRow(thread_id, {
                            activities: !refused && thread_id === lead ? [81] : [],
                            attachments: !refused && thread_id === lead ? [83] : [],
                        })
                    ),
                [ACTIVITY]: refused ? [] : [activity(81, lead, "Previously visible activity")],
                [MESSAGE]: [
                    message(refused ? 95 : 80, lead, refused ? "Authorized note" : "Saved note"),
                    { ...message(79, lead, "Note with a linked file"), attachment_ids: [83] },
                ],
                "ir.attachment": [{ id: 83, name: "Restricted file.txt", mimetype: "text/plain" }],
                DataResponse: chatter
                    .filter(([name]) => name === MESSAGES_ROUTE)
                    .map(([, data, id]) => ({
                        id,
                        _resolve: true,
                        messages: data.thread_id === lead ? [refused ? 95 : 80, 79] : [],
                    })),
            };
        });
        await openFormView(LEAD, lead, { arch: CHATTER_FORM });
        await contains(".o-mail-Activity", { text: "Previously visible activity" });
        await contains(".o-mail-Message-body", { text: "Saved note" });
        await contains('.o-mail-Message .o-mail-AttachmentContainer[title="Restricted file.txt"]');
        await Promise.all(captures);

        if (flow === "reopen") {
            await openFormView(LEAD, other, { arch: CHATTER_FORM });
            refused = true;
            await openFormView(LEAD, lead, { arch: CHATTER_FORM });
        } else {
            degraded.set(true);
            await contains(".o_crm_offline_history_age");
            await contains(
                '.o-mail-Message .o-mail-AttachmentContainer[title="Restricted file.txt"]'
            );
            crm.state.awaitingScope = true;
            degraded.set(false);
            await contains(".o-mail-Chatter [role=status]", {
                text: "Checking access and refreshing history…",
            });
            expect(".o-mail-Activity, .o-mail-Message-body").toHaveCount(0);
            refused = true;
            crm.dropMail([lead]);
            crm.state.awaitingScope = false;
            mail.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
        }
        await refusedRead.promise;
        if (independentActivity) {
            mail.insert({
                [THREAD]: [threadRow(lead, { activities: [independentActivity.id] })],
                [ACTIVITY]: [independentActivity],
            });
        }
        const partial = flow === "reconnect" && denied !== "messages";
        if (partial) {
            await contains(".o-mail-Message-body", { text: "Authorized note", count: 1 });
            expect(".o-mail-Activity, .o-mail-Message .o-mail-AttachmentList").toHaveCount(0);
            expect(".o-mail-Chatter").not.toHaveText(/Restricted file|Note with a linked file/);
        }
        releaseRefusal.resolve();
        await contains(".o-mail-Chatter [role=status]", {
            text: partial
                ? "Activities and other history details are unavailable."
                : "History is unavailable right now.",
        });
        await contains('.o_field_widget[name="name"] input:not([readonly])', { value: "Harbor" });
        if (independentActivity) {
            const thread = mail[THREAD].get({ model: LEAD, id: lead });
            expect(thread.sortedActivities.map(({ id }) => id)).toEqual([independentActivity.id]);
        }
        expect(".o-mail-ActivityList, .o-mail-Activity, .o-mail-Thread-error, .modal").toHaveCount(
            0
        );
        if (partial) {
            await contains(".o-mail-Message-body", { text: "Authorized note", count: 1 });
        } else {
            expect(".o-mail-Message-body").toHaveCount(0);
        }
        expect(".o-mail-Message .o-mail-AttachmentList").toHaveCount(0);
        expect(".o-mail-Chatter").not.toHaveText(
            /Checking access|Technical read details|Saved note|Restricted file|Note with a linked file/
        );
    });
}

test("A cold CRM form reloads chatter after revalidation unmounts its renderer", async () => {
    const { lead, crm, mail, store } = await setupChatter();
    const diskDetails = Promise.withResolvers();
    const diskMetadata = Promise.withResolvers();
    const diskMetadataRead = Promise.withResolvers();
    const onlineRead = Promise.withResolvers();
    const metadataReply = Promise.withResolvers();
    after(() => {
        diskDetails.resolve();
        diskMetadata.resolve();
        onlineRead.resolve();
        metadataReply.resolve();
    });
    const leadReads = [];
    onRpc(LEAD, "web_read", async ({ args, parent }) => {
        leadReads.push(args[0]);
        await onlineRead.promise;
        return parent();
    });
    mockDate(AFTERNOON);
    const detailsTime = Date.parse("2026-02-03T08:00:00Z");
    const historyTime = Date.parse(MORNING);
    const activitiesTime = Date.parse(AFTERNOON);
    expect(
        await store.saveLead(
            lead,
            {
                specification: { display_name: {}, name: {} },
                records: [{ id: lead, display_name: "Saved Harbor", name: "Saved Harbor" }],
            },
            { savedAt: detailsTime }
        )
    ).toBe(true);
    expect(
        await store.saveHistory(
            lead,
            {
                window: {
                    limit: 30,
                    messages: [{ ...message(80, lead, "Saved note"), related: {} }],
                },
            },
            { savedAt: historyTime }
        )
    ).toBe(true);
    expect(
        await store.saveHistory(
            lead,
            { activities: [activity(83, lead, "Saved activity")] },
            { savedAt: activitiesTime }
        )
    ).toBe(true);
    const requests = [];
    captureReply(requests, async (chatter) => {
        const metadata = chatter.some(([name]) => name === THREAD);
        if (metadata) {
            await metadataReply.promise;
        }
        return {
            ...(metadata && {
                [THREAD]: [threadRow(lead, { followersCount: 3, attachments: [81] })],
            }),
            [MESSAGE]: [
                message(95, lead, "Current note"),
                { ...message(94, lead, "Note with a visible file"), attachment_ids: [81] },
                { ...message(93, lead, "Note with a withheld file"), attachment_ids: [82] },
                message(92, lead, '<img data-attachment-id="82" alt="Withheld image"/>'),
            ],
            "ir.attachment": [
                { id: 81, name: "Visible file.txt", mimetype: "text/plain" },
                { id: 82, name: "Withheld file.txt", mimetype: "text/plain" },
            ],
            DataResponse: chatter
                .filter(([name]) => name === MESSAGES_ROUTE)
                .map(([, , id]) => ({
                    id,
                    _resolve: true,
                    messages: [95, 94, 93, 92],
                })),
        };
    });
    crm.state.bootOffline = true;
    const savedReads = [];
    let holdSavedMetadata = false;
    patchWithCleanup(crm, {
        async readSaved(method, args) {
            if (method === "getLead" || method.startsWith("getHistory")) {
                savedReads.push([method, args[0]]);
            }
            if (method === "getLead") {
                await diskDetails.promise;
            }
            const saved = await super.readSaved(...arguments);
            if (holdSavedMetadata && method === "getHistoryMetadata") {
                diskMetadataRead.resolve(saved);
                await diskMetadata.promise;
            }
            return saved;
        },
    });
    const opening = openFormView(LEAD, lead, {
        arch: CHATTER_FORM.replace("<form>", '<form js_class="crm_form">'),
    });
    await waitUntil(() => savedReads.length >= 3);
    expect(savedReads).toEqual([
        ["getLead", lead],
        ["getHistoryPage", lead],
        ["getHistoryMetadata", lead],
    ]);
    expect(".o-mail-Chatter").toHaveCount(0);
    expect(leadReads).toEqual([]);
    expect(requests).toEqual([]);
    diskDetails.resolve();
    await opening;
    const name = '.o_field_widget[name="name"]';
    await contains(".o-mail-Message-body", { text: "Saved note" });
    await contains(".o-mail-Activity", { text: "Saved activity" });
    expect(name).toHaveText("Saved Harbor");
    await contains(".o_crm_offline_status_text", { text: formatSavedAge(detailsTime) });
    expect(".o_crm_offline_history_age").toHaveText(`History: ${formatSavedAge(historyTime)}`);
    expect(".o_crm_offline_activity_age").toHaveText(
        `Activities: ${formatSavedAge(activitiesTime)}`
    );
    expect(savedReads).toEqual([
        ["getLead", lead],
        ["getHistoryPage", lead],
        ["getHistoryMetadata", lead],
    ]);
    expect(leadReads).toEqual([]);
    expect(requests).toEqual([]);

    const threadKey = { model: LEAD, id: lead };
    holdSavedMetadata = true;
    const retiredMetadata = mail[THREAD].get(threadKey).fetchThreadData(["activities"]);
    const heldMetadata = await diskMetadataRead.promise;
    expect(heldMetadata.activities.value.map(({ id }) => id)).toEqual([83]);

    crm.beginRevalidation();
    await contains(".o-mail-Chatter", { count: 0 });
    crm.invalidateReads();
    expect(mail[THREAD].get(threadKey)).toBe(undefined);
    expect(name).toHaveCount(0);
    expect(leadReads).toEqual([]);
    expect(requests).toEqual([]);
    Object.assign(crm.state, {
        bootOffline: false,
        savedScopeBlocked: false,
        savedCompanyScopeChecked: true,
    });
    crm.finishRevalidation();
    await waitUntil(() => leadReads.length > 0);
    expect(leadReads).toEqual([[lead]]);
    expect(".o-mail-Chatter").toHaveCount(0);
    expect(requests).toEqual([]);

    onlineRead.resolve();
    await contains(`${name} input`, { value: "Harbor" });
    await contains(".o-mail-Message-body", { text: "Current note" });
    diskMetadata.resolve();
    await retiredMetadata;
    expect(mail[ACTIVITY].get(83)).toBe(undefined);
    expect(".o-mail-Activity").toHaveCount(0);
    expect(".o-mail-Message-body").toHaveText("Current note");
    expect(
        ".o-mail-Message .o-mail-AttachmentContainer, .o-mail-Message img[alt='Withheld image']"
    ).toHaveCount(0);
    expect(mail["ir.attachment"].get(81)?.name).toBe(undefined);
    expect(mail["ir.attachment"].get(82)?.name).toBe(undefined);
    expect(".o-mail-Followers-counter").toHaveCount(0);
    metadataReply.resolve();
    await contains(".o-mail-Followers-counter", { text: "3" });
    await contains('.o-mail-Message .o-mail-AttachmentContainer[title="Visible file.txt"]');
    await contains('.o-mail-Chatter [role="status"]', {
        text: "Some attachments are unavailable.",
    });
    expect(".o-mail-Message .o-mail-AttachmentContainer").toHaveCount(1);
    expect(mail["ir.attachment"].get(82)?.name).toBe(undefined);
    expect(".o-mail-Message img[alt='Withheld image']").toHaveCount(0);
    expect(".o-mail-Chatter").not.toHaveText(/Note with a withheld file|Withheld file/);
    expect(".o_crm_offline_history_age, .o_crm_offline_activity_age").toHaveCount(0);
    expect(leadReads).toEqual([[lead]]);
    expect(requests.filter(([route]) => route === MESSAGES_ROUTE)).toHaveLength(1);
    const metadata = requests.filter(([route]) => route === THREAD);
    expect(metadata).toHaveLength(1);
    expect(metadata[0][1].request_list).toInclude("followers");
    expect(metadata[0][1].request_list).toInclude("activities");
});

test("A replaced saved form cannot publish late chatter or change the next lead's controls", async () => {
    const { lead, other, crm, mail, store } = await setupChatter();
    for (const [id, name, messageId, activityId] of [
        [lead, "Harbor", 80, 81],
        [other, "Hill", 90, 91],
    ]) {
        await store.saveLead(id, {
            specification: { display_name: {}, name: {} },
            records: [{ id, name, display_name: name }],
        });
        const target = activity(activityId, id, `Call ${name}`);
        const data = {
            [THREAD]: [threadRow(id, { activities: [activityId] })],
            [ACTIVITY]: [target],
        };
        await store.saveHistory(id, {
            ...captureChatterMetadata(data, id, ["activities"]),
            window: {
                limit: 30,
                messages: [{ ...message(messageId, id, `${name} note`), related: {} }],
            },
        });
    }

    const release = Promise.withResolvers();
    const oldMetadata = Promise.withResolvers();
    const oldRestore = Promise.withResolvers();
    after(release.resolve);
    patchWithCleanup(store, {
        async getHistoryMetadata(id) {
            const saved = await super.getHistoryMetadata(...arguments);
            if (id === lead) {
                oldMetadata.resolve(saved);
                await release.promise;
            }
            return saved;
        },
        async getHistoryPage(id) {
            const saved = await super.getHistoryPage(...arguments);
            if (id === lead) {
                await release.promise;
            }
            return saved;
        },
    });
    patchWithCleanup(Chatter.prototype, {
        load(thread, requestList) {
            const pending = super.load(...arguments);
            if (thread?.id === lead && requestList.includes("messages")) {
                oldRestore.resolve(pending);
            }
            return pending;
        },
    });
    patchWithCleanup(crm, { strictDurability: true });
    crm.state.keyAvailable = true;
    seedIntakeReadiness(crm);
    const submitted = [];
    patchWithCleanup(crm.offline, {
        getKeyedIntakeReadiness: () => crm.getOfflineIntake(),
        async submit(name, op) {
            submitted.push([name, op.params.args, op.activityThread]);
            return { queued: true };
        },
    });
    mockQueueProjection(crm);
    onRpc("action_feedback", () => expect.step("Unexpected activity write"));
    crm.state.bootOffline = true;

    const arch = CHATTER_FORM.replace("<form>", '<form js_class="crm_form">');
    await openFormView(LEAD, lead, { arch });
    expect((await oldMetadata.promise).activities.value.map(({ id }) => id)).toEqual([81]);
    await openFormView(LEAD, other, { arch });
    await contains(".o-mail-Message-body", { text: "Hill note" });
    await contains(".o-mail-Activity", { text: "Call Hill" });
    const note = '.o-mail-Chatter-logNote[data-available-offline="note"]:enabled';
    const done = '.o-mail-Activity-markDone[data-available-offline="activity_done"]:enabled';
    await contains(note);
    await contains(done);

    release.resolve();
    await oldRestore.promise;
    await advanceFrame();
    expect(".o-mail-Message-body").toHaveText("Hill note");
    expect(Boolean(mail[MESSAGE].get(80))).toBe(false);
    expect(Boolean(mail[ACTIVITY].get(81))).toBe(false);
    expect(note).toHaveCount(1);
    expect(done).toHaveCount(1);
    await mail[ACTIVITY].get(91).markAsDone();
    expect(submitted).toEqual([["crm", [[91]], { model: LEAD, id: other }]]);
    expect(".o-mail-Activity").toHaveText(/Call Hill/);
    expect.verifySteps([]);
});

for (const evictOpenedLead of [false, true]) {
    test(`Opening saved chatter while quota evicts ${
        evictOpenedLead ? "that lead" : "other leads"
    }`, async () => {
        const { lead, other, crm, store } = await setupChatter();
        const specification = { display_name: {}, name: {} };
        const details = (id, name) => ({
            specification,
            records: [{ id, display_name: name, name }],
        });
        const savedAt = Date.now();
        expect(await store.saveLead(lead, details(lead, "Saved Harbor"), { savedAt })).toBe(true);
        expect(
            await store.saveHistory(
                lead,
                {
                    window: {
                        limit: 30,
                        messages: [{ ...message(80, lead, "Saved note"), related: {} }],
                    },
                },
                { savedAt }
            )
        ).toBe(true);
        const older = evictOpenedLead
            ? []
            : await getService("orm").create(
                  LEAD,
                  Array.from({ length: 10 }, () => ({ name: "Older lead" }))
              );
        for (const id of older) {
            expect(
                await store.saveLead(id, details(id, "Older lead"), { savedAt: savedAt - 1 })
            ).toBe(true);
        }
        const entered = Promise.withResolvers();
        const release = Promise.withResolvers();
        const networkRead = Promise.withResolvers();
        after(() => {
            release.resolve();
            networkRead.resolve();
        });
        onRpc(LEAD, "web_read", async ({ parent }) => {
            await networkRead.promise;
            return parent();
        });
        patchWithCleanup(store, {
            async getLead(id, options) {
                const saved = await super.getLead(id, options);
                if (id === lead && options?.missing === false) {
                    entered.resolve(saved);
                    await release.promise;
                    expect(options.isCurrent()).toBe(!evictOpenedLead);
                }
                return saved;
            },
        });
        let failWrite = false;
        patchWithCleanup(IDBObjectStore.prototype, {
            put(row) {
                if (failWrite && this.name === "records" && row.key?.at(-2) === "lead") {
                    failWrite = false;
                    throw new DOMException("Snapshot write failed", "QuotaExceededError");
                }
                return super.put(...arguments);
            },
        });
        crm.state.bootOffline = true;
        const opening = openFormView(LEAD, lead, {
            arch: CHATTER_FORM.replace("<form>", '<form js_class="crm_form">'),
        });
        try {
            expect((await entered.promise)?.data).toEqual(details(lead, "Saved Harbor"));
            const writes = evictOpenedLead ? 2 : 1;
            for (let index = 0; index < writes; index++) {
                failWrite = true;
                expect(await store.saveLead(other, details(other, "Hill"))).toBe(true);
                expect(failWrite).toBe(false);
            }
            expect(crm.state.evicted).toBe(true);
            expect(Boolean(await store.getLead(lead))).toBe(!evictOpenedLead);
            if (!evictOpenedLead) {
                expect(await store.getLead(older[0])).toBe(undefined);
            }
        } finally {
            release.resolve();
        }
        await opening;
        const name = '.o_field_widget[name="name"]';
        if (evictOpenedLead) {
            await contains(".o_crm_offline_helper");
            expect(`${name}, .o-mail-Message-body`).toHaveCount(0);
        } else {
            await contains(".o-mail-Message-body", { text: "Saved note" });
            expect(name).toHaveText("Saved Harbor");
        }
    });
}

function seedIntakeReadiness(crm) {
    const registryHash = crm.verifiedHash ?? session.registry_hash;
    crm.state.intakeReadiness = {
        ready: true,
        v: 1,
        registryHash,
        registry_hash: registryHash,
        companyIds: crm.companySelection,
        owner: crm.owner,
        unsafe_paths: [],
        onchange_fields: [],
    };
}

function noteParams(id, body, model = LEAD) {
    return {
        thread_model: model,
        thread_id: id,
        post_data: { subtype_xmlid: "mail.mt_note", message_type: "comment", body },
        context: { allowed_company_ids: [1], lang: "en" },
    };
}

function protectChatterWrites(crm) {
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
}

function installSender(crm, submit) {
    protectChatterWrites(crm);
    patchWithCleanup(crm.offline, {
        submit(name, op) {
            expect(name).toBe("crm");
            return submit(crmOfflineOperations.prepare(op), op);
        },
    });
}

function mockQueueProjection(crm, entries = []) {
    const { offline } = crm;
    patchWithCleanup(offline, {
        keyedProjection: async () => ({
            reset: true,
            revision: offline.keyedRevision(),
            entries: entries.map(({ value, ...entry }) => ({
                ...entry,
                name: "crm",
                route: crmOfflineOperations.project(value),
            })),
        }),
        keyedEntries: async (name, { keys } = {}) =>
            name === "crm" ? entries.filter(({ key }) => !keys || keys.includes(key)) : [],
    });
    return (next) => {
        entries = next;
        const revision = offline.keyedRevision() + 1;
        offline.keyedRevision.set(revision);
        return crm.refreshEntries(revision);
    };
}

async function openColdThread({ lead, crm, mail, store }) {
    const data = { [THREAD]: [threadRow(lead)] };
    await store.saveHistory(lead, captureChatterMetadata(data, lead, []));
    crm.state.bootOffline = true;
    return mail[THREAD].getOrFetch({ model: LEAD, id: lead });
}

function blockEmojiBundle() {
    const blocked = Promise.withResolvers();
    patchWithCleanup(emojiLoader, {
        get loaded() {
            return false;
        },
        load() {
            return blocked.promise;
        },
    });
}

test("Queue a saved lead note on cold boot with the normal mail parameters", async () => {
    const setup = await setupChatter();
    const { lead, crm, mail } = setup;
    const body = markup`<p>Contact &amp; follow up<br>Second line</p>`;
    const postData = {
        isNote: true,
        emailAddSignature: false,
        subject: "Follow-up",
        parentId: 80,
        cannedResponseIds: [9],
    };
    const extraData = { context: { default_parent_id: 80 } };
    const baseline = [];
    onRpc(NOTE_ROUTE, async (request) => {
        baseline.push((await request.json()).params);
        return false;
    });
    patchWithCleanup(mail, { getNextTemporaryId: () => 90.01 });
    await mail[THREAD].insert(threadRow(lead)).post(body, postData, extraData);
    const thread = await openColdThread(setup);
    blockEmojiBundle();
    installSender(crm, ({ request }, op) => {
        expect(op.intake).toBe("offline");
        expect(request.url).toBe("/crm/offline/message_post");
        expect(deepCopy(request.params)).toEqual(baseline[0]);
        expect.step("queued");
        return Promise.resolve({ queued: true });
    });
    expect(await thread.post(body, postData, extraData)).toBe(undefined);
    expect(baseline).toHaveLength(1);
    expect.verifySteps(["queued"]);
});

for (const [variant, body, postData] of [
    ["message", "Please reply", { isNote: false }],
    ["attachment", "See attached", { attachments: [{ id: 3 }] }],
    [
        "partner mention",
        markup`<p><a>@Garden</a></p>`,
        { mentionedPartners: [{ displayName: "Garden" }] },
    ],
    ["role mention", markup`<p><a>@Sales</a></p>`, { mentionedRoles: [{ name: "Sales" }] }],
]) {
    test(`Refuse an offline CRM ${variant} before post or queue`, async () => {
        const setup = await setupChatter();
        const thread = await openColdThread(setup);
        blockEmojiBundle();
        onRpc(NOTE_ROUTE, () => expect.step("Unexpected mail post"));
        installSender(setup.crm, () => expect.step("Unexpected protected submit"));
        await expect(thread.post(body, { isNote: true, ...postData })).rejects.toThrow(
            "Needs a connection."
        );
        expect(thread.messages).toHaveLength(0);
        expect.verifySteps([]);
    });
}

test("Keep the cold note draft editable after a refusal and show it when queued", async () => {
    const setup = await setupChatter();
    const { lead, crm } = setup;
    await openColdThread(setup);
    patchWithCleanup(crm, { strictDurability: true });
    crm.state.keyAvailable = true;
    seedIntakeReadiness(crm);
    patchWithCleanup(crm.offline, {
        getKeyedIntakeReadiness(name, degraded) {
            return degraded && name === "crm"
                ? crm.getOfflineIntake()
                : super.getKeyedIntakeReadiness(...arguments);
        },
    });
    const refused = Promise.withResolvers();
    const reason = "This change could not be saved on this device. It was not sent.";
    const publish = mockQueueProjection(crm);
    let allowIntake = false;
    installSender(crm, async (value, op) => {
        if (!allowIntake) {
            return refused.promise;
        }
        const entry = { key: "cold-note", state: "pending", value };
        op.onQueued(entry);
        await publish([entry]);
        return { queued: true };
    });
    onRpc(NOTE_ROUTE, () => expect.step("Unexpected mail post"));
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await clickMail(".o-mail-Chatter-logNote[data-available-offline]:enabled");
    await insertText(".o-mail-Composer-input", "Draft for follow-up");
    blockEmojiBundle();
    const sendButton = ".o-mail-Composer-send[data-available-offline]:enabled";
    await clickMail(sendButton);
    await contains(".o-mail-Composer-send:disabled");
    refused.resolve({ refused: true, error: new OfflineUnavailableError(reason) });
    await contains(sendButton);
    await contains(".o_notification", { text: reason });
    await contains(".o-mail-Composer-input", { value: "Draft for follow-up" });
    expect(".o_crm_offline_note_status").toHaveCount(0);

    allowIntake = true;
    await clickMail(sendButton);
    await contains(".o_crm_offline_note_status", { text: "Waiting to send", count: 1 });
    await contains(".o-mail-Message-body", { text: "Draft for follow-up" });
    expect.verifySteps([]);
});

test("Keep guarded notes inside the mail post mutex", async () => {
    const { lead, other, crm, mail } = await setupChatter();
    const held = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const first = noteParams(lead, "First note");
    const second = noteParams(other, "Second note");
    const result = { store_data: { [MESSAGE]: [message(80, lead, "First note")] }, message_id: 80 };
    const secondResult = {
        store_data: { [MESSAGE]: [message(81, other, "Second note")] },
        message_id: 81,
    };
    const seen = [];
    const unkeyed = [];
    onRpc(NOTE_ROUTE, () => unkeyed.push(NOTE_ROUTE));
    installSender(crm, ({ request }) => {
        seen.push(request);
        entered.resolve();
        return request.params.thread_id === lead
            ? held.promise
            : Promise.resolve({ applied: true, result: secondResult });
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
    expect(await waiting).toBe(secondResult);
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

test("Keep desktop Composer sends on the native route without extra writes", async () => {
    const { lead, crm, store } = await setupChatter();
    mountReply([], lead);
    patchWithCleanup(emojiLoader, {
        get loaded() {
            return true;
        },
    });
    patchWithCleanup(store, {
        saveChatterDraft() {
            expect.step("Unexpected draft save before sending");
            return super.saveChatterDraft(...arguments);
        },
    });
    patchWithCleanup(crm.offline, { submit: () => expect.step("Unexpected protected submit") });
    onRpc(NOTE_ROUTE, () => {
        expect.step(NOTE_ROUTE);
        return { store_data: { [MESSAGE]: [message(80, lead, "Desktop note")] }, message_id: 80 };
    });
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Chatter-logNote:not([disabled])");
    await click(".o-mail-Chatter-logNote");
    await insertText("textarea.o-mail-Composer-input", "Desktop note");
    await click(".o-mail-Composer-send:not([disabled])");
    await contains(".o-mail-Message-body", { text: "Desktop note" });
    expect.verifySteps([NOTE_ROUTE]);
});

async function startNoteSender(crm, { useServiceReadiness = false } = {}) {
    protectChatterWrites(crm);
    const native = Reflect.get(globals, "navigator", window);
    const lockPrefix = window.crypto.randomUUID();
    const legacySync = new Mutex();
    legacySyncByCrm.set(crm, legacySync);
    patchWithCleanup(browser.navigator.locks, {
        request(name, ...args) {
            if (name === "db-sync") {
                return legacySync.exec(args.at(-1));
            }
            return native.locks.request(`${lockPrefix}:${name}`, ...args);
        },
    });
    onRpc("/web/session/get_session_info", () => ({
        db: session.db,
        uid: user.userId,
        is_internal_user: true,
        registry_hash: session.registry_hash,
        user_companies: { current_company: 1, allowed_companies: { 1: { id: 1 } } },
    }));
    const prepareKey = () => prepareQueueKey("42".repeat(32));
    if (!useServiceReadiness) {
        crm.offline.configureKeyed("crm", {
            revalidate: ({ registryHash }) => ({ ready: true, registryHash }),
            prepareQueueKey: prepareKey,
            onRetired: (entry) => crm.onKeyedRetired(entry),
        });
    }
    expect(await crm.offline.revalidateKeyed("crm")).not.toBe(null);
    if (!useServiceReadiness) {
        crm.state.keyAvailable = Boolean(await prepareKey());
    }
    const attempts = [];
    onRpc(
        "/crm/offline/message_post",
        async (request) => {
            const { id, params } = await request.json();
            const deferred = Promise.withResolvers();
            attempts.push({
                params,
                reply(result) {
                    deferred.resolve(new Response(JSON.stringify({ jsonrpc: "2.0", id, result })));
                },
            });
            return deferred.promise;
        },
        { pure: true }
    );
    after(() => {
        for (const attempt of attempts) {
            attempt.reply(false);
        }
    });
    return attempts;
}

for (const variant of ["matching", "withheld", "wrong key", "retired scope"]) {
    test(`Settle an accepted note using only the ${variant} keyed reply`, async () => {
        const { lead, other, crm, mail } = await setupChatter();
        const requests = [];
        const historyReply = Promise.withResolvers();
        after(historyReply.resolve);
        captureReply(requests, async (chatter) => {
            const around = chatter.some(([, params]) => params.fetch_params?.around === 80);
            if (around && variant === "retired scope") {
                await historyReply.promise;
            }
            return {
                [THREAD]: [threadRow(lead)],
                [MESSAGE]: around ? [message(80, lead, "Accepted note")] : [],
                DataResponse: chatter
                    .filter(([name]) => name === MESSAGES_ROUTE)
                    .map(([, params, id]) => ({
                        id,
                        _resolve: true,
                        messages: params.fetch_params.around === 80 ? [80] : [],
                    })),
            };
        });
        await openFormView(LEAD, lead, { arch: CHATTER_FORM });
        await contains(".o-mail-Thread");
        const attempts = await startNoteSender(crm);
        const otherThread = mail[THREAD].insert(threadRow(other));
        const params = noteParams(lead, "Accepted note");
        onRpc(NOTE_ROUTE, () => expect.step("Unexpected mail retry"));
        onRpc("/crm-test/chatter-read", () => true);
        const posting = mail.doMessagePost(params);
        const first = await waitUntil(() => attempts[0]);
        const firstKey = first.params.offline.op;
        expect(first.params.offline.resend).toBe(false);
        expect(await crm.offline.keyedEntries("crm", { keys: [firstKey] })).toMatchObject([
            { key: firstKey, state: "pending" },
        ]);
        expect(".o_crm_offline_note_status").toHaveCount(0);
        expect(await rpc("/crm-test/chatter-read")).toBe(true);
        const replay = await waitUntil(() => attempts[1]);
        expect(await posting).toBe(undefined);
        expect(replay.params.offline.op).toBe(first.params.offline.op);
        expect(replay.params.offline.resend).toBe(true);
        await contains(".o-mail-Message-header .o_crm_offline_note_status", {
            text: "Waiting to send",
            count: 1,
        });
        const thread = mail[THREAD].get({ model: LEAD, id: lead });
        expect(thread.transientMessages).toHaveLength(1);
        const key = replay.params.offline.op;
        const aroundFetches = () =>
            requests.flatMap(([, { fetch_params }]) =>
                fetch_params?.around ? [fetch_params] : []
            );
        const wrongKey = variant === "wrong key";
        const withheld = variant === "withheld";
        replay.reply({
            offline_applied: {
                key: wrongKey ? window.crypto.randomUUID() : key,
                res_ids: { [MESSAGE]: withheld ? [] : [80] },
                withheld,
            },
        });
        if (wrongKey) {
            await waitUntil(() => !crm.offline.keyedSending());
            const journal = await getOfflineJournal();
            const traces = await journal.listTraces(crm.owner);
            expect(
                traces.filter(({ span_id }) => span_id === replay.params.offline.trace.span_id)
            ).toMatchObject([{ key, outcome: "mismatch", acknowledged: true }]);
            expect(crm.offline.isOffline()).toBe(false);
            expect(crm.getEntries()).toMatchObject([{ key, state: "pending" }]);
            expect(await crm.offline.keyedEntries("crm")).toMatchObject([
                { key, state: "pending" },
            ]);
            expect(aroundFetches()).toEqual([]);
        } else {
            await waitUntil(() => !crm.getEntries().length);
        }
        first.reply({
            offline_applied: {
                key,
                res_ids: { [MESSAGE]: wrongKey ? [] : [81] },
                withheld: wrongKey,
            },
        });
        await waitUntil(() => !crm.getEntries().length);
        if (variant === "matching") {
            await contains(".o-mail-Message[data-persistent] .o-mail-Message-body", {
                text: "Accepted note",
                count: 1,
            });
            expect(".o_crm_offline_note_status").toHaveCount(0);
            expect(thread.messages.map(({ id }) => id)).toEqual([80]);
            expect(thread.transientMessages).toHaveLength(0);
            expect(aroundFetches()).toEqual([{ around: 80, limit: 2 }]);
        } else if (variant === "retired scope") {
            await waitUntil(() => aroundFetches().length);
            crm.retireLoads();
            historyReply.resolve();
            await advanceFrame();
            expect(aroundFetches()).toEqual([{ around: 80, limit: 2 }]);
            expect(thread.persistentMessages).toHaveLength(0);
            expect(".o_crm_offline_note_status").toHaveCount(0);
        } else {
            await advanceFrame();
            expect(aroundFetches()).toEqual([]);
            expect(thread.persistentMessages).toHaveLength(0);
        }
        expect(await crm.offline.keyedEntries("crm")).toEqual([]);
        expect(otherThread.messages).toHaveLength(0);
        expect.verifySteps([]);
    });
}

test("Keep a refused CRM Composer draft editable and recover it only in its scope", async () => {
    const { lead, crm, mail, store } = await setupChatter();
    for (const method of ["read", "write", "delete"]) {
        patchWithCleanup(IndexedDB.prototype, {
            [method](table, ...args) {
                if (this.name === "mail" && table === "composer") {
                    expect.step(`Unscoped ${method}`);
                }
                return super[method](table, ...args);
            },
        });
    }
    mountReply([], lead);
    const draft = "Preserve this note & its text";
    const refusal = String(crmOfflineOperations.reason("refused"));
    const serverDetail = "Note validation detail";
    patchWithCleanup(emojiLoader, {
        get loaded() {
            return true;
        },
    });
    installSender(crm, () =>
        Promise.resolve({
            refused: true,
            error: makeErrorFromResponse({
                code: 0,
                message: serverDetail,
                data: { name: "odoo.exceptions.ValidationError", message: serverDetail },
            }),
            safeMessage: refusal,
        })
    );
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Chatter-logNote:not([disabled])");
    await click(".o-mail-Chatter-logNote");
    await insertText("textarea.o-mail-Composer-input", draft);
    await click(".o-mail-Composer-send:not([disabled])");
    await contains(".o_notification", { text: refusal });
    expect(".o_error_dialog").toHaveCount(0);
    expect(".o_notification").not.toHaveText(serverDetail);
    await contains("textarea.o-mail-Composer-input:not([readonly])", { value: draft });
    const thread = mail[THREAD].get({ model: LEAD, id: lead });
    const saved = await store.getChatterDraft(lead);
    expect(saved?.composerHtml[1]).toInclude("Preserve this note &amp; its text");
    expect(thread.messages).toHaveLength(0);
    expect(".o-mail-Message .btn[title^='Failed to post']").toHaveCount(0);

    await click(".o-mail-Chatter-logNote");
    await contains("textarea.o-mail-Composer-input", { count: 0 });
    thread.composer.clear();
    await click(".o-mail-Chatter-logNote");
    await contains("textarea.o-mail-Composer-input", { value: draft });
    expect.verifySteps([]);

    const journal = await getOfflineJournal();
    const owner = await journal.getActiveOwner();
    const companies = user.context.allowed_company_ids;
    const otherCompanies = await openCrmOfflineStore({
        owner,
        getCompanyIds: () => [...companies, Math.max(...companies) + 1],
    });
    expect(await otherCompanies.getChatterDraft(lead)).toBe(undefined);
    expect(await store.getChatterDraft(lead)).toEqual(saved);
    for (const scope of [{ uid: owner.uid + 1 }, { epoch: crypto.randomUUID() }]) {
        const inactive = await openCrmOfflineStore({
            owner: { ...owner, ...scope },
            getCompanyIds: () => companies,
        });
        expect(await inactive.getChatterDraft(lead)).toBe(undefined);
    }
});

test("Log a first offline text note without waiting for cold emoji data", async () => {
    const { lead, crm, mail, store } = await setupChatter();
    mountReply([], lead);
    onRpc("/web/webclient/version_info", () =>
        crm.offline.isOffline() ? new Response("", { status: 502 }) : {}
    );
    const metadata = captureChatterMetadata({ [THREAD]: [threadRow(lead)] }, lead, []);
    expect(await store.saveHistory(lead, metadata)).toBe(true);
    const draft = "First cold <em>note</em> & :smile: :-) :unknown_shortcut";
    const never = Promise.withResolvers();
    let cold = true;
    patchWithCleanup(emojiLoader, {
        get loaded() {
            return !cold && super.loaded;
        },
        load() {
            return cold ? never.promise : super.load(...arguments);
        },
    });
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Chatter-logNote:not([disabled])");
    await Promise.all([mail.isReadyPromise, mail.messagingMenu.initializeCountersFetcher.fetch()]);
    await waitUntil(() => mail[THREAD].get({ model: LEAD, id: lead })?.isLoaded);
    const attempts = await startNoteSender(crm);
    seedIntakeReadiness(crm);
    patchWithCleanup(crm, { noteMarker: () => ({ available: "note" }) });
    let cut = true;
    onRpc("/web/webclient/version_info", () => (cut ? new Response("", { status: 502 }) : {}));
    await crm.offline.checkConnection();
    await contains(".o-mail-Chatter-logNote:not([disabled])");
    await click(".o-mail-Chatter-logNote");
    await insertText("textarea.o-mail-Composer-input", draft);
    await advanceFrame();
    expect(".o-mail-Composer-suggestionList .o-open").toHaveCount(0);
    await click(".o-mail-Composer-send:not([disabled])");
    await contains(".o_crm_offline_note_status", { text: "Waiting to send", count: 1 });
    const [entry] = await crm.offline.keyedEntries("crm");
    const coldPostData = entry.value.request.params.post_data;
    expect(coldPostData.body).toInclude(
        "First cold &lt;em&gt;note&lt;/em&gt; &amp; :smile: :-) :unknown_shortcut"
    );
    expect(coldPostData.subtype_xmlid).toBe("mail.mt_note");
    expect(entry.value.noteText).toBe(draft);
    expect(attempts).toEqual([]);
    expect(".o-mail-Message-body").toHaveText(draft);
    expect(".o-mail-Message-body em").toHaveCount(0);
    expect(mail[THREAD].get({ model: LEAD, id: lead }).transientMessages).toHaveLength(1);
    await contains(".o-mail-Composer", { count: 0 });
    expect(crm.offline.isOffline()).toBe(true);
    cut = false;
    await crm.offline.checkConnection();
    const attempt = await waitUntil(() => attempts[0]);
    expect(attempt.params.post_data).toEqual(coldPostData);
    expect(Object.hasOwn(attempt.params, "noteText")).toBe(false);
    attempt.reply({
        offline_applied: { key: entry.key, res_ids: { [MESSAGE]: [] }, withheld: true },
    });
    await waitUntil(() => !crm.getEntries().length);
    expect(await crm.offline.keyedEntries("crm")).toEqual([]);

    cold = false;
    await emojiLoader.load();
    const thread = mail[THREAD].get({ model: LEAD, id: lead });
    const { post_data: onlinePostData } = await mail.getMessagePostParams({
        body: trimEmptyBlocksAround(prettifyMessageText(draft, { thread })),
        thread,
        postData: { isNote: true, attachments: [], emailAddSignature: true },
    });
    expect(String(onlinePostData.body)).toBe(coldPostData.body.replace(":smile: :-)", "😄 😊"));
});

test("Degraded note formatting matches every loaded canonical emoji alias", async () => {
    const { lead, crm, mail } = await setupChatter();
    const thread = mail[THREAD].insert(threadRow(lead));
    await emojiLoader.load();
    const aliases = emojiLoader.emojis.flatMap(({ shortcodes, emoticons }) => [
        ...shortcodes,
        ...emoticons,
    ]);
    const body = prettifyMessageText(aliases.join(" "), { thread });
    const postData = { isNote: true, attachments: [] };
    const online = await mail.getMessagePostParams({ body, postData, thread });
    crm.state.bootOffline = true;
    const degraded = await mail.getMessagePostParams({ body, postData, thread });
    expect(aliases.length).toBeGreaterThan(0);
    expect(deepCopy(degraded)).toEqual(deepCopy(online));
});

function mockChatterReadiness() {
    let checks = 0;
    onRpc("/crm/offline/ready", () => {
        checks++;
        return {
            ready: true,
            registry_hash: session.registry_hash,
            v: 1,
            unsafe_paths: [],
            onchange_fields: [],
            access_signature: "a1".repeat(32),
            wrap_key: "42".repeat(32),
        };
    });
    return () => checks;
}

test("Committed CRM revocations retire peer reads without echoing record data", async () => {
    const { lead, other, crm, mail, store } = await setupChatter();
    const peer = new browser.BroadcastChannel(crm.readInvalidationChannel.name);
    after(() => peer.close());
    const notices = [];
    peer.addEventListener("message", ({ data }) => notices.push(data));
    const scoped = { store, selected: true };
    const { version } = await store.getAccessVersion();
    const current = () => true;
    const saved = (id) => ({ specification: { name: {} }, records: [{ id, name: "Saved" }] });
    await store.saveLead(lead, saved(lead));
    await store.saveLead(other, saved(other));
    expect(await crm.invalidateMissing(scoped, [lead], { accessVersion: version }, current)).toBe(
        true
    );
    await waitUntil(() => notices.length);
    expect(notices).toEqual([crm.owner.epoch]);
    expect(await store.getLead(lead)).toBe(undefined);
    const view = crm.beginLoad();
    const history = crm.beginHistoryLoad(other);
    mail[THREAD].insert(threadRow(other));
    const revision = crm.state.readRevision;
    const committed = await store.invalidateLeads([other]);
    expect(committed.changed).toBe(true);
    patchWithCleanup(crm, {
        notifyReadInvalidation() {
            expect.step("echo");
            super.notifyReadInvalidation();
        },
    });
    peer.postMessage("different-epoch");
    peer.postMessage(crm.owner.epoch);
    await waitUntil(() => crm.state.readRevision > revision);
    expect(crm.state.readRevision).toBe(revision + 1);
    expect(crm.ownerActive).toBe(true);
    expect(crm.isLeadRevoked(lead)).toBe(true);
    expect(crm.isLoadCurrent(view)).toBe(false);
    expect(crm.isLoadCurrent(history)).toBe(false);
    expect(mail[THREAD].get({ model: LEAD, id: other })).toBe(undefined);
    expect(await store.getLead(other)).toBe(undefined);
    expect.verifySteps([]);
});

for (const outcome of ["authorized", "field denied", "lead missing"]) {
    test(`A held detail refresh preserves newer authorized data when ${outcome}`, async () => {
        const { lead, other, crm, store } = await setupChatter();
        const fieldDenied = outcome === "field denied";
        const leadMissing = outcome === "lead missing";
        const specification = fieldDenied
            ? { name: {}, partner_id: { fields: { ref: {} } } }
            : { name: {} };
        await store.saveLead(
            lead,
            { specification, records: [{ id: lead, name: "Saved lead" }] },
            { savedAt: Date.parse(MORNING) }
        );
        await store.saveLead(
            other,
            {
                specification: { name: {}, email_from: {} },
                records: [{ id: other, name: "Saved other lead" }],
            },
            { savedAt: Date.parse(MORNING) }
        );
        const started = Promise.withResolvers();
        const reply = Promise.withResolvers();
        after(reply.resolve);
        patchWithCleanup(crm.orm, {
            async webRead(_model, [id], { specification }) {
                if (id === other) {
                    return [{ id, name: "Refreshed other lead" }];
                }
                started.resolve();
                await reply.promise;
                if (leadMissing) {
                    return [];
                }
                if (fieldDenied && specification.partner_id) {
                    throw makeServerError({
                        type: "AccessError",
                        message: "Partner is not readable",
                    });
                }
                return [specification.name ? { id, name: "Old reply" } : { id }];
            },
        });
        const { version } = await store.getAccessVersion();
        const scope = { store, selected: true, context: user.context };
        const generation = crm.generation;
        const refresh = crm.refreshLeadBatch(scope, [lead, other], { accessVersion: version }, () =>
            crm.isCurrent(generation)
        );
        await started.promise;
        const savedAt = Date.parse(AFTERNOON);
        const record = { id: lead, name: "Edited lead", phone: "5550100" };
        const captured = {
            specification: { ...specification, phone: {} },
            records: [fieldDenied ? { ...record, partner_id: { id: 7, ref: "Private" } } : record],
        };
        expect(await crm.capture("saveLead", [lead, captured], crm.beginLoad(), savedAt)).toBe(
            true
        );
        mockDate("2026-02-03T15:00:00Z");
        reply.resolve();
        expect(await refresh).toBe(true);
        crm.state.crmLost = true;
        expect(crm.isLeadRevoked(lead)).toBe(leadMissing);
        const token = crm.beginLoad();
        expect(await crm.readSaved("getLead", [lead], token)).toEqual(
            leadMissing
                ? undefined
                : {
                      savedAt,
                      data: { specification: captured.specification, records: [record] },
                  }
        );
        expect(crm.state.leadIds.has(lead)).toBe(!leadMissing);
        expect(await crm.readSaved("getLead", [other])).toMatchObject({
            data: { records: [{ id: other, name: "Refreshed other lead" }] },
        });
    });
}

for (const accessChanged of [false, true]) {
    test(`A held history refresh ${
        accessChanged
            ? "withholds a replacement from an older access version"
            : "preserves newer chatter and its saved time"
    }`, async () => {
        const { lead, other, crm, store } = await setupChatter();
        await store.saveHistory(
            lead,
            captureChatterMetadata(
                {
                    [THREAD]: [threadRow(lead, { defaultSubject: "Saved subject" })],
                },
                lead,
                ["defaultSubject"]
            ),
            { savedAt: Date.parse(MORNING) }
        );
        const started = Promise.withResolvers();
        const reply = Promise.withResolvers();
        after(reply.resolve);
        const ids = [lead];
        if (accessChanged) {
            ids.push(other);
            await store.saveLead(other, {
                specification: { name: {} },
                records: [{ id: other, name: "Other" }],
            });
            patchWithCleanup(crm.orm, {
                async webRead() {
                    started.resolve();
                    await reply.promise;
                    return [];
                },
            });
        }
        captureReply([], async () => {
            if (!accessChanged) {
                started.resolve();
                await reply.promise;
            }
            return { [THREAD]: [threadRow(lead, { defaultSubject: "Old reply" })] };
        });
        const { version } = await store.getAccessVersion();
        const scope = { store, selected: true, context: user.context };
        const generation = crm.generation;
        const checked = { accessVersion: version };
        const refresh = crm.refreshLeadBatch(scope, ids, checked, () => crm.isCurrent(generation));
        await started.promise;
        const savedAt = Date.parse(AFTERNOON);
        const captured = captureChatterMetadata(
            {
                [THREAD]: [
                    threadRow(lead, {
                        defaultSubject: "New subject",
                        followersCount: 2,
                    }),
                ],
            },
            lead,
            ["defaultSubject", "followers"]
        );
        const token = crm.beginHistoryLoad(lead);
        token.readRevision = crm.state.readRevision;
        expect(await crm.capture("saveHistory", [lead, captured], token, savedAt)).toBe(true);
        mockDate("2026-02-03T15:00:00Z");
        reply.resolve();
        expect(await refresh).toBe(!accessChanged);
        expect(checked.accessVersion !== version).toBe(accessChanged);
        expect(await store.getHistoryMetadata(lead)).toMatchObject({
            fields: {
                defaultSubject: { value: { values: { defaultSubject: "New subject" } }, savedAt },
                followers: { value: { values: { followersCount: 2 } }, savedAt },
            },
        });
        crm.state.crmLost = true;
        expect(Boolean(await crm.readSaved("getHistoryMetadata", [lead]))).toBe(!accessChanged);
    });
}

for (const owner of ["the same lead", "another lead"]) {
    test(`A field denial on ${owner} keeps chatter saved during that refresh`, async () => {
        const { lead, other, crm, store } = await setupChatter();
        const deniedId = owner === "the same lead" ? lead : other;
        const metadata = (defaultSubject) =>
            captureChatterMetadata(
                {
                    [THREAD]: [threadRow(lead, { defaultSubject })],
                },
                lead,
                ["defaultSubject"]
            );
        const specification = { name: {}, phone: {} };
        for (const id of [lead, other]) {
            await store.saveLead(
                id,
                { specification, records: [{ id, name: "Saved lead", phone: "5550100" }] },
                { savedAt: Date.parse(MORNING) }
            );
        }
        await store.saveHistory(lead, metadata("Saved subject"), { savedAt: Date.parse(MORNING) });
        const savedAt = Date.parse(AFTERNOON);
        const { version } = await store.getAccessVersion();
        patchWithCleanup(crm.orm, {
            async webRead(_model, ids, { specification: requested }) {
                if (requested.phone && ids.includes(deniedId)) {
                    if (ids.length === 1 && Object.keys(requested).length === 1) {
                        const token = crm.beginHistoryLoad(lead);
                        token.readRevision = crm.state.readRevision;
                        expect(
                            await crm.capture(
                                "saveHistory",
                                [lead, metadata("New subject")],
                                token,
                                savedAt
                            )
                        ).toBe(true);
                    }
                    throw makeServerError({
                        type: "AccessError",
                        message: "Phone is not readable",
                    });
                }
                return ids.map((id) => ({
                    id,
                    ...Object.fromEntries(
                        Object.keys(requested).map((name) => [name, "Current value"])
                    ),
                }));
            },
        });
        captureReply([], () => ({ [THREAD]: [threadRow(lead, { defaultSubject: "Old reply" })] }));
        mockDate("2026-02-03T15:00:00Z");
        const scope = { store, selected: true, context: user.context };
        const generation = crm.generation;
        const checked = { accessVersion: version };
        expect(
            await crm.refreshLeadBatch(scope, [lead, other], checked, () =>
                crm.isCurrent(generation)
            )
        ).toBe(true);
        expect(checked.accessVersion).not.toBe(version);
        expect(crm.state.savedScopeBlocked).toBe(false);
        crm.state.crmLost = true;
        expect((await crm.readSaved("getLead", [deniedId])).data.records).toEqual([
            { id: deniedId, name: "Current value" },
        ]);
        expect(await crm.readSaved("getHistoryMetadata", [lead])).toMatchObject({
            fields: {
                defaultSubject: { value: { values: { defaultSubject: "New subject" } }, savedAt },
            },
        });
    });
}

for (const failure of [
    "details",
    "history",
    "changed version",
    "unavailable cleanup",
    "details during a recut",
]) {
    test(`Authorized CRM refresh with ${failure} leaves no obsolete snapshot displayable`, async () => {
        const { lead, crm, store } = await setupChatter();
        const accessSignature = "unchanged access";
        const specification = { name: {} };
        const detail = (name) => ({ specification, records: [{ id: lead, name }] });
        await store.saveAccessSignature(accessSignature);
        await store.saveLead(lead, detail("Old name"));
        await store.saveHistory(lead, {
            fields: { defaultSubject: { values: { defaultSubject: "Old subject" } } },
        });
        const generation = crm.generation;
        const isCurrent = () => crm.isCurrent(generation);
        const companies = crm.companySelection;
        patchWithCleanup(crm.orm, {
            async search(_model, [[, , ids]]) {
                expect.step("confirmed visible IDs");
                return ids;
            },
            async webRead() {
                expect.step("authorized details");
                if (failure === "changed version") {
                    await store.clearReadData({
                        allCompanies: true,
                        preserveAccessSignature: true,
                    });
                    await store.saveLead(lead, detail("New generation"));
                }
                return detail("Current name").records;
            },
        });
        captureReply([], () => ({
            [THREAD]: [threadRow(lead, { defaultSubject: "Current subject" })],
        }));
        const checked = await crm.revalidateData(
            store,
            {
                companyIds: companies,
                allowedCompanyIds: companies,
                revokedCompanyIds: [],
                registryHash: session.registry_hash,
            },
            { access_signature: accessSignature },
            isCurrent
        );
        const { accessVersion } = checked;
        const scopedStore = checked.scopes[0].store;
        if (failure === "history") {
            patchWithCleanup(scopedStore, {
                async saveHistory() {
                    expect.step("history replacement failed");
                    return false;
                },
            });
        } else if (failure !== "changed version") {
            patchWithCleanup(scopedStore, {
                async saveLead() {
                    expect.step("detail replacement failed");
                    if (failure === "details during a recut") {
                        crm.state.crmLost = true;
                    }
                    return false;
                },
                discardLeadDetails(...args) {
                    return failure === "unavailable cleanup"
                        ? undefined
                        : super.discardLeadDetails(...args);
                },
            });
        }
        const revision = crm.state.readRevision;
        const recut = failure === "details during a recut";
        const refreshed = recut
            ? await crm.refreshSavedLeads(checked, [lead], generation)
            : await crm.refreshLeadBatch(checked.scopes[0], [lead], checked, isCurrent);
        const failedWrite =
            failure === "history" ? "history replacement failed" : "detail replacement failed";
        expect.verifySteps([
            "confirmed visible IDs",
            "authorized details",
            ...(failure === "changed version" ? [] : [failedWrite]),
        ]);
        expect(crm.ownerActive).toBe(true);
        expect(crm.isLeadRevoked(lead)).toBe(false);
        if (failure === "changed version") {
            expect(refreshed).toBe(false);
            expect(crm.state.readRevision).toBe(revision);
            expect(crm.state.savedScopeBlocked).toBe(false);
            expect(await store.getLead(lead)).toMatchObject({ data: detail("New generation") });
        } else if (failure === "unavailable cleanup") {
            expect(refreshed).toBe(false);
            expect(crm.state.savedScopeBlocked).toBe(true);
            crm.state.crmLost = true;
            expect(await crm.readSaved("getLead", [lead])).toBe(undefined);
        } else {
            if (!recut) {
                expect(refreshed).toBe(true);
            }
            expect((await store.getAccessVersion()).version).not.toBe(accessVersion);
            expect(crm.state.savedScopeBlocked).toBe(false);
            if (failure === "history") {
                expect(await store.getLead(lead)).toMatchObject({ data: detail("Current name") });
                expect(await store.getHistory(lead)).toBe(undefined);
            } else {
                expect(await store.getLead(lead)).toBe(undefined);
                expect(await store.getHistoryMetadata(lead)).toMatchObject({
                    fields: {
                        defaultSubject: {
                            value: {
                                values: {
                                    defaultSubject: recut ? "Old subject" : "Current subject",
                                },
                            },
                        },
                    },
                });
            }
        }
    });
}

for (const slice of ["details", "history"]) {
    test(`Authorized CRM refresh discards stale ${slice} after an unrelated invalidation`, async () => {
        const { lead, other, crm, mail, store } = await setupChatter();
        const peer = new browser.BroadcastChannel(crm.readInvalidationChannel.name);
        after(() => peer.close());
        const notices = [];
        peer.addEventListener("message", ({ data }) => notices.push(data));
        const accessSignature = "unchanged access";
        const specification = { name: {} };
        const details = (id, name) => ({ specification, records: [{ id, name }] });
        await store.saveAccessSignature(accessSignature);
        await store.saveLead(lead, details(lead, "Old name"));
        await store.saveLead(other, details(other, "Other lead"));
        await store.saveHistory(lead, {
            fields: { defaultSubject: { values: { defaultSubject: "Old subject" } } },
        });
        const generation = crm.generation;
        const isCurrent = () => crm.isCurrent(generation);
        const companies = crm.companySelection;
        const checked = await crm.revalidateData(
            store,
            {
                companyIds: companies,
                allowedCompanyIds: companies,
                revokedCompanyIds: [],
                registryHash: session.registry_hash,
            },
            { access_signature: accessSignature },
            isCurrent
        );
        const { accessVersion } = checked;
        const invalidateOther = async () => {
            const outcome = await store.invalidateLeads([other]);
            expect(outcome.changed).toBe(true);
            expect(outcome.accessVersion).not.toBe(accessVersion);
            expect(await store.getLead(lead)).not.toBe(undefined);
            expect(await store.getHistoryMetadata(lead)).not.toBe(undefined);
        };
        patchWithCleanup(crm.orm, {
            async webRead() {
                if (slice === "details") {
                    await invalidateOther();
                }
                return details(lead, "Current name").records;
            },
        });
        captureReply([], async () => {
            if (slice === "history") {
                await invalidateOther();
            }
            return { [THREAD]: [threadRow(lead, { defaultSubject: "Current subject" })] };
        });
        mail[THREAD].insert(threadRow(lead, { defaultSubject: "Old subject" }));
        const historyLoad = crm.beginHistoryLoad(lead);
        expect(await crm.refreshLeadBatch(checked.scopes[0], [lead], checked, isCurrent)).toBe(
            false
        );
        expect(checked.accessVersion).toBe(accessVersion);
        expect(await store.getLead(other)).toBe(undefined);
        expect(crm.ownerActive).toBe(true);
        expect(crm.state.savedScopeBlocked).toBe(false);
        if (slice === "details") {
            expect(await store.getLead(lead)).toBe(undefined);
            expect(await store.getHistoryMetadata(lead)).not.toBe(undefined);
        } else {
            expect(await store.getLead(lead)).toMatchObject({
                data: details(lead, "Current name"),
            });
            expect(await store.getHistoryMetadata(lead)).toBe(undefined);
        }
        expect(crm.isLoadCurrent(historyLoad)).toBe(false);
        expect(Boolean(mail[THREAD].get({ model: LEAD, id: lead }))).toBe(false);
        await waitUntil(() => notices.length);
        expect(notices).toEqual([crm.owner.epoch]);
    });
}

describe("Background lead freshness", () => {
    function isolateRefreshStorage() {
        const crypto = Reflect.get(globals, "crypto", window);
        const NativeBroadcastChannel = Reflect.get(globals, "BroadcastChannel", window);
        const factory = window.indexedDB;
        const prefix = `hoot-crm-freshness-${crypto.randomUUID()}-`;
        const names = new Set();
        const connections = new Set();
        patchWithCleanup(window, {
            get crypto() {
                return crypto;
            },
            BroadcastChannel: class {
                constructor(name) {
                    return new NativeBroadcastChannel(prefix + name);
                }
            },
        });
        patchWithCleanup(factory, {
            open(name, ...args) {
                if (!["offline_queue", "crm_offline", "rpc"].includes(name)) {
                    return super.open(name, ...args);
                }
                const scopedName = prefix + name;
                names.add(scopedName);
                const request = super.open(scopedName, ...args);
                request.addEventListener("success", () => connections.add(request.result));
                return request;
            },
        });
        after(async () => {
            for (const connection of connections) {
                connection.close();
            }
            await Promise.all(
                [...names].map(
                    (name) =>
                        new Promise((resolve, reject) => {
                            const request = factory.deleteDatabase(name);
                            request.onsuccess = resolve;
                            request.onerror = () => reject(request.error);
                            request.onblocked = () =>
                                reject(new Error(`Test database is still open: ${name}`));
                        })
                )
            );
        });
    }

    async function setupRefresh() {
        isolateRefreshStorage();
        const { loader } = odoo;
        const ModuleLoader = Object.getPrototypeOf(loader.constructor);
        const page = new ModuleLoader();
        page.factories = new Map(loader.factories);
        page.modules = new Map(loader.modules);
        page.modules.set("@web/core/registry", { registry: new Registry() });
        page.modules.set("@web/core/services", { services: new Resource() });
        page.startModule("@web/core/network/rpc");
        page.startModule("@web/core/network/rpc_cache");
        const ownerScope = page.startModule("@web/core/offline/offline_scope");
        const { OfflinePlugin } = page.startModule("@web/core/offline/offline_plugin");
        page.startModule("@crm/offline/crm_offline_store");
        page.startModule("@crm/offline/crm_offline_boot_check");
        const { crmOfflineService } = page.startModule("@crm/offline/crm_offline_service");
        OfflinePlugin.id = "CrmFreshnessOfflinePlugin";
        services.add(OfflinePlugin);
        after(() => services.delete(OfflinePlugin));
        after(ownerScope.retainOfflineMenuScope());
        mockService("crm_offline", (env, dependencies) => {
            const crm = crmOfflineService.start(env, dependencies);
            patchWithCleanup(crm, { isPhoneOrApp: () => false });
            return crm;
        });
        await makeMockServer();
        const owner = await ownerScope.registerOnlineOwner();
        expect(await ownerScope.getReadKey()).toBeInstanceOf(CryptoKey);
        await makeTestApp();
        const crm = getService("crm_offline");
        crm.startInitialization?.();
        await crm.initialization;
        expect(crm.owner).toBe(owner);
        const store = await crm.getStore();
        const { version: accessVersion } = await store.getAccessVersion();
        const scope = { store, selected: true, context: user.context };
        const generation = crm.generation;
        return {
            crm,
            store,
            scope,
            checked: { accessVersion },
            isCurrent: () => crm.isCurrent(generation),
        };
    }

    function accessError() {
        return makeServerError({ type: "AccessError" });
    }

    for (const partial of [false, true]) {
        test(`A delayed ${
            partial ? "partial" : "batched"
        } refresh preserves newer foreground details and age`, async () => {
            const { crm, store, scope, checked, isCurrent } = await setupRefresh();
            const [first, racing] = partial ? [3, 4] : [1, 2];
            const fields = { name: "Background", phone: "Saved phone", email_from: "Latest email" };
            const specification = partial ? { name: {}, phone: {}, email_from: {} } : { name: {} };
            const snapshot = (id, name) => ({ specification, records: [{ id, name }] });
            freezeTime();
            mockDate("2026-02-04T10:42:00");
            for (const id of [first, racing]) {
                expect(await store.saveLead(id, snapshot(id, "Saved"))).toBe(true);
            }
            mockDate("2026-02-04T10:42:01");
            const fetchedAt = Date.now();
            const saveLead = store.saveLead.bind(store);
            const foregroundData = snapshot(racing, "Foreground");
            const accessVersion = checked.accessVersion;
            let foregroundSavedAt;
            const commitForeground = async () => {
                mockDate("2026-02-04T10:42:02");
                foregroundSavedAt = Date.now();
                expect(
                    await saveLead(racing, foregroundData, {
                        accessVersion,
                        savedAt: foregroundSavedAt,
                    })
                ).toBe(true);
                mockDate("2026-02-04T10:42:03");
            };
            patchWithCleanup(crm.orm, {
                async webRead(_model, ids, { specification: requested }) {
                    if (partial && ids.includes(racing)) {
                        if (requested.phone) {
                            throw accessError();
                        }
                        if (requested.email_from) {
                            await commitForeground();
                        }
                    }
                    const values = Object.fromEntries(
                        Object.keys(requested).map((key) => [key, fields[key]])
                    );
                    return ids.map((id) => ({ id, ...values }));
                },
            });
            patchWithCleanup(store, {
                async saveLead(id, data, options) {
                    if (!partial && id === first) {
                        await commitForeground();
                    }
                    const saved = await super.saveLead(id, data, options);
                    expect.step([id, options.savedAt, saved]);
                    if (partial && id === racing) {
                        expect(data.records).toEqual([
                            { id, name: fields.name, email_from: fields.email_from },
                        ]);
                    }
                    return saved;
                },
            });
            expect(await crm.refreshLeadBatch(scope, [first, racing], checked, isCurrent)).toBe(
                true
            );
            expect.verifySteps([
                [first, fetchedAt, true],
                [racing, fetchedAt, false],
            ]);
            expect(await store.getLead(first)).toMatchObject({ savedAt: fetchedAt });
            expect(await store.getLead(racing)).toEqual({
                data: foregroundData,
                savedAt: foregroundSavedAt,
            });
            expect((await store.getAccessVersion()).version).toBe(accessVersion);
        });
    }

    test("Background refresh evicts a lead when its base read is denied", async () => {
        const { crm, store, scope, checked, isCurrent } = await setupRefresh();
        const id = 5;
        const specification = { name: {} };
        const accessVersion = checked.accessVersion;
        expect(await store.saveLead(id, { specification, records: [{ id, name: "Saved" }] })).toBe(
            true
        );
        patchWithCleanup(crm.orm, {
            async webRead(_model, ids, { specification }) {
                expect.step([ids, specification]);
                throw accessError();
            },
        });
        expect(await crm.refreshLeadBatch(scope, [id], checked, isCurrent)).toBe(true);
        expect.verifySteps([
            [[id], specification],
            [[id], {}],
        ]);
        expect(await store.getLead(id)).toBe(undefined);
        expect(crm.isLeadRevoked(id)).toBe(true);
        expect(checked.accessVersion).not.toBe(accessVersion);
    });
});

for (const outcome of [
    "denied",
    "older denial",
    "empty result",
    "interrupted",
    "other company scope",
    "unavailable write",
    "changed version",
]) {
    test(`A partial lead refresh handles field evidence: ${outcome}`, async () => {
        const { lead, other, crm, store: activeStore } = await setupChatter();
        const selected = outcome !== "other company scope";
        const companies = [...user.context.allowed_company_ids, 99];
        const otherStore = await activeStore.forCompanyScope(companies);
        const store = selected ? activeStore : otherStore;
        const context = selected
            ? user.context
            : { ...user.context, allowed_company_ids: companies };
        const scope = { store, selected, context };
        const generation = crm.generation;
        const { version: accessVersion } = await store.getAccessVersion();
        const checked = { accessVersion };
        const specification = { name: {}, phone: {}, email_from: {} };
        const snapshot = (id, values) => ({ specification, records: [{ id, ...values }] });
        const foreground = {
            name: "Foreground name",
            phone: "Saved phone",
            email_from: "Foreground email",
        };
        const otherLead = snapshot(other, { name: "Other lead", phone: "Other phone" });
        const notices = [];
        const viewport = [];
        const peer = new browser.BroadcastChannel(crm.readInvalidationChannel.name);
        after(() => peer.close());
        peer.addEventListener("message", ({ data }) => notices.push(data));
        crm.env.bus.addEventListener("CRM_OFFLINE:READ_DATA_INVALIDATED", ({ detail }) =>
            viewport.push(detail.ids)
        );
        freezeTime();
        mockDate("2026-02-04T10:42:00Z");
        expect(await store.saveLead(lead, snapshot(lead, { name: "Saved name" }))).toBe(true);
        expect(await store.saveLead(other, otherLead)).toBe(true);
        if (!selected) {
            expect(await activeStore.saveLead(lead, snapshot(lead, foreground))).toBe(true);
        }
        if (outcome === "unavailable write") {
            patchWithCleanup(store, {
                saveLead(id, data, options) {
                    return options?.deniedFields?.size ? false : super.saveLead(id, data, options);
                },
            });
        }
        mockDate("2026-02-04T10:42:01Z");
        let foregroundSavedAt;
        const saveForeground = async () => {
            foregroundSavedAt = Date.now();
            expect(await store.saveLead(lead, snapshot(lead, foreground), { accessVersion })).toBe(
                true
            );
        };
        onRpc("/web/dataset/call_kw/crm.lead/web_read", async (request) => {
            const { id, params } = await request.json();
            const fields = Object.keys(params.kwargs.specification);
            if (fields.length === 1 && fields[0] === "phone") {
                expect.step("phone checked separately");
                mockDate("2026-02-04T10:42:03Z");
                return outcome === "empty result"
                    ? []
                    : chatterRpcError(id, "odoo.exceptions.AccessError", "Phone denied");
            }
            if (fields.includes("phone")) {
                return chatterRpcError(id, "odoo.exceptions.AccessError", "Field read denied");
            }
            if (fields[0] === "name" && outcome !== "older denial") {
                mockDate("2026-02-04T10:42:02Z");
                await saveForeground();
            }
            if (fields[0] === "email_from") {
                if (outcome === "older denial") {
                    mockDate("2026-02-04T10:42:04Z");
                    await saveForeground();
                } else if (outcome === "interrupted") {
                    crm.state.transportLoss++;
                } else if (outcome === "changed version") {
                    expect(
                        await otherStore.clearReadData({ nextAccessVersion: "new access version" })
                    ).toBe(true);
                }
            }
            return [
                {
                    id: lead,
                    ...Object.fromEntries(fields.map((name) => [name, "Older background value"])),
                },
            ];
        });
        const blocked = outcome === "unavailable write";
        expect(
            await crm.refreshLeadBatch(scope, [lead], checked, () => crm.isCurrent(generation))
        ).toBe(!blocked && outcome !== "interrupted" && outcome !== "changed version");
        expect.verifySteps(["phone checked separately"]);
        const removed = outcome === "denied" || outcome === "other company scope";
        const expected = { ...foreground };
        if (removed) {
            delete expected.phone;
            await waitUntil(() => notices.length);
            expect(await store.saveLead(lead, snapshot(lead, foreground), { accessVersion })).toBe(
                false
            );
            expect(checked.accessVersion).not.toBe(accessVersion);
        } else {
            expect(checked.accessVersion).toBe(accessVersion);
        }
        if (blocked) {
            await waitUntil(() => notices.length);
            expect(crm.state.savedScopeBlocked).toBe(true);
            crm.state.crmLost = true;
            expect(await crm.readSaved("getLead", [lead])).toBe(undefined);
        } else {
            expect(crm.state.savedScopeBlocked).toBe(false);
        }
        expect(viewport).toEqual(removed ? [selected ? [lead] : []] : blocked ? [undefined] : []);
        expect(notices).toEqual(
            removed ? [crm.owner.epoch] : blocked ? [`blocked:${crm.owner.epoch}`] : []
        );
        expect(await store.getLead(lead)).toEqual({
            data: snapshot(lead, expected),
            savedAt: foregroundSavedAt,
        });
        expect(await store.getLead(other)).toMatchObject({ data: otherLead });
        if (!selected) {
            expect(await activeStore.getLead(lead)).toMatchObject({
                data: snapshot(lead, foreground),
            });
        }
        expect(crm.isLeadRevoked(lead)).toBe(false);
    });
}

test("A partial history update does not prove stale chatter is gone", async () => {
    const { lead, other, crm, store } = await setupChatter();
    const peer = new browser.BroadcastChannel(crm.readInvalidationChannel.name);
    after(() => peer.close());
    const notices = [];
    peer.addEventListener("message", ({ data }) => notices.push(data));
    await store.saveLead(other, {
        specification: { name: {} },
        records: [{ id: other, name: "Other lead" }],
    });
    await store.saveHistory(lead, {
        fields: { defaultSubject: { values: { defaultSubject: "Old subject" } } },
    });
    captureReply([], async () => {
        await store.saveHistory(lead, { fields: { followers: { values: { followersCount: 2 } } } });
        await store.invalidateLeads([other]);
        return { [THREAD]: [threadRow(lead, { defaultSubject: "Current subject" })] };
    });
    const { version } = await store.getAccessVersion();
    const generation = crm.generation;
    const isCurrent = () => crm.isCurrent(generation);
    const scope = { store, selected: true, context: user.context };
    expect(await crm.refreshLeadBatch(scope, [lead], { accessVersion: version }, isCurrent)).toBe(
        false
    );
    expect(crm.ownerActive).toBe(true);
    expect(crm.state.savedScopeBlocked).toBe(true);
    expect(await store.getHistoryMetadata(lead)).toMatchObject({
        fields: { followers: { value: { values: { followersCount: 2 } } } },
    });
    crm.state.crmLost = true;
    expect(await crm.readSaved("getHistoryMetadata", [lead])).toBe(undefined);
    await waitUntil(() => notices.length);
    expect(notices).toEqual([`blocked:${crm.owner.epoch}`]);
});

test.config({ timeout: 15_000 });
test("Reconnect and recut keep the authorized lead after a Contact read is denied", async () => {
    const { lead, crm, store, mail, captures } = await setupChatter();
    mockChatterReadiness();
    await startNoteSender(crm, { useServiceReadiness: true });
    let cut = false;
    let contactDenied = false;
    let refresh;
    const requested = [];
    patchWithCleanup(crm, {
        refreshSavedLeads(...args) {
            return (refresh = super.refreshSavedLeads(...args));
        },
    });
    onRpc("/web/webclient/version_info", () => (cut ? new Response("", { status: 502 }) : {}));
    onRpc("/mail/store", async (request) => {
        const { id, params } = await request.json();
        const chatter = params.fetch_params.filter(
            (entry) => Array.isArray(entry) && entry[1]?.thread_id === lead
        );
        if (!chatter.length) {
            return;
        }
        const fields = chatter.flatMap(([, params]) => params.request_list ?? []);
        if (contactDenied && fields.includes("suggestedRecipients")) {
            requested.push(params.context?.active_test === false ? "saved thread" : "open thread");
            return chatterRpcError(id, "odoo.exceptions.AccessError", "Contact read denied");
        }
        return {
            [THREAD]: [
                threadRow(lead, {
                    ...(fields.includes("activities") && { activities: [11] }),
                    ...(fields.includes("suggestedRecipients") && {
                        suggestedRecipients: [{ name: "Old Contact" }],
                    }),
                }),
            ],
            [ACTIVITY]: [activity(11, lead, "Call Harbor")],
            [MESSAGE]: [message(40, lead, "Authorized note")],
            DataResponse: chatter
                .filter(([name]) => name === MESSAGES_ROUTE)
                .map(([, , id]) => ({ id, _resolve: true, messages: [40] })),
        };
    });
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Message-body", { text: "Authorized note" });
    await Promise.all(captures);
    expect((await store.getHistoryMetadata(lead)).fields.suggestedRecipients.value.values).toEqual({
        suggestedRecipients: [{ name: "Old Contact" }],
    });
    expect(
        await store.saveLead(lead, {
            specification: { name: {} },
            records: [{ id: lead, name: "Harbor" }],
        })
    ).toBe(true);

    cut = true;
    await crm.offline.checkConnection();
    await contains(".o_crm_offline_history_age");
    contactDenied = true;
    cut = false;
    await crm.offline.checkConnection();
    expect(await crm.offline.revalidateKeyed("crm")).not.toBe(null);
    await refresh;
    await contains(".o-mail-Message-body", { text: "Authorized note", count: 1 });
    await contains(".o-mail-Activity", { text: "Call Harbor" });
    expect(requested).toInclude("open thread");
    expect(requested).toInclude("saved thread");
    expect(".modal, .o_crm_offline_history_age").toHaveCount(0);
    expect(crm.isLeadRevoked(lead)).toBe(false);
    expect((await store.getLead(lead)).data.records).toEqual([{ id: lead, name: "Harbor" }]);
    expect(
        (await store.getHistoryMetadata(lead)).fields.suggestedRecipients?.value.values
            .suggestedRecipients ?? []
    ).toEqual([]);
    expect(mail[THREAD].get({ model: LEAD, id: lead }).suggestedRecipients).toEqual([]);

    cut = true;
    await crm.offline.checkConnection();
    await contains(".o_crm_offline_history_age");
    await contains(".o-mail-Message-body", { text: "Authorized note", count: 1 });
    expect(mail[THREAD].get({ model: LEAD, id: lead }).suggestedRecipients).toEqual([]);
});

async function checkReplayedNoteAfterScopeRevalidation(refreshAfterForeground) {
    const { lead, crm, store, mail, captures } = await setupChatter();
    const readinessChecks = mockChatterReadiness();
    let cut = false;
    onRpc("/web/webclient/version_info", () => (cut ? new Response("", { status: 502 }) : {}));
    onRpc(NOTE_ROUTE, () => expect.step("Unexpected unguarded note post"));
    const attempts = await startNoteSender(crm, { useServiceReadiness: true });
    const saved = message(30, lead, "Saved before the outage");
    const posted = message(80, lead, "Replayed note");
    const leadThread = threadRow(lead);
    expect(
        await store.saveHistory(lead, {
            ...captureChatterMetadata({ [THREAD]: [leadThread] }, lead, []),
            window: { limit: 30, messages: [{ ...saved, related: {} }] },
        })
    ).toBe(true);

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    let committed = false;
    const aroundFetches = [];
    captureReply([], async (chatter, { context }) => {
        if (cut) {
            return new Response("", { status: 502 });
        }
        const windows = chatter.filter(([name]) => name === MESSAGES_ROUTE);
        const around = windows.filter(([, { fetch_params }]) => fetch_params.around);
        if (
            committed &&
            windows.length &&
            !around.length &&
            context?.active_test !== false &&
            readinessChecks() === 3 &&
            !crm.state.checking &&
            !crm.state.awaitingScope
        ) {
            entered.resolve(windows.map(([, { fetch_params }]) => fetch_params));
            await release.promise;
        }
        aroundFetches.push(...around.map(([, { fetch_params }]) => fetch_params));
        return {
            [THREAD]: [leadThread],
            [MESSAGE]: [
                ...(around.length ? [posted] : []),
                ...(around.length < windows.length ? [saved] : []),
            ],
            DataResponse: windows.map(([, { fetch_params }, id]) => ({
                id,
                _resolve: true,
                messages: [fetch_params.around ? posted.id : saved.id],
            })),
        };
    });
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Message-body", { text: saved.body[1] });
    cut = true;
    await crm.offline.checkConnection();
    await contains(".o_crm_offline_history_age");
    await mail.doMessagePost(noteParams(lead, posted.body[1]));
    await contains(".o_crm_offline_note_status", { text: "Waiting to send" });
    const entries = await crm.offline.keyedEntries("crm");
    expect(entries).toHaveLength(1);
    const [entry] = entries;
    expect(entry.state).toBe("pending");
    expect(attempts).toEqual([]);

    let savedLeadRefresh;
    const openHistoryRefresh = Promise.withResolvers();
    const allowPostReplayRefresh = Promise.withResolvers();
    const recoveredSavedLeadRefresh = Promise.withResolvers();
    after(openHistoryRefresh.resolve);
    after(allowPostReplayRefresh.resolve);
    after(recoveredSavedLeadRefresh.resolve);
    patchWithCleanup(crm, {
        refreshSavedLeads(checked, priority, generation, isCurrent) {
            savedLeadRefresh = super.refreshSavedLeads(checked, priority, generation, isCurrent);
            if (readinessChecks() === 3) {
                recoveredSavedLeadRefresh.resolve(
                    refreshAfterForeground
                        ? savedLeadRefresh.then(
                              (refreshed) =>
                                  refreshed &&
                                  allowPostReplayRefresh.promise.then(() =>
                                      super.refreshSavedLeads(checked, priority, generation)
                                  )
                          )
                        : savedLeadRefresh
                );
            }
            return savedLeadRefresh;
        },
        onKeyedRetired(retired) {
            if (retired.key === entry.key) {
                this.onCrmResponse({ error: new ConnectionLostError("/mail/store") });
            }
            return super.onKeyedRetired(retired);
        },
    });
    patchWithCleanup(Chatter.prototype, {
        replaceCrmHistory(request, options) {
            const refresh = super.replaceCrmHistory(request, options);
            if (request.id === lead && !options?.saved && readinessChecks() === 2) {
                openHistoryRefresh.resolve(refresh);
            }
            return refresh;
        },
    });
    // A successful reconnect read would resend a still-open note.
    await browser.navigator.locks.request("offline-keyed-send", async () => {
        cut = false;
        await crm.offline.checkConnection();
        expect(await crm.offline.revalidateKeyed("crm")).not.toBe(null);
        await Promise.all([savedLeadRefresh, openHistoryRefresh.promise]);
    });
    const attempt = await waitUntil(() => attempts[0]);
    const settlementGeneration = crm.generation;
    expect(readinessChecks()).toBe(2);
    expect(attempt.params.offline.op).toBe(entry.key);
    expect(crm.offline.isOffline()).toBe(false);
    expect(crm.isDegraded()).toBe(false);
    expect(crm.state.checking).toBe(false);
    expect(crm.state.awaitingScope).toBe(false);
    committed = true;
    attempt.reply({
        offline_applied: {
            key: entry.key,
            res_ids: { [MESSAGE]: [posted.id] },
            withheld: false,
        },
    });

    await waitUntil(() => !crm.getEntries().length);
    expect(await crm.offline.keyedEntries("crm")).toEqual([]);
    expect(crm.isDegraded()).toBe(true);
    expect(aroundFetches).toEqual([]);
    expect(await getService("orm").read(LEAD, [lead], ["name"])).toEqual([
        { id: lead, name: "Harbor" },
    ]);
    const windows = await entered.promise;
    expect(crm.isDegraded()).toBe(false);
    expect(windows.some(({ after, around, before }) => !after && !around && !before)).toBe(true);
    await contains("[role=status]", { text: "Checking access and refreshing history…" });
    expect(".o-mail-Message-body, .o_crm_offline_history_age").toHaveCount(0);
    if (!refreshAfterForeground) {
        await recoveredSavedLeadRefresh.promise;
    }
    expect(aroundFetches).toEqual([]);
    release.resolve();
    await contains(".o-mail-Message[data-persistent] .o-mail-Message-body", {
        text: posted.body[1],
        count: 1,
    });
    await contains(".o-mail-Message-body", { text: posted.body[1], count: 1 });
    const thread = mail[THREAD].get({ model: LEAD, id: lead });
    expect(thread.persistentMessages.filter(({ id }) => id === posted.id)).toHaveLength(1);
    expect(thread.transientMessages).toHaveLength(0);
    expect(".o_crm_offline_note_status").toHaveCount(0);
    await Promise.all(captures);
    allowPostReplayRefresh.resolve();
    await recoveredSavedLeadRefresh.promise;
    expect(aroundFetches).toEqual([{ around: posted.id, limit: 2 }]);
    expect(crm.generation).toBeGreaterThan(settlementGeneration);
    expect(readinessChecks()).toBe(3);
    expect(await crm.offline.keyedEntries("crm")).toEqual([]);
    expect(attempts).toHaveLength(1);
    expect.verifySteps([]);
}

for (const refreshAfterForeground of [false, true]) {
    const title = "Show the replayed note when CRM traffic recovers after scope revalidation";
    test.config({ timeout: 15_000 });
    test(refreshAfterForeground ? `${title} with a later background refresh` : title, () =>
        checkReplayedNoteAfterScopeRevalidation(refreshAfterForeground)
    );
}

test("Share the queue projection when showing pending notes for the open lead", async () => {
    const { lead, other, crm, mail } = await setupChatter();
    mountReply([], lead);
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    const thread = await waitUntil(() => {
        const current = mail[THREAD].get({ model: LEAD, id: lead });
        return crm.canReadNoteThread(current) && current;
    });

    const { offline } = crm;
    await crm.refreshEntries(offline.keyedRevision());
    const note = (leadId, text) => ({
        key: `note-${leadId}`,
        state: "pending",
        value: crmOfflineOperations.prepare({
            kind: "message_post",
            params: noteParams(leadId, `<p>${text}</p>`),
            noteText: text,
        }),
    });
    const entry = note(lead, "Pending Harbor note");
    mockQueueProjection(crm, [entry, note(other, "Pending Hill note")]);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    const projections = [];
    const reads = [];
    patchWithCleanup(offline, {
        async keyedProjection(...args) {
            projections.push(offline.keyedRevision());
            const projection = await super.keyedProjection(...args);
            entered.resolve();
            await release.promise;
            return projection;
        },
        keyedEntries(name, options) {
            if (name === "crm") {
                reads.push(options?.keys);
            }
            return super.keyedEntries(...arguments);
        },
    });

    const revision = offline.keyedRevision() + 1;
    offline.keyedRevision.set(revision);
    await entered.promise;
    await advanceFrame();
    expect(crm.state.queueRevision).not.toBe(revision);
    expect(projections).toEqual([revision]);
    expect(reads).toEqual([]);
    expect(".o_crm_offline_note_status").toHaveCount(0);

    release.resolve();
    await contains(".o_crm_offline_note_status", { text: "Waiting to send", count: 1 });
    expect(".o-mail-Message-body").toHaveText("Pending Harbor note");
    expect(projections).toEqual([revision]);
    expect(reads).toEqual([[entry.key]]);

    crm.state.awaitingScope = true;
    await contains(".o_crm_offline_note_status", { count: 0 });
    expect(thread.transientMessages).toHaveLength(0);
});

test("Keep the first healthy CRM Composer note out of backlog before and after its reply", async () => {
    const { lead, crm, mail } = await setupChatter();
    mountReply([], lead);
    patchWithCleanup(emojiLoader, {
        get loaded() {
            return true;
        },
    });
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Chatter-logNote:not([disabled])");
    await Promise.all([mail.isReadyPromise, mail.messagingMenu.initializeCountersFetcher.fetch()]);
    await waitUntil(() => mail[THREAD].get({ model: LEAD, id: lead })?.isLoaded);
    const attempts = await startNoteSender(crm);
    await click(".o-mail-Chatter-logNote");
    await insertText("textarea.o-mail-Composer-input", "Healthy first note");
    await click(".o-mail-Composer-send:not([disabled])");
    const first = await waitUntil(() => attempts[0]);
    const key = first.params.offline.op;
    await waitUntil(() => crm.getStatus().sending?.key === key);
    expect(crm.getStatus().sending).toEqual({ key, current: 1, total: 1 });
    expect(await crm.offline.keyedEntries("crm", { keys: [key] })).toMatchObject([
        { key, state: "pending" },
    ]);
    expect(crm.offline.isKeyedFirstAttempt(key)).toBe(true);
    expect(".o_crm_offline_note_status").toHaveCount(0);
    first.reply({
        store_data: { [MESSAGE]: [message(80, lead, "Healthy first note")] },
        message_id: 80,
    });
    await contains(".o-mail-Message[data-persistent] .o-mail-Message-body", {
        text: "Healthy first note",
        count: 1,
    });
    await waitUntil(() => !crm.getEntries().length);
    expect(crm.getStatus().pending).toBe(0);
    expect(crm.getEntries()).toEqual([]);
    expect(".o_crm_offline_note_status").toHaveCount(0);
    expect(attempts).toHaveLength(1);
});

test("Restore a refused note only on its readable thread without identifying that lead in Review", async () => {
    const { lead, other, crm, mail } = await setupChatter();
    const noteText = "Unsent <em>note</em> & saved\nSecond line";
    const body = "<p>Unsent &lt;em&gt;note&lt;/em&gt; &amp; saved<br>Second line</p>";
    const journal = await getOfflineJournal();
    await prepareQueueKey("42".repeat(32));
    const owner = await journal.getActiveOwner();
    const { key } = await journal.intake(
        owner,
        {
            value: {
                ...crmOfflineOperations.prepare({
                    kind: "message_post",
                    params: noteParams(lead, body),
                    noteText,
                }),
                name: "crm",
                intake: "offline",
            },
        },
        { assured: true, project: crmOfflineOperations.project }
    );
    async function refreshProjection() {
        const revision = crm.offline.keyedRevision() + 1;
        crm.offline.keyedRevision.set(revision);
        await crm.refreshEntries(revision);
    }
    await refreshProjection();

    let readable = true;
    const historyRequests = [];
    captureReply(historyRequests, (chatter) => ({
        [THREAD]: chatter
            .filter(([name]) => name === THREAD)
            .map(([, { thread_id }]) =>
                threadRow(thread_id, {
                    hasReadAccess: thread_id !== lead || readable,
                })
            ),
        DataResponse: chatter
            .filter(([name]) => name === MESSAGES_ROUTE)
            .map(([, , id]) => ({ id, _resolve: true, messages: [] })),
    }));
    await openFormView(LEAD, other, { arch: CHATTER_FORM });
    await waitUntil(() => mail[THREAD].get({ model: LEAD, id: other })?.hasReadAccess);
    await contains(".o-mail-Thread");
    expect(".o_crm_offline_note_status").toHaveCount(0);
    expect(mail[THREAD].get({ model: LEAD, id: other }).transientMessages).toHaveLength(0);
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o_crm_offline_note_status", { text: "Waiting to send", count: 1 });
    const beforeRefusal = historyRequests.length;
    expect(await journal.settle(owner, key, { state: "rejected", reason: "refused" })).toBe(true);
    await refreshProjection();
    await contains(".o_crm_offline_note_status", { text: "Not sent", count: 1 });
    expect(historyRequests).toHaveLength(beforeRefusal);
    const [summary] = crm.getEntries();
    expect(summary).toMatchObject({ key, action: "note", state: "rejected" });
    expect(summary.leadId).toBe(undefined);
    expect(summary.input).toBe(undefined);
    const {
        entries: [review],
    } = await crm.getReviewPage();
    expect(review).toMatchObject({ key, action: "note", state: "rejected", input: { noteText } });
    expect(review.leadId).toBe(undefined);
    const thread = mail[THREAD].get({ model: LEAD, id: lead });
    expect(thread.transientMessages).toHaveLength(1);
    expect(".o-mail-Message-body").toHaveText(/Unsent <em>note<\/em> & saved\s*Second line/);
    expect(".o-mail-Message-body em").toHaveCount(0);
    expect(".o-mail-Message .btn[title^='Failed to post']").toHaveCount(0);

    await openFormView(LEAD, other, { arch: CHATTER_FORM });
    expect(thread.transientMessages).toHaveLength(0);
    crm.dropMail([lead]);
    readable = false;
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await waitUntil(() => mail[THREAD].get({ model: LEAD, id: lead })?.hasReadAccess === false);
    await advanceFrame();
    expect(".o_crm_offline_note_status").toHaveCount(0);
    expect(crm.getEntries()[0].leadId).toBe(undefined);
    expect(await crm.offline.discardKeyed("crm", key)).toBe(true);
});

test("Chatter distinguishes legacy text, authored text, and status-only journal notes", async () => {
    const { lead, crm, mail } = await setupChatter();
    const journal = await getOfflineJournal();
    await prepareQueueKey("42".repeat(32));
    const owner = await journal.getActiveOwner();
    const legacyText = "Call next week to review plans\n<Café> & &lt; later\nCheck 🙂";
    const legacyParams = noteParams(
        lead,
        '<p>Call <strong>next</strong> week to <a href="/crm/notes/123">review plans</a></p>' +
            '<!-- draft metadata --><div title="Price > cost">&lt;Café&gt; &amp; &amp;lt; later<br>Check &#x1f642;</div>'
    );
    const noteText = "Authored <em>note</em> & follow-up";
    const authoredParams = noteParams(lead, "<p>Different wire text</p>");
    async function intake(params, noteText) {
        const entry = await journal.intake(
            owner,
            {
                value: {
                    ...crmOfflineOperations.prepare({ kind: "message_post", params, noteText }),
                    name: "crm",
                    intake: "offline",
                },
            },
            { assured: true, project: crmOfflineOperations.project }
        );
        after(async () => {
            if (!(await journal.settle(owner, entry.key, { state: "retired" }))) {
                await journal.discard(owner, entry.key);
            }
        });
        return entry;
    }
    async function refreshProjection() {
        const revision = crm.offline.keyedRevision() + 1;
        crm.offline.keyedRevision.set(revision);
        await crm.refreshEntries(revision);
    }
    const { key: legacyKey } = await intake(legacyParams);
    const { key: authoredKey } = await intake(authoredParams, noteText);
    const { key: intentionallyEmptyKey } = await intake(authoredParams, "");
    const { key: textlessKey } = await intake(
        noteParams(lead, "<p>&nbsp;<br></p><!-- draft metadata -->")
    );
    await refreshProjection();
    mountReply([], lead, () => [message(80, lead, "<p><strong>Server note</strong></p>")]);
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });

    const status = ".o_crm_offline_note_status";
    const localBody = ".o-mail-Message:not([data-persistent]) .o-mail-Message-body";
    const legacyBody = `${localBody}:text(/^Call next week/)`;
    const authoredBody = `${localBody}:text(/^Authored /)`;
    await contains(status, { text: "Waiting to send", count: 4 });
    const thread = mail[THREAD].get({ model: LEAD, id: lead });
    await waitUntil(() => crm.getThreadNotes(thread).length === 4);
    const byKey = () =>
        Object.fromEntries(crm.getThreadNotes(thread).map((note) => [note.key, note]));
    expect(byKey()).toEqual({
        [legacyKey]: { key: legacyKey, state: "pending", text: legacyText },
        [authoredKey]: { key: authoredKey, state: "pending", text: noteText },
        [intentionallyEmptyKey]: { key: intentionallyEmptyKey, state: "pending", text: "" },
        [textlessKey]: { key: textlessKey, state: "pending", text: "" },
    });
    expect(localBody).toHaveCount(2);
    expect(legacyBody).toHaveCount(1);
    expect(`${legacyBody} br`).toHaveCount(2);
    expect(authoredBody).toHaveText(noteText);
    expect(`${localBody} a, ${localBody} em, ${localBody} strong`).toHaveCount(0);
    expect(".o-mail-Message[data-persistent] .o-mail-Message-body strong").toHaveText(
        "Server note"
    );

    expect(await journal.settle(owner, legacyKey, { state: "rejected", reason: "refused" })).toBe(
        true
    );
    await refreshProjection();
    await contains(status, { text: "Not sent", count: 1 });
    expect(`${status}:text("Waiting to send")`).toHaveCount(3);
    await waitUntil(() => byKey()[legacyKey]?.state === "rejected");
    expect(byKey()[legacyKey]).toEqual({ key: legacyKey, state: "rejected", text: legacyText });
    expect(localBody).toHaveCount(2);
    expect(`${legacyBody} br`).toHaveCount(2);
    expect(authoredBody).toHaveText(noteText);
    const projected = new Map(
        (await crm.getChatterEntries(lead)).map(({ key, input }) => [key, input])
    );
    expect(projected.get(legacyKey)).toEqual({ noteText: legacyText });
    expect(projected.get(intentionallyEmptyKey)).toEqual({ noteText: "" });
    expect(projected.get(textlessKey)).toBe(undefined);
    const [entry] = await crm.offline.keyedEntries("crm", { keys: [legacyKey] });
    expect(entry.value.request).toEqual({ url: "/crm/offline/message_post", params: legacyParams });
    expect(Object.hasOwn(entry.value, "noteText")).toBe(false);
});

test("A retired Lost reloads open history without reloading chatter for an ordinary edit", async () => {
    const { lead, other, crm, mail } = await setupChatter();
    const requests = [];
    const held = Promise.withResolvers();
    after(held.resolve);
    let hold = false;
    let rows = [message(80, lead, "Original note")];
    captureReply(requests, async (chatter) => {
        const snapshot = rows;
        if (hold) {
            await held.promise;
        }
        return {
            [THREAD]: [threadRow(lead)],
            [MESSAGE]: snapshot,
            DataResponse: chatter
                .filter(([name]) => name === MESSAGES_ROUTE)
                .map(([, , id]) => ({
                    id,
                    _resolve: true,
                    messages: snapshot.map(({ id }) => id),
                })),
        };
    });
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Message-body", { text: "Original note" });
    const count = requests.length;
    const context = user.context;
    const entry = (kind, params) => ({
        epoch: crm.owner.epoch,
        value: { kind, request: { params } },
    });
    crm.onWriteSettlement(entry("orm", { model: LEAD, args: [[lead]], kwargs: { context } }), {
        state: "retired",
    });
    crm.onWriteSettlement(entry("lost", { lead_ids: [other], context }), { state: "retired" });
    await advanceFrame();
    expect(requests).toHaveLength(count);
    hold = true;
    const thread = mail[THREAD].get({ model: LEAD, id: lead });
    const priorFetch = thread.fetchNewMessages();
    await waitUntil(() => requests.length > count);
    rows = [message(81, lead, "Lost closing note"), ...rows];
    crm.onWriteSettlement(entry("lost", { lead_ids: [lead], context }), { state: "retired" });
    expect(thread.status).toBe("loading");
    hold = false;
    held.resolve();
    await priorFetch;
    await contains(".o-mail-Message-body", { text: "Lost closing note", count: 1 });
    expect(".o-mail-Message-body").toHaveCount(2);
});

for (const holdScopeRead of [false, true]) {
    test(`A retired Lost reconciles the open form and chatter ${
        holdScopeRead ? "during" : "after"
    } an authorization read`, async () => {
        const { lead, crm } = await setupChatter();
        const scopeReply = Promise.withResolvers();
        after(scopeReply.resolve);
        let controller;
        const { Controller } = registry.category("views").get("crm_form");
        patchWithCleanup(Controller.prototype, {
            setup() {
                super.setup(...arguments);
                controller = this;
            },
        });
        let lost = false;
        let scopeRead = false;
        let authorizationReads = 0;
        let settlementReads = 0;
        onRpc(LEAD, "web_read", async ({ parent }) => {
            const snapshotLost = lost;
            const records = (await parent()).map((record) => ({
                ...record,
                active: !snapshotLost,
            }));
            if (scopeRead && !snapshotLost) {
                authorizationReads++;
                if (holdScopeRead) {
                    await scopeReply.promise;
                }
            }
            if (snapshotLost) {
                settlementReads++;
            }
            return records;
        });
        captureReply([], (chatter) => {
            const rows = [message(80, lead, "Original note")];
            if (lost) {
                rows.push(message(81, lead, "<p>Closing note<br>Second line</p>"));
            }
            return {
                [THREAD]: [threadRow(lead)],
                [MESSAGE]: rows,
                DataResponse: chatter
                    .filter(([name]) => name === MESSAGES_ROUTE)
                    .map(([, , id]) => ({
                        id,
                        _resolve: true,
                        messages: rows.map(({ id }) => id),
                    })),
            };
        });
        await openFormView(LEAD, lead, {
            arch: `<form js_class="crm_form">
                <header><button name="action_restore" type="object" string="Restore" invisible="active"/></header>
                <sheet><field name="name"/><field name="active" invisible="1"/></sheet>
                <chatter/>
            </form>`,
        });
        const name = '.o_field_widget[name="name"] input';
        const restore = 'button[name="action_restore"]';
        const closingNote = ".o-mail-Message-body:has(br)";
        await contains(".o-mail-Message-body", { text: "Original note" });
        await controller.model.load();
        await contains(".o-mail-Message-body", { text: "Original note" });
        const form = document.querySelector(".o_form_view");
        const root = controller.model.root;
        await containsWeb(name).edit("Unsaved Harbor");
        expect(restore).toHaveCount(0);

        crm.beginRevalidation();
        await contains(".o-mail-Chatter", { count: 0 });
        Object.assign(crm.state, { savedScopeBlocked: false, savedCompanyScopeChecked: true });
        scopeRead = true;
        crm.finishRevalidation();
        await waitUntil(() => authorizationReads === 1, {
            message: "The mounted form must start its authorization read",
        });
        if (!holdScopeRead) {
            await contains(".o-mail-Message-body", { text: "Original note" });
        }
        const beforeSettlement = document.querySelector(".o-mail-Chatter");
        expect(Boolean(beforeSettlement)).toBe(!holdScopeRead);

        lost = true;
        crm.onWriteSettlement(
            {
                epoch: crm.owner.epoch,
                value: {
                    kind: "lost",
                    request: { params: { lead_ids: [lead], context: user.context } },
                },
            },
            { state: "retired" }
        );
        if (holdScopeRead) {
            expect(".o-mail-Chatter").toHaveCount(0);
            scopeReply.resolve();
        }
        await contains(restore);
        await contains(closingNote, { count: 1 });
        expect(closingNote).toHaveText("Closing note\nSecond line");
        expect(name).toHaveValue("Unsaved Harbor");
        expect(settlementReads).toBe(1);
        expect(document.querySelector(".o_form_view")).toBe(form);
        expect(controller.model.root).toBe(root);
    });
}

for (const readable of [true, false]) {
    test(`A refused note checks read access again (${
        readable ? "readable" : "unreadable"
    })`, async () => {
        const { lead, crm, mail, store } = await setupChatter();
        const requests = [];
        const publish = mockQueueProjection(crm);
        let afterRefusal = false;
        captureReply(requests, (chatter) => ({
            [THREAD]: chatter
                .filter(([name]) => name === THREAD)
                .map(() => threadRow(lead, { hasReadAccess: !afterRefusal || readable })),
            DataResponse: chatter
                .filter(([name]) => name === MESSAGES_ROUTE)
                .map(([, , id]) => ({ id, _resolve: true, messages: [] })),
        }));
        await openFormView(LEAD, lead, { arch: CHATTER_FORM });
        const thread = await waitUntil(
            () =>
                mail[THREAD].get({ model: LEAD, id: lead })?.hasReadAccess &&
                mail[THREAD].get({ model: LEAD, id: lead })
        );
        const entry = {
            key: "note-refusal",
            epoch: crm.owner.epoch,
            state: "rejected",
            reason: "lead_unavailable",
            value: crmOfflineOperations.prepare({
                kind: "message_post",
                params: { ...noteParams(lead, "Own text"), context: user.context },
                noteText: "Own text",
            }),
        };
        await publish([entry]);
        afterRefusal = true;
        crm.onWriteSettlement(entry, { state: "rejected", reason: "lead_unavailable" });
        expect(thread.exists()).toBe(false);
        await waitUntil(() =>
            requests.some(
                ([name, params]) =>
                    name === THREAD &&
                    params.request_list.length === 1 &&
                    params.request_list[0] === "defaultSubject"
            )
        );
        if (readable) {
            await waitUntil(() => !crm.isLeadRevoked(lead));
        }
        await openFormView(LEAD, lead, { arch: CHATTER_FORM });
        if (readable) {
            await contains(".o_crm_offline_note_status", { text: "Not sent", count: 1 });
            expect(".o-mail-Message-body").toHaveText("Own text");
        } else {
            await contains("[role=status]", { text: "This lead is no longer available to you." });
            expect(".o_crm_offline_note_status").toHaveCount(0);
            expect(await store.getHistory(lead)).toBe(undefined);
        }
        expect(crm.getEntries()[0].leadId).toBe(undefined);
    });
}

test("A cut paints the saved message page before held activity metadata", async () => {
    const { lead, crm, captures } = await setupChatter();
    mountReply(
        [],
        lead,
        () => [message(80, lead, "Recent note")],
        () => [activity(81, lead, "Call back")]
    );
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Message-body", { text: "Recent note" });
    await Promise.all(captures);
    const metadata = Promise.withResolvers();
    after(metadata.resolve);
    const reads = [];
    patchWithCleanup(crm, {
        async readSaved(method, ...args) {
            if (["getHistoryPage", "getHistoryMetadata"].includes(method)) {
                reads.push(method);
            }
            if (method === "getHistoryMetadata") {
                await metadata.promise;
            }
            return super.readSaved(method, ...args);
        },
    });
    onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }));
    await crm.offline.checkConnection();
    await contains(".o_crm_offline_history_age");
    await contains(".o-mail-Message-body", { text: "Recent note" });
    expect(".o-mail-Activity").toHaveCount(0);
    expect(reads).toEqual(["getHistoryPage", "getHistoryMetadata"]);

    metadata.resolve();
    await contains(".o-mail-Activity", { text: "Call back" });
    await contains(".o_crm_offline_activity_age");
    expect(reads).toEqual(["getHistoryPage", "getHistoryMetadata"]);
});

test.tags("mobile");
test("A cut on a mounted phone lead restores older saved notes at idle", async () => {
    const { lead, crm, mail, captures } = await setupChatter();
    const rows = [85, 84, 83, 82, 81, 80].map((id) => message(id, lead, `Note ${id}`));
    mountReply([], lead, () => rows);
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Message-body", { text: "Note 80" });
    await Promise.all(captures);
    const thread = mail[THREAD].get({ id: lead, model: LEAD });
    thread.scrollTop = "bottom";
    patchWithCleanup(crm, { isPhoneOrApp: () => true });
    const idle = [];
    patchWithCleanup(browser, { requestIdleCallback: (callback) => idle.push(callback) });

    onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }));
    await crm.offline.checkConnection();
    await contains(".o_crm_offline_history_age");
    await contains(".o-mail-Message-body", { text: "Note 85" });
    expect(thread.persistentMessages.map(({ id }) => id)).toEqual([83, 84, 85]);
    expect(".o-mail-Message-body").not.toHaveText(/Note 80/);

    for (const resume of idle.splice(0)) {
        resume();
    }
    await contains(".o-mail-Message-body", { text: "Note 80" });
    expect(thread.persistentMessages.map(({ id }) => id)).toEqual([80, 81, 82, 83, 84, 85]);
});

test("Restore the saved activity list and its thread metadata in one Mail update", async () => {
    const { lead, crm, mail, captures } = await setupChatter();
    mountReply(
        [],
        lead,
        () => [message(80, lead, "Recent note")],
        () => [activity(81, lead, "Call back")]
    );
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Activity", { text: "Call back" });
    await Promise.all(captures);
    const depths = [];
    patchWithCleanup(mail[THREAD], {
        insert(data) {
            if (data.model === LEAD && data.id === lead && data.activities?.includes(81)) {
                depths.push(mail._.UPDATE);
            }
            return super.insert(...arguments);
        },
    });
    onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }));
    await crm.offline.checkConnection();
    await contains(".o_crm_offline_activity_age");
    expect(depths.length).toBeGreaterThan(0);
    expect(depths.every((depth) => depth > 0)).toBe(true);
    await contains(".o-mail-Activity", { text: "Call back" });
});

test("A fresh phone form keeps an independently read note when attached files cannot be read", async () => {
    const { lead, crm, mail } = await setupChatter();
    patchWithCleanup(crm, { isPhoneOrApp: () => true, canCapture: () => true });
    const metadata = Promise.withResolvers();
    after(metadata.resolve);
    onRpc("/mail/store", async (request) => {
        const { id, params } = await request.json();
        const chatter = params.fetch_params.filter(
            (item) => Array.isArray(item) && item[1]?.thread_id === lead
        );
        if (!chatter.length) {
            return;
        }
        if (chatter.some(([name]) => name === THREAD)) {
            await metadata.promise;
            return chatterRpcError(id, "odoo.exceptions.AccessError", "Attachment read details");
        }
        const [[, , responseId]] = chatter;
        return {
            [MESSAGE]: [
                message(85, lead, "Independently authorized note"),
                { ...message(84, lead, "Note with unreadable file"), attachment_ids: [83] },
            ],
            "ir.attachment": [{ id: 83, name: "Unreadable file.txt", mimetype: "text/plain" }],
            DataResponse: [{ id: responseId, _resolve: true, messages: [85, 84] }],
        };
    });
    await openFormView(LEAD, lead, {
        arch: CHATTER_FORM.replace("<form>", '<form js_class="crm_form">'),
    });
    await contains(".o-mail-Message-body", { text: "Independently authorized note" });
    expect(".o-mail-Message .o-mail-AttachmentList").toHaveCount(0);
    expect(mail["ir.attachment"].get(83)?.name).toBe(undefined);
    metadata.resolve();
    await contains(".o-mail-Chatter [role=status]", {
        text: "Activities and other history details are unavailable.",
    });
    await contains('.o_field_widget[name="name"] input:not([readonly])', { value: "Harbor" });
    expect(".o-mail-Message-body").toHaveText("Independently authorized note");
    expect(".o-mail-Chatter").not.toHaveText(
        /Unreadable file|Attachment read details|Checking access/i
    );
    expect(".o-mail-Message .o-mail-AttachmentList, .modal").toHaveCount(0);
});

test("A phone lead requests its first notes while the form read is held and loads older notes at idle", async () => {
    const { lead, crm, mail } = await setupChatter();
    patchWithCleanup(crm, { isPhoneOrApp: () => true, canCapture: () => true });
    const detail = Promise.withResolvers();
    const metadata = Promise.withResolvers();
    after(detail.resolve);
    after(metadata.resolve);
    onRpc(LEAD, "web_read", async ({ parent }) => {
        await detail.promise;
        return parent();
    });
    const pages = [];
    const idle = [];
    patchWithCleanup(browser, {
        requestIdleCallback: (callback) => idle.push(callback),
    });
    const notes = [85, 84, 83, 82, 81, 80].map((id) => message(id, lead, `Note ${id}`));
    captureReply([], async (requests) => {
        if (requests[0][0] === THREAD) {
            await metadata.promise;
            return { [THREAD]: [threadRow(lead)] };
        }
        const [[, { fetch_params: params }, id]] = requests;
        pages.push(params);
        const messages = notes
            .filter((row) => !params.before || row.id < params.before)
            .slice(0, params.limit);
        return {
            [MESSAGE]: messages,
            DataResponse: [{ id, _resolve: true, messages: messageIds({ messages }) }],
        };
    });
    const open = openFormView(LEAD, lead, {
        arch: CHATTER_FORM.replace("<form>", '<form js_class="crm_form">'),
    });
    await waitUntil(() => pages.length === 1);
    expect(pages).toMatchObject([{ limit: 3 }]);
    expect(mail[MESSAGE].get(85)).toBe(undefined);
    detail.resolve();
    await open;
    await contains(".o-mail-Message-body", { text: "Note 85" });
    await advanceFrame();
    expect(pages).toEqual([{ limit: 3 }]);
    expect(".o-mail-Message-body").toHaveCount(3);
    expect(idle).toHaveLength(1);
    idle.shift()();
    await contains(".o-mail-Message-body", { text: "Note 80" });
    expect(pages).toEqual([{ limit: 3 }, { before: 83, limit: 27 }]);
    expect(".o-mail-Message-body").toHaveCount(6);
    expect(".o_crm_offline_history_age").toHaveCount(0);
    metadata.resolve();
});

for (const retired of [false, true]) {
    test(`A failed phone opening continuation ${
        retired ? "does not affect the next lead" : "allows native Load More"
    }`, async () => {
        const { lead, other, crm, mail } = await setupChatter();
        patchWithCleanup(crm, { isPhoneOrApp: () => true, canCapture: () => true });
        const continuation = Promise.withResolvers();
        const continued = Promise.withResolvers();
        after(continuation.resolve);
        let holdMetadataBatch = true;
        const sendBatch = mail._fetchStoreDataDebounced.bind(mail);
        patchWithCleanup(mail, {
            _fetchStoreDataDebounced() {
                if (
                    holdMetadataBatch &&
                    this.fetchParams.some(
                        ([name, params]) => name === THREAD && params.thread_id === lead
                    )
                ) {
                    return;
                }
                return sendBatch();
            },
        });
        patchWithCleanup(Chatter.prototype, {
            async finishCrmOpeningPage() {
                holdMetadataBatch = false;
                try {
                    const finishing = super.finishCrmOpeningPage(...arguments);
                    mail._fetchStoreDataDebounced();
                    return await finishing;
                } finally {
                    continued.resolve();
                }
            },
        });
        const pages = [];
        let continuationBatch;
        const summary = "Call Harbor about the offer";
        const notes = [85, 84, 83, 82, 81, 80].map((id) => message(id, lead, `Note ${id}`));
        onRpc("/mail/store", async (request) => {
            const { id, params } = await request.json();
            const chatter = params.fetch_params.filter(
                ([, fields]) => fields?.thread_model === LEAD
            );
            if (!chatter.length) {
                return;
            }
            const response = { [THREAD]: [], [MESSAGE]: [], [ACTIVITY]: [], DataResponse: [] };
            for (const [name, fields, responseId] of chatter) {
                const sameLead = fields.thread_id === lead;
                if (name === THREAD) {
                    response[THREAD].push(
                        threadRow(fields.thread_id, {
                            activities: sameLead ? [11] : [],
                        })
                    );
                    if (sameLead) {
                        response[ACTIVITY].push(activity(11, lead, summary));
                    }
                } else if (name === MESSAGES_ROUTE) {
                    const { before, limit } = fields.fetch_params;
                    if (sameLead) {
                        pages.push(fields.fetch_params);
                        if (before && pages.length <= 3) {
                            continuationBatch ??= params.fetch_params.map((entry) =>
                                Array.isArray(entry) ? entry[0] : entry
                            );
                            await continuation.promise;
                            return chatterRpcError(
                                id,
                                "odoo.exceptions.UserError",
                                "Technical continuation details"
                            );
                        }
                    }
                    const messages = sameLead
                        ? notes.filter((row) => !before || row.id < before).slice(0, limit)
                        : [message(70, other, "Other lead note")];
                    response[MESSAGE].push(...messages);
                    response.DataResponse.push({
                        id: responseId,
                        _resolve: true,
                        messages: messageIds({ messages }),
                    });
                }
            }
            return response;
        });
        await openFormView(LEAD, lead, {
            arch: CHATTER_FORM.replace("<form>", '<form js_class="crm_form">'),
        });
        const status = '.o-mail-Chatter [role="status"][aria-live="polite"]';
        const incomplete = "Some messages didn't load. Select Load More to try again.";
        const older = '.o-mail-Thread button:text("Load More")';
        await contains(".o-mail-Message-body", { count: 3 });
        await waitUntil(() => pages.length === 2);
        expect(continuationBatch).toEqual([MESSAGES_ROUTE]);
        await contains(".o-mail-Activity", { text: summary });
        const thread = mail[THREAD].get({ model: LEAD, id: lead });
        if (retired) {
            await openFormView(LEAD, other, { arch: CHATTER_FORM });
            await contains(".o-mail-Message-body", { text: "Other lead note" });
            crm.dropMail([lead]);
        }
        continuation.resolve();
        await continued.promise;
        if (retired) {
            expect(thread.exists()).toBe(false);
            expect(thread.crmOpeningPageFailure).toBe(undefined);
            expect(".o-mail-Message-body").toHaveText("Other lead note");
            expect(status).toHaveCount(0);
            expect(older).toHaveCount(0);
        } else {
            await contains(status, { text: incomplete });
            await contains(older);
            await advanceFrame();
            expect(".o-mail-Message-body").toHaveCount(3);
            expect(thread.hasLoadingFailed).toBe(false);
            expect(thread.hasLoadingFailedError).toBe(undefined);
            expect(pages).toEqual([{ limit: 3 }, { before: 83, limit: 27 }]);

            await clickMail(older);
            await waitUntil(
                () => pages.length === 3 && thread.status === "ready" && !thread.hasLoadingFailed
            );
            await contains(status, { text: incomplete });
            await contains(older);
            await clickMail(older);
            await contains(".o-mail-Message-body", { count: 6 });
            expect(pages.slice(2)).toEqual([
                { before: 83, limit: 30 },
                { before: 83, limit: 30 },
            ]);
            expect(queryAll(".o-mail-Message-body").map((node) => node.textContent.trim())).toEqual(
                ["Note 85", "Note 84", "Note 83", "Note 82", "Note 81", "Note 80"]
            );
            expect(status).toHaveCount(0);
            expect(older).toHaveCount(0);
        }
        expect(".o-mail-Chatter").not.toHaveText(/Technical continuation details/);
        expect(".o-mail-Thread-error, .modal").toHaveCount(0);
    });
}

for (const retire of [false, true]) {
    test(`A phone restores the first saved notes before ${
        retire ? "a scope change" : "the rest of the page"
    }`, async () => {
        const { lead, crm, mail, store } = await setupChatter();
        patchWithCleanup(crm, { isPhoneOrApp: () => true });
        const notes = [85, 84, 83, 82, 81, 80].map((id) => message(id, lead, `Note ${id}`));
        await store.saveLead(lead, {
            specification: { name: {}, display_name: {} },
            records: [{ id: lead, name: "Saved Harbor", display_name: "Saved Harbor" }],
        });
        await store.saveHistory(lead, { window: { limit: 30, messages: notes } });
        crm.state.bootOffline = true;
        const detail = Promise.withResolvers();
        after(detail.resolve);
        onRpc(LEAD, "web_read", async ({ parent }) => {
            await detail.promise;
            return parent();
        });
        const idle = [];
        patchWithCleanup(browser, {
            requestIdleCallback: (callback) => idle.push(callback),
        });
        await openFormView(LEAD, lead, {
            arch: CHATTER_FORM.replace("<form>", '<form js_class="crm_form">'),
        });
        await contains(".o-mail-Message-body", { text: "Note 85" });
        expect(".o-mail-Message-body").toHaveCount(3);
        expect(mail[MESSAGE].get(80)).toBe(undefined);
        if (retire) {
            crm.beginRevalidation();
            await contains(".o-mail-Chatter", { count: 0 });
        }
        expect(idle.length).toBeGreaterThan(0);
        for (const callback of idle.splice(0)) {
            callback();
        }
        if (retire) {
            expect(mail[MESSAGE].get(80)).toBe(undefined);
            expect(".o-mail-Message-body").toHaveCount(0);
        } else {
            await contains(".o-mail-Message-body", { text: "Note 80" });
            expect(".o-mail-Message-body").toHaveCount(6);
        }
    });
}

test("A queued offline note keeps the visible saved history without rereading it", async () => {
    const { lead, crm, mail, captures } = await setupChatter();
    const saved = message(80, lead, "Already saved");
    mountReply([], lead, () => [saved]);
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    const savedBody = ".o-mail-Message[data-persistent] .o-mail-Message-body";
    await contains(savedBody, { text: "Already saved" });
    await Promise.all([
        mail.isReadyPromise,
        mail.messagingMenu.initializeCountersFetcher.fetch(),
        ...captures,
    ]);
    const attempts = await startNoteSender(crm);
    seedIntakeReadiness(crm);
    patchWithCleanup(crm, { noteMarker: () => ({ available: "note" }) });
    let cut = true;
    onRpc("/web/webclient/version_info", () => (cut ? new Response("", { status: 502 }) : {}));
    await crm.offline.checkConnection();
    await contains(".o_crm_offline_history_age");

    const release = Promise.withResolvers();
    after(release.resolve);
    const historyReads = [];
    patchWithCleanup(crm, {
        async readSaved(method, ...args) {
            if (method === "getHistoryPage" || method === "getHistoryMetadata") {
                historyReads.push(method);
                await release.promise;
            }
            return super.readSaved(method, ...args);
        },
    });
    const thread = mail[THREAD].get({ model: LEAD, id: lead });
    const noteIds = () =>
        [thread.transientMessages, thread.messages].map(
            (messages) =>
                messages.find(({ crmOfflineNoteState }) => crmOfflineNoteState === "pending")?.id
        );
    const noteBatches = [];
    patchWithCleanup(Store.prototype, {
        MAKE_UPDATE(fn) {
            if (this._ !== mail._ || this._.UPDATE) {
                return super.MAKE_UPDATE(fn);
            }
            const before = noteIds();
            const result = super.MAKE_UPDATE(fn);
            const after = noteIds();
            if (after.some((id, index) => id !== undefined && id !== before[index])) {
                noteBatches.push(after);
            }
            return result;
        },
    });
    await click(".o-mail-Chatter-logNote:enabled");
    await insertText(".o-mail-Composer-input", "Queued without rereading history");
    await click(".o-mail-Composer-send:enabled");
    await contains(".o-mail-Composer", { count: 0 });
    expect(historyReads).toEqual([]);
    await contains(".o_crm_offline_note_status", { text: "Waiting to send", count: 1 });
    const [{ id: noteId }] = thread.transientMessages;
    expect(noteBatches).toEqual([[noteId, noteId]]);
    expect(savedBody).toHaveText("Already saved");
    expect(".o_crm_offline_history_age").toHaveCount(1);
    const entries = await crm.offline.keyedEntries("crm");
    expect(entries).toMatchObject([
        {
            state: "pending",
            value: { noteText: "Queued without rereading history" },
        },
    ]);
    expect(attempts).toEqual([]);

    release.resolve();
    cut = false;
    await crm.offline.checkConnection();
    const attempt = await waitUntil(() => attempts[0]);
    expect(attempt.params.offline.op).toBe(entries[0].key);
    attempt.reply({
        offline_applied: { key: entries[0].key, res_ids: { [MESSAGE]: [] }, withheld: true },
    });
    await waitUntil(() => !crm.getEntries().length);
    expect(await crm.offline.keyedEntries("crm")).toEqual([]);
});

test("A queued note closes the composer without reloading the CRM form", async () => {
    const { lead, crm, mail } = await setupChatter();
    const saved = message(79, lead, "Same note");
    const posted = message(80, lead, "Same note");
    const online = message(81, lead, "Online note");
    const persistentBody = ".o-mail-Message[data-persistent] .o-mail-Message-body";
    let rows = [saved];
    let reloads = 0;
    let queued = true;
    const publish = mockQueueProjection(crm);
    mountReply([], lead, () => rows);
    patchWithCleanup(Chatter.prototype, {
        reloadParentView() {
            reloads++;
            return super.reloadParentView(...arguments);
        },
    });
    installSender(crm, async (value, op) => {
        if (queued) {
            const entry = { key: "queued-note", state: "pending", time: Date.now(), value };
            op.onQueued(entry);
            return { queued: true };
        }
        rows = [online, posted, saved];
        return {
            applied: true,
            result: { store_data: { [MESSAGE]: [online] }, message_id: online.id },
        };
    });
    await openFormView(LEAD, lead, {
        arch: `<form js_class="crm_form"><sheet><field name="name"/></sheet>
            <chatter reload_on_post="True"/></form>`,
    });
    await contains(persistentBody, { text: "Same note", count: 1 });

    async function logNote(body) {
        await click(".o-mail-Chatter-logNote");
        await insertText(".o-mail-Composer-input", body);
        await click(".o-mail-Composer-send:enabled");
        await contains(".o-mail-Composer", { count: 0 });
    }

    await logNote("Same note");
    await contains(".o_crm_offline_note_status", { text: "Waiting to send", count: 1 });
    const pending = ".o-mail-Message:has(.o_crm_offline_note_status)";
    expect(`${pending} .o-mail-Message-content`).toHaveStyle({ opacity: "1" });
    expect(`${pending} .o-mail-Message-author`).toHaveStyle({ opacity: "1" });
    expect(`${pending} .o_crm_offline_note_status`).toHaveAttribute("aria-live", "polite");
    expect(persistentBody).toHaveText("Same note");
    expect(reloads).toBe(0);
    const thread = mail[THREAD].get({ model: LEAD, id: lead });
    thread._enrichMessagesWithTransient();
    thread._enrichMessagesWithTransient();
    expect(thread.messages.map(({ id }) => id)).toEqual([saved.id, thread.transientMessages[0].id]);
    await contains(".o_crm_offline_note_status", { text: "Waiting to send", count: 1 });

    rows = [posted, saved];
    await publish([]);
    crm.onKeyedRetired({
        owner: crm.owner,
        key: "queued-note",
        details: {
            leadId: lead,
            messageId: posted.id,
            companies: user.context.allowed_company_ids,
        },
    });
    await contains(persistentBody, { text: "Same note", count: 2 });
    expect(".o_crm_offline_note_status").toHaveCount(0);
    expect(reloads).toBe(0);

    queued = false;
    await logNote("Online note");
    await contains(persistentBody, { text: "Online note" });
    expect(reloads).toBe(1);
});

test("Return a safe first note refusal without offering a Mail retry", async () => {
    const { lead, other, crm, mail } = await setupChatter();
    const thread = mail[THREAD].insert(threadRow(lead));
    const otherThread = mail[THREAD].insert(threadRow(other));
    let nativeError;
    installSender(crm, (value) => {
        const entry = { key: crypto.randomUUID(), value };
        const reply = {
            code: 404,
            message: "404: Not Found",
            data: {
                name: "werkzeug.exceptions.NotFound",
                message: "404 Not Found: Internal server detail",
                arguments: [],
                context: {},
            },
        };
        expect(
            crmOfflineOperations.classify({ entry, error: makeErrorFromResponse(reply) })
        ).toEqual({ state: "pending", reason: "server_error" });
        reply.data.context.offline_refusal = { key: entry.key, code: "NotFound", replay: false };
        nativeError = makeErrorFromResponse(reply);
        const verdict = crmOfflineOperations.classify({ entry, error: nativeError });
        expect(verdict).toMatchObject({
            state: "rejected",
            reason: "lead_unavailable",
            retryable: true,
        });
        expect(verdict.businessError).toBe(nativeError);
        return Promise.resolve({
            refused: true,
            error: nativeError,
            safeMessage: crmOfflineOperations.reason(verdict.reason),
        });
    });
    onRpc(NOTE_ROUTE, () => expect.step("Unexpected mail retry"));
    const error = await mail
        .doMessagePost(noteParams(lead, "Refused note"))
        .catch((error) => error);
    expect(error).toBeInstanceOf(OfflineUnavailableError);
    expect(error.message).toBe(String(crmOfflineOperations.reason("lead_unavailable")));
    expect(error.data).toBe(undefined);
    expect(thread.messages).toHaveLength(0);
    expect(otherThread.messages).toHaveLength(0);
    expect.verifySteps([]);
});

test("Keep the local error when a note cannot enter the journal", async () => {
    const { lead, crm, mail } = await setupChatter();
    const thread = mail[THREAD].insert(threadRow(lead));
    const localError = new OfflineUnavailableError(
        "This change could not be saved on this device. It was not sent."
    );
    installSender(crm, async () => ({ refused: true, error: localError }));
    onRpc(NOTE_ROUTE, () => expect.step("Unexpected mail retry"));
    const error = await mail
        .doMessagePost(noteParams(lead, "Unsaved note"))
        .catch((error) => error);
    expect(error).toBe(localError);
    expect(thread.messages).toHaveLength(0);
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
    let verdict;
    let refused;
    installSender(crm, (value) => {
        requests.push(value.request);
        if (refused) {
            return Promise.resolve(refused);
        }
        verdict = crmOfflineOperations.classify({
            entry: { key: crypto.randomUUID(), value },
            result,
        });
        return Promise.resolve(
            verdict.state === "rejected"
                ? {
                      refused: true,
                      error: new OfflineUnavailableError(
                          crmOfflineOperations.reason(verdict.reason)
                      ),
                  }
                : { applied: true, result }
        );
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
    expect(verdict).toEqual({
        state: "rejected",
        reason: "activity_already_done",
        retryable: true,
    });
    refused = {
        refused: true,
        error: makeErrorFromResponse({
            code: 0,
            message: "Activity access detail",
            data: { name: "odoo.exceptions.AccessError" },
        }),
        safeMessage: crmOfflineOperations.reason("activity_unavailable"),
    };
    const error = await target.markAsDone().catch((error) => error);
    expect(error).toBeInstanceOf(OfflineUnavailableError);
    expect(error.message).toBe(String(refused.safeMessage));
    expect(error.data).toBe(undefined);
    expect(target.feedback).toBe("Spoke to Harbor");
    crm.state.crmLost = true;
    await expect(target.markAsDone([9])).rejects.toThrow("Needs a connection.");
    expect(requests).toHaveLength(3);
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

test("An ordinary false activity response still reloads chatter on a phone", async () => {
    const { lead, crm, mail } = await setupChatter();
    const broadcasts = observeActivityBroadcast(mail);
    const target = mail[ACTIVITY].insert(
        { ...activity(11, lead, "Call Harbor"), feedback: "Spoke to Harbor" },
        { broadcast: false }
    );
    patchWithCleanup(crm, {
        isPhoneOrApp: () => true,
        getWriteDecision: () => ({ status: "online" }),
    });
    patchWithCleanup(crm.offline, { submit: () => expect.step("Unexpected protected submit") });
    onRpc(ACTIVITY, "action_feedback", ({ args, kwargs }) => {
        expect.step("Ordinary feedback request");
        expect(args).toEqual([[target.id]]);
        expect(kwargs.attachment_ids).toEqual([9]);
        expect(kwargs.feedback).toBe("Spoke to Harbor");
        return false;
    });
    expect(await target.markAsDone([9])).toBe(undefined);
    expect.verifySteps(["Ordinary feedback request"]);
    expect(broadcasts).toEqual([{ type: "RELOAD_CHATTER", payload: { model: LEAD, id: lead } }]);
});

for (const outcome of ["retirement", "refusal", "a failed follow-up read"]) {
    test(`Project queued activity completion and reload after ${outcome}`, async () => {
        const { lead, other, crm, mail, captures } = await setupChatter();
        const refused = outcome === "refusal";
        const targetRow = activity(11, lead, "Call Harbor");
        const sameLeadRow = activity(12, lead, "Write to Harbor");
        const otherRow = activity(13, other, "Call Hill");
        let rows = [targetRow, sameLeadRow];
        const requests = [];
        mountReply(
            requests,
            lead,
            () => [],
            () => rows
        );
        await openFormView(LEAD, lead, { arch: CHATTER_FORM });
        await contains(".o-mail-Activity", { text: "Call Harbor" });
        await Promise.all(captures);
        const broadcasts = observeActivityBroadcast(mail);
        mail[ACTIVITY].insert(otherRow, { broadcast: false });
        crm.state.crmLost = true;
        crm.state.keyAvailable = true;
        seedIntakeReadiness(crm);
        patchWithCleanup(crm, { activityDoneMarker: () => ({ available: "activity_done" }) });
        const publish = mockQueueProjection(crm);
        let entry;
        patchWithCleanup(crm.offline, { getKeyedReadiness: () => ({ ready: true }) });
        const accepted = Promise.withResolvers();
        const prepared = [];
        installSender(crm, async (value, op) => {
            prepared.push(value);
            await accepted.promise;
            entry = { key: "activity-1", state: "pending", time: Date.now(), value };
            op.onQueued(entry);
            await publish([entry]);
            return { queued: true };
        });

        const before = requests.length;
        const activityRow = ".o-mail-Activity:has(:text('Call Harbor'))";
        const openDone = `${activityRow} .o-mail-Activity-markDone[data-available-offline]`;
        await contains(openDone);
        await click(openDone);
        const popover = ".o-mail-ActivityMarkAsDone";
        await insertText(`${popover} textarea`, "Spoke to Harbor");
        await click(`${popover} button[aria-label='Done']`);
        try {
            await waitUntil(() => prepared.length === 1);
            expect(activityRow).toHaveCount(1);
            expect(popover).toHaveCount(1);
        } finally {
            accepted.resolve();
        }
        await contains(".o-mail-Activity", { text: "Write to Harbor", count: 1 });
        await contains(popover, { count: 0 });
        expect(activityRow).toHaveCount(0);
        const { attachment_ids, feedback } = prepared[0].request.params.kwargs;
        expect(attachment_ids).toEqual([]);
        expect(feedback).toBe("Spoke to Harbor");
        expect(broadcasts).toEqual([]);
        expect(requests).toHaveLength(before);

        const thread = await mail[THREAD].getOrFetch({ model: LEAD, id: lead }, ["activities"]);
        expect(thread.activities.map(({ id }) => id)).toInclude(targetRow.id);
        await mail[ACTIVITY].get(targetRow.id).markAsDone();
        expect(prepared).toHaveLength(1);
        expect(activityRow).toHaveCount(0);

        crm.state.crmLost = false;
        crm.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
        await waitUntil(() => requests.slice(before).some(([name]) => name === THREAD));
        await contains(".o-mail-Activity", { text: "Write to Harbor", count: 1 });
        expect(activityRow).toHaveCount(0);

        const beforeSettlement = requests.length;
        rows = refused ? [targetRow, sameLeadRow] : [sameLeadRow];
        if (outcome === "a failed follow-up read") {
            onRpc("/mail/store", async (request) => {
                const { id, params } = await request.json();
                const metadata = params.fetch_params.find(
                    (item) =>
                        Array.isArray(item) &&
                        item[0] === THREAD &&
                        item[1].thread_id === lead &&
                        item[1].request_list.includes("activities")
                );
                if (metadata) {
                    requests.push(metadata);
                    return chatterRpcError(
                        id,
                        "odoo.exceptions.UserError",
                        "Technical read details"
                    );
                }
            });
        }
        await publish(refused ? [{ ...entry, state: "rejected", reason: "unsafe" }] : []);
        await waitUntil(() => requests.slice(beforeSettlement).some(([name]) => name === THREAD));
        await contains(activityRow, { count: refused ? 1 : 0 });
        if (outcome === "a failed follow-up read") {
            await contains(".o-mail-Chatter [role=status]", {
                text: "History is unavailable right now.",
            });
            expect(".o-mail-Thread-error, .modal").toHaveCount(0);
        }
        expect(broadcasts).toEqual([
            { type: "RELOAD_CHATTER", payload: { model: LEAD, id: lead } },
        ]);
        expect(requests.slice(beforeSettlement).filter(([name]) => name === THREAD)).toHaveLength(
            1
        );
        expect(mail[ACTIVITY].get(otherRow.id).exists()).toBe(true);
    });
}

for (const [label, dismiss] of [
    ["Close icon", '.o-mail-SearchMessageInput button[aria-label="Close button"] i'],
    ["Search Messages toggle", 'button[aria-label="Search Messages"]'],
]) {
    test(`Dismiss cut CRM chatter search with the ${label} and recover saved activities`, async () => {
        const { lead, crm, mail, captures } = await setupChatter();
        const activityRow = activity(11, lead, "Call Harbor");
        const requests = [];
        const searched = [];
        const resets = [];
        patchWithCleanup(mail, {
            async searchMessagesInThread(term) {
                searched.push(term);
                return super.searchMessagesInThread(...arguments);
            },
        });
        patchWithCleanup(Chatter.prototype, {
            closeSearch() {
                const closing =
                    crm.isDegraded() && this.state.activePanel === this.CHATTER_PANEL.SEARCH;
                super.closeSearch(...arguments);
                if (closing) {
                    resets.push(this.messageSearch.searchTerm);
                }
            },
        });
        mountReply(
            requests,
            lead,
            () => [message(40, lead, "Harbor note")],
            () => [activityRow]
        );
        await openFormView(LEAD, lead, { arch: CHATTER_FORM });
        await contains(".o-mail-Activity", { text: activityRow.summary });
        await contains(".o-mail-Message-body", { text: "Harbor note" });
        await Promise.all([
            mail.isReadyPromise,
            mail.messagingMenu.initializeCountersFetcher.fetch(),
            ...captures,
        ]);
        const search = 'button[aria-label="Search Messages"]';
        const searchPanel = ".o-mail-SearchMessageInput";
        await click(search);
        await insertText(`${searchPanel} input`, "Harbor");
        await waitUntil(() =>
            requests.some(([, { fetch_params }]) => fetch_params?.search_term === "Harbor")
        );
        await contains(".o-mail-SearchMessageResult");
        expect(".o-mail-Activity").toHaveCount(0);

        seedIntakeReadiness(crm);
        crm.state.keyAvailable = true;
        patchWithCleanup(crm.offline, {
            getKeyedIntakeReadiness(name, degraded) {
                return degraded && name === "crm"
                    ? crm.getOfflineIntake()
                    : super.getKeyedIntakeReadiness(...arguments);
            },
        });
        onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }));
        await crm.offline.checkConnection();
        const requestCount = requests.length;
        expect(crm.offline.isOffline()).toBe(true);
        await contains(`${search}[data-crm-offline-action=recovery]:enabled`);
        await contains(
            `${searchPanel} button[aria-label="Close button"][data-crm-offline-action=recovery]:enabled`
        );
        await click(dismiss);
        await contains(searchPanel, { count: 0 });
        expect(resets).toEqual([""]);
        await contains(".o-mail-Activity", { text: activityRow.summary });
        await contains(".o-mail-Activity-markDone:enabled");
        expect(search).not.toBeEnabled();
        expect(search).not.toHaveAttribute("data-available-offline");
        document.querySelector(search).click();
        await advanceFrame();
        expect(searchPanel).toHaveCount(0);
        expect(searched).toEqual(["Harbor"]);
        expect(requests).toHaveLength(requestCount);
    });
}

test("Read only the visible lead's pending activities when the service publishes the queue", async () => {
    const { lead, other, crm, captures } = await setupChatter();
    const target = activity(11, lead, "Call Harbor");
    const untouched = activity(12, lead, "Write to Harbor");
    const { offline } = crm;
    patchWithCleanup(crm, { getChatterEntries: async () => [] });
    mountReply(
        [],
        lead,
        () => [message(40, lead, "Harbor note")],
        () => [target, untouched]
    );
    await openFormView(LEAD, lead, { arch: CHATTER_FORM });
    await contains(".o-mail-Activity", { text: target.summary });
    await Promise.all(captures);
    crm.state.crmLost = true;
    await contains(".o_crm_offline_activity_age");
    await crm.refreshEntries(offline.keyedRevision());

    const completion = (leadId, activityId, companies = [1]) => ({
        key: `activity-${activityId}`,
        state: "pending",
        value: crmOfflineOperations.prepare({
            kind: "call_kw",
            params: {
                model: ACTIVITY,
                method: "action_feedback",
                args: [[activityId]],
                kwargs: { context: { allowed_company_ids: companies } },
            },
            activityThread: { model: LEAD, id: leadId },
        }),
    });
    const entry = completion(lead, target.id);
    mockQueueProjection(crm, [entry, completion(other, 13), completion(lead, untouched.id, [2])]);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    const refreshes = [];
    const requestedKeys = [];
    patchWithCleanup(crm, {
        refreshEntries(revision) {
            refreshes.push(revision);
            return super.refreshEntries(revision);
        },
    });
    patchWithCleanup(offline, {
        async keyedProjection(...args) {
            const projection = await super.keyedProjection(...args);
            entered.resolve();
            await release.promise;
            return projection;
        },
        keyedEntries(name, options) {
            if (name === "crm") {
                requestedKeys.push(options?.keys);
            }
            return super.keyedEntries(...arguments);
        },
    });
    const revision = offline.keyedRevision() + 1;
    offline.keyedRevision.set(revision);
    await entered.promise;
    await advanceFrame();
    expect(crm.state.queueRevision).not.toBe(revision);
    expect(requestedKeys).toEqual([]);
    await contains(".o-mail-Activity", { text: target.summary });

    release.resolve();
    await contains(".o-mail-Activity", { text: target.summary, count: 0 });
    await contains(".o-mail-Activity", { text: untouched.summary, count: 1 });
    expect(refreshes).toEqual([revision]);
    expect(requestedKeys).toEqual([[entry.key]]);
});

test("A restored activity cannot be submitted before the queue projection has loaded", async () => {
    const { lead, crm, mail, store } = await setupChatter();
    const target = activity(11, lead, "Call Harbor");
    expect(await store.saveHistory(lead, { activities: [target] })).toBe(true);
    crm.state.crmLost = true;
    const op = {
        kind: "call_kw",
        params: {
            model: ACTIVITY,
            method: "action_feedback",
            args: [[target.id]],
            kwargs: { context: { allowed_company_ids: [1] }, feedback: "Spoke to Harbor" },
        },
        activityThread: { model: LEAD, id: lead },
    };
    const entry = {
        key: "previous-activity",
        state: "pending",
        value: crmOfflineOperations.prepare(op),
    };
    mockQueueProjection(crm, [entry]);
    crm.queueRefresh = null;
    installSender(crm, () => {
        expect.step("Unexpected repeat completion");
        return Promise.resolve({ queued: true });
    });
    const restored = await mail[THREAD].getOrFetch({ model: LEAD, id: lead }, ["activities"]);
    expect(restored.activities.map(({ id }) => id)).toEqual([target.id]);
    expect(crm.state.entries).toEqual([]);
    await restored.activities[0].markAsDone();
    expect.verifySteps([]);
});

for (const access of ["allowed", "denied", "connection lost", "retired revision"]) {
    test(`A first note refusal checks read authority before evicting the draft (${access})`, async () => {
        const { lead, crm, mail, store } = await setupChatter();
        const read = Promise.withResolvers();
        const invalidation = Promise.withResolvers();
        after(() => read.resolve());
        patchWithCleanup(store, {
            invalidateLeads() {
                const task = super.invalidateLeads(...arguments);
                invalidation.resolve(task);
                return task;
            },
        });
        let settlement;
        captureReply([], async (chatter, { context }) => {
            const verifying =
                settlement &&
                chatter.some(
                    ([name, { request_list }]) =>
                        name === THREAD &&
                        request_list.length === 1 &&
                        request_list[0] === "defaultSubject"
                );
            if (verifying) {
                expect.step("Read authority");
                expect(context.allowed_company_ids).toEqual(user.context.allowed_company_ids);
                await read.promise;
                if (access === "connection lost") {
                    return new Response("", { status: 502 });
                }
            }
            return {
                [THREAD]: chatter
                    .filter(([name]) => name === THREAD)
                    .map(([, { thread_id }]) =>
                        threadRow(thread_id, { hasReadAccess: !verifying || access === "allowed" })
                    ),
                DataResponse: chatter
                    .filter(([name]) => name === MESSAGES_ROUTE)
                    .map(([, , id]) => ({ id, _resolve: true, messages: [] })),
            };
        });
        onRpc(NOTE_ROUTE, () => expect.step("Unexpected Mail retry"));
        patchWithCleanup(emojiLoader, {
            get loaded() {
                return true;
            },
        });
        const safeMessage = String(crmOfflineOperations.reason("lead_unavailable"));
        installSender(crm, async (value) => {
            const entry = { key: crypto.randomUUID(), epoch: crm.owner.epoch, value };
            const error = makeErrorFromResponse({
                code: 404,
                message: "Internal server detail",
                data: {
                    name: "werkzeug.exceptions.NotFound",
                    context: {
                        offline_refusal: { key: entry.key, code: "NotFound", replay: false },
                    },
                },
            });
            const outcome = crmOfflineOperations.classify({ entry, error });
            const answer = { refused: true, error, safeMessage };
            settlement = crm.onWriteSettlement(entry, outcome, answer);
            return answer;
        });
        const draft = "This note was not sent";
        const editor = "textarea.o-mail-Composer-input";
        await openFormView(LEAD, lead, { arch: CHATTER_FORM });
        await contains(".o-mail-Chatter-logNote:not([disabled])");
        const thread = mail[THREAD].get({ model: LEAD, id: lead });
        await click(".o-mail-Chatter-logNote");
        await insertText(editor, draft);
        await click(".o-mail-Composer-send:not([disabled])");
        await contains(".o_notification", { text: safeMessage });
        expect(".o_error_dialog").toHaveCount(0);
        expect(thread.exists()).toBe(true);
        expect(".o_crm_offline_note_status").toHaveCount(0);
        expect(crm.getEntries()).toEqual([]);
        expect((await store.getChatterDraft(lead))?.composerHtml[1]).toInclude(draft);
        if (access === "retired revision") {
            crm.state.readRevision++;
        }
        read.resolve();
        await settlement;
        if (access === "allowed" || access === "retired revision") {
            expect(crm.isLeadRevoked(lead)).toBe(false);
            await contains(`${editor}:not([readonly])`, { value: draft });
            expect((await store.getChatterDraft(lead))?.composerHtml[1]).toInclude(draft);
        } else {
            expect(crm.isLeadRevoked(lead)).toBe(true);
            expect(thread.exists()).toBe(false);
            await contains(editor, { count: 0 });
            const committed = await invalidation.promise;
            expect(committed?.changed).toBe(true);
            expect(await store.getAccessVersion()).toEqual({ version: committed?.accessVersion });
            expect(await store.getChatterDraft(lead)).toBe(undefined);
        }
        expect.verifySteps(["Read authority"]);
    });
}
