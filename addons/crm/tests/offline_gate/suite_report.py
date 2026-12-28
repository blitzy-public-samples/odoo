# Part of Odoo. See LICENSE file for full copyright and licensing details.

import ast
import asyncio
import csv
import hashlib
import html
import io
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import tokenize
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, suppress
from functools import partial
from importlib import import_module
from importlib.metadata import PackageNotFoundError, version
from itertools import islice, pairwise, product
from pathlib import Path
from string import Formatter
from threading import Event
from urllib.parse import parse_qs, urlsplit
from urllib.request import ProxyHandler, build_opener
from xml.parsers import expat

if __name__ == '__main__':
    guidance = 'For gate options, run: python addons/crm/tests/offline_gate/run_gate.py --help\n'
    if sys.argv[1:] in (['-h'], ['--help']):
        sys.stdout.write(f'usage: python suite_report.py (-h | --help)\n{guidance}')
        raise SystemExit(0)
    sys.stderr.write(f'suite_report.py does not run the gate directly.\n{guidance}')
    raise SystemExit(2)

from fixtures import PIN, FixtureSpec, _filestore_checksum, module_inventory

_MARKER = 'CRM_SUITE_EVIDENCE '
_INIT = 'addons/crm/tests/__init__.py'
_PYTHON_TESTS = frozenset(f'test_crm_offline_{name}' for name in ('guard', 'ledger', 'routes', 'ui'))
_JS_TESTS = frozenset(
    f'addons/crm/static/tests/crm_offline_{name}.test.js'
    for name in ('operations', 'capabilities', 'status', 'chatter', 'quick_create', 'search', 'lost')
) | frozenset(f'addons/web/static/tests/{name}.test.js' for name in (
    'core/offline/offline_journal', 'core/offline/offline_keyed_queue', 'core/offline/offline_scope',
    'core/offline/offline_store_scoping', 'core/network/rpc_cache_provenance', 'webclient/actions/action_button_rpc',
))
_TOUR = 'addons/crm/static/tests/tours/crm_offline_mobile_tour.js'
_ADD_TESTS = _JS_TESTS | {_TOUR} | {f'addons/crm/tests/{name}.py' for name in _PYTHON_TESTS}
_PRESETS = ('desktop', 'mobile')
_LINT_TOOLS = {'eslint': 'TestESLint.test_eslint', 'pylint': 'TestPyLint.test_pylint'}
_LINT_CASES = {'RoutesLinter.test_routes_definition', 'TestTestHoles.test_check_tests', *_LINT_TOOLS.values()}

_HOOT_PROBE = r'''
const OBSERVER = (() => {
    const url = new URL(location.href);
    if (url.origin !== ORIGIN || url.pathname !== '/web/tests' || window.top !== window) return;
    const send = globalThis[BINDING];
    delete globalThis[BINDING];
    const preset = url.searchParams.get('preset');
    const filters = url.searchParams.getAll('id');
    const stringify = JSON.stringify;
    let seq = 0;
    const emit = (kind, fields) => send(stringify({kind, preset, seq: ++seq, ...fields}));
    let main, active, fixtures;
    const skipped = new Set();
    const snapshot = (value, ancestors = new Set(), depth = 0) => {
        if (depth > 24) throw new Error();
        if (value === undefined) return {'$undefined': true};
        if (typeof value === 'function') return {'$function': String(value)};
        if (typeof value === 'bigint') return {'$bigint': String(value)};
        if (typeof value === 'number' && !Number.isFinite(value)) return {'$number': String(value)};
        if (!value || typeof value !== 'object') return value;
        if (ancestors.has(value)) return {'$cycle': true};
        ancestors.add(value);
        const next = (item) => snapshot(item, ancestors, depth + 1);
        let result;
        if (Object.prototype.toString.call(value) === '[object Date]') {
            result = {'$date': Date.prototype.toISOString.call(value)};
        } else if (Array.isArray(value)) {
            result = Array.from(value, next);
        } else if (value instanceof Map || value instanceof Set) {
            result = {'$collection': Array.from(value, next)};
        } else {
            result = Object.fromEntries(Object.keys(value).sort().map((key) => [key, next(value[key])]));
        }
        ancestors.delete(value);
        return result;
    };
    const selected = (id) => {
        const hash = Array.from(id.split('/')[0]).reduce((value, c) => (31 * value + c.charCodeAt(0)) >>> 0, 0);
        return filters.includes(hash.toString(16).padStart(8, '0'));
    };
    emit('begin', {filters});
    return (kind, owner, item) => {
        try {
            if (kind === 'setup') {
                if (active) {
                    const models = Object.entries(owner._models).sort(([a], [b]) => a.localeCompare(b));
                    if (!models.length) return;
                    const surface = stringify(snapshot({
                        models: Object.fromEntries(models.map(([name, model]) => [name, {
                            fields: model._fields, records: Array.from(model), views: Object.entries(model._views),
                            description: model._description, inherit: model._inherit, order: model._order,
                            recName: model._rec_name, parentName: model._parent_name, foldName: model._fold_name,
                            toolbar: model._toolbar, filters: model._filters, computes: model._computes,
                            onChanges: model._onChanges, related: model._related,
                        }])),
                        actions: owner.actions, menus: owner.menus,
                    }));
                    if (surface.length > 524288) throw new Error();
                    fixtures.push(surface);
                }
                return;
            }
            main ??= owner;
            if (main !== owner) return;
            if (kind === 'skip') {
                if (item.config.skip && selected(item.fullName) && !skipped.has(item.fullName)) {
                    skipped.add(item.fullName);
                    emit('skip', {id: item.fullName, reason: 'hoot-skip-tag'});
                }
            } else if (kind === 'start') {
                active = item;
                fixtures = [];
            } else if (kind === 'case' && active === item) {
                const result = item.lastResults;
                emit('case', {id: item.fullName, iteration: item.runCount, result: result.pass ? 'passed' : 'failed',
                    assertions: result.counts.assertion ?? 0, declared: result.expectedAssertions,
                    fixtures});
                active = null;
            } else if (kind === 'end' && !active) {
                const {passed, failed} = owner.reporting;
                emit('end', {passed, failed, seed: owner.config.random() ?? null});
            }
        } catch {
            emit('incomplete', {});
        }
    };
})();
'''

_TRACEPOINTS = {
    'skip': (r'_erase\(job,\s*canEraseParent\s*=\s*false\)\s*\{\s*(?P<site>if)\b', 'this, job'),
    'start': (r'(?P<site>logger\.logTest\(test\))', 'this, test'),
    'case': (r'(?P<site>await)\s+this\._callbacks\.call\(["\']after-post-test["\'],\s*test', 'this, test'),
    'end': (r'(?P<site>await)\s+this\._callbacks\.call\(["\']after-all["\'],\s*this', 'this'),
    'setup': (
        (r'(?P<site>for)\s*\(const model of models\)\s*\{\s*for\s*\(const record of model\)\s*\{'
         r'\s*model\._applyDefaults\(record\)'), 'this',
    ),
}

_INVENTORY = '''
import json

assets = env['ir.qweb']
installed = env['ir.module.module'].search([('state', '=', 'installed')], order='name')
print('CRM_SUITE_EVIDENCE ' + json.dumps({
    'kind': 'inventory',
    'modules': installed.mapped('name'),
    'demo': installed.filtered('demo').mapped('name'),
    'bundles': {name: [asset['url'] for asset in assets._get_asset_content(name)[0]]
                for name in ('web.assets_unit_tests', 'web.assets_tests')},
}))
'''


_PYLINT_PREFLIGHT = '''
import os
import sys

from odoo.tools import parse_version
from odoo.tools.which import which

try:
    import pylint
except ModuleNotFoundError as error:
    if error.name != 'pylint':
        raise
    sys.exit(77)
try:
    executable = which('pylint')
except FileNotFoundError:
    sys.exit(77)
if parse_version(getattr(pylint, '__version__', '0.0.1')) < parse_version('1.7.0'):
    sys.exit(1)
try:
    os.execv(executable, [executable, '--version'])
except OSError:
    sys.exit(1)
'''


def _tool_version(directory, root, env, cancel, name, command):
    log = directory / f'{name}-version.log'
    code, status = None, 'launch failed'
    with log.open('x') as out:
        with suppress(OSError):
            code, status = _run_owned(command, cwd=root, env=env, output=out, cancel=cancel, budget=15)
    evidence = {'command': command, 'log': str(log), 'exit': code, 'status': status}
    _write(directory, f'{name}-version.json', evidence)
    if code == 0:
        with log.open(encoding='utf-8', errors='replace') as out:
            return out.readline(201).strip(), 'passed'
    return None, 'skipped' if name == 'pylint' and code == 77 else 'failed'


def _tool_inventory(directory, fixtures, cancel):
    env = fixtures.environment | {'GIT_OPTIONAL_LOCKS': '0'}
    chrome = shutil.which(env.get('ODOO_BROWSER_BIN') or 'google-chrome', path=env.get('PATH', os.defpath))
    eslint = shutil.which('eslint', path=env.get('PATH', os.defpath))
    commands = {'chrome': [chrome, '--version'] if chrome else None,
                'eslint': [eslint, '--version'] if eslint else None,
                'pylint': [sys.executable, '-B', '-c', _PYLINT_PREFLIGHT]}
    patterns = {'chrome': r'(?:Google Chrome(?: for Testing)?|Chromium) [\d.]+',
                'eslint': r'v[0-9]+\.[0-9]+\.[0-9]+', 'pylint': r'pylint [0-9][a-zA-Z0-9.+-]*'}
    tools = {}
    for name, command in commands.items():
        release, verdict = (_tool_version(directory, fixtures.repository, env, cancel, name, command)
                            if command else (None, 'skipped'))
        if verdict == 'passed' and (not re.fullmatch(patterns[name], release)
                                    or (name == 'eslint' and not release.startswith('v8.'))):
            verdict = 'failed'
        tools[name] = {'verdict': verdict, 'version': release}
    try:
        release = version('websocket-client')
    except PackageNotFoundError:
        tools['websocket-client'] = {'verdict': 'skipped', 'version': None}
    else:
        try:
            websocket = import_module('websocket')
            usable = callable(websocket.create_connection) and issubclass(websocket.WebSocketException, Exception)
        except (ImportError, AttributeError, TypeError):
            usable = False
        tools['websocket-client'] = {'verdict': 'passed' if usable else 'failed', 'version': release}
    return tools


_OBSERVER_FIELDS = {
    'begin': {'filters'}, 'skip': {'id', 'reason'}, 'case': {'id', 'iteration', 'result', 'assertions', 'declared', 'fixtures'},
    'end': {'passed', 'failed', 'seed'},
}
_HOOT_ID = re.compile(r'@[a-z0-9_]+(?:/[^\x00-\x1f\x7f\x80-\x9f\u2028\u2029]+)?')
_SAFE_FILTER = re.compile(r'[0-9a-f]{8}')


def _hoot_id(value):
    return isinstance(value, str) and len(value) <= 1024 and '://' not in value and _HOOT_ID.fullmatch(value)


def _small_integer(value):
    return type(value) is int and 0 <= value <= 1_000_000


def _filter_ids(value):
    return (isinstance(value, list) and 0 < len(value) <= 256
            and all(isinstance(item, str) and _SAFE_FILTER.fullmatch(item) for item in value)
            and len(set(value)) == len(value))


def _observer_event(payload, *, stored=False):
    if not isinstance(payload, dict) or not isinstance(kind := payload.get('kind'), str) or kind not in _OBSERVER_FIELDS:
        return None
    if set(payload) != {'kind', 'seq', 'preset'} | _OBSERVER_FIELDS[kind] or payload['preset'] not in _PRESETS:
        return None
    if not _small_integer(payload['seq']) or payload['seq'] == 0:
        return None
    return _observer_fields(payload, kind, stored)


def _observer_fields(payload, kind, stored):
    if kind == 'begin':
        return payload if _filter_ids(payload['filters']) else None
    if kind == 'end':
        return _observer_end(payload)
    if not _hoot_id(payload['id']):
        return None
    if kind == 'skip':
        return payload if payload['reason'] == 'hoot-skip-tag' else None
    return _observer_case(payload, stored)


def _observer_end(payload):
    seed = payload['seed']
    bounded_seed = ((type(seed) is int and abs(seed) <= 2**53) or
                    (isinstance(seed, str) and re.fullmatch(r'[a-zA-Z0-9_-]{1,32}', seed)))
    return payload if bounded_seed and all(_small_integer(payload[key]) for key in ('passed', 'failed')) else None


def _observer_case(payload, stored):
    if (payload['result'] not in ('passed', 'failed') or '/' not in payload['id']
            or not all(_small_integer(payload[key]) for key in ('iteration', 'assertions', 'declared'))):
        return None
    fixtures = payload['fixtures']
    if not isinstance(fixtures, list) or len(fixtures) > 32:
        return None
    if stored:
        return payload if all(isinstance(item, str) and re.fullmatch(r'[0-9a-f]{64}', item) for item in fixtures) else None
    if not all(isinstance(item, str) and 0 < len(item) <= 524288 for item in fixtures):
        return None
    return payload | {'fixtures': [hashlib.sha256(item.encode()).hexdigest() for item in fixtures]}


def _page_filters(url, origin):
    try:
        address = urlsplit(url)
        query = parse_qs(address.query, keep_blank_values=True, max_num_fields=320)
    except ValueError:
        return None
    if f'{address.scheme}://{address.netloc}' != origin or address.path != '/web/tests' or address.fragment:
        return None
    presets, filters = query.get('preset'), query.get('id')
    if presets not in (['desktop'], ['mobile']) or not _filter_ids(filters):
        return None
    return presets[0], filters


class _PageProbe:
    def __init__(self, socket, origin, stream):
        self.socket, self.origin, self.stream = socket, origin, stream
        self.frame = self.context = None
        self.filters = None
        self.sequence = self.request = 0
        self.replies, self.scripts, self.sites = {}, {}, set()
        self.observer = 'crmObserver_' + secrets.token_hex(16)
        self.binding = 'crmEvidence_' + secrets.token_hex(16)
        self.state = 'new'

    def call(self, method, **params):
        self.request += 1
        request = self.request
        self.socket.send(json.dumps({'id': request, 'method': method, 'params': params}))
        while request not in self.replies:
            self.receive()
            if self.state in ('closed', 'incomplete'):
                message = 'Chrome stopped responding to the observer.'
                raise RuntimeError(message)
        reply = self.replies.pop(request)
        if 'error' in reply:
            message = f'Chrome rejected {method}.'
            raise RuntimeError(message)
        return reply['result']

    def install(self):
        self.call('Page.enable')
        self.frame = self.call('Page.getFrameTree')['frameTree']['frame']['id']
        self.call('Runtime.enable')
        self.call('Runtime.addBinding', name=self.binding)
        source = (_HOOT_PROBE.replace('OBSERVER', self.observer).replace('ORIGIN', json.dumps(self.origin))
                  .replace('BINDING', json.dumps(self.binding)))
        self.call('Page.addScriptToEvaluateOnNewDocument', source=source)
        self.call('Debugger.enable')
        self.instrumentation = self.call('Debugger.setInstrumentationBreakpoint',
                                         instrumentation='beforeScriptExecution')['breakpointId']

    def receive(self):
        message = json.loads(self.socket.recv() or '{}')
        if not message:
            self.state = 'closed' if self.state == 'done' else 'incomplete'
            return
        if 'id' in message:
            self.replies[message['id']] = message
            return
        method, params = message.get('method'), message.get('params', {})
        if method == 'Page.frameNavigated' and 'parentId' not in params['frame']:
            self.frame = params['frame']['id']
            self.filters = _page_filters(params['frame']['url'], self.origin)
        elif method == 'Runtime.executionContextCreated':
            context = params['context']
            if context.get('auxData', {}).get('frameId') == self.frame and context['auxData'].get('isDefault'):
                self.context = context['id'] if context['origin'] == self.origin else None
        elif method == 'Runtime.executionContextsCleared':
            self.context = None
        elif method == 'Debugger.scriptParsed' and params.get('executionContextId') == self.context:
            url = urlsplit(params.get('url', ''))
            if (f'{url.scheme}://{url.netloc}' == self.origin and url.path.startswith('/web/assets/')
                    and Path(url.path).name.startswith('web.assets_unit_tests')):
                self.scripts[params['scriptId']] = params
        elif method == 'Debugger.paused':
            self._breakpoints(params)
        elif method == 'Runtime.bindingCalled' and params.get('name') == self.binding:
            self._capture(params)

    def _breakpoints(self, params):
        try:
            script_id = params.get('data', {}).get('scriptId')
            if script_id not in self.scripts:
                return
            script = self.scripts.pop(script_id)
            source = self.call('Debugger.getScriptSource', scriptId=script_id)['scriptSource']
            for name, (pattern, args) in _TRACEPOINTS.items():
                if name in self.sites:
                    continue
                matches = list(re.finditer(pattern, source))
                if len(matches) != 1:
                    continue
                index = matches[0].start('site')
                line = source.count('\n', 0, index)
                column = len(source[source.rfind('\n', 0, index) + 1:index].encode('utf-16-le')) // 2
                location = {'scriptId': script_id, 'lineNumber': script['startLine'] + line,
                            'columnNumber': column + (0 if line else script['startColumn'])}
                self.call('Debugger.setBreakpoint', location=location,
                          condition=f'void {self.observer}?.({name!r}, {args})')
                self.sites.add(name)
            if self.sites == _TRACEPOINTS.keys():
                self.call('Debugger.removeBreakpoint', breakpointId=self.instrumentation)
        finally:
            self.call('Debugger.resume')

    def _capture(self, params):
        text = params.get('payload')
        if (self.filters is None or self.context is None or params.get('executionContextId') != self.context
                or not isinstance(text, str) or len(text) > 1_048_576):
            self.state = 'incomplete'
            return
        try:
            row = _observer_event(json.loads(text, object_pairs_hook=_json_object))
        except (ValueError, RecursionError):
            row = None
        if (not row or row['seq'] != self.sequence + 1 or row['preset'] != self.filters[0]
                or not self._transition(row)):
            self.state = 'incomplete'
            return
        self.sequence = row['seq']
        self.stream.write(json.dumps(row, ensure_ascii=True, separators=(',', ':')) + '\n')
        self.stream.flush()

    def _transition(self, row):
        kind = row['kind']
        if self.state == 'new' and kind == 'begin' and row['filters'] == self.filters[1]:
            self.state = 'running'
            return True
        if self.state == 'running' and kind in ('case', 'skip', 'end'):
            if kind == 'end':
                if self.sites != _TRACEPOINTS.keys():
                    return False
                self.state = 'done'
            return True
        return False


def _chrome_port(path, process):
    deadline = time.monotonic() + 20
    while process.poll() is None and time.monotonic() < deadline:
        try:
            parts = path.read_text(encoding='ascii').splitlines()
            if len(parts) == 2 and parts[0].isdigit() and 0 < int(parts[0]) < 65536:
                return int(parts[0]), '\n'.join(parts) + '\n'
        except FileNotFoundError:
            pass
        time.sleep(.05)
    message = 'Chrome did not expose a private debugging port.'
    raise RuntimeError(message)


def _blank_socket(port):
    opener = build_opener(ProxyHandler({}))
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        with opener.open(f'http://127.0.0.1:{port}/json/list', timeout=5) as reply:
            pages = [item for item in json.load(reply) if item.get('type') == 'page' and item.get('url') == 'about:blank']
        endpoint = pages[0]['webSocketDebuggerUrl'] if len(pages) == 1 else ''
        if re.fullmatch(rf'ws://127\.0\.0\.1:{port}/devtools/page/[A-Za-z0-9-]+', endpoint):
            return endpoint
        time.sleep(.05)
    message = 'Chrome did not expose the expected new page.'
    raise RuntimeError(message)


def _launch_chrome(directory, chrome, origin, argv, host_network):
    if os.stat('/proc/self/ns/net').st_ino == host_network:
        message = 'Run native Chrome in a private network namespace.'
        raise RuntimeError(message)
    option = '--user-data-dir='
    [profile] = [Path(arg.removeprefix(option)) for arg in argv if arg.startswith(option)]
    scratch = profile / 'p3-tmp'
    scratch.mkdir(mode=0o700)
    env = os.environ | {'TMPDIR': scratch.name, 'CHROME_LOG_FILE': 'chrome_debug.log'}
    if origin is None:
        os.chdir(profile)
        os.execve(chrome, [chrome, *argv], env)
    websocket = import_module('websocket')
    nested = profile / 'p3'
    published = profile / 'DevToolsActivePort'
    args = [option + str(nested) if arg.startswith(option) else arg for arg in argv]
    diagnostics = directory / f'chrome-{os.getpid()}.jsonl'
    with (subprocess.Popen([chrome, *args], stdin=subprocess.DEVNULL, cwd=profile, env=env) as child,
          diagnostics.open('x', encoding='ascii') as out):
        probe = None
        port, contents = _chrome_port(nested / 'DevToolsActivePort', child)
        try:
            with closing(websocket.create_connection(_blank_socket(port), timeout=8, suppress_origin=True,
                                                      http_no_proxy=['127.0.0.1'])) as socket:
                probe = _PageProbe(socket, origin, out)
                probe.install()
                published.write_text(contents, encoding='ascii')
                while child.poll() is None and probe.state not in ('closed', 'incomplete'):
                    with suppress(websocket.WebSocketTimeoutException):
                        probe.receive()
        except (OSError, RuntimeError, ValueError, websocket.WebSocketException) as error:
            if not probe or probe.state not in ('done', 'closed'):
                out.write(json.dumps({'observer': 'disconnected', 'type': type(error).__name__}) + '\n')
            if not published.exists():
                published.write_text(contents, encoding='ascii')
        finally:
            if not probe or probe.state not in ('done', 'closed'):
                out.write(json.dumps({'observer': 'incomplete', 'sites': sorted(probe.sites) if probe else []}) + '\n')
            out.flush()
        return child.wait()


def _observer_launcher(directory, chrome, *, origin):
    launcher = directory / 'chrome-launcher'
    location = str(Path(__file__).resolve().parent)
    host_network = os.stat('/proc/self/ns/net').st_ino
    entry = (f'import sys\nsys.path.insert(0, {location!r})\nfrom pathlib import Path\n'
             'from suite_report import _launch_chrome\n'
             f'raise SystemExit(_launch_chrome(Path({str(directory)!r}), {chrome!r}, {origin!r}, '
             f'sys.argv[1:], {host_network}))\n')
    launcher.write_text(f'#!{sys.executable}\n{entry}', encoding='utf-8')
    launcher.chmod(0o700)
    return str(launcher)


def _git_argv(*args):
    options = ('--no-ext-diff', '--no-textconv') if args[0] == 'diff' else ()
    return ('git', '--no-pager', '--no-optional-locks', args[0], *options, *args[1:])


def _git(repo, *args):
    return subprocess.check_output(_git_argv(*args), cwd=repo, timeout=120)


def _private_dir(run_dir, repository):
    directory = Path(run_dir).absolute()
    if directory.resolve().is_relative_to(Path(repository).resolve()):
        message = 'Keep evidence outside the checkout.'
        raise ValueError(message)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.stat()
    if info.st_uid != os.geteuid() or info.st_mode & 0o077:
        message = 'Use a caller-owned evidence directory with owner-only permissions.'
        raise ValueError(message)
    return directory


def _write(directory, name, value):
    with (directory / name).open('x', encoding='utf-8') as stream:
        json.dump(value, stream, indent=2, sort_keys=True)
        stream.write('\n')


_NATIVE_SUMMARY = re.compile(r"(\d+) failed, (\d+) error\(s\) of (\d+) tests when loading database '([a-z0-9_]+)'")
_PYTHON_ID = re.compile(r'/\w+/tests/(?:\w+/)*\w+\.py:\w+(?:\.\w+)+')
_TEST_LOGGER = re.compile(r'odoo\.addons\.(\w+\.tests\.[\w.]+)')
_CHROME_LOGGER = re.compile(r'odoo\.addons\.web\.tests\.test_js\.\w+\.test_unit_(desktop|mobile)(\.browser)?')
_BUNDLES = ('web.assets_unit_tests', 'web.assets_tests')


def _native_event(log, origin, source=None):
    if not isinstance(log, dict) or not isinstance(log.get('message'), str):
        return None
    message, logger = log['message'], log.get('name')
    if logger == 'odoo.tests.result' and (match := _NATIVE_SUMMARY.fullmatch(message)):
        return {'kind': 'summary', 'failed': int(match[1]), 'errors': int(match[2]),
                'count': int(match[3]), 'database': match[4]}
    if logger == 'odoo.service.server' and re.fullmatch(r'\d+ post-tests in [\d.]+s, \d+ queries', message):
        return {'kind': 'post_tests'}
    if logger == 'odoo.service.server.ThreadedServer' and message == 'Initiating shutdown':
        return {'kind': 'shutdown'}
    if logger == 'odoo.registry' and re.fullmatch(r'Registry loaded in [\d.]+s', message):
        return {'kind': 'registry_loaded'}
    if log.get('levelname') == 'CRITICAL':
        return {'kind': 'critical'}
    if logger == 'odoo.tests.result' and message.startswith('Test suite halted:'):
        return {'kind': 'halted'}
    if origin and isinstance(logger, str) and (browser := _CHROME_LOGGER.fullmatch(logger)):
        return _native_browser(browser[1], bool(browser[2]), message, origin)
    return _native_case(log, message, logger, source)


def _native_case(log, message, logger, source):
    from_result = str(log.get('pathname', '')).endswith('/odoo/tests/result.py')
    if not isinstance(logger, str) or not (module := _TEST_LOGGER.fullmatch(logger)):
        if from_result and re.match(r'skipped (?:setUpClass|tearDownClass) \(odoo\.addons\.', message):
            return {'kind': 'unattributed_test_result'}
        return None
    context = log.get('test')
    if isinstance(context, dict):
        case = context.get('canonical_tag')
    else:
        case = None
    if isinstance(case, str) and re.fullmatch(r':\w+\.\w+', case):
        case = '/' + module[1].replace('.', '/') + '.py' + case
    description = ''
    if from_result and re.fullmatch(r'Starting \w+(?:\.\w+)+ \.\.\.', message):
        event = {'kind': 'python_start'}
    elif from_result and message.startswith('skipped '):
        if not (args := _native_args(log, 2, 'skipped %s : %s')):
            return {'kind': 'unattributed_test_result'}
        description, reason = args
        event = {'kind': 'python_skip', 'reason': _skip_reason(reason)}
    elif log.get('levelname') == 'ERROR' and (failure_kind := re.match(r'(FAIL|ERROR): (?:Subtest )?[\w.]+', message)):
        if not (args := _native_args(log, 3, '%s: %s\n%s')) or args[0] != failure_kind[1]:
            return {'kind': 'unattributed_test_result'}
        failure, description, traceback = args
        event = _native_failure(failure, traceback)
    else:
        return None
    if not isinstance(case, str) or not _PYTHON_ID.fullmatch(case) or len(case) > 512:
        return {'kind': 'unattributed_test_result'}
    if description.startswith('Subtest '):
        match = re.fullmatch(r'Subtest ([\w.]+) (.+)', description, re.DOTALL)
        if not match or match[1].split('.')[-2:] != case.rsplit(':', 1)[1].split('.')[-2:]:
            return {'kind': 'unattributed_test_result'}
        detail = re.sub(r'(?<= at )0x[0-9a-fA-F]+(?=>)', '<address>', match[2])
        if source is not None:
            detail = detail.replace(f'{source}/', '<source>/')
        event['subtest_id'] = hashlib.sha256(detail.encode('utf-8', 'surrogatepass')).hexdigest()
    return event | {'id': case}


def _native_args(log, count, template):
    args = log.get('args')
    if (isinstance(args, list) and len(args) == count and all(isinstance(value, str) for value in args)
            and log['message'] == template % tuple(args)):
        return args
    return None


def _native_failure(failure, traceback):
    event = {'kind': 'python_failure', 'failure': failure}
    if match := re.search(r'^([\w.]+(?:Error|Exception|Failure))(?::|$)', traceback, re.MULTILINE):
        event['exception'] = match[1][:180]
        details = re.sub(r'''(?:/[^/\s:"']+)+/(?=(?:addons|odoo)/)''', '<source>/', traceback[match.start():])
        details = re.sub(r'\b0x[0-9a-f]+\b', '<address>', details)
        event['failure_sha256'] = hashlib.sha256(details.encode('utf-8', 'surrogatepass')).hexdigest()
    return event


def _skip_reason(text):
    if (text in ('please install pylint', 'pylint executable not found in the path')
            or text.startswith('please upgrade pylint to >= ')):
        return 'pylint-unavailable'
    if text == 'eslint tool not found on this system':
        return 'eslint-unavailable'
    for tool, qualifiers in {
        'chrome': ('chrome headless connection', 'chrome executable'), 'websocket-client': ('websocket-client',),
    }.items():
        if any(phrase in text.lower() for phrase in qualifiers):
            return f'{tool}-unavailable'
    return 'native-skip'


def _native_browser(preset, console, message, origin):
    row = {'preset': preset}
    if not console and (match := re.fullmatch(r'Browser version: ((?:Headless)?Chrome/[\d.]+)', message)):
        return row | {'kind': 'chrome_version', 'version': match[1]}
    if not console and (match := re.fullmatch(r'Navigating to: "([^"\s]+)"', message)):
        page = _page_filters(match[1], origin)
        if page and page[0] == preset:
            return row | {'kind': 'navigation', 'filters': page[1]}
    if console:
        first = message.partition('\n')[0].strip()
        if match := re.fullmatch(r'''\[HOOT\]\s+(?:Running test|Test) (["'`])(.+)\1( failed:)?''', first):
            if _hoot_id(match[2]):
                return row | {'kind': 'native_hoot_failure' if match[3] else 'native_hoot_start', 'id': match[2]}
        if match := re.fullmatch(r'\[HOOT\] Passed (\d+) tests \((\d+) assertions, total time: .+\)', first):
            return row | {'kind': 'native_hoot_end', 'passed': int(match[1]), 'failed': 0, 'assertions': int(match[2])}
        if match := re.fullmatch(r'\[HOOT\] Failed (\d+) tests \((\d+) passed, total time: .+\)', first):
            return row | {'kind': 'native_hoot_end', 'failed': int(match[1]), 'passed': int(match[2])}
    return None


def _inventory_event(row):
    return (isinstance(row, dict) and set(row) == {'kind', 'modules', 'demo', 'bundles'} and row['kind'] == 'inventory'
            and all(isinstance(row[key], list) and all(isinstance(name, str) and re.fullmatch(r'\w+', name)
                                                       for name in row[key]) for key in ('modules', 'demo'))
            and isinstance(row['bundles'], dict) and set(row['bundles']) == set(_BUNDLES)
            and all(isinstance(paths, list) and all(isinstance(path, str) and len(path) <= 1024
                    and not re.search(r'://|[\x00-\x1f\x7f]', path) for path in paths) for paths in row['bundles'].values()))


def _diagnostic(row, event):
    logger = row.get('name', '')
    message = row.get('message', '')
    if not isinstance(logger, str) or not isinstance(message, str):
        return None
    if event:
        return event
    if logger == 'odoo.addons.test_lint.tests.test_pylint' and _skip_reason(message) == 'pylint-unavailable':
        return {'logger': logger, 'level': row.get('levelname'), 'reason': 'pylint-unavailable'}
    if ('.browser' in logger or ('.tests.' in logger and re.match(r'Navigating to:|skipped ', message))):
        if row.get('levelname') in ('WARNING', 'ERROR', 'CRITICAL'):
            return {'logger': logger, 'level': row['levelname'], 'diagnostic': 'See native browser test result.'}
        return None
    return {'logger': logger, 'level': row.get('levelname'),
            'message': re.sub(r'[a-zA-Z][\w+.-]*://[^\s"\'<>]+', '<URL>', message[:2000])}


def _startup_diagnostic(line):
    text = line[:2000].decode('utf-8', errors='replace').strip()
    if re.match(r'(?:usage:|odoo-bin:|Traceback |[\w.]*(?:Error|Exception):)', text):
        return _diagnostic({'name': 'native startup', 'message': text}, None)
    return None


def _records(raw, log, *, inventory=False, origin=None, source=None):
    records, errors = [], []
    raw.seek(0)
    with Path(log).open('x', encoding='utf-8') as stream:
        while line := raw.readline(2_000_001):
            if len(line) > 2_000_000:
                while not line.endswith(b'\n') and (line := raw.readline(2_000_001)):
                    pass
                stream.write('{"diagnostic":"Oversized native log record omitted."}\n')
                continue
            try:
                test_inventory = inventory and line.startswith(_MARKER.encode())
                row = json.loads(line.removeprefix(_MARKER.encode()) if test_inventory else line)
                if test_inventory and not _inventory_event(row):
                    errors.append('Invalid native inventory record.')
                    continue
            except (ValueError, RecursionError):
                if inventory and line.startswith(_MARKER.encode()):
                    errors.append('Invalid native inventory record.')
                elif diagnostic := _startup_diagnostic(line):
                    stream.write(json.dumps(diagnostic, ensure_ascii=True) + '\n')
                continue
            if not isinstance(row, dict):
                continue
            event = row if test_inventory else _native_event(row, origin, source)
            if event:
                records.append(event)
            if diagnostic := _diagnostic(row, event):
                stream.write(json.dumps(diagnostic, ensure_ascii=True) + '\n')
    return records, errors


def _browser_records(directory):
    rows, errors = [], []
    for path in sorted(directory.glob('chrome-*.jsonl')):
        sessions = []
        with path.open(encoding='ascii') as stream:
            for line in stream:
                try:
                    row = _observer_event(json.loads(line, object_pairs_hook=_json_object), stored=True)
                except (ValueError, RecursionError):
                    row = None
                if not row:
                    errors.append(f'{path.name}: incomplete or malformed browser observation.')
                    break
                sessions.append(row)
        if (not sessions or sessions[0]['kind'] != 'begin' or sessions[-1]['kind'] != 'end'
                or any(row['seq'] != index or row['preset'] != sessions[0]['preset']
                       or (index not in (1, len(sessions)) and row['kind'] not in ('case', 'skip'))
                       for index, row in enumerate(sessions, 1))):
            errors.append(f'{path.name}: incomplete browser observation sequence.')
        rows.extend(sessions)
    return rows, errors


def _file_addon(path):
    match = re.match(r'/?(?:odoo/)?(?:addons/)?([^/]+)/', path)
    return match[1] if match else ''


def _hash_module(module):
    value = 0
    for char in '@' + module:
        value = (value * 31 + ord(char)) & 0xffffffff
    return f'{value:08x}'


def _unique(mapping, key, value, errors):
    if key in mapping:
        errors.append(f'Duplicate result: {key}')
    else:
        mapping[key] = value


def _lifecycle(records):
    return [row for row in records if row['kind'] in ('post_tests', 'summary', 'shutdown', 'critical', 'halted')]


def _python_evidence(records):
    cases, errors, failures = {}, [], Counter()
    for row in records:
        kind = row['kind']
        if kind == 'unattributed_test_result':
            errors.append('Native runner reported an unattributed test result.')
        if kind == 'python_start':
            _unique(cases, row['id'], {'result': 'passed'}, errors)
        if kind not in ('python_failure', 'python_skip'):
            continue
        key = row['id']
        subtest = f'{key}[subtest:{digest}]' if (digest := row.get('subtest_id')) else None
        if key not in cases or cases[key]['result'] == 'skipped':
            errors.append(f'Native result has no active test: {key}.')
        elif kind == 'python_skip' and subtest:
            cases[key].setdefault('subtest_skips', {})[subtest] = row['reason']
        elif kind == 'python_skip' and cases[key]['result'] == 'passed':
            cases[key].update(result='skipped', reason=row['reason'])
        elif kind == 'python_failure':
            cases[key]['result'] = 'failed'
            signature = [row['failure'], row.get('exception'), row.get('failure_sha256')]
            if subtest:
                signature.append(subtest)
            cases[key].setdefault('failures', []).append(signature)
            failures[row['failure']] += 1
        else:
            errors.append(f'Conflicting native result for {key}.')
    if not cases:
        errors.append('The native Python runner reported no executed cases.')
    if [row['kind'] for row in _lifecycle(records)] != ['post_tests', 'summary', 'shutdown']:
        for row in cases.values():
            if row['result'] == 'passed':
                row['result'] = 'unverified'
    return {'cases': cases, 'collected': sorted(cases), 'failures': dict(failures), 'errors': errors}


def _hoot_evidence(records, browser_rows, modules):
    versions, visits, runs, ends, totals = {}, {}, {}, {}, {}
    starts = {preset: [] for preset in _PRESETS}
    native_failures = {preset: [] for preset in _PRESETS}
    observed = {preset: [] for preset in _PRESETS}
    tests, skips, errors = {}, {}, []
    for row in records:
        kind = row['kind']
        if kind == 'chrome_version':
            _unique(versions, row['preset'], row['version'], errors)
        elif kind == 'navigation':
            _unique(visits, row['preset'], row['filters'], errors)
        elif kind == 'native_hoot_start':
            starts[row['preset']].append(row['id'])
        elif kind == 'native_hoot_failure':
            native_failures[row['preset']].append(row['id'])
        elif kind == 'native_hoot_end':
            _unique(totals, row['preset'], row, errors)
    for row in browser_rows:
        kind, preset = row['kind'], row['preset']
        if kind == 'begin':
            _unique(runs, preset, row['filters'], errors)
        elif kind == 'end':
            _unique(ends, preset, row, errors)
        elif kind == 'skip':
            if row['id'].split('/', 1)[0][1:] in modules:
                _unique(skips, f'{preset}:{row["id"]}', row, errors)
        elif kind == 'case':
            case = {key: value for key, value in row.items() if key not in ('kind', 'seq')}
            observed[preset].append(case)
            _unique(tests, f'{preset}:{case["id"]}#{case["iteration"]}', case, errors)

    counts = Counter((row['preset'], row['id'].split('/', 1)[0][1:]) for row in tests.values())
    expected = {_hash_module(module) for module in modules}
    if versions.keys() != set(_PRESETS) or len(set(versions.values())) != 1:
        errors.append('Both presets must report the same Chrome version.')
    if any(module not in modules for _, module in counts):
        errors.append('The browser ran tests outside the selected modules.')
    for preset in _PRESETS:
        cases = observed[preset]
        if not expected or set(visits.get(preset, ())) != expected or visits.get(preset) != runs.get(preset):
            errors.append(f'{preset}: no matching nonempty module filters in native navigation and the observed page.')
        if starts[preset] != [row['id'] for row in cases] or native_failures[preset] != [
            row['id'] for row in cases if row['result'] == 'failed'
        ]:
            errors.append(f'{preset}: native case order or failures differ from browser observations.')
        outcome = Counter(row['result'] for row in cases)
        if not _hoot_completed(totals.get(preset, {}), ends.get(preset, {}), outcome, cases):
            errors.append(f'{preset}: the observer and native Hoot must complete with the same totals.')
        if 'crm' in modules and not any(row['fixtures'] for row in cases):
            errors.append(f'{preset}: no positive mock setup fingerprints.')
        for module in sorted(modules):
            if not counts[preset, module]:
                errors.append(f'{preset}: no executed Hoot cases for {module}.')
    return {'cases': tests, 'skips': skips, 'filters': visits, 'errors': errors,
            'chrome_versions': versions, 'totals': totals, 'seeds': {preset: end['seed'] for preset, end in ends.items()},
            'counts': {preset: {module: counts[preset, module] for module in sorted(modules)} for preset in _PRESETS}}


def _hoot_completed(native, observer, counts, cases):
    return (bool(cases) and all(native.get(result) == observer.get(result) == counts[result] for result in ('passed', 'failed'))
            and ('assertions' not in native or native['assertions'] == sum(row['assertions'] for row in cases)))


def _skip_set(cases):
    skips = {key: row.get('reason') for key, row in cases.items() if row['result'] == 'skipped'}
    for row in cases.values():
        skips.update(row.get('subtest_skips', {}))
    return skips


def _failure_signature(row):
    if row.get('result') != 'failed':
        return None
    if 'assertions' in row:
        return row['assertions'], row['declared']
    return row.get('failures')


def _cases_diff(baseline, branch, repeat=None):
    common = baseline.keys() & branch.keys()
    missing = sorted(baseline.keys() - branch.keys())
    baseline_failures = sorted(key for key, row in baseline.items() if row['result'] == 'failed')
    repeatable = [key for key in baseline_failures if (signature := _failure_signature(baseline[key])) is not None
                  and _failure_signature((repeat or {}).get(key, {})) == signature]
    decreases, increases, fixtures = {}, {}, {}
    for key in sorted(common):
        before, after = baseline[key], branch[key]
        if 'assertions' not in before or 'assertions' not in after:
            continue
        for field in ('assertions', 'declared'):
            counts = [before[field], after[field]]
            if counts[0] != counts[1]:
                delta = decreases if counts[0] > counts[1] else increases
                delta.setdefault(key, {})[field] = counts
        if before['fixtures'] != after['fixtures']:
            fixtures[key] = {'pin': before['fixtures'], 'branch': after['fixtures']}
    regressions = sorted(key for key in common if baseline[key]['result'] == 'passed' and branch[key]['result'] != 'passed')
    added_failures = sorted(key for key, row in branch.items() if row['result'] == 'failed'
                           and (key not in baseline or _failure_signature(baseline[key]) != _failure_signature(row)))
    pin_skips, branch_skips = _skip_set(baseline), _skip_set(branch)
    skip_changes = sorted(pin_skips.keys() ^ branch_skips.keys())
    unconfirmed = sorted(set(baseline_failures) - set(repeatable))
    verdict = ('failed' if missing or regressions or added_failures or decreases or fixtures or skip_changes else
               'unverified' if unconfirmed else 'passed')
    return {'missing': missing, 'regressions': regressions, 'new_failures': added_failures,
            'skip_changes': skip_changes, 'skips': {'pin': pin_skips, 'branch': branch_skips},
            'expectation_decreases': decreases, 'expectation_increases': increases, 'fixture_changes': fixtures,
            'pin_failures': baseline_failures, 'repeatable_pin_failures': repeatable,
            'unconfirmed_pin_failures': unconfirmed, 'verdict': verdict}


def _test_path(path):
    parts = Path(path).parts
    return 'tests' in parts or path.startswith(('addons/web/static/lib/hoot', 'odoo/tests/'))


def _init_additions(old, new):
    existing = iter(map(ast.dump, ast.parse(old).body))
    expected = next(existing, None)
    additions = []
    for node in ast.parse(new).body:
        if ast.dump(node) == expected:
            expected = next(existing, None)
        else:
            additions.append(node)
    if (expected is not None or len(additions) != len(_PYTHON_TESTS) or not all(
        isinstance(node, ast.ImportFrom) and node.level == 1 and node.module is None and node.lineno == node.end_lineno
        and len(node.names) == 1 and node.names[0].asname is None for node in additions
    )):
        return False
    import_lines = {node.lineno: f'from . import {node.names[0].name}'.encode() for node in additions}
    lines = new.splitlines(keepends=True)
    return ({node.names[0].name for node in additions} == _PYTHON_TESTS
            and all(lines[number - 1].rstrip(b'\r\n') == text for number, text in import_lines.items())
            and b''.join(line for number, line in enumerate(lines, 1) if number not in import_lines) == old)


def _name_status(data):
    fields = iter(data.decode('utf-8', errors='surrogateescape').rstrip('\0').split('\0'))
    for status in fields:
        if status:
            count = 2 if status[0] in 'RC' else 1
            yield status, tuple(next(fields) for _ in range(count))


def _detect_changes(repo, *args, exhaustive):
    command = _git_argv('diff', '--name-status', '-z', '--find-renames', '--find-copies-harder',
                        *(['-l0'] if exhaustive else []), *args)
    result = subprocess.run(command, cwd=repo, capture_output=True, check=True, timeout=120)
    return list(_name_status(result.stdout)), result.stderr.decode(errors='replace').splitlines()


def _changed_path_count(repo, *endpoints):
    return _git(repo, 'diff', '--name-only', '-z', '--no-renames', *endpoints, '--').count(b'\0')


def _pinned_ancestry(repo, revision):
    try:
        merge_bases = _git(repo, 'merge-base', '--all', PIN, revision).decode('ascii').splitlines()
    except subprocess.CalledProcessError as error:
        if error.returncode != 1:
            raise
        merge_bases = []
    if merge_bases == [PIN]:
        return None

    merge_base = min(merge_bases, default=None)
    counts = {}
    if merge_base is not None:
        counts = {'pin_to_merge_base': _changed_path_count(repo, PIN, merge_base),
                  'merge_base_to_revision': _changed_path_count(repo, merge_base, revision)}
    return {'verdict': 'failed', 'reason': 'The branch does not descend from the pinned commit. '
                                          'Use a checkout based on the pin.',
            'pin': PIN, 'revision': revision, 'merge_base': merge_base, 'merge_base_count': len(merge_bases),
            'changed_path_counts': counts}


def _protected_surface(repo, revision):
    if ancestry := _pinned_ancestry(repo, revision):
        return ancestry
    preliminary = list(_name_status(_git(repo, 'diff', '--name-status', '-z', '--no-renames', PIN, revision)))
    changes, diagnostics = _detect_changes(repo, PIN, revision, exhaustive=len(preliminary) <= len(_NEW) + len(_UPDATES))
    new_test_paths = _ADD_TESTS | {path for path in _NEW if path.startswith('addons/crm/tests/offline_gate/')}
    findings = [dict(status=status, paths=paths) for status, paths in changes if any(
        (path.endswith('/__manifest__.py') or _test_path(path))
        and not ((status == 'A' and path in new_test_paths) or (status == 'M' and path == _INIT))
        for path in paths)]
    try:
        init_ok = _init_additions(_git(repo, 'show', f'{PIN}:{_INIT}'), _git(repo, 'show', f'{revision}:{_INIT}'))
    except SyntaxError:
        init_ok = False
    missing = sorted(_ADD_TESTS - {paths[0] for status, paths in changes if status == 'A'})
    verdict = 'failed' if not init_ok or findings or missing else ('unverified' if diagnostics else 'passed')
    return {'verdict': verdict, 'init_imports_only': init_ok, 'protected_changes': findings,
            'missing_new_tests': missing, 'copy_detection_diagnostics': diagnostics}


def _bundle_diff(before, after, required, allowed):
    added = Counter(after) - Counter(before)
    removed = Counter(before) - Counter(after)
    unplanned = sorted(path for path, count in added.items() if path not in allowed or path in before or count != 1)
    return {'added': sorted(added.elements()), 'removed': sorted(removed.elements()), 'unplanned': unplanned,
            'unchanged_order': before == [path for path in after if path not in added or path in before],
            'missing_planned': sorted(required - added.keys())}


def _inventory_diff(pin, branch, selected):
    absent = {side: sorted(set(selected) - set(inventory.get('modules', ())))
              for side, inventory in [('pin', pin), ('branch', branch)]}
    if not pin or not branch or any(not inventory.get('bundles', {}).get(name)
                                     for inventory in (pin, branch) for name in _BUNDLES):
        return {'verdict': 'unverified', 'missing_modules': absent, 'bundles': {}}
    source_paths = {path for path in _NEW if '/static/src/' in path}
    delta = {}
    for name, required in zip(_BUNDLES, (_JS_TESTS, {_TOUR}), strict=True):
        before, after = pin['bundles'][name], branch['bundles'][name]
        required_urls = {'/' + path.removeprefix('addons/') for path in required}
        allowed = required_urls | {'/' + path.removeprefix('addons/') for path in source_paths}
        delta[name] = _bundle_diff(before, after, required_urls, allowed)
    same_install = all(pin[key] == branch[key] for key in ('modules', 'demo'))
    unchanged = all(row['unchanged_order'] and not (row['missing_planned'] or row['unplanned'] or row['removed'])
                    for row in delta.values())
    verdict = 'passed' if same_install and unchanged and not any(absent.values()) else 'failed'
    return {'verdict': verdict, 'missing_modules': absent, 'same_install': same_install, 'bundles': delta}


_NATIVE_BUDGET = 90 * 60
_NATIVE_LOOPBACK = '127.0.0.1'
_NATIVE_TMPDIR = '/mnt'


def _run_owned(command, *, cwd, env, output, cancel, budget, stdin=None, error=subprocess.STDOUT,
               namespace_channel=None, record_launch=None):
    if cancel.is_set():
        return None, 'cancelled'
    descriptors = () if namespace_channel is None else (namespace_channel,)
    if record_launch is not None:
        record_launch(command)
    deadline = time.monotonic() + budget
    with subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL if stdin is None else stdin,
                          stdout=output, stderr=error, start_new_session=True, pass_fds=descriptors) as child:
        try:
            while child.poll() is None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return None, 'timed out'
                if cancel.wait(min(.1, remaining)):
                    return None, 'cancelled'
            return child.returncode, 'exited'
        finally:
            if namespace_channel is not None:
                child.kill()
            else:
                if child.returncode is None:
                    with suppress(ProcessLookupError):
                        os.killpg(child.pid, signal.SIGTERM)
                    with suppress(subprocess.TimeoutExpired):
                        child.wait(3)
                with suppress(ProcessLookupError):
                    os.killpg(child.pid, signal.SIGKILL)
            child.wait()


def _enter_native_network(channel, port, scratch, command):
    ip = shutil.which('ip', path=os.environ.get('PATH', os.defpath) + ':/usr/sbin:/sbin') or 'ip'
    subprocess.run([ip, 'link', 'set', 'lo', 'up'], check=True)
    subprocess.run(['mount', '--bind', '--', scratch, _NATIVE_TMPDIR], check=True)
    with socket.socket(fileno=channel) as pipe, socket.socket() as listener:
        listener.bind((_NATIVE_LOOPBACK, port))
        listener.listen()
        socket.send_fds(pipe, [b'P'], [listener.fileno()])
    with subprocess.Popen(command, env=os.environ | {'TMPDIR': _NATIVE_TMPDIR}) as driver:
        while True:
            pid, status = os.wait()
            if pid == driver.pid:
                driver.returncode = os.waitstatus_to_exitcode(status)
                return driver.returncode if driver.returncode >= 0 else 128 - driver.returncode


_NATIVE_NETWORK_ENTRY = (
    'import sys\n'
    'sys.path.insert(0, sys.argv[1])\n'
    'from suite_report import _enter_native_network\n'
    'raise SystemExit(_enter_native_network(int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], sys.argv[5:]))\n'
)
_NATIVE_ISOLATION = ('unshare', '--user', '--map-current-user', '--net', '--pid', '--mount-proc', '--fork', '--kill-child')


async def _relay_stream(reader, writer):
    while chunk := await reader.read(65536):
        writer.write(chunk)
        await writer.drain()
    writer.write_eof()


async def _relay_native_postgres(reader, writer, port):
    upstream = None
    try:
        remote, upstream = await asyncio.open_connection(_NATIVE_LOOPBACK, port)
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(_relay_stream(reader, upstream))
            tasks.create_task(_relay_stream(remote, writer))
    except* OSError:
        pass
    finally:
        writer.close()
        if upstream is not None:
            upstream.close()


async def _serve_native_postgres(pipe, port, stopped):
    _, descriptors, _, _ = socket.recv_fds(pipe, 1, 1, flags=socket.MSG_CMSG_CLOEXEC)
    if not descriptors:
        return False
    with socket.socket(fileno=descriptors[0]) as listener:
        async with await asyncio.start_server(partial(_relay_native_postgres, port=port), sock=listener):
            await stopped.wait()
    return True


def _run_native(command, scratch, *, pg_port, env, **options):
    temporary = Path(env.get('TMPDIR') or scratch).resolve(strict=True)
    parent, child = socket.socketpair()
    with parent, child, asyncio.Runner() as runner, ThreadPoolExecutor(max_workers=1) as worker:
        loop = runner.get_loop()
        stopped = asyncio.Event()
        relay = worker.submit(runner.run, _serve_native_postgres(parent, pg_port, stopped))
        entry = [*_NATIVE_ISOLATION, sys.executable, '-B', '-c', _NATIVE_NETWORK_ENTRY,
                 str(Path(__file__).resolve().parent), str(child.fileno()), str(pg_port), str(temporary), *command]
        try:
            code, status = _run_owned(entry, env=env, namespace_channel=child.fileno(), **options)
        finally:
            child.close()
            loop.call_soon_threadsafe(stopped.set)
            ready = relay.result()
        if status == 'exited' and not ready:
            return code, 'could not start its private network'
        return code, status


def _native_evidence_argv(command):
    args = iter(map(os.fsdecode, command))
    for arg in args:
        flag, separator, _ = arg.partition('=')
        if flag.startswith('-w') and flag != '-w':
            yield '-w<redacted>'
        elif flag == '-w' or (flag.startswith('--') and len(flag) > 2
                              and any(option.startswith(flag) for option in ('--db_password', '--smtp-password'))):
            if separator:
                yield f'{flag}=<redacted>'
            else:
                yield flag
                if next(args, None) is not None:
                    yield '<redacted>'
        else:
            yield arg


def _run_command(directory, fixtures, label, source, database, args, *, statement=None, cancel=None, observe=False,
                 native_limit=None):
    budget, native_cancel = native_limit if native_limit is not None else (_NATIVE_BUDGET, None)
    cancel = cancel if cancel is not None else native_cancel
    config = directory / f'{label}-logging.json'
    formatter = {'()': 'odoo.logging.JSONFormatter'}
    if '--test-enable' in args:
        formatter['additional_record_keys'] = ['args']
    _write(directory, config.name, {
        'version': 1,
        'formatters': {'json': formatter},
        'handlers': {'stderr': {'class': 'logging.StreamHandler', 'formatter': 'json'}},
        'root': {'level': 'INFO', 'handlers': ['stderr']},
    })
    command = fixtures.odoo_command(database, *args, '--log-config', str(config), source=source,
                                    shell=statement is not None)
    test_env = {'PYTHONDONTWRITEBYTECODE': '1', 'ODOO_TEST_FAILURE_RETRIES': '0', 'PYTHONHASHSEED': '148',
                'GIT_OPTIONAL_LOCKS': '0'}
    env = fixtures.environment | test_env
    origin = f'http://127.0.0.1:{fixtures.http_port}'
    browser_dir = None
    if '--test-enable' in args and (chrome := shutil.which(env.get('ODOO_BROWSER_BIN') or 'google-chrome',
                                                         path=env.get('PATH', os.defpath))):
        browser_dir = directory / f'{label}-browser'
        browser_dir.mkdir(mode=0o700)
        env['ODOO_BROWSER_BIN'] = _observer_launcher(browser_dir, chrome, origin=origin if observe else None)
    log = directory / f'{label}.log'
    facts = {'command': list(_native_evidence_argv(command)), 'effective_command': None,
             'cwd': str(source), 'log': str(log), 'budget_seconds': budget,
             'test_environment': test_env, 'isolation': _NATIVE_ISOLATION,
             'postgres_relay': {'host': _NATIVE_LOOPBACK, 'port': fixtures.pg_port}, 'namespace_tmpdir': _NATIVE_TMPDIR,
             'browser_evidence': str(browser_dir) if observe and browser_dir else None}

    def record_launch(argv):
        facts['effective_command'] = list(_native_evidence_argv(argv))
        _write(directory, f'{label}-command.json', facts)

    with tempfile.TemporaryFile(dir=directory) as raw:
        stdin = None
        if statement is not None:
            statement_path = directory / f'{label}.in'
            statement_path.write_text(statement, encoding='utf-8')
            stdin = statement_path.open('rb')
        try:
            code, status = _run_native(command, directory, pg_port=fixtures.pg_port, cwd=source, env=env,
                                       output=raw, cancel=cancel or Event(), budget=budget, stdin=stdin,
                                       record_launch=record_launch)
        except OSError as error:
            raw.write(json.dumps({'name': 'harness', 'message': f'Cannot start Odoo: {type(error).__name__} ({error.errno}).'}).encode() + b'\n')
            code, status = None, 'launch failed'
        finally:
            if stdin is not None:
                stdin.close()
            rows, errors = _records(raw, log, inventory=statement is not None, origin=origin if observe else None,
                                    source=source)
    if facts['effective_command'] is None:
        _write(directory, f'{label}-command.json', facts)
    if status == 'could not start its private network':
        errors.append(f'{label}: Odoo could not start its private network.')
    elif status != 'exited':
        errors.append(f'{label}: Odoo {status}.')
    outcome = facts | {'exit': code, 'status': status, 'errors': errors}
    _write(directory, f'{label}-outcome.json', outcome)
    return rows, outcome


def _native_completion(records, run, database, count, observed_failures):
    events = _lifecycle(records)
    if [row['kind'] for row in events] != ['post_tests', 'summary', 'shutdown'] or not count:
        return ['Expected a positive, uninterrupted native test completion.']
    summary = events[1]
    failures = summary['failed'] + summary['errors']
    if (summary['database'] != database or summary['count'] != count
            or (summary['failed'], summary['errors']) != (observed_failures.get('FAIL', 0), observed_failures.get('ERROR', 0))
            or run['status'] != 'exited' or run['exit'] != int(bool(failures))):
        return ['Native test summary, observed results and exit status disagree.']
    return []


def _inventory(directory, fixtures, label, source, database, cancel):
    rows, run = _run_command(directory, fixtures, f'{label}-inventory', source, database,
                             ('--no-http',), statement=_INVENTORY, cancel=cancel)
    inventories = [row for row in rows if row['kind'] == 'inventory']
    if len(inventories) != 1 or run['exit'] != 0 or run['errors']:
        run['errors'].append('No complete module and asset inventory.')
        return {}, run
    return inventories[0], run


def _fixture_transfer(directory, fixtures, program, database, archive, cancel):
    dump = program == 'pg_dump'
    args = ('-Fc', '--no-owner') if dump else ('--exit-on-error', '--no-owner')
    command = [*fixtures._pg_command, program, '--no-password', '-d', database, *args]
    label = f'{database}-{program}'
    _write(directory, f'{label}-command.json', {'command': command, 'archive': str(archive), 'budget_seconds': 600})
    with (directory / f'{label}.log').open('xb') as log, archive.open('xb' if dump else 'rb') as data:
        code, status = _run_owned(command, cwd=directory, env=fixtures.environment | {'GIT_OPTIONAL_LOCKS': '0'}, output=data if dump else log,
                                  error=log, stdin=None if dump else data, cancel=cancel, budget=600)
    if code != 0:
        raise RuntimeError(f'{program} {status} ({code}); see {label}.log.')


def _initialized(rows, run):
    relevant = [row['kind'] for row in rows if row['kind'] in ('registry_loaded', 'shutdown', 'critical')]
    return run['exit'] == 0 and not run['errors'] and relevant == ['registry_loaded', 'shutdown']


def _common_fixture(directory, fixtures, source, selected, cancel):
    database = fixtures._new_database('p3_seed')
    rows, run = _run_command(directory, fixtures, 'p3-seed-install', source, database,
                             ('-i', ','.join(selected), '--with-demo', '--stop-after-init', '--no-http'), cancel=cancel)
    if not _initialized(rows, run):
        message = 'Pinned fixture installation did not complete; see p3-seed-install.log.'
        raise RuntimeError(message)
    inventory, _ = _inventory(directory, fixtures, 'p3-seed', source, database, cancel)
    if not set(selected) <= set(inventory.get('modules', ())):
        message = 'Pinned fixture is missing selected modules; see p3-seed-inventory.log.'
        raise RuntimeError(message)
    archive = directory / 'fixture.dump'
    _fixture_transfer(directory, fixtures, 'pg_dump', database, archive, cancel)
    filestore = fixtures._data_dir() / 'filestore' / database
    with archive.open('rb') as stream:
        checksum = hashlib.file_digest(stream, 'sha256').hexdigest()
    fixture = {'database': database, 'dump_sha256': checksum, 'filestore': _filestore_checksum(filestore),
               'modules': inventory['modules'], 'demo': inventory['demo']}
    _write(directory, 'fixture.json', fixture)
    return fixture


def _restore_fixture(directory, fixtures, label, fixture, cancel):
    database = fixtures._new_database(label)
    _fixture_transfer(directory, fixtures, 'pg_restore', database, directory / 'fixture.dump', cancel)
    filestores = fixtures._data_dir() / 'filestore'
    if (source := filestores / fixture['database']).is_dir():
        shutil.copytree(source, filestores / database)
    if _filestore_checksum(filestores / database) != fixture['filestore']:
        message = 'Restored suite fixture has a different filestore.'
        raise RuntimeError(message)
    return database


def _run_side(directory, fixtures, label, source, selected, cancel, fixture, *, update=False, browser=None):
    database = _restore_fixture(directory, fixtures, label, fixture, cancel)
    side = {'database': database, 'fixture_sha256': fixture['dump_sha256'], 'inventory': {},
            'python': {'cases': {}, 'collected': [], 'errors': []},
            'hoot': {'cases': {}, 'skips': {}, 'errors': []}, 'runs': {}}
    if update:
        rows, run = _run_command(directory, fixtures, f'{label}-update', source, database,
                                 ('-u', 'crm', '--stop-after-init', '--no-http'), cancel=cancel)
        side['runs']['update'] = run
        if not _initialized(rows, run):
            run['errors'].append('Branch fixture initialization did not complete.')
            return side
    inventory, config_run = _inventory(directory, fixtures, label, source, database, cancel)
    side['inventory'], side['runs']['inventory'] = inventory, config_run
    if not inventory or any(inventory[key] != fixture[key] for key in ('modules', 'demo')):
        config_run['errors'].append('Restored fixture inventory differs from the pinned seed.')
        return side
    python_tags = (
        *(f'/{module}' for module in selected),
        '-hoot',
        '-/crm:TestCrmOfflineMobile.test_mobile_375x667',
        '-/crm:TestCrmOfflineMobile.test_mobile_412x915',
        '-/crm:TestCrmOfflineMobile.test_pending_preview_space_and_touch',
    )
    common = ('--test-enable', '--stop-after-init', '--log-level=test')
    python_rows, python_run = _run_command(directory, fixtures, f'{label}-python', source, database,
                                           ('--test-tags', ','.join(python_tags), *common), cancel=cancel)
    python = _python_evidence(python_rows)
    python_run['errors'] += _native_completion(python_rows, python_run, database, len(python['collected']),
                                                python['failures'])
    side['python'], side['runs']['python'] = python, python_run
    if browser is not None:
        side['hoot'].update(browser)
    if python_run['errors'] or python['errors'] or browser is not None:
        return side
    assets = inventory['bundles']['web.assets_unit_tests']
    actual = {_file_addon(path) for path in assets if path.endswith('.test.js')}
    expected = {module for module in selected if any(
        next((source / root / module / 'static/tests').rglob('*.test.js'), None) is not None
        for root in ('addons', 'odoo/addons')
    )}
    hoot_tags = ','.join(f'/{module}:{cls}.{method}' for module in selected
                         for cls, method in [('WebSuite', 'test_unit_desktop'), ('MobileWebSuite', 'test_unit_mobile')])
    browser_rows, browser_run = _run_command(directory, fixtures, f'{label}-hoot', source, database,
                                            ('--test-tags', hoot_tags, *common), cancel=cancel, observe=True)
    if browser_run['browser_evidence']:
        observed, observation_errors = _browser_records(Path(browser_run['browser_evidence']))
    else:
        observed, observation_errors = [], ['No Chrome observer configured.']
    hoot = _hoot_evidence(browser_rows, observed, (set(selected) & actual) | expected)
    hoot['errors'] += observation_errors
    native = _python_evidence(browser_rows)
    browser_run['errors'] += native['errors'] + _native_completion(
        browser_rows, browser_run, database, len(native['collected']),
        native['failures'],
    )
    side['hoot'], side['runs']['hoot'] = hoot, browser_run
    return side


def _side_errors(side):
    return [*side['python']['errors'], *side['hoot']['errors'],
            *(error for run in side['runs'].values() for error in run['errors'])]


def _lint_execution(side, tools):
    cases = {key.rsplit(':', 1)[-1]: row for key, row in side['python']['cases'].items()
             if key.startswith('/test_lint/')}
    evidence = {name: cases.get(name, {'result': 'not run'}) for name in sorted(_LINT_CASES)}
    for tool, name in _LINT_TOOLS.items():
        prerequisite = tools.get(tool, {})
        if evidence[name]['result'] == 'not run' and prerequisite.get('verdict') == 'skipped':
            evidence[name] = {'result': 'skipped', 'reason': f'{tool}-unavailable'}
    skipped = {name for name, row in evidence.items()
               if row['result'] == 'skipped' and row.get('reason') in ('eslint-unavailable', 'pylint-unavailable')}
    complete = all(row['result'] in ('passed', 'failed') for name, row in evidence.items() if name not in skipped)
    return {'verdict': ('skipped' if skipped else 'passed') if complete else 'unverified', 'cases': evidence}


def _browser_environment(sides, chrome_version):
    version_suffix = chrome_version.rsplit(' ', 1)[-1]
    versions = {label: side['hoot']['chrome_versions'] for label, side in sides.items()}
    seeds = {label: side['hoot']['seeds'] for label, side in sides.items()}
    same = all(set(releases) == set(_PRESETS) and all(release.endswith('/' + version_suffix)
                                                     for release in releases.values()) for releases in versions.values())
    same = same and all(seed == seeds['pin'] for seed in seeds.values())
    return {'verdict': 'passed' if same else 'failed', 'chrome_versions': versions, 'seeds': seeds}


def _classes_diff(pin, branch):
    def classes(side):
        return {test.rsplit('.', 1)[0] for test in side['python']['collected']}

    before, after = classes(pin), classes(branch)
    removed = sorted(before - after)
    added = sorted(after - before)
    allowed = {f'/crm/tests/{name}.py' for name in _PYTHON_TESTS}
    unexpected = [name for name in added if name.split(':', 1)[0] not in allowed]
    absent = sorted(allowed - {name.split(':', 1)[0] for name in after})
    return {'verdict': 'failed' if removed or unexpected or absent else 'passed',
            'added': added, 'removed': removed, 'unplanned': unexpected, 'missing_new': absent}


def _browser_cases(side):
    return side['hoot']['cases'] | {f'{key}#skip': row | {'result': 'skipped'}
                                  for key, row in side['hoot']['skips'].items()}


def _browser_prerequisite(tools, browser):
    checks = ([browser] if browser is not None else []) + [tools[name] for name in ('chrome', 'websocket-client')]
    for verdict in ('failed', 'unverified', 'skipped'):
        for check in checks:
            if check['verdict'] == verdict:
                return {'reason': 'Native Chrome or its CDP transport is unavailable.', **check}
    return None


def run_p3(run_dir, fixtures, *, browser=None, lint=None, cancel=None):
    """Compare the native regression suites in fresh databases.

    :param run_dir: Private directory for commands, logs and results.
    :param fixtures: Owner of the databases and source trees.
    :param browser: Non-pass browser prerequisite verdict, if supplied by the launcher.
    :param lint: Launcher prerequisite verdicts keyed by lint tool name.
    :param cancel: Event that stops the active native process group.
    :return: The verdict and any native comparisons and evidence paths collected.
    """
    cancel = cancel or Event()
    directory = _private_dir(run_dir, fixtures.repository)
    revision = _git(fixtures.repository, 'rev-parse', 'HEAD').decode().strip()
    result = {'baseline_commit': PIN, 'branch_commit': revision}

    def finish(**values):
        _write(directory, 'p3.json', result | values)
        return result | values

    if ancestry := _pinned_ancestry(fixtures.repository, revision):
        return finish(verdict='failed', checks={'pinned_ancestry': ancestry},
                      reason='The branch does not descend from the pinned commit.')
    before = _git(fixtures.repository, 'status', '--porcelain=v1', '--untracked-files=normal')
    if before:
        return finish(verdict='unverified', reason='The branch checkout was not clean at a fixed revision.')
    index = _snapshot(fixtures.repository)
    tools = _tool_inventory(directory, fixtures, cancel)
    for name, check in (lint or {}).items():
        if check['verdict'] != 'passed':
            tools[name] = tools.get(name, {}) | check
    result['tools'] = {label: tools for label in ('pin', 'branch')}
    browser = _browser_prerequisite(tools, browser)
    if cancel.is_set():
        return finish(verdict='unverified', reason='P3 was cancelled before fixture execution.')
    missing = sorted(name for name, tool in tools.items() if tool['verdict'] == 'skipped')
    if missing:
        result['missing_prerequisites'] = missing
    source = fixtures.export_pin()
    selection = module_inventory(source, FixtureSpec(preset='dependents'))
    selected = sorted(set(selection['selected']) | {'crm', 'web', 'mail', 'test_lint'})
    result.update(modules=selected, excluded_modules=selection['excluded'])
    try:
        fixture = _common_fixture(directory, fixtures, source, selected, cancel)
        result['fixture'] = fixture
        pin = _run_side(directory, fixtures, 'p3_pin', source, selected, cancel, fixture, browser=browser)
        result['pin'] = pin
        if errors := _side_errors(pin):
            return finish(verdict='unverified', evidence_errors={'pin': errors})
        branch = _run_side(directory, fixtures, 'p3_branch', fixtures.repository, selected, cancel, fixture,
                           update=True, browser=browser)
        result['branch'] = branch
        if errors := _side_errors(branch):
            return finish(verdict='unverified', evidence_errors={'branch': errors})
        repeat = None
        outcomes = [*pin['python']['cases'].values(), *pin['hoot']['cases'].values()]
        if any(row['result'] == 'failed' for row in outcomes):
            repeat = _run_side(directory, fixtures, 'p3_pin_repeat', source, selected, cancel, fixture, browser=browser)
            result['pin_repeat'] = repeat
            if errors := _side_errors(repeat):
                return finish(verdict='unverified', evidence_errors={'pin_repeat': errors})
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        return finish(verdict='unverified', reason=f'{type(error).__name__} during native fixture execution.',
                      detail=str(error) if type(error) is RuntimeError else None)
    protected = _protected_surface(fixtures.repository, revision)
    inventory = _inventory_diff(pin['inventory'], branch['inventory'], selected)
    classes = _classes_diff(pin, branch)
    python = _cases_diff(pin['python']['cases'], branch['python']['cases'], repeat['python']['cases'] if repeat else None)
    hoot = browser or _cases_diff(_browser_cases(pin), _browser_cases(branch), _browser_cases(repeat) if repeat else None)
    sides = {'pin': pin, 'branch': branch}
    if repeat:
        sides['pin_repeat'] = repeat
    lint_arms = {label: _lint_execution(side, tools) for label, side in sides.items()}
    lint_states = [tools[name] for name in _LINT_TOOLS] + list(lint_arms.values())
    lint_verdict = next((status for status in ('failed', 'unverified', 'skipped')
                         if any(row['verdict'] == status for row in lint_states)), 'passed')
    checks = {'effective_bundles': inventory, 'protected_tests': protected, 'python_classes': classes,
              'python_cases': python, 'hoot_cases': hoot, 'lint_execution': {'verdict': lint_verdict, 'arms': lint_arms},
              'browser_environment': browser or _browser_environment(sides, tools['chrome']['version'])}
    after = _git(fixtures.repository, 'status', '--porcelain=v1', '--untracked-files=normal')
    if after or revision != _git(fixtures.repository, 'rev-parse', 'HEAD').decode().strip() or _snapshot(fixtures.repository) != index:
        checks['checkout'] = {'verdict': 'unverified', 'reason': 'The checkout changed during P3.'}
    statuses = {check['verdict'] for check in checks.values()}
    verdict = next((status for status in ('failed', 'unverified', 'skipped') if status in statuses), 'passed')
    return finish(verdict=verdict, checks=checks)


_UPDATES = {
    'addons/web/static/src/core/offline/offline_plugin.js': 'OfflinePlugin keyed writes and scoped reads',
    'addons/web/static/src/core/crypto.js': 'CryptoKey support and queue key wrapping',
    'addons/web/static/src/start.js': 'Owner registration and offline boot checks',
    'addons/web/static/src/core/network/rpc_cache.js': 'RPC cache provenance callback',
    'addons/web/static/src/webclient/actions/action_plugin.js': 'doActionButton transport selection',
    'addons/web/static/src/service_worker.js': 'Scoped worker, owner checks and precache',
    'addons/web/static/src/webclient/menus/menu_service.js': 'Owner-scoped menu key',
    'addons/web/static/src/webclient/user_menu/user_menu_items.js': 'User-menu logout',
    'addons/web/static/src/core/session/check_identity.js': 'Identity-dialog logout',
    'addons/crm/models/__init__.py': 'Ledger model registration',
    'addons/crm/controllers/__init__.py': 'Offline controller registration',
    'addons/crm/security/ir.access.csv': 'Read access to the ledger and fence',
    'addons/crm/wizard/crm_lead_lost_views.xml': 'Lost wizard js_class',
    'addons/crm/static/src/views/crm_form/crm_form.js': 'CRM form model, record and controller',
    'addons/crm/static/src/views/crm_kanban/crm_kanban_model.js': 'Kanban keyed writes and overlays',
    'addons/crm/static/src/views/crm_kanban/crm_kanban_renderer.js': 'Kanban renderer component and move hooks',
    'addons/crm/static/src/views/crm_kanban/crm_kanban_view.js': 'Kanban controller availability',
    'addons/crm/static/src/views/crm_kanban/crm_column_progress.js': 'Progress bar activation',
    'addons/crm/static/src/views/crm_list/crm_list_view.js': 'CRM list read-only fallback and provenance',
    'addons/crm/static/src/views/crm_search_model.js': 'Last-seen search and team selection',
    'addons/crm/static/src/views/crm_control_panel.js': 'CRM control panel status mount',
    _INIT: 'Four direct imports for the CRM offline Python tests',
}
_INTEGRATION_LINES = {
    'addons/web/static/src/core/offline/offline_plugin.js': (
        ((1, 22), (56, 64), (77, 78), (93, 108), (118, 118), (201, 265), (271, 282), (297, 330),
         (345, 349), (351, 351), (354, 354), (357, 359), (376, 401), (475, 482)),
        ((0, 22), (24, 24), (42, 44), (50, 50), (55, 64), (74, 81), (93, 108), (116, 118), (200, 266),
         (270, 282), (296, 330), (375, 401), (473, 482)),
    ),
    'addons/web/static/src/core/crypto.js': (((7, 20),), ((5, 6), (7, 20), (50, 50))),
    'addons/web/static/src/start.js': (((1, 9), (36, 41)), ((0, 9), (35, 41), (65, 65))),
    'addons/web/static/src/core/network/rpc_cache.js': (
        ((21, 31), (106, 236)), ((0, 4), (21, 31), (32, 36), (105, 236)),
    ),
    'addons/web/static/src/webclient/actions/action_plugin.js': (((1627, 1627),), ()),
    'addons/web/static/src/service_worker.js': (
        ((4, 24), (26, 41), (43, 70), (78, 105), (131, 138), (215, 217), (231, 234)),
        ((3, 24), (42, 70), (77, 105), (130, 138), (139, 139), (213, 217), (230, 234)),
    ),
    'addons/web/static/src/webclient/menus/menu_service.js': (
        ((1, 1), (4, 5), (48, 48), (50, 51), (54, 55), (57, 60), (64, 64), (70, 71)),
        ((0, 5), (47, 60), (63, 64), (70, 71)),
    ),
    'addons/web/static/src/webclient/user_menu/user_menu_items.js': (((123, 127),), ((0, 12), (122, 126))),
    'addons/web/static/src/core/session/check_identity.js': (((143, 146),), ((0, 8), (142, 145))),
    'addons/crm/models/__init__.py': ((), ((21, 21),)),
    'addons/crm/controllers/__init__.py': ((), ((4, 4),)),
    'addons/crm/security/ir.access.csv': ((), ((35, 35),)),
    'addons/crm/wizard/crm_lead_lost_views.xml': (((7, 7),), ()),
    'addons/crm/static/src/views/crm_form/crm_form.js': (
        ((1, 3), (5, 55), (57, 65), (67, 70)), ((0, 5), (6, 55), (56, 70)),
    ),
    'addons/crm/static/src/views/crm_kanban/crm_kanban_model.js': (
        ((1, 2), (4, 17), (18, 31), (33, 35)), ((0, 2), (3, 11), (17, 35)),
    ),
    'addons/crm/static/src/views/crm_kanban/crm_kanban_renderer.js': (
        ((1, 3), (12, 17)), ((0, 4), (11, 17)),
    ),
    'addons/crm/static/src/views/crm_kanban/crm_kanban_view.js': (
        ((1, 8), (14, 18), (26, 27)), ((0, 9), (13, 18), (26, 27)),
    ),
    'addons/crm/static/src/views/crm_kanban/crm_column_progress.js': ((), ((0, 4), (6, 8), (18, 18), (30, 30))),
    'addons/crm/static/src/views/crm_list/crm_list_view.js': (
        ((1, 5), (9, 14)), ((0, 6), (8, 14)),
    ),
    'addons/crm/static/src/views/crm_search_model.js': (
        ((1, 6), (15, 75), (87, 87), (99, 104), (115, 177), (192, 250)),
        ((0, 7), (10, 10), (14, 38), (39, 76), (105, 105), (124, 177), (191, 250)),
    ),
    'addons/crm/static/src/views/crm_control_panel.js': (((1, 2), (4, 9)), ((0, 4), (6, 9))),
    _INIT: ((), ((21, 21),)),
}
_TRACE_CANDIDATE_RANGES = {
    'addons/web/static/src/core/autocomplete/autocomplete.js': (
        'Autocomplete options lifetime', ('REQ-4', 'INV-4', 'D3'),
        (((6, 6),), ((8, 8), (55, 55), (194, 194), (208, 208), (221, 221))),
    ),
    'addons/web/static/src/views/fields/relational_utils.js': (
        'Saved many2x search invalidation and selection', ('REQ-4', 'INV-4', 'D3'),
        (((12, 12), (383, 383), (439, 439)), ((2, 2), (5, 5), (239, 239), (393, 393), (399, 399), (436, 436))),
    ),
    'addons/web/static/src/core/browser/browser.js': (
        'Shared browser storage for the offline access fence', ('REQ-4', 'INV-4'),
        ((), ((52, 52),)),
    ),
}
_NEW = _ADD_TESTS | frozenset({
    'addons/web/static/src/core/offline/offline_journal.js',
    'addons/web/static/src/core/offline/offline_scope.js',
    'addons/crm/models/crm_offline_operation.py',
    'addons/crm/models/crm_offline_journal.py',
    'addons/crm/controllers/offline.py',
    'addons/crm/static/src/views/crm_form/crm_form.xml',
}) | frozenset(f'addons/crm/static/src/offline/{name}' for name in (
    'crm_offline_service.js', 'crm_offline_operations.js', 'crm_offline_capabilities.js',
    'crm_offline_reasons.js', 'crm_offline_store.js', 'crm_keyed_orm.js', 'crm_offline_gate.js',
    'crm_chatter_offline.js', 'crm_chatter_offline.xml', 'crm_offline_markers.xml', 'crm_offline_boot_check.js',
    'crm_offline_status.js', 'crm_offline_status.xml', 'crm_offline_review.js', 'crm_offline_review.xml',
    'crm_offline_status.scss', 'crm_lost_offline_dialog.js', 'crm_lost_offline_dialog.xml', 'crm_lead_lost_form.js',
    'crm_kanban_quick_create.js', 'crm_kanban_record.js', 'crm_kanban_record.xml', 'crm_offline_helper.js',
    'crm_offline_helper.xml', 'crm_install_item.js',
)) | frozenset(f'addons/crm/tests/offline_gate/{name}.py' for name in (
    'run_gate', 'tcp_proxy', 'cdp_client', 'pg_observer', 'fixtures', 'scenarios', 'parity',
    'upgrade_check', 'suite_report', 'observability_check',
)) | frozenset(f'addons/crm/doc/offline_{name}' for name in (
    'report.md', 'decision_log.md', 'traceability.md', 'dashboard.json', 'pull_request.md',
))

_HUNK = re.compile(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@')
_REQUIREMENT = re.compile(r'(?:REQ-[1-8]|INV-[1-7]|D(?:[1-9]|1[0-9]))\Z')
_PROCESS_LITERALS = re.compile(r'acceptance criteri|business requirement|AC-|BR-|BFD-|as requested|'
                               r'per the spec|per the requirement', re.I)
_TEST_TITLE = r'''(?:`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\u201c[^\u201d\n]+\u201d|\u2018[^\u2019\n]+\u2019)'''
_PROCESS = re.compile(
    rf'\b(?-i:test|it|describe)(?:\.\w+)*\s*\(\s*{_TEST_TITLE}'
    rf'|\btests?\s+(?:called\b|named\b|cases?\b|names?\b|sections?\b|\d+|{_TEST_TITLE})'
    rf'|\btests?\s*:\s*{_TEST_TITLE}|\brelated\s+tests?\s*:'
    rf"|\btests\s+in\s+(?:(?:{_TEST_TITLE}|[\w@/-]+(?:[.'\u2019][\w@/-]+)*)\s+)+cover\b"
    rf'|{_TEST_TITLE}\s+(?:(?:Hoot|JavaScript|JS|unit|browser)\s+)?tests?\b'
    r'|\b[\w./-]+\.test\.[cm]?[jt]sx?\b|\btest_\w+'
    r'|\b(?:(?:see|cf\.|per|covered (?:by|in)|verified by|asserted in)\s+(?:[\w.-]+\s+){0,5}tests?'
    r'|(?:in|by|the|our|these|those|existing|new|unit|Hoot|browser|regression|automated)\s+tests)\b'
    r'(?!\s+(?:menu|tab|button|field|filter|setting|page|panel|dropdown)\b)'
    r'|\b(?:plan|specification)\s+(?:section\b|\d+)|\b(?:section\s+|sec\.\s*)\d+|\u00a7\s*\d+'
    r'|\b(?:test|code|line|branch)\s+coverage\b|\bcoverage\s*(?:of|is|at|:)?\s*\d+(?:\.\d+)?\s*%'
    r'|\b\d+(?:\.\d+)?\s*%\s+coverage\b|\b(?:issue|ticket|bug|PR)(?:\s+#?|\s*[-#])\d+\b'
    r'|\b(?:we|this (?:patch|change|revision))\s+(?:added|updated)\b|\bnow handles\b'
    r'|(?:^|[.!?]\s+)(?:added|updated)\s+(?:an?|the|support|logic|handling|to)\b', re.I,
)
_COMMENT_NARRATION = re.compile(r'\b(?:added|updated)\b', re.I)
_BANNER = re.compile(r'^(?:[-=*_#~]{4,}|[-=*_#~]{3,}\s*.+\s*[-=*_#~]{3,})$')
_CODE_CALL = r'[\w$]+(?:\.[\w$]+)*\([^\n]*\)'
_CODE = {
    '.js': re.compile(rf'(?:(?:await\s+)?{_CODE_CALL};?|(?:const|let|var)\s+.+(?:=(?!=)\s*\S.*|;)|'
                      r'(?:import|export)\s+.+;|(?:async\s+)?(?:function|class)\s+\w+.*\{|'
                      r'(?:if|while|for|switch)\s*\(.+\)\s*\{|return;|'
                      rf'(?:return|throw)(?:\s+(?:.+;|{_CODE_CALL}|[\w$.]+))|'
                      r'[\w$.]+\s*=(?!=).+;)'),
    '.xml': re.compile(r'(?:</[\w:.-]+>|<[\w:.-]+(?:\s+[^<>]*)?/>|'
                       r'<[\w:.-]+(?:\s+[^<>]*)?>.*</[\w:.-]+>|<[\w:.-]+\s+[^<>]*=[^<>]*>)'),
    '.scss': re.compile(r'(?:[\w$-]+\s*:\s*\S.*;|\$[\w-]+\s*:\s*\S.*|'
                        r'@(?:include|use|forward|import|extend|return)\s+.+;|'
                        r'(?:[.@#$&%][\w ().:#$,&%>+~\[\]="\'-]+)\s*\{)'),
}
_CODE_LIKE = {
    '.js': re.compile(r'[\w$.]+\s+(?:\(.*\)|=\s*\S.*)|(?:if|while|for)\s*\(.+\)|return|throw'),
    '.xml': re.compile(r'<[\w:.-]+>'),
    '.scss': re.compile(r'[a-z-]+\s*:\s*\S.+'),
}
_AMBIGUOUS_CODE = 'Comment resembles disabled code; review its purpose.'
_NOQA_PREFIX = re.compile(r'(?i:noqa)\b')
_NOQA_RULES = re.compile(r'(?:[ \t]*:[ \t]*[A-Z]+[0-9]+(?:[ \t]*,[ \t]*[A-Z]+[0-9]+)*)?')
_ESLINT_PREFIX = re.compile(r'(?:eslint-(?:disable(?:-next-line|-line)?|enable)|globals?)\b')
_ESLINT_NAME = r'\w(?:[\w.-]*\w)?'
_ESLINT_RULE = rf'(?:@{_ESLINT_NAME}/)?{_ESLINT_NAME}(?:/{_ESLINT_NAME})?'
_ESLINT_RULES = re.compile(rf'(?:[ \t]+{_ESLINT_RULE}(?:[ \t]*,[ \t]*{_ESLINT_RULE})*)?')
_FIELDS = re.compile(r':(?P<rest>param|type|returns?|rtype|raises?)(?P<name>\s+[^:]*)?:(?P<description>.*)|'
                     r'@(?P<tag>param|arg|argument|returns?|throws?|raises?|exception)(?:\s+(?P<payload>.*))?')
_DOC_GROUP = {'Args': 'param', 'Arguments': 'param', 'Parameters': 'param',
              'Return': 'return', 'Returns': 'return', 'Raises': 'raise'}
_DOC_SECTION = re.compile(r'(?:Args|Arguments|Parameters|Return|Returns|Raises|Yields|Notes?|'
                          r'Examples?|See Also|Attributes|References|Warnings|Todo):(?:\s.*)?')
_DOC_IDENTIFIER = r'(?:[^\W\d]|\$)[\w$]*'
_ESLINT_GLOBAL = rf'{_DOC_IDENTIFIER}(?:[ \t]*:[ \t]*(?:readonly|readable|writable|writeable|off|true|false))?'
_ESLINT_GLOBALS = re.compile(rf'[ \t]+{_ESLINT_GLOBAL}(?:[ \t]*,[ \t]*{_ESLINT_GLOBAL})*')
_DOC_NAME = rf'\*{{0,2}}{_DOC_IDENTIFIER}(?:\.{_DOC_IDENTIFIER})*'
_DOC_TAG_NAME = re.compile(rf'(?:{_DOC_NAME}|\[{_DOC_NAME}(?:=.+?)?\])(?:\s+(?P<description>.*))?')
_DOC_TYPE_TOKEN = re.compile(r'''[{}]|//|/\*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*' ''', re.X)
_JS_TYPE_TAG = re.compile(r'@(typedef|type|property|callback|template|override)(?:\s+(.*))?', re.S)
_JS_TEMPLATE_NAMES = re.compile(rf'{_DOC_IDENTIFIER}(?:\s*,\s*{_DOC_IDENTIFIER})*')
_DOC_ENTRY = re.compile(rf'{_DOC_NAME}(?:\s*,\s*{_DOC_NAME})*(?:\s*\([^\n]+\))?\s*:\s*(?P<value>.*)')
_NUMPY_RETURN = re.compile(rf'{_DOC_NAME}(?:(?:\s+(?:of|or)\s+|\s*\|\s*){_DOC_NAME})*')
_SCSS = re.compile(r'''url\(\s*[^"'\s][^)]*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|/\*.*?\*/|//[^\n]*''', re.S)
_LANGUAGES = {'.py', '.js', '.xml', '.scss'}


def _snapshot(repo):
    return hashlib.sha256(_git(repo, 'ls-files', '--stage', '-z')).hexdigest()


def _git_path(raw):
    return ast.literal_eval(raw) if raw.startswith('"') else raw.rstrip('\t')


def _hunks(patch):
    current = None
    path = old_path = None
    for text in patch.decode('utf-8', errors='replace').split('\n'):
        if text.startswith(('diff --git ', '@@ ')) and current is not None:
            yield current
            current = None
        if text.startswith('diff --git '):
            path = old_path = None
        elif current is None and text.startswith('--- '):
            old_path = _git_path(text[4:])
        elif current is None and text.startswith('+++ '):
            path = _git_path(text[4:])
        elif match := _HUNK.match(text):
            left, removed, right, added = (int(item or '1') for item in match.groups())
            current = {'path': old_path if path == '/dev/null' else path, 'old': [left, removed],
                       'new': [right, added], 'removed_lines': [], 'added_lines': []}
        elif current is not None and text.startswith(('-', '+')):
            current['removed_lines' if text[0] == '-' else 'added_lines'].append(text[1:])
    if current is not None:
        yield current


def _nonblank(value):
    return isinstance(value, str) and bool(value.strip())


def _defect_evidence(defect):
    return (isinstance(defect, dict) and _nonblank(defect.get('reason')) and _nonblank(defect.get('before'))
            and isinstance(defect.get('commit'), str) and re.fullmatch(r'[0-9a-f]{40}', defect['commit']) is not None)


def _introduced_hunk(repo, hunk, defect):
    if repo is None or not _defect_evidence(defect):
        return False
    revision, evidence = defect['commit'], defect['before']
    path = hunk['path']
    try:
        base = _git(repo, 'merge-base', PIN, 'HEAD').decode().strip()
        if revision == base:
            return False
        _git(repo, 'merge-base', '--is-ancestor', base, revision)
        _git(repo, 'merge-base', '--is-ancestor', revision, 'HEAD')
        _git(repo, '--literal-pathspecs', 'diff', '--quiet', '--no-ext-diff', '--no-textconv', PIN, base, '--', path)
        patch = _git(repo, '--literal-pathspecs', 'diff', '--no-prefix', '--no-color', '--no-ext-diff',
                     '--no-textconv', '--unified=0', '--diff-algorithm=minimal', base, revision, '--', path)
    except subprocess.CalledProcessError:
        return False
    lines = evidence.split('\n')
    return any(
        prior['path'] == path and prior['old'] == hunk['old'] and prior['added_lines'] != hunk['added_lines']
        and any(prior['added_lines'][i:i + len(lines)] == lines for i in range(len(prior['added_lines'])))
        for prior in _hunks(patch)
    )


def _in_integration(old, editable, insert_after):
    first, count = old
    if count:
        return all(any(start <= line <= end for start, end in editable) for line in range(first, first + count))
    return any(start <= first <= end for start, end in insert_after)


def _hunk_audit(hunks, review, *, repo=None):
    review = review if isinstance(review, dict) else {}
    for hunk in hunks:
        path = hunk['path']
        old, new = hunk['old'], hunk['new']
        key = f'{path}:{old[0]},{old[1]}:{new[0]},{new[1]}'
        record = review.get(key)
        record = record if isinstance(record, dict) else {}
        first, count = old
        planned = _UPDATES.get(path, path if path in _NEW else None)
        in_point = ((not count and first == 0 and path in _NEW)
                    or _in_integration(old, *_INTEGRATION_LINES.get(path, ((), ()))))

        approved = record.get('approved') is True
        label = record.get('integration_point')
        trace = record.get('requirements', [])
        valid_trace = isinstance(trace, list) and all(isinstance(item, str) and _REQUIREMENT.fullmatch(item) for item in trace)
        valid_defect = (approved and planned is not None and (in_point or not count)
                        and _introduced_hunk(repo, hunk, record.get('introduced_defect')))
        justified = in_point or (valid_defect and label == 'Introduced defect')
        traced = (approved and valid_trace and (bool(trace) or valid_defect)
                  and ('introduced_defect' not in record or valid_defect)
                  and ((in_point and label == planned) or (valid_defect and label == 'Introduced defect')))
        added = {''.join(line.split()) for line in hunk['added_lines']}
        churn = [first + i for i, line in enumerate(hunk['removed_lines']) if ''.join(line.split()) in added]
        row = {field: hunk[field] for field in ('path', 'old', 'new')} | {
            'id': key, 'churn_lines': churn, 'planned_integration': planned, 'outside_integration': not justified,
            'review': record, 'traced': traced,
        }
        if candidate := _TRACE_CANDIDATE_RANGES.get(path):
            integration, requirements, lines = candidate
            if _in_integration(old, *lines):
                row['trace_candidate'] = {
                    'status': 'unverified', 'candidate_integration': integration,
                    'suggested_requirements': list(requirements),
                }
        yield row


def _read_blobs(repo, refs):
    if not refs:
        return {}
    output = subprocess.check_output(_git_argv('cat-file', '-Z', '--batch'), cwd=repo, timeout=120,
                                     input=('\0'.join(refs) + '\0').encode('utf-8', errors='surrogateescape'))
    blobs, offset = {}, 0
    for ref in refs:
        delimiter = output.find(b'\0', offset)
        header = output[offset:delimiter].split()
        if delimiter < 0 or len(header) != 3 or header[1] != b'blob':
            raise ValueError(f'Cannot read Git blob: {ref!r}')
        start = delimiter + 1
        offset = start + int(header[2])
        if output[offset:offset + 1] != b'\0':
            raise ValueError(f'Incomplete Git blob: {ref!r}')
        blobs[ref] = output[start:offset]
        offset += 1
    return blobs


def _item(line, end, text, kind='comment', standalone=False):
    return {'line': line, 'end': end, 'text': text, 'kind': kind, 'standalone': standalone}


def _linter_directive(text, suffix, *, block):
    if suffix == '.py' and (match := _NOQA_PREFIX.match(text)):
        return bool(_NOQA_RULES.fullmatch(text[match.end():].rstrip()))
    if suffix == '.js' and (match := _ESLINT_PREFIX.match(text)):
        directive = match[0]
        if block or directive.endswith('-line'):
            payload = text[match.end():].rstrip()
            grammar = _ESLINT_GLOBALS if directive in ('global', 'globals') else _ESLINT_RULES
            return bool(grammar.fullmatch(payload))
    return None


def _exempt_comment(item, suffix):
    text = item['text']
    if not item['standalone'] or '\n' in text:
        return False
    if item['line'] == 1 and suffix == '.py' and text.startswith('!/'):
        return True
    if item['line'] <= 2 and suffix == '.py' and re.fullmatch(r'(?:-\*-\s*)?coding[:=]\s*[-\w.]+(?:\s*-\*-)?', text):
        return True
    if item['line'] == item['end'] == 1 and suffix == '.js' and re.fullmatch(
        r'@odoo-module(?:\s+ignore|\s+alias=[\w./]+(?:\s+default=false)?)?(?:\s*\*)?', text,
    ):
        return True
    return item['line'] <= 3 and bool(re.fullmatch(
        r'Part of Odoo\. See LICENSE file for full copyright and licensing details\.|'
        r'SPDX-License-Identifier:\s*[\w.+-]+(?:\s+(?:AND|OR|WITH)\s+[\w.+-]+)*|'
        r'Copyright(?:\s+\(c\))?\s+\d{4}\b[^\n]*', text, re.I,
    ))


def _blocks(items, suffix):
    groups = []
    for item in sorted(items, key=lambda row: row['line']):
        block = item.pop('js_block', False)
        directive = (_linter_directive(item['text'], suffix, block=block)
                     if item['kind'] == 'comment' and item['line'] == item['end'] else None)
        if directive or _exempt_comment(item, suffix):
            continue
        if (groups and item['line'] <= groups[-1]['end'] + 1 and item['standalone']
                and groups[-1]['standalone'] and item['kind'] == groups[-1]['kind'] == 'comment'):
            groups[-1]['end'] = item['end']
            groups[-1]['text'] += '\n' + item['text']
        else:
            groups.append(item)
        if directive is False:
            groups[-1]['invalid_directive'] = True
    return groups


def _source_blocks(lines, spans, suffix):
    ends, code_lines = {}, set()
    for item, start, stop in spans:
        first, last = item['line'], item['end']
        if lines[first - 1][ends.get(first, 0):start].strip():
            code_lines.add(first)
        ends[first] = len(lines[first - 1]) if first != last else stop
        ends[last] = stop
    code_lines.update(line for line, stop in ends.items() if lines[line - 1][stop:].strip())
    return _blocks((item | {'standalone': not (code_lines & {item['line'], item['end']})}
                    for item, _, _ in spans), suffix)


def _python_comments(raw):
    result = []
    for token in tokenize.tokenize(io.BytesIO(raw).readline):
        if token.type == tokenize.COMMENT:
            line, offset = token.start
            result.append(_item(line, line, token.string[1:].lstrip(), standalone=not token.line[:offset].strip()))
    for node in ast.walk(ast.parse(raw)):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            doc = ast.get_docstring(node)
            if doc is not None:
                start = node.body[0]
                result.append(_item(start.lineno, start.end_lineno, doc, kind='docstring'))
    return _blocks(result, '.py')


def _xml_comment_source(raw):
    if raw.startswith((b'\xff\xfe', b'\xfe\xff')):
        return raw.decode('utf-16')
    if raw.startswith(b'<\x00'):
        return raw.decode('utf-16-le')
    if raw.startswith(b'\x00<'):
        return raw.decode('utf-16-be')
    declaration = re.match(rb'''<\?xml\s+[^?]*\bencoding\s*=\s*["']([\w.-]+)["']''', raw)
    return raw.decode(declaration[1].decode('ascii') if declaration else 'utf-8-sig')


def _xml_comments(raw):
    spans = []
    source = _xml_comment_source(raw)
    lines = re.split(r'\r\n?|\n', source)
    parser = expat.ParserCreate()

    def comment(text):
        line, column = parser.CurrentLineNumber, parser.CurrentColumnNumber
        end = line + text.count('\n')
        stop = len(text.rsplit('\n', 1)[-1]) + (column + 7 if line == end else 3)
        spans.append((_item(line, end, text.strip()), column, stop))

    parser.CommentHandler = comment
    parser.Parse(source, True)
    return _source_blocks(lines, spans, '.xml')


def _block_comment_text(value):
    return '\n'.join(re.sub(r'^\s*\*\s?', '', line) for line in value.splitlines()).strip()


def _scss_comments(raw):
    spans = []
    source = re.sub(r'\r\n?', '\n', raw.decode('utf-8-sig'))
    last, line = 0, 1
    for token in _SCSS.finditer(source):
        value = token[0]
        if not value.startswith(('//', '/*')):
            continue
        start, stop = token.span()
        line += source.count('\n', last, start)
        last = start
        end = line + value.count('\n')
        text = _block_comment_text(value[2:-2]) if value.startswith('/*') else value[2:].strip()
        spans.append((_item(line, end, text), start - source.rfind('\n', 0, start) - 1,
                      stop - source.rfind('\n', 0, stop) - 1))
    return _source_blocks(source.split('\n'), spans, '.scss')


_ESLINT_COMMENTS = r'''
const fs = require("node:fs");
const path = require("node:path");
const tool = path.dirname(fs.realpathSync(process.argv[1]));
const parser = require(require.resolve("espree", {paths: [tool]}));
const sources = JSON.parse(fs.readFileSync(0, "utf8"));
const result = Object.fromEntries(Object.entries(sources).map(([ref, source]) => {
    const symbols = typeof sourceSymbols === "function";
    const options = {ecmaVersion: "latest", comment: true, loc: true, tokens: symbols, range: symbols};
    try {
        let parsed;
        try {
            parsed = parser.parse(source, {...options, sourceType: "module"});
        } catch {
            parsed = parser.parse(source, {...options, sourceType: "script"});
        }
        if (typeof sourceSymbols === "function") {
            return [ref, sourceSymbols(parsed)];
        }
        return [ref, {comments: parsed.comments.map(({value, type, loc}) => ({value, type, loc}))}];
    } catch (error) {
        return [ref, {error: `JavaScript parse failed at ${error.lineNumber}:${error.column}.`}];
    }
}));
process.stdout.write(JSON.stringify(result));
'''


def _js_comments(blobs, eslint, *, symbols=False):
    if not blobs:
        return {}
    node, eslint = shutil.which('node'), eslint or shutil.which('eslint')
    if not node or not eslint:
        return {ref: {'error': 'Node and the project ESLint parser are required.'} for ref in blobs}
    inputs = {key: raw.decode('utf-8-sig') for key, raw in blobs.items()}
    script = _ESLINT_SOURCE_SYMBOLS + _ESLINT_COMMENTS if symbols else _ESLINT_COMMENTS
    result = subprocess.run((node, '-e', script, str(eslint)), input=json.dumps(inputs),
                            text=True, capture_output=True, check=False)
    if result.returncode:
        return {ref: {'error': f'The ESLint parser exited {result.returncode}.'} for ref in blobs}
    return json.loads(result.stdout)


def _javascript_blocks(raw, comments):
    lines = re.split(r'\r\n?|[\n\u2028\u2029]', raw.decode('utf-8-sig'))
    spans = []

    def column(location):
        line = lines[location['line'] - 1]
        return len(line.encode('utf-16-le')[:2 * location['column']].decode('utf-16-le'))

    for comment in comments:
        start, end = comment['loc']['start'], comment['loc']['end']
        value = comment['value']
        block = comment['type'] == 'Block'
        doc = block and value.startswith('*') and not value.startswith('**')
        text = _block_comment_text(value) if block else value.strip()
        item = _item(start['line'], end['line'], text, 'docstring' if doc else 'comment')
        spans.append((item | {'js_block': block}, column(start), column(end)))
    return _source_blocks(lines, spans, '.js')


def _numpy_heading(body, index):
    return (index + 1 < len(body) and body[index].strip() in _DOC_GROUP
            and re.fullmatch(r'-{3,}', body[index + 1].strip()))


def _doc_field_marks(body):
    for index, line in enumerate(body):
        text = line.strip()
        if _numpy_heading(body, index):
            yield index, 'numpy', _DOC_GROUP[text]
        elif text.endswith(':') and text[:-1] in _DOC_GROUP:
            yield index, 'google', _DOC_GROUP[text[:-1]]
        elif text.startswith(('@', ':')) or _DOC_SECTION.fullmatch(text):
            yield index, 'field', _FIELDS.fullmatch(text)


def _doc_indent(line):
    expanded = line.expandtabs()
    return len(expanded) - len(expanded.lstrip())


def _doc_continues(line, indent, *, allow_aligned=False):
    return bool(line.strip()) and _doc_indent(line) >= indent + (not allow_aligned)


def _js_doc_type_end(payload, *, allow_comments=True):
    depth = 0
    for token in _DOC_TYPE_TOKEN.finditer(payload):
        if not allow_comments and token[0] in ('//', '/*'):
            break
        depth += (token[0] == '{') - (token[0] == '}')
        if not depth:
            return token.end() if payload[1:token.start()].strip() else None
    return None


def _js_type_tag(entry):
    match = _JS_TYPE_TAG.fullmatch(entry.strip())
    if not match:
        return False
    tag, payload = match[1], match[2] or ''
    if tag == 'override':
        return not payload
    if tag == 'callback':
        return bool(re.fullmatch(_DOC_NAME, payload))
    typed = payload.startswith('{')
    if typed:
        end = _js_doc_type_end(payload, allow_comments=False)
        if end is None:
            return False
        payload = payload[end:].strip()
    if tag == 'type':
        return typed and not payload
    if tag == 'template' and _JS_TEMPLATE_NAMES.fullmatch(payload):
        return True
    name = _DOC_TAG_NAME.fullmatch(payload)
    return bool(name and not name['description'])


def _js_doc_entry(tag, payload):
    typed = payload.startswith('{')
    if typed:
        end = _js_doc_type_end(payload)
        if end is None:
            return False
        payload = payload[end:].strip()
    if tag in ('param', 'arg', 'argument'):
        name = _DOC_TAG_NAME.fullmatch(payload)
        return bool(name and (typed or (name['description'] or '').strip('- ')))
    return typed or bool(payload.strip('- '))


def _doc_field_entry(match, tail, indent):
    tag = match['tag']
    if not all(_doc_continues(line, indent, allow_aligned=bool(tag)) for line in tail):
        return 'Docstring has prose after its parameter, return or raise entries.'
    if tag:
        payload = ' '.join(filter(None, (match['payload'], *(line.strip() for line in tail))))
        valid = _js_doc_entry(tag, payload)
    else:
        field, name = match['rest'], (match['name'] or '').strip()
        if field == 'param':
            valid = bool(re.fullmatch(rf'(?:\S.*\s+)?{_DOC_NAME}', name))
        elif field in ('type', 'raise', 'raises'):
            valid = bool(re.fullmatch(_DOC_NAME, name))
        else:
            valid = not name
        valid = valid and bool(match['description'].strip() or tail)
    return None if valid else 'Docstring has an incomplete parameter, return or raise entry.'


def _doc_group_entries(style, group, lines, heading_indent):
    entries = []
    indent = _doc_indent(next((line for line in lines if line.strip()), ''))
    aligned_return = style == 'google' and group == 'return'
    for line in lines:
        value = line.strip()
        aligned_wrap = (aligned_return and entries and not _DOC_ENTRY.fullmatch(value)
                        and (not entries[-1][1] or entries[-1][1][-1].strip()))
        if value and _doc_indent(line) == indent and not aligned_wrap:
            entries.append((value, []))
        elif entries:
            entries[-1][1].append(line)
    if not entries or (indent <= heading_indent if style == 'google' else indent != heading_indent):
        return 'Docstring has an incomplete parameter, return or raise entry.'
    for index, (line, tail) in enumerate(entries):
        while tail and not tail[-1].strip():
            tail.pop()
        match = _DOC_ENTRY.fullmatch(line)
        if style == 'numpy' and group == 'raise':
            valid = bool(re.fullmatch(_DOC_NAME, line) and tail)
        elif style == 'numpy':
            valid = bool((match and match['value']) or (group == 'return' and _NUMPY_RETURN.fullmatch(line)))
        else:
            valid = bool((match and (match['value'] or tail)) or (aligned_return and not index and not match))
        if not valid:
            return ('Docstring has an incomplete parameter, return or raise entry.' if not index
                    else 'Docstring has prose after its parameter, return or raise entries.')
        if not all(_doc_continues(value, indent, allow_aligned=aligned_return) for value in tail):
            return 'Docstring has prose after its parameter, return or raise entries.'
    return None


def _doc_flags(text):
    flags = []
    body = text.splitlines()
    marks = [*_doc_field_marks(body), (len(body), None, None)]
    head = '\n'.join(body[:marks[0][0]]).strip()
    sentences = re.split(r'[.!?](?:\s+|$)', head)
    if sum(bool(sentence.strip()) for sentence in sentences) > 4:
        flags.append('Docstring prose exceeds four sentences.')
    if re.search(r'\n\s*\n', head):
        flags.append('Docstring has prose after its first paragraph.')
    if not head:
        flags.append('Docstring has no purpose paragraph.')
    for (index, style, field), (stop, _, _) in pairwise(marks):
        start = index + (2 if style == 'numpy' else 1)
        tail = '\n'.join(body[start:stop]).rstrip().splitlines()
        indent = _doc_indent(body[index])
        if style != 'field':
            issue = _doc_group_entries(style, field, tail, indent)
        elif not field:
            issue = 'Docstring has an unsupported entry.'
        else:
            issue = _doc_field_entry(field, tail, indent)
        if issue and issue not in flags:
            flags.append(issue)
    return flags


def _python_code(line):
    try:
        nodes = ast.parse(line + ('\n    pass' if line.endswith(':') else '')).body
    except SyntaxError:
        return 0
    if not nodes:
        return 0
    if len(nodes) > 1:
        return 2 if '\n' not in line else 0
    node = nodes[0]
    if isinstance(node, ast.Expr):
        expr = node.value.value if isinstance(node.value, ast.Await) else node.value
        if isinstance(expr, ast.Call):
            end = expr.func.end_col_offset
            callee_line = line.split('\n')[expr.func.end_lineno - 1].encode()
            return 2 if callee_line[end:end + 1] == b'(' else 1
        return 0
    if (isinstance(node, (ast.Break, ast.Continue, ast.Pass))
            or (isinstance(node, ast.AnnAssign) and node.value is None)):
        return 1
    return 2


def _disabled_code(lines, suffix):
    candidates = [text.strip() for text in lines]
    if len(candidates) > 1:
        candidates.append(('\n' if suffix == '.py' else ' ').join(candidates))
    ambiguous = False
    for line in candidates:
        if suffix == '.py':
            severity = _python_code(line)
        else:
            severity = 2 if _CODE[suffix].fullmatch(line) else bool(_CODE_LIKE[suffix].fullmatch(line))
        if severity == 2:
            return 'Comment contains disabled code.'
        ambiguous = ambiguous or severity == 1
    return _AMBIGUOUS_CODE if ambiguous else None


def _comment_flags(item, suffix=None):
    text = item['text']
    docstring = item['kind'] == 'docstring'
    type_only = docstring and suffix == '.js' and all(_js_type_tag(entry) for entry in re.split(r'\n(?=[ \t]*@)', text))
    flags = _doc_flags(text) if docstring and not type_only else []
    if item['kind'] == 'comment' and item['end'] - item['line'] >= 2:
        flags.append('Comment spans more than two lines.')
    process = _PROCESS_LITERALS.search(text) or _PROCESS.search(text)
    if not process and item['kind'] == 'comment':
        process = _COMMENT_NARRATION.search(text)
    if process:
        flags.append(f'Process wording: {process[0]}')
    if re.search(r'\b(?:TODO|FIXME)\b[^\n]*\b[A-Z][A-Z0-9]*-\d+', text, re.I):
        flags.append('Comment contains a ticketed task.')
    lines = text.splitlines()
    if any(_BANNER.fullmatch(line.strip()) and not (item['kind'] == 'docstring' and index
            and _numpy_heading(lines, index - 1)) for index, line in enumerate(lines)):
        flags.append('Comment contains a section divider.')
    if item.get('invalid_directive'):
        flags.append('Linter directive has extra text or an invalid argument.')
    if item['kind'] == 'comment' and suffix and (code := _disabled_code(lines, suffix)):
        flags.append(code)
    if re.search(r'[\u2010-\u201f\u2026]', text):
        flags.append('Comment uses non-ASCII punctuation.')
    return flags


def _comment_references(path, items):
    seen = Counter()
    for item in items:
        line = item['line']
        seen[line] += 1
        key = f'{path}:{line}'
        yield (key if seen[line] == 1 else f'{key}:{seen[line]}'), item


def _comment_rows(repo, status, review, eslint):
    refs = {names[-1]: (f':{names[-1]}', f'{PIN}:{names[0]}' if code != 'A' else None)
            for code, names in status if code[0] in 'MARC' and Path(names[-1]).suffix in _LANGUAGES}
    blobs = _read_blobs(repo, [ref for pair in refs.values() for ref in pair if ref])
    javascript = _js_comments({ref: data for ref, data in blobs.items() if ref.endswith('.js')}, eslint)
    comments, errors, removals = [], [], []

    def parse(ref, suffix):
        if ref is None:
            return []
        if suffix == '.js':
            if 'error' in javascript[ref]:
                raise ValueError(javascript[ref]['error'])
            return _javascript_blocks(blobs[ref], javascript[ref]['comments'])
        return {'.py': _python_comments, '.xml': _xml_comments, '.scss': _scss_comments}[suffix](blobs[ref])

    for path, (target, original) in refs.items():
        suffix = Path(path).suffix
        try:
            new = parse(target, suffix)
            old = parse(original, suffix) if original and original.endswith(suffix) else []
        except (LookupError, SyntaxError, ValueError, tokenize.TokenError, expat.ExpatError) as error:
            errors.append({'path': path, 'message': str(error)})
            continue

        def identity(row, lines):
            return row['kind'], row['text'], tuple(lines[row['line'] - 1:row['end']])

        def lines(ref):
            raw = blobs[ref]
            if suffix == '.xml':
                return re.split(r'\r\n?|\n', _xml_comment_source(raw))
            breaks = rb'\r\n?|\n|\xe2\x80[\xa8\xa9]' if suffix == '.js' else rb'\r\n?|\n'
            return re.split(breaks, raw)

        before = lines(original) if old else ()
        after = lines(target)
        remaining = {}
        for reference, item in reversed(list(_comment_references(path, old))):
            remaining.setdefault(identity(item, before), []).append((reference, item))
        for reference, item in _comment_references(path, new):
            matches = remaining.get(identity(item, after))
            baseline = matches.pop()[1] if matches else None
            flags = _comment_flags(item, suffix)
            item.pop('invalid_directive', None)
            comments.append(item | {'path': path, 'id': reference, 'inherited': baseline is not None,
                                    'baseline_line': baseline['line'] if baseline else None,
                                    'flags': flags, 'review': _comment_review(review, reference)})
        for matches in remaining.values():
            for reference, item in reversed(matches):
                item.pop('invalid_directive', None)
                removals.append(item | {'path': path, 'id': reference})
    return comments, removals, errors


def _comment_review(review, reference):
    record = review.get(reference) if isinstance(review, dict) else None
    return record if isinstance(record, dict) else {}


def _comment_findings(comments):
    pending, violations = [], []
    for item in comments:
        record = item['review']
        disposition = record.get('disposition')
        reasoned = _nonblank(record.get('reason'))
        if item['inherited']:
            if item['flags'] and not (disposition in ('kept', 'violation') and reasoned):
                pending.append(item['id'])
        elif not (disposition in ('kept', 'trimmed', 'violation') and reasoned):
            pending.append(item['id'])
        waived = record.get('false_positives')
        if disposition == 'violation' or (not item['inherited'] and any(
            not (flag == _AMBIGUOUS_CODE and isinstance(waived, list) and flag in waived and reasoned
                 and disposition in ('kept', 'trimmed')) for flag in item['flags']
        )):
            violations.append(item['id'])
    return pending, violations


def _prose_pass(pass_record, text_class):
    severity = ('pass', 'soft', 'hard')
    principles = {'V2', 'V3', 'V6'} if text_class == 'short-form' else {
        *(f'V{i}' for i in range(1, 13)), *(f'A{i}' for i in range(1, 11)),
    }
    scores = pass_record.get('scorecard', {})
    if not principles <= scores.keys() or any(scores[key].get('severity') not in severity for key in principles):
        return False
    violations = pass_record.get('violations', ())
    reported = {row.get('principle') for row in violations}
    if not all(all(_nonblank(row.get(key)) for key in ('quote', 'name', 'rewrite', 'reason'))
               and row['quote'] in pass_record.get('text', '')
               and not re.search(r'[.!?]\s+\S', row['reason'].strip()) for row in violations):
        return False
    nonpassing = {key for key in principles if scores[key]['severity'] != 'pass'}
    if nonpassing != reported or any(not scores[key].get('worst_quote') or
        not any(row.get('principle') == key and row.get('quote') == scores[key]['worst_quote'] for row in violations)
        for key in nonpassing):
        return False
    hard = sum(scores[key]['severity'] == 'hard' for key in principles)
    soft = sum(scores[key]['severity'] == 'soft' for key in principles)
    expected = 'ROUGH DRAFT' if hard >= 4 else ('NEEDS WORK' if hard or soft >= 4 else ('CLEAN' if soft <= 2 else None))
    return expected is not None and pass_record.get('verdict') == expected


def _prose_complete(entry, text, text_class):
    passes = entry.get('passes', ())
    if entry.get('class') != text_class or len(passes) not in (1, 2) or passes[-1].get('text') != text:
        return False
    if not all(item.get('text', '').strip() and _prose_pass(item, text_class) for item in passes):
        return False
    if passes[0]['verdict'] == 'CLEAN':
        return len(passes) == 1
    return len(passes) == 2 and passes[0]['text'] != text


_DOCUMENTS = {path for path in _NEW if '/doc/' in path}
_PR_DOCUMENT = 'addons/crm/doc/offline_pull_request.md'
_MD_FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')
_MD_CODE = re.compile(r'(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)')
_MD_LINK = re.compile(r'!?\[([^\[\]]*)\]\((?:[^()\s]|\([^()]*\))+(?:\s+"[^"]*")?\)')
_MD_ATTRIBUTION = re.compile(r'^\s*(?:[—–]|--|Source:)\s*\S', re.I)
_MD_INLINE_QUOTE = re.compile(r'(?:“[^”]*”|"[^"]*")(?:\s*\(Odoo\)|\s+[—–]\s+[A-Z][\w .\'-]*$)')
_UI_ATTRIBUTES = {'alt', 'aria-label', 'aria-description', 'aria-placeholder', 'aria-roledescription',
                  'aria-valuetext', 'data-tooltip', 'label', 'placeholder', 'title', 'string', 'help',
                  'summary', 'confirm', 'confirm-title', 'confirm-label', 'cancel-label', 'add-label',
                  'sum', 'avg', 'value_label'}


def _markdown_text(text):
    text = _MD_CODE.sub('', text)
    text = _MD_LINK.sub(r'\1', text)
    if re.search(r'`|\]\s*[\[(]|<[a-z!?/]|^\s*\[[^\]]+\]:', text, re.I):
        message = 'Unsupported Markdown inline syntax.'
        raise ValueError(message)
    text = _MD_INLINE_QUOTE.sub('', text)
    text = re.sub(r'(?<!\w)(\*\*|__|\*|_)(?=\S)(.+?)(?<=\S)\1(?!\w)', r'\2', text)
    return html.unescape(re.sub(r'\\([`*_{}\[\]()#+.!|\\-])', r'\1', text)).strip()


def _markdown_lines(source):
    lines = list(enumerate(source.splitlines(), 1))
    i = 0
    while i < len(lines):
        line, text = lines[i]
        if not re.match(r'^ {0,3}>', text):
            yield line, 0, text
            i += 1
            continue
        quoted = []
        while i < len(lines) and (prefix := re.match(r'^ {0,3}> ?', lines[i][1])):
            number, body = lines[i]
            quoted.append((number, prefix.end(), body[prefix.end():]))
            i += 1
        last = next((body for _, _, body in reversed(quoted) if body.strip()), '')
        if _MD_ATTRIBUTION.match(last):
            continue
        following = i + (i < len(lines) and not lines[i][1].strip())
        if following < len(lines) and _MD_ATTRIBUTION.match(lines[following][1]):
            i = following + 1
            continue
        yield from quoted


def _markdown_prose(raw, *, review_document):
    fence = None
    review_heading = 0
    blank, indented_code, list_item = True, False, False
    for line, offset, text in _markdown_lines(raw.decode('utf-8-sig')):
        heading = re.match(r'^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$', text)
        marker = _MD_FENCE.match(text)
        if fence:
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                fence = None
            continue
        if marker:
            fence = marker[1]
            continue
        if review_heading and heading and len(heading[1]) <= review_heading:
            review_heading = 0
        if review_document and heading and heading[2].casefold() == 'prose validation' and not offset:
            review_heading = len(heading[1])
        if review_heading or not text.strip():
            blank = True
            continue
        if text.startswith(('    ', '\t')) and (blank or indented_code):
            if list_item:
                message = 'Indented Markdown in a list needs extraction support.'
                raise ValueError(message)
            indented_code, blank = True, False
            continue
        list_item = bool(re.match(r'^ {0,3}(?:[-+*]|\d+[.)])\s+', text))
        indented_code, blank = False, False
        if heading:
            parts = [(heading.start(2), heading[2])]
        elif text.lstrip().startswith('|'):
            code = [match.span() for match in _MD_CODE.finditer(text)]
            pipes = [match.start() for match in re.finditer(r'(?<!\\)\|', text)
                     if not any(start <= match.start() < end for start, end in code)]
            parts = [(left + 1, text[left + 1:right]) for left, right in zip(pipes, [*pipes[1:], len(text)])]
        else:
            prefix = re.match(r'^\s*(?:(?:[-+*]|\d+[.)])\s+)?', text)
            parts = [(prefix.end(), text[prefix.end():])]
        for column, part in parts:
            if value := _markdown_text(part):
                if not re.fullmatch(r'[: =*_-]+', value):
                    yield f'{line}:{offset + column + len(part) - len(part.lstrip()) + 1}', value
    if fence and not review_heading:
        message = 'Unclosed Markdown code fence.'
        raise ValueError(message)


def _json_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        message = 'Duplicate dashboard property.'
        raise ValueError(message)
    return result


def _dashboard_prose(value, location=''):
    for key, child in (value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ()):
        pointer = f'{location}/{str(key).replace("~", "~0").replace("/", "~1")}'
        if key in ('title', 'description', 'label', 'text'):
            if not isinstance(child, str):
                message = 'Dashboard copy is not text.'
                raise ValueError(message)
            if child.strip():
                yield pointer, child
        else:
            yield from _dashboard_prose(child, pointer)


_QWEB_INTERPOLATION = re.compile(r'\{\{(.*?)\}\}|#\{(.*?)\}|\{\{|#\{')
_QWEB_LITERAL = re.compile(r'''(["'`])((?:(?!\1)[^\\\r\n])*)\1''')
_QWEB_AUTHORED = re.compile(r'''["'`]|\b(?:_t|_)\s*\(''')


def _xml_prose_kind(name):
    if name.startswith('t-attf-'):
        return 'format' if name[7:] in _UI_ATTRIBUTES else None
    if name.startswith('t-att-'):
        return 'expression' if name[6:] in _UI_ATTRIBUTES else None
    if name in {'t-out', 't-esc', 't-raw'}:
        return 'expression'
    if name in _UI_ATTRIBUTES or name.endswith('.translate'):
        return 'text'
    return None


def _qweb_expression_prose(expression, location):
    expression = expression.strip()
    while expression.startswith('(') and expression.endswith(')'):
        expression = expression[1:-1].strip()
    if match := _QWEB_LITERAL.fullmatch(expression):
        if match[1] != '`' or '${' not in match[2]:
            return match[2]
    if _QWEB_AUTHORED.search(expression):
        message = f'{location}: Cannot isolate authored text in a QWeb expression.'
        raise ValueError(message)
    return None


def _qweb_format_prose(value, location):
    pieces, authored, end = [], False, 0
    for index, match in enumerate(_QWEB_INTERPOLATION.finditer(value)):
        expression = match[1] or match[2]
        if not expression or not expression.strip():
            message = f'{location}: Empty or unclosed QWeb interpolation.'
            raise ValueError(message)
        prefix = value[end:match.start()]
        term = _qweb_expression_prose(expression, f'{location} interpolation {index + 1}')
        authored |= bool(prefix.strip() or (term and term.strip()))
        pieces.extend((prefix, term if term is not None else '{{%d}}' % index))
        end = match.end()
    tail = value[end:]
    return ''.join((*pieces, tail)) if authored or tail.strip() else None


def _xml_prose(raw):
    parser = expat.ParserCreate()
    stack, terms, text = [], [], []

    def add_term(kind, location, value):
        if kind == 'expression':
            value = _qweb_expression_prose(value, location)
        elif kind == 'format':
            value = _qweb_format_prose(value, location)
        if value and value.strip():
            terms.append((location, value))

    def flush():
        if text:
            location = text[0][0]
            value = ''.join(part for _, part in text).strip()
            name, kind = stack[-1][2:]
            if kind in ('expression', 'format'):
                location = f'{location}:{name}'
            add_term(kind, location, value)
            text.clear()

    def locate():
        return f'{parser.CurrentLineNumber}:{parser.CurrentColumnNumber + 1}'

    def start(tag, attributes):
        parent, hidden, inherited, kind = stack[-1] if stack else ('', False, '', None)
        if inherited and kind and not hidden:
            message = f'{locate()}:{inherited}: Inherited QWeb attribute contains nested markup.'
            raise ValueError(message)
        flush()
        inherited = attributes.get('name', '') if tag == 'attribute' else ''
        kind = _xml_prose_kind(inherited)
        hidden = (hidden or tag in {'code', 'pre', 'script', 'style'}
                  or (tag in ('blockquote', 'q') and 'cite' in attributes)
                  or (tag == 'attribute' and not kind)
                  or (tag == 'field' and parent == 'record' and attributes.get('name') not in
                      {'arch', 'name', 'help', 'description'}))
        stack.append((tag, hidden, inherited, kind))
        if hidden:
            return
        if inherited and 'add' in attributes:
            add_term(kind, f'{locate()}:{inherited}:add', attributes['add'])
        for key, value in attributes.items():
            if kind := _xml_prose_kind(key):
                add_term(kind, f'{locate()}:{key}', value)

    def end(_tag):
        flush()
        stack.pop()

    def characters(value):
        if stack and not stack[-1][1] and (text or value.strip()):
            text.append((locate(), value))

    def boundary(*_args):
        flush()
        if stack and stack[-1][2]:
            tag, _hidden, inherited, kind = stack[-1]
            stack[-1] = (tag, True, inherited, kind)

    def instruction(target, _data):
        if target == 'crm-prose' and stack and not stack[-1][1] and stack[-1][2]:
            message = f'{locate()}:{stack[-1][2]}: Inherited QWeb attribute contains a JavaScript substitution.'
            raise ValueError(message)
        boundary()

    def doctype(*_args):
        message = 'DOCTYPE is not supported in XML prose.'
        raise ValueError(message)

    parser.StartElementHandler, parser.EndElementHandler = start, end
    parser.CharacterDataHandler, parser.CommentHandler = characters, boundary
    parser.ProcessingInstructionHandler = instruction
    parser.StartDoctypeDeclHandler = doctype
    parser.Parse(raw, True)
    return terms


_PYTHON_TRANSLATORS = frozenset({
    'odoo._', 'odoo._lt', 'odoo.tools._', 'odoo.tools.translate._', 'odoo.tools.translate._lt',
    'odoo.tools.translate.get_text_alias',
})
_PYTHON_LAZY_FACTORIES = {'odoo.tools.LazyTranslate', 'odoo.tools.translate.LazyTranslate'}
_PYTHON_FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
_PYTHON_COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)


def _python_prose_nodes(tree, *, values=False):
    def visit(node, scopes, *, class_body=False, assigned=None):
        bindings = scopes[0]

        def bind(name, source=None):
            if name:
                bindings.setdefault(name, []).append(source)

        yield node, scopes
        if isinstance(node, ast.Import):
            for item in node.names:
                root = item.name.split('.')[0]
                bind(item.asname or root, item.name if item.asname else root)
        elif isinstance(node, ast.ImportFrom):
            for item in node.names:
                bind(item.asname or item.name, f'{node.module}.{item.name}' if not node.level else None)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.ExceptHandler, ast.MatchAs, ast.MatchStar)):
            bind(node.name, node if values and isinstance(node, ast.ExceptHandler) else None)
        elif isinstance(node, ast.MatchMapping):
            bind(node.rest)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            bind(node.id, assigned)

        if isinstance(node, (*_PYTHON_FUNCTIONS, ast.ClassDef)):
            is_class = isinstance(node, ast.ClassDef)
            enclosed = ({}, *(scopes[1:] if class_body else scopes))
            if not is_class:
                for argument in (*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs,
                                 node.args.vararg, node.args.kwarg):
                    if argument:
                        enclosed[0][argument.arg] = [argument if values else None]
            for field, value in ast.iter_fields(node):
                for child in value if isinstance(value, list) else (value,):
                    if isinstance(child, ast.AST):
                        if field == 'body':
                            yield from visit(child, enclosed, class_body=is_class)
                        else:
                            yield from visit(child, scopes, class_body=class_body)
        elif isinstance(node, _PYTHON_COMPREHENSIONS):
            enclosed = ({}, *(scopes[1:] if class_body else scopes))
            for index, generator in enumerate(node.generators):
                if index == 0:
                    yield from visit(generator.iter, scopes, class_body=class_body)
                else:
                    yield from visit(generator.iter, enclosed)
                for child in (generator.target, *generator.ifs):
                    yield from visit(child, enclosed)
            for child in ast.iter_child_nodes(node):
                if not isinstance(child, ast.comprehension):
                    yield from visit(child, enclosed)
        elif values and isinstance(node, ast.For) and isinstance(node.iter, (ast.Tuple, ast.List)):
            yield from visit(node.iter, scopes, class_body=class_body)
            targets = node.target.elts if isinstance(node.target, (ast.Tuple, ast.List)) else [node.target]
            rows = ([item.elts for item in node.iter.elts if isinstance(item, (ast.Tuple, ast.List))]
                    if isinstance(node.target, (ast.Tuple, ast.List)) else [[item] for item in node.iter.elts])
            for index, target in enumerate(targets):
                if isinstance(target, ast.Name) and len(rows) == len(node.iter.elts):
                    for row in rows:
                        bind(target.id, row[index] if len(row) == len(targets) else None)
                else:
                    yield from visit(target, scopes, class_body=class_body)
            for child in (*node.body, *node.orelse):
                yield from visit(child, scopes, class_body=class_body)
        else:
            for child in ast.iter_child_nodes(node):
                value = node.value if ((isinstance(node, (ast.Assign, ast.AnnAssign))
                                        or (values and isinstance(node, ast.NamedExpr)))
                                       and isinstance(child, ast.Name) and isinstance(child.ctx, ast.Store)
                                       and (values or isinstance(node.value, ast.Call))) else None
                yield from visit(child, scopes, class_body=class_body, assigned=value)

    return list(visit(tree, ({},)))


def _python_import_candidates(node, scopes, *, resolve_lazy=True):
    if isinstance(node, ast.Attribute):
        return {f'{base}.{node.attr}' if base else None
                for base in _python_import_candidates(node.value, scopes, resolve_lazy=False)}
    if not isinstance(node, ast.Name):
        return {None}
    for index, scope in enumerate(scopes):
        if node.id in scope:
            names = set()
            for source in scope[node.id]:
                if isinstance(source, str):
                    names.add(source)
                elif isinstance(source, ast.Call) and resolve_lazy:
                    factories = _python_import_candidates(source.func, scopes[index:], resolve_lazy=False)
                    names.update('odoo._lt' if factory in _PYTHON_LAZY_FACTORIES else None for factory in factories)
                else:
                    names.add(None)
            return names
    return {None}


def _python_translation_source(node, scopes):
    func = node.func
    if isinstance(func, ast.Attribute) and func.attr == '_' and (
        (isinstance(func.value, ast.Attribute) and func.value.attr == 'env')
        or (isinstance(func.value, ast.Name) and func.value.id == 'env')
    ):
        bindings = {'odoo._'}
    else:
        bindings = _python_import_candidates(func, scopes)
    if not bindings & _PYTHON_TRANSLATORS:
        return None
    location = f'{func.lineno}:{func.col_offset + 1}'
    if bindings - _PYTHON_TRANSLATORS:
        message = f'{location}: Python translation binding is reassigned or ambiguous.'
        raise ValueError(message)
    source = node.args[0] if node.args else next((item.value for item in node.keywords if item.arg == 'source'), None)
    match source:
        case ast.Constant(value=str()):
            return source
        case _:
            message = f'{location}: Python translation source is not a string literal.'
            raise ValueError(message)


def _python_prose(raw):
    labels = []
    relational = {'Many2one': 1, 'One2many': 2, 'Many2many': 4, 'Selection': 1, 'Reference': 1}

    def selection(node):
        if isinstance(node, (ast.List, ast.Tuple)):
            labels.extend(pair.elts[1] for pair in node.elts if isinstance(pair, (ast.Tuple, ast.List)) and len(pair.elts) == 2)

    for node, scopes in _python_prose_nodes(ast.parse(raw)):
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == '_description' for t in node.targets):
            labels.append(node.value)
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        name = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ''
        if source := _python_translation_source(node, scopes):
            labels.append(source)
        elif node.args and name in {'UserError', 'ValidationError', 'AccessError', 'MissingError', 'RedirectWarning'}:
            labels.append(node.args[0])
        elif isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name):
            if func.value.id == 'fields':
                labels.extend(node.args[relational.get(name, 0):relational.get(name, 0) + 1])
                labels.extend(keyword.value for keyword in node.keywords if keyword.arg in ('string', 'help'))
                if name in ('Selection', 'Reference') and node.args:
                    selection(node.args[0])
                for keyword in node.keywords:
                    if keyword.arg in ('selection', 'selection_add'):
                        selection(keyword.value)
            elif func.value.id == 'models' and name == 'Constraint':
                labels.extend(node.args[1:2])
    return {(f'{node.lineno}:{node.col_offset + 1}', node.value) for node in labels
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value.strip()}


_GATE_ARGPARSE = {
    'ArgumentParser': {'description', 'epilog', 'usage'},
    'add_parser': {'description', 'epilog', 'help', 'usage'},
    'add_argument': {'help'},
    'add_argument_group': {'title', 'description'},
    'add_mutually_exclusive_group': set(),
    'add_subparsers': {'title', 'description', 'help'},
}
_GATE_DIAGNOSTICS = {'reason', 'diagnostic', 'message', 'error'}
_GATE_LOG_METHODS = {'debug', 'info', 'warning', 'error', 'critical', 'exception', 'log'}
_GATE_PRINTF = re.compile(r'%%|%(?:\([^)]+\))?[#0 +\-]*(?:\d+|\*)?(?:\.(?:\d+|\*))?[hlL]?[diouxXeEfFgGcrsa]')
_GATE_MACHINE_TEXT = re.compile(r'(?:[-\w.]+/)+[-\w./]+|(?:/|\./|\.\./|~/)[^\s]+|[A-Z][A-Z0-9_]*[_=:][A-Z0-9_]*|'
                                r'[-\w]+\.(?:py|js|json|log|csv|txt)|(?:[\w.-]+=(?:%\w+|\{\d+\})\s*)+')
_GATE_DIAGNOSTIC_TOKEN = re.compile(r'[-_.\da-z]+')
_GATE_USAGE_COMMAND = re.compile(r'[ \t]+python(?:\d+(?:\.\d+)?)?[ \t]+(?:\S+/)?run_gate\.py(?:\s|$)')


def _gate_bindings(node, scopes):
    if isinstance(node, ast.Name):
        for index, scope in enumerate(scopes):
            if node.id in scope:
                return scope[node.id], scopes[index:]
    return (), scopes


def _gate_factory(node, scopes, factory, methods=(), seen=frozenset()):
    if node in seen:
        return False
    if isinstance(node, ast.Call):
        func = node.func
        return (factory in _python_import_candidates(func, scopes, resolve_lazy=False)
                or (isinstance(func, ast.Attribute) and func.attr in methods
                    and _gate_factory(func.value, scopes, factory, methods, seen | {node})))
    bindings, parents = _gate_bindings(node, scopes)
    return any(_gate_factory(binding, parents, factory, methods, seen | {node}) for binding in bindings)


def _gate_printf(text):
    start = 0
    for match in _GATE_PRINTF.finditer(text):
        yield text[start:match.start()]
        yield '%' if match[0] == '%%' else None
        start = match.end()
    yield text[start:]


def _gate_templates(node, scopes, seen=frozenset()):
    slot = ((None,),)
    if node in seen:
        return slot

    def parts(child):
        return _gate_templates(child, scopes, seen | {node})

    def combine(children):
        rows = tuple(islice(product(*(parts(child) for child in children)), 65))
        return tuple(sum(row, ()) for row in rows) if len(rows) <= 64 else slot

    match node:
        case ast.Constant(value=str() as text):
            return ((text,),)
        case ast.Name():
            bindings, parents = _gate_bindings(node, scopes)
            return tuple(dict.fromkeys(pieces for value in bindings
                                       for pieces in _gate_templates(value, parents, seen | {node}))) or slot
        case ast.JoinedStr(values=values):
            return combine(values)
        case ast.FormattedValue(value=value, conversion=-1, format_spec=None):
            return parts(value)
        case ast.BinOp(left=left, op=ast.Add(), right=right):
            return combine((left, right))
        case ast.BinOp(left=left, op=ast.Mod()):
            return tuple(tuple(piece for item in row for piece in (_gate_printf(item) if item is not None else (None,)))
                         for row in parts(left))
        case ast.IfExp(body=body, orelse=alternate):
            return (*parts(body), *parts(alternate))
        case ast.BoolOp(op=ast.Or(), values=values):
            return tuple(piece for value in values for piece in parts(value))
        case ast.Call(func=ast.Attribute(value=template, attr='format')):
            return tuple(tuple(piece for item in row for piece in _gate_format(item)) for row in parts(template))
        case ast.Call(func=ast.Attribute(attr='get'), args=[ast.Constant(value=str() as key), default]) if key in _GATE_DIAGNOSTICS:
            return parts(default) if not (isinstance(default, ast.Constant) and default.value is None) else (('',),)
    return slot


def _gate_format(text):
    if text is not None:
        for literal, field, _spec, _conversion in Formatter().parse(text):
            yield literal
            if field is not None:
                yield None
    else:
        yield None


def _gate_forwarded(node, scopes, *, diagnostic=False, seen=frozenset()):
    if node in seen:
        return False

    def forwarded(child, enclosing=scopes):
        return _gate_forwarded(child, enclosing, diagnostic=diagnostic, seen=seen | {node})

    match node:
        case ast.Call(func=ast.Attribute(attr='get'), args=[ast.Constant(value=str() as key)]):
            return key in _GATE_DIAGNOSTICS
        case ast.Subscript(slice=ast.Constant(value=str() as key)):
            return key in _GATE_DIAGNOSTICS
        case ast.Call(func=ast.Name(id='str'), args=[value]):
            return forwarded(value)
        case ast.Call(func=ast.Attribute(value=ast.Constant(value=str() as sep), attr='join'), args=[value]):
            return not any(char.isalpha() for char in sep) and forwarded(value)
        case ast.Call(func=func):
            return 'json.dumps' in _python_import_candidates(func, scopes, resolve_lazy=False)
        case ast.Name():
            bindings, parents = _gate_bindings(node, scopes)
            return bool(bindings) and all(
                forwarded(value, parents) or (diagnostic and isinstance(value, ast.Constant) and isinstance(value.value, str))
                for value in bindings
            )
        case ast.arg() | ast.ExceptHandler():
            return diagnostic
        case ast.Constant(value=str() as text):
            return not text.strip()
        case ast.BinOp(left=left, op=ast.Add(), right=right):
            return forwarded(left) and forwarded(right)
        case ast.JoinedStr(values=values):
            return all(isinstance(value, ast.Constant) or forwarded(value) for value in values)
        case ast.FormattedValue(value=value):
            return forwarded(value)
        case ast.ListComp(elt=ast.JoinedStr(values=values), generators=generators):
            targets = {name.id for generator in generators for name in ast.walk(generator.target) if isinstance(name, ast.Name)}
            return (any(isinstance(value, ast.FormattedValue) and forwarded(value) for value in values)
                    and all((isinstance(value, ast.Constant) and not any(char.isalpha() for char in value.value))
                            or (isinstance(value, ast.FormattedValue) and isinstance(value.value, ast.Name)
                                and value.value.id in targets) or forwarded(value) for value in values))
        case ast.Attribute(value=value, attr='SUPPRESS'):
            return 'argparse' in _python_import_candidates(value, scopes, resolve_lazy=False)
    return False


def _gate_exit_message(node):
    match node:
        case ast.Constant(value=int() | None) | ast.Call(func=ast.Name(id='main' | 'int')):
            return
    yield node, 'console', True


def _gate_message_sources(node, scopes):
    if isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call) and node.exc.args:
        func = node.exc.func
        name = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ''
        if name == 'SystemExit':
            yield from _gate_exit_message(node.exc.args[0])
        elif name.endswith(('Error', 'Exception', 'Failure')) or name in {'EvidenceUnavailable', 'EvidenceNotRun', '_CheckFailed'}:
            if name == 'DevToolsError':
                yield from ((arg, 'diagnostic', False) for arg in node.exc.args[1:2])
            else:
                yield node.exc.args[0], 'diagnostic', True
    elif isinstance(node, ast.Assert) and node.msg is not None:
        yield node.msg, 'diagnostic', True
    elif isinstance(node, ast.Dict):
        for key, value in zip(node.keys, node.values):
            if isinstance(key, ast.Constant) and key.value in _GATE_DIAGNOSTICS:
                yield value, 'diagnostic', False
    elif isinstance(node, ast.Assign) and any(
        isinstance(target, ast.Subscript) and isinstance(target.slice, ast.Constant) and target.slice.value in _GATE_DIAGNOSTICS
        for target in node.targets
    ):
        yield node.value, 'diagnostic', False
    if not isinstance(node, ast.Call):
        return
    func = node.func
    imports = _python_import_candidates(func, scopes, resolve_lazy=False)
    name = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ''
    receiver = func.value if isinstance(func, ast.Attribute) else None
    printer = 'builtins.print' in imports or (name == 'print' and receiver is None and not _gate_bindings(func, scopes)[0])
    writer = bool(imports & {'sys.stdout.write', 'sys.stderr.write'})
    if 'argparse.ArgumentParser' in imports or _gate_factory(receiver, scopes, 'argparse.ArgumentParser', _GATE_ARGPARSE):
        member = 'ArgumentParser' if 'argparse.ArgumentParser' in imports else name
        for keyword in node.keywords:
            if (keyword.arg in _GATE_ARGPARSE.get(member, ()) or (keyword.arg is None and member in _GATE_ARGPARSE)
                    or (member in ('error', 'exit') and keyword.arg == 'message')):
                yield keyword.value, keyword.arg or 'unknown', True
        if member == 'ArgumentParser':
            for arg, field in zip(node.args[1:4], ('usage', 'description', 'epilog')):
                yield arg, field, True
        elif member in ('error', 'exit'):
            index = int(member == 'exit')
            yield from ((arg, 'diagnostic', True) for arg in node.args[index:index + 1])
    elif 'sys.exit' in imports:
        for arg in node.args[:1]:
            yield from _gate_exit_message(arg)
    elif printer or writer:
        required = writer or not any(isinstance(arg, (ast.Constant, ast.JoinedStr)) for arg in node.args) or len(node.args) == 1
        yield from ((arg, 'console', required) for arg in node.args)
    elif name in _GATE_LOG_METHODS and (f'logging.{name}' in imports or _gate_factory(receiver, scopes, 'logging.getLogger')):
        index = int(name == 'log')
        for arg in node.args[index:index + 1]:
            yield arg, 'log-format' if len(node.args) > index + 1 else 'diagnostic', True
    elif name == 'add_note' or (isinstance(receiver, ast.Name) and receiver.id == 'errors' and name == 'append'):
        yield from ((arg, 'diagnostic', name == 'add_note') for arg in node.args[:1])
    elif name == 'update' and any(keyword.arg == 'verdict' for keyword in node.keywords):
        yield from ((keyword.value, 'diagnostic', False) for keyword in node.keywords if keyword.arg in _GATE_DIAGNOSTICS)
    elif name == 'write' and node.args and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str):
        source = node.args[0]
        if source.value.startswith('{"diagnostic":'):
            with suppress(json.JSONDecodeError):
                if isinstance(text := json.loads(source.value).get('diagnostic'), str):
                    yield ast.copy_location(ast.Constant(value=text), source), 'diagnostic', False
    elif receiver is None:
        positions = {'_require': 1, '_blocked': 0, '_blocked_further': 0, '_result': 1, '_wait': 3}
        if name in positions:
            yield from ((arg, 'diagnostic', True) for arg in node.args[positions[name]:positions[name] + 1])
        if name in positions or name in {'finish', '_eventually', '_wait_intake'}:
            for keyword in node.keywords:
                if keyword.arg in _GATE_DIAGNOSTICS:
                    yield keyword.value, 'diagnostic', True


def _gate_text(text, field):
    text = _MD_INLINE_QUOTE.sub('', _MD_CODE.sub('', text))
    if '\n' in text:
        visible = {number for number, _, _ in _markdown_lines(text)}
        kept, fence, example = [], None, False
        for number, line in enumerate(text.splitlines(keepends=True), 1):
            if marker := _MD_FENCE.match(line.rstrip('\r\n')):
                if fence is None:
                    fence = marker[1]
                elif marker[1].startswith(fence) and not marker[2].strip():
                    fence = None
            elif (not fence and number in visible and not (example and line.startswith(('  ', '\t')))
                    and not (field in ('console', 'usage') and _GATE_USAGE_COMMAND.match(line))):
                kept.append(line)
                if line.strip():
                    example = field == 'epilog' and line.startswith('Example') and line.rstrip().endswith(':')
        if fence:
            message = 'Unclosed code fence in gate operator text.'
            raise ValueError(message)
        text = ''.join(kept)
    if text.strip() and not _GATE_MACHINE_TEXT.fullmatch(text.strip()):
        return text
    return None


def _gate_message_texts(source, field, scopes, *, required):
    texts, unresolved = set(), False
    try:
        for template in _gate_templates(source, scopes):
            if field in ('help', 'log-format'):
                template = tuple(piece for part in template for piece in (_gate_printf(part) if part is not None else (None,)))
            static = ''.join(part for part in template if part is not None).strip()
            if not any(char.isalpha() for char in static):
                unresolved |= None in template
                continue
            if (_GATE_MACHINE_TEXT.fullmatch(static)
                    or (field == 'diagnostic' and not required and _GATE_DIAGNOSTIC_TOKEN.fullmatch(static))):
                continue
            slots = iter(range(len(template)))
            text = ''.join(part if part is not None else f'{{{next(slots)}}}' for part in template)
            if value := _gate_text(text, field):
                texts.add(value)
    except ValueError:
        unresolved = True
    return texts, unresolved


def _gate_python_prose(raw):
    tree = ast.parse(raw)
    assigned_before = {statement: previous for parent in ast.walk(tree) for _, children in ast.iter_fields(parent)
                       if isinstance(children, list) for previous, statement in pairwise(children)
                       if isinstance(previous, ast.Assign)}
    terms = {}
    for node, scopes in _python_prose_nodes(tree, values=True):
        for source, field, required in _gate_message_sources(node, scopes):
            previous = assigned_before.get(node)
            if isinstance(source, ast.Name) and previous and any(
                isinstance(target, ast.Name) and target.id == source.id for target in previous.targets
            ):
                source = previous.value
            location = f'{source.lineno}:{source.col_offset + 1}:{field}'
            texts, unresolved = _gate_message_texts(source, field, scopes, required=required)
            for index, text in enumerate(sorted(texts)):
                terms[f'{location}:{index}'] = text
            if required and unresolved and not _gate_forwarded(source, scopes, diagnostic=field == 'diagnostic') and not (
                isinstance(source, ast.Constant) and source.value is None
            ):
                terms[f'{location}:unresolved'] = None
    return terms


def _scss_prose(raw):
    source = _SCSS.sub(lambda token: re.sub(r'[^\n]', ' ', token[0]) if token[0].startswith(('//', '/*')) else token[0],
                       raw.decode('utf-8-sig'))
    for match in re.finditer(r'(?:^|[;{}])\s*content\s*:\s*([^;}]+)', source):
        value = match[1].strip()
        if value in ('normal', 'none', 'initial', 'inherit', 'unset'):
            continue
        if not (literal := re.fullmatch(r'''(["'])([^\\]*?)\1''', value)) or '#{' in value:
            message = 'Unsupported SCSS content expression.'
            raise ValueError(message)
        if literal[2].strip():
            start = match.start(1)
            yield f"{source.count(chr(10), 0, start) + 1}:{start - source.rfind(chr(10), 0, start)}", literal[2]


def _csv_prose(raw):
    rows = csv.DictReader(io.StringIO(raw.decode('utf-8-sig'), newline=''), strict=True)
    if not rows.fieldnames or 'name' not in rows.fieldnames:
        message = 'Access CSV lacks a name column.'
        raise ValueError(message)
    for row in rows:
        if None in row or row['name'] is None:
            message = 'Malformed access CSV row.'
            raise ValueError(message)
        if row['name'].strip():
            yield f'{rows.line_num}:name', row['name']


_ESLINT_PROSE = r'''
const fs = require("node:fs");
const path = require("node:path");
const tool = path.dirname(fs.realpathSync(process.argv[1]));
const {parse} = require(require.resolve("espree", {paths: [tool]}));
const {attributes, sources} = JSON.parse(fs.readFileSync(0, "utf8"));
const visible = new Set([...attributes, "description", "message", "innerText", "textContent"]);
const prop = (node) => node?.type === "Identifier" ? node.name : node?.value;
const result = Object.fromEntries(Object.entries(sources).map(([ref, source]) => {
    const options = {ecmaVersion: "latest", loc: true};
    try {
        let program;
        try {
            program = parse(source, {...options, sourceType: "module"});
        } catch {
            program = parse(source, {...options, sourceType: "script"});
        }
        const terms = {}, markup = {};
        const locationOf = (node) => `${node.loc.start.line}:${node.loc.start.column + 1}`;
        const translations = new Set(["_t", "_lt"]);
        for (const statement of program.body) {
            if (statement.type === "ImportDeclaration" && statement.source.value.endsWith("/translation")) {
                for (const {imported, local} of statement.specifiers) {
                    if (translations.has(imported?.name)) translations.add(local.name);
                }
            }
        }
        const read = (node, required = false) => {
            if (!node) return;
            const location = locationOf(node);
            let value;
            if (node.type === "Literal" && typeof node.value === "string") value = node.value;
            if (node.type === "TemplateLiteral" && !node.expressions.length) value = node.quasis[0].value.cooked;
            if (typeof value === "string") {
                if (value.trim()) terms[location] = value;
            } else if (required || node.type === "TemplateLiteral") {
                throw Error("Unsupported JavaScript prose expression.");
            } else if (node.type === "ConditionalExpression") {
                read(node.consequent);
                read(node.alternate);
            } else if (node.type === "LogicalExpression") {
                read(node.left);
                read(node.right);
            } else if (node.type === "BinaryExpression" && node.operator === "+") {
                if ([node.left, node.right].some((child) => typeof child.value === "string" || child.type === "TemplateLiteral")) {
                    throw Error("Unsupported concatenated JavaScript prose expression.");
                }
            }
        };
        const walk = (node) => {
            if (!node?.type) return;
            const name = prop(node.callee?.property ?? node.callee);
            if (node.type === "CallExpression") {
                if (translations.has(name)) read(node.arguments[0], true);
                if (["createTextNode", "append", "prepend", "replaceChildren"].includes(name)) {
                    node.arguments.forEach((argument) => read(argument));
                }
                if (name === "setAttribute" && visible.has(node.arguments[0]?.value)) read(node.arguments[1]);
                if (name === "add" && prop(node.callee.object) === "notification") read(node.arguments[0]);
            }
            if (node.type === "Property" && visible.has(prop(node.key))) read(node.value);
            if (node.type === "AssignmentExpression") {
                const property = prop(node.left.property);
                if (visible.has(property)) read(node.right);
                if (property === "innerHTML" && typeof node.right.value === "string") {
                    markup[locationOf(node.right)] = [node.right.value];
                }
            }
            if (node.type === "TaggedTemplateExpression" && ["html", "xml", "markup"].includes(prop(node.tag))) {
                markup[locationOf(node.quasi)] = node.quasi.quasis.map(({value}) => value.cooked);
                node.quasi.expressions.forEach((expression) => read(expression));
            }
            for (const child of Object.values(node)) {
                if (Array.isArray(child)) child.forEach(walk);
                else walk(child);
            }
        };
        walk(program);
        return [ref, {terms, markup}];
    } catch (error) {
        return [ref, {error: error instanceof SyntaxError ? "JavaScript prose source did not parse." : error.message}];
    }
}));
process.stdout.write(JSON.stringify(result));
'''


def _javascript_prose(sources, eslint):
    if not sources:
        return {}
    node, eslint = shutil.which('node'), eslint or shutil.which('eslint')
    if not node or not eslint:
        return {ref: {'error': 'Node and the project ESLint parser are required for JavaScript prose.'} for ref in sources}
    inputs, invalid = {}, {}
    for ref, raw in sources.items():
        try:
            inputs[ref] = raw.decode('utf-8-sig')
        except UnicodeDecodeError:
            invalid[ref] = {'error': 'JavaScript prose source is not UTF-8.'}
    payload = {'attributes': sorted(_UI_ATTRIBUTES), 'sources': inputs}
    result = subprocess.run((node, '-e', _ESLINT_PROSE, str(eslint)), input=json.dumps(payload),
                            text=True, capture_output=True, check=False)
    if result.returncode:
        return invalid | {ref: {'error': 'The ESLint prose parser did not complete.'} for ref in inputs}
    return invalid | json.loads(result.stdout)


def _prose_terms(ref, path, blobs, javascript):
    raw = blobs[ref]
    suffix = Path(path).suffix
    if suffix == '.js':
        if error := javascript[ref].get('error'):
            raise ValueError(error)
        terms = javascript[ref]['terms']
        for location, parts in javascript[ref]['markup'].items():
            if any(part is None for part in parts):
                message = 'Unsupported escape in JavaScript markup.'
                raise ValueError(message)
            fragment = '<?crm-prose?>'.join(parts)
            terms.update((f'{location}:markup:{key}', text)
                         for key, text in _xml_prose(f'<template>{fragment}</template>'.encode()))
        return terms
    if suffix == '.md':
        return dict(_markdown_prose(raw, review_document=path == _PR_DOCUMENT))
    if suffix == '.json':
        value = json.loads(raw, object_pairs_hook=_json_object)
        if (not isinstance(value, dict) or not isinstance(value.get('panels'), list)
                or not all(isinstance(panel, dict) for panel in value['panels'])):
            message = 'Dashboard does not contain a valid panel list.'
            raise ValueError(message)
        return dict(_dashboard_prose(value))
    if _gate_python(path):
        return _gate_python_prose(raw)
    return dict({'.py': _python_prose, '.xml': _xml_prose, '.scss': _scss_prose, '.csv': _csv_prose}[suffix](raw))


def _gate_python(path):
    return path.startswith('addons/crm/tests/offline_gate/') and path.endswith('.py')


def _scoped_prose(path):
    return (path in _DOCUMENTS or path == 'addons/crm/security/ir.access.csv' or _gate_python(path)
            or (not _test_path(path) and Path(path).suffix in _LANGUAGES))


def _unchanged_prose_location(location, hunks):
    line, separator, suffix = location.partition(':')
    if not separator or not line.isdecimal():
        return None
    line, shift = int(line), 0
    for hunk in hunks:
        start, removed = hunk['old']
        if line < start or (not removed and line == start):
            break
        if removed and line < start + removed:
            return None
        shift += hunk['new'][1] - removed
    return f'{line + shift}:{suffix}'


def _prose_audit(repo, status, hunks, review, eslint):
    paths = {names[0]: (f':{names[0]}', f'{PIN}:{names[0]}' if code == 'M' else None)
             for code, names in status if _scoped_prose(names[0])}
    blobs = _read_blobs(repo, [ref for pair in paths.values() for ref in pair if ref])
    javascript = _javascript_prose({ref: raw for ref, raw in blobs.items() if ref.endswith('.js')}, eslint)
    edits = {}
    for hunk in hunks:
        edits.setdefault(hunk['path'], []).append(hunk)
    findings, inventory = [], []
    for path, (target, original) in sorted(paths.items()):
        try:
            after = _prose_terms(target, path, blobs, javascript)
            before = _prose_terms(original, path, blobs, javascript) if original else {}
        except (SyntaxError, ValueError, expat.ExpatError, csv.Error) as error:
            findings.append({'path': path, 'reason': f'Prose extraction did not complete: {error}'})
            continue
        for location, text in before.items():
            current = _unchanged_prose_location(location, edits.get(path, ()))
            if current in after and after[current] == text:
                del after[current]
        records = review.get(path, ())
        entries = {record['location']: record for record in records}
        repeated = {location for location, count in Counter(record['location'] for record in records).items() if count > 1}
        for location, text in sorted(after.items()):
            if text is None:
                findings.append({'path': path, 'location': location, 'reason': 'Cannot extract gate operator text.'})
                continue
            technical = path in _DOCUMENTS or (_gate_python(path) and location.split(':')[2] == 'epilog')
            text_class = 'technical' if technical else 'short-form'
            inventory.append({'path': path, 'location': location, 'class': text_class, 'text': text})
            entry = entries.pop(location, {})
            if location in repeated or not _prose_complete(entry, text, text_class):
                findings.append({'path': path, 'location': location, 'reason': 'Missing or invalid review for exact text.'})
            else:
                inventory[-1]['verdicts'] = [item['verdict'] for item in entry['passes']]
                if remaining := entry['passes'][-1].get('violations'):
                    fields = ('principle', 'quote', 'name', 'rewrite', 'reason')
                    inventory[-1]['remaining_violations'] = [{field: row[field] for field in fields} for row in remaining]
        if entries:
            findings.append({'path': path, 'reason': 'Review names locations outside the staged prose inventory.'})
    return findings, inventory


def _is_string(value):
    return isinstance(value, str)


def _strings(value):
    return isinstance(value, list) and all(map(_is_string, value))


def _fields_match(record, fields):
    return isinstance(record, dict) and all(key not in record or check(record[key]) for key, check in fields.items())


def _valid_prose_pass(record):
    if not _fields_match(record, dict.fromkeys(('text', 'verdict'), _is_string)):
        return False
    scores, violations = record.get('scorecard'), record.get('violations', [])
    return (isinstance(scores, dict) and all(
                _fields_match(score, dict.fromkeys(('severity', 'worst_quote'), _is_string)) for score in scores.values())
            and isinstance(violations, list) and all(
                _fields_match(row, dict.fromkeys(('principle', 'quote', 'name', 'rewrite', 'reason'), _is_string))
                for row in violations))


def _valid_prose_records(records):
    return isinstance(records, list) and all(
        _fields_match(record, dict.fromkeys(('class', 'location'), _is_string))
        and bool(record.get('location', '').strip()) and isinstance(record.get('passes'), list)
        and all(map(_valid_prose_pass, record['passes']))
        for record in records)


def _review_section(review, name, retained, check, errors, *, keyed=False, fields=None):
    records = review.get(name, {})
    if not isinstance(records, dict):
        errors.add(name)
        return {}
    current = {}
    for key, record in records.items():
        if isinstance(key, str) and (key.partition(':')[0] if keyed else key) in retained:
            if not check(record):
                errors.add(name)
                continue
            current[key] = record if fields is None else {field: record[field] for field in fields if field in record}
            if name == 'hunks' and 'introduced_defect' in current[key]:
                defect = current[key]['introduced_defect']
                current[key]['introduced_defect'] = {field: defect[field] for field in ('commit', 'before', 'reason')}
    return current


def _review_input(review, digest, retained):
    if review is None:
        return {}, False, []
    if not isinstance(review, dict) or not isinstance(review.get('index'), str):
        return {}, False, ['index']
    if review['index'] != digest:
        return {}, False, []
    hunk = {'requirements': _strings, 'integration_point': _is_string, 'introduced_defect': _defect_evidence,
            'approved': lambda value: type(value) is bool}
    comment = {'disposition': _is_string, 'reason': _is_string, 'false_positives': _strings}
    source = {'reason': _is_string, 'approved': lambda value: type(value) is bool,
              'guards': lambda value: isinstance(value, list), 'reuse': lambda value: isinstance(value, dict),
              'revalidation': _strings, 'unnamed_mechanisms': _strings}
    errors, current = set(), {}
    for name, fields in [('hunks', hunk), ('comments', comment), ('removed_comments', comment), ('source', source)]:
        current[name] = _review_section(review, name, retained, lambda row: _fields_match(row, fields), errors,
                                        keyed=name != 'source', fields=None if name == 'source' else fields)
    current['prose'] = _review_section(review, 'prose', retained, _valid_prose_records, errors)
    for name in ('declined_qa_findings', 'preexisting_defects'):
        if isinstance(review.get(name), list):
            current[name] = review[name]
        elif name in review:
            errors.add(name)
    return current, True, sorted(errors)


def _staged_audit_selection(repo, status):
    index = _git(repo, 'ls-files', '--stage', '-z').decode('utf-8', errors='surrogateescape')
    regular = set()
    for entry in index.split('\0'):
        metadata, _, path = entry.partition('\t')
        if metadata.endswith(' 0') and metadata.startswith(('100644 ', '100755 ')):
            regular.add(path)
    approved = {'A': _NEW, 'M': _UPDATES}
    retained = [(code, names) for code, names in status if code in approved
                and names[0] in approved[code] and names[0] in regular]
    candidate_paths = {names[0] for code, names in status if code == 'M'
                       and names[0] in _TRACE_CANDIDATE_RANGES and names[0] in regular}
    return retained, candidate_paths


_REQUIRED_GUARDS = {'addons/crm/controllers/offline.py': {'_validate_envelope', '_validate_intent'}}
_ESLINT_SOURCE_SYMBOLS = r'''
function sourceSymbols(parsed) {
    const functions = [], definitions = [], references = [], guards = [];
    const standalone = new Set();
    const span = ({loc}) => [loc.start.line, loc.end.line];
    const functionTypes = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
    const { analyze } = require(require.resolve("eslint-scope", {paths: [tool]}));
    const manager = analyze(parsed, {ecmaVersion: 2022, sourceType: parsed.sourceType});
    const bindings = new Map(manager.scopes.flatMap(({references}) => references
        .filter(({resolved, from}) => resolved?.scope.variableScope === from.variableScope)
        .map(({identifier, resolved}) => [identifier, resolved])));
    const INPUT = 1, STATE = 2;
    function origin(node, inInitializer = false) {
        if (!node?.type || functionTypes.has(node.type)) return 0;
        if (node.type === "ThisExpression" || (node.type === "Identifier" && node.name === "self")) return STATE;
        if (node.type === "Identifier") {
            const binding = bindings.get(node);
            const [definition] = binding?.defs ?? [];
            if (definition?.type === "Parameter") return node.name === "env" ? STATE : INPUT;
            if (definition?.type === "Variable" && definition.node.end <= node.start) {
                const value = origin(definition.node.init, true);
                return binding.references.some((ref) => ref.isWrite() && !ref.init) ? value & INPUT : value;
            }
            return 0;
        }
        const read = (child) => origin(child, inInitializer);
        const combine = (value, child) => value | read(child);
        if (node.type === "MemberExpression") {
            return read(node.object) | (node.computed ? read(node.property) : 0);
        }
        if (node.type === "Property") return read(node.value) | (node.computed ? read(node.key) : 0);
        if (node.type === "AwaitExpression") {
            const arg = node.argument.type === "ChainExpression" ? node.argument.expression : node.argument;
            const receiver = arg.type === "CallExpression" ? arg.callee.object : arg;
            return read(receiver) === INPUT ? read(arg) : STATE;
        }
        if (node.type === "CallExpression" || node.type === "NewExpression") {
            const {callee, arguments: args} = node;
            const receiver = read(callee) & (node.type === "CallExpression" && callee.type === "Identifier"
                ? STATE : INPUT | STATE);
            const value = args.reduce(combine, receiver);
            const parsesInput = callee.type === "MemberExpression" && !callee.computed && (
                callee.property.name === "json" || (callee.object.name === "JSON" && callee.property.name === "parse")
            );
            return !inInitializer || parsesInput ? value : value & STATE;
        }
        return Object.values(node).reduce((value, child) => Array.isArray(child)
            ? child.reduce(combine, value) : combine(value, child), 0);
    }
    function readsInput(node) {
        if (node.type === "LogicalExpression" && node.operator === "||") {
            return readsInput(node.left) || readsInput(node.right);
        }
        return origin(node) === INPUT;
    }
    function rejects(branch) {
        const body = branch.type === "BlockStatement" ? branch.body : [branch];
        const tail = body.at(-1);
        if (body.length === 1) {
            return tail.type === "ThrowStatement" || (tail.type === "ReturnStatement" && (
                !tail.argument || (tail.argument.type === "Literal" && [null, false].includes(tail.argument.value))
            ));
        }
        if (body.length !== 2) {
            return false;
        }
        const [first] = body;
        if (first.type === "ExpressionStatement" && first.expression.type === "CallExpression" &&
            tail.type === "ReturnStatement" && tail.argument?.type === "Literal" && tail.argument.value === false) {
            return true;
        }
        if (tail.type !== "ThrowStatement" || first.type !== "VariableDeclaration") {
            return false;
        }
        const { declarations, kind } = first;
        const error = tail.argument;
        return kind === "const" && declarations.length === 1 && declarations[0].id.type === "Identifier" &&
            ["CallExpression", "NewExpression"].includes(error.type) &&
            error.arguments.some((arg) => arg.type === "Identifier" && arg.name === declarations[0].id.name);
    }
    function visit(node, scope = "", parent, boundary) {
        if (!node?.type) {
            return;
        }
        if (node.type === "ExpressionStatement") {
            standalone.add(node.expression);
        }
        const { line, column } = node.loc.start;
        const name = node.id?.name || parent?.id?.name || parent?.key?.name || parent?.key?.value;
        if (["ClassDeclaration", "ClassExpression"].includes(node.type)) {
            if (name) {
                definitions.push([scope + name, line]);
            }
            scope += `${name || `@${line}:${column + 1}`}.`;
            boundary = undefined;
        }
        if (functionTypes.has(node.type)) {
            const symbol = scope + (name || `@${line}:${column + 1}`);
            const body = node.body.type === "BlockStatement" ? node.body.body : [node.body];
            const spans = [];
            boundary = spans;
            functions.push([symbol, line, body.map(span)]);
            guards.push([symbol, line, spans]);
            if (name) {
                definitions.push([symbol, line]);
            }
            scope = `${symbol}.`;
        } else if (boundary && node.type === "IfStatement" && readsInput(node.test)) {
            if (rejects(node.consequent)) {
                boundary.push([line, node.consequent.loc.end.line]);
            }
            if (node.alternate && rejects(node.alternate)) {
                if (!rejects(node.consequent)) {
                    const close = parsed.tokens.findLast(({value, end}) =>
                        value === ")" && end > node.test.end && end <= node.consequent.start);
                    boundary.push([line, close.loc.end.line]);
                }
                const otherwise = parsed.tokens.find(({value, start, end}) =>
                    value === "else" && start >= node.consequent.end && end <= node.alternate.start);
                boundary.push([otherwise.loc.start.line, node.alternate.loc.end.line]);
            }
        }
        if (node.type === "VariableDeclarator" && node.id.type === "Identifier") {
            definitions.push([scope + node.id.name, line]);
        }
        for (const child of Object.values(node)) {
            if (Array.isArray(child)) {
                child.forEach((item) => visit(item, scope, node, boundary));
            } else {
                visit(child, scope, node, boundary);
            }
        }
    }
    visit(parsed);
    if (parsed.sourceType === "module" && parsed.body.some((node) => node.type === "ImportDeclaration")) {
        for (const variable of manager.acquire(parsed, true).variables) {
            const [binding] = variable.defs;
            if (variable.defs.length !== 1 || binding.type !== "ImportBinding"
                    || binding.node.type !== "ImportSpecifier") {
                continue;
            }
            const { imported } = binding.node;
            for (const reference of variable.references) {
                if (reference.isReadOnly() && !standalone.has(reference.identifier)) {
                    references.push([binding.parent.source.value, imported.name ?? imported.value,
                        reference.identifier.loc.start.line]);
                }
            }
        }
    }
    return {functions, definitions, references, guards};
}
'''


def _python_import_references(tree):
    imports = {item.asname or item.name: (node.module, item.name, (node.lineno, node.col_offset))
               for node in tree.body if isinstance(node, ast.ImportFrom) and not node.level
               for item in node.names}
    if not imports or any(isinstance(node, ast.ImportFrom) and node.names[0].name == '*' for node in ast.walk(tree)):
        return []
    get_instructions = import_module('dis').get_instructions
    standalone = {(node.value.lineno, node.value.col_offset) for node in ast.walk(tree)
                  if isinstance(node, ast.Expr) and isinstance(node.value, ast.Name)}
    bindings = {name: [] for name in imports}
    loads = []

    def collect(code, module=False):
        for instruction in get_instructions(code):
            op, name = instruction.opname, instruction.argval
            if op in ('STORE_GLOBAL', 'DELETE_GLOBAL') or (module and op in ('STORE_NAME', 'DELETE_NAME')):
                if name in bindings:
                    position = instruction.positions
                    bindings[name].append((position.lineno, position.col_offset) if module else None)
            elif (op == 'LOAD_GLOBAL' or (module and op == 'LOAD_NAME')) and name in imports:
                position = instruction.positions
                location = position.lineno, position.col_offset
                if None not in location and location > imports[name][2] and location not in standalone:
                    loads.append((name, position.lineno))
        for value in code.co_consts:
            if isinstance(value, type(code)):
                collect(value)

    collect(compile(tree, '<staged source>', 'exec', dont_inherit=True, optimize=0), module=True)
    verified = {name: (module, symbol) for name, (module, symbol, location) in imports.items()
                if bindings[name] == [location]}
    return [(*verified[name], line) for name, line in loads if name in verified]


def _python_rejects(body):
    if len(body) == 1:
        tail = body[0]
        return isinstance(tail, ast.Raise) or (isinstance(tail, ast.Return) and (tail.value is None or (
            isinstance(tail.value, ast.Constant) and (tail.value.value is None or tail.value.value is False)
        )))
    if len(body) != 2:
        return False
    first, tail = body
    if isinstance(first, ast.Expr) and isinstance(first.value, ast.Call):
        return isinstance(tail, ast.Return) and isinstance(tail.value, ast.Constant) and tail.value.value is False
    return (isinstance(first, ast.Assign) and len(first.targets) == 1
            and isinstance(first.targets[0], ast.Name) and isinstance(tail, ast.Raise) and isinstance(tail.exc, ast.Call)
            and any(isinstance(arg, ast.Name) and arg.id == first.targets[0].id
                    for arg in [*tail.exc.args, *(item.value for item in tail.exc.keywords)]))


def _python_guard_input_reader(inputs, body):
    input_value, state = 1, 2
    carriers = {'self', 'cls', 'env'} & inputs
    pending, writes, values = list(body), {}, {}
    while pending:
        node = pending.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
            continue
        pending.extend(ast.iter_child_nodes(node))
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            writes.setdefault(node.id, []).append(node)
        if isinstance(node, (ast.Assign, ast.AnnAssign, ast.NamedExpr)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for target in targets:
                values.update((name, node.value) for name in ast.walk(target)
                              if isinstance(name, ast.Name) and isinstance(name.ctx, ast.Store))

    def origin(node, in_initializer=False):
        if node is None or isinstance(node, ast.Lambda):
            return 0
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            if node.id in carriers:
                return state
            if node.id in inputs:
                return input_value
            stores = writes.get(node.id, ())
            value = 0
            for store in stores:
                source = values.get(store)
                if source is not None and (source.end_lineno, source.end_col_offset) <= (node.lineno, node.col_offset):
                    value |= origin(source, in_initializer=True)
            return value if len(stores) == 1 else value & input_value
        if isinstance(node, ast.Await):
            arg = node.value
            receiver = arg
            if isinstance(arg, ast.Call):
                receiver = arg.func.value if isinstance(arg.func, ast.Attribute) else None
            return origin(arg, in_initializer) if origin(receiver, in_initializer) == input_value else state
        value = 0
        for child in ast.iter_child_nodes(node):
            value |= origin(child, in_initializer)
        if in_initializer and isinstance(node, ast.comprehension):
            return value & state
        if in_initializer and isinstance(node, ast.Call):
            func = node.func
            parses_input = isinstance(func, ast.Attribute) and (func.attr == 'json' or (
                func.attr == 'loads' and isinstance(func.value, ast.Name) and func.value.id == 'json'
            ))
            return value if parses_input else value & state
        return value

    def reads_input(test):
        if isinstance(test, ast.BoolOp) and isinstance(test.op, ast.Or):
            return any(map(reads_input, test.values))
        return origin(test) == input_value

    return reads_input


def _python_guard_spans(node, reads_input, clauses):
    if not reads_input(node.test):
        return
    if isinstance(node, ast.Assert):
        yield node.lineno, node.end_lineno
        return
    rejects = _python_rejects(node.body)
    if rejects:
        yield node.lineno, node.body[-1].end_lineno
    if _python_rejects(node.orelse):
        if not rejects:
            yield node.lineno, max(node.test.end_lineno, node.body[0].lineno - 1)
        start = next(line for line in range(node.body[-1].end_lineno + 1, node.orelse[0].lineno + 1)
                     if (line, node.col_offset) in clauses)
        yield start, node.orelse[-1].end_lineno


def _python_source_symbols(raw):
    tree = ast.parse(raw)
    functions, definitions, guards = [], [], []
    clauses = {token.start for token in tokenize.tokenize(io.BytesIO(raw).readline)
               if token.type == tokenize.NAME and token.string == 'else'}

    def visit(node, scope='', reads_input=None, spans=None):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            symbol = scope + node.name
            definitions.append((symbol, node.lineno))
            if isinstance(node, ast.ClassDef):
                reads_input, spans = None, None
            else:
                args = node.args
                inputs = {arg.arg for arg in (*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg) if arg}
                body = node.body[1:] if ast.get_docstring(node) is not None else node.body
                functions.append((symbol, node.lineno, [(item.lineno, item.end_lineno) for item in body]))
                reads_input, spans = _python_guard_input_reader(inputs, body), []
                guards.append((symbol, node.lineno, spans))
            scope = f'{symbol}.'
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            definitions.append((scope + node.id, node.lineno))
        elif spans is not None and isinstance(node, (ast.If, ast.Assert)):
            spans.extend(_python_guard_spans(node, reads_input, clauses))
        for child in ast.iter_child_nodes(node):
            visit(child, scope, reads_input, spans)

    visit(tree)
    return {'functions': functions, 'definitions': definitions, 'references': _python_import_references(tree),
            'guards': guards}


def _source_evidence(path, raw, javascript):
    try:
        if path.endswith('.py'):
            encoding, _ = tokenize.detect_encoding(io.BytesIO(raw).readline)
            return re.split(r'\r\n?|\n', raw.decode(encoding)), _python_source_symbols(raw)
        if path.endswith('.js') and 'functions' in javascript:
            return re.split(r'\r\n?|[\n\u2028\u2029]', raw.decode('utf-8-sig')), javascript
    except (SyntaxError, UnicodeError, tokenize.TokenError):
        pass
    return [], {}


def _guard_measurement(guard, symbols, source):
    if not isinstance(guard, dict) or not _nonblank(guard.get('symbol')) or type(guard.get('line')) is not int:
        return None
    key = guard['symbol'], guard['line']
    body = symbols.get(key)
    ranges = guard.get('ranges')
    if not body or not isinstance(ranges, list) or not ranges:
        return None
    measured = set()
    for extent in ranges:
        bounds = extent.get('lines') if isinstance(extent, dict) else None
        if not isinstance(bounds, list) or len(bounds) != 2 or not all(type(line) is int for line in bounds):
            return None
        first, last = bounds
        if not (1 <= first <= last <= len(source)
                and any(start == first for start, _ in body) and any(end == last for _, end in body)
                and extent.get('source') == '\n'.join(source[first - 1:last])):
            return None
        measured.update(range(first, last + 1))
    return key, measured


def _guard_changed(spans, edits):
    return edits is None or any(
        (start <= last and first < start + count) if count else first <= start < last
        for first, last in spans for start, count in edits
    )


def _guard_findings(path, source, evidence, guards, *, edits=None):
    if path.endswith(('.py', '.js')) and 'guards' not in evidence:
        return False, False
    required = _REQUIRED_GUARDS.get(path, set())
    symbols = {(symbol, line): body for symbol, line, body in evidence.get('functions', ())}
    explicit = {(symbol, line): spans for symbol, line, spans in evidence.get('guards', ()) if spans}
    whole = {key: [(body[0][0], body[-1][1])] for key, body in symbols.items() if key[0] in required and body}
    bounds = {key: [*body, *explicit.get(key, ())] for key, body in symbols.items()}
    measured = {}
    complete = isinstance(guards, list)
    for guard in guards if complete else ():
        measurement = _guard_measurement(guard, bounds, source)
        if measurement is None or measurement[0] in measured:
            complete = False
        else:
            key, lines = measurement
            measured[key] = lines
    mandatory = {key: {line for first, last in spans for line in range(first, last + 1)}
                 for key, spans in (explicit | whole).items()
                 if key in whole or key in measured or _guard_changed(spans, edits)}
    complete = (complete and required <= {key[0] for key in whole}
                and all(lines <= measured.get(key, set()) for key, lines in mandatory.items()))
    over_limit = any(len(mandatory.get(key, set()) | measured.get(key, set())) > 10 for key in mandatory.keys() | measured.keys())
    return complete, over_limit


_REUSE_KINDS = ('validators', 'helpers', 'error_types')
_REUSE_PROVIDERS = {
    'addons/crm/controllers/offline.py': {
        'helpers': {('odoo/tools/sql.py', 'table_exists')},
        'error_types': {('odoo/exceptions.py', 'AccessError'), ('odoo/exceptions.py', 'UserError')},
    },
    'addons/web/static/src/core/offline/offline_scope.js': {
        'helpers': {
            ('addons/web/static/src/core/crypto.js', 'Crypto'),
            ('addons/web/static/src/core/network/rpc.js', 'rpc'),
            ('addons/web/static/src/core/utils/indexed_db.js', 'IndexedDB'),
        },
    },
}
_PROVIDER_PATH = re.compile(r'(?:[\w-][\w.-]*/)+[\w-][\w.-]*\.(?:py|js)', re.ASCII)


def _provider_module(path):
    if path.endswith('.py'):
        parts = path.removesuffix('.py').split('/')
        if parts[0] == 'addons':
            parts.insert(0, 'odoo')
        if parts[-1] == '__init__':
            parts.pop()
        return '.'.join(parts) if parts[0] == 'odoo' else None
    if match := re.fullmatch(r'(?:odoo/)?addons/([^/]+)/static/(src|tests|lib)/(.+)\.js', path):
        addon, bundle, name = match.groups()
        folder = '' if bundle == 'src' else f'/../{bundle}'
        return f'@{addon}{folder}/{name}'.removesuffix('/index')
    return None


def _verified_provider(use, source, references, pin_definitions, extension):
    if not isinstance(use, dict) or not isinstance(use.get('provider'), dict):
        return None
    provider = use['provider']
    path, symbol, definition = provider.get('path'), provider.get('symbol'), provider.get('line')
    line = use.get('line')
    if not (isinstance(path, str) and _PROVIDER_PATH.fullmatch(path) and path.endswith(extension)
            and _nonblank(symbol) and type(definition) is int and definition > 0
            and type(line) is int and 1 <= line <= len(source) and use.get('source') == source[line - 1]):
        return None
    if (_provider_module(path), symbol, line) not in references:
        return None
    return (path, symbol) if (symbol, definition) in pin_definitions(path) else None


def _reuse_complete(path, reuse, source, evidence, pin_definitions):
    if not isinstance(reuse, dict) or reuse.keys() != set(_REUSE_KINDS):
        return False
    required = _REUSE_PROVIDERS.get(path, {})
    references = set(map(tuple, evidence.get('references', ())))
    extension = Path(path).suffix
    for kind in _REUSE_KINDS:
        entry = reuse[kind]
        if not isinstance(entry, dict) or entry.get('approved') is not True or not isinstance(entry.get('uses'), list):
            return False
        uses = entry['uses']
        if entry.get('disposition') == 'no_provider':
            if uses or required.get(kind) or not _nonblank(entry.get('reason')):
                return False
        elif entry.get('disposition') == 'reused' and uses:
            providers = {_verified_provider(use, source, references, pin_definitions, extension) for use in uses}
            if None in providers or not required.get(kind, set()) <= providers:
                return False
        else:
            return False
    return True


def _volume_audit(repo, paths, review, eslint, *, hunks=None):
    review = review if isinstance(review, dict) else {}
    paths = sorted(path for path in paths if Path(path).suffix in _LANGUAGES)
    records = {path: review[path] if isinstance(review.get(path), dict) else {} for path in paths}
    sources = _read_blobs(repo, [f':{path}' for path in paths if path.endswith(('.py', '.js'))])
    edits = {}
    for hunk in hunks or ():
        edits.setdefault(hunk['path'], []).append(hunk['new'])
    javascript = _js_comments({ref: raw for ref, raw in sources.items() if ref.endswith('.js')}, eslint, symbols=True)
    definitions = {}

    def pin_definitions(path):
        if path not in definitions:
            ref = f'{PIN}:{path}'
            try:
                blobs = _read_blobs(repo, [ref])
                parsed = _js_comments(blobs, eslint, symbols=True).get(ref, {}) if path.endswith('.js') else {}
                _, evidence = _source_evidence(path, blobs[ref], parsed)
            except ValueError:
                evidence = {}
            definitions[path] = set(map(tuple, evidence.get('definitions', ())))
        return definitions[path]

    pending, violations, reuse_pending = [], [], []
    for path, record in records.items():
        ref = f':{path}'
        source, evidence = _source_evidence(path, sources[ref], javascript.get(ref, {})) if ref in sources else ([], {})
        complete, over_limit = _guard_findings(path, source, evidence, record.get('guards'),
                                              edits=edits.get(path, ()) if hunks is not None else None)
        revalidation, mechanisms = record.get('revalidation'), record.get('unnamed_mechanisms')
        if not (complete and record.get('approved') is True and _nonblank(record.get('reason'))
                and 'max_input_guard_lines' not in record and _strings(revalidation) and _strings(mechanisms)):
            pending.append(path)
        if over_limit or (_strings(revalidation) and revalidation) or (_strings(mechanisms) and mechanisms):
            violations.append(path)
        if not _reuse_complete(path, record.get('reuse'), source, evidence, pin_definitions):
            reuse_pending.append(path)
    return pending, violations, reuse_pending


def _require_audit_snapshot(repo, digest, revision):
    if _snapshot(repo) != digest or _git(repo, 'rev-parse', 'HEAD').decode('ascii').strip() != revision:
        message = 'The index or HEAD changed during the audit. Run it again on the final snapshot.'
        raise RuntimeError(message)


def run_staged_audit(repository, run_dir, *, review=None, eslint=None):
    """Audit the Git index against the pinned baseline.

    :param repository: Checkout that owns the index.
    :param run_dir: Private directory for the audit result.
    :param review: Records bound to the index digest, with prose keyed by path and inventory location.
    :param eslint: ESLint executable used to locate its JavaScript parser.
    :return: The verdict and index digest, with ancestry diagnostics on rejection or audit findings otherwise.
    """
    repo = Path(repository).absolute()
    directory = _private_dir(run_dir, repo)
    digest = _snapshot(repo)
    revision = _git(repo, 'rev-parse', 'HEAD').decode('ascii').strip()
    if ancestry := _pinned_ancestry(repo, revision):
        ancestry['changed_path_counts']['head_to_index'] = _changed_path_count(repo, '--cached', revision)
        _require_audit_snapshot(repo, digest, revision)
        result = ancestry | {'index': digest}
        _write(directory, 'staged-audit.json', result)
        return result
    path_data = _git(repo, 'diff', '--cached', '--name-only', '--no-renames', '-z', PIN)
    paths = set(path_data.decode('utf-8', errors='surrogateescape').split('\0')) - {''}
    approved = _NEW | _UPDATES.keys()
    status, diagnostics = _detect_changes(repo, '--cached', PIN, exhaustive=len(paths) <= len(approved))
    retained_status, candidate_paths = _staged_audit_selection(repo, status)
    retained_rows = set(retained_status)
    retained = {names[0] for _, names in retained_status}
    scope = [dict(status=code, paths=names) for code, names in status if (code, names) not in retained_rows]
    init_imports_only = None
    if _INIT in retained:
        pin_init, staged_init = f'{PIN}:{_INIT}', f':{_INIT}'
        registrations = _read_blobs(repo, [pin_init, staged_init])
        try:
            init_imports_only = _init_additions(registrations[pin_init], registrations[staged_init])
        except SyntaxError:
            init_imports_only = False
    current_review, review_matches, review_errors = _review_input(review, digest, retained)
    hunk_paths = retained | candidate_paths
    patch = _git(repo, '--literal-pathspecs', '-c', 'core.quotePath=false', 'diff', '--cached', '--no-prefix',
                 '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', '--unified=0',
                 '--diff-algorithm=minimal', PIN, '--', *sorted(hunk_paths)) if hunk_paths else b''
    hunks = list(_hunk_audit(_hunks(patch), current_review.get('hunks', {}), repo=repo))
    comments, removals, parse_errors = _comment_rows(repo, retained_status, current_review.get('comments', {}), eslint)
    prose_pending, prose_inventory = _prose_audit(repo, retained_status, hunks, current_review.get('prose', {}), eslint)
    missing = sorted(approved - paths)
    volume_review = current_review.get('source', {})
    volume_pending, volume_violations, reuse_pending = _volume_audit(repo, retained, volume_review, eslint, hunks=hunks)
    comment_pending, comment_violations = _comment_findings(comments)
    removed_review = current_review.get('removed_comments', {})
    for item in removals:
        item['review'] = _comment_review(removed_review, item['id'])
        if item['path'] in retained and not (_nonblank(item['review'].get('reason')) and
                item['review'].get('disposition') in ('trimmed', 'removed')):
            comment_pending.append(item['id'])
    missing_patch = sorted(retained - {hunk['path'] for hunk in hunks})
    failed = (scope or missing or missing_patch or init_imports_only is False or volume_violations or comment_violations
              or any(hunk['outside_integration'] or hunk['churn_lines'] or hunk['review'].get('approved') is False
                     for hunk in hunks))
    incomplete = (diagnostics or parse_errors or review_errors or volume_pending or reuse_pending
                  or prose_pending or comment_pending or not all(hunk['traced'] for hunk in hunks)
                  or not isinstance(current_review.get('declined_qa_findings'), list)
                  or not isinstance(current_review.get('preexisting_defects'), list))
    _require_audit_snapshot(repo, digest, revision)
    verdict = 'failed' if failed else ('unverified' if incomplete else 'passed')
    result = {'verdict': verdict, 'pin': PIN, 'index': digest, 'paths': sorted(paths), 'scope_findings': scope,
              'missing_files': missing, 'missing_patch': missing_patch, 'init_imports_only': init_imports_only,
              'hunks': hunks, 'comments': comments,
              'removed_comments': removals, 'parse_errors': parse_errors, 'comment_review_pending': comment_pending,
              'comment_violations': comment_violations, 'source_review_pending': volume_pending,
              'source_violations': volume_violations, 'reuse_review_pending': reuse_pending, 'prose_review_pending': prose_pending,
              'prose_inventory': prose_inventory,
              'copy_detection_diagnostics': diagnostics, 'review_matches_index': review_matches,
              'review_input_errors': review_errors}
    _write(directory, 'staged-audit.json', result)
    return result
