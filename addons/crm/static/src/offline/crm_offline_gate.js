import { onMounted } from "@odoo/owl";
import { _t } from "@web/core/l10n/translation";
import { Popover } from "@web/core/popover/popover";
import { patch } from "@web/core/utils/patch";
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
const SHORTCUT = "[data-hotkey],[accesskey]";
export const CRM_KANBAN_ASSIGN_SELECTOR = ".o_kanban_record .o_field_widget[name=user_id] .o_quick_assign";
const LEAD_RECORDS = ".o_kanban_record:not(button),.o_data_cell,.o_data_row";
const EDITABLE =
    "input:not([type=hidden]),textarea,select,[contenteditable]:not([contenteditable=false])";
const NAVIGATION = `a[href],[data-menu-xmlid],[data-action-id],.o_switch_view,.o_back_button,[${PIPELINE_VIEW}]`;
const NAVIGATION_ACTIONS = new Set([A.SAVED_STATE, A.TEAM, A.LEAD, A.PENDING_LEAD]);
const ASSIGN_IN_CARD = '.o_field_many2one_avatar[name="user_id"] a.o_quick_assign[href="#"]';
export const KANBAN_ASSIGN = `.o_kanban_record ${ASSIGN_IN_CARD}`;
export const ASSIGN_PICKER = ".o_m2o_tags_avatar_field_popover";
const ASSIGN_CHOICE = ".o-autocomplete--input,.o-autocomplete [role=option]:not(.o_loading)";
const EDITABLE_TAG_BADGE = '.o_form_view .o_field_widget[name="tag_ids"] .o_tags_input .o_tag.o_badge';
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
    if (target.matches(KANBAN_ASSIGN) ||
        (target.closest(ASSIGN_PICKER) && target.matches(ASSIGN_CHOICE))) {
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
    const result = decide(action, { target, event }) ?? getCrmOfflineCapability(action);
    return canActivate(action, result.status) ? null : result.reason ?? "not_available";
}

export function getCrmOfflineControlReasons(decide) {
    const byKind = new Map();
    const dragRefusal = `[${REFUSAL}][${REFUSED_KIND}="${A.STAGE_DRAG}"]`;
    for (const target of document.querySelectorAll(`${SEMANTIC_CONTROL},${dragRefusal}`)) {
        if (
            !target.closest(SURFACE) || target.closest("[hidden],[inert],[aria-hidden=true]") ||
            !target.getClientRects().length || getComputedStyle(target).visibility !== "visible" ||
            target.matches(`:disabled:not(.o_disabled_offline,[${REFUSAL}="unsafe"])`)
        ) {
            continue;
        }
        const action = controlKind(target);
        const reason = controlRefusal(decide, target, undefined, action);
        if (reason) {
            const kind = refusalMarker(target)?.getAttribute(REFUSED_KIND) ?? action;
            if (!byKind.has(kind)) {
                byKind.set(kind, new Set());
            }
            byKind.get(kind).add(reason);
        }
    }
    return Array.from(byKind, ([kind, reasons]) => ({ kind, reasons: [...reasons] }));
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

/** Install capture for the active CRM action. Dispose when it leaves degraded mode. */
export function installCrmOfflineGate({ isActive, decide, announceReason, onAllowedActivation, markNativeControls = false }) {
    const descriptions = new Map();
    const disabledControls = new Map();
    const navbarMarkers = new Set();
    const assignOrigins = new WeakMap();
    const unpatchPopover = patch(Popover.prototype, {
        setup() {
            super.setup();
            const { target, class: popoverClass } = this.props;
            if (isActive() && popoverClass === ASSIGN_PICKER.slice(1) && target.matches(KANBAN_ASSIGN)) {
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
        target.classList.remove(REFUSED_NATIVE);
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
        disabledControls.set(target, { reason, id, describedBy, disabled, written, markDisabled });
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

    function updateDescription(target, event, action = controlKind(target)) {
        const reason = controlRefusal(decideControl, target, event, action);
        const native = target.matches("button,input,select,textarea");
        const markNative = markNativeControls && native && Boolean(target.closest(".o_action"));
        if (reason && (markNative || (target.matches(SEMANTIC_CONTROL) && !target.matches(CONTROL_CONTAINER) &&
            (action === A.UNAVAILABLE_VIEW || target.hasAttribute(PIPELINE_VIEW) || !native)))) {
            describe(target, reason);
            target.classList.toggle(REFUSED_NATIVE, markNative);
        } else {
            restore(target);
        }
        return reason;
    }

    function refuse(event, reason, action) {
        stop(event);
        announceReason(getCrmOfflineReason(reason), NAVIGATION_ACTIONS.has(action));
    }

    function onActivation(event) {
        const scope = isActive() && scopedTarget(event);
        if (!scope) {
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
            refuse(event, reason, action);
        } else if (scope.target.matches(":disabled,[aria-disabled=true]")) {
            stop(event);
        } else {
            onAllowedActivation?.();
        }
    }

    function onShortcut(event) {
        const key = shortcutKey(event);
        const dialog = [...document.querySelectorAll(".o_dialog:not(.o_inactive_modal)")].at(-1);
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
            refuse(event, reason, action);
            return;
        }
        // Registered commands can outrank a DOM shortcut in the shared hotkey plugin.
        stop(event);
        if (!target.matches(":disabled,[aria-disabled=true]") && !event.repeat) {
            target.focus();
            target.click();
        }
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
        const noteSubmit = event.key === "Enter" && editor && target && controlKind(target) === A.NOTE;
        if (controlModifier && !noteSubmit && ["enter", "k", "s"].includes(event.key.toLowerCase())) {
            refuse(event, getCrmOfflineCapability(A.UNAVAILABLE_VIEW).reason);
            return;
        }
        if (!target) {
            return;
        }
        if (NAVIGATION_KEYS.has(event.key)) {
            if (editor && event.key !== "Escape" && updateDescription(target, event)) {
                // Tab must still move focus without selecting an unavailable suggestion.
                event.stopImmediatePropagation();
                if (editor.matches("select") && event.key !== "Tab") {
                    event.preventDefault();
                }
            }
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
            refuse(event, reason, action);
        } else if (!selectsCard && target.matches(":disabled,[aria-disabled=true]")) {
            stop(event);
        } else if (activation) {
            onAllowedActivation?.();
        }
    }

    function inspect(target) {
        if (target.matches(CONTROL) && target.closest(SURFACE)) {
            if (target.matches(NAVBAR_RECOVERY_BUTTON) && !target.hasAttribute(AVAILABLE)) {
                target.setAttribute(AVAILABLE, "");
                navbarMarkers.add(target);
            }
            updateDescription(target);
        } else {
            restore(target);
        }
    }

    function inspectTree(root) {
        inspect(root);
        root.querySelectorAll(CONTROL).forEach(inspect);
    }

    const observer = new MutationObserver((mutations) => {
        if (!isActive()) {
            for (const target of disabledControls.keys()) {
                restore(target);
            }
            return;
        }
        for (const { target, addedNodes, type, attributeName } of mutations) {
            if (attributeName === NOTE_EDITOR || attributeName === REFUSAL) {
                inspectTree(target);
            } else if (type === "attributes") {
                inspect(target);
            }
            for (const node of addedNodes) {
                if (node instanceof Element && node.isConnected) {
                    inspectTree(node);
                }
            }
        }
        for (const target of disabledControls.keys()) {
            if (!target.isConnected || !target.closest(SURFACE)) {
                restore(target);
            }
        }
        for (const target of navbarMarkers) {
            if (!target.isConnected || !target.matches(NAVBAR_RECOVERY_BUTTON)) {
                target.removeAttribute(AVAILABLE);
                navbarMarkers.delete(target);
            }
        }
    });
    if (isActive()) {
        document.querySelectorAll(CONTROL).forEach(inspect);
    }
    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
            KIND, REFUSAL, NOTE_EDITOR, PIPELINE_VIEW, PENDING_PREVIEW, AVAILABLE,
            "href", "data-menu-xmlid", "data-hotkey", "accesskey",
        ],
    });

    function onFocus(event) {
        const target = isActive() && scopedTarget(event)?.target;
        if (target) {
            updateDescription(target, event);
        }
    }

    const activationEvents = ["click", "auxclick", "submit"];
    for (const type of activationEvents) {
        document.addEventListener(type, onActivation, true);
    }
    document.addEventListener("focusin", onFocus, true);
    window.addEventListener("keydown", onKeydown, true);
    function dispose() {
        observer.disconnect();
        unpatchPopover();
        for (const type of activationEvents) {
            document.removeEventListener(type, onActivation, true);
        }
        document.removeEventListener("focusin", onFocus, true);
        window.removeEventListener("keydown", onKeydown, true);
        for (const target of disabledControls.keys()) {
            restore(target);
        }
        for (const target of navbarMarkers) {
            target.removeAttribute(AVAILABLE);
        }
        navbarMarkers.clear();
        for (const description of descriptions.values()) {
            description.remove();
        }
        descriptions.clear();
    }
    dispose.refreshLeadMembership = () => {
        if (isActive()) {
            document.querySelectorAll(LEAD_RECORDS).forEach(inspect);
        }
    };
    dispose.refreshSalespersonChoices = (root) => {
        if (isActive()) {
            root?.querySelectorAll(CRM_KANBAN_ASSIGN_SELECTOR).forEach(inspect);
        }
    };
    dispose.refresh = (selector) => {
        if (isActive()) {
            document.querySelectorAll(selector).forEach(inspect);
        }
    };
    dispose.getUnavailableReasons = () => getCrmOfflineControlReasons(decideControl);
    return dispose;
}
