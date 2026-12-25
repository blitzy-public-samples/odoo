import { markRaw, markup } from "@odoo/owl";
import { browser, location } from "@web/core/browser/browser";
import { router, startRouter } from "@web/core/browser/router";
import { makeContext } from "@web/core/context";
import { ConnectionLostError } from "@web/core/network/rpc";
import { getRPCDiskReference, setRPCDiskViewRead } from "@web/core/network/rpc_cache";
import {
    CRM_OFFLINE_SCOPE,
    getBoundOfflineOwner,
    getCachedOfflineMenus,
    getCachedOfflineRpc,
    getOfflineBootEpoch,
    getOfflineBootGeneration,
    getReadKey,
    isOwnerActive,
    offlineBootChecks,
    readRPCDiskEntries,
    registerLocalOwnerEnd,
} from "@web/core/offline/offline_scope";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { CRM_MENU_XML_ID } from "./crm_offline_capabilities";
import { isCrmPipelineAction } from "./crm_offline_helper";
import { getCrmOfflineReason } from "./crm_offline_reasons";
import { openCrmOfflineStore } from "./crm_offline_store";

const PIPELINE_PATH = "/odoo/crm";
export const PIPELINE_XML_ID = "crm.crm_lead_action_pipeline";
export const PIPELINE_ACTION_URL = "/web/action/load";
export const PIPELINE_VIEWS_URL = "/web/dataset/call_kw/crm.lead/get_views";
const BOOT_QUERY_KEYS = ["db", "debug", "lang", "cache"];
const PIPELINE_VIEWS = ["kanban", "list"];
const sameCompanies = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);
let redirectedEpoch;
let savedBootRoute;
const mixedViewportBoards = new WeakMap();
const ACTION_RECOVERY_OWNER = "crm.offline.action_recovery_owner";

function clearActionRecovery() {
    for (const key of ["current_action", "current_state", "current_lang"]) {
        browser.sessionStorage.removeItem(key);
    }
}

function readActionRecovery(key) {
    try {
        const value = JSON.parse(browser.sessionStorage.getItem(key));
        return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}

function isCrmRecoveryEntry({ action, model, path, res_model, xml_id }) {
    return model === "crm.lead" || res_model === "crm.lead" || action === "crm" || path === "crm" ||
        [action, xml_id].some((selector) => typeof selector === "string" && selector.startsWith("crm."));
}

function clearCrmActionRecovery() {
    const storage = browser.sessionStorage;
    const action = readActionRecovery("current_action");
    const state = readActionRecovery("current_state");
    const crmAction = action && isCrmRecoveryEntry(action);
    const isCrmState = (entry) => entry && (isCrmRecoveryEntry(entry) ||
        (crmAction && action.id && entry.action === action.id));
    const keepAction = action && !crmAction;
    const keepState = state && !isCrmState(state) &&
        (!state.actionStack || (Array.isArray(state.actionStack) && !state.actionStack.some(isCrmState)));
    if (!keepAction) {
        storage.removeItem("current_action");
    }
    if (!keepState) {
        storage.removeItem("current_state");
    }
    if (!keepAction && !keepState) {
        storage.removeItem("current_lang");
    }
}

export function fenceCrmActionRecovery() {
    const storage = browser.sessionStorage;
    const identity = JSON.stringify([session.db, user.userId]);
    const offlineIdentity = `offline:${identity}`;
    const previous = storage.getItem(ACTION_RECOVERY_OWNER);
    const offlineBoot = getOfflineBootEpoch() !== null;
    if (previous !== null && previous !== identity && previous !== offlineIdentity) {
        clearActionRecovery();
    } else if (offlineBoot || previous !== identity) {
        clearCrmActionRecovery();
    }
    storage.setItem(ACTION_RECOVERY_OWNER, offlineBoot ? offlineIdentity : identity);
    let ended = false;
    return {
        markOffline() {
            if (!ended && storage.getItem(ACTION_RECOVERY_OWNER) === identity) {
                storage.setItem(ACTION_RECOVERY_OWNER, offlineIdentity);
            }
        },
        stop: registerLocalOwnerEnd(() => {
            ended = true;
            clearActionRecovery();
            storage.removeItem(ACTION_RECOVERY_OWNER);
        }),
    };
}

export function pipelineBootRequests({ actionParams, viewParams }, actionId, companies) {
    const scoped = (context) => context?.uid === user.userId &&
        sameCompanies(context.allowed_company_ids, companies);
    return ["crm", PIPELINE_XML_ID, actionId].includes(actionParams?.action_id) &&
        scoped(actionParams?.context) && scoped(viewParams?.kwargs?.context) &&
        viewParams?.model === "crm.lead" && viewParams.method === "get_views" &&
        viewParams.kwargs?.options?.action_id === actionId &&
        [[PIPELINE_ACTION_URL, actionParams], [PIPELINE_VIEWS_URL, viewParams]];
}

export async function hasPipelineBootEntries(requests, { actionId, viewType }, registryHash, notBefore) {
    const [action, views] = await Promise.all(requests.map(([url, params]) =>
        getCachedOfflineRpc(url, params, registryHash, notBefore)
    ));
    return isExactPipelineAction(action, actionId) &&
        Boolean(views?.views?.[viewType]?.arch && views.views.search?.arch && views.models?.["crm.lead"]?.fields);
}

function isExactPipelineAction(action, actionId) {
    return isCrmPipelineAction(action, actionId) && action.path === "crm" &&
        action.type === "ir.actions.act_window";
}

export function bindCrmOfflineBootRoute(action, offline) {
    const route = savedBootRoute;
    savedBootRoute = undefined;
    if (!route || route.owner.epoch !== getOfflineBootEpoch()) {
        return;
    }
    const loadState = action.loadState;
    action.loadState = async (state = router.current) => {
        action.loadState = loadState;
        const isBootRoute = () => state === route.state && state === router.current && route.href === location.href;
        if (!isBootRoute()) {
            return loadState.call(action, state);
        }
        const isCurrent = () => isBootRoute() && route.isCurrent();
        if (!isCurrent() || !(await isOwnerActive(route.owner)) || !isCurrent()) {
            throw new ConnectionLostError(PIPELINE_ACTION_URL);
        }
        const { description, additionalContext, resId, viewType, viewSelection } = route;
        const loaded = await offline.withBootVisit({ ...route, isCurrent }, async () => {
            const stop = viewSelection && setRPCDiskViewRead(async (key, read) => {
                if (key !== viewSelection.requested) {
                    return read(key);
                }
                const result = route.isCurrent() && await read(viewSelection.saved);
                if (!result || !(await isOwnerActive(route.owner)) || !route.isCurrent()) {
                    throw new ConnectionLostError(PIPELINE_VIEWS_URL);
                }
                return result;
            });
            try {
                await action.doAction({
                    ...description,
                    ...(description.help && { help: markup(description.help) }),
                }, {
                    additionalContext, clearBreadcrumbs: true, viewType,
                    props: resId ? { resId } : undefined,
                });
                return true;
            } finally {
                stop?.();
            }
        });
        if (!route.isCurrent()) {
            throw new ConnectionLostError(PIPELINE_ACTION_URL);
        }
        const controller = action.currentController;
        if (loaded && viewSelection && PIPELINE_VIEWS.includes(viewType) && controller?.props.type === viewType &&
            isExactPipelineAction(controller.action, route.actionId)) {
            mixedViewportBoards.set(controller, route);
        }
        return loaded;
    };
}

export function openCrmBootPipelineLead(crm, leadId, { activeIds, newWindow, readonly } = {}) {
    const controller = crm.action.currentController;
    const route = mixedViewportBoards.get(controller);
    if (route && crm.state.bootOffline && !newWindow) {
        return openSavedBootLead(crm, controller, route, leadId, activeIds, readonly);
    }
}

async function openSavedBootLead(crm, controller, route, leadId, activeIds, readonly) {
    const { action } = crm;
    const generation = crm.generation;
    const scope = crm.savedPipelineScope();
    const isScoped = () => crm.state.bootOffline && crm.owner?.epoch === route.owner.epoch &&
        route.isCurrent() && crm.isCurrent(generation) && crm.savedPipelineScope() === scope && crm.canUseSavedData();
    const isCurrent = () => action.currentController === controller && isScoped() && !crm.isLeadRevoked(leadId);
    if (!isCurrent()) {
        return;
    }
    const snapshot = await crm.readSaved("getLead", [leadId]);
    if (!isCurrent()) {
        return;
    }
    if (!snapshot?.data.records.some(({ id }) => id === leadId)) {
        return crm.announce("missing_lead");
    }
    const props = await readMixedViewportProps(crm, controller, route, "form", isCurrent);
    if (!props || !isCurrent()) {
        return;
    }
    const { href } = location;
    const boardState = controller.state;
    const searchModel = controller.getGlobalState()?.searchModel;
    let form;
    let returning;
    const crmBootPipelineBack = (jsId, state) => {
        if (!form || jsId !== controller.jsId || action.currentController !== form ||
            !crm.state.bootOffline || !crm.isDegraded()) {
            return;
        }
        const returnURL = location.href;
        const entry = state?.actionStack?.at(-1);
        if (state && (state !== router.current || returnURL !== href || state.resId ||
            entry?.action !== boardState.action || entry.view_type !== controller.view.type)) {
            return;
        }
        const isReturnCurrent = () => action.currentController === form && isScoped() && location.href === returnURL;
        const canReadBoard = () => isScoped() && (action.currentController === controller || isReturnCurrent());
        return returning ??= restoreMixedViewportBoard(crm, controller, form, route, searchModel, isReturnCurrent, canReadBoard)
            .finally(() => { returning = undefined; });
    };
    await action.switchView("form", {
        ...props, resId: leadId, resIds: activeIds, readonly, crmBootPipelineBack,
    });
    const current = action.currentController;
    if (current?.props.crmBootPipelineBack === crmBootPipelineBack) {
        form = current;
    }
}

async function readMixedViewportProps(crm, controller, route, type, isCurrent) {
    if (!isCurrent()) {
        return;
    }
    const { requested, saved } = route.viewSelection;
    const stop = setRPCDiskViewRead((key, read) => {
        if (key === requested || key === saved) {
            return read(saved);
        }
        throw new ConnectionLostError(PIPELINE_VIEWS_URL);
    });
    let loading;
    try {
        loading = crm.loadPipelineViews(controller.action);
    } finally {
        stop();
    }
    const result = await loading.catch((error) => {
        if (!(error instanceof ConnectionLostError)) {
            throw error;
        }
    });
    if (!(isCurrent() && await isOwnerActive(route.owner) && isCurrent())) {
        return;
    }
    const { [type]: view, search } = result?.views ?? {};
    if (!result?.fields || !view?.arch || !search?.arch) {
        crm.announce("held_read");
        return;
    }
    const fields = markRaw(result.fields);
    return {
        viewId: view.id, crmPreloadedViewId: view.id, arch: view.arch,
        fields, relatedModels: markRaw(result.relatedModels), actionMenus: view.actionMenus ?? {},
        searchViewId: search.id, searchViewArch: search.arch, searchViewFields: fields,
        irFilters: search.irFilters ?? [],
    };
}

async function restoreMixedViewportBoard(crm, board, form, route, searchModel, isCurrent, canReadBoard) {
    const props = await readMixedViewportProps(crm, board, route, route.viewType, isCurrent);
    if (!props || !isCurrent()) {
        return;
    }
    props.crmSavedBoardRead = canReadBoard;
    const previousProps = board.props;
    const getFormState = form.getGlobalState;
    board.props = { ...previousProps, ...props };
    form.getGlobalState = () => ({ ...getFormState(), searchModel });
    try {
        await crm.offline.withBootVisit({ ...route, isCurrent }, () => crm.action.restore(board.jsId));
    } finally {
        form.getGlobalState = getFormState;
        if (board.props.fields === props.fields) {
            const restoredProps = { ...board.props };
            for (const key of Object.keys(props)) {
                delete restoredProps[key];
                if (Object.hasOwn(previousProps, key)) {
                    restoredProps[key] = previousProps[key];
                }
            }
            board.props = restoredProps;
        }
    }
}

export function getCrmOfflineBootNotice(owner) {
    return owner.epoch === redirectedEpoch ? getCrmOfflineReason("unsaved_page") : "";
}

export function clearCrmOfflineBootNotice(crm) {
    if (redirectedEpoch && crm.owner?.epoch === redirectedEpoch) {
        if (crm.state.reason === getCrmOfflineReason("unsaved_page")) {
            crm.state.reason = "";
        }
        redirectedEpoch = undefined;
    }
}

async function isCrmRoute(scope, action) {
    if (
        scope === CRM_OFFLINE_SCOPE ||
        action === "crm" ||
        action === "crm.lead" ||
        action.startsWith("action-crm.")
    ) {
        return true;
    }
    if (!/^action-\d+$/.test(action)) {
        return false;
    }
    const menus = await getCachedOfflineMenus();
    const actionId = Number(action.slice(7));
    return Object.values(menus ?? {}).some(
        (menu) => menu.actionID === actionId && menus[menu.appID]?.xmlid === CRM_MENU_XML_ID
    );
}

async function resolveSavedRoute(store, pipeline, [action, record, ...tail], query, options) {
    const views = query.getAll("view_type");
    const view = views[0];
    const isPipeline = ["crm", `action-${PIPELINE_XML_ID}`, `action-${pipeline.actionId}`].includes(action);
    if (
        tail.length ||
        views.length > 1 ||
        [...query.keys()].some((key) => key !== "view_type" && !BOOT_QUERY_KEYS.includes(key))
    ) {
        return false;
    }
    if (record !== undefined) {
        const id = Number(record);
        return (
            (isPipeline || action === "crm.lead") &&
            (!view || view === "form") &&
            /^[1-9]\d*$/.test(record) &&
            Number.isSafeInteger(id) &&
            Boolean(await store.getLead(id, options))
        );
    }
    if (isPipeline && pipeline && (!view || PIPELINE_VIEWS.includes(view))) {
        return !view || view === pipeline.viewType
            ? pipeline
            : store.getPipeline({ path: pipeline.path, viewType: view, teamId: pipeline.teamId }, options);
    }
}

function getPipelineURL(current, scope, pipeline, saved) {
    const path = saved ? current.pathname : scope === CRM_OFFLINE_SCOPE ? scope : pipeline.path;
    const url = new URL(path, current.origin);
    for (const key of BOOT_QUERY_KEYS) {
        if (current.searchParams.has(key)) {
            url.searchParams.set(key, current.searchParams.get(key));
        }
    }
    url.searchParams.set("view_type", pipeline.viewType);
    return url;
}

async function getDirectLeadAction(url, readRouteViews) {
    const { resId, view_id } = router.urlToState(new URL(url));
    const action = {
        res_model: "crm.lead",
        res_id: resId,
        type: "ir.actions.act_window",
        views: [[view_id || false, "form"]],
    };
    const viewType = await getDiskViewType(action, "form", readRouteViews);
    if (viewType) {
        return { url, action, resId, viewType };
    }
}

function viewportViewIdentity(key) {
    const request = JSON.parse(key);
    const { options } = request.params.kwargs;
    const mobile = options.mobile === true;
    if (mobile || !Object.hasOwn(options, "mobile")) {
        delete options.mobile;
        return { key: JSON.stringify(request), mobile };
    }
}

async function getSavedPipelineAction(url, scope, pipeline, requests, readRouteRpc, readRouteViews) {
    const { action: selector, resId } = router.urlToState(new URL(url));
    const [[actionURL, actionParams], [viewsURL, viewParams]] = requests;
    const action = await readRouteRpc(actionURL, actionParams, { cache: { type: "disk" } });
    if (!isExactPipelineAction(action, pipeline.actionId)) {
        return;
    }
    const { key: savedKey } = getRPCDiskReference(viewsURL, viewParams);
    const savedViewport = viewportViewIdentity(savedKey);
    let viewSelection;
    const readView = async (key, read) => {
        if (key === savedKey) {
            return read(key);
        }
        const viewport = savedViewport && viewportViewIdentity(key);
        if (!viewport || viewport.mobile === savedViewport.mobile || viewport.key !== savedViewport.key) {
            throw new ConnectionLostError(viewsURL);
        }
        try {
            return await read(key);
        } catch (error) {
            if (!(error instanceof ConnectionLostError)) {
                throw error;
            }
        }
        const result = await read(savedKey);
        viewSelection = { requested: key, saved: savedKey };
        return result;
    };
    const viewType = resId ? "form" : pipeline.viewType;
    const additionalContext = actionParams.context;
    if (!(await getDiskViewType(action, viewType, readRouteViews, { additionalContext, readView }))) {
        return;
    }
    if (scope !== CRM_OFFLINE_SCOPE && !resId && selector !== actionParams.action_id) {
        const alias = actionParams.action_id;
        url.pathname = `${scope}/${alias === "crm" ? alias : `action-${alias}`}`;
    }
    return { url, action, additionalContext, resId, viewType, viewSelection };
}

async function getDiskViewType(action, type, readRouteViews, { additionalContext, readView } = {}) {
    const isPipeline = Boolean(action.id);
    const views = isPipeline ? [...action.views, [action.search_view_id?.[0] || false, "search"]] : action.views;
    const context = makeContext([additionalContext, action.context], user.context);
    const options = {
        actionId: action.id,
        loadActionMenus: action.target !== "new",
        loadIrFilters: isPipeline,
    };
    if (context.current_embedded_action_id) {
        options.embeddedActionId = context.current_embedded_action_id;
        options.embeddedParentResId = context.active_id;
    }
    const stop = readView && setRPCDiskViewRead(readView);
    let loading;
    try {
        loading = readRouteViews({ context, resModel: action.res_model, views }, options);
    } finally {
        stop?.();
    }
    const result = await loading.catch((error) => {
        if (!(error instanceof ConnectionLostError)) {
            throw error;
        }
    });
    if (result?.fields && result.views?.[type]?.arch && (!options.loadIrFilters || result.views.search?.arch)) {
        return type;
    }
}

function hasScopedPipelineData(pipeline, companies) {
    return pipeline.bootData?.length && pipeline.bootData.every(({ table, key }) => {
        const { url, params } = JSON.parse(key);
        const context = params.kwargs?.context;
        return ["web_read_group", "web_search_read"].includes(table) &&
            params.model === "crm.lead" && params.method === table && url === `/web/dataset/call_kw/crm.lead/${table}` &&
            context?.uid === user.userId && sameCompanies(context.allowed_company_ids, companies);
    });
}

async function verifyPipelineBoot(readiness, pipeline, companies, registryHash, readKey) {
    const { action, view, data } = readiness?.inputs ?? {};
    if (pipeline?.path !== PIPELINE_PATH || !pipeline.actionId ||
        !PIPELINE_VIEWS.includes(pipeline.viewType) || !action || !view || !data?.length ||
        !hasScopedPipelineData(pipeline, companies)) {
        return;
    }
    const requests = pipelineBootRequests({
        actionParams: readiness.actionParams ?? JSON.parse(action.key).params,
        viewParams: readiness.viewParams ?? JSON.parse(view.key).params,
    }, pipeline.actionId, companies);
    const references = [action, view];
    if (!requests || !requests.every(([url, params], i) => {
        const { table, key } = getRPCDiskReference(url, params);
        return references[i].table === table && references[i].key === key;
    })) {
        return;
    }
    // Pagination can commit a newer bookmark before its shell proof is republished.
    const result = await readRPCDiskEntries([...references, ...pipeline.bootData], registryHash, readKey);
    if (isExactPipelineAction(result?.[0], pipeline.actionId) && result[1]?.views?.[pipeline.viewType]?.arch) {
        return requests;
    }
}

async function checkCrmOfflineBoot({ owner, scope, registryHash, generation, resources, getCompanyIds, readRouteRpc, readRouteViews, deferRouteCheck }) {
    savedBootRoute = undefined;
    redirectedEpoch = undefined;
    const epoch = getOfflineBootEpoch();
    const current = new URL(location.href);
    if (
        epoch === null ||
        (!current.pathname.startsWith(`${scope}/`) && current.pathname !== scope)
    ) {
        return true;
    }
    const route = current.pathname.split("/").filter(Boolean).slice(1);
    if (!(await isCrmRoute(scope, route[0] ?? ""))) {
        return true;
    }
    if (owner?.epoch !== epoch || !readRouteRpc) {
        return false;
    }
    const companies = [...(getCompanyIds() ?? [])];
    const isCurrent = () => getBoundOfflineOwner()?.epoch === epoch &&
        getOfflineBootEpoch() === epoch && getOfflineBootGeneration() === generation &&
        sameCompanies(getCompanyIds(), companies) && sameCompanies(user.context.allowed_company_ids, companies);
    const store = await openCrmOfflineStore({ owner, getCompanyIds });
    const options = { isCurrent };
    const readiness = await store?.getReadiness({ registryHash, scope, generation, resources }, options);
    const latest = readiness && await store.getPipeline(null, options);
    const readKey = latest && await getReadKey();
    const requests = await verifyPipelineBoot(readiness, latest, companies, registryHash, readKey);
    if (!requests || !isCurrent()) {
        return false;
    }
    const openRoute = (readViews) => openSavedCrmRoute({
        owner, scope, route, current, store, latest, options, requests, registryHash, readKey, companies,
        readRouteRpc, readRouteViews: readViews,
    });
    if (deferRouteCheck) {
        deferRouteCheck(async ({ services, crmOffline }, isMountCurrent) => {
            const readViews = (...args) => {
                if (!isMountCurrent() || !isCurrent()) {
                    throw new ConnectionLostError(PIPELINE_VIEWS_URL);
                }
                return services.view.loadViews(...args);
            };
            if (!(await openRoute(readViews)) || !isMountCurrent()) {
                return false;
            }
            bindCrmOfflineBootRoute(services.action, crmOffline.offline);
            const notice = getCrmOfflineBootNotice(owner);
            if (notice) {
                crmOffline.state.reason = notice;
            }
            return true;
        });
        return true;
    }
    return openRoute(readRouteViews);
}

async function openSavedCrmRoute({ owner, scope, route, current, store, latest, options, requests, registryHash, readKey, companies, readRouteRpc, readRouteViews }) {
    const { isCurrent } = options;
    if (!isCurrent() || current.href !== location.href) {
        return false;
    }
    let saved = await resolveSavedRoute(store, latest, route, current.searchParams, options);
    let diskAction;
    try {
        if (saved === true) {
            if (route[0] === "crm.lead") {
                diskAction = await getDirectLeadAction(current, readRouteViews);
            }
            diskAction ??= await getSavedPipelineAction(new URL(current), scope, latest, requests, readRouteRpc, readRouteViews);
        } else if (saved && (saved === latest || (saved.actionId === latest.actionId &&
            hasScopedPipelineData(saved, companies) && await readRPCDiskEntries(saved.bootData, registryHash, readKey)))) {
            const target = getPipelineURL(current, scope, saved, true);
            diskAction = await getSavedPipelineAction(target, scope, saved, requests, readRouteRpc, readRouteViews);
        }
        if (!diskAction) {
            saved = false;
            const target = getPipelineURL(current, scope, latest, false);
            diskAction = await getSavedPipelineAction(target, scope, latest, requests, readRouteRpc, readRouteViews);
        }
    } catch (error) {
        if (error instanceof ConnectionLostError) {
            return false;
        }
        throw error;
    }
    if (!diskAction || !(await isOwnerActive(owner)) || !isCurrent() || current.href !== location.href) {
        return false;
    }
    if (diskAction.url.href !== current.href) {
        browser.history.replaceState(null, "", diskAction.url);
    }
    if (!saved) {
        redirectedEpoch = owner.epoch;
    }
    clearCrmActionRecovery();
    startRouter();
    router.hideKeyFromUrl("globalState");
    const { action: description, additionalContext, resId, viewType, viewSelection } = diskAction;
    savedBootRoute = {
        owner, companies, actionId: description.id, description, additionalContext, resId, viewType, viewSelection,
        isCurrent, state: router.current, href: location.href,
    };
    return true;
}

offlineBootChecks.add("crm", checkCrmOfflineBoot);
