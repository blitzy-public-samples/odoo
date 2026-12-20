import { browser } from "@web/core/browser/browser";
import { startRouter } from "@web/core/browser/router";
import {
    getCachedOfflineMenus,
    getOfflineBootEpoch,
    isOwnerActive,
} from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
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

function replaceWithPipeline(current, scope, pipeline) {
    const url = new URL(scope === CRM_SCOPE ? CRM_SCOPE : pipeline.path, current.origin);
    for (const key of BOOT_QUERY_KEYS) {
        if (current.searchParams.has(key)) {
            url.searchParams.set(key, current.searchParams.get(key));
        }
    }
    url.searchParams.set("view_type", pipeline.viewType);
    if (url.href !== current.href) {
        browser.history.replaceState(null, "", url);
        startRouter();
    }
}

async function checkCrmOfflineBoot({ owner, scope, registryHash, resources, getCompanyIds }) {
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
    if (owner?.epoch !== epoch) {
        return false;
    }
    const store = await openCrmOfflineStore({ owner, getCompanyIds });
    if (!(await store?.getReadiness({ registryHash, scope, resources }))) {
        return false;
    }
    const pipeline = await store.getPipeline();
    const saved = await isSavedRoute(store, pipeline, route, current.searchParams);
    const view = current.searchParams.get("view_type");
    if (saved && (route.length === 2 || view)) {
        return true;
    }
    if (
        pipeline?.path !== PIPELINE_PATH ||
        !PIPELINE_VIEWS.includes(pipeline.viewType) ||
        !(await isOwnerActive(owner))
    ) {
        return false;
    }
    replaceWithPipeline(current, scope, pipeline);
    if (!saved) {
        redirectedEpoch = epoch;
    }
    return true;
}

registry.category("offline_boot_checks").add("crm", checkCrmOfflineBoot);
