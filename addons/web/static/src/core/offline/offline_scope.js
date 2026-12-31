import { onWillDestroy, useListener } from "@odoo/owl";
import { browser, location } from "@web/core/browser/browser";
import { CRYPTO_ALGO, Crypto, importReadKey, unwrapQueueKey, wrapQueueKey } from "@web/core/crypto";
import { _t } from "@web/core/l10n/translation";
import { jsToPyLocale } from "@web/core/l10n/utils";
import { post } from "@web/core/network/http_service";
import { rpc, rpcBus, RPCError } from "@web/core/network/rpc";
import {
    getRPCDiskReference,
    getRPCReadToken,
    isRPCDiskCurrent,
    RPC_ACCESS_STAMP,
    withCacheDBLock,
    withRPCDiskAccess,
} from "@web/core/network/rpc_cache";
import {
    clearOfflineShell,
    getOfflineShellRetirement,
    isOfflineShellRetired,
    openOfflineJournal,
    randomUUID,
    retireOfflineShell,
} from "@web/core/offline/offline_journal";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { IndexedDB, VERSION_KEY, VERSION_TABLE } from "@web/core/utils/indexed_db";
import { isObject } from "@web/core/utils/objects";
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
const CHECK_IDENTITY = "odoo.http.session.CheckIdentityException";
const SESSION_INFO = "/web/session/get_session_info";
const NO_DATABASE = Symbol("no database selected");
const EXPIRED_SCOPE = Symbol("session expired");
const IDENTITY_CHALLENGE = Symbol("identity confirmation required");
const scopeRequests = new WeakSet();
const ownerProofs = new WeakMap();
const bootChecks = offlineBootChecks;
const purgeHooks = new Map();
const localEndHooks = new Map();
const keyedRequests = new WeakMap();
const precaches = new Map();
let journalTask;
let journalOpened = false;
let journalAccessDenied = false;
let journalVersionChanged = false;
let onlineBoot;
let ownerBackedShell = false;
let bindingTask;
let setupReadKey;
let readSetupTask;
let pendingOnlineBinding;
let owner;
let interestedOwner;
let stopped = false;
let stopReason;
let purging;
let endTask;
let logoutRoute;
let logoutRecovery;
let pendingLogouts = 0;
let recoveryLogoutAttempt;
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

export function shellIdentity() {
    const { db } = session;
    const { userId: uid, isInternalUser } = user;
    return isInternalUser && typeof db === "string" && db && Number.isSafeInteger(uid) && uid > 0
        ? { db, uid }
        : null;
}

export function sameIdentity(left, right) {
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
        .filter(({ scope, active }) =>
            WORKER_SCRIPTS.some(
                ([path, script]) => scope === origin + path && active?.scriptURL === origin + script
            )
        )
        .map(({ active }) => active);
}

/**
 * Registers cleanup and returns an unsubscribe function. The hook receives the owner (null for an opted-in
 * version change), reason, paused-work notice flag, and an ending promise it must not await, if provided.
 */
export function registerPurge(
    fn,
    { onUnboundVersionChange = false, beforeOwnerTransition, afterOwnerTransition = false } = {}
) {
    purgeHooks.set(fn, { onUnboundVersionChange, beforeOwnerTransition, afterOwnerTransition });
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
    return (
        id === null &&
        error?.code === 100 &&
        [SESSION_EXPIRED, CHECK_IDENTITY].includes(error.data?.name)
    );
}

function hasKeyedReplyPayload(body, id) {
    const { error } = body;
    const matches = id !== undefined && body.id === id;
    if (Object.hasOwn(body, "result")) {
        return matches && !Object.hasOwn(body, "error");
    }
    return (
        (matches || (id !== undefined && isAuthenticationReply(body.id, error))) &&
        Number.isInteger(error?.code) &&
        typeof error.message === "string"
    );
}

function isKeyedReply(body, id) {
    return body?.jsonrpc === "2.0" && hasKeyedReplyPayload(body, id);
}

function readKeyedFrame(xhr, id) {
    if (xhr.status !== 200) {
        return false;
    }
    try {
        return isKeyedReply(JSON.parse(xhr.response), id);
    } catch {
        return null;
    }
}

export function createKeyedRequest(getRpcId) {
    const xhr = new browser.XMLHttpRequest();
    const invalidReply = Promise.withResolvers();
    keyedRequests.set(xhr, false);
    xhr.addEventListener(
        "load",
        (event) => {
            if (xhr.status === 0 || xhr.status === 502) {
                return;
            }
            const valid = readKeyedFrame(xhr, getRpcId());
            if (valid === true) {
                keyedRequests.set(xhr, true);
            } else if (valid === false) {
                event.stopImmediatePropagation();
                invalidReply.resolve();
            }
        },
        { once: true }
    );
    return { xhr, invalidReply: invalidReply.promise };
}

export function isKeyedRequest(xhr) {
    return keyedRequests.has(xhr);
}

export function hasKeyedReply(xhr) {
    return keyedRequests.get(xhr) === true;
}

async function purge(epochOwner, reason, completion = Promise.resolve(), ownerTransition) {
    const notice =
        reason === "session_expired" && epochOwner && (await getOwnerEndNotice(epochOwner.epoch));
    return Promise.allSettled(
        [...purgeHooks].map(async ([fn, { onUnboundVersionChange, afterOwnerTransition }]) => {
            if (epochOwner || (onUnboundVersionChange && reason === "versionchange")) {
                if (afterOwnerTransition && ownerTransition) {
                    await ownerTransition;
                }
                return fn(epochOwner, reason, Boolean(notice), completion);
            }
        })
    );
}

function stopLocal(reason, affected = owner ?? interestedOwner, ownerTransition) {
    if (!stopped || (stopReason === "versionchange" && reason !== stopReason)) {
        stopped = true;
        stopReason = reason;
        const epoch = affected?.epoch;
        void journalTask?.then((journal) => journal?.forgetQueueHandoff(epoch));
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
                affected && purge(affected, reason, endTask, ownerTransition),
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
    let state = await getOwnerEnd(captured.epoch).catch(() =>
        journalVersionChanged ? null : "owner_changed"
    );
    if (!state && (await isOfflineShellRetired(captured.epoch).catch(() => false))) {
        state = "ended";
    }
    if (state && captured.epoch === (owner ?? interestedOwner)?.epoch) {
        const reason =
            state === "signed_out"
                ? "session_expired"
                : state === "logout_pending"
                ? state
                : "owner_changed";
        void stopLocal(reason, captured);
        if (
            state === "signed_out" ||
            (state === "owner_changed" && (await hasActiveReplacement(captured.epoch)))
        ) {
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

export function postKeyedSignal(expectedOwner, kind, token, startedAt, details) {
    if (!expectedOwner || expectedOwner !== getBoundOfflineOwner()) {
        return;
    }
    try {
        channel?.postMessage({
            type: KEYED_SENDER,
            epoch: expectedOwner.epoch,
            kind,
            token,
            ...(startedAt !== undefined && { startedAt }),
            ...(details !== undefined && { details }),
        });
    } catch (error) {
        if (error.name !== "InvalidStateError") {
            throw error;
        }
    }
}

function observeKeyedSignal({ epoch, kind, token, startedAt, details }) {
    const bound = getBoundOfflineOwner();
    const hasToken = typeof token === "string" && token.length === 36;
    const known = KEYED_TIMED_PROOFS.has(kind)
        ? hasToken && Number.isFinite(startedAt) && startedAt > 0
        : startedAt === undefined && (kind === "watch_end" ? hasToken : KEYED_NOTICES.has(kind));
    if (bound && epoch === bound.epoch && known) {
        for (const listener of keyedListeners) {
            listener(bound, kind, token, startedAt, details);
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
    channel?.addEventListener(
        "message",
        ({ data }) => {
            if (data?.type === OWNER_ENDED && typeof data.epoch === "string") {
                void observeEnd(data.epoch);
            } else if (data?.type === KEYED_SENDER) {
                observeKeyedSignal(data);
            }
        },
        options
    );
    browser.addEventListener(
        "storage",
        ({ key, storageArea, oldValue, newValue }) => {
            if (
                key === CHANNEL &&
                oldValue === "1" &&
                newValue === null &&
                storageArea === browser.localStorage
            ) {
                void observeEnd();
            }
        },
        options
    );
    const workers = serviceWorkers();
    workers?.addEventListener(
        "message",
        ({ source, data }) => {
            if (
                data?.type === OWNER_ENDED &&
                source &&
                data.epoch === (owner ?? interestedOwner)?.epoch
            ) {
                void observeEnd(
                    data.epoch,
                    async () =>
                        (await registeredOfflineWorkers(workers)).includes(source) &&
                        !signal.aborted
                );
            }
        },
        options
    );
    listenForExpiry();
    rpcBus.addEventListener("CLEAR-CACHES", () => void invalidateBootReadiness(), options);
}

function listenForExpiry() {
    if (listensForExpiry) {
        return;
    }
    listensForExpiry = true;
    rpcBus.addEventListener("RPC:RESPONSE", ({ detail }) => {
        const xhr = detail.settings?.xhr;
        if (
            detail.error?.exceptionName === SESSION_EXPIRED &&
            !isKeyedRequest(xhr) &&
            !scopeRequests.has(xhr)
        ) {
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
        journalTask =
            bindingTask =
            setupReadKey =
            readSetupTask =
            owner =
            interestedOwner =
                undefined;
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

function supportsOfflineJournal() {
    return browser.isSecureContext && browser.indexedDB && browser.crypto?.subtle;
}

export function getOfflineJournal() {
    if (!supportsOfflineJournal()) {
        return Promise.resolve(null);
    }
    if (!journalTask) {
        journalAccessDenied = false;
        const listeners = (journalListeners = new AbortController());
        journalTask = openOfflineJournal({
            makeCodec: (key) => new Crypto(key),
            beforeOwnerTransition: () => {
                // Unscoped preferences must be removed before another epoch can use them.
                for (const { beforeOwnerTransition } of purgeHooks.values()) {
                    beforeOwnerTransition?.();
                }
            },
            onVersionChange: () => {
                if (!listeners.signal.aborted) {
                    onJournalVersionChange();
                }
            },
        })
            .then((journal) => {
                journalOpened = true;
                if (!listeners.signal.aborted) {
                    listenForEndingEvents(listeners.signal);
                    return journal;
                }
                journal.close();
                return null;
            })
            .catch((error) => {
                if (!listeners.signal.aborted) {
                    if (error.name === "VersionError") {
                        onJournalVersionChange();
                    } else if (error.name === "SecurityError") {
                        journalAccessDenied = true;
                    }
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
        workers.map(async (worker) =>
            worker.postMessage({ type: "offline_owner", state: "ended", epoch })
        )
    );
}

export function isOwnerBackedShell() {
    return ownerBackedShell;
}

export function getOfflineFirstView(bus) {
    const views = [];
    bus.trigger("OFFLINE:GET_FIRST_VIEW", views);
    return views[0];
}

export function withOfflineFirstView(Webclient) {
    return class extends Webclient {
        setup() {
            super.setup();
            const firstAction = Promise.withResolvers();
            this.finishOfflineFirstAction = firstAction.resolve;
            const { bus } = this.env;
            const firstView = firstAction.promise.then(() => {
                const rendering = [];
                bus.trigger("OFFLINE:FIRST_VIEW", rendering);
                return Promise.all(rendering);
            });
            useListener(bus, "ACTION_MANAGER:UI-UPDATED", () => firstAction.resolve(), {
                once: true,
            });
            useListener(bus, "OFFLINE:GET_FIRST_VIEW", ({ detail }) => detail.push(firstView));
            onWillDestroy(firstAction.resolve);
        }

        async loadRouterState() {
            try {
                return await super.loadRouterState();
            } finally {
                this.finishOfflineFirstAction();
            }
        }
    };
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
        const navigationAt =
            clock.timeOrigin + (navigation?.requestStart ?? navigation?.responseStart);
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
        if (
            sameIdentity(active, identity) &&
            active.epoch === bootEpoch &&
            !(await isOfflineShellRetired(bootEpoch)) &&
            live()
        ) {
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
                const replacement = await journal.activateOwner(identity, navigationAt, {
                    epoch: active.epoch,
                    at,
                });
                cleanUpPrevious(replacement.previous);
                active = replacement.owner;
                if (!active && live()) {
                    active = await journal.getShellOwner(identity, navigationAt);
                }
                if (active && live() && (await isOfflineShellRetired(active.epoch))) {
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
        setupReadKey = async () => {
            if (readSecret && live()) {
                const digest = await browser.crypto.subtle.digest(
                    "SHA-256",
                    new TextEncoder().encode(readSecret)
                );
                const readKeyId = btoa(String.fromCharCode(...new Uint8Array(digest)));
                const keys = await journal.getKeys(active);
                if (live() && (!keys.readKey || keys.readKeyId !== readKeyId)) {
                    const readKey = await importReadKey(readSecret);
                    if (live()) {
                        await journal.setReadKey(active, readKey, readKeyId, navigationAt);
                    }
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
        };
    }
    return live() ? owner : null;
}

function startOnlineReadSetup() {
    return (readSetupTask ??= bindingTask
        .then((bound) => {
            if (isBoundOfflineChoiceOwner(bound)) {
                return setupReadKey();
            }
        })
        .catch(() => null));
}

function bindOnlineOwner({ deferReadSetup = false } = {}) {
    if (
        stopped ||
        endTask ||
        getOfflineBootEpoch() !== null ||
        captureNavigationOwner() === undefined
    ) {
        pendingOnlineBinding?.resolve(null);
        return null;
    }
    if (!bindingTask) {
        bindingTask = bindShell(onlineBoot.identity, null, session.browser_cache_secret).catch(
            () => null
        );
        if (!deferReadSetup) {
            startOnlineReadSetup();
        }
    }
    pendingOnlineBinding?.resolve(bindingTask);
    return bindingTask;
}

export function expectOnlineOwnerBinding() {
    if (
        !stopped &&
        !endTask &&
        !bindingTask &&
        browser.isSecureContext &&
        captureNavigationOwner() !== undefined
    ) {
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
    if (!bindOnlineOwner()) {
        return Promise.resolve(null);
    }
    startOnlineReadSetup();
    return getActiveOwner();
}

export function bindOnlineMenuOwner() {
    return bindOnlineOwner({ deferReadSetup: true });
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
    if (
        !epoch ||
        !scope ||
        !generation ||
        !(await isOwnerActive(expectedOwner)) ||
        getBoundOfflineOwner()?.epoch !== epoch
    ) {
        return false;
    }
    const journal = await getOfflineJournal();
    const ready = await journal?.getBootReadiness(scope, epoch);
    return (
        ready?.generation === generation &&
        ready.registryHash === session.registry_hash &&
        (await isOwnerActive(expectedOwner))
    );
}

/** Returns this tab's local binding, which does not prove the epoch is still active. */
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

/** Returns the bound owner only if its journal epoch is active and not retired. */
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

function ownerProof(captured, snapshot) {
    if (!ownerProofs.has(captured)) {
        ownerProofs.set(captured, new Map());
    }
    const pending = ownerProofs.get(captured);
    let proof = pending.get(snapshot);
    if (!proof) {
        const seal = () => {
            if (pending.get(snapshot) === proof) {
                pending.delete(snapshot);
            }
        };
        proof = (async () => {
            try {
                const journal = await getOfflineJournal();
                // Work begun after the owner snapshot needs its own proof.
                await journal.assertOwner(captured, { snapshot, onSnapshot: seal });
                if (!(await isOfflineShellRetired(captured.epoch))) {
                    return true;
                }
            } catch {
                // An unreadable owner record cannot authorize the tab.
            } finally {
                seal();
            }
            await observeEnd(captured.epoch);
            return false;
        })();
        pending.set(snapshot, proof);
    }
    return proof;
}

export async function checkBoundOfflineOwner(captured, { snapshot = false } = {}) {
    if (
        isBoundOfflineChoiceOwner(captured) &&
        (await ownerProof(captured, snapshot)) &&
        isBoundOfflineChoiceOwner(captured)
    ) {
        return captured;
    }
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
    if (!confirmed && (await isOfflineShellRetired(epoch).catch(() => false))) {
        confirmed = await journal?.endOwner(epoch, "signed_out").catch(() => false);
    }
    if (confirmed || (await getOwnerEnd(epoch).catch(() => null)) === "signed_out") {
        ownerHandoff.resolve(epoch);
    }
    if (confirmed) {
        await notifyEnded(epoch, true);
    }
}

/**
 * Ends this tab's owner authority without discarding queued work. The first call resolves to the
 * affected epoch, if found; a later expiry can confirm sign-out without returning an epoch.
 */
export function endOfflineOwner(reason = "ended") {
    if (endTask && reason === "session_expired") {
        return endTask.then(confirmSignOut);
    }
    if (!endTask) {
        const captured = owner ?? interestedOwner;
        const bootEpoch = getOfflineBootEpoch();
        const navigationAt = captured ? undefined : captureNavigationOwner();
        const identity = bootEpoch === null ? onlineBoot?.identity : shellIdentity();
        const handoff =
            reason === "session_expired"
                ? "signed_out"
                : reason === "logout_pending"
                ? reason
                : undefined;
        const ownerTransition = Promise.withResolvers();
        endTask = Promise.resolve().then(async () => {
            const journal = await getOfflineJournal();
            let affected = captured;
            let ended = false;
            let unconfirmed = false;
            try {
                if (captured) {
                    ended = await journal.endOwner(captured.epoch, handoff);
                } else if (identity) {
                    affected = await journal?.endShellOwner(
                        identity,
                        bootEpoch,
                        navigationAt,
                        handoff
                    );
                    ended = Boolean(affected);
                }
            } catch {
                unconfirmed = true;
                if (!affected && identity) {
                    affected = await journal
                        ?.getEndingShellOwner(identity, bootEpoch, navigationAt)
                        .catch(() => null);
                }
            } finally {
                ownerTransition.resolve();
            }
            const epoch = affected?.epoch;
            const cleanup = [localCleanup];
            if (epoch && (ended || unconfirmed)) {
                const proof = unconfirmed
                    ? retireOfflineShell(epoch).catch(() => null)
                    : Promise.resolve();
                cleanup.push(
                    proof.then(() => clearOfflineShell(epoch)),
                    proof.then(() => notifyEnded(epoch))
                );
                if (!captured) {
                    if (reason === "logout_pending") {
                        cleanup.push(stopLocal(reason, affected));
                    } else {
                        cleanup.push(purge(affected, reason, endTask));
                    }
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
        const localCleanup =
            (captured || reason !== "logout_pending") &&
            stopLocal(reason, captured, ownerTransition.promise);
    }
    return endTask;
}

function confirmsLogout(url) {
    if (!url) {
        return false;
    }
    const { origin, pathname } = new URL(url);
    return origin === browser.location.origin && pathname !== "/web/session/logout";
}

function submitRecoveryLogout(epoch) {
    recoveryLogoutAttempt ??= (async () => {
        const response = await post(
            logoutRoute ?? "/web/session/logout",
            {
                csrf_token: odoo.csrf_token,
            },
            "response"
        ).catch(() => null);
        if (response?.status >= 200 && response.status < 300 && confirmsLogout(response.url)) {
            await confirmSignOut(epoch);
            return { url: response.url };
        }
        return { status: response?.status };
    })().finally(() => {
        recoveryLogoutAttempt = undefined;
    });
    return recoveryLogoutAttempt;
}

export function getLocalLogoutRecovery() {
    return logoutRecovery?.promise;
}

export async function logoutWithOfflineOwner(route, logout) {
    logoutRoute = route;
    logoutRecovery ??= Promise.withResolvers();
    pendingLogouts++;
    try {
        const epoch = await endOfflineOwner("logout_pending");
        const result = await logout((url) => epoch && confirmsLogout(url) && confirmSignOut(epoch));
        logoutRecovery.resolve(false);
        return result;
    } finally {
        if (!--pendingLogouts) {
            logoutRecovery.resolve(true);
        }
    }
}

export async function afterOfflineLogout(redirect, isCurrent = () => true) {
    const epoch = await ownerHandoff.promise;
    await endTask;
    const notice = await getOwnerEndNotice(epoch);
    const state = await getOwnerEnd(epoch).catch(() => null);
    if (state === "signed_out" && !logoutRoute && isCurrent()) {
        redirect(notice);
    } else if (
        state === "owner_changed" &&
        browser.navigator.onLine !== false &&
        (await hasActiveReplacement(epoch)) &&
        isCurrent()
    ) {
        redirect(false);
    }
}

export function navigateAfterOfflineSignOut(message, isCurrent) {
    return afterOfflineLogout((notice) => {
        let params = "";
        if (notice) {
            const db = (owner ?? interestedOwner)?.db;
            params = `?${new URLSearchParams({ ...(db && { db }), message })}`;
        }
        browser.location.assign(`/web/login${params}`);
    }, isCurrent);
}

export async function retryOfflineLogout() {
    const epoch = (owner ?? interestedOwner)?.epoch ?? (await endTask);
    const state = epoch && (await getOwnerEnd(epoch).catch(() => null));
    if (state === "signed_out") {
        browser.location.assign("/web/login");
        return;
    }
    if (state === "owner_changed") {
        if (browser.navigator.onLine !== false && (await hasActiveReplacement(epoch))) {
            browser.location.assign("/web/login");
            return;
        }
        return state;
    }
    if (epoch && (state === "logout_pending" || (!state && logoutRoute))) {
        const { url, status } = await submitRecoveryLogout(epoch);
        if (url && logoutRoute) {
            browser.location.assign(url);
        } else if (!url && (status === 400 || status === 403)) {
            try {
                await rpc("/web/session/get_session_info", {}, { silent: true });
            } catch (error) {
                if (error.exceptionName === SESSION_EXPIRED) {
                    await confirmSignOut(epoch);
                    if (
                        logoutRoute &&
                        (await getOwnerEnd(epoch).catch(() => null)) === "signed_out"
                    ) {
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
        const prepared = await prepare(keys);
        if (!prepared) {
            return keys;
        }
        const { requireEmpty, ...changes } = prepared;
        if (await journal.updateKeys(active, changes, keys.revision, { requireEmpty })) {
            return { ...keys, ...changes, usableQueueKey: changes.queueKey ?? keys.usableQueueKey };
        }
    }
    return null;
}

async function readKeys({ prepareReadKey = false } = {}) {
    const active = await getActiveOwner();
    if (!active) {
        return null;
    }
    try {
        if (prepareReadKey && setupReadKey && isBoundOfflineChoiceOwner(active)) {
            await startOnlineReadSetup();
        }
        const journal = await getOfflineJournal();
        const keys = await journal.getKeys(active);
        return (await isOwnerActive(active)) ? keys : null;
    } catch {
        return null;
    }
}

export async function getReadKey() {
    return (await readKeys({ prepareReadKey: true }))?.readKey ?? null;
}

export async function getQueueKey() {
    return (await readKeys())?.usableQueueKey ?? null;
}

async function prepareQueueKeys(keys, wrapSecret, create) {
    if (keys.usableQueueKey) {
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
        requireEmpty: !keys.recoveryKey,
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
        return (await isOwnerActive(active)) ? keys?.usableQueueKey ?? null : null;
    } catch {
        return null;
    }
}

function requestOfflineScope(db) {
    const xhr = new browser.XMLHttpRequest();
    scopeRequests.add(xhr);
    const noProof = Promise.withResolvers();
    xhr.addEventListener(
        "load",
        (event) => {
            const { status, response } = xhr;
            const type = xhr.getResponseHeader("Content-Type") ?? "";
            if (
                status === 502 ||
                (status === 200 &&
                    /^application\/json(?:-rpc)?(?:;|$)/i.test(type) &&
                    typeof response === "string" &&
                    response.trim() !== "null")
            ) {
                return;
            }
            // A routing response is not a lost connection or an authentication result.
            event.stopImmediatePropagation();
            const noDatabase =
                status === 404 &&
                /^text\/html(?:;|$)/i.test(type) &&
                typeof response === "string" &&
                response.includes(
                    "No database is selected and the requested URL is not server-wide."
                );
            noProof.resolve(noDatabase ? NO_DATABASE : null);
        },
        { once: true }
    );
    const settings = { silent: true, xhr, ...(db && { headers: { "X-Odoo-Database": db } }) };
    const result = (rpc._originalRpc || rpc)(SESSION_INFO, {}, settings).catch((error) => {
        if (xhr.status !== 200) {
            throw error;
        }
        if (
            !(error instanceof RPCError) ||
            error.code !== 100 ||
            typeof error.message !== "string"
        ) {
            return null;
        }
        if (error.exceptionName === CHECK_IDENTITY) {
            return IDENTITY_CHALLENGE;
        }
        return error.exceptionName === SESSION_EXPIRED ? EXPIRED_SCOPE : null;
    });
    return Promise.race([noProof.promise, result]);
}

function isRecordId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

function isSessionCompanyMap(companies) {
    return (
        isObject(companies) &&
        isRecordId(companies.current_company) &&
        isObject(companies.allowed_companies) &&
        Object.hasOwn(companies.allowed_companies, companies.current_company) &&
        Object.entries(companies.allowed_companies).every(
            ([id, company]) =>
                String(Number(id)) === id && isRecordId(Number(id)) && isObject(company)
        )
    );
}

function hasSessionCompanyScope(info) {
    return (
        (!info.is_internal_user && info.user_companies === undefined) ||
        isSessionCompanyMap(info.user_companies)
    );
}

function isSessionScope(info) {
    return (
        isObject(info) &&
        typeof info.db === "string" &&
        Boolean(info.db.trim()) &&
        isRecordId(info.uid) &&
        typeof info.is_internal_user === "boolean" &&
        typeof info.registry_hash === "string" &&
        Boolean(info.registry_hash.trim()) &&
        hasSessionCompanyScope(info)
    );
}

/**
 * Returns the current authenticated scope, or null if no reply proves the bound owner.
 * Transport failures reject the check.
 */
export async function checkOfflineScope() {
    const check = (scopeCheck = {});
    const active = await getActiveOwner();
    if (!active || check !== scopeCheck) {
        return null;
    }
    const current = () => check === scopeCheck && isBoundOfflineChoiceOwner(active);
    const recheck = () => current() && checkBoundOfflineOwner(active);
    let db;
    let info = await requestOfflineScope();
    if (!(await recheck()) || !current()) {
        return null;
    }
    if (info === NO_DATABASE) {
        db = active.db;
        info = await requestOfflineScope(db);
        if (!(await recheck()) || !current()) {
            return null;
        }
    }
    if (info === IDENTITY_CHALLENGE) {
        const identity = odoo.__WOWL_DEBUG__?.root?.env?.services?.check_identity;
        if (!identity) {
            return null;
        }
        await identity.checkIdentity();
        if (!(await recheck()) || !current()) {
            return null;
        }
        info = await requestOfflineScope(db);
        if (!(await recheck()) || !current()) {
            return null;
        }
    }
    if (info === EXPIRED_SCOPE) {
        await endOfflineOwner("session_expired");
        return null;
    }
    if (!isSessionScope(info) || (db && info.db !== db)) {
        return null;
    }
    if (!sameIdentity(info, active) || !info.is_internal_user) {
        await endOfflineOwner("owner_changed");
        return null;
    }
    const companies = info.user_companies;
    const allowedCompanyIds = Object.keys(companies.allowed_companies).map(Number);
    const selection = user.context.allowed_company_ids || [companies.current_company];
    const companyIds = selection.filter((id) => allowedCompanyIds.includes(id));
    if (!companyIds.length) {
        companyIds.push(companies.current_company);
    }
    const registryChanged = info.registry_hash !== session.registry_hash;
    if (registryChanged) {
        await invalidateBootReadiness();
    }
    if (!(await recheck()) || !current()) {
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
    return shellIdentity() ? session.registry_hash || null : null;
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
                        if (
                            stamp.result?.ownerVerified === true &&
                            stamp.result.epoch === this.epoch &&
                            stamp.result.registryHash === this.registryHash
                        ) {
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
            const tx = db.transaction([VERSION_TABLE, table], "readwrite", {
                durability: "relaxed",
            });
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
            const versions = tx.objectStore(VERSION_TABLE);
            const store = tx.objectStore(table);
            const write = () => {
                for (const { key, value } of items) {
                    store.put(value, key);
                    versions.put(
                        { epoch: this.epoch, registryHash: this.registryHash, ownerVerified: true },
                        key
                    );
                }
            };
            const version = versions.get(VERSION_KEY);
            version.onsuccess = () => {
                if (version.result === this.menuVersion) {
                    write();
                } else if (version.result === this.previousVersion) {
                    const rows = store.count();
                    const stamps = versions.count();
                    stamps.onsuccess = () => {
                        if (rows.result) {
                            store.clear();
                        }
                        if (stamps.result > Number(version.result !== undefined)) {
                            versions.clear();
                        }
                        versions.put(this.menuVersion, VERSION_KEY);
                        write();
                    };
                }
            };
        });
    }
}

function useExistingCache(name, table, mode, work) {
    return useExistingCacheTables(name, [table], mode, (tx) =>
        work(tx.objectStore(VERSION_TABLE), tx.objectStore(table))
    );
}

function useExistingCacheTables(name, tables, mode, work) {
    if (!browser.indexedDB) {
        return Promise.resolve(undefined);
    }
    const open = () => openExistingCacheTables(name, tables, mode, work);
    if (name === MENU_DB && browser.indexedDB.databases) {
        return browser.indexedDB.databases().then((databases) => {
            if (databases.some((database) => database.name === name)) {
                return open();
            }
        }, open);
    }
    return name === "rpc" ? withCacheDBLock(name, "shared", open) : open();
}

function openExistingCacheTables(name, tables, mode, work) {
    return new Promise((resolve) => {
        // Aborting the initial upgrade can strand concurrent opens in Chromium.
        const open = browser.indexedDB.open(name);
        open.onerror = open.onblocked = () => resolve(undefined);
        open.onsuccess = () => {
            const db = open.result;
            try {
                const stores = [...new Set([VERSION_TABLE, ...tables])];
                if (!stores.every((table) => db.objectStoreNames.contains(table))) {
                    resolve(undefined);
                    return;
                }
                const tx = db.transaction(stores, mode);
                const result = work(tx);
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
                    const menu = store.getKey(key);
                    menu.onsuccess = () => {
                        if (menu.result !== undefined) {
                            store.delete(key);
                        }
                    };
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
        if (
            active &&
            sameIdentity(active, identity) &&
            !(await isOfflineShellRetired(active.epoch)) &&
            local()
        ) {
            interestedOwner = active;
        } else {
            active = null;
        }
    } catch {
        active = null;
    }
    return {
        active,
        canLoadOrdinaryMenus() {
            return Boolean(
                online &&
                    onlineBoot &&
                    local() &&
                    getOfflineBootEpoch() === null &&
                    !journal &&
                    !journalOpened &&
                    !owner &&
                    !interestedOwner &&
                    (journalAccessDenied || !supportsOfflineJournal())
            );
        },
        async run(expected, work) {
            if (!local() || !expected || !journal) {
                return null;
            }
            try {
                if (!(await isOfflineShellRetired(expected.epoch))) {
                    const value = await journal.withOwner(
                        expected,
                        () => local() && work(),
                        registryHash
                    );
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

function readBootRPCEntries(references, version, token) {
    const tables = references.map(({ table }) => table);
    return useExistingCacheTables("rpc", tables, "readonly", (tx) => {
        let entries;
        const versions = tx.objectStore(VERSION_TABLE);
        const cachedVersion = versions.get(VERSION_KEY);
        const purged = versions.get(RPC_ACCESS_STAMP);
        purged.onsuccess = () => {
            if (cachedVersion.result === version && isRPCDiskCurrent("rpc", token, purged.result)) {
                entries = references.map(({ table, key }) => tx.objectStore(table).get(key));
            }
        };
        return () => entries?.map((entry) => entry.result);
    });
}

export function readRPCBootRows(references, registryHash, readKey) {
    return readRPCDiskEntries(references, registryHash, readKey, 0, true);
}

export async function readRPCDiskEntries(
    references,
    registryHash,
    readKey,
    notBefore = 0,
    includeRows = false
) {
    const active = await getActiveOwner();
    const token = getRPCReadToken("rpc");
    if (!active || registryHash !== session.registry_hash || !readKey || token === undefined) {
        return;
    }
    const codec = new Crypto(readKey);
    const version = registryHash + CRYPTO_ALGO;
    try {
        const writes = await Promise.all(references.map(({ committed }) => committed?.()));
        const bootBatch =
            getOfflineBootEpoch() !== null &&
            references.length > 1 &&
            references.every(({ committed }) => !committed);
        const entries = await withRPCDiskAccess("rpc", async () => {
            if (bootBatch) {
                return readBootRPCEntries(references, version, token);
            }
            const purged = await readExistingCache("rpc", VERSION_TABLE, RPC_ACCESS_STAMP, version);
            if (isRPCDiskCurrent("rpc", token, purged)) {
                return Promise.all(
                    references.map(({ table, key }) =>
                        readExistingCache("rpc", table, key, version)
                    )
                );
            }
        });
        const values = await Promise.all(
            entries?.map(async (entry, index) => {
                if (
                    entry?.expires >= Date.now() &&
                    entry.timestamp >= Math.max(notBefore, writes[index] ?? 0)
                ) {
                    const data = await codec.decrypt(entry.data);
                    if (includeRows && data !== undefined) {
                        const { timestamp, savedAt, expires } = entry;
                        return { ...references[index], data, timestamp, savedAt, expires };
                    }
                    return data;
                }
            }) ?? []
        );
        if (
            entries &&
            values.every((value) => value !== undefined) &&
            (await isOwnerActive(active)) &&
            getRPCReadToken("rpc") === token
        ) {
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
    return withOfflineOwner(
        active,
        async () => (await readOfflineMenuCache(debug, active)).menus ?? null
    );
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
        const ready =
            owner && scope && generation && (await journal.getBootReadiness(scope, owner.epoch));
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

function hasBootAssetOrigin(url) {
    return (
        url.origin === browser.location.origin &&
        /^https?:$/.test(url.protocol) &&
        !url.username &&
        !url.password
    );
}

function isBootAssetPath(path) {
    return (
        !/^\/(?:crm\/offline|mail\/(?:store|message|thread))(?:\/|$)/.test(path) &&
        !/^\/web\/(?:action|binary|content|dataset|image|session)(?:\/|$)/.test(path) &&
        !/^\/web\/webclient\/(?:load_menus|translations)(?:\/|$)/.test(path) &&
        !/\.assets_[\w]*lazy\b|\/views\/forecast_(?:graph|pivot)\//.test(path)
    );
}

export function getOfflineBootAssetURL(value) {
    try {
        const url = new URL(value, browser.location.href);
        const path = decodeURIComponent(url.pathname);
        url.hash = "";
        return hasBootAssetOrigin(url) &&
            !url.searchParams.has("access_token") &&
            isBootAssetPath(path)
            ? url.href
            : null;
    } catch {
        return null;
    }
}

function isGeneration(value) {
    return (
        typeof value === "string" &&
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(value)
    );
}

function isOrderedPrecacheInventory(resources) {
    return (
        Array.isArray(resources) &&
        resources.length > 0 &&
        resources.every(
            (url, i) =>
                typeof url === "string" &&
                getOfflineBootAssetURL(url) === url &&
                (!i || resources[i - 1] < url)
        )
    );
}

function validPrecacheAck({ generation, previousGeneration, registryHash, resources }, urls) {
    return (
        registryHash === session.registry_hash &&
        isGeneration(generation) &&
        (previousGeneration === null || isGeneration(previousGeneration)) &&
        isOrderedPrecacheInventory(resources) &&
        urls.every((url) => resources.includes(url))
    );
}

async function getPrecacheWorker(workers, scope) {
    if (workers.controller) {
        return workers.controller;
    }
    const registration = await workers.ready;
    return registration && new URL(registration.scope).pathname.replace(/\/$/, "") === scope
        ? registration.active
        : null;
}

function requestPrecache(workers, { scope, active, urls, assets, requestId, generation }) {
    const { epoch, uid } = active;
    const { port1, port2 } = new MessageChannel();
    const stop = new AbortController();
    const options = { signal: stop.signal };
    const precache = { cancel: () => stop.abort() };
    precache.result = new Promise((resolve) => {
        stop.signal.addEventListener("abort", () => {
            port1.close();
            port2.close();
            resolve(null);
        });
        window.addEventListener("pagehide", precache.cancel, options);
        port1.onmessageerror = precache.cancel;
        port1.onmessage = ({ data }) => {
            if (
                data?.type === "offline_precache_ack" &&
                data.epoch === epoch &&
                data.requestId === requestId
            ) {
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
        getPrecacheWorker(workers, scope)
            .then((worker) => {
                const script = WORKER_SCRIPTS.find(([path]) => path === scope)?.[1];
                if (
                    !worker ||
                    worker.state === "redundant" ||
                    stop.signal.aborted ||
                    (generation !== undefined &&
                        worker.scriptURL !== browser.location.origin + script)
                ) {
                    precache.cancel();
                    return;
                }
                workers.addEventListener(
                    "controllerchange",
                    () => {
                        if (workers.controller !== worker) {
                            precache.cancel();
                        }
                    },
                    options
                );
                worker.addEventListener?.(
                    "statechange",
                    () => {
                        if (worker.state === "redundant") {
                            precache.cancel();
                        }
                    },
                    options
                );
                if (generation !== undefined) {
                    worker.postMessage(
                        { type: "offline_precache", epoch, requestId, generation, assets },
                        [port2]
                    );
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
                        worker.postMessage({
                            type: "offline_precache_settled",
                            epoch,
                            requestId,
                            generation,
                        });
                    } catch {
                        return false;
                    }
                    return true;
                };
            })
            .catch(precache.cancel);
    });
    return precache;
}

export async function precacheOfflineShell({
    scope = getOfflineWorkerScope(),
    urls = [],
    assets,
} = {}) {
    const workers = serviceWorkers();
    const active = await getActiveOwner();
    if (!workers || !active || !SCOPES.includes(scope)) {
        return null;
    }
    const bootEpoch = getOfflineBootEpoch();
    const generation = bootEpoch === null ? undefined : getOfflineBootGeneration();
    if (bootEpoch !== null) {
        if (
            bootEpoch !== active.epoch ||
            !isGeneration(generation) ||
            scope !== getOfflineWorkerScope()
        ) {
            return null;
        }
        assets = [];
    }
    const resources = assets?.map(({ url }) => url) ?? urls;
    const normalized = resources.map(getOfflineBootAssetURL);
    if (assets && normalized.some((url, i) => !url || url !== resources[i])) {
        return null;
    }
    const precache = requestPrecache(workers, {
        scope,
        active,
        urls: [...new Set(normalized.filter(Boolean))],
        assets,
        generation,
        requestId: randomUUID(),
    });
    const superseded = precaches.get(scope);
    superseded?.cancel();
    precaches.set(scope, precache);
    if (superseded?.ack && !superseded.publishing) {
        superseded.release?.(superseded.ack.generation);
    }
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
    if (!workers || !active || active.epoch !== epoch) {
        return null;
    }
    const bootEpoch = getOfflineBootEpoch();
    if (
        !scope ||
        scope !== getOfflineWorkerScope() ||
        (bootEpoch !== null && (bootEpoch !== epoch || getOfflineBootGeneration() !== generation))
    ) {
        return null;
    }
    if (
        !isGeneration(generation) ||
        registryHash !== session.registry_hash ||
        !Array.isArray(resources)
    ) {
        return null;
    }
    try {
        const journal = await getOfflineJournal();
        const matches = (record) =>
            record?.generation === generation &&
            record.registryHash === registryHash &&
            JSON.stringify(record.resources) === JSON.stringify(resources);
        if (matches(await journal.getBootReadiness(scope, epoch))) {
            const { result } = requestPrecache(workers, {
                scope,
                active,
                urls: assets.map(({ url }) => url),
                assets,
                generation,
                requestId: randomUUID(),
            });
            if (
                matches(await result) &&
                matches(await journal.getBootReadiness(scope, epoch)) &&
                (await isOwnerActive(active))
            ) {
                return Object.freeze({
                    scope,
                    epoch,
                    generation,
                    registryHash,
                    resources: Object.freeze([...resources]),
                });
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
    return Boolean(
        active?.epoch === epoch &&
            generation &&
            (await journal.getBootReadiness(scope, epoch))?.generation === generation &&
            (await webBootInputsPresent(active, scope)) &&
            (await journal.getBootReadiness(scope, epoch))?.generation === generation &&
            (await isOwnerActive(active))
    );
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
        if (
            !(await webBootInputsPresent(active, scope)) ||
            !isCurrent() ||
            (save && !(await save()))
        ) {
            return false;
        }
        const journal = await getOfflineJournal();
        const current = () => precaches.get(scope) === precache && isCurrent();
        if (!(await isOwnerActive(active)) || !current()) {
            return false;
        }
        const { generation, registryHash, resources, previousGeneration } = ack;
        return await journal.setBootReady(
            active,
            scope,
            { generation, registryHash, resources },
            previousGeneration,
            current
        );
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
