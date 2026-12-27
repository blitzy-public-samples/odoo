import { after, animationFrame, expect, globals, mockLocation, test } from "@odoo/hoot";
import { EventBus } from "@odoo/owl";
import {
    contains,
    getService,
    makeMockServer,
    makeTestApp,
    mockService,
    mountWithCleanup,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { AutoComplete } from "@web/core/autocomplete/autocomplete";
import { browser } from "@web/core/browser/browser";
import { CRYPTO_ALGO, Crypto } from "@web/core/crypto";
import { DebugModePlugin } from "@web/core/debug_mode_plugin";
import { ConnectionLostError, rpc, rpcBus } from "@web/core/network/rpc";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import * as offlineScope from "@web/core/offline/offline_scope";
import { ORM } from "@web/core/orm_plugin";
import { Registry } from "@web/core/registry";
import { services } from "@web/core/services";
import { UIPlugin } from "@web/core/ui/ui_plugin";
import { user } from "@web/core/user";
import {
    _OriginalIndexedDB as NativeIndexedDB,
    VERSION_KEY,
    VERSION_TABLE,
} from "@web/core/utils/indexed_db";
import { session } from "@web/session";
import { Many2XAutocomplete } from "@web/views/fields/relational_utils";
import "@web/webclient/menus/menu_service";

const ACTION = 42;
const RECORD = 17;
const OTHER_RECORD = 18;
const MODEL = "res.partner";
const TABLE = "menu";
const OWNERS = [
    { db: "scope_main", uid: 7, label: "North" },
    { db: "scope_main", uid: 8, label: "East" },
    { db: "scope_other", uid: 7, label: "West" },
];

function ownerScope({ db, uid, epoch }) {
    return JSON.stringify([db, uid, epoch]);
}

function visitedTable(owner, debug = false) {
    return `visited-ui-items${debug ? "-debug" : ""}:${ownerScope(owner)}:`;
}

function visitKey({ db, uid }, viewType, resId) {
    return JSON.stringify({ db, uid, action: ACTION, viewType, resId });
}

function many2xTable(owner, companies, model = MODEL) {
    return `many2x_:${ownerScope(owner)}:${JSON.stringify([model, companies])}`;
}

function menus(name) {
    return {
        root: { id: "root", name: "root", appID: "root", children: [RECORD] },
        [RECORD]: { id: RECORD, name, appID: RECORD, children: [] },
    };
}

function requestDone(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function setupStores({ db, uid }) {
    serverState.db = db;
    serverState.userId = uid;
    mockService("action", () => ({}));
    mockService("menu", () => ({}));
    const crypto = Object.getOwnPropertyDescriptor(globals, "crypto").get.call(window);
    const nativeNavigator = Object.getOwnPropertyDescriptor(globals, "navigator").get.call(window);
    const suffix = crypto.randomUUID();
    const names = new Map([
        ["offline_queue", `hoot-scope-journal-${suffix}`],
        ["webclient_menu", `hoot-scope-menu-${suffix}`],
        ["offline", `hoot-scope-facts-${suffix}`],
    ]);
    patchWithCleanup(browser, {
        get crypto() {
            return crypto;
        },
        BroadcastChannel: class extends browser.BroadcastChannel {
            constructor(name) {
                super(`${name}-${suffix}`);
                after(() => this.close());
            }
        },
    });
    patchWithCleanup(browser.navigator, {
        get locks() {
            return nativeNavigator.locks;
        },
        get serviceWorker() {
            return undefined;
        },
    });
    patchWithCleanup(browser.indexedDB, {
        open(name, ...args) {
            return super.open(names.get(name) || name, ...args);
        },
        deleteDatabase(name) {
            return super.deleteDatabase(names.get(name) || name);
        },
    });
    after(async () => {
        for (const name of names.values()) {
            await requestDone(browser.indexedDB.deleteDatabase(name));
        }
    });
    return (name) => names.get(name);
}

function searchValue(label) {
    const domain = JSON.stringify([["name", "ilike", label]]);
    const facets = [{ groupId: 1, type: "filter", values: [label], separator: "or", domain }];
    return { saved: { count: 1, search: { key: "saved", facets, domain, groupBys: [] } } };
}

async function readVisited(offline) {
    offline.setOffline(false);
    offline.setOffline(true);
    await offline.getVisitedStatus();
}

async function saveAutocompleteChoices(offline, model, choices) {
    onRpc(model, "web_name_search", () => choices);
    const reply = await getService(ORM).call(model, "web_name_search");
    return offline.cacheMany2XSearch(model, reply);
}

test("Mounted many2x choices retire on company switch and search anew on reconnect", async () => {
    serverState.companies = [
        { id: 1, name: "First", currency_id: 1 },
        { id: 2, name: "Second", currency_id: 1 },
    ];
    setupStores(OWNERS[0]);
    const pageRegistry = new Registry();
    const scope = pageModule("@web/core/offline/offline_scope", {
        "@web/core/network/rpc": { rpc, rpcBus: new EventBus() },
        "@web/core/registry": { registry: pageRegistry },
    });
    after(scope.retainOfflineMenuScope());
    const owner = await scope.registerOnlineOwner();
    const { OfflinePlugin: ScopedOfflinePlugin } = pageModule("@web/core/offline/offline_plugin", {
        "@web/core/offline/offline_scope": scope,
        "@web/core/registry": { registry: pageRegistry },
        "@web/core/services": { services: { add() {} } },
    });
    ScopedOfflinePlugin.sequence = OfflinePlugin.sequence - 1;
    patchWithCleanup(services, {
        items() {
            return super
                .items()
                .map((plugin) => (plugin === OfflinePlugin ? ScopedOfflinePlugin : plugin));
        },
    });
    const switchTo = (companies) =>
        user.activateCompanies(companies, { reload: false, includeChildCompanies: false });
    await switchTo([1, 2]);
    await makeTestApp();
    getService(UIPlugin).isSmall.set(false);
    const offline = getService(OfflinePlugin);
    const codec = new Crypto(session.browser_cache_secret);
    const saved = ["First company saved choice", "Second company saved choice"];
    for (const [index, companies] of [
        [1, 2],
        [2, 1],
    ].entries()) {
        await offline._idb.write(
            many2xTable(owner, companies),
            RECORD,
            await codec.encrypt(saved[index])
        );
    }
    const fresh = { id: OTHER_RECORD, display_name: "Fresh server choice" };
    patchWithCleanup(getService("orm"), {
        call(model, method, args, kwargs) {
            if (model === MODEL && method === "web_name_search") {
                expect.step([kwargs.name, user.context.allowed_company_ids, offline.isOffline()]);
                if (offline.isOffline()) {
                    throw new ConnectionLostError(`/web/dataset/call_kw/${MODEL}/${method}`);
                }
                return Promise.resolve([fresh]);
            }
            return super.call(model, method, args, kwargs);
        },
    });
    let autocomplete;
    patchWithCleanup(AutoComplete.prototype, {
        setup() {
            super.setup();
            if (this.props.id === "scoped-choice") {
                autocomplete = this;
            }
        },
    });
    await mountWithCleanup(Many2XAutocomplete, {
        props: {
            id: "scoped-choice",
            activeActions: {},
            fieldString: "Contact",
            getDomain: () => [],
            resModel: MODEL,
            update: ([{ display_name }]) => expect.step(display_name),
        },
    });
    const firstOption = "#scoped-choice_0_0";
    offline.setOffline(true);
    await autocomplete.open();
    await animationFrame();
    expect(firstOption).toHaveText(saved[0]);
    const replacedOption = autocomplete.activeOption;
    const reloading = autocomplete.open();
    await replacedOption.onSelect();
    await reloading;
    await animationFrame();
    expect(firstOption).toHaveText(saved[0]);
    const oldOption = autocomplete.activeOption;

    await switchTo([2, 1]);
    await animationFrame();
    expect(firstOption).toHaveCount(0);
    expect(autocomplete.activeOption).toBe(null);
    await oldOption.onSelect();
    await autocomplete.open();
    await animationFrame();
    expect(firstOption).toHaveText(saved[1]);
    const secondOption = autocomplete.activeOption;

    offline.setOffline(false);
    await animationFrame();
    expect(firstOption).toHaveCount(0);
    await secondOption.onSelect();

    offline.setOffline(true);
    patchWithCleanup(autocomplete, {
        makeOption(option) {
            if (option.data?.record?.display_name === saved[1]) {
                offline.setOffline(false);
            }
            return super.makeOption(option);
        },
    });
    await autocomplete.open();
    expect(offline.isOffline()).toBe(false);
    expect(autocomplete.sources[0].options).toEqual([]);
    expect(autocomplete.activeOption).toBe(null);

    await autocomplete.open();
    await animationFrame();
    expect(firstOption).toHaveText(fresh.display_name);
    await contains(firstOption).click();
    expect.verifySteps([
        ["", [1, 2], true],
        ["", [2, 1], true],
        ["", [2, 1], true],
        ["", [2, 1], false],
        fresh.display_name,
    ]);
});

for (const sameQuery of [false, true]) {
    const query = sameQuery ? "same query" : "different query";
    test(`Session-only choices retire on ping recovery (${query})`, () =>
        checkSessionChoiceRecovery(sameQuery));
}

async function checkSessionChoiceRecovery(sameQuery) {
    setupStores(OWNERS[0]);
    await makeTestApp();
    getService(UIPlugin).isSmall.set(false);
    const offline = getService(OfflinePlugin);
    expect(offline._ownerBackedReads).toBe(false);
    const saved = { id: RECORD, display_name: "Saved session choice" };
    const fresh = { id: OTHER_RECORD, display_name: "Fresh session choice" };
    let reply = saved;
    onRpc(MODEL, "web_name_search", ({ kwargs }) => {
        expect.step(["lookup", kwargs.name]);
        return [reply];
    });
    onRpc("/web/webclient/version_info", () => {
        expect.step("ping");
        return {};
    });
    patchWithCleanup(getService("orm"), {
        call(model, method) {
            if (model === MODEL && method === "web_name_search" && offline.isOffline()) {
                expect.step("offline lookup");
                throw new ConnectionLostError(`/web/dataset/call_kw/${model}/${method}`);
            }
            return super.call(...arguments);
        },
    });
    let autocomplete;
    patchWithCleanup(AutoComplete.prototype, {
        setup() {
            super.setup();
            if (this.props.id === "session-choice") {
                autocomplete = this;
            }
        },
    });
    await mountWithCleanup(Many2XAutocomplete, {
        props: {
            id: "session-choice",
            activeActions: {},
            fieldString: "Contact",
            getDomain: () => [],
            resModel: MODEL,
            update: ([{ id }]) => expect.step(["select", id]),
        },
    });
    const firstOption = "#session-choice_0_0";
    autocomplete.inputRef().value = "session";
    await autocomplete.open(true);
    offline.setOffline(true);
    await autocomplete.open(sameQuery);
    await animationFrame();
    expect(firstOption).toHaveText(saved.display_name);

    const replacedOption = autocomplete.activeOption;
    replacedOption.onSelect();
    expect.verifySteps([
        ["lookup", "session"],
        ...(sameQuery ? [] : ["offline lookup"]),
        ["select", saved.id],
    ]);
    const reloading = autocomplete.open(sameQuery);
    await replacedOption.onSelect();
    await reloading;
    const savedOption = autocomplete.activeOption;
    await offline.checkConnection();
    await animationFrame();
    expect(offline.isOffline()).toBe(false);
    expect(firstOption).toHaveCount(0);
    expect(autocomplete.isOpened).toBe(false);
    expect(autocomplete.activeOption).toBe(null);
    await savedOption.onSelect();
    expect.verifySteps(["ping"]);

    reply = fresh;
    await autocomplete.open(sameQuery);
    await animationFrame();
    expect(firstOption).toHaveText(fresh.display_name);
    await contains(firstOption).click();
    expect.verifySteps([
        ["lookup", sameQuery ? "session" : ""],
        ["select", fresh.id],
    ]);
    expect(offlineScope.getBoundOfflineOwner()).toBe(null);
}

test("Saved CRM data stays within the active owner and company scope", async () => {
    const [identity, ...otherIdentities] = OWNERS;
    serverState.companies = [
        { id: 1, name: "First", currency_id: 1 },
        { id: 2, name: "Second", currency_id: 1 },
    ];
    const databaseName = setupStores(identity);
    const journal = await openJournal();
    const foreignOwners = [];
    for (const { db, uid, label } of otherIdentities) {
        const { owner } = await journal.activateOwner({ db, uid });
        foreignOwners.push({ ...owner, label });
    }
    const responseStart = browser.performance.now();
    patchWithCleanup(browser.performance, {
        getEntriesByType(type) {
            return type === "navigation" ? [{ responseStart }] : super.getEntriesByType(type);
        },
    });
    const owner = await offlineScope.registerOnlineOwner();
    expect(owner).toMatchObject({ db: identity.db, uid: identity.uid, state: "active" });
    await user.activateCompanies([1, 2], { reload: false, includeChildCompanies: false });
    const storage = new NativeIndexedDB("offline", session.registry_hash + CRYPTO_ALGO);
    const codec = new Crypto(session.browser_cache_secret);
    const legacyName = await codec.encrypt("Legacy choice");
    const legacySearchKey = JSON.stringify({
        action: ACTION,
        viewType: "list",
    });
    const legacyFormKey = JSON.stringify({
        action: ACTION,
        viewType: "form",
        resId: OTHER_RECORD,
    });
    await storage.write("visited-ui-items", legacySearchKey, searchValue("Legacy search"));
    await storage.write("visited-ui-items", legacyFormKey, true);
    for (const foreign of foreignOwners) {
        await storage.write(
            visitedTable(foreign),
            visitKey(foreign, "list"),
            searchValue(foreign.label)
        );
        await storage.write(visitedTable(foreign), visitKey(foreign, "form", OTHER_RECORD), true);
        await storage.write(
            many2xTable(foreign, [1, 2]),
            RECORD,
            await codec.encrypt(foreign.label)
        );
    }
    await storage.write(`many2x_${MODEL}`, RECORD, legacyName);

    await makeTestApp();
    const offline = getService(OfflinePlugin);
    offline._idb = storage;
    await readVisited(offline);
    expect(offline.isAvailableOffline(ACTION)).toBe(false);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([]);
    expect(await offline.searchMany2XRecords(MODEL, "")).toEqual([]);
    expect(await offline.readMany2XRecords(MODEL, [RECORD])).toEqual([
        { id: RECORD, display_name: undefined },
    ]);
    offline.setOffline(false);

    const saved = searchValue(identity.label);
    await offline.setAvailableOffline(ACTION, "list", {
        search: saved.saved.search,
    });
    await offline.setAvailableOffline(ACTION, "form", { resId: RECORD });
    await saveAutocompleteChoices(offline, MODEL, [{ id: RECORD, display_name: identity.label }]);
    const table = many2xTable(owner, [1, 2]);
    const encrypted = await storage.read(table, RECORD);
    expect(encrypted.ciphertext).toBeInstanceOf(ArrayBuffer);
    expect(encrypted.iv).toHaveLength(12);
    expect(await codec.decrypt(encrypted)).toBe(identity.label);
    expect(await storage.read(visitedTable(owner), visitKey(owner, "list"))).toEqual(saved);
    expect(await storage.read(visitedTable(owner), visitKey(owner, "form", RECORD))).toBe(true);
    expect(await storage.read(visitedTable(owner), visitKey(owner, "form", OTHER_RECORD))).toBe(
        undefined
    );

    await readVisited(offline);
    expect(offline.isAvailableOffline(ACTION, "form", RECORD)).toBe(true);
    expect(Boolean(offline.isAvailableOffline(ACTION, "form", OTHER_RECORD))).toBe(false);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([saved.saved.search]);
    const choice = [{ id: RECORD, display_name: identity.label }];
    expect(await offline.searchMany2XRecords(MODEL, identity.label)).toEqual(choice);
    expect(await offline.readMany2XRecords(MODEL, [RECORD])).toEqual(choice);

    await user.activateCompanies([2, 1], {
        reload: false,
        includeChildCompanies: false,
    });
    expect(await offline.searchMany2XRecords(MODEL, "")).toEqual([]);
    const alternate = [{ id: RECORD, display_name: `${identity.label} Annex` }];
    await saveAutocompleteChoices(offline, MODEL, alternate);
    expect(await offline.readMany2XRecords(MODEL, [RECORD])).toEqual(alternate);
    expect(await codec.decrypt(await storage.read(many2xTable(owner, [2, 1]), RECORD))).toBe(
        alternate[0].display_name
    );
    await user.activateCompanies([1, 2], {
        reload: false,
        includeChildCompanies: false,
    });
    expect(await offline.readMany2XRecords(MODEL, [RECORD])).toEqual(choice);

    offline.setOffline(false);
    serverState.debug = "assets";
    expect(getService(DebugModePlugin).isActive()).toBe(true);
    await readVisited(offline);
    expect(Boolean(offline.isAvailableOffline(ACTION, "form", RECORD))).toBe(false);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([]);
    offline.setOffline(false);
    const debug = searchValue("Debug search");
    await offline.setAvailableOffline(ACTION, "list", {
        search: debug.saved.search,
    });
    await readVisited(offline);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([debug.saved.search]);
    expect(await storage.read(visitedTable(owner, true), visitKey(owner, "list"))).toEqual(debug);
    serverState.debug = "";
    await readVisited(offline);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([saved.saved.search]);

    for (const foreign of foreignOwners) {
        expect(
            await storage.read(visitedTable(foreign), visitKey(foreign, "form", OTHER_RECORD))
        ).toBe(true);
        expect(await codec.decrypt(await storage.read(many2xTable(foreign, [1, 2]), RECORD))).toBe(
            foreign.label
        );
    }
    expect(await storage.read("visited-ui-items", legacyFormKey)).toBe(true);
    expect(await storage.read("visited-ui-items", legacySearchKey)).toEqual(
        searchValue("Legacy search")
    );
    expect(await codec.decrypt(await storage.read(`many2x_${MODEL}`, RECORD))).toBe(
        "Legacy choice"
    );

    await checkChoiceRequestScope({ owner, offline, storage });
    await checkConcurrentSearchMore({ owner, offline, storage });
    await checkRootChoices({ owner, offline, storage });
    await checkConcurrentVisits({ owner, offline, storage });
    const pendingEntries = await checkMalformedVisits({ journal, owner, offline, storage, saved });
    await checkPendingChoiceWrite({ journal, owner, offline, storage, table, codec });
    await readVisited(offline);
    await checkClearCaches(offline, databaseName("offline"), saved.saved.search, choice);
    expect(await journal.list(owner)).toEqual(pendingEntries);
    offline.setOffline(false);
    await offline.setAvailableOffline(ACTION, "list", { search: saved.saved.search });
    await saveAutocompleteChoices(offline, MODEL, choice);
    await checkLateReads({ journal, owner, offline, storage, saved });
});

async function checkPendingChoiceWrite({ journal, owner, offline, storage, table, codec }) {
    for (const reset of [false, true]) {
        const encrypting = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(() => release.resolve());
        const record = {
            id: OTHER_RECORD + (reset ? 1 : 0),
            display_name: reset ? "Retired scope" : "Choice saved during boot readiness",
        };
        expect(await storage.read(table, record.id)).toBe(undefined);
        patchWithCleanup(Crypto.prototype, {
            async encrypt(value) {
                if (value === record.display_name) {
                    encrypting.resolve();
                    await release.promise;
                }
                return super.encrypt(value);
            },
        });

        const saving = saveAutocompleteChoices(offline, MODEL, [record]);
        await encrypting.promise;
        let reading;
        try {
            if (reset) {
                offline._resetVisited();
                expect(await offline.readMany2XRecords(MODEL, [record.id])).toEqual([
                    { id: record.id, display_name: undefined },
                ]);
            } else {
                reading = offline.readMany2XRecords(MODEL, [record.id]);
                expect(await offline.readMany2XRecords("res.users", [record.id])).toEqual([
                    { id: record.id, display_name: undefined },
                ]);
                const ready = {
                    generation: "test-generation",
                    registryHash: session.registry_hash,
                    resources: [],
                };
                expect(await journal.setBootReady(owner, "/odoo", ready)).toBe(true);
                expect(await journal.isBootReady("/odoo", owner.epoch)).toBe(true);
                expect(await journal.getBootReadiness("/odoo", owner.epoch)).toEqual(ready);
            }
        } finally {
            release.resolve();
        }
        if (reading) {
            expect(await reading).toEqual([record]);
        }
        await saving;
        const encrypted = await storage.read(table, record.id);
        if (reset) {
            expect(encrypted).toBe(undefined);
        } else {
            expect(encrypted.ciphertext).toBeInstanceOf(ArrayBuffer);
            expect(await codec.decrypt(encrypted)).toBe(record.display_name);
        }
        expect(await offline.readMany2XRecords(MODEL, [record.id])).toEqual([
            reset ? { id: record.id, display_name: undefined } : record,
        ]);
    }
}

async function checkConcurrentVisits({ owner, offline, storage }) {
    const action = ACTION + 1;
    const table = visitedTable(owner);
    const key = offline._generateKey(action, "list", undefined, owner);
    const lock = `offline-visit:${JSON.stringify([table, key])}`;
    const peer = new NativeIndexedDB("offline", session.registry_hash + CRYPTO_ALGO);
    const initial = searchValue("Shared search");
    await storage.write(table, key, initial);
    await readVisited(offline);
    offline.setOffline(false);
    const reading = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(() => release.resolve());
    const otherTab = browser.navigator.locks.request(lock, async () => {
        const visits = await peer.read(table, key);
        reading.resolve();
        await release.promise;
        await peer.write(table, key, {
            saved: { ...visits.saved, count: visits.saved.count + 1 },
            peer: { count: 1, search: { key: "peer", label: "Other tab search" } },
        });
    });
    await reading.promise;
    const saving = offline.setAvailableOffline(action, "list", { search: initial.saved.search });
    try {
        await animationFrame();
        const { pending } = await browser.navigator.locks.query();
        expect(pending.some(({ name }) => name === lock)).toBe(true);
    } finally {
        release.resolve();
    }
    await Promise.all([otherTab, saving]);
    expect(await storage.read(table, key)).toEqual({
        peer: { count: 1, search: { key: "peer", label: "Other tab search" } },
        saved: { ...initial.saved, count: 3 },
    });
}

async function checkMalformedVisits({ journal, owner, offline, storage, saved }) {
    await offlineScope.prepareQueueKey("cd".repeat(32));
    const value = {
        name: "crm",
        intake: "offline",
        kind: "call_kw",
        request: {
            url: "/crm/offline/call_kw/crm.lead/web_save",
            params: {
                model: "crm.lead",
                method: "web_save",
                args: [[RECORD], { name: "Pending opportunity" }],
                kwargs: { context: user.context, specification: {} },
            },
        },
    };
    const pending = await journal.intake(owner, { value, v: 1 }, { assured: () => true });
    const pendingEntries = await journal.list(owner);
    expect(pendingEntries).toHaveLength(1);
    expect(pendingEntries[0]).toMatchObject({ key: pending.key, state: "pending", value });
    await checkRotatedChoices({ owner, offline, storage });
    expect(await journal.list(owner)).toEqual(pendingEntries);

    const table = visitedTable(owner);
    const malformed = [
        "{",
        "null",
        JSON.stringify({ db: owner.db, uid: owner.uid, action: ACTION }),
    ];
    await storage.write(
        table,
        malformed.map((key) => ({ key, value: true }))
    );
    offline._resetVisited();
    await readVisited(offline);
    expect(offline.isAvailableOffline(ACTION, "form", RECORD)).toBe(true);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([saved.saved.search]);
    expect(await journal.list(owner)).toEqual(pendingEntries);
    return pendingEntries;
}

async function checkRotatedChoices({ owner, offline, storage }) {
    const options = { reload: false, includeChildCompanies: false };
    await user.activateCompanies([2], options);
    const table = many2xTable(owner, [2]);
    const previous = new Crypto("ab".repeat(16));
    const stale = await Promise.all(
        Array.from({ length: 8 }, async (_, i) => ({
            key: i + 1,
            value: await previous.encrypt("Old choice"),
        }))
    );
    const current = { id: RECORD, display_name: "New choice" };
    await storage.write(table, stale);
    await saveAutocompleteChoices(offline, MODEL, [current]);
    expect(await offline.searchMany2XRecords(MODEL, "")).toEqual([current]);
    expect(await offline.searchMany2XRecords(MODEL, "choice")).toEqual([current]);
    expect(await offline.readMany2XRecords(MODEL, [1, RECORD])).toEqual([
        { id: 1, display_name: undefined },
        current,
    ]);
    await user.activateCompanies([1, 2], options);
}

async function checkClearCaches(offline, databaseName, search, choices) {
    expect(offline.isAvailableOffline(ACTION, "form", RECORD)).toBe(true);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([search]);
    expect(await offline.searchMany2XRecords(MODEL, choices[0].display_name)).toEqual(choices);

    const cleared = Promise.withResolvers();
    patchWithCleanup(IDBObjectStore.prototype, {
        clear() {
            const request = super.clear();
            if (this.transaction.db.name === databaseName) {
                this.transaction.addEventListener("complete", cleared.resolve, { once: true });
            }
            return request;
        },
    });
    rpcBus.trigger("CLEAR-CACHES");
    await cleared.promise;
    await readVisited(offline);

    expect(offline.isAvailableOffline(ACTION)).toBe(false);
    expect(Boolean(offline.isAvailableOffline(ACTION, "form", RECORD))).toBe(false);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([]);
    expect(await offline.searchMany2XRecords(MODEL, "")).toEqual([]);
    expect(await offline.readMany2XRecords(MODEL, [RECORD, OTHER_RECORD])).toEqual([
        { id: RECORD, display_name: undefined },
        { id: OTHER_RECORD, display_name: undefined },
    ]);
}

async function checkLateReads({ journal, owner, offline, storage, saved }) {
    await readVisited(offline);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([saved.saved.search]);
    const companies = user.context.allowed_company_ids;
    const bothReading = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(() => release.resolve());
    let starts = 0;
    patchWithCleanup(offline, {
        async _decryptAndFormat(...args) {
            expect.step("decrypt old choice");
            if (++starts === 2) {
                bothReading.resolve();
            }
            await release.promise;
            return super._decryptAndFormat(...args);
        },
    });
    const search = offline.searchMany2XRecords(MODEL, "");
    const lookup = offline.readMany2XRecords(MODEL, [RECORD]);
    await bothReading.promise;
    const peer = pageModule("@web/core/offline/offline_scope", {
        "@web/core/network/rpc": { rpc, rpcBus: new EventBus() },
        "@web/core/registry": { registry: new Registry() },
    });
    await openJournal(peer);
    const peerOwner = await peer.registerOnlineOwner();
    expect(peerOwner.epoch).toBe(owner.epoch);
    const ownerEnded = Promise.withResolvers();
    after(peer.registerPurge(ownerEnded.resolve));
    const channel = new browser.BroadcastChannel("odoo-offline-scope");
    const { owner: next } = await journal.activateOwner(OWNERS[1]);
    expect(next.epoch).not.toBe(owner.epoch);
    expect(offlineScope.getBoundOfflineOwner()).toBe(owner);
    expect(await offline.getAvailableSearches(ACTION, "list")).toEqual([]);
    expect(peer.getBoundOfflineOwner()).toBe(peerOwner);
    channel.postMessage({ type: "offline_owner_ended", epoch: owner.epoch });
    expect(await ownerEnded.promise).toBe(peerOwner);
    expect(peer.getBoundOfflineOwner()).toBe(null);
    expect(offlineScope.getBoundOfflineOwner()).toBe(null);
    release.resolve();
    expect(await search).toEqual([]);
    expect(await lookup).toBe(undefined);
    expect(await storage.getAllEntries(many2xTable(next, companies))).toEqual([]);
    expect(await offline.searchMany2XRecords(MODEL, "")).toEqual([]);
    expect(await offline.readMany2XRecords(MODEL, [RECORD])).toBe(undefined);
    expect.verifySteps(["decrypt old choice", "decrypt old choice"]);
}

async function checkChoiceRequestScope({ owner, offline, storage }) {
    const orm = getService(ORM);
    const activate = (companies) =>
        user.activateCompanies(companies, {
            reload: false,
            includeChildCompanies: false,
        });
    for (const method of ["web_name_search", "name_search"]) {
        const webSearch = method === "web_name_search";
        const id = webSearch ? OTHER_RECORD : OTHER_RECORD + 1;
        const choice = { id, display_name: "Choice" };
        const response = webSearch ? [choice] : [[id, choice.display_name]];
        let requested, reply;
        onRpc(MODEL, method, ({ kwargs }) => {
            requested.resolve(kwargs.context.allowed_company_ids);
            return reply.promise;
        });
        await activate([1, 2]);
        for (const [context, selections, saved] of [
            [
                { allowed_company_ids: [1, 2] },
                [
                    [2, 1],
                    [1, 2],
                ],
                false,
            ],
            [{ allowed_company_ids: [1, 2] }, [[2, 1]], false],
            [{ allowed_company_ids: [1, 2] }, [], false],
            [{}, [], true],
        ]) {
            requested = Promise.withResolvers();
            reply = Promise.withResolvers();
            const resolveReply = reply.resolve;
            after(() => resolveReply(response));
            const searching = orm.call(MODEL, method, [], { name: "Choice", context });
            expect(await requested.promise).toEqual(context.allowed_company_ids ?? [2, 1]);
            for (const selection of selections) {
                await activate(selection);
            }
            reply.resolve(response);
            const rows = await searching;
            expect(rows).toEqual(response);
            await offline.cacheMany2XSearch(MODEL, webSearch ? rows : formatNameSearch(rows));
            expect(await storage.read(many2xTable(owner, [1, 2]), id)).toBe(undefined);
            expect(Boolean(await storage.read(many2xTable(owner, [2, 1]), id))).toBe(saved);
        }
    }
    const otherChoice = { id: OTHER_RECORD + 2, display_name: "Unrelated result" };
    onRpc(MODEL, "web_name_search", () => [otherChoice]);
    const reply = await orm.call(MODEL, "web_name_search", [], { name: "Unrelated" });
    await offline.cacheMany2XSearch(MODEL, [otherChoice]);
    expect(await storage.read(many2xTable(owner, [2, 1]), otherChoice.id)).toBe(undefined);

    const storageKey = `${MODEL}.choices`;
    await offline.cacheMany2XSearch("res.users", reply, { storageKey });
    await offline.cacheMany2XSearch(MODEL, [...reply], { storageKey });
    await offline.cacheMany2XSearch(MODEL, reply, { storageKey, isCurrent: () => false });
    expect(await offline.searchMany2XRecords(storageKey, "")).toEqual([]);
    await offline.cacheMany2XSearch(MODEL, reply, { storageKey });
    expect(await offline.searchMany2XRecords(storageKey, "")).toEqual([otherChoice]);
    expect(await storage.read(many2xTable(owner, [2, 1]), otherChoice.id)).toBe(undefined);
    await activate([1, 2]);
    expect(await offline.searchMany2XRecords(storageKey, "")).toEqual([]);
    await offline.cacheMany2XSearch(MODEL, reply, { storageKey });
    expect(await offline.searchMany2XRecords(storageKey, "")).toEqual([]);
}

function formatNameSearch(rows) {
    return rows.map(([id, display_name]) => ({ id, display_name }));
}

async function checkConcurrentSearchMore({ owner, offline, storage }) {
    const id = OTHER_RECORD + 6;
    const previous = { id, display_name: "Previous company choice" };
    const current = { id, display_name: "Current company choice" };
    const extra = { id: id + 1, display_name: "Second choice" };
    const third = { id: id + 2, display_name: "Third choice" };
    const searches = new Map([
        ["Previous", { choices: [previous], companies: [1, 2] }],
        ["Current", { choices: [current], companies: [2, 1] }],
        ["Unrelated", { choices: [extra, third], companies: [2, 1] }],
        ["No company context", { choices: [extra] }],
    ]);
    for (const search of searches.values()) {
        search.request = Promise.withResolvers();
        search.reply = Promise.withResolvers();
        search.rows = search.choices.map(({ id, display_name }) => [id, display_name]);
        after(() => search.reply.resolve(search.rows));
    }
    onRpc(MODEL, "name_search", ({ kwargs }) => {
        const search = searches.get(kwargs.name);
        search.request.resolve(kwargs.context?.allowed_company_ids);
        return search.reply.promise;
    });
    const orm = getService(ORM);
    const activate = (companies) =>
        user.activateCompanies(companies, { reload: false, includeChildCompanies: false });
    const first = searches.get("Previous");
    const second = searches.get("Current");
    const firstSearch = orm.call(MODEL, "name_search", [], { name: "Previous" });
    expect(await first.request.promise).toEqual(first.companies);
    await activate(second.companies);
    const secondSearch = orm.call(MODEL, "name_search", [], { name: "Current" });
    expect(await second.request.promise).toEqual(second.companies);

    second.reply.resolve(second.rows);
    const currentRows = await secondSearch;
    expect(currentRows).toEqual(second.rows);
    await offline.cacheMany2XSearch(MODEL, formatNameSearch(currentRows));
    expect(await offline.readMany2XRecords(MODEL, [id])).toEqual([current]);
    first.reply.resolve(first.rows);
    const previousRows = await firstSearch;
    expect(previousRows).toEqual(first.rows);
    await offline.cacheMany2XSearch(MODEL, formatNameSearch(previousRows));
    expect(await offline.readMany2XRecords(MODEL, [id])).toEqual([current]);
    expect(await storage.read(many2xTable(owner, first.companies), id)).toBe(undefined);

    const table = many2xTable(owner, second.companies);
    const unscoped = searches.get("No company context");
    const unscopedRequest = rpc(`/web/dataset/call_kw/${MODEL}/name_search`, {
        model: MODEL,
        method: "name_search",
        args: [],
        kwargs: { name: "No company context" },
    });
    expect(await unscoped.request.promise).toBe(undefined);
    unscoped.reply.resolve(unscoped.rows);
    expect(await unscopedRequest).toEqual(unscoped.rows);
    await offline.cacheMany2XSearch(MODEL, [extra]);
    expect(await storage.read(table, extra.id)).toBe(undefined);

    const unrelated = searches.get("Unrelated");
    const request = orm.call(MODEL, "name_search", [], { name: "Unrelated" });
    expect(await unrelated.request.promise).toEqual(second.companies);
    unrelated.reply.resolve(unrelated.rows);
    const rows = await request;
    expect(await storage.read(table, extra.id)).toBe(undefined);
    const exact = formatNameSearch(rows);
    const otherModel = "res.users";
    await offline.cacheMany2XSearch(otherModel, exact);
    expect(await storage.read(many2xTable(owner, second.companies, otherModel), extra.id)).toBe(
        undefined
    );
    for (const choices of [
        [{ ...extra, display_name: previous.display_name }, third],
        [{ ...extra, extra: true }, third],
        [third, extra],
        [extra],
    ]) {
        await offline.cacheMany2XSearch(MODEL, choices);
        expect(await storage.read(table, extra.id)).toBe(undefined);
        expect(await storage.read(table, third.id)).toBe(undefined);
    }
    await offline.cacheMany2XSearch(MODEL, exact);
    expect(await offline.readMany2XRecords(MODEL, [extra.id, third.id])).toEqual(exact);
    await storage.delete(table, extra.id);
    await offline.cacheMany2XSearch(MODEL, exact);
    expect(await storage.read(table, extra.id)).toBe(undefined);
    await activate(first.companies);
}

async function checkRootChoices({ owner, offline, storage }) {
    const orm = getService(ORM);
    const table = many2xTable(owner, [1, 2]);
    const matched = { id: OTHER_RECORD + 3, display_name: "Matched field" };
    const crossCompany = { id: OTHER_RECORD + 4, display_name: "Other company field" };
    const unrelated = { id: OTHER_RECORD + 5, display_name: "Unrequested field" };
    onRpc("web_read", () => [{ id: 1, matched, crossCompany, unrelated }]);
    const completed = Promise.withResolvers();
    await orm
        .cache({
            type: "disk",
            update: "always",
            async callback([record]) {
                await Promise.all(
                    Object.values(record).map((choice) =>
                        offline.cacheMany2XSearch(MODEL, [choice])
                    )
                );
                completed.resolve();
            },
        })
        .webRead(MODEL, [1], {
            specification: {
                matched: { fields: { display_name: {} } },
                crossCompany: {
                    fields: { display_name: {} },
                    context: { allowed_company_ids: [2] },
                },
            },
        });
    await completed.promise;
    expect(await offline.readMany2XRecords(MODEL, [matched.id])).toEqual([matched]);
    for (const choice of [crossCompany, unrelated]) {
        expect(await storage.read(table, choice.id)).toBe(undefined);
    }
}

const MENU_URL = "/web/webclient/load_menus";

function holdMenuFetch({ scoped = true } = {}) {
    const requested = Promise.withResolvers();
    const response = Promise.withResolvers();
    const currentOwner = JSON.stringify([session.db, user.userId]);
    onRpc(MENU_URL, (request) => {
        expect(request.headers.get("X-Odoo-Menu-Owner")).toBe(scoped ? "1" : null);
        expect.step("fetch menus");
        requested.resolve();
        return response.promise;
    });
    function reply(value, proof = currentOwner, status = 200) {
        const headers = { "Content-Type": "application/json" };
        if (proof !== null) {
            headers["X-Odoo-Menu-Owner"] = proof;
        }
        response.resolve(new Response(JSON.stringify(value), { headers, status }));
    }
    after(() => reply(menus("Online")));
    return { requested: requested.promise, reply };
}

function watchMenuWrites(OfflineMenuDB) {
    const done = Promise.withResolvers();
    patchWithCleanup(OfflineMenuDB.prototype, {
        async write(...args) {
            expect.step("store menus");
            await super.write(...args);
            done.resolve();
        },
    });
    return done.promise;
}

function menuStore(version = session.registry_hash) {
    return new NativeIndexedDB("webclient_menu", version);
}

async function setupMenuStores(identity) {
    setupStores(identity);
    await menuStore().write(TABLE, []);
    after(async () => {
        const db = await requestDone(browser.indexedDB.open("webclient_menu"));
        try {
            const tx = db.transaction(TABLE, "readwrite");
            await new Promise((resolve, reject) => {
                tx.oncomplete = resolve;
                tx.onabort = () => reject(tx.error);
            });
        } finally {
            db.close();
        }
    });
}

function menuKey({ db, uid }, debug = false) {
    return JSON.stringify({ debug, db, uid });
}

function menuStamp({ epoch }, registryHash = session.registry_hash) {
    return { epoch, registryHash, ownerVerified: true };
}

async function storeMenus(store, key, owner, value, registryHash) {
    await store.write(TABLE, key, JSON.stringify(value));
    await store.write(VERSION_TABLE, key, menuStamp(owner, registryHash));
}

async function expectStoredMenus(store, key, owner, value) {
    expect(await store.read(VERSION_TABLE, VERSION_KEY)).toBe(session.registry_hash);
    expect(await store.read(VERSION_TABLE, key)).toEqual(menuStamp(owner));
    expect(await store.read(TABLE, key)).toBe(JSON.stringify(value));
}

async function openJournal(scope = offlineScope) {
    const journal = await scope.getOfflineJournal();
    after(() => journal.close());
    return journal;
}

function pageModule(name, overrides) {
    const { loader } = odoo;
    return loader.factories
        .get(name)
        .fn((dependency) => overrides[dependency] ?? loader.require(dependency));
}

function menuPage({ wrapStart = (start) => start, ownerBacked = true } = {}) {
    const overrides = { "@web/core/registry": { registry: new Registry() } };
    const responseStart = browser.performance.now();
    const performance = {
        timeOrigin: browser.performance.timeOrigin,
        getEntriesByType: () => [{ responseStart }],
    };
    const scope = pageModule("@web/core/offline/offline_scope", {
        ...overrides,
        "@web/core/browser/browser": {
            location: mockLocation,
            browser: new Proxy(browser, {
                get(target, key) {
                    if (key === "performance") {
                        return performance;
                    }
                    if (key === "addEventListener") {
                        return target.addEventListener.bind(target);
                    }
                    return key === "location" ? mockLocation : Reflect.get(target, key, target);
                },
            }),
        },
        "@web/core/network/rpc": { rpc, rpcBus: new EventBus() },
        "@web/core/utils/indexed_db": { IndexedDB: NativeIndexedDB, VERSION_KEY, VERSION_TABLE },
    });
    const { menuService } = pageModule("@web/webclient/menus/menu_service", {
        ...overrides,
        "@web/core/offline/offline_scope": scope,
    });
    mockService("menu", wrapStart(menuService.start));
    if (ownerBacked) {
        scope.captureOnlineOwner();
    }
    return scope;
}

for (const [index, identity] of OWNERS.entries()) {
    test(`Menus use the saved partition for ${identity.label}`, async () => {
        const debug = index === 2;
        serverState.debug = debug ? "assets" : "";
        setupStores(identity);
        const scope = menuPage();
        await openJournal(scope);
        const owner = await scope.registerOnlineOwner();
        const store = menuStore();
        const key = menuKey(owner, debug);
        const otherKey = menuKey(owner, !debug);
        const cached = menus(identity.label);
        const other = menus("Other debug mode");
        await storeMenus(store, key, owner, cached);
        await storeMenus(store, otherKey, owner, other);
        const fetch = holdMenuFetch();
        const stored = watchMenuWrites(scope.OfflineMenuDB);
        const app = await makeTestApp();
        await fetch.requested;
        const menu = getService("menu");
        expect(menu.getMenu(RECORD)).toEqual(cached[RECORD]);
        expect(menu.getApps()).toEqual([cached[RECORD]]);
        app.env.bus.addEventListener("MENUS:APP-CHANGED", () => expect.step("menus changed"));
        expect.verifySteps(["fetch menus"]);

        const changed = index !== 1;
        const refreshed = changed ? menus("Refreshed") : cached;
        fetch.reply(refreshed);
        if (changed) {
            await stored;
        } else {
            await animationFrame();
        }
        expect(menu.getMenu(RECORD)).toEqual(refreshed[RECORD]);
        expect(menu.getApps()).toEqual([refreshed[RECORD]]);
        await expectStoredMenus(store, key, owner, refreshed);
        await expectStoredMenus(store, otherKey, owner, other);
        expect.verifySteps(changed ? ["menus changed", "store menus"] : []);
    });
}

for (const [label, eagerReply, proof] of [
    ["identical eager JSON", "identical"],
    ["changed eager JSON and matching proof", "changed"],
    ["changed eager JSON and missing proof", "changed", null],
    [
        "changed eager JSON and mismatched proof",
        "changed",
        JSON.stringify([OWNERS[1].db, OWNERS[1].uid]),
    ],
    ["empty eager JSON", "empty"],
    ["a failed eager reply", "failed"],
]) {
    test(`A warm boot publishes saved menus before handling ${label}`, async () => {
        const [identity] = OWNERS;
        const cached = menus(identity.label);
        const fresh = menus("Scoped refresh");
        await setupMenuStores(identity);
        const scope = menuPage({
            wrapStart: (start) => async (env, services) => {
                const menu = await start(env, services);
                expect(menu.getApps()).toEqual([cached[RECORD]]);
                env.bus.addEventListener("MENUS:APP-CHANGED", () => expect.step("menus changed"));
                return menu;
            },
        });
        await openJournal(scope);
        const owner = await scope.registerOnlineOwner();
        const store = menuStore();
        const key = menuKey(owner);
        await storeMenus(store, key, owner, cached);

        const reading = Promise.withResolvers();
        const release = Promise.withResolvers();
        after(() => release.resolve());
        patchWithCleanup(scope.OfflineMenuDB.prototype, {
            async read(...args) {
                reading.resolve();
                await release.promise;
                return super.read(...args);
            },
        });
        const eagerValue = {
            identical: cached,
            changed: menus("Unproved eager reply"),
            empty: null,
        };
        const eager =
            eagerReply === "failed"
                ? Promise.reject(new Error("Network error"))
                : Promise.resolve(eagerValue[eagerReply]);
        void eager.catch(() => null);
        patchWithCleanup(odoo, { loadMenusPromise: eager });
        const fetch = holdMenuFetch();
        const written = watchMenuWrites(scope.OfflineMenuDB);
        fetch.reply(fresh, proof);
        let mounted = false;
        const mounting = makeTestApp().then(() => {
            mounted = true;
        });
        await reading.promise;
        await animationFrame();
        expect(mounted).toBe(false);
        expect.verifySteps([]);
        release.resolve();
        await mounting;
        const changed = eagerReply === "changed";
        const accepted = changed && proof === undefined;
        if (changed) {
            await fetch.requested;
        }
        if (accepted) {
            await written;
        } else {
            await animationFrame();
        }
        const expected = accepted ? fresh : cached;
        expect(getService("menu").getApps()).toEqual([expected[RECORD]]);
        await expectStoredMenus(store, key, owner, expected);
        expect.verifySteps(
            accepted
                ? ["fetch menus", "menus changed", "store menus"]
                : changed
                ? ["fetch menus"]
                : []
        );
    });
}

for (const [label, foreign, debug, oldRegistry] of [
    ["another user", OWNERS[1], false],
    ["another database", OWNERS[2], false],
    ["another debug mode", OWNERS[0], true],
    ["another registry", OWNERS[0], false, "older-registry"],
    ["an ended epoch", OWNERS[0], false],
    ["the legacy cache", null, false],
]) {
    test(`Menus wait for the network instead of using ${label}`, async () => {
        const [identity] = OWNERS;
        const databaseName = setupStores(identity);
        const journal = await openJournal(menuPage());
        const registryHash = oldRegistry ?? session.registry_hash;
        const foreignOwner =
            foreign && (await journal.activateOwner({ ...foreign, registryHash })).owner;
        if (foreign === identity && !debug && !oldRegistry) {
            await journal.endOwner(foreignOwner.epoch);
        }
        await journal.activateOwner({ ...identity, registryHash: session.registry_hash });
        const scope = menuPage();
        await openJournal(scope);
        const owner = await scope.registerOnlineOwner();
        const store = menuStore(registryHash);
        const key = menuKey(owner);
        const foreignKey = foreign ? menuKey(foreign, debug) : JSON.stringify({ debug });
        const wrong = menus("Other partition");
        const otherModeOwner = foreignOwner ?? owner;
        const otherModeKey = menuKey(otherModeOwner, true);
        if (foreignOwner) {
            await storeMenus(store, foreignKey, foreignOwner, wrong, registryHash);
        } else {
            await store.write(TABLE, foreignKey, JSON.stringify(wrong));
        }
        await storeMenus(store, otherModeKey, otherModeOwner, wrong, registryHash);
        const reads = [];
        patchWithCleanup(IDBObjectStore.prototype, {
            get(key) {
                if (
                    this.transaction.db.name === databaseName("webclient_menu") &&
                    this.name === TABLE
                ) {
                    reads.push(key);
                }
                return super.get(key);
            },
        });
        const fetch = holdMenuFetch();
        const stored = watchMenuWrites(scope.OfflineMenuDB);
        let mounted = false;
        const mounting = makeTestApp().then((app) => {
            mounted = true;
            return app;
        });
        await fetch.requested;
        await animationFrame();
        expect(mounted).toBe(false);
        expect(reads).toEqual([]);
        expect(await store.read(TABLE, foreignKey)).toBe(JSON.stringify(wrong));

        const online = menus("Online");
        fetch.reply(online);
        await mounting;
        await stored;
        expect(getService("menu").getApps()).toEqual([online[RECORD]]);
        await expectStoredMenus(store, key, owner, online);
        if (oldRegistry) {
            expect(await store.read(TABLE, otherModeKey)).toBe(undefined);
            expect(await store.read(VERSION_TABLE, otherModeKey)).toBe(undefined);
        } else {
            await expectStoredMenus(store, otherModeKey, otherModeOwner, wrong);
        }
        expect.verifySteps(["fetch menus", "store menus"]);
    });
}

for (const [label, otherKey] of [
    ["another user", menuKey(OWNERS[1])],
    ["another database", menuKey(OWNERS[2])],
    ["another debug mode", menuKey(OWNERS[0], true)],
    ["the legacy key", JSON.stringify({ debug: false })],
]) {
    test(`Menus ignore ${label} even with a current version and stamp`, async () => {
        await setupMenuStores(OWNERS[0]);
        const scope = menuPage();
        await openJournal(scope);
        const owner = await scope.registerOnlineOwner();
        const store = menuStore();
        const wrong = menus("Wrong menu key");
        await storeMenus(store, otherKey, owner, wrong);
        const check = scope.offlineBootChecks.get("web.menus");
        expect(await check()).toBe(false);

        const fetch = holdMenuFetch();
        const written = watchMenuWrites(scope.OfflineMenuDB);
        let mounted = false;
        const mounting = makeTestApp().then(() => {
            mounted = true;
        });
        await fetch.requested;
        await animationFrame();
        expect(mounted).toBe(false);
        const fresh = menus("Authorized network menu");
        fetch.reply(fresh);
        await mounting;
        await written;

        expect(getService("menu").getApps()).toEqual([fresh[RECORD]]);
        expect(await check()).toBe(true);
        await expectStoredMenus(store, menuKey(owner), owner, fresh);
        await expectStoredMenus(store, otherKey, owner, wrong);
        expect.verifySteps(["fetch menus", "store menus"]);
    });
}

test("Menu purge uses the ended owner's keys and leaves other epochs alone", async () => {
    const [identity, otherIdentity] = OWNERS;
    await setupMenuStores(identity);
    const scope = menuPage();
    await openJournal(scope);
    const owner = await scope.registerOnlineOwner();
    const store = menuStore();
    const outgoing = menuKey(owner);
    const newer = menuKey(owner, true);
    const foreign = menuKey(otherIdentity);
    const anotherEpoch = { ...owner, epoch: browser.crypto.randomUUID() };
    const payload = menus("Menu to keep or purge");
    await storeMenus(store, outgoing, owner, payload);
    await storeMenus(store, newer, anotherEpoch, payload);
    await storeMenus(store, foreign, owner, payload);

    serverState.userId = otherIdentity.uid;
    await scope.endOfflineOwner();

    expect(await store.read(TABLE, outgoing)).toBe(undefined);
    expect(await store.read(VERSION_TABLE, outgoing)).toBe(undefined);
    await expectStoredMenus(store, newer, anotherEpoch, payload);
    await expectStoredMenus(store, foreign, owner, payload);
});

const [menuOwner, otherMenuUser, otherMenuDb] = OWNERS;
const matchingMenuProof = JSON.stringify([menuOwner.db, menuOwner.uid]);
const otherUserMenuProof = JSON.stringify([otherMenuUser.db, otherMenuUser.uid]);
const missingMenuProof = "Menu reply has no owner proof";
const mismatchedMenuProof = "Menu reply belongs to a different owner";

async function startScopedMenuFetch() {
    await makeMockServer();
    const response = fetch(MENU_URL, { headers: { "X-Odoo-Menu-Owner": "1" } });
    const menus = response.then((reply) => reply.json());
    patchWithCleanup(odoo, { loadMenusPromise: menus, scopedMenuBootstrap: { menus, response } });
    return { menus };
}

for (const [label, cached, proof, error] of [
    ["a cold start", false, matchingMenuProof],
    ["a warm start with changed menus", true, matchingMenuProof],
    ["a cold start with missing proof", false, null, missingMenuProof],
    ["a cold start with malformed proof", false, "[", missingMenuProof],
    [
        "a cold start with another database's proof",
        false,
        JSON.stringify([otherMenuDb.db, otherMenuDb.uid]),
        mismatchedMenuProof,
    ],
    ["a warm start with another user's proof", true, otherUserMenuProof],
]) {
    test(`The opted-in eager reply is the only menu request on ${label}`, async () => {
        await setupMenuStores(menuOwner);
        const network = holdMenuFetch();
        const { menus: eager } = await startScopedMenuFetch();
        await network.requested;
        const scope = menuPage({
            wrapStart:
                (start) =>
                async (...args) => {
                    if (error) {
                        await expect(start(...args)).rejects.toThrow(error);
                        return {};
                    }
                    return start(...args);
                },
        });
        const store = menuStore();
        const key = menuKey(menuOwner);
        const saved = menus("Previously verified");
        if (cached) {
            const owner = await scope.registerOnlineOwner();
            await storeMenus(store, key, owner, saved);
        }
        const written = watchMenuWrites(scope.OfflineMenuDB);
        const mounting = makeTestApp();
        if (cached) {
            await mounting;
            expect(getService("menu").getApps()).toEqual([saved[RECORD]]);
        }

        const fresh = menus("Same response as the proof");
        network.reply(fresh, proof);
        expect(await eager).toEqual(fresh);
        await mounting;
        const accepted = proof === matchingMenuProof;
        if (accepted) {
            await written;
        } else {
            await animationFrame();
        }
        const owner = await scope.getActiveOwner();
        if (accepted || cached) {
            const expected = accepted ? fresh : saved;
            expect(getService("menu").getApps()).toEqual([expected[RECORD]]);
            await expectStoredMenus(store, key, owner, expected);
        } else {
            expect(await store.read(TABLE, key)).toBe(undefined);
        }
        expect.verifySteps(accepted ? ["fetch menus", "store menus"] : ["fetch menus"]);
    });
}

for (const [label, proof, error] of [
    ["matching owner", matchingMenuProof],
    ["missing proof", null, missingMenuProof],
    ["invalid JSON", "[", missingMenuProof],
    [
        "invalid owner fields",
        JSON.stringify([menuOwner.db, String(menuOwner.uid)]),
        missingMenuProof,
    ],
    ["another user", otherUserMenuProof, mismatchedMenuProof],
    ["another database", JSON.stringify([otherMenuDb.db, otherMenuDb.uid]), mismatchedMenuProof],
]) {
    test(`An owner-backed shell ignores eager JSON and checks the scoped response with ${label}`, async () => {
        await setupMenuStores(menuOwner);
        const eager = Promise.withResolvers();
        after(() => eager.resolve(menus("Eager menu")));
        patchWithCleanup(odoo, { loadMenusPromise: eager.promise });
        const scope = menuPage({
            wrapStart:
                (start) =>
                async (...args) => {
                    if (error) {
                        await expect(start(...args)).rejects.toThrow(error);
                        return {};
                    }
                    return start(...args);
                },
        });
        await openJournal(scope);
        const owner = await scope.registerOnlineOwner();
        const store = menuStore();
        const key = menuKey(owner);
        const legacy = menus("Pre-proof menu");
        const legacyStamp = { epoch: owner.epoch, registryHash: session.registry_hash };
        await store.write(TABLE, key, JSON.stringify(legacy));
        await store.write(VERSION_TABLE, key, legacyStamp);
        const check = scope.offlineBootChecks.get("web.menus");
        expect(await check()).toBe(false);

        const network = holdMenuFetch();
        const written = watchMenuWrites(scope.OfflineMenuDB);
        let mounted = false;
        const mounting = makeTestApp().then(() => {
            mounted = true;
        });
        await network.requested;
        eager.resolve(menus("Eager menu"));
        await animationFrame();
        expect(mounted).toBe(false);

        const fresh = menus("Scoped network menu");
        network.reply(fresh, proof);
        await mounting;
        expect((await scope.getActiveOwner()).epoch).toBe(owner.epoch);
        if (error) {
            expect(await store.read(TABLE, key)).toBe(JSON.stringify(legacy));
            expect(await store.read(VERSION_TABLE, key)).toEqual(legacyStamp);
        } else {
            expect(getService("menu").getApps()).toEqual([fresh[RECORD]]);
            await written;
            await expectStoredMenus(store, key, owner, fresh);
        }
        expect(await check()).toBe(!error);
        expect.verifySteps(error ? ["fetch menus"] : ["fetch menus", "store menus"]);
    });
}

test("A first scoped boot binds before requesting proven menus", async () => {
    setupStores(menuOwner);
    const scope = menuPage();
    expect(scope.getBoundOfflineOwner()).toBe(null);
    const fresh = menus("Authorized network menu");
    const fetch = holdMenuFetch();
    const stored = watchMenuWrites(scope.OfflineMenuDB);
    const mounting = makeTestApp();
    await fetch.requested;
    const owner = scope.getBoundOfflineOwner();
    expect(owner).toMatchObject({ db: menuOwner.db, uid: menuOwner.uid });
    fetch.reply(fresh);
    await mounting;
    expect(getService("menu").getApps()).toEqual([fresh[RECORD]]);
    await stored;
    await expectStoredMenus(menuStore(), menuKey(owner), owner, fresh);
    expect.verifySteps(["fetch menus", "store menus"]);
});

test("An ordinary unbound page uses eager JSON and reloads without owner proof", async () => {
    const databaseName = setupStores(menuOwner);
    const scope = menuPage({ ownerBacked: false });
    let journalOpens = 0;
    patchWithCleanup(browser.indexedDB, {
        open(name, ...args) {
            journalOpens += Number(
                name === "offline_queue" || name === databaseName("offline_queue")
            );
            return super.open(name, ...args);
        },
    });
    const initial = menus("Ordinary eager menu");
    patchWithCleanup(odoo, { loadMenusPromise: Promise.resolve(initial) });
    watchMenuWrites(scope.OfflineMenuDB);
    const app = await makeTestApp();
    app.env.bus.trigger("WEB_CLIENT_READY");
    const menu = getService("menu");
    expect(menu.getApps()).toEqual([initial[RECORD]]);
    expect.verifySteps([]);
    const fetch = holdMenuFetch({ scoped: false });
    const reload = menu.reload();
    await fetch.requested;
    const fresh = menus("Ordinary reload");
    fetch.reply(fresh, null);
    await reload;
    expect(menu.getApps()).toEqual([fresh[RECORD]]);
    expect(journalOpens).toBe(0);
    expect.verifySteps(["fetch menus"]);
});

for (const [label, openError, canLoadMenus] of [
    ["missing IndexedDB", null, true],
    ["denied IndexedDB access", "SecurityError", true],
    ["an aborted journal open", "AbortError", false],
    ["a newer journal version", "VersionError", false],
]) {
    test(`Secure startup handles ${label} without accessing the menu cache`, async () => {
        const databaseName = setupStores(menuOwner);
        const scope = menuPage({ ownerBacked: false });
        patchWithCleanup(browser.indexedDB, {
            open(name, ...args) {
                if (name === "offline_queue") {
                    throw new DOMException(label, openError);
                }
                if (name === "webclient_menu" || name === databaseName("webclient_menu")) {
                    expect.step("open menu cache");
                }
                return super.open(name, ...args);
            },
        });
        if (!openError) {
            patchWithCleanup(browser, { indexedDB: undefined });
        }
        const initial = menus("Ordinary startup");
        patchWithCleanup(odoo, { isReady: false, loadMenusPromise: Promise.resolve(initial) });
        scope.captureOnlineOwner();
        expect(scope.hasOfflineChoiceOwner()).toBe(true);
        const fetch = holdMenuFetch({ scoped: false });
        await makeTestApp();
        const menu = getService("menu");
        expect(menu.getApps()).toEqual(canLoadMenus ? [initial[RECORD]] : []);
        expect(scope.getBoundOfflineOwner()).toBe(null);
        expect.verifySteps([]);
        if (canLoadMenus) {
            const reload = menu.reload();
            await fetch.requested;
            const updated = menus("Ordinary reload");
            fetch.reply(updated, null);
            await reload;
            expect(menu.getApps()).toEqual([updated[RECORD]]);
            expect.verifySteps(["fetch menus"]);

            const next = holdMenuFetch({ scoped: false });
            const pending = menu.reload();
            await next.requested;
            await scope.endOfflineOwner("session_expired");
            next.reply(updated, null);
            await pending;
            expect(menu.getApps()).toEqual([]);
            expect.verifySteps(["fetch menus"]);
        }
    });
}

for (const [label, proof, error, status] of [
    ["matching proof", matchingMenuProof],
    ["missing proof", null, missingMenuProof],
    ["malformed proof", "[", missingMenuProof],
    ["another user's proof", otherUserMenuProof, mismatchedMenuProof],
    ["a failed HTTP reply", matchingMenuProof, "Error while fetching menus", 503],
]) {
    test(`Storage denial uses the single opted-in eager request with ${label}`, async () => {
        const databaseName = setupStores(menuOwner);
        const scope = menuPage({
            wrapStart:
                (start) =>
                async (...args) => {
                    if (error) {
                        await expect(start(...args)).rejects.toThrow(error);
                        return {};
                    }
                    return start(...args);
                },
        });
        patchWithCleanup(browser.indexedDB, {
            open(name, ...args) {
                if (name === "offline_queue") {
                    throw new DOMException("Journal access denied", "SecurityError");
                }
                if (name === "webclient_menu" || name === databaseName("webclient_menu")) {
                    expect.step("open menu cache");
                }
                return super.open(name, ...args);
            },
        });
        watchMenuWrites(scope.OfflineMenuDB);
        const network = holdMenuFetch();
        const { menus: eager } = await startScopedMenuFetch();
        await network.requested;
        const payload = menus("Opted-in menus without durable storage");
        const mounting = makeTestApp();
        network.reply(payload, proof, status);
        expect(await eager).toEqual(payload);
        await mounting;
        if (!error) {
            expect(getService("menu").getApps()).toEqual([payload[RECORD]]);
        }
        expect(scope.getBoundOfflineOwner()).toBe(null);
        expect.verifySteps(["fetch menus"]);
    });
}

for (const prebound of [false, true]) {
    test(`An ordinary page accepts its reply when an owner binds ${
        prebound ? "before" : "during"
    } startup`, async () => {
        const databaseName = setupStores(menuOwner);
        const scope = menuPage({ ownerBacked: false });
        await openJournal(scope);
        if (prebound) {
            await scope.registerOnlineOwner();
        }
        let watchingCache = true;
        patchWithCleanup(browser.indexedDB, {
            open(name, ...args) {
                if (
                    watchingCache &&
                    (name === "webclient_menu" || name === databaseName("webclient_menu"))
                ) {
                    expect.step("open menu cache");
                }
                return super.open(name, ...args);
            },
        });
        patchWithCleanup(odoo, { loadMenusPromise: null });
        const fetch = holdMenuFetch({ scoped: false });
        const mounting = makeTestApp();
        await fetch.requested;
        if (!prebound) {
            await scope.registerOnlineOwner();
        }
        expect(scope.getBoundOfflineOwner()).toMatchObject({
            db: menuOwner.db,
            uid: menuOwner.uid,
        });
        const fresh = menus("Ordinary menu");
        fetch.reply(fresh, null);
        await mounting;
        const menu = getService("menu");
        expect(menu.getApps()).toEqual([fresh[RECORD]]);
        expect.verifySteps(["fetch menus"]);

        const next = holdMenuFetch({ scoped: false });
        const reloading = menu.reload();
        await next.requested;
        watchingCache = false;
        await scope.endOfflineOwner();
        next.reply(menus("Late ordinary reload"), null);
        await reloading;
        expect(menu.getApps()).toEqual([]);
        expect.verifySteps(["fetch menus"]);
    });
}

for (const [label, proof, error] of [
    ["missing proof", null, missingMenuProof],
    ["mismatched proof", otherUserMenuProof, mismatchedMenuProof],
]) {
    test(`Refresh and explicit reload retain proven menus with ${label}`, async () => {
        await setupMenuStores(menuOwner);
        const scope = menuPage();
        await openJournal(scope);
        const owner = await scope.registerOnlineOwner();
        const store = menuStore();
        const key = menuKey(owner);
        const cached = menus("Proven menu");
        const unverified = menus("Unverified menu");
        await storeMenus(store, key, owner, cached);
        const refresh = holdMenuFetch();
        const app = await makeTestApp();
        const menu = getService("menu");
        app.env.bus.addEventListener("MENUS:APP-CHANGED", () => expect.step("menus changed"));
        expect(menu.getApps()).toEqual([cached[RECORD]]);
        await refresh.requested;
        refresh.reply(unverified, proof);
        await animationFrame();
        expect(menu.getApps()).toEqual([cached[RECORD]]);

        const next = holdMenuFetch();
        const reloading = menu.reload();
        await next.requested;
        next.reply(unverified, proof);
        await expect(reloading).rejects.toThrow(error);
        expect(menu.getApps()).toEqual([cached[RECORD]]);

        const accepted = holdMenuFetch();
        const reloadingFresh = menu.reload();
        await accepted.requested;
        const fresh = menus("Reloaded menu");
        accepted.reply(fresh);
        await reloadingFresh;
        expect(menu.getApps()).toEqual([fresh[RECORD]]);
        await expectStoredMenus(store, key, owner, cached);
        expect.verifySteps(["fetch menus", "fetch menus", "fetch menus", "menus changed"]);
    });
}

test("A changed eager reply cannot trigger a scoped request after the saved menu's epoch ends", async () => {
    await setupMenuStores(menuOwner);
    const scope = menuPage();
    const journal = await openJournal(scope);
    const owner = await scope.registerOnlineOwner();
    const store = menuStore();
    const cached = menus("Saved menu");
    await storeMenus(store, menuKey(owner), owner, cached);
    const eager = Promise.withResolvers();
    after(() => eager.resolve(null));
    patchWithCleanup(odoo, { loadMenusPromise: eager.promise });
    holdMenuFetch();
    watchMenuWrites(scope.OfflineMenuDB);
    const app = await makeTestApp();
    const menu = getService("menu");
    expect(menu.getApps()).toEqual([cached[RECORD]]);
    const withheld = Promise.withResolvers();
    app.env.bus.addEventListener("MENUS:APP-CHANGED", withheld.resolve, { once: true });
    expect(await journal.endOwner(owner.epoch)).toBe(true);
    eager.resolve(menus("Late eager reply"));
    await withheld.promise;
    expect(menu.getApps()).toEqual([]);
    expect(menu.getMenu(RECORD)).toBe(undefined);
    expect.verifySteps([]);
});

test("A prebound menu is withheld before its pending refresh answers", async () => {
    const [identity] = OWNERS;
    setupStores(identity);
    const writer = menuPage();
    await openJournal(writer);
    const owner = await writer.registerOnlineOwner();
    const scope = menuPage();
    await openJournal(scope);
    const store = menuStore();
    const cached = menus("Previous owner");
    await storeMenus(store, menuKey(owner), owner, cached);
    const fetch = holdMenuFetch();
    const app = await makeTestApp();
    await fetch.requested;
    const menu = getService("menu");
    expect(scope.getBoundOfflineOwner()).toBe(null);
    expect(menu.getApps()).toEqual([cached[RECORD]]);
    const withheld = Promise.withResolvers();
    app.env.bus.addEventListener("MENUS:APP-CHANGED", withheld.resolve, { once: true });
    await writer.endOfflineOwner();
    await withheld.promise;
    expect(menu.getAll()).toEqual([]);
    expect(menu.getApps()).toEqual([]);
    expect(menu.getMenuAsTree(RECORD)).toBe(undefined);
    fetch.reply(menus("Late response"));
    await animationFrame();
    expect(menu.getApps()).toEqual([]);
    expect(await store.read(TABLE, menuKey(owner))).toBe(undefined);
    expect.verifySteps(["fetch menus"]);
});

for (const newer of [false, true]) {
    test(`Missing marked menus ${
        newer ? "preserve the newer" : "invalidate only the matching"
    } readiness generation`, async () => {
        await setupMenuStores(OWNERS[0]);
        mockLocation.assign("/odoo");
        const scope = menuPage({
            wrapStart:
                (start) =>
                async (...args) => {
                    await expect(start(...args)).rejects.toThrow("Saved menus are unavailable");
                    return {};
                },
        });
        const journal = await openJournal(scope);
        const owner = await scope.registerOnlineOwner();
        const ready = {
            generation: "marked-menu-generation",
            registryHash: session.registry_hash,
            resources: [],
        };
        const latest = newer ? { ...ready, generation: "next-menu-generation" } : ready;
        await journal.setBootReady(owner, "/odoo", latest, null);
        await journal.setBootReady(owner, "/scoped_app/crm", ready, null);
        for (const [key, value] of [
            ["data-odoo-offline-epoch", owner.epoch],
            ["data-odoo-offline-generation", ready.generation],
        ]) {
            document.documentElement.setAttribute(key, value);
            after(() => document.documentElement.removeAttribute(key));
        }
        onRpc("/web/webclient/load_menus", () => expect.step("Unexpected menu request"));
        await makeTestApp();
        expect(await journal.getBootReadiness("/odoo", owner.epoch)).toEqual(
            newer ? latest : undefined
        );
        expect(await journal.getBootReadiness("/scoped_app/crm", owner.epoch)).toEqual(ready);
        expect.verifySteps([]);
    });
}

test("A menu reload cannot publish after its captured owner ends", async () => {
    const [identity] = OWNERS;
    await setupMenuStores(identity);
    const scope = menuPage();
    const journal = await openJournal(scope);
    const owner = await scope.registerOnlineOwner();
    const initial = menus("Previous owner");
    const store = menuStore();
    await storeMenus(store, menuKey(owner), owner, initial);
    const refresh = holdMenuFetch();
    await makeTestApp();
    const menu = getService("menu");
    expect(menu.getApps()).toEqual([initial[RECORD]]);
    await refresh.requested;
    refresh.reply(initial);
    const fetch = holdMenuFetch();
    const reloading = menu.reload();
    await fetch.requested;
    expect(await journal.endOwner(owner.epoch)).toBe(true);
    const { owner: successor } = await journal.activateOwner({
        ...identity,
        registryHash: session.registry_hash,
    });
    const current = menus("Successor epoch");
    const key = menuKey(successor);
    await storeMenus(store, key, successor, current);
    fetch.reply(menus("Late reload"));
    await reloading;
    expect(menu.getAll()).toEqual([]);
    expect(menu.getCurrentApp()).toBe(null);
    await expectStoredMenus(store, key, successor, current);
    expect.verifySteps(["fetch menus", "fetch menus"]);
});

for (const [label, cached, eager] of [
    ["cache-hit", true, false],
    ["cache-miss", false, false],
    ["opted-in eager cache-hit", true, true],
]) {
    test(`A stale ${label} menu response cannot publish or write`, async () => {
        const [identity, otherIdentity] = OWNERS;
        setupStores(identity);
        const scope = menuPage();
        const journal = await openJournal(scope);
        const owner = await scope.registerOnlineOwner();
        const store = menuStore();
        const key = menuKey(owner);
        const initial = menus("Previous epoch");
        if (cached) {
            await storeMenus(store, key, owner, initial);
        } else {
            expect(await store.read(TABLE, key)).toBe(undefined);
        }
        const fetch = holdMenuFetch();
        if (eager) {
            await startScopedMenuFetch();
        }
        watchMenuWrites(scope.OfflineMenuDB);
        const mounting = makeTestApp();
        await fetch.requested;
        const withheld = Promise.withResolvers();
        if (cached) {
            const app = await mounting;
            const menu = getService("menu");
            expect(menu.getApps()).toEqual([initial[RECORD]]);
            app.env.bus.addEventListener(
                "MENUS:APP-CHANGED",
                () => withheld.resolve(menu.getApps()),
                { once: true }
            );
        }
        await journal.activateOwner({ ...otherIdentity, registryHash: session.registry_hash });
        const { owner: successor } = await journal.activateOwner({
            ...identity,
            registryHash: session.registry_hash,
        });
        expect(successor.epoch).not.toBe(owner.epoch);
        const current = menus("Successor epoch");
        await storeMenus(store, key, successor, current);

        fetch.reply(menus("Late response"));
        const published = cached
            ? await withheld.promise
            : await mounting.then(() => getService("menu").getApps());
        expect(published).toEqual([]);
        expect(getService("menu").getMenu(RECORD)).toBe(undefined);
        await expectStoredMenus(store, key, successor, current);
        expect.verifySteps(["fetch menus"]);
    });
}
