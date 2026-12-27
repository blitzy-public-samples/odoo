import { crmModels } from "@crm/../tests/crm_test_helpers";
import "@crm/offline/crm_offline_service";
import { crmListView } from "@crm/views/crm_list/crm_list_view";
import { after, describe, expect, microTick, test, waitFor, waitUntil } from "@odoo/hoot";
import { onWillRender } from "@odoo/owl";
import {
    contains,
    defineActions,
    defineModels,
    fields,
    getService,
    MockServer,
    models,
    mountWithCleanup,
    patchWithCleanup,
    waitUntilIdle,
} from "@web/../tests/web_test_helpers";
import { RPCCache, setRPCCache } from "@web/core/network/rpc_cache";
import { session } from "@web/session";
import { Field } from "@web/views/fields/field";
import { ListRenderer } from "@web/views/list/list_renderer";
import { WebClient } from "@web/webclient/webclient";

class Lead extends models.Model {
    _name = "crm.lead";
    active = fields.Boolean({ default: true });
    name = fields.Char();
    priority = fields.Selection({
        selection: [
            ["0", "Low"],
            ["1", "High"],
        ],
    });
    _records = [
        { id: 1, name: "First", priority: "0" },
        { id: 2, name: "Second", priority: "1" },
    ];
    _views = {
        "list,1": '<list><field name="name"/><field name="priority" widget="priority"/></list>',
        "list,2":
            '<list js_class="crm_list"><field name="name"/><field name="priority" widget="priority"/></list>',
        search: "<search/>",
    };
}

defineModels({ ...crmModels, CrmLead: Lead });
defineActions(
    [1, 2].map((id) => ({
        id,
        name: "Leads",
        cache: true,
        res_model: "crm.lead",
        views: [[id, "list"]],
    }))
);

describe.current.tags("desktop");

function countListRenders() {
    let counts;
    const reset = () => (counts = { lists: 0, rows: 0, fields: 0 });
    reset();
    patchWithCleanup(ListRenderer.prototype, {
        setup() {
            super.setup(...arguments);
            onWillRender(() => counts.lists++);
        },
        getRowClass() {
            counts.rows++;
            return super.getRowClass(...arguments);
        },
    });
    patchWithCleanup(Field.prototype, {
        get classNames() {
            counts.fields++;
            return super.classNames;
        },
    });
    return reset;
}

async function mountHealthyDesktop() {
    const cache = new RPCCache(
        "crm_list_render",
        session.registry_hash,
        session.browser_cache_secret
    );
    setRPCCache(cache);
    after(() => {
        cache.retire();
        setRPCCache(null);
    });
    const webClient = await mountWithCleanup(WebClient);
    const crmOffline = getService("crm_offline");
    expect(crmOffline.isDegraded()).toBe(false);
    expect(crmOffline.isPhoneOrApp()).toBe(false);
    return webClient;
}

test("Healthy CRM list matches stock list render counts on load and archive", async () => {
    const reset = countListRenders();
    const webClient = await mountHealthyDesktop();
    const measure = async (actionId) => {
        const load = reset();
        await getService("action").doAction(actionId, { clearBreadcrumbs: true });
        await waitFor(".o_data_row:nth-child(2)");
        await waitUntilIdle(webClient);
        expect(".o_data_row").toHaveCount(2);
        await contains(".o_data_row:first-child .o_list_record_selector input").click();
        await contains(".o_cp_action_menus .dropdown-toggle").click();
        await contains(".o-dropdown--menu .o_menu_item:contains(Archive)").click();
        const archive = reset();
        await contains(".modal .modal-footer .btn-primary").click();
        await waitUntil(() => document.querySelectorAll(".o_data_row").length === 1);
        await waitUntilIdle(webClient);
        expect(".o_data_row").toHaveText("Second");
        return { load, archive };
    };
    const stock = await measure(1);
    MockServer.env["crm.lead"].write([1], { active: true });
    const crm = await measure(2);
    for (const step of ["load", "archive"]) {
        for (const count of Object.values(stock[step])) {
            expect(count).toBeGreaterThan(0);
        }
        expect(crm[step]).toEqual(stock[step], { message: step });
    }
});

test("Network confirmation without changed rows does not redraw a healthy CRM list", async () => {
    const reset = countListRenders();
    let confirm;
    const preview = { source: "ram", savedAt: Date.now() };
    patchWithCleanup(crmListView.Model.prototype, {
        publishRoot(token, source = token.attempt?.initial) {
            if (source?.source === "network") {
                confirm = () => {
                    super.publishRoot(token, source);
                    return this.crmRendered.source;
                };
                return super.publishRoot(token, preview);
            }
            return super.publishRoot(token, source);
        },
    });
    const webClient = await mountHealthyDesktop();
    await getService("action").doAction(2, { clearBreadcrumbs: true });
    await waitFor(".o_data_row:nth-child(2)");
    await waitUntil(() => Boolean(confirm));
    await waitUntilIdle(webClient);
    const refresh = reset();
    expect(confirm()).toMatchObject({ source: "network" });
    await microTick();
    await waitUntilIdle(webClient);
    expect(refresh).toEqual({ lists: 0, rows: 0, fields: 0 });
});
