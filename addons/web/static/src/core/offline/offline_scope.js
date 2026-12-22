import { browser } from "@web/core/browser/browser";
import { CRYPTO_ALGO, Crypto, importReadKey, unwrapQueueKey, wrapQueueKey } from "@web/core/crypto";
import { _t } from "@web/core/l10n/translation";
import { jsToPyLocale } from "@web/core/l10n/utils";
import { post } from "@web/core/network/http_service";
import { rpc, rpcBus } from "@web/core/network/rpc";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { IndexedDB, VERSION_KEY, VERSION_TABLE } from "@web/core/utils/indexed_db";
import { session } from "@web/session";

const CHANNEL = "odoo-offline-scope";
const WORKER_SCRIPTS = [
    ["/odoo", "/web/service-worker.js"],
    ["/scoped_app/crm", "/crm/offline/service-worker.js"],
];
const SCOPES = WORKER_SCRIPTS.map(([scope]) => scope);
const OWNER_ENDED = "offline_owner_ended";
const SESSION_EXPIRED = "odoo.http.session.SessionExpiredException";
const bootChecks = registry.category("offline_boot_checks");
const purgeHooks = new Set();
const localEndHooks = new Set();
const keyedRequests = new WeakSet();
const precaches = new Map();
let journalTask;
let onlineBoot;
let ownerBackedShell = false;
let bindingTask;
let readSetupTask;
let owner;
let interestedOwner;
let stopped = false;
let stopReason;
let purging;
let endTask;
let logoutRequest;
let logoutAttempt;
const signOut = Promise.withResolvers();
let channel;
let journalListeners;
let menuClients = 0;
let releaseMenuJournal = false;
let scopeCheck;

export function getOfflineBootEpoch() {
    return document.documentElement.getAttribute("data-odoo-offline-epoch");
}

export function getOfflineBootGeneration() {
    return document.documentElement.getAttribute("data-odoo-offline-generation");
}

function shellIdentity() {
    const { db } = session;
    const { userId: uid, isInternalUser } = user;
    return isInternalUser && typeof db === "string" && db && Number.isSafeInteger(uid) && uid > 0
        ? { db, uid }
        : null;
}

function sameIdentity(left, right) {
    return left?.db === right.db && left?.uid === right.uid;
}

function serviceWorkers() {
    return browser.navigator.serviceWorker;
}

async function registeredOfflineWorkers(workers = serviceWorkers()) {
    let registrations;
    try {
        registrations = await workers?.getRegistrations();
    } catch {
        return [];
    }
    const { origin } = browser.location;
    return (registrations || [])
        .filter(({ scope, active }) => WORKER_SCRIPTS.some(([path, script]) =>
            scope === origin + path && active?.scriptURL === origin + script
        ))
        .map(({ active }) => active);
}

export function registerPurge(fn) {
    purgeHooks.add(fn);
    return () => purgeHooks.delete(fn);
}

export function registerLocalOwnerEnd(fn) {
    if (stopped) {
        fn(stopReason);
    } else {
        localEndHooks.add(fn);
    }
    return () => localEndHooks.delete(fn);
}

function isAuthenticationReply(id, error) {
    return id === null && error?.code === 100 &&
        [SESSION_EXPIRED, "odoo.http.session.CheckIdentityException"].includes(error.data?.name);
}

function isKeyedReply(body, id) {
    if (body?.jsonrpc !== "2.0") {
        return false;
    }
    const { error } = body;
    const matches = id !== undefined && body.id === id;
    if (Object.hasOwn(body, "result")) {
        return matches && !Object.hasOwn(body, "error");
    }
    return (matches || isAuthenticationReply(body.id, error)) && Number.isInteger(error?.code) && typeof error.message === "string";
}

export function createKeyedRequest(getRpcId) {
    const xhr = new (class extends browser.XMLHttpRequest {
        get response() {
            if (this.status !== 200) {
                return "";
            }
            const raw = super.response;
            let body;
            try {
                body = JSON.parse(raw);
            } catch {
                return raw;
            }
            return isKeyedReply(body, getRpcId()) ? raw : "";
        }
    })();
    keyedRequests.add(xhr);
    return xhr;
}

function purge(epochOwner, reason) {
    return Promise.allSettled([...purgeHooks].map(async (fn) => fn(epochOwner, reason)));
}

function stopLocal(reason, affected = owner ?? interestedOwner) {
    if (!stopped) {
        stopped = true;
        stopReason = reason;
        for (const precache of precaches.values()) {
            precache.cancel();
        }
        precaches.clear();
        const cleanup = [...localEndHooks];
        localEndHooks.clear();
        purging = Promise.allSettled([
            affected && purge(affected, reason),
            ...cleanup.map(async (fn) => fn(reason)),
        ]);
    }
    return purging;
}

async function getOwnerEnd(epoch) {
    const journal = await getOfflineJournal();
    return journal?.getOwnerEnd(epoch);
}

async function observeEnd(epoch) {
    const captured = owner ?? interestedOwner;
    if (!captured || (epoch !== undefined && captured.epoch !== epoch)) {
        return;
    }
    const state = await getOwnerEnd(captured.epoch).catch(() => "owner_changed");
    if (state && captured.epoch === (owner ?? interestedOwner)?.epoch) {
        const reason = state === "signed_out" ? "session_expired" :
            state === "logout_pending" ? state : "owner_changed";
        void stopLocal(reason, captured);
        if (state === "signed_out") {
            signOut.resolve(captured.epoch);
        }
    }
}

function listenForEndingEvents(signal) {
    const options = { signal };
    try {
        channel = browser.BroadcastChannel ? new browser.BroadcastChannel(CHANNEL) : null;
    } catch {
        channel = null;
    }
    channel?.addEventListener("message", ({ data }) => {
        if (data?.type === OWNER_ENDED && typeof data.epoch === "string") {
            void observeEnd(data.epoch);
        }
    }, options);
    browser.addEventListener("storage", ({ key, storageArea, oldValue, newValue }) => {
        if (key === CHANNEL && oldValue === "1" && newValue === null && storageArea === browser.localStorage) {
            void observeEnd();
        }
    }, options);
    const workers = serviceWorkers();
    workers?.addEventListener("message", async ({ source, data }) => {
        if (data?.type === OWNER_ENDED && source && data.epoch === (owner ?? interestedOwner)?.epoch) {
            if ((await registeredOfflineWorkers(workers)).includes(source) && !signal.aborted) {
                await observeEnd(data.epoch);
            }
        }
    }, options);
    rpcBus.addEventListener("RPC:RESPONSE", ({ detail }) => {
        if (detail.error?.exceptionName === SESSION_EXPIRED && !keyedRequests.has(detail.settings?.xhr)) {
            void endOfflineOwner("session_expired");
        }
    }, options);
    rpcBus.addEventListener("CLEAR-CACHES", () => void invalidateBootReadiness(), options);
}

export function retainOfflineMenuScope() {
    if (!menuClients++) {
        releaseMenuJournal = !journalTask;
    }
    return () => {
        if (--menuClients || !releaseMenuJournal || stopped) {
            return;
        }
        const task = journalTask;
        journalTask = bindingTask = readSetupTask = owner = interestedOwner = undefined;
        journalListeners?.abort();
        journalListeners = undefined;
        channel?.close();
        channel = undefined;
        void task?.then((journal) => journal?.close());
    };
}

export function getOfflineJournal() {
    if (!browser.isSecureContext || !browser.indexedDB || !browser.crypto?.subtle) {
        return Promise.resolve(null);
    }
    if (!journalTask) {
        const listeners = (journalListeners = new AbortController());
        journalTask = openOfflineJournal({
            makeCodec: (key) => new Crypto(key),
            onVersionChange: () => !listeners.signal.aborted && void stopLocal("versionchange"),
        })
            .then((journal) => {
                if (!listeners.signal.aborted) {
                    listenForEndingEvents(listeners.signal);
                    return journal;
                }
                journal.close();
                return null;
            })
            .catch(() => null);
    }
    return journalTask;
}

async function notifyEnded(epoch, completion = false) {
    try {
        channel?.postMessage({ type: OWNER_ENDED, epoch });
    } catch {
        channel = null;
    }
    try {
        browser.localStorage.setItem(CHANNEL, "1");
        browser.localStorage.removeItem(CHANNEL);
        if (completion) {
            return;
        }
    } catch {
        // Storage may be disabled independently of IndexedDB and service workers.
    }
    const workers = await registeredOfflineWorkers();
    await Promise.allSettled(
        workers.map(async (worker) => worker.postMessage({ type: "offline_owner", state: "ended", epoch }))
    );
}

export function captureOnlineOwner() {
    ownerBackedShell = true;
    return captureNavigationOwner();
}

function captureNavigationOwner() {
    if (!onlineBoot && !stopped && getOfflineBootEpoch() === null) {
        const identity = shellIdentity();
        const clock = browser.performance;
        const [navigation] = clock.getEntriesByType("navigation");
        const navigationAt = clock.timeOrigin + (navigation?.requestStart ?? navigation?.responseStart);
        if (identity && navigation?.responseStart > 0 && Number.isFinite(navigationAt)) {
            onlineBoot = {
                identity: { ...identity, registryHash: session.registry_hash },
                navigationAt,
            };
        }
    }
    return onlineBoot?.navigationAt;
}

async function bindShell(identity, bootEpoch, readSecret) {
    const task = getOfflineJournal();
    const signal = journalListeners?.signal;
    const live = () => !signal?.aborted && !stopped && !endTask;
    const journal = await task;
    if (!journal || !live()) {
        return null;
    }
    if (bootEpoch !== null) {
        const active = await journal.getActiveOwner();
        if (live() && sameIdentity(active, identity) && active.epoch === bootEpoch) {
            owner = Object.freeze(active);
        }
    } else {
        const { owner: active, previous } = await journal.activateOwner(identity, onlineBoot.navigationAt);
        if (previous) {
            void notifyEnded(previous.epoch);
            void purge(previous, "owner_changed");
        }
        if (!live()) {
            return null;
        }
        if (!active) {
            void stopLocal("owner_changed");
            return null;
        }
        owner = Object.freeze(active);
        readSetupTask = (async () => {
            if (readSecret) {
                const readKey = await importReadKey(readSecret);
                if (live()) {
                    await updateKeys(journal, active, () => ({ readKey }));
                }
            }
            if (live() && getOfflineWorkerScope()) {
                // The worker can lose its unbound navigation before CRM first renders.
                serviceWorkers()?.controller?.postMessage({
                    type: "offline_owner",
                    epoch: active.epoch,
                    state: "active",
                });
            }
        })().catch(() => null);
    }
    return live() ? owner : null;
}

function bindOnlineOwner() {
    if (stopped || endTask || getOfflineBootEpoch() !== null || !captureNavigationOwner()) {
        return null;
    }
    return (bindingTask ??= bindShell(onlineBoot.identity, null, session.browser_cache_secret).catch(() => null));
}

export function registerOnlineOwner() {
    return bindOnlineOwner() ? getActiveOwner() : Promise.resolve(null);
}

export function bindOfflineChoiceOwner() {
    return getOfflineBootEpoch() === null ? bindOnlineOwner() : getActiveOwner();
}

export function getBoundOfflineOwner() {
    return stopped ? null : owner ?? null;
}

export function hasOfflineChoiceOwner() {
    return ownerBackedShell || Boolean(owner) || getOfflineBootEpoch() !== null;
}

export function getSessionChoiceIdentity() {
    if (stopped || endTask || ownerBackedShell || getOfflineBootEpoch() !== null) {
        return null;
    }
    const identity = shellIdentity();
    return !owner || sameIdentity(owner, identity) ? identity : null;
}

export async function getActiveOwner() {
    if (endTask) {
        return null;
    }
    const bootEpoch = getOfflineBootEpoch();
    if (!bindingTask && !stopped && bootEpoch !== null) {
        const identity = shellIdentity();
        if (identity) {
            bindingTask = bindShell(identity, bootEpoch).catch(() => null);
        }
    }
    await bindingTask;
    await readSetupTask;
    return checkBoundOfflineOwner(owner);
}

export function isBoundOfflineChoiceOwner(captured) {
    return Boolean(captured && !stopped && !endTask && owner === captured);
}

export async function checkBoundOfflineOwner(captured, options) {
    if (!isBoundOfflineChoiceOwner(captured)) {
        return null;
    }
    try {
        const journal = await getOfflineJournal();
        await journal.assertOwner(captured, options);
        return isBoundOfflineChoiceOwner(captured) ? captured : null;
    } catch {
        await observeEnd(captured.epoch);
        return null;
    }
}

export async function isOwnerActive(expectedOwner) {
    const active = await getActiveOwner();
    if (active && expectedOwner && typeof expectedOwner === "object") {
        return sameIdentity(active, expectedOwner) && active.epoch === expectedOwner.epoch;
    }
    return Boolean(active && (!expectedOwner || active.epoch === expectedOwner));
}

export async function withOfflineOwner(expectedOwner, fn) {
    const active = await getActiveOwner();
    if (!active || !sameIdentity(expectedOwner, active) || active.epoch !== expectedOwner.epoch) {
        return null;
    }
    return withBoundOfflineOwner(active, fn);
}

export async function withBoundOfflineOwner(bound, fn) {
    if (!isBoundOfflineChoiceOwner(bound)) {
        return null;
    }
    const journal = await getOfflineJournal();
    if (!journal || !isBoundOfflineChoiceOwner(bound)) {
        return null;
    }
    try {
        const result = await journal.withOwner(bound, () =>
            isBoundOfflineChoiceOwner(bound) ? fn() : null
        );
        return (await checkBoundOfflineOwner(bound)) ? result : null;
    } catch (error) {
        if (error.code === "owner_changed" || error.name === "InvalidStateError") {
            await observeEnd(bound.epoch);
            return null;
        }
        throw error;
    }
}

async function confirmSignOut(epoch) {
    if (!epoch) {
        return;
    }
    const journal = await getOfflineJournal();
    const confirmed = await journal?.confirmSignOut(epoch).catch(() => false);
    if (confirmed || (await getOwnerEnd(epoch).catch(() => null)) === "signed_out") {
        signOut.resolve(epoch);
    }
    if (confirmed) {
        await notifyEnded(epoch, true);
    }
}

export function endOfflineOwner(reason = "ended") {
    if (endTask && reason === "session_expired") {
        const captured = owner ?? interestedOwner;
        return captured ? confirmSignOut(captured.epoch) : endTask.then(confirmSignOut);
    }
    endTask ??= (async () => {
        const captured = owner;
        const bootEpoch = getOfflineBootEpoch();
        const navigationAt = captured ? undefined : captureNavigationOwner();
        const identity = bootEpoch === null ? onlineBoot?.identity : shellIdentity();
        const handoff = reason === "session_expired" ? "signed_out" :
            reason === "logout_pending" ? reason : undefined;
        let ended;
        try {
            const journal = await getOfflineJournal();
            if (captured) {
                if (await journal?.endOwner(captured.epoch, handoff)) {
                    ended = captured;
                }
            } else if (identity) {
                ended = await journal?.endShellOwner(identity, bootEpoch, navigationAt, handoff);
            }
        } catch {
            // Local access is withheld even if storage fails.
        }
        const cleanup = stopLocal(reason, ended ?? captured);
        if (reason === "session_expired") {
            if (ended) {
                signOut.resolve(ended.epoch);
            } else {
                await confirmSignOut((captured ?? interestedOwner)?.epoch);
            }
        }
        await Promise.all([cleanup, ended && notifyEnded(ended.epoch)]);
        return ended?.epoch;
    })();
    return endTask;
}

function submitLogout(request, epoch) {
    logoutAttempt ??= (async () => {
        const response = await request().catch(() => null);
        if (response?.status >= 200 && response.status < 300 && response.url) {
            const url = new URL(response.url);
            if (url.origin === browser.location.origin && url.pathname !== "/web/session/logout") {
                await confirmSignOut(epoch);
                return { url: response.url };
            }
        }
        return { status: response?.status };
    })().finally(() => { logoutAttempt = undefined; });
    return logoutAttempt;
}

export async function logoutWithOfflineOwner(request) {
    logoutRequest = request;
    const epoch = await endOfflineOwner("logout_pending");
    return (await submitLogout(request, epoch)).url;
}

export async function navigateAfterOfflineSignOut(isCurrent) {
    const epoch = await signOut.promise;
    if ((await getOwnerEnd(epoch).catch(() => null)) === "signed_out" && !logoutRequest && isCurrent()) {
        browser.location.assign("/web/login");
    }
}

export async function retryOfflineLogout() {
    const epoch = (owner ?? interestedOwner)?.epoch ?? await endTask;
    const state = epoch && await getOwnerEnd(epoch).catch(() => null);
    if (state === "signed_out") {
        browser.location.assign("/web/login");
        return;
    }
    if (state === "owner_changed") {
        return state;
    }
    if (state === "logout_pending" || (!epoch && logoutRequest)) {
        const { url, status } = await submitLogout(logoutRequest ?? (() =>
            post("/web/session/logout", { csrf_token: odoo.csrf_token }, "response")
        ), epoch);
        if (url && logoutRequest) {
            browser.location.assign(url);
        } else if (!url && epoch && (status === 400 || status === 403)) {
            try {
                await rpc("/web/session/get_session_info", {}, { silent: true });
            } catch (error) {
                if (error.exceptionName === SESSION_EXPIRED) {
                    await confirmSignOut(epoch);
                    if (logoutRequest && (await getOwnerEnd(epoch).catch(() => null)) === "signed_out") {
                        browser.location.assign("/web/login");
                    }
                }
            }
        }
    }
}

async function updateKeys(journal, active, prepare) {
    while (!stopped && !endTask && owner?.epoch === active.epoch) {
        const keys = await journal.getKeys(active);
        const changes = await prepare(keys);
        if (!changes) {
            return keys;
        }
        if (await journal.updateKeys(active, changes, keys.revision)) {
            return { ...keys, ...changes };
        }
    }
    return null;
}

async function readKeys() {
    const active = await getActiveOwner();
    if (!active) {
        return null;
    }
    try {
        const journal = await getOfflineJournal();
        const keys = await journal.getKeys(active);
        return (await isOwnerActive(active)) ? keys : null;
    } catch {
        return null;
    }
}

export async function getReadKey() {
    return (await readKeys())?.readKey ?? null;
}

export async function getQueueKey() {
    const keys = await readKeys();
    return (keys?.wrappedKey || keys?.recoveryKey ? keys.queueKey : null) ?? null;
}

async function prepareQueueKeys(keys, wrapSecret, create) {
    if (keys.queueKey && keys.wrappedKey) {
        return null;
    }
    if (keys.wrappedKey) {
        return { queueKey: await unwrapQueueKey(keys.wrappedKey, wrapSecret) };
    }
    if (!create && !keys.recoveryKey) {
        return null;
    }
    const key =
        keys.recoveryKey ||
        (await browser.crypto.subtle.generateKey({ name: CRYPTO_ALGO, length: 256 }, true, [
            "encrypt",
            "decrypt",
        ]));
    const wrappedKey = await wrapQueueKey(key, wrapSecret);
    return {
        wrappedKey,
        queueKey: await unwrapQueueKey(wrappedKey, wrapSecret),
        recoveryKey: null,
    };
}

export async function prepareQueueKey(wrapSecret, { create = true } = {}) {
    const active = await getActiveOwner();
    if (!active || !wrapSecret) {
        return null;
    }
    try {
        const journal = await getOfflineJournal();
        const keys = await updateKeys(journal, active, (values) =>
            prepareQueueKeys(values, wrapSecret, create)
        );
        return (await isOwnerActive(active)) ? keys?.queueKey ?? null : null;
    } catch {
        return null;
    }
}

export async function checkOfflineScope() {
    const active = await getActiveOwner();
    if (!active) {
        return null;
    }
    const check = (scopeCheck = {});
    const info = await rpc("/web/session/get_session_info", {}, { silent: true });
    if (check !== scopeCheck || !(await isOwnerActive(active)) || check !== scopeCheck) {
        return null;
    }
    if (!sameIdentity({ db: info.db, uid: info.uid }, active) || !info.is_internal_user) {
        await endOfflineOwner("owner_changed");
        return null;
    }
    const companies = info.user_companies;
    if (!companies?.allowed_companies || !info.registry_hash) {
        return null;
    }
    const allowedCompanyIds = Object.keys(companies.allowed_companies).map(Number);
    const selection = user.context.allowed_company_ids || [companies.current_company];
    const companyIds = selection.filter((id) => allowedCompanyIds.includes(id));
    if (!companyIds.length && allowedCompanyIds.includes(companies.current_company)) {
        companyIds.push(companies.current_company);
    }
    const registryChanged = info.registry_hash !== session.registry_hash;
    if (registryChanged) {
        await invalidateBootReadiness();
    }
    if (!(await isOwnerActive(active)) || check !== scopeCheck) {
        return null;
    }
    return {
        owner: active,
        allowedCompanyIds,
        companyIds,
        revokedCompanyIds: selection.filter((id) => !allowedCompanyIds.includes(id)),
        registryHash: info.registry_hash,
        registryChanged,
    };
}

const MENU_DB = "webclient_menu";
const MENU_TABLE = "menu";

export function getOfflineMenuVersion() {
    const identity = shellIdentity();
    return identity && session.registry_hash
        ? JSON.stringify([session.registry_hash, identity.db, identity.uid])
        : null;
}

export function serializeOfflineMenuKey(debug) {
    return JSON.stringify({ debug });
}

export class OfflineMenuDB extends IndexedDB {
    constructor(version, { previousVersion, epoch = getBoundOfflineOwner()?.epoch } = {}) {
        super(MENU_DB, version);
        this.previousVersion = previousVersion;
        this.epoch = epoch;
        this.registryHash = session.registry_hash;
    }

    _checkVersion(version) {
        this.menuVersion = version;
    }

    _execute(callback, idbVersion) {
        return this.epoch && this.menuVersion
            ? super._execute(callback, idbVersion)
            : Promise.resolve(undefined);
    }

    _read(db, table, keys) {
        const entries = keys.map((key) => ({ key, value: undefined }));
        return new Promise((resolve, reject) => {
            const tx = db.transaction([VERSION_TABLE, table], "readonly");
            tx.oncomplete = () => resolve(entries);
            tx.onabort = () => reject(tx.error);
            const versions = tx.objectStore(VERSION_TABLE);
            const store = tx.objectStore(table);
            const version = versions.get(VERSION_KEY);
            version.onsuccess = () => {
                if (version.result !== this.menuVersion) {
                    return;
                }
                for (const entry of entries) {
                    const stamp = versions.get(entry.key);
                    stamp.onsuccess = () => {
                        if (stamp.result?.epoch === this.epoch && stamp.result.registryHash === this.registryHash) {
                            const row = store.get(entry.key);
                            row.onsuccess = () => (entry.value = row.result);
                        }
                    };
                }
            };
        });
    }

    _write(db, table, items) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction([VERSION_TABLE, table], "readwrite", { durability: "relaxed" });
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
            const versions = tx.objectStore(VERSION_TABLE);
            const store = tx.objectStore(table);
            const version = versions.get(VERSION_KEY);
            version.onsuccess = () => {
                if (version.result !== this.menuVersion) {
                    if (version.result !== this.previousVersion) {
                        return;
                    }
                    store.clear();
                    versions.clear();
                    versions.put(this.menuVersion, VERSION_KEY);
                }
                for (const { key, value } of items) {
                    store.put(value, key);
                    versions.put({ epoch: this.epoch, registryHash: this.registryHash }, key);
                }
            };
        });
    }
}

function useExistingCache(name, table, mode, work) {
    if (!browser.indexedDB) {
        return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
        const open = browser.indexedDB.open(name);
        if (name !== MENU_DB) {
            open.onupgradeneeded = () => open.transaction.abort();
        }
        open.onerror = open.onblocked = () => resolve(undefined);
        open.onsuccess = () => {
            const db = open.result;
            try {
                if (!db.objectStoreNames.contains(table) || !db.objectStoreNames.contains(VERSION_TABLE)) {
                    resolve(undefined);
                    return;
                }
                const tables = table === VERSION_TABLE ? [table] : [VERSION_TABLE, table];
                const tx = db.transaction(tables, mode);
                const result = work(tx.objectStore(VERSION_TABLE), tx.objectStore(table));
                tx.onabort = () => resolve(undefined);
                tx.oncomplete = () => resolve(result?.());
            } finally {
                db.close();
            }
        };
    });
}

export function readOfflineMenuVersion() {
    return useExistingCache(MENU_DB, VERSION_TABLE, "readonly", (versions) => {
        const version = versions.get(VERSION_KEY);
        return () => version.result;
    });
}

export async function readOfflineMenuCache(debug, active) {
    const menuDB = new OfflineMenuDB(getOfflineMenuVersion(), { epoch: active?.epoch ?? null });
    const payload = await menuDB.read(MENU_TABLE, serializeOfflineMenuKey(debug));
    let menus;
    if (typeof payload === "string") {
        try {
            const saved = JSON.parse(payload);
            if (Array.isArray(saved?.root?.children)) {
                menus = saved;
            }
        } catch {
            menus = undefined;
        }
    }
    return { menus, payload };
}

registerPurge((ended) =>
    useExistingCache(MENU_DB, MENU_TABLE, "readwrite", (versions, store) => {
        for (const debug of [false, true]) {
            const key = serializeOfflineMenuKey(debug);
            const stamp = versions.get(key);
            stamp.onsuccess = () => {
                if (stamp.result?.epoch === ended.epoch) {
                    store.delete(key);
                    versions.delete(key);
                }
            };
        }
    })
);

export async function captureOfflineMenuScope(signal) {
    const identity = shellIdentity();
    const online = getOfflineBootEpoch() === null;
    const navigationAt = online ? captureNavigationOwner() : undefined;
    const journal = identity && (await getOfflineJournal());
    const registryHash = session.registry_hash;
    const local = () => !signal?.aborted && !stopped && !endTask;
    let active = null;
    try {
        active = online ? getBoundOfflineOwner() : await getActiveOwner();
        if (!active && online && onlineBoot) {
            active = await journal?.getShellOwner(onlineBoot.identity, navigationAt);
        }
        if (local() && active && sameIdentity(active, identity)) {
            interestedOwner = active;
        } else {
            active = null;
        }
    } catch {
        active = null;
    }
    return {
        active,
        async run(expected, work) {
            if (!local() || !expected || !journal) {
                return null;
            }
            try {
                return await journal.withOwner(expected, () => local() && work(), registryHash);
            } catch (error) {
                if (error.code === "owner_changed" || error.name === "InvalidStateError") {
                    void observeEnd(expected.epoch);
                    return null;
                }
                if (error.code === "registry_changed") {
                    return null;
                }
                throw error;
            }
        },
    };
}

function readExistingCache(name, table, key, version = session.registry_hash) {
    if (!version) {
        return Promise.resolve(null);
    }
    return useExistingCache(name, table, "readonly", (versions, store) => {
        let entry;
        const cachedVersion = versions.get(VERSION_KEY);
        cachedVersion.onsuccess = () => {
            if (cachedVersion.result === version) {
                entry = store.get(key);
            }
        };
        return () => entry?.result;
    }).then((entry) => entry ?? null);
}

export async function getCachedOfflineMenus(debug = Boolean(odoo.debug)) {
    const active = await getActiveOwner();
    if (!active || !getOfflineMenuVersion()) {
        return null;
    }
    return withOfflineOwner(active, async () => (await readOfflineMenuCache(debug, active)).menus ?? null);
}

let checkedBootTranslations;

async function getCachedTranslations() {
    if (checkedBootTranslations) {
        return checkedBootTranslations;
    }
    const table = session.translationURL || "/web/webclient/translations";
    const lang = jsToPyLocale(user.lang || document.documentElement.lang);
    try {
        return await readExistingCache("localization", table, JSON.stringify({ lang }));
    } catch {
        return null;
    }
}

function usableTranslations(result) {
    const parameters = result?.lang_parameters;
    return Boolean(
        result?.modules &&
            Object.values(result.modules).every((module) => Array.isArray(module?.messages)) &&
            typeof parameters?.date_format === "string" &&
            typeof parameters.time_format === "string" &&
            Array.isArray(JSON.parse(parameters.grouping))
    );
}

bootChecks.add("web.menus", async () => Boolean(await getCachedOfflineMenus()));
bootChecks.add("web.translations", async ({ useTranslations, scope, generation }) => {
    const translations = await getCachedTranslations();
    if (!usableTranslations(translations)) {
        return false;
    }
    if (useTranslations) {
        checkedBootTranslations = translations;
        useTranslations({ translations, scope, generation });
    }
    return true;
});
bootChecks.add("web.readKey", async () => Boolean(await getReadKey()));

export function getOfflineWorkerScope() {
    const path = browser.location.pathname;
    return SCOPES.find((scope) => path === scope || path.startsWith(`${scope}/`)) ?? null;
}

export async function invalidateBootReadiness(scope, generation) {
    const scopes = scope ? [scope] : SCOPES;
    if (generation === undefined) {
        for (const name of scopes) {
            precaches.get(name)?.cancel();
            precaches.delete(name);
        }
    }
    const active = await getActiveOwner();
    if (!active) {
        return;
    }
    const journal = await getOfflineJournal();
    await Promise.allSettled(
        scopes.map((name) => journal.setBootReady(active, name, false, generation))
    );
}

export async function runOfflineBootChecks(context = {}) {
    const owner = await getActiveOwner();
    const scope = context.scope ?? getOfflineWorkerScope();
    const generation = getOfflineBootGeneration();
    const journal = await getOfflineJournal();
    try {
        const ready = owner && scope && generation && await journal.getBootReadiness(scope, owner.epoch);
        if (!ready || ready.generation !== generation || !Array.isArray(ready.resources)) {
            return false;
        }
        const bootContext = {
            ...context,
            owner,
            scope,
            generation,
            resources: ready.resources,
            registryHash: session.registry_hash,
            getCompanyIds: () => user.context.allowed_company_ids,
        };
        for (const check of bootChecks.getAll()) {
            if (!(await check(bootContext)) || !(await isOwnerActive(owner))) {
                await invalidateBootReadiness(scope, generation);
                return false;
            }
        }
        return (await journal.getBootReadiness(scope, owner.epoch))?.generation === generation;
    } catch {
        if (generation && scope) {
            await invalidateBootReadiness(scope, generation);
        }
    }
    return false;
}

function bootAssetURL(value) {
    try {
        const url = new URL(value, browser.location.href);
        url.hash = "";
        return url.origin === browser.location.origin && !url.username && !url.password &&
            !/%|\\/.test(url.pathname) && /^\/(?:[\w]+\/static\/|web\/assets\/)[^/]/.test(url.pathname)
            ? url.href : null;
    } catch {
        return null;
    }
}

function isGeneration(value) {
    return typeof value === "string" && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(value);
}

function validPrecacheAck({ generation, previousGeneration, registryHash, resources }, urls) {
    return registryHash === session.registry_hash &&
        isGeneration(generation) && (previousGeneration === null || isGeneration(previousGeneration)) &&
        Array.isArray(resources) && resources.length > 0 && resources.length <= 512 &&
        resources.every((url, i) => typeof url === "string" && bootAssetURL(url) === url && (!i || resources[i - 1] < url)) &&
        urls.every((url) => resources.includes(url));
}

async function getPrecacheWorker(workers, scope) {
    if (workers.controller) {
        return workers.controller;
    }
    const registration = await workers.ready;
    return registration && new URL(registration.scope).pathname.replace(/\/$/, "") === scope
        ? registration.active : null;
}

function requestPrecache(workers, { scope, active, urls, requestId }) {
    const { epoch, uid } = active;
    const { port1, port2 } = new MessageChannel();
    const stop = new AbortController();
    const options = { signal: stop.signal };
    const precache = { cancel: () => stop.abort() };
    const superseded = precaches.get(scope);
    superseded?.cancel();
    precaches.set(scope, precache);
    if (superseded?.ack && !superseded.publishing) {
        superseded.release?.(superseded.ack.generation);
    }
    precache.result = new Promise((resolve) => {
        stop.signal.addEventListener("abort", () => {
            port1.close();
            port2.close();
            resolve(null);
        });
        window.addEventListener("pagehide", precache.cancel, options);
        port1.onmessageerror = precache.cancel;
        port1.onmessage = ({ data }) => {
            if (data?.type === "offline_precache_ack" && data.epoch === epoch && data.requestId === requestId) {
                if (data.ready === false) {
                    precache.cancel();
                } else if (data.scope === scope) {
                    if (data.ready === true && validPrecacheAck(data, urls)) {
                        Object.freeze(data.resources);
                        resolve(Object.freeze(data));
                    }
                    precache.cancel();
                }
            }
        };
        getPrecacheWorker(workers, scope).then((worker) => {
            if (!worker || worker.state === "redundant" || stop.signal.aborted) {
                precache.cancel();
                return;
            }
            workers.addEventListener("controllerchange", () => {
                if (workers.controller !== worker) {
                    precache.cancel();
                }
            }, options);
            worker.addEventListener?.("statechange", () => {
                if (worker.state === "redundant") {
                    precache.cancel();
                }
            }, options);
            const sessionInfo = { ...session, uid };
            delete sessionInfo.browser_cache_secret;
            delete sessionInfo.bus_info;
            delete sessionInfo.storeData;
            worker.postMessage({ type: "offline_session", epoch, requestId, sessionInfo });
            worker.postMessage({ type: "offline_precache", epoch, urls, requestId }, [port2]);
            precache.release = async (generation) => {
                try {
                    worker.postMessage({ type: "offline_precache_settled", epoch, requestId, generation });
                } catch {
                    return false;
                }
                return true;
            };
        }).catch(precache.cancel);
    });
    return precache;
}

export async function precacheOfflineShell({ scope = getOfflineWorkerScope(), urls } = {}) {
    const workers = serviceWorkers();
    const active = await getActiveOwner();
    if (!workers || !active || !SCOPES.includes(scope) || getOfflineBootEpoch() !== null) {
        return null;
    }
    const resources = urls ?? browser.performance.getEntriesByType("resource").map(({ name }) => name);
    const assets = [...new Set(resources.map(bootAssetURL).filter(Boolean))];
    if (assets.length > 512 || assets.some((url) => url.length > 4096)) {
        return null;
    }
    const precache = requestPrecache(workers, { scope, active, urls: assets, requestId: browser.crypto.randomUUID() });
    try {
        const ack = await precache.result;
        if (ack && (await isOwnerActive(active)) && precaches.get(scope) === precache) {
            precache.ack = ack;
            return ack;
        }
        if (ack) {
            precache.release?.(ack.generation);
        }
        return null;
    } finally {
        if (!precache.ack && precaches.get(scope) === precache) {
            precaches.delete(scope);
        }
    }
}

export async function setOfflineBootReady(ack) {
    const scope = ack?.scope;
    const precache = precaches.get(scope);
    if (!precache?.ack || precache.ack !== ack || precache.publishing) {
        return false;
    }
    precache.publishing = true;
    try {
        const active = await getActiveOwner();
        if (!active || active.epoch !== ack.epoch || precaches.get(scope) !== precache) {
            return false;
        }
        for (const key of ["web.menus", "web.translations", "web.readKey"]) {
            if (!(await bootChecks.get(key)({ owner: active, scope }))) {
                return false;
            }
        }
        const journal = await getOfflineJournal();
        if (precaches.get(scope) !== precache || !(await isOwnerActive(active))) {
            return false;
        }
        const { generation, registryHash, resources, previousGeneration } = ack;
        return await journal.setBootReady(active, scope, { generation, registryHash, resources }, previousGeneration);
    } catch {
        return false;
    } finally {
        if (precaches.get(scope) === precache) {
            precaches.delete(scope);
        }
        precache.release?.(ack.generation);
    }
}

export function fallbackTranslation(result, term) {
    const source = String.prototype.valueOf.call(term);
    const modules = result?.modules ?? {};
    for (const module of [modules.web, ...Object.values(modules)]) {
        const match = module?.messages?.find?.((message) => message?.id === source);
        if (typeof match?.string === "string" && match.string) {
            return match.string;
        }
    }
    return source;
}

export async function renderOfflineBootFallback() {
    const result = await getCachedTranslations();
    const root = document.documentElement;
    root.lang ||= user.lang || "en";
    if (["ltr", "rtl"].includes(result?.lang_parameters?.direction)) {
        root.dir = result.lang_parameters.direction;
    }
    const main = document.createElement("main");
    main.dir = root.dir || "ltr";
    main.className = "container d-flex flex-column align-items-start gap-3 py-4 text-break";
    const heading = document.createElement("h1");
    heading.className = "h4 mb-0";
    heading.textContent = fallbackTranslation(
        result,
        _t("The CRM can't open offline on this device yet. Open it once while connected.")
    );
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn btn-primary btn-lg p-3";
    retry.setAttribute("data-available-offline", "");
    retry.textContent = fallbackTranslation(result, _t("Try again"));
    retry.addEventListener("click", () => browser.location.reload(), { once: true });
    main.append(heading, retry);
    document.body.replaceChildren(main);
}
