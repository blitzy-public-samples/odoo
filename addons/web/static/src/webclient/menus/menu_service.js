import { computed, signal, t, usePlugin } from "@odoo/owl";
import { DebugModePlugin } from "@web/core/debug_mode_plugin";
import {
    getCachedOfflineMenus,
    getOfflineBootEpoch,
    getOfflineMenuVersion,
    invalidateBootReadiness,
    isOwnerActive,
    OfflineMenuDB,
} from "@web/core/offline/offline_scope";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { session } from "@web/session";

export const menuService = {
    dependencies: ["action"],
    async start(env, { action }) {
        /**
         * @param {boolean} [reload=false]
         */
        async function fetchMenus(reload) {
            if (!reload && odoo.loadMenusPromise) {
                return odoo.loadMenusPromise;
            }
            const res = await fetch(loadMenusUrl, { cache: "no-store" });
            if (!res.ok) {
                throw new Error("Error while fetching menus");
            }
            return res.json();
        }

        /**
         * @param {string | number} menuId
         */
        function getMenu(menuId) {
            return menusData()[menuId];
        }

        /**
         * @param {string | number | Record<string, any>} menu
         */
        function setCurrentMenu(menu) {
            menu = typeof menu === "number" ? getMenu(menu) : menu;
            if (menu && menu.appID !== currentAppId()) {
                currentAppId.set(menu.appID ?? null);
                sessionStorage.setItem("menu_id", menu.appID);
                env.bus.trigger("MENUS:APP-CHANGED");
            }
        }

        const currentAppId = signal(null, {
            type: t.or([t.string(), t.number(), t.literal(null)]),
        });
        const menusData = signal(null, { type: t.record(t.string()) });

        const table = "menu";
        const debug = usePlugin(DebugModePlugin).isActive();
        const bootEpoch = getOfflineBootEpoch();
        const { db } = session;
        const { userId: uid } = user;
        const key = JSON.stringify({ debug });
        const version = bootEpoch === null && db && uid && getOfflineMenuVersion(db, uid);
        // The version carries ownership so older or other owners' menus are deleted before reads.
        const menuDB = version ? new OfflineMenuDB(version) : null;
        const loadMenusUrl = `/web/webclient/load_menus`;

        const storedMenus = await menuDB?.read(table, key);
        if (bootEpoch !== null) {
            const menus = await getCachedOfflineMenus(debug);
            if (!menus || !(await isOwnerActive({ db, uid, epoch: bootEpoch }))) {
                await invalidateBootReadiness();
                throw new Error("Saved menus are unavailable");
            }
            menusData.set(menus);
        } else if (storedMenus) {
            fetchMenus().then((res) => {
                if (res) {
                    const fetchedMenus = JSON.stringify(res);
                    if (fetchedMenus !== storedMenus) {
                        menuDB.write(table, key, fetchedMenus);
                        menusData.set(res);
                        env.bus.trigger("MENUS:APP-CHANGED");
                    }
                }
            });
            menusData.set(JSON.parse(storedMenus));
        } else {
            const fetchedMenus = await fetchMenus();
            menusData.set(fetchedMenus);
            if (menuDB && fetchedMenus) {
                menuDB.write(table, key, JSON.stringify(fetchedMenus));
            }
        }

        return {
            getAll: computed(() => Object.values(menusData())),
            getApps: computed(() => getMenu("root").children.map(getMenu)),
            getCurrentApp: computed(() => currentAppId() && getMenu(currentAppId())),
            getMenu,
            getMenuAsTree(menuID) {
                const menu = getMenu(menuID);
                if (!menu.childrenTree) {
                    menu.childrenTree = menu.children.map((mid) => this.getMenuAsTree(mid));
                }
                return menu;
            },
            async reload() {
                menusData.set(await fetchMenus(true));
                env.bus.trigger("MENUS:APP-CHANGED");
            },
            async selectMenu(menu) {
                menu = typeof menu === "number" ? getMenu(menu) : menu;
                if (!menu.actionID) {
                    return;
                }
                await action.doAction(menu.actionID, {
                    clearBreadcrumbs: true,
                    onActionReady: () => {
                        setCurrentMenu(menu);
                    },
                });
            },
            setCurrentMenu,
        };
    },
};

registry.category("services").add("menu", menuService);
