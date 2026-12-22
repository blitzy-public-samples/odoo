// @odoo-module ignore

(function (realm) {
    "use strict";

    const DATABASE = "offline_queue";
    const VERSION = 1;
    const ENTRY_FORMAT = 1;
    const MAX_SEQUENCE = 2147483647;
    const TRACE_LIMIT = 1000;
    const TRACE_LOCK = "offline-keyed-trace:";
    const CREATE_WITHHELD = "create_withheld";
    const STORES = ["queue", "counters", "placeholders", "scope", "keys", "trace"];
    const ACTIVE = ["active"];
    const KEY_SLOTS = ["readKey", "queueKey", "wrappedKey", "recoveryKey"];
    const EPOCH_SLOTS = new Set(["readKey", "queueKey"]);

    function randomUUID() {
        const bytes = realm.crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }

    class OfflineJournalError extends Error {
        constructor(code) {
            super(code);
            this.name = "OfflineJournalError";
            this.code = code;
        }
    }

    function migrate(db, oldVersion) {
        if (oldVersion < 1) {
            const queue = db.createObjectStore("queue", { keyPath: ["db", "uid", "key"] });
            queue.createIndex("order", ["db", "uid", "seq"], { unique: true });
            queue.createIndex("state", ["db", "uid", "state", "seq"]);
            queue.createIndex("dependency", ["db", "uid", "dependency"]);
            for (const name of ["counters", "placeholders", "scope", "keys"]) {
                db.createObjectStore(name);
            }
            const trace = db.createObjectStore("trace", { keyPath: "id", autoIncrement: true });
            trace.createIndex("owner", ["db", "uid"]);
            trace.createIndex("attempt", ["db", "uid", "attempt"], { unique: true });
        }
    }

    function openDatabase(existingOnly) {
        return new Promise((resolve, reject) => {
            if (!realm.isSecureContext || !realm.indexedDB) {
                reject(new OfflineJournalError("unavailable"));
                return;
            }
            const request = existingOnly
                ? realm.indexedDB.open(DATABASE)
                : realm.indexedDB.open(DATABASE, VERSION);
            let blocked = false;
            request.onblocked = () => {
                blocked = true;
                reject(new OfflineJournalError("blocked"));
            };
            request.onupgradeneeded = ({ oldVersion }) => {
                if (existingOnly || blocked) {
                    request.transaction.abort();
                } else {
                    migrate(request.result, oldVersion);
                }
            };
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const db = request.result;
                if (
                    blocked ||
                    db.version !== VERSION ||
                    !STORES.every((name) => db.objectStoreNames.contains(name))
                ) {
                    db.close();
                    reject(new OfflineJournalError("format"));
                    return;
                }
                db.onversionchange = () => db.close();
                resolve(db);
            };
        });
    }

    function transact(db, stores, mode, work) {
        return new Promise((resolve, reject) => {
            const tx =
                mode === "readonly"
                    ? db.transaction(stores, "readonly")
                    : db.transaction(stores, "readwrite", { durability: "strict" });
            const tables = Object.fromEntries(stores.map((name) => [name, tx.objectStore(name)]));
            let result;
            let failure;
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(failure || tx.error || new OfflineJournalError("aborted"));
            if (mode === "strict" && tx.durability !== "strict") {
                failure = new OfflineJournalError("durability");
                tx.abort();
                return;
            }
            const steps = work(tables);
            function advance(value) {
                try {
                    const step = steps.next(value);
                    if (step.done) {
                        result = step.value;
                    } else if (step.value instanceof realm.IDBRequest) {
                        step.value.onsuccess = () => advance(step.value.result);
                    } else {
                        awaitInTransaction(step.value);
                    }
                } catch (error) {
                    failure = error;
                    tx.abort();
                }
            }
            function awaitInTransaction(promise) {
                let outcome;
                Promise.resolve(promise).then(
                    (value) => {
                        outcome = { value };
                    },
                    (error) => {
                        outcome = { error };
                    },
                );
                // WebCrypto completes on another task, after an idle transaction could commit.
                const keepAlive = () => {
                    tables.scope.get(ACTIVE).onsuccess = () => {
                        if (!outcome) {
                            keepAlive();
                        } else if ("error" in outcome) {
                            failure = outcome.error;
                            tx.abort();
                        } else {
                            advance(outcome.value);
                        }
                    };
                };
                keepAlive();
            }
            advance();
        });
    }

    function prefix(...key) {
        return realm.IDBKeyRange.bound(key, [...key, []], false, true);
    }

    function ownerKey({ db, uid }, ...parts) {
        return [db, uid, ...parts];
    }

    function keySlot(owner, slot) {
        return EPOCH_SLOTS.has(slot) ? ownerKey(owner, slot, owner.epoch) : ownerKey(owner, slot);
    }

    function activeOwner(record) {
        if (
            record?.state !== "active" ||
            typeof record.db !== "string" ||
            !record.db ||
            !Number.isSafeInteger(record.uid) ||
            record.uid <= 0 ||
            typeof record.epoch !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
                record.epoch,
            )
        ) {
            return null;
        }
        return { db: record.db, uid: record.uid, epoch: record.epoch, state: record.state };
    }

    function readActiveOwner(db) {
        return transact(db, ["scope"], "readonly", function* ({ scope }) {
            return activeOwner(yield scope.get(ACTIVE));
        });
    }

    function sameOwner(left, right) {
        return Boolean(
            left &&
                right?.state === "active" &&
                left.epoch === right.epoch &&
                left.db === right.db &&
                left.uid === right.uid,
        );
    }

    function ownerClock() {
        return realm.performance.timeOrigin + realm.performance.now();
    }

    function canJoinShell(record, registryHash, navigationAt) {
        return record.registryHash === registryHash && navigationAt > (record.joinAfter ?? 0);
    }

    function* endScope({ scope, keys }, owner, handoff) {
        yield scope.put({ ...owner, state: "ended", transitionAt: ownerClock(), handoff }, ACTIVE);
        yield scope.delete(prefix("boot", owner.epoch));
        for (const slot of EPOCH_SLOTS) {
            yield keys.delete(keySlot(owner, slot));
        }
    }

    function endMatchingOwner(db, matches, handoff) {
        return transact(db, ["scope", "keys"], "readwrite", function* (tables) {
            const record = yield tables.scope.get(ACTIVE);
            const owner = activeOwner(record);
            if (!owner || !matches(owner, record)) {
                return null;
            }
            yield* endScope(tables, owner, handoff);
            return owner;
        });
    }

    async function endOwner(db, expectedEpoch, handoff) {
        return Boolean(await endMatchingOwner(db, (owner) => owner.epoch === expectedEpoch, handoff));
    }

    function confirmSignOut(db, epoch, allowPending = true) {
        return transact(db, ["scope"], "readwrite", function* ({ scope }) {
            const record = yield scope.get(ACTIVE);
            if (record?.epoch !== epoch || record.state !== "ended" || record.handoff === "signed_out" ||
                (!allowPending && record.handoff === "logout_pending")) {
                return false;
            }
            yield scope.put({ ...record, handoff: "signed_out" }, ACTIVE);
            return true;
        });
    }

    function* updateWatermark({ counters, queue }, owner) {
        const counter = yield counters.get(ownerKey(owner));
        const first = yield queue.index("order").openCursor(prefix(...ownerKey(owner)));
        const settled = first ? first.value.seq - 1 : counter.seq;
        if (settled > counter.settled) {
            yield counters.put({ ...counter, settled }, ownerKey(owner));
        }
    }

    function* pruneTraces(trace, owner) {
        const index = trace.index("owner");
        const key = ownerKey(owner);
        const excess = (yield index.count(key)) - TRACE_LIMIT;
        if (excess > 0) {
            const oldest = yield index.getAllKeys(key, excess);
            for (const id of oldest) {
                yield trace.delete(id);
            }
        }
    }

    function safeCode(code) {
        if (
            code !== undefined &&
            (typeof code !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(code))
        ) {
            throw new OfflineJournalError("invalid_code");
        }
    }

    function viewEntry({ ciphertext, ...entry }, value, settled) {
        return { ...entry, value, settled };
    }

    class OfflineJournal {
        _db;
        _makeCodec;

        constructor(db, makeCodec) {
            this._db = db;
            this._makeCodec = makeCodec;
        }

        _owned(owner, stores, mode, work) {
            return transact(this._db, ["scope", ...stores], mode, function* (tables) {
                const record = yield tables.scope.get(ACTIVE);
                if (!sameOwner(activeOwner(record), owner)) {
                    throw new OfflineJournalError("owner_changed");
                }
                return yield* work(tables, record);
            });
        }

        *_queueCodec(keys, owner, recoverable = false) {
            const key = yield keys.get(keySlot(owner, "queueKey"));
            if (
                !key ||
                !this._makeCodec ||
                (recoverable &&
                    !(yield keys.getKey(keySlot(owner, "wrappedKey"))) &&
                    !(yield keys.getKey(keySlot(owner, "recoveryKey"))))
            ) {
                throw new OfflineJournalError("key_unavailable");
            }
            return this._makeCodec(key);
        }

        async intake(
            owner,
            { value, dependency, creates = false },
            { assured, onBusy, rewriteDependency } = {},
        ) {
            const time = Date.now();
            if (!(typeof assured === "function" ? assured() : assured)) {
                throw new OfflineJournalError("not_ready");
            }
            onBusy?.();
            const codecFor = this._queueCodec.bind(this);
            return this._owned(
                owner,
                ["queue", "counters", "placeholders", "keys", "trace"],
                "strict",
                function* ({ queue, counters, placeholders, keys, trace }) {
                    const index = queue.index("order");
                    const namespace = ownerKey(owner);
                    const counter = (yield counters.get(namespace)) || {
                        journal: randomUUID(),
                        seq: 0,
                        settled: 0,
                    };
                    if (counter.seq >= MAX_SEQUENCE) {
                        throw new OfflineJournalError("sequence_exhausted");
                    }
                    const codec = yield* codecFor(keys, owner, true);
                    let state = "pending";
                    let reason;
                    if (dependency) {
                        const mapping = yield placeholders.get(ownerKey(owner, dependency));
                        if (mapping === null) {
                            state = "rejected";
                            reason = CREATE_WITHHELD;
                            dependency = undefined;
                        } else if (mapping) {
                            const id = yield codec.decrypt(mapping);
                            value = rewriteDependency(value, dependency, id);
                            dependency = undefined;
                        } else {
                            const parent = yield queue.get(ownerKey(owner, dependency));
                            if (!parent?.creates || creates) {
                                throw new OfflineJournalError("unknown_dependency");
                            }
                            if (parent.state === "rejected") {
                                state = "blocked";
                            } else if (parent.state === "paused") {
                                state = "paused";
                            }
                        }
                    }
                    const ciphertext = yield codec.encrypt(value);
                    const hadBacklog = Boolean(yield index.getKey(prefix(...namespace)));
                    const entry = {
                        db: owner.db,
                        uid: owner.uid,
                        epoch: owner.epoch,
                        format: ENTRY_FORMAT,
                        key: randomUUID(),
                        journal: counter.journal,
                        seq: counter.seq + 1,
                        time,
                        state,
                        reason,
                        dependency,
                        creates,
                        attempted: false,
                        ciphertext,
                    };
                    yield* pruneTraces(trace, owner);
                    if (typeof assured === "function" && !assured()) {
                        throw new OfflineJournalError("not_ready");
                    }
                    onBusy?.();
                    yield queue.add(entry);
                    yield counters.put({ ...counter, seq: entry.seq }, namespace);
                    return { ...viewEntry(entry, value, counter.settled), hadBacklog };
                },
            );
        }

        journalState(owner) {
            return this._owned(owner, ["counters"], "readonly", function* ({ counters }) {
                return (yield counters.get(ownerKey(owner))) ?? null;
            });
        }

        async _readEntries(owner, onlyNext) {
            const data = await this._owned(
                owner,
                ["queue", "counters", "keys"],
                "readonly",
                function* ({ queue, counters, keys }) {
                    let entries;
                    if (onlyNext) {
                        const entry = yield queue
                            .index("state")
                            .get(prefix(...ownerKey(owner, "pending")));
                        entries = entry && !entry.dependency ? [entry] : [];
                    } else {
                        entries = yield queue.index("order").getAll(prefix(...ownerKey(owner)));
                    }
                    if (!entries.length) {
                        return null;
                    }
                    return {
                        entries,
                        counter: yield counters.get(ownerKey(owner)),
                        key: yield keys.get(keySlot(owner, "queueKey")),
                    };
                },
            );
            if (!data) {
                await this.assertOwner(owner);
                return [];
            }
            if (!data.key || !this._makeCodec) {
                throw new OfflineJournalError("key_unavailable");
            }
            const codec = this._makeCodec(data.key);
            const entries = await Promise.all(
                data.entries.map(async (entry) => {
                    if (entry.format !== ENTRY_FORMAT) {
                        throw new OfflineJournalError("format");
                    }
                    return viewEntry(
                        entry,
                        await codec.decrypt(entry.ciphertext),
                        data.counter.settled,
                    );
                }),
            );
            await this.assertOwner(owner);
            return entries;
        }

        list(owner) {
            return this._readEntries(owner, false);
        }

        async next(owner) {
            const [entry] = await this._readEntries(owner, true);
            return entry ?? null;
        }

        *_resolveCreate(
            { queue, placeholders, keys },
            owner,
            entry,
            dependents,
            id,
            rewriteDependency,
        ) {
            const mappingKey = ownerKey(owner, entry.key);
            if (!id) {
                yield placeholders.put(null, mappingKey);
                for (const dependent of dependents) {
                    yield queue.put({
                        ...dependent,
                        dependency: undefined,
                        state: "rejected",
                        reason: CREATE_WITHHELD,
                    });
                }
                return;
            }
            const codec = yield* this._queueCodec(keys, owner);
            const [mapping, ...rewritten] = yield Promise.all([
                codec.encrypt(id),
                ...dependents.map(async (dependent) => {
                    const value = await codec.decrypt(dependent.ciphertext);
                    return codec.encrypt(rewriteDependency(value, entry.key, id));
                }),
            ]);
            yield placeholders.put(mapping, mappingKey);
            for (const [index, dependent] of dependents.entries()) {
                yield queue.put({
                    ...dependent,
                    dependency: undefined,
                    ciphertext: rewritten[index],
                });
            }
        }

        settle(owner, key, { state, reason, resId, withheld, retryable }, { rewriteDependency } = {}) {
            safeCode(reason);
            if (
                !["retired", "rejected", "paused"].includes(state) ||
                (resId !== undefined && (!Number.isSafeInteger(resId) || resId <= 0))
            ) {
                throw new OfflineJournalError("invalid_settlement");
            }
            const resolveCreate = this._resolveCreate.bind(this);
            return this._owned(
                owner,
                ["queue", "counters", "placeholders", "keys"],
                "strict",
                function* (tables) {
                    const { queue } = tables;
                    const id = ownerKey(owner, key);
                    const entry = yield queue.get(id);
                    if (
                        !entry ||
                        entry.dependency ||
                        !["pending", "paused"].includes(entry.state)
                    ) {
                        return false;
                    }
                    const dependents = entry.creates
                        ? yield queue.index("dependency").getAll(id)
                        : [];
                    if (state === "retired") {
                        if (entry.creates) {
                            yield* resolveCreate(
                                tables,
                                owner,
                                entry,
                                dependents,
                                !withheld && resId,
                                rewriteDependency,
                            );
                        }
                        yield queue.delete(id);
                        yield* updateWatermark(tables, owner);
                    } else {
                        yield queue.put({ ...entry, state, reason, ...(retryable === true && { retryable }) });
                        for (const dependent of dependents) {
                            yield queue.put({
                                ...dependent,
                                state: state === "rejected" ? "blocked" : "paused",
                            });
                        }
                    }
                    return true;
                },
            );
        }

        discard(owner, key) {
            return this._owned(owner, ["queue", "counters"], "strict", function* (tables) {
                const { queue } = tables;
                const id = ownerKey(owner, key);
                const entry = yield queue.get(id);
                if (!entry || !["rejected", "blocked"].includes(entry.state)) {
                    return false;
                }
                if (entry.creates) {
                    for (const dependent of yield queue.index("dependency").getAllKeys(id)) {
                        yield queue.delete(dependent);
                    }
                }
                yield queue.delete(id);
                yield* updateWatermark(tables, owner);
                return true;
            });
        }

        resume(owner) {
            return this._owned(owner, ["queue"], "strict", function* ({ queue }) {
                const paused = yield queue
                    .index("state")
                    .getAll(prefix(...ownerKey(owner, "paused")));
                for (const entry of paused) {
                    yield queue.put({ ...entry, state: "pending", reason: undefined });
                }
                return paused.length;
            });
        }

        clearIfEmpty(owner, onEmpty) {
            return this._owned(
                owner,
                ["queue", "keys", "placeholders"],
                "strict",
                function* ({ queue, keys, placeholders }) {
                    const namespace = prefix(...ownerKey(owner));
                    if (yield queue.index("order").getKey(namespace)) {
                        return false;
                    }
                    const revisionKey = ownerKey(owner, "revision");
                    const revision = (yield keys.get(revisionKey)) || 0;
                    for (const slot of ["queueKey", "wrappedKey", "recoveryKey"]) {
                        yield keys.delete(keySlot(owner, slot));
                    }
                    yield keys.put(revision + 1, revisionKey);
                    yield placeholders.delete(namespace);
                    onEmpty?.();
                    return true;
                },
            );
        }

        getActiveOwner() {
            return readActiveOwner(this._db);
        }

        getShellOwner(identity, navigationAt) {
            return transact(this._db, ["scope"], "readonly", function* ({ scope }) {
                const record = yield scope.get(ACTIVE);
                const owner = activeOwner(record);
                return owner?.db === identity.db && owner.uid === identity.uid &&
                    canJoinShell(record, identity.registryHash, navigationAt) ? owner : null;
            });
        }

        activateOwner({ db, uid, registryHash }, navigationAt) {
            if (typeof db !== "string" || !db || !Number.isSafeInteger(uid) || uid <= 0) {
                throw new OfflineJournalError("invalid_owner");
            }
            return transact(this._db, ["scope", "keys"], "readwrite", function* (tables) {
                const record = yield tables.scope.get(ACTIVE);
                const previous = activeOwner(record);
                const sameIdentity = previous?.db === db && previous.uid === uid;
                const sameShell = sameIdentity && record.registryHash === registryHash;
                const now = ownerClock();
                if (record && record.transitionAt === undefined && !sameShell && navigationAt !== undefined) {
                    yield tables.scope.put({ ...record, transitionAt: now }, ACTIVE);
                    return { owner: null, previous: null };
                }
                const lastChange = Math.max(record?.transitionAt ?? 0, record?.bootAt ?? 0);
                const after = sameShell ? record.joinAfter ?? 0 : lastChange;
                if (navigationAt !== undefined && !(navigationAt > after && navigationAt <= now)) {
                    return { owner: null, previous: null };
                }
                const bootAt = navigationAt ?? now;
                if (sameShell) {
                    if (record.transitionAt === undefined || bootAt > (record.bootAt ?? 0)) {
                        yield tables.scope.put({ ...record, transitionAt: record.transitionAt ?? now, bootAt }, ACTIVE);
                    }
                    return { owner: previous, previous: null };
                }
                if (sameIdentity) {
                    yield tables.scope.delete(prefix("boot", previous.epoch));
                } else if (previous) {
                    yield* endScope(tables, previous);
                }
                const owner = sameIdentity ? previous : { db, uid, epoch: randomUUID(), state: "active" };
                yield tables.scope.put({
                    ...owner,
                    registryHash,
                    transitionAt: now,
                    joinAfter: lastChange,
                    epochAfter: sameIdentity ? record.epochAfter ?? record.joinAfter ?? 0 : lastChange,
                    bootAt,
                }, ACTIVE);
                return { owner, previous: sameIdentity ? null : previous };
            });
        }

        assertOwner(owner, { snapshot = false } = {}) {
            const check = (onMatch) => this._owned(owner, [], "readonly", function* () {
                onMatch?.(true);
                return true;
            });
            return snapshot ? new Promise((resolve, reject) => check(resolve).catch(reject)) : check();
        }

        withOwner(owner, work, registryHash) {
            return this._owned(owner, [], "readonly", function* (_tables, record) {
                if (registryHash !== undefined && record.registryHash !== registryHash) {
                    throw new OfflineJournalError("registry_changed");
                }
                return yield work();
            });
        }

        endOwner(expectedEpoch, handoff) {
            return endOwner(this._db, expectedEpoch, handoff);
        }

        endShellOwner({ db, uid }, bootEpoch, navigationAt, handoff) {
            return endMatchingOwner(this._db, (owner, record) => {
                if (owner.db !== db || owner.uid !== uid) {
                    return false;
                }
                if (bootEpoch !== null) {
                    return owner.epoch === bootEpoch;
                }
                return navigationAt > (record.epochAfter ?? record.joinAfter ?? 0);
            }, handoff);
        }

        getOwnerEnd(epoch) {
            return transact(this._db, ["scope"], "readonly", function* ({ scope }) {
                const record = yield scope.get(ACTIVE);
                if (!record || record.epoch !== epoch) {
                    return "owner_changed";
                }
                return record.state === "ended" ? record.handoff ?? "ended" : null;
            });
        }

        confirmSignOut(epoch) {
            return confirmSignOut(this._db, epoch);
        }

        setBootReady(owner, scope, ready = true, expectedGeneration) {
            return this._owned(owner, [], "readwrite", function* (tables) {
                return yield* writeBootReadiness(tables, scope, owner.epoch, ready, expectedGeneration);
            });
        }

        async isBootReady(scope, expectedEpoch) {
            return Boolean(await this.getBootReadiness(scope, expectedEpoch));
        }

        getBootReadiness(scope, expectedEpoch) {
            return getBootReadiness(this._db, scope, expectedEpoch);
        }

        async getKeys(owner) {
            const values = await this._owned(owner, ["keys"], "readonly", function* ({ keys }) {
                const revision = (yield keys.get(ownerKey(owner, "revision"))) || 0;
                const result = { revision };
                for (const slot of KEY_SLOTS) {
                    result[slot] = yield keys.get(keySlot(owner, slot));
                }
                return result;
            });
            await this.assertOwner(owner);
            return values;
        }

        updateKeys(owner, changes, expectedRevision) {
            return this._owned(owner, ["keys"], "readwrite", function* ({ keys }) {
                const revisionKey = ownerKey(owner, "revision");
                const revision = (yield keys.get(revisionKey)) || 0;
                if (revision !== expectedRevision) {
                    return false;
                }
                for (const slot of KEY_SLOTS) {
                    if (Object.hasOwn(changes, slot)) {
                        const key = keySlot(owner, slot);
                        yield changes[slot] == null
                            ? keys.delete(key)
                            : keys.put(changes[slot], key);
                    }
                }
                yield keys.put(revision + 1, revisionKey);
                return true;
            });
        }

        _writer;
        _closed = false;

        async _traceWriter() {
            if (this._closed) {
                throw new OfflineJournalError("closed");
            }
            if (!this._writer) {
                const id = randomUUID();
                let release;
                const held = new Promise((resolve) => {
                    release = resolve;
                });
                const ready = new Promise((resolve, reject) => {
                    realm.navigator.locks
                        .request(TRACE_LOCK + id, () => {
                            resolve();
                            return held;
                        })
                        .catch(reject);
                });
                this._writer = { id, ready, release };
            }
            await this._writer.ready;
            return this._writer.id;
        }

        async startTrace(owner, key) {
            const writer = await this._traceWriter();
            return this._owned(owner, ["queue", "trace"], "strict", function* ({ queue, trace }) {
                const head = yield queue.index("state").get(prefix(...ownerKey(owner, "pending")));
                if (!head || head.key !== key || head.dependency) {
                    return null;
                }
                const record = {
                    db: owner.db,
                    uid: owner.uid,
                    epoch: owner.epoch,
                    writer,
                    key,
                    attempt: randomUUID(),
                    trace_id: randomUUID().replaceAll("-", ""),
                    span_id: randomUUID().replaceAll("-", "").slice(0, 16),
                    startedAt: Date.now(),
                };
                yield trace.add(record);
                yield* pruneTraces(trace, owner);
                if (!head.attempted) {
                    yield queue.put({ ...head, attempted: true });
                }
                return {
                    attempt: record.attempt,
                    trace_id: record.trace_id,
                    span_id: record.span_id,
                    resend: head.attempted,
                };
            });
        }

        finishTrace(owner, attempt, { outcome, acknowledged = false }) {
            safeCode(outcome);
            if (!outcome || typeof acknowledged !== "boolean") {
                throw new OfflineJournalError("invalid_trace_outcome");
            }
            return this._owned(owner, ["trace"], "strict", function* ({ trace }) {
                const row = yield trace.index("attempt").get(ownerKey(owner, attempt));
                if (!row || row.epoch !== owner.epoch || row.endedAt !== undefined) {
                    return false;
                }
                yield trace.put({ ...row, endedAt: Date.now(), outcome, acknowledged });
                return true;
            });
        }

        async listTraces(owner) {
            const rows = await this._owned(owner, ["trace"], "readonly", function* ({ trace }) {
                return yield trace.index("owner").getAll(ownerKey(owner));
            });
            await this.assertOwner(owner);
            return rows;
        }

        async markInterrupted(owner) {
            const rows = (await this.listTraces(owner)).filter((row) => row.endedAt === undefined);
            if (!rows.length) {
                return 0;
            }
            const { held } = await realm.navigator.locks.query();
            const live = new Set(held.map((lock) => lock.name));
            return this._owned(owner, ["trace"], "strict", function* ({ trace }) {
                let count = 0;
                for (const row of rows) {
                    if (row.epoch === owner.epoch && live.has(TRACE_LOCK + row.writer)) {
                        continue;
                    }
                    const current = yield trace.get(row.id);
                    if (current && current.endedAt === undefined) {
                        yield trace.put({
                            ...current,
                            endedAt: Date.now(),
                            outcome: "interrupted",
                            acknowledged: false,
                        });
                        count++;
                    }
                }
                return count;
            });
        }

        close() {
            this._closed = true;
            this._db.close();
            this._writer?.release();
        }
    }

    function getBootReadiness(db, scopeName, expectedEpoch) {
        return transact(db, ["scope"], "readonly", function* ({ scope }) {
            const record = yield scope.get(ACTIVE);
            const owner = activeOwner(record);
            if (owner?.epoch === expectedEpoch) {
                const ready = yield scope.get(["boot", owner.epoch, scopeName]);
                if (ready === true || ready?.registryHash === record.registryHash) {
                    return ready;
                }
            }
        });
    }

    function* writeBootReadiness({ scope }, name, epoch, ready, expectedGeneration) {
        if (ready && ready !== true && ready.registryHash !== (yield scope.get(ACTIVE)).registryHash) {
            return false;
        }
        const key = ["boot", epoch, name];
        if (expectedGeneration !== undefined) {
            const current = yield scope.get(key);
            if ((current?.generation ?? null) !== expectedGeneration) {
                return false;
            }
        }
        yield ready ? scope.put(ready, key) : scope.delete(key);
        return true;
    }

    async function openOfflineJournal({ makeCodec, onVersionChange } = {}) {
        const db = await openDatabase(false);
        const journal = new OfflineJournal(db, makeCodec);
        db.onversionchange = (event) => {
            journal.close();
            onVersionChange?.(event);
        };
        db.onclose = () => journal.close();
        return journal;
    }

    async function workerOperation(work, fallback) {
        let db;
        try {
            db = await openDatabase(true);
            return await work(db);
        } catch {
            return fallback;
        } finally {
            db?.close();
        }
    }

    if (typeof realm.odoo?.define === "function") {
        realm.odoo.define("@web/core/offline/offline_journal", [], () => ({
            openOfflineJournal,
            OfflineJournalError,
        }));
    } else if (typeof realm.importScripts === "function") {
        realm.odooOfflineJournal = Object.freeze({
            getActiveOwner: () => workerOperation(readActiveOwner, null),
            isBootReady: (scope, epoch) =>
                workerOperation(async (db) => Boolean(await getBootReadiness(db, scope, epoch)), false),
            getBootReadiness: (scope, epoch) =>
                workerOperation((db) => getBootReadiness(db, scope, epoch), null),
            invalidateBootReadiness: (name, epoch, generation) =>
                workerOperation((db) => transact(db, ["scope"], "readwrite", function* ({ scope }) {
                    if (activeOwner(yield scope.get(ACTIVE))?.epoch === epoch) {
                        return yield* writeBootReadiness({ scope }, name, epoch, false, generation);
                    }
                }), false),
            endOwner: (epoch, handoff) => workerOperation((db) => endOwner(db, epoch, handoff), false),
            confirmSignOut: (epoch, allowPending) =>
                workerOperation((db) => confirmSignOut(db, epoch, allowPending), false),
            isInactiveEpoch: (epoch) =>
                workerOperation(
                    (db) => transact(db, ["scope"], "readonly", function* ({ scope }) {
                        const owner = yield scope.get(ACTIVE);
                        return Boolean(owner && (owner.epoch !== epoch || owner.state === "ended"));
                    }),
                    false,
                ),
        });
    }
})(globalThis);
