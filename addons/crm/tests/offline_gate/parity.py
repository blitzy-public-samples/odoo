# Part of Odoo. See LICENSE file for full copyright and licensing details.

import hashlib
import io
import json
import math
import random
import re
import statistics
import sys
import time
from collections import Counter, defaultdict
from collections.abc import Callable, Sequence
from copy import deepcopy
from dataclasses import dataclass, field
from decimal import Decimal
from inspect import Parameter, signature
from itertools import pairwise
from pathlib import Path
from subprocess import CalledProcessError, TimeoutExpired
from tarfile import TarError
from urllib.parse import urlencode

if __name__ == '__main__':
    guidance = 'For gate options, run: python addons/crm/tests/offline_gate/run_gate.py --help\n'
    if sys.argv[1:] in (['-h'], ['--help']):
        sys.stdout.write(f'usage: python parity.py (-h | --help)\n{guidance}')
        raise SystemExit(0)
    sys.stderr.write(f'parity.py does not run the gate directly.\n{guidance}')
    raise SystemExit(2)

from cdp_client import (
    COMPILED_BUNDLE,
    DEPLOY_BUNDLE,
    LOST_FORM_CLASS,
    LOST_VIEW_ROUTE,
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
_TIMING_REPEAT_POLICY = {
    'control_arms': ('pin', 'aa'), 'per_round_limit': 1, 'initial_limit': 2, 'rerun_limit': 4,
    'trigger': 'A pinned control arm stops without a result in a timing round.',
    'replacement': 'Discard the incomplete round and repeat it once in the same arm order.',
}
_STATIC = re.compile(r'^/(?:web/assets/|[\w]+/static/)[^/].*')
_SQL_TOKEN = re.compile(r"'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"|\$[a-zA-Z_]*\$|[a-zA-Z_][\w$]*|\d+(?:\.\d+)?|[^\s]")
_SAVEPOINT = re.compile(r'(?:SAVEPOINT|(?:RELEASE|ROLLBACK TO) SAVEPOINT) "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"')
_OFFLINE_ROUTE = re.compile(r'^/crm/offline(?:/|$)')
_PRIME_FIELDS = {
    'crm.stage': ['id', 'name', 'sequence', 'is_won', 'team_ids'],
    'crm.lost.reason': ['id', 'name'],
    'res.users': ['id', 'display_name'],
}
_BODY_KINDS = {'binary', 'form', 'html', 'json', 'text'}
_WORKER_SCRIPT = '/web/service-worker.js'
_MENU_ROUTE = '/web/webclient/load_menus'
_READY_ROUTE = '/crm/offline/ready'
_LOST_REASONS_ROUTE = '/web/dataset/call_kw/crm.lost.reason/name_search'
_MAIL_SNAPSHOT_XIPS = ('__store_version__', 'snapshot', 'xip_list')
_MARKERS = ('viewButtonMarker', 'stageMarker', 'quickAddMarker', 'noteMarker', 'activityDoneMarker',
            'isDegradedCrmAction')
_JOURNAL_KEY_SLOTS = ('readKey', 'queueKey', 'wrappedKey', 'recoveryKey', 'revision', 'mappingKey')
_PROBE = r'''(() => {
    if (globalThis.__crmGateProbe) return;
    globalThis.__crmGateProbe = true;
    const clock = () => performance.timeOrigin + performance.now();
    const emit = (type, data) => __crmGateEvent(JSON.stringify({type, at: clock(), ...data}));
    const rootScope = '/odoo';
    const lineage = data => ({epoch: data?.epoch, request: data?.requestId, scope: data?.scope,
                               generation: data?.generation});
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
    const journalTransactions = new WeakMap();
    const crmTransactions = new WeakMap();
    const lostReplies = new WeakMap();
    const idleLostCaptures = new WeakMap();
    const lostValues = new WeakMap();
    const lostCiphertexts = new WeakMap();
    const rpcTransactions = new WeakMap();
    const menuTransactions = new WeakMap();
    const menuOwnerReads = new Map();
    const menuStore = 'menu';
    const menuVersions = '__DBVersion__';
    const menuVersionKey = '__version__';
    const nativeMenuResponses = new WeakMap();
    const decodedMenus = new WeakMap();
    const readyRequests = new WeakMap();
    const snapshotSaves = new Set();
    const menuFences = new Set();
    const menuDatabases = new WeakMap();
    let nativeSerialization, snapshotSave, menuTransactionSource;
    let menuRequestSequence = 0;
    let crmSequence = 0;
    let journalSequence = 0;
    let rpcSequence = 0;
    let menuSequence = 0;
    wrap(IDBDatabase.prototype, 'transaction', function (native, args) {
        const tx = native.apply(this, args);
        if (this.name === 'offline_queue' && tx.mode === 'readwrite') {
            txStarts.set(tx, clock());
            if (tx.objectStoreNames.contains('scope')) {
                const journal_tx = ++journalSequence;
                journalTransactions.set(tx, journal_tx);
                tx.addEventListener('complete', event => {
                    if (event.isTrusted) emit('journal-commit', {journal_tx});
                }, {once: true});
            }
        }
        if (this.name === 'crm_offline' && tx.mode === 'readwrite') {
            const crm_tx = ++crmSequence;
            crmTransactions.set(tx, crm_tx);
            tx.addEventListener('complete', event => {
                if (event.isTrusted) emit('crm-commit', {crm_tx});
            }, {once: true});
        }
        if (this.name === 'webclient_menu' && tx.mode === 'readwrite' && tx.objectStoreNames.length === 2 &&
                tx.objectStoreNames.contains(menuStore) && tx.objectStoreNames.contains(menuVersions)) {
            const menu_tx = ++menuSequence;
            menuTransactions.set(tx, {menu_tx, versionChanged: false, source: menuTransactionSource});
            tx.addEventListener('complete', event => {
                if (event.isTrusted) emit('menu-commit', {menu_tx});
            }, {once: true});
        }
        return tx;
    });
    wrap(IDBObjectStore.prototype, 'get', function (native, args) {
        const request = native.apply(this, args);
        const tx = this.transaction;
        if (tx.db.name === 'offline_queue' && tx.mode === 'readonly' && tx.objectStoreNames.length === 1 &&
                this.name === 'scope' && Array.isArray(args[0]) && args[0].length === 1 && args[0][0] === 'active' &&
                !menuOwnerReads.has(tx)) {
            menuOwnerReads.set(tx, null);
            request.addEventListener('success', event => {
                if (event.isTrusted) menuOwnerReads.set(tx, request.result);
            }, {once: true});
            const forget = () => menuOwnerReads.delete(tx);
            tx.addEventListener('complete', forget, {once: true});
            tx.addEventListener('abort', forget, {once: true});
        }
        const menu = menuTransactions.get(tx);
        if (menu && this.name === menuVersions && args[0] === menuVersionKey) {
            request.addEventListener('success', event => {
                const version = globalThis.odoo?.loader?.modules.get('@web/session')?.session.registry_hash;
                if (event.isTrusted && version) menu.versionChanged = request.result !== version;
            }, {once: true});
        }
        return request;
    });
    const journalKeySlots = JOURNAL_KEY_SLOTS;
    const logoutOwners = new WeakMap();
    const logoutLineages = new Map();
    let logoutTransactions = 0;
    const epochPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const isLookupToken = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
    function pipelineAddress(key) {
        if (!Array.isArray(key) || typeof key[0] !== 'string' || !epochPattern.test(key[0]) ||
            key[1] !== 'data' || !isLookupToken(key[2]) || !isLookupToken(key[4])) return {};
        return {epoch: key[0], pipelineAddress: JSON.stringify([key[2], key[4]])};
    }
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
    function offlineCacheAddress(store, op, key, value) {
        if (!['put', 'clear', 'delete'].includes(op) || typeof document === 'undefined') return null;
        const modules = globalThis.odoo?.loader?.modules;
        const db = modules?.get('@web/session')?.session.db;
        const user = modules?.get('@web/core/user')?.user;
        const uid = user?.userId;
        if (typeof db !== 'string' || !db || !Number.isSafeInteger(uid) || uid < 1) return null;
        const scope = modules.get('@web/core/offline/offline_scope');
        const owner = scope?.getBoundOfflineOwner();
        if (scope && (owner?.state !== 'active' || owner.db !== db || owner.uid !== uid ||
            typeof owner.epoch !== 'string' || !epochPattern.test(owner.epoch))) return null;
        const suffix = scope ? `:${JSON.stringify([db, uid])}:` : '';
        const rowKey = scope && op === 'put'
            ? (Array.isArray(key) && key.length === 2 && key[0] === owner.epoch ? key[1] : undefined)
            : key;
        try {
            for (const logical of ['visited-ui-items', 'visited-ui-items-debug']) {
                if (store !== logical + suffix) continue;
                if (op === 'clear') return {uid, logical, key: null};
                if (op !== 'put' || typeof rowKey !== 'string') return null;
                const {action, viewType, resId} = JSON.parse(rowKey);
                const visit = {action, viewType, resId};
                const unsaved = resId === false;
                const marker = unsaved && ['form', 'kanban_quick_create', 'list_quick_create'].includes(viewType) && value === true;
                if (!Number.isSafeInteger(action) || typeof viewType !== 'string' || !viewType ||
                    (resId !== undefined && !Number.isSafeInteger(resId) && !marker) ||
                    rowKey !== JSON.stringify(scope ? {db, uid, ...visit} : visit)) return null;
                return {uid, logical, key: JSON.stringify(visit), ...(marker ? {marker} : {})};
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
                (op === 'put' && !Number.isSafeInteger(rowKey)) ||
                (op === 'delete' && (!scope || !isPrefixRange(key, owner.epoch)))) return null;
            return {uid, logical: 'many2x_' + model, companies, key: op === 'put' ? rowKey : null};
        } catch (error) {
            if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
            return null;
        }
    }
    function menuWrite(menu, store, op, key, value) {
        const modules = globalThis.odoo?.loader?.modules;
        const session = modules?.get('@web/session')?.session;
        if (op === 'clear') return menu.versionChanged ? {menuKind: 'reset'} : {};
        if (op !== 'put') return {};
        if (store === menuVersions && key === menuVersionKey) {
            return menu.versionChanged && value === session?.registry_hash ? {menuKind: 'version'} : {};
        }
        const uid = modules?.get('@web/core/user')?.user.userId;
        if (!session?.registry_hash) return {};
        const owners = [...menuOwnerReads.values()].filter(owner => owner?.state === 'active' &&
            owner.db === session.db && owner.uid === uid && owner.registryHash === session.registry_hash);
        if (!owners.length) return {};
        const scopedKey = debug => JSON.stringify({debug, db: session.db, uid});
        const menuDebug = key === scopedKey(true);
        if (key !== scopedKey(menuDebug)) return {};
        const source = menu.source;
        if (store === menuStore && typeof value === 'string' && value === source?.payload && key === source.key &&
                owners.some(owner => owner.epoch === source.epoch)) {
            const {menuSource, menuRequest, menuDecodedAt} = source;
            return {menuKind: 'payload', menuDebug, menuSource, menuRequest, menuDecodedAt};
        }
        if (store === menuVersions && key === source?.key && value?.ownerVerified === true &&
                value.registryHash === session.registry_hash && value.epoch === source.epoch) {
            return {menuKind: 'stamp', menuDebug};
        }
        return {};
    }
    for (const op of ['add', 'put', 'delete', 'clear']) {
        wrap(IDBObjectStore.prototype, op, function (native, args) {
            const request = native.apply(this, args);
            const db = this.transaction.db.name;
            const store = this.name;
            const key = op === 'delete' ? args[0] : (args[1] ?? args[0]?.key);
            const crmRecord = db === 'crm_offline' && store === 'records';
            const address = crmRecord && key instanceof IDBKeyRange ? key.lower : key;
            let kind = null;
            if (Array.isArray(address)) {
                if (db === 'offline_queue' && store === 'scope') {
                    const [namespace, , , slot] = key;
                    const scopeKey = namespace === 'boot' || (namespace === 'active' && key.length === 1);
                    kind = namespace === 'key' ? (journalKeySlots.includes(slot) ? slot : null) :
                        (scopeKey ? namespace : null);
                } else if (crmRecord && epochPattern.test(address[0])) {
                    kind = address[1] === 'data' ? address[3] : address[1];
                    if (op === 'delete' && isPrefixRange(key, address[0])) kind = 'crm-owner-prefix';
                } else {
                    kind = store === 'scope' ? key[0] : key[2];
                }
            }
            const lostList = crmRecord && op === 'put' && kind === 'primed' && Array.isArray(key) &&
                key.length === 5 && key[1] === 'data' && isLookupToken(key[2]) && key[4] === 'lostReasons';
            if (lostList) kind = 'lostReasons';
            const lost = lostList && lostCiphertexts.get(args[0]?.data);
            const lostProof = lost && lost.epoch === key[0] ? {epoch: key[0], lostRequest: lost.lostRequest} : {};
            if (!['active', ...journalKeySlots, 'boot', 'pipeline', 'latestPipeline', 'pipelineChoice',
                  'pipelineRef', 'lead', 'history', 'historyMeta', 'historyWindow', 'snapshot', 'readiness',
                  'lookupKey', 'accessVersion', 'accessSignature', 'scope', 'crm-owner-prefix', 'lostReasons'].includes(kind)) kind = null;
            let pipelineKey = {}, pipelineSavedAt;
            if (crmRecord && kind === 'pipelineRef' && op === 'delete') {
                if (Array.isArray(key) && key.length === 6 && key[3] === 'pipelineRef' && isLookupToken(key[5])) {
                    pipelineKey = pipelineAddress(key);
                }
                if (pipelineKey.pipelineAddress) kind = 'pipelineRef-exact';
                else if (address.length !== 5 || !isPrefixRange(key, ...address)) kind = null;
            } else if (crmRecord && kind === 'pipeline' && op === 'put' && key?.length === 5) {
                pipelineKey = pipelineAddress(key);
                if (pipelineKey.pipelineAddress) pipelineSavedAt = args[0]?.savedAt;
            }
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
                : kind === 'readiness' && crmRecord ? {epoch: address[0], scope: address[4]} : {};
            const offlineAddress = db === 'offline' ? offlineCacheAddress(store, op, key, args[0]) : undefined;
            const crm_tx = crmRecord ? crmTransactions.get(this.transaction) : undefined;
            let historyScope, historyWindow, historyRange;
            let historyEpoch = crm_tx && kind === 'crm-owner-prefix' ? address[0] : undefined;
            if (crm_tx && ['historyWindow', 'history'].includes(kind) && address?.[1] === 'data' &&
                    /^[a-f0-9]{64}$/.test(address[2]) && /^[a-f0-9]{64}$/.test(address[4])) {
                historyEpoch = address[0];
                historyScope = JSON.stringify([address[2], address[4]]);
                if (kind === 'historyWindow') {
                    if (Array.isArray(key) && key.length === 6 && epochPattern.test(key[5])) historyWindow = key[5];
                    if (op === 'delete' && address.length === 5 && isPrefixRange(key, ...address)) historyRange = true;
                }
            }
            const journal_tx = journalTransactions.get(this.transaction);
            let ownerBoot;
            if (journal_tx && state === 'active' && typeof document !== 'undefined') {
                const [navigation] = performance.getEntriesByType('navigation');
                const navigationAt = performance.timeOrigin + navigation?.requestStart;
                if (args[0].bootAt === navigationAt && navigation.responseStart > 0) {
                    ownerBoot = {readKeyAtBoot: args[0].readKeyAt === navigationAt};
                }
            }
            const rpcReference = db === 'rpc' && op === 'put' && typeof key === 'string' &&
                ['web_search_read', 'web_read', 'web_read_group'].includes(store) &&
                key.startsWith('{"url":"/web/dataset/call_kw/crm.lead/') ? key : undefined;
            let rpc_tx;
            if (rpcReference) {
                const tx = this.transaction;
                if (!rpcTransactions.has(tx)) {
                    const id = ++rpcSequence;
                    rpcTransactions.set(tx, id);
                    tx.addEventListener('complete', event => {
                        if (event.isTrusted) emit('rpc-commit', {rpc_tx: id});
                    }, {once: true});
                }
                rpc_tx = rpcTransactions.get(tx);
            }
            const menu = menuTransactions.get(this.transaction);
            emit('idb', {db, store, op, kind: cleanupKind ?? kind, state, ...shellKey, ...lostProof, ...logoutHandoff, offlineAddress,
                         crm_tx, journal_tx, rpc_tx, ownerBoot, historyEpoch, historyScope, historyWindow, historyRange,
                         ...pipelineKey, pipelineSavedAt, rpcReference, menu_tx: menu?.menu_tx,
                         ...(menu ? menuWrite(menu, store, op, key, args[0]) : {}),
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
    const clientNavigations = new Map();
    let storage, clientWrites = 0;
    async function isOnlineClientBinding(response) {
        const value = await response.clone().json();
        return value && Object.keys(value).length === 4 && epochPattern.test(value.epoch) &&
            value.scope === rootScope && typeof value.registryHash === 'string' && Array.isArray(value.declarations);
    }
    function watchCache(cache, name) {
        if (seenCaches.has(cache)) return;
        seenCaches.add(cache);
        for (const op of ['put', 'delete', 'add', 'addAll']) {
            wrap(cache, op, function (native, args) {
                const requests = op === 'addAll' ? args[0] : [args[0]];
                const urls = Array.from(requests, request => new URL(request.url || request, location.href));
                const keys = urls.map(url => {
                    const generation = url.pathname.match(/^\/\.odoo-offline-worker\/v1\/([^/]+)\/generation\/([^/]+)\/([^/]*)$/);
                    if (generation && epochPattern.test(generation[1]) && epochPattern.test(generation[2])) {
                        const [, epoch, version, part] = generation;
                        const asset = decodeURIComponent(part);
                        return {epoch, generation: version, kind: part === '' ? 'manifest' : part === 'stage' ? 'stage' : 'asset',
                                url: part && part !== 'stage' ? asset : null};
                    }
                    const match = url.pathname.match(/^\/\.odoo-offline-worker\/v1\/([^/]+)\/(\w+)(?:\/(.*))?$/);
                    const tail = match?.[2] === 'asset' && match[3] ? decodeURIComponent(match[3]) : null;
                    const client = /^\/\.odoo-offline-worker\/v1\/client\/[^/]+$/.test(url.pathname);
                    return {epoch: match?.[1], kind: client ? 'client' : match?.[2] || 'legacy', url: tail || (match || client ? null : url.href)};
                });
                const source = /\bat (precacheShell|cacheAsset|bindShell|saveCandidate|settlePrecache)\b/.exec(new Error().stack)?.[1];
                const event = {op, cache: name, kinds: keys.map(key => key.kind), source,
                               epoch: keys.length === 1 ? keys[0].epoch : undefined,
                               generation: keys.length === 1 ? keys[0].generation : undefined,
                               urls: keys.flatMap(key => key.url ? [key.url] : [])};
                if (op === 'put' && name === 'odoo-sw-cache' && keys.length === 1 && keys[0].kind === 'client') {
                    const clientWrite = ++clientWrites;
                    const navigation = clientNavigations.get(urls[0].pathname);
                    const navigationProof = navigation && {navigationAt: navigation.at, urls: [navigation.url]};
                    emit('cache', {...event, ...navigationProof, clientWrite});
                    const proof = !source && navigation && isOnlineClientBinding(args[1]).catch(() => false);
                    const report = async failed => emit('cache-client-result', {clientWrite, failed,
                        source: await proof ? 'captureNavigation' : source});
                    let result;
                    try {
                        result = native.apply(this, args);
                    } catch (error) {
                        void report(true);
                        throw error;
                    }
                    result.then(() => report(false), () => report(true));
                    return result;
                }
                if (op === 'delete' || (op === 'put' && source === 'cacheAsset')) {
                    const start = clock();
                    const result = native.apply(this, args);
                    result.then(removed => emit('cache', {...event, ...(op === 'delete' ? {at: start, removed} : {})}),
                                () => emit('cache', {...event, failed: true}));
                    return result;
                }
                emit('cache', event);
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
        addEventListener('fetch', event => {
            watchCacheStorage();
            const {request, resultingClientId: id, clientId, replacesClientId} = event;
            if (request.method !== 'GET' || request.mode !== 'navigate' || request.destination !== 'document' ||
                    !id || id === clientId || id === replacesClientId) return;
            const url = new URL(request.url);
            if (url.origin !== location.origin || (url.pathname !== rootScope && !url.pathname.startsWith(rootScope + '/'))) return;
            clientNavigations.set(`/.odoo-offline-worker/v1/client/${encodeURIComponent(id)}`, {url: url.href, at: clock()});
        });
        addEventListener('message', event => {
            watchCacheStorage();
            if (event.source?.type === 'window') {
                if (event.data?.type === 'offline_precache') emit('worker-precache', lineage(event.data));
                if (event.data?.type === 'offline_precache_settled') emit('worker-precache-settled', lineage(event.data));
            }
        });
        wrap(globalThis.MessagePort?.prototype, 'postMessage', function (native, args) {
            const data = args[0];
            if (data?.type === 'offline_precache_ack') {
                emit('worker-precache-ack', {...lineage(data), success: data.ready === true,
                                            urls: Array.isArray(data.resources) ? data.resources : []});
            }
            return native.apply(this, args);
        });
        wrap(globalThis, 'fetch', function (native, args) {
            const url = new URL(args[0].url || args[0], location.href);
            const source = /\bat (cacheAsset|bindShell)\b/.exec(new Error().stack)?.[1];
            emit('worker-fetch', {source, urls: [url.href]});
            return native.apply(this, args);
        });
        return;
    }
    watchCacheStorage();
    wrap(globalThis.Response?.prototype, 'json', function (native, args) {
        const body = native.apply(this, args);
        const request = nativeMenuResponses.get(this);
        if (request) {
            body.then(menus => {
                if (Array.isArray(menus?.root?.children)) {
                    decodedMenus.set(menus, {menuSource: 'native', menuRequest: request, menuDecodedAt: clock()});
                }
            }, () => {});
        }
        return body;
    });
    wrap(JSON, 'stringify', function (native, args) {
        const payload = native.apply(this, args);
        const decoded = decodedMenus.get(args[0]);
        if (snapshotSave && Array.isArray(args[0]?.root?.children)) {
            snapshotSave.source = !snapshotSave.serialized && decoded?.menuSource === 'readiness' &&
                decoded.snapshot === snapshotSave.snapshot ? {...decoded, payload} : null;
            snapshotSave.serialized = true;
        } else if (decoded?.menuSource === 'native' && /\bat updateMenus\b/.test(new Error().stack)) {
            nativeSerialization = {...decoded, payload};
        }
        return payload;
    });
    wrap(globalThis, 'fetch', function (native, args) {
        const [path, options] = args;
        const route = typeof path === 'string' ? path.split('?')[0] : undefined;
        if (route === MENU_ROUTE && (options?.method ?? 'GET') === 'GET') {
            const url = new URL(path, location.href).href;
            const requestId = ++menuRequestSequence;
            const request = native.apply(this, args);
            request.then(response => {
                if (options?.cache === 'no-store' && response.status === 200 && !response.redirected &&
                        response.url === url && !response.headers.has('X-Odoo-Menu-Owner') &&
                        !new Headers(options?.headers).has('X-Odoo-Menu-Owner')) {
                    nativeMenuResponses.set(response, requestId);
                }
            }, () => {});
            return request;
        }
        if (options?.method !== 'POST' || route !== '/web/session/logout') {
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
    const lostWizardRendered = () => Boolean(document.querySelector('.modal [name=lost_reason_id]')?.getClientRects().length);
    let capturing;
    let idle = false;
    const ownerIdle = () => emit('owner-idle', {boot: performance.timeOrigin});
    wrap(globalThis, 'requestIdleCallback', function (native, args) {
        const [callback, ...options] = args;
        const capture = capturing;
        return native.call(this, deadline => {
            if (capture?.method === 'saveLostReasons') {
                const {method, lostRequest, getOwner, current, choices, rendered} = capture;
                const epoch = getOwner()?.epoch;
                if (epoch) {
                    idleLostCaptures.set(current, {epoch, lostRequest, choices});
                    emit('crm-capture', {method, epoch, lostRequest, rendered: rendered || lostWizardRendered(),
                                         boot: performance.timeOrigin});
                }
            } else if (capture) {
                emit('crm-capture', {...capture, boot: performance.timeOrigin});
            }
            if (callback.name === 'registerOnlineOwner') ownerIdle();
            idle = true;
            try {
                return callback(deadline);
            } finally {
                idle = false;
            }
        }, ...options);
    });
    const guarded = new WeakMap();
    let last;
    wrap(XMLHttpRequest.prototype, 'open', function (native, args) {
        const url = new URL(args[1], location.href);
        readyRequests.delete(this);
        guarded.delete(this);
        if (args[0] === 'POST' && url.origin === location.origin) {
            if (url.pathname === READY_ROUTE) readyRequests.set(this, {url: url.href});
            if (PHONE_REPLAY && url.pathname.startsWith('/crm/offline/call_kw/')) guarded.set(this, url.href);
        }
        return native.apply(this, args);
    });
    wrap(XMLHttpRequest.prototype, 'send', function (native, args) {
        if (readyRequests.has(this)) readyRequests.get(this).sent = true;
        if (guarded.has(this)) last = [guarded.get(this), args[0]];
        return native.apply(this, args);
    });
    if (PHONE_REPLAY) {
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
            const resources = Array.isArray(data.assets) ? data.assets.map(asset => asset.url) : data.urls;
            emit('worker-message', {...lineage(data), message: data.type, ended: data.state === 'ended',
                                    scope: location.pathname === rootScope || location.pathname.startsWith(rootScope + '/')
                                        ? rootScope : null,
                                    urls: [this.scriptURL, ...(Array.isArray(resources) ? resources : [])]});
        }
        return native.apply(this, args);
    });
    wrap(globalThis.ServiceWorkerContainer?.prototype, 'register', async function (native, args) {
        const start = clock();
        const registration = await native.apply(this, args);
        emit('worker-register', {start, urls: [new URL(args[0], location.href).href]});
        return registration;
    });
    function observeMenuReport(event) {
        const {data, settings, result} = event.detail;
        const xhr = settings?.xhr;
        const request = readyRequests.get(xhr);
        if (!request?.sent || xhr.responseURL !== request.url || xhr.status !== 200 ||
                data?.params?.menu_snapshot !== true) return;
        const snapshot = result?.menu_snapshot;
        if (!snapshot || typeof snapshot.owner !== 'string' || snapshot.owner !== data.params.owner ||
                typeof snapshot.debug !== 'boolean' || !Array.isArray(snapshot.menus?.root?.children)) return;
        decodedMenus.set(snapshot.menus, {menuSource: 'readiness', menuRequest: data.id, menuDecodedAt: clock(), snapshot});
    }
    async function observeMenuSnapshot(prepare, args) {
        const save = await prepare.apply(this, args);
        if (!save) return save;
        return async function saveVerifiedMenuSnapshot(snapshot) {
            const previous = snapshotSave;
            const record = {snapshot};
            snapshotSaves.add(record);
            let pending;
            try {
                snapshotSave = record;
                try {
                    pending = save.apply(this, arguments);
                } finally {
                    snapshotSave = previous;
                }
                return await pending;
            } finally {
                snapshotSaves.delete(record);
            }
        };
    }
    let runningMenuFence;
    async function observeMenuScope(capture, args) {
        const scope = await capture.apply(this, args);
        wrap(scope, 'run', function (run, values) {
            const [owner, work] = values;
            const stack = new Error().stack;
            let source;
            if (/\bat saveBootMenus\b/.test(stack)) {
                source = nativeSerialization;
                nativeSerialization = undefined;
            } else if (/\bat async saveVerifiedMenuSnapshot\b/.test(stack) && snapshotSaves.size === 1) {
                source = [...snapshotSaves][0].source;
                const {snapshot} = source ?? {};
                if (snapshot?.owner !== `${owner.db}:${owner.uid}` || snapshot.debug !== Boolean(odoo.debug)) source = null;
            }
            if (!source) return run.apply(this, values);
            const fence = {...source, epoch: owner.epoch, key: JSON.stringify({debug: Boolean(odoo.debug), db: owner.db, uid: owner.uid})};
            return run.call(this, owner, async function observeMenuFence() {
                menuFences.add(fence);
                const previous = runningMenuFence;
                let result;
                try {
                    runningMenuFence = fence;
                    try {
                        result = work.apply(this, arguments);
                    } finally {
                        runningMenuFence = previous;
                    }
                    return await result;
                } finally {
                    menuFences.delete(fence);
                }
            });
        });
        return scope;
    }
    function observeMenuDatabase(prototype) {
        wrap(prototype, 'write', function (write, args) {
            const [store, key, value] = args;
            const fence = runningMenuFence ?? (menuFences.size === 1 &&
                /\bat async observeMenuFence\b/.test(new Error().stack) && [...menuFences][0]);
            if (store === menuStore && fence && fence.epoch === this.epoch && fence.key === key && fence.payload === value) {
                menuDatabases.set(this, fence);
            }
            return write.apply(this, args);
        });
        wrap(prototype, '_write', function (write, args) {
            const previous = menuTransactionSource;
            menuTransactionSource = menuDatabases.get(this);
            menuDatabases.delete(this);
            try {
                return write.apply(this, args);
            } finally {
                menuTransactionSource = previous;
            }
        });
    }
    wrap(Map.prototype, 'set', function (native, args) {
        const [name, exports] = args;
        if (name === '@web/webclient/menus/menu_service' && exports?.menuService) {
            wrap(exports.menuService, 'start', async function (method, values) {
                const start = clock();
                const service = await method.apply(this, values);
                emit('menu-ready', {start});
                wrap(service, 'prepareOfflineSnapshot', observeMenuSnapshot);
                return service;
            });
        } else if (name === '@web/core/network/rpc') {
            exports?.rpcBus?.addEventListener('RPC:RESPONSE', observeMenuReport);
            exports?.rpcBus?.addEventListener('RPC:RESPONSE', ({detail: {data, error, result}}) => {
                if (!error && data.params?.model === 'crm.lost.reason' && data.params.method === 'name_search' &&
                        Number.isSafeInteger(data.id) && Array.isArray(result)) {
                    lostReplies.set(result, data.id);
                }
            });
        } else if (name === '@web/core/crypto') {
            wrap(exports?.Crypto?.prototype, 'encrypt', function (encrypt, args) {
                const ciphertext = encrypt.apply(this, args);
                const lost = lostValues.get(args[0]);
                if (!lost) return ciphertext;
                lostValues.delete(args[0]);
                return ciphertext.then(result => {
                    lostCiphertexts.set(result, lost);
                    return result;
                });
            });
        } else if (name === '@web/core/offline/offline_scope') {
            wrap(exports, 'captureOfflineMenuScope', observeMenuScope);
            observeMenuDatabase(exports?.OfflineMenuDB?.prototype);
            wrap(exports, 'setOfflineBootReady', readiness('boot'));
            for (const name of ['bindOfflineChoiceOwner', 'registerOnlineOwner']) {
                wrap(exports, name, function (native, args) {
                    if (idle) ownerIdle();
                    return native.apply(this, args);
                });
            }
        } else if (name === '@mail/views/fields/statusbar_duration/statusbar_duration_field' && Number.isFinite(globalThis.__crmGateStageClock)) {
            wrap(exports.StatusBarDurationField?.prototype, 'getAllItems', function (native, args) {
                const now = luxon.Settings.now;
                luxon.Settings.now = () => globalThis.__crmGateStageClock;
                try {
                    return native.apply(this, args);
                } finally {
                    luxon.Settings.now = now;
                }
            });
        } else if (name === '@crm/offline/crm_offline_store') {
            wrap(exports, 'openCrmOfflineStore', async function (method, values) {
                const store = await method.apply(this, values);
                wrap(store, 'saveReadiness', readiness('readiness'));
                wrap(store, 'savePrimedList', function (save, args) {
                    const [kind, values, options] = args;
                    const lost = idleLostCaptures.get(options?.isCurrent);
                    if (kind === 'lostReasons' && lost) {
                        idleLostCaptures.delete(options.isCurrent);
                        if (lost.choices.length === values.length && values.every(({id, name}, index) => {
                            const [choiceId, choiceName] = lost.choices[index];
                            return id === choiceId && name === choiceName;
                        })) {
                            lostValues.set(values, {epoch: lost.epoch, lostRequest: lost.lostRequest});
                        }
                    }
                    return save.apply(this, args);
                });
                return store;
            });
        } else if (name === '@crm/offline/crm_offline_service' && exports?.crmOfflineService) {
            wrap(exports.crmOfflineService, 'start', function (method, values) {
                const service = method.apply(this, values);
                emit('marker-probe', {});
                wrap(service, 'scheduleDesktopInitialization', function (native, args) {
                    const start = service.startInitialization;
                    if (start && !service.desktopIdleScheduled) {
                        service.startInitialization = function (...values) {
                            if (idle) ownerIdle();
                            return start.apply(this, values);
                        };
                    }
                    return native.apply(this, args);
                });
                wrap(service, 'saveLostReasons', function (save, args) {
                    const [choices, current] = args;
                    const lostRequest = lostReplies.get(choices);
                    if (lostRequest === undefined) return save.apply(this, args);
                    lostReplies.delete(choices);
                    const previous = capturing;
                    capturing = {method: 'saveLostReasons', lostRequest, choices, current, rendered: lostWizardRendered(),
                                 getOwner: () => this.ownerActive && this.owner};
                    try {
                        return save.apply(this, args);
                    } finally {
                        capturing = previous;
                    }
                });
                wrap(service, 'capture', function (capture, parameters) {
                    const [method, args, , savedAt] = parameters;
                    const previous = capturing;
                    const leadIds = method === 'savePipeline' && args?.[0]?.leadIds;
                    capturing = ['savePipeline', 'saveLead', 'saveHistory'].includes(method) ? {
                        method, refs: Array.isArray(leadIds) ? new Set(leadIds).size : 0,
                        pipelineSavedAt: method === 'savePipeline' ? savedAt : undefined,
                    } : undefined;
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
                const isDegraded = service.isDegraded;
                Object.defineProperty(service, 'isDegraded', {configurable: true, get() {
                    if (/\btemplate(?:_\w+)?\b/.test(new Error().stack.split('\n')[2])) {
                        emit('marker', {marker: 'isDegraded'});
                    }
                    return isDegraded;
                }});
                return service;
            });
        }
        return native.apply(this, args);
    });
})()'''.replace('MARKERS', json.dumps(_MARKERS)).replace('JOURNAL_KEY_SLOTS', json.dumps(_JOURNAL_KEY_SLOTS)).replace(
    'MENU_ROUTE', json.dumps(_MENU_ROUTE),
).replace('READY_ROUTE', json.dumps(_READY_ROUTE))


class EvidenceError(RuntimeError):
    """No pass can be inferred from an incomplete observation."""


class ParitySetupFailure(RuntimeError):
    """A fixture contradicted a setup assertion, rather than leaving it unobserved."""


_UNAVAILABLE = (CalledProcessError, TimeoutExpired, DevToolsError, EvidenceError, TimeoutError)
_RUN_FAILURES = (ParitySetupFailure, FixtureEvidenceError, ChromeStartupError, OSError, TarError,
                 OperationalError, *_WEBSOCKET_FAILURES)


@dataclass(frozen=True)
class _Masked:
    value_type: type


def derive_aa_masks(first, second, *, atomic=None):
    """Map differing, same-type control leaves to typed masks."""
    masks = {}

    def visit(left, right, path):
        if type(left) is not type(right) or _same(left, right):
            return
        if (isinstance(left, list) and atomic and atomic(path)
                and all(isinstance(value, str) for value in left + right)):
            masks[path] = _Masked(list)
        elif isinstance(left, dict):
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
    """Apply the recorded masks only to values of the observed type."""
    def visit(item, path):
        if ((mask := masks.get(path)) and type(item) is mask.value_type
                and (not isinstance(item, list) or all(isinstance(value, str) for value in item))):
            return mask
        if isinstance(item, dict):
            return {key: visit(child, (*path, key)) for key, child in item.items()}
        if isinstance(item, (list, tuple)):
            return type(item)(visit(child, (*path, index)) for index, child in enumerate(item))
        return item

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


_SCREENSHOT_WIDTH, _SCREENSHOT_HEIGHT = 1920, 1080
_MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024


def _read_screenshot(png):
    if len(png) > _MAX_SCREENSHOT_BYTES:
        raise EvidenceError(f'The screenshot exceeds {_MAX_SCREENSHOT_BYTES} bytes.')
    try:
        with Image.open(io.BytesIO(png), formats=('PNG',)) as image:
            if image.width > _SCREENSHOT_WIDTH or image.height > _SCREENSHOT_HEIGHT:
                raise EvidenceError(f'The screenshot exceeds the {_SCREENSHOT_WIDTH} by {_SCREENSHOT_HEIGHT} viewport.')
            return image.convert('RGB')
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError) as error:
        message = 'The screenshot is not a readable PNG.'
        raise EvidenceError(message) from error


def _pixel_mask(first, second):
    if first.size != (_SCREENSHOT_WIDTH, _SCREENSHOT_HEIGHT) or first.size != second.size:
        message = 'The screenshot pair does not share the desktop viewport.'
        raise EvidenceError(message)
    r, g, blue = ImageChops.difference(first, second).split()
    return ImageChops.lighter(ImageChops.lighter(r, g), blue).point([0] + [255] * 255)


def _pixel_delta(first, branch, mask):
    if branch.size != mask.size:
        return {'different_dimensions': True}
    changes = _pixel_mask(first, branch)
    missed = ImageChops.subtract(changes, mask)
    return {'compared': mask.width * mask.height, 'masked': mask.histogram()[255],
            'changed': changes.histogram()[255], 'unmasked': missed.histogram()[255]}


def _compare_pixels(pin, control, branch, mask_path):
    first = _read_screenshot(pin)
    mask = _pixel_mask(first, _read_screenshot(control))
    mask.save(mask_path)
    return _pixel_delta(first, _read_screenshot(branch), mask)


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


def _matched_mask(left, right, maskable, *, atomic=None):
    masks = {path: marker for path, marker in derive_aa_masks(left, right, atomic=atomic).items() if maskable(path)}
    return masks if _same(apply_masks(left, masks), apply_masks(right, masks)) else None


def _pair_leftovers(first, second, maskable, *, atomic=None):
    remaining = list(second)
    result = []
    for left in first:
        choices = [(len(mask), index, mask) for index, right in enumerate(remaining)
                   if (mask := _matched_mask(left, right, maskable, atomic=atomic)) is not None]
        if not choices:
            return None
        size, index, masks = min(choices)
        # Equivalent controls may differ in the values that both matches already mask.
        if any(other_size == size and other_mask != masks for other_size, _, other_mask in choices):
            return None
        result.append((left, masks))
        remaining.pop(index)
    return result


def _bag_masks(first, second, identity, maskable, *, atomic=None):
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
        derived = _pair_leftovers(unmatched, [row for group in other.values() for row in group], maskable,
                                  atomic=atomic)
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
    """Pair a running server and browser with an isolated database derived from the common fixture dump."""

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
    feature_assets: frozenset[str] = frozenset()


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
    tokens = _SQL_TOKEN.findall(statement)
    variable_savepoint = _SAVEPOINT.fullmatch(statement.strip()) is not None
    return tuple(('literal', token) if (token.startswith("'") or token[0].isdigit()
                                        or (variable_savepoint and index == len(tokens) - 1)) else ('syntax', token)
                 for index, token in enumerate(tokens))


def _sql_identity(row):
    return tuple(None if kind == 'literal' else value for kind, value in row)


def _unpaired_count_delta(pin, control, branch):
    return {'missing': max(0, min(pin, control) - branch), 'extra': max(0, branch - max(pin, control))}


def _compare_sql_groups(pin, control, branch, *, differences=None):
    groups = defaultdict(lambda: ([], [], []))
    for index, rows in enumerate((pin, control, branch)):
        for row in rows:
            groups[_sql_identity(row)][index].append(row)
    delta, unpaired, lineage = Counter(missing=0, extra=0), [], []
    for identity, (left, right, actual) in groups.items():
        masks = _bag_masks(left, right, _sql_identity, lambda path: len(path) == 2 and path[1] == 1)
        statement = ' '.join(token or '?' for token in identity)
        if masks is None:
            counts = [len(left), len(right), len(actual)]
            unpaired.append({'statement': statement, **dict(zip(('pin', 'aa', 'branch'), counts))})
            changes = _unpaired_count_delta(*counts)
        else:
            changes = _bag_delta(masks, actual, _sql_identity)
            lineage.extend([list(path) for path in fields] for slots in masks.values() for _, fields in slots)
        delta.update(changes)
        if differences is not None and any(changes.values()):
            differences.append({'statement': statement, **changes})
    return dict(delta), unpaired, lineage


def _path(row):
    path = row.get('url', {}).get('path')
    return path if isinstance(path, str) else ''


def _asset(row):
    return COMPILED_BUNDLE.fullmatch(_path(row)) if row['method'] == 'GET' else None


def _transport(row, bundles=None):
    value = {key: row[key] for key in ('method', 'url', 'status', 'state', 'location', 'post', 'body', 'network_error')
             if key in row}
    bundles = bundles or {}
    if _path(row) in bundles and _asset(row):
        return None
    if (body := row.get('body', {})).get('kind') == 'html' and 'parts' in body:
        value['body'] = body | {'parts': [({'asset': bundles.get(part['asset'], part['asset'])}
                                          if 'asset' in part else part) for part in body['parts']]}
    return value


def _bundle_inputs(left, right, actual, feature_assets):
    if not left or left != right or not actual or any(digest is None for _, digest in left + actual):
        return {'verdict': 'unverified', 'reason': 'Bundle source inputs were incomplete or disagreed in the controls.'}
    before, after = (Counter(tuple(entry) for entry in sources) for sources in (left, actual))
    changed = {name for name, _ in (before - after).keys() | (after - before).keys()}
    stable = before & after
    order_changed = [entry for entry in left if tuple(entry) in stable] != [entry for entry in actual if tuple(entry) in stable]
    foreign = sorted(name for name in changed if not name.startswith('/') or not (
        f'addons{name}' in feature_assets or f'odoo/addons{name}' in feature_assets))
    return {'verdict': 'passed' if changed and not foreign and not order_changed else 'failed',
            'changed_sources': sorted(changed), 'outside_feature': foreign, 'order_changed': order_changed}


def _bundle_changes(pin, control, branch, feature_assets):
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
        if len(pin_paths) != 1 or len(branch_paths) != 1:
            continue
        if not all(row['state'] == 'finished' and row.get('status') == 200
                   and row.get('body', {}).get('kind') in ('text', 'binary') and 'token' in row['body']
                   for row in left + actual):
            continue

        def shape(rows):
            return Counter((_json(row['url'].get('query')), row['body']['kind'], row.get('resource_type')) for row in rows)

        if shape(left) != shape(actual):
            continue
        same_content = Counter(_json(row['body']) for row in left) == Counter(_json(row['body']) for row in actual)
        if same_content and pin_paths == branch_paths:
            continue
        if same_content:
            provenance = {'verdict': 'passed', 'changed_sources': [], 'same_content': True}
        else:
            provenance = _bundle_inputs(left[0].get('asset_sources'), right[0].get('asset_sources'),
                                        actual[0].get('asset_sources'), feature_assets)
        if provenance['verdict'] == 'passed':
            verified.update(dict.fromkeys(pin_paths | branch_paths, name))
        costs[name] = {arm: [{'path': _path(row), 'body': row['body'], 'bytes': row['encoded_bytes']} for row in rows]
                       for arm, rows in (('pin', left), ('aa', right), ('branch', actual))} | {'content': provenance}
    return verified, costs


def _page_identity(row):
    return row['method'], _json(row['url'].get('path')), row.get('status'), row['state']


def _mail_snapshot_xips(path):
    if path[-3:] != _MAIL_SNAPSHOT_XIPS:
        return False
    parent = path[:-3]
    if parent[:3] == ('body', 'value', 'result'):
        return parent[3:] in ((), ('store_data',))
    return (len(parent) == 5 and parent[:2] == ('body', 'parts') and isinstance(parent[2], int)
            and parent[3:] == ('session', 'storeData'))


def _verify_lost_form(pages):
    rows = [[row for row in page if row['method'] == 'POST' and _path(row) == LOST_VIEW_ROUTE
             and row['state'] == 'finished' and row.get('status') == 200] for page in pages]
    if not any(rows):
        return None
    if any(len(arm) != 1 for arm in rows):
        return {'verdict': 'unverified', 'reason': 'Each arm must record one successful Lost wizard view load.'}
    left, right, actual = (arm[0]['body'].get('lost_form') for arm in rows)
    if any(proof is None for proof in (left, right, actual)):
        return {'verdict': 'unverified', 'reason': 'The Lost wizard form attribute was not observed in all arms.'}
    expected = left | {'class': LOST_FORM_CLASS}
    if left != right or left['class'] is not None or actual != expected:
        return {'verdict': 'failed', 'reason': 'The Lost wizard architecture differs beyond the required attribute.'}
    row = rows[-1][0]
    body = deepcopy(row['body'])
    body['value']['result']['views']['form']['arch'] = left['arch']
    body['lost_form'] = left
    row['body'] = body
    return {'verdict': 'passed', 'attribute': f'js_class="{LOST_FORM_CLASS}"', 'remaining_arch_matches': True}


def _compare_page_groups(pin, control, branch):
    groups = defaultdict(lambda: ([], [], []))
    for index, rows in enumerate((pin, control, branch)):
        for row in rows:
            groups[_page_identity(row)][index].append(row)
    delta, routes, unpaired, lineage = Counter(missing=0, extra=0), [], [], []
    for identity, (left, right, actual) in groups.items():
        route = {'method': identity[0], 'path': _path((left or right or actual)[0]),
                 'status': identity[2], 'state': identity[3]}
        lost_form = route['path'] == LOST_VIEW_ROUTE

        def maskable(path):
            if (left and left[0].get('post', {}).get('kind') == 'multipart'
                    and path[:2] == ('post', 'value') and len(path) == 4):
                return path[3] == 2
            return _page_maskable(path) and not (lost_form and ('arch' in path or 'lost_form' in path))

        masks = _bag_masks(left, right, _page_identity, maskable, atomic=_mail_snapshot_xips)
        if masks is None:
            counts = [len(left), len(right), len(actual)]
            unpaired.append(route | dict(zip(('pin', 'aa', 'branch'), counts)))
            changes = _unpaired_count_delta(*counts)
        else:
            changes = _bag_delta(masks, actual, _page_identity)
            lineage.extend([list(path) for path in fields] for slots in masks.values() for _, fields in slots)
        delta.update(changes)
        if any(changes.values()):
            routes.append(route | changes)
    return dict(delta), routes, unpaired, lineage


def _page_maskable(path):
    if path[:2] in (('url', 'query'), ('location', 'query')):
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
        self.sql_collected = None
        self.previous_state = target.observer.committed_rows() if capture else None
        self.chrome.configure_viewport(viewport or Viewport(dark=dark))
        self.dark = dark
        self.language = language
        self.current = 'setup'
        self.expected_path = None
        self.settled_document = None
        self.activity_events = []
        self.completed_requests = set()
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
        self.chrome.click_node(self._selector(selector, text, index=index), timeout=SETTLE_SECONDS,
                               touch=self.chrome.viewport.touch)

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
        self.chrome.navigate(f'/web/login?{query}')
        ready_login = self._selector('body[is-ready=true] form.oe_login_form input[name=login]')
        self.chrome.wait_for(f'Boolean({ready_login})', timeout=SETTLE_SECONDS)
        self.edit('input[name=login]', login)
        self.edit('input[name=password]', password)
        self.click('form button[type=submit]')
        self._wait("location.pathname === '/web/login_successful' || Boolean(document.querySelector('.o_web_client'))")

    def _show_team_opportunities(self):
        # The manager can edit the fixture's opportunities but does not own them.
        facet = self._selector('.o_searchview_facet', self._translate('My Opportunities'))
        remove = f'{facet}?.querySelector(".o_facet_remove")'
        index = self.chrome.evaluate(f'''[...document.querySelectorAll('.o_searchview_facet .o_facet_remove')]
            .indexOf({remove})''')
        if index >= 0:
            self.click('.o_searchview_facet .o_facet_remove', index=index)
            self._wait(f'!({facet})')
            if self.capture:
                self._settled(time.monotonic())
        self.visible(_CARD, 'Offline Gate')

    def pipeline(self):
        self.open(self.records['pipeline'], _KANBAN)
        if self.current != 'boot_pipeline':
            self._show_team_opportunities()
        elif self.database.evidence.get('desktop_pipeline'):
            self.visible(f'{_KANBAN}:not(.o_view_sample_data *) {_CARD}')

    def lead(self, case):
        self.open(f"{self.records['pipeline']}/{self.records['leads'][case]}", _FORM)
        self._wait(f'document.querySelector(".o_form_view [name=name] :is(input, textarea)")?.value === '
                   f'{json.dumps(self.records["selectors"][case])}')

    def save_contact(self):
        self.edit('.o_form_view [name=email_from] input', 'parity-contact@example.invalid')
        self.edit('.o_form_view [name=phone] input', '+1 202 555 0178')
        self.click(_SAVE)
        self.visible('.o_form_view .o_form_saved, .o_form_view.o_form_saved')

    def save_stage(self):
        stage = 'Offline Gate Qualified'
        self.click('button.o_arrow_button', stage)
        self.visible('button.o_arrow_button_current', stage)
        self.click(_SAVE)
        self.visible('.o_form_view .o_form_saved, .o_form_view.o_form_saved')

    def choose_team(self):
        self.click('.o_cp_team_switcher')
        self.click('.crm_team_switcher_dropdown .dropdown-item', 'Offline Gate Sales Team')
        self.visible('.o_cp_team_switcher', 'Offline Gate Sales Team')

    def search(self):
        self._show_team_opportunities()
        query = 'Offline Gate'
        self.edit(_SEARCH, query)
        self.click('.o_searchview_autocomplete .dropdown-item:has(b.fst-italic)', query)
        self.visible('.o_searchview_facet', query)

    def load_more(self):
        selector = '.o_kanban_load_more button, .o_kanban_load_more a'
        if not self.capture:
            self.click(selector)
            return
        self._load_more_in_frame(selector)

    def _load_more_in_frame(self, selector):
        button = self._selector(selector)
        group_id, count = self._wait(f'''(() => {{
            const group = ({button})?.closest('{_GROUP}');
            return group && [group.dataset.id, group.querySelectorAll('{_CARD}').length];
        }})()''')
        self.click(selector)
        group = json.dumps(f'{_GROUP}[data-id={json.dumps(group_id)}]')
        cards = f'document.querySelector({group})?.querySelectorAll({json.dumps(_CARD)})'
        self._wait(f'Boolean(({cards})?.[{count}])')
        # Anchor to the appended card instead of depending on scroll restoration.
        self.chrome.evaluate(f'''({cards})[{count}].scrollIntoView({{
            block: 'center', inline: 'nearest', behavior: 'instant',
        }})''')

    def drag(self, names):
        if len(names) > 1:
            self.chrome.click_node(self._selector(_CARD, names[0]), timeout=SETTLE_SECONDS, modifiers=1)
            for name in names[1:]:
                self.click(_CARD, name)
            self._wait(f'document.querySelectorAll(".o_record_selected").length === {len(names)}')
        x, y = self.pointer(f'{_GROUP} .o_column_title', 'Offline Gate Qualified')

        def trail(start):
            return [(start[0] + (x - start[0]) * i / 16, start[1] + (y + 70 - start[1]) * i / 16)
                    for i in range(1, 17)]

        self.chrome.drag_node(self._selector(_CARD, names[-1]), trail, timeout=SETTLE_SECONDS)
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
        self.click(f'.o_menu_item:has([data-icon={json.dumps(label.lower())}])')
        if confirm:
            button = 'btn-danger' if label == 'Delete' else 'btn-primary'
            self.click(f'.modal-footer .{button}')
            self._wait("!document.querySelector('.modal.show')")

    def lost(self):
        note = 'Parity closing note'
        self.click('button[data-hotkey=l]')
        self.click('.modal [name=lost_reason_id] .o_selection_badge', 'Offline Gate Budget')
        self.edit('.modal [name=lost_feedback] .odoo-editor-editable', note)
        self.click('.modal button[name=action_lost_reason_apply]')
        self.visible('button[name=action_restore]')
        self.visible('.ribbon span.text-bg-danger')
        reason = self._selector('.o_form_view [name=lost_reason_id]')
        self._wait(f'(({reason})?.querySelector("input")?.value ?? ({reason})?.innerText) === "Offline Gate Budget"')
        self.visible('.o-mail-Message-body', note)

    def note(self):
        self.click('.o-mail-Chatter-logNote')
        self.edit('.o-mail-Composer [contenteditable=true], textarea.o-mail-Composer-input', 'Parity note')
        self.click('.o-mail-Composer-send')
        self.visible('.o-mail-Message', 'Parity note')

    def activity(self):
        self.chrome.evaluate(r'''(() => {
            window.__crmGatePreviews = [];
            document.addEventListener('load', ({target}) => {
                if (!(target instanceof HTMLIFrameElement)) return;
                const {origin, pathname} = new URL(target.src, location.href);
                if (origin === location.origin && /^\/mail\/attachment\/render_text\/\d+$/.test(pathname)) {
                    window.__crmGatePreviews.push(pathname);
                }
            }, true);
        })()''')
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
        self.click('.o_column_progress .progress-bar.o_bar_has_records')
        self.visible('.o_column_progress .progress-bar-striped')

    def rotting(self):
        active = 'Boolean(document.querySelector(".o_kanban_group_show_danger"))'
        before = self.chrome.evaluate(active)
        self.click('.o_kanban_header .badge.text-bg-danger')
        self._wait(f'{active} !== {json.dumps(before)}')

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

    def discuss(self):
        self.open('/odoo/action-mail.action_discuss', '.o-mail-Discuss')

    def logout(self, *, identity=False):
        self.logout_start = len(self.chrome.network_records())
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
        self._wait('location.pathname === "/web/login"')
        self.visible('input[name=login], .o_user_switch .list-group-item-action')

    def _observe_browser_completion(self, start):
        remaining = max(0, start + SETTLE_SECONDS - time.monotonic())
        if self.current == 'activity':
            previews = self.chrome.wait_for('window.__crmGatePreviews?.length && window.__crmGatePreviews',
                                            timeout=remaining)
            responses = self.chrome.network_records(target_type='page')
            loaded = {row['request_id'] for row in responses
                      if _path(row) in previews and row.get('status') == 200 and row['resource_type'] == 'Document'}
            if not loaded:
                message = 'The activity attachment did not load in its preview frame.'
                raise EvidenceError(message)
            self.completed_requests.update(loaded)
        if self.current in ('menu_logout', 'identity_logout'):
            self.chrome.wait_for('document.readyState === "complete"', timeout=remaining)
            rows = self.chrome.network_records(since=self.logout_start)
            redirects = {row['request_id'] for row in rows if _is_logout_post(row) and row['state'] == 'redirect'
                         and row['resource_type'] == 'Fetch' and _successful(row)}
            documents = [row['url'] for row in rows if row['target_type'] == 'page' and _path(row) == '/web/login'
                         and row['resource_type'] == 'Document' and row['state'] == 'finished' and _successful(row)]
            replies = {row['request_id'] for row in rows if row['request_id'] in redirects and row['url'] in documents
                       and row['resource_type'] == 'Fetch' and 200 <= row.get('status', 0) < 300}
            self.completed_requests.update(replies)
            if replies:
                # Logout consumes the response URL, not the body of the worker response.
                self.completed_requests.update(row['request_id'] for row in rows if row.get('from_worker')
                                               and _is_logout_post(row) and row['resource_type'] == 'Fetch'
                                               and 200 <= row.get('status', 0) < 300)

    def _settled(self, start, *, background_paths=(), loading_selector='.o_blockUI'):
        self._observe_browser_completion(start)
        document = self.chrome.evaluate('performance.timeOrigin') if self.capture else None
        # On navigation, the bus batches subscription and presence traffic for 500 ms.
        idle = IDLE_SECONDS + (0.5 if document != self.settled_document else 0)
        last_change = time.monotonic()
        previous = None
        while time.monotonic() - start < SETTLE_SECONDS:
            rows = [row for row in self.chrome.network_records(target_type=None if self.capture else 'page')
                    if _path(row) not in background_paths]
            current = (len(self.chrome.parity_events), [(r['request_id'], r['state']) for r in rows])
            if previous != current:
                last_change = time.monotonic()
                previous = current
            # Browser completion does not fill missing CDP bodies; the comparison still records those gaps.
            pending = any(r['request_id'] not in self.completed_requests and (
                (r['state'] == 'started' and r.get('resource_type') not in ('WebSocket', 'EventSource'))
                or (self.capture and r.get('body', {}).get('reason') == 'awaiting DevTools')
            ) for r in rows)
            if not pending and time.monotonic() - last_change >= idle:
                if self.chrome.evaluate(f'''new Promise(resolve => requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve(!document.querySelector({json.dumps(loading_selector)})))))'''):
                    self.settled_document = document
                    return
            time.sleep(.025)
        message = 'The desktop page did not go idle.'
        raise EvidenceError(message)

    def _settle_paint(self, deadline):
        if self.current == 'won':
            self.chrome.wait_for('!document.querySelector(".o_reward")', timeout=max(0, deadline - time.monotonic()))
        self.chrome.wait_for('''document.getAnimations().every(animation => {
            const timing = animation.effect?.getComputedTiming();
            return !timing || !Number.isFinite(timing.endTime) || animation.playState !== 'running';
        })''', timeout=max(0, deadline - time.monotonic()))
        self.chrome.evaluate('''document.fonts.ready.then(() => new Promise(resolve => {
            for (const animation of document.getAnimations()) {
                const pipelineStripe = animation.animationName === 'progress-bar-stripes' &&
                    animation.effect?.target?.matches?.('.o_column_progress .progress-bar-animated');
                if (animation.animationName?.startsWith('o-tour-pointer-bounce-') || pipelineStripe) {
                    animation.pause();
                    animation.currentTime = 0;
                }
            }
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
        }))''')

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

    def _expected_request(self, row):
        return _successful(row) and (row['state'] in ('finished', 'redirect') or
                                     (_is_logout_post(row) and row['request_id'] in self.completed_requests))

    def _timing_response_body(self, row):
        media_type = row.get('headers', {}).get('content-type', '').split(';', 1)[0].strip().lower()
        if row['target_type'] != 'page' or not 200 <= row.get('status', 0) < 300 or media_type != 'application/json':
            return False
        path = _path(row)
        return bool((self.expected_path and re.search(self.expected_path, path))
                    or (self.current in _LOGOUT_STEPS and path == '/web/login' and row['resource_type'] == 'Document'))

    def step(self, name, action, *, request=None):
        self.current = name
        self.expected_path = request
        network = len(self.chrome.network_records())
        storage = len(self.chrome.storage_events()) if self.capture else 0
        if self.capture and self.sql_collected is None:
            self.sql_collected = len(self.target.read_sql())
        trace = self.capture and name == 'boot_pipeline'
        if trace:
            self.chrome.trace_bundle_boot()
        before = self.chrome.performance() if self.timings else None
        start = time.monotonic()
        try:
            action()
            if self.capture:
                self.chrome._page_call('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': -1, 'y': -1})
                if self.chrome.evaluate("Boolean(document.querySelector('.o_web_client'))"):
                    self.chrome.wait_for('''(() => {
                        const store = odoo.__WOWL_DEBUG__?.root.env.services['mail.store'];
                        return store?.self_user?.im_status === 'online' && Boolean(document.querySelector(
                            '.o_user_menu .o-mail-ImStatus.text-success[data-icon="circle"]'));
                    })()''', timeout=max(0, start + SETTLE_SECONDS - time.monotonic()))
            self._settled(start)
            if self.capture:
                self.chrome.evaluate('document.activeElement?.closest("input, textarea, [contenteditable=true]")?.blur()')
                self._settle_paint(start + SETTLE_SECONDS)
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
        if request and not any(re.search(request, _path(row)) and self._expected_request(row) for row in page):
            message = 'The expected online request was not observed.'
            raise EvidenceError(message)
        if not self.capture:
            return
        worker = [row for row in events if row['target_type'] != 'page']
        self.chrome.observed_response_bodies(events, self.completed_requests)
        if name in _LOGOUT_STEPS:
            page = _join_logout_relay(page, worker)
        self.chrome.observed_bundle_inputs(page)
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
        for event in self.chrome.parity_events[len(self.activity_events):]:
            self.activity_events.append(event | {'step': name})
        incomplete = _capture_gaps(page)
        if dom['client'] and dom['darkBundle'] != self.dark:
            incomplete.append('The web client did not load the requested color scheme.')
        state = self._committed()
        png = self.chrome.screenshot()
        storage_events = self.chrome.storage_events(since=storage)
        # Keep native asynchronous SQL through the captured frame and leave no gap between windows.
        log = self.target.read_sql()
        statements = log[self.sql_collected:]
        self.sql_collected = len(log)
        if request and not statements:
            incomplete.append('No server SQL reached the database log window.')
        self.steps[name] = _Step(page, [_sql_row(row) for row in statements], state, dom, png, worker,
                                 storage_events, timings, incomplete)

    def run(self):
        rep = self.records['action_owners']['delete']
        self.step('login', lambda: self.login(rep), request=r'^/web/login$')
        self.step('boot_pipeline', self.pipeline, request=r'/web/dataset/.*/crm\.lead/')
        self.step('switch_team', self.choose_team, request=r'/web/dataset/.*/crm\.lead/')
        self.step('search', self.search, request=r'/web/dataset/.*/crm\.lead/')
        self.step('load_more', self.load_more, request=r'/web/dataset/.*/crm\.lead/')
        self.step('progress_filter', self.progress, request=r'/web/dataset/.*/crm\.lead/')
        self.step('progress_clear', lambda: self.click('.o_column_progress .progress-bar-striped'),
                  request=r'/web/dataset/.*/crm\.lead/')
        self.step('rotting_filter', self.rotting, request=r'/web/dataset/.*/crm\.lead/')
        self.step('rotting_clear', self.rotting, request=r'/web/dataset/.*/crm\.lead/')
        self.step('open_lead', lambda: self.lead('contact'), request=r'/crm\.lead/web_read$')
        self.step('save_contact', self.save_contact, request=r'/crm\.lead/web_save$')
        self.step('open_stage_lead', lambda: self.lead('stage'), request=r'/crm\.lead/web_read$')
        self.step('statusbar_stage', self.save_stage, request=r'/crm\.lead/web_save$')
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
        self.step('discuss', self.discuss)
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
    if not capture:
        target.chrome.response_body_filter = driver._timing_response_body
    problem = ''
    try:
        driver.run()
    except (EvidenceError, DevToolsError, LookupError, TimeoutError) as error:
        problem = str(error) if type(error) is EvidenceError else type(error).__name__
    network = target.chrome.network_records()
    page = [row for row in network if row['target_type'] == 'page']
    background = {'unexpected_page_requests': sum(map(_forbidden, page))}
    if capture:
        target.chrome.observed_response_bodies([row for row in page if not _body_observed(row)], completed_requests=())
        events = target.chrome.storage_events()
        tail = [event | {'step': driver.current} for event in target.chrome.parity_events[len(driver.activity_events):]]
        background.update(feature_assets=target.feature_assets, page=page,
                          worker=[row for row in network if row['target_type'] != 'page'],
                          events=events, activity=driver.activity_events + tail, tracking=driver.tracking,
                          compiles=driver.compiles, targets=target.chrome.targets(),
                          step_pages={name: step.page for name, step in driver.steps.items()})
        _write(target.chrome.run_dir / 'desktop-activity.json', background['activity'])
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


def _shell_version(row, resource_type='Document'):
    if row.get('resource_type') != resource_type or row.get('status') != 200 or not re.match(r'^/odoo(?:/|$)', _path(row)):
        return None
    parts = row.get('body', {}).get('parts', ())
    registry = next((part['session'].get('registry_hash') for part in parts if 'session' in part), None)
    assets = tuple(part['asset'] for part in parts if 'asset' in part)
    return ('/odoo', registry, assets) if isinstance(registry, str) and assets else None


def _shell_trace(run):
    result = defaultdict(list)
    for event in run['activity']:
        kind = event['type']
        if kind == 'shell-readiness' or (kind in ('worker-precache', 'worker-precache-ack') and event.get('request')):
            result[event.get('request'), kind].append(event)
    return result


def _precache_windows(run):
    observed, shells = defaultdict(list), {}
    for row in run['page']:
        if not (document := _page_document(row)) or row['method'] != 'GET' or row['state'] != 'finished':
            continue
        if _STATIC.fullmatch(_path(row)) and _successful(row):
            observed[document, _json(row['url'])].append(_finished_at(row))
        if version := _shell_version(row):
            icons = {_json({'path': path, 'query': []}) for path in row['body'].get('icons', ())
                     if _STATIC.fullmatch(path)}
            shells[document] = (version, _finished_at(row), _json(row['url']), icons)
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
        request = event.get('request')
        key = (document, epoch, request)
        if message == 'offline_session':
            invalid += not request or key in sessions
            sessions[key] = event['at']
            continue
        version, finished, shell, icons = shells.get(document, (None, None, None, set()))
        received = trace[request, 'worker-precache']
        acks = trace[request, 'worker-precache-ack']
        if generation := event.get('generation'):
            matches = [window for window in windows.values() if not window.get('verification') and window['version'] == version
                       and window['epoch'] == epoch and window['generation'] == generation and window['ready']]
            if (request not in windows and len(matches) == len(received) == len(acks) == 1 and _root_worker(received[0])
                    and _root_worker(acks[0]) and received[0].get('generation') == generation and received[0].get('epoch') == epoch
                    and acks[0].get('generation') == generation and acks[0].get('epoch') == epoch and acks[0].get('scope') == version[0]
                    and acks[0].get('success') and received[0]['target_id'] == acks[0]['target_id']
                    and event['at'] <= received[0]['at'] + 1 <= acks[0]['at'] + 1):
                windows[request] = {'verification': True, 'step': event['step'], 'document': document,
                                    'version': version, 'epoch': epoch, 'generation': generation,
                                    'ready': True, 'start': event['at'], 'end': acks[0]['at']}
            else:
                invalid += 1
            continue
        sent = sessions.pop(key, None)
        urls = {_json(url) for url in resources}
        if (sent is None or sent > event['at'] or not request or request in windows or not version
                or version in versions or finished > event['at'] or not urls or len(urls) != len(resources)
                or len(received) != 1 or not _root_worker(received[0]) or received[0].get('epoch') != epoch
                or received[0]['at'] + 1 < event['at']):
            invalid += 1
            continue
        source = received[0]
        end = source['at'] + SETTLE_SECONDS * 1000
        if acks and (len(acks) != 1 or not _root_worker(acks[0]) or acks[0]['target_id'] != source['target_id']
                     or acks[0].get('epoch') != epoch or acks[0].get('scope') != version[0]
                     or not source['at'] <= acks[0]['at'] <= end):
            invalid += 1
            continue
        loaded = {url for url in urls if url in icons or any(at <= event['at'] for at in observed[document, url])}
        invalid += loaded != urls
        versions.add(version)
        windows[request] = {'document': document, 'version': version, 'epoch': epoch, 'urls': loaded, 'shell': shell,
                            'worker': source['target_id'], 'start': source['at'], 'end': acks[0]['at'] if acks else end,
                            'generation': acks[0].get('generation') if acks else None,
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
    return {request: window for request, window in windows.items() if not window.get('verification')
            and window['worker'] == row['target_id'] and window['start'] <= row['at'] <= window['end']}


def _extra_worker(pin, branch, windows, lifecycle):
    def key(row):
        return row['target_type'], _json(row.get('target_url')), row['method'], _json(row['url']), row.get('status'), row['state']

    baseline = Counter(map(key, pin['worker']))
    origins = defaultdict(list)
    for row in branch['activity']:
        if row['type'] != 'worker-fetch' or not _root_worker(row):
            continue
        url = _json(row['urls'][0])
        for request, window in _window_workers(windows, row).items():
            source = row.get('source')
            if ((source == 'cacheAsset' and url in window['urls'])
                    or (source == 'bindShell' and url == window['shell'])):
                origins[row['target_id'], url].append((row['at'], request, window['end'], source))
    extra, precache, shell_fetches = [], {}, set()
    relayed = {tuple(row['relayed_request']) for page in branch['step_pages'].values()
               for row in page if 'relayed_request' in row}
    install = lifecycle.get('worker-install')
    imports = 0
    for row in branch['worker']:
        if (row['target'], row['request_id']) in relayed:
            continue
        signature = key(row)
        url = _json(row['url'])
        valid = _root_worker(row) and row['method'] == 'GET' and row['state'] == 'finished' and row.get('status') == 200
        matched = ([(request, source) for at, request, end, source in origins[row['target'], url]
                    if at <= row['wall_time_ms'] + 1 and _finished_at(row) <= end + 1] if valid else [])
        if (valid and _path(row) == '/web/static/src/core/offline/offline_journal.js' and not imports and install
                and row['target'] == install['target_id'] and _finished_at(row) <= install['at']):
            imports += 1
        elif len(matched) == 1:
            request, source = matched[0]
            if source == 'cacheAsset' and url not in precache:
                cache_hit = (row.get('from_disk') or row.get('from_memory')) and row.get('encoded_bytes') == 0
                precache[url] = (request, _finished_at(row), bool(cache_hit))
            elif (source == 'bindShell' and request not in shell_fetches
                  and _shell_version(row, 'Fetch') == windows[request]['version']):
                shell_fetches.add(request)
            else:
                extra.append(row)
        elif baseline[signature]:
            baseline[signature] -= 1
        else:
            extra.append(row)
    return extra, precache, len(shell_fetches), imports


def _readiness_writes(run, windows):
    ready = defaultdict(list)
    trace = _shell_trace(run)
    for request, window in windows.items():
        if not window['ready']:
            continue
        end = window['end']
        scope, epoch = window['version'][0], window['epoch']
        calls = defaultdict(list)
        verification = window.get('verification')
        deadline = end + SETTLE_SECONDS * 1000
        if verification:
            for other in windows.values():
                if (other.get('verification') and other['document'] == window['document'] and other['step'] == window['step']
                        and other['start'] > window['start']):
                    deadline = min(deadline, other['start'])
        for row in trace[None if verification else request, 'shell-readiness']:
            if (row['success'] and _page_document(row) == window['document'] and row.get('scope') == scope
                    and row.get('epoch') == epoch and row.get('generation') == window['generation']
                    and (not verification or row['step'] == window['step'])
                    and end <= row['start'] + 1 and row['start'] <= row['at'] <= deadline):
                calls[row['kind']].append(row)
        if len(calls['readiness']) != 1:
            continue
        saved, = calls['readiness']
        ready[window['document'], 'readiness', scope, epoch].append((request, saved['start'], saved['at']))
        if not verification and len(calls['boot']) == 1:
            boot, = calls['boot']
            if boot['start'] <= saved['start'] <= saved['at'] <= boot['at']:
                ready[window['document'], 'boot', scope, epoch].append((request, saved['at'], boot['at']))
    return ready


_LOGOUT_STEPS = ('menu_logout', 'identity_logout')


def _is_logout_post(row):
    return row['method'] == 'POST' and _path(row) == '/web/session/logout'


def _join_logout_relay(page, worker):
    posts = [row for row in page if _is_logout_post(row) and row.get('from_worker')]
    if len(posts) != 1 or not (response := posts[0].get('response_observation')):
        return page
    post = posts[0]
    requests = defaultdict(list)
    for row in worker:
        if _root_worker(row):
            requests[row['target'], row['request_id']].append(row)
    chains = [chain for chain in requests.values() if len(chain) > 1 and _is_logout_post(chain[0])
              and chain[0]['url'] == post['url'] and chain[0].get('post') == post.get('post')
              and post['wall_time_ms'] <= chain[0]['wall_time_ms']
              and chain[-1].get('response_observation') == response and chain[-1]['status'] == post['status']
              and chain[-1]['state'] == 'finished' and _successful(chain[-1])
              and all(row['state'] == 'redirect' and _successful(row) and row.get('location') == following['url']
                      and row['ended'] == following['started'] and following['method'] == 'GET'
                      for row, following in pairwise(chain))]
    if len(chains) != 1:
        return page
    chain = [row | {key: post[key] for key in ('target', 'target_type', 'target_url', 'request_id', 'page_document')}
             | {'relayed_request': [row['target'], row['request_id']]} for row in chains[0]]
    chain[0]['wall_time_ms'] = post['wall_time_ms']
    restored = []
    for row in page:
        restored.extend(chain if row is post else (row,))
    return restored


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
            if (_shared_cache_event(row) and _page_document(row) and row['op'] in ('put', 'clear', 'delete')
                    and row['step'] not in _LOGOUT_STEPS and (address := row.get('offlineAddress'))):
                slot = (address['uid'], address['logical'], tuple(address.get('companies', ())))
                op = 'clear' if row['op'] == 'delete' else row['op']
                marker = (row['step'], _json(row['target_url'])) if address.get('marker') else None
                yield index, row['store'], slot, (slot, op, address['key'], marker)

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


def _crm_capture_loads(requests):
    loads = Counter()
    lead_model = equality_token('crm.lead')
    thread_route, messages_route = map(equality_token, ('mail.thread', '/mail/thread/messages'))
    for request in requests:
        if not _rpc_completed(request):
            continue
        path = _path(request)
        result = request['body']['value']['result']
        if path in ('/web/dataset/call_kw/crm.lead/web_read', '/web/dataset/call_kw/crm.lead/web_save'):
            loads['lead'] += int(isinstance(result, list) and bool(result)
                                 and all(isinstance(record, dict) and type(record.get('id')) is int for record in result))
        elif path in ('/web/dataset/call_kw/crm.lead/web_search_read', '/web/dataset/call_kw/crm.lead/web_read_group'):
            loads['pipeline'] += 1
        elif path == '/mail/store' and isinstance(result, dict):
            threads = {record['id'] for record in result.get('mail.thread', ())
                       if record.get('model') == lead_model and type(record.get('id')) is int
                       and record.get('hasReadAccess') is not False}
            replies = {record['id'] for record in result.get('DataResponse', ())
                       if type(record.get('id')) is int and isinstance(record.get('messages'), list)}
            for fetch in request.get('post', {}).get('value', {}).get('params', {}).get('fetch_params', ()):
                if not isinstance(fetch, list) or len(fetch) < 2:
                    continue
                name, params, *ident = fetch
                if not isinstance(params, dict) or params.get('thread_model') != lead_model:
                    continue
                if name == thread_route and params.get('thread_id') in threads and params.get('request_list'):
                    loads['history'] += 1
                elif name == messages_route and len(ident) == 1 and type(ident[0]) is int and ident[0] in replies:
                    filters = params.get('fetch_params') or {}
                    if isinstance(filters, dict) and not (filters.get('search_term') or filters.get('search_filter')):
                        loads['history'] += 1
                        loads['history_window'] += 1
    return loads


def _lost_reason_reply(request):
    if (_path(request) != _LOST_REASONS_ROUTE or request.get('method') != 'POST'
            or not _rpc_completed(request) or not _body_observed(request)):
        return None
    post = request.get('post', {}).get('value')
    response = request['body']['value']
    if not isinstance(post, dict) or type(request_id := post.get('id')) is not int or response.get('id') != request_id:
        return None
    params, choices = post.get('params'), response['result']
    if (isinstance(params, dict) and params.get('model') == equality_token('crm.lost.reason')
            and params.get('method') == equality_token('name_search') and isinstance(choices, list)
            and all(isinstance(choice, list) and len(choice) == 2 and type(choice[0]) is int
                    and isinstance(choice[1], str) for choice in choices)):
        return request_id
    return None


def _history_window_writes(activity, commits):
    transactions = defaultdict(list)
    for index, row in enumerate(activity):
        if row['type'] != 'idb' or row.get('db') != 'crm_offline' or not row.get('crm_tx'):
            continue
        key = _page_document(row), row['crm_tx']
        if commits.get(key, 0) >= row['at']:
            transactions[key].append((index, row))
    windows, proven = defaultdict(set), set()
    for key in sorted(transactions, key=commits.__getitem__):
        rows = transactions[key]
        roots = [(row['historyEpoch'], row['historyScope']) for _, row in rows
                 if row['kind'] == 'history' and row['op'] == 'put' and row.get('historyScope') and row.get('historyEpoch')]
        inserts, prior = Counter(), {}
        for index, row in rows:
            op, epoch, scope = row['op'], row.get('historyEpoch'), row.get('historyScope')
            if op == 'clear':
                windows.clear()
            if op == 'delete' and row['kind'] == 'crm-owner-prefix' and epoch:
                for address in [address for address in windows if address[0] == epoch]:
                    del windows[address]
            if row['kind'] != 'historyWindow' or not epoch or not scope:
                continue
            scope = epoch, scope
            known = windows[scope]
            previous = prior.setdefault(scope, len(known))
            if row.get('historyRange') and op == 'delete':
                known.clear()
                continue
            if not (window := row.get('historyWindow')):
                continue
            same_history = roots == [scope]
            if op == 'put' and window not in known:
                inserts[scope] += 1
                # One incoming range can split an existing range at each end.
                if same_history and inserts[scope] <= previous + 2:
                    proven.add(index)
                known.add(window)
            elif op == 'delete' and window in known:
                if same_history:
                    proven.add(index)
                known.remove(window)
    return proven


def _menu_response(row, source, request, debug):
    directives = row.get('headers', {}).get('cache-control', '').lower().replace(' ', '').split(',')
    if (row['state'] != 'finished' or row.get('status') != 200 or row.get('body', {}).get('kind') != 'json'
            or not _body_observed(row) or 'no-store' not in directives):
        return False
    body = row['body']['value']
    menus = body if source == 'native' else _readiness_menus(row.get('post', {}).get('value'), body, request, debug)
    root = menus.get('root') if isinstance(menus, dict) else None
    return isinstance(root, dict) and isinstance(root.get('children'), list)


def _readiness_menus(post, body, request, debug):
    if not isinstance(post, dict) or not isinstance(body, dict) or 'error' in body:
        return None
    params, result = post.get('params'), body.get('result')
    snapshot = result.get('menu_snapshot') if isinstance(result, dict) else None
    if (post.get('id') == body.get('id') == request and isinstance(params, dict)
            and params.get('menu_snapshot') is True and isinstance(snapshot, dict)
            and isinstance(params.get('owner'), str) and snapshot.get('owner') == params['owner']
            and snapshot.get('debug') is debug):
        return snapshot.get('menus')
    return None


def _menu_writes(run, *, phone=False):
    native_requests, ready_requests = defaultdict(list), defaultdict(list)
    for row in run['page']:
        if not (document := _page_document(row)):
            continue
        if _path(row) == _MENU_ROUTE and row['method'] == 'GET':
            native_requests[document].append(row)
        elif phone and _path(row) == _READY_ROUTE and row['method'] == 'POST':
            post = row.get('post', {}).get('value')
            if isinstance(post, dict) and type(request := post.get('id')) is int:
                ready_requests[document, request].append(row)
    writes, commits = defaultdict(list), defaultdict(list)
    for index, row in enumerate(run['activity']):
        if not (document := _page_document(row)) or not (transaction := row.get('menu_tx')):
            continue
        key = document, transaction
        if row['type'] == 'menu-commit':
            commits[key].append((index, row['at']))
        elif row['type'] == 'idb' and row.get('db') == 'webclient_menu':
            writes[key].append((index, row))
    entries = (('menu', 'put', 'payload'), ('__DBVersion__', 'put', 'stamp'))
    initial = (('__DBVersion__', 'put', 'version'),) + entries
    payload_clear, version_clear = ('menu', 'clear', 'reset'), ('__DBVersion__', 'clear', 'reset')
    native_initial = (initial, (payload_clear,) + initial, (version_clear,) + initial)
    reset = (payload_clear, version_clear) + initial
    matched = defaultdict(list)
    for key, items in writes.items():
        document, _ = key
        operations = tuple((row['store'], row['op'], row.get('menuKind')) for _, row in items)
        if operations not in (entries, reset, *native_initial) or len(commits[key]) != 1:
            continue
        payload = items[-2][1]
        debug = payload.get('menuDebug')
        if debug is None or debug is not items[-1][1].get('menuDebug'):
            continue
        source, request, decoded = (payload.get(field) for field in ('menuSource', 'menuRequest', 'menuDecodedAt'))
        if type(request) is not int or decoded is None or (operations in native_initial and source != 'native'):
            continue
        if source == 'native' and 1 <= request <= len(native_requests[document]):
            responses = native_requests[document][request - 1:request]
        elif source == 'readiness':
            responses = ready_requests[document, request]
        else:
            continue
        if len(responses) != 1 or not _menu_response(responses[0], source, request, debug):
            continue
        (commit, end), = commits[key]
        times = [_finished_at(responses[0]), decoded, *(row['at'] for _, row in items), end]
        if items[-1][0] < commit and times == sorted(times):
            matched[document, source].append(items)
    return {index for transactions in matched.values() if len(transactions) == 1 for index, _ in transactions[0]}


def _phone_menu_writes(page, activity):
    matched = _menu_writes({'page': page, 'activity': activity}, phone=True)
    sources = Counter(activity[index]['menuSource'] for index in matched if activity[index].get('menuKind') == 'payload')
    unexplained = sum(index not in matched for index, row in enumerate(activity)
                      if row['type'] == 'idb' and row.get('db') == 'webclient_menu')
    return {'native': sources['native'], 'readiness': sources['readiness'], 'unexplained_idb_operations': unexplained}


def _pipeline_ref_delete_addresses(commits, writes, puts, receipts):
    refs_by_address, allowed = {}, {}
    for key in sorted(commits, key=commits.__getitem__):
        for put in puts.get(key, ()):
            address = put['epoch'], put['pipelineAddress']
            previous_refs = refs_by_address.pop(address, 0)
            receipt = receipts.get(key)
            saved_at = put.get('pipelineSavedAt')
            if (not receipt or saved_at is None or saved_at != receipt.get('pipelineSavedAt')
                    or not receipt['at'] <= put['at'] <= commits[key]):
                continue
            refs_by_address[address] = receipt['refs']
            exact_deletes = writes[key]['delete', 'pipelineRef-exact']
            if 0 < exact_deletes <= previous_refs and not writes[key]['delete', 'pipelineRef']:
                allowed[key] = address
    return allowed


def _client_binding_document(row, page):
    if row.get('failed') is not False or row.get('source') not in ('bindShell', 'captureNavigation'):
        return None
    navigation = row.get('navigationAt')
    matches = []
    for request in page:
        document = _page_document(request)
        if not document or request.get('method') != 'GET' or request['state'] != 'finished' or not _shell_version(request):
            continue
        start, end = request['wall_time_ms'], _finished_at(request)
        if not start <= row['at'] <= end + SETTLE_SECONDS * 1000:
            continue
        if navigation is None:
            if row['source'] != 'bindShell':
                continue
        elif (not request.get('from_worker') or row['urls'] != [request['url']]
              or not start <= navigation <= min(row['at'], end + 1)):
            continue
        matches.append(document)
    return matches[0] if len(matches) == 1 else None


def _storage_costs(pin, branch, precache, windows, lifecycle):
    def signature(row):
        fields = ('type', 'target_type', 'db', 'store', 'op', 'kind', 'state', 'handoff', 'cache', 'kinds', 'urls',
                  'rpcReference')
        source = 'fixture document' if _page_document(row) else row.get('target_url')
        if row.get('db') == 'offline_queue' and row.get('store') == 'scope' and row.get('kind') in _JOURNAL_KEY_SLOTS:
            row = row | {'store': 'keys'}
        return _json([source, *(row.get(key) for key in fields)])

    types = ('idb', 'cache', 'cache-delete')
    baseline = Counter(signature(row) for row in pin['activity'] if row['type'] in types and not _shared_cache_event(row))
    paired = _paired_shared_cache_events(pin, branch)
    menu_writes = _menu_writes(branch)
    captures = defaultdict(list)
    crm_roots = defaultdict(list)
    crm_writes = defaultdict(Counter)
    crm_commits = {}
    pipeline_puts = defaultdict(list)
    rpc_commits = {}
    journal_commits = {}
    journal_writes = defaultdict(list)
    client_results = defaultdict(list)
    owner_idle = {}
    for event in branch['activity']:
        if event['type'] == 'cache-client-result' and _root_worker(event):
            client_results[event['target_id'], event['clientWrite']].append(event)
        if document := _page_document(event):
            if event['type'] == 'crm-capture':
                captures[document, event['step'], event['method']].append(event)
            elif event['type'] == 'owner-idle':
                owner_idle.setdefault(document, event['at'])
            elif event['type'] == 'rpc-commit':
                rpc_commits[document, event['rpc_tx']] = event['at']
            if journal_tx := event.get('journal_tx'):
                key = document, journal_tx
                if event['type'] == 'journal-commit':
                    journal_commits[key] = event['at']
                elif event['type'] == 'idb':
                    journal_writes[key].append(event)
            if transaction := event.get('crm_tx'):
                key = document, transaction
                if event['type'] == 'crm-commit':
                    crm_commits[key] = event['at']
                elif event['type'] == 'idb':
                    op, kind = event['op'], event['kind']
                    crm_writes[key][op, kind] += 1
                    if op == 'put' and kind in ('pipeline', 'lead', 'history') and crm_writes[key][op, kind] == 1:
                        crm_roots[document, event['step'], kind].append(transaction)
                    if op == 'put' and kind == 'pipeline' and event.get('pipelineAddress') and event.get('epoch'):
                        pipeline_puts[key].append(event)
    readiness = _readiness_writes(branch, windows)
    settled = [row for row in branch['activity'] if row['type'] == 'worker-precache-settled' and _root_worker(row)]
    logout_fences, disallowed = _logout_fences(branch)
    retired_shells = defaultdict(list)
    for event in branch['activity']:
        if (event['type'] != 'worker-message' or event['message'] != 'offline_owner' or not event['ended']
                or event.get('scope') != '/odoo' or [_path({'url': url}) for url in event['urls']] != [_WORKER_SCRIPT]):
            continue
        step, document = event['step'], _page_document(event)
        if (step, document) not in logout_fences or not _before_logout_post(branch['step_pages'][step], document, event['at']):
            continue
        for request, window in windows.items():
            if not window.get('verification') and window['ready'] and window['epoch'] == event.get('epoch'):
                retired_shells[step, window['epoch'], window['generation']].append((request, document, event['at']))
    requests_by_document = defaultdict(list)
    for step, requests in branch['step_pages'].items():
        for request in requests:
            if document := _page_document(request):
                requests_by_document[step, document].append(request)
    capture_loads = {key: _crm_capture_loads(requests) for key, requests in requests_by_document.items()}

    def receipt_pairs(document, step, kind, method):
        loads = capture_loads.get((step, document), {})
        roots = [root for root in crm_roots[document, step, kind]
                 if (document, root) in crm_commits and crm_writes[document, root]['put', kind] == 1]
        return zip(roots[:loads.get(kind, 0)], captures[document, step, method])

    pipeline_receipts = {(document, root): receipt for document, step, kind in tuple(crm_roots) if kind == 'pipeline'
                         for root, receipt in receipt_pairs(document, step, kind, 'savePipeline')}
    ref_delete_addresses = _pipeline_ref_delete_addresses(crm_commits, crm_writes, pipeline_puts, pipeline_receipts)
    rpc_loads = Counter()
    lost_reason_loads = defaultdict(list)
    for (step, document), requests in requests_by_document.items():
        for request in requests:
            post = request.get('post', {})
            if (post.get('kind') == 'json' and isinstance(value := post.get('value'), dict)
                    and isinstance(params := value.get('params'), dict) and _rpc_completed(request)):
                rpc_loads[step, document, _path(request), _json(params)] += 1
            if (request_id := _lost_reason_reply(request)) is not None:
                lost_reason_loads[step, document, request_id].append(_finished_at(request))
    window_writes = _history_window_writes(branch['activity'], crm_commits)
    window_captures = defaultdict(set)
    owner_boots = {}
    for (document, journal_tx), rows in journal_writes.items():
        end = journal_commits.get((document, journal_tx), 0)
        start = owner_idle.get(document)
        if start is None or not all(start <= row['at'] <= end for row in rows):
            continue
        by_kind = Counter((row['op'], row['kind']) for row in rows)
        owners = [row for row in rows if row['kind'] == 'active' and row.get('ownerBoot')]
        if len(owners) != 1:
            continue
        if by_kind == {('put', 'active'): 1}:
            owner_boots[document, journal_tx] = 'owner_boot'
        elif owners[0]['ownerBoot']['readKeyAtBoot'] and by_kind == {
            ('put', 'active'): 1, ('put', 'readKey'): 1, ('put', 'revision'): 1,
        }:
            owner_boots[document, journal_tx] = 'owner_read_key'
    budget, accepted = Counter(), Counter()
    fence = None
    for index, row in enumerate(branch['activity']):
        if row['type'] not in types:
            continue
        if row['type'] == 'cache' and row['op'] == 'delete':
            if row.get('failed'):
                disallowed.append(row)
                continue
            if row.get('removed') is False:
                accepted['cache_delete_misses'] += 1
                continue
        if _shared_cache_event(row):
            if index not in paired:
                disallowed.append(row)
            continue
        sign = signature(row)
        step = row['step']
        if reference := row.get('rpcReference'):
            document = _page_document(row)
            load = (step, document, reference['path'], _json(reference['params']))
            if not rpc_loads[load] or rpc_commits.get((document, row.get('rpc_tx')), 0) < row['at']:
                disallowed.append(row)
                continue
            rpc_loads[load] -= 1
            if baseline[sign]:
                baseline[sign] -= 1
            else:
                accepted['rpc'] += 1
                accepted['crm_disk_captures'] += 1
            continue
        if row['type'] == 'idb' and row.get('db') == 'webclient_menu':
            if index not in menu_writes:
                disallowed.append(row)
            elif baseline[sign]:
                baseline[sign] -= 1
            else:
                accepted['webclient_menu'] += 1
            continue
        client_put = row['type'] == 'cache' and row.get('op') == 'put' and row.get('kinds') == ['client']
        if not client_put and row.get('kind') != 'pipelineRef-exact' and baseline[sign]:
            baseline[sign] -= 1
            continue
        logout = step in _LOGOUT_STEPS
        page = branch['step_pages'].get(step, ())
        limit, scope = 0, step
        kind, store, db, op = (row.get(key) for key in ('kind', 'store', 'db', 'op'))
        if logout and op == 'delete' and row.get('cache') == 'odoo-sw-cache' and row.get('kinds') in (['asset'], ['manifest']):
            notices = retired_shells[step, row.get('epoch'), row.get('generation')]
            if len(notices) == 1:
                request, document, at = notices[0]
                if (_page_document(row) == document or _root_worker(row)) and 0 <= row['at'] - at <= SETTLE_SECONDS * 1000:
                    if row['kinds'] == ['manifest']:
                        limit, scope, sign = 1, request, 'retired manifest'
                    elif len(row['urls']) == 1:
                        url = _json(row['urls'][0])
                        if (download := precache.get(url)) and download[0] == request:
                            limit, scope, sign = 1, request, ('retired asset', url)
        elif row['type'] == 'idb' and (document := _page_document(row)):
            owner_boot = owner_boots.get((document, row.get('journal_tx')))
            if op == 'put' and (db, store, kind) in (('offline_queue', 'scope', 'boot'),
                                                       ('crm_offline', 'records', 'readiness')):
                matches = [request for request, start, end in readiness[document, kind, row.get('scope'), row.get('epoch')]
                           if start <= row['at'] <= end]
                if len(matches) == 1:
                    limit, scope = 1, matches[0]
            elif db == 'offline_queue' and store == 'scope' and kind == 'active' and op == 'put':
                state, handoff = row.get('state'), row.get('handoff')
                lineage = step, document, row.get('logout_lineage')
                limit, scope = int(state == 'active' and owner_boot is not None), document
                if limit:
                    sign = (owner_boot, 'active')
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
            elif db == 'offline_queue' and store == 'scope' and kind in ('readKey', 'revision') and op == 'put':
                limit, scope = int(owner_boot == 'owner_read_key'), document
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
            elif db == 'crm_offline' and store == 'records' and (transaction := row.get('crm_tx')):
                key = document, transaction
                if crm_commits.get(key, 0) >= row['at']:
                    loads = capture_loads.get((step, document), {})
                    scope = key

                    def receipts_for(kind, method):
                        for root, receipt in receipt_pairs(document, step, kind, method):
                            if root == transaction and receipt['at'] <= row['at']:
                                return [receipt]
                        return []

                    pipeline = receipts_for('pipeline', 'savePipeline')
                    lead = receipts_for('lead', 'saveLead')
                    history = receipts_for('history', 'saveHistory')
                    if kind == 'historyWindow' and history and index in window_writes:
                        used = window_captures[step, document]
                        if transaction in used or len(used) < loads.get('history_window', 0):
                            used.add(transaction)
                            limit, scope = 1, (key, index)
                    elif op == 'put' and kind == 'lostReasons':
                        request_id, epoch = row.get('lostRequest'), row.get('epoch')
                        finished = lost_reason_loads[step, document, request_id]
                        receipts = [receipt for receipt in captures[document, step, 'saveLostReasons']
                                    if receipt.get('lostRequest') == request_id]
                        if (epoch and len(finished) == len(receipts) == 1
                                and receipts[0].get('epoch') == epoch and receipts[0].get('rendered') is True
                                and finished[0] <= receipts[0]['at'] <= row['at']
                                and crm_writes[key][op, kind] == 1):
                            limit, scope = 1, (step, document, request_id)
                    elif op == 'put':
                        limit = {'pipeline': len(pipeline), 'latestPipeline': len(pipeline),
                                 'pipelineChoice': len(pipeline), 'pipelineRef': sum(event['refs'] for event in pipeline),
                                 'lead': len(lead), 'history': len(history), 'historyMeta': len(history),
                                 'snapshot': len(lead) + len(history)}.get(kind, 0)
                        if kind in ('lookupKey', 'scope') and (pipeline or lead or history):
                            limit, scope = 1, document
                    elif op == 'delete' and kind == 'pipelineRef':
                        limit = len(pipeline)
                    elif op == 'delete' and kind == 'pipelineRef-exact':
                        if ref_delete_addresses.get(key) == (row.get('epoch'), row.get('pipelineAddress')):
                            limit = crm_writes[key][op, kind]
        elif _root_worker(row) and row.get('cache') == 'odoo-sw-cache':
            paths = [_path({'url': url}) for url in row.get('urls', ())]
            stage = {('put', '/odoo/offline'): 'worker-install', ('delete', '/odoo'): 'worker-activate'}
            event = lifecycle.get(stage.get((op, paths[0]))) if len(paths) == 1 else None
            kinds, source = row.get('kinds'), row.get('source')
            matching = {request: window for request, window in _window_workers(windows, row).items()
                        if row.get('epoch') == window['epoch'] and row.get('generation') == window['generation']}
            if (kinds == ['legacy'] and event and event['target_id'] == row['target_id']
                    and 0 <= row['at'] - event['at'] <= SETTLE_SECONDS * 1000):
                limit, scope = 1, 'run'
            elif kinds == ['asset'] and op == 'put' and source == 'cacheAsset' and len(row['urls']) == 1:
                scope = _json(row['urls'][0])
                download = precache.get(scope)
                if not row.get('failed') and download and download[0] in matching and download[1] <= row['at'] + 1:
                    limit = 1
            elif kinds in (['manifest'], ['stage']) and op == 'put' and source == 'precacheShell':
                attempts = [request for request, window in matching.items() if window['ready']]
                if len(attempts) == 1:
                    limit, scope = 1, attempts[0]
            elif kinds == ['stage'] and op == 'delete':
                attempts = [event['request'] for event in settled if (window := windows.get(event.get('request')))
                            and not window.get('verification') and window['ready']
                            and event['target_id'] == row['target_id'] == window['worker']
                            and event['epoch'] == row['epoch'] == window['epoch']
                            and event['generation'] == row['generation'] == window['generation']
                            and window['end'] <= event['at'] <= row['at'] <= event['at'] + SETTLE_SECONDS * 1000]
                if len(attempts) == 1:
                    limit, scope = 1, attempts[0]
            elif op == 'put' and (kinds, source) == (['candidate'], 'saveCandidate'):
                limit = sum(_shell_version(req) is not None for req in page)
            elif client_put:
                results = client_results[row['target_id'], row.get('clientWrite')]
                if len(results) == 1 and row['at'] <= results[0]['at']:
                    row = row | {key: results[0].get(key) for key in ('failed', 'source')}
                    if document := _client_binding_document(row, page):
                        limit, scope, sign = 1, document, 'online client binding'
            elif op == 'delete' and logout and kinds in (['candidate'], ['client'], ['boot']):
                limit = 1
        group = (sign, scope)
        if budget[group] < limit:
            budget[group] += 1
            if kind == 'pipelineRef-exact':
                accepted['pipeline_ref_exact_deletes'] += 1
            else:
                accepted[db or row['cache']] += 1
            if op == 'put' and kind in ('boot', 'readiness'):
                cost = 'readiness_refresh' if windows.get(scope, {}).get('verification') else kind
                accepted[cost] += 1
            if op == 'put' and row.get('kinds') == ['manifest']:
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
    extra, precache, shell_fetches, imports = _extra_worker(pin, branch, windows, lifecycle)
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
            'precache_requests': len(precache), 'precache_http_cache_hits': sum(hit for _, _, hit in precache.values()),
            'precache_shell_fetches': shell_fetches,
            'worker_script_imports': imports, 'worker_installs': worker_installs,
            'worker_activates': worker_activates, 'invalid_worker_lifecycle': bad_lifecycle,
            'worker_registration_ms': [row['at'] - row['start'] for row in registrations],
            'storage_observed': storage_observed, 'cache_delete_misses': stores.pop('cache_delete_misses', 0),
            'pipeline_ref_exact_deletes': stores.pop('pipeline_ref_exact_deletes', 0),
            'allowed_storage_writes': dict(stores), 'unmeasured': missing,
            'bundle_bytes': {arm: sum(row.get('encoded_bytes', 0) for row in run['page']
                                      if DEPLOY_BUNDLE.fullmatch(_path(row)))
                             for arm, run in (('pin', pin), ('branch', branch))},
            'bundle_parse_ms': compiles, 'marker_property_reads': sum(markers.values()),
            'marker_reads_by_step': [[step, marker, count] for (step, marker), count in sorted(markers.items())],
            'changed_menu_fence_ms': menu}


def _write(path, data, *, mode='x'):
    with path.open(mode, encoding='utf-8') as stream:
        json.dump(data, stream, default=str, sort_keys=True, indent=2)
        stream.write('\n')


def _compare_step(pin, control, branch, evidence_dir, feature_assets):
    evidence_dir.mkdir(mode=0o700)
    for name, step in zip(('pin', 'aa', 'branch'), (pin, control, branch)):
        (evidence_dir / f'{name}.png').write_bytes(step.png)
        _write(evidence_dir / f'{name}.json', {
            'page': step.page, 'worker': step.worker, 'storage': step.storage,
            'sql': _shape(step.sql), 'committed': _shape(step.state), 'dom': _shape(step.dom),
        })
    bundles, bundle_costs = _bundle_changes(pin.page, control.page, branch.page, feature_assets)
    try:
        pixel = _compare_pixels(pin.png, control.png, branch.png, evidence_dir / 'aa-pixels.png')
    except (EvidenceError, OSError, ValueError):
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
    arms = ('pin', 'aa', 'branch')
    pages = [[value for row in step.page if (value := _transport(row, bundles)) is not None]
             for step in (pin, control, branch)]
    changes['page_counts'] = dict(zip(arms, map(len, pages)))
    if lost_form := _verify_lost_form(pages):
        changes['lost_form'] = lost_form
        bad |= lost_form['verdict'] == 'failed'
        if lost_form['verdict'] == 'unverified':
            unknown['lost_form'] = lost_form['reason']
    changes['page'], changes['page_routes'], unpaired, lineage['page'] = _compare_page_groups(*pages)
    bad |= any(changes['page'].values())
    if unpaired:
        unknown['page'] = unpaired

    left, right, actual = pin.sql, control.sql, branch.sql
    changes['sql_counts'] = dict(zip(arms, map(len, (left, right, actual))))
    changes['sql_statements'] = []
    changes['sql'], unknown['sql'], lineage['sql'] = _compare_sql_groups(left, right, actual,
                                                                        differences=changes['sql_statements'])
    bad |= any(changes['sql'].values())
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
    steps = {name: _compare_step(pin.steps[name], aa.steps[name], branch.steps[name], directory / name,
                                 branch.background['feature_assets']) for name in pin.steps}
    background = _background(pin.background, branch.background)
    return {'verdict': _verdict([*(step['verdict'] for step in steps.values()), background['verdict'],
                                'failed' if forbidden else 'passed']),
            'steps': steps, 'background': background, 'forbidden_page_requests': forbidden}


def _schedule(seed, count, configuration, round_number):
    randomizer = random.Random(f'{seed}/{configuration}/{round_number}')
    return [randomizer.sample(('pin', 'aa', 'branch'), 3) for _ in range(count)]


def _complete_timing_sample(sample):
    return set(sample) == {'pin', 'aa', 'branch'} and not any(run.problem or run.failed for run in sample.values())


def _timings(runs, seed, *, count):
    if len(runs) != count or not all(map(_complete_timing_sample, runs)):
        raise EvidenceError(f'Timing requires {count} complete interleaved samples.')
    names = tuple(runs[0]['pin'].timings)
    metrics = ('elapsed_ms', 'long_task_ms')
    for sample in runs:
        for run in sample.values():
            if not names or run.timings.keys() != set(names) or any(
                step.keys() != set(metrics) for step in run.timings.values()
            ):
                message = 'Timing runs did not record both measures for the same steps.'
                raise EvidenceError(message)
    try:
        return {name: {metric: timing_verdict(
            *([run[arm].timings[name][metric] for run in runs] for arm in ('pin', 'aa', 'branch')), seed=seed)
            for metric in metrics} for name in names}
    except ValueError as error:
        raise EvidenceError(str(error)) from error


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
    repeat_limit = 0 if capture else {0: _TIMING_REPEAT_POLICY['initial_limit'],
                                    1: _TIMING_REPEAT_POLICY['rerun_limit']}.get(round_number, 0)
    repeats = []

    def execute_sample(index, order, path, *, repeat_of=None):
        nonlocal expected, forbidden
        triple = {}
        environment_changed = False
        for position, arm in enumerate(order):
            attempt = {'pin': PIN, 'configuration': configuration, 'arm': arm, 'round': round_number,
                       'sample': index, 'position': position, 'order': order, 'language': language,
                       'dark': dark, 'capture': capture, 'plan': str(directory.parent / 'plan.json'),
                       'response_body_collection': 'full' if capture else 'expected_json_only',
                       'sample_record': str(path), 'comparison': str(directory / 'comparison.json') if capture else None,
                       'phase': 'setup', 'status': 'started'}
            if repeat_of is not None:
                attempt['repeat_of'] = str(repeat_of)
            observed = _Run({}, {}, {}, {}, step='setup')
            target_opened = False
            try:
                factory_options = {'attempt': attempt} if supports_attempt else {}
                with open_target(configuration, arm, round_number, index, dark=dark, language=language,
                                 **factory_options) as target:
                    target_opened = True
                    observed = _observe(target, configuration, arm, capture=capture, dark=dark, language=language)
                if not observed.problem:
                    key = _environment_key(observed.facts)
                    if expected is None:
                        expected = key
                    if key != expected:
                        environment_changed = True
                        observed.problem = 'The fixture, Chrome build, server options or host changed between runs.'
                attempt['status'] = 'incomplete' if observed.problem else 'completed'
            except _UNAVAILABLE as error:
                observed.problem = observed.problem or type(error).__name__
                attempt['status'] = 'incomplete'
            except _RUN_FAILURES as error:
                reason = type(error).__name__
                if not target_opened and isinstance(error, OperationalError):
                    reason = 'PostgreSQL connection or operation failed during parity setup.'
                observed.problem = observed.problem or reason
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
        return triple, environment_changed

    def outcome(verdict, **details):
        result = {'verdict': verdict, 'forbidden_page_requests': forbidden, **details}
        if repeat_limit:
            result['timing_round_repeats'] = {'count': len(repeats), 'rounds': repeats}
        return samples, result

    for index, order in enumerate(schedule):
        path = directory / f'round-{round_number}-{index:02}.json'
        triple, environment_changed = execute_sample(index, order, path)
        stopped = next(((arm, run) for arm, run in triple.items() if run.problem), None)
        if stopped and not environment_changed and len(repeats) < repeat_limit:
            arm, run = stopped
            if arm in _TIMING_REPEAT_POLICY['control_arms'] and not run.failed:
                replacement = path.with_name(f'{path.stem}-repeat.json')
                repeats.append({'sample': index, 'arm': arm, 'step': run.step, 'reason': run.problem,
                                'discarded': str(path), 'replacement': str(replacement)})
                triple, _ = execute_sample(index, order, replacement, repeat_of=path)
        problems = {arm: {'step': run.step, 'reason': run.problem} for arm, run in triple.items() if run.problem}
        if problems:
            if not repeat_limit:
                samples.append(triple)
            failed = forbidden or any(run.failed for run in triple.values())
            return outcome('failed' if failed else 'unverified', round=round_number, sample=index, problems=problems)
        samples.append(triple)
        if index == 0 and capture:
            comparison = _compare_runs(triple, directory)
            _write(directory / 'comparison.json', comparison)
    return outcome('failed' if forbidden else 'passed')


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
    verdicts = [capture['verdict'], comparison['verdict']]
    result = {'capture': capture, 'comparison': comparison, 'sample_count': sum(map(_complete_timing_sample, first))}
    try:
        measured = _timings(first, seed, count=SAMPLES)
    except EvidenceError as error:
        return result | {'verdict': _verdict([*verdicts, 'unverified']),
                         'speed': {'verdict': 'unverified', 'problem': str(error)}}
    result['speed'] = {'initial': measured}
    speed = _timing_verdict(measured)
    if any(entry['verdict'] == 'unverified' for step in measured.values() for entry in step.values()):
        rerun, repeated_capture = _execute_round(directory, open_target, configuration, plan['rerun'], round_number=1)
        result['rerun_count'] = sum(map(_complete_timing_sample, rerun))
        result['speed']['rerun_capture'] = repeated_capture
        verdicts.append(repeated_capture['verdict'])
        try:
            repeated = _timings(rerun, seed, count=SAMPLES * 2)
        except EvidenceError as error:
            result['speed']['rerun_problem'] = str(error)
        else:
            if _environment_key(first[0]['pin'].facts) != _environment_key(rerun[0]['pin'].facts):
                result['speed']['rerun_problem'] = 'The timing rerun used a different environment.'
            elif measured.keys() != repeated.keys():
                result['speed']['rerun_problem'] = 'The timing rerun used different steps.'
            else:
                result['speed']['rerun'] = repeated
                speed = _verdict([repeated[name][metric]['verdict'] if value['verdict'] == 'unverified'
                                  else value['verdict'] for name, step in measured.items() for metric, value in step.items()])
    result['speed']['verdict'] = speed
    return result | {'verdict': _verdict([*verdicts, speed])}


_GUARD_TABLE_LITERALS = {"'crm_offline_journal'", "'crm_offline_operation'"}
_GUARD_RESERVATION = r'^WITH reserved AS \( INSERT INTO crm_offline_operation\b'
_GUARD_UPSERT = r'^INSERT INTO crm_offline_journal\b.*\bON CONFLICT \( journal \) DO UPDATE\b'
_GUARD_SQL = {
    'readiness_table_checks': (r'^SELECT\b.*\bFROM pg_(?:class|tables)\b.*\b(?:relname|tablename) '
                               r"(?:IN \( |= )'crm_offline_(?:operation|journal)'"),
    'fence_read': r'^SELECT user_id , settled_through FROM crm_offline_journal WHERE journal =(?!.*\bFOR UPDATE\b)',
    'fence_lock': r'^SELECT\b.*\bFROM crm_offline_journal\b.*\bFOR UPDATE\b',
    'reservation_lock': _GUARD_RESERVATION + r'.*\) SELECT id , pg_try_advisory_xact_lock \( .*\) FROM reserved\b',
    'journal_upsert': _GUARD_UPSERT,
    'operation_insert': r'^(?:WITH reserved AS \( )?INSERT INTO crm_offline_operation\b',
    'record_lock': r'^SELECT id FROM (?:crm_lead|res_partner) WHERE\b.*\bFOR UPDATE\b',
    'receipt_lookup': r'^SELECT\b.*\bFROM crm_offline_operation WHERE key =',
    'receipt_access_reads': (r'^SELECT (?:crm_lead \. )?id FROM crm_lead\b'
                             r'(?!.*\bFOR UPDATE\b).*\bWHERE\b.*\bid (?:IN\b|=)'),
    'duplicate_update': r'^UPDATE crm_offline_operation SET duplicate_count = duplicate_count \+ \? (?:,|WHERE\b)',
    'confirmation_update': r'^UPDATE crm_offline_operation SET confirmed_date =',
    'watermark_update': r'^UPDATE crm_offline_journal SET settled_through =|' + _GUARD_UPSERT + r' SET settled_through =',
}
_MOBILE = Viewport(375, 667, touch=True)


def _guard_statement(statement):
    tokens = []
    for kind, token in _sql_row(statement):
        if kind == 'literal' and token not in _GUARD_TABLE_LITERALS:
            token = '?'
        elif token.startswith('"'):
            identifier = re.fullmatch(r'"([a-z_][\w$]*)"', token, re.I)
            token = identifier[1] if identifier else '?'
        tokens.append(token)
    return ' '.join(tokens)


def _guard_costs(statements, *, receipt=True):
    counts = dict.fromkeys(_GUARD_SQL, 0)
    if not receipt:
        del counts['receipt_access_reads']
    total = 0
    for statement in statements:
        row = _guard_statement(statement)
        matches = [name for name in counts if re.search(_GUARD_SQL[name], row, re.I)]
        for name in matches:
            counts[name] += 1
        total += bool(matches)
    return counts, total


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
        costs, _ = _guard_costs(target.read_sql()[sql:])
        evidence.update(phone_readiness_requests=len(ready), phone_priming_requests=len(primed),
                        readiness_responses=ready_count, priming_responses=primed_models.total(),
                        priming_models=dict(primed_models), readiness_sql=costs['readiness_table_checks'],
                        phone_menu_writes=_phone_menu_writes(network, chrome.parity_events))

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
    costs, window_total = _guard_costs(statements, receipt=not intake)
    return {'phone_strict_intake_ms': duration, 'guarded_dispatches': len(requests),
            'guarded_responses': acknowledgements, 'window_statements': len(statements),
            'window_guard_statement_count': window_total,
            'strict_transactions': len(strict), 'phone_guard_statements': costs,
            'committed_outcomes': [row['outcome'] for row in ledger],
            'committed_duplicates': sum(row['duplicate_count'] for row in ledger)}


class _ThemeDesktop(_Desktop):
    def _settled(self, start):
        super()._settled(start, background_paths=('/bus/websocket_worker_bundle',),
                         loading_selector='.o_blockUI, .o_loading_indicator_wrap')
        self.chrome.evaluate('document.activeElement?.closest("input, textarea, [contenteditable=true]")?.blur()')
        self._settle_paint(start + SETTLE_SECONDS)

    def click(self, selector, text=None, *, index=0):
        if selector == '.o_form_view [name=phone] input':
            x, y = self.pointer(selector, text, index=index)
            self.chrome._page_call('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': x, 'y': y})
            field = self._selector(selector, index=index)
            self._wait(f'Boolean({field}?.closest(".o_field_phone")?.matches(":hover"))')
        super().click(selector, text, index=index)

    def pipeline(self):
        super().pipeline()
        if self.current == 'boot_pipeline':
            self.visible(_CARD, self.records['selectors']['move'])

    def load_more(self):
        self._load_more_in_frame('.o_kanban_load_more button, .o_kanban_load_more a')

    def discuss(self):
        super().discuss()
        self.click('.o-mail-DiscussApp-sidebar .o-mail-NotificationItem', 'OdooBot')
        self.visible('.o-mail-DiscussContent .o-mail-Message', 'Try sending me an emoji')

    def step(self, name, action, *, request=None):
        def interact():
            action()
            self.chrome._page_call('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': -1, 'y': -1})
            self.chrome.evaluate('document.activeElement?.closest("input, textarea, [contenteditable=true]")?.blur()')

        deadline = time.monotonic() + SETTLE_SECONDS
        super().step(name, interact, request=request)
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
            # A green icon can outlive its presence state while the mail store debounces changes.
            self.chrome.wait_for('''(() => {
                const store = odoo.__WOWL_DEBUG__?.root.env.services['mail.store'];
                return store?.self_user?.im_status === 'online' && Boolean(document.querySelector(
                    '.o_user_menu .o-mail-ImStatus.text-success[data-icon="circle"]'));
            })()''', timeout=max(0, deadline - time.monotonic()))
        self.steps[name] = self.chrome.screenshot(f'{name}.png')


def capture_theme_rendering(target, dark, language, *, clock):
    driver = _ThemeDesktop(target, capture=False, dark=dark, language=language)
    driver.palette = {}
    target.chrome._page_call('Page.addScriptToEvaluateOnNewDocument', {
        'source': f'''Date.now = () => {int(clock.timestamp() * 1000)};
            document.addEventListener('DOMContentLoaded', () => {{
                const {{ AnimatedNumber }} = window.odoo?.loader?.modules
                    .get('@web/views/view_components/animated_number') ?? {{}};
                if (AnimatedNumber) AnimatedNumber.enableAnimations = false;
            }}, {{ once: true }});''',
    })
    target.chrome._page_call('Network.setCookie', {'url': target.chrome.origin, 'name': 'color_scheme',
                                                   'value': 'dark' if dark else 'light', 'path': '/'})
    problem = None
    try:
        driver.run()
    except (EvidenceError, DevToolsError, LookupError, TimeoutError) as error:
        problem = f'{driver.current}: {error}'
    palette_missing = dark and (not driver.palette or any(sample['scheme'] != 'dark' for sample in driver.palette.values()))
    _write(target.chrome.run_dir / 'palette.json', driver.palette)
    return driver.steps, problem, palette_missing


def compare_theme_rendering(directory, captures):
    failures = {arm: problem for arm, (_, problem, _) in captures.items() if problem}
    missing = [arm for arm, (_, _, palette_missing) in captures.items() if palette_missing]
    pin, control, branch = (captures[name][0] for name in ('pin', 'aa', 'branch'))
    steps = {}
    for name in sorted(pin.keys() & control.keys() & branch.keys()):
        steps[name] = _compare_pixels(pin[name], control[name], branch[name], directory / f'{name}-aa.png')
    complete = bool(steps) and pin.keys() == control.keys() == branch.keys() and not failures
    coverage = 'failed' if not complete else 'unverified' if missing else 'passed'
    verdict = _verdict([*map(_pixel_verdict, steps.values()), coverage])
    return {'verdict': verdict, 'pixels': steps, 'problems': failures,
            'dark_palette_unverified': missing}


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
    actions = sample.get('actions')
    if isinstance(actions, dict):
        committed = [actions.get(name) for name in ('contact', 'confirmation')]
        intakes = [row.get('phone_strict_intake_ms') for row in committed
                   if isinstance(row, dict) and row.get('committed_name')]
        if len(intakes) == len(committed) and all(type(ms) in (float, int) and 0 <= ms < math.inf for ms in intakes):
            observed.setdefault('phone_strict_intake_ms', statistics.mean(intakes))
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
        'timing_round_repeat_policy': _TIMING_REPEAT_POLICY,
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
