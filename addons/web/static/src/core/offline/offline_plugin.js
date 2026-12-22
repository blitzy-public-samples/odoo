import {
    markRaw,
    onWillDestroy,
    Plugin,
    signal,
    useEnv,
    useListener,
    usePlugin,
} from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { Crypto, CRYPTO_ALGO } from "@web/core/crypto";
import { DebugModePlugin } from "@web/core/debug_mode_plugin";
import { WarningDialog } from "@web/core/errors/error_dialogs";
import { NonSecureContextError } from "@web/core/errors/non_secure_context_error";
import { _t } from "@web/core/l10n/translation";
import { normalize } from "@web/core/l10n/utils";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import {
    bindOfflineChoiceOwner,
    checkBoundOfflineOwner,
    checkOfflineScope,
    createKeyedRequest,
    endOfflineOwner,
    getActiveOwner,
    getBoundOfflineOwner,
    getOfflineJournal,
    getQueueKey,
    getReadKey,
    getSessionChoiceIdentity,
    hasOfflineChoiceOwner,
    isBoundOfflineChoiceOwner,
    isOwnerActive,
    registerOnlineOwner,
    registerPurge,
    withBoundOfflineOwner,
    withOfflineOwner,
} from "@web/core/offline/offline_scope";
import { ORM } from "@web/core/orm_plugin";
import { registry } from "@web/core/registry";
import { services } from "@web/core/services";
import { Mutex } from "@web/core/utils/concurrency";
import { useService } from "@web/core/utils/hooks";
import { IndexedDB } from "@web/core/utils/indexed_db";
import { user, userBus } from "@web/core/user";
import { escapeRegExp, hashCode } from "@web/core/utils/strings";
import { session } from "@web/session";

const IS_READY = Symbol("ready");
const MANY2X_SEARCH_LIMIT = 8;
const SENDER_LOCK = "offline-keyed-send";
const SESSION_EXPIRED = "odoo.http.session.SessionExpiredException";
const CHECK_IDENTITY = "odoo.http.session.CheckIdentityException";

function ownerNamespace({ db, uid, epoch }) {
    return JSON.stringify([db, uid, epoch]);
}

function choiceLabel(displayName) {
    return typeof displayName === "string" ? displayName.split("\n")[0] : displayName;
}

function busyKey({ db, uid }) {
    return `crm_offline_busy:${db}:${uid}`;
}

function addSearchVisit(visits, search) {
    const updated = { ...visits };
    const previous = updated[search.key];
    delete updated[search.key]; // Move this search to the end for recency ordering.
    updated[search.key] = {
        count: (previous?.count || 0) + 1,
        search: previous?.search || search,
    };
    return updated;
}

export class OfflineUnavailableError extends Error {}

registry.category("error_handlers").add(
    "offlineUnavailableErrorHandler",
    (env, error, originalError) => {
        if (originalError instanceof OfflineUnavailableError) {
            useService("dialog").add(WarningDialog, { message: originalError.message });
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

export class OfflinePlugin extends Plugin {
    static VISITED_UI_TABLE_NAME = "visited-ui-items";
    static VISITED_UI_TABLE_NAME_DEBUG = "visited-ui-items-debug";
    static ORM_SYNC_TABLE_NAME = "orm-to-sync";
    static MANY2X_TABLE_PREFIX = "many2x_";

    static SELECTORS_TO_DISABLE = ["button:not([data-available-offline]):not([disabled])"];

    debugMode = usePlugin(DebugModePlugin);
    env = useEnv();
    orm = usePlugin(ORM);

    _idb = window.isSecureContext
        ? markRaw(new IndexedDB("offline", session.registry_hash + CRYPTO_ALGO))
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
    _visitedTable = signal(null);
    _keyedHandlers = new Map();
    _keyedConfigs = new Map();
    _keyedWaiters = new Map();
    _keyedRequests = new WeakMap();
    _keyedIntakes = 0;
    _legacyExcludedModels = new Map();
    _senderRunning = false;
    _senderRequested = false;
    _keyedFlight = null;
    _destroyed = false;
    keyedRevision = signal(0);
    keyedSending = signal(null);

    _timeout = null; // used to repeatedly ping the server when offline
    _observer = null; // used to detect DOM mutations and disable the UI when offline

    /** whether the connection to the server is currently lost */
    isOffline = signal(false);

    /** whether scheduled ORM calls are currently being synced */
    syncingORM = signal(false);

    /** orm calls that need to be synced once we go back online */
    _ormToSync = signal.Object({});

    /** Visited items for the current read scope. */
    _visited = signal.Object({ [IS_READY]: null });
    _visitedSearches = new Map();
    _visitedMarkerWrites = new Mutex();
    _visitedWrites = new Mutex();

    setup() {
        const handlers = registry.category("offline_handlers");
        this._keyedHandlers = new Map(handlers.getEntries());
        for (const handler of this._keyedHandlers.values()) {
            for (const model of handler.legacyExcludedModels || []) {
                this._legacyExcludedModels.set(model, handler.legacyConnectionLostMessage);
            }
        }
        const unregisterPurge = registerPurge((owner, reason) => {
            if (reason !== "versionchange") {
                void this._idb.invalidate(this._scopedReadTables(owner));
            }
            if (owner.db === session.db && owner.uid === user.userId) {
                this._resetVisited();
                this._stopKeyed();
                if (reason === "versionchange") {
                    browser.location.reload();
                }
            }
        });
        useListener(userBus, "ACTIVE_COMPANIES_CHANGED", () => {
            this._resetVisited();
            if (this.isOffline()) {
                this._visited()[IS_READY] = this._populateVisited();
            } else {
                this._revalidateConfigured({ startedOnly: true });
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
            useListener(rpcBus, "RPC:REQUEST", ({ detail }) => {
                const attempt = this._keyedRequests.get(detail.settings?.xhr);
                if (attempt) {
                    attempt.rpcId = detail.data.id;
                }
            });
        }
        useListener(rpcBus, "RPC:RESPONSE", ({ detail }) => {
            const xhr = detail.settings?.xhr;
            const attempt = xhr && this._keyedRequests.get(xhr);
            if (attempt) {
                if (attempt.rpcId === detail.data.id) {
                    this._receiveKeyed(attempt, detail);
                }
                return;
            }
            this.setOffline(detail.error instanceof ConnectionLostError);
            if (!detail.error) {
                this._wakeOnSuccessfulRPC(detail.data?.id);
            }
        });

        // When the "CLEAR-CACHES" event is triggered, the rpc cache is wiped out, so we must also
        // clear the information about elements that are available offline, as they aren't anymore.
        useListener(rpcBus, "CLEAR-CACHES", () => {
            this._idb.invalidate([
                OfflinePlugin.VISITED_UI_TABLE_NAME,
                OfflinePlugin.VISITED_UI_TABLE_NAME_DEBUG,
                new RegExp(`^${OfflinePlugin.MANY2X_TABLE_PREFIX}`),
                ...this._scopedReadTables().slice(0, 2),
            ]);
            this._resetVisited();
        });

        this._updateScheduledORMList().then(async () => {
            if (!this.isOffline()) {
                // wait a bit for the webclient to be started before synchronizing
                await new Promise((r) => browser.setTimeout(r, 3000));
                this._syncORM();
            }
        });

        onWillDestroy(() => {
            this._destroyed = true;
            unregisterPurge();
            this._stopKeyed();
            this._cleanup();
        });
    }

    /**
     * Sets the offline status. While offline, controls use visits recorded in this tab
     * and react as saved visits load.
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
            let delay = 2000;
            const _checkConnection = async () => {
                if (this.isOffline()) {
                    await this.checkConnection();
                    // exponential backoff, with some jitter
                    delay = delay * 1.5 + 500 * Math.random();
                    this._timeout = browser.setTimeout(_checkConnection, delay);
                }
            };
            this._timeout = browser.setTimeout(_checkConnection, delay);

            // Retrieve the information about visited items from indexeddb.
            this._visited()[IS_READY] = this._populateVisited();
        } else {
            this._visited()[IS_READY] = null;
            this._syncORM();
            this._cleanup();
            this._supersedeKeyedFlight();
            this._revalidateConfigured();
        }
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
                searchReads.set(searchKey, this._readScoped(scope, () => this._idb.read(scope.table, key)));
            }
        }
        const searches = await searchReads.get(searchKey);
        if (!this.isOffline() || !this._matchesReadScope(scope) || searchReads !== this._visitedSearches) {
            return [];
        }
        return Object.values(searches || {})
            .reverse()
            .sort(({ count: c1 }, { count: c2 }) => c2 - c1)
            .map(({ search }) => search);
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
                latest = previous || scope.sessionOnly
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
            const saved = await this._readScoped(scope, async () => {
                if (isMarker) {
                    await this._idb.write(scope.table, key, true);
                    return;
                }
                const visits = await this._idb.read(scope.table, key);
                if (!this._matchesReadScope(scope)) {
                    return;
                }
                const value = addSearchVisit(visits, search);
                available.resolve(value);
                await this._idb.write(scope.table, key, value);
                return value;
            });
            const searchKey = JSON.stringify([scope.table, key]);
            if (saved && searchReads.get(searchKey) === latest && searchReads === this._visitedSearches) {
                searchReads.set(searchKey, Promise.resolve(saved));
            }
        });
        const owner = getBoundOfflineOwner();
        const pendingScope = owner
            ? recordVisit({ owner, generation: this._readGeneration, table: this._readTable(owner) })
            : this._getReadScope().then(recordVisit);
        try {
            await saving;
        } finally {
            available?.resolve();
        }
    }

    // -------------------------------------------------------------------------
    // ORM Offline
    // -------------------------------------------------------------------------

    scheduleORM(model, method, args, kwargs, options) {
        if (this._legacyExcludedModels.has(model)) {
            throw new OfflineUnavailableError(
                this._legacyExcludedModels.get(model) ??
                    _t("This change needs a connection. It was not saved.")
            );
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
    _many2XSessionChoices = null;

    async cacheMany2XSearch(resModel, result) {
        if (!this._ownerBackedReads) {
            const models = this._many2XChoicesForSession();
            if (models && !this.isOffline()) {
                const records = models.get(resModel) || new Map();
                for (const { id, display_name } of result) {
                    records.set(id, choiceLabel(display_name));
                }
                models.set(resModel, records);
            }
            return;
        }
        const key = this._many2XWriteKey(resModel);
        const writes = this._many2XWrites.get(key) || new Set();
        const saving = this._writeMany2X(resModel, result);
        writes.add(saving);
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

    _many2XChoicesForSession() {
        const identity = this._crypto && !this._destroyed && getSessionChoiceIdentity();
        if (!identity) {
            this._many2XSessionChoices = null;
            return null;
        }
        const key = JSON.stringify([identity, user.context.allowed_company_ids, this._readGeneration]);
        if (this._many2XSessionChoices?.key !== key) {
            this._many2XSessionChoices = { key, models: new Map() };
        }
        return this._many2XSessionChoices.models;
    }

    async _writeMany2X(resModel, result) {
        const scope = await this._getMany2XScope(resModel);
        const crypto = scope && this._matchesReadScope(scope) && (this._crypto || (await this._getReadCrypto()));
        if (!crypto) {
            return;
        }
        const values = await this._encryptAndFormat(result, crypto);
        if (await this._isReadScopeCurrent(scope)) {
            await this._idb.write(scope.table, values);
        }
    }

    async searchMany2XRecords(resModel, name) {
        const search = normalize(name);
        if (!this._ownerBackedReads) {
            const records = this._many2XChoicesForSession()?.get(resModel);
            return [...(records || [])]
                .sort(([id1], [id2]) => id1 - id2)
                .filter(([, label]) => !search || normalize(label).includes(search))
                .slice(0, MANY2X_SEARCH_LIMIT)
                .map(([id, display_name]) => ({ id, display_name }));
        }
        const records = await this._readMany2X(resModel, async (table, crypto) => {
            if (!search) {
                const results = await this._idb.search(table, () => true, MANY2X_SEARCH_LIMIT);
                return results && this._decryptAndFormat(results, crypto);
            }
            const displayNames = [];
            const results = await this._idb.search(table, async (value) => {
                const displayName = await crypto.decrypt(value);
                if (normalize(displayName).includes(search)) {
                    displayNames.push(displayName);
                    return true;
                }
                return false;
            }, MANY2X_SEARCH_LIMIT);
            return results?.map(({ key }, index) => ({ id: Number(key), display_name: displayNames[index] }));
        });
        return this._destroyed ? [] : records;
    }

    async readMany2XRecords(resModel, resIds) {
        if (!this._ownerBackedReads) {
            const records = this._many2XChoicesForSession()?.get(resModel);
            return resIds.map((id) => ({ id, display_name: records?.get(id) }));
        }
        const records = await this._readMany2X(resModel, async (table, crypto) => {
            const results = await this._idb.read(table, resIds);
            return results && this._decryptAndFormat(results, crypto);
        });
        return this._destroyed ? resIds.map((id) => ({ id, display_name: undefined })) : records;
    }

    async _readMany2X(resModel, read) {
        const writes = this._many2XWrites.get(this._many2XWriteKey(resModel));
        const settling = writes && Promise.allSettled(writes);
        const scope = await this._getMany2XScope(resModel);
        if (!scope || !this._matchesReadScope(scope)) {
            return;
        }
        const crypto = this._crypto || (await this._getReadCrypto());
        if (settling) {
            await settling;
        }
        if (!crypto || !this._matchesReadScope(scope)) {
            return;
        }
        const ownerActive = checkBoundOfflineOwner(scope.owner, { snapshot: true });
        let records;
        try {
            records = await read(scope.table, crypto);
        } catch (error) {
            if ((await ownerActive) && this._matchesReadScope(scope)) {
                throw error;
            }
            return;
        }
        return (await ownerActive) && this._matchesReadScope(scope) && isBoundOfflineChoiceOwner(scope.owner)
            ? records
            : undefined;
    }

    _many2XWriteKey(model) {
        return JSON.stringify([this._readGeneration, model]);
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
    }

    async _decryptAndFormat(offlineRes, crypto) {
        return Promise.all(
            offlineRes.map(async ({ key, value }) => ({
                id: Number(key),
                display_name: value ? await crypto.decrypt(value) : undefined,
            }))
        );
    }

    async _encryptAndFormat(ormResult, crypto) {
        const encryptedRes = [];
        for (const r of ormResult) {
            const value = await crypto.encrypt(choiceLabel(r.display_name));

            encryptedRes.push({ key: r.id, value });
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
     * @param {number} [params.resId] the record id, when viewType is "form"
     * @returns string
     */
    _generateKey(actionId, viewType, resId, { db, uid }) {
        return JSON.stringify({ db, uid, action: actionId, viewType, resId });
    }

    _scopedReadTables(owner) {
        const prefixes = [
            OfflinePlugin.VISITED_UI_TABLE_NAME,
            OfflinePlugin.VISITED_UI_TABLE_NAME_DEBUG,
            OfflinePlugin.MANY2X_TABLE_PREFIX,
        ];
        return prefixes.map((prefix) => {
            const scope = owner ? `:${ownerNamespace(owner)}:` : ":";
            return new RegExp(`^${escapeRegExp(prefix + scope)}`);
        });
    }

    _resetVisited() {
        this._readGeneration++;
        this._visitedTable.set(null);
        this._visited.set({ [IS_READY]: null });
        this._visitedSearches = new Map();
    }

    _readTable(owner, model) {
        const scope = `:${ownerNamespace(owner)}:`;
        if (model === undefined) {
            return this._visitedUITable() + scope;
        }
        const companies = user.context.allowed_company_ids || [];
        return OfflinePlugin.MANY2X_TABLE_PREFIX + scope + JSON.stringify([model, companies]);
    }

    async _getReadScope() {
        if (!browser.isSecureContext) {
            return null;
        }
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
            (sessionOnly ? Boolean(getSessionChoiceIdentity()) : isBoundOfflineChoiceOwner(owner)) &&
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
        const value = await withBoundOfflineOwner(scope.owner, () => this._matchesReadScope(scope) && fn());
        return this._matchesReadScope(scope) ? value : undefined;
    }

    async _getReadCrypto() {
        if (this._crypto) {
            return this._crypto;
        }
        const key = await getReadKey();
        return key ? new Crypto(key) : null;
    }

    async _populateVisited() {
        if (!this._ownerBackedReads) {
            return;
        }
        const searchReads = this._visitedSearches;
        const scope = await this._getReadScope();
        if (!this.isOffline() || !scope || searchReads !== this._visitedSearches) {
            return;
        }
        const keys = await this._readScoped(scope, () => this._idb.getAllKeys(scope.table));
        if (!this.isOffline() || !keys || searchReads !== this._visitedSearches || !this._matchesReadScope(scope)) {
            return;
        }
        const visits = keys
            .map((key) => JSON.parse(key))
            .filter(({ db, uid }) => db === scope.owner.db && uid === scope.owner.uid);
        this._recordVisited(scope, this._visited(), visits);
    }

    _recordVisited(scope, visited, visits) {
        if (this._visitedTable()?.table !== scope.table) {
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
        if (!window.isSecureContext) {
            return;
        }

        // Only one tab can execute this block at a time
        // This can only be done in a secure context
        await navigator.locks.request("db-sync", async () => {
            this.syncingORM.set(true);
            await this._updateScheduledORMList();

            for (const [index, { key, value }] of Object.values(this._ormToSync())
                .filter(({ value }) => !value.extras.error)
                .sort((s1, s2) => s1.value.extras.timeStamp - s2.value.extras.timeStamp)
                .entries()) {
                if (index !== 0) {
                    await new Promise((r) => browser.setTimeout(r, 1000)); // Waits 1 second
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

    /** The callback returns readiness only after it revalidates CRM data for the authenticated scope. */
    configureKeyed(name, { revalidate, prepareQueueKey, onRetired }) {
        this._keyedConfigs.set(name, { revalidate, prepareQueueKey, onRetired });
    }

    isKeyedFirstAttempt(key) {
        this.keyedRevision();
        return this._keyedWaiters.has(key);
    }

    getKeyedReadiness(name) {
        return this._keyedConfigs.get(name)?.assurance;
    }

    async revalidateKeyed(name, { replace = false, previousHash, resume = false } = {}) {
        const config = this._keyedConfigs.get(name);
        if (!config || this.isOffline() || this._destroyed) {
            return null;
        }
        if (config.check && !replace) {
            return config.check;
        }
        config.assurance = null;
        const ticket = (config.ticket = {});
        const check = this._checkKeyedScope(config, ticket, { previousHash, resume });
        config.check = check;
        try {
            return await check;
        } finally {
            if (config.ticket === ticket) {
                config.check = null;
            }
        }
    }

    async _checkKeyedScope(config, ticket, { previousHash, resume }) {
        try {
            await registerOnlineOwner();
            const scope = await checkOfflineScope();
            if (!scope) {
                return null;
            }
            const readiness = await config.revalidate(scope);
            const { owner, registryHash } = scope;
            if (
                config.ticket !== ticket ||
                !readiness?.ready ||
                readiness.registryHash !== registryHash ||
                registryHash === previousHash
            ) {
                return null;
            }
            if (resume || config.startedEpoch !== owner.epoch) {
                const journal = await getOfflineJournal();
                await journal.markInterrupted(owner);
                await journal.resume(owner);
                config.startedEpoch = owner.epoch;
            }
            const ownerActive = await isOwnerActive(owner);
            if (!ownerActive || this._destroyed || this.isOffline() || config.ticket !== ticket) {
                return null;
            }
            config.assurance = { ...readiness, owner, registryHash };
            config.awaitingGuard = null;
            this._notifyKeyed();
            this._wakeKeyed();
            return config.assurance;
        } catch (error) {
            if (!this._destroyed && error instanceof ConnectionLostError) {
                this.setOffline(true);
            }
            return null;
        }
    }

    submit(name, op) {
        const handler = this._keyedHandlers.get(name);
        const prepared = handler?.prepare(op);
        return this._intakeKeyed(name, prepared && JSON.parse(JSON.stringify(prepared)), {
            offline: op.intake === "offline",
            onQueued: op.onQueued,
            policy: op.policy,
            allowUnprotected: op.allowUnprotected,
        });
    }

    async _intakeKeyed(name, prepared, { offline, onQueued, policy, allowUnprotected } = {}) {
        const config = this._keyedConfigs.get(name);
        const assurance = config?.assurance;
        if (!prepared || !browser.navigator.locks || this._destroyed) {
            return this._refuseKeyed(_t("The server can't receive offline changes yet."));
        }
        const handler = this._keyedHandlers.get(name);
        const { creates, dependency, ...value } = prepared;
        const invalid = handler.validateIntake?.(value);
        if (invalid) {
            return this._refuseKeyed(invalid);
        }
        const intake = offline || this.isOffline() ? "offline" : "online";
        const eligibility = assurance
            ? handler.checkEligibility?.(value, assurance, intake, policy)
            : _t("The server can't receive offline changes yet.");
        if (eligibility) {
            return allowUnprotected && intake === "online"
                ? { ...this._refuseKeyed(eligibility), ineligible: true }
                : this._refuseKeyed(eligibility);
        }
        const { owner } = assurance;
        const key = busyKey(owner);
        const onBusy = () => browser.localStorage.setItem(key, "1");
        const assured = () => !this._destroyed && config.assurance === assurance;
        let entry;
        this._keyedIntakes++;
        try {
            onBusy();
            const journal = await getOfflineJournal();
            if (!(await getQueueKey())) {
                await config.prepareQueueKey?.(assurance);
            }
            entry = await journal.intake(
                owner,
                { value: { ...value, name, intake }, creates, dependency },
                { assured, onBusy, rewriteDependency: handler.rewriteDependency }
            );
        } catch (error) {
            this._wakeKeyed();
            return this._refuseKeyed(
                error.code === "not_ready"
                    ? _t("The server can't receive offline changes yet.")
                    : _t("This change could not be saved on this device. It was not sent.")
            );
        } finally {
            this._keyedIntakes--;
        }
        if (!(await isOwnerActive(owner))) {
            return { queued: true };
        }
        const wait =
            !entry.hadBacklog && entry.state === "pending" && assured() && !this.isOffline() && !offline;
        const caller = wait ? Promise.withResolvers() : null;
        if (caller) {
            this._keyedWaiters.set(entry.key, caller.resolve);
        }
        this._notifyKeyed();
        this._wakeKeyed();
        const result = caller ? await caller.promise : { queued: true };
        if (result.queued && onQueued && (await isOwnerActive(owner))) {
            onQueued(entry);
        }
        return result;
    }

    _refuseKeyed(message) {
        return { refused: true, error: new OfflineUnavailableError(message) };
    }

    async keyedEntries(name) {
        const owner = await getActiveOwner();
        if (!owner || !(await getQueueKey())) {
            return [];
        }
        const journal = await getOfflineJournal();
        try {
            const entries = await journal.list(owner);
            return (await isOwnerActive(owner)) ? entries.filter(({ value }) => value.name === name) : [];
        } catch (error) {
            if (await isOwnerActive(owner)) {
                throw error;
            }
            return [];
        }
    }

    async discardKeyed(name, key) {
        const entry = (await this.keyedEntries(name)).find((candidate) => candidate.key === key);
        const owner = getBoundOfflineOwner();
        if (!owner || !entry || !["rejected", "blocked"].includes(entry.state)) {
            return false;
        }
        const journal = await getOfflineJournal();
        const discarded = await journal.discard(owner, key);
        if (discarded && (await isOwnerActive(owner))) {
            this._notifyKeyed();
            this._wakeKeyed();
        }
        return discarded;
    }

    async retryKeyed(name, key) {
        const entry = (await this.keyedEntries(name)).find((candidate) => candidate.key === key);
        if (entry?.state !== "rejected" || !(await isOwnerActive(entry))) {
            return this._refuseKeyed(_t("This change can't be sent again."));
        }
        const handler = this._keyedHandlers.get(name);
        if (entry.reason === "create_withheld" || handler.canRetry?.(entry) === false) {
            return this._refuseKeyed(handler.reason(entry.reason));
        }
        return this._intakeKeyed(name, { ...entry.value, creates: entry.creates, dependency: entry.dependency });
    }

    _notifyKeyed() {
        this.keyedRevision.set(this.keyedRevision() + 1);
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
            this._answerKeyed(attempt.entry.key);
            attempt.settled.resolve(false);
            this._keyedFlight = null;
            this.keyedSending.set(null);
        }
    }

    _stopKeyed() {
        for (const config of this._keyedConfigs.values()) {
            config.assurance = null;
            config.awaitingGuard = null;
            config.ticket = null;
            config.check = null;
        }
        this._supersedeKeyedFlight();
        for (const key of this._keyedWaiters.keys()) {
            this._answerKeyed(key);
        }
        this._notifyKeyed();
    }

    _revalidateConfigured({ startedOnly = false } = {}) {
        for (const [name, config] of this._keyedConfigs) {
            if (!startedOnly || config.check || config.startedEpoch) {
                void this.revalidateKeyed(name, { replace: true });
            }
        }
    }

    _wakeOnSuccessfulRPC(id) {
        if (id > this._keyedFlight?.rpcId && !this._keyedFlight.received) {
            this._supersedeKeyedFlight();
            this._wakeKeyed();
        }
        for (const [name, config] of this._keyedConfigs) {
            if (Number.isInteger(config.awaitingGuard) && id > config.awaitingGuard) {
                void this.revalidateKeyed(name);
            }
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
        } catch {
            this._senderRequested = false;
        } finally {
            this._senderRunning = false;
            if (this._senderRequested && !this._destroyed && !this.isOffline()) {
                this._wakeKeyed();
            } else {
                for (const key of this._keyedWaiters.keys()) {
                    this._answerKeyed(key);
                }
            }
        }
    }

    async _drainKeyed() {
        try {
            const owner = await getActiveOwner();
            const journal = owner && (await getOfflineJournal());
            while (journal && !this.isOffline() && !this._destroyed && (await isOwnerActive(owner))) {
                const entry = await journal.next(owner);
                if (!entry) {
                    const key = busyKey(owner);
                    if (!this._keyedIntakes && browser.localStorage.getItem(key)) {
                        await journal.clearIfEmpty(owner, () => browser.localStorage.removeItem(key));
                    }
                    return;
                }
                if (!(await this._sendKeyed(journal, owner, entry))) {
                    return;
                }
            }
        } catch {
            // A failed journal read leaves the work to the next sender wakeup.
        }
    }

    async _sendKeyed(journal, owner, entry) {
        const config = this._keyedConfigs.get(entry.value.name);
        const assurance = config?.assurance;
        if (!assurance || assurance.owner.epoch !== owner.epoch) {
            return false;
        }
        const trace = await journal.startTrace(owner, entry.key);
        if (!trace) {
            return true;
        }
        const attempt = { journal, owner, entry, trace, assurance, settled: Promise.withResolvers() };
        const started = await withOfflineOwner(owner, () => {
            if (this.isOffline() || this._destroyed || config.assurance !== assurance) {
                return false;
            }
            this._dispatchKeyed(attempt);
            return true;
        });
        if (!started && !attempt.xhr) {
            await journal.finishTrace(owner, trace.attempt, { outcome: "interrupted" });
            return false;
        }
        return attempt.settled.promise;
    }

    _dispatchKeyed(attempt) {
        const { entry, owner, trace, assurance, settled } = attempt;
        const { intake, expect, request, name } = entry.value;
        const params = { ...request.params };
        if (trace.resend && params.kwargs) {
            params.kwargs = { ...params.kwargs };
            const { specification } = params.kwargs;
            if (specification && typeof specification === "object" && !Array.isArray(specification)) {
                params.kwargs.specification = {};
            }
            delete params.kwargs.next_id;
        }
        params.offline = {
            v: 1,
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
        const xhr = (attempt.xhr = createKeyedRequest(() => attempt.rpcId));
        this._keyedRequests.set(xhr, attempt);
        this._keyedFlight = attempt;
        this.keyedSending.set({ name, key: entry.key, resend: trace.resend });
        // Identity confirmation must not replay a guarded request outside the journal.
        (rpc._originalRpc || rpc)(request.url, params, { silent: true, xhr }).then(
            (result) => {
                if (attempt.rpcId === undefined) {
                    this._receiveKeyed(attempt, { result });
                }
            },
            (error) => {
                if (attempt.rpcId === undefined) {
                    this._receiveKeyed(attempt, { error });
                }
            }
        );
        void settled.promise.then(() => {
            if (this._keyedFlight === attempt) {
                this._keyedFlight = null;
                this.keyedSending.set(null);
            }
        });
    }

    _classifyKeyed({ entry, xhr, trace }, { error, result }, handler) {
        const status = xhr.status;
        if (status === 404) {
            return { state: "unavailable", reason: "not_ready" };
        }
        if (error instanceof ConnectionLostError) {
            return { state: "pending", reason: "connection_lost" };
        }
        if (error?.exceptionName === SESSION_EXPIRED || error?.exceptionName === CHECK_IDENTITY) {
            return {
                state: "paused",
                reason: error.exceptionName === SESSION_EXPIRED ? "session_expired" : "check_identity",
            };
        }
        if (result?.offline_applied && result.offline_applied.key !== entry.key) {
            return { state: "pending", reason: "mismatch" };
        }
        return handler.classify({ entry, error, result, status, resend: trace.resend });
    }

    async _receiveKeyed(attempt, response) {
        if (attempt.received) {
            return;
        }
        attempt.received = true;
        const { journal, owner, entry, trace, settled } = attempt;
        const handler = this._keyedHandlers.get(entry.value.name);
        let progress = false;
        try {
            const outcome = this._classifyKeyed(attempt, response, handler);
            await journal.finishTrace(owner, trace.attempt, {
                outcome: outcome.reason || outcome.state,
                acknowledged: ["retired", "rejected"].includes(outcome.state),
            });
            if (!this._destroyed && (await isOwnerActive(owner))) {
                if (["pending", "unavailable"].includes(outcome.state)) {
                    this._retainKeyed(attempt, outcome);
                } else {
                    progress = await this._settleKeyed(attempt, outcome, response, handler);
                }
            }
        } catch {
            this._answerKeyed(entry.key);
        } finally {
            if (response.error?.exceptionName === SESSION_EXPIRED && (await isOwnerActive(owner))) {
                await endOfflineOwner("session_expired");
            }
            settled.resolve(progress);
        }
    }

    _retainKeyed(attempt, { state, reason }) {
        if (this._keyedFlight !== attempt) {
            return;
        }
        const { entry, assurance, rpcId } = attempt;
        const name = entry.value.name;
        const config = this._keyedConfigs.get(name);
        this._answerKeyed(entry.key);
        if (state === "pending") {
            this.setOffline(true);
        } else if (config?.assurance === assurance) {
            config.assurance = null;
            config.awaitingGuard = rpcId;
            if (reason === "changed") {
                void this.revalidateKeyed(name, { previousHash: assurance.registryHash });
            }
        }
        this._notifyKeyed();
    }

    async _settleKeyed(attempt, outcome, { result }, handler) {
        const { owner, entry, journal, trace } = attempt;
        if (outcome.state === "paused" && attempt !== this._keyedFlight) {
            return false;
        }
        const awaitingFirst =
            !trace.resend && attempt === this._keyedFlight && this._keyedWaiters.has(entry.key);
        const immediateRefusal = awaitingFirst && outcome.state === "rejected";
        const settlement = immediateRefusal ? { state: "retired" } : outcome;
        const settled = await journal.settle(owner, entry.key, settlement, {
            rewriteDependency: handler.rewriteDependency,
        });
        if (!settled || !(await isOwnerActive(owner))) {
            this._answerKeyed(entry.key);
            return false;
        }
        let answer;
        if (immediateRefusal) {
            const safeMessage = handler.reason(outcome.reason);
            answer = outcome.businessError
                ? { refused: true, error: outcome.businessError, safeMessage }
                : this._refuseKeyed(safeMessage);
        } else if (awaitingFirst && outcome.state === "retired" && !outcome.reason && !result?.offline_applied) {
            answer = { applied: true, result };
        }
        if (settlement.state === "retired") {
            const config = this._keyedConfigs.get(entry.value.name);
            const details =
                !immediateRefusal && !answer?.applied && !outcome.reason && !outcome.withheld
                    ? handler.retirementDetails?.(entry, result)
                    : undefined;
            config?.onRetired?.({ owner, key: entry.key, details });
        }
        this._answerKeyed(entry.key, answer);
        const flight = this._keyedFlight;
        if (flight && flight !== attempt && flight.entry.key === entry.key) {
            flight.settled.resolve(true);
        }
        if (outcome.state === "retired" && outcome.resId) {
            this.env.bus.trigger("OFFLINE:KEYED_RETIRED", { key: entry.key, resId: outcome.resId });
        }
        this._notifyKeyed();
        return outcome.reason !== "session_expired";
    }

    async _updateScheduledORMList() {
        const table = await this._idb.getAllEntries(OfflinePlugin.ORM_SYNC_TABLE_NAME);
        this._ormToSync.set(
            Object.fromEntries(
                table
                    .map(({ key, value }) => ({ key, value: JSON.parse(value) }))
                    .filter(({ value }) => !this._legacyExcludedModels.has(value.model))
                    .map((entry) => [entry.key, entry])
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

registry.category("services").add("offline", offlineService);
