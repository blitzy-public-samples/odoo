import { browser, location } from "@web/core/browser/browser";
import { CRYPTO_ALGO, Crypto, importReadKey, unwrapQueueKey, wrapQueueKey } from "@web/core/crypto";
import { _t } from "@web/core/l10n/translation";
import { jsToPyLocale } from "@web/core/l10n/utils";
import { post } from "@web/core/network/http_service";
import { rpc, rpcBus } from "@web/core/network/rpc";
import { getRPCDiskReference } from "@web/core/network/rpc_cache";
import {
    clearOfflineShell,
    getOfflineShellRetirement,
    isOfflineShellRetired,
    openOfflineJournal,
    retireOfflineShell,
} from "@web/core/offline/offline_journal";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { IndexedDB, VERSION_KEY, VERSION_TABLE } from "@web/core/utils/indexed_db";
import { session } from "@web/session";

export const CRM_SCOPED_APP_ID = "crm";
export const CRM_OFFLINE_SCOPE = `/scoped_app/${CRM_SCOPED_APP_ID}`;
export const offlineBootChecks = registry.category("offline_boot_checks");
export const offlineHandlers = registry.category("offline_handlers");

const CHANNEL = "odoo-offline-scope";
const WORKER_SCRIPTS = [
    ["/odoo", "/web/service-worker.js"],
    [CRM_OFFLINE_SCOPE, `/${CRM_SCOPED_APP_ID}/offline/service-worker.js`],
];
const SCOPES = WORKER_SCRIPTS.map(([scope]) => scope);
const OWNER_ENDED = "offline_owner_ended";
const KEYED_SENDER = "offline_keyed_sender";
const KEYED_NOTICES = new Set(["revision", "join"]);
const KEYED_TIMED_PROOFS = new Set(["watch_flight", "watch_storage", "success"]);
const keyedListeners = new Set();
const SESSION_EXPIRED = "odoo.http.session.SessionExpiredException";
const bootChecks = offlineBootChecks;
const purgeHooks = new Map();
const localEndHooks = new Map();
const keyedRequests = new WeakMap();
const precaches = new Map();
let journalTask;
let journalVersionChanged = false;
let onlineBoot;
let ownerBackedShell = false;
let bindingTask;
let readSetupTask;
let pendingOnlineBinding;
let owner;
let interestedOwner;
let stopped = false;
let stopReason;
let purging;
let endTask;
let logoutRequest;
let logoutAttempt;
const ownerHandoff = Promise.withResolvers();
let channel;
let journalListeners;
let menuClients = 0;
let releaseMenuJournal = false;
let scopeCheck;
let listensForExpiry;

export function offlineBusyKey({ db, uid }) {
    return `crm_offline_busy:${db}:${uid}`;
}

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

export function registerPurge(fn, { onUnboundVersionChange = false } = {}) {
    purgeHooks.set(fn, onUnboundVersionChange);
    if (onUnboundVersionChange && journalVersionChanged) {
        fn(null, "versionchange");
    }
    return () => purgeHooks.delete(fn);
}

export function registerLocalOwnerEnd(fn, { onCheck } = {}) {
    if (stopped && stopReason !== "versionchange") {
        fn(stopReason);
    } else {
        localEndHooks.set(fn, onCheck);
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
    return (matches || (id !== undefined && isAuthenticationReply(body.id, error))) &&
        Number.isInteger(error?.code) && typeof error.message === "string";
}

function readKeyedFrame(xhr, id) {
    if (xhr.status !== 200) {
        return false;
    }
    try {
        return isKeyedReply(JSON.parse(xhr.response), id);
    } catch {
        return false;
    }
}

export function createKeyedRequest(getRpcId) {
    const xhr = new browser.XMLHttpRequest();
    keyedRequests.set(xhr, false);
    xhr.addEventListener("load", (event) => {
        if (readKeyedFrame(xhr, getRpcId())) {
            keyedRequests.set(xhr, true);
        } else {
            event.stopImmediatePropagation();
            xhr.dispatchEvent(new Event("error"));
        }
    }, { once: true });
    return xhr;
}

export function isKeyedRequest(xhr) {
    return keyedRequests.has(xhr);
}

export function hasKeyedReply(xhr) {
    return keyedRequests.get(xhr) === true;
}

async function purge(epochOwner, reason, completion = Promise.resolve()) {
    const notice = reason === "session_expired" && epochOwner && await getOwnerEndNotice(epochOwner.epoch);
    return Promise.allSettled(
        [...purgeHooks].map(async ([fn, onUnboundVersionChange]) => {
            if (epochOwner || (onUnboundVersionChange && reason === "versionchange")) {
                return fn(epochOwner, reason, Boolean(notice), completion);
            }
        })
    );
}

function stopLocal(reason, affected = owner ?? interestedOwner) {
    if (!stopped || (stopReason === "versionchange" && reason !== stopReason)) {
        stopped = true;
        stopReason = reason;
        pendingOnlineBinding?.resolve(null);
        for (const precache of precaches.values()) {
            precache.cancel();
        }
        precaches.clear();
        if (reason === "versionchange") {
            // Keep the client mounted to show the journal reload control.
            purging = purge(null, reason);
        } else {
            const cleanup = [...localEndHooks.keys()];
            localEndHooks.clear();
            purging = Promise.allSettled([
                affected && purge(affected, reason, endTask),
                ...cleanup.map(async (fn) => fn(reason)),
            ]);
        }
    }
    return purging;
}

async function getOwnerEnd(epoch) {
    const journal = await getOfflineJournal();
    return journal?.getOwnerEnd(epoch);
}

async function observeEnd(epoch, acceptNotice) {
    const captured = owner ?? interestedOwner;
    if (!captured || (epoch !== undefined && captured.epoch !== epoch)) {
        return;
    }
    const check = confirmOwnerEnd(captured, acceptNotice);
    for (const onCheck of localEndHooks.values()) {
        onCheck?.(check);
    }
    return check;
}

async function confirmOwnerEnd(captured, acceptNotice) {
    if (acceptNotice && !(await acceptNotice())) {
        return;
    }
    let state = await getOwnerEnd(captured.epoch).catch(() => journalVersionChanged ? null : "owner_changed");
    if (!state && await isOfflineShellRetired(captured.epoch).catch(() => false)) {
        state = "ended";
    }
    if (state && captured.epoch === (owner ?? interestedOwner)?.epoch) {
        const reason = state === "signed_out" ? "session_expired" :
            state === "logout_pending" ? state : "owner_changed";
        void stopLocal(reason, captured);
        if (state === "signed_out" || (state === "owner_changed" && await hasActiveReplacement(captured.epoch))) {
            ownerHandoff.resolve(captured.epoch);
        }
    }
}

async function hasActiveReplacement(epoch) {
    const journal = await getOfflineJournal();
    const active = await journal?.getActiveOwner().catch(() => null);
    return Boolean(active && active.epoch !== epoch);
}

export function registerKeyedListener(listener) {
    keyedListeners.add(listener);
    return () => keyedListeners.delete(listener);
}

export function postKeyedSignal(expectedOwner, kind, token, startedAt) {
    if (!expectedOwner || expectedOwner !== getBoundOfflineOwner()) {
        return;
    }
    try {
        channel?.postMessage({
            type: KEYED_SENDER, epoch: expectedOwner.epoch, kind, token,
            ...(startedAt !== undefined && { startedAt }),
        });
    } catch (error) {
        if (error.name !== "InvalidStateError") {
            throw error;
        }
    }
}

function observeKeyedSignal({ epoch, kind, token, startedAt }) {
    const bound = getBoundOfflineOwner();
    const hasToken = typeof token === "string" && token.length === 36;
    const known = KEYED_TIMED_PROOFS.has(kind)
        ? hasToken && Number.isFinite(startedAt) && startedAt > 0
        : startedAt === undefined && (kind === "watch_end" ? hasToken : KEYED_NOTICES.has(kind));
    if (bound && epoch === bound.epoch && known) {
        for (const listener of keyedListeners) {
            listener(bound, kind, token, startedAt);
        }
    }
}

async function getOwnerEndNotice(epoch) {
    try {
        const journal = await getOfflineJournal();
        return Boolean(await journal?.getOwnerEndNotice(epoch));
    } catch {
        return false;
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
        } else if (data?.type === KEYED_SENDER) {
            observeKeyedSignal(data);
        }
    }, options);
    browser.addEventListener("storage", ({ key, storageArea, oldValue, newValue }) => {
        if (key === CHANNEL && oldValue === "1" && newValue === null && storageArea === browser.localStorage) {
            void observeEnd();
        }
    }, options);
    const workers = serviceWorkers();
    workers?.addEventListener("message", ({ source, data }) => {
        if (data?.type === OWNER_ENDED && source && data.epoch === (owner ?? interestedOwner)?.epoch) {
            void observeEnd(data.epoch, async () =>
                (await registeredOfflineWorkers(workers)).includes(source) && !signal.aborted
            );
        }
    }, options);
    listenForExpiry();
    rpcBus.addEventListener("CLEAR-CACHES", () => void invalidateBootReadiness(), options);
}

function listenForExpiry() {
    if (listensForExpiry) {
        return;
    }
    listensForExpiry = true;
    rpcBus.addEventListener("RPC:RESPONSE", ({ detail }) => {
        if (detail.error?.exceptionName === SESSION_EXPIRED && !isKeyedRequest(detail.settings?.xhr)) {
            void endOfflineOwner("session_expired");
        }
    });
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
        pendingOnlineBinding?.resolve(null);
        pendingOnlineBinding = undefined;
        journalListeners?.abort();
        journalListeners = undefined;
        channel?.close();
        channel = undefined;
        void task?.then((journal) => journal?.close());
    };
}

function onJournalVersionChange() {
    journalVersionChanged = true;
    if (stopped) {
        void purge(null, "versionchange");
    } else {
        void stopLocal("versionchange");
    }
}

export function getOfflineJournal() {
    if (!browser.isSecureContext || !browser.indexedDB || !browser.crypto?.subtle) {
        return Promise.resolve(null);
    }
    if (!journalTask) {
        const listeners = (journalListeners = new AbortController());
        journalTask = openOfflineJournal({
            makeCodec: (key) => new Crypto(key),
            onVersionChange: () => {
                if (!listeners.signal.aborted) {
                    onJournalVersionChange();
                }
            },
        })
            .then((journal) => {
                if (!listeners.signal.aborted) {
                    listenForEndingEvents(listeners.signal);
                    return journal;
                }
                journal.close();
                return null;
            })
            .catch((error) => {
                if (!listeners.signal.aborted && error.name === "VersionError") {
                    onJournalVersionChange();
                }
                return null;
            });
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
            if (browser.isSecureContext) {
                listenForExpiry();
                if (odoo.isReady === false) {
                    pendingOnlineBinding ??= Promise.withResolvers();
                }
            }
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
        if (sameIdentity(active, identity) && active.epoch === bootEpoch &&
            !(await isOfflineShellRetired(bootEpoch)) && live()) {
            owner = Object.freeze(active);
        }
    } else {
        const cleanUpPrevious = (previous) => {
            if (previous) {
                void Promise.allSettled([
                    clearOfflineShell(previous.epoch),
                    notifyEnded(previous.epoch),
                    purge(previous, "owner_changed"),
                ]);
            }
        };
        const { navigationAt } = onlineBoot;
        const first = await journal.activateOwner(identity, navigationAt);
        let active = first.owner;
        cleanUpPrevious(first.previous);
        if (active && live()) {
            const at = await getOfflineShellRetirement(active.epoch);
            if (at !== null && live()) {
                const replacement = await journal.activateOwner(identity, navigationAt, { epoch: active.epoch, at });
                cleanUpPrevious(replacement.previous);
                active = replacement.owner;
                if (!active && live()) {
                    active = await journal.getShellOwner(identity, navigationAt);
                }
                if (active && live() && await isOfflineShellRetired(active.epoch)) {
                    active = null;
                }
            }
        }
        if (stopped || (!active && !signal?.aborted)) {
            void stopLocal("owner_changed");
            return null;
        }
        if (!live()) {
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
    if (stopped || endTask || getOfflineBootEpoch() !== null || captureNavigationOwner() === undefined) {
        pendingOnlineBinding?.resolve(null);
        return null;
    }
    bindingTask ??= bindShell(onlineBoot.identity, null, session.browser_cache_secret).catch(() => null);
    pendingOnlineBinding?.resolve(bindingTask);
    return bindingTask;
}

export function expectOnlineOwnerBinding() {
    if (!stopped && !endTask && !bindingTask && browser.isSecureContext && captureNavigationOwner() !== undefined) {
        pendingOnlineBinding ??= Promise.withResolvers();
        listenForExpiry();
    }
}

export function cancelOnlineOwnerBinding() {
    if (!bindingTask) {
        pendingOnlineBinding?.resolve(null);
        pendingOnlineBinding = undefined;
    }
}

export function scheduleStandaloneOwnerBinding() {
    if (pendingOnlineBinding || bindingTask || getOfflineBootEpoch() !== null) {
        return;
    }
    expectOnlineOwnerBinding();
    if (pendingOnlineBinding) {
        if (browser.requestIdleCallback) {
            browser.requestIdleCallback(registerOnlineOwner);
        } else {
            void registerOnlineOwner();
        }
    }
}

export function registerOnlineOwner() {
    return bindOnlineOwner() ? getActiveOwner() : Promise.resolve(null);
}

export function bindOfflineChoiceOwner() {
    if (getOfflineBootEpoch() !== null) {
        return getActiveOwner();
    }
    return !bindingTask && pendingOnlineBinding ? pendingOnlineBinding.promise : bindOnlineOwner();
}

export async function hasTrustedOfflineBinding(expectedOwner) {
    const epoch = getOfflineBootEpoch();
    const generation = getOfflineBootGeneration();
    const scope = getOfflineWorkerScope();
    if (!epoch || !scope || !generation || !(await isOwnerActive(expectedOwner)) ||
        getBoundOfflineOwner()?.epoch !== epoch) {
        return false;
    }
    const journal = await getOfflineJournal();
    const ready = await journal?.getBootReadiness(scope, epoch);
    return ready?.generation === generation && ready.registryHash === session.registry_hash &&
        (await isOwnerActive(expectedOwner));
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
    if (!stopped) {
        await (bindingTask ?? pendingOnlineBinding?.promise);
    }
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
        if (!(await isOfflineShellRetired(captured.epoch))) {
            return isBoundOfflineChoiceOwner(captured) ? captured : null;
        }
    } catch {
        // An unreadable owner record cannot authorize the tab.
    }
    await observeEnd(captured.epoch);
    return null;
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
    let confirmed = await journal?.confirmSignOut(epoch).catch(() => false);
    if (!confirmed && await isOfflineShellRetired(epoch).catch(() => false)) {
        confirmed = await journal?.endOwner(epoch, "signed_out").catch(() => false);
    }
    if (confirmed || (await getOwnerEnd(epoch).catch(() => null)) === "signed_out") {
        ownerHandoff.resolve(epoch);
    }
    if (confirmed) {
        await notifyEnded(epoch, true);
    }
}

export function endOfflineOwner(reason = "ended") {
    if (endTask && reason === "session_expired") {
        return endTask.then(confirmSignOut);
    }
    if (!endTask) {
        const captured = owner ?? interestedOwner;
        const bootEpoch = getOfflineBootEpoch();
        const navigationAt = captured ? undefined : captureNavigationOwner();
        const identity = bootEpoch === null ? onlineBoot?.identity : shellIdentity();
        const handoff = reason === "session_expired" ? "signed_out" :
            reason === "logout_pending" ? reason : undefined;
        endTask = Promise.resolve().then(async () => {
            const journal = await getOfflineJournal();
            let affected = captured;
            let ended = false;
            let unconfirmed = false;
            try {
                if (captured) {
                    ended = await journal.endOwner(captured.epoch, handoff);
                } else if (identity) {
                    affected = await journal?.endShellOwner(identity, bootEpoch, navigationAt, handoff);
                    ended = Boolean(affected);
                }
            } catch {
                unconfirmed = true;
                if (!affected && identity) {
                    affected = await journal?.getEndingShellOwner(identity, bootEpoch, navigationAt).catch(() => null);
                }
            }
            const epoch = affected?.epoch;
            const cleanup = [localCleanup];
            if (epoch && (ended || unconfirmed)) {
                const proof = unconfirmed ? retireOfflineShell(epoch).catch(() => null) : Promise.resolve();
                cleanup.push(proof.then(() => clearOfflineShell(epoch)), proof.then(() => notifyEnded(epoch)));
                if (!captured) {
                    cleanup.push(purge(affected, reason, endTask));
                }
            }
            if (reason === "session_expired" && epoch) {
                if (ended) {
                    ownerHandoff.resolve(epoch);
                } else {
                    cleanup.push(confirmSignOut(epoch));
                }
            }
            await Promise.allSettled(cleanup);
            return epoch;
        });
        const localCleanup = stopLocal(reason, captured);
    }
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

export async function afterOfflineLogout(redirect, isCurrent = () => true) {
    const epoch = await ownerHandoff.promise;
    await endTask;
    const notice = await getOwnerEndNotice(epoch);
    const state = await getOwnerEnd(epoch).catch(() => null);
    if (state === "signed_out" && !logoutRequest && isCurrent()) {
        redirect(notice);
    } else if (state === "owner_changed" && browser.navigator.onLine !== false &&
        await hasActiveReplacement(epoch) && isCurrent()) {
        redirect(false);
    }
}

export function navigateAfterOfflineSignOut(message, isCurrent) {
    return afterOfflineLogout((notice) => {
        const params = notice ? `?${new URLSearchParams({ message })}` : "";
        browser.location.assign(`/web/login${params}`);
    }, isCurrent);
}

export async function retryOfflineLogout() {
    const epoch = (owner ?? interestedOwner)?.epoch ?? await endTask;
    const state = epoch && await getOwnerEnd(epoch).catch(() => null);
    if (state === "signed_out") {
        browser.location.assign("/web/login");
        return;
    }
    if (state === "owner_changed") {
        if (browser.navigator.onLine !== false && await hasActiveReplacement(epoch)) {
            browser.location.assign("/web/login");
            return;
        }
        return state;
    }
    if (state === "logout_pending" || (!state && logoutRequest)) {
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

export function serializeOfflineMenuKey(debug, { db, uid }) {
    return JSON.stringify({ debug, db, uid });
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
        // Aborting the initial upgrade can strand concurrent opens in Chromium.
        const open = browser.indexedDB.open(name);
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
    if (!active) {
        return { menus: undefined, payload: undefined };
    }
    const menuDB = new OfflineMenuDB(getOfflineMenuVersion(), { epoch: active.epoch });
    const payload = await menuDB.read(MENU_TABLE, serializeOfflineMenuKey(debug, active));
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
            const key = serializeOfflineMenuKey(debug, ended);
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
        if (active && sameIdentity(active, identity) && !(await isOfflineShellRetired(active.epoch)) && local()) {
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
                if (!(await isOfflineShellRetired(expected.epoch))) {
                    const value = await journal.withOwner(expected, () => local() && work(), registryHash);
                    if (!(await isOfflineShellRetired(expected.epoch)) && local()) {
                        return value;
                    }
                }
                void observeEnd(expected.epoch);
                return null;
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

export async function readRPCDiskEntries(references, registryHash, readKey, notBefore = 0) {
    const active = await getActiveOwner();
    if (!active || registryHash !== session.registry_hash || !readKey) {
        return;
    }
    const codec = new Crypto(readKey);
    const version = registryHash + CRYPTO_ALGO;
    try {
        const values = await Promise.all(references.map(async ({ table, key, committed }) => {
            const writtenAt = await committed?.();
            const entry = await readExistingCache("rpc", table, key, version);
            if (entry?.expires >= Date.now() && entry.timestamp >= Math.max(notBefore, writtenAt ?? 0)) {
                return codec.decrypt(entry.data);
            }
        }));
        if (values.every((value) => value !== undefined) && (await isOwnerActive(active))) {
            return values;
        }
    } catch {
        return;
    }
}

export async function getCachedOfflineRpc(url, params, registryHash, notBefore = 0) {
    const { table, key } = getRPCDiskReference(url, params);
    const readKey = await getReadKey();
    const values = await readRPCDiskEntries([{ table, key }], registryHash, readKey, notBefore);
    return values?.[0] ?? null;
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
    const path = location.pathname;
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

export function getOfflineBootAssetURL(value) {
    try {
        const url = new URL(value, browser.location.href);
        const path = decodeURIComponent(url.pathname);
        url.hash = "";
        return url.origin === browser.location.origin && /^https?:$/.test(url.protocol) &&
            !url.username && !url.password && !url.searchParams.has("access_token") &&
            !/^\/(?:crm\/offline|mail\/(?:store|message|thread)|web\/(?:action|binary|content|dataset|image|session|webclient\/(?:load_menus|translations)))(?:\/|$)/.test(path) &&
            !/\.assets_[\w]*lazy\b|\/views\/forecast_(?:graph|pivot)\//.test(path)
            ? url.href
            : null;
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
        Array.isArray(resources) && resources.length > 0 &&
        resources.every((url, i) => typeof url === "string" && getOfflineBootAssetURL(url) === url && (!i || resources[i - 1] < url)) &&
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

function requestPrecache(workers, { scope, active, urls, assets, requestId, generation }) {
    const { epoch, uid } = active;
    const { port1, port2 } = new MessageChannel();
    const stop = new AbortController();
    const options = { signal: stop.signal };
    const precache = { cancel: () => stop.abort() };
    if (generation === undefined) {
        const superseded = precaches.get(scope);
        superseded?.cancel();
        precaches.set(scope, precache);
        if (superseded?.ack && !superseded.publishing) {
            superseded.release?.(superseded.ack.generation);
        }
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
            const script = WORKER_SCRIPTS.find(([path]) => path === scope)?.[1];
            if (!worker || worker.state === "redundant" || stop.signal.aborted ||
                (generation !== undefined && worker.scriptURL !== browser.location.origin + script)) {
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
            if (generation !== undefined) {
                worker.postMessage({ type: "offline_precache", epoch, requestId, generation, assets }, [port2]);
                return;
            }
            const sessionInfo = { ...session, uid };
            delete sessionInfo.browser_cache_secret;
            delete sessionInfo.bus_info;
            delete sessionInfo.storeData;
            worker.postMessage({ type: "offline_session", epoch, requestId, sessionInfo });
            worker.postMessage(
                { type: "offline_precache", epoch, urls, ...(assets && { assets }), requestId },
                [port2]
            );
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

export async function precacheOfflineShell({ scope = getOfflineWorkerScope(), urls = [], assets } = {}) {
    const workers = serviceWorkers();
    const active = await getActiveOwner();
    if (!workers || !active || !SCOPES.includes(scope) || getOfflineBootEpoch() !== null) {
        return null;
    }
    const resources = assets?.map(({ url }) => url) ?? urls;
    const normalized = resources.map(getOfflineBootAssetURL);
    if (assets && normalized.some((url, i) => !url || url !== resources[i])) {
        return null;
    }
    const precache = requestPrecache(workers, {
        scope, active, urls: [...new Set(normalized.filter(Boolean))], assets,
        requestId: browser.crypto.randomUUID(),
    });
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

export async function restoreOfflinePrecache(ready, assets = []) {
    const workers = serviceWorkers();
    const active = await getActiveOwner();
    const { scope, epoch, generation, registryHash, resources } = ready ?? {};
    if (!workers || !active || active.epoch !== epoch || !scope || scope !== getOfflineWorkerScope() ||
        getOfflineBootEpoch() !== null || !isGeneration(generation) || registryHash !== session.registry_hash ||
        !Array.isArray(resources)) {
        return null;
    }
    try {
        const journal = await getOfflineJournal();
        const matches = (record) => record?.generation === generation && record.registryHash === registryHash &&
            JSON.stringify(record.resources) === JSON.stringify(resources);
        if (matches(await journal.getBootReadiness(scope, epoch))) {
            const { result } = requestPrecache(workers, {
                scope, active, urls: assets.map(({ url }) => url), assets, generation,
                requestId: browser.crypto.randomUUID(),
            });
            if (matches(await result) && matches(await journal.getBootReadiness(scope, epoch)) &&
                await isOwnerActive(active)) {
                return Object.freeze({ scope, epoch, generation, registryHash, resources: Object.freeze([...resources]) });
            }
        }
    } catch {
        return null;
    }
    return null;
}

async function webBootInputsPresent(owner, scope) {
    for (const key of ["web.menus", "web.translations", "web.readKey"]) {
        if (!(await offlineBootChecks.get(key)({ owner, scope }))) {
            return false;
        }
    }
    return true;
}

export async function isOfflineBootReady({ scope, epoch, generation }) {
    const active = await getActiveOwner();
    const journal = await getOfflineJournal();
    return Boolean(active?.epoch === epoch && generation &&
        (await journal.getBootReadiness(scope, epoch))?.generation === generation &&
        (await webBootInputsPresent(active, scope)) &&
        (await journal.getBootReadiness(scope, epoch))?.generation === generation &&
        (await isOwnerActive(active)));
}

export async function setOfflineBootReady(ack, { isCurrent = () => true, save } = {}) {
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
        if (!(await webBootInputsPresent(active, scope)) || !isCurrent() || (save && !(await save()))) {
            return false;
        }
        const journal = await getOfflineJournal();
        const current = () => precaches.get(scope) === precache && isCurrent();
        if (!(await isOwnerActive(active)) || !current()) {
            return false;
        }
        const { generation, registryHash, resources, previousGeneration } = ack;
        return await journal.setBootReady(active, scope, { generation, registryHash, resources }, previousGeneration, current);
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
