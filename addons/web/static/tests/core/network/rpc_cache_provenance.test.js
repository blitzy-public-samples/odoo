import {
    after,
    advanceTime,
    beforeEach,
    describe,
    expect,
    freezeTime,
    getFixture,
    globals,
    test,
    tick,
} from "@odoo/hoot";
import { mockFetch } from "@odoo/hoot-mock";
import { patchWithCleanup } from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { Crypto, CRYPTO_ALGO } from "@web/core/crypto";
import { ConnectionLostError, RPCError, rpc, rpcBus } from "@web/core/network/rpc";
import {
    getRPCDiskReference,
    getRPCReadToken,
    isRetiredRPCRead,
    lockCacheIndexedDB,
    observeRPCCacheCallbackCopy,
    observeRPCDiskReads,
    readCachedRPC,
    registerRPCReadAccess,
    revokeRPCCache,
    RPC_ACCESS_STAMP,
    RPCCache,
    rpcWithReadScope,
    setRPCCache,
    setRPCDiskViewRead,
    withRPCDiskAccess,
} from "@web/core/network/rpc_cache";
import {
    getOfflineJournal,
    getReadKey,
    readRPCDiskEntries,
    registerOnlineOwner,
} from "@web/core/offline/offline_scope";
import {
    IDBQuotaExceededError,
    _OriginalIndexedDB as IndexedDB,
    VERSION_KEY,
    VERSION_TABLE,
} from "@web/core/utils/indexed_db";
import { session } from "@web/session";

describe.current.tags("headless");

beforeEach(() => {
    const { localStorage, Storage } = browser;
    patchWithCleanup(browser, {
        Storage: {
            [Symbol.hasInstance]: (storage) =>
                storage === localStorage || storage instanceof Storage,
        },
    });
    const { locks } = Reflect.get(globals, "navigator", window);
    const namespace = crypto.randomUUID();
    patchWithCleanup(browser.navigator.locks, {
        request(name, ...args) {
            return locks.request(`${namespace}:${name}`, ...args);
        },
    });
});

const TABLE = "provenance";
const KEY = "lead";
const MAX_AGE = 1000;
const SAVED = { lead: { id: 1, name: "Saved" } };
const UPDATED = { lead: { id: 1, name: "Updated" } };

const LockedNativeDB = lockCacheIndexedDB(IndexedDB);

function lockedDBs(count) {
    const name = `hoot-cache-lock-${crypto.randomUUID()}`;
    after(() => new IndexedDB(name, 1).deleteDatabase());
    return Array.from({ length: count }, () => new LockedNativeDB(name, 1));
}

for (const mutation of ["upgrade", "deletion", "registry reset"]) {
    test(`Cache ${mutation} waits for an open connection and precedes later reads`, async () => {
        const [reader, writer, peer] = lockedDBs(3);
        await reader.write(TABLE, KEY, SAVED);
        await Promise.all([writer.read(TABLE, KEY), peer.read(TABLE, KEY)]);

        const reading = Promise.withResolvers();
        const release = Promise.withResolvers();
        const search = reader.search(TABLE, async () => {
            reading.resolve();
            await release.promise;
            return true;
        });
        after(release.resolve);
        await reading.promise;

        const queued = Promise.withResolvers();
        const later = Promise.withResolvers();
        let waiting = false;
        patchWithCleanup(browser.navigator.locks, {
            request(name, options, callback) {
                const request = super.request(name, options, callback);
                if (name === `idb-access:${reader.name}`) {
                    if (options.mode === "exclusive") {
                        queued.resolve("exclusive");
                    } else if (waiting) {
                        later.resolve();
                    }
                }
                return request;
            },
        });
        patchWithCleanup(browser.indexedDB, {
            open(name, version) {
                const request = super.open(name, version);
                if (mutation === "upgrade" && name === reader.name && version !== undefined) {
                    queued.resolve("native upgrade");
                    request.addEventListener("success", () => expect.step("mutated"));
                }
                return request;
            },
            deleteDatabase(name) {
                const request = super.deleteDatabase(name);
                if (name === reader.name) {
                    queued.resolve("native deletion");
                    request.addEventListener("success", () => expect.step("mutated"));
                }
                return request;
            },
        });
        let change;
        if (mutation === "upgrade") {
            change = writer.write("new-table", KEY, UPDATED);
        } else if (mutation === "registry reset") {
            change = new LockedNativeDB(reader.name, 2).read(VERSION_TABLE, VERSION_KEY);
        } else {
            change = writer.deleteDatabase();
        }
        const first = await queued.promise;
        expect(first).toBe("exclusive");
        waiting = true;
        const read = peer.read(TABLE, KEY).then((value) => {
            expect.step("read");
            return value;
        });
        if (first === "exclusive") {
            await later.promise;
        }
        expect.verifySteps([]);
        release.resolve();
        expect(await search).toEqual([{ key: KEY, value: SAVED }]);
        const result = await change;
        if (mutation === "registry reset") {
            expect(result).toBe(2);
        }
        expect(await read).toEqual(mutation === "upgrade" ? SAVED : undefined);
        expect.verifySteps(["mutated", "read"]);
    });
}

test("A queued cache upgrade rechecks tables created by another instance", async () => {
    const [first, second] = lockedDBs(2);
    await first.write(TABLE, KEY, SAVED);
    await second.read(TABLE, KEY);
    const secondRequest = Promise.withResolvers();
    let exclusive = 0;
    patchWithCleanup(browser.navigator.locks, {
        async request(name, options, callback) {
            if (name === `idb-access:${first.name}` && options.mode === "exclusive") {
                if (++exclusive === 1) {
                    await secondRequest.promise;
                } else {
                    secondRequest.resolve();
                }
            }
            return super.request(name, options, callback);
        },
    });
    let versionedOpens = 0;
    patchWithCleanup(browser.indexedDB, {
        open(name, version) {
            if (name === first.name && version !== undefined) {
                versionedOpens++;
            }
            return super.open(name, version);
        },
    });
    await Promise.all([
        first.write("new-table", KEY, SAVED),
        second.write("new-table", "another", UPDATED),
    ]);
    expect(exclusive).toBe(2);
    expect(versionedOpens).toBe(1);
    expect(await first.read("new-table", [KEY, "another"])).toEqual([
        { key: KEY, value: SAVED },
        { key: "another", value: UPDATED },
    ]);
});

test("A write that adds a cache table retains native quota error handling", async () => {
    const [db] = lockedDBs(1);
    await db.read(TABLE, KEY);
    patchWithCleanup(db, {
        async _write() {
            throw new DOMException("Full", "QuotaExceededError");
        },
    });
    await expect(db.write("new-table", KEY, SAVED)).rejects.toThrow(IDBQuotaExceededError);
    expect(await db.read("new-table", KEY)).toBe(undefined);
});

for (const locks of [undefined, "inactive"]) {
    test(`Cache reads and writes settle with ${
        locks ? "an inactive document" : "no Web Locks"
    }`, async () => {
        patchWithCleanup(browser.navigator, {
            locks: locks && {
                request: () => Promise.reject(new DOMException("Inactive", "InvalidStateError")),
            },
        });
        const [db] = lockedDBs(1);
        await db.write(TABLE, KEY, SAVED);
        expect(await db.read(TABLE, KEY)).toEqual(locks ? undefined : SAVED);
        await db.deleteDatabase();
        expect(await db.read(TABLE, KEY)).toBe(undefined);
    });
}

function makeCache({ nativeDisk = false, version = 1, name = "rpc-cache-provenance" } = {}) {
    freezeTime();
    const cache = new RPCCache(name, version, "00".repeat(32));
    if (nativeDisk) {
        cache.indexedDB = new IndexedDB(name, version + CRYPTO_ALGO);
    }
    const db = cache.indexedDB;
    const readRecord = db.read.bind(db, TABLE, KEY);
    const writes = [];
    let nextWrite = Promise.withResolvers();
    patchWithCleanup(db, {
        async write(table, key, record) {
            await super.write(table, key, record);
            if (table !== VERSION_TABLE) {
                writes.push(record);
                nextWrite.resolve();
                nextWrite = Promise.withResolvers();
            }
        },
    });
    after(async () => {
        cache.invalidate(TABLE);
        await db.deleteDatabase();
    });
    return {
        cache,
        read: (fallback, settings) => cache.read(TABLE, KEY, fallback, settings),
        readRecord,
        waitForWrite: () => nextWrite.promise,
        writes,
    };
}

function holdResult(target, method, matches = () => true) {
    const captured = Promise.withResolvers();
    const gate = Promise.withResolvers();
    patchWithCleanup(target, {
        async [method](...args) {
            const result = await super[method](...args);
            if (matches(...args)) {
                captured.resolve(result);
                await gate.promise;
            }
            return result;
        },
    });
    after(gate.resolve);
    return { captured: captured.promise, release: gate.resolve };
}

function holdNetwork() {
    const reply = Promise.withResolvers();
    return {
        ...reply,
        fallback() {
            expect.step("fallback");
            return reply.promise;
        },
    };
}

function observe() {
    const sources = [];
    const updates = [];
    return {
        sources,
        updates,
        settings: {
            onSource: (info) => sources.push(info),
            callback: (...args) => updates.push(args),
        },
    };
}

function expectTimes(record, startedAt, savedAt, maxAge = MAX_AGE) {
    expect(record.timestamp).toBe(startedAt);
    expect(record.expires).toBe(startedAt + maxAge);
    expect(record.savedAt).toBe(savedAt);
}

function expectDiskTimes(record, startedAt, savedAt = startedAt, maxAge = MAX_AGE) {
    expect(record).toEqual({
        data: record.data,
        timestamp: startedAt,
        expires: startedAt + maxAge,
        savedAt,
    });
}

async function seedDisk(fixture, value = SAVED, withSource = true) {
    const startedAt = Date.now();
    const reply = Promise.withResolvers();
    const written = fixture.waitForWrite();
    const observer = observe();
    const delivery = fixture.read(() => reply.promise, {
        type: "disk",
        maxAge: MAX_AGE,
        ...(withSource && { onSource: observer.settings.onSource }),
    });
    await advanceTime(25);
    const savedAt = Date.now();
    reply.resolve(value);
    expect(await delivery).toEqual(value);
    await written;
    const record = await fixture.readRecord();
    expectDiskTimes(record, startedAt, savedAt);
    expectTimes(fixture.cache.ramCache.read(TABLE, KEY), startedAt, savedAt);
    return record;
}

test("Legacy disk reads return the value or the caller's callback result", async () => {
    const fixture = makeCache();
    const { cache } = fixture;
    const { timestamp, expires, data, savedAt } = await seedDisk(fixture, SAVED, false);
    const callback = (value, time) => ({ value, time });

    expect(await cache.readDisk(TABLE, KEY)).toEqual(SAVED);
    expect(await cache.readDisk(TABLE, KEY, expires, callback)).toEqual({
        value: SAVED,
        time: savedAt,
    });
    expect(
        await cache.readDisk(TABLE, KEY, expires + 1, () => expect.step("expired callback"))
    ).toBe(undefined);
    await cache.indexedDB.write(TABLE, KEY, { data, timestamp, expires });
    expect(await cache.readDisk(TABLE, KEY, expires, callback)).toEqual({
        value: SAVED,
        time: timestamp,
    });
    expect.verifySteps([]);
});

test("Cache-only RPC lookup shares disk entries and invalidation without sending requests", async () => {
    const { cache, waitForWrite } = makeCache();
    setRPCCache(cache);
    after(() => setRPCCache(null));
    const url = "/web/action/load";
    const params = { action_id: "crm", context: { allowed_company_ids: [1, 2] } };
    mockFetch(async () => {
        expect.step("network");
        await advanceTime(25);
        return { result: SAVED };
    });
    expect(await readCachedRPC(url, params)).toBe(undefined);
    expect.verifySteps([]);
    const written = waitForWrite();
    const observer = observe();
    const settings = { cache: { type: "disk", maxAge: MAX_AGE } };
    const startedAt = Date.now();
    expect(await rpc(url, params, { cache: { ...settings.cache, ...observer.settings } })).toEqual(
        SAVED
    );
    await written;
    const savedSource = observe();
    expect(await readCachedRPC(url, params, savedSource.settings.onSource)).toEqual(SAVED);
    expect(observer.sources).toEqual([{ source: "network", savedAt: startedAt + 25 }]);
    expect(savedSource.sources).toEqual([{ source: "disk", savedAt: startedAt + 25 }]);
    const { table, key } = getRPCDiskReference(url, params);
    const { data, timestamp, expires } = await cache.indexedDB.read(table, key);
    await cache.indexedDB.write(table, key, { data, timestamp, expires });
    const legacySource = observe();
    expect(await readCachedRPC(url, params, legacySource.settings.onSource)).toEqual(SAVED);
    expect(legacySource.sources).toEqual([{ source: "disk", savedAt: startedAt }]);
    expect(await readCachedRPC(url, { ...params, action_id: 123 })).toBe(undefined);
    expect(await readCachedRPC(url, { ...params, context: { allowed_company_ids: [2, 1] } })).toBe(
        undefined
    );
    expect(await rpc(url, params, settings)).toEqual(SAVED);
    expect.verifySteps(["network"]);

    rpcBus.trigger("CLEAR-CACHES", url);
    expect(await readCachedRPC(url, params)).toBe(undefined);
    expect.verifySteps([]);
    const refreshed = waitForWrite();
    expect(await rpc(url, params, settings)).toEqual(SAVED);
    await refreshed;
    expect.verifySteps(["network"]);
    setRPCCache(null);
    expect(await readCachedRPC(url, params)).toBe(undefined);
});

test("A saved-only view read uses completed metadata without starting or joining a request", async () => {
    const { cache } = makeCache();
    setRPCCache(cache);
    after(() => setRPCCache(null));
    const url = "/web/dataset/call_kw/crm.lead/get_views";
    const mobile = { method: "get_views", kwargs: { options: { mobile: true } } };
    const desktop = { method: "get_views", kwargs: { options: {} } };
    const pending = Promise.withResolvers();
    after(pending.resolve);
    mockFetch(async (_url, { body }) => {
        const { params } = JSON.parse(body);
        expect.step(params.kwargs.options.mobile ? "mobile" : "desktop");
        if (!params.kwargs.options.mobile) {
            await pending.promise;
        }
        return { result: SAVED };
    });
    await rpc(url, mobile, { cache: true });
    const online = rpc(url, desktop, { cache: true });
    async function savedOnly(readView) {
        const stop = setRPCDiskViewRead(readView, { allowRam: true });
        try {
            return rpc(url, desktop, { cache: true });
        } finally {
            stop();
        }
    }
    await expect(savedOnly((key, read) => read(key))).rejects.toThrow(ConnectionLostError);
    const outer = setRPCDiskViewRead(() => Promise.resolve({ outer: true }));
    try {
        const result = await savedOnly((_key, read) =>
            read(JSON.stringify({ url, params: mobile }))
        );
        expect(result).toEqual(SAVED);
        expect(result.lead).not.toBe(SAVED.lead);
        expect(await rpc(url, desktop, { cache: true })).toEqual({ outer: true });
    } finally {
        outer();
    }
    pending.resolve();
    await online;
    setRPCCache(null);
    await expect(savedOnly((key, read) => read(key))).rejects.toThrow(ConnectionLostError);
    expect.verifySteps(["mobile", "desktop"]);
});

for (const [consumer, outcome] of [
    ["retired", "retires with all consumers"],
    ["current", "reaches a current consumer"],
    ["untracked", "reaches a consumer that did not opt in"],
]) {
    test(`Coalesced RPC loss ${outcome}`, async () => {
        const { cache } = makeCache();
        setRPCCache(cache);
        after(() => setRPCCache(null));
        const reply = Promise.withResolvers();
        after(() => reply.resolve(new Response("", { status: 502 })));
        const url = "/web/dataset/call_kw/crm.lead/web_search_read";
        const params = { method: "web_search_read" };
        mockFetch(() => {
            expect.step("request");
            return reply.promise;
        });
        const response = new Promise((resolve) => {
            rpcBus.addEventListener("RPC:RESPONSE", ({ detail }) => resolve(detail), {
                once: true,
            });
        });
        const settings = { cache: true };
        const first = rpcWithReadScope(rpc, url, params, settings, () => false);
        const second =
            consumer === "untracked"
                ? rpc(url, params, settings)
                : rpcWithReadScope(rpc, url, params, settings, () => consumer === "current");
        const rejected = Promise.all([
            expect(first).rejects.toThrow(ConnectionLostError),
            expect(second).rejects.toThrow(ConnectionLostError),
        ]);
        reply.resolve(new Response("", { status: 502 }));
        await rejected;
        expect(isRetiredRPCRead(await response)).toBe(consumer === "retired");
        expect.verifySteps(["request"]);
    });
}

for (const method of ["encrypt", "_write"]) {
    test(`Access clear withdraws disk proof with a held ${method}`, async () => {
        const fixture = makeCache({ nativeDisk: true });
        after(
            registerRPCReadAccess(
                (table) => table === TABLE,
                () => expect.step("peer notified")
            )
        );
        const { cache } = fixture;
        await fixture.readRecord();
        const held = holdResult(method === "encrypt" ? cache.crypto : cache.indexedDB, method);
        setRPCCache(cache);
        after(() => setRPCCache(null));
        let reference;
        expect(
            await fixture.read(() => Promise.resolve(SAVED), {
                type: "disk",
                onDiskRead: (value) => {
                    reference = value;
                },
            })
        ).toEqual(SAVED);
        const proof = reference.committed().catch((error) => error);
        await held.captured;
        const purge = revokeRPCCache();
        held.release();
        await purge;
        expect(await proof).toBeInstanceOf(ConnectionLostError);
        expect(await reference.committed().catch((error) => error)).toBeInstanceOf(
            ConnectionLostError
        );
        expect(await fixture.readRecord()).toBe(undefined);
        expect(cache.ramCache.read(TABLE, KEY)).toBe(undefined);
        expect(fixture.writes).toHaveLength(method === "encrypt" ? 0 : 1);
    });
}

for (const method of ["read", "decrypt"]) {
    test(`Access clear withholds cache-only and disk-only results with a held ${method}`, async () => {
        const { cache, waitForWrite } = makeCache({ nativeDisk: true });
        after(
            registerRPCReadAccess(
                (table) => table === TABLE,
                () => expect.step("peer notified")
            )
        );
        setRPCCache(cache);
        after(() => setRPCCache(null));
        const settings = { cache: { type: "disk", maxAge: MAX_AGE } };
        mockFetch(() => {
            expect.step("network");
            return { result: SAVED };
        });
        const written = waitForWrite();
        expect(await rpc(TABLE, {}, settings)).toEqual(SAVED);
        await written;
        const held = holdResult(
            method === "read" ? cache.indexedDB : cache.crypto,
            method,
            (table) => method !== "read" || table === TABLE
        );
        setRPCCache(cache, { diskOnly: true });
        const lookup = observe();
        const boot = observe();
        const cached = readCachedRPC(TABLE, {}, lookup.settings.onSource);
        const offline = rpc(TABLE, {}, { cache: { ...settings.cache, ...boot.settings } }).catch(
            (error) => error
        );
        const legacy = cache.readDisk(
            TABLE,
            JSON.stringify({ url: TABLE, params: {} }),
            Date.now(),
            () => expect.step("legacy callback")
        );
        await held.captured;
        const purge = revokeRPCCache();
        held.release();
        await purge;
        expect(await cached).toBe(undefined);
        expect(await offline).toBeInstanceOf(ConnectionLostError);
        expect(await legacy).toBe(undefined);
        expect(lookup.sources).toEqual([]);
        expect(boot.sources).toEqual([]);
        expect(await readCachedRPC(TABLE)).toBe(undefined);
        expect.verifySteps(["network"]);
    });
}

function sharedAccessCaches() {
    patchWithCleanup(browser, { BroadcastChannel: undefined });
    const origin = makeCache({ nativeDisk: true });
    const peer = makeCache({ nativeDisk: true });
    setRPCCache(origin.cache);
    after(() => setRPCCache(null));

    after(
        registerRPCReadAccess(
            (table) => table === TABLE,
            () => expect.step("peer notified")
        )
    );
    return { origin, peer };
}

for (const timing of ["before", "during"]) {
    test(`A verified RAM view is withheld when peer access is revoked ${timing} selection`, async () => {
        const { peer } = sharedAccessCaches();
        const table = "get_views";
        const requested = "desktop";
        const saved = "mobile";
        after(
            registerRPCReadAccess(
                (name, key) => name === table && key === saved,
                () => {}
            )
        );
        const token = getRPCReadToken(peer.cache.indexedDB.name);
        expect(await peer.cache.read(table, saved, () => Promise.resolve(SAVED))).toEqual(SAVED);
        if (timing === "before") {
            await revokeRPCCache();
        }
        const stop = setRPCDiskViewRead(
            async (_key, read) => {
                const result = await read(saved);
                if (timing === "during") {
                    await revokeRPCCache();
                }
                return result;
            },
            { allowRam: true }
        );
        let delivery;
        try {
            delivery = peer.cache.readDiskOnly(table, requested);
        } finally {
            stop();
        }
        await expect(delivery).rejects.toThrow(ConnectionLostError);
        expect(getRPCReadToken(peer.cache.indexedDB.name)).not.toBe(token);
        expect(peer.cache.accessGeneration).toBe(0);
        expect(peer.cache.ramCache.read(table, saved)).not.toBe(undefined);
    });
}

for (const method of ["read", "decrypt"]) {
    test(`A peer cannot publish a pre-revocation ${method} or pending network result without notice`, async () => {
        const { origin, peer } = sharedAccessCaches();
        const written = origin.waitForWrite();
        expect(await origin.read(() => Promise.resolve(SAVED), { type: "disk" })).toEqual(SAVED);
        await written;
        const held = holdResult(
            method === "read" ? peer.cache.indexedDB : peer.cache.crypto,
            method,
            (table) => method !== "read" || table === TABLE
        );
        const network = holdNetwork();
        const observer = observe();
        const delivery = peer
            .read(network.fallback, { type: "disk", ...observer.settings })
            .catch((error) => error);
        await held.captured;
        const purge = revokeRPCCache();
        if (method === "read") {
            held.release();
        }
        await purge;
        held.release();
        network.resolve(SAVED);
        expect(await delivery).toBeInstanceOf(ConnectionLostError);
        expect(peer.cache.accessGeneration).toBe(0);
        expect(observer.sources).toEqual([]);
        expect(observer.updates).toEqual([]);
        expect(await peer.readRecord()).toBe(undefined);
        const refreshed = peer.waitForWrite();
        expect(await peer.read(() => Promise.resolve(UPDATED), { type: "disk" })).toEqual(UPDATED);
        await refreshed;
        expect.verifySteps(["fallback"]);
    });
}

test("A peer cannot write a response encrypted before revocation but released after the purge", async () => {
    const { origin, peer } = sharedAccessCaches();
    await origin.readRecord();
    const held = holdResult(peer.cache.crypto, "encrypt");
    let reference;
    expect(
        await peer.read(() => Promise.resolve(SAVED), {
            type: "disk",
            onDiskRead: (entry) => {
                reference = entry;
            },
        })
    ).toEqual(SAVED);
    const proof = reference.committed().catch((error) => error);
    await held.captured;
    await revokeRPCCache();
    held.release();
    expect(await proof).toBeInstanceOf(ConnectionLostError);
    expect(peer.cache.accessGeneration).toBe(0);
    expect(peer.writes).toHaveLength(0);
    expect(await peer.readRecord()).toBe(undefined);
});

test("The access purge waits for an admitted scoped write in another instance", async () => {
    const { origin, peer } = sharedAccessCaches();
    await origin.readRecord();
    const admitted = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    patchWithCleanup(peer.cache.indexedDB, {
        async write(table, ...args) {
            if (table === TABLE) {
                admitted.resolve();
                await release.promise;
            }
            return super.write(table, ...args);
        },
    });
    patchWithCleanup(origin.cache.indexedDB, {
        async read(table, key) {
            if (table === VERSION_TABLE) {
                expect(await peer.readRecord()).not.toBe(undefined);
                expect.step("purge after peer commit");
            }
            return super.read(table, key);
        },
    });
    const onClear = () => expect.step("local clear");
    rpcBus.addEventListener("CLEAR-CACHES", onClear);
    after(() => rpcBus.removeEventListener("CLEAR-CACHES", onClear));
    const written = peer.waitForWrite();
    expect(await peer.read(() => Promise.resolve(SAVED), { type: "disk" })).toEqual(SAVED);
    await admitted.promise;
    const purge = revokeRPCCache();
    const behindPurge = withRPCDiskAccess(origin.cache.indexedDB.name, () =>
        expect.step("lock released")
    );
    release.resolve();
    await Promise.all([written, purge, behindPurge]);
    expect(await peer.readRecord()).toBe(undefined);
    expect(peer.cache.accessGeneration).toBe(0);
    expect.verifySteps(["local clear", "purge after peer commit", "lock released"]);
});

test("A held purge lock does not delay a new network result, RAM hit or unrelated disk cache", async () => {
    const { origin, peer } = sharedAccessCaches();
    await seedDisk(origin);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    const lock = withRPCDiskAccess(
        origin.cache.indexedDB.name,
        () => {
            entered.resolve();
            return release.promise;
        },
        "exclusive"
    );
    await entered.promise;
    const purge = revokeRPCCache();
    const network = holdNetwork();
    const observer = observe();
    const delivery = peer.read(network.fallback, {
        type: "disk",
        maxAge: MAX_AGE,
        ...observer.settings,
    });
    expect.verifySteps(["fallback"]);
    expect(observer.sources).toEqual([]);
    network.resolve(UPDATED);
    expect(await delivery).toEqual(UPDATED);
    expect(observer.sources).toEqual([{ source: "network", savedAt: Date.now() }]);
    expect(observer.updates).toEqual([[UPDATED, false]]);
    const hit = observe();
    expect(await peer.read(network.fallback, hit.settings)).toEqual(UPDATED);
    expect(hit.sources).toEqual([{ source: "ram", savedAt: Date.now() }]);

    const ordinary = holdNetwork();
    const proof = observeRPCDiskReads(
        "other",
        () => false,
        () => expect.step("unexpected proof")
    );
    after(proof);
    const written = peer.waitForWrite();
    const unrelated = peer.cache.read("other", KEY, ordinary.fallback, {
        type: "disk",
        maxAge: MAX_AGE,
    });
    expect.verifySteps(["fallback"]);
    ordinary.resolve(SAVED);
    expect(await unrelated).toEqual(SAVED);
    await written;
    expectDiskTimes(await peer.cache.indexedDB.read("other", KEY), Date.now());
    expect(peer.cache.ramCache.read("other", KEY).diskCommit).toBe(undefined);
    expect(peer.cache.ramCache.read("other", KEY).trackDiskCommit).toBe(undefined);
    expect.verifySteps([]);

    release.resolve();
    await Promise.all([lock, purge]);
    await withRPCDiskAccess(origin.cache.indexedDB.name, () => {}, "exclusive");
    const record = await peer.readRecord();
    expectDiskTimes(record, Date.now());
    expect(await peer.cache.crypto.decrypt(record.data)).toEqual(UPDATED);
});

for (const capability of ["locks", "localStorage", "shared storage"]) {
    test(`A scoped read is network-only without ${capability}`, async () => {
        const fixture = makeCache();
        const { cache, read, readRecord } = fixture;
        await seedDisk(fixture);
        after(
            registerRPCReadAccess(
                (table) => table === TABLE,
                () => expect.step("peer notified")
            )
        );
        if (capability === "locks") {
            patchWithCleanup(browser.navigator, { locks: undefined });
        } else if (capability === "localStorage") {
            patchWithCleanup(browser, {
                get localStorage() {
                    throw new DOMException("Unavailable", "SecurityError");
                },
            });
        } else {
            const unsharedStorage = new browser.localStorage.constructor();
            patchWithCleanup(browser, { localStorage: unsharedStorage });
        }
        const observer = observe();
        const network = holdNetwork();
        const delivery = read(network.fallback, { type: "disk", ...observer.settings });
        expect.verifySteps(["fallback"]);
        network.resolve(UPDATED);
        expect(await delivery).toEqual(UPDATED);
        expect(observer.sources).toEqual([{ source: "network", savedAt: Date.now() }]);
        expect(observer.updates).toEqual([[UPDATED, false]]);
        expect(await cache.crypto.decrypt((await readRecord()).data)).toEqual(SAVED);
        expect(
            await cache.readDiskOnly(TABLE, KEY, { type: "disk" }).catch((error) => error)
        ).toBeInstanceOf(ConnectionLostError);
    });
}

test("A failed physical purge leaves three-field rows inaccessible to peer saved reads", async () => {
    const { origin, peer } = sharedAccessCaches();
    const { data, timestamp, expires } = await seedDisk(origin);
    const stored = { data, timestamp, expires };
    await origin.cache.indexedDB.write(TABLE, KEY, stored);
    patchWithCleanup(IDBDatabase.prototype, {
        transaction(tables, mode, ...args) {
            if (mode === "readwrite" && Array.isArray(tables) && tables.includes(VERSION_TABLE)) {
                throw new DOMException("Purge transaction could not start", "InvalidStateError");
            }
            return super.transaction(tables, mode, ...args);
        },
    });
    await revokeRPCCache();
    expect(await peer.readRecord()).toEqual(stored);
    expect(
        await peer.cache.readDiskOnly(TABLE, KEY, { type: "disk" }).catch((error) => error)
    ).toBeInstanceOf(ConnectionLostError);
    const observer = observe();
    expect(
        await peer.read(() => Promise.resolve(UPDATED), { type: "disk", ...observer.settings })
    ).toEqual(UPDATED);
    await withRPCDiskAccess(peer.cache.indexedDB.name, () => {}, "exclusive");
    expect(observer.sources).toEqual([{ source: "network", savedAt: Date.now() }]);
    expect(await peer.readRecord()).toEqual(stored);
});

for (const reset of ["quota deletion", "registry version change", "stale receipt"]) {
    test(`An authorized read restores saved RPCs after ${reset}`, async () => {
        const original = makeCache({ nativeDisk: true });
        const { indexedDB: originalDB } = original.cache;
        setRPCCache(original.cache);
        after(() => setRPCCache(null));
        after(
            registerRPCReadAccess(
                (table) => table === TABLE,
                () => {}
            )
        );
        const old = await seedDisk(original);
        await revokeRPCCache();
        const token = getRPCReadToken(originalDB.name);
        expect(token).not.toBe(null);
        expect(await originalDB.read(VERSION_TABLE, RPC_ACCESS_STAMP)).toBe(token);
        expect(await original.readRecord()).toBe(undefined);

        let current = original;
        let version = 1;
        if (reset === "quota deletion") {
            await originalDB.deleteDatabase();
        } else if (reset === "registry version change") {
            version = 2;
            current = makeCache({ nativeDisk: true, version });
        } else {
            await originalDB.write(VERSION_TABLE, RPC_ACCESS_STAMP, "previous generation");
        }
        const { cache, read, readRecord } = current;
        const db = cache.indexedDB;
        const staleKey = `${KEY}-old`;
        expect(getRPCReadToken(db.name)).toBe(token);
        expect(await db.read(VERSION_TABLE, RPC_ACCESS_STAMP)).not.toBe(token);
        await db.write(TABLE, staleKey, old);
        const saved = (key) =>
            cache.readDiskOnly(TABLE, key, { type: "disk" }).catch((error) => error);
        expect(await saved(staleKey)).toBeInstanceOf(ConnectionLostError);

        const held = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(release.resolve);
        const lock = withRPCDiskAccess(
            db.name,
            () => {
                held.resolve();
                return release.promise;
            },
            "exclusive"
        );
        await held.promise;
        let reference;
        const startedAt = Date.now();
        expect(
            await read(() => Promise.resolve(UPDATED), {
                type: "disk",
                maxAge: MAX_AGE,
                onDiskRead: (entry) => {
                    reference = entry;
                },
            })
        ).toEqual(UPDATED);
        expect(await readRecord()).toBe(undefined);
        release.resolve();
        await lock;

        expect(await reference.committed()).toBe(startedAt);
        expect(await db.read(VERSION_TABLE, VERSION_KEY)).toBe(version + CRYPTO_ALGO);
        expect(await db.read(VERSION_TABLE, RPC_ACCESS_STAMP)).toBe(token);
        expect(await db.read(TABLE, staleKey)).toBe(undefined);
        expect(await saved(staleKey)).toBeInstanceOf(ConnectionLostError);
        expectDiskTimes(await readRecord(), startedAt);
        expect(await saved(KEY)).toEqual(UPDATED);
    });
}

test("A second revocation cancels a peer write waiting to restore the disk receipt", async () => {
    const { origin, peer } = sharedAccessCaches();
    await revokeRPCCache();
    await origin.cache.indexedDB.deleteDatabase();
    const waiting = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(release.resolve);
    let holdRecovery = true;
    patchWithCleanup(browser.navigator.locks, {
        request(name, options, work) {
            if (options.mode === "exclusive" && holdRecovery) {
                holdRecovery = false;
                return super.request(name, options, async () => {
                    waiting.resolve(true);
                    await release.promise;
                    return work();
                });
            }
            return super.request(name, options, work);
        },
    });
    let reference;
    expect(
        await peer.read(() => Promise.resolve(SAVED), {
            type: "disk",
            onDiskRead: (entry) => {
                reference = entry;
            },
        })
    ).toEqual(SAVED);
    const proof = reference.committed().catch((error) => error);
    expect(await Promise.race([waiting.promise, proof])).toBe(true);
    const purge = revokeRPCCache();
    release.resolve();
    await purge;
    expect(await proof).toBeInstanceOf(ConnectionLostError);
    expect(peer.cache.accessGeneration).toBe(0);
    expect(peer.writes).toHaveLength(0);
    expect(await peer.readRecord()).toBe(undefined);
});

test("A stale quota failure in a peer cannot evict freshly authorized disk data", async () => {
    const { origin, peer } = sharedAccessCaches();
    await origin.readRecord();
    const admitted = Promise.withResolvers();
    const release = Promise.withResolvers();
    let shouldFail = true;
    let deletes = 0;
    after(release.resolve);
    patchWithCleanup(peer.cache.indexedDB, {
        async write(table, key, row) {
            if (table === TABLE && shouldFail) {
                shouldFail = false;
                admitted.resolve();
                await release.promise;
                throw new IDBQuotaExceededError();
            }
            return super.write(table, key, row);
        },
        deleteDatabase() {
            deletes++;
            return super.deleteDatabase();
        },
    });
    let proof;
    expect(
        await peer.read(() => Promise.resolve(SAVED), {
            type: "disk",
            onDiskRead: (reference) => {
                proof = reference;
            },
        })
    ).toEqual(SAVED);
    const failed = proof.committed().catch((error) => error);
    await admitted.promise;
    const purge = revokeRPCCache();
    const written = peer.waitForWrite();
    expect(await peer.read(() => Promise.resolve(UPDATED), { type: "disk" })).toEqual(UPDATED);
    release.resolve();
    expect(await failed).toBeInstanceOf(IDBQuotaExceededError);
    await Promise.all([purge, written]);
    await withRPCDiskAccess(origin.cache.indexedDB.name, () => {}, "exclusive");
    expect(peer.cache.accessGeneration).toBe(0);
    expect(await peer.cache.crypto.decrypt((await peer.readRecord()).data)).toEqual(UPDATED);
    expect(deletes).toBe(0);
    expect.verifySteps([]);
});

test("A peer revocation during the first network callback suppresses pending publication", async () => {
    const { peer } = sharedAccessCaches();
    const network = holdNetwork();
    const first = observe();
    const second = observe();
    let purge;
    const a = peer
        .read(network.fallback, {
            ...first.settings,
            callback: () => {
                purge = revokeRPCCache();
            },
        })
        .catch((error) => error);
    const b = peer.read(network.fallback, second.settings).catch((error) => error);
    network.resolve(SAVED);
    expect(await a).toBeInstanceOf(ConnectionLostError);
    expect(await b).toBeInstanceOf(ConnectionLostError);
    await purge;
    expect(peer.cache.accessGeneration).toBe(0);
    expect(first.sources).toEqual([]);
    expect(second.sources).toEqual([]);
    expect(second.updates).toEqual([]);
    expect.verifySteps(["fallback"]);
});

test("Access revocation forwards one local clear and a peer notice does not clear again", async () => {
    const { cache } = makeCache();
    setRPCCache(cache);
    after(() => setRPCCache(null));
    const peerNotice = Promise.withResolvers();
    after(registerRPCReadAccess(() => false, peerNotice.resolve));
    const channel = new browser.BroadcastChannel("rpc-cache-access-revoked");
    after(() => channel.close());
    const sent = Promise.withResolvers();
    channel.addEventListener("message", ({ data }) => sent.resolve(data), { once: true });
    const onClear = () => expect.step("clear");
    rpcBus.addEventListener("CLEAR-CACHES", onClear);
    after(() => rpcBus.removeEventListener("CLEAR-CACHES", onClear));

    await revokeRPCCache();
    const notice = await sent.promise;
    expect(notice.database).toBe(cache.indexedDB.name);
    expect(
        await Promise.race([peerNotice.promise.then(() => true), tick().then(() => false)])
    ).toBe(false);
    channel.postMessage({ ...notice, sender: "fixture peer" });
    await peerNotice.promise;
    expect(cache.accessGeneration).toBe(1);
    expect.verifySteps(["clear"]);
});

for (const [capabilities, sharedStorage, locks] of [
    ["shared storage and locks", true, true],
    ["shared storage only", true, false],
    ["locks only", false, true],
]) {
    test(`Access revocation without randomUUID with ${capabilities}`, async () => {
        const frame = document.createElement("iframe");
        frame.hidden = true;
        getFixture().appendChild(frame);
        after(() => frame.remove());
        const peerWindow = frame.contentWindow;
        const nativeCrypto = peerWindow.crypto;
        const name = `rpc-cache-revocation-${nativeCrypto.randomUUID()}`;
        const key = `rpc-cache-access:${name}`;
        const storage = Reflect.get(globals, "localStorage", window);
        after(() => storage.removeItem(key));
        patchWithCleanup(browser, {
            crypto: {
                getRandomValues: nativeCrypto.getRandomValues.bind(nativeCrypto),
                subtle: nativeCrypto.subtle,
            },
            get localStorage() {
                if (!sharedStorage) {
                    throw new DOMException("Unavailable", "SecurityError");
                }
                return storage;
            },
        });
        const origin = makeCache({ nativeDisk: true, name });
        const peer = makeCache({ nativeDisk: true, name });
        const db = peer.cache.indexedDB;
        setRPCCache(origin.cache);
        after(() => setRPCCache(null));
        await seedDisk(origin);
        const readSaved = () => peer.cache.readDiskOnly(TABLE, KEY, { type: "disk" });
        if (sharedStorage && locks) {
            expect(await readSaved()).toEqual(SAVED);
        }
        if (!locks) {
            patchWithCleanup(browser.navigator, { locks: undefined });
        }

        const storageChanged = Promise.withResolvers();
        peerWindow.addEventListener("storage", (event) => {
            if (event.key === key) {
                storageChanged.resolve(event);
            }
        });
        const channel = new peerWindow.BroadcastChannel("rpc-cache-access-revoked");
        after(() => channel.close());
        const message = new Promise((resolve) => {
            channel.addEventListener("message", resolve, { once: true });
        });

        expect(browser.crypto.randomUUID).toBe(undefined);
        await revokeRPCCache();
        expect(await peer.readRecord()).toBe(undefined);
        await expect(readSaved()).rejects.toThrow(ConnectionLostError);
        const notice = await message;
        const { token } = notice.data;
        expect(notice.isTrusted).toBe(true);
        expect(typeof token).toBe("string");
        expect(token).not.toBe("");
        expect(notice.data).toEqual({
            database: name,
            sender: token,
            token,
            announced: sharedStorage,
        });
        if (sharedStorage) {
            const event = await storageChanged.promise;
            expect(event.isTrusted).toBe(true);
            expect(event.oldValue).toBe(null);
            expect(event.newValue).toBe(token);
            expect(peerWindow.localStorage.getItem(key)).toBe(token);
        } else {
            expect(peerWindow.localStorage.getItem(key)).toBe(null);
        }
        expect(await db.read(VERSION_TABLE, RPC_ACCESS_STAMP)).toBe(locks ? token : undefined);
    });
}

for (const [name, invalidate, revokes, eventCount] of [
    ["access revocation", revokeRPCCache, true, 1],
    ["ordinary CLEAR-CACHES", () => rpcBus.trigger("CLEAR-CACHES"), false, 1],
    ["direct invalidation", (cache) => cache.invalidate(), false, 0],
    ["table invalidation", () => rpcBus.trigger("CLEAR-CACHES", TABLE), false, 1],
]) {
    const title = revokes
        ? "Access clear stops queued source, value and later callbacks"
        : `A pending result is delivered during ${name}`;
    test(title, async () => {
        const { cache, read } = makeCache();
        setRPCCache(cache);
        after(() => setRPCCache(null));
        const events = [];
        const listener = ({ detail }) => events.push([detail, cache.accessGeneration]);
        rpcBus.addEventListener("CLEAR-CACHES", listener);
        after(() => rpcBus.removeEventListener("CLEAR-CACHES", listener));
        const network = holdNetwork();
        const [first, second] = [observe(), observe()];
        const delivery = read(network.fallback, {
            ...first.settings,
            callback: () => invalidate(cache),
        }).catch((error) => error);
        const joined = read(network.fallback, second.settings).catch((error) => error);
        const savedAt = Date.now();
        network.resolve(SAVED);
        if (revokes) {
            expect(await delivery).toBeInstanceOf(ConnectionLostError);
            expect(await joined).toBeInstanceOf(ConnectionLostError);
        } else {
            expect(await delivery).toEqual(SAVED);
            expect(await joined).toEqual(SAVED);
        }
        const sources = revokes ? [] : [{ source: "network", savedAt }];
        expect(first.sources).toEqual(sources);
        expect(second.sources).toEqual(sources);
        expect(second.updates).toEqual(revokes ? [] : [[SAVED, false]]);
        expect(events).toHaveLength(eventCount);
        if (eventCount) {
            expect(events[0]).toEqual([
                name === "table invalidation" ? TABLE : null,
                Number(revokes),
            ]);
        }
        expect(cache.ramCache.read(TABLE, KEY)).toBe(undefined);
        expect(await read(() => Promise.resolve(UPDATED))).toEqual(UPDATED);
        expect.verifySteps(["fallback"]);
    });
}

test("RAM hits keep their age until an equal refresh confirms them", async () => {
    const { read } = makeCache();
    const savedAt = Date.now();
    expect(await read(() => Promise.resolve(SAVED))).toEqual(SAVED);
    await advanceTime(50);

    const hit = observe();
    const network = holdNetwork();
    expect(await read(network.fallback, hit.settings)).toEqual(SAVED);
    expect(hit.sources).toEqual([{ source: "ram", savedAt }]);
    expect(hit.updates).toEqual([]);
    expect.verifySteps([]);

    const refresh = observe();
    expect(await read(network.fallback, { ...refresh.settings, update: "always" })).toEqual(SAVED);
    expect(refresh.sources).toEqual([{ source: "ram", savedAt }]);
    expect(refresh.updates).toEqual([]);
    await advanceTime(50);
    const refreshAt = Date.now();
    network.resolve(SAVED);
    await tick();
    expect(refresh.sources).toEqual([
        { source: "ram", savedAt },
        { source: "network", savedAt: refreshAt },
    ]);
    expect(refresh.updates).toEqual([[SAVED, false]]);
    expect(hit.sources).toEqual([{ source: "ram", savedAt }]);
    expect.verifySteps(["fallback"]);
});

test("A reader joining during a network-only callback gets one network source", async () => {
    const { read } = makeCache();
    const network = holdNetwork();
    const late = observe();
    let joined;
    const delivery = read(network.fallback, {
        callback() {
            expect.step("legacy callback");
            joined = read(network.fallback, late.settings);
        },
    });
    await advanceTime(50);
    const savedAt = Date.now();
    network.resolve(SAVED);
    expect(await delivery).toEqual(SAVED);
    expect(await joined).toEqual(SAVED);
    expect(late.sources).toEqual([{ source: "network", savedAt }]);
    expect(late.updates).toEqual([]);
    expect.verifySteps(["fallback", "legacy callback"]);
});

test("Only registered observers get disk proof and the legacy callback copy", async () => {
    const fixture = makeCache();
    const network = holdNetwork();
    const observed = [];
    const stop = observeRPCDiskReads(
        TABLE,
        (key) => key === KEY,
        (reference) => observed.push(reference)
    );
    after(stop);
    const result = { lead: { id: 1, name: "Observed" } };
    let copy;
    observeRPCCacheCallbackCopy(result, (value) => {
        expect.step("observe copy");
        copy = value;
    });
    const startedAt = Date.now();
    const settings = { type: "disk", maxAge: MAX_AGE };
    const delivery = fixture.read(network.fallback, {
        ...settings,
        callback(value) {
            expect.step("legacy callback");
            expect(value).toBe(copy);
            expect(value).not.toBe(result);
        },
    });
    expect(observed).toHaveLength(1);
    await advanceTime(50);
    network.resolve(result);
    expect(await delivery).not.toBe(copy);
    expect(await observed[0].committed()).toBe(startedAt);
    expectDiskTimes(await fixture.readRecord(), startedAt, startedAt + 50);
    expect.verifySteps(["fallback", "observe copy", "legacy callback"]);

    stop();
    const written = fixture.waitForWrite();
    expect(
        await fixture.read(() => Promise.resolve(UPDATED), { ...settings, noCache: true })
    ).toEqual(UPDATED);
    await written;
    expect(observed).toHaveLength(1);
    expect(fixture.cache.ramCache.read(TABLE, KEY).diskCommit).toBe(undefined);
    expectDiskTimes(await fixture.readRecord(), Date.now());
});

for (const [table, saved, ordinary] of [
    ["/web/action/load", { action_id: "crm.crm_lead_action_pipeline" }, { action_id: "contacts" }],
    ["get_views", { model: "crm.lead" }, { model: "res.partner" }],
]) {
    test(`A disk observer for ${table} tracks only matching reads`, async () => {
        const fixture = makeCache();
        const crmKey = JSON.stringify(saved);
        const ordinaryKey = JSON.stringify(ordinary);
        const proofs = [];
        after(
            observeRPCDiskReads(
                table,
                (key) => key === crmKey,
                (reference) => proofs.push(reference)
            )
        );
        const startedAt = Date.now();
        const network = holdNetwork();
        const written = fixture.waitForWrite();
        const delivery = fixture.cache.read(table, ordinaryKey, network.fallback, {
            type: "disk",
            maxAge: MAX_AGE,
            callback(value, hasChanged) {
                expect.step("ordinary callback");
                expect(value).toEqual(SAVED);
                expect(value).not.toBe(SAVED);
                expect(hasChanged).toBe(false);
            },
        });
        expect(fixture.cache.ramCache.read(table, ordinaryKey).trackDiskCommit).toBe(undefined);
        expect(proofs).toEqual([]);
        await advanceTime(25);
        network.resolve(SAVED);
        expect(await delivery).toEqual(SAVED);
        await written;
        expect(fixture.cache.ramCache.read(table, ordinaryKey).diskCommit).toBe(undefined);
        expectDiskTimes(
            await fixture.cache.indexedDB.read(table, ordinaryKey),
            startedAt,
            startedAt + 25
        );
        expect(proofs).toEqual([]);
        expect.verifySteps(["fallback", "ordinary callback"]);

        const proofTime = Date.now();
        expect(
            await fixture.cache.read(table, crmKey, () => Promise.resolve(UPDATED), {
                type: "disk",
            })
        ).toEqual(UPDATED);
        expect(proofs).toHaveLength(1);
        expect(proofs[0].key).toBe(crmKey);
        expect(await proofs[0].committed()).toBe(proofTime);
    });
}

test("Readers joining a disk refresh before and after delivery get their own sources", async () => {
    const fixture = makeCache();
    const stored = await seedDisk(fixture);
    fixture.cache.ramCache.invalidate();
    const disk = holdResult(fixture.cache.indexedDB, "read");
    const network = holdNetwork();
    const [legacy, early, late] = [observe(), observe(), observe()];
    await advanceTime(50);
    const first = fixture.read(network.fallback, {
        type: "disk",
        callback: legacy.settings.callback,
    });
    const second = fixture.read(network.fallback, { type: "disk", ...early.settings });
    expect(await disk.captured).toEqual(stored);
    expect(early.sources).toEqual([]);
    disk.release();
    expect(await first).toEqual(SAVED);
    expect(await second).toEqual(SAVED);
    expect(await fixture.read(network.fallback, { type: "disk", ...late.settings })).toEqual(SAVED);

    const diskSource = { source: "disk", savedAt: stored.savedAt };
    const ramSource = { source: "ram", savedAt: stored.savedAt };
    expect(early.sources).toEqual([diskSource]);
    expect(late.sources).toEqual([ramSource]);
    for (const { updates } of [legacy, early, late]) {
        expect(updates).toEqual([]);
    }
    const written = fixture.waitForWrite();
    await advanceTime(50);
    const refreshAt = Date.now();
    network.resolve(SAVED);
    await written;
    const networkSource = { source: "network", savedAt: refreshAt };
    expect(early.sources).toEqual([diskSource, networkSource]);
    expect(late.sources).toEqual([ramSource, networkSource]);
    for (const { updates } of [legacy, early, late]) {
        expect(updates).toEqual([[SAVED, false]]);
    }
    expect.verifySteps(["fallback"]);
});

test("A failed refresh keeps the saved value and age", async () => {
    expect.errors(1);
    const fixture = makeCache();
    const stored = await seedDisk(fixture);
    fixture.cache.ramCache.invalidate();
    const network = holdNetwork();
    const observer = observe();
    await advanceTime(50);
    expect(await fixture.read(network.fallback, { type: "disk", ...observer.settings })).toEqual(
        SAVED
    );
    const diskSource = { source: "disk", savedAt: stored.savedAt };
    expect(observer.sources).toEqual([diskSource]);
    expect(observer.updates).toEqual([]);

    const error = new ConnectionLostError("/test/provenance");
    network.reject(error);
    await expect.waitForErrors([error.message]);
    expect(observer.sources).toEqual([diskSource]);
    expect(observer.updates).toEqual([]);
    expect(await fixture.readRecord()).toEqual(stored);
    expect(fixture.writes).toHaveLength(1);
    const retained = observe();
    expect(await fixture.read(network.fallback, retained.settings)).toEqual(SAVED);
    expect(retained.sources).toEqual([{ source: "ram", savedAt: stored.savedAt }]);
    expect(retained.updates).toEqual([]);
    expect.verifySteps(["fallback"]);
});

for (const timing of ["before disk delivery", "after a preview"]) {
    test(`An opted-in denial discards the RPC copy ${timing}`, async () => {
        const fixture = makeCache();
        const stored = await seedDisk(fixture);
        fixture.cache.ramCache.invalidate();
        const disk = holdResult(fixture.cache.indexedDB, "read");
        const error = new Error("Read denied");
        const denied = [];
        const errorPolicy = {
            discard: (cause) => cause === error,
            onDiscard: (cause) => denied.push(cause),
        };
        const network = holdNetwork();
        const first = observe();
        const late = observe();
        const read = (request, observer, policy = errorPolicy) =>
            fixture.read(request.fallback, {
                type: "disk",
                update: "always",
                errorPolicy: policy,
                ...observer.settings,
            });
        const firstDelivery = read(network, first, { discard: () => false });
        expect(await disk.captured).toEqual(stored);
        const lateDelivery = read(network, late);

        if (timing === "after a preview") {
            expect.errors(1);
            disk.release();
            expect(await Promise.all([firstDelivery, lateDelivery])).toEqual([SAVED, SAVED]);
        }
        const outcomes = Promise.allSettled([firstDelivery, lateDelivery]);
        network.reject(error);
        if (timing === "after a preview") {
            await expect.waitForErrors([error.message]);
            const provenance = [{ source: "disk", savedAt: stored.savedAt }];
            expect(first.sources).toEqual(provenance);
            expect(late.sources).toEqual(provenance);
        } else {
            expect(await outcomes).toEqual([
                { status: "rejected", reason: error },
                { status: "rejected", reason: error },
            ]);
            disk.release();
            await tick();
            expect(first.sources).toEqual([]);
            expect(late.sources).toEqual([]);
        }
        expect(denied).toEqual([error]);
        expect(first.updates).toEqual([]);
        expect(late.updates).toEqual([]);
        expect(await fixture.readRecord()).toBe(undefined);

        const retry = holdNetwork();
        const fresh = observe();
        const result = read(retry, fresh);
        await tick();
        expect(fresh.sources).toEqual([]);
        const written = fixture.waitForWrite();
        retry.resolve(UPDATED);
        expect(await result).toEqual(UPDATED);
        await written;
        expect(fresh.sources).toEqual([{ source: "network", savedAt: Date.now() }]);
        expect(await fixture.cache.readDiskOnly(TABLE, KEY, { type: "disk" })).toEqual(UPDATED);
        expect.verifySteps(["fallback", "fallback"]);
    });
}

test("A late subscriber waits for network on a newer pending refresh after denial", async () => {
    expect.errors(1);
    const fixture = makeCache();
    await seedDisk(fixture);
    const old = holdNetwork();
    const next = holdNetwork();
    const error = new Error("Read denied");
    const settings = {
        type: "disk",
        update: "always",
        errorPolicy: { discard: (cause) => cause === error },
    };
    expect(await fixture.read(old.fallback, settings)).toEqual(SAVED);
    fixture.cache.invalidateRAM("unrelated");
    expect(await fixture.read(next.fallback, settings)).toEqual(SAVED);
    old.reject(error);
    await expect.waitForErrors([error.message]);

    const late = observe();
    const delivered = [];
    const joined = fixture.read(next.fallback, { ...settings, ...late.settings }).then((value) => {
        delivered.push(value);
        return value;
    });
    await tick();
    expect(delivered).toEqual([]);
    expect(late.sources).toEqual([]);
    const written = fixture.waitForWrite();
    next.resolve(UPDATED);
    expect(await joined).toEqual(UPDATED);
    await written;
    expect(late.sources).toEqual([{ source: "network", savedAt: Date.now() }]);
    expect.verifySteps(["fallback", "fallback"]);
});

test("A saved-only view cannot use a withdrawn preview while its replacement is pending", async () => {
    const { cache } = makeCache();
    setRPCCache(cache);
    after(() => setRPCCache(null));
    const table = "get_views";
    const read = (fallback, settings) => cache.read(table, KEY, fallback, settings);
    const readSavedView = async () => {
        const stop = setRPCDiskViewRead((key, select) => select(key), { allowRam: true });
        try {
            return await read(() => expect.step("unexpected network request"));
        } finally {
            stop();
        }
    };
    await read(() => Promise.resolve(SAVED));
    const older = holdNetwork();
    const replacement = holdNetwork();
    const discarded = Promise.withResolvers();
    const error = new Error("Read denied");
    const settings = { update: "always" };
    expect(
        await read(older.fallback, {
            ...settings,
            errorPolicy: { discard: (cause) => cause === error, onDiscard: discarded.resolve },
            onRefreshError: () => true,
        })
    ).toEqual(SAVED);
    cache.invalidateRAM("unrelated");
    expect(await read(replacement.fallback, settings)).toEqual(SAVED);
    expect(await readSavedView()).toEqual(SAVED);

    older.reject(error);
    expect(await discarded.promise).toBe(error);
    await expect(readSavedView()).rejects.toThrow(ConnectionLostError);
    const joined = read(replacement.fallback, settings);
    replacement.resolve(UPDATED);
    expect(await joined).toEqual(UPDATED);
    expect(await readSavedView()).toEqual(UPDATED);
    expect.verifySteps(["fallback", "fallback"]);
});

test("A denied disk copy stays withheld when IndexedDB cannot open for eviction", async () => {
    freezeTime();
    const crypto = Reflect.get(globals, "crypto", window);
    const name = `rpc-cache-denial-${crypto.randomUUID()}`;
    const cache = new RPCCache(name, 1, "00".repeat(32));
    const db = (cache.indexedDB = new IndexedDB(name, 1 + CRYPTO_ALGO));
    after(() => db.deleteDatabase());
    await db.mutex.getUnlockedDef();
    let openAtInitialVersion = false;
    patchWithCleanup(db, {
        _execute(callback, version) {
            if (openAtInitialVersion) {
                openAtInitialVersion = false;
                expect.step("open at old version");
                return super._execute(callback, 1);
            }
            return super._execute(callback, version);
        },
    });

    const error = new Error("Read denied");
    const settings = { type: "disk", errorPolicy: { discard: (cause) => cause === error } };
    function fetchAndCommit(key, value) {
        let reference;
        const result = cache.read(TABLE, key, () => Promise.resolve(value), {
            ...settings,
            noCache: true,
            onDiskRead: (entry) => (reference = entry),
        });
        return result.then(() => reference.committed());
    }
    const otherKey = `${KEY}-other`;
    await fetchAndCommit(KEY, SAVED);
    await fetchAndCommit(otherKey, SAVED);
    const oldRecord = await db.read(TABLE, KEY);
    expect(oldRecord).not.toBe(undefined);

    openAtInitialVersion = true;
    const denied = cache.read(TABLE, KEY, () => Promise.reject(error), {
        ...settings,
        noCache: true,
    });
    expect(await denied.catch((cause) => cause)).toBe(error);
    expect(await db.read(TABLE, KEY)).toEqual(oldRecord);
    expect(await cache.readDiskOnly(TABLE, otherKey, settings)).toEqual(SAVED);

    const disk = holdResult(cache, "_readDiskEntry");
    const network = holdNetwork();
    const observer = observe();
    let reference;
    const result = cache.read(TABLE, KEY, network.fallback, {
        ...settings,
        ...observer.settings,
        onDiskRead: (entry) => (reference = entry),
    });
    await disk.captured;
    expect(observer.sources).toEqual([]);
    disk.release();

    openAtInitialVersion = true;
    network.resolve(UPDATED);
    expect(await result).toEqual(UPDATED);
    expect(observer.sources).toEqual([{ source: "network", savedAt: Date.now() }]);
    expect(observer.updates).toEqual([[UPDATED, false]]);
    expect(await reference.committed().catch((cause) => cause)).toBeInstanceOf(ConnectionLostError);
    expect(await db.read(TABLE, KEY)).toEqual(oldRecord);
    const skipped = await cache.readDiskOnly(TABLE, KEY, settings).catch((cause) => cause);
    expect(skipped).toBeInstanceOf(ConnectionLostError);

    await fetchAndCommit(KEY, UPDATED);
    expect(await cache.readDiskOnly(TABLE, KEY, settings)).toEqual(UPDATED);
    expect.verifySteps(["open at old version", "fallback", "open at old version"]);
});

test("A read denial fences a prior reply still being encrypted", async () => {
    const fixture = makeCache();
    await seedDisk(fixture);
    const encryption = holdResult(fixture.cache.crypto, "encrypt");
    let prior;
    expect(
        await fixture.read(() => Promise.resolve(UPDATED), {
            type: "disk",
            noCache: true,
            onDiskRead: (entry) => {
                prior = entry;
            },
        })
    ).toEqual(UPDATED);
    await encryption.captured;

    const error = new Error("Read denied");
    const denied = fixture.read(() => Promise.reject(error), {
        type: "disk",
        noCache: true,
        errorPolicy: { discard: (cause) => cause === error },
    });
    expect(await denied.catch((cause) => cause)).toBe(error);
    expect(await fixture.readRecord()).toBe(undefined);
    encryption.release();
    expect(await prior.committed().catch((cause) => cause)).toBeInstanceOf(ConnectionLostError);
    expect(await fixture.readRecord()).toBe(undefined);
});

test("A scoped denial fences a reply held at the disk receipt check", async () => {
    const { peer } = sharedAccessCaches();
    await seedDisk(peer);
    const metadata = holdResult(peer.cache.indexedDB, "read", (table) => table === VERSION_TABLE);
    let prior;
    const settings = { type: "disk", noCache: true };
    expect(
        await peer.read(() => Promise.resolve(UPDATED), {
            ...settings,
            onDiskRead: (entry) => {
                prior = entry;
            },
        })
    ).toEqual(UPDATED);
    await metadata.captured;

    const error = new Error("Read denied");
    const denied = peer.read(() => Promise.reject(error), {
        ...settings,
        errorPolicy: { discard: (cause) => cause === error },
    });
    expect(await denied.catch((cause) => cause)).toBe(error);
    metadata.release();
    expect(await prior.committed().catch((cause) => cause)).toBeInstanceOf(ConnectionLostError);
    await withRPCDiskAccess(peer.cache.indexedDB.name, () => {}, "exclusive");
    expect(await peer.readRecord()).toBe(undefined);
});

test("A scoped denial withholds peer RAM and cold-boot reads before disk cleanup", async () => {
    const { origin, peer } = sharedAccessCaches();
    const stored = await seedDisk(peer);
    const { name } = origin.cache.indexedDB;
    const cold = RPCCache.forOfflineBoot(name, 1, "00".repeat(32));
    cold.indexedDB = new IndexedDB(name, 1 + CRYPTO_ALGO);
    const decryption = holdResult(cold.crypto, "decrypt");
    const coldRead = cold.readDiskOnly(TABLE, KEY, { type: "disk" }).catch((error) => error);
    await decryption.captured;

    const locked = Promise.withResolvers();
    const release = Promise.withResolvers();
    const lock = withRPCDiskAccess(name, () => {
        locked.resolve();
        return release.promise;
    });
    after(release.resolve);
    await locked.promise;

    const denial = new Error("Read denied");
    const refused = origin.read(() => Promise.reject(denial), {
        type: "disk",
        noCache: true,
        errorPolicy: { discard: (error) => error === denial },
    });
    expect(await refused.catch((error) => error)).toBe(denial);
    expect(await peer.readRecord()).toEqual(stored);

    decryption.release();
    expect(await coldRead).toBeInstanceOf(ConnectionLostError);
    const cut = () => Promise.reject(new ConnectionLostError(TABLE));
    expect(await peer.read(cut, { type: "ram" }).catch((error) => error)).toBeInstanceOf(
        ConnectionLostError
    );

    release.resolve();
    await lock;
    await withRPCDiskAccess(name, () => {}, "exclusive");
    expect(await peer.readRecord()).toBe(undefined);
});

test("A denial from before access revocation leaves the new disk copy intact", async () => {
    const { peer } = sharedAccessCaches();
    const old = holdNetwork();
    const discarded = [];
    const error = new Error("Read denied");
    const stale = peer
        .read(old.fallback, {
            type: "disk",
            noCache: true,
            errorPolicy: {
                discard: (cause) => cause === error,
                onDiscard: (cause) => discarded.push(cause),
            },
        })
        .catch((cause) => cause);
    await revokeRPCCache();
    const written = peer.waitForWrite();
    expect(await peer.read(() => Promise.resolve(UPDATED), { type: "disk" })).toEqual(UPDATED);
    await written;

    old.reject(error);
    expect(await stale).toBe(error);
    expect(discarded).toEqual([]);
    expect(await peer.cache.readDiskOnly(TABLE, KEY, { type: "disk" })).toEqual(UPDATED);
    expect.verifySteps(["fallback"]);
});

test("Cached refresh errors are handled by all opted-in readers without masking a cache miss", async () => {
    const fixture = makeCache();
    const stored = await seedDisk(fixture);
    fixture.cache.ramCache.invalidate();
    const network = holdNetwork();
    const handled = [];
    const read = (reader) =>
        fixture.read(network.fallback, {
            type: "disk",
            onRefreshError: (error) => {
                handled.push([reader, error]);
                return true;
            },
        });
    expect(await read("first")).toEqual(SAVED);
    expect(await read("joined")).toEqual(SAVED);
    const error = new ConnectionLostError("/test/provenance");
    network.reject(error);
    await tick();
    expect(handled).toEqual([
        ["first", error],
        ["joined", error],
    ]);
    expect(await fixture.readRecord()).toEqual(stored);
    const miss = fixture.read(() => Promise.reject(error), {
        type: "disk",
        noCache: true,
        onRefreshError: () => expect.step("unexpected refresh callback"),
    });
    expect(await miss.catch((cause) => cause)).toBe(error);
    expect.verifySteps(["fallback"]);
});

for (const legacy of [false, true]) {
    test(`Refresh error handling preserves ${
        legacy ? "a legacy subscriber's error" : "the cache-only delivery"
    }`, async () => {
        if (legacy) {
            expect.errors(1);
        }
        const fixture = makeCache();
        await seedDisk(fixture);
        fixture.cache.ramCache.invalidate();
        const network = holdNetwork();
        const observed = Promise.withResolvers();
        const settings = { type: "disk", update: "always" };
        const preview = fixture.read(network.fallback, {
            ...settings,
            onRefreshError(error) {
                observed.resolve(error);
                return true;
            },
        });
        if (legacy) {
            expect(await fixture.read(network.fallback, settings)).toEqual(SAVED);
        }
        expect(await preview).toEqual(SAVED);
        const error = new Error("Refresh refused");
        network.reject(error);
        expect(await observed.promise).toBe(error);
        if (legacy) {
            await expect.waitForErrors([error.message]);
        }
        expect.verifySteps(["fallback"]);
    });
}

for (const connectionLost of [true, false]) {
    test(`An opted-in disk hit ${
        connectionLost
            ? "keeps a failed refresh quiet on connection loss"
            : "still reports a server error"
    }`, async () => {
        const fixture = makeCache();
        const stored = await seedDisk(fixture);
        fixture.cache.ramCache.invalidate();
        const network = holdNetwork();
        const observer = observe();
        const settings = { type: "disk", ignoreConnectionLostOnHit: true, ...observer.settings };
        expect(await fixture.read(network.fallback, settings)).toEqual(SAVED);

        if (connectionLost) {
            network.reject(new ConnectionLostError("/test/provenance"));
            await tick();
        } else {
            const error = new RPCError("Server refused the refresh");
            expect.errors(1);
            network.reject(error);
            await expect.waitForErrors([error.message]);
        }
        expect(observer.sources).toEqual([{ source: "disk", savedAt: stored.savedAt }]);
        expect(observer.updates).toEqual([]);
        expect(await fixture.readRecord()).toEqual(stored);
        expect(fixture.writes).toHaveLength(1);
        expect.verifySteps(["fallback"]);
    });
}

test("A legacy disk copy keeps its timestamp and a cache miss still rejects", async () => {
    const fixture = makeCache();
    const { data, timestamp, expires } = await seedDisk(fixture, SAVED, false);
    const legacy = { data, timestamp, expires };
    await fixture.cache.indexedDB.write(TABLE, KEY, legacy);
    fixture.cache.ramCache.invalidate();
    const offline = observe();
    expect(
        await fixture.cache.readDiskOnly(TABLE, KEY, {
            type: "disk",
            onSource: offline.settings.onSource,
        })
    ).toEqual(SAVED);
    expect(offline.sources).toEqual([{ source: "disk", savedAt: timestamp }]);
    const network = holdNetwork();
    const observer = observe();
    const settings = { type: "disk", ...observer.settings };
    expect(await fixture.read(network.fallback, settings)).toEqual(SAVED);
    expect(observer.sources).toEqual([{ source: "disk", savedAt: timestamp }]);
    expect(observer.updates).toEqual([]);
    expect(await fixture.readRecord()).toEqual(legacy);

    const error = new ConnectionLostError("/test/provenance");
    const miss = fixture.read(() => Promise.reject(error), {
        ...settings,
        noCache: true,
        ignoreConnectionLostOnHit: true,
    });
    expect(await miss.catch((cause) => cause)).toBe(error);
    network.resolve(SAVED);
    await tick();
    expect.verifySteps(["fallback"]);
});

test("Boot proof waits for the exact RPC disk write and cannot use RAM after eviction", async () => {
    const secret = "00".repeat(32);
    const version = "rpc-cache-boot-proof";
    const native = Reflect.get(globals, "indexedDB", window);
    const crypto = Reflect.get(globals, "crypto", window);
    const prefix = `${version}-${crypto.randomUUID()}-`;
    patchWithCleanup(browser, {
        crypto,
        indexedDB: {
            open: (name, ...args) => native.open(prefix + name, ...args),
            deleteDatabase: (name) => native.deleteDatabase(prefix + name),
        },
    });
    patchWithCleanup(session, { registry_hash: version, browser_cache_secret: secret });
    const journal = await getOfflineJournal();
    after(() => {
        journal.close();
        return new Promise((resolve, reject) => {
            const request = native.deleteDatabase(`${prefix}offline_queue`);
            request.onsuccess = resolve;
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error("Test journal is still open"));
        });
    });
    expect(await registerOnlineOwner()).not.toBe(null);
    const readKey = await getReadKey();
    expect(readKey).toBeInstanceOf(CryptoKey);
    const cache = new RPCCache("rpc", version, secret);
    cache.indexedDB = new IndexedDB("rpc", version + CRYPTO_ALGO);
    after(() => cache.indexedDB.deleteDatabase());
    const gate = Promise.withResolvers();
    after(gate.resolve);
    patchWithCleanup(cache.indexedDB, {
        async write(...args) {
            await gate.promise;
            return super.write(...args);
        },
    });
    freezeTime();
    const network = holdNetwork();
    const online = observe();
    let reference;
    const startedAt = Date.now();
    const delivery = cache.read(TABLE, KEY, network.fallback, {
        type: "disk",
        maxAge: MAX_AGE,
        onSource: online.settings.onSource,
        onDiskRead: (entry) => {
            reference = entry;
        },
    });
    await advanceTime(50);
    const savedAt = Date.now();
    network.resolve(SAVED);
    expect(await delivery).toEqual(SAVED);
    expect(online.sources).toEqual([{ source: "network", savedAt }]);

    let completed = false;
    const proof = readRPCDiskEntries([reference], version, readKey).finally(() => {
        completed = true;
    });
    expect(
        await readRPCDiskEntries([{ table: TABLE, key: `${KEY}-other` }], version, readKey)
    ).toBe(undefined);
    expect(completed).toBe(false);
    await advanceTime(50);
    gate.resolve();
    expect(await proof).toEqual([SAVED]);
    expect(await reference.committed()).toBe(startedAt);
    expect(await readRPCDiskEntries([reference], `${version}-other`, readKey)).toBe(undefined);
    expect(await readRPCDiskEntries([reference], version, readKey, startedAt)).toEqual([SAVED]);
    expect(await readRPCDiskEntries([reference], version, readKey, startedAt + 1)).toBe(undefined);
    expectDiskTimes(await cache.indexedDB.read(TABLE, KEY), startedAt, savedAt);

    const offlineCache = RPCCache.forOfflineBoot("rpc", version, readKey);
    offlineCache.indexedDB = new IndexedDB("rpc", version + CRYPTO_ALGO);
    const offline = observe();
    expect(
        await offlineCache.readDiskOnly(TABLE, KEY, {
            type: "disk",
            onSource: offline.settings.onSource,
        })
    ).toEqual(SAVED);
    expect(offline.sources).toEqual([{ source: "disk", savedAt }]);

    const saved = await cache.indexedDB.read(TABLE, KEY);
    await cache.indexedDB.delete(TABLE, KEY);
    expect(await readRPCDiskEntries([reference], version, readKey)).toBe(undefined);

    await cache.indexedDB.write(TABLE, KEY, saved);
    setRPCCache(cache);
    after(() => setRPCCache(null));
    const held = holdResult(Crypto.prototype, "decrypt");
    const obsoleteProof = readRPCDiskEntries([{ table: TABLE, key: KEY }], version, readKey);
    expect(await held.captured).toEqual(SAVED);
    await revokeRPCCache();
    held.release();
    expect(await obsoleteProof).toBe(undefined);
    expect.verifySteps(["fallback"]);
});

test("A saved false value reports disk before network", async () => {
    const fixture = makeCache();
    const stored = await seedDisk(fixture, false);
    fixture.cache.ramCache.invalidate();
    const decryption = holdResult(fixture.cache.crypto, "decrypt");
    const network = holdNetwork();
    const observer = observe();
    await advanceTime(50);
    const delivery = fixture.read(network.fallback, { type: "disk", ...observer.settings });
    expect(await decryption.captured).toBe(false);
    decryption.release();
    expect(await delivery).toBe(false);
    const written = fixture.waitForWrite();
    const refreshAt = Date.now();
    network.resolve(true);
    await written;

    expect(observer.sources).toEqual([
        { source: "disk", savedAt: stored.savedAt },
        { source: "network", savedAt: refreshAt },
    ]);
    expect(observer.updates).toEqual([[true, false]]);
    expect.verifySteps(["fallback"]);
});

for (const delay of ["a late disk read", "late decryption"]) {
    for (const withSource of [true, false]) {
        const mode = withSource ? "with" : "without";
        test(`Network beats ${delay} ${mode} a source hook`, async () => {
            const fixture = makeCache();
            const stored = await seedDisk(fixture);
            fixture.cache.ramCache.invalidate();
            const disk = holdResult(fixture.cache.indexedDB, "read");
            const decryption = holdResult(fixture.cache.crypto, "decrypt");
            const network = holdNetwork();
            const observer = observe();
            const settings = {
                type: "disk",
                maxAge: MAX_AGE,
                callback: observer.settings.callback,
            };
            if (withSource) {
                settings.onSource = observer.settings.onSource;
            }
            await advanceTime(50);
            const startedAt = Date.now();
            const delivery = fixture.read(network.fallback, settings);
            expect(await disk.captured).toEqual(stored);
            if (delay === "late decryption") {
                disk.release();
                expect(await decryption.captured).toEqual(SAVED);
            }
            expect(observer.sources).toEqual([]);
            expect(observer.updates).toEqual([]);
            const written = fixture.waitForWrite();
            await advanceTime(50);
            const refreshAt = Date.now();
            network.resolve(UPDATED);
            expect(await delivery).toEqual(UPDATED);
            await written;

            const sources = withSource ? [{ source: "network", savedAt: refreshAt }] : [];
            expect(observer.sources).toEqual(sources);
            expect(observer.updates).toEqual([[UPDATED, false]]);
            disk.release();
            expect(await decryption.captured).toEqual(SAVED);
            decryption.release();
            await tick();
            expect(observer.sources).toEqual(sources);
            expect(observer.updates).toEqual([[UPDATED, false]]);
            expect(await fixture.read(network.fallback)).toEqual(UPDATED);
            expectDiskTimes(await fixture.readRecord(), startedAt, refreshAt);
            expect.verifySteps(["fallback"]);
        });
    }
}

for (const hasChanged of [true, false]) {
    const change = hasChanged ? "a changed" : "an equal";
    test(`Concurrent reads get separate copies with ${change} refresh and no source hook`, async () => {
        const fixture = makeCache();
        await seedDisk(fixture);
        fixture.cache.ramCache.invalidate();
        const network = holdNetwork();
        const [first, second] = [observe(), observe()];
        await advanceTime(50);
        const startedAt = Date.now();
        const read = ({ settings }) =>
            fixture.read(network.fallback, {
                type: "disk",
                maxAge: MAX_AGE,
                callback: settings.callback,
            });
        const [firstValue, secondValue] = await Promise.all([read(first), read(second)]);
        expect(firstValue).toEqual(SAVED);
        expect(secondValue).toEqual(SAVED);
        expect(firstValue.lead).not.toBe(secondValue.lead);
        expect(first.updates).toEqual([]);
        expect(second.updates).toEqual([]);

        const result = hasChanged ? UPDATED : SAVED;
        const written = fixture.waitForWrite();
        await advanceTime(50);
        const refreshAt = Date.now();
        network.resolve(result);
        await written;
        expect(first.updates).toEqual([[result, hasChanged]]);
        expect(second.updates).toEqual([[result, hasChanged]]);
        expect(first.updates[0][0].lead).not.toBe(second.updates[0][0].lead);
        expect(first.updates[0][0].lead).not.toBe(result.lead);
        expectDiskTimes(await fixture.readRecord(), startedAt, refreshAt);
        expectTimes(fixture.cache.ramCache.read(TABLE, KEY), startedAt, refreshAt);
        expect.verifySteps(["fallback"]);
    });
}

for (const withSource of [true, false]) {
    const mode = withSource ? "with" : "without";
    test(`A hit does not delay expiry ${mode} a source hook`, async () => {
        const fixture = makeCache();
        const stored = await seedDisk(fixture);
        const savedAt = fixture.cache.ramCache.read(TABLE, KEY).savedAt;
        const observer = observe();
        const network = holdNetwork();
        const settings = {
            type: "disk",
            maxAge: MAX_AGE * 2,
            callback: observer.settings.callback,
        };
        if (withSource) {
            settings.onSource = observer.settings.onSource;
        }
        await advanceTime(stored.expires - Date.now() - 1);
        expect(await fixture.read(network.fallback, settings)).toEqual(SAVED);
        expectTimes(fixture.cache.ramCache.read(TABLE, KEY), stored.timestamp, savedAt);
        expect(await fixture.readRecord()).toEqual(stored);
        const hitSources = withSource ? [{ source: "ram", savedAt }] : [];
        expect(observer.sources).toEqual(hitSources);
        expect(observer.updates).toEqual([]);
        expect.verifySteps([]);

        await advanceTime(2);
        const startedAt = Date.now();
        const delivered = [];
        const delivery = fixture
            .read(network.fallback, settings)
            .then((value) => delivered.push(value));
        await tick();
        expect(delivered).toEqual([]);
        expect(observer.sources).toEqual(hitSources);
        expect(observer.updates).toEqual([]);
        const written = fixture.waitForWrite();
        await advanceTime(50);
        const refreshAt = Date.now();
        network.resolve(UPDATED);
        await delivery;
        await written;
        expect(delivered).toEqual([UPDATED]);
        expect(observer.sources).toEqual(
            withSource ? [...hitSources, { source: "network", savedAt: refreshAt }] : []
        );
        expect(observer.updates).toEqual([[UPDATED, false]]);
        expectDiskTimes(await fixture.readRecord(), startedAt, refreshAt, settings.maxAge);
        expectTimes(fixture.cache.ramCache.read(TABLE, KEY), startedAt, refreshAt, settings.maxAge);
        expect.verifySteps(["fallback"]);
    });
}
