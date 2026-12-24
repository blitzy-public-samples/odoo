import { IDBQuotaExceededError, IndexedDB } from "@web/core/utils/indexed_db";
import { router } from "../browser/router";
import { deepCopy } from "../utils/objects";
import { Crypto, CRYPTO_ALGO } from "../crypto";
import { ConnectionLostError, rpc } from "./rpc";

let rpcCache;
let diskViewRead;

export function setRPCDiskViewRead(readView) {
    diskViewRead = readView;
    return () => {
        if (diskViewRead === readView) {
            diskViewRead = undefined;
        }
    };
}

// Must match the table and key built by rpc._rpc for cached reads.
export function getRPCDiskReference(url, params) {
    return { table: params?.method || url, key: JSON.stringify({ url, params }) };
}

export function setRPCCache(cache, { diskOnly = false } = {}) {
    rpcCache = cache;
    rpc.setCache(
        diskOnly && cache
            ? {
                  read: (table, key, _fallback, settings) => cache.readDiskOnly(table, key, settings),
                  invalidate: (tables) => cache.invalidate(tables),
              }
            : cache
    );
}

export async function readCachedRPC(url, params = {}, onSource) {
    const cache = rpcCache;
    const { table, key } = getRPCDiskReference(url, params);
    const entry = await cache?.readDisk(table, key, Date.now(), (data, savedAt) => ({ data, savedAt }));
    if (entry && cache === rpcCache && !cache.retired) {
        onSource?.({ source: "disk", savedAt: entry.savedAt });
        return entry.data;
    }
}

/**
 * The rpc cache can be turned off for the current browsing session by putting
 * `cache=0` in the url (see the "Disable RPC Cache" debug menu item). This is
 * useful to check whether a bug comes from stale cached data.
 *
 * Note that the router serializes falsy values as an empty string, so a `cache`
 * key kept in the url by a previous navigation reads as `cache=`, which must be
 * understood as disabled as well.
 *
 * @returns {boolean}
 */
export function isRPCCacheDisabled() {
    return [0, "", "false"].includes(router.current.cache);
}

/**
 * @typedef {{
 * callback?: function;
 * onSource?: (info: RPCCacheSource) => void;
 * onDiskRead?: (reference: { table: string; key: string; committed: () => Promise<number> | undefined }) => void;
 * type?: "ram" | "disk";
 * update?: "once" | "always";
 * maxAge?: number; // Max age in milliseconds.
 *                  // Defines the validity of a new entry created by this call.
 *                  // On read, the entry is checked against last stored expiry time; if expired, it is ignored.
 * noCache?: boolean;
 * ignoreConnectionLostOnHit?: boolean;
 * }} RPCCacheSettings
 */

/** @typedef {{ source: "ram" | "disk" | "network", savedAt: number }} RPCCacheSource (epoch milliseconds). */

const callbackCopyObservers = new WeakMap();

export function observeRPCCacheCallbackCopy(networkResult, observer) {
    callbackCopyObservers.set(networkResult, observer);
}

function jsonEqual(v1, v2) {
    return JSON.stringify(v1) === JSON.stringify(v2);
}

function validateSettings({ type, update }) {
    if (!["ram", "disk"].includes(type)) {
        throw new Error(`Invalid "type" settings provided to RPCCache: ${type}`);
    }
    if (!["always", "once"].includes(update)) {
        throw new Error(`Invalid "update" settings provided to RPCCache: ${update}`);
    }
}

const ONE_YEAR = luxon.Duration.fromObject({ years: 1 }).toMillis();
const MAX_STORAGE_SIZE = 2 * 1024 * 1024 * 1024; // 2Gb
const diskObservers = new Map();

export function observeRPCDiskReads(table, callback) {
    const observers = diskObservers.get(table) ?? new Set();
    diskObservers.set(table, observers);
    observers.add(callback);
    return () => observers.delete(callback);
}

class RamCache {
    constructor() {
        this.ram = {};
    }

    write(table, key, value) {
        if (!(table in this.ram)) {
            this.ram[table] = {};
        }
        this.ram[table][key] = value;
    }

    read(table, key) {
        return this.ram[table]?.[key];
    }

    delete(table, key) {
        delete this.ram[table]?.[key];
    }

    invalidate(tables = null) {
        if (tables) {
            tables = typeof tables === "string" ? [tables] : tables;
            for (const table of tables) {
                if (table in this.ram) {
                    this.ram[table] = {};
                }
            }
        } else {
            this.ram = {};
        }
    }
}

class RPCReadCache {
    constructor(name, version, secret) {
        this.crypto = new Crypto(secret);
        this.indexedDB = new IndexedDB(name, version + CRYPTO_ALGO);
        this.ramCache = new RamCache();
        this.pendingRequests = {};
    }

    async checkSize() {
        const { usage } = await navigator.storage.estimate();
        if (usage > MAX_STORAGE_SIZE) {
            console.log(`Deleting indexedDB database as maximum storage size is reached`);
            return this.indexedDB.deleteDatabase();
        }
    }

    async readDisk(table, key, now = Date.now(), onRead = (data) => data) {
        if (this.retired) {
            return;
        }
        const entry = await this.indexedDB.read(table, key);
        if (this.retired || !entry || entry.expires < now) {
            return;
        }
        let data;
        try {
            data = await this.crypto.decrypt(entry.data);
        } catch {
            return;
        }
        if (!this.retired) {
            return onRead(data, entry.savedAt ?? entry.timestamp);
        }
    }

    notifySource(callback, source, savedAt) {
        queueMicrotask(() => {
            if (!this.retired) {
                callback({ source, savedAt });
            }
        });
    }

    /**
     * @param {string} table
     * @param {string} key
     * @param {function} fallback
     * @param {RPCCacheSettings} settings
     */
    read(
        table,
        key,
        fallback,
        {
            callback = () => {},
            onSource,
            onDiskRead,
            type = "ram",
            update = "once",
            maxAge = ONE_YEAR,
            noCache = false,
            ignoreConnectionLostOnHit = false,
        } = {}
    ) {
        validateSettings({ type, update });
        if (this.retired) {
            return Promise.reject(new ConnectionLostError(table));
        }
        if (diskViewRead && table === "get_views") {
            return this.readDiskOnly(table, key, { type, update, noCache, onSource });
        }
        const copyResult = (result) => {
            if (this.retired) {
                throw new ConnectionLostError(table);
            }
            return deepCopy(result);
        };

        const ramEntry = !noCache ? this.ramCache.read(table, key) : null;
        const isExpired = ramEntry?.expires && ramEntry?.expires < Date.now();
        let ramValue = !isExpired ? ramEntry?.data : null;

        const notifyDiskRead = (entry) => {
            const observers = diskObservers.get(table);
            if (type === "disk" && (onDiskRead || observers?.size)) {
                const reference = { table, key, committed: () => entry?.diskCommit };
                onDiskRead?.(reference);
                observers?.forEach((observer) => observer(reference));
            }
        };
        const requestKey = `${table}/${key}`;
        const pendingRequest = this.pendingRequests[requestKey];
        if (pendingRequest) {
            if (!noCache) {
                // never do the same call multiple times in parallel => return the same value for all
                // those calls, but store their callback to call them when/if the real value is obtained
                pendingRequest.callbacks.push(callback);
                pendingRequest.ignoreConnectionLostOnHit &&= ignoreConnectionLostOnHit;
                if (onSource && ramValue) {
                    const { savedAt: networkSavedAt } = pendingRequest;
                    const savedAt = ramEntry.savedAt ?? networkSavedAt;
                    if (savedAt !== undefined) {
                        this.notifySource(onSource, "ram", savedAt);
                    }
                    if (networkSavedAt === undefined) {
                        (pendingRequest.sourceCallbacks ??= []).push(onSource);
                    } else if (ramEntry.savedAt !== undefined) {
                        this.notifySource(onSource, "network", networkSavedAt);
                    }
                }
                notifyDiskRead(ramEntry);
                return ramValue.then(copyResult);
            } else {
                pendingRequest.invalidated = true;
            }
        }

        if (!ramValue || update === "always") {
            const request = { callbacks: [callback], invalidated: false, ignoreConnectionLostOnHit };
            if (onSource) {
                request.sourceCallbacks = [onSource];
            }
            this.pendingRequests[requestKey] = request;
            const now = Date.now();
            const entry = { timestamp: now, expires: now + maxAge };

            // execute the fallback and write the result in the caches
            entry.data = new Promise((resolve, reject) => {
                const fromCache = Promise.withResolvers();
                let fromCacheValue;
                const resolveCached = (value, source, savedAt) => {
                    resolve(value);
                    fromCacheValue = value;
                    if (!this.retired && request.savedAt === undefined) {
                        entry.savedAt = savedAt;
                        request.sourceCallbacks?.forEach((cb) => this.notifySource(cb, source, savedAt));
                    }
                };
                const onFullfilled = (result) => {
                    resolve(result);
                    if (this.retired) {
                        return;
                    }
                    const savedAt = (request.savedAt = Date.now());
                    request.sourceCallbacks?.forEach((cb) => this.notifySource(cb, "network", savedAt));
                    // call the pending request callbacks with the result
                    const hasChanged = !!fromCacheValue && !jsonEqual(fromCacheValue, result);
                    const observeCopy = request.invalidated ? undefined : callbackCopyObservers.get(result);
                    request.callbacks.forEach((cb) => {
                        const copy = deepCopy(result);
                        observeCopy?.(copy);
                        cb(copy, hasChanged);
                    });
                    if (request.invalidated) {
                        return result;
                    }
                    delete this.pendingRequests[requestKey];
                    // update the ram and optionally the disk caches with the latest data
                    const timestamps = { timestamp: now, expires: now + maxAge, savedAt };
                    if (type === "disk") {
                        entry.diskCommit = this.crypto.encrypt(result).then(async (data) => {
                            if (this.retired) {
                                throw new ConnectionLostError(table);
                            }
                            await this.indexedDB.write(table, key, { data, ...timestamps });
                            return now;
                        });
                        entry.diskCommit.catch((error) => {
                            if (error instanceof IDBQuotaExceededError) {
                                this.indexedDB.deleteDatabase();
                            } else if (!(error instanceof ConnectionLostError)) {
                                throw error;
                            }
                        });
                    }
                    this.ramCache.write(table, key, {
                        data: Promise.resolve(result), ...timestamps, diskCommit: entry.diskCommit,
                    });
                    return result;
                };
                const onRejected = async (error) => {
                    await fromCache.promise;
                    if (this.retired) {
                        reject(error);
                        return;
                    }
                    if (!request.invalidated) {
                        delete this.pendingRequests[requestKey];
                        if (!fromCacheValue) {
                            this.ramCache.delete(table, key); // remove rejected prom from ram cache
                        }
                    }
                    if (!fromCacheValue) {
                        reject(error);
                    } else if (!(request.ignoreConnectionLostOnHit && error instanceof ConnectionLostError)) {
                        throw error;
                    }
                };
                fallback().then(onFullfilled, onRejected);

                // speed up the request by using the caches
                if (ramValue) {
                    // ramValue is always already resolved here, as it can't be pending (otherwise
                    // we would have early returned because of `pendingRequests`) and it would have
                    // been removed from the ram cache if it had been rejected
                    // => no need to define a `catch` callback.
                    ramValue.then((value) => {
                        resolveCached(value, "ram", ramEntry.savedAt ?? ramEntry.timestamp);
                        fromCache.resolve();
                    });
                } else if (type === "disk" && !noCache) {
                    this.readDisk(table, key, now, (data, savedAt) =>
                        resolveCached(data, "disk", savedAt)
                    ).finally(() => fromCache.resolve());
                } else {
                    fromCache.resolve(); // fromCacheValue will remain undefined
                }
            });
            this.ramCache.write(table, key, entry);
            notifyDiskRead(entry);
            ramValue = entry.data;
        } else {
            notifyDiskRead(ramEntry);
            if (onSource) {
                this.notifySource(onSource, "ram", ramEntry.savedAt ?? ramEntry.timestamp);
            }
        }

        return ramValue.then(copyResult);
    }

    readDiskOnly(table, key, settings) {
        if (table === "get_views" && diskViewRead) {
            return diskViewRead(key, (selected) => this._readDiskOnly(table, selected, settings));
        }
        return this._readDiskOnly(table, key, settings);
    }

    async _readDiskOnly(table, key, { type = "ram", update = "once", noCache, onSource } = {}) {
        validateSettings({ type, update });
        const entry =
            type === "disk" &&
            !noCache &&
            (await this.readDisk(table, key, Date.now(), (data, savedAt) => ({ data, savedAt })));
        if (!entry || this.retired) {
            throw new ConnectionLostError(table);
        }
        if (onSource) {
            this.notifySource(onSource, "disk", entry.savedAt);
        }
        return entry.data;
    }

    retire() {
        this.retired = true;
        this.invalidateRAM();
    }

    invalidate(tables) {
        this.indexedDB.invalidate(tables);
        this.invalidateRAM(tables);
    }

    invalidateRAM(tables) {
        this.ramCache.invalidate(tables);
        // flag the pending requests as invalidated s.t. we don't write their results in caches
        for (const key in this.pendingRequests) {
            this.pendingRequests[key].invalidated = true;
        }
        this.pendingRequests = {};
    }
}

export class RPCCache extends RPCReadCache {
    constructor(name, version, secret) {
        super(name, version, secret);
        this.checkSize();
    }

    static forOfflineBoot(name, version, readKey) {
        return new RPCReadCache(name, version, readKey);
    }
}
