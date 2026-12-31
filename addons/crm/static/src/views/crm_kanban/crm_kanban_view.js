import {
    asyncComputed,
    Component,
    computed,
    onMounted,
    onPatched,
    onWillPatch,
    onWillDestroy,
    onWillUnmount,
    signal,
    untrack,
    useEffect,
    useListener,
    useProps,
    xml,
} from "@odoo/owl";
import { _t } from "@web/core/l10n/translation";
import { getPopoverForTarget } from "@web/core/popover/popover";
import { usePopover } from "@web/core/popover/popover_hook";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { deepEqual } from "@web/core/utils/objects";
import { useSubEnv } from "@web/owl2/utils";
import { scrollSymbol } from "@web/search/action_hook";
import { SearchBar } from "@web/search/search_bar/search_bar";
import { CrmKanbanRecord, opensCrmKanbanLead } from "@crm/offline/crm_kanban_record";
import { openCrmBootPipelineLead } from "@crm/offline/crm_offline_boot_check";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
} from "@crm/offline/crm_offline_capabilities";
import {
    ASSIGN_PICKER,
    CRM_KANBAN_ASSIGN_SELECTOR,
    KANBAN_ASSIGN,
    PENDING_ARTICLE,
} from "@crm/offline/crm_offline_gate";
import { CrmOfflineHelper, isCrmPipelineAction } from "@crm/offline/crm_offline_helper";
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
        const rendererElement = () =>
            this.contentRef()?.querySelector(":scope > .o_kanban_grouped");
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
                    const column =
                        group && renderer.querySelector(`.o_kanban_group[data-id="${group.id}"]`);
                    if (column) {
                        column.scrollTop = scrollTop;
                    }
                }
            } else if (
                previousScroll &&
                !renderer.scrollLeft &&
                rendered.epoch === epoch &&
                (rendered.renderer !== renderer || rendered.list !== list) &&
                rendered.list.context.default_team_id === list.context.default_team_id &&
                deepEqual(rendered.list.domain, list.domain) &&
                deepEqual(rendered.list.groupBy, list.groupBy)
            ) {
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

export class CrmSearchRefusal extends Component {
    static template = xml`
        <span class="btn btn-link align-self-start text-start text-wrap text-break"
              t-att-class="{ 'py-3': this.ui.isSmall }" dir="auto" role="button" tabindex="0"
              data-hotkey="q" data-crm-offline-action="search" t-out="this.reason"/>`;

    ui = useService("ui");
    reason = crmOfflineReasons.search_unavailable;
}

export class CrmSearchBar extends SearchBar {
    setup() {
        super.setup();
        onWillUnmount(() => {
            const input = this.inputRef();
            if (!this.env.crmOffline?.isDegraded() || !input?.matches(":focus")) {
                return;
            }
            const panel = input.closest(".o_control_panel");
            const { ownerDocument } = input;
            queueMicrotask(() => {
                if (!input.isConnected && ownerDocument.activeElement === ownerDocument.body) {
                    panel
                        ?.querySelector('[data-crm-offline-action="search"][data-hotkey="q"]')
                        ?.focus({ preventScroll: true });
                }
            });
        });
    }
}

class CrmPipelineReadProgress extends Component {
    static template = xml`
        <p t-if="this.read.loading()" class="m-3 text-break" role="status" t-out="this.message"/>`;
    props = useProps();
    read = asyncComputed(() => this.props.completion);
    message = crmOfflineReasons.pipeline_loading;
}

class CrmKanbanLayout extends Component {
    static components = {
        Layout: CrmKanbanContentLayout,
        CrmOfflineHelper,
        CrmPipelineReadProgress,
        CrmSearchRefusal,
        KanbanRecord: CrmKanbanRecord,
    };
    static template = xml`
        <Layout className="this.props.className" display="this.props.display" slots="this.forwardedSlots">
            <t t-set-slot="default" t-slot-scope="scope">
                <div t-if="this.kanban?.crmMissingLead" t-ref="this.missingLeadRef">
                    <CrmOfflineHelper reason="'missing_lead'" token="this.kanban.crmMissingLead.token"
                        onBack="() => this.kanban.crmMissingLeadSelection.set(null)"/>
                </div>
                <t t-elif="this.kanban?.crmHelperReason">
                    <CrmOfflineHelper reason="this.kanban.crmHelperReason"
                        token="this.kanban.model.crmLoad" held="this.kanban.model.crmLoad.held()"/>
                    <t t-call="crm.PendingKanbanLane" pendingCards="this.kanban.model.crmRecoveryCards"
                        cardArchInfo="this.kanban.props.archInfo.cardArchInfo" Compiler="this.kanban.props.Compiler"/>
                </t>
                <t t-elif="!this.kanban || this.kanban.crmCanRender" t-call-slot="default" contentRef="scope.contentRef"/>
                <CrmPipelineReadProgress t-elif="this.kanban.crmPendingReplacement"
                    completion="this.kanban.crmPendingReplacement.completion"/>
                <p t-elif="this.kanban.model.isReady() and this.kanban.crmDegraded"
                    class="m-3 text-break" role="status" t-out="this.heldRead"/>
            </t>
            <t t-set-slot="control-panel-actions">
                <div t-if="this.kanban?.crmUsesSavedSearch" class="d-flex flex-column gap-2 mw-100 min-w-0">
                    <CrmSearchRefusal/>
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
    heldRead = crmOfflineReasons.held_read;
    missingLeadRef = signal.ref();

    setup() {
        let previousCardId;
        useEffect(() => {
            const helper = this.missingLeadRef();
            if (helper) {
                previousCardId = untrack(() => this.kanban.crmMissingLeadSelection()?.record.id);
                helper.querySelector("button[data-crm-offline-action='recovery']")?.focus();
            } else if (previousCardId) {
                this.kanban
                    .rootRef()
                    ?.querySelector(`.o_kanban_record[data-id="${CSS.escape(previousCardId)}"]`)
                    ?.focus({ preventScroll: true });
                previousCardId = undefined;
            }
        });
    }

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
            SearchBar: CrmSearchBar,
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
            const firstRender =
                this.env.config.actionXmlId === PIPELINE &&
                crmOffline.canStageNetworkCapture() &&
                Promise.withResolvers();
            if (firstRender) {
                const finish = (this.finishFirstRender = () => {
                    this.finishFirstRender = null;
                    firstRender.resolve();
                });
                const settleUnavailable = () => {
                    if (this.crmReadPresentation()) {
                        finish();
                    }
                };
                onMounted(settleUnavailable);
                onPatched(settleUnavailable);
                onWillDestroy(finish);
            }
            let clearViewContext;
            onMounted(() => {
                clearViewContext = crmOffline.setViewContext({
                    firstRender: firstRender?.promise,
                    controlFacts: (action, { target }) => this.crmControlFacts(action, target),
                    operationFacts: (op) => this.crmOperationFacts(op),
                    quickCreateFacts: (stageId) => this.crmQuickCreateFacts(stageId),
                    refreshOverlays: (key) => this.model.refreshCrmOverlays(key),
                });
            });
            onPatched(() => this.markOfflineNew());
            onWillUnmount(() => clearViewContext?.());
            useEffect(() => {
                if (this.crmMissingLeadSelection() && !this.crmMissingLead) {
                    this.crmMissingLeadSelection.set(null);
                }
            });
            useEffect(() => this.markOfflineNew());
            useEffect(() => this.loadSavedSearches());
            useEffect(() => {
                if (crmOffline.canUseSavedData() && this.crmCanRender) {
                    const ids = this.crmCurrentRoot.records
                        .map(({ resId }) => resId)
                        .filter((id) => id > 0);
                    const { token } = this.crmLoaded();
                    untrack(() => void crmOffline.refreshVisibleLeadIds(ids, token));
                }
            });
            this.crmSalespersonPicker = usePopover(CrmSavedSalespersonPicker);
            useListener(this.rootRef, "click", (event) => this.crmOpenSalespersonPicker(event), {
                capture: true,
            });
            useCrmChoiceResponses(
                crmOffline,
                "res.users",
                "web_name_search",
                async (people, isCurrent) => {
                    await this.offlinePlugin.cacheMany2XSearch("res.users", people, {
                        storageKey: SALESPEOPLE_CHOICES,
                        isCurrent,
                    });
                    if (isCurrent() && crmOffline.canUseSavedData()) {
                        await this.loadSavedSalespeople();
                    }
                }
            );
            useEffect(() => void this.loadSavedSalespeople());
            useEffect(() => this.watchQuickCreateVisits());
        }

        get modelOptions() {
            const options = super.modelOptions;
            return this.env.config.crmAwaitBootData?.() ? { ...options, lazy: false } : options;
        }

        get crmSalespeopleScope() {
            const { crmOffline } = this.env;
            if (crmOffline.canUseSavedData() && crmOffline.isCurrent(crmOffline.generation)) {
                return `${crmOffline.generation}:${crmOffline.state.readRevision}`;
            }
            return undefined;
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
            const choices = new Map(
                crmOffline.getPrimedList("salespeople")?.map((person) => [person.id, person])
            );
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
            const decision =
                record &&
                crmOffline.getCapability(A.KANBAN_SALESPERSON, this.crmSalespersonFacts(record));
            if (decision?.status !== S.PROTECTED_WRITE) {
                crmOffline.announce(decision?.reason ?? "not_available");
                return;
            }
            const revision = this.crmSalespeopleScope;
            const current = () =>
                revision === this.crmSalespeopleScope && this.crmCardRecord(target) === record;
            this.crmSalespersonPicker.open(target, {
                cardId: record.id,
                choices: () => (current() ? this.crmSavedSalespeople : []),
                assign: async (id) => {
                    const person =
                        current() && this.crmSavedSalespeople.find((choice) => choice.id === id);
                    const decision =
                        person &&
                        crmOffline.getCapability(
                            A.KANBAN_SALESPERSON,
                            this.crmSalespersonFacts(record, id)
                        );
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
                !loaded?.token ||
                loaded.root.id !== root?.id ||
                !this.model.isReady() ||
                this.model.crmRootWithheld ||
                (crmOffline.checkingPipelineScope &&
                    !this.model._canUseDesktopBootNetwork(loaded.token)) ||
                crmOffline.revokedSelection
            ) {
                return undefined;
            }
            const current = this.crmDegraded
                ? crmOffline.isLoadCurrent(loaded.token)
                : crmOffline.isCurrent(loaded.token.generation);
            return current ? root : undefined;
        }

        crmReadPresentation = computed(() => this.model.crmLoad?.presentation() ?? null);

        get crmCanRender() {
            const { crmOffline } = this.env;
            if (this.crmReadPresentation() || this.model.crmRootWithheld) {
                return false;
            }
            if (crmOffline.isReadDegraded()) {
                return Boolean(
                    crmOffline.canUseSavedData() &&
                        this.crmCurrentRoot &&
                        !this.model.crmPipelineMissing
                );
            }
            const checkingScope = crmOffline.owner && crmOffline.checkingPipelineScope;
            const trackRoot = this.crmDegraded || crmOffline.isPhoneOrApp() || checkingScope;
            // On a healthy desktop, the model notifies the view after publishing the root.
            const loaded = trackRoot ? this.crmLoaded() : untrack(this.crmLoaded);
            const token = trackRoot ? this.model.crmLoad : untrack(() => this.model.crmLoad);
            if (token && !loaded) {
                return false;
            }
            return (
                !crmOffline.owner ||
                ((!checkingScope ||
                    (loaded?.token && this.model._canUseDesktopBootNetwork(loaded.token))) &&
                    !crmOffline.revokedSelection &&
                    crmOffline.ownerActive &&
                    (!loaded?.token ||
                        (loaded.token.readRevision === crmOffline.state.readRevision &&
                            crmOffline.isCurrent(loaded.token.generation))))
            );
        }

        get crmHelperReason() {
            const { crmOffline } = this.env;
            const presentation = this.crmReadPresentation();
            if (presentation === "pipeline_access_denied") {
                return presentation;
            }
            if (presentation === "held_read") {
                const token = this.model.crmLoad;
                return !token.pending &&
                    token.missingPipeline &&
                    this.crmDegraded &&
                    crmOffline.isLoadCurrent(token)
                    ? "missing_pipeline"
                    : presentation;
            }
            if (this.crmDegraded) {
                const token = this.model.crmLoad;
                if (token && crmOffline.isLoadCurrent(token) && !this.crmCanRender) {
                    return "held_read";
                }
            }
            return undefined;
        }

        get crmPendingReplacement() {
            const { crmOffline } = this.env;
            const token = this.model.crmLoad;
            return token?.pending &&
                (token.revalidating ||
                    (this.model.crmRootWithheld && token.replacingWithheldRoot)) &&
                token.networkOnly &&
                !this.crmDegraded &&
                !crmOffline.checkingPipelineScope &&
                !crmOffline.revokedSelection &&
                crmOffline.isLoadCurrent(token)
                ? token
                : undefined;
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
                    const matches = choices.filter(
                        (choice) => choice.actionId === actionId && choice.viewType === "kanban"
                    );
                    this.crmChoices.set({ generation, matches, pipelines });
                }
            });
            return () => {
                active = false;
            };
        }

        get crmSavedSearches() {
            const { crmOffline } = this.env;
            const choices = this.crmChoices();
            return this.crmUsesSavedSearch &&
                choices &&
                crmOffline.canUseSavedData() &&
                crmOffline.isCurrent(choices.generation) &&
                choices.pipelines === crmOffline.state.pipelines
                ? choices.matches
                : [];
        }

        crmIsCurrentSearch(pipeline) {
            const { searchModel } = this.env;
            return (
                pipeline.teamId === searchModel.getSavedPipeline()?.teamId &&
                pipeline.search.key === searchModel.getCurrentSearch().key
            );
        }

        crmApplySavedSearch(pipeline) {
            if (this.crmSavedSearches.includes(pipeline)) {
                return this.env.searchModel.applySearch(pipeline);
            }
        }

        crmControlFacts(action, target) {
            if (action === A.KANBAN_SALESPERSON && target.dataset.crmSalespersonCard) {
                return this.crmCardFacts(action, target);
            }
            const root = this.rootRef();
            if (action === A.KANBAN_SALESPERSON && target.closest(ASSIGN_PICKER)) {
                target = Array.from(root?.querySelectorAll(KANBAN_ASSIGN) ?? []).find((trigger) =>
                    getPopoverForTarget(trigger)?.contains(target)
                );
            }
            if (!root?.contains(target)) {
                return;
            }
            if (action === A.SAVED_STATE && target.dataset.crmPipelineTeam !== undefined) {
                return this.crmSavedSearches.find(
                    ({ teamId }) => String(teamId || 0) === target.dataset.crmPipelineTeam
                );
            }
            if (action === A.QUICK_CREATE) {
                const groupId = target.closest(".o_kanban_group")?.dataset.id;
                const group = target.matches(NEW_BUTTON)
                    ? this.crmNewGroup
                    : this.crmCurrentRoot?.groups?.find(({ id }) => id === groupId);
                return this.crmQuickCreateFacts(group?.value);
            }
            return this.crmCardFacts(action, target);
        }

        crmCardIndex = computed(() => {
            const root = this.crmCanRender && !this.model.useSampleModel && this.crmCurrentRoot;
            if (root?.isGrouped && root.crmRecordsById) {
                return root.crmRecordsById();
            }
            return new Map(root ? root.records.map((record) => [record.id, record]) : []);
        });

        crmPendingCardIndex = computed(() => {
            const cards = this.crmHelperReason
                ? this.model.crmRecoveryCards
                : this.crmCurrentRoot?.crmPendingCards;
            return new Map(cards?.map((record) => [record.id, record]));
        });

        crmCardRecord(target) {
            const cardId =
                target.dataset.crmSalespersonCard ??
                target.closest(".o_kanban_record[data-id]")?.dataset.id;
            return cardId && this.crmCardIndex().get(cardId);
        }

        crmIsCurrentLead(record) {
            const { crmOffline } = this.env;
            return (
                record?.resId > 0 &&
                !record.crmPlaceholder &&
                crmOffline.secureContext &&
                crmOffline.canUseSavedData() &&
                !crmOffline.isLeadRevoked(record.resId) &&
                this.crmCardIndex().get(record.id) === record
            );
        }

        crmCardOpensLead() {
            const {
                forceGlobalClick,
                archInfo: { openAction, canOpenRecords },
            } = this.props;
            return opensCrmKanbanLead({ forceGlobalClick, openAction, canOpenRecords });
        }

        canCheckLeadMembership(id) {
            const { crmOffline, config } = this.env;
            const controller = crmOffline.action.currentController;
            const { canOpenRecords, openAction } = this.props.archInfo;
            return (
                canOpenRecords &&
                !openAction &&
                !this.env.inDialog &&
                !controller?.virtual &&
                isCrmPipelineAction(controller?.action, config.actionId) &&
                crmOffline.isLeadMembershipUnresolved(id, this.crmLoaded()?.token)
            );
        }

        crmCardFacts(action, target) {
            const record = this.crmCardRecord(target);
            if (
                action === A.PENDING_LEAD &&
                target.matches(`${PENDING_ARTICLE},button[data-crm-offline-action='pending_lead']`)
            ) {
                const cardId = target.closest(".o_kanban_record[data-id]")?.dataset.id;
                const pendingCard = record || this.crmPendingCardIndex().get(cardId);
                if (pendingCard?.crmPlaceholder) {
                    const pendingMoveKey = pendingCard.crmPendingMove?.key;
                    return {
                        pendingCreate: true,
                        placeholder: pendingCard.crmPlaceholder,
                        ...(pendingMoveKey && { pendingMoveKey }),
                    };
                }
            }
            if (!record?.resId || record.crmPlaceholder) {
                return;
            }
            if (action === A.LEAD) {
                if (this.crmCardOpensLead() && this.crmIsCurrentLead(record)) {
                    const checkLeadMembership =
                        target.matches("article.o_kanban_record") &&
                        this.canCheckLeadMembership(record.resId);
                    return {
                        leadId: record.resId,
                        ...(checkLeadMembership && { checkLeadMembership }),
                    };
                }
                return;
            }
            const root = this.crmCurrentRoot;
            if (
                action === A.STAGE_DRAG &&
                root.groupByField?.name === "stage_id" &&
                !root.isDomainSelected
            ) {
                return {
                    ...root.crmStageMoveFacts([record]),
                    pendingStateAction: this.env.crmOffline.hasPendingStateAction([record.resId]),
                };
            }
            if (
                action === A.KANBAN_SALESPERSON &&
                (target.dataset.crmSalespersonCard || target.matches(CRM_KANBAN_ASSIGN_SELECTOR))
            ) {
                return this.crmSalespersonFacts(record);
            }
            if (action === A.KANBAN_PRIORITY) {
                return this.crmFieldFacts(record, "priority");
            }
        }

        crmFieldFacts(record, field, choiceId) {
            const { crmOffline } = this.env;
            return {
                canWrite:
                    this.model.crmCanEdit &&
                    Boolean(record.activeFields[field]) &&
                    !record._isReadonly(field),
                recordKnown:
                    Boolean(record.resId) &&
                    !record.crmPlaceholder &&
                    !crmOffline.isLeadRevoked(record.resId),
                pendingStateAction: crmOffline.hasPendingStateAction([record.resId]),
                ...(field === "user_id" && {
                    salespeopleSaved:
                        this.crmCardIndex().get(record.id) === record &&
                        this.crmSavedSalespeople.some(
                            ({ id }) => choiceId === undefined || choiceId === id
                        ),
                }),
            };
        }

        crmSalespersonFacts(record, choiceId) {
            const { crmOffline, searchModel } = this.env;
            const facts = this.crmFieldFacts(record, "user_id", choiceId);
            return {
                ...facts,
                ...(choiceId !== undefined && { values: { user_id: choiceId } }),
                recordKnown:
                    facts.recordKnown &&
                    crmOffline.canUseSavedData() &&
                    (searchModel?.getSavedPipeline?.()?.leadIds?.includes(record.resId) ||
                        crmOffline.state.leadIds.has(record.resId)),
            };
        }

        crmQuickCreateFacts(stageId) {
            const { actionId } = this.env.config;
            const root = this.crmDegraded ? this.crmCurrentRoot : this.model.root;
            const group =
                stageId &&
                root?.groupByField?.name === "stage_id" &&
                root.groups.find(({ value }) => value === stageId);
            const pipeline = group && this.env.searchModel?.getSavedPipeline?.();
            return {
                canWrite: Boolean(
                    group && this.canCreate && this.canQuickCreate && !this.props.readonly
                ),
                quickCreateViewSaved: Boolean(
                    this.quickCreateState.view &&
                        this.offlinePlugin.isAvailableOffline(actionId, "kanban_quick_create")
                ),
                columnSaved: Boolean(
                    group &&
                        !group.isFolded &&
                        !this.model.useSampleModel &&
                        this.crmCanRender &&
                        pipeline?.viewType === "kanban" &&
                        pipeline.actionId === actionId &&
                        (root.context.default_team_id || false) === pipeline.teamId &&
                        pipeline.extent?.columns.some(({ value }) => value === stageId)
                ),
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
            const group =
                this.quickCreateState.isOpen &&
                root?.groups?.find(({ id }) => id === this.quickCreateState.id);
            const stageId = kwargs.context.default_stage_id;
            if (
                !ids.length &&
                stageId &&
                group?.value === stageId &&
                group.groupByField.name === "stage_id"
            ) {
                return { action: A.QUICK_CREATE, ...this.crmQuickCreateFacts(stageId) };
            }
            const field = Object.keys(values).length === 1 && Object.keys(values)[0];
            const action =
                field === "priority"
                    ? A.KANBAN_PRIORITY
                    : field === "user_id"
                    ? A.KANBAN_SALESPERSON
                    : null;
            const record =
                action && ids.length === 1 && root?.records.find(({ resId }) => resId === ids[0]);
            if (!record) {
                return facts;
            }
            const controlFacts =
                action === A.KANBAN_SALESPERSON && this.crmDegraded
                    ? this.crmSalespersonFacts(record, values[field])
                    : this.crmFieldFacts(record, field);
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
                return undefined;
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
            return () => {
                active = false;
            };
        }

        crmQuickCreateDecision(group) {
            this.crmQuickCreateVisitLoad();
            return this.env.crmOffline.getCapability(
                A.QUICK_CREATE,
                this.crmQuickCreateFacts(group?.value)
            );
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

        crmMissingLeadSelection = signal(null);

        get crmMissingLead() {
            const selection = this.crmMissingLeadSelection();
            if (
                selection &&
                selection.token === this.model.crmLoad &&
                this.crmIsCurrentLead(selection.record)
            ) {
                return selection;
            }
            return undefined;
        }

        crmLeadActivation = signal(null);

        async openRecord(record, options) {
            const { crmOffline } = this.env;
            const pauseCards =
                crmOffline &&
                (this.uiService.isSmall || crmOffline.isPhoneOrApp()) &&
                !options?.newWindow;
            if (!this.crmDegraded && !pauseCards) {
                this.crmLeadActivation.set(null);
                return super.openRecord(record, options);
            }
            const activation = { pauseCards };
            this.crmLeadActivation.set(activation);
            try {
                if (!this.crmDegraded) {
                    return await this.selectCrmLead(record, options);
                }
                return await this.openSavedCrmLead(record, options, activation);
            } finally {
                if (this.crmLeadActivation() === activation) {
                    this.crmLeadActivation.set(null);
                }
            }
        }

        selectCrmLead(record, { newWindow } = {}) {
            const activeIds = this.model.root.records.map(({ resId }) => resId);
            return this.props.selectRecord(record.resId, { activeIds, newWindow });
        }

        async openSavedCrmLead(record, options, activation) {
            const { crmOffline } = this.env;
            if (!this.crmCardOpensLead()) {
                crmOffline.announce("needs_connection", { navigation: true });
                return;
            }
            if (!this.crmIsCurrentLead(record)) {
                const { reason } = crmOffline.getCapability(A.LEAD, {
                    pendingCreate: Boolean(record.crmPlaceholder),
                });
                crmOffline.announce(reason, { navigation: true });
                return;
            }
            const { token } = this.crmLoaded();
            const { resId } = record;
            const controller = crmOffline.action.currentController;
            const action = controller?.action;
            const isSelectionCurrent = () =>
                activation === this.crmLeadActivation() &&
                crmOffline.action.currentController === controller &&
                controller?.action === action &&
                token === this.model.crmLoad &&
                crmOffline.isLoadCurrent(token) &&
                this.crmIsCurrentLead(record);
            let saved = crmOffline.isLeadSaved(resId);
            if (!saved && crmOffline.isLeadMembershipUnresolved(resId, token)) {
                saved = await crmOffline.hasSavedLeadSnapshot(resId, token);
                if (!isSelectionCurrent()) {
                    return;
                }
                if (saved === undefined) {
                    if (!crmOffline.state.reason && !crmOffline.state.navigationReason) {
                        crmOffline.announce("held_read", { navigation: true });
                    }
                    return;
                }
            }
            if (saved === false) {
                crmOffline.announce("not_saved", { navigation: true });
                this.crmMissingLeadSelection.set({ token, record });
                return;
            }
            const activeIds = Array.from(this.crmCardIndex().values(), ({ resId }) => resId);
            const opening = openCrmBootPipelineLead(crmOffline, resId, {
                ...options,
                activeIds,
                isSelectionCurrent,
            });
            if (!opening || ((await opening) === false && isSelectionCurrent())) {
                return activation.pauseCards
                    ? this.selectCrmLead(record, options)
                    : super.openRecord(record, options);
            }
        }
    },
    ControlPanel: CrmControlPanel,
    Model: CrmKanbanModel,
    Renderer: class extends CrmKanbanRenderer {
        setup() {
            super.setup();
            const kanban = this.env.crmKanbanController;
            if (kanban && this.env.config.actionXmlId === PIPELINE) {
                const confirmRender = () => {
                    const loaded = kanban.crmLoaded();
                    if (
                        loaded?.token &&
                        loaded.token.kanbanRenderedRoot !== loaded.root &&
                        loaded.root.id === this.props.list.id
                    ) {
                        kanban.model.confirmCrmPipelineRender(loaded.token, loaded.root);
                        kanban.finishFirstRender?.();
                    }
                };
                onMounted(confirmRender);
                onPatched(confirmRender);
            }
        }
    },
    SearchModel: CrmSearchModel,
    buttonTemplate: "crm.Kanban.Buttons",
};

registry.category("views").add("crm_kanban", crmKanbanView);
