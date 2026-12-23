import { markRaw } from "@odoo/owl";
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
} from "@web/core/offline/offline_scope";
import { user } from "@web/core/user";
import {
    getFormAction,
    getWindowActionLoadOptions,
    getWindowActionViews,
    requestAction,
} from "@web/webclient/actions/action_plugin";
import { CRM_MENU_XML_ID } from "./crm_offline_capabilities";
import { isCrmPipelineAction, readSavedCrmPipelineAction } from "./crm_offline_helper";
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
    if (!route?.actionId || route.owner.epoch !== getOfflineBootEpoch()) {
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
        const { actionParams, resId, viewType, viewSelection } = route;
        const loaded = await offline.withBootVisit({ ...route, isCurrent }, async () => {
            if (!actionParams) {
                return loadState.call(action, state);
            }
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
                await action.doAction(actionParams.action_id, {
                    additionalContext: actionParams.context, viewType, props: resId ? { resId } : undefined,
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
        if (loaded && viewSelection && controller?.props.type === viewType &&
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
    let stopBrowserBack;
    const crmBootPipelineBack = (jsId) => {
        if (!form || jsId !== controller.jsId || action.currentController !== form ||
            !crm.state.bootOffline || !crm.isDegraded()) {
            return;
        }
        const returnURL = location.href;
        const isReturnCurrent = () => action.currentController === form && isScoped() && location.href === returnURL;
        const canReadBoard = () => isScoped() && (action.currentController === controller || isReturnCurrent());
        return returning ??= restoreMixedViewportBoard(crm, controller, form, route, searchModel, isReturnCurrent, canReadBoard)
            .finally(() => {
                returning = undefined;
                if (action.currentController !== form) {
                    stopBrowserBack?.();
                }
            });
    };
    await action.switchView("form", {
        ...props, resId: leadId, resIds: activeIds, readonly, crmBootPipelineBack,
    });
    const current = action.currentController;
    if (current?.props.crmBootPipelineBack === crmBootPipelineBack) {
        form = current;
        stopBrowserBack = bindMixedViewportBrowserBack(action, form, controller, boardState, href, crmBootPipelineBack);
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

function bindMixedViewportBrowserBack(action, form, board, boardState, href, back) {
    const loadState = action.loadState;
    const stop = () => {
        if (action.loadState === loadSavedBoard) {
            action.loadState = loadState;
        }
    };
    const loadSavedBoard = async (state = router.current) => {
        stop();
        const entry = state.actionStack?.at(-1);
        if (action.currentController === form && state === router.current && location.href === href &&
            !state.resId && entry?.action === boardState.action && entry.view_type === board.view.type) {
            const restoring = back(board.jsId);
            if (restoring) {
                await restoring;
                return true;
            }
        }
        return loadState.call(action, state);
    };
    action.loadState = loadSavedBoard;
    return stop;
}

export function getCrmOfflineBootNotice(owner) {
    return owner.epoch === redirectedEpoch ? getCrmOfflineReason("unsaved_page") : "";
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

async function getDiskAction(url, scope, pipeline, readRouteRpc, readRouteViews) {
    const state = router.urlToState(new URL(url));
    if (!state.action) {
        const viewType = await getDiskViewType(getFormAction(state), url, readRouteViews);
        return viewType ? { url, viewType } : undefined;
    }
    const candidates = [url];
    if (scope !== CRM_OFFLINE_SCOPE) {
        for (const alias of ["crm", `action-${pipeline.actionId}`, `action-${PIPELINE_XML_ID}`]) {
            const candidate = new URL(url);
            candidate.pathname = `${scope}/${alias}/${state.resId}`;
            if (candidate.pathname !== url.pathname) {
                candidates.push(candidate);
            }
        }
    }
    for (const candidate of candidates) {
        const { action: actionId } = router.urlToState(new URL(candidate));
        try {
            const action = await requestAction(actionId, {}, readRouteRpc);
            const viewType = isExactPipelineAction(action, pipeline.actionId) &&
                await getDiskViewType(action, candidate, readRouteViews);
            if (viewType) {
                return { url: candidate, action, resId: state.resId, viewType };
            }
        } catch (error) {
            if (!(error instanceof ConnectionLostError)) {
                throw error;
            }
        }
    }
    const action = await readSavedCrmPipelineAction(pipeline.actionId);
    if (isExactPipelineAction(action, pipeline.actionId) &&
        [action.path, action.id, action.xml_id].includes(state.action) && canRestoreAction(action)) {
        const viewType = await getDiskViewType(action, url, readRouteViews);
        if (viewType) {
            return { url, action, viewType, resId: state.resId, restoreAction: true };
        }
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
    const savedViewport = !resId && viewportViewIdentity(savedKey);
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
    if (!(await getDiskViewType(action, url, readRouteViews, {
        pipelineView: viewType, additionalContext: actionParams.context, readView,
    }))) {
        return;
    }
    if (scope !== CRM_OFFLINE_SCOPE && selector !== actionParams.action_id) {
        const alias = actionParams.action_id;
        url.pathname = `${scope}/${alias === "crm" ? alias : `action-${alias}`}${resId ? `/${resId}` : ""}`;
    }
    if (resId) {
        const context = makeContext([actionParams.context, action.context], user.context);
        const formAction = { ...action, context };
        if (canRestoreAction(formAction)) {
            return { url, action: formAction, resId, viewType, restoreAction: true };
        }
    }
    return { url, action, actionParams, resId, viewType, viewSelection };
}

function canRestoreAction(action) {
    return !action.embedded_action_ids?.length && !action.context?.active_id && !action.context?.active_ids;
}

async function getDiskViewType(action, url, readRouteViews, { pipelineView, additionalContext, readView } = {}) {
    if (action?.type !== "ir.actions.act_window" || action.res_model !== "crm.lead") {
        return false;
    }
    const views = getWindowActionViews(action);
    const context = makeContext([additionalContext, action.context], user.context);
    const options = { actionId: action.id, ...getWindowActionLoadOptions(action, views) };
    if (context.current_embedded_action_id) {
        options.embeddedActionId = context.current_embedded_action_id;
        options.embeddedParentResId = context.active_id;
    }
    const { resId, view_type } = router.urlToState(new URL(url));
    const type = pipelineView || (resId ? "form" : view_type);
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

async function verifyPipelineBoot(readiness, pipeline, companies, registryHash, readKey) {
    const { action, view, data } = readiness?.inputs ?? {};
    if (pipeline?.path !== PIPELINE_PATH || !pipeline.actionId ||
        !PIPELINE_VIEWS.includes(pipeline.viewType) || !action || !view || !data?.length ||
        JSON.stringify(data) !== JSON.stringify(pipeline.bootData)) {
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
    const result = await readRPCDiskEntries([...references, ...data], registryHash, readKey);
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
            diskAction = await getDiskAction(current, scope, latest, readRouteRpc, readRouteViews);
            if (!diskAction && route[0] !== "crm.lead") {
                diskAction = await getSavedPipelineAction(new URL(current), scope, latest, requests, readRouteRpc, readRouteViews);
            }
        } else if (saved && (saved === latest || (saved.actionId === latest.actionId &&
            saved.bootData?.length && await readRPCDiskEntries(saved.bootData, registryHash, readKey)))) {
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
    if (diskAction.restoreAction) {
        browser.sessionStorage.setItem("current_action", JSON.stringify(diskAction.action));
        browser.sessionStorage.setItem("current_lang", user.lang);
    } else {
        browser.sessionStorage.removeItem("current_action");
    }
    browser.sessionStorage.removeItem("current_state");
    startRouter();
    router.hideKeyFromUrl("globalState");
    const { action, actionParams, resId, viewType, viewSelection } = diskAction;
    if (action?.id) {
        savedBootRoute = {
            owner, companies, actionId: action.id, actionParams, resId, viewType, viewSelection, isCurrent,
            state: router.current, href: location.href,
        };
    }
    return true;
}

offlineBootChecks.add("crm", checkCrmOfflineBoot);
