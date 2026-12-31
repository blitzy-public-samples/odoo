
# Part of Odoo. See LICENSE file for full copyright and licensing details.

from __future__ import annotations

import asyncio
import base64
import fcntl
import hashlib
import hmac
import itertools
import json
import math
import os
import re
import select
import shutil
import signal
import socket
import stat
import subprocess
import sys
import time
from array import array
from bisect import bisect_right
from collections import defaultdict
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import ExitStack, asynccontextmanager, contextmanager, suppress
from dataclasses import asdict, dataclass
from email.parser import BytesParser
from email.policy import default as email_policy
from functools import cache
from html.parser import HTMLParser
from importlib import import_module
from importlib.metadata import version
from pathlib import Path
from threading import Event, Lock, Thread
from urllib.parse import parse_qsl, unquote, urljoin, urlsplit
from uuid import uuid4

if __name__ == '__main__':
    guidance = 'For gate options, run: python addons/crm/tests/offline_gate/run_gate.py --help\n'
    if sys.argv[1:] in (['-h'], ['--help']):
        sys.stdout.write(f'usage: python cdp_client.py (-h | --help)\n{guidance}')
        raise SystemExit(0)
    sys.stderr.write(f'cdp_client.py does not run the gate directly.\n{guidance}')
    raise SystemExit(2)

from tcp_proxy import _reset
from werkzeug.wsgi import get_current_url, get_host

__all__ = ['DEPLOY_BUNDLE', 'ChromeSession', 'ChromeStartupError', 'DevToolsError', 'TrustedInputError', 'Viewport', 'equality_token']

_SECRET_FIELDS = frozenset({
    'authorization', 'proxyauthorization', 'cookie', 'setcookie', 'csrf', 'csrftoken',
    'password', 'passwd', 'passphrase', 'oldpassword', 'newpassword', 'confirmpassword',
    'secret', 'clientsecret', 'browsercachesecret', 'credential', 'credentials',
    'token', 'accesstoken', 'refreshtoken', 'authtoken', 'idtoken', 'sessiontoken',
    'sessionid', 'apikey', 'wrapkey', 'privatekey',
})
_COMPARISON_KEY = os.urandom(32)
_SECRET_VALUE = re.compile(
    r'\b(?:Bearer\s+\S+|Basic\s+[A-Za-z0-9+/=]+|https?://[^/\s]+:[^/\s]+@[^/\s]+|'
    r'(?:AKIA|ASIA)[A-Z0-9]{16}|(?:gh[pousr]_|github_pat_|sk_(?:live|test)_|pk_live_|'
    r'xox[abp]-|AIza|sk-)[\w-]{8,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----)',
    re.I,
)
_HTML_CONFIG = re.compile(
    r'(odoo\s*\.\s*[\w$]*(?:csrf|token|secret)[\w$]*\s*[:=]\s*|'
    r'\b(?:csrf_token|session_id)\s*:\s*)(["\'][^"\']*["\'])', re.I,
)
_CSRF_INPUT = re.compile(r'''<input\b(?=[^>]*\bname=["']csrf_token["'])[^>]*>''', re.I)
_INPUT_VALUE = re.compile(r'''(\bvalue=)(["'][^"']*["'])''', re.I)
_SESSION_INFO = re.compile(r'(odoo\.__session_info__\s*=\s*)')
_ODOO_PATH = re.compile(r'/(?:odoo|web|mail|crm|scoped_app)(?:/[\w.@%+~/-]*)?\Z')
_SAFE_HEADERS = ('content-type', 'content-length', 'cache-control', 'service-worker-allowed')
_NETWORK_BUFFERS = {'maxTotalBufferSize': 32 * 1024 * 1024, 'maxResourceBufferSize': 8 * 1024 * 1024,
                    'maxPostDataSize': 1024 * 1024}
_IMMUTABLE_FONT = re.compile(r'/web/assets/[0-9a-f]+/[^/]+\.woff2?')
_TARGET_TYPES = ('page', 'service_worker', 'worker', 'shared_worker')
_BOOT_SCOPES = ('/odoo', '/scoped_app/crm')
_WORKER_KEY = '/.odoo-offline-worker/v1/'
_QUOTA_DB = 'crm_gate_quota_probe'
JOURNAL_VERSION = 3
JOURNAL_WRITE_STORES = ('counters', 'placeholders', 'queue', 'scope')
JOURNAL_STORES = (*JOURNAL_WRITE_STORES, 'trace')
_MIGRATION_BOUNDARIES = {'journal_creation', 'legacy_deletion'}
_MIGRATION_BINDING = '__crmGateIndexedDBBoundary'
_INPUT_BINDING = '__crmGateInputResult'
_INPUT_DOCUMENT_CHANGED = 'Trusted input did not finish: the page changed documents during dispatch.'
_INPUT_GUARD = '''(() => {
    if (window !== window.top || window.__crmGateTarget) return;
    const start = ['pointerdown', 'touchstart', 'mousedown'];
    const move = ['pointermove', 'touchmove'];
    const end = ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'mouseup', 'click'];
    let attempt;
    const stop = event => {
        event.preventDefault();
        event.stopImmediatePropagation();
    };
    const check = event => {
        if (!attempt || !event.isTrusted) return;
        const {node, token, kind, touch} = attempt;
        const type = event.type;
        const down = start.includes(type);
        const moving = move.includes(type);
        const strayClick = type === 'click' && attempt.done && (kind === 'drag' || attempt.moved);
        if (attempt.blocked || strayClick) return stop(event);
        if (moving && (!attempt.started || kind === 'click')) return;
        const report = (state, reason) => {
            window.__crmGateInputResult(JSON.stringify([token, [state, reason]]));
        };
        const onTarget = event.composedPath().includes(node);
        const dragging = kind !== 'click' && attempt.pressed;
        const cancelled = type === 'touchcancel' || type === 'pointercancel' && !(touch && dragging);
        const mayLeaveSource = dragging && !down && type !== 'click' &&
            (attempt.moved || moving && node.isConnected);
        if (!onTarget && !mayLeaveSource || !down && !attempt.started || cancelled) {
            if (!attempt.done) {
                const reason = cancelled ? `${type} cancelled the gesture` : !node.isConnected ?
                    `the control was detached before ${type}` : !onTarget ? `${type} landed outside the control` :
                    `${type} arrived without a press on the control`;
                report(attempt.started ? 'partial' : 'miss', reason);
            }
            attempt.blocked = true;
            if (!cancelled || !onTarget) stop(event);
            return;
        }
        if (down && !attempt.started) {
            attempt.started = true;
            attempt.disabled = Boolean(event.target.closest?.(':disabled'));
            report('started', type);
        }
        if (kind === 'click') {
            const disabledRelease = attempt.disabled && event.target.closest?.(':disabled') &&
                type === (touch ? 'touchend' : 'pointerup');
            if (type === 'click' || disabledRelease || type === 'mousedown' && event.target.closest?.('select')) {
                if (!attempt.done) report('hit', type);
                attempt.done = true;
                if (type === 'click') attempt = null;
            }
            return;
        }
        if (type === (touch ? 'touchstart' : 'pointerdown')) {
            attempt.pressed = true;
            if (kind === 'hold') report('held', type);
        }
        if (moving && dragging) attempt.moved = true;
        if (type === (touch ? 'touchend' : 'pointerup')) {
            const complete = attempt.pressed && (kind === 'hold' || attempt.moved);
            report(complete ? 'hit' : 'partial', complete ? type : `${type} arrived before the drag moved`);
            attempt.done = true;
        }
    };
    for (const type of [...start, ...move, ...end]) {
        window.addEventListener(type, check, {capture: true, passive: false});
    }
    window.__crmGateTarget = {
        arm(node, token, kind, touch) {
            attempt = {node, token, kind, touch};
        },
        clear(token) {
            if (attempt?.token === token) attempt = null;
        },
    };
})()'''
_RETIREMENT_EVENT = {'database': 'offline_queue', 'version': JOURNAL_VERSION, 'store': 'queue', 'request': 'delete',
                     'event': 'success', 'transaction': 'readwrite', 'durability': 'strict', 'mapping_written': True,
                     'stores': list(JOURNAL_WRITE_STORES)}
_OFFLINE_SCRIPTS = {'/web/static/src/core/offline/offline_journal.js', '/web/static/src/core/offline/offline_scope.js'}
_MIXED_OFFLINE_SOURCES = {
    '/web/static/src/core/offline/offline_plugin.js',
    '/web/static/src/core/offline/offline_error.js',
    '/web/static/src/start.js',
    '/web/static/src/core/crypto.js',
    '/web/static/src/core/network/rpc_cache.js',
    '/web/static/src/core/session/check_identity.js',
    '/web/static/src/webclient/actions/action_plugin.js',
    '/web/static/src/webclient/menus/menu_service.js',
    '/web/static/src/webclient/user_menu/user_menu_items.js',
}
_STATIC_SCRIPT = re.compile(r'/\w+/static/(?:src|lib)/.+\.js\Z')
_WORKLOAD_TRACE = ('devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing',
                   'disabled-by-default-v8.cpu_profiler')
_RUN_TASK = 'disabled-by-default-devtools.timeline'
_LONG_TASK_US = 50_000
_ASSET_BOUNDARY = re.compile(
    r'\n(?:/\* (?P<min>/[^ \n]+|<inline asset>) \*/\n|'
    r'/\*+\n\*  Filepath: (?P<debug>/[^ \n]+|<inline asset>) +\*\n\*  Lines: \d+ +\*\n\*+/\n|'
    r'/\*+\n\*  Templates +\*\n\*+/\n|\n?//# sourceMappingURL=)',
)
_CONTEXT_TRANSITIONS = {
    'Cannot find default execution context', 'Cannot find context with specified id',
    'Execution context was destroyed.', 'Inspected target navigated or closed',
}

DEPLOY_BUNDLE = re.compile(r'^(/web/assets/)[0-9a-f]+(/web\.assets_web(?:_dark)?(?:\.rtl)?(?:\.autoprefixed)?\.min\.(?:js|css))$')
COMPILED_BUNDLE = re.compile(r'^(/web/assets/)[0-9a-f]+(/[\w.-]+\.min\.(?:js|css))$')
LOST_VIEW_ROUTE = '/web/dataset/call_kw/crm.lead.lost/get_views'
LOST_FORM_CLASS = 'crm_lead_lost_form'
_LOST_FORM_ATTRIBUTE = f' js_class="{LOST_FORM_CLASS}"'
_HTML_LEAVES = re.compile(
    r'''(?:\bodoo\s*\.\s*[\w$]*(?:csrf|token|secret)[\w$]*\s*=\s*|'''
    r'''\b(?:csrf_token|session_id)\s*:\s*|'''
    r'''<input\b(?=[^>]*\bname=["']csrf_token["'])[^>]*?\bvalue=)(["'])([^"']*)\1''', re.I,
)
_HTML_ATTRIBUTE = re.compile(r'''\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))''')
_LOGIN_DB_QUERY = re.compile(r'(?:\?|&amp;|&)db=([\w.-]+)(?=&|#|$)')


class _HtmlReferences(HTMLParser):
    def __init__(self, text):
        super().__init__(convert_charrefs=False)
        self.offsets = [0, *(match.end() for match in re.finditer(r'\n', text))]
        self.sections = []
        self.icons = set()
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        attributes = {'script': ('src', 'data-src'), 'link': ('href',), 'a': ('href',)}.get(tag)
        if attributes is None:
            return
        if tag == 'link':
            link = dict(attrs)
            href = link.get('href') or ''
            rel = (link.get('rel') or '').lower().split()
            if {'icon', 'apple-touch-icon'}.intersection(rel) and _ODOO_PATH.fullmatch(href):
                self.icons.add(href)
        line, column = self.getpos()
        offset = self.offsets[line - 1] + column
        for match in _HTML_ATTRIBUTE.finditer(self.get_starttag_text()):
            if match[1].lower() not in attributes:
                continue
            slot = match.lastindex
            value = match[slot]
            start = offset + match.start(slot)
            if tag != 'a' and COMPILED_BUNDLE.fullmatch(value):
                self.sections.append((start, start + len(value), 'asset', value))
            elif tag == 'a' and value.startswith(('/web/reset_password?', '/web/signup?')):
                db_fields = list(_LOGIN_DB_QUERY.finditer(value))
                if len(db_fields) == 1:
                    db, = db_fields
                    self.sections.append((start + db.start(1), start + db.end(1), 'leaf', equality_token(db[1])))


def equality_token(value):
    """Return a run-local equality token without retaining the underlying text."""
    return hmac.digest(_COMPARISON_KEY, value.encode() if isinstance(value, str) else value, 'sha256').hex()


def _secret_field(key):
    return key.lower().replace('-', '').replace('_', '') in _SECRET_FIELDS


def _parity_key(key):
    return equality_token(key) if _SECRET_VALUE.search(key) else key


def _unique_json_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        message = 'Duplicate object keys prevent a structural comparison.'
        raise ValueError(message)
    return result


def _parity_json(value, protected=False):
    if isinstance(value, dict):
        return {equality_token(key) if protected else _parity_key(key):
                _parity_json(item, protected or _secret_field(key)) for key, item in value.items()}
    if isinstance(value, list):
        return [_parity_json(item, protected) for item in value]
    if isinstance(value, str):
        return equality_token(value)
    return {type(value).__name__: equality_token(json.dumps(value))} if protected and value is not None else value


def _crm_disk_reference(raw, store):
    if store not in ('web_read', 'web_search_read', 'web_read_group') or not isinstance(raw, str):
        return None
    try:
        value = json.loads(raw, object_pairs_hook=_unique_json_object)
    except ValueError:
        return None
    path = f'/web/dataset/call_kw/crm.lead/{store}'
    if (isinstance(value, dict) and value.keys() == {'url', 'params'} and value['url'] == path
            and isinstance(params := value['params'], dict) and params.get('model') == 'crm.lead'
            and params.get('method') == store):
        return {'path': path, 'params': _parity_json(params)}
    return None


def _parity_html(text):
    sections = [(m.start(2), m.end(2), 'leaf', equality_token(m[2])) for m in _HTML_LEAVES.finditer(text)]
    references = _HtmlReferences(text)
    sections.extend(references.sections)
    if shell := _SESSION_INFO.search(text):
        start = len(text) - len(text[shell.end():].lstrip())
        try:
            value, end = json.JSONDecoder(object_pairs_hook=_unique_json_object).raw_decode(text, start)
        except ValueError:
            return {'kind': 'html', 'observed': False}
        sections = [section for section in sections if not start <= section[0] < end]
        sections.append((start, end, 'session', _parity_json(value)))
    tokens, cursor = [], 0
    for start, end, kind, value in sorted(sections):
        tokens.append({'literal': equality_token(text[cursor:start])})
        tokens.append({kind: value})
        cursor = end
    tokens.append({'literal': equality_token(text[cursor:])})
    return {'kind': 'html', 'parts': tokens, 'icons': sorted(references.icons)}


class ChromeStartupError(RuntimeError):
    """Chrome could not start with its fixture profile or private namespaces."""


class TrustedInputError(RuntimeError):
    """The page may have received only part of a native gesture."""


class DevToolsError(RuntimeError):
    def __init__(self, method, code, *, context_transition=False):
        self.method = method
        self.code = code
        self.context_transition = context_transition
        super().__init__(f'{method} failed ({code}).')


@dataclass(frozen=True)
class Viewport:
    width: int = 1920
    height: int = 1080
    touch: bool = False
    cpu_rate: float = 1
    dark: bool = False
    scale: float = 1


def _digest(value):
    data = value.encode() if isinstance(value, str) else value
    return {'sha256': hashlib.sha256(data).hexdigest()}


def _secret_digest(value):
    data = json.dumps(value, sort_keys=True, ensure_ascii=True).encode()
    return {'secret_fingerprint': hmac.digest(_COMPARISON_KEY, data, 'sha256').hex()}


def _safe_field(key, value):
    safe_key = '[key fingerprint:' + _secret_digest(key)['secret_fingerprint'] + ']' if _SECRET_VALUE.search(key) else key
    return safe_key, _secret_digest(value) if _secret_field(key) else _safe_json(value)


def _safe_url(url, origin, *, parity=False):
    parsed = urlsplit(url)
    path = parsed.path
    if parity and parsed.scheme == 'data':
        return {'inline': True, 'token': equality_token(url)}
    if f'{parsed.scheme}://{parsed.netloc}' != origin:
        return {'other_origin': True, 'scheme': parsed.scheme, **({'token': equality_token(url)} if parity else {})}
    known_path = _ODOO_PATH.fullmatch(path) or (parity and re.fullmatch(r'/(?:bus/|discuss/|\w+/static/)[\w.@%+~/-]+', path))
    return {
        'path': (_secret_digest(path) if _SECRET_VALUE.search(unquote(path))
                 else path if known_path else _digest(path)),
        'query': [[_parity_key(key), equality_token(value)] if parity else list(_safe_field(key, value))
                  for key, value in parse_qsl(parsed.query, keep_blank_values=True)],
    }


def _safe_json(value):
    if isinstance(value, dict):
        return dict(_safe_field(key, item) for key, item in value.items())
    if isinstance(value, list):
        return [_safe_json(item) for item in value]
    if isinstance(value, str):
        return _secret_digest(value) if _SECRET_VALUE.search(value) else _digest(value)
    return value


def _lost_form_proof(response):
    try:
        arch = response['result']['views']['form']['arch']
    except (KeyError, TypeError):
        return None
    opening = re.match(r'^\s*<form\b[^>]*>', arch) if isinstance(arch, str) else None
    if not opening:
        return None
    start = opening[0]
    if not re.search(r'\sjs_class\s*=', start):
        return {'class': None, 'arch': equality_token(arch)}
    if (len(re.findall(r'\sjs_class\s*=', start)) == 1
            and re.search(re.escape(_LOST_FORM_ATTRIBUTE) + r'(?=\s|>)', start)):
        rest = start.replace(_LOST_FORM_ATTRIBUTE, '', 1) + arch[opening.end():]
        return {'class': LOST_FORM_CLASS, 'arch': equality_token(rest)}
    return None


def _safe_body(text, *, encoded=False, form=False, multipart=None, media_type='', parity=False, lost_view=False):
    if parity and multipart:
        message = BytesParser(policy=email_policy).parsebytes(f'Content-Type: {multipart}\r\n\r\n{text}'.encode())
        if message.is_multipart() and not message.defects:
            values = []
            for part in message.iter_parts():
                name = part.get_param('name', header='content-disposition')
                content = part.get_payload(decode=True)
                if part.get_content_disposition() != 'form-data' or name is None or part.defects or content is None:
                    break
                filename = part.get_filename()
                values.append([_parity_key(name), part.get_content_type(), equality_token(content),
                               equality_token(filename) if filename is not None else None])
            else:
                return {'kind': 'multipart', 'value': values}
        return {'observed': False, 'reason': 'DevTools did not return a complete multipart request'}
    if parity and media_type.startswith('image/'):
        return {'kind': 'binary', 'token': equality_token(base64.b64decode(text) if encoded else text.encode())}
    if encoded:
        data = base64.b64decode(text)
        if parity and media_type in ('text/html', 'application/xhtml+xml'):
            try:
                return _parity_html(data.decode())
            except UnicodeDecodeError:
                pass
        return {'kind': 'binary', **({'token': equality_token(data)} if parity else _digest(data))}
    if parity:
        if form:
            return {'kind': 'form', 'value': [[_parity_key(key), equality_token(value)]
                                              for key, value in parse_qsl(text, keep_blank_values=True)]}
        try:
            value = json.loads(text, object_pairs_hook=_unique_json_object)
            body = {'kind': 'json', 'value': _parity_json(value)}
            if lost_view and (proof := _lost_form_proof(value)) is not None:
                body['lost_form'] = proof
            return body
        except ValueError:
            if text.lstrip().startswith('<'):
                return _parity_html(text)
            return {'kind': 'text', 'token': equality_token(text)}
    if form:
        return {'kind': 'form', 'value': [list(_safe_field(key, value))
                for key, value in parse_qsl(text, keep_blank_values=True)]}
    try:
        return {'kind': 'json', 'value': _safe_json(json.loads(text))}
    except ValueError:
        if not text.lstrip().startswith('<'):
            return {'kind': 'text', **_safe_json(text)}
    return _safe_html(text)


def observe_parity_responses(path, application_type):
    """Record normalized response bodies for DevTools fallback."""
    application = application_type.__call__
    path = Path(path)
    sequence = itertools.count(1)

    def observed(app, environ, start_response):
        observation = None
        request_path = urlsplit(get_current_url(environ)).path
        watched_document = (request_path == '/web/login'
                            or re.fullmatch(r'/mail/attachment/render_text/\d+', request_path))
        watched_menu = (request_path == '/web/webclient/load_menus' and environ['REQUEST_METHOD'] == 'GET'
                        and get_host(environ) == get_host(environ | {'HTTP_HOST': None}))

        def start(value, fields, exc_info=None):
            nonlocal observation
            status = int(value.split()[0])
            if status in (301, 302, 303, 307, 308) or (status == 200 and (watched_document or watched_menu)):
                observation = next(sequence)
                fields = [*fields, ('X-CRM-Gate-Response', str(observation))]
            return start_response(value, fields, exc_info)

        response = application(app, environ, start)

        def stream():
            body = bytearray()
            try:
                for chunk in response:
                    if observation is not None and body is not None:
                        if len(body) + len(chunk) <= 65536:
                            body.extend(chunk)
                        else:
                            body = None
                    yield chunk
                if observation is not None and body is not None:
                    try:
                        normalized = _safe_body(body.decode('utf-8'), parity=True)
                    except UnicodeDecodeError:
                        normalized = {'kind': 'binary', 'token': equality_token(bytes(body))}
                    with path.open('a', encoding='utf-8') as log:
                        log.write(json.dumps([observation, normalized]) + '\n')
            finally:
                if close := getattr(response, 'close', None):
                    close()

        return stream() if observation is not None else response

    application_type.__call__ = observed


def observe_parity_bundles(path, bundle_type):
    """Record the ordered inputs that Odoo resolves for each compiled bundle version."""
    initialize = bundle_type.__init__
    get_version = bundle_type.get_version
    path = Path(path)
    seen = set()

    @cache
    def file_digest(filename):
        with open(filename, 'rb') as stream:
            return hashlib.file_digest(stream, 'sha256').hexdigest()

    def initialize_with_content_versions(bundle, name, files, *args, **kwargs):
        # Archives with identical bytes can give all their source files different mtimes.
        files = [asset | {'last_modified': file_digest(asset['filename'])} if asset.get('filename') else asset
                 for asset in files]
        initialize(bundle, name, files, *args, **kwargs)

    def observed(bundle, asset_type):
        version = get_version(bundle, asset_type)
        key = bundle.name, asset_type, version
        if asset_type not in ('js', 'css') or key in seen:
            return version
        assets = bundle.javascripts + bundle.templates if asset_type == 'js' else bundle.stylesheets + bundle.binaries
        sources = []
        for asset in assets:
            try:
                if asset._filename:
                    digest = file_digest(asset._filename)
                elif asset.inline:
                    digest = hashlib.sha256(asset.inline.encode()).hexdigest()
                else:
                    digest = None
            except (OSError, TypeError, ValueError):
                digest = None
            sources.append([asset.name, digest])
        with path.open('a', encoding='utf-8') as log:
            log.write(json.dumps([*key, sources]) + '\n')
        seen.add(key)
        return version

    bundle_type.__init__ = initialize_with_content_versions
    bundle_type.get_version = observed


def _safe_html(text):
    result = {'kind': 'html'}
    if shell := _SESSION_INFO.search(text):
        source = text[shell.end():].lstrip()
        try:
            data, end = json.JSONDecoder().raw_decode(source)
        except ValueError:
            return {'kind': 'html', 'observed': False}
        start = len(text) - len(source)
        result['session_shape'] = _safe_json(data)
        text = text[:start] + source[end:]
    fingerprints = []

    def field(match):
        fingerprints.append(_secret_digest(match[2]))
        return match[1] + '"[redacted]"'

    def secret(match):
        fingerprints.append(_secret_digest(match[0]))
        return '[redacted]'

    text = _HTML_CONFIG.sub(field, text)
    text = _CSRF_INPUT.sub(lambda match: _INPUT_VALUE.sub(field, match[0]), text)
    text = _SECRET_VALUE.sub(secret, text)
    return dict(result, template=_digest(text), value=fingerprints)


def _fixture_origin(url):
    parts = urlsplit(url)
    if (parts.scheme not in ('http', 'https') or parts.hostname not in ('127.0.0.1', 'localhost', '::1')
            or not parts.port or parts.username is not None or parts.password is not None):
        message = 'Use a loopback fixture URL with an explicit port.'
        raise ValueError(message)
    return f'{parts.scheme}://{parts.netloc}'


def _private_dir(path):
    info = path.stat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        message = 'Use a private directory owned by this run.'
        raise ValueError(message)


def _chrome_path(chrome):
    candidate = chrome or os.getenv('ODOO_BROWSER_BIN') or shutil.which('google-chrome')
    if not candidate:
        message = 'Set ODOO_BROWSER_BIN to the fixture Chrome executable.'
        raise FileNotFoundError(message)
    return str(Path(candidate).resolve())


_CHROME_IN_NAMESPACE = '''
import os
import socket
import subprocess
import sys

_, channel, ip, host, port, *chrome = sys.argv
with socket.socket(fileno=int(channel)) as control:
    if os.getpid() != 1 or os.readlink('/proc/self') != '1':
        sys.exit(1)
    subprocess.run([ip, 'link', 'set', 'lo', 'up'], check=True)
    subprocess.run([ip, 'link', 'add', 'crm-gate0', 'type', 'dummy'], check=True)
    subprocess.run([ip, 'link', 'set', 'crm-gate0', 'up'], check=True)
    family = socket.AF_INET6 if host == '::1' else socket.AF_INET
    with socket.socket(socket.AF_INET) as debugger, socket.socket(family) as fixture:
        fixture.bind((host, int(port)))
        fixture.listen()
        pidfd = os.pidfd_open(1)
        procfd = os.open('/proc', os.O_RDONLY | os.O_DIRECTORY)
        socket.send_fds(control, [b'+'], [pidfd, procfd, debugger.fileno(), fixture.fileno()])
    if control.recv(1) != b'+':
        sys.exit(1)

os.execv(chrome[0], chrome)
'''


def _namespace_fds(control):
    fds = array('i')
    message, ancillary, flags, _ = control.recvmsg(1, socket.CMSG_SPACE(4 * fds.itemsize), socket.MSG_CMSG_CLOEXEC)
    for level, kind, data in ancillary:
        if (level, kind) == (socket.SOL_SOCKET, socket.SCM_RIGHTS):
            fds.frombytes(data)
    with ExitStack() as cleanup:
        for fd in fds:
            cleanup.callback(os.close, fd)
        if message != b'+' or len(fds) != 4 or flags & socket.MSG_CTRUNC:
            message = 'Chrome could not set up its private PID and network namespaces.'
            raise ChromeStartupError(message)
        signal.pidfd_send_signal(fds[0], 0)
        cleanup.pop_all()
    return tuple(fds)


def _poll(poller, deadline):
    remaining = deadline - time.monotonic()
    return poller.poll(math.ceil(remaining * 1000)) if remaining > 0 else []


async def _relay_bytes(reader, writer):
    while chunk := await reader.read(65536):
        writer.write(chunk)
        await writer.drain()
    writer.write_eof()


async def _relay_fixture(reader, writer, *, host, port):
    upstream = None
    try:
        remote, upstream = await asyncio.open_connection(host, port)
        async with asyncio.TaskGroup() as pair:
            pair.create_task(_relay_bytes(reader, upstream))
            pair.create_task(_relay_bytes(remote, writer))
    except* (OSError, asyncio.CancelledError):
        _reset(writer)
        if upstream is not None:
            _reset(upstream)
    finally:
        writer.close()
        if upstream is not None:
            upstream.close()
        with suppress(OSError):
            await writer.wait_closed()
        if upstream is not None:
            with suppress(OSError):
                await upstream.wait_closed()


@contextmanager
def _fixture_relay(listener, host, port):
    ready = Future()
    stopped = asyncio.Event()

    async def serve():
        active = {}

        def accept(reader, writer):
            if stopped.is_set():
                _reset(writer)
                return
            task = asyncio.create_task(_relay_fixture(reader, writer, host=host, port=port))
            active[task] = writer
            task.add_done_callback(active.pop)

        server = await asyncio.start_server(accept, sock=listener)
        try:
            ready.set_result(asyncio.get_running_loop())
            await stopped.wait()
        finally:
            server.close()
            for task, writer in active.items():
                _reset(writer)
                task.cancel()
            await asyncio.gather(*active, return_exceptions=True)
            await server.wait_closed()

    def run():
        try:
            asyncio.run(serve())
        except BaseException as error:
            if not ready.done():
                ready.set_exception(error)
            raise

    with ThreadPoolExecutor(max_workers=1, thread_name_prefix='chrome-fixture') as worker:
        serving = worker.submit(run)
        loop = ready.result()
        try:
            yield
        finally:
            with suppress(RuntimeError):
                loop.call_soon_threadsafe(stopped.set)
            serving.result()


class ChromeSession:
    """Keep the fixture profile across launches. Browser evidence does not prove database commits."""

    def __init__(self, origin, run_dir, *, profile=None, chrome=None, viewport=None, timeout=30, full_raster=False):
        self.origin = _fixture_origin(origin)
        self.run_dir = Path(run_dir).resolve(strict=True)
        _private_dir(self.run_dir)
        if self.run_dir.is_relative_to(Path(__file__).resolve().parents[4]):
            message = 'Keep the browser fixture outside the checkout.'
            raise ValueError(message)
        self.profile = self.run_dir / ('chrome' if profile is None else profile)
        if self.profile.parent.resolve() != self.run_dir or self.profile.is_symlink():
            message = 'Keep the browser profile directly inside the run directory.'
            raise ValueError(message)
        self.chrome = _chrome_path(chrome)
        self.viewport = viewport or Viewport()
        self.timeout = timeout
        self.full_raster = full_raster
        self.process = self._socket = self._profile_lock = None
        self._network_resources = None
        self._namespace = None
        self._namespace_lock = Lock()
        self._generation = 0
        self._network = []
        self._pwa = {}
        self._storage_events = []
        self._errors = []
        self._dialogs = []
        self._target_viewport = {}
        self._input_results = {}
        self._held_touches = {}
        self.parity_capture = False
        self.response_body_filter = None
        self._parity_probe = ''
        self.parity_events = []
        self._trace_complete = False
        self._compiles = []
        self._versions = {}
        self._invocations = []
        self.page = None

    def __enter__(self):
        return self.start()

    def __exit__(self, _exc_type, error, _traceback):
        self._stop_preserving(error, force=False)

    def _stop_preserving(self, original, *, force):
        try:
            self._stop(force=force, release=True)
        except BaseException as error:
            if original is None:
                raise
            original.add_note(f'Chrome cleanup also failed ({type(error).__name__}).')

    def _lock_profile(self):
        self.profile.mkdir(mode=0o700, exist_ok=True)
        _private_dir(self.profile)
        marker = self.profile / '.crm-gate-profile'
        if not marker.exists() and next(self.profile.iterdir(), None) is not None:
            message = 'Chrome needs an empty profile or one created by this fixture.'
            raise ValueError(message)
        fd = os.open(marker, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            message = 'This browser profile is already in use.'
            raise ChromeStartupError(message) from None
        self._profile_lock = fd

    def start(self):
        if self.process is not None:
            message = 'Chrome is already running.'
            raise RuntimeError(message)
        if self._profile_lock is None:
            self._lock_profile()
        try:
            self._start()
        except BaseException as error:
            self._stop_preserving(error, force=True)
            raise
        return self

    def _record_invocation(self, args):
        generation = self._generation + 1
        record = {'argv': [_SECRET_VALUE.sub('[redacted]', arg) for arg in args],
                  'generation': generation, 'cwd': _SECRET_VALUE.sub('[redacted]', str(self.profile))}
        fd = _private_file(self.run_dir / 'chrome-invocations.jsonl', os.O_CREAT | os.O_APPEND | os.O_WRONLY)
        with os.fdopen(fd, 'a', encoding='utf-8') as stream:
            stream.write(json.dumps(record, sort_keys=True) + '\n')
        self._generation = generation
        self._invocations.append(record)

    def _start(self):
        self._websocket = import_module('websocket')
        self._versions['websocket-client'] = version('websocket-client')
        port_file = self.profile / 'DevToolsActivePort'
        port_file.unlink(missing_ok=True)
        args = [self.chrome, '--headless', '--no-sandbox', '--disable-dev-shm-usage',
                '--disable-background-networking', '--disable-extensions', '--disable-sync',
                '--disable-breakpad', '--no-crash-upload', '--no-default-browser-check',
                '--no-first-run', '--no-proxy-server', '--password-store=basic',
                '--enable-devtools-pwa-handler', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
                f'--user-data-dir={self.profile}',
                f'--window-size={self.viewport.width},{self.viewport.height}']
        if self.full_raster:
            args.append('--disable-partial-raster')
        args.append('about:blank')
        env = {key: os.environ[key] for key in ('LANG', 'LC_ALL', 'PATH', 'TZ') if key in os.environ}
        temp_dir = self.profile / 'tmp'
        temp_dir.mkdir(mode=0o700, exist_ok=True)
        _private_dir(temp_dir)
        env.update(HOME=str(self.profile), XDG_CONFIG_HOME=str(self.profile),
                   TMPDIR=temp_dir.name, DBUS_SESSION_BUS_ADDRESS='/dev/null')
        self._launch(args, env, port_file)
        self._ids = itertools.count(1)
        self._pending, self._targets, self._sessions, self._requests = {}, {}, {}, {}
        self._migration_boundaries = {}
        self._loaders, self._loading = {}, {}
        self._script_ids = {}
        self._page_frames, self._page_contexts = {}, defaultdict(dict)
        self._font_keys, self._font_bodies = {}, defaultdict(set)
        self._capture_failures = defaultdict(set)
        try:
            self._versions.update(self._call('Browser.getVersion'))
        except (DevToolsError, OSError, ValueError, self._websocket.WebSocketException) as error:
            message = 'Chrome did not answer on its private DevTools WebSocket.'
            raise ChromeStartupError(message) from error
        self._call('Target.setAutoAttach', self._auto_attach())
        targets = self._call('Target.getTargets')['targetInfos']
        page = next((t['targetId'] for t in targets if t['type'] == 'page' and t['url'] == 'about:blank'), None)
        self.page = self._page_ready(page) if page else self.new_tab()

    def _launch(self, args, env, port_file):
        unshare = shutil.which('unshare')
        ip = shutil.which('ip', path=os.environ.get('PATH', os.defpath) + ':/usr/sbin:/sbin')
        if unshare is None or ip is None or not hasattr(signal, 'pidfd_send_signal'):
            message = 'Chrome needs unshare, ip from iproute2, and Linux pidfd support.'
            raise ChromeStartupError(message)
        origin = urlsplit(self.origin)
        host = '127.0.0.1' if origin.hostname == 'localhost' else origin.hostname
        try:
            control, child = socket.socketpair()
            with control, child, ExitStack() as network:
                command = [unshare, '--user', '--map-current-user', '--pid', '--net', '--fork', '--kill-child=KILL',
                           '--mount-proc', '--', sys.executable, '-I', '-S', '-c', _CHROME_IN_NAMESPACE,
                           str(child.fileno()), ip, host, str(origin.port), *args]
                self._record_invocation(command)
                self.process = subprocess.Popen(
                    command, cwd=self.profile, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL, start_new_session=True, pass_fds=(child.fileno(),),
                )
                child.close()
                control.settimeout(self.timeout)
                pidfd, procfd, debugfd, fixturefd = _namespace_fds(control)
                with self._namespace_lock:
                    self._namespace = pidfd, procfd
                debugger = network.enter_context(socket.socket(fileno=debugfd))
                fixture = network.enter_context(socket.socket(fileno=fixturefd))
                network.enter_context(_fixture_relay(fixture, host, origin.port))
                control.sendall(b'+')
                port, endpoint = self._debug_endpoint(port_file)
                # A transferred socket keeps the network namespace where it was created.
                debugger.settimeout(self.timeout)
                debugger.connect(('127.0.0.1', port))
                self._socket = self._websocket.create_connection(
                    f'ws://127.0.0.1:{port}{endpoint}', socket=debugger, timeout=self.timeout, suppress_origin=True,
                )
                self._network_resources = network.pop_all()
        except (OSError, self._websocket.WebSocketException) as error:
            message = 'Could not connect to Chrome in its private PID and network namespaces.'
            raise ChromeStartupError(message) from error

    def _debug_endpoint(self, port_file):
        until = time.monotonic() + self.timeout
        while time.monotonic() < until and self.process.poll() is None:
            with suppress(FileNotFoundError):
                parts = port_file.read_text(encoding='ascii').splitlines()
                if (len(parts) == 2 and re.fullmatch(r'[0-9]{1,5}', parts[0]) and 0 < int(parts[0]) <= 65535
                        and re.fullmatch(r'/devtools/browser/[\w-]+', parts[1])):
                    return int(parts[0]), parts[1]
            time.sleep(0.05)
        message = 'Chrome did not open its private DevTools socket.'
        raise ChromeStartupError(message)

    @staticmethod
    def _auto_attach(types=_TARGET_TYPES):
        return {'autoAttach': True, 'waitForDebuggerOnStart': True, 'flatten': True,
                'filter': [{'type': kind} for kind in types] + [{'exclude': True}]}

    def _send(self, method, params, session, callback):
        ident = next(self._ids)
        message = {'id': ident, 'method': method, 'params': params}
        if session:
            message['sessionId'] = session
        self._socket.settimeout(self.timeout)
        self._socket.send(json.dumps(message))
        self._pending[ident] = (session, callback)

    def _call(self, method, params=None, session=None, *, deadline=None):
        replies = []
        self._send(method, params or {}, session, replies.append)
        self._until(lambda: bool(replies), method, deadline=deadline)
        reply = replies[0]
        if error := reply.get('error'):
            transition = (method == 'Runtime.evaluate' and session in self._sessions
                          and error['code'] == -32000 and error['message'] in _CONTEXT_TRANSITIONS)
            raise DevToolsError(method, error['code'], context_transition=transition)
        return reply.get('result', {})

    def _receive(self, timeout):
        self._socket.settimeout(timeout)
        try:
            raw = self._socket.recv()
        except self._websocket.WebSocketTimeoutException:
            return False
        if not raw:
            message = 'Chrome closed its DevTools WebSocket.'
            raise ConnectionError(message)
        self._dispatch(json.loads(raw))
        return True

    def _until(self, predicate, label, *, deadline=None):
        command_deadline = time.monotonic() + self.timeout
        deadline = command_deadline if deadline is None else min(deadline, command_deadline)
        while not predicate():
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not self._receive(remaining):
                raise TimeoutError(f'Chrome did not finish {label}.')

    def _dispatch(self, message):
        session = message.get('sessionId')
        if 'id' in message:
            expected, callback = self._pending.pop(message['id'])
            # Chrome may omit the session ID in errors for detached targets.
            if session != expected and not ('error' in message and 'sessionId' not in message):
                message = 'Chrome replied from the wrong target.'
                raise RuntimeError(message)
            callback(message)
            return
        method, params = message['method'], message.get('params', {})
        if method == 'Target.attachedToTarget':
            self._attach(params)
        elif method == 'Target.detachedFromTarget':
            detached = params['sessionId']
            self._page_frames.pop(detached, None)
            self._page_contexts.pop(detached, None)
            target = self._sessions.pop(detached, None)
            if target and self._targets[target]['session'] == detached:
                self._targets[target]['attached'] = False
        elif method == 'Page.frameNavigated' and not params['frame'].get('parentId'):
            loader = params['frame']['loaderId']
            self._loaders[session] = loader
            if session in self._loading and self._loading[session] in (None, loader):
                del self._loading[session]
            if session in self._page_frames:
                self._set_page_frame(session, params['frame'])
        elif method == 'Debugger.scriptParsed' and session in self._script_ids:
            frame, ids = self._script_ids[session]
            context = params.get('executionContextAuxData', {})
            if context.get('isDefault') and context.get('frameId') == frame and params['scriptId'] in ids:
                ids[params['scriptId']] = (params['url'], params.get('length'))
        elif method == 'Tracing.tracingComplete':
            self._trace_result = params
            self._trace_complete = not params.get('dataLossOccurred', False)
        elif method.startswith('Network.') and session in self._sessions:
            self._network_event(session, method, params)
        elif method in ('Storage.indexedDBListUpdated', 'Storage.indexedDBContentUpdated',
                         'Storage.cacheStorageListUpdated', 'Storage.cacheStorageContentUpdated'):
            self._storage_event(session, method, params)
        elif method == 'Page.javascriptDialogOpening' and session in self._sessions:
            self._dialogs.append({'target': self._sessions[session], 'type': params['type']})
        elif method == 'Runtime.exceptionThrown' and session in self._sessions:
            self._errors.append({'target': self._sessions[session], 'timestamp': params['timestamp']})
        elif method == 'Runtime.bindingCalled' and params['name'] == _INPUT_BINDING:
            token, result = json.loads(params['payload'])
            if token in self._input_results and self._input_results[token][0] == session:
                self._input_results[token][1].append(result)
        elif method == 'Runtime.bindingCalled' and params['name'] == '__crmGateEvent' and session in self._sessions:
            event = json.loads(params['payload'])
            target = self._targets[self._sessions[session]]
            event.update(target_id=target['id'], target_type=target['kind'], target_url=target['url'])
            if target['kind'] == 'page':
                frame = self._page_frames.get(session, {})
                document = self._page_contexts[session].get(params['executionContextId'])
                event.update(target_url=frame.get('url', target['url']),
                             page_document=document if document == frame.get('document') else None)
            if 'urls' in event:
                event['urls'] = [_safe_url(url, self.origin, parity=True) for url in event['urls']]
            for key in ('operation', 'epoch', 'request', 'historyEpoch', 'historyScope', 'historyWindow'):
                if key in event:
                    value = event.pop(key)
                    if isinstance(value, str):
                        event[key] = equality_token(value)
            if reference := _crm_disk_reference(event.pop('rpcReference', None), event.get('store')):
                event['rpcReference'] = reference
            if event.get('scope') not in (None, '/odoo', '/scoped_app/crm'):
                event['scope'] = None
            self.parity_events.append(event)
        elif method == 'Tracing.dataCollected':
            for item in params['value']:
                data = item.get('args', {}).get('data', {})
                if item['name'] == 'v8.compile' and item.get('ph') == 'X' and data.get('url'):
                    self._compiles.append((_safe_url(data['url'], self.origin, parity=True), item['dur'] / 1000))
        elif method in ('Runtime.bindingCalled', 'Debugger.paused', 'Debugger.resumed'):
            self._migration_event(session, method, params)
        elif session in self._page_frames:
            self._page_event(session, method, params)

    def _set_page_frame(self, session, frame):
        self._page_frames[session] = {'id': frame['id'], 'document': frame['loaderId'],
                                      'url': _safe_url(frame['url'], self.origin)}

    def _page_event(self, session, method, params):
        frame = self._page_frames[session]
        contexts = self._page_contexts[session]
        if method == 'Page.navigatedWithinDocument' and params['frameId'] == frame['id']:
            frame['url'] = _safe_url(params['url'], self.origin)
        elif method == 'Runtime.executionContextCreated':
            context = params['context']
            details = context.get('auxData', {})
            if (details.get('isDefault') and details.get('frameId') == frame['id']
                    and context['origin'] == self.origin and 'path' in frame['url']):
                contexts[context['id']] = frame['document']
        elif method == 'Runtime.executionContextDestroyed':
            contexts.pop(params['executionContextId'], None)
        elif method == 'Runtime.executionContextsCleared':
            contexts.clear()

    def _attach(self, params):
        info, session = params['targetInfo'], params['sessionId']
        target, kind = info['targetId'], info['type']
        self._sessions[session] = target
        self._targets[target] = {'id': target, 'session': session, 'kind': kind, 'attached': True,
                                 'url': _safe_url(info['url'], self.origin), 'network_enabled': False}
        if kind in ('worker', 'shared_worker'):
            self._targets[target]['script_url'] = _safe_url(info['url'], self.origin, parity=self.parity_capture)

        def configure(method, arguments=None):
            def finished(reply):
                if 'error' in reply:
                    self._capture_failures[target].add(method)
                elif method == 'Network.enable':
                    self._targets[target]['network_enabled'] = True
            self._send(method, arguments or {}, session, finished)

        configure('Network.enable', _NETWORK_BUFFERS)
        configure('Runtime.enable')
        if self._parity_probe and kind == 'service_worker' and self._targets[target]['url'].get('path') == '/web/service-worker.js':
            configure('Runtime.addBinding', {'name': '__crmGateEvent'})
            configure('Runtime.evaluate', {'expression': self._parity_probe})
        if kind == 'page':
            configure('Target.setAutoAttach', self._auto_attach(('worker', 'shared_worker')))
        if params['waitingForDebugger']:
            configure('Runtime.runIfWaitingForDebugger')

    def _storage_event(self, session, method, params):
        if params.get('origin') == self.origin:
            fields = ('databaseName', 'objectStoreName', 'cacheName')
            self._storage_events.append({
                'generation': self._generation, 'target': self._sessions.get(session),
                'type': method, 'observed_at': time.monotonic(),
                **{name: params[name] for name in fields if name in params},
            })

    def track_storage(self, *, target=None):
        """Subscribe to storage change notifications, not transaction commits."""
        tracking = {}
        for domain in ('IndexedDB', 'CacheStorage'):
            try:
                self._page_call(f'Storage.track{domain}ForOrigin', {'origin': self.origin}, target)
            except DevToolsError as error:
                tracking[domain] = {'available': False, 'error_code': error.code}
            else:
                tracking[domain] = {'available': True}
        return tracking

    def arm_storage_boundary(self, boundary, *, target=None, blocker=None, retirement_keys=None):
        """Pause at a native IndexedDB request on an owned tab."""
        target = target or self.page
        retirement = boundary == 'create_retirement'
        if (not (retirement or boundary in _MIGRATION_BOUNDARIES)
                or retirement != (retirement_keys is not None)
                or (retirement and not _retirement_keys(retirement_keys))
                or (boundary == 'legacy_deletion') != (blocker is not None)
                or target == blocker or self._session(target) in self._migration_boundaries):
            message = 'Choose one storage boundary per tab, with its retirement keys or deletion blocker if needed.'
            raise ValueError(message)
        if blocker is not None:
            opened = self._storage_probe('''
                const db = await openExisting('offline');
                if (!db) return false;
                window.__crmGateLegacyBlocker = db;
                return true;
            ''', target=blocker)
            if not opened:
                message = 'The same-origin blocker could not open the existing legacy database.'
                raise LookupError(message)
        self._page_call('Runtime.addBinding', {'name': _MIGRATION_BINDING}, target)
        self._page_call('Debugger.enable', target=target)
        session = self._session(target)
        self._migration_boundaries[session] = {'expected': boundary}
        if retirement:
            self._migration_boundaries[session]['dependents'] = len(retirement_keys['dependents'])
            source = f'(({_RETIREMENT_SCRIPT})({json.dumps(retirement_keys)}, {json.dumps(_RETIREMENT_EVENT)}))'
            if self.evaluate(source, target=target) is not True:
                del self._migration_boundaries[session]
                message = 'The owned tab could not observe its strict create retirement.'
                raise LookupError(message)
        else:
            self._page_call('Page.addScriptToEvaluateOnNewDocument', {'source': (
                f'(({_MIGRATION_SCRIPT})({json.dumps(self.origin)}, {json.dumps(boundary)}, {JOURNAL_VERSION}))'
            )}, target)

    def _migration_event(self, session, method, params):
        armed = self._migration_boundaries.get(session)
        if not armed:
            return
        boundary = armed['expected']
        retirement = boundary == 'create_retirement'
        if method == 'Runtime.bindingCalled' and params['name'] == _MIGRATION_BINDING:
            payload = json.loads(params['payload'])
            if retirement:
                if (isinstance(payload, dict) and _RETIREMENT_EVENT.items() <= payload.items()
                        and payload.get('dependents_rewritten') == armed['dependents']):
                    armed['event'] = dict(payload, boundary=boundary)
                return
            old, new = payload
            if boundary == 'journal_creation' and old == 0 and new == JOURNAL_VERSION:
                armed['event'] = {'database': 'offline_queue', 'event': 'upgradeneeded', 'transaction': 'versionchange'}
            elif boundary == 'legacy_deletion' and type(old) is int and old > 0 and new is None:
                armed['event'] = {'database': 'offline', 'event': 'blocked', 'transaction': None}
            else:
                return
            armed['event'].update(boundary=boundary, old_version=old, new_version=new)
        elif method == 'Debugger.paused' and params['callFrames']:
            callback = 'crmGatePauseOnRetirement' if retirement else 'crmGatePauseOnMigration'
            if params['callFrames'][0]['functionName'] == callback and (event := armed.pop('event', None)):
                armed['paused'] = dict(event, generation=self._generation, target=self._sessions[session],
                                       observed_at=time.monotonic())
        elif method == 'Debugger.resumed':
            armed.pop('paused', None)

    def wait_storage_boundary(self, *, target=None, timeout=None):
        """Return boundary evidence only while the browser is paused and can be killed."""
        armed = self._migration_boundaries[self._session(target)]
        deadline = None if timeout is None else time.monotonic() + timeout
        self._until(lambda: 'paused' in armed, armed['expected'], deadline=deadline)
        return dict(armed['paused'])

    def storage_events(self, *, since=0):
        if self._socket:
            self._call('Browser.getVersion')
        return [dict(row) for row in self._storage_events[since:]]

    def _network_event(self, session, method, params):
        target = self._sessions[session]
        request = (session, params.get('requestId'))
        if method == 'Network.requestWillBeSent':
            self._font_keys.pop(request, None)
            if previous := self._requests.get(request):
                response = params['redirectResponse']
                self._response(previous, response)
                previous.update(state='redirect', ended=params['timestamp'])
                if self.parity_capture:
                    if location := next((value for key, value in response.get('headers', {}).items()
                                         if key.lower() == 'location'), None):
                        previous['location'] = _safe_url(urljoin(response['url'], location), self.origin, parity=True)
                    self._redirect_body(previous, response)
                else:
                    previous['body'] = {'observed': False, 'reason': 'redirect'}
            data = params['request']
            url = _safe_url(data['url'], self.origin, parity=self.parity_capture)
            row = dict(generation=self._generation, target=target, target_type=self._targets[target]['kind'],
                       request_id=request[1], method=data['method'], url=url, started=params['timestamp'],
                       resource_type=params.get('type'), state='started')
            if self.parity_capture:
                row['wall_time_ms'] = params['wallTime'] * 1000
                row['target_url'] = self._targets[target]['url']
                if row['target_type'] == 'page':
                    frame = self._page_frames.get(session, {})
                    row['target_url'] = _safe_url(params['documentURL'], self.origin)
                    row['page_document'] = (params['loaderId'] if frame and params.get('frameId') == frame['id']
                                            and 'path' in row['target_url'] else None)
            self._network.append(row)
            self._requests[request] = row
            if 'other_origin' not in url and data.get('hasPostData'):
                mime = next((v for k, v in data.get('headers', {}).items() if k.lower() == 'content-type'), '')
                media_type = mime.split(';')[0].lower()
                post_options = {'form': media_type == 'application/x-www-form-urlencoded',
                                'multipart': mime if media_type == 'multipart/form-data' else None}
                if 'postData' in data:
                    row['post'] = _safe_body(data['postData'], parity=self.parity_capture, **post_options)
                else:
                    self._network_body('Network.getRequestPostData', request, row, 'post', 'postData', **post_options)
        else:
            row = self._requests.get(request)
            if row is None and method in ('Network.responseReceived', 'Network.loadingFailed'):
                row = self._worker_script_request(request, target, params.get('response'))
            if row is None:
                return
            if method == 'Network.requestServedFromCache':
                row['from_memory'] = True
            elif method == 'Network.responseReceived':
                response = params['response']
                self._response(row, response)
                if self.parity_capture and (key := self._font_key(row, response)) is not None:
                    self._font_keys[request] = key
            elif method == 'Network.loadingFinished':
                row.update(state='finished', ended=params['timestamp'], encoded_bytes=params['encodedDataLength'])
                if (not {'other_origin', 'inline'}.intersection(row['url'])
                        and row.get('status') not in (204, 205, 304) and row['method'] != 'HEAD'
                        and (self.response_body_filter is None or self.response_body_filter(row))):
                    self._network_body('Network.getResponseBody', request, row, 'body', 'body')
            elif method == 'Network.loadingFailed':
                self._font_keys.pop(request, None)
                row.update(state='failed', ended=params['timestamp'], canceled=params.get('canceled', False))
                error = params.get('errorText', '')
                if re.fullmatch(r'net::ERR_[A-Z_0-9]+', error):
                    row['network_error'] = error

    def _worker_script_request(self, request, target, response):
        worker = self._targets[target]
        url = worker.get('script_url')
        if request[1] != target or url is None:
            return None
        if response and _safe_url(response['url'], self.origin, parity=self.parity_capture) != url:
            return None
        # Chrome starts a worker's main script on the creator and finishes it on the worker.
        creators = [row for (session, ident), row in self._requests.items()
                    if session != request[0] and ident == target and row['target_type'] == 'page'
                    and row['state'] == 'started' and row['url'] == url]
        if len(creators) != 1:
            return None
        self._requests[request] = creators[0]
        return creators[0]

    @staticmethod
    def _font_key(row, response):
        path = row['url'].get('path')
        if (row['resource_type'] != 'Font' or not isinstance(path, str) or not _IMMUTABLE_FONT.fullmatch(path)
                or row['method'] != 'GET' or row['status'] != 200 or not response.get('responseTime')
                or 'immutable' not in row['headers'].get('cache-control', '').lower().replace(' ', '').split(',')):
            return None
        etag = next((value for key, value in response['headers'].items() if key.lower() == 'etag'), '')
        return (row['target'], json.dumps(row['url'], sort_keys=True), response['responseTime'], etag,
                row['from_worker'], response.get('serviceWorkerResponseSource'), response.get('cacheStorageCacheName'),
                tuple(sorted(row['headers'].items())))

    @staticmethod
    def _response(row, response):
        headers = {key.lower(): value for key, value in response.get('headers', {}).items()}
        row.update(status=response['status'], from_worker=response.get('fromServiceWorker', False),
                   from_disk=response.get('fromDiskCache', False),
                   headers={key: headers[key] for key in _SAFE_HEADERS if key in headers})
        if re.fullmatch(r'[1-9]\d*', observation := headers.get('x-crm-gate-response', '')):
            row['response_observation'] = int(observation)

    @staticmethod
    def _redirect_body(row, response):
        body = row.get('body', {})
        if body.get('kind') and body.get('observed') is not False:
            return
        headers = {key.lower(): value for key, value in response.get('headers', {}).items()}
        empty = (row['method'] == 'HEAD' or row['status'] == 304
                 or (headers.get('content-length') == '0' and 'transfer-encoding' not in headers))
        if empty:
            row['body'] = _safe_body('', parity=True)
        else:
            row['body'] = {'observed': False, 'reason': 'DevTools does not expose the followed redirect body'}

    def _network_body(self, method, request, row, field, prop, **options):
        row[field] = {'observed': False, 'reason': 'awaiting DevTools'}

        font = self._font_keys.pop(request, None) if field == 'body' else None

        def finish(reply):
            if field == 'body' and row['state'] == 'redirect':
                return
            if 'error' in reply:
                tokens = self._font_bodies.get(font, ())
                if row.get('from_memory') and row['encoded_bytes'] == 0 and len(tokens) == 1:
                    row[field] = {'kind': 'binary', 'token': next(iter(tokens))}
                    row['body_source'] = 'same immutable memory-cache response'
                else:
                    row[field] = {'observed': False, 'reason': 'DevTools did not return the body'}
            else:
                result = reply['result']
                media_type = row.get('headers', {}).get('content-type', '').split(';')[0].lower() if field == 'body' else ''
                row[field] = _safe_body(result[prop], encoded=result.get('base64Encoded', False),
                                        media_type=media_type, parity=self.parity_capture,
                                        lost_view=field == 'body' and row['url'].get('path') == LOST_VIEW_ROUTE, **options)
                if font is not None and row[field]['kind'] == 'binary':
                    self._font_bodies[font].add(row[field]['token'])
        self._send(method, {'requestId': request[1]}, request[0], finish)

    def observed_bundle_inputs(self, rows):
        path = self.run_dir / 'bundle-inputs.jsonl'
        if not path.is_file():
            return
        inputs = defaultdict(dict)
        for line in path.read_text(encoding='utf-8').splitlines():
            name, asset_type, version, sources = json.loads(line)
            inputs[version, asset_type][name] = sources
        for row in rows:
            route = row['url'].get('path')
            if not isinstance(route, str) or not COMPILED_BUNDLE.fullmatch(route):
                continue
            _, _, _, version, filename = route.split('/')
            asset_type = filename.rsplit('.', 1)[1]
            names = inputs[version, asset_type]
            name = filename.removesuffix(f'.min.{asset_type}').removesuffix('.autoprefixed').removesuffix('.rtl')
            if name in names:
                row['asset_sources'] = names[name]

    def observed_response_bodies(self, rows, completed_requests):
        path = self.run_dir / 'http-responses.jsonl'
        if not path.is_file():
            return
        bodies = {}
        with path.open(encoding='utf-8') as log:
            for line in log:
                if line.endswith('\n'):
                    observation, body = json.loads(line)
                    bodies[observation] = body
        for row in rows:
            if (body := bodies.get(row.get('response_observation'))) is not None:
                row['body'] = body
                row['body_source'] = 'observed HTTP response'
                if row['state'] == 'started' and row['request_id'] in completed_requests:
                    row['state'] = 'finished'

    def network_records(self, *, target_type=None, since=0):
        """Return sanitized transport observations, not server outcomes."""
        if self._socket:
            self._call('Browser.getVersion')
        return json.loads(json.dumps([
            record for record in self._network[since:]
            if target_type is None or target_type == record['target_type']
        ]))

    def _session(self, target):
        return self._targets[target or self.page]['session']

    def _page_call(self, method, params=None, target=None):
        return self._call(method, params, self._session(target))

    def _page_ready(self, target):
        self._until(lambda: target in self._targets, 'attaching the page')
        self._page_call('Page.enable', target=target)
        self._page_call('Performance.enable', target=target)
        self._page_call('Runtime.addBinding', {'name': _INPUT_BINDING}, target)
        self._page_call('Page.addScriptToEvaluateOnNewDocument', {
            'runImmediately': True, 'source': _INPUT_GUARD,
        }, target)
        self._page_call('Page.addScriptToEvaluateOnNewDocument', {
            'runImmediately': True,
            'source': '''(() => {
                if (window !== window.top || typeof PerformanceObserver === 'undefined' ||
                    !PerformanceObserver.supportedEntryTypes.includes('longtask')) return;
                const tasks = [];
                const collect = entries => {
                    for (const {startTime, duration} of entries) tasks.push({startTime, duration});
                };
                let complete = true;
                const observer = new PerformanceObserver((list, _observer, options) => {
                    complete &&= !options?.droppedEntriesCount;
                    collect(list.getEntries());
                });
                observer.observe({type: 'longtask', buffered: true});
                window.__crmGateLongTasks = includePartial => {
                    collect(observer.takeRecords());
                    return includePartial ? {complete, tasks} : complete ? tasks : null;
                };
            })()''',
        }, target)
        self.configure_viewport(self.viewport, target=target)
        return target

    def install_parity_probe(self, script):
        self.parity_capture = True
        self._parity_probe = script
        frame = self._page_call('Page.getFrameTree')['frameTree']['frame']
        self._set_page_frame(self._session(None), frame)
        self._page_call('Network.enable', _NETWORK_BUFFERS | {'enableDurableMessages': True})
        self._page_call('Runtime.addBinding', {'name': '__crmGateEvent'})
        self._page_call('Page.addScriptToEvaluateOnNewDocument', {'source': script})

    def trace_bundle_boot(self):
        self._trace_complete = None
        self._compiles.clear()
        self._call('Tracing.start', {'traceConfig': {'includedCategories': ['devtools.timeline', 'v8']}})

    def bundle_compile_events(self):
        self._call('Tracing.end')
        self._until(lambda: self._trace_complete is not None, 'collecting bundle compile events')
        return list(self._compiles) if self._trace_complete else []

    def new_tab(self, *, context=None):
        args = {'url': 'about:blank'}
        if context:
            args['browserContextId'] = context
        return self._page_ready(self._call('Target.createTarget', args)['targetId'])

    def new_context(self):
        return self._call('Target.createBrowserContext', {'disposeOnDetach': True})['browserContextId']

    def close_context(self, context):
        self._call('Target.disposeBrowserContext', {'browserContextId': context})

    def close_tab(self, target):
        self._call('Target.closeTarget', {'targetId': target})

    def targets(self):
        self._call('Target.getTargets')
        return [{**row, 'capture_failures': sorted(self._capture_failures[row['id']])}
                for row in self._targets.values()]

    def configure_viewport(self, viewport, *, target=None):
        self._page_call('Emulation.setDeviceMetricsOverride', {
            'width': viewport.width, 'height': viewport.height, 'deviceScaleFactor': viewport.scale,
            'mobile': viewport.touch,
        }, target)
        self._page_call('Emulation.setTouchEmulationEnabled', {'enabled': viewport.touch}, target)
        self._page_call('Emulation.setCPUThrottlingRate', {'rate': viewport.cpu_rate}, target)
        self._page_call('Emulation.setEmulatedMedia', {
            'features': [{'name': 'prefers-color-scheme', 'value': 'dark' if viewport.dark else 'light'}],
        }, target)
        if target is None or target == self.page:
            self.viewport = viewport
        self._target_viewport[target or self.page] = asdict(viewport)

    def _fixture_url(self, path):
        url = urljoin(self.origin, path)
        if _fixture_origin(url) != self.origin:

            message = 'The URL must belong to this fixture.'
            raise ValueError(message)
        return url

    def navigate(self, path, *, target=None):
        session = self._session(target)
        result = self._call('Page.navigate', {'url': self._fixture_url(path)}, session)
        self._loading.pop(session, None)
        error = result.get('errorText')
        if error:
            return {'loaded': False, 'error': error if re.fullmatch(r'net::ERR_[A-Z_0-9]+', error) else 'navigation failed'}
        if (loader := result.get('loaderId')) and self._loaders.get(session) != loader:
            self._loading[session] = loader
        return {'loaded': None, 'loader_id': loader, 'frame_id': result['frameId']}

    def reload(self, *, target=None):
        session = self._session(target)
        self._loading[session] = None
        try:
            self._call('Page.reload', session=session)
        except BaseException:
            self._loading.pop(session, None)
            raise

    def evaluate(self, expression, *, target=None):
        """The probe result is private and is not redacted for publication."""
        return self._evaluate(expression, self._session(target))

    def _evaluate(self, expression, session, *, deadline=None):
        result = self._call('Runtime.evaluate', {
            'expression': f'(async () => {{ if (location.origin !== {json.dumps(self.origin)}) '
                          f'throw new Error("Wrong origin"); return ({expression}); }})()',
            'awaitPromise': True, 'returnByValue': True,
        }, session, deadline=deadline)
        if 'exceptionDetails' in result:
            method, code = 'Runtime.evaluate', 'JavaScript exception or wrong origin'
            raise DevToolsError(method, code)
        return result['result'].get('value')

    def wait_for(self, expression, *, target=None, timeout=None):
        deadline = time.monotonic() + (self.timeout if timeout is None else timeout)
        session = self._session(target)
        self._until(lambda: session not in self._loading, 'committing the fixture document', deadline=deadline)
        while time.monotonic() < deadline:
            try:
                if value := self._evaluate(expression, session, deadline=deadline):
                    return value
            except DevToolsError as error:
                if not error.context_transition:
                    raise
            time.sleep(min(0.05, max(0, deadline - time.monotonic())))
        message = 'The fixture condition did not become true.'
        raise TimeoutError(message)

    def element_center(self, selector, *, target=None):
        result = self.evaluate(f'''(() => {{
            const node = document.querySelector({json.dumps(selector)});
            if (!node) return null;
            node.scrollIntoView({{block: 'nearest', inline: 'nearest'}});
            const rect = node.getBoundingClientRect();
            return rect.width && rect.height ? [rect.x + rect.width / 2, rect.y + rect.height / 2] : null;
        }})()''', target=target)
        if result is None:
            message = 'The fixture control is not visible.'
            raise LookupError(message)
        return result

    def _clear_input(self, session, token, deadline=None):
        self._input_results.pop(token)
        with suppress(DevToolsError, TimeoutError):
            self._evaluate(f'window.__crmGateTarget?.clear({json.dumps(token)})', session, deadline=deadline)

    def _input_result(self, session, document, results, *, hold=False, deadline=None):
        terminal = ('hit', 'miss', 'partial', 'held') if hold else ('hit', 'miss', 'partial')
        try:
            self._until(lambda: (results and results[-1][0] in terminal) or self._loaders.get(session) != document,
                        'checking the trusted input target', deadline=deadline)
        except TimeoutError as error:
            observed = f'last observed {results[-1][1]}' if results else 'no native event was observed'
            raise TrustedInputError(f'Trusted input did not finish: {observed}.') from error
        if results and results[-1][0] in terminal:
            return results[-1]
        raise TrustedInputError(_INPUT_DOCUMENT_CHANGED)

    def targeted_input(self, aim, dispatch, *, target=None, timeout=None, kind='click', touch=False, cancel=None):
        deadline = time.monotonic() + (self.timeout if timeout is None else timeout)
        session = self._session(target)
        while (left := deadline - time.monotonic()) > 0:
            token, results = os.urandom(8).hex(), []
            self._input_results[token] = (session, results)
            keep, armed = False, True
            document = self._loaders.get(session)
            try:
                try:
                    point = self._evaluate(f'''(async () => {{
                        const deadline = performance.now() + {left * 1000};
                        const hit = await ({aim});
                        if (!hit || performance.now() >= deadline) return null;
                        const [node, point] = hit;
                        window.__crmGateTarget.arm(node, {json.dumps(token)}, {json.dumps(kind)}, {json.dumps(touch)});
                        return point;
                    }})()''', session, deadline=deadline)
                except DevToolsError as error:
                    if not error.context_transition:
                        raise
                    point = None
                armed = point is not None
                if armed and self._loaders.get(session) == document:
                    try:
                        dispatch(point)
                        state, reason = self._input_result(session, document, results, hold=kind == 'hold', deadline=deadline)
                    except BaseException as error:
                        if cancel:
                            with suppress(DevToolsError, OSError, TimeoutError):
                                cancel()
                        if self._loaders.get(session) != document and isinstance(error, (DevToolsError, TimeoutError)):
                            raise TrustedInputError(_INPUT_DOCUMENT_CHANGED) from error
                        raise
                    if state == 'hit':
                        return point
                    if state == 'held':
                        self._held_touches[session] = (token, document, results)
                        keep = True
                        return point
                    if state != 'miss':
                        if cancel:
                            with suppress(DevToolsError, OSError, TimeoutError):
                                cancel()
                        raise TrustedInputError(f'Trusted input did not finish: {reason}.')
                    if cancel:
                        cancel()
            finally:
                if armed and not keep:
                    self._clear_input(session, token, deadline)
                elif not armed:
                    self._input_results.pop(token)
            time.sleep(min(.05, max(0, deadline - time.monotonic())))
        message = 'The fixture control did not become reachable.'
        raise TimeoutError(message)

    @staticmethod
    def _input_aim(node, align, stable):
        settle = '''const before = item.getBoundingClientRect();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const after = item.getBoundingClientRect();
            if (['left', 'top', 'width', 'height'].some(key => Math.abs(before[key] - after[key]) > .5)) return null;
        ''' if stable else 'const after = item.getBoundingClientRect();'
        return f'''(async () => {{
            const item = {node};
            if (!item?.getClientRects().length) return null;
            const bounds = item.getBoundingClientRect();
            if (!item.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))) {{
                item.scrollIntoView({{block: {json.dumps(align)}, inline: {json.dumps(align)}, behavior: 'instant'}});
            }}
            {settle}
            const point = [after.left + after.width / 2, after.top + after.height / 2];
            return item.contains(document.elementFromPoint(...point)) ? [item, point] : null;
        }})()'''

    def click_node(self, node, *, target=None, timeout=None, align='nearest', touch=False, stable=False, modifiers=0):
        def dispatch(point):
            if touch:
                self.touch([point], target=target)
            else:
                self.mouse([point], target=target, modifiers=modifiers)

        self.targeted_input(self._input_aim(node, align, stable), dispatch, target=target, timeout=timeout, touch=touch)

    def drag_node(self, node, trail, *, target=None, timeout=None, touch=False):
        dispatch = self.touch if touch else self.mouse
        self.targeted_input(self._input_aim(node, 'nearest', False),
                            lambda start: dispatch([start, *trail(start)], target=target),
                            target=target, timeout=timeout, kind='drag', touch=touch)

    def start_touch(self, aim, *, target=None, timeout=None):
        def dispatch(point):
            x, y = point[:2]
            self._page_call('Input.dispatchTouchEvent', {
                'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}],
            }, target)

        session = self._session(target)
        return self.targeted_input(aim, dispatch, target=target, timeout=timeout, kind='hold', touch=True,
                                   cancel=lambda: self._cancel_native_touch(session))

    def _cancel_native_touch(self, session):
        self._call('Input.dispatchTouchEvent', {'type': 'touchCancel', 'touchPoints': []}, session)

    def cancel_touch(self, *, target=None):
        session = self._session(target)
        if attempt := self._held_touches.pop(session, None):
            try:
                self._cancel_native_touch(session)
            finally:
                self._clear_input(session, attempt[0])

    def mouse(self, points, *, target=None, modifiers=0):
        first, *remaining = points
        last = remaining[-1] if remaining else first
        path = [('mouseMoved', first, 0), ('mousePressed', first, 1)]
        path.extend(('mouseMoved', point, 1) for point in remaining)
        path.append(('mouseReleased', last, 0))
        for kind, (x, y), buttons in path:
            pressed = kind != 'mouseMoved'
            self._page_call('Input.dispatchMouseEvent', dict(
                type=kind, x=x, y=y, buttons=buttons, button='left' if pressed else 'none',
                clickCount=int(pressed), modifiers=modifiers,
            ), target)

    def click(self, selector, *, target=None):
        self.click_node(f'document.querySelector({json.dumps(selector)})', target=target)

    def touch(self, points, *, target=None):
        first, *remaining = points
        for kind, (x, y) in [('touchStart', first), *(('touchMove', p) for p in remaining)]:
            self._page_call('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y}]}, target)
        self._page_call('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}, target)

    def end_touch(self, point=None, *, target=None):
        session = self._session(target)
        token, document, results = self._held_touches.pop(session)
        method = 'Input.dispatchTouchEvent'
        deadline = time.monotonic() + self.timeout
        replies = []
        complete = False
        try:
            if self._loaders.get(session) != document:
                raise TrustedInputError(_INPUT_DOCUMENT_CHANGED)
            if point is not None:
                x, y = point
                self._send(method, {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y}]}, session, replies.append)
            self._send(method, {'type': 'touchEnd', 'touchPoints': []}, session, replies.append)
            self._until(lambda: len(replies) == (1 if point is None else 2), method, deadline=deadline)
            for reply in replies:
                if error := reply.get('error'):
                    raise DevToolsError(method, error['code'])
            state, reason = self._input_result(session, document, results, deadline=deadline)
            if state != 'hit':
                raise TrustedInputError(f'Trusted input did not finish: {reason}.')
            complete = True
        finally:
            if not complete:
                with suppress(DevToolsError, OSError, TimeoutError):
                    self._cancel_native_touch(session)
            self._clear_input(session, token, deadline)

    def tap(self, selector, *, target=None):
        self.click_node(f'document.querySelector({json.dumps(selector)})', target=target, touch=True)

    def key(self, key, *, code=None, modifiers=0, virtual_key=None, target=None):
        codes = {'Enter': 13, 'Tab': 9, 'Escape': 27, 'Backspace': 8, 'Delete': 46,
                 'ArrowLeft': 37, 'ArrowUp': 38, 'ArrowRight': 39, 'ArrowDown': 40, ' ': 32}
        if virtual_key is None:
            virtual_key = codes.get(key, ord(key.upper()) if len(key) == 1 and key.isascii() else 0)
        args = {'key': key, 'code': code or ('Space' if key == ' ' else key), 'modifiers': modifiers,
                'windowsVirtualKeyCode': virtual_key}
        if not code and len(key) == 1 and key.isascii() and key.isalnum():
            args['code'] = ('Digit' + key) if key.isdigit() else ('Key' + key.upper())
        self._page_call('Input.dispatchKeyEvent', {'type': 'keyDown', **args,
                       'text': key if len(key) == 1 and not modifiers & 7 else ''}, target)
        self._page_call('Input.dispatchKeyEvent', {'type': 'keyUp', **args}, target)

    def type_text(self, text, *, target=None):
        self._page_call('Input.insertText', {'text': text}, target)

    def accessibility(self, *, target=None):
        """Return the fixture accessibility tree for private assertions."""
        self.evaluate('true', target=target)
        return self._page_call('Accessibility.getFullAXTree', target=target)['nodes']

    def screenshot(self, path=None, *, target=None):
        """Return PNG bytes; save only to an unused path in the private run directory."""
        self.evaluate('true', target=target)
        png = base64.b64decode(self._page_call('Page.captureScreenshot', {'format': 'png'}, target)['data'])
        if path is not None:
            dest = self.run_dir / path
            if not dest.resolve().is_relative_to(self.run_dir) or dest.is_symlink():
                message = 'Keep screenshots inside the private run directory.'
                raise ValueError(message)
            with open(dest, 'xb', opener=_private_file) as file:
                file.write(png)
        return png

    def _start_script_trace(self, categories):
        self._trace_result = None
        self._call('Tracing.start', {'traceConfig': {'includedCategories': list(categories)},
                                     'transferMode': 'ReturnAsStream'})

    def _end_script_trace(self, *, discard=False):
        method = 'Tracing.end'
        self._call(method)
        self._until(lambda: self._trace_result is not None, 'reading the Chrome script trace')
        handle = self._trace_result.get('stream')
        if not handle:
            raise DevToolsError(method, 'No trace stream')
        chunks = bytearray()
        try:
            if discard:
                return None
            if self._trace_result.get('dataLossOccurred'):
                raise DevToolsError(method, 'Incomplete script trace')
            while True:
                part = self._call('IO.read', {'handle': handle})
                data = part['data']
                chunks.extend(base64.b64decode(data) if part.get('base64Encoded') else data.encode())
                if part.get('eof'):
                    break
        finally:
            self._call('IO.close', {'handle': handle})
        return json.loads(chunks)['traceEvents']

    @contextmanager
    def script_trace(self):
        self._start_script_trace(('v8', 'disabled-by-default-v8.compile'))
        events = []
        try:
            yield events
        finally:
            events.extend(self._end_script_trace())

    def _mark_workload(self, mark, target, *, allow_blank=False):
        blank = " || location.href === 'about:blank'" if allow_blank else ''
        result = self._page_call('Runtime.evaluate', {'expression': f'''(() => {{
            if (window !== window.top || !(location.origin === {json.dumps(self.origin)}{blank})) return false;
            performance.mark({json.dumps(mark)});
            performance.clearMarks({json.dumps(mark)});
            return true;
        }})()''', 'returnByValue': True}, target)
        if result.get('result', {}).get('value') is not True:
            method, code = 'Runtime.evaluate', 'Could not mark the top fixture document'
            raise DevToolsError(method, code)

    def start_workload(self, name, *, target=None, navigation=False):
        """Trace a top-document workload, optionally beginning with a fresh navigation."""
        target = target or self.page
        frame = self._page_call('Page.getFrameTree', target=target)['frameTree']['frame']
        token = uuid4().hex
        workload = {'name': name, 'generation': self._generation, 'target': target,
                    'frame': frame['id'], 'loader': frame['loaderId'], 'navigation': navigation,
                    'start_mark': f'crm-gate-start-{token}', 'end_mark': f'crm-gate-end-{token}'}
        self._start_script_trace(_WORKLOAD_TRACE)
        try:
            self._mark_workload(workload['start_mark'], target, allow_blank=navigation)
        except BaseException:
            with suppress(DevToolsError, OSError, TimeoutError):
                self._end_script_trace(discard=True)
            raise
        return workload

    def _workload_scripts(self, script_ids, frame, target):
        if not script_ids:
            return {}
        session = self._session(target)
        ids = dict.fromkeys(script_ids)
        self._script_ids[session] = (frame, ids)
        enabled = False
        try:
            self._call('Debugger.enable', session=session)
            enabled = True
            self._call('Runtime.getIsolateId', session=session)
            scripts = {}
            for script_id, metadata in ids.items():
                if metadata is None:
                    continue
                url, length = metadata
                path = _fixture_script_path(url, self.origin)
                if not path.startswith('/web/assets/'):
                    scripts[script_id] = _workload_source(path)
                    continue
                with suppress(DevToolsError, OSError, TimeoutError):
                    reply = self._call('Debugger.getScriptSource', {'scriptId': script_id}, session)
                    source = reply.get('scriptSource')
                    if source and _utf16_length(source) == length and (offsets := _asset_offsets(source)):
                        scripts[script_id] = (offsets, _script_line_starts(source))
            return scripts
        finally:
            del self._script_ids[session]
            if enabled and session not in self._migration_boundaries:
                self._call('Debugger.disable', session=session)

    def finish_workload(self, workload):
        """Return task timings and source classes without retaining the raw Chrome trace."""
        target = workload['target']
        if workload['generation'] != self._generation:
            method, code = 'Tracing.end', 'Chrome restarted during the workload'
            raise DevToolsError(method, code)
        marked = False
        try:
            self._mark_workload(workload['end_mark'], target)
            frame = self._page_call('Page.getFrameTree', target=target)['frameTree']['frame']
            marked = True
        finally:
            events = self._end_script_trace(discard=not marked)
        bounds = _workload_trace_bounds(events, workload, frame)
        sample = {'name': workload['name'], 'method': 'renderer_task_trace', 'observed': False, 'long_tasks': None}
        if bounds is None:
            return sample | {'reason': 'The trace did not identify the expected top-document workload.'}
        start, end, renderer = bounds
        main = [event for event in events if (event['pid'], event['tid']) == renderer]
        tasks = _workload_task_ranges(main, start, end, navigation=workload['navigation'])
        if tasks is None:
            return sample | {'reason': 'Renderer task intervals did not cover both workload boundaries.'}
        locations = _workload_locations(events, main, renderer, tasks, start, end, frame['id'])
        script_ids = {script_id for sources in locations for script_id, *_ in sources}
        try:
            scripts = self._workload_scripts(script_ids, frame['id'], target)
        except (DevToolsError, OSError, TimeoutError):
            scripts = {}
        classified = [_workload_task(task, start, sources, scripts) for task, sources in zip(tasks, locations)]
        return sample | {'observed': True, 'long_tasks': classified}

    @contextmanager
    def measure_memory(self):
        """Report the peak sampled sum of RSS for owned Chrome processes, including children alive at a sample."""
        interval = 0.1
        stop = Event()
        report = {'observed': False, 'sample_interval_ms': int(interval * 1000), 'samples': 0,
                  'samples_with_children': 0, 'errors': 0, 'peak_rss_bytes': None, 'processes_at_peak': None}

        def measure():
            while not stop.is_set():
                if (process := self.process) is not None:
                    try:
                        rows = self._owned_processes(process=process)
                    except (OSError, RuntimeError):
                        report['errors'] += 1
                    else:
                        if rows:
                            rss = sum(rows.values())
                            report['samples'] += 1
                            if len(rows) > 1 and 1 in rows:
                                report['samples_with_children'] += 1
                            if rss > (report['peak_rss_bytes'] or 0):
                                report.update(peak_rss_bytes=rss, processes_at_peak=len(rows))
                stop.wait(interval)

        sampler = Thread(target=measure, name='chrome-rss-sampler')
        sampler.start()
        try:
            yield report
        finally:
            stop.set()
            sampler.join()
            report['observed'] = report['samples_with_children'] > 0 and not report['errors']

    def performance(self, *, target=None):
        target = target or self.page
        page = self.evaluate('''({
            now: performance.now(), time_origin: performance.timeOrigin,
            navigation: performance.getEntriesByType('navigation').map(entry => ({
                duration: entry.duration, domComplete: entry.domComplete, loadEventEnd: entry.loadEventEnd,
                domContentLoaded: entry.domContentLoadedEventEnd,
            })),
            resources: performance.getEntriesByType('resource').map(entry => ({
                url: entry.name, start: entry.startTime, duration: entry.duration, bytes: entry.transferSize,
                type: entry.initiatorType,
            })),
            long_tasks: window.__crmGateLongTasks?.() ?? null,
        })''', target=target)
        for resource in page['resources']:
            resource['url'] = _safe_url(resource['url'], self.origin)
        metrics = self._page_call('Performance.getMetrics', target=target)['metrics']
        page['metrics'] = {entry['name']: entry['value'] for entry in metrics}
        page['dom'] = self._page_call('Memory.getDOMCounters', target=target)
        return page

    def pwa(self, action, *, target=None):
        methods = {'manifest': 'Page.getAppManifest', 'state': 'PWA.getOsAppState',
                   'install': 'PWA.install', 'launch': 'PWA.launch'}
        method = methods[action]
        manifest_id = self.origin + '/scoped_app/crm'
        try:
            if action == 'manifest':
                result = self._page_call(method, target=target)
                if result.get('data'):
                    manifest = json.loads(result['data'])
                    result = {key: _safe_url(urljoin(result['url'], manifest[key]), self.origin)
                              for key in ('id', 'scope', 'start_url') if key in manifest}
                else:
                    result = {'manifest_found': False}
            else:
                params = {'manifestId': manifest_id}
                if action == 'install':
                    params['installUrlOrBundleUrl'] = self.evaluate('location.href', target=target)
                result = self._call(method, params)
                if action == 'install':
                    self._call('PWA.changeAppUserSettings', {'manifestId': manifest_id, 'displayMode': 'standalone'})
                elif action == 'launch':
                    result['pageTargetId'] = self._pwa_page(result['targetId'])
        except DevToolsError as error:
            result = {'observed': False, 'supported': error.code != -32601, 'error_code': error.code}
        else:
            result = {'observed': True, 'supported': True, 'result': result}
        self._pwa[action] = result
        return result

    def _pwa_page(self, target):
        info = self._call('Target.getTargetInfo', {'targetId': target})['targetInfo']
        if info['type'] == 'page':
            return self._page_ready(target)
        window = self._call('Browser.getWindowForTarget', {'targetId': target})['windowId']
        pages = [row['targetId'] for row in self._call('Target.getTargets')['targetInfos']
                 if row['type'] == 'page' and row.get('browserContextId') == info.get('browserContextId')
                 and self._call('Browser.getWindowForTarget', {'targetId': row['targetId']})['windowId'] == window]
        if len(pages) != 1:
            message = 'The launched app did not have a single page in its own window.'
            raise RuntimeError(message)
        return self._page_ready(pages[0])

    def metadata(self):
        launches = [dict(row, argv=list(row['argv'])) for row in self._invocations]
        return {
            'versions': dict(self._versions), 'origin': self.origin,
            'invocations': launches, 'launches': launches,
            'viewports': dict(getattr(self, '_target_viewport', {})), 'pwa': dict(self._pwa),
            'device_installation': 'unverified', 'connectivity': 'Use the fixture proxy for real cuts.',
            'acknowledgements': 'Browser replies and journal acknowledgements do not prove database commits.',
            'runtime_exceptions': list(self._errors), 'native_dialogs': list(self._dialogs),
        }

    def close(self):
        self._stop(force=False, release=True)

    def kill(self):
        """Kill the owned Chrome process tree and keep its profile locked."""
        self._stop(force=True, release=False)

    def relaunch(self):
        if self.process is not None:
            self._stop(force=False, release=False)
        return self.start()

    def _storage_probe(self, script, *, target=None, **params):
        return self.evaluate(f'(async (params) => {{ {_IDB_HELPERS} {script} }})({json.dumps(params)})', target=target)

    def storage_snapshot(self, *, target=None, markers=None):
        """Report stored inventory separately from what the selected tab can read."""
        snapshot = self._storage_probe(_STORAGE_SNAPSHOT, target=target, journal_version=JOURNAL_VERSION,
                                       journal_stores=JOURNAL_STORES)
        for entries in snapshot['caches'].get('entries', {}).values():
            for row in entries:
                if 'url' in row:
                    row['url'] = _safe_url(row['url'], self.origin)
        if markers is not None:
            snapshot['visibility'] = self.fixture_visibility(markers, target=target)
        return snapshot

    def fixture_visibility(self, markers, *, target=None):
        """Report only fixture markers visible through the selected tab's live readers."""
        return self.evaluate(fixture_visibility_probe(markers), target=target)

    def boot_inputs(self, scope, *, target=None, diagnostics=False):
        if scope not in _BOOT_SCOPES:
            message = 'Choose a fixture worker scope.'
            raise ValueError(message)
        evidence = self._storage_probe(_BOOT_CACHE_HELPERS + '''
            const {scope} = params;
            const owner = await withDB('offline_queue', db => read(db, 'scope', s => s.get(activeKey)));
            if (owner?.state !== 'active') return {missing: 'active offline owner'};
            let missing;
            const boot = await publishedBoot(owner, scope, part => { missing = part; });
            if (!boot) return {missing};
            const {cache, name, resourceKey, generation, resources} = boot;
            const present = await Promise.all(resources.map(url => cache.match(resourceKey(url))));
            const paths = resources.map(url => new URL(url).pathname);
            const absent = paths.filter((_, i) => !present[i]);
            if (absent.length) return {missing: `worker assets: ${absent.join(', ')}`};
            return {epoch: owner.epoch, uid: owner.uid, scope, cache: name, generation,
                    resource_count: present.length, assets: paths};
        ''', target=target, scope=scope, prefix=_WORKER_KEY)
        return None if not diagnostics and 'missing' in evidence else evidence

    def remove_boot_input(self, kind, *, scope='/scoped_app/crm', asset=None, generation=None, debug=False, target=None):
        if scope not in _BOOT_SCOPES or kind not in ('menus', 'readiness', 'worker_readiness', 'bundle'):
            message = 'Choose a named boot input and fixture worker scope.'
            raise ValueError(message)
        if kind == 'bundle' and asset is None:
            message = 'Choose the saved bundle URL to remove.'
            raise ValueError(message)
        asset = self._fixture_url(asset) if asset is not None else None
        return self._storage_probe(_BOOT_CACHE_HELPERS + '''
            const {kind, scope, asset, generation, debug} = params;
            const owner = await withDB('offline_queue', db => read(db, 'scope', s => s.get(activeKey)));
            if (owner?.state !== 'active') return {observed: false, removed: 0};
            const erase = (db, table, key) => {
                const tx = db.transaction(table, 'readwrite');
                return transaction(tx, () => {
                    const store = tx.objectStore(table);
                    const present = store.count(key);
                    store.delete(key);
                    return present;
                });
            };
            let removed;
            if (kind === 'menus') {
                const {db, uid} = owner;
                const key = JSON.stringify({debug, db, uid});
                removed = await withDB('webclient_menu', dbHandle => has(dbHandle, 'menu') && erase(dbHandle, 'menu', key));
            } else if (kind === 'worker_readiness') {
                removed = await withDB('offline_queue', db => erase(db, 'scope', bootKey(owner, scope)));
            } else if (kind === 'readiness') {
                removed = await withDB('crm_offline', async db => {
                    const prefix = [owner.epoch, 'data'];
                    const bounds = IDBKeyRange.bound(prefix, [...prefix, []], false, true);
                    const keys = await read(db, 'records', s => s.getAllKeys(bounds));
                    const counts = await Promise.all((keys ?? []).filter(key => key[3] === 'readiness' && key[4] === scope)
                        .map(key => erase(db, 'records', key)));
                    return counts.reduce((sum, count) => sum + count, 0);
                });
            } else {
                const boot = await publishedBoot(owner, scope);
                if (boot && (generation === null || boot.generation === generation)) {
                    const candidates = boot.resources.filter(url => url.split('?')[0] === asset);
                    const url = boot.resources.includes(asset) ? asset : candidates.length === 1 ? candidates[0] : null;
                    removed = url && await boot.cache.delete(boot.resourceKey(url));
                }
            }
            return {observed: true, removed: Number(removed ?? 0)};
        ''', target=target, kind=kind, scope=scope, asset=asset, generation=generation, debug=debug, prefix=_WORKER_KEY)

    def seed_legacy_row(self, model, record_id, *, name, uid, companies, target=None):
        if model not in ('crm.lead', 'res.partner') or record_id < 1:
            message = 'Choose an existing fixture lead or partner.'
            raise ValueError(message)
        return self._storage_probe('''
            const {model, record_id, name, uid, companies} = params;
            const inserted = await withDB('offline', async db => {
                const table = 'orm-to-sync';
                if (!has(db, table)) return null;
                const key = `crm-gate-${model.replace('.', '-')}`;
                const entry = {model, method: 'write', args: [[record_id], {name}],
                               kwargs: {context: {uid, allowed_company_ids: companies}}, extras: {timeStamp: Date.now()}};
                const tx = db.transaction(table, 'readwrite');
                await transaction(tx, () => tx.objectStore(table).add(JSON.stringify(entry), key));
                return key;
            });
            return {observed: inserted !== null, key: inserted};
        ''', target=target, model=model, record_id=record_id, name=name, uid=uid, companies=companies)

    def watch_intake_abort(self, *, target=None):
        """Observe native quota errors and aborts on the deployed journal transaction."""
        self.evaluate(f'(({_INTAKE_ABORT_SCRIPT})({JOURNAL_VERSION}, {json.dumps(JOURNAL_WRITE_STORES)}))', target=target)

    def take_intake_aborts(self, *, target=None):
        return self.evaluate('window.crmGateTakeIntakeAborts()', target=target)

    @asynccontextmanager
    async def exhaust_quota(self, *, target=None):
        """Report whether Chrome refused a strict IndexedDB write because of the fixture quota."""
        await asyncio.to_thread(self._storage_probe, '''
            if (location.origin !== params.origin) throw new Error('Quota probe left the fixture origin');
            const opening = indexedDB.open(params.database, 1);
            opening.onupgradeneeded = () => opening.result.createObjectStore('probe');
            (await request(opening)).close();
            return true;
        ''', target=target, database=_QUOTA_DB, origin=self.origin)
        origin = {'origin': self.origin}
        limit = 1
        applied = False
        try:
            try:
                await asyncio.to_thread(self._page_call, 'Storage.overrideQuotaForOrigin', origin | {'quotaSize': limit}, target)
            except DevToolsError as error:
                yield {'observed': False, 'quota_override_bytes': limit, 'attempts': 0, 'error_code': error.code}
                return
            applied = True
            actual = await asyncio.to_thread(self._page_call, 'Storage.getUsageAndQuota', origin, target)
            start = time.monotonic()
            attempts = 0
            # Chromium can reuse a bucket's previous space grant for 30 seconds.
            while True:
                attempts += 1
                error_name = await asyncio.to_thread(self._storage_probe, '''
                    return (await withDB(params.database, async db => {
                        const tx = db.transaction('probe', 'readwrite', {durability: 'strict'});
                        try {
                            await transaction(tx, () => tx.objectStore('probe').put(new Uint8Array(256), 1));
                            return '';
                        } catch (error) {
                            return error?.name ?? 'AbortError';
                        }
                    })) ?? 'MissingProbeDatabase';
                ''', target=target, database=_QUOTA_DB)
                elapsed = time.monotonic() - start
                if error_name or elapsed >= 32:
                    break
                await asyncio.sleep(1)
            yield {'observed': error_name == 'QuotaExceededError', 'attempts': attempts, 'last_error': error_name,
                   'elapsed_seconds': elapsed, 'quota_override_bytes': limit, 'reported_quota': actual['quota'],
                   'reported_usage': actual['usage'], 'override_active': actual.get('overrideActive', False)}
        finally:
            if self.process is not None and self.process.poll() is None:
                try:
                    if applied:
                        await asyncio.to_thread(self._page_call, 'Storage.overrideQuotaForOrigin', origin, target)
                finally:
                    await asyncio.to_thread(self._storage_probe, 'return request(indexedDB.deleteDatabase(params.database));',
                                            target=target, database=_QUOTA_DB)

    def _owned_processes(self, *, process):
        with self._namespace_lock:
            if self.process is not process or self._namespace is None:
                return {}
            proc = os.dup(self._namespace[1])
        try:
            rows = {}
            page_size = os.sysconf('SC_PAGE_SIZE')
            for pid in os.listdir(proc):
                if not pid.isdecimal():
                    continue
                try:
                    with os.fdopen(os.open(f'{pid}/stat', os.O_RDONLY, dir_fd=proc), 'rb') as stream:
                        fields = stream.read().rpartition(b') ')[2].split()
                except (FileNotFoundError, ProcessLookupError):
                    continue
                if fields[0] not in (b'Z', b'X'):
                    rows[int(pid)] = int(fields[21]) * page_size
            return rows
        finally:
            os.close(proc)

    def _signal_owned(self, sig):
        if self._namespace is not None:
            try:
                signal.pidfd_send_signal(self._namespace[0], sig)
            except ProcessLookupError:
                pass

    def _await_exit(self):
        deadline = time.monotonic() + self.timeout
        if self._namespace is not None:
            poller = select.poll()
            poller.register(self._namespace[0], select.POLLIN)
            if not _poll(poller, deadline):
                return False
        try:
            self.process.wait(timeout=max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            return False
        return True

    def _stop(self, *, force, release):
        reaped = self.process is None
        try:
            if not reaped and not force:
                if self._socket and self.process.poll() is None:
                    try:
                        self._call('Browser.close')
                    except (DevToolsError, OSError, ValueError, self._websocket.WebSocketException):
                        pass
                reaped = self._await_exit()
        finally:
            if not reaped:
                self._signal_owned(signal.SIGKILL)
                reaped = self._await_exit()
            if not reaped:
                message = 'The owned Chrome session is still alive. Its profile remains locked.'
                raise TimeoutError(message)
            try:
                if self._network_resources is not None:
                    self._network_resources.close()
            finally:
                with self._namespace_lock:
                    if self._namespace is not None:
                        for fd in self._namespace:
                            os.close(fd)
                        self._namespace = None
                self.process = self._socket = self._network_resources = self.page = None
                if release and self._profile_lock is not None:
                    os.close(self._profile_lock)
                    self._profile_lock = None


def _retirement_keys(keys):
    return (isinstance(keys, dict) and keys.keys() == {'db', 'uid', 'epoch', 'create', 'dependents'}
            and all(isinstance(keys[field], str) and keys[field] for field in ('db', 'epoch', 'create'))
            and type(keys['uid']) is int and isinstance(keys['dependents'], list) and keys['dependents']
            and all(isinstance(key, str) and key != keys['create'] for key in keys['dependents']))


def _fixture_script_path(url, origin):
    parts = urlsplit(url)
    return parts.path if f'{parts.scheme}://{parts.netloc}' == origin else ''


def _workload_source(path):
    if path in _OFFLINE_SCRIPTS or (path.startswith('/crm/static/src/offline/') and _STATIC_SCRIPT.fullmatch(path)):
        return 'crm_offline'
    if _STATIC_SCRIPT.fullmatch(path) and not path.startswith('/crm/') and path not in _MIXED_OFFLINE_SOURCES:
        return 'other_script'
    return 'unresolved'


def _utf16_length(source):
    return len(source.encode('utf-16-le', errors='surrogatepass')) // 2


def _asset_offsets(source):
    offsets = []
    cursor = position = 0
    boundaries = list(_ASSET_BOUNDARY.finditer(source))
    for index, header in enumerate(boundaries):
        path = header['min'] or header['debug']
        if not path:
            continue
        end = boundaries[index + 1].start() if index + 1 < len(boundaries) else len(source)
        position += _utf16_length(source[cursor:header.end()])
        offsets.append((position, position + _utf16_length(source[header.end():end]), _workload_source(path)))
        cursor = header.end()
    return offsets


def _asset_at(offsets, position):
    index = bisect_right(offsets, position, key=lambda span: span[0]) - 1
    if index >= 0 and position < offsets[index][1]:
        return offsets[index][2]
    return None


def _script_line_starts(source):
    starts = [0]
    cursor = 0
    for newline in re.finditer(r'\r\n|[\n\r\u2028\u2029]', source):
        starts.append(starts[-1] + _utf16_length(source[cursor:newline.end()]))
        cursor = newline.end()
    return starts


def _workload_trace_bounds(events, workload, frame):
    if (frame['id'] != workload['frame']
            or (frame['loaderId'] != workload['loader']) != workload['navigation']):
        return None
    timing = [event for event in events if event['cat'] == 'blink.user_timing']
    first = [event for event in timing if event['name'] == workload['start_mark'] and event['ph'] == 'I']
    last = [event for event in timing if event['name'] == workload['end_mark'] and event['ph'] == 'I']
    if len(first) != 1 or len(last) != 1:
        return None
    before, after = first[0], last[0]
    renderer = (after['pid'], after['tid'])
    if not any(event['name'] == 'thread_name' and (event['pid'], event['tid']) == renderer
               and event['args'].get('name') == 'CrRendererMain' for event in events):
        return None
    initial_document = before.get('args', {}).get('data', {}).get('navigationId')
    final_document = after.get('args', {}).get('data', {}).get('navigationId')
    if not initial_document or not final_document:
        return None
    if not workload['navigation']:
        if initial_document == final_document and (before['pid'], before['tid']) == renderer and before['ts'] < after['ts']:
            return before['ts'], after['ts'], renderer
        return None
    navigation = [event['ts'] for event in timing
                  if event['name'] == 'navigationStart' and (event['pid'], event['tid']) == renderer
                  and event['args'].get('frame') == frame['id']
                  and event['args'].get('data', {}).get('navigationId') == final_document
                  and before['ts'] < event['ts'] < after['ts']]
    if initial_document != final_document and len(navigation) == 1:
        return navigation[0], after['ts'], renderer
    return None


def _workload_task_ranges(events, start, end, *, navigation=False):
    ranges = []
    traced_before_start, incomplete = False, -math.inf
    for event in events:
        if event['name'] != 'RunTask' or event['cat'] != _RUN_TASK or event['ts'] > end:
            continue
        begin, duration = event['ts'], event.get('dur')
        if event['ph'] == 'X' and duration is not None:
            if duration > 0:
                stop = begin + duration
                if stop > start:
                    ranges.append((begin, stop))
                else:
                    traced_before_start = True
        elif begin < end:
            incomplete = max(incomplete, begin)
    if incomplete >= start:
        return None
    outer = []
    for begin, stop in sorted(ranges, key=lambda span: (span[0], -span[1])):
        if outer and begin < outer[-1][1]:
            if stop > outer[-1][1]:
                return None
            continue
        outer.append((begin, stop))
    # Browser navigation timestamps can land between two renderer tasks.
    idle_start = navigation and traced_before_start and incomplete == -math.inf
    if not outer or (outer[0][0] > start and not idle_start) or outer[-1][1] <= end:
        return None
    return [(begin, stop) for begin, stop in outer if stop - begin >= _LONG_TASK_US and begin < end]


def _profile_locations(events, renderer, task_at):
    profiles = [event for event in events if event['name'] == 'Profile' and event['ph'] == 'P'
                and (event['pid'], event['tid']) == renderer and 'id' in event]
    if len(profiles) != 1:
        return
    profile = profiles[0]
    stamp = profile['args']['data'].get('startTime')
    if stamp is None:
        return
    # Chrome emits sample chunks off-thread, with a profile ID local to the renderer process.
    chunks = sorted((event for event in events if event['name'] == 'ProfileChunk' and event['ph'] == 'P'
                     and event['pid'] == renderer[0] and event.get('id') == profile['id']), key=lambda event: event['ts'])
    nodes = {}
    for chunk in chunks:
        data = chunk['args'].get('data', {})
        cpu = data.get('cpuProfile', {})
        nodes.update((node['id'], node) for node in cpu.get('nodes', ()))
        samples, deltas = cpu.get('samples', ()), data.get('timeDeltas', ())
        if len(samples) != len(deltas):
            return
        for node_id, delta in zip(samples, deltas):
            stamp += delta
            index = task_at(stamp)
            if index is None:
                continue
            while node := nodes.get(node_id):
                frame = node['callFrame']
                if frame.get('scriptId'):
                    yield index, (str(frame['scriptId']), frame.get('lineNumber', -1), frame.get('columnNumber', -1))
                node_id = node.get('parent')


def _workload_locations(events, main, renderer, tasks, start, end, frame):
    locations = [defaultdict(set) for _ in tasks]
    if not tasks:
        return locations
    starts = [begin for begin, _ in tasks]

    def task_at(stamp):
        index = bisect_right(starts, stamp) - 1
        if start <= stamp < end and index >= 0 and stamp < tasks[index][1]:
            return index
        return None

    for event in main:
        if event['name'] != 'FunctionCall' or event['cat'] != 'devtools.timeline' or event['ph'] != 'X':
            continue
        data = event.get('args', {}).get('data', {})
        stamp = max(start, event['ts'])
        if data.get('frame') != frame or 'scriptId' not in data or stamp >= event['ts'] + event['dur']:
            continue
        if (index := task_at(stamp)) is not None and event['ts'] >= tasks[index][0] and event['ts'] + event['dur'] <= tasks[index][1]:
            position = (str(data['scriptId']), data.get('lineNumber', 0) - 1, data.get('columnNumber', 0) - 1)
            locations[index][position].add('call')
    for index, position in _profile_locations(events, renderer, task_at):
        locations[index][position].add('stack')
    return locations


def _workload_task(task, start, locations, scripts):
    sources = defaultdict(set)
    for (script_id, line, column), signals in locations.items():
        source = scripts.get(script_id, 'unresolved')
        if isinstance(source, tuple):
            offsets, starts = source
            position = starts[line] + column if 0 <= line < len(starts) and column >= 0 else None
            if position is not None and (line + 1 == len(starts) or position < starts[line + 1]):
                source = _asset_at(offsets, position)
            else:
                source = None
            source = source or 'unresolved'
        sources[source].update(signals)
    if 'crm_offline' in sources:
        attribution = 'crm_offline_script_observed'
    elif 'other_script' in sources:
        attribution = 'other_script_observed'
    else:
        attribution = 'unattributed'
    begin, end = task
    return {'startTime': (begin - start) / 1000, 'duration': (end - begin) / 1000, 'attribution': attribution,
            'source_signals': {source: sorted(signals) for source, signals in sources.items()}}


def _private_file(path, flags):
    return os.open(path, flags | os.O_NOFOLLOW, 0o600)


_MIGRATION_SCRIPT = '''(origin, boundary, journalVersion) => {
    if (location.origin !== origin || window !== window.top) return;
    const binding = window.__crmGateIndexedDBBoundary;
    const createsJournal = boundary === 'journal_creation';
    const watched = createsJournal ? 'offline_queue' : 'offline';
    const method = createsJournal ? 'open' : 'deleteDatabase';
    const eventName = createsJournal ? 'upgradeneeded' : 'blocked';
    const descriptor = Object.getOwnPropertyDescriptor(IDBFactory.prototype, method);
    Object.defineProperty(IDBFactory.prototype, method, {...descriptor, value: function (...args) {
        const opening = Reflect.apply(descriptor.value, this, args);
        if (args[0] === watched) {
            opening.addEventListener(eventName, function crmGatePauseOnMigration(event) {
                if (!event.isTrusted || event.target !== opening) return;
                if (createsJournal ? event.oldVersion !== 0 || event.newVersion !== journalVersion ||
                                     opening.transaction?.mode !== 'versionchange'
                                   : !event.oldVersion || event.newVersion !== null) return;
                binding(JSON.stringify([event.oldVersion, event.newVersion]));
                debugger;
            }, {once: true});
        }
        return opening;
    }});
}'''

_RETIREMENT_SCRIPT = '''({db, uid, epoch, create, dependents}, expected) => {
    const binding = window.__crmGateIndexedDBBoundary;
    if (window !== window.top || typeof binding !== 'function' || window.__crmGateRetirementArmed) return false;
    window.__crmGateRetirementArmed = true;
    const createKey = [db, uid, create];
    const mappingKey = [db, uid, epoch, create];
    const matchesKey = (key, wanted) => Array.isArray(key) && key.length === wanted.length
        && key.every((part, i) => part === wanted[i]);
    const succeeded = new WeakMap();
    const retiring = tx => tx.db.name === expected.database && tx.db.version === expected.version
        && tx.mode === expected.transaction && tx.durability === expected.durability
        && [...tx.objectStoreNames].sort().join(' ') === expected.stores.join(' ');
    const record = (request, name) => request.addEventListener('success', event => {
        if (!event.isTrusted || event.target !== request) return;
        const tx = request.transaction;
        succeeded.set(tx, (succeeded.get(tx) ?? new Set()).add(name));
    }, {once: true});
    const observe = (method, check) => {
        const descriptor = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, method);
        Object.defineProperty(IDBObjectStore.prototype, method, {...descriptor, value: function (...args) {
            const request = Reflect.apply(descriptor.value, this, args);
            if (retiring(this.transaction)) check(this.name, request, args);
            return request;
        }});
    };
    observe('put', (store, request, [value, key]) => {
        if (store === 'placeholders' && matchesKey(key, mappingKey) && value != null) {
            record(request, 'mapping');
        } else if (store === 'queue' && value?.db === db && value.uid === uid && value.epoch === epoch &&
                   dependents.includes(value.key) && value.state === 'pending' && value.dependency === undefined) {
            record(request, value.key);
        }
    });
    observe('delete', (store, request, [key]) => {
        if (store !== 'queue' || !matchesKey(key, createKey)) return;
        request.addEventListener('success', function crmGatePauseOnRetirement(event) {
            const tx = request.transaction;
            const written = succeeded.get(tx);
            if (!event.isTrusted || event.target !== request || !written?.has('mapping') ||
                !dependents.every(name => written.has(name))) return;
            binding(JSON.stringify({database: tx.db.name, version: tx.db.version, store, request: 'delete',
                event: event.type, transaction: tx.mode, durability: tx.durability, stores: [...tx.objectStoreNames].sort(),
                mapping_written: true, dependents_rewritten: dependents.length}));
            debugger;
        }, {once: true});
    });
    return true;
}'''

_INTAKE_ABORT_SCRIPT = '''(version, stores) => {
    const transaction = IDBDatabase.prototype.transaction;
    const add = IDBObjectStore.prototype.add;
    const queueAdds = new WeakSet();
    const failures = [];
    window.crmGateTakeIntakeAborts = () => {
        IDBDatabase.prototype.transaction = transaction;
        IDBObjectStore.prototype.add = add;
        delete window.crmGateTakeIntakeAborts;
        return failures;
    };
    IDBObjectStore.prototype.add = function (...args) {
        const req = Reflect.apply(add, this, args);
        if (this.name === 'queue') queueAdds.add(req.transaction);
        return req;
    };
    IDBDatabase.prototype.transaction = function (...args) {
        const tx = Reflect.apply(transaction, this, args);
        if (this.name !== 'offline_queue' || this.version !== version || tx.mode !== 'readwrite' ||
            tx.durability !== 'strict' || [...tx.objectStoreNames].sort().join(' ') !== stores.join(' ')) return tx;
        let quotaStore = null;
        tx.addEventListener('error', event => {
            const req = event.target;
            if (event.isTrusted && req instanceof IDBRequest && req.error?.name === 'QuotaExceededError') {
                quotaStore = req.source?.name ?? null;
            }
        });
        tx.addEventListener('abort', event => {
            if (event.isTrusted && event.target === tx && queueAdds.has(tx)) {
                failures.push({version, stores, durability: tx.durability, quota_store: quotaStore,
                    error: quotaStore ? 'QuotaExceededError' : tx.error?.name ?? 'AbortError'});
            }
        }, {once: true});
        return tx;
    };
}'''

_IDB_HELPERS = '''
const request = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
});
const transaction = (tx, work) => new Promise((resolve, reject) => {
    let pending;
    tx.oncomplete = () => resolve(pending?.result);
    tx.onabort = () => reject(tx.error);
    pending = work();
});
const openExisting = name => new Promise((resolve, reject) => {
    const opening = indexedDB.open(name);
    opening.onupgradeneeded = () => opening.transaction.abort();
    opening.onerror = () => opening.error?.name === 'AbortError' ? resolve(null) : reject(opening.error);
    opening.onsuccess = () => resolve(opening.result);
});
const withDB = async (name, work) => {
    const db = await openExisting(name);
    if (!db) return null;
    try { return await work(db); } finally { db.close(); }
};
const has = (db, store) => db.objectStoreNames.contains(store);
const read = (db, store, fn) => has(db, store) ? request(fn(db.transaction(store).objectStore(store))) : null;
const project = (row, fields) => Object.fromEntries(fields.filter(field => field in row).map(field => [field, row[field]]));
const activeKey = ['active'];
const matchesOwner = (row, owner) => owner?.state === 'active' && row.db === owner.db && row.uid === owner.uid;
'''


def fixture_visibility_probe(markers, *, env='window.odoo?.__WOWL_DEBUG__?.root?.env'):
    return f'(async (markers, env) => {{ {_FIXTURE_VISIBILITY} }})({json.dumps(markers)}, {env})'


_FIXTURE_VISIBILITY = '''
const crm = env?.crmOffline;
const mail = env?.services?.['mail.store'];
const unavailable = {state: 'unavailable'};
const observed = (present, source) => ({state: present ? 'present' : 'absent', ...(source && {source})});
const includes = (value, text) => (JSON.stringify(value) ?? '').includes(JSON.stringify(text).slice(1, -1));
const readers = {
    dom: ({text}) => observed(document.body?.innerText.includes(text)),
    menu: ({text}) => env?.services.menu ? observed(includes(env.services.menu.getAll(), text)) : unavailable,
    visited: async ({action, view, id}) => {
        if (!crm?.offline?.isOffline()) return unavailable;
        await crm.offline.getAvailableSearches(action, 'kanban');
        return observed(crm.offline.isAvailableOffline(action, view, id));
    },
    search: async ({action, view, text}) => crm?.offline?.isOffline()
        ? observed(includes(await crm.offline.getAvailableSearches(action, view), text)) : unavailable,
    many2x: async ({model, id, text}) => crm?.offline
        ? observed(includes(await crm.offline.readMany2XRecords(model, [id]), text)) : unavailable,
    rpc: async ({id, text, specification}) => {
        const orm = env?.services.orm;
        if (!orm || !crm?.isDegraded()) return unavailable;
        let source;
        const cache = {type: 'disk', onSource: info => { source ??= info.source; }};
        try {
            const value = await orm.silent.cache(cache).call('crm.lead', 'web_read', [[id]], {specification});
            await Promise.resolve();
            return ['disk', 'ram'].includes(source) ? observed(includes(value, text), source) : unavailable;
        } catch (error) {
            const rpc = window.odoo.loader.modules.get('@web/core/network/rpc');
            return rpc?.ConnectionLostError && error instanceof rpc.ConnectionLostError
                ? observed(false, 'cache-miss') : unavailable;
        }
    },
    lead: async ({id, text}) => crm && !crm.state.checking
        ? observed(includes(await crm.readSaved('getLead', [id]), text)) : unavailable,
    history: async ({id, text}) => crm && !crm.state.checking
        ? observed(includes(await crm.readSaved('getHistory', [id]), text)) : unavailable,
    pipeline: async ({text}) => crm && !crm.state.checking
        ? observed(includes(await crm.readSaved('listPipelines'), text)) : unavailable,
    mail_message: ({id, text}) => mail?.['mail.message']
        ? observed(String(mail['mail.message'].get(id)?.body ?? '').includes(text)) : unavailable,
    mail_thread: ({id, text}) => mail?.['mail.thread']
        ? observed(String(mail['mail.thread'].get({model: 'crm.lead', id})?.display_name ?? '').includes(text)) : unavailable,
    queue: ({key}) => crm ? observed(crm.getEntries().some(entry => entry.key === key)) : unavailable,
};
const visibility = Object.create(null);
for (const [label, marker] of Object.entries(markers)) {
    if (!Object.hasOwn(readers, marker.kind)) throw new TypeError('Unknown fixture marker surface.');
    if (!['visited', 'queue'].includes(marker.kind) && (typeof marker.text !== 'string' || !marker.text)) {
        throw new TypeError('Supply a nonempty fixture text marker.');
    }
    visibility[label] = await readers[marker.kind](marker);
}
return {
    document: window.odoo?.__WOWL_DEBUG__?.root?.env?.services.menu ? 'webclient'
        : location.pathname === '/web/login' ? 'login' : 'other',
    owner_active: crm ? crm.ownerActive : null,
    markers: visibility,
};
'''

_BOOT_CACHE_HELPERS = '''
const bootKey = (owner, scope) => ['boot', owner.epoch, scope];
const validResources = urls => Array.isArray(urls) && urls.length && new Set(urls).size === urls.length &&
    urls.every(url => typeof url === 'string' && url.startsWith(`${location.origin}/`));
const publishedBoot = async (owner, scope, onMissing) => {
    const missing = part => {
        onMissing?.(part);
        return null;
    };
    const ready = await withDB('offline_queue', db => read(db, 'scope', s => s.get(bootKey(owner, scope))));
    if (!ready) return missing('published worker readiness record');
    const name = scope === '/odoo' ? 'odoo-sw-cache' : `odoo-sw-cache:${scope}`;
    if (!(await caches.has(name))) return missing('worker cache');
    const cache = await caches.open(name);
    const ownerPrefix = `${location.origin}${params.prefix}${owner.epoch}/`;
    const validShell = manifest => Array.isArray(manifest?.headers) && typeof manifest.html === 'string' &&
        manifest.html.includes(`data-odoo-offline-epoch="${owner.epoch}"`);
    if (ready === true) {
        const manifest = await (await cache.match(`${ownerPrefix}boot/`))?.json().catch(() => null);
        if (!validShell(manifest) || !validResources(manifest.resources)) return missing('worker shell');
        const resourceKey = url => `${ownerPrefix}asset/${encodeURIComponent(url)}`;
        return {cache, name, resourceKey, generation: null, resources: manifest.resources};
    }
    const {generation, registryHash, resources} = ready;
    const isGeneration = value => typeof value === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
    if (!isGeneration(generation) || registryHash !== owner.registryHash || !validResources(resources)) {
        return missing('current worker generation record');
    }
    const prefix = source => `${ownerPrefix}generation/${encodeURIComponent(source)}/`;
    const manifest = await (await cache.match(prefix(generation)))?.json().catch(() => null);
    if (!validShell(manifest) || manifest.epoch !== owner.epoch || manifest.generation !== generation ||
            manifest.scope !== scope || manifest.db !== owner.db || manifest.uid !== owner.uid ||
            manifest.registryHash !== registryHash || !Array.isArray(manifest.resources) ||
            manifest.resources.length !== resources.length || !resources.every((url, i) => url === manifest.resources[i]) ||
            !manifest.html.includes(`data-odoo-offline-generation="${generation}"`)) {
        return missing('worker manifest for the published generation');
    }
    const assets = manifest.assets;
    if (!Array.isArray(assets) || assets.length !== resources.length || !resources.every((url, i) =>
        assets[i]?.url === url && (assets[i].source === undefined || isGeneration(assets[i].source)))) {
        return missing('worker manifest asset inventory');
    }
    const sources = new Map(assets.map(({url, source = generation}) => [url, source]));
    const resourceKey = url => prefix(sources.get(url)) + encodeURIComponent(url);
    return {cache, name, resourceKey, generation, resources};
};
'''

_STORAGE_SNAPSHOT = '''
const result = {
    indexeddb: {available: typeof globalThis.indexedDB?.databases === 'function', observed: false},
    caches: {available: 'caches' in window, observed: false},
};
if (result.indexeddb.available) {
    const groups = new Set(['offline_queue', 'crm_offline', 'webclient_menu', 'offline', 'rpc', 'localization']);
    const databases = (await indexedDB.databases()).filter(({name}) => groups.has(name));
    const inventory = {};
    for (const {name} of databases) {
        inventory[name] = await withDB(name, async db => ({version: db.version, stores: [...db.objectStoreNames]}));
    }
    const journal = inventory.offline_queue && await withDB('offline_queue', async db => {
        if (db.version !== params.journal_version || [...db.objectStoreNames].join(' ') !== params.journal_stores.join(' ')) {
            return null;
        }
        const owner = await read(db, 'scope', s => s.get(activeKey));
        const active = owner?.state === 'active';
        const scope = owner ? await read(db, 'scope', s => s.getAllKeys()) : [];
        const ownerKey = active && [owner.db, owner.uid];
        const prefix = key => IDBKeyRange.bound(key, [...key, []], false, true);
        const queue = active ? await read(db, 'queue', s => s.getAll(prefix(ownerKey))) : [];
        const trace = active ? await read(db, 'trace', s => s.index('owner').getAll(ownerKey)) : [];
        const counter = active ? await read(db, 'counters', s => s.get(ownerKey)) : null;
        const placeholderKey = active && [...ownerKey, owner.epoch];
        const placeholders = active ? await read(db, 'placeholders', s => s.getAllKeys(prefix(placeholderKey))) : [];
        return {
            owner: owner ? project(owner, ['db', 'uid', 'epoch', 'state']) : null,
            boot: (scope ?? []).filter(key => Array.isArray(key) && key[0] === 'boot' && key[1] === owner?.epoch)
                .map(([, , scope]) => scope),
            queue: (queue ?? []).filter(row => matchesOwner(row, owner)).map(row => project(row,
                ['db', 'uid', 'epoch', 'format', 'key', 'journal', 'seq', 'time', 'state', 'reason',
                 'dependency', 'creates', 'attempted'])),
            trace: (trace ?? []).filter(row => matchesOwner(row, owner)).map(row => project(row,
                ['db', 'uid', 'epoch', 'key', 'attempt', 'trace_id', 'span_id', 'startedAt', 'endedAt',
                 'outcome', 'acknowledged'])),
            counter: counter ? project(counter, ['journal', 'seq', 'settled']) : null,
            placeholders: (placeholders ?? []).filter(key => key.length === placeholderKey.length + 1)
                .map(key => key[placeholderKey.length]),
        };
    });
    let crm = [];
    if (journal?.owner?.state === 'active') {
        const {epoch} = journal.owner;
        crm = await withDB('crm_offline', async dbHandle => {
            const prefix = IDBKeyRange.bound([epoch], [epoch, []], false, true);
            const records = await read(dbHandle, 'records', s => s.getAll(prefix));
            return (records ?? []).map(row => ({
                kind: row.key[1] === 'data' ? row.key[3] : row.key[1],
                savedAt: row.savedAt ?? row.snapshotOrder?.at(-1),
            }));
        }) ?? [];
    }
    const legacy = await withDB('offline', async db => {
        const keys = await read(db, 'orm-to-sync', s => s.getAllKeys());
        return {count: keys?.length ?? 0, fixture_keys: (keys ?? []).filter(key => /^crm-gate-[a-z0-9-]+$/.test(key))};
    });
    result.indexeddb = {...result.indexeddb, observed: true, inventory, journal: journal || null, crm, legacy};
}
if (result.caches.available) {
    const names = (await caches.keys()).filter(name => ['odoo-sw-cache', 'odoo-sw-cache:/scoped_app/crm'].includes(name));
    const entries = {};
    for (const name of names) {
        entries[name] = (await (await caches.open(name)).keys()).map(req => {
            const {pathname} = new URL(req.url);
            if (!pathname.startsWith('/.odoo-offline-worker/v1/')) return {url: req.url};
            const [epoch, kind, value, part] = pathname.split('/').slice(3);
            if (kind === 'generation') {
                if (part === '') return {epoch, kind: 'boot', generation: value};
                const url = decodeURIComponent(part);
                if (url.startsWith(`${location.origin}/`)) return {epoch, kind: 'asset', generation: value, url};
                return {epoch, kind, generation: value};
            }
            return {epoch, kind, url: kind === 'asset' ? decodeURIComponent(value) : undefined};
        });
    }
    result.caches = {...result.caches, observed: true, entries};
}
return result;
'''
