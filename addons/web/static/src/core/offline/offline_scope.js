import { browser } from "@web/core/browser/browser";
import { CRYPTO_ALGO, Crypto, importReadKey, unwrapQueueKey, wrapQueueKey } from "@web/core/crypto";
import { _t } from "@web/core/l10n/translation";
import { jsToPyLocale } from "@web/core/l10n/utils";
import { rpc, rpcBus } from "@web/core/network/rpc";
import { openOfflineJournal } from "@web/core/offline/offline_journal";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { IndexedDB, VERSION_KEY, VERSION_TABLE } from "@web/core/utils/indexed_db";
import { session } from "@web/session";

const CHANNEL = "odoo-offline-scope";
const SCOPES = ["/odoo", "/scoped_app/crm"];
const OWNER_ENDED = "offline_owner_ended";
const SESSION_EXPIRED = "odoo.http.session.SessionExpiredException";
const bootChecks = registry.category("offline_boot_checks");
const purgeHooks = new Set();
const keyedRequests = new WeakSet();
const precaches = new Map();
let journalTask;
let bindingTask;
let owner;
let stopped = false;
let purging;
let endTask;
let channel;
let scopeCheck;

export function getOfflineBootEpoch() {
    return document.documentElement.getAttribute("data-odoo-offline-epoch");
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

export function registerPurge(fn) {
    purgeHooks.add(fn);
    return () => purgeHooks.delete(fn);
}

export function createKeyedRequest() {
    const xhr = new browser.XMLHttpRequest();
    keyedRequests.add(xhr);
    return xhr;
}

function purge(epochOwner, reason) {
    return Promise.allSettled([...purgeHooks].map(async (fn) => fn(epochOwner, reason)));
}

function stopLocal(reason) {
    if (!stopped) {
        stopped = true;
        for (const precache of precaches.values()) {
            precache.cancel();
        }
        precaches.clear();
        purging = owner ? purge(owner, reason) : Promise.resolve();
    }
    return purging;
}

async function observeEnd(epoch) {
    if (owner?.epoch === epoch && !stopped) {
        await getActiveOwner();
    }
}

function listenForEndingEvents() {
    if (browser.BroadcastChannel) {
        channel = new browser.BroadcastChannel(CHANNEL);
        channel.addEventListener("message", ({ data }) => {
            if (data?.type === OWNER_ENDED) {
                void observeEnd(data.epoch);
            }
        });
    }
    serviceWorkers()?.addEventListener("message", ({ source, data }) => {
        if (data?.type === OWNER_ENDED && source && source === serviceWorkers().controller) {
            void observeEnd(data.epoch);
        }
    });
    rpcBus.addEventListener("RPC:RESPONSE", ({ detail }) => {
        if (detail.error?.exceptionName === SESSION_EXPIRED && !keyedRequests.has(detail.settings?.xhr)) {
            void endOfflineOwner("session_expired");
        }
    });
    rpcBus.addEventListener("CLEAR-CACHES", () => void invalidateBootReadiness());
}

export function getOfflineJournal() {
    if (!browser.isSecureContext || !browser.indexedDB || !browser.crypto?.subtle) {
        return Promise.resolve(null);
    }
    journalTask ??= openOfflineJournal({
        makeCodec: (key) => new Crypto(key),
        onVersionChange: () => void stopLocal("versionchange"),
    })
        .then((journal) => {
            listenForEndingEvents();
            return journal;
        })
        .catch(() => null);
    return journalTask;
}

async function notifyEnded(epoch) {
    try {
        channel?.postMessage({ type: OWNER_ENDED, epoch });
    } catch (error) {
        if (error.name !== "InvalidStateError") {
            throw error;
        }
    }
    try {
        const registrations = await serviceWorkers()?.getRegistrations();
        await Promise.allSettled(
            (registrations || []).map(async ({ active }) =>
                active?.postMessage({ type: "offline_owner", state: "ended", epoch })
            )
        );
    } catch {
        // Worker cleanup is best effort; the journal remains the fence.
    }
}

async function bindShell(identity, bootEpoch, readSecret) {
    const journal = await getOfflineJournal();
    if (!journal || stopped) {
        return null;
    }
    if (bootEpoch !== null) {
        const active = await journal.getActiveOwner();
        if (!stopped && sameIdentity(active, identity) && active.epoch === bootEpoch) {
            owner = Object.freeze(active);
        }
    } else {
        const { owner: active, previous } = await journal.activateOwner(identity);
        if (stopped) {
            if (await journal.endOwner(active.epoch)) {
                await notifyEnded(active.epoch);
            }
            return null;
        }
        owner = Object.freeze(active);
        if (previous) {
            void notifyEnded(previous.epoch);
            void purge(previous, "owner_changed");
        }
        if (readSecret) {
            const readKey = await importReadKey(readSecret);
            await updateKeys(journal, active, () => ({ readKey }));
        }
        if (getOfflineWorkerScope()) {
            // The worker can lose its unbound navigation before CRM first renders.
            serviceWorkers()?.controller?.postMessage({
                type: "offline_owner",
                epoch: active.epoch,
                state: "active",
            });
        }
    }
    return owner;
}

export function registerOnlineOwner() {
    const identity = shellIdentity();
    if (!identity || stopped || getOfflineBootEpoch() !== null) {
        return Promise.resolve(null);
    }
    bindingTask ??= bindShell(identity, null, session.browser_cache_secret).catch(() => null);
    return getActiveOwner();
}

export function getBoundOfflineOwner() {
    return stopped ? null : owner ?? null;
}

export async function getActiveOwner() {
    const bootEpoch = getOfflineBootEpoch();
    if (!bindingTask && !stopped && bootEpoch !== null) {
        const identity = shellIdentity();
        if (identity) {
            bindingTask = bindShell(identity, bootEpoch).catch(() => null);
        }
    }
    await bindingTask;
    const captured = owner;
    if (!captured || stopped) {
        return null;
    }
    try {
        const journal = await getOfflineJournal();
        await journal.assertOwner(captured);
        return !stopped && owner === captured ? captured : null;
    } catch {
        void stopLocal("owner_changed");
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
    const journal = await getOfflineJournal();
    try {
        const result = await journal.withOwner(active, () => (stopped ? null : fn()));
        return (await isOwnerActive(active)) ? result : null;
    } catch (error) {
        if (error.code === "owner_changed" || error.name === "InvalidStateError") {
            void stopLocal("owner_changed");
            return null;
        }
        throw error;
    }
}

export function endOfflineOwner(reason = "ended") {
    endTask ??= (async () => {
        const captured = owner;
        const cleanup = stopLocal(reason);
        try {
            if (captured) {
                const journal = await getOfflineJournal();
                await journal?.endOwner(captured.epoch);
            } else {
                await bindingTask;
            }
        } catch {
            // Local access is already withheld, even if storage failed.
        } finally {
            await Promise.all([cleanup, captured && notifyEnded(captured.epoch)]);
        }
    })();
    return endTask;
}

async function updateKeys(journal, active, prepare) {
    while (!stopped && owner?.epoch === active.epoch) {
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

export function getOfflineMenuVersion(db, uid) {
    const { registry_hash: registryHash } = session;
    return registryHash ? JSON.stringify([registryHash, db, uid]) : null;
}

function menusForVersion(entry, version) {
    return entry?.version === version ? entry.menus : null;
}

export class OfflineMenuDB extends IndexedDB {
    constructor(version) {
        super("webclient_menu", version);
        this.menuVersion = version;
    }

    async _read(db, table, keys) {
        const entries = await super._read(db, table, keys);
        return table === VERSION_TABLE
            ? entries
            : entries.map(({ key, value }) => ({ key, value: menusForVersion(value, this.menuVersion) }));
    }

    _write(db, table, items) {
        if (table === VERSION_TABLE) {
            return super._write(db, table, items);
        }
        return new Promise((resolve, reject) => {
            const tx = db.transaction([VERSION_TABLE, table], "readwrite", { durability: "relaxed" });
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
            const version = tx.objectStore(VERSION_TABLE).get(VERSION_KEY);
            version.onsuccess = () => {
                if (version.result === this.menuVersion) {
                    const store = tx.objectStore(table);
                    for (const { key, value: menus } of items) {
                        store.put({ version: this.menuVersion, menus }, key);
                    }
                }
            };
        });
    }
}

function readExistingCache(name, table, key, version = session.registry_hash) {
    if (!version || !browser.indexedDB) {
        return Promise.resolve(null);
    }
    return new Promise((resolve) => {
        const open = browser.indexedDB.open(name);
        open.onupgradeneeded = () => open.transaction.abort();
        open.onerror = open.onblocked = () => resolve(null);
        open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains(VERSION_TABLE) || !db.objectStoreNames.contains(table)) {
                db.close();
                resolve(null);
                return;
            }
            const tx = db.transaction([VERSION_TABLE, table], "readonly");
            let entry;
            const cachedVersion = tx.objectStore(VERSION_TABLE).get(VERSION_KEY);
            cachedVersion.onsuccess = () => {
                if (cachedVersion.result === version) {
                    entry = tx.objectStore(table).get(key);
                }
            };
            tx.onabort = () => resolve(null);
            tx.oncomplete = () => resolve(entry?.result ?? null);
            db.close();
        };
    });
}

export async function getCachedOfflineMenus(debug = Boolean(odoo.debug)) {
    const active = await getActiveOwner();
    if (!active) {
        return null;
    }
    const key = JSON.stringify({ debug });
    const version = getOfflineMenuVersion(active.db, active.uid);
    try {
        return await withOfflineOwner(active, async () => {
            const entry = await readExistingCache("webclient_menu", "menu", key, version);
            const menus = JSON.parse(menusForVersion(entry, version));
            return Array.isArray(menus?.root?.children) ? menus : null;
        });
    } catch {
        return null;
    }
}

async function getCachedTranslations() {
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
bootChecks.add("web.translations", async () => usableTranslations(await getCachedTranslations()));
bootChecks.add("web.readKey", async () => Boolean(await getReadKey()));

export function getOfflineWorkerScope() {
    const path = browser.location.pathname;
    return SCOPES.find((scope) => path === scope || path.startsWith(`${scope}/`)) ?? null;
}

export async function invalidateBootReadiness(scope) {
    const scopes = scope ? [scope] : SCOPES;
    for (const name of scopes) {
        precaches.get(name)?.cancel();
        precaches.delete(name);
    }
    const active = await getActiveOwner();
    if (!active) {
        return;
    }
    const journal = await getOfflineJournal();
    await Promise.allSettled(
        scopes.map((name) => journal.setBootReady(active, name, false))
    );
}

export async function runOfflineBootChecks(context = {}) {
    const owner = await getActiveOwner();
    const scope = context.scope ?? getOfflineWorkerScope();
    const journal = await getOfflineJournal();
    try {
        if (owner && scope && (await journal.isBootReady(scope, owner.epoch))) {
            const bootContext = {
                ...context,
                owner,
                scope,
                registryHash: session.registry_hash,
                getCompanyIds: () => user.context.allowed_company_ids,
            };
            for (const check of bootChecks.getAll()) {
                if (!(await check(bootContext)) || !(await isOwnerActive(owner))) {
                    await invalidateBootReadiness(scope);
                    return false;
                }
            }
            return true;
        }
    } catch {
        await invalidateBootReadiness(scope);
    }
    return false;
}

function bootAssetURL(value) {
    const url = new URL(value, browser.location.href);
    url.hash = "";
    return url.origin === browser.location.origin &&
        !url.username &&
        !url.password &&
        !/%|\\/.test(url.pathname) &&
        /^\/(?:[\w]+\/static\/|web\/assets\/)[^/]/.test(url.pathname)
        ? url.href
        : null;
}

function requestPrecache(worker, { scope, epoch, urls, requestId }) {
    const { port1, port2 } = new MessageChannel();
    const stop = new AbortController();
    const precache = { cancel: () => stop.abort() };
    precaches.get(scope)?.cancel();
    precaches.set(scope, precache);
    precache.result = new Promise((resolve) => {
        const workers = serviceWorkers();
        stop.signal.addEventListener("abort", () => {
            port1.close();
            port2.close();
            resolve(null);
        });
        workers.addEventListener("controllerchange", precache.cancel, { signal: stop.signal });
        port1.onmessage = ({ data }) => {
            if (
                data?.type === "offline_precache_ack" &&
                data.scope === scope &&
                data.epoch === epoch &&
                data.requestId === requestId
            ) {
                const resources = Array.isArray(data.resources) && new Set(data.resources);
                resolve(data.ready === true && resources && urls.every((url) => resources.has(url)) ? data : null);
                precache.cancel();
            }
        };
        try {
            worker.postMessage({ type: "offline_session", epoch });
            worker.postMessage({ type: "offline_precache", epoch, urls, requestId }, [port2]);
        } catch {
            precache.cancel();
        }
    });
    return precache;
}

export async function precacheOfflineShell({ scope = getOfflineWorkerScope(), urls } = {}) {
    const worker = serviceWorkers()?.controller;
    const active = await getActiveOwner();
    if (!worker || !active || !SCOPES.includes(scope) || getOfflineBootEpoch() !== null) {
        return null;
    }
    const resources = urls ?? browser.performance.getEntriesByType("resource").map(({ name }) => name);
    const precache = requestPrecache(worker, {
        scope,
        epoch: active.epoch,
        urls: [...new Set(resources.map(bootAssetURL).filter(Boolean))],
        requestId: browser.crypto.randomUUID(),
    });
    const ack = await precache.result;
    if (ack && (await isOwnerActive(active)) && precaches.get(scope) === precache) {
        precache.ack = ack;
        return ack;
    }
    return null;
}

export async function setOfflineBootReady(ack) {
    const scope = ack?.scope;
    const precache = precaches.get(scope);
    if (!precache?.ack || precache.ack !== ack) {
        return false;
    }
    const active = await getActiveOwner();
    try {
        if (!active || active.epoch !== ack.epoch || precaches.get(scope) !== precache) {
            return false;
        }
        for (const key of ["web.menus", "web.translations", "web.readKey"]) {
            if (!(await bootChecks.get(key)({ owner: active, scope }))) {
                await invalidateBootReadiness(scope);
                return false;
            }
        }
        const journal = await getOfflineJournal();
        if (precaches.get(scope) !== precache || !(await isOwnerActive(active))) {
            return false;
        }
        await journal.setBootReady(active, scope);
        return isOwnerActive(active);
    } catch {
        return false;
    }
}

function fallbackTranslation(result, term) {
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
