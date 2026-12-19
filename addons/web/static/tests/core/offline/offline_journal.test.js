import { after, expect, freezeTime, globals, mockDate, test } from "@odoo/hoot";
import { CRYPTO_ALGO, Crypto, unwrapQueueKey, wrapQueueKey } from "@web/core/crypto";
import { rpc, rpcBus } from "@web/core/network/rpc";
import { RPCCache } from "@web/core/network/rpc_cache";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
import { _OriginalIndexedDB as RealIndexedDB } from "@web/core/utils/indexed_db";
import { patchWithCleanup } from "@web/../tests/web_test_helpers";

const DATABASE = "offline_queue";
const WRAP_SECRET = "42".repeat(32);
const OWNER = { db: "journal_test", uid: 7 };
const OTHER_OWNER = { ...OWNER, uid: 8 };
const makeCodec = (key) => new Crypto(key);
const rewriteDependency = (value, placeholder, id) => ({
    ...value,
    target: value.target === placeholder ? id : value.target,
});
const intakeOptions = { assured: true, rewriteDependency };

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
    });
}

async function readRows(db, store) {
    const transaction = db.transaction(store);
    const [rows] = await Promise.all([
        requestResult(transaction.objectStore(store).getAll()),
        transactionDone(transaction),
    ]);
    return rows;
}

function makeFixture() {
    const nativeCrypto = Object.getOwnPropertyDescriptor(globals, "crypto").get.call(window);
    const name = `hoot-journal-${nativeCrypto.randomUUID()}`;
    const factory = window.indexedDB;
    const nativeOpen = factory.open.bind(factory);
    const journals = new Set();
    const connections = new Set();
    const controls = {};
    patchWithCleanup(window, {
        get crypto() {
            return nativeCrypto;
        },
    });
    patchWithCleanup(factory, {
        open(requestedName, ...args) {
            if (requestedName !== DATABASE) {
                return nativeOpen(requestedName, ...args);
            }
            const request = nativeOpen(name, ...args);
            const afterUpgrade = controls.afterUpgrade;
            if (afterUpgrade) {
                // Attach after the journal's upgrade handler so the fault follows its schema writes.
                queueMicrotask(() => request.addEventListener("upgradeneeded", afterUpgrade));
            }
            return request;
        },
    });
    after(async () => {
        for (const journal of journals) {
            journal.close();
        }
        for (const db of connections) {
            db.close();
        }
        const deletion = factory.deleteDatabase(name);
        deletion.onblocked = () => expect.step("journal deletion blocked");
        await requestResult(deletion);
    });
    return {
        name,
        controls,
        async open(options) {
            const journal = await openOfflineJournal({ makeCodec, ...options });
            journals.add(journal);
            return journal;
        },
        async openNative(version, upgrade) {
            const request = nativeOpen(name, version);
            request.onupgradeneeded = upgrade;
            const db = await requestResult(request);
            connections.add(db);
            db.onversionchange = () => db.close();
            return db;
        },
    };
}

async function activate(journal, identity = OWNER) {
    const { owner } = await journal.activateOwner(identity);
    const original = await crypto.subtle.generateKey({ name: CRYPTO_ALGO, length: 256 }, true, [
        "encrypt",
        "decrypt",
    ]);
    const wrappedKey = await wrapQueueKey(original, WRAP_SECRET);
    const queueKey = await unwrapQueueKey(wrappedKey, WRAP_SECRET);
    const { revision } = await journal.getKeys(owner);
    expect(await journal.updateKeys(owner, { queueKey, wrappedKey }, revision)).toBe(true);
    return owner;
}

function add(journal, owner, value, options) {
    return journal.intake(owner, { value, ...options }, intakeOptions);
}

test("Journal accepts an entry only after the strict transaction commits", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const observer = await fixture.open();
    const owner = await activate(journal);

    patchWithCleanup(IDBDatabase.prototype, {
        transaction(stores, mode) {
            const tx = super.transaction(...arguments);
            if (this.name === fixture.name && mode === "readwrite") {
                expect(tx.durability).toBe("strict");
                tx.addEventListener("complete", () => expect.step("committed"));
            }
            return tx;
        },
    });
    patchWithCleanup(IDBObjectStore.prototype, {
        put(...args) {
            const request = super.put(...args);
            if (this.transaction.db.name === fixture.name && this.name === "counters") {
                request.addEventListener("success", () => {
                    expect.verifySteps([]);
                    expect.step("counter written");
                });
            }
            return request;
        },
    });

    const value = { name: "Opportunity on the road" };
    const accepted = add(journal, owner, value).then((entry) => {
        expect.step("accepted for dispatch");
        return entry;
    });
    const independentlyRead = observer.list(owner);
    const { hadBacklog, ...entry } = await accepted;
    expect(await independentlyRead).toEqual([entry]);
    expect(entry.seq).toBe(1);
    expect(hadBacklog).toBe(false);
    expect.verifySteps(["counter written", "committed", "accepted for dispatch"]);
});

for (const [label, expectedError] of [
    ["ignored durability option", "durability"],
    ["aborted counter write", "aborted"],
    ["invalid counter write", "DataError"],
    ["quota error during counter write", "QuotaExceededError"],
]) {
    test(`Journal intake leaves no entry or sequence after: ${label}`, async () => {
        const fixture = makeFixture();
        const journal = await fixture.open();
        const owner = await activate(journal);
        let inject = true;
        const transactions = [];
        patchWithCleanup(IDBDatabase.prototype, {
            transaction(stores, mode, options) {
                if (
                    inject &&
                    label === "ignored durability option" &&
                    this.name === fixture.name &&
                    options?.durability === "strict"
                ) {
                    const tx = super.transaction(stores, mode);
                    transactions.push(tx.durability);
                    return tx;
                }
                return super.transaction(...arguments);
            },
        });
        patchWithCleanup(IDBObjectStore.prototype, {
            put(value, key) {
                if (
                    !inject ||
                    this.transaction.db.name !== fixture.name ||
                    this.name !== "counters"
                ) {
                    return super.put(...arguments);
                }
                if (expectedError === "DataError") {
                    return super.put(value);
                }
                if (expectedError === "QuotaExceededError") {
                    throw new DOMException("Journal quota reached", "QuotaExceededError");
                }
                const request = super.put(value, key);
                request.addEventListener("success", () => this.transaction.abort());
                return request;
            },
        });

        const result = await add(journal, owner, { name: "Not dispatched" }).then(
            () => expect.step("accepted for dispatch"),
            (error) => (error.name === "OfflineJournalError" ? error.code : error.name)
        );
        expect(result).toBe(expectedError);
        expect.verifySteps([]);
        expect(transactions).toEqual(expectedError === "durability" ? ["default"] : []);
        inject = false;
        const observer = await fixture.open();
        expect(await observer.list(owner)).toEqual([]);
        expect(await observer.journalState(owner)).toBe(null);
        expect((await add(observer, owner, { name: "Next accepted change" })).seq).toBe(1);
    });
}

test("Journal orders overlapping intakes across connections and keeps each owner's sequence", async () => {
    const fixture = makeFixture();
    const first = await fixture.open();
    const second = await fixture.open();
    const owner = await activate(first);
    const [a, b, c] = await Promise.all([
        add(first, owner, { name: "First" }),
        add(second, owner, { name: "Second" }),
        add(first, owner, { name: "Third" }),
    ]);
    expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 3]);
    expect([a.journal, b.journal, c.journal]).toEqual([a.journal, a.journal, a.journal]);
    expect((await second.list(owner)).map(({ key }) => key)).toEqual([a.key, b.key, c.key]);

    const other = await activate(second, OTHER_OWNER);
    expect(await first.list(other)).toEqual([]);
    const separate = await add(second, other, { name: "Other user's change" });
    expect(separate.seq).toBe(1);
    expect(separate.journal).not.toBe(a.journal);
});

test("Ending an owner fences queued writes and preserves work for that user's next sign-in", async () => {
    const fixture = makeFixture();
    const first = await fixture.open();
    const second = await fixture.open();
    const owner = await activate(first);
    const entry = await add(first, owner, { name: "Still waiting" });
    const savedKeys = await first.getKeys(owner);
    await first.setBootReady(owner, "/odoo");
    expect(await second.isBootReady("/odoo", owner.epoch)).toBe(true);
    expect(await first.assertOwner(owner)).toBe(true);

    const ending = second.endOwner(owner.epoch);
    const writing = add(first, owner, { name: "Stale tab" });
    const changingKeys = first.updateKeys(
        owner,
        { queueKey: savedKeys.queueKey },
        savedKeys.revision
    );
    await Promise.all([
        expect(writing).rejects.toThrow("owner_changed"),
        expect(changingKeys).rejects.toThrow("owner_changed"),
    ]);
    expect(await ending).toBe(true);
    expect(await first.getActiveOwner()).toBe(null);
    expect(await second.isBootReady("/odoo", owner.epoch)).toBe(false);
    await expect(first.list(owner)).rejects.toThrow("owner_changed");
    first.close();
    second.close();

    const reopened = await fixture.open();
    const { owner: returned } = await reopened.activateOwner(OWNER);
    expect(returned.epoch).not.toBe(owner.epoch);
    const recovery = await reopened.getKeys(returned);
    expect(recovery.queueKey).toBe(undefined);
    expect(recovery.wrappedKey).toEqual(savedKeys.wrappedKey);
    expect(await reopened.journalState(returned)).toEqual({
        journal: entry.journal,
        seq: 1,
        settled: 0,
    });
    const queueKey = await unwrapQueueKey(recovery.wrappedKey, WRAP_SECRET);
    expect(await reopened.updateKeys(returned, { queueKey }, recovery.revision)).toBe(true);
    expect(await reopened.updateKeys(returned, { queueKey: null }, recovery.revision)).toBe(
        false
    );
    const [pending] = await reopened.list(returned);
    expect([pending.key, pending.state, pending.value]).toEqual([
        entry.key,
        "pending",
        entry.value,
    ]);
    expect((await add(reopened, returned, { name: "After sign-in" })).seq).toBe(2);
});

for (const intakeFirst of [true, false]) {
    const order = intakeFirst ? "before" : "after";
    test(`A dependent queued ${order} create retirement uses the created id`, async () => {
        const fixture = makeFixture();
        const journal = await fixture.open();
        const otherTab = await fixture.open();
        const owner = await activate(journal);
        const create = await add(
            journal,
            owner,
            { name: "New opportunity" },
            { creates: true }
        );
        const move = () =>
            add(
                otherTab,
                owner,
                { target: create.key, stage: 5 },
                {
                    dependency: create.key,
                }
            );
        const retire = () =>
            journal.settle(
                owner,
                create.key,
                { state: "retired", resId: 71 },
                { rewriteDependency }
            );
        const [dependent, retired] = await (intakeFirst
            ? Promise.all([move(), retire()])
            : Promise.all([retire(), move()]).then(([retired, dependent]) => [
                  dependent,
                  retired,
              ]));

        expect(retired).toBe(true);
        expect(dependent.dependency).toBe(intakeFirst ? create.key : undefined);
        const next = await otherTab.next(owner);
        expect(next.key).toBe(dependent.key);
        expect(next.seq).toBe(2);
        expect(next.value).toEqual({ target: 71, stage: 5 });
        expect(next.dependency).toBe(undefined);
        expect((await otherTab.list(owner)).map(({ key }) => key)).toEqual([dependent.key]);
        expect((await journal.journalState(owner)).settled).toBe(1);
    });
}

test("An interrupted create retirement rolls back its mapping, rewrite and removal", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const observer = await fixture.open();
    const owner = await activate(journal);
    const create = await add(journal, owner, { name: "New opportunity" }, { creates: true });
    const dependent = await add(
        journal,
        owner,
        { target: create.key },
        { dependency: create.key }
    );
    let interrupt = true;
    patchWithCleanup(IDBObjectStore.prototype, {
        put(...args) {
            const request = super.put(...args);
            if (
                interrupt &&
                this.transaction.db.name === fixture.name &&
                this.name === "counters"
            ) {
                request.addEventListener("success", () => this.transaction.abort());
            }
            return request;
        },
    });
    const retire = () =>
        journal.settle(
            owner,
            create.key,
            { state: "retired", resId: 71 },
            { rewriteDependency }
        );
    await expect(retire()).rejects.toThrow("aborted");
    const [parentAfter, childAfter] = await observer.list(owner);
    expect([parentAfter.key, childAfter.key]).toEqual([create.key, dependent.key]);
    expect(childAfter.dependency).toBe(create.key);
    expect(childAfter.value).toEqual({ target: create.key });
    const db = await fixture.openNative();
    expect(await readRows(db, "placeholders")).toEqual([]);
    expect((await observer.journalState(owner)).settled).toBe(0);

    interrupt = false;
    expect(await retire()).toBe(true);
    expect((await observer.next(owner)).value).toEqual({ target: 71 });
});

test("A withheld create id rejects both waiting and later dependents", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const owner = await activate(journal);
    const create = await add(journal, owner, { name: "New opportunity" }, { creates: true });
    const move = () => add(journal, owner, { target: create.key }, { dependency: create.key });
    await move();
    expect(await journal.settle(owner, create.key, { state: "retired", withheld: true })).toBe(
        true
    );
    await move();
    const entries = await journal.list(owner);
    expect(
        entries.map(({ seq, state, reason, dependency, value }) => ({
            seq,
            state,
            reason,
            dependency,
            value,
        }))
    ).toEqual(
        [2, 3].map((seq) => ({
            seq,
            state: "rejected",
            reason: "create_withheld",
            dependency: undefined,
            value: { target: create.key },
        }))
    );
    expect(await journal.next(owner)).toBe(null);
});

test("Discard keeps pending and paused work and never skips an unsettled sequence", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const owner = await activate(journal);
    const gap = await add(journal, owner, { name: "First change" });
    const create = await add(journal, owner, { name: "New opportunity" }, { creates: true });
    const move = (stage) =>
        add(
            journal,
            owner,
            { target: create.key, stage },
            {
                dependency: create.key,
            }
        );
    const dependent = await move(5);
    await move(6);
    const last = await add(journal, owner, { name: "Independent change" });

    expect(await journal.discard(owner, gap.key)).toBe(false);
    expect(await journal.settle(owner, gap.key, { state: "paused" })).toBe(true);
    expect(await journal.discard(owner, gap.key)).toBe(false);
    expect(await journal.settle(owner, create.key, { state: "rejected" })).toBe(true);
    expect((await journal.list(owner)).map(({ state }) => state)).toEqual([
        "paused",
        "rejected",
        "blocked",
        "blocked",
        "pending",
    ]);
    expect((await journal.next(owner)).key).toBe(last.key);
    expect(await journal.discard(owner, dependent.key)).toBe(true);
    expect(await journal.discard(owner, create.key)).toBe(true);
    expect((await journal.list(owner)).map(({ key }) => key)).toEqual([gap.key, last.key]);
    expect(await journal.settle(owner, last.key, { state: "retired" })).toBe(true);
    expect((await journal.journalState(owner)).settled).toBe(0);

    expect(await journal.resume(owner)).toBe(1);
    expect((await journal.next(owner)).key).toBe(gap.key);
    expect(await journal.settle(owner, gap.key, { state: "retired" })).toBe(true);
    expect((await journal.journalState(owner)).settled).toBe(last.seq);
});

test("CLEAR-CACHES and a read-cache version change leave the journal intact", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const owner = await activate(journal);
    const entry = await add(journal, owner, { name: "Pending after cache cleanup" });
    const cacheName = `${fixture.name}-rpc`;
    const disk = new RealIndexedDB(cacheName, "first registry");
    const cache = new RPCCache(cacheName, "first registry", WRAP_SECRET);
    cache.indexedDB = disk;
    rpc.setCache(cache);
    after(async () => {
        rpc.setCache(null);
        await disk.deleteDatabase();
    });

    await disk.write("leads", "seen", { id: 13 });
    expect(await disk.read("leads", "seen")).toEqual({ id: 13 });
    rpcBus.trigger("CLEAR-CACHES");
    expect(await disk.read("leads", "seen")).toBe(undefined);
    expect((await journal.next(owner)).key).toBe(entry.key);

    await disk.write("leads", "seen", { id: 24 });
    const updatedCache = new RealIndexedDB(cacheName, "next registry");
    expect(await updatedCache.read("leads", "seen")).toBe(undefined);
    const reopened = await fixture.open();
    const pending = await reopened.next(owner);
    expect([pending.key, pending.state, pending.value]).toEqual([
        entry.key,
        "pending",
        entry.value,
    ]);
});

test("Aborting the first journal upgrade leaves no partial schema and the next open retries", async () => {
    const fixture = makeFixture();
    fixture.controls.afterUpgrade = ({ target: request }) => {
        expect([...request.result.objectStoreNames]).toEqual([
            "counters",
            "keys",
            "placeholders",
            "queue",
            "scope",
            "trace",
        ]);
        request.transaction.abort();
        expect.step("upgrade aborted");
    };
    const error = await fixture.open().then(
        () => null,
        (error) => error.name
    );
    expect(error).toBe("AbortError");
    expect.verifySteps(["upgrade aborted"]);
    expect((await indexedDB.databases()).some(({ name }) => name === fixture.name)).toBe(false);

    delete fixture.controls.afterUpgrade;
    const journal = await fixture.open();
    const owner = await activate(journal);
    expect((await add(journal, owner, { name: "Saved after retry" })).seq).toBe(1);
});

test("An older connection stops on version change and cannot reopen the newer journal", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open({
        onVersionChange: ({ oldVersion, newVersion }) => expect.step([oldVersion, newVersion]),
    });
    const owner = await activate(journal);
    const entry = await add(journal, owner, { name: "Pending during upgrade" });
    const newer = await fixture.openNative(2, ({ target: request }) => {
        request.result.createObjectStore("new_format");
    });
    expect.verifySteps([[1, 2]]);
    expect(
        await add(journal, owner, {}).then(
            () => null,
            (error) => error.name
        )
    ).toBe("InvalidStateError");
    expect(
        await fixture.open().then(
            () => null,
            (error) => error.name
        )
    ).toBe("VersionError");
    expect(newer.version).toBe(2);
    expect(newer.objectStoreNames.contains("new_format")).toBe(true);
    expect((await readRows(newer, "queue")).map(({ key, state }) => [key, state])).toEqual([
        [entry.key, "pending"],
    ]);
});

function openWorkerProbe(name) {
    const script = new URL("/web/static/src/core/offline/offline_journal.js", document.baseURI);
    const source = new Blob(
        [
            `
        const open = indexedDB.open.bind(indexedDB);
        indexedDB.open = (name, ...args) => open(
            name === ${JSON.stringify(DATABASE)} ? ${JSON.stringify(name)} : name, ...args
        );
        importScripts(${JSON.stringify(script.href)});
        self.onmessage = async ({ data: epoch }) => self.postMessage({
            owner: await odooOfflineJournal.getActiveOwner(),
            ready: await odooOfflineJournal.isBootReady("/odoo", epoch),
        });
    `,
        ],
        { type: "text/javascript" }
    );
    const url = URL.createObjectURL(source);
    after(() => URL.revokeObjectURL(url));
    const worker = new globals.Worker(url);
    after(() => worker.terminate());
    return (epoch) =>
        new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) => resolve(data);
            worker.onerror = (event) => reject(new Error(event.message));
            worker.postMessage(epoch);
        });
}

test("The worker reads a complete journal and leaves absent, incomplete and newer formats alone", async () => {
    const fixture = makeFixture();
    const probe = openWorkerProbe(fixture.name);
    expect(await probe()).toEqual({ owner: null, ready: false });
    expect((await indexedDB.databases()).some(({ name }) => name === fixture.name)).toBe(false);

    const journal = await fixture.open();
    const owner = await activate(journal);
    await journal.setBootReady(owner, "/odoo");
    expect(await probe(owner.epoch)).toEqual({ owner, ready: true });

    const incomplete = makeFixture();
    const incompleteProbe = openWorkerProbe(incomplete.name);
    const partial = await incomplete.openNative(1, ({ target: request }) => {
        request.result.createObjectStore("scope");
    });
    expect(await incompleteProbe(owner.epoch)).toEqual({ owner: null, ready: false });
    expect([...partial.objectStoreNames]).toEqual(["scope"]);

    const newer = await fixture.openNative(2, ({ target: request }) => {
        request.result.createObjectStore("new_format");
    });
    expect(await probe(owner.epoch)).toEqual({ owner: null, ready: false });
    expect(newer.version).toBe(2);
    expect((await readRows(newer, "scope")).length).toBe(2);
});

test("Journal traces correlate attempts, keep live writers and mark interrupted ones", async () => {
    freezeTime();
    mockDate("2026-01-05 09:00:00", 0);
    const startedAt = Date.now();
    const nativeNavigator = Object.getOwnPropertyDescriptor(globals, "navigator").get.call(
        window
    );
    patchWithCleanup(navigator, {
        get locks() {
            return nativeNavigator.locks;
        },
    });
    const fixture = makeFixture();
    const first = await fixture.open();
    const second = await fixture.open();
    const owner = await activate(first);
    const entry = await add(first, owner, { name: "Do not put this lead in a trace" });
    const later = await add(first, owner, { name: "Later change" });
    expect(await first.startTrace(owner, later.key)).toBe(null);
    const attempt = await first.startTrace(owner, entry.key);
    const resend = await second.startTrace(owner, entry.key);
    expect(attempt.resend).toBe(false);
    expect(resend.resend).toBe(true);
    expect(attempt.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(attempt.span_id).toMatch(/^[0-9a-f]{16}$/);
    expect(resend.trace_id).not.toBe(attempt.trace_id);

    mockDate("2026-01-05 09:01:00", 0);
    const endedAt = Date.now();
    expect(
        await second.finishTrace(owner, resend.attempt, {
            outcome: "duplicate",
            acknowledged: true,
        })
    ).toBe(true);
    expect(await second.markInterrupted(owner)).toBe(0);
    const [live, completed] = await second.listTraces(owner);
    expect(live.attempt).toBe(attempt.attempt);
    expect(live.endedAt).toBe(undefined);
    expect(completed).toEqual({
        id: completed.id,
        db: owner.db,
        uid: owner.uid,
        epoch: owner.epoch,
        writer: completed.writer,
        key: entry.key,
        attempt: resend.attempt,
        trace_id: resend.trace_id,
        span_id: resend.span_id,
        startedAt,
        endedAt,
        outcome: "duplicate",
        acknowledged: true,
    });

    first.close();
    second.close();
    await navigator.locks.request(`offline-keyed-trace:${live.writer}`, () => {});
    const rebooted = await fixture.open();
    expect(await rebooted.markInterrupted(owner)).toBe(1);
    expect(await rebooted.finishTrace(owner, attempt.attempt, { outcome: "applied" })).toBe(
        false
    );
    expect(await rebooted.listTraces(owner)).toEqual([
        { ...live, endedAt, outcome: "interrupted", acknowledged: false },
        completed,
    ]);
    const pending = await rebooted.next(owner);
    expect([pending.key, pending.state, pending.attempted]).toEqual([
        entry.key,
        "pending",
        true,
    ]);
});

test("Intake prunes only the current owner's oldest trace records", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const other = await activate(journal, OTHER_OWNER);
    const otherEntry = await add(journal, other, { name: "Other user's change" });
    await journal.startTrace(other, otherEntry.key);
    const otherTraces = await journal.listTraces(other);
    const owner = await activate(journal);
    const first = await add(journal, owner, { name: "First change" });
    await journal.startTrace(owner, first.key);
    const [sample] = await journal.listTraces(owner);
    const db = await fixture.openNative();
    const tx = db.transaction("trace", "readwrite");
    const committed = transactionDone(tx);
    const trace = tx.objectStore("trace");
    const { id: firstId, ...metadata } = sample;
    for (let index = 0; index < 1001; index++) {
        trace.add({ ...metadata, attempt: `older-attempt-${index}` });
    }
    await committed;

    await add(journal, owner, { name: "Prune on intake" });
    const remaining = await journal.listTraces(owner);
    expect(remaining.length).toBe(1000);
    expect(remaining[0].id).toBe(firstId + 2);
    expect(remaining.at(-1).attempt).toBe("older-attempt-1000");
    await journal.activateOwner(OTHER_OWNER);
    expect(await journal.listTraces(other).catch((error) => error.code)).toBe("owner_changed");
    const current = await journal.getActiveOwner();
    expect(await journal.listTraces(current)).toEqual(otherTraces);
});
