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
import {
    after, animationFrame, expect, getFixture, globals, mockSendBeacon, resize, test, unload, waitFor, waitUntil,
} from "@odoo/hoot";
import {
    contains,
    defineActions,
    defineModels,
    destroyApp,
    fields,
    findComponent,
    getService,
    makeTestApp,
    mockOffline,
    MockServer,
    mockService,
    models,
    mountView,
    mountWebClient,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { router } from "@web/core/browser/router";
import { ConnectionLostError, RPCError, rpc, rpcBus } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { ORM, x2ManyCommands } from "@web/core/orm_plugin";
import * as offlineScope from "@web/core/offline/offline_scope";
import { Registry } from "@web/core/registry";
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
        const owner = offlineScope.getBoundOfflineOwner();
        if (owner && storage.journal) {
            await storage.journal.clearIfEmpty(owner);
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
        ...(phone !== null && { isPhoneOrApp: () => phone }),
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
    storage.journal ??= await offlineScope.getOfflineJournal();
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
        expect(params.kwargs).toEqual({ context: user.context, specification: { priority: {} } });
        const keys = await journal.getKeys(owner);
        wrappedKey = keys.wrappedKey;
        expect(keys.queueKey.extractable).toBe(false);
        expect(wrappedKey.wrappedKey).toBeInstanceOf(ArrayBuffer);
        expect(keys.recoveryKey).toBe(undefined);
        return [{ id: 1, priority: "1" }];
    });
    expect(
        await offline.submit(CRM_OFFLINE_HANDLER, leadCall("web_save", args, { specification: { priority: {} } }))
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

function leadCall(method, args, kwargs = {}, kind = "call_kw") {
    return {
        kind,
        params: {
            model: LEAD, method, args,
            kwargs: { context: user.context, ...(method.startsWith("web_save") && { specification: {} }), ...kwargs },
        },
    };
}

function edit(name = "Renewal") {
    return leadCall("web_save", [[RECORD_ID], { name }], { specification: { name: {} } });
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
            const reject = (name, argument, { context = {}, args = [argument], responseId = id } = {}) => {
                const [code, message] = {
                    "werkzeug.exceptions.NotFound": [404, "404: Not Found"],
                    "odoo.http.session.SessionExpiredException": [100, "Odoo Session Expired"],
                    "odoo.http.session.CheckIdentityException": [100, "Odoo Session Expired"],
                }[name] ?? [0, "Odoo Server Error"];
                reply({ id: responseId, error: {
                    code, message,
                    data: { name, message: argument, arguments: args, context, timestamp: 1, debug: "" },
                } });
            };
            calls.push({
                id,
                url: new URL(request.url).pathname,
                params,
                respond: response.resolve,
                reply,
                succeed: (result) => reply({ result }),
                reject,
                refuse(name, argument, { code = argument, replay = false, context = {}, args } = {}) {
                    const reason = name === `${GUARD_ERROR}OfflineOperationRefused`
                        ? "guard"
                        : code === "NotFound"
                        ? "note"
                        : ["AccessDenied", "AccessError", "MissingError"].includes(code)
                        ? "target"
                        : "business";
                    const settled = context.crm_offline_settled || code === "stale" || code === "mismatch";
                    reject(name, argument, {
                        context: {
                            ...(!settled && { crm_offline_rejection: reason }),
                            ...context,
                            offline_refusal: { key: params.offline.op, code, replay },
                        },
                        args,
                    });
                },
            });
            return response.promise;
        },
        { pure: true }
    );
    after(() => {
        for (const call of calls) {
            call.respond(Response.error());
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
    ["Archive lead", "action_archive", [[41]], null],
    ["Unarchive lead", "action_unarchive", [[41]], null],
];

for (const [label, method, args, returned] of leadWrites) {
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
        const values = method === "web_save_multi" ? args[1] : [args[1]];
        const specification = values[0]?.stage_id
            ? { name: {}, stage_id: { fields: { display_name: {} } } }
            : { name: {} };
        const kwargs = { context: viewContext, ...(save && { specification }) };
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
        const names = { 41: "Harbor", 14: "Lakeside" };
        const result = save ? (args[0].length ? args[0] : [57]).map((id, index) => {
            const vals = values[method === "web_save_multi" ? index : 0];
            return {
                id, name: vals.name ?? names[id],
                ...(specification.stage_id && {
                    stage_id: { id: vals.stage_id, display_name: `Stage ${vals.stage_id}` },
                }),
            };
        }) : returned;
        request.succeed(result);
        expect(await pending).toEqual(result);
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

const wonEffect = {
    type: "rainbow_man", message: "Congratulations!", fadeout: "slow", img_url: "/web/static/img/smile.svg",
};
for (const [label, method, effect] of [
    ["Mark won", "action_set_won_rainbowman", wonEffect],
    ["Mark won no-op", "action_set_won_rainbowman"],
    ["Restore", "action_restore"],
]) {
    test(`${label} sends the final button context`, async () => {
        const guarded = `${GUARD}/call_button/${LEAD}/${method}`;
        const baseline = `/web/dataset/call_button/${LEAD}/${method}`;
        const wire = writesTo(guarded, baseline);
        const effects = [];
        mockService("effect", { add: (effect) => effects.push(effect) });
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
        request.succeed(effect ? { type: "ir.actions.act_window_close", effect } : false);
        await pending;
        expect(effects).toEqual(effect ? [effect] : []);
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

const noteRow = { id: 72, model: LEAD, res_id: RECORD_ID, body: ["markup", "<p>Call next week</p>"] };
const noteResult = { store_data: { "mail.message": [noteRow] }, message_id: noteRow.id };
for (const [label, route, makeIntent, result] of [
    ["Lost", LOST, () => {
        const params = { lead_ids: [41, 14], lost_reason_id: 3, lost_feedback: "Budget cut", context: { ...user.context, default_team_id: 11 } };
        return [{ kind: "lost", params }, { ...params, lead_ids: [14, 41] }];
    }, false],
    ["Note", NOTE, () => {
        const op = note({ ...user.context, mail_create_nosubscribe: true });
        return [op, op.params];
    }, noteResult],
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
test("Offline intake refuses online-only note and Lost inputs before journaling", async () => {
    const wire = writesTo(NOTE, LOST, "/mail/message/post");
    const { crm, journal } = await startReadyCrm();
    const notes = [
        ["attachment_ids", [17]],
        ["attachment_tokens", ["attachment-token"]],
        ["partner_ids", [14]],
        ["partner_cc_ids", [15]],
        ["partner_emails", ["note-to@example.test"]],
        ["partner_cc_emails", ["note-cc@example.test"]],
        ["role_ids", [3]],
        ["body", '<p><img src="data:image/png;base64,AAAA"></p>'],
    ].map(([field, value]) => {
        const operation = note();
        operation.params.post_data[field] = value;
        return operation;
    });
    const lost = { kind: "lost", params: { lead_ids: [RECORD_ID, NEXT_ID], context: user.context } };
    for (const operation of [...notes, lost]) {
        const result = await crm.offline.submit(HANDLER, { ...operation, intake: "offline" });
        expect(result.refused).toBe(true);
        expect(result.error).toBeInstanceOf(OfflineUnavailableError);
        expect(result.error.message).toBe("Needs a connection.");
    }
    expect(await journal.list(crm.owner)).toEqual([]);
    expect(wire.calls).toHaveLength(0);
});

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
        expect(request.params.kwargs).toEqual({ context: user.context, specification: { name: {} } });
        await animationFrame();
        expect(answered).toBe(false);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            { key: request.params.offline.op, state: "pending" },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
    } finally {
        request.succeed([{ id: RECORD_ID, name: "Renewal" }]);
        await pending;
    }
    expect(await pending).toEqual({ applied: true, result: [{ id: RECORD_ID, name: "Renewal" }] });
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
        expect(first.params.kwargs).toEqual({ context: user.context, specification: {} });
        const key = first.params.offline.op;
        const move = leadCall("web_save", [[key], { stage_id: 4 }]);
        expect(await offline.submit(HANDLER, { ...move, dependency: key })).toEqual({ queued: true });
        first.succeed({ offline_applied: {
            key, res_ids: { [LEAD]: withheld ? [] : [56] }, withheld,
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
            expect(second.params.kwargs).toEqual({ context: user.context, specification: {} });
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
    const entry = { key: "saved-key", value, creates: true };
    expect(crmOfflineOperations.classify({ entry, result: [{ id: NEXT_ID, name: "Next lead" }] }))
        .toEqual({ state: "retired" });
    expect(crmOfflineOperations.classify({
        entry, result: { offline_applied: { key: entry.key, res_ids: { [LEAD]: [56] }, withheld: false } },
    })).toEqual({ state: "retired", resId: 56 });
});

test("A waiting note caller gets the native guard error", async () => {
    const wire = writesTo(NOTE, "/mail/message/post");
    const { crm } = await startReadyCrm();
    const posting = crm.mail.doMessagePost(note().params).catch((error) => error);
    const attempt = await wire.at(0);
    const name = "werkzeug.exceptions.NotFound";
    const detail = "404 Not Found: The requested thread could not be found.";
    attempt.refuse(name, detail, { code: "NotFound", args: [] });
    const error = await posting;
    expect(error).toBeInstanceOf(RPCError);
    expect(error.exceptionName).toBe(name);
    expect(error.message).toBe("404: Not Found");
    expect(error.data.message).toBe(detail);
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
    expect(wire.calls.map(({ url }) => url)).toEqual([NOTE]);
});

const leadUnavailable = "This lead is no longer available to you.";
const refused = "Odoo refused this change. Open the lead when you're connected to see why.";
const connected = "This change has to be made while connected.";
const rejections = [
    ["Missing lead", edit, SAVE, "odoo.exceptions.MissingError", "Private lead name", "lead_unavailable", leadUnavailable],
    ["Hidden lead", edit, SAVE, "odoo.exceptions.AccessError", "Private lead name", "lead_unavailable", leadUnavailable],
    ["Missing note thread", note, NOTE, "werkzeug.exceptions.NotFound", "Private lead name", "lead_unavailable", leadUnavailable],
    ["Missing activity", feedback, FEEDBACK, "odoo.exceptions.MissingError", "Private activity name", "activity_unavailable", "This activity is no longer available to you."],
    ["Hidden activity", feedback, FEEDBACK, "odoo.exceptions.AccessError", "Private activity name", "activity_unavailable", "This activity is no longer available to you."],
    ["Activity done elsewhere", feedback, FEEDBACK, null, false, "activity_already_done", "This activity was already marked done. Your note was not added."],
    ["Business refusal", edit, SAVE, "odoo.exceptions.UserError", "Private lead name", "refused", refused],
    ["Business redirect", edit, SAVE, "odoo.exceptions.RedirectWarning", "Private lead name", "refused", refused],
    ["Invalid values", edit, SAVE, "odoo.exceptions.ValidationError", "Private lead name", "refused", refused],
    ["Durable subclass", edit, SAVE, "odoo.addons.crm.tests.CustomValidationError", "Private lead name", "refused", refused],
    [
        "State changed",
        () => leadCall("action_set_won_rainbowman", [[RECORD_ID]], { context: user.context }, "call_button"),
        WON, `${GUARD_ERROR}OfflineOperationRefused`, "state", "state",
        "This lead has changed, so this action no longer applies.",
    ],
    ["Onchange required", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "onchange", "onchange", connected],
    ["Unsafe path", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "unsafe", "unsafe", connected],
    ["Mismatched request", edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, "mismatch", "mismatch", "This change could not be matched with the one already recorded."],
    ...["invalid", "unsupported"].map((code) => [
        `Permanently ${code} request`, edit, SAVE, `${GUARD_ERROR}OfflineOperationRefused`, code, code,
        "The server could not process this change.",
    ]),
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
        await settle(offline, () => {
            if (error) {
                const code = error === `${GUARD_ERROR}OfflineOperationRefused`
                    ? payload
                    : error.endsWith(".CustomValidationError")
                    ? "ValidationError"
                    : error.split(".").at(-1);
                const guardError = error === `${GUARD_ERROR}OfflineOperationRefused`;
                request.refuse(error, payload, { code, ...(guardError ? {} : { args: [] }) });
            } else {
                request.succeed(payload);
            }
        });
        const [entry] = await offline.keyedEntries(HANDLER);
        expect(entry).toMatchObject({ key: request.params.offline.op, reason });
        const retryable = !["mismatch", "invalid", "unsupported"].includes(reason);
        expect(crmOfflineOperations.canRetry(entry)).toBe(retryable);
        if (!retryable) {
            expect((await offline.retryKeyed(HANDLER, entry.key)).refused).toBe(true);
        }
        expect(crmOfflineOperations.describe(entry)).toEqual({
            ...crmOfflineOperations.describe(pending), state: "rejected", reason, leadId: undefined,
        });
        expect(String(crmOfflineOperations.reason(reason))).toBe(copy);
        if (error && error !== `${GUARD_ERROR}OfflineOperationRefused`) {
            expect(JSON.stringify(entry)).not.toInclude(payload);
        }
        expect(wire.calls).toHaveLength(1);
    });
}

for (const error of ["builtins.RuntimeError", "odoo.exceptions.ValidationError"]) {
    test(`Unproven ${error} stays pending and resends with the original key`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, journal } = await startReadyCrm();
        const { offline } = crm;
        const waiting = offline.submit(HANDLER, edit());
        const first = await wire.at(0);
        const { op: key } = first.params.offline;
        await settle(offline, () => first.reject(error, "Private lead name"));
        expect(await waiting).toEqual({ queued: true });
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "pending" }]);
        expect(await journal.listTraces(crm.owner)).toMatchObject([
            { outcome: "server_error", acknowledged: false },
        ]);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect(wire.calls).toHaveLength(1);

        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const resend = await wire.at(1);
        expect(resend.params.offline).toMatchObject({ op: key, resend: true });
        await settle(offline, () => resend.succeed({ offline_applied: {
            key, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false,
        } }));
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE]);
    });
}

for (const code of ["unsafe", "onchange"]) {
    test(`An unproven ${code} refusal keeps an applied key pending until a receipt is allowed`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, journal, report } = await startReadyCrm();
        const { offline } = crm;
        const sending = offline.submit(HANDLER, { ...edit(), intake: "offline" });
        const first = await wire.at(0);
        const { op: key } = first.params.offline;
        await settle(offline, () => first.respond(new Response("Bad gateway", { status: 502 })));
        expect(await sending).toEqual({ queued: true });

        if (code === "unsafe") {
            report.unsafe_paths = ["crm.lead.web_save"];
        } else {
            report.onchange_fields = ["name"];
        }
        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const blocked = await wire.at(1);
        expect(blocked.params.offline).toMatchObject({ op: key, resend: true });
        await settle(offline, () => blocked.reject(`${GUARD_ERROR}OfflineOperationRefused`, code));
        expect(offline.getKeyedReadiness(HANDLER)).toBe(null);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "pending" }]);
        expect(await offline.discardKeyed(HANDLER, key)).toBe(false);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect(wire.calls).toHaveLength(2);

        report.unsafe_paths = [];
        report.onchange_fields = [];
        await offline.revalidateKeyed(HANDLER);
        const resend = await wire.at(2);
        expect(resend.params.offline).toMatchObject({ op: key, resend: true });
        await settle(offline, () => resend.succeed({ offline_applied: {
            key, res_ids: { [LEAD]: [RECORD_ID] }, withheld: false,
        } }));
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(await journal.listTraces(crm.owner)).toMatchObject([
            { outcome: "connection_lost", acknowledged: false },
            { outcome: code, acknowledged: false },
            { outcome: "retired", acknowledged: true },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE, SAVE]);
    });
}

for (const code of ["unsafe", "onchange"]) {
    test(`A settled ${code} create unblocks the next independent change without an ID`, async () => {
        const archive = `${GUARD}/call_kw/${LEAD}/action_archive`;
        const wire = writesTo(SAVE, archive, BASELINE);
        const { crm, journal, report } = await startReadyCrm();
        const { offline } = crm;
        const create = leadCall("web_save", [[], { name: "New opportunity" }]);
        const sending = offline.submit(HANDLER, { ...create, intake: "offline" });
        const first = await wire.at(0);
        const { op: key, journal: journalId } = first.params.offline;
        const move = leadCall("web_save", [[key], { stage_id: 4 }]);
        expect(await offline.submit(HANDLER, { ...move, dependency: key })).toEqual({ queued: true });
        expect(await offline.submit(HANDLER, leadCall("action_archive", [[NEXT_ID]]))).toEqual({ queued: true });
        const [, dependent, independent] = await offline.keyedEntries(HANDLER);
        expect(wire.calls).toHaveLength(1);
        await settle(offline, () => first.respond(Response.error()));
        expect(await sending).toEqual({ queued: true });

        if (code === "unsafe") {
            report.unsafe_paths = ["crm.lead.web_save"];
        } else {
            report.onchange_fields = ["name"];
        }
        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const retry = await wire.at(1);
        expect(retry.params.args).toEqual(first.params.args);
        expect(retry.params.offline).toMatchObject({ op: key, journal: journalId, seq: 1, resend: true });
        await settle(offline, () => retry.refuse(`${GUARD_ERROR}OfflineOperationRefused`, code, {
            replay: true, context: { crm_offline_settled: true },
        }));
        const tail = await wire.at(2);
        expect(tail.params.args).toEqual([[NEXT_ID]]);
        expect(tail.params.offline).toMatchObject({ op: independent.key, journal: journalId, seq: 3, settled: 1, resend: false });
        await settle(offline, () => tail.succeed(null));
        const [unavailable] = await offline.keyedEntries(HANDLER);
        expect(unavailable).toMatchObject({ key: dependent.key, state: "rejected", reason: "create_withheld" });
        expect(unavailable.value.request.params.args).toEqual(move.params.args);
        expect(await offline.keyedEntries(HANDLER)).toHaveLength(1);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect((await offline.retryKeyed(HANDLER, dependent.key)).refused).toBe(true);
        expect(await journal.listTraces(crm.owner)).toMatchObject([
            { outcome: "connection_lost", acknowledged: false },
            { outcome: "policy_settled", acknowledged: true },
            { outcome: "retired", acknowledged: true },
        ]);
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, SAVE, archive]);
    });
}

test("A recorded unsafe head does not hold back a later independent change", async () => {
    const archive = `${GUARD}/call_kw/${LEAD}/action_archive`;
    const wire = writesTo(SAVE, archive, BASELINE);
    const { crm, journal } = await startReadyCrm();
    const { offline } = crm;
    expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({ queued: true });
    const head = await wire.at(0);
    const key = head.params.offline.op;
    const next = leadCall("action_archive", [[NEXT_ID]]);
    expect(await offline.submit(HANDLER, { ...next, intake: "offline" })).toEqual({ queued: true });

    await settle(offline, () => head.refuse(`${GUARD_ERROR}OfflineOperationRefused`, "unsafe"));
    const tail = await wire.at(1);
    expect(tail.params.offline).toMatchObject({ seq: 2, settled: 0, resend: false });
    await settle(offline, () => tail.succeed(null));
    expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "rejected", reason: "unsafe" }]);
    expect(await journal.listTraces(crm.owner)).toMatchObject([
        { outcome: "unsafe", acknowledged: true },
        { outcome: "retired", acknowledged: true },
    ]);
    expect(wire.calls.map(({ url }) => url)).toEqual([SAVE, archive]);
});

function observeOwnerEnd(offline) {
    const ending = Promise.withResolvers();
    const { loader } = odoo;
    const dependencies = {
        "@web/core/offline/offline_scope": { ...offlineScope, endOfflineOwner: ending.resolve },
        "@web/core/registry": { registry: new Registry() },
        "@web/core/services": { services: new Set() },
    };
    const { OfflinePlugin } = loader.factories.get("@web/core/offline/offline_plugin").fn(
        (name) => dependencies[name] ?? loader.require(name)
    );
    patchWithCleanup(offline, { _receiveKeyed: OfflinePlugin.prototype._receiveKeyed });
    return ending.promise;
}

for (const [label, name, reason, copy] of [
    ["Session expired", "odoo.http.session.SessionExpiredException", "session_expired", "Sign in again to send your changes."],
    ["Identity check", "odoo.http.session.CheckIdentityException", "check_identity", "Confirm your identity to send your changes."],
    ["Owner mismatch", `${GUARD_ERROR}OfflineOwnerMismatch`, "owner_mismatch", "Sign in as yourself to send these changes."],
]) {
    test(`${label} pauses work without an unkeyed retry`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const { crm, journal } = await startReadyCrm();
        const { offline } = crm;
        const ending = reason === "session_expired" && observeOwnerEnd(offline);
        expect(await offline.submit(HANDLER, { ...edit(), intake: "offline" })).toEqual({ queued: true });
        const request = await wire.at(0);
        const responseId = reason === "owner_mismatch" ? undefined : null;
        await settle(offline, () => request.reject(name, "Sign in", { responseId }));
        const [trace] = await journal.listTraces(crm.owner);
        expect(trace.acknowledged).toBe(false);
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([
            { key: request.params.offline.op, state: "paused", reason },
        ]);
        if (ending) {
            await ending;
            expect(crm.ownerActive).toBe(true);
        }
        expect(String(crmOfflineOperations.reason(reason))).toBe(copy);
        await animationFrame();
        expect(wire.calls.map(({ url }) => url)).toEqual([SAVE]);
    });
}

test("Stale key does not return a business result", async () => {
    const wire = writesTo(SAVE);
    const { crm } = await startReadyCrm();
    const sending = crm.offline.submit(HANDLER, edit());
    const request = await wire.at(0);
    request.refuse(`${GUARD_ERROR}OfflineOperationRefused`, "stale");
    expect(await sending).toEqual({ queued: true });
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
});

test("A save with a missing or non-object specification is refused before intake", async () => {
    const wire = writesTo(SAVE, BASELINE);
    const { crm, journal } = await startReadyCrm();
    const { offline, owner } = crm;
    for (const specification of [undefined, null, [], "name"]) {
        const op = edit();
        op.params.kwargs.specification = specification;
        const answer = await submitCrmOperation(crm, offline, op, { send: () => rpc(BASELINE, op.params) });
        expect(answer).toMatchObject({ refused: true });
        expect(answer.error.message).toBe("The server could not process this change.");
    }
    expect(await journal.list(owner)).toEqual([]);
    expect(await journal.getKeys(owner)).toMatchObject({ queueKey: undefined });
    expect(wire.calls).toHaveLength(0);
});

test("A fenced refusal of a legacy malformed save releases the next journal entry", async () => {
    const wire = writesTo(SAVE);
    const { crm, journal } = await startReadyCrm();
    const { offline, owner } = crm;
    offline.setOffline(true);
    const later = edit("Later change");
    await offlineScope.prepareQueueKey(WRAP_KEY, { create: true });
    const malformed = edit();
    malformed.params.kwargs.specification = [];
    const legacy = await journal.intake(owner, {
        value: { ...crmOfflineOperations.prepare(malformed), name: HANDLER, intake: "online" },
    }, { assured: true });
    await journal.startTrace(owner, legacy.key);
    expect(await offline.submit(HANDLER, { ...later, intake: "offline" })).toEqual({ queued: true });
    offline.setOffline(false);
    await offline.revalidateKeyed(HANDLER);
    const first = await wire.at(0);
    expect(first.params.offline).toMatchObject({ op: legacy.key, resend: true });
    expect(first.params.kwargs.specification).toEqual([]);
    first.refuse(`${GUARD_ERROR}OfflineOperationRefused`, "unsupported", { replay: true });
    const next = await wire.at(1);
    expect(next.params.args).toEqual(later.params.args);
    await settle(offline, () => next.succeed([{ id: RECORD_ID, name: "Later change" }]));
    const [rejected] = await offline.keyedEntries(HANDLER);
    expect(rejected).toMatchObject({ key: legacy.key, state: "rejected", reason: "unsupported" });
    expect(crmOfflineOperations.canRetry(rejected)).toBe(false);
    expect((await offline.retryKeyed(HANDLER, legacy.key)).refused).toBe(true);
    expect(wire.calls).toHaveLength(2);
});

const saveReceipt = (key, resIds) => ({ offline_applied: { key, res_ids: resIds, withheld: false } });
for (const [label, reply, makeOperation = edit, url = SAVE] of [
    ["Parsed reply with no result or error", (request) => request.reply({})],
    ["Null JSON-RPC body", (request) => request.respond(new Response("null", { status: 200 }))],
    ["Reply with both a result and an error", (request) => request.reply({
        result: [{ id: RECORD_ID, name: "Renewal" }], error: null,
    })],
    ...[
        ["absent", () => undefined],
        ["non-numeric", String],
        ["foreign", (id) => id + 1],
    ].map(([label, responseId]) => [
        `Save result with reply ID: ${label}`, (request) => request.reply({
            id: responseId(request.id), result: [{ id: RECORD_ID, name: "Renewal" }],
        }),
    ]),
    ["Fenced stale refusal with a foreign reply ID", (request, key) => request.reject(
        `${GUARD_ERROR}OfflineOperationRefused`, "stale", {
            responseId: request.id + 1,
            context: { offline_refusal: { key, code: "stale", replay: false } },
        }
    )],
    ["Receipt for another key", (request) => request.succeed(saveReceipt(
        "89b21906-a49a-4d56-83f7-21c2a3eda448", { [LEAD]: [RECORD_ID] }
    ))],
    ["Receipt for another lead", (request, key) => request.succeed(saveReceipt(key, { [LEAD]: [NEXT_ID] }))],
    ["Receipt with malformed IDs", (request, key) => request.succeed(saveReceipt(key, { [LEAD]: RECORD_ID }))],
    ["Receipt mixed with another result", (request, key) => request.succeed({
        ...saveReceipt(key, { [LEAD]: [RECORD_ID] }), message_id: 11,
    })],
    ["Policy settlement without keyed proof", (request) => request.reject(
        `${GUARD_ERROR}OfflineOperationRefused`, "unsafe", { context: { crm_offline_settled: true } }
    )],
    ["Fenced refusal with the wrong outer code", (request, key) => request.reply({ error: {
        code: 200,
        message: "Odoo Server Error",
        data: { name: `${GUARD_ERROR}OfflineOperationRefused`, arguments: ["stale"],
            context: { offline_refusal: { key, code: "stale", replay: false } } },
    } })],
    ["Save result for another lead", (request) => request.succeed([{ id: NEXT_ID, name: "Another lead" }])],
    ["Save result without requested fields", (request) => request.succeed([{ id: RECORD_ID }])],
    ["Unexpected error", (request) => request.reject("builtins.RuntimeError", "Private lead name")],
    ["Unproven unsupported refusal", (request) => request.reject(`${GUARD_ERROR}OfflineOperationRefused`, "unsupported")],
    ["Unproven business refusal", (request) => request.reject("odoo.exceptions.ValidationError", "Private lead name")],
    ["Business refusal for another key", (request) => request.reject("odoo.exceptions.ValidationError", "Private lead name", {
        context: { offline_refusal: { key: "89b21906-a49a-4d56-83f7-21c2a3eda448", code: "ValidationError", replay: false } },
    })],
    ["Note result without a message ID", (request) => request.succeed({ store_data: {} }), note, NOTE],
    ...[
        ["empty store data", {}],
        ["another message ID", { "mail.message": [{ ...noteRow, id: noteRow.id + 1 }] }],
        ["another lead's message", { "mail.message": [{ ...noteRow, res_id: RECORD_ID + 1 }] }],
    ].map(([label, store_data]) => [
        `Note result with ${label}`, (request) => request.succeed({ ...noteResult, store_data }), note, NOTE,
    ]),
]) {
    test(`${label} leaves work pending for a same-key resend`, async () => {
        const baseline = url === NOTE ? "/mail/message/post" : BASELINE;
        const wire = writesTo(url, baseline);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        forbidLegacyQueue(offline);
        const operation = makeOperation();
        const sending = submitCrmOperation(crm, offline, operation, { send: () => rpc(baseline, operation.params) });
        const request = await wire.at(0);
        const key = request.params.offline.op;
        expect(request.params).toEqual({ ...operation.params, offline: request.params.offline });
        reply(request, key);
        expect(await sending).toMatchObject({ queued: true, entry: { key } });
        await waitUntil(() => offline.isOffline());
        expect(await offline.keyedEntries(HANDLER)).toMatchObject([{ key, state: "pending" }]);
        expect((await offline.retryKeyed(HANDLER, key)).refused).toBe(true);
        expect(wire.calls.map(({ url }) => url)).toEqual([url]);

        offline.setOffline(false);
        await offline.revalidateKeyed(HANDLER);
        const resend = await wire.at(1);
        expect(resend.params.offline).toMatchObject({ op: key, resend: true });
        if (url === SAVE) {
            expect(resend.params.args).toEqual(request.params.args);
            expect(resend.params.kwargs).toEqual({ context: user.context, specification: {} });
        } else {
            expect(resend.params).toEqual({ ...operation.params, offline: resend.params.offline });
        }
        await settle(offline, () => resend.succeed(url === NOTE ? noteResult : [{ id: RECORD_ID }]));
        expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls.map(({ url }) => url)).toEqual([url, url]);
        expect.verifySteps([]);
    });
}

for (const replay of [false, true]) {
    test(replay ? "Replayed unlink refusal stays safe in Review" : "First unlink refusal preserves the native error", async () => {
        const url = `${GUARD}/call_kw/${LEAD}/web_unlink`;
        const wire = writesTo(url, `/web/dataset/call_kw/${LEAD}/web_unlink`);
        const { crm } = await startReadyCrm();
        const { offline } = crm;
        const orm = makeCrmKeyedOrm(getService(ORM), { offlinePlugin: offline }, { crmOffline: crm });
        const sending = orm.call(LEAD, "web_unlink", [[RECORD_ID]]).catch((error) => error);
        const first = await wire.at(0);
        expect(first.params).toMatchObject({ model: LEAD, method: "web_unlink", args: [[RECORD_ID]] });
        const key = first.params.offline.op;
        if (replay) {
            first.respond(Response.error());
            expect(await sending).toBe(true);
            await waitUntil(() => offline.isOffline());
            offline.setOffline(false);
            await offline.revalidateKeyed(HANDLER);
            const resend = await wire.at(1);
            expect(resend.params.offline).toMatchObject({ op: key, resend: true });
            await settle(offline, () => resend.refuse("odoo.exceptions.ValidationError", "", {
                code: "ValidationError", replay: true,
            }));
            const [entry] = await offline.keyedEntries(HANDLER);
            expect(entry).toMatchObject({ key, state: "rejected", reason: "refused", retryable: true });
            expect(crmOfflineOperations.describe(entry).leadId).toBe(undefined);
            expect(String(crmOfflineOperations.reason(entry.reason))).toBe(refused);
        } else {
            const name = "odoo.addons.web.models.models.UnlinkBlockedError";
            const message = "The operation cannot be completed: this record is used by Calendar Event";
            const context = {
                archivable: true, model_name: "Calendar Event", res_model: LEAD,
                res_ids: [RECORD_ID], blocked_ids: [RECORD_ID],
            };
            first.refuse(name, message, { code: "ValidationError", context });
            const error = await sending;
            expect(error).toBeInstanceOf(RPCError);
            expect(error.exceptionName).toBe(name);
            expect(error.code).toBe(0);
            expect(error.message).toBe("Odoo Server Error");
            expect(error.data).toMatchObject({
                name, message, arguments: [message], context: {
                    ...context, crm_offline_rejection: "business",
                    offline_refusal: { key, code: "ValidationError", replay: false },
                },
            });
            expect(await offline.keyedEntries(HANDLER)).toEqual([]);
        }
        expect(wire.calls.map(({ url }) => url)).toEqual(replay ? [url, url] : [url]);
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
        const sending = orm.rpc(`/web/dataset/call_kw/${LEAD}/${method}`, op.params).catch((error) => {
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
    await expect(orm.webSave(LEAD, [RECORD_ID], { name: "Renewal" }, { specification: { name: {} } })).rejects.toThrow(
        "Change this from the lead while you're offline."
    );
    await animationFrame();
    expect(wire.calls).toEqual([]);
    expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
});

const partner = { id: 64, display_name: "Buyer", email: "buyer@example.invalid", phone: "5550120" };
const contact = {
    id: RECORD_ID,
    name: "Harbor",
    email_from: "lead@example.invalid",
    phone: "5550101",
    partner_email_update: true,
    partner_phone_update: true,
    partner_id: { id: partner.id, display_name: partner.display_name },
};

async function mountContactForm({ phone = true, readPartner } = {}) {
    onRpc(LEAD, "web_read", () => [structuredClone(contact)]);
    onRpc("res.partner", "read", ({ args, kwargs }) => {
        if (args[0].includes(partner.id)) {
            return readPartner
                ? readPartner(args, kwargs)
                : [{ id: partner.id, ...Object.fromEntries(args[1].map((field) => [field, partner[field]])) }];
        }
    });
    let view;
    const { crm } = await startReadyCrm({
        phone,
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
    const { model } = form;
    if (phone && !readPartner) {
        await waitUntil(() => model.getCrmPartnerSnapshot(model.root)?.values);
    }
    return { crm, record: model.root, model };
}

for (const mode of ["protected", "partner unreadable", "degrades while waiting", "unprotected desktop"]) {
    test(`Form save with an unresolved partner snapshot: ${mode}`, async () => {
        const wire = writesTo(SAVE, BASELINE);
        const read = Promise.withResolvers();
        const requested = Promise.withResolvers();
        const phone = mode !== "unprotected desktop";
        const { crm, record } = await mountContactForm({
            phone,
            readPartner(args, kwargs) {
                expect.step("partner read");
                requested.resolve({ args, kwargs });
                return read.promise;
            },
        });
        after(() => read.resolve([]));
        if (phone) {
            const { args, kwargs } = await requested.promise;
            expect(args).toEqual([[partner.id], ["email", "phone"]]);
            expect(kwargs.context.allowed_company_ids).toEqual(user.context.allowed_company_ids);
        }
        patchWithCleanup(record.model.hooks, {
            onWillSaveRecord(...args) {
                expect.step("save started");
                return super.onWillSaveRecord(...args);
            },
        });
        patchWithCleanup(crm.offline, {
            submit(...args) {
                expect.step("journal intake");
                return super.submit(...args);
            },
        });
        await record.update({ name: "Renewal" });
        const saving = record.save();
        if (phone) {
            await animationFrame();
            expect.verifySteps(["partner read", "save started"]);
            expect(wire.calls).toEqual([]);
            expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        }
        if (mode === "degrades while waiting") {
            crm.offline.setOffline(true);
            expect(await saving).toBe(true);
            expect.verifySteps(["journal intake"]);
            const [entry] = await crm.offline.keyedEntries(HANDLER);
            expect(entry.value).toMatchObject({ intake: "offline", expect: {
                partner_id: partner.id, email_from: contact.email_from, phone: contact.phone,
            } });
            expect(Object.keys(entry.value.expect)).toHaveLength(3);
            expect(wire.calls).toEqual([]);
            return;
        }
        if (phone) {
            read.resolve(mode === "protected" ? [{ id: partner.id, email: false, phone: "" }] : []);
        }
        const request = await wire.at(0);
        expect(request.url).toBe(phone ? SAVE : BASELINE);
        expect(request.params.args).toEqual([[RECORD_ID], {
            name: "Renewal", email_from: contact.email_from, phone: contact.phone,
        }]);
        if (phone) {
            expect(request.params.offline.expect).toEqual({
                partner_id: partner.id,
                email_from: contact.email_from,
                phone: contact.phone,
                ...(mode === "protected" && { partner_email: "", partner_phone: "" }),
            });
        } else {
            expect(request.params.offline).toBe(undefined);
        }
        request.succeed([{ ...contact, name: "Renewal" }]);
        expect(await saving).toBe(true);
        expect.verifySteps(phone ? ["journal intake"] : ["save started"]);
        expect(wire.calls).toHaveLength(1);
    });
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
        const partnerField = synced === "phone" ? "phone" : "email";
        expect(request.url).toBe(SAVE);
        expect(request.params.args).toEqual([[RECORD_ID], { [edited]: value, [synced]: contact[synced] }]);
        expect(request.params.offline.expect).toEqual({
            partner_id: contact.partner_id.id,
            [synced]: contact[synced],
            [`partner_${partnerField}`]: partner[partnerField],
        });
        request.refuse("odoo.exceptions.ValidationError", "Cannot save", { code: "ValidationError" });
        expect(await pending).toBe(false);
        expect(await record.isDirty()).toBe(true);
        expect(await record.getChanges()).toEqual({ [edited]: value });
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect(wire.calls).toHaveLength(1);
    });
}

for (const [label, dirty, degraded, busy, blocked] of [
    ["degraded", true, true, null, true],
    ["current owner busy", true, false, "current", true],
    ["other owner busy", true, false, "other", false],
    ["healthy", true, false, null, false],
    ["clean phone form with partner sync", false, false, null, false],
]) {
    test(`CRM form beforeunload: ${label}`, async () => {
        const beacons = [];
        mockSendBeacon((url, body) => {
            beacons.push({ url, body });
            return true;
        });
        const wire = writesTo(SAVE, BASELINE);
        const { crm, record } = await mountContactForm();
        forbidLegacyQueue(crm.offline);
        const { db, uid } = crm.owner;
        const busyKey = `crm_offline_busy:${db}:${busy === "other" ? uid + 1 : uid}`;
        expect(browser.localStorage.getItem(`crm_offline_busy:${db}:${uid}`)).toBe(null);
        if (busy) {
            browser.localStorage.setItem(busyKey, "1");
            after(() => browser.localStorage.removeItem(busyKey));
        }
        if (dirty) {
            await record.update({ name: "Draft name" });
        }
        expect(record.isNew).toBe(false);
        expect(record.dirty).toBe(dirty);
        expect(record.data).toMatchObject({ partner_email_update: true, partner_phone_update: true });
        crm.state.crmLost = degraded;
        expect(crm.offline.isOffline()).toBe(false);

        const [event] = await unload();
        await animationFrame();
        expect(event.defaultPrevented).toBe(blocked);
        expect(record.dirty).toBe(blocked);
        expect(await record.getChanges()).toEqual(blocked ? { name: "Draft name" } : {});
        expect(beacons).toHaveLength(dirty && !blocked ? 1 : 0);
        if (beacons.length) {
            const [{ url, body }] = beacons;
            expect(url).toBe(BASELINE);
            expect(JSON.parse(await body.text())).toEqual({
                jsonrpc: "2.0", method: "call", params: {
                    model: LEAD, method: "web_save",
                    args: [[RECORD_ID], { name: "Draft name", email_from: contact.email_from, phone: contact.phone }],
                    kwargs: { context: record.context, specification: {} },
                },
            });
        }
        expect(wire.calls).toEqual([]);
        expect(await crm.offline.keyedEntries(HANDLER)).toEqual([]);
        expect.verifySteps([]);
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

async function callStockLeadModel(method, args, kwargs) {
    const { fetch } = globals;
    const response = await fetch(`/web/dataset/call_kw/${LEAD}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "call", params: { model: LEAD, method, args, kwargs },
        }),
    });
    const { result, error } = await response.json();
    if (!response.ok || error || !result) {
        throw new Error(error?.data?.message ?? `CRM ${method} failed (${response.status})`);
    }
    return result;
}

test("A phone full-form create with a lost reply returns to its pending pipeline card", async () => {
    await resize({ width: 375, height: 667 });
    serverState.lang = "en_US";
    serverState.timezone = "UTC";
    const setOffline = mockOffline();
    const actionContext = { default_type: "opportunity" };
    const { value: { stage_id: stage } } = await callStockLeadModel("onchange", [[], {}, [], {
        type: {}, user_id: {}, team_id: {}, stage_id: { fields: { display_name: {} } },
    }], { context: actionContext });
    class PipelineStage extends models.Model {
        _name = "crm.stage";
        name = fields.Char();
        sequence = fields.Integer();
        fold = fields.Boolean();
        _records = [{ id: stage.id, name: stage.display_name, sequence: 1 }];
    }
    class PipelineLead extends models.ServerModel {
        _name = LEAD;
        stage_id = fields.Many2one({ relation: "crm.stage" });
        _records = [{ id: RECORD_ID, name: "Harbor", type: "opportunity", stage_id: stage.id }];
        _views = {
            kanban: `<kanban js_class="crm_kanban" default_group_by="stage_id" quick_create="0">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            search: "<search/>",
        };
    }
    defineModels([PipelineStage, PipelineLead]);
    const actionId = 19;
    defineActions([{
        id: actionId, xml_id: "crm.crm_lead_action_pipeline", path: "crm", name: "Pipeline",
        res_model: LEAD, views: [[false, "kanban"], [false, "form"]], cache: true,
        context: actionContext,
    }]);
    const stock = await callStockLeadModel("get_views", [], {
        views: [[false, "form"]], options: { mobile: true },
        context: { form_view_ref: "crm.crm_lead_view_form" },
    });
    onRpc(LEAD, "get_views", ({ kwargs }) => {
        if (kwargs.views.some(([, viewType]) => viewType === "form")) {
            const otherViews = kwargs.views.filter(([, type]) => type !== "form");
            const { models, views } = MockServer.env[LEAD].get_views(otherViews, kwargs.options);
            return {
                models: { ...models, ...stock.models, [LEAD]: {
                    fields: { ...models[LEAD]?.fields, ...stock.models[LEAD].fields },
                } },
                views: { ...views, ...stock.views },
            };
        }
    });
    onRpc("crm.lost.reason", "search_read", () => []);
    const defaults = [];
    onRpc(LEAD, "onchange", ({ args, kwargs }) => {
        if (!args[2].length) {
            defaults.push({ args, context: kwargs.context });
        }
        return callStockLeadModel("onchange", args, kwargs);
    });
    const reads = [];
    const writes = [];
    const inspectLeadRpc = ({ detail: { url, data } }) => {
        if (data.params?.model !== LEAD) {
            return;
        }
        if (data.params.method === "web_read") {
            reads.push(...data.params.args[0]);
        } else if (["web_save", "web_save_multi", "create", "write"].includes(data.params.method)) {
            writes.push(url);
        }
    };
    rpcBus.addEventListener("RPC:REQUEST", inspectLeadRpc);
    after(() => rpcBus.removeEventListener("RPC:REQUEST", inspectLeadRpc));
    const wire = writesTo(SAVE, BASELINE);
    let client;
    const { crm, journal } = await startReadyCrm({ phone: null, async mount() { client = await mountWebClient(); } });
    forbidLegacyQueue(crm.offline);
    expect(crm.isPhoneOrApp()).toBe(true);
    const action = getService("action");
    await action.doAction(actionId);
    await waitUntil(() => crm.state.pipelines.some((pipeline) => pipeline.actionId === actionId));
    await contains(".o-kanban-button-new").click();
    await waitFor(".o_lead_opportunity_form");
    const form = findComponent(client, (component) => component.model?.root?.resModel === LEAD && component.model.root.isNew);
    const { root: record } = form.model;
    expect(defaults).toHaveLength(1);
    expect(defaults[0].args.slice(0, 3)).toEqual([[], {}, []]);
    expect(defaults[0].context).toMatchObject({ default_type: "opportunity" });
    expect(record.data).toMatchObject({ type: "opportunity", active: true, stage_id: { id: stage.id } });
    expect(record.data.company_id.id).toBeOfType("number");
    expect(record.data.automated_probability).toBeOfType("number");
    expect(record.isNew).toBe(true);
    await contains('.o_lead_opportunity_form .o_field_widget[name="name"] textarea').edit("Phone renewal", { confirm: "tab" });

    const saving = contains(".o_form_button_save").click();
    const request = await wire.at(0);
    expect(request.url).toBe(SAVE);
    expect(request.params.args).toEqual([[], { name: "Phone renewal" }]);
    expect(request.params.kwargs).toMatchObject({ context: { default_type: "opportunity" }, specification: { name: {} } });
    const key = request.params.offline.op;
    expect(await journal.list(crm.owner)).toMatchObject([{ key, creates: true, state: "pending" }]);
    const preview = '[data-crm-offline-action="pending_lead"]';
    expect(preview).toHaveCount(0);
    const offline = setOffline(true);
    request.respond(Response.error());
    await Promise.all([offline, saving]);

    await waitFor(preview);
    expect(preview).toHaveCount(1);
    expect(preview).toHaveText("Phone renewal");
    expect(`.o_kanban_record:has(${preview}) .o_crm_offline_card_status`).toHaveText("Waiting to send");
    expect(".o_lead_opportunity_form").toHaveCount(0);
    expect(action.currentController.view.type).toBe("kanban");
    const pipeline = findComponent(client, (component) => component.model?.root?.isGrouped)?.model.root;
    const pending = pipeline.records.find((lead) => lead.crmPlaceholder === key);
    expect(pending.id).toBe(key);
    expect(Number.isInteger(pending.resId)).toBe(false);
    expect(record.resId).toBe(false);
    expect(record.dirty).toBe(false);
    expect(router.current.resId).toBe(undefined);
    expect(reads.every((id) => id === RECORD_ID)).toBe(true);
    expect(form.model.crmFormState.pendingCreate).toBe(key);
    expect(await journal.list(crm.owner)).toMatchObject([{ key, creates: true, state: "pending" }]);
    expect(writes).toEqual([SAVE]);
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
