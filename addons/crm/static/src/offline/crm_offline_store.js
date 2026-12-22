import { Crypto } from "@web/core/crypto";
import {
    getActiveOwner,
    getBoundOfflineOwner,
    getReadKey,
    invalidateBootReadiness,
    registerPurge,
    withOfflineOwner,
} from "@web/core/offline/offline_scope";

const DATABASE = "crm_offline";
const STORE = "records";
const VERSION = 1;
const EVICTION_BATCH_SIZE = 10;
const MAX_MESSAGE_ID = Number.MAX_SAFE_INTEGER;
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

function openDatabase(owner) {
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
            const records = request.result.createObjectStore(STORE, {
                keyPath: "key",
            });
            records.createIndex("pipelineByTime", "pipelineOrder");
            records.createIndex("snapshotByTime", "snapshotOrder");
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
    })
        .then((db) => discardInactiveNamespaces(db, owner))
        .catch((error) => {
            database = undefined;
            throw error;
        });
    return database;
}

function discardInactiveNamespaces(db, owner) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        const records = tx.objectStore(STORE);
        const namespace = ownerPrefix(owner);
        tx.oncomplete = () => resolve(db);
        tx.onabort = () => {
            db.close();
            reject(tx.error || new DOMException("", "AbortError"));
        };
        records.delete(IDBKeyRange.upperBound(namespace, true));
        records.delete(IDBKeyRange.lowerBound([...namespace, []]));
    });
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

async function transact(owner, mode, isCurrent, work) {
    const db = await openDatabase(owner);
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

function ownerPrefix({ db, uid, epoch }) {
    return [db, uid, epoch];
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
        messages: window.messages.filter(({ id }) => id >= lower && id <= upper),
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

function mergeWindows(windows, window) {
    let incoming = [window];
    const retained = [];
    for (const previous of windows) {
        if (hasNewerRequest(previous, window)) {
            incoming = incoming.flatMap((part) => subtractWindow(part, previous));
            retained.push(previous);
        } else {
            retained.push(...subtractWindow(previous, window));
        }
    }
    return [...retained, ...incoming].sort((a, b) => a.lower - b.lower);
}

function mergeHistory(previous, { fields, activities, window }, savedAt) {
    const metadata = { ...previous?.fields };
    for (const [name, value] of Object.entries(fields || {})) {
        if (!(metadata[name]?.savedAt > savedAt)) {
            metadata[name] = { value, savedAt };
        }
    }
    const windows = previous?.windows ?? [];
    const captured = window && captureWindow(window, savedAt);
    return {
        fields: metadata,
        activities:
            activities !== undefined && !(previous?.activities?.savedAt > savedAt)
                ? { value: activities, savedAt }
                : previous?.activities,
        windows: captured ? mergeWindows(windows, captured) : windows,
    };
}

function historyView(history) {
    if (!history) {
        return;
    }
    const gaps = [];
    let next = 1;
    for (const { lower, upper } of history.windows) {
        if (next < lower) {
            gaps.push({ lower: next, upper: lower - 1 });
        }
        next = upper + 1;
    }
    if (next <= MAX_MESSAGE_ID) {
        gaps.push({ lower: next, upper: MAX_MESSAGE_ID });
    }
    return {
        ...history,
        messages: [...history.windows].reverse().flatMap(({ messages }) => messages),
        gaps,
    };
}

registerPurge((previous, reason) => {
    const active = getBoundOfflineOwner();
    if (reason === "owner_changed" && active && active.epoch !== previous.epoch) {
        return withOfflineOwner(active, () => openDatabase(active));
    }
});

/** Supply live ordered company IDs and, for delayed loads, an isCurrent check owned by the view. */
export async function openCrmOfflineStore({ owner, getCompanyIds } = {}) {
    const companies = serializeCompanies(getCompanyIds?.());
    owner ??= await getActiveOwner();
    if (!owner || owner.state !== "active" || !companies) {
        return null;
    }
    const namespace = ownerPrefix(owner);
    const prefix = [...namespace, companies];
    const versionKey = [...namespace, "accessVersion"];
    const keyFor = (...parts) => [...prefix, ...parts];
    const scopeIsCurrent = () => serializeCompanies(getCompanyIds()) === companies;

    async function run(mode, { isCurrent = () => true, accessVersion } = {}, work, useKey = true) {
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
            transact(owner, mode, current, async (records, resume) => {
                if (accessVersion !== undefined) {
                    const version = await resultOf(records.get(versionKey));
                    if ((version?.value ?? null) !== accessVersion) {
                        return;
                    }
                }
                return work(
                    records,
                    codec && {
                        encrypt: (value) => resume(codec.encrypt(value)),
                        decrypt: (data) => resume(codec.decrypt(data)),
                    }
                );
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

    function read(options, work) {
        return allowUnavailable(() => run("readonly", options, work));
    }

    async function readValue(key, options) {
        return read(options, async (records, codec) =>
            decode(codec, await resultOf(records.get(key)))
        );
    }

    function retireReadiness(scope) {
        if (getBoundOfflineOwner()?.epoch === owner.epoch) {
            return invalidateBootReadiness(scope);
        }
    }

    async function indexSnapshot(records, id, savedAt) {
        const key = keyFor("snapshot", id);
        const previous = await resultOf(records.get(key));
        if (!(previous?.snapshotOrder.at(-1) > savedAt)) {
            await resultOf(records.put({ key, snapshotOrder: [...prefix, savedAt] }));
        }
    }

    async function deleteSnapshots(records, ids, { revoked = false } = {}) {
        for (const id of ids) {
            await resultOf(records.delete(keyFor("lead", id)));
            await resultOf(records.delete(keyFor("history", id)));
            await resultOf(records.delete(keyFor("snapshot", id)));
            if (revoked) {
                await resultOf(records.delete(keyFor("chatterDraft", id)));
            }
        }
    }

    async function evictOldest(options) {
        return run("readwrite", options, async (records, codec) => {
            const oldest = await resultOf(
                records.index("snapshotByTime").getAllKeys(prefixRange(prefix), EVICTION_BATCH_SIZE)
            );
            if (!oldest.length) {
                return false;
            }
            await deleteSnapshots(records, new Set(oldest.map((key) => key.at(-1))));
            await resultOf(records.delete(prefixRange(keyFor("readiness"))));
            await resultOf(
                records.put({
                    key: keyFor("eviction"),
                    data: await codec.encrypt(true),
                })
            );
            return true;
        });
    }

    async function write(options, work) {
        const attempt = () => run("readwrite", options, work);
        return Boolean(
            await allowUnavailable(async () => {
                try {
                    return await attempt();
                } catch (error) {
                    if (error.name !== "QuotaExceededError") {
                        throw error;
                    }
                    if (!(await evictOldest(options))) {
                        return false;
                    }
                    await retireReadiness();
                    return attempt();
                }
            }, false)
        );
    }

    function put(records, key, data, extra = {}) {
        return resultOf(records.put({ key, data, ...extra }));
    }

    function saveValue(key, value, options) {
        return write(options, async (records, codec) => {
            await put(records, key, await codec.encrypt(value));
            return true;
        });
    }

    async function invalidate(options, remove) {
        const cleared = await allowUnavailable(() =>
            run(
                "readwrite",
                options,
                async (records) => {
                    if (await remove(records)) {
                        await resultOf(
                            records.put({ key: versionKey, value: crypto.randomUUID() })
                        );
                        return true;
                    }
                    return false;
                },
                false
            )
        );
        if (cleared !== false && scopeIsCurrent()) {
            await retireReadiness();
        }
        return Boolean(cleared);
    }

    return {
        getAccessSignature(options) {
            return readValue([...namespace, "accessSignature"], options);
        },
        saveAccessSignature(signature, options) {
            return saveValue([...namespace, "accessSignature"], signature, options);
        },
        getAccessVersion(options) {
            return read(options, async (records) => ({
                version: (await resultOf(records.get(versionKey)))?.value ?? null,
            }));
        },
        savePipeline(state, { savedAt = Date.now(), ...options } = {}) {
            const target = pipelineKey(state);
            const key = keyFor("pipeline", ...target);
            return write(options, async (records, codec) => {
                const previous = await resultOf(records.get(key));
                if (previous?.savedAt > savedAt) {
                    return false;
                }
                const data = await codec.encrypt({ ...state, savedAt });
                await put(records, key, data, { savedAt, pipelineOrder: [...prefix, savedAt] });
                const bookmark = keyFor("latestPipeline");
                const latest = await resultOf(records.get(bookmark));
                if (!(latest?.savedAt > savedAt)) {
                    await resultOf(records.put({ key: bookmark, savedAt, target }));
                }
                return true;
            });
        },
        getPipeline(state, options) {
            return state
                ? readValue(keyFor("pipeline", ...pipelineKey(state)), options)
                : read(options, async (records, codec) => {
                      const latest = await resultOf(records.get(keyFor("latestPipeline")));
                      if (latest) {
                          const key = keyFor("pipeline", ...latest.target);
                          return decode(codec, await resultOf(records.get(key)));
                      }
                  });
        },
        listPipelines(options) {
            return read(options, async (records, codec) => {
                const rows = await resultOf(
                    records.index("pipelineByTime").getAll(prefixRange(prefix))
                );
                const states = await Promise.all(rows.reverse().map((row) => decode(codec, row)));
                return states.filter(Boolean);
            });
        },
        saveLead(id, data, { savedAt = Date.now(), ...options } = {}) {
            const key = keyFor("lead", id);
            return write(options, async (records, codec) => {
                const previous = await resultOf(records.get(key));
                if (previous?.savedAt > savedAt) {
                    return false;
                }
                await put(records, key, await codec.encrypt({ data, savedAt }), { savedAt });
                await indexSnapshot(records, id, savedAt);
                return true;
            });
        },
        getLead(id, options) {
            return readValue(keyFor("lead", id), options);
        },
        getSavedLeadIds(options) {
            return read(options, async (records) => {
                const keys = await resultOf(records.getAllKeys(prefixRange(keyFor("snapshot"))));
                return keys.map((key) => key.at(-1));
            });
        },
        saveHistory(id, patch, { savedAt = Date.now(), ...options } = {}) {
            const key = keyFor("history", id);
            return write(options, async (records, codec) => {
                const row = await resultOf(records.get(key));
                const data = await codec.encrypt(
                    mergeHistory(await decode(codec, row), patch, savedAt)
                );
                await put(records, key, data);
                await indexSnapshot(records, id, savedAt);
                return true;
            });
        },
        async getHistory(id, options) {
            return historyView(await readValue(keyFor("history", id), options));
        },
        getChatterDraft(id, options) {
            return readValue(keyFor("chatterDraft", id), options);
        },
        saveChatterDraft(id, draft, options) {
            return saveValue(keyFor("chatterDraft", id), draft, options);
        },
        deleteChatterDraft(id, options) {
            return allowUnavailable(() =>
                run("readwrite", options, (records) => resultOf(records.delete(keyFor("chatterDraft", id))), false)
            );
        },
        savePrimedList(kind, values, options) {
            return PRIMED_LISTS.has(kind) && saveValue(keyFor("primed", kind), values, options);
        },
        getPrimedList(kind, options) {
            if (PRIMED_LISTS.has(kind)) {
                return readValue(keyFor("primed", kind), options);
            }
        },
        saveReadiness({ epoch, generation = null, registryHash, resources, scope }, options) {
            if (epoch !== owner.epoch) {
                return false;
            }
            return saveValue(
                keyFor("readiness", scope, generation ?? ""),
                { epoch, generation, registryHash, resources: [...new Set(resources)].sort(), scope },
                options
            );
        },
        async getReadiness({ generation = null, registryHash, scope, resources }, options) {
            const ready = await readValue(keyFor("readiness", scope, generation ?? ""), options);
            if (ready?.epoch === owner.epoch && ready.generation === generation &&
                ready.registryHash === registryHash && ready.scope === scope &&
                resources.length === ready.resources.length && resources.every((url, i) => url === ready.resources[i])) {
                return ready;
            }
        },
        discardReadiness(scope, generation) {
            return allowUnavailable(() => run("readwrite", {}, (records) =>
                resultOf(records.delete(keyFor("readiness", scope, generation)))
            ));
        },
        getEvictionNotice(options) {
            return readValue(keyFor("eviction"), options);
        },
        evictLeads(ids, options) {
            return invalidate(options, async (records) => {
                if (!ids.length) {
                    return false;
                }
                await deleteSnapshots(records, ids, { revoked: true });
                await resultOf(records.delete(prefixRange(keyFor("readiness"))));
                return true;
            });
        },
        clearReadData({ allCompanies = false, ...options } = {}) {
            return invalidate(options, async (records) => {
                await resultOf(records.delete(prefixRange(allCompanies ? namespace : prefix)));
                return true;
            });
        },
        purgeRevokedCompanies(allowedIds, options) {
            const allowed = new Set(allowedIds);
            return invalidate(options, async (records) => {
                const keys = await resultOf(records.getAllKeys(prefixRange(namespace)));
                const revoked = new Set(
                    keys
                        .map((key) => key[3])
                        .filter(
                            (companySet) =>
                                companySet !== "accessVersion" && companySet !== "accessSignature" &&
                                JSON.parse(companySet).some((id) => !allowed.has(id))
                        )
                );
                for (const companySet of revoked) {
                    await resultOf(records.delete(prefixRange([...namespace, companySet])));
                }
                return Boolean(revoked.size);
            });
        },
        async getOverlays(readEntries, { isCurrent = () => true } = {}) {
            const current = () => scopeIsCurrent() && isCurrent();
            if (!current()) {
                return;
            }
            const entries = await readEntries();
            const overlays = await withOfflineOwner(owner, () => {
                return (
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
            });
            return current() ? overlays || undefined : undefined;
        },
    };
}
