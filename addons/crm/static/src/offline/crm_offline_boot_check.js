import { browser } from "@web/core/browser/browser";
import { router, startRouter } from "@web/core/browser/router";
import { makeContext } from "@web/core/context";
import { ConnectionLostError } from "@web/core/network/rpc";
import {
    getCachedOfflineMenus,
    getOfflineBootEpoch,
    isOwnerActive,
} from "@web/core/offline/offline_scope";
import { ORM } from "@web/core/orm_plugin";
import { registry } from "@web/core/registry";
import { getMediaQueryLists, SIZES } from "@web/core/ui/ui_utils";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { loadViewData } from "@web/views/view_service";
import {
    getFormAction,
    getWindowActionLoadOptions,
    getWindowActionViews,
    requestAction,
} from "@web/webclient/actions/action_plugin";
import { getCrmOfflineReason } from "./crm_offline_reasons";
import { openCrmOfflineStore } from "./crm_offline_store";

const CRM_SCOPE = "/scoped_app/crm";
const PIPELINE_PATH = "/odoo/crm";
const PIPELINE_ACTION = "action-crm.crm_lead_action_pipeline";
const BOOT_QUERY_KEYS = ["db", "debug", "lang", "cache"];
const PIPELINE_VIEWS = ["kanban", "list"];
let redirectedEpoch;

export function getCrmOfflineBootNotice(owner) {
    return owner.epoch === redirectedEpoch ? getCrmOfflineReason("unsaved_page") : "";
}

async function isCrmRoute(scope, action) {
    if (
        scope === CRM_SCOPE ||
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
        (menu) => menu.actionID === actionId && menus[menu.appID]?.xmlid === "crm.crm_menu_root"
    );
}

async function isSavedRoute(store, pipeline, [action, record, ...tail], query) {
    const views = query.getAll("view_type");
    const view = views[0];
    const isPipeline =
        action === "crm" ||
        action === PIPELINE_ACTION ||
        (pipeline?.actionId && action === `action-${pipeline.actionId}`);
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
            Boolean(await store.getLead(id))
        );
    }
    if (!isPipeline || !pipeline) {
        return false;
    }
    return (
        !view ||
        view === pipeline.viewType ||
        (PIPELINE_VIEWS.includes(view) &&
            Boolean(
                await store.getPipeline({
                    path: pipeline.path,
                    viewType: view,
                    teamId: pipeline.teamId,
                })
            ))
    );
}

function getPipelineURL(current, scope, pipeline, saved) {
    const path = saved ? current.pathname : scope === CRM_SCOPE ? CRM_SCOPE : pipeline.path;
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
        return { url, action: getFormAction(state) };
    }
    if (!pipeline?.actionId) {
        return;
    }
    const candidates = [url];
    if (scope !== CRM_SCOPE) {
        for (const alias of ["crm", `action-${pipeline.actionId}`, PIPELINE_ACTION]) {
            const candidate = new URL(url);
            candidate.pathname = `${scope}/${alias}${state.resId ? `/${state.resId}` : ""}`;
            if (candidate.pathname !== url.pathname) {
                candidates.push(candidate);
            }
        }
    }
    for (const candidate of candidates) {
        const { action: actionId } = router.urlToState(new URL(candidate));
        try {
            const action = await requestAction(actionId, {}, readRouteRpc);
            if (action?.id === pipeline?.actionId) {
                return { url: candidate, action };
            }
        } catch (error) {
            if (!(error instanceof ConnectionLostError)) {
                throw error;
            }
        }
    }
}

async function hasDiskViews(action, url, readRouteRpc) {
    if (action?.type !== "ir.actions.act_window" || action.res_model !== "crm.lead") {
        return false;
    }
    const views = getWindowActionViews(action);
    const context = makeContext([action.context], user.context);
    const options = { actionId: action.id, ...getWindowActionLoadOptions(action, views) };
    if (context.current_embedded_action_id) {
        options.embeddedActionId = context.current_embedded_action_id;
        options.embeddedParentResId = context.active_id;
    }
    const { resId, view_type } = router.urlToState(new URL(url));
    let type = resId ? "form" : view_type;
    const isSmall = getMediaQueryLists().slice(0, SIZES.SM + 1).some((media) => media.matches);
    const mobile = action.mobile_view_mode;
    if (
        isSmall &&
        views.some(([, view]) => view === mobile) &&
        session.view_info[mobile]?.multi_record === session.view_info[type]?.multi_record
    ) {
        type = mobile;
    }
    const orm = Object.assign(Object.create(ORM.prototype), { rpc: readRouteRpc });
    const result = await loadViewData(orm, { context, resModel: action.res_model, views }, options, {
        isSmall,
        debug: Boolean(odoo.debug),
    });
    return Boolean(
        result?.models?.[action.res_model]?.fields &&
        result.views?.[type]?.arch &&
        (!options.loadIrFilters || result.views.search?.arch)
    );
}

async function checkCrmOfflineBoot({ owner, scope, registryHash, generation, resources, getCompanyIds, readRouteRpc }) {
    const epoch = getOfflineBootEpoch();
    const current = new URL(browser.location.href);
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
    redirectedEpoch = undefined;
    const store = await openCrmOfflineStore({ owner, getCompanyIds });
    if (!(await store?.getReadiness({ registryHash, scope, generation, resources }))) {
        return false;
    }
    const pipeline = await store.getPipeline();
    const saved = await isSavedRoute(store, pipeline, route, current.searchParams);
    const latest = !saved || (route.length !== 2 && !current.searchParams.get("view_type"));
    if (latest && (pipeline?.path !== PIPELINE_PATH || !PIPELINE_VIEWS.includes(pipeline.viewType))) {
        return false;
    }
    const target = latest ? getPipelineURL(current, scope, pipeline, saved) : current;
    const diskAction = await getDiskAction(target, scope, pipeline, readRouteRpc);
    try {
        if (!diskAction || !(await hasDiskViews(diskAction.action, diskAction.url, readRouteRpc)) ||
            !(await isOwnerActive(owner))) {
            return false;
        }
    } catch (error) {
        if (error instanceof ConnectionLostError) {
            return false;
        }
        throw error;
    }
    if (diskAction.url.href !== current.href) {
        browser.history.replaceState(null, "", diskAction.url);
        startRouter();
    }
    if (!saved) {
        redirectedEpoch = epoch;
    }
    browser.sessionStorage.removeItem("current_action");
    browser.sessionStorage.removeItem("current_state");
    return true;
}

registry.category("offline_boot_checks").add("crm", checkCrmOfflineBoot);
