import { browser, location } from "@web/core/browser/browser";
import { router, startRouter } from "@web/core/browser/router";
import { makeContext } from "@web/core/context";
import { ConnectionLostError } from "@web/core/network/rpc";
import { getRPCDiskReference } from "@web/core/network/rpc_cache";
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
import { ORM } from "@web/core/orm_plugin";
import { getMediaQueryLists, SIZES } from "@web/core/ui/ui_utils";
import { user } from "@web/core/user";
import { loadViewData } from "@web/views/view_service";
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
        const { actionParams, resId, viewType } = route;
        const loaded = await offline.withBootVisit({ ...route, isCurrent }, async () => {
            if (!actionParams) {
                return loadState.call(action, state);
            }
            await action.doAction(actionParams.action_id, {
                additionalContext: actionParams.context, viewType, props: resId ? { resId } : undefined,
            });
            return true;
        });
        if (!route.isCurrent()) {
            throw new ConnectionLostError(PIPELINE_ACTION_URL);
        }
        return loaded;
    };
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

async function getDiskAction(url, scope, pipeline, readRouteRpc) {
    const state = router.urlToState(new URL(url));
    if (!state.action) {
        const viewType = await getDiskViewType(getFormAction(state), url, readRouteRpc);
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
                await getDiskViewType(action, candidate, readRouteRpc);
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
        const viewType = await getDiskViewType(action, url, readRouteRpc);
        if (viewType) {
            return { url, action, viewType, resId: state.resId, restoreAction: true };
        }
    }
}

async function getSavedPipelineAction(url, scope, pipeline, requests, readRouteRpc) {
    const { action: selector, resId } = router.urlToState(new URL(url));
    const [[actionURL, actionParams], [viewsURL, viewParams]] = requests;
    const action = await readRouteRpc(actionURL, actionParams, { cache: { type: "disk" } });
    if (!isExactPipelineAction(action, pipeline.actionId)) {
        return;
    }
    const exactViewRpc = (url, params, settings) =>
        url === viewsURL && JSON.stringify(params) === JSON.stringify(viewParams)
            ? readRouteRpc(url, params, settings)
            : null;
    const viewType = resId ? "form" : pipeline.viewType;
    if (!(await getDiskViewType(action, url, exactViewRpc, {
        pipelineView: viewType, additionalContext: actionParams.context,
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
    return { url, action, actionParams, resId, viewType };
}

function canRestoreAction(action) {
    return !action.embedded_action_ids?.length && !action.context?.active_id && !action.context?.active_ids;
}

async function getDiskViewType(action, url, readRouteRpc, { pipelineView, additionalContext } = {}) {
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
    const isSmall = getMediaQueryLists().slice(0, SIZES.SM + 1).some((media) => media.matches);
    const orm = Object.assign(Object.create(ORM.prototype), { rpc: readRouteRpc });
    const result = await loadViewData(orm, { context, resModel: action.res_model, views }, options, {
        isSmall,
        debug: Boolean(odoo.debug),
    }).catch((error) => {
        if (!(error instanceof ConnectionLostError)) {
            throw error;
        }
    });
    if (
        result?.models?.[action.res_model]?.fields &&
        result.views?.[type]?.arch &&
        (!options.loadIrFilters || result.views.search?.arch)
    ) {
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

async function checkCrmOfflineBoot({ owner, scope, registryHash, generation, resources, getCompanyIds, readRouteRpc }) {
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
    let saved = await resolveSavedRoute(store, latest, route, current.searchParams, options);
    let diskAction;
    try {
        if (saved === true) {
            diskAction = await getDiskAction(current, scope, latest, readRouteRpc);
            if (!diskAction && route[0] !== "crm.lead") {
                diskAction = await getSavedPipelineAction(new URL(current), scope, latest, requests, readRouteRpc);
            }
        } else if (saved && (saved === latest || (saved.actionId === latest.actionId &&
            saved.bootData?.length && await readRPCDiskEntries(saved.bootData, registryHash, readKey)))) {
            const target = getPipelineURL(current, scope, saved, true);
            diskAction = await getSavedPipelineAction(target, scope, saved, requests, readRouteRpc);
        }
        if (!diskAction) {
            saved = false;
            const target = getPipelineURL(current, scope, latest, false);
            diskAction = await getSavedPipelineAction(target, scope, latest, requests, readRouteRpc);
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
        redirectedEpoch = epoch;
    }
    if (diskAction.restoreAction) {
        browser.sessionStorage.setItem("current_action", JSON.stringify(diskAction.action));
        browser.sessionStorage.setItem("current_lang", user.lang);
    } else {
        browser.sessionStorage.removeItem("current_action");
    }
    browser.sessionStorage.removeItem("current_state");
    startRouter();
    const { action, actionParams, resId, viewType } = diskAction;
    if (action?.id) {
        savedBootRoute = {
            owner, companies, actionId: action.id, actionParams, resId, viewType, isCurrent,
            state: router.current, href: location.href,
        };
    }
    return true;
}

offlineBootChecks.add("crm", checkCrmOfflineBoot);
