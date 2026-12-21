import { after, animationFrame, expect, globals, test } from "@odoo/hoot";
import {
    getService,
    makeTestApp,
    mockService,
    onRpc,
    patchWithCleanup,
    serverState,
} from "@web/../tests/web_test_helpers";
import { browser } from "@web/core/browser/browser";
import { CRYPTO_ALGO, Crypto } from "@web/core/crypto";
import { DebugModePlugin } from "@web/core/debug_mode_plugin";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import {
    getBoundOfflineOwner,
    getOfflineJournal,
    getOfflineMenuVersion,
    OfflineMenuDB,
    registerOnlineOwner,
    registerPurge,
} from "@web/core/offline/offline_scope";
import { user } from "@web/core/user";
import { _OriginalIndexedDB as NativeIndexedDB, IndexedDB } from "@web/core/utils/indexed_db";
import { session } from "@web/session";
import { menuService } from "@web/webclient/menus/menu_service";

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

function many2xTable(owner, companies) {
    return `many2x_:${ownerScope(owner)}:${JSON.stringify([MODEL, companies])}`;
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
    mockService("menu", menuService.start);
    const crypto = Object.getOwnPropertyDescriptor(globals, "crypto").get.call(window);
    const suffix = crypto.randomUUID();
    const names = new Map([
        ["offline_queue", `hoot-scope-journal-${suffix}`],
        ["webclient_menu", `hoot-scope-menu-${suffix}`],
    ]);
    const wrapper = Object.getPrototypeOf(OfflineMenuDB);
    Object.setPrototypeOf(OfflineMenuDB, NativeIndexedDB);
    Object.setPrototypeOf(OfflineMenuDB.prototype, NativeIndexedDB.prototype);
    after(() => {
        Object.setPrototypeOf(OfflineMenuDB, wrapper);
        Object.setPrototypeOf(OfflineMenuDB.prototype, wrapper.prototype);
    });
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
}

function searchValue(label) {
    return { saved: { count: 1, search: { key: "saved", label } } };
}

async function readVisited(offline) {
    offline.setOffline(false);
    offline.setOffline(true);
    await offline.getVisitedStatus();
}

test("Saved CRM data stays within the active owner and company scope", async () => {
    const [identity, ...otherIdentities] = OWNERS;
    serverState.companies = [
        { id: 1, name: "First", currency_id: 1 },
        { id: 2, name: "Second", currency_id: 1 },
    ];
    setupStores(identity);
    const journal = await getOfflineJournal();
    after(() => journal.close());
    const foreignOwners = [];
    for (const { db, uid, label } of otherIdentities) {
        const { owner } = await journal.activateOwner({ db, uid });
        foreignOwners.push({ ...owner, label });
    }
    const owner = await registerOnlineOwner();
    expect(owner).toMatchObject({ db: identity.db, uid: identity.uid, state: "active" });
    await user.activateCompanies([1, 2], { reload: false, includeChildCompanies: false });
    const storage = new IndexedDB("offline", session.registry_hash + CRYPTO_ALGO);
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

    const { store, version } = menuStore(owner);
    const menuKey = JSON.stringify({ debug: false });
    const initialMenus = menus("First owner");
    await storeMenus(store, menuKey, version, initialMenus);
    const fetch = holdMenuFetch();
    const app = await makeTestApp();
    await fetch.requested;
    const menu = getService("menu");
    expect(menu.getMenu(RECORD).name).toBe("First owner");
    app.env.bus.addEventListener("MENUS:APP-CHANGED", () => expect.step("menus changed"));
    expect.verifySteps(["fetch menus"]);
    const offline = getService(OfflinePlugin);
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
    await offline.cacheMany2XSearch(MODEL, [{ id: RECORD, display_name: identity.label }]);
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
    await offline.cacheMany2XSearch(MODEL, alternate);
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

    await checkPendingChoiceWrite({ journal, owner, offline, table, choice });
    await checkLateReads({ journal, owner, offline, storage, fetch, menu, menuKey });
});

async function checkPendingChoiceWrite({ journal, owner, offline, table, choice }) {
    const writing = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(() => release.resolve());
    patchWithCleanup(IndexedDB.prototype, {
        async write(name, ...args) {
            const saved = super.write(name, ...args);
            if (name === table) {
                writing.resolve();
                await release.promise;
            }
            return saved;
        },
    });

    const saving = offline.cacheMany2XSearch(MODEL, choice);
    await writing.promise;
    await journal.setBootReady(owner, "/odoo");
    expect(await journal.isBootReady("/odoo", owner.epoch)).toBe(true);
    release.resolve();
    await saving;
    expect(await offline.readMany2XRecords(MODEL, [RECORD])).toEqual(choice);
}

async function checkLateReads({ journal, owner, offline, storage, fetch, menu, menuKey }) {
    const companies = user.context.allowed_company_ids;
    const bothReading = Promise.withResolvers();
    const release = Promise.withResolvers();
    after(() => release.resolve());
    let starts = 0;
    patchWithCleanup(Crypto.prototype, {
        async decrypt(value) {
            expect.step("decrypt old choice");
            if (++starts === 2) {
                bothReading.resolve();
            }
            await release.promise;
            return super.decrypt(value);
        },
    });
    const search = offline.searchMany2XRecords(MODEL, "");
    const lookup = offline.readMany2XRecords(MODEL, [RECORD]);
    await bothReading.promise;
    const ownerEnded = Promise.withResolvers();
    after(registerPurge(ownerEnded.resolve));
    const channel = new browser.BroadcastChannel("odoo-offline-scope");
    const { owner: next } = await journal.activateOwner(OWNERS[1]);
    expect(next.epoch).not.toBe(owner.epoch);
    channel.postMessage({ type: "offline_owner_ended", epoch: owner.epoch });
    expect(await ownerEnded.promise).toBe(owner);
    expect(getBoundOfflineOwner()).toBe(null);
    const nextMenu = menuStore(next);
    const current = menus("Current owner");
    await storeMenus(nextMenu.store, menuKey, nextMenu.version, current);
    const late = menus("Late reply from first owner");
    fetch.reply(late);
    release.resolve();
    expect(await search).toBe(undefined);
    expect(await lookup).toBe(undefined);
    expect(await storage.getAllEntries(many2xTable(next, companies))).toEqual([]);
    expect(await offline.searchMany2XRecords(MODEL, "")).toBe(undefined);
    expect(await offline.readMany2XRecords(MODEL, [RECORD])).toBe(undefined);
    await animationFrame();
    expect(menu.getMenu(RECORD)).not.toEqual(late[RECORD]);
    expect(await nextMenu.store.getAllEntries(TABLE)).toEqual([
        { key: menuKey, value: { version: nextMenu.version, menus: JSON.stringify(current) } },
    ]);
    expect.verifySteps(["decrypt old choice", "decrypt old choice"]);
}

function holdMenuFetch() {
    const requested = Promise.withResolvers();
    const response = Promise.withResolvers();
    onRpc("/web/webclient/load_menus", () => {
        expect.step("fetch menus");
        requested.resolve();
        return response.promise;
    });
    after(() => response.resolve(menus("Online")));
    return { requested: requested.promise, reply: response.resolve };
}

function watchMenuWrites() {
    const done = Promise.withResolvers();
    patchWithCleanup(OfflineMenuDB.prototype, {
        async write(...args) {
            await super.write(...args);
            expect.step("store menus");
            done.resolve();
        },
    });
    return done.promise;
}

function menuStore({ db, uid }) {
    const version = getOfflineMenuVersion(db, uid);
    const store = new NativeIndexedDB("webclient_menu", version);
    return { store, version };
}

async function storeMenus(store, key, version, value) {
    await store.write(TABLE, key, { version, menus: JSON.stringify(value) });
}

for (const [index, identity] of OWNERS.entries()) {
    test(`Menus use the saved partition for ${identity.label}`, async () => {
        const debug = index === 2;
        serverState.debug = debug ? "assets" : "";
        setupStores(identity);
        const { store, version } = menuStore(identity);
        const key = JSON.stringify({ debug });
        const otherKey = JSON.stringify({ debug: !debug });
        const cached = menus(identity.label);
        const other = menus("Other debug mode");
        await storeMenus(store, key, version, cached);
        await storeMenus(store, otherKey, version, other);
        const fetch = holdMenuFetch();
        const stored = watchMenuWrites();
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
        expect(await store.read(TABLE, key)).toEqual({
            version,
            menus: JSON.stringify(refreshed),
        });
        expect(await store.read(TABLE, otherKey)).toEqual({
            version,
            menus: JSON.stringify(other),
        });
        expect.verifySteps(changed ? ["menus changed", "store menus"] : []);
    });
}

for (const [label, foreign] of [
    ["another user", OWNERS[1]],
    ["another database", OWNERS[2]],
    ["the legacy cache", null],
]) {
    test(`Menus wait for the network instead of using ${label}`, async () => {
        setupStores(OWNERS[0]);
        const { store, version } = menuStore(OWNERS[0]);
        const key = JSON.stringify({ debug: false });
        const wrong = JSON.stringify(menus("Not this owner"));
        const entry = foreign
            ? {
                  menus: wrong,
                  version: getOfflineMenuVersion(foreign.db, foreign.uid),
              }
            : wrong;
        await store.write(TABLE, key, entry);
        const fetch = holdMenuFetch();
        const stored = watchMenuWrites();
        let mounted = false;
        const mounting = makeTestApp().then((app) => {
            mounted = true;
            return app;
        });
        await fetch.requested;
        await animationFrame();
        expect(mounted).toBe(false);
        expect(await store.read(TABLE, key)).toEqual(entry);
        fetch.reply(menus("Online"));
        await mounting;
        await stored;
        expect(getService("menu").getApps()).toEqual([menus("Online")[RECORD]]);
        expect(await store.getAllEntries(TABLE)).toEqual([
            { key, value: { version, menus: JSON.stringify(menus("Online")) } },
        ]);
        expect.verifySteps(["fetch menus", "store menus"]);
    });
}
