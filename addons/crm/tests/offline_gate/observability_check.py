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
import time
from collections import Counter, defaultdict
from contextlib import asynccontextmanager, contextmanager
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from importlib import import_module
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4

from cdp_client import ChromeSession, DevToolsError, Viewport
from fixtures import FixtureSpec
from pg_observer import FixtureLock, PgObserver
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


def _json(origin, path, *, headers=None, payload=None):
    status, _, text = _http(origin, path, headers=headers, payload=payload)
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


_REFUSALS = {'invalid', 'unsupported', 'onchange', 'unsafe', 'stale', 'mismatch', 'state', 'not_ready', 'changed', 'owner'}
_REJECTIONS = {'AccessDenied', 'AccessError', 'AlreadyDone', 'LockError', 'MissingError', 'NotFound', 'RedirectWarning',
               'UserError', 'ValidationError'}
_GUARD_EVENTS = {'applied', 'noop', 'duplicate', 'rolled_back'} | {f'refused:{code}' for code in _REFUSALS} | {
    f'rejected:{code}' for code in _REJECTIONS
}
_ACCESS_ROUTES = {'/web/session/authenticate', '/web/health', '/crm/offline/ready', _METRICS}
_RETRY_FORMAT = '%s, %s tries left, try again in %.04f sec...'
_PHYSICAL_REQUEST = re.compile(r'(?:0|[1-9][0-9]{0,11})\.[12]')


def _physical_request(values):
    return values[0] if len(values) == 1 and _PHYSICAL_REQUEST.fullmatch(values[0]) else None


def _active_physical_request():
    request = import_module('odoo.http').request
    if request and request.httprequest.method == 'POST' and _GUARDED_ROUTE.fullmatch(request.httprequest.path):
        return _physical_request(request.httprequest.args.getlist(_REQUEST_TAG))
    return None


def _guard_fields(record, database):
    data = vars(record)
    if record.msg != 'CRM offline attempt':
        return {'event': 'unclassified'}
    guard = {field: data.get(field) for field in _SPAN}
    if guard['event'] not in _GUARD_EVENTS:
        guard['event'] = 'unclassified'
    guard['database'] = database if guard['database'] == database else None
    for field, width in (('trace_id', 32), ('span_id', 16), ('parent_span_id', 16)):
        guard[field] = guard[field] if _span_id(guard[field], width) else ''
    for field in ('operation_key', 'journal'):
        guard[field] = guard[field] if isinstance(guard[field], str) and _OP.fullmatch(guard[field]) else ''
    for field in ('sequence', 'user_id', 'duration_ms'):
        if type(guard[field]) not in (int, float):
            guard[field] = None
    for field in ('span_start', 'span_end'):
        if not isinstance(guard[field], str) or not re.fullmatch(r'[0-9T:.-]{19,26}\+00:00', guard[field]):
            guard[field] = None
    kind, model, method = (guard[field] for field in ('route_kind', 'model', 'method'))
    if kind not in ('call_kw', 'call_button', 'lost', 'message_post'):
        guard['route_kind'] = ''
    if not (_GUARDED_ROUTE.fullmatch(f'/crm/offline/{kind}/{model}/{method}') or
            (kind, model, method) in (('lost', 'crm.lead', 'action_set_lost'), ('message_post', 'crm.lead', 'message_post'))):
        guard.update(model='', method='')
    return guard


def _access_fields(record):
    method, _, rest = getattr(record, 'http_request_line', '-').partition(' ')
    target = rest.partition(' ')[0]
    route, _, query = target.partition('#')[0].partition('?')
    guarded = _GUARDED_ROUTE.fullmatch(route)
    physical = _physical_request(parse_qs(query).get(_REQUEST_TAG, [])) if guarded and method == 'POST' else None
    status = getattr(record, 'http_response_status', None)
    return {'method': method if method in ('GET', 'POST', 'HEAD') else 'other',
            'route': route if route in _ACCESS_ROUTES or guarded else 'other',
            'status': int(status) if isinstance(status, int) else None, 'physical_request': physical}


class _EvidenceFormatter(logging.Formatter):
    def __init__(self, database):
        super().__init__()
        self.database = database

    def format(self, record):
        if record.name == _GUARD:
            return json.dumps({'name': _GUARD, 'physical_request': _active_physical_request()} |
                              _guard_fields(record, self.database))
        if record.name == _HTTP_LOGGER:
            return json.dumps({'name': _HTTP_LOGGER} | _access_fields(record))
        if record.name == _RETRY and record.msg == _RETRY_FORMAT and record.args[0] == 'SERIALIZATION_FAILURE':
            return json.dumps({'name': _RETRY, 'event': 'serialization_retry', 'physical_request': _active_physical_request()})
        return json.dumps({'event': 'unclassified'})


def _log_environment(env):
    paths = [str(Path(__file__).resolve().parent)]
    if env.get('PYTHONPATH'):
        paths.append(env['PYTHONPATH'])
    return env | {'PYTHONPATH': os.pathsep.join(paths)}


def _log_config(directory, database):
    path = directory / 'logging.json'
    _write_json(path, {
        'version': 1,
        'formatters': {
            'evidence': {'()': 'observability_check._EvidenceFormatter', 'database': database},
            'counts': {'()': 'odoo.logging.JSONFormatter', 'record_keys': ['levelno', 'created']},
        },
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
            name: {'handlers': [handler], 'level': level, 'propagate': False}
            for name, handler, level in ((_GUARD, 'evidence', 'INFO'), (_RETRY, 'evidence', 'INFO'),
                                         (_HTTP_LOGGER, 'evidence', 'INFO'), ('odoo.sql_db', 'sql', 'ERROR'))
        },
    })
    return path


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
        # age, outcome, method, code, resend delay, confirmed, duplicates, last duplicate age
        (300, 'applied', 'web_save', None, -45, False, 3, 120),
        (240, 'applied', 'web_save', None, -15, True, 0, None),
        (180, 'noop', 'action_unarchive', None, 90, True, 0, None),
        (120, 'rejected', 'web_save', 'MissingError', None, False, 0, None),
        (90, 'rejected', 'action_feedback', 'AlreadyDone', None, True, 0, None),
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


def _series(samples):
    result = {}
    for name, labels, value in samples:
        suffix = name.removeprefix(_PREFIX)
        _require(name.startswith(_PREFIX) and suffix in _LABELS, 'Unexpected offline metric family.')
        key = _sample(suffix, labels.items())
        value = float(value)
        empty_group = suffix in _GROUPED_COUNTS and not labels and value == 0
        _require(empty_group or tuple(sorted(labels)) == tuple(sorted(_LABELS[suffix])),
                 f'{name} has unexpected labels.')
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
                 f'{name} has invalid or repeated labels.')
        _require(not math.isnan(float(value)) or value == 'NaN', f'{name} must use canonical NaN.')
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
    _require(actual.keys() == expected.keys(), 'Metric families or label groups differ from the committed ledger.')
    for key, value in expected.items():
        tolerance = age_tolerance if key == _sample('oldest_unconfirmed_seconds') else 0
        matches = math.isnan(actual[key]) if math.isnan(value) else abs(actual[key] - value) <= tolerance
        _require(matches, f'{key[0]} differs from the committed ledger.')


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
    result = _rpc(origin, '/crm/offline/ready', headers=session).get('result', {})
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
    _require(status == 200 and headers.get_content_type() == 'text/plain', 'The system bearer did not receive metrics.')
    return text, {'health': _health(origin), 'ready': ready, 'denied_http': checks, 'system_http': status,
                  'tables': observer.readiness()['tables']}


def _prom_query(origin, query, *, at=None):
    args = {'query': query} | ({'time': at} if at is not None else {})
    payload = _json(origin, '/api/v1/query?' + urlencode(args))
    _require(payload['status'] == 'success' and payload['data']['resultType'] == 'vector', 'Expected a Prometheus vector.')
    return payload['data']['result']


def _prom_samples(origin, at=None):
    rows = _prom_query(origin, '{job="crm-offline",__name__=~"crm_offline_.+"}', at=at)
    return _series((r['metric']['__name__'], {k: v for k, v in r['metric'].items()
                                               if k not in ('__name__', 'job', 'instance')}, r['value'][1]) for r in rows)


def _install_dashboard(grafana, prometheus, headers, dashboard):
    _json(grafana, '/api/datasources', headers=headers, payload={
        **_DS, 'name': 'CRM offline fixture', 'url': prometheus, 'access': 'proxy', 'isDefault': True,
    })
    saved = _json(grafana, '/api/dashboards/db', headers=headers, payload={'dashboard': dashboard})
    return _json(grafana, f'/api/dashboards/uid/{saved["uid"]}', headers=headers)['dashboard']


def _dashboard_samples(origin, headers, dashboard, *, through, since, ready):
    samples, frames, seen = [], {}, set()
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
        result = _json(origin, '/api/ds/query', headers=headers, payload={
            'from': str(int(since * 1000)), 'to': str(int(through * 1000)),
            'queries': [dict(target, datasource=datasource, intervalMs=1000, maxDataPoints=100)],
        })['results'][target['refId']]
        _require(not result.get('error'), f'Grafana could not query {expr}.')
        frames[expr] = result['frames']
        for frame in result['frames']:
            entities = frame['data'].get('entities') or []
            for index, (field, values) in enumerate(zip(frame['schema']['fields'], frame['data']['values'])):
                if field['type'] != 'number':
                    continue
                special = (entities[index] or {}) if index < len(entities) else {}
                nan_indices = set(special.get('NaN', ()))
                present = [math.nan if offset in nan_indices else value for offset, value in enumerate(values)
                           if offset in nan_indices or value is not None]
                if present:
                    labels = {k: v for k, v in field.get('labels', {}).items() if k not in ('__name__', 'job', 'instance')}
                    samples.append((expr, labels, present[-1]))
    _require(seen == {_PREFIX + k for k in _LABELS}, 'The dashboard does not cover every metric family.')
    return _series(samples), frames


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
    return by_parent


def _read_events(directory):
    return [json.loads(line) for line in (directory / 'events.jsonl').read_text(encoding='utf-8').splitlines()]


def _guard_spans(events):
    spans = []
    for record in events:
        if record.get('name') != _GUARD:
            continue
        _require(record.get('event') in _GUARD_EVENTS and set(_SPAN) <= record.keys(),
                 'The guard log lacks structured span fields.')
        span = {field: record[field] for field in _SPAN}
        duration_ms, start, end = (span[field] for field in ('duration_ms', 'span_start', 'span_end'))
        timing_error = 'Invalid guard span timing or ID.'
        _require(_span_id(span['span_id'], 16) and type(duration_ms) in (int, float) and
                 isinstance(start, str) and isinstance(end, str), timing_error)
        try:
            valid_timing = math.isfinite(duration_ms) and duration_ms >= 0 and _epoch_ms(start) <= _epoch_ms(end)
        except (ValueError, OverflowError):
            valid_timing = False
        _require(valid_timing, timing_error)
        spans.append(span)
    return spans


_TERMINAL_REPLIES = {'applied': 'result', 'noop': 'result', 'duplicate': 'receipt', 'rejected:MissingError': 'error'}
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
    _require(outcome in _TERMINAL_REPLIES and access['name'] == _HTTP_LOGGER and access['route'] == forward.route and
             access['status'] == complete.status == 200 and _TERMINAL_REPLIES[outcome] == complete.reply,
             'A physical request has no matching native HTTP completion and JSON-RPC reply.')
    if delivery:
        _require((delivery.status, delivery.reply) == (complete.status, complete.reply) and
                 delivery.index > complete.index, 'Proxy delivery does not match the upstream reply.')
    return dict(physical_request=access['physical_request'], copy=forward.copy, terminal=outcome,
                guard_spans=[row['span_id'] for row in history[::2] + [terminal]], retries=rollbacks,
                upstream_reply=complete.reply, delivered=delivery is not None)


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
             [[_HTTP_LOGGER], [_GUARD, _HTTP_LOGGER]] and probes['0.2'][0]['event'] == 'refused:invalid',
             'The authentication failure or immediate refusal has the wrong native request and guard records.')
    attempts = [_correlate_attempt(trace, wire[parent], server, duplicate=trace['key'] == duplicate)
                for parent, trace in parents.items()]
    _require(not server, 'Native request, guard or retry records are not owned by a physical fixture request.')
    return attempts


def _count_outcomes(attempts, rows):
    committed = {row['key']: row for row in rows}
    terminal = defaultdict(Counter)
    copies = [copy for attempt in attempts for copy in attempt['copies']]
    for attempt in attempts:
        for copy in attempt['copies']:
            terminal[attempt['operation']][copy['terminal']] += 1
    _require(terminal.keys() == committed.keys(), 'Browser operations and committed ledger keys differ.')
    for key, row in committed.items():
        outcome = row['outcome'] if row['outcome'] != 'rejected' else f'rejected:{row["rejection_code"]}'
        expected = Counter({outcome: 1})
        if row['duplicate_count']:
            expected['duplicate'] = row['duplicate_count']
        _require(terminal[key] == expected, 'Per-operation guard outcomes differ from the committed ledger.')
    rollbacks = sum(copy['retries'] for copy in copies)
    counts = Counter(row['outcome'] for row in rows)
    _require(rollbacks > 0 and counts == {'applied': 2, 'noop': 1, 'rejected': 1},
             'The fixture lacks a native retry or an expected committed outcome.')
    return dict(requests=len(copies), invocations=len(copies) + rollbacks, **counts,
                duplicates=sum(row['duplicate_count'] for row in rows), rollbacks=rollbacks,
                delivered=sum(copy['delivered'] for copy in copies), acknowledged=sum(row['acknowledged'] for row in attempts))


_CRM = 'odoo.__WOWL_DEBUG__?.root?.env?.crmOffline'
_PROBE = 'odoo.loader.modules.get("@web/core/network/rpc").rpc("/web/webclient/version_info").then(() => true, () => false)'
_MOBILE_READY = f'Boolean(({_CRM})?.offline.getKeyedReadiness("crm")?.ready)'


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
    journal = chrome.storage_snapshot()['indexeddb']['journal']
    paths = [_network_path(row) for row in chrome.network_records(target_type='page')]
    _require(outcome and '/web/dataset/call_kw/crm.lead/web_save' in paths and
             not (journal and journal['trace']) and not any(p.startswith('/crm/offline/') for p in paths),
             'A healthy desktop write used the protected path, or did not complete online.')


def _queue_browser(chrome, params):
    answer = chrome.evaluate(f'''(async () => {{
        let key;
        const outcome = await ({_CRM}).offline.submit('crm', {{kind: 'call_kw', params: {json.dumps(params)},
            intake: 'offline', onQueued: entry => {{ key = entry.key; }},
        }});
        return {{queued: Boolean(outcome.queued), key}};
    }})()''')
    _require(answer.get('queued') and answer.get('key'), 'The browser did not queue the change while offline.')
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


async def _arm_browser(proxy, chrome, params, fault):
    proxy.cut()
    _require(not await _call_browser(chrome.evaluate, _PROBE), 'The browser probe crossed the cut link.')
    await _call_browser(chrome.wait_for, f'({_CRM}).offline.isOffline()')
    key = await _call_browser(_queue_browser, chrome, params)
    proxy.arm(_ROUTE + params['method'], key, fault)
    proxy.restore()
    await _call_browser(chrome.evaluate, _PROBE)
    return key


async def _exercise_browser(proxy, chrome, database, observer, process):
    leads = database.records['leads']
    applied = _intent('web_save', leads['stage'], database, {'priority': '1'})
    keys = []
    with observer._cursor(readonly=False) as lock:
        lock.execute('UPDATE public.crm_lead SET priority = priority WHERE id = %s', (leads['stage'],))
        locker = FixtureLock(observer._database_oid, lock.connection.get_backend_pid(), leads['stage'])
        key = await _arm_browser(proxy, chrome, applied, 'duplicate')
        keys.append(key)
        await proxy.wait_for('forwarded', op=key, copy=2, timeout=35)
        await _finish_on_cancel(asyncio.to_thread(observer.wait_for_lock, locker, odoo_pid=process.pid, timeout=25))
        _require(not observer.ledger(keys=[key]), 'An uncommitted operation was visible outside the guard.')
        lock.connection.commit()
    await proxy.wait_for('upstream_response_complete', op=key, copy=1, timeout=35)
    await proxy.wait_for('upstream_response_complete', op=key, copy=2, timeout=35)
    await _call_browser(_settled_trace, chrome, key)
    copies = [row for row in proxy.events if row.op == key]
    [committed] = observer.ledger(keys=[key])
    _require(sum(row.kind == 'browser_delivery' for row in copies) == 1 and committed['duplicate_count'] == 1,
             'Duplicate copies did not settle one reply and one receipt.')
    [updated] = observer.business_snapshot([leads['stage']])['rows']['crm_lead']
    _require(updated['priority'] == '1', 'The committed operation did not update the fixture lead.')

    with observer._cursor(readonly=False) as cursor:
        cursor.execute('SELECT coalesce(max(id), 0) + 1 AS missing FROM public.crm_lead')
        missing = cursor.fetchone()['missing']
    for params, outcome in ((_intent('action_unarchive', leads['stage'], database), 'noop'),
                            (_intent('web_save', missing, database, {'priority': '1'}), 'rejected')):
        key = await _arm_browser(proxy, chrome, params, 'hold_reply')
        keys.append(key)
        await proxy.wait_for('held', op=key, timeout=35)
        rows = observer.ledger(keys=[key])
        _require(len(rows) == 1 and rows[0]['outcome'] == outcome, f'The committed {outcome} outcome is missing.')
        proxy.release(key)
        await proxy.wait_for('browser_delivery', op=key, timeout=35)
        await _call_browser(_settled_trace, chrome, key)

    key = await _arm_browser(proxy, chrome, _intent('web_save', leads['stage'], database, {'priority': '0'}),
                             'hold_before_forward')
    keys.append(key)
    await proxy.wait_for('held', op=key, timeout=35)
    started = await _call_browser(_trace_rows, chrome)
    _require(any(r['key'] == key and 'endedAt' not in r for r in started) and not observer.ledger(keys=[key]),
             'The held request did not leave an unsettled browser attempt before server arrival.')
    await _call_browser(_end_chrome_generation, chrome, chrome.kill)
    proxy.cut()
    proxy.restore()
    await _call_browser(_end_chrome_generation, chrome, chrome.relaunch)
    await _call_browser(chrome.navigate, database.records['pipeline'])
    await _call_browser(_await_page, chrome, _MOBILE_READY, 'guard readiness after Chrome relaunched')
    await _call_browser(_settled_trace, chrome, key)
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
        keys, interrupted, traces = await _exercise_browser(proxy, chrome, database, observer, process)
        records = await _call_browser(chrome.network_records, target_type='page')
        records = [{k: row[k] for k in ('generation', 'request_id', 'state')} | {'route': _network_path(row)}
                   for row in records if _GUARDED_ROUTE.fullmatch(_network_path(row))]
        _write_json(directory / 'browser.json', {'trace': traces, 'requests': records})
    events = _read_events(directory)
    spans = _guard_spans(events)
    browser_spans = [span for span in spans if span['operation_key'] in keys]
    _require(len(spans) == len(browser_spans) + 1, 'A guard invocation has no fixture case.')
    rows = observer.ledger(keys=keys)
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


@contextmanager
def _scrape_config(directory, origin, key):
    with TemporaryDirectory(dir=directory, prefix='scrape-') as owned:
        credential = Path(owned) / 'metrics.credential'
        with os.fdopen(os.open(credential, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'w') as stream:
            stream.write(key)
        config = directory / 'prometheus.json'
        _write_json(config, {'global': {'scrape_interval': '1s', 'scrape_timeout': '900ms'}, 'scrape_configs': [{
            'job_name': 'crm-offline', 'metrics_path': _METRICS,
            'authorization': {'type': 'Bearer', 'credentials_file': str(credential)},
            'static_configs': [{'targets': [origin.removeprefix('http://')]}],
        }]})
        yield config


def _version(command, directory, env):
    return subprocess.check_output(command, cwd=directory, env=env, text=True, stderr=subprocess.STDOUT,
                                   timeout=15).splitlines()[0]


def _sample_live(directory, origin, fixtures, database, observer, keys, prom, grafana, headers, dashboard, canaries, *, ready):
    label = 'after' if ready else 'before'
    text, endpoint = _endpoint_checks(origin, fixtures, database, observer, keys, canaries, ready=ready)
    (directory / f'metrics-{label}.txt').write_text(text, encoding='utf-8')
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
    _compare_metrics(_parse_metrics(text), expected, age_tolerance=2)

    def scrape():
        point = _prom_query(prom, f'timestamp({_PREFIX}guard_ready)')
        if not point or float(point[0]['value'][1]) < now.replace(tzinfo=UTC).timestamp():
            return None
        at = float(point[0]['value'][1])
        samples = _prom_samples(prom, at)
        if samples.get(_sample('guard_ready')) == int(ready):
            return at, samples
        return None

    at, samples = _wait(scrape, f'a fresh readiness {int(ready)} scrape', 20)
    sample_time = datetime.fromtimestamp(at, UTC).replace(tzinfo=None)
    expected = _expected_metrics(rows, sample_time) if ready else expected
    _compare_metrics(samples, expected, age_tolerance=2)
    grafana_samples, frames = _dashboard_samples(grafana, headers, dashboard, through=at + 0.02, since=at - 4, ready=ready)
    _compare_metrics(grafana_samples, expected, age_tolerance=3)
    _write_json(directory / f'scrape-{label}.json', {'epoch_seconds': at, 'endpoint': endpoint,
                'samples': [[name, dict(labels), 'NaN' if math.isnan(value) else value]
                            for (name, labels), value in samples.items()],
                'grafana_frames': frames, 'ledger': _ledger_evidence(rows)})
    if not ready:
        _require(not (directory / 'sql-errors.jsonl').stat().st_size, 'Pre-update readiness logged a SQL error.')
    return at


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
    """Run the feature's live signals on an isolated CRM database and return per-check verdicts.

    :param fixtures: Fixture owner with the pinned source and a reserved Odoo port.
    :param pg_options: Connection options for the independent observer; never written to evidence.
    :param browser_prerequisite: Non-pass browser prerequisite verdict supplied by the launcher.
    """
    directory = fixtures.run_dir / 'observability'
    directory.mkdir(mode=0o700)
    result = {'verdict': 'not run', 'checks': dict.fromkeys(('before_update', 'after_update', 'browser'), 'not run')}
    active = 'before_update'
    canaries = []
    prometheus_binary, grafana_home = Path(prometheus_binary), Path(grafana_home)
    grafana_binary = grafana_home / 'bin' / 'grafana'
    try:
        if not all(os.access(binary, os.X_OK) for binary in (prometheus_binary, grafana_binary)):
            result.update(verdict='skipped', reason='Prometheus or Grafana is not installed. Live signals were not delivered.')
            return result
        env = _log_environment(fixtures.environment)
        result['versions'] = {'prometheus': _version([str(prometheus_binary), '--version'], directory, env),
                              'grafana': _version([str(grafana_binary), '--version'], directory, env)}
        db = fixtures.build('observability', FixtureSpec(size='focused'), persist_install_log=False)
        result['database'] = db.name
        result['baseline'] = db.evidence['revision']
        result['initial_modules'] = db.evidence['modules']['installed']
        result['revision'] = subprocess.check_output(['git', '--no-optional-locks', 'rev-parse', 'HEAD'], cwd=fixtures.repository,
                                                     env=env, text=True, timeout=10).strip()
        observer = PgObserver(db.name, database_oid=fixtures._oids[db.name], **(pg_options or {}))
        keys = _issue_keys(fixtures, db)
        canaries.extend(keys)
        origin, prom, grafana = (_listen(port) for port in (fixtures.http_port, prometheus_port, grafana_port))
        grafana_env, headers = _grafana_config(directory, grafana)
        canaries.extend((grafana_env['GF_SECURITY_ADMIN_PASSWORD'], headers['Authorization'].split(' ')[1]))
        log_args = ('--log-config', str(_log_config(directory, db.name)))
        command = fixtures.odoo_command(db.name, *log_args, source=fixtures.repository)
        upgrade = fixtures.odoo_command(db.name, *log_args, '-u', 'crm', '--stop-after-init', '--no-http',
                                        source=fixtures.repository)
        dashboard = json.loads((fixtures.repository / 'addons/crm/doc/offline_dashboard.json').read_text(encoding='utf-8'))
        _require(any(v['name'] == 'prometheus' and v['type'] == 'datasource' and v['query'] == 'prometheus'
                     for v in dashboard['templating']['list']), 'The dashboard lacks the Prometheus datasource variable.')
        with _scrape_config(directory, origin, keys[0]) as config:
            prom_command = [str(prometheus_binary), f'--config.file={config}', f'--storage.tsdb.path={directory / "tsdb"}',
                            f'--web.listen-address={prom.removeprefix("http://")}', '--storage.tsdb.retention.time=2h']
            grafana_command = [str(grafana_binary), 'server', '--homepath', str(grafana_home)]
            result['commands'] = {'odoo': command, 'upgrade': upgrade, 'prometheus': prom_command, 'grafana': grafana_command}
            with (_process(prom_command, directory, env | {'GOMAXPROCS': '1', 'GOMEMLIMIT': '192MiB'}) as p,
                  _process(grafana_command, directory, env | grafana_env) as g):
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
                    after = _sample_live(directory, origin, fixtures, db, observer, keys, prom, grafana, headers,
                                         shipped, canaries, ready=True)
                    _require(before < after and _prom_samples(prom, before) == {_sample('guard_ready'): 0},
                             'Prometheus did not retain the readiness transition for the same target.')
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
            result['log_canaries'] = _check_log_canaries(directory, canaries)
        except _CheckFailed as exc:
            result['checks'][active] = result['verdict'] = 'failed'
            result['reason'] = str(exc)
        result['not_delivered'] = [check for check, verdict in result['checks'].items() if verdict != 'passed']
        _write_json(directory / 'result.json', result)
    return result
