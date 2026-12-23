import { Component, computed, effect as observe, markup, onWillDestroy, status, t, useProps } from "@odoo/owl";
import { makeContext } from "@web/core/context";
import { ConnectionLostError, rpcBus } from "@web/core/network/rpc";
import { readCachedRPC } from "@web/core/network/rpc_cache";
import { CRM_OFFLINE_SCOPE } from "@web/core/offline/offline_scope";
import { user } from "@web/core/user";
import { deepEqual } from "@web/core/utils/objects";
import { crmOfflineReasons, formatSavedPipelineLabel } from "./crm_offline_reasons";

const PIPELINE_XML_ID = "crm.crm_lead_action_pipeline";
const PIPELINE_PATHS = new Set(["/odoo/crm", CRM_OFFLINE_SCOPE]);
const VIEW_TYPES = new Set(["kanban", "list"]);
const INLINE_REASONS = new Set(["missing_history", "history_gap"]);
const ONLINE_REASONS = new Set(["held_read", "lead_unavailable"]);
const HELPER_REASONS = [
    "missing_pipeline",
    "missing_lead",
    ...INLINE_REASONS,
    "held_read",
    "unsaved_page",
    "lead_unavailable",
];

export function isCrmPipelineAction(action, id) {
    return action?.xml_id === PIPELINE_XML_ID && action.id === id && action.res_model === "crm.lead";
}

export async function readSavedCrmPipelineAction(actionId) {
    const context = makeContext([user.context]);
    delete context.params;
    for (const locator of ["crm", actionId, PIPELINE_XML_ID]) {
        const action = await readCachedRPC("/web/action/load", { action_id: locator, context });
        if (isCrmPipelineAction(action, actionId)) {
            return action;
        }
    }
}

export function matchesCrmPipelineReadState(pipeline, readState) {
    const { extent, viewType } = pipeline;
    const expected = readState.extent;
    if (!extent || extent.offset !== expected.offset || extent.limit !== expected.limit ||
        !["domain", "groupBy", "orderBy"].every((key) => deepEqual(pipeline[key], readState[key]))) {
        return false;
    }
    if (viewType !== "kanban" || !readState.groupBy.length) {
        return true;
    }
    const columnExtent = ({ value, loadedCount, offset, limit, folded }) => [value, loadedCount, offset, limit, folded];
    return Boolean(expected.columns && extent.columns &&
        deepEqual(extent.columns.map(columnExtent), expected.columns.map(columnExtent)));
}

export async function openSavedCrmPipeline(crm, saved, isCurrent, { heldToken, readState } = {}) {
    const canNavigate = () => isCurrent() && (crm.canUseSavedData() ||
        (heldToken && crm.canNavigateHeldPipeline(heldToken)));
    if (!canNavigate()) {
        return;
    }
    const { path, actionId, viewType, teamId, search, searchState, savedAt } = saved;
    const { action } = crm;
    const controller = action.currentController;
    const target = !controller?.virtual && isCrmPipelineAction(controller?.action, actionId)
        ? await action.currentAction
        : await readSavedCrmPipelineAction(actionId);
    if (!canNavigate()) {
        return;
    }
    if (!isCrmPipelineAction(target, actionId)) {
        return crm.announce("not_saved");
    }
    try {
        await crm.loadPipelineViews(target);
    } catch (error) {
        if (!(error instanceof ConnectionLostError)) {
            throw error;
        }
        if (canNavigate()) {
            crm.announce("not_saved");
        }
        return;
    }
    if (!canNavigate()) {
        return;
    }
    const crmOfflinePipeline = { path, actionId, viewType, teamId, search: { key: search.key }, savedAt, readState };
    const globalState = { searchModel: JSON.stringify(crm.isDegraded() ? { crmOfflinePipeline } : searchState) };
    return action.doAction({
        ...target,
        ...(target.help && { help: markup(target.help) }),
        mobile_view_mode: viewType,
        globalState: readState ? undefined : globalState,
    }, {
        clearBreadcrumbs: true, noEmptyTransition: true, viewType,
        ...(readState && { props: { globalState } }),
    });
}

function pipelineKey({ path, actionId, viewType, teamId, search, savedAt }) {
    return JSON.stringify([path, actionId, viewType, teamId, search.key, savedAt]);
}

function pipelineChoice(pipeline) {
    const { path, viewType, teamId, search, searchState } = pipeline;
    if (!PIPELINE_PATHS.has(path) || !VIEW_TYPES.has(viewType)) {
        return [];
    }
    const teamName = teamId === false
        ? undefined
        : searchState.teamSwitcherState?.teams.find(({ id }) => id === teamId)?.name ||
          search.facets.find(({ isTeamFacet }) => isTeamFacet)?.values[0];
    if (teamId !== false && !teamName) {
        return [];
    }
    return [{
        key: pipelineKey(pipeline),
        path,
        label: formatSavedPipelineLabel(viewType, teamName),
    }];
}

export function useCrmReadPresentation(crm) {
    let stopWatching;
    const stopPreviousWatch = () => {
        stopWatching?.();
        stopWatching = undefined;
    };
    onWillDestroy(stopPreviousWatch);
    return (read, token, { onRelease, onLateRead }) => {
        stopPreviousWatch();
        const { promise, resolve, reject } = Promise.withResolvers();
        let released = false;
        const release = () => {
            if (!released) {
                released = true;
                onRelease();
                resolve();
            }
        };
        const onResponse = ({ detail }) => {
            if (detail.error instanceof ConnectionLostError && !crm.offline.isKeyedRpc(detail)) {
                release();
            }
        };
        rpcBus.addEventListener("RPC:RESPONSE", onResponse);
        const stopState = observe(() => {
            if (crm.isDegraded() || crm.checkingPipelineScope || token.transportLoss !== crm.state.transportLoss) {
                release();
            }
        });
        const stop = () => {
            rpcBus.removeEventListener("RPC:RESPONSE", onResponse);
            stopState();
        };
        stopWatching = stop;
        void read.then(() => {
            if (released) {
                onLateRead?.();
            }
            resolve();
        }, (error) => {
            if (released) {
                throw error;
            }
            reject(error);
        });
        return promise.finally(() => {
            if (stopWatching === stop) {
                stopPreviousWatch();
            }
        });
    };
}

export class CrmOfflineHelper extends Component {
    static template = "crm.OfflineHelper";

    props = useProps({
        reason: t.or(HELPER_REASONS.map((reason) => t.literal(reason))).optional(),
        token: t.object(),
        onBack: t.function().optional(),
        held: t.boolean().optional(),
    });

    backLabel = crmOfflineReasons.back;
    savedChoices = computed(() => this.env.crmOffline.state.pipelines.flatMap(pipelineChoice));

    isCurrent(token) {
        const crm = this.env.crmOffline;
        return status(this) !== "destroyed" && token === this.props.token &&
            (this.props.held
                ? crm.canNavigateHeldPipeline(token)
                : crm?.isLoadCurrent(token) && (crm.isDegraded() || ONLINE_REASONS.has(this.props.reason)));
    }

    get message() {
        const { reason, token, held } = this.props;
        return reason && (this.isCurrent(token) || (held && reason === "held_read"))
            ? crmOfflineReasons[reason]
            : "";
    }

    canUseAlternatives(token) {
        return this.isCurrent(token) && (this.props.held || this.env.crmOffline.canUseSavedData());
    }

    get alternatives() {
        return this.message && !INLINE_REASONS.has(this.props.reason) &&
            this.canUseAlternatives(this.props.token) ? this.savedChoices() : [];
    }

    get canGoBack() {
        return this.props.onBack && this.isCurrent(this.props.token);
    }

    goBack() {
        if (this.canGoBack) {
            return this.props.onBack();
        }
    }

    async openAlternative(alternative) {
        const { crmOffline: crm, searchModel, config } = this.env;
        const { token } = this.props;
        if (!this.alternatives.includes(alternative)) {
            return;
        }
        const matches = (pipeline) => pipelineKey(pipeline) === alternative.key;
        const choice = crm.state.pipelines.find(matches);
        if (!choice) {
            return;
        }
        const sameView = choice.actionId === config?.actionId && choice.viewType === config.viewType &&
            searchModel?.getSavedPipelines;
        if (sameView && crm.isDegraded()) {
            return searchModel.applySearch(choice);
        }
        const saved = await crm.readSaved("getPipeline", [choice], token);
        if (!this.canUseAlternatives(token)) {
            return;
        }
        if (!saved || !matches(saved)) {
            crm.announce("not_saved");
            return;
        }
        if (sameView) {
            return searchModel.applySearch(crm.isDegraded() ? saved : { ...saved.search, teamId: saved.teamId });
        }
        return openSavedCrmPipeline(crm, saved, () => this.isCurrent(token), {
            heldToken: this.props.held ? token : undefined,
        });
    }
}
