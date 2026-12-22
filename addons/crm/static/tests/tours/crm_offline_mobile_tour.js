import { click, press, queryFirst, waitUntil } from "@odoo/hoot-dom";
import { registry } from "@web/core/registry";

const PIPELINE = ".o_opportunity_kanban .o_kanban_renderer.o_kanban_grouped";
const SOURCE = `${PIPELINE} .o_kanban_group:has(.o_column_title :text(Mobile New))`;
const TARGET = `${PIPELINE} .o_kanban_group:has(.o_column_title :text(Mobile Review))`;
const DRAG_LEAD = "Mobile Drag Lead";
const EDIT_LEAD = "Mobile Edit Lead";
const SAVED_LEAD = "Mobile Edit Lead Saved";
const CREATED_LEAD = "Mobile Created Lead";
const UNCACHED_LEAD = "Mobile Uncached Lead";
const QUICK_NAME = ".o_kanban_quick_create .o_field_widget[name='name'] input";
const LEAD_NAME = ".o_form_renderer .o_field_widget[name='name']";
const MENU = ".o_burger_menu";
const MENU_TOGGLE = "button.o_mobile_menu_toggle";
const INSTALL = `${MENU} nav a[data-menu='crm_install'][data-available-offline][data-crm-offline-action='recovery']:text(Install CRM)`;
const INSTALL_URL = "/scoped_app?app_id=crm&path=scoped_app%2Fcrm";
const OFFLINE = "[data-available-offline]";
const RECOVERY = `${OFFLINE}[data-crm-offline-action='recovery']`;
const STATUS = ".o_crm_offline_status";
const LIVE_STATUS = `${STATUS} [role='status'][aria-live='polite']`;
const REASONS = `${STATUS} button${RECOVERY}:text(Why are some actions unavailable?)`;
const SEARCH_REASON = "Search needs a connection.";
const ROTTING = `${SOURCE} .o_kanban_header .badge.text-bg-danger`;
const PENDING = ".o_crm_offline_card_status";
const REVIEW = `[role='dialog'][aria-label='Review']:has(.o_crm_offline_review)`;
const HELPER = ".o_crm_offline_helper";
const MISSING_LEAD = `${HELPER}:has([role='status']:text("This lead isn't saved on this device."))`;
const QUIET = `body:not(:has(${HELPER}, .modal, .o_kanban_quick_create, .o_form_dirty, ${REASONS}))`;
const TOUCH_EVENTS = ["touchstart", "touchmove", "touchend"];

function card(column, name) {
    return `${column} .o_kanban_record:has(:text(${name}))`;
}

function fitsViewport(element) {
    const viewport = document.documentElement.clientWidth;
    const { left, right } = element.getBoundingClientRect();
    return document.scrollingElement.scrollWidth <= viewport + 1 && left >= -1 && right <= viewport + 1;
}

function checkLayout(element) {
    if (!fitsViewport(element)) {
        throw new Error("The CRM screen extends past the phone viewport.");
    }
}

function isCenterReachable(element) {
    const { left, top, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

function checkTapTarget(element) {
    const { width, height } = element.getBoundingClientRect();
    if (width < 24 || height < 24 || !isCenterReachable(element)) {
        throw new Error("The control has no usable touch target.");
    }
}

async function tap(element) {
    const events = await click(element);
    if (!events.get("touchstart") || !events.get("touchend")) {
        throw new Error("The tap did not send touch events.");
    }
}

async function tapButton() {
    checkTapTarget(this.anchor);
    await tap(this.anchor);
}

async function tapAnchor() {
    await tap(this.anchor);
}

function touchInstall(degraded) {
    return async function () {
        const link = this.anchor;
        if (link.getAttribute("href") !== INSTALL_URL || link.target !== "_blank" ||
            !link.relList.contains("noopener") || link.hasAttribute("role") || link.tabIndex !== 0) {
            throw new Error("Install CRM must be a native, focusable link to the scoped installer.");
        }
        link.scrollIntoView({ block: "nearest" });
        await waitUntil(() => isCenterReachable(link));
        checkTapTarget(link);
        const controller = new AbortController();
        const { promise, resolve } = Promise.withResolvers();
        const install = { link, resolve, touches: [] };
        for (const type of ["touchstart", "touchend"]) {
            link.addEventListener(type, (event) => {
                if (event.isTrusted) {
                    install.touches.push(type);
                }
            }, { signal: controller.signal });
        }
        link.addEventListener("click", (event) => {
            install.activated = event.isTrusted && !event.defaultPrevented;
            if (degraded) {
                event.preventDefault();
            }
        }, { once: true, signal: controller.signal });
        window.crmOfflineTest.install = install;
        try {
            await promise;
        } finally {
            controller.abort();
        }
    };
}

function observeTouch(surface) {
    const controller = new AbortController();
    const seen = new Set();
    for (const type of TOUCH_EVENTS) {
        document.addEventListener(
            type,
            (event) => {
                if (event.isTrusted && (seen.has("touchstart") || surface.contains(event.target))) {
                    seen.add(event.type);
                }
            },
            { capture: true, signal: controller.signal }
        );
    }
    return async (ready = () => true) => {
        try {
            await waitUntil(() => TOUCH_EVENTS.every((type) => seen.has(type)) && ready(), {
                message: "The native touch gesture did not finish on the kanban.",
            });
        } finally {
            controller.abort();
        }
    };
}

async function clearSearchRefusal() {
    window.odoo.__WOWL_DEBUG__.root.env.crmOffline.announceReason("");
    await waitUntil(() => !queryFirst(`${LIVE_STATUS}:contains(${SEARCH_REASON})`));
}

function rottingRefusal(keyboard) {
    return {
        trigger: `${ROTTING}[aria-disabled='true']`,
        content: keyboard ? "Press Enter on the rotting filter while offline." :
            "Touch the rotting filter while offline.",
        async run() {
            const badge = this.anchor;
            const group = badge.closest(".o_kanban_group");
            const evidence = window.crmOfflineTest;
            const reason = `${LIVE_STATUS}:contains(${SEARCH_REASON})`;
            const cardTexts = () => Array.from(group.querySelectorAll(".o_kanban_record"),
                (record) => record.textContent.trim());
            const descriptions = badge.getAttribute("aria-describedby")?.split(/\s+/) ?? [];
            const described = descriptions.some((id) =>
                document.getElementById(id)?.textContent.trim() === SEARCH_REASON);
            if (!described || badge.title !== "Rotting" || badge.tabIndex !== 0 ||
                badge.getAttribute("role") !== "button" || badge.textContent.trim() !== "1" ||
                !queryFirst(card(SOURCE, "Mobile Rotting Lead")) || !queryFirst(card(SOURCE, SAVED_LEAD))) {
                throw new Error("Expected one rotting lead, a non-rotting result, and a readable refusal reason.");
            }
            const filterActive = () => group.classList.contains("o_kanban_group_show_danger");
            const before = await evidence.snapshot();
            const results = cardTexts();
            if (filterActive() || before.keys.length !== 1) {
                throw new Error("Expected an unfiltered column with one pending edit.");
            }
            await clearSearchRefusal();
            badge.scrollIntoView({ block: "nearest" });
            await waitUntil(() => isCenterReachable(badge));
            evidence.rottingTarget = badge;
            if (keyboard) {
                badge.focus();
            }
            try {
                await waitUntil(() => queryFirst(`${reason}:contains(1 change waiting to send)`));
            } finally {
                evidence.rottingTarget = null;
            }
            const after = await evidence.snapshot();
            if (!group.isConnected || filterActive() || JSON.stringify(results) !== JSON.stringify(cardTexts())) {
                throw new Error("The rotting refusal changed the filter or results.");
            }
            if (JSON.stringify(after.keys) !== JSON.stringify(before.keys)) {
                throw new Error("The rotting refusal changed the pending edit queue.");
            }
        },
    };
}

function missingLeadSteps(destination, button, open, restore) {
    return [
        { trigger: card(SOURCE, UNCACHED_LEAD), content: open, run: tapAnchor },
        {
            trigger: `${MISSING_LEAD} ${button}`,
            content: destination,
            async run() {
                checkLayout(this.anchor.closest(HELPER));
                await tapButton.call(this);
            },
        },
        { trigger: `${SOURCE} .o_column_title`, content: "Check the saved pipeline." },
        { trigger: `${QUIET} ${card(SOURCE, UNCACHED_LEAD)}`, content: restore },
    ];
}

registry.category("web_tour.tours").add("crm_offline_mobile_tour", {
    steps: () => {
        let finishGesture;
        let reviewColumnLeft;
        return [
            { trigger: MENU_TOGGLE, content: "Open the mobile menu outside CRM.", run: tapAnchor },
            { trigger: INSTALL, content: "Touch Install CRM online.", run: touchInstall(false) },
            {
                trigger: `body:not(:has(${MENU}))`,
                content: "Open the CRM team pipeline.",
                run: () => window.crmOfflineTest.openPipeline(),
            },
            {
                trigger: card(SOURCE, DRAG_LEAD),
                content: "Check the phone pipeline.",
                run() {
                    const { innerWidth, innerHeight } = window;
                    if (!["375x667", "412x915"].includes(`${innerWidth}x${innerHeight}`)) {
                        throw new Error("Use a 375x667 or 412x915 touch viewport.");
                    }
                    checkLayout(this.anchor.closest(PIPELINE));
                },
            },
            {
                trigger: `body:not(:has(${MENU})) ${card(SOURCE, DRAG_LEAD)}:viewPort`,
                run() {
                    finishGesture = observeTouch(this.anchor);
                },
            },
            {
                trigger: `${card(TARGET, DRAG_LEAD)}:not(.o_dragged)`,
                content: "Wait for the touch drag to Mobile Review.",
                async run() {
                    await finishGesture();
                    if (queryFirst(card(SOURCE, DRAG_LEAD))) {
                        throw new Error("The moved card still appears in its old stage.");
                    }
                },
            },
            {
                trigger: `${TARGET} .o_column_title:viewPort`,
                run() {
                    reviewColumnLeft = this.anchor.getBoundingClientRect().left;
                    finishGesture = observeTouch(this.anchor.closest(PIPELINE));
                },
            },
            {
                trigger: `${SOURCE} button.o_kanban_quick_add:viewPort`,
                content: "Wait for the swipe to Mobile New.",
                async run() {
                    const reviewColumn = queryFirst(`${TARGET} .o_column_title`);
                    await finishGesture(() =>
                        reviewColumn.getBoundingClientRect().left > reviewColumnLeft &&
                        isCenterReachable(this.anchor)
                    );
                    await tap(this.anchor);
                },
            },
            {
                trigger: `${SOURCE} ${QUICK_NAME}`,
                content: "Name the new opportunity.",
                run: `edit ${CREATED_LEAD}`,
            },
            {
                trigger: `${SOURCE} .o_kanban_quick_create button.o_kanban_add`,
                content: "Add the opportunity.",
                run: tapButton,
            },
            {
                trigger: `${card(SOURCE, CREATED_LEAD)}:not(:has(${PENDING}))`,
                content: "Check that the new card was saved.",
                async run() {
                    const cancel = queryFirst(`${SOURCE} .o_kanban_quick_create button.o_kanban_cancel`);
                    if (cancel) {
                        await tap(cancel);
                    }
                },
            },
            { trigger: `${SOURCE}:not(:has(.o_kanban_quick_create))` },
            {
                trigger: `${ROTTING}[title='Rotting']:not([role], [tabindex], [data-crm-offline-action])`,
                content: "Check the stock rotting badge while online.",
            },
            ...missingLeadSteps(
                "Go back from the missing lead.",
                `button${RECOVERY}:text(Back)`,
                "Open the uncached lead before the read drops.",
                "Wait for the connection after Back."
            ),
            ...missingLeadSteps(
                "Open the saved pipeline from the missing lead.",
                `nav[aria-label='Saved views'] a${OFFLINE}[data-crm-offline-action='saved_state']:text(Pipeline: Mobile CRM Team)`,
                "Open the uncached lead before the second read drops.",
                "Wait for the connection after the saved view."
            ),
            {
                trigger: card(SOURCE, EDIT_LEAD),
                content: "Open the lead to edit.",
                run: tapAnchor,
            },
            {
                trigger: `${LEAD_NAME} textarea:value(/^${EDIT_LEAD}$/)`,
                content: "Rename the lead.",
                run: `edit ${SAVED_LEAD}`,
            },
            {
                trigger: ".o_form_button_save",
                content: "Save the edit before the send drops.",
                run: tapAnchor,
            },
            {
                trigger: `.o_form_renderer.o_form_saved .o_field_widget[name='name']:has(textarea:value(/^${SAVED_LEAD}$/), span:text(${SAVED_LEAD}))`,
                content: "Check that the form kept the edit.",
            },
            {
                trigger: `${LIVE_STATUS}:contains(Waiting to send:):contains(1 change waiting to send)`,
                content: "Check the pending form change.",
            },
            { trigger: `button.o_back_button${OFFLINE}`, content: "Return to the pipeline.", run: tapAnchor },
            {
                trigger: `${card(SOURCE, SAVED_LEAD)} ${PENDING}:text(Waiting to send)`,
                content: "Check the pending card.",
            },
            { trigger: `${LIVE_STATUS}:contains(Saved ):contains(1 change waiting to send)` },
            {
                trigger: `${MENU_TOGGLE}${OFFLINE}`,
                content: "Open the mobile menu while offline.",
                run: tapAnchor,
            },
            { trigger: INSTALL, content: "Touch Install CRM while offline.", run: touchInstall(true) },
            rottingRefusal(false),
            rottingRefusal(true),
            {
                trigger: `${LIVE_STATUS}:contains(${SEARCH_REASON})`,
                content: "Check both rotting refusals before trying the progress filter.",
                run: clearSearchRefusal,
            },
            {
                trigger: `body:not(:has(${MENU})) ${SOURCE} .o_column_progress .o_bar_has_records`,
                content: "Try a progress filter while offline.",
                run: tapAnchor,
            },
            {
                trigger: `${LIVE_STATUS}:contains(${SEARCH_REASON}):contains(1 change waiting to send)`,
                content: "Check the filter refusal and unchanged queue.",
                run() {
                    if (queryFirst(`${SOURCE} .progress-bar-striped`) ||
                        !queryFirst(card(SOURCE, CREATED_LEAD))) {
                        throw new Error("The offline progress filter changed the column.");
                    }
                },
            },
            {
                trigger: `${REASONS}[aria-expanded='false']:focusable`,
                content: "Open the reasons with the keyboard.",
                async run() {
                    checkTapTarget(this.anchor);
                    this.anchor.focus();
                    await press("Enter");
                },
            },
            { trigger: `${STATUS} .o_crm_offline_status_reasons li:has(strong:text(Search:)):has(bdi:text(${SEARCH_REASON}))` },
            {
                trigger: `${REASONS}[aria-expanded='true']`,
                content: "Close the reasons by touch.",
                run: tapButton,
            },
            {
                trigger: `${STATUS} button${RECOVERY}[aria-haspopup='dialog']:text(Review)`,
                content: "Open the mobile review.",
                run: tapButton,
            },
            {
                trigger: `${REVIEW} .o_crm_offline_review_entry:has(time[datetime]):contains(${EDIT_LEAD}):contains(Edit a lead):contains(Waiting to send)`,
                content: "Check the pending edit in review.",
                async run() {
                    await waitUntil(() => fitsViewport(this.anchor.closest(".modal-content")), {
                        message: "The CRM screen extends past the phone viewport.",
                    });
                    if (!this.anchor.querySelector("time").textContent.trim()) {
                        throw new Error("The pending edit has no time label.");
                    }
                    const controls = this.anchor.querySelectorAll("button");
                    if (controls.length !== 1 || !controls[0].matches(`button${RECOVERY}`) ||
                        controls[0].textContent.trim() !== "Open" || controls[0].disabled) {
                        throw new Error("Review must offer only Open for the pending edit.");
                    }
                    checkTapTarget(controls[0]);
                },
            },
            {
                trigger: `${REVIEW} .modal-footer button${RECOVERY}:text(Close)`,
                content: "Close the review by touch.",
                run: tapButton,
            },
            {
                trigger: `${QUIET} ${card(SOURCE, SAVED_LEAD)}:not(:has(${PENDING}))`,
                content: "Wait for the saved edit.",
                run() {
                    if (window.location.pathname !== "/odoo/crm") {
                        throw new Error("The tour did not return to the saved pipeline.");
                    }
                    checkLayout(this.anchor.closest(PIPELINE));
                },
            },
        ];
    },
});
