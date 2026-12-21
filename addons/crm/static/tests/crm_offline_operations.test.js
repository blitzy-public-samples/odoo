import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
} from "@crm/offline/crm_offline_capabilities";
import {
    CrmQueuedError,
    makeCrmButtonRpc,
    makeCrmKeyedOrm,
    submitCrmOperation,
} from "@crm/offline/crm_keyed_orm";
import {
    CRM_OFFLINE_HANDLER,
    crmOfflineOperations,
    projectCrmSaveValues,
} from "@crm/offline/crm_offline_operations";
import { after, animationFrame, expect, getFixture, globals, test, waitUntil } from "@odoo/hoot";
import {
    destroyApp,
    findComponent,
    getService,
    makeTestApp,
    mockService,
    mountView,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { ORM, x2ManyCommands } from "@web/core/orm_plugin";
import { getOfflineJournal } from "@web/core/offline/offline_scope";
import { user } from "@web/core/user";
import { session } from "@web/session";

const WRAP_KEY = "12".repeat(32);
const OTHER_WRAP_KEY = "34".repeat(32);
const WRITE_FACTS = { canWrite: true, recordKnown: true };

defineCrmModels();

let storage;

function removeDatabase(factory, name) {
    return new Promise((resolve, reject) => {
        const request = factory.deleteDatabase(name);
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("Test database is still open"));
    });
}

function clearStores(database, stores) {
    return new Promise((resolve, reject) => {
        const tx = database.transaction(stores, "readwrite");
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        for (const store of stores) {
            tx.objectStore(store).clear();
        }
    });
}

after(async () => {
    if (!storage) {
        return;
    }
    storage.journal?.close();
    for (const channel of storage.channels) {
        channel.close();
    }
    for (const [name, database] of storage.databases) {
        database.close();
        await removeDatabase(storage.factory, storage.prefix + name);
    }
});

async function startReadyCrm({ phone = true, ready = true, mount } = {}) {
    const crypto = Reflect.get(globals, "crypto", window);
    const NativeBroadcastChannel = globals.BroadcastChannel;
    const factory = Reflect.get(globals, "indexedDB", window);
    const locks = Reflect.get(globals, "navigator", window).locks;
    const open = factory.open.bind(factory);
    // The page keeps its owner binding and database connections for its lifetime.
    storage ??= {
        factory,
        prefix: `hoot-crm-key-${crypto.randomUUID()}-`,
        databases: new Map(),
        channels: new Set(),
    };
    patchWithCleanup(browser, {
        get crypto() {
            return crypto;
        },
        BroadcastChannel: class {
            constructor(name) {
                const channel = new NativeBroadcastChannel(storage.prefix + name);
                storage.channels.add(channel);
                return channel;
            }
        },
    });
    patchWithCleanup(browser.navigator.locks, {
        request(name, ...args) {
            return locks.request(storage.prefix + name, ...args);
        },
    });
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (name !== "offline_queue" && name !== "crm_offline") {
                return open(name, ...args);
            }
            const request = open(storage.prefix + name, ...args);
            request.addEventListener("success", () => storage.databases.set(name, request.result));
            return request;
        },
    });
    after(async () => {
        destroyApp();
        const journal = storage.databases.get("offline_queue");
        const reads = storage.databases.get("crm_offline");
        if (journal) {
            await clearStores(journal, ["queue", "counters", "placeholders", "trace"]);
        }
        if (reads) {
            await clearStores(reads, ["records"]);
        }
    });
    const report = {
        ready,
        v: 1,
        registry_hash: session.registry_hash,
        access_signature: "test-access",
        onchange_fields: [],
        unsafe_paths: [],
        wrap_key: WRAP_KEY,
    };
    onRpc("/crm/offline/ready", () => report);
    onRpc("/web/session/get_session_info", () => ({
        db: session.db,
        uid: user.userId,
        is_internal_user: true,
        registry_hash: report.registry_hash,
        user_companies: {
            allowed_companies: Object.fromEntries(
                serverState.companies.map((company) => [company.id, company])
            ),
            current_company: serverState.companies[0].id,
        },
    }));
    mockService("crm_offline", {
        isPhoneOrApp: () => phone,
        isCrmAction() {
            return Boolean(this.view) || super.isCrmAction();
        },
    });
    await (mount ? mount() : makeTestApp());
    const crm = getService("crm_offline");
    await crm.initialization;
    if (!mount) {
        after(crm.setViewContext({
            operationFacts: ({ params }) => ({
                ...WRITE_FACTS,
                record: {
                    active: params.method !== "action_unarchive",
                    type: "opportunity",
                    won_status: params.method === "action_restore" ? "lost" : "pending",
                },
            }),
        }));
        patchWithCleanup(crm.mail, {
            crmChatterWriteFacts: () => ({ canWrite: true }),
        });
    }
    storage.journal ??= await getOfflineJournal();
    return { crm, journal: storage.journal, report };
}

test("CRM revalidation recovers queue keys but only protected intake creates one", async () => {
    const { crm, journal, report } = await startReadyCrm();
    const { owner, offline } = crm;
    expect(offline.getKeyedReadiness(CRM_OFFLINE_HANDLER)).toMatchObject({ ready: true });
    expect(crm.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS).status).toBe(S.PROTECTED_WRITE);
    expect(await journal.getKeys(owner)).toMatchObject({
        queueKey: undefined,
        wrappedKey: undefined,
        recoveryKey: undefined,
    });

    const args = [[1], { priority: "1" }];
    let wrappedKey;
    onRpc("/crm/offline/call_kw/crm.lead/web_save", async (request) => {
        const { params } = await request.json();
        expect.step("guarded write");
        const [entry] = await journal.list(owner);
        expect(entry).toMatchObject({ key: params.offline.op, state: "pending" });
        const keys = await journal.getKeys(owner);
        wrappedKey = keys.wrappedKey;
        expect(keys.queueKey.extractable).toBe(false);
        expect(wrappedKey.wrappedKey).toBeInstanceOf(ArrayBuffer);
        expect(keys.recoveryKey).toBe(undefined);
        return [{ id: 1, priority: "1" }];
    });
    expect(
        await offline.submit(CRM_OFFLINE_HANDLER, {
            kind: "call_kw",
            params: { model: "crm.lead", method: "web_save", args, kwargs: { context: user.context } },
        })
    ).toEqual({ applied: true, result: [{ id: 1, priority: "1" }] });
    expect.verifySteps(["guarded write"]);
    expect(await journal.list(owner)).toEqual([]);
    await waitUntil(() => !browser.localStorage.getItem(`crm_offline_busy:${owner.db}:${owner.uid}`));

    const { revision } = await journal.getKeys(owner);
    expect(await journal.updateKeys(owner, { wrappedKey }, revision)).toBe(true);
    report.wrap_key = OTHER_WRAP_KEY;
    expect(await offline.revalidateKeyed(CRM_OFFLINE_HANDLER)).toMatchObject({ ready: true });
    crm.state.crmLost = true;
    expect(crm.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS)).toEqual({
        status: S.UNAVAILABLE,
        reason: "key_unavailable",
    });
    expect((await journal.getKeys(owner)).queueKey).toBe(undefined);

    report.wrap_key = WRAP_KEY;
    await offline.revalidateKeyed(CRM_OFFLINE_HANDLER);
    const recovered = await journal.getKeys(owner);
    expect(recovered.queueKey.extractable).toBe(false);
    expect(recovered.wrappedKey).toEqual(wrappedKey);
    expect(crm.getCapability(A.KANBAN_PRIORITY, WRITE_FACTS).status).toBe(S.PROTECTED_WRITE);

    const requested = Promise.withResolvers();
    const respond = Promise.withResolvers();
    onRpc("/web/session/get_session_info", () => {
        requested.resolve(true);
        return respond.promise;
    });
    const check = offline.revalidateKeyed(CRM_OFFLINE_HANDLER);
    expect(await Promise.race([requested.promise, check])).toBe(true);
    destroyApp();
    respond.resolve(new Response("", { status: 502 }));
    expect(await check).toBe(null);

    const button = document.createElement("button");
    getFixture().appendChild(button);
    await animationFrame();
    expect(button.disabled).toBe(false);
});

const LEAD = "crm.lead";
const ACTIVITY = "mail.activity";
const HANDLER = CRM_OFFLINE_HANDLER;
const GUARD_ERROR = "odoo.addons.crm.controllers.offline.";
const GUARD = "/crm/offline";
const BASELINE = "/web/dataset/call_kw/crm.lead/web_save";
const SAVE = `${GUARD}/call_kw/crm.lead/web_save`;
const FEEDBACK = `${GUARD}/call_kw/mail.activity/action_feedback`;
const NOTE = `${GUARD}/message_post`;
const LOST = `${GUARD}/lost`;
const WON = `${GUARD}/call_button/${LEAD}/action_set_won_rainbowman`;
const RECORD_ID = 41;
const NEXT_ID = 83;

function leadCall(method, args, kwargs = { context: user.context }, kind = "call_kw") {
    return { kind, params: { model: LEAD, method, args, kwargs } };
}

function edit(name = "Renewal") {
    return leadCall("web_save", [[RECORD_ID], { name }]);
}

function note(context = user.context) {
    return {
        kind: "message_post",
        params: {
            thread_model: LEAD,
            thread_id: RECORD_ID,
            context,
            post_data: { body: "Call next week", subtype_xmlid: "mail.mt_note", message_type: "comment" },
            canned_response_ids: [14],
        },
    };
}

function feedback(attachmentIds = []) {
    return {
        kind: "call_kw",
        activityThread: { model: LEAD, id: RECORD_ID },
        params: {
            model: ACTIVITY,
            method: "action_feedback",
            args: [[18]],
            kwargs: { context: user.context, feedback: "Called", attachment_ids: attachmentIds },
        },
    };
}

function writesTo(...routes) {
    const calls = [];
    onRpc(
        routes,
        async (request) => {
            const { id, params } = await request.json();
            const response = Promise.withResolvers();
            const raw = (body, status = 200) => response.resolve(new Response(body, { status }));
            const reply = (data) => raw(JSON.stringify({ jsonrpc: "2.0", id, ...data }));
            calls.push({
                url: new URL(request.url).pathname,
                params,
                respond: response.resolve,
                succeed: (result) => reply({ result }),
                reject: (name, message) => reply({
                    error: { code: 200, message, data: { name, message, arguments: [message] } },
                }),
            });
            return response.promise;
        },
        { pure: true }
    );
    after(() => {
        for (const call of calls) {
            call.succeed(false);
        }
    });
    return {
        calls,
        at(index) {
            return waitUntil(() => calls[index]);
        },
    };
}

async function settle(offline, reply) {
    const revision = offline.keyedRevision();
    reply();
    await waitUntil(() => offline.keyedRevision() > revision);
}

function forbidLegacyQueue(offline) {
    patchWithCleanup(offline, {
        scheduleORM() {
            expect.step("Legacy queue used");
            throw new Error("CRM work reached the legacy queue");
        },
    });
}

function traceEnvelope(offline, owner, registryHash) {
    expect(offline).toMatchObject({
        v: 1,
        owner: `${owner.db}:${owner.uid}`,
        ready: registryHash,
    });
    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
    expect(offline.op).toMatch(uuid);
    expect(offline.journal).toMatch(uuid);
    expect(offline.time).toBeOfType("number");
    expect(offline.trace.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(offline.trace.span_id).toMatch(/^[0-9a-f]{16}$/);
}

const leadWrites = [
    ["Edit lead", "web_save", [[41], { name: "Renewal", expected_revenue: 850 }]],
    ["Set stage", "web_save", [[41], { stage_id: 5 }]],
    ["Set priority", "web_save", [[41], { priority: "2" }]],
    ["Assign salesperson", "web_save", [[41], { user_id: 23 }]],
    ["Link and unlink tags", "web_save", [[41], { tag_ids: [x2ManyCommands.link(7), x2ManyCommands.unlink(9)] }]],
    ["Quick create", "web_save", [[], { name: "New lead", expected_revenue: 120 }]],
    ["Create from form", "web_save", [[], { name: "New lead", email_from: "lead@example.invalid", phone: "5550101" }]],
    ["Move a card", "web_save", [[41], { stage_id: 7 }]],
    ["Move cards to one stage", "web_save", [[41, 14], { stage_id: 7 }]],
    ["Move cards to different stages", "web_save_multi", [[41, 14], [{ stage_id: 7 }, { stage_id: 4 }]]],
    ["Delete lead", "web_unlink", [[41]], true],
    ["Archive lead", "action_archive", [[41]], false],
    ["Unarchive lead", "action_unarchive", [[41]], false],
];

for (const [label, method, args, returned = [{ id: 57 }]] of leadWrites) {
    test(`${label} keeps the ORM request`, async () => {
        const guarded = `${GUARD}/call_kw/${LEAD}/${method}`;
        const baseline = `/web/dataset/call_kw/${LEAD}/${method}`;
        const wire = writesTo(guarded, baseline);
        const { crm, report } = await startReadyCrm();
        const { offline } = crm;
        const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: offline }, { crmOffline: crm });
        const viewContext = {
            allowed_company_ids: [...user.context.allowed_company_ids],
            default_team_id: 11,
            default_stage_id: 7,
            pending_attachment_ids: [13],
            lang: "en_US",
        };
        const save = method.startsWith("web_save");
        const kwargs = { context: viewContext, ...(save && { specification: { name: {} } }) };
        const input = leadCall(method, args, { ...kwargs, context: { ...user.context, ...viewContext } });
        expect(crm.getWriteDecision(input)).toMatchObject({ status: "protected_write" });
        const pending = orm.call(LEAD, method, args, kwargs);
        const request = await wire.at(0);
        const { offline: envelope = {}, ...params } = request.params;
        expect(request.url).toBe(guarded);
        expect(params).toEqual({
            model: LEAD, method, args,
            kwargs: { ...kwargs, context: { ...user.context, ...viewContext } },
        });
        traceEnvelope(envelope, crm.owner, report.registry_hash);
        expect(envelope).toMatchObject({ seq: 1, settled: 0, resend: false, intake: "online" });
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            { key: envelope.op, state: "pending", ...(save && !args[0].length && { creates: true }) },
        ]);
        request.succeed(returned);
        expect(await pending).toEqual(returned);
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

for (const [label, method] of [["Mark won", "action_set_won_rainbowman"], ["Restore", "action_restore"]]) {
    test(`${label} sends the final button context`, async () => {
        const guarded = `${GUARD}/call_button/${LEAD}/${method}`;
        const baseline = `/web/dataset/call_button/${LEAD}/${method}`;
        const wire = writesTo(guarded, baseline);
        const { crm } = await startReadyCrm();
        const context = { ...user.context, default_team_id: 11, partner_id: 52 };
        const buttonContext = { active_id: RECORD_ID, partner_id: 63 };
        const pending = getService("action").doActionButton({
            type: "object", name: method, resId: RECORD_ID, resModel: LEAD,
            context, buttonContext, buttonRpc: makeCrmButtonRpc(crm, crm.offline),
        });
        const request = await wire.at(0);
        const { offline, ...params } = request.params;
        expect(request.url).toBe(guarded);
        expect(offline.resend).toBe(false);
        expect(params).toEqual({
            model: LEAD, method, args: [[RECORD_ID]],
            kwargs: { context: { ...context, ...buttonContext } },
        });
        request.succeed(false);
        await pending;
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

for (const [label, route, makeIntent, result] of [
    ["Lost", LOST, () => {
        const params = { lead_ids: [41, 14], lost_reason_id: 3, lost_feedback: "Budget cut", context: { ...user.context, default_team_id: 11 } };
        return [{ kind: "lost", params }, { ...params, lead_ids: [14, 41] }];
    }, false],
    ["Note", NOTE, () => {
        const op = note({ ...user.context, mail_create_nosubscribe: true });
        return [op, op.params];
    }, { store_data: {}, message_id: 72 }],
    ["Activity feedback", FEEDBACK, () => {
        const op = feedback([17]);
        return [op, op.params];
    }, 76],
]) {
    test(`${label} sends one guarded intent`, async () => {
        const wizard = "/web/dataset/call_kw/crm.lead.lost/web_save";
        const baseline = route === NOTE ? "/mail/message/post" : `/web/dataset/call_kw/${ACTIVITY}/action_feedback`;
        const wire = writesTo(route, wizard, baseline);
        const { crm } = await startReadyCrm();
        const [operation, expected] = makeIntent();
        const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: crm.offline }, {
            crmOffline: crm, activityThread: operation.activityThread,
        });
        const sending = route === FEEDBACK
            ? orm.call(ACTIVITY, "action_feedback", expected.args, expected.kwargs)
            : submitCrmOperation(crm, crm.offline, operation, {
                send: () => rpc(baseline, operation.params),
            });
        const request = await wire.at(0);
        const { offline, ...params } = request.params;
        expect(request.url).toBe(route);
        expect(offline.intake).toBe("online");
        expect(params).toEqual(expected);
        request.succeed(result);
        expect(await sending).toEqual({ applied: true, result });
        expect(wire.calls).toHaveLength(1);
    });
}
for (const [label, raw, guardCode] of [
    ["Connection loss", () => Response.error()],
    ["HTTP 502", () => new Response("Bad gateway", { status: 502 })],
    ["Non-JSON reply", () => new Response("No JSON")],
    ["HTTP 404", () => new Response("Not found", { status: 404 }), "not_ready"],
    ["Guard not ready", null, "not_ready"],
    ["Registry changed", null, "changed"],
]) {
    test(`${label} keeps the entry for a guarded resend`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, report } = await startReadyCrm();
        const { offline } = crm;
        forbidLegacyQueue(offline);
        const context = { ...user.context, default_team_id: 11, pending_attachment_ids: [13] };
        const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: offline }, { crmOffline: crm });
        const args = [[RECORD_ID], { name: "Renewal" }];
        const kwargs = { context, specification: { name: {} }, next_id: NEXT_ID };
        const pending = orm.webSave(LEAD, ...args, kwargs).catch((error) => error);
        const initial = await wire.at(0);
        expect(initial.url).toBe(SAVE);
        expect(initial.params.kwargs).toEqual(kwargs);
        expect(initial.params.args).toEqual(args);
        expect(initial.params.offline.resend).toBe(false);
        if (guardCode) {
            report.ready = false;
        }
        if (raw) {
            initial.respond(raw());
        } else {
            initial.reject(`${GUARD_ERROR}OfflineGuardUnavailable`, guardCode);
        }
        expect(await pending).toBeInstanceOf(CrmQueuedError);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            { key: initial.params.offline.op, state: "pending" },
        ]);
        if (guardCode) {
            await offline.revalidateKeyed(HANDLER);
            expect(offline.getKeyedReadiness(HANDLER)).toBe(null);
        } else {
            expect(offline.isOffline()).toBe(true);
        }
        await animationFrame();
        expect(wire.calls).toHaveLength(1);
        report.ready = true;
        if (guardCode === "changed") {
            report.registry_hash += "-updated";
        }
        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const retry = await wire.at(1);
        expect(retry.url).toBe(SAVE);
        expect(retry.params.kwargs).toEqual({ context, specification: {} });
        expect(retry.params.args).toEqual(initial.params.args);
        expect(retry.params.offline).toEqual({
            ...initial.params.offline,
            ready: report.registry_hash,
            resend: true,
            trace: retry.params.offline.trace,
        });
        expect(retry.params.offline.trace).not.toEqual(initial.params.offline.trace);
        await settle(offline, () => retry.succeed({ offline_applied: {
            key: initial.params.offline.op, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false,
        } }));
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE]);
        expect.verifySteps([]);
    });
}

test("A held write does not fall back to the baseline route", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm } = await startReadyCrm();
    const { offline } = crm;
    forbidLegacyQueue(offline);
    let answered = false;
    const pending = submitCrmOperation(crm, offline, edit(), { send: () => rpc(BASELINE) }).then((answer) => {
        answered = true;
        return answer;
    });
    const request = await wire.at(0);
    try {
        await animationFrame();
        expect(answered).toBe(false);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            { key: request.params.offline.op, state: "pending" },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
    } finally {
        request.succeed([{ id: RECORD_ID }]);
        await pending;
    }
    expect(await pending).toEqual({ applied: true, result: [{ id: RECORD_ID }] });
    expect.verifySteps([]);
});

test("A first receipt retires a save without returning record data", async () => {
    const wire = writesTo(SAVE);
    const { crm } = await startReadyCrm();
    const pending = submitCrmOperation(crm, crm.offline, edit());
    const request = await wire.at(0);
    request.succeed({ offline_applied: {
        key: request.params.offline.op, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false,
    } });
    const answer = await pending;
    expect(answer).toEqual({ queued: true, entry: answer.entry });
    expect(answer.entry.key).toBe(request.params.offline.op);
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
});

for (const withheld of [false, true]) {
    test(withheld ? "A withheld create ID rejects the move" : "A create receipt supplies the move ID", async () => {
        const wire = writesTo(SAVE);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        const create = leadCall("web_save", [[], { name: "New lead" }]);
        const pending = offline.submit(HANDLER, create);
        const first = await wire.at(0);
        const key = first.params.offline.op;
        const move = leadCall("web_save", [[key], { stage_id: 4 }]);
        expect(await offline.submit(HANDLER, { ...move, dependency: key })).toEqual({ queued: true });
        first.succeed({ offline_applied: {
            key, res_ids: withheld ? {} : { [LEAD]: [56] }, withheld,
        } });
        expect(await pending).toEqual({ queued: true });
        if (withheld) {
            const entries = await offline.keyedEntries(HANDLER);
            expect(entries).toMatchObject([{ state: "rejected", reason: "create_withheld" }]);
            expect(String(crmOfflineOperations.reason(entries[0].reason))).toBe(
                "The new opportunity is no longer available to you."
            );
            await animationFrame();
            expect(wire.calls).toHaveLength(1);
        } else {
            const second = await wire.at(1);
            expect(second.params.args).toEqual([[56], { stage_id: 4 }]);
            expect(second.params.offline.seq).toBe(first.params.offline.seq + 1);
            await settle(offline, () => second.succeed([{ id: 56 }]));
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        }
    });
}

test("Save and next does not treat the next lead as the created lead", () => {
    const params = leadCall("web_save", [[], { name: "New lead" }], {
        context: user.context, specification: { name: {} }, next_id: NEXT_ID,
    });
    const value = crmOfflineOperations.prepare(params);
    const entry = { value, creates: true };
    expect(crmOfflineOperations.classify({ entry, result: [{ id: NEXT_ID }] })).toEqual({ state: "retired" });
    expect(crmOfflineOperations.classify({
        entry, result: { offline_applied: { key: "saved-key", res_ids: { [LEAD]: [56] }, withheld: false } },
    })).toEqual({ state: "retired", resId: 56 });
});

const leadUnavailable = "This lead is no longer available to you.";
const refused = "Odoo refused this change. Open the lead when you're connected to see why.";
const connected = "This change has to be made while connected.";
const serverError = "The server could not process this change.";
const rejections = [
    ["Missing lead", edit, SAVE, "odoo.exceptions.MissingError", "Private lead name", "lead_unavailable", leadUnavailable],
    ["Hidden lead", edit, SAVE, "odoo.exceptions.AccessError", "Private lead name", "lead_unavailable", leadUnavailable],
    ["Missing note thread", note, NOTE, "werkzeug.exceptions.NotFound", "Private lead name", "lead_unavailable", leadUnavailable],
    ["Missing activity", feedback, FEEDBACK, "odoo.exceptions.MissingError", "Private activity name", "activity_unavailable", "This activity is no longer available to you."],
    ["Hidden activity", feedback, FEEDBACK, "odoo.exceptions.AccessError", "Private activity name", "activity_unavailable", "This activity is no longer available to you."],
    ["Activity done elsewhere", feedback, FEEDBACK, null, false, "activity_already_done", "This activity was already marked done. Your note was not added."],
    ["Business refusal", edit, SAVE, "odoo.exceptions.UserError", "Private lead name", "refused", refused],
    ["Invalid values", edit, SAVE, "odoo.exceptions.ValidationError", "Private lead name", "refused", refused],
    [
        "State changed",
        () => leadCall("action_set_won_rainbowman", [[RECORD_ID]], { context: user.context }, "call_button"),
        WON, `${GUARD_ERROR}OfflineOperationRefused`, "state", "state",
        "This lead has changed, so this action no longer applies.",
    ],
    ["Onchange required", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "onchange", "onchange", connected],
    ["Unsafe path", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "unsafe", "unsafe", connected],
    ["Mismatched request", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "mismatch", "mismatch", "This change could not be matched with the one already recorded."],
    ["Invalid request", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "invalid", "invalid", serverError],
    ["Unsupported request", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "unsupported", "unsupported", serverError],
    ["Unexpected error", edit, SAVE, "builtins.RuntimeError", "Private lead name", "server_error", serverError],
];

for (const [label, makeOp, url, error, payload, reason, copy] of rejections) {
    test(`${label} keeps only safe review data`, async () => {
        const wire = writesTo(url);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        const op = makeOp();
        expect(await offline.submit(HANDLER, { ...op, intake: "offline" })).toEqual({ queued: true });
        const request = await wire.at(0);
        const [pending] = await offline.keyedEntries(HANDLER);
        expect(crmOfflineOperations.describe(pending).leadId).toBe(RECORD_ID);
        await settle(offline, () => error ? request.reject(error, payload) : request.succeed(payload));
        const [entry] = await offline.keyedEntries(HANDLER);
        expect(entry).toMatchObject({ key: request.params.offline.op, reason });
        expect(crmOfflineOperations.describe(entry)).toEqual({
            ...crmOfflineOperations.describe(pending), state: "rejected", reason, leadId: undefined,
        });
        expect(String(crmOfflineOperations.reason(reason))).toBe(copy);
        expect(wire.calls).toHaveLength(1);
    });
}

function pauseTest(label, name, reason, copy) {
    test(`${label} pauses work without an unkeyed retry`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, journal } = await startReadyCrm();
        const { offline } = crm;
        expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({ queued: true });
        const request = await wire.at(0);
        await settle(offline, () => request.reject(name, "Sign in"));
        if (reason === "session_expired") {
            await waitUntil(() => !crm.ownerActive);
            expect(await journal.getActiveOwner()).toBe(null);
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
            const answer = await submitCrmOperation(crm, offline, edit("Another edit"), {
                send: () => rpc(BASELINE),
            });
            expect(answer.refused).toBe(true);
        } else {
            expect(await offline.keyedEntries(HANDLER)).toMatchObject([
                { key: request.params.offline.op, state: "paused", reason },
            ]);
        }
        expect(String(crmOfflineOperations.reason(reason))).toBe(copy);
        await animationFrame();
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
    });
}

for (const args of [
    ["Identity check", "odoo.http.session.CheckIdentityException", "check_identity", "Confirm your identity to send your changes."],
    ["Owner mismatch", `${GUARD_ERROR}OfflineOwnerMismatch`, "owner_mismatch", "Sign in as yourself to send these changes."],
]) {
    pauseTest(...args);
}

for (const label of ["Stale key", "Receipt for another key"]) {
    test(`${label} does not return a business result`, async () => {
        const wire = writesTo(SAVE);
        const { crm } = await startReadyCrm();
        const sending = crm.offline.submit(HANDLER, edit());
        const request = await wire.at(0);
        if (label === "Stale key") {
            request.reject(`${GUARD_ERROR}OfflineOperationRefused`, "stale");
            expect(await sending).toEqual({ queued: true });
        } else {
            request.succeed({ offline_applied: { key: "another-key", res_ids: {}, withheld: false } });
            const answer = await sending;
            expect(answer.refused).toBe(true);
            expect(answer.error.message).toBe("This change could not be matched with the one already recorded.");
        }
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
    });
}

for (const [method, result] of [
    ["web_save", undefined], ["web_save_multi", undefined], ["web_unlink", true],
    ["action_archive", false], ["action_unarchive", false],
]) {
    test(`Queued ${method} consumes the accepted entry`, async () => {
        const accepted = Promise.withResolvers();
        const received = Promise.withResolvers();
        const model = { offlinePlugin: {
            submit(name, op) {
                expect(name).toBe(HANDLER);
                received.resolve(op);
                return accepted.promise.then((entry) => {
                    op.onQueued(entry);
                    return { queued: true };
                });
            },
        } };
        const crm = { isDegraded: () => true, getWriteDecision: () => ({ status: "protected_write" }) };
        const baselineCalls = [];
        const orm = makeCrmKeyedOrm({ rpc: (...args) => baselineCalls.push(args) }, model, { crmOffline: crm });
        const values = method === "web_save_multi" ? [{ stage_id: 4 }] : { stage_id: 4 };
        const op = leadCall(method, method.startsWith("web_save") ? [[RECORD_ID], values] : [[RECORD_ID]]);
        const sending = orm.rpc(BASELINE, op.params).catch((error) => {
            expect(model._crmQueuedSave).toBe(error.entry);
            return error;
        });
        const submitted = await received.promise;
        expect(submitted.intake).toBe("offline");
        expect(model._crmQueuedSave).toBe(undefined);
        const entry = { key: "accepted", value: crmOfflineOperations.prepare(submitted) };
        accepted.resolve(entry);
        const answer = await sending;
        if (method.startsWith("web_save")) {
            expect(answer).toBeInstanceOf(CrmQueuedError);
            expect(answer).toBeInstanceOf(ConnectionLostError);
            expect(answer.entry).toBe(entry);
        } else {
            expect(answer).toBe(result);
            expect(model._crmQueuedSave).toBe(undefined);
        }
        expect(baselineCalls).toEqual([]);
    });
}

test("A queued reply without acceptance cannot commit an edit", async () => {
    await startReadyCrm({ phone: false });
    const model = { offlinePlugin: { submit: async () => ({ queued: true }) } };
    const crm = { isDegraded: () => true, getWriteDecision: () => ({ status: "protected_write" }) };
    const orm = makeCrmKeyedOrm({}, model, { crmOffline: crm });
    const failure = await orm.rpc(BASELINE, edit().params).catch((error) => error);
    expect(failure).toBeInstanceOf(OfflineUnavailableError);
    expect(failure).not.toBeInstanceOf(ConnectionLostError);
    expect(model._crmQueuedSave).toBe(undefined);
});

for (const [label, phone, ready, loseReply, list = false] of [
    ["Healthy desktop", false, true, false],
    ["Unready phone", true, false, false],
    ["Phone list", true, true, false, true],
    ["Unconfirmed desktop write", false, true, true],
]) {
    test(`${label} sends only the baseline request`, async () => {
        const wire = writesTo(BASELINE, SAVE);
        const seen = [];
        const listen = ({ detail }) => seen.push(detail.url);
        rpcBus.addEventListener("RPC:REQUEST", listen);
        after(() => rpcBus.removeEventListener("RPC:REQUEST", listen));
        const { crm, journal } = await startReadyCrm({ phone, ready });
        const { offline } = crm;
        if (!phone) {
            expect(seen).not.toInclude(`${GUARD}/ready`);
        }
        seen.length = 0;
        forbidLegacyQueue(offline);
        const model = { offlinePlugin: offline };
        const orm = makeCrmKeyedOrm(getService(ORM), model, { crmOffline: crm, list });
        const kwargs = { context: { ...user.context, default_team_id: 4 }, specification: { name: {} } };
        const args = [[RECORD_ID], { name: "Renewal" }];
        const pending = orm.webSave(LEAD, ...args, kwargs).catch((error) => error);
        const request = await wire.at(0);
        expect(request.url).toBe(BASELINE);
        expect(request.params).toEqual({ model: LEAD, method: "web_save", args, kwargs });
        await animationFrame();
        expect(seen).toEqual([BASELINE]);
        if (loseReply) {
            request.respond(new Response("Bad gateway", { status: 502 }));
            const error = await pending;
            expect(error).toBeInstanceOf(OfflineUnavailableError);
            expect(error).not.toBeInstanceOf(ConnectionLostError);
            expect(error.cause).toBe(undefined);
            expect(error.message).toBe("The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.");
        } else {
            request.succeed([{ id: RECORD_ID, name: "Renewal" }]);
            expect(await pending).toEqual([{ id: RECORD_ID, name: "Renewal" }]);
        }
        await animationFrame();
        expect(seen).toEqual([BASELINE]);
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(await journal.listTraces(crm.owner)).toEqual([]);
        expect(model._crmQueuedSave).toBe(undefined);
        expect.verifySteps([]);
    });
}

test("A degraded list refuses writes before making a request", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm } = await startReadyCrm();
    crm.state.crmLost = true;
    const model = { offlinePlugin: crm.offline };
    const orm = makeCrmKeyedOrm(getService(ORM), model, { crmOffline: crm, list: true });
    await expect(orm.webSave(LEAD, [RECORD_ID], { name: "Renewal" })).rejects.toThrow(
        "Change this from the lead while you're offline."
    );
    await animationFrame();
    expect(wire.calls).toEqual([]);
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
});

const contact = {
    id: RECORD_ID,
    name: "Harbor",
    email_from: "lead@example.invalid",
    phone: "5550101",
    partner_email_update: true,
    partner_phone_update: true,
    partner_id: { id: 64, display_name: "Buyer", email: "buyer@example.invalid", phone: "5550120" },
};

async function mountContactForm() {
    onRpc(LEAD, "web_read", () => [structuredClone(contact)]);
    let view;
    const { crm } = await startReadyCrm({
        async mount() {
            view = await mountView({
                type: "form",
                resModel: LEAD,
                resId: RECORD_ID,
                arch: `<form js_class="crm_form">
                    <field name="name"/>
                    <field name="email_from"/>
                    <field name="phone"/>
                    <field name="partner_id"/>
                    <field name="partner_email_update" invisible="1"/>
                    <field name="partner_phone_update" invisible="1"/>
                </form>`,
            });
        },
    });
    const form = findComponent(view, (component) => component.model?.root?.resModel === LEAD);
    return { crm, record: form.model.root, model: form.model };
}

for (const edited of ["email_from", "phone"]) {
    test(`Form save keeps an edited ${edited} separate from the synced value`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, record } = await mountContactForm();
        const value = edited === "email_from" ? "new@example.invalid" : "5550138";
        await record.update({ [edited]: value });
        expect(await record.isDirty()).toBe(true);
        const pending = record.save({ onError: () => false });
        const request = await wire.at(0);
        const synced = edited === "email_from" ? "phone" : "email_from";
        const partner = synced === "phone" ? "phone" : "email";
        expect(request.url).toBe(SAVE);
        expect(request.params.args).toEqual([[RECORD_ID], { [edited]: value, [synced]: contact[synced] }]);
        expect(request.params.offline.expect).toEqual({
            partner_id: contact.partner_id.id,
            [synced]: contact[synced],
            [`partner_${partner}`]: contact.partner_id[partner],
        });
        request.reject("odoo.exceptions.ValidationError", "Cannot save");
        expect(await pending).toBe(false);
        expect(await record.isDirty()).toBe(true);
        expect(await record.getChanges()).toEqual({ [edited]: value });
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}


test("Form save commits locally only after the journal accepts it", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, record } = await mountContactForm();
    forbidLegacyQueue(crm.offline);
    await record.update({ name: "Renewal" });
    const saving = record.save();
    const request = await wire.at(0);
    expect(record.dirty).toBe(true);
    expect(await crm.offline.keyedEntries(HANDLER)).toMatchObject([
        { key: request.params.offline.op, state: "pending" },
    ]);
    request.respond(new Response("Bad gateway", { status: 502 }));
    expect(await saving).toBe(true);
    expect(record.dirty).toBe(false);
    expect(record.data.name).toBe("Renewal");
    await animationFrame();
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
    expect.verifySteps([]);
});

async function prepareSavedForm() {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, model } = await mountContactForm();
    const store = await crm.getStore();
    await store.saveLead(RECORD_ID, {
        specification: model.crmFormLoad.specification,
        records: [contact],
    });
    const saving = crm.offline.submit(HANDLER, edit("Harbor North"));
    (await wire.at(0)).respond(Response.error());
    expect(await saving).toEqual({ queued: true });
    const read = Promise.withResolvers();
    after(() => read.resolve([structuredClone(contact)]));
    onRpc(LEAD, "web_read", () => read.promise);
    return { crm, model, store, wire };
}

test("Reopening a saved lead shows its pending edits in intake order without dirtying it", async () => {
    const { crm, model, store, wire } = await prepareSavedForm();
    const context = user.context;
    await crm.offline.submit(HANDLER, leadCall("web_save", [[RECORD_ID], {
        name: "Harbor West", expected_revenue: 50,
    }], { context }));
    await crm.offline.submit(HANDLER, leadCall("web_save", [[NEXT_ID], { name: "Other lead" }], { context }));
    await model.load({ resId: RECORD_ID });
    expect(model.root.data.name).toBe("Harbor West");
    expect(model.root.data.expected_revenue).toBe(undefined);
    expect(await model.root.isDirty()).toBe(false);
    expect((await store.getLead(RECORD_ID)).data.records[0].name).toBe(contact.name);
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
});

for (const scope of ["load", "owner"]) {
    test(`A saved form ignores pending edits after its ${scope} changes`, async () => {
        const { crm, model } = await prepareSavedForm();
        const fetched = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(() => release.resolve());
        patchWithCleanup(crm, {
            async getOverlays(token) {
                const entries = await super.getOverlays(token);
                fetched.resolve(entries);
                await release.promise;
                return entries;
            },
        });
        const reopening = model.load({ resId: RECORD_ID });
        expect(await fetched.promise).toMatchObject([{ state: "pending", uid: crm.owner.uid }]);
        if (scope === "owner") {
            crm.owner = { ...crm.owner, uid: crm.owner.uid + 1, epoch: "next-owner" };
            crm.state.ownerActive = false;
        } else {
            crm.beginLoad("view");
        }
        release.resolve();
        await reopening;
        expect(model.root.data.name).toBe("");
    });
}

test("Project only relations that the saved form can represent", () => {
    const data = { user_id: { id: 3, display_name: "Previous" }, tag_ids: [{ id: 1, display_name: "Hot", color: 3 }] };
    const choices = {
        user_id: new Map([[4, { id: 4, display_name: "Next" }]]),
        tag_ids: new Map([[2, { id: 2, display_name: "Cold" }]]),
    };
    const spec = { user_id: { fields: { display_name: {} } }, tag_ids: { fields: { display_name: {}, color: {} } } };
    expect(projectCrmSaveValues(data, { user_id: 4, tag_ids: [x2ManyCommands.link(2)] }, choices, spec))
        .toEqual({ user_id: { id: 4, display_name: "Next" } });
    expect(projectCrmSaveValues(data, { user_id: false, tag_ids: [x2ManyCommands.unlink(1)] }, choices, spec))
        .toEqual({ user_id: false, tag_ids: [] });
    expect(projectCrmSaveValues({ tag_ids: [1] }, { tag_ids: [x2ManyCommands.link(2)] }, choices, { tag_ids: {} }))
        .toEqual({ tag_ids: [1, 2] });
});

// An ended owner cannot rejoin the page's scope.
pauseTest(
    "Session expired",
    "odoo.http.session.SessionExpiredException",
    "session_expired",
    "Sign in again to send your changes"
);
