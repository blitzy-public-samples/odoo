import {
    Component,
    onMounted,
    onWillDestroy,
    signal,
    t,
    toRaw,
    useEffect,
    useProps,
} from "@odoo/owl";
import { CRM_OFFLINE_ACTIONS, CRM_OFFLINE_STATUS } from "@crm/offline/crm_offline_capabilities";
import { crmOfflineReasons } from "@crm/offline/crm_offline_reasons";
import { Dialog } from "@web/core/dialog/dialog";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { isFocusable } from "@web/core/utils/ui";
import { getFormattedRecord, KanbanRecord } from "@web/views/kanban/kanban_record";

const PENDING_OPENER = "button[data-crm-offline-action='pending_lead']";
const PREVIEW_FIELDS = ["stage_id", "email_from", "phone", "expected_revenue", "priority"];

export function opensCrmKanbanLead({ forceGlobalClick, openAction, canOpenRecords }) {
    return canOpenRecords && !openAction && !forceGlobalClick;
}

class PendingKanbanLeadDialog extends Component {
    static template = "crm.PendingKanbanLeadDialog";
    static components = { Dialog };

    props = useProps({
        close: t.function(),
        isPending: t.function(),
        isAwaitingMoveTarget: t.function(),
        readLead: t.function(),
        moveToStage: t.function(),
        restoreFocus: t.function(),
    });
    reasons = crmOfflineReasons;
    moving = signal(false);
    refusal = signal("");
    backRef = signal.ref();
    modalRef = signal.ref();

    setup() {
        onMounted(() => {
            const modal = this.modalRef();
            const title = modal.querySelector(".modal-title");
            title.id = `crm_pending_lead_title_${this.env.dialogData.id}`;
            modal.setAttribute("aria-labelledby", title.id);
        });
        onWillDestroy(() => {
            const restoreFocus = this.props.restoreFocus;
            requestAnimationFrame(restoreFocus);
        });
        useEffect(() => {
            if (!this.props.isPending()) {
                void this.props.close();
            }
        });
    }

    pendingLead() {
        return this.props.readLead();
    }

    async moveToStage(groupId, button) {
        if (this.moving()) {
            return;
        }
        this.moving.set(true);
        this.refusal.set("");
        const hadFocus = document.activeElement === button;
        try {
            await this.props.moveToStage(groupId);
            if (
                hadFocus &&
                [button, document.body].includes(document.activeElement) &&
                !this.pendingLead()?.targets.some(({ id }) => id === groupId)
            ) {
                this.backRef()?.focus();
            }
        } catch (error) {
            if (!(error instanceof OfflineUnavailableError)) {
                throw error;
            }
            this.refusal.set(error.message);
        } finally {
            this.moving.set(false);
        }
    }
}

export class CrmKanbanRecord extends KanbanRecord {
    static template = "crm.KanbanRecord";

    setup() {
        super.setup();
        const { crmOffline, crmKanbanController } = this.env;
        if (!crmKanbanController) {
            return;
        }
        let markedCard;
        useEffect(() => {
            const card = crmOffline.isDegraded() && this.rootRef();
            const action = card && !this.isPendingCreate() && this.getCardOfflineAction();
            if (markedCard && (markedCard !== card || !action)) {
                delete markedCard.dataset.crmOfflineAction;
            }
            if (action && action !== card.dataset.crmOfflineAction) {
                card.dataset.crmOfflineAction = action;
            }
            markedCard = action ? card : undefined;
        });
    }

    getCardOfflineAction() {
        const { crmOffline, crmKanbanController } = this.env;
        const { record } = this.props;
        if (!crmKanbanController || record.model.useSampleModel) {
            return;
        }
        if (!opensCrmKanbanLead(this.props)) {
            return CRM_OFFLINE_ACTIONS.CONNECTION_ACTION;
        }
        if (!crmOffline.isLeadSaved(record.resId) && crmKanbanController.crmIsCurrentLead(record)) {
            return CRM_OFFLINE_ACTIONS.RECOVERY;
        }
    }

    isPendingCreate() {
        return Boolean(toRaw(this.props.record).crmPlaceholder);
    }

    get pendingPreviewStatusId() {
        return `crm_pending_preview_status_${this.props.record.crmPlaceholder}`;
    }

    usesStageDrag(degraded) {
        const { crmKanbanController } = this.env;
        return (
            (degraded || crmKanbanController?.uiService.isSmall) &&
            this.props.canResequence &&
            this.props.groupByField?.name === "stage_id" &&
            (degraded || !this.props.record.context.forecast_field)
        );
    }

    isLeadWithheld() {
        const crm = this.env.crmOffline;
        return Boolean(
            crm && ((crm.owner && !crm.ownerActive) || crm.isLeadRevoked(this.props.record.resId))
        );
    }

    canShowJournalState() {
        const crm = this.env.crmOffline;
        return (
            crm?.ownerActive &&
            !crm.state.checking &&
            !crm.state.awaitingScope &&
            !this.isLeadWithheld()
        );
    }

    pendingEntry(record = this.props.record, moveKey = record.crmPendingMove?.key) {
        const { crmPlaceholder, model } = record;
        const crm = this.env.crmOffline;
        if (
            !crmPlaceholder ||
            !model.crmLoad ||
            !this.canShowJournalState() ||
            !crm.isLoadCurrent(model.crmLoad)
        ) {
            return;
        }
        const capability = crm.getCapability("pending_lead", { saved: true, pendingCreate: true });
        if (capability.status === "supported_read") {
            return moveKey ? crm.hasPendingPreviewMove(moveKey) : crm.pendingCreate(crmPlaceholder);
        }
    }

    pendingLead(record = this.props.record, entry = this.pendingEntry(record)) {
        if (!entry || !record.crmPlaceholderValues) {
            return;
        }
        const values = record.crmPlaceholderValues;
        const data = {
            email_from: values.email_from,
            phone: values.phone,
            expected_revenue: values.expected_revenue,
            priority: values.priority,
            stage_id: record.data.stage_id,
            company_currency: record.data.company_currency,
        };
        const fieldNames = PREVIEW_FIELDS.filter(
            (field) => record.fields[field] && data[field] != null && data[field] !== false
        );
        const formatted = getFormattedRecord({ data, fields: record.fields, fieldNames });
        return {
            name: String(values.name ?? record.data.name ?? ""),
            fields: fieldNames.map((key) => ({
                key,
                label: record.fields[key].string,
                value: String(formatted[key].value ?? ""),
            })),
        };
    }

    offlineStatus(isPendingCreate, degraded, pendingLead) {
        const { crmOfflineState: state } = this.props.record;
        const crm = this.env.crmOffline;
        if (!state || !this.canShowJournalState()) {
            return;
        }
        const visible = isPendingCreate
            ? pendingLead
            : degraded || crm.isPhoneOrApp() || crm.getStatus().visible;
        if (visible) {
            const refused = state === "rejected";
            return {
                text: refused ? crmOfflineReasons.not_sent : crmOfflineReasons.pending,
                refused,
            };
        }
    }

    hasPendingStageMove(record) {
        return (
            Boolean(record.crmPendingMove) ||
            this.env.crmOffline
                .getTargetEntries([record.crmPlaceholder])
                .some(({ state, route }) => state === "pending" && route.action === "move")
        );
    }

    pendingStageTargets(root, record) {
        const source = record.group;
        if (
            this.hasPendingStageMove(record) ||
            (!this.env.crmOffline.isPhoneOrApp() && !this.env.crmOffline.isDegraded()) ||
            !this.props.canResequence ||
            this.props.readonly ||
            root?.groupByField?.name !== "stage_id" ||
            root.isDomainSelected ||
            root.context.forecast_field ||
            !root.groups.includes(source)
        ) {
            return [];
        }
        const crm = this.env.crmOffline;
        return root.groups.filter(({ value }) => {
            if (!value || value === source.value) {
                return false;
            }
            const facts = root.crmStageMoveFacts([record], [value], record.crmPlaceholder);
            return (
                crm.getCapability(CRM_OFFLINE_ACTIONS.PENDING_STAGE_MOVE, facts).status ===
                CRM_OFFLINE_STATUS.PROTECTED_WRITE
            );
        });
    }

    restorePendingFocus(board, placeholder, opener) {
        if (!board?.isConnected || ![document.body, opener].includes(document.activeElement)) {
            return;
        }
        const liveOpener = board.querySelector(
            `.o_kanban_record[data-id="${CSS.escape(placeholder)}"] ${PENDING_OPENER}`
        );
        const recoveryControls = board.querySelectorAll(
            ".o_crm_offline_helper [data-available-offline]:is(button,a[href]), " +
                ".o_crm_offline_status_actions button[data-available-offline]"
        );
        const target = [
            liveOpener,
            ...recoveryControls,
            board.querySelector(".o-kanban-button-new"),
        ].find(
            (element) =>
                element &&
                isFocusable(element) &&
                !element.closest("[aria-disabled='true'],[aria-hidden='true']") &&
                getComputedStyle(element).visibility === "visible"
        );
        if (target) {
            target.focus({ preventScroll: true });
            target.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
    }

    openPendingLead() {
        const { crmPlaceholder, model } = this.props.record;
        if (!this.pendingEntry()) {
            return;
        }
        const card = this.rootRef();
        const board = card?.closest(".o_kanban_view");
        const opener = card?.querySelector(PENDING_OPENER);
        opener?.focus({ preventScroll: true });
        const { root, crmLoad } = model;
        const crm = this.env.crmOffline;
        const isCurrent = () =>
            model.root === root && model.crmLoad === crmLoad && crm.isLoadCurrent(crmLoad);
        const findMoveKey = () => {
            const replay = model.crmReplay;
            if (replay && model._isCrmReplayScope(replay)) {
                for (const [key, parent] of replay.moves) {
                    if (parent.key === crmPlaceholder) {
                        return key;
                    }
                }
            }
        };
        const isAwaitingMoveTarget = () => {
            const key = isCurrent() && findMoveKey();
            return (
                key &&
                crm
                    .getTargetEntries([crmPlaceholder])
                    .some((entry) => entry.key === key && entry.state === "pending")
            );
        };
        const readCurrent = () => {
            if (!isCurrent()) {
                return;
            }
            const matches = (record) => record.crmPlaceholder === crmPlaceholder;
            const record = model._getCrmOverlayRoot(crmLoad)
                ? root.records.find(matches) ?? root.crmPendingCards?.find(matches)
                : model.crmRecoveryCards.find(matches);
            const moveKey =
                record?.crmPendingMove?.key ??
                (crm.pendingCreate(crmPlaceholder) ? undefined : findMoveKey());
            const entry = record && this.pendingEntry(record, moveKey);
            if (entry) {
                return {
                    entry,
                    record,
                    targets: moveKey ? [] : this.pendingStageTargets(root, record),
                };
            }
        };
        this.dialog.add(
            PendingKanbanLeadDialog,
            {
                isPending: () =>
                    isCurrent() &&
                    (crm.getReviewEntry(crmPlaceholder)?.state === "pending" ||
                        crm.hasPendingPreviewMove(findMoveKey()) ||
                        isAwaitingMoveTarget()),
                isAwaitingMoveTarget,
                restoreFocus: () => this.restorePendingFocus(board, crmPlaceholder, opener),
                readLead: () => {
                    const current = readCurrent();
                    if (current) {
                        const { entry, record, targets } = current;
                        return { ...this.pendingLead(record, entry), targets };
                    }
                },
                moveToStage: (groupId) => {
                    const current = readCurrent();
                    if (current?.targets.some(({ id }) => id === groupId)) {
                        return root.moveRecords([current.record.id], null, groupId);
                    }
                    crm.announce("not_available");
                },
            },
            { rootRef: this.rootRef }
        );
    }

    getCardClasses(isPendingCreate, degraded, status) {
        if (!isPendingCreate) {
            let classes = super.getCardClasses();
            if (degraded && !this.props.record.model.useSampleModel) {
                const { crmOffline, crmKanbanController } = this.env;
                const { record } = this.props;
                const cardClasses = classes
                    .split(" ")
                    .filter((name) => name !== "o_disabled_offline");
                const canOpen = crmKanbanController
                    ? opensCrmKanbanLead(this.props) && crmKanbanController.crmIsCurrentLead(record)
                    : Boolean(status) || crmOffline.isLeadSaved(record.resId);
                if (!canOpen) {
                    cardClasses.push("o_disabled_offline");
                }
                classes = cardClasses.join(" ");
            }
            return status ? `${classes} flex-column` : classes;
        }
        const classes = `o_card_record d-flex flex-column o_kanban_record ${this.props.archInfo.cardClassName}`;
        const canMove =
            this.props.canResequence &&
            this.props.groupByField?.name === "stage_id" &&
            !this.hasPendingStageMove(this.props.record);
        return canMove ? `${classes} o_draggable` : classes;
    }

    triggerAction(params) {
        if (this.isLeadWithheld()) {
            return;
        }
        if (!this.isPendingCreate()) {
            if (
                this.env.crmKanbanController?.crmDegraded &&
                (params.type !== "open" || !opensCrmKanbanLead(this.props))
            ) {
                this.env.crmOffline.announce("needs_connection");
                return;
            }
            return super.triggerAction(params);
        }
        if (params.type === "open") {
            return this.openPendingLead();
        }
        if (this.pendingLead()) {
            this.env.crmOffline.announce("pending_create");
        }
    }

    onGlobalClick(ev, newWindow) {
        if (this.isPendingCreate()) {
            ev.preventDefault();
            return;
        }
        if (this.isLeadWithheld()) {
            return;
        }
        const { crmKanbanController, crmOffline } = this.env;
        if (
            crmKanbanController?.crmDegraded &&
            !ev.target.closest(this.constructor.CANCEL_GLOBAL_CLICK)
        ) {
            const stockOpening = opensCrmKanbanLead(this.props);
            if (!stockOpening || !crmKanbanController.crmIsCurrentLead(this.props.record)) {
                ev.preventDefault();
                ev.stopPropagation();
                crmOffline.announce(stockOpening ? "not_saved" : "needs_connection", {
                    navigation: true,
                });
                return;
            }
        }
        return super.onGlobalClick(ev, newWindow);
    }

    onTouchStart() {
        if (this.env.crmOffline?.isDegraded() && this.props.groupByField?.name !== "stage_id") {
            return;
        }
        if (!this.isPendingCreate() && !this.isLeadWithheld()) {
            super.onTouchStart();
        }
    }
}
