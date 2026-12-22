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
import socket
import subprocess
import sys
import tempfile
import time
from collections import Counter
from contextlib import ExitStack, asynccontextmanager, contextmanager
from dataclasses import asdict, replace
from datetime import UTC, datetime
from http.cookiejar import CookieJar
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from threading import Event
from traceback import extract_tb
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener
from uuid import uuid4

if __name__ == '__main__':
    sys.dont_write_bytecode = True

from cdp_client import ChromeSession, Viewport
from fixtures import PIN, FixtureSpec, GateFixtures
from observability_check import _log_config, _log_environment, run_observability
from parity import (
    SAMPLES,
    ParitySetupFailure,
    ParityTarget,
    measure_phone_costs,
    run_p1,
)
from pg_observer import PgObserver
from scenarios import (
    COVERAGE,
    DESKTOP,
    DURABILITY_CYCLES,
    FLAP_SECONDS,
    FURTHER,
    INVARIANTS,
    MOBILE,
    PERFORMANCE_TARGETS,
    PLANNED_OUTAGE,
    SECONDARY,
    SEED,
    VARIANTS,
    VERDICTS,
    EvidenceFailure,
    _check_order,
    _entry_settled,
    _eventually,
    _fresh_entries,
    _hold_sender,
    _journal,
    _keys,
    _ordinary_action,
    _prepare,
    _Ui,
    _wait_commit,
    drain_window,
    run_checkpoint_c,
    run_further,
    run_primary,
    run_secondary,
)
from suite_report import (
    _git as _evidence_git,
)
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
_JS = Path('/opt/odoo-js-tooling/node_modules/.bin')
_PG = ('docker', 'exec', '-i', '-e', 'PGUSER=odoo', 'odoo-pg16')
_A = ('TestCrmOfflineGuard', 'TestCrmOfflineLedger', 'TestCrmOfflineRoutes')
_B = ('TestCrmOfflineMobile', 'TestCrmOfflineDesktop')
_STAGE = VARIANTS[0]
_STAGE_ROUTE = '/web/dataset/call_kw/crm.lead/web_save'
_OFFLINE_UI = ('.o_crm_offline_status, [data-crm-offline-status], .o_crm_offline_review, '
               '.o_crm_offline_helper, .o_crm_offline_card_status, [data-menu=crm_install]')
_HEALTH = '/web/health?db_server_status=1'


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
        except URLError:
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


class _Target:
    def __init__(self, fixtures, database, observer, source, directory, *, sql=False):
        self.fixtures, self.database, self.observer = fixtures, database, observer
        self.source, self.directory = source, directory
        self.origin = f'http://127.0.0.1:{fixtures.http_port}'
        self.process = self.proxy = self.chrome = None
        self.commands = []
        logging = _log_config(directory, database.name)
        self.command = fixtures.odoo_command(database.name, '--log-config', str(logging), source=source)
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
        await asyncio.to_thread(_wait_health, self.process, self.origin)

    def stop(self, *, abrupt=False):
        if self.process is not None:
            _stop_process(self.process, abrupt)
            self.process = None

    async def stop_server(self, *, abrupt=False):
        await asyncio.to_thread(self.stop, abrupt=abrupt)

    def sql_statements(self):
        command = ['docker', 'logs', '--since', self.started_at, 'odoo-pg16']
        output = subprocess.run(command, cwd=self.directory, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, check=True, timeout=30).stdout
        app = f'db={self.database.name} user=odoo app=odoo-{self.process.pid} '
        pattern = re.compile(re.escape(app) + r'.*?\b(?:statement:|execute [^:]*:) (.*)')
        statements = []
        capture = False
        for line in output.splitlines():
            if re.match(r'^\d{4}-\d{2}-\d{2} .*?\[\d+\] db=', line):
                match = pattern.search(line)
                capture = match is not None
                if capture:
                    statements.append(match[1])
            elif capture:
                statements[-1] += '\n' + line
        return statements

    async def guard_spans(self, key):
        log = self.directory / 'events.jsonl'
        records = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
        events = Counter(row.get('event') for row in records if row.get('operation_key') == key)
        retry = any(row.get('name') == 'odoo.http' and row.get('event') == 'serialization_retry' for row in records)
        routes = [event.route for event in self.proxy.events if event.op == key and event.kind == 'forwarded']
        return {'applied_and_duplicate': events['applied'] == events['duplicate'] == 1,
                'serialization_retry': retry and len(routes) >= 2 and len(set(routes)) == 1}


class _Runtime:
    def __init__(self, directory, port, revision):
        self.directory, self.port, self.revision = directory, port, revision
        self.database_options = self._database_options()
        self.chrome = str(_CHROME)
        self.pg = _PG
        self.count = 0

    @staticmethod
    def _database_options():
        config = configparser.ConfigParser(interpolation=None)
        with _CONFIG.open(encoding='utf-8') as source:
            config.read_file(source)
        options = config['options']
        _require(options['db_host'] == '127.0.0.1' and options['db_user'] == 'odoo',
                 'The gate needs the local fixture PostgreSQL server.')
        return {'host': options['db_host'], 'port': options.getint('db_port'), 'user': options['db_user'],
                'password': options['db_password']}

    @contextmanager
    def fixtures(self, label, *, webhook=False):
        env = {'ODOO_BROWSER_BIN': self.chrome, 'CI': 'true', 'HOME': str(self.directory),
               'PATH': os.pathsep.join((str(Path(sys.executable).parent), str(_JS), '/opt/odoo-rtlcss/node_modules/.bin',
                                        '/opt/ffmpeg-n8.1/bin', os.defpath)),
               'NODE_PATH': '/opt/odoo-js-tooling/node_modules'}
        with tempfile.TemporaryDirectory(dir=self.directory, prefix='.tmp-') as tmp:
            fd = os.open(tmp, os.O_RDONLY | os.O_DIRECTORY)
            try:
                # Chrome's Unix socket must fit even when the scratch path is long.
                env['TMPDIR'] = f'/proc/{os.getpid()}/fd/{fd}'
                with GateFixtures(self.directory / label, _REPOSITORY, http_port=self.port, pg_command=self.pg,
                                  environment=env, webhook_port=self.port + 8 if webhook else None,
                                  odoo_options=('-c', str(_CONFIG), '--no-database-list',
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

    def target(self, fixtures, database, label, *, branch=True, sql=False, directory=None):
        directory = directory or self.target_directory(fixtures, label)
        source = fixtures.repository if branch else fixtures.export_pin()
        target = _Target(fixtures, database, self.observer(fixtures, database), source, directory, sql=sql)
        _write(directory / 'target.json', {'database': database.name, 'oid': fixtures._oids[database.name],
                                          'revision': self.revision if branch else PIN, 'fixture': asdict(database.spec),
                                          'modules': database.evidence['modules']['installed']})
        return target

    def upgrade(self, fixtures, database, directory):
        command = fixtures.odoo_command(database.name, '-u', 'crm', '--stop-after-init', '--no-http',
                                        source=fixtures.repository)
        evidence = {'argv': command, 'cwd': str(directory), 'log': 'upgrade.log'}
        _write(directory / 'upgrade.json', evidence)
        with (directory / 'upgrade.log').open('xb') as log:
            result = subprocess.run(command, cwd=directory, env=fixtures.environment, stdin=subprocess.DEVNULL,
                                    stdout=log, stderr=subprocess.STDOUT, timeout=300, check=False)
        _write(directory / 'upgrade.json', evidence | {'exit': result.returncode})
        result.check_returncode()

    def restore(self, fixtures, dump):
        return fixtures.restore(dump, f'target_{self.count + 1}')

    @staticmethod
    def release(fixtures, database):
        fixtures._require_database(database.name)
        fixtures._postgres('dropdb', database.name, capture_output=True)
        del fixtures._oids[database.name]
        del fixtures.databases[database.name]
        if database.filestore.is_dir():
            shutil.rmtree(database.filestore)

    def chrome_session(self, target, viewport, origin):
        profile = target.directory / 'profile'
        return ChromeSession(origin, target.directory, profile=profile, chrome=self.chrome, viewport=viewport)

    @staticmethod
    def browser_evidence(target):
        _write(target.directory / 'browser.json', target.chrome.metadata())
        _write(target.directory / 'network.json', target.chrome.network_records())

    @contextmanager
    def direct_browser(self, target, viewport, *, stage=None):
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
            target.chrome = self.chrome_session(target, viewport, target.origin)
            try:
                with target.chrome as chrome:
                    try:
                        yield chrome
                    finally:
                        self.browser_evidence(target)
            finally:
                if stage is not None and not (target.directory / 'browser.json').is_file():
                    self.browser_evidence(target)
        finally:
            try:
                target.stop()
            finally:
                self.remove_profile(target)

    @asynccontextmanager
    async def linked_browser(self, target, viewport):
        try:
            await target.start_server()
            async with FixtureProxy(target.fixtures.http_port, listen_port=self.port + 6) as proxy:
                target.proxy = proxy
                target.chrome = self.chrome_session(target, viewport, proxy.url)
                try:
                    await asyncio.to_thread(target.chrome.start)
                    yield target
                finally:
                    try:
                        await asyncio.to_thread(target.chrome.close)
                        self.browser_evidence(target)
                    finally:
                        _write(target.directory / 'transport.json', [
                            asdict(event) | {'op': hashlib.sha256(event.op.encode()).hexdigest()} if event.op
                            else asdict(event) for event in proxy.events
                        ])
        finally:
            try:
                await target.stop_server()
            finally:
                self.remove_profile(target)

    @staticmethod
    def remove_profile(target):
        if target.chrome is not None and target.chrome.profile.is_dir():
            shutil.rmtree(target.chrome.profile)

    def scenario_factory(self, fixtures, dump):
        @asynccontextmanager
        async def open_target(label, *, arm, viewport):
            database = await asyncio.to_thread(self.restore, fixtures, dump)
            target = self.target(fixtures, database, label, branch=arm == 'branch')
            try:
                if arm == 'branch':
                    await asyncio.to_thread(self.upgrade, fixtures, database, target.directory)
                async with self.linked_browser(target, viewport) as browser_target:
                    yield browser_target
            finally:
                await asyncio.to_thread(self.release, fixtures, database)
        return open_target

    def parity(self):
        with self.fixtures('parity') as fixtures:
            dumps = {}

            @contextmanager
            def opened_target(preset, arm, label, *, viewport, language, sql, attempt):
                branch = arm == 'branch'
                revision = self.revision if branch else PIN
                seed_label = f'{preset}_seed'
                spec = FixtureSpec(preset=preset, size='large', seed=SEED)
                source = fixtures.repository if branch else fixtures.pinned_root
                attempt.update(pin=PIN, revision=revision, source=str(source), label=label, machine=self.directory.name,
                               viewport=[viewport.width, viewport.height], touch=viewport.touch, fixture_spec=asdict(spec))
                directory = self.target_directory(fixtures, label)
                artifacts = {'attempt': 'attempt.json', 'target': 'target.json', 'server': 'commands.json',
                             'browser': 'browser.json', 'network': 'network.json', 'restore_record': 'restore.json',
                             'restore_log': 'restore.log', 'logging': 'logging.json', 'server_events': 'events.jsonl',
                             'server_sql_errors': 'sql-errors.jsonl'}
                if branch:
                    artifacts.update(upgrade='upgrade.json', upgrade_log='upgrade.log')
                if language != 'en':
                    artifacts.update(language='language.json', language_log='language.log')
                records = {key: str(directory / path) for key, path in artifacts.items()}
                records.update(seed=str(fixtures.run_dir / f'{seed_label}.json'),
                               seed_log=str(fixtures.run_dir / f'{seed_label}-install.log'))
                attempt['commands'] = records

                def stage(phase):
                    attempt['phase'] = phase
                    _write(directory / 'attempt.json', attempt)

                stage('fixture')
                if preset not in dumps:
                    dumps[preset] = fixtures.dump(fixtures.build(seed_label, spec))
                dump = dumps[preset]
                label_db = f'target_{self.count}'
                attempt.update(fixture=dump.name, database=f'{fixtures.namespace}_{label_db}')
                stage('restore')
                database = fixtures.restore(dump, label_db, restore_record=directory / 'restore.json')
                try:
                    stage('target')
                    target = self.target(fixtures, database, label, branch=branch, sql=sql, directory=directory)
                    options = (*fixtures._odoo_options, '--workers=0', '--max-cron-threads=0', target.env['PGOPTIONS'])
                    attempt.update(server_options=options, modules=database.evidence['modules']['installed'])
                    if branch:
                        stage('upgrade')
                        self.upgrade(fixtures, database, directory)
                    if language != 'en':
                        stage('language')
                        self.install_language(target, language)
                    with self.direct_browser(target, viewport, stage=stage) as chrome:
                        stage('runtime')
                        yield ParityTarget(fixtures, database, chrome, target.observer, target.sql_statements,
                                           revision, dump.name, options, self.directory.name, label, records)
                finally:
                    self.release(fixtures, database)

            def open_target(preset, arm, round, sample, *, dark, language, attempt):
                label = f'{preset}-{arm}-{round}-{sample}-{language}-{"dark" if dark else "light"}'
                return opened_target(preset, arm, label, viewport=replace(DESKTOP, dark=dark), language=language,
                                     sql=round < 0, attempt=attempt)

            def supplemental(preset):
                with opened_target(preset, 'branch', f'{preset}-phone-costs', viewport=MOBILE,
                                   language='en', sql=True, attempt={}) as target:
                    return measure_phone_costs(target, _Ui(target, viewport=MOBILE))

            return run_p1(fixtures.run_dir / 'results', open_target, seed=SEED, supplemental=supplemental,
                          render_variants=((True, 'en'), (False, 'ar_001'), (True, 'ar_001')))

    @staticmethod
    def install_language(target, language):
        uid = list(target.database.records['users'].values())
        script = (f'env["res.lang"]._activate_lang({language!r})\n'
                  f'env["res.users"].browse({uid!r}).write({{"lang": {language!r}}})\nenv.cr.commit()\n')
        command = target.fixtures.odoo_command(target.database.name, source=target.source, shell=True)
        _write(target.directory / 'language.json', {'language': language, 'argv': command})
        with (target.directory / 'language.log').open('xb') as log:
            subprocess.run(command, cwd=target.directory, env=target.env, stdout=log, stderr=subprocess.STDOUT,
                           input=script, text=True, check=True, timeout=90)

    def compare_upgrade(self):
        with self.fixtures('upgrade') as fixtures:
            seeds = {name: fixtures.build(f'{name}_seed', FixtureSpec(preset=name, size='large', seed=SEED))
                     for name in ('crm', 'dependents')}

            @contextmanager
            def smoke(database, evidence_dir):
                target = self.target(fixtures, database, 'upgrade-smoke')
                _write(evidence_dir / 'browser-evidence.json', {'directory': str(target.directory)})
                with self.direct_browser(target, DESKTOP) as chrome:
                    yield chrome

            return run_p2(fixtures.run_dir / 'results', fixtures, seeds,
                          observer=lambda database: self.observer(fixtures, database), open_smoke=smoke)

    async def compare_suites(self):
        cancel = Event()

        def compare():
            with self.fixtures('suites') as fixtures:
                return run_p3(fixtures.run_dir / 'results', fixtures, cancel=cancel)

        task = asyncio.create_task(asyncio.to_thread(compare))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            cancel.set()
            await asyncio.gather(task, return_exceptions=True)
            raise


def _native_tests(fixtures, database, directory, classes, *, upgrade):
    args = ('--test-enable', '--stop-after-init', '--log-level=test', '--test-tags',
            ','.join(f'/crm:{cls}' for cls in classes))
    if upgrade:
        args = ('-u', 'crm', *args)
    rows, command = _run_command(directory, fixtures, 'native', fixtures.repository, database.name, args)
    results = _python_evidence(rows)
    command['errors'] += _native_completion(rows, command, database.name, len(results['collected']), results['failures'])
    selected = {key.rsplit(':', 1)[-1].split('.', 1)[0] for key in results['collected']}
    cases = results['cases']
    counts = Counter(case['result'] for case in cases.values())
    errors = [*command['errors'], *results['errors']]
    if selected != set(classes):
        errors.append('Not every selected test class ran.')
    verdict = ('failed' if command['exit'] or counts['failed'] else
               'unverified' if errors or not counts['passed'] else 'skipped' if counts['skipped'] else 'passed')
    return {'verdict': verdict, 'counts': dict(counts), 'cases': cases, 'errors': errors, 'command': command}


def _test_guard(target, expected):
    opener, uid = _authenticated(target)

    def rpc(path, params):
        return _json_rpc(opener, target.origin, path, params)

    stage = _stage_id(target)
    _require(stage != target.database.records['stages']['qualified'], 'The fixture lead is already in the target stage.')
    ready_status, readiness = rpc('/crm/offline/ready', {})
    ready = readiness.get('result', {})
    command = {'model': 'crm.lead', 'method': 'web_save',
               'args': [[target.database.records['leads']['stage']],
                        {'stage_id': target.database.records['stages']['qualified']}],
               'kwargs': {'specification': {}}}
    key = str(uuid4())
    envelope = {'v': 1, 'op': key, 'owner': f'{target.database.name}:{uid}', 'journal': str(uuid4()),
                'seq': 1, 'settled': 0, 'time': time.time_ns() // 1_000_000, 'resend': False,
                'intake': 'online', 'ready': ready.get('registry_hash') or 'guard-absent',
                'trace': {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]}}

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


def _checkpoint_a(runtime, fixtures, dump):
    database = runtime.restore(fixtures, dump)
    directory = fixtures.run_dir / 'checkpoint-a-native'
    directory.mkdir(mode=0o700)
    results = {'server_only': _native_tests(fixtures, database, directory, _A, upgrade=True)}
    runtime.release(fixtures, database)
    for label, expected in (('pin', 404), ('before-update', 'not_ready'), ('upgraded', 'ready')):
        database = runtime.restore(fixtures, dump)
        target = runtime.target(fixtures, database, label, branch=label != 'pin')
        try:
            if label == 'upgraded':
                runtime.upgrade(fixtures, database, target.directory)
            target.start()
            results[label] = _test_guard(target, expected)
        finally:
            target.stop()
            runtime.release(fixtures, database)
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


async def _checkpoint_b(runtime, fixtures, dump, open_target):
    database = await asyncio.to_thread(runtime.restore, fixtures, dump)
    directory = fixtures.run_dir / 'checkpoint-b-native'
    directory.mkdir(mode=0o700)
    try:
        native = await asyncio.to_thread(_native_tests, fixtures, database, directory, _B, upgrade=True)
    finally:
        await asyncio.to_thread(runtime.release, fixtures, database)
    results = {'mobile_and_desktop_tests': native}
    for label, viewport, test in (('phone', MOBILE, _checkpoint_mobile), ('desktop', DESKTOP, _checkpoint_desktop)):
        async def run(label=label, viewport=viewport, test=test):
            async with open_target(f'checkpoint-b-{label}', arm='branch', viewport=viewport) as target:
                return await test(target)
        results[label] = await _capture(run)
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
    except (AssertionError, LookupError, OSError, ValueError, RuntimeError, subprocess.SubprocessError, ExceptionGroup) as error:
        frames = [f'{Path(frame.filename).name}:{frame.lineno} in {frame.name}' for frame in extract_tb(error.__traceback__)]
        return {'verdict': 'failed', 'reason': f'{type(error).__name__}. See the private evidence.', 'frames': frames}
    return result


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
    _require(primary.get('invariants', {}).keys() == set(INVARIANTS), 'The primary evidence omits an invariant.')
    _require(primary.get('matrix_counts') == _group(results)['counts'], 'The reported matrix counts do not match its cases.')
    return primary


async def _checkpoints(runtime, fixtures, dump):
    open_target = runtime.scenario_factory(fixtures, dump)
    a = await _capture(lambda: asyncio.to_thread(_checkpoint_a, runtime, fixtures, dump))
    if a['verdict'] == 'passed':
        b = await _capture(lambda: _checkpoint_b(runtime, fixtures, dump, open_target))
        c = await _capture(lambda: run_checkpoint_c(open_target))
    else:
        b = c = _blocked('Checkpoint A did not pass.')
    d = await _observe(runtime) if a['verdict'] == 'passed' else _blocked('Checkpoint A did not pass.')
    if d['verdict'] != 'passed':
        d.setdefault('not_delivered', ['Live readiness, metrics, dashboard or trace proof did not pass.'])
    checkpoints = dict(A=a, B=b, C=c, D=d)
    _write(runtime.directory / 'checkpoints.json', checkpoints)
    return checkpoints, open_target


async def _observe(runtime):
    try:
        with runtime.fixtures('observability') as observed:
            return await _capture(lambda: run_observability(observed, proxy_port=runtime.port + 6,
                                                        prometheus_port=runtime.port + 4, grafana_port=runtime.port + 5,
                                                        pg_options=runtime.database_options, chrome_binary=runtime.chrome))
    except (OSError, ValueError, RuntimeError, ExceptionGroup) as error:
        return {'verdict': 'failed', 'reason': f'{type(error).__name__} while setting up observability.'}


def _registry_hash(target):
    opener, _uid = _authenticated(target)
    status, body = _json_rpc(opener, target.origin, '/crm/offline/ready', {})
    value = body.get('result', {})
    _require(status == 200 and value.get('registry_hash'), 'The fixture did not report its registry hash.')
    return value['registry_hash'], value['ready']


async def _arrange_pending_upgrade(*, target, count):
    ui = _Ui(target, MOBILE)
    lead = ui.records['leads']['stage']
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.lead, 'stage')
    await asyncio.to_thread(ui.ready)
    initial_hash, _ = await asyncio.to_thread(_registry_hash, target)

    def snapshot():
        return target.observer.business_snapshot([lead])

    before = await asyncio.to_thread(snapshot)
    target.proxy.cut()
    await asyncio.to_thread(ui.go_degraded)
    for index in range(count):
        value = 10000 + index
        await asyncio.to_thread(ui.edit, '.o_form_view [name=expected_revenue] input', str(value))
        await asyncio.to_thread(ui.click, '.o_form_button_save')
        await _eventually(lambda index=index: len(_journal(target.chrome)['queue']) == index + 1,
                          timeout=15, reason='An outage edit did not enter the pending upgrade batch.')

    async def inspect():
        try:
            await target.start_server()
            registry, _ready = await asyncio.to_thread(_registry_hash, target)
            return registry
        finally:
            await target.stop_server()

    async def verify(rows):
        registry, ready = await asyncio.to_thread(_registry_hash, target)
        after = await asyncio.to_thread(snapshot)
        tracking_delta = after['counts']['tracking_values'] - before['counts']['tracking_values']
        return {'new_hash_ready': ready and registry != initial_hash,
                'once_only_business_effects': len(rows) == count == tracking_delta
                and after['rows']['crm_lead'][0]['expected_revenue'] == 9999 + count}

    return {'inspect_interrupted_registry': inspect, 'verify': verify}


async def _mixed_batch(*, target, variants):
    ui = _Ui(target, MOBILE)
    fixtures, observer, proxy, chrome = target.fixtures, target.observer, target.proxy, target.chrome
    records = ui.records
    await asyncio.to_thread(ui.login, records['action_owners']['delete'])
    await asyncio.to_thread(ui.ready)
    high = await asyncio.to_thread(observer.lead_high_watermark)
    lead_ids = [records['leads'][key] for key in (
        'stage', 'contact', 'priority', 'salesperson', 'tags', 'move', 'multi_move', 'delete',
        'archive', 'unarchive', 'won', 'restore', 'lost', 'bare', 'note', 'activity', 'concurrent',
    )]

    def snapshot():
        return observer.business_snapshot(lead_ids, team_ids=records['teams'], created_after_id=high,
                                          activity_ids=records['activities'].values(),
                                          cron_ids=[records['enrichment_cron']])

    before = await asyncio.to_thread(snapshot)
    deliveries = fixtures.webhook.count
    tab = await asyncio.to_thread(chrome.new_tab)
    plans = {variant.id: variant for variant in variants}
    plans['V6'] = replace(plans['V6'], fixture='concurrent')
    plans['V17'] = replace(plans['V17'], fixture='bare')
    order = ['V9', *(variant.id for variant in variants if variant.id != 'V9')]
    entries_by_variant = {}
    try:
        holder = _Ui(target, MOBILE, tab)
        await asyncio.to_thread(holder.open, '/odoo/offline', 'body')
        async with _hold_sender(holder):
            for name in order:
                variant = plans[name]
                proxy.restore()
                await asyncio.to_thread(_prepare, ui, variant)
                await asyncio.to_thread(ui.ready)
                previous = _keys((await asyncio.to_thread(_journal, chrome))['queue'])
                if variant.offline_only:
                    proxy.cut()
                    await asyncio.to_thread(ui.go_degraded)
                await asyncio.to_thread(_ordinary_action, ui, variant, offline=variant.offline_only)
                expected = 2 if name == 'V9' else 1
                entries = await _eventually(lambda: _fresh_entries(chrome, previous, expected), timeout=20,
                                            reason=f'{name} did not journal its changes for the flapping batch.')
                _require(len(entries) == expected, f'{name} journaled an unexpected number of changes.')
                entries_by_variant[name] = entries
            proxy.cut()
    finally:
        await asyncio.to_thread(chrome.close_tab, tab)
    entries = [entry for batch in entries_by_variant.values() for entry in batch]
    _require(not await asyncio.to_thread(observer.ledger, keys=list(_keys(entries))),
             'The held sender dispatched before the flapping started.')

    async def verify(rows):
        after = await asyncio.to_thread(snapshot)
        delta = {key: number - before['counts'][key] for key, number in after['counts'].items()}
        by_key = {row['key']: row for row in rows}
        creates = [by_key[entries_by_variant[name][0]['key']]['res_ids']['crm.lead'][0] for name in ('V8', 'V9', 'V10')]
        dependent = by_key[entries_by_variant['V9'][1]['key']]['res_ids']['crm.lead']
        retired = await _eventually(lambda: _entry_settled(chrome, entries), timeout=drain_window(FLAP_SECONDS),
                                    reason='The flapping batch did not retire.')
        return {'one_effect_per_action': len(by_key) == len(entries) and all(row['outcome'] == 'applied' for row in rows)
                and len(set(creates)) == 3 and dependent == creates[1:2] and delta['crm_lead'] == 2
                and delta['ir_cron_trigger'] == 3 and delta['crm_lead_lost'] == 2 and delta['archived_activities'] == 1
                and fixtures.webhook.count - deliveries == 1,
                'automatic_progress': len(by_key) == len(entries) and any(event.kind == 'restored' for event in proxy.events),
                'retired_all_entries': not retired['queue']}

    return {'variants': order, 'entries': entries, 'verify': verify}


async def _offline(runtime):
    with runtime.fixtures('reconnection', webhook=True) as fixtures:
        seed = await asyncio.to_thread(fixtures.build, 'gate_seed', FixtureSpec(preset='gate', size='focused', seed=SEED))
        dump = await asyncio.to_thread(fixtures.dump, seed)
        checks, open_target = await _checkpoints(runtime, fixtures, dump)
        reason = 'Checkpoints B, C and D must pass first.'
        allowed = all(checks[name]['verdict'] == 'passed' for name in ('B', 'C', 'D'))
        primary = _matrix(await run_primary(open_target, checkpoint_b=checks['B'] if allowed else _blocked(reason),
                                            checkpoint_c=checks['C'], probes={'I9': _mixed_batch}))
        _write(runtime.directory / 'primary.json', primary)
        secondary = await run_secondary(open_target, primary=primary, probes={'S2-upgrade': _arrange_pending_upgrade})
        _write(runtime.directory / 'secondary.json', secondary)
        if allowed:
            async def phone_tour(**_context):
                native = checks['B']['checks']['mobile_and_desktop_tests']['cases']
                return await asyncio.to_thread(_tour_proof, native)

            further = await run_further(open_target, checkpoint_c=checks['C'], checkpoint_d=checks['D'],
                                       probes={'F5': phone_tour})
        else:
            further = _blocked_further(reason, checks['D'])
        _write(runtime.directory / 'further.json', further)
        return _group(checks | {'primary': primary, 'secondary': secondary, 'further': further})


def _no_offline(result):
    why = 'No owned reconnection fixture was available.'
    matrix = {cell.id: _blocked(why) for cell in COVERAGE if not cell.exclusion}
    details = {'checkpoints': dict.fromkeys('ABCD', _blocked(why)),
                   'primary': _group(matrix) | {'matrix': matrix, 'matrix_counts': _group(matrix)['counts'],
                                                'invariants': dict.fromkeys(INVARIANTS, _blocked(why)),
                                                'inapplicable': {cell.id: cell.exclusion for cell in COVERAGE if cell.exclusion}},
                   'secondary': _group(dict.fromkeys(SECONDARY, _blocked(why))),
                   'further': _blocked_further(why, _blocked(why))}
    return result | {'details': details}


def _version(command):
    try:
        output = subprocess.check_output(command, stderr=subprocess.STDOUT, text=True, timeout=15)
        return output.splitlines()[0] if output else None
    except (OSError, subprocess.SubprocessError):
        return None


def _package(name):
    try:
        return version(name)
    except PackageNotFoundError:
        return None


def _git(*args):
    return _evidence_git(_REPOSITORY, *args).decode().strip()


def _reserved_ports(port):
    with ExitStack() as sockets:
        for number in range(port, port + 10):
            listener = sockets.enter_context(socket.socket())
            listener.bind(('127.0.0.1', number))


def _plan(runtime):
    return {'revision': runtime.revision, 'baseline': PIN, 'branch': _git('branch', '--show-current'),
            'merge_base': _git('merge-base', PIN, runtime.revision), 'seed': SEED,
            'versions': {'python': platform.python_version(), 'chrome': _version((runtime.chrome, '--version')),
                         'websocket-client': _package('websocket-client'), 'pylint': _package('pylint'),
                         'eslint': _version((str(_JS / 'eslint'), '--version')),
                         'pg_dump': _version((*runtime.pg, 'pg_dump', '--version')),
                         'postgres': _version((*runtime.pg, 'psql', '-XAtqc', 'SHOW server_version', '-d', 'postgres'))},
            'viewports': {name: asdict(size) for name, size in (('phone', MOBILE), ('desktop', DESKTOP),
                                                              ('large_phone', Viewport(412, 915, touch=True)))},
            'parity_samples': SAMPLES, 'parity_rerun_samples': SAMPLES * 2,
            'outage_seconds': PLANNED_OUTAGE, 'flap_seconds': FLAP_SECONDS, 'durability_cycles': DURABILITY_CYCLES,
            'drain_windows_seconds': {'outage': drain_window(PLANNED_OUTAGE), 'flapping': drain_window(FLAP_SECONDS)},
            'performance_targets': PERFORMANCE_TARGETS, 'port_base': runtime.port,
            'matrix': {cell.id: {'inapplicable': cell.exclusion} if cell.exclusion else {'required': True}
                       for cell in COVERAGE}}


async def _run(runtime):
    result = {}
    for name, operation in (('offline', lambda: _offline(runtime)),
                            ('P1', lambda: asyncio.to_thread(runtime.parity)),
                            ('P2', lambda: asyncio.to_thread(runtime.compare_upgrade)),
                            ('P3', runtime.compare_suites)):
        result[name] = await _capture(operation)
        if name == 'offline' and 'checks' not in result[name]:
            result[name] = _no_offline(result[name])
        _write(runtime.directory / f'{name}.json', result[name])
    return _group(result)


def _arguments(argv):
    parser = argparse.ArgumentParser(description='Test CRM offline on owned Odoo fixtures.')
    parser.add_argument('--scratch', required=True, type=Path, help='Private directory outside the checkout.')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--port-base', type=int, help='First of ten reserved loopback ports for the live gate.')
    mode.add_argument('--staged-review', type=Path, help='Read reviewer JSON and audit the Git index without staging.')
    args = parser.parse_args(argv)
    args.scratch = args.scratch.resolve()
    if (not args.scratch.is_dir() or args.scratch.is_relative_to(_REPOSITORY)
            or args.scratch.stat().st_mode & 0o022):
        parser.error('Use a scratch directory outside the checkout that only you can write to.')
    if args.port_base is not None and not 1024 <= args.port_base <= 65526:
        parser.error('Reserve ten consecutive loopback ports above 1023.')
    return args


def main(argv=None):
    """Run the fixture gate or audit the staged index. Return a nonzero status without complete proof."""
    args = _arguments(argv)
    os.umask(0o077)
    directory = Path(tempfile.mkdtemp(prefix='crm-offline-', dir=args.scratch))
    try:
        _require(_git('rev-parse', f'{PIN}^{{commit}}') == PIN, 'The exact pinned commit is not available.')
        if args.staged_review is not None:
            review = json.loads(args.staged_review.read_text(encoding='utf-8'))
            result = run_staged_audit(_REPOSITORY, directory / 'staged', review=review, eslint=_JS / 'eslint')
        else:
            _require(not _git('status', '--porcelain=v1', '--untracked-files=normal'),
                     'Commit the checkout before running the branch comparison.')
            revision = _git('rev-parse', 'HEAD')
            _reserved_ports(args.port_base)
            runtime = _Runtime(directory, args.port_base, revision)
            _write(directory / 'plan.json', _plan(runtime))
            result = asyncio.run(_run(runtime))
            if _git('rev-parse', 'HEAD') != revision or _git('status', '--porcelain=v1', '--untracked-files=normal'):
                result = result | {'verdict': 'unverified', 'reason': 'The checkout changed during validation.'}
    except EvidenceFailure as error:
        result = _blocked(str(error))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        result = _blocked(f'{type(error).__name__} while opening the gate.')
    _write(directory / 'result.json', result)
    sys.stdout.write(f'CRM offline gate: {result["verdict"]}. Evidence: {directory}\n')
    return 0 if result['verdict'] == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
