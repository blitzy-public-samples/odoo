import {
    computed,
    onMounted,
    onPatched,
    onWillDestroy,
    onWillUpdateProps,
    signal,
    untrack,
    useEffect,
    useListener,
} from "@odoo/owl";
import { CrmKanbanRecordQuickCreate } from "@crm/offline/crm_kanban_quick_create";
import { CrmKanbanRecord, getCrmKanbanCardState } from "@crm/offline/crm_kanban_record";
import { CRM_OFFLINE_ACTIONS, CRM_OFFLINE_STATUS } from "@crm/offline/crm_offline_capabilities";
import { formatUnsavedCount } from "@crm/offline/crm_offline_reasons";
import { CrmColumnProgress } from "./crm_column_progress";
import { RottingKanbanHeader } from "@mail/js/rotting_mixin/rotting_kanban_header";
import { RottingKanbanRenderer } from "@mail/js/rotting_mixin/rotting_kanban_renderer";
import { browser } from "@web/core/browser/browser";
import { shallowEqual } from "@web/core/utils/objects";
import { getGroupServerValue } from "@web/model/relational_model/utils";
import { useSubEnv } from "@web/owl2/utils";

const PENDING_LEAD_BUTTON = "button[data-crm-offline-action='pending_lead']";
const CARDS_PER_COLUMN_PER_FRAME = 4;
const CARD_CONTROLS =
    "a,button,input,select,textarea,.dropdown,[role=button],[contenteditable=true]";
const DRAG_TOLERANCE = 10;
const TOUCH_DRAG_DELAY = 300;

class CrmKanbanHeader extends RottingKanbanHeader {
    static components = {
        ...RottingKanbanHeader.components,
        ColumnProgress: CrmColumnProgress,
    };

    get hasTooltip() {
        return !this.env.crmOffline?.isDegraded() && super.hasTooltip;
    }
}

export class CrmKanbanRenderer extends RottingKanbanRenderer {
    static template = "crm.KanbanRenderer";
    static components = {
        ...RottingKanbanRenderer.components,
        KanbanHeader: CrmKanbanHeader,
        KanbanRecord: CrmKanbanRecord,
        KanbanRecordQuickCreate: CrmKanbanRecordQuickCreate,
    };

    setup() {
        super.setup();
        useSubEnv({
            crmKanbanCardState: computed(() => getCrmKanbanCardState(this.env), {
                equals: shallowEqual,
            }),
        });
        onWillUpdateProps(({ list, progressBarState }) => {
            const crm = this.env.crmOffline;
            if (!crm || crm.isDegraded() || crm.isPhoneOrApp()) {
                return;
            }
            if (
                !list.isGrouped ||
                list.id === this.props.list.id ||
                list !== list.model.root ||
                list.model.useSampleModel ||
                !progressBarState
            ) {
                return;
            }
            const load = list.model.crmLoad;
            if (
                load?.pipeline &&
                load.rendered &&
                load.networkRendered &&
                !Object.keys(progressBarState.activeBars).length
            ) {
                for (const group of list.groups) {
                    if (!group.isFolded) {
                        progressBarState.getGroupInfo(group);
                    }
                }
            }
        });
        useListener(this.rootRef, "focusin", ({ target }) => {
            if (target.matches(".o_kanban_record")) {
                target.querySelector(PENDING_LEAD_BUTTON)?.focus();
            }
        });
        useListener(this.rootRef, "keydown", (ev) => {
            if (ev.key === " " && ev.target.matches(PENDING_LEAD_BUTTON)) {
                ev.stopPropagation();
            }
        });
        this.crmCardLimit = signal(0);
        const { crmKanbanController } = this.env;
        let frame;
        let busyRoot;
        const isMountPaused = () => crmKanbanController?.crmLeadActivation()?.pauseCards;
        const cancelCardMount = () => {
            if (frame !== undefined) {
                browser.cancelAnimationFrame(frame);
                frame = undefined;
            }
        };
        const isCurrent = (list) =>
            crmKanbanController.crmCanRender && crmKanbanController.crmCurrentRoot?.id === list.id;
        const mountNextCards = () => {
            const { list } = this.props;
            const limit = this.crmCardMountLimit();
            const cold = this.isColdCardMount;
            const more =
                limit &&
                list.groups.some((group) => !group.isFolded && group.list.records.length > limit) &&
                (!cold || isCurrent(list));
            const nextBusyRoot = cold && more ? this.rootRef() : undefined;
            if (busyRoot !== nextBusyRoot) {
                busyRoot?.removeAttribute("aria-busy");
                nextBusyRoot?.setAttribute("aria-busy", "true");
                busyRoot = nextBusyRoot;
            }
            if (!more || frame !== undefined || isMountPaused()) {
                return;
            }
            frame = browser.requestAnimationFrame(() => {
                frame = undefined;
                if (isMountPaused()) {
                    return;
                }
                if (cold && this.props.list !== list) {
                    mountNextCards();
                } else if (!cold || isCurrent(list)) {
                    this.crmCardLimit.set(
                        limit < CARDS_PER_COLUMN_PER_FRAME
                            ? CARDS_PER_COLUMN_PER_FRAME
                            : limit + CARDS_PER_COLUMN_PER_FRAME
                    );
                }
            });
        };
        onMounted(mountNextCards);
        onPatched(mountNextCards);
        let paused = false;
        useEffect(() => {
            const opening = Boolean(isMountPaused());
            if (opening) {
                cancelCardMount();
            } else if (paused) {
                untrack(mountNextCards);
            }
            paused = opening;
        });
        onWillDestroy(cancelCardMount);

        const dragRoot = computed(() => {
            const crm = this.env.crmOffline;
            if (
                crm &&
                (crm.isDegraded() ||
                    (this.uiService.isSmall &&
                        this.isCrmPipeline() &&
                        this.props.list.groupByField?.name === "stage_id"))
            ) {
                return this.rootRef();
            }
        });
        const dragWindow = () => dragRoot() && window;
        useListener(dragWindow, "pointerdown", (ev) => this.onDragPointerDown(ev), {
            capture: true,
        });
        useListener(
            dragWindow,
            "pointermove",
            (ev) => {
                const touch = this.stageTouch;
                if (touch?.root && ev.pointerId === touch.pointerId) {
                    this.updateTouchStageTarget(ev.clientX, ev.clientY);
                }
                this.checkRefusedDrag(ev);
            },
            { capture: true, passive: true }
        );
        useListener(dragWindow, "pointerup", (ev) => this.onDragPointerUp(ev), { capture: true });
        useListener(
            dragWindow,
            "pointercancel",
            (ev) => {
                if (this.refusedDrag?.pointerId === ev.pointerId) {
                    this.refusedDrag = null;
                }
            },
            { capture: true }
        );
        useListener(
            dragWindow,
            "click",
            (ev) => {
                if (
                    this.refusedDrag?.released &&
                    ev.detail &&
                    this.rootRef()?.contains(ev.target)
                ) {
                    this.refusedDrag = null;
                    ev.preventDefault();
                    ev.stopImmediatePropagation();
                }
            },
            { capture: true, passive: false }
        );
        useListener(
            () => this.nonStageDragRefusal && dragRoot(),
            "touchmove",
            (ev) => {
                if (
                    ev.cancelable &&
                    ev.touches.length === 1 &&
                    this.refusedDrag?.refused &&
                    this.refusedDrag.card.contains(ev.target)
                ) {
                    ev.preventDefault();
                }
            },
            { capture: true, passive: false }
        );
        useListener(dragRoot, "scroll", () => this.checkTouchStageTarget(), { passive: true });
        useEffect(() => {
            if (!dragRoot()) {
                return;
            }
            return () => {
                this.refusedDrag = null;
                if (this.stageTouch?.root) {
                    this.setTouchStageTarget(null);
                    this.stageTouch.root.classList.remove("o_crm_touch_stage_drag");
                } else {
                    this.stageTouch = null;
                }
            };
        });
    }

    get isColdCardMount() {
        return (
            this.env.config.crmAwaitBootData &&
            this.uiService.isSmall &&
            this.env.crmOffline.state.bootOffline
        );
    }

    crmCardMountLimit() {
        const { crmOffline, crmKanbanController } = this.env;
        const { list } = this.props;
        if (
            crmKanbanController &&
            list.isGrouped &&
            this.isCrmPipeline() &&
            !crmKanbanController.props.state?.modelState &&
            (crmOffline.isPhoneOrApp() || crmOffline.isReadDegraded())
        ) {
            const loaded = crmKanbanController.crmLoaded();
            const source = loaded?.token?.loadedSource?.source;
            if (
                loaded?.root.id === list.id &&
                source &&
                (source !== "network" || crmOffline.isPhoneOrApp())
            ) {
                return (
                    this.crmCardLimit() ||
                    (this.isColdCardMount && source === "disk" ? 1 : CARDS_PER_COLUMN_PER_FRAME)
                );
            }
        }
    }

    onDragPointerDown(ev) {
        if (!ev.isPrimary) {
            return;
        }
        this.refusedDrag = null;
        if (ev.button !== 0 || !(ev.target instanceof Element)) {
            return;
        }
        if (!this.rootRef()?.contains(ev.target)) {
            return;
        }
        this.trackStageTouch(ev);
        if (!this.nonStageDragRefusal || ev.target.closest(CARD_CONTROLS)) {
            return;
        }
        const card = ev.target.closest(".o_kanban_record[data-id]");
        if (card && (ev.pointerType === "mouse" || ev.pointerType === "touch")) {
            this.refusedDrag = {
                card,
                pointerId: ev.pointerId,
                x: ev.clientX,
                y: ev.clientY,
                eligibleAt: ev.timeStamp + (ev.pointerType === "touch" ? TOUCH_DRAG_DELAY : 0),
            };
        }
    }

    checkRefusedDrag(ev) {
        const drag = this.refusedDrag;
        if (!drag || drag.pointerId !== ev.pointerId || drag.refused) {
            return;
        }
        if (!ev.buttons || !drag.card.isConnected) {
            this.refusedDrag = null;
            return;
        }
        if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) >= DRAG_TOLERANCE) {
            const reason = this.nonStageDragRefusal;
            if (!reason || ev.timeStamp < drag.eligibleAt) {
                this.refusedDrag = null;
            } else {
                drag.refused = true;
                this.env.crmOffline.announce(reason);
            }
        }
    }

    onDragPointerUp(ev) {
        const touch = this.stageTouch;
        if (touch?.pointerId === ev.pointerId) {
            touch.released = true;
        }
        const drag = this.refusedDrag;
        if (drag?.pointerId === ev.pointerId) {
            if (drag.refused) {
                drag.released = true;
            } else {
                this.refusedDrag = null;
            }
        }
    }

    trackStageTouch(ev) {
        if (!ev.isPrimary || this.stageTouch?.root) {
            return;
        }
        const card =
            ev.pointerType === "touch" &&
            ev.button === 0 &&
            ev.target.closest(".o_draggable[data-crm-stage-drag]");
        this.stageTouch = card ? { card, pointerId: ev.pointerId } : null;
    }

    touchStageAtPoint(x, y) {
        const { root, source } = this.stageTouch;
        const group = root.ownerDocument.elementFromPoint(x, y)?.closest(".o_kanban_group");
        return group?.parentElement === root &&
            group !== source &&
            !group.classList.contains("o_column_folded")
            ? group
            : null;
    }

    updateTouchStageTarget(x, y) {
        const touch = this.stageTouch;
        if (
            (x === touch.x && y === touch.y) ||
            (touch.drifted && Math.hypot(x - touch.x, y - touch.y) < DRAG_TOLERANCE)
        ) {
            return;
        }
        touch.x = x;
        touch.y = y;
        touch.drifted = false;
        this.setTouchStageTarget(this.touchStageAtPoint(x, y));
    }

    checkTouchStageTarget() {
        const touch = this.stageTouch;
        if (touch?.target && this.touchStageAtPoint(touch.x, touch.y) !== touch.target) {
            touch.drifted = true;
            this.setTouchStageTarget(null);
        }
    }

    setTouchStageTarget(target) {
        const touch = this.stageTouch;
        if (touch.target !== target) {
            touch.target?.classList.remove("o_kanban_hover");
            touch.target = target;
            target?.classList.add("o_kanban_hover");
        }
    }

    get pendingCrmCards() {
        const { list } = this.props;
        const { model } = list;
        const crm = this.env.crmOffline;
        if (
            list.crmPendingCards?.length &&
            list === model.root &&
            model.crmLoad &&
            crm?.isLoadCurrent(model.crmLoad) &&
            !crm.state.checking &&
            !crm.state.awaitingScope &&
            !crm.revokedSelection
        ) {
            return list.crmPendingCards;
        }
        return undefined;
    }

    get savedCrmColumnNotices() {
        const crm = this.env.crmOffline;
        if (!crm?.isDegraded() || !crm.canUseSavedData()) {
            return undefined;
        }
        const { list } = this.props;
        const { crmLoad } = list.model;
        if (
            !list.isGrouped ||
            list !== list.model.root ||
            !crmLoad ||
            !crm.isLoadCurrent(crmLoad)
        ) {
            return undefined;
        }
        const extent = crmLoad.savedExtent ?? this.env.searchModel?.getSavedPipeline?.()?.extent;
        return new Map(
            (extent?.columns ?? []).map(({ value, count, loadedCount }) => [
                JSON.stringify(value),
                formatUnsavedCount(count - loadedCount),
            ])
        );
    }

    crmColumnNotice(group, notices) {
        return notices?.get(JSON.stringify(getGroupServerValue(group.groupByField, group.value)));
    }

    get showNoContentHelper() {
        if (this.pendingCrmCards?.length) {
            return false;
        }
        const { list } = this.props;
        const { crmOffline } = list.model;
        if (
            crmOffline?.isDegraded() &&
            !list.hasData &&
            crmOffline.canUseSavedData() &&
            list === list.model.root
        ) {
            const { crmLoad } = list.model;
            if (
                crmLoad?.savedExtent &&
                crmOffline.isLoadCurrent(crmLoad) &&
                (!list.isGrouped || list.groups.length || !this.canCreateGroup())
            ) {
                return true;
            }
        }
        return super.showNoContentHelper;
    }

    get showEmptyHelpAfterColumns() {
        const { list } = this.props;
        return (
            this.uiService.isSmall &&
            this.env.crmOffline?.isDegraded() &&
            this.isCrmPipeline() &&
            list.isGrouped &&
            list.groups.length > 0 &&
            !list.model.useSampleModel &&
            this.showNoContentHelper
        );
    }

    isCrmPipeline() {
        const { list } = this.props;
        return list.resModel === "crm.lead" && !list.context.forecast_field;
    }

    usesStageOnlyDrag() {
        const crm = this.env.crmOffline;
        return Boolean(
            crm && (crm.isDegraded() || (this.uiService.isSmall && this.isCrmPipeline()))
        );
    }

    get canUseSortable() {
        return super.canUseSortable || Boolean(this.env.crmOffline && this.isCrmPipeline());
    }

    get canMoveRecords() {
        return (
            super.canMoveRecords &&
            (!this.usesStageOnlyDrag() ||
                this.stageDragDecision().status !== CRM_OFFLINE_STATUS.UNAVAILABLE)
        );
    }

    get canResequenceGroups() {
        return !this.usesStageOnlyDrag() && super.canResequenceGroups;
    }

    get nonStageDragRefusal() {
        const { list } = this.props;
        if (
            this.env.crmOffline?.isDegraded() &&
            this.isCrmPipeline() &&
            list.groupByField?.name !== "stage_id" &&
            !list.model.useSampleModel
        ) {
            return "stage_group_required";
        }
        return undefined;
    }

    get stageDragRefusal() {
        if (this.env.crmOffline?.isDegraded()) {
            return (
                this.nonStageDragRefusal ??
                (this.stageDragDecision().reason === "unsafe" ? "unsafe" : undefined)
            );
        }
        return undefined;
    }

    stageDragDecision() {
        const { list, readonly } = this.props;
        const groupBy = list.groupByField?.name;
        if (!this.isCrmPipeline() || groupBy !== "stage_id" || list.isDomainSelected) {
            return { status: CRM_OFFLINE_STATUS.UNAVAILABLE, reason: "not_available" };
        }
        const crm = this.env.crmOffline;
        const canWrite =
            !readonly && !list.fields.stage_id.readonly && list.model.crmCanEdit !== false;
        if (!canWrite || list.model.useSampleModel) {
            return { status: CRM_OFFLINE_STATUS.UNAVAILABLE, reason: "not_available" };
        }
        const stages = crm.isDegraded() && list.crmSavedStageIds?.();
        return crm.getCapability(CRM_OFFLINE_ACTIONS.STAGE_DRAG, {
            groupBy,
            canWrite: !crm.isDegraded() || crm.canUseSavedData(),
            recordKnown: list.groups.some(({ isFolded, records }) => !isFolded && records.length),
            stagesSaved: Boolean(stages?.size),
        });
    }

    sortStart(params) {
        this.stageDragRoot = params.element.hasAttribute("data-crm-stage-drag")
            ? this.rootRef()
            : null;
        const touch = this.stageTouch;
        if (this.stageDragRoot && touch?.card === params.element && !touch.released) {
            touch.root = this.stageDragRoot;
            touch.source = params.group;
            touch.root.classList.add("o_crm_touch_stage_drag");
            this.updateTouchStageTarget(params.x, params.y);
        }
        return super.sortStart(params);
    }

    sortStop(params) {
        const root = this.stageDragRoot;
        if (root) {
            this.stageDragRoot = null;
            this.stageTouch = null;
            root.classList.remove("o_crm_touch_stage_drag");
            for (const column of root.querySelectorAll(":scope > .o_kanban_group.o_kanban_hover")) {
                column.classList.remove("o_kanban_hover");
            }
        }
        return super.sortStop(params);
    }

    sortRecordGroupEnter(params) {
        if (!this.stageTouch?.root) {
            super.sortRecordGroupEnter(params);
        }
    }

    sortRecordGroupLeave(params) {
        if (!this.stageTouch?.root) {
            super.sortRecordGroupLeave(params);
        }
    }

    sortRecordDrop(dataRecordId, params) {
        const touch = this.stageTouch;
        if (touch?.root || this.usesStageOnlyDrag()) {
            const { element, parent, x, y } = params;
            const hitGroup = touch?.root
                ? this.touchStageAtPoint(x, y)
                : element.ownerDocument.elementFromPoint(x, y)?.closest(".o_kanban_group");
            if (
                touch?.root &&
                parent &&
                parent !== touch.source &&
                (!touch.released || parent !== touch.target || parent !== hitGroup)
            ) {
                this.env.crmOffline.announce("not_available");
                return;
            }
            if (!parent || parent !== hitGroup || parent === element.parentElement) {
                parent?.classList.remove("o_kanban_hover");
                return;
            }
            if (
                !this.canMoveRecords ||
                !this.props.list.records.some(({ id }) => id === dataRecordId)
            ) {
                parent.classList.remove("o_kanban_hover");
                this.env.crmOffline.announce(this.stageDragDecision().reason ?? "not_available");
                return;
            }
            parent.classList.add("o_kanban_hover");
        }
        return super.sortRecordDrop(dataRecordId, params);
    }

    sortGroupDrop(dataGroupId, params) {
        if (this.usesStageOnlyDrag()) {
            const crm = this.env.crmOffline;
            crm.announce(crm.isDegraded() ? "needs_connection" : "not_available");
            return;
        }
        return super.sortGroupDrop(dataGroupId, params);
    }

    toggleSelection(record, isRange) {
        if (record && !record.crmPlaceholder) {
            super.toggleSelection(record, isRange);
        }
    }

    toggleRangeSelection(record) {
        const { records } = this.props.list;
        if (!records.some((value) => value.crmPlaceholder)) {
            return super.toggleRangeSelection(record);
        }
        const from = records.indexOf(this.lastCheckedRecord);
        const to = records.indexOf(record);
        if (from < 0 || to < 0) {
            record.toggleSelection();
            return;
        }
        const selected = !record.selected;
        for (const candidate of records.slice(Math.min(from, to), Math.max(from, to) + 1)) {
            if (!candidate.crmPlaceholder) {
                candidate.toggleSelection(selected);
            }
        }
    }
}
