import { computed, onWillDestroy, signal, t, usePlugin } from "@odoo/owl";
import { DebugModePlugin } from "@web/core/debug_mode_plugin";
import {
    cancelOnlineOwnerBinding,
    captureOfflineMenuScope,
    getOfflineBootEpoch,
    getOfflineBootGeneration,
    getOfflineMenuVersion,
    getOfflineWorkerScope,
    invalidateBootReadiness,
    isOwnerBackedShell,
    OfflineMenuDB,
    readOfflineMenuCache,
    readOfflineMenuVersion,
    registerLocalOwnerEnd,
    registerOnlineOwner,
    retainOfflineMenuScope,
    sameIdentity,
    serializeOfflineMenuKey,
    shellIdentity,
} from "@web/core/offline/offline_scope";
import { OverlayPlugin } from "@web/core/overlay/overlay_plugin";
import { registry } from "@web/core/registry";

function parseMenuReplyOwner(proof) {
    try {
        const owner = proof && JSON.parse(proof);
        const [db, uid] = Array.isArray(owner) && owner.length === 2 ? owner : [];
        return typeof db === "string" && db && Number.isSafeInteger(uid) && uid > 0
            ? { db, uid }
            : null;
    } catch {
        return null;
    }
}

const OWNER_HEADER = "X-Odoo-Menu-Owner";

export const menuService = {
    dependencies: ["action"],
    async start(env, { action }) {
        const shellOwner = shellIdentity();
        const eager = odoo.loadMenusPromise;
        const bootstrap = odoo.scopedMenuBootstrap;
        const eagerResponse = eager && bootstrap?.menus === eager ? bootstrap.response : null;
        void eager?.catch(() => null);

        async function fetchMenus(captured, reload) {
            const pairedResponse = !reload && eagerResponse;
            if (!pairedResponse && !captured && !reload && eager) {
                return { menus: await eager };
            }
            let url = loadMenusUrl;
            const options = { cache: "no-store" };
            if (!pairedResponse && captured) {
                options.mode = "same-origin";
                options.redirect = "error";
                options.headers = { [OWNER_HEADER]: "1" };
                const lang = !reload && new URLSearchParams(window.location.search).get("lang");
                if (lang) {
                    url += `?${new URLSearchParams({ lang })}`;
                }
            }
            const response = await (pairedResponse || fetch(url, options));
            if (!response.ok) {
                throw new Error("Error while fetching menus");
            }
            const replyOwner =
                captured || pairedResponse
                    ? parseMenuReplyOwner(response.headers.get(OWNER_HEADER))
                    : undefined;
            return { menus: pairedResponse ? await eager : await response.json(), replyOwner };
        }

        /**
         * @param {string | number} menuId
         */
        function getMenu(menuId) {
            return menusData()[menuId] ?? (menuId === "root" ? emptyRoot : undefined);
        }

        /**
         * @param {string | number | Record<string, any>} menu
         */
        function setCurrentMenu(menu) {
            menu = typeof menu === "number" ? getMenu(menu) : menu;
            if (!ended && menu && menu.appID !== currentAppId()) {
                currentAppId.set(menu.appID ?? null);
                sessionStorage.setItem("menu_id", menu.appID);
                env.bus.trigger("MENUS:APP-CHANGED");
            }
        }

        const currentAppId = signal(null, {
            type: t.or([t.string(), t.number(), t.literal(null)]),
        });
        const emptyRoot = { children: [] };
        const menusData = signal({}, { type: t.record(t.string()) });

        const table = "menu";
        const debug = usePlugin(DebugModePlugin).isActive();
        const overlay = usePlugin(OverlayPlugin);
        const offlineBoot = getOfflineBootEpoch() !== null;
        const scopedShell =
            offlineBoot || (isOwnerBackedShell() && window.isSecureContext && shellOwner);
        const version = getOfflineMenuVersion();
        const loadMenusUrl = `/web/webclient/load_menus`;
        let scopeTask;
        let scope;
        let active;
        let ended = false;
        let publishedPayload;
        let releaseScope;
        let idleCallback;
        let bindingStarted = false;

        function withholdMenus() {
            if (ended) {
                return;
            }
            ended = true;
            menusData.set({});
            currentAppId.set(null);
            sessionStorage.removeItem("menu_id");
            for (const { props, remove } of overlay.overlays.items()) {
                if (props.target?.closest?.(".o_navbar_apps_menu, .o_menu_sections")) {
                    void remove();
                }
            }
            env.bus.trigger("MENUS:APP-CHANGED");
        }

        const unregister = registerLocalOwnerEnd(withholdMenus);
        const readyListener = new AbortController();
        onWillDestroy(() => {
            ended = true;
            menusData.set({});
            currentAppId.set(null);
            readyListener.abort();
            if (idleCallback !== undefined) {
                window.cancelIdleCallback(idleCallback);
            }
            if (scopedShell && !bindingStarted) {
                cancelOnlineOwnerBinding();
            }
            releaseScope?.();
            unregister();
        });

        function getScope() {
            releaseScope ??= retainOfflineMenuScope();
            return (scopeTask ??= captureOfflineMenuScope(readyListener.signal).then((captured) => {
                scope = captured;
                active ??= captured.active;
            }));
        }

        let cacheVersion;
        function getCacheVersion() {
            return (cacheVersion ??= readOfflineMenuVersion().catch(() => undefined));
        }

        const saved = (async () => {
            if (!version || ended || !scopedShell) {
                return null;
            }
            await getScope();
            const captured = active;
            if (!captured) {
                return null;
            }
            return scope.run(captured, async () => {
                const matchingVersion = (await getCacheVersion()) === version;
                return matchingVersion ? readOfflineMenuCache(debug, captured) : null;
            });
        })().catch(() => null);

        async function captureNetworkOwner() {
            await getScope();
            return active ?? (offlineBoot ? null : bindMenuOwner());
        }

        async function publish(work, captured) {
            const apply = () => {
                if (!ended) {
                    work();
                    return true;
                }
                return false;
            };
            const done = captured ? await scope.run(captured, apply) : apply();
            if (!done) {
                withholdMenus();
            }
            return done;
        }

        async function saveMenus(captured, payload) {
            await scope.run(captured, async () => {
                const previousVersion = await getCacheVersion();
                if (!ended) {
                    const menuDB = new OfflineMenuDB(version, {
                        previousVersion,
                        epoch: captured.epoch,
                    });
                    return menuDB.write(table, serializeOfflineMenuKey(debug, captured), payload);
                }
            });
        }

        async function bindMenuOwner() {
            if (ended) {
                return null;
            }
            bindingStarted = true;
            const bound = await registerOnlineOwner();
            if (active && active.epoch !== bound?.epoch) {
                withholdMenus();
            }
            return ended ? null : (active ??= bound);
        }

        function onWebClientReady() {
            if (window.requestIdleCallback) {
                idleCallback = window.requestIdleCallback(
                    () => void bindMenuOwner().catch(() => null)
                );
            } else {
                void bindMenuOwner().catch(() => null);
            }
        }

        function canLoadOrdinaryMenus() {
            return !scopedShell || scope?.canLoadOrdinaryMenus();
        }

        async function updateMenus({ cache, reload = false } = {}) {
            const compareEager = cache && eager && !eagerResponse;
            if (compareEager) {
                const menus = await eager.catch(() => null);
                if (!menus || JSON.stringify(menus) === cache.payload) {
                    return;
                }
            }
            const captured = !ended && scopedShell ? await captureNetworkOwner() : null;
            if (ended || (!captured && !canLoadOrdinaryMenus())) {
                return;
            }
            if ((reload || compareEager) && captured && !(await publish(() => true, captured))) {
                return;
            }
            const { menus, replyOwner } = await fetchMenus(captured, reload);
            const payload = menus && JSON.stringify(menus);
            const published = await publish(() => {
                if (!captured && !canLoadOrdinaryMenus()) {
                    return;
                }
                if (replyOwner !== undefined) {
                    if (!replyOwner) {
                        throw new Error("Menu reply has no owner proof");
                    }
                    if (!sameIdentity(captured ?? shellOwner, replyOwner)) {
                        throw new Error("Menu reply belongs to a different owner");
                    }
                }
                if (reload || (payload && payload !== publishedPayload)) {
                    menusData.set(menus);
                    publishedPayload = payload;
                    if (cache || reload) {
                        env.bus.trigger("MENUS:APP-CHANGED");
                    }
                }
            }, captured);
            if (
                published &&
                captured &&
                version &&
                payload &&
                !reload &&
                cache?.payload !== payload
            ) {
                void saveMenus(captured, payload).catch(() => null);
            }
        }

        function publishSaved(cache, captured) {
            return publish(() => {
                menusData.set(cache.menus);
                publishedPayload = cache.payload;
            }, captured);
        }

        if (offlineBoot) {
            const workerScope = getOfflineWorkerScope();
            const generation = getOfflineBootGeneration();
            const cache = await saved;
            if (!cache?.menus || !(await publishSaved(cache, active))) {
                if (workerScope && generation) {
                    await invalidateBootReadiness(workerScope, generation);
                }
                throw new Error("Saved menus are unavailable");
            }
        } else {
            const cache = await saved;
            if (!ended && scopedShell) {
                env.bus.addEventListener("WEB_CLIENT_READY", onWebClientReady, {
                    once: true,
                    signal: readyListener.signal,
                });
            }
            if (cache?.menus) {
                if (await publishSaved(cache, active)) {
                    void updateMenus({ cache }).catch(() => null);
                }
            } else {
                await updateMenus();
            }
        }

        return {
            getAll: computed(() => Object.values(menusData())),
            getApps: computed(() => getMenu("root").children.map(getMenu)),
            getCurrentApp: computed(() => currentAppId() && getMenu(currentAppId())),
            getMenu,
            getMenuAsTree(menuID) {
                const menu = getMenu(menuID);
                if (menu && !menu.childrenTree) {
                    menu.childrenTree = menu.children.map((mid) => this.getMenuAsTree(mid));
                }
                return menu;
            },
            async reload() {
                await updateMenus({ reload: true });
            },
            async selectMenu(menu) {
                menu = typeof menu === "number" ? getMenu(menu) : menu;
                if (ended || !menu?.actionID) {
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
