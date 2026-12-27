import "@crm/offline/crm_offline_service";
import { after, expect, test, tick } from "@odoo/hoot";
import * as owl from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import * as network from "@web/core/network/rpc";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import * as offlineScope from "@web/core/offline/offline_scope";
import { Registry } from "@web/core/registry";
import { userBus } from "@web/core/user";

const READY = "/crm/offline/ready";
const WRAP_KEY = "12".repeat(32);
const ACCESS_VERSION = "checked-access-version";

function makeCoordinator() {
    const owner = { db: "crm_fixture", uid: 7, epoch: "test-epoch", state: "active" };
    const scope = { owner, registryHash: "current-registry", companyIds: [1] };
    const ready = {
        ready: true,
        registry_hash: scope.registryHash,
        v: 1,
        unsafe_paths: [],
        onchange_fields: [],
        access_signature: "a1".repeat(32),
        wrap_key: WRAP_KEY,
    };
    const harness = { reply: async () => ready, scope, ready, prepare: async () => ({}) };
    let active = owner;
    let assurance = scope;
    let readQueueKey = () => null;
    const offline = {
        configureKeyed(_name, config) {
            harness.config = config;
        },
        isOffline: () => false,
        getKeyedReadiness: () => assurance,
        invalidateKeyedReadiness() {
            assurance = null;
        },
    };
    const imports = {
        "@odoo/owl": {
            ...owl,
            effect: () => () => {},
            onWillDestroy: after,
            useListener: () => {},
            usePlugin: (plugin) => (plugin === OfflinePlugin ? offline : null),
        },
        "@web/core/browser/browser": {
            browser: {
                XMLHttpRequest: browser.XMLHttpRequest,
                navigator: {},
                requestIdleCallback: () => 0,
            },
        },
        "@web/core/network/rpc": {
            ...network,
            rpc: async (route, params) => {
                expect(route).toBe(READY);
                expect(params).toEqual({ owner: `${owner.db}:${owner.uid}` });
                return harness.reply(params);
            },
        },
        "@web/core/offline/offline_scope": {
            ...offlineScope,
            offlineHandlers: new Registry(),
            getOfflineBootEpoch: () => null,
            registerPurge: () => () => {},
            getBoundOfflineOwner: () => active,
            isOwnerActive: async (candidate) => candidate === active,
            getQueueKey: async () => readQueueKey(),
            prepareQueueKey: (secret) => {
                expect(secret === WRAP_KEY).toBe(true);
                expect.step("prepare queue key");
                return harness.prepare();
            },
            endOfflineOwner: async (reason) => {
                expect(reason).toBe("owner_changed");
                active = null;
            },
        },
        "@web/core/registry": { registry: new Registry() },
        "@web/core/user": {
            user: { userId: owner.uid, context: { allowed_company_ids: scope.companyIds } },
            userBus,
        },
        "@web/session": { session: { db: owner.db, registry_hash: scope.registryHash } },
    };
    const { loader } = odoo;
    const { crmOfflineService } = loader.factories
        .get("@crm/offline/crm_offline_service")
        .fn((name) => imports[name] ?? loader.require(name));
    const crm = crmOfflineService.start(
        { bus: new owl.EventBus() },
        { action: {}, orm: {}, pwa: {}, ui: {} }
    );
    crm.owner = owner;
    crm.state.ownerActive = crm.state.availability = crm.strictDurability = true;
    crm.getStore = async () => ({
        async getAccessVersion({ accessVersion }) {
            expect.step("check access version");
            expect(accessVersion).toBe(ACCESS_VERSION);
            return { version: ACCESS_VERSION };
        },
    });
    crm.revalidateData = async () => {
        expect.step("check saved IDs");
        return { scopes: [], accessVersion: ACCESS_VERSION };
    };
    crm.refreshSavedFacts = async () => {
        expect.step("refresh saved facts");
    };
    crm.refreshSavedLeads = async () => {
        expect.step("refresh saved leads");
        return true;
    };
    crm.saveIntakeReadiness = async (_scope, readiness) => {
        expect.step(readiness ? "save readiness" : "clear readiness");
        expect(Object.hasOwn(readiness ?? {}, "wrap_key")).toBe(false);
    };
    return {
        ...harness,
        crm,
        offline,
        setReply: (reply) => {
            harness.reply = reply;
        },
        setPrepare: (prepare) => {
            harness.prepare = prepare;
        },
        setQueueKey: (read) => {
            readQueueKey = read;
        },
    };
}

for (const [field, value, description = field] of [
    ["ready", "true"],
    ["registry_hash", "other-registry"],
    ["v", "1"],
    ["unsafe_paths", [false]],
    ["onchange_fields", null],
    ["access_signature", ""],
    ["access_signature", "ab".repeat(31), "short access_signature"],
    ["access_signature", "AB".repeat(32), "uppercase access_signature"],
    ["access_signature", "xy".repeat(32), "non-hex access_signature"],
    ["wrap_key", undefined, "missing wrap_key"],
    ["wrap_key", "xx".repeat(32), "non-hex wrap_key"],
]) {
    test(`Readiness with invalid ${description} does not authorize replay`, async () => {
        const { crm, config, scope, ready, setReply } = makeCoordinator();
        setReply(async () => ({ ...ready, [field]: value }));
        config.onCheckStart({ onlineBoot: true });
        expect(await config.revalidate(scope, () => true)).toBe(null);
        expect(crm.state.guardUnavailable).toBe(true);
        expect.verifySteps(["clear readiness"]);
    });
}

for (const first of ["queue key", "saved IDs"]) {
    test(`Replay preflight waits for both checks with ${first} ready first`, async () => {
        const { crm, config, scope, ready, setReply, setPrepare } = makeCoordinator();
        const requestStarted = Promise.withResolvers();
        const response = Promise.withResolvers();
        const idsStarted = Promise.withResolvers();
        const ids = Promise.withResolvers();
        const keyStarted = Promise.withResolvers();
        const key = Promise.withResolvers();
        const refresh = Promise.withResolvers();
        const checked = {
            scopes: [{ context: { allowed_company_ids: scope.companyIds } }],
            accessVersion: ACCESS_VERSION,
        };
        after(() => {
            response.resolve(ready);
            ids.resolve(checked);
            key.resolve({});
            refresh.resolve(true);
        });
        setReply(async () => {
            requestStarted.resolve();
            return response.promise;
        });
        setPrepare(() => {
            keyStarted.resolve();
            return key.promise;
        });
        crm.revalidateData = async () => {
            expect.step("check saved IDs");
            idsStarted.resolve();
            return ids.promise;
        };
        crm.refreshSavedLeads = () => {
            expect.step("refresh saved leads");
            return refresh.promise;
        };

        config.onCheckStart({ onlineBoot: true });
        let finished = false;
        const replay = config
            .revalidate(scope, () => true)
            .then((report) => {
                finished = true;
                return report;
            });
        await requestStarted.promise;
        expect.verifySteps([]);
        response.resolve(ready);
        await Promise.all([idsStarted.promise, keyStarted.promise]);
        expect.verifySteps(["prepare queue key", "check saved IDs"]);
        if (first === "queue key") {
            key.resolve({});
        } else {
            ids.resolve(checked);
        }
        await tick();
        expect(finished).toBe(false);
        expect.verifySteps([]);
        ids.resolve(checked);
        key.resolve({});
        await tick();
        expect(finished).toBe(false);
        expect.verifySteps(["refresh saved leads"]);
        refresh.resolve(true);
        const report = await replay;
        expect(report.ready).toBe(true);
        expect(Object.hasOwn(report, "wrap_key")).toBe(false);
        expect.verifySteps(["save readiness", "check access version", "refresh saved facts"]);
    });
}

test("A valid unready reply checks saved IDs without preparing a queue key", async () => {
    const { config, scope, ready, setReply } = makeCoordinator();
    setReply(async () => ({ ...ready, ready: false }));
    config.onCheckStart({ onlineBoot: true });
    const report = await config.revalidate(scope, () => true);
    expect(report.ready).toBe(false);
    expect(Object.hasOwn(report, "wrap_key")).toBe(false);
    expect.verifySteps([
        "clear readiness",
        "check saved IDs",
        "refresh saved leads",
        "check access version",
        "refresh saved facts",
    ]);
});

for (const retained of [true, false]) {
    test(`Desktop reports a ${
        retained ? "retained" : "missing"
    } queue key after drain without readiness traffic`, async () => {
        const { crm, config, scope, ready, setQueueKey, setReply } = makeCoordinator();
        crm.state.keyAvailable = true;
        setQueueKey(() => {
            expect.step("read queue key");
            return retained ? {} : null;
        });
        setReply(async () => {
            expect.step("request readiness");
            return ready;
        });

        await config.renewQueueKey(scope);

        expect(crm.state.keyAvailable).toBe(retained);
        expect.verifySteps(["read queue key"]);
    });
}

for (const fence of ["owner ends", "assurance is invalidated"]) {
    test(`Desktop ignores a queue key read when the ${fence} during drain`, async () => {
        const { crm, config, scope, offline, setQueueKey } = makeCoordinator();
        const key = Promise.withResolvers();
        setQueueKey(() => {
            expect.step("read queue key");
            return key.promise;
        });

        const renewal = config.renewQueueKey(scope);
        if (fence === "owner ends") {
            crm.onOwnerEnded(scope.owner, "session_expired");
        } else {
            offline.invalidateKeyedReadiness();
        }
        key.resolve({});
        await renewal;

        expect(crm.state.keyAvailable).toBe(false);
        expect.verifySteps(["read queue key"]);
    });
}

test("Phone recovers a missing queue key through readiness after drain", async () => {
    const { crm, config, scope, ready, setReply } = makeCoordinator();
    crm.ui.isSmall = true;
    setReply(async () => {
        expect.step("request readiness");
        return ready;
    });

    await config.renewQueueKey(scope);

    expect.verifySteps(["request readiness", "prepare queue key"]);
});

test("Malformed readiness during key renewal withdraws the previous assurance", async () => {
    const { config, scope, ready, offline, setReply } = makeCoordinator();
    setReply(async () => ({ ...ready, wrap_key: null }));
    await config.prepareQueueKey(scope);
    expect(offline.getKeyedReadiness()).toBe(null);
    expect.verifySteps(["clear readiness"]);
});

for (const caller of ["revalidate", "prepareQueueKey"]) {
    test(`CRM ${caller} withholds readiness after an authenticated owner change`, async () => {
        const { crm, config, scope, setReply } = makeCoordinator();
        setReply(async () => {
            const error = new network.RPCError("Owner changed");
            error.exceptionName = "odoo.addons.crm.controllers.offline.OfflineOwnerMismatch";
            throw error;
        });
        if (caller === "revalidate") {
            config.onCheckStart({ onlineBoot: true });
            await expect(config.revalidate(scope, () => true)).rejects.toThrow("Owner changed");
        } else {
            await config.prepareQueueKey(scope);
        }
        expect(crm.ownerActive).toBe(false);
        expect.verifySteps([]);
    });
}
