import { after, advanceTime, describe, expect, freezeTime, test, tick } from "@odoo/hoot";
import { patchWithCleanup } from "@web/../tests/web_test_helpers";
import { ConnectionLostError } from "@web/core/network/rpc";
import { RPCCache } from "@web/core/network/rpc_cache";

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

function expectTimes(record, savedAt, maxAge = MAX_AGE) {
    expect(record.timestamp).toBe(savedAt);
    expect(record.expires).toBe(savedAt + maxAge);
}

async function seedDisk(fixture, value = SAVED) {
    const savedAt = Date.now();
    const reply = Promise.withResolvers();
    const written = fixture.waitForWrite();
    const delivery = fixture.read(() => reply.promise, { type: "disk", maxAge: MAX_AGE });
    await advanceTime(25);
    reply.resolve(value);
    expect(await delivery).toEqual(value);
    await written;
    const record = await fixture.readRecord();
    expectTimes(record, savedAt);
    expectTimes(fixture.cache.ramCache.read(TABLE, KEY), savedAt);
    return record;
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
    const refreshAt = Date.now();
    expect(await read(network.fallback, { ...refresh.settings, update: "always" })).toEqual(SAVED);
    expect(refresh.sources).toEqual([{ source: "ram", savedAt }]);
    expect(refresh.updates).toEqual([]);
    await advanceTime(50);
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
    const refreshAt = Date.now();
    const first = fixture.read(network.fallback, { type: "disk", callback: legacy.settings.callback });
    const second = fixture.read(network.fallback, { type: "disk", ...early.settings });
    expect(await disk.captured).toEqual(stored);
    expect(early.sources).toEqual([]);
    disk.release();
    expect(await first).toEqual(SAVED);
    expect(await second).toEqual(SAVED);
    expect(await fixture.read(network.fallback, { type: "disk", ...late.settings })).toEqual(SAVED);

    const diskSource = { source: "disk", savedAt: stored.timestamp };
    const ramSource = { source: "ram", savedAt: stored.timestamp };
    expect(early.sources).toEqual([diskSource]);
    expect(late.sources).toEqual([ramSource]);
    for (const { updates } of [legacy, early, late]) {
        expect(updates).toEqual([]);
    }
    const written = fixture.waitForWrite();
    await advanceTime(50);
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
    const diskSource = { source: "disk", savedAt: stored.timestamp };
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
    expect(retained.sources).toEqual([{ source: "ram", savedAt: stored.timestamp }]);
    expect(retained.updates).toEqual([]);
    expect.verifySteps(["fallback"]);
});

test("A pipeline can handle a disconnected refresh without hiding cache misses", async () => {
    const fixture = makeCache();
    const stored = await seedDisk(fixture);
    fixture.cache.ramCache.invalidate();
    const network = holdNetwork();
    const observer = observe();
    const settings = { type: "disk", ...observer.settings, ignoreOfflineRefreshError: true };
    expect(await fixture.read(network.fallback, settings)).toEqual(SAVED);

    const error = new ConnectionLostError("/test/provenance");
    network.reject(error);
    await tick();
    expect(observer.sources).toEqual([{ source: "disk", savedAt: stored.timestamp }]);
    expect(observer.updates).toEqual([]);
    expect(await fixture.readRecord()).toEqual(stored);
    const miss = fixture.read(() => Promise.reject(error), { ...settings, noCache: true });
    expect(await miss.catch((cause) => cause)).toBe(error);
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
    const refreshAt = Date.now();
    const delivery = fixture.read(network.fallback, { type: "disk", ...observer.settings });
    expect(await decryption.captured).toBe(false);
    decryption.release();
    expect(await delivery).toBe(false);
    const written = fixture.waitForWrite();
    network.resolve(true);
    await written;

    expect(observer.sources).toEqual([
        { source: "disk", savedAt: stored.timestamp },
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
            const refreshAt = Date.now();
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
            expectTimes(await fixture.readRecord(), refreshAt);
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
        const refreshAt = Date.now();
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
        network.resolve(result);
        await written;
        expect(first.updates).toEqual([[result, hasChanged]]);
        expect(second.updates).toEqual([[result, hasChanged]]);
        expect(first.updates[0][0].lead).not.toBe(second.updates[0][0].lead);
        expect(first.updates[0][0].lead).not.toBe(result.lead);
        expectTimes(await fixture.readRecord(), refreshAt);
        expectTimes(fixture.cache.ramCache.read(TABLE, KEY), refreshAt);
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
        expectTimes(fixture.cache.ramCache.read(TABLE, KEY), stored.timestamp);
        expect(await fixture.readRecord()).toEqual(stored);
        const hitSources = withSource ? [{ source: "ram", savedAt: stored.timestamp }] : [];
        expect(observer.sources).toEqual(hitSources);
        expect(observer.updates).toEqual([]);
        expect.verifySteps([]);

        await advanceTime(2);
        const refreshAt = Date.now();
        const delivered = [];
        const delivery = fixture.read(network.fallback, settings).then((value) => delivered.push(value));
        await tick();
        expect(delivered).toEqual([]);
        expect(observer.sources).toEqual(hitSources);
        expect(observer.updates).toEqual([]);
        const written = fixture.waitForWrite();
        await advanceTime(50);
        network.resolve(UPDATED);
        await delivery;
        await written;
        expect(delivered).toEqual([UPDATED]);
        expect(observer.sources).toEqual(
            withSource ? [...hitSources, { source: "network", savedAt: refreshAt }] : []
        );
        expect(observer.updates).toEqual([[UPDATED, false]]);
        expectTimes(await fixture.readRecord(), refreshAt, settings.maxAge);
        expectTimes(fixture.cache.ramCache.read(TABLE, KEY), refreshAt, settings.maxAge);
        expect.verifySteps(["fallback"]);
    });
}
