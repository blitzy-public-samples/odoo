import { after, expect, test } from "@odoo/hoot";
import { waitFor } from "@odoo/hoot-dom";
import { onWillRender } from "@odoo/owl";
import { defineMailModels } from "@mail/../tests/mail_test_helpers";
import { SearchBar } from "@web/search/search_bar/search_bar";
import { KanbanRecord } from "@web/views/kanban/kanban_record";
import {
    defineModels,
    destroyApp,
    fields,
    models,
    mountView,
    onRpc,
    patchWithCleanup,
} from "@web/../tests/web_test_helpers";

class Lead extends models.Model {
    _name = "crm.lead";

    name = fields.Char();
    stage_id = fields.Many2one({ relation: "crm.stage" });

    _records = [
        { id: 1, name: "First opportunity", stage_id: 1 },
        { id: 2, name: "Second opportunity", stage_id: 1 },
    ];
}

class Stage extends models.Model {
    _name = "crm.stage";

    name = fields.Char();

    _records = [{ id: 1, name: "New" }];
}

defineMailModels();
defineModels([Lead, Stage]);

const SEARCH = ".o_control_panel input.o_searchview_input";
const CARD = ".o_kanban_record";

for (const replyDuringRender of [false, true]) {
    test.tags("desktop");
    test(`CRM focuses search before setting up cards with a ${replyDuringRender ? "fast" : "held"} reply`, async () => {
        let reply;
        let setups;
        let focusedAtSetup;
        onRpc("crm.lead", "web_read_group", async ({ parent }) => {
            await reply.promise;
            return parent();
        });
        patchWithCleanup(KanbanRecord.prototype, {
            setup() {
                setups++;
                focusedAtSetup &&= Boolean(document.activeElement?.matches(SEARCH));
                super.setup();
            },
        });
        let releaseDuringRender;
        patchWithCleanup(SearchBar.prototype, {
            setup() {
                super.setup();
                onWillRender(() => releaseDuringRender?.());
            },
        });

        async function measure(jsClass, releaseEarly) {
            reply = Promise.withResolvers();
            after(reply.resolve);
            releaseDuringRender = releaseEarly ? reply.resolve : undefined;
            setups = 0;
            focusedAtSetup = true;
            await mountView({
                type: "kanban",
                resModel: "crm.lead",
                groupBy: ["stage_id"],
                config: { actionXmlId: "crm.crm_lead_action_pipeline", cache: true },
                jsClass,
                arch: `<kanban sample="1"><templates>
                    <t t-name="card"><field name="name"/></t>
                </templates></kanban>`,
                searchViewArch: `<search><field name="name"/></search>`,
            });
            expect(SEARCH).toBeFocused();
            if (!releaseEarly) {
                expect(CARD).toHaveCount(0);
                expect(setups).toBe(0);
                reply.resolve();
            }
            await waitFor(`${CARD}:text(Second opportunity)`);
            expect(CARD).toHaveCount(2);
            expect(SEARCH).toBeFocused();
            expect(focusedAtSetup).toBe(true);
            destroyApp();
            return setups;
        }

        const stock = await measure(undefined, false);
        expect(stock).toBe(2);
        expect(await measure("crm_kanban", replyDuringRender)).toBe(stock);
    });
}
