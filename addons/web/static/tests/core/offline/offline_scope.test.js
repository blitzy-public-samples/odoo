import {
    after,
    animationFrame,
    expect,
    getFixture,
    globals,
    mockLocation,
    test,
    tick,
    waitUntil,
} from "@odoo/hoot";
import {
    App,
    Component,
    EventBus,
    onMounted,
    onWillStart,
    signal,
    usePlugin,
    xml,
} from "@odoo/owl";
import {
    contains,
    getService,
    getTestApp,
    makeMockServer,
    makeServerError,
    makeTestApp,
    mockService,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { AutoComplete } from "@web/core/autocomplete/autocomplete";
import { browser } from "@web/core/browser/browser";
import { Crypto, importReadKey, unwrapQueueKey, wrapQueueKey } from "@web/core/crypto";
import { LocalizationPlugin } from "@web/core/l10n/localization_plugin";
import { _t } from "@web/core/l10n/translation";
import { jsToPyLocale } from "@web/core/l10n/utils";
import { ConnectionLostError, rpc, rpcBus, RPCError } from "@web/core/network/rpc";
import * as rpcCacheModule from "@web/core/network/rpc_cache";
import * as offlineJournal from "@web/core/offline/offline_journal";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import * as offlineScope from "@web/core/offline/offline_scope";
import { Registry } from "@web/core/registry";
import { services } from "@web/core/services";
import "@web/core/session/check_identity";
import { UIPlugin } from "@web/core/ui/ui_plugin";
import { user, userBus } from "@web/core/user";
import {
    _OriginalIndexedDB as IndexedDB,
    VERSION_KEY,
    VERSION_TABLE,
} from "@web/core/utils/indexed_db";
import { session } from "@web/session";
import { Many2XAutocomplete } from "@web/views/fields/relational_utils";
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
    const { locks } = Reflect.get(globals, "navigator", window);
    const prefix = `hoot-offline-scope-${crypto.randomUUID()}-`;
    const databases = new Set();
    const journals = [];
    const channels = [];
    let menuCache;
    const BroadcastChannel = browser.BroadcastChannel;
    const translate = (name) => {
        databases.add(name);
        return prefix + name;
    };
    patchWithCleanup(browser.navigator.locks, {
        request(name, ...args) {
            return name.startsWith("idb-access:")
                ? locks.request(prefix + name, ...args)
                : super.request(name, ...args);
        },
    });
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
        if (menuCache) {
            const db = await requestResult(indexedDB.open(`${prefix}webclient_menu`));
            try {
                const tx = db.transaction("menu", "readwrite");
                await new Promise((resolve, reject) => {
                    tx.oncomplete = resolve;
                    tx.onabort = () => reject(tx.error);
                });
            } finally {
                db.close();
            }
        }
        await Promise.all(
            [...databases].map((name) => {
                const remove = () => requestResult(indexedDB.deleteDatabase(prefix + name));
                return name === "offline" || name === "rpc"
                    ? locks.request(`${prefix}idb-access:${name}`, remove)
                    : remove();
            })
        );
    });
    async function readStore(table, read) {
        const db = await requestResult(indexedDB.open(translate("offline_queue")));
        try {
            return await requestResult(read(db.transaction(table).objectStore(table)));
        } finally {
            db.close();
        }
    }
    return {
        journalName: `${prefix}offline_queue`,
        async journal(scope) {
            menuCache ??= new IndexedDB("webclient_menu", session.registry_hash).write("menu", []);
            await menuCache;
            const journal = await scope.getOfflineJournal();
            journals.push(journal);
            return journal;
        },
        activeRecord() {
            return readStore("scope", (store) => store.get(["active"]));
        },
        keyRecords() {
            const range = IDBKeyRange.bound(["key"], ["key", []], false, true);
            return readStore("scope", (store) => store.getAll(range));
        },
        records(table) {
            return readStore(table, (store) => store.getAll());
        },
    };
}

function newPage(
    responseStart = browser.performance.now(),
    noticeStorage = browser.localStorage,
    requestStart = responseStart,
    journalOverrides = {},
    pageBus = new EventBus()
) {
    const pageRegistry = new Registry();
    const performance = {
        timeOrigin: browser.performance.timeOrigin,
        getEntriesByType: () => [{ responseStart, requestStart }],
    };
    const scope = pageModule(SCOPE, {
        "@web/core/browser/browser": {
            location: mockLocation,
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
        "@web/core/offline/offline_journal": { ...offlineJournal, ...journalOverrides },
        "@web/core/utils/indexed_db": nativeIndexedDBModule,
        "@web/core/network/rpc": { rpc, rpcBus: pageBus, RPCError },
        "@web/core/network/rpc_cache": rpcCacheModule,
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
    const script =
        scope === ROOT_SCOPE ? "/web/service-worker.js" : "/crm/offline/service-worker.js";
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
    let purgedOwner;
    after(
        same.registerPurge((ended) => {
            purgedOwner = ended;
            expect.step("Withhold the previous owner in the peer");
        })
    );

    async function nextNavigation(db, uid) {
        const { transitionAt, bootAt } = await storage.activeRecord();
        const clock = browser.performance;
        await waitUntil(() => clock.timeOrigin + clock.now() > Math.max(transitionAt, bootAt));
        onlineIdentity(db, uid);
        return newPage().scope;
    }

    const differentUser = await nextNavigation("scope_test", 28);
    await storage.journal(differentUser);
    const otherOwner = await differentUser.registerOnlineOwner();
    expect(otherOwner.uid).toBe(28);
    expect(otherOwner.epoch).not.toBe(owner.epoch);
    await expect.waitForSteps(["Withhold the previous owner in the peer"]);
    expect(await same.getQueueKey()).toBe(null);
    expect(purgedOwner).toEqual(owner);
    expect(await differentUser.getQueueKey()).toBe(null);
    expect((await storage.keyRecords()).filter((key) => key instanceof CryptoKey)).toHaveLength(1);
    after(differentUser.registerPurge((ended) => expect.step(ended)));

    const differentDb = await nextNavigation("other_db", 28);
    await storage.journal(differentDb);
    const dbOwner = await differentDb.registerOnlineOwner();
    expect(dbOwner.db).toBe("other_db");
    expect(dbOwner.epoch).not.toBe(otherOwner.epoch);
    await expect.waitForSteps([otherOwner]);
    expect(await differentUser.getReadKey()).toBe(null);
    expect(await journal.getActiveOwner()).toEqual(dbOwner);
});

test("Concurrent lookups of a missing menu cache complete without saved data", async () => {
    nativeStorage();
    const { scope: first } = newPage();
    const { scope: second } = newPage();
    const lookups = [
        [first, false],
        [second, false],
        [second, true],
    ];
    const misses = await Promise.all(
        lookups.map(([scope, debug]) =>
            Promise.all([scope.readOfflineMenuCache(debug), scope.readOfflineMenuVersion()])
        )
    );
    for (const [cache, version] of misses) {
        expect(cache).toEqual({ menus: undefined, payload: undefined });
        expect(version).toBe(undefined);
    }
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
    test(`A shell whose scripts start after a later ${
        endSuccessor ? "activation and end" : "activation"
    } cannot acquire ownership`, async () => {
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
        const { epoch, transitionAt } = await storage.activeRecord();
        expect(epoch).toBe(successor.epoch);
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
    test(`Concurrent same-owner online boots share an epoch after ${
        existingOwner ? "a switch" : "first use"
    }`, async () => {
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
        expect(await storage.keyRecords()).toHaveLength(existingOwner ? 2 : 0);
        const [a, b] = await Promise.all([
            first.registerOnlineOwner(),
            second.registerOnlineOwner(),
        ]);
        expect(a).toMatchObject({ db: "scope_test", uid: 27 });
        expect(b).toEqual(a);
        expect(await journal.getActiveOwner()).toEqual(a);
    });
}

for (const switching of [false, true]) {
    test(`An owner stored without navigation timing ${
        switching ? "requires a fresh conflicting navigation" : "keeps its epoch and readiness"
    }`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const { scope: first } = newPage();
        const journal = await storage.journal(first);
        const owner = await first.registerOnlineOwner();
        await journal.setBootReady(owner, ROOT_SCOPE);
        const db = await requestResult(browser.indexedDB.open("offline_queue"));
        try {
            await requestResult(
                db
                    .transaction("scope", "readwrite")
                    .objectStore("scope")
                    .put(
                        {
                            ...owner,
                            registryHash: session.registry_hash,
                        },
                        ["active"]
                    )
            );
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

for (const transition of ["replacement", "ending", "ending before binding", "same-owner sign-in"]) {
    test(`An online tab delayed until after ${transition} cannot bind its old shell`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        if (transition === "ending before binding") {
            const { scope: first } = newPage();
            await storage.journal(first);
            await first.registerOnlineOwner();
        }
        const { scope: delayed } = newPage();
        delayed.expectOnlineOwnerBinding();
        const ended = Promise.withResolvers();
        after(delayed.registerLocalOwnerEnd(ended.resolve));
        after(delayed.registerPurge(() => expect.step("stale tab purged an owner")));

        onlineIdentity("scope_test", transition === "replacement" ? 28 : 27);
        const { scope: intervening } = newPage();
        const journal = await storage.journal(intervening);
        let newer = null;
        if (transition !== "ending before binding") {
            const bound = await intervening.registerOnlineOwner();
            expect(bound.uid).toBe(user.userId);
            await journal.setBootReady(bound, ROOT_SCOPE);
            if (transition === "replacement") {
                newer = bound;
            }
        }
        if (!newer) {
            await intervening.endOfflineOwner();
        }
        let activePage = intervening;
        if (transition === "same-owner sign-in") {
            activePage = newPage().scope;
            await storage.journal(activePage);
            newer = await activePage.registerOnlineOwner();
            await journal.setBootReady(newer, ROOT_SCOPE);
        }

        await storage.journal(delayed);
        expect(await delayed.registerOnlineOwner()).toBe(null);
        expect(await ended.promise).toBe("owner_changed");
        expect(await delayed.getActiveOwner()).toBe(null);
        expect(await journal.getActiveOwner()).toEqual(newer);
        if (newer) {
            expect(await journal.isBootReady(ROOT_SCOPE, newer.epoch)).toBe(true);
            expect(await activePage.getReadKey()).toBeInstanceOf(CryptoKey);
        }
        expect.verifySteps([]);

        onlineIdentity();
        const { scope: signedIn } = newPage();
        await storage.journal(signedIn);
        const owner = await signedIn.registerOnlineOwner();
        expect(owner.uid).toBe(27);
        expect(await journal.getActiveOwner()).toEqual(owner);
    });
}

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

    const stored = await storage.keyRecords();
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

test("A late read-key import cannot replace the newer shell's key in the same epoch", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope: older } = newPage();
    const olderAt = older.captureOnlineOwner();
    const journal = await storage.journal(older);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    patchWithCleanup(browser.crypto.subtle, {
        async importKey(...args) {
            if (
                args[1] instanceof ArrayBuffer &&
                new Uint8Array(args[1]).every((byte) => byte === 1)
            ) {
                started.resolve();
                await release.promise;
            }
            return super.importKey(...args);
        },
    });
    const pending = older.registerOnlineOwner();
    try {
        await started.promise;
        const owner = older.getBoundOfflineOwner();
        onlineIdentity("scope_test", 27, NEXT_READ_SECRET);
        const { scope: newer } = newPage();
        const newerAt = newer.captureOnlineOwner();
        expect(newerAt).toBeGreaterThan(olderAt);
        await storage.journal(newer);
        expect(await newer.registerOnlineOwner()).toEqual(owner);
        const snapshot = await new Crypto(NEXT_READ_SECRET).encrypt({ name: "New snapshot" });
        await newer.prepareQueueKey(WRAP_SECRET);
        await journal.intake(owner, { value: { name: "Pending draft" } }, { assured: true });
        release.resolve();
        expect(await pending).toEqual(owner);
        expect((await journal.getKeys(owner)).readKeyAt).toBe(newerAt);
        expect(await new Crypto(await older.getReadKey()).decrypt(snapshot)).toEqual({
            name: "New snapshot",
        });
        expect((await journal.list(owner)).map(({ value }) => value)).toEqual([
            { name: "Pending draft" },
        ]);
    } finally {
        release.resolve();
        await pending;
    }
});

test("An unchanged read key stays stored and fences an older pending rotation", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope: first } = newPage();
    const journal = await storage.journal(first);
    const owner = await first.registerOnlineOwner();
    const key = await first.getReadKey();
    const snapshot = await new Crypto(key).encrypt("Saved snapshot");
    const original = await journal.getKeys(owner);

    onlineIdentity("scope_test", 27, NEXT_READ_SECRET);
    const { scope: tied } = newPage(original.readKeyAt - browser.performance.timeOrigin);
    await storage.journal(tied);
    expect(await tied.registerOnlineOwner()).toEqual(owner);
    expect(await new Crypto(await tied.getReadKey()).decrypt(snapshot)).toBe("Saved snapshot");

    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    patchWithCleanup(browser.crypto.subtle, {
        async importKey(...args) {
            if (
                args[1] instanceof ArrayBuffer &&
                new Uint8Array(args[1]).every((byte) => byte === 2)
            ) {
                started.resolve(true);
                await release.promise;
            }
            return super.importKey(...args);
        },
    });
    const { scope: older } = newPage();
    await storage.journal(older);
    const pending = older.registerOnlineOwner();
    try {
        expect(await Promise.race([started.promise, pending])).toBe(true);
        let puts = 0;
        patchWithCleanup(IDBObjectStore.prototype, {
            put(...args) {
                if (this.transaction.db.name === storage.journalName && this.name === "scope") {
                    puts++;
                }
                return super.put(...args);
            },
        });
        onlineIdentity();
        const { scope: latest } = newPage();
        await storage.journal(latest);
        expect(await latest.registerOnlineOwner()).toEqual(owner);
        release.resolve();
        await pending;
        const [latestKey, olderKey] = await Promise.all([latest.getReadKey(), older.getReadKey()]);
        expect(await new Crypto(latestKey).decrypt(snapshot)).toBe("Saved snapshot");
        expect(await new Crypto(olderKey).decrypt(snapshot)).toBe("Saved snapshot");
        expect(await journal.getKeys(owner)).toMatchObject({
            readKeyAt: original.readKeyAt,
            revision: original.revision,
        });
        expect(puts).toBe(1);
    } finally {
        release.resolve();
        await pending;
    }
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
    await expect(journal.intake(owner, operation, { assured: true })).rejects.toThrow(
        "key_unavailable"
    );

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

test("An invalid session scope never ends the active owner", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    const other = { uid: owner.uid + 1 };
    const invalid = [
        null,
        [],
        {},
        sessionInfo({ db: [] }),
        sessionInfo({ uid: "27" }),
        sessionInfo({ ...other, is_internal_user: "false" }),
        sessionInfo({ ...other, registry_hash: [] }),
        sessionInfo({ ...other, user_companies: null }),
        sessionInfo({ ...other, user_companies: { current_company: 1, allowed_companies: true } }),
        sessionInfo({ ...other, user_companies: { allowed_companies: { 1: {} } } }),
        sessionInfo({ ...other, user_companies: { current_company: 1, allowed_companies: {} } }),
        sessionInfo({
            ...other,
            user_companies: { current_company: 1, allowed_companies: { 3: {} } },
        }),
        sessionInfo({
            ...other,
            user_companies: { current_company: 1, allowed_companies: { 1: {}, "1e2": {} } },
        }),
        sessionInfo({
            ...other,
            user_companies: { current_company: 1, allowed_companies: { 1: {}, 3: null } },
        }),
        sessionInfo({
            ...other,
            user_companies: { current_company: "1", allowed_companies: { 1: {} } },
        }),
        sessionInfo({
            ...other,
            user_companies: { current_company: 0, allowed_companies: { 0: {} } },
        }),
    ];
    let info;
    onRpc("/web/session/get_session_info", () => info);
    await makeMockServer();
    for (info of invalid) {
        expect(await scope.checkOfflineScope()).toBe(null);
        expect(await journal.getActiveOwner()).toEqual(owner);
    }
    info = sessionInfo({ is_internal_user: false, user_companies: undefined });
    expect(await scope.checkOfflineScope()).toBe(null);
    expect(await journal.getActiveOwner()).toBe(null);
});

function missingDatabaseReply() {
    return new Response(
        "<p>No database is selected and the requested URL is not server-wide.</p>",
        {
            status: 404,
            headers: { "Content-Type": "text/html" },
        }
    );
}

function expiredScopeError(code = 100) {
    return makeServerError({
        code,
        errorName: "odoo.http.session.SessionExpiredException",
        message: "Session expired",
    });
}

for (const scenario of [
    "verified",
    "verified through the captured database",
    "incomplete proof",
    "routing error",
    "second challenge",
    "wrong challenge code",
    "superseded",
    "owner ended",
]) {
    test(`Scope identity confirmation: ${scenario}`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const { scope, pageRegistry } = newPage();
        const journal = await storage.journal(scope);
        const owner = await scope.registerOnlineOwner();
        patchWithCleanup(rpc, { _rpc: rpc._originalRpc || rpc._rpc, _originalRpc: undefined });
        const { checkIdentityService } = pageModule("@web/core/session/check_identity", {
            [SCOPE]: scope,
            "@web/core/registry": { registry: pageRegistry },
        });
        mockService("check_identity", (env, deps) => checkIdentityService.start(env, deps));
        const endpoint = "/web/session/get_session_info";
        const routed = scenario === "verified through the captured database";
        const requests = [];
        onRpc(endpoint, (request) => {
            requests.push(request.headers.get("X-Odoo-Database"));
            if (routed && requests.length === 1) {
                return missingDatabaseReply();
            }
            if (requests.length === (routed ? 2 : 1) || scenario === "second challenge") {
                return new Response(
                    JSON.stringify({
                        jsonrpc: "2.0",
                        id: null,
                        error: {
                            code: scenario === "wrong challenge code" ? 7 : 100,
                            message: "Odoo Session Expired",
                            data: { name: "odoo.http.session.CheckIdentityException" },
                        },
                    }),
                    { headers: { "Content-Type": "application/json; charset=utf-8" } }
                );
            }
            if (scenario === "routing error") {
                return new Response("Not found", { status: 404 });
            }
            if (scenario === "incomplete proof") {
                return sessionInfo({
                    uid: owner.uid + 1,
                    user_companies: { allowed_companies: { 1: {} } },
                });
            }
            return sessionInfo();
        });
        let confirmations = 0;
        onRpc("/web/session/identity/check", async (request) => {
            const { params } = await request.json();
            if (Object.hasOwn(params, "password")) {
                confirmations++;
                return true;
            }
            return { user_id: owner.uid, login: "rep", auth_methods: ["password"] };
        });
        mockService("menu", () => ({}));
        const root = await mountWithCleanup("div");
        patchWithCleanup(odoo, { __WOWL_DEBUG__: { root } });
        after(() => getService("check_identity")?.identityCheckCleanUp?.());

        const attempts = new Map();
        const completions = [];
        const onRequest = ({ detail: { url, data, settings } }) => {
            if (url === endpoint) {
                attempts.set(data.id, settings.xhr);
            }
        };
        const onResponse = ({ detail: { data } }) => {
            if (attempts.has(data.id)) {
                completions.push(data.id);
            }
        };
        rpcBus.addEventListener("RPC:REQUEST", onRequest);
        rpcBus.addEventListener("RPC:RESPONSE", onResponse);
        after(() => {
            rpcBus.removeEventListener("RPC:REQUEST", onRequest);
            rpcBus.removeEventListener("RPC:RESPONSE", onResponse);
        });

        const pending = scope.checkOfflineScope();
        if (scenario !== "wrong challenge code") {
            const password = ".o_dialog input[name=password]";
            await waitUntil(() => document.querySelector(password));
            if (scenario === "superseded") {
                expect(await scope.checkOfflineScope()).toMatchObject({ owner });
            } else if (scenario === "owner ended") {
                await scope.endOfflineOwner();
            }
            await contains(password).edit("test credentials");
        }
        const result = await pending;
        if (scenario.startsWith("verified")) {
            expect(result).toMatchObject({ owner, allowedCompanyIds: [1, 3] });
        } else {
            expect(result).toBe(null);
        }
        expect(confirmations).toBe(scenario === "wrong challenge code" ? 0 : 1);
        expect(await journal.getActiveOwner()).toEqual(scenario === "owner ended" ? null : owner);
        if (routed) {
            expect(requests).toEqual([null, owner.db, owner.db]);
        } else if (scenario === "owner ended" || scenario === "wrong challenge code") {
            expect(requests).toEqual([null]);
        } else {
            expect(requests).toEqual([null, null]);
        }
        expect([...attempts.values()].every((xhr) => xhr instanceof browser.XMLHttpRequest)).toBe(
            true
        );
        expect(new Set(attempts.values()).size).toBe(requests.length);
        const ids = [...attempts.keys()].slice(routed ? 1 : 0);
        expect(completions).toEqual(scenario === "routing error" ? ids.slice(0, -1) : ids);
        expect(".o_dialog").toHaveCount(0);
    });
}

test("A no-database scope response can prove expiry only through the captured database", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const pageBus = new EventBus();
    const { scope } = newPage(undefined, undefined, undefined, {}, pageBus);
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    await scope.prepareQueueKey(WRAP_SECRET);
    await journal.intake(owner, { value: { name: "Private draft" } }, { assured: true });
    const requests = [];
    const wrongRoute = () =>
        new Response("Not found", { status: 404, headers: { "Content-Type": "text/html" } });
    let unscoped = missingDatabaseReply;
    let routed;
    onRpc("/web/session/get_session_info", (request) => {
        const db = request.headers.get("X-Odoo-Database");
        requests.push(db);
        return db ? routed() : unscoped();
    });
    await makeMockServer();
    const forward = ({ detail }) => pageBus.trigger("RPC:RESPONSE", detail);
    rpcBus.addEventListener("RPC:RESPONSE", forward);
    after(() => rpcBus.removeEventListener("RPC:RESPONSE", forward));
    for (routed of [
        wrongRoute,
        () => new Response("Conflicting database", { status: 403 }),
        () => sessionInfo({ db: "other_db", uid: owner.uid + 1 }),
        () => {
            throw expiredScopeError(7);
        },
    ]) {
        expect(await scope.checkOfflineScope()).toBe(null);
        expect(await journal.getActiveOwner()).toEqual(owner);
        expect(requests.splice(0)).toEqual([null, owner.db]);
    }
    unscoped = wrongRoute;
    expect(await scope.checkOfflineScope()).toBe(null);
    expect(requests.splice(0)).toEqual([null]);
    unscoped = missingDatabaseReply;
    routed = () => sessionInfo();
    expect(await scope.checkOfflineScope()).toMatchObject({ owner });
    expect(requests.splice(0)).toEqual([null, owner.db]);
    routed = () => {
        throw expiredScopeError();
    };
    expect(await scope.checkOfflineScope()).toBe(null);
    expect(requests).toEqual([null, owner.db]);
    expect(await journal.getActiveOwner()).toBe(null);
    expect(await storage.records("queue")).toMatchObject([
        { state: "paused", reason: "session_expired" },
    ]);
});

test("An expiry reply from a superseded database retry cannot end the current scope", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const pageBus = new EventBus();
    const { scope } = newPage(undefined, undefined, undefined, {}, pageBus);
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    const routed = Promise.withResolvers();
    const release = Promise.withResolvers();
    let first = true;
    onRpc("/web/session/get_session_info", async (request) => {
        if (request.headers.has("X-Odoo-Database")) {
            routed.resolve();
            await release.promise;
            throw expiredScopeError();
        }
        if (first) {
            first = false;
            return missingDatabaseReply();
        }
        return sessionInfo();
    });
    await makeMockServer();
    const forward = ({ detail }) => pageBus.trigger("RPC:RESPONSE", detail);
    rpcBus.addEventListener("RPC:RESPONSE", forward);
    after(() => rpcBus.removeEventListener("RPC:RESPONSE", forward));
    const pending = scope.checkOfflineScope();
    try {
        await routed.promise;
        expect(await scope.checkOfflineScope()).toMatchObject({ owner });
    } finally {
        release.resolve();
        expect(await pending).toBe(null);
    }
    expect(await journal.getActiveOwner()).toEqual(owner);
});

test("An expired session pauses pending work before another page reads the owner end", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const pageBus = new EventBus();
    const { scope } = newPage(undefined, undefined, undefined, {}, pageBus);
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    await scope.prepareQueueKey(WRAP_SECRET);
    await journal.intake(owner, { value: { name: "First draft" } }, { assured: true });
    await journal.intake(owner, { value: { name: "Next draft" } }, { assured: true });
    const { scope: other } = newPage();
    await storage.journal(other);
    await other.registerOnlineOwner();
    const ended = Promise.withResolvers();
    after(
        other.registerPurge((endedOwner, reason, notice) =>
            ended.resolve({ endedOwner, reason, notice })
        )
    );
    const endpoint = "/web/session/get_session_info";
    onRpc(endpoint, () => {
        throw makeServerError({
            errorName: "odoo.http.session.SessionExpiredException",
            message: "Session expired",
        });
    });
    await makeMockServer();
    const settings = { silent: true };
    const forward = ({ detail }) => {
        if (detail.settings === settings) {
            pageBus.trigger("RPC:RESPONSE", detail);
        }
    };
    rpcBus.addEventListener("RPC:RESPONSE", forward);
    after(() => rpcBus.removeEventListener("RPC:RESPONSE", forward));

    await expect(rpc(endpoint, {}, settings)).rejects.toThrow("Session expired");
    expect(await ended.promise).toEqual({
        endedOwner: owner,
        reason: "session_expired",
        notice: true,
    });
    const rows = (await storage.records("queue")).sort((left, right) => left.seq - right.seq);
    expect(rows).toMatchObject([
        { seq: 1, state: "paused", reason: "session_expired" },
        { seq: 2, state: "paused", reason: "session_expired" },
    ]);
    expect(await other.getQueueKey()).toBe(null);
    expect(await journal.getActiveOwner()).toBe(null);
});

test("Guarded transport readiness clears when the authenticated owner changes", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    let info = sessionInfo();
    onRpc("/web/session/get_session_info", () => info);
    const journal = await storage.journal(offlineScope);
    await makeTestApp();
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
    test(`Only active offline registrations can signal an ended epoch in ${
        controlled ? "another worker's" : "an uncontrolled"
    } tab`, async () => {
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
    test(`Storage withholds a prebound owner when BroadcastChannel ${
        channelThrows ? "throws" : "is absent"
    } and no worker is available`, async () => {
        const storage = nativeStorage();
        patchWithCleanup(browser, {
            BroadcastChannel: channelThrows
                ? class {
                      constructor() {
                          throw new DOMException("Channel disabled", "SecurityError");
                      }
                  }
                : undefined,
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
                browser.dispatchEvent(
                    Object.assign(new Event("storage"), {
                        key,
                        storageArea: noticeStorage,
                        oldValue,
                        newValue: null,
                    })
                );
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

for (const [bound, title] of [
    [false, "Never-bound logout ends the owner and notifies both registrations and other tabs"],
    [true, "Owner end reaches every registration and other pages without a controller"],
]) {
    test(title, async () => {
        const storage = nativeStorage();
        const messages = [];
        const unrelated = workerRegistration("/scoped_app/unrelated", (message) =>
            messages.push(message)
        );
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
        if (bound) {
            expect(await logoutPage.registerOnlineOwner()).toEqual(owner);
        } else {
            expect(logoutPage.getBoundOfflineOwner()).toBe(null);
        }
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
}

test("Only a registered offline worker can report that the current epoch ended", async () => {
    const storage = nativeStorage();
    const registration = workerRegistration(ROOT_SCOPE);
    const worker = workerBoundary({
        controlled: registration.active,
        registrations: [registration],
    });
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

test("Ending after a journal failure still notifies both registrations and fences another page", async () => {
    const storage = nativeStorage();
    const retiring = Promise.withResolvers();
    const release = Promise.withResolvers();
    const notified = Promise.withResolvers();
    const otherStopped = Promise.withResolvers();
    workerBoundary({
        registrations: [
            workerRegistration(ROOT_SCOPE, () => {
                expect.step("Notify root worker");
                throw new DOMException("Worker stopped", "InvalidStateError");
            }),
            workerRegistration("/scoped_app/crm", (message) => {
                expect.step("Notify scoped worker");
                notified.resolve(message);
            }),
        ],
    });
    onlineIdentity();
    const { scope } = newPage(undefined, undefined, undefined, {
        async clearOfflineShell(epoch) {
            retiring.resolve(epoch);
            await release.promise;
        },
    });
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    after(async () => {
        const cache = await window.caches.open("odoo-sw-cache");
        await cache.delete(`/.odoo-offline-worker/v1/${owner.epoch}/retired/`);
    });
    const { scope: other } = newPage();
    const otherJournal = await storage.journal(other);
    expect(await other.registerOnlineOwner()).toEqual(owner);
    after(other.registerPurge(otherStopped.resolve));

    journal.close();
    expect(await scope.getActiveOwner()).toBe(null);
    const ending = scope.endOfflineOwner();
    let completed = false;
    void ending.then(() => {
        completed = true;
    });
    try {
        expect(scope.endOfflineOwner()).toBe(ending);
        expect(await retiring.promise).toBe(owner.epoch);
        expect(await notified.promise).toEqual({
            type: "offline_owner",
            state: "ended",
            epoch: owner.epoch,
        });
        expect(await otherStopped.promise).toEqual(owner);
        expect(await otherJournal.getActiveOwner()).toEqual(owner);
        expect(await other.getReadKey()).toBe(null);
        expect(completed).toBe(false);
        expect.verifySteps(["Notify root worker", "Notify scoped worker"]);
    } finally {
        release.resolve();
        await ending;
    }
    expect(completed).toBe(true);
});

test("A failed end retires both cached shells until a verified online boot rotates the epoch", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    patchWithCleanup(browser, { BroadcastChannel: undefined });
    const { scope: unnotified } = newPage();
    await storage.journal(unnotified);
    expect(await unnotified.registerOnlineOwner()).toEqual(owner);
    const staleNavigation = browser.performance.now();
    const prefix = `/.odoo-offline-worker/v1/${owner.epoch}/`;
    const untouched = `/.odoo-offline-worker/v1/${browser.crypto.randomUUID()}/boot/`;
    const keys = [`${prefix}candidate/`, `${prefix}boot/`, untouched];
    const cacheNames = ["odoo-sw-cache", "odoo-sw-cache:/scoped_app/crm"];
    const caches = await Promise.all(cacheNames.map((name) => window.caches.open(name)));
    after(() =>
        Promise.all(
            caches.flatMap((cache) =>
                [...keys, `${prefix}retired/`].map((key) => cache.delete(key))
            )
        )
    );
    await Promise.all(
        caches.flatMap((cache) => keys.map((key) => cache.put(key, new Response("saved"))))
    );

    patchWithCleanup(journal._db, {
        transaction(stores, mode, options) {
            const tx = super.transaction(stores, mode, options);
            if (mode === "readwrite") {
                expect(tx.durability).toBe("strict");
                queueMicrotask(() => tx.abort());
            }
            return tx;
        },
    });
    await scope.endOfflineOwner();
    for (const cache of caches) {
        expect(await cache.match(`${prefix}candidate/`)).toBe(undefined);
        expect(await cache.match(`${prefix}boot/`)).toBe(undefined);
        expect(await (await cache.match(untouched))?.text()).toBe("saved");
    }
    expect(await offlineJournal.isOfflineShellRetired(owner.epoch)).toBe(true);
    expect(await unnotified.getReadKey()).toBe(null);
    attribute(document.documentElement, BOOT_EPOCH, owner.epoch);
    const { scope: offline } = newPage();
    const pending = await storage.journal(offline);
    expect(await pending.getActiveOwner()).toEqual(owner);
    expect(await offline.getReadKey()).toBe(null);
    document.documentElement.removeAttribute(BOOT_EPOCH);
    const { scope: stale } = newPage(staleNavigation);
    await storage.journal(stale);
    expect(await stale.registerOnlineOwner()).toBe(null);
    const { scope: signedIn } = newPage();
    await storage.journal(signedIn);
    const renewed = await signedIn.registerOnlineOwner();
    expect(renewed.epoch).not.toBe(owner.epoch);
    expect(await pending.endOwner(owner.epoch)).toBe(false);
    expect(await signedIn.isOwnerActive(renewed)).toBe(true);
    const { owner: nextUser } = await pending.activateOwner({ db: owner.db, uid: owner.uid + 1 });
    const at = await offlineJournal.getOfflineShellRetirement(owner.epoch);
    const navigationAt = browser.performance.timeOrigin + browser.performance.now();
    expect(await pending.activateOwner(owner, navigationAt, { epoch: owner.epoch, at })).toEqual({
        owner: null,
        previous: null,
    });
    expect(await pending.getActiveOwner()).toEqual(nextUser);
});

for (const snapshot of [false, true]) {
    test(`Owner ${
        snapshot ? "snapshot" : "commit"
    } checks share only the same work batch`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const probing = Promise.withResolvers();
        const release = Promise.withResolvers();
        let hold = false;
        let retired = false;
        let probes = 0;
        let reads = 0;
        const { scope } = newPage(undefined, undefined, undefined, {
            async isOfflineShellRetired() {
                probes++;
                if (hold) {
                    hold = false;
                    probing.resolve();
                    return release.promise;
                }
                return retired;
            },
        });
        const journal = await storage.journal(scope);
        const owner = await scope.registerOnlineOwner();
        probes = 0;
        patchWithCleanup(journal, {
            assertOwner(...args) {
                reads++;
                return super.assertOwner(...args);
            },
        });
        const check = () => scope.checkBoundOfflineOwner(owner, { snapshot });
        expect(await Promise.all(Array.from({ length: 32 }, check))).toEqual(Array(32).fill(owner));
        expect([reads, probes]).toEqual([1, 1]);

        hold = true;
        const prior = check();
        try {
            await probing.promise;
            if (snapshot) {
                retired = true;
            } else {
                await journal.endOwner(owner.epoch);
            }
            expect(await check()).toBe(null);
            expect([reads, probes]).toEqual([3, snapshot ? 4 : 2]);
        } finally {
            release.resolve(false);
            expect(await prior).toBe(null);
        }
        expect(scope.getBoundOfflineOwner()).toBe(null);
    });
}

test("A journal version change preserves local end hooks until the epoch is retired", async () => {
    const storage = nativeStorage();
    const scoped = workerRegistration("/scoped_app/crm");
    const worker = workerBoundary({ registrations: [scoped] });
    onlineIdentity();
    let retiredEpoch;
    const { scope } = newPage(undefined, undefined, undefined, {
        isOfflineShellRetired: async (epoch) => epoch === retiredEpoch,
    });
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    after(
        scope.registerPurge((affected, reason) => expect.step([affected, reason]), {
            onUnboundVersionChange: true,
        })
    );
    after(scope.registerLocalOwnerEnd((reason) => expect.step(reason)));
    const unregister = scope.registerLocalOwnerEnd(() => expect.step("Unregistered listener"));
    unregister();

    const upgraded = await requestResult(
        browser.indexedDB.open("offline_queue", journal._db.version + 1)
    );
    upgraded.close();
    expect.verifySteps([[null, "versionchange"]]);
    expect(scope.getBoundOfflineOwner()).toBe(null);
    workerMessage(worker, owner.epoch, scoped.active);
    await tick();
    expect.verifySteps([]);

    retiredEpoch = owner.epoch;
    workerMessage(worker, owner.epoch, scoped.active);
    await expect.waitForSteps([[owner, "owner_changed"], "owner_changed"]);
    expect(await scope.getReadKey()).toBe(null);
    workerMessage(worker, owner.epoch, scoped.active);
    await tick();
    expect.verifySteps([]);
});

test("Session expiry fences the page before cache retirement and waits before navigation", async () => {
    const storage = nativeStorage();
    mockLocation.assign("/odoo");
    const retiring = Promise.withResolvers();
    const release = Promise.withResolvers();
    workerBoundary({
        registrations: [workerRegistration(ROOT_SCOPE, () => expect.step("Notify worker"))],
    });
    onlineIdentity();
    const { scope } = newPage(undefined, undefined, undefined, {
        async clearOfflineShell(epoch) {
            retiring.resolve(epoch);
            await release.promise;
            expect.step("Retire cached shell");
        },
    });
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    after(
        scope.registerPurge((owner, reason, _notice, completion) => {
            expect.step(reason);
            void completion.then(() => expect.step("Navigate"));
        })
    );

    const navigation = scope.navigateAfterOfflineSignOut(
        "Sign in again to send your changes",
        () => true
    );
    const ending = scope.endOfflineOwner("session_expired");
    try {
        expect(scope.getBoundOfflineOwner()).toBe(null);
        expect(await retiring.promise).toBe(owner.epoch);
        expect(await journal.getActiveOwner()).toBe(null);
        expect(mockLocation.pathname).toBe("/odoo");
        expect.verifySteps(["session_expired", "Notify worker"]);
    } finally {
        release.resolve();
        await ending;
    }
    await navigation;
    expect(mockLocation.pathname).toBe("/web/login");
    expect.verifySteps(["Retire cached shell", "Navigate"]);
});

for (const mismatch of ["user", "database"]) {
    test(`Never-bound logout cannot end the persisted epoch of a different ${mismatch}`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const { scope: first } = newPage();
        const journal = await storage.journal(first);
        const owner = await first.registerOnlineOwner();
        onlineIdentity(
            mismatch === "user" ? "scope_test" : "other_db",
            mismatch === "user" ? 28 : 27
        );
        const { scope: other } = newPage();
        await storage.journal(other);
        await other.endOfflineOwner();
        expect(await journal.getActiveOwner()).toEqual(owner);
    });
}

for (const wasBound of [false, true]) {
    test(`A stale ${
        wasBound ? "bound" : "unbound"
    } tab cannot end a new epoch of the same owner`, async () => {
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
            BroadcastChannel:
                channelUnavailable === "missing"
                    ? undefined
                    : class {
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

async function seedBootInputs(scope, owner, missing) {
    const previousVersion = await scope.readOfflineMenuVersion();
    const menus = new scope.OfflineMenuDB(scope.getOfflineMenuVersion(), {
        epoch: owner.epoch,
        previousVersion,
    });
    const { db, uid } = owner;
    const key = missing === "menus" ? { debug: false } : { debug: false, db, uid };
    await menus.write("menu", JSON.stringify(key), JSON.stringify(MENUS));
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
    Object.defineProperty(realm.crypto, "randomUUID", { value: undefined });
    const listeners = {};
    const network = [];
    const assetRequests = [];
    let cacheCalls = 0;
    let cacheScans = 0;
    let clientBindingPuts = 0;
    let notices = [];
    let failedNotices = [];
    let ownerEndAborts = [];
    let windows = [];
    let webResponse = null;
    let expiry = false;
    let clientLookupFails = false;
    let bindingLookupFails = false;
    let ownerEndFails = false;
    let readinessWriteFails = false;
    let fenceWriteFails = false;
    let fenceWriteFailures = 0;
    let holdClientBinding;
    async function holdUntilReleased(port) {
        await new Promise((resolve) => {
            port.onmessage = resolve;
            port.postMessage("started");
        });
        port.close();
    }
    const responseURLHeader = "X-Hoot-Response-URL";
    const storage = realm.caches;
    const nativeCacheKeys = realm.Cache.prototype.keys;
    realm.Cache.prototype.keys = function (...args) {
        cacheScans++;
        return nativeCacheKeys.apply(this, args);
    };
    const nativeCachePut = realm.Cache.prototype.put;
    realm.Cache.prototype.put = async function (key, response) {
        if (typeof key === "string" && key.includes("/v1/client/")) {
            clientBindingPuts++;
        }
        if (fenceWriteFails && typeof key === "string" && key.includes("/redirect-fence/")) {
            fenceWriteFailures++;
            throw new DOMException("Cache quota exceeded", "QuotaExceededError");
        }
        await nativeCachePut.call(this, key, response);
        if (
            holdClientBinding &&
            typeof key === "string" &&
            key.endsWith(`/client/${holdClientBinding.id}`)
        ) {
            await holdUntilReleased(holdClientBinding.port);
        }
    };
    const nativeImport = realm.importScripts.bind(realm);
    const nativeOpen = realm.indexedDB.open.bind(realm.indexedDB);
    const nativeTransaction = realm.IDBDatabase.prototype.transaction;
    realm.IDBDatabase.prototype.transaction = function (stores, mode, options) {
        const transaction = nativeTransaction.call(this, stores, mode, options);
        if (this.name === journalName && mode === "readwrite" && stores.includes("scope")) {
            if (ownerEndFails && stores.includes("placeholders")) {
                transaction.addEventListener("abort", () =>
                    ownerEndAborts.push({
                        version: this.version,
                        durability: transaction.durability,
                        stores: [...transaction.objectStoreNames],
                    })
                );
                queueMicrotask(() => transaction.abort());
            } else if (readinessWriteFails && stores.length === 1) {
                queueMicrotask(() => transaction.abort());
            }
        }
        return transaction;
    };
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
            has(name) {
                cacheCalls++;
                return storage.has(namespace + name);
            },
            open(name) {
                cacheCalls++;
                return storage.open(namespace + name);
            },
            async match(key, { cacheName }) {
                cacheCalls++;
                if (bindingLookupFails && key.includes("/v1/client/")) {
                    throw new Error("Client binding lookup unavailable");
                }
                const response = await storage.match(new URL(key, origin), {
                    cacheName: namespace + cacheName,
                });
                const responseURL = response?.headers.get(responseURLHeader);
                if (responseURL && !response.url) {
                    Object.defineProperty(response, "url", { value: responseURL });
                }
                return response;
            },
        },
    });
    realm.addEventListener = (type, listener) => (listeners[type] = listener);
    realm.importScripts = (url) => nativeImport(new URL(url, origin).href);
    realm.indexedDB.open = (name, ...args) =>
        nativeOpen(name === "offline_queue" ? journalName : name, ...args);
    realm.fetch = async (request, options) => {
        const url = new URL(typeof request === "string" ? request : request.url, origin);
        network.push(url.pathname);
        if (url.pathname === "/odoo/offline") {
            return new Response(neutral, { headers: { "Content-Type": "text/html" } });
        }
        if (url.pathname === "/web/session/get_session_info") {
            return Response.json(
                expiry
                    ? {
                          error: { data: { name: "odoo.http.session.SessionExpiredException" } },
                      }
                    : { result: {} }
            );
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
        if (url.href === asset || webResponse?.resources?.[url.href]) {
            body = webResponse?.resourceBodies?.[url.href] ?? "/* saved asset */";
            mime = webResponse?.resources?.[url.href] ?? "text/javascript";
            const assetRequest = new Request(url, options);
            assetRequests.push({
                url: url.href,
                cache: assetRequest.cache,
                credentials: assetRequest.credentials,
                redirect: assetRequest.redirect,
            });
        } else if (
            webResponse?.shell &&
            (typeof request === "string" || request.mode === "navigate")
        ) {
            const { declarations, shell, hold } = webResponse;
            body =
                `<!DOCTYPE html><html><head><script src="${asset}"></script>${
                    declarations ?? ""
                }<script>` +
                `odoo.__session_info__ = ${JSON.stringify(shell)};` +
                "const { user_context } = odoo.__session_info__; odoo.loadMenusPromise = odoo.reloadMenus();" +
                "</script></head><body>Saved pipeline</body></html>";
            mime = "text/html";
            if (hold) {
                await holdUntilReleased(hold);
            }
        } else {
            throw new TypeError("Failed to fetch");
        }
        const headers = { "Content-Type": mime, [responseURLHeader]: url.href };
        if (mime === "text/html") {
            headers["Cache-Control"] = "no-store";
        } else if (webResponse?.cacheControl?.[url.href]) {
            headers["Cache-Control"] = webResponse.cacheControl[url.href];
        }
        const response = new Response(body, { headers });
        const clone = response.clone.bind(response);
        Object.defineProperties(response, {
            url: { value: url.href },
            clone: { value: () => Object.defineProperty(clone(), "url", { value: url.href }) },
        });
        return response;
    };
    realm.importScripts("/web/static/src/service_worker.js");
    listen("message", async ({ data }) => {
        const { type, source, message, request, clientId, resultingClientId, replacesClientId } =
            data;
        try {
            if (data.windows) {
                windows = data.windows.map((client) => ({
                    type: "window",
                    ...client,
                    url: origin + client.url,
                    postMessage(value) {
                        const notice = [client.id, value.type, value.epoch];
                        if (client.noticeFails) {
                            failedNotices.push(notice);
                            throw new DOMException("Window closed", "InvalidStateError");
                        }
                        notices.push(notice);
                    },
                }));
            }
            if ("webResponse" in data) {
                webResponse = data.webResponse;
                expiry = data.expiry;
            }
            clientLookupFails = data.clientLookupFails;
            bindingLookupFails = data.bindingLookupFails;
            ownerEndFails = data.ownerEndFails;
            readinessWriteFails = data.readinessWriteFails;
            fenceWriteFails = data.fenceWriteFails;
            fenceWriteFailures = 0;
            holdClientBinding = data.holdClientBinding;
            const count = network.length;
            const assetCount = assetRequests.length;
            const waits = [];
            let result;
            let ack;
            listeners[type]({
                source: windows.find(({ id }) => id === source),
                data: message,
                request: request && {
                    method: "GET",
                    headers: new Headers(),
                    ...request,
                    url: new URL(request.url, origin).href,
                },
                clientId,
                resultingClientId,
                replacesClientId,
                ports: [{ postMessage: (data) => (ack = data) }],
                waitUntil: (work) => waits.push(work),
                respondWith: (work) => (result = work),
            });
            await Promise.all(waits);
            const response = await result;
            realm.postMessage({
                ack,
                notices,
                failedNotices,
                ownerEndAborts,
                fenceWriteFailures,
                intercepted: Boolean(result),
                network: network.slice(count),
                cacheCalls,
                cacheScans,
                clientBindingPuts,
                assetRequests: assetRequests.slice(assetCount),
                body: await response?.text?.(),
                mime: response?.headers?.get("content-type"),
                responseURL: response?.url,
                responseType: response?.type,
            });
            notices = [];
            failedNotices = [];
            ownerEndAborts = [];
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
    const cacheName = (scope) =>
        namespace + (scope === ROOT_SCOPE ? "odoo-sw-cache" : `odoo-sw-cache:${scope}`);
    after(async () => {
        for (const name of await nativeCaches.keys()) {
            if (name.startsWith(namespace)) {
                await nativeCaches.delete(name);
            }
        }
    });
    return workerScopeFixture(path, {
        owner,
        journal,
        origin,
        asset,
        namespace,
        storage,
        nativeCaches,
        cacheName,
    });
}

async function workerScopeFixture(path, shared) {
    const { owner, journal, origin, asset, namespace, storage, nativeCaches, cacheName } = shared;
    const spawn = () => {
        const config = {
            origin,
            path,
            namespace,
            journalName: storage.journalName,
            asset,
            neutral: NEUTRAL_DOCUMENT,
        };
        const source = new Blob([`(${isolatedWorker.toString()})(${JSON.stringify(config)})`], {
            type: "text/javascript",
        });
        const blob = URL.createObjectURL(source);
        const worker = new globals.Worker(blob);
        after(() => {
            worker.terminate();
            URL.revokeObjectURL(blob);
        });
        return (type, data, transfers = []) =>
            new Promise((resolve, reject) => {
                worker.onmessage = ({ data }) =>
                    data.error ? reject(new Error(data.error)) : resolve(data);
                worker.onerror = ({ message }) => reject(new Error(message));
                worker.postMessage({ type, ...data }, transfers);
            });
    };
    const bootURL = path === ROOT_SCOPE ? `${path}/crm` : path;
    const precursor = { id: "connected-document", url: bootURL };
    const copy = {
        db: owner.db,
        uid: owner.uid,
        registry_hash: session.registry_hash,
        is_internal_user: true,
    };
    const run = spawn();
    const install = await run("install", { webResponse: { shell: copy } });
    const prepare = async (details = {}) => {
        const requestId = browser.crypto.randomUUID();
        const epoch = details.epoch ?? owner.epoch;
        const source = details.source ?? { ...precursor, url: details.path ?? bootURL };
        await run("message", {
            source: source.id,
            windows: details.windows ?? [source],
            message: {
                type: "offline_session",
                epoch,
                requestId,
                sessionInfo: details.copy ?? copy,
            },
            webResponse: {
                ...details.webResponse,
                shell: { ...(details.shell ?? copy), browser_cache_secret: READ_SECRET },
            },
        });
        return run("message", {
            source: source.id,
            message: {
                type: "offline_precache",
                epoch,
                requestId,
                urls: [asset],
                ...details.message,
            },
        });
    };
    const stage = async (details) => (await prepare(details)).ack;
    const navigation = ({ url = bootURL, ...event } = {}) => ({
        request: { mode: "navigate", destination: "document", url },
        webResponse: null,
        resultingClientId: "offline-document",
        ...event,
    });
    const navigate = (details) => run("fetch", navigation(details));
    const settle = ({ epoch, requestId, generation }, windows = [precursor]) =>
        run("message", {
            windows,
            source: precursor.id,
            message: { type: "offline_precache_settled", epoch, requestId, generation },
        });
    return {
        owner,
        journal,
        storage,
        asset,
        run,
        spawn,
        prepare,
        stage,
        navigate,
        navigation,
        settle,
        cacheName,
        nativeCaches,
        origin,
        bootURL,
        precursor,
        install,
        copy,
        atScope: (path) => workerScopeFixture(path, shared),
    };
}

for (const path of [ROOT_SCOPE, "/scoped_app/crm"]) {
    test(`Worker handlers at ${path} publish the exact generation and reject incomplete or wrong-scope boots`, async () => {
        const f = await workerFixture(path);
        const cache = await f.nativeCaches.open(f.cacheName(path));
        expect(f.install.network.toSorted()).toEqual(
            path === ROOT_SCOPE ? ["/odoo/offline"] : ["/odoo/offline", "/scoped_app/crm"]
        );
        expect((await cache.keys()).map(({ url }) => new URL(url).pathname)).toEqual([
            "/odoo/offline",
        ]);
        const first = await f.stage();
        expect(first).toMatchObject({ ready: true, scope: path, resources: [f.asset] });
        expect((await f.navigate()).body).toBe(NEUTRAL_DOCUMENT);
        expect(await f.journal.setBootReady(f.owner, path, first, null)).toBe(true);
        await f.settle(first);
        const ready = await f.navigate();
        expect(ready.body).toInclude(`data-odoo-offline-generation="${first.generation}"`);
        expect(ready.body).not.toInclude("browser_cache_secret");
        await f.navigate({ resultingClientId: "closed-document" });
        expect((await f.navigate({ url: `${f.bootURL}?db=wrong_database` })).body).toBe(
            NEUTRAL_DOCUMENT
        );
        expect((await f.navigate({ url: "/web/other" })).body).toBe(NEUTRAL_DOCUMENT);
        const offline = { id: "offline-document", url: f.bootURL };
        const font = `${f.origin}/web/static/fonts/late.woff2`;
        const next = await f.stage({
            windows: [f.precursor, offline],
            message: { assets: [{ url: font, kind: "font" }] },
            webResponse: { resources: { [font]: "font/woff2" } },
        });
        expect(next).toMatchObject({
            ready: true,
            previousGeneration: first.generation,
            resources: [f.asset, font].sort(),
        });
        expect((await f.navigate()).body).toInclude(first.generation);
        expect(await f.journal.setBootReady(f.owner, path, next, first.generation)).toBe(true);
        await f.settle(next, [f.precursor, offline]);
        const request = { url: f.asset, destination: "script" };
        expect(await f.run("fetch", { clientId: offline.id, request })).toMatchObject({
            body: "/* saved asset */",
            network: [],
        });
        expect(await f.journal.setBootReady(f.owner, path, false, first.generation)).toBe(false);
        await f.settle(next);
        const keys = await cache.keys();
        expect(keys.some(({ url }) => url.endsWith(`/${first.generation}/`))).toBe(false);
        expect(keys.some(({ url }) => url.endsWith("/client/closed-document"))).toBe(false);
        const resource = keys.filter(({ url }) => url.endsWith(encodeURIComponent(f.asset)));
        expect(resource.length).toBe(1);
        expect(resource[0].url).toInclude(first.generation);
        expect(
            keys.some(({ url }) => url.endsWith(`/${next.generation}/${encodeURIComponent(font)}`))
        ).toBe(true);
        expect(await cache.delete(resource[0])).toBe(true);
        expect((await f.navigate()).body).toBe(NEUTRAL_DOCUMENT);
        expect(await f.journal.getBootReadiness(path, f.owner.epoch)).toBe(undefined);
    });
}

for (const condition of ["intact shell", "missing asset", "unbound page"]) {
    test(`Rechecking an offline document after readiness invalidation: ${condition}`, async () => {
        patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
        mockLocation.assign(ROOT_SCOPE);
        const f = await workerFixture();
        const boot = await f.stage();
        const { owner, journal } = f;
        expect(await journal.setBootReady(owner, ROOT_SCOPE, boot, null)).toBe(true);
        const client = { id: "offline-document", url: f.bootURL };
        const windows = [client, f.precursor];
        expect((await f.navigate({ windows, resultingClientId: client.id })).body).toInclude(
            boot.generation
        );
        expect(await journal.setBootReady(owner, ROOT_SCOPE, false, boot.generation)).toBe(true);
        if (condition === "missing asset") {
            const cache = await f.nativeCaches.open(f.cacheName(ROOT_SCOPE));
            const key = (await cache.keys()).find(({ url }) =>
                url.endsWith(encodeURIComponent(f.asset))
            );
            expect(await cache.delete(key)).toBe(true);
        }

        attribute(document.documentElement, BOOT_EPOCH, owner.epoch);
        attribute(document.documentElement, "data-odoo-offline-generation", boot.generation);
        const { scope } = newPage();
        await f.storage.journal(scope);
        await seedBootInputs(scope, owner);
        const sent = Promise.withResolvers();
        const registration = workerRegistration(ROOT_SCOPE, (message, [port] = []) => {
            if (port) {
                sent.resolve({ message, port });
            }
        });
        workerBoundary({ controlled: registration.active });
        const pending = scope.precacheOfflineShell({ scope: ROOT_SCOPE });
        const request = await Promise.race([sent.promise, pending]);
        expect(request?.message).toMatchObject({
            type: "offline_precache",
            generation: boot.generation,
            assets: [],
        });
        if (request) {
            const { message, port } = request;
            const source = condition === "unbound page" ? f.precursor : client;
            const { ack, network } = await f.run("message", {
                source: source.id,
                windows,
                message,
            });
            expect(network).toEqual([]);
            port.postMessage(ack);
            port.close();
        }
        const ack = await pending;
        expect(await journal.getBootReadiness(ROOT_SCOPE, owner.epoch)).toBe(undefined);
        if (condition === "intact shell") {
            expect(ack).toMatchObject({ generation: boot.generation, previousGeneration: null });
            expect(await scope.setOfflineBootReady(ack)).toBe(true);
            expect((await f.navigate({ replacesClientId: client.id, windows })).body).toInclude(
                boot.generation
            );
        } else {
            expect(ack).toBe(null);
            expect((await f.navigate({ windows })).body).toBe(NEUTRAL_DOCUMENT);
        }
    });
}

test("Precache uses normal HTTP caching for versioned public bundles and fonts", async () => {
    const f = await workerFixture();
    const script = `${f.origin}/web/assets/13579ac/web.assets_web.min.js`;
    const font = `${f.origin}/web/assets/13579ac/web.odoo_ui_icons.min.woff2`;
    const { ack, assetRequests } = await f.prepare({
        message: {
            assets: [
                { url: script, kind: "script" },
                { url: font, kind: "font" },
            ],
        },
        webResponse: {
            declarations: `<script src="${script}"></script>`,
            resources: { [script]: "text/javascript", [font]: "font/woff2" },
            cacheControl: {
                [script]: "public, max-age=31536000, immutable",
                [font]: "public, max-age=31536000, immutable",
            },
        },
    });
    expect(ack).toMatchObject({ ready: true, resources: [script, font, f.asset].sort() });
    expect(assetRequests.toSorted((left, right) => left.url.localeCompare(right.url))).toEqual([
        { url: script, cache: "default", credentials: "same-origin", redirect: "error" },
        { url: font, cache: "default", credentials: "same-origin", redirect: "error" },
        { url: f.asset, cache: "default", credentials: "omit", redirect: "error" },
    ]);
});

test("Shell reuse checks the complete typed manifest and cache without fetching or staging", async () => {
    patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
    mockLocation.assign(ROOT_SCOPE);
    const f = await workerFixture();
    const font = `${f.origin}/fonts/pipeline.woff2`;
    const image = `${f.origin}/theme/pipeline.svg`;
    const script = { url: f.asset, kind: "script" };
    const css = { url: image, kind: "css" };
    const assets = [script, css];
    const fontLink = (url) => `<link rel="preload" as="font" href="${url}">`;
    const proof = await f.stage({
        message: { assets },
        webResponse: {
            declarations: fontLink(font),
            resources: { [font]: "font/woff2", [image]: "image/svg+xml" },
        },
    });
    const resources = [font, image, f.asset].sort();
    expect(proof).toMatchObject({ ready: true, resources });
    expect(await f.journal.setBootReady(f.owner, ROOT_SCOPE, proof, null)).toBe(true);
    await f.settle(proof);

    const cache = await f.nativeCaches.open(f.cacheName(ROOT_SCOPE));
    const { scope } = newPage();
    let request;
    const registration = workerRegistration(ROOT_SCOPE, (message, [port] = []) => {
        if (port) {
            request.resolve({ message, port });
        }
    });
    workerBoundary({ controlled: registration.active });
    await f.storage.journal(scope);
    expect(await scope.registerOnlineOwner()).toEqual(f.owner);
    const source = { id: "new-online-document", url: f.bootURL };
    const capture = (declarations) =>
        f.navigate({
            windows: [source],
            resultingClientId: source.id,
            webResponse: { shell: f.copy, declarations },
        });
    await capture(fontLink(font));
    const resumed = f.spawn();
    const reuse = async (current, beforeReply) => {
        request = Promise.withResolvers();
        const result = scope.restoreOfflinePrecache(proof, current);
        const { message, port } = await Promise.race([request.promise, result]);
        expect(message).toMatchObject({
            type: "offline_precache",
            generation: proof.generation,
            assets: current,
        });
        const { ack, network } = await resumed("message", {
            windows: [source],
            source: source.id,
            message,
        });
        expect(network).toEqual([]);
        await beforeReply?.(ack);
        port.postMessage(ack);
        port.close();
        return result;
    };

    const keys = (await cache.keys()).map(({ url }) => url);
    const restored = await reuse([{ ...css, kind: "image" }, script, script]);
    expect(restored).toMatchObject({ generation: proof.generation, resources });
    expect(await scope.setOfflineBootReady(restored)).toBe(false);
    expect((await cache.keys()).map(({ url }) => url)).toEqual(keys);
    expect(await f.journal.getBootReadiness(ROOT_SCOPE, f.owner.epoch)).toEqual(proof);

    for (const current of [
        [script],
        [...assets, { url: `${f.origin}/theme/extra.svg`, kind: "image" }],
        [script, { ...css, kind: "style" }],
    ]) {
        expect(await reuse(current)).toBe(null);
    }
    for (const changed of [
        "",
        fontLink(`${f.origin}/fonts/new.woff2`),
        fontLink(font).replace('as="font"', 'as="style"'),
    ]) {
        await capture(changed);
        expect(await reuse(assets)).toBe(null);
    }
    await capture(fontLink(font));
    const entry = keys.find((key) => key.endsWith(`/${encodeURIComponent(font)}`));
    const saved = await cache.match(entry);
    await cache.put(
        entry,
        new Response("Not a font", { headers: { "Content-Type": "text/html" } })
    );
    expect(await reuse(assets)).toBe(null);
    const wrongURL = "data:font/woff2,wrong-source";
    const wrongSource = await Reflect.get(globals, "fetch", window)(wrongURL);
    await cache.put(entry, wrongSource);
    expect((await cache.match(entry)).url).toBe(wrongURL);
    expect(await reuse(assets)).toBe(null);
    await cache.delete(entry);
    expect(await reuse(assets)).toBe(null);
    await cache.put(entry, saved);
    expect(
        await reuse(assets, async (ack) => {
            expect(ack.ready).toBe(true);
            await f.journal.setBootReady(f.owner, ROOT_SCOPE, false, proof.generation);
        })
    ).toBe(null);
});

test("Worker handlers correlate refusals without accepting malformed or unproven messages", async () => {
    const f = await workerFixture();
    expect(await f.stage({ message: { requestId: "not-a-worker-request" } })).toBe(undefined);
    expect(await f.stage({ path: "/scoped_app/crm" })).toMatchObject({
        ready: false,
        resources: [],
    });
    expect(await f.stage({ path: `${f.bootURL}?db=wrong_database` })).toMatchObject({
        ready: false,
    });
    expect(await f.stage({ epoch: browser.crypto.randomUUID() })).toMatchObject({ ready: false });
    expect(
        await f.stage({
            copy: { db: f.owner.db, uid: f.owner.uid + 1, registry_hash: session.registry_hash },
        })
    ).toMatchObject({ ready: false });
    const ready = await f.stage();
    await f.journal.setBootReady(f.owner, ROOT_SCOPE, ready, null);
    const cache = await f.nativeCaches.open(f.cacheName(ROOT_SCOPE));
    const manifest = (await cache.keys()).find(({ url }) => url.endsWith(`/${ready.generation}/`));
    await cache.put(manifest, Response.json({ html: "invalid", resources: [f.asset] }));
    expect((await f.navigate()).body).toBe(NEUTRAL_DOCUMENT);
    expect(await f.journal.isBootReady(ROOT_SCOPE, f.owner.epoch)).toBe(false);
    const replacement = await f.journal.activateOwner({
        db: f.owner.db,
        uid: f.owner.uid,
        registryHash: "changed-registry",
    });
    expect(replacement.owner.epoch).toBe(f.owner.epoch);
    expect(await f.journal.setBootReady(f.owner, ROOT_SCOPE, ready, null)).toBe(false);
});

test("An oversized resource inventory leaves the published shell ready", async () => {
    const f = await workerFixture();
    const ready = await f.stage();
    expect(await f.journal.setBootReady(f.owner, ROOT_SCOPE, ready, null)).toBe(true);
    await f.settle(ready);
    const urls = Array(257).fill(f.asset);
    const assets = Array(257).fill({ url: f.asset, kind: "script" });
    for (const inventory of [{ urls }, { assets }, { urls, assets: [assets[0]] }]) {
        expect(await f.stage({ message: inventory })).toMatchObject({
            ready: false,
            resources: [],
        });
        expect(await f.journal.getBootReadiness(ROOT_SCOPE, f.owner.epoch)).toMatchObject({
            generation: ready.generation,
            resources: [f.asset],
        });
    }
    expect((await f.navigate()).body).toInclude(ready.generation);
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
        expect(await f.stage({ shell, copy: { ...f.copy, fields: pageFields } })).toMatchObject({
            ready: false,
        });
    }
    const ack = await f.stage({
        shell,
        copy: { ...f.copy, fields: { allowed: { access: true, companies: [1, 2] } } },
    });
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
        const { owner } = await f.journal.activateOwner({
            db: f.owner.db,
            uid: f.owner.uid + 1,
            registryHash: "current-owner",
        });
        const source = { id: "connected-new-owner", url: f.bootURL };
        const copy = { ...f.copy, uid: owner.uid, registry_hash: "current-owner" };
        const next = await f.stage({
            epoch: owner.epoch,
            copy,
            shell: copy,
            source,
            windows: [old, source],
        });
        expect(await f.journal.setBootReady(owner, path, next, null)).toBe(true);

        const replacement = { id: "neutral-replacement", url: f.bootURL };
        const windows = [old, source, replacement];
        const denied = await f.navigate({
            replacesClientId: old.id,
            resultingClientId: undefined,
            windows,
        });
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
        expect(
            (
                await f.navigate({
                    replacesClientId: replacement.id,
                    resultingClientId: undefined,
                    clientLookupFails: true,
                })
            ).body
        ).toInclude("neutral fallback");
        expect(await f.run("fetch", { clientId: replacement.id, request })).toMatchObject({
            mime: "image/svg+xml",
            network: [],
        });
        expect(await (await cache.match(bindingKey(replacement.id))).json()).toMatchObject({
            denied: true,
        });

        const resumed = f.spawn();
        const later = { id: "another-neutral", url: f.bootURL };
        const repeated = await resumed(
            "fetch",
            f.navigation({
                windows: [replacement, later],
                clientId: replacement.id,
                resultingClientId: undefined,
            })
        );
        expect(repeated.body).not.toInclude("odoo.__session_info__");
        const nextMarker = /src="([^"]+)"/.exec(repeated.body)[1];
        await resumed("fetch", { clientId: later.id, request: { ...request, url: nextMarker } });
        expect(
            (
                await resumed(
                    "fetch",
                    f.navigation({ replacesClientId: later.id, bindingLookupFails: true })
                )
            ).body
        ).toBe(NEUTRAL_DOCUMENT);
        expect(
            (
                await resumed(
                    "fetch",
                    f.navigation({ replacesClientId: later.id, resultingClientId: undefined })
                )
            ).body
        ).toInclude("neutral fallback");
        const fresh = await resumed("fetch", f.navigation({ resultingClientId: undefined }));
        expect(fresh.body).toInclude(next.generation);
        const asset = /src="([^"]+)"/.exec(fresh.body)[1];
        expect(
            await resumed("fetch", {
                windows: [{ id: "fresh", url: f.bootURL }],
                clientId: "fresh",
                request: { url: asset, destination: "script" },
            })
        ).toMatchObject({ body: "/* saved asset */", network: [] });
    });
}

for (const path of [ROOT_SCOPE, "/scoped_app/crm"]) {
    test(`A proved online binding at ${path} is reused for owner and precache messages`, async () => {
        const f = await workerFixture(path);
        const { epoch } = f.owner;
        const navigation = await f.navigate({
            windows: [f.precursor],
            resultingClientId: f.precursor.id,
            webResponse: { shell: f.copy },
        });
        expect(navigation.clientBindingPuts).toBe(1);
        expect(navigation.cacheScans).toBe(1);

        const binding = await f.run("message", {
            source: f.precursor.id,
            message: { type: "offline_owner", epoch, state: "active" },
        });
        expect(binding.clientBindingPuts).toBe(navigation.clientBindingPuts);
        expect(binding.cacheScans).toBe(navigation.cacheScans);
        const prepared = await f.prepare();
        expect(prepared.clientBindingPuts).toBe(navigation.clientBindingPuts);
        expect(prepared.ack).toMatchObject({ ready: true, scope: path });
        expect(await f.journal.setBootReady(f.owner, path, prepared.ack, null)).toBe(true);
        expect((await f.navigate()).body).toInclude(prepared.ack.generation);
    });
}

test("Worker handlers release dead navigation candidates and leave proven healthy assets to the browser", async () => {
    const f = await workerFixture();
    const connected = await f.navigate({
        resultingClientId: f.precursor.id,
        webResponse: { shell: f.copy },
    });
    expect(connected.body).toInclude("Saved pipeline");
    expect(
        await f.run("fetch", {
            clientId: f.precursor.id,
            request: { url: f.asset, destination: "script" },
        })
    ).toMatchObject({ intercepted: false, network: [] });
    await f.navigate({ resultingClientId: "new-connected", webResponse: { shell: f.copy } });
    const requestId = browser.crypto.randomUUID();
    const { epoch } = f.owner;
    await f.run("message", {
        windows: [f.precursor],
        source: f.precursor.id,
        webResponse: null,
        message: { type: "offline_session", epoch, requestId, sessionInfo: f.copy },
    });
    expect(
        (
            await f.run("message", {
                source: f.precursor.id,
                message: { type: "offline_precache", epoch, requestId, urls: [f.asset] },
            })
        ).ack
    ).toMatchObject({ ready: false });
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
    const untagged = { ...request, url: f.asset };
    const healthy = await resumed("fetch", {
        windows: [offline, f.precursor],
        clientId: f.precursor.id,
        request: untagged,
    });
    expect(healthy).toMatchObject({ intercepted: false, network: [] });
    expect(await resumed("fetch", { clientId: offline.id, request })).toMatchObject({
        body: "/* saved asset */",
        network: [],
    });
    const saved = await resumed("fetch", { clientId: offline.id, request: untagged });
    expect(saved).toMatchObject({ body: "/* saved asset */", network: [] });
    const image = { url: "/web/image/neutral-fixture", destination: "image" };
    expect(await resumed("fetch", { clientId: offline.id, request: image })).toMatchObject({
        mime: "image/svg+xml",
        network: [],
    });
    expect(await resumed("fetch", { clientId: "healthy-client", request: image })).toMatchObject({
        intercepted: false,
        network: [],
    });
});

for (const path of [ROOT_SCOPE, "/scoped_app/crm"]) {
    const artwork = "/web/static/img/smiling_face.svg";
    test(`An observed stock illustration at ${path} is required for offline readiness`, async () => {
        const f = await workerFixture(path);
        const url = new URL(artwork, f.origin).href;
        const stock = await globals.fetch(url);
        expect(stock.ok).toBe(true);
        const svg = await stock.text();
        const observed = { url, kind: "css" };
        const { ack, assetRequests, network } = await f.prepare({
            message: { assets: [observed] },
            webResponse: { resources: { [url]: "image/svg+xml" }, resourceBodies: { [url]: svg } },
        });
        const resources = [f.asset, url].sort();
        expect(ack).toMatchObject({ ready: true, resources });
        expect(network).toEqual([
            f.bootURL,
            ...resources.map((resource) => new URL(resource).pathname),
        ]);
        expect(assetRequests).toEqual(
            resources.map((url) => ({
                url,
                cache: "default",
                credentials: "omit",
                redirect: "error",
            }))
        );
        const cache = await f.nativeCaches.open(f.cacheName(path));
        const manifestKey = `${f.origin}/.odoo-offline-worker/v1/${f.owner.epoch}/generation/${ack.generation}/`;
        const manifest = await (await cache.match(manifestKey)).json();
        const imageKey = manifestKey + encodeURIComponent(url);
        expect(manifest).toMatchObject({ resources });
        expect(manifest.assets).toInclude(observed);
        const response = await cache.match(imageKey);
        expect(response.headers.get("content-type")).toBe("image/svg+xml");
        expect(await response.text()).toBe(svg);

        expect(await f.journal.setBootReady(f.owner, path, ack, null)).toBe(true);
        await f.settle(ack);
        const verify = () =>
            f.run("message", {
                windows: [f.precursor],
                source: f.precursor.id,
                message: {
                    type: "offline_precache",
                    epoch: f.owner.epoch,
                    requestId: browser.crypto.randomUUID(),
                    generation: ack.generation,
                    assets: [{ ...observed, kind: "image" }],
                },
            });
        expect(await verify()).toMatchObject({ ack: { ready: true, resources }, network: [] });
        expect((await f.navigate()).body).toInclude(ack.generation);
        const offline = { id: "offline-document", url: f.bootURL };
        const request = { url, destination: "image" };
        expect(await f.run("fetch", { clientId: offline.id, request })).toMatchObject({
            body: svg,
            mime: "image/svg+xml",
            responseURL: url,
            network: [],
        });

        expect(await cache.delete(imageKey)).toBe(true);
        expect(await verify()).toMatchObject({ ack: { ready: false }, network: [] });
        expect(
            (await f.navigate({ windows: [offline], resultingClientId: "new-document" })).body
        ).toBe(NEUTRAL_DOCUMENT);
        expect(await f.journal.getBootReadiness(path, f.owner.epoch)).toBe(undefined);
        const fallback = await f.run("fetch", { clientId: offline.id, request });
        expect(fallback).toMatchObject({ mime: "image/svg+xml", responseURL: "", network: [] });
        expect(fallback.body.trim()).toBe(svg.trim());
    });

    test(`Only a bound offline client at ${path} gets the unwarmed stock illustration`, async () => {
        const f = await workerFixture(path);
        const stock = await globals.fetch(new URL(artwork, f.origin));
        expect(stock.ok).toBe(true);
        const { ack, network } = await f.prepare();
        expect(network).toEqual([f.bootURL, new URL(f.asset).pathname]);
        expect(ack.resources).toEqual([f.asset]);
        expect(await f.journal.setBootReady(f.owner, path, ack, null)).toBe(true);
        await f.settle(ack);
        expect((await f.navigate()).body).toInclude(ack.generation);

        const request = { url: artwork, destination: "image" };
        const offline = { id: "offline-document", url: f.bootURL };
        const result = await f.run("fetch", { windows: [offline], clientId: offline.id, request });
        expect(result).toMatchObject({ mime: "image/svg+xml", network: [] });
        expect(result.body.trim()).toBe((await stock.text()).trim());
        expect(await f.run("fetch", { clientId: f.precursor.id, request })).toMatchObject({
            intercepted: false,
            network: [],
        });
        await f.journal.endOwner(f.owner.epoch);
        expect(
            await f.run("fetch", { windows: [offline], clientId: offline.id, request })
        ).toMatchObject({
            intercepted: true,
            responseType: "error",
            body: "",
            network: [],
        });
    });
}

for (const hasReplacementId of [true, false]) {
    test(`A cold worker serves the first offline asset ${
        hasReplacementId ? "with" : "without"
    } a replacement ID`, async () => {
        const f = await workerFixture();
        const style = `${f.origin}/theme/pipeline.css?theme=dark`;
        const font = `${f.origin}/theme/pipeline.woff2`;
        const ready = await f.stage({
            message: { assets: [{ url: font, kind: "css" }] },
            webResponse: {
                declarations: `<link rel="stylesheet" href="${style}">`,
                resources: { [style]: "text/css", [font]: "font/woff2" },
            },
        });
        expect(await f.journal.setBootReady(f.owner, ROOT_SCOPE, ready, null)).toBe(true);

        const offline = { id: "offline-replacement", url: f.bootURL };
        const resultingClientId = hasReplacementId ? offline.id : undefined;
        const boot = await f.navigate({ resultingClientId });
        const taggedScript = /src="([^"]+)"/.exec(boot.body)[1];
        const taggedStyle = /href="([^"]+)"/.exec(boot.body)[1].replaceAll("&amp;", "&");
        const documentParameter = "__odoo_offline_document";
        const token = new URL(taggedScript).searchParams.get(documentParameter);
        expect(Boolean(token)).toBe(true);
        expect(new URL(taggedStyle).searchParams.get(documentParameter)).toBe(token);
        const client = { clientId: offline.id, windows: [offline] };
        const descendant = { url: font, destination: "font", referrer: taggedStyle };
        if (hasReplacementId) {
            const onlineNavigation = f.navigation({
                resultingClientId: "other-online-document",
                windows: [f.precursor],
                webResponse: { shell: f.copy },
            });
            expect((await f.spawn()("fetch", onlineNavigation)).body).toInclude("Saved pipeline");
        } else {
            expect(await f.spawn()("fetch", { ...client, request: descendant })).toMatchObject({
                responseType: "error",
                network: [],
            });
        }
        const cold = f.spawn();
        expect(
            await cold("fetch", {
                ...client,
                clientLookupFails: hasReplacementId,
                request: { url: taggedScript, destination: "script" },
            })
        ).toMatchObject({
            intercepted: true,
            body: "/* saved asset */",
            responseURL: "",
            network: [],
        });
        expect(
            await cold("fetch", { ...client, request: { url: taggedStyle, destination: "style" } })
        ).toMatchObject({
            body: "/* saved asset */",
            responseURL: "",
            network: [],
        });
        expect(
            await cold("fetch", { ...client, request: { url: style, destination: "style" } })
        ).toMatchObject({
            body: "/* saved asset */",
            responseURL: style,
            network: [],
        });

        const resumed = f.spawn();
        expect(await resumed("fetch", { ...client, request: descendant })).toMatchObject({
            intercepted: true,
            mime: "font/woff2",
            network: [],
        });
        expect(
            await resumed("fetch", { ...client, request: { url: f.asset, destination: "script" } })
        ).toMatchObject({
            body: "/* saved asset */",
            network: [],
        });
        await f.journal.endOwner(f.owner.epoch);
        expect(await f.spawn()("fetch", { ...client, request: descendant })).toMatchObject({
            responseType: "error",
            network: [],
        });
    });
}

test("Healthy RPC and typed static requests do not touch storage or fetch through a cold worker", async () => {
    const f = await workerFixture();
    const ready = await f.stage();
    expect(await f.journal.setBootReady(f.owner, ROOT_SCOPE, ready, null)).toBe(true);
    await f.navigate();
    for (const request of [
        { method: "POST", url: "/web/dataset/call_kw/crm.lead/web_read", destination: "" },
        { url: f.asset, destination: "script" },
    ]) {
        expect(await f.spawn()("fetch", { clientId: f.precursor.id, request })).toMatchObject({
            intercepted: false,
            network: [],
            cacheCalls: 0,
        });
    }
});

for (const [kind, redirect, { intent, expiry, endsOwner = false } = {}] of [
    ["opaque, valid session", null, { intent: "/web/login" }],
    ["opaque, expired session", null, { expiry: true }],
    ["readable, authorized login redirect", "/web/login", { intent: "/web/login" }],
    [
        "readable, requested login query and fragment",
        "/web/login?error=access",
        { intent: "web/login?error=access#form" },
    ],
    [
        "readable, redirected to login after expiry",
        "/web/login?redirect=%2Fodoo%2Fcrm",
        { endsOwner: true },
    ],
    [
        "readable, redirected to login instead of the requested login URL",
        "/web/login?redirect=%2Fodoo%2Fcrm",
        {
            intent: "/web/login",
            endsOwner: true,
        },
    ],
    ["readable, unrelated redirect", "/odoo/crm"],
]) {
    test(`Worker handlers preserve ${kind} and end the owner only on authoritative expiry`, async () => {
        const f = await workerFixture();
        const scopedPath = "/scoped_app/crm";
        const scoped = await f.atScope(scopedPath);
        const generations = [];
        for (const [fixture, path] of [
            [f, ROOT_SCOPE],
            [scoped, scopedPath],
        ]) {
            const ack = await fixture.stage();
            expect(ack.ready).toBe(true);
            expect(await f.journal.setBootReady(f.owner, path, ack, null)).toBe(true);
            await fixture.settle(ack);
            generations.push([path, ack.generation]);
        }
        const scopedCache = await f.nativeCaches.open(f.cacheName(scopedPath));
        const prefix = `${f.origin}/.odoo-offline-worker/v1/`;
        const otherEpoch = browser.crypto.randomUUID();
        await scopedCache.put(prefix + f.owner.epoch + "/sample/", new Response());
        await scopedCache.put(prefix + otherEpoch + "/sample/", new Response());
        const open = [
            f.precursor,
            { id: "other-scope", url: scopedPath },
            { id: "uncontrolled", url: "/web" },
        ];
        const result = await f.navigate({
            url: intent ? `${f.bootURL}?redirect=${encodeURIComponent(intent)}` : f.bootURL,
            replacesClientId: f.precursor.id,
            windows: open,
            webResponse: redirect ? { redirect } : "opaque",
            expiry,
        });
        expect(result).toMatchObject({ intercepted: true, network: [f.bootURL] });
        if (redirect) {
            expect(result).toMatchObject({
                responseURL: f.origin + redirect,
                body: "redirected page",
            });
        } else {
            expect(result.responseType).toBe("opaqueredirect");
        }
        expect(result.notices).toEqual(
            endsOwner ? open.map(({ id }) => [id, "offline_owner_ended", f.owner.epoch]) : []
        );
        expect(Boolean(await f.journal.getActiveOwner())).toBe(!endsOwner);
        expect(Boolean(await scopedCache.match(prefix + f.owner.epoch + "/sample/"))).toBe(
            !endsOwner
        );
        expect(Boolean(await scopedCache.match(prefix + otherEpoch + "/sample/"))).toBe(true);
        for (const [path, generation] of generations) {
            const ready = await f.journal.getBootReadiness(path, f.owner.epoch);
            if (endsOwner) {
                expect(Boolean(ready)).toBe(false);
            } else {
                expect(ready?.generation).toBe(generation);
                expect(ready?.resources).toEqual([f.asset]);
            }
        }
        const { body } = await f.navigate();
        if (!redirect || endsOwner) {
            expect(body).toBe(NEUTRAL_DOCUMENT);
            expect((await scoped.spawn()("fetch", scoped.navigation())).body).toBe(
                NEUTRAL_DOCUMENT
            );
        } else {
            expect(body).toInclude(generations[0][1]);
        }
    });
}

for (const failedWrite of ["journal readiness", "Cache Storage fence"]) {
    test(`An opaque redirect preserves verified assets when the ${failedWrite} write fails`, async () => {
        const f = await workerFixture("/scoped_app/crm");
        const root = await f.atScope(ROOT_SCOPE);
        const rootCache = await f.nativeCaches.open(f.cacheName(ROOT_SCOPE));
        const scopedCache = await f.nativeCaches.open(f.cacheName(f.bootURL));
        const fenceKey = `${f.origin}/.odoo-offline-worker/v1/${
            f.owner.epoch
        }/redirect-fence/${encodeURIComponent(f.bootURL)}`;
        const fault = {
            readinessWriteFails: failedWrite === "journal readiness",
            fenceWriteFails: failedWrite === "Cache Storage fence",
        };
        const offline = { id: "offline-before-redirect", url: f.bootURL };
        const fresh = { id: "fresh-server-document", url: f.bootURL };
        const preceding = { id: "candidate-before-redirect", url: f.bootURL };
        const windows = [f.precursor, offline, preceding, fresh];
        const scopedReady = await f.stage();
        const rootReady = await root.stage();
        expect(await f.journal.setBootReady(f.owner, f.bootURL, scopedReady, null)).toBe(true);
        expect(await f.journal.setBootReady(f.owner, ROOT_SCOPE, rootReady, null)).toBe(true);
        await f.settle(scopedReady, windows);
        const assetKeys = async () =>
            (await scopedCache.keys())
                .map(({ url }) => url)
                .filter((url) => url.includes("/generation/"));
        const beforeRedirect = await assetKeys();
        expect(beforeRedirect).toHaveLength(2);
        expect((await f.navigate({ resultingClientId: offline.id, windows })).body).toInclude(
            scopedReady.generation
        );
        await f.navigate({
            resultingClientId: preceding.id,
            windows,
            webResponse: { shell: f.copy },
        });
        let redirect = await f.navigate({
            url: `${f.bootURL}?db=another-db`,
            windows,
            webResponse: "opaque",
        });
        expect(redirect).toMatchObject({ responseType: "opaqueredirect", network: [f.bootURL] });
        expect(await rootCache.match(fenceKey)).toBe(undefined);
        redirect = await f.navigate({
            resultingClientId: "redirected",
            windows,
            webResponse: "opaque",
            ...fault,
        });
        expect(redirect).toMatchObject({
            responseType: "opaqueredirect",
            network: [f.bootURL],
            notices: [],
            fenceWriteFailures: Number(fault.fenceWriteFails),
        });
        expect(Boolean(await rootCache.match(fenceKey))).toBe(!fault.fenceWriteFails);
        expect(await f.journal.getActiveOwner()).toEqual(f.owner);
        expect((await f.journal.getBootReadiness(f.bootURL, f.owner.epoch)).generation).toBe(
            scopedReady.generation
        );
        expect((await f.journal.getBootReadiness(ROOT_SCOPE, f.owner.epoch)).generation).toBe(
            rootReady.generation
        );
        expect((await f.navigate({ windows })).body).toBe(NEUTRAL_DOCUMENT);
        if (!fault.fenceWriteFails) {
            expect((await root.spawn()("fetch", root.navigation())).body).toBe(NEUTRAL_DOCUMENT);
        }
        expect(
            await f.run("fetch", {
                clientId: offline.id,
                request: { url: f.asset, destination: "script" },
            })
        ).toMatchObject({ intercepted: true, body: "/* saved asset */", network: [] });
        const verify = (source) =>
            f.run("message", {
                source: source.id,
                windows,
                message: {
                    type: "offline_precache",
                    epoch: f.owner.epoch,
                    requestId: browser.crypto.randomUUID(),
                    generation: scopedReady.generation,
                    assets: [{ url: f.asset, kind: "script" }],
                },
            });
        expect(await verify(preceding)).toMatchObject({ ack: { ready: false }, network: [] });
        expect(await f.stage({ source: preceding, windows })).toMatchObject({ ready: false });
        expect((await f.navigate({ windows })).body).toBe(NEUTRAL_DOCUMENT);
        const online = await f.navigate({
            resultingClientId: fresh.id,
            windows,
            webResponse: { shell: f.copy },
        });
        expect(online).toMatchObject({ network: [f.bootURL], notices: [] });
        expect(online.body).toInclude("Saved pipeline");
        expect(await verify(fresh)).toMatchObject({
            ack: { ready: true, generation: scopedReady.generation },
            network: [],
        });
        expect((await f.navigate({ windows })).body).toInclude(scopedReady.generation);
        expect((await root.spawn()("fetch", root.navigation())).body).toInclude(
            rootReady.generation
        );
        expect(await assetKeys()).toEqual(beforeRedirect);
    });
}

test("Only a later same-version server shell lifts the opaque redirect fence", async () => {
    const f = await workerFixture();
    const ready = await f.stage();
    expect(await f.journal.setBootReady(f.owner, ROOT_SCOPE, ready, null)).toBe(true);
    const { port1, port2 } = new globals.MessageChannel();
    after(() => {
        port1.close();
        port2.close();
    });
    const started = new Promise((resolve) => {
        port1.onmessage = resolve;
    });
    const pending = f.spawn()(
        "fetch",
        f.navigation({
            resultingClientId: "held-online-document",
            webResponse: { shell: f.copy, hold: port2 },
        }),
        [port2]
    );
    await started;
    expect(await f.navigate({ webResponse: "opaque" })).toMatchObject({
        responseType: "opaqueredirect",
        network: [f.bootURL],
    });
    port1.postMessage("release");
    expect((await pending).body).toInclude("Saved pipeline");
    expect((await f.navigate()).body).toBe(NEUTRAL_DOCUMENT);
    await f.navigate({
        webResponse: { shell: { ...f.copy, registry_hash: "different-registry" } },
    });
    expect((await f.navigate()).body).toBe(NEUTRAL_DOCUMENT);
    await f.navigate({ webResponse: { shell: f.copy } });
    expect((await f.navigate()).body).toInclude(ready.generation);
});

test("A cross-scope redirect withholds a protected boot that was still being bound", async () => {
    const f = await workerFixture();
    const scoped = await f.atScope("/scoped_app/crm");
    const ready = await f.stage();
    expect(await f.journal.setBootReady(f.owner, ROOT_SCOPE, ready, null)).toBe(true);
    const id = "held-offline-document";
    const { port1, port2 } = new globals.MessageChannel();
    after(() => {
        port1.close();
        port2.close();
    });
    const started = new Promise((resolve) => {
        port1.onmessage = resolve;
    });
    const pending = f.spawn()(
        "fetch",
        f.navigation({
            resultingClientId: id,
            holdClientBinding: { id, port: port2 },
        }),
        [port2]
    );
    await started;
    expect(await scoped.navigate({ webResponse: "opaque" })).toMatchObject({
        responseType: "opaqueredirect",
        network: [scoped.bootURL],
        notices: [],
    });
    port1.postMessage("release");
    expect((await pending).body).toBe(NEUTRAL_DOCUMENT);
    const cache = await f.nativeCaches.open(f.cacheName(ROOT_SCOPE));
    expect(await cache.match(`${f.origin}/.odoo-offline-worker/v1/client/${id}`)).toBe(undefined);
    expect((await f.journal.getBootReadiness(ROOT_SCOPE, f.owner.epoch)).generation).toBe(
        ready.generation
    );
});

test("Worker expiry retires both shells when the journal write and a window notification fail", async () => {
    const scopedPath = "/scoped_app/crm";
    const f = await workerFixture(scopedPath);
    const root = await f.atScope(ROOT_SCOPE);
    const { owner, journal } = f;
    const prefix = `${f.origin}/.odoo-offline-worker/v1/${owner.epoch}/`;
    const rootOffline = { id: "offline-root", url: root.bootURL };
    const offline = { id: "offline-scoped", url: f.bootURL };
    const scopes = [
        [root, ROOT_SCOPE, rootOffline],
        [f, scopedPath, offline],
    ];
    const rootCache = await f.nativeCaches.open(f.cacheName(ROOT_SCOPE));
    const retirementKey = prefix + "retired/";
    for (const [fixture, path, client] of scopes) {
        const storeData = { savedRoute: fixture.bootURL };
        const ack = await fixture.stage({ shell: { ...fixture.copy, storeData } });
        expect(ack).toMatchObject({ ready: true, scope: path });
        expect(await journal.setBootReady(owner, path, ack, null)).toBe(true);
        await fixture.settle(ack);
        const { body } = await fixture.navigate({
            resultingClientId: client.id,
            windows: [client],
        });
        expect(body).toInclude(ack.generation);
        expect(body).toInclude(`"storeData":${JSON.stringify(storeData)}`);
    }
    expect(await journal.getActiveOwner()).toEqual(owner);
    expect(await rootCache.match(retirementKey)).toBe(undefined);

    const windows = [f.precursor, { ...offline, noticeFails: true }, rootOffline];
    const login = `/web/login?redirect=${encodeURIComponent(f.bootURL)}`;
    const result = await f.navigate({
        replacesClientId: offline.id,
        windows,
        webResponse: { redirect: login },
        ownerEndFails: true,
    });
    expect(result).toMatchObject({
        responseURL: f.origin + login,
        network: [f.bootURL],
        ownerEndAborts: [
            {
                version: 3,
                durability: "strict",
                stores: ["counters", "placeholders", "queue", "scope"],
            },
        ],
        failedNotices: [[offline.id, "offline_owner_ended", owner.epoch]],
        notices: [
            [f.precursor.id, "offline_owner_ended", owner.epoch],
            [rootOffline.id, "offline_owner_ended", owner.epoch],
        ],
    });
    expect(await journal.getActiveOwner()).toEqual(owner);
    expect(await journal.getOwnerEnd(owner.epoch)).toBe(null);
    const retirement = await rootCache.match(retirementKey);
    const readNativeBody = new globals.Response().text;
    expect(retirement?.status).toBe(200);
    const at = Number(await readNativeBody.call(retirement));
    expect(Number.isFinite(at) && at > 0).toBe(true);
    for (const [fixture, path, client] of scopes) {
        const cache = await f.nativeCaches.open(f.cacheName(path));
        const ownerKeys = (await cache.keys())
            .map(({ url }) => url)
            .filter((url) => url.startsWith(prefix));
        expect(ownerKeys).toEqual(path === ROOT_SCOPE ? [retirementKey] : []);
        const resumed = fixture.spawn();
        expect((await resumed("fetch", fixture.navigation({ windows: [client] }))).body).toBe(
            NEUTRAL_DOCUMENT
        );
        expect(
            await resumed("fetch", {
                clientId: client.id,
                request: { url: f.asset, destination: "script" },
            })
        ).toMatchObject({ intercepted: true, body: "", network: [] });
    }

    const signedIn = { id: "signed-in-document", url: f.bootURL };
    const navigationAt = browser.performance.timeOrigin + browser.performance.now();
    expect(
        (
            await f.navigate({
                resultingClientId: signedIn.id,
                windows: [offline, signedIn],
                webResponse: { shell: f.copy },
            })
        ).body
    ).toInclude("Saved pipeline");
    const { owner: successor } = await journal.activateOwner(
        {
            ...owner,
            registryHash: f.copy.registry_hash,
        },
        navigationAt,
        { epoch: owner.epoch, at }
    );
    expect(successor.epoch).not.toBe(owner.epoch);
    const ready = await f.stage({
        epoch: successor.epoch,
        source: signedIn,
        windows: [offline, signedIn],
    });
    expect(ready).toMatchObject({ ready: true });
    expect(await journal.setBootReady(successor, scopedPath, ready, null)).toBe(true);
    expect(
        (await f.navigate({ replacesClientId: offline.id, windows: [offline, signedIn] })).body
    ).toBe(NEUTRAL_DOCUMENT);
    expect((await f.navigate({ resultingClientId: "fresh-scoped" })).body).toInclude(
        ready.generation
    );
});

test("Worker handlers keep the old document fenced after rotation and relay explicit end across scopes", async () => {
    const old = await workerFixture();
    const ack = await old.stage();
    await old.journal.setBootReady(old.owner, ROOT_SCOPE, ack, null);
    await old.navigate({ resultingClientId: "old-tab" });
    await old.journal.endOwner(old.owner.epoch);
    expect(
        (await old.navigate({ replacesClientId: "old-tab", resultingClientId: "neutral-tab" })).body
    ).toBe(NEUTRAL_DOCUMENT);
    const { owner } = await old.journal.activateOwner({
        db: old.owner.db,
        uid: old.owner.uid + 1,
        registryHash: "current-owner",
    });
    const other = { id: "current-tab", url: old.bootURL };
    const stale = { id: "neutral-tab", url: old.bootURL };
    const windows = [stale, other, { id: "uncontrolled", url: "/web" }];
    const requestId = browser.crypto.randomUUID();
    const shell = {
        db: owner.db,
        uid: owner.uid,
        registry_hash: "current-owner",
        is_internal_user: true,
    };
    await old.run("message", {
        source: other.id,
        windows,
        webResponse: { shell },
        message: { type: "offline_session", epoch: owner.epoch, requestId, sessionInfo: shell },
    });
    const next = (
        await old.run("message", {
            source: other.id,
            message: { type: "offline_precache", epoch: owner.epoch, requestId, urls: [old.asset] },
        })
    ).ack;
    expect(next.ready).toBe(true);
    await old.journal.setBootReady(owner, ROOT_SCOPE, next, null);
    const ended = await old.run("message", {
        source: "uncontrolled",
        message: { type: "offline_owner_ended", epoch: old.owner.epoch },
    });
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
        generation: offlineJournal.randomUUID(),
        previousGeneration: null,
        registryHash: session.registry_hash,
        resources,
        ...details,
    });
}

for (const [path, notify] of [
    ["/odoo", true],
    ["/scoped_app/crm", true],
    ["/scoped_app/other", false],
]) {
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
    let request = Promise.withResolvers();
    const registration = workerRegistration(ROOT_SCOPE, (message, [port] = []) => {
        messages.push(message);
        if (port) {
            request.resolve({ message, port });
        }
    });
    workerBoundary({ controlled: registration.active });
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    await seedBootInputs(scope, owner);
    const { subtle, getRandomValues } = browser.crypto;
    patchWithCleanup(browser, {
        crypto: { subtle, getRandomValues: getRandomValues.bind(browser.crypto) },
    });
    const pending = scope.precacheOfflineShell({
        scope: ROOT_SCOPE,
        urls: [asset, asset, "/web/dataset/call_kw"],
    });
    try {
        const { message, port } = await Promise.race([request.promise, pending]);
        expect(messages.map(({ type }) => type)).toEqual([
            "offline_owner",
            "offline_session",
            "offline_precache",
        ]);
        expect(messages[1]).toMatchObject({
            epoch: owner.epoch,
            requestId: message.requestId,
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
            type: "offline_precache_settled",
            epoch: owner.epoch,
            requestId: ack.requestId,
            generation: ack.generation,
        });
        request = Promise.withResolvers();
        const restore = scope.restoreOfflinePrecache(ack);
        const { message: restored, port: restorePort } = await Promise.race([
            request.promise,
            restore,
        ]);
        expect(restored.requestId).not.toBe(ack.requestId);
        acknowledge(restorePort, restored, [asset], { generation: ack.generation });
        expect(await restore).toMatchObject({ epoch: owner.epoch, generation: ack.generation });
    } finally {
        await scope.invalidateBootReadiness(ROOT_SCOPE);
        await pending;
    }
});

test("Page and worker publish and reuse a shell generation without native randomUUID", async () => {
    patchWithCleanup(browser, { MessageChannel: globals.MessageChannel });
    mockLocation.assign(ROOT_SCOPE);
    const f = await workerFixture();
    patchWithCleanup(browser.crypto, { randomUUID: undefined });
    patchWithCleanup(session, { is_internal_user: true });
    const { scope } = newPage();
    const messages = [];
    let outgoing = Promise.withResolvers();
    const registration = workerRegistration(ROOT_SCOPE, (message, [port] = []) => {
        messages.push(message);
        if (port) {
            outgoing.resolve({ message, port });
        }
    });
    workerBoundary({ controlled: registration.active });
    await f.storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    await seedBootInputs(scope, owner);

    const assets = [{ url: f.asset, kind: "script" }];
    const dispatch = (message, extra) =>
        f.run("message", {
            source: f.precursor.id,
            windows: [f.precursor],
            message,
            ...extra,
        });
    const reply = async ({ message, port }) => {
        const { ack } = await dispatch(message);
        port.postMessage(ack);
        port.close();
    };
    const pending = scope.precacheOfflineShell({ assets });
    try {
        const request = await Promise.race([outgoing.promise, pending]);
        const sessionMessage = messages.find(({ type }) => type === "offline_session");
        expect(sessionMessage.requestId).toBe(request.message.requestId);
        await dispatch(sessionMessage, { webResponse: { shell: sessionMessage.sessionInfo } });
        await reply(request);
        const ack = await pending;
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
        expect(uuid.test(ack.requestId)).toBe(true);
        expect(uuid.test(ack.generation)).toBe(true);
        expect(ack).toMatchObject({ ready: true, epoch: owner.epoch, resources: [f.asset] });
        expect(await f.journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(false);
        expect(await scope.setOfflineBootReady(ack)).toBe(true);
        expect(messages.at(-1).type).toBe("offline_precache_settled");
        await dispatch(messages.at(-1));

        outgoing = Promise.withResolvers();
        const restoring = scope.restoreOfflinePrecache(ack, assets);
        const reuse = await Promise.race([outgoing.promise, restoring]);
        expect(uuid.test(reuse.message.requestId)).toBe(true);
        expect(reuse.message.requestId).not.toBe(ack.requestId);
        await reply(reuse);
        expect(await restoring).toMatchObject({ generation: ack.generation, resources: [f.asset] });
        expect((await f.navigate()).body).toInclude(
            `data-odoo-offline-generation="${ack.generation}"`
        );
    } finally {
        await scope.invalidateBootReadiness(ROOT_SCOPE);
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
        epoch: owner.epoch,
        ready: true,
        resources: [asset],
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
    await seedBootInputs(online, owner, missing);
    const generation = browser.crypto.randomUUID();
    await journal.setBootReady(owner, ROOT_SCOPE, {
        generation,
        registryHash: session.registry_hash,
        resources: [],
    });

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

test("Cold intake binding requires the active boot generation", async () => {
    const { scope, journal, owner } = await markedBoot();
    expect(await scope.hasTrustedOfflineBinding(owner)).toBe(true);
    const ready = await journal.getBootReadiness(ROOT_SCOPE, owner.epoch);
    await journal.setBootReady(
        owner,
        ROOT_SCOPE,
        { ...ready, generation: browser.crypto.randomUUID() },
        ready.generation
    );
    expect(await scope.hasTrustedOfflineBinding(owner)).toBe(false);
    expect(await scope.getBoundOfflineOwner()).toEqual(owner);
});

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

async function loadStartupFactory() {
    const iframe = document.createElement("iframe");
    iframe.hidden = true;
    getFixture().appendChild(iframe);
    try {
        let startupFactory;
        iframe.contentWindow.odoo = {
            loader: {},
            define(name, _dependencies, factory) {
                if (name === "@web/start") {
                    startupFactory = factory;
                }
            },
        };
        const frameDocument = iframe.contentDocument;
        const script = frameDocument.createElement("script");
        const loaded = Promise.withResolvers();
        script.src = "/web/assets/debug/web.assets_web.js";
        script.onload = loaded.resolve;
        script.onerror = () => loaded.reject(new Error(`Could not load ${script.src}`));
        frameDocument.head.appendChild(script);
        await loaded.promise;
        if (!startupFactory) {
            throw new Error("The web startup bundle did not register @web/start");
        }
        return new Function(`return (${startupFactory});`)();
    } finally {
        iframe.remove();
    }
}

let startupFactoryLoad;
function bootEntrypoint(scope, mountComponent) {
    let mount;
    return async (...args) => {
        mount ??= (startupFactoryLoad ??= loadStartupFactory()).then((factory) => {
            const overrides = {
                [SCOPE]: scope,
                "@web/core/network/rpc_cache": pageModule("@web/core/network/rpc_cache", {
                    "@web/core/utils/indexed_db": nativeIndexedDBModule,
                }),
                "@web/env": { mountComponent },
            };
            return factory((dependency) =>
                Object.hasOwn(overrides, dependency)
                    ? overrides[dependency]
                    : odoo.loader.require(dependency)
            ).mountWebClient;
        });
        return (await mount)(...args);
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

for (const [missing, late] of [
    [null, false],
    ["action", false],
    ["view", false],
    ["action", true],
    ["view", true],
]) {
    test(`Marked startup ${
        missing
            ? `falls back for a ${missing} ${
                  late ? "evicted after preflight" : "missing before mount"
              }`
            : "loads saved route and translations"
    }`, async () => {
        const { localStorage, Storage } = browser;
        patchWithCleanup(browser, {
            Storage: {
                [Symbol.hasInstance]: (storage) =>
                    storage === localStorage || storage instanceof Storage,
            },
        });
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
            await translations.delete(
                translationURL,
                JSON.stringify({ lang: jsToPyLocale(user.lang) })
            );
            for (const [name, url, params, result] of requests) {
                try {
                    expect(await readRouteRpc(url, params, { cache: { type: "disk" } })).toEqual(
                        result
                    );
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
        expect(sources).toEqual(
            !missing ? [diskSource, diskSource] : late && missing === "view" ? [diskSource] : []
        );
        expect(await journal.isBootReady(ROOT_SCOPE, owner.epoch)).toBe(!missing);
        if (missing) {
            expect(routeError?.url).toBe(
                late ? (missing === "action" ? actionURL : "get_views") : undefined
            );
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
    const boot = bootEntrypoint(
        {
            ...scope,
            registerLocalOwnerEnd: (fn) => (mounts ? () => {} : scope.registerLocalOwnerEnd(fn)),
        },
        async (Client, target) => {
            mounts++;
            const app = new App({});
            after(() => {
                if (!app.destroyed) {
                    app.destroy();
                }
            });
            const root = await app.createRoot(Client).mount(target);
            return { app, root };
        }
    );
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

test("A peer owner end hides memoized autocomplete choices and discards a late result", () =>
    autocompleteOwnerEnd("notice"));

for (const handoff of ["logout_pending", "signed_out", "replacement", "disconnected replacement"]) {
    test(`Reopening memoized autocomplete before notice with ${handoff}`, () =>
        autocompleteOwnerEnd(handoff));
}

function useNativeAutocompleteStorage(scope) {
    const { OfflinePlugin: ScopedOfflinePlugin } = pageModule("@web/core/offline/offline_plugin", {
        [SCOPE]: scope,
        "@web/core/registry": { registry: new Registry() },
        "@web/core/services": { services: { add() {} } },
        "@web/core/network/rpc_cache": {
            ...rpcCacheModule,
            CacheIndexedDB: rpcCacheModule.lockCacheIndexedDB(IndexedDB),
        },
    });
    ScopedOfflinePlugin.sequence = OfflinePlugin.sequence - 1;
    patchWithCleanup(services, {
        items() {
            return super
                .items()
                .map((plugin) => (plugin === OfflinePlugin ? ScopedOfflinePlugin : plugin));
        },
    });
}

async function writeAutocompleteChoice(offline, owner, label) {
    const table = offline._readTable(owner, "res.partner");
    await offline._idb.write(table, [
        { key: [owner.epoch, 7], value: await new Crypto(READ_SECRET).encrypt(label) },
    ]);
}

function clearAutocompleteStorage(offline) {
    let clearing;
    patchWithCleanup(offline._idb, {
        invalidate(...args) {
            return (clearing = super.invalidate(...args));
        },
    });
    rpcBus.trigger("CLEAR-CACHES");
    return clearing;
}

class AutocompleteClient extends Component {
    static components = { Many2XAutocomplete };
    static template = xml`
        <div>
            <Many2XAutocomplete id="'saved-choice'" t-props="this.choiceProps"/>
            <Many2XAutocomplete id="'late-choice'" t-props="this.choiceProps"/>
        </div>`;
    choiceProps = {
        activeActions: {},
        fieldString: "Salesperson",
        getDomain: () => [],
        resModel: "res.partner",
        update: () => expect.step("unexpected selection"),
    };
}

test("Healthy startup keeps the stock autocomplete source and its network memo after purge", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    const journal = await storage.journal(scope);
    await scope.registerOnlineOwner();
    useNativeAutocompleteStorage(scope);
    mockService("menu", () => ({}));
    after(() => rpc.setCache(null));

    const sourceOptions = [];
    let widget;
    let input;
    patchWithCleanup(Many2XAutocomplete.prototype, {
        get optionsSource() {
            const source = super.optionsSource;
            if (this.props.id === "saved-choice") {
                widget = this;
                sourceOptions.push(source.options);
            }
            return source;
        },
    });
    patchWithCleanup(AutoComplete.prototype, {
        setup() {
            super.setup();
            if (this.props.id === "saved-choice") {
                input = this;
            }
        },
    });
    const records = [{ id: 7, display_name: "Network salesperson" }];
    const boot = bootEntrypoint(scope, async (Client, target, config) => {
        expect(Client).toBe(AutocompleteClient);
        expect(target).toBe(document.body);
        expect(config).toEqual({ name: "Odoo Web Client" });
        const app = await makeTestApp();
        getService(UIPlugin).isSmall.set(false);
        patchWithCleanup(getService("orm"), {
            async call(model, method, args, kwargs) {
                if (model === "res.partner" && method === "web_name_search") {
                    expect.step("network choice lookup");
                    return records;
                }
                return super.call(model, method, args, kwargs);
            },
        });
        return { app, root: await app.createRoot(Client).mount(target) };
    });
    await boot(AutocompleteClient);
    expect(widget.constructor).toBe(Many2XAutocomplete);
    expect(input.constructor).toBe(AutoComplete);
    expect(sourceOptions.includes(input.props.sources[0].options)).toBe(true);
    patchWithCleanup(journal, {
        assertOwner(...args) {
            expect.step("owner transaction");
            return super.assertOwner(...args);
        },
    });
    await input.open();
    const memo = widget.previousSearch;
    expect(memo.records).toBe(records);
    input.close();
    await clearAutocompleteStorage(getService(OfflinePlugin));
    await input.open();
    expect(widget.previousSearch).toBe(memo);
    await animationFrame();
    expect(document.querySelector("#saved-choice_0_0")).toHaveText("Network salesperson");
    expect.verifySteps(["network choice lookup"]);
});

for (const boundary of ["purge", "reconnect"]) {
    test(`Saved autocomplete retires open and held choices on ${boundary}`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const { scope } = newPage();
        const journal = await storage.journal(scope);
        const owner = await scope.registerOnlineOwner();
        useNativeAutocompleteStorage(scope);
        mockService("menu", () => ({}));
        const inputs = new Map();
        patchWithCleanup(AutoComplete.prototype, {
            setup() {
                super.setup();
                inputs.set(this.props.id, this);
            },
        });
        const widgets = new Map();
        patchWithCleanup(Many2XAutocomplete.prototype, {
            setup() {
                super.setup();
                widgets.set(this.props.id, this);
            },
        });
        class ChoiceClient extends AutocompleteClient {
            choiceProps = {
                ...this.choiceProps,
                update: ([record]) => expect.step(record.display_name),
            };
        }
        await makeTestApp();
        getService(UIPlugin).isSmall.set(false);
        const offline = getService(OfflinePlugin);
        patchWithCleanup(getService("orm"), {
            async call(model, method, args, kwargs) {
                if (model === "res.partner" && method === "web_name_search") {
                    throw new ConnectionLostError(
                        "/web/dataset/call_kw/res.partner/web_name_search"
                    );
                }
                return super.call(model, method, args, kwargs);
            },
        });
        await mountWithCleanup(ChoiceClient);
        offline.setOffline(true);
        await offline.getVisitedStatus();
        await writeAutocompleteChoice(offline, owner, "Previous salesperson");
        const open = inputs.get("saved-choice");
        const late = inputs.get("late-choice");
        await open.open();
        await animationFrame();
        expect(document.querySelector("#saved-choice_0_0")).toHaveText("Previous salesperson");
        const oldOption = open.sources[0].options[0];
        const readStarted = Promise.withResolvers();
        const releaseRead = Promise.withResolvers();
        after(() => releaseRead.resolve());
        patchWithCleanup(offline, {
            async _decryptAndFormat(...args) {
                readStarted.resolve();
                await releaseRead.promise;
                return super._decryptAndFormat(...args);
            },
        });
        const loading = late.open();
        await readStarted.promise;

        const selectionStarted = Promise.withResolvers();
        const releaseSelection = Promise.withResolvers();
        after(() => releaseSelection.resolve());
        patchWithCleanup(journal, {
            async assertOwner(...args) {
                selectionStarted.resolve();
                await releaseSelection.promise;
                return super.assertOwner(...args);
            },
        });
        const selecting = oldOption.onSelect();
        await selectionStarted.promise;
        let clearing;
        if (boundary === "purge") {
            clearing = clearAutocompleteStorage(offline);
        } else {
            offline.setOffline(false);
        }
        expect(widgets.get("saved-choice").previousSearch).toBe(undefined);
        expect(open.sources[0].options).toEqual([]);
        expect(open.state.activeSourceOption).toBe(null);
        await animationFrame();
        expect(document.querySelector("#saved-choice_0_0")).toBe(null);

        releaseSelection.resolve();
        if (boundary === "purge") {
            await clearing;
            expect(await scope.isOwnerActive(owner)).toBe(true);
            offline.setOffline(false);
        }
        await writeAutocompleteChoice(offline, owner, "Current salesperson");
        offline.setOffline(true);
        releaseRead.resolve();
        await Promise.all([selecting, loading]);
        expect(late.sources[0].options).toEqual([]);
        expect(widgets.get("late-choice").previousSearch).toBe(undefined);

        await open.open();
        await animationFrame();
        expect(document.querySelector("#saved-choice_0_0")).toHaveText("Current salesperson");
        await oldOption.onSelect();
        await open.sources[0].options[0].onSelect();
        expect.verifySteps(["Current salesperson"]);
    });
}

async function autocompleteOwnerEnd(handoff) {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    const journal = await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    const notices = new browser.BroadcastChannel(CHANNEL);
    const publishNotice = () =>
        notices.postMessage({ type: "offline_owner_ended", epoch: owner.epoch });
    const navigations = [];
    const logoutRequests = [];
    patchWithCleanup(mockLocation, { assign: (url) => navigations.push(url) });
    patchWithCleanup(browser, {
        fetch(url, options) {
            if (url === "/web/session/logout") {
                logoutRequests.push(options.method);
            }
            return super.fetch(url, options);
        },
    });
    if (handoff === "disconnected replacement") {
        patchWithCleanup(browser.navigator, { onLine: false });
    }
    let confirmation;
    patchWithCleanup(journal, {
        async getOwnerEnd(epoch) {
            const pending = confirmation;
            if (pending) {
                confirmation = undefined;
                pending.entered.resolve();
                await pending.release.promise;
            }
            return super.getOwnerEnd(epoch);
        },
    });
    async function holdNotice() {
        const entered = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(() => release.resolve());
        confirmation = { entered, release };
        publishNotice();
        await entered.promise;
        return release.resolve;
    }

    const previousBody = [...document.body.childNodes];
    after(() => document.body.replaceChildren(...previousBody));
    after(() => rpc.setCache(null));
    mockService("menu", () => ({}));
    onRpc("/web/webclient/version_info", () => new Response("", { status: 502 }), { pure: true });
    const label = "Saved salesperson";
    const late = Promise.withResolvers();
    const requested = Promise.withResolvers();
    after(() => late.resolve([]));
    let navigationTask;
    const boot = bootEntrypoint(
        {
            ...scope,
            navigateAfterOfflineSignOut(...args) {
                return (navigationTask = scope.navigateAfterOfflineSignOut(...args));
            },
        },
        async (Client, target) => {
            useNativeAutocompleteStorage(scope);
            const app = await makeTestApp();
            getService(UIPlugin).isSmall.set(false);
            const offline = getService(OfflinePlugin);
            await writeAutocompleteChoice(offline, owner, label);
            patchWithCleanup(offline, {
                async searchMany2XRecords(model, query) {
                    expect.step([model, query]);
                    return super.searchMany2XRecords(model, query);
                },
            });
            offline.setOffline(true);
            await offline.getVisitedStatus();
            patchWithCleanup(getService("orm"), {
                async call(model, method, args, kwargs) {
                    if (model === "res.partner" && method === "web_name_search") {
                        expect.step(kwargs.name || "offline lookup");
                        if (kwargs.name) {
                            requested.resolve();
                            return late.promise;
                        }
                        throw new ConnectionLostError(
                            "/web/dataset/call_kw/res.partner/web_name_search"
                        );
                    }
                    return super.call(model, method, args, kwargs);
                },
            });
            const root = await app.createRoot(Client).mount(target);
            return { app, root };
        }
    );
    const { app } = await boot(AutocompleteClient);
    const savedInput = document.querySelector("#saved-choice");
    const dropdown = ".o-autocomplete--dropdown-menu";
    const savedChoice = () => document.querySelector("#saved-choice_0_0");
    savedInput.click();
    await waitUntil(() => savedChoice()?.textContent.trim() === label);
    expect(savedChoice()).toBeVisible();
    savedInput.click();
    await waitUntil(() => !savedChoice());
    savedInput.click();
    await waitUntil(() => savedChoice()?.textContent.trim() === label);
    expect.verifySteps(["offline lookup", ["res.partner", ""]]);

    const releaseUnconfirmed = await holdNotice();
    expect(savedChoice()).not.toBeVisible();
    expect(app.destroyed).toBe(false);
    releaseUnconfirmed();
    await waitUntil(() => savedChoice()?.getClientRects().length > 0);
    expect(savedChoice()).toBeVisible();

    const lateInput = document.querySelector("#late-choice");
    lateInput.value = "Late";
    lateInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await requested.promise;
    expect(savedChoice()).toBeVisible();
    let endedReason;
    after(
        scope.registerLocalOwnerEnd((reason) => {
            endedReason = reason;
        })
    );
    let successor;
    let successorScope;
    if (handoff !== "notice") {
        savedInput.click();
        await waitUntil(() => !savedChoice());
    }
    if (handoff.endsWith("replacement")) {
        const { owner: active } = await journal.activateOwner({
            db: owner.db,
            uid: owner.uid + 1,
            registryHash: session.registry_hash,
        });
        successor = active;
        expect(successor.epoch).not.toBe(owner.epoch);
        // Separate tabs do not share a user bus.
        let changingPeerIdentity = true;
        patchWithCleanup(userBus, {
            trigger(event, ...args) {
                if (!changingPeerIdentity || event !== "ACTIVE_COMPANIES_CHANGED") {
                    return super.trigger(event, ...args);
                }
            },
        });
        onlineIdentity(successor.db, successor.uid, NEXT_READ_SECRET);
        changingPeerIdentity = false;
        ({ scope: successorScope } = newPage());
        await storage.journal(successorScope);
        expect(await successorScope.registerOnlineOwner()).toEqual(successor);
    } else {
        expect(await journal.endOwner(owner.epoch, "logout_pending")).toBe(true);
        if (handoff === "signed_out") {
            expect(await journal.confirmSignOut(owner.epoch)).toBe(true);
        }
    }
    expect(app.destroyed).toBe(false);
    if (handoff === "notice") {
        const releaseConfirmed = await holdNotice();
        expect(savedChoice()).not.toBeVisible();
        expect(app.destroyed).toBe(false);
        releaseConfirmed();
        await waitUntil(() => app.destroyed);
    } else {
        savedInput.click();
        await waitUntil(() => app.destroyed || savedChoice()?.textContent.trim() === label);
        expect(savedChoice()).toBe(null);
    }
    expect(app.destroyed).toBe(true);
    expect(endedReason).toBe(
        successor
            ? "owner_changed"
            : handoff === "signed_out"
            ? "session_expired"
            : "logout_pending"
    );
    const recovery = document.querySelector("main button");
    expect(recovery).toHaveText(
        successor ? "Open Odoo" : handoff === "signed_out" ? "Sign in" : "Retry logout"
    );

    late.resolve([{ id: 8, display_name: "Late salesperson" }]);
    await animationFrame();
    expect(document.querySelector(dropdown)).toBe(null);
    expect(document.body.textContent).not.toInclude(label);
    expect(document.body.textContent).not.toInclude("Late salesperson");
    expect.verifySteps(["Late"]);

    if (successor || handoff === "signed_out") {
        await navigationTask;
    }
    if (handoff === "replacement" || handoff === "signed_out") {
        expect(navigations).toEqual(["/web/login"]);
    } else {
        expect(navigations).toEqual([]);
    }
    if (successor) {
        expect(await successorScope.isOwnerActive(successor)).toBe(true);
        expect(await successorScope.getReadKey()).not.toBe(null);
    }
    if (handoff === "logout_pending") {
        expect(await journal.confirmSignOut(owner.epoch)).toBe(true);
        publishNotice();
        await navigationTask;
        expect(navigations).toEqual(["/web/login"]);
    }
    expect(logoutRequests).toEqual([]);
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

for (const [owned, outcome] of [
    [true, "success"],
    [true, "rejection"],
    [false, "rejection"],
    [false, "HTTP 403"],
]) {
    test(`The initiating menu keeps baseline logout for ${
        owned ? "an owner" : "no owner"
    } and ${outcome}`, async () => {
        const storage = nativeStorage();
        workerBoundary();
        onlineIdentity();
        const { scope, pageRegistry } = newPage();
        pageModule("@web/webclient/user_menu/user_menu_items", {
            [SCOPE]: scope,
            "@web/core/registry": { registry: pageRegistry },
        });
        mockService("pwa", () => ({ isScopedApp: false }));
        const journal = await storage.journal(scope);
        const owner = owned ? await scope.registerOnlineOwner() : null;
        patchWithCleanup(session, { browser_cache_secret: undefined });
        const previousBody = [...document.body.childNodes];
        after(() => document.body.replaceChildren(...previousBody));
        const logOut = pageRegistry.category("user_menuitems").get("log_out");
        let item;
        class Shell extends Component {
            static template = xml`<header class="hoot-logout-shell">Signed-in header</header>`;
            setup() {
                item = logOut();
            }
        }
        const boot = bootEntrypoint(scope, async (Client, target) => {
            const root = await mountWithCleanup(Client, { target });
            return { app: getTestApp(), root };
        });
        await boot(Shell);
        const requested = Promise.withResolvers();
        const response = Promise.withResolvers();
        after(() => response.resolve({ url: mockLocation.origin }));
        patchWithCleanup(odoo, { csrf_token: "csrf-for-logout-test" });
        patchWithCleanup(mockLocation, { assign: (url) => expect.step(url) });
        patchWithCleanup(browser, {
            fetch(url, options) {
                if (url !== "/web/session/logout") {
                    return super.fetch(url, options);
                }
                expect(options.method).toBe("POST");
                expect([...options.body.entries()]).toEqual([
                    ["csrf_token", "csrf-for-logout-test"],
                ]);
                requested.resolve();
                return response.promise;
            },
        });
        const logout = item.callback();
        const rejected =
            outcome === "rejection" && expect(logout).rejects.toThrow("Connection interrupted");
        await requested.promise;
        const recovery = () => document.querySelector("main button[data-available-offline]");
        const shell = () => Boolean(document.querySelector(".hoot-logout-shell"));
        expect(recovery()).toBe(null);
        expect(shell()).toBe(!owned);
        if (owned) {
            expect(await journal.getOwnerEnd(owner.epoch)).toBe("logout_pending");
        }
        if (rejected) {
            response.reject(new TypeError("Connection interrupted"));
            await rejected;
            expect(recovery()?.textContent ?? null).toBe(owned ? "Retry logout" : null);
            expect(shell()).toBe(!owned);
            expect.verifySteps([]);
        } else {
            const url = mockLocation.origin + (owned ? "/web/login" : "/web/session/logout");
            response.resolve({ status: owned ? 200 : 403, url });
            await logout;
            expect(recovery()).toBe(null);
            expect.verifySteps([url]);
            if (owned) {
                expect(await journal.getOwnerEnd(owner.epoch)).toBe("signed_out");
            }
        }
    });
}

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
                browser.dispatchEvent(
                    Object.assign(new Event("storage"), {
                        key,
                        storageArea: noticeStorage,
                        oldValue,
                        newValue: null,
                    })
                );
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
            after(() => {
                if (!app.destroyed) {
                    app.destroy();
                }
            });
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
        const logout = initiator.logoutWithOfflineOwner("/web/session/logout", async (confirm) => {
            requested.resolve();
            const url = await response.promise;
            await confirm(url);
            return url;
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
            await expect(logout).rejects.toThrow("Connection interrupted");
            expect(navigations).toEqual([]);
            expect(retry.isConnected && !retry.disabled).toBe(true);
        } else if (outcome === "failed") {
            const responseUrl = `${mockLocation.origin}/web/session/logout`;
            response.resolve(responseUrl);
            expect(await logout).toBe(responseUrl);
            expect(await journal.getOwnerEnd(owner.epoch)).toBe("logout_pending");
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
            let successor;
            if (outcome === "superseded") {
                ({ owner: successor } = await journal.activateOwner({
                    db: owner.db,
                    uid: owner.uid + 1,
                    registryHash: session.registry_hash,
                }));
            }
            response.resolve(loginUrl);
            expect(await logout).toBe(loginUrl);
            if (successor) {
                expect(navigations).toEqual([]);
                workerMessage(worker, owner.epoch, registration.active);
                expect(await journal.getActiveOwner()).toEqual(successor);
            }
            expect(await login.promise).toBe("/web/login");
            expect(navigations).toEqual(["/web/login"]);
            if (successor) {
                expect(await journal.getActiveOwner()).toEqual(successor);
            }
        }
        expect(document.querySelector(".hoot-private-header")).toBe(null);
    });
}

test("Ending the local owner cancels a pending view read without publishing or storing it", async () => {
    const storage = nativeStorage();
    workerBoundary();
    onlineIdentity();
    const { scope } = newPage();
    await storage.journal(scope);
    const owner = await scope.registerOnlineOwner();
    const url = "/test/pending-view";
    const params = { method: "get_views" };
    const { table, key } = rpcCacheModule.getRPCDiskReference(url, params);
    const requested = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const showRead = signal(false);
    const delivered = [];
    const reported = [];
    const unhandled = [];
    const onUnhandled = (event) => unhandled.push(event.reason);
    window.addEventListener("unhandledrejection", onUnhandled);
    after(() => window.removeEventListener("unhandledrejection", onUnhandled));
    let readCache;
    patchWithCleanup(rpc, {
        setCache(cache) {
            if (cache) {
                readCache = cache;
            }
            super.setCache(cache);
        },
    });
    after(() => rpc.setCache(null));
    const settings = {
        cache: {
            type: "disk",
            callback: (value) => delivered.push(value),
            onSource: (source) => reported.push(source),
        },
    };

    class PendingView extends Component {
        static template = xml`<div/>`;
        setup() {
            onWillStart(async () => {
                delivered.push(await rpc(url, params, settings));
            });
        }
    }
    class Client extends Component {
        static components = { PendingView };
        static template = xml`<PendingView t-if="this.showRead()"/>`;
        showRead = showRead;
    }
    const boot = bootEntrypoint(scope, async (Client, target) => {
        const app = new App({});
        after(() => {
            if (!app.destroyed) {
                app.destroy();
            }
        });
        const root = await app.createRoot(Client).mount(target);
        return { app, root };
    });
    await makeMockServer();
    onRpc(url, () => {
        requested.resolve();
        return reply.promise;
    });
    const { app } = await boot(Client);
    showRead.set(true);
    await requested.promise;
    const rejected = rpc(url, params, settings).catch((error) => error);
    expect(await scope.endOfflineOwner()).toBe(owner.epoch);
    expect(app.destroyed).toBe(true);

    reply.resolve({ views: {} });
    expect(await rejected).toBeInstanceOf(ConnectionLostError);
    await animationFrame();
    expect(unhandled).toEqual([]);
    expect(delivered).toEqual([]);
    expect(reported).toEqual([]);
    expect(readCache.ramCache.read(table, key)).toBe(undefined);
    expect(await readCache.indexedDB.read(table, key)).toBe(undefined);
});
