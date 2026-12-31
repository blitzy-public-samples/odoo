import { animationFrame, expect, test } from "@odoo/hoot";
import {
    defineActions,
    defineModels,
    fields,
    getService,
    models,
    mountWebClient,
    onRpc,
    patchWithCleanup,
    useTestClientAction,
} from "@web/../tests/web_test_helpers";
import { user } from "@web/core/user";

class ButtonRecord extends models.Model {
    _name = "test.button.record";

    name = fields.Char();
    _records = [{ id: 14, name: "Button record" }];
    _views = { form: '<form><field name="name"/></form>' };
}

defineModels([ButtonRecord]);

const objectUrl = "/web/dataset/call_button/test.button.record/confirm_record";
const modal = ".o_technical_modal";
const actionContent = ".test_client_action";

function objectButton(overrides) {
    return {
        type: "object",
        name: "confirm_record",
        resModel: "test.button.record",
        resIds: [21, 22],
        args: "['Keep', 3, true, {'delta': 2}]",
        context: { source: "form", shared: "caller", parent_action_id: 99 },
        buttonContext: { target: "button", shared: "button" },
        ...overrides,
    };
}

function expectedObjectParams(ids) {
    return {
        args: [ids, "Keep", 3, true, { delta: 2 }],
        kwargs: { context: { source: "form", shared: "button", target: "button" } },
        model: "test.button.record",
        method: "confirm_record",
    };
}

function observeRpc(url, respond, matches = () => true) {
    const requests = [];
    onRpc(url, async (request) => {
        const { jsonrpc, method, params } = await request.clone().json();
        if (matches(params)) {
            requests.push({ httpMethod: request.method, jsonrpc, method, params });
            return respond?.();
        }
    });
    return requests;
}

function jsonRpcRequest(params) {
    return { httpMethod: "POST", jsonrpc: "2.0", method: "call", params };
}

async function openButtonDialog(action, onClose) {
    await action.doAction(
        {
            name: "Confirm record",
            type: "ir.actions.act_window",
            res_model: "test.button.record",
            res_id: 14,
            target: "new",
            views: [[false, "form"]],
        },
        { onClose }
    );
    await animationFrame();
    expect(`${modal} .o_form_view`).toHaveCount(1);
}

async function clickObjectButton(action, { custom, single, respond, requests }) {
    const calls = [];
    const params = objectButton(single ? { resId: 14 } : {});
    if (custom) {
        params.buttonRpc = async (...args) => {
            calls.push(args);
            return respond();
        };
    }
    await action.doActionButton(params);
    await animationFrame();
    const payload = expectedObjectParams(single ? [14] : [21, 22]);
    expect(calls).toEqual(custom ? [[objectUrl, payload]] : []);
    expect(requests).toEqual(custom ? [] : [jsonRpcRequest(payload)]);
}

for (const custom of [true, false]) {
    const transport = custom ? "custom RPC" : "default RPC";

    test(`${transport} opens the returned action`, async () => {
        const clientAction = useTestClientAction();
        const respond = () => ({ ...clientAction, params: { description: "Returned action" } });
        const requests = observeRpc(objectUrl, respond);
        await mountWebClient();
        expect(actionContent).toHaveCount(0);

        await clickObjectButton(getService("action"), { custom, single: true, respond, requests });

        expect(actionContent).toHaveText("ClientAction_Returned action");
    });

    test(`${transport} closes the dialog when the button returns false`, async () => {
        const respond = () => false;
        const requests = observeRpc(objectUrl, respond);
        await mountWebClient();
        const action = getService("action");
        await openButtonDialog(action, () => expect.step("dialog closed"));

        await clickObjectButton(action, { custom, single: false, respond, requests });

        expect(modal).toHaveCount(0);
        expect.verifySteps(["dialog closed"]);
    });

    test(`${transport} shows the returned reward`, async () => {
        patchWithCleanup(user, { showEffect: true });
        const respond = () => ({
            type: "ir.actions.act_window_close",
            effect: { type: "rainbow_man", message: "Record confirmed", fadeout: "no" },
        });
        const requests = observeRpc(objectUrl, respond);
        await mountWebClient();
        expect(".o_reward").toHaveCount(0);

        await clickObjectButton(getService("action"), { custom, single: true, respond, requests });

        expect(".o_reward").toHaveCount(1);
        expect(".o_reward .o_reward_msg_content").toHaveText("Record confirmed");
    });
}

test("a rejected custom RPC keeps the dialog open without a fallback", async () => {
    const requests = observeRpc(objectUrl, () => false);
    await mountWebClient();
    const action = getService("action");
    await openButtonDialog(action);
    const calls = [];

    await expect(
        action.doActionButton(
            objectButton({
                buttonRpc: async (...args) => {
                    calls.push(args);
                    throw new Error("Button call refused");
                },
            })
        )
    ).rejects.toThrow("Button call refused");
    await animationFrame();

    expect(calls).toEqual([[objectUrl, expectedObjectParams([21, 22])]]);
    expect(requests).toEqual([]);
    expect(`${modal} .o_form_view`).toHaveCount(1);
});

test("an action button loads its action without using the custom RPC", async () => {
    const actionId = 71;
    const clientAction = useTestClientAction();
    defineActions([{ ...clientAction, id: actionId, params: { description: "Loaded action" } }]);
    const loads = observeRpc(
        "/web/action/load",
        undefined,
        (params) => params.action_id === actionId
    );
    const objectRequests = observeRpc(`/web/dataset/call_button/test.button.record/${actionId}`);
    const calls = [];
    await mountWebClient();
    expect(actionContent).toHaveCount(0);

    await getService("action").doActionButton(
        objectButton({
            type: "action",
            name: actionId,
            resId: 14,
            resIds: [14, 21],
            buttonRpc: async (...args) => {
                calls.push(args);
                return false;
            },
        })
    );
    await animationFrame();

    expect(loads).toEqual([
        jsonRpcRequest({
            action_id: actionId,
            context: {
                ...user.context,
                source: "form",
                shared: "button",
                target: "button",
                active_id: 14,
                active_ids: [14, 21],
                active_model: "test.button.record",
            },
        }),
    ]);
    expect(calls).toEqual([]);
    expect(objectRequests).toEqual([]);
    expect(actionContent).toHaveText("ClientAction_Loaded action");
});

test("a special close button dismisses the dialog without a button RPC", async () => {
    const requests = observeRpc(objectUrl);
    const calls = [];
    await mountWebClient();
    const action = getService("action");
    await openButtonDialog(action, () => expect.step("dialog closed"));

    await action.doActionButton(
        objectButton({
            special: "cancel",
            resId: 14,
            buttonRpc: async (...args) => {
                calls.push(args);
                return false;
            },
        })
    );
    await animationFrame();

    expect(calls).toEqual([]);
    expect(requests).toEqual([]);
    expect(modal).toHaveCount(0);
    expect.verifySteps(["dialog closed"]);
});
