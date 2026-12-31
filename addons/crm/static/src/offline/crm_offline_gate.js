import { onMounted } from "@odoo/owl";
import { _t } from "@web/core/l10n/translation";
import { Popover } from "@web/core/popover/popover";
import { patch } from "@web/core/utils/patch";
import { batched } from "@web/core/utils/timing";
import { getTabableElements } from "@web/core/utils/ui";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
    getCrmOfflineCapability,
} from "./crm_offline_capabilities";
import { getCrmOfflineReason } from "./crm_offline_reasons";

const SURFACE = [
    ".o_action_manager",
    ".o_action",
    ".o_navbar",
    ".o_main_navbar",
    ".o_menu_systray",
    ".o_app_menu_sidebar",
    ".o_burger_menu",
    ".o_home_menu",
    ".o-overlay-container",
    ".o_dialog",
    ".modal-backdrop",
    "[data-crm-offline-surface]",
].join(",");
const KIND = "data-crm-offline-action";
const REFUSAL = "data-crm-offline-refusal";
const REFUSED_KIND = "data-crm-offline-refused-kind";
const PIPELINE_VIEW = "data-crm-pipeline-view";
const PENDING_PREVIEW = "data-crm-pending-preview";
const NOTE_EDITOR = "data-crm-offline-editor";
const REFUSED_NATIVE = "o_crm_offline_refused_native";
const REFUSED_OVERLAY_ENTRY = "o_crm_offline_refused_overlay_entry";
const ANNOTATION_BATCH_SIZE = 64;
const SHORTCUT = "[data-hotkey],[accesskey]";
export const CRM_KANBAN_ASSIGN_SELECTOR =
    ".o_kanban_record .o_field_widget[name=user_id] .o_quick_assign";
const LEAD_RECORDS = ".o_kanban_record:not(button),.o_data_cell,.o_data_row";
const EDITABLE =
    "input:not([type=hidden]),textarea,select,[contenteditable]:not([contenteditable=false])";
const NAVIGATION = `a[href],[data-menu-xmlid],[data-action-id],.o_switch_view,.o_back_button,[${PIPELINE_VIEW}]`;
const NAVIGATION_ACTIONS = new Set([A.SAVED_STATE, A.TEAM, A.LEAD, A.PENDING_LEAD]);
const ASSIGN_IN_CARD = '.o_field_many2one_avatar[name="user_id"] a.o_quick_assign[href="#"]';
export const KANBAN_ASSIGN = `.o_kanban_record ${ASSIGN_IN_CARD}`;
export const ASSIGN_PICKER = ".o_m2o_tags_avatar_field_popover";
const ASSIGN_CHOICE = ".o-autocomplete--input,.o-autocomplete [role=option]:not(.o_loading)";
const EDITABLE_TAG_BADGE =
    '.o_form_view .o_field_widget[name="tag_ids"] .o_tags_input .o_tag.o_badge';
const TAG_UNLINK = `${EDITABLE_TAG_BADGE} a.o_delete[href="#"]`;
export const PENDING_ARTICLE = `article.o_kanban_record:has(button[${KIND}="${A.PENDING_LEAD}"])`;
const MOBILE_COMPANY_MENU = ".o_burger_menu .o_burger_menu_companies";
const DESKTOP_COMPANY_MENU = ".o-overlay-container .o_switch_company_menu_dropdown";
const UNAVAILABLE_SURFACE = [
    ".o_menu_systray",
    ".o_navbar_apps_menu button[data-hotkey=h]",
    ".o_main_navbar .o_menu_sections_more > button",
    MOBILE_COMPANY_MENU,
    DESKTOP_COMPANY_MENU,
    ".o_user_menu_mobile",
    ".o_sidebar_share",
    ".o_switch_view:not([data-crm-pipeline-view])",
    ".o_dialog:has(.modal-body .o_image[data-mimetype]):has(.modal-footer button[data-hotkey='s' i])",
    ".o-overlay-container [data-menu]",
].join(",");
const NAVBAR_RECOVERY_BUTTON = [
    ".o_burger_menu button.o_sidebar_close",
    ".o_main_navbar button.o_mobile_menu_toggle",
    ".o_main_navbar button.o_user_menu",
].join(",");
const RECOVERY = [
    NAVBAR_RECOVERY_BUTTON,
    ".o_form_button_cancel",
    ".o_kanban_quick_create .o_kanban_cancel",
    ".o_dialog .modal-header .btn-close",
    ".o_dialog .modal-header button[data-icon=arrow_back]",
    ".o_app_menu_sidebar .o_sidebar_close",
    ".o-overlay-container .o-dropdown-item[data-menu=logout]",
    ".o_form_view .o_cp_action_menus button[data-hotkey=u]",
].join(",");
const SEMANTIC_CONTROL = [
    `[${KIND}]`,
    SHORTCUT,
    EDITABLE,
    NAVIGATION,
    RECOVERY,
    `${MOBILE_COMPANY_MENU} > .w-100`,
    `:is(${MOBILE_COMPANY_MENU},${DESKTOP_COMPANY_MENU}) .o-checkbox`,
    "button,summary,label[for],[onclick]",
    "[role=button],[role=link],[role=option],[role=tab],[role=switch],[role=checkbox],[role=radio]",
    "[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=searchbox],[role=combobox]",
    ".o-dropdown-item,.dropdown-item,.o_menu_item,.o_app,.o_kanban_record,.o_data_cell,.o_data_row",
    ".o_kanban_load_more,.o_bar_has_records,.o_searchview_facet,.cursor-pointer",
].join(",");
const CONTROL = `${SEMANTIC_CONTROL},[tabindex]:not([tabindex='-1'])`;
const CONTROL_CONTAINER = [
    PENDING_ARTICLE,
    `${EDITABLE_TAG_BADGE}:has(a.o_delete)`,
    `.o_kanban_record:has(${ASSIGN_IN_CARD})`,
    ".o-dropdown-item-unstyled-button:has(button[data-available-offline])",
].join(",");
const AVAILABLE = "data-available-offline";
const STOCK_SAVE = `button.o_form_button_save[${REFUSAL}="change_not_saved"]`;
const MERGE_BUTTON = 'button[name="action_merge"][type="object"]';
const MERGE_DIALOG = `.o_dialog:has(${MERGE_BUTTON})`;
const STOCK_SAVE_DIALOG = `.o_dialog:has(${STOCK_SAVE})`;
const STOCK_LIST_ITEM = ".o-dropdown-item[data-crm-offline-list-action]";
const STOCK_LIST_MENU = `.o-dropdown--menu:has(${STOCK_LIST_ITEM})`;
const NATIVE_REFUSAL_CONTROL =
    `:is(${STOCK_SAVE},${MERGE_DIALOG} ${MERGE_BUTTON},` +
    `${MERGE_DIALOG} .o_field_widget[name=opportunity_ids] button)`;
const NATIVE_REFUSAL = `button.o_disabled_offline:disabled${NATIVE_REFUSAL_CONTROL}`;
const MOBILE_LOGOUT = '.o_user_menu_mobile a[href=""]';
const CONTROL_KINDS = [
    [
        ".o_list_view .o_list_button_add,.o_list_view .o_list_button_save,.o_list_record_selector",
        A.LIST_WRITE,
    ],
    [".o_list_view input,.o_list_view select,.o_list_view textarea", A.LIST_WRITE],
    [".o_searchview,.o_searchview_dropdown,.o_searchview_facet,.o_searchview_input", A.SEARCH],
    [".o_kanban_load_more,.o_pager_next,.o_pager_previous", A.LOAD_MORE],
    [".o_column_progress", A.PROGRESS_FILTER],
    [".o-mail-ActivityMenu .list-group-item", A.UNAVAILABLE_VIEW],
    [".o_m2o_dropdown_option_create,.o_m2o_dropdown_option_create_edit", A.RELATED_CREATE],
    [".o_m2o_dropdown_option_search_more", A.SEARCH],
    [".o_form_button_create", A.FORM_NEW],
    [".o_form_button_save", A.FORM_SAVE],
    ['.o_form_view a[name="action_set_automated_probability"][type="object"]', A.CONNECTION_ACTION],
    [".o_kanban_quick_add,.o_kanban_quick_create .o_kanban_add", A.QUICK_CREATE],
    [".o_kanban_record .o_priority_star", A.KANBAN_PRIORITY],
    [CRM_KANBAN_ASSIGN_SELECTOR, A.KANBAN_SALESPERSON],
    [".o_form_view .o_field_widget[name=priority] .o_priority_star", A.FORM_FIELD],
    [".o_crm_offline_archive", A.ARCHIVE],
    [".o_crm_offline_unarchive", A.UNARCHIVE],
    [".o_crm_offline_delete", A.DELETE],
    [RECOVERY, A.RECOVERY],
];
const NAVIGATION_KEYS = new Set([
    "Tab",
    "Escape",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
]);
const INPUT_KEYS = new Set(["Backspace", "Delete", "Enter", " "]);
let nextDescriptionId = 0;

function controlKind(target) {
    if (target.hasAttribute(KIND)) {
        return target.getAttribute(KIND);
    }
    if (target.matches(".odoo-editor-editable[contenteditable=true]")) {
        const editor = target.closest(`[${NOTE_EDITOR}]`);
        if (editor) {
            return editor.dataset.crmOfflineEditor;
        }
    }
    const kind = CONTROL_KINDS.find(([selector]) => target.closest(selector));
    if (kind) {
        return kind[1];
    }
    if (
        target.matches(KANBAN_ASSIGN) ||
        (target.closest(ASSIGN_PICKER) && target.matches(ASSIGN_CHOICE))
    ) {
        return A.KANBAN_SALESPERSON;
    }
    if (target.matches(TAG_UNLINK)) {
        return A.FORM_FIELD;
    }
    if (target.matches(PENDING_ARTICLE)) {
        return A.PENDING_LEAD;
    }
    if (target.matches(MOBILE_LOGOUT) && target.textContent.trim() === String(_t("Log out"))) {
        return A.RECOVERY;
    }
    if (target.closest(UNAVAILABLE_SURFACE)) {
        return A.UNAVAILABLE_VIEW;
    }
    const input = target.matches("label") ? target.control : target;
    if (
        input?.matches(`${EDITABLE},.o-autocomplete [role=option]`) &&
        input.closest(".o_field_widget[name]")
    ) {
        return input.closest(".o_list_view") ? A.LIST_WRITE : A.FORM_FIELD;
    }
    const app = target.closest(".o_app[data-menu-xmlid]");
    if (app && app.dataset.menuXmlid !== "crm.crm_menu_root") {
        return A.UNAVAILABLE_VIEW;
    }
    if (
        target.matches(NAVIGATION) &&
        !target.closest(".o_menu_systray,.o-dropdown--kanban-record-menu")
    ) {
        return A.SAVED_STATE;
    }
    if (target.matches(LEAD_RECORDS)) {
        return A.LEAD;
    }
    return A.CONNECTION_ACTION;
}

function canActivate(action, status) {
    return (
        status === S.SUPPORTED_READ ||
        status === S.PROTECTED_WRITE ||
        (status === S.LOCAL && (action === A.RECOVERY || action === A.STAGE_DRAG))
    );
}

function refusalMarker(target) {
    if (target.hasAttribute(REFUSAL)) {
        return target;
    }
    return target.matches(".odoo-editor-editable") ? target.closest(`[${REFUSAL}]`) : null;
}

function controlRefusal(decide, target, event, action = controlKind(target)) {
    const markedReason = refusalMarker(target)?.getAttribute(REFUSAL);
    if (markedReason) {
        return markedReason;
    }
    if (
        action === A.STAGE_DRAG &&
        target.closest(`[${REFUSED_KIND}="${A.STAGE_DRAG}"][${REFUSAL}="stage_group_required"]`)
    ) {
        return "stage_group_required";
    }
    const result = decide(action, { target, event }) ?? getCrmOfflineCapability(action);
    if (!result.deferActivation) {
        return canActivate(action, result.status) ? null : result.reason ?? "not_available";
    }
}

const GENERATE_BUTTON = "button.o-dropdown-caret:is([accesskey=c],[data-hotkey=c])";
const NAMED_CONNECTION_ACTION = [
    GENERATE_BUTTON,
    ":is(button,a)[name]:is([type=object],[type=action])",
    "button.o_phone_form_link[title]",
    ".o_lead_mining_menu_choices .o_lead_mining_element",
].join(",");
const ADAPTIVE_GENERATE = `.o_control_panel_main_buttons > ${GENERATE_BUTTON}:nth-child(n + 2 of :not(.d-none,.o_hidden,.o-control-panel-adaptive-dropdown))`;

function hasVisibleBox(target) {
    return target.getClientRects().length > 0 && getComputedStyle(target).visibility === "visible";
}

function isGenerateBehindVisibleMore(target) {
    if (
        !target.matches(ADAPTIVE_GENERATE) ||
        target.style.display === "none" ||
        getComputedStyle(target).visibility !== "visible"
    ) {
        return false;
    }
    const more = target.parentElement.querySelector(
        ":scope > button.o-control-panel-adaptive-dropdown:not([aria-expanded=true])"
    );
    return Boolean(more && hasVisibleBox(more));
}

function controlReasonLabel(target, kind) {
    if (kind !== A.CONNECTION_ACTION || !target.matches(NAMED_CONNECTION_ACTION)) {
        return "";
    }
    const text = target.matches(".oe_stat_button")
        ? [...target.querySelectorAll(".o_stat_text")]
              .filter(hasVisibleBox)
              .map((element) => element.innerText.trim())
              .filter(Boolean)
              .join(" / ")
        : target.innerText.trim();
    const label =
        target.getAttribute("aria-label")?.trim() || text || target.getAttribute("title") || "";
    return label.replace(/\s+/g, " ").trim();
}

export function getCrmOfflineControlReasons(decide) {
    const byKind = new Map();
    const dragRefusal = `[${REFUSAL}][${REFUSED_KIND}="${A.STAGE_DRAG}"]`;
    for (const target of document.querySelectorAll(`${SEMANTIC_CONTROL},${dragRefusal}`)) {
        if (
            !target.closest(SURFACE) ||
            target.closest("[hidden],[inert],[aria-hidden=true]") ||
            (!hasVisibleBox(target) && !isGenerateBehindVisibleMore(target)) ||
            target.matches(`:disabled:not(.o_disabled_offline,[${REFUSAL}="unsafe"])`)
        ) {
            continue;
        }
        const action = controlKind(target);
        const reason = controlRefusal(decide, target, undefined, action);
        if (reason) {
            const kind = refusalMarker(target)?.getAttribute(REFUSED_KIND) ?? action;
            const label = controlReasonLabel(target, kind);
            const key = label ? `${kind}:${label}` : kind;
            if (!byKind.has(key)) {
                byKind.set(key, { label, reasons: new Set() });
            }
            byKind.get(key).reasons.add(reason);
        }
    }
    return Array.from(byKind, ([kind, { label, reasons }]) => ({
        kind,
        ...(label && { label }),
        reasons: [...reasons],
    }));
}

function shortcutKey(event) {
    const { code, key, shiftKey } = event;
    const token = /^(Digit\d|Key[A-Z])$/.test(code) ? code.slice(-1) : key;
    return `${shiftKey ? "shift+" : ""}${token.toLowerCase()}`;
}

function scopedTarget(event) {
    const path = event.composedPath().filter((node) => node instanceof Element);
    if (!path.some((node) => node.matches(SURFACE))) {
        return null;
    }
    if (event.type === "submit") {
        return { target: event.submitter ?? event.target };
    }
    return { target: path.find((node) => node.matches(CONTROL)), origin: path[0] };
}

function stop(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
}

/** The disposer releases this gate's document listeners and restores annotated controls. */
export function installCrmOfflineGate({
    isActive,
    decide,
    announceReason,
    onAllowedActivation,
    markNativeControls = false,
    scheduleIdle,
}) {
    const shareDialog =
        '.o_dialog:has(.modal-body .o_image[data-mimetype]):has(.modal-footer button[data-hotkey="s" i])';
    const shareFooter = `${shareDialog} .modal-footer`;
    const shareCreate = `${shareFooter} button[data-hotkey="s" i]`;
    const shareCancel = `${shareFooter} button[data-hotkey="c" i]`;
    const activityMenu = ".o-dropdown--menu.o-mail-DiscussSystray > .o-mail-ActivityMenu";
    const activityEntry = `${activityMenu} > [name=activityGroups] > span.list-group-item.list-group-item-action:first-of-type`;
    const activityToggle =
        ".o_menu_systray button.o-dropdown[aria-expanded=true]:has(> i[data-icon=schedule])";
    const sidebarItems = ".o_app_menu_sidebar > .o_burger_menu_app";
    const sidebarEntry = `${sidebarItems} > ul > li.o_app[data-menu-xmlid]`;
    const overlayEntries = `${activityEntry},${sidebarEntry}`;
    const homeMenu = ".o_home_menu,.o-dropdown--menu:has(.o_app[data-menu-xmlid])";
    const overlayFocusEntries = `${overlayEntries},:is(${homeMenu}) .o_app[data-menu-xmlid]`;
    const refusalDialog = `${shareDialog},${STOCK_SAVE_DIALOG},${MERGE_DIALOG}`;
    const overlayStatusAnchors =
        `${shareFooter},${activityMenu},${sidebarItems},${homeMenu},` +
        `:is(${STOCK_SAVE_DIALOG},${MERGE_DIALOG}) .modal-footer,${STOCK_LIST_MENU}`;
    const descriptions = new Map();
    let nativePointer;
    const disabledControls = new Map();
    const availabilityMarkers = new Set();
    const shareCancelActions = new Map();
    const overlayStatuses = new Map();
    const overlayEntryAttributes = new Map();
    const assignOrigins = new WeakMap();
    const unpatchPopover = patch(Popover.prototype, {
        setup() {
            super.setup();
            const { target, class: popoverClass } = this.props;
            if (
                isActive() &&
                popoverClass === ASSIGN_PICKER.slice(1) &&
                target.matches(KANBAN_ASSIGN)
            ) {
                onMounted(() => assignOrigins.set(this.ref(), target));
            }
        },
    });

    function getDescription(reason) {
        if (!descriptions.has(reason)) {
            const element = document.createElement("span");
            element.hidden = true;
            element.id = `o_crm_offline_reason_${++nextDescriptionId}`;
            element.textContent = getCrmOfflineReason(reason);
            document.body.append(element);
            descriptions.set(reason, element);
        }
        return descriptions.get(reason).id;
    }

    function restore(target) {
        const previous = disabledControls.get(target);
        if (!previous) {
            return;
        }
        const describedBy = target.getAttribute("aria-describedby");
        const ids = describedBy?.split(/\s+/) ?? [];
        if (ids.includes(previous.id)) {
            const current =
                describedBy === previous.written
                    ? previous.describedBy
                    : ids.filter((id) => id !== previous.id).join(" ");
            if (current) {
                target.setAttribute("aria-describedby", current);
            } else {
                target.removeAttribute("aria-describedby");
            }
        }
        if (previous.markDisabled && target.getAttribute("aria-disabled") === "true") {
            if (previous.disabled === null) {
                target.removeAttribute("aria-disabled");
            } else {
                target.setAttribute("aria-disabled", previous.disabled);
            }
        }
        target.classList.remove(REFUSED_NATIVE, REFUSED_OVERLAY_ENTRY);
        if (previous.addedPointerClass) {
            target.classList.remove("pe-auto");
        }
        disabledControls.delete(target);
    }

    function describe(target, reason) {
        const markDisabled = !target.matches(`article.o_kanban_record[${PENDING_PREVIEW}]`);
        const previous = disabledControls.get(target);
        if (previous?.reason === reason && previous.markDisabled === markDisabled) {
            return;
        }
        restore(target);
        const id = getDescription(reason);
        const describedBy = target.getAttribute("aria-describedby");
        const disabled = target.getAttribute("aria-disabled");
        const written = describedBy ? `${describedBy} ${id}` : id;
        const addedPointerClass =
            target.matches(STOCK_LIST_ITEM) && !target.classList.contains("pe-auto");
        if (addedPointerClass) {
            target.classList.add("pe-auto");
        }
        disabledControls.set(target, {
            reason,
            id,
            describedBy,
            disabled,
            written,
            markDisabled,
            addedPointerClass,
        });
        if (markDisabled) {
            target.setAttribute("aria-disabled", "true");
        }
        target.setAttribute("aria-describedby", written);
    }

    function decideControl(action, { target, event }) {
        const picker = action === A.KANBAN_SALESPERSON && target.closest(ASSIGN_PICKER);
        const source = picker && assignOrigins.get(picker);
        return decide(action, { target: source?.isConnected ? source : target, event });
    }

    function updateDescription(target, event, action) {
        const eventReason = event ? controlRefusal(decideControl, target, event, action) : null;
        if (!event || eventReason) {
            const native = target.matches("button,input,select,textarea");
            const markNative =
                target.matches(NATIVE_REFUSAL_CONTROL) ||
                (markNativeControls &&
                    native &&
                    (event || target.matches(CONTROL)) &&
                    Boolean(target.closest(".o_action")));
            if (
                markNative ||
                (target.matches(SEMANTIC_CONTROL) &&
                    !target.matches(CONTROL_CONTAINER) &&
                    (!native ||
                        target.hasAttribute(PIPELINE_VIEW) ||
                        (action ??= controlKind(target)) === A.UNAVAILABLE_VIEW))
            ) {
                const reason = event
                    ? eventReason
                    : controlRefusal(decideControl, target, undefined, action);
                if (reason) {
                    describe(target, reason);
                    target.classList.toggle(REFUSED_NATIVE, markNative);
                    target.classList.toggle(
                        REFUSED_OVERLAY_ENTRY,
                        target.matches(overlayFocusEntries)
                    );
                    return reason;
                }
            }
        }
        restore(target);
        return eventReason;
    }

    function activeDialog() {
        return [...document.querySelectorAll(".o_dialog:not(.o_inactive_modal)")].at(-1);
    }

    function overlayStatusAnchor(target) {
        const dialog = target?.closest(".o_dialog");
        if (dialog) {
            return dialog.matches(refusalDialog) ? dialog.querySelector(".modal-footer") : null;
        }
        return (
            target?.closest(activityMenu) ??
            target?.closest(".o_app_menu_sidebar")?.querySelector(sidebarItems) ??
            target?.closest(`${homeMenu},${STOCK_LIST_MENU}`)
        );
    }

    function getOverlayStatus(anchor) {
        if (!overlayStatuses.has(anchor)) {
            const status = document.createElement("div");
            status.className =
                "o_crm_offline_overlay_status flex-shrink-0 bg-view text-body px-3 text-break";
            status.setAttribute("role", "status");
            status.setAttribute("aria-live", "polite");
            status.dir = "auto";
            if (anchor.matches(`${homeMenu},${STOCK_LIST_MENU}`)) {
                anchor.prepend(status);
            } else {
                anchor.before(status);
            }
            overlayStatuses.set(anchor, status);
        }
        return overlayStatuses.get(anchor);
    }

    function showOverlayReason(anchor, text) {
        const status = getOverlayStatus(anchor);
        status.classList.add("py-2");
        status.textContent = text;
    }

    function refuse(event, reason, action, target) {
        stop(event);
        const anchor = overlayStatusAnchor(target);
        const text = getCrmOfflineReason(reason);
        if (anchor) {
            showOverlayReason(anchor, text);
        } else {
            announceReason(text, NAVIGATION_ACTIONS.has(action), reason, action);
        }
    }

    function nativeRefusalTarget(event) {
        const origin = isActive() && scopedTarget(event)?.origin;
        const target = origin && origin.closest(NATIVE_REFUSAL);
        return target && target.closest(".o_dialog") === activeDialog() ? target : null;
    }

    function onNativePointer(event) {
        if (!event.isPrimary) {
            return;
        }
        if (event.type === "pointerdown") {
            const target = event.button === 0 && nativeRefusalTarget(event);
            nativePointer = target ? { target, id: event.pointerId } : undefined;
        } else if (event.pointerId === nativePointer?.id) {
            const { target } = nativePointer;
            nativePointer = undefined;
            if (event.type === "pointerup" && nativeRefusalTarget(event) === target) {
                const action = controlKind(target);
                const reason = updateDescription(target, event, action);
                if (reason) {
                    nativePointer = { target, announced: true };
                    refuse(event, reason, action, target);
                }
            }
        }
    }

    function onActivation(event) {
        const scope = isActive() && scopedTarget(event);
        if (!scope) {
            return;
        }
        if (
            event.type === "click" &&
            event.detail &&
            nativePointer?.announced &&
            scope.origin?.closest(NATIVE_REFUSAL) === nativePointer.target
        ) {
            nativePointer = undefined;
            stop(event);
            return;
        }
        if (!scope.target) {
            // Plain elements can still have delegated action handlers.
            event.stopImmediatePropagation();
            return;
        }
        const action = controlKind(scope.target);
        const reason = updateDescription(scope.target, event, action);
        if (reason) {
            refuse(event, reason, action, scope.target);
        } else if (scope.target.matches(":disabled,[aria-disabled=true]")) {
            stop(event);
        } else if (reason === null) {
            onAllowedActivation?.();
        }
    }

    function onShortcut(event) {
        const key = shortcutKey(event);
        const dialog = activeDialog();
        const candidates = [...(dialog ?? document).querySelectorAll(SHORTCUT)].filter((target) => {
            const shortcut = target.getAttribute("data-hotkey") ?? target.getAttribute("accesskey");
            return (
                shortcut.toLowerCase() === key &&
                target.closest(SURFACE) &&
                target.getClientRects().length &&
                getComputedStyle(target).visibility === "visible"
            );
        });
        const target = candidates.length === 1 ? candidates[0] : null;
        const action = target ? controlKind(target) : A.UNAVAILABLE_VIEW;
        const reason = target
            ? updateDescription(target, event, action)
            : getCrmOfflineCapability(action).reason;
        if (reason) {
            const origin = event.target instanceof Element ? event.target : null;
            refuse(event, reason, action, target ?? dialog ?? origin);
            return;
        }
        // Registered commands can outrank a DOM shortcut in the shared hotkey plugin.
        stop(event);
        if (!target.matches(":disabled,[aria-disabled=true]") && !event.repeat) {
            target.focus();
            target.click();
        }
    }

    function activeShareModal() {
        const dialog = activeDialog();
        return dialog?.matches(shareDialog) ? dialog.querySelector(".modal") : null;
    }

    function restoreShareFocus() {
        const focused = document.activeElement;
        if (focused === document.body || focused?.matches(`button:disabled,${shareCreate}`)) {
            const modal = activeShareModal();
            if (modal && (focused === document.body || modal.contains(focused))) {
                modal.focus();
            }
        }
    }

    function keepShareTab(event, refusedEditor) {
        if (event.altKey || event.ctrlKey || event.metaKey) {
            return false;
        }
        const modal = activeShareModal();
        if (!modal) {
            return false;
        }
        const tabStops = getTabableElements(modal);
        const index = tabStops.indexOf(document.activeElement);
        if (index !== -1 && !refusedEditor) {
            return false;
        }
        stop(event);
        const boundary = event.shiftKey ? tabStops.at(-1) : tabStops[0];
        const next =
            index === -1 ? boundary : tabStops[index + (event.shiftKey ? -1 : 1)] ?? boundary;
        (next ?? modal).focus();
        return true;
    }

    function keepActivityTab(event) {
        if (event.altKey || event.ctrlKey || event.metaKey) {
            return false;
        }
        const entry = document.querySelector(`${activityEntry}[tabindex="0"]`);
        const menu = entry?.closest(activityMenu).parentElement;
        if (
            !menu ||
            !hasVisibleBox(entry) ||
            menu.querySelector(".o-navigable,.o-dropdown") ||
            activeDialog()
        ) {
            return false;
        }
        // The open dropdown consumes Tab even when its navigator has no items.
        event.stopImmediatePropagation();
        const focused = document.activeElement;
        if (!event.shiftKey && (focused === document.body || focused?.matches(activityToggle))) {
            event.preventDefault();
            entry.focus();
        }
        return true;
    }

    function onKeydown(event) {
        if (!isActive() || event.isComposing || !event.key || event.getModifierState("AltGraph")) {
            return;
        }
        const scope = scopedTarget(event);
        const mac = /Mac/i.test(navigator.userAgent);
        const accessModifier = mac ? event.ctrlKey : event.altKey;
        const controlModifier = mac ? event.metaKey : event.ctrlKey;
        if (accessModifier && (event.key.length === 1 || /^(Key|Digit)/.test(event.code))) {
            onShortcut(event);
            return;
        }
        const target = scope?.target;
        const editor = scope?.origin?.closest(EDITABLE);
        const noteSubmit =
            event.key === "Enter" && editor && target && controlKind(target) === A.NOTE;
        if (
            controlModifier &&
            !noteSubmit &&
            ["enter", "k", "s"].includes(event.key.toLowerCase())
        ) {
            const action = A.UNAVAILABLE_VIEW;
            refuse(
                event,
                getCrmOfflineCapability(action).reason,
                action,
                activeDialog() ?? scope?.origin
            );
            return;
        }
        if (NAVIGATION_KEYS.has(event.key)) {
            const refusedEditor =
                editor && target && event.key !== "Escape" && updateDescription(target, event);
            if (
                (event.key !== "Tab" ||
                    (!keepShareTab(event, refusedEditor) && !keepActivityTab(event))) &&
                refusedEditor
            ) {
                // Tab must still move focus without selecting an unavailable suggestion.
                event.stopImmediatePropagation();
                if (editor.matches("select") && event.key !== "Tab") {
                    event.preventDefault();
                }
            }
            return;
        }
        if (!target) {
            return;
        }
        const activation = event.key === "Enter" || event.key === " ";
        const edit = editor && (INPUT_KEYS.has(event.key) || event.key.length === 1);
        if (!activation && !edit) {
            return;
        }
        const selectsCard = event.key === " " && target.matches(".o_kanban_record:not(button)");
        const action = selectsCard ? A.STAGE_DRAG : controlKind(target);
        const reason = selectsCard
            ? controlRefusal(decideControl, target, event, action)
            : updateDescription(target, event, action);
        if (reason) {
            refuse(event, reason, action, target);
        } else if (!selectsCard && target.matches(":disabled,[aria-disabled=true]")) {
            stop(event);
        } else if (activation && reason === null) {
            onAllowedActivation?.();
        }
    }

    function syncRecoveryMarkers() {
        for (const target of document.querySelectorAll(
            `${NAVBAR_RECOVERY_BUTTON},${shareCancel}`
        )) {
            if (target.matches(shareCancel) && !shareCancelActions.has(target)) {
                shareCancelActions.set(target, target.getAttribute(KIND));
                target.setAttribute(KIND, A.RECOVERY);
            }
            if (!target.hasAttribute(AVAILABLE)) {
                target.setAttribute(AVAILABLE, "");
                availabilityMarkers.add(target);
            }
        }
    }

    function restoreShareCancel(target) {
        const previous = shareCancelActions.get(target);
        if (target.getAttribute(KIND) === A.RECOVERY) {
            if (previous === null) {
                target.removeAttribute(KIND);
            } else {
                target.setAttribute(KIND, previous);
            }
        }
        shareCancelActions.delete(target);
    }

    function restoreOverlayEntry(target) {
        for (const [name, value] of overlayEntryAttributes.get(target) ?? []) {
            if (target.getAttribute(name) === value) {
                target.removeAttribute(name);
            }
        }
        overlayEntryAttributes.delete(target);
    }

    function makeOverlayEntryTabbable(target) {
        const added = overlayEntryAttributes.get(target) ?? new Map();
        const role = target.matches(activityEntry) ? "button" : "link";
        for (const [name, value] of [
            ["tabindex", "0"],
            ["role", role],
        ]) {
            if (!target.hasAttribute(name)) {
                target.setAttribute(name, value);
                added.set(name, value);
            }
        }
        if (added.size) {
            overlayEntryAttributes.set(target, added);
        }
    }

    function inspect(target) {
        if (target.isConnected && target.matches(CONTROL) && target.closest(SURFACE)) {
            const reason = updateDescription(target);
            if (reason && target.matches(overlayEntries)) {
                makeOverlayEntryTabbable(target);
            } else if (overlayEntryAttributes.has(target)) {
                restoreOverlayEntry(target);
            }
            if (reason && target.matches(shareCreate)) {
                showOverlayReason(target.closest(".modal-footer"), getCrmOfflineReason(reason));
            }
        } else {
            restore(target);
        }
    }

    const pendingInspections = new Set();
    let initialScan;
    let idleDeadline;
    const scheduleInspection = batched(
        () => {
            const deadline = idleDeadline;
            idleDeadline = undefined;
            inspectBatch(deadline);
        },
        () =>
            new Promise((resolve) => {
                if (scheduleIdle) {
                    scheduleIdle((deadline) => {
                        idleDeadline = deadline;
                        resolve();
                    });
                } else {
                    requestAnimationFrame(resolve);
                }
            })
    );

    function inspectBatch(deadline) {
        if (!isActive()) {
            pendingInspections.clear();
            initialScan = undefined;
            return;
        }
        initialScan?.();
        initialScan = undefined;
        let remaining = ANNOTATION_BATCH_SIZE;
        for (const target of pendingInspections) {
            pendingInspections.delete(target);
            inspect(target);
            if (--remaining === 0 || deadline?.timeRemaining() < 1) {
                break;
            }
        }
        if (pendingInspections.size) {
            scheduleInspection();
        }
    }

    function queueInspections(targets) {
        targets?.forEach((target) => pendingInspections.add(target));
        if (pendingInspections.size) {
            scheduleInspection();
        }
    }

    const observer = new MutationObserver((mutations) => {
        if (!isActive()) {
            for (const target of disabledControls.keys()) {
                restore(target);
            }
            for (const target of overlayEntryAttributes.keys()) {
                restoreOverlayEntry(target);
            }
            return;
        }
        const roots = new Set();
        const targets = new Set();
        for (const { target, addedNodes, type, attributeName } of mutations) {
            if (type === "attributes" && attributeName !== "disabled") {
                targets.add(target);
                if (attributeName === NOTE_EDITOR || attributeName === REFUSAL) {
                    roots.add(target);
                }
            }
            for (const node of addedNodes) {
                if (node instanceof Element && node.isConnected) {
                    roots.add(node);
                }
            }
        }
        for (const root of roots) {
            targets.add(root);
            let parent = root.parentElement;
            while (parent && !roots.has(parent)) {
                parent = parent.parentElement;
            }
            if (!parent) {
                if (root.matches(overlayStatusAnchors)) {
                    getOverlayStatus(root);
                }
                root.querySelectorAll(overlayStatusAnchors).forEach(getOverlayStatus);
                root.querySelectorAll(CONTROL).forEach((target) => targets.add(target));
            }
        }
        syncRecoveryMarkers();
        if (targets.size <= ANNOTATION_BATCH_SIZE) {
            for (const target of targets) {
                if (
                    scheduleIdle &&
                    target !== document.activeElement &&
                    target.closest(".o_form_renderer")
                ) {
                    pendingInspections.add(target);
                } else {
                    pendingInspections.delete(target);
                    inspect(target);
                }
            }
            if (pendingInspections.size) {
                scheduleInspection();
            }
        } else {
            queueInspections(targets);
        }
        for (const target of disabledControls.keys()) {
            if (!target.isConnected || !target.closest(SURFACE)) {
                restore(target);
            }
        }
        for (const target of availabilityMarkers) {
            if (
                !target.isConnected ||
                !target.matches(`${NAVBAR_RECOVERY_BUTTON},${shareCancel}`)
            ) {
                target.removeAttribute(AVAILABLE);
                availabilityMarkers.delete(target);
            }
        }
        for (const target of shareCancelActions.keys()) {
            if (!target.isConnected || !target.matches(shareCancel)) {
                restoreShareCancel(target);
            }
        }
        for (const target of overlayEntryAttributes.keys()) {
            if (!target.isConnected || !target.matches(overlayEntries)) {
                restoreOverlayEntry(target);
            }
        }
        for (const [anchor, status] of overlayStatuses) {
            if (
                !anchor.isConnected ||
                !status.isConnected ||
                !anchor.matches(overlayStatusAnchors)
            ) {
                status.remove();
                overlayStatuses.delete(anchor);
            }
        }
        restoreShareFocus();
    });
    function collectInitialControls() {
        for (const target of document.querySelectorAll(CONTROL)) {
            if (target.matches(STOCK_LIST_ITEM)) {
                inspect(target);
            } else {
                pendingInspections.add(target);
            }
        }
    }

    if (isActive()) {
        syncRecoveryMarkers();
        document.querySelectorAll(overlayStatusAnchors).forEach(getOverlayStatus);
        const focused = document.activeElement;
        if (scheduleIdle) {
            if (focused?.matches(CONTROL)) {
                inspect(focused);
            }
            initialScan = collectInitialControls;
            scheduleInspection();
        } else {
            collectInitialControls();
            if (pendingInspections.delete(focused)) {
                inspect(focused);
            }
            inspectBatch();
        }
        restoreShareFocus();
    }
    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
            KIND,
            REFUSAL,
            NOTE_EDITOR,
            PIPELINE_VIEW,
            PENDING_PREVIEW,
            AVAILABLE,
            "href",
            "data-menu-xmlid",
            "data-hotkey",
            "accesskey",
            "disabled",
        ],
    });

    function onFocus(event) {
        const target = isActive() && scopedTarget(event)?.target;
        if (target) {
            updateDescription(target, event);
        }
    }

    const activationEvents = ["click", "auxclick", "submit"];
    const nativePointerEvents = ["pointerdown", "pointerup", "pointercancel"];
    for (const type of activationEvents) {
        document.addEventListener(type, onActivation, true);
    }
    for (const type of nativePointerEvents) {
        document.addEventListener(type, onNativePointer, true);
    }
    document.addEventListener("focusin", onFocus, true);
    window.addEventListener("keydown", onKeydown, true);
    function dispose() {
        observer.disconnect();
        initialScan = undefined;
        pendingInspections.clear();
        unpatchPopover();
        for (const type of activationEvents) {
            document.removeEventListener(type, onActivation, true);
        }
        for (const type of nativePointerEvents) {
            document.removeEventListener(type, onNativePointer, true);
        }
        document.removeEventListener("focusin", onFocus, true);
        window.removeEventListener("keydown", onKeydown, true);
        for (const target of disabledControls.keys()) {
            restore(target);
        }
        for (const target of availabilityMarkers) {
            target.removeAttribute(AVAILABLE);
        }
        availabilityMarkers.clear();
        for (const target of shareCancelActions.keys()) {
            restoreShareCancel(target);
        }
        for (const target of overlayEntryAttributes.keys()) {
            restoreOverlayEntry(target);
        }
        for (const status of overlayStatuses.values()) {
            status.remove();
        }
        overlayStatuses.clear();
        for (const description of descriptions.values()) {
            description.remove();
        }
        descriptions.clear();
    }
    dispose.refreshLeadMembership = () => {
        if (isActive()) {
            queueInspections(document.querySelectorAll(LEAD_RECORDS));
        }
    };
    dispose.refreshSalespersonChoices = (root) => {
        if (isActive()) {
            queueInspections(root?.querySelectorAll(CRM_KANBAN_ASSIGN_SELECTOR));
        }
    };
    dispose.refresh = (selector) => {
        if (isActive()) {
            queueInspections(document.querySelectorAll(selector));
        }
    };
    dispose.getUnavailableReasons = () => getCrmOfflineControlReasons(decideControl);
    return dispose;
}
