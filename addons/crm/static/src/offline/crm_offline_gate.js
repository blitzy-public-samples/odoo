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
const PIPELINE_VIEW = "data-crm-pipeline-view";
const NOTE_EDITOR = "data-crm-offline-editor";
const SHORTCUT = "[data-hotkey],[accesskey]";
const EDITABLE =
    "input:not([type=hidden]),textarea,select,[contenteditable]:not([contenteditable=false])";
const NAVIGATION = `a[href],[data-menu-xmlid],[data-action-id],.o_switch_view,.o_back_button,[${PIPELINE_VIEW}]`;
const RECOVERY = [
    ".o_form_button_cancel",
    ".o_kanban_quick_create .o_kanban_cancel",
    ".o_dialog .modal-header .btn-close",
    ".o_dialog .modal-header button[data-icon=arrow_back]",
    ".o_app_menu_sidebar .o_sidebar_close",
    ".o_burger_menu .o_sidebar_close",
    ".o_menu_systray button.o_mobile_menu_toggle",
    ".o_menu_systray button.o_user_menu",
    ".o-overlay-container .o-dropdown-item[data-menu=logout]",
    ".o_form_view .o_cp_action_menus button[data-hotkey=u]",
].join(",");
const CONTROL = [
    `[${KIND}]`,
    SHORTCUT,
    EDITABLE,
    NAVIGATION,
    RECOVERY,
    "button,summary,label[for],[onclick],[tabindex]:not([tabindex='-1'])",
    "[role=button],[role=link],[role=option],[role=tab],[role=switch],[role=checkbox],[role=radio]",
    "[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=searchbox],[role=combobox]",
    ".o-dropdown-item,.dropdown-item,.o_menu_item,.o_app,.o_kanban_record,.o_data_cell,.o_data_row",
    ".o_kanban_load_more,.o_bar_has_records,.o_searchview_facet,.cursor-pointer",
].join(",");
const CONTROL_KINDS = [
    [
        ".o_list_view .o_list_button_add,.o_list_view .o_list_button_save,.o_list_record_selector",
        A.LIST_WRITE,
    ],
    [".o_list_view input,.o_list_view select,.o_list_view textarea", A.LIST_WRITE],
    [".o_searchview,.o_searchview_dropdown,.o_searchview_facet,.o_searchview_input", A.SEARCH],
    [".o_kanban_load_more,.o_pager_next,.o_pager_previous", A.LOAD_MORE],
    [".o_column_progress", A.PROGRESS_FILTER],
    [".o_m2o_dropdown_option_create,.o_m2o_dropdown_option_create_edit", A.RELATED_CREATE],
    [".o_m2o_dropdown_option_search_more", A.SEARCH],
    [".o_form_button_create", A.FORM_NEW],
    [".o_form_button_save", A.FORM_SAVE],
    [".o_kanban_quick_create .o_kanban_add", A.QUICK_CREATE],
    [".o_kanban_record .o_priority_star", A.KANBAN_PRIORITY],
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
    const input = target.matches("label") ? target.control : target;
    if (
        input?.matches(`${EDITABLE},.o-autocomplete [role=option]`) &&
        input.closest(".o_field_widget[name]")
    ) {
        return input.closest(".o_list_view") ? A.LIST_WRITE : A.FORM_FIELD;
    }
    if (
        target.matches(NAVIGATION) &&
        !target.closest(".o_menu_systray,.o-dropdown--kanban-record-menu")
    ) {
        return A.SAVED_STATE;
    }
    if (target.matches(".o_kanban_record:not(button),.o_data_cell,.o_data_row")) {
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
export function installCrmOfflineGate({ isActive, decide, announceReason }) {
    const descriptions = new Map();
    const disabledControls = new Map();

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
        if (target.getAttribute("aria-disabled") === "true") {
            if (previous.disabled === null) {
                target.removeAttribute("aria-disabled");
            } else {
                target.setAttribute("aria-disabled", previous.disabled);
            }
        }
        disabledControls.delete(target);
    }

    function describe(target, reason) {
        const previous = disabledControls.get(target);
        if (previous?.reason === reason) {
            return;
        }
        restore(target);
        const id = getDescription(reason);
        const describedBy = target.getAttribute("aria-describedby");
        const disabled = target.getAttribute("aria-disabled");
        const written = describedBy ? `${describedBy} ${id}` : id;
        disabledControls.set(target, { reason, id, describedBy, disabled, written });
        target.setAttribute("aria-disabled", "true");
        target.setAttribute("aria-describedby", written);
    }

    function refusal(target, event, action = controlKind(target)) {
        const result = decide(action, { target, event }) ?? getCrmOfflineCapability(action);
        return canActivate(action, result.status) ? null : result.reason ?? "not_available";
    }

    function updateDescription(target, event) {
        const reason = refusal(target, event);
        if (reason && (target.hasAttribute(PIPELINE_VIEW) || !target.matches("button,input,select,textarea"))) {
            describe(target, reason);
        } else {
            restore(target);
        }
        return reason;
    }

    function refuse(event, reason) {
        stop(event);
        announceReason(getCrmOfflineReason(reason));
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
        const reason = updateDescription(scope.target, event);
        if (reason) {
            refuse(event, reason);
        } else if (scope.target.matches(":disabled,[aria-disabled=true]")) {
            stop(event);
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
        const reason = target
            ? updateDescription(target, event)
            : getCrmOfflineCapability(A.UNAVAILABLE_VIEW).reason;
        if (reason) {
            refuse(event, reason);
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
        const reason = selectsCard
            ? refusal(target, event, A.STAGE_DRAG)
            : updateDescription(target, event);
        if (reason) {
            refuse(event, reason);
        } else if (!selectsCard && target.matches(":disabled,[aria-disabled=true]")) {
            stop(event);
        }
    }

    function inspect(target) {
        if (target.matches(CONTROL) && target.closest(SURFACE)) {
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
            if (attributeName === NOTE_EDITOR) {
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
    });
    if (isActive()) {
        document.querySelectorAll(CONTROL).forEach(inspect);
    }
    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [KIND, NOTE_EDITOR, PIPELINE_VIEW, "href", "data-menu-xmlid", "data-hotkey", "accesskey"],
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
    return () => {
        observer.disconnect();
        for (const type of activationEvents) {
            document.removeEventListener(type, onActivation, true);
        }
        document.removeEventListener("focusin", onFocus, true);
        window.removeEventListener("keydown", onKeydown, true);
        for (const target of disabledControls.keys()) {
            restore(target);
        }
        for (const description of descriptions.values()) {
            description.remove();
        }
        descriptions.clear();
    };
}
