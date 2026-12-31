import { computed, onWillDestroy, signal, t, usePlugin } from "@odoo/owl";
import { isDisplayStandalone } from "@web/core/browser/feature_detection";
import { DebugModePlugin } from "@web/core/debug_mode_plugin";
import {
    bindOnlineMenuOwner,
    cancelOnlineOwnerBinding,
    captureOfflineMenuScope,
    CRM_OFFLINE_SCOPE,
    getOfflineBootEpoch,
    getOfflineBootGeneration,
    getOfflineFirstView,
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
    serializeOfflineMenuKey,
    shellIdentity,
} from "@web/core/offline/offline_scope";
import { OverlayPlugin } from "@web/core/overlay/overlay_plugin";
import { registry } from "@web/core/registry";
import { UIPlugin } from "@web/core/ui/ui_plugin";

export const menuService = {
    dependencies: ["action"],
    async start(env, { action }) {
        const eager = odoo.loadMenusPromise;
        void eager?.catch(() => null);

        async function fetchMenus(reload) {
            if (!reload && eager) {
                return eager;
            }
            const response = await fetch(loadMenusUrl, { cache: "no-store" });
            if (!response.ok) {
                throw new Error("Error while fetching menus");
            }
            return response.json();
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

        const debug = usePlugin(DebugModePlugin).isActive();
        const overlay = usePlugin(OverlayPlugin);
        const ui = usePlugin(UIPlugin);
        const offlineBoot = getOfflineBootEpoch() !== null;
        const scopedShell =
            offlineBoot || (isOwnerBackedShell() && window.isSecureContext && shellIdentity());
        const version = getOfflineMenuVersion();
        const loadMenusUrl = `/web/webclient/load_menus`;
        let scopeTask;
        let scope;
        let active;
        let ended = false;
        let publishedPayload;
        let menuSave;
        let releaseScope;
        let idleCallback;
        let readSetupStarted = false;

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
            if (scopedShell && !readSetupStarted) {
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
                if (offlineBoot && (await getCacheVersion()) !== version) {
                    return null;
                }
                return readOfflineMenuCache(debug, captured);
            });
        })().catch(() => null);

        async function captureNetworkOwner(waitForReadKey) {
            await getScope();
            return active ?? (offlineBoot ? null : bindMenuOwner(waitForReadKey));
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

        function writeMenus(owner, previousVersion, payload) {
            const db = new OfflineMenuDB(version, { previousVersion, epoch: owner.epoch });
            return db.write("menu", serializeOfflineMenuKey(debug, owner), payload);
        }

        async function saveBootMenus(captured, payload) {
            const previousVersion = await getCacheVersion();
            await scope.run(captured, () => writeMenus(captured, previousVersion, payload));
        }

        function isPhoneOrScopedApp() {
            return (
                ui.isSmall() ||
                (getOfflineWorkerScope() === CRM_OFFLINE_SCOPE && isDisplayStandalone())
            );
        }

        async function bindMenuOwner(waitForReadKey = true) {
            if (ended) {
                return null;
            }
            let ownerWithReadKey;
            if (waitForReadKey || isPhoneOrScopedApp()) {
                readSetupStarted = true;
                ownerWithReadKey = registerOnlineOwner();
            }
            if (!waitForReadKey) {
                void ownerWithReadKey?.catch(() => null);
            }
            const bound = await (waitForReadKey ? ownerWithReadKey : bindOnlineMenuOwner());
            if (active && active.epoch !== bound?.epoch) {
                withholdMenus();
            }
            return ended ? null : (active ??= bound);
        }

        async function onWebClientReady() {
            if (!isPhoneOrScopedApp()) {
                const firstView = getOfflineFirstView(env.bus);
                if (firstView) {
                    await firstView;
                }
            }
            if (ended || readSetupStarted) {
                return;
            }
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
            const captured =
                !ended && scopedShell ? await captureNetworkOwner(reload || !eager) : null;
            if (ended || (!captured && !canLoadOrdinaryMenus())) {
                return;
            }
            if ((reload || !eager) && captured && !(await publish(() => true, captured))) {
                return;
            }
            const menus = await fetchMenus(reload);
            const payload = menus && JSON.stringify(menus);
            const published = await publish(() => {
                if (!captured && !canLoadOrdinaryMenus()) {
                    return;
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
                menuSave ??= {
                    native: true,
                    done: saveBootMenus(captured, payload).catch(() => null),
                };
            }
        }

        function publishSaved(cache, captured) {
            return publish(() => {
                menusData.set(cache.menus);
                publishedPayload = cache.payload;
            }, captured);
        }

        async function prepareOfflineSnapshot(owner, registryHash, isCurrent, { refresh }) {
            const current = () =>
                !ended &&
                scopedShell &&
                version === registryHash &&
                version === getOfflineMenuVersion() &&
                isCurrent();
            if (!version || !current()) {
                return null;
            }
            await getScope();
            return scope.run(owner, async () => {
                const previousVersion = await readOfflineMenuVersion();
                if (!refresh && !menuSave?.native && previousVersion === version) {
                    const { menus, payload } = await readOfflineMenuCache(debug, owner);
                    if (menus && (!publishedPayload || publishedPayload === payload)) {
                        return null;
                    }
                }
                if (!current()) {
                    return null;
                }
                return async (snapshot) => {
                    if (
                        !current() ||
                        snapshot?.owner !== `${owner.db}:${owner.uid}` ||
                        snapshot.debug !== debug ||
                        !Array.isArray(snapshot.menus?.root?.children)
                    ) {
                        return;
                    }
                    const pending = menuSave?.done;
                    const payload = JSON.stringify(snapshot.menus);
                    const done = (async () => {
                        await pending?.catch(() => null);
                        await scope.run(owner, () => {
                            if (current()) {
                                return writeMenus(owner, previousVersion, payload);
                            }
                        });
                    })();
                    menuSave = { native: false, done };
                    await done;
                };
            });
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
            prepareOfflineSnapshot,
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
