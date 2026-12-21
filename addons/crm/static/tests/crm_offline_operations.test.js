import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
} from "@crm/offline/crm_offline_capabilities";
import { CRM_OFFLINE_HANDLER } from "@crm/offline/crm_offline_operations";
import { after, animationFrame, expect, getFixture, globals, test, waitUntil } from "@odoo/hoot";
import {
    destroyApp,
    getService,
    makeTestApp,
    mockService,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { getOfflineJournal } from "@web/core/offline/offline_scope";
import { user } from "@web/core/user";
import { session } from "@web/session";

const WRAP_KEY = "12".repeat(32);
const OTHER_WRAP_KEY = "34".repeat(32);
const WRITE_FACTS = { canWrite: true, recordKnown: true };

defineCrmModels();

async function startReadyCrm() {
    const crypto = Reflect.get(globals, "crypto", window);
    const factory = Reflect.get(globals, "indexedDB", window);
    const locks = Reflect.get(globals, "navigator", window).locks;
    const open = factory.open.bind(factory);
    const prefix = `hoot-crm-key-${crypto.randomUUID()}-`;
    const databases = new Set();
    const connections = new Set();
    patchWithCleanup(browser, {
        get crypto() {
            return crypto;
        },
    });
    patchWithCleanup(browser.navigator.locks, {
        request(name, ...args) {
            return locks.request(prefix + name, ...args);
        },
    });
    patchWithCleanup(factory, {
        open(name, ...args) {
            if (name !== "offline_queue" && name !== "crm_offline") {
                return open(name, ...args);
            }
            const scopedName = prefix + name;
            databases.add(scopedName);
            const request = open(scopedName, ...args);
            request.addEventListener("success", () => connections.add(request.result));
            return request;
        },
    });
    after(async () => {
        (await getOfflineJournal())?.close();
        for (const connection of connections) {
            connection.close();
        }
        for (const name of databases) {
            await new Promise((resolve, reject) => {
                const request = factory.deleteDatabase(name);
                request.onsuccess = resolve;
                request.onerror = () => reject(request.error);
            });
        }
    });
    const report = {
        ready: true,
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
        registry_hash: session.registry_hash,
        user_companies: {
            allowed_companies: Object.fromEntries(
                serverState.companies.map((company) => [company.id, company])
            ),
            current_company: serverState.companies[0].id,
        },
    }));
    mockService("crm_offline", { isPhoneOrApp: () => true });
    await makeTestApp();
    const crm = getService("crm_offline");
    await crm.initialization;
    return { crm, journal: await getOfflineJournal(), report };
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
