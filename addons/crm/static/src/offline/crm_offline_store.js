import { Crypto } from "@web/core/crypto";
import { randomUUID } from "@web/core/offline/offline_journal";
import {
    getActiveOwner,
    getBoundOfflineOwner,
    getOfflineJournal,
    getReadKey,
    invalidateBootReadiness,
    registerPurge,
    withOfflineOwner,
} from "@web/core/offline/offline_scope";
import { shallowEqual } from "@web/core/utils/arrays";

const DATABASE = "crm_offline";
const STORE = "records";
const VERSION = 3;
const EVICTION_BATCH_SIZE = 10;
const encoder = new TextEncoder();
const LOOKUP_ALGORITHM = { name: "HMAC", hash: "SHA-256" };
const MAX_MESSAGE_ID = Number.MAX_SAFE_INTEGER;
const MAX_HISTORY_WINDOWS = 64;
const RETAINED_ID_PAGE_SIZE = 128;
const STORAGE_ERRORS = new Set([
    "AbortError",
    "InvalidStateError",
    "NotReadableError",
    "QuotaExceededError",
    "SecurityError",
    "UnknownError",
    "VersionError",
]);
const PRIMED_LISTS = new Set(["stages", "lostReasons", "salespeople"]);
let database;

function openDatabase() {
    database ??= new Promise((resolve, reject) => {
        let blocked = false;
        const request = indexedDB.open(DATABASE, VERSION);
        request.onblocked = () => {
            blocked = true;
            reject(new DOMException("", "VersionError"));
        };
        request.onerror = () => reject(request.error);
        request.onupgradeneeded = () => {
            if (blocked) {
                request.transaction.abort();
                return;
            }
            const db = request.result;
            if (db.objectStoreNames.contains(STORE)) {
                db.deleteObjectStore(STORE);
            }
            const records = db.createObjectStore(STORE, { keyPath: "key" });
            records.createIndex("pipelineByTime", "pipelineOrder");
            records.createIndex("choiceByTime", "choiceOrder");
            records.createIndex("snapshotByTime", "snapshotOrder");
            records.createIndex("retainedLead", "retainedLead");
        };
        request.onsuccess = () => {
            const db = request.result;
            if (blocked) {
                db.close();
                return;
            }
            db.onversionchange = () => {
                db.close();
                database = undefined;
            };
            db.onclose = () => (database = undefined);
            resolve(db);
        };
    }).catch((error) => {
        database = undefined;
        throw error;
    });
    return database;
}

function resultOf(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = (ev) => {
            ev.preventDefault();
            reject(request.error);
        };
    });
}

async function transact(mode, isCurrent, work) {
    const db = await openDatabase();
    if (!isCurrent()) {
        return;
    }
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const records = tx.objectStore(STORE);
        let finished = false;
        let result;
        let failure;
        const pending = new Set();
        const resumeInTransaction = (promise) =>
            new Promise((resolve, reject) => {
                const continuation = { reject };
                pending.add(continuation);
                promise.then(
                    (value) => (continuation.settle = () => resolve(value)),
                    (error) => (continuation.settle = () => reject(error))
                );
            });
        tx.oncomplete = () => resolve(isCurrent() ? result : undefined);
        tx.onabort = () => {
            finished = true;
            const error = failure || tx.error || new DOMException("", "AbortError");
            for (const continuation of pending) {
                continuation.reject(error);
            }
            pending.clear();
            if (isCurrent()) {
                reject(error);
            } else {
                resolve();
            }
        };
        function keepAlive() {
            if (!isCurrent()) {
                finished = true;
                tx.abort();
            } else if (!finished) {
                records.getKey([]).onsuccess = keepAlive;
                for (const continuation of pending) {
                    if (continuation.settle) {
                        pending.delete(continuation);
                        continuation.settle();
                    }
                }
            }
        }
        // WebCrypto settles outside IndexedDB's active tasks.
        keepAlive();
        Promise.resolve()
            .then(() => work(records, resumeInTransaction))
            .then(
                (value) => {
                    result = value;
                    finished = true;
                },
                (error) => {
                    if (!finished) {
                        failure = error;
                        finished = true;
                        tx.abort();
                    }
                }
            );
    });
}

function ownerPrefix({ epoch }) {
    return [epoch];
}

function prefixRange(prefix) {
    return IDBKeyRange.bound(prefix, [...prefix, []], false, true);
}

function serializeCompanies(ids) {
    if (
        !ids?.length ||
        !Array.isArray(ids) ||
        !ids.every((id) => Number.isSafeInteger(id) && id > 0)
    ) {
        return null;
    }
    return JSON.stringify(ids);
}

function pipelineKey({ path, viewType, teamId }) {
    return [path, viewType, teamId || 0];
}

export function summarizePipeline({
    path,
    actionId,
    viewType,
    teamId,
    savedAt,
    search,
    searchState,
}) {
    const teams = searchState?.teamSwitcherState?.teams ?? [];
    const name =
        teams.find(({ id }) => id === teamId)?.name ??
        search?.facets?.find(({ isTeamFacet }) => isTeamFacet)?.values[0];
    return {
        path,
        actionId,
        viewType,
        teamId,
        savedAt,
        search: { key: search?.key, facets: [] },
        searchState: { teamSwitcherState: { teams: name ? [{ id: teamId, name }] : [] } },
    };
}

async function decode(codec, row) {
    if (row) {
        try {
            return await codec.decrypt(row.data);
        } catch (error) {
            if (error.name !== "OperationError") {
                throw error;
            }
        }
    }
}

let historyPageOrder;
let historyRequestSequence = 0;

export function nextHistoryRequestOrder() {
    const { timeOrigin } = performance;
    historyPageOrder ??= Math.random();
    return [timeOrigin + performance.now(), timeOrigin, historyPageOrder, ++historyRequestSequence];
}

function hasNewerRequest(previous, incoming) {
    const previousOrder = previous.requestOrder ?? [previous.savedAt];
    const incomingOrder = incoming.requestOrder ?? [incoming.savedAt];
    for (const [index, value] of previousOrder.entries()) {
        const other = incomingOrder[index] ?? 0;
        if (value !== other) {
            return value > other;
        }
    }
    return false;
}

function sliceWindow(window, lower, upper) {
    return {
        ...window,
        lower,
        upper,
        messages: window.messages?.filter(({ id }) => id >= lower && id <= upper),
    };
}

function subtractWindow(window, { lower, upper }) {
    if (window.upper < lower || window.lower > upper) {
        return [window];
    }
    return [
        ...(window.lower < lower ? [sliceWindow(window, window.lower, lower - 1)] : []),
        ...(window.upper > upper ? [sliceWindow(window, upper + 1, window.upper)] : []),
    ];
}

function captureWindow({ before, after, around, limit, messages, requestOrder }, savedAt) {
    const oldest = messages.at(-1)?.id;
    const newest = messages[0]?.id;
    let lower = after ? after + 1 : 1;
    let upper = before ? before - 1 : MAX_MESSAGE_ID;
    if (around != null) {
        const half = Math.floor(limit / 2);
        if (!half) {
            return;
        }
        lower = messages.filter(({ id }) => id <= around).length >= half ? oldest : 1;
        upper = messages.filter(({ id }) => id > around).length >= half ? newest : MAX_MESSAGE_ID;
    } else if (messages.length >= limit) {
        if (after) {
            upper = newest;
        } else {
            lower = oldest;
        }
    }
    if (lower <= upper) {
        return { lower, upper, before, after, around, limit, messages, savedAt, requestOrder };
    }
}

function mergeHistoryMetadata(previous, { fields, activities }, savedAt) {
    const metadata = { ...previous?.fields };
    for (const [name, value] of Object.entries(fields || {})) {
        if (!(metadata[name]?.savedAt > savedAt)) {
            metadata[name] = { value, savedAt };
        }
    }
    return {
        fields: metadata,
        activities:
            activities !== undefined && !(previous?.activities?.savedAt > savedAt)
                ? { value: activities, savedAt }
                : previous?.activities,
    };
}

function historyGaps(windows) {
    const gaps = [];
    let next = 1;
    for (const { lower, upper } of windows) {
        if (next < lower) {
            gaps.push({ lower: next, upper: lower - 1 });
        }
        next = upper + 1;
    }
    if (next <= MAX_MESSAGE_ID) {
        gaps.push({ lower: next, upper: MAX_MESSAGE_ID });
    }
    return gaps;
}

async function readMessagePage(windows, { before, after, around, limit }, load) {
    const ages = new Set();
    const emptyAges = new Set();
    const unavailable = new Set();
    async function scan(lower, upper, count, ascending) {
        const rows = [];
        if (count <= 0 || lower > upper) {
            return rows;
        }
        for (const window of ascending ? windows : [...windows].reverse()) {
            if (window.lower > upper || window.upper < lower) {
                continue;
            }
            const messages = await load(window);
            if (!messages) {
                unavailable.add(window);
                continue;
            }
            const matches = messages.filter(({ id }) => id >= lower && id <= upper);
            const remaining = count - rows.length;
            const selected = ascending
                ? matches.slice(-remaining).reverse()
                : matches.slice(0, remaining);
            if (selected.length) {
                ages.add(window.savedAt);
                rows.push(...selected);
            } else {
                emptyAges.add(window.savedAt);
            }
            if (rows.length === count) {
                break;
            }
        }
        return ascending ? rows.reverse() : rows;
    }
    const half = Math.floor(limit / 2);
    const messages =
        around != null
            ? [
                  ...(await scan(around + 1, MAX_MESSAGE_ID, half, true)),
                  ...(await scan(1, around, half, false)),
              ]
            : await scan(
                  after ? after + 1 : 1,
                  before ? before - 1 : MAX_MESSAGE_ID,
                  limit,
                  Boolean(after)
              );
    const savedTimes = ages.size ? ages : emptyAges;
    const coverage = windows.filter((window) => !unavailable.has(window));
    return {
        messages,
        savedAt: savedTimes.size ? Math.min(...savedTimes) : undefined,
        gaps: historyGaps(coverage),
        missing: coverage.length === 0,
    };
}

registerPurge(async (previous, reason) => {
    if (reason === "versionchange") {
        return;
    }
    const journal = await getOfflineJournal();
    if (journal && (await journal.getActiveOwner())?.epoch !== previous.epoch) {
        return transact(
            "readwrite",
            () => true,
            (records) => resultOf(records.delete(prefixRange(ownerPrefix(previous))))
        );
    }
});

/** `getCompanyIds` must return the live, ordered selection. An unavailable scope resolves to `null`. */
export async function openCrmOfflineStore({ owner, getCompanyIds, onLeadEviction } = {}) {
    const companies = serializeCompanies(getCompanyIds?.());
    owner ??= await getActiveOwner();
    if (!owner || owner.state !== "active" || !companies) {
        return null;
    }
    const namespace = ownerPrefix(owner);
    const catalog = [...namespace, "scope"];
    const lookupKey = [...namespace, "lookupKey"];
    const versionKey = [...namespace, "accessVersion"];
    const scopeIsCurrent = () => serializeCompanies(getCompanyIds()) === companies;
    const dataPrefix = (scope) => [...namespace, "data", scope];

    async function companyScope(records, codec, resume, { createScope, mode }) {
        const row = await resultOf(records.get(lookupKey));
        let seed = await decode(codec, row);
        if (!seed) {
            if (!createScope || mode !== "readwrite") {
                return row ? undefined : null;
            }
            if (row) {
                await resultOf(records.delete(prefixRange(namespace)));
                await resultOf(records.put({ key: versionKey, value: randomUUID() }));
            }
            seed = Array.from(crypto.getRandomValues(new Uint8Array(32)));
            await put(records, lookupKey, await codec.encrypt(seed));
        }
        const key = await resume(
            crypto.subtle.importKey("raw", Uint8Array.from(seed), LOOKUP_ALGORITHM, false, ["sign"])
        );
        const lookup = async (kind, ...parts) => {
            const input = encoder.encode(JSON.stringify([kind, ...parts]));
            const mac = await resume(crypto.subtle.sign("HMAC", key, input));
            return Array.from(new Uint8Array(mac), (byte) =>
                byte.toString(16).padStart(2, "0")
            ).join("");
        };
        const scope = await lookup("companies", companies);
        const prefix = dataPrefix(scope);
        if (createScope) {
            const entry = [...catalog, scope];
            if (!(await resultOf(records.getKey(entry)))) {
                await put(records, entry, await codec.encrypt(JSON.parse(companies)));
            }
        }
        return {
            prefix,
            keyFor: (...parts) => [...prefix, ...parts],
            leadKey: (id) => lookup("lead", scope, id),
            pipelineKey: (state) => lookup("pipeline", scope, ...pipelineKey(state)),
        };
    }

    async function run(
        mode,
        { isCurrent = () => true, accessVersion, captureVersion } = {},
        work,
        { scoped = true, useKey = true, createScope = false, allowEmptyScope = false } = {}
    ) {
        const current = () => scopeIsCurrent() && isCurrent();
        if (!current()) {
            return;
        }
        const readKey = useKey && (await getReadKey());
        if (useKey && !readKey) {
            return;
        }
        const codec = useKey && new Crypto(readKey);
        const value = await withOfflineOwner(owner, () =>
            transact(mode, current, async (records, resume) => {
                let currentVersion = accessVersion;
                if (accessVersion !== undefined || captureVersion !== undefined) {
                    const row = await resultOf(records.get(versionKey));
                    const { value = null, captureVersion: currentCapture = value } = row ?? {};
                    if (
                        captureVersion !== undefined
                            ? captureVersion !== currentCapture
                            : accessVersion !== value
                    ) {
                        return;
                    }
                    currentVersion = value;
                }
                const localCodec = codec && {
                    encrypt: (value) => resume(codec.encrypt(value)),
                    decrypt: (data) => resume(codec.decrypt(data)),
                };
                const scope =
                    scoped &&
                    (await companyScope(records, localCodec, resume, {
                        createScope,
                        mode,
                    }));
                if (!scoped || scope || (scope === null && allowEmptyScope)) {
                    return work(records, localCodec, scope, currentVersion);
                }
            })
        );
        return current() ? value ?? undefined : undefined;
    }

    async function allowUnavailable(work, fallback) {
        try {
            return await work();
        } catch (error) {
            if (!STORAGE_ERRORS.has(error.name)) {
                throw error;
            }
            return fallback;
        }
    }

    function read(options, work, config) {
        return allowUnavailable(() => run("readonly", options, work, config));
    }

    function readValue(parts, options, scoped = true) {
        return read(
            options,
            async (records, codec, scope) => {
                const key = scoped ? scope.keyFor(...parts) : [...namespace, ...parts];
                return decode(codec, await resultOf(records.get(key)));
            },
            { scoped }
        );
    }

    async function readPipeline(records, codec, { keyFor, pipelineKey }, state) {
        const target = state
            ? await pipelineKey(state)
            : (await resultOf(records.get(keyFor("latestPipeline"))))?.target;
        if (target) {
            return decode(codec, await resultOf(records.get(keyFor("pipeline", target))));
        }
    }

    function matchesReadiness(ready, { generation, registryHash, scope, resources }) {
        return (
            ready?.epoch === owner.epoch &&
            ready.generation === generation &&
            ready.registryHash === registryHash &&
            ready.scope === scope &&
            shallowEqual(resources, ready.resources)
        );
    }

    function retireReadiness(scope) {
        if (getBoundOfflineOwner()?.epoch === owner.epoch) {
            return invalidateBootReadiness(scope);
        }
    }

    async function indexSnapshot(records, codec, { keyFor, prefix }, target, id, savedAt) {
        const key = keyFor("snapshot", target);
        const previous = await resultOf(records.get(key));
        if (!(previous?.snapshotOrder.at(-1) > savedAt)) {
            await put(records, key, await codec.encrypt(id), {
                snapshotOrder: [...prefix, savedAt],
                retainedLead: [...prefix, target],
            });
        }
    }

    function readHistoryPart(records, codec, scope, target, kind = "history") {
        return resultOf(records.get(scope.keyFor(kind, target))).then((row) => decode(codec, row));
    }

    function readWindow(records, codec, { keyFor }, target, { token }) {
        return resultOf(records.get(keyFor("historyWindow", target, token))).then((row) =>
            decode(codec, row)
        );
    }

    async function replaceWindows(records, codec, scope, target, windows, captured) {
        const { keyFor } = scope;
        let incoming = [captured];
        const retained = [];
        for (const window of windows) {
            if (window.upper < captured.lower || window.lower > captured.upper) {
                retained.push(window);
            } else if (hasNewerRequest(window, captured)) {
                retained.push(window);
                incoming = incoming.flatMap((part) => subtractWindow(part, window));
            } else {
                if (window.lower < captured.lower || window.upper > captured.upper) {
                    const messages = await readWindow(records, codec, scope, target, window);
                    if (messages) {
                        retained.push(
                            ...subtractWindow({ ...window, token: undefined, messages }, captured)
                        );
                    }
                }
                await resultOf(records.delete(keyFor("historyWindow", target, window.token)));
            }
        }
        const byAge = [...retained, ...incoming].sort((a, b) => b.savedAt - a.savedAt);
        for (const { token } of byAge.splice(MAX_HISTORY_WINDOWS)) {
            if (token) {
                await resultOf(records.delete(keyFor("historyWindow", target, token)));
            }
        }
        const coverage = [];
        for (const { messages, token, ...bounds } of byAge) {
            const windowToken = token ?? randomUUID();
            if (!token) {
                await put(
                    records,
                    keyFor("historyWindow", target, windowToken),
                    await codec.encrypt(messages),
                    {
                        savedAt: bounds.savedAt,
                    }
                );
            }
            coverage.push({ ...bounds, token: windowToken });
        }
        return coverage.sort((a, b) => a.lower - b.lower);
    }

    async function deleteHistory(records, { keyFor }, target) {
        if (!(await resultOf(records.getKey(keyFor("history", target))))) {
            return false;
        }
        await resultOf(records.delete(keyFor("history", target)));
        await resultOf(records.delete(keyFor("historyMeta", target)));
        await resultOf(records.delete(prefixRange(keyFor("historyWindow", target))));
        return true;
    }

    async function deleteSnapshots(records, scope, targets, { revoked = false } = {}) {
        const { keyFor } = scope;
        let changed = false;
        for (const target of targets) {
            if (revoked) {
                const draftKey = keyFor("chatterDraft", target);
                if (await resultOf(records.getKey(draftKey))) {
                    await resultOf(records.delete(draftKey));
                    changed = true;
                }
            }
            if (await resultOf(records.getKey(keyFor("snapshot", target)))) {
                await resultOf(records.delete(keyFor("lead", target)));
                await deleteHistory(records, scope, target);
                await resultOf(records.delete(keyFor("snapshot", target)));
                changed = true;
            }
        }
        return changed;
    }

    async function evictOldest({ isCurrent = () => true, accessVersion, captureVersion } = {}) {
        if (!isCurrent()) {
            return false;
        }
        const version = { accessVersion, captureVersion };
        const result = await run("readwrite", version, async (records, codec, scope) => {
            const { keyFor, prefix } = scope;
            const oldest = await resultOf(
                records.index("snapshotByTime").getAllKeys(prefixRange(prefix), EVICTION_BATCH_SIZE)
            );
            let remaining = EVICTION_BATCH_SIZE;
            const removedLeads = [];
            for (const key of oldest) {
                const target = key.at(-1);
                const history = await readHistoryPart(records, codec, scope, target);
                if (history?.windows.length) {
                    const evicted = [...history.windows]
                        .sort((a, b) => a.savedAt - b.savedAt)
                        .slice(0, remaining);
                    const removed = new Set(evicted.map(({ token }) => token));
                    for (const token of removed) {
                        await resultOf(records.delete(keyFor("historyWindow", target, token)));
                    }
                    history.windows = history.windows.filter(({ token }) => !removed.has(token));
                    await put(records, keyFor("history", target), await codec.encrypt(history));
                    remaining -= removed.size;
                } else {
                    const id = await decode(codec, await resultOf(records.get(key)));
                    if (await deleteSnapshots(records, scope, [target])) {
                        removedLeads.push(id);
                    }
                    remaining--;
                }
                if (!remaining) {
                    break;
                }
            }
            if (removedLeads.length) {
                await put(records, keyFor("eviction"), await codec.encrypt(true));
            }
            return { changed: remaining < EVICTION_BATCH_SIZE, removedLeads };
        });
        if (result?.removedLeads.length) {
            onLeadEviction?.(result.removedLeads, JSON.parse(companies));
        }
        return result?.changed;
    }

    async function write(options, work, scoped = true) {
        return Boolean(await writeResult(options, work, scoped));
    }

    function writeResult(options, work, scoped = true) {
        const attempt = () => run("readwrite", options, work, { scoped, createScope: scoped });
        return allowUnavailable(async () => {
            try {
                return await attempt();
            } catch (error) {
                if (error.name !== "QuotaExceededError") {
                    throw error;
                }
                if (!(await evictOldest(options))) {
                    return false;
                }
                return attempt();
            }
        }, false);
    }

    function put(records, key, data, extra = {}) {
        return resultOf(records.put({ key, data, ...extra }));
    }

    function saveValue(parts, value, options, scoped = true) {
        return write(
            options,
            async (records, codec, scope) => {
                const key = scoped ? scope.keyFor(...parts) : [...namespace, ...parts];
                await put(records, key, await codec.encrypt(value));
                return true;
            },
            scoped
        );
    }

    async function invalidate(
        options,
        remove,
        { scoped = true, useKey = scoped, nextAccessVersion, viewsOnly = false } = {}
    ) {
        const outcome = await allowUnavailable(() =>
            run(
                "readwrite",
                options,
                async (records, codec, scope) => {
                    const result =
                        scoped && !scope ? { changed: false } : await remove(records, codec, scope);
                    if (result?.changed || nextAccessVersion !== undefined) {
                        const version = {
                            key: versionKey,
                            value: nextAccessVersion ?? randomUUID(),
                        };
                        if (viewsOnly) {
                            const row = await resultOf(records.get(versionKey));
                            const { value = null, captureVersion = value } = row ?? {};
                            version.captureVersion = captureVersion;
                        }
                        await resultOf(records.put(version));
                        return { ...result, accessVersion: version.value };
                    }
                    return result;
                },
                { scoped, useKey, allowEmptyScope: true }
            )
        );
        if (outcome?.bootChanged && scopeIsCurrent()) {
            await retireReadiness();
        }
        return outcome;
    }

    function matchesSnapshot(current, snapshot) {
        return (
            current &&
            !indexedDB.cmp(current.iv, snapshot.iv) &&
            !indexedDB.cmp(current.ciphertext, snapshot.ciphertext)
        );
    }

    function hasAuthorizedReplacement(
        row,
        { accessVersion, replacementVersions = [accessVersion] }
    ) {
        return (
            Boolean(row?.data) &&
            row.accessVersion !== undefined &&
            replacementVersions.includes(row.accessVersion)
        );
    }

    async function removeDeniedFields(codec, row, id, deniedFields) {
        const denied = [...deniedFields].filter(([, deniedAt]) => row.savedAt <= deniedAt);
        const stored = denied.length && (await decode(codec, row));
        let removed = false;
        for (const record of stored?.data?.records ?? []) {
            if (record.id === id) {
                for (const [name] of denied) {
                    if (Object.hasOwn(record, name)) {
                        delete record[name];
                        removed = true;
                    }
                }
            }
        }
        return removed ? stored : undefined;
    }

    function discardSnapshot(
        kind,
        id,
        snapshot,
        { isCurrent, requireRemoval = kind === "history" },
        remove
    ) {
        return invalidate({ isCurrent }, async (records, _codec, scope) => {
            const target = await scope.leadKey(id);
            const current = (await resultOf(records.get(scope.keyFor(kind, target))))?.data;
            const previousAccessVersion = (await resultOf(records.get(versionKey)))?.value ?? null;
            if (!current) {
                return { changed: false, previousAccessVersion };
            }
            if (!matchesSnapshot(current, snapshot)) {
                return requireRemoval ? undefined : { changed: false, previousAccessVersion };
            }
            await remove(records, scope, target);
            return { changed: true, previousAccessVersion };
        });
    }

    async function replacePipelineRefs(
        records,
        codec,
        { keyFor, prefix, leadKey },
        pipeline,
        ids,
        previousIds
    ) {
        const refPrefix = keyFor("pipelineRef", pipeline);
        if (!previousIds) {
            await resultOf(records.delete(prefixRange(refPrefix)));
        }
        const previous = new Set(previousIds);
        const added = [...new Set(ids)].filter((id) => !previous.delete(id));
        const removed = [...previous];
        const batchSize = 32;
        for (let offset = 0; offset < added.length; offset += batchSize) {
            await Promise.all(
                added.slice(offset, offset + batchSize).map(async (id) => {
                    const target = await leadKey(id);
                    await put(records, [...refPrefix, target], await codec.encrypt(id), {
                        retainedLead: [...prefix, target],
                    });
                })
            );
        }
        for (let offset = 0; offset < removed.length; offset += batchSize) {
            await Promise.all(
                removed
                    .slice(offset, offset + batchSize)
                    .map(async (id) => resultOf(records.delete([...refPrefix, await leadKey(id)])))
            );
        }
    }

    async function readIdPage(request, codec, limit) {
        const ids = [];
        let cursor = await resultOf(request);
        let after;
        while (cursor && ids.length < limit) {
            const id = await decode(codec, cursor.value);
            if (id === undefined) {
                return;
            }
            ids.push(id);
            after = cursor.key.at(-1);
            cursor.continue();
            cursor = await resultOf(request);
        }
        return { ids, next: cursor ? after : null };
    }

    function idPageRange(prefix, after) {
        return IDBKeyRange.bound(
            after === undefined || after === null ? prefix : [...prefix, after],
            [...prefix, []],
            after != null,
            true
        );
    }

    async function invalidateLeads(ids, options) {
        const outcome = await invalidate(options, async (records, _codec, scope) => {
            const { keyFor, prefix, leadKey } = scope;
            const targets = await Promise.all([...new Set(ids)].map(leadKey));
            const affected = new Set();
            for (const target of targets) {
                const refs = await resultOf(
                    records.index("retainedLead").getAllKeys([...prefix, target])
                );
                for (const ref of refs) {
                    if (ref[prefix.length] === "pipelineRef") {
                        affected.add(ref.at(-2));
                    }
                }
            }
            const snapshotsRemoved = await deleteSnapshots(records, scope, targets, {
                revoked: true,
            });
            for (const target of affected) {
                await resultOf(records.delete(keyFor("pipeline", target)));
                await resultOf(records.delete(keyFor("pipelineChoice", target)));
                await resultOf(records.delete(prefixRange(keyFor("pipelineRef", target))));
            }
            if (affected.size) {
                const latest = await resultOf(
                    records.index("pipelineByTime").openCursor(prefixRange(prefix), "prev")
                );
                const bookmark = keyFor("latestPipeline");
                if (latest) {
                    await resultOf(
                        records.put({
                            key: bookmark,
                            savedAt: latest.value.savedAt,
                            target: latest.primaryKey.at(-1),
                        })
                    );
                } else {
                    await resultOf(records.delete(bookmark));
                }
                await resultOf(records.delete(prefixRange(keyFor("readiness"))));
            }
            return {
                changed: snapshotsRemoved || affected.size > 0,
                pipelinesRemoved: affected.size,
                bootChanged: affected.size > 0,
            };
        });
        if (outcome) {
            return {
                changed: outcome.changed,
                pipelinesRemoved: outcome.pipelinesRemoved ?? 0,
                accessVersion: outcome.accessVersion,
            };
        }
    }

    async function companyCatalog(records, codec) {
        const rows = await resultOf(records.getAll(prefixRange(catalog)));
        const scopes = await Promise.all(
            rows.map(async (row) => ({
                key: row.key,
                ids: await decode(codec, row),
            }))
        );
        return scopes.every(({ ids }) => ids) ? scopes : undefined;
    }

    return {
        getAccessSignature(options) {
            return readValue(["accessSignature"], options, false);
        },
        saveAccessSignature(signature, options) {
            return saveValue(["accessSignature"], signature, options, false);
        },
        getAccessVersion(options) {
            return read(
                options,
                async (records) => {
                    const row = await resultOf(records.get(versionKey));
                    const { value: version = null, captureVersion } = row ?? {};
                    return captureVersion === undefined ? { version } : { version, captureVersion };
                },
                { scoped: false }
            );
        },
        savePipeline(state, { savedAt = Date.now(), ...options } = {}) {
            return write(options, async (records, codec, scope) => {
                const { keyFor, prefix } = scope;
                const target = await scope.pipelineKey(state);
                const key = keyFor("pipeline", target);
                const choiceKey = keyFor("pipelineChoice", target);
                const previous = await resultOf(records.get(choiceKey));
                if (previous?.savedAt > savedAt) {
                    return false;
                }
                const previousState =
                    previous && (await decode(codec, await resultOf(records.get(key))));
                const snapshot = { ...state, savedAt };
                await put(records, key, await codec.encrypt(snapshot), {
                    savedAt,
                    pipelineOrder: [...prefix, savedAt],
                });
                const summary = summarizePipeline(snapshot);
                await put(records, choiceKey, await codec.encrypt(summary), {
                    savedAt,
                    choiceOrder: [...prefix, savedAt],
                });
                await replacePipelineRefs(
                    records,
                    codec,
                    scope,
                    target,
                    state.leadIds ?? [],
                    previousState?.leadIds
                );
                const bookmark = keyFor("latestPipeline");
                const latest = await resultOf(records.get(bookmark));
                if (!(latest?.savedAt > savedAt)) {
                    await resultOf(records.put({ key: bookmark, savedAt, target }));
                }
                return true;
            });
        },
        getPipeline(state, options) {
            return read(options, (records, codec, scope) =>
                readPipeline(records, codec, scope, state)
            );
        },
        listPipelines(options) {
            return read(options, async (records, codec, { prefix }) => {
                const rows = await resultOf(
                    records.index("pipelineByTime").getAll(prefixRange(prefix))
                );
                const states = await Promise.all(rows.reverse().map((row) => decode(codec, row)));
                return states.filter(Boolean);
            });
        },
        listPipelineChoices(options) {
            return read(
                options,
                async (records, codec, scope) => {
                    if (!scope) {
                        return [];
                    }
                    const { keyFor, prefix } = scope;
                    const rows = await resultOf(
                        records.index("choiceByTime").getAll(prefixRange(prefix))
                    );
                    const choices = await Promise.all(
                        rows.reverse().map(async (row) => {
                            const payload = await resultOf(
                                records.get(keyFor("pipeline", row.key.at(-1)))
                            );
                            if (payload?.data && payload.savedAt === row.savedAt) {
                                return decode(codec, row);
                            }
                        })
                    );
                    return choices.filter(Boolean);
                },
                { allowEmptyScope: true }
            );
        },
        async saveLead(
            id,
            data,
            {
                savedAt = Date.now(),
                requestOrder,
                snapshot,
                replaceOlder,
                deniedFields,
                onDenialChecked,
                ...options
            } = {}
        ) {
            const result = await writeResult(
                options,
                async (records, codec, scope, currentVersion) => {
                    const target = await scope.leadKey(id);
                    const key = scope.keyFor("lead", target);
                    const previous = await resultOf(records.get(key));
                    const incoming = { savedAt, requestOrder };
                    const newer = previous && hasNewerRequest(incoming, previous);
                    const stale =
                        previous &&
                        !newer &&
                        (hasNewerRequest(previous, incoming) || previous.savedAt > savedAt);
                    const replaced = snapshot && !matchesSnapshot(previous?.data, snapshot);
                    const authorizedReplacement =
                        replaced && hasAuthorizedReplacement(previous, options);
                    const canSave =
                        !stale && (!replaced || (replaceOlder && authorizedReplacement && newer));
                    const redacted =
                        previous && deniedFields?.size
                            ? await removeDeniedFields(codec, previous, id, deniedFields)
                            : undefined;
                    const accessVersion = redacted ? randomUUID() : currentVersion;
                    if (canSave) {
                        await put(records, key, await codec.encrypt({ data, savedAt }), {
                            savedAt,
                            requestOrder,
                            accessVersion,
                        });
                        await indexSnapshot(records, codec, scope, target, id, savedAt);
                    } else if (redacted) {
                        await resultOf(
                            records.put({ ...previous, data: await codec.encrypt(redacted) })
                        );
                    }
                    if (redacted) {
                        await resultOf(records.put({ key: versionKey, value: accessVersion }));
                    }
                    return {
                        saved: canSave || (!stale && authorizedReplacement),
                        accessVersion: redacted && accessVersion,
                    };
                }
            );
            if (result && deniedFields?.size) {
                onDenialChecked?.(result.accessVersion);
            }
            return result?.saved ?? false;
        },
        getLead(id, { missing, ...options } = {}) {
            return read(
                options,
                async (records, codec, scope) => {
                    if (!scope) {
                        return missing;
                    }
                    const { keyFor, leadKey } = scope;
                    const snapshot = await decode(
                        codec,
                        await resultOf(records.get(keyFor("lead", await leadKey(id))))
                    );
                    return snapshot ?? missing;
                },
                { allowEmptyScope: true }
            );
        },
        getLeadRefresh(id, options) {
            return read(options, async (records, codec, { keyFor, leadKey }) => {
                const row = await resultOf(records.get(keyFor("lead", await leadKey(id))));
                const lead = await decode(codec, row);
                if (lead) {
                    return { specification: lead.data.specification, snapshot: row.data };
                }
            });
        },
        getSnapshotMembership(ids, options) {
            return read(
                options,
                async (records, _codec, scope) => {
                    if (!scope) {
                        return [];
                    }
                    const present = await Promise.all(
                        [...new Set(ids)].map(async (id) => {
                            const key = scope.keyFor("lead", await scope.leadKey(id));
                            return (await resultOf(records.getKey(key))) ? id : null;
                        })
                    );
                    return present.filter((id) => id !== null);
                },
                { allowEmptyScope: true }
            );
        },
        getSavedLeadIds(options) {
            return read(
                options,
                async (records, codec, scope) => {
                    if (!scope) {
                        return [];
                    }
                    const prefix = scope.keyFor("snapshot");
                    const ids = [];
                    let next;
                    do {
                        const page = await readIdPage(
                            records.openCursor(idPageRange(prefix, next)),
                            codec,
                            RETAINED_ID_PAGE_SIZE
                        );
                        if (!page) {
                            return;
                        }
                        ids.push(...page.ids);
                        next = page.next;
                    } while (next !== null);
                    return ids;
                },
                { allowEmptyScope: true }
            );
        },
        getRetainedLeadIds({ after, limit = RETAINED_ID_PAGE_SIZE, ...options } = {}) {
            const count = Math.min(RETAINED_ID_PAGE_SIZE, Math.max(1, Math.floor(limit || 1)));
            return read(
                options,
                (records, codec, scope) =>
                    scope
                        ? readIdPage(
                              records
                                  .index("retainedLead")
                                  .openCursor(idPageRange(scope.prefix, after), "nextunique"),
                              codec,
                              count
                          )
                        : { ids: [], next: null },
                { allowEmptyScope: true }
            );
        },
        saveHistory(id, patch, { savedAt = Date.now(), snapshot, ...options } = {}) {
            const patches = Array.isArray(patch) ? patch : [patch];
            return write(options, async (records, codec, scope) => {
                const target = await scope.leadKey(id);
                const key = scope.keyFor("history", target);
                const previous = await resultOf(records.get(key));
                if (snapshot && !matchesSnapshot(previous?.data, snapshot)) {
                    return hasAuthorizedReplacement(previous, options);
                }
                const history = (await decode(codec, previous)) ?? { windows: [], requestList: [] };
                let changed = false;
                let metadata;
                for (const patch of patches) {
                    const { fields, activities, window } = patch;
                    const captured = window && captureWindow(window, savedAt);
                    if (fields !== undefined || activities !== undefined) {
                        metadata ??= await readHistoryPart(
                            records,
                            codec,
                            scope,
                            target,
                            "historyMeta"
                        );
                        metadata = mergeHistoryMetadata(metadata, patch, savedAt);
                        changed = true;
                    }
                    if (captured) {
                        history.windows = await replaceWindows(
                            records,
                            codec,
                            scope,
                            target,
                            history.windows,
                            captured
                        );
                        changed = true;
                    }
                }
                if (!changed) {
                    return false;
                }
                if (metadata) {
                    history.requestList = Object.keys(metadata.fields);
                    if (metadata.activities) {
                        history.requestList.push("activities");
                    }
                    await put(
                        records,
                        scope.keyFor("historyMeta", target),
                        await codec.encrypt(metadata)
                    );
                }
                await put(records, key, await codec.encrypt(history), {
                    accessVersion: options.accessVersion,
                });
                await indexSnapshot(records, codec, scope, target, id, savedAt);
                return true;
            });
        },
        getHistoryMetadata(id, options) {
            return read(options, async (records, codec, scope) =>
                readHistoryPart(records, codec, scope, await scope.leadKey(id), "historyMeta")
            );
        },
        getHistoryPage(id, page, options) {
            return read(options, async (records, codec, scope) => {
                const target = await scope.leadKey(id);
                const history = await readHistoryPart(records, codec, scope, target);
                if (history) {
                    return readMessagePage(history.windows, page, (window) =>
                        readWindow(records, codec, scope, target, window)
                    );
                }
            });
        },
        getHistoryRefresh(id, { throughOrder, ...options } = {}) {
            return read(options, async (records, codec, { keyFor, leadKey }) => {
                const row = await resultOf(records.get(keyFor("history", await leadKey(id))));
                const { requestList, windows } = (await decode(codec, row)) ?? {};
                if (windows) {
                    const through = throughOrder && { requestOrder: throughOrder };
                    return {
                        snapshot: row.data,
                        requestList,
                        windows: windows
                            .filter(
                                (window) =>
                                    !through ||
                                    !window.requestOrder ||
                                    !hasNewerRequest(window, through)
                            )
                            .map(({ before, after, around, limit, lower, upper }) => ({
                                before,
                                after,
                                around,
                                limit,
                                lower,
                                upper,
                            })),
                    };
                }
            });
        },
        getHistory(id, options) {
            return read(options, async (records, codec, scope) => {
                const target = await scope.leadKey(id);
                const history = await readHistoryPart(records, codec, scope, target);
                if (!history) {
                    return;
                }
                const windows = (
                    await Promise.all(
                        history.windows.map(async ({ token, ...bounds }) => {
                            const messages = await readWindow(records, codec, scope, target, {
                                token,
                            });
                            return messages && { ...bounds, messages };
                        })
                    )
                ).filter(Boolean);
                const metadata = await readHistoryPart(
                    records,
                    codec,
                    scope,
                    target,
                    "historyMeta"
                );
                return {
                    fields: {},
                    ...metadata,
                    windows,
                    messages: [...windows].reverse().flatMap(({ messages }) => messages),
                    gaps: historyGaps(windows),
                };
            });
        },
        discardLeadDetails(id, snapshot, options) {
            return discardSnapshot(
                "lead",
                id,
                snapshot,
                options,
                async (records, { keyFor }, target) => {
                    await resultOf(records.delete(keyFor("lead", target)));
                    if (!(await resultOf(records.getKey(keyFor("history", target))))) {
                        await resultOf(records.delete(keyFor("snapshot", target)));
                    }
                }
            );
        },
        discardHistory(id, snapshot, options) {
            return discardSnapshot(
                "history",
                id,
                snapshot,
                options,
                async (records, scope, target) => {
                    await deleteHistory(records, scope, target);
                    if (!(await resultOf(records.getKey(scope.keyFor("lead", target))))) {
                        await resultOf(records.delete(scope.keyFor("snapshot", target)));
                    }
                }
            );
        },
        getChatterDraft(id, options) {
            return read(options, async (records, codec, { keyFor, leadKey }) =>
                decode(
                    codec,
                    await resultOf(records.get(keyFor("chatterDraft", await leadKey(id))))
                )
            );
        },
        saveChatterDraft(id, draft, options) {
            return write(options, async (records, codec, { keyFor, leadKey }) => {
                await put(
                    records,
                    keyFor("chatterDraft", await leadKey(id)),
                    await codec.encrypt(draft)
                );
                return true;
            });
        },
        deleteChatterDraft(id, options) {
            return allowUnavailable(
                () =>
                    run("readwrite", options, async (records, _codec, { keyFor, leadKey }) => {
                        const key = keyFor("chatterDraft", await leadKey(id));
                        if ((await resultOf(records.getKey(key))) !== undefined) {
                            await resultOf(records.delete(key));
                        }
                    }),
                false
            );
        },
        savePrimedList(kind, values, options) {
            return PRIMED_LISTS.has(kind) && saveValue(["primed", kind], values, options);
        },
        getPrimedList(kind, options) {
            if (PRIMED_LISTS.has(kind)) {
                return readValue(["primed", kind], options);
            }
        },
        saveReadiness(
            {
                epoch,
                generation,
                registryHash,
                resources,
                scope,
                worker,
                inputs,
                actionParams,
                viewParams,
            },
            options
        ) {
            if (epoch !== owner.epoch || !generation) {
                return false;
            }
            return saveValue(
                ["readiness", scope, generation],
                {
                    epoch,
                    generation,
                    registryHash,
                    resources: [...new Set(resources)].sort(),
                    scope,
                    worker,
                    inputs,
                    actionParams,
                    viewParams,
                },
                options
            );
        },
        async getReadiness(criteria, options) {
            const { generation, scope, resources } = criteria;
            if (!generation || !resources) {
                return;
            }
            const ready = await readValue(["readiness", scope, generation], options);
            if (matchesReadiness(ready, criteria)) {
                return ready;
            }
        },
        getBootState(criteria, options) {
            const { generation, scope, resources } = criteria;
            if (!generation || !resources) {
                return;
            }
            return read(options, async (records, codec, company) => {
                const [readiness, pipeline] = await Promise.all([
                    resultOf(records.get(company.keyFor("readiness", scope, generation))).then(
                        (row) => decode(codec, row)
                    ),
                    readPipeline(records, codec, company),
                ]);
                if (pipeline && matchesReadiness(readiness, criteria)) {
                    return { readiness, pipeline };
                }
            });
        },
        discardReadiness(scope, generation, options) {
            return allowUnavailable(() =>
                run("readwrite", options, (records, _codec, { keyFor }) =>
                    resultOf(records.delete(keyFor("readiness", scope, generation)))
                )
            );
        },
        getEvictionNotice(options) {
            return readValue(["eviction"], options);
        },
        invalidateLeads,
        async evictLeads(ids, options) {
            return Boolean(await invalidateLeads(ids, options));
        },
        async clearReadData({
            allCompanies = false,
            preserveAccessSignature = false,
            viewsOnly = false,
            nextAccessVersion,
            ...options
        } = {}) {
            return Boolean(
                await invalidate(
                    options,
                    async (records, _codec, scope) => {
                        if (viewsOnly) {
                            const prefixes = allCompanies
                                ? (await resultOf(records.getAllKeys(prefixRange(catalog)))).map(
                                      (key) => dataPrefix(key.at(-1))
                                  )
                                : [scope.prefix];
                            for (const prefix of prefixes) {
                                for (const kind of [
                                    "pipeline",
                                    "pipelineChoice",
                                    "pipelineRef",
                                    "latestPipeline",
                                    "readiness",
                                ]) {
                                    await resultOf(records.delete(prefixRange([...prefix, kind])));
                                }
                            }
                            return { changed: Boolean(prefixes.length), bootChanged: true };
                        }
                        const range = prefixRange(allCompanies ? namespace : scope.prefix);
                        const first = await resultOf(records.getKey(range));
                        if (first === undefined) {
                            return { changed: false };
                        }
                        const signature =
                            allCompanies &&
                            preserveAccessSignature &&
                            (await resultOf(records.get([...namespace, "accessSignature"])));
                        await resultOf(records.delete(range));
                        if (signature) {
                            await resultOf(records.put(signature));
                        }
                        if (scope) {
                            await resultOf(records.delete([...catalog, scope.prefix.at(-1)]));
                        }
                        return { changed: true, bootChanged: true };
                    },
                    { scoped: !allCompanies, nextAccessVersion, viewsOnly }
                )
            );
        },
        forCompanyScope(companyIds) {
            const selection = [...companyIds];
            return openCrmOfflineStore({ owner, getCompanyIds: () => selection, onLeadEviction });
        },
        async listCompanyScopes(options) {
            const scopes = await read(options, companyCatalog, { scoped: false });
            return scopes?.map(({ ids }) => ids);
        },
        async purgeRevokedCompanies(allowedIds, options) {
            const allowed = new Set(allowedIds);
            const isRevoked = ({ ids }) => ids.some((id) => !allowed.has(id));
            const scopes = await read(options, companyCatalog, { scoped: false });
            if (!scopes?.some(isRevoked)) {
                return scopes && { changed: false };
            }
            return invalidate(
                options,
                async (records, codec) => {
                    const current = await companyCatalog(records, codec);
                    if (!current) {
                        return;
                    }
                    const revoked = current.filter(isRevoked);
                    for (const { key } of revoked) {
                        await resultOf(records.delete(prefixRange(dataPrefix(key.at(-1)))));
                        await resultOf(records.delete(key));
                    }
                    return { changed: revoked.length > 0, bootChanged: revoked.length > 0 };
                },
                { scoped: false, useKey: true }
            );
        },
        async getOverlays(readEntries, { isCurrent = () => true } = {}) {
            const current = () => scopeIsCurrent() && isCurrent();
            if (!current()) {
                return;
            }
            const entries = await readEntries();
            const overlays = await withOfflineOwner(
                owner,
                () =>
                    current() &&
                    entries.filter(({ state, value }) => {
                        const params = value.request.params;
                        const context = params.kwargs?.context ?? params.context;
                        return (
                            state === "pending" &&
                            serializeCompanies(context?.allowed_company_ids) === companies
                        );
                    })
            );
            return current() ? overlays || undefined : undefined;
        },
    };
}
