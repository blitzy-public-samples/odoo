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
const scopes = ["/odoo", "/scoped_app/crm"];
const candidates = new Map();
const sessions = new Map();
const offlineClients = new Set();
const onlineClients = new Set();
const reapableClients = new Set();
let inventoryTask;
let inventoryReady = false;
const documentParameter = "__odoo_offline_document";
const neutralPath = `${homepageURL}/.offline-continuation`;
const neutralPrefix = `${cachePrefix}neutral/`;
const clientPrefix = `${cachePrefix}client/`;
const clientKey = (id) => `${clientPrefix}${encodeURIComponent(id)}`;
const sessionExpired = "odoo.http.session.SessionExpiredException";

self.addEventListener("install", (event) => {
    const fallback = (async () => {
        const response = await fetch(offLineURL, { redirect: "error" });
        if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) {
            throw new Error("Offline page unavailable");
        }
        const cache = await caches.open(cacheName);
        await cache.put(new URL(offLineURL, self.location.origin), response);
    })();
    const warm = homepageURL === "/scoped_app/crm" && fetch(homepageURL, {
        cache: "no-store",
        redirect: "error",
    }).then((response) => response.body?.cancel()).catch(() => null);
    event.waitUntil(Promise.all([fallback, warm]));
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        (async () => {
            const cache = await caches.open(cacheName);
            await cache.delete(homepageURL);
            for (const key of await cache.keys()) {
                const legacy = key.url.startsWith(cachePrefix) &&
                    /^([-0-9a-f]+)\/(candidate|asset|client|boot)\/(.*)$/.exec(key.url.slice(cachePrefix.length));
                if (legacy) {
                    const [, epoch, kind, value] = legacy;
                    if (kind === "client") {
                        const binding = clientKey(decodeURIComponent(value));
                        if (!(await cache.match(binding))) {
                            await cache.put(binding, jsonResponse({ epoch }));
                        }
                    }
                    await cache.delete(key);
                }
            }
            await loadClientInventory();
            await self.clients.claim();
        })()
    );
});

const sessionAssignment = /odoo\.__session_info__ = (\{[^\r\n]*\});(?=\s*const \{ user_context \})/;
const eagerMenus = "odoo.loadMenusPromise = odoo.reloadMenus();";
const htmlStart = /^(\s*<!doctype html>\s*<html)(?=[\s>])/i;
const cacheKey = (epoch, kind, value = "") =>
    `${cachePrefix}${epoch}/${kind}/${encodeURIComponent(value)}`;
const generationKey = (epoch, generation, part = "") =>
    `${cacheKey(epoch, "generation", generation)}/${encodeURIComponent(part)}`;
const isId = (value) =>
    typeof value === "string" && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(value);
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
    const { db, uid, registry_hash: registryHash } = session;
    return {
        db,
        uid,
        registryHash,
        sessionInfo: session,
        priorEpoch: owner?.db === db && owner.uid === uid ? owner.epoch : null,
        html: writeSession(html, session),
        headers: [...decodedHeaders(response)],
        url: url.href,
    };
}

function writeSession(html, session) {
    const safeSession = JSON.stringify(session).replaceAll("<", "\\u003c");
    return html.replace(sessionAssignment, () => `odoo.__session_info__ = ${safeSession};`);
}

function decodedHeaders(response) {
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.delete("content-length");
    return headers;
}

async function readManifest(epoch, generation) {
    if (!isId(generation)) {
        return null;
    }
    const stored = await getCached(generationKey(epoch, generation));
    const value = await stored?.json().catch(() => null);
    if (value?.epoch !== epoch || value.generation !== generation || value.scope !== homepageURL ||
        typeof value.html !== "string" || !value.html.includes(`data-odoo-offline-epoch="${epoch}"`) ||
        !value.html.includes(`data-odoo-offline-generation="${generation}"`) ||
        !Array.isArray(value.headers) || !validResources(value.resources)) {
        return null;
    }
    try {
        return { ...value, headers: new Headers(value.headers) };
    } catch {
        return null;
    }
}

function validResources(resources) {
    return Array.isArray(resources) && resources.length > 0 && resources.length <= 512 &&
        resources.every((url, i) => assetURL(url, self.location.origin) === url && (!i || resources[i - 1] < url));
}

const deniedBinding = { offline: true, denied: true };
const hasOfflineBinding = (binding) => Boolean(binding?.generation || binding?.offline);
const precedingIds = ({ replacesClientId, clientId }) => [...new Set([replacesClientId, clientId].filter(Boolean))];
const replacementId = (event) => precedingIds(event).includes(event.resultingClientId) ? undefined : event.resultingClientId;

async function recordOfflineClient(cache, id, binding) {
    await cache.put(clientKey(id), jsonResponse(binding));
    onlineClients.delete(id);
    offlineClients.add(id);
}

async function offlineNavigation(event, url, cache, owner, previous) {
    const clientId = replacementId(event);
    if (!owner || isDebugAssets(url) || !matchesDatabase(url, owner.db) ||
        (previous && (previous.denied || previous.epoch !== owner.epoch))) {
        return null;
    }
    const { epoch } = owner;
    const ready = await journal.getBootReadiness(homepageURL, epoch);
    const generation = ready?.generation;
    if (!isId(generation)) {
        return null;
    }
    const manifest = await readManifest(epoch, generation);
    const resources = manifest?.resources;
    if (!manifest || manifest.db !== owner.db || manifest.uid !== owner.uid ||
        manifest.registryHash !== ready.registryHash || !sameResources(resources, ready.resources) ||
        !(await allResourcesPresent(cache, epoch, generation, resources))) {
        await journal.invalidateBootReadiness(homepageURL, epoch, generation);
        return null;
    }
    let html = manifest.html;
    if (clientId) {
        await recordOfflineClient(cache, clientId, { epoch, generation, resources });
    } else {
        html = await grantDocument(cache, url, manifest, precedingIds(event));
    }
    if ((await journal.getBootReadiness(homepageURL, epoch))?.generation !== generation) {
        return null;
    }
    return new Response(html, { headers: manifest.headers });
}

function sameResources(a, b) {
    return Array.isArray(b) && a.length === b.length && a.every((url, i) => url === b[i]);
}

async function allResourcesPresent(cache, epoch, generation, resources) {
    const entries = await Promise.all(resources.map((url) => cache.match(generationKey(epoch, generation, url))));
    return entries.every(Boolean);
}

function neutralImage() {
    return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', {
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" },
    });
}

async function readOfflineAsset(clientId, url, isImage) {
    const binding = await readClientBinding(clientId, homepageURL);
    if (!binding?.generation && !binding?.offline) {
        return null;
    }
    const { epoch, generation, resources } = binding;
    if ((await journal.getActiveOwner())?.epoch !== epoch || !isId(generation)) {
        return Response.error();
    }
    if (!resources?.includes(url)) {
        return isImage ? neutralImage() : null;
    }
    const response = await getCached(generationKey(epoch, generation, url));
    if (!response) {
        await journal.invalidateBootReadiness(homepageURL, epoch, generation);
    }
    if ((await journal.getActiveOwner())?.epoch !== epoch) {
        return Response.error();
    }
    return response ?? (isImage ? neutralImage() : null);
}

function markOnline(clientId) {
    onlineClients.add(clientId);
    if (onlineClients.size > 128) {
        onlineClients.delete(onlineClients.keys().next().value);
    }
}

function loadClientInventory() {
    inventoryTask ??= (async () => {
        const cache = await caches.open(cacheName);
        const keys = (await cache.keys()).filter(({ url }) => url.startsWith(clientPrefix));
        await Promise.all(keys.map(async (key) => {
            const binding = await (await cache.match(key))?.json().catch(() => null);
            if (binding?.generation || binding?.offline) {
                offlineClients.add(decodeURIComponent(key.url.slice(clientPrefix.length)));
            }
        }));
        inventoryReady = true;
    })().catch(() => { inventoryTask = null; });
    return inventoryTask;
}

const fetchErrorMessages = [
    "Failed to fetch", // Chromium
    "Load failed", // WebKit
    "NetworkError when attempting to fetch resource.", // Firefox
];

async function displayOfflinePage(event, url, requestError) {
    if (
        event.request.method === "GET" && event.request.mode === "navigate" &&
        requestError instanceof TypeError &&
        fetchErrorMessages.includes(requestError.message)
    ) {
        const response = await offlineDocument(event, url).catch(() => getCached(offLineURL).catch(() => null));
        if (response) {
            return response;
        }
    }
    throw requestError;
}

async function readClientBinding(id, scope) {
    if (id) {
        const stored = await caches.match(clientKey(id), { cacheName: cacheForScope(scope) });
        return stored?.json();
    }
}

async function priorBinding(event, expectedEpoch) {
    let matching;
    for (const id of precedingIds(event)) {
        for (const scope of scopes) {
            const binding = await readClientBinding(id, scope);
            if (binding && (binding.denied || binding.epoch !== expectedEpoch)) {
                return binding;
            }
            matching ||= binding;
        }
    }
    return matching;
}

async function navigationPredecessor(event, epoch) {
    let matching;
    for (const clientId of precedingIds(event)) {
        const binding = await priorBinding({ clientId }, epoch);
        if (binding?.denied || (binding && binding.epoch !== epoch)) {
            return binding;
        }
        if (binding) {
            matching = binding;
        } else {
            const client = await self.clients.get(clientId);
            if (!client || scopes.some((scope) => {
                const { pathname } = new URL(client.url);
                return pathname === scope || pathname.startsWith(`${scope}/`);
            })) {
                return deniedBinding;
            }
        }
    }
    return matching;
}

async function offlineDocument(event, url) {
    if (!isInsideScope(url) || url.pathname === offLineURL) {
        return getCached(offLineURL);
    }
    const owner = await journal.getActiveOwner();
    const previous = await navigationPredecessor(event, owner?.epoch).catch(() => deniedBinding);
    const cache = await caches.open(cacheName);
    const clientId = replacementId(event);
    await reapClients(cache, clientId).catch(() => null);
    const shell = await offlineNavigation(event, url, cache, owner, previous);
    if (shell) {
        return shell;
    }
    const fallback = await getCached(offLineURL);
    if (!previous || !fallback) {
        return fallback;
    }
    if (clientId) {
        await recordOfflineClient(cache, clientId, deniedBinding);
        return fallback;
    }
    return stampNeutralDocument(cache, fallback, url, precedingIds(event));
}

async function stampNeutralDocument(cache, fallback, url, previousIds) {
    const token = self.crypto.randomUUID();
    const marker = `<img hidden alt="" src="${neutralPath}?${documentParameter}=${token}">`;
    const html = (await fallback.text()).replace(/<body\b[^>]*>/i, (body) => body + marker);
    if (html.includes(marker)) {
        await saveDocumentGrant(cache, neutralPrefix, token, { url: url.href, previousIds });
    }
    return new Response(html, { headers: decodedHeaders(fallback) });
}

async function grantedClient(clientId, grant) {
    if (!grant || !clientId || grant.previousIds?.includes(clientId)) {
        return false;
    }
    const source = await self.clients.get(clientId);
    return source?.type === "window" && source.url.split("#")[0] === grant.url;
}

async function bindNeutralDocument(clientId, token) {
    if (!isId(token)) {
        return Response.error();
    }
    const cache = await caches.open(cacheName);
    const key = neutralPrefix + token;
    const grant = await (await cache.match(key))?.json();
    if (await grantedClient(clientId, grant)) {
        await recordOfflineClient(cache, clientId, deniedBinding);
        await cache.delete(key);
    }
    return neutralImage();
}

async function boundEpoch(clientId) {
    return (await priorBinding({ clientId }))?.epoch;
}

async function navigationEpoch(event, url, ownerPromise) {
    const owner = await ownerPromise;
    if (!owner || !isInsideScope(url) || !matchesDatabase(url, owner.db)) {
        return null;
    }
    const previous = await priorBinding(event, owner.epoch);
    return !previous || previous.epoch === owner.epoch ? owner.epoch : null;
}

function isAmbiguousSessionRedirect(response) {
    if (response.type === "opaqueredirect") {
        return true;
    }
    if (response.redirected && response.url) {
        const { origin, pathname } = new URL(response.url);
        return origin === self.location.origin && pathname === "/web/login";
    }
    return false;
}

async function losesSession(epoch) {
    if ((await journal.getActiveOwner())?.epoch !== epoch) {
        return false;
    }
    const check = await fetch("/web/session/get_session_info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "call", params: {}, id: 0 }),
        redirect: "error",
    });
    const { error } = check.ok ? await check.json() : {};
    return error?.data?.name === sessionExpired;
}

async function reapClients(cache, keepId) {
    const owner = await journal.getActiveOwner();
    const ready = owner && await journal.getBootReadiness(homepageURL, owner.epoch);
    const keys = await cache.keys();
    const pending = [...candidates];
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const live = new Set([...windows.map(({ id }) => id), keepId]);
    for (const id of sessions.keys()) {
        if (!live.has(id)) {
            sessions.delete(id);
        }
    }
    for (const [id, candidate] of pending) {
        if (!live.has(id) && candidates.get(id) === candidate) {
            candidates.delete(id);
        }
    }
    const inUse = new Set();
    const retained = new Set();
    await Promise.all(keys.filter((key) => key.url.startsWith(clientPrefix)).map(async (key) => {
        const id = decodeURIComponent(key.url.slice(clientPrefix.length));
        const binding = await (await cache.match(key))?.json().catch(() => null);
        if (live.has(id) || candidates.has(id) || offlineClients.has(id) && !reapableClients.has(id)) {
            retained.add(id);
            inUse.add(binding?.generation);
        } else {
            offlineClients.delete(id);
            await cache.delete(key);
        }
        if (offlineClients.has(id)) {
            reapableClients.add(id);
        } else {
            reapableClients.delete(id);
        }
    }));
    if (!owner) {
        return;
    }
    const grants = cacheKey(owner.epoch, "document");
    for (const key of keys.filter(({ url }) => url.startsWith(grants))) {
        const grant = await (await cache.match(key))?.json().catch(() => null);
        if (grant && (!grant.clientId || retained.has(grant.clientId))) {
            inUse.add(grant.generation);
        } else {
            await cache.delete(key);
        }
    }
    const prefix = cacheKey(owner.epoch, "generation");
    await Promise.all(keys.filter(({ url }) => url.startsWith(prefix) && url.endsWith("/")).map(async ({ url }) => {
        const generation = url.slice(prefix.length, -1);
        if (!isId(generation)) {
            return;
        }
        const stageKey = generationKey(owner.epoch, generation, "stage");
        const stage = await (await cache.match(stageKey))?.json();
        if (generation === ready?.generation) {
            await cache.delete(stageKey);
        } else if (!inUse.has(generation) && !live.has(stage?.clientId) &&
            (await journal.getBootReadiness(homepageURL, owner.epoch))?.generation !== generation) {
            await deleteGeneration(cache, owner.epoch, generation, keys);
        }
    }));
}

function captureNavigation(event, url, network) {
    if (!isInsideScope(url) || url.pathname === offLineURL) {
        return;
    }
    const resultingClientId = replacementId(event);
    const owner = journal.getActiveOwner();
    const candidate = network.then(async (response) => {
        if (resultingClientId && response.ok) {
            markOnline(resultingClientId);
        }
        if (isAmbiguousSessionRedirect(response)) {
            const epoch = await navigationEpoch(event, url, owner);
            if (epoch && (await losesSession(epoch))) {
                await endEpoch(epoch, "signed_out", true);
            }
            return null;
        }
        if (!resultingClientId || response.redirected || isDebugAssets(url) || !response.url) {
            return null;
        }
        const shell = await readShell(response.clone(), await owner);
        const cache = await caches.open(cacheName);
        if (shell?.priorEpoch && (await journal.getActiveOwner())?.epoch === shell.priorEpoch) {
            await cache.put(clientKey(resultingClientId), jsonResponse({ epoch: shell.priorEpoch }));
        }
        await reapClients(cache, resultingClientId).catch(() => null);
        return shell;
    }).catch(() => null);
    if (resultingClientId) {
        candidates.set(resultingClientId, candidate);
        if (candidates.size > 8) {
            candidates.delete(candidates.keys().next().value);
        }
    }
    event.waitUntil(candidate.then((shell) => {
        if (!shell && candidates.get(resultingClientId) === candidate) {
            candidates.delete(resultingClientId);
        }
    }));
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
                        await endEpoch(await epoch, "signed_out");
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
    } else if (event.request.method === "GET" && url.origin === self.location.origin) {
        const isImage = event.request.destination === "image";
        const staticAsset = isStaticAsset(url);
        if (isImage && url.pathname === neutralPath && url.searchParams.has(documentParameter)) {
            const token = url.searchParams.get(documentParameter);
            event.respondWith(bindNeutralDocument(event.clientId, token).catch(() => Response.error()));
        } else if (staticAsset && url.searchParams.has(documentParameter)) {
            const key = url.searchParams.get(documentParameter);
            const suffix = `${documentParameter}=${key}`;
            event.respondWith((async () => {
                if (event.clientId && url.href.endsWith(suffix) && await bindGrantedDocument(event.clientId, key)) {
                    const original = url.href.slice(0, -suffix.length - 1);
                    return (await readOfflineAsset(event.clientId, original, isImage)) || Response.error();
                }
                return Response.error();
            })().catch(() => Response.error()));
        } else if (event.clientId && (staticAsset || isImage) && (offlineClients.has(event.clientId) ||
            (!inventoryReady && !onlineClients.has(event.clientId)))) {
            event.respondWith((async () => {
                if (!inventoryReady && !offlineClients.has(event.clientId)) {
                    await loadClientInventory();
                }
                const saved = offlineClients.has(event.clientId) &&
                    await readOfflineAsset(event.clientId, url.href, isImage).catch(() => Response.error());
                return saved || fetch(event.request);
            })());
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

const bootAssetReferences = /(<(?:script\b|link\b(?=[^>]*\brel=["']stylesheet["']))[^>]*\b(?:src|href)=)(["'])([^"']+)\2/gi;

function bootResources(shell, urls) {
    const required = Array.from(
        shell.html.matchAll(bootAssetReferences),
        (match) => assetURL(match[3].replaceAll("&amp;", "&"), shell.url)
    );
    if (!required.length || required.includes(null)) {
        return null;
    }
    const resources = [
        ...new Set([...required, ...urls.map((url) => assetURL(url, shell.url)).filter(Boolean)]),
    ];
    return resources.length <= 512 ? resources.sort() : null;
}

async function saveDocumentGrant(cache, prefix, token, grant) {
    await cache.put(prefix + token, jsonResponse(grant));
    const grants = (await cache.keys()).filter((request) => request.url.startsWith(prefix));
    await Promise.all(grants.slice(0, -8).map((grant) => cache.delete(grant)));
}

async function grantDocument(cache, url, { epoch, generation, html }, previousIds) {
    const key = self.crypto.randomUUID();
    await saveDocumentGrant(cache, cacheKey(epoch, "document"), key, { generation, url: url.href, previousIds });
    return html.replace(bootAssetReferences, (tag, attr, quote, value) => {
        const original = assetURL(value.replaceAll("&amp;", "&"), url);
        if (!original) {
            return tag;
        }
        const asset = new URL(original);
        const query = `${asset.search ? "&" : "?"}${documentParameter}=${key}`;
        return `${attr}${quote}${(asset.href + query).replaceAll("&", "&amp;")}${quote}`;
    });
}

async function bindGrantedDocument(clientId, key) {
    const owner = await journal.getActiveOwner();
    if (!owner || !isId(key)) {
        return false;
    }
    const { epoch } = owner;
    const old = await priorBinding({ clientId }, epoch);
    if (old) {
        return old.epoch === epoch && old.documentToken === key;
    }
    const grantKey = cacheKey(epoch, "document", key);
    const grant = await (await getCached(grantKey))?.json();
    if (!isId(grant?.generation) || (grant.clientId && grant.clientId !== clientId) ||
        !(await grantedClient(clientId, grant))) {
        return false;
    }
    const { generation } = grant;
    const manifest = await readManifest(epoch, generation);
    if (!manifest || manifest.db !== owner.db || manifest.uid !== owner.uid ||
        (await journal.getActiveOwner())?.epoch !== epoch) {
        return false;
    }
    const cache = await caches.open(cacheName);
    await recordOfflineClient(cache, clientId, { epoch, generation, resources: manifest.resources, documentToken: key });
    await cache.put(grantKey, jsonResponse({ ...grant, clientId }));
    return true;
}

async function cacheAsset(cache, epoch, generation, url) {
    const key = generationKey(epoch, generation, url);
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

async function precacheShell(cache, { epoch, generation, resources, clientId, requestId }, shell) {
    let complete = false;
    try {
        for (let i = 0; i < resources.length; i += 16) {
            const batch = await Promise.all(resources.slice(i, i + 16).map((url) =>
                cacheAsset(cache, epoch, generation, url).catch(() => false)
            ));
            if (batch.includes(false)) {
                return false;
            }
        }
        if (!(await allResourcesPresent(cache, epoch, generation, resources)) ||
            (await journal.getActiveOwner())?.epoch !== epoch) {
            return false;
        }
        const html = shell.html
            .replace(htmlStart, `$1 data-odoo-offline-epoch="${epoch}" data-odoo-offline-generation="${generation}"`)
            .replace(eagerMenus, "odoo.loadMenusPromise = null;");
        await cache.put(generationKey(epoch, generation, "stage"), jsonResponse({ clientId, requestId }));
        await cache.put(generationKey(epoch, generation), jsonResponse({
            epoch, generation, scope: homepageURL, db: shell.db, uid: shell.uid,
            registryHash: shell.registryHash, html, headers: shell.headers, resources,
        }));
        complete = (await journal.getActiveOwner())?.epoch === epoch;
        return complete;
    } finally {
        if (!complete) {
            await deleteGeneration(cache, epoch, generation);
        }
    }
}

async function deleteGeneration(cache, epoch, generation, keys = cache.keys()) {
    const prefix = `${cacheKey(epoch, "generation", generation)}/`;
    await Promise.all((await keys).filter(({ url }) => url.startsWith(prefix)).map((key) => cache.delete(key)));
}

async function clearEpoch(epoch) {
    const prefix = `${cachePrefix}${epoch}/`;
    await Promise.all(scopes.map(async (scope) => {
        const name = cacheForScope(scope);
        if (!(await caches.has(name))) {
            return;
        }
        const cache = await caches.open(name);
        await Promise.all((await cache.keys()).map(async (key) => {
            if (key.url.startsWith(prefix)) {
                await cache.delete(key);
            } else if (key.url.startsWith(clientPrefix)) {
                const binding = await (await cache.match(key))?.json().catch(() => null);
                if (binding?.epoch === epoch && binding.generation) {
                    await cache.put(key, jsonResponse({ epoch, offline: true }));
                }
            }
        }));
    }));
}

async function relayEnded(epoch) {
    if (!(await journal.isInactiveEpoch(epoch))) {
        return;
    }
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
        client.postMessage({ type: "offline_owner_ended", epoch });
    }
    for (const [id, session] of sessions) {
        if (session.epoch === epoch) {
            sessions.delete(id);
        }
    }
    for (const [id, candidate] of candidates) {
        void candidate.then((shell) => {
            if (shell?.priorEpoch === epoch && candidates.get(id) === candidate) {
                candidates.delete(id);
            }
        });
    }
    await clearEpoch(epoch);
}

async function endEpoch(epoch, handoff, provenExpired = false) {
    if (epoch && ((await journal.endOwner(epoch, handoff)) ||
        (handoff === "signed_out" && (await journal.confirmSignOut(epoch, provenExpired))))) {
        await relayEnded(epoch);
    }
}

const offlineMessages = {
    offline_owner: ({ state }) => ["active", "ended"].includes(state),
    offline_owner_ended: () => true,
    offline_session: ({ requestId, sessionInfo }) => isId(requestId) && isSessionCopy(sessionInfo),
    offline_precache_settled: ({ requestId, generation }) => isId(requestId) && isId(generation),
    offline_precache: ({ requestId, urls }) => isId(requestId) && Array.isArray(urls) &&
        urls.length <= 512 && urls.every((url) => typeof url === "string" && url.length <= 4096),
};

function isOfflineMessage({ source, data }) {
    return source?.type === "window" && new URL(source.url).origin === self.location.origin &&
        isId(data?.epoch) && typeof data.type === "string" &&
        Object.hasOwn(offlineMessages, data.type) && offlineMessages[data.type](data);
}

function isSessionCopy(info) {
    return info && Object.getPrototypeOf(info) === Object.prototype && typeof info.db === "string" &&
        Number.isSafeInteger(info.uid) && info.uid > 0 && typeof info.registry_hash === "string" &&
        !Object.hasOwn(info, "browser_cache_secret");
}

function equalSessionValue(page, server) {
    if (Object.is(page, server)) {
        return true;
    }
    if (!page || !server || typeof page !== "object" || typeof server !== "object" ||
        Object.getPrototypeOf(page) !== Object.getPrototypeOf(server)) {
        return false;
    }
    const keys = Object.keys(page);
    return (!Array.isArray(page) || page.length === server.length) && keys.length === Object.keys(server).length &&
        keys.every((key) => Object.hasOwn(server, key) && equalSessionValue(page[key], server[key]));
}

function verifySessionCopy(copy, trusted) {
    return Object.entries(copy).every(([key, value]) =>
        Object.hasOwn(trusted, key) && equalSessionValue(value, trusted[key]));
}

async function bindShell(source, owner, sessionInfo) {
    const { epoch, db, uid } = owner;
    const saved = await priorBinding({ clientId: source.id }, epoch);
    if (saved && (saved.epoch !== epoch || hasOfflineBinding(saved))) {
        return null;
    }
    let candidate = await candidates.get(source.id);
    if (!candidate && sessionInfo) {
        const response = await fetch(source.url, { cache: "no-store", redirect: "error" });
        if (!response.redirected && response.url) {
            candidate = await readShell(response, owner);
        }
    }
    if (!candidate || candidate.db !== db || candidate.uid !== uid ||
        (candidate.priorEpoch && candidate.priorEpoch !== epoch) ||
        (sessionInfo && !verifySessionCopy(sessionInfo, candidate.sessionInfo)) ||
        (await journal.getActiveOwner())?.epoch !== epoch) {
        return null;
    }
    const cache = await caches.open(cacheName);
    candidate.priorEpoch = epoch;
    await cache.put(clientKey(source.id), jsonResponse({ epoch }));
    markOnline(source.id);
    await reapClients(cache, source.id).catch(() => null);
    if (sessionInfo) {
        candidate = { ...candidate, html: writeSession(candidate.html, { ...candidate.sessionInfo, ...sessionInfo }) };
    }
    return { cache, candidate };
}

async function preparePrecache(source, url, { epoch, urls, requestId }) {
    const sessionInfo = sessions.get(source.id);
    sessions.delete(source.id);
    const owner = await journal.getActiveOwner();
    if (owner?.epoch !== epoch || !isInsideScope(url) || isDebugAssets(url) ||
        !matchesDatabase(url, owner.db) || sessionInfo?.epoch !== epoch || sessionInfo.requestId !== requestId) {
        return null;
    }
    const pending = candidates.get(source.id);
    let binding;
    try {
        binding = await bindShell(source, owner, sessionInfo.value);
    } finally {
        if (candidates.get(source.id) === pending) {
            candidates.delete(source.id);
        }
    }
    const resources = binding && bootResources(binding.candidate, urls);
    if (!resources) {
        return null;
    }
    const previous = await journal.getBootReadiness(homepageURL, epoch);
    const generation = self.crypto.randomUUID();
    if (await precacheShell(binding.cache, { epoch, generation, resources, clientId: source.id, requestId }, binding.candidate)) {
        return { generation, resources, registryHash: binding.candidate.registryHash, previousGeneration: previous?.generation ?? null };
    }
    return null;
}

async function settlePrecache(clientId, { epoch, generation, requestId }) {
    const cache = await caches.open(cacheName);
    const key = generationKey(epoch, generation, "stage");
    const stage = await (await cache.match(key))?.json();
    if (stage?.clientId === clientId && stage.requestId === requestId) {
        await cache.delete(key);
    }
    await reapClients(cache, clientId);
}

async function handleOfflineMessage(event) {
    if (!isOfflineMessage(event)) {
        return;
    }
    const { source, data, ports } = event;
    const { type, epoch, state, requestId } = data;
    if (type === "offline_owner_ended" || (type === "offline_owner" && state === "ended")) {
        await relayEnded(epoch);
        return;
    }
    const url = new URL(source.url);
    if (type === "offline_precache") {
        const result = await preparePrecache(source, url, data).catch(() => null);
        (ports[0] || source).postMessage({
            type: "offline_precache_ack", scope: homepageURL, epoch, requestId,
            ready: Boolean(result), resources: [], ...result,
        });
    } else if (isInsideScope(url) && type === "offline_session") {
        sessions.set(source.id, { epoch, requestId, value: data.sessionInfo });
        if (sessions.size > 8) {
            sessions.delete(sessions.keys().next().value);
        }
    } else if (isInsideScope(url) && type === "offline_precache_settled") {
        await settlePrecache(source.id, data);
    } else if (isInsideScope(url)) {
        const owner = await journal.getActiveOwner();
        if (owner?.epoch === epoch && matchesDatabase(url, owner.db)) {
            await bindShell(source, owner);
        }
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
