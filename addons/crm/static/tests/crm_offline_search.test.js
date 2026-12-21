import { CrmKanbanModel } from "@crm/views/crm_kanban/crm_kanban_model";
import { expect, test } from "@odoo/hoot";
import { click, queryFirst, waitFor } from "@odoo/hoot-dom";
import { animationFrame } from "@odoo/hoot-mock";
import { defineMailModels, startServer } from "@mail/../tests/mail_test_helpers";
import {
    defineActions,
    defineModels,
    fields,
    getService,
    mockService,
    models,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
} from "@web/../tests/web_test_helpers";
import { WebClient } from "@web/webclient/webclient";

class Stage extends models.Model {
    _name = "crm.stage";
    name = fields.Char();
    _records = [{ id: 1, name: "New" }];
}

class Lead extends models.Model {
    _name = "crm.lead";
    name = fields.Char();
    stage_id = fields.Many2one({ relation: "crm.stage" });
    _records = [{ id: 1, name: "First opportunity", stage_id: 1 }];
    _views = {
        kanban: `
            <kanban js_class="crm_kanban" default_group_by="stage_id">
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
        list: `<list js_class="crm_list"><field name="name"/></list>`,
        search: "<search/>",
    };
}

defineMailModels();
defineModels([Stage, Lead]);
defineActions([
    {
        id: 1,
        xml_id: "crm.crm_lead_action_pipeline",
        name: "Pipeline",
        res_model: "crm.lead",
        cache: true,
        views: [[false, "kanban"], [false, "list"]],
    },
]);

test("Reapply the saved kanban when the last grouped read included column openings", async () => {
    let model;
    let captured = Promise.withResolvers();
    const held = new Promise(() => {});
    const requested = Promise.withResolvers();
    let openings;
    let degraded = false;
    patchWithCleanup(CrmKanbanModel.prototype, {
        setup() {
            super.setup(...arguments);
            model = this;
        },
    });
    mockService("crm_offline", {
        secureContext: true,
        get ownerActive() {
            return true;
        },
        isPhoneOrApp: () => false,
        getStore: () => null,
        recordPipelineRender(pipeline) {
            this.state.pipelines = [pipeline];
            captured.resolve(pipeline);
            return true;
        },
        async readSaved(method) {
            return method === "listPipelines" ? this.state.pipelines : this.state.pipelines[0];
        },
    });
    onRpc("crm.lead", "web_read_group", ({ kwargs }) => {
        if (degraded) {
            requested.resolve(kwargs.opening_info);
            return held;
        }
        if (kwargs.opening_info) {
            openings = kwargs.opening_info;
            expect.step("Grouped read with column openings");
        }
    });
    onRpc("crm.lead", "web_search_read", () => (degraded ? held : undefined));

    const pyEnv = await startServer();
    await mountWithCleanup(WebClient);
    await getService("action").doAction(1);
    await captured.promise;
    expect(".o_kanban_record").toHaveCount(1);

    pyEnv["crm.lead"].create({ name: "New opportunity", stage_id: 1 });
    await model.root.groups[0].toggleAll();
    captured = Promise.withResolvers();
    await model.root.groups[0].toggleAll();
    await captured.promise;
    await animationFrame();
    expect.verifySteps(["Grouped read with column openings"]);
    expect(".o_kanban_record").toHaveCount(2);

    const crm = getService("crm_offline");
    const [saved] = crm.state.pipelines;
    degraded = true;
    crm.state.crmLost = true;
    expect(await model.env.searchModel.applySearch(saved)).toBe(true);
    expect(await requested.promise).toEqual(openings);
    await animationFrame();
    expect(".o_kanban_record").toHaveCount(2);
    expect(".o_kanban_record:contains('New opportunity')").toHaveCount(1);
    expect(".o_crm_offline_helper").toHaveCount(0);
});

test("The pipeline switcher refuses an unsaved list and opens it after an online visit", async () => {
    const capturedKanban = Promise.withResolvers();
    const capturedList = Promise.withResolvers();
    let degraded = false;
    mockService("crm_offline", {
        secureContext: true,
        get ownerActive() {
            return true;
        },
        isPhoneOrApp: () => false,
        getStore: () => null,
        recordPipelineRender(pipeline) {
            this.state.pipelines = [pipeline, ...this.state.pipelines.filter(
                (saved) => saved.viewType !== pipeline.viewType
            )];
            (pipeline.viewType === "list" ? capturedList : capturedKanban).resolve();
            return true;
        },
        async readSaved(method, [choice] = []) {
            const pipelines = this.state.pipelines;
            return method === "listPipelines" ? pipelines : choice
                ? pipelines.find((saved) => saved.viewType === choice.viewType && saved.teamId === choice.teamId)
                : pipelines[0];
        },
    });
    const held = new Promise(() => {});
    onRpc("crm.lead", "web_read_group", () => (degraded ? held : undefined));
    onRpc("crm.lead", "web_search_read", () => (degraded ? held : undefined));

    await startServer();
    await mountWithCleanup(WebClient);
    await getService("action").doAction(1);
    await capturedKanban.promise;
    const crm = getService("crm_offline");
    const isSmall = getService("ui").isSmall;

    async function viewButton(viewType) {
        if (!isSmall) {
            return queryFirst(`.o_switch_view.o_${viewType}`);
        }
        const toggle = ".o_control_panel_navigation .o_cp_switch_buttons .dropdown-toggle";
        if (queryFirst(toggle).getAttribute("aria-expanded") !== "true") {
            await click(toggle);
        }
        const label = viewType === "list" ? "List" : "Kanban";
        return waitFor(`.o_cp_switch_buttons .o-dropdown-item:contains('${label}')`);
    }

    degraded = crm.state.crmLost = true;
    await animationFrame();
    const unsaved = await viewButton("list");
    unsaved.click();
    await animationFrame();
    const reason = "Not saved on this device.";
    expect(unsaved.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(unsaved.getAttribute("aria-describedby"))?.textContent).toBe(reason);
    expect(".o_crm_offline_status_text[role=status][aria-live=polite]").toHaveText(/^Not saved on this device\./);
    expect(".o_data_row").toHaveCount(0);

    degraded = crm.state.crmLost = false;
    await animationFrame();
    (await viewButton("list")).click();
    await capturedList.promise;
    expect(".o_data_row").toHaveCount(1);
    (await viewButton("kanban")).click();
    await waitFor(".o_kanban_record");

    degraded = crm.state.crmLost = true;
    await animationFrame();
    (await viewButton("list")).click();
    await waitFor(".o_data_row");
    expect(".o_data_row").toHaveText(/First opportunity/);
});
