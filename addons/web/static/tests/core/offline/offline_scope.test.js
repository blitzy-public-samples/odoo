import { after, expect, globals, mockLocation, test, tick, waitUntil } from "@odoo/hoot";
import { App, Component, EventBus, onMounted, usePlugin, xml } from "@odoo/owl";
import { globalCachedFetch } from "@web/../tests/_framework/module_set.hoot";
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
import { LocalizationPlugin } from "@web/core/l10n/localization_plugin";
import { _t } from "@web/core/l10n/translation";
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
        journalName: `${prefix}offline_queue`,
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

function newPage(responseStart = browser.performance.now(), noticeStorage = browser.localStorage, requestStart = responseStart) {
    const pageRegistry = new Registry();
    const performance = {
        timeOrigin: browser.performance.timeOrigin,
        getEntriesByType: () => [{ responseStart, requestStart }],
    };
    const scope = pageModule(SCOPE, {
        "@web/core/browser/browser": {
            browser: new Proxy(browser, {
                get(target, key) {
                    if (key === "performance") {
                        return performance;
                    }
                    if (key === "localStorage") {
                        return noticeStorage;
                    }
                    if (key === "addEventListener") {
                        return target.addEventListener.bind(target);
                    }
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
        controller: controlled === true ? { postMessage } : controlled || null,
        getRegistrations: async () => registrations,
    });
    patchWithCleanup(browser.navigator, { serviceWorker });
    return serviceWorker;
}

function workerRegistration(scope, postMessage = () => {}) {
    const script = scope === ROOT_SCOPE ? "/web/service-worker.js" : "/crm/offline/service-worker.js";
    return {
        scope: mockLocation.origin + scope,
        active: { scriptURL: mockLocation.origin + script, postMessage },
    };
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

for (const transition of ["end", "owner change", "end and sign in again"]) {
    test(`Delayed online bind cannot cross ${transition}`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const { scope: first } = newPage();
        const journal = await storage.journal(first);
        const owner = await first.registerOnlineOwner();
        const { scope: delayed } = newPage();
        await storage.journal(delayed);
        await delayed.captureOnlineOwner();
        let successor = null;
        if (transition !== "owner change") {
            await first.endOfflineOwner();
        } else {
            onlineIdentity("scope_test", 28);
        }
        if (transition !== "end") {
            const { scope: next } = newPage();
            await storage.journal(next);
            successor = await next.registerOnlineOwner();
            expect(successor.epoch).not.toBe(owner.epoch);
        }
        expect(await delayed.registerOnlineOwner()).toBe(null);
        expect(await journal.getActiveOwner()).toEqual(successor);
    });
}

for (const endSuccessor of [false, true]) {
    test(`A shell whose scripts start after a later ${endSuccessor ? "activation and end" : "activation"} cannot acquire ownership`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const staleResponse = browser.performance.now();
        onlineIdentity("scope_test", 28);
        const { scope: later } = newPage();
        const journal = await storage.journal(later);
        const successor = await later.registerOnlineOwner();
        if (endSuccessor) {
            await later.endOfflineOwner();
        }
        const [{ transitionAt }] = (await storage.records("scope")).filter((row) => row.epoch === successor.epoch);
        onlineIdentity();
        const boundary = transitionAt - browser.performance.timeOrigin;
        for (const [responseStart, requestStart] of [
            [staleResponse, staleResponse],
            [boundary, boundary],
            [browser.performance.now(), staleResponse],
        ]) {
            const { scope: lateScript } = newPage(responseStart, undefined, requestStart);
            await storage.journal(lateScript);
            expect(await lateScript.registerOnlineOwner()).toBe(null);
        }
        expect(await journal.getActiveOwner()).toEqual(endSuccessor ? null : successor);

        const { scope: reload } = newPage();
        await storage.journal(reload);
        expect(await reload.registerOnlineOwner()).toMatchObject({ db: "scope_test", uid: 27 });
    });
}

for (const existingOwner of [false, true]) {
    test(`Concurrent same-owner online boots share an epoch after ${existingOwner ? "a switch" : "first use"}`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        if (existingOwner) {
            onlineIdentity("scope_test", 26);
            const { scope } = newPage();
            await storage.journal(scope);
            await scope.registerOnlineOwner();
        }
        onlineIdentity();
        const { scope: first } = newPage();
        const { scope: second } = newPage();
        const journal = await storage.journal(first);
        await storage.journal(second);
        await Promise.all([first.captureOnlineOwner(), second.captureOnlineOwner()]);
        expect(await storage.records("keys")).toHaveLength(existingOwner ? 2 : 0);
        const [a, b] = await Promise.all([first.registerOnlineOwner(), second.registerOnlineOwner()]);
        expect(a).toMatchObject({ db: "scope_test", uid: 27 });
        expect(b).toEqual(a);
        expect(await journal.getActiveOwner()).toEqual(a);
    });
}

for (const switching of [false, true]) {
    test(`An owner stored without navigation timing ${switching ? "requires a fresh conflicting navigation" : "keeps its epoch and readiness"}`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const { scope: first } = newPage();
        const journal = await storage.journal(first);
        const owner = await first.registerOnlineOwner();
        await journal.setBootReady(owner, ROOT_SCOPE);
        const db = await requestResult(browser.indexedDB.open("offline_queue"));
        try {
            await requestResult(db.transaction("scope", "readwrite").objectStore("scope").put({
                ...owner, registryHash: session.registry_hash,
            }, ["active"]));
        } finally {
            db.close();
        }
        if (switching) {
            onlineIdentity("scope_test", 28);
        }
        const { scope: page } = newPage();
        await storage.journal(page);
        expect(await page.registerOnlineOwner()).toEqual(switching ? null : owner);
        expect(await journal.getActiveOwner()).toEqual(owner);
        expect(await journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(true);
        if (switching) {
            const { scope: reload } = newPage();
            await storage.journal(reload);
            expect((await reload.registerOnlineOwner()).uid).toBe(28);
            expect(await journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(false);
        }
    });
}

test("Online shell registry change retires readiness for both scopes without changing owner", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    patchWithCleanup(session, { registry_hash: "first-registry" });
    const { scope: first } = newPage();
    const journal = await storage.journal(first);
    const owner = await first.registerOnlineOwner();
    const scopes = [ROOT_SCOPE, "/scoped_app/crm"];
    const ready = {
        generation: browser.crypto.randomUUID(),
        registryHash: session.registry_hash,
        resources: [`${mockLocation.origin}/web/assets/tests.js`],
    };
    for (const scope of scopes) {
        expect(await journal.setBootReady(owner, scope, ready, null)).toBe(true);
        expect(await journal.isBootReady(scope, owner.epoch)).toBe(true);
    }
    const { scope: delayed } = newPage();
    await storage.journal(delayed);
    await delayed.captureOnlineOwner();
    patchWithCleanup(session, { registry_hash: "next-registry" });
    const { scope: next } = newPage();
    await storage.journal(next);
    expect(await next.registerOnlineOwner()).toEqual(owner);
    for (const scope of scopes) {
        expect(await journal.isBootReady(scope, owner.epoch)).toBe(false);
        expect(await journal.setBootReady(owner, scope, ready, null)).toBe(false);
        expect(await journal.isBootReady(scope, owner.epoch)).toBe(false);
        const current = {
            ...ready,
            generation: browser.crypto.randomUUID(),
            registryHash: session.registry_hash,
        };
        expect(await journal.setBootReady(owner, scope, current, null)).toBe(true);
        expect(await journal.getBootReadiness(scope, owner.epoch)).toEqual(current);
    }
    expect(await delayed.registerOnlineOwner()).toBe(null);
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

test("The first protected intake requires a recoverable key and current assurance", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    const operation = { value: { name: "Queued lead" } };

    expect(await scope.prepareQueueKey(undefined)).toBe(null);
    expect(await scope.prepareQueueKey("00")).toBe(null);
    expect(await scope.getQueueKey()).toBe(null);
    expect((await journal.getKeys(owner)).recoveryKey).toBe(undefined);
    await expect(journal.intake(owner, operation, { assured: true })).rejects.toThrow("key_unavailable");

    expect((await scope.prepareQueueKey(WRAP_SECRET)).extractable).toBe(false);
    expect((await journal.getKeys(owner)).recoveryKey).toBe(undefined);
    await expect(journal.intake(owner, operation, { assured: false })).rejects.toThrow("not_ready");
    expect(await journal.list(owner)).toEqual([]);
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

for (const controlled of [false, true]) {
    test(`Only active offline registrations can signal an ended epoch in ${controlled ? "another worker's" : "an uncontrolled"} tab`, async () => {
        const storage = nativeStorage();
        const root = workerRegistration(ROOT_SCOPE);
        const scoped = workerRegistration("/scoped_app/crm");
        const unrelated = workerRegistration("/scoped_app/unrelated");
        const worker = workerBoundary({
            controlled: controlled && root.active,
            registrations: [root, scoped, unrelated],
        });
        onlineIdentity();
        const { scope } = newPage();
        const journal = await storage.journal(scope);
        const owner = await scope.registerOnlineOwner();
        after(scope.registerPurge(() => expect.step("Withhold the ended owner")));
        const active = controlled ? scoped.active : root.active;
        workerMessage(worker, owner.epoch, active);
        await tick();
        expect(await scope.isOwnerActive(owner)).toBe(true);
        expect.verifySteps([]);
        await journal.endOwner(owner.epoch);

        workerMessage(worker, browser.crypto.randomUUID(), active);
        workerMessage(worker, owner.epoch, { ...active });
        workerMessage(worker, owner.epoch, unrelated.active);
        await tick();
        expect.verifySteps([]);
        workerMessage(worker, owner.epoch, active);
        await expect.waitForSteps(["Withhold the ended owner"]);
        expect(await scope.getReadKey()).toBe(null);
    });
}

for (const channelThrows of [false, true]) {
    test(`Storage withholds a prebound owner when BroadcastChannel ${channelThrows ? "throws" : "is absent"} and no worker is available`, async () => {
        const storage = nativeStorage();
        patchWithCleanup(browser, {
            BroadcastChannel: channelThrows ? class {
                constructor() {
                    throw new DOMException("Channel disabled", "SecurityError");
                }
            } : undefined,
        });
        patchWithCleanup(browser.navigator, { serviceWorker: undefined });
        onlineIdentity();
        const { scope: first } = newPage();
        const journal = await storage.journal(first);
        const owner = await first.registerOnlineOwner();
        const signal = new Map();
        const noticeStorage = {
            setItem: (key, value) => signal.set(key, value),
            removeItem(key) {
                const oldValue = signal.get(key);
                signal.delete(key);
                browser.dispatchEvent(Object.assign(new Event("storage"), {
                    key, storageArea: noticeStorage, oldValue, newValue: null,
                }));
            },
        };
        const { scope: interested } = newPage(undefined, noticeStorage);
        await storage.journal(interested);
        expect((await interested.captureOfflineMenuScope()).active).toEqual(owner);
        expect(interested.getBoundOfflineOwner()).toBe(null);
        const withheld = Promise.withResolvers();
        after(interested.registerPurge(withheld.resolve));

        noticeStorage.setItem(CHANNEL, "1");
        noticeStorage.removeItem(CHANNEL);
        await tick();
        expect((await interested.captureOfflineMenuScope()).active).toEqual(owner);

        const { scope: logout } = newPage(undefined, noticeStorage);
        await storage.journal(logout);
        await logout.endOfflineOwner();
        expect(await withheld.promise).toEqual(owner);
        expect(await journal.getActiveOwner()).toBe(null);
        expect(signal.size).toBe(0);
    });
}

test("Never-bound logout ends the owner and notifies both registrations and other tabs", async () => {
    const storage = nativeStorage();
    const messages = [];
    const unrelated = workerRegistration("/scoped_app/unrelated", (message) => messages.push(message));
    workerBoundary({
        registrations: [
            ...[ROOT_SCOPE, "/scoped_app/crm"].map((scope) =>
                workerRegistration(scope, (message) => messages.push({ scope, message }))
            ),
            unrelated,
            { ...unrelated, scope: mockLocation.origin + ROOT_SCOPE },
        ],
    });
    onlineIdentity();
    const { scope } = newPage();
    const journal = await storage.journal(scope);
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

    const { scope: logoutPage } = newPage();
    await storage.journal(logoutPage);
    expect(logoutPage.getBoundOfflineOwner()).toBe(null);
    await logoutPage.endOfflineOwner();
    expect(await journal.getActiveOwner()).toBe(null);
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

for (const mismatch of ["user", "database"]) {
    test(`Never-bound logout cannot end the persisted epoch of a different ${mismatch}`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const { scope: first } = newPage();
        const journal = await storage.journal(first);
        const owner = await first.registerOnlineOwner();
        onlineIdentity(mismatch === "user" ? "scope_test" : "other_db", mismatch === "user" ? 28 : 27);
        const { scope: other } = newPage();
        await storage.journal(other);
        await other.endOfflineOwner();
        expect(await journal.getActiveOwner()).toEqual(owner);
    });
}

for (const wasBound of [false, true]) {
    test(`A stale ${wasBound ? "bound" : "unbound"} tab cannot end a new epoch of the same owner`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const { scope: first } = newPage();
        const journal = await storage.journal(first);
        await first.registerOnlineOwner();
        const { scope: stale } = newPage();
        await storage.journal(stale);
        await stale.captureOnlineOwner();
        if (wasBound) {
            await stale.registerOnlineOwner();
        }
        await first.endOfflineOwner();
        const { scope: next } = newPage();
        await storage.journal(next);
        const successor = await next.registerOnlineOwner();
        await stale.endOfflineOwner();
        expect(await journal.getActiveOwner()).toEqual(successor);
    });
}

for (const channelUnavailable of ["missing", "throws"]) {
    test(`Worker owner-end notices still work when BroadcastChannel ${channelUnavailable}`, async () => {
        const storage = nativeStorage();
        patchWithCleanup(browser, {
            BroadcastChannel: channelUnavailable === "missing" ? undefined : class {
                constructor() {
                    throw new DOMException("Channel blocked", "SecurityError");
                }
            },
        });
        let worker;
        const root = workerRegistration(ROOT_SCOPE, (message) => {
            expect(message.state).toBe("ended");
            workerMessage(worker, message.epoch, root.active);
        });
        worker = workerBoundary({ registrations: [root] });
        onlineIdentity();
        const { scope: first } = newPage();
        const { scope: other } = newPage();
        const journal = await storage.journal(first);
        await storage.journal(other);
        const owner = await first.registerOnlineOwner();
        expect(await other.registerOnlineOwner()).toEqual(owner);
        after(other.registerPurge(() => expect.step("Withhold the owner without the channel")));
        await first.endOfflineOwner();
        await expect.waitForSteps(["Withhold the owner without the channel"]);
        expect(await journal.getActiveOwner()).toBe(null);
    });
}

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
                    workerRegistration(ROOT_SCOPE, () => {
                        expect.step("Notify a registration");
                        notified.resolve();
                    }),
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
    if (missing === "menus") {
        const legacyMenus = new IndexedDB("webclient_menu", session.registry_hash);
        await legacyMenus.write("menu", JSON.stringify({ debug: false }), JSON.stringify(MENUS));
    } else {
        const menus = new scope.OfflineMenuDB(scope.getOfflineMenuVersion());
        const key = scope.serializeOfflineMenuKey(false, session.db, user.userId);
        await menus.write("menu", key, JSON.stringify(MENUS));
    }
    if (missing !== "translations") {
        const translations = new IndexedDB("localization", session.registry_hash);
        await translations.write(
            session.translationURL || "/web/webclient/translations",
            JSON.stringify({ lang: jsToPyLocale(user.lang) }),
            TRANSLATIONS
        );
    }
}


const NEUTRAL_DOCUMENT = "<!DOCTYPE html><html><body>neutral fallback</body></html>";

function isolatedWorker({ origin, path, namespace, journalName, asset, neutral }) {
    const realm = globalThis;
    const listeners = {};
    const network = [];
    let notices = [];
    let windows = [];
    let webResponse = null;
    let expiry = false;
    let clientLookupFails = false;
    let bindingLookupFails = false;
    const storage = realm.caches;
    const nativeImport = realm.importScripts.bind(realm);
    const nativeOpen = realm.indexedDB.open.bind(realm.indexedDB);
    const listen = realm.addEventListener.bind(realm);
    realm.registration = { scope: origin + path };
    realm.clients = {
        claim: async () => {},
        get: async (id) => {
            if (clientLookupFails) {
                throw new Error("Client lookup unavailable");
            }
            return windows.find((client) => client.id === id);
        },
        matchAll: async () => windows,
    };
    Object.defineProperty(realm, "caches", {
        value: {
            has: (name) => storage.has(namespace + name),
            open: (name) => storage.open(namespace + name),
            match(key, { cacheName }) {
                if (bindingLookupFails && key.includes("/v1/client/")) {
                    throw new Error("Client binding lookup unavailable");
                }
                return storage.match(new URL(key, origin), { cacheName: namespace + cacheName });
            },
        },
    });
    realm.addEventListener = (type, listener) => (listeners[type] = listener);
    realm.importScripts = (url) => nativeImport(new URL(url, origin).href);
    realm.indexedDB.open = (name, ...args) => nativeOpen(name === "offline_queue" ? journalName : name, ...args);
    realm.fetch = async (request) => {
        const url = new URL(typeof request === "string" ? request : request.url, origin);
        network.push(url.pathname);
        if (url.pathname === "/odoo/offline") {
            return new Response(neutral, { headers: { "Content-Type": "text/html" } });
        }
        if (url.pathname === "/web/session/get_session_info") {
            return Response.json(expiry ? {
                error: { data: { name: "odoo.http.session.SessionExpiredException" } },
            } : { result: {} });
        }
        if (request.mode === "navigate" && webResponse === "opaque") {
            return { type: "opaqueredirect", ok: false };
        }
        if (request.mode === "navigate" && webResponse?.redirect) {
            const response = new Response("redirected page");
            Object.defineProperties(response, {
                redirected: { value: true },
                url: { value: origin + webResponse.redirect },
            });
            return response;
        }
        let body, mime;
        if (url.href === asset) {
            body = "/* saved asset */";
            mime = "text/javascript";
        } else if (webResponse?.shell && (typeof request === "string" || request.mode === "navigate")) {
            body = `<!DOCTYPE html><html><head><script src="${asset}"></script><script>` +
                `odoo.__session_info__ = ${JSON.stringify(webResponse.shell)};` +
                "const { user_context } = odoo.__session_info__; odoo.loadMenusPromise = odoo.reloadMenus();" +
                "</script></head><body>Saved pipeline</body></html>";
            mime = "text/html";
        } else {
            throw new TypeError("Failed to fetch");
        }
        const response = new Response(body, { headers: { "Content-Type": mime } });
        const clone = response.clone.bind(response);
        Object.defineProperties(response, {
            url: { value: url.href },
            clone: { value: () => Object.defineProperty(clone(), "url", { value: url.href }) },
        });
        return response;
    };
    realm.importScripts("/web/static/src/service_worker.js");
    listen("message", async ({ data }) => {
        const { type, source, message, request, clientId, resultingClientId, replacesClientId } = data;
        try {
            if (data.windows) {
                windows = data.windows.map((client) => ({
                    type: "window", ...client, url: origin + client.url,
                    postMessage: (value) => notices.push([client.id, value.type, value.epoch]),
                }));
            }
            if ("webResponse" in data) {
                webResponse = data.webResponse;
                expiry = data.expiry;
            }
            clientLookupFails = data.clientLookupFails;
            bindingLookupFails = data.bindingLookupFails;
            const count = network.length;
            const waits = [];
            let result;
            let ack;
            listeners[type]({
                source: windows.find(({ id }) => id === source),
                data: message,
                request: request && { method: "GET", headers: new Headers(), ...request, url: new URL(request.url, origin).href },
                clientId, resultingClientId, replacesClientId,
                ports: [{ postMessage: (data) => (ack = data) }],
                waitUntil: (work) => waits.push(work),
                respondWith: (work) => (result = work),
            });
            await Promise.all(waits);
            const response = await result;
            realm.postMessage({
                ack, notices, intercepted: Boolean(result), network: network.slice(count),
                body: await response?.text?.(), mime: response?.headers?.get("content-type"),
            });
            notices = [];
        } catch (error) {
            realm.postMessage({ error: error.message });
        }
    });
}

async function workerFixture(path = ROOT_SCOPE) {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    const origin = document.location.origin;
    const asset = origin + "/web/assets/worker-boot-fixture.js";
    const namespace = `hoot-worker-${browser.crypto.randomUUID()}-`;
    const nativeCaches = Reflect.get(globals, "caches", window);
    const cacheName = (scope) => namespace + (scope === ROOT_SCOPE ? "odoo-sw-cache" : `odoo-sw-cache:${scope}`);
    after(async () => {
        for (const name of await nativeCaches.keys()) {
            if (name.startsWith(namespace)) {
                await nativeCaches.delete(name);
            }
        }
    });
    const spawn = () => {
        const config = { origin, path, namespace, journalName: storage.journalName, asset, neutral: NEUTRAL_DOCUMENT };
        const source = new Blob([`(${isolatedWorker.toString()})(${JSON.stringify(config)})`], { type: "text/javascript" });
        const blob = URL.createObjectURL(source);
        const worker = new globals.Worker(blob);
        after(() => { worker.terminate(); URL.revokeObjectURL(blob); });
        return (type, data) => new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
            worker.onerror = ({ message }) => reject(new Error(message));
            worker.postMessage({ type, ...data });
        });
    };
    const bootURL = path === ROOT_SCOPE ? `${path}/crm` : path;
    const precursor = { id: "connected-document", url: bootURL };
    const copy = { db: owner.db, uid: owner.uid, registry_hash: session.registry_hash, is_internal_user: true };
    const run = spawn();
    const install = await run("install", { webResponse: { shell: copy } });
    const stage = async (details = {}) => {
        const requestId = browser.crypto.randomUUID();
        const epoch = details.epoch ?? owner.epoch;
        const source = details.source ?? { ...precursor, url: details.path ?? bootURL };
        await run("message", {
            source: source.id,
            windows: details.windows ?? [source],
            message: { type: "offline_session", epoch, requestId, sessionInfo: details.copy ?? copy },
            webResponse: { shell: { ...(details.shell ?? copy), browser_cache_secret: READ_SECRET } },
        });
        return (await run("message", {
            source: source.id,
            message: { type: "offline_precache", epoch, requestId, urls: [asset], ...details.message },
        })).ack;
    };
    const navigation = ({ url = bootURL, ...event } = {}) => ({
        request: { mode: "navigate", destination: "document", url },
        webResponse: null, resultingClientId: "offline-document", ...event,
    });
    const navigate = (details) => run("fetch", navigation(details));
    const settle = ({ epoch, requestId, generation }, windows = [precursor]) => run("message", {
        windows, source: precursor.id,
        message: { type: "offline_precache_settled", epoch, requestId, generation },
    });
    return { owner, journal, asset, run, spawn, stage, navigate, navigation, settle, cacheName, nativeCaches, origin, bootURL, precursor, install, copy };
}

for (const path of [ROOT_SCOPE, "/scoped_app/crm"]) {
    test(`Worker handlers at ${path} publish the exact generation and reject incomplete or wrong-scope boots`, async () => {
        const f = await workerFixture(path);
        const cache = await f.nativeCaches.open(f.cacheName(path));
        expect(f.install.network.toSorted()).toEqual(path === ROOT_SCOPE ? ["/odoo/offline"] : ["/odoo/offline", "/scoped_app/crm"]);
        expect((await cache.keys()).map(({ url }) => new URL(url).pathname)).toEqual(["/odoo/offline"]);
        const first = await f.stage();
        expect(first).toMatchObject({ ready: true, scope: path, resources: [f.asset] });
        expect((await f.navigate()).body).toBe(NEUTRAL_DOCUMENT);
        expect(await f.journal.setBootReady(f.owner, path, first, null)).toBe(true);
        await f.settle(first);
        const ready = await f.navigate();
        expect(ready.body).toInclude(`data-odoo-offline-generation="${first.generation}"`);
        expect(ready.body).not.toInclude("browser_cache_secret");
        await f.navigate({ resultingClientId: "closed-document" });
        expect((await f.navigate({ url: `${f.bootURL}?db=wrong_database` })).body).toBe(NEUTRAL_DOCUMENT);
        expect((await f.navigate({ url: "/web/other" })).body).toBe(NEUTRAL_DOCUMENT);
        const offline = { id: "offline-document", url: f.bootURL };
        const next = await f.stage({ windows: [f.precursor, offline] });
        expect(next).toMatchObject({ ready: true, previousGeneration: first.generation });
        expect((await f.navigate()).body).toInclude(first.generation);
        expect(await f.journal.setBootReady(f.owner, path, next, first.generation)).toBe(true);
        await f.settle(next, [f.precursor, offline]);
        const request = { url: f.asset, destination: "script" };
        expect(await f.run("fetch", { clientId: offline.id, request })).toMatchObject({ body: "/* saved asset */", network: [] });
        expect(await f.journal.setBootReady(f.owner, path, false, first.generation)).toBe(false);
        await f.settle(next);
        const keys = await cache.keys();
        expect(keys.some(({ url }) => url.includes(first.generation))).toBe(false);
        expect(keys.some(({ url }) => url.endsWith("/client/closed-document"))).toBe(false);
        const resource = keys.find(({ url }) => url.includes(next.generation) && url.endsWith(encodeURIComponent(f.asset)));
        expect(await cache.delete(resource)).toBe(true);
        expect((await f.navigate()).body).toBe(NEUTRAL_DOCUMENT);
        expect(await f.journal.getBootReadiness(path, f.owner.epoch)).toBe(undefined);
    });
}

test("Worker handlers correlate refusals without accepting malformed or unproven messages", async () => {
    const f = await workerFixture();
    expect(await f.stage({ message: { requestId: "not-a-worker-request" } })).toBe(undefined);
    expect(await f.stage({ path: "/scoped_app/crm" })).toMatchObject({ ready: false, resources: [] });
    expect(await f.stage({ path: `${f.bootURL}?db=wrong_database` })).toMatchObject({ ready: false });
    expect(await f.stage({ epoch: browser.crypto.randomUUID() })).toMatchObject({ ready: false });
    expect(await f.stage({ copy: { db: f.owner.db, uid: f.owner.uid + 1, registry_hash: session.registry_hash } })).toMatchObject({ ready: false });
    const ready = await f.stage();
    await f.journal.setBootReady(f.owner, ROOT_SCOPE, ready, null);
    const cache = await f.nativeCaches.open(f.cacheName(ROOT_SCOPE));
    const manifest = (await cache.keys()).find(({ url }) => url.endsWith(`/${ready.generation}/`));
    await cache.put(manifest, Response.json({ html: "invalid", resources: [f.asset] }));
    expect((await f.navigate()).body).toBe(NEUTRAL_DOCUMENT);
    expect(await f.journal.isBootReady(ROOT_SCOPE, f.owner.epoch)).toBe(false);
    const replacement = await f.journal.activateOwner({ db: f.owner.db, uid: f.owner.uid, registryHash: "changed-registry" });
    expect(replacement.owner.epoch).toBe(f.owner.epoch);
    expect(await f.journal.setBootReady(f.owner, ROOT_SCOPE, ready, null)).toBe(false);
});

test("Worker handlers verify nested session values and keep authenticated fields absent from the page copy", async () => {
    const f = await workerFixture();
    const fields = { allowed: { companies: [1, 2], access: true } };
    const shell = { ...f.copy, fields, storeData: { rep: "Saved session field" } };
    for (const pageFields of [
        { allowed: { access: false, companies: [1, 2] } },
        { allowed: { access: true, companies: [2, 1] } },
        { allowed: { access: true, companies: [1, 2], extra: true } },
    ]) {
        expect(await f.stage({ shell, copy: { ...f.copy, fields: pageFields } })).toMatchObject({ ready: false });
    }
    const ack = await f.stage({ shell, copy: { ...f.copy, fields: { allowed: { access: true, companies: [1, 2] } } } });
    expect(ack.ready).toBe(true);
    await f.journal.setBootReady(f.owner, ROOT_SCOPE, ack, null);
    expect((await f.navigate()).body).toInclude('"storeData":{"rep":"Saved session field"}');
});

for (const path of [ROOT_SCOPE, "/scoped_app/crm"]) {
    test(`Worker handlers persist missing-ID neutral continuations at ${path} without treating them as fresh`, async () => {
        const f = await workerFixture(path);
        const first = await f.stage();
        await f.journal.setBootReady(f.owner, path, first, null);
        const old = { id: "old-owner", url: f.bootURL };
        await f.navigate({ resultingClientId: old.id });
        const { owner } = await f.journal.activateOwner({ db: f.owner.db, uid: f.owner.uid + 1, registryHash: "current-owner" });
        const source = { id: "connected-new-owner", url: f.bootURL };
        const copy = { ...f.copy, uid: owner.uid, registry_hash: "current-owner" };
        const next = await f.stage({ epoch: owner.epoch, copy, shell: copy, source, windows: [old, source] });
        expect(await f.journal.setBootReady(owner, path, next, null)).toBe(true);

        const replacement = { id: "neutral-replacement", url: f.bootURL };
        const windows = [old, source, replacement];
        const denied = await f.navigate({ replacesClientId: old.id, resultingClientId: undefined, windows });
        expect(denied.body).toInclude("neutral fallback");
        expect(denied.body).not.toInclude("odoo.__session_info__");
        const marker = /src="([^"]+)"/.exec(denied.body)[1];
        const request = { url: marker, destination: "image" };
        const cache = await f.nativeCaches.open(f.cacheName(path));
        const bindingKey = (id) => `${f.origin}/.odoo-offline-worker/v1/client/${id}`;
        await f.run("fetch", { clientId: old.id, request });
        expect((await (await cache.match(bindingKey(old.id))).json()).epoch).toBe(f.owner.epoch);
        await f.run("fetch", { clientId: replacement.id, request, clientLookupFails: true });
        expect(await cache.match(bindingKey(replacement.id))).toBe(undefined);
        expect((await f.navigate({ replacesClientId: replacement.id, resultingClientId: undefined, clientLookupFails: true })).body).toInclude("neutral fallback");
        expect(await f.run("fetch", { clientId: replacement.id, request })).toMatchObject({ mime: "image/svg+xml", network: [] });
        expect(await (await cache.match(bindingKey(replacement.id))).json()).toMatchObject({ denied: true });

        const resumed = f.spawn();
        const later = { id: "another-neutral", url: f.bootURL };
        const repeated = await resumed("fetch", f.navigation({ windows: [replacement, later], clientId: replacement.id, resultingClientId: undefined }));
        expect(repeated.body).not.toInclude("odoo.__session_info__");
        const nextMarker = /src="([^"]+)"/.exec(repeated.body)[1];
        await resumed("fetch", { clientId: later.id, request: { ...request, url: nextMarker } });
        expect((await resumed("fetch", f.navigation({ replacesClientId: later.id, bindingLookupFails: true }))).body).toBe(NEUTRAL_DOCUMENT);
        expect((await resumed("fetch", f.navigation({ replacesClientId: later.id, resultingClientId: undefined }))).body).toInclude("neutral fallback");
        const fresh = await resumed("fetch", f.navigation({ resultingClientId: undefined }));
        expect(fresh.body).toInclude(next.generation);
        const asset = /src="([^"]+)"/.exec(fresh.body)[1];
        expect(await resumed("fetch", {
            windows: [{ id: "fresh", url: f.bootURL }], clientId: "fresh", request: { url: asset, destination: "script" },
        })).toMatchObject({ body: "/* saved asset */", network: [] });
    });
}

test("Worker handlers release dead navigation candidates and leave proven healthy assets to the browser", async () => {
    const f = await workerFixture();
    const connected = await f.navigate({ resultingClientId: f.precursor.id, webResponse: { shell: f.copy } });
    expect(connected.body).toInclude("Saved pipeline");
    expect(await f.run("fetch", { clientId: f.precursor.id, request: { url: f.asset, destination: "script" } })).toMatchObject({ intercepted: false, network: [] });
    await f.navigate({ resultingClientId: "new-connected", webResponse: { shell: f.copy } });
    const requestId = browser.crypto.randomUUID();
    const { epoch } = f.owner;
    await f.run("message", { windows: [f.precursor], source: f.precursor.id, webResponse: null,
        message: { type: "offline_session", epoch, requestId, sessionInfo: f.copy } });
    expect((await f.run("message", { source: f.precursor.id,
        message: { type: "offline_precache", epoch, requestId, urls: [f.asset] } })).ack).toMatchObject({ ready: false });
});

test("Worker handlers bind a boot without resultingClientId and restore cache-first proof after suspension", async () => {
    const f = await workerFixture();
    const ack = await f.stage();
    await f.journal.setBootReady(f.owner, ROOT_SCOPE, ack, null);
    const boot = await f.navigate({ resultingClientId: undefined });
    const tagged = /src="([^"]+)"/.exec(boot.body)[1];
    expect(tagged).not.toBe(f.asset);
    const offline = { id: "offline-without-result", url: f.bootURL };
    const request = { url: tagged, destination: "script" };
    const loaded = await f.run("fetch", { windows: [offline], clientId: offline.id, request });
    expect(loaded).toMatchObject({ body: "/* saved asset */", network: [] });
    const resumed = f.spawn();
    const saved = await resumed("fetch", { windows: [offline], clientId: offline.id, request: { ...request, url: f.asset } });
    expect(saved).toMatchObject({ body: "/* saved asset */", network: [] });
    const image = { url: "/web/image/neutral-fixture", destination: "image" };
    expect(await resumed("fetch", { clientId: offline.id, request: image })).toMatchObject({ mime: "image/svg+xml", network: [] });
    expect(await resumed("fetch", { clientId: "healthy-client", request: image })).toMatchObject({ intercepted: false, network: [] });
});

for (const [kind, webResponse, expires, probes] of [
    ["opaque, valid session", "opaque", false, true],
    ["opaque, expired session", "opaque", true, true],
    ["readable, authorized login redirect", { redirect: "/web/login" }, false, true],
    ["readable, redirected to login after expiry", { redirect: "/web/login?redirect=/odoo" }, true, true],
    ["readable, unrelated redirect", { redirect: "/odoo/crm" }, false, false],
]) {
    test(`Worker handlers preserve ${kind} and fence only an authoritative expiry`, async () => {
        const f = await workerFixture();
        const ack = await f.stage();
        await f.journal.setBootReady(f.owner, ROOT_SCOPE, ack, null);
        const scopedCache = await f.nativeCaches.open(f.cacheName("/scoped_app/crm"));
        const prefix = `${f.origin}/.odoo-offline-worker/v1/`;
        const otherEpoch = browser.crypto.randomUUID();
        await scopedCache.put(prefix + f.owner.epoch + "/sample/", new Response());
        await scopedCache.put(prefix + otherEpoch + "/sample/", new Response());
        const open = [f.precursor, { id: "other-scope", url: "/scoped_app/crm" }, { id: "uncontrolled", url: "/web" }];
        const result = await f.navigate({
            url: `${f.bootURL}?redirect=/web/login`, replacesClientId: f.precursor.id,
            windows: open, webResponse, expiry: expires,
        });
        expect(result).toMatchObject({ intercepted: true, network: probes ? [f.bootURL, "/web/session/get_session_info"] : [f.bootURL] });
        expect(result.notices.map(([id]) => id)).toEqual(expires ? open.map(({ id }) => id) : []);
        expect(Boolean(await f.journal.getActiveOwner())).toBe(!expires);
        expect(Boolean(await scopedCache.match(prefix + f.owner.epoch + "/sample/"))).toBe(!expires);
        expect(Boolean(await scopedCache.match(prefix + otherEpoch + "/sample/"))).toBe(true);
    });
}

test("Worker handlers keep the old document fenced after rotation and relay explicit end across scopes", async () => {
    const old = await workerFixture();
    const ack = await old.stage();
    await old.journal.setBootReady(old.owner, ROOT_SCOPE, ack, null);
    await old.navigate({ resultingClientId: "old-tab" });
    await old.journal.endOwner(old.owner.epoch);
    expect((await old.navigate({ replacesClientId: "old-tab", resultingClientId: "neutral-tab" })).body).toBe(NEUTRAL_DOCUMENT);
    const { owner } = await old.journal.activateOwner({ db: old.owner.db, uid: old.owner.uid + 1, registryHash: "current-owner" });
    const other = { id: "current-tab", url: old.bootURL };
    const stale = { id: "neutral-tab", url: old.bootURL };
    const windows = [stale, other, { id: "uncontrolled", url: "/web" }];
    const requestId = browser.crypto.randomUUID();
    const shell = { db: owner.db, uid: owner.uid, registry_hash: "current-owner", is_internal_user: true };
    await old.run("message", { source: other.id, windows, webResponse: { shell },
        message: { type: "offline_session", epoch: owner.epoch, requestId, sessionInfo: shell } });
    const next = (await old.run("message", { source: other.id,
        message: { type: "offline_precache", epoch: owner.epoch, requestId, urls: [old.asset] } })).ack;
    expect(next.ready).toBe(true);
    await old.journal.setBootReady(owner, ROOT_SCOPE, next, null);
    const ended = await old.run("message", { source: "uncontrolled",
        message: { type: "offline_owner_ended", epoch: old.owner.epoch } });
    expect(ended.notices.map(([id]) => id)).toEqual(windows.map(({ id }) => id));
    expect((await old.navigate({ replacesClientId: stale.id })).body).toBe(NEUTRAL_DOCUMENT);
    expect((await old.navigate()).body).toInclude(next.generation);
});

function acknowledge(port, { epoch, requestId }, resources, details = {}) {
    port.postMessage({
        type: "offline_precache_ack",
        scope: ROOT_SCOPE,
        ready: true,
        epoch,
        requestId,
        generation: browser.crypto.randomUUID(),
        previousGeneration: null,
        registryHash: session.registry_hash,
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
        expect(messages.map(({ type }) => type)).toEqual([
            "offline_owner", "offline_session", "offline_precache",
        ]);
        expect(messages[1]).toMatchObject({
            epoch: owner.epoch, requestId: message.requestId,
            sessionInfo: { db: owner.db, uid: owner.uid, registry_hash: session.registry_hash },
        });
        expect(Object.hasOwn(messages[1].sessionInfo, "browser_cache_secret")).toBe(false);
        expect(message.urls).toEqual([asset]);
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
        expect(messages.some(({ type }) => type === "offline_precache_settled")).toBe(false);
        expect(await scope.setOfflineBootReady(ack)).toBe(true);
        expect(await journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(true);
        expect(messages.at(-1)).toEqual({
            type: "offline_precache_settled", epoch: owner.epoch,
            requestId: ack.requestId, generation: ack.generation,
        });
    } finally {
        await scope.invalidateBootReadiness(ROOT_SCOPE);
        await pending;
    }
});

test("An active registration without a controller can precache after a refused attempt", async () => {
    const storage = nativeStorage();
    patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
    onlineIdentity();
    mockLocation.assign(ROOT_SCOPE);
    const { scope } = newPage();
    const workers = workerBoundary();
    const asset = `${mockLocation.origin}/web/assets/offline-test.js`;
    let attempts = 0;
    workers.ready = Promise.resolve({
        scope: `${mockLocation.origin}${ROOT_SCOPE}`,
        active: {
            postMessage(message, [port] = []) {
                if (port) {
                    acknowledge(port, message, [asset], { ready: ++attempts === 2 });
                }
            },
        },
    });
    await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    expect(await scope.precacheOfflineShell({ urls: [asset] })).toBe(null);
    expect(await scope.precacheOfflineShell({ urls: [asset] })).toMatchObject({
        epoch: owner.epoch, ready: true, resources: [asset],
    });
    expect(workers.controller).toBe(null);
});

async function markedBoot(missing) {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity("scope_test", 27, missing === "read key" ? null : READ_SECRET);
    const { scope: online } = newPage();
    const journal = await storage.journal(online);
    const owner = await online.registerOnlineOwner();
    await seedBootInputs(online, missing);
    const generation = browser.crypto.randomUUID();
    await journal.setBootReady(owner, ROOT_SCOPE, { generation, registryHash: session.registry_hash, resources: [] });

    const before = Array.from(document.body.childNodes);
    after(() => document.body.replaceChildren(...before));
    attribute(document.body, "class", document.body.className);
    attribute(document.documentElement, "lang", "en");
    attribute(document.documentElement, "dir", "ltr");
    attribute(document.documentElement, BOOT_EPOCH, owner.epoch);
    attribute(document.documentElement, "data-odoo-offline-generation", generation);
    patchWithCleanup(session, { browser_cache_secret: undefined });
    patchWithCleanup(odoo, { debug: "" });
    mockLocation.assign("/odoo/crm");
    const { scope, pageRegistry } = newPage();
    await storage.journal(scope);
    after(() => rpc.setCache(null));
    return { scope, checks: pageRegistry.category("offline_boot_checks"), journal, owner };
}

async function loadStartupFactory() {
    // The web bundle owns start.js; evaluating only its factory leaves main.js idle.
    const response = await globalCachedFetch("/web/assets/debug/web.assets_web.js");
    if (!response.ok) {
        throw new Error(`The web startup bundle returned HTTP ${response.status}`);
    }
    const source = await response.text();
    const header = /^\*  Filepath: \/web\/static\/src\/start\.js +\*\n\*  Lines: (\d+) +\*\n\*+\/\n/m;
    const match = header.exec(source);
    if (!match) {
        throw new Error("The web bundle does not contain start.js");
    }
    const moduleSource = source
        .slice(match.index + match[0].length)
        .split("\n", Number(match[1]) + 1)
        .join("\n");
    return new Function("define", moduleSource.replace(/^odoo\.define\(/, "return define("))(
        (_name, _dependencies, factory) => factory
    );
}

let startupFactory;
function bootEntrypoint(scope, mountComponent) {
    let startup;
    return async (Webclient) => {
        if (!startup) {
            const factory = await (startupFactory ??= loadStartupFactory());
            const overrides = {
                [SCOPE]: scope,
                "@web/core/network/rpc_cache": pageModule("@web/core/network/rpc_cache", {
                    "@web/core/utils/indexed_db": nativeIndexedDBModule,
                }),
                "@web/env": { mountComponent },
            };
            startup = factory((dependency) =>
                Object.hasOwn(overrides, dependency)
                    ? overrides[dependency]
                    : odoo.loader.require(dependency)
            );
        }
        return startup.mountWebClient(Webclient);
    };
}

function expectBootFallback() {
    const action = document.querySelector("main button[data-available-offline]");
    expect(action).toHaveText("Try again");
    expect(document.querySelector("main h1")).toHaveText(
        "The CRM can't open offline on this device yet. Open it once while connected."
    );
    return action;
}

for (const [missing, late] of [[null, false], ["action", false], ["view", false], ["action", true], ["view", true]]) {
    test(`Marked startup ${missing ? `falls back for a ${missing} ${late ? "evicted after preflight" : "missing before mount"}` : "loads saved route and translations"}`, async () => {
        patchWithCleanup(TRANSLATIONS.modules.web, {
            messages: [{ id: "Pipeline", string: "Saved pipeline" }],
        });
        const { scope, checks, journal, owner } = await markedBoot();
        const translationURL = session.translationURL || "/web/webclient/translations";
        patchWithCleanup(odoo, { loadMenusPromise: Promise.resolve(MENUS) });
        await makeMockServer();
        onRpc("/web/webclient/load_menus", () => expect.step("Fetch menus"));
        onRpc(translationURL, () => expect.step("Fetch translations"));

        const actionURL = "/web/action/load";
        const actionParams = { action_id: "crm", context: user.context };
        const viewURL = "/web/dataset/call_kw/crm.lead/get_views";
        const viewParams = { model: "crm.lead", method: "get_views", args: [], kwargs: {} };
        const action = { res_model: "crm.lead" };
        const view = { views: { kanban: { arch: "<kanban/>" } } };
        const disk = new IndexedDB("rpc", `${session.registry_hash}AES-GCM`);
        const codec = new Crypto(READ_SECRET);
        const savedAt = Date.now() - 1000;
        const requests = [
            ["action", actionURL, actionParams, action],
            ["view", viewURL, viewParams, view],
        ];
        for (const [name, url, params, result] of requests) {
            onRpc(url, () => expect.step(`Fetch ${name}`));
            if (late || missing !== name) {
                await disk.write(params.method ?? url, JSON.stringify({ url, params }), {
                    data: await codec.encrypt(result),
                    timestamp: savedAt,
                    expires: savedAt + 60000,
                });
            }
        }
        checks.add("test.crm_readiness", async ({ readRouteRpc }) => {
            expect.step("Run prerequisite checks");
            const translations = new IndexedDB("localization", session.registry_hash);
            await translations.delete(translationURL, JSON.stringify({ lang: jsToPyLocale(user.lang) }));
            for (const [name, url, params, result] of requests) {
                try {
                    expect(await readRouteRpc(url, params, { cache: { type: "disk" } })).toEqual(result);
                } catch (error) {
                    expect(error.url).toBe(params.method ?? url);
                    expect(name).toBe(missing);
                    return false;
                }
            }
            return true;
        });

        const sources = [];
        let routeError;
        class BootClient extends Component {
            static template = xml`<div class="test-offline-web-client"/>`;
            setup() {
                expect.step("Mount web client");
                expect(usePlugin(LocalizationPlugin).localization.direction).toBe("ltr");
                expect(String(_t("Pipeline"))).toBe("Saved pipeline");
                expect(odoo.loadMenusPromise).toBe(null);
                onMounted(() => {
                    this.loadRouterState();
                });
            }
            async loadRouterState() {
                const cache = { type: "disk", onSource: (value) => sources.push(value) };
                try {
                    expect(await rpc(actionURL, actionParams, { cache })).toEqual(action);
                    expect(await rpc(viewURL, viewParams, { cache })).toEqual(view);
                } catch (error) {
                    routeError = error;
                    throw error;
                }
                expect.step("Load route");
            }
        }
        const boot = bootEntrypoint(scope, async (Client, target, config) => {
            if (late) {
                const [, url, params] = requests.find(([name]) => name === missing);
                await disk.delete(params.method ?? url, JSON.stringify({ url, params }));
            }
            const app = new App({
                plugins: config.plugins.filter((plugin) => plugin.id === LocalizationPlugin.id),
            });
            after(() => {
                if (!app.destroyed) {
                    app.destroy();
                }
            });
            await app.pluginManager.ready;
            const root = await app.createRoot(Client).mount(target);
            return { app, root };
        });
        const mounted = await boot(BootClient);
        const diskSource = { source: "disk", savedAt };
        expect(sources).toEqual(!missing ? [diskSource, diskSource] : late && missing === "view" ? [diskSource] : []);
        expect(await journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(!missing);
        if (missing) {
            expect(routeError?.url).toBe(late ? (missing === "action" ? actionURL : "get_views") : undefined);
            expect(mounted).toBe(null);
            expect(document.querySelector(".test-offline-web-client")).toBe(null);
            expectBootFallback();
        } else {
            expect(routeError).toBe(undefined);
            expect(document.querySelector(".test-offline-web-client")).not.toBe(null);
        }
        expect.verifySteps([
            "Run prerequisite checks",
            ...(!missing || late ? ["Mount web client"] : []),
            ...(!missing ? ["Load route"] : []),
        ]);
    });
}

for (const missing of ["menus", "translations", "read key", "registered check"]) {
    test(`Marked startup offers Try again without ${missing}`, async () => {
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
        const boot = bootEntrypoint(scope, () => expect.step("Mount web client"));
        expect(await boot(Component)).toBe(null);
        expectBootFallback().click();
        expect.verifySteps(
            missing === "registered check"
                ? ["Reject boot", "Reload the page"]
                : ["Reload the page"]
        );
    });
}

test("Marked startup shell suppresses the inline menu preload", async () => {
    const fixture = await workerFixture();
    const ready = await fixture.stage();
    expect(await fixture.journal.setBootReady(fixture.owner, ROOT_SCOPE, ready, null)).toBe(true);
    const { body } = await fixture.navigate();
    expect(body).toInclude("odoo.loadMenusPromise = null;");
    expect(body).not.toInclude("odoo.loadMenusPromise = odoo.reloadMenus();");
});

test("Unmarked startup bypasses offline checks and keeps the eager menus", async () => {
    const { scope, pageRegistry } = newPage();
    pageRegistry.category("offline_boot_checks").add("test.refuse_boot", () => {
        expect.step("Run prerequisite checks");
        return false;
    });
    const menus = Promise.resolve(MENUS);
    patchWithCleanup(session, { browser_cache_secret: undefined });
    patchWithCleanup(odoo, { loadMenusPromise: menus });
    const mount = { root: {} };
    const boot = bootEntrypoint(scope, (Client, target, config) => {
        expect(Client).toBe(Component);
        expect(target).toBe(document.body);
        expect(config.plugins).toBe(undefined);
        expect(odoo.loadMenusPromise).toBe(menus);
        expect.step("Mount web client");
        return mount;
    });
    expect(await boot(Component)).toBe(mount);
    expect.verifySteps(["Mount web client"]);
});

test("Ending a captured mount drops its model and late RPC data, not the successor cache", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    await storage.journal(scope);
    await scope.registerOnlineOwner();
    let mounts = 0;
    const boot = bootEntrypoint({
        ...scope,
        registerLocalOwnerEnd: (fn) => mounts ? () => {} : scope.registerLocalOwnerEnd(fn),
    }, async (Client, target) => {
        mounts++;
        const app = new App({});
        after(() => {
            if (!app.destroyed) {
                app.destroy();
            }
        });
        const root = await app.createRoot(Client).mount(target);
        return { app, root };
    });
    class Previous extends Component {
        static template = xml`<div class="previous-owner-model">Previous owner record</div>`;
    }
    class Successor extends Component {
        static template = xml`<div class="successor-owner-model">Current owner record</div>`;
    }
    const held = Promise.withResolvers();
    const requested = Promise.withResolvers();
    let successorReads = 0;
    await makeMockServer();
    onRpc("/test/owner-model", () => {
        requested.resolve();
        return held.promise;
    });
    onRpc("/test/current-owner-model", () => ++successorReads);
    after(() => rpc.setCache(null));
    const previous = await boot(Previous);
    expect(document.querySelector(".previous-owner-model")).not.toBe(null);
    const oldResult = rpc("/test/owner-model", {}, { cache: true });
    const rejected = expect(oldResult).rejects.toThrow();
    await requested.promise;
    const successor = await boot(Successor);
    expect(await rpc("/test/current-owner-model", {}, { cache: true })).toBe(1);

    await scope.endOfflineOwner();
    held.resolve({ name: "Previous owner record" });
    await rejected;
    expect(previous.app.destroyed).toBe(true);
    expect(successor.app.destroyed).toBe(false);
    expect(document.querySelector(".previous-owner-model")).toBe(null);
    expect(document.querySelector(".successor-owner-model")).not.toBe(null);
    expect(await rpc("/test/current-owner-model", {}, { cache: true })).toBe(1);
    expect(successorReads).toBe(1);
});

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

for (const outcome of ["completed", "failed", "interrupted", "expired", "superseded"]) {
    test(`An ended peer withholds its shell before the logout is ${outcome}`, async () => {
        const storage = nativeStorage();
        patchWithCleanup(browser, { BroadcastChannel: undefined });
        const registration = workerRegistration("/scoped_app/crm");
        const worker = workerBoundary({ registrations: [registration] });
        onlineIdentity();
        const signal = new Map();
        const noticeStorage = {
            setItem: (key, value) => signal.set(key, value),
            removeItem(key) {
                const oldValue = signal.get(key);
                signal.delete(key);
                browser.dispatchEvent(Object.assign(new Event("storage"), {
                    key, storageArea: noticeStorage, oldValue, newValue: null,
                }));
            },
        };
        const { scope: initiator } = newPage(undefined, noticeStorage);
        const { scope: peer } = newPage(undefined, noticeStorage);
        const journal = await storage.journal(initiator);
        await storage.journal(peer);
        const owner = await initiator.registerOnlineOwner();
        expect(await peer.registerOnlineOwner()).toEqual(owner);

        const previousBody = [...document.body.childNodes];
        after(() => document.body.replaceChildren(...previousBody));
        patchWithCleanup(session, { browser_cache_secret: undefined });
        const boot = bootEntrypoint(peer, async (Client, target) => {
            const app = new App({});
            after(() => { if (!app.destroyed) { app.destroy(); } });
            const root = await app.createRoot(Client).mount(target);
            return { app, root };
        });
        class PrivateShell extends Component {
            static template = xml`<header class="hoot-private-header">Signed-in header</header>`;
        }
        const mounted = await boot(PrivateShell);
        expect(document.querySelector(".hoot-private-header")).not.toBe(null);
        const login = Promise.withResolvers();
        const navigations = [];
        patchWithCleanup(mockLocation, {
            assign(url) {
                navigations.push(url);
                login.resolve(url);
            },
        });
        workerMessage(worker, owner.epoch, registration.active);
        expect(await peer.isOwnerActive(owner)).toBe(true);
        const response = Promise.withResolvers();
        const requested = Promise.withResolvers();
        const withheld = Promise.withResolvers();
        after(peer.registerLocalOwnerEnd(withheld.resolve));
        const logout = initiator.logoutWithOfflineOwner(() => {
            requested.resolve();
            return response.promise;
        });
        after(() => response.resolve(null));
        await requested.promise;
        expect(await journal.getOwnerEnd(owner.epoch)).toBe("logout_pending");
        expect(await withheld.promise).toBe("logout_pending");
        expect(mounted.app.destroyed).toBe(true);
        const retry = document.querySelector("main button[data-available-offline]");
        expect(retry?.textContent).toBe("Retry logout");
        expect(document.querySelector(".hoot-private-header")).toBe(null);
        expect(navigations).toEqual([]);

        const loginUrl = `${mockLocation.origin}/web/login?redirect=%2Fodoo`;
        if (outcome === "expired") {
            await journal.confirmSignOut(owner.epoch);
            workerMessage(worker, owner.epoch, registration.active);
            expect(await login.promise).toBe("/web/login");
        } else if (outcome === "interrupted") {
            response.reject(new TypeError("Connection interrupted"));
            expect(await logout).toBe(undefined);
            expect(navigations).toEqual([]);
            expect(retry.isConnected && !retry.disabled).toBe(true);
        } else if (outcome === "failed") {
            response.resolve({ status: 403, url: `${mockLocation.origin}/web/session/logout` });
            expect(await logout).toBe(undefined);
            expect(navigations).toEqual([]);
            patchWithCleanup(browser, {
                async fetch(url, options) {
                    expect(url).toBe("/web/session/logout");
                    expect(options.method).toBe("POST");
                    return { status: 200, url: loginUrl };
                },
            });
            retry.click();
            expect(await login.promise).toBe("/web/login");
        } else {
            if (outcome === "superseded") {
                await journal.activateOwner({ db: owner.db, uid: owner.uid + 1, registryHash: session.registry_hash });
            }
            response.resolve({ status: 200, url: loginUrl });
            expect(await logout).toBe(loginUrl);
            if (outcome === "completed") {
                expect(await login.promise).toBe("/web/login");
            } else {
                workerMessage(worker, owner.epoch, registration.active);
                retry.click();
                await waitUntil(() => !retry.isConnected);
                expect(document.querySelector("main button")?.textContent).toBe("Open Odoo");
                expect(navigations).toEqual([]);
            }
        }
        expect(document.querySelector(".hoot-private-header")).toBe(null);
    });
}
