# Part of Odoo. See LICENSE file for full copyright and licensing details.

import asyncio
import base64
import json
import logging
import math
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from collections import Counter, defaultdict
from contextlib import ExitStack, asynccontextmanager, contextmanager
from copy import copy as shallow_copy
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from importlib import import_module
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, unquote, urlencode
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4

from cdp_client import ChromeSession, DevToolsError, Viewport
from fixtures import FixtureSpec
from pg_observer import PgObserver
from tcp_proxy import _OP, _REQUEST_TAG, FixtureProxy
from tcp_proxy import _ROUTE as _GUARDED_ROUTE

__all__ = ['run_observability']

_PREFIX = 'crm_offline_'
_LABELS = {
    'guard_ready': (),
    'unconfirmed_operations': (),
    'oldest_unconfirmed_seconds': (),
    'applied_24h': ('model', 'method'),
    'applied_on_resend_24h': (),
    'rejected_24h': ('code',),
    'operations_with_duplicates_24h': (),
    'reported_delay_seconds': ('quantile',),
}
_GROUPED_COUNTS = ('applied_24h', 'rejected_24h')
_METRICS = '/crm/offline/metrics'
_METRICS_SERVER_LOAD = '--load=base,rpc,web,crm'
_ROUTE = '/crm/offline/call_kw/crm.lead/'
_GUARD = 'odoo.addons.crm.controllers.offline'
_RETRY = 'odoo.http'
_HTTP_LOGGER = 'odoo.http.server'
_SPAN = ('event', 'trace_id', 'span_id', 'parent_span_id', 'operation_key', 'journal', 'sequence',
         'route_kind', 'model', 'method', 'user_id', 'database', 'span_start', 'span_end', 'duration_ms')
_QUANTILES = (0.5, 0.95, 0.99)
_TOOL_ROOT = Path('/opt/odoo-observability')
_GRAFANA = _TOOL_ROOT / 'grafana-12.4.17'
_PROMETHEUS = _TOOL_ROOT / 'prometheus-3.5.5.linux-amd64/prometheus'
_DS = {'type': 'prometheus', 'uid': 'offline-fixture'}
_HEALTH = '/web/health?db_server_status=1'


class _CheckFailed(AssertionError):
    """Report a failed evidence check without exposing request data."""


def _require(condition, message):
    if not condition:
        raise _CheckFailed(message)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _http(origin, path, *, headers=None, payload=None):
    headers = dict(headers or {})
    body = None if payload is None else json.dumps(payload).encode()
    if body is not None:
        headers['Content-Type'] = 'application/json'
    request = Request(origin + path, data=body, headers=headers)
    opener = build_opener(ProxyHandler({}), _NoRedirect())
    try:
        response = opener.open(request, timeout=10)
    except HTTPError as exc:
        response = exc
    with response:
        return response.status, response.headers, response.read().decode()


def _json(origin, path, *, headers=None, payload=None, canaries=()):
    status, _, text = _http(origin, path, headers=headers, payload=payload)
    if canaries:
        _check_monitoring_canaries(text, canaries, json_body=True)
    _require(status == 200, f'{path.split("?", 1)[0]} returned HTTP {status}.')
    return json.loads(text)


def _rpc(origin, path, params=None, headers=None):
    return _json(origin, path, headers=headers, payload={'jsonrpc': '2.0', 'method': 'call', 'id': 1,
                                                        'params': params or {}})


def _auth_params(fixtures, database, role):
    login, password = fixtures.credentials(role)
    return dict(db=database.name, login=login, password=password)


def _session(origin, fixtures, database, role, *, canaries=None):
    status, headers, body = _http(origin, '/web/session/authenticate', payload={
        'jsonrpc': '2.0', 'id': 1, 'params': _auth_params(fixtures, database, role),
    })
    _require(status == 200 and json.loads(body).get('result', {}).get('uid') == database.records['users'][role],
             'The fixture account could not sign in.')
    cookie = next((line.split(';', 1)[0] for line in headers.get_all('Set-Cookie', []) if line.startswith('session_id=')), None)
    _require(cookie, 'Odoo did not establish a fixture session.')
    if canaries is not None:
        canaries.extend((cookie.partition('=')[2], fixtures.credentials(role)[1]))
    return {'Cookie': cookie}


def _bearer(value):
    return {'Authorization': f'Bearer {value}'}


def _write_json(path, value):
    path.write_text(json.dumps(value, indent=2, default=str) + '\n', encoding='utf-8')


def _listen(port):
    return f'http://127.0.0.1:{port}'


def _wait(probe, what, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if value := probe():
            return value
        time.sleep(0.2)
    raise _CheckFailed(f'Timed out waiting for {what}.')


@contextmanager
def _process(command, directory, env):
    with subprocess.Popen(command, cwd=directory, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT) as process:
        try:
            yield process
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def _await_http(process, origin, path, *, timeout=90):
    def probe():
        status = process.poll()
        _require(status is None, f'The service for {path} exited with code {status}.')
        try:
            status, _, _ = _http(origin, path)
        except OSError:
            return False
        return status == 200

    _wait(probe, path, timeout)


_ACTIVITY_ALREADY_DONE = '_ActivityAlreadyDone'
_UNLINK_BLOCKED = 'ValidationError:odoo.addons.web.models.models.UnlinkBlockedError'
_REPLAY_FIELDS = ('replay', 'rejection_class')
_STORED_REFUSALS = {f'refused:{code}' for code in ('invalid', 'unsupported', 'onchange', 'unsafe', 'stale', 'mismatch', 'state')}
_REJECTIONS = {'AccessDenied', 'AccessError', 'LockError', 'MissingError', 'NotFound', 'RedirectWarning',
               'OfflineOperationRefused', 'UnlinkBlockedError', 'UserError', 'ValidationError', _ACTIVITY_ALREADY_DONE}
_GUARD_EVENTS = {'applied', 'noop', 'duplicate', 'rolled_back', 'refused:not_ready', 'refused:changed', 'refused:owner'} | (
    _STORED_REFUSALS | {f'rejected:{code}' for code in _REJECTIONS}
)
_ACCESS_ROUTES = {'/web/session/authenticate', '/web/health', '/crm/offline/ready', _METRICS}
_RETRY_FORMAT = '%s, %s tries left, try again in %.04f sec...'
_PHYSICAL_REQUEST = re.compile(r'(?:0|[1-9][0-9]{0,11})\.[12]')


def _physical_request(values):
    return values[0] if len(values) == 1 and _PHYSICAL_REQUEST.fullmatch(values[0]) else None


def _active_guard_request():
    request = import_module('odoo.http').request
    if request and request.httprequest.method == 'POST' and _GUARDED_ROUTE.fullmatch(request.httprequest.path):
        return request.httprequest
    return None


def _active_physical_request():
    httprequest = _active_guard_request()
    return _physical_request(httprequest.args.getlist(_REQUEST_TAG)) if httprequest is not None else None


def _valid_guard_identity(span, partial):
    trace, parent, operation, journal, sequence = (span[field] for field in (
        'trace_id', 'parent_span_id', 'operation_key', 'journal', 'sequence',
    ))
    if type(sequence) is not int:
        return False
    if partial and (trace, parent, operation, journal, sequence) == ('', '', '', '', 0):
        return (span['model'], span['method']) == ('', '')
    return (0 < sequence <= 2**31 - 1 and _span_id(trace, 32) and _span_id(parent, 16) and
            all(isinstance(key, str) and _OP.fullmatch(key) for key in (operation, journal)))


def _valid_guard_path(span, partial):
    kind, model, method = (span[field] for field in ('route_kind', 'model', 'method'))
    if partial and (model, method) == ('', ''):
        return kind in ('call_kw', 'call_button', 'lost', 'message_post')
    return bool(_GUARDED_ROUTE.fullmatch(f'/crm/offline/{kind}/{model}/{method}') or
                (kind, model, method) in (('lost', 'crm.lead', 'action_set_lost'), ('message_post', 'crm.lead', 'message_post')))


def _valid_guard_timing(span):
    duration, start, end = (span[field] for field in ('duration_ms', 'span_start', 'span_end'))
    if type(duration) not in (int, float) or not all(isinstance(value, str) and value.endswith('+00:00')
                                                      for value in (start, end)):
        return False
    try:
        first, last = datetime.fromisoformat(start), datetime.fromisoformat(end)
        return (first.isoformat() == start and last.isoformat() == end and first <= last and
                math.isfinite(duration) and duration >= 0)
    except (ValueError, OverflowError):
        return False


def _replay_fields(record):
    return {field: record[field] for field in _REPLAY_FIELDS if field in record}


def _valid_replay(replay, event):
    rejection = replay.get('rejection_class')
    if replay.get('replay') is not True or not isinstance(rejection, str) or rejection not in _REJECTIONS:
        return False
    if rejection == _ACTIVITY_ALREADY_DONE:
        return event == 'refused:state'
    if rejection == 'OfflineOperationRefused':
        return event in _STORED_REFUSALS
    return event == f'rejected:{rejection}'


def _guard_fields(data, database):
    event = data.get('event')
    valid_event = isinstance(event, str) and event in _GUARD_EVENTS
    _require(data.get('message') == 'CRM offline attempt' and valid_event and set(_SPAN) <= data.keys(),
             'The guard log lacks structured span fields.')
    replay = _replay_fields(data)
    _require(not replay or _valid_replay(replay, event), 'The guard log has invalid replay metadata.')
    span = {field: data[field] for field in _SPAN}
    partial = not replay and (event == 'rolled_back' or event.startswith('refused:'))
    _require(span['database'] == database and type(span['user_id']) is int and span['user_id'] > 0 and
             _span_id(span['span_id'], 16) and _valid_guard_identity(span, partial) and _valid_guard_path(span, partial) and
             _valid_guard_timing(span), 'The guard log has invalid span metadata.')
    return span | replay


def _http_target(request_line):
    method, _, rest = request_line.partition(' ')
    return method, rest.partition(' ')[0].partition('#')[0]


class _StartupMetricsFilter(logging.Filter):
    """Protect metrics access logs until CRM's native filter is registered."""

    def filter(self, record):
        method, target = _http_target(getattr(record, 'http_request_line', ''))
        if record.name != _HTTP_LOGGER or unquote(target.partition('?')[0]).rstrip('/') != _METRICS:
            return True
        native_filter = getattr(sys.modules.get(_GUARD), '_filter_offline_diagnostics', None)
        if native_filter in logging.getLogger(_HTTP_LOGGER).filters:
            return True
        return _redacted_metrics_record(record, method)


def _redacted_metrics_record(record, method):
    safe = shallow_copy(record)
    method = method if method in ('GET', 'HEAD', 'POST', 'OPTIONS') else 'other'
    version = record.http_request_line.rpartition(' ')[2]
    version = version if version in ('HTTP/1.0', 'HTTP/1.1') else 'HTTP/?'
    safe.http_request_line = safe.msg = safe.colored_message = f'{method} {_METRICS} {version}'
    safe.args = safe.http_headers = ()
    safe.remote_addr = safe.ident = '-'
    safe.exc_info = safe.exc_text = safe.stack_info = None
    return safe


def _capture_request_evidence(record):
    if record.name == _HTTP_LOGGER:
        method, target = _http_target(getattr(record, 'http_request_line', ''))
        route, _, query = target.partition('?')
        if method == 'POST' and _GUARDED_ROUTE.fullmatch(route):
            record._fixture_physical_request = _physical_request(parse_qs(query, keep_blank_values=True).get(_REQUEST_TAG, []))
    elif (record.msg == _RETRY_FORMAT and isinstance(record.args, tuple) and
          record.args[:1] == ('SERIALIZATION_FAILURE',) and _active_guard_request() is not None):
        record._fixture_serialization_retry = True
    return True


def _access_fields(record):
    method, target = _http_target(getattr(record, 'http_request_line', ''))
    route = target.partition('?')[0]
    status = getattr(record, 'http_response_status', None)
    return {'method': method if method in ('GET', 'POST', 'HEAD') else 'other',
            'route': route if route in _ACCESS_ROUTES or _GUARDED_ROUTE.fullmatch(route) else 'other',
            'status': int(status) if isinstance(status, int) else None,
            'physical_request': getattr(record, '_fixture_physical_request', None)}


_SESSION_COOKIE = re.compile(rb'(^|;\s*)(session_id=)[A-Za-z0-9_-]{86}(?=;|$)')


class _LogCanaries(list):
    def __init__(self, directory):
        super().__init__()
        self.manifest = directory / 'log-canary-digests.json'

    def append(self, value):
        self.extend((value,))

    def extend(self, values):
        super().extend(values)
        digests = defaultdict(set)
        for value in set(self):
            if value:
                needle = json.dumps(value)[1:-1].encode()
                digests[len(needle)].add(sha256(needle).hexdigest())
        pending = self.manifest.with_suffix('.new')
        _write_json(pending, {width: sorted(hashes) for width, hashes in digests.items()})
        pending.replace(self.manifest)


def _has_log_canary(text, manifest):
    digests = {int(width): set(hashes) for width, hashes in json.loads(manifest.read_bytes()).items()}
    encoded = text.encode()
    return any(sha256(encoded[start:start + width]).hexdigest() in hashes
               for width, hashes in digests.items() for start in range(len(encoded) - width + 1))


def _native_scan_text(record, data, text):
    if record.name != _HTTP_LOGGER:
        return text
    _, target = _http_target(data.get('http_request_line', ''))
    path = unquote(target.partition('?')[0])
    headers = getattr(record, 'http_headers', None)
    if (not path.startswith('/') or path == '/crm' or path.startswith('/crm/') or
            type(headers) is not import_module('h11._headers').Headers or data.get('http_headers') != str(headers)):
        return text
    fragment = '"http_headers": ' + json.dumps(str(headers))
    if text.count(fragment) != 1:
        return text
    scanned = [(name, _SESSION_COOKIE.sub(rb'\1\2[session]', value, count=int(name == b'set-cookie'))
                if name == b'cookie' or (name == b'set-cookie' and value.startswith(b'session_id=')) else value)
               for name, value in headers]
    return text.replace(fragment, '"http_headers": ' + json.dumps(f'<Headers({scanned!r})>'), 1)


class _EvidenceFormatter(logging.Formatter):
    def __init__(self, database, *, canary_manifest=None, counts_only=False):
        super().__init__()
        self.database = database
        self.canary_manifest = Path(canary_manifest) if canary_manifest else None
        self.counts_only = counts_only
        self.native = import_module('odoo.logging').JSONFormatter()
        if not counts_only:
            for name in (_HTTP_LOGGER, _RETRY):
                filters = logging.getLogger(name).filters
                if _capture_request_evidence not in filters:
                    filters.insert(0, _capture_request_evidence)

    def format(self, record):
        try:
            text = self.native.format(record)
            data = json.loads(text)
            if self.canary_manifest is not None:
                scan = _native_scan_text(record, data, text)
                _require(not _has_log_canary(scan, self.canary_manifest), 'Private fixture data reached native logs.')
            return json.dumps(self._project(record, data))
        except _CheckFailed as error:
            return json.dumps({'evidence_error': str(error)})
        except (AttributeError, KeyError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
            return json.dumps({'evidence_error': 'A native JSON log record could not be captured.'})

    def _project(self, record, data):
        if self.counts_only:
            return {field: data[field] for field in ('levelno', 'created')}
        if record.name == _GUARD:
            return {'name': _GUARD, 'physical_request': _active_physical_request()} | _guard_fields(data, self.database)
        if record.name == _HTTP_LOGGER:
            return {'name': _HTTP_LOGGER} | _access_fields(record)
        if record.name == _RETRY and getattr(record, '_fixture_serialization_retry', False):
            return {'name': _RETRY, 'event': 'serialization_retry', 'physical_request': _active_physical_request()}
        return {'event': 'unclassified'}


def _log_environment(env):
    paths = [str(Path(__file__).resolve().parent)]
    if env.get('PYTHONPATH'):
        paths.append(env['PYTHONPATH'])
    return env | {'PYTHONPATH': os.pathsep.join(paths)}


def _log_config(directory, database, *, canary_manifest=None):
    path = directory / 'logging.json'
    formatter = {'()': 'observability_check._EvidenceFormatter', 'database': database,
                 'canary_manifest': str(canary_manifest) if canary_manifest else None}
    _write_json(path, {
        'version': 1,
        'formatters': {'evidence': formatter, 'counts': formatter | {'counts_only': True}},
        'filters': {'startup_metrics': {'()': 'observability_check._StartupMetricsFilter'}},
        'handlers': {
            'warnings': {'class': 'logging.FileHandler', 'filename': str(directory / 'warnings.jsonl'),
                         'formatter': 'counts'},
            'evidence': {'class': 'logging.FileHandler', 'filename': str(directory / 'events.jsonl'),
                         'formatter': 'evidence'},
            'sql': {'class': 'logging.FileHandler', 'filename': str(directory / 'sql-errors.jsonl'),
                    'formatter': 'counts'},
        },
        'root': {'handlers': ['warnings'], 'level': 'WARNING'},
        'loggers': {
            name: {'handlers': [handler], 'level': level, 'propagate': False,
                   'filters': ['startup_metrics'] if name == _HTTP_LOGGER else []}
            for name, handler, level in ((_GUARD, 'evidence', 'INFO'), (_RETRY, 'evidence', 'INFO'),
                                         (_HTTP_LOGGER, 'evidence', 'INFO'), ('odoo.sql_db', 'sql', 'ERROR'))
        },
    })
    return path


def _check_startup_metrics_redaction(directory):
    h11 = import_module('h11')
    native = import_module('odoo.http.server_log')
    config = import_module('odoo.tools').config
    bearer, session, query, error = (f'synthetic-log-canary-{name}' for name in ('bearer', 'session', 'query', 'error'))
    canaries = _LogCanaries(directory)
    canaries.extend((bearer, session, query, error))
    options = directory / 'odoo.conf'
    options.write_text('[options]\n', encoding='utf-8')
    log_config = _log_config(directory, 'startup_probe', canary_manifest=canaries.manifest)
    config.parse_config(['-c', str(options), '--data-dir', str(directory), '--log-config', str(log_config)], setup_logging=True)
    _require(_GUARD not in sys.modules, 'The startup probe loaded the CRM controller.')
    logger = logging.getLogger(_HTTP_LOGGER)
    logger.setLevel(logging.DEBUG)
    logger.getChild('headers').setLevel(logging.DEBUG)
    native.reset_thread_info()
    request = h11.Request(method='GET', target=f'{_METRICS}?probe={query}', headers=[
        ('Host', 'localhost'), ('Authorization', f'Bearer {bearer}'), ('Cookie', f'session_id={session}'),
    ])
    response = h11.Response(status_code=401, headers=[
        ('Date', 'Mon, 03 Aug 2026 12:00:00 GMT'), ('Set-Cookie', f'session_id={session}'),
    ])
    unrelated = h11.Request(method='GET', target='/web/health', headers=[('Host', 'localhost'), ('X-Public', 'kept-header')])
    with StringIO() as stream:
        sink = logging.StreamHandler(stream)
        sink.setFormatter(import_module('odoo.logging').JSONFormatter())
        logger.addHandler(sink)
        try:
            native.http_log(logging.DEBUG, '[REQ] ', req=request, res=None)
            native.http_log(logging.INFO, '', req=request, res=response, exc_info=(RuntimeError, RuntimeError(error), None))
            native.http_log(logging.DEBUG, '[REQ] ', req=unrelated, res=None)
        finally:
            logger.removeHandler(sink)
        text = stream.getvalue()
    _require(not any(value in text for value in canaries), 'Synthetic input reached native startup JSON.')
    startup, failed, other = map(json.loads, text.splitlines())
    _require((startup['http_response_status'], failed['http_response_status']) == ('-', 401) and all(
        row['http_request_line'] == f'GET {_METRICS} HTTP/1.1' and row['http_headers'] == [] and
        row['ident'] == '-' and row['query_time'] >= 0 and row['remaining_time'] >= 0 for row in (startup, failed)
    ), 'Startup logging lost a scrubbed route, status or timing.')
    _require(other['http_request_line'] == 'GET /web/health HTTP/1.1' and 'kept-header' in other['http_headers'],
             'Startup redaction changed an unrelated request.')
    expected = [(_METRICS, None), (_METRICS, 401), ('/web/health', None)]
    _require([(row['route'], row['status']) for row in _read_events(directory)] == expected,
             'The configured evidence lost a startup or unrelated request.')

    delegated = logging.Filter()
    logger.addFilter(delegated)
    with patch.dict(sys.modules, {_GUARD: SimpleNamespace(_filter_offline_diagnostics=delegated)}):
        native.http_log(logging.DEBUG, '[REQ] ', req=request, res=None)
    last = (directory / 'events.jsonl').read_text(encoding='utf-8').splitlines()[-1]
    _require(json.loads(last) == {'evidence_error': 'Private fixture data reached native logs.'},
             'The startup filter masked a native leak after the controller filter was registered.')


def _check_native_startup_metrics_redaction(directory):
    options = directory / 'odoo.conf'
    options.write_text('[options]\n', encoding='utf-8')
    log_config = directory / 'logging.json'
    native_log = directory / 'native.jsonl'
    _write_json(log_config, {
        'version': 1,
        'formatters': {'native': {'()': 'odoo.logging.JSONFormatter'}},
        'handlers': {'native': {'class': 'logging.FileHandler', 'filename': str(native_log), 'formatter': 'native'}},
        'root': {'handlers': ['native'], 'level': 'INFO'},
        'loggers': {name: {'level': 'DEBUG'} for name in (_HTTP_LOGGER, _HTTP_LOGGER + '.headers')},
    })
    odoo_bin = Path(__file__).resolve().parents[4] / 'odoo-bin'
    command = [sys.executable, '-B', str(odoo_bin), 'server', '-c', str(options), '--data-dir', str(directory),
               '--log-config', str(log_config), '--load=base,web,crm', '--http-interface=127.0.0.1', '--http-port=0',
               '--database=', '--db-filter=^$', '--no-database-list', '--workers=0', '--max-cron-threads=0']
    canary = 'synthetic-native-metrics-probe'
    with _process(command, directory, None) as process:
        def listen_port():
            _require(process.poll() is None, 'Native Odoo exited before listening.')
            for row in _log_records(native_log) if native_log.exists() else ():
                if port := re.fullmatch(r'HTTP service running on 127\.0\.0\.1:(\d+)', row['message']):
                    return int(port[1])
            return None

        origin = _listen(_wait(listen_port, 'the native Odoo listener', 30))
        headers = {'X-Odoo-Database': 'startup_probe', 'X-Public': canary}
        status, _, _ = _http(origin, f'{_METRICS}?probe={canary}', headers=headers)
        _require(status == 404, 'The metrics endpoint must not serve without a database.')
        health, _, _ = _http(origin, '/web/health', headers=headers | {'X-Public': 'kept-header'})
        _require(health == 200, 'Native startup did not preserve the no-database health route.')

    rows = list(_log_records(native_log))
    _require(all(row['levelno'] < logging.ERROR for row in rows), 'Native Odoo reported an error during startup.')
    access = [row for row in rows if row['name'] == _HTTP_LOGGER]
    metrics = [row for row in access if _METRICS in row['http_request_line']]
    _require(metrics == access[:3] and [row['http_response_status'] for row in metrics] == ['-', status, status],
             'Native JSON lacks the first metrics request, response, or completion record.')
    _require(not any(canary in json.dumps(row) for row in rows) and all(
        row['http_request_line'] == f'GET {_METRICS} HTTP/1.1' and row['http_headers'] == [] and
        row['ident'] == '-' and row['remote_addr'] == '-' and row['query_time'] >= 0 and row['remaining_time'] >= 0 and
        row['message'] == row['colored_message'] == (
            f'{phase}"GET {_METRICS} HTTP/1.1" {row["http_response_status"]} {row["http_response_body"]} '
            f'{row["query_count"]} {row["query_time"]:.3f} {row["remaining_time"]:.3f} {row["cursor_mode"]}'
        )
        for phase, row in zip(('[REQ] ', '[RES] ', ''), metrics, strict=True)
    ), 'Native metrics JSON exposed request data or lost timing.')
    _require(len(access) == 6 and access[3]['http_request_line'] == 'GET /web/health HTTP/1.1' and
             'kept-header' in access[3]['http_headers'] and access[-1]['ident'] != '-',
             'Native metrics redaction changed an unrelated request.')


def _shell(fixtures, database, code):
    command = fixtures.odoo_command(database.name, '--log-level=error', source=fixtures.repository, shell=True)
    result = subprocess.run(command, cwd=fixtures.run_dir, env=fixtures.environment, input=code, text=True,
                            capture_output=True, timeout=90, check=False)
    _require(result.returncode == 0, f'An Odoo fixture shell exited with code {result.returncode}.')
    return [json.loads(line.removeprefix('OBS_RESULT=')) for line in result.stdout.splitlines()
            if line.startswith('OBS_RESULT=')]


def _issue_keys(fixtures, database):
    users = database.records['users']
    [keys] = _shell(fixtures, database, f'''import json
from datetime import UTC, datetime, timedelta
users = {users!r}
expiration = datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=1)
keys = [env['res.users.apikeys'].with_user(users[role]).sudo()._generate(
    scope, 'Offline gate', expiration)
    for role, scope in [('admin', 'rpc'), ('a', 'rpc'), ('admin', 'offline-gate-other')]]
env.cr.commit()
print('OBS_RESULT=' + json.dumps(keys))
''')
    return keys


def _seed_metrics(database, observer):
    rows = [
        (300, 'applied', 'web_save', None, -45, False, 3, 120),
        (240, 'applied', 'web_save', None, -15, True, 0, None),
        (180, 'noop', 'action_unarchive', None, 90, True, 0, None),
        (120, 'rejected', 'web_save', 'MissingError', None, False, 0, None),
        (90, 'rejected', 'action_feedback', _ACTIVITY_ALREADY_DONE, None, True, 0, None),
        (172800, 'applied', 'web_save', None, 360, False, 9, 60),
        (172800, 'rejected', 'web_save', 'MissingError', None, True, 0, None),
        (172800, 'noop', 'action_unarchive', None, None, True, 4, 90000),
    ]
    with observer._cursor(readonly=False) as cursor:
        for seq, (age, outcome, method, code, delay, confirmed, duplicates, last) in enumerate(rows, start=1):
            uid = database.records['users']['a']
            now = datetime.now(UTC).replace(tzinfo=None, microsecond=0)
            created = now - timedelta(seconds=age)
            cursor.execute('''
                INSERT INTO public.crm_offline_operation
                (key, user_id, journal, sequence, route_kind, model_name, method, outcome, rejection_code,
                 applied_on_resend, client_time, duplicate_count, last_duplicate_date, confirmed_date,
                 create_uid, create_date, write_uid, write_date)
                VALUES (%s, %s, %s, %s, 'call_kw', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ''', (str(uuid4()), uid, str(uuid4()), seq, 'mail.activity' if method == 'action_feedback' else 'crm.lead',
                  method, outcome, code, delay is not None, created - timedelta(seconds=delay or 0), duplicates,
                  None if last is None else now - timedelta(seconds=last), now if confirmed else None,
                  uid, created, uid, created))
        cursor.connection.commit()


def _sample(name, labels=()):
    return _PREFIX + name, tuple(sorted(labels))


def _metric_number(value):
    invalid_number = 'Invalid offline metric number.'
    if isinstance(value, str):
        _require(re.fullmatch(r'NaN|[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?', value), invalid_number)
    try:
        return float(value)
    except OverflowError:
        raise _CheckFailed(invalid_number) from None


def _series(samples):
    result = {}
    for name, labels, value in samples:
        suffix = name.removeprefix(_PREFIX)
        _require(name.startswith(_PREFIX) and suffix in _LABELS, 'Unexpected offline metric family.')
        value = _metric_number(value)
        empty_group = suffix in _GROUPED_COUNTS and not labels and value == 0
        _require((empty_group or labels.keys() == set(_LABELS[suffix])) and
                 all(isinstance(label, str) for label in labels.values()), f'{name} has unexpected labels.')
        key = _sample(suffix, labels.items())
        valid_value = math.isfinite(value) or (suffix == 'reported_delay_seconds' and math.isnan(value))
        _require(key not in result and valid_value, f'{name} has a duplicate or invalid sample.')
        result[key] = value
    return result


def _parse_metrics(text):
    samples = []
    for line in text.splitlines():
        if not line or line.startswith('#'):
            continue
        match = re.fullmatch(r'([a-z_0-9]+)(?:\{([^{}]*)\})? (\S+)', line)
        _require(match, 'Invalid offline metrics sample.')
        name, tags, value = match.groups()
        labels = dict(re.findall(r'([a-z_]+)="([^"\\]*)"', tags or ''))
        _require(not tags or ','.join(f'{k}="{v}"' for k, v in labels.items()) == tags,
                 'Offline metrics have invalid or repeated labels.')
        samples.append((name, labels, value))
    return _series(samples)


def _expected_metrics(rows, at):
    recent = at - timedelta(hours=24)
    unconfirmed = [r['create_date'] for r in rows if r['confirmed_date'] is None]
    applied = [r for r in rows if r['create_date'] >= recent and r['outcome'] in ('applied', 'noop')]
    resends = [r for r in applied if r['applied_on_resend']]
    duplicates = sum(r['last_duplicate_date'] is not None and r['last_duplicate_date'] >= recent for r in rows)
    delays = sorted((r['create_date'] - r['client_time']).total_seconds() for r in resends if r['client_time'])
    counts = Counter(_sample('applied_24h', (('model', r['model_name']), ('method', r['method']))) for r in applied)
    counts.update(_sample('rejected_24h', (('code', r['rejection_code']),)) for r in rows
                  if r['create_date'] >= recent and r['outcome'] == 'rejected')
    for family in _GROUPED_COUNTS:
        if not any(name == _PREFIX + family for name, _ in counts):
            counts[_sample(family)] = 0
    counts.update({_sample('reported_delay_seconds', (('quantile', str(q)),)):
                   delays[math.ceil(q * len(delays)) - 1] if delays else math.nan for q in _QUANTILES})
    return dict(counts) | {
        _sample('guard_ready'): 1,
        _sample('unconfirmed_operations'): len(unconfirmed),
        _sample('oldest_unconfirmed_seconds'): (at - min(unconfirmed)).total_seconds() if unconfirmed else 0,
        _sample('applied_on_resend_24h'): len(resends),
        _sample('operations_with_duplicates_24h'): duplicates,
    }


def _compare_metrics(actual, expected, *, age_tolerance=0):
    if actual.keys() != expected.keys():
        missing = sorted(expected.keys() - actual.keys())
        unexpected = sorted(actual.keys() - expected.keys())
        raise _CheckFailed(f'Metric families or label groups differ from the committed ledger: '
                           f'missing {missing}; unexpected {unexpected}.')
    for key, value in expected.items():
        tolerance = age_tolerance if key == _sample('oldest_unconfirmed_seconds') else 0
        matches = math.isnan(actual[key]) if math.isnan(value) else abs(actual[key] - value) <= tolerance
        if not matches:
            raise _CheckFailed(f'{key} differs from the committed ledger: got {actual[key]}, expected {value}.')


def _ledger_evidence(rows):
    fields = ('key', 'route_kind', 'model_name', 'method', 'outcome', 'rejection_code', 'sequence', 'journal', 'user_id',
              'applied_on_resend', 'client_time', 'create_date', 'confirmed_date', 'duplicate_count', 'last_duplicate_date')
    return [{field: row[field] for field in fields} for row in rows]


def _health(origin):
    response = _json(origin, _HEALTH)
    _require(response == {'status': 'pass', 'db_server_status': True}, 'Web or database liveness failed.')
    return response


def _endpoint_checks(origin, fixtures, database, observer, keys, canaries, *, ready):
    _require(observer.readiness()['ready'] == ready, 'Committed table presence differs from expected readiness.')
    if not ready:
        _require(not any(observer.readiness()['tables'].values()), 'The pre-update fixture already has a ledger table.')
    session = _session(origin, fixtures, database, 'a', canaries=canaries)
    owner = f'{database.name}:{database.records["users"]["a"]}'
    result = _rpc(origin, '/crm/offline/ready', {'owner': owner}, headers=session).get('result', {})
    _require(result.get('ready') is ready and result.get('v') == 1 and result.get('registry_hash'),
             'The authenticated readiness response did not match table presence.')
    anonymous = _rpc(origin, '/crm/offline/ready')
    _require('error' in anonymous and 'result' not in anonymous, 'Anonymous readiness revealed feature data.')
    navigation = session | {'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate',
                            'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-User': '?1'}
    checks = {}
    cases = (('anonymous', {}, 401), ('wrong_scope', _bearer(keys[2]), 401), ('rep_bearer', _bearer(keys[1]), 403),
             ('rep_session', session, 401), ('rep_navigation', navigation, 403))
    for case, headers, expected in cases:
        status, _, body = _http(origin, _METRICS, headers=headers)
        _require(status == expected, f'Metrics {case} returned HTTP {status}; expected {expected}.')
        _require(_PREFIX not in body, 'A denied metrics request exposed samples.')
        checks[case] = status
    status, headers, text = _http(origin, _METRICS, headers=_bearer(keys[0]))
    _check_monitoring_canaries(text, canaries)
    _require(status == 200 and headers.get_content_type() == 'text/plain', 'The system bearer did not receive metrics.')
    return text, {'health': _health(origin), 'ready': ready, 'denied_http': checks, 'system_http': status,
                  'tables': observer.readiness()['tables']}


def _prom_query(origin, query, *, at=None, canaries):
    args = {'query': query} | ({'time': at} if at is not None else {})
    payload = _json(origin, '/api/v1/query?' + urlencode(args), canaries=canaries)
    _require(isinstance(payload, dict) and payload.get('status') == 'success' and
             isinstance(data := payload.get('data'), dict) and data.get('resultType') == 'vector' and
             isinstance(data.get('result'), list), 'Expected a Prometheus vector.')
    return data['result']


def _prom_value(row):
    _require(isinstance(row, dict) and isinstance(point := row.get('value'), list) and
             len(point) == 2 and isinstance(point[1], str), 'Invalid Prometheus sample.')
    return point[1]


def _scraped_labels(labels):
    _require(isinstance(labels, dict), 'Invalid monitoring labels.')
    return {key: value for key, value in labels.items() if key not in ('__name__', 'job', 'instance')}


def _prom_samples(origin, at, *, canaries):
    rows = _prom_query(origin, '{job="crm-offline",__name__=~"crm_offline_.+"}', at=at, canaries=canaries)
    samples = []
    for row in rows:
        value = _prom_value(row)
        metric = row['metric']
        labels = _scraped_labels(metric)
        _require(isinstance(metric.get('__name__'), str), 'Missing Prometheus metric name.')
        samples.append((metric['__name__'], labels, value))
    return _series(samples)


def _install_dashboard(grafana, prometheus, headers, dashboard):
    _json(grafana, '/api/datasources', headers=headers, payload={
        **_DS, 'name': 'CRM offline fixture', 'url': prometheus, 'access': 'proxy', 'isDefault': True,
    })
    saved = _json(grafana, '/api/dashboards/db', headers=headers, payload={'dashboard': dashboard})
    return _json(grafana, f'/api/dashboards/uid/{saved["uid"]}', headers=headers)['dashboard']


def _latest_frame_sample(values, special):
    _require(isinstance(values, list) and isinstance(special, dict), 'Invalid Grafana sample column.')
    offsets = special.get('NaN', [])
    _require(isinstance(offsets, list) and not special.get('Inf') and not special.get('NegInf') and
             all(type(i) is int and 0 <= i < len(values) and values[i] is None for i in offsets),
             'Invalid Grafana nonfinite samples.')
    nan_indices = set(offsets)
    for index in reversed(range(len(values))):
        value = values[index]
        if index in nan_indices:
            return math.nan
        if value is not None:
            _require(type(value) is int or (type(value) is float and not math.isnan(value)), 'Invalid Grafana sample number.')
            return value
    return None


def _grafana_frame_samples(frame):
    _require(isinstance(frame, dict) and isinstance(frame.get('schema'), dict) and
             isinstance(frame.get('data'), dict), 'Invalid Grafana frame.')
    fields, data = frame['schema']['fields'], frame['data']
    columns, entities = data['values'], data.get('entities')
    entities = [] if entities is None else entities
    _require(isinstance(fields, list) and isinstance(columns, list) and isinstance(entities, list) and
             len(fields) == len(columns) and len(entities) <= len(fields), 'Invalid Grafana frame columns.')
    for index, (field, values) in enumerate(zip(fields, columns)):
        _require(isinstance(field, dict), 'Invalid Grafana field.')
        if field['type'] != 'number':
            continue
        special = entities[index] if index < len(entities) else None
        value = _latest_frame_sample(values, {} if special is None else special)
        if value is not None:
            yield _scraped_labels(field.get('labels', {})), value


def _dashboard_samples(origin, headers, dashboard, *, through, since, ready, canaries):
    samples, frame_counts, seen = [], {}, set()
    for panel in dashboard['panels']:
        [target] = panel['targets']
        expr = target['expr']
        instant = expr == _PREFIX + 'guard_ready'
        _require(expr not in seen and expr in {_PREFIX + k for k in _LABELS} and
                 panel['datasource']['uid'] == target['datasource']['uid'] == '${prometheus}' and
                 bool(target.get('instant')) == instant and bool(target.get('range')) != instant,
                 'A dashboard panel changed the metric, datasource variable or query mode.')
        seen.add(expr)
        if not ready and not instant:
            continue
        datasource = panel['datasource'] | {'uid': _DS['uid']}
        # Grafana rounds range bounds down to the one-second step.
        end_ms = round(through * 1000) if instant else math.ceil(through) * 1000
        reply = _json(origin, '/api/ds/query', headers=headers, canaries=canaries, payload={
            'from': str(int(since * 1000)), 'to': str(end_ms),
            'queries': [dict(target, datasource=datasource, intervalMs=1000, maxDataPoints=100)],
        })
        _require(isinstance(reply, dict) and isinstance(results := reply.get('results'), dict), 'Invalid Grafana results.')
        result = results.get(target['refId'])
        _require(isinstance(result, dict) and not result.get('error') and isinstance(result.get('frames'), list),
                 f'Grafana could not query {expr}.')
        frame_counts[expr] = 0
        for frame in result['frames']:
            series = list(_grafana_frame_samples(frame))
            frame_counts[expr] += bool(series)
            samples.extend((expr, labels, value) for labels, value in series)
    _require(seen == {_PREFIX + k for k in _LABELS}, 'The dashboard does not cover every metric family.')
    return _series(samples), frame_counts


def _epoch_ms(iso):
    return datetime.fromisoformat(iso).timestamp() * 1000


def _span_id(value, width):
    return isinstance(value, str) and bool(re.fullmatch(rf'(?!0{{{width}}})[0-9a-f]{{{width}}}', value))


def _join_traces(traces, spans, interrupted_key):
    by_parent = {(r['trace_id'], r['span_id']): r for r in traces}
    _require(len(by_parent) == len({r['attempt'] for r in traces}) == len(traces), 'A browser attempt ID was reused.')
    children = Counter()
    for trace in traces:
        _require(_span_id(trace['trace_id'], 32) and _span_id(trace['span_id'], 16), 'Invalid browser trace or span ID.')
        _require(trace.get('endedAt', -1) >= trace['startedAt'] and trace.get('outcome') and
                 type(trace.get('acknowledged')) is bool, 'A browser attempt has no settlement.')
    _require(len({s['span_id'] for s in spans}) == len(spans), 'A guard span ID was reused.')
    for span in spans:
        parent = (span['trace_id'], span['parent_span_id'])
        trace = by_parent.get(parent)
        _require(trace and span['operation_key'] == trace['key'] and
                 (span['database'], span['user_id']) == (trace['db'], trace['uid']) and span['span_id'] != parent[1],
                 'A guard span has no matching browser parent, operation or owner.')
        _require(trace['startedAt'] - 1 <= _epoch_ms(span['span_start']) and
                 (_epoch_ms(span['span_end']) <= trace['endedAt'] + 1 or span['event'] in ('duplicate', 'rolled_back')),
                 'A guard span is outside its browser attempt.')
        children[parent] += 1
    interrupted = []
    for parent, trace in by_parent.items():
        if not children[parent]:
            _require(trace['outcome'] == 'interrupted' and not trace['acknowledged'],
                     'A browser attempt has neither a guard span nor evidence of interruption.')
            interrupted.append(trace['key'])
    _require(interrupted == [interrupted_key], 'The killed browser attempt was not marked interrupted on restart.')
    _require(sum(trace['key'] == interrupted_key for trace in traces) == 2,
             'The interrupted operation did not have exactly one browser resend.')
    return by_parent


def _log_records(path):
    with path.open(encoding='utf-8') as stream:
        for line in stream:
            try:
                row = json.loads(line)
            except ValueError:
                row = None
            _require(isinstance(row, dict), f'Invalid log evidence in {path.name}.')
            if error := row.get('evidence_error'):
                _require(False, f'{path.name}: {error}')
            yield row


def _check_native_logs(directory):
    return {name: sum(1 for _ in _log_records(path)) for name in ('events.jsonl', 'warnings.jsonl', 'sql-errors.jsonl')
            if (path := directory / name).exists()}


def _read_events(directory):
    return list(_log_records(directory / 'events.jsonl'))


def _guard_spans(events):
    return [{field: record[field] for field in _SPAN} | _replay_fields(record)
            for record in events if record.get('name') == _GUARD]


_TERMINAL_REPLIES = {'applied': 'result', 'noop': 'result', 'duplicate': 'receipt'} | {
    f'rejected:{code}': 'result' if code == _ACTIVITY_ALREADY_DONE else 'error' for code in _REJECTIONS
}
_PROBE_REQUESTS = {'0.1', '0.2'}


def _server_requests(events):
    requests = defaultdict(list)
    for row in events:
        if row.get('name') in (_GUARD, _RETRY):
            requests[row.get('physical_request')].append(row)
        elif row.get('name') == _HTTP_LOGGER and row['method'] == 'POST' and _GUARDED_ROUTE.fullmatch(row['route']):
            requests[row['physical_request']].append(row)
    return requests


def _correlate_copy(forward, complete, delivery, server):
    rollbacks = sum(row.get('event') == 'rolled_back' for row in server)
    _require(len(server) == 2 * rollbacks + 2,
             'A physical request lacks its terminal guard event, retry marker or HTTP record.')
    *history, terminal, access = server
    _require([row.get('event') for row in history] == ['rolled_back', 'serialization_retry'] * rollbacks and
             all(row['name'] == (_GUARD if i % 2 == 0 else _RETRY) for i, row in enumerate(history)),
             'A physical guard rollback does not match its native retry marker.')
    identity = forward.op, forward.trace_id, forward.parent_span_id
    _require(terminal['name'] == _GUARD and all(
        (row['operation_key'], row['trace_id'], row['parent_span_id']) == identity for row in history[::2] + [terminal]
    ), 'A physical request has a guard invocation from another attempt.')
    outcome = terminal.get('event')
    replay = _replay_fields(terminal)
    reply = _TERMINAL_REPLIES.get(outcome)
    if replay and outcome in _STORED_REFUSALS:
        reply = 'result' if replay['rejection_class'] == _ACTIVITY_ALREADY_DONE else 'error'
    _require(reply is not None and access['name'] == _HTTP_LOGGER and access['route'] == forward.route and
             access['status'] == complete.status == 200 and reply == complete.reply,
             'A physical request has no matching native HTTP completion and JSON-RPC reply.')
    if delivery:
        _require((delivery.status, delivery.reply) == (complete.status, complete.reply) and
                 delivery.index > complete.index, 'Proxy delivery does not match the upstream reply.')
    return dict(physical_request=access['physical_request'], copy=forward.copy, terminal=outcome,
                guard_spans=[row['span_id'] for row in history[::2] + [terminal]], retries=rollbacks,
                upstream_reply=complete.reply, delivered=delivery is not None) | replay


def _events_by_copy(events, kind, expected):
    copies = [row for row in events if row.kind == kind]
    indexed = {row.copy: row for row in copies}
    _require(len(copies) == len(indexed) and indexed.keys() == expected,
             f'The attempt does not have the expected proxy {kind} copies.')
    return indexed


def _correlate_attempt(trace, events, server, *, duplicate):
    received = [row for row in events if row.kind == 'received']
    _require(len(received) == 1, 'A durable browser attempt does not match one proxy request.')
    [request] = received
    _require(all((row.request_id, row.op, row.rpc_id, row.route) ==
                 (request.request_id, trace['key'], request.rpc_id, request.route) for row in events),
             'A proxy event does not match its browser operation and request.')
    interrupted = trace['outcome'] == 'interrupted'
    physical = set() if interrupted else {1, 2} if duplicate else {1}
    forwarded = _events_by_copy(events, 'forwarded', physical)
    complete = _events_by_copy(events, 'upstream_response_complete', physical)
    delivery = _events_by_copy(events, 'browser_delivery', {1} if trace['acknowledged'] else set())
    if delivery:
        outcome = 'lead_unavailable' if delivery[1].reply == 'error' else 'retired'
        _require(trace['outcome'] == outcome, 'The browser settled the attempt with a different reply outcome.')
    if interrupted:
        _require(any(row.kind == 'held' and row.detail == 'hold_before_forward' for row in events),
                 'The interrupted attempt was not held before forwarding.')
    copies = []
    for copy in sorted(physical):
        _require(received[0].index < forwarded[copy].index < complete[copy].index,
                 'The proxy reply did not follow the matching request.')
        native = server.pop(f'{request.request_id}.{copy}', [])
        copies.append(_correlate_copy(forwarded[copy], complete[copy], delivery.get(copy), native))
    _require(interrupted or trace['acknowledged'], 'A completed browser attempt did not acknowledge its own reply.')
    return dict(attempt=trace['attempt'], operation=trace['key'], trace_id=trace['trace_id'],
                parent_span_id=trace['span_id'], proxy_request=request.request_id, rpc_id=request.rpc_id,
                outcome=trace['outcome'], acknowledged=trace['acknowledged'], copies=copies)


def _correlate_browser(traces, spans, events, proxy_events, *, interrupted, duplicate):
    parents = _join_traces(traces, spans, interrupted)
    wire = defaultdict(list)
    for row in proxy_events:
        if row.trace_id:
            wire[row.trace_id, row.parent_span_id].append(row)
    _require(wire.keys() == parents.keys(), 'Proxy attempts and durable browser parents differ.')
    server = _server_requests(events)
    probes = {key: server.pop(key, []) for key in _PROBE_REQUESTS}
    _require([[row['name'] for row in probes[key]] for key in sorted(probes)] ==
             [[_HTTP_LOGGER], [_GUARD, _HTTP_LOGGER]] and probes['0.2'][0]['event'] == 'refused:invalid' and
             all((rows[-1]['route'], rows[-1]['status']) == (_ROUTE + 'web_save', 200) for rows in probes.values()),
             'The authentication failure or immediate refusal has the wrong native request and guard records.')
    attempts = [_correlate_attempt(trace, wire[parent], server, duplicate=trace['key'] == duplicate)
                for parent, trace in parents.items()]
    _require(not server, 'Native request, guard or retry records are not owned by a physical fixture request.')
    return attempts


def _count_outcomes(attempts, rows):
    committed = {row['key']: row for row in rows}
    terminal = defaultdict(Counter)
    replays = defaultdict(Counter)
    copies = [copy for attempt in attempts for copy in attempt['copies']]
    for attempt in attempts:
        key = attempt['operation']
        for copy in attempt['copies']:
            if copy.get('replay') is True:
                replays[key][copy['rejection_class']] += 1
            else:
                terminal[key][copy['terminal']] += 1
    _require(terminal.keys() == committed.keys() and replays.keys() <= committed.keys(),
             'Browser operations and committed ledger keys differ.')
    for key, row in committed.items():
        outcome = row['outcome']
        replay_classes = set()
        if outcome == 'rejected':
            code = row['rejection_code']
            family = code.partition(':')[0]
            replay_classes.add(family)
            outcome = f'rejected:{"UnlinkBlockedError" if code == _UNLINK_BLOCKED else family}'
        _require(replays[key].keys() <= replay_classes, 'A guard replay does not match a recorded rejection class.')
        expected = Counter({outcome: 1})
        if row['duplicate_count']:
            expected['duplicate'] = row['duplicate_count']
        _require(terminal[key] == expected, 'Per-operation guard outcomes differ from the committed ledger.')
    rollbacks = sum(copy['retries'] for copy in copies)
    counts = Counter(row['outcome'] for row in rows)
    _require(rollbacks > 0 and counts == {'applied': 2, 'noop': 1, 'rejected': 1},
             'The fixture lacks a native retry or an expected committed outcome.')
    return dict(requests=len(copies), invocations=len(copies) + rollbacks, **counts,
                duplicates=sum(row['duplicate_count'] for row in rows), replays=sum(count.total() for count in replays.values()),
                rollbacks=rollbacks, delivered=sum(copy['delivered'] for copy in copies),
                acknowledged=sum(row['acknowledged'] for row in attempts))


_CRM = 'odoo.__WOWL_DEBUG__?.root?.env?.crmOffline'
_MOBILE_READY = f'''(() => {{
    const crm = {_CRM};
    return Boolean(crm?.ownerActive && crm.isPhoneOrApp() && !crm.isDegraded() &&
        crm.offline.getKeyedIntakeReadiness('crm', false)?.ready);
}})()'''


def _await_page(chrome, expression, label):
    def probe():
        try:
            return chrome.evaluate(expression)
        except DevToolsError:
            return False

    return _wait(probe, label, 90)


def _open_browser(chrome, fixtures, database):
    chrome.navigate('/web/login')
    _await_page(chrome, 'document.readyState === "complete"', 'the login page')
    params = _auth_params(fixtures, database, 'a')
    result = chrome.evaluate(f'''fetch('/web/session/authenticate', {{method: 'POST',
        headers: {{'Content-Type': 'application/json'}}, body: JSON.stringify({{
            jsonrpc: '2.0', id: 1, params: {json.dumps(params)},
        }})}}).then(response => response.json()).then(reply => reply.result?.uid)''')
    _require(result == database.records['users']['a'], 'Chrome could not sign in as the fixture rep.')
    # Flush the sign-in cookie before the run can interrupt Chrome.
    _end_chrome_generation(chrome, chrome.relaunch)
    chrome.navigate(database.records['pipeline'])
    _await_page(chrome, f'Boolean(({_CRM})?.ownerActive && document.querySelector(".o_kanban_renderer"))', 'the CRM pipeline')


def _intent(method, lead, database, values=None):
    args = [[lead]]
    kwargs = {'context': {'allowed_company_ids': database.records['companies'][:1]}}
    if values is not None:
        args.append(values)
        kwargs['specification'] = {}
    return dict(model='crm.lead', method=method, args=args, kwargs=kwargs)


def _network_path(row):
    path = row['url'].get('path')
    return path if isinstance(path, str) else ''


def _desktop_write(chrome, database):
    params = _intent('web_save', database.records['leads']['priority'], database, {'priority': '2'})
    outcome = chrome.evaluate(f'''(async () => {{
        const crm = {_CRM};
        const params = {json.dumps(params)};
        const {{submitCrmOperation}} = odoo.loader.modules.get('@crm/offline/crm_keyed_orm');
        const answer = await submitCrmOperation(crm, crm.offline, {{kind: 'call_kw', params}}, {{
            send: () => crm.env.services.orm.call(params.model, params.method, params.args, params.kwargs),
        }});
        return Boolean(answer.applied);
    }})()''')
    traces = _trace_rows(chrome)
    paths = [_network_path(row) for row in chrome.network_records(target_type='page')]
    _require(outcome, 'The healthy desktop save did not apply.')
    _require('/web/dataset/call_kw/crm.lead/web_save' in paths, 'CDP did not capture the ordinary desktop save.')
    _require(not traces, 'The healthy desktop recorded an offline attempt trace.')
    _require(not any(path.startswith('/crm/offline/') for path in paths),
             'The healthy desktop made a CRM offline request.')


def _queue_browser(chrome, params):
    _await_page(chrome, _MOBILE_READY, 'online mobile intake readiness')
    answer = chrome.evaluate(f'''(async () => {{
        let entry;
        const outcome = await ({_CRM}).offline.submit('crm', {{kind: 'call_kw', params: {json.dumps(params)},
            onQueued: accepted => {{ entry = accepted; }},
        }});
        return {{queued: Boolean(outcome.queued), key: entry?.key,
            pendingOnline: entry?.state === 'pending' && entry.value.intake === 'online'}};
    }})()''')
    _require(answer.get('queued') and answer.get('key') and answer.get('pendingOnline'),
             'Mobile CRM did not commit a pending change while connected.')
    return answer['key']


def _trace_rows(chrome):
    journal = chrome.storage_snapshot()['indexeddb']['journal']
    return journal['trace'] if journal else []


def _settled_trace(chrome, key):
    return _wait(lambda: next((r for r in _trace_rows(chrome) if r['key'] == key and r.get('acknowledged')), None),
                 'the browser acknowledgement', 35)


async def _finish_on_cancel(operation):
    task = asyncio.create_task(operation)
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError as interrupted:
        while not task.done():
            try:
                await asyncio.wait((task,))
            except asyncio.CancelledError:
                continue
        if not task.cancelled():
            raise interrupted from task.exception()
        raise


async def _call_browser(callback, *args, **kwargs):
    return await _finish_on_cancel(asyncio.to_thread(callback, *args, **kwargs))


def _end_chrome_generation(chrome, action):
    owned = chrome.process
    try:
        action()
    finally:
        if owned is not None and owned.poll() is None:
            owned.kill()
            owned.wait()


_HOLD_SENDER = '''new Promise(resolve => {
    navigator.locks.request('offline-keyed-send', () => new Promise(release => {
        window.__crmGateReleaseSender = release;
        resolve(true);
    }));
})'''
_RELEASE_SENDER = 'window.__crmGateReleaseSender(), delete window.__crmGateReleaseSender'


async def _arm_browser(proxy, chrome, params, fault, reply_hold, *, before_send=None):
    await _call_browser(chrome.evaluate, _HOLD_SENDER)
    try:
        key = await _call_browser(_queue_browser, chrome, params)
        if before_send is not None:
            await _finish_on_cancel(asyncio.to_thread(before_send))
        _require(not any(row.kind == 'received' and row.op == key for row in proxy.events),
                 'The browser sent the operation before the fixture armed its fault.')
        proxy.arm(_ROUTE + params['method'], key, fault)
        reply_hold.enter_context(proxy.pause_unkeyed_post_replies())
        return key
    finally:
        await _call_browser(chrome.evaluate, _RELEASE_SENDER)


async def _resend_after_restart(proxy, chrome, pipeline, key):
    await _call_browser(_end_chrome_generation, chrome, chrome.relaunch)
    preload = await _call_browser(chrome._page_call, 'Page.addScriptToEvaluateOnNewDocument', {
        'source': f'if (window === window.top && location.origin === {json.dumps(chrome.origin)}) {{ {_HOLD_SENDER}; }}',
    })
    try:
        await _call_browser(chrome.navigate, pipeline)
        await _call_browser(_await_page, chrome, f'Boolean(window.__crmGateReleaseSender) && {_MOBILE_READY}',
                            'guard readiness with the restarted sender held')
    finally:
        await _call_browser(chrome._page_call, 'Page.removeScriptToEvaluateOnNewDocument', preload)
    with proxy.pause_unkeyed_post_replies():
        await _call_browser(chrome.evaluate, _RELEASE_SENDER)
        await _call_browser(_settled_trace, chrome, key)


async def _exercise_browser(proxy, chrome, fixtures, database, observer, process):
    leads = database.records['leads']
    applied = _intent('web_save', leads['stage'], database, {'priority': '1'})
    keys = []
    with ExitStack() as reply_hold:
        with observer.lock_lead(leads['stage']) as lock:
            key = await _arm_browser(proxy, chrome, applied, 'duplicate', reply_hold)
            keys.append(key)
            forwarded = await proxy.wait_for('forwarded', op=key, copy=2, timeout=35)
            await _finish_on_cancel(asyncio.to_thread(observer.wait_for_lock, lock, odoo_pid=process.pid, timeout=25))
            _require(not observer.ledger(keys=[key]), 'An uncommitted operation was visible outside the guard.')
        request_id = forwarded.request_id
        first = await proxy.wait_for('upstream_response_complete', request_id=request_id, copy=1, timeout=35)
        second = await proxy.wait_for('upstream_response_complete', request_id=request_id, copy=2, timeout=35)
        await proxy.wait_for('browser_delivery', request_id=request_id, copy=1, timeout=35)
        await _call_browser(_settled_trace, chrome, key)
    copies = [row for row in proxy.events if row.op == key]
    rows = observer.ledger(keys=[key])
    _require([row.request_id for row in copies if row.kind == 'received'] == [request_id] and
             sum(row.kind == 'browser_delivery' for row in copies) == 1 and {first.reply, second.reply} == {'result', 'receipt'} and
             len(rows) == 1 and rows[0]['outcome'] == 'applied' and rows[0]['duplicate_count'] == 1,
             'Duplicate copies did not settle one apply and one receipt on the same request.')
    [updated] = observer.business_snapshot([leads['stage']])['rows']['crm_lead']
    _require(updated['priority'] == '1', 'The committed operation did not update the fixture lead.')

    deleted_lead = leads['delete']

    def delete_lead():
        _shell(fixtures, database, f"env['crm.lead'].browse({deleted_lead}).unlink()\nenv.cr.commit()\n")
        _require(not observer.business_snapshot([deleted_lead])['rows']['crm_lead'],
                 'The fixture lead deletion did not commit before dispatch.')

    for params, outcome, before_send in (
        (_intent('action_unarchive', leads['stage'], database), 'noop', None),
        (_intent('web_save', deleted_lead, database, {'priority': '1'}), 'rejected', delete_lead),
    ):
        with ExitStack() as reply_hold:
            key = await _arm_browser(proxy, chrome, params, 'hold_reply', reply_hold, before_send=before_send)
            keys.append(key)
            await proxy.wait_for('held', op=key, timeout=35)
            rows = observer.ledger(keys=[key])
            _require(len(rows) == 1 and rows[0]['outcome'] == outcome, f'The committed {outcome} outcome is missing.')
            proxy.release(key)
            await proxy.wait_for('browser_delivery', op=key, timeout=35)
            await _call_browser(_settled_trace, chrome, key)
        if outcome == 'rejected':
            await _call_browser(_await_page, chrome, f'''({_CRM}).offline
                .keyedEntries('crm', {{keys: [{json.dumps(key)}]}}).then(entries => entries.some(
                    entry => entry.state === 'rejected' && entry.reason === 'lead_unavailable'
                ))''', 'the rejected change in the browser journal')

    with ExitStack() as reply_hold:
        key = await _arm_browser(proxy, chrome, _intent('web_save', leads['stage'], database, {'priority': '0'}),
                                 'hold_before_forward', reply_hold)
        keys.append(key)
        await proxy.wait_for('held', op=key, timeout=35)
        started = await _call_browser(_trace_rows, chrome)
        _require(any(r['key'] == key and 'endedAt' not in r for r in started) and not observer.ledger(keys=[key]),
                 'The held request did not leave an unsettled browser attempt before server arrival.')
        await _call_browser(_end_chrome_generation, chrome, chrome.kill)
        proxy.cut()
    proxy.restore()
    await _resend_after_restart(proxy, chrome, database.records['pipeline'], key)
    rows = observer.ledger(keys=keys)
    _require(len(rows) == len(keys) and any(row['key'] == key and row['applied_on_resend'] for row in rows),
             'The server did not apply the interrupted change once on retry.')
    [updated] = observer.business_snapshot([leads['stage']])['rows']['crm_lead']
    _require(updated['priority'] == '0', 'The committed resend did not update the fixture lead.')
    return keys, key, await _call_browser(_trace_rows, chrome)


def _check_log_canaries(directory, canaries):
    needles = {value.encode() for value in canaries}
    paths = sorted(set(directory.rglob('*.log')) | set(directory.rglob('*.jsonl')))
    for path in paths:
        with path.open('rb') as stream:
            for line in stream:
                _require(not any(needle in line for needle in needles), f'Private fixture data reached {path.name}.')
    return {'files': len(paths), 'canaries': len(needles)}


def _refusals(origin, fixtures, database, directory, canaries):
    payload, invalid_trace, target, header = (secrets.token_urlsafe(18) for _ in range(4))
    canaries.extend((payload, invalid_trace, target, header))
    params = _intent('web_save', database.records['leads']['stage'], database, {'name': payload})
    params['offline'] = {'trace': {'trace_id': invalid_trace}}
    headers = _session(origin, fixtures, database, 'a', canaries=canaries)
    route = _ROUTE + 'web_save?' + urlencode({'proof': target, _REQUEST_TAG: ''})
    before = len(_guard_spans(_read_events(directory)))
    expired = _rpc(origin, route + '0.1', params, _bearer(header))
    _require(expired.get('error', {}).get('data', {}).get('name', '').endswith('.SessionExpiredException'),
             'The unsigned guarded call did not stop at route authentication.')
    _require(len(_guard_spans(_read_events(directory))) == before, 'Authentication logged an invocation of the guard.')
    invalid = _rpc(origin, route + '0.2', params, headers | {'X-Fixture-Canary': header})
    _require(invalid.get('error', {}).get('data', {}).get('name', '').endswith('.OfflineOperationRefused'),
             'The invalid envelope was not refused.')
    [span] = _guard_spans(_read_events(directory))[before:]
    scrubbed = ('trace_id', 'parent_span_id', 'operation_key', 'journal', 'sequence', 'model', 'method')
    _require(span['event'] == 'refused:invalid' and not any(span[field] for field in scrubbed),
             'An immediate refusal retained unvalidated span metadata.')


@asynccontextmanager
async def _capture_browser(fixtures, directory, proxy_port, chrome_binary):
    proxy = FixtureProxy(fixtures.http_port, listen_port=proxy_port, observe_attempts=True)
    try:
        try:
            await _finish_on_cancel(proxy.start())
            chrome = ChromeSession(proxy.url, fixtures.run_dir, profile=fixtures.fresh_profile(), chrome=chrome_binary, timeout=90)
            try:
                await _call_browser(chrome.start)
                yield proxy, chrome
            finally:
                try:
                    await _call_browser(_end_chrome_generation, chrome, chrome.close)
                finally:
                    metadata = chrome.metadata()
                    fields = ('origin', 'versions', 'launches', 'viewports', 'runtime_exceptions')
                    _write_json(directory / 'chrome-metadata.json', {field: metadata[field] for field in fields if field in metadata})
        finally:
            await _finish_on_cancel(proxy.close())
    except (asyncio.CancelledError, KeyboardInterrupt):
        _write_json(directory / 'browser-interruption.json', {'verdict': 'unverified', 'reason': 'Browser capture interrupted.'})
        raise
    finally:
        _write_json(directory / 'proxy.json', [asdict(row) for row in proxy.events])


async def _browser_check(fixtures, directory, database, observer, process, proxy_port, *, chrome_binary=None):
    async with _capture_browser(fixtures, directory, proxy_port, chrome_binary) as (proxy, chrome):
        await _call_browser(_open_browser, chrome, fixtures, database)
        await _call_browser(_desktop_write, chrome, database)
        await _call_browser(chrome.configure_viewport, Viewport(width=375, height=667, touch=True))
        await _call_browser(chrome.reload)
        await _call_browser(_await_page, chrome, _MOBILE_READY, 'mobile guard readiness')
        keys, interrupted, traces = await _exercise_browser(proxy, chrome, fixtures, database, observer, process)
        records = await _call_browser(chrome.network_records, target_type='page')
        records = [{k: row[k] for k in ('generation', 'request_id', 'state')} | {'route': _network_path(row)}
                   for row in records if _GUARDED_ROUTE.fullmatch(_network_path(row))]
        _write_json(directory / 'browser.json', {'trace': traces, 'requests': records})
    events = _read_events(directory)
    spans = _guard_spans(events)
    browser_spans = [span for span in spans if span['operation_key'] in keys]
    _require(len(spans) == len(browser_spans) + 1, 'A guard invocation has no fixture case.')
    rows = observer.ledger(keys=keys)
    _require([row['rejection_code'] for row in rows if row['outcome'] == 'rejected'] == ['MissingError'],
             'The deleted-lead rejection did not record MissingError.')
    by_key = {row['key']: row for row in rows}
    for span in browser_spans:
        row = by_key[span['operation_key']]
        _require((span['journal'], span['sequence'], span['route_kind'], span['model'], span['method']) ==
                 (row['journal'], row['sequence'], row['route_kind'], row['model_name'], row['method']),
                 'Guard operation metadata differs from the committed ledger.')
    attempts = _correlate_browser(traces, browser_spans, events, proxy.events, interrupted=interrupted, duplicate=keys[0])
    _write_json(directory / 'attempts.json', attempts)
    _write_json(directory / 'browser-ledger.json', _ledger_evidence(rows))
    counts = _count_outcomes(attempts, rows)
    return counts | {'authentication_failures': 1, 'immediate_refusals': 1,
                     'total_guard_invocations': len(spans), 'total_http_requests': counts['requests'] + 2}


def _activity_metric_counts(origin, observer, headers, canaries):
    with observer._cursor() as cursor:
        cursor.execute('''
            WITH window_start AS (SELECT timezone('UTC', now()) - interval '24 hours' AS cutoff)
            SELECT count(*) FILTER (WHERE outcome = 'rejected' AND rejection_code = %s AND create_date >= cutoff) AS rejections,
                   count(*) FILTER (WHERE last_duplicate_date >= cutoff) AS operations_with_duplicates
              FROM public.crm_offline_operation, window_start
        ''', (_ACTIVITY_ALREADY_DONE,))
        counts = dict(cursor.fetchone())
    status, response_headers, text = _http(origin, _METRICS, headers=headers)
    _check_monitoring_canaries(text, canaries)
    _require(status == 200 and response_headers.get_content_type() == 'text/plain',
             'The system bearer did not receive metrics for the activity check.')
    samples = _parse_metrics(text)
    _require(samples.get(_sample('rejected_24h', (('code', _ACTIVITY_ALREADY_DONE),))) == counts['rejections'] and
             samples.get(_sample('operations_with_duplicates_24h')) == counts['operations_with_duplicates'],
             'The activity rejection or duplicate metric differs from the committed ledger.')
    return counts


def _activity_rejection(origin, fixtures, database, observer, directory, metrics_key, canaries):
    session = _session(origin, fixtures, database, 'a', canaries=canaries)
    uid = database.records['users']['a']
    owner = f'{database.name}:{uid}'
    ready = _rpc(origin, '/crm/offline/ready', {'owner': owner}, headers=session).get('result', {})
    model, method = 'mail.activity', 'action_feedback'
    _require(ready.get('ready') is True and ready.get('registry_hash') and f'{model}.{method}' not in ready['unsafe_paths'],
             'The fixture guard is not ready for activity feedback.')
    lead = database.records['leads']['activity']
    activity = database.records['activities']['activity']
    attachment = database.records['attachments']['activity']
    params = dict(model=model, method=method, args=[[activity]],
                  kwargs={'context': {'allowed_company_ids': database.records['companies'][:1]}})

    def snapshot():
        return observer.business_snapshot([lead], activity_ids=[activity], attachment_ids=[attachment])

    completed = _rpc(origin, f'/web/dataset/call_kw/{model}/{method}', params, session).get('result')
    before = snapshot()
    _require(type(completed) is int and any(row['id'] == completed for row in before['rows']['mail_message']) and
             any(row['id'] == activity and row['active'] is False and row['date_done'] for row in before['rows']['mail_activity']),
             'The fixture activity did not complete and post a committed chatter message.')
    feedback = secrets.token_urlsafe(18)
    canaries.append(feedback)
    params['kwargs']['feedback'] = feedback
    key, journal = str(uuid4()), str(uuid4())
    envelope = dict(v=1, op=key, owner=owner, journal=journal, seq=1, settled=0,
                    time=time.time_ns() // 1_000_000, intake='offline', ready=ready['registry_hash'])
    metric_headers = _bearer(metrics_key)
    initial = _activity_metric_counts(origin, observer, metric_headers, canaries)
    increased = initial | {'rejections': initial['rejections'] + 1}
    log_start = len(_read_events(directory))
    guard_events = [f'rejected:{_ACTIVITY_ALREADY_DONE}', 'refused:state']
    row = {'user_id': uid, 'journal': journal, 'sequence': 1, 'route_kind': 'call_kw', 'model_name': model,
           'method': method, 'outcome': 'rejected', 'rejection_code': _ACTIVITY_ALREADY_DONE,
           'duplicate_count': 0, 'last_duplicate_date': None}
    committed = []
    for resend, expected_event in zip((False, True), guard_events, strict=True):
        trace = dict(trace_id=uuid4().hex, span_id=uuid4().hex[:16])
        reply = _rpc(origin, f'/crm/offline/call_kw/{model}/{method}',
                     params | {'offline': envelope | {'resend': resend, 'trace': trace}}, session)
        _require(reply.get('result') is False and 'error' not in reply,
                 'Guarded activity feedback did not return the online already-done result.')
        rows = observer.ledger(keys=[key])
        _require(len(rows) == 1 and all(rows[0][field] == value for field, value in row.items()),
                 'The activity refusal did not leave exactly one rejection with no duplicate answer.')
        _require(not resend or rows == committed, 'Replaying the activity refusal changed its committed row.')
        committed = rows
        _require(snapshot() == before, 'Refused activity feedback changed the activity or its chatter.')
        _require(_activity_metric_counts(origin, observer, metric_headers, canaries) == increased,
                 'The same-key activity requests must count as one rejection and no duplicate answer.')
        events = _read_events(directory)
        spans = _guard_spans(events[log_start:])
        _require([span['event'] for span in spans] == [expected_event] and all(
            (span['operation_key'], span['trace_id'], span['parent_span_id'], span['model'], span['method']) ==
            (key, trace['trace_id'], trace['span_id'], model, method) for span in spans
        ), f'Expected one {expected_event} event with matching activity attempt IDs.')
        expected_replay = {'replay': True, 'rejection_class': _ACTIVITY_ALREADY_DONE} if resend else {}
        _require(_replay_fields(spans[0]) == expected_replay, 'The activity span lost its stored-refusal replay discriminator.')
        log_start = len(events)
    return {'guarded_requests': 2, 'guard_events': guard_events, 'ledger': _ledger_evidence(committed),
            'metric_counts': {'before': initial, 'after_refusal': increased, 'after_replay': increased},
            'activity_and_chatter_unchanged': True}


def _grafana_config(directory, origin):
    value = secrets.token_urlsafe(24)
    basic = base64.b64encode(f'admin:{value}'.encode()).decode()
    env = {
        'GF_SERVER_HTTP_ADDR': '127.0.0.1', 'GF_SERVER_HTTP_PORT': origin.rsplit(':', 1)[1],
        'GF_SECURITY_ADMIN_PASSWORD': value, 'GF_USERS_ALLOW_SIGN_UP': 'false',
        'GF_ANALYTICS_REPORTING_ENABLED': 'false', 'GF_ANALYTICS_CHECK_FOR_UPDATES': 'false',
        'GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES': 'false', 'GF_PLUGINS_PLUGIN_ADMIN_ENABLED': 'false',
        'GF_PLUGINS_PREINSTALL_DISABLED': 'true', 'GF_LOG_LEVEL': 'warn', 'GF_LOG_MODE': 'console',
        'GOMAXPROCS': '1', 'GOMEMLIMIT': '192MiB',
    }
    for name in ('data', 'logs', 'plugins', 'provisioning'):
        path = directory / f'grafana-{name}'
        path.mkdir(mode=0o700)
        env[f'GF_PATHS_{name.upper()}'] = str(path)
    for name in ('dashboards', 'datasources', 'plugins', 'alerting', 'notifiers', 'access-control'):
        (directory / 'grafana-provisioning' / name).mkdir(mode=0o700)
    return env, {'Authorization': f'Basic {basic}'}


def _scrape_config(directory, origin, key, job):
    credential = directory / 'metrics.credential'
    with os.fdopen(os.open(credential, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'w') as stream:
        stream.write(key)
    config = directory / 'prometheus.json'
    _write_json(config, {'global': {'scrape_interval': '1s', 'scrape_timeout': '900ms'}, 'scrape_configs': [{
        'job_name': job, 'metrics_path': _METRICS,
        'authorization': {'type': 'Bearer', 'credentials_file': str(credential)},
        'static_configs': [{'targets': [origin.removeprefix('http://')]}],
    }]})
    return config


@contextmanager
def _prometheus_process(binary, origin, target, key, env, *, job='crm-offline'):
    workspace = TemporaryDirectory(dir=env['TMPDIR'], prefix='monitoring-')
    runtime = Path(workspace.name)
    try:
        with workspace:
            config = _scrape_config(runtime, target, key, job)
            command = [str(binary), f'--config.file={config}', f'--storage.tsdb.path={runtime / "tsdb"}',
                       f'--web.listen-address={origin.removeprefix("http://")}', '--storage.tsdb.retention.time=2h']
            process_env = env | {'GOMAXPROCS': '1', 'GOMEMLIMIT': '192MiB', 'TMPDIR': str(runtime)}
            with _process(command, runtime, process_env) as process:
                yield process, command, runtime
    finally:
        _require(not runtime.exists(), 'The temporary monitoring workspace was not removed.')


def _version(command, directory, env):
    return subprocess.check_output(command, cwd=directory, env=env, text=True, stderr=subprocess.STDOUT,
                                   timeout=15).splitlines()[0]


def _check_monitoring_canaries(text, canaries, *, json_body=False):
    _require(not any(value and value in text for value in canaries), 'Private fixture data reached monitoring evidence.')
    if json_body and '\\' in text:
        for token in re.finditer(r'"(?:[^"\\]|\\.)*+"', text):
            if '\\' in token[0]:
                _check_monitoring_canaries(json.loads(token[0]), canaries)


def _check_monitoring_artifacts(directory, canaries):
    paths = [path for pattern in ('metrics-*.txt', 'scrape-*.json') for path in directory.rglob(pattern) if path.is_file()]
    for path in paths:
        _check_monitoring_canaries(path.read_text(encoding='utf-8'), canaries, json_body=path.suffix == '.json')
    return {'files': len(paths), 'canaries': len(set(canaries))}


def _metric_rows(samples):
    return [[name, dict(labels), 'NaN' if math.isnan(value) else value] for (name, labels), value in samples.items()]


def _write_monitoring_artifacts(directory, label, direct, scrape, canaries):
    lines = []
    for name, labels, value in _metric_rows(direct):
        tags = ','.join(f'{key}="{value}"' for key, value in labels.items())
        metric = f'{name}{{{tags}}}' if tags else name
        lines.append(f'{metric} {value}\n')
    text = ''.join(lines)
    data = json.dumps(scrape, indent=2, allow_nan=False) + '\n'
    _check_monitoring_canaries(text, canaries)
    _check_monitoring_canaries(data, canaries, json_body=True)
    (directory / f'metrics-{label}.txt').write_text(text, encoding='utf-8')
    (directory / f'scrape-{label}.json').write_text(data, encoding='utf-8')


def _sample_live(directory, origin, fixtures, database, observer, keys, prom, grafana, headers, dashboard, canaries, *,
                 ready, before=None):
    label = 'after' if ready else 'before'
    text, endpoint = _endpoint_checks(origin, fixtures, database, observer, keys, canaries, ready=ready)
    direct = _parse_metrics(text)
    rows = observer.ledger(user_id=database.records['users']['a']) if ready else []
    for row in rows:
        for field in ('create_date', 'confirmed_date', 'last_duplicate_date', 'client_time'):
            if row[field] is not None:
                row[field] = datetime.fromisoformat(row[field])
    now = datetime.now(UTC).replace(tzinfo=None)
    expected = _expected_metrics(rows, now) if ready else {_sample('guard_ready'): 0}
    if ready:
        observed = {name for (name, labels), value in expected.items()
                    if math.isfinite(value) and (labels or name.removeprefix(_PREFIX) not in _GROUPED_COUNTS)}
        _require(observed == {_PREFIX + k for k in _LABELS}, 'The committed fixture lacks a metric observation.')
    _compare_metrics(direct, expected, age_tolerance=2)

    def scrape():
        points = _prom_query(prom, f'timestamp({_PREFIX}guard_ready)', canaries=canaries)
        if not points:
            return None
        _require(len(points) == 1, 'Expected one Prometheus readiness timestamp.')
        at = _metric_number(_prom_value(points[0]))
        _require(math.isfinite(at), 'Invalid Prometheus readiness timestamp.')
        if at < now.replace(tzinfo=UTC).timestamp():
            return None
        samples = _prom_samples(prom, at, canaries=canaries)
        if samples.get(_sample('guard_ready')) == int(ready):
            return at, samples
        return None

    at, samples = _wait(scrape, f'a fresh readiness {int(ready)} scrape', 20)
    try:
        sample_time = datetime.fromtimestamp(at, UTC).replace(tzinfo=None)
    except (OSError, OverflowError, ValueError):
        invalid_timestamp = 'Invalid Prometheus readiness timestamp.'
        raise _CheckFailed(invalid_timestamp) from None
    expected = _expected_metrics(rows, sample_time) if ready else expected
    _compare_metrics(samples, expected, age_tolerance=2)
    grafana_samples, frame_counts = _dashboard_samples(grafana, headers, dashboard, through=at, since=at - 4,
                                                      ready=ready, canaries=canaries)
    _compare_metrics(grafana_samples, expected, age_tolerance=3)
    if not ready:
        _require(not (directory / 'sql-errors.jsonl').stat().st_size, 'Pre-update readiness logged a SQL error.')
    if before is not None:
        _require(before < at and _prom_samples(prom, before, canaries=canaries) == {_sample('guard_ready'): 0},
                 'Prometheus did not retain the readiness transition for the same target.')
    _write_monitoring_artifacts(directory, label, direct, {
        'epoch_seconds': at, 'endpoint': endpoint, 'samples': _metric_rows(samples),
        'grafana_samples': _metric_rows(grafana_samples), 'grafana_frame_counts': frame_counts,
    }, canaries)
    return at


def _sample_ready_control(directory, origin, fixtures, control, observer, keys, prom, canaries, job):
    text, endpoint = _endpoint_checks(origin, fixtures, control, observer, keys, canaries, ready=True)
    key = _sample('guard_ready')
    direct = _parse_metrics(text).get(key)
    _require(direct == 1, 'The ready control endpoint did not report readiness 1.')
    name = key[0]
    target = {'job': job, 'instance': origin.removeprefix('http://')}

    def scrape():
        points = _prom_query(prom, f'{name}{{job="{job}"}}', canaries=canaries)
        if not points:
            return None
        _require(len(points) == 1, 'Expected one Prometheus sample for the ready control.')
        point = points[0]
        value = _metric_number(_prom_value(point))
        at = point['value'][0]
        _require(point.get('metric') == {'__name__': name} | target and value == 1 and
                 type(at) in (int, float) and math.isfinite(_metric_number(at)),
                 'Prometheus did not scrape readiness 1 from the control target.')
        return at, value

    at, value = _wait(scrape, 'the ready control scrape', 20)
    _write_monitoring_artifacts(directory, 'control', {key: direct}, {
        'database': control.name, 'target': target, 'epoch_seconds': at,
        'endpoint': endpoint, 'samples': _metric_rows({key: value}),
    }, canaries)


def _run_ready_control(fixtures, spec, directory, origin, prom, prometheus_binary, env, canaries, pg_options, result):
    control = fixtures.build('observability_control', spec, branch_revision=result['revision'], persist_install_log=False)
    control_oid = fixtures._oids[control.name]
    _require(control_oid != fixtures._oids[result['database']], 'The readiness control must use a separate database.')
    result['control_database'] = control.name
    try:
        observer = PgObserver(control.name, database_oid=control_oid, **(pg_options or {}))
        keys = _issue_keys(fixtures, control)
        canaries.extend(keys)
        command = fixtures.odoo_command(control.name, _METRICS_SERVER_LOAD, '--log-level=warn', source=fixtures.repository)
        result['commands']['control_odoo'] = command
        job = 'crm-offline-control'
        with (_process(command, directory, env) as odoo,
              _prometheus_process(prometheus_binary, prom, origin, keys[0], env, job=job) as (p, prom_command, _)):
            result['commands']['control_prometheus'] = prom_command
            _await_http(odoo, origin, _HEALTH)
            _await_http(p, prom, '/-/ready')
            _sample_ready_control(directory, origin, fixtures, control, observer, keys, prom, canaries, job)
    finally:
        try:
            fixtures.release(control, original=sys.exception())
        finally:
            result['control_cleanup'] = control.name not in fixtures._oids and not control.filestore.exists()
        _require(result['control_cleanup'], 'The readiness control fixture was not removed.')


def _browser_preflight(binary, env, prerequisite):
    if prerequisite is not None and prerequisite['verdict'] != 'passed':
        return None, prerequisite
    chrome = shutil.which(binary or env.get('ODOO_BROWSER_BIN') or 'google-chrome', path=env.get('PATH', os.defpath))
    if chrome is None:
        return None, {'verdict': 'skipped', 'reason': 'Chrome is not installed. The browser trace check was not delivered.'}
    try:
        websocket = import_module('websocket')
    except ModuleNotFoundError as error:
        if error.name != 'websocket':
            raise
        return None, {'verdict': 'skipped', 'reason': 'websocket-client is not installed. The browser trace check was not delivered.'}
    if not callable(getattr(websocket, 'create_connection', None)):
        return None, {'verdict': 'failed', 'reason': 'The installed websocket-client lacks its Chrome transport API.'}
    return chrome, None


async def run_observability(fixtures, *, proxy_port, prometheus_port, grafana_port, pg_options=None,
                            chrome_binary=None, prometheus_binary=_PROMETHEUS, grafana_home=_GRAFANA,
                            browser_prerequisite=None):
    """Check live CRM signals on isolated databases and return per-check verdicts.

    :param fixtures: Fixture owner with the pinned source and a reserved Odoo port.
    :param pg_options: Connection options for the independent observer; never written to evidence.
    :param browser_prerequisite: Non-pass browser prerequisite verdict supplied by the launcher.
    """
    directory = fixtures.run_dir / 'observability'
    directory.mkdir(mode=0o700)
    result = {'verdict': 'not run', 'checks': dict.fromkeys(
        ('ready_control', 'before_update', 'after_update', 'browser', 'activity_rejection'), 'not run')}
    active = 'before_update'
    canaries = _LogCanaries(directory)
    prometheus_binary, grafana_home = Path(prometheus_binary), Path(grafana_home)
    grafana_binary = grafana_home / 'bin' / 'grafana'
    try:
        if not all(os.access(binary, os.X_OK) for binary in (prometheus_binary, grafana_binary)):
            result.update(verdict='skipped', reason='Prometheus or Grafana is not installed. Live signals were not delivered.')
            return result
        env = _log_environment(fixtures.environment)
        result['versions'] = {'prometheus': _version([str(prometheus_binary), '--version'], directory, env),
                              'grafana': _version([str(grafana_binary), '--version'], directory, env)}
        spec = FixtureSpec(preset='crm_only', size='focused')
        db = fixtures.build('observability', spec, persist_install_log=False)
        result['database'] = db.name
        result['baseline'] = db.evidence['revision']
        result['initial_modules'] = db.evidence['modules']['installed']
        result['revision'] = subprocess.check_output(['git', '--no-optional-locks', 'rev-parse', 'HEAD'], cwd=fixtures.repository,
                                                     env=env, text=True, timeout=10).strip()
        observer = PgObserver(db.name, database_oid=fixtures._oids[db.name], **(pg_options or {}))
        keys = _issue_keys(fixtures, db)
        canaries.extend((*keys, fixtures.credentials('a')[1]))
        origin, prom, grafana = (_listen(port) for port in (fixtures.http_port, prometheus_port, grafana_port))
        log_args = ('--log-config', str(_log_config(directory, db.name, canary_manifest=canaries.manifest)))
        command = fixtures.odoo_command(db.name, _METRICS_SERVER_LOAD, *log_args, source=fixtures.repository)
        upgrade = fixtures.odoo_command(db.name, *log_args, '-u', 'crm', '--stop-after-init', '--no-http',
                                        source=fixtures.repository)
        dashboard = json.loads((fixtures.repository / 'addons/crm/doc/offline_dashboard.json').read_text(encoding='utf-8'))
        _require(any(v['name'] == 'prometheus' and v['type'] == 'datasource' and v['query'] == 'prometheus'
                     for v in dashboard['templating']['list']), 'The dashboard lacks the Prometheus datasource variable.')
        result['commands'] = {'odoo': command, 'upgrade': upgrade}
        active = 'ready_control'
        _run_ready_control(fixtures, spec, directory, origin, prom, prometheus_binary, env, canaries, pg_options, result)
        result['checks'][active] = 'passed'
        active = 'before_update'
        with _prometheus_process(prometheus_binary, prom, origin, keys[0], env) as (p, prom_command, runtime):
            grafana_env, headers = _grafana_config(runtime, grafana)
            canaries.extend((grafana_env['GF_SECURITY_ADMIN_PASSWORD'], headers['Authorization'].split(' ')[1]))
            grafana_command = [str(grafana_binary), 'server', '--homepath', str(grafana_home)]
            result['commands'].update(prometheus=prom_command, grafana=grafana_command)
            with _process(grafana_command, runtime, env | grafana_env | {'TMPDIR': str(runtime)}) as g:
                _await_http(p, prom, '/-/ready')
                _await_http(g, grafana, '/api/health', timeout=330)
                shipped = _install_dashboard(grafana, prom, headers, dashboard)
                with _process(command, directory, env) as odoo:
                    _await_http(odoo, origin, _HEALTH)
                    before = _sample_live(directory, origin, fixtures, db, observer, keys, prom, grafana, headers,
                                          shipped, canaries, ready=False)
                result['checks'][active] = 'passed'
                active = 'after_update'
                status = subprocess.run(upgrade, cwd=directory, env=env, stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, timeout=300, check=False).returncode
                _require(status == 0, f'The fixture CRM upgrade exited with code {status}.')
                _seed_metrics(db, observer)
                with _process(command, directory, env) as odoo:
                    _await_http(odoo, origin, _HEALTH)
                    _sample_live(directory, origin, fixtures, db, observer, keys, prom, grafana, headers,
                                 shipped, canaries, ready=True, before=before)
                    result['checks'][active] = 'passed'
                    active = 'browser'
                    _refusals(origin, fixtures, db, directory, canaries)
                    chrome_binary, unavailable = _browser_preflight(chrome_binary, env, browser_prerequisite)
                    if unavailable is not None:
                        result['checks'][active] = result['verdict'] = unavailable['verdict']
                        result['browser_prerequisite'] = unavailable
                        result['reason'] = unavailable.get('reason', 'The browser trace check was not delivered.')
                        return result
                    result['counts'] = await _browser_check(fixtures, directory, db, observer, odoo, proxy_port,
                                                            chrome_binary=chrome_binary)
                    result['checks'][active] = 'passed'
                    active = 'activity_rejection'
                    result[active] = _activity_rejection(origin, fixtures, db, observer, directory, keys[0], canaries)
        result['checks'][active] = result['verdict'] = 'passed'
    except (asyncio.CancelledError, KeyboardInterrupt):
        result['checks'][active] = result['verdict'] = 'unverified'
        result['reason'] = f'Observability capture interrupted during {active}.'
        raise
    except (AssertionError, ImportError, LookupError, OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        result['checks'][active] = result['verdict'] = 'failed'
        result['reason'] = str(exc) if isinstance(exc, _CheckFailed) else f'{type(exc).__name__} in {active}; see private evidence.'
    finally:
        try:
            result['native_log_records'] = _check_native_logs(directory)
        except (_CheckFailed, OSError) as exc:
            result['checks']['native_logs'] = result['verdict'] = 'failed'
            result['reason'] = str(exc) if isinstance(exc, _CheckFailed) else 'Native log evidence could not be read.'
        try:
            result['log_canaries'] = _check_log_canaries(directory, canaries)
        except _CheckFailed as exc:
            result['checks'][active] = result['verdict'] = 'failed'
            result['reason'] = str(exc)
        try:
            result['monitoring_canaries'] = _check_monitoring_artifacts(directory, canaries)
        except (_CheckFailed, OSError, ValueError) as exc:
            result['checks']['monitoring_artifacts'] = result['verdict'] = 'failed'
            result['reason'] = str(exc) if isinstance(exc, _CheckFailed) else 'Monitoring artifacts could not be checked.'
        result['not_delivered'] = [check for check, verdict in result['checks'].items() if verdict != 'passed']
        _write_json(directory / 'result.json', result)
    return result


if __name__ == '__main__':
    usage = ('Usage: python addons/crm/tests/offline_gate/run_gate.py --scratch DIRECTORY --port-base PORT\n'
             '       PYTHONPATH=. python addons/crm/tests/offline_gate/observability_check.py --check-startup-metrics-redaction DIRECTORY\n'
             'Run from the repository root.')
    args = sys.argv[1:]
    if args == ['--help']:
        sys.stdout.write(f'{usage}\n')
    elif len(args) == 2 and args[0] == '--check-startup-metrics-redaction':
        with TemporaryDirectory(dir=Path(args[1]).resolve(), prefix='metrics-redaction-') as directory:
            directory = Path(directory)
            _check_startup_metrics_redaction(directory)
            sys.stdout.write('PASS: Pre-import metrics JSON keeps status and timing and leaves the warm scan active.\n')
            native = directory / 'native'
            native.mkdir(mode=0o700)
            _check_native_startup_metrics_redaction(native)
        sys.stdout.write('PASS: Native Odoo JSON redacts the first metrics request and 404, with no database preloaded.\n')
    else:
        sys.exit(usage)
