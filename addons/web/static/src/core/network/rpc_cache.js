import {
    IDBQuotaExceededError,
    IndexedDB,
    VERSION_KEY,
    VERSION_TABLE,
} from "@web/core/utils/indexed_db";
import { browser } from "../browser/browser";
import { router } from "../browser/router";
import { deepCopy } from "../utils/objects";
import { uuid } from "../utils/strings";
import { Crypto, CRYPTO_ALGO } from "../crypto";
import { ConnectionLostError, rpc, rpcBus } from "./rpc";

const rpcReadScopes = new WeakMap();

export function rpcWithReadScope(send, url, params, settings, isCurrent) {
    // Stock RPC events keep params by reference, even when callers reuse their input object.
    const requestParams = { ...params };
    const readScope = { isCurrent };
    rpcReadScopes.set(requestParams, readScope);
    const requestSettings = settings?.cache
        ? { ...settings, cache: { ...settings.cache, readScope } }
        : settings;
    return send(url, requestParams, requestSettings);
}

export function isRetiredRPCRead({ data }) {
    const scope = rpcReadScopes.get(data?.params);
    return (scope?.hasCurrent ?? scope?.isCurrent)?.() === false;
}

let rpcCache;
let diskOnlyCache;
let diskViewRead;
let forwardingAccessClear = false;
const accessScopes = new Set();
const RPC_DATABASE = "rpc";
const ACCESS_CHANNEL = "rpc-cache-access-revoked";
let accessSender;
export const RPC_ACCESS_STAMP = "__rpcAccessStamp__";

const accessKey = (database) => `rpc-cache-access:${database}`;

export async function withCacheDBLock(name, mode, work, unavailable = () => undefined) {
    const { locks } = browser.navigator;
    if (!locks) {
        return work();
    }
    let operation;
    try {
        await locks.request(`idb-access:${name}`, { mode }, () => {
            operation = Promise.resolve().then(work);
            return operation;
        });
    } catch (error) {
        if (operation || !(error instanceof DOMException)) {
            throw error;
        }
        return unavailable();
    }
    return operation;
}

const ADD_TABLES = Symbol();

export function lockCacheIndexedDB(Base) {
    // Chromium can stall a schema change if another tab reopens the database
    // while IndexedDB is waiting for its old connections to close.
    return class extends Base {
        async _execute(callback, version) {
            if (!browser.navigator.locks) {
                return super._execute(callback, version);
            }
            if (version !== undefined) {
                this._nextCacheVersion = version;
                return ADD_TABLES;
            }
            const unavailable = () => callback();
            const result = await withCacheDBLock(
                this.name,
                "shared",
                () => super._execute(callback),
                unavailable
            );
            return result === ADD_TABLES
                ? withCacheDBLock(
                      this.name,
                      "exclusive",
                      () => this._openWithTables(callback),
                      unavailable
                  )
                : result;
        }

        async _openWithTables(callback, version) {
            const result = await super._execute(callback, version);
            return result === ADD_TABLES
                ? this._openWithTables(callback, this._nextCacheVersion)
                : result;
        }

        async _deleteDatabase(callback) {
            if (!browser.navigator.locks) {
                return super._deleteDatabase(callback);
            }
            await withCacheDBLock(this.name, "exclusive", () =>
                super._deleteDatabase(() => undefined)
            );
            return callback();
        }
    };
}

export const CacheIndexedDB = lockCacheIndexedDB(IndexedDB);

function getSharedLocalStorage() {
    const storage = browser.localStorage;
    return storage instanceof Storage ? storage : undefined;
}

export function getRPCReadToken(database) {
    try {
        return getSharedLocalStorage()?.getItem(accessKey(database));
    } catch (error) {
        if (!(error instanceof DOMException)) {
            throw error;
        }
    }
}

export async function withRPCDiskAccess(database, work, mode = "shared") {
    const { locks } = browser.navigator;
    if (!locks) {
        return;
    }
    const { promise, resolve, reject } = Promise.withResolvers();
    try {
        locks
            .request(accessKey(database), { mode }, async () => {
                try {
                    resolve(await work());
                } catch (error) {
                    reject(error);
                }
            })
            .catch(reject);
        return await promise;
    } catch (error) {
        if (!(error instanceof DOMException)) {
            throw error;
        }
    }
}

export function isRPCDiskCurrent(database, token, purged) {
    return token !== undefined && token === (purged ?? null) && token === getRPCReadToken(database);
}

export function registerRPCReadAccess(matches, onRevoke) {
    accessScopes.add(matches);
    const database = () => rpcCache?.indexedDB.name ?? RPC_DATABASE;
    const channel = browser.BroadcastChannel && new browser.BroadcastChannel(ACCESS_CHANNEL);
    let notified;
    const notify = (token, announced = true) => {
        const current = getRPCReadToken(database());
        if (token !== notified && (!announced || current === undefined || token === current)) {
            notified = token;
            onRevoke();
        }
    };
    const onStorage = ({ key, newValue }) => {
        if (key === accessKey(database()) && newValue !== accessSender) {
            notify(newValue);
        }
    };
    browser.addEventListener("storage", onStorage);
    channel?.addEventListener("message", ({ data }) => {
        if (data?.sender && data.sender !== accessSender && data.database === database()) {
            notify(data.token, data.announced);
        }
    });
    return () => {
        accessScopes.delete(matches);
        browser.removeEventListener("storage", onStorage);
        channel?.close();
    };
}

function clearRPCDisk(database, token, recovery) {
    return withCacheDBLock(
        database,
        "shared",
        () => clearExistingRPCDisk(database, token, recovery),
        () => false
    );
}

function clearExistingRPCDisk(database, token, recovery) {
    return new Promise((resolve, reject) => {
        const open = browser.indexedDB.open(database);
        open.onerror = () => resolve(false);
        open.onsuccess = () => {
            const db = open.result;
            try {
                const tables = [...db.objectStoreNames];
                if (!tables.includes(VERSION_TABLE)) {
                    return resolve(false);
                }
                const tx = db.transaction(tables, "readwrite");
                const versions = tx.objectStore(VERSION_TABLE);
                let complete = false;
                tx.oncomplete = () => resolve(complete);
                tx.onabort = () => resolve(false);
                const clear = () => {
                    for (const table of tables) {
                        if (table !== VERSION_TABLE) {
                            tx.objectStore(table).clear();
                        }
                    }
                    versions.put(token, RPC_ACCESS_STAMP);
                };
                if (recovery) {
                    const version = versions.get(VERSION_KEY);
                    const stamp = versions.get(RPC_ACCESS_STAMP);
                    stamp.onsuccess = () => {
                        const missingVersion = version.result === undefined;
                        if (
                            !recovery.isCurrent() ||
                            (!missingVersion && version.result !== recovery.version)
                        ) {
                            return;
                        }
                        if (missingVersion) {
                            versions.put(recovery.version, VERSION_KEY);
                        }
                        if (missingVersion || (stamp.result ?? null) !== token) {
                            clear();
                        }
                        complete = true;
                    };
                } else {
                    clear();
                    complete = true;
                }
            } catch (error) {
                reject(error);
            } finally {
                db.close();
            }
        };
    });
}

function revokeDisk(db) {
    const token = (accessSender = browser.crypto.randomUUID?.() ?? uuid());
    let announced = false;
    if (token) {
        try {
            const storage = getSharedLocalStorage();
            const key = accessKey(db.name);
            if (storage?.getItem(key) !== undefined) {
                storage.setItem(key, token);
                announced = true;
            }
        } catch (error) {
            if (!(error instanceof DOMException)) {
                throw error;
            }
        }
    }
    if (token && browser.BroadcastChannel) {
        const channel = new browser.BroadcastChannel(ACCESS_CHANNEL);
        channel.postMessage({ database: db.name, sender: token, token, announced });
        channel.close();
    }
    if (!token || !browser.navigator.locks) {
        return db.invalidate();
    }
    return withRPCDiskAccess(
        db.name,
        async () => {
            if (announced && getRPCReadToken(db.name) !== token) {
                return;
            }
            await db.read(VERSION_TABLE, VERSION_KEY);
            return clearRPCDisk(db.name, token);
        },
        "exclusive"
    );
}

export function setRPCDiskViewRead(readView, { allowRam = false } = {}) {
    if (allowRam && !rpcCache) {
        throw new ConnectionLostError("get_views");
    }
    const previous = diskViewRead;
    const selection = { readView, allowRam };
    diskViewRead = selection;
    return () => {
        if (diskViewRead === selection) {
            diskViewRead = previous;
        }
    };
}

// Must match the table and key built by rpc._rpc for cached reads.
export function getRPCDiskReference(url, params) {
    return { table: params?.method || url, key: JSON.stringify({ url, params }) };
}

export function setRPCCache(cache, { diskOnly = false } = {}) {
    rpcCache = cache;
    diskOnlyCache = diskOnly ? cache : undefined;
    rpc.setCache(
        diskOnlyCache
            ? {
                  read: (table, key, _fallback, settings) =>
                      cache.readDiskOnly(table, key, settings),
                  invalidate: (tables) => cache.invalidate(tables),
              }
            : cache
    );
}

export function revokeRPCCache(registryHash, { scopedReadsOnly = false } = {}) {
    const db =
        rpcCache?.indexedDB ??
        (registryHash && new CacheIndexedDB(RPC_DATABASE, registryHash + CRYPTO_ALGO));
    const purge = db && revokeDisk(db);
    if (rpcCache) {
        rpcCache.accessGeneration++;
        if (!scopedReadsOnly) {
            rpcCache.unscopedReadGeneration = rpcCache.accessGeneration;
        }
        rpcCache.invalidateRAM();
    }
    forwardingAccessClear = true;
    try {
        rpcBus.trigger("CLEAR-CACHES");
    } finally {
        forwardingAccessClear = false;
    }
    return purge;
}

export function prepareRPCDiskHandoff(registryHash) {
    const cache = diskOnlyCache;
    if (cache?.diskVersion !== registryHash + CRYPTO_ALGO) {
        return;
    }
    const access = cache.beginAccess();
    const handoff = {};
    cache.bootDiskHandoff = handoff;
    const isCurrent = () =>
        cache === diskOnlyCache &&
        cache.bootDiskHandoff === handoff &&
        access.token !== undefined &&
        cache.isReadable(access.generation, access);
    return async (rows, isRouteCurrent, load) => {
        if (!isCurrent()) {
            return load();
        }
        handoff.rows = new Map(rows.map((row) => [`${row.table}/${row.key}`, row]));
        handoff.isCurrent = () => isCurrent() && isRouteCurrent();
        try {
            return await load();
        } finally {
            if (cache.bootDiskHandoff === handoff) {
                cache.bootDiskHandoff = undefined;
            }
        }
    };
}

export async function readCachedRPC(url, params = {}, onSource) {
    const cache = rpcCache;
    if (!cache) {
        return;
    }
    const access = cache.beginAccess();
    const { table, key } = getRPCDiskReference(url, params);
    const entry = await cache._readSavedDiskEntry(table, key, access);
    const isCurrent = () => cache === rpcCache && cache.isReadable(access.generation, access);
    if (entry && isCurrent()) {
        onSource?.({ source: "disk", savedAt: entry.savedAt ?? entry.timestamp });
        if (isCurrent()) {
            return entry.data;
        }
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

/** @typedef {{ table: string, key: string, committed: () => Promise<number> | undefined }} RPCCacheDiskReference */
/** @typedef {{ discard: (error: Error) => boolean, onDiscard?: (error: Error) => void }} RPCCacheErrorPolicy */
/** @typedef {{ type?: "ram" | "disk", update?: "once" | "always", maxAge?: number, noCache?: boolean, callback?: function,
 * onRefreshError?: (error: Error) => boolean, onSource?: (info: RPCCacheSource) => void, onDiskRead?: (reference: RPCCacheDiskReference) => void, ignoreConnectionLostOnHit?: boolean, ignoreInvalidatedHit?: boolean, errorPolicy?: RPCCacheErrorPolicy }} RPCCacheSettings */

// Provenance timestamps use Unix epoch milliseconds.
/** @typedef {{ source: "ram" | "disk" | "network", savedAt: number }} RPCCacheSource */

let callbackCopyObservers;

export function observeRPCCacheCallbackCopy(networkResult, observer) {
    (callbackCopyObservers ??= new WeakMap()).set(networkResult, observer);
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

export function observeRPCDiskReads(table, matches, callback) {
    const observers = diskObservers.get(table) ?? new Map();
    diskObservers.set(table, observers);
    observers.set(callback, matches);
    return () => {
        const removed = observers.delete(callback);
        if (removed && !observers.size) {
            diskObservers.delete(table);
        }
        return removed;
    };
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

class EndedOwnerReadError extends ConnectionLostError {
    name = "AbortError";
}

const MISSING_DISK_RECEIPT = Symbol("missing RPC disk receipt");

class RPCReadCache {
    constructor(name, version, secret) {
        this.crypto = new Crypto(secret);
        this.diskVersion = version + CRYPTO_ALGO;
        this.indexedDB = new CacheIndexedDB(name, this.diskVersion);
        this.ramCache = new RamCache();
        this.pendingRequests = {};
        this.accessGeneration = 0;
        this.unscopedReadGeneration = 0;
    }

    async checkSize() {
        const { usage } = await navigator.storage.estimate();
        if (usage > MAX_STORAGE_SIZE) {
            console.log(`Deleting indexedDB database as maximum storage size is reached`);
            return this.indexedDB.deleteDatabase();
        }
    }

    diskOperations = new Map();

    async withDiskEntry(table, key, operation) {
        const id = `${table}/${key}`;
        const fence = this.diskOperations.get(id) ?? { revision: 0, users: 0 };
        this.diskOperations.set(id, fence);
        fence.users++;
        try {
            return await operation(fence);
        } finally {
            if (!--fence.users && !fence.withheld) {
                this.diskOperations.delete(id);
            }
        }
    }

    discardDiskEntry(table, key, access) {
        this.bootDiskHandoff = undefined;
        return this.withDiskEntry(table, key, async (fence) => {
            const revision = ++fence.revision;
            fence.withheld = true;
            let deletion;
            if (!access) {
                deletion = this.indexedDB.delete(table, key);
            } else if (access.token !== undefined && browser.navigator.locks) {
                deletion = revokeDisk(this.indexedDB);
            }
            const deletionComplete = await deletion?.catch(() => false);
            if (deletionComplete && revision === fence.revision) {
                fence.withheld = false;
            }
        });
    }

    isReadable(generation, access) {
        return (
            !this.retired &&
            generation === this.accessGeneration &&
            (access?.token === undefined || access.token === getRPCReadToken(this.indexedDB.name))
        );
    }

    readError(table, error = new ConnectionLostError(table)) {
        return this.retired && this.isClientDestroyed?.() ? new EndedOwnerReadError(table) : error;
    }

    beginAccess() {
        return { token: getRPCReadToken(this.indexedDB.name), generation: this.accessGeneration };
    }

    withCurrentDisk(access, work, missingReceipt, mode) {
        const { token, generation } = access;
        if (token === undefined) {
            return;
        }
        const db = this.indexedDB;
        return withRPCDiskAccess(
            db.name,
            async () => {
                if (!this.isReadable(generation, access)) {
                    return;
                }
                const metadata = await db.read(VERSION_TABLE, [VERSION_KEY, RPC_ACCESS_STAMP]);
                if (metadata && this.isReadable(generation, access)) {
                    const version = metadata[0]?.value;
                    if (version === this.diskVersion && token === (metadata[1]?.value ?? null)) {
                        return work();
                    }
                    if (version === undefined || version === this.diskVersion) {
                        return missingReceipt;
                    }
                }
            },
            mode
        );
    }

    async _writeDiskResult(table, key, { data, now, maxAge, savedAt }, fence, canPersist) {
        if (!canPersist()) {
            return;
        }
        const completed = await this.indexedDB.write(table, key, {
            data,
            timestamp: now,
            expires: now + maxAge,
            savedAt,
        });
        if (canPersist() && (!fence.withheld || completed)) {
            fence.withheld = false;
            return now;
        }
    }

    async writeCurrentDisk(access, write, isCurrent) {
        const savedAt = await this.withCurrentDisk(access, write, MISSING_DISK_RECEIPT);
        if (savedAt !== MISSING_DISK_RECEIPT) {
            return savedAt;
        }
        return withRPCDiskAccess(
            this.indexedDB.name,
            async () => {
                if (
                    isCurrent() &&
                    (await clearRPCDisk(this.indexedDB.name, access.token, {
                        version: this.diskVersion,
                        isCurrent,
                    }))
                ) {
                    return write();
                }
            },
            "exclusive"
        );
    }

    _isScopedRead(table, key) {
        for (const matches of accessScopes) {
            if (matches(table, key)) {
                return true;
            }
        }
        return false;
    }

    _getReadAccess(table, key) {
        if (this._isScopedRead(table, key)) {
            return this.beginAccess();
        }
    }

    async readDisk(table, key, now = Date.now(), onRead = (data) => data, requestAccess) {
        if (requestAccess) {
            const { access, generation } = requestAccess;
            const entry = await this._readDiskEntry(table, key, now, access, generation);
            return entry && onRead(entry.data, entry.savedAt ?? entry.timestamp);
        }
        const access = this._getReadAccess(table, key);
        return this._readDiskEntry(table, key, now, access, this.accessGeneration, onRead);
    }

    async _readSavedDiskEntry(table, key, access) {
        const handoff = this.bootDiskHandoff;
        const id = `${table}/${key}`;
        const row = handoff?.rows?.get(id);
        const isCurrent = () =>
            handoff.isCurrent() &&
            this.isReadable(access.generation, access) &&
            !this.diskOperations.get(id)?.withheld &&
            row.expires >= Date.now();
        if (row && isCurrent()) {
            handoff.rows.delete(id);
            if ((await this.withCurrentDisk(access, () => true)) && isCurrent()) {
                return row;
            }
        }
        return this._readDiskEntry(table, key, Date.now(), access);
    }

    async _readDiskEntry(
        table,
        key,
        now,
        access,
        generation = access?.generation ?? this.accessGeneration,
        onRead
    ) {
        if (this.retired) {
            return;
        }
        return this.withDiskEntry(table, key, async (fence) => {
            const { revision } = fence;
            const isCurrent = () =>
                revision === fence.revision && this.isReadable(generation, access);
            if (fence.withheld) {
                return;
            }
            const read = () => this.indexedDB.read(table, key);
            const entry = await (access ? this.withCurrentDisk(access, read) : read());
            if (!isCurrent() || !entry || entry.expires < now) {
                return;
            }
            let data;
            try {
                data = await this.crypto.decrypt(entry.data);
            } catch {
                return;
            }
            if (isCurrent()) {
                return onRead === undefined
                    ? { data, timestamp: entry.timestamp, savedAt: entry.savedAt }
                    : onRead(data, entry.savedAt ?? entry.timestamp);
            }
        });
    }

    notifySource(callback, source, savedAt, generation, access, canReport = () => true) {
        queueMicrotask(() => {
            if (this.isReadable(generation, access) && canReport()) {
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
    read(table, key, fallback, settings = {}) {
        if (diskViewRead && table === "get_views") {
            return this.readDiskOnly(table, key, settings);
        }
        const { type = "ram", update = "once" } = settings;
        validateSettings({ type, update });
        return this.readWithCache(table, key, fallback, settings, this._getReadAccess(table, key));
    }

    readWithCache(
        table,
        key,
        fallback,
        {
            callback,
            onSource,
            onDiskRead,
            onRefreshError,
            errorPolicy,
            readScope,
            type = "ram",
            update = "once",
            maxAge = ONE_YEAR,
            noCache = false,
            ignoreConnectionLostOnHit = false,
            ignoreInvalidatedHit = false,
        },
        access
    ) {
        if (this.retired) {
            return Promise.reject(new ConnectionLostError(table));
        }
        const generation = access?.generation ?? this.accessGeneration;
        const isCurrent = () => this.isReadable(generation, access);
        const canDeliverUnscoped = () =>
            !access && !this.retired && generation >= this.unscopedReadGeneration;
        const canPreview = (request) =>
            !request.denial &&
            !request.previewInvalidated &&
            !(request.invalidated && request.ignoreInvalidatedHit);
        const copyResult = (result, request) => {
            const current = isCurrent();
            if (request?.denial || (!current && !canDeliverUnscoped())) {
                throw this.readError(table, request?.denial);
            }
            if (request && (!current || !canPreview(request))) {
                return request.network.then(
                    (value) => copyResult(value),
                    (error) => {
                        throw this.readError(table, error);
                    }
                );
            }
            if (request && request.savedAt === undefined) {
                request.previewDelivered = true;
            }
            return deepCopy(result);
        };

        const useCache = !access || (access.token !== undefined && browser.navigator.locks);
        const cachedEntry = useCache && !noCache ? this.ramCache.read(table, key) : null;
        const ramEntry = access && cachedEntry?.accessToken !== access.token ? null : cachedEntry;
        const isExpired = ramEntry?.expires && ramEntry?.expires < Date.now();
        let ramValue = !isExpired ? ramEntry?.data : null;

        const observers =
            type === "disk" && diskObservers.size ? diskObservers.get(table) : undefined;
        let matchingObservers;
        if (observers) {
            for (const [observer, matches] of observers) {
                if (matches(key)) {
                    (matchingObservers ??= []).push(observer);
                }
            }
        }
        const notifyDiskRead =
            useCache && type === "disk" && (onDiskRead || matchingObservers)
                ? (entry) => {
                      if (isCurrent()) {
                          entry.trackDiskCommit = true;
                          const reference = {
                              table,
                              key,
                              committed: () => {
                                  if (!isCurrent()) {
                                      return Promise.reject(new ConnectionLostError(table));
                                  }
                                  return entry.diskCommit;
                              },
                          };
                          onDiskRead?.(reference);
                          matchingObservers?.forEach((observer) => {
                              if (isCurrent()) {
                                  observer(reference);
                              }
                          });
                      }
                  }
                : undefined;
        const handleRefreshError = ignoreConnectionLostOnHit
            ? (error) => onRefreshError?.(error) || error instanceof ConnectionLostError
            : onRefreshError;
        const isCurrentRead = readScope?.isCurrent;
        const requestKey = `${table}/${key}`;
        const pendingRequest = this.pendingRequests[requestKey];
        if (pendingRequest) {
            const pendingEntry = pendingRequest.withdrawnEntry ?? ramEntry;
            const pendingValue = pendingRequest.withdrawnEntry?.data ?? ramValue;
            if (
                !noCache &&
                (!access || (pendingValue && pendingRequest.accessToken === access.token))
            ) {
                // never do the same call multiple times in parallel => return the same value for all
                // those calls, but store their callback to call them when/if the real value is obtained
                pendingRequest.consumers.push({
                    callback,
                    handleRefreshError,
                    isCurrentRead,
                    errorPolicy,
                });
                pendingRequest.ignoreInvalidatedHit ||= ignoreInvalidatedHit;
                if (onSource && pendingValue) {
                    const { savedAt: networkSavedAt } = pendingRequest;
                    if (pendingEntry.savedAt !== undefined && canPreview(pendingRequest)) {
                        this.notifySource(
                            onSource,
                            "ram",
                            pendingEntry.savedAt,
                            generation,
                            access,
                            () => canPreview(pendingRequest)
                        );
                    }
                    if (networkSavedAt === undefined) {
                        (pendingRequest.sourceCallbacks ??= []).push(onSource);
                    } else {
                        this.notifySource(onSource, "network", networkSavedAt, generation, access);
                    }
                }
                notifyDiskRead?.(pendingEntry);
                return pendingValue.then((value) => copyResult(value, pendingRequest));
            } else {
                pendingRequest.invalidated = true;
            }
        }

        let request;
        if (!ramValue || update === "always") {
            request = {
                consumers: [{ callback, handleRefreshError, isCurrentRead, errorPolicy }],
                invalidated: false,
                ignoreInvalidatedHit,
            };
            if (onSource) {
                request.sourceCallbacks = [onSource];
            }
            this.pendingRequests[requestKey] = request;
            const now = Date.now();
            const entry = { timestamp: now, expires: now + maxAge };
            if (access) {
                request.accessToken = entry.accessToken = access.token;
            }

            // execute the fallback and write the result in the caches
            entry.data = new Promise((resolve, reject) => {
                const fromCache = Promise.withResolvers();
                let fromCacheValue;
                const discardRequest = () => {
                    if (this.pendingRequests[requestKey] === request) {
                        delete this.pendingRequests[requestKey];
                        this.ramCache.delete(table, key);
                    }
                };
                const previewCurrent = () => canPreview(request);
                const resolveCached = (value, source, savedAt) => {
                    if (!isCurrent() || !previewCurrent() || request.savedAt !== undefined) {
                        return;
                    }
                    resolve(value);
                    fromCacheValue = value;
                    entry.savedAt = savedAt;
                    request.sourceCallbacks?.forEach((cb) =>
                        this.notifySource(cb, source, savedAt, generation, access, previewCurrent)
                    );
                };
                const onFullfilled = (result) => {
                    if (!isCurrent()) {
                        discardRequest();
                        if (canDeliverUnscoped()) {
                            resolve(result);
                        } else {
                            reject(this.readError(table));
                        }
                        return;
                    }
                    resolve(result);
                    const savedAt = (request.savedAt = Date.now());
                    request.sourceCallbacks?.forEach((cb) =>
                        this.notifySource(cb, "network", savedAt, generation, access)
                    );
                    // call the pending request callbacks with the result
                    let hasChanged;
                    const observeCopy = request.invalidated
                        ? undefined
                        : callbackCopyObservers?.get(result);
                    request.consumers.forEach(({ callback }) => {
                        if (callback && isCurrent()) {
                            hasChanged ??=
                                Boolean(fromCacheValue) && !jsonEqual(fromCacheValue, result);
                            const copy = deepCopy(result);
                            observeCopy?.(copy);
                            if (!observeCopy || isCurrent()) {
                                callback(copy, hasChanged);
                            }
                        }
                    });
                    if (request.invalidated || !isCurrent()) {
                        discardRequest();
                        return result;
                    }
                    delete this.pendingRequests[requestKey];
                    if (!useCache) {
                        return result;
                    }
                    // update the ram and optionally the disk caches with the latest data
                    const ramResult = {
                        data: Promise.resolve(result),
                        timestamp: now,
                        expires: now + maxAge,
                        savedAt,
                    };
                    if (access) {
                        ramResult.accessToken = access.token;
                    }
                    this.ramCache.write(table, key, ramResult);
                    if (type === "disk") {
                        void this.withDiskEntry(table, key, (fence) => {
                            const { revision } = fence;
                            const canPersist = () => revision === fence.revision && isCurrent();
                            const persist = this.crypto.encrypt(result).then((data) => {
                                if (canPersist()) {
                                    const write = () =>
                                        this._writeDiskResult(
                                            table,
                                            key,
                                            { data, now, maxAge, savedAt },
                                            fence,
                                            canPersist
                                        );
                                    return access
                                        ? this.writeCurrentDisk(access, write, canPersist)
                                        : write();
                                }
                            });
                            if (entry.trackDiskCommit) {
                                entry.diskCommit = ramResult.diskCommit = persist.then((time) => {
                                    if (time === undefined || !canPersist()) {
                                        throw new ConnectionLostError(table);
                                    }
                                    return time;
                                });
                                entry.diskCommit.catch(() => {});
                            }
                            return persist.catch((error) => {
                                if (error instanceof IDBQuotaExceededError) {
                                    if (access) {
                                        const { name } = this.indexedDB;
                                        return withRPCDiskAccess(
                                            name,
                                            () => {
                                                if (canPersist()) {
                                                    return clearRPCDisk(name, access.token);
                                                }
                                            },
                                            "exclusive"
                                        );
                                    }
                                    if (canPersist()) {
                                        return this.indexedDB.deleteDatabase();
                                    }
                                } else if (!access || !(error instanceof DOMException)) {
                                    throw error;
                                }
                            });
                        });
                    }
                    return result;
                };
                const finishRejection = (error) => {
                    const deliveredPreview = canPreview(request)
                        ? fromCacheValue
                        : request.previewDelivered;
                    if (!deliveredPreview) {
                        reject(error);
                    } else if (
                        !request.consumers
                            .map(({ handleRefreshError }) => handleRefreshError?.(error))
                            .every(Boolean)
                    ) {
                        throw error;
                    }
                };
                const discardDenied = (error) => {
                    const denied =
                        isCurrent() &&
                        request.consumers.some(({ errorPolicy }) => errorPolicy?.discard(error)) &&
                        isCurrent();
                    if (!denied) {
                        return false;
                    }
                    request.denial = error;
                    if (this.pendingRequests[requestKey] === request) {
                        delete this.pendingRequests[requestKey];
                    }
                    const next = this.pendingRequests[requestKey];
                    if (next) {
                        next.previewInvalidated = true;
                        next.withdrawnEntry ??= this.ramCache.read(table, key);
                    }
                    this.ramCache.delete(table, key);
                    void this.discardDiskEntry(table, key, access);
                    request.consumers.forEach(({ errorPolicy }) => errorPolicy?.onDiscard?.(error));
                    return true;
                };
                const onRejected = async (error) => {
                    if (discardDenied(error)) {
                        return finishRejection(error);
                    }
                    await fromCache.promise;
                    if (!isCurrent()) {
                        discardRequest();
                        reject(this.readError(table, error));
                        return;
                    }
                    if (!request.invalidated) {
                        if (!fromCacheValue || request.previewInvalidated) {
                            discardRequest();
                            return finishRejection(error);
                        }
                        delete this.pendingRequests[requestKey];
                    }
                    finishRejection(error);
                };
                if (readScope) {
                    readScope.hasCurrent = () =>
                        request.consumers.some(({ isCurrentRead }) => isCurrentRead?.() !== false);
                }
                request.network = fallback();
                request.network.then(onFullfilled, onRejected);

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
                } else if (useCache && type === "disk" && !noCache) {
                    this.readDisk(
                        table,
                        key,
                        now,
                        (data, savedAt) => resolveCached(data, "disk", savedAt),
                        { access, generation }
                    ).finally(() => fromCache.resolve());
                } else {
                    fromCache.resolve(); // fromCacheValue will remain undefined
                }
            });
            if (useCache && isCurrent()) {
                this.ramCache.write(table, key, entry);
                notifyDiskRead?.(entry);
            }
            ramValue = entry.data;
        } else {
            notifyDiskRead?.(ramEntry);
            if (onSource) {
                this.notifySource(
                    onSource,
                    "ram",
                    ramEntry.savedAt ?? ramEntry.timestamp,
                    generation,
                    access
                );
            }
        }

        return ramValue.then((value) => copyResult(value, request));
    }

    async readDiskOnly(table, key, { type = "ram", update = "once", noCache, onSource } = {}) {
        validateSettings({ type, update });
        if (noCache) {
            throw new ConnectionLostError(table);
        }
        const { readView, allowRam } = (table === "get_views" && diskViewRead) || {};
        const access = this.beginAccess();
        const isCurrent = () => this.isReadable(access.generation, access);
        const read = async (selected) => {
            if (allowRam && isCurrent()) {
                const entry = this.ramCache.read(table, selected);
                if (entry?.savedAt !== undefined && entry.expires >= Date.now()) {
                    const scoped =
                        entry.accessToken !== undefined ||
                        this._isScopedRead(table, selected) ||
                        (selected !== key && this._isScopedRead(table, key));
                    if (
                        !scoped ||
                        (access.token !== undefined &&
                            browser.navigator.locks &&
                            entry.accessToken === access.token)
                    ) {
                        const result = await entry.data;
                        if (!isCurrent() || this.ramCache.read(table, selected) !== entry) {
                            throw new ConnectionLostError(table);
                        }
                        if (onSource) {
                            this.notifySource(
                                onSource,
                                "ram",
                                entry.savedAt,
                                access.generation,
                                access
                            );
                        }
                        return deepCopy(result);
                    }
                }
            }
            if (type !== "disk") {
                throw new ConnectionLostError(table);
            }
            const entry = await this._readSavedDiskEntry(table, selected, access);
            if (!entry || !isCurrent()) {
                throw new ConnectionLostError(table);
            }
            if (onSource) {
                this.notifySource(
                    onSource,
                    "disk",
                    entry.savedAt ?? entry.timestamp,
                    access.generation,
                    access
                );
            }
            return entry.data;
        };
        try {
            const data = await (readView ? readView(key, read) : read(key));
            if (!isCurrent()) {
                throw new ConnectionLostError(table);
            }
            return data;
        } catch (error) {
            throw this.readError(table, error);
        }
    }

    retire(isClientDestroyed) {
        this.retired = true;
        this.isClientDestroyed = isClientDestroyed ?? this.isClientDestroyed;
        this.diskOperations.clear();
        this.invalidateRAM();
    }

    invalidate(tables) {
        if (forwardingAccessClear && !tables && this === rpcCache) {
            return;
        }
        this.indexedDB.invalidate(tables);
        this.invalidateRAM(tables);
    }

    invalidateRAM(tables) {
        this.bootDiskHandoff = undefined;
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
        this.checkSize(); // we want to control the disk space used by Odoo
    }

    static forOfflineBoot(name, version, readKey) {
        return new RPCReadCache(name, version, readKey);
    }
}
