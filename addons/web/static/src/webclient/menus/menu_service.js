import { computed, onWillDestroy, signal, t, usePlugin } from "@odoo/owl";
import { DebugModePlugin } from "@web/core/debug_mode_plugin";
import {
    cancelOnlineOwnerBinding,
    captureOfflineMenuScope,
    getBoundOfflineOwner,
    getOfflineBootEpoch,
    getOfflineBootGeneration,
    getOfflineMenuVersion,
    getOfflineWorkerScope,
    invalidateBootReadiness,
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
        return typeof db === "string" && db && Number.isSafeInteger(uid) && uid > 0 ? { db, uid } : null;
    } catch {
        return null;
    }
}

function readMenuReplyOwner(response) {
    const header = response?.ok && response.type !== "cors" && response.headers.get("X-Odoo-Menu-Owner");
    return parseMenuReplyOwner(header);
}

export const menuService = {
    dependencies: ["action"],
    async start(env, { action }) {
        const shellOwner = shellIdentity();

        function readTimingOwner(cutoff) {
            // Updating only CRM leaves the old bootstrap template in the database.
            const resource = `${window.location.origin}${loadMenusUrl}`;
            let entry;
            for (const candidate of window.performance.getEntriesByType("resource")) {
                const { name } = candidate;
                if (name === resource || name.startsWith(`${resource}?`) || name.startsWith(`${resource}#`)) {
                    if (entry) {
                        return null;
                    }
                    entry = candidate;
                }
            }
            if (!entry || entry.startTime > cutoff) {
                return null;
            }
            return parseMenuReplyOwner(entry.serverTiming?.find(({ name }) => name === "menu-owner")?.description);
        }

        function checkReplyOwner(replyOwner) {
            if (replyOwner && !sameIdentity(shellOwner, replyOwner)) {
                throw new Error("Menu reply belongs to a different owner");
            }
        }

        /**
         * @param {boolean} [reload=false]
         */
        async function fetchMenus(reload) {
            const eager = !reload && odoo.loadMenusPromise;
            if (eager) {
                const timingCutoff = eager.response ? undefined : window.performance.now();
                const [menus, response] = await Promise.all([eager, eager.response]);
                const replyOwner = menus && timingCutoff !== undefined
                    ? readTimingOwner(timingCutoff)
                    : readMenuReplyOwner(response);
                checkReplyOwner(replyOwner);
                return { menus, replyOwner, timingCutoff };
            }
            const response = await fetch(loadMenusUrl, { cache: "no-store" });
            if (!response.ok) {
                throw new Error("Error while fetching menus");
            }
            const menus = await response.json();
            const replyOwner = readMenuReplyOwner(response);
            checkReplyOwner(replyOwner);
            return { menus, replyOwner };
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
        const version = getOfflineMenuVersion();
        const loadMenusUrl = `/web/webclient/load_menus`;
        let scopeTask;
        let scope;
        let active;
        let ended = false;
        let pending;
        let publishedPayload;
        let releaseScope;
        let idleCallback;
        let bindingStarted = false;

        function withholdMenus() {
            if (ended) {
                return;
            }
            ended = true;
            pending = undefined;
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
            pending = undefined;
            menusData.set({});
            currentAppId.set(null);
            readyListener.abort();
            if (idleCallback !== undefined) {
                window.cancelIdleCallback(idleCallback);
            }
            if (!bindingStarted) {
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

        const cacheVersion = version ? readOfflineMenuVersion().catch(() => undefined) : undefined;
        const saved = (async () => {
            const matchingVersion = version && (await cacheVersion) === version;
            if (!version || ended) {
                return null;
            }
            if (matchingVersion) {
                await getScope();
            }
            return matchingVersion && active
                ? scope.run(active, () => readOfflineMenuCache(debug, active))
                : null;
        })().catch(() => null);

        async function capturePublishedOwner() {
            if (!scope && getBoundOfflineOwner() && !ended) {
                await getScope();
            }
            return active;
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

        async function saveMenus(captured, afterMount = false) {
            const entry = pending;
            if (!entry || ended || !version) {
                return;
            }
            const cache = await saved;
            const previousVersion = await cacheVersion;
            if (ended || pending !== entry) {
                return;
            }
            const replyOwner = entry.timingCutoff === undefined
                ? entry.replyOwner
                : readTimingOwner(entry.timingCutoff);
            if (!replyOwner && !afterMount) {
                return;
            }
            pending = undefined;
            if (!replyOwner || (cache?.menus && cache.payload === entry.payload)) {
                return;
            }
            await scope.run(captured, () => {
                if (!ended && sameIdentity(captured, replyOwner)) {
                    const menuDB = new OfflineMenuDB(version, {
                        previousVersion,
                        epoch: captured.epoch,
                    });
                    return menuDB.write(table, serializeOfflineMenuKey(debug, captured), entry.payload);
                }
            });
        }

        function onWebClientReady() {
            const bind = async () => {
                if (ended) {
                    return;
                }
                bindingStarted = true;
                releaseScope ??= retainOfflineMenuScope();
                const bound = await registerOnlineOwner();
                if (!ended && bound && (!active || active.epoch === bound.epoch)) {
                    await getScope();
                    if (!ended && (!active || active.epoch === bound.epoch)) {
                        active = bound;
                        await saveMenus(bound, true);
                    } else if (!ended) {
                        withholdMenus();
                    }
                } else if (active) {
                    withholdMenus();
                }
            };
            if (window.requestIdleCallback) {
                idleCallback = window.requestIdleCallback(() => void bind().catch(() => null));
            } else {
                void bind().catch(() => null);
            }
        }

        function publishNetwork({ menus, replyOwner, timingCutoff }, notify, captured) {
            const payload = menus && JSON.stringify(menus);
            return publish(() => {
                if (payload && timingCutoff !== undefined && !replyOwner) {
                    checkReplyOwner(readTimingOwner(timingCutoff));
                }
                if (payload && (replyOwner || timingCutoff !== undefined)) {
                    pending = { payload, replyOwner, timingCutoff };
                }
                if (payload && payload !== publishedPayload) {
                    menusData.set(menus);
                    publishedPayload = payload;
                    if (notify) {
                        env.bus.trigger("MENUS:APP-CHANGED");
                    }
                }
            }, captured);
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
        } else if (!ended) {
            env.bus.addEventListener("WEB_CLIENT_READY", onWebClientReady, {
                once: true,
                signal: readyListener.signal,
            });
            const network = fetchMenus().catch((error) => ({ error }));
            const first = await Promise.race([
                saved.then((cache) => cache?.menus ? { cache } : network),
                network.then((result) => result.error ? saved.then((cache) => cache?.menus ? { cache } : result) : result),
            ]);
            if (first.cache) {
                const captured = active;
                await publishSaved(first.cache, captured);
                void network.then(async (reply) => {
                    if (reply.menus && !ended) {
                        await publishNetwork(reply, true, captured);
                        await saveMenus(captured);
                    }
                }).catch(() => null);
            } else if (!ended) {
                if (first.error) {
                    throw first.error;
                }
                const captured = await capturePublishedOwner();
                await publishNetwork(first, false, captured);
                if (captured) {
                    void saveMenus(captured).catch(() => null);
                }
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
                if (ended || (active && !(await scope.run(active, () => true)))) {
                    withholdMenus();
                    return;
                }
                const { menus } = await fetchMenus(true);
                const published = await publish(() => {
                    menusData.set(menus);
                    publishedPayload = JSON.stringify(menus);
                }, await capturePublishedOwner());
                if (!published || ended) {
                    return;
                }
                env.bus.trigger("MENUS:APP-CHANGED");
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
