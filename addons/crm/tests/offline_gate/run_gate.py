# Part of Odoo. See LICENSE file for full copyright and licensing details.

import argparse
import asyncio
import configparser
import hashlib
import json
import os
import platform
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
from collections import Counter
from contextlib import ExitStack, asynccontextmanager, contextmanager, suppress
from dataclasses import asdict, replace
from datetime import UTC, datetime
from functools import partial
from http.cookiejar import CookieJar
from importlib import import_module
from importlib.metadata import PackageNotFoundError, version
from importlib.util import find_spec
from pathlib import Path
from threading import Event
from traceback import extract_tb
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener
from uuid import uuid4

if __name__ == '__main__':
    if sys.platform != 'linux':
        sys.exit('The CRM offline gate needs Linux with /proc mounted.')
    sys.dont_write_bytecode = True

from cdp_client import _COMPARISON_KEY, ChromeSession, Viewport
from fixtures import PIN, FixtureSpec, GateFixtures
from observability_check import (
    _GRAFANA,
    _GUARD,
    _PROMETHEUS,
    _CheckFailed,
    _correlate_copy,
    _events_by_copy,
    _log_config,
    _log_environment,
    _server_requests,
    run_observability,
)
from parity import (
    CONFIGURATIONS,
    SAMPLES,
    ParitySetupFailure,
    ParityTarget,
    _prime,
    capture_theme_rendering,
    compare_theme_rendering,
    measure_phone_costs,
    run_p1,
)
from pg_observer import PgObserver
from scenarios import (
    _F10_LANGUAGE,
    _F10_MODES,
    _PIPELINE,
    _S2_SAVE_VARIANT,
    COVERAGE,
    DESKTOP,
    DURABILITY_CYCLES,
    FLAP_SECONDS,
    FURTHER,
    INVARIANTS,
    MOBILE,
    PERFORMANCE_TARGETS,
    PLANNED_OUTAGE,
    S4_ENTRIES,
    S4_LEADS,
    S4_VIEWPORT,
    SECONDARY,
    SEED,
    VARIANTS,
    VERDICTS,
    EvidenceFailure,
    _batch_snapshots,
    _check_order,
    _check_pending_dependency,
    _entry_settled,
    _eventually,
    _f7_logout,
    _f10_catalog,
    _f10_mirroring,
    _f10_mode,
    _hold_sender,
    _journal,
    _key_digest,
    _keys,
    _model_root,
    _open_outcome_lead,
    _ordinary_action,
    _prepare,
    _prime_create_pipeline,
    _queue_changes,
    _ready_for_primary,
    _require_no_baseline_save,
    _require_no_primary_write,
    _s2_effect_counts,
    _S2Action,
    _s4_long_tasks,
    _show_all_pipeline,
    _Ui,
    _verify_batch_effects,
    _wait_commit,
    _wait_intake,
    drain_window,
    measure_s4_profile,
    run_checkpoint_c,
    run_f8_compatibility,
    run_further,
    run_g5_remaining,
    run_g6,
    run_g7,
    run_primary,
    run_s1,
    run_s2_client_migration,
    run_s2_mid_send,
    run_s3,
    run_secondary,
    s2_activate_branch,
    s4_parameters,
)
from suite_report import _git as _evidence_git
from suite_report import (
    _native_completion,
    _python_evidence,
    _run_command,
    run_p3,
    run_staged_audit,
)
from tcp_proxy import FixtureProxy
from upgrade_check import run_p2

__all__ = ['main']

_REPOSITORY = Path(__file__).resolve().parents[4]
_CONFIG = Path('/opt/odoo-shared/odoo.conf')
_CHROME = Path('/opt/chrome-for-testing/152.0.7977.82/chrome-linux64/chrome')
_CHROME_INSTALLED = Path(shutil.which('google-chrome') or '/usr/bin/google-chrome')
_JS = Path('/opt/odoo-js-tooling/node_modules/.bin')
_RTL = Path('/opt/odoo-rtlcss/node_modules/.bin')
_FFMPEG = Path('/opt/ffmpeg-n8.1/bin')
_PG_CONTAINER = 'odoo-pg16'
_A = ('TestCrmOfflineGuard', 'TestCrmOfflineLedger', 'TestCrmOfflineRoutes', 'TestCrmOfflineDeletedActivity')
_B_SMS = 'TestCrmOfflineMobile.test_sms_blocks_offline_stage_and_quick_create_controls'
_B = ('TestCrmOfflineMobile', 'TestCrmOfflineDesktop', f'-{_B_SMS}')
_NATIVE_TIMEOUT = 900
_STAGE = VARIANTS[0]
_STAGE_ROUTE = '/web/dataset/call_kw/crm.lead/web_save'
_OFFLINE_UI = ('.o_crm_offline_status, [data-crm-offline-status], .o_crm_offline_review, '
               '.o_crm_offline_helper, .o_crm_offline_card_status, [data-menu=crm_install]')
_HEALTH = '/web/health?db_server_status=1'
_FIXTURE_BUSINESS_CLOCK = '''
import os
import sys
from datetime import datetime
from pathlib import Path

entry, stamp, *options = sys.argv[1:]
sys.path.insert(0, str(Path(entry).parent))
sys.argv = [entry, *options]

from odoo import fields
from odoo.cli import main
from odoo.sql_db import Cursor

clock = datetime.fromisoformat(stamp).replace(tzinfo=None)
Cursor.now = lambda self: clock
fields.Datetime.now = staticmethod(lambda *args: clock)
fields.Date.today = staticmethod(lambda *args: clock.date())
if key := os.environ.pop('ODOO_P1_COMPARISON_KEY', None):
    sys.path.append(os.environ.pop('ODOO_P1_HARNESS'))
    import cdp_client
    from odoo.addons.base.models.assetsbundle import AssetsBundle
    from odoo.http.router import Application

    cdp_client._COMPARISON_KEY = bytes.fromhex(key)
    cdp_client.observe_parity_responses('http-responses.jsonl', Application)
    cdp_client.observe_parity_bundles('bundle-inputs.jsonl', AssetsBundle)
main()
'''


def _write(path, value):
    path.write_text(json.dumps(value, default=str, indent=2, sort_keys=True) + '\n', encoding='utf-8')


def _require(condition, message):
    if not condition:
        raise EvidenceFailure(message)


def _blocked(reason):
    return {'verdict': 'not run', 'reason': reason}


def _json_rpc(opener, origin, path, params):
    payload = dict(jsonrpc='2.0', id=1, method='call', params=params)
    request = Request(origin + path, json.dumps(payload).encode(), {'Content-Type': 'application/json'})
    try:
        with opener.open(request, timeout=30) as reply:
            return reply.status, json.load(reply)
    except HTTPError as error:
        with error:
            return error.code, {}


def _authenticated(target):
    opener = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
    role = target.database.records['action_owners']['default']
    login, password = target.fixtures.credentials(role)
    status, reply = _json_rpc(opener, target.origin, '/web/session/authenticate',
                              dict(db=target.database.name, login=login, password=password))
    uid = target.database.records['users'][role]
    _require(status == 200 and reply.get('result', {}).get('uid') == uid, 'Fixture sign-in failed.')
    return opener, uid


def _lead(target):
    snapshot = target.observer.business_snapshot([target.database.records['leads']['stage']])
    return snapshot['rows']['crm_lead'][0]


def _stage_id(target):
    return _lead(target)['stage_id']


def _wait_health(process, origin):
    opener = build_opener(ProxyHandler({}))
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        _require(process.poll() is None, 'Odoo exited before it was ready. See the private server log.')
        try:
            with opener.open(origin + _HEALTH, timeout=2) as response:
                health = json.load(response)
                if health.get('status') == 'pass' and health.get('db_server_status') is True:
                    return
        except (TimeoutError, URLError):
            time.sleep(.1)
    message = 'The fixture server did not pass its health check.'
    raise TimeoutError(message)


def _stop_process(process, abrupt=False):
    if process.poll() is None:
        (process.kill if abrupt else process.terminate)()
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


async def _owned_thread(operation, *args, cancel=None, **kwargs):
    task = asyncio.create_task(asyncio.to_thread(operation, *args, **kwargs))
    try:
        await asyncio.wait((task,))
    except asyncio.CancelledError as interrupted:
        if cancel is not None:
            cancel.set()
        while not task.done():
            with suppress(asyncio.CancelledError):
                await asyncio.wait((task,))
        if not task.cancelled() and (error := task.exception()) is not None:
            interrupted.add_note(f'Owned operation ended with {type(error).__name__}.')
        raise
    return task.result()


async def _restore_fixture(restore, *args):
    cancelled = Event()
    return await _owned_thread(restore, *args, cancelled=cancelled, cancel=cancelled)


@contextmanager
def _browser_cleanup(action):
    original = sys.exception()
    try:
        yield
    except asyncio.CancelledError:
        raise
    except BaseException as error:
        if original is None:
            raise
        original.add_note(f'{action} also failed ({type(error).__name__}).')


class _Target:
    def __init__(self, fixtures, database, observer, source, directory, *, pg_logs, pg_user, sql=False, peers=()):
        self.fixtures, self.database, self.observer = fixtures, database, observer
        self.source, self.directory = source, directory
        self.pg_logs, self.pg_user = pg_logs, pg_user
        self.origin = f'http://127.0.0.1:{fixtures.http_port}'
        self.process = self.proxy = self.chrome = None
        self.commands = []
        logging = _log_config(directory, database.name)
        self.command = fixtures.odoo_command(database.name, '--log-config', str(logging), source=source,
                                             other_databases=tuple(peer.name for peer in peers))
        options = '-c client_connection_check_interval=100ms'
        if sql:
            options += ' -c log_statement=all'
        self.env = _log_environment(fixtures.environment) | {'PGOPTIONS': options}
        self.started_at = datetime.now(UTC).isoformat()

    def spawn(self):
        path = self.directory / f'server-{len(self.commands)}.log'
        self.commands.append({'argv': self.command, 'cwd': str(self.directory), 'log': path.name,
                              'pgoptions': self.env['PGOPTIONS']})
        _write(self.directory / 'commands.json', self.commands)
        with path.open('xb') as log:
            self.process = subprocess.Popen(self.command, cwd=self.directory, env=self.env, stdin=subprocess.DEVNULL,
                                            stdout=log, stderr=subprocess.STDOUT)

    def start(self):
        self.spawn()
        _wait_health(self.process, self.origin)

    async def start_server(self):
        self.spawn()
        await _owned_thread(_wait_health, self.process, self.origin)

    def stop(self, *, abrupt=False):
        if self.process is not None:
            _stop_process(self.process, abrupt)
            self.process = None

    async def stop_server(self, *, abrupt=False):
        await _owned_thread(self.stop, abrupt=abrupt)

    def sql_statements(self):
        return [row['statement'] for row in self.sql_log()]

    def sql_log(self):
        docker, container = self.pg_logs
        command = [docker, 'logs', '--since', self.started_at, container]
        output = subprocess.run(command, cwd=self.directory, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, check=True, timeout=30).stdout
        prefix = re.compile(r'^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} UTC \[(\d+)\] ')
        scope = f'db={self.database.name} app=odoo-{self.process.pid} user={self.pg_user} '
        pattern = re.compile(re.escape(scope) + r'LOG: +(?:statement|execute .+?): (.*)')
        statements = []
        capture = False
        for line in output.splitlines():
            if record := prefix.match(line):
                match = pattern.match(line, record.end())
                capture = match is not None
                if capture:
                    statements.append({'backend': int(record[1]), 'statement': match[1]})
            elif capture:
                statements[-1]['statement'] += '\n' + line
        return statements

    async def guard_spans(self, key):
        log = self.directory / 'events.jsonl'
        records = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
        events = Counter(row.get('event') for row in records
                         if row.get('name') == _GUARD and row.get('operation_key') == key)
        return {'applied_and_duplicate': events['applied'] == events['duplicate'] == 1,
                'committed_applies': events['applied'], 'committed_duplicates': events['duplicate'],
                'serialization_retry': _i4_retried_duplicate(key, self.proxy.events, records)}


def _i4_retried_duplicate(key, events, records):
    request_ids = {row.request_id for row in events if row.op == key and row.kind == 'forwarded' and row.copy == 2}
    if len(request_ids) != 1:
        return False
    [request_id] = request_ids
    traffic = [row for row in events if row.request_id == request_id]
    received = [row for row in traffic if row.kind == 'received']
    if len(received) != 1:
        return False
    [request] = received
    if request.op != key or not request.trace_id or not request.parent_span_id or request.rpc_id is None:
        return False

    with suppress(_CheckFailed):
        forwards = _events_by_copy(traffic, 'forwarded', {1, 2})
        completions = _events_by_copy(traffic, 'upstream_response_complete', {1, 2})
        identity = (key, request.route, request.trace_id, request.parent_span_id, request.rpc_id)
        if any((row.op, row.route, row.trace_id, row.parent_span_id, row.rpc_id) != identity
               for row in (*forwards.values(), *completions.values())):
            return False
        if not all(request.index < forwards[copy].index < completions[copy].index for copy in (1, 2)):
            return False
        server = _server_requests(records)
        copies = [_correlate_copy(forwards[copy], completions[copy], None, server.get(f'{request_id}.{copy}', []))
                  for copy in (1, 2)]
        return ({row['terminal'] for row in copies} == {'applied', 'duplicate'}
                and any(row['terminal'] == 'duplicate' and row['retries'] for row in copies))
    return False


class _Runtime:
    def __init__(self, directory, port, revision, tools):
        self.directory, self.port, self.revision = directory, port, revision
        self.tools = tools
        self.database_options = self._database_options()
        self.chrome = str(tools.chrome)
        self.pg = (str(tools.docker), 'exec', '-i', '-e', f'PGUSER={self.database_options["user"]}',
                   tools.postgres_container)
        self.path = os.pathsep.join(map(str, (Path(sys.executable).parent, tools.js_bin, tools.rtlcss_bin,
                                             tools.ffmpeg_bin, os.defpath)))
        self.prerequisites = _prerequisites(tools, self.path)
        self.browser = _dependencies(self.prerequisites, ('chrome', 'websocket-client'))
        self.native_browser = _dependencies(self.prerequisites, ('chrome-native', 'websocket-client'))
        self.installed_browser = _dependencies(self.prerequisites, ('chrome-installed', 'websocket-client'))
        self.count = 0

    def _database_options(self):
        config = configparser.ConfigParser(interpolation=None)
        try:
            with self.tools.odoo_config.open(encoding='utf-8') as source:
                config.read_file(source)
            options = config['options']
            _require(options['db_host'] == '127.0.0.1', 'Set db_host to 127.0.0.1 in the Odoo configuration.')
            port = int(options['db_port'])
            _require(1 <= port <= 65535, 'Set db_port to a number from 1 to 65535 in the Odoo configuration.')
            return {'host': options['db_host'], 'port': port, 'user': options['db_user'],
                    'password': options['db_password']}
        except (OSError, KeyError, ValueError, configparser.Error):
            message = 'Provide a readable Odoo configuration with db_host, db_port, db_user and db_password.'
            raise EvidenceFailure(message) from None

    @contextmanager
    def fixtures(self, label, *, webhook=False, environment=None):
        env = {'ODOO_BROWSER_BIN': str(self.tools.chrome_native), 'CI': 'true', 'HOME': str(self.directory),
               'PATH': self.path, 'NODE_PATH': str(self.tools.js_bin.parent), 'GIT_OPTIONAL_LOCKS': '0'} | (environment or {})
        with tempfile.TemporaryDirectory(dir=self.directory, prefix='.tmp-') as tmp:
            fd = os.open(tmp, os.O_RDONLY | os.O_DIRECTORY)
            try:
                # Chrome's Unix socket must fit even when the scratch path is long.
                env['TMPDIR'] = f'/proc/{os.getpid()}/fd/{fd}'
                with GateFixtures(self.directory / label, _REPOSITORY, http_port=self.port, pg_command=self.pg,
                                  pg_port=self.database_options['port'], environment=env,
                                  webhook_port=self.port + 8 if webhook else None,
                                  odoo_options=('-c', str(self.tools.odoo_config), '--no-database-list',
                                                f'--gevent-port={self.port + 1}')) as fixtures:
                    yield fixtures
            finally:
                os.close(fd)

    def observer(self, fixtures, database):
        return PgObserver(database.name, database_oid=fixtures._oids[database.name], **self.database_options)

    def target_directory(self, fixtures, label):
        self.count += 1
        directory = fixtures.run_dir / f'{self.count:04}-{label}'
        directory.mkdir(mode=0o700)
        return directory

    def target(self, fixtures, database, label, *, branch=True, sql=False, source=None, peers=(), directory=None):
        if directory is None:
            directory = self.target_directory(fixtures, label)
        source = source or (fixtures.repository if branch else fixtures.export_pin())
        target = _Target(fixtures, database, self.observer(fixtures, database), source, directory, sql=sql, peers=peers,
                         pg_logs=(self.tools.docker, self.tools.postgres_container), pg_user=self.database_options['user'])
        _write(directory / 'target.json', {'database': database.name, 'oid': fixtures._oids[database.name],
                                          'revision': self.revision if branch else PIN, 'fixture': asdict(database.spec),
                                          'modules': database.evidence['modules']['installed']})
        return target

    def upgrade(self, fixtures, database, directory, *, source=None, business_clock=None):
        command = fixtures.odoo_command(database.name, '-u', 'crm', '--stop-after-init', '--no-http',
                                        source=source or fixtures.repository)
        if business_clock is not None:
            python, no_bytecode, entry, *arguments = command
            command = [python, no_bytecode, '-c', _FIXTURE_BUSINESS_CLOCK, entry, business_clock, *arguments]
        path = directory / 'upgrade.json'
        evidence = {'argv': command, 'cwd': str(directory), 'log': 'upgrade.log'}
        if business_clock is not None:
            evidence['business_clock'] = business_clock
        _write(path, evidence)
        try:
            with (directory / evidence['log']).open('xb') as log:
                result = subprocess.run(command, cwd=directory, env=fixtures.environment, stdin=subprocess.DEVNULL,
                                        stdout=log, stderr=subprocess.STDOUT, timeout=300, check=False)
        except (OSError, subprocess.TimeoutExpired) as error:
            _write(path, evidence | {'exit': None, 'error': type(error).__name__})
            raise
        _write(path, evidence | {'exit': result.returncode})
        result.check_returncode()

    def restore(self, fixtures, dump, *, cancelled=None, label=None, restore_record=None):
        return fixtures.restore(dump, label or f'target_{self.count + 1}', cancelled=cancelled,
                                restore_record=restore_record)

    @staticmethod
    def release(fixtures, database, original=None):
        fixtures.release(database, original=sys.exception() if original is None else original)

    def chrome_session(self, target, viewport, origin, *, installed=False, full_raster=False):
        profile = target.directory / 'profile'
        chrome = self.tools.chrome_installed if installed else self.chrome
        return ChromeSession(origin, target.directory, profile=profile, chrome=chrome, viewport=viewport,
                             full_raster=full_raster)

    @staticmethod
    def browser_evidence(target):
        _write(target.directory / 'browser.json', target.chrome.metadata())
        _write(target.directory / 'network.json', target.chrome.network_records())

    @contextmanager
    def direct_browser(self, target, viewport, *, stage=None, full_raster=False):
        try:
            if stage is not None:
                stage('server')
            try:
                target.start()
            except EvidenceFailure as error:
                if stage is None:
                    raise
                raise ParitySetupFailure(str(error)) from error
            if stage is not None:
                stage('browser')
            target.chrome = self.chrome_session(target, viewport, target.origin, full_raster=full_raster)
            try:
                with target.chrome as chrome:
                    try:
                        yield chrome
                    finally:
                        with _browser_cleanup('Writing Chrome evidence'):
                            self.browser_evidence(target)
            finally:
                if stage is not None and not (target.directory / 'browser.json').is_file():
                    with _browser_cleanup('Writing Chrome startup evidence'):
                        self.browser_evidence(target)
        finally:
            try:
                with _browser_cleanup('Stopping the fixture server'):
                    target.stop()
            finally:
                with _browser_cleanup('Removing the Chrome profile'):
                    self.remove_profile(target)

    @asynccontextmanager
    async def linked_browser(self, target, viewport, *, installed=False, observe_attempts=False):
        try:
            await target.start_server()
            async with FixtureProxy(target.fixtures.http_port, listen_port=self.port + 6,
                                    observe_attempts=observe_attempts) as proxy:
                target.proxy = proxy
                target.chrome = self.chrome_session(target, viewport, proxy.url, installed=installed)
                try:
                    await _owned_thread(target.chrome.start)
                    yield target
                finally:
                    try:
                        with _browser_cleanup('Closing Chrome'):
                            await _owned_thread(target.chrome.close)
                        with _browser_cleanup('Writing Chrome evidence'):
                            self.browser_evidence(target)
                    finally:
                        with _browser_cleanup('Writing proxy evidence'):
                            _write(target.directory / 'transport.json', [
                                asdict(event) | {'op': hashlib.sha256(event.op.encode()).hexdigest()} if event.op
                                else asdict(event) for event in proxy.events
                            ])
        finally:
            try:
                with _browser_cleanup('Stopping the fixture server'):
                    await target.stop_server()
            finally:
                with _browser_cleanup('Removing the Chrome profile'):
                    self.remove_profile(target)

    @asynccontextmanager
    async def second_browser(self, target):
        directory = target.directory / 'other-session'
        directory.mkdir(mode=0o700)
        chrome = ChromeSession(target.origin, directory, profile=directory / 'profile', chrome=self.chrome, viewport=DESKTOP)
        try:
            await _owned_thread(chrome.start)
            try:
                yield chrome
            finally:
                with _browser_cleanup('Writing Chrome evidence'):
                    _write(directory / 'network.json', await _owned_thread(chrome.network_records))
                    _write(directory / 'browser.json', chrome.metadata())
        finally:
            try:
                with _browser_cleanup('Closing Chrome'):
                    await _owned_thread(chrome.close)
            finally:
                if chrome.process is None and chrome.profile.is_dir():
                    with _browser_cleanup('Removing the Chrome profile'):
                        await _owned_thread(shutil.rmtree, chrome.profile)

    @staticmethod
    def remove_profile(target):
        if target.chrome is not None and target.chrome.process is None and target.chrome.profile.is_dir():
            shutil.rmtree(target.chrome.profile)

    def scenario_factory(self, fixtures, dump, *, installed=False, upgrade=True, observe_attempts=False):
        @asynccontextmanager
        async def open_target(label, *, arm, viewport, prepare_bundle=False):
            database = await _restore_fixture(self.restore, fixtures, dump)
            try:
                target = self.target(fixtures, database, label, branch=arm == 'branch')
                if upgrade and arm in ('branch', 'pin-a', 'pin-b'):
                    await _owned_thread(self.upgrade, fixtures, database, target.directory, source=target.source)
                if prepare_bundle:
                    await _prepare_backend_bundle(target)
                async with self.linked_browser(target, viewport, installed=installed,
                                               observe_attempts=observe_attempts) as browser_target:
                    yield browser_target
            finally:
                await _owned_thread(self.release, fixtures, database, sys.exception())
        return open_target

    @contextmanager
    def _comparison_seed(self, fixtures, dump, label, *, branch, upgrade, cancelled, business_clock=None):
        directory = self.target_directory(fixtures, label)
        database = self.restore(fixtures, dump, label=f'target_{self.count}', cancelled=cancelled)
        try:
            if upgrade:
                target = self.target(fixtures, database, label, branch=branch, directory=directory)
                self.upgrade(fixtures, database, directory, source=target.source, business_clock=business_clock)
                snapshot = fixtures.snapshot(database, source=target.source)
                if database.spec.skip_auto_install:
                    _require(snapshot['modules']['installed'] == database.evidence['modules']['installed'],
                             'The deployed fixture did not retain its pinned module inventory.')
                revision = self.revision if branch else PIN
                database = replace(database, evidence=database.evidence | {'revision': revision, 'snapshot': snapshot})
            yield database, directory if upgrade else None
        finally:
            self.release(fixtures, database)

    def _comparison_dumps(self, fixtures, dump, label, *, upgrade_pin, prepare=None, cancelled=None, business_clock=None):
        with (self._comparison_seed(fixtures, dump, f'{label}-seed', branch=True, upgrade=True,
                                    cancelled=cancelled, business_clock=business_clock) as (branch, branch_dir),
              self._comparison_seed(fixtures, dump, f'{label}-pin-seed', branch=False, upgrade=upgrade_pin,
                                    cancelled=cancelled, business_clock=business_clock) as (pin, pin_dir)):
            if prepare is not None:
                prepare(branch)
                prepare(pin)
            fixtures.align_sequences(branch, pin)
            return {True: (fixtures.dump(branch), branch_dir), False: (fixtures.dump(pin), pin_dir)}

    async def primary_factory(self, fixtures, dump):
        cancelled = Event()
        dumps = await _owned_thread(self._comparison_dumps, fixtures, dump, 'primary', upgrade_pin=True,
                                    prepare=fixtures.clear_fixture_stage_starts,
                                    cancelled=cancelled, cancel=cancelled)
        open_branch = self.scenario_factory(fixtures, dumps[True][0], upgrade=False, observe_attempts=True)
        open_reference = self.scenario_factory(fixtures, dumps[False][0], upgrade=False)

        def open_target(label, *, arm, viewport, prepare_bundle=False):
            open_arm = open_branch if arm == 'branch' else open_reference
            return open_arm(label, arm=arm, viewport=viewport, prepare_bundle=prepare_bundle)

        return open_target

    @staticmethod
    def _swap_fixture_databases(fixtures, active, staged):
        fixtures._require_database(active)
        fixtures._require_database(staged)
        spare = f'{fixtures.namespace}_exchange'
        query = '''
            BEGIN;
            ALTER DATABASE :"fixture_db" RENAME TO :"spare";
            ALTER DATABASE :"staged" RENAME TO :"fixture_db";
            ALTER DATABASE :"spare" RENAME TO :"staged";
            COMMIT;
        '''
        fixtures._database_sql(active, query, '-v', f'staged={staged}', '-v', f'spare={spare}', cleanup=True)
        fixtures._oids[active], fixtures._oids[staged] = fixtures._oids[staged], fixtures._oids[active]

    @asynccontextmanager
    async def compatibility_server(self, target, reason, *, dump):
        fixtures, active = target.fixtures, target.database
        ready_command = target.command
        ready_oid = fixtures._oids[active.name]
        log_index = ready_command.index('--log-config')
        log_options = ready_command[log_index:log_index + 2]
        staged = None
        try:
            if reason == 'not_ready':
                staged = await _restore_fixture(fixtures.restore, dump, f'compat_{self.count}')
            await target.stop_server()
            if staged is not None:
                await _owned_thread(self._swap_fixture_databases, fixtures, active.name, staged.name)
            source = fixtures.repository if staged is not None else fixtures.export_pin()
            target.command = fixtures.odoo_command(active.name, *log_options, source=source)
            await target.start_server()
            yield self.observer(fixtures, active)
        finally:
            await target.stop_server()
            if staged is not None and fixtures._oids[active.name] != ready_oid:
                await _owned_thread(self._swap_fixture_databases, fixtures, active.name, staged.name)
            target.command = ready_command
            try:
                if staged is not None:
                    await _owned_thread(self.release, fixtures, staged, sys.exception())
            finally:
                await target.start_server()

    @staticmethod
    def _parity_fixture(fixtures, label, spec):
        seed = fixtures.build(label, spec)
        records = seed.records
        manager = records['users'][records['action_owners']['delete']]
        owner = records['users'][records['action_owners']['default']]
        domain = [('team_id', '=', records['teams'][0]), ('user_id', '=', owner),
                  ('id', 'not in', list(records['leads'].values()))]
        move = records['leads']['move']
        script = ('from collections import Counter\n'
                  'from datetime import timedelta\n'
                  'model_records = env["ir.model"].with_context(lang="en_US").search([])\n'
                  'model_names = Counter(model_records.mapped("name"))\n'
                  'for model in model_records:\n'
                  '    if model_names[model.name] > 1:\n'
                  '        model.name = f"{model.name} ({model.model})"\n'
                  'leads = env["crm.lead"].with_context(tracking_disable=True)\n'
                  f'cards = leads.search({domain!r}, order="id", limit=60)\n'
                  'assert len(cards) == 60, "The desktop manager needs 60 real opportunities."\n'
                  f'cards.write({{"user_id": {manager}}})\n'
                  f'lead = leads.browse({move})\n'
                  'lead.stage_id.rotting_threshold_days = 1\n'
                  'lead.date_last_stage_update = env.cr.now() - timedelta(days=3, hours=12)\n'
                  'assert lead.is_rotting, "The desktop fixture needs a stale opportunity."\n'
                  f'user = env["res.users"].browse({manager})\n'
                  'for member in user | env.ref("base.user_admin"):\n'
                  '    env["mail.presence"]._update_presence(member)\n'
                  'chat = user.with_user(user)._init_odoobot()\n'
                  'chat.self_member_id._mark_as_read(chat.message_ids[:1].id)\n'
                  'env.cr.commit()\n')
        command = fixtures.odoo_command(seed.name, shell=True)
        log_path = fixtures.run_dir / f'{label}-pipeline.log'
        with log_path.open('x', encoding='utf-8') as log:
            subprocess.run(command, cwd=fixtures.pinned_root, env=fixtures.environment, input=script,
                           text=True, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=90)
        evidence = seed.evidence | {'snapshot': fixtures.snapshot(seed),
                                    'desktop_pipeline': {'argv': command, 'log': log_path.name}}
        _write(fixtures.run_dir / f'{label}.json', evidence)
        return replace(seed, evidence=evidence)

    def parity(self):
        base = _git('merge-base', PIN, self.revision)
        feature_assets = set(_git('diff', '--name-only', base, '--').splitlines())
        upstream = set(_git('diff', '--name-only', base, PIN, '--').splitlines())
        for path in feature_assets & upstream:
            patch = subprocess.check_output(['git', 'diff', '--binary', base, PIN, '--', path], cwd=_REPOSITORY)
            contains_upstream = subprocess.run(['git', 'apply', '--reverse', '--check', '-'], cwd=_REPOSITORY,
                                               input=patch, capture_output=True, check=False)
            if contains_upstream.returncode:
                feature_assets.remove(path)
        with self.fixtures('parity', environment={'PYTHONHASHSEED': str(SEED)}) as fixtures:
            dumps, comparison_dumps, desktop_costs, clocks = {}, {}, {}, {}

            def fixture_dump(preset, spec):
                if preset not in dumps:
                    seed = self._parity_fixture(fixtures, f'{preset}_seed', spec)
                    dumps[preset] = fixtures.dump(seed)
                return dumps[preset]

            def desktop_probe(preset, dump):
                if preset not in desktop_costs:
                    desktop_costs[preset] = _p1_collect(
                        fixtures, preset, 'desktop', lambda: self.parity_desktop_costs(fixtures, dump, preset))
                return desktop_costs[preset]

            @contextmanager
            def opened_target(preset, arm, label, *, viewport, language, sql, attempt):
                branch = arm == 'branch'
                full_raster = attempt.get('capture', False) and not viewport.touch
                revision = self.revision if branch else PIN
                spec = FixtureSpec(preset=preset, size='large', seed=SEED)
                source = fixtures.repository if branch else fixtures.pinned_root
                directory = self.target_directory(fixtures, label)
                label_db = f'target_{self.count}'
                artifacts = {'attempt': 'attempt.json', 'target': 'target.json', 'server': 'commands.json',
                             'browser': 'browser.json', 'network': 'network.json', 'restore_record': 'restore.json',
                             'restore_log': 'restore.log', 'logging': 'logging.json', 'server_events': 'events.jsonl',
                             'server_sql_errors': 'sql-errors.jsonl'}
                if language != 'en':
                    artifacts.update(language='language.json', language_log='language.log')
                records = {name: str(directory / path) for name, path in artifacts.items()}
                records.update(seed=str(fixtures.run_dir / f'{preset}_seed.json'),
                               seed_log=str(fixtures.run_dir / f'{preset}_seed-install.log'),
                               seed_pipeline_log=str(fixtures.run_dir / f'{preset}_seed-pipeline.log'))
                attempt.update(pin=PIN, revision=revision, source=str(source), label=label, machine=self.directory.name,
                               viewport=[viewport.width, viewport.height], touch=viewport.touch, fixture_spec=asdict(spec),
                               commands=records, full_raster=full_raster)

                def stage(phase):
                    attempt['phase'] = phase
                    _write(directory / 'attempt.json', attempt)

                stage('fixture')
                dump = fixture_dump(preset, spec)
                if preset not in comparison_dumps:
                    seed_clock = datetime.now(UTC).replace(microsecond=0).isoformat()
                    comparison_dumps[preset] = self._comparison_dumps(
                        fixtures, dump, f'{preset}-parity', upgrade_pin=True, business_clock=seed_clock)
                deployed_dump, upgrade_dir = comparison_dumps[preset][branch]
                if upgrade_dir is not None:
                    records.update(upgrade=str(upgrade_dir / 'upgrade.json'), upgrade_log=str(upgrade_dir / 'upgrade.log'))
                costs = desktop_probe(preset, dump) if branch and not viewport.touch else None
                attempt.update(fixture=dump.name, deployed_fixture=deployed_dump.name, database=f'{fixtures.namespace}_{label_db}')
                stage('restore')
                database = self.restore(fixtures, deployed_dump, label=label_db, restore_record=directory / 'restore.json')
                try:
                    stage('target')
                    target = self.target(fixtures, database, label, branch=branch, sql=sql, directory=directory)
                    options = (*fixtures._odoo_options, '--workers=0', '--max-cron-threads=0', target.env['PGOPTIONS'])
                    attempt.update(server_options=options, modules=database.evidence['modules']['installed'])
                    if language != 'en':
                        stage('language')
                        self.install_language(target, language)
                    clock = None
                    if sql and not viewport.touch:
                        clock = clocks.setdefault(preset, datetime.now(UTC).replace(microsecond=0))
                    if clock is not None:
                        python, no_bytecode, entry, *arguments = target.command
                        target.command = [python, no_bytecode, '-c', _FIXTURE_BUSINESS_CLOCK, entry, clock.isoformat(), *arguments]
                        target.env.update(ODOO_P1_COMPARISON_KEY=_COMPARISON_KEY.hex(),
                                          ODOO_P1_HARNESS=str(Path(__file__).resolve().parent))
                        attempt['business_clock'] = clock.isoformat()
                    with self.direct_browser(target, viewport, stage=stage, full_raster=full_raster) as chrome:
                        if clock is not None:
                            offset = int((clock - datetime.now(UTC)).total_seconds() * 1000)
                            stage_clock = int(clock.timestamp() * 1000)
                            chrome._page_call('Page.addScriptToEvaluateOnNewDocument', {
                                'source': f'Date.now = ((now) => () => now() + ({offset}))(Date.now.bind(Date));'
                                          f'globalThis.__crmGateStageClock = {stage_clock};',
                            })
                        stage('runtime')
                        yield ParityTarget(fixtures, database, chrome, target.observer, target.sql_statements,
                                           revision, dump.name, options, self.directory.name, label,
                                           command_records=records, cost_probe=(lambda: costs) if costs is not None else None,
                                           feature_assets=frozenset(feature_assets) if branch else frozenset())
                finally:
                    self.release(fixtures, database)

            def open_target(preset, arm, round, sample, *, dark, language, attempt=None):
                label = f'{preset}-{arm}-{round}-{sample}-{language}-{"dark" if dark else "light"}'
                if attempt is None:
                    attempt = {'capture': True}
                return opened_target(preset, arm, label, viewport=replace(DESKTOP, dark=dark), language=language,
                                     sql=attempt['capture'], attempt=attempt)

            def phone_actions(preset):
                with opened_target(preset, 'branch', f'{preset}-phone-actions', viewport=MOBILE,
                                   language='en', sql=True, attempt={}) as target:
                    return measure_phone_costs(target, _Ui(target, MOBILE))

            def supplemental(preset):
                dump = fixture_dump(preset, FixtureSpec(preset=preset, size='large', seed=SEED))
                desktop = desktop_probe(preset, dump)
                phone = _p1_collect(fixtures, preset, 'phone', lambda: self.parity_phone_costs(fixtures, dump, preset))
                actions = _p1_collect(fixtures, preset, 'phone-actions', lambda: phone_actions(preset))
                return actions | desktop | phone | {
                    'evidence_files': {kind: str(fixtures.run_dir / f'{preset}-{kind}-costs.json')
                                       for kind in ('desktop', 'phone', 'phone-actions')},
                }

            return run_p1(fixtures.run_dir / 'results', open_target, seed=SEED, supplemental=supplemental)

    def _f10_archive(self, directory, archive):
        command = ['git', '--no-optional-locks', 'archive', self.revision]
        path = directory / 'archive.json'
        facts = {'argv': command, 'source': str(_REPOSITORY), 'archive': str(archive), 'revision': self.revision}
        _write(path, facts)
        with (directory / 'archive.log').open('xb') as log, subprocess.Popen(
                command, cwd=_REPOSITORY, stdout=subprocess.PIPE, stderr=log) as process:
            try:
                with process.stdout, tarfile.open(fileobj=process.stdout, mode='r|') as contents:
                    contents.extractall(archive, filter='data')
            finally:
                _write(path, facts | {'exit': process.wait()})
            subprocess.CompletedProcess(command, process.returncode).check_returncode()

    def _f10_export(self, fixtures, database, root, arm):
        for module in ('crm', 'web'):
            stem = fixtures.run_dir / f'{arm}-{module}'
            command = [sys.executable, '-B', str(root / 'odoo-bin'), 'i18n', 'export', '-c', str(self.tools.odoo_config),
                       '-d', database.name, '-o', str(stem.with_suffix('.pot')), module]
            _write(stem.with_suffix('.json'), {'argv': command, 'source': str(root), 'database': database.name})
            with stem.with_suffix('.log').open('xb') as log:
                result = subprocess.run(command, cwd=root, env=fixtures.environment, stdout=log,
                                        stderr=subprocess.STDOUT, timeout=180, check=False)
            _write(stem.with_suffix('.json'), {'argv': command, 'source': str(root), 'database': database.name,
                                              'exit': result.returncode})
            result.check_returncode()

    async def f10(self):
        if self.browser:
            return self.browser
        checks = {}
        with self.fixtures('f10') as fixtures, tempfile.TemporaryDirectory(dir=fixtures.run_dir, prefix='branch-') as export:
            archive = Path(export)
            await _owned_thread(self._f10_archive, fixtures.run_dir, archive)
            pin = await _owned_thread(fixtures.export_pin)
            seed = await _owned_thread(fixtures.build, 'theme_seed', FixtureSpec(preset='crm_only', size='focused', seed=SEED))
            dump = await _owned_thread(fixtures.dump, seed)
            await _owned_thread(self._f10_export, fixtures, seed, pin, 'pin')
            database = await _restore_fixture(self.restore, fixtures, dump)
            try:
                target = self.target(fixtures, database, 'export', source=archive)
                await _owned_thread(self.upgrade, fixtures, database, target.directory, source=archive)
                await _owned_thread(self._f10_export, fixtures, database, archive, 'branch')
            finally:
                await _owned_thread(self.release, fixtures, database)
            overlay, terms = _f10_catalog(fixtures.run_dir, archive)
            parity_modes = ((True, 'en_US'), (False, _F10_LANGUAGE), (True, _F10_LANGUAGE))
            _write(fixtures.run_dir / 'plan.json', {'revision': self.revision, 'pin': PIN, 'seed': SEED,
                                                  'modes': {name: asdict(view) for name, view in _F10_MODES.items()},
                                                  'language': _F10_LANGUAGE, 'contrast_minimum': 4.5,
                                                  'theme_input': 'Fixture QWeb context selects the native Odoo bundle.',
                                                  'parity_presets': CONFIGURATIONS, 'parity_modes': parity_modes,
                                                  'parity_arms': ('pin', 'aa', 'branch')})

            async def mode(name, viewport, language):
                database = await _restore_fixture(self.restore, fixtures, dump)
                try:
                    target = self.target(fixtures, database, name, source=archive)
                    await _owned_thread(self.upgrade, fixtures, database, target.directory, source=archive)
                    await _owned_thread(self.install_language, target, language, load=True, theme_fixture=True)
                    async with self.linked_browser(target, viewport) as live:
                        measurement = asyncio.create_task(_f10_mode(live, viewport, terms if language == _F10_LANGUAGE
                                                                     else {key: key for key in terms}, language=language))
                        try:
                            result = await asyncio.shield(measurement)
                        except asyncio.CancelledError:
                            await asyncio.gather(measurement, return_exceptions=True)
                            raise
                    return result
                finally:
                    await _owned_thread(self.release, fixtures, database)

            try:
                for name, viewport in _F10_MODES.items():
                    arabic = checks[name] = await _capture(lambda: mode(name, viewport, _F10_LANGUAGE))
                    control = checks[name + '-ltr'] = await _capture(lambda: mode(name + '-ltr', viewport, 'en_US'))
                    checks[name + '-mirror'] = _f10_mirroring(control, arabic)
                    if viewport.dark:
                        themes = [check.get('theme', {}) for check in (checks[name.removesuffix('-dark') + '-light'], arabic)]
                        colours = [(theme.get('bodyColour'), theme.get('bodyBackground')) for theme in themes]
                        verdict, reason = 'failed', 'The computed light and dark body colours were not distinct.'
                        if not all(all(pair) for pair in colours):
                            reason = 'The browser did not report both computed palettes.'
                        elif themes[1]['scheme'] != 'dark':
                            verdict, reason = 'unverified', 'The native dark bundle still renders a bright palette.'
                        elif colours[0] != colours[1]:
                            verdict, reason = 'passed', None
                        checks[name + '-palette'] = {'verdict': verdict, 'reason': reason, 'colours': colours}
                    _write(fixtures.run_dir / 'results.json', _group(checks))
            finally:
                overlay.unlink()
            for preset in CONFIGURATIONS:
                seed = await _owned_thread(fixtures.build, f'{preset}_render_seed', FixtureSpec(preset=preset, seed=SEED),
                                           render_seed=True)
                parity_dump = await _owned_thread(fixtures.dump, seed)
                for dark, language in parity_modes:
                    name = f'{preset}-{language}-{"dark" if dark else "light"}'
                    checks[name] = await _capture(lambda: _owned_thread(
                        self._f10_parity, fixtures, parity_dump, archive, name, dark, language))
                    _write(fixtures.run_dir / 'results.json', _group(checks))
        return _group(checks) | {'evidence': str(fixtures.run_dir)}

    def _f10_parity(self, fixtures, dump, archive, name, dark, language):
        captures = {}
        clock = datetime.now(UTC).replace(microsecond=0)
        for arm in ('pin', 'aa', 'branch'):
            database = self.restore(fixtures, dump)
            try:
                branch = arm == 'branch'
                target = self.target(fixtures, database, f'{name}-{arm}', branch=branch, source=archive if branch else None)
                if branch:
                    self.upgrade(fixtures, database, target.directory, source=archive)
                self.install_language(target, language, load=True, theme_fixture=True)
                python, no_bytecode, entry, *options = target.command
                target.command = [python, no_bytecode, '-c', _FIXTURE_BUSINESS_CLOCK, entry, clock.isoformat(), *options]
                # Web translation fallbacks depend on module set iteration order.
                target.env['PYTHONHASHSEED'] = str(SEED)
                with self.direct_browser(target, replace(DESKTOP, dark=dark), full_raster=True) as chrome:
                    captures[arm] = capture_theme_rendering(ParityTarget(
                        fixtures, database, chrome, target.observer, target.sql_statements,
                        self.revision if branch else PIN, dump.name, tuple(fixtures._odoo_options),
                        self.directory.name, name), dark, language, clock=clock)
            finally:
                self.release(fixtures, database)
        comparisons = fixtures.run_dir / name
        comparisons.mkdir(mode=0o700)
        return compare_theme_rendering(comparisons, captures) | {'clock': clock.isoformat()}

    def parity_desktop_costs(self, fixtures, dump, preset):
        database = self.restore(fixtures, dump)
        try:
            pin = self.target(fixtures, database, f'{preset}-cost-pin', branch=False)
            branch = self.target(fixtures, database, f'{preset}-cost-branch')
            chrome = self.chrome_session(pin, DESKTOP, pin.origin)
            pin.chrome = branch.chrome = chrome
            result = {}
            try:
                pin.start()
                with chrome:
                    _p1_install_menu_probe(chrome)
                    ui = _Ui(pin, DESKTOP)
                    with chrome.script_trace() as trace:
                        ui.login(database.records['action_owners']['default'])
                        ui.visible('.o_kanban_renderer')
                    result['pin_bundle'] = _p1_parse_bundle(trace, chrome.origin, _p1_bundle_requests(chrome))
                    result['pin_bundle_parse_ms'] = result['pin_bundle']['ms']
                    ui.pipeline()
                    result['pinned_menu'] = ui.wait('window.__crmGateMenu?.reads.find(read => read.hit)')
                pin.stop()
                self.upgrade(fixtures, database, branch.directory)
                with chrome:
                    # A restored page can consume the stale cache as soon as the branch is reachable.
                    for page in chrome.targets():
                        if page['kind'] == 'page' and page['attached'] and page['id'] != chrome.page:
                            chrome.close_tab(page['id'])
                    branch.start()
                    _p1_install_menu_probe(chrome)
                    ui = _Ui(branch, DESKTOP)
                    with chrome.script_trace() as trace:
                        ui.pipeline()
                    result['branch_bundle'] = _p1_parse_bundle(trace, chrome.origin, _p1_bundle_requests(chrome))
                    result['bundle_parse_ms'] = result['branch_bundle']['ms']
                    result.update(_p1_probe(lambda: _p1_menu_costs(ui), 'menu'))
                    result.update(_p1_probe(lambda: _p1_marker_costs(ui), 'markers'))
                return result
            finally:
                try:
                    _write(pin.directory / 'desktop-costs.json', result)
                    self.browser_evidence(pin)
                finally:
                    pin.stop()
                    branch.stop()
                    self.remove_profile(pin)
        finally:
            self.release(fixtures, database)

    def parity_phone_costs(self, fixtures, dump, preset):
        database = self.restore(fixtures, dump)
        try:
            target = self.target(fixtures, database, f'{preset}-cost-phone', sql=True)
            self.upgrade(fixtures, database, target.directory)
            with self.direct_browser(target, MOBILE):
                return _p1_phone_costs(target)
        finally:
            self.release(fixtures, database)

    @staticmethod
    def install_language(target, language, *, load=False, theme_fixture=False):
        uid = list(target.database.records['users'].values())
        activate = '_activate_and_install_lang' if load else '_activate_lang'
        script = (f'env["res.lang"].{activate}({language!r})\n'
                  f'env["res.users"].browse({uid!r}).write({{"lang": {language!r}}})\n')
        if theme_fixture:
            arch = '''<xpath expr="//t[@t-if=&quot;color_scheme == 'dark'&quot;]" position="before">
                <t t-set="color_scheme" t-value="request.httprequest.cookies.get('color_scheme', color_scheme)"/>
            </xpath>'''
            script += ('env["ir.ui.view"].create({"name": "CRM gate colour preference", "type": "qweb", '
                       f'"inherit_id": env.ref("web.webclient_bootstrap").id, "arch": {arch!r}}})\n')
        script += 'env.cr.commit()\n'
        command = target.fixtures.odoo_command(target.database.name, source=target.source, shell=True)
        _write(target.directory / 'language.json', {'language': language, 'argv': command})
        with (target.directory / 'language.log').open('xb') as log:
            subprocess.run(command, cwd=target.directory, env=target.env, stdout=log, stderr=subprocess.STDOUT,
                           input=script, text=True, check=True, timeout=90)

    def compare_upgrade(self):
        with self.fixtures('upgrade', environment={'PYTHONHASHSEED': str(SEED)}) as fixtures:
            seeds = {name: fixtures.build(f'{name}_seed', FixtureSpec(preset=name, size='large', seed=SEED))
                     for name in ('crm', 'dependents')}

            @contextmanager
            def smoke(database, evidence_dir):
                target = self.target(fixtures, database, 'upgrade-smoke')
                _write(evidence_dir / 'browser-evidence.json', {'directory': str(target.directory)})
                with self.direct_browser(target, DESKTOP) as chrome:
                    yield chrome

            return run_p2(fixtures.run_dir / 'results', fixtures, seeds, open_smoke=smoke,
                          observer=lambda database: self.observer(fixtures, database), smoke_prerequisite=self.browser)

    def compare_suites(self, *, cancelled=None):
        with self.fixtures('suites') as fixtures:
            lint = {name: self.prerequisites[name] for name in ('pylint', 'eslint')}
            return run_p3(fixtures.run_dir / 'results', fixtures, browser=self.native_browser, lint=lint, cancel=cancelled)


def _p1_probe(collect, name):
    try:
        return collect()
    except (AssertionError, LookupError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        frames = [f'{Path(frame.filename).name}:{frame.lineno} in {frame.name}' for frame in extract_tb(error.__traceback__)]
        return {f'{name}_error': {'reason': str(error), 'type': type(error).__name__, 'frames': frames}}


def _p1_collect(fixtures, preset, kind, collect):
    result = _p1_probe(collect, kind)
    _write(fixtures.run_dir / f'{preset}-{kind}-costs.json', result)
    return result


def _p1_install_menu_probe(chrome):
    chrome._page_call('Page.addScriptToEvaluateOnNewDocument', {'source': '''(() => {
        const record = window.__crmGateMenu = { reads: [], versionReads: [], writes: [], fetches: [],
            writeTransactions: 0, readinessRequests: 0, timeOrigin: performance.timeOrigin };
        const readyRequests = new WeakSet();
        const open = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, input, ...args) {
            const url = new URL(input, location.href);
            readyRequests.delete(this);
            if (url.origin === location.origin && url.pathname === "/crm/offline/ready") readyRequests.add(this);
            return open.call(this, method, input, ...args);
        };
        const send = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.send = function (...args) {
            if (readyRequests.has(this)) record.readinessRequests++;
            return send.apply(this, args);
        };
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (...args) {
            const start = performance.now();
            const request = get.apply(this, args);
            const tx = this.transaction;
            if (tx.db.name === "webclient_menu" && tx.mode === "readonly") {
                if (this.name === "menu") {
                    const read = { start };
                    record.reads.push(read);
                    tx.addEventListener("complete", () => {
                        Object.assign(read, { end: performance.now(), hit: request.result !== undefined });
                    }, { once: true });
                } else if (this.name === "__DBVersion__" && args[0] === "__version__") {
                    tx.addEventListener("complete", () => {
                        const expected = odoo.loader.modules.get("@web/session").session.registry_hash;
                        record.versionReads.push({ start, end: performance.now(), present: request.result !== undefined,
                            matches: request.result === expected });
                    }, { once: true });
                }
            }
            return request;
        };
        let decodedPayload;
        const transactions = new WeakMap();
        const committedStamps = [];
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function (...args) {
            const tx = transaction.apply(this, args);
            if (this.name === "webclient_menu" && tx.mode === "readwrite" && tx.objectStoreNames.contains("menu")) {
                record.writeTransactions++;
                const payloads = new Map();
                const stamps = new Map();
                transactions.set(tx, { payloads, stamps });
                tx.addEventListener("complete", event => {
                    if (!event.isTrusted) return;
                    const [key, matches] = payloads.size === 1 ? payloads.entries().next().value : [null, false];
                    const value = stamps.get(key);
                    const scoped = tx.objectStoreNames.length === 2 && value?.ownerVerified === true;
                    committedStamps.push(scoped ? { key, value } : null);
                    record.writes.push({ end: performance.now(), matches, scoped });
                });
            }
            return tx;
        };
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value, key) {
            const request = put.apply(this, arguments);
            const observed = transactions.get(this.transaction);
            if (observed && this.name === "__DBVersion__" && key !== "__version__") {
                observed.stamps.set(key, value);
            } else if (observed && this.name === "menu") {
                observed.payloads.set(key, typeof value === "string" && value === decodedPayload);
            }
            return request;
        };
        window.__crmGateMenuRow = async () => {
            const modules = odoo.loader.modules;
            const session = modules.get("@web/session").session;
            const scope = modules.get("@web/core/offline/offline_scope");
            const owner = await scope.getActiveOwner();
            if (owner?.state !== "active" || owner.db !== session.db ||
                owner.uid !== modules.get("@web/core/user").user.userId) return false;
            const debug = Boolean(odoo.debug);
            const key = scope.serializeOfflineMenuKey(debug, owner);
            if (committedStamps.some(stamp => stamp?.key !== key || stamp.value.epoch !== owner.epoch ||
                stamp.value.registryHash !== session.registry_hash)) return false;
            const { payload } = await scope.readOfflineMenuCache(debug, owner);
            return typeof payload === "string" && payload === decodedPayload;
        };
        const nativeMenus = new WeakMap();
        const fetch = window.fetch;
        window.fetch = function (input, options) {
            const request = fetch.apply(this, arguments);
            if (typeof input === "string" && (options?.method ?? "GET") === "GET") {
                const url = new URL(input, location.href);
                if (url.origin === location.origin && url.pathname === "/web/webclient/load_menus") {
                    const noStore = options?.cache === "no-store";
                    const ownerHeader = new Headers(options?.headers).has("X-Odoo-Menu-Owner");
                    request.then(response => {
                        if (!response.redirected && response.url === url.href) {
                            nativeMenus.set(response, { noStore, ownerHeader });
                        }
                    }, () => {});
                }
            }
            return request;
        };
        const json = Response.prototype.json;
        Response.prototype.json = function (...args) {
            const result = json.apply(this, args);
            const nativeMenu = nativeMenus.get(this);
            if (nativeMenu) {
                result.then(menus => {
                    if (Array.isArray(menus?.root?.children)) decodedPayload = JSON.stringify(menus);
                    record.fetches.push({
                        end: performance.now(), status: this.status, noStore: nativeMenu.noStore &&
                            (this.headers.get("Cache-Control") ?? "").split(",").some(value => value.trim() === "no-store"),
                        ownerHeader: nativeMenu.ownerHeader || this.headers.has("X-Odoo-Menu-Owner"),
                    });
                }, () => {});
            }
            return result;
        };
        const observer = new MutationObserver(() => {
            if (document.querySelector(".o_kanban_renderer")) {
                record.pipelineRendered = performance.now();
                observer.disconnect();
            }
        });
        observer.observe(document, { childList: true, subtree: true });
    })()'''})


def _p1_bundle_requests(chrome):
    return {row['request_id']: row['url']['path'] for row in chrome.network_records(target_type='page')
            if row['target'] == chrome.page and row['resource_type'] == 'Script' and row['state'] == 'finished'
            and isinstance(row['url'].get('path'), str)
            and re.fullmatch(r'/web/assets/[0-9a-f]+/web\.assets_web(?:_dark)?\.min\.js', row['url']['path'])}


def _p1_parse_bundle(trace, origin, requests):
    bundles, parses = [], []
    renderers = {(int(pid), path) for key, path in requests.items() if (pid := key.split('.')[0]).isdigit()}
    for row in trace:
        if row['ph'] != 'X' or not row.get('dur'):
            continue
        if row['name'] in ('V8.ParseProgram', 'V8.ParseFunction', 'v8.parseOnBackgroundParsing'):
            parses.append(row)
        data = row.get('args', {}).get('data', {})
        url = data.get('url', '')
        if url.startswith(origin + '/'):
            path = urlsplit(url).path
            if ((row['name'] == 'v8.parseOnBackground' and requests.get(data.get('requestId')) == path)
                    or (row['name'] == 'v8.compile' and (row['pid'], path) in renderers)):
                bundles.append(row)
    events = []
    for bundle in bundles:
        end = bundle['ts'] + bundle['dur']
        children = [parse for parse in parses if (parse['pid'], parse['tid']) == (bundle['pid'], bundle['tid'])
                    and bundle['ts'] <= parse['ts'] and parse['ts'] + parse['dur'] <= end]
        outer = []
        for parse in sorted(children, key=lambda row: (row['ts'], -row['dur'])):
            if not outer or parse['ts'] >= outer[-1]['ts'] + outer[-1]['dur']:
                outer.append(parse)
        events.extend({'event': row['name'], 'duration_us': row['dur'], 'thread_us': row.get('tdur'),
                       'timestamp_us': row['ts'], 'pid': row['pid'], 'tid': row['tid'],
                       'path': urlsplit(bundle['args']['data']['url']).path} for row in outer)
    events = list({(row['pid'], row['tid'], row['timestamp_us']): row for row in events}.values())
    return {'ms': sum(row['thread_us'] for row in events) / 1000
            if events and all(row['thread_us'] is not None for row in events) else None,
            'events': events, 'url_tagged_events': Counter(row['name'] for row in bundles)}


def _p1_menu_timing(ui):
    return ui.evaluate('''(async () => {
        await odoo.loadMenusPromise?.catch(() => null);
        return performance.getEntriesByType("resource")
            .filter(entry => new URL(entry.name).pathname === "/web/webclient/load_menus")
            .map(entry => ({ start: entry.startTime, end: entry.responseEnd, status: entry.responseStatus }));
    })()''')


@contextmanager
def _p1_watch_warm_menu(ui):
    script = ui.chrome._page_call('Page.addScriptToEvaluateOnNewDocument', {'source': r'''(() => {
        const record = window.__crmGateMenu;
        window.__crmGateObserveWarmMenu = (refresh, pendingSave) => {
            refresh.then(async () => {
                await pendingSave();
                record.warmRefresh = { end: performance.now() };
            }).catch(() => { record.warmRefresh = { error: "The warm refresh rejected." }; });
            return refresh;
        };
        function onAssignment(target, name, wrap) {
            Object.defineProperty(target, name, {
                configurable: true,
                set(value) {
                    Object.defineProperty(target, name, {
                        value: wrap(value), configurable: true, enumerable: true, writable: true,
                    });
                },
            });
        }
        onAssignment(window, "odoo", odoo => {
            onAssignment(odoo, "define", define => function (name, deps, factory, ...args) {
                if (name === "@web/webclient/menus/menu_service") {
                    odoo.define = define;
                    const source = factory.toString();
                    const call = /\bvoid\s+(updateMenus\(\{\s*cache\s*\}\))(?=\.catch\()/;
                    if (call.test(source)) {
                        const observed = source.replace(call,
                            "void window.__crmGateObserveWarmMenu($1, () => menuSave?.done)");
                        factory = new Function(`return (${observed});`)();
                    } else {
                        record.warmRefresh = { error: "The warm refresh call was not found." };
                    }
                }
                return define.call(this, name, deps, factory, ...args);
            });
            return odoo;
        });
    })()'''}, target=ui.tab)
    try:
        yield
    finally:
        ui.chrome._page_call('Page.removeScriptToEvaluateOnNewDocument', script, target=ui.tab)


def _p1_native_menu(ui, boot):
    timing = _p1_menu_timing(ui)
    row_matches = ui.evaluate('window.__crmGateMenuRow()')
    record = ui.evaluate('window.__crmGateMenu')
    _write(ui.target.directory / f'{boot}-menu-events.json', record | {'network': timing, 'rowMatches': row_matches})
    _require(len(timing) == len(record['fetches']) == 1 and timing[0]['status'] == 200
             and record['fetches'][0]['status'] == 200 and record['fetches'][0]['noStore']
             and not record['fetches'][0]['ownerHeader'],
             'Desktop did not decode exactly one native menu GET (HTTP 200, no-store, no owner header).')
    _require(not record['readinessRequests'], 'Healthy desktop requested CRM readiness.')
    _require(row_matches, 'The stored desktop menu row did not match the decoded native reply and active owner.')
    return record, timing


def _p1_menu_costs(ui):
    render = ui.wait('window.__crmGateMenu?.pipelineRendered')
    write = ui.wait('window.__crmGateMenu?.writes[0]')
    saved = write['end']
    record, timing = _p1_native_menu(ui, 'upgrade')
    decoded = record['fetches'][0]['end']
    _require(timing[0]['end'] <= decoded <= render,
             'The native menu reply did not decode before the pipeline rendered.')
    version_reads = [row for row in record['versionReads'] if row['end'] <= saved]
    _require(len(version_reads) == 1 and version_reads[0]['present'] and not version_reads[0]['matches'],
             'The upgraded boot did not see one stale menu cache version before saving.')
    version = version_reads[0]
    _require(not any(row['start'] <= saved for row in record['reads']),
             'The upgraded boot read a stale menu row before saving.')
    _require(record['writeTransactions'] == len(record['writes']) == 1
             and write['matches'] and write['scoped'] and decoded <= saved,
             'The upgraded boot did not commit one scoped menu write after decoding the native reply.')
    with _p1_watch_warm_menu(ui):
        ui.pipeline()
    hit = ui.wait(f"window.__crmGateMenu?.timeOrigin !== {record['timeOrigin']} && "
                  'window.__crmGateMenu?.pipelineRendered && window.__crmGateMenu.reads.find(read => read.hit)')
    try:
        refresh = ui.wait('window.__crmGateMenu?.warmRefresh')
    except TimeoutError as error:
        message = 'The warm native menu refresh did not settle.'
        raise TimeoutError(message) from error
    _require('end' in refresh, refresh.get('error'))
    warm, _ = _p1_native_menu(ui, 'warm')
    _require(not warm['writeTransactions'] and not warm['writes'], 'The warm boot rewrote an unchanged scoped menu row.')
    return {'changed_menu_fence_ms': saved - version['start'],
            'first_upgrade_menu_ms': decoded - timing[0]['start'], 'warm_menu': hit,
            'upgrade_menu': record | {'network': timing, 'write_committed_ms': saved,
                                      'wait_after_version_check_ms': saved - version['end']}}


def _p1_action(ui, action, selector):
    ui.evaluate(f'odoo.__WOWL_DEBUG__.root.env.services.action.doAction({json.dumps(action)}).then(() => true)')
    ui.visible(selector)


def _p1_form(ui, model, res_id):
    action = dict(type='ir.actions.act_window', res_model=model, res_id=res_id, views=[[False, 'form']], target='current')
    _p1_action(ui, action, '.o_form_view')


def _p1_marker_costs(ui):
    _require(ui.evaluate('odoo.__WOWL_DEBUG__.root.env.crmOffline.isDegraded() === false'),
             'The desktop marker probe did not start on a healthy tab.')
    ui.evaluate(r'''(() => {
        const service = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        const reads = window.__crmGateMarkerReads = {};
        const methods = ["isDegraded", "viewButtonMarker", "stageMarker", "quickAddMarker", "noteMarker",
                         "activityDoneMarker", "isDegradedCrmAction"];
        for (const method of methods) {
            const original = service[method];
            reads[method] = 0;
            Object.defineProperty(service, method, { get() {
                if (method !== 'isDegraded' || /\btemplate(?:_\w+)?\b/.test(new Error().stack.split('\n')[2])) {
                    reads[method]++;
                }
                return original;
            } });
        }
    })()''')

    def reads():
        return ui.evaluate('window.__crmGateMarkerReads')

    surfaces = {}
    _p1_form(ui, 'crm.lead', ui.records['leads']['activity'])
    ui.visible('.o-mail-ActivityList')
    collapsed = '.o-mail-ActivityList [data-icon=arrow_right]'
    if ui.evaluate(f'Boolean(document.querySelector({json.dumps(collapsed)}))'):
        ui.click(collapsed)
    ui.click('.o-mail-Activity-markDone')
    ui.visible('.o-mail-ActivityMarkAsDone')
    surfaces['lead_and_activity'] = reads()['isDegraded']
    ui.key('Escape')
    ui.click('.o-mail-Chatter-logNote')
    ui.visible('.o-mail-Composer')
    surfaces['composer'] = reads()['isDegraded'] - sum(surfaces.values())
    _p1_form(ui, 'res.partner', ui.records['partners']['sync'])
    ui.visible('.o-mail-Chatter-logNote')
    surfaces['contact'] = reads()['isDegraded'] - sum(surfaces.values())
    _p1_action(ui, 'crm.crm_lead_action_pipeline', '.o_kanban_renderer')
    counts = reads()
    surfaces['pipeline'] = counts['isDegraded'] - sum(surfaces.values())
    _write(ui.target.directory / 'desktop-marker-events.json', {'reads': counts, 'surfaces': surfaces})
    _require(all(count > 0 for count in surfaces.values()), 'The render probe missed a desktop marker surface.')
    _require(not any(count for name, count in counts.items() if name != 'isDegraded'),
             'A healthy desktop render reached an offline marker classifier.')
    return {'marker_property_reads': counts['isDegraded'], 'marker_reads_by_surface': surfaces}


def _p1_watch_phone(ui):
    ui.evaluate('''(() => {
        const started = new WeakMap();
        const commits = new Map();
        const attempts = [];
        let lastRequest;
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function (...args) {
            const start = performance.now();
            const tx = transaction.apply(this, args);
            if (this.name === "offline_queue" && tx.durability === "strict" && tx.objectStoreNames.contains("queue")) {
                started.set(tx, start);
            }
            return tx;
        };
        const add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function (entry, ...args) {
            const start = started.get(this.transaction);
            if (this.name === "queue" && start !== undefined) {
                this.transaction.addEventListener("complete", () => {
                    commits.set(entry.key, { start, end: performance.now() });
                }, { once: true });
            }
            return add.call(this, entry, ...args);
        };
        const xhrRoutes = new WeakMap();
        const open = XMLHttpRequest.prototype.open;
        const send = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (method, url, ...args) {
            const route = new URL(url, location.href);
            if (route.origin === location.origin && method === "POST" && /^\\/crm\\/offline\\/call_/.test(route.pathname)) {
                xhrRoutes.set(this, route.pathname);
            }
            return open.call(this, method, url, ...args);
        };
        XMLHttpRequest.prototype.send = function (body) {
            const route = xhrRoutes.get(this);
            if (route) {
                const request = JSON.parse(body);
                const key = request.params.offline.op;
                attempts.push({ key, route, commit: commits.get(key), sent: performance.now() });
                lastRequest = [route, request];
            }
            return send.call(this, body);
        };
        window.__crmGatePhone = { attempts, async repeat() {
            const [route, request] = lastRequest;
            request.params.offline.resend = true;
            request.params.offline.trace = {
                trace_id: crypto.randomUUID().replaceAll("-", ""),
                span_id: crypto.randomUUID().replaceAll("-", "").slice(0, 16),
            };
            const response = await fetch(route, { method: "POST", headers: { "Content-Type": "application/json" },
                                                 body: JSON.stringify(request) });
            const reply = await response.json();
            return response.ok && reply.result?.offline_applied?.key === request.params.offline.op;
        } };
    })()''')


_P1_OPERATION_LOOKUP = re.compile(r"select .* from crm_offline_operation where key\s*=\s*'([\da-f-]+)'\s*;?")
_P1_OPERATION_RESERVATION = re.compile(
    r"with reserved as\s*\(\s*insert into crm_offline_operation\s*\(\s*key\s*,.*?\)\s*"
    r"values\s*\(\s*'([\da-f-]+)'\s*,.*\)\s*on conflict\s*\(key\) do nothing returning id\s*\)\s*"
    r"select id\s*,\s*pg_try_advisory_xact_lock\s*\(\s*hashtextextended\s*"
    r"\(\s*'crm\.offline:([\da-f-]+)'\s*,\s*0\s*\)\s*\)\s*from reserved\s*;?",
)


def _p1_normalize_sql(sql):
    return ' '.join(sql.lower().replace('"', '').split())


def _p1_tag_sql(sql, *, duplicate):
    statement = _p1_normalize_sql(sql)
    if _P1_OPERATION_LOOKUP.fullmatch(statement):
        return 'operation_lookup'
    if _P1_OPERATION_RESERVATION.fullmatch(statement):
        return 'operation_reservation'
    if statement.startswith('insert into crm_offline_journal '):
        if 'on conflict (journal) do update' in statement:
            return 'journal_upsert'
        if 'on conflict (journal) do nothing' in statement:
            return 'journal_insert'
    if statement.startswith('insert into crm_offline_operation '):
        return 'operation_insert'
    if statement.startswith('select user_id, settled_through from crm_offline_journal where journal ='):
        if re.search(r'\bfor no key update\s*;?$', statement):
            return 'journal_fence'
    if re.fullmatch(r'select id from (?:crm_lead|res_partner) where .* for update\s*;?', statement):
        return 'record_lock'
    if statement.startswith('update crm_offline_operation set '):
        return {'confirmed_date': 'confirmation_update', 'duplicate_count': 'duplicate_update',
                'outcome': 'operation_result'}.get(statement.split()[3])
    if duplicate and re.match(r'select (?:crm_lead\.)?id from crm_lead\b.*\bwhere\b.*\bid\s*(?:=|in\b)', statement):
        return 'receipt_access_query'
    return None


def _p1_keyed_sql(rows, keys):
    active, by_key = {}, {key: [] for key in keys}
    for row in rows:
        pid, statement = row['backend'], row['statement']
        verb = statement.split(maxsplit=1)[0].casefold().rstrip(';') if statement.strip() else ''
        if verb in ('begin', 'start'):
            active[pid] = []
        if pid not in active:
            continue
        active[pid].append(statement)
        if re.fullmatch(r'(?:commit|rollback)\s*;?', statement.strip(), re.I):
            transaction = active.pop(pid)
            found = set()
            for query in transaction:
                normalized = _p1_normalize_sql(query)
                if match := _P1_OPERATION_LOOKUP.fullmatch(normalized) or _P1_OPERATION_RESERVATION.fullmatch(normalized):
                    found.update(match.groups())
            if len(found) == 1 and (key := found.pop()) in by_key:
                by_key[key].append({'backend': pid, 'transaction_end': verb, 'statements': transaction})
    return by_key


def _p1_phone_network(chrome):
    rows = chrome.network_records(target_type='page')
    ready = [row for row in rows if row['url'].get('path') == '/crm/offline/ready']
    prime = [row for row in rows if _prime(row)]
    boot_reads = ready + prime
    if not ready or len({row['url']['path'] for row in prime}) != 3:
        return None
    if any(row['state'] != 'finished' or row.get('status') != 200 or
           'result' not in row.get('body', {}).get('value', {}) for row in boot_reads):
        return None
    return ready, prime


def _p1_phone_submit(ui, kind, method, args, **kwargs):
    intent = json.dumps({'kind': kind, 'params': {'model': 'crm.lead', 'method': method, 'args': args, 'kwargs': kwargs}})
    _require(ui.evaluate(f'''(async () => {{
        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        const {{ user }} = odoo.loader.modules.get("@web/core/user");
        const {{ submitCrmOperation }} = odoo.loader.modules.get("@crm/offline/crm_keyed_orm");
        const intent = {intent};
        intent.params.kwargs.context = user.context;
        return (await submitCrmOperation(crm, crm.offline, intent)).applied === true;
    }})()'''), f'The phone did not apply {method} through the production keyed transport.')


def _p1_phone_costs(target):
    ui = _Ui(target, MOBILE)
    ui.login(ui.records['action_owners']['default'], redirect='/odoo/action-mail.action_discuss')
    ui.ready()
    ui.wait('odoo.__WOWL_DEBUG__.root.env.crmOffline.canCapture()')
    _p1_action(ui, 'crm.crm_lead_action_pipeline', '.o_kanban_renderer')
    deadline = time.monotonic() + 25
    while (network := _p1_phone_network(target.chrome)) is None:
        _require(time.monotonic() < deadline, 'The phone boot did not expose readiness and the three priming reads.')
        time.sleep(.05)
    ready, prime = network
    return {'phone_readiness_requests': len(ready), 'phone_priming_requests': len(prime),
            'phone_boot_routes': [row['url']['path'] for row in ready + prime]} | _p1_probe(lambda: _p1_guard_costs(ui), 'guard')


def _p1_guard_costs(ui):
    target = ui.target
    _p1_watch_phone(ui)
    leads = [ui.records['leads']['won']]
    _p1_form(ui, 'crm.lead', leads[0])
    _p1_phone_submit(ui, 'call_kw', 'web_save', [leads, {'name': 'P1 phone measured edit'}], specification={})
    _p1_phone_submit(ui, 'call_button', 'action_set_won_rainbowman', [leads])
    attempts = ui.evaluate('window.__crmGatePhone.attempts')
    _require(len(attempts) == 2 and len({attempt['key'] for attempt in attempts}) == 2 and
             all(a.get('commit') and a['commit']['start'] <= a['commit']['end'] <= a['sent'] for a in attempts),
             'The two protected actions did not each dispatch after their own strict transaction completed.')
    _require(ui.evaluate('window.__crmGatePhone.repeat()'), 'The repeated key did not return a duplicate receipt.')
    keys = [attempt['key'] for attempt in attempts]
    ledger = {row['key']: row for row in target.observer.ledger(keys=keys)}
    _require(ledger.keys() == set(keys) and all(row['outcome'] == 'applied' for row in ledger.values()) and
             [ledger[key]['duplicate_count'] for key in keys] == [0, 1],
             'Committed rows did not corroborate the two applies and one duplicate receipt.')
    log = target.sql_log()
    catalog = [row for row in log if 'FROM pg_class c' in row['statement'] and
               re.search(r"c\.relname IN \('crm_offline_(?:journal|operation)'\)", row['statement'])]
    transactions = _p1_keyed_sql(log, keys)
    _write(target.directory / 'guard-sql.json', {'readiness_catalog': catalog, 'keyed_transactions': transactions})
    _require(len(catalog) == 2 and [len(transactions[k]) for k in keys] == [1, 2] and
             all(tx['transaction_end'] == 'commit' for group in transactions.values() for tx in group),
             'PostgreSQL did not expose the two table checks and one committed transaction per named attempt.')
    measured = []
    for index, attempt in enumerate(attempts):
        for turn, tx in enumerate(transactions[attempt['key']]):
            duplicate = bool(turn)
            counts = Counter(tag for sql in tx['statements'] if (tag := _p1_tag_sql(sql, duplicate=duplicate)))
            required = {'journal_fence', 'operation_lookup'}
            forbidden = {'operation_insert'}
            if duplicate:
                required |= {'duplicate_update', 'receipt_access_query'}
                forbidden |= {'operation_reservation', 'journal_insert', 'operation_result'}
            else:
                required.add('operation_reservation')
                required |= {'record_lock', 'journal_upsert', 'confirmation_update'} if index else {'journal_insert'}
                forbidden.add('duplicate_update')
            missing, unexpected = sorted(required - counts.keys()), sorted(forbidden & counts.keys())
            _require(not missing and not unexpected,
                     f'Phone SQL for {attempt["route"]} (duplicate={duplicate}): missing {missing}; unexpected {unexpected}.')
            measured.append({'key': attempt['key'], 'route': attempt['route'], 'duplicate': duplicate,
                             'backend': tx['backend'], 'guard_statements': dict(counts),
                             'transaction_statements': len(tx['statements'])})
    intake = [{'key': a['key'], 'route': a['route'], 'transaction_ms': a['commit']['end'] - a['commit']['start'],
               'commit_before_send_ms': a['sent'] - a['commit']['end']} for a in attempts]
    return {'phone_strict_intake_ms': sum(row['transaction_ms'] for row in intake) / len(intake),
            'phone_guard_statements': sum(sum(row['guard_statements'].values()) for row in measured),
            'phone_attempts': measured, 'strict_intakes': intake, 'readiness_catalog_queries': len(catalog),
            'guard_sql_evidence': str(target.directory / 'guard-sql.json')}


async def _prepare_backend_bundle(target):
    statement = ("attachment = env['ir.qweb']._get_asset_bundle('web.assets_web', css=False).js()\n"
                 "if not attachment.file_size:\n"
                 "    raise RuntimeError('The backend JavaScript bundle is empty.')\n"
                 "env.cr.commit()\n")
    cancelled = Event()
    _, command = await _owned_thread(
        _run_command, target.directory, target.fixtures, 'prepare-backend-js', target.source, target.database.name,
        ('--no-http',), statement=statement, native_limit=(_NATIVE_TIMEOUT, cancelled), cancel=cancelled)
    _require(command['exit'] == 0 and not command['errors'],
             'Could not prepare the backend JavaScript bundle. See prepare-backend-js-outcome.json.')


def _native_tests(fixtures, database, directory, selectors, *, upgrade, cancelled):
    tags = ','.join(f'-/crm:{selector[1:]}' if selector.startswith('-') else f'/crm:{selector}'
                    for selector in selectors)
    args = ('--test-enable', '--stop-after-init', '--log-level=test', '--test-tags', tags)
    if upgrade:
        args = ('-u', 'crm', *args)
    rows, command = _run_command(directory, fixtures, 'native', fixtures.repository, database.name, args,
                                 native_limit=(_NATIVE_TIMEOUT, cancelled))
    results = _python_evidence(rows)
    command['errors'] += _native_completion(rows, command, database.name, len(results['collected']), results['failures'])
    _write(directory / 'native-outcome.json', command)
    cases = results['cases']
    counts = Counter(case['result'] for case in cases.values())
    errors = [*command['errors'], *results['errors']]
    included = {selector for selector in selectors if not selector.startswith('-')}
    excluded = {selector[1:] for selector in selectors if selector.startswith('-')}
    covered = set()
    for case in results['collected']:
        method = case.rsplit(':', 1)[-1]
        names = {method, method.split('.', 1)[0]}
        matches = names & included
        if not matches or names & excluded:
            errors.append(f'Unexpected native test: {case}.')
        covered.update(matches)
    if missing := sorted(included - covered):
        errors.append(f'Native test selectors did not run: {", ".join(missing)}.')
    verdict = ('failed' if command['exit'] or counts['failed'] else
               'unverified' if errors or not counts['passed'] else 'skipped' if counts['skipped'] else 'passed')
    return {'verdict': verdict, 'counts': dict(counts), 'cases': cases, 'errors': errors, 'command': command}


def _guard_envelope(target, uid, registry_hash):
    return {'v': 1, 'op': str(uuid4()), 'owner': f'{target.database.name}:{uid}', 'journal': str(uuid4()),
            'seq': 1, 'settled': 0, 'time': time.time_ns() // 1_000_000, 'resend': False,
            'intake': 'online', 'ready': registry_hash, 'trace': {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]}}


def _test_guard(target, expected):
    opener, uid = _authenticated(target)

    def rpc(path, params):
        return _json_rpc(opener, target.origin, path, params)

    stage = _stage_id(target)
    _require(stage != target.database.records['stages']['qualified'], 'The fixture lead is already in the target stage.')
    ready_status, readiness = rpc('/crm/offline/ready', {'owner': f'{target.database.name}:{uid}'})
    ready = readiness.get('result', {})
    command = {'model': 'crm.lead', 'method': 'web_save',
               'args': [[target.database.records['leads']['stage']],
                        {'stage_id': target.database.records['stages']['qualified']}],
               'kwargs': {'specification': {}}}
    envelope = _guard_envelope(target, uid, ready.get('registry_hash') or 'guard-absent')
    key = envelope['op']

    def request(**changes):
        status, body = rpc(_STAGE.route, command | {'offline': envelope | changes})
        if status != 200:
            return status
        error = body.get('error', {}).get('data', {})
        if error.get('name', '').endswith('.OfflineGuardUnavailable'):
            return error.get('message')
        return 'applied' if isinstance(body.get('result'), list) else 'unexpected response'

    if expected == 'ready':
        _require(ready_status == 200 and ready.get('ready') is True and target.observer.readiness()['ready'],
                 'The upgraded guard did not report ready with both committed tables.')
        _require(request(ready='wrong-registry') == request(v=2147483647) == 'changed',
                 'The guard did not refuse a changed registry or unknown protocol.')
        _require(not target.observer.ledger(keys=[key]) and _stage_id(target) == stage,
                 'A refused dispatch changed the fixture.')
        _require(request() == 'applied' and _stage_id(target) == command['args'][1]['stage_id'],
                 'The ready guard did not commit the requested stage change.')
        rows = target.observer.ledger(keys=[key])
        _require(len(rows) == 1 and rows[0]['outcome'] == 'applied' and rows[0]['user_id'] == uid,
                 'The ready guard did not commit one operation for the authenticated fixture user.')
    else:
        guard_result = request()
        _require(guard_result == expected, 'An unavailable guard returned the wrong response.')
        _require(not any(target.observer.readiness()['tables'].values()) and _stage_id(target) == stage,
                 'A dispatch without the guard schema changed the fixture.')
        _require(ready_status == 404 if expected == 404 else ready.get('ready') is False,
                 'Readiness did not distinguish the pinned and not-yet-upgraded servers.')
    return {'verdict': 'passed', 'expected': expected, 'readiness_http': ready_status, 'ready': ready.get('ready'),
            'guard_attempts_only': True}


def _test_sms_refusals(target):
    opener, uid = _authenticated(target)
    records = target.database.records
    owner = f'{target.database.name}:{uid}'
    status, report = _json_rpc(opener, target.origin, '/crm/offline/ready', {'owner': owner})
    ready = report.get('result', {})
    _require(status == 200 and ready.get('ready') is True and target.observer.readiness()['ready']
             and 'sms' in target.database.evidence['modules']['installed']
             and not {'crm.lead.web_save:field:stage_id', 'crm.lead.message_post', 'mail.activity.action_feedback'}
             .intersection(ready['unsafe_paths']), 'The mixed registry blocked proven non-SMS operations.')
    leads = records['leads']
    context = {'allowed_company_ids': records['companies'][:2]}
    note = {'thread_model': 'crm.lead', 'thread_id': leads['note'], 'context': context,
            'post_data': {'subtype_xmlid': 'mail.mt_note', 'body': 'Offline SMS boundary note'}}
    envelope = _guard_envelope(target, uid, ready['registry_hash'])
    key = envelope['op']
    sample = partial(target.observer.business_snapshot, [leads['note']])
    before = sample()
    deliveries = target.fixtures.webhook.count
    status, reply = _json_rpc(opener, target.origin, '/crm/offline/message_post', {
        **note, 'post_data': dict(note['post_data'], message_type='sms'), 'offline': envelope,
    })
    error = reply.get('error', {}).get('data', {})
    proof = error.get('context', {}).get('offline_refusal')
    _require(status == 200 and error.get('name') == 'odoo.addons.crm.controllers.offline.OfflineOperationRefused'
             and error.get('message') == 'unsupported' and proof == {'key': key, 'code': 'unsupported', 'replay': False},
             'The text-note guard did not refuse the SMS variant.')
    rows = target.observer.ledger(keys=[key])
    _require(len(rows) == 1 and rows[0]['user_id'] == uid and rows[0]['journal'] == envelope['journal']
             and rows[0]['sequence'] == envelope['seq'] and rows[0]['outcome'] == 'rejected'
             and rows[0]['rejection_code'] == 'OfflineOperationRefused:unsupported',
             'The guard did not commit the refusal for the submitted journal position.')
    _require(sample() == before and target.fixtures.webhook.count == deliveries,
             'The SMS refusal changed committed business state or triggered a webhook.')
    return {'verdict': 'passed', 'unsafe_paths': ready['unsafe_paths'], 'cases': {
        'sms_note': {'status': status, 'outcome': rows[0]['outcome'], 'proof': proof, 'business_unchanged': True},
    }}


def _test_isolated_chatter(target):
    observer = target.observer
    modules = observer.installed_modules()
    _require('crm_sms' not in modules, 'Chatter commits need the isolated fixture without the CRM SMS add-on.')
    opener, uid = _authenticated(target)
    owner = f'{target.database.name}:{uid}'
    status, report = _json_rpc(opener, target.origin, '/crm/offline/ready', {'owner': owner})
    ready = report.get('result', {})
    _require(status == 200 and ready.get('ready') is True and observer.readiness()['ready'],
             'The isolated fixture did not report a ready guard with both committed tables.')
    records = target.database.records
    leads = records['leads']
    activity_id = records['activities']['activity']
    author = observer.user_partner(uid)
    context = {'allowed_company_ids': records['companies'][:2]}
    note, feedback = 'Offline Gate text note', 'Offline Gate activity feedback'
    actions = (
        ('text_note', leads['note'], note, '/crm/offline/message_post', {
            'thread_model': 'crm.lead', 'thread_id': leads['note'], 'context': context,
            'post_data': {'subtype_xmlid': 'mail.mt_note', 'body': note},
        }),
        ('activity_feedback', leads['activity'], feedback, '/crm/offline/call_kw/mail.activity/action_feedback', {
            'model': 'mail.activity', 'method': 'action_feedback', 'args': [[activity_id]],
            'kwargs': {'context': context, 'feedback': feedback},
        }),
    )
    cases = {}
    for name, lead_id, text, route, params in actions:
        marks_done = name == 'activity_feedback'
        sample = partial(observer.business_snapshot, [lead_id])
        before = sample()
        if marks_done:
            initial = next((row for row in before['rows']['mail_activity'] if row['id'] == activity_id), None)
            _require(initial and initial['active'] is True and not initial['date_done']
                     and initial['res_id'] == lead_id and initial['user_id'] == uid,
                     'The fixture activity is not open and assigned to the signed-in user.')
        envelope = _guard_envelope(target, uid, ready['registry_hash']) | {'intake': 'offline'}
        key = envelope['op']
        status, reply = _json_rpc(opener, target.origin, route, params | {'offline': envelope})
        result = reply.get('result')
        message_id = result.get('message_id') if isinstance(result, dict) and not marks_done else result
        _require(status == 200 and 'error' not in reply and type(message_id) is int and message_id > 0,
                 f'{name} did not return a new message ID.')
        committed = sample()
        old_ids = {row['id'] for row in before['rows']['mail_message']}
        messages = [row for row in committed['rows']['mail_message'] if row['id'] not in old_ids]
        _require(len(messages) == 1 and len(committed['rows']['mail_message']) == len(old_ids) + 1,
                 f'{name} did not add exactly one committed message.')
        message = messages[0]
        _require(message['id'] == message_id and message['author_id'] == author and message['res_id'] == lead_id
                 and text in (message['body'] or ''), f'{name} committed the wrong message, author, or text.')
        if marks_done:
            terminal = next((row for row in committed['rows']['mail_activity'] if row['id'] == activity_id), None)
            _require(terminal and terminal['active'] is False and terminal['date_done']
                     and terminal['feedback'] == feedback and message['mail_activity_type_id'] == initial['activity_type_id'],
                     'The activity did not commit as done with its feedback.')
        ids = {'mail.message': [message_id]}
        rows = observer.ledger(keys=[key])
        _require(len(rows) == 1 and rows[0]['user_id'] == uid and rows[0]['journal'] == envelope['journal']
                 and rows[0]['sequence'] == envelope['seq'] and rows[0]['outcome'] == 'applied'
                 and rows[0]['res_ids'] == ids and rows[0]['duplicate_count'] == 0,
                 f'{name} did not commit one applied ledger row for its message.')
        deliveries = target.fixtures.webhook.count
        trace = envelope['trace'] | {'span_id': uuid4().hex[:16]}
        status, reply = _json_rpc(opener, target.origin, route, params | {'offline': envelope | {'resend': True, 'trace': trace}})
        _require(status == 200 and 'error' not in reply
                 and reply.get('result') == {'offline_applied': {'key': key, 'res_ids': ids, 'withheld': False}},
                 f'{name} did not return the same-key receipt for its committed message.')
        replayed = observer.ledger(keys=[key])
        _require(len(replayed) == 1 and replayed[0]['duplicate_count'] == 1 and replayed[0]['last_duplicate_date']
                 and all(replayed[0][field] == rows[0][field]
                         for field in ('id', 'user_id', 'journal', 'sequence', 'outcome', 'res_ids')),
                 f'{name} did not record one duplicate on the original ledger row.')
        _require(sample() == committed and target.fixtures.webhook.count == deliveries,
                 f'{name} replay changed committed business state or triggered a webhook.')
        cases[name] = {'committed_operations': len(rows), 'committed_messages': len(messages), 'author_verified': True,
                       'same_key_receipts': 1, 'committed_duplicates': replayed[0]['duplicate_count'],
                       'business_unchanged_on_replay': True}
        if marks_done:
            cases[name]['activity_done_with_feedback'] = True
    return {'verdict': 'passed', 'stock_sms_installed': 'sms' in modules, 'crm_sms_installed': False, 'cases': cases}


def _checkpoint_guard(runtime, fixtures, dump, label, check, *, branch=True, upgrade=False):
    database = runtime.restore(fixtures, dump)
    try:
        target = runtime.target(fixtures, database, label, branch=branch)
        try:
            if upgrade:
                runtime.upgrade(fixtures, database, target.directory)
            target.start()
            result = check(target)
            _write(target.directory / 'guard-check.json', result)
            return result
        finally:
            target.stop()
    finally:
        runtime.release(fixtures, database)


async def _checkpoint_native(runtime, fixtures, dump, label, selectors):
    cancelled = Event()
    database = await _restore_fixture(runtime.restore, fixtures, dump)
    try:
        directory = fixtures.run_dir / f'checkpoint-{label}-native'
        directory.mkdir(mode=0o700)
        return await _owned_thread(_native_tests, fixtures, database, directory, selectors, upgrade=True,
                                   cancelled=cancelled, cancel=cancelled)
    finally:
        await _owned_thread(runtime.release, fixtures, database)


async def _checkpoint_a_native(runtime, fixtures, mixed_dump, enrichment_dump):
    profiles = {}
    for profile, dump in (('mixed', mixed_dump), ('enrichment', enrichment_dump)):
        profiles[profile] = await _checkpoint_native(runtime, fixtures, dump, f'a-{profile}', _A)
    mixed, enrichment = profiles.values()
    result = {'profiles': profiles}
    if any(run['verdict'] == 'failed' for run in profiles.values()):
        return result | {'verdict': 'failed'}
    if (any(run['verdict'] not in ('passed', 'skipped') for run in profiles.values())
            or mixed['cases'].keys() != enrichment['cases'].keys()):
        return result | {'verdict': 'unverified', 'reason': 'Native registry runs did not cover the same cases.'}
    uncovered = sorted(case for case in mixed['cases']
                       if all(run['cases'][case]['result'] != 'passed' for run in profiles.values()))
    return result | {'verdict': 'skipped', 'uncovered': uncovered} if uncovered else result | {'verdict': 'passed'}


async def _checkpoint_a(runtime, fixtures, mixed_dump, isolated_dump, enrichment_dump, report):
    controls = {'pin': 404, 'before-update': 'not_ready', 'upgraded': 'ready'}
    results = dict.fromkeys(('server_only', *controls), _blocked('This server check has not started.'))
    await _record_check(results, 'server_only', lambda: _checkpoint_a_native(runtime, fixtures, mixed_dump, enrichment_dump), report)
    for label, expected in controls.items():
        await _record_check(results, label, lambda: _owned_thread(
            _checkpoint_guard, runtime, fixtures, isolated_dump, label, partial(_test_guard, expected=expected),
            branch=label != 'pin', upgrade=label == 'upgraded'), report)
    return _group(results)


def _watch_strict_intake(ui):
    return ui.evaluate('''(() => {
        const add = IDBObjectStore.prototype.add;
        const completed = new Map();
        const sent = new Map();
        IDBObjectStore.prototype.add = function (entry, ...args) {
            const tx = this.transaction;
            if (this.name === "queue" && tx.db.name === "offline_queue" && tx.durability === "strict") {
                const start = performance.now();
                tx.addEventListener("complete", () => completed.set(entry.key, performance.now() - start), { once: true });
            }
            return add.call(this, entry, ...args);
        };
        const open = XMLHttpRequest.prototype.open;
        const send = XMLHttpRequest.prototype.send;
        const guarded = new WeakSet();
        XMLHttpRequest.prototype.open = function (method, url, ...args) {
            const target = new URL(url, location.href);
            if (method === "POST" && target.origin === location.origin &&
                target.pathname === "/crm/offline/call_kw/crm.lead/web_save") {
                guarded.add(this);
            }
            return open.call(this, method, url, ...args);
        };
        XMLHttpRequest.prototype.send = function (body) {
            if (guarded.has(this)) {
                const key = JSON.parse(body)?.params?.offline?.op;
                if (key && !sent.has(key)) {
                    sent.set(key, completed.get(key) ?? null);
                }
            }
            return send.call(this, body);
        };
        window.crmGateStrictIntake = key => sent.get(key) ?? null;
    })()''')


async def _checkpoint_mobile(target):
    ui = _Ui(target, MOBILE)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.lead, 'stage')
    await asyncio.to_thread(ui.ready)
    name = 'Offline Gate Mobile Replay'
    before = await asyncio.to_thread(_lead, target)
    await asyncio.to_thread(_watch_strict_intake, ui)
    try:
        async with _hold_sender(ui):
            await asyncio.to_thread(ui.edit, '.o_form_view [name=name] :is(input, textarea)', name)
            await asyncio.to_thread(ui.click, '.o_form_button_save')
            journal = await _eventually(lambda: _journal(target.chrome)['queue'], timeout=15,
                                        reason='The mobile form edit did not reach the local journal.')
            _require(len(journal) == 1 and journal[0]['state'] == 'pending', 'The fixture did not journal one pending edit.')
            key = journal[0]['key']
            target.proxy.arm(_STAGE.route, key, 'drop_before_forward')
        await target.proxy.wait_for('dropped', op=key)
        target.proxy.cut()
        _require(not await asyncio.to_thread(target.observer.ledger, keys=[key])
                 and await asyncio.to_thread(_lead, target) == before,
                 'The dropped request affected the database before the link was restored.')
        strict_ms = await asyncio.to_thread(ui.evaluate, f'crmGateStrictIntake({json.dumps(key)})')
        _require(strict_ms is not None, 'The edit reached the transport before its strict journal commit.')
        await asyncio.to_thread(ui.go_degraded)
        target.proxy.arm(_STAGE.route, key, 'pass')
    finally:
        target.proxy.restore()
    await target.proxy.wait_for('forwarded', op=key, timeout=drain_window(PLANNED_OUTAGE))
    rows = await _wait_commit(target, journal, timeout=drain_window(PLANNED_OUTAGE))
    _check_order(journal, rows)
    _require(rows[0]['applied_on_resend'] and (await asyncio.to_thread(_lead, target))['name'] == name,
             'The resent edit did not commit the requested name.')
    settled = await _eventually(lambda: _entry_settled(target.chrome, journal), timeout=30,
                                reason='The browser retained the committed edit in its queue.')
    acks = sum(row['key'] == key and row['acknowledged'] for row in settled['trace'])
    _require(acks == 1, 'The browser did not record one acknowledgement.')
    return {'verdict': 'passed', 'queued_before_restore': True, 'forwarded_guarded_requests': 1, 'dropped_guarded_requests': 1,
            'committed_operations': len(rows), 'browser_acknowledgements': acks, 'retired': True,
            'strict_commit_ms_from_queue_add': strict_ms}


async def _checkpoint_desktop(target):
    ui = _Ui(target, DESKTOP)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.lead, 'stage')
    name = 'Offline Gate Desktop Save'
    await asyncio.to_thread(ui.edit, '.o_form_view [name=name] :is(input, textarea)', name)
    await asyncio.to_thread(ui.click, '.o_form_button_save')
    await _eventually(lambda: _lead(target)['name'] == name, timeout=20,
                      reason='The healthy desktop edit did not commit.')
    network = target.chrome.network_records(target_type='page')
    paths = [path for row in network if isinstance(path := row['url'].get('path'), str)]
    shows_offline_ui = await asyncio.to_thread(ui.evaluate, f'Boolean(document.querySelector({json.dumps(_OFFLINE_UI)}))')
    _require(_STAGE_ROUTE in paths and not any(path.startswith('/crm/offline/') for path in paths)
             and not shows_offline_ui, 'The healthy desktop left the baseline path or showed offline controls.')
    return {'verdict': 'passed', 'baseline_write': True, 'guarded_or_readiness_requests': 0, 'offline_ui': False}


async def _checkpoint_b(runtime, fixtures, isolated_dump, mixed_dump, report):
    native = {
        'mobile_and_desktop_tests': (isolated_dump, 'b', _B),
        'sms_browser_test': (mixed_dump, 'b-sms', (_B_SMS,)),
    }
    results = dict.fromkeys((*native, 'phone', 'desktop', 'sms_refusals', 'isolated_chatter'),
                            _blocked('This checkpoint check has not started.'))
    for name, (dump, label, selectors) in native.items():
        if runtime.native_browser is None:
            await _record_check(results, name, partial(_checkpoint_native, runtime, fixtures, dump, label, selectors), report)
        else:
            results[name] = runtime.native_browser
            report(results)
    await _record_check(results, 'sms_refusals', lambda: _owned_thread(
        _checkpoint_guard, runtime, fixtures, mixed_dump, 'checkpoint-b-sms', _test_sms_refusals, upgrade=True), report)
    await _record_check(results, 'isolated_chatter', lambda: _owned_thread(
        _checkpoint_guard, runtime, fixtures, isolated_dump, 'checkpoint-b-chatter', _test_isolated_chatter, upgrade=True), report)
    if runtime.browser is not None:
        results.update(phone=runtime.browser, desktop=runtime.browser)
        return _group(results)
    open_target = runtime.scenario_factory(fixtures, isolated_dump)
    for label, viewport, test in (('phone', MOBILE, _checkpoint_mobile), ('desktop', DESKTOP, _checkpoint_desktop)):
        async def run(label=label, viewport=viewport, test=test):
            async with open_target(f'checkpoint-b-{label}', arm='branch', viewport=viewport, prepare_bundle=True) as target:
                return await test(target)
        await _record_check(results, label, run, report)
    return _group(results)


def _group(checks):
    counts = Counter(check['verdict'] for check in checks.values())
    verdict = 'passed' if checks and counts['passed'] == len(checks) else next(
        (state for state in ('failed', 'not run', 'unverified', 'skipped') if counts[state]), 'not run')
    return {'verdict': verdict, 'checks': checks, 'counts': {state: counts[state] for state in VERDICTS}}


async def _capture(operation):
    try:
        result = await operation()
        _require(result.get('verdict') in VERDICTS, 'A gate returned no recognized verdict.')
    except EvidenceFailure as error:
        return {'verdict': 'failed', 'reason': str(error)}
    except (AssertionError, AttributeError, LookupError, OSError, TypeError, ValueError, RuntimeError,
            subprocess.SubprocessError, ExceptionGroup) as error:
        frames = [f'{Path(frame.filename).name}:{frame.lineno} in {frame.name}' for frame in extract_tb(error.__traceback__)]
        return {'verdict': 'failed', 'reason': f'{type(error).__name__}. See the private evidence.', 'frames': frames}
    return result


def _interrupted():
    return {'verdict': 'failed', 'reason': 'Interrupted before this check finished.'}


async def _record_check(checks, name, operation, report):
    def save(outcome):
        before = checks[name]
        checks[name] = before | outcome if 'checks' in before and 'checks' not in outcome else outcome
        report(checks)

    try:
        outcome = await _capture(operation)
    except asyncio.CancelledError:
        save(_interrupted())
        raise
    save(outcome)


def _tour_proof(cases):
    methods = {case.rsplit(':', 1)[-1] for case, result in cases.items() if result['result'] == 'passed'}
    small = 'TestCrmOfflineMobile.test_mobile_375x667' in methods
    large = 'TestCrmOfflineMobile.test_mobile_412x915' in methods
    return {'tour_passed_375x667': small, 'tour_passed_412x915': large,
            'trusted_touch': small and large, 'no_horizontal_overflow': small and large, 'touch_targets': small and large}


def _blocked_further(reason, observation):
    checks = {name: _blocked(reason) for name in FURTHER}
    checks['F6'] = {'verdict': 'unverified', 'reason': 'No Android Chrome or iPhone Safari recordings were supplied.'}
    checks['F11'] = observation
    return _group(checks)


def _matrix(primary):
    required = {cell.id for cell in COVERAGE if not cell.exclusion}
    exclusions = {cell.id: cell.exclusion for cell in COVERAGE if cell.exclusion}
    results = primary.get('matrix', {})
    _require(results.keys() == required and primary.get('inapplicable') == exclusions,
             'The reported matrix does not match the declared required and excluded cases.')
    _require(all(cell.get('verdict') in {'passed', 'failed', 'not run'} for cell in results.values()),
             'A required primary cell has an invalid verdict.')
    _require(primary.get('invariants', {}).keys() == set(INVARIANTS), 'The primary evidence omits an invariant.')
    _require(primary.get('matrix_counts') == _group(results)['counts'], 'The reported matrix counts do not match its cases.')
    return primary


async def _checkpoint_c(runtime, fixtures, dump):
    if runtime.installed_browser is not None:
        return runtime.installed_browser
    return await run_checkpoint_c(runtime.scenario_factory(fixtures, dump, installed=True))


async def _checkpoints(runtime, fixtures, mixed_dump, isolated_dump, enrichment_dump, checkpoints):
    def persist(results):
        _write(runtime.directory / 'checkpoints.json', results)

    def partial(name, parts):
        checkpoints[name] = _group(parts)
        persist(checkpoints)

    await _record_check(checkpoints, 'A', lambda: _checkpoint_a(
        runtime, fixtures, mixed_dump, isolated_dump, enrichment_dump, lambda parts: partial('A', parts)), persist)
    if checkpoints['A']['verdict'] == 'passed':
        await _record_check(checkpoints, 'B', lambda: _checkpoint_b(
            runtime, fixtures, isolated_dump, mixed_dump, lambda parts: partial('B', parts)), persist)
        await _record_check(checkpoints, 'C', lambda: _checkpoint_c(runtime, fixtures, mixed_dump), persist)
        await _record_check(checkpoints, 'D', lambda: _observe(runtime), persist)
    else:
        checkpoints.update(dict.fromkeys('BCD', _blocked('Checkpoint A did not pass.')))
    if checkpoints['D']['verdict'] != 'passed':
        checkpoints['D'] = checkpoints['D'] | {
            'not_delivered': checkpoints['D'].get('not_delivered', ['Live readiness, metrics, dashboard or trace proof did not pass.']),
        }
    persist(checkpoints)


async def _observe(runtime, label='observability'):
    prerequisite = _dependencies(runtime.prerequisites, ('prometheus', 'grafana'))
    if prerequisite is not None:
        return prerequisite
    try:
        with runtime.fixtures(label) as observed:
            return await _capture(lambda: run_observability(
                observed, proxy_port=runtime.port + 6, prometheus_port=runtime.port + 4, grafana_port=runtime.port + 5,
                pg_options=runtime.database_options, chrome_binary=runtime.chrome, browser_prerequisite=runtime.browser,
                prometheus_binary=runtime.tools.prometheus, grafana_home=runtime.tools.grafana_home))
    except (OSError, ValueError, RuntimeError, ExceptionGroup) as error:
        return {'verdict': 'failed', 'reason': f'{type(error).__name__} while setting up observability.'}


def _registry_hash(target):
    opener, uid = _authenticated(target)
    status, body = _json_rpc(opener, target.origin, '/crm/offline/ready', {'owner': f'{target.database.name}:{uid}'})
    value = body.get('result', {})
    _require(status == 200 and value.get('registry_hash'), 'The fixture did not report its registry hash.')
    return value['registry_hash'], value['ready']


async def _arrange_pending_upgrade(*, target, count):
    ui = await _open_outcome_lead(target, 'stage')
    lead = ui.records['leads']['stage']
    owner = ui.records['users'][ui.records['action_owners']['default']]
    initial_hash, ready = await asyncio.to_thread(_registry_hash, target)
    _require(ready, 'The initial server did not report a ready guard.')

    def snapshot():
        return target.observer.business_snapshot([lead], cron_ids=[ui.records['enrichment_cron']])

    before = await asyncio.to_thread(snapshot)
    proxy, chrome = target.proxy, target.chrome
    cut = len(proxy.events)
    webhook_count = target.fixtures.webhook.count
    values = [str(value) for value in range(101, 101 + count)]
    _require(not (await asyncio.to_thread(_journal, chrome))['queue'], 'The upgrade profile was not empty.')
    proxy.cut()
    await asyncio.to_thread(ui.go_degraded)
    actions = []
    edits = ({'expected_revenue': value} for value in values)
    async for entry in _queue_changes(target, ui, *edits, align='center'):
        _require(not entry['attempted'] and entry['state'] == 'pending' and entry['uid'] == owner
                 and entry['db'] == target.database.name, 'An outage edit was not pending for the expected owner.')
        actions.append(_S2Action(_S2_SAVE_VARIANT, values[len(actions)], entry))
        _write(target.directory / 'upgrade-intake.json', {'lead': lead, 'count': count, 'initial_hash': initial_hash,
                                                         'entries': [asdict(action) for action in actions]})
    _require_no_primary_write(proxy, cut)
    _require(await asyncio.to_thread(snapshot) == before, 'A pending edit changed committed business state before replay.')

    async def inspect():
        try:
            await target.start_server()
            registry, _ready = await asyncio.to_thread(_registry_hash, target)
            return registry
        finally:
            await target.stop_server()

    async def verify(rows, interrupted_hash):
        registry, ready = await asyncio.to_thread(_registry_hash, target)
        after = await asyncio.to_thread(snapshot)
        effects = _s2_effect_counts(before, after, actions)
        network = await asyncio.to_thread(chrome.network_records, target_type='page')
        saves = [event['post']['value']['params'] for event in network if event['url'].get('path') == _S2_SAVE_VARIANT.route
                 and event.get('status') == 200 and 'result' in (event.get('body', {}).get('value') or {})]
        replayed = {params['offline']['op']['sha256']: params for params in saves}
        exact_saves = all((sent := replayed.get(_key_digest(action.key)['sha256']))
                          and sent['args'] == [[lead], {'expected_revenue': int(action.value)}]
                          and sent['offline']['ready'] == _key_digest(registry) for action in actions)
        _require_no_baseline_save(target, cut)
        _write(target.directory / 'upgrade-replay.json', {'ledger': rows, 'effects': effects, 'guarded_saves': saves,
                                                          'initial_hash': initial_hash, 'interrupted_hash': interrupted_hash,
                                                          'ready_hash': registry, 'final_revenue': after['rows']['crm_lead'][0]['expected_revenue']})
        return {'new_hash_ready': ready and registry not in (initial_hash, interrupted_hash),
                'once_only_business_effects': exact_saves and len(rows) == len(replayed) == count
                and all(row['res_ids'] == {'crm.lead': [lead]} for row in rows)
                and target.fixtures.webhook.count == webhook_count}

    return {'inspect_interrupted_registry': inspect, 'verify': verify, 'ui': ui}


async def _mixed_batch(*, target, variants, controls, assertions):
    ui = _Ui(target, MOBILE)
    fixtures, observer, proxy, chrome = target.fixtures, target.observer, target.proxy, target.chrome
    records = ui.records
    await asyncio.to_thread(ui.login, records['action_owners']['delete'])
    await asyncio.to_thread(ui.ready)
    deliveries = fixtures.webhook.count
    tab = await asyncio.to_thread(chrome.new_tab)
    plans = {variant.id: variant for variant in variants}
    high = await asyncio.to_thread(observer.lead_high_watermark)
    before = await asyncio.to_thread(_batch_snapshots, target, plans)
    order = ['V9', *(variant.id for variant in variants if variant.id != 'V9')]
    entries_by_variant = {}
    try:
        holder = _Ui(target, MOBILE, tab)
        await asyncio.to_thread(holder.open, '/odoo/offline', 'body')
        async with _hold_sender(holder):
            await asyncio.to_thread(chrome._page_call, 'Page.bringToFront')
            for name in order:
                variant = plans[name]
                proxy.restore()
                await asyncio.to_thread(_prepare, ui, variant, batch=True)
                await asyncio.to_thread(_ready_for_primary, ui)
                offline = variant.offline_only or name in ('V8', 'V9')
                if name in ('V8', 'V9'):
                    await asyncio.to_thread(_prime_create_pipeline, ui)
                previous = _keys((await asyncio.to_thread(_journal, chrome))['queue'])
                if offline:
                    proxy.cut()
                    await asyncio.to_thread(ui.go_degraded)
                mark = len(proxy.events)
                await asyncio.to_thread(_ordinary_action, ui, variant, offline=offline)
                expected = 2 if name == 'V9' else 1
                entries = await _wait_intake(chrome, proxy, previous, expected, after=mark,
                                             reason=f'{name} did not journal its changes for the flapping batch.')
                _require(len(entries) == expected, f'{name} journaled an unexpected number of changes.')
                if name == 'V9':
                    with assertions.observe('G9', 'pending_placeholder') as evidence:
                        await asyncio.to_thread(_check_pending_dependency, ui, entries, evidence)
                elif name == 'V10':
                    await asyncio.to_thread(ui.visible, _PIPELINE)
                elif name in ('V1', 'V2', 'V5'):
                    # Durable intake can become visible before the form finishes its save and permits navigation.
                    await asyncio.to_thread(ui.wait, f'''(() => {{
                        const record = {_model_root(False)};
                        return record && !record.dirty && !record.model.crmSave;
                    }})()''')
                entries_by_variant[name] = entries
            proxy.restore()
            await asyncio.to_thread(ui.pipeline)
            await asyncio.to_thread(_show_all_pipeline, ui)
            await asyncio.to_thread(_ready_for_primary, ui)
            proxy.cut()
    finally:
        await asyncio.to_thread(chrome.close_tab, tab)
    entries = [entry for batch in entries_by_variant.values() for entry in batch]
    _require(not await asyncio.to_thread(observer.ledger, keys=list(_keys(entries))),
             'The held sender dispatched before the flapping started.')

    async def verify(rows, create_boundary):
        return await asyncio.to_thread(_verify_batch_effects, target, plans, entries_by_variant, rows,
                                       before, high, deliveries, controls, create_boundary)

    return {'variants': order, 'entries': entries, 'create_move': entries_by_variant['V9'],
            'webhook_offset': deliveries, 'verify': verify}


async def _s2_mid_send_provider(runtime, fixtures, *, seed):
    spec = FixtureSpec(preset='s3', size='focused', seed=seed)
    database = await _owned_thread(fixtures.build, 's2_mid_send_seed', spec, branch_revision=runtime.revision)
    try:
        dump = await _owned_thread(fixtures.dump, database)
    finally:
        await _owned_thread(runtime.release, fixtures, database, sys.exception())
    return await run_s2_mid_send(open_target=runtime.scenario_factory(fixtures, dump, upgrade=False), seed=seed)


async def _s3_provider(runtime, fixtures):
    seed = {}

    async def restore(owner, label):
        if owner not in seed:
            spec = FixtureSpec(preset='s3', size='focused', seed=SEED, owner=owner)
            database = await _owned_thread(fixtures.build, f's3_{owner}', spec, branch_revision=runtime.revision)
            seed[owner] = await _owned_thread(fixtures.dump, database)
        return await _restore_fixture(fixtures.restore, seed[owner], label)

    @asynccontextmanager
    async def open_target(label, *, arm, viewport):
        database = await restore('primary', f's3_main_{runtime.count + 1}')
        try:
            target = runtime.target(fixtures, database, label, branch=arm == 'branch')
            async with runtime.linked_browser(target, viewport):
                yield target
        finally:
            await _owned_thread(runtime.release, fixtures, database)

    @asynccontextmanager
    async def open_shared(label):
        primary = await restore('primary', f's3_main_{runtime.count + 1}')
        try:
            other = await restore('secondary', f's3_peer_{runtime.count + 1}')
            try:
                target = runtime.target(fixtures, primary, label, peers=(other,))
                peer = runtime.target(fixtures, other, f'{label}-peer')
                async with runtime.linked_browser(target, MOBILE):
                    peer.chrome, peer.proxy = target.chrome, target.proxy
                    yield target, peer
            finally:
                await _owned_thread(runtime.release, fixtures, other)
        finally:
            await _owned_thread(runtime.release, fixtures, primary)

    return await run_s3(open_target, open_shared, progress=partial(_write, fixtures.run_dir / 's3.json'))


def _s4_provider(runtime, fixtures):
    scale = None

    async def seed():
        database = await _owned_thread(fixtures.build, 'scale_seed', FixtureSpec(preset='gate', size='large', seed=SEED),
                                       branch_revision=runtime.revision)
        return await _owned_thread(fixtures.dump, database)

    async def probe(*, profile, options, viewport, leads, entries, window):
        nonlocal scale
        if scale is None:
            scale = asyncio.create_task(seed())
        dump = await scale

        async def measure(label, workloads=None):
            database = await _restore_fixture(runtime.restore, fixtures, dump)
            try:
                target = runtime.target(fixtures, database, label)
                async with runtime.linked_browser(target, viewport):
                    evidence = await measure_s4_profile(target, profile=profile, options=options, viewport=viewport,
                                                        leads=leads, entries=entries, window=window, workloads=workloads)
                    path = target.directory / 'performance.json'
                    _write(path, evidence)
                    return evidence, path
            finally:
                await _owned_thread(runtime.release, fixtures, database)

        evidence, path = await measure(f'S4-{profile}')
        traced, trace_path = await measure(f'S4-{profile}-trace', workloads={})
        evidence.update(_s4_long_tasks(traced['workloads']), trace_replay=str(trace_path))
        _write(path, evidence)
        return evidence | {'artifact': str(path)}

    return probe


async def _offline(runtime, details):
    def persist(phase):
        _write(runtime.directory / f'{phase}.json', details[phase])

    def primary_progress(section, name, outcome):
        primary = details['primary']
        primary[section][name] = outcome
        primary.update(_group(primary['matrix'] | primary['invariants']), matrix_counts=_group(primary['matrix'])['counts'])
        persist('primary')

    def progress(phase, name, outcome):
        checks = details[phase]['checks']
        checks[name] = outcome
        details[phase] = _group(checks)
        persist(phase)

    with runtime.fixtures('reconnection', webhook=True) as fixtures:
        async def pinned_dump(preset):
            seed = await _owned_thread(fixtures.build, f'{preset}_seed', FixtureSpec(preset=preset, size='focused', seed=SEED))
            return await _owned_thread(fixtures.dump, seed)

        dump = await pinned_dump('gate')
        isolated_dump = await pinned_dump('crm_only')
        enrichment_dump = await pinned_dump('enrichment')
        checks = details['checkpoints']
        await _checkpoints(runtime, fixtures, dump, isolated_dump, enrichment_dump, checks)
        open_target = runtime.scenario_factory(fixtures, dump)
        isolated_target = runtime.scenario_factory(fixtures, isolated_dump)

        deployment = partial(runtime.compatibility_server, dump=dump)
        primary_probes = {'I9': _mixed_batch, 'G5': partial(run_g5_remaining, deployment=deployment),
                          'G6': run_g6, 'G7': partial(run_g7, second_browser=runtime.second_browser)}

        async def primary_run():
            mixed, isolated, enrichment = open_target, isolated_target, None
            if all(checks[name]['verdict'] == 'passed' for name in ('B', 'C')):
                mixed = await runtime.primary_factory(fixtures, dump)
                isolated = await runtime.primary_factory(fixtures, isolated_dump)
                enrichment = await runtime.primary_factory(fixtures, enrichment_dump)

            def mixed_case(label, *, arm, viewport):
                prepare_bundle = label.partition('-')[0] in ('V18', 'V19', 'I9')
                return mixed(label, arm=arm, viewport=viewport, prepare_bundle=prepare_bundle)

            def isolated_case(label, *, arm, viewport):
                prepare_bundle = label.partition('-')[0] in ('V18', 'V19', 'G5')
                return isolated(label, arm=arm, viewport=viewport, prepare_bundle=prepare_bundle)

            def enrichment_case(label, *, arm, viewport):
                prepare_bundle = label.startswith(('G5-', 'G6-'))
                return enrichment(label, arm=arm, viewport=viewport, prepare_bundle=prepare_bundle)

            return _matrix(await run_primary(
                mixed_case, isolated_target=isolated_case, enrichment_target=enrichment_case if enrichment else None,
                checkpoint_b=checks['B'], checkpoint_c=checks['C'], probes=primary_probes, progress=primary_progress))

        async def concurrent_case(*, seed, **_context):
            return await run_s1(open_target=partial(isolated_target, prepare_bundle=True),
                                second_browser=runtime.second_browser, seed=seed)

        await _record_check(details, 'primary', primary_run, lambda _results: persist('primary'))
        await _record_check(details, 'secondary', lambda: run_secondary(
            open_target, primary=details['primary'],
            probes={'S1': concurrent_case,
                    'S2-mid-send': partial(_s2_mid_send_provider, runtime, fixtures),
                    'S2-upgrade': _arrange_pending_upgrade,
                    'S2-client-migration': partial(run_s2_client_migration, upgrade=lambda target: s2_activate_branch(
                        runtime, target, _owned_thread)),
                    'S3': partial(_s3_provider, runtime, fixtures), 'S4': _s4_provider(runtime, fixtures)},
            progress=lambda name, result: progress('secondary', name, result)), lambda _results: persist('secondary'))

        browser_ready = all(checks[name]['verdict'] == 'passed' for name in ('B', 'C'))
        further_probes = {'F11': lambda: _capture(lambda: _observe(runtime, 'observability-f11'))}
        installed_target = None
        if browser_ready:
            async def phone_tour(**_context):
                native = checks['B']['checks']['mobile_and_desktop_tests']['cases']
                return await asyncio.to_thread(_tour_proof, native)

            async def logout_case(*, mode):
                installed = runtime.scenario_factory(fixtures, dump, installed=True)
                async with installed(f'F7-{mode}', arm='branch', viewport=MOBILE) as target:
                    return await _f7_logout(target, mode)

            async def compatibility_case(*, open_target):
                async with open_target('F8-compatibility', arm='branch', viewport=MOBILE) as target:
                    return await run_f8_compatibility(target, deployment=partial(runtime.compatibility_server, dump=dump))

            async def arabic_themes():
                return await _capture(runtime.f10)

            further_probes.update({'F2-not-ready': runtime.scenario_factory(fixtures, dump, upgrade=False),
                                   'F5': phone_tour, 'F8': compatibility_case, 'F10': arabic_themes})
            if runtime.installed_browser is None:
                further_probes['F7'] = logout_case
                installed_target = runtime.scenario_factory(fixtures, dump, installed=True)

        await _record_check(details, 'further', lambda: run_further(
            open_target if browser_ready else None, checkpoint_c=checks['C'], checkpoint_d=checks['D'],
            probes=further_probes, installed_target=installed_target, installed_unavailable=runtime.installed_browser,
            progress=lambda name, result: progress('further', name, result)), lambda _results: persist('further'))
    return _offline_result(details)


def _offline_details():
    reason = 'This check has not started.'
    matrix = {cell.id: _blocked(reason) for cell in COVERAGE if not cell.exclusion}
    invariants = dict.fromkeys(INVARIANTS, _blocked(reason))
    return {'checkpoints': dict.fromkeys('ABCD', _blocked(reason)),
            'primary': _group(matrix | invariants) | {'matrix': matrix, 'matrix_counts': _group(matrix)['counts'],
                                                     'invariants': invariants,
                                                     'inapplicable': {cell.id: cell.exclusion for cell in COVERAGE if cell.exclusion}},
            'secondary': _group(dict.fromkeys(SECONDARY, _blocked(reason))),
            'further': _blocked_further(reason, _blocked(reason))}


def _offline_result(details):
    return _group(details['checkpoints'] | {name: details[name] for name in ('primary', 'secondary', 'further')})


def _version(command):
    try:
        output = subprocess.check_output(command, stderr=subprocess.STDOUT, text=True, timeout=15)
        return output.splitlines()[0] if output else None
    except (OSError, subprocess.SubprocessError):
        return None


def _command_tool(name, executable, *, path, version_pattern=r'.+', args=('--version',)):
    if executable is None or not os.path.lexists(executable):
        return {'verdict': 'skipped', 'reason': f'{name} is not installed.'}
    env = {key: os.environ[key] for key in ('LANG', 'LC_ALL', 'TZ') if key in os.environ} | {'PATH': path}
    try:
        result = subprocess.check_output((executable, *args), stderr=subprocess.STDOUT, text=True, timeout=15, env=env)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        return {'verdict': 'failed', 'reason': f'{name} could not report its version ({type(error).__name__}).'}
    if not re.search(version_pattern, result, re.MULTILINE):
        return {'verdict': 'failed', 'reason': f'{name} reported an unsupported version.',
                'version': result.splitlines()[0] if result else None}
    return {'verdict': 'passed', 'version': result.splitlines()[0]}


def _python_tool(name, module, *, path):
    try:
        if find_spec(module) is None:
            try:
                version(name)
            except PackageNotFoundError:
                return {'verdict': 'skipped', 'reason': f'{name} is not installed.'}
            return {'verdict': 'failed', 'reason': f'{name} is installed but its module is missing.'}
        if name == 'pylint':
            return _command_tool(name, sys.executable, path=path, args=('-m', 'pylint', '--version'),
                                 version_pattern=r'^pylint (?:1\.(?:[7-9]|[1-9]\d+)|(?:[2-9]|[1-9]\d+)\.\d+)\.')
        websocket = import_module(module)
        valid = (callable(websocket.create_connection) and issubclass(websocket.WebSocketException, Exception)
                 and issubclass(websocket.WebSocketTimeoutException, Exception))
        if valid:
            return {'verdict': 'passed', 'version': version(name)}
        return {'verdict': 'failed', 'reason': f'{name} does not expose its Chrome transport API.'}
    except (ImportError, AttributeError, OSError, RuntimeError, SyntaxError, TypeError, ValueError) as error:
        return {'verdict': 'failed', 'reason': f'{name} could not be loaded ({type(error).__name__}).'}


def _prerequisites(tools, path):
    eslint = tools.js_bin / 'eslint'
    if not os.path.lexists(eslint):
        eslint = shutil.which('eslint', path=path)
    chrome_version = r'\bChrom(?:e|ium)\b.*\d+\.'
    return {'websocket-client': _python_tool('websocket-client', 'websocket', path=path),
            'pylint': _python_tool('pylint', 'pylint', path=path),
            'eslint': _command_tool('ESLint 8', eslint, path=path, version_pattern=r'^v8\.\d+\.\d+$'),
            'chrome': _command_tool('CDP Chrome (--chrome)', tools.chrome, path=path, version_pattern=chrome_version),
            'chrome-native': _command_tool('Native tour Chrome (--chrome-native)', tools.chrome_native,
                                           path=path, version_pattern=chrome_version),
            'chrome-installed': _command_tool('Installed-mode Chrome (--chrome-installed)', tools.chrome_installed,
                                              path=path, version_pattern=chrome_version),
            'prometheus': _command_tool('Prometheus', tools.prometheus, path=path,
                                        version_pattern=r'^prometheus, version \d+\.'),
            'grafana': _command_tool('Grafana', tools.grafana_home / 'bin/grafana', path=path,
                                     version_pattern=r'^(?:grafana version|Version) \d+\.')}


def _dependencies(prerequisites, names):
    for verdict in ('failed', 'skipped'):
        reasons = [prerequisites[name]['reason'] for name in names if prerequisites[name]['verdict'] == verdict]
        if reasons:
            return {'verdict': verdict, 'reason': ' '.join(reasons)}
    return None


def _git(*args, cwd=_REPOSITORY):
    return _evidence_git(cwd, *args).decode().strip()


def _reserved_ports(port):
    with ExitStack() as sockets:
        for number in range(port, port + 10):
            try:
                listener = sockets.enter_context(socket.socket())
                listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                listener.bind(('127.0.0.1', number))
                listener.listen()
            except OSError as error:
                raise EvidenceFailure(f'Cannot reserve loopback port {number}: {error}') from error


def _plan(runtime):
    return {'revision': runtime.revision, 'baseline': PIN, 'branch': _git('branch', '--show-current'),
            'merge_base': _git('merge-base', PIN, runtime.revision), 'seed': SEED,
            'prerequisites': runtime.prerequisites,
            'versions': {'python': platform.python_version(),
                         **{name: check.get('version') for name, check in runtime.prerequisites.items()},
                         'pg_dump': _version((*runtime.pg, 'pg_dump', '--version')),
                         'postgres': _version((*runtime.pg, 'psql', '-XAtqc', 'SHOW server_version', '-d', 'postgres'))},
            'viewports': {name: asdict(size) for name, size in (('phone', MOBILE), ('desktop', DESKTOP),
                                                              ('large_phone', Viewport(412, 915, touch=True)))},
            'parity_samples': SAMPLES, 'parity_rerun_samples': SAMPLES * 2,
            'outage_seconds': PLANNED_OUTAGE, 'flap_seconds': FLAP_SECONDS, 'durability_cycles': DURABILITY_CYCLES,
            'drain_windows_seconds': {'outage': drain_window(PLANNED_OUTAGE), 'flapping': drain_window(FLAP_SECONDS)},
            'performance_targets': PERFORMANCE_TARGETS,
            's4': {'viewport': asdict(S4_VIEWPORT), 'leads': S4_LEADS, 'entries': S4_ENTRIES,
                   'profiles': s4_parameters()},
            'port_base': runtime.port,
            'matrix': {cell.id: {'inapplicable': cell.exclusion} if cell.exclusion else {'required': True}
                       for cell in COVERAGE}}


async def _run(runtime):
    p3_cancel = Event()
    operations = {'offline': lambda: _offline(runtime, details), 'P1': lambda: _owned_thread(runtime.parity),
                  'P2': lambda: _owned_thread(runtime.compare_upgrade),
                  'P3': lambda: _owned_thread(runtime.compare_suites, cancelled=p3_cancel, cancel=p3_cancel)}
    details = _offline_details()
    results = dict.fromkeys(operations, _blocked('This check has not started.'))
    interrupted = False
    for name, operation in operations.items():
        try:
            outcome = (runtime.browser if name == 'P1' else None) or await _capture(operation)
        except asyncio.CancelledError:
            interrupted = True
            outcome = _interrupted()
        if name == 'offline' and 'checks' not in outcome:
            outcome = _offline_result(details) | outcome | {'details': details}
        results[name] = outcome
        _write(runtime.directory / f'{name}.json', outcome)
        if interrupted:
            break
    return _group(results) | ({'interrupted': True} if interrupted else {})


async def _run_with_interrupt(runtime):
    loop = asyncio.get_running_loop()
    owner = asyncio.current_task()

    def interrupt():
        if not owner.cancelling():
            owner.cancel()

    with ExitStack() as handlers:
        for signum in (signal.SIGINT, signal.SIGTERM):
            previous = signal.getsignal(signum)
            loop.add_signal_handler(signum, interrupt)
            if previous is not None:
                handlers.callback(signal.signal, signum, previous)
            handlers.callback(loop.remove_signal_handler, signum)
        return await _run(runtime)


def _absolute_path(path):
    return Path('/', *path.absolute().parts[1:])


def _fd_path(fd):
    return Path(f'/proc/{os.getpid()}/fd/{fd}')


def _check_ancestor(fd, *, stable):
    info = os.fstat(fd)
    _require(info.st_uid in {0, os.geteuid()}, 'Use trusted ancestors owned by you or root.')
    _require(not stable or not info.st_mode & 0o022 or info.st_mode & stat.S_ISVTX,
             'Live mode needs trusted ancestors. Use a private directory under your home '
             'or another path where every group- or world-writable ancestor is sticky.')


@contextmanager
def _directory_fd(path, *, stable=False):
    _require('..' not in path.parts, 'Use a directory path without ".." or symbolic links.')
    flags = os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open('/', flags)
    try:
        for name in path.parts[1:]:
            _check_ancestor(fd, stable=stable)
            child = os.open(name, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


@contextmanager
def _run_directory(scratch, *, staged):
    scratch = _absolute_path(scratch)
    _require(scratch != scratch.parent and not scratch.is_relative_to(_REPOSITORY),
             'Use a scratch directory outside the checkout, not the filesystem root.')
    with _directory_fd(scratch, stable=not staged) as fd:
        info = os.fstat(fd)
        _require(info.st_uid == os.geteuid() and not info.st_mode & 0o022,
                 'Use a caller-owned scratch directory that only you can write to.')
        anchored = Path(tempfile.mkdtemp(prefix='crm-offline-', dir=_fd_path(fd)))
        yield anchored if staged else scratch / anchored.name


def _arguments(argv):
    parser = argparse.ArgumentParser(
        description='Test CRM offline on owned Odoo fixtures.',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog='Requirements: Linux with /proc, Git with the pinned baseline, and Odoo Python dependencies.\n'
               'The live gate uses loopback PostgreSQL with matching clients in a Docker container.\n'
               'Native tours use Chrome for Testing 152 by default. CDP checks need websocket-client.\n'
               'Standalone Chrome uses private Linux namespaces and needs unshare, pidfds, and iproute2.\n'
               'Checkpoint C needs Chrome with DevTools PWA.install and PWA.launch support, such as Chrome 159.\n'
               'Suite lint needs Pylint and ESLint 8. Dashboard checks need Prometheus and Grafana.\n'
               'Missing optional tools skip their checks.\n\n'
               'Example (use your assigned port range):\n'
               '  mkdir -m 700 "$HOME/crm-gate"\n'
               '  python addons/crm/tests/offline_gate/run_gate.py --scratch "$HOME/crm-gate" --port-base 20200')
    parser.add_argument('--scratch', required=True, type=Path,
                        help='Caller-owned directory outside the checkout. Do not use symbolic links. '
                             'With --port-base, every group- or world-writable ancestor must be sticky.')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--port-base', type=int, help='First of ten reserved loopback ports for the live gate.')
    mode.add_argument('--staged-review', type=Path, help='Read a reviewer JSON object and audit the Git index.')
    for option, default, label in (
        ('odoo-config', _CONFIG, 'Odoo configuration file'), ('chrome', _CHROME, 'Chrome for ordinary CDP checks'),
        ('chrome-native', os.environ.get('ODOO_BROWSER_BIN') or _CHROME, 'Chrome for Odoo tours (uses ODOO_BROWSER_BIN if set)'),
        ('chrome-installed', _CHROME_INSTALLED, 'Chrome for the installed-app checks (Checkpoint C and F7)'),
        ('js-bin', _JS, 'Directory containing ESLint and its tooling binaries'),
        ('rtlcss-bin', _RTL, 'Directory containing rtlcss'), ('ffmpeg-bin', _FFMPEG, 'Directory containing ffmpeg'),
        ('docker', Path(shutil.which('docker') or '/usr/bin/docker'), 'Docker executable'),
        ('prometheus', _PROMETHEUS, 'Prometheus executable'), ('grafana-home', _GRAFANA, 'Grafana installation directory'),
    ):
        parser.add_argument(f'--{option}', type=lambda value: Path(value).expanduser().absolute(), default=default,
                            help=f'{label}. Default: %(default)s.')
    parser.add_argument('--postgres-container', default=_PG_CONTAINER,
                        help='Docker container with PostgreSQL clients and logs. Default: %(default)s.')
    args = parser.parse_args(argv)
    if sys.platform != 'linux' or not Path('/proc/self/fd').is_dir():
        parser.error('The CRM offline gate needs Linux with /proc mounted.')
    if args.port_base is not None and not 1024 <= args.port_base <= 65526:
        parser.error('Reserve ten consecutive loopback ports above 1023.')
    return args


def _audit_review(path):
    path = _absolute_path(path)
    try:
        with _directory_fd(path.parent) as parent:
            fd = os.open(path.name, os.O_PATH | os.O_NOFOLLOW, dir_fd=parent)
            try:
                info = os.fstat(fd)
                _require(stat.S_ISREG(info.st_mode) and info.st_uid in {0, os.geteuid()} and not info.st_mode & 0o022,
                         'Use a regular staged review file owned by you or root and not writable by others.')
                review = json.loads(_fd_path(fd).read_text(encoding='utf-8'))
            finally:
                os.close(fd)
    except (OSError, RecursionError, ValueError) as error:
        raise EvidenceFailure(f'Cannot read staged review JSON ({type(error).__name__}).') from None
    _require(isinstance(review, dict), 'Staged review JSON must be an object.')
    return review


def _verify_checkout(result, revision):
    try:
        changed = _git('rev-parse', 'HEAD') != revision or _git('status', '--porcelain=v1', '--untracked-files=normal')
    except (OSError, subprocess.SubprocessError) as error:
        reason = f'Could not verify the checkout after validation ({type(error).__name__}).'
    else:
        if not changed:
            return result
        reason = 'The checkout changed during validation.'
    return result | {'verdict': 'unverified', 'reason': reason}


def _check_pin(repository):
    _require(_git('rev-parse', f'{PIN}^{{commit}}', cwd=repository) == PIN, 'The exact pinned commit is not available.')


def _staged_review(args, directory):
    review = _audit_review(args.staged_review)
    with _directory_fd(_REPOSITORY) as fd:
        info = os.fstat(fd)
        _require(info.st_uid in {0, os.geteuid()} and not info.st_mode & 0o022,
                 'Use a checkout owned by you or root and not writable by others.')
        repository = _fd_path(fd)
        _check_pin(repository)
        return run_staged_audit(repository, directory / 'staged', review=review, eslint=args.js_bin / 'eslint')


def _live_gate(args, directory):
    _check_pin(_REPOSITORY)
    _require(not _git('status', '--porcelain=v1', '--untracked-files=normal'),
             'Commit the checkout before running the branch comparison.')
    revision = _git('rev-parse', 'HEAD')
    _reserved_ports(args.port_base)
    runtime = _Runtime(directory, args.port_base, revision, args)
    plan = _plan(runtime)
    _write(directory / 'plan.json', plan)
    _require(all(plan['versions'][tool] for tool in ('postgres', 'pg_dump')),
             'Cannot reach PostgreSQL or pg_dump through the configured Docker container.')
    result = asyncio.run(_run_with_interrupt(runtime))
    return result if result.get('interrupted') else _verify_checkout(result, revision)


def _execution(args, directory):
    try:
        result = _staged_review(args, directory) if args.staged_review is not None else _live_gate(args, directory)
    except EvidenceFailure as error:
        result = _blocked(str(error))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        result = _blocked(f'{type(error).__name__} while opening the gate.')
    _write(directory / 'result.json', result)
    return result


def main(argv=None):
    """Return a nonzero status when the requested proof is incomplete."""
    args = _arguments(argv)
    staged = args.staged_review is not None
    os.umask(0o077)
    try:
        with _run_directory(args.scratch, staged=staged) as directory:
            result = _execution(args, directory)
            display = directory.parent.readlink() / directory.name if staged else directory
    except (EvidenceFailure, OSError) as error:
        sys.stderr.write(f'Cannot use the private evidence directory: {error}\n')
        return 2
    sys.stdout.write(f'CRM offline gate: {result["verdict"]}. Evidence: {display}\n')
    if reason := result.get('reason'):
        sys.stderr.write(f'{reason}\n')
    if result.get('interrupted'):
        return 130
    return 0 if result['verdict'] == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
