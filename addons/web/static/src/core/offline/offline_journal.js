// @odoo-module ignore

(function (realm) {
    "use strict";

    const DATABASE = "offline_queue";
    const VERSION = 3;
    const ENTRY_FORMAT = 2;
    const PREMERGE_ENTRY_FORMAT = 3;
    const LEGACY_PROTOCOL = 1;
    const MAX_SEQUENCE = 2147483647;
    const TRACE_LIMIT = 1000;
    const PROJECTION_WINDOW = 256;
    const PROJECTION_BATCH = 64;
    const TRACE_LOCK = "offline-keyed-trace:";
    const CREATE_WITHHELD = "create_withheld";
    const STORES = ["queue", "counters", "placeholders", "scope", "trace"];
    const ACTIVE = ["active"];
    const KEY_SLOTS = ["readKey", "queueKey", "wrappedKey", "recoveryKey"];
    const EPOCH_SLOTS = new Set(["readKey", "queueKey", "mappingKey", "queueGeneration"]);
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const ENTRY_STATES = new Set(["pending", "paused", "rejected", "blocked"]);

    function randomUUID() {
        const bytes = realm.crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
            16,
            20
        )}-${hex.slice(20)}`;
    }

    class OfflineJournalError extends Error {
        constructor(code) {
            super(code);
            this.name = "OfflineJournalError";
            this.code = code;
        }
    }

    function migrateKeySlots(db, transaction) {
        const scope = transaction.objectStore("scope");
        const request = transaction.objectStore("keys").openCursor();
        request.onsuccess = () => {
            const cursor = request.result;
            if (cursor) {
                scope.add(cursor.value, ["key", ...cursor.primaryKey]);
                cursor.continue();
            } else {
                db.deleteObjectStore("keys");
            }
        };
    }

    function migratePremergeV2(transaction) {
        const scope = transaction.objectStore("scope");
        const active = scope.get(ACTIVE);
        active.onsuccess = () => {
            const record = active.result;
            if (record && record.transitionAt === undefined) {
                scope.put(
                    {
                        ...record,
                        bootAt: record.boundAt ?? 0,
                        transitionAt: record.fencedThrough ?? 0,
                        ...(record.resumeNotice && { handoff: "signed_out" }),
                    },
                    ACTIVE
                );
            }
        };
        const request = transaction.objectStore("queue").openCursor();
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
                return;
            }
            const entry = cursor.value;
            if (entry.format === 1 && entry.v === undefined) {
                cursor.update({ ...entry, format: PREMERGE_ENTRY_FORMAT, v: LEGACY_PROTOCOL });
            }
            cursor.continue();
        };
    }

    function migrate(db, transaction, oldVersion) {
        if (oldVersion === 0) {
            const queue = db.createObjectStore("queue", { keyPath: ["db", "uid", "key"] });
            queue.createIndex("order", ["db", "uid", "seq"], { unique: true });
            queue.createIndex("state", ["db", "uid", "state", "seq"]);
            queue.createIndex("dependency", ["db", "uid", "dependency"]);
            for (const name of ["counters", "placeholders", "scope"]) {
                db.createObjectStore(name);
            }
            const trace = db.createObjectStore("trace", { keyPath: "id", autoIncrement: true });
            trace.createIndex("owner", ["db", "uid"]);
            trace.createIndex("attempt", ["db", "uid", "attempt"], { unique: true });
        } else if (db.objectStoreNames.contains("keys")) {
            if (oldVersion === 2) {
                migratePremergeV2(transaction);
            }
            migrateKeySlots(db, transaction);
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
                    try {
                        migrate(request.result, request.transaction, oldVersion);
                    } catch {
                        request.transaction.abort();
                    }
                }
            };
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const db = request.result;
                const legacy = existingOnly && (db.version === 1 || db.version === 2);
                const stores = db.version === 1 ? [...STORES, "keys"] : STORES;
                if (
                    blocked ||
                    (!legacy && db.version !== VERSION) ||
                    !stores.every((name) => db.objectStoreNames.contains(name))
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
            function abort(error) {
                try {
                    tx.abort();
                    failure = error;
                } catch (abortError) {
                    if (abortError.name !== "InvalidStateError") {
                        throw abortError;
                    }
                }
            }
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
                    abort(error);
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
                    }
                );
                // WebCrypto completes on another task, after an idle transaction could commit.
                const keepAlive = () => {
                    tables.scope.get(ACTIVE).onsuccess = () => {
                        if (!outcome) {
                            keepAlive();
                        } else if ("error" in outcome) {
                            abort(outcome.error);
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

    function keySlot(owner, slot, legacy = false) {
        const key = ownerKey(owner, slot, ...(EPOCH_SLOTS.has(slot) ? [owner.epoch] : []));
        return legacy ? key : ["key", ...key];
    }

    function* bumpKeyRevision(scope, owner) {
        const slot = keySlot(owner, "revision");
        const revision = (yield scope.get(slot)) || 0;
        yield scope.put(revision + 1, slot);
    }

    function isUUID(value) {
        return typeof value === "string" && UUID.test(value);
    }

    function activeOwner(record) {
        const { state, db, uid, epoch } = record ?? {};
        if (
            state !== "active" ||
            typeof db !== "string" ||
            !db ||
            !Number.isSafeInteger(uid) ||
            uid <= 0 ||
            !isUUID(epoch)
        ) {
            return null;
        }
        return { db, uid, epoch, state };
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
                left.uid === right.uid
        );
    }

    function* requireActiveOwner(scope, owner) {
        const record = yield scope.get(ACTIVE);
        if (!sameOwner(activeOwner(record), owner)) {
            throw new OfflineJournalError("owner_changed");
        }
        return record;
    }

    function ownerClock() {
        return realm.performance.timeOrigin + realm.performance.now();
    }

    function canJoinShell(record, registryHash, navigationAt) {
        return record.registryHash === registryHash && navigationAt > (record.joinAfter ?? 0);
    }

    function* deleteIfPresent(store, key) {
        if ((yield store.getKey(key)) !== undefined) {
            yield store.delete(key);
        }
    }

    function* endScope({ scope, keys, placeholders }, owner, handoff, resumeNotice = false) {
        yield scope.put(
            { ...owner, state: "ended", transitionAt: ownerClock(), handoff, resumeNotice },
            ACTIVE
        );
        yield* deleteIfPresent(scope, prefix("boot", owner.epoch));
        yield scope.delete(prefix("intake", owner.epoch));
        yield* deleteIfPresent(scope, ["sender-hold", owner.epoch]);
        const keyStore = keys ?? scope;
        for (const slot of EPOCH_SLOTS) {
            if (slot !== "queueGeneration" || !keys) {
                yield* deleteIfPresent(keyStore, keySlot(owner, slot, Boolean(keys)));
            }
        }
        if (!keys) {
            yield* deleteIfPresent(placeholders, prefix(...ownerKey(owner)));
        }
    }

    function endMatchingOwner(db, matches, handoff, beforeOwnerTransition) {
        const expired = handoff === "signed_out";
        const stores = [
            "scope",
            "placeholders",
            ...(db.objectStoreNames.contains("keys") ? ["keys"] : []),
        ];
        if (expired) {
            stores.push("queue", "counters");
        }
        return transact(db, stores, "readwrite", function* (tables) {
            const record = yield tables.scope.get(ACTIVE);
            const owner = activeOwner(record);
            if (!owner || !matches(owner, record)) {
                return null;
            }
            const resumeNotice = expired && (yield* pauseExpiredOwner(tables, owner));
            yield* endScope(tables, owner, handoff, resumeNotice);
            beforeOwnerTransition?.();
            return owner;
        });
    }

    function* pauseExpiredOwner(tables, owner) {
        const state = tables.queue.index("state");
        const range = prefix(...ownerKey(owner, "pending"));
        const changed = [];
        let pending;
        while ((pending = yield state.getAll(range, PROJECTION_BATCH)).length) {
            for (const entry of pending) {
                yield* updateEntry(
                    tables,
                    owner,
                    { ...entry, state: "paused", reason: "session_expired" },
                    changed
                );
            }
            yield* recordProjectionChange(tables.counters, owner, changed.splice(0));
        }
        return Boolean(yield state.getKey(prefix(...ownerKey(owner, "paused"))));
    }

    async function endOwner(db, expectedEpoch, handoff, beforeOwnerTransition) {
        return Boolean(
            await endMatchingOwner(
                db,
                (owner) => owner.epoch === expectedEpoch,
                handoff,
                beforeOwnerTransition
            )
        );
    }

    function matchesEndingShell(owner, record, { db, uid }, bootEpoch, navigationAt) {
        return (
            owner?.db === db &&
            owner.uid === uid &&
            (bootEpoch !== null
                ? owner.epoch === bootEpoch
                : navigationAt > (record.epochAfter ?? record.joinAfter ?? 0))
        );
    }

    function confirmSignOut(db, epoch, allowPending = true) {
        return transact(db, ["scope"], "readwrite", function* ({ scope }) {
            const record = yield scope.get(ACTIVE);
            if (
                record?.epoch !== epoch ||
                record.state !== "ended" ||
                record.handoff === "signed_out" ||
                (!allowPending && record.handoff === "logout_pending")
            ) {
                return false;
            }
            yield scope.put({ ...record, handoff: "signed_out" }, ACTIVE);
            return true;
        });
    }

    function hasReplayableFormat({ format, v }) {
        return (
            format === ENTRY_FORMAT || (format === PREMERGE_ENTRY_FORMAT && v === LEGACY_PROTOCOL)
        );
    }

    function* updateWatermark({ counters, queue, scope }, owner, unrecordedTrace) {
        const key = ownerKey(owner);
        const counter = yield counters.get(key);
        const first = yield queue.index("order").openCursor(prefix(...key));
        const settled =
            first && !hasReplayableFormat(first.value)
                ? counter.settled
                : Math.max(counter.settled, first ? first.value.seq - 1 : counter.seq);
        let retiredTraces;
        if (unrecordedTrace) {
            const { id, attempt } = unrecordedTrace;
            const prunedThrough = (yield scope.get(traceOutcomeSlot(owner))) ?? 0;
            if (id > prunedThrough) {
                retiredTraces = Object.fromEntries(
                    Object.entries(counter.retiredTraces ?? {}).filter(
                        ([id]) => Number(id) > prunedThrough
                    )
                );
                retiredTraces[id] = { attempt, epoch: owner.epoch, endedAt: Date.now() };
            }
        }
        if (settled > counter.settled || retiredTraces) {
            yield counters.put(
                { ...counter, settled, ...(retiredTraces && { retiredTraces }) },
                key
            );
        }
        return settled;
    }

    function* pendingHead(queue, owner, counter) {
        const range = prefix(...ownerKey(owner));
        const order = queue.index("order");
        const size = yield queue.count(range);
        if (!size) {
            return null;
        }
        const first = yield order.openCursor(range);
        if (
            !first ||
            !hasReplayableFormat(first.value) ||
            first.key[2] !== counter?.settled + 1 ||
            (yield order.count(range)) !== size
        ) {
            throw new OfflineJournalError("entry_unreadable");
        }
        return yield queue.index("state").get(prefix(...ownerKey(owner, "pending")));
    }

    function reportTracePruneFailure(error) {
        if (error.code !== "owner_changed") {
            console.warn("offline_queue: trace_prune_failed", { error: error.name });
        }
    }

    function traceOutcomeSlot(owner, ...parts) {
        return ownerKey(owner, "trace-outcome", ...parts);
    }

    function* pruneTraces({ scope, trace }, owner) {
        const index = trace.index("owner");
        const key = ownerKey(owner);
        const excess = (yield index.count(key)) - TRACE_LIMIT;
        if (excess > 0) {
            const oldest = yield index.getAllKeys(key, excess);
            for (const id of oldest) {
                yield trace.delete(id);
            }
            const slot = traceOutcomeSlot(owner);
            const through = oldest.at(-1);
            yield scope.delete(realm.IDBKeyRange.bound(slot, [...slot, through, []], true, true));
            yield scope.put(through, slot);
        }
    }

    function* readRetry(queue, owner, codec, counter, { key, name, canRetry }) {
        const original = yield queue.get(ownerKey(owner, key));
        if (original?.state !== "rejected" || original.reason === CREATE_WITHHELD) {
            throw new OfflineJournalError("retry_failed");
        }
        const value = yield decodeEntry(codec, original, counter);
        if (
            value.name !== name ||
            canRetry?.(viewEntry(original, value, counter.settled)) === false
        ) {
            throw new OfflineJournalError("retry_failed");
        }
        return { original, value };
    }

    async function relinkRetry(codec, original, replacement, dependents, rewriteDependency) {
        return Promise.all(
            dependents.map(async (dependent) => {
                const value = await decodeEntry(codec, dependent);
                return rewriteEntry(
                    codec,
                    dependent,
                    rewriteDependency(value, original.key, replacement.key),
                    {
                        dependency: replacement.key,
                        state: "blocked",
                    }
                );
            })
        );
    }

    function* assertNoPendingConflict(queue, owner, codec, value, pendingStateTargets) {
        const targets = new Set(pendingStateTargets?.(value));
        if (!targets.size) {
            return;
        }
        const index = queue.index("state");
        for (const state of ["pending", "paused"]) {
            const entries = yield index.getAll(prefix(...ownerKey(owner, state)));
            for (const entry of entries) {
                const pending = yield decodeEntry(codec, entry);
                if (
                    pending.name === value.name &&
                    pendingStateTargets(pending).some((id) => targets.has(id))
                ) {
                    throw new OfflineJournalError("pending_state_action");
                }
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

    function isRecord(value) {
        return value !== null && typeof value === "object" && !Array.isArray(value);
    }

    function isSequence(value) {
        return Number.isInteger(value) && value > 0 && value <= MAX_SEQUENCE;
    }

    function placeholderSlot(owner, key) {
        return ownerKey(owner, owner.epoch, key);
    }

    async function readMapping(codec, ciphertext, slot) {
        let data;
        try {
            data = await codec.decrypt(ciphertext);
        } catch {
            throw new OfflineJournalError("entry_unreadable");
        }
        const id = data?.id;
        if (
            JSON.stringify(data?.slot) !== JSON.stringify(slot) ||
            (id !== null && (!Number.isSafeInteger(id) || id <= 0))
        ) {
            throw new OfflineJournalError("entry_unreadable");
        }
        return id;
    }

    function entryIdentity({
        db,
        uid,
        epoch,
        format,
        v,
        key,
        journal,
        seq,
        time,
        dependency,
        creates,
    }) {
        return [db, uid, epoch, format, v, key, journal, seq, time, dependency ?? null, creates];
    }

    function hasValidEntryIdentity({ format, v, epoch, key, journal, seq }) {
        return (
            hasReplayableFormat({ format, v }) &&
            isSequence(v) &&
            isUUID(epoch) &&
            isUUID(key) &&
            isUUID(journal) &&
            isSequence(seq)
        );
    }

    function validEntry({
        epoch,
        key,
        journal,
        format,
        v,
        seq,
        time,
        dependency,
        creates,
        attempted,
        state,
    }) {
        return (
            hasValidEntryIdentity({ format, v, epoch, key, journal, seq }) &&
            Number.isSafeInteger(time) &&
            time >= 0 &&
            time <= 253402300799999 &&
            (dependency === undefined || (isUUID(dependency) && !creates && dependency !== key)) &&
            typeof creates === "boolean" &&
            typeof attempted === "boolean" &&
            ENTRY_STATES.has(state)
        );
    }

    function isOperationRequest(request) {
        return (
            typeof request?.url === "string" &&
            request.url.startsWith("/") &&
            !request.url.startsWith("//") &&
            isRecord(request.params)
        );
    }

    function isNamedIntake(intake, name) {
        return ["online", "offline"].includes(intake) && typeof name === "string" && Boolean(name);
    }

    function validValue(value) {
        if (!isRecord(value)) {
            return false;
        }
        const { intake, name, request } = value;
        return intake === undefined || (isNamedIntake(intake, name) && isOperationRequest(request));
    }

    function sealEntry(codec, entry, value) {
        return codec.encrypt({ identity: entryIdentity(entry), value });
    }

    async function rewriteEntry(codec, entry, value, changes) {
        const updated = { ...entry, ...changes, format: ENTRY_FORMAT };
        updated.ciphertext = await sealEntry(codec, updated, value);
        return updated;
    }

    async function decodeEntry(codec, entry, counter) {
        try {
            if (
                validEntry(entry) &&
                (!counter ||
                    (counter.journal === entry.journal &&
                        entry.seq > counter.settled &&
                        entry.seq <= counter.seq))
            ) {
                const decoded = await codec.decrypt(entry.ciphertext);
                if (entry.format === PREMERGE_ENTRY_FORMAT) {
                    if (decoded?.intake !== undefined && validValue(decoded)) {
                        return decoded;
                    }
                } else if (
                    validValue(decoded?.value) &&
                    JSON.stringify(decoded.identity) === JSON.stringify(entryIdentity(entry))
                ) {
                    return decoded.value;
                }
            }
        } catch {
            // Unreadable rows must not expose codec errors or unverified metadata.
        }
        throw new OfflineJournalError("entry_unreadable");
    }

    function viewEntry({ ciphertext, attemptMarker, ...entry }, value, settled) {
        return { ...entry, value, settled };
    }

    function intakeSlot(owner, companyIds, registryHash) {
        return ["intake", owner.epoch, registryHash, ...companyIds];
    }

    function projectionKey(owner, ...parts) {
        return ownerKey(owner, "projection", ENTRY_FORMAT, ...parts);
    }

    function* projectRow(counters, owner, entry, routing, name) {
        const key = projectionKey(owner, "rows", entry.key);
        const previous = yield counters.get(key);
        if (!previous && (!name || entry.state === "retired")) {
            return false;
        }
        if (entry.state === "retired") {
            yield counters.delete(key);
            yield counters.delete(projectionKey(owner, "order", previous.name, previous.seq));
            return true;
        }
        const { key: id, seq, time, state, reason, dependency, creates } = entry;
        name ??= previous.name;
        const header = { key: id, seq, time, state, reason, dependency, creates, name };
        yield counters.put({ ...header, routing: routing ?? previous.routing }, key);
        if (!previous) {
            yield counters.put(id, projectionKey(owner, "order", name, seq));
        }
        return header;
    }

    function* recordProjectionChange(counters, owner, keys) {
        if (!keys.length) {
            return;
        }
        const revisionKey = projectionKey(owner, "revision");
        const revision = ((yield counters.get(revisionKey)) ?? 0) + 1;
        yield counters.put(revision, revisionKey);
        yield counters.put(keys, projectionKey(owner, "changes", revision));
        if (revision > PROJECTION_WINDOW) {
            yield counters.delete(projectionKey(owner, "changes", revision - PROJECTION_WINDOW));
        }
        return revision;
    }

    function* projectIntake(counters, owner, entry, value, codec, project) {
        if (project) {
            const route = project(value, entry.creates);
            const routing = yield codec.encrypt(route);
            const header = yield* projectRow(counters, owner, entry, routing, value.name);
            return { ...header, route };
        }
        return false;
    }

    function* updateEntry(tables, owner, entry, changed) {
        if (entry.state === "retired") {
            yield tables.queue.delete(ownerKey(owner, entry.key));
        } else {
            yield tables.queue.put(entry);
        }
        if (yield* projectRow(tables.counters, owner, entry)) {
            changed.push(entry.key);
        }
    }

    function* putProjectedEntry(tables, owner, entry, codec, project, changed) {
        yield tables.queue.put(entry);
        const value = project && (yield decodeEntry(codec, entry));
        if (
            value
                ? yield* projectIntake(tables.counters, owner, entry, value, codec, project)
                : yield* projectRow(tables.counters, owner, entry)
        ) {
            changed.push(entry.key);
        }
    }

    class OfflineJournal {
        _db;
        _makeCodec;
        _queueHandoff;

        constructor(db, makeCodec, beforeOwnerTransition) {
            this._db = db;
            this._makeCodec = makeCodec;
            this._beforeOwnerTransition = beforeOwnerTransition;
        }

        _owned(owner, stores, mode, work) {
            return transact(this._db, ["scope", ...stores], mode, function* (tables) {
                const record = yield* requireActiveOwner(tables.scope, owner);
                return yield* work(tables, record);
            });
        }

        _rememberQueueHandoff(owner, { queueKey, wrappedKey, generation }) {
            if (
                !this._closed &&
                queueKey?.extractable === false &&
                wrappedKey &&
                (!sameOwner(this._queueHandoff?.owner, owner) ||
                    generation >= this._queueHandoff.generation)
            ) {
                this._queueHandoff = { owner: { ...owner }, queueKey, wrappedKey, generation };
            }
        }

        _getQueueHandoff(owner, generation) {
            const pair = this._queueHandoff;
            return sameOwner(pair?.owner, owner) && pair.generation === generation ? pair : null;
        }

        forgetQueueHandoff(epoch) {
            if (this._queueHandoff?.owner.epoch === epoch) {
                this._queueHandoff = undefined;
            }
        }

        *_queueCodec(scope, owner, queue) {
            const keySlotForOwner = keySlot(owner, "queueKey");
            let key = yield scope.get(keySlotForOwner);
            if (!key || !this._makeCodec || (queue && key.extractable !== false)) {
                throw new OfflineJournalError(queue ? "intake_key_unavailable" : "key_unavailable");
            }
            if (queue) {
                const wrappedSlot = keySlot(owner, "wrappedKey");
                if (!(yield scope.getKey(wrappedSlot))) {
                    const generation = (yield scope.get(keySlot(owner, "queueGeneration"))) ?? 0;
                    const pair = this._getQueueHandoff(owner, generation);
                    if (!pair || (yield queue.getKey(prefix(...ownerKey(owner))))) {
                        throw new OfflineJournalError("intake_key_unavailable");
                    }
                    key = pair.queueKey;
                    yield scope.put(key, keySlotForOwner);
                    yield scope.put(pair.wrappedKey, wrappedSlot);
                    yield* bumpKeyRevision(scope, owner);
                }
            }
            return this._makeCodec(key);
        }

        *_mappingCodec(scope, owner, create = false) {
            const slot = keySlot(owner, "mappingKey");
            let key = yield scope.get(slot);
            if (!key && create) {
                key = yield realm.crypto.subtle.generateKey(
                    { name: "AES-GCM", length: 256 },
                    false,
                    ["encrypt", "decrypt"]
                );
                yield scope.put(key, slot);
            }
            if (!key) {
                throw new OfflineJournalError("entry_unreadable");
            }
            return this._makeCodec(key);
        }

        /**
         * Accepts a change only after its strict commit. Rejects without accepting it
         * if a prerequisite fails or the transaction does not commit.
         */
        async intake(
            owner,
            { value, dependency, creates = false, v = LEGACY_PROTOCOL },
            {
                assured,
                onBusy,
                rewriteDependency,
                pendingStateTargets,
                retryKey,
                canRetry,
                project,
                intakeScope,
            } = {}
        ) {
            const time = Date.now();
            if (!(typeof assured === "function" ? assured() : assured)) {
                throw new OfflineJournalError("not_ready");
            }
            onBusy?.();
            const traceCount = this._owned(owner, ["trace"], "readonly", function* ({ trace }) {
                return yield trace.index("owner").count(ownerKey(owner));
            }).catch(reportTracePruneFailure);
            const codecFor = this._queueCodec.bind(this);
            const mappingCodecFor = this._mappingCodec.bind(this);
            const accepted = await this._owned(
                owner,
                ["queue", "counters", "placeholders"],
                "strict",
                function* ({ queue, counters, placeholders, scope }) {
                    if (
                        (yield scope.get(["sender-hold", owner.epoch])) ||
                        (intakeScope &&
                            !(yield scope.get(
                                intakeSlot(owner, intakeScope.companyIds, intakeScope.registryHash)
                            ))?.ready)
                    ) {
                        throw new OfflineJournalError("not_ready");
                    }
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
                    const codec = yield* codecFor(scope, owner, queue);
                    let original;
                    if (retryKey) {
                        const retry = yield* readRetry(queue, owner, codec, counter, {
                            key: retryKey,
                            name: value.name,
                            canRetry,
                        });
                        original = retry.original;
                        value =
                            value.intake === undefined
                                ? retry.value
                                : { ...retry.value, intake: value.intake };
                        ({ dependency, creates } = original);
                    }
                    let state = "pending";
                    let reason;
                    if (dependency) {
                        const slot = placeholderSlot(owner, dependency);
                        const mapping = yield placeholders.get(slot);
                        if (mapping !== undefined) {
                            const mappingCodec = yield* mappingCodecFor(scope, owner);
                            const id = yield readMapping(mappingCodec, mapping, slot);
                            if (id === null) {
                                state = "rejected";
                                reason = CREATE_WITHHELD;
                            } else {
                                value = rewriteDependency(value, dependency, id);
                            }
                            dependency = undefined;
                        } else {
                            const parent = yield queue.get(ownerKey(owner, dependency));
                            if (!parent || creates) {
                                throw new OfflineJournalError("unknown_dependency");
                            }
                            yield decodeEntry(codec, parent, counter);
                            if (!parent.creates) {
                                throw new OfflineJournalError("unknown_dependency");
                            }
                            if (parent.state === "rejected") {
                                state = "blocked";
                            } else if (parent.state === "paused") {
                                state = "paused";
                            }
                        }
                    }
                    yield* assertNoPendingConflict(queue, owner, codec, value, pendingStateTargets);
                    const hadBacklog = Boolean(yield index.getKey(prefix(...namespace)));
                    const entry = {
                        db: owner.db,
                        uid: owner.uid,
                        epoch: owner.epoch,
                        format: ENTRY_FORMAT,
                        v,
                        key: randomUUID(),
                        journal: counter.journal,
                        seq: counter.seq + 1,
                        time,
                        state,
                        reason,
                        dependency,
                        creates,
                        attempted: false,
                    };
                    if (!validEntry(entry) || !validValue(value)) {
                        throw new OfflineJournalError("invalid_entry");
                    }
                    entry.ciphertext = yield sealEntry(codec, entry, value);
                    const originalId = original && ownerKey(owner, original.key);
                    const dependents = original?.creates
                        ? yield queue.index("dependency").getAll(originalId)
                        : [];
                    const relinked = dependents.length
                        ? yield relinkRetry(codec, original, entry, dependents, rewriteDependency)
                        : [];
                    if (typeof assured === "function" && !assured()) {
                        throw new OfflineJournalError("not_ready");
                    }
                    onBusy?.();
                    yield queue.add(entry);
                    const row = yield* projectIntake(counters, owner, entry, value, codec, project);
                    const changed = row ? [entry.key] : [];
                    yield counters.put({ ...counter, seq: entry.seq }, namespace);
                    let settled = counter.settled;
                    if (original) {
                        for (const dependent of relinked) {
                            yield* putProjectedEntry(
                                { queue, counters },
                                owner,
                                dependent,
                                codec,
                                project,
                                changed
                            );
                        }
                        yield* updateEntry(
                            { queue, counters },
                            owner,
                            { ...original, state: "retired" },
                            changed
                        );
                        settled = yield* updateWatermark({ queue, counters }, owner);
                    }
                    const revision = yield* recordProjectionChange(counters, owner, changed);
                    return {
                        ...viewEntry(entry, value, settled),
                        hadBacklog,
                        ...(row && !original && { projection: { revision, row } }),
                    };
                }
            );
            void traceCount
                .then((count) => {
                    if (!this._closed && count > TRACE_LIMIT) {
                        return this._owned(owner, ["trace"], "strict", function* (tables) {
                            yield* pruneTraces(tables, owner);
                        });
                    }
                })
                .catch(reportTracePruneFailure);
            return accepted;
        }

        journalState(owner) {
            return this._owned(owner, ["counters"], "readonly", function* ({ counters }) {
                const counter = yield counters.get(ownerKey(owner));
                if (!counter) {
                    return null;
                }
                const { journal, seq, settled } = counter;
                return { journal, seq, settled };
            });
        }

        async _readEntries(owner, onlyNext, selectedKeys) {
            const data = await this._owned(
                owner,
                ["queue", "counters"],
                "readonly",
                function* ({ queue, counters, scope }) {
                    const counter = yield counters.get(ownerKey(owner));
                    let entries;
                    if (onlyNext) {
                        const entry = yield* pendingHead(queue, owner, counter);
                        entries = entry ? [entry] : [];
                    } else if (selectedKeys) {
                        entries = [];
                        for (const key of new Set(selectedKeys)) {
                            const entry = yield queue.get(ownerKey(owner, key));
                            if (entry) {
                                entries.push(entry);
                            }
                        }
                    } else {
                        entries = yield queue.getAll(prefix(...ownerKey(owner)));
                    }
                    if (!entries.length) {
                        return null;
                    }
                    return {
                        entries,
                        counter,
                        key: yield scope.get(keySlot(owner, "queueKey")),
                    };
                }
            );
            if (!data) {
                await this.assertOwner(owner);
                return [];
            }
            if (!data.key || !this._makeCodec) {
                throw new OfflineJournalError("key_unavailable");
            }
            const codec = this._makeCodec(data.key);
            const entries = [];
            let unreadableCount = 0;
            const decoded = await Promise.allSettled(
                data.entries.map(async (entry) => {
                    const value = await decodeEntry(codec, entry, data.counter ?? {});
                    return viewEntry(entry, value, data.counter.settled);
                })
            );
            await this.assertOwner(owner);
            for (const result of decoded) {
                if (result.status === "fulfilled") {
                    entries.push(result.value);
                } else if (onlyNext || result.reason?.code !== "entry_unreadable") {
                    throw result.reason;
                } else {
                    unreadableCount++;
                }
            }
            if (unreadableCount) {
                Object.defineProperty(entries, "unreadableCount", { value: unreadableCount });
                console.warn("offline_queue: entry_unreadable", { count: unreadableCount });
            }
            return entries.sort((left, right) => left.seq - right.seq);
        }

        list(owner, { keys } = {}) {
            return this._readEntries(owner, false, keys);
        }

        async prepareProjection(owner, projectFor) {
            const checkpoint = projectionKey(owner, "backfill");
            const current = await this._owned(
                owner,
                ["counters", "queue"],
                "readonly",
                function* ({ counters, queue }) {
                    return (
                        (yield counters.get(checkpoint)) === true ||
                        !(yield queue.index("order").getKey(prefix(...ownerKey(owner))))
                    );
                }
            );
            if (current) {
                return;
            }
            const codecFor = this._queueCodec.bind(this);
            let complete = false;
            while (!complete) {
                complete = await this._owned(
                    owner,
                    ["queue", "counters"],
                    "strict",
                    function* ({ queue, counters, scope }) {
                        const after = yield counters.get(checkpoint);
                        if (after === true) {
                            return true;
                        }
                        const order = queue.index("order");
                        const records = yield order.getAll(
                            realm.IDBKeyRange.bound(
                                ownerKey(owner, after ?? 0),
                                ownerKey(owner, []),
                                true,
                                true
                            ),
                            PROJECTION_BATCH
                        );
                        const counter = yield counters.get(ownerKey(owner));
                        let codec;
                        const changed = [];
                        for (const entry of records) {
                            if (
                                !hasReplayableFormat(entry) ||
                                (yield counters.getKey(projectionKey(owner, "rows", entry.key)))
                            ) {
                                continue;
                            }
                            codec ??= yield* codecFor(scope, owner);
                            const value = yield decodeEntry(codec, entry, counter ?? {}).catch(
                                (error) => {
                                    if (error.code !== "entry_unreadable") {
                                        throw error;
                                    }
                                    return null;
                                }
                            );
                            if (!value) {
                                continue;
                            }
                            const project = projectFor(value.name);
                            if (
                                yield* projectIntake(counters, owner, entry, value, codec, project)
                            ) {
                                changed.push(entry.key);
                            }
                        }
                        yield* recordProjectionChange(counters, owner, changed);
                        const done = records.length < PROJECTION_BATCH;
                        if (records.length) {
                            yield counters.put(done || records.at(-1).seq, checkpoint);
                        } else if (after) {
                            yield counters.put(true, checkpoint);
                        }
                        return done;
                    }
                );
            }
        }

        async projection(owner, after) {
            const data = await this._owned(
                owner,
                ["counters"],
                "readonly",
                function* ({ counters, scope }) {
                    const revision = (yield counters.get(projectionKey(owner, "revision"))) ?? 0;
                    const reset =
                        after == null || after > revision || revision - after > PROJECTION_WINDOW;
                    let rows;
                    if (reset) {
                        rows = yield counters.getAll(prefix(...projectionKey(owner, "rows")));
                    } else if (after === revision) {
                        rows = [];
                    } else {
                        const changes = yield counters.getAll(
                            realm.IDBKeyRange.bound(
                                projectionKey(owner, "changes", after + 1),
                                projectionKey(owner, "changes", revision)
                            )
                        );
                        rows = [];
                        for (const key of new Set(changes.flat())) {
                            rows.push(
                                (yield counters.get(projectionKey(owner, "rows", key))) ?? { key }
                            );
                        }
                    }
                    return {
                        revision,
                        reset,
                        rows,
                        key: yield scope.get(keySlot(owner, "queueKey")),
                    };
                }
            );
            const { revision, reset, rows, key } = data;
            if (!key && rows.some(({ routing }) => routing)) {
                throw new OfflineJournalError("key_unavailable");
            }
            const codec = key && this._makeCodec(key);
            const entries = await Promise.all(
                rows.map(async ({ routing, ...header }) =>
                    routing ? { ...header, route: await codec.decrypt(routing) } : header
                )
            );
            await this.assertOwner(owner);
            return { revision, reset, entries };
        }

        reviewKeys(owner, name, after = 0, limit = PROJECTION_BATCH) {
            return this._owned(owner, ["counters"], "readonly", function* ({ counters }) {
                return yield counters.getAll(
                    realm.IDBKeyRange.bound(
                        projectionKey(owner, "order", name, after),
                        projectionKey(owner, "order", name, []),
                        true,
                        true
                    ),
                    Math.min(limit, PROJECTION_BATCH)
                );
            });
        }

        async next(owner) {
            try {
                const [entry] = await this._readEntries(owner, true);
                return entry && !entry.dependency ? entry : null;
            } catch (error) {
                if (error.code === "entry_unreadable") {
                    console.warn("offline_queue: entry_unreadable", { operation: "next" });
                }
                throw error;
            }
        }

        hasBacklog(owner, onBacklog) {
            return this._owned(owner, ["queue"], "readonly", function* ({ queue }) {
                const found = Boolean(yield queue.getKey(prefix(...ownerKey(owner))));
                if (found) {
                    onBacklog?.();
                }
                return found;
            });
        }

        senderHold(owner, hold) {
            return this._owned(owner, [], hold ? "strict" : "readonly", function* ({ scope }) {
                const slot = ["sender-hold", owner.epoch];
                return yield hold ? scope.put(hold, slot) : scope.get(slot);
            });
        }

        *_resolveCreate(
            tables,
            owner,
            entry,
            dependents,
            id,
            rewriteDependency,
            codec,
            project,
            changed
        ) {
            const { placeholders, scope } = tables;
            const slot = placeholderSlot(owner, entry.key);
            const mappingCodec = yield* this._mappingCodec(scope, owner, true);
            const mapping = yield mappingCodec.encrypt({ slot, id: id || null });
            const rewritten = yield Promise.all(
                dependents.map(async (dependent) => {
                    const value = await decodeEntry(codec, dependent);
                    const changes = id
                        ? { state: dependent.state === "blocked" ? "pending" : dependent.state }
                        : { state: "rejected", reason: CREATE_WITHHELD };
                    return rewriteEntry(
                        codec,
                        dependent,
                        id ? rewriteDependency(value, entry.key, id) : value,
                        {
                            ...changes,
                            dependency: undefined,
                        }
                    );
                })
            );
            yield placeholders.put(mapping, slot);
            for (const dependent of rewritten) {
                yield* putProjectedEntry(tables, owner, dependent, codec, project, changed);
            }
        }

        /**
         * Resolves to true after a strict settlement commit, or false if no eligible entry
         * remains or the attempt is obsolete.
         */
        settle(
            owner,
            key,
            { state, reason, resId, withheld, retryable },
            { rewriteDependency, senderHold, current, project, unrecordedTrace } = {}
        ) {
            safeCode(reason);
            if (
                !["retired", "rejected", "paused"].includes(state) ||
                (resId !== undefined && (!Number.isSafeInteger(resId) || resId <= 0))
            ) {
                throw new OfflineJournalError("invalid_settlement");
            }
            const resolveCreate = this._resolveCreate.bind(this);
            const codecFor = this._queueCodec.bind(this);
            return this._owned(
                owner,
                ["queue", "counters", "placeholders"],
                "strict",
                function* (tables) {
                    const { queue } = tables;
                    const id = ownerKey(owner, key);
                    const entry = yield queue.get(id);
                    if (
                        !entry ||
                        entry.dependency ||
                        !["pending", "paused"].includes(entry.state) ||
                        (senderHold && entry.attemptMarker !== senderHold.token)
                    ) {
                        return false;
                    }
                    const codec = yield* codecFor(tables.scope, owner);
                    yield decodeEntry(codec, entry);
                    const dependents = entry.creates
                        ? yield queue.index("dependency").getAll(id)
                        : [];
                    if (current && !current()) {
                        return false;
                    }
                    const changed = [];
                    if (state === "retired") {
                        if (entry.creates) {
                            yield* resolveCreate(
                                tables,
                                owner,
                                entry,
                                dependents,
                                !withheld && resId,
                                rewriteDependency,
                                codec,
                                project,
                                changed
                            );
                        }
                    } else {
                        if (senderHold) {
                            yield tables.scope.put(senderHold, ["sender-hold", owner.epoch]);
                        }
                        for (const dependent of dependents) {
                            yield decodeEntry(codec, dependent);
                            yield* updateEntry(
                                tables,
                                owner,
                                {
                                    ...dependent,
                                    state:
                                        state === "rejected" || dependent.state === "blocked"
                                            ? "blocked"
                                            : "paused",
                                },
                                changed
                            );
                        }
                    }
                    yield* updateEntry(
                        tables,
                        owner,
                        { ...entry, state, reason, ...(retryable === true && { retryable }) },
                        changed
                    );
                    if (state === "retired") {
                        yield* updateWatermark(tables, owner, unrecordedTrace);
                    }
                    yield* recordProjectionChange(tables.counters, owner, changed);
                    return true;
                }
            );
        }

        discard(owner, key) {
            const codecFor = this._queueCodec.bind(this);
            return this._owned(owner, ["queue", "counters"], "strict", function* (tables) {
                const { queue } = tables;
                const id = ownerKey(owner, key);
                const entry = yield queue.get(id);
                if (!entry || !["rejected", "blocked"].includes(entry.state)) {
                    return false;
                }
                const codec = yield* codecFor(tables.scope, owner);
                yield decodeEntry(codec, entry);
                const changed = [];
                if (entry.creates) {
                    for (const dependent of yield queue.index("dependency").getAll(id)) {
                        yield decodeEntry(codec, dependent);
                        yield* updateEntry(
                            tables,
                            owner,
                            { ...dependent, state: "retired" },
                            changed
                        );
                    }
                }
                yield* updateEntry(tables, owner, { ...entry, state: "retired" }, changed);
                yield* updateWatermark(tables, owner);
                yield* recordProjectionChange(tables.counters, owner, changed);
                return true;
            });
        }

        resume(owner, { holdToken, current } = {}) {
            return this._owned(owner, ["queue", "counters"], "strict", function* (tables) {
                const { queue, scope } = tables;
                const changed = [];
                const slot = ["sender-hold", owner.epoch];
                const hold = yield scope.get(slot);
                if (holdToken !== undefined && holdToken !== (hold?.token ?? null)) {
                    return null;
                }
                const paused = (yield queue
                    .index("state")
                    .getAll(prefix(...ownerKey(owner, "paused")))).filter(hasReplayableFormat);
                if (current && !current()) {
                    return null;
                }
                if (hold) {
                    scope.delete(slot);
                }
                for (const entry of paused) {
                    yield* updateEntry(
                        tables,
                        owner,
                        { ...entry, state: "pending", reason: undefined },
                        changed
                    );
                }
                yield* recordProjectionChange(tables.counters, owner, changed);
                return paused.length;
            });
        }

        async clearIfEmpty(owner, onEmpty) {
            let handoff;
            const empty = await this._owned(
                owner,
                ["queue"],
                "strict",
                function* ({ queue, scope }) {
                    if (yield queue.getKey(prefix(...ownerKey(owner)))) {
                        return false;
                    }
                    const wrappedSlot = keySlot(owner, "wrappedKey");
                    const wrappedKey = yield scope.get(wrappedSlot);
                    if (wrappedKey) {
                        handoff = {
                            wrappedKey,
                            queueKey: yield scope.get(keySlot(owner, "queueKey")),
                            generation: (yield scope.get(keySlot(owner, "queueGeneration"))) ?? 0,
                        };
                    }
                    yield scope.delete(wrappedSlot);
                    yield scope.delete(keySlot(owner, "recoveryKey"));
                    yield* bumpKeyRevision(scope, owner);
                    onEmpty?.();
                    return true;
                }
            );
            if (handoff) {
                this._rememberQueueHandoff(owner, handoff);
            }
            return empty;
        }

        getActiveOwner() {
            return readActiveOwner(this._db);
        }

        getShellOwner(identity, navigationAt) {
            return transact(this._db, ["scope"], "readonly", function* ({ scope }) {
                const record = yield scope.get(ACTIVE);
                const owner = activeOwner(record);
                return owner?.db === identity.db &&
                    owner.uid === identity.uid &&
                    canJoinShell(record, identity.registryHash, navigationAt)
                    ? owner
                    : null;
            });
        }

        getEndingShellOwner(identity, bootEpoch, navigationAt) {
            return transact(this._db, ["scope"], "readonly", function* ({ scope }) {
                const record = yield scope.get(ACTIVE);
                const owner = activeOwner(record);
                return matchesEndingShell(owner, record, identity, bootEpoch, navigationAt)
                    ? owner
                    : null;
            });
        }

        activateOwner({ db, uid, registryHash }, navigationAt, retirement) {
            if (typeof db !== "string" || !db || !Number.isSafeInteger(uid) || uid <= 0) {
                throw new OfflineJournalError("invalid_owner");
            }
            const beforeOwnerTransition = this._beforeOwnerTransition;
            return transact(this._db, ["scope", "placeholders"], "readwrite", function* (tables) {
                const record = yield tables.scope.get(ACTIVE);
                const previous = activeOwner(record);
                const sameIdentity = previous?.db === db && previous.uid === uid;
                const sameShell = sameIdentity && record.registryHash === registryHash;
                const now = ownerClock();
                if (
                    retirement &&
                    (!sameIdentity ||
                        previous.epoch !== retirement.epoch ||
                        navigationAt === undefined)
                ) {
                    return { owner: null, previous: null };
                }
                if (
                    record &&
                    record.transitionAt === undefined &&
                    !sameShell &&
                    navigationAt !== undefined
                ) {
                    yield tables.scope.put({ ...record, transitionAt: now }, ACTIVE);
                    return { owner: null, previous: null };
                }
                const lastChange = Math.max(record?.transitionAt ?? 0, record?.bootAt ?? 0);
                const after = Math.max(
                    sameShell ? record.joinAfter ?? 0 : lastChange,
                    retirement?.at ?? 0
                );
                if (navigationAt !== undefined && !(navigationAt > after && navigationAt <= now)) {
                    return { owner: null, previous: null };
                }
                const bootAt = navigationAt ?? now;
                if (sameShell && !retirement) {
                    if (record.transitionAt === undefined || bootAt > (record.bootAt ?? 0)) {
                        yield tables.scope.put(
                            { ...record, transitionAt: record.transitionAt ?? now, bootAt },
                            ACTIVE
                        );
                    }
                    return { owner: previous, previous: null };
                }
                const reuseEpoch = sameIdentity && !retirement;
                if (reuseEpoch) {
                    yield* deleteIfPresent(tables.scope, prefix("boot", previous.epoch));
                } else if (previous) {
                    yield* endScope(tables, previous);
                }
                const boundary = retirement ? after : lastChange;
                const owner = reuseEpoch
                    ? previous
                    : { db, uid, epoch: randomUUID(), state: "active" };
                yield tables.scope.put(
                    {
                        ...owner,
                        registryHash,
                        transitionAt: now,
                        joinAfter: boundary,
                        epochAfter: reuseEpoch
                            ? record.epochAfter ?? record.joinAfter ?? 0
                            : boundary,
                        bootAt,
                        ...(reuseEpoch && {
                            readKeyAt: record.readKeyAt,
                            readKeyId: record.readKeyId,
                        }),
                    },
                    ACTIVE
                );
                if (!reuseEpoch) {
                    beforeOwnerTransition?.();
                }
                return { owner, previous: reuseEpoch ? null : previous };
            });
        }

        assertOwner(owner, { snapshot = false, onSnapshot } = {}) {
            const check = (onMatch) =>
                transact(this._db, ["scope"], "readonly", function* ({ scope }) {
                    yield* requireActiveOwner(scope, owner);
                    onSnapshot?.();
                    onMatch?.(true);
                    return true;
                });
            return snapshot
                ? new Promise((resolve, reject) => check(resolve).catch(reject))
                : check();
        }

        withOwner(owner, work, registryHash) {
            return this._owned(owner, [], "readonly", function* (_tables, record) {
                if (registryHash !== undefined && record.registryHash !== registryHash) {
                    throw new OfflineJournalError("registry_changed");
                }
                return yield work();
            });
        }

        withEndedOwner(owner, work) {
            return transact(this._db, ["scope"], "readonly", function* ({ scope }) {
                const record = yield scope.get(ACTIVE);
                if (record?.state === "ended" && sameOwner(record, owner)) {
                    return work();
                }
            });
        }

        endOwner(expectedEpoch, handoff) {
            return endOwner(this._db, expectedEpoch, handoff, this._beforeOwnerTransition);
        }

        endShellOwner(identity, bootEpoch, navigationAt, handoff) {
            return endMatchingOwner(
                this._db,
                (owner, record) =>
                    matchesEndingShell(owner, record, identity, bootEpoch, navigationAt),
                handoff,
                this._beforeOwnerTransition
            );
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

        getOwnerEndNotice(epoch) {
            return transact(this._db, ["scope"], "readonly", function* ({ scope }) {
                const record = yield scope.get(ACTIVE);
                return (
                    record?.epoch === epoch &&
                    record.state === "ended" &&
                    record.resumeNotice === true
                );
            });
        }

        setBootReady(owner, scope, ready = true, expectedGeneration, current) {
            return this._owned(owner, [], "readwrite", function* (tables) {
                return yield* writeBootReadiness(
                    tables,
                    scope,
                    owner.epoch,
                    ready,
                    expectedGeneration,
                    current
                );
            });
        }

        async isBootReady(scope, expectedEpoch) {
            return Boolean(await this.getBootReadiness(scope, expectedEpoch));
        }

        getBootReadiness(scope, expectedEpoch) {
            return getBootReadiness(this._db, scope, expectedEpoch);
        }

        getIntakeReadiness(owner, companyIds, registryHash) {
            return this._owned(owner, [], "readonly", function* ({ scope }) {
                return yield scope.get(intakeSlot(owner, companyIds, registryHash));
            });
        }

        setIntakeReadiness(owner, companyIds, registryHash, readiness) {
            return this._owned(owner, [], "readwrite", function* ({ scope }) {
                if (!readiness) {
                    yield scope.delete(prefix("intake", owner.epoch));
                } else {
                    const safe = { registryHash };
                    for (const key of [
                        "ready",
                        "registry_hash",
                        "v",
                        "unsafe_paths",
                        "onchange_fields",
                    ]) {
                        if (Object.hasOwn(readiness, key)) {
                            safe[key] = readiness[key];
                        }
                    }
                    yield scope.put(safe, intakeSlot(owner, companyIds, registryHash));
                }
            });
        }

        async getKeys(owner) {
            const { generation, ...values } = await this._owned(
                owner,
                [],
                "readonly",
                function* ({ scope }, record) {
                    const revision = (yield scope.get(keySlot(owner, "revision"))) || 0;
                    const { readKeyAt, readKeyId } = record;
                    const result = { revision, readKeyAt, readKeyId };
                    for (const slot of KEY_SLOTS) {
                        result[slot] = yield scope.get(keySlot(owner, slot));
                    }
                    if (result.queueKey) {
                        result.generation =
                            (yield scope.get(keySlot(owner, "queueGeneration"))) ?? 0;
                    }
                    return result;
                }
            );
            await this.assertOwner(owner);
            this._rememberQueueHandoff(owner, { ...values, generation });
            const usableQueueKey =
                values.queueKey?.extractable === false &&
                (values.wrappedKey || this._getQueueHandoff(owner, generation))
                    ? values.queueKey
                    : null;
            return { ...values, usableQueueKey };
        }

        setReadKey(owner, readKey, readKeyId, navigationAt) {
            return this._owned(owner, [], "readwrite", function* ({ scope }, record) {
                const slot = keySlot(owner, "readKey");
                if (
                    navigationAt < (record.bootAt ?? 0) ||
                    navigationAt <= (record.readKeyAt ?? 0) ||
                    (record.readKeyId === readKeyId && (yield scope.getKey(slot)))
                ) {
                    return;
                }
                yield scope.put({ ...record, readKeyAt: navigationAt, readKeyId }, ACTIVE);
                yield scope.put(readKey, slot);
                yield* bumpKeyRevision(scope, owner);
            });
        }

        async updateKeys(owner, changes, expectedRevision, { requireEmpty = false } = {}) {
            const changesPair = ["queueKey", "wrappedKey", "recoveryKey"].some((slot) =>
                Object.hasOwn(changes, slot)
            );
            let handoff;
            const updated = await this._owned(
                owner,
                requireEmpty ? ["queue"] : [],
                "readwrite",
                function* ({ scope, queue }) {
                    const revisionKey = keySlot(owner, "revision");
                    const revision = (yield scope.get(revisionKey)) || 0;
                    if (revision !== expectedRevision) {
                        return false;
                    }
                    if (requireEmpty && (yield queue.getKey(prefix(...ownerKey(owner))))) {
                        throw new OfflineJournalError("intake_key_unavailable");
                    }
                    for (const slot of KEY_SLOTS) {
                        if (Object.hasOwn(changes, slot)) {
                            const key = keySlot(owner, slot);
                            yield changes[slot] == null
                                ? scope.delete(key)
                                : scope.put(changes[slot], key);
                        }
                    }
                    if (changesPair) {
                        yield scope.put(revision + 1, keySlot(owner, "queueGeneration"));
                        if (changes.queueKey) {
                            handoff = {
                                queueKey: changes.queueKey,
                                wrappedKey: yield scope.get(keySlot(owner, "wrappedKey")),
                                generation: revision + 1,
                            };
                        }
                    }
                    yield scope.put(revision + 1, revisionKey);
                    return true;
                }
            );
            if (handoff) {
                this._rememberQueueHandoff(owner, handoff);
            }
            return updated;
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

        async _appendTrace(owner, record) {
            const writer = await this._traceWriter();
            const codecFor = this._queueCodec.bind(this);
            return this._owned(
                owner,
                ["queue", "counters", "trace"],
                "strict",
                function* ({ queue, counters, scope, trace }) {
                    const counter = yield counters.get(ownerKey(owner));
                    const head = yield* pendingHead(queue, owner, counter);
                    if (!head || head.key !== record.key || head.dependency) {
                        return null;
                    }
                    const codec = yield* codecFor(scope, owner);
                    yield decodeEntry(codec, head, counter);
                    yield queue.put({ ...head, attempted: true, attemptMarker: record.attempt });
                    const id = yield trace.add({ ...record, writer, startedAt: Date.now() });
                    yield* pruneTraces({ scope, trace }, owner);
                    return { id, resend: head.attempted };
                }
            );
        }

        _cancelAttempt(owner, key, { attempt, resend }) {
            return this._owned(owner, ["queue"], "strict", function* ({ queue }) {
                const entry = yield queue.get(ownerKey(owner, key));
                if (entry?.attemptMarker === attempt) {
                    delete entry.attemptMarker;
                    yield queue.put({ ...entry, attempted: resend });
                }
            });
        }

        async startTrace(owner, key, launch = () => true) {
            const span = {
                attempt: randomUUID(),
                trace_id: randomUUID().replaceAll("-", ""),
                span_id: randomUUID().replaceAll("-", "").slice(0, 16),
            };
            const { db, uid, epoch } = owner;
            const start = await this._appendTrace(owner, { db, uid, epoch, key, ...span });
            if (!start) {
                return null;
            }
            const reservation = { ...span, ...start };
            let launched = false;
            try {
                return await this._owned(
                    owner,
                    ["queue"],
                    "readonly",
                    function* ({ queue, scope }) {
                        const entry = yield queue.get(ownerKey(owner, key));
                        if (entry?.attemptMarker !== span.attempt || entry.state !== "pending") {
                            return null;
                        }
                        if (
                            (yield scope.get(["sender-hold", epoch])) ||
                            (yield isOfflineShellRetired(epoch))
                        ) {
                            return false;
                        }
                        launched = true;
                        launched = launch(reservation);
                        return launched ? reservation : false;
                    }
                );
            } finally {
                if (!launched) {
                    const [cancellation] = await Promise.allSettled([
                        this._cancelAttempt(owner, key, reservation),
                        this.noteTraceOutcome(owner, reservation, { outcome: "cancelled" }),
                    ]);
                    if (
                        cancellation.status === "rejected" &&
                        cancellation.reason?.code !== "owner_changed"
                    ) {
                        const { trace_id, span_id } = reservation;
                        console.warn("offline_queue: attempt_cancel_failed", {
                            error: cancellation.reason?.name,
                            trace_id,
                            span_id,
                        });
                    }
                }
            }
        }

        async noteTraceOutcome(owner, { id, attempt, trace_id, span_id }, outcome) {
            let writeError;
            try {
                return await this.finishTrace(owner, attempt, outcome);
            } catch (error) {
                if (error.code === "owner_changed") {
                    return false;
                }
                writeError = error;
            }
            const unresolved = {
                outcome: "unresolved",
                acknowledged: outcome.acknowledged ?? false,
            };
            console.warn("offline_queue: trace_finish_failed", {
                error: writeError.name,
                trace_id,
                span_id,
                ...unresolved,
            });
            try {
                return await this.finishTrace(owner, attempt, unresolved);
            } catch (error) {
                if (error.code === "owner_changed") {
                    return false;
                }
            }
            try {
                return await this._owned(owner, [], "strict", function* ({ scope }) {
                    if (id <= ((yield scope.get(traceOutcomeSlot(owner))) ?? 0)) {
                        return false;
                    }
                    yield scope.put(
                        { ...unresolved, endedAt: Date.now() },
                        traceOutcomeSlot(owner, id, owner.epoch, attempt)
                    );
                    return true;
                });
            } catch (error) {
                if (error.code === "owner_changed") {
                    return false;
                }
                console.warn("offline_queue: trace_outcome_unavailable", {
                    error: error.name,
                    trace_id,
                    span_id,
                    ...unresolved,
                });
                throw error;
            }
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
            return this._owned(
                owner,
                ["counters", "trace"],
                "strict",
                function* ({ counters, scope, trace }) {
                    const retiredTraces = (yield counters.get(ownerKey(owner)))?.retiredTraces;
                    let count = 0;
                    for (const row of rows) {
                        const current = yield trace.get(row.id);
                        if (!current || current.endedAt !== undefined) {
                            continue;
                        }
                        const slot = traceOutcomeSlot(owner, row.id, row.epoch, row.attempt);
                        const settled = yield scope.get(slot);
                        const retired = retiredTraces?.[row.id];
                        if (settled) {
                            yield trace.put({ ...current, ...settled });
                            yield scope.delete(slot);
                        } else if (
                            retired &&
                            retired.attempt === row.attempt &&
                            retired.epoch === row.epoch
                        ) {
                            yield trace.put({
                                ...current,
                                endedAt: retired.endedAt,
                                outcome: "unresolved",
                                acknowledged: false,
                            });
                        } else if (
                            row.epoch !== owner.epoch ||
                            !live.has(TRACE_LOCK + row.writer)
                        ) {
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
                }
            );
        }

        close() {
            this._closed = true;
            this._queueHandoff = undefined;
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

    function* writeBootReadiness({ scope }, name, epoch, ready, expectedGeneration, current) {
        if (ready && ready !== true) {
            if (ready.registryHash !== (yield scope.get(ACTIVE)).registryHash) {
                return false;
            }
        }
        const key = ["boot", epoch, name];
        let previous;
        if (expectedGeneration !== undefined) {
            previous = yield scope.get(key);
            if ((previous?.generation ?? null) !== expectedGeneration) {
                return false;
            }
        }
        if (current && !current()) {
            return false;
        }
        if (ready) {
            yield scope.put(ready, key);
        } else if (expectedGeneration === undefined) {
            yield* deleteIfPresent(scope, key);
        } else if (previous !== undefined) {
            yield scope.delete(key);
        }
        return true;
    }

    /**
     * Rejects if opening fails, including blocked upgrades or unsupported formats.
     * Closes the connection before calling `onVersionChange`.
     */
    async function openOfflineJournal({ makeCodec, onVersionChange, beforeOwnerTransition } = {}) {
        const db = await openDatabase(false);
        const journal = new OfflineJournal(db, makeCodec, beforeOwnerTransition);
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

    const offlineCacheName = (scope) =>
        scope === "/odoo" ? "odoo-sw-cache" : `odoo-sw-cache:${scope}`;
    const offlineCachePrefix = (epoch) =>
        `${realm.location.origin}/.odoo-offline-worker/v1/${epoch}/`;

    const workerScopes = ["/odoo", "/scoped_app/crm"];
    const retirementKey = (epoch) => `${offlineCachePrefix(epoch)}retired/`;
    const retirementCache = offlineCacheName("/odoo");
    const localRetirements = new Map();

    async function getOfflineShellRetirement(epoch) {
        const local = localRetirements.get(epoch);
        if (local !== undefined) {
            return local;
        }
        const response = await realm.caches?.match(retirementKey(epoch), {
            cacheName: retirementCache,
        });
        if (!response) {
            return null;
        }
        const at = Number(await response.text());
        return at > 0 && Number.isFinite(at) ? at : Infinity;
    }

    async function isOfflineShellRetired(epoch) {
        return (await getOfflineShellRetirement(epoch)) !== null;
    }

    async function retireOfflineShell(epoch) {
        const at = localRetirements.get(epoch) ?? ownerClock();
        localRetirements.set(epoch, at);
        const cache = await realm.caches.open(retirementCache);
        const key = retirementKey(epoch);
        if (!(await cache.match(key))) {
            await cache.put(key, new realm.Response(String(at)));
        }
        localRetirements.delete(epoch);
    }

    async function clearOfflineShell(epoch) {
        const prefix = offlineCachePrefix(epoch);
        const retired = retirementKey(epoch);
        const storage = realm.caches;
        await Promise.allSettled(
            workerScopes.map(async (scope) => {
                const name = offlineCacheName(scope);
                if (await storage?.has(name)) {
                    const cache = await storage.open(name);
                    const keys = await cache.keys();
                    await Promise.allSettled(
                        keys
                            .filter(({ url }) => url.startsWith(prefix) && url !== retired)
                            .map((key) => cache.delete(key))
                    );
                }
            })
        );
    }

    if (typeof realm.odoo?.define === "function") {
        realm.odoo.define("@web/core/offline/offline_journal", [], () => ({
            clearOfflineShell,
            getOfflineShellRetirement,
            isOfflineShellRetired,
            openOfflineJournal,
            retireOfflineShell,
            randomUUID,
            OfflineJournalError,
        }));
    } else if (typeof realm.importScripts === "function") {
        realm.odooOfflineJournal = Object.freeze({
            clearOfflineShell,
            offlineCacheName,
            offlineCachePrefix,
            getOfflineShellRetirement,
            isOfflineShellRetired,
            retireOfflineShell,
            randomUUID,
            getActiveOwner: () => workerOperation(readActiveOwner, null),
            getBootReadiness: (scope, epoch) =>
                workerOperation(async (db) => {
                    const ready = await getBootReadiness(db, scope, epoch);
                    return ready && !(await isOfflineShellRetired(epoch)) ? ready : null;
                }, null),
            invalidateBootReadiness: (name, epoch, generation) =>
                workerOperation(
                    (db) =>
                        transact(db, ["scope"], "readwrite", function* ({ scope }) {
                            if (activeOwner(yield scope.get(ACTIVE))?.epoch === epoch) {
                                return yield* writeBootReadiness(
                                    { scope },
                                    name,
                                    epoch,
                                    false,
                                    generation
                                );
                            }
                        }),
                    false
                ),
            endOwner: (epoch, handoff) =>
                workerOperation((db) => endOwner(db, epoch, handoff), null),
            confirmSignOut: (epoch, allowPending) =>
                workerOperation((db) => confirmSignOut(db, epoch, allowPending), false),
            isInactiveEpoch: (epoch) =>
                workerOperation(
                    (db) =>
                        transact(db, ["scope"], "readonly", function* ({ scope }) {
                            const owner = yield scope.get(ACTIVE);
                            return Boolean(
                                owner && (owner.epoch !== epoch || owner.state === "ended")
                            );
                        }),
                    false
                ),
        });
    }
})(globalThis);
