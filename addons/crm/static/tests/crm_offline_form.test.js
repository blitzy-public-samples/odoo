import { defineCrmModels } from "@crm/../tests/crm_test_helpers";
import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
    getCrmOfflineCapability,
} from "@crm/offline/crm_offline_capabilities";
import { getCrmOfflineControlReasons, installCrmOfflineGate } from "@crm/offline/crm_offline_gate";
import { makeCrmButtonRpc } from "@crm/offline/crm_keyed_orm";
import "@crm/views/crm_form/crm_form";
import { after, animationFrame, expect, press, queryOne, test, tick } from "@odoo/hoot";
import { Component, signal, xml } from "@odoo/owl";
import {
    allowTranslations,
    contains,
    getService,
    mountWebClient,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { ConnectionLostError, RPCError, rpc } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { Mutex } from "@web/core/utils/concurrency";
import { FetchRecordError } from "@web/model/relational_model/errors";

const {
    Model: { prototype: form, Record },
    Controller: { prototype: controller },
    Renderer,
} = registry.category("views").get("crm_form");
const {
    StatusBarButtons: { prototype: statusBar },
} = Renderer.components;

defineCrmModels();
onRpc("/web/webclient/load_menus", async function (request) {
    const header = "X-Odoo-Menu-Owner";
    const { uid } = this.env;
    if (request.headers.get(header) === "1" && uid && uid !== serverState.publicUserId) {
        const proof = JSON.stringify([serverState.db, uid]);
        return Response.json(await this.loadMenus(), { headers: { [header]: proof } });
    }
});

test("Queued Won closes without reloading before the guarded write settles", async () => {
    const context = { allowed_company_ids: [1] };
    const method = "action_set_won_rainbowman";
    const params = { model: "crm.lead", method, args: [[41]], kwargs: { context } };
    const buttonRpc = makeCrmButtonRpc(
        {
            isDegraded: () => true,
            getWriteDecision: () => ({ status: S.PROTECTED_WRITE }),
        },
        {
            async submit(name, { kind, params, intake }) {
                expect.step({ name, kind, params, intake });
                return { queued: true };
            },
        }
    );
    expect(await buttonRpc(`/web/dataset/call_button/crm.lead/${method}`, params)).toEqual({
        type: "ir.actions.act_window_close",
        infos: { noReload: true },
    });
    expect.verifySteps([{ name: "crm", kind: "call_button", params, intake: "offline" }]);
});

for (const interruption of ["settled", "recut", "retired", "revoked", "navigated"]) {
    test(`A mounted form handles a ${interruption} reconnect read without painting its old result`, async () => {
        const waiting = Promise.withResolvers();
        const alsoWaiting = Promise.withResolvers();
        const stored = Promise.withResolvers();
        after(() => {
            waiting.resolve([]);
            alsoWaiting.resolve([]);
            stored.resolve(false);
        });
        const tokens = new Map();
        let revoked = false;
        let degraded = false;
        const owner = { epoch: "active" };
        const context = { ...user.context };
        const root = {
            resId: 41,
            config: { context, fields: {}, activeFields: {} },
            _values: {},
            _setData(data) {
                expect.step(data);
            },
        };
        const phone = ["settled", "recut"].includes(interruption);
        const requests = [waiting, alsoWaiting];
        let reads = 0;
        const read = (kind) => {
            expect.step(kind);
            return requests[reads++].promise;
        };
        const orm = { webRead: () => read("settlement read") };
        const crm = {
            owner,
            generation: 1,
            revalidationOrm(baseOrm) {
                expect(baseOrm).toBe(orm);
                expect.step("scoped ORM");
                return { webRead: () => read("scoped read") };
            },
            isCurrent: (generation) => generation === crm.generation,
            beginLoad(channel) {
                const token = { channel };
                tokens.set(channel, token);
                return token;
            },
            isLoadCurrent: (token) => tokens.get(token.channel) === token,
            isDegraded: () => degraded,
            isFormReadWithheld: () => false,
            isLeadRevoked: () => revoked,
            cacheOptions: () => ({ onSource: () => {} }),
            isPhoneOrApp: () => phone,
            state: { queueRevision: 1 },
            canUseSavedData: () => false,
            getOverlays: async () => [],
            capture(method, [id, snapshot], token, savedAt) {
                if (phone) {
                    expect(method).toBe("saveLead");
                    expect(id).toBe(root.resId);
                    expect(crm.isLoadCurrent(token)).toBe(true);
                    expect(savedAt > 0).toBe(true);
                    expect.step(["store", snapshot.records]);
                    return stored.promise;
                }
            },
            invalidateLead: (id) => expect.step(["revoked", id]),
        };
        const model = Object.assign(Object.create(form), {
            root,
            crmOffline: crm,
            crmIsActive: () => true,
            crmIsAlive: () => true,
            crmFormState: {},
            mutex: new Mutex(),
            hooks: { onRootUpdated: () => {} },
            notify: () => {},
            orm,
        });
        const load = model.startCrmFormLoad(root.resId, { root });
        load.withheld = true;
        load.needsScopeRead = true;
        model.drainCrmLeadRead(load);
        await tick();
        expect(reads).toBe(1);
        expect.verifySteps(["scoped ORM", "scoped read"]);
        if (phone) {
            load.needsSettlementRead = true;
            model.drainCrmLeadRead(load);
            await tick();
            expect.verifySteps([]);
        } else {
            crm.beginLoad("view");
            revoked = interruption === "revoked";
            if (interruption === "navigated") {
                model.startCrmFormLoad(42);
            }
        }
        waiting.resolve(phone ? [] : [{ id: 41, won_status: "pending" }]);
        if (phone) {
            await tick();
            expect(reads).toBe(2);
            expect.verifySteps(["settlement read"]);
            expect(model.crmFormState.helper.reason).toBe("held_read");
            expect.verifySteps([]);
            const won = { id: 41, name: "Applied name", won_status: "won" };
            alsoWaiting.resolve([won]);
            await tick();
            if (phone) {
                expect.verifySteps([["store", [won]]]);
                expect(model.crmFormState.helper.reason).toBe("held_read");
                degraded = interruption === "recut";
                stored.resolve(!degraded);
                await model.mutex.getUnlockedDef();
                if (degraded) {
                    expect(model.crmFormState.helper.reason).toBe("held_read");
                    expect.verifySteps([]);
                    return;
                }
            }
            expect(model.crmFormLoad.authorized).toBe(true);
            expect(model.root).toBe(root);
            expect(model.crmFormState.helper).toBe(null);
            expect.verifySteps([won]);
        } else {
            await model.mutex.getUnlockedDef();
            expect(reads).toBe(1);
            expect.verifySteps([]);
        }
    });
}

for (const retired of [false, true]) {
    test(`A ${
        retired ? "retired" : "current"
    } detached lead read does not expose diagnostics`, async () => {
        let currentToken;
        const model = Object.assign(Object.create(form), {
            orm: {},
            crmFormState: {},
            crmLoadConfigs: new WeakMap(),
            crmIsAlive: () => true,
            crmOffline: {
                owner: { epoch: "active" },
                generation: 1,
                beginLoad(channel) {
                    currentToken = { channel, generation: this.generation };
                    return currentToken;
                },
                isLoadCurrent: (token) => token === currentToken,
                isFormReadWithheld: () => false,
                isLeadRevoked: () => false,
                cacheOptions: () => ({ onSource: () => {} }),
                readSaved: async () => undefined,
            },
            canPaintCrmLead: () => false,
            showCrmLeadHelper: (_, reason) => expect.step(reason),
        });
        const rootLoad = Promise.withResolvers();
        model._getCacheParams({ isRoot: true, resId: 41 }, rootLoad.promise);
        const request = Promise.withResolvers();
        expect(await model.loadSavedCrmLead(model.crmFormLoad, request.promise)).toEqual({});
        expect.verifySteps(["held_read"]);
        if (retired) {
            model.startCrmFormLoad(42);
        }
        request.reject(new Error("Internal lead read failure"));
        await tick();
        expect.verifySteps(retired ? [] : ["held_read"]);
    });
}

test("A healthy desktop revisit keeps native missing-record handling after an RPC-cache hit", () => {
    allowTranslations();
    const load = { id: 41, saved: "rpc" };
    const model = Object.assign(Object.create(form), {
        crmFormLoad: load,
        crmIsAlive: () => true,
        crmFormState: {},
        crmOffline: {
            isDegraded: () => false,
            isLeadRevoked: () => false,
        },
    });
    expect(model.onCrmLeadReadError(load, new FetchRecordError([load.id]))).toBe(false);
});

for (const scoped of [false, true]) {
    test(`Cold form Back ${
        scoped ? "finds the known saved pipeline" : "rejects an unverified pipeline"
    }`, async () => {
        const destination = { actionId: 70, viewType: "kanban", path: "/odoo/crm" };
        const actionService = {
            currentController: {
                action: { xml_id: "crm.crm_lead_action_pipeline", id: 70, res_model: "crm.lead" },
            },
        };
        const view = Object.assign(Object.create(controller), {
            model: {
                crmOffline: {
                    action: actionService,
                    canUseSavedData: () => scoped,
                    isDegraded: () => true,
                    state: { pipelines: [destination] },
                },
            },
            env: { config: { breadcrumbs: [{ jsId: "virtual" }, { jsId: "form" }] } },
            actionService,
            isPipelineBreadcrumbBack: () => true,
            returnToSavedPipeline(options) {
                expect.step(this.findSavedBackPipeline(options));
            },
        });
        expect(view.crmControlFacts(A.SAVED_STATE, {})).toEqual({ savedBreadcrumb: scoped });
        if (scoped) {
            await view.onOfflineBreadcrumbBack({ preventDefault() {}, stopPropagation() {} });
            expect.verifySteps([{ destination }]);
        }
    });
}

for (const outcome of [
    "success",
    "server error",
    "lost reply",
    "lost reply after navigation",
    "already degraded",
    "degraded before dispatch",
]) {
    test(`Automated probability uses the native write contract: ${outcome}`, async () => {
        allowTranslations();
        const navigated = outcome === "lost reply after navigation";
        if (navigated) {
            await mountWebClient();
        }
        let degraded = outcome === "already degraded";
        const clickParams = { type: "object", name: "action_set_automated_probability" };
        const record = { resModel: "crm.lead", save: async () => true };
        const notification = navigated
            ? getService("notification")
            : {
                  add: (message, options) => expect.step([String(message), options]),
              };
        const view = Object.assign(Object.create(controller), {
            model: {
                root: record,
                crmOffline: { isDegraded: () => degraded, leadHeaderAction: () => undefined },
                notification,
            },
            props: { onSave: () => {} },
            env: { config: { setDisplayName: () => {} } },
            displayName: () => "Lead",
            canExecuteCrmAction(action) {
                expect(action).toBe(A.CONNECTION_ACTION);
                return !degraded;
            },
        });
        const url = `/web/dataset/call_button/crm.lead/${clickParams.name}`;
        const params = {
            model: "crm.lead",
            method: clickParams.name,
            args: [[41]],
            kwargs: { context: {} },
        };
        const warning =
            "The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.";
        const serverError = new RPCError();
        const reply = Promise.withResolvers();
        patchWithCleanup(rpc, {
            async _rpc(route, payload, settings) {
                if (route !== url) {
                    return super._rpc(route, payload, settings);
                }
                expect.step([route, payload]);
                if (navigated) {
                    return reply.promise;
                }
                if (outcome === "lost reply") {
                    throw new ConnectionLostError(url);
                }
                if (outcome === "server error") {
                    throw serverError;
                }
                return false;
            },
        });
        expect(await view.beforeExecuteActionButton(clickParams)).toBe(!degraded);
        if (degraded) {
            expect(clickParams.buttonRpc).toBe(undefined);
            expect.verifySteps([]);
        } else if (outcome === "degraded before dispatch") {
            degraded = true;
            await expect(clickParams.buttonRpc(url, params)).rejects.toThrow(
                OfflineUnavailableError
            );
            expect.verifySteps([]);
        } else if (navigated) {
            const action = getService("action");
            action.doActionButton({
                ...clickParams,
                resModel: "crm.lead",
                resId: 41,
                onClose: () => expect.step("original action resumed"),
            });
            expect.verifySteps([[url, params]]);
            await action.doAction({ type: "ir.actions.act_window_close" });
            reply.reject(new ConnectionLostError(url));
            await animationFrame();
            expect(".o_notification_content").toHaveText(warning);
            expect.verifySteps([]);
        } else if (outcome === "lost reply") {
            expect(await clickParams.buttonRpc(url, params)).toEqual({
                type: "ir.actions.act_window_close",
                infos: { noReload: true },
            });
            expect.verifySteps([
                [url, params],
                [warning, { type: "warning" }],
            ]);
        } else {
            const result = clickParams.buttonRpc(url, params);
            if (outcome === "server error") {
                expect(await result.catch((error) => error)).toBe(serverError);
            } else {
                expect(await result).toBe(false);
            }
            expect.verifySteps([[url, params]]);
        }
    });
}

for (const [action, scoped, lostReasonsSaved, pendingStateAction, available] of [
    [A.WON, true, false, false, true],
    [A.WON, true, false, true, false],
    [A.LOST, true, false, false, false],
    [A.LOST, true, true, false, true],
    [A.LOST, false, true, false, false],
]) {
    test(`The native and More markers agree for ${[
        action,
        scoped,
        lostReasonsSaved,
        pendingStateAction,
    ].join("/")}`, () => {
        const crm = {
            isDegraded: () => true,
            canUseSavedData: () => scoped,
            markerFor(action, facts) {
                const { status } = getCrmOfflineCapability(action, {
                    ...facts,
                    lostReasonsSaved,
                    pendingStateAction,
                    degraded: true,
                    secureContext: true,
                    ownerActive: true,
                    storageAvailable: true,
                    strictDurability: true,
                    keyAvailable: true,
                    registryHash: "current",
                    readiness: {
                        ready: true,
                        v: 1,
                        registry_hash: "current",
                        unsafe_paths: [],
                        onchange_fields: [],
                    },
                });
                return { available: status === S.PROTECTED_WRITE && action };
            },
        };
        const view = Object.assign(Object.create(controller), {
            model: { crmOffline: crm },
            crmHeaderAction: () => action,
            crmActionFacts: () => ({
                recordKnown: true,
                canWrite: true,
                record: { active: true, won_status: "pending", type: "opportunity" },
            }),
        });
        const clickParams = {};
        const header = Object.assign(Object.create(statusBar), {
            env: { crmFormController: view },
            props: { slots: { overflow: { crmActionButton: { clickParams } } } },
        });
        expect(view.crmHeaderMarker(clickParams).available).toBe(available && action);
        expect(header.offlineSlotAction("overflow")).toBe(available && action);
    });
}

test("Contact access explains the read-only field separately from the partner link", async () => {
    allowTranslations();
    class Contact extends Component {
        static components = { FormLabel: Renderer.components.FormLabel };
        static template = xml`
            <div data-crm-offline-surface="">
                <FormLabel id="'partner_id'" fieldName="'partner_id'" string="'Contact'"
                    record="this.record" fieldInfo="{ field: {}, viewType: 'form', required: 'False' }"/>
                <a id="partner-link" href="/odoo/res.partner/41">Acme</a>
            </div>`;
        record = {
            resModel: "crm.lead",
            data: { partner_id: 41 },
            isFieldInvalid: () => false,
            evalContextWithVirtualIds: {},
            fields: { partner_id: {} },
            model: { crmOffline: { isDegraded: () => true } },
        };
    }
    await mountWithCleanup(Contact);
    const decide = () => ({ status: S.UNAVAILABLE, reason: "not_saved" });
    after(
        installCrmOfflineGate({
            isActive: () => true,
            decide,
            announceReason: (text, navigation) => expect.step([String(text), navigation]),
        })
    );
    const label = 'label[for="partner_id"]';
    const description = queryOne(label).getAttribute("aria-describedby");
    const reason = "This updates other information. Change it when connected.";
    expect(label).toHaveAttribute("tabindex", "0");
    expect(document.getElementById(description)?.textContent).toBe(reason);
    expect(getCrmOfflineControlReasons(decide)).toEqual([
        { kind: A.FORM_FIELD, reasons: ["field_unavailable"] },
        { kind: A.SAVED_STATE, reasons: ["not_saved"] },
    ]);
    await contains(label).click();
    queryOne(label).focus();
    await press("Enter");
    await contains("#partner-link").click();
    expect.verifySteps([
        [reason, false],
        [reason, false],
        ["Not saved on this device.", true],
    ]);
});

for (const accepted of [true, false]) {
    test(`The breadcrumb ${
        accepted ? "uses the accepted local name" : "does not publish the refused name"
    }`, () => {
        const values = { name: "Local name" };
        const model = {
            crmOffline: { announce: (reason) => expect.step(reason) },
            orm: {
                consumeQueuedCrmSave: () =>
                    accepted && { value: { request: { params: { args: [[41], values] } } } },
            },
            hooks: { onRootUpdated: () => expect.step(controller.displayName.call(view)) },
        };
        const record = Object.assign(Object.create(Record.prototype), {
            _config: { resModel: "crm.lead", resId: 41, activeFields: {} },
            model,
            _values: { display_name: "Previous name", name: "Previous name" },
            _changes: { name: "Local name" },
            data: { display_name: "Previous name" },
        });
        model.root = record;
        model.crmSave = { record };
        const view = { model, getOfflineLeadHelper: () => undefined };
        expect(record._offlineSave()).toBe(accepted);
        expect(controller.displayName.call(view)).toBe(accepted ? "Local name" : "Previous name");
        expect.verifySteps([accepted ? "Local name" : "change_not_saved"]);
    });
}

for (const [height, userScroll] of [
    [600, false],
    [240, false],
    [600, true],
]) {
    test(`Mobile reconnect ${
        userScroll
            ? "keeps deliberate scroll input"
            : `preserves scroll through ${height}px of authorized history`
    }`, async () => {
        const phase = signal("saved");
        const record = {};
        class ScrollableForm extends Component {
            static template = xml`
                <div t-ref="this.rootRef">
                    <div class="o_form_view_container overflow-auto" style="height: 100px; overflow-anchor: auto">
                        <div class="o_control_panel position-sticky top-0" t-att-style="this.phase() === 'saved' ? 'height: 20px' : 'height: 5px'"/>
                        <main class="o_content" style="height:100%">
                            <div t-if="this.getOfflineLeadHelper()" class="o_crm_form_helper">
                                <div class="o_crm_offline_helper">Waiting</div>
                            </div>
                            <div t-else="" class="o_form_renderer" t-att-style="'height: ' + this.height + 'px'">
                                <div class="o-mail-Chatter">
                                    <div t-if="this.phase() === 'saved' or this.phase() === 'authorized'" class="o-mail-Message" data-persistent="">
                                        <t t-out="this.phase()"/>
                                    </div>
                                </div>
                            </div>
                        </main>
                    </div>
                </div>`;
            rootRef = signal.ref();
            model = { root: record, crmFormLoad: { root: record } };
            phase = phase;
            reserveCrmScrollPosition = controller.reserveCrmScrollPosition;
            get height() {
                return { saved: 600, loading: 120, metadata: 220, authorized: height }[
                    this.phase()
                ];
            }
            getOfflineLeadHelper() {
                return this.phase() === "held" && { reason: "held_read" };
            }
            setup() {
                controller.setupCrmReconnectScroll.call(this);
            }
        }
        const view = await mountWithCleanup(ScrollableForm);
        const container = queryOne(".o_form_view_container");
        const panel = queryOne(".o_control_panel");
        container.scrollTop = 350;
        phase.set("held");
        view.env.bus.trigger("CRM_OFFLINE:REVALIDATING", { paint: [] });
        expect(container.style.overflowAnchor).toBe("none");
        expect(".o_form_renderer").toHaveCount(1);
        await animationFrame();
        expect(".o_form_renderer").toHaveCount(0);
        const helper = queryOne(".o_crm_offline_helper");
        expect(helper).toHaveClass("position-sticky");
        expect(helper.getBoundingClientRect().top).toBe(panel.getBoundingClientRect().bottom);
        expect(container.scrollTop).toBe(350);
        expect(container.style.overflowAnchor).toBe("none");
        if (userScroll) {
            container.dispatchEvent(new WheelEvent("wheel", { deltaY: -50 }));
            container.scrollTop = 300;
        }
        const top = userScroll ? 300 : 350;
        for (const partial of ["loading", "metadata"]) {
            phase.set(partial);
            await animationFrame();
            expect(".o_form_renderer").toHaveCount(1);
            expect(".o-mail-Message").toHaveCount(0);
            expect(panel.getBoundingClientRect().height).toBe(20);
            expect(container.scrollTop).toBe(top);
        }
        phase.set("authorized");
        await animationFrame();
        expect(".o-mail-Message").toHaveText("authorized");
        expect(".o_crm_reconnect_scroll_space").toHaveCount(0);
        expect(panel.style.minBlockSize).toBe("");
        expect(queryOne(".o_content").style.minBlockSize).toBe("");
        expect(container.style.overflowAnchor).toBe("auto");
        expect(container.scrollTop).toBe(
            Math.min(top, container.scrollHeight - container.clientHeight)
        );
    });
}

for (const current of [true, false]) {
    test(`Reconnect ${
        current
            ? "keeps the pending title over a fresh lead read"
            : "ignores an overlay from a retired read"
    }`, async () => {
        const overlays = Promise.withResolvers();
        const model = Object.assign(Object.create(form), {
            crmOffline: {
                state: { queueRevision: 1 },
                canUseSavedData: () => false,
                getOverlays: () => overlays.promise,
            },
        });
        const data = {
            id: 41,
            name: "Previous name",
            display_name: "Previous name",
            stage_id: { id: 1 },
        };
        let isCurrent = true;
        const projected = model.projectCrmLead(
            { id: 41 },
            data,
            {
                name: {},
                display_name: {},
                stage_id: {},
            },
            () => isCurrent
        );
        isCurrent = current;
        overlays.resolve([
            {
                value: {
                    request: {
                        params: {
                            model: "crm.lead",
                            method: "web_save",
                            args: [[41], { name: "Pending name", stage_id: 2 }],
                        },
                    },
                },
            },
        ]);
        expect(await projected).toEqual(
            current ? { ...data, name: "Pending name", display_name: "Pending name" } : data
        );
        expect(data.name).toBe("Previous name");
    });
}

for (const state of ["empty", "blocked"]) {
    test(`A saved form skips reading overlays for a current ${state} queue`, async () => {
        const model = Object.assign(Object.create(form), {
            offlinePlugin: { keyedRevision: () => 1 },
            crmOffline: {
                state: { queueRevision: 1 },
                canUseSavedData: () => true,
                getTargetEntries: () =>
                    state === "blocked" ? [{ state, route: { action: "edit" } }] : [],
                getOverlays: async () => {
                    expect.step("read overlays");
                    return [];
                },
            },
        });
        const record = { id: 41, name: "Saved name" };
        expect(await model.projectCrmLead({ id: 41 }, record, { name: {} }, () => true)).toBe(
            record
        );
        expect.verifySteps([]);
    });
}
