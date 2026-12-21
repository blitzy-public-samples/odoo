import { after, expect, globals, mockLocation, test, tick } from "@odoo/hoot";
import { Component, EventBus, xml } from "@odoo/owl";
import {
    contains,
    getService,
    makeMockServer,
    makeTestApp,
    mockService,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { Crypto, importReadKey, unwrapQueueKey, wrapQueueKey } from "@web/core/crypto";
import { jsToPyLocale } from "@web/core/l10n/utils";
import { rpc } from "@web/core/network/rpc";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import * as offlineScope from "@web/core/offline/offline_scope";
import { Registry } from "@web/core/registry";
import "@web/core/session/check_identity";
import { user } from "@web/core/user";
import {
    _OriginalIndexedDB as IndexedDB,
    VERSION_KEY,
    VERSION_TABLE,
} from "@web/core/utils/indexed_db";
import { session } from "@web/session";
import "@web/core/network/rpc_cache";
import "@web/webclient/user_menu/user_menu_items";

const READ_SECRET = "01".repeat(32);
const NEXT_READ_SECRET = "02".repeat(32);
const WRAP_SECRET = "03".repeat(32);
const OTHER_WRAP_SECRET = "04".repeat(32);
const SCOPE = "@web/core/offline/offline_scope";
const BOOT_EPOCH = "data-odoo-offline-epoch";
const ROOT_SCOPE = "/odoo";
const CHANNEL = "odoo-offline-scope";
const nativeIndexedDBModule = { IndexedDB, VERSION_KEY, VERSION_TABLE };

function pageModule(name, overrides) {
    const { loader } = odoo;
    return loader.factories
        .get(name)
        .fn((dependency) =>
            Object.hasOwn(overrides, dependency)
                ? overrides[dependency]
                : loader.require(dependency)
        );
}

function attribute(element, name, value) {
    const previous = element.getAttribute(name);
    after(() => {
        if (previous === null) {
            element.removeAttribute(name);
        } else {
            element.setAttribute(name, previous);
        }
    });
    element.setAttribute(name, value);
}

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("Test database is still open"));
    });
}

function nativeStorage() {
    const crypto = Reflect.get(globals, "crypto", window);
    const indexedDB = Reflect.get(globals, "indexedDB", window);
    const prefix = `hoot-offline-scope-${crypto.randomUUID()}-`;
    const databases = new Set();
    const journals = [];
    const channels = [];
    const BroadcastChannel = browser.BroadcastChannel;
    const translate = (name) => {
        databases.add(prefix + name);
        return prefix + name;
    };
    patchWithCleanup(browser, {
        crypto,
        BroadcastChannel: class extends BroadcastChannel {
            constructor(name) {
                super(prefix + name);
                channels.push(this);
            }
        },
        indexedDB: {
            open: (name, ...args) => indexedDB.open(translate(name), ...args),
            deleteDatabase: (name) => indexedDB.deleteDatabase(translate(name)),
        },
    });
    after(async () => {
        for (const journal of journals.reverse()) {
            journal?.close();
        }
        for (const channel of channels) {
            channel.close();
        }
        await Promise.all(
            [...databases].map((name) => requestResult(indexedDB.deleteDatabase(name)))
        );
    });
    return {
        async journal(scope) {
            const journal = await scope.getOfflineJournal();
            journals.push(journal);
            return journal;
        },
        async records(store) {
            const db = await requestResult(indexedDB.open(translate("offline_queue")));
            try {
                return await requestResult(db.transaction(store).objectStore(store).getAll());
            } finally {
                db.close();
            }
        },
    };
}

function newPage() {
    const pageRegistry = new Registry();
    const scope = pageModule(SCOPE, {
        "@web/core/browser/browser": {
            browser: new Proxy(browser, {
                get(target, key) {
                    return key === "location" ? mockLocation : Reflect.get(target, key, target);
                },
            }),
        },
        "@web/core/registry": { registry: pageRegistry },
        "@web/core/utils/indexed_db": nativeIndexedDBModule,
        "@web/core/network/rpc": { rpc, rpcBus: new EventBus() },
    });
    return { scope, pageRegistry };
}

function onlineIdentity(db = "scope_test", uid = 27, readSecret = READ_SECRET) {
    serverState.db = db;
    serverState.userId = uid;
    patchWithCleanup(session, { browser_cache_secret: readSecret });
}

function workerBoundary({ controlled = false, postMessage = () => {}, registrations = [] } = {}) {
    const serviceWorker = Object.assign(new EventTarget(), {
        controller: controlled ? { postMessage } : null,
        getRegistrations: async () => registrations,
    });
    patchWithCleanup(browser.navigator, { serviceWorker });
    return serviceWorker;
}

function sessionInfo(overrides = {}) {
    return {
        db: session.db,
        uid: user.userId,
        is_internal_user: true,
        registry_hash: session.registry_hash,
        user_companies: { current_company: 1, allowed_companies: { 1: {}, 3: {} } },
        ...overrides,
    };
}

test("Read keys interoperate with the hex codec and queue keys unwrap as non-extractable", async () => {
    nativeStorage();
    const value = { name: "Draft opportunity" };
    const key = await importReadKey(READ_SECRET);
    const legacyCodec = new Crypto(READ_SECRET);
    const keyCodec = new Crypto(key);
    const legacyCiphertext = await legacyCodec.encrypt(value);
    const keyCiphertext = await keyCodec.encrypt(value);
    expect(key.extractable).toBe(false);
    expect(legacyCiphertext.iv).toHaveLength(12);
    expect(keyCiphertext.iv).toHaveLength(12);
    expect(keyCiphertext.iv).not.toEqual(legacyCiphertext.iv);
    expect(await keyCodec.decrypt(legacyCiphertext)).toEqual(value);
    expect(await legacyCodec.decrypt(keyCiphertext)).toEqual(value);

    const queueKey = await browser.crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        true,
        ["encrypt", "decrypt"]
    );
    const wrapped = structuredClone(await wrapQueueKey(queueKey, WRAP_SECRET));
    const recovered = await unwrapQueueKey(wrapped, WRAP_SECRET);
    expect(wrapped.iv).toHaveLength(12);
    expect(recovered.extractable).toBe(false);
    expect(await new Crypto(recovered).decrypt(await new Crypto(queueKey).encrypt(value))).toEqual(
        value
    );
    expect(await unwrapQueueKey(wrapped, OTHER_WRAP_SECRET).catch((error) => error.name)).toBe(
        "OperationError"
    );
});

test("Online pages join the same epoch and a different user or database ends it", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    patchWithCleanup(session, { uid: undefined });
    const { scope: first } = newPage();
    const journal = await storage.journal(first);
    const owner = await first.registerOnlineOwner();
    expect(owner).toMatchObject({ db: "scope_test", uid: 27, state: "active" });
    expect(await first.getReadKey()).toBeInstanceOf(CryptoKey);
    expect(await first.prepareQueueKey(WRAP_SECRET)).toBeInstanceOf(CryptoKey);

    const { scope: same } = newPage();
    await storage.journal(same);
    expect(await same.registerOnlineOwner()).toEqual(owner);
    expect(await same.isOwnerActive(owner)).toBe(true);
    const purge = Promise.withResolvers();
    after(same.registerPurge(purge.resolve));

    onlineIdentity("scope_test", 28);
    const { scope: differentUser } = newPage();
    await storage.journal(differentUser);
    const otherOwner = await differentUser.registerOnlineOwner();
    expect(otherOwner.uid).toBe(28);
    expect(otherOwner.epoch).not.toBe(owner.epoch);
    expect(await same.getQueueKey()).toBe(null);
    expect(await purge.promise).toEqual(owner);
    expect(await differentUser.getQueueKey()).toBe(null);
    expect((await storage.records("keys")).filter((key) => key instanceof CryptoKey)).toHaveLength(
        1
    );

    onlineIdentity("other_db", 28);
    const { scope: differentDb } = newPage();
    await storage.journal(differentDb);
    const dbOwner = await differentDb.registerOnlineOwner();
    expect(dbOwner.db).toBe("other_db");
    expect(dbOwner.epoch).not.toBe(otherOwner.epoch);
    expect(await differentUser.getReadKey()).toBe(null);
    expect(await journal.getActiveOwner()).toEqual(dbOwner);
});

test("Only the same owner recovers queued work after signing in with a new read secret", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    const oldReadKey = await scope.getReadKey();
    const snapshot = await new Crypto(oldReadKey).encrypt({ name: "Saved lead" });
    const operation = { name: "Queued lead" };
    expect(oldReadKey.extractable).toBe(false);
    expect((await scope.prepareQueueKey(WRAP_SECRET)).extractable).toBe(false);
    await journal.intake(owner, { value: operation }, { assured: true });
    await scope.endOfflineOwner();
    expect(await scope.getActiveOwner()).toBe(null);
    expect(await scope.getReadKey()).toBe(null);
    expect(await scope.getQueueKey()).toBe(null);
    expect(await scope.registerOnlineOwner()).toBe(null);
    await expect(journal.setBootReady(owner, ROOT_SCOPE)).rejects.toThrow();

    const stored = await storage.records("keys");
    expect(stored).toHaveLength(2);
    expect(stored.some((record) => record.wrappedKey instanceof ArrayBuffer)).toBe(true);

    expect(stored.every((record) => typeof record === "number" || record.iv?.length === 12)).toBe(
        true
    );

    for (const [db, uid] of [
        ["scope_test", 28],
        ["other_db", 27],
    ]) {
        onlineIdentity(db, uid);
        const { scope: other } = newPage();
        await storage.journal(other);
        const active = await other.registerOnlineOwner();
        expect(await other.prepareQueueKey(WRAP_SECRET, { create: false })).toBe(null);
        expect(await journal.list(active)).toEqual([]);
    }

    onlineIdentity("scope_test", 27, NEXT_READ_SECRET);
    const { scope: signedIn } = newPage();
    await storage.journal(signedIn);
    const renewed = await signedIn.registerOnlineOwner();
    expect(renewed.epoch).not.toBe(owner.epoch);
    expect(await signedIn.getQueueKey()).toBe(null);
    expect(await signedIn.prepareQueueKey(OTHER_WRAP_SECRET, { create: false })).toBe(null);
    expect((await signedIn.prepareQueueKey(WRAP_SECRET, { create: false })).extractable).toBe(
        false
    );
    expect((await journal.list(renewed)).map(({ value }) => value)).toEqual([operation]);
    expect(
        await new Crypto(await signedIn.getReadKey()).decrypt(snapshot).catch((error) => error.name)
    ).toBe("OperationError");
});

test("An offline shell can bind only the active epoch for its identity", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope: online } = newPage();
    const journal = await storage.journal(online);
    const owner = await online.registerOnlineOwner();
    attribute(document.documentElement, BOOT_EPOCH, owner.epoch);
    patchWithCleanup(session, { browser_cache_secret: undefined });

    const { scope: offline } = newPage();
    await storage.journal(offline);
    expect(offline.getOfflineBootEpoch()).toBe(owner.epoch);
    expect(await offline.registerOnlineOwner()).toBe(null);
    expect(await offline.getActiveOwner()).toEqual(owner);
    expect((await offline.getReadKey()).extractable).toBe(false);

    document.documentElement.setAttribute(BOOT_EPOCH, browser.crypto.randomUUID());
    const { scope: stale } = newPage();
    await storage.journal(stale);
    expect(await stale.getActiveOwner()).toBe(null);
    expect(await stale.getReadKey()).toBe(null);

    document.documentElement.setAttribute(BOOT_EPOCH, owner.epoch);
    onlineIdentity("scope_test", 28);
    const { scope: wrongUser } = newPage();
    await storage.journal(wrongUser);
    expect(await wrongUser.registerOnlineOwner()).toBe(null);
    expect(await wrongUser.getActiveOwner()).toBe(null);
    expect(await journal.getActiveOwner()).toEqual(owner);
});

test("Session checks preserve company order and discard a response after logout", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    patchWithCleanup(user, { context: { allowed_company_ids: [3, 8, 1] } });
    const { scope } = newPage();
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    await journal.setBootReady(owner, ROOT_SCOPE);
    const held = Promise.withResolvers();
    const requested = Promise.withResolvers();
    let requests = 0;
    onRpc("/web/session/get_session_info", () => {
        expect.step("Check the session");
        if (++requests === 3) {
            requested.resolve();
            return held.promise;
        }
        return sessionInfo(requests === 2 ? { registry_hash: "changed-registry" } : {});
    });
    await makeMockServer();
    expect(await scope.checkOfflineScope()).toEqual({
        owner,
        allowedCompanyIds: [1, 3],
        companyIds: [3, 1],
        revokedCompanyIds: [8],
        registryHash: session.registry_hash,
        registryChanged: false,
    });
    expect(await scope.checkOfflineScope()).toMatchObject({
        registryChanged: true,
        registryHash: "changed-registry",
    });
    expect(await journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(false);
    const late = scope.checkOfflineScope();
    try {
        await requested.promise;
        await scope.endOfflineOwner();
    } finally {
        held.resolve(sessionInfo());
        expect(await late).toBe(null);
    }
    expect.verifySteps(["Check the session", "Check the session", "Check the session"]);
});

test("Guarded transport readiness clears when the authenticated owner changes", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    let info = sessionInfo();
    onRpc("/web/session/get_session_info", () => info);
    await makeTestApp();
    const journal = await storage.journal(offlineScope);
    const plugin = getService(OfflinePlugin);
    plugin.configureKeyed("scope_test", {
        revalidate({ registryHash }) {
            expect.step("Check guard readiness");
            return { ready: true, registryHash };
        },
    });
    const ready = await plugin.revalidateKeyed("scope_test");
    expect(ready).toMatchObject({
        ready: true,
        registryHash: session.registry_hash,
    });
    expect(plugin.getKeyedReadiness("scope_test")).toBe(ready);
    info = sessionInfo({ uid: user.userId + 1 });
    expect(await plugin.revalidateKeyed("scope_test")).toBe(null);
    expect(await journal.getActiveOwner()).toBe(null);
    expect(plugin.getKeyedReadiness("scope_test")).toBe(null);
    expect.verifySteps(["Check guard readiness"]);
});

function workerMessage(serviceWorker, epoch, source = serviceWorker.controller) {
    const data = { type: "offline_owner_ended", epoch };
    serviceWorker.dispatchEvent(Object.assign(new Event("message"), { data, source }));
}

test("Only the controlling worker can report that the current epoch ended", async () => {
    const storage = nativeStorage();
    const worker = workerBoundary({ controlled: true });
    onlineIdentity();
    const { scope } = newPage();
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    after(scope.registerPurge(() => expect.step("Withhold the ended owner")));
    await journal.endOwner(owner.epoch);

    workerMessage(worker, browser.crypto.randomUUID());
    workerMessage(worker, owner.epoch, {});
    await tick();
    expect.verifySteps([]);
    workerMessage(worker, owner.epoch);
    await expect.waitForSteps(["Withhold the ended owner"]);
    expect(await scope.getReadKey()).toBe(null);
});

test("Owner end reaches every registration and other pages without a controller", async () => {
    const storage = nativeStorage();
    const messages = [];
    workerBoundary({
        registrations: ["/odoo", "/scoped_app/crm"].map((scope) => ({
            active: { postMessage: (message) => messages.push({ scope, message }) },
        })),
    });
    onlineIdentity();
    const { scope } = newPage();
    await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    const listener = new browser.BroadcastChannel(CHANNEL);
    const broadcast = Promise.withResolvers();
    listener.addEventListener("message", ({ data }) => broadcast.resolve(data), {
        once: true,
    });
    const { scope: other } = newPage();
    await storage.journal(other);
    expect(await other.registerOnlineOwner()).toEqual(owner);
    after(other.registerPurge(() => expect.step("Withhold the owner in the other page")));

    await scope.endOfflineOwner();
    expect(await broadcast.promise).toEqual({
        type: "offline_owner_ended",
        epoch: owner.epoch,
    });
    expect(messages).toEqual(
        ["/odoo", "/scoped_app/crm"].map((scope) => ({
            scope,
            message: { type: "offline_owner", state: "ended", epoch: owner.epoch },
        }))
    );
    await expect.waitForSteps(["Withhold the owner in the other page"]);
    expect(await other.registerOnlineOwner()).toBe(null);
});

function watchLogout(route) {
    const redirected = Promise.withResolvers();
    after(() => redirected.resolve());
    const target = `${mockLocation.origin}/web/login?logged_out=1`;
    patchWithCleanup(odoo, { csrf_token: "csrf-for-logout-test" });
    patchWithCleanup(mockLocation, {
        assign(url) {
            expect.step("Go to the response URL");
            expect(url).toBe(target);
            redirected.resolve();
        },
    });
    patchWithCleanup(browser, {
        async fetch(url, options) {
            if (!url.startsWith("/web/session/logout")) {
                return super.fetch(url, options);
            }
            expect.step("POST logout");
            expect(url).toBe(route);
            expect(options.method).toBe("POST");
            expect(options.body).toBeInstanceOf(FormData);
            expect([...options.body.entries()]).toEqual([["csrf_token", "csrf-for-logout-test"]]);
            return { status: 200, url: target };
        },
    });
    return redirected.promise;
}

function holdPurge(scope) {
    const gate = Promise.withResolvers();
    const entered = Promise.withResolvers();
    after(
        scope.registerPurge(async () => {
            expect.step("Start owner cleanup");
            entered.resolve();
            await gate.promise;
            expect.step("Finish owner cleanup");
        })
    );
    return { entered: entered.promise, release: gate.resolve };
}

test("The scoped menu waits for owner cleanup before posting logout", async () => {
    const storage = nativeStorage();
    onlineIdentity();
    mockLocation.assign("/scoped_app/crm");
    workerBoundary({
        controlled: true,
        postMessage: (message) => expect.step(message),
    });
    const { scope, pageRegistry } = newPage();
    pageModule("@web/webclient/user_menu/user_menu_items", {
        [SCOPE]: scope,
        "@web/core/registry": { registry: pageRegistry },
    });
    await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    expect.verifySteps([{ type: "offline_owner", epoch: owner.epoch, state: "active" }]);
    const gate = holdPurge(scope);
    const redirected = watchLogout("/web/session/logout?redirect=%2Fscoped_app%2Fcrm");
    mockService("pwa", () => ({
        isScopedApp: true,
        startUrl: "/scoped_app/crm",
    }));
    const logOut = pageRegistry.category("user_menuitems").get("log_out");
    let item;
    class Menu extends Component {
        static template = xml`<div/>`;
        setup() {
            item = logOut();
        }
    }
    await mountWithCleanup(Menu);
    const completion = item.callback();
    try {
        await gate.entered;
        await tick();
        expect.verifySteps(["Start owner cleanup"]);
    } finally {
        gate.release();
        await completion;
    }
    await redirected;
    expect.verifySteps([
        "Finish owner cleanup",
        "user_logout",
        "POST logout",
        "Go to the response URL",
    ]);
});

for (const confirm of [false, true]) {
    test(
        confirm
            ? "Confirming identity keeps the owner active"
            : "Identity dismissal waits for owner cleanup without a controller",
        async () => {
            const storage = nativeStorage();
            const notified = Promise.withResolvers();
            workerBoundary({
                registrations: [
                    {
                        active: {
                            postMessage() {
                                expect.step("Notify a registration");
                                notified.resolve();
                            },
                        },
                    },
                ],
            });
            onlineIdentity();
            const { scope, pageRegistry } = newPage();
            const originalRpc = rpc._rpc;
            const originalReplay = rpc._originalRpc;
            const { checkIdentityService } = pageModule("@web/core/session/check_identity", {
                [SCOPE]: scope,
                "@web/core/registry": { registry: pageRegistry },
            });
            rpc._rpc = originalRpc;
            rpc._originalRpc = originalReplay;
            mockService("check_identity", (env, deps) => checkIdentityService.start(env, deps));
            onRpc("/web/session/identity/check", async (request) => {
                const { params } = await request.json();
                if (Object.hasOwn(params, "password")) {
                    expect.step("Confirm identity");
                    return true;
                }
                return {
                    user_id: user.userId,
                    login: "rep",
                    auth_methods: ["password"],
                };
            });
            await storage.journal(scope);
            const owner = await scope.registerOnlineOwner();
            const redirected = watchLogout("/web/session/logout");
            class DialogHost extends Component {
                static template = xml`<div/>`;
            }
            await mountWithCleanup(DialogHost);
            const service = getService("check_identity");
            const completion = service.checkIdentity();
            after(() => service.identityCheckCleanUp?.());
            if (confirm) {
                await contains(".o_dialog input[name=password]").edit("test credentials");
                await completion;
                expect.verifySteps(["Confirm identity"]);
                expect(await scope.isOwnerActive(owner)).toBe(true);
            } else {
                const gate = holdPurge(scope);
                try {
                    await contains('.o_dialog button[aria-label="Close"]').click();
                    await gate.entered;
                    await notified.promise;
                    expect.verifySteps(["Start owner cleanup", "Notify a registration"]);
                } finally {
                    gate.release();
                }
                await redirected;
                expect.verifySteps([
                    "Finish owner cleanup",
                    "POST logout",
                    "Go to the response URL",
                ]);
                expect(await scope.isOwnerActive(owner)).toBe(false);
            }
        }
    );
}

const MENUS = { root: { id: "root", children: [] } };
const TRANSLATIONS = {
    modules: { web: { messages: [] } },
    lang_parameters: {
        date_format: "%Y-%m-%d",
        time_format: "%H:%M:%S",
        grouping: "[3,0]",
        direction: "ltr",
    },
};

async function seedBootInputs(scope, missing) {
    const menuDB =
        missing === "menus"
            ? new IndexedDB("webclient_menu", session.registry_hash)
            : new scope.OfflineMenuDB(scope.getOfflineMenuVersion(session.db, user.userId));
    await menuDB.write("menu", JSON.stringify({ debug: false }), JSON.stringify(MENUS));
    if (missing !== "translations") {
        const translations = new IndexedDB("localization", session.registry_hash);
        await translations.write(
            session.translationURL || "/web/webclient/translations",
            JSON.stringify({ lang: jsToPyLocale(user.lang) }),
            TRANSLATIONS
        );
    }
}

function acknowledge(port, { epoch, requestId }, resources, details = {}) {
    port.postMessage({
        type: "offline_precache_ack",
        scope: ROOT_SCOPE,
        ready: true,
        epoch,
        requestId,
        resources,
        ...details,
    });
}

for (const [path, notify] of [["/odoo", true], ["/scoped_app/crm", true], ["/scoped_app/other", false]]) {
    test(`An online boot at ${path} only notifies a CRM offline worker`, async () => {
        const storage = nativeStorage();
        onlineIdentity();
        mockLocation.assign(path);
        const { scope } = newPage();
        const messages = [];
        workerBoundary({
            controlled: true,
            postMessage: (message) => messages.push(message),
        });
        const journal = await storage.journal(scope);
        const owner = await scope.registerOnlineOwner();
        expect(await scope.registerOnlineOwner()).toEqual(owner);
        expect(messages).toEqual(
            notify ? [{ type: "offline_owner", epoch: owner.epoch, state: "active" }] : []
        );
        expect(await journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(false);
    });
}

test("Only the current precache acknowledgement can mark the saved shell ready", async () => {
    const storage = nativeStorage();
    patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
    onlineIdentity();
    mockLocation.assign(ROOT_SCOPE);
    const { scope } = newPage();
    const asset = `${mockLocation.origin}/web/assets/offline-test.js`;
    const messages = [];
    const request = Promise.withResolvers();
    workerBoundary({
        controlled: true,
        postMessage(message, [port] = []) {
            messages.push(message);
            if (port) {
                request.resolve({ message, port });
            }
        },
    });
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    await seedBootInputs(scope);
    const pending = scope.precacheOfflineShell({
        scope: ROOT_SCOPE,
        urls: [asset, asset, "/web/dataset/call_kw"],
    });
    try {
        const { message, port } = await Promise.race([request.promise, pending]);
        expect(messages).toEqual([
            { type: "offline_owner", epoch: owner.epoch, state: "active" },
            { type: "offline_session", epoch: owner.epoch },
            {
                type: "offline_precache",
                epoch: owner.epoch,
                requestId: message.requestId,
                urls: [asset],
            },
        ]);
        acknowledge(port, message, [asset], { requestId: "older-request" });
        acknowledge(port, message, [asset], { epoch: "older-epoch" });
        acknowledge(port, message, [asset], { scope: "/scoped_app/crm" });
        expect(await journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(false);
        acknowledge(port, message, [asset]);
        const ack = await pending;
        expect(ack).toMatchObject({
            requestId: message.requestId,
            epoch: owner.epoch,
            resources: [asset],
        });
        expect(await scope.setOfflineBootReady({ ...ack })).toBe(false);
        expect(await scope.setOfflineBootReady(ack)).toBe(true);
        expect(await journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(true);
    } finally {
        await scope.invalidateBootReadiness(ROOT_SCOPE);
        await pending;
    }
});

async function markedBoot(missing) {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity("scope_test", 27, missing === "read key" ? null : READ_SECRET);
    const { scope: online } = newPage();
    const journal = await storage.journal(online);
    const owner = await online.registerOnlineOwner();
    await seedBootInputs(online, missing);
    await journal.setBootReady(owner, ROOT_SCOPE);

    const before = Array.from(document.body.childNodes);
    after(() => document.body.replaceChildren(...before));
    attribute(document.body, "class", document.body.className);
    attribute(document.documentElement, "lang", "en");
    attribute(document.documentElement, "dir", "ltr");
    attribute(document.documentElement, BOOT_EPOCH, owner.epoch);
    patchWithCleanup(session, { browser_cache_secret: undefined });
    patchWithCleanup(odoo, { debug: "" });
    mockLocation.assign("/odoo/crm");
    const { scope, pageRegistry } = newPage();
    await storage.journal(scope);
    after(() => rpc.setCache(null));
    return { scope, checks: pageRegistry.category("offline_boot_checks") };
}

test("The offline boot key decrypts an RPC disk result before the network answers", async () => {
    const { scope, checks } = await markedBoot();

    checks.add("test.after_web_checks", () => {
        expect.step("Boot checks passed");
        return true;
    });
    const url = "/offline-scope-test/cached-read";
    const params = { id: 7 };
    const diskResult = { name: "Saved lead" };
    const freshResult = { name: "Current lead" };
    const savedAt = Date.now() - 1000;
    const disk = new IndexedDB("rpc", `${session.registry_hash}AES-GCM`);
    await makeMockServer();
    await disk.write(url, JSON.stringify({ url, params }), {
        data: await new Crypto(READ_SECRET).encrypt(diskResult),
        timestamp: savedAt,
        expires: savedAt + 60000,
    });
    const network = Promise.withResolvers();
    const written = Promise.withResolvers();
    let networkRequested = false;
    onRpc(url, () => {
        networkRequested = true;
        return network.promise;
    });
    patchWithCleanup(IndexedDB.prototype, {
        async write(table, key, value) {
            await super.write(table, key, value);
            if (table === url) {
                written.resolve();
            }
        },
    });
    const sources = [];
    try {
        expect(await scope.runOfflineBootChecks()).toBe(true);
        expect.verifySteps(["Boot checks passed"]);
        const { RPCCache } = pageModule("@web/core/network/rpc_cache", {
            "@web/core/utils/indexed_db": nativeIndexedDBModule,
        });
        rpc.setCache(new RPCCache("rpc", session.registry_hash, await scope.getReadKey()));
        const result = await rpc(url, params, {
            cache: { type: "disk", onSource: (info) => sources.push(info) },
        });
        expect(networkRequested).toBe(true);
        expect(result).toEqual(diskResult);
        expect(sources).toEqual([{ source: "disk", savedAt }]);
    } finally {
        network.resolve(freshResult);
        if (networkRequested) {
            await written.promise;
        }
    }
});

for (const missing of ["menus", "translations", "read key", "registered check"]) {
    const title =
        missing === "registered check"
            ? "A failed boot check offers Try again"
            : `Offline startup offers Try again without ${missing}`;
    test(title, async () => {
        const { scope, checks } = await markedBoot(missing);
        if (missing === "registered check") {
            checks.add("test.refuse_boot", () => {
                expect.step("Reject boot");
                return false;
            });
        }
        patchWithCleanup(mockLocation, {
            reload: () => expect.step("Reload the page"),
        });
        expect(await scope.runOfflineBootChecks()).toBe(false);
        await scope.renderOfflineBootFallback();
        const action = document.querySelector("main button[data-available-offline]");
        expect(action).toHaveText("Try again");
        expect(document.querySelector("main h1")).toHaveText(
            "The CRM can't open offline on this device yet. Open it once while connected."
        );
        action.click();
        expect.verifySteps(
            missing === "registered check"
                ? ["Reject boot", "Reload the page"]
                : ["Reload the page"]
        );
    });
}

test("A page without journal storage cannot gain offline authority", async () => {
    patchWithCleanup(browser, { indexedDB: undefined });
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    expect(await scope.registerOnlineOwner()).toBe(null);
    expect(await scope.getReadKey()).toBe(null);
    expect(await scope.precacheOfflineShell({ scope: ROOT_SCOPE })).toBe(null);
    await scope.endOfflineOwner();
});
