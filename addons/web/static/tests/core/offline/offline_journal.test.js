import {
    after,
    animationFrame,
    expect,
    freezeTime,
    globals,
    mockDate,
    mockLocation,
    test,
} from "@odoo/hoot";
import { CRYPTO_ALGO, Crypto, unwrapQueueKey, wrapQueueKey } from "@web/core/crypto";
import { rpc, rpcBus } from "@web/core/network/rpc";
import { RPCCache } from "@web/core/network/rpc_cache";
import { openOfflineJournal, randomUUID } from "@web/core/offline/offline_journal";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    getBoundOfflineOwner,
    getOfflineJournal,
    registerOnlineOwner,
    registerPurge,
} from "@web/core/offline/offline_scope";
import { Registry } from "@web/core/registry";
import { _OriginalIndexedDB as RealIndexedDB } from "@web/core/utils/indexed_db";
import {
    contains,
    getService,
    mountWithCleanup,
    patchWithCleanup,
} from "@web/../tests/web_test_helpers";

const DATABASE = "offline_queue";
const DATABASE_VERSION = 3;
const WRAP_SECRET = "42".repeat(32);
const OWNER = { db: "journal_test", uid: 7 };
const OTHER_OWNER = { ...OWNER, uid: 8 };
const makeCodec = (key) => new Crypto(key);
const rewriteDependency = (value, placeholder, id) => ({
    ...value,
    target: value.target === placeholder ? id : value.target,
});
const intakeOptions = { assured: true, rewriteDependency };

test("The page journal produces a UUID v4 without native randomUUID", () => {
    patchWithCleanup(crypto, {
        randomUUID: undefined,
        getRandomValues(bytes) {
            return bytes.fill(0xff);
        },
    });
    expect(randomUUID()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
});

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
            const request =
                controls.openVersion === undefined
                    ? nativeOpen(name, ...args)
                    : nativeOpen(name, controls.openVersion);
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

test("A rejected journal open leaves nothing to send and a reopen accepts the first entry", async () => {
    const fixture = makeFixture();
    const observer = await fixture.open();
    const owner = await activate(observer);
    const submit = async (value) => {
        const journal = await fixture.open();
        const entry = await add(journal, owner, value);
        expect.step("accepted for dispatch");
        return entry;
    };

    fixture.controls.openVersion = 1;
    expect(await submit({ name: "Not dispatched" }).catch((error) => error.name)).toBe(
        "VersionError"
    );
    expect.verifySteps([]);
    expect(await observer.list(owner)).toEqual([]);
    expect(await observer.journalState(owner)).toBe(null);
    expect(await observer.next(owner)).toBe(null);

    delete fixture.controls.openVersion;
    const value = { name: "Saved after reopen" };
    const first = await submit(value);
    expect.verifySteps(["accepted for dispatch"]);
    expect(first.seq).toBe(1);
    expect(await observer.next(owner)).toMatchObject({ key: first.key, value });
});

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
    expect(await reopened.updateKeys(returned, { queueKey: null }, recovery.revision)).toBe(false);
    const [pending] = await reopened.list(returned);
    expect([pending.key, pending.state, pending.value]).toEqual([
        entry.key,
        "pending",
        entry.value,
    ]);
    expect((await add(reopened, returned, { name: "After sign-in" })).seq).toBe(2);
});

test("Expiry pauses the owner journal and only the returning owner can resume in order", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const owner = await activate(journal);
    const readiness = { ready: true, registryHash: "current" };
    await journal.setIntakeReadiness(owner, [3, 8], "current", {
        ...readiness,
        lost_action_id: 42,
        wrap_key: WRAP_SECRET,
    });
    expect(await journal.getIntakeReadiness(owner, [3, 8], "current")).toEqual(readiness);
    expect(await journal.getIntakeReadiness(owner, [8, 3], "current")).toBe(undefined);
    expect(await journal.getIntakeReadiness(owner, [3, 8], "different")).toBe(undefined);
    const intake = (name, registryHash, companyIds) =>
        journal.intake(
            owner,
            { value: { name } },
            {
                ...intakeOptions,
                intakeScope: { registryHash, companyIds },
            }
        );
    await expect(intake("Wrong registry", "different", [3, 8])).rejects.toThrow("not_ready");
    await expect(intake("Wrong company order", "current", [8, 3])).rejects.toThrow("not_ready");
    await intake("First", "current", [3, 8]);
    await intake("Second", "current", [3, 8]);

    expect(await journal.endOwner(owner.epoch, "signed_out")).toBe(true);
    expect(await journal.getOwnerEndNotice(owner.epoch)).toBe(true);
    const raw = await fixture.openNative();
    expect((await readRows(raw, "queue")).map(({ state, reason }) => [state, reason])).toEqual([
        ["paused", "session_expired"],
        ["paused", "session_expired"],
    ]);
    await expect(journal.getKeys(owner)).rejects.toThrow("owner_changed");
    await expect(journal.getIntakeReadiness(owner, [3, 8], "current")).rejects.toThrow(
        "owner_changed"
    );

    const other = await activate(journal, OTHER_OWNER);
    expect(await journal.list(other)).toEqual([]);
    expect(await journal.resume(other)).toBe(0);
    expect((await add(journal, other, { name: "Independent" })).seq).toBe(1);
    const { owner: returned } = await journal.activateOwner(OWNER);
    expect(await journal.getIntakeReadiness(returned, [3, 8], "current")).toBe(undefined);
    const { queueKey, wrappedKey, revision } = await journal.getKeys(returned);
    expect(queueKey).toBe(undefined);
    expect(
        await journal.updateKeys(
            returned,
            { queueKey: await unwrapQueueKey(wrappedKey, WRAP_SECRET) },
            revision
        )
    ).toBe(true);
    expect(await journal.resume(returned)).toBe(2);
    expect(
        (await journal.list(returned)).map(({ seq, state, value }) => [seq, state, value.name])
    ).toEqual([
        [1, "pending", "First"],
        [2, "pending", "Second"],
    ]);
});

for (const intakeFirst of [true, false]) {
    const order = intakeFirst ? "before" : "after";
    test(`A dependent queued ${order} create retirement uses the created id`, async () => {
        const fixture = makeFixture();
        const journal = await fixture.open();
        const otherTab = await fixture.open();
        const owner = await activate(journal);
        const create = await add(journal, owner, { name: "New opportunity" }, { creates: true });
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
            : Promise.all([retire(), move()]).then(([retired, dependent]) => [dependent, retired]));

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

test("A drained journal keeps the active key and mappings for the next protected intake", async () => {
    const fixture = makeFixture();
    const { loader } = odoo;
    const journalModule = "@web/core/offline/offline_journal";
    const overrides = {
        [journalModule]: { ...loader.require(journalModule), openOfflineJournal: fixture.open },
        "@web/core/network/rpc": { rpcBus: new EventTarget() },
        "@web/core/registry": { registry: new Registry() },
        "@web/core/user": { user: { userId: OWNER.uid, isInternalUser: true } },
        "@web/session": { session: { db: OWNER.db, registry_hash: "current" } },
    };
    const scope = loader.factories
        .get("@web/core/offline/offline_scope")
        .fn((dependency) => overrides[dependency] ?? loader.require(dependency));
    after(scope.retainOfflineMenuScope());
    const journal = await scope.getOfflineJournal();
    const otherTab = await fixture.open();
    const owner = await scope.registerOnlineOwner();
    expect(await scope.getQueueKey()).toBe(null);
    expect((await scope.prepareQueueKey(WRAP_SECRET)).extractable).toBe(false);
    const { wrappedKey } = await journal.getKeys(owner);
    expect((await otherTab.getKeys(owner)).usableQueueKey).toBeInstanceOf(CryptoKey);
    const intakeScope = { companyIds: [1], registryHash: "current" };
    await journal.setIntakeReadiness(owner, intakeScope.companyIds, intakeScope.registryHash, {
        ready: true,
    });
    const create = await journal.intake(
        owner,
        { value: { name: "New opportunity" }, creates: true },
        {
            ...intakeOptions,
            intakeScope,
        }
    );
    const move = (active, scope) =>
        otherTab.intake(
            active,
            {
                value: { target: create.key },
                dependency: create.key,
            },
            { ...intakeOptions, intakeScope: scope }
        );
    await journal.settle(owner, create.key, { state: "retired", resId: 71 }, { rewriteDependency });
    expect(await journal.clearIfEmpty(owner)).toBe(true);
    expect(await otherTab.clearIfEmpty(owner)).toBe(true);
    expect(await journal.hasBacklog(owner)).toBe(false);
    const idle = await journal.getKeys(owner);
    expect(idle.queueKey).toBeInstanceOf(CryptoKey);
    expect(idle).toMatchObject({ wrappedKey: undefined, recoveryKey: undefined });
    expect((await scope.getQueueKey()).extractable).toBe(false);
    expect((await scope.prepareQueueKey(WRAP_SECRET, { create: false })).extractable).toBe(false);
    const freshTab = await fixture.open();
    expect((await freshTab.getKeys(owner)).usableQueueKey).toBe(null);
    await expect(add(freshTab, owner, { name: "No authenticated preparation" })).rejects.toThrow(
        "intake_key_unavailable"
    );
    await expect(add(otherTab, owner, null)).rejects.toThrow("invalid_entry");
    expect(await journal.getKeys(owner)).toMatchObject({
        revision: idle.revision,
        wrappedKey: undefined,
    });
    const db = await fixture.openNative();
    expect(
        (await readRows(db, "scope")).filter((row) => row.wrappedKey instanceof ArrayBuffer)
    ).toEqual([]);
    const [mapping] = await readRows(db, "placeholders");
    expect(mapping.ciphertext).toBeInstanceOf(ArrayBuffer);

    const moved = await move(owner, intakeScope);
    expect([moved.seq, moved.dependency, moved.value.target]).toEqual([2, undefined, 71]);
    expect(
        (await readRows(db, "scope")).filter((row) => row.wrappedKey instanceof ArrayBuffer)
    ).toEqual([wrappedKey]);
    expect(await journal.updateKeys(owner, { queueKey: null }, idle.revision)).toBe(false);
    expect(await journal.clearIfEmpty(owner)).toBe(false);
    expect(await journal.endOwner(owner.epoch)).toBe(true);
    const { owner: other } = await journal.activateOwner(OTHER_OWNER);
    await expect(journal.getKeys(owner)).rejects.toThrow("owner_changed");
    expect(await journal.getKeys(other)).toMatchObject({
        wrappedKey: undefined,
        usableQueueKey: null,
    });
    await expect(add(otherTab, other, { name: "Wrong owner" })).rejects.toThrow(
        "intake_key_unavailable"
    );
    expect(await journal.list(other)).toEqual([]);

    const { owner: returned } = await journal.activateOwner(OWNER);
    const recovery = await journal.getKeys(returned);
    expect(recovery).toMatchObject({ wrappedKey, queueKey: undefined });
    expect(
        await journal.updateKeys(
            returned,
            {
                queueKey: await unwrapQueueKey(recovery.wrappedKey, WRAP_SECRET),
            },
            recovery.revision
        )
    ).toBe(true);
    expect(await journal.next(returned)).toMatchObject({
        key: moved.key,
        seq: 2,
        value: moved.value,
    });
    expect(await readRows(db, "placeholders")).toEqual([]);
    await expect(move(returned)).rejects.toThrow("unknown_dependency");
});

for (const ending of ["logout", "owner replacement"]) {
    test(`An empty journal drops the volatile handoff on ${ending}`, async () => {
        const fixture = makeFixture();
        const journal = await fixture.open();
        const owner = await activate(journal);
        const entry = await add(journal, owner, { name: "Finished" });
        await journal.settle(owner, entry.key, { state: "retired" });
        expect(await journal.clearIfEmpty(owner)).toBe(true);
        if (ending === "logout") {
            expect(await journal.endOwner(owner.epoch)).toBe(true);
        } else {
            await journal.activateOwner(OTHER_OWNER);
        }
        const db = await fixture.openNative();
        expect(
            (await readRows(db, "scope")).some((row) => row.wrappedKey instanceof ArrayBuffer)
        ).toBe(false);
        const { owner: returned } = await journal.activateOwner(OWNER);
        expect(returned.epoch).not.toBe(owner.epoch);
        expect(await journal.getKeys(returned)).toMatchObject({
            queueKey: undefined,
            wrappedKey: undefined,
            usableQueueKey: null,
        });
        await expect(add(journal, returned, { name: "Old handoff" })).rejects.toThrow(
            "intake_key_unavailable"
        );
    });
}

test("Replacing the key fences a warmed peer from restoring its old wrap", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const peer = await fixture.open();
    const owner = await activate(journal);
    const oldWrap = (await peer.getKeys(owner)).wrappedKey;
    await journal.clearIfEmpty(owner);
    await activate(journal);
    const newWrap = (await journal.getKeys(owner)).wrappedKey;
    expect(newWrap).not.toEqual(oldWrap);
    await journal.clearIfEmpty(owner);
    expect((await peer.getKeys(owner)).usableQueueKey).toBe(null);
    await expect(add(peer, owner, { name: "Obsolete key" })).rejects.toThrow(
        "intake_key_unavailable"
    );
    const entry = await add(journal, owner, { name: "Current key" });
    expect((await peer.getKeys(owner)).wrappedKey).toEqual(newWrap);
    expect(await peer.next(owner)).toMatchObject({ key: entry.key, value: entry.value });
});

test("A missing wrap cannot be restored or replaced while unknown work is present", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const owner = await activate(journal);
    const { revision, queueKey, wrappedKey } = await journal.getKeys(owner);
    await journal.clearIfEmpty(owner);
    const db = await fixture.openNative();
    const tx = db.transaction("queue", "readwrite");
    const unknown = { db: owner.db, uid: owner.uid, key: randomUUID(), format: 999 };
    tx.objectStore("queue").put(unknown);
    await transactionDone(tx);
    await expect(add(journal, owner, { name: "Must not replace the key" })).rejects.toThrow(
        "intake_key_unavailable"
    );
    const drained = await journal.getKeys(owner);
    expect(drained.revision).toBeGreaterThan(revision);
    await expect(
        journal.updateKeys(owner, { queueKey, wrappedKey }, drained.revision, {
            requireEmpty: true,
        })
    ).rejects.toThrow("intake_key_unavailable");
    expect(await readRows(db, "queue")).toEqual([unknown]);
    expect(
        (await readRows(db, "scope")).filter((row) => row.wrappedKey instanceof ArrayBuffer)
    ).toEqual([]);
});

test("Legacy unwrapped key material does not authorize a new intake", async () => {
    const journal = await makeFixture().open();
    const { owner } = await journal.activateOwner(OWNER);
    const recoveryKey = await crypto.subtle.generateKey({ name: CRYPTO_ALGO, length: 256 }, true, [
        "encrypt",
        "decrypt",
    ]);
    const queueKey = await unwrapQueueKey(
        await wrapQueueKey(recoveryKey, WRAP_SECRET),
        WRAP_SECRET
    );
    const { revision } = await journal.getKeys(owner);
    expect(await journal.updateKeys(owner, { queueKey, recoveryKey }, revision)).toBe(true);
    await expect(add(journal, owner, { name: "Needs wrapping" })).rejects.toThrow(
        "intake_key_unavailable"
    );
    expect(await journal.hasBacklog(owner)).toBe(false);
});

test("Pending state conflicts are checked in the shared intake transaction", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const otherTab = await fixture.open();
    const owner = await activate(journal);
    const submit = (tab, ...ids) =>
        tab.intake(
            owner,
            { value: { ids } },
            {
                assured: true,
                pendingStateTargets: ({ ids }) => ids,
            }
        );
    const [first, second] = await Promise.allSettled([
        submit(journal, 1, 2),
        submit(otherTab, 2, 3),
    ]);
    expect([first.status, second.status].sort()).toEqual(["fulfilled", "rejected"]);
    const refusal = first.status === "rejected" ? first.reason : second.reason;
    expect(refusal.code).toBe("pending_state_action");
    expect((await submit(otherTab, 4)).seq).toBe(2);
    expect((await journal.list(owner)).map(({ seq }) => seq)).toEqual([1, 2]);
});

test("An interrupted create retirement rolls back its mapping, rewrite and removal", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const observer = await fixture.open();
    const owner = await activate(journal);
    const create = await add(journal, owner, { name: "New opportunity" }, { creates: true });
    const dependent = await add(journal, owner, { target: create.key }, { dependency: create.key });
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
        journal.settle(owner, create.key, { state: "retired", resId: 71 }, { rewriteDependency });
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

test("A recovered owner can retry a create once at the tail without losing its blocked move", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const otherTab = await fixture.open();
    const prior = await activate(journal);
    const create = await add(journal, prior, { name: "Opportunity" }, { creates: true });
    const move = await add(journal, prior, { target: create.key }, { dependency: create.key });
    const independent = await add(journal, prior, { name: "Independent change" });
    await journal.settle(prior, create.key, { state: "rejected" });
    await journal.endOwner(prior.epoch);
    const { owner } = await journal.activateOwner(OWNER);
    const { wrappedKey, revision } = await journal.getKeys(owner);
    await journal.updateKeys(
        owner,
        { queueKey: await unwrapQueueKey(wrappedKey, WRAP_SECRET) },
        revision
    );
    const retry = (tab, scope = owner) =>
        tab.intake(
            scope,
            { value: { name: create.value.name } },
            {
                ...intakeOptions,
                retryKey: create.key,
            }
        );
    await expect(retry(journal, prior)).rejects.toThrow("owner_changed");
    let interrupt = true;
    patchWithCleanup(IDBObjectStore.prototype, {
        delete(key) {
            const request = super.delete(key);
            if (
                interrupt &&
                this.transaction.db.name === fixture.name &&
                this.name === "queue" &&
                key[2] === create.key
            ) {
                request.addEventListener("success", () => this.transaction.abort());
            }
            return request;
        },
    });
    await expect(retry(journal)).rejects.toThrow("aborted");
    const previous = await journal.list(owner);
    expect(previous.map(({ key, state }) => [key, state])).toEqual([
        [create.key, "rejected"],
        [move.key, "blocked"],
        [independent.key, "pending"],
    ]);
    expect(previous[1].dependency).toBe(create.key);
    expect((await journal.journalState(owner)).seq).toBe(3);
    interrupt = false;

    const results = await Promise.allSettled([retry(journal), retry(otherTab)]);
    const [replacement] = results
        .filter(({ status }) => status === "fulfilled")
        .map(({ value }) => value);
    expect(
        results.filter(({ status }) => status === "rejected").map(({ reason }) => reason.code)
    ).toEqual(["retry_failed"]);
    expect(replacement.key).not.toBe(create.key);
    expect([replacement.seq, replacement.epoch]).toEqual([4, owner.epoch]);
    expect(
        (await journal.list(owner)).map(({ key, state, dependency }) => [key, state, dependency])
    ).toEqual([
        [move.key, "blocked", replacement.key],
        [independent.key, "pending", undefined],
        [replacement.key, "pending", undefined],
    ]);
    expect((await journal.next(owner)).key).toBe(independent.key);
    await journal.settle(owner, independent.key, { state: "retired" });
    await journal.settle(owner, replacement.key, { state: "paused" });
    await journal.resume(owner);
    expect((await journal.next(owner)).key).toBe(replacement.key);
    await journal.settle(
        owner,
        replacement.key,
        { state: "retired", resId: 71 },
        { rewriteDependency }
    );
    const readyMove = await journal.next(owner);
    expect([readyMove.key, readyMove.dependency, readyMove.value.target]).toEqual([
        move.key,
        undefined,
        71,
    ]);
    await journal.settle(owner, move.key, { state: "retired" });
    expect((await journal.journalState(owner)).settled).toBe(4);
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

test("Journal withholds unreadable entries and reports a corrupt head without losing later work", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const owner = await activate(journal);
    const head = await add(journal, owner, { name: "First" }, { v: 7 });
    const tail = await add(journal, owner, { name: "Second" });
    expect((await journal.next(owner)).v).toBe(7);
    const db = await fixture.openNative();
    const [row] = (await readRows(db, "queue")).filter(({ key }) => key === head.key);
    const cases = [
        { v: 1 },
        { key: tail.journal },
        { seq: 0 },
        { seq: undefined },
        { seq: tail.seq + 1 },
        { dependency: tail.key },
        { format: 1, v: undefined },
        { ciphertext: null },
    ];
    for (const changes of cases) {
        const tx = db.transaction("queue", "readwrite");
        const queue = tx.objectStore("queue");
        queue.delete([owner.db, owner.uid, head.key]);
        queue.put({ ...row, ...changes });
        await transactionDone(tx);
        await expect(journal.next(owner)).rejects.toThrow("entry_unreadable");
        const list = await journal.list(owner);
        expect(list.unreadableCount).toBe(1);
        expect(list.map(({ key }) => key)).toEqual([tail.key]);
        const restore = db.transaction("queue", "readwrite");
        const records = restore.objectStore("queue");
        records.delete([owner.db, owner.uid, changes.key ?? head.key]);
        records.put(row);
        await transactionDone(restore);
    }
});

function createJournalSchema(db, separateKeys) {
    const queue = db.createObjectStore("queue", { keyPath: ["db", "uid", "key"] });
    queue.createIndex("order", ["db", "uid", "seq"], { unique: true });
    queue.createIndex("state", ["db", "uid", "state", "seq"]);
    queue.createIndex("dependency", ["db", "uid", "dependency"]);
    for (const name of ["counters", "placeholders", "scope", ...(separateKeys ? ["keys"] : [])]) {
        db.createObjectStore(name);
    }
    const trace = db.createObjectStore("trace", { keyPath: "id", autoIncrement: true });
    trace.createIndex("owner", ["db", "uid"]);
    trace.createIndex("attempt", ["db", "uid", "attempt"], { unique: true });
}

test("Journal migration preserves unverifiable v1 intents without sending or disclosing them", async () => {
    const fixture = makeFixture();
    const uuid = () => crypto.randomUUID();
    const owner = { ...OWNER, epoch: uuid(), state: "active" };
    const original = await crypto.subtle.generateKey({ name: CRYPTO_ALGO, length: 256 }, true, [
        "encrypt",
        "decrypt",
    ]);
    const wrappedKey = await wrapQueueKey(original, WRAP_SECRET);
    const key = await unwrapQueueKey(wrappedKey, WRAP_SECRET);
    const value = { name: "Accepted before the upgrade" };
    const row = {
        db: owner.db,
        uid: owner.uid,
        epoch: owner.epoch,
        format: 1,
        key: uuid(),
        journal: uuid(),
        seq: 4,
        state: "pending",
        time: Date.now(),
        creates: false,
        attempted: true,
        ciphertext: await makeCodec(key).encrypt(value),
    };
    const altered = { ...row, key: uuid(), seq: row.seq + 1, dependency: uuid(), state: "paused" };
    const counter = { journal: row.journal, seq: altered.seq, settled: row.seq - 1 };
    const oldDb = await fixture.openNative(1, ({ target: { result: db } }) =>
        createJournalSchema(db, true)
    );
    const stores = [...oldDb.objectStoreNames];
    const tx = oldDb.transaction(["queue", "counters", "scope", "keys"], "readwrite");
    const namespace = [owner.db, owner.uid];
    const wrappedSlot = [...namespace, "wrappedKey"];
    tx.objectStore("queue").add(row);
    tx.objectStore("queue").add(altered);
    tx.objectStore("counters").put(counter, namespace);
    tx.objectStore("scope").put(owner, ["active"]);
    tx.objectStore("scope").put(true, ["boot", owner.epoch, "/odoo"]);
    tx.objectStore("keys").put(key, [...namespace, "queueKey", owner.epoch]);
    tx.objectStore("keys").put(wrappedKey, wrappedSlot);
    tx.objectStore("keys").put(3, [...namespace, "revision"]);
    await transactionDone(tx);
    oldDb.close();
    const probe = openWorkerProbe(fixture.name);
    expect(await probe(owner.epoch)).toEqual({ owner, ready: true });

    let upgrade;
    fixture.controls.afterUpgrade = ({ target, oldVersion, newVersion }) => {
        expect([oldVersion, newVersion]).toEqual([1, DATABASE_VERSION]);
        upgrade = target.transaction;
    };
    patchWithCleanup(IDBDatabase.prototype, {
        deleteObjectStore(name) {
            super.deleteObjectStore(name);
            if (upgrade && this.name === fixture.name && name === "keys") {
                expect(this.objectStoreNames.contains(name)).toBe(false);
                const copied = upgrade.objectStore("scope").get(["key", ...wrappedSlot]);
                copied.onsuccess = () => {
                    expect(copied.result).toEqual(wrappedKey);
                    upgrade.abort();
                    expect.step("populated upgrade aborted");
                };
            }
        },
    });
    expect(await fixture.open().catch((error) => error.name)).toBe("AbortError");
    expect.verifySteps(["populated upgrade aborted"]);
    upgrade = null;
    delete fixture.controls.afterUpgrade;

    const rolledBack = await fixture.openNative();
    expect(rolledBack.version).toBe(1);
    expect([...rolledBack.objectStoreNames]).toEqual(stores);
    const rolledBackRows = (await readRows(rolledBack, "queue")).sort((a, b) => a.seq - b.seq);
    expect(rolledBackRows).toEqual([row, altered]);
    const [pending] = rolledBackRows;
    expect(new Uint8Array(pending.ciphertext.ciphertext)).toEqual(
        new Uint8Array(row.ciphertext.ciphertext)
    );
    expect(await readRows(rolledBack, "counters")).toEqual([counter]);
    expect(await readRows(rolledBack, "scope")).toEqual([owner, true]);
    const [oldKey, revision, oldWrappedKey] = await readRows(rolledBack, "keys");
    expect(await makeCodec(oldKey).decrypt(pending.ciphertext)).toEqual(value);
    expect(revision).toBe(3);
    expect(oldWrappedKey).toEqual(wrappedKey);
    rolledBack.close();

    const journal = await fixture.open();
    const db = await fixture.openNative();
    expect(db.version).toBe(DATABASE_VERSION);
    expect(db.objectStoreNames.contains("keys")).toBe(false);
    expect(await probe(owner.epoch)).toEqual({ owner, ready: true });
    const migrated = await journal.getKeys(owner);
    expect(migrated.revision).toBe(3);
    expect(migrated.wrappedKey).toEqual(wrappedKey);
    const recovered = await unwrapQueueKey(migrated.wrappedKey, WRAP_SECRET);
    expect(await makeCodec(recovered).decrypt(row.ciphertext)).toEqual(value);
    expect(await journal.journalState(owner)).toEqual(counter);
    expect(await journal.resume(owner)).toBe(0);
    const next = await add(journal, owner, { name: "Accepted after the upgrade" });
    expect([next.journal, next.seq]).toEqual([counter.journal, counter.seq + 1]);
    await expect(journal.next(owner)).rejects.toThrow("entry_unreadable");
    await expect(journal.startTrace(owner, row.key)).rejects.toThrow("entry_unreadable");
    expect(await journal.listTraces(owner)).toEqual([]);
    const entries = await journal.list(owner);
    expect(entries.unreadableCount).toBe(2);
    expect(entries.map(({ key }) => key)).toEqual([next.key]);
    const rows = (await readRows(db, "queue")).sort((a, b) => a.seq - b.seq);
    expect(rows.slice(0, 2)).toEqual([row, altered]);
    const other = await activate(journal, OTHER_OWNER);
    const otherEntries = await journal.list(other);
    expect(otherEntries).toEqual([]);
    expect(otherEntries.unreadableCount).toBe(undefined);
    await expect(journal.list(owner)).rejects.toThrow("owner_changed");
});

async function seedJournalV2(fixture, { premerge = true, matchingKey = true, pausedWith } = {}) {
    const { subtle } = crypto;
    const uuid = () => crypto.randomUUID();
    const generateKey = () =>
        subtle.generateKey({ name: CRYPTO_ALGO, length: 256 }, true, ["encrypt", "decrypt"]);
    const owner = { ...OWNER, epoch: uuid(), state: "active" };
    const registryHash = "crm-registry";
    const readiness = { ready: true, registryHash, v: 1 };
    const counter = { journal: uuid(), seq: 5, settled: 3 };
    const original = await generateKey();
    const wrappedKey = await wrapQueueKey(original, WRAP_SECRET);
    const queueKey = await unwrapQueueKey(wrappedKey, WRAP_SECRET);
    const readKey = await subtle.generateKey({ name: CRYPTO_ALGO, length: 256 }, false, [
        "encrypt",
        "decrypt",
    ]);
    const namespace = [owner.db, owner.uid];
    const create = uuid();
    const values = [4, create].map((target) => ({
        target,
        name: "crm",
        intake: "offline",
        request: { url: "/crm/offline/call_kw/crm.lead/web_save", params: { target } },
    }));
    const rows = await Promise.all(
        values.map(async (value, index) => {
            const seq = index + 4;
            const creates = index === 0;
            const row = {
                ...OWNER,
                epoch: owner.epoch,
                format: premerge ? 1 : 2,
                key: creates ? create : uuid(),
                journal: counter.journal,
                seq,
                time: Date.now(),
                dependency: creates ? undefined : create,
                creates,
                attempted: creates,
                state: pausedWith ? "paused" : "pending",
            };
            const codec = makeCodec(creates && !matchingKey ? await generateKey() : queueKey);
            if (premerge) {
                row.ciphertext = await codec.encrypt(value);
            } else {
                row.v = 1;
                row.ciphertext = await codec.encrypt({
                    identity: [
                        ...namespace,
                        owner.epoch,
                        2,
                        1,
                        row.key,
                        row.journal,
                        seq,
                        row.time,
                        row.dependency ?? null,
                        creates,
                    ],
                    value,
                });
            }
            return row;
        })
    );
    const traceRow = {
        id: 1,
        ...OWNER,
        epoch: owner.epoch,
        key: create,
        attempt: uuid(),
        startedAt: Date.now(),
        trace_id: uuid().replaceAll("-", ""),
        span_id: uuid().replaceAll("-", "").slice(0, 16),
    };
    const db = await fixture.openNative(2, ({ target }) =>
        createJournalSchema(target.result, premerge)
    );
    const tx = db.transaction([...db.objectStoreNames], "readwrite");
    const scope = tx.objectStore("scope");
    const keys = premerge ? tx.objectStore("keys") : scope;
    const slots = pausedWith
        ? [[pausedWith, pausedWith === "wrappedKey" ? wrappedKey : original]]
        : [
              ["readKey", readKey, owner.epoch],
              ["queueKey", queueKey, owner.epoch],
              ["wrappedKey", wrappedKey],
          ];
    for (const [slot, value, epoch] of [...slots, ["revision", 7]]) {
        keys.put(value, [
            ...(premerge ? [] : ["key"]),
            ...namespace,
            slot,
            ...(epoch ? [epoch] : []),
        ]);
    }
    scope.put(
        pausedWith
            ? { ...owner, state: "ended", resumeNotice: true, boundAt: 3, fencedThrough: 4 }
            : premerge
            ? { ...owner, boundAt: 3, fencedThrough: 2 }
            : { ...owner, registryHash, transitionAt: 2, joinAfter: 2, bootAt: 3 },
        ["active"]
    );
    if (!pausedWith) {
        scope.put(true, ["boot", owner.epoch, "/odoo"]);
        scope.put(readiness, ["intake", owner.epoch, registryHash, 1]);
    }
    tx.objectStore("counters").put(counter, namespace);
    tx.objectStore("trace").add(traceRow);
    for (const row of rows) {
        tx.objectStore("queue").add(row);
    }
    await transactionDone(tx);
    return {
        db,
        owner,
        counter,
        registryHash,
        readiness,
        readKey,
        wrappedKey,
        rows,
        traceRow,
        values,
    };
}

test("Premerge v2 migration restores the active owner and resumes accepted changes in order", async () => {
    const fixture = makeFixture();
    const {
        db,
        owner,
        counter,
        registryHash,
        readiness,
        readKey,
        wrappedKey,
        rows,
        traceRow,
        values,
    } = await seedJournalV2(fixture);
    const rawRows = async (database) =>
        (await readRows(database, "queue")).sort((a, b) => a.seq - b.seq);
    const probe = openWorkerProbe(fixture.name);
    expect(await probe(owner.epoch)).toEqual({ owner, ready: true });
    expect(db.version).toBe(2);
    db.addEventListener("versionchange", ({ oldVersion, newVersion }) =>
        expect.step([oldVersion, newVersion])
    );
    let interrupt = true;
    patchWithCleanup(IDBCursor.prototype, {
        update(value) {
            const request = super.update(value);
            const { transaction } = this.source;
            if (
                interrupt &&
                transaction.db.name === fixture.name &&
                transaction.mode === "versionchange"
            ) {
                request.addEventListener("success", () => transaction.abort(), { once: true });
            }
            return request;
        },
    });
    await expect(fixture.open()).rejects.toThrow(/abort/i);
    expect.verifySteps([[2, DATABASE_VERSION]]);
    const rolledBack = await fixture.openNative(2);
    expect(rolledBack.objectStoreNames.contains("keys")).toBe(true);
    expect(await rawRows(rolledBack)).toEqual(rows);
    expect(await readRows(rolledBack, "trace")).toEqual([traceRow]);
    expect(await probe(owner.epoch)).toEqual({ owner, ready: true });
    rolledBack.close();
    interrupt = false;

    const journal = await fixture.open();
    const migrated = await fixture.openNative(DATABASE_VERSION);
    const [head, dependent] = rows;
    expect(migrated.objectStoreNames.contains("keys")).toBe(false);
    const migratedRows = await rawRows(migrated);
    expect(migratedRows.map(({ format, v, ...row }) => row)).toEqual(
        rows.map(({ format, ...row }) => row)
    );
    expect(await probe(owner.epoch)).toEqual({ owner, ready: true });
    expect(await journal.getActiveOwner()).toEqual(owner);
    expect(await journal.journalState(owner)).toEqual(counter);
    expect(await journal.listTraces(owner)).toEqual([traceRow]);
    expect(await journal.getIntakeReadiness(owner, [1], registryHash)).toEqual(readiness);
    const keys = await journal.getKeys(owner);
    const readSample = await makeCodec(readKey).encrypt("Saved read");
    expect(await makeCodec(keys.readKey).decrypt(readSample)).toBe("Saved read");
    expect(keys.wrappedKey).toEqual(wrappedKey);
    expect(keys.revision).toBe(7);
    expect(await journal.next(owner)).toMatchObject({
        key: head.key,
        seq: head.seq,
        v: 1,
        attempted: true,
        value: values[0],
    });
    await journal.prepareProjection(owner, () => ({ target }) => ({ target }));
    const projected = await journal.projection(owner);
    expect(projected.entries.sort((left, right) => left.seq - right.seq)).toMatchObject([
        { key: head.key, route: { target: 4 } },
        { key: dependent.key, route: { target: head.key } },
    ]);
    const afterUpgrade = await journal.intake(
        owner,
        { value: { name: "New change" } },
        {
            ...intakeOptions,
            intakeScope: { companyIds: [1], registryHash },
        }
    );
    expect([afterUpgrade.journal, afterUpgrade.seq]).toEqual([counter.journal, 6]);
    const identity = { ...OWNER, registryHash };
    expect(await journal.activateOwner({ ...OTHER_OWNER, registryHash }, 2)).toEqual({
        owner: null,
        previous: null,
    });
    const navigationAt = performance.timeOrigin + performance.now() - 1;
    expect(await journal.activateOwner(identity, navigationAt)).toEqual({ owner, previous: null });
    expect(await journal.endOwner(owner.epoch, "signed_out")).toBe(true);
    expect(await journal.getOwnerEndNotice(owner.epoch)).toBe(true);
    expect((await rawRows(migrated)).map(({ state }) => state)).toEqual([
        "paused",
        "paused",
        "paused",
    ]);
    await expect(journal.next(owner)).rejects.toThrow("owner_changed");
    const other = await activate(journal, OTHER_OWNER);
    expect(await journal.next(other)).toBe(null);
    expect(await journal.listTraces(other)).toEqual([]);
    const { owner: returned } = await journal.activateOwner(identity);
    expect(returned.epoch).not.toBe(owner.epoch);
    const recovery = await journal.getKeys(returned);
    expect(recovery.queueKey).toBe(undefined);
    expect(recovery.readKey).toBe(undefined);
    expect(recovery.wrappedKey).toEqual(wrappedKey);
    expect(
        await journal.updateKeys(
            returned,
            {
                queueKey: await unwrapQueueKey(recovery.wrappedKey, WRAP_SECRET),
            },
            recovery.revision
        )
    ).toBe(true);
    expect(await journal.resume(returned)).toBe(3);
    expect((await rawRows(migrated)).slice(0, 2).map(({ ciphertext }) => ciphertext)).toEqual(
        rows.map(({ ciphertext }) => ciphertext)
    );
    expect(await journal.startTrace(returned, dependent.key)).toBe(null);
    expect(await journal.startTrace(returned, head.key)).toMatchObject({ resend: true });
    const rewrite = (value, _key, id) => ({
        ...value,
        target: id,
        request: { ...value.request, params: { target: id } },
    });
    expect(
        await journal.settle(
            returned,
            head.key,
            { state: "retired", resId: 27 },
            {
                rewriteDependency: rewrite,
            }
        )
    ).toBe(true);
    expect(await journal.next(returned)).toMatchObject({
        key: dependent.key,
        seq: 5,
        settled: 4,
        value: rewrite(values[1], head.key, 27),
    });
    expect(await journal.settle(returned, dependent.key, { state: "retired" })).toBe(true);
    expect(await journal.next(returned)).toMatchObject({
        key: afterUpgrade.key,
        seq: 6,
        settled: 5,
    });
    expect((await journal.listTraces(returned))[0]).toEqual(traceRow);
    await expect(fixture.openNative(2)).rejects.toThrow(/version/i);
});

test("Premerge v2 migration keeps an unmatched head and does not send later entries past it", async () => {
    const fixture = makeFixture();
    const { db, owner, counter, rows, values } = await seedJournalV2(fixture, {
        matchingKey: false,
    });
    db.close();
    const journal = await fixture.open();
    const [head, dependent] = rows;
    await expect(journal.next(owner)).rejects.toThrow("entry_unreadable");
    await expect(journal.startTrace(owner, head.key)).rejects.toThrow("entry_unreadable");
    expect(await journal.startTrace(owner, dependent.key)).toBe(null);
    const entries = await journal.list(owner);
    expect(entries.unreadableCount).toBe(1);
    expect(entries).toMatchObject([{ key: dependent.key, value: values[1] }]);
    expect(await journal.journalState(owner)).toEqual(counter);
    expect(await journal.clearIfEmpty(owner)).toBe(false);
    const migrated = await fixture.openNative();
    expect((await readRows(migrated, "queue")).find(({ key }) => key === head.key)).toMatchObject({
        key: head.key,
        seq: head.seq,
        state: "pending",
        ciphertext: head.ciphertext,
    });
});

for (const pausedWith of ["wrappedKey", "recoveryKey"]) {
    test(`A paused premerge owner recovers accepted work from its ${pausedWith}`, async () => {
        const fixture = makeFixture();
        const { db, owner, counter, rows, values } = await seedJournalV2(fixture, { pausedWith });
        db.close();
        const journal = await fixture.open();
        expect(await journal.getActiveOwner()).toBe(null);
        expect(await journal.getOwnerEndNotice(owner.epoch)).toBe(true);
        expect(await journal.getOwnerEnd(owner.epoch)).toBe("signed_out");
        await expect(journal.getKeys(owner)).rejects.toThrow("owner_changed");
        const { owner: returned } = await journal.activateOwner(OWNER);
        const keys = await journal.getKeys(returned);
        expect(keys.queueKey).toBe(undefined);
        const wrappedKey = keys.wrappedKey ?? (await wrapQueueKey(keys.recoveryKey, WRAP_SECRET));
        expect(
            await journal.updateKeys(
                returned,
                {
                    wrappedKey,
                    queueKey: await unwrapQueueKey(wrappedKey, WRAP_SECRET),
                    recoveryKey: null,
                },
                keys.revision
            )
        ).toBe(true);
        expect(await journal.next(returned)).toBe(null);
        expect(await journal.resume(returned)).toBe(rows.length);
        expect(await journal.journalState(returned)).toEqual(counter);
        expect(await journal.next(returned)).toMatchObject({ key: rows[0].key, value: values[0] });
    });
}

test("Landed v2 scoped keys and authenticated rows survive a version-only upgrade", async () => {
    const fixture = makeFixture();
    const { db, owner, counter, rows, traceRow, values } = await seedJournalV2(fixture, {
        premerge: false,
    });
    const scope = await readRows(db, "scope");
    const probe = openWorkerProbe(fixture.name);
    expect(await probe(owner.epoch)).toEqual({ owner, ready: true });
    db.close();
    const journal = await fixture.open();
    const migrated = await fixture.openNative(DATABASE_VERSION);
    expect(migrated.objectStoreNames.contains("keys")).toBe(false);
    expect(await readRows(migrated, "scope")).toEqual(scope);
    expect((await readRows(migrated, "queue")).sort((a, b) => a.seq - b.seq)).toEqual(rows);
    expect(await journal.journalState(owner)).toEqual(counter);
    expect(await journal.listTraces(owner)).toEqual([traceRow]);
    expect(await journal.next(owner)).toMatchObject({ key: rows[0].key, value: values[0] });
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
    const newer = await fixture.openNative(DATABASE_VERSION + 1, ({ target: request }) => {
        request.result.createObjectStore("new_format");
    });
    expect.verifySteps([[DATABASE_VERSION, DATABASE_VERSION + 1]]);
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
    expect(newer.version).toBe(DATABASE_VERSION + 1);
    expect(newer.objectStoreNames.contains("new_format")).toBe(true);
    expect((await readRows(newer, "queue")).map(({ key, state }) => [key, state])).toEqual([
        [entry.key, "pending"],
    ]);
});

test("Project legacy and new journal entries without reading unchanged operation payloads", async () => {
    const fixture = makeFixture();
    const writer = await fixture.open();
    const owner = await activate(writer);
    const reads = [];
    const reader = await fixture.open({
        makeCodec(key) {
            const codec = makeCodec(key);
            return {
                encrypt: codec.encrypt.bind(codec),
                async decrypt(ciphertext) {
                    const value = await codec.decrypt(ciphertext);
                    reads.push(value.value?.input ?? value.lead);
                    return value;
                },
            };
        },
    });
    const project = ({ target }) => ({ lead: target });
    const options = { ...intakeOptions, project };
    const create = await add(
        writer,
        owner,
        { name: "crm", input: "legacy", target: 4 },
        { creates: true }
    );
    await reader.prepareProjection(owner, () => project);
    const first = await reader.projection(owner);
    expect(reads.splice(0)).toEqual(["legacy", 4]);
    const move = await writer.intake(
        owner,
        {
            dependency: create.key,
            value: { name: "crm", target: create.key, input: "move" },
        },
        options
    );
    const second = await reader.projection(owner, first.revision);
    expect(second.entries).toMatchObject([{ key: move.key, route: { lead: create.key } }]);
    expect(reads.splice(0)).toEqual([create.key]);
    expect(await reader.reviewKeys(owner, "crm", 0, 1)).toEqual([create.key]);
    expect(await reader.reviewKeys(owner, "crm", create.seq, 1)).toEqual([move.key]);
    await writer.settle(owner, create.key, { state: "retired", resId: 27 }, options);
    const rewritten = await reader.projection(owner, second.revision);
    expect(rewritten.entries).toMatchObject([
        { key: move.key, route: { lead: 27 }, dependency: undefined },
        { key: create.key },
    ]);
    expect(reads.splice(0)).toEqual([27]);
    await writer.settle(owner, move.key, { state: "rejected", reason: "refused" });
    expect((await reader.projection(owner, rewritten.revision)).entries).toMatchObject([
        { key: move.key, state: "rejected", reason: "refused" },
    ]);
    expect(reads.splice(0)).toEqual([27]);
    await writer.discard(owner, move.key);
    expect((await reader.projection(owner)).entries).toEqual([]);
    expect(await reader.reviewKeys(owner, "crm", 0, 1)).toEqual([]);
    expect(reads).toEqual([]);
});

test("Journal format change stops an unbound tab and offers a reload", async () => {
    const fixture = makeFixture();
    const journal = await getOfflineJournal();
    after(() => journal.close());
    after(registerPurge(() => expect.step("Purge an owner's data")));
    patchWithCleanup(mockLocation, {
        reload: () => expect.step("Reload the page"),
    });
    await mountWithCleanup("<button>Other action</button>");
    const plugin = getService(OfflinePlugin);
    expect(getBoundOfflineOwner()).toBe(null);
    const revision = plugin.keyedRevision();

    const previous = await fixture.openNative();
    const nextVersion = previous.version + 1;
    previous.close();
    const current = await fixture.openNative(nextVersion);
    expect(current.version).toBe(nextVersion);
    expect(await journal.getActiveOwner().catch((error) => error.name)).toBe("InvalidStateError");
    expect(plugin.keyedRevision()).toBeGreaterThan(revision);
    expect(await registerOnlineOwner()).toBe(null);
    expect.verifySteps([]);

    plugin.setOffline(true);
    await animationFrame();
    const alert = ".o_offline_journal_reload[role=alert][aria-live=assertive]";
    const reload = `${alert} button:contains(Reload)`;
    expect(`${alert} .o_notification_content`).toHaveText(
        "Offline storage changed. Reload this page to resume sending changes."
    );
    expect("button:contains(Other action)").not.toBeEnabled();
    expect(reload).toBeEnabled();
    expect.verifySteps([]);
    await contains(reload).click();
    expect.verifySteps(["Reload the page"]);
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
        self.onmessage = async ({ data: epoch }) => {
            try {
                self.postMessage({
                    owner: await odooOfflineJournal.getActiveOwner(),
                    ready: Boolean(await odooOfflineJournal.getBootReadiness("/odoo", epoch)),
                });
            } catch (error) {
                self.postMessage({ error: error.message });
            }
        };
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
            worker.onmessage = ({ data }) =>
                data.error ? reject(new Error(data.error)) : resolve(data);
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

    const db = await fixture.openNative(DATABASE_VERSION);
    expect([...db.objectStoreNames]).toEqual([
        "counters",
        "placeholders",
        "queue",
        "scope",
        "trace",
    ]);
    const keysBefore = await requestResult(
        db.transaction("scope").objectStore("scope").getAllKeys()
    );
    const newer = await fixture.openNative(DATABASE_VERSION + 1, ({ target: request }) => {
        request.result.createObjectStore("new_format");
    });
    expect(await probe(owner.epoch)).toEqual({ owner: null, ready: false });
    expect(newer.version).toBe(DATABASE_VERSION + 1);
    expect(
        await requestResult(newer.transaction("scope").objectStore("scope").getAllKeys())
    ).toEqual(keysBefore);
});

test("Journal traces correlate attempts, keep live writers and mark interrupted ones", async () => {
    freezeTime();
    mockDate("2026-01-05 09:00:00", 0);
    const startedAt = Date.now();
    const nativeNavigator = Object.getOwnPropertyDescriptor(globals, "navigator").get.call(window);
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
    expect(await rebooted.finishTrace(owner, attempt.attempt, { outcome: "applied" })).toBe(false);
    expect(await rebooted.listTraces(owner)).toEqual([
        { ...live, endedAt, outcome: "interrupted", acknowledged: false },
        completed,
    ]);
    const pending = await rebooted.next(owner);
    expect([pending.key, pending.state, pending.attempted]).toEqual([entry.key, "pending", true]);
});

for (const [scenario, dispatchFails, cleanupFails] of [
    ["preserves the dispatch error when both cleanups fail", true, true],
    ["preserves a declined dispatch when both cleanups fail", false, true],
    ["clears the attempt when cancellation succeeds", false, false],
]) {
    test(`Journal ${scenario}`, async () => {
        const fixture = makeFixture();
        const journal = await fixture.open();
        const owner = await activate(journal);
        const entry = await add(journal, owner, { name: "Pending change" });
        const db = await fixture.openNative();
        const dispatchError = new DOMException("Dispatch could not read the queue", "UnknownError");
        const failures = [];
        const warnings = [];
        patchWithCleanup(console, {
            warn(...args) {
                warnings.push(args);
            },
        });
        patchWithCleanup(IDBObjectStore.prototype, {
            get(key) {
                if (
                    dispatchFails &&
                    this.transaction.db.name === fixture.name &&
                    this.name === "queue" &&
                    this.transaction.mode === "readonly"
                ) {
                    throw dispatchError;
                }
                return super.get(key);
            },
            put(value, key) {
                const request = super.put(...arguments);
                if (
                    cleanupFails &&
                    this.transaction.db.name === fixture.name &&
                    ((this.name === "queue" && value.attempted === false) ||
                        this.name === "trace" ||
                        (this.name === "scope" && key?.[2] === "trace-outcome"))
                ) {
                    const { transaction, name } = this;
                    request.addEventListener("success", () => transaction.abort());
                    transaction.addEventListener("abort", () => failures.push(name));
                }
                return request;
            },
        });

        const started = journal.startTrace(owner, entry.key, () => {
            expect.step("launch declined");
            return false;
        });
        if (dispatchFails) {
            expect(await started.catch((error) => error)).toBe(dispatchError);
        } else {
            expect(await started).toBe(false);
        }
        expect.verifySteps(dispatchFails ? [] : ["launch declined"]);
        const [row] = await readRows(db, "queue");
        const [trace] = await readRows(db, "trace");
        expect(row.attempted).toBe(cleanupFails);
        expect(row.attemptMarker).toBe(cleanupFails ? trace.attempt : undefined);
        if (cleanupFails) {
            expect(failures).toEqual(["queue", "trace", "trace", "scope"]);
            expect(trace.outcome).toBe(undefined);
            const { trace_id, span_id } = trace;
            const diagnostic = { error: "OfflineJournalError", trace_id, span_id };
            const unresolved = { ...diagnostic, outcome: "unresolved", acknowledged: false };
            expect(warnings).toHaveLength(3);
            expect(warnings).toInclude(["offline_queue: attempt_cancel_failed", diagnostic]);
            expect(warnings).toInclude(["offline_queue: trace_finish_failed", unresolved]);
            expect(warnings).toInclude(["offline_queue: trace_outcome_unavailable", unresolved]);
        } else {
            expect(trace).toMatchObject({ outcome: "cancelled", acknowledged: false });
            expect(trace.endedAt >= trace.startedAt).toBe(true);
            expect(warnings).toEqual([]);
            expect((await journal.startTrace(owner, entry.key)).resend).toBe(false);
        }
    });
}

test("Journal keeps an attempt when the launch callback throws", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const owner = await activate(journal);
    const entry = await add(journal, owner, { name: "Possibly dispatched change" });
    const dispatchError = new Error("Launch failed after it may have dispatched");
    const started = journal.startTrace(owner, entry.key, () => {
        throw dispatchError;
    });
    expect(await started.catch((error) => error)).toBe(dispatchError);
    expect((await journal.next(owner)).attempted).toBe(true);
    const [trace] = await journal.listTraces(owner);
    expect(trace.endedAt).toBe(undefined);
    expect((await journal.startTrace(owner, entry.key)).resend).toBe(true);
});

function failTraceWrites(fixture) {
    const failures = { remaining: 2 };
    patchWithCleanup(IDBDatabase.prototype, {
        transaction(stores, mode, options) {
            if (
                failures.remaining &&
                this.name === fixture.name &&
                stores.includes("trace") &&
                mode === "readwrite"
            ) {
                failures.remaining--;
                throw new DOMException("Trace store is not writable", "AbortError");
            }
            return super.transaction(stores, mode, options);
        },
    });
    return failures;
}

test("Journal restores acknowledged trace evidence after both trace writes fail", async () => {
    const fixture = makeFixture();
    const writer = await fixture.open();
    const owner = await activate(writer);
    const entry = await add(writer, owner, { name: "Payload stays out of the trace" });
    const replied = await writer.startTrace(owner, entry.key);
    const unfinished = await writer.startTrace(owner, entry.key);
    const db = await fixture.openNative();
    freezeTime();
    const failures = failTraceWrites(fixture);
    expect(
        await writer.noteTraceOutcome(owner, replied, { outcome: "retired", acknowledged: true })
    ).toBe(true);
    expect(failures.remaining).toBe(0);
    const fallback = (await readRows(db, "scope")).filter((row) => row?.outcome);
    expect(fallback).toEqual([{ outcome: "unresolved", acknowledged: true, endedAt: Date.now() }]);
    expect((await writer.listTraces(owner)).map(({ endedAt }) => endedAt)).toEqual([
        undefined,
        undefined,
    ]);
    writer.close();

    const rebooted = await fixture.open();
    expect(await rebooted.markInterrupted(owner)).toBe(1);
    const traces = await rebooted.listTraces(owner);
    expect(traces).toMatchObject([
        {
            attempt: replied.attempt,
            trace_id: replied.trace_id,
            span_id: replied.span_id,
            ...fallback[0],
        },
        { attempt: unfinished.attempt, outcome: "interrupted", acknowledged: false },
    ]);
    expect((await readRows(db, "scope")).filter((row) => row?.outcome)).toEqual([]);
    expect(await rebooted.markInterrupted(owner)).toBe(0);
});

test("Retirement behind a refusal reconciles only its own unrecorded trace", async () => {
    const nativeNavigator = Object.getOwnPropertyDescriptor(globals, "navigator").get.call(window);
    patchWithCleanup(navigator, {
        get locks() {
            return nativeNavigator.locks;
        },
    });
    const fixture = makeFixture();
    const first = await fixture.open();
    const second = await fixture.open();
    const owner = await activate(first);
    const refusal = await add(first, owner, { name: "Retained refusal" });
    await first.settle(owner, refusal.key, { state: "rejected", reason: "refused" });
    const entry = await add(first, owner, { name: "Independent change" });
    const abandoned = await first.startTrace(owner, entry.key);
    const [{ writer }] = await first.listTraces(owner);
    first.close();
    await navigator.locks.request(`offline-keyed-trace:${writer}`, () => {});

    const replied = await second.startTrace(owner, entry.key);
    expect(
        await second.settle(owner, entry.key, { state: "retired" }, { unrecordedTrace: replied })
    ).toBe(true);
    expect((await second.journalState(owner)).settled).toBe(0);
    expect((await second.list(owner)).map(({ key }) => key)).toEqual([refusal.key]);
    second.close();

    const rebooted = await fixture.open();
    expect(await rebooted.markInterrupted(owner)).toBe(1);
    expect(await rebooted.listTraces(owner)).toMatchObject([
        { attempt: abandoned.attempt, outcome: "interrupted", acknowledged: false },
        { attempt: replied.attempt, outcome: "unresolved", acknowledged: false },
    ]);
});

test("An intake trace-index failure cannot reject a committed change", async () => {
    const fixture = makeFixture();
    const journal = await fixture.open();
    const owner = await activate(journal);
    const pruning = Promise.withResolvers();
    patchWithCleanup(IDBIndex.prototype, {
        count() {
            if (
                this.objectStore.name === "trace" &&
                this.objectStore.transaction.db.name === fixture.name
            ) {
                pruning.resolve();
                throw new DOMException("Trace count failed", "UnknownError");
            }
            return super.count(...arguments);
        },
    });
    const entry = await add(journal, owner, { name: "Keep this change" });
    await pruning.promise;
    expect((await journal.next(owner)).key).toBe(entry.key);
    expect((await journal.journalState(owner)).seq).toBe(1);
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
    const attempt = await journal.startTrace(owner, first.key);
    const [sample] = await journal.listTraces(owner);
    const db = await fixture.openNative();
    expect(
        await journal.settle(owner, first.key, { state: "retired" }, { unrecordedTrace: attempt })
    ).toBe(true);
    const failures = failTraceWrites(fixture);
    const outcome = { outcome: "retired", acknowledged: true };
    expect(await journal.noteTraceOutcome(owner, attempt, outcome)).toBe(true);
    expect((await readRows(db, "scope")).filter((row) => row?.outcome)).toHaveLength(1);
    const tx = db.transaction("trace", "readwrite");
    const committed = transactionDone(tx);
    const trace = tx.objectStore("trace");
    const { id: firstId, ...metadata } = sample;
    for (let index = 0; index < 1001; index++) {
        trace.add({ ...metadata, attempt: `older-attempt-${index}` });
    }
    await committed;

    const pruned = Promise.withResolvers();
    patchWithCleanup(IDBDatabase.prototype, {
        transaction(...args) {
            const tx = super.transaction(...args);
            if (
                this.name === fixture.name &&
                tx.mode === "readwrite" &&
                tx.objectStoreNames.contains("trace")
            ) {
                tx.addEventListener("complete", pruned.resolve, { once: true });
                tx.addEventListener("abort", () => pruned.reject(tx.error), { once: true });
            }
            return tx;
        },
    });
    const later = await add(journal, owner, { name: "Prune on intake" });
    await pruned.promise;
    const remaining = await journal.listTraces(owner);
    expect(remaining.length).toBe(1000);
    expect(remaining[0].id).toBe(firstId + 2);
    expect(remaining.at(-1).attempt).toBe("older-attempt-1000");
    expect((await readRows(db, "scope")).filter((row) => row?.outcome)).toEqual([]);
    failures.remaining = 2;
    expect(await journal.noteTraceOutcome(owner, attempt, outcome)).toBe(false);
    expect(failures.remaining).toBe(0);
    expect((await readRows(db, "scope")).filter((row) => row?.outcome)).toEqual([]);
    const recent = await journal.startTrace(owner, later.key);
    expect(
        await journal.settle(owner, later.key, { state: "retired" }, { unrecordedTrace: recent })
    ).toBe(true);
    const counter = (await readRows(db, "counters")).find(
        ({ journal: id }) => id === later.journal
    );
    expect(Object.keys(counter.retiredTraces)).toEqual([`${recent.id}`]);
    await journal.activateOwner(OTHER_OWNER);
    expect(await journal.listTraces(other).catch((error) => error.code)).toBe("owner_changed");
    const current = await journal.getActiveOwner();
    expect(await journal.listTraces(current)).toEqual(otherTraces);
});
