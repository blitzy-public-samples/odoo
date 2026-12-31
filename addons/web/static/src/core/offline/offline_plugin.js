import {
    markRaw,
    onWillDestroy,
    Plugin,
    signal,
    status,
    useEnv,
    useListener,
    usePlugin,
} from "@odoo/owl";
import { AutoComplete } from "@web/core/autocomplete/autocomplete";
import { browser, location } from "@web/core/browser/browser";
import { Crypto, CRYPTO_ALGO } from "@web/core/crypto";
import { DebugModePlugin } from "@web/core/debug_mode_plugin";
import { WarningDialog } from "@web/core/errors/error_dialogs";
import { NonSecureContextError } from "@web/core/errors/non_secure_context_error";
import { _t } from "@web/core/l10n/translation";
import { normalize } from "@web/core/l10n/utils";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import {
    CacheIndexedDB,
    isRetiredRPCRead,
    observeRPCCacheCallbackCopy,
    withCacheDBLock,
} from "@web/core/network/rpc_cache";
import { NotificationPlugin } from "@web/core/notifications/notification_plugin";
import { randomUUID } from "@web/core/offline/offline_journal";
import {
    bindOfflineChoiceOwner,
    checkBoundOfflineOwner,
    checkOfflineScope,
    createKeyedRequest,
    endOfflineOwner,
    getActiveOwner,
    getBoundOfflineOwner,
    getOfflineBootEpoch,
    getOfflineJournal,
    getReadKey,
    getSessionChoiceIdentity,
    hasKeyedReply,
    hasOfflineChoiceOwner,
    hasTrustedOfflineBinding,
    isBoundOfflineChoiceOwner,
    isKeyedRequest,
    isOwnerActive,
    offlineBusyKey,
    offlineHandlers,
    postKeyedSignal,
    registerKeyedListener,
    registerOnlineOwner,
    registerPurge,
    scheduleStandaloneOwnerBinding,
    withBoundOfflineOwner,
} from "@web/core/offline/offline_scope";
import { ORM } from "@web/core/orm_plugin";
import { registry } from "@web/core/registry";
import { services } from "@web/core/services";
import { Mutex } from "@web/core/utils/concurrency";
import { useService } from "@web/core/utils/hooks";
import { shallowEqual } from "@web/core/utils/objects";
import { patch } from "@web/core/utils/patch";
import { user, userBus } from "@web/core/user";
import { escapeRegExp, hashCode } from "@web/core/utils/strings";
import { session } from "@web/session";

const IS_READY = Symbol("ready");
const MANY2X_SEARCH_LIMIT = 8;
const OFFLINE_DB = "offline";
const SENDER_LOCK = "offline-keyed-send";
const SESSION_EXPIRED = "odoo.http.session.SessionExpiredException";
const CHECK_IDENTITY = "odoo.http.session.CheckIdentityException";
const keyedRevalidationRequests = new WeakSet();

export function markKeyedRevalidationRequest(params) {
    keyedRevalidationRequests.add(params);
    return params;
}

function fitKeyedEnvelope(value, { owner, v }) {
    const { expect, intake } = value;
    const uuid = "00000000-0000-4000-8000-000000000000";
    // The watermark and registry hash can change before replay; a hash character can occupy six JSON bytes.
    const envelope = {
        v,
        op: uuid,
        owner: `${owner.db}:${owner.uid}`,
        journal: uuid,
        seq: 2147483647,
        settled: 2147483646,
        time: 253402300799999,
        resend: false,
        intake,
        ready: "\0".repeat(128),
        ...(expect && { expect }),
        trace: { trace_id: "1".repeat(32), span_id: "1".repeat(16) },
    };
    const encoder = new TextEncoder();
    const size = (data) => encoder.encode(JSON.stringify(data)).length;
    if (size(envelope) <= 4096) {
        return true;
    }
    if (!expect) {
        return false;
    }
    envelope.expect = { ...expect };
    const comparisons = Object.entries(expect)
        .filter(([field, snapshot]) => field.startsWith("partner_") && typeof snapshot === "string")
        .map(([field, snapshot]) => [field, size({ [field]: snapshot })])
        .sort((left, right) => right[1] - left[1]);
    for (const [field] of comparisons) {
        delete envelope.expect[field];
        if (size(envelope) <= 4096) {
            value.expect = envelope.expect;
            return true;
        }
    }
    for (const [field, marker] of Object.entries(envelope.expect)) {
        if (typeof marker === "string") {
            envelope.expect[field] = "";
        }
    }
    value.expect = envelope.expect;
    return size(envelope) <= 4096;
}

function monotonicTime() {
    return browser.performance.timeOrigin + browser.performance.now();
}

function ownerNamespace({ db, uid }) {
    return JSON.stringify([db, uid]);
}

function readEpochRange({ epoch }) {
    return IDBKeyRange.bound([epoch], [epoch, []], false, true);
}

function scopedReadTables(namespace) {
    const scope = namespace ? `:${namespace}:` : ":";
    return [
        OfflinePlugin.VISITED_UI_TABLE_NAME,
        OfflinePlugin.VISITED_UI_TABLE_NAME_DEBUG,
        OfflinePlugin.MANY2X_TABLE_PREFIX,
    ].map((prefix) => new RegExp(`^${escapeRegExp(prefix + scope)}`));
}

function clearScopedReadRows(db, owner, choicesOnly = false) {
    const range = readEpochRange(owner);
    const stable = scopedReadTables(ownerNamespace(owner));
    const previous = scopedReadTables(JSON.stringify([owner.db, owner.uid, owner.epoch]));
    const matches = (tables, table) =>
        (choicesOnly ? tables.slice(2) : tables).some((pattern) => pattern.test(table));
    const tables = [...db.objectStoreNames].filter(
        (table) => matches(stable, table) || matches(previous, table)
    );
    if (!tables.length) {
        return;
    }
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(tables, "readwrite", { durability: "relaxed" });
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
        for (const table of tables) {
            const store = transaction.objectStore(table);
            const scoped = matches(stable, table);
            const request = store.openKeyCursor(scoped ? range : undefined);
            request.onsuccess = () => {
                if (request.result) {
                    if (scoped) {
                        store.delete(range);
                    } else {
                        store.clear();
                    }
                }
            };
        }
    });
}

async function purgeScopedReadRows(owner) {
    const { indexedDB } = browser;
    if (!indexedDB) {
        return;
    }
    await withCacheDBLock(OFFLINE_DB, "shared", async () => {
        const databases = await indexedDB.databases?.().catch(() => null);
        if (databases && !databases.some(({ name }) => name === OFFLINE_DB)) {
            return;
        }
        const db = await new Promise((resolve) => {
            const request = indexedDB.open(OFFLINE_DB);
            request.onerror = () => resolve(null);
            request.onsuccess = () => resolve(request.result);
        });
        if (db) {
            try {
                await clearScopedReadRows(db, owner);
            } finally {
                db.close();
            }
        }
    });
}

function choiceLabel(displayName) {
    return typeof displayName === "string" ? displayName.split("\n")[0] : displayName;
}

function addSearchVisit(visits, search) {
    const updated = { ...visits };
    const previous = updated[search.key];
    delete updated[search.key]; // delete and re-add to mark it as "last visited"
    updated[search.key] = {
        count: (previous?.count || 0) + 1,
        search: previous?.search || search, // keep original search (no "Custom Filter")
    };
    return updated;
}

function excludesLegacyModel(row, models) {
    if (!models.size || typeof row !== "string") {
        return false;
    }
    // Legacy keys are opaque; only the top-level model may be decoded here.
    const modelValue = /\s*:\s*("[^"\\]*(?:\\.[^"\\]*)*")/sy;
    let depth = 0;
    let atKey = false;
    for (const { 0: token, index } of row.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"|[[\]{},]/gs)) {
        if (token === "{" || token === "[") {
            atKey = depth++ === 0 && token === "{";
        } else if (token === "}" || token === "]") {
            depth--;
        } else if (depth === 1) {
            if (
                atKey &&
                (token === '"model"' || (token.includes("\\") && JSON.parse(token) === "model"))
            ) {
                modelValue.lastIndex = index + token.length;
                const match = modelValue.exec(row);
                if (match && models.has(JSON.parse(match[1]))) {
                    return true;
                }
            }
            atKey = token === ",";
        }
    }
    return false;
}

export class OfflineUnavailableError extends Error {}

const notifiedRefusals = new WeakSet();

registry.category("error_handlers").add(
    "offlineUnavailableErrorHandler",
    (env, error, originalError) => {
        if (originalError instanceof OfflineUnavailableError) {
            if (!notifiedRefusals.has(originalError)) {
                useService("dialog").add(WarningDialog, { message: originalError.message });
            }
            error.event?.preventDefault();
            return true;
        }
    },
    { sequence: 98 }
);

class FakeIndexedDB {
    // used in non secure context to disable the offline features as data can't be encrypted
    invalidate() {}
    read() {
        return Promise.resolve({});
    }
    write() {}
    delete() {}
    getAllKeys() {
        return Promise.resolve([]);
    }
    getAllEntries() {
        return Promise.resolve([]);
    }
}

export function installMany2XChoiceLifetime(Many2XAutocomplete) {
    const scopedSources = new WeakMap();
    const preparations = new WeakMap();

    patch(Many2XAutocomplete.prototype, {
        setup() {
            super.setup();
            this.savedChoices = this.offlinePlugin.useMany2XChoiceLifetime(this);
        },
        get optionsSource() {
            const definition = super.optionsSource;
            if (this.savedChoices) {
                scopedSources.set(definition.options, new WeakMap());
            }
            return definition;
        },
        memoizedSearch(name) {
            const previousSearch = this.previousSearch;
            const result = super.memoizedSearch(...arguments);
            return this.savedChoices?.checkMemoReuse(previousSearch, result, name) ?? result;
        },
        suggest(request, lock) {
            if (!this.savedChoices) {
                return super.suggest(request, lock);
            }
            let prepare;
            return super
                .suggest(request, (search) =>
                    lock(search).then((records) => {
                        prepare = this.savedChoices.prepareOptions(records);
                        return records;
                    })
                )
                .then((options) => {
                    if (prepare) {
                        preparations.set(options, prepare);
                    }
                    return options;
                });
        },
    });

    patch(AutoComplete.prototype, {
        makeSource(definition) {
            const source = super.makeSource(definition);
            const instances = scopedSources.get(definition.options);
            if (instances) {
                const publication = {};
                instances.set(this, publication);
                let displayed = source.options;
                Object.defineProperty(source, "options", {
                    configurable: true,
                    enumerable: true,
                    get: () => displayed,
                    set: (options) => {
                        const { prepare } = publication;
                        publication.prepare = undefined;
                        displayed = prepare?.(this, source, options) === false ? [] : options;
                    },
                });
            }
            return source;
        },
        loadOptions(load, request) {
            const publication = scopedSources.get(load)?.get(this);
            const result = super.loadOptions(load, request);
            if (!publication || !(result instanceof Promise)) {
                return result;
            }
            return result.then((options) => {
                publication.prepare = preparations.get(options);
                return options;
            });
        },
    });
}

export class OfflinePlugin extends Plugin {
    static VISITED_UI_TABLE_NAME = "visited-ui-items";
    static VISITED_UI_TABLE_NAME_DEBUG = "visited-ui-items-debug";
    static ORM_SYNC_TABLE_NAME = "orm-to-sync";
    static MANY2X_TABLE_PREFIX = "many2x_";

    static SELECTORS_TO_DISABLE = [
        "button:not([data-available-offline], [disabled], .o_offline_journal_reload .o_notification_buttons button)",
    ];

    debugMode = usePlugin(DebugModePlugin);
    env = useEnv();
    notification = usePlugin(NotificationPlugin);
    orm = usePlugin(ORM);

    _idb = window.isSecureContext
        ? markRaw(new CacheIndexedDB(OFFLINE_DB, session.registry_hash + CRYPTO_ALGO))
        : new FakeIndexedDB();
    _crypto =
        window.isSecureContext &&
        session.browser_cache_secret &&
        new Crypto(session.browser_cache_secret);
    _visitedUITable() {
        return this.debugMode.isActive()
            ? OfflinePlugin.VISITED_UI_TABLE_NAME_DEBUG
            : OfflinePlugin.VISITED_UI_TABLE_NAME;
    }
    _ownerBackedReads = hasOfflineChoiceOwner();
    _readGeneration = 0;
    _choiceRequests = new WeakMap();
    _choiceResults = new WeakMap();
    _savedMany2XSearchResults = new WeakMap();
    _savedMany2XLifetime = null;
    _nameSearchReply;
    _visitedTable = signal(null);
    _keyedHandlers = new Map();
    _keyedConfigs = new Map();
    _keyedWaiters = new Map();
    _keyedRequests = new WeakMap();
    _keyedIntakes = 0;
    _legacyExcludedModels = new Set();
    _senderRunning = false;
    _senderRequested = false;
    _keyedFlight = null;
    _lastRPCId = -1;
    _ordinaryRPCStarts = new WeakMap();
    _lastOrdinarySuccess = null;
    _peerKeyedRead = null;
    _peerKeyedWatches = new Map();
    _keyedStorageRecovery = null;
    _destroyed = false;
    keyedRevision = signal(0);
    keyedSending = signal(null);
    keyedStorageUnavailable = signal(false);

    _timeout = null; // used to repeatedly ping the server when offline
    _observer = null; // used to detect DOM mutations and disable the UI when offline

    /** whether the connection to the server is currently lost */
    isOffline = signal(false);

    /** whether scheduled ORM calls are currently being synced */
    syncingORM = signal(false);

    /** orm calls that need to be synced once we go back online */
    _ormToSync = signal.Object({});

    _visited = signal.Object({ [IS_READY]: null });
    _visitedSearches = new Map();
    _visitedMarkerWrites = new Mutex();
    _visitedWrites = new Mutex();
    _scopedCacheAccess = new Mutex();

    setup() {
        this._keyedHandlers = new Map(offlineHandlers.getEntries());
        for (const handler of this._keyedHandlers.values()) {
            for (const model of handler.legacyExcludedModels || []) {
                this._legacyExcludedModels.add(model);
            }
        }
        if (this._legacyExcludedModels.size) {
            this._guardStockFormSaves();
        }
        const unregisterPurge = registerPurge(
            (owner, reason) => {
                if (reason === "versionchange") {
                    this._resetVisited();
                    this._stopKeyed();
                    this.notification.add(
                        _t("Offline storage changed. Reload this page to resume sending changes."),
                        {
                            sticky: true,
                            className: "o_offline_journal_reload",
                            buttons: [
                                {
                                    name: _t("Reload"),
                                    primary: true,
                                    onClick: () => location.reload(),
                                },
                            ],
                        }
                    );
                    return;
                }
                if (owner.db === session.db && owner.uid === user.userId) {
                    this._resetVisited();
                    this._stopKeyed();
                }
                return this._clearEndedBusyFlag(owner, reason);
            },
            { onUnboundVersionChange: true }
        );
        useListener(userBus, "ACTIVE_COMPANIES_CHANGED", () => {
            this._resetVisited();
            if (this.isOffline()) {
                this._visited()[IS_READY] = this._populateVisited();
            } else {
                queueMicrotask(() => this._revalidateConfigured({ startedOnly: true }));
            }
        });
        // Use "offline" and "online" events for instant detection of connection lost/restored.
        useListener(browser, "offline", () => {
            if (!this.isOffline()) {
                this.checkConnection();
            }
        });
        useListener(browser, "online", () => {
            if (this.isOffline()) {
                this.checkConnection();
            }
        });

        // Use RPC:RESPONSE to validate the current offline status, which is more accurate than
        // the "offline"/"online" events (e.g. server is down).
        if (this._keyedHandlers.size) {
            const unregister = registerKeyedListener((owner, kind, token, startedAt) => {
                this._onKeyedSignal(owner, kind, token, startedAt);
            });
            onWillDestroy(unregister);
            useListener(rpcBus, "RPC:REQUEST", ({ detail }) => {
                this._lastRPCId = Math.max(this._lastRPCId, detail.data.id);
                const xhr = detail.settings?.xhr;
                const attempt = this._keyedRequests.get(xhr);
                if (attempt) {
                    attempt.rpcId = detail.data.id;
                    attempt.token = randomUUID();
                    attempt.startedAt = monotonicTime();
                    this._watchKeyedFlight(attempt);
                } else if (!isKeyedRequest(xhr)) {
                    const owner = getBoundOfflineOwner();
                    if (owner) {
                        this._ordinaryRPCStarts.set(detail.data, {
                            owner,
                            startedAt: monotonicTime(),
                            url: detail.url,
                        });
                    }
                }
            });
        }
        useListener(rpcBus, "RPC:REQUEST", ({ detail }) => this._captureChoiceRequest(detail));
        useListener(rpcBus, "RPC:RESPONSE", ({ detail }) => {
            const xhr = detail.settings?.xhr;
            if (isKeyedRequest(xhr)) {
                const attempt = this._keyedRequests.get(xhr);
                if (attempt && attempt.rpcId !== undefined && attempt.rpcId === detail.data?.id) {
                    void this._receiveKeyed(attempt, detail);
                }
                return;
            }
            if (isRetiredRPCRead(detail)) {
                return;
            }
            this._associateChoiceResult(detail);
            const missingReadinessRoute =
                xhr?.status === 404 &&
                [...this._keyedConfigs.values()].some(
                    ({ readinessRoute }) => readinessRoute && readinessRoute === detail.error?.url
                );
            if (!missingReadinessRoute) {
                this.setOffline(detail.error instanceof ConnectionLostError);
            }
            if (!detail.error) {
                this._wakeOnSuccessfulRPC(detail.data);
            }
        });

        // When the "CLEAR-CACHES" event is triggered, the rpc cache is wiped out, so we must also
        // clear the information about elements that are available offline, as they aren't anymore.
        useListener(rpcBus, "CLEAR-CACHES", ({ detail }) => {
            const owner = detail === "/web/action/load" ? getBoundOfflineOwner() : null;
            const many2xPrefix = OfflinePlugin.MANY2X_TABLE_PREFIX;
            this._idb.invalidate([
                OfflinePlugin.VISITED_UI_TABLE_NAME,
                OfflinePlugin.VISITED_UI_TABLE_NAME_DEBUG,
                new RegExp(`^${many2xPrefix}${owner ? "(?!:)" : ""}`),
                ...scopedReadTables().slice(0, 2),
            ]);
            if (owner) {
                this._runReadCache((db) => clearScopedReadRows(db, owner, true));
            }
            this.retireSavedReadState();
        });

        this._updateScheduledORMList().then(async () => {
            if (!this._destroyed && !this.isOffline()) {
                // wait a bit for the webclient to be started before synchronizing
                await new Promise((r) => browser.setTimeout(r, 3000));
                if (this._destroyed) {
                    return;
                }
                this._syncORM();
            }
        });

        onWillDestroy(() => {
            this._destroyed = true;
            this._releaseIdleMany2XWrites();
            this._retireSavedMany2XSearches();
            unregisterPurge();
            this._stopKeyed();
            this._cleanup();
        });
    }

    /**
     * Sets the offline status.
     *
     * If we're going offline, we must get the information about actions, views, records that
     * are available offline before toggling the status, such that the rest of the UI can
     * synchronously access the information when rendering offline. As reading from indexeddb
     * is async, we read everything once, and store it in an plain object. We also ensure that
     * buttons and inputs in the UI that haven't been tagged as "available-offline" are
     * disabled while being offline. Finally, we repeatedly try to ping the server to detect if
     * connection is back.
     *
     * If we're going online, we re-enable the UI and update the offline status.
     *
     * @param {boolean} offline
     */
    setOffline(offline) {
        if (offline === this.isOffline()) {
            return;
        }
        this.isOffline.set(offline);
        if (offline) {
            // Disable everything in the UI that isn't marked as available offline.
            this._offlineUI();
            // Create an observer instance linked to the callback function to keep disabling
            // elements that would appear in the DOM while being offline.
            this._observer = new MutationObserver(() => {
                if (this.isOffline()) {
                    this._offlineUI();
                }
            });
            this._observer.observe(document.body, {
                childList: true, // listen for direct children being added/removed
                subtree: true, // also observe descendants (not just direct children)
                attributeFilter: ["data-available-offline"], // listen for specific attribute change
            });

            // Repeatedly check if connection is back.
            this._startConnectionChecks();

            // Retrieve the information about visited items from indexeddb.
            this._visited()[IS_READY] = this._populateVisited();
        } else {
            this._retireSavedMany2XSearches();
            this._visited()[IS_READY] = null;
            this._syncORM();
            this._cleanup();
            if (!this._keyedFlight?.received) {
                this._supersedeKeyedFlight();
            }
            this._revalidateConfigured();
        }
    }

    _startConnectionChecks() {
        if (this._timeout !== null || !this.isOffline() || this._destroyed) {
            return;
        }
        let delay = 2000;
        const tick = async () => {
            const timer = this._timeout;
            if (!this.isOffline()) {
                this._timeout = null;
                return;
            }
            await this.checkConnection();
            if (timer === this._timeout && this.isOffline()) {
                // exponential backoff, with some jitter
                delay = delay * 1.5 + 500 * Math.random();
                this._timeout = browser.setTimeout(tick, delay);
            }
        };
        this._timeout = browser.setTimeout(tick, delay);
    }

    /**
     * Pings the server to check if it is reachable.
     */
    async checkConnection() {
        try {
            await rpc("/web/webclient/version_info", {});
        } catch {
            // just catch the error, the offline status will be updated with RPC:RESPONSE
        }
    }

    // Expose the promise to allow tests to wait for it
    getVisitedStatus() {
        return this._visited()[IS_READY];
    }
    /**
     * Returns search queries that are available offline, their facets and the number of times they
     * have been accessed, given an action id and a view type.
     *
     * @param {number} actionId
     * @param {"kanban"|"list"}
     * @returns Promise<Object[]>
     */
    async getAvailableSearches(actionId, viewType) {
        if (!actionId || !this.isOffline()) {
            return [];
        }
        const visited = this._visited();
        const searchReads = this._visitedSearches;
        if (!visited[actionId]?.views[viewType]) {
            await Promise.all([visited[IS_READY], this._visitedWrites.getUnlockedDef()]);
        }
        const scope = this._visitedTable();
        if (
            !this.isOffline() ||
            !scope ||
            !visited[actionId]?.views[viewType] ||
            !this._matchesReadScope(scope) ||
            searchReads !== this._visitedSearches
        ) {
            return [];
        }
        const key = this._generateKey(actionId, viewType, undefined, scope.owner);
        const searchKey = JSON.stringify([scope.table, key]);
        if (!scope.sessionOnly && !searchReads.has(searchKey)) {
            await this._visitedWrites.getUnlockedDef();
            if (!searchReads.has(searchKey)) {
                searchReads.set(
                    searchKey,
                    this._readScoped(scope, () => this._readVisit(scope.table, key))
                );
            }
        }
        const searches = await searchReads.get(searchKey);
        const isCurrent = scope.sessionOnly
            ? this._matchesReadScope(scope)
            : await this._isReadScopeCurrent(scope);
        if (!isCurrent || !this.isOffline() || searchReads !== this._visitedSearches) {
            return [];
        }
        return Object.values(searches || {})
            .reverse() // last visited first
            .sort(({ count: c1 }, { count: c2 }) => c2 - c1)
            .map(({ search }) => search);
    }

    async withBootVisit({ owner, companies, actionId, viewType, resId, isCurrent }, load) {
        const scope = { owner, generation: this._readGeneration, table: this._readTable(owner) };
        const visit = { scope, companies, actionId, viewType, resId, isCurrent };
        this._bootVisit = visit;
        try {
            return await load();
        } finally {
            if (this._bootVisit === visit) {
                this._bootVisit = undefined;
            }
        }
    }

    _getBootVisit(actionId) {
        const visit = this._bootVisit;
        if (
            !visit ||
            visit.actionId !== actionId ||
            !visit.isCurrent() ||
            !this._matchesReadScope(visit.scope)
        ) {
            return;
        }
        const companies = user.context.allowed_company_ids ?? [];
        if (
            visit.companies.length === companies.length &&
            visit.companies.every((id, index) => id === companies[index])
        ) {
            return visit;
        }
    }

    /**
     * Returns a boolean indicating whether the requested element is available offline, i.e.
     * if it has been visited online and stored in cache.
     *
     * @param {number} actionId
     * @param {"kanban"|"list"|"form"} [viewType]
     * @param {number} [resId]
     * @returns boolean
     */
    isAvailableOffline(actionId, viewType, resId) {
        if (!this.isOffline()) {
            return false;
        }
        const bootVisit = this._getBootVisit(actionId);
        if (bootVisit?.viewType === "form" && viewType === "form" && resId === bootVisit.resId) {
            return true;
        }
        if (bootVisit && !bootVisit.resId && (viewType === "list" || viewType === "kanban")) {
            return viewType === bootVisit.viewType;
        }
        const scope = this._visitedTable();
        if (!scope || !this._matchesReadScope(scope)) {
            return false;
        }
        const action = this._visited()[actionId];
        if (!viewType) {
            return !!action;
        }
        const view = action?.views[viewType];
        if (viewType !== "form") {
            return !!view;
        }
        return view?.has(resId);
    }

    /**
     * Mark an action, view type and optionally record as available offline.
     *
     * @param {number} actionId
     * @param {"kanban"|"list"|"form"|"kanban_quick_create"|"list_quick_create"} viewType
     * @param {Object} params
     * @param {number} [params.resId] the record id, when viewType is "form"
     * @param {Object} [params.search] the current search view state
     */
    async setAvailableOffline(actionId, viewType, { resId, search }) {
        if (this.isOffline()) {
            return;
        }
        const isMarker = ["form", "kanban_quick_create", "list_quick_create"].includes(viewType);
        const writes = isMarker ? this._visitedMarkerWrites : this._visitedWrites;
        const searchReads = this._visitedSearches;
        const available = !isMarker && this._ownerBackedReads ? Promise.withResolvers() : null;
        let latest;
        const recordVisit = (scope) => {
            if (!scope || !this._matchesReadScope(scope)) {
                return;
            }
            if (!isMarker) {
                const key = this._generateKey(actionId, viewType, resId, scope.owner);
                const searchKey = JSON.stringify([scope.table, key]);
                const previous = searchReads.get(searchKey);
                latest =
                    previous || scope.sessionOnly
                        ? Promise.resolve(previous).then((visits) => addSearchVisit(visits, search))
                        : available.promise;
                searchReads.set(searchKey, latest);
            }
            this._recordVisited(scope, this._visited(), [{ action: actionId, viewType, resId }]);
            return scope;
        };
        if (!this._ownerBackedReads) {
            const owner = browser.isSecureContext && getSessionChoiceIdentity();
            if (owner) {
                recordVisit({
                    owner,
                    generation: this._readGeneration,
                    table: this._readTable(owner),
                    sessionOnly: true,
                });
            }
            return;
        }
        const saving = writes.exec(async () => {
            const scope = await pendingScope;
            if (!scope || !this._matchesReadScope(scope)) {
                return;
            }
            const key = this._generateKey(actionId, viewType, resId, scope.owner);
            if (isMarker) {
                return this._readScoped(scope, () =>
                    this._idb.write(scope.table, [{ key, value: true }])
                );
            }
            const searchKey = JSON.stringify([scope.table, key]);
            const saved = await this._withVisitLock(searchKey, () =>
                this._readScoped(scope, async () => {
                    const visits = await this._readVisit(scope.table, key);
                    if (!this._matchesReadScope(scope)) {
                        return;
                    }
                    const value = addSearchVisit(visits, search);
                    available.resolve(value);
                    await this._idb.write(scope.table, [{ key, value }]);
                    return value;
                })
            );
            if (
                saved &&
                searchReads.get(searchKey) === latest &&
                searchReads === this._visitedSearches
            ) {
                searchReads.set(searchKey, Promise.resolve(saved));
            }
        });
        const owner = getBoundOfflineOwner();
        const pendingScope = owner
            ? recordVisit({
                  owner,
                  generation: this._readGeneration,
                  table: this._readTable(owner),
              })
            : this._getReadScope().then(recordVisit);
        try {
            await saving;
        } finally {
            available?.resolve();
        }
    }

    _withVisitLock(key, write) {
        return new Promise((resolve, reject) => {
            browser.navigator.locks
                .request(`offline-visit:${key}`, () => {
                    const completion = write();
                    resolve(completion);
                    return completion;
                })
                .catch(reject);
        });
    }

    // -------------------------------------------------------------------------
    // ORM Offline
    // -------------------------------------------------------------------------

    _guardStockFormSaves() {
        const plugin = this;
        const orm = this.orm.unscoped;
        const { webSave } = orm;
        orm.webSave = function (model, ...args) {
            const stock = this.rpc === orm.rpc || this.rpc === plugin.env.services?.orm?.rpc;
            const claimed = stock && plugin._legacyExcludedModels.has(model);
            if (claimed && plugin.isOffline()) {
                return Promise.reject(plugin._legacyWriteRefusal());
            }
            const request = webSave.call(this, model, ...args);
            if (!claimed) {
                return request;
            }
            const result = request.catch((error) => {
                if (error instanceof ConnectionLostError) {
                    throw plugin._legacyWriteRefusal(
                        _t(
                            "The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online."
                        )
                    );
                }
                throw error;
            });
            result.abort = request.abort;
            return result;
        };
    }

    _legacyWriteRefusal(message = _t("This change needs a connection. It was not saved.")) {
        const error = new OfflineUnavailableError(message);
        this.notification.add(message, { type: "warning" });
        notifiedRefusals.add(error);
        return error;
    }

    scheduleORM(model, method, args, kwargs, options) {
        if (this._legacyExcludedModels.has(model)) {
            throw this._legacyWriteRefusal();
        }
        if (!window.isSecureContext) {
            throw new NonSecureContextError(
                _t("Offline features not available in a non-secure context")
            );
        }
        const value = { model, method, args, kwargs, extras: options.extras };
        const key = options.id ?? hashCode(JSON.stringify(value));
        this._ormToSync()[key] = { key, value };
        this._idb.write(OfflinePlugin.ORM_SYNC_TABLE_NAME, key, JSON.stringify(value));
        return key;
    }

    removeScheduledORM(key) {
        delete this._ormToSync()[key];
        this._idb.delete(OfflinePlugin.ORM_SYNC_TABLE_NAME, key);
    }

    get hasScheduledCalls() {
        return !!Object.keys(this._ormToSync()).length;
    }

    // -------------------------------------------------------------------------
    // Many2X Offline
    // -------------------------------------------------------------------------

    _many2XWrites = new Map();
    _many2XCommits = new Mutex();
    _many2XSessionChoices = null;

    _captureChoiceRequest({ data, url }) {
        const { model, method, kwargs, args } = data.params || {};
        if (!kwargs || url !== `/web/dataset/call_kw/${model}/${method}`) {
            return;
        }
        let specification;
        switch (method) {
            case "name_search":
                this._nameSearchReply = undefined;
                if (kwargs.context?.allowed_company_ids === undefined) {
                    return;
                }
                break;
            case "web_name_search":
                break;
            case "web_read":
            case "web_search_read":
                specification = kwargs.specification;
                break;
            case "web_read_group":
                specification = kwargs.unfold_read_specification;
                break;
            case "onchange":
                specification = args?.[3];
                break;
            default:
                return;
        }
        if (!specification && method !== "web_name_search" && method !== "name_search") {
            return;
        }
        const scope = this._captureMany2XScope(kwargs.context);
        if (scope) {
            this._choiceRequests.set(data, { scope, model, method, specification });
        }
    }

    _associateChoiceResult({ data, result }) {
        const request = this._choiceRequests.get(data);
        this._choiceRequests.delete(data);
        if (!request || !result || typeof result !== "object") {
            return;
        }
        if (request.method === "name_search") {
            const { scope, model } = request;
            if (
                scope.generation === this._readGeneration &&
                Array.isArray(result) &&
                result.length
            ) {
                this._nameSearchReply = { scope, model, rows: new WeakRef(result) };
            }
        } else if (request.method === "web_name_search") {
            this._choiceResults.set(result, request);
        } else {
            observeRPCCacheCallbackCopy(result, (copy) =>
                this._associateRootChoices(copy, request)
            );
        }
    }

    _takeNameSearchReply(model, choices) {
        const reply = this._nameSearchReply;
        const rows = reply?.rows.deref();
        if (reply?.model !== model || rows?.length !== choices.length) {
            return;
        }
        const matches = rows.every((row, index) => {
            const choice = choices[index];
            return (
                Array.isArray(row) &&
                row.length === 2 &&
                Number.isInteger(row[0]) &&
                typeof row[1] === "string" &&
                choice &&
                Object.getPrototypeOf(choice) === Object.prototype &&
                Reflect.ownKeys(choice).length === 2 &&
                Object.hasOwn(choice, "id") &&
                Object.hasOwn(choice, "display_name") &&
                choice.id === row[0] &&
                choice.display_name === row[1]
            );
        });
        if (matches) {
            this._nameSearchReply = undefined;
            const result = rows.map(([id, display_name]) => ({ id, display_name }));
            return { scope: reply.scope, result };
        }
    }

    _associateRootChoices(result, { scope, method, specification }) {
        const records =
            method === "web_read"
                ? result
                : method === "web_search_read"
                ? result.records
                : method === "web_read_group"
                ? result.groups?.flatMap((group) => group.__records || [])
                : [result.value];
        if (!Array.isArray(records)) {
            return;
        }
        const fields = Object.keys(specification).filter((field) => {
            const spec = specification[field];
            const context = {
                allowed_company_ids: scope.companies,
                uid: scope.uid,
                ...spec?.context,
            };
            return (
                spec?.fields?.display_name &&
                context.uid === scope.uid &&
                shallowEqual(context.allowed_company_ids ?? [], scope.companies)
            );
        });
        for (const record of records) {
            for (const field of fields) {
                const value = record?.[field];
                for (const choice of Array.isArray(value) ? value : [value]) {
                    if (choice?.id && choice.display_name) {
                        this._choiceResults.set(choice, scope);
                    }
                }
            }
        }
    }

    _captureMany2XScope(context) {
        if (!this._ownerBackedReads) {
            return;
        }
        const uid = user.userId;
        const { db } = session;
        const { uid: requestUid, allowed_company_ids: companies } = { ...user.context, ...context };
        if (
            !browser.isSecureContext ||
            requestUid !== uid ||
            !Array.isArray(companies) ||
            !companies.length ||
            !shallowEqual(companies, user.context.allowed_company_ids)
        ) {
            return;
        }
        const owner = getBoundOfflineOwner();
        if (!owner) {
            scheduleStandaloneOwnerBinding();
        }
        return markRaw({
            owner,
            binding: owner ? null : getActiveOwner(),
            db,
            uid,
            companies: [...companies],
            generation: this._readGeneration,
        });
    }

    batchMany2XSearch(collect) {
        if (!this._ownerBackedReads || this._many2XBatch) {
            return collect();
        }
        const batch = (this._many2XBatch = new Map());
        try {
            collect();
        } finally {
            this._many2XBatch = null;
        }
        for (const [scope, models] of batch) {
            for (const [model, records] of models) {
                void this._saveMany2XChoices(scope, model, [...records.values()], undefined, true);
            }
        }
    }

    async cacheMany2XSearch(resModel, result, { storageKey = resModel, isCurrent } = {}) {
        const separateKey = storageKey !== resModel;
        if (!this._ownerBackedReads) {
            if (separateKey) {
                return;
            }
            const models = this._many2XChoicesForSession()?.models;
            if (models && !this.isOffline() && result?.length) {
                const records = models.get(resModel) || new Map();
                for (const { id, display_name } of result) {
                    records.set(id, choiceLabel(display_name));
                }
                models.set(resModel, records);
            }
            return;
        }
        if (!result?.length) {
            return;
        }
        let capture;
        const search = this._choiceResults.get(result);
        if (search?.model === resModel) {
            capture = search.scope;
        } else if (separateKey) {
            return;
        } else if ((capture = this._choiceResults.get(result[0]))) {
            result = result.filter((choice) => this._choiceResults.get(choice) === capture);
        } else {
            const reply = this._takeNameSearchReply(resModel, result);
            if (!reply) {
                return;
            }
            ({ scope: capture, result } = reply);
        }
        const batch = this._many2XBatch;
        if (batch && !separateKey && !isCurrent) {
            if (!batch.has(capture)) {
                batch.set(capture, new Map());
            }
            const models = batch.get(capture);
            if (!models.has(storageKey)) {
                models.set(storageKey, new Map());
            }
            const records = models.get(storageKey);
            for (const choice of result) {
                records.set(choice.id, choice);
            }
            return;
        }
        return this._saveMany2XChoices(capture, storageKey, result, isCurrent);
    }

    async _saveMany2XChoices(capture, storageKey, result, isCurrent, whenIdle) {
        const { db, uid, companies, generation } = capture;
        const owner = capture.owner || (await capture.binding);
        if (!owner || owner.db !== db || owner.uid !== uid) {
            return;
        }
        const scope = {
            owner,
            model: storageKey,
            generation,
            table: this._readTable(owner, storageKey, companies),
        };
        if (!this._matchesReadScope(scope)) {
            return;
        }
        const key = this._many2XWriteKey(scope);
        const writes = this._many2XWrites.get(key) || new Map();
        const idle = whenIdle && browser.requestIdleCallback && Promise.withResolvers();
        const idleId = idle && browser.requestIdleCallback(idle.resolve);
        const flush =
            idle &&
            (() => {
                browser.cancelIdleCallback?.(idleId);
                idle.resolve();
            });
        const preceding =
            (idle || [...writes.values()].some(Boolean)) && Promise.allSettled(writes.keys());
        if (!idle && preceding) {
            // An older idle batch must not overwrite choices from a newer response.
            writes.forEach((flush) => flush?.());
        }
        const saving = preceding
            ? Promise.all([preceding, idle?.promise]).then(() => {
                  if (this._matchesReadScope(scope)) {
                      return this._writeMany2X(scope, result, isCurrent);
                  }
              })
            : this._writeMany2X(scope, result, isCurrent);
        writes.set(saving, flush);
        this._many2XWrites.set(key, writes);
        try {
            await saving;
        } finally {
            writes.delete(saving);
            if (!writes.size) {
                this._many2XWrites.delete(key);
            }
        }
    }

    _many2XSessionKey() {
        const identity = this._crypto && !this._destroyed && getSessionChoiceIdentity();
        const companies = user.context.allowed_company_ids;
        return identity && companies?.length
            ? JSON.stringify([identity, companies, this._readGeneration])
            : null;
    }

    _many2XChoicesForSession() {
        const key = this._many2XSessionKey();
        if (!key) {
            this._many2XSessionChoices = null;
        } else if (this._many2XSessionChoices?.key !== key) {
            this._many2XSessionChoices = { key, models: new Map() };
        }
        return this._many2XSessionChoices;
    }

    async _writeMany2X(scope, result, isCurrent) {
        const crypto = await this._getReadCrypto();
        if (!crypto) {
            return;
        }
        const values = await this._encryptAndFormat(result, crypto, scope.owner);
        await this._many2XCommits.exec(async () => {
            if (!this._matchesReadScope(scope)) {
                return;
            }
            await this._readScoped(scope, () => {
                if (!isCurrent || isCurrent()) {
                    return this._idb.write(scope.table, values);
                }
            });
        });
    }

    async searchMany2XRecords(resModel, name) {
        const search = normalize(name);
        if (!this._ownerBackedReads) {
            const partition = this._many2XChoicesForSession();
            const records = partition?.models.get(resModel);
            const choices = [...(records || [])]
                .sort(([id1], [id2]) => id1 - id2)
                .filter(([, label]) => !search || normalize(label).includes(search))
                .slice(0, MANY2X_SEARCH_LIMIT)
                .map(([id, display_name]) => ({ id, display_name }));
            if (partition) {
                const wasOffline = this.isOffline();
                const { signal } = (this._savedMany2XLifetime ??= new AbortController());
                this._trackSavedMany2XSearch(
                    choices,
                    signal,
                    () =>
                        wasOffline &&
                        partition === this._many2XSessionChoices &&
                        partition.key === this._many2XSessionKey()
                );
            }
            return choices;
        }
        const { signal } = (this._savedMany2XLifetime ??= new AbortController());
        const scope = await this._getMany2XScope(resModel);
        const records =
            !signal.aborted &&
            (await this._readMany2X(scope, async (crypto) => {
                if (!search) {
                    const results = await this._readScoped(scope, () =>
                        this._searchChoiceRows(scope)
                    );
                    if (!results) {
                        return results;
                    }
                    const choices = (await this._decryptAndFormat(results, crypto)).filter(
                        ({ display_name }) => display_name !== undefined
                    );
                    if (results.length < MANY2X_SEARCH_LIMIT || choices.length === results.length) {
                        return choices;
                    }
                }
                const displayNames = [];
                const results = await this._readScoped(scope, () =>
                    this._searchChoiceRows(scope, async (value) => {
                        const displayName = await this._decryptMany2XValue(value, crypto);
                        if (
                            displayName !== undefined &&
                            (!search || normalize(displayName).includes(search))
                        ) {
                            displayNames.push(displayName);
                            return true;
                        }
                        return false;
                    })
                );
                return results?.map(({ key }, index) => ({
                    id: Number(key[1]),
                    display_name: displayNames[index],
                }));
            }));
        const choices = signal.aborted ? [] : records || [];
        this._trackSavedMany2XSearch(
            choices,
            signal,
            () => scope && this._matchesReadScope(scope),
            () => scope && checkBoundOfflineOwner(scope.owner)
        );
        return choices;
    }

    _trackSavedMany2XSearch(choices, signal, matchesScope, checkOwner) {
        const isLiveOffline = () => !signal.aborted && this.isOffline();
        const canDisplay = () => Boolean(isLiveOffline() && matchesScope());
        this._savedMany2XSearchResults.set(choices, {
            signal,
            canDisplay,
            isCurrent: checkOwner
                ? async () => Boolean(isLiveOffline() && (await checkOwner()) && canDisplay())
                : canDisplay,
        });
    }

    useMany2XChoiceLifetime(widget) {
        if (!this._ownerBackedReads && !this._many2XSessionKey()) {
            return;
        }
        const savedSearches = this._savedMany2XSearchResults;
        const canDisplay = (saved) => saved.canDisplay() && status(widget) !== "destroyed";
        const watch = (saved, retire) => {
            saved.signal.addEventListener("abort", retire, { once: true });
            return () => saved.signal.removeEventListener("abort", retire);
        };
        const withheld = [];
        savedSearches.set(withheld, { canDisplay: () => false });
        let stopMemoWatch;
        let stopOptionsWatch;
        let previousSearch = widget.previousSearch;
        onWillDestroy(() => {
            stopMemoWatch?.();
            stopOptionsWatch?.();
        });
        Object.defineProperty(widget, "previousSearch", {
            configurable: true,
            enumerable: true,
            get: () => previousSearch,
            set(search) {
                const saved = savedSearches.get(search?.records);
                if (saved && !canDisplay(saved)) {
                    return;
                }
                stopMemoWatch?.();
                previousSearch = search;
                stopMemoWatch =
                    saved &&
                    watch(saved, () => {
                        previousSearch = undefined;
                        stopMemoWatch = undefined;
                    });
            },
        });
        return {
            checkMemoReuse: (memo, result, name) => {
                const saved = savedSearches.get(memo?.records);
                if (!memo || (!saved && !this.isOffline())) {
                    return result;
                }
                const lifetime = saved
                    ? null
                    : (this._savedMany2XLifetime ??= new AbortController());
                return result.then(async (records) => {
                    const reused =
                        records === memo.records ||
                        (!records.length &&
                            widget.previousSearch === memo &&
                            !savedSearches.has(records));
                    if (!reused) {
                        return records;
                    }
                    if (!saved) {
                        if (widget.previousSearch === memo) {
                            widget.previousSearch = undefined;
                        }
                        if (lifetime.signal.aborted || status(widget) === "destroyed") {
                            return withheld;
                        }
                        const scopedRecords = await this.searchMany2XRecords(
                            widget.props.resModel,
                            name
                        );
                        const scoped = savedSearches.get(scopedRecords);
                        if (!scoped || !canDisplay(scoped)) {
                            return withheld;
                        }
                        if (!widget.previousSearch) {
                            widget.previousSearch = { ...memo, name, records: scopedRecords };
                        }
                        return scopedRecords;
                    }
                    if (!(await saved.isCurrent()) || !canDisplay(saved)) {
                        return withheld;
                    }
                    savedSearches.set(records, saved);
                    return records;
                });
            },
            prepareOptions(records) {
                const saved = savedSearches.get(records);
                if (!saved) {
                    return;
                }
                return (autocomplete, source, options) => {
                    const isCurrentSource = () =>
                        status(autocomplete) !== "destroyed" &&
                        autocomplete.sources.includes(source);
                    if (!canDisplay(saved) || !isCurrentSource()) {
                        return false;
                    }
                    for (const option of options) {
                        const select = option.onSelect;
                        if (select) {
                            option.onSelect = function () {
                                if (!isCurrentSource()) {
                                    return;
                                }
                                const selectIfCurrent = (current) => {
                                    if (current && canDisplay(saved) && isCurrentSource()) {
                                        return select.call(this);
                                    }
                                };
                                const current = saved.isCurrent();
                                return current instanceof Promise
                                    ? current.then(selectIfCurrent)
                                    : selectIfCurrent(current);
                            };
                        }
                    }
                    stopOptionsWatch?.();
                    stopOptionsWatch = watch(saved, () => {
                        source.options = [];
                        if (
                            isCurrentSource() &&
                            autocomplete.isOpened &&
                            !autocomplete.hasOptions
                        ) {
                            autocomplete.close();
                        } else if (
                            autocomplete.sources[autocomplete.state.activeSourceOption?.[0]] ===
                            source
                        ) {
                            autocomplete.state.activeSourceOption = null;
                        }
                        stopOptionsWatch = undefined;
                    });
                    return true;
                };
            },
        };
    }

    retireSavedReadState() {
        this._resetVisited();
    }

    _retireSavedMany2XSearches() {
        const lifetime = this._savedMany2XLifetime;
        this._savedMany2XLifetime = null;
        lifetime?.abort();
    }

    async readMany2XRecords(resModel, resIds) {
        if (!this._ownerBackedReads) {
            const records = this._many2XChoicesForSession()?.models.get(resModel);
            return resIds.map((id) => ({ id, display_name: records?.get(id) }));
        }
        const scope = await this._getMany2XScope(resModel);
        const records = await this._readMany2X(scope, async (crypto) => {
            const keys = resIds.map((id) => [scope.owner.epoch, id]);
            const results = await this._readScoped(scope, () =>
                this._runReadCache((db) =>
                    db.objectStoreNames.contains(scope.table)
                        ? this._idb._read(db, scope.table, keys)
                        : keys.map((key) => ({ key }))
                )
            );
            return results && this._decryptAndFormat(results, crypto);
        });
        return this._destroyed ? resIds.map((id) => ({ id, display_name: undefined })) : records;
    }

    async _readMany2X(scope, read) {
        if (!scope || !this._matchesReadScope(scope)) {
            return;
        }
        const writes = this._many2XWrites.get(this._many2XWriteKey(scope));
        writes?.forEach((flush) => flush?.());
        const settling = writes && Promise.allSettled(writes.keys());
        const crypto = await this._getReadCrypto();
        if (settling) {
            await settling;
        }
        if (!crypto || !this._matchesReadScope(scope)) {
            return;
        }
        let records;
        try {
            records = await read(crypto);
        } catch (error) {
            if (await this._isReadScopeCurrent(scope)) {
                throw error;
            }
            return;
        }
        return (await this._isReadScopeCurrent(scope)) ? records : undefined;
    }

    _releaseIdleMany2XWrites() {
        for (const writes of this._many2XWrites.values()) {
            writes.forEach((flush) => flush?.());
        }
    }

    _many2XWriteKey({ owner, generation, table }) {
        return JSON.stringify([owner.epoch, generation, table]);
    }

    async _getMany2XScope(model) {
        if (this._destroyed || !browser.isSecureContext) {
            return null;
        }
        const generation = this._readGeneration;
        const owner = getBoundOfflineOwner() || (await bindOfflineChoiceOwner());
        return owner && generation === this._readGeneration
            ? { owner, model, generation, table: this._readTable(owner, model) }
            : null;
    }

    // -------------------------------------------------------------------------
    // Private
    // -------------------------------------------------------------------------

    /**
     * @private
     */
    _cleanup() {
        this._onlineUI();
        this._observer?.disconnect();
        browser.clearTimeout(this._timeout);
        this._timeout = null;
    }

    async _clearEndedBusyFlag(owner, reason) {
        try {
            const journal = await getOfflineJournal();
            const active = await journal?.getActiveOwner();
            if (
                active?.db === owner.db &&
                active.uid === owner.uid &&
                (active.epoch !== owner.epoch || reason === "owner_changed")
            ) {
                return;
            }
            browser.localStorage.removeItem(offlineBusyKey(owner));
        } catch (error) {
            this._reportKeyedFailure(error, "clear_busy");
        }
    }

    async _decryptMany2XValue(value, crypto) {
        if (value) {
            try {
                return await crypto.decrypt(value);
            } catch (error) {
                if (error.name !== "OperationError") {
                    throw error;
                }
            }
        }
    }

    async _decryptAndFormat(offlineRes, crypto) {
        return Promise.all(
            offlineRes.map(async ({ key, value }) => ({
                id: Number(key[1]),
                display_name: await this._decryptMany2XValue(value, crypto),
            }))
        );
    }

    async _encryptAndFormat(ormResult, crypto, { epoch }) {
        const encryptedRes = [];
        for (const r of ormResult) {
            const value = await crypto.encrypt(choiceLabel(r.display_name));

            encryptedRes.push({ key: [epoch, r.id], value });
        }
        return encryptedRes;
    }

    /**
     * Generates the key to identify an action, a viewType and optionally a record
     * id, to use as key in the indexeddb table.
     *
     * @private
     * @param {number} actionId
     * @param {"kanban"|"list"|"form"} viewType
     * @param {number} [resId] the record id, when viewType is "form"
     * @returns {[string, string]}
     */
    _generateKey(actionId, viewType, resId, { db, uid, epoch }) {
        return [epoch, JSON.stringify({ db, uid, action: actionId, viewType, resId })];
    }

    async _readVisit(table, key) {
        return (await this._idb.read(table, [key]))?.[0]?.value;
    }

    _runReadCache(callback) {
        return this._idb.mutex.exec(() => this._idb._execute((db) => db && callback(db)));
    }

    _searchChoiceRows({ table, owner }, matches) {
        return this._runReadCache(async (db) => {
            if (!db.objectStoreNames.contains(table)) {
                return [];
            }
            const range = readEpochRange(owner);
            if (!matches) {
                return this._idb._getAllEntries(db, table, range, MANY2X_SEARCH_LIMIT);
            }
            const results = [];
            const batchSize = 2000;
            let query = range;
            while (query) {
                const rows = await this._idb._getAllEntries(db, table, query, batchSize);
                for (const row of rows) {
                    if (await matches(row.value)) {
                        results.push(row);
                        if (results.length === MANY2X_SEARCH_LIMIT) {
                            return results;
                        }
                    }
                }
                query =
                    rows.length === batchSize &&
                    IDBKeyRange.bound(rows.at(-1).key, range.upper, true, true);
            }
            return results;
        });
    }

    _resetVisited() {
        this._readGeneration++;
        this._releaseIdleMany2XWrites();
        this._retireSavedMany2XSearches();
        this._nameSearchReply = undefined;
        this._visitedTable.set(null);
        this._visited.set({ [IS_READY]: null });
        this._visitedSearches = new Map();
    }

    _readTable(owner, model, companies = user.context.allowed_company_ids || []) {
        const scope = `:${ownerNamespace(owner)}:`;
        if (model === undefined) {
            return this._visitedUITable() + scope;
        }
        return OfflinePlugin.MANY2X_TABLE_PREFIX + scope + JSON.stringify([model, companies]);
    }

    async _getReadScope() {
        if (!browser.isSecureContext) {
            return null;
        }
        scheduleStandaloneOwnerBinding();
        const generation = this._readGeneration;
        const owner = getBoundOfflineOwner() || (await bindOfflineChoiceOwner());
        return owner && generation === this._readGeneration
            ? { owner, generation, table: this._readTable(owner) }
            : null;
    }

    _matchesReadScope({ owner, model, generation, table, sessionOnly }) {
        return (
            !this._destroyed &&
            generation === this._readGeneration &&
            (sessionOnly
                ? Boolean(getSessionChoiceIdentity())
                : isBoundOfflineChoiceOwner(owner)) &&
            owner.db === session.db &&
            owner.uid === user.userId &&
            table === this._readTable(owner, model)
        );
    }

    async _isReadScopeCurrent(scope) {
        return (
            this._matchesReadScope(scope) &&
            (await checkBoundOfflineOwner(scope.owner)) &&
            this._matchesReadScope(scope)
        );
    }

    async _readScoped(scope, fn) {
        const value = await this._scopedCacheAccess.exec(() =>
            withBoundOfflineOwner(scope.owner, async () => {
                if (!this._matchesReadScope(scope)) {
                    return;
                }
                try {
                    return await fn();
                } finally {
                    this._idb._tables?.delete(scope.table);
                }
            })
        );
        return this._matchesReadScope(scope) ? value : undefined;
    }

    async _getReadCrypto() {
        if (this._crypto) {
            return this._crypto;
        }
        const key = await getReadKey();
        return key ? new Crypto(key) : null;
    }

    /**
     * Populates the `_visited` structure with the information read from indexeddb.
     *
     * @private
     */
    async _populateVisited() {
        if (!this._ownerBackedReads) {
            return;
        }
        const searchReads = this._visitedSearches;
        const scope = await this._getReadScope();
        if (!this.isOffline() || !scope || searchReads !== this._visitedSearches) {
            return;
        }
        const keys = await this._readScoped(scope, () =>
            this._runReadCache((db) =>
                db.objectStoreNames.contains(scope.table)
                    ? new Promise((resolve, reject) => {
                          const request = db
                              .transaction(scope.table)
                              .objectStore(scope.table)
                              .getAllKeys(readEpochRange(scope.owner));
                          request.onsuccess = () => resolve(request.result);
                          request.onerror = () => reject(request.error);
                      })
                    : []
            )
        );
        if (
            !this.isOffline() ||
            !keys ||
            searchReads !== this._visitedSearches ||
            !this._matchesReadScope(scope)
        ) {
            return;
        }
        const { db, uid } = scope.owner;
        const visits = [];
        for (const [, key] of keys) {
            if (typeof key !== "string") {
                continue;
            }
            let visit;
            try {
                visit = JSON.parse(key);
            } catch (error) {
                if (error instanceof SyntaxError) {
                    continue;
                }
                throw error;
            }
            if (
                visit?.db === db &&
                visit.uid === uid &&
                Number.isSafeInteger(visit.action) &&
                typeof visit.viewType === "string" &&
                !Object.hasOwn(Object.prototype, visit.viewType)
            ) {
                visits.push(visit);
            }
        }
        this._recordVisited(scope, this._visited(), visits);
    }

    _recordVisited(scope, visited, visits) {
        const current = this._visitedTable();
        if (current?.table !== scope.table || current.owner.epoch !== scope.owner.epoch) {
            for (const action of Object.keys(visited)) {
                delete visited[action];
            }
            this._visitedTable.set(scope);
        }
        for (const { action, viewType, resId } of visits) {
            const views = visited[action]?.views || {};
            if (viewType === "form") {
                views.form ||= new Set();
                if (views.form.has(resId)) {
                    continue;
                }
                views.form.add(resId);
            } else if (views[viewType]) {
                continue;
            } else {
                views[viewType] = true;
            }
            // The visited signal only observes top-level entries.
            visited[action] = { views };
        }
    }

    /**
     * Disables interactive elements (e.g. buttons) that haven't been tagged as "available-offline".
     *
     * @private
     */
    _offlineUI() {
        // Re-enable elements that have been marked as available offline
        document.querySelectorAll(".o_disabled_offline[data-available-offline]").forEach((el) => {
            el.removeAttribute("disabled");
            el.classList.remove("o_disabled_offline");
        });
        document.querySelectorAll(OfflinePlugin.SELECTORS_TO_DISABLE.join(", ")).forEach((el) => {
            el.setAttribute("disabled", "");
            el.classList.add("o_disabled_offline");
        });
    }

    /**
     * Re-enables elements that have previously been disabled by @_offlineUI.
     *
     * @private
     */
    _onlineUI() {
        document.querySelectorAll(".o_disabled_offline").forEach((el) => {
            el.removeAttribute("disabled");
            el.classList.remove("o_disabled_offline");
        });
    }

    // -------------------------------------------------------------------------
    // ORM Offline
    // -------------------------------------------------------------------------

    async _syncORM() {
        if (this._destroyed || !window.isSecureContext) {
            return;
        }

        // Only one tab can execute this block at a time
        // This can only be done in a secure context
        await navigator.locks.request("db-sync", async () => {
            if (this._destroyed) {
                return;
            }
            this.syncingORM.set(true);
            await this._updateScheduledORMList();
            if (this._destroyed) {
                this.syncingORM.set(false);
                return;
            }

            for (const [index, { key, value }] of Object.values(this._ormToSync())
                .filter(({ value }) => !value.extras.error)
                .sort((s1, s2) => s1.value.extras.timeStamp - s2.value.extras.timeStamp)
                .entries()) {
                if (index !== 0) {
                    await new Promise((r) => browser.setTimeout(r, 1000)); // Waits 1 second
                    if (this._destroyed) {
                        break;
                    }
                }
                try {
                    await this.orm.silent.call(value.model, value.method, value.args, value.kwargs);
                    this.removeScheduledORM(key);
                } catch (e) {
                    if (e instanceof ConnectionLostError) {
                        break;
                    }
                    let error = e.message || _t("Error");
                    if (e.data) {
                        error = e.data.name + " - " + e.data.message;
                    }
                    this.scheduleORM(value.model, value.method, value.args, value.kwargs, {
                        id: key,
                        extras: { ...value.extras, error },
                    });
                }
            }
            this.syncingORM.set(false);
        });
    }

    isKeyedRpc({ settings }) {
        return isKeyedRequest(settings?.xhr);
    }

    isKeyedRequest(xhr) {
        return this._keyedRequests.has(xhr);
    }

    /** `config.revalidate` reports readiness only for a current authenticated scope that passed the handler's required access checks. */
    configureKeyed(name, config) {
        this._keyedConfigs.set(name, { ...config });
    }

    isKeyedFirstAttempt(key) {
        this.keyedRevision();
        if (!this._keyedWaiters.has(key)) {
            return false;
        }
        const sending = this.keyedSending();
        return this._keyedFlight?.entry.key !== key || sending?.key === key;
    }

    getKeyedReadiness(name) {
        return this._keyedConfigs.get(name)?.assurance;
    }

    invalidateKeyedReadiness(name) {
        const config = this._keyedConfigs.get(name);
        if (config) {
            config.assurance = null;
            config.ticket = null;
            config.check = null;
            config.finish?.();
            config.finish = null;
            this._notifyKeyed();
        }
    }

    async hasKeyedWork(owner) {
        if (!owner) {
            return false;
        }
        try {
            const journal = await getOfflineJournal();
            return Boolean(await journal?.hasBacklog(owner)) && (await isOwnerActive(owner));
        } catch (error) {
            if (await isOwnerActive(owner)) {
                this._reportKeyedFailure(error, "backlog");
            }
            return false;
        }
    }

    getKeyedIntakeReadiness(name, offline) {
        const config = this._keyedConfigs.get(name);
        if (!offline || !config?.getOfflineIntake) {
            return config?.assurance;
        }
        const readiness = config.getOfflineIntake();
        const owner = getBoundOfflineOwner();
        const proven =
            owner && (config.coldEpoch === owner.epoch || config.startedEpoch === owner.epoch);
        return proven &&
            readiness?.owner?.epoch === owner.epoch &&
            !config.recovery?.holdToken &&
            !this.getKeyedPauseReason(name)
            ? readiness
            : null;
    }

    getKeyedPauseReason(name) {
        const kind = this._keyedConfigs.get(name)?.recovery?.kind;
        return kind === "identity" ? "check_identity" : kind === "owner" ? "owner_mismatch" : null;
    }

    hasKeyedGuardHold(name) {
        this.keyedRevision();
        const recovery = this._keyedConfigs.get(name)?.recovery;
        return recovery?.kind === "guard" && Boolean(recovery.holdToken);
    }

    async bootKeyed(name, owner, { eager = false, onlineBoot = false } = {}) {
        const config = this._keyedConfigs.get(name);
        const journal = await getOfflineJournal();
        if (!config || !journal || this._destroyed) {
            return;
        }
        if (getOfflineBootEpoch() !== null && (await hasTrustedOfflineBinding(owner))) {
            config.coldEpoch = owner.epoch;
            this._notifyKeyed();
        }
        try {
            await journal.markInterrupted(owner);
        } catch (error) {
            this._reportKeyedFailure(error, "mark_interrupted");
        }
        if (this._destroyed || !(await isOwnerActive(owner))) {
            return;
        }
        try {
            const busy = () => browser.localStorage.setItem(offlineBusyKey(owner), "1");
            const backlog = await journal.hasBacklog(owner, busy);
            if (backlog) {
                postKeyedSignal(owner, "join");
                if (!(await journal.senderHold(owner))) {
                    this._setKeyedRecovery(config, { reason: "not_ready" });
                }
            } else if (!this._keyedIntakes && browser.localStorage.getItem(offlineBusyKey(owner))) {
                await journal.clearIfEmpty(owner, () =>
                    browser.localStorage.removeItem(offlineBusyKey(owner))
                );
            }
            if (backlog || eager) {
                await this.revalidateKeyed(name, { onlineBoot });
            }
        } catch (error) {
            this._reportKeyedFailure(error, "boot");
        }
    }

    async revalidateKeyed(
        name,
        { replace = false, resume = false, onlineBoot = false, holdToken } = {}
    ) {
        const config = this._keyedConfigs.get(name);
        if (!config || this.isOffline() || this._destroyed) {
            return null;
        }
        if (config.check && !replace && !resume) {
            return config.check;
        }
        config.assurance = null;
        const ticket = (config.ticket = {});
        const finish = (config.finish = config.onCheckStart?.({ onlineBoot }));
        const check = this._checkKeyedScope(config, ticket, { resume, onlineBoot, holdToken });
        config.check = check;
        try {
            return await check;
        } finally {
            if (config.ticket === ticket) {
                config.check = null;
                config.finish = null;
                finish?.();
                if (config.ticket === ticket && config.recovery?.kind === "guard") {
                    config.recovery.after = this._lastRPCId;
                }
            }
        }
    }

    async _checkKeyedScope(config, ticket, { resume, onlineBoot, holdToken }) {
        const current = () => !this._destroyed && !this.isOffline() && config.ticket === ticket;
        try {
            const bootEpoch = getOfflineBootEpoch();
            // A worker-booted form can wait for its first scope check before it can finish painting.
            if (config.onScopeCheck && (bootEpoch === null || config.startedEpoch === bootEpoch)) {
                await config.onScopeCheck({ onlineBoot });
                if (!current()) {
                    return null;
                }
            }
            const owner =
                (bootEpoch === null && (await registerOnlineOwner())) || (await getActiveOwner());
            const journal = owner && (await getOfflineJournal());
            if (!journal || !current()) {
                return null;
            }
            const hold = await journal.senderHold(owner);
            if (!current() || (holdToken !== undefined && hold?.token !== holdToken)) {
                return null;
            }
            if (hold && config.recovery?.holdToken !== hold.token) {
                this._setKeyedRecovery(config, hold);
                this._notifyKeyed();
            }
            if (hold?.reason === "check_identity" && !resume) {
                return null;
            }
            const scope = await checkOfflineScope();
            if (!scope || !current() || hold?.reason === "owner_mismatch") {
                return null;
            }
            const readiness = await config.revalidate(scope, current);
            if (!current()) {
                return null;
            }
            const { registryHash } = scope;
            if (
                !readiness?.ready ||
                readiness.registryHash !== registryHash ||
                (hold?.v !== undefined && readiness.v !== hold.v)
            ) {
                const backlog = !hold && (await journal.hasBacklog(owner));
                if (current() && (hold || backlog)) {
                    this._setKeyedRecovery(config, hold ?? { reason: "not_ready" });
                }
                return null;
            }
            const resumed = await journal.resume(owner, {
                holdToken: hold?.token ?? null,
                current,
            });
            const backlog = resumed !== null && (await journal.hasBacklog(owner));
            if (resumed === null || !(await isOwnerActive(owner)) || !current()) {
                return null;
            }
            config.startedEpoch = owner.epoch;
            config.assurance = {
                ...readiness,
                owner,
                registryHash,
                ...(config.getOfflineIntake && { companyIds: scope.companyIds }),
            };
            config.recovery = null;
            this._notifyKeyed(hold || resumed > 0 ? owner : null);
            if (backlog) {
                this._wakeKeyed();
            }
            return config.assurance;
        } catch (error) {
            if (this._destroyed || config.ticket !== ticket) {
                return null;
            }
            if (error instanceof ConnectionLostError) {
                this.setOffline(true);
            } else if (error instanceof DOMException || error.name === "OfflineJournalError") {
                this._reportKeyedFailure(error, "readiness");
            } else if (!error.exceptionName) {
                throw error;
            }
            return null;
        }
    }

    /**
     * A queued change has committed to the device journal, but the server may not have applied it.
     * `op.onQueued` receives the entry only for a queued result and while its owner is still active.
     * A refusal with `ineligible` permits the caller to fall back to the ordinary online request.
     * @returns {Promise<{queued: true} | {applied: true, result: any} | {refused: true, error: Error, ineligible?: true, safeMessage?: string}>}
     */
    submit(name, op) {
        const handler = this._keyedHandlers.get(name);
        const prepared = handler?.prepare(op);
        const { onPrepared } = op;
        const freeze =
            onPrepared &&
            ((_key, value) => (value && typeof value === "object" ? Object.freeze(value) : value));
        const normalized = prepared && JSON.parse(JSON.stringify(prepared), freeze);
        if (normalized) {
            onPrepared?.(normalized);
        }
        return this._intakeKeyed(name, normalized, {
            offline: op.intake === "offline",
            onQueued: op.onQueued,
            policy: op.policy,
            allowUnprotected: op.allowUnprotected,
        });
    }

    async _intakeKeyed(
        name,
        prepared,
        { offline, onQueued, retryKey, expectedOwner, policy, allowUnprotected } = {}
    ) {
        const config = this._keyedConfigs.get(name);
        const intake = offline || this.isOffline() ? "offline" : "online";
        const assurance = this.getKeyedIntakeReadiness(name, intake === "offline");
        const handler = this._keyedHandlers.get(name);
        if (!prepared || !browser.navigator.locks || this._destroyed) {
            return this._refuseKeyedIntake(handler, "not_ready");
        }
        const owner = assurance?.owner;
        if (retryKey && owner && owner.epoch !== expectedOwner?.epoch) {
            return this._refuseKeyedIntake(handler, "retry_failed");
        }
        const { creates, dependency, ...value } = prepared;
        const invalid = handler.validateIntake?.(value);
        if (invalid) {
            return this._refuseKeyed(invalid);
        }
        const eligibility =
            assurance && handler.checkEligibility?.(value, assurance, intake, policy);
        if (!assurance || eligibility) {
            const pause = this.getKeyedPauseReason(name);
            const refusal = eligibility
                ? this._refuseKeyed(eligibility)
                : this._refuseKeyedIntake(handler, pause ?? "not_ready");
            if (allowUnprotected && !dependency && !retryKey && !pause && intake === "online") {
                const active = assurance
                    ? await isOwnerActive(owner)
                    : isBoundOfflineChoiceOwner(getBoundOfflineOwner());
                if (active && !this._destroyed && !this.isOffline()) {
                    return { ...refusal, ineligible: true };
                }
            }
            return refusal;
        }
        const { v = 1 } = assurance;
        const payload = { value: { ...value, name, intake }, creates, dependency, v };
        if (!fitKeyedEnvelope(payload.value, { owner, v })) {
            return this._refuseKeyedIntake(handler, "invalid");
        }
        const key = offlineBusyKey(owner);
        const onBusy = () => browser.localStorage.setItem(key, "1");
        const assured = () =>
            !this._destroyed &&
            this.getKeyedIntakeReadiness(name, intake === "offline") === assurance;
        const prepareKey = async () => {
            const live = config.assurance;
            if (
                config.prepareQueueKey &&
                !this.isOffline() &&
                assured() &&
                live?.owner.epoch === owner.epoch &&
                live.registryHash === assurance.registryHash &&
                shallowEqual(live.companyIds, assurance.companyIds)
            ) {
                onBusy();
                await config.prepareQueueKey(live);
                return true;
            }
            return false;
        };
        let entry, caller;
        this._keyedIntakes++;
        try {
            onBusy();
            const journal = await getOfflineJournal();
            const options = {
                assured,
                onBusy,
                rewriteDependency: handler.rewriteDependency,
                pendingStateTargets: handler.pendingStateTargets,
                retryKey,
                project: handler.project,
                intakeScope:
                    intake === "offline" && config.getOfflineIntake ? assurance : undefined,
                canRetry: handler.canRetry && ((entry) => handler.canRetry(entry)),
            };
            const accept = () =>
                journal.intake(owner, payload, options).catch(async (error) => {
                    if (
                        error.code !== "intake_key_unavailable" ||
                        !(await isOwnerActive(owner)) ||
                        !(await prepareKey())
                    ) {
                        throw error;
                    }
                    return journal.intake(owner, payload, options);
                });
            const canWait = () => assured() && !this.isOffline() && intake === "online";
            ({ entry, caller } = canWait()
                ? await this._intakeWithSender(accept, canWait)
                : { entry: await accept() });
        } catch (error) {
            this._wakeKeyed();
            const reason = ["not_ready", "pending_state_action", "retry_failed"].includes(
                error.code
            )
                ? error.code
                : "storage_failed";
            return this._refuseKeyedIntake(handler, reason);
        } finally {
            this._keyedIntakes--;
        }
        if (!(await isOwnerActive(owner))) {
            return { queued: true };
        }
        const { projection, ...accepted } = entry;
        if (projection && (!caller || this._keyedWaiters.has(entry.key))) {
            config.onIntakeCommitted?.({
                owner,
                ...projection,
                emptyBefore: !entry.hadBacklog,
                revisionSignal: this.keyedRevision() + 1,
            });
        }
        this._notifyKeyed(owner);
        if (!caller && config.assurance && !this.isOffline()) {
            this._wakeKeyed();
        }
        const result = caller ? await caller : { queued: true };
        if (result.queued && onQueued && (!caller || (await isOwnerActive(owner)))) {
            onQueued(accepted);
        }
        return result;
    }

    async _intakeWithSender(accept, canWait) {
        const intake = Promise.withResolvers();
        const released = browser.navigator.locks.request(
            SENDER_LOCK,
            { ifAvailable: true },
            async (lock) => {
                const entry = await accept();
                const waits = lock && !entry.hadBacklog && entry.state === "pending" && canWait();
                const caller = waits ? Promise.withResolvers() : null;
                if (caller) {
                    this._keyedWaiters.set(entry.key, caller.resolve);
                }
                intake.resolve({ entry, caller });
                if (caller) {
                    try {
                        await this._drainKeyed(entry);
                    } finally {
                        this._answerKeyed(entry.key);
                    }
                }
            }
        );
        void released.catch(intake.reject);
        const { entry, caller } = await intake.promise;
        return { entry, caller: caller && released.then(() => caller.promise) };
    }

    _refuseKeyedIntake(handler, code) {
        const refusal = this._refuseKeyed(
            handler?.intakeReason?.(code) ??
                handler?.reason?.(code) ??
                _t("Offline change not sent.")
        );
        refusal.error.code = code;
        return refusal;
    }

    _refuseKeyed(message) {
        return { refused: true, error: new OfflineUnavailableError(message) };
    }

    async _readKeyed(work, fallback, { strict = false } = {}) {
        const owner = getBoundOfflineOwner();
        try {
            if (owner && (await isOwnerActive(owner))) {
                const result = await work(await getOfflineJournal(), owner);
                if (await isOwnerActive(owner)) {
                    return result;
                }
            }
        } catch (error) {
            if ((strict || error.code !== "key_unavailable") && (await isOwnerActive(owner))) {
                if (error.code !== "key_unavailable") {
                    this._reportKeyedFailure(error, "review");
                }
                if (strict && error.code !== "owner_changed") {
                    throw error;
                }
            }
        }
        return fallback;
    }

    keyedEntries(name, { keys, includeAwaitingResponse = true, strict = false } = {}) {
        return this._readKeyed(
            async (journal, owner) => {
                const entries = await journal.list(owner, { keys });
                const filtered = entries.filter(
                    ({ key, value }) =>
                        value.name === name &&
                        (includeAwaitingResponse || !this._keyedWaiters.has(key))
                );
                if (entries.unreadableCount) {
                    Object.defineProperty(filtered, "unreadableCount", {
                        value: entries.unreadableCount,
                    });
                }
                return filtered;
            },
            [],
            { strict }
        );
    }

    keyedProjection(after) {
        return this._readKeyed(async (journal, owner) => {
            if (after == null) {
                await journal.prepareProjection(
                    owner,
                    (name) => this._keyedHandlers.get(name)?.project
                );
            }
            return journal.projection(owner, after);
        }, null);
    }

    keyedReviewKeys(name, after, limit) {
        return this._readKeyed(
            (journal, owner) => journal.reviewKeys(owner, name, after, limit),
            [],
            { strict: true }
        );
    }

    async discardKeyed(name, key) {
        const [entry] = await this.keyedEntries(name, { keys: [key] });
        const owner = getBoundOfflineOwner();
        if (!owner || !entry || !["rejected", "blocked"].includes(entry.state)) {
            return false;
        }
        const journal = await getOfflineJournal();
        const discarded = await journal.discard(owner, key);
        if (discarded && (await isOwnerActive(owner))) {
            this._notifyKeyed(owner);
            this._wakeKeyed();
        }
        return discarded;
    }

    async retryKeyed(name, key) {
        const handler = this._keyedHandlers.get(name);
        const owner = await getActiveOwner();
        const [entry] = owner ? await this.keyedEntries(name, { keys: [key] }) : [];
        if (entry?.state !== "rejected" || !(await isOwnerActive(owner))) {
            return this._refuseKeyedIntake(handler, "retry_failed");
        }
        if (entry.reason === "create_withheld" || handler.canRetry?.(entry) === false) {
            return this._refuseKeyedIntake(handler, entry.reason);
        }
        return this._intakeKeyed(name, entry.value, { retryKey: key, expectedOwner: owner });
    }

    _notifyKeyed(owner, notice) {
        this.keyedRevision.set(this.keyedRevision() + 1);
        if (owner) {
            if (this._peerKeyedRead) {
                void this._refreshKeyedFromPeer(owner);
            }
            postKeyedSignal(owner, "revision", notice);
        }
    }

    _watchKeyedFlight(attempt) {
        const { owner, token, startedAt, entry, trace } = attempt;
        const { name } = entry.value;
        if (this._keyedConfigs.get(name)?.shareReplayStatus) {
            attempt.replayNotice ??= {
                name,
                key: entry.key,
                first: !trace.resend && this._keyedWaiters.has(entry.key),
            };
        }
        postKeyedSignal(owner, "watch_flight", token, startedAt, attempt.replayNotice);
    }

    _onKeyedSignal(owner, kind, token, startedAt) {
        if (kind === "watch_flight" || kind === "watch_storage") {
            this._peerKeyedWatches.set(kind, { owner, token, startedAt });
            this._wakeWatchingPeers();
        } else if (kind === "watch_end") {
            for (const [watch, signal] of this._peerKeyedWatches) {
                if (signal.token === token) {
                    this._peerKeyedWatches.delete(watch);
                }
            }
        } else {
            void this._handleKeyedNotice(owner, kind, token, startedAt);
        }
    }

    async _handleKeyedNotice(owner, kind, token, startedAt) {
        if (kind === "revision") {
            return this._refreshKeyedFromPeer(owner);
        }
        if (!(await isOwnerActive(owner)) || this._destroyed) {
            return;
        }
        const flight = this._keyedFlight;
        const recovery = this._keyedStorageRecovery;
        if (kind === "success") {
            if (token === flight?.token && startedAt > flight.startedAt && !flight.received) {
                this._supersedeKeyedFlight();
                this._wakeKeyed();
            } else if (token === recovery?.token && startedAt > recovery.startedAt) {
                this._clearKeyedStorageRecovery();
                this._wakeKeyed();
            }
        } else if (kind === "join") {
            if (flight?.token && !flight.received) {
                this._watchKeyedFlight(flight);
            }
            if (recovery?.token) {
                postKeyedSignal(owner, "watch_storage", recovery.token, recovery.startedAt);
            }
        }
    }

    async _refreshKeyedFromPeer(owner) {
        const read = (this._peerKeyedRead = {});
        try {
            const journal = await getOfflineJournal();
            const hold = await journal.senderHold(owner);
            if (!(await isOwnerActive(owner)) || this._destroyed || this._peerKeyedRead !== read) {
                return;
            }
            if (hold) {
                this._holdKeyed(hold);
            } else {
                for (const config of this._keyedConfigs.values()) {
                    if (config.recovery?.holdToken) {
                        config.recovery = null;
                    }
                }
                this._wakeKeyed();
            }
            this._notifyKeyed();
        } catch (error) {
            if (this._peerKeyedRead === read) {
                this._reportKeyedFailure(error, "peer_refresh");
            }
        } finally {
            if (this._peerKeyedRead === read) {
                this._peerKeyedRead = null;
            }
        }
    }

    _wakeWatchingPeers() {
        const success = this._lastOrdinarySuccess;
        for (const [kind, watch] of this._peerKeyedWatches) {
            if (success?.owner === watch.owner && success.startedAt > watch.startedAt) {
                this._peerKeyedWatches.delete(kind);
                void this._proveKeyedWake(watch, success.startedAt);
            }
        }
    }

    async _proveKeyedWake({ owner, token }, startedAt) {
        if ((await isOwnerActive(owner)) && !this._destroyed) {
            postKeyedSignal(owner, "success", token, startedAt);
        }
    }

    _answerKeyed(key, answer = { queued: true }) {
        const resolve = this._keyedWaiters.get(key);
        this._keyedWaiters.delete(key);
        resolve?.(answer);
        if (resolve && answer.queued) {
            this._notifyKeyed();
        }
    }

    _supersedeKeyedFlight() {
        const attempt = this._keyedFlight;
        if (attempt) {
            if (attempt.token) {
                postKeyedSignal(attempt.owner, "watch_end", attempt.token);
            }
            this._answerKeyed(attempt.entry.key);
            attempt.settled.resolve(false);
            this._keyedFlight = null;
            this.keyedSending.set(null);
        }
    }

    _stopKeyed() {
        for (const config of this._keyedConfigs.values()) {
            config.assurance = null;
            config.coldEpoch = null;
            config.startedEpoch = null;
            config.lastChangedKey = null;
            config.recovery = null;
            config.ticket = null;
            config.check = null;
            config.finish?.();
            config.finish = null;
        }
        this._clearKeyedStorageRecovery();
        this._peerKeyedRead = null;
        this._lastOrdinarySuccess = null;
        this._peerKeyedWatches.clear();
        this.keyedStorageUnavailable.set(false);
        this._supersedeKeyedFlight();
        for (const key of this._keyedWaiters.keys()) {
            this._answerKeyed(key);
        }
        this._notifyKeyed();
    }

    _revalidateConfigured({ startedOnly = false } = {}) {
        for (const [name, config] of this._keyedConfigs) {
            if (!startedOnly || config.check || config.startedEpoch || config.coldEpoch) {
                void this.revalidateKeyed(name, { replace: true });
            }
        }
    }

    _wakeOnSuccessfulRPC(data) {
        const success = this._ordinaryRPCStarts.get(data);
        const flight = this._keyedFlight;
        if (
            flight &&
            success?.owner === flight.owner &&
            success.startedAt > flight.startedAt &&
            !flight.received
        ) {
            this._supersedeKeyedFlight();
            this._wakeKeyed();
        }
        if (data?.id > this._keyedStorageRecovery?.after) {
            this._clearKeyedStorageRecovery();
            this._wakeKeyed();
        }
        if (!success || success.owner !== getBoundOfflineOwner()) {
            return;
        }
        for (const [name, config] of this._keyedConfigs) {
            const { recovery } = config;
            if (
                recovery?.kind === "guard" &&
                data.id > recovery.after &&
                !config.check &&
                success.url !== "/web/session/get_session_info" &&
                success.url !== "/web/webclient/version_info" &&
                ![...this._keyedConfigs.values()].some(
                    ({ readinessRoute }) => readinessRoute === success.url
                ) &&
                !keyedRevalidationRequests.has(data.params)
            ) {
                void this.revalidateKeyed(name);
            }
        }
        if (success.startedAt > (this._lastOrdinarySuccess?.startedAt ?? 0)) {
            this._lastOrdinarySuccess = success;
            this._wakeWatchingPeers();
        }
    }

    _setKeyedRecovery(config, { reason, token }) {
        const kind = { check_identity: "identity", owner_mismatch: "owner" }[reason] ?? "guard";
        config.recovery = { kind, after: this._lastRPCId, holdToken: token };
    }

    _reportKeyedFailure(error, operation) {
        if (this._destroyed || error.code === "owner_changed") {
            return;
        }
        if (!(error instanceof DOMException) && error.name !== "OfflineJournalError") {
            console.error("offline_queue: sender_failed", { operation });
        } else if (!this.keyedStorageUnavailable() && error.code !== "entry_unreadable") {
            console.warn("offline_queue: storage_failed", { operation });
        }
        this.keyedStorageUnavailable.set(true);
        const owner = getBoundOfflineOwner();
        this._clearKeyedStorageRecovery();
        const token = owner && randomUUID();
        const startedAt = monotonicTime();
        this._keyedStorageRecovery = { after: this._lastRPCId, owner, token, startedAt };
        if (token) {
            postKeyedSignal(owner, "watch_storage", token, startedAt);
        }
    }

    _clearKeyedStorageRecovery() {
        const recovery = this._keyedStorageRecovery;
        this._keyedStorageRecovery = null;
        if (recovery?.token) {
            postKeyedSignal(recovery.owner, "watch_end", recovery.token);
        }
    }

    _wakeKeyed() {
        if (this._destroyed || this.isOffline() || !browser.navigator.locks) {
            return;
        }
        this._senderRequested = true;
        if (!this._senderRunning) {
            this._senderRunning = true;
            void this._runKeyedSender();
        }
    }

    async _runKeyedSender() {
        try {
            await browser.navigator.locks.request(SENDER_LOCK, async () => {
                while (this._senderRequested && !this._destroyed && !this.isOffline()) {
                    this._senderRequested = false;
                    await this._drainKeyed();
                }
            });
        } catch (error) {
            this._senderRequested = false;
            this._reportKeyedFailure(error, "sender_lock");
        } finally {
            this._senderRunning = false;
            if (this._senderRequested && !this._destroyed && !this.isOffline()) {
                this._wakeKeyed();
            }
        }
    }

    async _drainKeyed(firstEntry) {
        try {
            const owner = await getActiveOwner();
            const journal = owner && (await getOfflineJournal());
            let sent = false;
            while (
                journal &&
                !this.isOffline() &&
                !this._destroyed &&
                getBoundOfflineOwner() === owner
            ) {
                const hold = await journal.senderHold(owner);
                if (hold) {
                    this._holdKeyed(hold);
                    return;
                }
                const configs = [...this._keyedConfigs.values()];
                if (
                    configs.every(({ assurance }) => assurance?.owner.epoch !== owner.epoch) &&
                    (await journal.hasBacklog(owner))
                ) {
                    for (const [name, config] of this._keyedConfigs) {
                        this._revalidateBacklog(name, config);
                    }
                    return;
                }
                const entry =
                    !sent &&
                    firstEntry?.epoch === owner.epoch &&
                    firstEntry.settled === firstEntry.seq - 1 &&
                    !firstEntry.dependency &&
                    !this.keyedStorageUnavailable()
                        ? firstEntry
                        : await journal.next(owner);
                this.keyedStorageUnavailable.set(false);
                this._clearKeyedStorageRecovery();
                if (!entry) {
                    const key = offlineBusyKey(owner);
                    if (
                        !this._keyedIntakes &&
                        browser.localStorage.getItem(key) &&
                        (await journal.clearIfEmpty(owner, () =>
                            browser.localStorage.removeItem(key)
                        ))
                    ) {
                        for (const { assurance, renewQueueKey } of this._keyedConfigs.values()) {
                            if (assurance?.owner.epoch === owner.epoch) {
                                void renewQueueKey?.(assurance);
                            }
                        }
                    }
                    return;
                }
                if (sent && firstEntry) {
                    this._wakeKeyed();
                    return;
                }
                const name = entry.value.name;
                const config = this._keyedConfigs.get(name);
                if (config && !config.assurance) {
                    this._revalidateBacklog(name, config);
                    return;
                }
                if (!(await this._sendKeyed(journal, owner, entry))) {
                    await getActiveOwner();
                    return;
                }
                sent = true;
            }
        } catch (error) {
            this._senderRequested = false;
            if (error.code === "owner_changed") {
                await getActiveOwner();
            } else {
                this._reportKeyedFailure(error, "drain");
            }
        }
    }

    _revalidateBacklog(name, config) {
        if (!config.check && !config.recovery) {
            this._setKeyedRecovery(config, { reason: "not_ready" });
            void this.revalidateKeyed(name);
        }
    }

    async _sendKeyed(journal, owner, entry) {
        const config = this._keyedConfigs.get(entry.value.name);
        const assurance = config?.assurance;
        if (!assurance || assurance.owner.epoch !== owner.epoch) {
            return false;
        }
        const settled = Promise.withResolvers();
        const started = await journal.startTrace(owner, entry.key, (trace) => {
            if (
                this.isOffline() ||
                this._destroyed ||
                config.assurance !== assurance ||
                getBoundOfflineOwner()?.epoch !== owner.epoch
            ) {
                return false;
            }
            this._dispatchKeyed({ journal, owner, entry, trace, assurance, settled });
            return true;
        });
        return started ? settled.promise : started === null;
    }

    _dispatchKeyed(attempt) {
        const { entry, owner, trace, assurance, settled } = attempt;
        const { intake, expect, request, name } = entry.value;
        const params = { ...request.params };
        if (trace.resend && params.kwargs) {
            params.kwargs = { ...params.kwargs };
            const { specification } = params.kwargs;
            if (
                specification &&
                typeof specification === "object" &&
                !Array.isArray(specification)
            ) {
                params.kwargs.specification = {};
            }
            delete params.kwargs.next_id;
        }
        params.offline = {
            v: entry.v,
            op: entry.key,
            owner: `${owner.db}:${owner.uid}`,
            journal: entry.journal,
            seq: entry.seq,
            settled: entry.settled,
            time: entry.time,
            resend: trace.resend,
            intake,
            ready: assurance.registryHash,
            ...(expect && { expect }),
            trace: { trace_id: trace.trace_id, span_id: trace.span_id },
        };
        const { xhr, invalidReply } = createKeyedRequest(() => attempt.rpcId);
        attempt.xhr = xhr;
        this._keyedRequests.set(xhr, attempt);
        this._keyedFlight = attempt;
        this.keyedSending.set({ name, key: entry.key, resend: trace.resend });
        void this._runKeyedRPC(attempt, request.url, params, invalidReply);
        void settled.promise.then(() => {
            if (this._keyedFlight === attempt) {
                this._keyedFlight = null;
                this.keyedSending.set(null);
            }
        });
    }

    async _runKeyedRPC(attempt, url, params, invalidReply) {
        try {
            // Identity confirmation must not replay a guarded request outside the journal.
            const request = (rpc._originalRpc || rpc)(url, params, {
                silent: true,
                xhr: attempt.xhr,
            });
            await Promise.race([request, invalidReply]);
        } catch {
            // Setup can fail before the RPC emits a response event.
        }
        if (!attempt.received) {
            await this._receiveKeyed(attempt, {}, false);
        }
    }

    _classifyKeyed({ entry, xhr, trace }, { error, result }, handler, delivered) {
        const status = xhr.status;
        if (status === 404) {
            return { state: "unavailable", reason: "not_ready" };
        }
        if (!delivered) {
            const reason = error instanceof ConnectionLostError ? "connection_lost" : "ambiguous";
            return { state: "pending", reason };
        }
        if (error?.exceptionName === SESSION_EXPIRED || error?.exceptionName === CHECK_IDENTITY) {
            return {
                state: "paused",
                reason:
                    error.exceptionName === SESSION_EXPIRED ? "session_expired" : "check_identity",
            };
        }
        if (
            result &&
            Object.hasOwn(result, "offline_applied") &&
            result.offline_applied?.key !== entry.key
        ) {
            return { state: "pending", reason: "mismatch" };
        }
        return handler.classify({ entry, error, result, resend: trace.resend });
    }

    async _receiveKeyed(attempt, response, delivered = hasKeyedReply(attempt.xhr)) {
        if (attempt.received) {
            return;
        }
        attempt.received = true;
        const { journal, owner, entry, trace, settled, token } = attempt;
        if (token) {
            let connection;
            if (attempt.replayNotice) {
                if (delivered) {
                    connection = "connected";
                } else if (
                    response.error instanceof ConnectionLostError &&
                    attempt.xhr.status !== 404
                ) {
                    connection = "lost";
                }
            }
            postKeyedSignal(
                owner,
                "watch_end",
                token,
                undefined,
                connection && { connection, observedAt: monotonicTime() }
            );
        }
        const handler = this._keyedHandlers.get(entry.value.name);
        let progress = false;
        try {
            let outcome;
            let active = false;
            let traceWrite;
            try {
                outcome = this._classifyKeyed(attempt, response, handler, delivered);
                active = !this._destroyed && (await isOwnerActive(owner));
                if (active && this._keyedFlight === attempt) {
                    if (outcome.state === "paused" && outcome.reason !== "session_expired") {
                        await this._settleKeyed(attempt, outcome, response, handler);
                    }
                    const connectionLost = outcome.reason === "connection_lost";
                    if (connectionLost) {
                        this.keyedSending.set(null);
                    }
                    if (
                        this._keyedFlight === attempt &&
                        (connectionLost ||
                            (delivered && !["pending", "unavailable"].includes(outcome.state)))
                    ) {
                        this._keyedConfigs.get(entry.value.name)?.onResponse?.(response);
                    }
                    if (connectionLost) {
                        this.setOffline(true);
                    }
                }
            } finally {
                [traceWrite] = await Promise.allSettled([
                    journal.noteTraceOutcome(owner, trace, {
                        outcome: outcome?.reason || outcome?.state || "unresolved",
                        acknowledged: delivered,
                    }),
                ]);
            }
            if (active && !this._destroyed && getBoundOfflineOwner()?.epoch === owner.epoch) {
                if (outcome.reason === "session_expired") {
                    if (this._keyedFlight === attempt) {
                        await endOfflineOwner("session_expired");
                    }
                } else if (["pending", "unavailable"].includes(outcome.state)) {
                    await this._retainKeyed(attempt, outcome);
                } else if (outcome.state !== "paused") {
                    const unrecordedTrace = traceWrite.status === "rejected" ? trace : undefined;
                    progress = await this._settleKeyed(
                        attempt,
                        outcome,
                        response,
                        handler,
                        unrecordedTrace
                    );
                }
            }
        } catch (error) {
            this._reportKeyedFailure(error, "settle");
            this._answerKeyed(entry.key);
        } finally {
            settled.resolve(progress);
        }
    }

    async _retainKeyed(attempt, { state, reason }) {
        if (this._keyedFlight !== attempt) {
            return;
        }
        const { entry, owner, journal, trace } = attempt;
        const name = entry.value.name;
        let refresh;
        if (state === "unavailable") {
            const hold = {
                reason,
                token: trace.attempt,
                ...(reason === "changed" && { v: entry.v }),
            };
            this._holdKeyed(hold);
            await journal.senderHold(owner, hold);
            const config = this._keyedConfigs.get(name);
            if (await isOwnerActive(owner)) {
                await config?.invalidateIntake?.(attempt.assurance);
                if (
                    reason === "changed" &&
                    config?.recovery?.holdToken === hold.token &&
                    config.lastChangedKey !== entry.key &&
                    !this.isOffline()
                ) {
                    config.lastChangedKey = entry.key;
                    refresh = hold.token;
                }
            }
        }
        this._answerKeyed(entry.key);
        this._notifyKeyed(state === "unavailable" ? owner : null);
        if (refresh) {
            void this.revalidateKeyed(name, { replace: true, holdToken: refresh });
        }
    }

    _holdKeyed(hold) {
        this._senderRequested = false;
        for (const config of this._keyedConfigs.values()) {
            if (config.recovery?.holdToken !== hold.token) {
                config.assurance = null;
                config.ticket = null;
                config.check = null;
                config.finish?.();
                config.finish = null;
                this._setKeyedRecovery(config, hold);
            }
        }
    }

    async _settleKeyed(attempt, outcome, { result }, handler, unrecordedTrace) {
        const { owner, entry, journal, trace } = attempt;
        const paused = outcome.state === "paused";
        const current = () => this._keyedFlight === attempt && !this._destroyed;
        if (paused && !current()) {
            return false;
        }
        const awaitingFirst =
            !trace.resend && attempt === this._keyedFlight && this._keyedWaiters.has(entry.key);
        const immediateRefusal = awaitingFirst && outcome.state === "rejected";
        const settlement = immediateRefusal ? { state: "retired" } : outcome;
        const senderHold = paused ? { reason: outcome.reason, token: trace.attempt } : undefined;
        const settled = await journal.settle(owner, entry.key, settlement, {
            rewriteDependency: handler.rewriteDependency,
            project: handler.project,
            senderHold,
            current: paused ? current : undefined,
            unrecordedTrace,
        });
        if (!(await isOwnerActive(owner))) {
            this._answerKeyed(entry.key);
            return false;
        }
        if (!settled) {
            this._answerKeyed(entry.key);
            return !paused;
        }
        if (senderHold && attempt === this._keyedFlight) {
            this._holdKeyed(senderHold);
        }
        let answer;
        if (immediateRefusal) {
            const safeMessage = handler.reason(outcome.reason);
            answer = outcome.businessError
                ? { refused: true, error: outcome.businessError, safeMessage }
                : this._refuseKeyed(safeMessage);
        } else if (
            awaitingFirst &&
            outcome.state === "retired" &&
            !outcome.reason &&
            !result?.offline_applied
        ) {
            answer = { applied: true, result };
        }
        const config = this._keyedConfigs.get(entry.value.name);
        if (settlement.state === "retired") {
            const details =
                !immediateRefusal && !answer?.applied && !outcome.reason && !outcome.withheld
                    ? handler.retirementDetails?.(entry, result)
                    : undefined;
            config?.onRetired?.({ owner, key: entry.key, details });
        }
        this._answerKeyed(entry.key, answer);
        config?.onSettlement?.(entry, outcome, answer);
        const flight = this._keyedFlight;
        if (flight && flight !== attempt && flight.entry.key === entry.key) {
            if (flight.token) {
                postKeyedSignal(owner, "watch_end", flight.token);
            }
            flight.settled.resolve(true);
        }
        if (outcome.state === "retired" && outcome.resId) {
            this.env.bus.trigger("OFFLINE:KEYED_RETIRED", { key: entry.key, resId: outcome.resId });
        }
        const notice =
            config?.settlementNotice &&
            (await config.settlementNotice(owner, entry, outcome, answer?.applied === true));
        this._notifyKeyed(owner, notice);
        return true;
    }

    async _updateScheduledORMList() {
        let table = await this._idb.getAllEntries(OfflinePlugin.ORM_SYNC_TABLE_NAME);
        if (this._destroyed) {
            return;
        }
        if (this._legacyExcludedModels.size) {
            table = table.filter(
                ({ value }) => !excludesLegacyModel(value, this._legacyExcludedModels)
            );
        }
        this._ormToSync.set(
            Object.fromEntries(
                table.map((v) => [v.key, { key: v.key, value: JSON.parse(v.value) }])
            )
        );
    }
}

services.add(OfflinePlugin);

/**
 * -----------------------------------------------------------------------------
 * @todo owl3 migration
 * temporary - to remove when all use of the offline service are removed
 * -----------------------------------------------------------------------------
 *
 * Bridges the legacy `useService("offline")` API to the OfflinePlugin. New code
 * should use `usePlugin(OfflinePlugin)` directly and read the `isOffline()` signal.
 */
export const offlineService = {
    start() {
        const offlinePlugin = usePlugin(OfflinePlugin);
        const offlineService = Object.create(offlinePlugin);
        Object.defineProperty(offlineService, "offline", {
            get() {
                return offlinePlugin.isOffline();
            },
            set(offline) {
                offlinePlugin.setOffline(offline);
            },
        });
        Object.defineProperty(offlineService, "syncingORM", {
            get() {
                return offlinePlugin.syncingORM();
            },
        });
        Object.defineProperty(offlineService, "scheduledORM", {
            get() {
                return offlinePlugin._ormToSync();
            },
        });
        return offlineService;
    },
};

registerPurge(
    async (owner) => {
        const journal = await getOfflineJournal();
        if (await journal?.getOwnerEnd(owner.epoch)) {
            await purgeScopedReadRows(owner);
        }
    },
    { afterOwnerTransition: true }
);

registry.category("services").add("offline", offlineService);
