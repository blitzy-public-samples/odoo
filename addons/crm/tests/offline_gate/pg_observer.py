# Part of Odoo. See LICENSE file for full copyright and licensing details.

import hashlib
import json
import re
import time
from collections import Counter
from contextlib import closing, contextmanager
from dataclasses import dataclass
from decimal import Decimal
from functools import wraps
from ipaddress import ip_address
from pathlib import Path

if __name__ == '__main__':
    import sys

    guidance = 'For gate options, run: python addons/crm/tests/offline_gate/run_gate.py --help\n'
    if sys.argv[1:] in (['-h'], ['--help']):
        sys.stdout.write(f'usage: python pg_observer.py (-h | --help)\n{guidance}')
        raise SystemExit(0)
    sys.stderr.write(f'pg_observer.py does not run the gate directly.\n{guidance}')
    raise SystemExit(2)

import psycopg2
from psycopg2 import sql
from psycopg2.extensions import TRANSACTION_STATUS_INTRANS
from psycopg2.extras import RealDictCursor

_OPERATION = 'crm_offline_operation'
_JOURNAL = 'crm_offline_journal'
_METADATA = ('ir_model', 'ir_model_fields', 'ir_model_constraint', 'ir_model_data', 'ir_access')
_TRACKING_VALUE = re.compile(r'\N{RIGHTWARDS ARROW}\s*<b>.*?</b>\s*<i>\(', re.DOTALL)
_UPDATE_QUERY = re.compile(
    r'^\s*(?:ALTER\s+TABLE|CREATE\s+TABLE|(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)|'
    r'COMMENT\s+ON\s+(?:TABLE|COLUMN)|CREATE\s+(?:UNIQUE\s+)?INDEX\b[^;]*?\sON)\s+'
    r'(?:ONLY\s+)?(?:(?:"public"|public)\.)?"?(crm_[a-z_0-9]+|ir_model(?:_fields|_constraint|_inherit|_relation|_data)?)\b',
    re.IGNORECASE,
)


_FK_INSERT_TARGETS = {'crm_stage': 'crm_lead', 'crm_team': 'crm_lead', 'res_partner': 'mail_message'}
_FK_INSERT = re.compile(r'^\s*INSERT\s+INTO\s+(?:"public"\.|public\.)?"?(crm_lead|mail_message)"?\s*\(', re.IGNORECASE)
_ACTIVITY_SELECT = re.compile(r'^\s*SELECT id FROM "mail_activity" WHERE id IN \([^)]*\) ORDER BY id FOR UPDATE\b')
_UPGRADE_MARKER = ':crm:to upgrade'


def migrate(cr, _version):
    """Register a transaction-local witness for CRM schema initialization."""
    from odoo.orm.registry import Registry  # noqa: PLC0415

    init_models = Registry.init_models

    @wraps(init_models)
    def observe_init(registry, cursor, model_names, context, install=True):
        if cursor is not cr or context.get('module') != 'crm' or install:
            return init_models(registry, cursor, model_names, context, install)
        connection = cursor.connection
        application = connection.get_parameter_status('application_name')
        # Only the loader's connection can see its uncommitted module state.
        with connection.cursor() as probe:
            probe.execute('''
                SELECT set_config('application_name', %s, true) FROM public.ir_module_module
                 WHERE name = 'crm' AND state = 'to upgrade'
            ''', (application + _UPGRADE_MARKER,))
            marked = bool(probe.rowcount)
        try:
            return init_models(registry, cursor, model_names, context, install)
        finally:
            Registry.init_models = init_models
            if marked and connection.info.transaction_status == TRANSACTION_STATUS_INTRANS:
                with connection.cursor() as probe:
                    probe.execute("SELECT set_config('application_name', %s, true)", (application,))

    Registry.init_models = observe_init


@dataclass(frozen=True)
class FixtureLock:
    database_oid: int
    pid: int
    lead_id: int


@dataclass(frozen=True)
class FixtureRowLock:
    database_oid: int
    pid: int
    xid: str
    relation_oid: int
    table: str
    row_id: int


def _relation(table):
    return sql.Identifier('public', table)


def _exists(cursor, table):
    cursor.execute("SELECT EXISTS (SELECT FROM pg_class WHERE oid = to_regclass(%s) AND relkind IN ('r', 'p')) AS present",
                   (_relation(table).as_string(cursor),))
    return cursor.fetchone()['present']


def _rows(cursor, table, condition, args, order, limit):
    row = sql.SQL("to_jsonb(t) - 'db_datas'") if table == 'ir_attachment' else sql.SQL('to_jsonb(t)')
    cursor.execute(sql.SQL('SELECT ({})::text AS row FROM {} t WHERE {} ORDER BY {} LIMIT %s').format(
        row, _relation(table), condition, sql.SQL(', ').join(map(sql.Identifier, order)),
    ), (*args, limit + 1))
    rows = cursor.fetchall()
    if len(rows) > limit:
        raise ValueError(f'The {table} sample exceeds {limit} rows.')
    return [json.loads(record['row'], parse_float=Decimal) for record in rows]


def _by_ids(cursor, table, ids, limit, column='id', *, order=('id',)):
    if not ids:
        return []
    return _rows(cursor, table, sql.SQL('{} = ANY(%s)').format(sql.Identifier(column)), (list(ids),), order, limit)


def _ids(rows, field='id'):
    return {row[field] for row in rows if row[field] is not None}


class AttachmentEvidenceError(RuntimeError):
    """The observer could not verify a stored attachment."""


def _file_payload(root, row):
    name = Path(row['store_fname'])
    if name.is_absolute() or '..' in name.parts:
        raise AttachmentEvidenceError(f'Attachment {row["id"]} has an invalid filestore path.')
    size, checksum, digest = 0, hashlib.sha1(), hashlib.sha256()
    try:
        path = (root / name).resolve(strict=True)
        if not path.is_relative_to(root) or not path.is_file():
            raise AttachmentEvidenceError(f'Attachment {row["id"]} does not name a file in the fixture filestore.')
        with path.open('rb') as stream:
            while chunk := stream.read(1 << 20):
                size += len(chunk)
                checksum.update(chunk)
                digest.update(chunk)
    except OSError as error:
        raise AttachmentEvidenceError(f'Attachment {row["id"]} could not be read from the fixture filestore.') from error
    return size, checksum.hexdigest(), digest.hexdigest()


def _attachment_digest(root, row, db_payloads):
    payload = _file_payload(root, row) if row['store_fname'] else db_payloads.get(row['id'])
    if payload is None:
        if row['file_size'] in (None, 0) and row['checksum'] is None:
            return None
        payload = (0, hashlib.sha1(b'').hexdigest(), hashlib.sha256(b'').hexdigest())
    size, checksum, digest = payload
    if row['file_size'] != size or row['checksum'] != checksum:
        raise AttachmentEvidenceError(f'Attachment {row["id"]} payload does not match its stored size or checksum.')
    return digest


def _attachment_payloads(cursor, attachments, filestore):
    db_payloads = {}
    if db_ids := [row['id'] for row in attachments if not row['store_fname']]:
        with cursor.connection.cursor(name='pg_observer_attachment_payloads') as stream:
            stream.itersize = 1
            stream.execute('SELECT id, db_datas FROM public.ir_attachment WHERE id = ANY(%s) AND db_datas IS NOT NULL',
                           (db_ids,))
            db_payloads = {id_: (len(data), hashlib.sha1(data).hexdigest(), hashlib.sha256(data).hexdigest())
                           for id_, data in stream}
    root = Path(filestore).absolute()
    return [_attachment_digest(root, row, db_payloads) for row in attachments]


def _wait(sample, timeout, interval, message):
    if not 0 < timeout < float('inf') or not 0 < interval <= timeout:
        message = 'Use a finite wait and a positive sample interval.'
        raise ValueError(message)
    deadline = time.monotonic() + timeout
    while True:
        if result := sample():
            return result
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError(message)
        time.sleep(min(interval, remaining))


class PgObserver:
    """Read committed facts from one local fixture database without using an Odoo cursor.

    :param database_oid: OID recorded when the harness created the database.
    """

    def __init__(self, database, *, database_oid, host='127.0.0.1', port=5432, user=None, password=None):
        address = ip_address('127.0.0.1' if host == 'localhost' else host)
        if not address.is_loopback:
            message = 'The PostgreSQL fixture must be on loopback.'
            raise ValueError(message)
        if not re.fullmatch(r'[a-z][a-z0-9_]{0,62}', database) or int(database_oid) <= 0:
            message = 'Use the name and OID of a database created by the fixture run.'
            raise ValueError(message)
        self._database_oid = int(database_oid)
        self._connect_params = {
            'dbname': database, 'host': str(address), 'hostaddr': str(address), 'port': port,
            'user': user, 'password': password, 'connect_timeout': 5, 'application_name': 'crm-offline-observer',
            'options': '-c search_path=pg_catalog -c timezone=UTC -c statement_timeout=30000',
        }

    @contextmanager
    def _cursor(self, *, readonly=True):
        with closing(psycopg2.connect(**self._connect_params)) as connection:
            connection.set_session(readonly=readonly, isolation_level='REPEATABLE READ')
            with connection.cursor(cursor_factory=RealDictCursor) as cursor:
                cursor.execute('SELECT oid FROM pg_database WHERE datname = current_database()')
                if cursor.fetchone()['oid'] != self._database_oid:
                    message = 'The database no longer belongs to this fixture run.'
                    raise ValueError(message)
                yield cursor

    def readiness(self):
        """Report committed table presence, not whether the running Odoo registry is ready."""
        with self._cursor() as cursor:
            tables = {table: _exists(cursor, table) for table in (_OPERATION, _JOURNAL)}
            return {'ready': all(tables.values()), 'tables': tables}

    def ledger(self, *, keys=(), user_id=None, journal=None, limit=10000):
        """Return matching committed operations by ledger ID, including rejected rows."""
        conditions, args = [], []
        if keys:
            conditions.append(sql.SQL('key = ANY(%s)'))
            args.append(list(keys))
        if user_id is not None:
            conditions.append(sql.SQL('user_id = %s'))
            args.append(user_id)
        if journal is not None:
            conditions.append(sql.SQL('journal = %s'))
            args.append(journal)
        if not conditions:
            message = 'Select ledger rows by operation key, owner or journal.'
            raise ValueError(message)
        with self._cursor() as cursor:
            if not _exists(cursor, _OPERATION):
                return []
            return _rows(cursor, _OPERATION, sql.SQL(' AND ').join(conditions), args, ('id',), limit)

    def fence(self, journal):
        """Return the committed watermark row, or None if it does not exist."""
        with self._cursor() as cursor:
            if not _exists(cursor, _JOURNAL):
                return None
            rows = _rows(cursor, _JOURNAL, sql.SQL('journal = %s'), (journal,), ('id',), 1)
            return rows[0] if rows else None

    def lead_high_watermark(self):
        """Return a lead ID boundary for finding later creates independently of the ledger."""
        with self._cursor() as cursor:
            cursor.execute('SELECT COALESCE(max(id), 0) AS high_watermark FROM public.crm_lead')
            return cursor.fetchone()['high_watermark']

    def business_snapshot(self, lead_ids=(), *, team_ids=(), partner_ids=(), activity_ids=(),
                          attachment_ids=(), meeting_ids=(), cron_ids=(), created_after_id=None, limit=10000,
                          filestore=None):
        """Read related rows together, without using operation receipts to choose them.

        :param created_after_id: Include later leads from the nominated teams.
        :param meeting_ids: Retain evidence of meetings detached by deletion.
        :param filestore: Owned fixture directory for verifying attachment payloads.
        :returns: Private rows, counts, and, when requested, payload digests in attachment row order.
        """
        lead_ids, team_ids = set(lead_ids), set(team_ids)
        if created_after_id is not None and not team_ids:
            message = 'Select fixture teams when looking for new leads.'
            raise ValueError(message)
        with self._cursor() as cursor:
            leads = self._leads(cursor, lead_ids, team_ids, created_after_id, limit)
            lead_ids |= _ids(leads)
            teams = team_ids | _ids(leads, 'team_id')
            partners = set(partner_ids) | _ids(leads, 'partner_id')
            rows = {'crm_lead': leads}
            rows['res_partner'] = _by_ids(cursor, 'res_partner', partners, limit)
            rows['crm_tag_rel'] = _by_ids(cursor, 'crm_tag_rel', lead_ids, limit, 'lead_id', order=('lead_id', 'tag_id'))
            rows['crm_lead_scoring_frequency'] = self._scoring(cursor, teams, limit) if lead_ids or teams else []
            rows['calendar_event'] = _rows(cursor, 'calendar_event', sql.SQL('opportunity_id = ANY(%s) OR id = ANY(%s)'),
                                           (list(lead_ids), list(meeting_ids)), ('id',), limit)
            rows.update(self._chatter(cursor, lead_ids, activity_ids, attachment_ids, limit))
            rows.update(self._loss_and_cron(cursor, lead_ids, cron_ids, limit))
            counts = {table: len(records) for table, records in rows.items()}
            counts['archived_activities'] = sum(row['active'] is False for row in rows['mail_activity'])
            counts['tracking_values'] = sum(
                len(_TRACKING_VALUE.findall((row['body'] or '').rsplit('<div>', 1)[-1]))
                for row in rows['mail_message'] if row['message_type'] == 'tracking'
            )
            snapshot = {'rows': rows, 'counts': counts}
            if filestore is not None:
                snapshot['attachment_payloads'] = _attachment_payloads(cursor, rows['ir_attachment'], filestore)
            return snapshot

    @staticmethod
    def _leads(cursor, lead_ids, team_ids, created_after_id, limit):
        return _rows(cursor, 'crm_lead', sql.SQL('id = ANY(%s) OR (id > %s AND team_id = ANY(%s))'),
                     (list(lead_ids), created_after_id, list(team_ids)), ('id',), limit)

    @staticmethod
    def _scoring(cursor, teams, limit):
        return _rows(cursor, 'crm_lead_scoring_frequency', sql.SQL('team_id IS NULL OR team_id = ANY(%s)'),
                     (list(teams),), ('id',), limit)

    @staticmethod
    def _chatter(cursor, lead_ids, activity_ids, attachment_ids, limit):
        lead_ids = list(lead_ids)
        activity_ids = set(activity_ids)
        messages = _rows(cursor, 'mail_message', sql.SQL("model = 'crm.lead' AND res_id = ANY(%s)"),
                         (lead_ids,), ('id',), limit)
        followers = _rows(cursor, 'mail_followers', sql.SQL("res_model = 'crm.lead' AND res_id = ANY(%s)"),
                          (lead_ids,), ('id',), limit)
        activities = _rows(cursor, 'mail_activity', sql.SQL("(res_model = 'crm.lead' AND res_id = ANY(%s)) OR id = ANY(%s)"),
                           (lead_ids, list(activity_ids)), ('id',), limit)
        message_ids = _ids(messages)
        all_activity_ids = activity_ids | _ids(activities)
        message_links = _by_ids(cursor, 'message_attachment_rel', message_ids, limit, 'message_id',
                                order=('message_id', 'attachment_id'))
        activity_links = _by_ids(cursor, 'activity_attachment_rel', all_activity_ids, limit, 'activity_id',
                                 order=('activity_id', 'attachment_id'))
        all_attachments = set(attachment_ids) | _ids(message_links, 'attachment_id') | _ids(activity_links, 'attachment_id')
        attachments = _rows(cursor, 'ir_attachment', sql.SQL('''
            id = ANY(%s) OR (res_model = 'crm.lead' AND res_id = ANY(%s))
            OR (res_model = 'mail.activity' AND res_id = ANY(%s)) OR (res_model = 'mail.message' AND res_id = ANY(%s))
        '''), (list(all_attachments), lead_ids, list(all_activity_ids), list(message_ids)), ('id',), limit)
        return {
            'mail_message': messages,
            'mail_followers': followers,
            'mail_followers_mail_message_subtype_rel': _by_ids(
                cursor, 'mail_followers_mail_message_subtype_rel', _ids(followers), limit, 'mail_followers_id',
                order=('mail_followers_id', 'mail_message_subtype_id'),
            ),
            'mail_notification': _by_ids(cursor, 'mail_notification', message_ids, limit, 'mail_message_id'),
            'mail_mail': _by_ids(cursor, 'mail_mail', message_ids, limit, 'mail_message_id'),
            'mail_activity': activities,
            'ir_attachment': attachments,
            'message_attachment_rel': message_links,
            'activity_attachment_rel': activity_links,
        }

    @staticmethod
    def _loss_and_cron(cursor, lead_ids, cron_ids, limit):
        links = _by_ids(cursor, 'crm_lead_crm_lead_lost_rel', lead_ids, limit, 'crm_lead_id',
                        order=('crm_lead_id', 'crm_lead_lost_id'))
        return {
            'crm_lead_crm_lead_lost_rel': links,
            'crm_lead_lost': _by_ids(cursor, 'crm_lead_lost', _ids(links, 'crm_lead_lost_id'), limit),
            'ir_cron_trigger': _by_ids(cursor, 'ir_cron_trigger', cron_ids, limit, 'cron_id'),
        }

    @staticmethod
    def _tables(cursor):
        cursor.execute('''
            SELECT c.relname AS name, c.relkind AS kind, obj_description(c.oid, 'pg_class') AS comment
              FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname
        ''')
        return [dict(row) for row in cursor.fetchall()]

    @staticmethod
    def _table_query(table):
        return sql.SQL('''
            SELECT value::text AS row FROM (SELECT to_jsonb(t) AS value FROM ONLY {} t) rows
             ORDER BY value->'id', value::text COLLATE "C"
        ''').format(_relation(table))

    def table_rows(self, table, *, limit=100000):
        """Return private rows with exact Decimal values for inspecting checksum differences."""
        with self._cursor() as cursor:
            if table not in {row['name'] for row in self._tables(cursor)}:
                message = 'Select an existing public fixture table.'
                raise ValueError(message)
            cursor.execute(self._table_query(table) + sql.SQL(' LIMIT %s'), (limit + 1,))
            rows = cursor.fetchall()
            if len(rows) > limit:
                raise ValueError(f'The {table} sample exceeds {limit} rows.')
            return [json.loads(record['row'], parse_float=Decimal) for record in rows]

    def installed_modules(self):
        with self._cursor() as cursor:
            cursor.execute("SELECT name FROM public.ir_module_module WHERE state = 'installed' ORDER BY name")
            return [row['name'] for row in cursor.fetchall()]

    def committed_rows(self):
        """Return row multiplicities for all public tables in one committed snapshot."""
        with self._cursor() as cursor:
            tables = {}
            for table in self._tables(cursor):
                name = table['name']
                with cursor.connection.cursor(name='pg_observer_committed') as stream:
                    stream.execute(self._table_query(name))
                    tables[name] = Counter(row for (row,) in stream)
            return tables

    def table_checksums(self):
        """Return row counts and SHA-256 sums of all stored columns, without returning their values."""
        with self._cursor() as cursor:
            checksums = {}
            for table in self._tables(cursor):
                name = table['name']
                digest = hashlib.sha256()
                count = 0
                with cursor.connection.cursor(name='pg_observer_rows') as stream:
                    stream.execute(self._table_query(name))
                    for value, in stream:
                        digest.update(value.encode('utf-8') + b'\n')
                        count += 1
                checksums[name] = {'rows': count, 'sha256': digest.hexdigest()}
            return checksums

    def metadata_snapshot(self, *, limit=100000):
        with self._cursor() as cursor:
            return {table: _rows(cursor, table, sql.SQL('TRUE'), (), ('id',), limit) for table in _METADATA}

    def schema_snapshot(self):
        """Report catalog facts without database-local object IDs or table data."""
        with self._cursor() as cursor:
            facts = {'tables': self._tables(cursor)}
            for name, query in {
                'columns': '''
                    SELECT c.relname AS table, a.attname AS name, a.attnum AS position,
                           format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null,
                           pg_get_expr(d.adbin, d.adrelid) AS default, a.attidentity AS identity,
                           a.attgenerated AS generated, col_description(c.oid, a.attnum) AS comment
                      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      JOIN pg_attribute a ON a.attrelid = c.oid
                      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
                     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
                     ORDER BY c.relname, a.attnum
                ''',
                'constraints': '''
                    SELECT c.relname AS table, k.conname AS name, k.contype AS type, k.convalidated AS validated,
                           pg_get_constraintdef(k.oid) AS definition, obj_description(k.oid, 'pg_constraint') AS comment
                      FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
                      JOIN pg_namespace n ON n.oid = c.relnamespace
                     WHERE n.nspname = 'public' ORDER BY c.relname, k.conname
                ''',
                'indexes': '''
                    SELECT t.relname AS table, i.relname AS name, pg_get_indexdef(i.oid) AS definition,
                           x.indisvalid AS valid, k.conname AS constraint, obj_description(i.oid, 'pg_class') AS comment
                      FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
                      JOIN pg_class t ON t.oid = x.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace
                      LEFT JOIN pg_constraint k ON k.conindid = i.oid AND k.conrelid = t.oid AND k.contype IN ('p', 'u', 'x')
                     WHERE n.nspname = 'public' ORDER BY t.relname, i.relname
                ''',
                'sequences': '''
                    SELECT s.sequencename AS name, s.data_type::text AS type, s.start_value, s.min_value, s.max_value,
                           s.increment_by, s.cycle, s.cache_size, obj_description(c.oid, 'pg_class') AS comment
                      FROM pg_sequences s JOIN pg_class c ON c.oid = to_regclass(format('%I.%I', s.schemaname, s.sequencename))
                     WHERE s.schemaname = 'public' ORDER BY s.sequencename
                ''',
            }.items():
                cursor.execute(query)
                facts[name] = [dict(row) for row in cursor.fetchall()]
            return facts

    def foreign_keys(self):
        """Read validation flags and count orphans even for unvalidated foreign keys."""
        with self._cursor() as cursor:
            cursor.execute('''
                SELECT k.conname AS name, c.relname AS child, pn.nspname AS parent_schema, p.relname AS parent,
                       k.convalidated AS validated, k.confmatchtype AS match,
                       array_agg(a.attname ORDER BY keys.pos) AS child_columns,
                       array_agg(b.attname ORDER BY keys.pos) AS parent_columns
                  FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
                  JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_class p ON p.oid = k.confrelid
                  JOIN pg_namespace pn ON pn.oid = p.relnamespace
                  CROSS JOIN LATERAL unnest(k.conkey, k.confkey) WITH ORDINALITY AS keys(src, dst, pos)
                  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = keys.src
                  JOIN pg_attribute b ON b.attrelid = p.oid AND b.attnum = keys.dst
                 WHERE k.contype = 'f' AND n.nspname = 'public'
                 GROUP BY k.oid, c.relname, pn.nspname, p.relname ORDER BY c.relname, k.conname
            ''')
            keys = [dict(row) for row in cursor.fetchall()]
            for key in keys:
                key['orphans'] = self._orphans(cursor, key)
            return keys

    @staticmethod
    def _orphans(cursor, key):
        child = [sql.Identifier('c', column) for column in key['child_columns']]
        parent = [sql.Identifier('p', column) for column in key['parent_columns']]
        present = sql.SQL(' AND ').join(sql.SQL('{} IS NOT NULL').format(column) for column in child)
        match = sql.SQL(' AND ').join(sql.SQL('{} = {}').format(p, c) for p, c in zip(parent, child))
        partial = sql.SQL('FALSE')
        if key['match'] == 'f':
            some_present = sql.SQL(' OR ').join(sql.SQL('{} IS NOT NULL').format(column) for column in child)
            partial = sql.SQL('NOT ({}) AND ({})').format(present, some_present)
        cursor.execute(sql.SQL('''
            SELECT count(*) AS orphans FROM {} c
             WHERE ({}) OR (({}) AND NOT EXISTS (SELECT FROM {} p WHERE {}))
        ''').format(_relation(key['child']), partial, present, sql.Identifier(key['parent_schema'], key['parent']), match))
        return cursor.fetchone()['orphans']

    def user_partner(self, user_id):
        with self._cursor() as cursor:
            cursor.execute('SELECT partner_id FROM public.res_users WHERE id = %s', (user_id,))
            row = cursor.fetchone()
            if not row or not row['partner_id']:
                message = 'The fixture user has no partner.'
                raise LookupError(message)
            return row['partner_id']

    @contextmanager
    def lock_fixture_row(self, table, row_id):
        """Hold one fixture row until context exit and return its lock identity."""
        with self._cursor(readonly=False) as cursor:
            cursor.execute(sql.SQL('''
                SELECT tableoid, pg_current_xact_id()::xid::text AS xid
                  FROM {} WHERE id = %s FOR UPDATE NOWAIT
            ''').format(_relation(table)), (row_id,))
            if not (row := cursor.fetchone()):
                raise LookupError(f'The fixture row {table}({row_id}) does not exist.')
            yield FixtureRowLock(self._database_oid, cursor.connection.get_backend_pid(), row['xid'],
                                 row['tableoid'], table, row_id)

    def wait_for_guarded_lock(self, lock, *, operation_key, odoo_pid, timeout, interval=0.05):
        """Return the guarded transaction waiting directly on the held fixture row."""
        if lock.database_oid != self._database_oid:
            message = 'The row lock belongs to another fixture database.'
            raise ValueError(message)

        def sample():
            with self._cursor() as cursor:
                cursor.execute('''
                    WITH guard AS (SELECT hashtextextended(%s, 0) AS lock_id)
                    SELECT a.pid, a.backend_start::text, a.application_name, a.backend_xid::text AS xid,
                           a.wait_event_type, a.wait_event, a.query
                      FROM pg_stat_activity a CROSS JOIN guard
                     WHERE a.datid = %s AND a.application_name = %s AND a.state = 'active'
                       AND a.backend_xid IS NOT NULL AND a.wait_event_type = 'Lock'
                       AND %s = ANY(pg_blocking_pids(a.pid))
                       AND EXISTS (SELECT FROM pg_locks l WHERE l.pid = a.pid AND NOT l.granted
                                   AND l.locktype = 'transactionid' AND l.transactionid = %s::xid)
                       AND EXISTS (SELECT FROM pg_locks l WHERE l.pid = a.pid AND l.granted
                                   AND l.database = a.datid AND l.relation = %s)
                       AND EXISTS (SELECT FROM pg_locks l WHERE l.pid = a.pid AND l.granted
                                   AND l.database = a.datid AND l.locktype = 'advisory' AND l.mode = 'ExclusiveLock'
                                   AND l.objsubid = 1 AND ((l.classid::bigint << 32) | l.objid::bigint) = guard.lock_id)
                ''', (f'crm.offline:{operation_key}', self._database_oid, f'odoo-{odoo_pid}',
                      lock.pid, lock.xid, lock.relation_oid))
                matches = []
                for row in cursor.fetchall():
                    query = row.pop('query') or ''
                    if table := _FK_INSERT_TARGETS.get(lock.table):
                        match = _FK_INSERT.match(query)
                        if not match or match[1].lower() != table:
                            continue
                        statement = f'INSERT INTO {table}'
                    elif lock.table == 'mail_activity':
                        if not _ACTIVITY_SELECT.match(query):
                            continue
                        statement = 'SELECT FROM mail_activity FOR UPDATE'
                    else:
                        statement = None
                    matches.append(dict(row, blocker_pid=lock.pid, blocker_xid=lock.xid,
                                        table=lock.table, row_id=lock.row_id, statement=statement))
                if len(matches) > 1:
                    message = 'More than one backend matches the guarded request and fixture row lock.'
                    raise RuntimeError(message)
                return matches[0] if matches else None

        return _wait(sample, timeout, interval, f'Odoo did not wait in the guarded write on {lock.table}({lock.row_id}).')

    @contextmanager
    def lock_lead(self, lead_id):
        """The fixture lead stays locked until context exit."""
        with self._cursor(readonly=False) as cursor:
            cursor.execute('SELECT id FROM public.crm_lead WHERE id = %s FOR UPDATE NOWAIT', (lead_id,))
            if not cursor.fetchone():
                message = 'The fixture lead does not exist.'
                raise LookupError(message)
            yield FixtureLock(self._database_oid, cursor.connection.get_backend_pid(), lead_id)

    def wait_for_lock(self, lock, *, odoo_pid, timeout, interval=0.05):
        """Identify the Odoo backend blocked by this observer's fixture lock."""
        if lock.database_oid != self._database_oid:
            message = 'The lead lock belongs to another fixture database.'
            raise ValueError(message)

        def sample():
            with self._cursor() as cursor:
                cursor.execute('''
                    SELECT a.pid, a.backend_start::text, a.application_name, a.wait_event_type, a.wait_event
                      FROM pg_stat_activity a
                     WHERE a.datid = %s AND a.application_name = %s AND a.state = 'active'
                       AND a.wait_event_type = 'Lock' AND %s = ANY(pg_blocking_pids(a.pid))
                       AND EXISTS (SELECT FROM pg_locks l WHERE l.pid = a.pid AND l.database = a.datid
                                   AND l.relation = 'public.crm_lead'::regclass)
                     ORDER BY a.pid
                ''', (self._database_oid, f'odoo-{odoo_pid}', lock.pid))
                rows = cursor.fetchall()
                if len(rows) > 1:
                    message = 'More than one Odoo backend is waiting on the fixture lead.'
                    raise RuntimeError(message)
                return dict(rows[0], lead_id=lock.lead_id) if rows else None

        return _wait(sample, timeout, interval, 'Odoo did not wait on the fixture lead lock.')

    def wait_for_backend_exit(self, backend, *, timeout, interval=0.05):
        """Wait until the captured backend is gone, even if its PID has been reused."""
        def sample():
            with self._cursor() as cursor:
                cursor.execute('''
                    SELECT NOT EXISTS (SELECT FROM pg_stat_activity WHERE datid = %s AND pid = %s
                                       AND backend_start = %s) AS exited
                ''', (self._database_oid, backend['pid'], backend['backend_start']))
                return cursor.fetchone()['exited']

        return _wait(sample, timeout, interval, 'The captured PostgreSQL backend is still running.')

    @staticmethod
    def _module_state(cursor):
        if not _exists(cursor, 'ir_module_module'):
            return None
        cursor.execute("SELECT state FROM public.ir_module_module WHERE name = 'crm'")
        row = cursor.fetchone()
        return row['state'] if row else None

    def module_state(self):
        """Return the CRM module state visible to an independent transaction."""
        with self._cursor() as cursor:
            return self._module_state(cursor)

    def wait_for_module_work(self, *, odoo_pid, timeout, stop, interval=0.005):
        """Capture active CRM work with a state witness from that backend's transaction."""
        application = f'odoo-{odoo_pid}{_UPGRADE_MARKER}'
        with self._cursor() as cursor:
            def sample():
                if stop.is_set():
                    message = 'The upgrade observation was cancelled.'
                    raise InterruptedError(message)
                cursor.execute('SELECT pg_stat_clear_snapshot()')
                cursor.execute('''
                    SELECT pid, backend_start::text, application_name, backend_xid::text AS xid, query
                      FROM pg_stat_activity
                     WHERE datid = %s AND application_name = %s AND state = 'active' AND backend_xid IS NOT NULL
                     ORDER BY pid
                ''', (self._database_oid, application))
                matches = []
                for row in cursor.fetchall():
                    query = row.pop('query')
                    if query and (match := _UPDATE_QUERY.match(query)):
                        matches.append(dict(row, module_state='to upgrade', relation=match.group(1)))
                if len(matches) > 1:
                    message = 'More than one upgrade backend is executing CRM work.'
                    raise RuntimeError(message)
                return matches[0] if matches else None

            return _wait(sample, timeout, interval, 'No active CRM work with in-transaction `to upgrade` state was observed.')
