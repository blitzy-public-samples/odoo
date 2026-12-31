// @odoo-module ignore

/* eslint-disable no-restricted-globals */
/* global importScripts */
importScripts("/web/static/src/core/offline/offline_journal.js?worker=4");

const journal = self.odooOfflineJournal;
const homepageURL = new URL(self.registration.scope).pathname.replace(/\/$/, "");
const cacheName = journal.offlineCacheName(homepageURL);
const offLineURL = "/odoo/offline";
const cachePrefix = `${self.location.origin}/.odoo-offline-worker/v1/`;
const crmScope = "/scoped_app/crm";
const scopes = ["/odoo", crmScope];
const rootCacheName = journal.offlineCacheName(scopes[0]);
const redirectStates = new Map();
const candidates = new Map();
const sessions = new Map();
const endingEpochs = new Map();
const offlineClients = new Set();
const reapableClients = new Set();
let inventoryTask;
const documentParameter = "__odoo_offline_document";
const neutralPath = `${homepageURL}/.offline-continuation`;
const neutralPrefix = `${cachePrefix}neutral/`;
const clientPrefix = `${cachePrefix}client/`;
const clientKey = (id) => `${clientPrefix}${encodeURIComponent(id)}`;

self.addEventListener("install", (event) => {
    const fallback = (async () => {
        const response = await fetch(offLineURL, { redirect: "error" });
        if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) {
            throw new Error("Offline page unavailable");
        }
        const cache = await caches.open(cacheName);
        await cache.put(new URL(offLineURL, self.location.origin), response);
    })();
    const warm =
        homepageURL === crmScope &&
        fetch(homepageURL, {
            cache: "no-store",
            redirect: "error",
        })
            .then((response) => response.body?.cancel())
            .catch(() => null);
    event.waitUntil(Promise.all([fallback, warm]));
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        (async () => {
            const cache = await caches.open(cacheName);
            await cache.delete(homepageURL);
            for (const key of await cache.keys()) {
                const legacy =
                    key.url.startsWith(cachePrefix) &&
                    /^([-0-9a-f]+)\/(candidate|asset|client|boot)\/(.*)$/.exec(
                        key.url.slice(cachePrefix.length)
                    );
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
const assetKey = (epoch, generation, { url, source = generation }) =>
    generationKey(epoch, source, url);
const preparingGenerations = new Map();
let generationState = Promise.resolve();
let redirectWrite = Promise.resolve();

function withGenerationState(operation) {
    const next = generationState.then(operation);
    generationState = next.catch(() => null);
    return next;
}

const isId = (value) =>
    typeof value === "string" &&
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(value);
const getCached = (key) => caches.match(key, { cacheName });
const jsonResponse = (value) => new Response(JSON.stringify(value));
const isInsideScope = ({ origin, pathname }) =>
    origin === self.location.origin &&
    (pathname === homepageURL || pathname.startsWith(`${homepageURL}/`));
const isDebugAssets = (url) => url.searchParams.get("debug")?.includes("assets");
const matchesDatabase = (url, db) => url.searchParams.getAll("db").every((value) => value === db);
const assetTypes = {
    script: /^(?:application|text)\/(?:javascript|ecmascript|x-javascript)$/,
    style: /^text\/css$/,
    font: /^(?:font\/|application\/(?:font-|x-font-|vnd\.ms-fontobject))/,
    image: /^image\//,
};
const destinations = (kind) => (kind === "css" ? ["style", "font", "image"] : [kind]);
const maxBootAssets = 256;
const isResourceList = (list) => Array.isArray(list) && list.length <= maxBootAssets;

async function readShell(response, owner) {
    const url = new URL(response.url);
    if (!isShellResponse(response, url)) {
        return null;
    }
    const html = await response.text();
    const session = readShellSession(html, url);
    if (!session) {
        return null;
    }
    delete session.browser_cache_secret;
    const { db, uid, registry_hash: registryHash } = session;
    const shell = {
        db,
        uid,
        registryHash,
        sessionInfo: session,
        priorEpoch: owner?.db === db && owner.uid === uid ? owner.epoch : null,
        html: writeSession(html, session),
        headers: [...decodedHeaders(response)],
        url: url.href,
    };
    const declarations = [];
    for (const { url, kind } of declaredShellAssets(shell)) {
        if (declarations.length === maxBootAssets) {
            return null;
        }
        declarations.push({ url, kind });
    }
    return { ...shell, declarations };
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

function hasManifestShape(value) {
    if (
        typeof value?.html !== "string" ||
        typeof value.url !== "string" ||
        !Array.isArray(value.headers) ||
        !isResourceList(value.assets) ||
        !isResourceList(value.resources)
    ) {
        return false;
    }
    const assets = bootAssets(value.url, value.assets, declaredShellAssets(value));
    return matchesManifestInventory(assets, value);
}

async function readManifest(epoch, generation) {
    const stored = await getCached(generationKey(epoch, generation));
    const value = await stored?.json().catch(() => null);
    if (
        !hasManifestShape(value) ||
        value.epoch !== epoch ||
        value.generation !== generation ||
        value.scope !== homepageURL ||
        !value.html.includes(`data-odoo-offline-epoch="${epoch}"`) ||
        !value.html.includes(`data-odoo-offline-generation="${generation}"`)
    ) {
        return null;
    }
    try {
        return { ...value, headers: new Headers(value.headers) };
    } catch {
        return null;
    }
}

async function readReadyManifest(epoch, ready, { db, uid }) {
    if (!isId(ready?.generation)) {
        return null;
    }
    const manifest = await readManifest(epoch, ready.generation);
    return manifest &&
        manifest.db === db &&
        manifest.uid === uid &&
        manifest.registryHash === ready.registryHash &&
        sameResources(manifest.resources, ready.resources)
        ? manifest
        : null;
}

function documentBinding({ epoch, generation, resources, assets }, documentToken) {
    const assetSources = assets.map((asset) => asset.source ?? generation);
    return { epoch, generation, resources, assetSources, documentToken };
}

const deniedBinding = { offline: true, denied: true };
const hasOfflineBinding = (binding) => Boolean(binding?.generation || binding?.offline);
const precedingIds = ({ replacesClientId, clientId }) => [
    ...new Set([replacesClientId, clientId].filter(Boolean)),
];
const replacementId = (event) =>
    precedingIds(event).includes(event.resultingClientId) ? undefined : event.resultingClientId;

async function recordOfflineClient(cache, id, binding) {
    await cache.put(clientKey(id), jsonResponse(binding));
    offlineClients.add(id);
}

async function offlineNavigation(event, url, cache, owner, previous) {
    const clientId = replacementId(event);
    if (!owner || isDebugAssets(url) || !matchesDatabase(url, owner.db)) {
        return null;
    }
    if (previous && (previous.denied || previous.epoch !== owner.epoch)) {
        return null;
    }
    const { epoch } = owner;
    if (endingEpochs.has(epoch)) {
        return null;
    }
    const ready = await journal.getBootReadiness(homepageURL, epoch);
    const generation = ready?.generation;
    if (!isId(generation)) {
        return null;
    }
    const [redirectedAt, manifest] = await Promise.all([
        redirectFenceAt(epoch, ready.registryHash),
        readReadyManifest(epoch, ready, owner),
    ]);
    if (redirectedAt) {
        return null;
    }
    if (!manifest || !(await allResourcesPresent(epoch, generation, manifest.assets))) {
        await journal.invalidateBootReadiness(homepageURL, epoch, generation);
        return null;
    }
    const documentToken = journal.randomUUID();
    const grantPrefix = cacheKey(epoch, "document");
    if (clientId) {
        await recordOfflineClient(cache, clientId, documentBinding(manifest, documentToken));
    } else {
        await saveDocumentGrant(cache, grantPrefix, documentToken, {
            generation,
            url: url.href,
            previousIds: precedingIds(event),
        });
    }
    if (
        (await journal.getBootReadiness(homepageURL, epoch))?.generation !== generation ||
        !(await isCurrentEpoch(epoch)) ||
        (await redirectFenceAt(epoch, ready.registryHash).catch(() => Infinity))
    ) {
        if (clientId) {
            offlineClients.delete(clientId);
        }
        await cache.delete(clientId ? clientKey(clientId) : grantPrefix + documentToken);
        return null;
    }
    return new Response(rewriteBootAssets(manifest, documentToken), { headers: manifest.headers });
}

function sameResources(a, b) {
    return (
        Array.isArray(a) &&
        Array.isArray(b) &&
        a.length === b.length &&
        a.every((url, i) => url === b[i])
    );
}

async function allResourcesPresent(epoch, generation, assets, current = assets) {
    for (let i = 0; i < assets.length; i += 16) {
        const entries = await Promise.all(
            assets.slice(i, i + 16).map(async (asset, j) => {
                const response = await getCached(assetKey(epoch, generation, asset));
                const currentKind = current[i + j].kind;
                return (
                    response &&
                    canCacheAsset(response, asset) &&
                    (currentKind === asset.kind || matchesAssetType(response, currentKind))
                );
            })
        );
        if (!entries.every(Boolean)) {
            return false;
        }
    }
    return true;
}

function neutralImage() {
    return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', {
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" },
    });
}

const emptyPipelineArtworkURL = `${self.location.origin}/web/static/img/smiling_face.svg`;
const emptyPipelineArtworkSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="120" height="140" viewBox="0 0 120 140">
    <defs>
        <linearGradient id="empty_state_file_happy-c" x1="91.284%" x2="25.707%" y1="100%" y2="0%">
            <stop offset="0%" stop-color="#875A7B"/>
            <stop offset="100%" stop-color="#6B4862"/>
        </linearGradient>
        <circle id="empty_state_file_happy-b" cx="56" cy="76.614" r="56"/>
        <filter id="empty_state_file_happy-a" width="112.5%" height="112.5%" x="-6.2%" y="-4.5%" filterUnits="objectBoundingBox">
            <feOffset dy="2" in="SourceAlpha" result="shadowOffsetOuter1"/>
            <feGaussianBlur in="shadowOffsetOuter1" result="shadowBlurOuter1" stdDeviation="2"/>
            <feColorMatrix in="shadowBlurOuter1" values="0 0 0 0 0   0 0 0 0 0   0 0 0 0 0  0 0 0 0.106063179 0"/>
        </filter>
        <path id="empty_state_file_happy-d" d="M56,122.807018 C86.927946,122.807018 112,97.6721263 112,66.6666667 C112,59.6606665 112,37.4384443 112,0 L0,0 C0,23.774138 0,45.9963602 0,66.6666667 C0,97.6721263 25.072054,122.807018 56,122.807018 Z"/>
        <path id="empty_state_file_happy-f" d="M22,6.01503759 L84.3146067,6.01503759 L100.5,22.556391 L100.5,114.829574 L100.5,114.829574 C100.5,124.218415 92.8888407,131.829574 83.5,131.829574 L31,131.829574 L31,131.829574 C21.6111593,131.829574 14,124.218415 14,114.829574 L14,14.0150376 L14,14.0150376 C14,9.5967596 17.581722,6.01503759 22,6.01503759 Z"/>
    </defs>
    <g fill="none" fill-rule="evenodd" transform="translate(4 2)">
        <use fill="#000" filter="url(#empty_state_file_happy-a)" xlink:href="#empty_state_file_happy-b"/>
        <use fill="url(#empty_state_file_happy-c)" xlink:href="#empty_state_file_happy-b"/>
        <g transform="translate(0 10)">
            <mask id="empty_state_file_happy-e" fill="#fff">
                <use xlink:href="#empty_state_file_happy-d"/>
            </mask>
            <g mask="url(#empty_state_file_happy-e)">
                <use fill="#FFF" xlink:href="#empty_state_file_happy-f"/>
                <path stroke="#A1ACBA" stroke-width="2" d="M99.5,22.9642476 L83.8940075,7.01503759 L22,7.01503759 C18.1340068,7.01503759 15,10.1490443 15,14.0150376 L15,114.829574 C15,123.66613 22.163444,130.829574 31,130.829574 L83.5,130.829574 C92.336556,130.829574 99.5,123.66613 99.5,114.829574 L99.5,22.9642476 Z"/>
            </g>
            <path stroke="#A1ACBA" stroke-width="2" d="M84.8002454,27.5045043 C87.4060329,25.0223449 91.4154529,21.2660453 91.7879265,20.6269769 C92.0921888,20.1049414 92.2011803,19.5697888 92.2011803,18.5540391 C92.2011803,17.9213416 92.0599129,17.3140076 91.7659798,16.6778758 C91.2745815,15.6143886 90.3683274,14.4694369 88.765383,12.8381982 C88.2386259,12.302143 86.3189539,10.4445628 84.8002454,8.96835098 L84.8002454,27.5045043 Z" mask="url(#empty_state_file_happy-e)" transform="rotate(135 88.5 18.226)"/>
            <g fill="#000" mask="url(#empty_state_file_happy-e)" opacity=".07">
                <g transform="translate(23 81)">
                    <rect width="46.716" height="6.214"/>
                    <rect width="68.812" height="6.214" y="8.7"/>
                    <rect width="42.297" height="6.214" y="20.506"/>
                    <rect width="52.398" height="6.214" y="31.07"/>
                </g>
            </g>
        </g>
        <path stroke="#A1ACBA" stroke-linecap="round" stroke-width="2" d="M13 14L4 5M18 9L18 0M1 20L10 20"/>
        <g transform="translate(28.491 43.21)">
            <path stroke="#A1ACBA" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.5087719,17.7894737 C28.0087719,26.7894737 44.5087719,17.7894737 44.5087719,17.7894737"/>
            <circle cx="48.009" cy="5.289" r="3.5" fill="#A1ACBA"/>
            <circle cx="8.009" cy="5.289" r="3.5" fill="#A1ACBA"/>
        </g>
    </g>
</svg>
`;

function emptyPipelineImage() {
    return new Response(emptyPipelineArtworkSvg, {
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" },
    });
}

async function readOfflineAsset(clientId, url, destination, documentToken) {
    const isImage = destination === "image";
    const binding = await readClientBinding(clientId, homepageURL);
    if (documentToken && binding?.documentToken !== documentToken) {
        return Response.error();
    }
    if (!hasOfflineBinding(binding)) {
        return null;
    }
    const { epoch, generation, resources } = binding;
    if (!isId(generation) || !isResourceList(resources) || !(await isCurrentEpoch(epoch))) {
        return Response.error();
    }
    offlineClients.add(clientId);
    const index = resources.indexOf(url);
    const isEmptyPipelineImage = isImage && url === emptyPipelineArtworkURL;
    if (index < 0) {
        if (isEmptyPipelineImage) {
            return emptyPipelineImage();
        }
        return isImage ? neutralImage() : null;
    }
    const source = binding.assetSources?.[index] ?? generation;
    const response = isId(source) && (await getCached(generationKey(epoch, source, url)));
    if (!response) {
        await journal.invalidateBootReadiness(homepageURL, epoch, generation);
        return isEmptyPipelineImage && (await isCurrentEpoch(epoch))
            ? emptyPipelineImage()
            : Response.error();
    }
    return (await isCurrentEpoch(epoch)) && matchesAssetType(response, destination)
        ? response
        : Response.error();
}

function loadClientInventory() {
    inventoryTask ??= (async () => {
        const cache = await caches.open(cacheName);
        const keys = (await cache.keys()).filter(({ url }) => url.startsWith(clientPrefix));
        await Promise.all(
            keys.map(async (key) => {
                const binding = await (await cache.match(key))?.json().catch(() => null);
                if (hasOfflineBinding(binding)) {
                    offlineClients.add(decodeURIComponent(key.url.slice(clientPrefix.length)));
                }
            })
        );
    })().catch(() => {
        inventoryTask = null;
    });
    return inventoryTask;
}

async function readClientBinding(id, scope) {
    if (id) {
        const stored = await caches.match(clientKey(id), {
            cacheName: journal.offlineCacheName(scope),
        });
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
            if (
                !client ||
                scopes.some((scope) => {
                    const { pathname } = new URL(client.url);
                    return pathname === scope || pathname.startsWith(`${scope}/`);
                })
            ) {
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
    const [owner, cache] = await Promise.all([journal.getActiveOwner(), caches.open(cacheName)]);
    const [previous] = await Promise.all([
        navigationPredecessor(event, owner?.epoch).catch(() => deniedBinding),
        loadClientInventory(),
    ]);
    const clientId = replacementId(event);
    await reapClients(cache, clientId).catch(() => null);
    const shell = await withGenerationState(() =>
        offlineNavigation(event, url, cache, owner, previous)
    );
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
    const token = journal.randomUUID();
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

function isSessionEndRedirect(response, requestURL) {
    if (!response.redirected || !response.url) {
        return false;
    }
    const { origin, pathname, search } = new URL(response.url);
    if (origin !== self.location.origin || pathname !== "/web/login") {
        return false;
    }
    const redirect = requestURL.searchParams.get("redirect");
    if (redirect) {
        try {
            const target = new URL(redirect, requestURL.origin);
            return target.pathname !== pathname || target.search !== search;
        } catch {
            return true;
        }
    }
    return true;
}

const redirectStateKey = (epoch, scope) => cacheKey(epoch, "redirect-fence", scope);
const navigationTime = () => performance.timeOrigin + performance.now();
const latestProof = (a, b) => ((a?.at ?? 0) > (b?.at ?? 0) ? a : b);

async function redirectFenceAt(epoch, registryHash) {
    const states = await Promise.all(
        scopes.map(async (scope) => {
            const stored = await caches.match(redirectStateKey(epoch, scope), {
                cacheName: rootCacheName,
            });
            return stored?.json();
        })
    );
    states.push(redirectStates.get(epoch));
    let redirectedAt = 0;
    let proof;
    for (const state of states) {
        redirectedAt = Math.max(redirectedAt, state?.redirectedAt ?? 0);
        proof = latestProof(state?.proof, proof);
    }
    return proof?.registryHash === registryHash && proof?.at > redirectedAt ? 0 : redirectedAt;
}

function rememberRedirectState(epoch, { redirectedAt = 0, proof }) {
    const local = redirectStates.get(epoch);
    redirectStates.set(epoch, {
        redirectedAt: Math.max(redirectedAt, local?.redirectedAt ?? 0),
        proof: latestProof(proof, local?.proof),
    });
    redirectWrite = redirectWrite
        .then(async () => {
            if (!(await isCurrentEpoch(epoch)) || !redirectStates.has(epoch)) {
                return;
            }
            const cache = await caches.open(rootCacheName);
            const key = redirectStateKey(epoch, homepageURL);
            const stored = await (await cache.match(key))?.json();
            const local = redirectStates.get(epoch);
            if (local) {
                await cache.put(
                    key,
                    jsonResponse({
                        redirectedAt: Math.max(local.redirectedAt, stored?.redirectedAt ?? 0),
                        proof: latestProof(local.proof, stored?.proof),
                    })
                );
                if (
                    (await journal.isInactiveEpoch(epoch)) ||
                    (await journal.isOfflineShellRetired(epoch))
                ) {
                    await cache.delete(key);
                }
            }
        })
        .catch(() => null);
    return redirectWrite;
}

async function confirmRedirectRecovery(shell, response, requestURL, requestedAt) {
    const { priorEpoch: epoch, db, registryHash } = shell;
    if (!matchesDatabase(requestURL, db) || response.headers.get("cache-control") !== "no-store") {
        return;
    }
    const redirectedAt = await redirectFenceAt(epoch, registryHash);
    if (redirectedAt && requestedAt > redirectedAt && (await isCurrentEpoch(epoch))) {
        await rememberRedirectState(epoch, { proof: { at: requestedAt, registryHash } });
    }
}

function reapClients(cache, keepId) {
    return withGenerationState(() => reapCache(cache, keepId));
}

async function reapCache(cache, keepId) {
    const owner = await journal.getActiveOwner();
    const keys = await cache.keys();
    const pending = [...candidates];
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const live = new Set([...windows.map(({ id }) => id), keepId]);
    for (const [key, { clientId }] of sessions) {
        if (!live.has(clientId)) {
            sessions.delete(key);
        }
    }
    for (const [id, candidate] of pending) {
        if (!live.has(id) && candidates.get(id) === candidate) {
            candidates.delete(id);
        }
    }
    const inUse = new Set();
    const referenced = new Set();
    const retained = new Set();
    await Promise.all(
        keys
            .filter((key) => key.url.startsWith(clientPrefix))
            .map(async (key) => {
                const id = decodeURIComponent(key.url.slice(clientPrefix.length));
                const binding = await (await cache.match(key))?.json().catch(() => null);
                const offline = hasOfflineBinding(binding) || offlineClients.has(id);
                if (live.has(id) || candidates.has(id) || (offline && !reapableClients.has(id))) {
                    retained.add(id);
                    if (binding && binding.epoch === owner?.epoch && isId(binding.generation)) {
                        inUse.add(binding.generation);
                        retainDocumentAssets(binding, referenced);
                    }
                    if (offline) {
                        reapableClients.add(id);
                    } else {
                        reapableClients.delete(id);
                    }
                } else {
                    offlineClients.delete(id);
                    reapableClients.delete(id);
                    await cache.delete(key);
                }
            })
    );
    if (!owner) {
        return;
    }
    const grants = cacheKey(owner.epoch, "document");
    for (const key of keys.filter(({ url }) => url.startsWith(grants))) {
        const grant = await (await cache.match(key))?.json().catch(() => null);
        if (isId(grant?.generation) && (!grant.clientId || retained.has(grant.clientId))) {
            inUse.add(grant.generation);
        } else {
            await cache.delete(key);
        }
    }
    await reapGenerations(cache, owner.epoch, keys, live, inUse, referenced);
}

function retainDocumentAssets({ epoch, generation, resources, assetSources }, referenced) {
    if (isResourceList(resources) && isResourceList(assetSources)) {
        resources.forEach((url, index) => {
            const source = assetSources[index];
            if (isId(source) && source !== generation) {
                referenced.add(generationKey(epoch, source, url));
            }
        });
    }
}

async function reapGenerations(cache, epoch, keys, live, inUse, referenced) {
    const prefix = cacheKey(epoch, "generation");
    const assetPrefix = encodeURIComponent(`${self.location.origin}/`);
    const entries = keys
        .filter(({ url }) => url.startsWith(prefix))
        .flatMap((key) => {
            const [generation, part, extra] = key.url.slice(prefix.length).split("/");
            return isId(generation) &&
                extra === undefined &&
                (part === "" || part === "stage" || part?.startsWith(assetPrefix))
                ? [{ key, generation, part }]
                : [];
        });
    for (const { key, generation, part } of entries) {
        if (part === "stage") {
            const stage = await (await cache.match(key))?.json().catch(() => null);
            if (stage && live.has(stage.clientId)) {
                inUse.add(generation);
            }
        }
    }
    const ready = await journal.getBootReadiness(homepageURL, epoch);
    if (isId(ready?.generation)) {
        inUse.add(ready.generation);
        const publishedStage = entries.find(
            ({ generation, part }) => generation === ready.generation && part === "stage"
        );
        if (publishedStage) {
            await cache.delete(publishedStage.key);
        }
    }
    const unused = entries.filter(
        ({ generation }) => !inUse.has(generation) && !preparingGenerations.has(generation)
    );
    if (!unused.length) {
        return;
    }
    for (const { epoch: preparedEpoch, sources } of preparingGenerations.values()) {
        if (preparedEpoch === epoch) {
            for (const source of sources) {
                referenced.add(source);
            }
        }
    }
    for (const generation of inUse) {
        const manifest = await readManifest(epoch, generation);
        for (const asset of manifest?.assets ?? []) {
            if (asset.source) {
                referenced.add(assetKey(epoch, generation, asset));
            }
        }
    }
    await Promise.all(
        unused.filter(({ key }) => !referenced.has(key.url)).map(({ key }) => cache.delete(key))
    );
}

const fetchErrorMessages = [
    "Failed to fetch", // Chromium
    "Load failed", // WebKit
    "NetworkError when attempting to fetch resource.", // Firefox
];

async function displayOfflinePage(event, url, requestError) {
    if (
        event.request.method === "GET" &&
        event.request.mode === "navigate" &&
        requestError instanceof TypeError &&
        fetchErrorMessages.includes(requestError.message)
    ) {
        const response = await offlineDocument(event, url).catch(() =>
            getCached(offLineURL).catch(() => null)
        );
        if (response) {
            return response;
        }
    }
    throw requestError;
}

function captureNavigation(event, url, network) {
    if (!isInsideScope(url) || url.pathname === offLineURL) {
        return;
    }
    const requestedAt = navigationTime();
    const resultingClientId = replacementId(event);
    const owner = journal.getActiveOwner();
    const candidate = network
        .then(async (response) => {
            const loginRedirect = isSessionEndRedirect(response, url);
            if (loginRedirect || response.type === "opaqueredirect") {
                const redirectedAt = navigationTime();
                const epoch = await navigationEpoch(event, url, owner);
                if (epoch && loginRedirect) {
                    await endEpoch(epoch, "signed_out", true);
                } else if (epoch) {
                    await rememberRedirectState(epoch, { redirectedAt });
                }
                return null;
            }
            if (
                (!resultingClientId && event.request.mode !== "navigate") ||
                response.redirected ||
                isDebugAssets(url) ||
                !response.url
            ) {
                return null;
            }
            const shell = await readShell(response.clone(), await owner);
            const cache = resultingClientId && (await caches.open(cacheName));
            if (shell?.priorEpoch) {
                if (await isCurrentEpoch(shell.priorEpoch)) {
                    if (cache) {
                        await cache.put(
                            clientKey(resultingClientId),
                            jsonResponse(onlineShellBinding(shell.priorEpoch, shell))
                        );
                    }
                    await confirmRedirectRecovery(shell, response, url, requestedAt);
                } else if (cache) {
                    const retiredAt = await journal.getOfflineShellRetirement(shell.priorEpoch);
                    if (retiredAt !== null && requestedAt > retiredAt) {
                        shell.priorEpoch = null;
                    }
                }
            }
            if (cache) {
                await reapClients(cache, resultingClientId).catch(() => null);
            }
            return shell;
        })
        .catch(() => null);
    if (resultingClientId) {
        candidates.set(resultingClientId, candidate);
        if (candidates.size > 8) {
            candidates.delete(candidates.keys().next().value);
        }
    }
    event.waitUntil(
        candidate.then((shell) => {
            if (!shell && candidates.get(resultingClientId) === candidate) {
                candidates.delete(resultingClientId);
            }
        })
    );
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
        // request.mode = navigate isn't supported in all browsers => check for http header accept:text/html
        event.request.headers.get("accept")?.includes("text/html")
    ) {
        const network = fetch(event.request);
        if (event.request.method === "GET") {
            captureNavigation(event, url, network);
        }
        event.respondWith(network.catch((error) => displayOfflinePage(event, url, error)));
    } else if (event.request.method === "GET" && url.origin === self.location.origin) {
        const { request, clientId } = event;
        const { destination } = request;
        if (!Object.hasOwn(assetTypes, destination)) {
            return;
        }
        if (
            destination === "image" &&
            url.pathname === neutralPath &&
            url.searchParams.has(documentParameter)
        ) {
            const token = url.searchParams.get(documentParameter);
            event.respondWith(bindNeutralDocument(clientId, token).catch(() => Response.error()));
        } else if (url.searchParams.has(documentParameter)) {
            event.respondWith(
                readTaggedAsset(clientId, url, destination).catch(() => Response.error())
            );
        } else {
            const token = referrerDocumentToken(request.referrer);
            if (clientId && (offlineClients.has(clientId) || token)) {
                event.respondWith(
                    (async () => {
                        const saved = await readOfflineAsset(
                            clientId,
                            url.href,
                            destination,
                            token
                        ).catch(() => Response.error());
                        return saved || fetch(request);
                    })()
                );
            }
        }
    }
});

function referrerDocumentToken(referrer) {
    if (referrer?.includes(`${documentParameter}=`)) {
        const url = new URL(referrer);
        const token = url.searchParams.get(documentParameter);
        if (url.origin === self.location.origin && isId(token)) {
            return token;
        }
    }
}

async function readTaggedAsset(clientId, url, destination) {
    const token = url.searchParams.get(documentParameter);
    const suffix = `${documentParameter}=${token}`;
    if (
        !clientId ||
        !url.href.endsWith(suffix) ||
        !(await withGenerationState(() => bindGrantedDocument(clientId, token)))
    ) {
        return Response.error();
    }
    const original = url.href.slice(0, -suffix.length - 1);
    const saved = await readOfflineAsset(clientId, original, destination, token);
    if (saved?.ok && (destination === "script" || destination === "style")) {
        return new Response(saved.body, {
            headers: decodedHeaders(saved),
            status: saved.status,
            statusText: saved.statusText,
        });
    }
    return saved || Response.error();
}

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

function isShellResponse(response, url) {
    return (
        isInsideScope(url) &&
        !isDebugAssets(url) &&
        response.ok &&
        response.headers.get("content-type")?.startsWith("text/html")
    );
}

function readShellSession(html, url) {
    const match = sessionAssignment.exec(html);
    if (!match || !htmlStart.test(html) || !html.includes(eagerMenus)) {
        return null;
    }
    const session = JSON.parse(match[1]);
    return session?.is_internal_user && matchesDatabase(url, session.db) ? session : null;
}

function matchesManifestAsset({ url, kind }, saved) {
    return (
        url === saved.url &&
        kind === saved.kind &&
        (saved.source === undefined || isId(saved.source))
    );
}

function matchesManifestInventory(assets, value) {
    return (
        sameResources(
            assets?.map(({ url }) => url),
            value.resources
        ) &&
        assets.length === value.assets.length &&
        assets.every((asset, i) => matchesManifestAsset(asset, value.assets[i]))
    );
}

function hasBootAssetOrigin(url) {
    return (
        url.origin === self.location.origin &&
        /^https?:$/.test(url.protocol) &&
        !url.username &&
        !url.password
    );
}

function isBootAssetPath(path) {
    return (
        !/^\/(?:crm\/offline|mail\/(?:store|message|thread))(?:\/|$)/.test(path) &&
        !/^\/web\/(?:action|binary|content|dataset|image|session)(?:\/|$)/.test(path) &&
        !/^\/web\/webclient\/(?:load_menus|translations)(?:\/|$)/.test(path) &&
        !/\.assets_[\w]*lazy\b|\/views\/forecast_(?:graph|pivot)\//.test(path)
    );
}

function assetURL(value, base) {
    try {
        const url = new URL(value, base);
        const path = decodeURIComponent(url.pathname);
        url.hash = "";
        return hasBootAssetOrigin(url) &&
            !url.searchParams.has("access_token") &&
            isBootAssetPath(path)
            ? url.href
            : null;
    } catch {
        return null;
    }
}

function shellAssetKind(script, attributes) {
    if (script) {
        return "script";
    }
    const rel = new Set((attributes.get("rel") ?? "").toLowerCase().split(/\s+/));
    const as = (attributes.get("as") ?? "").toLowerCase();
    if (rel.has("stylesheet") && !rel.has("alternate")) {
        return "style";
    }
    if (rel.has("icon") || rel.has("apple-touch-icon")) {
        return "image";
    }
    if (rel.has("preload") && Object.hasOwn(assetTypes, as)) {
        return as;
    }
    if (rel.has("modulepreload") && (!as || as === "script")) {
        return "script";
    }
}

function* declaredShellAssets({ html, url: base }) {
    const tags = html.matchAll(
        /<!--[\s\S]*?-->|<(script|style)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>[\s\S]*?<\/\1\s*>|<link(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi
    );
    for (const match of tags) {
        const [tagText, tag, scriptAttributes, linkAttributes] = match;
        const source =
            linkAttributes ?? (tag?.toLowerCase() === "script" ? scriptAttributes : null);
        if (!source) {
            continue;
        }
        const attributes = new Map();
        let valueRange;
        const attributeName = tag ? "src" : "href";
        for (const attribute of source.matchAll(
            /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
        )) {
            const [raw, name, doubleQuoted, singleQuoted, bare] = attribute;
            const key = name.toLowerCase();
            if (!attributes.has(key)) {
                const value = doubleQuoted ?? singleQuoted ?? bare ?? "";
                attributes.set(key, value);
                if (key === attributeName && value) {
                    const end =
                        match.index + tagText.indexOf(source) + attribute.index + raw.length;
                    valueRange = [end - value.length - (bare === undefined ? 2 : 0), end];
                }
            }
        }
        const value = attributes.get(attributeName);
        const kind = shellAssetKind(tag, attributes);
        const url = kind && valueRange && assetURL(value.replaceAll("&amp;", "&"), base);
        if (url) {
            yield { url, kind, valueRange };
        }
    }
}

function rewriteBootAssets(shell, documentToken) {
    const parts = [];
    let last = 0;
    for (const {
        url,
        valueRange: [start, end],
    } of declaredShellAssets(shell)) {
        const href = `${url}${url.includes("?") ? "&" : "?"}${documentParameter}=${documentToken}`;
        parts.push(
            shell.html.slice(last, start),
            `"${href.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`
        );
        last = end;
    }
    parts.push(shell.html.slice(last));
    return parts.join("");
}

function onlineShellBinding(epoch, { declarations, registryHash }) {
    return { epoch, scope: homepageURL, registryHash, declarations };
}

function matchesDeclaredAssetType(kind, previous) {
    return (
        !previous ||
        kind === previous ||
        destinations(previous).includes(kind) ||
        destinations(kind).includes(previous)
    );
}

function isBootAsset(url, kind, base) {
    return (
        typeof url === "string" &&
        typeof kind === "string" &&
        (kind === "css" || Object.hasOwn(assetTypes, kind)) &&
        assetURL(url, base) === url
    );
}

function bootAssets(base, assets, declarations) {
    const byURL = new Map();
    for (const list of [assets, declarations]) {
        const parsed = !Array.isArray(list);
        let count = 0;
        for (const asset of list) {
            const { url, kind } = asset ?? {};
            const previous = byURL.get(url);
            if (
                (parsed && ++count > maxBootAssets) ||
                !isBootAsset(url, kind, base) ||
                !matchesDeclaredAssetType(kind, previous)
            ) {
                return null;
            }
            byURL.set(url, kind === "css" && previous ? previous : kind);
            if (byURL.size > maxBootAssets) {
                return null;
            }
        }
    }
    return byURL.size
        ? [...byURL.keys()].sort().map((url) => ({ url, kind: byURL.get(url) }))
        : null;
}

function matchesAssetType(response, kind) {
    const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "";
    return destinations(kind).some((destination) => assetTypes[destination].test(mime));
}

async function saveDocumentGrant(cache, prefix, token, grant) {
    await cache.put(prefix + token, jsonResponse(grant));
    const grants = (await cache.keys()).filter((request) => request.url.startsWith(prefix));
    await Promise.all(grants.slice(0, -8).map((grant) => cache.delete(grant)));
}

async function bindGrantedDocument(clientId, key) {
    const owner = await journal.getActiveOwner();
    if (!owner || !isId(key)) {
        return false;
    }
    const { epoch } = owner;
    const old = await priorBinding({ clientId }, epoch);
    if (old) {
        return old.epoch === epoch && old.documentToken === key && (await isCurrentEpoch(epoch));
    }
    const grantKey = cacheKey(epoch, "document", key);
    const grant = await (await getCached(grantKey))?.json();
    if (
        !isId(grant?.generation) ||
        (grant.clientId && grant.clientId !== clientId) ||
        !(await grantedClient(clientId, grant))
    ) {
        return false;
    }
    const { generation } = grant;
    const manifest = await readManifest(epoch, generation);
    if (
        !manifest ||
        manifest.db !== owner.db ||
        manifest.uid !== owner.uid ||
        !(await isCurrentEpoch(epoch))
    ) {
        return false;
    }
    const cache = await caches.open(cacheName);
    await recordOfflineClient(cache, clientId, documentBinding(manifest, key));
    await cache.put(grantKey, jsonResponse({ ...grant, clientId }));
    return true;
}

function versionedBundleKind(url) {
    const path = new URL(url).pathname;
    const name =
        url === self.location.origin + path &&
        /^\/web\/assets\/[0-9a-f]{7}\/([^/]+)$/.exec(path)?.[1];
    if (/^web\.(?:material_symbols_outlined|odoo_ui_icons)\.min\.woff2$/.test(name)) {
        return "font";
    }
    const bundle = /^\w+\.\w+(\.min\.js|(?:\.rtl)?(?:\.autoprefixed)?\.min\.css)$/.exec(name);
    if (bundle) {
        return bundle[1] === ".min.js" ? "script" : "style";
    }
}

function sessionBundleTypes(assets, declarations) {
    const declared = new Set(declarations.map(({ url }) => url));
    const types = new Map();
    for (const { url, kind } of assets) {
        const bundle = versionedBundleKind(url);
        if (
            bundle === "font"
                ? destinations(kind).includes("font")
                : bundle === kind && declared.has(url)
        ) {
            types.set(url, bundle);
        }
    }
    return types;
}

function canCacheAsset(response, { url, kind }, bundleType) {
    const cacheControl = response.headers.get("cache-control") ?? "";
    return (
        response.ok &&
        !response.redirected &&
        response.url === url &&
        matchesAssetType(response, bundleType ?? kind) &&
        !/\b(?:private|no-store)\b/i.test(cacheControl) &&
        (!bundleType || isPublicImmutable(cacheControl))
    );
}

function isPublicImmutable(cacheControl) {
    const directives = cacheControl
        .toLowerCase()
        .split(",")
        .map((value) => value.trim());
    return directives.includes("public") && directives.includes("immutable");
}

async function cacheAsset(cache, epoch, generation, asset, bundles) {
    const bundleType = bundles.get(asset.url);
    const credentials = bundleType ? "same-origin" : "omit";
    const response = await fetch(asset.url, { credentials, redirect: "error" });
    if (!canCacheAsset(response, asset, bundleType)) {
        return false;
    }
    await cache.put(generationKey(epoch, generation, asset.url), response);
    return true;
}

async function reservePrecache(epoch, generation, assets, shell, bundles) {
    const ready = await journal.getBootReadiness(homepageURL, epoch);
    const previous =
        ready?.registryHash === shell.registryHash &&
        (await readReadyManifest(epoch, ready, shell));
    const byURL = new Map(previous ? previous.assets.map((asset) => [asset.url, asset]) : []);
    const entries = [];
    const sources = new Set();
    for (let i = 0; i < assets.length; i += 16) {
        const batch = await Promise.all(
            assets.slice(i, i + 16).map(async (asset) => {
                const saved = byURL.get(asset.url);
                if (saved) {
                    const key = assetKey(epoch, previous.generation, saved);
                    const response = await getCached(key);
                    if (response && canCacheAsset(response, asset, bundles.get(asset.url))) {
                        sources.add(key);
                        return { ...asset, source: saved.source ?? previous.generation };
                    }
                }
                return asset;
            })
        );
        entries.push(...batch);
    }
    preparingGenerations.set(generation, { epoch, sources });
    return { entries, previousGeneration: ready?.generation ?? null };
}

async function precacheShell(
    cache,
    { epoch, generation, assets, resources, clientId, requestId },
    shell
) {
    const bundles = sessionBundleTypes(assets, shell.declarations);
    const { entries, previousGeneration } = await withGenerationState(() =>
        reservePrecache(epoch, generation, assets, shell, bundles)
    );
    const missing = entries.filter((asset) => !asset.source);
    let complete = false;
    try {
        for (let i = 0; i < missing.length; i += 16) {
            if (
                !(await isCurrentEpoch(epoch)) ||
                (await redirectFenceAt(epoch, shell.registryHash))
            ) {
                return null;
            }
            const batch = await Promise.all(
                missing
                    .slice(i, i + 16)
                    .map((asset) =>
                        cacheAsset(cache, epoch, generation, asset, bundles).catch(() => false)
                    )
            );
            if (batch.includes(false)) {
                return null;
            }
        }
        if (
            !(await allResourcesPresent(epoch, generation, entries)) ||
            !(await isCurrentEpoch(epoch))
        ) {
            return null;
        }
        const html = shell.html
            .replace(
                htmlStart,
                `$1 data-odoo-offline-epoch="${epoch}" data-odoo-offline-generation="${generation}"`
            )
            .replace(eagerMenus, "odoo.loadMenusPromise = null;");
        await cache.put(
            generationKey(epoch, generation, "stage"),
            jsonResponse({ clientId, requestId })
        );
        await cache.put(
            generationKey(epoch, generation),
            jsonResponse({
                epoch,
                generation,
                scope: homepageURL,
                db: shell.db,
                uid: shell.uid,
                registryHash: shell.registryHash,
                html,
                headers: shell.headers,
                url: shell.url,
                resources,
                assets: entries,
            })
        );
        complete =
            (await isCurrentEpoch(epoch)) && !(await redirectFenceAt(epoch, shell.registryHash));
        return complete
            ? { generation, resources, registryHash: shell.registryHash, previousGeneration }
            : null;
    } finally {
        await withGenerationState(async () => {
            try {
                if (!complete) {
                    await deleteGeneration(cache, epoch, generation);
                }
            } finally {
                preparingGenerations.delete(generation);
            }
        });
    }
}

async function deleteGeneration(cache, epoch, generation) {
    const prefix = `${cacheKey(epoch, "generation", generation)}/`;
    const keys = await cache.keys();
    await Promise.all(
        keys.filter(({ url }) => url.startsWith(prefix)).map((key) => cache.delete(key))
    );
}

async function isCurrentEpoch(epoch) {
    return (
        (await journal.getActiveOwner())?.epoch === epoch &&
        !(await journal.isOfflineShellRetired(epoch)) &&
        !endingEpochs.has(epoch)
    );
}

async function retireClientBindings(epoch) {
    await Promise.allSettled(
        scopes.map(async (scope) => {
            const name = journal.offlineCacheName(scope);
            if (!(await caches.has(name))) {
                return;
            }
            const cache = await caches.open(name);
            await Promise.allSettled(
                (
                    await cache.keys()
                )
                    .filter(({ url }) => url.startsWith(clientPrefix))
                    .map(async (key) => {
                        const binding = await (await cache.match(key))?.json().catch(() => null);
                        if (binding?.epoch === epoch && binding.generation) {
                            await cache.put(key, jsonResponse({ epoch, offline: true }));
                        }
                    })
            );
        })
    );
}

async function notifyWindows(message) {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    await Promise.allSettled(windows.map(async (client) => client.postMessage(message)));
}

async function broadcastEnd(message) {
    if (self.BroadcastChannel) {
        const channel = new BroadcastChannel("odoo-offline-scope");
        try {
            channel.postMessage(message);
        } finally {
            channel.close();
        }
    }
}

async function relayEnded(epoch) {
    redirectStates.delete(epoch);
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
    const message = { type: "offline_owner_ended", epoch };
    await Promise.allSettled([
        journal.clearOfflineShell(epoch),
        retireClientBindings(epoch),
        notifyWindows(message),
        broadcastEnd(message),
    ]);
}

async function endEpoch(epoch, handoff, provenExpired = false) {
    if (!epoch) {
        return;
    }
    endingEpochs.set(epoch, (endingEpochs.get(epoch) ?? 0) + 1);
    try {
        const ended = await journal.endOwner(epoch, handoff);
        if (ended === null) {
            await journal.retireOfflineShell(epoch).catch(() => null);
        }
        if (
            ended !== false ||
            (handoff === "signed_out" && (await journal.confirmSignOut(epoch, provenExpired)))
        ) {
            await relayEnded(epoch);
        }
    } finally {
        const remaining = endingEpochs.get(epoch) - 1;
        if (remaining) {
            endingEpochs.set(epoch, remaining);
        } else {
            endingEpochs.delete(epoch);
        }
    }
}

const offlineMessages = {
    offline_owner: ({ state }) => ["active", "ended"].includes(state),
    offline_owner_ended: () => true,
    offline_session: ({ requestId, sessionInfo }) => isId(requestId) && isSessionCopy(sessionInfo),
    offline_precache_settled: ({ requestId, generation }) => isId(requestId) && isId(generation),
    offline_precache: ({ requestId }) => isId(requestId),
};

function hasPrecacheInventory({ assets, urls, generation }) {
    return (
        (urls === undefined || isResourceList(urls)) &&
        (assets === undefined
            ? generation === undefined && urls !== undefined
            : isResourceList(assets) && (generation === undefined || isId(generation)))
    );
}

function isOfflineMessage({ source, data }) {
    return (
        source?.type === "window" &&
        new URL(source.url).origin === self.location.origin &&
        isId(data?.epoch) &&
        typeof data.type === "string" &&
        Object.hasOwn(offlineMessages, data.type) &&
        offlineMessages[data.type](data)
    );
}

function isSessionCopy(info) {
    return (
        info &&
        Object.getPrototypeOf(info) === Object.prototype &&
        typeof info.db === "string" &&
        Number.isSafeInteger(info.uid) &&
        info.uid > 0 &&
        typeof info.registry_hash === "string" &&
        !Object.hasOwn(info, "browser_cache_secret")
    );
}

function equalSessionValue(page, server) {
    if (Object.is(page, server)) {
        return true;
    }
    if (
        !page ||
        !server ||
        typeof page !== "object" ||
        typeof server !== "object" ||
        Object.getPrototypeOf(page) !== Object.getPrototypeOf(server)
    ) {
        return false;
    }
    const keys = Object.keys(page);
    return (
        (!Array.isArray(page) || page.length === server.length) &&
        keys.length === Object.keys(server).length &&
        keys.every((key) => Object.hasOwn(server, key) && equalSessionValue(page[key], server[key]))
    );
}

function verifySessionCopy(copy, trusted) {
    return Object.entries(copy).every(
        ([key, value]) => Object.hasOwn(trusted, key) && equalSessionValue(value, trusted[key])
    );
}

function matchesShellOwner(candidate, db, uid, epoch) {
    return (
        candidate &&
        candidate.db === db &&
        candidate.uid === uid &&
        (!candidate.priorEpoch || candidate.priorEpoch === epoch)
    );
}

async function bindShell(source, owner, sessionInfo) {
    const { epoch, db, uid } = owner;
    let candidate = await candidates.get(source.id);
    if (!candidate && !sessionInfo) {
        return null;
    }
    const saved = await priorBinding({ clientId: source.id }, epoch);
    if (saved && (saved.epoch !== epoch || hasOfflineBinding(saved))) {
        return null;
    }
    if (!candidate && sessionInfo && !(await redirectFenceAt(epoch, sessionInfo.registry_hash))) {
        const response = await fetch(source.url, { cache: "no-store", redirect: "error" });
        if (!response.redirected && response.url) {
            candidate = await readShell(response, owner);
        }
    }
    if (!matchesShellOwner(candidate, db, uid, epoch)) {
        return null;
    }
    if (sessionInfo && !verifySessionCopy(sessionInfo, candidate.sessionInfo)) {
        return null;
    }
    if (!(await isCurrentEpoch(epoch)) || (await redirectFenceAt(epoch, candidate.registryHash))) {
        return null;
    }
    const binding = onlineShellBinding(epoch, candidate);
    const unchanged = equalSessionValue(saved, binding);
    candidate.priorEpoch = epoch;
    if (unchanged && !sessionInfo) {
        return null;
    }
    const cache = await caches.open(cacheName);
    if (!unchanged) {
        await cache.put(clientKey(source.id), jsonResponse(binding));
        await reapClients(cache, source.id).catch(() => null);
    }
    if (sessionInfo) {
        candidate = {
            ...candidate,
            html: writeSession(candidate.html, { ...candidate.sessionInfo, ...sessionInfo }),
        };
    }
    return { cache, candidate };
}

const sessionRequestKey = (clientId, epoch, requestId) => `${clientId}:${epoch}:${requestId}`;

async function preparePrecache(source, url, { epoch, assets, urls, requestId }) {
    const key = sessionRequestKey(source.id, epoch, requestId);
    const sessionInfo = sessions.get(key);
    sessions.delete(key);
    const owner = await journal.getActiveOwner();
    if (owner?.epoch !== epoch) {
        return null;
    }
    if (!isInsideScope(url) || isDebugAssets(url) || !matchesDatabase(url, owner.db)) {
        return null;
    }
    if (!sessionInfo) {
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
    if (!binding) {
        return null;
    }
    const shell = binding.candidate;
    const inventory = bootAssets(shell.url, assets ?? [], shell.declarations);
    if (
        !inventory ||
        (!assets && !urls.every((url) => inventory.some((asset) => asset.url === url)))
    ) {
        return null;
    }
    const resources = inventory.map(({ url }) => url);
    const generation = journal.randomUUID();
    return precacheShell(
        binding.cache,
        { epoch, generation, assets: inventory, resources, clientId: source.id, requestId },
        shell
    );
}

async function verifyPrecache(source, url, { epoch, generation, assets }) {
    const owner = await journal.getActiveOwner();
    if (
        owner?.epoch !== epoch ||
        !isInsideScope(url) ||
        isDebugAssets(url) ||
        !matchesDatabase(url, owner.db)
    ) {
        return null;
    }
    const ready = await journal.getBootReadiness(homepageURL, epoch);
    if (ready && ready.generation !== generation) {
        return null;
    }
    const [binding, manifest] = await Promise.all([
        Promise.resolve(candidates.get(source.id)).then(() =>
            priorBinding({ clientId: source.id }, epoch)
        ),
        ready ? readReadyManifest(epoch, ready, owner) : readManifest(epoch, generation),
    ]);
    if (!manifest || binding?.epoch !== epoch || binding.denied) {
        return null;
    }
    let current;
    if (binding.generation === generation) {
        if (
            assets.length ||
            manifest.db !== owner.db ||
            manifest.uid !== owner.uid ||
            !sameResources(binding.resources, manifest.resources) ||
            (await readClientBinding(source.id, homepageURL))?.generation !== generation
        ) {
            return null;
        }
        current = manifest.assets;
    } else {
        if (
            !ready ||
            binding.scope !== homepageURL ||
            hasOfflineBinding(binding) ||
            binding.registryHash !== manifest.registryHash ||
            !isResourceList(binding.declarations)
        ) {
            return null;
        }
        current = bootAssets(source.url, assets, binding.declarations);
    }
    if (
        !sameResources(
            current?.map(({ url }) => url),
            manifest.resources
        ) ||
        !(await allResourcesPresent(epoch, generation, manifest.assets, current)) ||
        (await journal.getBootReadiness(homepageURL, epoch))?.generation !== ready?.generation ||
        !(await isCurrentEpoch(epoch)) ||
        (await redirectFenceAt(epoch, manifest.registryHash))
    ) {
        return null;
    }
    return {
        generation,
        registryHash: manifest.registryHash,
        resources: manifest.resources,
        previousGeneration: ready?.generation ?? null,
    };
}

function settlePrecache(clientId, { epoch, generation, requestId }) {
    return withGenerationState(async () => {
        const cache = await caches.open(cacheName);
        const key = generationKey(epoch, generation, "stage");
        const stage = await (await cache.match(key))?.json();
        if (stage?.clientId === clientId && stage.requestId === requestId) {
            await cache.delete(key);
        }
        await reapCache(cache, clientId);
    });
}

async function handleOfflineMessage(event) {
    if (!isOfflineMessage(event)) {
        return;
    }
    const { source, data, ports } = event;
    const { type, epoch, state, requestId } = data;
    if (type === "offline_owner_ended" || (type === "offline_owner" && state === "ended")) {
        if (
            (await journal.isInactiveEpoch(epoch)) ||
            (await journal.isOfflineShellRetired(epoch))
        ) {
            await relayEnded(epoch);
        }
        return;
    }
    const url = new URL(source.url);
    if (type === "offline_precache") {
        const precache = data.generation === undefined ? preparePrecache : verifyPrecache;
        const valid = hasPrecacheInventory(data);
        if (!valid) {
            sessions.delete(sessionRequestKey(source.id, epoch, requestId));
        }
        const result = valid && (await precache(source, url, data).catch(() => null));
        (ports[0] || source).postMessage({
            type: "offline_precache_ack",
            scope: homepageURL,
            epoch,
            requestId,
            ready: Boolean(result),
            resources: [],
            ...result,
        });
    } else if (isInsideScope(url) && type === "offline_session") {
        const key = sessionRequestKey(source.id, epoch, requestId);
        const entry = { clientId: source.id, epoch, value: data.sessionInfo };
        sessions.set(key, entry);
        if (sessions.size > 8) {
            sessions.delete(sessions.keys().next().value);
        }
        if (!(await isCurrentEpoch(epoch)) && sessions.get(key) === entry) {
            sessions.delete(key);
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
