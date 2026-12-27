import { defineMailModels } from "@mail/../tests/mail_test_helpers";
import { after, animationFrame, expect, mockLocation, mockMatchMedia, test } from "@odoo/hoot";
import {
    defineModels,
    fields,
    getService,
    mockService,
    models,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
    switchView,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { router } from "@web/core/browser/router";
import { rpc, rpcBus } from "@web/core/network/rpc";
import { WebClient } from "@web/webclient/webclient";
import { getCrmBootResources } from "@crm/offline/crm_offline_service";

for (const { name, path, mode, scoped } of [
    { name: "installed CRM", path: "/scoped_app/crm", mode: "standalone", scoped: true },
    { name: "nested CRM page", path: "/scoped_app/crm/42", mode: "standalone", scoped: true },
    { name: "CRM tab", path: "/scoped_app/crm", mode: "browser", scoped: false },
    { name: "root app", path: "/odoo/crm", mode: "standalone", scoped: false },
    { name: "other scoped app", path: "/scoped_app/crm_other", mode: "standalone", scoped: false },
]) {
    test(`${name} uses the correct worker activation lifecycle`, async () => {
        mockLocation.assign(path);
        mockMatchMedia({ "display-mode": mode });
        const ready = Promise.withResolvers();
        const active = Object.assign(new EventTarget(), {
            state: scoped ? "activating" : "activated",
        });
        const registration = {
            active,
            scope: `${mockLocation.origin}${scoped ? "/scoped_app/crm" : "/odoo"}`,
        };
        const registrations = [];
        patchWithCleanup(navigator, {
            serviceWorker: {
                controller: null,
                ready: ready.promise,
                async register(url, { scope }) {
                    registrations.push([url, scope]);
                    return registration;
                },
            },
        });
        let cacheClears = 0;
        const onClear = () => cacheClears++;
        rpcBus.addEventListener("CLEAR-CACHES", onClear);
        after(() => rpcBus.removeEventListener("CLEAR-CACHES", onClear));
        const client = {
            env: { services: { pwa: { isScopedApp: path.startsWith("/scoped_app/") } } },
            serviceWorkerActivationResolvers: Promise.withResolvers(),
        };
        let activated = false;
        const activation = client.serviceWorkerActivationResolvers.promise.then(() => {
            activated = true;
        });
        expect(WebClient.prototype.registerServiceWorker.call(client)).toBe(undefined);
        expect(registrations).toEqual(scoped ? [] : [["/web/service-worker.js", "/odoo"]]);
        ready.resolve(registration);
        await ready.promise;
        if (scoped) {
            expect(activated).toBe(false);
            active.state = "activated";
            active.dispatchEvent(new Event("statechange"));
        }
        await activation;
        expect(activated).toBe(true);
        expect(cacheClears).toBe(scoped ? 0 : 1);
    });
}

for (const [device, claims] of ["desktop", "mobile"].flatMap((device) =>
    [true, false].map((claims) => [device, claims])
)) {
    test(`The ${device} Pipeline checks for a controller after activation when the worker ${
        claims ? "claims" : "does not claim"
    }`, async () => {
        mockLocation.assign("/odoo/crm");
        patchWithCleanup(router, {
            get current() {
                return { action: "crm" };
            },
        });
        const ready = Promise.withResolvers();
        const activation = Promise.withResolvers();
        const active = Object.assign(new EventTarget(), { state: "activating" });
        const registration = { active, scope: `${mockLocation.origin}/odoo` };
        const workers = {
            controller: null,
            ready: ready.promise,
            async register(url, options) {
                expect.step([url, options.scope]);
                return registration;
            },
        };
        patchWithCleanup(navigator, { serviceWorker: workers });
        const onClear = () => expect.step("clear caches");
        rpcBus.addEventListener("CLEAR-CACHES", onClear);
        after(() => rpcBus.removeEventListener("CLEAR-CACHES", onClear));
        WebClient.prototype.registerServiceWorker.call({
            env: {
                crmOffline: {
                    isPhoneOrApp: () => device === "mobile",
                    isPipelineActionRequest: (action) => action === "crm",
                },
            },
            serviceWorkerActivationResolvers: activation,
        });
        ready.resolve(registration);
        await animationFrame();
        expect.verifySteps([["/web/service-worker.js", "/odoo"]]);
        workers.controller = claims ? active : null;
        active.state = "activated";
        active.dispatchEvent(new Event("statechange"));
        await activation.promise;
        expect.verifySteps(claims ? [] : ["clear caches"]);
    });
}

for (const initiator of ["link", "css"]) {
    test(`Boot inventory includes a font loaded by ${initiator} but not interactive emoji`, () => {
        const { head } = document.implementation.createHTMLDocument();
        const { origin } = browser.location;
        const font = `${origin}/web/assets/0123456/web.odoo_ui_icons.min.woff2`;
        const emoji = `${origin}/web/assets/1234567/web.assets_emoji.min.js`;
        const icon = `${origin}/web/static/img/favicon.ico`;
        head.innerHTML = `<script src="${emoji}"></script><link rel="icon" href="${icon}">`;
        const timing = new Map([
            [font, initiator],
            [emoji, "script"],
            [icon, "link"],
        ]);
        expect(getCrmBootResources(head, timing)).toEqual([
            { url: font, kind: "font" },
            { url: icon, kind: "image" },
        ]);
    });
}

test.tags("desktop");
test("A healthy insecure Pipeline switch loads views after the stock leave check", async () => {
    class Lead extends models.Model {
        _name = "crm.lead";
        name = fields.Char();
        _records = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: `Lead ${i + 1}` }));
        _views = {
            kanban: `<kanban js_class="crm_kanban">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            list: '<list js_class="crm_list"><field name="name"/></list>',
            search: "<search/>",
        };
    }
    defineModels([Lead]);
    defineMailModels();
    patchWithCleanup(browser, { isSecureContext: false });
    mockService("crm_offline", {
        trackPipelineSwitch() {
            expect.step("trackPipelineSwitch");
            return super.trackPipelineSwitch(...arguments);
        },
    });
    onRpc("crm.lead", "get_views", () => expect.step("get_views"));
    const {
        env: { bus },
    } = await mountWithCleanup(WebClient);
    rpc.setCache(null);
    const action = getService("action");
    await action.doAction({
        xml_id: "crm.crm_lead_action_pipeline",
        name: "Pipeline",
        res_model: "crm.lead",
        type: "ir.actions.act_window",
        views: [
            [false, "kanban"],
            [false, "list"],
        ],
    });
    expect.verifySteps(["get_views"]);

    patchWithCleanup(action, {
        switchView(viewType, props) {
            expect.step("switchView");
            expect(viewType).toBe("list");
            expect(props).toEqual({});
            return super.switchView(...arguments);
        },
    });
    const beforeLeave = ({ detail }) =>
        detail.push(() => {
            expect.step("beforeLeave");
            return true;
        });
    bus.addEventListener("CLEAR-UNCOMMITTED-CHANGES", beforeLeave);
    after(() => bus.removeEventListener("CLEAR-UNCOMMITTED-CHANGES", beforeLeave));

    await switchView("list");
    expect(".o_list_view .o_data_row").toHaveCount(8);
    expect.verifySteps(["switchView", "beforeLeave", "get_views"]);
});
