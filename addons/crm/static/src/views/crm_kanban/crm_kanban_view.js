import { Component, onMounted, onPatched, onWillUnmount, signal, useEffect, useProps, xml } from "@odoo/owl";
import { getPopoverForTarget } from "@web/core/popover/popover";
import { registry } from "@web/core/registry";
import { useSubEnv } from "@web/owl2/utils";
import { CRM_OFFLINE_ACTIONS as A, CRM_OFFLINE_STATUS as S } from "@crm/offline/crm_offline_capabilities";
import { ASSIGN_PICKER, KANBAN_ASSIGN, PENDING_ARTICLE } from "@crm/offline/crm_offline_gate";
import { CrmOfflineHelper } from "@crm/offline/crm_offline_helper";
import { crmOfflineReasons, formatSavedPipelineLabel } from "@crm/offline/crm_offline_reasons";
import { CrmControlPanel, withCrmPreloadedViewId } from "@crm/views/crm_control_panel";
import { CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { CrmKanbanArchParser } from "@crm/views/crm_kanban/crm_kanban_arch_parser";
import { CrmKanbanRenderer } from "@crm/views/crm_kanban/crm_kanban_renderer";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { rottingKanbanView } from "@mail/js/rotting_mixin/rotting_kanban_view";
import { LeadGenerationDropdown } from "../../components/lead_generation_dropdown/lead_generation_dropdown";

const PIPELINE = "crm.crm_lead_action_pipeline";
const NEW_BUTTON = ".o-kanban-button-new";

class CrmKanbanLayout extends Component {
    static components = { Layout: rottingKanbanView.Controller.components.Layout, CrmOfflineHelper };
    static template = xml`
        <Layout className="this.props.className" display="this.props.display" slots="this.forwardedSlots">
            <t t-set-slot="default" t-slot-scope="scope">
                <CrmOfflineHelper t-if="this.kanban?.crmHelperReason" reason="this.kanban.crmHelperReason"
                    token="this.kanban.model.crmLoad" onBack="() => this.kanban.crmBack()"/>
                <t t-elif="!this.kanban || this.kanban.crmCanRender" t-call-slot="default" contentRef="scope.contentRef"/>
                <p t-else="" class="m-3 text-break" role="status" t-out="this.heldRead"/>
            </t>
            <t t-set-slot="control-panel-actions">
                <div t-if="this.kanban?.crmUsesSavedSearch" class="d-flex flex-column gap-2 mw-100 min-w-0">
                    <span class="text-break" data-crm-offline-action="search" t-out="this.searchUnavailable"/>
                    <ul t-if="!this.kanban.crmHelperReason and this.kanban.crmSavedSearches.length"
                        class="list-unstyled d-flex flex-wrap gap-2 mb-0">
                        <li t-foreach="this.kanban.crmSavedSearches" t-as="pipeline" t-key="pipeline.teamId">
                            <button type="button" class="btn btn-secondary text-start text-wrap text-break"
                                t-att-class="{ 'py-3': this.kanban.uiService.isSmall }"
                                data-available-offline="" data-crm-offline-action="saved_state"
                                t-att-data-crm-pipeline-team="pipeline.teamId || 0"
                                t-att-aria-current="this.kanban.crmIsCurrentSearch(pipeline) ? 'true' : undefined"
                                t-on-click="() => this.kanban.crmApplySavedSearch(pipeline)"
                                t-out="this.savedSearchLabel(pipeline)"/>
                        </li>
                    </ul>
                </div>
                <t t-else="" t-call-slot="control-panel-actions"/>
            </t>
            <t t-set-slot="control-panel-navigation-additional">
                <t t-if="!this.kanban?.crmUsesSavedSearch" t-call-slot="control-panel-navigation-additional"/>
            </t>
        </Layout>`;

    props = useProps();
    kanban = this.env.crmKanbanController;
    searchUnavailable = crmOfflineReasons.search_unavailable;
    heldRead = crmOfflineReasons.held_read;

    get forwardedSlots() {
        const slots = { ...this.props.slots };
        delete slots.default;
        delete slots["control-panel-actions"];
        delete slots["control-panel-navigation-additional"];
        return slots;
    }

    savedSearchLabel({ viewType, teamId, searchState, search }) {
        const team = searchState.teamSwitcherState?.teams.find(({ id }) => id === teamId);
        const facet = search.facets.find(({ isTeamFacet }) => isTeamFacet);
        return formatSavedPipelineLabel(viewType, team?.name ?? facet?.values[0]);
    }
}


export const crmKanbanView = {
    ...rottingKanbanView,
    props: withCrmPreloadedViewId(rottingKanbanView.props),
    ArchParser: CrmKanbanArchParser,
    // Makes it easier to patch
    Controller: class extends rottingKanbanView.Controller {
        static components = {
            ...rottingKanbanView.Controller.components,
            LeadGenerationDropdown,
            Layout: CrmKanbanLayout,
        };

        crmLoaded = signal(null);
        crmChoices = signal(null);
        crmSalespeopleSaved = signal(false);
        crmQuickCreateVisitLoad = signal(null);

        setup() {
            const crmOffline = this.env.crmOffline ?? this.env.services?.crm_offline;
            if (crmOffline && this.props.resModel === "crm.lead") {
                useSubEnv({ crmOffline, crmKanbanController: this });
            }
            super.setup();
            if (!this.env.crmKanbanController) {
                return;
            }
            this.model.crmCanEdit = this.props.archInfo.activeActions.edit && !this.props.readonly;
            this.guardQuickCreate();
            let clearViewContext;
            onMounted(() => {
                clearViewContext = crmOffline.setViewContext({
                    controlFacts: (action, { target }) => this.crmControlFacts(action, target),
                    operationFacts: (op) => this.crmOperationFacts(op),
                    quickCreateFacts: (stageId) => this.crmQuickCreateFacts(stageId),
                    refreshOverlays: (key) => this.model.refreshCrmOverlays(key),
                });
            });
            onPatched(() => this.markOfflineNew());
            onWillUnmount(() => clearViewContext?.());
            useEffect(() => this.markOfflineNew());
            useEffect(() => this.loadSavedSearches());
            useEffect(() => this.loadSavedSalespeople());
            useEffect(() => this.watchQuickCreateVisits());
        }

        get modelParams() {
            const params = super.modelParams;
            if (!this.env.crmKanbanController) {
                return params;
            }
            const onRootLoaded = params.hooks.onRootLoaded;
            params.hooks.onRootLoaded = (root) => {
                this.crmLoaded.set({ token: this.model.crmLoad, root });
                return onRootLoaded?.(root);
            };
            return params;
        }

        get crmDegraded() {
            return Boolean(this.env.crmKanbanController && this.env.crmOffline.isDegraded());
        }

        get crmUsesSavedSearch() {
            return this.crmDegraded && this.env.config.actionXmlId === PIPELINE;
        }

        get crmCurrentRoot() {
            const { crmOffline } = this.env;
            const loaded = this.crmLoaded();
            const root = this.model.root;
            if (
                !loaded?.token || loaded.root.id !== root?.id || !this.model.isReady() ||
                crmOffline.state.checking || crmOffline.state.awaitingScope || crmOffline.revokedSelection
            ) {
                return;
            }
            const current = this.crmDegraded
                ? crmOffline.isLoadCurrent(loaded.token)
                : crmOffline.isCurrent(loaded.token.generation);
            return current ? root : undefined;
        }

        get crmCanRender() {
            const { crmOffline } = this.env;
            if (this.crmDegraded) {
                return Boolean(crmOffline.canUseSavedData() && this.crmCurrentRoot && !this.model.crmPipelineMissing);
            }
            const loaded = this.crmLoaded();
            return !crmOffline.owner || (!crmOffline.state.checking && !crmOffline.state.awaitingScope &&
                !crmOffline.revokedSelection && crmOffline.ownerActive &&
                (!loaded?.token || crmOffline.isCurrent(loaded.token.generation)));
        }

        get crmHelperReason() {
            const { crmOffline } = this.env;
            const token = this.model.crmLoad;
            if (!this.crmDegraded || !token || !crmOffline.isLoadCurrent(token) || this.crmCanRender) {
                return;
            }
            return this.crmCurrentRoot && this.model.crmPipelineMissing ? "missing_pipeline" : "held_read";
        }

        loadSavedSearches() {
            const { crmOffline, searchModel } = this.env;
            if (!this.crmUsesSavedSearch || !crmOffline.canUseSavedData()) {
                this.crmChoices.set(null);
                return;
            }
            const { generation } = crmOffline;
            const actionId = this.env.config.actionId;
            const pipelines = crmOffline.state.pipelines;
            let active = true;
            this.crmChoices.set(null);
            void searchModel.getSavedPipelines().then((choices) => {
                if (active && crmOffline.isCurrent(generation) && crmOffline.canUseSavedData()) {
                    const matches = choices.filter((choice) => choice.actionId === actionId && choice.viewType === "kanban");
                    this.crmChoices.set({ generation, matches, pipelines });
                }
            });
            return () => { active = false; };
        }

        get crmSavedSearches() {
            const { crmOffline } = this.env;
            const choices = this.crmChoices();
            return this.crmUsesSavedSearch && choices && crmOffline.canUseSavedData() &&
                crmOffline.isCurrent(choices.generation) && choices.pipelines === crmOffline.state.pipelines
                ? choices.matches : [];
        }

        crmIsCurrentSearch(pipeline) {
            const { searchModel } = this.env;
            return pipeline.teamId === searchModel.getSavedPipeline()?.teamId &&
                pipeline.search.key === searchModel.getCurrentSearch().key;
        }

        crmApplySavedSearch(pipeline) {
            if (this.crmSavedSearches.includes(pipeline)) {
                return this.env.searchModel.applySearch(pipeline);
            }
        }

        crmBack() {
            const { crmOffline } = this.env;
            const link = this.rootRef()?.querySelector(".o_back_button a[href]");
            if (link && crmOffline.canUseSavedData() && crmOffline.isSavedDestination(link, {})) {
                link.click();
                return;
            }
            const pipeline = this.crmSavedSearches.find((choice) => !this.crmIsCurrentSearch(choice));
            if (pipeline) {
                return this.crmApplySavedSearch(pipeline);
            }
            crmOffline.announce("not_saved");
        }

        loadSavedSalespeople() {
            const { crmOffline } = this.env;
            this.crmSalespeopleSaved.set(false);
            if (!crmOffline.canUseSavedData()) {
                return;
            }
            const { generation } = crmOffline;
            const { readRevision } = crmOffline.state;
            let active = true;
            void this.offlinePlugin.searchMany2XRecords("res.users", "").then((people) => {
                if (active && crmOffline.canUseSavedData() && crmOffline.isCurrent(generation) &&
                    crmOffline.state.readRevision === readRevision) {
                    this.crmSalespeopleSaved.set(Boolean(people?.length));
                    crmOffline.refreshGateControls(KANBAN_ASSIGN);
                }
            });
            return () => { active = false; };
        }

        crmControlFacts(action, target) {
            const root = this.rootRef();
            if (action === A.KANBAN_SALESPERSON && target.closest(ASSIGN_PICKER)) {
                target = Array.from(root?.querySelectorAll(KANBAN_ASSIGN) ?? []).find(
                    (trigger) => getPopoverForTarget(trigger)?.contains(target)
                );
            }
            if (!root?.contains(target)) {
                return;
            }
            if (action === A.SAVED_STATE && target.dataset.crmPipelineTeam !== undefined) {
                return this.crmSavedSearches.find(({ teamId }) => String(teamId || 0) === target.dataset.crmPipelineTeam);
            }
            if (action === A.QUICK_CREATE) {
                const groupId = target.closest(".o_kanban_group")?.dataset.id;
                const group = target.matches(NEW_BUTTON) ? this.crmNewGroup :
                    this.crmCurrentRoot?.groups?.find(({ id }) => id === groupId);
                return this.crmQuickCreateFacts(group?.value);
            }
            return this.crmCardFacts(action, target);
        }

        crmCardFacts(action, target) {
            const root = this.crmCurrentRoot;
            if (!this.crmCanRender || !root || this.model.useSampleModel) {
                return;
            }
            const cardId = target.closest(".o_kanban_record[data-id]")?.dataset.id;
            const record = cardId && root.records.find(({ id }) => id === cardId);
            if (action === A.PENDING_LEAD && record?.crmPlaceholder &&
                target.matches(`${PENDING_ARTICLE},button[data-crm-offline-action='pending_lead']`)) {
                return { pendingCreate: true, placeholder: record.crmPlaceholder };
            }
            if (!record?.resId || record.crmPlaceholder) {
                return;
            }
            if (action === A.LEAD) {
                return { leadId: record.resId };
            }
            if (action === A.STAGE_DRAG && root.groupByField?.name === "stage_id" && !root.isDomainSelected) {
                return {
                    ...root.crmStageMoveFacts([record]),
                    pendingStateAction: this.env.crmOffline.hasPendingStateAction([record.resId]),
                };
            }
            if (action === A.KANBAN_SALESPERSON && target.matches(KANBAN_ASSIGN)) {
                return this.crmSalespersonFacts(record);
            }
            if (action === A.KANBAN_PRIORITY) {
                return this.crmFieldFacts(record, "priority");
            }
        }

        crmFieldFacts(record, field) {
            const { crmOffline } = this.env;
            return {
                canWrite: this.model.crmCanEdit && Boolean(record.activeFields[field]) && !record._isReadonly(field),
                recordKnown: !crmOffline.isLeadRevoked(record.resId),
                pendingStateAction: crmOffline.hasPendingStateAction([record.resId]),
            };
        }

        crmSalespersonFacts(record) {
            const { crmOffline, searchModel } = this.env;
            const facts = this.crmFieldFacts(record, "user_id");
            return {
                ...facts,
                recordKnown: facts.recordKnown && crmOffline.canUseSavedData() &&
                    (searchModel?.getSavedPipeline?.()?.leadIds?.includes(record.resId) ||
                        crmOffline.state.leadIds.has(record.resId)),
                salespeopleSaved: Boolean(this.crmSalespeopleSaved() || crmOffline.getPrimedList("salespeople")?.length),
            };
        }

        crmQuickCreateFacts(stageId) {
            const { actionId } = this.env.config;
            const root = this.crmDegraded ? this.crmCurrentRoot : this.model.root;
            const group = stageId && root?.groupByField?.name === "stage_id" &&
                root.groups.find(({ value }) => value === stageId);
            const pipeline = group && this.env.searchModel?.getSavedPipeline?.();
            return {
                canWrite: Boolean(group && this.canCreate && this.canQuickCreate && !this.props.readonly),
                quickCreateViewSaved: Boolean(this.quickCreateState.view &&
                    this.offlinePlugin.isAvailableOffline(actionId, "kanban_quick_create")),
                columnSaved: Boolean(group && !group.isFolded && !this.model.useSampleModel &&
                    this.crmCanRender && pipeline?.viewType === "kanban" && pipeline.actionId === actionId &&
                    (root.context.default_team_id || false) === pipeline.teamId &&
                    pipeline.extent?.columns.some(({ value }) => value === stageId)),
            };
        }

        crmOperationFacts(op) {
            const { model, method, args, kwargs } = op.params;
            const facts = this.model.crmOperationFacts(op);
            if (model !== "crm.lead" || method !== "web_save") {
                return facts;
            }
            const [ids, values] = args;
            const { root } = this.model;
            const group = this.quickCreateState.isOpen && root?.groups?.find(({ id }) => id === this.quickCreateState.id);
            const stageId = kwargs.context.default_stage_id;
            if (!ids.length && stageId && group?.value === stageId && group.groupByField.name === "stage_id") {
                return { action: A.QUICK_CREATE, ...this.crmQuickCreateFacts(stageId) };
            }
            const field = Object.keys(values).length === 1 && Object.keys(values)[0];
            const action = field === "priority" ? A.KANBAN_PRIORITY : field === "user_id" ? A.KANBAN_SALESPERSON : null;
            const record = action && ids.length === 1 && root?.records.find(({ resId }) => resId === ids[0]);
            if (!record) {
                return facts;
            }
            const controlFacts = action === A.KANBAN_SALESPERSON && this.crmDegraded
                ? this.crmSalespersonFacts(record) : this.crmFieldFacts(record, field);
            return { ...facts, ...controlFacts, action };
        }

        get progressBarAggregateFields() {
            const res = super.progressBarAggregateFields;
            const progressAttributes = this.props.archInfo.progressAttributes;
            if (progressAttributes && progressAttributes.recurring_revenue_sum_field) {
                res.push(progressAttributes.recurring_revenue_sum_field);
            }
            return res;
        }

        get crmNewGroup() {
            if (this.props.archInfo.onCreate !== "quick_create" || !this.canQuickCreate) {
                return;
            }
            const { groups } = this.crmCurrentRoot ?? {};
            return groups?.find((group) => !group.isFolded) ?? groups?.[0];
        }

        markOfflineNew() {
            const button = this.rootRef()?.querySelector(NEW_BUTTON);
            if (button && this.crmDegraded) {
                if (button.dataset.crmOfflineAction !== A.QUICK_CREATE) {
                    button.dataset.crmOfflineAction = A.QUICK_CREATE;
                }
            } else if (button?.dataset.crmOfflineAction === A.QUICK_CREATE) {
                delete button.dataset.crmOfflineAction;
            }
        }

        guardQuickCreate() {
            const state = this.quickCreateState;
            const open = state.openQuickCreate.bind(state);
            state.openQuickCreate = (id) => {
                if (this.crmDegraded) {
                    const group = this.crmCurrentRoot?.groups?.find((group) => group.id === id);
                    const { status, reason } = this.crmQuickCreateDecision(group);
                    if (status !== S.PROTECTED_WRITE) {
                        this.env.crmOffline.announce(reason);
                        return Promise.resolve(false);
                    }
                }
                return open(id);
            };
        }

        watchQuickCreateVisits() {
            const load = this.crmDegraded && this.offlinePlugin.getVisitedStatus();
            if (!load) {
                return;
            }
            let active = true;
            const refresh = () => {
                if (active && this.crmDegraded && this.offlinePlugin.getVisitedStatus() === load) {
                    this.crmQuickCreateVisitLoad.set(load);
                }
            };
            void load.then(refresh, refresh);
            return () => { active = false; };
        }

        crmQuickCreateDecision(group) {
            this.crmQuickCreateVisitLoad();
            return this.env.crmOffline.getCapability(A.QUICK_CREATE, this.crmQuickCreateFacts(group?.value));
        }

        crmQuickAddMarker(group) {
            if (this.crmQuickCreateDecision(group).status === S.PROTECTED_WRITE) {
                return A.QUICK_CREATE;
            }
        }

        get isNewButtonAvailableOffline() {
            return this.crmDegraded
                ? this.crmQuickCreateDecision(this.crmNewGroup).status === S.PROTECTED_WRITE
                : super.isNewButtonAvailableOffline;
        }

        async createRecord() {
            if (!this.crmDegraded) {
                return super.createRecord(...arguments);
            }
            const group = this.crmNewGroup;
            if (group) {
                return this.quickCreateState.openQuickCreate(group.id);
            }
            this.env.crmOffline.announce(this.crmQuickCreateDecision(group).reason);
        }

        async openRecord(record, options) {
            if (this.crmDegraded) {
                const { crmOffline } = this.env;
                const leadId = record.resId;
                const saved = this.crmCanRender && this.crmCurrentRoot.records.includes(record) &&
                    crmOffline.state.leadIds.has(leadId) && !crmOffline.isLeadRevoked(leadId);
                const decision = crmOffline.getCapability(A.LEAD, { saved, pendingCreate: Boolean(record.crmPlaceholder) });
                if (decision.status !== S.SUPPORTED_READ) {
                    crmOffline.announce(decision.reason);
                    return;
                }
            }
            return super.openRecord(record, options);
        }
    },
    ControlPanel: CrmControlPanel,
    Model: CrmKanbanModel,
    Renderer: CrmKanbanRenderer,
    SearchModel: CrmSearchModel,
    buttonTemplate: "crm.Kanban.Buttons",
};

registry.category("views").add("crm_kanban", crmKanbanView);
