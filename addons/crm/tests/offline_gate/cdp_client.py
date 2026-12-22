# Part of Odoo. See LICENSE file for full copyright and licensing details.

from __future__ import annotations

import base64
import fcntl
import hashlib
import hmac
import itertools
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import time
from collections import defaultdict
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from html.parser import HTMLParser
from importlib.metadata import version
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urljoin, urlsplit

import websocket

__all__ = ['ChromeSession', 'DevToolsError', 'Viewport']

_SECRET_FIELD = re.compile(
    r'auth|cookie|csrf|password|passwd|passphrase|credential|secret|token|'
    r'session_?id|api_?key|wrap_?key|private_?key', re.I,
)
_SECRET_VALUE = re.compile(
    r'\b(?:Bearer\s+\S+|Basic\s+[A-Za-z0-9+/=]+|https?://[^/\s]+:[^/\s]+@[^/\s]+|'
    r'(?:AKIA|ASIA)[A-Z0-9]{16}|(?:gh[pousr]_|github_pat_|sk_(?:live|test)_|pk_live_|'
    r'xox[abp]-|AIza|sk-)[\w-]{8,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----)',
    re.I,
)
_HTML_CONFIG = re.compile(
    r'(odoo\s*\.\s*[\w$]*(?:csrf|token|secret)[\w$]*\s*[:=]\s*|'
    r'\b(?:csrf_token|session_id)\s*:\s*)["\'][^"\']*["\']', re.I,
)
_CSRF_INPUT = re.compile(r'''<input\b(?=[^>]*\bname=["']csrf_token["'])[^>]*>''', re.I)
_INPUT_VALUE = re.compile(r'''(\bvalue=)["'][^"']*["']''', re.I)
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

DEPLOY_BUNDLE = re.compile(r'^(/web/assets/)[0-9a-f]+(/web\.assets_web(?:_dark)?(?:\.rtl)?(?:\.autoprefixed)?\.min\.(?:js|css))$')
_EQUALITY_KEY = secrets.token_bytes(32)
_HTML_LEAVES = re.compile(
    r'''(?:\bodoo\s*\.\s*[\w$]*(?:csrf|token|secret)[\w$]*\s*=\s*|'''
    r'''\b(?:csrf_token|session_id)\s*:\s*|'''
    r'''<input\b(?=[^>]*\bname=["']csrf_token["'])[^>]*?\bvalue=)(["'])([^"']*)\1''', re.I,
)
_ASSET_ATTRIBUTE = re.compile(r'''\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))''')


class _HtmlBundleReferences(HTMLParser):
    def __init__(self, text):
        super().__init__(convert_charrefs=False)
        self.offsets = [0, *(match.end() for match in re.finditer(r'\n', text))]
        self.sections = []
        self.feed(text)

    def handle_starttag(self, tag, _attrs):
        attribute = {'script': 'src', 'link': 'href'}.get(tag)
        if attribute is None:
            return
        for match in _ASSET_ATTRIBUTE.finditer(self.get_starttag_text()):
            if match[1].lower() != attribute:
                continue
            slot = match.lastindex
            if DEPLOY_BUNDLE.fullmatch(match[slot]):
                line, column = self.getpos()
                offset = self.offsets[line - 1] + column
                self.sections.append((offset + match.start(slot), offset + match.end(slot), 'asset', match[slot]))


def equality_token(value):
    """Return a run-local equality token without retaining the underlying text."""
    return hmac.digest(_EQUALITY_KEY, value.encode() if isinstance(value, str) else value, 'sha256').hex()


def _unique_json_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        message = 'Duplicate object keys prevent a structural comparison.'
        raise ValueError(message)
    return result


def _parity_json(value, protected=False):
    if isinstance(value, dict):
        return {equality_token(key) if protected or _SECRET_VALUE.search(key) else key:
                _parity_json(item, protected or bool(_SECRET_FIELD.search(key))) for key, item in value.items()}
    if isinstance(value, list):
        return [_parity_json(item, protected) for item in value]
    if isinstance(value, str):
        return equality_token(value)
    return {type(value).__name__: equality_token(json.dumps(value))} if protected and value is not None else value


def _parity_html(text):
    sections = [(m.start(2), m.end(2), 'leaf', equality_token(m[2])) for m in _HTML_LEAVES.finditer(text)]
    sections.extend(_HtmlBundleReferences(text).sections)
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
    return {'kind': 'html', 'parts': tokens}


class ChromeStartupError(RuntimeError):
    """Chrome could not start with its fixture profile or DevTools socket."""


class DevToolsError(RuntimeError):
    def __init__(self, method, code):
        self.method = method
        self.code = code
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


def _safe_url(url, origin, *, parity=False):
    parsed = urlsplit(url)
    path = parsed.path
    if parity and parsed.scheme == 'data':
        return {'inline': True, 'token': equality_token(url)}
    if f'{parsed.scheme}://{parsed.netloc}' != origin:
        return {'other_origin': True, 'scheme': parsed.scheme, **({'token': equality_token(url)} if parity else {})}
    known_path = _ODOO_PATH.fullmatch(path) or (parity and re.fullmatch(r'/(?:bus/|discuss/|\w+/static/)[\w.@%+~/-]+', path))
    return {
        'path': path if known_path and not _SECRET_VALUE.search(unquote(path)) else _digest(path),
        'query': [[key, equality_token(value) if parity else '[redacted]' if _SECRET_FIELD.search(key) else _safe_json(value)]
                  for key, value in parse_qsl(parsed.query, keep_blank_values=True)],
    }


def _safe_json(value):
    if isinstance(value, dict):
        return {key: '[redacted]' if _SECRET_FIELD.search(key) else _safe_json(item)
                for key, item in value.items()}
    if isinstance(value, list):
        return [_safe_json(item) for item in value]
    if isinstance(value, str):
        return '[redacted]' if _SECRET_VALUE.search(value) else _digest(value)
    return value


def _safe_body(text, *, encoded=False, form=False, parity=False):
    if encoded:
        data = base64.b64decode(text)
        return {'kind': 'binary', **({'token': equality_token(data)} if parity else _digest(data))}
    if parity:
        if form:
            return {'kind': 'form', 'value': [[key, equality_token(value)]
                                              for key, value in parse_qsl(text, keep_blank_values=True)]}
        try:
            return {'kind': 'json', 'value': _parity_json(json.loads(text, object_pairs_hook=_unique_json_object))}
        except ValueError:
            if text.lstrip().startswith('<'):
                return _parity_html(text)
            return {'kind': 'text', 'token': equality_token(text)}
    if form:
        return {'kind': 'form', 'value': [
            [key, '[redacted]' if _SECRET_FIELD.search(key) else _safe_json(value)]
            for key, value in parse_qsl(text, keep_blank_values=True)
        ]}
    try:
        return {'kind': 'json', 'value': _safe_json(json.loads(text))}
    except ValueError:
        if not text.lstrip().startswith('<'):
            return {'kind': 'text', **_digest(_SECRET_VALUE.sub('[redacted]', text))}
    sanitized = _HTML_CONFIG.sub(r'\1"[redacted]"', _SECRET_VALUE.sub('[redacted]', text))
    sanitized = _CSRF_INPUT.sub(lambda match: _INPUT_VALUE.sub(r'\1"[redacted]"', match[0]), sanitized)
    shell = _SESSION_INFO.search(sanitized)
    if shell:
        try:
            data, end = json.JSONDecoder().raw_decode(sanitized[shell.end():].lstrip())
        except ValueError:
            return {'kind': 'html', 'observed': False}
        start = len(sanitized) - len(sanitized[shell.end():].lstrip())
        return {'kind': 'html', 'template': _digest(sanitized[:start] + sanitized[start + end:]),
                'session_shape': _safe_json(data)}
    return {'kind': 'html', 'template': _digest(sanitized)}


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
    return str(Path(candidate).resolve(strict=True))


class ChromeSession:
    """Drive a local fixture through a persistent Chrome profile. Browser evidence does not prove commits."""

    def __init__(self, origin, run_dir, *, profile=None, chrome=None, viewport=None, timeout=30):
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
        self.process = self._socket = self._profile_lock = None
        self._generation = 0
        self._network = []
        self._pwa = {}
        self._storage_events = []
        self._errors = []
        self._target_viewport = {}
        self.parity_capture = False
        self._parity_probe = ''
        self.parity_events = []
        self._trace_complete = False
        self._compiles = []
        self._launches = []
        self._versions = {'websocket-client': version('websocket-client')}
        self.page = None

    def __enter__(self):
        return self.start()

    def __exit__(self, *_exc):
        self.close()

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
        except BaseException:
            self._stop(force=True, release=True)
            raise
        return self

    def _start(self):
        port_file = self.profile / 'DevToolsActivePort'
        port_file.unlink(missing_ok=True)
        args = [self.chrome, '--headless', '--no-sandbox', '--disable-dev-shm-usage',
                '--disable-background-networking', '--disable-extensions', '--disable-sync',
                '--disable-breakpad', '--no-crash-upload', '--no-default-browser-check',
                '--no-first-run', '--no-proxy-server', '--password-store=basic',
                '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
                f'--user-data-dir={self.profile}',
                f'--window-size={self.viewport.width},{self.viewport.height}', 'about:blank']
        env = {key: os.environ[key] for key in ('LANG', 'LC_ALL', 'PATH', 'TZ') if key in os.environ}
        temp_dir = self.profile / 'tmp'
        temp_dir.mkdir(mode=0o700, exist_ok=True)
        _private_dir(temp_dir)
        env.update(HOME=str(self.profile), XDG_CONFIG_HOME=str(self.profile),
                   TMPDIR=temp_dir.name, DBUS_SESSION_BUS_ADDRESS='/dev/null')
        self._launches.append({'argv': args, 'cwd': str(self.profile)})
        self.process = subprocess.Popen(
            args, cwd=self.profile, env=env, stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        port, endpoint = self._debug_endpoint(port_file)
        self._socket = websocket.create_connection(
            f'ws://127.0.0.1:{port}{endpoint}', timeout=self.timeout,
            suppress_origin=True, http_no_proxy=['127.0.0.1'],
        )
        self._generation += 1
        self._ids = itertools.count(1)
        self._pending, self._targets, self._sessions, self._requests = {}, {}, {}, {}
        self._page_frames, self._page_contexts = {}, defaultdict(dict)
        self._font_keys, self._font_bodies = {}, defaultdict(set)
        self._capture_failures = defaultdict(set)
        self._versions.update(self._call('Browser.getVersion'))
        self._call('Target.setAutoAttach', self._auto_attach())
        targets = self._call('Target.getTargets')['targetInfos']
        page = next((t['targetId'] for t in targets if t['type'] == 'page' and t['url'] == 'about:blank'), None)
        self.page = self._page_ready(page) if page else self.new_tab()

    def _debug_endpoint(self, port_file):
        until = time.monotonic() + self.timeout
        while time.monotonic() < until and self.process.poll() is None:
            if port_file.is_file():
                parts = port_file.read_text(encoding='ascii').splitlines()
                if len(parts) == 2 and parts[0].isdigit() and re.fullmatch(r'/devtools/browser/[\w-]+', parts[1]):
                    return int(parts[0]), parts[1]
            time.sleep(0.05)
        message = 'Chrome did not open its loopback DevTools socket.'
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
        self._socket.send(json.dumps(message))
        self._pending[ident] = (session, callback)

    def _call(self, method, params=None, session=None):
        replies = []
        self._send(method, params or {}, session, replies.append)
        self._until(lambda: bool(replies), method)
        reply = replies[0]
        if 'error' in reply:
            raise DevToolsError(method, reply['error']['code'])
        return reply.get('result', {})

    def _receive(self, timeout):
        self._socket.settimeout(timeout)
        try:
            message = json.loads(self._socket.recv())
        except websocket.WebSocketTimeoutException:
            return False
        self._dispatch(message)
        return True

    def _until(self, predicate, label):
        deadline = time.monotonic() + self.timeout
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
        elif method.startswith('Network.') and session in self._sessions:
            self._network_event(session, method, params)
        elif method in ('Storage.indexedDBListUpdated', 'Storage.indexedDBContentUpdated',
                         'Storage.cacheStorageListUpdated', 'Storage.cacheStorageContentUpdated'):
            self._storage_event(session, method, params)
        elif method == 'Runtime.exceptionThrown' and session in self._sessions:
            self._errors.append({'target': self._sessions[session], 'timestamp': params['timestamp']})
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
            for key in ('operation', 'epoch', 'request'):
                if key in event:
                    value = event.pop(key)
                    if isinstance(value, str):
                        event[key] = equality_token(value)
            if event.get('scope') not in (None, '/odoo', '/scoped_app/crm'):
                event['scope'] = None
            self.parity_events.append(event)
        elif method == 'Tracing.dataCollected':
            for item in params['value']:
                data = item.get('args', {}).get('data', {})
                if item['name'] == 'v8.compile' and item.get('ph') == 'X' and data.get('url'):
                    self._compiles.append((_safe_url(data['url'], self.origin, parity=True), item['dur'] / 1000))
        elif method == 'Tracing.tracingComplete':
            self._trace_complete = not params.get('dataLossOccurred', False)
        elif session in self._page_frames:
            self._page_event(session, method, params)

    def _set_page_frame(self, session, frame):
        self._page_frames[session] = {'id': frame['id'], 'document': frame['loaderId'],
                                      'url': _safe_url(frame['url'], self.origin)}

    def _page_event(self, session, method, params):
        frame = self._page_frames[session]
        contexts = self._page_contexts[session]
        if method == 'Page.frameNavigated' and 'parentId' not in params['frame']:
            self._set_page_frame(session, params['frame'])
        elif method == 'Page.navigatedWithinDocument' and params['frameId'] == frame['id']:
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
                form = mime.split(';')[0].lower() == 'application/x-www-form-urlencoded'
                if 'postData' in data:
                    row['post'] = _safe_body(data['postData'], form=form, parity=self.parity_capture)
                else:
                    self._network_body('Network.getRequestPostData', request, row, 'post', 'postData', form=form)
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
                if not {'other_origin', 'inline'}.intersection(row['url']) and row.get('status') not in (204, 205, 304) and row['method'] != 'HEAD':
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

    def _network_body(self, method, request, row, field, prop, *, form=False):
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
                row[field] = _safe_body(result[prop], encoded=result.get('base64Encoded', False),
                                        form=form, parity=self.parity_capture)
                if font is not None and row[field]['kind'] == 'binary':
                    self._font_bodies[font].add(row[field]['token'])
        self._send(method, {'requestId': request[1]}, request[0], finish)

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
        self._page_call('Page.addScriptToEvaluateOnNewDocument', {
            'source': '''(() => {
                if (typeof PerformanceObserver === 'undefined' ||
                    !PerformanceObserver.supportedEntryTypes.includes('longtask')) return;
                window.__crmGateLongTasks = [];
                new PerformanceObserver(list => {
                    for (const {startTime, duration} of list.getEntries()) {
                        window.__crmGateLongTasks.push({startTime, duration});
                    }
                }).observe({type: 'longtask', buffered: true});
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
        result = self._page_call('Page.navigate', {'url': self._fixture_url(path)}, target)
        error = result.get('errorText')
        if error:
            return {'loaded': False, 'error': error if re.fullmatch(r'net::ERR_[A-Z_0-9]+', error) else 'navigation failed'}
        return {'loaded': None, 'loader_id': result.get('loaderId'), 'frame_id': result['frameId']}

    def reload(self, *, target=None):
        self._page_call('Page.reload', target=target)

    def evaluate(self, expression, *, target=None):
        """Evaluate a fixture probe in the owned page. The result is not a redacted artifact."""
        result = self._page_call('Runtime.evaluate', {
            'expression': f'(async () => {{ if (location.origin !== {json.dumps(self.origin)}) '
                          f'throw new Error("Wrong origin"); return ({expression}); }})()',
            'awaitPromise': True, 'returnByValue': True,
        }, target)
        if 'exceptionDetails' in result:
            method, code = 'Runtime.evaluate', 'JavaScript exception or wrong origin'
            raise DevToolsError(method, code)
        return result['result'].get('value')

    def wait_for(self, expression, *, target=None, timeout=None):
        deadline = time.monotonic() + (self.timeout if timeout is None else timeout)
        while time.monotonic() < deadline:
            if value := self.evaluate(expression, target=target):
                return value
            time.sleep(0.05)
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

    def mouse(self, points, *, target=None):
        first, *remaining = points
        last = remaining[-1] if remaining else first
        path = [('mouseMoved', first, 0), ('mousePressed', first, 1)]
        path.extend(('mouseMoved', point, 1) for point in remaining)
        path.append(('mouseReleased', last, 0))
        for kind, (x, y), buttons in path:
            pressed = kind != 'mouseMoved'
            self._page_call('Input.dispatchMouseEvent', dict(
                type=kind, x=x, y=y, buttons=buttons, button='left' if pressed else 'none',
                clickCount=int(pressed),
            ), target)

    def click(self, selector, *, target=None):
        self.mouse([self.element_center(selector, target=target)], target=target)

    def touch(self, points, *, target=None):
        first, *remaining = points
        for kind, (x, y) in [('touchStart', first), *(('touchMove', p) for p in remaining)]:
            self._page_call('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y}]}, target)
        self._page_call('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}, target)

    def tap(self, selector, *, target=None):
        self.touch([self.element_center(selector, target=target)], target=target)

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

    def performance(self, *, target=None):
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
            long_tasks: window.__crmGateLongTasks ?? null,
        })''', target=target)
        for resource in page['resources']:
            resource['url'] = _safe_url(resource['url'], self.origin)
        metrics = self._page_call('Performance.getMetrics', target=target)['metrics']
        page['metrics'] = {entry['name']: entry['value'] for entry in metrics}
        page['dom'] = self._page_call('Memory.getDOMCounters', target=target)
        status = Path(f'/proc/{self.process.pid}/status').read_text(encoding='ascii')
        rss = re.search(r'^VmHWM:\s+(\d+) kB', status, re.M)
        page['browser_peak_rss_bytes'] = int(rss[1]) * 1024 if rss else None
        return page

    def pwa(self, action, *, target=None):
        methods = {'manifest': 'Page.getAppManifest', 'state': 'PWA.getOsAppState',
                   'install': 'PWA.install', 'launch': 'PWA.launch'}
        method = methods[action]
        manifest_id = self.origin + '/scoped_app/crm'
        self.evaluate('true', target=target)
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
                    params['installUrlOrBundleUrl'] = manifest_id
                result = self._call(method, params)
        except DevToolsError as error:
            result = {'observed': False, 'supported': error.code != -32601, 'error_code': error.code}
        else:
            result = {'observed': True, 'supported': True, 'result': result}
        self._pwa[action] = result
        return result

    def metadata(self):
        return {
            'versions': dict(self._versions), 'origin': self.origin, 'launches': list(self._launches),
            'viewports': dict(getattr(self, '_target_viewport', {})), 'pwa': dict(self._pwa),
            'device_installation': 'unverified', 'connectivity': 'Use the fixture proxy for real cuts.',
            'acknowledgements': 'Browser replies and journal acknowledgements do not prove database commits.',
            'runtime_exceptions': list(self._errors),
        }

    def close(self):
        self._stop(force=False, release=True)

    def kill(self):
        """Kill only this session's Chrome process and keep its profile."""
        self._stop(force=True, release=False)

    def relaunch(self):
        if self.process is not None:
            self._stop(force=False, release=False)
        return self.start()

    def _storage_probe(self, script, *, target=None, **params):
        return self.evaluate(f'(async (params) => {{ {_IDB_HELPERS} {script} }})({json.dumps(params)})', target=target)

    def storage_snapshot(self, *, target=None):
        """Observe active-owner metadata without exporting cached payloads or keys."""
        snapshot = self._storage_probe(_STORAGE_SNAPSHOT, target=target)
        for entries in snapshot['caches'].get('entries', {}).values():
            for row in entries:
                if 'url' in row:
                    row['url'] = _safe_url(row['url'], self.origin)
        return snapshot

    def boot_inputs(self, scope, *, target=None):
        if scope not in _BOOT_SCOPES:
            message = 'Choose a fixture worker scope.'
            raise ValueError(message)
        return self._storage_probe(_BOOT_CACHE_HELPERS + '''
            const {scope} = params;
            const owner = await withDB('offline_queue', db => read(db, 'scope', s => s.get(activeKey)));
            if (owner?.state !== 'active') return null;
            const boot = await publishedBoot(owner, scope);
            if (!boot) return null;
            const {cache, name, prefix, generation, resources} = boot;
            const present = await Promise.all(resources.map(url => cache.match(prefix + encodeURIComponent(url))));
            if (!present.every(Boolean)) return null;
            return {epoch: owner.epoch, uid: owner.uid, scope, cache: name, generation,
                    resource_count: present.length, assets: resources.map(url => new URL(url).pathname)};
        ''', target=target, scope=scope, prefix=_WORKER_KEY)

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
                    const prefix = [owner.db, owner.uid, owner.epoch];
                    const bounds = IDBKeyRange.bound(prefix, [...prefix, []], false, true);
                    const keys = await read(db, 'records', s => s.getAllKeys(bounds));
                    const counts = await Promise.all((keys ?? []).filter(key => key[4] === 'readiness' && key[5] === scope)
                        .map(key => erase(db, 'records', key)));
                    return counts.reduce((sum, count) => sum + count, 0);
                });
            } else {
                const boot = await publishedBoot(owner, scope);
                if (boot && (generation === null || boot.generation === generation)) {
                    const candidates = boot.resources.filter(url => url.split('?')[0] === asset);
                    const url = boot.resources.includes(asset) ? asset : candidates.length === 1 ? candidates[0] : null;
                    removed = url && await boot.cache.delete(boot.prefix + encodeURIComponent(url));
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

    @contextmanager
    def exhaust_quota(self, *, target=None):
        """Report whether Chromium rejects an IndexedDB write under the fixture quota."""
        self._storage_probe('''
            const opening = indexedDB.open(params.database, 1);
            opening.onupgradeneeded = () => opening.result.createObjectStore('probe');
            (await request(opening)).close();
            return true;
        ''', target=target, database=_QUOTA_DB)
        applied = False
        try:
            try:
                self._page_call('Storage.overrideQuotaForOrigin', {'origin': self.origin, 'quotaSize': 1}, target)
            except DevToolsError as error:
                yield {'observed': False, 'error_code': error.code}
                return
            applied = True
            yield self._storage_probe('''
                return withDB(params.database, async db => {
                    try {
                        const tx = db.transaction('probe', 'readwrite', {durability: 'strict'});
                        await transaction(tx, () => tx.objectStore('probe').put(new Uint8Array(1048576), 1));
                        return {observed: false, error: null, estimate: await navigator.storage.estimate()};
                    } catch (error) {
                        return {observed: error?.name === 'QuotaExceededError', error: error?.name ?? 'AbortError'};
                    }
                });
            ''', target=target, database=_QUOTA_DB)
        finally:
            if self.process is not None and self.process.poll() is None:
                if applied:
                    self._page_call('Storage.overrideQuotaForOrigin', {'origin': self.origin}, target)
                self._storage_probe('return request(indexedDB.deleteDatabase(params.database));',
                                    target=target, database=_QUOTA_DB)

    def _stop(self, *, force, release):
        try:
            if self.process is not None and self.process.poll() is None:
                if self._socket and not force:
                    try:
                        self._call('Browser.close')
                    except (DevToolsError, OSError, ValueError, websocket.WebSocketException):
                        self.process.terminate()
                else:
                    self.process.kill()
                try:
                    self.process.wait(timeout=self.timeout)
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    self.process.wait()
        finally:
            try:
                if self._socket:
                    self._socket.shutdown()
            finally:
                self.process = self._socket = self.page = None
                if release and self._profile_lock is not None:
                    os.close(self._profile_lock)
                    self._profile_lock = None


def _private_file(path, flags):
    return os.open(path, flags | os.O_NOFOLLOW, 0o600)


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

_BOOT_CACHE_HELPERS = '''
const bootKey = (owner, scope) => ['boot', owner.epoch, scope];
const publishedBoot = async (owner, scope) => {
    const ready = await withDB('offline_queue', db => read(db, 'scope', s => s.get(bootKey(owner, scope))));
    const {generation, registryHash, resources} = ready ?? {};
    const name = scope === '/odoo' ? 'odoo-sw-cache' : `odoo-sw-cache:${scope}`;
    if (typeof generation !== 'string' || !generation || registryHash !== owner.registryHash ||
            !Array.isArray(resources) || !resources.length || new Set(resources).size !== resources.length ||
            !(await caches.has(name))) return null;
    const cache = await caches.open(name);
    const prefix = `${location.origin}${params.prefix}${owner.epoch}/generation/${encodeURIComponent(generation)}/`;
    const manifest = await (await cache.match(prefix))?.json().catch(() => null);
    if (!manifest || manifest.epoch !== owner.epoch || manifest.generation !== generation || manifest.scope !== scope ||
            manifest.db !== owner.db || manifest.uid !== owner.uid || manifest.registryHash !== registryHash ||
            !Array.isArray(manifest.resources) || manifest.resources.length !== resources.length ||
            !resources.every((url, i) => url === manifest.resources[i]) || !Array.isArray(manifest.headers) ||
            typeof manifest.html !== 'string' || !manifest.html.includes(`data-odoo-offline-epoch="${owner.epoch}"`) ||
            !manifest.html.includes(`data-odoo-offline-generation="${generation}"`)) return null;
    return {cache, name, prefix, generation, resources};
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
    const journal = databases.some(({name}) => name === 'offline_queue') && await withDB('offline_queue', async db => {
        const owner = await read(db, 'scope', s => s.get(activeKey));
        const active = owner?.state === 'active';
        const scope = active ? await read(db, 'scope', s => s.getAllKeys()) : [];
        const prefix = active && IDBKeyRange.bound([owner.db, owner.uid], [owner.db, owner.uid, []], false, true);
        const queue = active ? await read(db, 'queue', s => s.getAll(prefix)) : [];
        const trace = active ? await read(db, 'trace', s => s.index('owner').getAll([owner.db, owner.uid])) : [];
        const counter = active ? await read(db, 'counters', s => s.get([owner.db, owner.uid])) : null;
        const placeholders = active ? await read(db, 'placeholders', s => s.getAllKeys(prefix)) : [];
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
            placeholders: (placeholders ?? []).map(key => key[2]),
        };
    });
    let crm = [];
    if (journal?.owner?.state === 'active') {
        const {db, uid, epoch} = journal.owner;
        crm = await withDB('crm_offline', async dbHandle => {
            const prefix = IDBKeyRange.bound([db, uid, epoch], [db, uid, epoch, []], false, true);
            const records = await read(dbHandle, 'records', s => s.getAll(prefix));
            return (records ?? []).map(row => ({
                companies: row.key[3], kind: row.key[4] ?? row.key[3],
                id: ['lead', 'history', 'snapshot'].includes(row.key[4]) ? row.key[5] : undefined,
                view: row.key[4] === 'pipeline' ? row.key[6] : undefined,
                team: row.key[4] === 'pipeline' ? row.key[7] : undefined,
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
            const [epoch, kind, value] = pathname.split('/').slice(3);
            return {epoch, kind, url: kind === 'asset' ? decodeURIComponent(value) : undefined};
        });
    }
    result.caches = {...result.caches, observed: true, entries};
}
return result;
'''
