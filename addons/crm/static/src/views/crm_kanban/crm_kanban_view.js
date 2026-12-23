import { Component, onMounted, onPatched, onWillPatch, onWillUnmount, signal, useEffect, useListener, useProps, xml } from "@odoo/owl";
import { _t } from "@web/core/l10n/translation";
import { getPopoverForTarget } from "@web/core/popover/popover";
import { usePopover } from "@web/core/popover/popover_hook";
import { registry } from "@web/core/registry";
import { deepEqual } from "@web/core/utils/objects";
import { useSubEnv } from "@web/owl2/utils";
import { scrollSymbol } from "@web/search/action_hook";
import { CrmKanbanRecord } from "@crm/offline/crm_kanban_record";
import { openCrmBootPipelineLead } from "@crm/offline/crm_offline_boot_check";
import { CRM_OFFLINE_ACTIONS as A, CRM_OFFLINE_STATUS as S } from "@crm/offline/crm_offline_capabilities";
import { ASSIGN_PICKER, CRM_KANBAN_ASSIGN_SELECTOR, KANBAN_ASSIGN, PENDING_ARTICLE } from "@crm/offline/crm_offline_gate";
import { CrmOfflineHelper } from "@crm/offline/crm_offline_helper";
import { crmOfflineReasons, formatSavedPipelineLabel } from "@crm/offline/crm_offline_reasons";
import { useCrmChoiceResponses } from "@crm/offline/crm_offline_service";
import { CrmControlPanel, withCrmPreloadedViewId } from "@crm/views/crm_control_panel";
import { CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { CrmKanbanArchParser } from "@crm/views/crm_kanban/crm_kanban_arch_parser";
import { CrmKanbanRenderer } from "@crm/views/crm_kanban/crm_kanban_renderer";
import { CrmSearchModel } from "@crm/views/crm_search_model";
import { rottingKanbanView } from "@mail/js/rotting_mixin/rotting_kanban_view";
import { LeadGenerationDropdown } from "../../components/lead_generation_dropdown/lead_generation_dropdown";

const PIPELINE = "crm.crm_lead_action_pipeline";
const NEW_BUTTON = ".o-kanban-button-new";
const SALESPEOPLE_CHOICES = "crm.lead.user_id";

class CrmSavedSalespersonPicker extends Component {
    static template = xml`
        <select class="form-select py-3 py-md-2" t-att-aria-label="this.assignLabel"
                data-crm-offline-action="kanban_salesperson"
                t-att-data-crm-salesperson-card="this.props.cardId"
                t-on-change="this.onChange">
            <option value="" disabled="" selected="" t-out="this.assignLabel"/>
            <option t-foreach="this.props.choices()" t-as="person" t-key="person.id"
                    t-att-value="person.id" t-out="person.display_name"/>
        </select>`;
    props = useProps();
    assignLabel = _t("Assign");

    onChange(event) {
        return this.props.assign(Number(event.target.value));
    }
}

const groupedMobileScroll = Symbol("groupedMobileScroll");

class CrmKanbanContentLayout extends rottingKanbanView.Controller.components.Layout {
    setup() {
        super.setup();
        const kanban = this.env.crmKanbanController;
        if (!kanban?.uiService.isSmall) {
            return;
        }
        const state = kanban.props.state;
        const rendererElement = () => this.contentRef()?.querySelector(":scope > .o_kanban_grouped");
        let initialPositions = state?.[groupedMobileScroll];
        let rendered;
        let previousScroll;
        const restoreScroll = (deferred) => {
            const renderer = rendererElement();
            if (!renderer) {
                return;
            }
            const list = kanban.model.root;
            const epoch = this.env.crmOffline.owner?.epoch;
            if (initialPositions) {
                const { scrollLeft, columnScrollTops } = initialPositions;
                initialPositions = undefined;
                const topLevelScroll = state[scrollSymbol]?.root;
                const root = kanban.rootRef();
                if (deferred && root && topLevelScroll) {
                    root.scrollTop = topLevelScroll.top || 0;
                    root.scrollLeft = topLevelScroll.left || 0;
                }
                renderer.scrollLeft = scrollLeft;
                for (const [serverValue, scrollTop] of columnScrollTops) {
                    const group = list.groups.find((group) => group.serverValue === serverValue);
                    const column = group && renderer.querySelector(`.o_kanban_group[data-id="${group.id}"]`);
                    if (column) {
                        column.scrollTop = scrollTop;
                    }
                }
            } else if (previousScroll && !renderer.scrollLeft && rendered.epoch === epoch &&
                (rendered.renderer !== renderer || rendered.list !== list) &&
                rendered.list.context.default_team_id === list.context.default_team_id &&
                deepEqual(rendered.list.domain, list.domain) && deepEqual(rendered.list.groupBy, list.groupBy)) {
                renderer.scrollLeft = previousScroll;
            }
            rendered = { list, renderer, epoch };
            previousScroll = undefined;
        };
        onMounted(() => restoreScroll(false));
        onWillPatch(() => {
            if (rendered?.renderer === rendererElement()) {
                previousScroll = rendered?.renderer.scrollLeft;
            }
        });
        onPatched(() => restoreScroll(true));
    }
}

class CrmKanbanLayout extends Component {
    static components = {
        Layout: CrmKanbanContentLayout,
        CrmOfflineHelper,
        KanbanRecord: CrmKanbanRecord,
    };
    static template = xml`
        <Layout className="this.props.className" display="this.props.display" slots="this.forwardedSlots">
            <t t-set-slot="default" t-slot-scope="scope">
                <t t-if="this.kanban?.crmHelperReason">
                    <CrmOfflineHelper reason="this.kanban.crmHelperReason"
                        token="this.kanban.model.crmLoad" held="this.kanban.model.crmLoad.held()"
                        onBack="() => this.kanban.crmBack()"/>
                    <t t-call="crm.PendingKanbanLane" pendingCards="this.kanban.model.crmRecoveryCards"
                        cardArchInfo="this.kanban.props.archInfo.cardArchInfo" Compiler="this.kanban.props.Compiler"/>
                </t>
                <t t-elif="!this.kanban || this.kanban.crmCanRender" t-call-slot="default" contentRef="scope.contentRef"/>
                <p t-elif="this.kanban.model.isReady()" class="m-3 text-break" role="status" t-out="this.heldRead"/>
            </t>
            <t t-set-slot="control-panel-actions">
                <div t-if="this.kanban?.crmUsesSavedSearch" class="d-flex flex-column gap-2 mw-100 min-w-0">
                    <span class="text-break" role="status" data-crm-offline-action="search" t-out="this.searchUnavailable"/>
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
    props: withCrmPreloadedViewId((genericProps, view, config) => {
        const props = rottingKanbanView.props(genericProps, view, config);
        if (props.resModel === "crm.lead" && props.state?.scrollPositions) {
            const { scrollPositions, ...state } = props.state;
            props.state = { ...state, [groupedMobileScroll]: scrollPositions };
        }
        return props;
    }),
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
        crmSalespeople = signal(null);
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
            useEffect(() => {
                if (crmOffline.canUseSavedData() && this.crmCanRender) {
                    const ids = this.crmCurrentRoot.records.map(({ resId }) => resId).filter((id) => id > 0);
                    void crmOffline.refreshVisibleLeadIds(ids, this.crmLoaded().token);
                }
            });
            this.crmSalespersonPicker = usePopover(CrmSavedSalespersonPicker);
            useListener(this.rootRef, "click", (event) => this.crmOpenSalespersonPicker(event), { capture: true });
            useCrmChoiceResponses(crmOffline, "res.users", "web_name_search", async (people, isCurrent) => {
                await this.offlinePlugin.cacheMany2XSearch("res.users", people, {
                    storageKey: SALESPEOPLE_CHOICES,
                    isCurrent,
                });
                if (isCurrent() && crmOffline.canUseSavedData()) {
                    await this.loadSavedSalespeople();
                }
            });
            useEffect(() => void this.loadSavedSalespeople());
            useEffect(() => this.watchQuickCreateVisits());
        }

        get crmSalespeopleScope() {
            const { crmOffline } = this.env;
            if (crmOffline.canUseSavedData() && crmOffline.isCurrent(crmOffline.generation)) {
                return `${crmOffline.generation}:${crmOffline.state.readRevision}`;
            }
        }

        async loadSavedSalespeople() {
            const { crmOffline } = this.env;
            const revision = this.crmSalespeopleScope;
            if (!revision) {
                this.crmSalespeople.set(null);
                this.crmSalespersonPicker.close();
                return;
            }
            const people = await this.offlinePlugin.searchMany2XRecords(SALESPEOPLE_CHOICES, "");
            if (revision === this.crmSalespeopleScope) {
                this.crmSalespeople.set({ revision, people });
                crmOffline.refreshGateControls(CRM_KANBAN_ASSIGN_SELECTOR);
            }
        }

        get crmSavedSalespeople() {
            const { crmOffline } = this.env;
            const revision = this.crmSalespeopleScope;
            if (!revision) {
                return [];
            }
            const saved = this.crmSalespeople();
            const choices = new Map(crmOffline.getPrimedList("salespeople")?.map((person) => [person.id, person]));
            if (saved?.revision === revision) {
                for (const person of saved.people ?? []) {
                    choices.set(person.id, person);
                }
            }
            return [...choices.values()];
        }

        crmOpenSalespersonPicker(event) {
            const target = event.target.closest?.(CRM_KANBAN_ASSIGN_SELECTOR);
            if (!this.crmDegraded || !target) {
                return;
            }
            event.stopImmediatePropagation();
            event.preventDefault();
            const record = this.crmCardRecord(target);
            const { crmOffline } = this.env;
            const decision = record && crmOffline.getCapability(A.KANBAN_SALESPERSON, this.crmSalespersonFacts(record));
            if (decision?.status !== S.PROTECTED_WRITE) {
                crmOffline.announce(decision?.reason ?? "not_available");
                return;
            }
            const revision = this.crmSalespeopleScope;
            const current = () => revision === this.crmSalespeopleScope && this.crmCardRecord(target) === record;
            this.crmSalespersonPicker.open(target, {
                cardId: record.id,
                choices: () => current() ? this.crmSavedSalespeople : [],
                assign: async (id) => {
                    const person = current() && this.crmSavedSalespeople.find((choice) => choice.id === id);
                    const decision = person && crmOffline.getCapability(A.KANBAN_SALESPERSON, this.crmSalespersonFacts(record, id));
                    this.crmSalespersonPicker.close();
                    if (decision?.status === S.PROTECTED_WRITE) {
                        await record.update({ user_id: person }, { save: true });
                    } else {
                        crmOffline.announce(decision?.reason ?? "not_saved");
                    }
                },
            });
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
            const loaded = this.crmLoaded();
            const token = this.model.crmLoad;
            if (token?.held() || (token && !loaded)) {
                return false;
            }
            if (crmOffline.isReadDegraded()) {
                return Boolean(crmOffline.canUseSavedData() && this.crmCurrentRoot && !this.model.crmPipelineMissing);
            }
            return !crmOffline.owner || (!crmOffline.state.checking && !crmOffline.state.awaitingScope &&
                !crmOffline.revokedSelection && crmOffline.ownerActive &&
                (!loaded?.token || (loaded.token.readRevision === crmOffline.state.readRevision &&
                    crmOffline.isCurrent(loaded.token.generation))));
        }

        get crmHelperReason() {
            const { crmOffline } = this.env;
            const token = this.model.crmLoad;
            if (token?.held()) {
                return !token.pending && token.missingPipeline && this.crmDegraded &&
                    crmOffline.isLoadCurrent(token) ? "missing_pipeline" : "held_read";
            }
            if (this.crmDegraded && token && crmOffline.isLoadCurrent(token) && !this.crmCanRender) {
                return "held_read";
            }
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
            if (!this.crmDegraded) {
                return this.env.config.historyBack();
            }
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

        crmControlFacts(action, target) {
            if (action === A.KANBAN_SALESPERSON && target.dataset.crmSalespersonCard) {
                return this.crmCardFacts(action, target);
            }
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

        crmCardRecord(target) {
            const root = this.crmCanRender && !this.model.useSampleModel && this.crmCurrentRoot;
            const cardId = target.dataset.crmSalespersonCard ?? target.closest(".o_kanban_record[data-id]")?.dataset.id;
            return cardId && root?.records?.find(({ id }) => id === cardId);
        }

        crmCardFacts(action, target) {
            const record = this.crmCardRecord(target);
            if (action === A.PENDING_LEAD &&
                target.matches(`${PENDING_ARTICLE},button[data-crm-offline-action='pending_lead']`)) {
                const cardId = target.closest(".o_kanban_record[data-id]")?.dataset.id;
                const root = this.crmCurrentRoot;
                const pendingCards = this.crmHelperReason
                    ? this.model.crmRecoveryCards
                    : root?.crmPendingCards;
                const pendingCard = record || pendingCards?.find(({ id }) => id === cardId);
                if (pendingCard?.crmPlaceholder && !pendingCard.crmPendingMove) {
                    return { pendingCreate: true, placeholder: pendingCard.crmPlaceholder };
                }
            }
            if (!record?.resId || record.crmPlaceholder) {
                return;
            }
            if (action === A.LEAD) {
                return { leadId: record.resId };
            }
            const root = this.crmCurrentRoot;
            if (action === A.STAGE_DRAG && root.groupByField?.name === "stage_id" && !root.isDomainSelected) {
                return {
                    ...root.crmStageMoveFacts([record]),
                    pendingStateAction: this.env.crmOffline.hasPendingStateAction([record.resId]),
                };
            }
            if (action === A.KANBAN_SALESPERSON && (target.dataset.crmSalespersonCard || target.matches(CRM_KANBAN_ASSIGN_SELECTOR))) {
                return this.crmSalespersonFacts(record);
            }
            if (action === A.KANBAN_PRIORITY) {
                return this.crmFieldFacts(record, "priority");
            }
        }

        crmFieldFacts(record, field, choiceId) {
            const { crmOffline } = this.env;
            return {
                canWrite: this.model.crmCanEdit && Boolean(record.activeFields[field]) && !record._isReadonly(field),
                recordKnown: Boolean(record.resId) && !record.crmPlaceholder && !crmOffline.isLeadRevoked(record.resId),
                pendingStateAction: crmOffline.hasPendingStateAction([record.resId]),
                ...(field === "user_id" && {
                    salespeopleSaved: this.crmCanRender && Boolean(this.crmCurrentRoot?.records.includes(record)) &&
                        this.crmSavedSalespeople.some(({ id }) => choiceId === undefined || choiceId === id),
                }),
            };
        }

        crmSalespersonFacts(record, choiceId) {
            const { crmOffline, searchModel } = this.env;
            const facts = this.crmFieldFacts(record, "user_id", choiceId);
            return {
                ...facts,
                ...(choiceId !== undefined && { values: { user_id: choiceId } }),
                recordKnown: facts.recordKnown && crmOffline.canUseSavedData() &&
                    (searchModel?.getSavedPipeline?.()?.leadIds?.includes(record.resId) ||
                        crmOffline.state.leadIds.has(record.resId)),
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
                ? this.crmSalespersonFacts(record, values[field]) : this.crmFieldFacts(record, field);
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
                const saved = crmOffline.isLeadSaved(record.resId) && this.crmCanRender &&
                    this.crmCurrentRoot?.records.includes(record);
                const decision = crmOffline.getCapability(A.LEAD, { saved, pendingCreate: Boolean(record.crmPlaceholder) });
                if (decision.status !== S.SUPPORTED_READ) {
                    crmOffline.announce(decision.reason, { navigation: true });
                    return;
                }
                const activeIds = this.model.root.records.map(({ resId }) => resId);
                const opening = openCrmBootPipelineLead(crmOffline, record.resId, { ...options, activeIds });
                if (opening) {
                    return opening;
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
