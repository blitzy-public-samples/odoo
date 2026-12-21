import {
    CRM_OFFLINE_ACTIONS as A,
    CRM_OFFLINE_STATUS as S,
    getCrmOfflineCapability,
    getCrmOfflineFieldDecision,
} from "@crm/offline/crm_offline_capabilities";
import { installCrmOfflineGate } from "@crm/offline/crm_offline_gate";
import { after, expect, getFixture, test } from "@odoo/hoot";
import { allowTranslations } from "@web/../tests/web_test_helpers";

const firstOutage = {
    degraded: true,
    protectOnline: false,
    secureContext: true,
    ownerActive: true,
    storageAvailable: true,
    strictDurability: true,
    keyAvailable: false,
    registryHash: "current",
    canWrite: true,
    recordKnown: true,
};

const readiness = {
    ready: true,
    v: 1,
    registry_hash: "current",
    unsafe_paths: [],
    onchange_fields: [],
};

test("Desktop protected controls need session readiness before a queue key", () => {
    const actions = [
        [A.QUICK_CREATE, { columnSaved: true, quickCreateViewSaved: true }],
        [A.KANBAN_PRIORITY, {}],
        [A.FORM_FIELD, { fieldName: "priority", fieldType: "selection" }],
        [A.STATUSBAR_STAGE, {
            record: { active: true, type: "opportunity", won_status: "pending" },
            stagesSaved: true,
        }],
    ];
    for (const [action, facts] of actions) {
        const context = { ...firstOutage, ...facts };
        expect(getCrmOfflineCapability(action, { ...context, degraded: false }).status).toBe(S.ONLINE);
        expect(getCrmOfflineCapability(action, context)).toEqual({
            status: S.UNAVAILABLE,
            reason: "not_ready",
        });
        expect(getCrmOfflineCapability(action, {
            ...context, readiness: { ...readiness, registry_hash: "previous" },
        }).reason).toBe("not_ready");
        expect(getCrmOfflineCapability(action, { ...context, readiness }).reason).toBe("key_unavailable");
        expect(getCrmOfflineCapability(action, { ...context, readiness, keyAvailable: true }).status).toBe(
            S.PROTECTED_WRITE
        );
    }
});

test("A refused form priority star exposes the field eligibility reason", () => {
    allowTranslations();
    const fixture = getFixture();
    fixture.innerHTML = `
        <div class="o_action o_form_view">
            <div class="o_field_widget" name="priority">
                <span class="o_priority_star" role="radio" tabindex="0" aria-checked="false"/>
            </div>
        </div>`;
    const star = fixture.querySelector(".o_priority_star");
    const reason = "The server can't receive offline changes yet.";
    const removeGate = installCrmOfflineGate({
        isActive: () => true,
        decide(action) {
            if (action === A.FORM_FIELD) {
                return getCrmOfflineFieldDecision("priority", { ...firstOutage, fieldType: "selection" });
            }
            return getCrmOfflineCapability(action, firstOutage);
        },
        announceReason: (message) => expect.step(String(message)),
    });
    after(removeGate);
    star.addEventListener("click", () => expect.step("activated"));
    star.click();
    expect(star.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(star.getAttribute("aria-describedby"))?.textContent).toBe(reason);
    expect.verifySteps([reason]);
});
