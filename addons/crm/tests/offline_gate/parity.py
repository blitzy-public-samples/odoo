# Part of Odoo. See LICENSE file for full copyright and licensing details.

import hashlib
import io
import json
import math
import random
import re
import statistics
import time
from collections import Counter, defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from inspect import Parameter, signature
from itertools import pairwise
from pathlib import Path
from subprocess import CalledProcessError, TimeoutExpired
from tarfile import TarError
from urllib.parse import urlencode

from cdp_client import (
    DEPLOY_BUNDLE,
    ChromeSession,
    ChromeStartupError,
    DevToolsError,
    Viewport,
    equality_token,
)
from fixtures import PIN, FixtureDatabase, FixtureEvidenceError, GateFixtures
from pg_observer import PgObserver
from PIL import Image, ImageChops
from psycopg2 import OperationalError

try:
    from websocket import WebSocketException
except ModuleNotFoundError as error:
    if error.name != 'websocket':
        raise
    _WEBSOCKET_FAILURES = ()
else:
    _WEBSOCKET_FAILURES = (WebSocketException,)

CONFIGURATIONS = ('crm', 'dependents')
SAMPLES = 30
RESAMPLES = 10_000
SEED = 148
IDLE_SECONDS = 0.25
SETTLE_SECONDS = 30
_STATIC = re.compile(r'^/(?:web/assets/|[\w]+/static/)[^/].*')
_SQL_TOKEN = re.compile(r"'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"|\$[a-zA-Z_]*\$|[a-zA-Z_][\w$]*|\d+(?:\.\d+)?|[^\s]")
_OFFLINE_ROUTE = re.compile(r'^/crm/offline(?:/|$)')
_PRIME_FIELDS = {
    'crm.stage': ['id', 'name', 'sequence', 'is_won', 'team_ids'],
    'crm.lost.reason': ['id', 'name'],
    'res.users': ['id', 'display_name'],
}
_BODY_KINDS = {'binary', 'form', 'html', 'json', 'text'}
_WORKER_SCRIPT = '/web/service-worker.js'
_MENU_ROUTE = '/web/webclient/load_menus'
_MARKERS = ('viewButtonMarker', 'stageMarker', 'quickAddMarker', 'noteMarker', 'activityDoneMarker',
            'isDegradedCrmAction')
_JOURNAL_KEY_SLOTS = ('readKey', 'queueKey', 'wrappedKey', 'recoveryKey', 'revision', 'mappingKey')
_PROBE = r'''(() => {
    if (globalThis.__crmGateProbe) return;
    globalThis.__crmGateProbe = true;
    const clock = () => performance.timeOrigin + performance.now();
    const emit = (type, data) => __crmGateEvent(JSON.stringify({type, at: clock(), ...data}));
    const rootScope = '/odoo';
    const lineage = data => ({epoch: data?.epoch, request: data?.requestId, scope: data?.scope});
    const readiness = kind => async function (native, args) {
        const start = clock();
        const result = await native.apply(this, args);
        emit('shell-readiness', {...lineage(args[0]), kind, start, success: result === true});
        return result;
    };
    function wrap(object, name, operation) {
        const native = object?.[name];
        if (typeof native !== 'function') return;
        object[name] = function (...args) { return operation.call(this, native, args); };
    }
    const txStarts = new WeakMap();
    wrap(IDBDatabase.prototype, 'transaction', function (native, args) {
        const tx = native.apply(this, args);
        if (this.name === 'offline_queue' && tx.mode === 'readwrite') txStarts.set(tx, clock());
        return tx;
    });
    const journalKeySlots = JOURNAL_KEY_SLOTS;
    const logoutOwners = new WeakMap();
    const logoutLineages = new Map();
    let logoutTransactions = 0;
    const epochPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    function isPrefixRange(key, ...prefix) {
        if (Object.prototype.toString.call(key) !== '[object IDBKeyRange]') return false;
        const {lower, upper, lowerOpen, upperOpen} = key;
        return lowerOpen === false && upperOpen === true &&
            Array.isArray(lower) && lower.length === prefix.length &&
            Array.isArray(upper) && upper.length === prefix.length + 1 &&
            Array.isArray(upper.at(-1)) && upper.at(-1).length === 0 &&
            prefix.every((part, index) => lower[index] === part && upper[index] === part);
    }
    function logoutCleanupKind(store, key, owner) {
        if (!owner) return null;
        if (store === 'scope') {
            if (isPrefixRange(key, 'boot', owner.epoch)) return 'boot-prefix';
            if (isPrefixRange(key, 'intake', owner.epoch)) return 'intake-prefix';
            if (Array.isArray(key) && key.length === 2 && key[0] === 'sender-hold' && key[1] === owner.epoch) {
                return 'sender-hold';
            }
        }
        return store === 'placeholders' && isPrefixRange(key, owner.db, owner.uid) ? 'owner-prefix' : null;
    }
    function offlineCacheAddress(store, op, key) {
        if (!['put', 'clear'].includes(op) || typeof document === 'undefined') return null;
        const modules = globalThis.odoo?.loader?.modules;
        const db = modules?.get('@web/session')?.session.db;
        const user = modules?.get('@web/core/user')?.user;
        const uid = user?.userId;
        if (typeof db !== 'string' || !db || !Number.isSafeInteger(uid) || uid < 1) return null;
        const scope = modules.get('@web/core/offline/offline_scope');
        const owner = scope?.getBoundOfflineOwner();
        if (scope && (owner?.state !== 'active' || owner.db !== db || owner.uid !== uid ||
            typeof owner.epoch !== 'string' || !epochPattern.test(owner.epoch))) return null;
        const suffix = scope ? `:${JSON.stringify([db, uid, owner.epoch])}:` : '';
        try {
            for (const logical of ['visited-ui-items', 'visited-ui-items-debug']) {
                if (store !== logical + suffix) continue;
                if (op === 'clear') return {uid, logical, key: null};
                if (typeof key !== 'string') return null;
                const {action, viewType, resId} = JSON.parse(key);
                const visit = {action, viewType, resId};
                if (!Number.isSafeInteger(action) || typeof viewType !== 'string' || !viewType ||
                    (resId !== undefined && !Number.isSafeInteger(resId)) ||
                    key !== JSON.stringify(scope ? {db, uid, ...visit} : visit)) return null;
                return {uid, logical, key: JSON.stringify(visit)};
            }
            const prefix = 'many2x_' + suffix;
            if (!store.startsWith(prefix)) return null;
            const companies = user.context.allowed_company_ids;
            if (!Array.isArray(companies) || !companies.length ||
                !companies.every(id => Number.isSafeInteger(id) && id > 0)) return null;
            const tail = store.slice(prefix.length);
            const model = scope ? JSON.parse(tail)?.[0] : tail;
            if (typeof model !== 'string' || !/^[a-z_][a-z0-9_.]*$/.test(model) ||
                (scope && tail !== JSON.stringify([model, companies])) ||
                (op === 'put' && !Number.isSafeInteger(key))) return null;
            return {uid, logical: 'many2x_' + model, companies, key: op === 'clear' ? null : key};
        } catch (error) {
            if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
            return null;
        }
    }
    for (const op of ['add', 'put', 'delete', 'clear']) {
        wrap(IDBObjectStore.prototype, op, function (native, args) {
            const request = native.apply(this, args);
            const db = this.transaction.db.name;
            const store = this.name;
            const key = op === 'delete' ? args[0] : (args[1] ?? args[0]?.key);
            let kind = null;
            if (Array.isArray(key)) {
                if (db === 'offline_queue' && store === 'scope') {
                    const [namespace, , , slot] = key;
                    const scopeKey = namespace === 'boot' || (namespace === 'active' && key.length === 1);
                    kind = namespace === 'key' ? (journalKeySlots.includes(slot) ? slot : null) :
                        (scopeKey ? namespace : null);
                } else {
                    kind = db === 'crm_offline' ? key[4] : store === 'scope' ? key[0] : key[2];
                }
            }
            if (!['active', ...journalKeySlots, 'boot', 'pipeline', 'latestPipeline',
                  'lead', 'history', 'snapshot', 'readiness'].includes(kind)) kind = null;
            const state = kind === 'active' && ['active', 'ended'].includes(args[0]?.state) ? args[0].state : null;
            let logoutHandoff = {};
            if (db === 'offline_queue' && store === 'scope' && op === 'put' && state === 'ended') {
                const {db: ownerDb, uid, epoch, handoff} = args[0];
                if (['logout_pending', 'signed_out'].includes(handoff) &&
                    typeof ownerDb === 'string' && ownerDb && Number.isSafeInteger(uid) && uid > 0 &&
                    typeof epoch === 'string' && epochPattern.test(epoch)) {
                    const owner = JSON.stringify([ownerDb, uid, epoch]);
                    if (!logoutLineages.has(owner)) logoutLineages.set(owner, logoutLineages.size + 1);
                    const logoutLineage = logoutLineages.get(owner);
                    logoutHandoff = {handoff, logout_lineage: logoutLineage};
                    if (handoff === 'logout_pending') {
                        const tx = this.transaction;
                        if (!logoutOwners.has(tx)) {
                            const logout_tx = ++logoutTransactions;
                            logoutOwners.set(tx, {db: ownerDb, uid, epoch, logout_lineage: logoutLineage, logout_tx});
                            tx.addEventListener('complete', event => {
                                if (event.isTrusted) emit('logout-commit', {
                                    logout_tx, logout_lineage: logoutLineage, durability: tx.durability,
                                });
                            }, {capture: true, once: true});
                        }
                        logoutHandoff.logout_tx = logoutOwners.get(tx).logout_tx;
                    }
                }
            }
            const cleanupOwner = db === 'offline_queue' && op === 'delete' ? logoutOwners.get(this.transaction) : null;
            const cleanupKind = logoutCleanupKind(store, key, cleanupOwner);
            if (cleanupKind === 'intake-prefix') {
                const {logout_tx, logout_lineage} = cleanupOwner;
                logoutHandoff = {logout_tx, logout_lineage};
            }
            const shellKey = kind === 'boot' && db === 'offline_queue' && store === 'scope'
                ? {epoch: key[1], scope: key[2]}
                : kind === 'readiness' && db === 'crm_offline' && store === 'records'
                    ? {epoch: key[2], scope: key[5]} : {};
            const offlineAddress = db === 'offline' ? offlineCacheAddress(store, op, key) : undefined;
            emit('idb', {db, store, op, kind: cleanupKind ?? kind, state, ...shellKey, ...logoutHandoff, offlineAddress,
                         boot: performance.timeOrigin});
            if (db === 'offline_queue' && store === 'queue' && op === 'add') {
                const tx = this.transaction;
                tx.addEventListener('complete', () => emit('intake', {
                    operation: args[0].key, durability: tx.durability, start: txStarts.get(tx),
                }), {once: true});
            }
            return request;
        });
    }
    const seenCaches = new WeakSet();
    let storage;
    function watchCache(cache, name) {
        if (seenCaches.has(cache)) return;
        seenCaches.add(cache);
        for (const op of ['put', 'delete', 'add', 'addAll']) {
            wrap(cache, op, function (native, args) {
                const requests = op === 'addAll' ? args[0] : [args[0]];
                const urls = Array.from(requests, request => new URL(request.url || request, location.href));
                const keys = urls.map(url => {
                    const match = url.pathname.match(/^\/\.odoo-offline-worker\/v1\/([^/]+)\/(\w+)(?:\/(.*))?$/);
                    const tail = match?.[2] === 'asset' && match[3] ? decodeURIComponent(match[3]) : null;
                    return {epoch: match?.[1], kind: match?.[2] || 'legacy', url: tail || (match ? null : url.href)};
                });
                const source = /\bat (precacheShell|cacheAsset|bindShell|saveCandidate)\b/.exec(new Error().stack)?.[1];
                emit('cache', {op, cache: name, kinds: keys.map(key => key.kind), source,
                               epoch: keys.length === 1 ? keys[0].epoch : undefined,
                               urls: keys.flatMap(key => key.url ? [key.url] : [])});
                return native.apply(this, args);
            });
        }
    }
    function watchCacheStorage() {
        const current = globalThis.caches;
        if (!current || current === storage) return;
        storage = current;
        wrap(storage, 'open', async function (native, args) {
            const cache = await native.apply(this, args);
            watchCache(cache, args[0]);
            return cache;
        });
        wrap(storage, 'delete', function (native, args) {
            emit('cache-delete', {cache: args[0]});
            return native.apply(this, args);
        });
    }
    if (typeof document === 'undefined') {
        for (const stage of ['install', 'activate']) addEventListener(stage, () => {
            watchCacheStorage();
            emit('worker-' + stage, {});
        });
        addEventListener('fetch', watchCacheStorage);
        addEventListener('message', event => {
            watchCacheStorage();
            if (event.data?.type === 'offline_precache' && event.source?.type === 'window') {
                emit('worker-precache', lineage(event.data));
            }
        });
        wrap(globalThis.MessagePort?.prototype, 'postMessage', function (native, args) {
            const data = args[0];
            if (data?.type === 'offline_precache_ack') {
                emit('worker-precache-ack', {...lineage(data), success: data.ready === true});
            }
            return native.apply(this, args);
        });
        wrap(globalThis, 'fetch', function (native, args) {
            const url = new URL(args[0].url || args[0], location.href);
            emit('worker-fetch', {precache: /\bat cacheAsset\b/.test(new Error().stack), urls: [url.href]});
            return native.apply(this, args);
        });
        return;
    }
    watchCacheStorage();
    wrap(globalThis, 'fetch', function (native, args) {
        const [path, options] = args;
        if (options?.method !== 'POST' || typeof path !== 'string' || path.split('?')[0] !== '/web/session/logout') {
            return native.apply(this, args);
        }
        const start = clock();
        const request = native.apply(this, args);
        emit('logout-start', {start});
        request.then(response => {
            const final = response.url && new URL(response.url);
            const local = final && final.origin === location.origin && final.pathname !== '/web/session/logout';
            emit('logout-response', {start, status: response.status, urls: response.redirected && local ? [final.href] : []});
        }, () => emit('logout-response', {start, status: 0, urls: []}));
        return request;
    });
    let capturing;
    wrap(globalThis, 'requestIdleCallback', function (native, args) {
        const [callback, ...options] = args;
        const method = capturing;
        if (!method && callback.name !== 'registerOnlineOwner') return native.apply(this, args);
        return native.call(this, deadline => {
            emit(method ? 'crm-capture' : 'owner-idle', {method, boot: performance.timeOrigin});
            return callback(deadline);
        }, ...options);
    });
    if (PHONE_REPLAY) {
        const guarded = new WeakMap();
        let last;
        wrap(XMLHttpRequest.prototype, 'open', function (native, args) {
            const url = new URL(args[1], location.href);
            if (args[0] === 'POST' && url.origin === location.origin && url.pathname.startsWith('/crm/offline/call_kw/')) {
                guarded.set(this, url.href);
            }
            return native.apply(this, args);
        });
        wrap(XMLHttpRequest.prototype, 'send', function (native, args) {
            if (guarded.has(this)) last = [guarded.get(this), args[0]];
            return native.apply(this, args);
        });
        window.__crmGateRepeatGuard = async () => {
            if (!last) return false;
            const [url, body] = last;
            last = null;
            const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body});
            return Boolean(response.ok && (await response.json()).result?.offline_applied);
        };
    }
    wrap(globalThis.ServiceWorker?.prototype, 'postMessage', function (native, args) {
        const data = args[0];
        if (['offline_owner', 'offline_session', 'offline_precache'].includes(data?.type)) {
            emit('worker-message', {...lineage(data), message: data.type, ended: data.state === 'ended',
                                    scope: location.pathname === rootScope || location.pathname.startsWith(rootScope + '/')
                                        ? rootScope : null,
                                    urls: [this.scriptURL, ...(Array.isArray(data.urls) ? data.urls : [])]});
        }
        return native.apply(this, args);
    });
    wrap(globalThis.ServiceWorkerContainer?.prototype, 'register', async function (native, args) {
        const start = clock();
        const registration = await native.apply(this, args);
        emit('worker-register', {start, urls: [new URL(args[0], location.href).href]});
        return registration;
    });
    wrap(Map.prototype, 'set', function (native, args) {
        const [name, exports] = args;
        if (name === '@web/webclient/menus/menu_service' && exports?.menuService) {
            wrap(exports.menuService, 'start', async function (method, values) {
                const start = clock();
                const service = await method.apply(this, values);
                emit('menu-ready', {start});
                return service;
            });
        } else if (name === '@web/core/offline/offline_scope') {
            wrap(exports, 'setOfflineBootReady', readiness('boot'));
        } else if (name === '@crm/offline/crm_offline_store') {
            wrap(exports, 'openCrmOfflineStore', async function (method, values) {
                const store = await method.apply(this, values);
                wrap(store, 'saveReadiness', readiness('readiness'));
                return store;
            });
        } else if (name === '@crm/offline/crm_offline_service' && exports?.crmOfflineService) {
            wrap(exports.crmOfflineService, 'start', function (method, values) {
                const service = method.apply(this, values);
                emit('marker-probe', {});
                wrap(service, 'capture', function (capture, parameters) {
                    const method = parameters[0];
                    const previous = capturing;
                    capturing = ['savePipeline', 'saveLead', 'saveHistory'].includes(method) ? method : undefined;
                    try {
                        return capture.apply(this, parameters);
                    } finally {
                        capturing = previous;
                    }
                });
                for (const marker of MARKERS) {
                    wrap(service, marker, function (read, argv) {
                        emit('marker', {marker});
                        return read.apply(this, argv);
                    });
                }
                return service;
            });
        }
        return native.apply(this, args);
    });
})()'''.replace('MARKERS', json.dumps(_MARKERS)).replace('JOURNAL_KEY_SLOTS', json.dumps(_JOURNAL_KEY_SLOTS))


class EvidenceError(RuntimeError):
    """No pass can be inferred from an incomplete observation."""


class ParitySetupFailure(RuntimeError):
    """The parity fixture failed an explicit setup check."""


_UNAVAILABLE = (CalledProcessError, TimeoutExpired, DevToolsError, EvidenceError, TimeoutError)
_RUN_FAILURES = (ParitySetupFailure, FixtureEvidenceError, ChromeStartupError, OSError, TarError,
                 OperationalError, *_WEBSOCKET_FAILURES)


@dataclass(frozen=True)
class _Masked:
    value_type: type


def derive_aa_masks(first, second):
    """Return paths to typed leaves that differ between the two controls."""
    masks = {}

    def visit(left, right, path):
        if type(left) is not type(right) or _same(left, right):
            return
        if isinstance(left, dict):
            for key in (key for key in left if key in right):
                visit(left[key], right[key], (*path, key))
        elif isinstance(left, (list, tuple)):
            if len(left) == len(right):
                for index, (a, b) in enumerate(zip(left, right)):
                    visit(a, b, (*path, index))
        else:
            masks[path] = _Masked(type(left))

    visit(first, second, ())
    return masks


def apply_masks(value, masks):
    """Mask only recorded leaves of the same type, without changing shape."""
    def visit(item, path):
        if isinstance(item, dict):
            return {key: visit(child, (*path, key)) for key, child in item.items()}
        if isinstance(item, (list, tuple)):
            return type(item)(visit(child, (*path, index)) for index, child in enumerate(item))
        mask = masks.get(path)
        return mask if mask and type(item) is mask.value_type else item

    return visit(value, ())


def _json(value):
    return json.dumps(value, sort_keys=True, default=str, separators=(',', ':'))


def _digest(value):
    return hashlib.sha256(_json(value).encode()).hexdigest()


def _shape(value):
    if isinstance(value, dict):
        return {key: _shape(child) for key, child in value.items()}
    if isinstance(value, (list, tuple)):
        return [_shape(child) for child in value]
    if isinstance(value, str):
        return {'type': 'str', 'digest': _digest(value)}
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return {'type': type(value).__name__, 'digest': _digest(value)}


def _pixel_mask(first, second):
    with Image.open(io.BytesIO(first)) as a, Image.open(io.BytesIO(second)) as b:
        if a.size != (1920, 1080) or a.size != b.size:
            message = 'The screenshot pair does not share the desktop viewport.'
            raise EvidenceError(message)
        rgb = ImageChops.difference(a.convert('RGB'), b.convert('RGB'))
    r, g, blue = rgb.split()
    return ImageChops.lighter(ImageChops.lighter(r, g), blue).point([0] + [255] * 255)


def _pixel_delta(first, branch, mask):
    with Image.open(io.BytesIO(branch)) as image:
        if image.size != mask.size:
            image.load()
            return {'different_dimensions': True}
    changes = _pixel_mask(first, branch)
    missed = ImageChops.subtract(changes, mask)
    return {'compared': mask.width * mask.height, 'masked': mask.histogram()[255],
            'changed': changes.histogram()[255], 'unmasked': missed.histogram()[255]}


def _pixel_verdict(pixels):
    if not isinstance(pixels, dict):
        return 'unverified'
    if pixels.get('different_dimensions') is True:
        return 'failed'
    total, mask, changed, unmasked = (pixels.get(name) for name in ('compared', 'masked', 'changed', 'unmasked'))
    if (any(type(value) is not int for value in (total, mask, changed, unmasked))
            or total != 1920 * 1080 or not 0 <= mask < total or not 0 <= unmasked <= total - mask
            or not 0 <= changed - unmasked <= mask):
        return 'unverified'
    return 'failed' if unmasked else 'passed'


def _same(left, right):
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(_same(value, right[key]) for key, value in left.items())
    if isinstance(left, (list, tuple)):
        return len(left) == len(right) and all(_same(a, b) for a, b in zip(left, right))
    return left == right


def _matched_mask(left, right, maskable):
    masks = {path: marker for path, marker in derive_aa_masks(left, right).items() if maskable(path)}
    return masks if _same(apply_masks(left, masks), apply_masks(right, masks)) else None


def _pair_leftovers(first, second, maskable):
    remaining = list(second)
    result = []
    for left in first:
        choices = [(len(mask), index, mask) for index, right in enumerate(remaining)
                   if (mask := _matched_mask(left, right, maskable)) is not None]
        if not choices:
            return None
        size, index, masks = min(choices)
        if any(other_size == size and (remaining[other] != remaining[index] or other_mask != masks)
               for other_size, other, other_mask in choices if other != index):
            return None
        result.append((left, masks))
        remaining.pop(index)
    return result


def _bag_masks(first, second, identity, maskable):
    grouped = defaultdict(lambda: ([], []))
    for index, rows in enumerate((first, second)):
        for row in rows:
            grouped[identity(row)][index].append(row)
    slots = {}
    for key, (left, right) in grouped.items():
        if len(left) != len(right):
            return None
        other = defaultdict(list)
        for row in right:
            other[_json(row)].append(row)
        exact, unmatched = [], []
        for row in left:
            matches = other[_json(row)]
            if matches:
                exact.append((row, {}))
                matches.pop()
            else:
                unmatched.append(row)
        derived = _pair_leftovers(unmatched, [row for group in other.values() for row in group], maskable)
        if derived is None:
            return None
        slots[key] = exact + derived
    return slots


def _bag_delta(slots, rows, identity):
    grouped = defaultdict(list)
    for row in rows:
        grouped[identity(row)].append(row)
    matched_count = 0
    for key, expected in slots.items():
        actual = grouped[key]
        occupied = {}

        def match(slot, seen):
            value, masks = expected[slot]
            masked = apply_masks(value, masks)
            for index, candidate in enumerate(actual):
                if index in seen or not _same(masked, apply_masks(candidate, masks)):
                    continue
                seen.add(index)
                if index not in occupied or match(occupied[index], seen):
                    occupied[index] = slot
                    return True
            return False

        matched_count += sum(match(slot, set()) for slot in range(len(expected)))
    return {'missing': sum(map(len, slots.values())) - matched_count, 'extra': len(rows) - matched_count}


def _interval(differences, rng):
    count = len(differences)
    medians = sorted(statistics.median(rng.choices(differences, k=count)) for _ in range(RESAMPLES))
    return [medians[math.floor((RESAMPLES - 1) * q)] for q in (.025, .975)]


def timing_verdict(pin, control, branch, *, seed=SEED):
    """Compare paired timings in milliseconds against the pinned resolution."""
    if not pin or len(pin) != len(control) or len(pin) != len(branch):
        message = 'Supply one pinned, control and branch timing for each pair.'
        raise ValueError(message)
    if any(not math.isfinite(value) or value < 0 for series in (pin, control, branch) for value in series):
        message = 'Supply finite, nonnegative timings in milliseconds.'
        raise ValueError(message)
    aa = [b - a for a, b in zip(pin, control)]
    ab = [b - a for a, b in zip(pin, branch)]
    rng = random.Random(seed)
    resolution, interval = _interval(aa, rng), _interval(ab, rng)
    verdict = 'failed' if interval[0] > 0 else 'passed' if interval[1] <= resolution[1] else 'unverified'
    return {'verdict': verdict, 'samples': len(pin), 'median_delta_ms': statistics.median(ab),
            'interval_ms': interval, 'aa_median_delta_ms': statistics.median(aa), 'aa_interval_ms': resolution}


@dataclass
class ParityTarget:
    """An isolated, running server and browser restored from the common dump."""

    fixtures: GateFixtures
    database: FixtureDatabase
    chrome: ChromeSession
    observer: PgObserver
    read_sql: Callable[[], Sequence[str]]
    revision: str
    dump_id: str
    server_options: Sequence[str]
    machine: str
    label: str
    command_records: dict = field(default_factory=dict)
    cost_probe: Callable[[], dict] | None = None


@dataclass
class _Step:
    page: list
    sql: list
    state: dict
    dom: dict
    png: bytes
    worker: list
    storage: list
    timings: dict
    incomplete: list = field(default_factory=list)


def _sql_row(statement):
    return tuple(('literal', token) if token.startswith("'") or token[0].isdigit() else ('syntax', token)
                 for token in _SQL_TOKEN.findall(statement))


def _sql_identity(row):
    return tuple(None if kind == 'literal' else value for kind, value in row)


def _path(row):
    path = row.get('url', {}).get('path')
    return path if isinstance(path, str) else ''


def _asset(row):
    return DEPLOY_BUNDLE.fullmatch(_path(row)) if row['method'] == 'GET' else None


def _transport(row, bundles=None):
    value = {key: row[key] for key in ('method', 'url', 'status', 'state', 'post', 'body', 'network_error') if key in row}
    bundles = bundles or {}
    if _path(row) in bundles and _asset(row):
        return None
    if (body := row.get('body', {})).get('kind') == 'html' and 'parts' in body:
        value['body'] = body | {'parts': [({'asset': bundles.get(part['asset'], part['asset'])}
                                          if 'asset' in part else part) for part in body['parts']]}
    return value


def _bundle_changes(pin, control, branch):
    def candidates(rows):
        groups = defaultdict(list)
        for row in rows:
            if match := _asset(row):
                groups[''.join(match.groups())].append(row)
        return groups

    verified, costs = {}, {}
    a, aa, b = map(candidates, (pin, control, branch))
    for name in a.keys() & aa.keys() & b.keys():
        left, right, actual = a[name], aa[name], b[name]
        if len(left) != len(right) or len(left) != len(actual):
            continue
        if Counter(_json(_transport(row)) for row in left) != Counter(_json(_transport(row)) for row in right):
            continue
        pin_paths, branch_paths = ({_path(row) for row in rows} for rows in (left, actual))
        if len(pin_paths) != 1 or len(branch_paths) != 1 or pin_paths == branch_paths:
            continue
        if not all(row['state'] == 'finished' and row.get('status') == 200
                   and row.get('body', {}).get('kind') in ('text', 'binary') and 'token' in row['body']
                   for row in left + actual):
            continue

        def shape(rows):
            return Counter((_json(row['url'].get('query')), row['body']['kind'], row.get('resource_type')) for row in rows)

        if shape(left) != shape(actual):
            continue
        verified.update(dict.fromkeys(pin_paths | branch_paths, name))
        costs[name] = {arm: [{'path': _path(row), 'body': row['body'], 'bytes': row['encoded_bytes']} for row in rows]
                       for arm, rows in (('pin', left), ('aa', right), ('branch', actual))}
    return verified, costs


def _page_identity(row):
    return row['method'], _json(row['url'].get('path')), row.get('status'), row['state']


def _page_maskable(path):
    if path[:2] == ('url', 'query'):
        return len(path) > 3 and path[3] == 1
    if path[:2] in (('post', 'value'), ('body', 'value')):
        if len(path) == 4 and isinstance(path[2], int):
            return path[3] == 1 if path[0] == 'post' else True
        return len(path) > 2 and not {'jsonrpc', 'method', 'model'}.intersection(path[2:])
    return len(path) >= 4 and path[:2] == ('body', 'parts') and path[3] in ('session', 'leaf')


def _successful(row):
    status = row.get('status', 0)
    if row['state'] == 'redirect':
        return 300 <= status < 400
    response = row.get('body', {}).get('value')
    return 200 <= status < 300 and not (isinstance(response, dict) and 'error' in response)


def _rpc_completed(row):
    value = row.get('body', {}).get('value')
    return row['state'] == 'finished' and _successful(row) and isinstance(value, dict) and 'result' in value


def _ready_completed(row):
    if not _rpc_completed(row):
        return False
    result = row['body']['value']['result']
    return isinstance(result, dict) and result.get('ready') is True


def _prime(row):
    match = re.fullmatch(r'/web/dataset/call_kw/([^/]+)/search_read', _path(row))
    if not match or match[1] not in _PRIME_FIELDS:
        return None
    data = row.get('post', {}).get('value', {}).get('params', {})
    args, kwargs = data.get('args', []), data.get('kwargs', {})
    fields = kwargs.get('fields', args[1] if len(args) > 1 else None)
    expected = _PRIME_FIELDS[match[1]]
    if 'limit' in kwargs and fields in (list(map(_digest_primitive, expected)), list(map(equality_token, expected))):
        return match[1]
    return None


def _digest_primitive(value):
    return {'sha256': hashlib.sha256(value.encode()).hexdigest()}


def _forbidden(row):
    return bool(_OFFLINE_ROUTE.match(_path(row)) or _path(row) == '/web/session/get_session_info' or _prime(row))


def _body_observed(row):
    body = row.get('body', {})
    return body.get('kind') in _BODY_KINDS and body.get('observed') is not False


def _redirect_request(row):
    return _json([row['url'], row.get('post')])


def _redirect_gaps(steps):
    arms = [defaultdict(Counter) for _ in steps]
    missing = set()
    for requests, step in zip(arms, steps):
        for row in step.page:
            if row['state'] == 'redirect':
                identity, request = _page_identity(row), _redirect_request(row)
                requests[identity][request] += 1
                if not _body_observed(row):
                    missing.add((identity, request))
    return {(identity, request if all(arm[identity] == arms[0][identity] for arm in arms) else None)
            for identity, request in missing}


def _capture_gaps(rows):
    gaps = []
    for row in rows:
        if row['state'] == 'started' and row.get('resource_type') not in ('WebSocket', 'EventSource'):
            gaps.append('Request did not settle.')
        if row.get('method') == 'POST' and not row.get('post', {}).get('kind'):
            gaps.append('No request body was captured.')
        if row['state'] == 'redirect' and not _body_observed(row):
            gaps.append('DevTools did not capture the original redirect body.')
        if (row['state'] == 'finished' and row['method'] != 'HEAD' and row.get('status') not in (204, 205, 304)
                and not row['url'].get('inline') and not _body_observed(row)):
            gaps.append('No response body was captured.')
        if row.get('url', {}).get('other_origin'):
            gaps.append('A request left the fixture origin.')
    return sorted(set(gaps))


_FORM = '.o_form_view.o_lead_opportunity_form, .o_form_view:has(.o_lead_opportunity_form)'
_KANBAN = '.o_kanban_renderer'
_LIST = '.o_list_renderer'
_GROUP = '.o_kanban_group'
_CARD = '.o_kanban_record:not(.o_kanban_ghost)'
_SEARCH = 'input.o_searchview_input'
_SAVE = '.o_form_button_save'


def _state_delta(before, after):
    result = {}
    for table in sorted(before.keys() | after.keys()):
        if table in before and table in after and before[table] == after[table]:
            continue
        old, new = before.get(table, Counter()), after.get(table, Counter())
        result[table] = {'present': table in after,
                         'removed': [json.loads(row, parse_float=Decimal) for row in (old - new).elements()],
                         'added': [json.loads(row, parse_float=Decimal) for row in (new - old).elements()]}
    return result


def _business_state(state, bundles):
    if not bundles or 'ir_attachment' not in state:
        return state
    attachment = state['ir_attachment']

    def generated(row):
        return (row.get('url') in bundles and row.get('res_model') == 'ir.ui.view' and not row.get('res_id')
                and row.get('public') is True and row.get('type') == 'binary')

    existing = {key: value for key, value in state.items() if key != 'ir_attachment'}
    added, removed = ([row for row in attachment[key] if not generated(row)] for key in ('added', 'removed'))
    return existing | ({'ir_attachment': attachment | {'added': added, 'removed': removed}}
                       if added or removed or not attachment['present'] else {})


class _Desktop:
    def __init__(self, target, *, capture, dark, language, viewport=None):
        self.target = target
        self.chrome = target.chrome
        self.database = target.database
        self.records = self.database.records
        self.capture = capture
        self.steps = {}
        self.timings = {}
        self.previous_state = target.observer.committed_rows() if capture else None
        self.chrome.configure_viewport(viewport or Viewport(dark=dark))
        self.dark = dark
        self.language = language
        self.current = 'setup'
        self.activity = []
        self.compiles = []
        self.tracking = self.chrome.track_storage() if capture else {}
        if capture:
            self.chrome.install_parity_probe(_PROBE.replace('PHONE_REPLAY', 'false'))

    def _wait(self, probe):
        deadline = time.monotonic() + SETTLE_SECONDS
        while time.monotonic() < deadline:
            try:
                if value := self.chrome.evaluate(probe):
                    return value
            except DevToolsError as error:
                if error.method != 'Runtime.evaluate':
                    raise
            time.sleep(.05)
        message = 'The expected desktop view did not finish rendering.'
        raise EvidenceError(message)

    def _selector(self, selector, text=None, *, index=0):
        return (f'[...document.querySelectorAll({json.dumps(selector)})].filter(node => '
                f'node.getClientRects().length && ({json.dumps(text)} === null || '
                f'node.innerText.trim().includes({json.dumps(text)})))[{index}]')

    def visible(self, selector, text=None):
        self._wait(f'Boolean({self._selector(selector, text)})')

    def pointer(self, selector, text=None, *, index=0):
        element = self._selector(selector, text, index=index)
        self._wait(f'Boolean({element})')
        return self.chrome.evaluate(f'''(() => {{
            const node = {element};
            node.scrollIntoView({{block: 'nearest', inline: 'nearest'}});
            const r = node.getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2];
        }})()''')

    def click(self, selector, text=None, *, index=0):
        point = self.pointer(selector, text, index=index)
        if self.chrome.viewport.touch:
            self.chrome.touch([point])
        else:
            self.chrome.mouse([point])

    def edit(self, selector, text):
        self.click(selector)
        self.chrome.key('a', modifiers=2)
        self.chrome.type_text(text)

    def open(self, path, selector, text=None):
        self.chrome.navigate(path)
        self.visible(selector, text)

    def login(self, role):
        login, password = self.target.fixtures.credentials(role)
        query = urlencode({'db': self.database.name, 'redirect': '/web/login_successful'})
        self.open(f'/web/login?{query}', 'input[name=login]')
        self.edit('input[name=login]', login)
        self.edit('input[name=password]', password)
        self.click('form button[type=submit]')
        self._wait("location.pathname === '/web/login_successful' || Boolean(document.querySelector('.o_web_client'))")

    def pipeline(self):
        self.open(self.records['pipeline'], _KANBAN)

    def lead(self, case):
        self.open(f"{self.records['pipeline']}/{self.records['leads'][case]}", _FORM)
        self._wait(f'document.querySelector(".o_form_view [name=name] :is(input, textarea)")?.value === '
                   f'{json.dumps(self.records["selectors"][case])}')

    def save_contact(self):
        self.edit('.o_form_view [name=email_from] input', 'parity-contact@example.invalid')
        self.edit('.o_form_view [name=phone] input', '+1 202 555 0178')
        self.click(_SAVE)
        self.visible('.o_form_view .o_form_saved, .o_form_view.o_form_saved')

    def choose_team(self):
        self.click('.o_cp_team_switcher')
        self.click('.crm_team_switcher_dropdown .dropdown-item', 'Offline Gate Sales Team')
        self.visible('.o_cp_team_switcher', 'Offline Gate Sales Team')

    def search(self):
        self.edit(_SEARCH, 'Offline Gate')
        self.chrome.key('Enter')
        self.visible('.o_searchview_facet', 'Offline Gate')

    def drag(self, names):
        first = self.pointer(_CARD, names[0])
        if len(names) > 1:
            self.chrome._page_call('Input.dispatchMouseEvent', {
                'type': 'mousePressed', 'x': first[0], 'y': first[1], 'button': 'left',
                'clickCount': 1, 'modifiers': 1,
            })
            self.chrome._page_call('Input.dispatchMouseEvent', {
                'type': 'mouseReleased', 'x': first[0], 'y': first[1], 'button': 'left',
                'clickCount': 1, 'modifiers': 1,
            })
            for name in names[1:]:
                self.click(_CARD, name)
            self._wait(f'document.querySelectorAll(".o_record_selected").length === {len(names)}')
        start = self.pointer(_CARD, names[-1])
        target = self.pointer(f'{_GROUP} .o_column_title', 'Offline Gate Qualified')
        end = [target[0], target[1] + 70]
        trail = [[start[0] + (end[0] - start[0]) * i / 16, start[1] + (end[1] - start[1]) * i / 16]
                 for i in range(1, 17)]
        self.chrome.mouse([start, *trail])
        for name in names:
            self._wait(f'''[...document.querySelectorAll('{_GROUP}')].some(group =>
                group.querySelector('.o_column_title')?.innerText.includes('Offline Gate Qualified') &&
                [...group.querySelectorAll('{_CARD}')].some(card => card.innerText.includes({json.dumps(name)})))''')

    def quick_create(self):
        self.click(f'{_GROUP} button.o_kanban_quick_add')
        self.edit('.o_kanban_quick_create [name=name] input', 'Offline Gate parity opportunity')
        self.click('.o_kanban_quick_create button.o_kanban_add')
        self.visible(_CARD, 'Offline Gate parity opportunity')

    def _translate(self, text):
        return self.chrome.evaluate(f'''odoo.loader.modules.get("@web/core/l10n/translation")._t({json.dumps(text)})''')

    def action_menu(self, label, *, confirm=True):
        self.click('.o_cp_action_menus button[data-hotkey=u]')
        self.click('.o_menu_item', self._translate(label))
        if confirm:
            self.click('.modal-footer .btn-primary')
            self._wait("!document.querySelector('.modal.show')")

    def lost(self):
        self.click('button[data-hotkey=l]')
        self.click('.modal [name=lost_reason_id] .o_selection_badge', 'Offline Gate Budget')
        self.edit('.modal [name=lost_feedback] textarea', 'Parity closing note')
        self.click('.modal button[name=action_lost_reason_apply]')
        self.visible('.ribbon', self._translate('Lost'))

    def note(self):
        self.click('.o-mail-Chatter-logNote')
        self.edit('.o-mail-Composer [contenteditable=true], textarea.o-mail-Composer-input', 'Parity note')
        self.click('.o-mail-Composer-send')
        self.visible('.o-mail-Message', 'Parity note')

    def activity(self):
        self.click('.o-mail-Activity-markDone')
        self.edit('.o-mail-ActivityMarkAsDone textarea', 'Parity activity feedback')
        self.click('.o-mail-ActivityMarkAsDone button.btn-primary.mx-2')
        self.visible('.o-mail-Message', 'Parity activity feedback')

    def list_view(self):
        self.pipeline()
        self.click('.o_switch_view.o_list')
        self.visible(_LIST)

    def _list_rows(self, cases):
        names = [self.records['selectors'][case] for case in cases]
        selectors = []
        for name in names:
            row = self._selector('.o_data_row', name)
            index = self._wait(f'({row}) && ([...({row}).parentElement.children].indexOf({row}) + 1)')
            selectors.append(f'.o_data_row:nth-child({index})')
        return selectors

    def multi_edit(self):
        rows = self._list_rows(('move', 'multi_move'))
        for row in rows:
            self.click(f'{row} .o_list_record_selector input')
        self.click(f'{rows[0]} td[name=expected_revenue]')
        self.edit(f'{rows[0]} [name=expected_revenue] input', '1700')
        self.chrome.key('Tab')
        self.click('.modal-footer .btn-primary')
        self._wait("!document.querySelector('.modal.show')")

    def list_archive(self):
        for row in self._list_rows(('move', 'multi_move')):
            selector = f'{row} .o_list_record_selector input'
            if not self.chrome.evaluate(f'document.querySelector({json.dumps(selector)}).checked'):
                self.click(selector)
        self.action_menu('Archive')

    def progress(self):
        self.click('.o_column_progress .progress-bar')
        self.visible('.o_column_progress .progress-bar-striped')

    def rotting(self):
        self.click('.o_kanban_group .badge.text-bg-danger.cursor-pointer')
        self.visible('.o_kanban_group .badge.text-bg-danger.cursor-pointer')

    def calendar(self):
        self.pipeline()
        self.click('.o_switch_view.o_calendar')
        self.visible('.o_calendar_renderer')

    def settings(self):
        self.open('/odoo/action-base_setup.action_general_configuration', '.o_setting_container')

    def contacts(self):
        action = '/odoo/action-contacts.action_contacts'
        self.open(f"{action}/{self.records['partners']['sync']}", '.o_form_view')
        self.visible('.o-mail-Chatter')

    def logout(self, *, identity=False):
        if identity:
            self.chrome.evaluate('''(() => {
                const service = odoo.__WOWL_DEBUG__.root.env.services.check_identity;
                void service.checkIdentity();
                return true;
            })()''')
            self.click('.modal .btn-close')
        else:
            self.click('.o_user_menu')
            self.click('[data-menu=logout]')
        self.visible('input[name=login]')

    def _settled(self, start, *, background_paths=()):
        last_change = time.monotonic()
        previous = None
        while time.monotonic() - start < SETTLE_SECONDS:
            rows = [row for row in self.chrome.network_records(target_type=None if self.capture else 'page')
                    if _path(row) not in background_paths]
            current = (len(self.chrome.parity_events), [(r['request_id'], r['state']) for r in rows])
            if previous != current:
                last_change = time.monotonic()
                previous = current
            pending = any((r['state'] == 'started' and r.get('resource_type') not in ('WebSocket', 'EventSource'))
                          or (self.capture and r.get('body', {}).get('reason') == 'awaiting DevTools') for r in rows)
            if not pending and time.monotonic() - last_change >= IDLE_SECONDS:
                if self.chrome.evaluate('''new Promise(resolve => requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve(!document.querySelector('.o_blockUI')))))'''):
                    return
            time.sleep(.025)
        message = 'The desktop page did not go idle.'
        raise EvidenceError(message)

    def _committed(self):
        current = self.target.observer.committed_rows()
        changes = _state_delta(self.previous_state, current)
        self.previous_state = current
        return changes

    def _dom(self):
        return self.chrome.evaluate('''({
            width: innerWidth, height: innerHeight, dir: document.documentElement.dir,
            lang: document.documentElement.lang,
            client: Boolean(document.querySelector('.o_web_client')),
            clientLang: window.odoo?.loader?.modules.get('@web/core/user')?.user.lang ?? null,
            clientDirection: getComputedStyle(document.body).direction,
            darkBundle: [...document.styleSheets].some(sheet =>
                sheet.href?.includes('/web.assets_web_dark') && !sheet.disabled),
            offline: Boolean(document.querySelector('.o_crm_offline_status, [data-crm-offline-status]')),
            progress: [...document.querySelectorAll('.o_kanban_group')].map(group => ({
                loaded: group.querySelectorAll('.o_kanban_record:not(.o_kanban_ghost)').length,
                more: group.querySelector('.o_kanban_load_more')?.innerText ?? null,
                bars: [...group.querySelectorAll('.o_column_progress .progress-bar')].map(bar => ({
                    tooltip: bar.dataset.tooltip ?? null, active: bar.classList.contains('progress-bar-striped'),
                })),
                rotting: group.querySelector('.badge.text-bg-danger')?.title ?? null,
                header: group.querySelector('.o_kanban_header')?.innerText ?? null,
            })),
        })''')

    def step(self, name, action, *, request=None):
        self.current = name
        network = len(self.chrome.network_records())
        storage = len(self.chrome.storage_events()) if self.capture else 0
        sql = len(self.target.read_sql()) if self.capture else 0
        trace = self.capture and name == 'boot_pipeline'
        if trace:
            self.chrome.trace_bundle_boot()
        before = self.chrome.performance() if self.timings else None
        start = time.monotonic()
        try:
            action()
            self._settled(start)
        finally:
            if trace:
                self.compiles = self.chrome.bundle_compile_events()
        elapsed = (time.monotonic() - start) * 1000
        after = self.chrome.performance()
        long_tasks = after['long_tasks']
        if long_tasks is None:
            message = 'Chrome did not report main-thread long tasks.'
            raise EvidenceError(message)
        if before is not None and after['time_origin'] == before['time_origin']:
            long_tasks = [row for row in long_tasks if row['startTime'] >= before['now']]
        timings = {'elapsed_ms': elapsed, 'long_task_ms': sum(row['duration'] for row in long_tasks)}
        self.timings[name] = timings
        events = self.chrome.network_records(since=network)
        page = [row for row in events if row['target_type'] == 'page']
        if request and not any(re.search(request, _path(row)) and _successful(row) for row in page):
            message = 'The expected online request was not observed.'
            raise EvidenceError(message)
        if not self.capture:
            return
        worker = [row for row in events if row['target_type'] != 'page']
        dom = self._dom()
        if (dom['width'], dom['height']) != (1920, 1080):
            message = 'The desktop layout is not 1920 by 1080.'
            raise EvidenceError(message)
        if dom['client'] and not (dom['clientLang'] or '').replace('-', '_').startswith(self.language):
            message = 'The web client did not load the requested language.'
            raise EvidenceError(message)
        if dom['client'] and self.language.startswith('ar') and dom['clientDirection'] != 'rtl':
            message = 'The Arabic web client did not use a right-to-left layout.'
            raise EvidenceError(message)
        statements = self.target.read_sql()[sql:]
        for event in self.chrome.parity_events[len(self.activity):]:
            self.activity.append(event | {'step': name})
        incomplete = _capture_gaps(page)
        if dom['client'] and dom['darkBundle'] != self.dark:
            incomplete.append('The web client did not load the requested color scheme.')
        if request and not statements:
            incomplete.append('No server SQL reached the database log window.')
        self.steps[name] = _Step(page, [_sql_row(row) for row in statements], self._committed(), dom,
                                 self.chrome.screenshot(), worker, self.chrome.storage_events(since=storage),
                                 timings, incomplete)

    def run(self):
        rep = self.records['action_owners']['delete']
        self.step('login', lambda: self.login(rep), request=r'^/web/login$')
        self.step('boot_pipeline', self.pipeline, request=r'/web/dataset/.*/crm\.lead/')
        self.step('switch_team', self.choose_team, request=r'/web/dataset/.*/crm\.lead/')
        self.step('search', self.search, request=r'/web/dataset/.*/crm\.lead/')
        self.step('load_more', lambda: self.click('.o_kanban_load_more button, .o_kanban_load_more a'),
                  request=r'/web/dataset/.*/crm\.lead/')
        self.step('progress_filter', self.progress, request=r'/web/dataset/.*/crm\.lead/')
        self.step('progress_clear', lambda: self.click('.o_column_progress .progress-bar-striped'),
                  request=r'/web/dataset/.*/crm\.lead/')
        self.step('rotting_filter', self.rotting, request=r'/web/dataset/.*/crm\.lead/')
        self.step('rotting_clear', self.rotting, request=r'/web/dataset/.*/crm\.lead/')
        self.step('open_lead', lambda: self.lead('contact'), request=r'/crm\.lead/web_read$')
        self.step('save_contact', self.save_contact, request=r'/crm\.lead/web_save$')
        self.step('open_stage_lead', lambda: self.lead('stage'), request=r'/crm\.lead/web_read$')
        self.step('statusbar_stage', lambda: self.click('button.o_arrow_button', 'Offline Gate Qualified'),
                  request=r'/crm\.lead/web_save$')
        self.step('return_to_pipeline', self.pipeline, request=r'/web/dataset/.*/crm\.lead/')
        self.step('single_drag', lambda: self.drag([self.records['selectors']['move']]),
                  request=r'/crm\.lead/web_save$')
        self.step('multiple_drag', lambda: self.drag([self.records['selectors'][case]
                                                     for case in ('salesperson', 'multi_move')]),
                  request=r'/crm\.lead/web_save(?:_multi)?$')
        self.step('quick_create', self.quick_create, request=r'/crm\.lead/web_save$')
        for name, action, request in (
            ('won', lambda: self.click('button[name=action_set_won_rainbowman]'), r'/action_set_won_rainbowman$'),
            ('lost', self.lost, r'/crm\.lead\.lost/action_lost_reason_apply$'),
            ('restore', lambda: self.click('button[name=action_restore]'), r'/action_restore$'),
            ('archive', lambda: self.action_menu('Archive'), r'/action_archive$'),
            ('delete', lambda: self.action_menu('Delete'), r'/crm\.lead/web_unlink$'),
            ('note', self.note, r'^/mail/message/post$'),
            ('activity', self.activity, r'/mail\.activity/action_feedback$'),
        ):
            self.step(f'open_{name}_lead', lambda: self.lead(name), request=r'/crm\.lead/web_read$')
            self.step(name, action, request=request)
        self.step('switch_to_list', self.list_view, request=r'/web/dataset/.*/crm\.lead/')
        self.step('list_multi_edit', self.multi_edit, request=r'/crm\.lead/web_save(?:_multi)?$')
        self.step('list_archive', self.list_archive, request=r'/action_archive$')
        self.step('calendar', self.calendar, request=r'/web/dataset/.*/crm\.lead/')
        self.step('forecast', lambda: self.open('/odoo/action-crm.crm_lead_action_forecast', _KANBAN),
                  request=r'/web/dataset/.*/crm\.lead/')
        self.step('contacts', self.contacts, request=r'/res\.partner/web_read$')
        self.step('discuss', lambda: self.open('/odoo/action-mail.action_discuss', '.o-mail-Discuss'))
        self.step('menu_logout', self.logout, request=r'^/web/session/logout$')
        self.step('admin_login', lambda: self.login('admin'), request=r'^/web/login$')
        self.step('settings', self.settings, request=r'/res\.config\.settings/')
        self.step('identity_logout', lambda: self.logout(identity=True), request=r'^/web/session/logout$')


@dataclass
class _Run:
    steps: dict
    timings: dict
    facts: dict
    background: dict
    problem: str = ''
    step: str = ''
    failed: bool = False


def _facts(target, configuration, arm):
    if (arm != 'branch' and target.revision != PIN) or (arm == 'branch' and target.revision == PIN):
        message = 'The comparison did not use the declared revisions.'
        raise EvidenceError(message)
    if target.database.spec.preset != configuration:
        message = 'The fixture does not match the preset.'
        raise EvidenceError(message)
    browser = target.chrome.metadata()
    return {'revision': target.revision, 'database': target.database.name, 'label': target.label,
            'fixture': target.dump_id, 'modules': target.observer.installed_modules(),
            'server_options': list(target.server_options), 'machine': target.machine,
            'chrome': {key: browser['versions'][key] for key in ('product', 'revision', 'protocolVersion')},
            'viewport': [target.chrome.viewport.width, target.chrome.viewport.height],
            'dark': target.chrome.viewport.dark, 'touch': target.chrome.viewport.touch,
            'commands': target.command_records | {
                'restore': target.database.evidence.get('restore'), 'browser_launches': browser['launches'],
            }}


def _environment_key(facts):
    return tuple(_json(facts[key]) for key in ('fixture', 'modules', 'server_options', 'machine', 'chrome', 'viewport',
                                              'dark', 'touch'))


def _observe(target, configuration, arm, *, capture, dark, language):
    facts = _facts(target, configuration, arm)
    driver = _Desktop(target, capture=capture, dark=dark, language=language)
    problem = ''
    try:
        driver.run()
    except (EvidenceError, DevToolsError, LookupError, TimeoutError) as error:
        problem = str(error) if type(error) is EvidenceError else type(error).__name__
    network = target.chrome.network_records()
    page = [row for row in network if row['target_type'] == 'page']
    background = {'unexpected_page_requests': sum(map(_forbidden, page))}
    if capture:
        events = target.chrome.storage_events()
        tail = [event | {'step': driver.current} for event in target.chrome.parity_events[len(driver.activity):]]
        background.update(page=page, worker=[row for row in network if row['target_type'] != 'page'],
                          events=events, activity=driver.activity + tail, tracking=driver.tracking,
                          compiles=driver.compiles, targets=target.chrome.targets(),
                          step_pages={name: step.page for name, step in driver.steps.items()})
        if target.cost_probe is not None:
            background['independent_cost_probe'] = _collect_supplemental(target.cost_probe)
    return _Run(driver.steps, driver.timings, facts, background, problem, driver.current if problem else '')


def _root_worker(row):
    return row['target_type'] == 'service_worker' and row.get('target_url', {}).get('path') == _WORKER_SCRIPT


def _page_document(row):
    if (row.get('target_type') == 'page' and 'path' in row.get('target_url', {})
            and (target := row.get('target_id', row.get('target'))) and (document := row.get('page_document'))):
        return target, document
    return None


def _finished_at(row):
    return row['wall_time_ms'] + (row['ended'] - row['started']) * 1000


def _shell_version(row):
    if row.get('resource_type') != 'Document' or row.get('status') != 200 or not re.match(r'^/odoo(?:/|$)', _path(row)):
        return None
    parts = row.get('body', {}).get('parts', ())
    registry = next((part['session'].get('registry_hash') for part in parts if 'session' in part), None)
    assets = tuple(part['asset'] for part in parts if 'asset' in part)
    return ('/odoo', registry, assets) if isinstance(registry, str) and assets else None


def _shell_trace(run):
    result = defaultdict(list)
    for event in run['activity']:
        if event['type'] in ('worker-precache', 'worker-precache-ack', 'shell-readiness') and event.get('request'):
            result[event['request'], event['type']].append(event)
    return result


def _precache_windows(run):
    observed, shells = defaultdict(list), {}
    for row in run['page']:
        if not (document := _page_document(row)) or row['method'] != 'GET' or row['state'] != 'finished':
            continue
        if _STATIC.fullmatch(_path(row)) and _successful(row):
            observed[document, _json(row['url'])].append(_finished_at(row))
        if version := _shell_version(row):
            shells[document] = (version, _finished_at(row))
    windows, versions, invalid = {}, set(), 0
    sessions, owners = {}, Counter()
    trace = _shell_trace(run)
    for event in run['activity']:
        if event['type'] != 'worker-message':
            continue
        document = _page_document(event)
        script, *resources = event['urls'] or [{}]
        epoch = event.get('epoch')
        if not document or not epoch or event.get('scope') != '/odoo' or script.get('path') != _WORKER_SCRIPT:
            invalid += 1
            continue
        message = event['message']
        if message == 'offline_owner':
            owner = (document, event['ended'])
            owners[owner] += 1
            invalid += owners[owner] > 1
            continue
        if message == 'offline_session':
            key = (document, epoch)
            invalid += key in sessions
            sessions[key] = event['at']
            continue
        sent = sessions.pop((document, epoch), None)
        request = event.get('request')
        version, finished = shells.get(document, (None, None))
        urls = {_json(url) for url in resources}
        received = trace[request, 'worker-precache']
        if (sent is None or sent > event['at'] or not request or request in windows or not version
                or version in versions or finished > event['at'] or not urls or len(urls) != len(resources)
                or any(not any(start <= event['at'] for start in observed[document, url]) for url in urls)
                or len(received) != 1 or not _root_worker(received[0]) or received[0].get('epoch') != epoch
                or received[0]['at'] + 1 < event['at']):
            invalid += 1
            continue
        source = received[0]
        acks = trace[request, 'worker-precache-ack']
        end = source['at'] + SETTLE_SECONDS * 1000
        if acks and (len(acks) != 1 or not _root_worker(acks[0]) or acks[0]['target_id'] != source['target_id']
                     or acks[0].get('epoch') != epoch or acks[0].get('scope') != version[0]
                     or not source['at'] <= acks[0]['at'] <= end):
            invalid += 1
            continue
        versions.add(version)
        windows[request] = {'document': document, 'version': version, 'epoch': epoch, 'urls': urls,
                            'worker': source['target_id'], 'start': source['at'], 'end': acks[0]['at'] if acks else end,
                            'ready': bool(acks and acks[0]['success'])}
    return windows, len(versions), invalid + len(sessions)


def _worker_lifecycle(run):
    events = [row for row in run['activity']
              if row['type'] in ('worker-install', 'worker-activate') and _root_worker(row)]
    installs = [row for row in events if row['type'] == 'worker-install']
    activates = [row for row in events if row['type'] == 'worker-activate']
    if len(installs) != 1 or len(activates) != 1:
        return {}, len(installs), len(activates), len(installs) > 1 or len(activates) > 1
    install, activate = installs[0], activates[0]
    invalid = install['target_id'] != activate['target_id'] or install['at'] > activate['at']
    return {row['type']: row for row in events} if not invalid else {}, 1, 1, invalid


def _window_workers(windows, row):
    return {request: window for request, window in windows.items() if window['worker'] == row['target_id']
            and window['start'] <= row['at'] <= window['end']}


def _extra_worker(pin, branch, windows, lifecycle):
    def key(row):
        return row['target_type'], _json(row.get('target_url')), row['method'], _json(row['url']), row.get('status'), row['state']

    baseline = Counter(map(key, pin['worker']))
    origins = defaultdict(list)
    for row in branch['activity']:
        if row['type'] == 'worker-fetch' and row['precache'] and _root_worker(row):
            url = _json(row['urls'][0])
            for request, window in _window_workers(windows, row).items():
                if url in window['urls']:
                    origins[row['target_id'], url].append((row['at'], request, window['end']))
    extra, precache = [], {}
    install = lifecycle.get('worker-install')
    imports = 0
    for row in branch['worker']:
        signature = key(row)
        if baseline[signature]:
            baseline[signature] -= 1
            continue
        url = _json(row['url'])
        valid = _root_worker(row) and row['method'] == 'GET' and row['state'] == 'finished' and row.get('status') == 200
        matched = ([request for at, request, end in origins[row['target'], url]
                    if at <= row['wall_time_ms'] + 1 and _finished_at(row) <= end + 1] if valid else [])
        if (valid and _path(row) == '/web/static/src/core/offline/offline_journal.js' and not imports and install
                and row['target'] == install['target_id'] and _finished_at(row) <= install['at']):
            imports += 1
        elif len(matched) == 1 and url not in precache:
            precache[url] = (matched[0], _finished_at(row))
        else:
            extra.append(row)
    return extra, precache, imports


def _readiness_writes(run, windows):
    ready = defaultdict(list)
    trace = _shell_trace(run)
    for request, window in windows.items():
        if not window['ready']:
            continue
        end = window['end']
        calls = trace[request, 'shell-readiness']
        for kind in ('readiness', 'boot'):
            matching = [row for row in calls if row['kind'] == kind]
            if len(matching) != 1:
                break
            row = matching[0]
            scope, epoch = window['version'][0], window['epoch']
            if (not row['success'] or _page_document(row) != window['document'] or row.get('scope') != scope
                    or row.get('epoch') != epoch or row['start'] + 1 < end or row['at'] < row['start']
                    or row['at'] > window['end'] + SETTLE_SECONDS * 1000):
                break
            ready[window['document'], kind, scope, epoch].append((request, row['start'], row['at']))
            end = row['at']
    return ready


_LOGOUT_STEPS = ('menu_logout', 'identity_logout')


def _is_logout_post(row):
    return row['method'] == 'POST' and _path(row) == '/web/session/logout'


def _logout_post(page, document):
    requests = [row for row in page if _is_logout_post(row)]
    if len(requests) == 1 and _page_document(requests[0]) == document:
        return requests[0]
    return None


def _before_logout_post(page, document, at):
    request = _logout_post(page, document)
    return (request is not None and request['state'] in ('finished', 'redirect')
            and _successful(request) and at <= request['wall_time_ms'])


def _shared_cache_event(row):
    return (row['type'] == 'idb' and row.get('db') == 'offline' and
            (store := row.get('store', '')) and (store in ('visited-ui-items', 'visited-ui-items-debug') or
             store.startswith(('visited-ui-items:', 'visited-ui-items-debug:', 'many2x_'))))


def _paired_shared_cache_events(pin, branch):
    def candidates(run):
        for index, row in enumerate(run['activity']):
            if (_shared_cache_event(row) and _page_document(row) and row['op'] in ('put', 'clear')
                    and row['step'] not in _LOGOUT_STEPS and (address := row.get('offlineAddress'))):
                slot = (address['uid'], address['logical'], tuple(address.get('companies', ())))
                yield index, row['store'], slot, (slot, row['op'], address['key'])

    baseline = Counter(operation for _, _, _, operation in candidates(pin))
    physical = defaultdict(set)
    rows = list(candidates(branch))
    for _, store, slot, _ in rows:
        physical[slot].add(store)
    matched = set()
    for index, _, slot, operation in rows:
        if len(physical[slot]) == 1 and baseline[operation]:
            baseline[operation] -= 1
            matched.add(index)
    return matched


def _logout_response_at(page, document, post, observations, native_start):
    if len(observations) != 1 or len(observations[0]['urls']) != 1:
        return None
    response = observations[0]
    url = response['urls'][0]
    chain = [row for row in page if row['target'] == post['target'] and row['request_id'] == post['request_id']]
    final = chain[-1]
    if (chain[0] is not post or final['state'] != 'finished' or not _successful(final)
            or final['status'] != response['status'] or 'path' not in url or url == post['url']
            or response.get('start') != native_start or response['at'] < max(native_start, final['wall_time_ms'])
            or not all(_page_document(row) == document and 'path' in row['url'] for row in chain)):
        return None
    if final is post:
        return response['at'] if final.get('from_worker') else None
    if url == final['url'] and all(
        hop['state'] == 'redirect' and _successful(hop) and hop['ended'] == following['started']
        and following['method'] == 'GET' for hop, following in pairwise(chain)
    ):
        return response['at']
    return None


def _logout_probe_kind(row):
    if row['type'] in ('logout-commit', 'logout-start', 'logout-response'):
        return row['type']
    if row['type'] == 'idb' and (row.get('db'), row.get('store')) == ('offline_queue', 'scope'):
        if (row.get('op'), row.get('kind')) == ('delete', 'intake-prefix'):
            return 'intake-prefix'
        if (row.get('op'), row.get('kind'), row.get('state'), row.get('handoff')) == (
            'put', 'active', 'ended', 'logout_pending',
        ):
            return 'logout_pending'
    return None


def _logout_fence(page, post, document, evidence):
    required = ('logout_pending', 'intake-prefix', 'logout-commit', 'logout-start')
    if _logout_post(page, document) is not post or any(len(evidence[kind]) != 1 for kind in required):
        return None
    positions, (pending, delete, commit, fetch) = zip(*(evidence[kind][0] for kind in required))
    lineage, transaction = pending.get('logout_lineage'), pending.get('logout_tx')
    if (lineage is None or transaction is None or commit.get('durability') != 'strict'
            or any((row.get('logout_lineage'), row.get('logout_tx')) != (lineage, transaction)
                   for row in (delete, commit))):
        return None
    start = fetch.get('start')
    if (start is None or not all(left < right for left, right in pairwise(positions))
            or not pending['at'] <= delete['at'] <= commit['at'] <= start <= fetch['at']
            or post['state'] not in ('finished', 'redirect') or not _successful(post)
            or start > post['wall_time_ms'] + 1):
        return None
    responses = [row for _, row in evidence['logout-response']]
    return lineage, _logout_response_at(page, document, post, responses, start)


def _logout_fences(run):
    observations = defaultdict(lambda: defaultdict(list))
    for index, row in enumerate(run['activity']):
        if row['step'] in _LOGOUT_STEPS and (document := _page_document(row)) and (kind := _logout_probe_kind(row)):
            observations[row['step'], document][kind].append((index, row))
    fences, missing = {}, []
    for step in _LOGOUT_STEPS:
        page = run['step_pages'].get(step, ())
        if post := next((row for row in page if _is_logout_post(row)), None):
            document = _page_document(post)
            if document and (fence := _logout_fence(page, post, document, observations[step, document])):
                fences[step, document] = fence
            else:
                missing.append({'type': 'logout-fence-missing', 'step': step, 'page_document': post.get('page_document')})
    return fences, missing


def _storage_costs(pin, branch, precache, windows, lifecycle):
    def signature(row):
        fields = ('type', 'target_type', 'db', 'store', 'op', 'kind', 'state', 'handoff', 'cache', 'kinds', 'urls')
        source = 'fixture document' if _page_document(row) else row.get('target_url')
        if row.get('db') == 'offline_queue' and row.get('store') == 'scope' and row.get('kind') in _JOURNAL_KEY_SLOTS:
            row = row | {'store': 'keys'}
        return _json([source, *(row.get(key) for key in fields)])

    types = ('idb', 'cache', 'cache-delete')
    baseline = Counter(signature(row) for row in pin['activity'] if row['type'] in types and not _shared_cache_event(row))
    paired = _paired_shared_cache_events(pin, branch)
    captures = defaultdict(list)
    owner_idle = {}
    for event in branch['activity']:
        if document := _page_document(event):
            if event['type'] == 'crm-capture':
                captures[document, event['step'], event['method']].append(event['at'])
            elif event['type'] == 'owner-idle':
                owner_idle.setdefault(document, event['at'])
    readiness = _readiness_writes(branch, windows)
    logout_fences, disallowed = _logout_fences(branch)
    budget, accepted = Counter(), Counter()
    fence = None
    for index, row in enumerate(branch['activity']):
        if row['type'] not in types:
            continue
        if _shared_cache_event(row):
            if index not in paired:
                disallowed.append(row)
            continue
        sign = signature(row)
        if baseline[sign]:
            baseline[sign] -= 1
            continue
        step = row['step']
        logout = step in _LOGOUT_STEPS
        page = branch['step_pages'].get(step, ())
        limit, scope = 0, step
        kind, store, db, op = (row.get(key) for key in ('kind', 'store', 'db', 'op'))
        if row['type'] == 'idb' and (document := _page_document(row)):
            document_requests = [req for req in page if _page_document(req) == document]
            boot_write = document in owner_idle and owner_idle[document] <= row['at']
            if op == 'put' and (db, store, kind) in (('offline_queue', 'scope', 'boot'),
                                                       ('crm_offline', 'records', 'readiness')):
                matches = [request for request, start, end in readiness[document, kind, row.get('scope'), row.get('epoch')]
                           if start <= row['at'] <= end]
                if len(matches) == 1:
                    limit, scope = 1, matches[0]
            elif db == 'offline_queue' and store == 'scope' and kind == 'active' and op == 'put':
                state, handoff = row.get('state'), row.get('handoff')
                lineage = step, document, row.get('logout_lineage')
                limit, scope = int(state == 'active' and boot_write), document
                next_fence = None
                if state == 'ended' and (proof := logout_fences.get((step, document))) and lineage[-1] == proof[0]:
                    if handoff == 'logout_pending':
                        limit = 1
                        if not budget[sign, scope]:
                            next_fence = lineage
                    elif handoff == 'signed_out' and lineage == fence:
                        response_at = proof[1]
                        limit = int(response_at is not None and response_at <= row['at'])
                fence = next_fence
            elif db == 'offline_queue' and store in ('keys', 'scope') and kind in ('readKey', 'revision') and op == 'put':
                limit, scope = int(boot_write), document
            elif db == 'offline_queue' and logout and op == 'delete' and (store, kind) == ('scope', 'intake-prefix'):
                limit = int(fence == (step, document, row.get('logout_lineage')))
            elif db == 'offline_queue' and logout and op == 'delete' and (store, kind) in (
                ('scope', 'boot-prefix'), ('scope', 'sender-hold'), ('placeholders', 'owner-prefix'),
            ):
                limit = int(_before_logout_post(page, document, row['at']))
            elif db == 'offline_queue' and logout and op == 'delete' and (
                (store == 'scope' and kind == 'boot')
                or (store in ('keys', 'scope') and kind in _JOURNAL_KEY_SLOTS and kind != 'revision')
            ):
                limit = 1
            elif db == 'webclient_menu' and store in ('menu', '__DBVersion__') and op == 'put':
                limit = 1 if any(_path(req) == _MENU_ROUTE and _successful(req) for req in document_requests) else 0
            elif db == 'crm_offline' and store == 'records' and op == 'put':
                loads = Counter('history' if _path(req) == '/mail/store' else 'lead' if _path(req).endswith('/web_read')
                                else 'pipeline' for req in document_requests if _successful(req) and (
                                    _path(req) == '/mail/store' or _path(req).startswith('/web/dataset/call_kw/crm.lead/')
                                ))

                def budget_for(kind, method):
                    return min(loads[kind], sum(at <= row['at'] for at in captures[document, step, method]))

                pipeline = budget_for('pipeline', 'savePipeline')
                lead = budget_for('lead', 'saveLead')
                history = budget_for('history', 'saveHistory')
                limit = {'pipeline': pipeline, 'latestPipeline': pipeline, 'lead': lead, 'history': history,
                         'snapshot': lead + history}.get(kind, 0)
        elif _root_worker(row) and row.get('cache') == 'odoo-sw-cache':
            paths = [_path({'url': url}) for url in row.get('urls', ())]
            stage = {('add', '/odoo/offline'): 'worker-install', ('delete', '/odoo'): 'worker-activate'}
            event = lifecycle.get(stage.get((op, paths[0]))) if len(paths) == 1 else None
            kinds, source = row.get('kinds'), row.get('source')
            matching = {request: window for request, window in _window_workers(windows, row).items()
                        if row.get('epoch') == window['epoch']}
            if (kinds == ['legacy'] and event and event['target_id'] == row['target_id']
                    and 0 <= row['at'] - event['at'] <= SETTLE_SECONDS * 1000):
                limit, scope = 1, 'run'
            elif kinds == ['asset'] and op == 'put' and source == 'cacheAsset' and len(row['urls']) == 1:
                scope = _json(row['urls'][0])
                download = precache.get(scope)
                if download and download[0] in matching and download[1] <= row['at'] + 1:
                    limit = 1
            elif kinds == ['boot'] and op == 'put' and source == 'precacheShell':
                attempts = [request for request, window in matching.items() if window['ready']]
                if len(attempts) == 1:
                    limit, scope = 1, attempts[0]
            elif op == 'put' and (kinds, source) in ((['candidate'], 'saveCandidate'), (['client'], 'bindShell')):
                limit = sum(_shell_version(req) is not None for req in page)
            elif op == 'delete' and logout:
                if kinds == ['asset'] and len(row['urls']) == 1:
                    download = precache.get(_json(row['urls'][0]))
                    limit = int(bool(download and windows[download[0]]['epoch'] == row.get('epoch')))
                elif kinds in (['candidate'], ['client'], ['boot']):
                    limit = 1
        group = (sign, scope)
        budget[group] += 1
        if budget[group] <= limit:
            accepted[db or row['cache']] += 1
            if op == 'put' and kind in ('boot', 'readiness'):
                accepted[kind] += 1
            if op == 'put' and row.get('kinds') == ['boot']:
                accepted['shell_cache'] += 1
        else:
            disallowed.append(row)
    return disallowed, accepted


def _menu_ms(run):
    menus = [row for row in run['activity']
             if row['type'] == 'menu-ready' and row['step'] == 'boot_pipeline' and _page_document(row)]
    requests = [row for row in run['step_pages'].get('boot_pipeline', ())
                if _path(row) == _MENU_ROUTE and row['state'] == 'finished' and _successful(row)]
    if len(menus) == len(requests) == 1 and _page_document(requests[0]) == _page_document(menus[0]):
        return menus[0]['at'] - menus[0]['start']
    return None


def _unattributed_storage(pin, branch):
    def updates(run):
        return Counter((row.get('databaseName'), row.get('objectStoreName'), row.get('cacheName'))
                       for row in run['events'] if row['type'].endswith('ContentUpdated'))

    actions = Counter((row.get('db'), row.get('store'), row.get('cache'))
                      for row in branch['activity'] if row['type'] in ('idb', 'cache', 'cache-delete'))
    return [list(key) for key in updates(branch) - updates(pin) if not actions[key]]


def _background(pin, branch):
    windows, versions, bad_messages = _precache_windows(branch)
    lifecycle, worker_installs, worker_activates, bad_lifecycle = _worker_lifecycle(branch)
    extra, precache, imports = _extra_worker(pin, branch, windows, lifecycle)
    bad_stores, stores = _storage_costs(pin, branch, precache, windows, lifecycle)
    unattributed = _unattributed_storage(pin, branch)
    compiles = {arm: sum(ms for url, ms in run['compiles'] if DEPLOY_BUNDLE.fullmatch(_path({'url': url})))
                for arm, run in (('pin', pin), ('branch', branch))}
    markers = Counter((row['step'], row['marker']) for row in branch['activity']
                      if row['type'] == 'marker' and _page_document(row))
    registrations = [row for row in branch['activity'] if row['type'] == 'worker-register'
                     and _page_document(row) and [_path({'url': url}) for url in row['urls']] == [_WORKER_SCRIPT]]
    storage_observed = all(run['tracking'].get(domain, {}).get('available') for run in (pin, branch)
                           for domain in ('IndexedDB', 'CacheStorage'))
    menu = {arm: _menu_ms(run) for arm, run in (('pin', pin), ('branch', branch))}
    worker_observed = any(row['kind'] == 'service_worker' and row['url'].get('path') == _WORKER_SCRIPT
                          and row['network_enabled'] and not row['capture_failures'] for row in branch['targets'])
    shell_writes = ('shell_cache', 'readiness', 'boot')
    missing = [name for name, measured in (('bundle_parse_ms', all(compiles.values())),
                                           ('marker_property_reads', bool(markers)),
                                           ('changed_menu_fence_ms', all(value is not None for value in menu.values())),
                                           ('worker_registration', registrations and worker_observed and lifecycle),
                                           ('resource_precache', versions and all(stores[key] == versions for key in shell_writes)),
                                           ('owner_storage', stores['offline_queue']),
                                           ('crm_captures', stores['crm_offline'])) if not measured]
    verdict = ('failed' if extra or bad_stores or bad_messages or unattributed or bad_lifecycle else
               'passed' if storage_observed and not missing else 'unverified')
    return {'verdict': verdict, 'unexpected_worker_requests': extra, 'unexpected_storage_events': bad_stores,
            'unattributed_storage_notifications': unattributed,
            'invalid_precache_messages': bad_messages, 'precache_versions': versions,
            'precache_requests': len(precache), 'worker_script_imports': imports, 'worker_installs': worker_installs,
            'worker_activates': worker_activates, 'invalid_worker_lifecycle': bad_lifecycle,
            'worker_registration_ms': [row['at'] - row['start'] for row in registrations],
            'storage_observed': storage_observed, 'allowed_storage_writes': dict(stores), 'unmeasured': missing,
            'bundle_bytes': {arm: sum(row.get('encoded_bytes', 0) for row in run['page'] if _asset(row))
                             for arm, run in (('pin', pin), ('branch', branch))},
            'bundle_parse_ms': compiles, 'marker_property_reads': sum(markers.values()),
            'marker_reads_by_step': [[step, marker, count] for (step, marker), count in sorted(markers.items())],
            'changed_menu_fence_ms': menu}


def _write(path, data, *, mode='x'):
    with path.open(mode, encoding='utf-8') as stream:
        json.dump(data, stream, default=str, sort_keys=True, indent=2)
        stream.write('\n')


def _compare_step(pin, control, branch, evidence_dir):
    evidence_dir.mkdir(mode=0o700)
    for name, step in zip(('pin', 'aa', 'branch'), (pin, control, branch)):
        (evidence_dir / f'{name}.png').write_bytes(step.png)
        _write(evidence_dir / f'{name}.json', {
            'page': step.page, 'worker': step.worker, 'storage': step.storage,
            'sql': _shape(step.sql), 'committed': _shape(step.state), 'dom': _shape(step.dom),
        })
    bundles, bundle_costs = _bundle_changes(pin.page, control.page, branch.page)
    try:
        pixel_mask = _pixel_mask(pin.png, control.png)
        pixel_mask.save(evidence_dir / 'aa-pixels.png')
        pixel = _pixel_delta(pin.png, branch.png, pixel_mask)
    except (EvidenceError, OSError, ValueError, Image.DecompressionBombError):
        pixel = {}
    rendering = _pixel_verdict(pixel)
    changes = {'pixels': pixel, 'pinned_variable_pixels': pixel.get('masked'), 'bundle_costs': bundle_costs}
    bad = rendering == 'failed'
    unknown = {'capture': sorted(set(pin.incomplete + control.incomplete + branch.incomplete)),
               'rendering': 'Paired screenshots did not provide comparable pixels.' if rendering == 'unverified' else None}
    lineage = {}
    left, right, actual = (_business_state(step.state, bundles) for step in (pin, control, branch))
    for table in sorted(left.keys() | right.keys() | actual.keys()):
        before, same, changed = (rows.get(table) for rows in (left, right, actual))
        masks = _matched_mask(before, same, lambda path: bool(path) and path[0] in ('removed', 'added'))
        if masks is None:
            unknown.setdefault('state', []).append(table)
            continue
        lineage.setdefault('state', []).extend([[table, *path] for path in masks])
        if not _same(apply_masks(before, masks), apply_masks(changed, masks)):
            changes.setdefault('state_tables', []).append(table)
            bad = True
    protected = {'width', 'height', 'dir', 'lang', 'client', 'clientLang', 'clientDirection', 'darkBundle',
                 'offline', 'loaded', 'active'}
    masks = _matched_mask(pin.dom, control.dom, lambda path: not protected.intersection(path))
    if masks is None:
        unknown['dom'] = 'The pinned controls differ in structure or fixed values.'
    else:
        lineage['dom'] = [list(path) for path in masks]
        changes['dom'] = not _same(apply_masks(pin.dom, masks), apply_masks(branch.dom, masks))
        bad |= changes['dom']
    unknown_redirects = _redirect_gaps((pin, control, branch))

    def transport(row):
        value = _transport(row, bundles)
        if value is not None and row['state'] == 'redirect':
            identity = _page_identity(row)
            if (identity, None) in unknown_redirects or (identity, _redirect_request(row)) in unknown_redirects:
                value.pop('body', None)
        return value

    for kind, project, identity, allowed in (
        ('page', transport, _page_identity, _page_maskable),
        ('sql', lambda row: row, _sql_identity, lambda path: len(path) == 2 and path[1] == 1),
    ):
        left, right, actual = ([value for row in getattr(step, kind) if (value := project(row)) is not None]
                               for step in (pin, control, branch))
        masks = _bag_masks(left, right, identity, allowed)
        changes[f'{kind}_counts'] = {'pin': len(left), 'aa': len(right), 'branch': len(actual)}
        if masks is None:
            unknown[kind] = 'The pinned multisets could not be matched without hiding stable differences.'
            bad |= len(left) == len(right) and len(actual) != len(left)
            continue
        lineage[kind] = [[list(path) for path in fields] for slots in masks.values() for _, fields in slots]
        delta = _bag_delta(masks, actual, identity)
        changes[kind] = delta
        bad |= bool(delta['extra'] or delta['missing'])
    if branch.dom['offline']:
        bad = True
        changes['offline_ui_on_desktop'] = True
    _write(evidence_dir / 'aa-mask-paths.json', lineage)
    incomplete = {key: value for key, value in unknown.items() if value}
    return {'verdict': 'failed' if bad else 'unverified' if incomplete else 'passed',
            'differences': changes, 'incomplete': incomplete, 'aa_mask_counts': {k: len(v) for k, v in lineage.items()}}


def _verdict(items):
    if 'failed' in items:
        return 'failed'
    return 'passed' if items and all(item == 'passed' for item in items) else 'unverified'


def _compare_runs(results, directory):
    pin, aa, branch = (results[name] for name in ('pin', 'aa', 'branch'))
    forbidden = branch.background['unexpected_page_requests']
    if set(pin.steps) != set(aa.steps) or not pin.steps or set(pin.steps) != set(branch.steps):
        return {'verdict': 'failed' if forbidden else 'unverified', 'forbidden_page_requests': forbidden,
                'reason': 'The runs did not capture the same desktop steps.'}
    steps = {name: _compare_step(pin.steps[name], aa.steps[name], branch.steps[name], directory / name)
             for name in pin.steps}
    background = _background(pin.background, branch.background)
    return {'verdict': _verdict([*(step['verdict'] for step in steps.values()), background['verdict'],
                                'failed' if forbidden else 'passed']),
            'steps': steps, 'background': background, 'forbidden_page_requests': forbidden}


def _schedule(seed, count, configuration, round_number):
    randomizer = random.Random(f'{seed}/{configuration}/{round_number}')
    return [randomizer.sample(('pin', 'aa', 'branch'), 3) for _ in range(count)]


def _timings(runs, seed):
    names = tuple(runs[0]['pin'].timings)
    if not names or any(set(run[arm].timings) != set(names) for run in runs for arm in ('pin', 'aa', 'branch')):
        message = 'Timing runs did not exercise the same steps.'
        raise EvidenceError(message)
    return {name: {metric: timing_verdict(
        *([run[arm].timings[name][metric] for run in runs] for arm in ('pin', 'aa', 'branch')), seed=seed)
        for metric in ('elapsed_ms', 'long_task_ms')} for name in names}


def _timing_verdict(metrics):
    return _verdict([entry['verdict'] for step in metrics.values() for entry in step.values()])


def _sample_record(run, capture):
    files = {name: path for name, path in run.facts.get('commands', {}).items()
             if isinstance(path, str) and Path(path).is_file()}
    evidence = {'facts': run.facts, 'timings': run.timings, 'problem': run.problem, 'step': run.step,
                'available_captures': files, 'forbidden_page_requests': run.background.get('unexpected_page_requests')}
    if capture:
        evidence['cost_capture'] = {key: run.background[key] for key in ('activity', 'compiles', 'events', 'tracking', 'independent_cost_probe')
                                    if key in run.background}
    return evidence


def _factory_accepts_attempt(open_target):
    return any(param.kind == Parameter.VAR_KEYWORD or (param.name == 'attempt'
               and param.kind in (Parameter.KEYWORD_ONLY, Parameter.POSITIONAL_OR_KEYWORD))
               for param in signature(open_target).parameters.values())


def _execute_round(directory, open_target, configuration, schedule, *, round_number, dark=False,
                   language='en', capture=False):
    samples, expected, forbidden = [], None, 0
    supports_attempt = _factory_accepts_attempt(open_target)
    for index, order in enumerate(schedule):
        triple = {}
        path = directory / f'round-{round_number}-{index:02}.json'
        for position, arm in enumerate(order):
            attempt = {'pin': PIN, 'configuration': configuration, 'arm': arm, 'round': round_number,
                       'sample': index, 'position': position, 'order': order, 'language': language,
                       'dark': dark, 'capture': capture, 'plan': str(directory.parent / 'plan.json'),
                       'sample_record': str(path), 'comparison': str(directory / 'comparison.json') if capture else None,
                       'phase': 'setup', 'status': 'started'}
            observed = _Run({}, {}, {}, {}, step='setup')
            try:
                factory_options = {'attempt': attempt} if supports_attempt else {}
                with open_target(configuration, arm, round_number, index, dark=dark, language=language,
                                 **factory_options) as target:
                    observed = _observe(target, configuration, arm, capture=capture, dark=dark, language=language)
                if not observed.problem:
                    key = _environment_key(observed.facts)
                    if expected is None:
                        expected = key
                    if key != expected:
                        observed.problem = 'The fixture, Chrome build, server options or host changed between runs.'
                attempt['status'] = 'incomplete' if observed.problem else 'completed'
            except _UNAVAILABLE as error:
                observed.problem = observed.problem or type(error).__name__
                attempt['status'] = 'incomplete'
            except _RUN_FAILURES as error:
                observed.problem = observed.problem or type(error).__name__
                observed.failed = True
                attempt['status'] = 'failed'
            finally:
                if attempt['status'] == 'started':
                    attempt['status'] = 'aborted'
                if observed.step == 'setup':
                    observed.step = attempt['phase']
                observed.facts = attempt | observed.facts
                triple[arm] = observed
                _write(path, {name: _sample_record(run, capture) for name, run in triple.items()},
                       mode='x' if position == 0 else 'w')
            if arm == 'branch':
                forbidden += observed.background.get('unexpected_page_requests', 0)
            if observed.problem:
                break
        samples.append(triple)
        if any(run.problem for run in triple.values()):
            failed = forbidden or any(run.failed for run in triple.values())
            return samples, {'verdict': 'failed' if failed else 'unverified', 'round': round_number,
                             'sample': index, 'forbidden_page_requests': forbidden,
                             'problems': {arm: {'step': run.step, 'reason': run.problem}
                                          for arm, run in triple.items() if run.problem}}
        if index == 0 and capture:
            comparison = _compare_runs(triple, directory)
            _write(directory / 'comparison.json', comparison)
    return samples, {'verdict': 'failed' if forbidden else 'passed', 'forbidden_page_requests': forbidden}


def _load_comparison(directory):
    try:
        comparison = json.loads((directory / 'comparison.json').read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {'verdict': 'not run', 'reason': 'No comparison was written.'}
    except (OSError, ValueError):
        return {'verdict': 'unverified', 'reason': 'The comparison could not be read.'}
    if not isinstance(comparison, dict) or comparison.get('verdict') not in ('passed', 'failed', 'unverified'):
        return {'verdict': 'unverified', 'reason': 'The comparison has no valid verdict.'}
    if comparison['verdict'] == 'passed' and not _complete_comparison(comparison):
        return comparison | {'verdict': 'unverified', 'reason': 'A passing comparison lacks complete paired evidence.'}
    return comparison


def _complete_comparison(comparison):
    steps = comparison.get('steps')
    background = comparison.get('background')
    if not isinstance(steps, dict) or not steps or not isinstance(background, dict):
        return False
    return (all(_render_step(step) == 'passed' and step.get('verdict') == 'passed' and not step['incomplete']
                for step in steps.values()) and background.get('verdict') == 'passed'
            and all(_menu_measurement(comparison, arm) is not None for arm in ('pin', 'branch')))


def _configuration(directory, open_target, configuration, plan, seed):
    _, evidence = _execute_round(directory, open_target, configuration, plan['initial'][:1], round_number=-1,
                                 capture=True)
    first, capture = _execute_round(directory, open_target, configuration, plan['initial'], round_number=0)
    capture = capture | {'evidence_round': evidence, 'verdict': _verdict([capture['verdict'], evidence['verdict']])}
    comparison = _load_comparison(directory)
    result = {'capture': capture, 'comparison': comparison, 'sample_count': len(first)}
    if len(first) != SAMPLES or any(run.problem for run in first[-1].values()):
        return result | {'verdict': _verdict([capture['verdict'], comparison['verdict']]),
                         'speed': {'verdict': 'unverified'}}
    measured = _timings(first, seed)
    result['speed'] = {'initial': measured}
    speed = _timing_verdict(measured)
    if any(entry['verdict'] == 'unverified' for step in measured.values() for entry in step.values()):
        rerun, repeated_capture = _execute_round(directory, open_target, configuration, plan['rerun'], round_number=1)
        result['rerun_count'] = len(rerun)
        result['speed']['rerun_capture'] = repeated_capture
        if len(rerun) == SAMPLES * 2 and not any(run.problem for run in rerun[-1].values()):
            if _environment_key(first[0]['pin'].facts) != _environment_key(rerun[0]['pin'].facts):
                result['speed']['rerun_problem'] = 'The timing rerun used a different environment.'
            else:
                repeated = _timings(rerun, seed)
                result['speed']['rerun'] = repeated
                speed = _verdict([repeated[name][metric]['verdict'] if value['verdict'] == 'unverified'
                                  else value['verdict'] for name, step in measured.items() for metric, value in step.items()])
        speed = _verdict([speed, repeated_capture['verdict']])
    result['speed']['verdict'] = speed
    return result | {'verdict': _verdict([capture['verdict'], comparison['verdict'], speed])}


_GUARD_SQL = {
    'readiness_table_checks': r'\bFROM pg_(?:class|tables)\b.*\bcrm_offline_(?:operation|journal)\b',
    'fence_lock': r'\bSELECT\s+pg_advisory_xact_lock\b|\bSELECT .*\bFROM crm_offline_journal\b.*\bFOR UPDATE\b',
    'journal_upsert': r'\bINSERT INTO crm_offline_journal\b',
    'operation_insert': r'\bINSERT INTO crm_offline_operation\b',
    'record_lock': r'\bFROM (?:crm_lead|res_partner)\b.*\bFOR UPDATE\b',
    'receipt_lookup': r'\bFROM crm_offline_operation\b.*\bWHERE key\s*=',
    'receipt_access_reads': r'\bSELECT\b.*\bFROM crm_lead\b',
    'confirmation_update': r'\bUPDATE crm_offline_operation\s+SET confirmed_date\b',
    'watermark_update': r'\bUPDATE crm_offline_journal\s+SET settled_through\b',
}
_MOBILE = Viewport(375, 667, touch=True)


def _guard_costs(statements):
    normalized = [' '.join(row.replace('"', '').split()) for row in statements]
    return {name: sum(bool(re.search(pattern, row, re.I)) for row in normalized)
            for name, pattern in _GUARD_SQL.items()}


def measure_phone_costs(target, ui):
    """Measure phone boot and protected actions on a disposable upgraded fixture."""
    chrome = target.chrome
    driver = _Desktop(target, capture=False, dark=False, language='en', viewport=_MOBILE)
    chrome.install_parity_probe(_PROBE.replace('PHONE_REPLAY', 'true'))
    evidence = {'facts': _facts(target, target.database.spec.preset, 'branch'), 'actions': {}}
    sql = len(target.read_sql())
    try:
        ui.login(driver.records['action_owners']['default'])
        ui.visible(_KANBAN)
        deadline = time.monotonic() + SETTLE_SECONDS
        while True:
            network = chrome.network_records(target_type='page')
            ready = [row for row in network if _path(row) == '/crm/offline/ready']
            primed = [(model, row) for row in network if (model := _prime(row)) is not None]
            ready_count = sum(map(_ready_completed, ready))
            primed_models = Counter(model for model, row in primed if _rpc_completed(row))
            if (ready_count and primed_models.keys() == _PRIME_FIELDS.keys()) or time.monotonic() >= deadline:
                break
            time.sleep(.05)
        evidence.update(phone_readiness_requests=len(ready), phone_priming_requests=len(primed),
                        readiness_responses=ready_count, priming_responses=primed_models.total(),
                        priming_models=dict(primed_models),
                        readiness_sql=_guard_costs(target.read_sql()[sql:])['readiness_table_checks'])

        def save_name(value):
            ui.edit('.o_form_view [name=name] :is(input, textarea)', value)
            ui.click(_SAVE)

        evidence['current_action'] = 'contact'
        driver.lead('contact')
        ui.ready()
        ui.wait('''(() => {
            const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
            return crm.isPhoneOrApp() && !crm.state.checking && crm.state.keyAvailable;
        })()''')
        lead = driver.records['leads']['contact']
        for name in ('contact', 'confirmation'):
            evidence['current_action'] = name
            value = f'Offline Gate protected {name}'
            result = _phone_attempt(driver, lambda: save_name(value))
            rows = target.observer.business_snapshot([lead])['rows']['crm_lead']
            result['committed_name'] = len(rows) == 1 and rows[0]['name'] == value
            evidence['actions'][name] = result
            if not result['committed_name'] or result['phone_strict_intake_ms'] is None:
                evidence['problem'] = 'The phone edit did not commit through a matched strict intake and guard.'
                return evidence
            if name == 'contact':
                _await_phone_settlement(chrome)
        evidence['current_action'] = 'duplicate_receipt'
        evidence['actions']['duplicate_receipt'] = _phone_attempt(driver, lambda: _repeat_receipt(chrome), intake=False)
    except (EvidenceError, DevToolsError, LookupError, TimeoutError) as error:
        evidence['problem'] = str(error) if isinstance(error, EvidenceError) else type(error).__name__
    else:
        evidence.pop('current_action', None)
    return evidence


def _await_phone_settlement(chrome):
    deadline = time.monotonic() + SETTLE_SECONDS
    while time.monotonic() < deadline:
        journal = chrome.storage_snapshot()['indexeddb'].get('journal')
        if journal and not journal['queue'] and (journal['counter'] or {}).get('settled', 0) >= 1:
            return
        time.sleep(.05)
    message = 'The phone did not retire the first edit before the next dispatch.'
    raise EvidenceError(message)


def _repeat_receipt(chrome):
    if not chrome.evaluate('window.__crmGateRepeatGuard()'):
        message = 'The repeated guarded request did not return a receipt.'
        raise EvidenceError(message)


def _phone_attempt(driver, action, *, intake=True):
    target = driver.target
    start = len(target.chrome.network_records())
    activity = len(target.chrome.parity_events)
    sql = len(target.read_sql())
    action()
    deadline = time.monotonic() + SETTLE_SECONDS
    while True:
        requests = [row for row in target.chrome.network_records(since=start)
                    if _path(row) == '/crm/offline/call_kw/crm.lead/web_save']
        acknowledgements = sum(map(_rpc_completed, requests))
        if (requests and all(row['state'] in ('finished', 'failed') for row in requests)
                and all(row.get('body', {}).get('reason') != 'awaiting DevTools' for row in requests)):
            break
        if time.monotonic() >= deadline:
            break
        time.sleep(.05)
    operations = [row.get('post', {}).get('value', {}).get('params', {}).get('offline', {}).get('op')
                  for row in requests]
    records = [row for row in target.chrome.parity_events[activity:] if row['type'] == 'intake']
    strict = [row for row in records if row['durability'] == 'strict' and 'start' in row]
    duration = None
    if (intake and len(requests) == len(records) == len(strict) == 1 and operations[0]
            and operations[0] == strict[0].get('operation')
            and strict[0]['start'] <= strict[0]['at'] <= requests[0]['wall_time_ms']):
        duration = strict[0]['at'] - strict[0]['start']
    uid = driver.records['users'][driver.records['action_owners']['default']]
    ledger = [row for row in target.observer.ledger(user_id=uid) if equality_token(row['key']) in operations]
    statements = target.read_sql()[sql:]
    costs = _guard_costs(statements)
    if intake:
        costs.pop('receipt_access_reads')
    return {'phone_strict_intake_ms': duration, 'guarded_dispatches': len(requests),
            'guarded_responses': acknowledgements, 'window_statements': len(statements),
            'strict_transactions': len(strict), 'phone_guard_statements': costs,
            'committed_outcomes': [row['outcome'] for row in ledger],
            'committed_duplicates': sum(row['duplicate_count'] for row in ledger)}


class _ThemeDesktop(_Desktop):
    def _settled(self, start):
        super()._settled(start, background_paths=('/bus/websocket_worker_bundle',))

    def step(self, name, action, *, request=None):
        super().step(name, action, request=request)
        dom = self._dom()
        if dom['client']:
            native = self.chrome.evaluate('''({
                stylesheets: [...document.styleSheets].map(sheet => sheet.href ?? ''),
                scheme: getComputedStyle(document.querySelector('.o_web_client'))
                    .getPropertyValue('--o-webclient-color-scheme').trim(),
                foreground: getComputedStyle(document.body).color,
                background: getComputedStyle(document.body).backgroundColor,
            })''')
            self.palette[name] = native
            expected = 'web.assets_web_dark' if self.chrome.viewport.dark else 'web.assets_web'
            rtl = r'\.rtl' if self.language == 'ar_001' else ''
            if not any(re.search(rf'/web/assets/.*/{expected}{rtl}(?:\.autoprefixed)?\.min\.css(?:$|\?)', url)
                       for url in native['stylesheets']):
                raise EvidenceError(f'The client did not load {expected}.')
            direction = 'rtl' if self.language == 'ar_001' else 'ltr'
            if (dom['clientLang'] or '').replace('-', '_') != self.language or dom['clientDirection'] != direction or dom['offline']:
                message = 'The healthy client did not use the requested locale or showed offline status.'
                raise EvidenceError(message)
        self.steps[name] = self.chrome.screenshot(f'{name}.png')


def capture_theme_rendering(target, dark, language):
    driver = _ThemeDesktop(target, capture=False, dark=dark, language=language)
    driver.palette = {}
    target.chrome._page_call('Network.setCookie', {'url': target.chrome.origin, 'name': 'color_scheme',
                                                   'value': 'dark' if dark else 'light', 'path': '/'})
    problem = None
    try:
        driver.run()
    except (EvidenceError, DevToolsError, LookupError, TimeoutError) as error:
        problem = f'{driver.current}: {error}'
    if dark and any(sample['scheme'] != 'dark' for sample in driver.palette.values()):
        problem = ' '.join(filter(None, (problem, 'The dark stylesheet did not render a dark palette.')))
    _write(target.chrome.run_dir / 'palette.json', driver.palette)
    return driver.steps, problem


def compare_theme_rendering(directory, captures):
    failures = {arm: problem for arm, (_, problem) in captures.items() if problem}
    pin, control, branch = (captures[name][0] for name in ('pin', 'aa', 'branch'))
    steps = {}
    for name in sorted(pin.keys() & control.keys() & branch.keys()):
        mask = _pixel_mask(pin[name], control[name])
        mask.save(directory / f'{name}-aa.png')
        steps[name] = _pixel_delta(pin[name], branch[name], mask)
    complete = bool(steps) and pin.keys() == control.keys() == branch.keys() and not failures
    verdict = _verdict([*map(_pixel_verdict, steps.values()), 'passed' if complete else 'failed'])
    return {'verdict': verdict, 'pixels': steps, 'problems': failures}


def _menu_measurement(comparison, arm):
    background = comparison.get('background')
    menu = background.get('changed_menu_fence_ms') if isinstance(background, dict) else None
    value = menu.get(arm) if isinstance(menu, dict) else None
    return value if type(value) in (float, int) and 0 <= value < math.inf else None


_SUPPLEMENTAL_FIELDS = {'first_upgrade_menu_ms', 'phone_strict_intake_ms', 'phone_readiness_requests',
                        'phone_priming_requests', 'phone_guard_statements'}


def _collect_supplemental(probe, *args):
    if probe is None:
        return {'problem': 'No supplemental measurement ran.'}
    try:
        return probe(*args)
    except (*_UNAVAILABLE, *_RUN_FAILURES) as error:
        return {'problem': type(error).__name__}


def _supplemental(sample, comparison):
    menu = _menu_measurement(comparison, 'branch')
    observed = {name: value for name, value in sample.items() if name in _SUPPLEMENTAL_FIELDS
                and type(value) in (float, int) and 0 <= value < math.inf}
    if menu is not None:
        observed.setdefault('first_upgrade_menu_ms', menu)
    actions = sample.get('actions', {})
    committed = [actions.get(name, {}) for name in ('contact', 'confirmation')]
    if all(row.get('committed_name') and row.get('phone_strict_intake_ms') is not None for row in committed):
        observed.setdefault('phone_strict_intake_ms', statistics.mean(row['phone_strict_intake_ms'] for row in committed))
        if 'duplicate_receipt' in actions:
            observed.setdefault('phone_guard_statements', sum(sum(row['phone_guard_statements'].values())
                                                              for row in actions.values()))
    return {'first_upgrade_menu_ms': observed.get('first_upgrade_menu_ms'), 'paired_first_upgrade_menu_ms': menu,
            'phone': sample, 'measurements': observed, 'unmeasured': sorted(_SUPPLEMENTAL_FIELDS - observed.keys()),
            'evidence_files': sample.get('evidence_files', {})}


def _render_step(step):
    differences = step.get('differences') if isinstance(step, dict) else None
    incomplete = step.get('incomplete') if isinstance(step, dict) else None
    pixels = differences.get('pixels') if isinstance(differences, dict) else None
    verdict = _pixel_verdict(pixels)
    if verdict == 'passed' and (not isinstance(incomplete, dict) or incomplete.keys() & {'capture', 'rendering', 'dom'}):
        return 'unverified'
    return verdict


def _render_check(samples, capture, comparison):
    compared = comparison.get('steps')
    verdicts = [capture['verdict'], 'failed' if comparison['verdict'] == 'failed' else 'passed']
    if not isinstance(compared, dict) or not compared:
        return {'verdict': _verdict([*verdicts, 'unverified']), 'reason': 'No paired rendering steps were available.'}
    results = {name: _render_step(step) for name, step in compared.items()}
    arms = samples[0] if len(samples) == 1 else {}
    complete = (set(arms) == {'pin', 'aa', 'branch'} and all(
        not run.problem and run.steps.keys() == compared.keys()
        and all(step.png and not step.incomplete for step in run.steps.values()) for run in arms.values()))
    return {'verdict': _verdict([*verdicts, 'passed' if complete else 'unverified', *results.values()]),
            'steps': results, 'complete_pairs': complete}


def run_p1(run_dir, open_target, *, seed=SEED, supplemental=None, render_variants=()):
    """Run desktop parity with fresh pin, control and branch targets from the same dump.

    :param open_target: Context manager factory accepting preset, arm, round, sample, dark, language and optional attempt evidence.
    :param render_variants: Pairs of dark-mode setting and language for separate rendering checks.
    :param supplemental: Collector for cold upgrade menus and protected phone costs.
    :return: Independent desktop and rendering verdicts with evidence under run_dir.
    """
    directory = Path(run_dir).resolve()
    render_variants = tuple(render_variants)
    if directory.is_relative_to(Path(__file__).resolve().parents[4]):
        message = 'Keep parity evidence outside the checkout.'
        raise ValueError(message)
    if any(not re.fullmatch(r'[a-z]{2,3}(?:_[A-Z0-9]{2,3})?', lang) for _, lang in render_variants):
        message = 'Use a language code such as en or ar_001.'
        raise ValueError(message)
    directory.mkdir(mode=0o700)
    plan = {name: {'initial': _schedule(seed, SAMPLES, name, 0), 'rerun': _schedule(seed, SAMPLES * 2, name, 1)}
            for name in CONFIGURATIONS}
    _write(directory / 'plan.json', {
        'pin': PIN, 'seed': seed, 'samples': SAMPLES, 'rerun_samples': SAMPLES * 2, 'resamples': RESAMPLES,
        'viewport': [1920, 1080], 'schedule': plan, 'render_variants': render_variants,
        'elapsed_ms': 'Time from input or navigation until the view renders and page requests settle.',
        'long_task_ms': 'Total main-thread long-task duration within the measured step.',
        'idle_seconds': IDLE_SECONDS, 'settle_seconds': SETTLE_SECONDS,
        'mask_lineage': 'Only differences within the same step of the two pinned runs can supply masks.',
    })
    configurations, rendering = {}, {}
    for name in CONFIGURATIONS:
        profile = directory / name
        profile.mkdir(mode=0o700)
        legacy_factory = not _factory_accepts_attempt(open_target)
        measurements = _collect_supplemental(supplemental, name) if legacy_factory else None
        configurations[name] = outcome = _configuration(profile, open_target, name, plan[name], seed)
        if measurements is None:
            measurements = _collect_supplemental(supplemental, name)
        outcome['supplemental'] = _supplemental(measurements, outcome['comparison'])
        for dark, language in render_variants:
            label = f'{name}-{language}-{"dark" if dark else "light"}'
            variant = directory / label
            variant.mkdir(mode=0o700)
            samples, captures = _execute_round(variant, open_target, name, plan[name]['initial'][:1], round_number=-1,
                                               dark=dark, language=language, capture=True)
            comparison = _load_comparison(variant)
            rendering[label] = {'dark': dark, 'language': language, 'capture': captures,
                                **_render_check(samples, captures, comparison)}
    result = {'verdict': _verdict([item['verdict'] for item in configurations.values()]),
              'configurations': configurations,
              'f10_desktop_rendering': {'verdict': _verdict([item['verdict'] for item in rendering.values()])
                                        if rendering else 'not run', 'variants': rendering}}
    _write(directory / 'result.json', result)
    return result
