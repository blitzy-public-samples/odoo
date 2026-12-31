import {
    animationFrame,
    click,
    getFocusableElements,
    press,
    queryFirst,
    waitUntil,
} from "@odoo/hoot-dom";
import { registry } from "@web/core/registry";

const PIPELINE = ".o_opportunity_kanban .o_kanban_renderer.o_kanban_grouped";
const SOURCE = `${PIPELINE} .o_kanban_group:has(.o_column_title :text(Mobile New))`;
const TARGET = `${PIPELINE} .o_kanban_group:has(.o_column_title :text(Mobile Review))`;
const DRAG_LEAD = "Mobile Drag Lead";
const EDIT_LEAD = "Mobile Edit Lead";
const SAVED_LEAD = "Mobile Edit Lead Saved";
const CREATED_LEAD = "Mobile Created Lead";
const PENDING_LEAD = "Mobile Pending Preview";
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
const PREVIEW_BUTTON = `button${OFFLINE}[data-crm-offline-action='pending_lead'][aria-haspopup='dialog']`;
const PREVIEW_DIALOG = "[role='dialog']:has(.modal-title:text(New opportunity))";
const PREVIEW_STATUS = `${PREVIEW_DIALOG} [role='status']:text(Waiting to send)`;
const PREVIEW_BACK = `${PREVIEW_DIALOG} .modal-footer button${RECOVERY}:text(Back)`;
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
    return (
        document.scrollingElement.scrollWidth <= viewport + 1 && left >= -1 && right <= viewport + 1
    );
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
        if (
            link.getAttribute("href") !== INSTALL_URL ||
            link.target !== "_blank" ||
            !link.relList.contains("noopener") ||
            link.hasAttribute("role") ||
            link.tabIndex !== 0
        ) {
            throw new Error(
                "Install CRM must be a native, focusable link to the scoped installer."
            );
        }
        link.scrollIntoView({ block: "nearest" });
        await waitUntil(() => isCenterReachable(link));
        checkTapTarget(link);
        const controller = new AbortController();
        const { promise, resolve } = Promise.withResolvers();
        const install = { link, resolve, touches: [] };
        for (const type of ["touchstart", "touchend"]) {
            link.addEventListener(
                type,
                (event) => {
                    if (event.isTrusted) {
                        install.touches.push(type);
                    }
                },
                { signal: controller.signal }
            );
        }
        link.addEventListener(
            "click",
            (event) => {
                install.activated = event.isTrusted && !event.defaultPrevented;
                if (degraded) {
                    event.preventDefault();
                }
            },
            { once: true, signal: controller.signal }
        );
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
        content: keyboard
            ? "Press Enter on the rotting filter while offline."
            : "Touch the rotting filter while offline.",
        async run() {
            const badge = this.anchor;
            const group = badge.closest(".o_kanban_group");
            const evidence = window.crmOfflineTest;
            const reason = `${LIVE_STATUS}:contains(${SEARCH_REASON})`;
            const cardTexts = () =>
                Array.from(group.querySelectorAll(".o_kanban_record"), (record) =>
                    record.textContent.trim()
                );
            const descriptions = badge.getAttribute("aria-describedby")?.split(/\s+/) ?? [];
            const described = descriptions.some(
                (id) => document.getElementById(id)?.textContent.trim() === SEARCH_REASON
            );
            if (
                !described ||
                badge.title !== "Rotting" ||
                badge.tabIndex !== 0 ||
                badge.getAttribute("role") !== "button" ||
                badge.textContent.trim() !== "1" ||
                !queryFirst(card(SOURCE, "Mobile Rotting Lead")) ||
                !queryFirst(card(SOURCE, SAVED_LEAD))
            ) {
                throw new Error(
                    "Expected one rotting lead, a non-rotting result, and a readable refusal reason."
                );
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
            if (
                !group.isConnected ||
                filterActive() ||
                JSON.stringify(results) !== JSON.stringify(cardTexts())
            ) {
                throw new Error("The rotting refusal changed the filter or results.");
            }
            if (JSON.stringify(after.keys) !== JSON.stringify(before.keys)) {
                throw new Error("The rotting refusal changed the pending edit queue.");
            }
        },
    };
}

function missingLeadSteps(destination, button, open, restore) {
    const uncachedCard = card(SOURCE, UNCACHED_LEAD);
    return [
        {
            trigger: uncachedCard,
            content: open,
            async run() {
                const { active, waitFor } = window.crmOfflineTest;
                const crm = window.odoo.__WOWL_DEBUG__.root.env.crmOffline;
                const lead = await waitFor(
                    () => !active.size && crm.canCapture() && queryFirst(uncachedCard),
                    "The pipeline did not finish its online refresh."
                );
                await tap(lead);
            },
        },
        {
            trigger: `${MISSING_LEAD} ${button}`,
            content: destination,
            async run() {
                if (navigator.onLine || queryFirst(".o_form_renderer")) {
                    throw new Error(
                        "The missing-lead helper did not replace the form while offline."
                    );
                }
                checkLayout(this.anchor.closest(HELPER));
                await tapButton.call(this);
            },
        },
        {
            trigger: `body:not(:has(${HELPER})) ${uncachedCard}`,
            content: "Check the saved pipeline while still offline.",
            run() {
                if (navigator.onLine || window.location.pathname !== "/odoo/crm") {
                    throw new Error("The saved pipeline did not return while offline.");
                }
                checkLayout(this.anchor.closest(PIPELINE));
            },
        },
        { trigger: `${QUIET} ${uncachedCard}`, content: restore },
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
                    const evidence = window.crmOfflineTest;
                    const { status, applied, refusal } = await evidence.waitFor(
                        () => evidence.dragReply,
                        "The touch drag did not receive its guarded reply."
                    );
                    if (status !== 200 || !applied) {
                        throw new Error(
                            `The guarded drag was not applied (HTTP ${status}, ${
                                refusal ?? "no saved record"
                            }).`
                        );
                    }
                    if (
                        !queryFirst(card(TARGET, DRAG_LEAD)) ||
                        queryFirst(card(SOURCE, DRAG_LEAD))
                    ) {
                        throw new Error("The saved card is not in its new stage only.");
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
                    await finishGesture(
                        () =>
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
                    const cancel = queryFirst(
                        `${SOURCE} .o_kanban_quick_create button.o_kanban_cancel`
                    );
                    if (cancel) {
                        await tap(cancel);
                    }
                },
            },
            {
                trigger: `${SOURCE}:not(:has(.o_kanban_quick_create))`,
                content: "Reload the team pipeline and wait for the updated board to be saved.",
                async run() {
                    const { openPipeline, waitFor } = window.crmOfflineTest;
                    await openPipeline(Date.now());
                    await waitFor(
                        () =>
                            queryFirst(card(SOURCE, CREATED_LEAD)) &&
                            queryFirst(card(TARGET, DRAG_LEAD)),
                        "The refreshed pipeline did not show the created and moved opportunities."
                    );
                },
            },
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
                async run() {
                    const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
                    const { resId } = crm.action.currentController.props;
                    const { active } = window.crmOfflineTest;
                    const store = await crm.getStore();
                    const deadline = performance.now() + 8000;
                    while (
                        !(await store?.getLead(resId)) ||
                        active.size ||
                        !crm.offline.getKeyedReadiness("crm")?.ready
                    ) {
                        if (performance.now() >= deadline) {
                            throw new Error(
                                "The lead was not saved locally or its requests were still running."
                            );
                        }
                        await animationFrame();
                    }
                    await tapAnchor.call(this);
                },
            },
            {
                trigger: `.o_form_renderer.o_form_saved .o_field_widget[name='name']:has(textarea:value(/^${SAVED_LEAD}$/), span:text(${SAVED_LEAD}))`,
                content: "Check that the form kept the edit.",
            },
            {
                trigger: `${LIVE_STATUS}:contains(Waiting to send:):contains(1 change waiting to send)`,
                content: "Check the pending form change.",
            },
            {
                trigger: `button.o_back_button${OFFLINE}`,
                content: "Return to the pipeline.",
                run: tapAnchor,
            },
            {
                trigger: `${card(SOURCE, SAVED_LEAD)} ${PENDING}:text(Waiting to send)`,
                content: "Check the pending card.",
                run() {
                    checkLayout(this.anchor.closest(PIPELINE));
                    console.log("CRM offline tour rendered the pending edit.");
                },
            },
            { trigger: `${LIVE_STATUS}:contains(Saved ):contains(1 change waiting to send)` },
            {
                trigger: `${MENU_TOGGLE}${OFFLINE}`,
                content: "Open the mobile menu while offline.",
                run: tapAnchor,
            },
            {
                trigger: INSTALL,
                content: "Touch Install CRM while offline.",
                run: touchInstall(true),
            },
            rottingRefusal(false),
            rottingRefusal(true),
            {
                trigger: `${LIVE_STATUS}:contains(${SEARCH_REASON})`,
                content: "Check both rotting refusals before trying the progress filter.",
                run: clearSearchRefusal,
            },
            {
                trigger: `body:not(:has(${MENU})) ${SOURCE}:has(.o_kanban_record) .o_column_progress`,
                content: "Check the empty progress track in the populated offline column.",
                run() {
                    const track = this.anchor;
                    const target = ".o_bar_has_records, button, [role='button']";
                    if (navigator.onLine || track.matches(target) || track.querySelector(target)) {
                        throw new Error(
                            "Expected an offline progress track without a filter target."
                        );
                    }
                    if (
                        track.tabIndex >= 0 ||
                        getFocusableElements({ root: track, tabbable: true }).length
                    ) {
                        throw new Error("The empty progress track has a tab stop.");
                    }
                },
            },
            {
                trigger: `${LIVE_STATUS}:contains(1 change waiting to send)`,
                content: "Check the unchanged column and queue.",
                async run() {
                    if (
                        queryFirst(`${SOURCE} .progress-bar-striped`) ||
                        !queryFirst(card(SOURCE, CREATED_LEAD))
                    ) {
                        throw new Error("The offline column was filtered or lost its new card.");
                    }
                    const { keys } = await window.crmOfflineTest.snapshot();
                    if (keys.length !== 1) {
                        throw new Error("Expected the pending edit to remain in the queue.");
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
            {
                trigger: `${STATUS} .o_crm_offline_status_reasons li:has(strong:text(Search:)):has(bdi:text(${SEARCH_REASON}))`,
                content: "Check the progress filter reason in Why.",
                run() {
                    const reason = queryFirst("li:has(strong:text(Progress filter:)) bdi", {
                        root: this.anchor.parentElement,
                    });
                    if (reason?.textContent !== SEARCH_REASON) {
                        throw new Error(`Expected this progress filter reason: ${SEARCH_REASON}`);
                    }
                },
            },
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
                    if (
                        controls.length !== 1 ||
                        !controls[0].matches(`button${RECOVERY}`) ||
                        controls[0].textContent.trim() !== "Open" ||
                        controls[0].disabled
                    ) {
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
                    const pipeline = this.anchor.closest(PIPELINE);
                    if (pipeline.querySelector(PENDING)) {
                        throw new Error(
                            "A card still shows offline work after the journal drained."
                        );
                    }
                    checkLayout(pipeline);
                },
            },
        ];
    },
});

registry.category("web_tour.tours").add("crm_offline_mobile_helper_back_tour", {
    steps: () => {
        let savedScroll;
        return [
            ...missingLeadSteps(
                "Go back from the missing lead.",
                `button${RECOVERY}:text(Back)`,
                "Open the uncached lead before the read drops.",
                "Wait for the connection after Back."
            ),
            {
                trigger: TARGET,
                content: "Scroll to Mobile Review and open a lead while online.",
                async run() {
                    const { active, waitFor } = window.crmOfflineTest;
                    const crm = window.odoo.__WOWL_DEBUG__.root.env.crmOffline;
                    const column = await waitFor(() => {
                        const column = queryFirst(TARGET);
                        if (
                            !active.size &&
                            crm.canCapture() &&
                            column &&
                            column.scrollHeight > column.clientHeight
                        ) {
                            return column;
                        }
                    }, "The refreshed Mobile Review column did not become scrollable.");
                    const pipeline = column.closest(PIPELINE);
                    column.scrollIntoView({
                        block: "nearest",
                        inline: "center",
                        behavior: "instant",
                    });
                    column.scrollTop = 80;
                    await animationFrame();
                    savedScroll = { left: pipeline.scrollLeft, top: column.scrollTop };
                    const lead = [...column.querySelectorAll(".o_kanban_record")].find(
                        isCenterReachable
                    );
                    if (!savedScroll.left || !savedScroll.top || !lead) {
                        throw new Error(
                            "The grouped pipeline did not scroll on both axes before opening a lead."
                        );
                    }
                    await tap(lead);
                },
            },
            {
                trigger: `body:has(${LEAD_NAME}) button.o_back_button`,
                content: "Go back from the saved lead while online.",
                run: tapAnchor,
            },
            {
                trigger: TARGET,
                content: "Check horizontal and column scroll after ordinary Back.",
                async run() {
                    const { waitFor } = window.crmOfflineTest;
                    await waitFor(() => {
                        const column = queryFirst(TARGET);
                        const renderer = column?.closest(PIPELINE);
                        return (
                            renderer &&
                            navigator.onLine &&
                            renderer.scrollLeft === savedScroll.left &&
                            column.scrollTop === savedScroll.top
                        );
                    }, `The pipeline did not restore scroll to (${savedScroll.left}, ${savedScroll.top}).`);
                    console.log(
                        `CRM grouped scroll restored to (${savedScroll.left}, ${savedScroll.top}).`
                    );
                },
            },
        ];
    },
});

function checkReadOnlyPreview(status, activated) {
    const dialog = status.closest("[role='dialog']");
    if (
        !activated ||
        !dialog.querySelector(".modal-body").textContent.includes(PENDING_LEAD) ||
        dialog.querySelector("input, textarea, select, [contenteditable=true], .o_form_view")
    ) {
        throw new Error("The input did not open a read-only preview of the pending opportunity.");
    }
}

registry.category("web_tour.tours").add("crm_offline_pending_preview_tour", {
    steps: () => {
        const quickAdd = `${SOURCE} button.o_kanban_quick_add`;
        const pendingCard = card(SOURCE, PENDING_LEAD);
        const preview = `${pendingCard} ${PREVIEW_BUTTON}`;
        const previewClosed = `body:not(:has([role='dialog'])) ${preview}`;
        let trustedSpace = false;
        let keyboardClick = false;
        let touchClick = false;

        function showControl(element) {
            element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        }

        async function openQuickCreate() {
            showControl(this.anchor);
            await tapAnchor.call(this);
        }

        return [
            { trigger: quickAdd, run: openQuickCreate },
            {
                trigger: `${SOURCE} .o_kanban_quick_create button.o_kanban_cancel`,
                run: tapAnchor,
            },
            {
                trigger: `${SOURCE}:not(:has(.o_kanban_quick_create))`,
                async run() {
                    console.log("Cut the connection before creating the pending opportunity.");
                    const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
                    await waitUntil(() => !navigator.onLine && crm.isDegraded(), {
                        message: "CRM did not detect the offline connection.",
                    });
                },
            },
            { trigger: `${quickAdd}${OFFLINE}`, run: openQuickCreate },
            { trigger: `${SOURCE} ${QUICK_NAME}`, run: `edit ${PENDING_LEAD}` },
            { trigger: `${SOURCE} .o_kanban_quick_create button.o_kanban_add`, run: tapButton },
            {
                trigger: preview,
                run() {
                    this.anchor.focus();
                    if (document.activeElement !== this.anchor) {
                        throw new Error("The pending preview button did not receive focus.");
                    }
                    this.anchor.addEventListener(
                        "keydown",
                        (event) => {
                            trustedSpace = event.isTrusted && event.code === "Space";
                        },
                        { once: true }
                    );
                    this.anchor.addEventListener(
                        "click",
                        (event) => {
                            keyboardClick = event.isTrusted && event.detail === 0;
                        },
                        { once: true }
                    );
                    console.log("Press Space on the pending opportunity preview.");
                },
            },
            {
                trigger: PREVIEW_STATUS,
                content: "Check the read-only preview opened by Space.",
                run() {
                    checkReadOnlyPreview(this.anchor, trustedSpace && keyboardClick);
                },
            },
            { trigger: PREVIEW_BACK, run: tapButton },
            {
                trigger: previewClosed,
                run() {
                    showControl(this.anchor);
                    checkTapTarget(this.anchor);
                    this.anchor.addEventListener(
                        "click",
                        (event) => {
                            touchClick = event.isTrusted && event.pointerType === "touch";
                        },
                        { once: true }
                    );
                    const { left, top, width, height } = this.anchor.getBoundingClientRect();
                    console.log(
                        "Tap the pending opportunity preview.",
                        left + width / 2,
                        top + height / 2
                    );
                },
            },
            {
                trigger: PREVIEW_STATUS,
                content: "Check the read-only preview opened by touch.",
                run() {
                    checkReadOnlyPreview(this.anchor, touchClick);
                },
            },
            { trigger: PREVIEW_BACK, run: tapButton },
            {
                trigger: previewClosed,
                run() {
                    console.log("Restore the connection after the pending preview closes.");
                },
            },
            { trigger: `${QUIET} ${pendingCard}:not(:has(${PENDING}, ${PREVIEW_BUTTON}))` },
        ];
    },
});
