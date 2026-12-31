# Part of Odoo. See LICENSE file for full copyright and licensing details.

import ast
import hashlib
import itertools
import json
import os
import random
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tarfile
import threading
import time
from base64 import b64encode
from contextlib import ExitStack, nullcontext, suppress
from dataclasses import asdict, dataclass
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import NamedTemporaryFile

if __name__ == '__main__':
    guidance = 'For gate options, run: python addons/crm/tests/offline_gate/run_gate.py --help\n'
    if sys.argv[1:] in (['-h'], ['--help']):
        sys.stdout.write(f'usage: python fixtures.py (-h | --help)\n{guidance}')
        raise SystemExit(0)
    sys.stderr.write(f'fixtures.py does not run the gate directly.\n{guidance}')
    raise SystemExit(2)

PIN = 'a240a91eb01223f59190f4853f748d675f68eaf2'
ENRICHMENT_MODULES = ('crm_iap_enrich', 'crm_livechat')
GATE_MODULES = ('base_automation', *ENRICHMENT_MODULES)
LEAD_COUNTS = {'focused': 48, 'large': 10_000}
DATABASE_PRESETS = ('crm', 'dependents', 'gate', 'crm_only', 'enrichment', 's3')
RESULT = 'OFFLINE_FIXTURE_RESULT='
ENRICH_CRON = 'crm_iap_enrich.ir_cron_lead_enrichment'
SENTINEL = 'Offline fixture automation ran'
FIXTURE_TAG = 'Offline fixture seed'
PIPELINE = '/odoo/action-crm.crm_lead_action_pipeline'
_WEBHOOK_HOST = '127.0.0.1'
_WEBHOOK_LOGIN = 'offline-gate'
_WEBHOOK_READ_TIMEOUT = 2
_DATABASE_CLEANUP_TIMEOUT = 15
_DATABASE_DROP_TIMEOUT = 180
_RESTORE_TIMEOUT = 300
_RESTORE_EXIT_GRACE = 5
_DATABASE_NAME_LOCK = "SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtextextended(:'fixture_db', 0));\n"


@dataclass(frozen=True)
class FixtureSpec:
    preset: str = 'crm'
    size: str = 'large'
    seed: int = 148
    owner: str = 'primary'

    def __post_init__(self):
        if self.preset not in DATABASE_PRESETS or self.size not in LEAD_COUNTS:
            message = 'Unknown fixture preset or size.'
            raise ValueError(message)
        if self.owner not in ('primary', 'secondary'):
            message = 'Unknown fixture owner set.'
            raise ValueError(message)

    @property
    def lead_count(self):
        return LEAD_COUNTS[self.size]

    @property
    def skip_auto_install(self):
        return self.preset in ('crm_only', 'enrichment', 'gate')

    @property
    def with_demo(self):
        return self.preset in ('crm_only', 'enrichment', 'dependents')


def _manifest_graph(root):
    graph = {}
    for folder in ('addons', 'odoo/addons'):
        for path in sorted((root / folder).glob('*/__manifest__.py')):
            name = path.parent.name
            if name in graph:
                raise ValueError(f'Duplicate add-on manifest: {name}')
            graph[name] = ast.literal_eval(path.read_bytes().decode('utf-8-sig'))
    return graph


def _closure(graph, names):
    seen = set()
    pending = list(names)
    while pending:
        name = pending.pop()
        if name not in seen:
            seen.add(name)
            pending.extend(graph.get(name, {}).get('depends', ()))
    return seen


def module_inventory(root, spec):
    graph = _manifest_graph(root)
    direct = {name for name, manifest in graph.items() if 'crm' in manifest.get('depends', ())}
    indirect = {name for name in graph.keys() - direct - {'crm'} if 'crm' in _closure(graph, [name])}
    candidates = {'crm'} | (direct | indirect if spec.preset == 'dependents' else set())
    if spec.preset == 'gate':
        candidates.update(GATE_MODULES)
    elif spec.preset == 'enrichment':
        candidates.update(ENRICHMENT_MODULES)
    excluded = {}
    for name in sorted(candidates):
        unavailable = sorted(dep for dep in _closure(graph, [name]) if dep not in graph or not graph[dep].get('installable', True))
        if unavailable:
            excluded[name] = f'Missing or non-installable dependencies: {", ".join(unavailable)}'
    if (excluded and spec.preset != 'dependents') or 'crm' in excluded:
        raise ValueError(f'Required add-ons are not installable: {excluded}')
    selected = sorted(candidates - excluded.keys())
    closure = sorted(_closure(graph, selected))
    demo = sorted(name for name in closure if graph[name].get('demo')) if spec.with_demo else []
    return {'direct': sorted(direct), 'indirect': sorted(indirect), 'excluded': excluded,
            'selected': selected, 'dependency_closure': closure, 'expected_demo': demo}


class _WebhookHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        if not self.server._authenticates(self.headers):
            self.send_response(401)
            self.send_header('WWW-Authenticate', 'Basic realm="offline-fixture"')
            self.end_headers()
            return
        if (lead_id := self._read_delivery()) is None:
            self.send_error(400)
            return
        self.server.record_delivery(lead_id)
        self.send_response(204)
        self.end_headers()

    def _read_delivery(self):
        size = self.headers.get('Content-Length', '')
        length = int(size) if re.fullmatch(r'[0-9]{1,4}', size) else 0
        if self.path != '/offline-fixture' or not 0 < length <= 4096:
            return None
        body = self._read_body(length)
        if body is None:
            return None
        try:
            data = json.loads(body)
        except (ValueError, RecursionError):
            return None
        if not isinstance(data, dict) or data.get('_model') != 'crm.lead' or type(data.get('_id')) is not int:
            return None
        return data['_id']

    def _read_body(self, length):
        deadline = time.monotonic() + _WEBHOOK_READ_TIMEOUT
        body = bytearray()
        while length:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                message = 'Webhook body read timed out.'
                raise TimeoutError(message)
            self.connection.settimeout(remaining)
            chunk = self.rfile.read1(length)
            if not chunk:
                return None
            length -= len(chunk)
            body.extend(chunk)
        return body

    def log_message(self, *args):
        return


def _rollback_startup(release):
    def rollback(_exc_type, error, _traceback):
        try:
            release()
        except BaseException as cleanup_error:
            if error is None:
                raise
            error.add_note(f'Fixture startup cleanup also failed: {cleanup_error}.')

    return rollback


def _install_webhook_auth(url, credential_file):
    from requests.adapters import HTTPAdapter  # noqa: PLC0415
    from requests.sessions import Session  # noqa: PLC0415
    from requests.utils import select_proxy  # noqa: PLC0415

    authorization = Path(credential_file).read_text(encoding='ascii')
    rebuild_auth = Session.rebuild_auth
    send = HTTPAdapter.send

    def rebuild_redirect_auth(session, request, response):
        rebuild_auth(session, request, response)
        request._offline_gate_redirect = True

    def send_webhook(adapter, request, stream=False, timeout=None, verify=True, cert=None, proxies=None):
        if (request.method != 'POST' or request.url != url
                or getattr(request, '_offline_gate_redirect', False) or select_proxy(url, proxies)):
            return send(adapter, request, stream, timeout, verify, cert, proxies)
        outgoing = request.copy()
        outgoing.headers['Authorization'] = authorization
        try:
            return send(adapter, outgoing, stream, timeout, verify, cert, proxies)
        finally:
            outgoing.headers = request.headers.copy()

    Session.rebuild_auth = rebuild_redirect_auth
    HTTPAdapter.send = send_webhook


class WebhookSink(ThreadingHTTPServer):
    daemon_threads = False

    def __init__(self, port):
        password = secrets.token_urlsafe(32)
        self._credential = b64encode(f'{_WEBHOOK_LOGIN}:{password}'.encode('ascii'))
        self._lock = threading.Lock()
        self._connections = set()
        self._deliveries = []
        self._worker = threading.Thread(target=self.serve_forever, daemon=True)
        with ExitStack() as startup:
            super().__init__((_WEBHOOK_HOST, port), _WebhookHandler)
            startup.push(_rollback_startup(self._abort_start))
            self._worker.start()
            startup.pop_all()

    def _abort_start(self):
        if self._worker.is_alive():
            self.close()
        else:
            self.server_close()

    def process_request(self, request, client_address):
        request.settimeout(_WEBHOOK_READ_TIMEOUT)
        with self._lock:
            self._connections.add(request)
        super().process_request(request, client_address)

    def close_request(self, request):
        try:
            super().close_request(request)
        finally:
            with self._lock:
                self._connections.discard(request)

    def handle_error(self, request, client_address):
        if not isinstance(sys.exception(), (BrokenPipeError, ConnectionResetError)):
            super().handle_error(request, client_address)

    def _authenticates(self, headers):
        credentials = headers.get_all('Authorization', ())
        if len(credentials) != 1:
            return False
        parts = credentials[0].split(None, 1)
        if len(parts) != 2 or parts[0].lower() != 'basic':
            return False
        return secrets.compare_digest(parts[1].encode('latin-1'), self._credential)

    def _write_authorization(self, stream):
        stream.write(f'Basic {self._credential.decode("ascii")}')

    @property
    def url(self):
        return f'http://{_WEBHOOK_HOST}:{self.server_port}/offline-fixture'

    @property
    def count(self):
        with self._lock:
            return len(self._deliveries)

    def deliveries(self, after):
        with self._lock:
            return tuple(self._deliveries[after:])

    def record_delivery(self, lead_id):
        with self._lock:
            self._deliveries.append(lead_id)

    def close(self):
        self.shutdown()
        with self._lock:
            connections = tuple(self._connections)
        for connection in connections:
            with suppress(OSError):
                connection.shutdown(socket.SHUT_RDWR)
        self.server_close()
        self._worker.join()

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self.close()


@dataclass(frozen=True)
class FixtureDatabase:
    name: str
    data_dir: Path
    spec: FixtureSpec
    evidence: dict

    @property
    def filestore(self):
        return self.data_dir / 'filestore' / self.name

    @property
    def records(self):
        return self.evidence['records']


class FixtureEvidenceError(RuntimeError):
    """The fixture could not provide the expected database evidence."""


class GateFixtures:
    """Keep seed databases, browser profiles and evidence separate from the checkout."""

    def __init__(self, run_dir, repository, *, pg_port, database_prefix='crm_gate', odoo_command=None,
                 odoo_options=(), pg_command=(), http_port=8069, webhook_port=None, environment=None):
        self.repository = Path(repository).resolve(strict=True)
        self.run_dir = Path(run_dir).resolve()
        if self.run_dir.is_relative_to(self.repository):
            message = 'Keep fixture data outside the checkout.'
            raise ValueError(message)
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,23}', database_prefix):
            message = 'Use a lowercase fixture database prefix of up to 24 characters.'
            raise ValueError(message)
        self.namespace = f'{database_prefix}_{secrets.token_hex(6)}'
        self._odoo_command = tuple(odoo_command or ())
        self._odoo_options = tuple(odoo_options)
        self._pg_command = tuple(pg_command)
        self.pg_port = pg_port
        self.http_port = http_port
        defaults = {key: os.environ[key] for key in ('HOME', 'PATH', 'LANG', 'LC_ALL', 'TZ') if key in os.environ}
        self._env = defaults | (environment or {}) | {'PYTHONDONTWRITEBYTECODE': '1'}
        self._env['XDG_CACHE_HOME'] = str(self.run_dir / 'cache')
        self._env.setdefault('TMPDIR', str(self.run_dir))
        self._env['no_proxy'] = '127.0.0.1,localhost'
        self._env['NO_PROXY'] = self._env['no_proxy']
        self.pinned_root = self.run_dir / 'pin'
        self._pin_exported = False
        self._pin_created = False
        self.databases = {}
        self._oids = {}
        self._without_auto_install = set()
        self._pending_databases = {}
        self._drop_attempted = set()
        self._cleanup_failures = {}
        self._closed = False
        self._dumps = {}
        self._profiles = set()
        self._passwords = {role: secrets.token_urlsafe(24) for role in ('admin', 'manager', 'a', 'b', 'c')}
        self._sequence = itertools.count(1)
        self.webhook = None
        self._webhook_bootstrap = None
        with ExitStack() as startup:
            self.run_dir.mkdir(mode=0o700)
            startup.push(_rollback_startup(self.run_dir.rmdir))
            data_dir = self._data_dir()
            data_dir.mkdir(mode=0o700)
            startup.push(_rollback_startup(data_dir.rmdir))
            if webhook_port is not None:
                self.webhook = WebhookSink(webhook_port)
                startup.push(_rollback_startup(self.webhook.close))
                bootstrap = data_dir / '.webhook-python'
                bootstrap.mkdir(mode=0o700)
                startup.push(_rollback_startup(lambda: self._remove_tree(bootstrap)))
                with NamedTemporaryFile(mode='w', encoding='ascii', dir=bootstrap, delete=False) as stream:
                    self.webhook._write_authorization(stream)
                    credential_file = stream.name
                with (bootstrap / 'sitecustomize.py').open('x', encoding='ascii') as stream:
                    provider = str(Path(__file__).resolve())
                    stream.write(f'from runpy import run_path\n'
                                 f'run_path({provider!a})["_install_webhook_auth"]({self.webhook.url!a}, {credential_file!a})\n')
                self._webhook_bootstrap = bootstrap
            startup.pop_all()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        try:
            self.close()
        except BaseException as cleanup_error:
            if exc is None:
                raise
            exc.add_note(f'Fixture cleanup also failed: {cleanup_error} See {self.run_dir / "cleanup.json"}.')

    def credentials(self, role):
        return ('admin' if role == 'admin' else f'offline-gate-{role}', self._passwords[role])

    def _postgres_command(self, program, *args, prefix=()):
        return [*self._pg_command, *prefix, program, '--no-password', *args]

    def _postgres(self, program, *args, **kwargs):
        return subprocess.run(self._postgres_command(program, *args),
                              cwd=self.run_dir, env=self._env, check=True, **kwargs)

    def _database_sql(self, name, query, *options, cleanup=False, timeout=None, connect_to_fixture=False):
        if connect_to_fixture:
            self._require_database(name)
        if cleanup:
            query = "SET statement_timeout = '10s';\n" + query
            options = ('-b', *options)
            if timeout is None:
                timeout = _DATABASE_CLEANUP_TIMEOUT
        return self._postgres('psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-v', f'fixture_db={name}', *options,
                              '-d', name if connect_to_fixture else 'postgres', capture_output=True, text=True,
                              input=query, timeout=timeout, start_new_session=cleanup).stdout.strip()

    def _oid(self, name):
        return self._database_sql(name, "SELECT oid FROM pg_catalog.pg_database WHERE datname = :'fixture_db';\n")

    def _require_database(self, database):
        if not (oid := self._oids.get(database)) or self._oid(database) != oid:
            message = 'That database does not belong to this fixture run.'
            raise ValueError(message)

    def _pending_database_sql(self, name, limit, query, *, cleanup=False):
        return self._database_sql(name, _DATABASE_NAME_LOCK + query, '-v', f'fixture_limit={limit}', cleanup=cleanup)

    def _pending_oid(self, name, *, cleanup=False):
        query = """
            SELECT CASE WHEN datconnlimit = :'fixture_limit'::integer AND pg_catalog.pg_get_userbyid(datdba) = current_user
                        THEN oid::text ELSE 'unowned' END
              FROM pg_catalog.pg_database WHERE datname = :'fixture_db';
        """
        oid = self._pending_database_sql(name, self._pending_databases[name], query, cleanup=cleanup)
        if oid == 'unowned':
            raise ValueError(f'Database {name} does not have the fixture run\'s creation marker.')
        return oid

    def _new_database(self, label, *, skip_auto_install=False):
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,24}', label):
            message = 'Use a lowercase fixture label of up to 25 characters.'
            raise ValueError(message)
        name = f'{self.namespace}_{label}'
        if name in self._oids or name in self._pending_databases:
            raise ValueError(f'This fixture run has already allocated {name}.')
        self._drop_attempted.discard(name)
        limit = self._pending_databases[name] = (1 << 30) + secrets.randbelow(1 << 30)
        self._pending_database_sql(name, limit, 'CREATE DATABASE :"fixture_db" TEMPLATE template0 CONNECTION LIMIT :fixture_limit;\n')
        oid = self._pending_oid(name)
        if not oid:
            raise RuntimeError(f'Could not find the database just created: {name}.')
        self._oids[name] = oid
        if skip_auto_install:
            self._without_auto_install.add(name)
        del self._pending_databases[name]
        return name

    def _drop_database(self, name):
        if name in self._drop_attempted or (name not in self._oids and name not in self._pending_databases):
            return False
        self._drop_attempted.add(name)
        if name not in self._oids and (oid := self._pending_oid(name, cleanup=True)):
            self._oids[name] = oid
        if name in self._oids:
            query = _DATABASE_NAME_LOCK + r'''
                SELECT EXISTS (SELECT FROM pg_catalog.pg_database
                                 WHERE datname = :'fixture_db' AND oid = :'fixture_oid'::oid) AS fixture_owned
                \gset
                \if :fixture_owned
                    SET lock_timeout = '10s';
                    SET statement_timeout = 0;
                    DROP DATABASE :"fixture_db";
                \else
                    \echo unowned
                \endif
            '''
            oid = self._oids[name]
            if self._database_sql(name, query, '-v', f'fixture_oid={oid}', cleanup=True,
                                  timeout=_DATABASE_DROP_TIMEOUT) == 'unowned':
                raise ValueError(f'Database {name} no longer matches fixture OID {oid}.')
            del self._oids[name]
            self._without_auto_install.discard(name)
        self._pending_databases.pop(name, None)
        return True

    def release(self, database, *, original=None):
        name = database.name
        resource = f'database {name}'
        oid = self._oids.get(name)
        try:
            if self._drop_database(name):
                self.databases.pop(name, None)
                resource = f'filestore {name}'
                self._remove_tree(self._data_dir() / 'filestore' / name)
        except BaseException as error:
            self._record_cleanup_failure(resource, error, database=name, oid=oid)
            try:
                self._write_evidence('cleanup', self._cleanup_failures)
            except (OSError, ValueError, TypeError, KeyboardInterrupt, SystemExit) as evidence_error:
                error.add_note(f'Could not write fixture cleanup evidence: {evidence_error}')
            if original is None:
                raise
            original.add_note(f'Fixture cleanup also failed: {error}. See {self.run_dir / "cleanup.json"}.')

    def _data_dir(self):
        path = self.run_dir / 'data'
        if path.resolve() != path:
            message = 'The fixture data directory must not be a symlink.'
            raise ValueError(message)
        return path

    def fresh_profile(self):
        profile = self.run_dir / f'profile-{next(self._sequence)}'
        profile.mkdir(mode=0o700)
        self._profiles.add(profile)
        return profile

    def remove_profile(self, profile):
        if profile not in self._profiles:
            message = 'That browser profile does not belong to this fixture run.'
            raise ValueError(message)
        self._profiles.remove(profile)
        self._remove_tree(profile)

    @staticmethod
    def _remove_tree(path):
        if path.resolve() != path:
            raise ValueError(f'Refusing to remove the symlinked fixture directory {path}.')
        with suppress(FileNotFoundError):
            shutil.rmtree(path)

    def _remove_pin(self):
        self._pin_exported = self._pin_created = False
        self._remove_tree(self.pinned_root)

    def export_pin(self):
        if not self._pin_exported:
            self.pinned_root.mkdir(mode=0o700)
            self._pin_created = True
            archive = ['git', 'archive', PIN]
            try:
                with subprocess.Popen(archive, cwd=self.repository, stdout=subprocess.PIPE, env=self._env) as process:
                    with tarfile.open(fileobj=process.stdout, mode='r|') as contents:
                        contents.extractall(self.pinned_root, filter='data')
                    subprocess.CompletedProcess(archive, process.wait()).check_returncode()
            except BaseException as error:
                try:
                    self._remove_pin()
                except (OSError, ValueError, RuntimeError, KeyboardInterrupt, SystemExit) as cleanup_error:
                    self._record_cleanup_failure('pinned export', cleanup_error)
                    error.add_note(f'Could not remove the partial pinned export: {cleanup_error}.')
                raise
            self._pin_exported = True
        return self.pinned_root

    def odoo_command(self, database, *args, source=None, shell=False, other_databases=()):
        """Build a loopback command; run it from the selected source tree when using a wrapper."""
        for name in (database, *other_databases):
            self._require_database(name)
        source = Path(source or self.export_pin()).resolve(strict=True)
        launcher = self._odoo_command or (sys.executable, '-B', str(source / 'odoo-bin'))
        databases = (database, *other_databases)
        install_policy = ['--skip-auto-install'] if self._without_auto_install.intersection(databases) else []
        return [*launcher, 'shell' if shell else 'server', *self._odoo_options, *install_policy, *args,
                '-d', ','.join(databases), '--db-filter', '^(' + '|'.join(databases) + ')$',
                '--data-dir', str(self._data_dir()), '--http-interface', '127.0.0.1',
                '--http-port', str(self.http_port), '--workers', '0', '--max-cron-threads', '0']

    @property
    def environment(self):
        env = self._env.copy()
        if self._webhook_bootstrap is not None:
            paths = [str(self._webhook_bootstrap)]
            if env.get('PYTHONPATH'):
                paths.append(env['PYTHONPATH'])
            env['PYTHONPATH'] = os.pathsep.join(paths)
        return env

    def _shell(self, name, operation, *, source=None, timeout=None, **values):
        path = str(Path(__file__).resolve())
        root = source or self.export_pin()
        statement = f'import runpy\nrunpy.run_path({path!r})["_orm_entry"](env, {operation!r}, {values!r})\n'
        command = self.odoo_command(name, '--log-level=warn', source=root, shell=True)
        result = subprocess.run(command, cwd=root, env=self.environment, input=statement, text=True, capture_output=True,
                                check=False, timeout=timeout)
        if result.returncode:
            exception_names = re.findall(r'^([A-Za-z_][\w.]*(?:Error|Exception|Violation)):', result.stderr, re.MULTILINE)
            kind = exception_names[-1] if exception_names else f'exit {result.returncode}'
            raise FixtureEvidenceError(f'Odoo fixture operation {operation} failed in {name}: {kind}.')
        for line in result.stdout.splitlines():
            if line.startswith(RESULT):
                return json.loads(line.removeprefix(RESULT))
        raise FixtureEvidenceError(f'Odoo fixture operation {operation} returned no evidence in {name}.')

    def build(self, label, spec, *, branch_revision=None, persist_install_log=True, render_seed=False):
        root = self.repository if branch_revision is not None else self.export_pin()
        inventory = module_inventory(root, spec)
        if spec.preset == 'gate' and self.webhook is None:
            message = 'The gate preset needs a loopback webhook sink.'
            raise ValueError(message)
        name = self._new_database(label, skip_auto_install=spec.skip_auto_install)
        args = ['-i', ','.join(inventory['selected']), '--stop-after-init', '--no-http']
        if spec.with_demo:
            args.append('--with-demo')
        elif spec.preset == 's3':
            args.append('--skip-auto-install')
        command = self.odoo_command(name, *args, source=root)
        evidence = {'database': name, 'revision': branch_revision or PIN, 'spec': asdict(spec), 'modules': inventory,
                    'install_command': command}
        output = (self.run_dir / f'{label}-install.log').open('x') if persist_install_log else nullcontext(subprocess.DEVNULL)
        with output as log:
            result = subprocess.run(command, cwd=root, env=self._env, stdout=log, stderr=subprocess.STDOUT, check=False)
        evidence['install_exit'] = result.returncode
        self._write_evidence(label, evidence)
        result.check_returncode()
        modules = self._shell(name, 'modules', source=root)
        missing = sorted(set(inventory['dependency_closure']) - set(modules['installed']))
        missing_demo = sorted(set(inventory['expected_demo']) - set(modules['demo']))
        unexpected = sorted(set(modules['installed']) - set(inventory['dependency_closure'])) if spec.skip_auto_install else []
        evidence.update(modules=inventory | modules, missing_modules=missing, missing_demo=missing_demo,
                        unexpected_modules=unexpected)
        self._write_evidence(label, evidence)
        if missing or missing_demo or unexpected:
            raise FixtureEvidenceError(f'Unexpected fixture add-on or demo inventory in {name}; see {label}.json.')
        roles = ('a', 'b') if spec.owner == 'primary' else ('c',)
        evidence['records'] = self._shell(name, 'seed', source=root, spec=asdict(spec),
                                          identities={r: self.credentials(r) for r in (*roles, 'manager', 'admin')},
                                          webhook=self.webhook.url if spec.preset == 'gate' else None)
        database = FixtureDatabase(name, self._data_dir(), spec, evidence)
        if render_seed:
            evidence['render_data'] = self._shell(name, 'f10_render_seed', source=root,
                                                  lead_id=database.records['leads']['move'],
                                                  manager_id=database.records['users']['manager'])
        evidence['snapshot'] = self.snapshot(database, source=root)
        self._write_evidence(label, evidence)
        if evidence['snapshot']['leads'] != spec.lead_count:
            raise FixtureEvidenceError(f'The seed in {name} does not have {spec.lead_count} fixture leads.')
        self.databases[name] = database
        return database

    def _write_evidence(self, label, evidence):
        (self.run_dir / f'{label}.json').write_text(json.dumps(evidence, indent=2, sort_keys=True) + '\n')

    def snapshot(self, database, *, source=None, timeout=None):
        facts = self._shell(database.name, 'snapshot', source=source, timeout=timeout, records=database.records)
        filestore = database.filestore.resolve(strict=True)
        for attachment in facts['attachments']:
            path = (filestore / (attachment['store_fname'] or '')).resolve()
            if not path.is_relative_to(filestore) or not path.is_file():
                raise RuntimeError(f'Fixture attachment {attachment["id"]} is missing from the filestore.')
            with path.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha1').hexdigest() != attachment['checksum']:
                    raise RuntimeError(f'Fixture attachment {attachment["id"]} does not match its checksum.')
        facts['filestore'] = _filestore_checksum(filestore)
        return facts

    def align_sequences(self, first, second):
        """Match the next allocations of two idle comparison fixtures without changing their rows."""
        read = r'''
            SELECT pg_catalog.format('SELECT pg_catalog.json_build_array(%L, %L, last_value, is_called) FROM %I.%I',
                                     schemaname, sequencename, schemaname, sequencename)
              FROM pg_catalog.pg_sequences
            \gexec
        '''
        write = '''
            SELECT pg_catalog.setval(pg_catalog.format('%I.%I', position->>0, position->>1)::pg_catalog.regclass,
                                     (position->>2)::bigint, (position->>3)::boolean)
              FROM pg_catalog.jsonb_array_elements(:'positions'::jsonb) AS position;
        '''
        states = []
        for database in (first, second):
            rows = self._database_sql(database.name, read, connect_to_fixture=True)
            states.append({(schema, name): (value, called)
                           for schema, name, value, called in map(json.loads, filter(None, rows.split('\n')))})
        shared = sorted(states[0].keys() & states[1].keys())
        for database, own, other in ((first, *states), (second, *reversed(states))):
            positions = [(*key, *other[key]) for key in shared if own[key] < other[key]]
            if positions:
                self._database_sql(database.name, write, '-v', f'positions={json.dumps(positions)}',
                                   connect_to_fixture=True)

    def clear_fixture_stage_starts(self, database):
        """Leave fixture leads without a recorded start for their current stage interval."""
        self._database_sql(database.name, '''
            UPDATE public.crm_lead
               SET duration_tracking = duration_tracking - 'd'
             WHERE duration_tracking ? 'd';
        ''', connect_to_fixture=True)

    def dump(self, database):
        self._require_database(database.name)
        destination = self.run_dir / f'dump-{database.name}'
        destination.mkdir(mode=0o700)
        self._dumps[destination] = database
        with (destination / 'postgres.dump').open('xb') as stream:
            self._postgres('pg_dump', '-Fc', '--no-owner', '-d', database.name, stdout=stream)
        shutil.copytree(database.filestore, destination / 'filestore')
        return destination

    def _quiesce_restore(self, name, application):
        query = _DATABASE_NAME_LOCK + r'''
            SELECT EXISTS (SELECT FROM pg_catalog.pg_database
                            WHERE datname = :'fixture_db' AND oid = :'fixture_oid'::oid) AS fixture_owned
            \gset
            \if :fixture_owned
                ALTER DATABASE :"fixture_db" ALLOW_CONNECTIONS false;
                WITH owned AS MATERIALIZED (
                    SELECT pid FROM pg_catalog.pg_stat_activity
                     WHERE datid = :'fixture_oid'::oid AND usename = current_user AND application_name = :'application'
                ) SELECT pid FROM owned WHERE pg_catalog.pg_terminate_backend(pid, 3000);
                SELECT EXISTS (SELECT FROM pg_catalog.pg_stat_activity WHERE datid = :'fixture_oid'::oid
                                AND usename = current_user AND application_name = :'application') AS restore_live
                \gset
                \if :restore_live
                    \echo live
                \endif
            \else
                \echo unowned
            \endif
        '''
        rows = self._database_sql(name, query, '-v', f'fixture_oid={self._oids[name]}', '-v', f'application={application}',
                                  cleanup=True).splitlines()
        if any(not row.isdecimal() for row in rows):
            raise RuntimeError(f'Cannot confirm restore backend exit for {name}.')
        return [int(row) for row in rows]

    @staticmethod
    def _check_restore_cancelled(cancelled):
        if cancelled is not None and cancelled.is_set():
            message = 'Fixture restore was cancelled.'
            raise InterruptedError(message)

    def _wait_restore(self, process, command, cancelled):
        deadline = time.monotonic() + _RESTORE_TIMEOUT
        while (remaining := deadline - time.monotonic()) > 0:
            self._check_restore_cancelled(cancelled)
            try:
                exit_code = process.wait(timeout=min(remaining, .1))
            except subprocess.TimeoutExpired:
                continue
            if exit_code == 124:
                break
            subprocess.CompletedProcess(command, exit_code).check_returncode()
            return
        raise subprocess.TimeoutExpired(command, _RESTORE_TIMEOUT)

    def _restore_archive(self, name, archive, cancelled, *, report=None, log=None):
        application = f'crm_gate_restore_{secrets.token_hex(12)}'
        runner = ['env', f'PGAPPNAME={application}', 'timeout', '--kill-after=2s', f'{_RESTORE_TIMEOUT}s']
        command = self._postgres_command('pg_restore', '--exit-on-error', '--no-owner', '-d', name, prefix=runner)
        label = f'restore-{name}-{application}'
        evidence = {'argv': command, 'database': name, 'oid': self._oids[name], 'application': application,
                    'archive': str(archive), 'stdin': str(archive), 'cwd': str(self.run_dir),
                    'filestore': str(archive.parent / 'filestore'), 'exit': None,
                    'timeout_seconds': _RESTORE_TIMEOUT, 'state': 'starting'}
        if log is not None:
            evidence['log'] = log.name

        def save_evidence():
            self._write_evidence(label, evidence)
            if report is not None:
                report.seek(0)
                report.write(json.dumps(evidence, indent=2, sort_keys=True) + '\n')
                report.truncate()
                report.flush()

        save_evidence()
        process = None
        try:
            self._check_restore_cancelled(cancelled)
            self._require_database(name)
            with archive.open('rb') as stream:
                process = subprocess.Popen(command, cwd=self.run_dir, env=self._env, stdin=stream,
                                           stdout=log if log is not None else subprocess.DEVNULL,
                                           stderr=subprocess.STDOUT)
                evidence['client_pid'] = process.pid
                self._wait_restore(process, command, cancelled)
                evidence['state'] = 'completed'
        except BaseException as error:
            evidence.update(state='failed', error_type=type(error).__name__)
            if process is not None:
                try:
                    evidence['terminated_backends'] = self._quiesce_restore(name, application)
                except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as cleanup_error:
                    self._drop_attempted.add(name)
                    self._record_cleanup_failure(f'database {name}', cleanup_error, database=name)
                    error.add_note(f'Restore backend exit is unverified; retained {name}.')
                finally:
                    try:
                        process.wait(timeout=_RESTORE_EXIT_GRACE)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
                        evidence['client_killed'] = True
            raise
        finally:
            if process is not None:
                evidence['exit'] = process.returncode
            original = sys.exception()
            try:
                save_evidence()
            except OSError as error:
                if original is None:
                    raise
                original.add_note(f'Cannot save restore outcome ({type(error).__name__}).')
        return evidence

    def _verify_restore(self, database, source, snapshot):
        if self.snapshot(database, source=source, timeout=_RESTORE_TIMEOUT) != snapshot:
            raise FixtureEvidenceError(f'The restored fixture in {database.name} differs from its seed.')

    def _restore_record(self, path):
        path = self.run_dir / path
        if path.suffix != '.json' or not path.is_relative_to(self.run_dir) or path.resolve() != path:
            message = 'Keep restore evidence in an unused JSON path inside the fixture run directory.'
            raise ValueError(message)
        return path

    def restore(self, dump, label, *, cancelled=None, restore_record=None):
        if dump not in self._dumps or dump.resolve() != dump:
            message = 'That dump does not belong to this fixture run.'
            raise ValueError(message)
        path = self._restore_record(restore_record) if restore_record is not None else None
        self._check_restore_cancelled(cancelled)
        original = self._dumps[dump]
        name = self._new_database(label, skip_auto_install=original.spec.skip_auto_install)
        restored = FixtureDatabase(name, self._data_dir(), original.spec, original.evidence | {'database': name})
        try:
            with ExitStack() as files:
                report = files.enter_context(path.open('x+', encoding='utf-8')) if path is not None else None
                log = files.enter_context(path.with_suffix('.log').open('xb')) if path is not None else None
                restored.evidence['restore'] = self._restore_archive(name, dump / 'postgres.dump', cancelled,
                                                                    report=report, log=log)
            self._check_restore_cancelled(cancelled)
            shutil.copytree(dump / 'filestore', restored.filestore)
            source = self.repository if original.evidence['revision'] != PIN else None
            self._verify_restore(restored, source, original.evidence['snapshot'])
        except BaseException as error:
            self.release(restored, original=error)
            raise
        self.databases[name] = restored
        return restored

    def sentinel(self, database, check, *, enabled=True, source=None):
        if check not in ('G5', 'F2') or database.spec.preset != 'gate':
            message = 'The sentinel is only for the gate eligibility checks.'
            raise ValueError(message)
        return self._shell(database.name, 'sentinel', enabled=enabled, source=source)

    def sentinel_count(self, database, *, source=None):
        return self._shell(database.name, 'sentinel_count', source=source)

    def check_login(self, database, role):
        login, password = self.credentials(role)
        return self._shell(database.name, 'login', login=login, password=password)

    def _record_cleanup_failure(self, resource, error, *, database=None, oid=None):
        error.add_note(f'Fixture resource: {resource}')
        details = {'type': type(error).__name__, 'message': str(error)}
        if database is not None:
            details.update(database=database, oid=oid or self._oids.get(database))
        for field in ('errno', 'returncode', 'timeout', 'cmd', 'stdout', 'stderr'):
            if (value := getattr(error, field, None)) is not None:
                if isinstance(value, bytes):
                    value = value.decode(errors='replace')
                elif field == 'cmd' and isinstance(value, (list, tuple)):
                    value = [os.fsdecode(arg) for arg in value]
                details[field] = value
        self._cleanup_failures[resource] = details

    def close(self):
        if self._closed:
            return
        self._closed = True
        errors = {}

        def attempt(resource, cleanup, *args, **facts):
            try:
                cleanup(*args)
            except (OSError, ValueError, TypeError, RuntimeError, subprocess.SubprocessError,
                    KeyboardInterrupt, SystemExit, BaseExceptionGroup) as error:
                errors[resource] = error
                self._record_cleanup_failure(resource, error, **facts)

        if self.webhook is not None:
            webhook, self.webhook = self.webhook, None
            attempt('webhook', webhook.close)
        if self._webhook_bootstrap is not None:
            bootstrap, self._webhook_bootstrap = self._webhook_bootstrap, None
            attempt('webhook credentials', self._remove_tree, bootstrap)
        for name in reversed(tuple(self._oids | self._pending_databases)):
            if name not in self._drop_attempted:
                attempt(f'database {name}', self._drop_database, name, database=name)
        for profile in tuple(self._profiles):
            attempt(f'profile {profile.name}', self.remove_profile, profile)
        for path in tuple(self._dumps):
            del self._dumps[path]
            attempt(f'dump {path.name}', self._remove_tree, path)
        if not any(resource.startswith(('database ', 'filestore ')) for resource in self._cleanup_failures):
            attempt('data', self._remove_tree, self.run_dir / 'data')
        attempt('cache', self._remove_tree, self.run_dir / 'cache')
        if self._pin_created:
            attempt('pinned export', self._remove_pin)
        self._passwords.clear()
        if self._cleanup_failures:
            attempt('cleanup evidence', self._write_evidence, 'cleanup', self._cleanup_failures)
        if errors:
            message = f'Could not clean up fixture resources: {", ".join(errors)}.'
            raise BaseExceptionGroup(message, list(errors.values()))


def _filestore_checksum(path):
    digest = hashlib.sha256()
    files = sorted(item for item in path.rglob('*') if item.is_file())
    for item in files:
        with item.open('rb') as stream:
            digest.update(json.dumps([item.relative_to(path).as_posix(), hashlib.file_digest(stream, 'sha256').hexdigest()]).encode())
    return {'files': len(files), 'sha256': digest.hexdigest()}


def _installed(env):
    modules = env['ir.module.module'].search([('state', '=', 'installed')], order='name')
    return {'installed': modules.mapped('name'), 'demo': modules.filtered('demo').mapped('name')}


def _create_users(env, identities, companies):
    groups = {'b': 'group_sale_salesman_all_leads', 'manager': 'group_sale_manager'}
    users = {}
    for role, (login, password) in identities.items():
        if role == 'admin':
            user = env.ref('base.user_admin')
            user.password = password
        else:
            group = env.ref(f"sales_team.{groups.get(role, 'group_sale_salesman')}")
            allowed = companies[:1] if role == 'b' else companies[:2]
            user = env['res.users'].with_context(no_reset_password=True).create({
                'name': f'Offline Rep {role.upper()}', 'login': login, 'password': password,
                'email': f'{login}@example.invalid', 'notification_type': 'inbox', 'tz': 'UTC',
                'company_id': companies[0].id, 'company_ids': [(6, 0, allowed.ids)],
                'group_ids': [(6, 0, group.ids)],
            })
        users[role] = user
    return users


def _topology(env, identities):
    companies = env['res.company'].create([{'name': f'Offline Gate {name} Company'} for name in ('Sales', 'Field', 'Restricted')])
    env = env(context=env.context | {'allowed_company_ids': companies.ids})
    users = _create_users(env, identities, companies)
    env['ir.config_parameter'].set_bool('sales_team.membership_multi', True)
    teams = env['crm.team'].create([
        {'name': f'Offline Gate {name} Team', 'company_id': company.id,
         'member_ids': [(6, 0, [user.id for role, user in users.items() if role != 'admin' and company in user.company_ids])],
         'use_opportunities': True, 'use_leads': True, 'sequence': 1 + index}
        for index, (name, company) in enumerate(zip(('Sales', 'Field'), companies))
    ])
    stages = env['crm.stage'].create([
        {'name': f'Offline Gate {name}', 'sequence': sequence, 'is_won': name == 'Won',
         'team_ids': [(6, 0, teams[:1].ids if name in ('New', 'Proposal') else [])]}
        for name, sequence in (('New', -2), ('Qualified', -1), ('Proposal', 3), ('Won', 10))
    ])
    tags = env['crm.tag'].create([{'name': name} for name in (FIXTURE_TAG, 'Offline Gate Follow-up', 'Offline Gate Priority')])
    reasons = env['crm.lost.reason'].create([{'name': f'Offline Gate {name}'} for name in ('Budget', 'Timing')])
    return env, companies, users, teams, stages, tags, reasons


CASE_NAMES = ('stage', 'contact', 'priority', 'salesperson', 'tags', 'move', 'multi_move', 'delete',
              'archive', 'unarchive', 'won', 'restore', 'lost', 'note', 'activity', 'revoked', 'concurrent',
              'history', 'partial_history', 'bare', 'private', 'score_won', 'batch_move')


def _lead_values(spec, teams, stages, tags, salesperson, partner, country_id):
    rng = random.Random(spec.seed)
    for index in range(spec.lead_count):
        key = CASE_NAMES[index] if index < len(CASE_NAMES) else f'load-{index:05d}'
        team = teams[1] if key == 'private' or (index >= len(CASE_NAMES) and index % 20 == 0) else teams[0]
        name = f'Offline Gate {key}'
        values = {
            'name': name, 'type': 'opportunity', 'team_id': team.id, 'company_id': team.company_id.id,
            'user_id': salesperson.id, 'stage_id': (stages[index % 3] if team == teams[0] else stages[1]).id,
            'priority': '3' if index < len(CASE_NAMES) else str(rng.randrange(2)),
            'expected_revenue': rng.randrange(500, 50_000), 'country_id': country_id,
            'tag_ids': [(6, 0, [tags[0].id, tags[1 + index % 2].id])],
        }
        if key == 'contact':
            values.update(partner_id=partner.id, email_from=partner.email, phone=partner.phone)
        if key in ('move', 'multi_move', 'batch_move'):
            values['stage_id'] = stages[0].id
        if key in ('salesperson', 'revoked'):
            # The ordinary kanban Assign control is available on an unassigned card.
            values['user_id'] = False
        yield key, name, values


def _make_leads(env, spec, teams, stages, tags, reasons, salesperson):
    country = env.ref('base.us')
    partner, alternate = env['res.partner'].create([
        {'name': f'Offline Gate {name} Contact', 'email': f'{email}@example.invalid', 'phone': phone,
         'country_id': country.id}
        for name, email, phone in (('Sync', 'offline-contact', '+1 202 555 0101'),
                                   ('Alternate', 'offline-alternate', '+1 202 555 0102'))
    ])
    leads = env['crm.lead'].with_user(salesperson).with_context(
        allowed_company_ids=salesperson.company_ids.ids, tracking_disable=True,
    )
    partner_ids = {'sync': partner.id, 'alternate': alternate.id}
    values = _lead_values(spec, teams, stages, tags, salesperson, partner, country.id)
    case_ids, selectors = {}, {}
    note = env.ref('mail.mt_note')
    for batch in itertools.batched(values, 250):
        created = leads.create([vals for _, _, vals in batch])
        case_ids.update((key, lead.id) for (key, _, _), lead in zip(batch, created) if key in CASE_NAMES)
        selectors.update((key, name) for key, name, _ in batch if key in CASE_NAMES)
        env['mail.message'].create([
            {'model': 'crm.lead', 'res_id': lead.id, 'body': '<p>Fixture pipeline note</p>', 'message_type': 'comment',
             'author_id': salesperson.partner_id.id, 'subtype_id': note.id, 'date': '2025-01-01 12:00:00'}
            for (key, _, _), lead in zip(batch, created) if key not in ('bare', 'history', 'partial_history')
        ])
        env.flush_all()
        env.invalidate_all()
    partner.write({'email': False, 'phone': False})
    leads.browse(case_ids['unarchive']).action_archive()
    leads.browse(case_ids['restore']).action_set_lost(lost_reason_id=reasons[0].id)
    leads.browse(case_ids['score_won']).action_set_won()
    return case_ids, selectors, partner_ids


def _seed_chatter(env, case_ids, users, owner):
    salesperson = users[owner]
    follower = users.get('b', salesperson)
    leads = env['crm.lead'].with_user(salesperson).with_context(allowed_company_ids=salesperson.company_ids.ids)
    for key in ('history', 'partial_history'):
        thread = leads.browse(case_ids[key])
        count = 65 if key == 'history' else 34
        for index in range(count):
            thread.message_post(body=f'Fixture note {index + 1:02d}', subtype_xmlid='mail.mt_note',
                                date=f'2025-01-{index // 3 + 1:02d} 08:00:00')
    leads.browse(case_ids['note']).message_subscribe(partner_ids=[follower.partner_id.id],
                                                     subtype_ids=[env.ref('mail.mt_note').id, env.ref('mail.mt_activities').id])
    act_type = env['mail.activity.type'].create({'name': 'Offline Gate Call', 'res_model': 'crm.lead'})
    activities, attachments = {}, {}
    for index, key in enumerate(('activity', 'history', 'partial_history', 'revoked')):
        lead = leads.browse(case_ids[key])
        activity = lead.activity_schedule(activity_type_id=act_type.id, user_id=salesperson.id,
                                          date_deadline=date(2025, 1, 24 + index), summary=f'Offline Gate Call {key}')
        activities[key] = activity.id
        attachment = env['ir.attachment'].create({'name': f'offline-gate-{key}.txt', 'type': 'binary',
                                                  'raw': f'Offline fixture attachment: {key}\n'.encode(),
                                                  'res_model': 'crm.lead', 'res_id': lead.id})
        if key == 'activity':
            attachment.write({'res_model': 'mail.activity', 'res_id': activity.id})
        elif key in ('history', 'partial_history'):
            lead.message_post(body='Fixture note with attachment', subtype_xmlid='mail.mt_note', attachment_ids=attachment.ids,
                              date='2025-01-23 08:00:00')
        attachments[key] = attachment.id
    return activities, attachments


def _priority_automation(env, name, action, domain):
    model = env['ir.model']._get('crm.lead')
    priority = env['ir.model.fields']._get('crm.lead', 'priority')
    return env['base.automation'].create({
        'name': name, 'model_id': model.id, 'trigger': 'on_write', 'filter_domain': repr(domain),
        'trigger_field_ids': [(6, 0, priority.ids)],
        'action_server_ids': [(0, 0, {'name': name, 'model_id': model.id, 'usage': 'base_automation', **action})],
    })


def _seed(env, spec, identities, webhook):
    spec = FixtureSpec(**spec)
    env, companies, users, teams, stages, tags, reasons = _topology(env, identities)
    owner = 'a' if spec.owner == 'primary' else 'c'
    config = env['ir.config_parameter']
    config.set_str('ir_attachment.location', 'file')
    config.set_str('crm.pls_start_date', '2020-01-01')
    config.set_str('crm.pls_fields', 'country_id,email_state,phone_state,tag_ids')
    enrichment = env.ref(ENRICH_CRON, raise_if_not_found=False)
    if enrichment:
        enrichment.active = True
        config.set_str('crm.iap.lead.enrich.setting', 'auto')
    case_ids, selectors, partner_ids = _make_leads(env, spec, teams, stages, tags, reasons, users[owner])
    activities, attachments = _seed_chatter(env, case_ids, users, owner)
    meeting = env['calendar.event'].with_context(mail_create_nosubscribe=True).create({
        'name': 'Offline Gate Delete Meeting', 'start': '2025-01-27 12:00:00', 'stop': '2025-01-27 12:30:00',
        'res_model_id': env['ir.model']._get_id('crm.lead'), 'res_id': case_ids['delete'],
        'opportunity_id': case_ids['delete'], 'user_id': users['manager'].id,
    })
    webhook_id = None
    if webhook:
        rule = _priority_automation(env, 'Offline Gate Webhook', {'state': 'webhook', 'webhook_url': webhook},
                                    [('team_id', 'in', teams.ids)])
        webhook_id = rule.id
    env.cr.commit()
    return {'users': {role: user.id for role, user in users.items()}, 'companies': companies.ids,
            'teams': teams.ids, 'stages': dict(zip(('new', 'qualified', 'proposal', 'won'), stages.ids)),
            'tags': tags.ids, 'lost_reasons': reasons.ids, 'leads': case_ids, 'selectors': selectors,
            'activities': activities, 'attachments': attachments, 'partners': partner_ids, 'meetings': {'delete': meeting.id},
            'enrichment_cron': enrichment.id if enrichment else None, 'webhook_rule': webhook_id,
            'webhook_watch': ['priority'] if webhook else [], 'pipeline': PIPELINE,
            'action_owners': {'default': owner, 'delete': 'manager', 'salesperson': 'b' if 'b' in users else 'manager'}}


def _snapshot(env, records):
    lead_domain = [('name', '=like', 'Offline Gate %')]
    leads = env['crm.lead'].with_context(active_test=False).search(lead_domain, order='id')
    lead_fields = ['id', 'name', 'active', 'type', 'stage_id', 'team_id', 'user_id', 'company_id', 'partner_id',
                   'tag_ids', 'email_from', 'phone', 'priority', 'expected_revenue', 'probability', 'lost_reason_id']
    digest = hashlib.sha256()
    for batch in itertools.batched(leads.ids, 250):
        rows = env['crm.lead'].browse(batch).read(lead_fields, load=None)
        digest.update(json.dumps(rows, sort_keys=True).encode())
    attachments = env['ir.attachment'].browse(list(records['attachments'].values()))
    acl = {}
    for role, user_id in records['users'].items():
        if role == 'admin':
            continue
        user = env['res.users'].browse(user_id)
        companies = [user.company_id.id, *(user.company_ids - user.company_id).ids]
        permitted = env['crm.lead'].with_user(user).with_context(allowed_company_ids=companies, active_test=False)
        visible = set(permitted.search([('id', 'in', list(records['leads'].values()))]).ids)
        acl[role] = {'companies': companies, 'groups': sorted(user.group_ids.ids),
                     'visible': sorted(key for key, id_ in records['leads'].items() if id_ in visible),
                     'can_delete': permitted.browse(records['leads']['delete']).has_access('unlink')}
    triggers = env['ir.cron.trigger'].search_count([('cron_id', '=', records['enrichment_cron'])]) if records['enrichment_cron'] else 0
    contact = leads.browse(records['leads']['contact'])
    scoring = env['crm.lead.scoring.frequency'].search_count([('team_id', 'in', records['teams'])])
    return {'leads': len(leads), 'lead_checksum': digest.hexdigest(), 'modules': _installed(env), 'access': acl,
            'attachments': attachments.read(['id', 'res_id', 'checksum', 'store_fname'], load=None),
            'partner_sync': {'email': contact.partner_email_update, 'phone': contact.partner_phone_update},
            'scoring_frequencies': scoring, 'enrichment_triggers': triggers}


def _sentinel(env, enabled):
    name = 'Offline Gate Code Sentinel'
    existing = env['base.automation'].with_context(active_test=False).search([('name', '=', name)])
    if enabled and not existing:
        existing = _priority_automation(env, name, {'state': 'code', 'code': f'log({SENTINEL!r})'},
                                        [('name', '=like', 'Offline Gate %')])
    elif existing:
        existing.active = enabled
    env.cr.commit()
    return existing.ids


def _check_login(env, login, password):
    info = env['res.users'].authenticate({'type': 'password', 'login': login, 'password': password}, {'interactive': True})
    user = env['res.users'].with_user(info['uid']).env.user
    return {'uid': user.id, 'internal': user._is_internal(), 'system': user.has_group('base.group_system')}


def _s3_owner(env, role, uid, lead_id):
    label = f'Offline gate S3 {role.upper()}'
    user = env['res.users'].browse(uid)
    lead = env['crm.lead'].browse(lead_id)
    lead.with_context(tracking_disable=True).write({'name': f'{label} lead', 'user_id': uid})
    if role == 'a':
        env['ir.access'].create({'name': f'{label} lead visibility', 'operation': 'r',
                                 'model_id': env['ir.model']._get_id('crm.lead'),
                                 'domain': f"['|', ('id', '!=', {lead_id}), ('user_id', '=', user.id)]"})
    action = env.ref('crm.crm_lead_action_pipeline')
    group = env['res.groups'].create({'name': f'{label} menu access', 'user_ids': [(4, uid)]})
    env['ir.ui.menu'].create({'name': f'{label} menu', 'action': f'{action._name},{action.id}',
                              'group_ids': [(4, group.id)]})
    tag = env['crm.tag'].create({'name': f'{label} tag'})
    message = lead.with_user(user).message_post(body=f'{label} saved history', subtype_xmlid='mail.mt_note')
    env.cr.commit()
    return {'uid': uid, 'author': user.partner_id.id, 'lead': lead.id, 'name': lead.name,
            'action': action.id, 'menu': f'{label} menu', 'tag': tag.id, 'choice': tag.name,
            'message': message.id, 'history': f'{label} saved history', 'pending': f'{label} pending note'}


def _s3_expire(env, uid):
    sessions = env['res.session'].search([('user_id', '=', uid), ('revoked', '=', False)])
    if not sessions:
        message = 'No active fixture session was present on the server.'
        raise ValueError(message)
    sessions._revoke()
    env.cr.commit()
    return {'revoked_sessions': len(sessions)}


def _s3_revoke(env, case, phase, records):
    uid = records['users']['a']
    user = env['res.users'].browse(uid)
    lead_id = records['leads']['history' if case in ('rules', 'late') else 'contact']
    activity = env['mail.activity'].browse(records['activities']['history'])
    attachment = env['ir.attachment'].browse(records['attachments']['history'])
    lead = env['crm.lead'].browse(lead_id)
    control = env['crm.lead'].browse(records['leads']['stage'])
    partner = lead.partner_id
    seller = env.ref('sales_team.group_sale_salesman')
    access = env['ir.access']
    if phase == 'prepare' and case == 'group':
        access.create({'name': 'Offline gate S3 lead read control', 'operation': 'r',
                       'model_id': env['ir.model']._get_id('crm.lead'),
                       'group_id': env.ref('base.group_user').id,
                       'domain': repr([('id', 'in', [lead.id, control.id]), ('user_id', '=', uid)])})
        user.group_ids = [(4, env.ref('base.group_user').id)]
    elif phase == 'prepare' and case == 'partner':
        partner.write({'ref': 'Offline gate S3 partner reference', 'company_id': records['companies'][0]})
    elif phase == 'revoke' and case in ('rules', 'late'):
        access.create([{'name': f'Offline gate S3 restrict {record._name}', 'operation': 'r',
                        'model_id': env['ir.model']._get_id(record._name),
                        'domain': repr([('id', '!=', record.id)])} for record in (activity, attachment)])
    elif phase == 'revoke' and case == 'group':
        user.group_ids = [(3, seller.id)]
    elif phase == 'revoke' and case == 'partner':
        partner.company_id = records['companies'][2]
    env.cr.commit()

    def visible(record):
        return record.with_user(user).has_access('read')

    return {'lead': lead.id, 'lead_name': lead.name, 'lead_visible': visible(lead),
            'control': control.id, 'control_name': control.name, 'control_visible': visible(control),
            'activity_visible': visible(activity), 'attachment_visible': visible(attachment),
            'activity_text': activity.summary, 'attachment_text': attachment.name,
            'partner_visible': bool(partner) and visible(partner), 'partner_ref': partner.ref,
            'field_visible': 'opportunity_count' in env['res.partner'].with_user(user).fields_get(['opportunity_count']),
            'partner_id': partner.id}


def _f10_render_seed(env, lead_id, manager_id):
    lead = env['crm.lead'].browse(lead_id).with_context(tracking_disable=True)
    lead.stage_id.rotting_threshold_days = 1
    lead.write({'user_id': manager_id, 'date_last_stage_update': env.cr.now() - timedelta(days=3, hours=12)})
    if not lead.is_rotting:
        message = 'The F10 opportunity did not become stale.'
        raise FixtureEvidenceError(message)
    # Start both desktop logins online before asynchronous bus presence updates.
    for user in lead.user_id | env.ref('base.user_admin'):
        env['mail.presence']._update_presence(user)
    manager = lead.user_id.with_user(lead.user_id)
    # Open Discuss from the same read state, regardless of when the browser focuses it.
    chat = manager._init_odoobot()
    chat.self_member_id._mark_as_read(chat.message_ids[:1].id)
    env.cr.commit()
    return {'lead': lead.id, 'manager': lead.user_id.id, 'stage': lead.stage_id.id, 'rotting_days': lead.rotting_days}


def _orm_entry(env, operation, values):
    operations = {'modules': _installed, 'seed': _seed, 'snapshot': _snapshot,
                  'sentinel': _sentinel, 'sentinel_count': _sentinel_count, 'login': _check_login,
                  's3_owner': _s3_owner, 's3_expire': _s3_expire, 's3_revoke': _s3_revoke, 'f10_render_seed': _f10_render_seed}
    sys.stdout.write(RESULT + json.dumps(operations[operation](env, **values), sort_keys=True) + '\n')


def _sentinel_count(env):
    return env['ir.logging'].search_count([('message', '=', SENTINEL), ('path', '=', 'action')])
