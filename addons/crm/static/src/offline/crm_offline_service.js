import { effect, markRaw, onWillDestroy, proxy, useListener, usePlugin } from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { isDisplayStandalone } from "@web/core/browser/feature_detection";
import { makeContext } from "@web/core/context";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import { getRPCDiskReference, observeRPCDiskReads } from "@web/core/network/rpc_cache";
import { NotificationPlugin } from "@web/core/notifications/notification_plugin";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    CRM_OFFLINE_SCOPE,
    CRM_SCOPED_APP_ID,
    getActiveOwner,
    getBoundOfflineOwner,
    getOfflineBootAssetURL,
    getOfflineBootEpoch,
    getOfflineJournal,
    getOfflineWorkerScope,
    getQueueKey,
    getReadKey,
    hasTrustedOfflineBinding,
    invalidateBootReadiness,
    isOfflineBootReady,
    isOwnerActive,
    offlineHandlers,
    precacheOfflineShell,
    prepareQueueKey,
    readRPCDiskEntries,
    registerPurge,
    restoreOfflinePrecache,
    scheduleStandaloneOwnerBinding,
    setOfflineBootReady,
} from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { user, userBus } from "@web/core/user";
import { deepEqual, pick } from "@web/core/utils/objects";
import { session } from "@web/session";
import { clearCrmTeamSelection } from "../views/crm_search_model";
import {
    bindCrmOfflineBootRoute,
    getCrmOfflineBootNotice,
    hasPipelineBootEntries,
    pipelineBootRequests,
    PIPELINE_ACTION_URL,
    PIPELINE_VIEWS_URL,
    PIPELINE_XML_ID as PIPELINE,
} from "./crm_offline_boot_check";
import {
    CRM_MENU_XML_ID,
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
    getCrmOperationLeadIds,
} from "./crm_offline_operations";
import { formatSavedAge, getCrmOfflineReason } from "./crm_offline_reasons";
import { nextHistoryRequestOrder, openCrmOfflineStore, summarizePipeline } from "./crm_offline_store";

const LEAD = "crm.lead";
const PIPELINE_MENU = "crm.menu_crm_opportunities";
const READY = "/crm/offline/ready";
const ID_BATCH = 100;
const REFRESH_BATCH = 32;
const MAIL_BATCH = 16;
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
    A.QUICK_CREATE,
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

offlineHandlers.add(HANDLER, {
    ...crmOfflineOperations,
    legacyConnectionLostMessage: getCrmOfflineReason("unprotected_write"),
});

function companyIds() {
    return user.context.allowed_company_ids ?? [];
}

function sameCompanies(left, right) {
    return left?.length === right.length && right.every((id, index) => left[index] === id);
}

const REVIEW_PAGE_SIZE = 20;
const LEAD_UNAVAILABLE_REASONS = new Set(["lead_unavailable", "activity_unavailable", "create_withheld"]);

function queueBucket(companies, ...parts) {
    return JSON.stringify([companies, ...parts]);
}

class CrmQueueProjection {
    constructor(entries) {
        this.entries = entries;
        this.slots = new Map();
        this.states = new Map();
        this.targets = new Map();
        this.creates = new Map();
    }

    get(key) {
        return this.entries[this.slots.get(key)];
    }

    updateIndex(entry, add) {
        const update = (index, key) => {
            if (add) {
                if (!index.has(key)) {
                    index.set(key, new Set());
                }
                index.get(key).add(entry.key);
            } else {
                const bucket = index.get(key);
                bucket.delete(entry.key);
                if (!bucket.size) {
                    index.delete(key);
                }
            }
        };
        update(this.states, entry.state);
        const { ids, companies, stage, team } = entry.route;
        for (const id of new Set(ids)) {
            update(this.targets, queueBucket(companies, id));
        }
        if (entry.creates && entry.state === "pending") {
            for (const bucket of [queueBucket(companies, stage), queueBucket(companies, stage, team)]) {
                update(this.creates, bucket);
            }
        }
    }

    apply(entry) {
        const slot = this.slots.get(entry.key);
        if (slot !== undefined) {
            this.updateIndex(this.entries[slot], false);
            const last = this.entries.pop();
            this.slots.delete(entry.key);
            if (slot < this.entries.length) {
                this.entries[slot] = last;
                this.slots.set(last.key, slot);
            }
        }
        if (entry.name === HANDLER) {
            this.slots.set(entry.key, this.entries.length);
            this.entries.push(entry);
            this.updateIndex(entry, true);
        }
    }

    forTargets(companies, ids, stages = [], team) {
        const keys = new Set();
        const collect = (bucket) => {
            for (const key of bucket ?? []) {
                keys.add(key);
            }
        };
        for (const id of ids) {
            collect(this.targets.get(queueBucket(companies, id)));
        }
        for (const stage of stages) {
            const bucket = team ? queueBucket(companies, stage, team) : queueBucket(companies, stage);
            for (const key of this.creates.get(bucket) ?? []) {
                keys.add(key);
                collect(this.targets.get(queueBucket(companies, key)));
            }
        }
        return [...keys].map((key) => this.get(key)).sort((a, b) => a.seq - b.seq);
    }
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

function isCrmRequest(params, mail) {
    const { model, method, args, thread_model, fetch_params: requests } = params;
    return (
        model?.startsWith?.("crm.") ||
        thread_model === LEAD ||
        requests?.some?.((request) => Array.isArray(request) && request[1]?.thread_model === LEAD) ||
        (model === "mail.activity" && method === "action_feedback" &&
            args?.[0]?.some?.((id) => mail[model]?.get(id)?.res_model === LEAD))
    );
}

const bootTiming = new Map();
function collectBootTiming(entries) {
    for (const { name, initiatorType } of entries) {
        if (initiatorType === "script" || initiatorType === "css") {
            bootTiming.set(name, initiatorType);
        }
    }
}
let bootTimingIncomplete = false;
const bootObserver = browser.PerformanceObserver?.supportedEntryTypes?.includes("resource")
    ? new browser.PerformanceObserver((list, observer, { droppedEntriesCount } = {}) => {
          bootTimingIncomplete ||= Boolean(droppedEntriesCount);
          collectBootTiming(list.getEntries());
      })
    : null;
bootObserver?.observe({ type: "resource", buffered: true });

export function getCrmBootResources(head, timing) {
    const assets = new Map();
    const add = (value, kind) => {
        const url = getOfflineBootAssetURL(value);
        if (url) {
            assets.set(url, kind);
        }
    };
    for (const [url, initiator] of timing) {
        add(url, initiator);
    }
    for (const element of head.querySelectorAll('script[src]:not([src=""]), link[href]:not([href=""])')) {
        if (element.tagName === "SCRIPT") {
            add(element.src, "script");
        } else {
            const rel = new Set(element.rel.toLowerCase().split(/\s+/));
            const as = (element.getAttribute("as") ?? "").toLowerCase();
            if (rel.has("stylesheet") && !rel.has("alternate")) {
                add(element.href, "style");
            } else if (rel.has("icon") || rel.has("apple-touch-icon")) {
                add(element.href, "image");
            } else if (rel.has("preload") && ["font", "image", "script", "style"].includes(as)) {
                add(element.href, as);
            } else if (rel.has("modulepreload") && (!as || as === "script")) {
                add(element.href, "script");
            }
        }
    }
    return [...assets].sort(([a], [b]) => a.localeCompare(b)).map(([url, kind]) => ({ url, kind }));
}

function bootResources() {
    collectBootTiming(browser.performance.getEntriesByType("resource"));
    collectBootTiming(bootObserver?.takeRecords() ?? []);
    const assets = bootTimingIncomplete ? [] : getCrmBootResources(document.head, bootTiming);
    bootObserver?.disconnect();
    bootTiming.clear();
    return assets;
}

const cacheParams = ({ key }) => JSON.parse(key).params;
const diskKeys = (refs) => refs.map(({ table, key }) => ({ table, key }));

function sourceAge(source, savedAt) {
    return source === "network" ? null : savedAt;
}

export function useCrmChoiceResponses(crm, model, method, capture) {
    const requests = new WeakMap();
    useListener(rpcBus, "RPC:REQUEST", ({ detail: { data } }) => {
        const { params } = data;
        if (
            params.model === model && params.method === method &&
            sameCompanies(params.kwargs?.context?.allowed_company_ids, companyIds()) &&
            crm.canCapture()
        ) {
            const { generation } = crm;
            const { readRevision } = crm.state;
            requests.set(data, () => crm.isCurrent(generation) &&
                readRevision === crm.state.readRevision && !crm.state.awaitingScope &&
                !crm.state.checking && !crm.revokedSelection);
        }
    });
    useListener(rpcBus, "RPC:RESPONSE", ({ detail: { data, error, result } }) => {
        const current = requests.get(data);
        if (!error && current?.()) {
            void capture(result, current);
        }
    });
}

export const crmOfflineService = {
    dependencies: ["action", "mail.store", "menu", "orm", "pwa", "ui", "view"],
    start(env, services) {
        const crmOffline = new CrmOfflineCoordinator(env, services, {
            notification: usePlugin(NotificationPlugin),
            offline: usePlugin(OfflinePlugin),
        });
        env.crmOffline = crmOffline;
        crmOffline.start();
        return crmOffline;
    },
};

class CrmOfflineCoordinator {
    constructor(env, { action, "mail.store": mail, menu, orm, pwa, ui, view }, { notification, offline }) {
        this.env = env;
        this.action = action;
        this.mail = mail;
        this.menu = menu;
        this.notification = notification;
        this.offline = offline;
        this.orm = orm.silent;
        this.pwa = pwa;
        this.ui = ui;
        this.viewService = view;
        this.state = proxy({
            ownerActive: false,
            checking: false,
            awaitingScope: false,
            checkingOnlineBoot: false,
            savedScopeBlocked: false,
            savedCompanyScopeChecked: true,
            scopeReason: "",
            readRevision: 0,
            transportLoss: 0,
            crmLost: false,
            crmActionActive: false,
            bootOffline: getOfflineBootEpoch() !== null,
            availability: false,
            keyAvailable: false,
            guardUnavailable: false,
            reason: "",
            navigationReason: "",
            persistence: null,
            evicted: false,
            pauseReason: null,
            sessionExpired: false,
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
        this.provenanceRevision = 0;
        this.loads = new Map();
        this.crmRequests = new WeakSet();
        this.companySelection = companyIds();
    }

    start() {
        this.offline.configureKeyed(HANDLER, {
            readinessRoute: READY,
            onCheckStart: (options) => this.beginRevalidation(options),
            onScopeCheck: () => this.scopePaint,
            onResponse: (response) => this.onCrmResponse(response),
            revalidate: (scope, current) => this.revalidate(scope, current),
            prepareQueueKey: (assurance) => this.ensureQueueKey(assurance),
            renewQueueKey: (assurance) => {
                if (this.isPhoneOrApp()) {
                    return this.ensureQueueKey(assurance);
                }
                this.state.keyAvailable = false;
            },
            onSettlement: (entry, outcome, answer) => this.onWriteSettlement(entry, outcome, answer),
            onRetired: (retirement) => this.onKeyedRetired(retirement),
            getOfflineIntake: () => this.getOfflineIntake(),
            invalidateIntake: (assurance) => {
                this.state.guardUnavailable = true;
                return this.saveIntakeReadiness(assurance, null);
            },
        });
        const removePurge = registerPurge((owner, reason) => this.onOwnerEnded(owner, reason));
        useListener(userBus, "ACTIVE_COMPANIES_CHANGED", () => this.onCompaniesChanged());
        useListener(rpcBus, "RPC:REQUEST", ({ detail }) => {
            const { data, url } = detail;
            if (url === "/web/session/identity/check" && data.params.type) {
                this.identityAttempt = data.id;
            }
            if (!this.offline.isKeyedRpc(detail) && isCrmRequest(data.params, this.mail)) {
                this.crmRequests.add(data);
            }
            this.trackPipelineBootRequest(detail);
        });
        useListener(rpcBus, "RPC:RESPONSE", ({ detail }) => this.onResponse(detail));
        const stopActionReads = observeRPCDiskReads("/web/action/load", (reference) => {
            this.bootActionRead = reference;
        });
        const stopViewReads = observeRPCDiskReads("get_views", (reference) => {
            const { model, kwargs } = cacheParams(reference);
            if (model === LEAD && kwargs.options?.action_id && kwargs.options.load_filters) {
                this.bootViewRead = reference;
            }
        });
        onWillDestroy(() => {
            stopActionReads();
            stopViewReads();
        });
        useListener(rpcBus, "CLEAR-CACHES", ({ detail }) => this.onCacheClear(detail));
        let controller;
        const onActionChange = () => {
            queueMicrotask(() => {
                const current = this.action.currentController;
                this.state.crmActionActive = this.isCrmAction();
                if (current !== controller) {
                    controller = current;
                    this.state.navigationReason = "";
                    if (current?.action?.xml_id !== PIPELINE) {
                        this.activePipeline = null;
                    }
                    if (this.state.crmActionActive) {
                        this.recheckScope();
                    }
                }
                this.syncGate();
            });
        };
        useListener(browser, "online", () => this.recheckScope());
        useListener(this.env.bus, "ACTION_MANAGER:UPDATE", onActionChange);
        useListener(this.env.bus, "ACTION_MANAGER:UI-UPDATED", onActionChange);
        onActionChange();
        let wasOffline = this.offline.isOffline();
        const stopGateEffect = effect(() => {
            const offline = this.offline.isOffline();
            if (this.isDegraded()) {
                this.startInitialization?.();
            }
            const previous = wasOffline;
            wasOffline = offline;
            if (!previous && offline) {
                this.state.transportLoss++;
            } else if (previous && !offline && !this.secureContext && !this.owner) {
                this.state.crmLost = false;
            }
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
            this.clearGate();
            removePurge();
            stopGateEffect();
            stopQueueEffect();
        });
        const binding = Promise.withResolvers();
        this.binding = binding.promise;
        this.startInitialization = () => {
            this.startInitialization = null;
            binding.resolve(this.disposed ? null : this.bindOwner());
        };
        this.initialization = this.binding
            .then((owner) => this.initialize(owner))
            .finally(() => {
                this.desktopInitializing = false;
            });
        if (this.isPhoneOrApp() || this.isDegraded()) {
            this.startInitialization();
        } else {
            this.desktopInitializing = true;
            useListener(this.env.bus, "WEB_CLIENT_READY", () => this.scheduleDesktopInitialization());
            if (odoo.isReady !== false) {
                this.scheduleDesktopInitialization();
            }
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

    get ownerActive() {
        return this.state.ownerActive && this.owner?.epoch === getBoundOfflineOwner()?.epoch;
    }

    isCrmApp() {
        return (
            this.pwa.isScopedApp && isDisplayStandalone() && getOfflineWorkerScope() === CRM_OFFLINE_SCOPE
        );
    }

    isPhoneOrApp() {
        return this.ui.isSmall || this.isCrmApp();
    }

    isDegraded() {
        return this.state.bootOffline || this.state.crmLost || this.offline.isOffline();
    }

    isReadDegraded() {
        return this.isDegraded() && (!this.state.savedScopeBlocked || this.state.checking || this.offline.isOffline());
    }

    isDegradedCrmAction() {
        return this.state.crmActionActive && this.isDegraded();
    }

    async bindOwner() {
        if (this.state.bootOffline) {
            bindCrmOfflineBootRoute(this.action, this.offline);
            this.offline.setOffline(true);
        } else {
            scheduleStandaloneOwnerBinding();
        }
        const owner = await getActiveOwner();
        const trusted = matchesOwner(owner) && (await (
            this.state.bootOffline ? hasTrustedOfflineBinding(owner) : isOwnerActive(owner)
        ));
        if (!trusted || this.disposed || owner !== getBoundOfflineOwner()) {
            return null;
        }
        this.owner = owner;
        this.state.ownerActive = true;
        this.state.availability = true;
        if (this.state.bootOffline) {
            this.state.reason = getCrmOfflineBootNotice(owner);
        }
        return owner;
    }

    async initialize(owner) {
        if (!owner || this.disposed || !this.ownerActive) {
            return;
        }
        await this.restoreIntakeReadiness();
        if (this.disposed || !this.ownerActive) {
            return;
        }
        if (!this.state.bootOffline && this.isCrmApp() && browser.navigator.serviceWorker) {
            void this.registerScopedWorker(browser.navigator.serviceWorker);
        }
        const onlineBoot = !this.isDegraded();
        const boot = this.offline.bootKeyed(HANDLER, owner, {
            eager: onlineBoot && this.isPhoneOrApp(),
            onlineBoot,
        });
        const generation = this.generation;
        const store = await this.getStore();
        if (store && this.isCurrent(generation)) {
            await this.refreshSavedFacts(store, generation);
        }
        await boot;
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

    savedPipelineScope() {
        return `${this.owner?.epoch}:${this.companySelection.join(",")}:${this.state.readRevision}`;
    }

    requiresNetworkRead() {
        return this.state.savedScopeBlocked || this.state.checking ||
            this.state.awaitingScope || this.revokedSelection || !this.state.savedCompanyScopeChecked;
    }

    canUseSavedData() {
        return this.ownerActive && !this.requiresNetworkRead() && this.isDegraded();
    }

    canStageNetworkCapture() {
        return this.desktopInitializing && !this.disposed && !this.isDegraded() && !this.isPhoneOrApp();
    }

    canCapture() {
        return (this.ownerActive || this.canStageNetworkCapture()) &&
            !this.requiresNetworkRead() && !this.isDegraded() &&
            (!this.isPhoneOrApp() || this.checkedCompanies);
    }

    isCurrent(generation) {
        return (
            !this.disposed &&
            this.ownerActive &&
            generation === this.generation &&
            sameCompanies(this.companySelection, companyIds())
        );
    }

    retireLoads(pendingRead) {
        this.generation++;
        this.retireProvenance();
        if (pendingRead) {
            pendingRead.checkedScope = true;
            pendingRead.generation = this.generation;
            this.loads.set(pendingRead.channel, pendingRead);
            this.state.ages[pendingRead.channel] = null;
        }
    }

    retireProvenance(networkView) {
        this.pipelineCapture = null;
        this.loads.clear();
        if (networkView) {
            this.provenanceRevision++;
            this.loads.set(networkView.channel, networkView);
        }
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
            setAccessVersion(version) {
                access = Promise.resolve({ version });
            },
        });
        this.loads.set(channel, token);
        this.state.ages[channel] = null;
        return token;
    }

    trackPipelineSwitch(actionId, viewType) {
        const attempt = { actionId, viewType, transportLoss: this.state.transportLoss };
        this.pipelineSwitch = attempt;
        return () => {
            if (this.pipelineSwitch === attempt) {
                this.pipelineSwitch = undefined;
            }
        };
    }

    beginPipelineLoad({ actionId, viewType } = {}) {
        const attempt = this.pipelineSwitch;
        const switching = attempt && attempt.actionId === actionId && attempt.viewType === viewType;
        if (switching) {
            this.pipelineSwitch = undefined;
        }
        return Object.assign(this.beginLoad("view"), {
            readRevision: this.state.readRevision,
            transportLoss: switching ? attempt.transportLoss : this.state.transportLoss,
        });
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
        return (staged || this.isCurrent(token.generation)) && this.loads.get(token.channel) === token &&
            (token.readRevision === undefined || this.state.readRevision === token.readRevision);
    }

    get checkingPipelineScope() {
        return this.state.awaitingScope || this.state.checking;
    }

    async waitForPipelineScope(token) {
        const { promise, resolve } = Promise.withResolvers();
        const stop = effect(() => {
            if (!this.checkingPipelineScope || !Object.hasOwn(this.state.ages, token.channel) ||
                !this.isLoadCurrent(token)) {
                resolve();
            }
        });
        await promise;
        stop();
    }

    canNavigateHeldPipeline(token) {
        return token?.held?.() && Object.hasOwn(this.state.ages, token.channel) &&
            this.isLoadCurrent(token) && !this.requiresNetworkRead();
    }

    cacheOptions(token) {
        const revision = this.provenanceRevision;
        return {
            onSource: ({ source, savedAt }) => {
                if (revision !== this.provenanceRevision || !this.isLoadCurrent(token) ||
                    token.network || this.state.checking) {
                    return;
                }
                token.network = source === "network";
                token.usedSavedSource ||= !token.network;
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
            !["getPipeline", "listPipelines", "listPipelineChoices", "getLead", "getHistory", "getHistoryMetadata",
                "getHistoryPage", "getPrimedList"].includes(method)
        ) {
            return;
        }
        const generation = this.generation;
        if (this.isDegraded() && !this.owner) {
            this.startInitialization?.();
            await this.binding;
        }
        if (this.historyClear && ["getHistory", "getHistoryMetadata", "getHistoryPage"].includes(method)) {
            return;
        }
        const isCurrent = () =>
            (this.canUseSavedData() || (method === "getPipeline" && this.canNavigateHeldPipeline(token))) &&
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
        if (method === "getHistory" || method === "getHistoryMetadata") {
            this.state.historyControls = result
                ? this.historyControlFacts(args[0], result.activities?.value)
                : null;
        } else if (method === "getLead" && token?.channel === "view") {
            this.state.leadIds = new Set(result ? [args[0]] : []);
        }
        return result;
    }

    async refreshVisibleLeadIds(ids, token) {
        if (token && this.isLoadCurrent(token) && this.action.currentController?.action?.xml_id === PIPELINE) {
            this.activePipeline = [...new Set(ids)];
        }
        if (!token || !this.canUseSavedData() || !this.isLoadCurrent(token)) {
            return;
        }
        const previous = this.visibleLeadRead;
        const revision = this.state.readRevision;
        if (previous?.token === token && previous.revision === revision && sameCompanies(previous.ids, ids)) {
            return;
        }
        const read = (this.visibleLeadRead = { token, revision, ids });
        const isCurrent = () => this.visibleLeadRead === read && this.state.readRevision === revision &&
            this.canUseSavedData() && this.isLoadCurrent(token);
        this.state.leadIds = new Set();
        const store = await this.getStore();
        const access = await token.access;
        if (!store || !access || !isCurrent()) {
            return;
        }
        const saved = await store.getSnapshotMembership(ids, { isCurrent, accessVersion: access.version });
        if (isCurrent()) {
            this.state.leadIds = new Set(saved);
            this.removeGate?.refreshLeadMembership();
        }
    }

    async capture(method, args, token, savedAt, pipelineAccess) {
        if (!["savePipeline", "saveLead", "saveHistory"].includes(method)) {
            return false;
        }
        const history = method === "saveHistory";
        const { owner, provenanceRevision } = this;
        const isCurrent = history
            ? () => this.ownerActive && this.owner === owner && this.isLoadCurrent(token) &&
                token.readRevision === this.state.readRevision && !this.requiresNetworkRead() && !this.historyClear
            : () => provenanceRevision === this.provenanceRevision && this.ownerActive &&
                this.canCapture() && this.isLoadCurrent(token);
        if (history && (token.historyId === undefined || !this.canCapture() || !isCurrent())) {
            return false;
        }
        const originalAccess = history && Promise.resolve(this.getStore()).then((store) =>
            store?.getAccessVersion({ isCurrent })
        );
        const idle = !this.isPhoneOrApp() && browser.requestIdleCallback &&
            new Promise((resolve) => browser.requestIdleCallback(resolve));
        let access;
        if (history) {
            [access] = await Promise.all([originalAccess, idle, this.initialization]);
        } else {
            if (idle) {
                await idle;
            }
            await this.initialization;
        }
        const store = isCurrent() && (await this.getStore());
        if (!store || !isCurrent()) {
            return false;
        }
        access = history ? access : pipelineAccess ?? await token.access;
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
            if (method === "saveHistory") {
                this.state.historyControls = this.historyControlFacts(args[0], args[1].activities);
            } else if (method === "savePipeline") {
                const choice = summarizePipeline({ ...args[0], savedAt: savedAt ?? args[0].savedAt });
                const isSame = ({ path, viewType, teamId }) =>
                    path === choice.path && viewType === choice.viewType && teamId === choice.teamId;
                if (!this.state.pipelines.some((item) => isSame(item) && item.savedAt > choice.savedAt)) {
                    this.state.pipelines = [choice, ...this.state.pipelines.filter((item) => !isSame(item))]
                        .sort((a, b) => b.savedAt - a.savedAt);
                }
            }
            if (!this.state.evicted && (await store.getEvictionNotice({ isCurrent })) && isCurrent()) {
                this.state.evicted = true;
            }
        }
        return saved && isCurrent();
    }

    async recordPipelineRender(pipeline, token) {
        if (this.isLoadCurrent(token)) {
            this.activePipeline = [...new Set(pipeline.leadIds)];
        }
        const data = token.diskData?.has("root")
            ? [...token.diskData.values()].sort((a, b) => a.key.localeCompare(b.key))
            : [];
        pipeline = { ...pipeline, bootData: diskKeys(data) };
        if (this.ownerActive && !this.isPhoneOrApp() && this.canCapture() && this.isLoadCurrent(token) &&
            token.network && !token.usedSavedSource && !token.readFailed) {
            this.pipelineCapture = { token, pipeline, access: token.access };
        }
        if (!(await this.capture("savePipeline", [pipeline], token, pipeline.savedAt))) {
            return false;
        }
        if (this.isPhoneOrApp() && this.canCapture() && this.isCurrent(token.generation)) {
            this.primedScopes ??= new Set();
            const scope = JSON.stringify([this.owner.epoch, this.companySelection]);
            if (!this.primedScopes.has(scope)) {
                this.primedScopes.add(scope);
                void this.prime(token.generation);
                void this.requestPersistence(token.generation);
            }
        }
        this.pipelineShell = { token, pipeline, data };
        void this.prepareShell(this.pipelineShell);
        return true;
    }

    async refreshSavedFacts(store, generation) {
        const revision = this.state.readRevision;
        const isCurrent = () => !this.requiresNetworkRead() && this.isCurrent(generation) &&
            this.state.readRevision === revision;
        if (!isCurrent()) {
            return;
        }
        const options = { isCurrent };
        const [pipelines, eviction, ...lists] = await Promise.all([
            store.listPipelineChoices(options),
            store.getEvictionNotice(options),
            ...READ_LISTS.map((name) => store.getPrimedList(name, options)),
        ]);
        if (isCurrent()) {
            this.state.pipelines = pipelines ?? [];
            this.state.evicted = Boolean(eviction);
            this.state.lists = Object.fromEntries(READ_LISTS.map((name, i) => [name, lists[i]]));
        }
    }

    onCompaniesChanged() {
        this.companySelection = companyIds();
        this.state.savedCompanyScopeChecked = !this.checkedCompanyScopes ||
            this.checkedCompanyScopes.has(this.companySelection.join(","));
        this.activePipeline = null;
        this.state.checking = false;
        this.state.awaitingScope = false;
        this.checkedCompanies = false;
        this.state.intakeReadiness = null;
        this.state.keyAvailable = false;
        this.revokedSelection = this.companySelection.some((id) =>
            this.allowedCompanies && !this.allowedCompanies.has(id)
        );
        this.storeTask = null;
        this.state.pipelines = [];
        this.state.lists = {};
        this.state.leadIds = new Set();
        this.state.revokedLeadIds = new Set();
        this.resetPipelineBootRequests();
        this.pipelineBootRefreshAfter = undefined;
        this.pipelineSwitch = null;
        this.scopePaint = null;
        this.state.checkingOnlineBoot = false;
        this.retireLoads();
        this.dropMail();
        this.env.bus.trigger("CRM_OFFLINE:HISTORY_INVALIDATED");
        const generation = this.generation;
        void Promise.resolve(this.getStore()).then((store) => {
            if (store && this.isCurrent(generation)) {
                return this.refreshSavedFacts(store, generation);
            }
        });
        void this.restoreIntakeReadiness();
        void this.refreshEntries(this.offline.keyedRevision());
    }

    onOwnerEnded(owner, reason) {
        if (reason !== "versionchange") {
            clearCrmTeamSelection(owner);
        }
        if (this.disposed || (this.owner ? this.owner.epoch !== owner.epoch : !matchesOwner(owner))) {
            return;
        }
        this.state.ownerActive = false;
        this.state.sessionExpired = reason === "session_expired";
        this.queueProjection = null;
        this.queueRefresh = null;
        this.threadNotes = null;
        this.state.entries = [];
        this.state.pipelines = [];
        this.state.lists = {};
        this.state.leadIds = new Set();
        this.state.revokedLeadIds = new Set();
        this.state.reason = getCrmOfflineReason("session_expired");
        this.state.navigationReason = "";
        this.state.intakeReadiness = null;
        this.state.keyAvailable = false;
        this.storeTask = null;
        this.view = null;
        this.resetPipelineBootRequests();
        this.pipelineSwitch = null;
        this.scopePaint = null;
        this.retireLoads();
        this.dropMail();
    }

    resetPipelineBootRequests() {
        this.pipelineActionRequest = null;
        this.pipelineViewRequest = null;
        this.pipelineBootAction = null;
        this.pipelineShell = null;
        this.bootActionRead = null;
        this.bootViewRead = null;
    }

    onCacheClear(tables) {
        this.pipelineBootRefreshAfter = Date.now();
        if (this.internalClear) {
            this.retireProvenance();
            return;
        }
        this.resetPipelineBootRequests();
        if (!this.ownerActive) {
            this.retireLoads();
            return;
        }
        const wasBlocked = this.state.savedScopeBlocked;
        const view = this.loads.get("view");
        const keepNetworkView = !this.isPhoneOrApp() && !this.isDegraded() && !this.requiresNetworkRead() &&
            view?.network && !view.usedSavedSource && !view.readFailed && this.isLoadCurrent(view);
        const capture = !tables && keepNetworkView && this.pipelineCapture?.token === view && this.pipelineCapture;
        this.state.savedScopeBlocked = true;
        if (keepNetworkView) {
            this.historyRevision = (this.historyRevision ?? 0) + 1;
            this.retireProvenance(view);
        } else {
            this.retireLoads();
            this.state.readRevision++;
        }
        this.state.pipelines = [];
        this.state.lists = {};
        this.state.leadIds = new Set();
        this.dropMail();
        const generation = this.generation;
        const isCurrent = () => this.isCurrent(generation);
        const options = { allCompanies: true, preserveAccessSignature: true, isCurrent };
        const clear = Promise.resolve(this.getStore()).then(async (store) => {
            const access = capture && await capture.access;
            const nextAccessVersion = access && this.isLoadCurrent(view) && crypto.randomUUID();
            const clearedForCapture = nextAccessVersion && await store?.clearReadData({
                ...options, accessVersion: access.version, nextAccessVersion,
            });
            const cleared = clearedForCapture || await store?.clearReadData(options);
            if (!isCurrent() || this.historyClear !== clear || (keepNetworkView && this.checkingPipelineScope)) {
                return;
            }
            if (cleared && !wasBlocked) {
                this.state.savedScopeBlocked = false;
                if (!keepNetworkView) {
                    this.finishRevalidation();
                }
                if (clearedForCapture && this.isLoadCurrent(view)) {
                    view.setAccessVersion(nextAccessVersion);
                    view.diskData?.clear();
                    const pipeline = { ...capture.pipeline, bootData: [] };
                    void this.capture("savePipeline", [pipeline], view, pipeline.savedAt, { version: nextAccessVersion });
                }
            } else {
                this.withholdUnverifiedReads(isCurrent);
            }
        }).finally(() => {
            if (this.historyClear === clear) {
                this.historyClear = null;
            }
        });
        this.historyClear = clear;
        this.env.bus.trigger("CRM_OFFLINE:HISTORY_INVALIDATED");
    }

    trackPipelineBootRequest({ data, url }) {
        if (!this.secureContext || (url !== PIPELINE_ACTION_URL && url !== PIPELINE_VIEWS_URL)) {
            return;
        }
        const action = this.action.currentController?.action;
        const actionId = action?.xml_id === PIPELINE ? action.id :
            this.menu.getAll().find(({ xmlid }) => xmlid === PIPELINE_MENU)?.actionID;
        const request = { data, generation: this.generation };
        if (url === PIPELINE_ACTION_URL) {
            const selector = data.params.action_id;
            if (["crm", PIPELINE].includes(selector) ||
                (typeof selector === "number" && (actionId === undefined || actionId === selector))) {
                this.pipelineActionRequest = request;
            }
        } else {
            const { context, options, views } = data.params.kwargs;
            if (
                options.action_id && (actionId === undefined || actionId === options.action_id) &&
                options.load_filters && sameCompanies(context.allowed_company_ids, this.companySelection) &&
                views.some(([, type]) => type === "search")
            ) {
                this.pipelineViewRequest = request;
            }
        }
    }

    onResponse(detail) {
        const shell = this.pipelineShell;
        if (shell && !this.shellCapture && !detail.error &&
            [this.pipelineActionRequest, this.pipelineViewRequest].some(
                (request) => request?.data === detail.data && request?.generation === this.generation
            )) {
            void this.prepareShell(shell);
        }
        if (this.identityAttempt !== undefined && detail.data?.id === this.identityAttempt) {
            this.identityAttempt = undefined;
            if (
                !detail.error &&
                detail.result === null &&
                this.ownerActive &&
                (this.state.pauseReason === "check_identity" ||
                    this.offline.getKeyedPauseReason(HANDLER) === "check_identity")
            ) {
                void this.resumeAfterIdentityCheck();
            }
        }
        if (this.crmRequests.delete(detail.data)) {
            this.onCrmResponse(detail);
        }
    }

    onCrmResponse({ error }) {
        if (error instanceof ConnectionLostError) {
            if (!this.state.crmLost && !this.offline.isOffline()) {
                this.state.transportLoss++;
            }
            this.state.crmLost = true;
        } else if (!error && !this.state.checking && this.state.crmLost) {
            if (this.ownerActive) {
                void this.offline.revalidateKeyed(HANDLER);
            } else if (!this.offline.isOffline()) {
                this.state.crmLost = false;
            }
        }
    }

    getOfflineIntake() {
        const readiness = this.state.intakeReadiness;
        return this.ownerActive &&
            !this.requiresNetworkRead() &&
            readiness?.ready && readiness.registryHash === (this.verifiedHash ?? session.registry_hash) &&
            sameCompanies(readiness.companyIds, companyIds())
            ? readiness
            : null;
    }

    async restoreIntakeReadiness() {
        const generation = this.generation;
        const { owner } = this;
        const companies = companyIds();
        const registryHash = this.verifiedHash ?? session.registry_hash;
        try {
            const journal = await getOfflineJournal();
            const readiness = await journal?.getIntakeReadiness(owner, companies, registryHash);
            const key = readiness && (await getQueueKey());
            if (this.isCurrent(generation) && readiness?.ready && key) {
                this.state.intakeReadiness = markRaw({ ...readiness, owner, companyIds: companies });
                this.state.keyAvailable = true;
            }
        } catch {
            // Intake stays unavailable if local storage cannot be read.
        }
    }

    async saveIntakeReadiness({ owner, companyIds: companies, registryHash }, readiness) {
        if (!readiness) {
            this.state.intakeReadiness = null;
        }
        const generation = this.generation;
        try {
            const journal = await getOfflineJournal();
            if (journal) {
                await journal.setIntakeReadiness(owner, companies, registryHash, readiness);
                if (readiness && this.isCurrent(generation)) {
                    this.state.intakeReadiness = markRaw({ ...readiness, owner, companyIds: companies });
                }
            }
        } catch {
            // Uncommitted eligibility cannot authorize offline intake.
        }
    }

    requestReadiness(isCurrent) {
        const xhr = new browser.XMLHttpRequest();
        return rpc(READY, {}, { silent: true, xhr }).catch((error) => {
            if (xhr.status === 404) {
                if (isCurrent()) {
                    this.state.guardUnavailable = true;
                }
                return {};
            }
            if (isCurrent()) {
                this.onCrmResponse({ error });
            }
            throw error;
        });
    }

    async ensureQueueKey(scope) {
        const { owner, registryHash } = scope;
        const generation = this.generation;
        const current = () => this.isCurrent(generation) && sameCompanies(scope.companyIds, companyIds());
        if (!current() || this.isDegraded() || !(await isOwnerActive(owner))) {
            return;
        }
        try {
            if (await getQueueKey()) {
                return;
            }
            this.keyPreparation ??= this.requestReadiness(current)
                .then(async ({ wrap_key: wrapKey, ...report }) => {
                    if (current() && trustedReport(report, registryHash)) {
                        this.state.guardUnavailable = report.ready === false;
                        this.onCrmResponse({});
                        if (report.ready) {
                            return prepareQueueKey(wrapKey);
                        }
                    }
                    if (current()) {
                        await this.saveIntakeReadiness(scope, null);
                    }
                })
                .finally(() => (this.keyPreparation = null));
            await this.keyPreparation;
        } catch {
            // The strict intake transaction still requires a usable key.
        }
    }

    recheckScope() {
        if (this.ownerActive && this.state.savedScopeBlocked && !this.state.checking &&
            !this.offline.isOffline()) {
            void this.offline.revalidateKeyed(HANDLER);
        }
    }

    isFormReadWithheld() {
        return this.checkingPipelineScope && (!this.state.checkingOnlineBoot || this.isDegraded());
    }

    pendingPipelineRead() {
        const token = this.loads.get("view");
        return token?.pending && this.isLoadCurrent(token) &&
            (token.held?.() || token.transportLoss < this.state.transportLoss) ? token : undefined;
    }

    beginRevalidation({ onlineBoot = false } = {}) {
        if (this.disposed) {
            return;
        }
        const pending = this.pendingPipelineRead();
        this.state.checkingOnlineBoot = onlineBoot && !this.state.awaitingScope && !this.isDegraded();
        this.state.checking = true;
        this.state.awaitingScope = true;
        this.state.savedScopeBlocked = true;
        this.checkedCompanyScopes = new Set();
        this.state.savedCompanyScopeChecked = false;
        this.checkedCompanies = false;
        this.state.keyAvailable = false;
        this.scopePaint = null;
        if (!this.state.checkingOnlineBoot) {
            this.retireLoads(pending);
            const paint = [];
            this.env.bus.trigger("CRM_OFFLINE:REVALIDATING", { paint });
            this.scopePaint = Promise.all(paint);
        }
        const generation = this.generation;
        return () => {
            if (!this.disposed && this.generation === generation && this.state.checking) {
                if (this.ownerActive) {
                    this.state.scopeReason = getCrmOfflineReason("scope_unverified");
                    void invalidateBootReadiness();
                }
                this.finishRevalidation();
            }
        };
    }

    finishRevalidation() {
        const onlineBoot = this.state.checkingOnlineBoot;
        this.scopePaint = null;
        this.state.awaitingScope = false;
        this.state.checking = false;
        this.state.checkingOnlineBoot = false;
        this.env.bus.trigger("CRM_OFFLINE:REVALIDATED", { onlineBoot });
    }

    async revalidate(scope, current = () => true) {
        if (!matchesOwner(scope.owner) || !this.ownerActive || !this.state.checking) {
            return null;
        }
        this.state.bootOffline = false;
        const generation = this.generation;
        const isCurrent = () => current() && this.isCurrent(generation);
        const { report, key } = await this.requestReadiness(isCurrent)
            .then(async ({ wrap_key: wrapKey, ...report }) => {
                if (!isCurrent() || !trustedReport(report, scope.registryHash)) {
                    return { report, key: null };
                }
                this.state.guardUnavailable = report.ready === false;
                this.state.crmLost = false;
                const key = report.ready && this.strictDurability && this.state.availability &&
                    await prepareQueueKey(wrapKey);
                return { report, key };
            });
        if (!isCurrent()) {
            return null;
        }
        if (!trustedReport(report, scope.registryHash) || !report.ready) {
            await this.saveIntakeReadiness(scope, null);
            if (!trustedReport(report, scope.registryHash) || !isCurrent()) {
                return null;
            }
        }
        const store = await this.getStore();
        const checked = store && await this.revalidateData(store, scope, report, isCurrent);
        if (!checked || !isCurrent()) {
            return null;
        }
        const { ready, registry_hash, v, unsafe_paths, onchange_fields, lost_action_id } = report;
        const readiness = { ready, registry_hash, v, unsafe_paths, onchange_fields, lost_action_id,
            registryHash: scope.registryHash };
        const priority = this.activePipeline ?? [];
        this.checkedCompanyScopes = new Set(
            checked.scopes.map(({ context }) => context.allowed_company_ids.join(","))
        );
        this.state.savedCompanyScopeChecked = this.checkedCompanyScopes.has(this.companySelection.join(","));
        this.state.savedScopeBlocked = false;
        this.checkedCompanies = true;
        this.state.scopeReason = "";
        this.state.reason = "";
        this.finishRevalidation();
        void this.refreshSavedFacts(store, generation);
        if (key && !this.revokedSelection) {
            await this.saveIntakeReadiness(scope, readiness);
        }
        if (!isCurrent()) {
            return null;
        }
        this.state.keyAvailable = Boolean(key);
        if (this.isDegraded() || this.state.savedScopeBlocked) {
            return null;
        }
        void this.refreshSavedLeads(checked, priority, generation);
        return { ...readiness, ready: ready && Boolean(key), companyIds: scope.companyIds };
    }

    async revalidateData(store, scope, { access_signature: signature }, isCurrent) {
        const options = { isCurrent };
        const previous = await store.getAccessSignature(options);
        const changed = previous !== signature ||
            (scope.registryChanged && scope.registryHash !== this.verifiedHash);
        const allowed = new Set(scope.allowedCompanyIds);
        if (!isCurrent()) {
            return;
        }
        this.allowedCompanies = allowed;
        this.revokedSelection = !sameCompanies(this.companySelection, scope.companyIds);
        if (changed && !scope.registryChanged && !this.revokedSelection) {
            await this.preservePipelineActionParams(store, scope.registryHash, options);
        }
        if (!isCurrent()) {
            return;
        }
        const purged = changed
            ? await store.clearReadData({ allCompanies: true, isCurrent })
            : await store.purgeRevokedCompanies(scope.allowedCompanyIds, options);
        if (!isCurrent()) {
            return;
        }
        if (!purged || changed || this.revokedSelection || scope.revokedCompanyIds.length) {
            this.invalidateReads();
        }
        if (!purged || this.revokedSelection) {
            return;
        }
        const access = await store.getAccessVersion(options);
        if (!access) {
            return;
        }
        const checked = { scopes: [], accessVersion: access.version };
        const removed = [];
        let invalidated = false;
        const collect = (selected, ids) => {
            invalidated = true;
            if (selected) {
                removed.push(...ids);
            }
        };
        try {
            if (!(await this.checkSavedScopes(store, allowed, checked, isCurrent, collect))) {
                return;
            }
        } finally {
            if (invalidated && isCurrent()) {
                this.invalidateReads(removed);
            }
        }
        if (await store.saveAccessSignature(signature, { ...options, accessVersion: checked.accessVersion }) && isCurrent()) {
            this.verifiedHash = scope.registryHash;
            return checked;
        }
    }

    onWriteSettlement(entry, outcome, answer) {
        const { value: { request: { params } } } = entry;
        const companies = (params.kwargs?.context ?? params.context)?.allowed_company_ids;
        if (!this.ownerActive || entry.epoch !== this.owner.epoch || !sameCompanies(companies, companyIds())) {
            return;
        }
        const ids = getCrmOperationLeadIds(entry.value).filter(Number.isSafeInteger);
        if (ids.length === 1 && outcome.reason === "lead_unavailable") {
            this.invalidateLead(ids[0]);
        } else if (ids.length && outcome.state === "retired" && !answer?.applied) {
            this.env.bus.trigger("CRM_OFFLINE:LEADS_SETTLED", { ids });
        }
    }

    invalidateLead(id) {
        if (!this.ownerActive || this.isLeadRevoked(id)) {
            return;
        }
        this.invalidateReads([id]);
        const generation = this.generation;
        const isCurrent = () => this.isCurrent(generation);
        void Promise.resolve(this.getStore()).then(async (store) => {
            if (isCurrent() && !(await store?.evictLeads([id], { isCurrent }))) {
                this.withholdUnverifiedReads(isCurrent);
            }
        });
    }

    invalidateReads(ids) {
        this.historyRevision = (this.historyRevision ?? 0) + 1;
        this.state.revokedLeadIds = ids
            ? new Set([...this.state.revokedLeadIds, ...ids])
            : new Set();
        this.dropMail(ids);
        this.state.pipelines = [];
        this.state.leadIds = new Set();
        if (!ids) {
            this.state.lists = {};
        }
        this.state.readRevision++;
        this.internalClear = true;
        try {
            rpcBus.trigger("CLEAR-CACHES");
        } finally {
            this.internalClear = false;
        }
        this.env.bus.trigger("CRM_OFFLINE:READ_DATA_INVALIDATED", { ids });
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

    async checkSavedScopes(store, allowed, checked, isCurrent, collect) {
        const scopes = await store.listCompanyScopes({ isCurrent, accessVersion: checked.accessVersion });
        if (!scopes) {
            return false;
        }
        const selected = (companies) => sameCompanies(companies, this.companySelection);
        for (const companies of [this.companySelection, ...scopes.filter((ids) => !selected(ids))]) {
            if (!companies.every((id) => allowed.has(id))) {
                return false;
            }
            const scopedStore = await store.forCompanyScope(companies);
            if (!scopedStore) {
                return false;
            }
            const context = { ...user.context, allowed_company_ids: companies, active_test: false };
            const scope = { store: scopedStore, context, selected: selected(companies) };
            let after;
            do {
                const options = { isCurrent, accessVersion: checked.accessVersion };
                const page = await scopedStore.getRetainedLeadIds({ after, limit: ID_BATCH, ...options });
                if (!page || !isCurrent()) {
                    return false;
                }
                after = page.next;
                if (page.ids.length) {
                    const visible = new Set(await this.orm.search(LEAD, [["id", "in", page.ids]], { context }));
                    const missing = page.ids.filter((id) => !visible.has(id));
                    if (!isCurrent() || !(await this.invalidateMissing(scope, missing, checked, isCurrent, collect))) {
                        return false;
                    }
                }
            } while (after !== null);
            checked.scopes.push(scope);
        }
        return isCurrent();
    }

    async invalidateMissing({ store, selected }, ids, checked, isCurrent,
        collect = (selected, ids) => this.invalidateReads(selected ? ids : [])) {
        if (!ids.length) {
            return true;
        }
        const outcome = await store.invalidateLeads(ids, { isCurrent, accessVersion: checked.accessVersion });
        if (!outcome || !isCurrent()) {
            return false;
        }
        if (outcome.changed) {
            collect(selected, ids);
            const access = await store.getAccessVersion({ isCurrent });
            if (!access) {
                return false;
            }
            checked.accessVersion = access.version;
        }
        return true;
    }

    async refreshSavedLeads(checked, priority, generation) {
        const isCurrent = () => this.isCurrent(generation) && !this.isDegraded() &&
            !this.state.savedScopeBlocked;
        try {
            for (const scope of checked.scopes) {
                const first = new Set(scope.selected ? priority : []);
                if (!(await this.refreshLeadPages(scope, [...first], checked, isCurrent))) {
                    return;
                }
                let after;
                do {
                    const page = await scope.store.getRetainedLeadIds({ after, limit: ID_BATCH,
                        isCurrent, accessVersion: checked.accessVersion });
                    if (!page || !isCurrent() || !(await this.refreshLeadPages(
                        scope, page.ids.filter((id) => !first.has(id)), checked, isCurrent
                    ))) {
                        return;
                    }
                    after = page.next;
                } while (after !== null);
            }
        } catch (error) {
            if (isCurrent() && !(error instanceof ConnectionLostError)) {
                this.state.scopeReason = getCrmOfflineReason("scope_refresh_failed");
            }
        }
    }

    async refreshLeadPages(scope, ids, checked, isCurrent) {
        for (let offset = 0; offset < ids.length; offset += REFRESH_BATCH) {
            if (!isCurrent() || !(await this.refreshLeadBatch(
                scope, ids.slice(offset, offset + REFRESH_BATCH), checked, isCurrent
            ))) {
                return false;
            }
        }
        return isCurrent();
    }

    async refreshLeadBatch(scope, ids, checked, isCurrent) {
        const { store, context, selected } = scope;
        const options = () => ({ isCurrent, accessVersion: checked.accessVersion });
        const snapshots = await Promise.all(ids.map(async (id) => ({
            id,
            detail: await store.getLead(id, options()),
            history: await store.getHistoryRefresh(id, options()),
        })));
        const groups = new Map();
        for (const { id, detail } of snapshots) {
            if (detail) {
                const { specification } = detail.data;
                const key = JSON.stringify(specification, (_key, value) =>
                    value && value.constructor === Object
                        ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
                        : value
                );
                if (!groups.has(key)) {
                    groups.set(key, { specification, ids: [] });
                }
                groups.get(key).ids.push(id);
            }
        }
        const missing = [];
        let partial = false;
        let failed = false;
        for (const { specification, ids } of groups.values()) {
            await this.isolateAccessFailures(ids,
                (batch) => this.orm.webRead(LEAD, batch, { context, specification }),
                async (batch, records) => {
                    if (!records) {
                        const id = batch[0];
                        const record = await this.readAuthorizedFields(id, specification, context, isCurrent);
                        if (record) {
                            const saved = await store.saveLead(id, { specification, records: [record] }, options());
                            failed ||= !saved;
                            partial ||= saved;
                        } else {
                            missing.push(id);
                        }
                        return;
                    }
                    const byId = new Map(records.map((record) => [record.id, record]));
                    for (const id of batch) {
                        const record = byId.get(id);
                        if (record) {
                            await store.saveLead(id, { specification, records: [record] }, options());
                        } else {
                            missing.push(id);
                        }
                    }
                }, isCurrent);
        }
        if (!isCurrent()) {
            return false;
        }
        if (failed || !(await this.invalidateMissing(scope, missing, checked, isCurrent))) {
            return this.withholdUnverifiedReads(isCurrent);
        }
        if (partial && isCurrent()) {
            this.invalidateReads([]);
        }
        let reload = partial || missing.length > 0;
        const missingIds = new Set(missing);
        const histories = snapshots.filter(({ id, history }) => history && !missingIds.has(id));
        const patches = await this.refreshHistories(histories, context, isCurrent);
        const denied = [...patches].filter(([, patch]) => patch.denied).map(([id]) => id);
        if (denied.length && isCurrent()) {
            const visible = new Set(await this.orm.search(LEAD, [["id", "in", denied]], { context }));
            const revoked = denied.filter((id) => !visible.has(id));
            if (!isCurrent() || !(await this.invalidateMissing(scope, revoked, checked, isCurrent))) {
                return this.withholdUnverifiedReads(isCurrent);
            }
            reload ||= revoked.length > 0;
            for (const id of revoked) {
                patches.delete(id);
            }
        }
        if (reload && isCurrent()) {
            const generation = this.generation;
            const currentStore = await this.getStore();
            if (currentStore && isCurrent()) {
                void this.refreshSavedFacts(currentStore, generation);
            }
        }
        for (const [id, { denied, values }] of patches) {
            if (!isCurrent()) {
                return false;
            }
            if (denied) {
                const outcome = await store.discardHistory(id, options());
                if (!outcome) {
                    return this.withholdUnverifiedReads(isCurrent);
                }
                if (outcome.changed) {
                    const access = await store.getAccessVersion({ isCurrent });
                    if (!access) {
                        return this.withholdUnverifiedReads(isCurrent);
                    }
                    checked.accessVersion = access.version;
                    if (selected) {
                        this.historyRevision = (this.historyRevision ?? 0) + 1;
                        this.dropMail([id]);
                        for (const part of ["metadata", "messages"]) {
                            const channel = `history:${id}:${part}`;
                            this.loads.delete(channel);
                            delete this.state.ages[channel];
                        }
                        reload = true;
                    }
                }
            }
            for (const payload of values) {
                await store.saveHistory(id, payload, options());
            }
        }
        if (reload && isCurrent()) {
            this.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
        }
        return isCurrent();
    }

    async isolateAccessFailures(batch, request, receive, isCurrent) {
        if (!batch.length || !isCurrent()) {
            return;
        }
        let result;
        try {
            result = await request(batch);
        } catch (error) {
            if (!LEAD_ERRORS.has(error.exceptionName)) {
                throw error;
            }
            if (batch.length > 1) {
                const mid = Math.floor(batch.length / 2);
                await this.isolateAccessFailures(batch.slice(0, mid), request, receive, isCurrent);
                await this.isolateAccessFailures(batch.slice(mid), request, receive, isCurrent);
                return;
            }
        }
        if (isCurrent()) {
            await receive(batch, result);
        }
    }

    async readAuthorizedFields(id, specification, context, isCurrent) {
        let primary;
        const read = (fields) => this.orm.webRead(LEAD, [id], { context, specification: fields });
        await this.isolateAccessFailures([id], () => read({}), (_batch, records) => {
            primary = records?.find((record) => record.id === id);
        }, isCurrent);
        if (primary) {
            await this.isolateAccessFailures(Object.entries(specification),
                (fields) => read(Object.fromEntries(fields)),
                (_fields, records) => Object.assign(primary, records?.find((record) => record.id === id)),
                isCurrent);
        }
        return primary;
    }

    async refreshHistories(histories, context, isCurrent) {
        const metadata = (id, request_list) => ({ id, name: "mail.thread", params: { request_list } });
        const requests = histories.flatMap(({ id, history: { requestList, windows } }) => [
            ...(requestList.length ? [metadata(id, requestList)] : []),
            ...windows.map(({ before, after, around, limit }) => ({ id,
                name: "/mail/thread/messages", params: { fetch_params: { before, after, around, limit } } })),
        ]);
        const patches = new Map();
        const request = (batch) => rpc("/mail/store", { context, fetch_params: batch.map((item, index) => {
            const { id, name, params } = item;
            if (params.fetch_params) {
                item.requestOrder = nextHistoryRequestOrder();
            }
            return [name, { thread_model: LEAD, thread_id: id, ...params }, index + 1];
        }) }, { silent: true });
        const receive = async (batch, data) => {
            for (const [index, { id, name, params, requestOrder }] of batch.entries()) {
                const fields = params.request_list;
                if (!data && fields?.length > 1) {
                    const mid = Math.floor(fields.length / 2);
                    await this.isolateAccessFailures([metadata(id, fields.slice(0, mid)),
                        metadata(id, fields.slice(mid))], request, receive, isCurrent);
                    continue;
                }
                if (!patches.has(id)) {
                    patches.set(id, { denied: false, values: [] });
                }
                const patch = patches.get(id);
                const payload = data && this.mail.projectCrmChatter(name, data, id, params, index + 1, requestOrder);
                if (payload) {
                    patch.values.push(payload);
                } else {
                    patch.denied = true;
                }
            }
        };
        for (let offset = 0; offset < requests.length && isCurrent(); offset += MAIL_BATCH) {
            await this.isolateAccessFailures(requests.slice(offset, offset + MAIL_BATCH), request, receive, isCurrent);
        }
        return patches;
    }

    withholdUnverifiedReads(isCurrent) {
        if (isCurrent()) {
            this.state.savedScopeBlocked = true;
            this.state.scopeReason = getCrmOfflineReason("scope_unverified");
            this.offline.invalidateKeyedReadiness(HANDLER);
            this.invalidateReads();
            this.finishRevalidation();
        }
        return false;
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
                    ["crm_team_member_ids", "any", [
                        ["active", "=", true],
                        ["crm_team_id", "any", [
                            ["active", "=", true],
                            "|", ["company_id", "=", false], ["company_id", "in", this.companySelection],
                            ["crm_team_member_ids", "any", [["user_id", "=", this.owner.uid], ["active", "=", true]]],
                        ]],
                    ]],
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
                    const list = READ_LISTS[index];
                    if (isCurrent() && (await store.savePrimedList(list, values, {
                        accessVersion: access.version,
                        isCurrent,
                    })) && isCurrent()) {
                        this.state.lists[list] = values;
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
    }

    async requestPersistence(generation) {
        if (!this.secureContext || !this.isPhoneOrApp() || !this.isCurrent(generation)) {
            return;
        }
        let granted = false;
        try {
            const storage = browser.navigator.storage;
            await storage?.persist?.();
            granted = Boolean(await storage?.persisted?.());
        } catch (error) {
            if (!(error instanceof TypeError) && error.name !== "SecurityError") {
                throw error;
            }
        }
        if (this.isCurrent(generation)) {
            this.state.persistence = granted;
        }
    }

    loadPipelineViews(action) {
        const views = action.views.some(([, type]) => type === "search")
            ? action.views : [...action.views, [action.search_view_id?.[0] || false, "search"]];
        const context = makeContext([action.context], user.context);
        return this.viewService.loadViews({ context, resModel: LEAD, views }, {
            actionId: action.id, loadActionMenus: action.target !== "new", loadIrFilters: true,
        });
    }

    async preservePipelineActionParams(store, registryHash, options) {
        const scope = getOfflineWorkerScope();
        const controller = this.action.currentController;
        const action = controller?.action;
        if (!scope || registryHash !== session.registry_hash || controller?.virtual || action?.xml_id !== PIPELINE) {
            return;
        }
        const journal = await getOfflineJournal();
        const ready = await journal?.getBootReadiness(scope, this.owner.epoch);
        const saved = ready?.registryHash === registryHash && await store.getReadiness({ ...ready, scope }, options);
        if (!options.isCurrent() || this.action.currentController?.action !== action) {
            return;
        }
        const refs = this.pipelineBootReferences({ actionId: action.id, viewType: controller.props?.type }, saved, action);
        this.pipelineBootAction = { scope, registryHash, action, ...refs };
    }

    pipelineBootReferences(pipeline, saved, action) {
        const requestRef = (url, request) => request?.generation === this.generation &&
            getRPCDiskReference(url, request.data.params);
        const context = { ...user.context, ...pick(action?.context ?? {}, "active_id", "active_ids") };
        delete context.params;
        const fieldsMatch = (reference) => {
            const params = cacheParams(reference);
            return params.context?.uid === this.owner.uid &&
                sameCompanies(params.context.allowed_company_ids, this.companySelection) &&
                [pipeline.actionId, PIPELINE, "crm"].includes(params.action_id);
        };
        const viewMatches = (reference) => {
            const { context, options, views } = cacheParams(reference).kwargs;
            return context.uid === this.owner.uid && sameCompanies(context.allowed_company_ids, this.companySelection) &&
                options.action_id === pipeline.actionId && Boolean(options.mobile) === this.ui.isSmall &&
                views.some(([, type]) => type === pipeline.viewType);
        };
        const restored = saved?.actionParams && deepEqual(saved.actionParams.context, context) &&
            getRPCDiskReference(PIPELINE_ACTION_URL, saved.actionParams);
        const scope = getOfflineWorkerScope();
        const prior = this.pipelineBootAction;
        const preserved = prior?.scope === scope && prior.registryHash === session.registry_hash &&
            prior.action === action ? prior : undefined;
        const aliases = ["crm", pipeline.actionId, PIPELINE].map((action_id) =>
            getRPCDiskReference(PIPELINE_ACTION_URL, { action_id, context })
        );
        return {
            actions: [this.bootActionRead, requestRef(PIPELINE_ACTION_URL, this.pipelineActionRequest),
                ...(preserved?.actions ?? []), restored, saved?.inputs?.action, ...aliases].filter(
                (reference) => reference && fieldsMatch(reference)
            ),
            views: [this.bootViewRead, requestRef(PIPELINE_VIEWS_URL, this.pipelineViewRequest),
                ...(preserved?.views ?? []), saved?.inputs?.view].filter((reference) => reference && viewMatches(reference)),
        };
    }

    pipelineDataAvailable(data, registryHash, readKey, notBefore) {
        const inScope = (reference) => {
            const { context, kwargs } = cacheParams(reference);
            const scoped = context ?? kwargs?.context;
            return scoped?.uid === this.owner.uid && sameCompanies(scoped.allowed_company_ids, this.companySelection);
        };
        return data.length > 0 && data.every(inScope) && readRPCDiskEntries(data, registryHash, readKey, notBefore);
    }

    async verifyPipelineDisk(pipeline, { actions, views }, registryHash, readKey, notBefore) {
        const firstCommitted = async (references, matches) => {
            const seen = new Set();
            for (const reference of references) {
                if (!seen.has(reference.key)) {
                    seen.add(reference.key);
                    const result = await readRPCDiskEntries([reference], registryHash, readKey, notBefore);
                    if (matches(result?.[0])) {
                        return reference;
                    }
                }
            }
        };
        const [action, view] = await Promise.all([
            firstCommitted(actions, (action) => action?.id === pipeline.actionId && action.path === "crm"),
            firstCommitted(views, (view) => Boolean(view?.views?.[pipeline.viewType]?.arch)),
        ]);
        if (!action || !view) {
            return;
        }
        const actionParams = cacheParams(action);
        const viewParams = cacheParams(view);
        const requests = pipelineBootRequests({ actionParams, viewParams }, pipeline.actionId, this.companySelection);
        if (requests && await hasPipelineBootEntries(requests, pipeline, registryHash, notBefore)) {
            const [actionKey, viewKey] = diskKeys([action, view]);
            return { inputs: { action: actionKey, view: viewKey, data: pipeline.bootData }, actionParams, viewParams };
        }
    }

    async refreshPipelineBootEntries(pipeline, { actions, views }, isCurrent) {
        const actionParams = actions[0] && cacheParams(actions[0]);
        const viewParams = views[0] && cacheParams(views[0]);
        const requests = pipelineBootRequests({ actionParams, viewParams }, pipeline.actionId, this.companySelection);
        if (!requests || !isCurrent()) {
            return false;
        }
        await Promise.all(requests.map(([url, params]) =>
            rpc(url, params, { silent: true, cache: { type: "disk", noCache: true } })
        ));
        return true;
    }

    async prepareShell(shell) {
        const { token, pipeline, data } = shell;
        const scope = getOfflineWorkerScope();
        const workers = browser.navigator.serviceWorker;
        const registryHash = session.registry_hash;
        const action = this.action.currentController?.action;
        const refreshAfter = this.pipelineBootRefreshAfter;
        const isCurrent = () =>
            this.pipelineShell === shell && this.canCapture() && this.isLoadCurrent(token) &&
            this.pipelineBootRefreshAfter === refreshAfter &&
            getOfflineWorkerScope() === scope && registryHash === session.registry_hash &&
            (!this.verifiedHash || registryHash === this.verifiedHash);
        if (!scope || !workers || !registryHash || !data.length || !isCurrent()) {
            return;
        }
        if (scope === CRM_OFFLINE_SCOPE) {
            if (!this.isCrmApp()) {
                return;
            }
            if (!(await this.registerScopedWorker(workers))) {
                return;
            }
        }
        const [store, access] = await Promise.all([this.getStore(), token.access, document.fonts?.ready]);
        while (this.shellCapture && isCurrent()) {
            await this.shellCapture.promise;
        }
        if (!store || !access || !isCurrent()) {
            return;
        }
        const assets = (this.bootAssets ??= bootResources());
        if (!assets.length) {
            return;
        }
        const capture = (this.shellCapture = Promise.withResolvers());
        try {
            const options = { accessVersion: access.version, isCurrent };
            const journal = await getOfflineJournal();
            if (!journal || !isCurrent()) {
                return;
            }
            const { epoch } = this.owner;
            const getReady = () => journal.getBootReadiness(scope, epoch);
            const ready = await getReady();
            const generation = ready?.generation;
            const generationIsCurrent = async () => (await getReady())?.generation === generation && isCurrent();
            const saved = generation && await store.getReadiness({ ...ready, scope }, options);
            const readKey = await getReadKey();
            const dataAvailable = () => this.pipelineDataAvailable(data, registryHash, readKey, refreshAfter);
            if (!isCurrent() || !(await dataAvailable()) || !isCurrent()) {
                return;
            }
            const getReferences = () => this.pipelineBootReferences(pipeline, saved, action);
            const readInputs = () => this.verifyPipelineDisk(pipeline, getReferences(), registryHash, readKey, refreshAfter);
            let proof = await readInputs();
            if (!proof && refreshAfter !== undefined &&
                await this.refreshPipelineBootEntries(pipeline, getReferences(), isCurrent)) {
                proof = await readInputs();
            }
            const inputs = proof?.inputs;
            const matchesBookmark = async () => {
                const bookmark = await store.getPipeline(null, options);
                return isCurrent() && bookmark?.actionId === pipeline.actionId &&
                    bookmark.path === pipeline.path && bookmark.viewType === pipeline.viewType &&
                    bookmark.teamId === pipeline.teamId &&
                    JSON.stringify(bookmark.bootData) === JSON.stringify(inputs.data);
            };
            if (!inputs || !(await matchesBookmark()) || !(await generationIsCurrent())) {
                return;
            }
            const exactInputs = JSON.stringify(proof);
            const canPublishInputs = async () => isCurrent() && await dataAvailable() &&
                JSON.stringify(await readInputs()) === exactInputs && await matchesBookmark();
            const controller = workers.controller;
            if (generation) {
                const sameInputs = deepEqual([saved?.inputs, saved?.actionParams, saved?.viewParams],
                    [proof.inputs, proof.actionParams, proof.viewParams]);
                const cached = this.shellProof;
                if (sameInputs && cached?.generation === generation && cached.assets === assets &&
                    cached.controller === controller) {
                    return;
                }
                const restored = await restoreOfflinePrecache({ ...ready, scope, epoch }, assets);
                if (restored) {
                    this.shellProof = { generation, assets, controller };
                    if (!sameInputs && await isOfflineBootReady(restored) && await canPublishInputs() &&
                        await generationIsCurrent()) {
                        await store.saveReadiness({ ...saved, ...restored, ...proof }, options);
                    }
                    return;
                }
                if (!(await generationIsCurrent())) {
                    return;
                }
            }
            const ack = await precacheOfflineShell({ scope, assets });
            if (!ack) {
                return;
            }
            const current = () => isCurrent() && ack.scope === scope && ack.epoch === epoch &&
                Boolean(ack.generation) && ack.registryHash === registryHash;
            if (await setOfflineBootReady(ack, {
                isCurrent: current,
                save: async () => await canPublishInputs() &&
                    store.saveReadiness({ ...ack, registryHash, ...proof }, { ...options, isCurrent: current }),
            })) {
                this.shellProof = { generation: ack.generation, assets, controller };
                if (ack.previousGeneration && ack.previousGeneration !== ack.generation) {
                    await store.discardReadiness(scope, ack.previousGeneration, options);
                }
            } else if (ack.generation) {
                await store.discardReadiness(scope, ack.generation, options);
            }
        } catch (error) {
            if (!(error instanceof ConnectionLostError) && !LEAD_ERRORS.has(error.exceptionName) &&
                !SESSION_ERRORS.has(error.exceptionName) &&
                error.exceptionName !== "odoo.addons.web.controllers.action.MissingActionError") {
                throw error;
            }
        } finally {
            this.shellCapture = null;
            capture.resolve();
        }
    }

    async registerScopedWorker(workers) {
        this.workerRegistration ??= workers
            .register(`/${CRM_SCOPED_APP_ID}/offline/service-worker.js`, {
                scope: CRM_OFFLINE_SCOPE,
            })
            .catch((error) => {
                if (error.name !== "SecurityError" && !(error instanceof TypeError)) {
                    throw error;
                }
                return null;
            });
        return this.workerRegistration;
    }

    refreshEntries(revision) {
        const owner = this.owner;
        const generation = this.generation;
        const current = () => this.isCurrent(generation) && revision === this.offline.keyedRevision();
        if (!current()) {
            return;
        }
        if (this.queueRefresh?.revision === revision && this.queueRefresh.generation === generation) {
            return this.queueRefresh.task;
        }
        const task = (async () => {
            const previous = this.queueProjection;
            const result = await this.offline.keyedProjection(previous?.revision);
            if (!current()) {
                return;
            }
            if (!previous || !result || result.reset) {
                this.state.entries = [];
                this.queueProjection = new CrmQueueProjection(this.state.entries);
            }
            const projection = this.queueProjection;
            for (const entry of result?.entries ?? []) {
                projection.apply(entry);
            }
            projection.revision = result?.revision;
            const pausedKey = projection.states.get("paused")?.values().next().value;
            this.state.pauseReason = this.offline.getKeyedPauseReason(HANDLER) ||
                (pausedKey ? projection.get(pausedKey).reason || "session_expired" : null);
            this.state.queueRevision = revision;
            if (this.queueRefresh?.task === task && !result && this.owner?.epoch === owner.epoch) {
                this.queueRefresh = null;
            }
        })();
        this.queueRefresh = { revision, generation, task };
        return task;
    }

    _queueEntry(key) {
        return this.queueProjection
            ? this.queueProjection.get(key)
            : this.state.entries.find((entry) => entry.key === key);
    }

    onKeyedRetired({ owner, details }) {
        if (!this.ownerActive || owner.epoch !== this.owner.epoch || !details ||
            !this.reviewLeadScope() || !sameCompanies(details.companies, companyIds()) ||
            this.isLeadRevoked(details.leadId)) {
            return;
        }
        const { leadId, messageId } = details;
        this.env.bus.trigger("CRM_OFFLINE:NOTE_RETIRED", { leadId, messageId, generation: this.generation });
    }

    canReadNoteThread(thread) {
        return thread?.model === LEAD && thread.id > 0 && thread.hasReadAccess === true &&
            Boolean(this.reviewLeadScope()) && !this.isLeadRevoked(thread.id);
    }

    getThreadNotes(thread) {
        if (!this.canReadNoteThread(thread)) {
            return [];
        }
        const { id } = thread;
        const scope = this.reviewLeadScope();
        const revision = this.offline.keyedRevision();
        const previous = this.threadNotes;
        if (previous?.id === id && previous.scope === scope && previous.revision === revision) {
            return previous.entries;
        }
        const notes = (this.threadNotes = { id, scope, revision, entries: [] });
        void this.getChatterEntries(id).then((entries) => {
            if (this.threadNotes !== notes || !this.canReadNoteThread(thread) ||
                this.reviewLeadScope() !== scope || this.offline.keyedRevision() !== revision) {
                return;
            }
            notes.entries = entries.filter(({ action, state, key }) =>
                action === "note" && ["pending", "rejected"].includes(state) &&
                !this.offline.isKeyedFirstAttempt(key)
            ).map(({ key, state, input }) => ({ key, state, text: input?.noteText ?? "" }));
            if (notes.entries.length && this.queueProjection) {
                this.state.entries = [...this.state.entries];
                this.queueProjection.entries = this.state.entries;
            }
        });
        return notes.entries;
    }

    _isReviewEntryInScope({ route }) {
        return this.reviewLeadScope() && sameCompanies(route.companies, companyIds());
    }

    _canShowEntryDetail(entry) {
        return (
            this._isReviewEntryInScope(entry) &&
            !LEAD_UNAVAILABLE_REASONS.has(entry.reason) &&
            !entry.route.ids.some((id) => this.isLeadRevoked(id))
        );
    }

    _describeEntry({ key, seq, dependency, route, ...entry }) {
        const projected = Boolean(route);
        route ??= crmOfflineOperations.project(entry.value, entry.creates);
        const { state, time, reason } = entry;
        const { ids, action, fields } = route;
        const inScope = projected || route.companies
            ? this._isReviewEntryInScope({ route })
            : this.reviewLeadScope();
        const showTargets = inScope && state === "pending" && !LEAD_UNAVAILABLE_REASONS.has(reason);
        const targets = showTargets ? ids.flatMap((id, index) =>
            Number.isInteger(id) && !this.isLeadRevoked(id)
                ? [{ id, fields: fields?.[fields.length === 1 ? 0 : index] ?? [] }]
                : []
        ) : [];
        const retryable = entry.retryable ?? (projected &&
            this.reviewRetryable?.revision === this.offline.keyedRevision() && this.reviewRetryable.keys.has(key));
        const summary = {
            key, seq, time, state, reason, action,
            ...(inScope && retryable && { retryable: true }),
            ...(targets.length && (ids.length === 1 ? { leadId: targets[0].id } : { targets })),
            ...(showTargets && fields && (targets.length || entry.creates) && {
                fields: entry.creates ? fields : targets.map((target) => target.fields),
            }),
        };
        if (!projected) {
            const legacyNote = entry.value.kind === "message_post" && entry.value.noteText === undefined;
            const showInput = inScope && (!legacyNote || route.companies) &&
                (["rejected", "blocked"].includes(state) || (entry.creates && showTargets));
            const input = showInput ? crmOfflineOperations.describe(entry).input : undefined;
            return { ...summary, dependency, ...(input && { input }) };
        }
        return { ...summary, dependencyAction: dependency && this._queueEntry(dependency)?.route?.action };
    }

    getEntries(leadId) {
        if (!this.ownerActive || this.state.pauseReason) {
            return [];
        }
        const projection = this.queueProjection;
        if (leadId && projection && (this.state.queueRevision === undefined || !this.reviewLeadScope())) {
            return [];
        }
        const rows = leadId && projection ? projection.forTargets(companyIds(), [leadId]) : this.state.entries;
        const entries = rows.map((entry) => this._describeEntry(entry));
        if (!leadId) {
            return entries;
        }
        return entries.flatMap((entry) => {
            const target = entry.targets?.find(({ id }) => id === leadId);
            return target ? [{ ...entry, leadId, fields: [target.fields] }] :
                entry.leadId === leadId ? [entry] : [];
        });
    }

    getReviewEntry(key) {
        const entry = this.ownerActive && !this.state.pauseReason && this._queueEntry(key);
        return entry ? this._describeEntry(entry) : undefined;
    }

    async getReviewPage(after = 0) {
        if (!this.ownerActive || this.state.pauseReason) {
            return { entries: [] };
        }
        if (!this.queueProjection) {
            return { entries: this.getEntries() };
        }
        const revision = this.offline.keyedRevision();
        const scope = this.reviewLeadScope();
        const current = () => this.ownerActive && !this.state.pauseReason &&
            revision === this.offline.keyedRevision() && scope === this.reviewLeadScope();
        await this.refreshEntries(revision);
        const keys = await this.offline.keyedReviewKeys(HANDLER, after, REVIEW_PAGE_SIZE + 1);
        if (!current()) {
            return { entries: [] };
        }
        const page = keys.slice(0, REVIEW_PAGE_SIZE).map((key) => this._queueEntry(key)).filter(Boolean);
        const showInput = (entry) => ["rejected", "blocked"].includes(entry.state)
            ? this._isReviewEntryInScope(entry)
            : entry.creates && entry.state === "pending" && this._canShowEntryDetail(entry);
        const detailKeys = page.filter(showInput).map(({ key }) => key);
        const details = detailKeys.length ? await this.offline.keyedEntries(HANDLER, { keys: detailKeys }) : [];
        if (!current()) {
            return { entries: [] };
        }
        if (this.reviewRetryable?.revision !== revision) {
            this.reviewRetryable = { revision, keys: new Set() };
        }
        const inputs = new Map();
        for (const entry of details) {
            if (canRetryCrmOperation(entry)) {
                this.reviewRetryable.keys.add(entry.key);
            }
            const summary = this._queueEntry(entry.key);
            if (summary && showInput(summary)) {
                inputs.set(entry.key, crmOfflineOperations.describe(entry).input);
            }
        }
        return {
            entries: page.map((entry) => ({ ...this._describeEntry(entry), input: inputs.get(entry.key) })),
            next: keys.length > REVIEW_PAGE_SIZE ? page.at(-1)?.seq : undefined,
        };
    }

    getStatus(context = {}) {
        const onCrmView = context?.onCrmView ||
            (context?.crmOffline === this && context.config?.resModel === LEAD);
        const paused = this.ownerActive && this.state.pauseReason;
        const readable = this.ownerActive && !paused;
        const projection = this.state.queueRevision !== undefined && this.queueProjection;
        const states = projection?.states;
        const count = (state) => readable ? (states?.get(state)?.size ??
            (projection ? 0 : this.state.entries.filter((entry) => entry.state === state).length)) : 0;
        const current = this.offline.keyedSending();
        const flight = current?.name === HANDLER && current;
        const pending = count("pending");
        const rejected = count("rejected") + count("blocked");
        const activeFlight = readable && flight && this._queueEntry(flight.key)?.state === "pending";
        const backlog = rejected || pending > (activeFlight && !flight.resend ? 1 : 0);
        const showFirstFlight = activeFlight && this.isPhoneOrApp();
        const storageUnavailable = readable && this.offline.keyedStorageUnavailable();
        const reason = this.state.scopeReason || (this.state.sessionExpired || this.isDegraded()
            ? this.state.navigationReason || this.state.reason ||
              (!this.secureContext ? getCrmOfflineReason("insecure_context") : "")
            : "");
        return {
            visible: Boolean(
                (onCrmView || this.isCrmAction()) &&
                    (this.state.sessionExpired || this.isDegraded() || backlog || showFirstFlight ||
                        paused || storageUnavailable || this.savedAge() || reason)
            ),
            ownerActive: this.ownerActive || (!this.secureContext && !this.owner),
            pending,
            rejected,
            sending: activeFlight && (backlog || showFirstFlight) ? { key: flight.key, current: 1, total: pending } : null,
            waiting: Boolean(activeFlight),
            paused,
            reason: storageUnavailable ? getCrmOfflineReason("not_available") : reason,
            age: this.savedAge(),
            persistence: this.ownerActive && !paused ? this.state.persistence : null,
            evicted: this.ownerActive && !paused && this.state.evicted,
            guardUnavailable: pending > 0 && this.state.guardUnavailable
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
            this.revokedSelection ||
            (this.isDegraded() && !this.state.savedCompanyScopeChecked)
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

    async openReviewLead(key, close) {
        const getEntry = () => {
            const entry = this._queueEntry(key);
            return entry && this._describeEntry(entry);
        };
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
            if (opened?.action !== action || opened.props?.type !== "form" || opened.props.resId !== leadId) {
                return false;
            }
            close?.();
            return true;
        }
        close?.();
        await this.action.doAction({
            type: "ir.actions.act_window",
            res_model: LEAD,
            res_id: leadId,
            views: [[false, "form"]],
        });
        return true;
    }

    discard(key) {
        const entry = this._queueEntry(key);
        return this.ownerActive && !this.state.pauseReason && ["rejected", "blocked"].includes(entry?.state)
            ? this.offline.discardKeyed(HANDLER, key)
            : Promise.resolve(false);
    }

    async tryAgain(key) {
        const entry = this.getReviewEntry(key);
        return entry && canRetryCrmOperation(entry)
            ? this.offline.retryKeyed(HANDLER, key)
            : { refused: true };
    }

    pendingCreate(key) {
        const entry = this._queueEntry(key);
        return Boolean(entry?.creates && entry.state === "pending" &&
            (entry.route ? this._canShowEntryDetail(entry) : !this.state.pauseReason));
    }

    getTargetEntries(ids, stages, team) {
        if (this.state.queueRevision === undefined || !this.reviewLeadScope()) {
            return [];
        }
        return this.queueProjection?.forTargets(companyIds(), ids, stages, team)
            .filter((entry) => this._canShowEntryDetail(entry)) ?? [];
    }

    async getOverlays(token, { ids = [], stages, team } = {}) {
        const scope = this.reviewLeadScope();
        const current = () => scope && this.reviewLeadScope() === scope && (!token || this.isLoadCurrent(token));
        while (current()) {
            const revision = this.offline.keyedRevision();
            await this.refreshEntries(revision);
            if (!current()) {
                break;
            }
            if (revision !== this.offline.keyedRevision()) {
                continue;
            }
            const keys = this.getTargetEntries(ids, stages, team)
                .filter(({ state, route }) => state === "pending" && ["edit", "move", "create"].includes(route.action))
                .map(({ key }) => key);
            const entries = keys.length ? await this.offline.keyedEntries(HANDLER, { keys }) : [];
            if (current() && revision === this.offline.keyedRevision()) {
                return entries.filter(({ state }) => state === "pending");
            }
        }
        return [];
    }

    async getChatterEntries(leadId) {
        const scope = this.reviewLeadScope();
        const revision = this.offline.keyedRevision();
        await this.refreshEntries(revision);
        if (!scope || this.reviewLeadScope() !== scope) {
            return [];
        }
        const entries = this.getTargetEntries([leadId]);
        const keys = entries.filter(({ route }) => route.action === "note").map(({ key }) => key);
        const notes = keys.length ? await this.offline.keyedEntries(HANDLER, { keys }) : [];
        if (this.reviewLeadScope() !== scope || this.offline.keyedRevision() !== revision) {
            return [];
        }
        return [...notes.map((entry) => ({ key: entry.key, ...crmOfflineOperations.describe(entry) })),
            ...entries.filter(({ route }) => route.action === "activity_done").map((entry) => this._describeEntry(entry))];
    }

    isLeadRevoked(id) {
        return Boolean(this.revokedSelection || this.state.revokedLeadIds.has(id));
    }

    isLeadSaved(id) {
        return this.canUseSavedData() && this.state.leadIds.has(id) && !this.isLeadRevoked(id);
    }

    getPrimedList(name) {
        return this.canUseSavedData() ? this.state.lists[name] : undefined;
    }

    async saveLostReasons(reasons, isCurrent) {
        if (!this.isPhoneOrApp() && browser.requestIdleCallback) {
            await new Promise((resolve) => browser.requestIdleCallback(resolve));
        }
        const store = isCurrent() && (await this.getStore());
        const access = store && (await store.getAccessVersion({ isCurrent }));
        const values = reasons.map(([id, name]) => ({ id, name }));
        if (access && isCurrent() && (await store.savePrimedList("lostReasons", values, {
            accessVersion: access.version,
            isCurrent,
        })) && isCurrent()) {
            this.state.lists.lostReasons = values;
        }
    }

    setViewContext(view) {
        this.view = markRaw(view);
        this.state.navigationReason = "";
        this.syncGate();
        return () => {
            if (this.view === view) {
                this.view = null;
                this.state.navigationReason = "";
                this.syncGate();
            }
        };
    }

    viewCapabilityContext(facts = {}, degraded = this.isDegraded()) {
        const lostReasons = this.getPrimedList("lostReasons");
        return {
            stagesSaved: Boolean(this.getPrimedList("stages")?.length),
            salespeopleSaved: Boolean(this.getPrimedList("salespeople")?.length),
            ...facts,
            ...(degraded && this.requiresNetworkRead() && { saved: false }),
            lostReasonsSaved: Boolean(lostReasons &&
                (!facts.lostReasonId || lostReasons.some(({ id }) => id === facts.lostReasonId))),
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
            readiness: this.state.checking ? null : this.offline.getKeyedIntakeReadiness(HANDLER, degraded),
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
        return this.queueProjection
            ? this.getTargetEntries(ids).some(({ state, route }) => state === "pending" && STATE_ACTIONS.has(route.action))
            : ids.some((id) => this.getEntries(id).some(({ state, action }) =>
                  state === "pending" && STATE_ACTIONS.has(action)
              ));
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

    isLostButton({ type, name, special }) {
        const lostId = this.offline.getKeyedIntakeReadiness(HANDLER, this.isDegraded())?.lost_action_id;
        return !special && type === "action" && Boolean(lostId) && String(lostId) === String(name);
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
        if (action === A.LOST) {
            return this.recordMarker(action, record, record.model.crmRecordFacts?.(record));
        }
        return action ? this.recordMarker(action, record) : false;
    }

    stageMarker(record, stages, disabled, nativeReadonly) {
        const { active, type, won_status } = record.data;
        if (!this.isDegraded() || nativeReadonly || !record.isInEdition || !record.model.crmCanEdit?.() ||
            active !== true || type !== "opportunity" || (won_status !== "pending" && won_status !== "won")) {
            return false;
        }
        const stagesSaved = Boolean(stages?.some?.(({ id }) => id !== record.data.stage_id?.id));
        const marker = this.recordMarker(A.STATUSBAR_STAGE, record, { stagesSaved });
        return disabled && marker?.refusal !== "unsafe" ? false : marker;
    }

    quickAddMarker(group, activeActions, actionId) {
        if (!this.canUseSavedData() || !this.isCrmAction() || group.list.resModel !== LEAD) {
            return false;
        }
        const pipelineSaved = this.state.pipelines.some(
            (pipeline) => pipeline.actionId === actionId && pipeline.viewType === "kanban"
        );
        return this.markerFor(A.QUICK_CREATE, {
            canWrite: activeActions.create,
            columnSaved: pipelineSaved && !group.isFolded && !group.model.useSampleModel,
            quickCreateViewSaved: this.offline.isAvailableOffline(actionId, "kanban_quick_create"),
        });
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

    getUnavailableReasons(actions) {
        if (actions) {
            const reasons = actions.map(({ action, facts }) => this.getCapability(action, facts).reason);
            return [...new Set(reasons.filter(Boolean))].map(getCrmOfflineReason);
        }
        return this.removeGate?.getUnavailableReasons() ??
            getCrmOfflineControlReasons((action, { target, event }) => this.gateDecision(action, target, event));
    }

    getFieldDecision(name, facts = {}) {
        return getCrmOfflineFieldDecision(name, this.capabilityContext(facts));
    }

    getWriteRoute(action, facts) {
        const degraded = this.isDegraded();
        if (action === A.PENDING_STAGE_MOVE && !degraded && !this.isPhoneOrApp()) {
            return { status: S.UNAVAILABLE, reason: "pending_create" };
        }
        return getCrmOfflineWriteRoute(action, this.viewCapabilityContext(facts, degraded));
    }

    getWriteDecision(op, { degraded = this.isDegraded() } = {}) {
        if (this.owner && !this.ownerActive) {
            return { status: S.UNAVAILABLE, reason: "owner_mismatch" };
        }
        if (!degraded && !this.isPhoneOrApp()) {
            return op.dependency
                ? { status: S.UNAVAILABLE, reason: "pending_create" }
                : { status: S.ONLINE };
        }
        if (!this.owner && !degraded && !op.dependency) {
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
        const contextFacts = this.viewCapabilityContext({ ...facts, pendingStateAction, lostReasonId: op.params.lost_reason_id }, degraded);
        const decision = getCrmOfflineWriteRoute(action, contextFacts);
        if (decision.status !== S.PROTECTED_WRITE) {
            return decision;
        }
        const { stagesSaved, salespeopleSaved, tagsSaved, keyAvailable } = contextFacts;
        return {
            ...decision,
            policy: { stagesSaved, salespeopleSaved, tagsSaved, keyAvailable, quickCreate: action === A.QUICK_CREATE },
        };
    }

    refuseOrUseOnline(op, degraded, reason) {
        return degraded || op.dependency ? { status: S.UNAVAILABLE, reason } : { status: S.ONLINE };
    }

    isCrmLeadAction(action = this.action.currentController?.action) {
        return action?.res_model === LEAD || action?.xml_id === PIPELINE;
    }

    isCrmAction() {
        const action = this.action.currentController?.action;
        if (this.isCrmLeadAction(action) || (!action && this.view)) {
            return true;
        }
        const app = action?.id && this.menu.getCurrentApp();
        return app?.xmlid === CRM_MENU_XML_ID && this.menu.getAll().some(
            (menu) => menu.appID === app.id && menu.actionID === action.id
        );
    }

    syncGate() {
        this.state.crmActionActive = this.isCrmAction();
        const isActive = () => !this.disposed && this.isDegraded() && this.isCrmAction();
        const active = isActive();
        const configuration = active && !this.isCrmLeadAction();
        if (this.removeGate && (!active || this.configurationGate !== configuration)) {
            this.clearGate();
        }
        if (active && !this.removeGate) {
            this.configurationGate = configuration;
            this.removeGate = installCrmOfflineGate({
                isActive,
                markNativeControls: configuration,
                decide: (action, { target, event }) => this.gateDecision(action, target, event),
                announceReason: (text, navigation) => configuration
                    ? this.showConfigurationWarning(text)
                    : this.announceReason(text, navigation),
                onAllowedActivation: () => {
                    this.state.navigationReason = "";
                },
            });
            if (configuration) {
                this.showConfigurationWarning(getCrmOfflineReason("not_available"));
            }
        }
    }

    clearGate() {
        this.removeGate?.();
        this.removeGate = null;
        this.state.navigationReason = "";
        this.configurationWarning?.close();
    }

    showConfigurationWarning(text) {
        if (this.configurationWarning?.text === text) {
            return;
        }
        this.configurationWarning?.close();
        this.configurationWarning = {
            text,
            close: this.notification.add(text, {
                sticky: true,
                onClose: () => {
                    this.configurationWarning = null;
                },
            }),
        };
    }

    refreshGateControls(selector) {
        this.removeGate?.refresh(selector);
    }

    gateDecision(action, target, event) {
        if (!this.isCrmLeadAction() && action !== A.RECOVERY && action !== A.SAVED_STATE) {
            return this.getCapability(A.UNAVAILABLE_VIEW);
        }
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
                this.getOfflineIntake()?.ready &&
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
        const saved = this.isSavedControl(action, target, provided);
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
        if (action === A.LEAD) {
            return this.isLeadSaved(facts.leadId);
        }
        if (!this.canUseSavedData()) {
            return false;
        }
        if (action === A.SAVED_STATE) {
            return this.isSavedDestination(target, facts);
        }
        if (action === A.PENDING_LEAD) {
            return this.pendingCreate(facts.placeholder);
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
        if (facts.savedBreadcrumb !== undefined) {
            return facts.savedBreadcrumb;
        }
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
            return url && !facts.savedPipelineBreadcrumb
                ? url.href === path.href
                : facts.path === pipeline.path &&
                      facts.viewType === pipeline.viewType &&
                      facts.teamId === pipeline.teamId;
        });
    }

    announceReason(text, navigation = false) {
        this.state.navigationReason = navigation ? text : "";
        if (!navigation) {
            this.state.reason = text;
        }
    }

    announce(reason, { navigation = false } = {}) {
        this.announceReason(getCrmOfflineReason(reason), navigation);
    }
}

registry.category("services").add("crm_offline", crmOfflineService);
