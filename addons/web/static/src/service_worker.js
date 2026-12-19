// @odoo-module ignore

/* eslint-disable no-restricted-globals */
/* global importScripts */
importScripts("/web/static/src/core/offline/offline_journal.js");

const journal = self.odooOfflineJournal;
const homepageURL = new URL(self.registration.scope).pathname.replace(/\/$/, "");
const cacheForScope = (scope) => (scope === "/odoo" ? "odoo-sw-cache" : `odoo-sw-cache:${scope}`);
const cacheName = cacheForScope(homepageURL);
const offLineURL = "/odoo/offline";
const cachePrefix = `${self.location.origin}/.odoo-offline-worker/v1/`;
const candidates = new Map();
const offlineClients = new Set();

self.addEventListener("install", (event) => {
    event.waitUntil(
        Promise.all([
            fetch(homepageURL).catch(() => null),
            caches.open(cacheName).then((cache) => cache.add(offLineURL)),
        ])
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(caches.open(cacheName).then((cache) => cache.delete(homepageURL)));
});

const sessionAssignment = /odoo\.__session_info__ = (\{[^\r\n]*\});(?=\s*const \{ user_context \})/;
const eagerMenus = "odoo.loadMenusPromise = odoo.reloadMenus();";
const htmlStart = /^(\s*<!doctype html>\s*<html)(?=[\s>])/i;
const cacheKey = (epoch, kind, value = "") =>
    `${cachePrefix}${epoch}/${kind}/${encodeURIComponent(value)}`;
const getCached = (key) => caches.match(key, { cacheName });
const jsonResponse = (value) => new Response(JSON.stringify(value));
const isInsideScope = ({ origin, pathname }) =>
    origin === self.location.origin &&
    (pathname === homepageURL || pathname.startsWith(`${homepageURL}/`));
const isDebugAssets = (url) => url.searchParams.get("debug")?.includes("assets");
const matchesDatabase = (url, db) => url.searchParams.getAll("db").every((value) => value === db);
const isStaticAsset = ({ origin, pathname }) =>
    origin === self.location.origin &&
    !/%|\\/.test(pathname) &&
    /^\/(?:[\w]+\/static\/|web\/assets\/)[^/]/.test(pathname);

async function readShell(response, owner) {
    const url = new URL(response.url);
    if (
        !isInsideScope(url) ||
        isDebugAssets(url) ||
        !response.ok ||
        !response.headers.get("content-type")?.startsWith("text/html")
    ) {
        return null;
    }
    const html = await response.text();
    const match = sessionAssignment.exec(html);
    if (!match || !htmlStart.test(html) || !html.includes(eagerMenus)) {
        return null;
    }
    const session = JSON.parse(match[1]);
    if (!session?.is_internal_user || !matchesDatabase(url, session.db)) {
        return null;
    }
    delete session.browser_cache_secret;
    const safeSession = JSON.stringify(session).replaceAll("<", "\\u003c");
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.delete("content-length");
    const { db, uid } = session;
    return {
        db,
        uid,
        priorEpoch: owner?.db === db && owner.uid === uid ? owner.epoch : null,
        html: html.replace(sessionAssignment, () => `odoo.__session_info__ = ${safeSession};`),
        headers: [...headers],
        url: url.href,
    };
}

async function offlineNavigation(event, url) {
    const owner = await journal.getActiveOwner();
    if (
        !owner ||
        !event.resultingClientId ||
        !isInsideScope(url) ||
        isDebugAssets(url) ||
        url.pathname === offLineURL ||
        !matchesDatabase(url, owner.db) ||
        !(await journal.isBootReady(homepageURL, owner.epoch))
    ) {
        return null;
    }
    const { epoch } = owner;
    const manifest = await getCached(cacheKey(epoch, "boot"));
    if (!manifest) {
        return null;
    }
    const { html, headers, resources } = await manifest.json();
    const complete = await Promise.all(
        resources.map((resource) => getCached(cacheKey(epoch, "asset", resource)))
    );
    if (complete.some((response) => !response)) {
        return null;
    }
    const cache = await caches.open(cacheName);
    const binding = cacheKey(epoch, "client", event.resultingClientId);
    await cache.put(binding, jsonResponse({ resources }));
    if (!(await journal.isBootReady(homepageURL, epoch))) {
        await cache.delete(binding);
        return null;
    }
    offlineClients.add(event.resultingClientId);
    return new Response(html, { headers });
}

async function readOfflineAsset(clientId, url) {
    const owner = await journal.getActiveOwner();
    if (!owner) {
        return null;
    }
    const binding = await getCached(cacheKey(owner.epoch, "client", clientId));
    const resources = (await binding?.json())?.resources;
    if (!resources?.includes(url)) {
        return null;
    }
    const response = await getCached(cacheKey(owner.epoch, "asset", url));
    return (await journal.getActiveOwner())?.epoch === owner.epoch ? response : null;
}

const fetchErrorMessages = [
    "Failed to fetch", // Chromium
    "Load failed", // WebKit
    "NetworkError when attempting to fetch resource.", // Firefox
];

async function displayOfflinePage(event, url, requestError) {
    if (
        event.request.method === "GET" &&
        requestError instanceof TypeError &&
        fetchErrorMessages.includes(requestError.message)
    ) {
        const shell = await offlineNavigation(event, url).catch(() => null);
        const response = shell || (await getCached(offLineURL).catch(() => null));
        if (response) {
            return response;
        }
    }
    throw requestError;
}

async function boundEpoch(clientId, ownerPromise = journal.getActiveOwner()) {
    const owner = await ownerPromise;
    if (owner && clientId && (await getCached(cacheKey(owner.epoch, "client", clientId)))) {
        return owner.epoch;
    }
    return null;
}

async function navigationEpoch(event, url, ownerPromise) {
    const owner = await ownerPromise;
    if (!owner || !isInsideScope(url) || !matchesDatabase(url, owner.db)) {
        return null;
    }
    const clientId = event.replacesClientId || event.clientId;
    if (clientId) {
        return boundEpoch(clientId, ownerPromise);
    }
    return event.request.mode === "navigate" ? owner.epoch : null;
}

function losesSession(response, target, url) {
    if (
        response.redirected &&
        target?.origin === self.location.origin &&
        target.pathname === "/web/login"
    ) {
        return true;
    }
    // Navigation redirects hide Location. Without an explicit redirect, the web client
    // only redirects when it cannot continue the internal session for this database.
    return (
        response.type === "opaqueredirect" &&
        isInsideScope(url) &&
        url.pathname !== offLineURL &&
        !url.searchParams.has("redirect")
    );
}

async function saveCandidate(candidate, clientId, epoch) {
    if ((await journal.getActiveOwner())?.epoch !== epoch) {
        return;
    }
    const cache = await caches.open(cacheName);
    await cache.put(cacheKey(epoch, "candidate"), jsonResponse({ candidate, clientId }));
    if ((await journal.getActiveOwner())?.epoch !== epoch) {
        await clearEpoch(epoch);
    }
}

function captureNavigation(event, url, network) {
    const { replacesClientId, resultingClientId } = event;
    const owner = journal.getActiveOwner();
    const previousEpoch = navigationEpoch(event, url, owner).catch(() => null);
    candidates.delete(replacesClientId);
    offlineClients.delete(replacesClientId);
    const candidate = network
        .then(async (response) => {
            const target = response.url && new URL(response.url);
            if (losesSession(response, target, url)) {
                await endEpoch(await previousEpoch);
                return null;
            }
            if (!resultingClientId || isDebugAssets(url) || !isInsideScope(url) || !target) {
                return null;
            }
            const clone = response.clone();
            const shell = await readShell(clone, await owner);
            if (shell?.priorEpoch) {
                await saveCandidate(shell, resultingClientId, shell.priorEpoch).catch(() => null);
            }
            return shell;
        })
        .catch(() => null);
    if (resultingClientId) {
        candidates.set(resultingClientId, candidate);
    }
    event.waitUntil(candidate);
}

const serveShareTarget = (event) => {
    // Redirect so the user can refresh the page without resending data.
    event.respondWith(Response.redirect("/odoo?share_target=trigger"));
    event.waitUntil(
        (async () => {
            // The page sends this message to tell the service worker it's ready to receive the file.
            await waitingMessage("odoo_share_target");
            const client = await self.clients.get(event.resultingClientId || event.clientId);
            const data = await event.request.formData();
            client.postMessage({
                shared_files: data.getAll("externalMedia") || [],
                action: "odoo_share_target_ack",
            });
        })()
    );
};

self.addEventListener("fetch", (event) => {
    if (
        event.request.method === "POST" &&
        new URL(event.request.url).searchParams.has("share_target")
    ) {
        return serveShareTarget(event);
    }
    const url = new URL(event.request.url);
    if (
        event.request.method === "POST" &&
        url.origin === self.location.origin &&
        url.pathname === "/web/session/logout"
    ) {
        const epoch = boundEpoch(event.clientId).catch(() => null);
        const network = fetch(event.request);
        event.waitUntil(
            network
                .then(async (response) => {
                    if (response.ok || response.redirected || response.type === "opaqueredirect") {
                        await endEpoch(await epoch);
                    }
                })
                .catch(() => null)
        );
        event.respondWith(network);
    } else if (
        (event.request.mode === "navigate" && event.request.destination === "document") ||
        event.request.headers.get("accept")?.includes("text/html")
    ) {
        const network = fetch(event.request);
        if (event.request.method === "GET") {
            captureNavigation(event, url, network);
        }
        event.respondWith(network.catch((error) => displayOfflinePage(event, url, error)));
    } else if (event.request.method === "GET" && event.clientId && isStaticAsset(url)) {
        const read = () => readOfflineAsset(event.clientId, url.href).catch(() => null);
        if (offlineClients.has(event.clientId)) {
            event.respondWith(read().then((response) => response || fetch(event.request)));
        } else {
            event.respondWith(
                fetch(event.request).catch(async (error) => {
                    const response = await read();
                    if (response) {
                        return response;
                    }
                    throw error;
                })
            );
        }
    }
});

/**
 * Resolvers of the pending `waitingMessage` calls, keyed by the id of the
 * client the message is expected from (`false` for any client), then by
 * awaited message.
 *
 * @type {Map<string|false, Map<string, Function[]>>}
 */
const nextMessageMap = new Map();

/**
 * Drop the resolvers waiting for `message` from `clientId`, and the client
 * entry itself once it has no awaited message left.
 *
 * @param {string|false} clientId
 * @param {string} message
 * @param {Function} [resolver] if given, only that resolver is dropped
 */
const forgetMessage = (clientId, message, resolver) => {
    const messageMap = nextMessageMap.get(clientId);
    if (!messageMap) {
        return;
    }
    const resolvers = resolver ? (messageMap.get(message) || []).filter((r) => r !== resolver) : [];
    if (resolvers.length) {
        messageMap.set(message, resolvers);
    } else {
        messageMap.delete(message);
    }
    if (!messageMap.size) {
        nextMessageMap.delete(clientId);
    }
};

/**
 * Wait for a client to post `message` to this service worker.
 *
 * @param {string} message
 * @param {string|false} [clientId] id of the client the message is expected
 *  from, `false` to resolve on the message from any client.
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal] stop waiting when aborted: the
 *  returned promise rejects with the abort reason and the resolver is dropped.
 *  Pass one whenever the message may never come (e.g. the client is closed
 *  before answering), otherwise its resolver is kept for the whole lifetime of
 *  the service worker.
 * @return {Promise<void>}
 */
const waitingMessage = async (message, clientId = false, { signal } = {}) => {
    if (typeof message !== "string") {
        throw new Error("message must be a string");
    }
    if (signal?.aborted) {
        throw signal.reason;
    }
    return new Promise((resolve, reject) => {
        function settle() {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }
        function onAbort() {
            forgetMessage(clientId, message, settle);
            reject(signal.reason);
        }
        if (!nextMessageMap.has(clientId)) {
            nextMessageMap.set(clientId, new Map());
        }
        if (!nextMessageMap.get(clientId).has(message)) {
            nextMessageMap.get(clientId).set(message, []);
        }
        nextMessageMap.get(clientId).get(message).push(settle);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
};

function assetURL(value, base) {
    if (typeof value !== "string" || value.length > 4096) {
        return null;
    }
    try {
        const url = new URL(value, base);
        url.hash = "";
        return isStaticAsset(url) && !url.username && !url.password ? url.href : null;
    } catch {
        return null;
    }
}

function bootResources(shell, urls) {
    const required = Array.from(
        shell.html.matchAll(
            /<(?:script\b|link\b(?=[^>]*\brel=["']stylesheet["']))[^>]*\b(?:src|href)=["']([^"']+)["']/gi
        ),
        (match) => assetURL(match[1].replaceAll("&amp;", "&"), shell.url)
    );
    if (!required.length || required.includes(null)) {
        return null;
    }
    const resources = [
        ...new Set([...required, ...urls.map((url) => assetURL(url, shell.url)).filter(Boolean)]),
    ];
    return resources.length <= 512 ? resources.sort() : null;
}

async function cacheAsset(cache, epoch, url) {
    const key = cacheKey(epoch, "asset", url);
    if (await cache.match(key)) {
        return true;
    }
    const response = await fetch(url, { redirect: "error" });
    const mime = response.headers.get("content-type") || "";
    if (
        !response.ok ||
        response.url !== url ||
        !/^(?:image\/|font\/|text\/(?:css|javascript)(?:;|$)|application\/(?:javascript(?:;|$)|(?:x-)?font[-/]))/i.test(
            mime
        )
    ) {
        return false;
    }
    await cache.put(key, response);
    return true;
}

async function precacheShell(cache, epoch, shell, resources) {
    for (let i = 0; i < resources.length; i += 16) {
        const batch = await Promise.all(
            resources
                .slice(i, i + 16)
                .map((url) => cacheAsset(cache, epoch, url).catch(() => false))
        );
        if (batch.includes(false)) {
            return false;
        }
    }
    const present = await Promise.all(
        resources.map((url) => cache.match(cacheKey(epoch, "asset", url)))
    );
    if (present.includes(undefined) || (await journal.getActiveOwner())?.epoch !== epoch) {
        return false;
    }
    const html = shell.html
        .replace(htmlStart, `$1 data-odoo-offline-epoch="${epoch}"`)
        .replace(eagerMenus, "odoo.loadMenusPromise = null;");
    await cache.put(
        cacheKey(epoch, "boot"),
        jsonResponse({ html, headers: shell.headers, resources })
    );
    return true;
}

async function clearEpoch(epoch) {
    if ((await journal.getActiveOwner())?.epoch === epoch) {
        return;
    }
    const prefix = `${cachePrefix}${epoch}/`;
    await Promise.all(
        ["/odoo", "/scoped_app/crm"].map(async (scope) => {
            const name = cacheForScope(scope);
            if (await caches.has(name)) {
                const cache = await caches.open(name);
                const keys = await cache.keys();
                await Promise.all(
                    keys
                        .filter((request) => request.url.startsWith(prefix))
                        .map((request) => cache.delete(request))
                );
            }
        })
    );
}

async function endEpoch(epoch) {
    if (!epoch) {
        return;
    }
    if (await journal.endOwner(epoch)) {
        const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of clients) {
            client.postMessage({ type: "offline_owner_ended", epoch });
        }
    }
    await clearEpoch(epoch);
}

function isOfflineMessage({ source, data }) {
    return (
        source?.type === "window" &&
        new URL(source.url).origin === self.location.origin &&
        typeof data?.epoch === "string" &&
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(data.epoch) &&
        ["offline_owner", "offline_session", "offline_precache", "offline_owner_ended"].includes(
            data.type
        )
    );
}

async function bindShell(source, owner) {
    const cache = await caches.open(cacheName);
    const { epoch, db, uid } = owner;
    const stored = await cache.match(cacheKey(epoch, "candidate"));
    const saved = await stored?.json();
    const candidate =
        (await candidates.get(source.id)) ||
        (saved?.clientId === source.id ? saved.candidate : null);
    if (
        !candidate ||
        candidate.db !== db ||
        candidate.uid !== uid ||
        (candidate.priorEpoch && candidate.priorEpoch !== epoch)
    ) {
        return null;
    }
    if (!candidate.priorEpoch) {
        candidate.priorEpoch = epoch;
        await saveCandidate(candidate, source.id, epoch);
    }
    const key = cacheKey(epoch, "client", source.id);
    if (!(await cache.match(key))) {
        await cache.put(key, jsonResponse({ resources: null }));
    }
    return { cache, candidate };
}

async function handleOfflineMessage(event) {
    if (!isOfflineMessage(event)) {
        return;
    }
    const { source, data, ports } = event;
    const { type, epoch, state } = data;
    if (type === "offline_owner_ended" || (type === "offline_owner" && state === "ended")) {
        await clearEpoch(epoch);
        return;
    }
    const url = new URL(source.url);
    const owner = await journal.getActiveOwner();
    if (!isInsideScope(url) || owner?.epoch !== epoch || !matchesDatabase(url, owner.db)) {
        return;
    }
    const binding = await bindShell(source, owner).catch(() => null);
    const urls = data.urls;
    const resources =
        type === "offline_precache" && binding && Array.isArray(urls) && urls.length <= 1024
            ? bootResources(binding.candidate, urls)
            : null;
    const ready = Boolean(
        resources &&
            (await precacheShell(binding.cache, epoch, binding.candidate, resources).catch(
                () => false
            ))
    );
    if ((await journal.getActiveOwner())?.epoch !== epoch) {
        if (binding) {
            await clearEpoch(epoch);
        }
        return;
    }
    if (type === "offline_precache") {
        if (ready) {
            candidates.delete(source.id);
        }
        (ports[0] || source).postMessage({
            type: "offline_precache_ack",
            scope: homepageURL,
            epoch,
            requestId: data.requestId,
            resources: ready ? resources : [],
            ready,
        });
    }
}

self.addEventListener("message", (event) => {
    if (typeof event.data !== "string") {
        event.waitUntil(handleOfflineMessage(event).catch(() => null));
        return;
    }
    // `source` is null for a message that does not come from a client.
    const clientId = event.source?.id;
    const messageNotifiers = [
        ...(nextMessageMap.get(false)?.get(event.data) || []),
        ...(nextMessageMap.get(clientId)?.get(event.data) || []),
    ];
    if (messageNotifiers.length) {
        for (const messageNotified of messageNotifiers) {
            messageNotified();
        }
        forgetMessage(false, event.data);
        forgetMessage(clientId, event.data);
    }
    if (event.data === "user_logout" && event.source?.type === "window") {
        event.waitUntil(
            boundEpoch(clientId)
                .then(endEpoch)
                .catch(() => null)
        );
    }
});
