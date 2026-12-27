import { expect, test } from "@odoo/hoot";
import { queryAllTexts, waitFor, waitUntil } from "@odoo/hoot-dom";
import { defineMailModels } from "@mail/../tests/mail_test_helpers";
import { KanbanRecord } from "@web/views/kanban/kanban_record";
import {
    defineModels,
    destroyApp,
    editSearch,
    fields,
    getService,
    models,
    mountView,
    patchWithCleanup,
    validateSearch,
} from "@web/../tests/web_test_helpers";

class Lead extends models.Model {
    _name = "crm.lead";

    name = fields.Char();
    stage_id = fields.Many2one({ relation: "crm.stage" });
    activity_state = fields.Selection({ selection: [["planned", "Planned"]] });

    _records = [
        { id: 1, name: "Match North", stage_id: 1, activity_state: "planned" },
        { id: 2, name: "Match South", stage_id: 2, activity_state: "planned" },
        { id: 3, name: "Other", stage_id: 2, activity_state: "planned" },
    ];
}

class Stage extends models.Model {
    _name = "crm.stage";

    name = fields.Char();

    _records = [
        { id: 1, name: "New" },
        { id: 2, name: "Qualified" },
    ];
}

defineMailModels();
defineModels([Lead, Stage]);

test.tags("desktop");
test("the online CRM board sets up no more cards than stock on load or search", async () => {
    let setups = 0;
    patchWithCleanup(KanbanRecord.prototype, {
        setup() {
            setups++;
            super.setup();
        },
    });

    const measure = async (jsClass) => {
        setups = 0;
        await mountView({
            type: "kanban",
            resModel: "crm.lead",
            groupBy: ["stage_id"],
            config: { cache: true },
            jsClass,
            arch: `<kanban sample="1">
                <progressbar field="activity_state" colors='{"planned": "success"}'/>
                <templates><t t-name="card"><field name="name"/></t></templates>
            </kanban>`,
            searchViewArch: `<search><field name="name"/></search>`,
        });
        await waitFor(".o_kanban_record:text(Other)");
        expect(getService("crm_offline").isDegraded()).toBe(false);
        expect(queryAllTexts(".o_kanban_record")).toEqual(["Match North", "Match South", "Other"]);
        const load = setups;

        setups = 0;
        await editSearch("Match");
        await validateSearch();
        await waitUntil(() => queryAllTexts(".o_kanban_record").length === 2);
        expect(queryAllTexts(".o_kanban_record")).toEqual(["Match North", "Match South"]);
        const search = setups;
        destroyApp();
        return { load, search };
    };

    const stock = await measure();
    expect(stock.load).toBeGreaterThan(0);
    expect(stock.search).toBeGreaterThan(0);
    expect(await measure("crm_kanban")).toEqual(stock);
});
