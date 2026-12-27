import { browser } from "@web/core/browser/browser";
import { Domain } from "@web/core/domain";
import { _t } from "@web/core/l10n/translation";
import { ConnectionLostError } from "@web/core/network/rpc";
import {
    captureOfflineMenuScope,
    getActiveOwner,
    getBoundOfflineOwner,
    withBoundOfflineOwner,
} from "@web/core/offline/offline_scope";
import { deepEqual } from "@web/core/utils/objects";
import { SearchModel } from "@web/search/search_model";

import { computed, proxy, signal, untrack, useListener, useScope } from "@odoo/owl";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
} from "@crm/offline/crm_offline_capabilities";
import {
    isCrmPipelineReadDenied,
    matchesCrmPipelineReadState,
} from "@crm/offline/crm_offline_helper";

const PIPELINE = "crm.crm_lead_action_pipeline";
const PIPELINE_PATH = "/odoo/crm";
const TEAM_SELECTION = "crm.switcher_team_id";

function accessTeamStorage(work) {
    try {
        return work(browser.localStorage);
    } catch {
        return null;
    }
}

function hasCrmTeamPreference() {
    return accessTeamStorage((storage) => TEAM_SELECTION in storage);
}

export function isCrmTeamPreferenceChange({ key }) {
    return key === TEAM_SELECTION || key === null;
}

async function readCrmTeamPreference(current, teams, scope = captureOfflineMenuScope()) {
    const [captured] = await Promise.all([scope, teams]);
    if (captured && current()) {
        return captured.run(
            captured.active,
            () => current() && accessTeamStorage((storage) => storage.getItem(TEAM_SELECTION))
        );
    }
}

export function startCrmTeamPreference(isCurrent) {
    if (!isCurrent() || !hasCrmTeamPreference()) {
        return;
    }
    const scope = captureOfflineMenuScope().catch(() => null);
    return (isLoadCurrent, teams) =>
        readCrmTeamPreference(() => isCurrent() && isLoadCurrent(), teams, scope);
}

export function clearCrmTeamSelection() {
    accessTeamStorage((storage) => {
        storage.removeItem(TEAM_SELECTION);
        storage.removeItem("crm.switcher_team_owner");
    });
}

async function saveLegacyTeam(teamId, current) {
    const owner = getBoundOfflineOwner() ?? (await getActiveOwner());
    return withBoundOfflineOwner(
        owner,
        () =>
            current() &&
            accessTeamStorage((storage) =>
                teamId
                    ? storage.setItem(TEAM_SELECTION, JSON.stringify(teamId))
                    : storage.removeItem(TEAM_SELECTION)
            )
    );
}

const SEARCH_ACTIONS = [
    "addAutoCompletionValues",
    "clearFilters",
    "clearQuery",
    "clearSections",
    "createNewFavorite",
    "createNewFilters",
    "createNewGroupBy",
    "deactivateGroup",
    "loadLazyParentFilter",
    "loadMoreOptions",
    "reload",
    "search",
    "shiftRelativeFilter",
    "spawnCustomFilterDialog",
    "splitAndAddDomain",
    "switchGroupBySort",
    "toggleCategoryValue",
    "toggleDateGroupBy",
    "toggleFilterValues",
    "toggleParentFilter",
    "toggleRelativeFilter",
    "toggleSearchItem",
];

export class CrmSearchModel extends SearchModel {

    switcherTeam = computed(() => this.state.switcherTeams.find((t) => t.id === this.state.switcherTeamId));
    restoredSwitcher = signal(null);
    crmReadTeamContextEnabled = computed(
        () =>
            this.state.switcherAvailable &&
            (this._isPipelineDegraded() || this._canUseLegacySwitcher())
    );

    /**
     * @override
     */
    setup() {
        super.setup(...arguments);
        this.switcherScope = useScope();
        this.state = proxy({
            switcherAvailable: false, // Whether or not there's enough teams in DB to display the switcher.
            switcherTeams: [], // Teams to display in the switcher.
            switcherTeamId: null, // Selected team id ("undefined" = "All Teams")
        });
        if (this._isPipeline()) {
            useListener(
                this.env.bus,
                "CRM_OFFLINE:REVALIDATED",
                () => void this._refreshRestoredSwitcher()
            );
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
        return (
            !this.restoredSwitcher() &&
            this._canUseLegacySwitcher() &&
            this.showTeamSwitcher &&
            this.state.switcherAvailable
        );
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
        // Keep a reference to the original action context so "_updateActionContext" can
        // later patch it to affect the context of the "New" button form view.
        this._actionContext = config.context;
        this.switcherLoad = {};
        this.restoredSwitcher.set(null);
        if (this._isPipeline()) {
            this._pipelineLoadConfig = config;
        }
        const readDegraded = () => this._isPipeline() && this.env.crmOffline?.isReadDegraded();
        if (readDegraded()) {
            const savedConfig = await this._restorePipeline(config);
            if (savedConfig) {
                return super.load(savedConfig);
            }
        }
        await this._initSwitcher(config);
        if (readDegraded()) {
            config = (await this._restorePipeline(config)) ?? config;
        }
        await super.load(config);
    }

    _matchesPipeline(pipeline) {
        return pipeline?.path === PIPELINE_PATH && pipeline.actionId === this.env.config.actionId;
    }

    async getSavedPipelines(token) {
        if (!this._isPipelineDegraded()) {
            return [];
        }
        const offline = this.env.crmOffline;
        const generation = offline.generation;
        const pipelines = await offline.readSaved("listPipelineChoices", [], token);
        return offline.canUseSavedData() && offline.isCurrent(generation)
            ? (pipelines ?? []).filter((pipeline) => this._matchesPipeline(pipeline))
            : [];
    }

    getSavedPipeline() {
        const offline = this.env.crmOffline;
        const restored = this.state.savedPipeline;
        const recorded = this._recordedPipeline;
        if (!offline?.canUseSavedData()) {
            return;
        }
        const scope = offline.savedPipelineScope();
        if (restored?.scope === scope) {
            return restored.pipeline ?? undefined;
        }
        if (recorded?.scope === scope) {
            return recorded.pipeline;
        }
    }

    restoreSavedPipelineForLoad(token, requestTeam) {
        const config = this._pipelineLoadConfig;
        const offline = this.env.crmOffline;
        const restored = this.state.savedPipeline;
        if (
            !config ||
            !offline.canUseSavedData() ||
            restored?.scope === offline.savedPipelineScope()
        ) {
            return;
        }
        return this._restorePipeline(config, token, requestTeam).then((savedConfig) => {
            if (
                savedConfig &&
                offline.isLoadCurrent(token) &&
                this._isPipelineDegraded() &&
                this._pipelineLoadConfig === config
            ) {
                this._importState({});
                this._reset();
                return this.getSavedPipeline();
            }
        });
    }

    async _readRequestedPipeline(selection, token) {
        if (
            !this._matchesPipeline(selection) ||
            selection.viewType !== this.env.config.viewType ||
            (selection.teamId !== false &&
                (!Number.isSafeInteger(selection.teamId) || selection.teamId < 1))
        ) {
            return;
        }
        const pipeline = await this._readSavedPipeline(selection.teamId, token);
        if (
            pipeline &&
            pipeline.search.key === selection.search?.key &&
            (!selection.readState || matchesCrmPipelineReadState(pipeline, selection.readState))
        ) {
            return pipeline;
        }
    }

    async _restorePipeline(config, token, requestTeam) {
        const offline = this.env.crmOffline;
        const generation = offline.generation;
        const load = this.switcherLoad;
        if (!offline.owner) {
            await offline.binding;
        }
        if (!offline.isCurrent(generation)) {
            return;
        }
        const scope = offline.savedPipelineScope();
        const selection = config.state?.crmOfflinePipeline;
        const historyTeam = config.state?.teamSwitcherState;
        let pipeline;
        if (selection) {
            pipeline = await this._readRequestedPipeline(selection, token);
        } else if (requestTeam !== undefined || historyTeam) {
            pipeline = await this._readSavedPipeline(requestTeam ?? historyTeam?.teamId, token);
        } else {
            pipeline = await offline.readSaved("getPipeline", [null], token);
            if (this._matchesPipeline(pipeline) && pipeline.viewType !== this.env.config.viewType) {
                pipeline = await this._readSavedPipeline(pipeline.teamId, token);
            }
        }
        if (
            !this._isPipelineDegraded() ||
            !offline.canUseSavedData() ||
            !offline.isCurrent(generation) ||
            offline.savedPipelineScope() !== scope ||
            this.switcherLoad !== load ||
            this.switcherScope.isDestroyed() ||
            (token && !offline.isLoadCurrent(token))
        ) {
            return;
        }
        this.state.savedPipeline = {
            scope,
            pipeline: this._matchesPipeline(pipeline) ? pipeline : null,
        };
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
            query: [],
            searchItems: {},
            nextId: 1,
            nextGroupId: 1,
            nextGroupNumber: 1,
            searchPanelInfo: { loaded: true, shouldReload: false },
            teamSwitcherState: { available: false, teams: [], teamId: undefined },
        };
    }

    async recordPipelineRender(
        {
            extent,
            leadIds,
            orderBy,
            readContext,
            domain = this.domain,
            groupBy = this.groupBy,
            savedAt = Date.now(),
        },
        token
    ) {
        const offline = this.env.crmOffline;
        const canCapture = () => offline?.isLoadCurrent(token) && offline.canCapture();
        if (!this._isPipeline() || !token?.network || !canCapture()) {
            return;
        }
        if (
            this.restoredSwitcher() &&
            (!(await this._refreshRestoredSwitcher()) || !canCapture())
        ) {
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
        const pipeline = JSON.parse(
            JSON.stringify({
                actionId,
                path: PIPELINE_PATH,
                viewType,
                teamId,
                search: this.getCurrentSearch(),
                searchState,
                domain,
                groupBy,
                orderBy: orderBy ?? this.orderBy,
                searchOrderBy: this.orderBy,
                orderByCount: this.orderByCount,
                extent,
                readContext,
                leadIds,
                savedAt,
            })
        );
        const scope = offline.savedPipelineScope();
        if (
            !(await offline.recordPipelineRender(pipeline, token)) ||
            !offline.isLoadCurrent(token)
        ) {
            return;
        }
        const recorded = this._recordedPipeline;
        if (recorded?.scope !== scope || recorded.pipeline.savedAt <= savedAt) {
            this._recordedPipeline = { scope, pipeline };
        }
    }

    /**
     * @override
     * Export team switcher state with the config state.
     */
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
            const { owner, companySelection } = this.env.crmOffline;
            this.restoredSwitcher.set(
                pipeline && this.showTeamSwitcher ? { owner, companySelection } : null
            );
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

    /**
     * @override
     * Update the search context so the selected team is used as the default when
     * creating crm.lead records via quick create, business card, ... and creating crm.stage records.
     * Also ensure that only stages related to the selected team are displayed (see _read_group_stage_ids).
     */
    _getContext() {
        const context = {
            ...super._getContext(),
            // for view rendering
            team_switcher_enabled: this.showTeamSwitcher && this.crmReadTeamContextEnabled(),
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
        const savedDomain = untrack(() => this.getSavedPipeline()?.domain);
        if (savedDomain && params.withGlobal !== false && params.withSearchPanel !== false) {
            return params.raw ? new Domain(savedDomain) : savedDomain;
        }
        const domain = super._getDomain({ ...params, raw: true }); // Force raw to simplify
        const team = this.switcherTeam();
        if (!team) {
            return params.raw ? domain : domain.toList(this.domainEvalContext);
        }
        const switcherDomain = Domain.and([domain, new Domain(team.switcher_domain)]);
        return params.raw ? switcherDomain : switcherDomain.toList(this.domainEvalContext);
    }

    async _readLegacyTeam(current, teams) {
        const startup = this.env.crmOffline?.takeTeamPreference?.();
        if (startup) {
            return startup(current, teams);
        }
        if (current() && hasCrmTeamPreference()) {
            return readCrmTeamPreference(current, teams);
        }
    }

    async _initSwitcher(config) {
        if (
            !this._canUseLegacySwitcher() ||
            !this.showTeamSwitcher ||
            config.state?.teamSwitcherState
        ) {
            return;
        }
        const load = this.switcherLoad;
        const offline = this.env.crmOffline;
        let generation = offline?.generation;
        const isLoadCurrent = () => this.switcherLoad === load && this._canUseLegacySwitcher();
        const isCurrent = () => isLoadCurrent() && offline?.generation === generation;
        const scopedPipeline = this._isPipeline() && offline?.isPhoneOrApp();
        const isOnline = () => browser.navigator.onLine !== false;
        const waitForPreference = scopedPipeline && isOnline() && hasCrmTeamPreference();
        let canRestore;
        if (scopedPipeline) {
            offline.takeTeamPreference?.();
            if (waitForPreference) {
                const { companySelection } = offline;
                const { transportLoss } = offline.state;
                const isSameOnlineLoad = () =>
                    isOnline() &&
                    isLoadCurrent() &&
                    offline.companySelection === companySelection &&
                    offline.state.transportLoss === transportLoss;
                await offline.waitForTeamPreferenceScope(isSameOnlineLoad);
                if (!isSameOnlineLoad()) {
                    return;
                }
                generation = offline.generation;
                if (offline.canCapture()) {
                    const { readRevision } = offline.state;
                    canRestore = () =>
                        isSameOnlineLoad() &&
                        offline.isCurrent(generation) &&
                        offline.state.readRevision === readRevision &&
                        offline.canCapture();
                }
            }
        }
        let refreshed;
        let initialized = false;
        const orm = waitForPreference ? this.orm : this.orm
            .cache({
                type: "disk",
                update: "always",
                  ...(offline?.requiresNetworkRead?.() && { noCache: true }),
                callback: (result, hasChanged) => {
                      if (hasChanged && isCurrent()) {
                          if (!initialized) {
                              refreshed = result;
                              return;
                          }
                        this.state.switcherAvailable = result.available;
                        this.state.switcherTeams = result.teams;
                          this._initSwitcherSelection(true, isCurrent);
                    }
                },
              });
        const request = orm.call("crm.team", "get_team_switcher_data");
        const desktopPreference =
            !scopedPipeline && this._readLegacyTeam(isCurrent, request).catch(() => null);
        let result;
        try {
            result = await request;
        } catch (error) {
            if (!isCurrent() && error instanceof ConnectionLostError) {
                return;
            }
            throw error;
        }
        let preference = null;
        if (canRestore?.()) {
            const saved = await readCrmTeamPreference(canRestore).catch(() => null);
            preference = canRestore() ? saved ?? null : null;
        } else if (desktopPreference) {
            preference = (await desktopPreference) ?? null;
        }
        if (!isCurrent()) {
            return;
        }
        const { available, teams } = refreshed ?? result;
        initialized = true;
        this.state.switcherAvailable = available;
        this.state.switcherTeams = teams;
        this._initSwitcherSelection(false, isCurrent, preference);
    }

    _refreshRestoredSwitcher() {
        const restored = this.restoredSwitcher();
        if (!restored) {
            return false;
        }
        const offline = this.env.crmOffline;
        const generation = offline.generation;
        const revision = offline.savedPipelineScope();
        const transportLoss = offline.state.transportLoss;
        const isCurrent = () =>
            this.restoredSwitcher() === restored &&
            this._canUseLegacySwitcher() &&
            offline.owner === restored.owner &&
            offline.companySelection === restored.companySelection &&
            offline.isCurrent(generation) &&
            offline.savedPipelineScope() === revision &&
            offline.state.transportLoss === transportLoss &&
            offline.canCapture();
        if (!isCurrent()) {
            return false;
        }
        const attempt = `${generation}:${revision}:${transportLoss}`;
        if (restored.attempt === attempt) {
            return restored.request;
        }
        restored.attempt = attempt;
        restored.request = this.orm.call("crm.team", "get_team_switcher_data").then(
            ({ available, teams }) => {
                if (!isCurrent()) {
                    return false;
                }
                const teamId = this.state.switcherTeamId;
                const previousDomain = this.switcherTeam()?.switcher_domain;
                const team = teams.find(({ id }) => id === teamId);
                const teamRemoved = teamId && !team;
                const searchChanged =
                    teamRemoved ||
                    available !== this.state.switcherAvailable ||
                    !deepEqual(team?.switcher_domain, previousDomain);
                this.state.switcherAvailable = available;
                this.state.switcherTeams = teams;
                if (teamRemoved) {
                    this.state.switcherTeamId = undefined;
                    this._updateActionContext();
                }
                this.restoredSwitcher.set(null);
                if (searchChanged) {
                    void this._notify();
            }
                return !searchChanged;
            },
            (error) => {
                if (
                    isCurrent() &&
                    !(error instanceof ConnectionLostError) &&
                    !isCrmPipelineReadDenied(error)
                ) {
                    throw error;
            }
                return false;
            }
        );
        return restored.request;
    }

    _initSwitcherSelection(
        loaded = false,
        isCurrent = () => this._canUseLegacySwitcher(),
        preference = String(this.state.switcherTeamId)
    ) {
        if (!isCurrent()) {
            return;
        }
        const teamId = this.state.switcherTeams.find(({ id }) => String(id) === preference)?.id;
        if (teamId !== this.state.switcherTeamId) {
            this.state.switcherTeamId = teamId;
            this._updateActionContext(teamId);
        }
        if (loaded) {
            this._notify();
        }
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
        if (!this._canUseLegacySwitcher()) {
            if (
                this._isPipelineDegraded() &&
                !this._hasEndedScope() &&
                !this.switcherScope.isDestroyed()
            ) {
                return this._selectSavedPipeline(A.TEAM, teamId);
            }
            return false;
        }
        this.state.switcherTeamId = teamId;
        this._updateActionContext(teamId);
        void saveLegacyTeam(
            teamId,
            () => this._canUseLegacySwitcher() && this.state.switcherTeamId === teamId
        ).catch(() => null);
        if (notify) {
            this._notify();
        }
    }

    _hasEndedScope() {
        const offline = this.env.crmOffline;
        return offline?.owner && !offline.ownerActive;
    }

    _canUseLegacySwitcher() {
        const degraded = this.env.crmOffline?.isDegraded() ?? this.offlinePlugin.isOffline();
        return !degraded && !this._hasEndedScope() && !this.switcherScope.isDestroyed();
    }

    _readSavedPipeline(teamId, token) {
        return this.env.crmOffline.readSaved(
            "getPipeline",
            [
                {
                    path: PIPELINE_PATH,
                    viewType: this.env.config.viewType,
                    teamId: teamId ?? false,
                },
            ],
            token
        );
    }

    async _selectSavedPipeline(action, teamId, search = null) {
        if (teamId != null && teamId !== false && (!Number.isSafeInteger(teamId) || teamId < 1)) {
            return this._refuseOfflineSearch(action);
        }
        const offline = this.env.crmOffline;
        const generation = offline.generation;
        const scope = offline.savedPipelineScope();
        const load = this.switcherLoad;
        const selection = (this.savedTeamSelection = {});
        const pipeline = await this._readSavedPipeline(teamId);
        if (
            this.savedTeamSelection !== selection ||
            this.switcherLoad !== load ||
            this.switcherScope.isDestroyed() ||
            !offline.isCurrent(generation) ||
            offline.savedPipelineScope() !== scope ||
            !offline.canUseSavedData()
        ) {
            return false;
        }
        const saved =
            this._matchesPipeline(pipeline) &&
            (!search ||
                (search.path === pipeline.path &&
                    search.actionId === pipeline.actionId &&
                    search.viewType === pipeline.viewType &&
                    search.search?.key === pipeline.search.key &&
                    (search.savedAt === undefined || search.savedAt === pipeline.savedAt)));
        const decision = offline.getCapability(action, { saved });
        if (decision.status !== S.SUPPORTED_READ) {
            offline.announce(decision.reason, { navigation: true });
            return false;
        }
        this.state.savedPipeline = { scope, pipeline };
        this._importState(pipeline.searchState);
        this._updateActionContext(pipeline.teamId);
        await this._notify();
        if (
            this.savedTeamSelection === selection &&
            !this.switcherScope.isDestroyed() &&
            offline.canUseSavedData() &&
            offline.savedPipelineScope() === scope
        ) {
            offline.clearMissingNavigationNotice();
        }
        return true;
    }

    applySearch(search) {
        if (this._hasEndedScope()) {
            return false;
        }
        if (this._isPipelineDegraded()) {
            return search
                ? this._selectSavedPipeline(A.SAVED_STATE, search.teamId, search)
                : this._refuseOfflineSearch(A.SAVED_STATE);
        }
        // Restore the search (without the team)
        this.blockNotification = true; // Prevent notify
        super.applySearch({ ...search, facets: search.facets.filter((f) => !f.isTeamFacet) });
        this.blockNotification = false;
        // Restore the team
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
