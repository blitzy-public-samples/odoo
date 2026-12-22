import { effect, markRaw, onWillDestroy, proxy, useListener, usePlugin } from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { isDisplayStandalone } from "@web/core/browser/feature_detection";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    getActiveOwner,
    getBoundOfflineOwner,
    getOfflineBootEpoch,
    getOfflineJournal,
    getOfflineWorkerScope,
    isOwnerActive,
    precacheOfflineShell,
    prepareQueueKey,
    registerOnlineOwner,
    registerPurge,
    setOfflineBootReady,
} from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { user, userBus } from "@web/core/user";
import { session } from "@web/session";
import { getCrmOfflineBootNotice } from "./crm_offline_boot_check";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
    getCrmOfflineCapability,
    getCrmOfflineFieldDecision,
    getCrmOfflineWriteRoute,
} from "./crm_offline_capabilities";
import { getCrmOfflineControlReasons, installCrmOfflineGate, PENDING_ARTICLE } from "./crm_offline_gate";
import {
    canRetryCrmOperation,
    CRM_OFFLINE_HANDLER as HANDLER,
    crmOfflineOperations,
} from "./crm_offline_operations";
import { formatSavedAge, getCrmOfflineReason } from "./crm_offline_reasons";
import { nextHistoryRequestOrder, openCrmOfflineStore } from "./crm_offline_store";

const CRM_SCOPE = "/scoped_app/crm";
const LEAD = "crm.lead";
const PIPELINE = "crm.crm_lead_action_pipeline";
const ID_BATCH = 100;
const REFRESH_BATCH = 8;
const PRIME_LIMIT = 200;
const SESSION_ERRORS = new Set([
    "odoo.http.session.SessionExpiredException",
    "odoo.http.session.CheckIdentityException",
]);
const LEAD_ERRORS = new Set(["odoo.exceptions.AccessError", "odoo.exceptions.MissingError"]);
const STATE_ACTIONS = new Set(["won", "restore", "lost", "archive", "unarchive", "delete"]);
const MARKED_CONTROLS = new Set([
    A.WON,
    A.RESTORE,
    A.LOST,
    A.STATUSBAR_STAGE,
    A.NOTE,
    A.ACTIVITY_DONE,
]);
const EDIT_CONTROLS = new Set([
    A.STAGE_MOVE,
    A.STATUSBAR_STAGE,
    A.KANBAN_PRIORITY,
    A.KANBAN_SALESPERSON,
]);
const READ_LISTS = ["stages", "lostReasons", "salespeople"];
const WRITE_ACTIONS = {
    action_archive: A.ARCHIVE,
    action_unarchive: A.UNARCHIVE,
    action_set_won_rainbowman: A.WON,
    action_restore: A.RESTORE,
    web_unlink: A.DELETE,
};

registry.category("offline_handlers").add(HANDLER, {
    ...crmOfflineOperations,
    legacyConnectionLostMessage: getCrmOfflineReason("unprotected_write"),
});

function companyIds() {
    return user.context.allowed_company_ids ?? [];
}

function sameCompanies(left, right) {
    return left?.length === right.length && right.every((id, index) => left[index] === id);
}

function entryCompanies({
    value: {
        request: { params },
    },
}) {
    return (params.kwargs?.context ?? params.context)?.allowed_company_ids;
}

function matchesOwner(owner) {
    return (
        owner && owner.db === session.db && owner.uid === user.userId && owner.state === "active"
    );
}

function trustedReport(ready, registryHash) {
    return (
        ready?.v === 1 &&
        ready.registry_hash === registryHash &&
        Array.isArray(ready.unsafe_paths) &&
        Array.isArray(ready.onchange_fields) &&
        typeof ready.access_signature === "string"
    );
}

function operationFacts(op) {
    const { kind, params, dependency, activityThread } = op;
    const { method, args, kwargs } = params;
    const ids =
        params.lead_ids ??
        (kind === "message_post"
            ? [params.thread_id]
            : activityThread
            ? [activityThread.id]
            : args[0]);
    const context = kwargs?.context ?? params.context;
    if (dependency) {
        return { action: A.PENDING_STAGE_MOVE, ids, context };
    }
    if (kind === "lost" || kind === "message_post" || activityThread) {
        const action = kind === "lost" ? A.LOST : activityThread ? A.ACTIVITY_DONE : A.NOTE;
        return { action, ids, context };
    }
    if (WRITE_ACTIONS[method]) {
        return { action: WRITE_ACTIONS[method], ids, context };
    }
    return { action: ids.length ? A.FORM_SAVE : A.FORM_CREATE, ids, context };
}

function isCrmResponse({ data }) {
    const { model, thread_model, fetch_params: requests } = data.params;
    return (
        model === LEAD ||
        thread_model === LEAD ||
        requests?.some?.((request) => Array.isArray(request) && request[1]?.thread_model === LEAD)
    );
}

function bootResources() {
    return [
        ...new Set(browser.performance.getEntriesByType("resource").map(({ name }) => name)),
    ].filter((name) => {
        const url = new URL(name);
        return (
            url.origin === browser.location.origin &&
            /^\/(?:[\w]+\/static\/|web\/assets\/)/.test(url.pathname) &&
            !url.pathname.includes(".assets_backend_lazy") &&
            !url.pathname.includes("/views/forecast_graph/") &&
            !url.pathname.includes("/views/forecast_pivot/")
        );
    });
}

function sourceAge(source, savedAt) {
    return source === "network" ? null : savedAt;
}

export const crmOfflineService = {
    dependencies: ["action", "mail.store", "menu", "orm", "pwa", "ui"],
    start(env, services) {
        const crmOffline = new CrmOfflineCoordinator(env, services, usePlugin(OfflinePlugin));
        env.crmOffline = crmOffline;
        crmOffline.start();
        return crmOffline;
    },
};

class CrmOfflineCoordinator {
    constructor(env, { action, "mail.store": mail, menu, orm, pwa, ui }, offline) {
        this.env = env;
        this.action = action;
        this.mail = mail;
        this.menu = menu;
        this.offline = offline;
        this.orm = orm.silent;
        this.pwa = pwa;
        this.ui = ui;
        this.state = proxy({
            ownerActive: false,
            checking: false,
            awaitingScope: false,
            readRevision: 0,
            crmLost: false,
            bootOffline: getOfflineBootEpoch() !== null,
            availability: false,
            keyAvailable: false,
            reason: "",
            persistence: null,
            evicted: false,
            pauseReason: null,
            entries: [],
            lists: {},
            ages: {},
            historyControls: null,
            pipelines: [],
            leadIds: new Set(),
            revokedLeadIds: new Set(),
        });
        this.secureContext = browser.isSecureContext;
        this.strictDurability = "durability" in (browser.IDBTransaction?.prototype ?? {});
        this.generation = 0;
        this.loads = new Map();
        this.companySelection = companyIds();
    }

    start() {
        this.offline.configureKeyed(HANDLER, {
            revalidate: (scope) => this.revalidate(scope),
            prepareQueueKey: (assurance) => this.ensureQueueKey(assurance),
            onRetired: (retirement) => this.onKeyedRetired(retirement),
        });
        const removePurge = registerPurge((owner) => this.onOwnerEnded(owner));
        useListener(userBus, "ACTIVE_COMPANIES_CHANGED", () => this.onCompaniesChanged());
        useListener(rpcBus, "RPC:REQUEST", ({ detail }) => {
            if (detail.url === "/web/session/identity/check" && detail.data.params.type) {
                this.identityAttempt = detail.data.id;
            }
        });
        useListener(rpcBus, "RPC:RESPONSE", ({ detail }) => this.onResponse(detail));
        useListener(rpcBus, "CLEAR-CACHES", () => this.onCacheClear());
        const onActionChange = () => queueMicrotask(() => this.syncGate());
        useListener(this.env.bus, "ACTION_MANAGER:UPDATE", onActionChange);
        useListener(this.env.bus, "ACTION_MANAGER:UI-UPDATED", onActionChange);
        let wasOffline = this.offline.isOffline();
        const stopGateEffect = effect(() => {
            const offline = this.offline.isOffline();
            if (offline) {
                this.startInitialization?.();
            }
            if (wasOffline && !offline) {
                if (this.ownerActive) {
                    this.state.awaitingScope = true;
                } else if (!this.secureContext && !this.owner) {
                    this.state.crmLost = false;
                }
            }
            wasOffline = offline;
            this.syncGate();
        });
        const stopQueueEffect = effect(() => {
            const revision = this.offline.keyedRevision();
            if (this.ownerActive) {
                void this.refreshEntries(revision);
            }
        });
        onWillDestroy(() => {
            this.disposed = true;
            this.startInitialization?.();
            this.retireLoads();
            this.removeGate?.();
            removePurge();
            stopGateEffect();
            stopQueueEffect();
        });
        if (this.state.bootOffline || this.isPhoneOrApp() || this.isDegraded()) {
            this.initializationTask = this.initialize();
        } else {
            this.desktopInitializing = true;
            this.initializationTask = new Promise((resolve, reject) => {
                this.startInitialization = () => {
                    this.startInitialization = null;
                    if (this.disposed) {
                        resolve();
                    } else {
                        this.initialize().then(resolve, reject);
                    }
                };
            }).finally(() => {
                this.desktopInitializing = false;
            });
            useListener(this.env.bus, "WEB_CLIENT_READY", () => this.scheduleDesktopInitialization());
        }
    }

    scheduleDesktopInitialization() {
        if (!this.startInitialization || this.desktopIdleScheduled) {
            return;
        }
        this.desktopIdleScheduled = true;
        const initialize = () => this.startInitialization?.();
        if (browser.requestIdleCallback) {
            browser.requestIdleCallback(initialize);
        } else {
            queueMicrotask(initialize);
        }
    }

    get initialization() {
        this.scheduleDesktopInitialization();
        return this.initializationTask;
    }

    get ownerActive() {
        return this.state.ownerActive && this.owner?.epoch === getBoundOfflineOwner()?.epoch;
    }

    isCrmApp() {
        return (
            this.pwa.isScopedApp && isDisplayStandalone() && getOfflineWorkerScope() === CRM_SCOPE
        );
    }

    isPhoneOrApp() {
        return this.ui.isSmall || this.isCrmApp();
    }

    isDegraded() {
        return this.state.bootOffline || this.state.crmLost || this.offline.isOffline();
    }

    async initialize() {
        if (this.state.bootOffline) {
            this.offline.setOffline(true);
        }
        const owner = await (this.state.bootOffline ? getActiveOwner() : registerOnlineOwner());
        if (!matchesOwner(owner) || this.disposed || !(await isOwnerActive(owner))) {
            return;
        }
        this.owner = owner;
        this.state.ownerActive = true;
        if (this.state.bootOffline) {
            this.state.reason = getCrmOfflineBootNotice(owner);
        }
        this.state.availability = Boolean(await getOfflineJournal());
        if (!this.state.bootOffline && this.isCrmApp() && browser.navigator.serviceWorker) {
            void this.registerScopedWorker(browser.navigator.serviceWorker);
        }
        const store = await this.getStore();
        if (store && this.ownerActive) {
            await this.refreshSavedFacts(store, this.generation);
        }
        if (!this.state.bootOffline && this.isPhoneOrApp()) {
            await this.offline.revalidateKeyed(HANDLER);
        }
    }

    getStore() {
        if (!this.ownerActive || !this.companySelection.length) {
            return null;
        }
        this.storeTask ??= openCrmOfflineStore({
            owner: this.owner,
            getCompanyIds: companyIds,
        });
        return this.storeTask;
    }

    canUseSavedData() {
        return (
            this.ownerActive &&
            !this.state.checking &&
            !this.state.awaitingScope &&
            this.isDegraded() &&
            !this.revokedSelection
        );
    }

    canStageNetworkCapture() {
        return this.desktopInitializing && !this.disposed && !this.isDegraded() && !this.isPhoneOrApp();
    }

    canCapture() {
        return (
            (this.ownerActive || this.canStageNetworkCapture()) &&
            !this.state.checking &&
            !this.state.awaitingScope &&
            !this.isDegraded() &&
            !this.revokedSelection &&
            (!this.isPhoneOrApp() || this.checkedCompanies)
        );
    }

    isCurrent(generation) {
        return (
            !this.disposed &&
            this.ownerActive &&
            generation === this.generation &&
            sameCompanies(this.companySelection, companyIds())
        );
    }

    retireLoads() {
        this.generation++;
        this.loads.clear();
        this.state.ages = {};
        this.state.historyControls = null;
    }

    beginLoad(channel = "view") {
        let access;
        const loadAccess = async () => (await this.getStore())?.getAccessVersion();
        const token = markRaw({
            channel,
            generation: this.generation,
            get access() {
                return access ??= loadAccess();
            },
        });
        this.loads.set(channel, token);
        this.state.ages[channel] = null;
        return token;
    }

    beginHistoryLoad(historyId) {
        return markRaw({
            historyId,
            generation: this.generation,
            revision: this.historyRevision,
            held: this.state.checking || this.state.awaitingScope,
        });
    }

    isLoadCurrent(token) {
        if (token.historyId !== undefined) {
            return (
                !token.held &&
                !this.disposed &&
                (!this.owner || this.ownerActive) &&
                token.generation === this.generation &&
                token.revision === this.historyRevision &&
                sameCompanies(this.companySelection, companyIds()) &&
                !this.state.checking &&
                !this.state.awaitingScope &&
                !this.isLeadRevoked(token.historyId)
            );
        }
        const staged = this.canStageNetworkCapture() && token.generation === this.generation &&
            sameCompanies(this.companySelection, companyIds());
        return (staged || this.isCurrent(token.generation)) && this.loads.get(token.channel) === token;
    }

    cacheOptions(token) {
        return {
            onSource: ({ source, savedAt }) => {
                if (!this.isLoadCurrent(token) || token.network || this.state.checking) {
                    return;
                }
                token.network = source === "network";
                this.state.ages[token.channel] = sourceAge(source, savedAt);
            },
        };
    }

    savedAge(channel = "view") {
        if (
            this.ownerActive &&
            !this.state.checking &&
            (this.isDegraded() || this.isPhoneOrApp())
        ) {
            return formatSavedAge(this.state.ages[channel]);
        }
        return "";
    }

    async readSaved(method, args = [], token) {
        if (
            !["getPipeline", "listPipelines", "getLead", "getHistory", "getPrimedList"].includes(
                method
            )
        ) {
            return;
        }
        const generation = this.generation;
        if (this.isDegraded() && !this.owner) {
            this.startInitialization?.();
            await this.initialization;
        }
        if (method === "getHistory" && this.historyClear) {
            return;
        }
        const isCurrent = () =>
            this.canUseSavedData() &&
            this.isCurrent(generation) &&
            (!token || this.isLoadCurrent(token));
        const store = isCurrent() && (await this.getStore());
        if (!store || !isCurrent()) {
            return;
        }
        const access = token?.historyId !== undefined
            ? await store.getAccessVersion({ isCurrent })
            : await token?.access;
        if (!isCurrent()) {
            return;
        }
        const result = await store[method](...args, { accessVersion: access?.version, isCurrent });
        if (!isCurrent()) {
            return;
        }
        if (method === "getHistory") {
            this.state.historyControls = result
                ? this.historyControlFacts(args[0], result.activities?.value)
                : null;
        }
        return result;
    }

    async capture(method, args, token, savedAt) {
        if (!["savePipeline", "saveLead", "saveHistory"].includes(method)) {
            return false;
        }
        if (!this.isPhoneOrApp() && browser.requestIdleCallback) {
            await new Promise((resolve) => browser.requestIdleCallback(resolve));
        }
        await this.initialization;
        const isCurrent = () =>
            this.isLoadCurrent(token) &&
            (token.historyId !== undefined ? this.ownerActive && !this.historyClear : this.canCapture());
        const store = isCurrent() && (await this.getStore());
        if (!store || !isCurrent()) {
            return false;
        }
        const access = token.historyId !== undefined
            ? await store.getAccessVersion({ isCurrent })
            : await token.access;
        if (!access || !isCurrent()) {
            return false;
        }
        args = typeof args === "function" ? args() : args;
        if (!args) {
            return false;
        }
        const saved = await store[method](...args, {
            savedAt,
            accessVersion: access.version,
            isCurrent,
        });
        if (saved && isCurrent()) {
            if (method === "saveLead" || method === "saveHistory") {
                this.state.leadIds.add(args[0]);
                if (method === "saveHistory") {
                    this.state.historyControls = this.historyControlFacts(args[0], args[1].activities);
                }
                if (
                    !this.state.evicted &&
                    (await store.getEvictionNotice({ isCurrent })) &&
                    isCurrent()
                ) {
                    await this.refreshSavedFacts(store, token.generation);
                }
            } else if (method === "savePipeline") {
                await this.refreshSavedFacts(store, token.generation, { updateIds: false });
            }
        }
        return saved && isCurrent();
    }

    async recordPipelineRender(pipeline, token) {
        if (!(await this.capture("savePipeline", [pipeline], token, pipeline.savedAt))) {
            return false;
        }
        if (this.isPhoneOrApp() && !this.primed) {
            this.primed = true;
            void this.prime(token.generation);
            void this.requestPersistence(token.generation);
        }
        void this.prepareShell(token);
        return true;
    }

    async refreshSavedFacts(store, generation, { updateIds = true } = {}) {
        const isCurrent = () => this.isCurrent(generation);
        const options = { isCurrent };
        const [pipelines, ids, eviction, ...lists] = await Promise.all([
            store.listPipelines(options),
            updateIds && store.getSavedLeadIds(options),
            store.getEvictionNotice(options),
            ...READ_LISTS.map((name) => store.getPrimedList(name, options)),
        ]);
        if (isCurrent()) {
            this.state.pipelines = pipelines ?? [];
            if (updateIds) {
                this.state.leadIds = new Set(ids);
            }
            this.state.evicted = Boolean(eviction);
            this.state.lists = Object.fromEntries(READ_LISTS.map((name, i) => [name, lists[i]]));
        }
    }

    onCompaniesChanged() {
        this.companySelection = companyIds();
        this.state.checking = false;
        this.checkedCompanies = false;
        this.wrap = null;
        this.state.keyAvailable = false;
        this.revokedSelection = false;
        this.storeTask = null;
        this.state.entries = [];
        this.state.pipelines = [];
        this.state.lists = {};
        this.state.leadIds = new Set();
        this.state.revokedLeadIds = new Set();
        this.retireLoads();
        this.dropMail();
        this.env.bus.trigger("CRM_OFFLINE:HISTORY_INVALIDATED");
        const generation = this.generation;
        void Promise.resolve(this.getStore()).then((store) => {
            if (store && this.isCurrent(generation)) {
                return this.refreshSavedFacts(store, generation);
            }
        });
        void this.refreshEntries(this.offline.keyedRevision());
    }

    onOwnerEnded(owner) {
        if (this.disposed || this.owner?.epoch !== owner.epoch) {
            return;
        }
        this.state.ownerActive = false;
        this.state.entries = [];
        this.state.pipelines = [];
        this.state.lists = {};
        this.state.leadIds = new Set();
        this.state.revokedLeadIds = new Set();
        this.state.reason = getCrmOfflineReason("owner_ended");
        this.wrap = null;
        this.storeTask = null;
        this.view = null;
        this.retireLoads();
        this.dropMail();
    }

    onCacheClear() {
        if (this.internalClear) {
            return;
        }
        this.state.checking = false;
        this.retireLoads();
        this.state.pipelines = [];
        this.state.lists = {};
        this.state.leadIds = new Set();
        this.state.readRevision++;
        this.dropMail();
        const generation = this.generation;
        const isCurrent = () => this.isCurrent(generation);
        const clear = Promise.resolve(this.getStore())
            .then((store) => store?.clearReadData({ allCompanies: true, isCurrent }))
            .finally(() => {
                if (this.historyClear === clear) {
                    this.historyClear = null;
                }
            });
        this.historyClear = clear;
        this.env.bus.trigger("CRM_OFFLINE:HISTORY_INVALIDATED");
    }

    onResponse(detail) {
        if (this.identityAttempt !== undefined && detail.data?.id === this.identityAttempt) {
            this.identityAttempt = undefined;
            if (
                !detail.error &&
                detail.result === null &&
                this.ownerActive &&
                this.state.entries.some(({ reason }) => reason === "check_identity")
            ) {
                void this.resumeAfterIdentityCheck();
            }
        }
        if (!detail.data?.params || !isCrmResponse(detail)) {
            return;
        }
        if (detail.error instanceof ConnectionLostError) {
            this.state.crmLost = true;
        } else if (!detail.error) {
            this.state.crmLost = false;
        }
    }

    async ensureQueueKey({ owner, registryHash }, { create = true } = {}) {
        const wrap = this.wrap;
        const current = () =>
            wrap &&
            this.wrap === wrap &&
            this.ownerActive &&
            wrap.registryHash === registryHash &&
            sameCompanies(wrap.companies, companyIds());
        if (current() && (await isOwnerActive(owner))) {
            await prepareQueueKey(wrap.value, { create });
            const journal = await getOfflineJournal();
            const { queueKey, wrappedKey, recoveryKey } = await journal.getKeys(owner);
            if (current()) {
                this.state.keyAvailable =
                    Boolean(queueKey && wrappedKey) || !(queueKey || wrappedKey || recoveryKey);
            }
        }
    }

    async revalidate(scope) {
        if (this.disposed || !matchesOwner(scope.owner) || !this.ownerActive) {
            return null;
        }
        this.state.bootOffline = false;
        this.state.crmLost = false;
        this.state.checking = true;
        this.checkedCompanies = false;
        this.wrap = null;
        this.state.keyAvailable = false;
        this.retireLoads();
        const generation = this.generation;
        const isCurrent = () => this.isCurrent(generation);
        try {
            const report = await rpc("/crm/offline/ready", {}, { silent: true });
            if (!isCurrent() || !trustedReport(report, scope.registryHash)) {
                return null;
            }
            const store = await this.getStore();
            if (!store || !(await this.revalidateData(store, scope, report, isCurrent))) {
                return null;
            }
            const { ready, registry_hash, v, unsafe_paths, onchange_fields } = report;
            if (ready && report.wrap_key && this.strictDurability && this.state.availability) {
                this.wrap = {
                    value: report.wrap_key,
                    registryHash: scope.registryHash,
                    companies: scope.companyIds,
                };
                await this.ensureQueueKey(scope, { create: false });
            }
            if (!isCurrent() || this.isDegraded()) {
                return null;
            }
            await this.refreshSavedFacts(store, generation);
            if (isCurrent()) {
                this.checkedCompanies = true;
                this.state.awaitingScope = false;
                this.state.reason = "";
                this.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
                return {
                    ready,
                    registry_hash,
                    v,
                    unsafe_paths,
                    onchange_fields,
                    registryHash: scope.registryHash,
                };
            }
            return null;
        } finally {
            if (isCurrent()) {
                this.state.checking = false;
            }
        }
    }

    async revalidateData(store, scope, { access_signature: signature }, isCurrent) {
        const options = { isCurrent };
        const previous = await store.getAccessSignature(options);
        const changed =
            previous !== signature ||
            (scope.registryChanged && scope.registryHash !== this.verifiedHash);
        this.revokedSelection = !sameCompanies(this.companySelection, scope.companyIds);
        if (changed) {
            await store.clearReadData({ allCompanies: true, isCurrent });
        } else {
            await store.purgeRevokedCompanies(scope.allowedCompanyIds, options);
        }
        if (!isCurrent() || this.revokedSelection) {
            if (isCurrent() && this.revokedSelection) {
                this.invalidateReads();
            }
            return false;
        }
        if (changed || scope.revokedCompanyIds.length) {
            this.invalidateReads();
        }
        if (!(await store.saveAccessSignature(signature, options))) {
            return false;
        }
        this.verifiedHash = scope.registryHash;
        return changed || this.refreshSavedLeads(store, scope.companyIds, isCurrent);
    }

    invalidateReads(ids) {
        if (!ids) {
            this.historyRevision = (this.historyRevision ?? 0) + 1;
        }
        this.state.revokedLeadIds = ids
            ? new Set([...this.state.revokedLeadIds, ...ids])
            : new Set();
        this.dropMail(ids);
        this.state.readRevision++;
        this.env.bus.trigger("CRM_OFFLINE:READ_DATA_INVALIDATED", { ids });
        this.internalClear = true;
        try {
            rpcBus.trigger("CLEAR-CACHES");
        } finally {
            this.internalClear = false;
        }
    }

    dropMail(ids) {
        const deleted = ids && new Set(ids);
        for (const model of ["mail.message", "mail.activity", "mail.thread"]) {
            const records = this.mail[model]?.records;
            for (const record of [...(records?.values() ?? [])]) {
                const thread =
                    model === "mail.thread"
                        ? record
                        : model === "mail.activity"
                        ? { model: record.res_model, id: record.res_id }
                        : record.thread;
                if (thread?.model === LEAD && (!deleted || deleted.has(thread.id))) {
                    record.delete();
                }
            }
        }
    }

    async refreshSavedLeads(store, companies, isCurrent) {
        const options = { isCurrent };
        const ids = (await store.getSavedLeadIds(options)) ?? [];
        const context = {
            ...user.context,
            allowed_company_ids: companies,
            active_test: false,
        };
        const keep = new Set();
        for (let i = 0; isCurrent() && i < ids.length; i += ID_BATCH) {
            const domain = [["id", "in", ids.slice(i, i + ID_BATCH)]];
            for (const id of await this.orm.search(LEAD, domain, { context })) {
                keep.add(id);
            }
        }
        if (!isCurrent()) {
            return false;
        }
        await this.evictLeads(
            store,
            ids.filter((id) => !keep.has(id)),
            options
        );
        const latest = await store.getPipeline(null, options);
        const ordered = [...new Set([...(latest?.leadIds ?? []), ...keep])].filter((id) =>
            keep.has(id)
        );
        for (let i = 0; isCurrent() && i < ordered.length; i += REFRESH_BATCH) {
            const missing = await Promise.all(
                ordered
                    .slice(i, i + REFRESH_BATCH)
                    .map((id) => this.refreshLead(store, id, context, options))
            );
            await this.evictLeads(store, missing.filter(Boolean), options);
        }
        return isCurrent();
    }

    async evictLeads(store, ids, options) {
        if (ids.length && (await store.evictLeads(ids, options)) && options.isCurrent()) {
            this.invalidateReads(ids);
        }
    }

    async refreshLead(store, id, context, options) {
        const [snapshot, history, access] = await Promise.all([
            store.getLead(id, options),
            store.getHistory(id, options),
            store.getAccessVersion(options),
        ]);
        if (!options.isCurrent() || !access) {
            return;
        }
        const guarded = { ...options, accessVersion: access.version };
        try {
            if (snapshot) {
                const { specification } = snapshot.data;
                const records = await this.orm.webRead(LEAD, [id], {
                    context,
                    specification,
                });
                if (!records.some((record) => record.id === id)) {
                    return id;
                }
                await store.saveLead(id, { specification, records }, guarded);
            }
            if (history && !(await this.refreshHistory(store, id, history, context, guarded))) {
                return id;
            }
        } catch (error) {
            if (LEAD_ERRORS.has(error.exceptionName)) {
                return id;
            }
            throw error;
        }
    }

    async refreshHistory(store, id, history, context, options) {
        const threadParams = { thread_model: LEAD, thread_id: id };
        const requests = [];
        const names = Object.keys(history.fields);
        if (history.activities) {
            names.push("activities");
        }
        if (names.length) {
            requests.push(["mail.thread", { request_list: names }]);
        }
        for (const { before, after, around, limit } of history.windows) {
            requests.push(["/mail/thread/messages", { fetch_params: { before, after, around, limit } }]);
        }
        for (const [name, params] of requests) {
            if (!options.isCurrent()) {
                return false;
            }
            const requestId = 1;
            const requestOrder = params.fetch_params && nextHistoryRequestOrder();
            const data = await rpc(
                "/mail/store",
                { context, fetch_params: [[name, { ...threadParams, ...params }, requestId]] },
                { silent: true }
            );
            const payload = this.mail.projectCrmChatter(name, data, id, params, requestId, requestOrder);
            if (!payload) {
                return false;
            }
            await store.saveHistory(id, payload, options);
        }
        return true;
    }

    async prime(generation) {
        const isCurrent = () => this.canCapture() && this.isCurrent(generation);
        const store = isCurrent() && (await this.getStore());
        const access = store && (await store.getAccessVersion({ isCurrent }));
        if (!access || !isCurrent()) {
            return;
        }
        const teams = [
            ...new Set(this.state.pipelines.map(({ teamId }) => teamId).filter(Boolean)),
        ];
        const requests = [
            [
                "crm.stage",
                ["|", ["team_ids", "=", false], ["team_ids", "in", teams]],
                ["id", "name", "sequence", "is_won", "team_ids"],
            ],
            ["crm.lost.reason", [["active", "=", true]], ["id", "name"]],
            [
                "res.users",
                [
                    ["share", "=", false],
                    ["crm_team_ids", "in", teams],
                ],
                ["id", "display_name"],
            ],
        ];
        await Promise.all(
            requests.map(async ([model, domain, fields], index) => {
                try {
                    const values = await this.orm.searchRead(model, domain, fields, {
                        limit: PRIME_LIMIT,
                    });
                    if (isCurrent()) {
                        await store.savePrimedList(READ_LISTS[index], values, {
                            accessVersion: access.version,
                            isCurrent,
                        });
                    }
                } catch (error) {
                    if (
                        !(error instanceof ConnectionLostError) &&
                        !LEAD_ERRORS.has(error.exceptionName) &&
                        !SESSION_ERRORS.has(error.exceptionName)
                    ) {
                        throw error;
                    }
                }
            })
        );
        await this.refreshSavedFacts(store, generation);
    }

    async requestPersistence(generation) {
        const storage = browser.navigator.storage;
        if (this.secureContext && storage) {
            try {
                await storage.persist?.();
                const granted = Boolean(await storage.persisted?.());
                if (this.isCurrent(generation)) {
                    this.state.persistence = granted;
                }
            } catch (error) {
                if (!(error instanceof TypeError) && error.name !== "SecurityError") {
                    throw error;
                }
                if (this.isCurrent(generation)) {
                    this.state.persistence = false;
                }
            }
        }
    }

    async prepareShell(token) {
        const scope = getOfflineWorkerScope();
        const workers = browser.navigator.serviceWorker;
        const registryHash = session.registry_hash;
        const isCurrent = () =>
            this.canCapture() &&
            this.isLoadCurrent(token) &&
            (!this.verifiedHash || registryHash === this.verifiedHash);
        if (!scope || !workers || !registryHash || !isCurrent()) {
            return;
        }
        if (scope === CRM_SCOPE) {
            if (!this.isCrmApp()) {
                return;
            }
            if (!(await this.registerScopedWorker(workers))) {
                return;
            }
        }
        if (this.shellCapture || !isCurrent()) {
            return;
        }
        const store = await this.getStore();
        const access = await token.access;
        if (!store || !access || !isCurrent() || this.shellCapture) {
            return;
        }
        const urls = bootResources().sort();
        const stamp = JSON.stringify([scope, registryHash, urls]);
        if (this.precachedResources?.stamp === stamp) {
            const journal = await getOfflineJournal();
            const ready = await journal?.getBootReadiness(scope, this.owner.epoch);
            if (ready?.generation === this.precachedResources.generation &&
                (await store.getReadiness({ ...ready, scope, registryHash }, { isCurrent }))) {
                return;
            }
        }
        if (this.shellCapture || !isCurrent()) {
            return;
        }
        const capture = (this.shellCapture = {});
        try {
            const ack = await precacheOfflineShell({ scope, urls });
            const options = { accessVersion: access.version, isCurrent };
            if (ack && isCurrent() && (await store.saveReadiness({ ...ack, registryHash }, options))) {
                if (isCurrent() && (await setOfflineBootReady(ack))) {
                    this.precachedResources = { stamp, generation: ack.generation };
                    if (ack.previousGeneration) {
                        await store.discardReadiness(scope, ack.previousGeneration);
                    }
                } else {
                    await store.discardReadiness(scope, ack.generation);
                }
            }
        } finally {
            if (this.shellCapture === capture) {
                this.shellCapture = null;
            }
        }
    }

    async registerScopedWorker(workers) {
        this.workerRegistration ??= workers
            .register("/crm/offline/service-worker.js", {
                scope: CRM_SCOPE,
            })
            .catch((error) => {
                if (error.name !== "SecurityError" && !(error instanceof TypeError)) {
                    throw error;
                }
                return null;
            });
        return this.workerRegistration;
    }

    async refreshEntries(revision) {
        const generation = this.generation;
        const current = () =>
            this.isCurrent(generation) && revision === this.offline.keyedRevision();
        if (!current()) {
            return;
        }
        const entries = await this.offline.keyedEntries(HANDLER);
        if (current()) {
            const paused = entries.find(({ state }) => state === "paused");
            this.state.pauseReason = paused ? paused.reason || "session_expired" : null;
            this.state.entries = entries.filter((entry) =>
                sameCompanies(entryCompanies(entry), companyIds())
            );
        }
    }

    onKeyedRetired({ owner, key, details }) {
        if (!this.ownerActive || owner.epoch !== this.owner.epoch) {
            return;
        }
        this.state.entries = this.state.entries.filter((entry) => entry.key !== key);
        if (details && sameCompanies(details.companies, companyIds()) && !this.isLeadRevoked(details.leadId)) {
            const { leadId, messageId } = details;
            this.env.bus.trigger("CRM_OFFLINE:NOTE_RETIRED", {
                leadId,
                messageId,
                generation: this.generation,
            });
        }
    }

    canReadNoteThread(thread) {
        return (
            thread?.model === LEAD &&
            thread.id > 0 &&
            thread.hasReadAccess === true &&
            this.isCurrent(this.generation) &&
            !this.state.checking &&
            !this.state.awaitingScope &&
            !this.state.pauseReason &&
            !this.revokedSelection &&
            !this.isLeadRevoked(thread.id)
        );
    }

    getThreadNotes(thread) {
        if (!this.canReadNoteThread(thread)) {
            return [];
        }
        return this.state.entries.flatMap(({ key, state, value }) => {
            if (
                value.kind !== "message_post" ||
                value.request.params.thread_id !== thread.id ||
                !["pending", "rejected"].includes(state) ||
                (state === "pending" && this.offline.isKeyedFirstAttempt(key))
            ) {
                return [];
            }
            return [{ key, state, text: value.noteText }];
        });
    }

    getEntries() {
        if (!this.ownerActive || this.state.pauseReason) {
            return [];
        }
        const showTargets = this.isCurrent(this.generation) &&
            !this.state.checking && !this.state.awaitingScope;
        const canShow = (id) => showTargets && !this.isLeadRevoked(id);
        return this.state.entries.flatMap(({ key, dependency, retryable, ...entry }) => {
            if (entry.state === "pending" && this.offline.isKeyedFirstAttempt(key)) {
                return [];
            }
            const { leadId, targets, ...description } = crmOfflineOperations.describe(entry);
            return {
                key,
                ...description,
                dependency,
                ...(retryable === true && { retryable }),
                ...(leadId && canShow(leadId) && { leadId }),
                ...(targets && { targets: targets.filter(({ id }) => canShow(id)) }),
            };
        });
    }

    getStatus() {
        const entries = this.getEntries();
        const current = this.offline.keyedSending();
        const flight = current?.name === HANDLER && current;
        const pending = entries.filter(({ state }) => state === "pending");
        const activeFlight = flight && pending.findIndex(({ key }) => key === flight.key);
        const backlog = entries.some(
            ({ key, state }) => key !== flight?.key || flight.resend || state !== "pending"
        );
        const paused = this.ownerActive && this.state.pauseReason;
        const reason = this.isDegraded()
            ? this.state.reason ||
              (!this.secureContext ? getCrmOfflineReason("insecure_context") : "")
            : "";
        return {
            visible: Boolean(
                this.isCrmAction() && (this.isDegraded() || backlog || paused || this.savedAge() || reason)
            ),
            ownerActive: this.ownerActive || (!this.secureContext && !this.owner),
            pending: pending.length,
            rejected: entries.filter(({ state }) => state === "rejected" || state === "blocked")
                .length,
            sending:
                flight && activeFlight >= 0
                    ? { key: flight.key, current: activeFlight + 1, total: pending.length }
                    : null,
            paused,
            reason,
            age: this.savedAge(),
            persistence: this.ownerActive && !paused ? this.state.persistence : null,
            evicted: this.ownerActive && !paused && this.state.evicted,
            guardUnavailable:
                pending.length > 0 && !this.offline.getKeyedReadiness(HANDLER)
                    ? crmOfflineOperations.reason("not_ready")
                    : "",
        };
    }

    resumeAfterIdentityCheck() {
        return this.offline.revalidateKeyed(HANDLER, { resume: true });
    }

    reviewLeadScope() {
        if (
            !this.isCurrent(this.generation) ||
            this.state.pauseReason ||
            this.state.checking ||
            this.state.awaitingScope ||
            this.revokedSelection
        ) {
            return null;
        }
        return `${this.generation}:${this.state.readRevision}:${this.isDegraded()}`;
    }

    async readReviewLeads(ids, scope) {
        const labels = new Map();
        const isCurrent = () => scope && this.reviewLeadScope() === scope;
        const readableIds = ids.filter((id) => !this.isLeadRevoked(id));
        try {
            for (let i = 0; isCurrent() && i < readableIds.length; i += ID_BATCH) {
                const batch = readableIds.slice(i, i + ID_BATCH);
                const records = this.isDegraded()
                    ? await Promise.all(
                          batch.map(async (id) => {
                              const snapshot = await this.readSaved("getLead", [id]);
                              return snapshot?.data.records.find((record) => record.id === id);
                          })
                      )
                    : await this.orm.searchRead(LEAD, [["id", "in", batch]], ["display_name"], {
                          context: { active_test: false },
                      });
                for (const record of records) {
                    if (record && !this.isLeadRevoked(record.id)) {
                        labels.set(record.id, record.display_name ?? record.name ?? "");
                    }
                }
            }
        } catch (error) {
            if (!(error instanceof ConnectionLostError) && !LEAD_ERRORS.has(error.exceptionName)) {
                throw error;
            }
        }
        return isCurrent() ? labels : new Map();
    }

    async openReviewLead(key) {
        const getEntry = () => this.getEntries().find((entry) => entry.key === key && entry.state === "pending");
        const leadId = getEntry()?.leadId;
        const scope = this.reviewLeadScope();
        const degraded = this.isDegraded();
        const controller = degraded && this.action.currentController;
        if (!leadId || !scope || !(await this.readReviewLeads([leadId], scope)).has(leadId)) {
            return false;
        }
        if (this.reviewLeadScope() !== scope || getEntry()?.leadId !== leadId) {
            return false;
        }
        if (degraded) {
            const action = controller?.action;
            if (
                !action || this.action.currentController !== controller ||
                action.type !== "ir.actions.act_window" || action.res_model !== LEAD ||
                action.target === "new" || !action.views?.some(([, type]) => type === "form")
            ) {
                this.announce("not_saved");
                return false;
            }
            await this.action.switchView("form", { resId: leadId });
            const opened = this.action.currentController;
            return opened?.action === action && opened.props?.type === "form" && opened.props.resId === leadId;
        }
        await this.action.doAction({
            type: "ir.actions.act_window",
            res_model: LEAD,
            res_id: leadId,
            views: [[false, "form"]],
        });
        return true;
    }

    discard(key) {
        if (
            this.ownerActive &&
            !this.state.pauseReason &&
            this.state.entries.some(
                ({ key: entryKey, state }) => entryKey === key && (state === "rejected" || state === "blocked")
            )
        ) {
            return this.offline.discardKeyed(HANDLER, key);
        }
        return Promise.resolve(false);
    }

    tryAgain(key) {
        if (
            this.ownerActive &&
            !this.state.pauseReason &&
            this.state.entries.some(
                (entry) => entry.key === key && canRetryCrmOperation(entry)
            )
        ) {
            return this.offline.retryKeyed(HANDLER, key);
        }
        return Promise.resolve({ refused: true });
    }

    async getOverlays(token) {
        const generation = this.generation;
        const isCurrent = () => this.isCurrent(generation) && (!token || this.isLoadCurrent(token));
        const store = isCurrent() && (await this.getStore());
        return store && isCurrent()
            ? (await store.getOverlays(() => this.offline.keyedEntries(HANDLER), {
                  isCurrent,
              })) ?? []
            : [];
    }

    isLeadRevoked(id) {
        return Boolean(this.revokedSelection || this.state.revokedLeadIds.has(id));
    }

    getPrimedList(name) {
        return this.canUseSavedData() ? this.state.lists[name] : undefined;
    }

    setViewContext(view) {
        this.view = view;
        this.syncGate();
        return () => {
            if (this.view === view) {
                this.view = null;
                this.syncGate();
            }
        };
    }

    viewCapabilityContext(facts, degraded) {
        return {
            stagesSaved: Boolean(this.getPrimedList("stages")?.length),
            lostReasonsSaved: Boolean(this.getPrimedList("lostReasons")),
            salespeopleSaved: Boolean(this.getPrimedList("salespeople")?.length),
            ...facts,
            degraded,
            protectOnline: this.isPhoneOrApp(),
            secureContext: this.secureContext,
            ownerActive: this.ownerActive && !this.revokedSelection,
            storageAvailable: this.state.availability && Boolean(browser.navigator.locks),
            strictDurability: this.strictDurability,
            keyAvailable: this.state.keyAvailable,
        };
    }

    capabilityContext(facts, degraded = this.isDegraded()) {
        return {
            ...this.viewCapabilityContext(facts, degraded),
            readiness: this.state.checking ? null : this.offline.getKeyedReadiness(HANDLER),
            registryHash: this.verifiedHash ?? session.registry_hash,
        };
    }

    getCapability(action, facts = {}) {
        return getCrmOfflineCapability(action, this.capabilityContext(facts));
    }

    historyControlFacts(leadId, activities) {
        const previous = this.state.historyControls;
        return {
            leadId,
            activityIds:
                activities?.map(({ id }) => id) ??
                (previous?.leadId === leadId ? previous.activityIds : []),
        };
    }

    hasPendingStateAction(ids) {
        return this.state.entries.some((entry) => {
            const { state, action, leadId } = crmOfflineOperations.describe(entry);
            return state === "pending" && STATE_ACTIONS.has(action) && ids.includes(leadId);
        });
    }

    markerFor(action, facts) {
        const { status, reason } = this.getCapability(action, facts);
        return {
            available: status === S.PROTECTED_WRITE && action,
            refusal: reason,
            refusedKind: reason && action,
        };
    }

    canMarkLead(id) {
        return this.canUseSavedData() && this.isCrmAction() && !this.isLeadRevoked(id);
    }

    recordMarker(action, record, facts) {
        const id = record.resId;
        if (record.resModel !== LEAD || !id || !this.isCrmAction()) {
            return false;
        }
        return this.markerFor(action, {
            ...facts,
            record: record.data,
            canWrite: this.canMarkLead(id) && record.isInEdition,
            recordKnown: this.state.leadIds.has(id),
            pendingStateAction: this.hasPendingStateAction([id]),
        });
    }

    leadHeaderAction({ type, name, special }, record) {
        if (special || record?.resModel !== LEAD) {
            return;
        }
        if (type === "object") {
            const action = WRITE_ACTIONS[name];
            return action === A.WON || action === A.RESTORE ? action : undefined;
        }
        if (type !== "action" || !name || !record.config.isRoot) {
            return;
        }
        const { viewSubType, viewArch } = record.model.env.config;
        if (viewSubType !== "crm_form" || !viewArch) {
            return;
        }
        const lostButtons = viewArch.querySelectorAll(
            `:scope > header > button[type="action"][data-hotkey="l"]` +
                `[invisible="won_status != 'pending' or not active"]:not([special])`
        );
        if (lostButtons.length === 1 && lostButtons[0].getAttribute("name") === String(name)) {
            return A.LOST;
        }
    }

    viewButtonMarker({ record, clickParams, onClick }) {
        if (!this.isDegraded() || !record || onClick) {
            return false;
        }
        const action = this.leadHeaderAction(clickParams, record);
        return action ? this.recordMarker(action, record) : false;
    }

    stageMarker(record, stages) {
        if (!this.isDegraded()) {
            return false;
        }
        const stagesSaved = Boolean(stages?.some?.(({ id }) => id !== record.data.stage_id?.id));
        return this.recordMarker(A.STATUSBAR_STAGE, record, { stagesSaved });
    }

    noteMarker(thread, hasAttachments = false) {
        if (thread?.model !== LEAD || !thread.id || !this.isDegraded() || !this.isCrmAction()) {
            return false;
        }
        return this.markerFor(A.NOTE, {
            canWrite: this.canMarkLead(thread.id) && thread.canPostMessage,
            threadSaved: this.state.historyControls?.leadId === thread.id,
            pendingStateAction: this.hasPendingStateAction([thread.id]),
            hasAttachments,
        });
    }

    activityDoneMarker(activity) {
        const { id, res_model, res_id, can_write, state, active } = activity;
        if (res_model !== LEAD || !this.isDegraded() || !this.isCrmAction()) {
            return false;
        }
        const history = this.state.historyControls;
        return this.markerFor(A.ACTIVITY_DONE, {
            canWrite: this.canMarkLead(res_id) && can_write && active !== false && state !== "done",
            activitySaved: history?.leadId === res_id && history?.activityIds.includes(id),
            pendingStateAction: this.hasPendingStateAction([res_id]),
        });
    }

    getUnavailableReasons() {
        return this.removeGate?.getUnavailableReasons() ??
            getCrmOfflineControlReasons((action, { target, event }) => this.gateDecision(action, target, event));
    }

    getFieldDecision(name, facts = {}) {
        return getCrmOfflineFieldDecision(name, this.capabilityContext(facts));
    }

    getWriteRoute(action, facts) {
        return getCrmOfflineWriteRoute(action, this.viewCapabilityContext(facts, this.isDegraded()));
    }

    getWriteDecision(op, { degraded = this.isDegraded() } = {}) {
        if (this.owner && !this.ownerActive) {
            return { status: S.UNAVAILABLE, reason: "owner_mismatch" };
        }
        if (
            (!degraded && !this.isPhoneOrApp() && !op.dependency) ||
            (!this.owner && !degraded && !op.dependency)
        ) {
            return { status: S.ONLINE };
        }
        const { action: baseAction, ids, context } = operationFacts(op);
        if (!sameCompanies(context?.allowed_company_ids, companyIds()) || this.revokedSelection) {
            return this.refuseOrUseOnline(op, degraded, "not_available");
        }
        const facts = this.isCrmAction() ? {
            ...this.view?.operationFacts?.(op),
            ...this.mail.crmChatterWriteFacts(op, this.state.historyControls),
        } : {};
        const action =
            (baseAction === A.FORM_CREATE && facts.action === A.QUICK_CREATE) ||
            (baseAction === A.FORM_SAVE && EDIT_CONTROLS.has(facts.action))
                ? facts.action
                : baseAction;
        const pendingStateAction = this.hasPendingStateAction(ids);
        const contextFacts = this.viewCapabilityContext({ ...facts, pendingStateAction }, degraded);
        const { stagesSaved, salespeopleSaved, tagsSaved, keyAvailable } = contextFacts;
        return {
            ...getCrmOfflineWriteRoute(action, contextFacts),
            policy: { stagesSaved, salespeopleSaved, tagsSaved, keyAvailable, quickCreate: action === A.QUICK_CREATE },
        };
    }

    refuseOrUseOnline(op, degraded, reason) {
        return degraded || op.dependency ? { status: S.UNAVAILABLE, reason } : { status: S.ONLINE };
    }

    isCrmAction() {
        const action = this.action.currentController?.action;
        return action?.res_model === LEAD || action?.xml_id === PIPELINE;
    }

    syncGate() {
        const isActive = () => this.isDegraded() && this.isCrmAction();
        if (isActive() && !this.removeGate && !this.disposed) {
            this.removeGate = installCrmOfflineGate({
                isActive,
                decide: (action, { target, event }) => this.gateDecision(action, target, event),
                announceReason: (text) => this.announceReason(text),
            });
        } else if (!isActive() && this.removeGate) {
            this.removeGate();
            this.removeGate = null;
        }
    }

    refreshGateControls(selector) {
        this.removeGate?.refresh(selector);
    }

    gateDecision(action, target, event) {
        if (target.closest(PENDING_ARTICLE) &&
            ![A.PENDING_LEAD, A.PENDING_STAGE_MOVE, A.RECOVERY].includes(action)) {
            return { status: S.UNAVAILABLE, reason: "pending_create" };
        }
        if (action === A.SAVED_STATE && this.isUnavailableMenu(target)) {
            return this.getCapability(A.UNAVAILABLE_VIEW);
        }
        if (target.dataset.crmPipelineView) {
            return this.canOpenSavedPipelineView(target.dataset.crmPipelineView)
                ? { status: S.SUPPORTED_READ }
                : { status: S.UNAVAILABLE, reason: "not_saved" };
        }
        if (MARKED_CONTROLS.has(action) && this.isMarkedControl(action, target)) {
            return this.canUseSavedData() &&
                this.offline.getKeyedReadiness(HANDLER)?.ready &&
                this.state.keyAvailable
                ? { status: S.PROTECTED_WRITE }
                : { status: S.UNAVAILABLE };
        }
        const field = target.closest(".o_field_widget[name]");
        const quickCreateInput = action === A.FORM_FIELD && field?.closest(".o_kanban_quick_create");
        const kind = quickCreateInput ? A.QUICK_CREATE : action;
        const provided = this.view?.controlFacts?.(kind, { target, event }) ?? {};
        if (quickCreateInput) {
            return this.getCapability(kind, {
                ...provided,
                values: { [field.getAttribute("name")]: undefined },
            });
        }
        if (action === A.FORM_FIELD && field) {
            return this.getFieldDecision(field.getAttribute("name"), provided);
        }
        const saved = this.canUseSavedData() && this.isSavedControl(action, target, provided);
        return this.getCapability(action, { ...provided, saved });
    }

    isMarkedControl(action, target) {
        if (target.dataset.crmOfflineAction !== action) {
            return action === A.NOTE && target.matches(".odoo-editor-editable") &&
                target.closest("[data-crm-offline-editor]")?.dataset.crmOfflineEditor === action;
        }
        return (
            target.hasAttribute("data-available-offline") ||
            (action === A.STATUSBAR_STAGE && target.matches(".o-dropdown-item")) ||
            (action === A.ACTIVITY_DONE && target.matches(".o-mail-ActivityMarkAsDone textarea")) ||
            (action === A.NOTE && target.matches(".o-mail-Composer-input"))
        );
    }

    isSavedControl(action, target, facts) {
        if (action === A.SAVED_STATE) {
            return this.isSavedDestination(target, facts);
        }
        if (action === A.LEAD) {
            return this.state.leadIds.has(facts.leadId) && !this.isLeadRevoked(facts.leadId);
        }
        if (action === A.PENDING_LEAD) {
            return this.state.entries.some(
                ({ key, state, creates }) =>
                    key === facts.placeholder && state === "pending" && creates
            );
        }
        if (action === A.TEAM) {
            return this.state.pipelines.some((pipeline) => pipeline.teamId === facts.teamId);
        }
        return facts.saved === true;
    }

    canOpenSavedPipelineView(viewType) {
        const action = this.action.currentController?.action;
        return action?.xml_id === PIPELINE && this.canUseSavedData() &&
            this.state.pipelines.some((pipeline) =>
                pipeline.actionId === action.id && pipeline.viewType === viewType
            );
    }

    isUnavailableMenu(target) {
        const menuId = target.closest("[data-menu-xmlid]")?.dataset.menuXmlid;
        return Boolean(menuId && !["crm.crm_menu_root", "crm.menu_crm_opportunities"].includes(menuId));
    }

    isSavedDestination(target, facts) {
        if (target.dataset.crmPipelineView) {
            return this.canOpenSavedPipelineView(target.dataset.crmPipelineView);
        }
        const menuId = target.closest("[data-menu-xmlid]")?.dataset.menuXmlid;
        const menu = menuId && this.menu.getAll().find((item) => item.xmlid === menuId);
        const href = (target.matches("li.o_back_button") ? target.querySelector(":scope > a[href]") : target)?.getAttribute("href");
        const url = href ? new URL(href, browser.location.href) : null;
        if (url && (url.origin !== browser.location.origin || url.username || url.password)) {
            return false;
        }
        return this.state.pipelines.some((pipeline) => {
            const path = new URL(pipeline.path, browser.location.href);
            if (menuId) {
                return Boolean(
                    menu &&
                        ((menu.actionID && menu.actionID === pipeline.actionId) ||
                            (menu.actionPath && path.pathname === `/odoo/${menu.actionPath}`))
                );
            }
            return url
                ? url.href === path.href
                : facts.path === pipeline.path &&
                      facts.viewType === pipeline.viewType &&
                      facts.teamId === pipeline.teamId;
        });
    }

    announceReason(text) {
        this.state.reason = text;
    }

    announce(reason) {
        this.announceReason(getCrmOfflineReason(reason));
    }
}

registry.category("services").add("crm_offline", crmOfflineService);
