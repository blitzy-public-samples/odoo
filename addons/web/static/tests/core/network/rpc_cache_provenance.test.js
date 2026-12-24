import { after, advanceTime, describe, expect, freezeTime, globals, test, tick } from "@odoo/hoot";
import { mockFetch } from "@odoo/hoot-mock";
import { patchWithCleanup } from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { CRYPTO_ALGO } from "@web/core/crypto";
import { ConnectionLostError, RPCError, rpc, rpcBus } from "@web/core/network/rpc";
import { readCachedRPC, RPCCache, setRPCCache } from "@web/core/network/rpc_cache";
import {
    getOfflineJournal,
    getReadKey,
    readRPCDiskEntries,
    registerOnlineOwner,
} from "@web/core/offline/offline_scope";
import { _OriginalIndexedDB as IndexedDB } from "@web/core/utils/indexed_db";
import { session } from "@web/session";

describe.current.tags("headless");

const TABLE = "provenance";
const KEY = "lead";
const MAX_AGE = 1000;
const SAVED = { lead: { id: 1, name: "Saved" } };
const UPDATED = { lead: { id: 1, name: "Updated" } };

function makeCache() {
    freezeTime();
    const cache = new RPCCache("rpc-cache-provenance", 1, "00".repeat(32));
    const db = cache.indexedDB;
    const readRecord = db.read.bind(db, TABLE, KEY);
    const writes = [];
    let nextWrite = Promise.withResolvers();
    patchWithCleanup(db, {
        async write(table, key, record) {
            await super.write(table, key, record);
            writes.push(record);
            nextWrite.resolve();
            nextWrite = Promise.withResolvers();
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

function holdResult(target, method) {
    const captured = Promise.withResolvers();
    const gate = Promise.withResolvers();
    patchWithCleanup(target, {
        async [method](...args) {
            const result = await super[method](...args);
            captured.resolve(result);
            await gate.promise;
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

async function seedDisk(fixture, value = SAVED) {
    const startedAt = Date.now();
    const reply = Promise.withResolvers();
    const written = fixture.waitForWrite();
    const delivery = fixture.read(() => reply.promise, { type: "disk", maxAge: MAX_AGE });
    await advanceTime(25);
    const savedAt = Date.now();
    reply.resolve(value);
    expect(await delivery).toEqual(value);
    await written;
    const record = await fixture.readRecord();
    expectTimes(record, startedAt, savedAt);
    expectTimes(fixture.cache.ramCache.read(TABLE, KEY), startedAt, savedAt);
    return record;
}

test("Cache-only RPC lookup shares disk entries and invalidation without sending requests", async () => {
    const { cache, waitForWrite } = makeCache();
    setRPCCache(cache);
    after(() => setRPCCache(null));
    const url = "/web/action/load";
    const params = { action_id: "crm", context: { allowed_company_ids: [1, 2] } };
    mockFetch(() => {
        expect.step("network");
        return { result: SAVED };
    });
    expect(await readCachedRPC(url, params)).toBe(undefined);
    expect.verifySteps([]);
    const written = waitForWrite();
    const observer = observe();
    const settings = { cache: { type: "disk", maxAge: MAX_AGE } };
    expect(await rpc(url, params, { cache: { ...settings.cache, ...observer.settings } })).toEqual(SAVED);
    await written;
    const savedSource = observe();
    expect(await readCachedRPC(url, params, savedSource.settings.onSource)).toEqual(SAVED);
    expect(observer.sources).toEqual([{ source: "network", savedAt: Date.now() }]);
    expect(savedSource.sources).toEqual([{ source: "disk", savedAt: observer.sources[0].savedAt }]);
    expect(await readCachedRPC(url, { ...params, action_id: 123 })).toBe(undefined);
    expect(await readCachedRPC(url, { ...params, context: { allowed_company_ids: [2, 1] } })).toBe(undefined);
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

test("Readers joining a disk refresh before and after delivery get their own sources", async () => {
    const fixture = makeCache();
    const stored = await seedDisk(fixture);
    fixture.cache.ramCache.invalidate();
    const disk = holdResult(fixture.cache.indexedDB, "read");
    const network = holdNetwork();
    const [legacy, early, late] = [observe(), observe(), observe()];
    await advanceTime(50);
    const first = fixture.read(network.fallback, { type: "disk", callback: legacy.settings.callback });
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
    expect(await fixture.read(network.fallback, { type: "disk", ...observer.settings })).toEqual(SAVED);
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

for (const connectionLost of [true, false]) {
    test(`An opted-in disk hit ${connectionLost ? "keeps a failed refresh quiet on connection loss" : "still reports a server error"}`, async () => {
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
    const { data, expires, timestamp } = await seedDisk(fixture);
    const legacy = { data, expires, timestamp };
    await fixture.cache.indexedDB.write(TABLE, KEY, legacy);
    fixture.cache.ramCache.invalidate();
    const network = holdNetwork();
    const observer = observe();
    const settings = { type: "disk", ...observer.settings };
    expect(await fixture.read(network.fallback, settings)).toEqual(SAVED);
    expect(observer.sources).toEqual([{ source: "disk", savedAt: timestamp }]);
    expect(observer.updates).toEqual([]);
    expect(await fixture.readRecord()).toEqual(legacy);

    const error = new ConnectionLostError("/test/provenance");
    const miss = fixture.read(() => Promise.reject(error), {
        ...settings, noCache: true, ignoreConnectionLostOnHit: true,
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
        onDiskRead: (entry) => { reference = entry; },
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
    expect(await readRPCDiskEntries([reference], `${version}-other`, readKey)).toBe(undefined);
    expect(await readRPCDiskEntries([reference], version, readKey)).toEqual([SAVED]);
    expectTimes(await cache.indexedDB.read(TABLE, KEY), startedAt, savedAt);

    const offlineCache = RPCCache.forOfflineBoot("rpc", version, readKey);
    offlineCache.indexedDB = new IndexedDB("rpc", version + CRYPTO_ALGO);
    const offline = observe();
    expect(
        await offlineCache.readDiskOnly(TABLE, KEY, { type: "disk", onSource: offline.settings.onSource })
    ).toEqual(SAVED);
    expect(offline.sources).toEqual([{ source: "disk", savedAt }]);

    await cache.indexedDB.delete(TABLE, KEY);
    expect(await readRPCDiskEntries([reference], version, readKey)).toBe(undefined);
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
            const settings = { type: "disk", maxAge: MAX_AGE, callback: observer.settings.callback };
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
            expectTimes(await fixture.readRecord(), startedAt, refreshAt);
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
            fixture.read(network.fallback, { type: "disk", maxAge: MAX_AGE, callback: settings.callback });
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
        expectTimes(await fixture.readRecord(), startedAt, refreshAt);
        expectTimes(fixture.cache.ramCache.read(TABLE, KEY), startedAt, refreshAt);
        expect.verifySteps(["fallback"]);
    });
}

for (const withSource of [true, false]) {
    const mode = withSource ? "with" : "without";
    test(`A hit does not delay expiry ${mode} a source hook`, async () => {
        const fixture = makeCache();
        const stored = await seedDisk(fixture);
        const observer = observe();
        const network = holdNetwork();
        const settings = { type: "disk", maxAge: MAX_AGE * 2, callback: observer.settings.callback };
        if (withSource) {
            settings.onSource = observer.settings.onSource;
        }
        await advanceTime(stored.expires - Date.now() - 1);
        expect(await fixture.read(network.fallback, settings)).toEqual(SAVED);
        expectTimes(fixture.cache.ramCache.read(TABLE, KEY), stored.timestamp, stored.savedAt);
        expect(await fixture.readRecord()).toEqual(stored);
        const hitSources = withSource ? [{ source: "ram", savedAt: stored.savedAt }] : [];
        expect(observer.sources).toEqual(hitSources);
        expect(observer.updates).toEqual([]);
        expect.verifySteps([]);

        await advanceTime(2);
        const startedAt = Date.now();
        const delivered = [];
        const delivery = fixture.read(network.fallback, settings).then((value) => delivered.push(value));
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
        expectTimes(await fixture.readRecord(), startedAt, refreshAt, settings.maxAge);
        expectTimes(fixture.cache.ramCache.read(TABLE, KEY), startedAt, refreshAt, settings.maxAge);
        expect.verifySteps(["fallback"]);
    });
}
