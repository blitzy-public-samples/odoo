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
import subprocess
import sys
import tarfile
import threading
from contextlib import nullcontext
from dataclasses import asdict, dataclass
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PIN = 'a240a91eb01223f59190f4853f748d675f68eaf2'
GATE_MODULES = ('base_automation', 'crm_iap_enrich', 'crm_livechat')
LEAD_COUNTS = {'focused': 48, 'large': 10_000}
DATABASE_PRESETS = ('crm', 'dependents', 'gate')
RESULT = 'OFFLINE_FIXTURE_RESULT='
ENRICH_CRON = 'crm_iap_enrich.ir_cron_lead_enrichment'
SENTINEL = 'Offline fixture automation ran'
FIXTURE_TAG = 'Offline fixture seed'
PIPELINE = '/odoo/action-crm.crm_lead_action_pipeline'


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
    excluded = {}
    for name in sorted(candidates):
        unavailable = sorted(dep for dep in _closure(graph, [name]) if dep not in graph or not graph[dep].get('installable', True))
        if unavailable:
            excluded[name] = f'Missing or non-installable dependencies: {", ".join(unavailable)}'
    if (excluded and spec.preset != 'dependents') or 'crm' in excluded:
        raise ValueError(f'Required add-ons are not installable: {excluded}')
    selected = sorted(candidates - excluded.keys())
    closure = sorted(_closure(graph, selected))
    demo = sorted(name for name in closure if graph[name].get('demo')) if spec.preset == 'dependents' else []
    return {'direct': sorted(direct), 'indirect': sorted(indirect), 'excluded': excluded,
            'selected': selected, 'dependency_closure': closure, 'expected_demo': demo}


class _WebhookHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        size = self.headers.get('Content-Length', '')
        length = int(size) if re.fullmatch(r'[0-9]{1,4}', size) else 0
        if self.path != '/offline-fixture' or not 0 < length <= 4096:
            self.send_error(400)
            return
        if len(self.rfile.read(length)) != length:
            self.send_error(400)
            return
        self.server.record_delivery()
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        return


class WebhookSink(ThreadingHTTPServer):
    def __init__(self, port):
        super().__init__(('127.0.0.1', port), _WebhookHandler)
        self._lock = threading.Lock()
        self._count = 0
        self._worker = threading.Thread(target=self.serve_forever, daemon=True)
        self._worker.start()

    @property
    def url(self):
        return f'http://127.0.0.1:{self.server_port}/offline-fixture'

    @property
    def count(self):
        with self._lock:
            return self._count

    def record_delivery(self):
        with self._lock:
            self._count += 1

    def close(self):
        self.shutdown()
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

    def __init__(self, run_dir, repository, *, database_prefix='crm_gate', odoo_command=None,
                 odoo_options=(), pg_command=(), http_port=8069, webhook_port=None, environment=None):
        self.repository = Path(repository).resolve(strict=True)
        self.run_dir = Path(run_dir).resolve()
        if self.run_dir.is_relative_to(self.repository):
            message = 'Keep fixture data outside the checkout.'
            raise ValueError(message)
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,23}', database_prefix):
            message = 'Use a lowercase fixture database prefix of up to 24 characters.'
            raise ValueError(message)
        self.run_dir.mkdir(mode=0o700)
        self.namespace = f'{database_prefix}_{secrets.token_hex(6)}'
        self._odoo_command = tuple(odoo_command or ())
        self._data_dir().mkdir(mode=0o700)
        self._odoo_options = tuple(odoo_options)
        self._pg_command = tuple(pg_command)
        self.http_port = http_port
        defaults = {key: os.environ[key] for key in ('HOME', 'PATH', 'LANG', 'LC_ALL', 'TZ') if key in os.environ}
        self._env = defaults | (environment or {}) | {'PYTHONDONTWRITEBYTECODE': '1'}
        self._env['XDG_CACHE_HOME'] = str(self.run_dir / 'cache')
        self._env.setdefault('TMPDIR', str(self.run_dir))
        self._env['no_proxy'] = '127.0.0.1,localhost'
        self._env['NO_PROXY'] = self._env['no_proxy']
        self.pinned_root = self.run_dir / 'pin'
        self._pin_exported = False
        self.webhook = None if webhook_port is None else WebhookSink(webhook_port)
        self.databases = {}
        self._oids = {}
        self._dumps = {}
        self._profiles = set()
        self._passwords = {role: secrets.token_urlsafe(24) for role in ('admin', 'manager', 'a', 'b', 'c')}
        self._sequence = itertools.count(1)

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self.close()

    def credentials(self, role):
        return ('admin' if role == 'admin' else f'offline-gate-{role}', self._passwords[role])

    def _postgres_command(self, program, *args):
        return [*self._pg_command, program, '--no-password', *args]

    def _postgres(self, program, *args, **kwargs):
        return subprocess.run(self._postgres_command(program, *args),
                              cwd=self.run_dir, env=self._env, check=True, **kwargs)

    def _oid(self, name):
        query = "SELECT oid FROM pg_database WHERE datname = :'fixture_db';\n"
        return self._postgres('psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-v', f'fixture_db={name}', '-d', 'postgres',
                              capture_output=True, text=True, input=query).stdout.strip()

    def _require_database(self, database):
        if not (oid := self._oids.get(database)) or self._oid(database) != oid:
            message = 'That database does not belong to this fixture run.'
            raise ValueError(message)

    def _new_database(self, label):
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,24}', label):
            message = 'Use a lowercase fixture label of up to 25 characters.'
            raise ValueError(message)
        name = f'{self.namespace}_{label}'
        self._postgres('createdb', '--template=template0', name, capture_output=True)
        self._oids[name] = self._oid(name)
        return name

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
        if profile not in self._profiles or profile.resolve() != profile:
            message = 'That browser profile does not belong to this fixture run.'
            raise ValueError(message)
        shutil.rmtree(profile)
        self._profiles.remove(profile)

    def export_pin(self):
        if not self._pin_exported:
            self.pinned_root.mkdir(mode=0o700)
            archive = ['git', 'archive', PIN]
            try:
                with subprocess.Popen(archive, cwd=self.repository, stdout=subprocess.PIPE, env=self._env) as process:
                    with tarfile.open(fileobj=process.stdout, mode='r|') as contents:
                        contents.extractall(self.pinned_root, filter='data')
                    subprocess.CompletedProcess(archive, process.wait()).check_returncode()
            except BaseException:
                shutil.rmtree(self.pinned_root)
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
        return [*launcher, 'shell' if shell else 'server', *self._odoo_options, *args,
                '-d', ','.join(databases), '--db-filter', '^(' + '|'.join(databases) + ')$',
                '--data-dir', str(self._data_dir()), '--http-interface', '127.0.0.1',
                '--http-port', str(self.http_port), '--workers', '0', '--max-cron-threads', '0']

    @property
    def environment(self):
        return self._env.copy()

    def _shell(self, name, operation, *, source=None, **values):
        path = str(Path(__file__).resolve())
        root = source or self.export_pin()
        statement = f'import runpy\nrunpy.run_path({path!r})["_orm_entry"](env, {operation!r}, {values!r})\n'
        command = self.odoo_command(name, '--log-level=warn', source=root, shell=True)
        result = subprocess.run(command, cwd=root, env=self._env, input=statement, text=True, capture_output=True, check=False)
        if result.returncode:
            exception_names = re.findall(r'^([A-Za-z_][\w.]*(?:Error|Exception|Violation)):', result.stderr, re.MULTILINE)
            kind = exception_names[-1] if exception_names else f'exit {result.returncode}'
            raise FixtureEvidenceError(f'Odoo fixture operation {operation} failed in {name}: {kind}.')
        for line in result.stdout.splitlines():
            if line.startswith(RESULT):
                return json.loads(line.removeprefix(RESULT))
        raise FixtureEvidenceError(f'Odoo fixture operation {operation} returned no evidence in {name}.')

    def build(self, label, spec, *, persist_install_log=True):
        root = self.export_pin()
        inventory = module_inventory(root, spec)
        if spec.preset == 'gate' and self.webhook is None:
            message = 'The gate preset needs a loopback webhook sink.'
            raise ValueError(message)
        name = self._new_database(label)
        args = ['-i', ','.join(inventory['selected']), '--stop-after-init', '--no-http']
        if spec.preset == 'dependents':
            args.append('--with-demo')
        command = self.odoo_command(name, *args)
        evidence = {'database': name, 'revision': PIN, 'spec': asdict(spec), 'modules': inventory,
                    'install_command': command}
        output = (self.run_dir / f'{label}-install.log').open('x') if persist_install_log else nullcontext(subprocess.DEVNULL)
        with output as log:
            result = subprocess.run(command, cwd=root, env=self._env, stdout=log, stderr=subprocess.STDOUT, check=False)
        evidence['install_exit'] = result.returncode
        self._write_evidence(label, evidence)
        result.check_returncode()
        modules = self._shell(name, 'modules')
        missing = sorted(set(inventory['dependency_closure']) - set(modules['installed']))
        missing_demo = sorted(set(inventory['expected_demo']) - set(modules['demo']))
        evidence.update(modules=inventory | modules, missing_modules=missing, missing_demo=missing_demo)
        self._write_evidence(label, evidence)
        if missing or missing_demo:
            raise FixtureEvidenceError(f'Missing fixture add-ons or demo data in {name}; see {label}.json.')
        roles = ('a', 'b') if spec.owner == 'primary' else ('c',)
        evidence['records'] = self._shell(name, 'seed', spec=asdict(spec),
                                          identities={r: self.credentials(r) for r in (*roles, 'manager', 'admin')},
                                          webhook=self.webhook.url if spec.preset == 'gate' else None)
        database = FixtureDatabase(name, self._data_dir(), spec, evidence)
        evidence['snapshot'] = self.snapshot(database)
        self._write_evidence(label, evidence)
        if evidence['snapshot']['leads'] != spec.lead_count:
            raise FixtureEvidenceError(f'The seed in {name} does not have {spec.lead_count} fixture leads.')
        self.databases[name] = database
        return database

    def _write_evidence(self, label, evidence):
        (self.run_dir / f'{label}.json').write_text(json.dumps(evidence, indent=2, sort_keys=True) + '\n')

    def snapshot(self, database):
        facts = self._shell(database.name, 'snapshot', records=database.records)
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

    def dump(self, database):
        self._require_database(database.name)
        destination = self.run_dir / f'dump-{database.name}'
        destination.mkdir(mode=0o700)
        self._dumps[destination] = database
        with (destination / 'postgres.dump').open('xb') as stream:
            self._postgres('pg_dump', '-Fc', '--no-owner', '-d', database.name, stdout=stream)
        shutil.copytree(database.filestore, destination / 'filestore')
        return destination

    def restore(self, dump, label, *, restore_record=None):
        if dump not in self._dumps or dump.resolve() != dump:
            message = 'That dump does not belong to this fixture run.'
            raise ValueError(message)
        original = self._dumps[dump]
        name = self._new_database(label)
        argv = self._postgres_command('pg_restore', '--exit-on-error', '--no-owner', '-d', name)
        restore = {'argv': argv, 'cwd': str(self.run_dir), 'stdin': str(dump / 'postgres.dump'),
                   'exit': None, 'filestore': str(dump / 'filestore')}
        if restore_record is None:
            output = nullcontext()
        else:
            log = restore_record.with_suffix('.log')
            restore['log'] = str(log)
            output = log.open('xb')
        with output as log, (dump / 'postgres.dump').open('rb') as stream:
            if restore_record is not None:
                self._write_evidence(restore_record.with_suffix(''), restore)
            result = subprocess.run(argv, cwd=self.run_dir, env=self._env, check=False, stdin=stream,
                                    stdout=log, stderr=subprocess.STDOUT if log else None)
        restore['exit'] = result.returncode
        if restore_record is not None:
            self._write_evidence(restore_record.with_suffix(''), restore)
        result.check_returncode()
        restored = FixtureDatabase(name, self._data_dir(), original.spec,
                                   original.evidence | {'database': name, 'restore': restore})
        shutil.copytree(dump / 'filestore', restored.filestore)
        if self.snapshot(restored) != original.evidence['snapshot']:
            raise FixtureEvidenceError(f'The restored fixture in {name} differs from its seed.')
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

    def close(self):
        if self.webhook is not None:
            self.webhook.close()
            self.webhook = None
        errors = []
        for name in reversed(tuple(self._oids)):
            try:
                self._require_database(name)
                self._postgres('dropdb', name, capture_output=True)
            except (ValueError, subprocess.CalledProcessError) as error:
                errors.append(error)
            else:
                del self._oids[name]
        for profile in tuple(self._profiles):
            self.remove_profile(profile)
        paths = [*self._dumps, self._data_dir(), self.run_dir / 'cache']
        if self._pin_exported:
            paths.append(self.pinned_root)
        for path in paths:
            if path.exists():
                shutil.rmtree(path)
        self._pin_exported = False
        self._dumps.clear()
        self._passwords.clear()
        if errors:
            message = 'Could not remove fixture databases.'
            raise ExceptionGroup(message, errors)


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
        for name, sequence in (('New', 1), ('Qualified', 2), ('Proposal', 3), ('Won', 10))
    ])
    tags = env['crm.tag'].create([{'name': name} for name in (FIXTURE_TAG, 'Offline Gate Follow-up', 'Offline Gate Priority')])
    reasons = env['crm.lost.reason'].create([{'name': f'Offline Gate {name}'} for name in ('Budget', 'Timing')])
    return env, companies, users, teams, stages, tags, reasons


CASE_NAMES = ('stage', 'contact', 'priority', 'salesperson', 'tags', 'move', 'multi_move', 'delete',
              'archive', 'unarchive', 'won', 'restore', 'lost', 'note', 'activity', 'revoked', 'concurrent',
              'history', 'partial_history', 'bare', 'private', 'score_won')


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
        if key == 'revoked':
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
    webhook_id = None
    if webhook:
        rule = _priority_automation(env, 'Offline Gate Webhook', {'state': 'webhook', 'webhook_url': webhook},
                                    [('team_id', 'in', teams.ids)])
        webhook_id = rule.id
    env.cr.commit()
    return {'users': {role: user.id for role, user in users.items()}, 'companies': companies.ids,
            'teams': teams.ids, 'stages': dict(zip(('new', 'qualified', 'proposal', 'won'), stages.ids)),
            'tags': tags.ids, 'lost_reasons': reasons.ids, 'leads': case_ids, 'selectors': selectors,
            'activities': activities, 'attachments': attachments, 'partners': partner_ids,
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


def _orm_entry(env, operation, values):
    operations = {'modules': _installed, 'seed': _seed, 'snapshot': _snapshot,
                  'sentinel': _sentinel, 'sentinel_count': _sentinel_count, 'login': _check_login}
    sys.stdout.write(RESULT + json.dumps(operations[operation](env, **values), sort_keys=True) + '\n')


def _sentinel_count(env):
    return env['ir.logging'].search_count([('message', '=', SENTINEL), ('path', '=', 'action')])
