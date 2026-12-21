import { browser } from "@web/core/browser/browser";
import { Domain } from "@web/core/domain";
import { _t } from "@web/core/l10n/translation";
import { SearchModel } from "@web/search/search_model";

import { computed, proxy } from "@odoo/owl";
import { CRM_OFFLINE_ACTIONS as A, CRM_OFFLINE_STATUS as S } from "@crm/offline/crm_offline_capabilities";

const PIPELINE = "crm.crm_lead_action_pipeline";
const PIPELINE_PATH = "/odoo/crm";
const SEARCH_ACTIONS = [
    "addAutoCompletionValues", "clearFilters", "clearQuery", "clearSections", "createNewFavorite",
    "createNewFilters", "createNewGroupBy", "deactivateGroup", "loadLazyParentFilter",
    "loadMoreOptions", "reload", "search", "shiftRelativeFilter", "spawnCustomFilterDialog",
    "splitAndAddDomain", "switchGroupBySort", "toggleCategoryValue", "toggleDateGroupBy",
    "toggleFilterValues", "toggleParentFilter", "toggleRelativeFilter", "toggleSearchItem",
];

export class CrmSearchModel extends SearchModel {

    switcherTeam = computed(() => this.state.switcherTeams.find((t) => t.id === this.state.switcherTeamId));

    /**
     * @override
     */
    setup() {
        super.setup(...arguments);
        this.state = proxy({
            switcherAvailable: false, // Whether or not there's enough teams in DB to display the switcher.
            switcherTeams: [], // Teams to display in the switcher.
            switcherTeamId: null, // Selected team id ("undefined" = "All Teams")
        });
        if (this._isPipeline()) {
            for (const name of SEARCH_ACTIONS) {
                const original = this[name];
                this[name] = (...args) => {
                    if (this._hasEndedScope()) {
                        return false;
                    }
                    if (this._isPipelineDegraded()) {
                        return this._refuseOfflineSearch(A.SEARCH);
                    }
                    return original.apply(this, args);
                };
            }
        }
    }

    get isTeamSwitcherEnabled() {
        return !this._isPipelineDegraded() && this.showTeamSwitcher && this.state.switcherAvailable;
    }

    _isPipeline() {
        return (
            this.env.config?.actionXmlId === PIPELINE &&
            ["kanban", "list"].includes(this.env.config.viewType)
        );
    }

    _isPipelineDegraded() {
        return this._isPipeline() && this.env.crmOffline?.isDegraded();
    }

    _refuseOfflineSearch(action) {
        const offline = this.env.crmOffline;
        offline.announce(offline.getCapability(action, { saved: false }).reason);
        return false;
    }

    /**
     * Whether or not the view would like to display the team switcher.
     */
    get showTeamSwitcher() {
        return !!this._actionContext.show_team_switcher;
    }

    async load(config) {
        this._actionContext = config.context;
        if (this._isPipelineDegraded()) {
            const savedConfig = await this._restorePipeline(config);
            if (savedConfig) {
                return super.load(savedConfig);
            }
        }
        await this._initSwitcher(config);
        if (this._isPipelineDegraded()) {
            config = (await this._restorePipeline(config)) ?? config;
        }
        await super.load(config);
    }

    _matchesPipeline(pipeline) {
        return pipeline?.path === PIPELINE_PATH && pipeline.actionId === this.env.config.actionId;
    }

    async getSavedPipelines() {
        if (!this._isPipelineDegraded()) {
            return [];
        }
        const offline = this.env.crmOffline;
        const generation = offline.generation;
        const pipelines = await offline.readSaved("listPipelines", []);
        return offline.canUseSavedData() && offline.isCurrent(generation) ?
            (pipelines ?? []).filter((pipeline) => this._matchesPipeline(pipeline)) : [];
    }

    getSavedPipeline() {
        const offline = this.env.crmOffline;
        const restored = this.state.savedPipeline;
        const recorded = this._recordedPipeline;
        if (!(restored || recorded) || !offline.canUseSavedData()) {
            return;
        }
        if (restored && offline.isCurrent(restored.generation)) {
            return restored.pipeline;
        }
        if (recorded && offline.isCurrent(recorded.generation)) {
            return recorded.pipeline;
        }
    }

    async _readRequestedPipeline(selection) {
        if (
            !this._matchesPipeline(selection) || selection.viewType !== this.env.config.viewType ||
            (selection.teamId !== false && (!Number.isSafeInteger(selection.teamId) || selection.teamId < 1))
        ) {
            return;
        }
        const pipeline = await this._readSavedPipeline(selection.teamId);
        if (pipeline?.search.key === selection.search?.key && pipeline?.savedAt === selection.savedAt) {
            return pipeline;
        }
    }

    async _restorePipeline(config) {
        const offline = this.env.crmOffline;
        const generation = offline.generation;
        const selection = config.state?.crmOfflinePipeline;
        let pipeline = selection
            ? await this._readRequestedPipeline(selection)
            : await offline.readSaved("getPipeline", [null]);
        const { viewType } = this.env.config;
        if (this._matchesPipeline(pipeline) && pipeline.viewType !== viewType) {
            pipeline = (await this._readSavedPipeline(pipeline.teamId)) ??
                (await this.getSavedPipelines()).find((saved) => saved.viewType === viewType);
        }
        if (!this._isPipelineDegraded() || this._actionContext !== config.context) {
            return;
        }
        this.state.savedPipeline =
            this._matchesPipeline(pipeline) && offline.canUseSavedData() && offline.isCurrent(generation)
                ? { generation, pipeline }
                : null;
        this._updateActionContext(this.getSavedPipeline()?.teamId);
        return {
            ...config,
            searchViewArch: config.searchViewArch || "<search/>",
            searchViewFields: config.searchViewFields || {},
            loadIrFilters: false,
            state: {},
        };
    }

    _savedSearchState() {
        const pipeline = this.getSavedPipeline();
        if (pipeline) {
            return JSON.parse(JSON.stringify(pipeline.searchState));
        }
        return {
            query: [], searchItems: {}, nextId: 1, nextGroupId: 1, nextGroupNumber: 1,
            searchPanelInfo: { loaded: true, shouldReload: false },
            teamSwitcherState: { available: false, teams: [], teamId: undefined },
        };
    }

    async recordPipelineRender({ extent, leadIds, orderBy, savedAt = Date.now() }, token) {
        const offline = this.env.crmOffline;
        if (!this._isPipeline() || !token?.network || !offline?.isLoadCurrent(token) ||
            !offline.canCapture()) {
            return;
        }
        const { actionId, viewType } = this.env.config;
        const team = this.switcherTeam();
        const teamId = team?.id ?? false;
        const searchState = this.exportState();
        searchState.teamSwitcherState = {
            available: searchState.teamSwitcherState.available,
            teams: team ? [team] : [],
            teamId,
        };
        const pipeline = JSON.parse(JSON.stringify({
            actionId, path: PIPELINE_PATH, viewType, teamId,
            search: this.getCurrentSearch(), searchState, domain: this.domain,
            groupBy: this.groupBy, orderBy: orderBy ?? this.orderBy, searchOrderBy: this.orderBy,
            orderByCount: this.orderByCount, extent, leadIds, savedAt,
        }));
        const { generation } = token;
        if (!(await offline.recordPipelineRender(pipeline, token)) || !offline.isCurrent(generation)) {
            return;
        }
        const recorded = this._recordedPipeline;
        if (recorded?.generation !== generation || recorded.pipeline.savedAt <= savedAt) {
            this._recordedPipeline = { generation, pipeline };
        }
    }

    /** @override */
    exportState() {
        const state = super.exportState();
        state.teamSwitcherState = {
            available: this.state.switcherAvailable,
            teams: this.state.switcherTeams,
            teamId: this.state.switcherTeamId,
        };
        return state;
    }

    _importState(state) {
        if (this._isPipelineDegraded()) {
            const pipeline = this.getSavedPipeline();
            state = this._savedSearchState();
            this.globalGroupBy = pipeline?.groupBy ?? [];
            this.globalOrderBy = pipeline?.searchOrderBy ?? [];
            this.orderByCount = pipeline?.orderByCount ?? false;
        }
        super._importState(state);
        if (state.teamSwitcherState) {
            this.state.switcherAvailable = state.teamSwitcherState.available;
            this.state.switcherTeams = state.teamSwitcherState.teams;
            this.state.switcherTeamId = state.teamSwitcherState.teamId;
        }
    }

    _reconciliateFavorites() {
        if (!this._isPipelineDegraded()) {
            super._reconciliateFavorites();
        }
    }

    _reloadSections() {
        if (!this._isPipelineDegraded()) {
            return super._reloadSections();
        }
    }

    _getContext() {
        const context = {
            ...super._getContext(),
            team_switcher_enabled: this._isPipelineDegraded()
                ? this.showTeamSwitcher && this.state.switcherAvailable
                : this.isTeamSwitcherEnabled,
        };
        if (!this.state.switcherTeamId) {
            return context;
        }
        return {
            ...context,
            default_team_id: this.state.switcherTeamId,
            default_team_ids: [this.state.switcherTeamId], // for stages
        };
    }

    _getDomain(params = {}) {
        const saved = this.getSavedPipeline();
        if (saved && params.withGlobal !== false && params.withSearchPanel !== false) {
            return params.raw ? new Domain(saved.domain) : saved.domain;
        }
        const domain = super._getDomain({ ...params, raw: true }); // Force raw to simplify
        const team = this.switcherTeam();
        if (!team) {
            return params.raw ? domain : domain.toList(this.domainEvalContext);
        }
        const switcherDomain = Domain.and([domain, new Domain(team.switcher_domain)]);
        return params.raw ? switcherDomain : switcherDomain.toList(this.domainEvalContext);
    }

    async _initSwitcher(config) {
        if (this._isPipelineDegraded() || !this.showTeamSwitcher || config.state?.teamSwitcherState) {
            return;
        }
        const offline = this._isPipeline() && this.env.crmOffline;
        const generation = offline?.generation;
        const isCurrent = () => this._actionContext === config.context &&
            (!offline || (!offline.isDegraded() && offline.generation === generation &&
                (!offline.owner || offline.ownerActive)));
        const request = this.orm
            .cache({
                type: "disk",
                update: "always",
                callback: (result, hasChanged) => {
                    if (hasChanged && isCurrent()) {
                        this.state.switcherAvailable = result.available;
                        this.state.switcherTeams = result.teams;
                        this._initSwitcherSelection(true);
                    }
                },
            })
            .call("crm.team", "get_team_switcher_data");
        let result;
        try {
            result = await request;
        } catch (error) {
            if (this._isPipelineDegraded()) {
                return;
            }
            throw error;
        }
        if (!isCurrent()) {
            return;
        }
        this.state.switcherAvailable = result.available;
        this.state.switcherTeams = result.teams;
        this._initSwitcherSelection();
    }

    _initSwitcherSelection(loaded=false) {
        if (this._isPipelineDegraded() || this._hasEndedScope()) {
            return;
        }
        let teamId = JSON.parse(browser.localStorage.getItem("crm.switcher_team_id"));
        const isValid = this.state.switcherTeams.find((t) => t.id === teamId);
        if (!isValid) {
            // Fallback on "All Teams"
            teamId = undefined;
        }
        if (teamId === this.state.switcherTeamId) {
            // Already the current one: nothing to update.
            // If already loaded, notify as switcherAvailable or switcherTeams have changed.
            if (loaded) {
                this._notify();
            }
            return;
        }
        // Update the selected team
        // If already loaded: notify to recompute the search context and domain.
        this._updateSwitcherSelection(teamId, loaded);
    }

    /**
     * Set the team as "default_team_id" in the action context.
     * Useful to get the team as default when creating "crm.lead" records via the "New" button
     * as the form is opened using the original action context, not the current search context.
     * Also updating the globalContext (= action context one-time copy when the search model is loaded)
     * to prevent stale data.
     */
    _updateActionContext(teamId) {
        for (const context of [this._actionContext, this.globalContext]) {
            if (!context) {
                continue;
            }
            if (teamId) {
                context.default_team_id = teamId;
            } else {
                delete context.default_team_id;
            }
        }
    }

    _updateSwitcherSelection(teamId, notify=true) {
        if (this._hasEndedScope()) {
            return false;
        }
        if (this._isPipelineDegraded()) {
            return this._selectSavedPipeline(A.TEAM, teamId);
        }
        this.state.switcherTeamId = teamId;
        this._updateActionContext(teamId);
        if (teamId) {
            browser.localStorage.setItem("crm.switcher_team_id", JSON.stringify(teamId));
        } else {
            browser.localStorage.removeItem("crm.switcher_team_id");
        }
        if (notify) {
            this._notify();
        }
    }

    _hasEndedScope() {
        const offline = this.env.crmOffline;
        return this._isPipeline() && offline?.owner && !offline.ownerActive;
    }

    _readSavedPipeline(teamId) {
        return this.env.crmOffline.readSaved("getPipeline", [{
            path: PIPELINE_PATH,
            viewType: this.env.config.viewType,
            teamId: teamId ?? false,
        }]);
    }

    async _selectSavedPipeline(action, teamId, search = null) {
        if (teamId != null && teamId !== false && (!Number.isSafeInteger(teamId) || teamId < 1)) {
            return this._refuseOfflineSearch(action);
        }
        const offline = this.env.crmOffline;
        const generation = offline.generation;
        const context = this._actionContext;
        const pipeline = await this._readSavedPipeline(teamId);
        if (context !== this._actionContext || !offline.isCurrent(generation) ||
            !offline.canUseSavedData()) {
            return false;
        }
        const saved = this._matchesPipeline(pipeline) && (!search || (
            search.path === pipeline.path && search.actionId === pipeline.actionId &&
            search.viewType === pipeline.viewType && search.search?.key === pipeline.search.key &&
            (search.savedAt === undefined || search.savedAt === pipeline.savedAt)
        ));
        const decision = offline.getCapability(action, { saved });
        if (decision.status !== S.SUPPORTED_READ) {
            offline.announce(decision.reason);
            return false;
        }
        this.state.savedPipeline = { generation, pipeline };
        this._importState(pipeline.searchState);
        this._updateActionContext(pipeline.teamId);
        await this._notify();
        return true;
    }

    applySearch(search) {
        if (this._hasEndedScope()) {
            return false;
        }
        if (this._isPipelineDegraded()) {
            return search ? this._selectSavedPipeline(A.SAVED_STATE, search.teamId, search) :
                this._refuseOfflineSearch(A.SAVED_STATE);
        }
        this.blockNotification = true;
        super.applySearch({ ...search, facets: search.facets.filter((f) => !f.isTeamFacet) });
        this.blockNotification = false;
        if (search.teamId !== this.state.switcherTeamId) {
            this._updateSwitcherSelection(search.teamId);
            return;
        }
        this._notify();
    }

    getCurrentSearch() {
        if (this._isPipelineDegraded() || this._hasEndedScope()) {
            return this.getSavedPipeline()?.search ?? { facets: [] };
        }
        const search = super.getCurrentSearch();
        const team = this.switcherTeam();
        if (!team) {
            return search;
        }
        return {
            ...search,
            facets: [
                ...search.facets,
                { type: "field", icon: "filter_alt", title: _t("Team"), values: [team.name], isTeamFacet: true },
            ],
            teamId: team.id,
        };
    }
};
