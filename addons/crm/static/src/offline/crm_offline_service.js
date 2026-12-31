import {
    computed,
    effect,
    markRaw,
    onWillDestroy,
    Plugin,
    proxy,
    toRaw,
    useListener,
    usePlugin,
} from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { cookie } from "@web/core/browser/cookie";
import { isDisplayStandalone } from "@web/core/browser/feature_detection";
import { router } from "@web/core/browser/router";
import { makeContext } from "@web/core/context";
import { Crypto } from "@web/core/crypto";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import {
    getRPCDiskReference,
    isRetiredRPCRead,
    observeRPCDiskReads,
    registerRPCReadAccess,
    revokeRPCCache,
    rpcWithReadScope,
    setRPCDiskViewRead,
} from "@web/core/network/rpc_cache";
import { NotificationPlugin } from "@web/core/notifications/notification_plugin";
import { randomUUID } from "@web/core/offline/offline_journal";
import { markKeyedRevalidationRequest, OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    CRM_OFFLINE_SCOPE,
    CRM_SCOPED_APP_ID,
    endOfflineOwner,
    getActiveOwner,
    getBoundOfflineOwner,
    getOfflineBootAssetURL,
    getOfflineBootEpoch,
    getOfflineFirstView,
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
    registerKeyedListener,
    registerLocalOwnerEnd,
    registerOnlineOwner,
    registerPurge,
    restoreOfflinePrecache,
    scheduleStandaloneOwnerBinding,
    setOfflineBootReady,
} from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { ActionMenus } from "@web/search/action_menus/action_menus";
import { services } from "@web/core/services";
import { user, userBus } from "@web/core/user";
import { deepEqual, pick } from "@web/core/utils/objects";
import { patch } from "@web/core/utils/patch";
import { session } from "@web/session";
import { FormController } from "@web/views/form/form_controller";
import { WebClient } from "@web/webclient/webclient";
import {
    clearCrmTeamSelection,
    isCrmTeamPreferenceChange,
    startCrmTeamPreference,
} from "../views/crm_search_model";
import {
    bindCrmOfflineBootRoute,
    fenceCrmActionRecovery,
    getCrmOfflineBootNotice,
    hasPipelineBootEntries,
    openCrmBootPipelineLead,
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
import {
    getCrmOfflineControlReasons,
    installCrmOfflineGate,
    PENDING_ARTICLE,
} from "./crm_offline_gate";
import { isCrmPipelineAction, sameCompanies } from "./crm_offline_helper";
import {
    canRetryCrmOperation,
    CRM_OFFLINE_HANDLER as HANDLER,
    crmOfflineOperations,
    getCrmOperationLeadIds,
} from "./crm_offline_operations";
import { formatSavedAge, getCrmOfflineReason } from "./crm_offline_reasons";
import {
    nextHistoryRequestOrder,
    openCrmOfflineStore,
    summarizePipeline,
} from "./crm_offline_store";

registerPurge(
    (owner) =>
        getOfflineJournal().then((journal) =>
            journal?.withEndedOwner(owner, clearCrmTeamSelection)
        ),
    { beforeOwnerTransition: clearCrmTeamSelection }
);

const LEAD = "crm.lead";
const STOCK_MERGE_XML_ID = "crm.action_merge_opportunities";
const STOCK_MERGE_MODEL = "crm.merge.opportunity";
const STOCK_MERGE_CLASS = "o_crm_offline_stock_merge";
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
const ACCESS_ERROR = "odoo.exceptions.AccessError";
const LEAD_ERRORS = new Set([ACCESS_ERROR, "odoo.exceptions.MissingError"]);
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
const SAVED_READ_METHODS = new Set([
    "getPipeline",
    "listPipelines",
    "listPipelineChoices",
    "getLead",
    "getHistory",
    "getHistoryMetadata",
    "getHistoryPage",
    "getPrimedList",
]);
const WRITE_ACTIONS = {
    action_archive: A.ARCHIVE,
    action_unarchive: A.UNARCHIVE,
    action_set_won_rainbowman: A.WON,
    action_restore: A.RESTORE,
    web_unlink: A.DELETE,
};

offlineHandlers.add(HANDLER, crmOfflineOperations);

function companyIds() {
    return user.context.allowed_company_ids ?? [];
}

function canEditStage(record, nativeReadonly, active, type, wonStatus) {
    return (
        !nativeReadonly &&
        record.isInEdition &&
        record.model.crmCanEdit?.() &&
        active === true &&
        type === "opportunity" &&
        (wonStatus === "pending" || wonStatus === "won")
    );
}

const REVIEW_PAGE_SIZE = 20;
const LEAD_UNAVAILABLE_REASONS = new Set([
    "lead_unavailable",
    "activity_unavailable",
    "create_withheld",
]);
const READ_INVALIDATION_CHANNEL = "odoo-crm-offline-read-invalidation";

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
            for (const bucket of [
                queueBucket(companies, stage),
                queueBucket(companies, stage, team),
            ]) {
                update(this.creates, bucket);
            }
        }
    }

    apply(entry) {
        const slot = this.slots.get(entry.key);
        if (slot !== undefined) {
            const previous = this.entries[slot];
            if (previous.state === entry.state && deepEqual(toRaw(previous), entry)) {
                return;
            }
            this.updateIndex(previous, false);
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
        if (!this.entries.length) {
            return [];
        }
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
            const bucket = team
                ? queueBucket(companies, stage, team)
                : queueBucket(companies, stage);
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

function isNonemptyString(value) {
    return typeof value === "string" && value.length > 0;
}

function hasReadinessReportPayload(report) {
    const strings = (values) => Array.isArray(values) && values.every(isNonemptyString);
    const hex64 = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
    return (
        strings(report.unsafe_paths) &&
        strings(report.onchange_fields) &&
        hex64(report.access_signature) &&
        hex64(report.wrap_key)
    );
}

function trustedReport(report, registryHash) {
    return (
        report?.v === 1 &&
        Object.keys(report).length === 7 &&
        typeof report.ready === "boolean" &&
        isNonemptyString(report.registry_hash) &&
        report.registry_hash === registryHash &&
        hasReadinessReportPayload(report)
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
        requests?.some?.(
            (request) => Array.isArray(request) && request[1]?.thread_model === LEAD
        ) ||
        (model === "mail.activity" &&
            method === "action_feedback" &&
            args?.[0]?.some?.((id) => mail[model]?.get(id)?.res_model === LEAD))
    );
}

const bootTiming = new Map();
function collectBootTiming(entries) {
    for (const { name, initiatorType } of entries) {
        if (initiatorType === "script" || initiatorType === "css" || initiatorType === "link") {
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
        if (!url) {
            return;
        }
        const { pathname } = new URL(url);
        if (/^\/web\/assets\/[^/]+\/web\.assets_emoji(?:\.min)?\.js$/.test(pathname)) {
            return;
        }
        if (["link", "css"].includes(kind) && /\.(?:woff2?|ttf|otf)$/i.test(pathname)) {
            kind = "font";
        }
        if (kind !== "link") {
            assets.set(url, kind);
        }
    };
    for (const [url, initiator] of timing) {
        add(url, initiator);
    }
    for (const element of head.querySelectorAll(
        'script[src]:not([src=""]), link[href]:not([href=""])'
    )) {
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
    collectBootTiming(browser.performance?.getEntriesByType?.("resource") ?? []);
    collectBootTiming(bootObserver?.takeRecords() ?? []);
    const assets = bootTimingIncomplete ? [] : getCrmBootResources(document.head, bootTiming);
    bootObserver?.disconnect();
    bootTiming.clear();
    return assets;
}

const cacheParams = ({ key }) => JSON.parse(key).params;
const diskKeys = (refs) => refs.map(({ table, key }) => ({ table, key }));
const waitForBootDiskWrites = (refs) => Promise.allSettled(refs.map((ref) => ref.committed?.()));

function sourceAge(source, savedAt) {
    return source === "network" ? null : savedAt;
}

export function useCrmChoiceResponses(crm, model, method, capture) {
    const requests = new WeakMap();
    useListener(rpcBus, "RPC:REQUEST", ({ detail: { data } }) => {
        const { params } = data;
        if (
            params.model === model &&
            params.method === method &&
            sameCompanies(params.kwargs?.context?.allowed_company_ids, companyIds()) &&
            crm.canCapture()
        ) {
            const { generation } = crm;
            const { readRevision } = crm.state;
            requests.set(
                data,
                () =>
                    crm.isCurrent(generation) &&
                    readRevision === crm.state.readRevision &&
                    !crm.state.awaitingScope &&
                    !crm.state.checking &&
                    !crm.revokedSelection
            );
        }
    });
    useListener(rpcBus, "RPC:RESPONSE", ({ detail: { data, error, result } }) => {
        const current = requests.get(data);
        if (!error && current?.()) {
            void capture(result, current);
        }
    });
}

function isCrmStandaloneApp(pwa) {
    return (
        pwa?.isScopedApp && isDisplayStandalone() && getOfflineWorkerScope() === CRM_OFFLINE_SCOPE
    );
}

patch(FormController.prototype, {
    setup() {
        super.setup(...arguments);
        const { config, crmOffline } = this.env;
        if (
            this.props.resModel === STOCK_MERGE_MODEL &&
            config?.actionXmlId === STOCK_MERGE_XML_ID &&
            crmOffline
        ) {
            crmOffline.state.stockMergeActionId = config.actionId;
        }
    },
});

patch(ActionMenus.prototype, {
    async getActionItems(props) {
        const items = await super.getActionItems(props);
        const { config, crmOffline } = this.env;
        if (props.resModel === LEAD && config?.viewSubType === "list" && crmOffline) {
            for (const item of items.filter(({ action }) => action)) {
                Object.defineProperty(item, "class", {
                    get: () =>
                        item.action.id === crmOffline.state.stockMergeActionId
                            ? STOCK_MERGE_CLASS
                            : undefined,
                });
            }
        }
        return items;
    },
});

patch(WebClient.prototype, {
    registerServiceWorker() {
        const { crmOffline } = this.env;
        const scoped = isCrmStandaloneApp(this.env.services?.pwa);
        const root =
            getOfflineWorkerScope() === "/odoo" &&
            crmOffline?.isPipelineActionRequest(router.current.action);
        if (!scoped && !root) {
            return super.registerServiceWorker();
        }
        const workers = browser.navigator.serviceWorker;
        if (!workers) {
            return;
        }
        const watchActivation = () =>
            workers.ready.then(({ active, scope }) => {
                if (!active || new URL(scope).pathname !== (scoped ? CRM_OFFLINE_SCOPE : "/odoo")) {
                    return;
                }
                const finishActivation = () => {
                    if (active.state === "activated") {
                        this.serviceWorkerActivationResolvers.resolve();
                        if (root && !workers.controller) {
                            rpcBus.trigger("CLEAR-CACHES");
                        }
                    }
                };
                if (active.state === "activating") {
                    const onStateChange = () => {
                        if (active.state !== "activating") {
                            active.removeEventListener("statechange", onStateChange);
                            finishActivation();
                        }
                    };
                    active.addEventListener("statechange", onStateChange);
                } else {
                    finishActivation();
                }
            });
        if (root) {
            workers
                .register("/web/service-worker.js", { scope: "/odoo" })
                .then(watchActivation)
                .catch((error) => {
                    console.error("Service worker registration failed, error:", error);
                });
        } else {
            void watchActivation();
        }
    },
});

class CrmTeamPreferencePlugin extends Plugin {
    static id = "crmTeamPreference";
    static sequence = 5;

    setup() {
        if (odoo.isReady !== false) {
            return;
        }
        let current = true;
        this.preference = startCrmTeamPreference(
            () => current && getOfflineBootEpoch() === null && browser.navigator.onLine !== false
        );
        if (!this.preference) {
            return;
        }
        const invalidate = () => {
            current = false;
            this.preference = null;
        };
        const unregister = registerLocalOwnerEnd(invalidate);
        const unregisterPurge = registerPurge(invalidate, { onUnboundVersionChange: true });
        onWillDestroy(() => {
            invalidate();
            unregister();
            unregisterPurge();
        });
        useListener(browser, "offline", invalidate);
        useListener(browser, "storage", (event) => {
            if (isCrmTeamPreferenceChange(event)) {
                invalidate();
            }
        });
        useListener(userBus, "ACTIVE_COMPANIES_CHANGED", invalidate);
    }

    take() {
        const preference = this.preference;
        this.preference = null;
        return preference;
    }
}
services.add(CrmTeamPreferencePlugin);

export const crmOfflineService = {
    dependencies: ["action", "mail.store", "menu", "orm", "pwa", "ui", "view"],
    start(env, services) {
        const crmOffline = new CrmOfflineCoordinator(env, services, {
            notification: usePlugin(NotificationPlugin),
            offline: usePlugin(OfflinePlugin),
        });
        const teamPreference = usePlugin(CrmTeamPreferencePlugin);
        crmOffline.takeTeamPreference = () => teamPreference.take();
        env.crmOffline = crmOffline;
        crmOffline.start();
        return crmOffline;
    },
};

class CrmOfflineCoordinator {
    constructor(
        env,
        { action, "mail.store": mail, menu, orm, pwa, ui, view },
        { notification, offline }
    ) {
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
            peerReplay: null,
            peerReplayOutcome: null,
            replayLossAt: 0,
            crmLost: false,
            crmActionActive: false,
            stockMergeActionId: null,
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
        this.viewsRevision = 0;
        this.loads = new Map();
        this.leadEvictions = new WeakMap();
        this.crmRequests = new WeakSet();
        this.companySelection = companyIds();
    }

    start() {
        const recovery = fenceCrmActionRecovery();
        onWillDestroy(recovery.stop);
        this.offline.configureKeyed(HANDLER, {
            shareReplayStatus: true,
            readinessRoute: READY,
            onCheckStart: (options) => this.beginRevalidation(options),
            onScopeCheck: () => this.scopePaint,
            onResponse: (response) => this.onCrmResponse(response),
            revalidate: (scope, current) => this.revalidate(scope, current),
            prepareQueueKey: (assurance) => this.ensureQueueKey(assurance),
            renewQueueKey: async (assurance) => {
                if (this.isPhoneOrApp()) {
                    return this.ensureQueueKey(assurance);
                }
                const { generation } = this;
                const current = () =>
                    this.isCurrent(generation) &&
                    assurance.owner.epoch === this.owner?.epoch &&
                    sameCompanies(assurance.companyIds, companyIds()) &&
                    this.offline.getKeyedReadiness(HANDLER) === assurance;
                if (current()) {
                    const key = await getQueueKey();
                    if (current()) {
                        this.state.keyAvailable = Boolean(key);
                    }
                }
            },
            onIntakeCommitted: (change) => this.onIntakeCommitted(change),
            onSettlement: (entry, outcome, answer) =>
                this.onWriteSettlement(entry, outcome, answer),
            settlementNotice: (owner, entry, outcome, appliedOnFirstAttempt) =>
                this.makeLeadSettlementNotice(owner, entry, outcome, appliedOnFirstAttempt),
            onRetired: (retirement) => this.onKeyedRetired(retirement),
            getOfflineIntake: () => this.getOfflineIntake(),
            invalidateIntake: (assurance) => {
                this.state.guardUnavailable = true;
                return this.saveIntakeReadiness(assurance, null);
            },
        });
        const removePurge = registerPurge((owner, reason) => this.onOwnerEnded(owner, reason));
        const removeKeyedListener = registerKeyedListener(
            (owner, kind, notice, startedAt, details) => {
                if (kind === "watch_flight" || kind === "watch_end") {
                    this.onPeerReplay(owner, kind, notice, startedAt, details);
                } else if (kind === "revision" && notice?.name === HANDLER) {
                    const pending = Promise.all([
                        this.peerLeadSettlement,
                        this.onPeerLeadSettlement(owner, notice.payload),
                    ]).finally(() => {
                        if (this.peerLeadSettlement === pending) {
                            this.peerLeadSettlement = undefined;
                        }
                    });
                    this.peerLeadSettlement = pending;
                }
            }
        );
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
        this.pipelineMenuActionId = computed(
            () => this.menu.getAll().find(({ xmlid }) => xmlid === PIPELINE_MENU)?.actionID
        );
        const matchesPipelineAction = (key) =>
            this.isPipelineActionRequest(cacheParams({ key }).action_id);
        const matchesPipelineView = (key) => {
            if (!key.startsWith(`{"url":"${PIPELINE_VIEWS_URL}",`)) {
                return false;
            }
            const { model, kwargs } = cacheParams({ key });
            return model === LEAD && this.isPipelineViewRequest(kwargs);
        };
        const stopActionReads = observeRPCDiskReads(
            PIPELINE_ACTION_URL,
            matchesPipelineAction,
            (reference) => {
                this.bootActionRead = reference;
            }
        );
        const stopViewReads = observeRPCDiskReads("get_views", matchesPipelineView, (reference) => {
            this.bootViewRead = reference;
        });
        const stopAccess = registerRPCReadAccess(
            (table, key) => {
                if (table === PIPELINE_ACTION_URL) {
                    return matchesPipelineAction(key);
                }
                return (
                    key.startsWith('{"url":"/web/dataset/call_kw/crm.lead/') ||
                    key.startsWith('{"url":"/web/dataset/call_kw/crm.stage/') ||
                    (table === "has_group" &&
                        cacheParams({ key }).args?.[1] === "crm.group_use_recurring_revenues")
                );
            },
            () => this.onPeerRPCCacheRevocation()
        );
        onWillDestroy(() => {
            stopActionReads();
            stopViewReads();
            stopAccess();
        });
        useListener(rpcBus, "CLEAR-CACHES", ({ detail }) => this.onCacheClear(detail));
        let controller;
        const onActionChange = ({ detail } = {}) => {
            const initial = this.initialPipelineDispatch;
            if (detail?.componentProps?.resModel === LEAD && initial?.routeIsCurrent()) {
                initial.props = detail.componentProps;
            }
            queueMicrotask(() => {
                const current = this.action.currentController;
                this.state.crmActionActive = this.isCrmAction();
                if (current !== controller) {
                    const dispatch = this.initialPipelineDispatch;
                    const checkedInitialMount =
                        !controller &&
                        current?.action?.xml_id === PIPELINE &&
                        dispatch?.props === current.props &&
                        dispatch?.scopeIsCurrent();
                    if (current) {
                        this.initialPipelineDispatch = null;
                    }
                    if (
                        current &&
                        controller &&
                        !(
                            this.isDegraded() &&
                            current.action?.xml_id === PIPELINE &&
                            ["kanban", "list"].includes(current.view?.type)
                        )
                    ) {
                        this.clearTransientRefusal();
                    }
                    controller = current;
                    this.state.navigationReason = "";
                    if (current?.action?.xml_id !== PIPELINE) {
                        this.activePipeline = null;
                    }
                    if (this.state.crmActionActive && !checkedInitialMount) {
                        void this.recheckScope({ background: true });
                    }
                    this.prepareRenderedShell();
                }
                this.syncGate();
            });
        };
        const workers = browser.navigator?.serviceWorker;
        if (workers?.addEventListener && workers.removeEventListener) {
            useListener(workers, "controllerchange", () => this.prepareRenderedShell());
            workers.ready?.then((registration) => {
                if (!this.disposed) {
                    this.bootWorkerRegistration = registration;
                    if (!workers.controller) {
                        this.prepareRenderedShell();
                    }
                }
            });
        }
        useListener(browser, "online", () => this.recheckScope({ background: true }));
        useListener(browser, "storage", ({ key, storageArea, newValue }) => {
            if (
                key === READ_INVALIDATION_CHANNEL &&
                newValue &&
                storageArea === browser.localStorage
            ) {
                this.onPeerReadInvalidation(newValue);
            }
        });
        useListener(this.env.bus, "ACTION_MANAGER:UPDATE", onActionChange);
        useListener(this.env.bus, "ACTION_MANAGER:UI-UPDATED", onActionChange);
        onActionChange();
        const stopInitialRoute = this.deferInitialPipelineRoute();
        if (stopInitialRoute) {
            onWillDestroy(stopInitialRoute);
        }
        let wasOffline = this.offline.isOffline();
        const stopGateEffect = effect(() => {
            const offline = this.offline.isOffline();
            if (this.isDegraded()) {
                this.startInitialization?.();
                if (this.initialRoutePreflight) {
                    if (this.state.checkingOnlineBoot) {
                        this.offline.invalidateKeyedReadiness(HANDLER);
                    }
                    this.finishInitialRoutePreflight();
                }
                if (this.state.crmActionActive) {
                    recovery.markOffline();
                }
            }
            const previous = wasOffline;
            wasOffline = offline;
            if (!previous && offline) {
                this.recordReplayLoss();
                this.state.transportLoss++;
                if (this.state.checking && this.scopeCheck?.idsChecked) {
                    this.offline.invalidateKeyedReadiness(HANDLER);
                }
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
        const stopReplayEffect = effect(() => this.updateReplayProgress());
        onWillDestroy(() => {
            this.disposed = true;
            this.startInitialization?.();
            this.retireLoads();
            this.readInvalidationChannel?.close();
            this.clearGate();
            this.dropMail();
            removePurge();
            removeKeyedListener();
            stopGateEffect();
            stopQueueEffect();
            stopReplayEffect();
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
                if (!this.checkingPipelineScope) {
                    this.finishInitialRoutePreflight();
                }
            });
        if (this.isPhoneOrApp() || this.isDegraded()) {
            this.startInitialization();
        } else {
            this.desktopInitializing = true;
            useListener(
                this.env.bus,
                "OFFLINE:FIRST_VIEW",
                ({ detail }) => {
                    if (this.view?.firstRender) {
                        detail.push(this.view.firstRender);
                    }
                },
                { once: true }
            );
            useListener(this.env.bus, "WEB_CLIENT_READY", async () => {
                const firstView = getOfflineFirstView(this.env.bus);
                if (firstView) {
                    await firstView;
                }
                this.scheduleDesktopInitialization();
            });
            if (odoo.isReady !== false) {
                this.scheduleDesktopInitialization();
            }
        }
    }

    deferInitialPipelineRoute() {
        const route = router.current;
        if (
            !this.secureContext ||
            !this.isPhoneOrApp() ||
            this.isDegraded() ||
            !this.isPipelineActionRequest(route.action)
        ) {
            return;
        }
        const { action } = this;
        const { href } = browser.location;
        const companies = companyIds();
        const preflight = (this.initialRoutePreflight = Promise.withResolvers());
        const loadState = action.loadState;
        const routeIsCurrent = () =>
            route === router.current && href === browser.location.href && !action.currentController;
        let cancelled = false;
        const cancel = () => {
            cancelled = true;
            preflight.resolve();
        };
        const stopOwnerEnd = registerLocalOwnerEnd(cancel);
        const restore = () => {
            if (action.loadState === loadInitialState) {
                action.loadState = loadState;
            }
        };
        const loadInitialState = async (state = router.current) => {
            restore();
            try {
                if (state === route && routeIsCurrent()) {
                    const owner = getBoundOfflineOwner();
                    const check = !this.isDegraded() && (await preflight.promise);
                    if (
                        this.disposed ||
                        cancelled ||
                        !routeIsCurrent() ||
                        !sameCompanies(companies, companyIds()) ||
                        (owner && owner !== getBoundOfflineOwner()) ||
                        (this.owner && !this.ownerActive)
                    ) {
                        return true;
                    }
                    if (check && this.state.savedScopeBlocked) {
                        this.initialPipelineDispatch = {
                            routeIsCurrent,
                            scopeIsCurrent: () =>
                                !cancelled &&
                                !this.isDegraded() &&
                                this.isCurrent(check.generation) &&
                                this.state.transportLoss === check.transportLoss,
                        };
                        return await loadState.call(action, state);
                    }
                }
                return loadState.call(action, state);
            } finally {
                this.initialPipelineDispatch = null;
                stopOwnerEnd();
                this.finishInitialRoutePreflight();
            }
        };
        action.loadState = loadInitialState;
        return () => {
            restore();
            stopOwnerEnd();
            cancel();
        };
    }

    finishInitialRoutePreflight(checked = false) {
        const preflight = this.initialRoutePreflight;
        this.initialRoutePreflight = null;
        preflight?.resolve(
            checked && {
                generation: this.generation,
                transportLoss: this.state.transportLoss,
            }
        );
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
        return isCrmStandaloneApp(this.pwa);
    }

    isPhoneOrApp() {
        return this.ui.isSmall || this.isCrmApp();
    }

    isDegraded() {
        return this.state.bootOffline || this.state.crmLost || this.offline.isOffline();
    }

    isReadDegraded() {
        return (
            this.isDegraded() &&
            (!this.state.savedScopeBlocked || this.state.checking || this.offline.isOffline())
        );
    }

    isDegradedCrmAction() {
        return this.state.crmActionActive && this.isDegraded();
    }

    async bindOwner() {
        const { bootOffline } = this.state;
        const onlineApp = !bootOffline && this.isCrmApp();
        if (bootOffline) {
            bindCrmOfflineBootRoute(this.action, this.offline);
            this.offline.setOffline(true);
        } else if (!onlineApp) {
            scheduleStandaloneOwnerBinding();
        }
        const owner = await (onlineApp ? registerOnlineOwner() : getActiveOwner());
        const trusted =
            matchesOwner(owner) &&
            (await (bootOffline ? hasTrustedOfflineBinding(owner) : isOwnerActive(owner)));
        if (!trusted || this.disposed || owner !== getBoundOfflineOwner()) {
            return null;
        }
        this.owner = owner;
        this.state.ownerActive = true;
        if (browser.BroadcastChannel) {
            try {
                this.readInvalidationChannel = new browser.BroadcastChannel(
                    READ_INVALIDATION_CHANNEL
                );
                this.readInvalidationChannel.addEventListener("message", ({ data }) =>
                    this.onPeerReadInvalidation(data)
                );
            } catch {
                this.readInvalidationChannel = null;
            }
        }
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
        const workers = browser.navigator?.serviceWorker;
        if (!this.state.bootOffline && this.isCrmApp() && workers?.register) {
            void this.registerScopedWorker(workers);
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
        const { owner } = this;
        this.storeTask ??= openCrmOfflineStore({
            owner,
            getCompanyIds: companyIds,
            onLeadEviction: (ids, companies) => {
                if (this.owner === owner && this.isCurrent(this.generation)) {
                    this.onLeadEviction(ids, companies);
                }
            },
        });
        return this.storeTask;
    }

    savedPipelineScope() {
        return `${this.owner?.epoch}:${this.companySelection.join(",")}:${
            this.state.readRevision
        }:${this.viewsRevision}`;
    }

    requiresNetworkRead() {
        return (
            this.state.savedScopeBlocked ||
            this.state.checking ||
            this.state.awaitingScope ||
            this.revokedSelection ||
            !this.state.savedCompanyScopeChecked
        );
    }

    canUseSavedData() {
        return this.isDegraded() && this.ownerActive && !this.requiresNetworkRead();
    }

    canStageNetworkCapture() {
        return (
            this.desktopInitializing && !this.disposed && !this.isDegraded() && !this.isPhoneOrApp()
        );
    }

    canCapture() {
        return (
            (this.ownerActive || this.canStageNetworkCapture()) &&
            !this.requiresNetworkRead() &&
            !this.isDegraded() &&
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
                return (access ??= loadAccess());
            },
            setAccessVersion(version) {
                access = Promise.resolve({ version });
            },
        });
        this.loads.set(channel, token);
        this.state.ages[channel] = null;
        return token;
    }

    retireLoad(token) {
        token.retired = true;
        if (this.loads.get(token.channel) === token) {
            this.loads.delete(token.channel);
            delete this.state.ages[token.channel];
        }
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

    beginPipelineLoad({ actionId, actionXmlId, viewType } = {}) {
        const attempt = this.pipelineSwitch;
        const switching = attempt && attempt.actionId === actionId && attempt.viewType === viewType;
        if (switching) {
            this.pipelineSwitch = undefined;
        }
        return Object.assign(this.beginLoad("view"), {
            pipeline: actionXmlId === PIPELINE,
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
        const staged =
            this.canStageNetworkCapture() &&
            token.generation === this.generation &&
            sameCompanies(this.companySelection, companyIds());
        return (
            (staged || this.isCurrent(token.generation)) &&
            this.loads.get(token.channel) === token &&
            (token.readRevision === undefined || this.state.readRevision === token.readRevision)
        );
    }

    get checkingPipelineScope() {
        return this.state.awaitingScope || this.state.checking;
    }

    async waitForTeamPreferenceScope(isCurrent) {
        const { promise, resolve, reject } = Promise.withResolvers();
        let initialized = false;
        let checkStarted = false;
        const settle = () => {
            const checking = this.checkingPipelineScope;
            checkStarted ||= checking;
            if (
                this.disposed ||
                !isCurrent() ||
                (!checking && (checkStarted || initialized || this.canCapture()))
            ) {
                resolve();
            }
        };
        const stop = effect(settle);
        this.initialization.then(() => {
            initialized = true;
            settle();
        }, reject);
        try {
            await promise;
        } finally {
            stop();
        }
    }

    async waitForPipelineScope(token) {
        const { promise, resolve } = Promise.withResolvers();
        const stop = effect(() => {
            if (
                !this.checkingPipelineScope ||
                !Object.hasOwn(this.state.ages, token.channel) ||
                !this.isLoadCurrent(token)
            ) {
                resolve();
            }
        });
        await promise;
        stop();
    }

    canNavigateHeldPipeline(token) {
        return (
            token?.held?.() &&
            Object.hasOwn(this.state.ages, token.channel) &&
            this.isLoadCurrent(token) &&
            !this.requiresNetworkRead()
        );
    }

    cacheOptions(token) {
        const revision = this.provenanceRevision;
        return {
            onSource: ({ source, savedAt }) => {
                if (
                    revision !== this.provenanceRevision ||
                    !this.isLoadCurrent(token) ||
                    token.network ||
                    this.state.checking
                ) {
                    return;
                }
                token.network = source === "network";
                token.usedSavedSource ||= !token.network;
                this.state.ages[token.channel] = sourceAge(source, savedAt);
                if (token.channel === "view") {
                    this.onViewPresented(token);
                }
            },
        };
    }

    onViewPresented(token) {
        if (this.presentedView === token) {
            return;
        }
        if (!(token.pipeline && token.usedSavedSource && this.isDegraded())) {
            this.clearTransientRefusal();
        }
        if (this.presentedView || token.savedPageRefusal) {
            this.clearMissingNavigationNotice(token.savedPageRefusal);
        }
        this.presentedView = token;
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

    async readSaved(method, args = [], token, { deferHistoryControls } = {}) {
        if (!SAVED_READ_METHODS.has(method)) {
            return;
        }
        const generation = this.generation;
        const { readRevision } = this.state;
        const history = ["getHistory", "getHistoryMetadata", "getHistoryPage"].includes(method);
        if (this.isDegraded() && !this.owner) {
            this.startInitialization?.();
            await this.binding;
        }
        const isPipelineRecovery = method === "getPipeline" || method === "listPipelineChoices";
        const pipeline = isPipelineRecovery || method === "listPipelines";
        const { viewsRevision } = this;
        const membershipIsCurrent = method === "getLead" && this.leadMembershipFence(args[0]);
        const isCurrent = () =>
            (this.canUseSavedData() ||
                (isPipelineRecovery && this.canNavigateHeldPipeline(token))) &&
            this.isCurrent(generation) &&
            readRevision === this.state.readRevision &&
            (!membershipIsCurrent || membershipIsCurrent()) &&
            (!token || this.isLoadCurrent(token)) &&
            (!pipeline || (!this.viewsBlocked && viewsRevision === this.viewsRevision)) &&
            (!history || !this.historyClear) &&
            (!(history || method === "getLead") || !this.isLeadRevoked(args[0]));
        const leadRead = method === "getLead";
        const pending = leadRead && isCurrent() && this.flushLeadCaptures(args[0], generation);
        if (pending) {
            await pending;
        }
        const tracksLead = leadRead && token?.channel === "view";
        const store = isCurrent() && (await this.getStore());
        if (!store || !isCurrent()) {
            return;
        }
        const access =
            token?.historyId !== undefined
                ? await store.getAccessVersion({ isCurrent })
                : await token?.access;
        if (!isCurrent() || (tracksLead && !access)) {
            return;
        }
        const options = { accessVersion: access?.version, isCurrent };
        if (tracksLead) {
            options.missing = false;
        }
        const pipelines =
            token && method === "listPipelineChoices" ? this.state.pipelines : undefined;
        const result = await store[method](...args, options);
        if (!isCurrent()) {
            return;
        }
        if (
            pipelines &&
            result &&
            pipelines === this.state.pipelines &&
            !deepEqual(pipelines, result)
        ) {
            this.state.pipelines = result;
        }
        if (method === "getHistory" || method === "getHistoryMetadata") {
            const publish = () => {
                if (isCurrent()) {
                    this.state.historyControls = result
                        ? this.historyControlFacts(args[0], result.activities?.value)
                        : null;
                }
            };
            if (deferHistoryControls) {
                deferHistoryControls(publish);
            } else {
                publish();
            }
        } else if (tracksLead && result !== undefined) {
            this.updateLeadMembership(args[0], Boolean(result));
        }
        return tracksLead && result === false ? undefined : result;
    }

    isLeadMembershipUnresolved(id, token) {
        const read = this.state.visibleLeadRead;
        return Boolean(
            token &&
                this.canUseSavedData() &&
                this.isLoadCurrent(token) &&
                !this.isLeadRevoked(id) &&
                !this.state.leadIds.has(id) &&
                (this.pendingLeadCaptures?.has(id) ||
                    read?.token !== token ||
                    read.revision !== this.state.readRevision ||
                    !read.ids.includes(id) ||
                    read.pending?.has(id))
        );
    }

    leadMembershipFence(id) {
        const { leadIds } = this.state;
        const eviction = this.leadEvictions.get(leadIds)?.get(id);
        return () =>
            leadIds === this.state.leadIds && eviction === this.leadEvictions.get(leadIds)?.get(id);
    }

    async checkLeadMembership(id, token) {
        const { readRevision } = this.state;
        const membershipIsCurrent = this.leadMembershipFence(id);
        const isCurrent = () =>
            this.canUseSavedData() &&
            this.isLoadCurrent(token) &&
            readRevision === this.state.readRevision &&
            membershipIsCurrent() &&
            !this.isLeadRevoked(id);
        const store = isCurrent() && (await this.getStore());
        const access = store && (await token.access);
        if (!access || !isCurrent()) {
            return;
        }
        const present = await store.getSnapshotMembership([id], {
            isCurrent,
            accessVersion: access.version,
        });
        if (present && isCurrent()) {
            const saved = present.includes(id);
            this.updateLeadMembership(id, saved);
            return saved;
        }
    }

    updateLeadMembership(id, saved) {
        const { leadIds, visibleLeadRead } = this.state;
        const wasPending = visibleLeadRead?.pending?.delete(id);
        if (saved !== leadIds.has(id)) {
            if (saved) {
                leadIds.add(id);
            } else {
                leadIds.delete(id);
            }
        } else if (!wasPending) {
            return;
        }
        this.removeGate?.refreshLeadMembership();
    }

    resetLeadMembership() {
        this.state.leadIds = new Set();
        this.state.visibleLeadRead = null;
        this.removeGate?.refreshLeadMembership();
    }

    onLeadEviction(ids, companies) {
        if (sameCompanies(this.companySelection, companies)) {
            if (ids.includes(undefined)) {
                this.resetLeadMembership();
            } else {
                const { leadIds } = this.state;
                const evictions = this.leadEvictions.get(leadIds) ?? new Map();
                this.leadEvictions.set(leadIds, evictions);
                const eviction = {};
                for (const id of ids) {
                    evictions.set(id, eviction);
                    leadIds.delete(id);
                }
                this.state.visibleLeadRead = null;
                this.removeGate?.refreshLeadMembership();
            }
            this.state.evicted = true;
        }
        this.notifyReadInvalidation({ evicted: true });
    }

    async hasSavedLeadSnapshot(id, token) {
        const { readRevision } = this.state;
        const membershipIsCurrent = this.leadMembershipFence(id);
        const isCurrent = () =>
            token &&
            readRevision === this.state.readRevision &&
            membershipIsCurrent() &&
            this.canUseSavedData() &&
            this.isLoadCurrent(token) &&
            !this.isLeadRevoked(id);
        if (!isCurrent()) {
            return;
        }
        const pending = this.flushLeadCaptures(id, token.generation);
        if (pending) {
            await pending;
        }
        if (!isCurrent()) {
            return;
        }
        const store = await this.getStore();
        const access = await token.access;
        if (store && access && isCurrent()) {
            const ids = await store.getSnapshotMembership([id], {
                isCurrent,
                accessVersion: access.version,
            });
            return isCurrent() ? ids?.includes(id) : undefined;
        }
    }

    async refreshVisibleLeadIds(ids, token) {
        if (
            token &&
            this.isLoadCurrent(token) &&
            this.action.currentController?.action?.xml_id === PIPELINE
        ) {
            this.activePipeline = [...new Set(ids)];
        }
        if (!token || !this.canUseSavedData() || !this.isLoadCurrent(token)) {
            return;
        }
        const previous = this.state.visibleLeadRead;
        const revision = this.state.readRevision;
        if (
            previous?.token === token &&
            previous.revision === revision &&
            sameCompanies(previous.ids, ids)
        ) {
            return;
        }
        const read = proxy({ token, revision, ids, pending: new Set(ids) });
        this.state.visibleLeadRead = read;
        const isCurrent = () =>
            this.state.visibleLeadRead === read &&
            this.state.readRevision === revision &&
            this.canUseSavedData() &&
            this.isLoadCurrent(token);
        try {
            const store = await this.getStore();
            const access = await token.access;
            if (!store || !access || !isCurrent()) {
                return;
            }
            const saved = await store.getSnapshotMembership(ids, {
                isCurrent,
                accessVersion: access.version,
            });
            if (!saved || !isCurrent()) {
                return;
            }
            const present = new Set(saved);
            for (const id of read.pending) {
                if (present.has(id)) {
                    this.state.leadIds.add(id);
                } else {
                    this.state.leadIds.delete(id);
                }
            }
            read.pending = null;
            this.removeGate?.refreshLeadMembership();
        } finally {
            if (read.pending && this.state.visibleLeadRead === read) {
                this.state.visibleLeadRead = null;
            }
        }
    }

    flushLeadCaptures(id, generation) {
        const captures = this.pendingLeadCaptures?.get(id);
        if (captures) {
            const tasks = [];
            for (const capture of captures) {
                if (capture.generation === generation) {
                    capture.flush?.();
                    tasks.push(capture.task);
                }
            }
            if (tasks.length) {
                return Promise.allSettled(tasks);
            }
        }
    }

    async capture(method, args, token, savedAt, pipelineAccess) {
        if (method !== "saveLead") {
            return this.captureSnapshot(method, args, token, savedAt, pipelineAccess);
        }
        const [id] = args;
        const pending = (this.pendingLeadCaptures ??= new Map());
        const captures = pending.get(id) ?? new Set();
        const capture = { generation: token.generation };
        captures.add(capture);
        pending.set(id, captures);
        try {
            capture.task = this.captureSnapshot(
                method,
                args,
                token,
                savedAt,
                pipelineAccess,
                capture
            );
            return await capture.task;
        } finally {
            captures.delete(capture);
            if (!captures.size) {
                pending.delete(id);
            }
        }
    }

    canStartLeadCapture(token, leadId) {
        return (
            !token.retired &&
            this.isLoadCurrent(token) &&
            !this.requiresNetworkRead() &&
            !this.isLeadRevoked(leadId)
        );
    }

    async captureSnapshot(method, args, token, savedAt, pipelineAccess, pendingLead) {
        if (!["savePipeline", "saveLead", "saveHistory"].includes(method)) {
            return false;
        }
        const history = method === "saveHistory";
        const lead = method === "saveLead";
        const { owner, provenanceRevision } = this;
        const { generation } = token;
        const { readRevision } = this.state;
        const leadId = lead ? args[0] : undefined;
        const currentProvenance = () => provenanceRevision === this.provenanceRevision;
        let isCurrent;
        if (history) {
            isCurrent = () =>
                this.ownerActive &&
                this.owner === owner &&
                this.isLoadCurrent(token) &&
                token.readRevision === this.state.readRevision &&
                !this.requiresNetworkRead() &&
                !this.historyClear;
            if (token.historyId === undefined || !this.canCapture() || !isCurrent()) {
                return false;
            }
        } else if (lead) {
            if (!this.canStartLeadCapture(token, leadId)) {
                return false;
            }
            isCurrent = () =>
                !token.retired &&
                this.isCurrent(generation) &&
                (!owner || this.owner === owner) &&
                currentProvenance() &&
                this.state.readRevision === readRevision &&
                !this.requiresNetworkRead() &&
                !this.isLeadRevoked(leadId) &&
                (!this.isPhoneOrApp() || this.checkedCompanies);
            savedAt ??= Date.now();
        } else {
            isCurrent = () =>
                currentProvenance() &&
                this.ownerActive &&
                this.canCapture() &&
                !this.viewsBlocked &&
                this.isLoadCurrent(token);
        }
        const originalAccess = history
            ? Promise.resolve(this.getStore()).then((store) =>
                  store?.getAccessVersion({ isCurrent })
              )
            : lead && this.ownerActive && !this.requiresNetworkRead()
            ? token.access
            : undefined;
        const revalidatedKanban =
            method === "savePipeline" &&
            token.waitForKanbanMount &&
            (token.revalidating || token.checkedScope);
        const idle =
            !revalidatedKanban &&
            !this.isPhoneOrApp() &&
            browser.requestIdleCallback &&
            new Promise((resolve) => {
                const id = browser.requestIdleCallback(resolve);
                if (pendingLead) {
                    pendingLead.flush = () => {
                        browser.cancelIdleCallback?.(id);
                        resolve();
                    };
                }
            });
        let access;
        if (history) {
            [access] = await Promise.all([originalAccess, idle, this.initialization]);
        } else if (lead) {
            await idle;
            if (!owner) {
                await this.binding;
            }
            if (this.peerLeadSettlement) {
                await this.waitForPeerLeadSettlements();
            }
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
        access = history ? access : pipelineAccess ?? (await (originalAccess ?? token.access));
        if (!access || !isCurrent()) {
            return false;
        }
        args = typeof args === "function" ? args() : args;
        if (!args) {
            return false;
        }
        const membershipIsCurrent = lead && this.leadMembershipFence(leadId);
        const version = { accessVersion: access.version };
        if (lead) {
            const { captureVersion = access.version } = access;
            version.captureVersion = captureVersion;
        }
        let saved = await store[method](...args, { savedAt, ...version, isCurrent });
        if (lead && isCurrent()) {
            if (saved && !membershipIsCurrent()) {
                const currentMembership = this.leadMembershipFence(leadId);
                const current = () => isCurrent() && currentMembership();
                const present = await store.getSnapshotMembership([leadId], {
                    ...version,
                    isCurrent: current,
                });
                if (!current()) {
                    return false;
                }
                saved = Boolean(present?.includes(leadId));
            }
            this.updateLeadMembership(leadId, saved);
        }
        if (saved && isCurrent()) {
            if (method === "saveHistory") {
                this.state.historyControls = this.historyControlFacts(args[0], args[1].activities);
            } else if (method === "savePipeline") {
                const choice = summarizePipeline({
                    ...args[0],
                    savedAt: savedAt ?? args[0].savedAt,
                });
                const isSame = ({ path, viewType, teamId }) =>
                    path === choice.path &&
                    viewType === choice.viewType &&
                    teamId === choice.teamId;
                if (
                    !this.state.pipelines.some(
                        (item) => isSame(item) && item.savedAt > choice.savedAt
                    )
                ) {
                    this.state.pipelines = [
                        choice,
                        ...this.state.pipelines.filter((item) => !isSame(item)),
                    ].sort((a, b) => b.savedAt - a.savedAt);
                }
            }
            if (
                !this.state.evicted &&
                (await store.getEvictionNotice({ isCurrent })) &&
                isCurrent()
            ) {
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
        if (
            this.ownerActive &&
            !this.isPhoneOrApp() &&
            this.canCapture() &&
            !this.viewsBlocked &&
            this.isLoadCurrent(token) &&
            token.network &&
            !token.usedSavedSource &&
            !token.readFailed
        ) {
            this.pipelineCapture = { token, pipeline, access: token.access };
        }
        if (!(await this.capture("savePipeline", [pipeline], token, pipeline.savedAt))) {
            return false;
        }
        this.primeRenderedPipeline(token);
        this.pipelineShell = { token, pipeline, data };
        this.prepareRenderedShell();
        return true;
    }

    primeRenderedPipeline(token) {
        if (!this.isPhoneOrApp() || !this.canCapture() || !this.isLoadCurrent(token)) {
            return;
        }
        if (token.waitForKanbanMount && !token.kanbanMounted) {
            token.primeAfterKanbanMount = () => this.primeRenderedPipeline(token);
            return;
        }
        this.primedScopes ??= new Set();
        const scope = JSON.stringify([this.owner.epoch, this.companySelection]);
        if (!this.primedScopes.has(scope)) {
            this.primedScopes.add(scope);
            void this.prime(token.generation);
            void this.requestPersistence(token.generation);
        }
    }

    async refreshSavedFacts(store, generation) {
        const revision = this.state.readRevision;
        const isCurrent = () =>
            !this.requiresNetworkRead() &&
            this.isCurrent(generation) &&
            this.state.readRevision === revision;
        if (!isCurrent()) {
            return;
        }
        const options = { isCurrent };
        const { viewsRevision } = this;
        const viewsCurrent = () =>
            isCurrent() && !this.viewsBlocked && viewsRevision === this.viewsRevision;
        const [pipelines, eviction, ...lists] = await Promise.all([
            store.listPipelineChoices({ isCurrent: viewsCurrent }),
            store.getEvictionNotice(options),
            ...READ_LISTS.map((name) => store.getPrimedList(name, options)),
        ]);
        if (isCurrent()) {
            if (viewsCurrent()) {
                this.state.pipelines = pipelines ?? [];
            }
            this.state.evicted = Boolean(eviction);
            this.state.lists = Object.fromEntries(READ_LISTS.map((name, i) => [name, lists[i]]));
        }
    }

    onCompaniesChanged() {
        this.pendingSettledLeadDetails = undefined;
        this.companySelection = companyIds();
        this.state.savedCompanyScopeChecked =
            !this.checkedCompanyScopes ||
            this.checkedCompanyScopes.has(this.companySelection.join(","));
        this.activePipeline = null;
        this.state.checking = false;
        this.state.awaitingScope = false;
        this.checkedCompanies = false;
        this.state.intakeReadiness = null;
        this.state.keyAvailable = false;
        this.revokedSelection = this.companySelection.some(
            (id) => this.allowedCompanies && !this.allowedCompanies.has(id)
        );
        this.storeTask = null;
        this.state.pipelines = [];
        this.state.lists = {};
        this.state.leadIds = new Set();
        this.state.revokedLeadIds = new Set();
        this.resetPipelineBootRequests();
        this.pipelineBootInvalidation = null;
        this.pipelineSwitch = null;
        this.scopePaint = null;
        this.state.checkingOnlineBoot = false;
        this.retireLoads();
        if (this.isDegraded()) {
            this.state.readRevision++;
        }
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
        if (
            this.disposed ||
            (this.owner ? this.owner.epoch !== owner.epoch : !matchesOwner(owner))
        ) {
            return;
        }
        this.state.ownerActive = false;
        this.readInvalidationChannel?.close();
        this.readInvalidationChannel = null;
        this.state.sessionExpired = reason === "session_expired";
        this.state.peerReplay = null;
        this.state.peerReplayOutcome = null;
        this.queueProjection = null;
        this.queueRefresh = null;
        this.queueApplied = null;
        this.state.queueRevision = undefined;
        this.pendingSettledLeadDetails = undefined;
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

    get historyClear() {
        return this.fullReadClear ?? this.viewsClear;
    }

    clearCachedViews() {
        this.viewsRevision++;
        this.historyRevision = (this.historyRevision ?? 0) + 1;
        this.retireProvenance();
        this.state.pipelines = [];
        if (!this.ownerActive || this.fullReadClear) {
            return;
        }
        this.viewsBlocked = true;
        const { owner, companySelection } = this;
        const isCurrent = () =>
            this.viewsClear === clear &&
            this.owner === owner &&
            this.companySelection === companySelection &&
            this.isCurrent(this.generation);
        const options = { allCompanies: true, viewsOnly: true, isCurrent };
        const clear = Promise.resolve(this.getStore())
            .then(async (store) => {
                const cleared = Boolean(isCurrent() && (await store?.clearReadData(options)));
                if (this.viewsClear === clear && (cleared || !isCurrent())) {
                    this.viewsBlocked = false;
                }
                return cleared;
            })
            .finally(() => {
                if (this.viewsClear === clear) {
                    this.viewsClear = null;
                    this.env.bus.trigger("CRM_OFFLINE:HISTORY_INVALIDATED");
                }
            });
        this.viewsClear = clear;
    }

    onCacheClear(tables) {
        // Healthy desktop cache clears wait for normal action and view reads.
        this.pipelineBootInvalidation = {
            after: Date.now(),
            mayRefill: this.internalClear || this.isPhoneOrApp() || this.isDegraded(),
        };
        if (this.internalClear) {
            this.retireProvenance();
            return;
        }
        this.resetPipelineBootRequests();
        if (tables === "get_views") {
            this.clearCachedViews();
            return;
        }
        this.viewsClear = null;
        this.viewsBlocked = false;
        const view = this.loads.get("view");
        const desktopNetwork =
            !this.isPhoneOrApp() &&
            !this.isDegraded() &&
            !this.revokedSelection &&
            (!this.checkingPipelineScope || this.state.checkingOnlineBoot);
        const keepNetworkView =
            desktopNetwork &&
            view &&
            !view.readFailed &&
            (view.networkRendered ||
                (!view.usedSavedSource &&
                    (view.network ||
                        view.initialSource?.source === "network" ||
                        (view.pending &&
                            (view.networkOnly ||
                                (!view.initialSource && view.ignoreInvalidatedHit)))))) &&
            (this.isLoadCurrent(view) ||
                (!this.owner && sameCompanies(this.companySelection, companyIds())));
        if (!this.ownerActive) {
            if (keepNetworkView) {
                this.retireProvenance(view);
            } else {
                this.retireLoads();
            }
            return;
        }
        const wasBlocked = this.state.savedScopeBlocked && !this.desktopCacheClear;
        const wasChecking = this.state.checking;
        const scopeCheck = this.scopeCheck;
        const capture =
            !tables &&
            keepNetworkView &&
            this.pipelineCapture?.token === view &&
            this.pipelineCapture;
        this.desktopCacheClear = desktopNetwork && !this.checkingPipelineScope && !wasBlocked;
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
        const companies = this.companySelection;
        const isCurrent = () =>
            this.fullReadClear === clear &&
            this.companySelection === companies &&
            this.isCurrent(this.generation);
        const options = { allCompanies: true, preserveAccessSignature: true, isCurrent };
        const clear = Promise.resolve(this.getStore())
            .then(async (store) => {
                const access = capture && (await capture.access);
                const nextAccessVersion = access && this.isLoadCurrent(view) && randomUUID();
                const clearedForCapture =
                    nextAccessVersion &&
                    (await store?.clearReadData({
                        ...options,
                        accessVersion: access.version,
                        nextAccessVersion,
                    }));
                const cleared = Boolean(
                    clearedForCapture || (isCurrent() && (await store?.clearReadData(options)))
                );
                if (!isCurrent()) {
                    return;
                }
                if (scopeCheck !== this.scopeCheck) {
                    return cleared;
                }
                if (cleared && wasChecking && !this.offline.isOffline()) {
                    const onlineBoot = desktopNetwork && this.state.checkingOnlineBoot;
                    void this.offline.revalidateKeyed(HANDLER, { replace: true, onlineBoot });
                } else if (cleared && !wasBlocked) {
                    this.state.savedScopeBlocked = false;
                    this.desktopCacheClear = false;
                    if (!keepNetworkView && !desktopNetwork) {
                        this.finishRevalidation();
                    }
                    if (clearedForCapture && this.isLoadCurrent(view)) {
                        view.setAccessVersion(nextAccessVersion);
                        view.diskData?.clear();
                        const pipeline = { ...capture.pipeline, bootData: [] };
                        void this.capture("savePipeline", [pipeline], view, pipeline.savedAt, {
                            version: nextAccessVersion,
                        });
                    }
                } else if (
                    desktopNetwork &&
                    !this.isDegraded() &&
                    !this.revokedSelection &&
                    (this.desktopCacheClear ||
                        (scopeCheck === this.scopeCheck && this.state.checkingOnlineBoot))
                ) {
                    this.desktopCacheClear = true;
                    const checkingOnlineBoot = this.state.checkingOnlineBoot;
                    if (checkingOnlineBoot) {
                        this.scopeCheck = null;
                    }
                    this.offline.invalidateKeyedReadiness(HANDLER);
                    if (checkingOnlineBoot) {
                        this.finishRevalidation();
                    }
                } else {
                    this.withholdUnverifiedReads(isCurrent);
                }
                return cleared;
            })
            .finally(() => {
                if (this.fullReadClear === clear) {
                    this.fullReadClear = null;
                }
            });
        this.fullReadClear = clear;
        this.env.bus.trigger("CRM_OFFLINE:HISTORY_INVALIDATED");
    }

    pipelineActionId() {
        const action = this.action.currentController?.action;
        return action?.xml_id === PIPELINE ? action.id : this.pipelineMenuActionId();
    }

    isPipelineActionRequest(selector) {
        return (
            selector === "crm" ||
            selector === PIPELINE ||
            (typeof selector === "number" && selector === this.pipelineActionId())
        );
    }

    isPipelineViewRequest({ context, options, views }) {
        if (!options?.action_id || !options.load_filters) {
            return false;
        }
        const actionId = this.pipelineActionId();
        return (
            (actionId === undefined || actionId === options.action_id) &&
            sameCompanies(context.allowed_company_ids, this.companySelection) &&
            views.some(([, type]) => type === "search")
        );
    }

    trackPipelineBootRequest({ data, url, settings }) {
        if (!this.secureContext || settings?.silent) {
            return;
        }
        if (url === PIPELINE_ACTION_URL && this.isPipelineActionRequest(data.params.action_id)) {
            this.pipelineActionRequest = { data, generation: this.generation };
        } else if (
            url === PIPELINE_VIEWS_URL &&
            data.params.model === LEAD &&
            this.isPipelineViewRequest(data.params.kwargs)
        ) {
            this.pipelineViewRequest = { data, generation: this.generation };
        }
    }

    prepareRenderedShell() {
        if (this.pipelineShell && !this.disposed) {
            void this.prepareShell(this.pipelineShell);
        }
    }

    onResponse(detail) {
        if (!detail.error && !detail.settings?.silent) {
            const selector = detail.data?.params?.action_id;
            const action = detail.result;
            if (
                this.secureContext &&
                typeof selector === "number" &&
                isCrmPipelineAction(action, selector) &&
                action.path === "crm"
            ) {
                this.pipelineActionRequest = { data: detail.data, generation: this.generation };
            }
            if (
                [this.pipelineActionRequest, this.pipelineViewRequest].some(
                    (request) =>
                        request?.data === detail.data && request?.generation === this.generation
                )
            ) {
                this.prepareRenderedShell();
            }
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
        if (this.crmRequests.delete(detail.data) && !isRetiredRPCRead(detail)) {
            this.onCrmResponse(detail);
        }
    }

    onCrmResponse({ error }) {
        if (error instanceof ConnectionLostError) {
            this.recordReplayLoss();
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
            readiness?.ready &&
            readiness.registryHash === (this.verifiedHash ?? session.registry_hash) &&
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
                this.state.intakeReadiness = markRaw({
                    ...readiness,
                    owner,
                    companyIds: companies,
                });
                this.state.keyAvailable = true;
            }
        } catch {
            // Restore intake only with committed readiness and a usable queue key.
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
                    this.state.intakeReadiness = markRaw({
                        ...readiness,
                        owner,
                        companyIds: companies,
                    });
                }
            }
        } catch {
            // Uncommitted eligibility cannot authorize offline intake.
        }
    }

    async requestReadiness({ owner, registryHash }, isCurrent, prepareKey, menuOptions) {
        const saveMenuSnapshot =
            menuOptions &&
            (await this.menu
                .prepareOfflineSnapshot?.(owner, registryHash, isCurrent, menuOptions)
                .catch(() => null));
        if (!isCurrent()) {
            return null;
        }
        const xhr = new browser.XMLHttpRequest();
        const params = { owner: `${owner.db}:${owner.uid}` };
        if (saveMenuSnapshot) {
            params.menu_snapshot = true;
        }
        const result = await rpc(READY, params, { silent: true, xhr }).catch(async (error) => {
            if (xhr.status === 404) {
                return null;
            }
            if (isCurrent()) {
                if (
                    error.exceptionName ===
                    "odoo.addons.crm.controllers.offline.OfflineOwnerMismatch"
                ) {
                    await endOfflineOwner("owner_changed");
                } else {
                    this.onCrmResponse({ error });
                }
            }
            throw error;
        });
        if (!isCurrent()) {
            return null;
        }
        const { menu_snapshot: menuSnapshot, ...fields } = result ?? {};
        if (!trustedReport(saveMenuSnapshot ? fields : result, registryHash)) {
            this.state.guardUnavailable = true;
            return null;
        }
        if (saveMenuSnapshot) {
            await saveMenuSnapshot(menuSnapshot).catch(() => null);
            if (!isCurrent()) {
                return null;
            }
        }
        const {
            ready,
            registry_hash,
            v,
            unsafe_paths,
            onchange_fields,
            access_signature,
            wrap_key,
        } = fields;
        this.state.guardUnavailable = !ready;
        return {
            report: { ready, registry_hash, v, unsafe_paths, onchange_fields, access_signature },
            keyTask: ready && prepareKey ? prepareQueueKey(wrap_key) : null,
        };
    }

    async ensureQueueKey(scope) {
        const { owner } = scope;
        const generation = this.generation;
        const current = () =>
            this.isCurrent(generation) &&
            sameCompanies(scope.companyIds, companyIds()) &&
            this.offline.getKeyedReadiness(HANDLER) === scope;
        if (!current() || this.isDegraded() || !(await isOwnerActive(owner))) {
            return;
        }
        try {
            if ((await getQueueKey()) || !current()) {
                return;
            }
            this.keyPreparation ??= this.requestReadiness(scope, current, true)
                .then(async (readiness) => {
                    if (current()) {
                        if (readiness) {
                            this.onCrmResponse({});
                            if (readiness.report.ready) {
                                return readiness.keyTask;
                            }
                        }
                        this.offline.invalidateKeyedReadiness(HANDLER);
                        this.state.keyAvailable = false;
                        await this.saveIntakeReadiness(scope, null);
                    }
                })
                .finally(() => (this.keyPreparation = null));
            await this.keyPreparation;
        } catch {
            // The strict intake transaction still requires a usable key.
        }
    }

    async recheckScope({ background = false, interruptedCheck } = {}) {
        while (this.historyClear) {
            await this.historyClear;
        }
        if (background && this.desktopCacheClear && !this.isDegraded()) {
            return;
        }
        const replace = Boolean(interruptedCheck && interruptedCheck === this.scopeCheck);
        if (
            !this.disposed &&
            this.ownerActive &&
            this.state.savedScopeBlocked &&
            (!this.state.checking || replace) &&
            !this.offline.isOffline()
        ) {
            void this.offline.revalidateKeyed(HANDLER, { replace });
        }
    }

    isFormReadWithheld() {
        return this.checkingPipelineScope && (!this.state.checkingOnlineBoot || this.isDegraded());
    }

    pendingPipelineRead() {
        const token = this.loads.get("view");
        return token?.pending &&
            this.isLoadCurrent(token) &&
            (token.held?.() || token.transportLoss < this.state.transportLoss)
            ? token
            : undefined;
    }

    beginRevalidation({ onlineBoot = false } = {}) {
        if (this.disposed) {
            return;
        }
        const pending = this.pendingPipelineRead();
        const scopeCheck = (this.scopeCheck = {
            pendingPurge: this.historyClear,
            idsChecked: false,
        });
        this.desktopCacheClear = false;
        this.state.checkingOnlineBoot =
            onlineBoot &&
            !this.isDegraded() &&
            (!this.state.awaitingScope || (!this.isPhoneOrApp() && this.state.checkingOnlineBoot));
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
            if (
                !this.disposed &&
                this.generation === generation &&
                this.scopeCheck === scopeCheck &&
                this.state.checking &&
                (!this.historyClear || this.historyClear === scopeCheck.pendingPurge)
            ) {
                if (this.ownerActive) {
                    if (scopeCheck.idsChecked && this.isDegraded()) {
                        this.state.savedScopeBlocked = false;
                    } else {
                        this.state.scopeReason ||= getCrmOfflineReason("scope_unverified");
                        void invalidateBootReadiness();
                    }
                }
                this.finishRevalidation();
            }
        };
    }

    finishRevalidation() {
        const { checking, checkingOnlineBoot: onlineBoot } = this.state;
        this.scopePaint = null;
        this.state.awaitingScope = false;
        this.state.checking = false;
        this.state.checkingOnlineBoot = false;
        if (checking && this.initialRoutePreflight) {
            this.finishInitialRoutePreflight(true);
        }
        this.env.bus.trigger("CRM_OFFLINE:REVALIDATED", { onlineBoot });
    }

    async revalidate(scope, current = () => true) {
        if (
            !matchesOwner(scope.owner) ||
            !this.ownerActive ||
            scope.owner.epoch !== this.owner.epoch ||
            !this.state.checking
        ) {
            return null;
        }
        const { generation, scopeCheck } = this;
        const { transportLoss } = this.state;
        const isCheckCurrent = () =>
            current() &&
            scopeCheck === this.scopeCheck &&
            this.isCurrent(generation) &&
            transportLoss === this.state.transportLoss;
        let purge = this.historyClear ?? scopeCheck?.pendingPurge;
        while (purge) {
            const cleared = await purge;
            if (!isCheckCurrent() || cleared === false) {
                return null;
            }
            purge = this.historyClear;
        }
        const isCurrent = () => isCheckCurrent() && !this.historyClear;
        if (!isCurrent()) {
            return null;
        }
        this.state.bootOffline = false;
        const onlineBoot = this.state.checkingOnlineBoot;
        const answer = await this.requestReadiness(
            scope,
            isCurrent,
            this.strictDurability && this.state.availability,
            !onlineBoot || this.isPhoneOrApp() ? { refresh: !onlineBoot } : undefined
        );
        if (!isCurrent()) {
            return null;
        }
        if (!answer?.report.ready) {
            await this.saveIntakeReadiness(scope, null);
            if (!answer || !isCurrent()) {
                return null;
            }
        }
        this.state.crmLost = false;
        const { report, keyTask } = answer;
        const store = await this.getStore();
        const [checked, key] = await Promise.all([
            store && isCurrent() && this.revalidateData(store, scope, report, isCurrent),
            keyTask,
        ]);
        if (!checked || !isCurrent()) {
            return null;
        }
        const { ready, registry_hash, v, unsafe_paths, onchange_fields } = report;
        const readiness = {
            ready,
            registry_hash,
            v,
            unsafe_paths,
            onchange_fields,
            registryHash: scope.registryHash,
        };
        const priority = this.activePipeline ?? [];
        this.checkedCompanyScopes = new Set(
            checked.scopes.map(({ context }) => context.allowed_company_ids.join(","))
        );
        this.state.savedCompanyScopeChecked = this.checkedCompanyScopes.has(
            this.companySelection.join(",")
        );
        scopeCheck.idsChecked = true;
        this.state.scopeReason = "";
        checked.savedHistoryThrough = nextHistoryRequestOrder();
        if (
            !(await this.refreshSavedLeads(checked, priority, generation, isCurrent)) ||
            !isCurrent()
        ) {
            return null;
        }
        if (key && !this.revokedSelection) {
            await this.saveIntakeReadiness(scope, readiness);
        }
        const accessVersion = checked.accessVersion;
        if (
            !(await store.getAccessVersion({ isCurrent, accessVersion })) ||
            !isCurrent() ||
            this.isDegraded()
        ) {
            return null;
        }
        this.state.savedScopeBlocked = false;
        this.checkedCompanies = true;
        this.state.reason = "";
        this.state.keyAvailable = Boolean(key);
        this.finishRevalidation();
        void this.refreshSavedFacts(store, generation);
        void this.refreshSettledLeadDetails();
        return { ...readiness, ready: ready && Boolean(key), companyIds: scope.companyIds };
    }

    async reloadRevokedCompanySelection(scope, selection, isCurrent) {
        const { owner, companyIds: retained, revokedCompanyIds } = scope;
        const revoked = selection.filter((id) => !this.allowedCompanies.has(id));
        const stillAllowed = selection.filter((id) => this.allowedCompanies.has(id));
        if (this.companyReloadPending || !isCurrent()) {
            return;
        }
        if (
            !revoked.length ||
            !sameCompanies(revoked, revokedCompanyIds) ||
            (stillAllowed.length && !sameCompanies(stillAllowed, retained))
        ) {
            return;
        }
        await invalidateBootReadiness();
        if (!(await isOwnerActive(owner)) || !isCurrent()) {
            return;
        }
        if (!sameCompanies(selection, companyIds()) || this.companyReloadPending) {
            return;
        }
        this.companyReloadPending = true;
        const pipelinePath = this.isCrmApp() ? CRM_OFFLINE_SCOPE : "/odoo/crm";
        if (retained.every((id) => user.allowedCompanies.some((company) => company.id === id))) {
            await user.activateCompanies(retained, { includeChildCompanies: false, reload: false });
        } else {
            cookie.set("cids", retained.join("-"));
        }
        browser.location.replace(pipelinePath);
    }

    async revalidateData(store, scope, { access_signature: signature }, isCurrent) {
        const selection = this.companySelection;
        const options = { isCurrent };
        const previous = await store.getAccessSignature(options);
        const changed =
            previous !== signature ||
            (scope.registryChanged && scope.registryHash !== this.verifiedHash);
        const allowed = new Set(scope.allowedCompanyIds);
        if (!isCurrent()) {
            return;
        }
        this.allowedCompanies = allowed;
        this.revokedSelection = !sameCompanies(this.companySelection, scope.companyIds);
        const needsBootReferences = getOfflineBootEpoch() !== null && !this.bootViewRead;
        if ((changed || needsBootReferences) && !scope.registryChanged && !this.revokedSelection) {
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
        const invalidatedScope =
            changed || purged?.changed || this.revokedSelection || scope.revokedCompanyIds.length;
        if (!purged || invalidatedScope) {
            this.invalidateReads();
        }
        if (purged && invalidatedScope) {
            this.notifyReadInvalidation();
        }
        if (!purged) {
            return;
        }
        if (this.revokedSelection) {
            await this.reloadRevokedCompanySelection(scope, selection, isCurrent);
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
        if (
            (await store.saveAccessSignature(signature, {
                ...options,
                accessVersion: checked.accessVersion,
            })) &&
            isCurrent()
        ) {
            this.verifiedHash = scope.registryHash;
            return checked;
        }
    }

    onWriteSettlement(entry, outcome, answer) {
        const {
            value: {
                kind,
                request: { params },
            },
        } = entry;
        const companies = (params.kwargs?.context ?? params.context)?.allowed_company_ids;
        if (
            !this.ownerActive ||
            entry.epoch !== this.owner.epoch ||
            !sameCompanies(companies, companyIds())
        ) {
            return;
        }
        if (answer?.applied) {
            this.clearTransientRefusal();
        }
        const ids = getCrmOperationLeadIds(entry.value).filter(Number.isSafeInteger);
        if (ids.length === 1 && outcome.reason === "lead_unavailable") {
            const [id] = ids;
            const firstNoteNotFound =
                kind === "message_post" &&
                answer?.refused &&
                answer.error?.data?.context?.offline_refusal?.code === "NotFound";
            if (
                firstNoteNotFound &&
                !this.isDegraded() &&
                this.canReadNoteThread(this.mail["mail.thread"].get({ model: LEAD, id }))
            ) {
                return this.checkFirstNoteRefusalReadAccess(id);
            }
            this.invalidateLead(id, { verifyNoteRead: kind === "message_post" });
        } else if (ids.length && outcome.state === "retired" && !answer?.applied) {
            const stateChange = kind === "lost" || Object.hasOwn(WRITE_ACTIONS, params.method);
            if (stateChange && !this.view?.operationFacts?.({ kind, params })) {
                const pending = (this.pendingSettledLeadDetails ??= new Set());
                ids.forEach((id) => pending.add(id));
                void this.refreshSettledLeadDetails();
            }
            const formSave = params.method === "web_save" || params.method === "web_save_multi";
            this.env.bus.trigger("CRM_OFFLINE:LEADS_SETTLED", {
                ids,
                kind,
                formSave,
                withheld: outcome.withheld,
            });
        }
    }

    async refreshSettledLeadDetails() {
        const ids = this.pendingSettledLeadDetails;
        const { generation } = this;
        const { transportLoss } = this.state;
        const isCurrent = () =>
            this.isCurrent(generation) &&
            !this.requiresNetworkRead() &&
            !this.isDegraded() &&
            this.state.transportLoss === transportLoss;
        if (!ids?.size || !isCurrent()) {
            return;
        }
        this.pendingSettledLeadDetails = undefined;
        const context = { ...user.context, active_test: false };
        try {
            const store = await this.getStore();
            const access = await store?.getAccessVersion({ isCurrent });
            if (access && isCurrent()) {
                await this.refreshLeadPages(
                    { store, context, selected: true },
                    [...ids],
                    { accessVersion: access.version, detailsOnly: true },
                    isCurrent
                );
            }
        } catch (error) {
            if (isCurrent() && !(error instanceof ConnectionLostError)) {
                this.state.scopeReason = getCrmOfflineReason("scope_refresh_failed");
            }
        }
    }

    async makeLeadSettlementNotice(owner, { value, creates }, outcome, appliedOnFirstAttempt) {
        const denied = outcome.state === "rejected" && outcome.reason === "lead_unavailable";
        const {
            request: { params },
            kind,
        } = value;
        if (
            creates ||
            (params.model !== LEAD && kind !== "lost") ||
            (!denied && outcome.state !== "retired")
        ) {
            return;
        }
        const ids = getCrmOperationLeadIds(value).filter(Number.isSafeInteger);
        if (!ids.length || (denied && ids.length !== 1)) {
            return;
        }
        const companies = (params.kwargs?.context ?? params.context)?.allowed_company_ids;
        const key = await getReadKey();
        if (!key || !this.ownerActive || owner.epoch !== this.owner.epoch) {
            return;
        }
        try {
            const formSave = params.method === "web_save" || params.method === "web_save_multi";
            const payload = await new Crypto(key).encrypt({
                ids,
                companies,
                denied,
                formSave,
                withheld: outcome.withheld,
                appliedOnFirstAttempt,
            });
            return { name: HANDLER, payload };
        } catch (error) {
            if (!(error instanceof DOMException)) {
                throw error;
            }
        }
    }

    async waitForPeerLeadSettlements() {
        while (this.peerLeadSettlement) {
            await this.peerLeadSettlement;
        }
    }

    async onPeerLeadSettlement(owner, payload) {
        const current = () => this.ownerActive && owner.epoch === this.owner.epoch;
        if (
            !current() ||
            !(payload?.ciphertext instanceof ArrayBuffer) ||
            !(payload?.iv instanceof Uint8Array)
        ) {
            return;
        }
        const key = await getReadKey();
        if (!key || !current()) {
            return;
        }
        let settlement;
        try {
            settlement = await new Crypto(key).decrypt(payload);
        } catch (error) {
            if (error instanceof DOMException || error instanceof SyntaxError) {
                return;
            }
            throw error;
        }
        if (
            !(await isOwnerActive(owner)) ||
            !current() ||
            !sameCompanies(settlement.companies, companyIds())
        ) {
            return;
        }
        const ids = settlement.ids.filter((id) => !this.isLeadRevoked(id));
        if (settlement.denied && ids.length === 1) {
            this.invalidateLead(ids[0]);
        } else if (ids.length) {
            const { formSave, withheld, appliedOnFirstAttempt } = settlement;
            this.env.bus.trigger("CRM_OFFLINE:LEADS_SETTLED", {
                ids,
                formSave,
                withheld,
                appliedOnFirstAttempt,
            });
            void this.recheckScope({ background: true });
        }
    }

    async checkFirstNoteRefusalReadAccess(id) {
        const { generation } = this;
        const { readRevision } = this.state;
        const isCurrent = () =>
            this.isCurrent(generation) && this.state.readRevision === readRevision;
        const canVerify = () =>
            isCurrent() && Boolean(this.reviewLeadScope()) && !this.isDegraded();
        if ((await this.readNoteThreadAccess(id, canVerify).catch(() => false)) && canVerify()) {
            return;
        }
        if (isCurrent()) {
            this.invalidateLead(id);
        }
    }

    async readNoteThreadAccess(id, isCurrent) {
        const histories = [{ id, history: { requestList: ["defaultSubject"], windows: [] } }];
        const history = (await this.refreshHistories(histories, user.context, isCurrent)).get(id);
        return history?.denied === false;
    }

    invalidateLead(id, { verifyNoteRead = false } = {}) {
        if (!this.ownerActive || this.isLeadRevoked(id)) {
            return;
        }
        this.invalidateReads([id]);
        const generation = this.generation;
        const revision = this.state.readRevision;
        const isCurrent = () => this.isCurrent(generation);
        void Promise.resolve(this.getStore()).then(async (store) => {
            const outcome = isCurrent() && (await store?.invalidateLeads([id], { isCurrent }));
            if (!isCurrent()) {
                return;
            }
            if (!outcome) {
                this.withholdUnverifiedReads(isCurrent);
                return;
            }
            if (outcome.changed) {
                this.notifyReadInvalidation();
            }
            const canVerify = () =>
                isCurrent() &&
                this.state.readRevision === revision &&
                Boolean(this.reviewLeadScope()) &&
                !this.isDegraded();
            if (verifyNoteRead && canVerify()) {
                try {
                    if ((await this.readNoteThreadAccess(id, canVerify)) && canVerify()) {
                        this.state.revokedLeadIds = new Set(
                            [...this.state.revokedLeadIds].filter((leadId) => leadId !== id)
                        );
                        this.env.bus.trigger("CRM_OFFLINE:REVALIDATED", { ids: [id] });
                    }
                } catch (error) {
                    if (
                        !(error instanceof ConnectionLostError) &&
                        !LEAD_ERRORS.has(error.exceptionName)
                    ) {
                        throw error;
                    }
                }
            }
        });
    }

    notifyReadInvalidation({ blocked = false, evicted = false } = {}) {
        if (!this.ownerActive || this.disposed) {
            return;
        }
        const { epoch } = this.owner;
        const notice = blocked ? `blocked:${epoch}` : evicted ? `evicted:${epoch}` : epoch;
        if (this.readInvalidationChannel) {
            this.readInvalidationChannel.postMessage(notice);
        } else {
            try {
                browser.localStorage.setItem(READ_INVALIDATION_CHANNEL, notice);
                browser.localStorage.removeItem(READ_INVALIDATION_CHANNEL);
            } catch {
                // localStorage can be disabled even when IndexedDB is available.
            }
        }
    }

    onPeerReadInvalidation(notice) {
        const epoch = this.owner?.epoch;
        const blocked = notice === `blocked:${epoch}`;
        const evicted = notice === `evicted:${epoch}`;
        if (!this.isCurrent(this.generation) || (!blocked && !evicted && notice !== epoch)) {
            return;
        }
        if (evicted) {
            const read = this.state.visibleLeadRead;
            this.resetLeadMembership();
            if (read && this.canUseSavedData()) {
                void this.refreshVisibleLeadIds(read.ids, read.token);
            }
            this.env.bus.trigger("CRM_OFFLINE:LEAD_MEMBERSHIP_INVALIDATED");
            return;
        }
        this.resetPipelineBootRequests();
        if (blocked) {
            this.blockSavedReadsAfterRefresh();
        }
        this.retireProvenance();
        this.invalidateReads(undefined, { markRevoked: false, forward: false });
        if (!this.checkingPipelineScope) {
            this.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
        }
        const generation = this.generation;
        void Promise.resolve(this.getStore()).then((store) => {
            if (store) {
                return this.refreshSavedFacts(store, generation);
            }
        });
    }

    onPeerRPCCacheRevocation() {
        if (!this.ownerActive) {
            return;
        }
        this.state.savedScopeBlocked = true;
        this.state.savedCompanyScopeChecked = false;
        this.checkedCompanyScopes = new Set();
        this.pipelineBootInvalidation = { after: Date.now(), mayRefill: true };
        this.resetPipelineBootRequests();
        this.retireLoads();
        this.offline.retireSavedReadState();
        this.invalidateReads(undefined, { markRevoked: false, forward: false });
        if (this.state.checking || (this.isPhoneOrApp() && this.state.crmActionActive)) {
            const interruptedCheck = this.scopeCheck;
            if (interruptedCheck) {
                interruptedCheck.idsChecked = false;
            }
            void this.recheckScope({ background: true, interruptedCheck });
        } else {
            this.offline.invalidateKeyedReadiness(HANDLER);
        }
    }

    invalidateReads(ids, { markRevoked = true, forward = true } = {}) {
        this.historyRevision = (this.historyRevision ?? 0) + 1;
        this.state.readRevision++;
        if (markRevoked) {
            this.state.revokedLeadIds = new Set(ids ? [...this.state.revokedLeadIds, ...ids] : []);
        }
        this.dropMail(ids);
        this.state.pipelines = [];
        this.state.leadIds = new Set();
        if (!ids) {
            this.state.lists = {};
        }
        if (forward) {
            this.internalClear = true;
            try {
                void revokeRPCCache(session.registry_hash, { scopedReadsOnly: true });
            } finally {
                this.internalClear = false;
            }
        }
        this.env.bus.trigger("CRM_OFFLINE:READ_DATA_INVALIDATED", { ids });
    }

    dropMail(ids) {
        const deleted = ids && new Set(ids);
        for (const model of ["mail.message", "mail.activity", "mail.thread"]) {
            const records = this.mail?.[model]?.records;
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
        const scopes = await store.listCompanyScopes({
            isCurrent,
            accessVersion: checked.accessVersion,
        });
        if (!scopes) {
            return false;
        }
        const selected = (companies) => sameCompanies(companies, this.companySelection);
        const orm = this.revalidationOrm(this.orm, isCurrent);
        for (const companies of [
            this.companySelection,
            ...scopes.filter((ids) => !selected(ids)),
        ]) {
            if (!companies.every((id) => allowed.has(id))) {
                return false;
            }
            const scopedStore = await store.forCompanyScope(companies);
            if (!scopedStore) {
                return false;
            }
            const context = { ...user.context, allowed_company_ids: companies, active_test: false };
            const scope = { store: scopedStore, context, selected: selected(companies) };
            const pagesPerRequest = this.isPhoneOrApp() ? 3 : 1;
            let after;
            do {
                const options = { isCurrent, accessVersion: checked.accessVersion };
                const ids = [];
                for (let i = 0; i < pagesPerRequest && after !== null; i++) {
                    const page = await scopedStore.getRetainedLeadIds({
                        after,
                        limit: ID_BATCH,
                        ...options,
                    });
                    if (!page || !isCurrent()) {
                        return false;
                    }
                    after = page.next;
                    ids.push(...page.ids);
                }
                if (ids.length) {
                    const visible = new Set(
                        await orm.search(LEAD, [["id", "in", ids]], { context })
                    );
                    const missing = ids.filter((id) => !visible.has(id));
                    if (
                        !isCurrent() ||
                        !(await this.invalidateMissing(scope, missing, checked, isCurrent, collect))
                    ) {
                        return false;
                    }
                }
            } while (after !== null);
            checked.scopes.push(scope);
        }
        return isCurrent();
    }

    async invalidateMissing(
        { store, selected },
        ids,
        checked,
        isCurrent,
        collect = (selected, ids) => this.invalidateReads(selected ? ids : [])
    ) {
        if (!ids.length) {
            return true;
        }
        const outcome = await store.invalidateLeads(ids, {
            isCurrent,
            accessVersion: checked.accessVersion,
        });
        if (!outcome || !isCurrent()) {
            return false;
        }
        if (outcome.changed) {
            collect(selected, ids);
            this.notifyReadInvalidation();
            checked.accessVersion = outcome.accessVersion;
        }
        return true;
    }

    async refreshSavedLeads(
        checked,
        priority,
        generation,
        isCurrent = () => this.isCurrent(generation) && !this.state.savedScopeBlocked
    ) {
        try {
            for (const scope of checked.scopes) {
                const first = new Set(scope.selected ? priority : []);
                if (!(await this.refreshLeadPages(scope, [...first], checked, isCurrent))) {
                    return false;
                }
                let after;
                do {
                    const page = await scope.store.getRetainedLeadIds({
                        after,
                        limit: ID_BATCH,
                        isCurrent,
                        accessVersion: checked.accessVersion,
                    });
                    if (
                        !page ||
                        !isCurrent() ||
                        !(await this.refreshLeadPages(
                            scope,
                            page.ids.filter((id) => !first.has(id)),
                            checked,
                            isCurrent
                        ))
                    ) {
                        return false;
                    }
                    after = page.next;
                } while (after !== null);
            }
            return isCurrent();
        } catch (error) {
            if (isCurrent()) {
                if (error instanceof ConnectionLostError) {
                    throw error;
                }
                this.state.scopeReason = getCrmOfflineReason("scope_refresh_failed");
            }
            return false;
        }
    }

    async refreshLeadPages(scope, ids, checked, isCurrent) {
        for (let offset = 0; offset < ids.length; offset += REFRESH_BATCH) {
            if (
                !isCurrent() ||
                this.isDegraded() ||
                !(await this.refreshLeadBatch(
                    scope,
                    ids.slice(offset, offset + REFRESH_BATCH),
                    checked,
                    isCurrent
                ))
            ) {
                return false;
            }
        }
        return isCurrent() && !this.isDegraded();
    }

    revalidationRpc(send, url, params, settings, isCurrent) {
        return rpcWithReadScope(
            (route, data, options) => send(route, markKeyedRevalidationRequest(data), options),
            url,
            params,
            settings,
            isCurrent
        );
    }

    revalidationOrm(orm = this.orm, isCurrent) {
        return Object.assign(Object.create(orm), {
            rpc: (url, params, settings) =>
                this.revalidationRpc(orm.rpc.bind(orm), url, params, settings, isCurrent),
        });
    }

    async refreshLeadBatch(scope, ids, checked, isCurrent) {
        const { store, context, selected } = scope;
        const orm = this.revalidationOrm(this.orm, isCurrent);
        const { transportLoss } = this.state;
        const canAcceptRefresh = () =>
            isCurrent() && !this.isDegraded() && this.state.transportLoss === transportLoss;
        let replacementVersions = [];
        const options = () => {
            const { accessVersion } = checked;
            if (!replacementVersions.includes(accessVersion)) {
                replacementVersions = [accessVersion];
            }
            return { isCurrent, accessVersion, replacementVersions };
        };
        const read = async (batch, specification) => {
            const requestOrder = [Date.now(), ...nextHistoryRequestOrder()];
            const records = await orm.webRead(LEAD, batch, { context, specification });
            return { records, requestOrder, savedAt: Date.now() };
        };
        const snapshots = new Map(
            await Promise.all(
                ids.map(async (id) => [
                    id,
                    {
                        id,
                        detail: await store.getLeadRefresh(id, options()),
                        history:
                            !checked.detailsOnly &&
                            (await store.getHistoryRefresh(id, {
                                ...options(),
                                throughOrder: checked.savedHistoryThrough,
                            })),
                    },
                ])
            )
        );
        const groups = new Map();
        for (const { id, detail } of snapshots.values()) {
            if (detail) {
                const { specification } = detail;
                const key = JSON.stringify(specification, (_key, value) =>
                    value && value.constructor === Object
                        ? Object.fromEntries(
                              Object.keys(value)
                                  .sort()
                                  .map((key) => [key, value[key]])
                          )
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
        let stopped = false;
        let superseded = false;
        let reload = false;
        const discard = async (id, part, method, requireRemoval) => {
            const { snapshot } = snapshots.get(id)[part];
            const outcome = await this.discardRefreshedRead(scope, id, method, snapshot, checked, {
                isCurrent,
                requireRemoval,
            });
            if (outcome) {
                superseded ||= !outcome.accessCurrent;
                reload ||= outcome.changed && selected;
            }
            return Boolean(outcome);
        };
        const saveDetails = async (
            id,
            specification,
            record,
            { savedAt, requestOrder, deniedFields }
        ) => {
            if (stopped || !isCurrent()) {
                return;
            }
            if (!superseded) {
                const { snapshot } = snapshots.get(id).detail;
                const writeOptions = options();
                let denialChecked = false;
                let fieldsRemoved = false;
                const onDenialChecked = (accessVersion) => {
                    denialChecked = true;
                    if (accessVersion) {
                        fieldsRemoved = true;
                        replacementVersions = [...replacementVersions, accessVersion];
                        checked.accessVersion = accessVersion;
                        this.invalidateReads(selected ? [id] : [], {
                            markRevoked: false,
                            forward: false,
                        });
                        this.notifyReadInvalidation();
                        reload ||= selected;
                    }
                };
                const saved = await store.saveLead(
                    id,
                    { specification, records: [record] },
                    {
                        ...writeOptions,
                        savedAt,
                        requestOrder,
                        snapshot,
                        deniedFields,
                        onDenialChecked,
                        replaceOlder: checked.detailsOnly,
                        isCurrent: deniedFields?.size ? canAcceptRefresh : isCurrent,
                    }
                );
                if (saved || denialChecked) {
                    partial ||= saved && Boolean(deniedFields) && !fieldsRemoved;
                    return;
                }
                if (deniedFields?.size) {
                    const access =
                        canAcceptRefresh() &&
                        (await store.getAccessVersion({ isCurrent: canAcceptRefresh }));
                    if (canAcceptRefresh()) {
                        superseded = Boolean(
                            access && access.version !== writeOptions.accessVersion
                        );
                        if (!superseded) {
                            stopped = true;
                            this.blockSavedReadsAfterRefresh();
                            this.invalidateReads(undefined, { markRevoked: false, forward: false });
                            this.notifyReadInvalidation({ blocked: true });
                        }
                    }
                    return;
                }
                const existing = await store.getLead(id, writeOptions);
                if (existing?.savedAt > savedAt) {
                    return;
                }
            }
            stopped = !(await discard(
                id,
                "detail",
                "discardLeadDetails",
                Boolean(deniedFields?.size)
            ));
        };
        for (const { specification, ids } of groups.values()) {
            if (superseded || !canAcceptRefresh()) {
                break;
            }
            await this.isolateAccessFailures(
                ids,
                (batch) => read(batch, specification),
                async (batch, result) => {
                    if (!result) {
                        const id = batch[0];
                        const details = await this.readAuthorizedFields(
                            read,
                            id,
                            specification,
                            canAcceptRefresh
                        );
                        if (canAcceptRefresh()) {
                            if (details) {
                                await saveDetails(id, specification, details.record, details);
                            } else {
                                missing.push(id);
                            }
                        }
                        return;
                    }
                    const byId = new Map(result.records.map((record) => [record.id, record]));
                    for (const id of batch) {
                        const record = byId.get(id);
                        if (record) {
                            await saveDetails(id, specification, record, result);
                        } else {
                            missing.push(id);
                        }
                    }
                },
                () => !stopped && !superseded && canAcceptRefresh()
            );
            if (stopped || !isCurrent()) {
                return false;
            }
        }
        if (!(await this.invalidateMissing(scope, missing, checked, isCurrent))) {
            return this.withholdUnverifiedReads(isCurrent);
        }
        if (partial && isCurrent()) {
            this.invalidateReads([]);
            this.notifyReadInvalidation();
        }
        reload ||= partial || missing.length > 0;
        const finish = async () => {
            if (reload && !this.state.checking && isCurrent()) {
                const generation = this.generation;
                const currentStore = await this.getStore();
                if (currentStore && isCurrent()) {
                    void this.refreshSavedFacts(currentStore, generation);
                    this.env.bus.trigger("CRM_OFFLINE:REVALIDATED");
                }
            }
            return !superseded && canAcceptRefresh();
        };
        if (superseded || !canAcceptRefresh() || checked.detailsOnly) {
            return finish();
        }
        const missingIds = new Set(missing);
        const histories = [...snapshots.values()].filter(
            ({ id, history }) => history && !missingIds.has(id)
        );
        const patches = await this.refreshHistories(histories, context, canAcceptRefresh);
        const denied = [...patches].filter(([, patch]) => patch.denied).map(([id]) => id);
        if (denied.length && canAcceptRefresh()) {
            const visibleIds = await orm.search(LEAD, [["id", "in", denied]], { context });
            if (visibleIds && canAcceptRefresh()) {
                const visible = new Set(visibleIds);
                const revoked = denied.filter((id) => !visible.has(id));
                if (!(await this.invalidateMissing(scope, revoked, checked, isCurrent))) {
                    return this.withholdUnverifiedReads(isCurrent);
                }
                reload ||= revoked.length > 0;
                for (const id of revoked) {
                    patches.delete(id);
                }
            }
        }
        for (const [id, { denied, values }] of patches) {
            if (!isCurrent()) {
                return false;
            }
            if (denied && !(await discard(id, "history", "discardHistory"))) {
                return false;
            }
            const snapshot = denied ? undefined : snapshots.get(id).history.snapshot;
            if (
                values.length &&
                (superseded ||
                    !(await store.saveHistory(id, values, { ...options(), snapshot }))) &&
                !denied &&
                !(await discard(id, "history", "discardHistory"))
            ) {
                return false;
            }
        }
        return finish();
    }

    async discardRefreshedRead({ store, selected }, id, method, snapshot, checked, options) {
        const { isCurrent } = options;
        if (!isCurrent()) {
            return false;
        }
        const outcome = await store[method](id, snapshot, options);
        if (!isCurrent()) {
            return false;
        }
        if (!outcome) {
            this.blockSavedReadsAfterRefresh();
            this.invalidateReads(undefined, { markRevoked: false });
            this.notifyReadInvalidation({ blocked: true });
            return false;
        }
        const accessCurrent = outcome.previousAccessVersion === checked.accessVersion;
        if (!outcome.changed) {
            return { accessCurrent, changed: false };
        }
        if (accessCurrent) {
            checked.accessVersion = outcome.accessVersion;
        }
        this.notifyReadInvalidation();
        if (selected) {
            if (method === "discardLeadDetails") {
                this.invalidateReads([id], { markRevoked: false });
            } else {
                this.historyRevision = (this.historyRevision ?? 0) + 1;
                this.dropMail([id]);
                if (this.state.historyControls?.leadId === id) {
                    this.state.historyControls = null;
                }
                for (const part of ["metadata", "messages"]) {
                    const channel = `history:${id}:${part}`;
                    this.loads.delete(channel);
                    delete this.state.ages[channel];
                }
                this.env.bus.trigger("CRM_OFFLINE:HISTORY_INVALIDATED", { ids: [id] });
            }
        }
        return { accessCurrent, changed: true };
    }

    blockSavedReadsAfterRefresh() {
        if (this.state.checking) {
            this.scopeCheck.idsChecked = false;
        }
        this.state.savedScopeBlocked = true;
        this.state.scopeReason = getCrmOfflineReason("scope_refresh_failed");
    }

    async isolateAccessFailures(batch, request, receive, isCurrent) {
        if (!batch.length || !isCurrent()) {
            return;
        }
        let result;
        let denial;
        try {
            result = await request(batch);
        } catch (error) {
            if (!isCurrent() && error instanceof ConnectionLostError) {
                return;
            }
            if (!LEAD_ERRORS.has(error.exceptionName)) {
                throw error;
            }
            if (batch.length > 1) {
                const mid = Math.floor(batch.length / 2);
                await this.isolateAccessFailures(batch.slice(0, mid), request, receive, isCurrent);
                await this.isolateAccessFailures(batch.slice(mid), request, receive, isCurrent);
                return;
            }
            denial = error.exceptionName === ACCESS_ERROR ? Date.now() : undefined;
        }
        if (isCurrent()) {
            await receive(batch, result, denial);
        }
    }

    async readAuthorizedFields(read, id, specification, isCurrent) {
        let details;
        await this.isolateAccessFailures(
            [id],
            (batch) => read(batch, {}),
            (_batch, result) => {
                const record = result?.records.find((record) => record.id === id);
                if (record) {
                    details = {
                        record,
                        savedAt: result.savedAt,
                        requestOrder: result.requestOrder,
                        deniedFields: new Map(),
                    };
                }
            },
            isCurrent
        );
        if (details) {
            await this.isolateAccessFailures(
                Object.entries(specification),
                (fields) => read([id], Object.fromEntries(fields)),
                (fields, result, deniedAt) => {
                    const record = result?.records.find((record) => record.id === id);
                    if (record) {
                        Object.assign(details.record, record);
                        details.savedAt = Math.min(details.savedAt, result.savedAt);
                    } else if (deniedAt !== undefined) {
                        details.deniedFields.set(fields[0][0], deniedAt);
                    }
                },
                isCurrent
            );
        }
        return details;
    }

    async refreshHistories(histories, context, isCurrent) {
        const metadata = (id, request_list) => ({
            id,
            name: "mail.thread",
            params: { request_list },
        });
        const requests = histories.flatMap(({ id, history: { requestList, windows } }) => [
            ...(requestList.length ? [metadata(id, requestList)] : []),
            ...windows.map(({ before, after, around, limit }) => ({
                id,
                name: "/mail/thread/messages",
                params: { fetch_params: { before, after, around, limit } },
            })),
        ]);
        const patches = new Map();
        const request = (batch) =>
            this.revalidationRpc(
                rpc,
                "/mail/store",
                {
                    context,
                    fetch_params: batch.map((item, index) => {
                        const { id, name, params } = item;
                        if (params.fetch_params) {
                            item.requestOrder = nextHistoryRequestOrder();
                        }
                        return [name, { thread_model: LEAD, thread_id: id, ...params }, index + 1];
                    }),
                },
                { silent: true },
                isCurrent
            );
        const receive = async (batch, data) => {
            for (const [index, { id, name, params, requestOrder }] of batch.entries()) {
                const fields = params.request_list;
                if (!data && fields?.length > 1) {
                    const mid = Math.floor(fields.length / 2);
                    await this.isolateAccessFailures(
                        [metadata(id, fields.slice(0, mid)), metadata(id, fields.slice(mid))],
                        request,
                        receive,
                        isCurrent
                    );
                    continue;
                }
                if (!patches.has(id)) {
                    patches.set(id, { denied: false, values: [] });
                }
                const patch = patches.get(id);
                const payload =
                    data &&
                    this.mail.projectCrmChatter(name, data, id, params, index + 1, requestOrder);
                if (payload) {
                    patch.values.push(payload);
                } else {
                    patch.denied = true;
                }
            }
        };
        for (
            let offset = 0;
            offset < requests.length && isCurrent() && !this.isDegraded();
            offset += MAIL_BATCH
        ) {
            await this.isolateAccessFailures(
                requests.slice(offset, offset + MAIL_BATCH),
                request,
                receive,
                isCurrent
            );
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
                    [
                        "crm_team_member_ids",
                        "any",
                        [
                            ["active", "=", true],
                            [
                                "crm_team_id",
                                "any",
                                [
                                    ["active", "=", true],
                                    "|",
                                    ["company_id", "=", false],
                                    ["company_id", "in", this.companySelection],
                                    [
                                        "crm_team_member_ids",
                                        "any",
                                        [
                                            ["user_id", "=", this.owner.uid],
                                            ["active", "=", true],
                                        ],
                                    ],
                                ],
                            ],
                        ],
                    ],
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
                    if (
                        isCurrent() &&
                        (await store.savePrimedList(list, values, {
                            accessVersion: access.version,
                            isCurrent,
                        })) &&
                        isCurrent()
                    ) {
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

    loadPipelineViews(action, readCachedView) {
        const views = action.views.some(([, type]) => type === "search")
            ? action.views
            : [...action.views, [action.search_view_id?.[0] || false, "search"]];
        const context = makeContext([action.context], user.context);
        const options = {
            actionId: action.id,
            loadActionMenus: action.target !== "new",
            loadIrFilters: true,
        };
        const stop = readCachedView && setRPCDiskViewRead(readCachedView, { allowRam: true });
        try {
            return this.viewService.loadViews({ context, resModel: LEAD, views }, options);
        } finally {
            stop?.();
        }
    }

    async preservePipelineActionParams(store, registryHash, options) {
        const scope = getOfflineWorkerScope();
        const controller = this.action.currentController;
        const action = controller?.action;
        if (!scope || registryHash !== session.registry_hash) {
            return;
        }
        if (controller?.virtual || action?.xml_id !== PIPELINE) {
            return;
        }
        const journal = await getOfflineJournal();
        const ready = await journal?.getBootReadiness(scope, this.owner.epoch);
        const saved =
            ready?.registryHash === registryHash &&
            (await store.getReadiness({ ...ready, scope }, options));
        if (!options.isCurrent() || this.action.currentController?.action !== action) {
            return;
        }
        const refs = this.pipelineBootReferences(
            { actionId: action.id, viewType: controller.props?.type },
            saved,
            action
        );
        this.pipelineBootAction = { scope, registryHash, action, ...refs };
    }

    pipelineBootReferences(pipeline, saved, action) {
        const requestRef = (url, request) =>
            request?.generation === this.generation &&
            getRPCDiskReference(url, request.data.params);
        const context = {
            ...user.context,
            ...pick(action?.context ?? {}, "active_id", "active_ids"),
        };
        delete context.params;
        const fieldsMatch = (reference) => {
            const params = cacheParams(reference);
            return (
                params.context?.uid === this.owner.uid &&
                sameCompanies(params.context.allowed_company_ids, this.companySelection) &&
                [pipeline.actionId, PIPELINE, "crm"].includes(params.action_id)
            );
        };
        const viewMatches = (reference) => {
            const { context, options, views } = cacheParams(reference).kwargs;
            return (
                context.uid === this.owner.uid &&
                sameCompanies(context.allowed_company_ids, this.companySelection) &&
                options.action_id === pipeline.actionId &&
                Boolean(options.mobile) === this.ui.isSmall &&
                views.some(([, type]) => type === pipeline.viewType)
            );
        };
        const restored =
            saved?.actionParams &&
            deepEqual(saved.actionParams.context, context) &&
            getRPCDiskReference(PIPELINE_ACTION_URL, saved.actionParams);
        const scope = getOfflineWorkerScope();
        const prior = this.pipelineBootAction;
        const preserved =
            prior?.scope === scope &&
            prior.registryHash === session.registry_hash &&
            prior.action === action
                ? prior
                : undefined;
        const aliases = ["crm", pipeline.actionId, PIPELINE].map((action_id) =>
            getRPCDiskReference(PIPELINE_ACTION_URL, { action_id, context })
        );
        return {
            actions: [
                this.bootActionRead,
                requestRef(PIPELINE_ACTION_URL, this.pipelineActionRequest),
                ...(preserved?.actions ?? []),
                restored,
                saved?.inputs?.action,
                ...aliases,
            ].filter((reference) => reference && fieldsMatch(reference)),
            views: [
                this.bootViewRead,
                requestRef(PIPELINE_VIEWS_URL, this.pipelineViewRequest),
                ...(preserved?.views ?? []),
                saved?.inputs?.view,
            ].filter((reference) => reference && viewMatches(reference)),
        };
    }

    pipelineDataAvailable(data, registryHash, readKey, notBefore) {
        const inScope = (reference) => {
            const { context, kwargs } = cacheParams(reference);
            const scoped = context ?? kwargs?.context;
            return (
                scoped?.uid === this.owner.uid &&
                sameCompanies(scoped.allowed_company_ids, this.companySelection)
            );
        };
        return (
            data.length > 0 &&
            data.every(inScope) &&
            readRPCDiskEntries(data, registryHash, readKey, notBefore)
        );
    }

    async verifyPipelineDisk(pipeline, { actions, views }, registryHash, readKey, notBefore) {
        const firstCommitted = async (references, matches) => {
            const seen = new Set();
            for (const reference of references) {
                if (!seen.has(reference.key)) {
                    seen.add(reference.key);
                    const result = await readRPCDiskEntries(
                        [reference],
                        registryHash,
                        readKey,
                        notBefore
                    );
                    if (matches(result?.[0])) {
                        return reference;
                    }
                }
            }
        };
        const [action, view] = await Promise.all([
            firstCommitted(
                actions,
                (action) => action?.id === pipeline.actionId && action.path === "crm"
            ),
            firstCommitted(views, (view) => Boolean(view?.views?.[pipeline.viewType]?.arch)),
        ]);
        if (!action || !view) {
            return;
        }
        const actionParams = cacheParams(action);
        const viewParams = cacheParams(view);
        const requests = pipelineBootRequests(
            { actionParams, viewParams },
            pipeline.actionId,
            this.companySelection
        );
        if (
            requests &&
            (await hasPipelineBootEntries(requests, pipeline, registryHash, notBefore))
        ) {
            const [actionKey, viewKey] = diskKeys([action, view]);
            return {
                inputs: { action: actionKey, view: viewKey, data: pipeline.bootData },
                actionParams,
                viewParams,
            };
        }
    }

    async refreshPipelineBootEntries(pipeline, { actions, views }, isCurrent) {
        const actionParams = actions[0] && cacheParams(actions[0]);
        const viewParams = views[0] && cacheParams(views[0]);
        const requests = pipelineBootRequests(
            { actionParams, viewParams },
            pipeline.actionId,
            this.companySelection
        );
        if (!requests || !isCurrent()) {
            return false;
        }
        const refreshed = [];
        await Promise.all(
            requests.map(([url, params]) =>
                rpc(url, params, {
                    silent: true,
                    cache: {
                        type: "disk",
                        noCache: true,
                        onDiskRead: (ref) => refreshed.push(ref),
                    },
                })
            )
        );
        await waitForBootDiskWrites(refreshed);
        return isCurrent();
    }

    async prepareShell(shell) {
        const { token, pipeline, data } = shell;
        const workers = browser.navigator?.serviceWorker;
        const scope = getOfflineWorkerScope();
        const registration = this.bootWorkerRegistration;
        const registrationScope = registration?.scope.replace(/\/$/, "");
        const workerForScope = () =>
            workers?.controller ??
            (registrationScope === `${browser.location.origin}${scope}`
                ? registration.active
                : null);
        const worker = workerForScope();
        const registryHash = session.registry_hash;
        const pipelineController = this.action.currentController;
        const action = pipelineController?.action;
        const invalidation = this.pipelineBootInvalidation;
        const refreshAfter = invalidation?.after;
        const isCurrent = () =>
            this.pipelineShell === shell &&
            this.canCapture() &&
            this.isLoadCurrent(token) &&
            this.pipelineBootInvalidation === invalidation &&
            workerForScope() === worker &&
            this.action.currentController === pipelineController &&
            getOfflineWorkerScope() === scope &&
            registryHash === session.registry_hash &&
            (!this.verifiedHash || registryHash === this.verifiedHash);
        if (!worker || !scope || !registryHash) {
            return;
        }
        if (
            !data.length ||
            action?.id !== pipeline.actionId ||
            pipelineController?.props?.type !== pipeline.viewType
        ) {
            return;
        }
        if ((scope === CRM_OFFLINE_SCOPE && !this.isCrmApp()) || !isCurrent()) {
            return;
        }
        const [store, access] = await Promise.all([
            this.getStore(),
            token.access,
            document.fonts?.ready,
        ]);
        while (this.shellCapture && isCurrent()) {
            await this.shellCapture.promise;
        }
        if (!store || !access || !isCurrent()) {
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
            const generationIsCurrent = async () =>
                (await getReady())?.generation === generation && isCurrent();
            const saved = generation && (await store.getReadiness({ ...ready, scope }, options));
            const readKey = await getReadKey();
            if (!isCurrent()) {
                return;
            }
            const dataAvailable = () =>
                this.pipelineDataAvailable(data, registryHash, readKey, refreshAfter);
            const getReferences = () => this.pipelineBootReferences(pipeline, saved, action);
            const { actions, views } = getReferences();
            await waitForBootDiskWrites([...data, ...actions, ...views]);
            if (!isCurrent() || !(await dataAvailable()) || !isCurrent()) {
                return;
            }
            const readInputs = (references = getReferences()) =>
                this.verifyPipelineDisk(pipeline, references, registryHash, readKey, refreshAfter);
            let proof = await readInputs();
            if (
                !proof &&
                invalidation?.mayRefill &&
                (await this.refreshPipelineBootEntries(pipeline, getReferences(), isCurrent))
            ) {
                proof = await readInputs();
            }
            const inputs = proof?.inputs;
            const matchesBookmark = async () => {
                const bookmark = await store.getPipeline(null, options);
                return (
                    isCurrent() &&
                    bookmark?.actionId === pipeline.actionId &&
                    bookmark.path === pipeline.path &&
                    bookmark.viewType === pipeline.viewType &&
                    bookmark.teamId === pipeline.teamId &&
                    JSON.stringify(bookmark.bootData) === JSON.stringify(inputs.data)
                );
            };
            if (!inputs || !(await matchesBookmark()) || !(await generationIsCurrent())) {
                return;
            }
            const offlineBoot = getOfflineBootEpoch() !== null;
            const assets = offlineBoot ? undefined : (this.bootAssets ??= bootResources());
            if (assets?.length === 0) {
                return;
            }
            const exactInputs = JSON.stringify(proof);
            const selected = { actions: [inputs.action], views: [inputs.view] };
            const canPublishInputs = async () =>
                isCurrent() &&
                (await dataAvailable()) &&
                JSON.stringify(await readInputs(selected)) === exactInputs &&
                (await matchesBookmark());
            if (generation) {
                const sameInputs = deepEqual(
                    [saved?.inputs, saved?.actionParams, saved?.viewParams],
                    [proof.inputs, proof.actionParams, proof.viewParams]
                );
                const cached = this.shellProof;
                if (
                    sameInputs &&
                    cached?.generation === generation &&
                    cached.assets === assets &&
                    cached.worker === worker
                ) {
                    return;
                }
                const restored = await restoreOfflinePrecache({ ...ready, scope, epoch }, assets);
                if (restored) {
                    this.shellProof = { generation, assets, worker };
                    if (
                        !sameInputs &&
                        (await isOfflineBootReady(restored)) &&
                        (await canPublishInputs()) &&
                        (await generationIsCurrent())
                    ) {
                        await store.saveReadiness({ ...saved, ...restored, ...proof }, options);
                    }
                    return;
                }
                if (offlineBoot || !(await generationIsCurrent())) {
                    return;
                }
            }
            const ack = await precacheOfflineShell({ scope, assets });
            if (!ack) {
                return;
            }
            const current = () =>
                isCurrent() &&
                ack.scope === scope &&
                ack.epoch === epoch &&
                Boolean(ack.generation) &&
                ack.registryHash === registryHash;
            if (
                await setOfflineBootReady(ack, {
                    isCurrent: current,
                    save: async () =>
                        (await canPublishInputs()) &&
                        store.saveReadiness(
                            { ...ack, registryHash, ...proof },
                            { ...options, isCurrent: current }
                        ),
                })
            ) {
                this.shellProof = { generation: ack.generation, assets, worker };
                if (ack.previousGeneration && ack.previousGeneration !== ack.generation) {
                    await store.discardReadiness(scope, ack.previousGeneration, options);
                }
            } else if (!offlineBoot && ack.generation) {
                await store.discardReadiness(scope, ack.generation, options);
            }
        } catch (error) {
            if (
                !(error instanceof ConnectionLostError) &&
                !LEAD_ERRORS.has(error.exceptionName) &&
                !SESSION_ERRORS.has(error.exceptionName) &&
                error.exceptionName !== "odoo.addons.web.controllers.action.MissingActionError"
            ) {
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
        const current = () =>
            this.isCurrent(generation) && revision === this.offline.keyedRevision();
        if (!current()) {
            return;
        }
        if (this.queueRefresh?.signal === revision && this.queueRefresh.generation === generation) {
            return this.queueRefresh.task;
        }
        const refresh = { signal: revision, generation };
        refresh.task = (async () => {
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
            this.updateQueuePause(projection);
            this.queueApplied = result ? refresh : null;
            this.state.queueRevision = revision;
            if (this.queueRefresh === refresh && !result && this.owner?.epoch === owner.epoch) {
                this.queueRefresh = null;
            }
            return Boolean(result);
        })();
        this.queueRefresh = refresh;
        return refresh.task;
    }

    updateQueuePause(projection) {
        const pausedKey = projection.states.get("paused")?.values().next().value;
        this.state.pauseReason =
            this.offline.getKeyedPauseReason(HANDLER) ||
            (pausedKey ? projection.get(pausedKey).reason || "session_expired" : null);
    }

    onIntakeCommitted({ owner, row, revision, emptyBefore, revisionSignal }) {
        const { generation } = this;
        if (
            !this.isCurrent(generation) ||
            this.owner.epoch !== owner.epoch ||
            this.state.pauseReason ||
            this.offline.getKeyedPauseReason(HANDLER)
        ) {
            return;
        }
        let projection = this.queueProjection;
        if (projection?.revision >= revision) {
            return;
        }
        const applied = this.queueApplied;
        const previousSignal = revisionSignal - 1;
        const acknowledged = applied
            ? applied.generation === generation && applied.signal === previousSignal
            : previousSignal === 0;
        const complete =
            acknowledged &&
            (!this.queueRefresh || this.queueRefresh === applied) &&
            (emptyBefore || projection?.revision === revision - 1);
        if (!projection || (complete && emptyBefore && projection.entries.length)) {
            this.state.entries = [];
            projection = this.queueProjection = new CrmQueueProjection(this.state.entries);
        }
        projection.apply(row);
        this.updateQueuePause(projection);
        if (complete) {
            projection.revision = revision;
            this.queueApplied = this.queueRefresh = {
                signal: revisionSignal,
                generation,
                task: Promise.resolve(true),
            };
            this.state.queueRevision = revisionSignal;
        }
    }

    onQueuedEntry({ epoch, value }) {
        if (
            !this.isCurrent(this.generation) ||
            epoch !== this.owner.epoch ||
            this.state.pauseReason
        ) {
            return;
        }
        const { params } = value.request;
        if (
            !sameCompanies(
                (params.kwargs?.context ?? params.context)?.allowed_company_ids,
                companyIds()
            )
        ) {
            return;
        }
        this.clearTransientRefusal();
    }

    _queueEntry(key) {
        return this.queueProjection
            ? this.queueProjection.get(key)
            : this.state.entries.find((entry) => entry.key === key);
    }

    onKeyedRetired({ owner, key, details }) {
        if (!this.ownerActive || owner.epoch !== this.owner.epoch) {
            return;
        }
        this.queueProjection?.apply({ key });
        if (
            !details ||
            !this.reviewLeadScope() ||
            !sameCompanies(details.companies, companyIds()) ||
            this.isLeadRevoked(details.leadId)
        ) {
            return;
        }
        const { leadId, messageId } = details;
        this.env.bus.trigger("CRM_OFFLINE:NOTE_RETIRED", {
            leadId,
            messageId,
            generation: this.generation,
        });
    }

    canReadNoteThread(thread) {
        return (
            thread?.model === LEAD &&
            thread.id > 0 &&
            thread.hasReadAccess === true &&
            Boolean(this.reviewLeadScope()) &&
            !this.isLeadRevoked(thread.id)
        );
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
            if (
                this.threadNotes !== notes ||
                !this.canReadNoteThread(thread) ||
                this.reviewLeadScope() !== scope ||
                this.offline.keyedRevision() !== revision
            ) {
                return;
            }
            notes.entries = entries
                .filter(
                    ({ action, state, key }) =>
                        action === "note" &&
                        ["pending", "rejected"].includes(state) &&
                        !this.offline.isKeyedFirstAttempt(key)
                )
                .map(({ key, state, input }) => ({ key, state, text: input?.noteText ?? "" }));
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
        const inScope =
            projected || route.companies
                ? this._isReviewEntryInScope({ route })
                : this.reviewLeadScope();
        const showTargets = inScope && state === "pending" && !LEAD_UNAVAILABLE_REASONS.has(reason);
        const targets = showTargets
            ? ids.flatMap((id, index) =>
                  Number.isInteger(id) && !this.isLeadRevoked(id)
                      ? [{ id, fields: fields?.[fields.length === 1 ? 0 : index] ?? [] }]
                      : []
              )
            : [];
        const retryable =
            entry.retryable ??
            (projected &&
                this.reviewRetryable?.revision === this.offline.keyedRevision() &&
                this.reviewRetryable.keys.has(key));
        const summary = {
            key,
            seq,
            time,
            state,
            reason,
            action,
            ...(inScope && retryable && { retryable: true }),
            ...(targets.length && (ids.length === 1 ? { leadId: targets[0].id } : { targets })),
            ...(showTargets &&
                fields &&
                (targets.length || entry.creates) && {
                    fields: entry.creates ? fields : targets.map((target) => target.fields),
                }),
        };
        if (!projected) {
            const legacyNote =
                entry.value.kind === "message_post" && entry.value.noteText === undefined;
            const showInput =
                inScope &&
                (!legacyNote || route.companies) &&
                (["rejected", "blocked"].includes(state) || (entry.creates && showTargets));
            const input = showInput ? crmOfflineOperations.describe(entry).input : undefined;
            return { ...summary, dependency, ...(input && { input }) };
        }
        return {
            ...summary,
            dependencyAction: dependency && this._queueEntry(dependency)?.route?.action,
        };
    }

    getEntries(leadId) {
        if (!this.ownerActive || this.state.pauseReason) {
            return [];
        }
        const projection = this.queueProjection;
        if (
            leadId &&
            projection &&
            (this.state.queueRevision === undefined || !this.reviewLeadScope())
        ) {
            return [];
        }
        const rows =
            leadId && projection
                ? projection.forTargets(companyIds(), [leadId])
                : this.state.entries;
        const entries = rows.map((entry) => this._describeEntry(entry));
        if (!leadId) {
            return entries;
        }
        return entries.flatMap((entry) => {
            const target = entry.targets?.find(({ id }) => id === leadId);
            return target
                ? [{ ...entry, leadId, fields: [target.fields] }]
                : entry.leadId === leadId
                ? [entry]
                : [];
        });
    }

    getPendingLeadFields(leadId, sendingKey) {
        const projection = this.queueProjection;
        if (!projection) {
            return this.getEntries(leadId).flatMap(({ state, key, fields, input }) =>
                state === "pending" && key !== sendingKey
                    ? fields?.flat() ?? input?.values?.flatMap(Object.keys) ?? []
                    : []
            );
        }
        if (!this.state.entries.length || !this.reviewLeadScope() || this.isLeadRevoked(leadId)) {
            return [];
        }
        const order = new Map();
        for (const key of projection.targets.get(queueBucket(companyIds(), leadId)) ?? []) {
            const { state, reason, route, seq } = projection.get(key);
            if (
                state !== "pending" ||
                key === sendingKey ||
                !route.fields ||
                LEAD_UNAVAILABLE_REASONS.has(reason)
            ) {
                continue;
            }
            const fields =
                route.fields[route.fields.length === 1 ? 0 : route.ids.indexOf(leadId)] ?? [];
            fields.forEach((field, index) => {
                if (!order.has(field) || seq < order.get(field).seq) {
                    order.set(field, { seq, index });
                }
            });
        }
        return [...order]
            .sort(([, a], [, b]) => a.seq - b.seq || a.index - b.index)
            .map(([field]) => field);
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
        const current = () =>
            this.ownerActive &&
            !this.state.pauseReason &&
            revision === this.offline.keyedRevision() &&
            scope === this.reviewLeadScope();
        const refreshed = await this.refreshEntries(revision);
        if (!current()) {
            return { entries: [] };
        }
        if (!refreshed) {
            throw new Error("Review projection unavailable");
        }
        const keys = await this.offline.keyedReviewKeys(HANDLER, after, REVIEW_PAGE_SIZE + 1);
        if (!current()) {
            return { entries: [] };
        }
        const page = keys
            .slice(0, REVIEW_PAGE_SIZE)
            .map((key) => this._queueEntry(key))
            .filter(Boolean);
        const showCreate = (entry) =>
            entry?.creates && entry.state === "pending" && this._canShowEntryDetail(entry);
        const showInput = (entry) =>
            ["rejected", "blocked"].includes(entry.state)
                ? this._isReviewEntryInScope(entry)
                : showCreate(entry);
        const dependencies = new Map();
        for (const entry of page) {
            if (
                entry.dependency &&
                entry.state === "pending" &&
                this._canShowEntryDetail(entry) &&
                showCreate(this._queueEntry(entry.dependency))
            ) {
                dependencies.set(entry.key, entry.dependency);
            }
        }
        const detailKeys = new Set([
            ...page.filter(showInput).map(({ key }) => key),
            ...dependencies.values(),
        ]);
        const details = detailKeys.size
            ? await this.offline.keyedEntries(HANDLER, { keys: [...detailKeys], strict: true })
            : [];
        if (!current()) {
            return { entries: [] };
        }
        if (this.reviewRetryable?.revision !== revision) {
            this.reviewRetryable = { revision, keys: new Set() };
        }
        const inputs = new Map();
        const createNames = new Map();
        for (const entry of details) {
            if (canRetryCrmOperation(entry)) {
                this.reviewRetryable.keys.add(entry.key);
            }
            const summary = this._queueEntry(entry.key);
            if (summary?.state === entry.state && showInput(summary)) {
                const input = crmOfflineOperations.describe(entry).input;
                inputs.set(entry.key, input);
                if (
                    entry.creates &&
                    entry.state === "pending" &&
                    !LEAD_UNAVAILABLE_REASONS.has(entry.reason)
                ) {
                    createNames.set(entry.key, input?.values?.[0]?.name);
                }
            }
        }
        return {
            entries: page.map((entry) => ({
                ...this._describeEntry(entry),
                input: inputs.get(entry.key),
                pendingCreateName: createNames.get(dependencies.get(entry.key)),
            })),
            next: keys.length > REVIEW_PAGE_SIZE ? page.at(-1)?.seq : undefined,
        };
    }

    recordReplayLoss() {
        this.state.replayLossAt = browser.performance.timeOrigin + browser.performance.now();
    }

    onPeerReplay(owner, kind, token, startedAt, details) {
        if (!this.ownerActive || owner.epoch !== this.owner.epoch) {
            return;
        }
        const { peerReplay, peerReplayOutcome } = this.state;
        if (kind === "watch_end") {
            if (peerReplay?.token === token) {
                this.state.peerReplay = { startedAt: peerReplay.startedAt };
                const { connection, observedAt } = details ?? {};
                if (
                    (connection === "connected" || connection === "lost") &&
                    Number.isFinite(observedAt) &&
                    observedAt >= Math.max(peerReplay.startedAt, peerReplayOutcome?.observedAt ?? 0)
                ) {
                    this.state.peerReplayOutcome = { connection, observedAt, key: peerReplay.key };
                }
            }
        } else if (
            details?.name === HANDLER &&
            typeof details.key === "string" &&
            (!peerReplay || startedAt > peerReplay.startedAt)
        ) {
            this.state.peerReplay = {
                key: details.key,
                first: details.first === true,
                token,
                startedAt,
            };
        }
    }

    activeReplayFlight() {
        if (
            !this.ownerActive ||
            this.state.pauseReason ||
            this.offline.hasKeyedGuardHold(HANDLER)
        ) {
            return null;
        }
        const local = this.offline.keyedSending();
        const peer = this.state.peerReplay;
        const flight = local
            ? local.name === HANDLER &&
              !this.offline.isOffline() &&
              local !== this.interruptedReplayFlight &&
              local
            : peer?.key && peer;
        return flight && this._queueEntry(flight.key)?.state === "pending" ? flight : null;
    }

    updateReplayProgress() {
        const { entries, transportLoss } = this.state;
        const local = this.offline.keyedSending();
        const interrupted =
            (this.offline.isOffline() && local) ||
            (this.replayTransportLoss ?? transportLoss) !== transportLoss;
        if (interrupted) {
            this.interruptedReplayFlight = local;
        }
        this.replayTransportLoss = transportLoss;
        const flight = this.activeReplayFlight();
        const projection = this.queueProjection;
        const pendingKeys = projection?.states.get("pending");
        const pending =
            entries.length &&
            (projection
                ? pendingKeys?.size ?? 0
                : entries.filter(({ state }) => state === "pending").length);
        if (!pending || !this.ownerActive || this.state.pauseReason || (interrupted && !flight)) {
            this.replayBatch = null;
        }
        if (!flight) {
            this.state.sending = null;
            return;
        }
        let batch = this.replayBatch;
        if (!batch?.has(flight.key)) {
            const rows = projection
                ? [...pendingKeys].map((key) => projection.get(key))
                : entries.filter(({ state }) => state === "pending");
            rows.sort((a, b) => a.seq - b.seq);
            batch = new Map(rows.map(({ key }, index) => [key, index + 1]));
            if (batch.size > 1 || !(flight.first || this.offline.isKeyedFirstAttempt(flight.key))) {
                this.replayBatch = batch;
            }
        }
        this.state.sending = { key: flight.key, current: batch.get(flight.key), total: batch.size };
    }

    getStatus(context = {}) {
        const onCrmView =
            context?.onCrmView ||
            (context?.crmOffline === this && context.config?.resModel === LEAD);
        const paused = this.ownerActive && this.state.pauseReason;
        const readable = this.ownerActive && !paused;
        const projection = this.queueProjection;
        const states = projection?.states;
        const count = (state) =>
            readable && this.state.entries.length
                ? states?.get(state)?.size ??
                  (projection
                      ? 0
                      : this.state.entries.filter((entry) => entry.state === state).length)
                : 0;
        const flight = this.activeReplayFlight();
        const pending = count("pending");
        const rejected = count("rejected") + count("blocked");
        const sending =
            flight && this.state.sending?.key === flight.key ? this.state.sending : null;
        const pendingKey =
            pending === 1 &&
            (projection
                ? states.get("pending").values().next().value
                : this.state.entries.find(({ state }) => state === "pending").key);
        const firstSubmission =
            pendingKey &&
            (this.offline.isKeyedFirstAttempt(pendingKey) ||
                (flight?.key === pendingKey && flight.first));
        const backlog = rejected || pending > (firstSubmission ? 1 : 0);
        const degraded = this.isDegraded();
        const age = this.savedAge();
        const storageUnavailable = readable && this.offline.keyedStorageUnavailable();
        const { peerReplayOutcome, replayLossAt } = this.state;
        const peerConnection =
            peerReplayOutcome?.observedAt > replayLossAt ? peerReplayOutcome : null;
        const peerConnected = peerConnection?.connection === "connected";
        const guardUnavailable =
            !flight &&
            pending > 0 &&
            (this.offline.hasKeyedGuardHold(HANDLER) ||
                (this.state.guardUnavailable && !peerConnected))
                ? crmOfflineOperations.reason("not_ready")
                : "";
        const peerLost =
            peerConnection?.connection === "lost" &&
            this._queueEntry(peerConnection.key)?.state === "pending";
        const connectionLost =
            !peerConnected &&
            (this.offline.isOffline() || this.state.bootOffline || this.state.crmLost || peerLost);
        const waiting = !flight && !guardUnavailable && connectionLost;
        const connectionReason = getCrmOfflineReason("connection_lost");
        const notice =
            this.state.scopeReason ||
            (this.state.sessionExpired || degraded
                ? this.state.navigationReason ||
                  this.state.reason ||
                  (!this.secureContext ? getCrmOfflineReason("insecure_context") : "")
                : "");
        const reason = storageUnavailable
            ? getCrmOfflineReason("not_available")
            : (notice === connectionReason ? "" : notice) || (waiting ? connectionReason : "");
        const visible = Boolean(
            (onCrmView || this.isCrmAction()) &&
                (this.state.sessionExpired || degraded || backlog || paused || age || reason)
        );
        return {
            visible,
            ownerActive: this.ownerActive || (!this.secureContext && !this.owner),
            pending,
            rejected,
            sending,
            firstSubmission: Boolean(firstSubmission),
            waiting,
            paused,
            reason,
            age,
            persistence: this.ownerActive && !paused ? this.state.persistence : null,
            evicted: this.ownerActive && !paused && this.state.evicted,
            guardUnavailable,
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
        const leadId = this.getReviewEntry(key)?.leadId;
        const scope = this.reviewLeadScope();
        const degraded = this.isDegraded();
        const controller = degraded && this.action.currentController;
        const isCurrent = () =>
            this.reviewLeadScope() === scope &&
            this.getReviewEntry(key)?.leadId === leadId &&
            (!degraded || this.canUseSavedData());
        if (
            !leadId ||
            !scope ||
            !(await this.readReviewLeads([leadId], scope)).has(leadId) ||
            !isCurrent()
        ) {
            return false;
        }
        if (degraded) {
            const action = controller?.action;
            if (
                !action ||
                this.action.currentController !== controller ||
                action.type !== "ir.actions.act_window" ||
                action.res_model !== LEAD ||
                action.target === "new" ||
                !action.views?.some(([, type]) => type === "form")
            ) {
                this.announce("not_saved");
                return false;
            }
            const isOpen = (current) =>
                current?.isMounted &&
                current.action === action &&
                current.props?.type === "form" &&
                current.getLocalState?.()?.resId === leadId;
            if (!isOpen(controller)) {
                const opening =
                    controller.props?.type === "form"
                        ? this.openMountedReviewLead(controller, leadId, isCurrent)
                        : openCrmBootPipelineLead(this, leadId, { isSelectionCurrent: isCurrent });
                if (!opening) {
                    this.announce("not_saved");
                    return false;
                }
                const opened = await opening;
                if (opened === false || !isCurrent() || !isOpen(this.action.currentController)) {
                    return false;
                }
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

    openMountedReviewLead(controller, leadId, isCurrent) {
        const view = this.view;
        const membershipIsCurrent = this.leadMembershipFence(leadId);
        return view?.openSavedLead?.(
            leadId,
            () =>
                controller.isMounted &&
                this.action.currentController === controller &&
                this.view === view &&
                isCurrent() &&
                membershipIsCurrent() &&
                !this.isLeadRevoked(leadId)
        );
    }

    discard(key) {
        const entry = this._queueEntry(key);
        return this.ownerActive &&
            !this.state.pauseReason &&
            ["rejected", "blocked"].includes(entry?.state)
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
        return Boolean(
            entry?.creates &&
                entry.state === "pending" &&
                (entry.route ? this._canShowEntryDetail(entry) : !this.state.pauseReason)
        );
    }

    hasPendingPreviewMove(key) {
        const entry = key && this.getReviewEntry(key);
        return entry?.action === "move" && entry.state === "pending" && entry.leadId > 0;
    }

    hasPendingLeadEdits(id) {
        const projection = this.queueProjection;
        if (
            !projection ||
            this.state.guardUnavailable ||
            this.state.queueRevision === undefined ||
            !this.reviewLeadScope()
        ) {
            return false;
        }
        for (const key of projection.targets.get(queueBucket(companyIds(), id)) ?? []) {
            const entry = projection.get(key);
            if (
                entry.state === "pending" &&
                (entry.route.action === "edit" || entry.route.action === "move") &&
                this._canShowEntryDetail(entry)
            ) {
                return true;
            }
        }
        return false;
    }

    getTargetEntries(ids, stages, team) {
        if (this.state.queueRevision === undefined || !this.reviewLeadScope()) {
            return [];
        }
        return (
            this.queueProjection
                ?.forTargets(companyIds(), ids, stages, team)
                .filter((entry) => this._canShowEntryDetail(entry)) ?? []
        );
    }

    getRefusedEditLeadIds(readableIds) {
        const refused = new Set();
        if (this.state.queueRevision !== this.offline.keyedRevision() || !this.reviewLeadScope()) {
            return refused;
        }
        const readable = new Set(readableIds.filter((id) => !this.isLeadRevoked(id)));
        const entries = this.queueProjection?.forTargets(companyIds(), readable) ?? [];
        for (const { state, route } of entries) {
            if (state === "rejected" && ["edit", "move"].includes(route.action)) {
                for (const id of route.ids) {
                    if (readable.has(id)) {
                        refused.add(id);
                    }
                }
            }
        }
        return refused;
    }

    async getOverlays(token, { ids = [], stages, team } = {}) {
        const scope = this.reviewLeadScope();
        const current = () =>
            scope && this.reviewLeadScope() === scope && (!token || this.isLoadCurrent(token));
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
                .filter(
                    ({ state, route }) =>
                        state === "pending" && ["edit", "move", "create"].includes(route.action)
                )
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
        const thread = this.mail["mail.thread"].get({ model: LEAD, id: leadId });
        if (!this.canReadNoteThread(thread)) {
            return [];
        }
        const entries = this.getTargetEntries([leadId]);
        const keys =
            this.queueProjection
                ?.forTargets(companyIds(), [leadId])
                .filter(
                    ({ route, state }) =>
                        route.action === "note" && ["pending", "rejected"].includes(state)
                )
                .map(({ key }) => key) ?? [];
        const notes = keys.length ? await this.offline.keyedEntries(HANDLER, { keys }) : [];
        if (
            !thread.exists() ||
            !this.canReadNoteThread(thread) ||
            this.reviewLeadScope() !== scope ||
            this.offline.keyedRevision() !== revision
        ) {
            return [];
        }
        return [
            ...notes.map((entry) => ({ key: entry.key, ...crmOfflineOperations.describe(entry) })),
            ...entries
                .filter(({ route }) => route.action === "activity_done")
                .map((entry) => this._describeEntry(entry)),
        ];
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
        if (
            access &&
            isCurrent() &&
            (await store.savePrimedList("lostReasons", values, {
                accessVersion: access.version,
                isCurrent,
            })) &&
            isCurrent()
        ) {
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
            lostReasonsSaved: Boolean(
                lostReasons &&
                    (!facts.lostReasonId || lostReasons.some(({ id }) => id === facts.lostReasonId))
            ),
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
            readiness: this.state.checking
                ? null
                : this.offline.getKeyedIntakeReadiness(HANDLER, degraded),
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
        const projection = this.queueProjection;
        if (!projection) {
            return ids.some((id) =>
                this.getEntries(id).some(
                    ({ state, action }) => state === "pending" && STATE_ACTIONS.has(action)
                )
            );
        }
        if (this.state.queueRevision === undefined || !this.reviewLeadScope()) {
            return false;
        }
        const companies = companyIds();
        return ids.some((id) => {
            for (const key of projection.targets.get(queueBucket(companies, id)) ?? []) {
                const entry = projection.get(key);
                if (
                    entry.state === "pending" &&
                    STATE_ACTIONS.has(entry.route.action) &&
                    this._canShowEntryDetail(entry)
                ) {
                    return true;
                }
            }
            return false;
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

    recordMarker(action, record) {
        const id = record.resId;
        if (record.resModel !== LEAD || !id || !this.isCrmAction()) {
            return false;
        }
        const facts = record.model.crmRecordFacts?.(record, { action });
        return this.markerFor(
            action,
            action === A.LOST
                ? {
                      ...facts,
                      canWrite: this.canMarkLead(id) && facts?.canWrite,
                  }
                : facts
        );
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

    stageMarker(record, stages, disabled, nativeReadonly) {
        const { active, type, won_status } = record.data;
        if (
            !this.isDegraded() ||
            record.resModel !== LEAD ||
            !record.resId ||
            !this.isCrmAction() ||
            !canEditStage(record, nativeReadonly, active, type, won_status)
        ) {
            return false;
        }
        const stagesSaved = Boolean(stages?.some?.(({ id }) => id !== record.data.stage_id?.id));
        const facts = record.model.crmRecordFacts(record);
        const marker = this.markerFor(A.STATUSBAR_STAGE, {
            ...facts,
            canWrite: this.canMarkLead(record.resId) && facts.canWrite,
            stagesSaved,
        });
        return disabled && marker.refusal !== "unsafe" ? false : marker;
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
            const reasons = actions.map(
                ({ action, facts }) => this.getCapability(action, facts).reason
            );
            return [...new Set(reasons.filter(Boolean))].map(getCrmOfflineReason);
        }
        return (
            this.removeGate?.getUnavailableReasons() ??
            getCrmOfflineControlReasons((action, { target, event }) =>
                this.gateDecision(action, target, event)
            )
        );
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
        const facts = this.isCrmAction()
            ? {
                  ...this.view?.operationFacts?.(op),
                  ...this.mail.crmChatterWriteFacts(op, this.state.historyControls),
              }
            : {};
        const action =
            (baseAction === A.FORM_CREATE && facts.action === A.QUICK_CREATE) ||
            (baseAction === A.FORM_SAVE && EDIT_CONTROLS.has(facts.action))
                ? facts.action
                : baseAction;
        const pendingStateAction = this.hasPendingStateAction(ids);
        const contextFacts = this.viewCapabilityContext(
            { ...facts, pendingStateAction, lostReasonId: op.params.lost_reason_id },
            degraded
        );
        const decision = getCrmOfflineWriteRoute(action, contextFacts);
        if (decision.status !== S.PROTECTED_WRITE) {
            return decision;
        }
        const { stagesSaved, salespeopleSaved, tagsSaved, keyAvailable } = contextFacts;
        return {
            ...decision,
            policy: {
                stagesSaved,
                salespeopleSaved,
                tagsSaved,
                keyAvailable,
                quickCreate: action === A.QUICK_CREATE,
            },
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
        return (
            app?.xmlid === CRM_MENU_XML_ID &&
            this.menu.getAll().some((menu) => menu.appID === app.id && menu.actionID === action.id)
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
                scheduleIdle:
                    !configuration && this.isPhoneOrApp()
                        ? browser.requestIdleCallback?.bind(browser)
                        : undefined,
                decide: (action, { target, event }) => this.gateDecision(action, target, event),
                announceReason: (text, navigation, reason, action) => {
                    if (reason === "change_not_saved") {
                        this.notification.add(text, { type: "warning" });
                    } else if (configuration) {
                        this.showConfigurationWarning(text);
                    } else {
                        this.announceReason(
                            text,
                            navigation,
                            action === A.LOAD_MORE && reason === "not_saved"
                        );
                    }
                },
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

    isStockWriteControl(action, target) {
        const controller = this.action.currentController;
        const leadAction = this.isCrmLeadAction();
        const mergeButton = 'button[name="action_merge"][type="object"]';
        const mergeLeads = '.o_field_widget[name="opportunity_ids"]';
        const mergeRows = `${mergeLeads} :is(.o_list_record_remove:has(button), .o_field_x2many_list_row_add button)`;
        if (target.closest(`${mergeButton}, ${mergeRows}`)) {
            return (
                controller?.action?.res_model === STOCK_MERGE_MODEL ||
                (leadAction &&
                    Boolean(target.closest(`.o_dialog:has(${mergeButton}):has(${mergeLeads})`)))
            );
        }
        if (!leadAction || this.view || target.closest(".o_dialog")) {
            return false;
        }
        if (action === A.FORM_SAVE) {
            return true;
        }
        if (action !== A.CONNECTION_ACTION) {
            return false;
        }
        const item = target.closest(
            'span.o-dropdown-item.o_menu_item[role="menuitem"]:not([href], [data-action-id])'
        );
        if (!item) {
            return false;
        }
        if (item.classList.contains(STOCK_MERGE_CLASS)) {
            return (
                controller?.props?.type === "list" &&
                item.parentElement.matches(
                    ".o-dropdown--menu[role=menu]:not(.o-dropdown--menu-submenu)"
                )
            );
        }
        return item.querySelector(":scope > [data-icon]")?.dataset.icon === "archive";
    }

    gateDecision(action, target, event) {
        if (this.isDegraded() && this.isStockWriteControl(action, target)) {
            return { status: S.UNAVAILABLE, reason: "change_not_saved" };
        }
        if (!this.isCrmLeadAction() && action !== A.RECOVERY && action !== A.SAVED_STATE) {
            return this.getCapability(A.UNAVAILABLE_VIEW);
        }
        if (
            target.closest(PENDING_ARTICLE) &&
            ![A.PENDING_LEAD, A.PENDING_STAGE_MOVE, A.RECOVERY].includes(action)
        ) {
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
        const quickCreateInput =
            action === A.FORM_FIELD && field?.closest(".o_kanban_quick_create");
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
        if (action === A.LEAD && provided.checkLeadMembership) {
            return { deferActivation: true };
        }
        const saved = this.isSavedControl(action, target, provided);
        return this.getCapability(action, { ...provided, saved });
    }

    isMarkedControl(action, target) {
        if (target.dataset.crmOfflineAction !== action) {
            return (
                action === A.NOTE &&
                target.matches(".odoo-editor-editable") &&
                target.closest("[data-crm-offline-editor]")?.dataset.crmOfflineEditor === action
            );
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
            return facts.pendingMoveKey
                ? this.hasPendingPreviewMove(facts.pendingMoveKey)
                : this.pendingCreate(facts.placeholder);
        }
        if (action === A.TEAM) {
            return this.state.pipelines.some((pipeline) => pipeline.teamId === facts.teamId);
        }
        return facts.saved === true;
    }

    canOpenSavedPipelineView(viewType) {
        const action = this.action.currentController?.action;
        return (
            action?.xml_id === PIPELINE &&
            this.canUseSavedData() &&
            this.state.pipelines.some(
                (pipeline) => pipeline.actionId === action.id && pipeline.viewType === viewType
            )
        );
    }

    isUnavailableMenu(target) {
        const menuId = target.closest("[data-menu-xmlid]")?.dataset.menuXmlid;
        return Boolean(
            menuId && !["crm.crm_menu_root", "crm.menu_crm_opportunities"].includes(menuId)
        );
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
        const href = (
            target.matches("li.o_back_button") ? target.querySelector(":scope > a[href]") : target
        )?.getAttribute("href");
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

    get savedPageRefusal() {
        const refusal = this.transientRefusal;
        return refusal?.savedPage && refusal.text === this.state.reason ? refusal : null;
    }

    trackSavedPageRecovery(refusal) {
        const previous = this.loads.get("view");
        return () => {
            const load = this.loads.get("view");
            const current =
                refusal && load?.pipeline && load !== previous && this.isLoadCurrent(load);
            if (current && load !== this.presentedView) {
                load.savedPageRefusal = refusal;
            }
            this.clearMissingNavigationNotice(
                current && load === this.presentedView ? refusal : null
            );
        };
    }

    clearMissingNavigationNotice(savedPageRefusal) {
        if (this.state.navigationReason === getCrmOfflineReason("not_saved")) {
            this.state.navigationReason = "";
        }
        if (this.state.reason === getCrmOfflineReason("unsaved_page")) {
            this.state.reason = "";
        }
        if (savedPageRefusal && this.savedPageRefusal === savedPageRefusal) {
            this.transientRefusal = undefined;
            this.state.reason = "";
        }
    }

    clearTransientRefusal() {
        this.state.navigationReason = "";
        if (this.state.reason === this.transientRefusal?.text) {
            this.state.reason = "";
        }
        this.transientRefusal = undefined;
    }

    announceReason(text, navigation = false, savedPage = false) {
        this.state.navigationReason = navigation ? text : "";
        if (!navigation) {
            this.transientRefusal = { text, savedPage };
            this.state.reason = text;
        }
    }

    announce(reason, { navigation = false } = {}) {
        this.announceReason(getCrmOfflineReason(reason), navigation);
    }
}

registry.category("services").add("crm_offline", crmOfflineService);
