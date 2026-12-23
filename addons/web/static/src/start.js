import { onWillDestroy, onWillStart, Plugin, useApp, useEnv, whenReady } from "@odoo/owl";
import { hasTouch } from "@web/core/browser/feature_detection";
import { localization } from "@web/core/l10n/localization";
import { LocalizationPlugin } from "@web/core/l10n/localization_plugin";
import { LegacyServiceStarterPlugin } from "@web/core/legacy_service_starter";
import { ConnectionLostError, rpc } from "@web/core/network/rpc";
import { isRPCCacheDisabled, RPCCache, setRPCCache } from "@web/core/network/rpc_cache";
import {
    captureOnlineOwner,
    checkBoundOfflineOwner,
    fallbackTranslation,
    getActiveOwner,
    getBoundOfflineOwner,
    getOfflineBootEpoch,
    getReadKey,
    hasOfflineChoiceOwner,
    invalidateBootReadiness,
    isOwnerActive,
    navigateAfterOfflineSignOut,
    registerLocalOwnerEnd,
    renderOfflineBootFallback,
    retryOfflineLogout,
    runOfflineBootChecks,
} from "@web/core/offline/offline_scope";
import { services } from "@web/core/services";
import { user } from "@web/core/user";
import { patch } from "@web/core/utils/patch";
import { mountComponent } from "@web/env";
import { session } from "@web/session";
import { Many2XAutocomplete } from "@web/views/fields/relational_utils";
import { _t } from "./core/l10n/translation";

let currentMount;
let hiddenPage;

function fenceAutocompleteMemo(app, isCurrent) {
    return patch(Many2XAutocomplete.prototype, {
        setup() {
            super.setup();
            if (useApp() !== app) {
                return;
            }
            const search = this.memoizedSearch.bind(this);
            this.memoizedSearch = async (name) => {
                if (!isCurrent()) {
                    return [];
                }
                const previous = this.previousSearch?.records;
                const captured = getBoundOfflineOwner();
                const records = await search(name);
                if (records.length && records === previous && isCurrent()) {
                    const active = await (captured ? checkBoundOfflineOwner(captured) : getActiveOwner());
                    if (!active) {
                        return [];
                    }
                }
                return isCurrent() ? records : [];
            };
        },
    });
}

function renderOwnerEndRecovery(reason) {
    const main = document.createElement("main");
    main.className = "container d-flex flex-column align-items-start gap-3 py-4 text-break";
    const heading = document.createElement("h1");
    heading.className = "h4 mb-0";
    heading.textContent = fallbackTranslation(null, _t("Odoo is locked in this tab."));
    const recovery = document.createElement("button");
    recovery.type = "button";
    recovery.className = "btn btn-primary btn-lg";
    recovery.setAttribute("data-available-offline", "");
    if (reason === "owner_changed") {
        recovery.textContent = fallbackTranslation(null, _t("Open Odoo"));
        recovery.addEventListener("click", () => window.location.assign("/odoo"));
    } else {
        recovery.textContent = fallbackTranslation(null, reason === "session_expired" ? _t("Sign in") : _t("Retry logout"));
        recovery.addEventListener("click", async () => {
            recovery.disabled = true;
            try {
                if ((await retryOfflineLogout()) === "owner_changed" && main.isConnected) {
                    renderOwnerEndRecovery("owner_changed");
                }
            } finally {
                recovery.disabled = false;
            }
        });
    }
    main.append(heading, recovery);
    document.body.replaceChildren(main);
}

export async function mountWebClient(Webclient, epoch = getOfflineBootEpoch()) {
    const mount = (currentMount = {});
    const config = { name: "Odoo Web Client" };
    let app;
    let mounted;
    let cache;
    let ended = false;
    let pendingEndChecks = 0;
    const ownerEnd = Promise.withResolvers();
    function resumeDisplay() {
        if (hiddenPage?.mount === mount) {
            const { style, display, priority } = hiddenPage;
            style.setProperty("display", display, priority);
            hiddenPage = undefined;
        }
    }
    function hideUntilEndCheck(check) {
        if (currentMount !== mount) {
            return;
        }
        if (!pendingEndChecks++) {
            if (!hiddenPage) {
                const { style } = document.documentElement;
                hiddenPage = {
                    style,
                    display: style.getPropertyValue("display"),
                    priority: style.getPropertyPriority("display"),
                };
                style.setProperty("display", "none", "important");
            }
            hiddenPage.mount = mount;
        }
        const finish = () => {
            if (!--pendingEndChecks) {
                resumeDisplay();
            }
        };
        void check.then(finish, finish);
    }
    function destroyClient() {
        const instance = app ?? mounted?.app;
        if (instance && !instance.destroyed) {
            instance.destroy();
        }
        if (mounted && odoo.__WOWL_DEBUG__?.root === mounted.root) {
            delete odoo.__WOWL_DEBUG__;
        }
    }
    const unregister = registerLocalOwnerEnd((reason) => {
        ended = true;
        ownerEnd.resolve(false);
        cache?.retire();
        if (currentMount === mount) {
            setRPCCache(null);
            odoo.isReady = false;
        }
        const isCurrent = () => currentMount === mount;
        const needsRecovery = isCurrent() && ["owner_changed", "logout_pending", "session_expired"].includes(reason);
        const signInMessage = needsRecovery &&
            fallbackTranslation(null, _t("Sign in again to send your changes"));
        destroyClient();
        resumeDisplay();
        if (needsRecovery && isCurrent()) {
            void navigateAfterOfflineSignOut(signInMessage, isCurrent);
            if (document.body) {
                renderOwnerEndRecovery(reason);
            } else {
                void whenReady().then(() => isCurrent() && renderOwnerEndRecovery(reason));
            }
        }
    }, { onCheck: hideUntilEndCheck });
    class OwnerFencedWebClient extends Webclient {
        setup() {
            app = useApp();
            onWillDestroy(fenceAutocompleteMemo(app, () => !ended && !app.destroyed && currentMount === mount));
            super.setup();
        }
    }
    const Client = window.isSecureContext && hasOfflineChoiceOwner() ? OwnerFencedWebClient : Webclient;
    if (epoch === null) {
        if (!ended && window.isSecureContext && session.browser_cache_secret && !isRPCCacheDisabled()) {
            cache = new RPCCache("rpc", session.registry_hash, session.browser_cache_secret);
            setRPCCache(cache);
        }
        try {
            await whenReady();
            if (!ended) {
                mounted = await mountComponent(Client, document.body, config);
            }
        } catch (error) {
            unregister();
            if (!ended) {
                throw error;
            }
        }
        if (ended) {
            destroyClient();
            return null;
        }
        return mounted;
    }

    odoo.loadMenusPromise?.catch(() => null);
    odoo.loadMenusPromise = null;
    await whenReady();

    let bootInputs;
    const useTranslations = (inputs) => (bootInputs = inputs);
    const routeChecks = [];
    const deferRouteCheck = (check) => routeChecks.push(check);
    async function readRouteRpc(url, params, settings) {
        if (!settings?.cache || !cache || ended || currentMount !== mount) {
            throw new ConnectionLostError(url);
        }
        return rpc(url, params, settings);
    }
    async function mountMarkedClient() {
        if (!ended && window.isSecureContext && !isRPCCacheDisabled()) {
            const readKey = await getReadKey();
            if (ended || currentMount !== mount) {
                return null;
            }
            if (readKey) {
                cache = RPCCache.forOfflineBoot("rpc", session.registry_hash, readKey);
                setRPCCache(cache, { diskOnly: true });
            }
            if (
                (await runOfflineBootChecks({
                    useTranslations, deferRouteCheck, readRouteRpc: cache ? readRouteRpc : undefined,
                })) &&
                bootInputs && cache && !ended && currentMount === mount
            ) {
                const { translations } = bootInputs;
                class OfflineLocalization extends LocalizationPlugin {
                    static id = LocalizationPlugin.id;
                    localizationDB = { read: async () => translations };

                    setup() {
                        app = useApp();
                        super.setup();
                    }

                    async fetchTranslations() {
                        return translations;
                    }
                }

                const route = Promise.withResolvers();
                let loadingRoute;
                let booting = true;
                class OfflineWebClient extends Client {
                    loadRouterState() {
                        if (!booting) {
                            return super.loadRouterState();
                        }
                        return (loadingRoute ??= Promise.resolve()
                            .then(() => super.loadRouterState())
                            .then(
                                () => route.resolve(true),
                                () => route.resolve(false)
                            ));
                    }
                }

                class OfflineRouteChecks extends Plugin {
                    static id = "OfflineRouteChecks";
                    static sequence = LegacyServiceStarterPlugin.sequence + 1;

                    setup() {
                        const env = useEnv();
                        const isCurrent = () => !ended && currentMount === mount;
                        onWillStart(async () => {
                            for (const check of routeChecks) {
                                if (!isCurrent() || !(await check(env, isCurrent)) || !isCurrent()) {
                                    throw new ConnectionLostError(window.location.pathname);
                                }
                            }
                        });
                    }
                }

                const plugins = services.items().map((plugin) =>
                    plugin.id === LocalizationPlugin.id ? OfflineLocalization : plugin
                );
                if (routeChecks.length) {
                    plugins.push(OfflineRouteChecks);
                }
                mounted = await mountComponent(OfflineWebClient, document.body, { ...config, plugins });
                if (
                    (await Promise.race([route.promise, ownerEnd.promise])) &&
                    (await isOwnerActive(epoch)) && !ended && currentMount === mount
                ) {
                    setRPCCache(cache);
                    booting = false;
                    return mounted;
                }
            }
        }
    }
    const result = await mountMarkedClient().catch(() => null);
    if (result) {
        return result;
    }
    unregister();
    if (!ended && bootInputs) {
        await invalidateBootReadiness(bootInputs.scope, bootInputs.generation);
    }
    cache?.retire();
    destroyClient();
    if (!ended && currentMount === mount) {
        setRPCCache(null);
        await renderOfflineBootFallback();
    }
    return null;
}

/**
 * Function to start a webclient.
 * It is used both in community and enterprise in main.js.
 * It's meant to be webclient flexible so we can have a subclass of
 * webclient in enterprise with added features.
 *
 * @param {import("@odoo/owl").ComponentConstructor} Webclient
 */
export async function startWebClient(Webclient) {
    // Chrome iOS wraps text in <chrome_annotation> nodes that break Owl rendering.
    const chromeMetaTag = document.createElement("meta");
    chromeMetaTag.setAttribute("name", "chrome");
    chromeMetaTag.setAttribute("content", "nointentdetection");
    document.head.appendChild(chromeMetaTag);

    odoo.info = {
        db: session.db,
        server_version: session.server_version,
        server_version_info: session.server_version_info,
        isEnterprise: session.server_version_info.slice(-1)[0] === "e",
    };
    odoo.isReady = false;

    const epoch = getOfflineBootEpoch();
    const offlineBoot = epoch !== null;
    if (!offlineBoot) {
        void captureOnlineOwner();
    }
    if (!(await mountWebClient(Webclient, epoch))) {
        return;
    }

    if (!window.isSecureContext) {
        console.error(
            _t(
                "You are currently using a non-secure context. As a result, some Odoo features may be unavailable or function improperly. For more information, please visit: https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts"
            )
        );
    }

    const classList = document.body.classList;
    if (localization.direction === "rtl") {
        classList.add("o_rtl");
    }
    if (user.userId === 1) {
        classList.add("o_is_superuser");
    }
    if (odoo.debug) {
        classList.add("o_debug");
    }
    if (hasTouch()) {
        classList.add("o_touch_device");
    }
    // delete odoo.debug; // FIXME: some legacy code rely on this
    odoo.isReady = true;
}
