import { Component, computed, status, t, useProps } from "@odoo/owl";
import { crmOfflineReasons, formatSavedPipelineLabel } from "./crm_offline_reasons";

const PIPELINE_PATHS = new Set(["/odoo/crm", "/scoped_app/crm"]);
const VIEW_TYPES = new Set(["kanban", "list"]);
const INLINE_REASONS = new Set(["missing_history", "history_gap"]);
const HELPER_REASONS = [
    "missing_pipeline",
    "missing_lead",
    ...INLINE_REASONS,
    "held_read",
    "unsaved_page",
    "lead_unavailable",
];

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

export class CrmOfflineHelper extends Component {
    static template = "crm.OfflineHelper";

    props = useProps({
        reason: t.or(HELPER_REASONS.map((reason) => t.literal(reason))).optional(),
        token: t.object(),
        onBack: t.function().optional(),
    });

    backLabel = crmOfflineReasons.back;
    savedChoices = computed(() => this.env.crmOffline.state.pipelines.flatMap(pipelineChoice));

    isCurrent(token) {
        const crm = this.env.crmOffline;
        return (
            status(this) !== "destroyed" &&
            token === this.props.token &&
            crm?.isDegraded() &&
            crm.isLoadCurrent(token)
        );
    }

    get message() {
        const { reason, token } = this.props;
        return reason && this.isCurrent(token) ? crmOfflineReasons[reason] : "";
    }

    get alternatives() {
        return this.message &&
            !INLINE_REASONS.has(this.props.reason) &&
            this.env.crmOffline.canUseSavedData()
            ? this.savedChoices()
            : [];
    }

    goBack() {
        if (this.message) {
            return this.props.onBack?.();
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
        const sameAction = choice.actionId === config?.actionId;
        const sameView =
            sameAction && choice.viewType === config.viewType && searchModel?.getSavedPipelines;
        const saved = sameView
            ? (await searchModel.getSavedPipelines()).find(matches)
            : await crm.readSaved("getPipeline", [choice], token);
        if (!this.isCurrent(token) || !crm.canUseSavedData()) {
            return;
        }
        if (!saved || !matches(saved)) {
            crm.announce("not_saved");
            return;
        }
        if (sameView) {
            return searchModel.applySearch(saved);
        }
        return this.openSavedView(saved, token, sameAction);
    }

    async openSavedView({ path, actionId, viewType, teamId, search, savedAt }, token, sameAction) {
        const { crmOffline: crm } = this.env;
        const { action } = crm;
        let target;
        try {
            target = sameAction ? await action.currentAction : await action.loadAction(actionId);
        } catch (error) {
            if (
                error.url !== "/web/action/load" &&
                error.exceptionName !== "odoo.addons.web.controllers.action.MissingActionError"
            ) {
                throw error;
            }
        }
        if (!this.isCurrent(token) || !crm.canUseSavedData()) {
            return;
        }
        if (target?.id !== actionId || target.res_model !== "crm.lead") {
            crm.announce("not_saved");
            return;
        }
        const crmOfflinePipeline = { path, actionId, viewType, teamId, search: { key: search.key }, savedAt };
        return action.doAction(
            {
                ...target,
                mobile_view_mode: viewType,
                globalState: { searchModel: JSON.stringify({ crmOfflinePipeline }) },
            },
            { clearBreadcrumbs: true, viewType }
        );
    }
}
