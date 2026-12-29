# Part of Odoo. See LICENSE file for full copyright and licensing details.

from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from json import dumps, loads
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from psycopg2.errors import SerializationFailure, UniqueViolation

from odoo import SUPERUSER_ID, Command, api
from odoo.exceptions import (
    AccessError,
    ConcurrencyError,
    MissingError,
    RedirectWarning,
    ValidationError,
)
from odoo.http import request
from odoo.logging import JSONFormatter
from odoo.sql_db import db_connect
from odoo.tests import HttpCase
from odoo.tests.common import new_test_user, tagged
from odoo.tools import SQL, mute_logger

from odoo.addons.base.models.ir_autovacuum import is_autovacuum
from odoo.addons.base.tests.common import BaseCommon
from odoo.addons.crm.controllers import offline
from odoo.addons.crm.controllers.offline import (
    CrmOfflineDataSet,
    OfflineOperationRefused,
    OfflineOwnerMismatch,
)
from odoo.addons.web.models.models import UnlinkBlockedError


@tagged('post_install', '-at_install')
class TestCrmOfflineLedger(BaseCommon):
    _test_user_groups = ('base.group_user', 'sales_team.group_sale_salesman')

    @classmethod
    def setup_independent_company(cls, **kwargs):
        return cls._create_company(name='Offline Ledger Sales', **kwargs)

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.operation = cls.env['crm.offline.operation']
        cls.journal = cls.env['crm.offline.journal']
        cls.ledger_owner = cls._test_user
        cls.other_owner = cls._new_user('offline_ledger_other', 'sales_team.group_sale_salesman')
        cls.portal = cls._new_user('offline_ledger_portal', 'base.group_portal')
        cls.reader = cls._new_user('offline_ledger_reader', 'base.group_system')
        cls.lead = cls.env['crm.lead'].create({
            'name': 'Offline ledger lead',
            'type': 'lead',
            'user_id': cls.ledger_owner.id,
            'company_id': cls.company.id,
        })

    @classmethod
    def _new_user(cls, login, groups):
        return new_test_user(
            cls.env, login=login, groups=groups, company_id=cls.company.id,
            company_ids=[Command.set(cls.company.ids)],
        )

    def _seed_operation(self, **values):
        return self.operation.sudo().create({
            'key': str(uuid4()),
            'user_id': self.ledger_owner.id,
            'journal': str(uuid4()),
            'sequence': 1,
            'outcome': 'applied',
            **values,
        })

    def _seed_journal(self, **values):
        return self.journal.sudo().create({'journal': str(uuid4()), 'user_id': self.ledger_owner.id, **values})

    @contextmanager
    def _routing_request(self):
        with self.debug_mode():
            http = request.env['ir.http']
            request.env = http.with_context(host_id=http._get_host_id_from_domain(request.httprequest.host)).env
            yield

    def _envelope(self, journal, sequence, *, settled=0, resend=False):
        with self._routing_request():
            readiness = CrmOfflineDataSet().offline_ready(owner=f'{self.env.cr.dbname}:{self.env.uid}')
        self.assertTrue(readiness['ready'])
        return {
            'v': readiness['v'], 'op': str(uuid4()), 'owner': f'{self.env.cr.dbname}:{self.env.uid}',
            'journal': journal, 'seq': sequence, 'settled': settled, 'time': 1234,
            'ready': readiness['registry_hash'], 'intake': 'online', 'resend': resend,
            'trace': {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]},
        }

    def _attempt(self, envelope, method, args, *, actor=None, button=False, **kwargs):
        actor = actor or self.ledger_owner
        context = dict(self.default_env_context(), allowed_company_ids=[self.company.id], uid=self.other_owner.id)
        with self.with_user(actor.login), self.debug_mode():
            controller = CrmOfflineDataSet()
            call = controller.offline_call_button if button else controller.offline_call_kw
            return call('crm.lead', method, args, dict(kwargs, context=context), offline=envelope)

    def _operation_for(self, envelope):
        return self.operation.sudo().search([('key', '=', envelope['op'])])

    def _journal_for(self, envelope):
        return self.journal.sudo().search([('journal', '=', envelope['journal'])])

    def test_readiness_uses_request_routing_context(self):
        with self._routing_request():
            ready = CrmOfflineDataSet().offline_ready(owner=f'{self.env.cr.dbname}:{self.env.uid}')
            self.assertNotIn('host_id', self.env.context)
            self.assertEqual(sorted(offline._unsafe_paths(self.env, offline._PATHS)), ready['unsafe_paths'])

    def test_offline_models_are_not_utm_reference_targets(self):
        lead = self.lead.with_user(self.ledger_owner)
        form = self.env.ref('crm.crm_lead_view_form')
        fields = lead.get_views([(form.id, 'form')])['models']['crm.lead']['fields']
        selection = dict(fields['utm_reference']['selection'])
        self.assertIn('utm.campaign', selection)
        self.assertNotIn(self.operation._name, selection)
        self.assertNotIn(self.journal._name, selection)

    def test_offline_models_do_not_change_saved_filter_selection(self):
        filters = self.env['ir.filters'].with_user(self.ledger_owner)
        native_selection = super(self.env.registry['ir.filters'], filters)._list_all_models()
        offline_models = {self.operation._name, self.journal._name}
        self.assertTrue(offline_models <= {model for model, _label in native_selection})
        selection = filters.fields_get(['model_id'], ['selection'])['model_id']['selection']
        self.assertEqual(list(selection), [(model, label) for model, label in native_selection if model not in offline_models])

    def test_registered_columns_and_indexes(self):
        timestamp = 'timestamp without time zone'
        audit_columns = {
            'id': ('integer', True),
            'create_uid': ('integer', False),
            'create_date': (timestamp, False),
            'write_uid': ('integer', False),
            'write_date': (timestamp, False),
        }
        operation_columns = {
            'key': ('character varying(36)', False),
            'user_id': ('integer', True),
            'journal': ('character varying(36)', False),
            'sequence': ('integer', False),
            'fingerprint': ('character varying(64)', False),
            'route_kind': ('character varying', False),
            'model_name': ('character varying', False),
            'method': ('character varying', False),
            'outcome': ('character varying', False),
            'rejection_code': ('character varying', False),
            'res_ids': ('jsonb', False),
            'applied_on_resend': ('boolean', False),
            'client_time': (timestamp, False),
            'duplicate_count': ('integer', False),
            'last_duplicate_date': (timestamp, False),
            'confirmed_date': (timestamp, False),
        }
        journal_columns = {
            'journal': ('character varying(36)', True),
            'user_id': ('integer', True),
            'settled_through': ('integer', False),
        }
        operation_indexes = (
            ('pkey', 'id', 'PRIMARY KEY'),
            ('key_unique', 'key', 'UNIQUE'),
            ('owner_sequence_idx', 'user_id, journal, sequence', None),
            ('confirmed_date_idx', 'confirmed_date', None),
            ('create_date_idx', 'create_date', None),
        )
        journal_indexes = (
            ('pkey', 'id', 'PRIMARY KEY'),
            ('journal_unique', 'journal', 'UNIQUE'),
        )
        for model, table, fields, index_specs in (
            (self.operation, 'crm_offline_operation', operation_columns, operation_indexes),
            (self.journal, 'crm_offline_journal', journal_columns, journal_indexes),
        ):
            with self.subTest(model=model._name):
                self.assertEqual(model._table, table)
                expected_columns = audit_columns | fields
                self.assertLessEqual(expected_columns.keys(), model._fields.keys())
                columns = self.env.execute_query(SQL('''
                    SELECT attname, format_type(atttypid, atttypmod), attnotnull
                    FROM pg_attribute
                    WHERE attrelid = to_regclass(%s) AND attnum > 0 AND NOT attisdropped
                ''', table))
                self.assertEqual({name: (sql_type, not_null) for name, sql_type, not_null in columns}, expected_columns)
                owner_field = model._fields['user_id']
                self.assertEqual((owner_field.comodel_name, owner_field.required, owner_field.ondelete),
                                 ('res.users', True, 'cascade'))

                indexes = self.env.execute_query(SQL('''
                    SELECT c.relname, pg_get_indexdef(i.indexrelid), obj_description(i.indexrelid, 'pg_class'),
                           i.indisvalid, pg_get_constraintdef(con.oid)
                    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                    LEFT JOIN pg_constraint con
                      ON con.conindid = i.indexrelid AND con.conrelid = i.indrelid AND con.contype IN ('p', 'u')
                    WHERE i.indrelid = to_regclass(%s)
                ''', table))
                self.assertEqual(set(indexes), {
                    (
                        f'{table}_{name}',
                        (f'CREATE {"UNIQUE " if constraint else ""}INDEX {table}_{name} '
                         f'ON public.{table} USING btree ({expression})'),
                        None if constraint else f'INDEX ({expression})',
                        True,
                        f'{constraint} ({expression})' if constraint else None,
                    )
                    for name, expression, constraint in index_specs
                })

    def test_unique_keys_across_owners(self):
        operation = self._seed_operation()
        journal = self._seed_journal(journal=operation.journal)
        self.assertEqual(journal.settled_through, 0)
        for model, field, value, create in (
            (self.operation, 'key', operation.key, self._seed_operation),
            (self.journal, 'journal', journal.journal, self._seed_journal),
        ):
            with self.subTest(model=model._name):
                with mute_logger('odoo.sql_db'), self.assertRaises(UniqueViolation):
                    create(user_id=self.other_owner.id, **{field: value})
                self.env.invalidate_all()
                self.assertEqual(model.sudo().search_count([(field, '=', value)]), 1)

    def test_owner_deletion_cascades(self):
        disposable = self._new_user('offline_ledger_disposable', 'base.group_user')
        journal = self._seed_journal(user_id=disposable.id)
        operation = self._seed_operation(user_id=disposable.id, journal=journal.journal)
        retained = self._seed_operation()
        retained_fence = self._seed_journal(journal=retained.journal)

        disposable.unlink()
        self.env.invalidate_all()
        self.assertFalse(operation.exists())
        self.assertFalse(journal.exists())
        self.assertEqual(retained.exists(), retained)
        self.assertEqual(retained_fence.exists(), retained_fence)

    def test_guard_audit_uses_session_user_and_server_time(self):
        envelope = self._envelope(str(uuid4()), 1, resend=True)
        [server_time] = self.env.execute_query(SQL("SELECT timezone('UTC', now())"))[0]
        args = [self.lead.ids, {'name': 'Saved by the ledger owner'}]
        self._attempt(envelope, 'web_save', args, specification={})
        self.env.invalidate_all()

        operation = self._operation_for(envelope)
        journal = self._journal_for(envelope)
        self.assertEqual(self.lead.name, 'Saved by the ledger owner')
        self.assertEqual(self.lead.write_uid, self.ledger_owner)
        for record in (operation, journal):
            with self.subTest(model=record._name):
                self.assertEqual(record.user_id, self.ledger_owner)
                self.assertEqual(record.create_uid, self.ledger_owner)
                self.assertEqual(record.write_uid, self.ledger_owner)
                self.assertEqual(record.create_date, server_time)
                self.assertEqual(record.write_date, server_time)
        self.assertEqual(operation.client_time, datetime(1970, 1, 1, 0, 0, 1, 234000))
        self.assertEqual((operation.route_kind, operation.model_name, operation.method, operation.outcome),
                         ('call_kw', 'crm.lead', 'web_save', 'applied'))
        self.assertEqual(operation.res_ids, {'crm.lead': self.lead.ids})
        self.assertTrue(operation.applied_on_resend)
        self.assertEqual(operation.duplicate_count, 0)
        self.assertFalse(operation.last_duplicate_date)

        with self.assertRaises(OfflineOwnerMismatch):
            self._attempt(envelope, 'web_save', args, actor=self.other_owner, specification={})
        other_session = dict(envelope, owner=f'{self.env.cr.dbname}:{self.other_owner.id}')
        with self.assertRaisesRegex(OfflineOperationRefused, '^mismatch$'):
            self._attempt(other_session, 'web_save', args, actor=self.other_owner, specification={})
        self.env.invalidate_all()
        self.assertEqual(operation.duplicate_count, 0)
        self.assertEqual(journal.settled_through, 0)

    @patch.object(offline, '_unsafe_intent', return_value=False)
    def test_new_keys_bind_effect_bearing_expectations_even_when_initially_empty(self, _allowed):
        partner = self.env['res.partner'].create({'name': 'Offline expectation contact', 'email': 'shown@example.test'})
        self.lead.partner_id = partner
        for augmented in (False, True):
            with self.subTest(augmented=augmented):
                args = [self.lead.ids, {'email_from': 'saved@example.test'}]
                shown = {'partner_id': partner.id, 'email_from': self.lead.email_from, 'partner_email': partner.email}
                original = self._envelope(str(uuid4()), 1)
                if augmented:
                    original['expect'] = shown
                self._attempt(original, 'web_save', args, specification={})
                changed = dict(original, resend=True, expect=dict(shown, partner_email='new-snapshot@example.test'))
                with self.assertRaisesRegex(OfflineOperationRefused, '^mismatch$'):
                    self._attempt(changed, 'web_save', args, specification={})
                equivalent = dict(original, resend=True, expect=dict(original.get('expect', {}), partner_phone='5550123'))
                receipt = self._attempt(equivalent, 'web_save', args, specification={'name': {}}, next_id=False)
                self.assertEqual(receipt, {'offline_applied': {
                    'key': original['op'], 'res_ids': {'crm.lead': self.lead.ids}, 'withheld': False,
                }})
                self.env.invalidate_all()
                self.assertEqual(self._operation_for(original).duplicate_count, 1)

    def test_legacy_fingerprint_recovers_only_the_recorded_disposition(self):
        args = [self.lead.ids, {'email_from': 'must-not-run@example.test'}]
        context = dict(self.default_env_context(), allowed_company_ids=[self.company.id], uid=self.other_owner.id)
        intent = ['call_kw', 'crm.lead', 'web_save', args, {'context': context}]
        legacy = sha256(dumps(intent, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        for outcome in ('applied', 'rejected'):
            with self.subTest(outcome=outcome):
                attempt = self._envelope(str(uuid4()), 1, resend=True)
                attempt['expect'] = {'partner_id': False, 'email_from': 'earlier@example.test'}
                row = self._seed_operation(
                    key=attempt['op'], journal=attempt['journal'], fingerprint=legacy, outcome=outcome,
                    rejection_code='state' if outcome == 'rejected' else False, res_ids={'crm.lead': self.lead.ids},
                )
                with patch.object(offline, '_unsafe_intent', return_value=False), patch.object(offline._Operation, 'execute') as execute:
                    if outcome == 'applied':
                        self.assertEqual(self._attempt(attempt, 'web_save', args, specification={}), {'offline_applied': {
                            'key': attempt['op'], 'res_ids': {'crm.lead': self.lead.ids}, 'withheld': False,
                        }})
                    else:
                        with self.assertRaisesRegex(OfflineOperationRefused, '^state$'):
                            self._attempt(attempt, 'web_save', args, specification={})
                    execute.assert_not_called()
                self.assertEqual(row.fingerprint, legacy)
                self.assertEqual(row.duplicate_count, int(outcome == 'applied'))

    @patch.object(offline, '_unsafe_intent', return_value=False)
    def test_fence_confirms_only_owner_journal_and_sequence(self, _allowed):
        journal_id = str(uuid4())
        applied, noop, rejected = (self._envelope(journal_id, seq) for seq in (1, 2, 3))
        create_args = [[], {'name': 'Created once at the fence'}]
        [created] = self._attempt(applied, 'web_save', create_args, specification={})
        self._attempt(noop, 'action_unarchive', [self.lead.ids])
        with self.registry_test_mode(), TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^state$'):
            self._attempt(rejected, 'action_set_won_rainbowman', [self.lead.ids], button=True)

        records = [self._operation_for(entry) for entry in (applied, noop, rejected)]
        self.assertEqual([row.outcome for row in records], ['applied', 'noop', 'rejected'])
        with patch.object(offline, '_unsafe_intent', return_value=True) as changed_policy:
            self.assertEqual(self._attempt(dict(noop, resend=True), 'action_unarchive', [self.lead.ids]), {
                'offline_applied': {'key': noop['op'], 'res_ids': {'crm.lead': self.lead.ids}, 'withheld': False},
            })
        changed_policy.assert_not_called()
        self.env.invalidate_all()
        self.assertEqual(records[1].duplicate_count, 1)
        self.assertEqual(records[2].rejection_code, 'OfflineOperationRefused:state')
        self.assertFalse(any(row.confirmed_date for row in records))
        others = self._seed_operation() | self._seed_operation(user_id=self.other_owner.id, journal=journal_id)
        fence = self._journal_for(applied)

        for sequence, settled, watermark in ((4, 2, 2), (5, 3, 3), (6, 1, 3)):
            with self.subTest(settled=settled):
                attempt = self._envelope(journal_id, sequence, settled=settled)
                self._attempt(attempt, 'action_unarchive', [self.lead.ids])
                self.env.invalidate_all()
                self.assertEqual(fence.settled_through, watermark)
                self.assertEqual([bool(row.confirmed_date) for row in records],
                                 [seq <= watermark for seq in (1, 2, 3)])
                self.assertFalse(any(others.mapped('confirmed_date')))
                self.assertFalse(self._operation_for(attempt).confirmed_date)

        with self.registry_test_mode():
            receipt = self._attempt(dict(applied, resend=True), 'web_save', create_args, specification={})
        self.assertEqual(receipt, {'offline_applied': {
            'key': applied['op'], 'res_ids': {'crm.lead': [created['id']]}, 'withheld': False,
        }})
        row = records[0]
        self.env.invalidate_all()
        self.assertEqual(row.duplicate_count, 1)
        self.assertGreaterEqual(row.last_duplicate_date, row.create_date)
        self.assertEqual(row.write_date, row.last_duplicate_date)
        self.assertEqual(self.env['crm.lead'].search([('name', '=', create_args[1]['name'])]).ids, [created['id']])
        with self.assertRaisesRegex(OfflineOperationRefused, '^state$'):
            self._attempt(dict(rejected, resend=True), 'action_set_won_rainbowman', [self.lead.ids], button=True)

    @patch.object(offline, '_unsafe_intent', return_value=False)
    def test_terminal_business_refusals_confirm_prior_rows_monotonically(self, _allowed):
        journal_id = str(uuid4())
        fence = self._seed_journal(journal=journal_id)
        first, second = (self._seed_operation(journal=journal_id, sequence=seq) for seq in (1, 2))
        other = self._seed_operation(journal=journal_id, user_id=self.other_owner.id)
        refusal = self._envelope(journal_id, 3)
        confirmed_at = None
        with self.registry_test_mode():
            for settled, watermark in ((1, 1), (2, 2), (1, 2)):
                with self.subTest(settled=settled, watermark=watermark):
                    carrier = dict(refusal, settled=settled, resend=confirmed_at is not None)
                    with TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^state$') as error:
                        self._attempt(carrier, 'action_set_won_rainbowman', [self.lead.ids], button=True)
                    self.assertEqual(error.exception._crm_offline_rejection, 'guard')
                    self.env.invalidate_all()
                    rejected = self._operation_for(refusal)
                    self.assertEqual((rejected.outcome, rejected.rejection_code), ('rejected', 'OfflineOperationRefused:state'))
                    self.assertEqual(fence.settled_through, watermark)
                    self.assertTrue(first.confirmed_date)
                    confirmed_at = confirmed_at or first.confirmed_date
                    self.assertEqual(first.confirmed_date, confirmed_at)
                    self.assertEqual(bool(second.confirmed_date), watermark == 2)
                    self.assertFalse(other.confirmed_date or rejected.confirmed_date)
                    self.assertEqual(self.lead.type, 'lead')

    @patch.object(offline, '_unsafe_intent', return_value=False)
    def test_committed_missing_lead_refusal_replay_audit_and_fence(self, _allowed):
        db = db_connect(self.cr.dbname)
        uid = self.env.ref('base.user_admin').id
        envelope = dict(self._envelope(str(uuid4()), 6), owner=f'{self.cr.dbname}:{uid}')
        deleted = self.lead.copy()
        deleted_id = deleted.id
        deleted.sudo().unlink()
        name = 'Private offline lead name'
        args = [[deleted_id], {'name': name}]
        row_id = None
        try:
            for settled, watermark, replay in ((4, 4, False), (5, 5, True), (3, 5, True)):
                with self.subTest(settled=settled):
                    trace = {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]}
                    attempt = dict(envelope, settled=settled, resend=replay, trace=trace)
                    with self.debug_mode(), self.assertLogs(offline.__name__) as logs, db.cursor() as cursor:
                        request.env = api.Environment(cursor, uid, {})
                        with TestCase.assertRaises(self, MissingError) as refused:
                            CrmOfflineDataSet().offline_call_kw('crm.lead', 'web_save', args, {'specification': {}}, offline=attempt)
                        cursor.rollback()
                    self.assertEqual(refused.exception._crm_offline_rejection, 'target')
                    self.assertEqual(refused.exception._crm_offline_proof, {
                        'key': envelope['op'], 'code': 'MissingError', 'replay': replay,
                    })
                    [record] = logs.records
                    serialized = JSONFormatter().format(record)
                    fields = loads(serialized)
                    self.assertEqual(fields['event'], 'rejected:MissingError')
                    self.assertIs(fields.get('replay', False), replay)
                    if replay:
                        self.assertEqual(fields['rejection_class'], 'MissingError')
                    self.assertEqual(
                        (fields['operation_key'], fields['journal'], fields['sequence'], fields['trace_id'], fields['parent_span_id']),
                        (envelope['op'], envelope['journal'], 6, trace['trace_id'], trace['span_id']),
                    )
                    self.assertNotIn(name, serialized)
                    self.assertNotIn('exc_info', fields)
                    with db.cursor() as observer:
                        observer.execute(SQL('''
                            SELECT o.id, o.outcome, o.rejection_code, o.duplicate_count, o.last_duplicate_date, j.settled_through
                              FROM crm_offline_operation o JOIN crm_offline_journal j ON j.journal = o.journal
                             WHERE o.key = %s
                        ''', envelope['op']))
                        [(current_id, *committed)] = observer.fetchall()
                    self.assertEqual(committed, ['rejected', 'MissingError', 0, None, watermark])
                    if replay:
                        self.assertEqual(current_id, row_id)
                    row_id = current_id
        finally:
            with db.cursor() as cleanup:
                cleanup.execute(SQL('DELETE FROM crm_offline_operation WHERE key = %s', envelope['op']))
                cleanup.execute(SQL('DELETE FROM crm_offline_journal WHERE journal = %s', envelope['journal']))

    def test_live_policy_fences_unresolved_keys_without_replacing_recorded_outcomes(self):
        journal_id = str(uuid4())
        applied, rejected, refused, later = (self._envelope(journal_id, seq) for seq in (1, 2, 3, 4))
        args = [self.lead.ids, {'name': 'Applied before the policy change'}]
        won_args = [self.lead.ids]
        with self.registry_test_mode(), patch.object(offline, '_unsafe_intent', return_value=False) as unsafe:
            self._attempt(applied, 'web_save', args, specification={})
            with TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^state$'):
                self._attempt(rejected, 'action_set_won_rainbowman', won_args, button=True)

            with patch.object(offline._Operation, 'execute') as execute:
                unsafe.return_value = True
                self.assertEqual(self._attempt(dict(applied, resend=True), 'web_save', args, specification={}), {
                    'offline_applied': {'key': applied['op'], 'res_ids': {'crm.lead': self.lead.ids}, 'withheld': False},
                })
                applied_row = self._operation_for(applied)
                self.assertEqual((applied_row.outcome, applied_row.duplicate_count), ('applied', 1))
                self.assertTrue(applied_row.last_duplicate_date)
                with self.assertLogs(offline.__name__, level='INFO') as logs:
                    with TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^state$') as repeat:
                        self._attempt(dict(rejected, resend=True), 'action_set_won_rainbowman', won_args, button=True)
                    self.assertEqual(repeat.exception._crm_offline_rejection, 'guard')
                    refused_args = [self.lead.ids, {'name': 'Must never apply'}]
                    with TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^unsafe$') as first:
                        self._attempt(dict(refused, settled=1), 'web_save', refused_args, specification={})
                    self.assertEqual(first.exception._crm_offline_rejection, 'guard')
                    unsafe.return_value = False
                    with TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^unsafe$') as repeat:
                        self._attempt(dict(refused, resend=True), 'web_save', refused_args, specification={})
                    self.assertEqual(repeat.exception._crm_offline_rejection, 'guard')
                self.assertEqual([record.event for record in logs.records], ['refused:state', 'refused:unsafe', 'refused:unsafe'])
                execute.assert_not_called()

            self.assertEqual(applied_row.duplicate_count, 1)
            self.assertEqual(self._operation_for(refused).rejection_code, 'OfflineOperationRefused:unsafe')
            self.assertEqual(self._journal_for(refused).settled_through, 1)
            self.assertTrue(self._operation_for(applied).confirmed_date)
            self.assertEqual(self.lead.name, args[1]['name'])
            self._attempt(dict(later, settled=3), 'action_unarchive', won_args)
            self.env.invalidate_all()
            self.assertEqual(self._journal_for(later).settled_through, 3)
            self.assertTrue(self._operation_for(refused).confirmed_date)

    def test_autovacuum_keeps_boundary_and_unconfirmed_rows(self):
        now = datetime(2024, 6, 1, 12)
        boundary = now - timedelta(hours=24)
        old = boundary - timedelta(seconds=1)
        fence = self._seed_journal(settled_through=3)
        confirmed = [self._seed_operation(journal=fence.journal, sequence=sequence, confirmed_date=when)
                     for sequence, when in enumerate((old, boundary, now), start=1)]
        with self.mock_datetime_and_now(old):
            unconfirmed = self._seed_operation(journal=fence.journal, sequence=4)
        self.assertEqual(unconfirmed.create_date, old)
        self.assertTrue(is_autovacuum(type(self.operation)._gc_confirmed_operations))

        with self.mock_datetime_and_now(now):
            self.operation.sudo()._gc_confirmed_operations()
        self.env.invalidate_all()
        self.assertEqual([bool(row.exists()) for row in confirmed], [False, True, True])
        self.assertEqual(unconfirmed.exists(), unconfirmed)
        self.assertFalse(unconfirmed.confirmed_date)
        self.assertEqual(fence.settled_through, 3)

    def test_autovacuum_batches_only_rows_older_than_both_cutoffs(self):
        now = datetime(2024, 6, 1, 12, microsecond=500_000)
        boundary = now - timedelta(hours=24)
        old = boundary - timedelta(microseconds=1)
        newest = self._seed_operation(confirmed_date=old)
        boundary_duplicate = self._seed_operation(confirmed_date=old, last_duplicate_date=boundary)
        recent_duplicate = self._seed_operation(confirmed_date=old, last_duplicate_date=now)
        oldest = self._seed_operation(confirmed_date=old - timedelta(seconds=2), last_duplicate_date=old)
        middle = self._seed_operation(confirmed_date=old - timedelta(seconds=1))
        ledger = self.operation.sudo()

        with patch('odoo.addons.crm.models.crm_offline_operation._GC_BATCH_SIZE', 2):
            with self.mock_datetime_and_now(now):
                self.assertEqual(ledger._gc_confirmed_operations(), (2, True))
                self.assertFalse((oldest | middle).exists())
                self.assertEqual((newest | boundary_duplicate | recent_duplicate).exists(),
                                 newest | boundary_duplicate | recent_duplicate)
                self.assertEqual(ledger._gc_confirmed_operations(), (1, False))
                self.assertFalse(newest.exists())
                self.assertEqual((boundary_duplicate | recent_duplicate).exists(), boundary_duplicate | recent_duplicate)
            with self.mock_datetime_and_now(now + timedelta(microseconds=1)):
                self.assertEqual(ledger._gc_confirmed_operations(), (1, False))
                self.assertFalse(boundary_duplicate.exists())
                self.assertEqual(recent_duplicate.exists(), recent_duplicate)

    @patch.object(offline, '_unsafe_intent', return_value=False)
    def test_purged_key_is_stale_without_reapplying(self, _allowed):
        journal_id = str(uuid4())
        original = self._envelope(journal_id, 1)
        confirmation = self._envelope(journal_id, 2, settled=1)
        args = [[], {'name': 'Created before cleanup'}]
        [created] = self._attempt(original, 'web_save', args, specification={})
        self._attempt(confirmation, 'action_unarchive', [self.lead.ids])
        row = self._operation_for(original)
        fence = self._journal_for(original)
        self.assertEqual(fence.settled_through, 1)
        self.assertTrue(row.confirmed_date)

        with self.mock_datetime_and_now(row.confirmed_date + timedelta(hours=25)):
            self.operation.sudo()._gc_confirmed_operations()
        self.env.invalidate_all()
        self.assertFalse(row.exists())
        fence_state = fence.read(['user_id', 'settled_through', 'write_date'])
        self.assertEqual(fence_state[0]['settled_through'], 1)
        remaining = self.operation.sudo().search([('journal', '=', journal_id)])
        self.assertEqual(remaining.key, confirmation['op'])
        ledger_state = remaining.read(['key', 'outcome', 'confirmed_date', 'duplicate_count', 'last_duplicate_date'])

        with self.assertRaisesRegex(OfflineOperationRefused, '^stale$'):
            self._attempt(dict(original, resend=True), 'web_save', args, specification={})
        self.env.invalidate_all()
        self.assertEqual(self.env['crm.lead'].search([('name', '=', args[1]['name'])]).ids, [created['id']])
        self.assertEqual(self.operation.sudo().search([('journal', '=', journal_id)]), remaining)
        self.assertEqual(remaining.read(list(ledger_state[0])), ledger_state)
        self.assertEqual(fence.read(list(fence_state[0])), fence_state)

    def test_new_intents_check_policy_at_a_settled_position(self):
        journal = str(uuid4())
        carrier = self._envelope(journal, 2, settled=1)
        saved_name = 'Saved above the fence'
        args = [self.lead.ids, {'name': 'Must not apply below the fence'}]
        with (
            self.registry_test_mode(), mute_logger(offline.__name__),
            patch.object(offline, '_unsafe_intent', return_value=False) as unsafe,
        ):
            self._attempt(carrier, 'web_save', [self.lead.ids, {'name': saved_name}], specification={})
            for method, code in (('web_save', 'stale'), ('write', 'unsupported'), ('web_save', 'unsafe')):
                with self.subTest(code=code):
                    envelope = self._envelope(journal, 1)
                    unsafe.return_value = code == 'unsafe'
                    kwargs = {'specification': {}} if method == 'web_save' else {}
                    with TestCase.assertRaisesRegex(self, OfflineOperationRefused, f'^{code}$') as first:
                        self._attempt(envelope, method, args, **kwargs)
                    self.assertEqual(first.exception._crm_offline_proof, {'key': envelope['op'], 'code': code, 'replay': False})
                    row = self._operation_for(envelope)
                    if code == 'stale':
                        self.assertFalse(row)
                        continue
                    self.assertEqual(first.exception._crm_offline_rejection, 'guard')
                    self.assertEqual((row.outcome, row.rejection_code), ('rejected', f'OfflineOperationRefused:{code}'))
                    self.assertTrue(row.confirmed_date)
                    with (
                        patch.object(offline._Operation, 'policy') as policy,
                        TestCase.assertRaisesRegex(self, OfflineOperationRefused, f'^{code}$') as repeated,
                    ):
                        self._attempt(dict(envelope, resend=True), method, args, **kwargs)
                    policy.assert_not_called()
                    self.assertEqual(repeated.exception._crm_offline_proof, {'key': envelope['op'], 'code': code, 'replay': True})
                    self.assertEqual(self._operation_for(envelope), row)
            self.env.invalidate_all()
            self.assertEqual(self._journal_for(carrier).settled_through, 1)
            self.assertEqual(self.lead.name, saved_name)

    def test_committed_purge_cannot_reopen_a_key_in_an_old_snapshot(self):
        db = db_connect(self.cr.dbname)
        path = ('call_kw', 'crm.lead', 'web_save')
        for visible in (True, False):
            with self.subTest(fence_visible_at_snapshot=visible):
                envelope = self._envelope(str(uuid4()), 1, resend=True)
                args = [[], {'name': 'Must not be created twice'}]
                kwargs = {'specification': {}}
                with patch.object(offline, '_policy_refusal', return_value=None), patch.object(offline._Operation, 'execute') as execute:
                    try:
                        if visible:
                            with db.cursor() as writer:
                                initial = api.Environment(writer, SUPERUSER_ID, {})
                                offline._Operation(initial, path, args, kwargs, envelope, None).fence(writer)
                        with db.cursor() as reader:
                            reader.execute(SQL('SELECT settled_through FROM crm_offline_journal WHERE journal = %s', envelope['journal']))
                            self.assertEqual(reader.fetchone(), (0,) if visible else None)
                            with db.cursor() as writer:
                                committed = api.Environment(writer, SUPERUSER_ID, {})
                                original = offline._Operation(committed, path, args, kwargs, envelope, None)
                                original.fence(writer)
                                self.assertTrue(original.insert(writer, 'applied'))
                                carrier = dict(envelope, seq=2, settled=1)
                                confirmation = offline._Operation(committed, path, args, kwargs, carrier, None)
                                confirmation.advance_fence(writer, 0)
                                writer.execute(SQL('DELETE FROM crm_offline_operation WHERE key = %s AND confirmed_date IS NOT NULL', original.key))
                                self.assertEqual(writer.rowcount, 1)
                            stale = api.Environment(reader, SUPERUSER_ID, {})
                            replay = offline._Operation(stale, path, args, kwargs, envelope, None)
                            span = offline._GuardSpan(path[0], reader.dbname, SUPERUSER_ID)
                            with mute_logger('odoo.sql_db'), TestCase.assertRaises(self, SerializationFailure):
                                replay.run(span)
                            reader.rollback()
                            with TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^stale$') as refusal:
                                replay.run(span)
                            self.assertEqual(refusal.exception._crm_offline_proof,
                                             {'key': envelope['op'], 'code': 'stale', 'replay': False})
                            self.assertIsNone(replay.existing(reader))
                    finally:
                        with db.cursor() as cleanup:
                            cleanup.execute(SQL('DELETE FROM crm_offline_operation WHERE key = %s', envelope['op']))
                            cleanup.execute(SQL('DELETE FROM crm_offline_journal WHERE journal = %s', envelope['journal']))
                    execute.assert_not_called()

    def test_settled_position_refusal_arbitrates_session_lock_and_stale_snapshots(self):
        db = db_connect(self.cr.dbname)
        path = ('call_kw', 'crm.lead', 'web_save')
        envelope = self._envelope(str(uuid4()), 1, resend=True)
        args = [[], {'name': 'Must not apply at an already settled position'}]
        kwargs = {'specification': {}}

        def operation(cursor, **changes):
            return offline._Operation(api.Environment(cursor, SUPERUSER_ID, {}), path, args, kwargs, dict(envelope, **changes), None)

        def run(cursor):
            return operation(cursor).run(offline._GuardSpan(path[0], cursor.dbname, SUPERUSER_ID))

        with patch.object(offline._Operation, 'execute') as execute, mute_logger(offline.__name__):
            try:
                with db.cursor() as writer:
                    carrier = operation(writer, seq=2, settled=1)
                    carrier.advance_fence(writer, carrier.fence(writer))
                with db.cursor() as eligible, db.cursor() as ineligible:
                    self.assertIsNone(operation(eligible).existing(eligible))
                    self.assertIsNone(operation(ineligible).existing(ineligible))
                    lock_id = operation(eligible).lock_id
                    eligible.execute(SQL('SELECT pg_advisory_lock(%s)', lock_id))
                    try:
                        with (patch.object(offline, '_unsafe_intent', return_value=True),
                              TestCase.assertRaisesRegex(self, ConcurrencyError, offline._REJECTION_IN_PROGRESS)):
                            run(ineligible)
                    finally:
                        eligible.execute(SQL('SELECT pg_advisory_unlock(%s)', lock_id))
                    with db.cursor() as writer:
                        self.assertIsNone(operation(writer).existing(writer))
                        with (patch.object(offline, '_unsafe_intent', return_value=True),
                              TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^unsafe$')):
                            run(writer)
                    for cursor, unsafe in ((eligible, False), (ineligible, True)):
                        with self.subTest(unsafe=unsafe):
                            with (patch.object(offline, '_unsafe_intent', return_value=unsafe),
                                  TestCase.assertRaisesRegex(self, ConcurrencyError, offline._DISPOSITION_NOT_VISIBLE)):
                                run(cursor)
                            cursor.rollback()
                            with (patch.object(offline._Operation, 'policy') as policy,
                                  TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^unsafe$') as replay):
                                run(cursor)
                            policy.assert_not_called()
                            self.assertEqual(replay.exception._crm_offline_proof,
                                             {'key': envelope['op'], 'code': 'unsafe', 'replay': True})
            finally:
                with db.cursor() as cleanup:
                    cleanup.execute(SQL('DELETE FROM crm_offline_operation WHERE key = %s', envelope['op']))
                    cleanup.execute(SQL('DELETE FROM crm_offline_journal WHERE journal = %s', envelope['journal']))
            execute.assert_not_called()

    def test_metrics_use_exact_windows_and_access_filtered_nearest_ranks(self):
        now = datetime(2024, 6, 1, 12, microsecond=500_000)
        cutoff = now - timedelta(hours=24)
        oldest = now - timedelta(days=3)
        edge = cutoff - timedelta(microseconds=1)
        applied = {'model_name': 'crm.lead', 'method': 'web_save', 'applied_on_resend': True}
        with self.mock_datetime_and_now(cutoff):
            for seconds in range(-10, 10):
                self._seed_operation(**applied, client_time=cutoff - timedelta(seconds=seconds - 0.25))
            self._seed_operation(**applied, outcome='noop', last_duplicate_date=edge)
            self._seed_operation(outcome='rejected', rejection_code='unsafe')
            self._seed_operation(**applied, client_time=cutoff, user_id=self.other_owner.id)
        with self.mock_datetime_and_now(oldest):
            self._seed_operation(**applied, client_time=oldest, last_duplicate_date=cutoff)
        with self.mock_datetime_and_now(edge):
            self._seed_operation(**applied, client_time=edge, last_duplicate_date=cutoff)
            self._seed_operation(outcome='rejected', rejection_code='stale')
        self.env['ir.access'].sudo().create({
            'name': 'Visible ledger owner',
            'model_id': self.env['ir.model']._get_id('crm.offline.operation'),
            'operation': 'r',
            'domain': repr([('user_id', '=', self.ledger_owner.id)]),
        })

        with patch('odoo.addons.crm.models.crm_offline_operation.datetime', wraps=datetime) as clock:
            clock.now.return_value = now.replace(tzinfo=UTC)
            samples = self.operation.with_user(self.reader)._get_offline_metric_samples()
        clock.now.assert_called_once_with(UTC)
        expected = [
            ('crm_offline_unconfirmed_operations', {}, 25),
            ('crm_offline_oldest_unconfirmed_seconds', {}, 259200),
            ('crm_offline_applied_24h', {'model': 'crm.lead', 'method': 'web_save'}, 21),
            ('crm_offline_applied_on_resend_24h', {}, 21),
            ('crm_offline_rejected_24h', {'code': 'unsafe'}, 1),
            ('crm_offline_operations_with_duplicates_24h', {}, 2),
            ('crm_offline_reported_delay_seconds', {'quantile': '0.5'}, -1.25),
            ('crm_offline_reported_delay_seconds', {'quantile': '0.95'}, 7.75),
            ('crm_offline_reported_delay_seconds', {'quantile': '0.99'}, 8.75),
        ]
        self.assertEqual(len(samples), len(expected))
        by_series = {(name, tuple(sorted(labels.items()))): value for name, labels, value in samples}
        for name, labels, value in expected:
            with self.subTest(metric=name, labels=labels):
                self.assertEqual(by_series.get((name, tuple(sorted(labels.items())))), value)

    def test_unified_access_grants_only_system_read(self):
        for record, xmlid, key_field in (
            (self._seed_operation(), 'crm.access_crm_offline_operation_system', 'key'),
            (self._seed_journal(), 'crm.access_crm_offline_journal_system', 'journal'),
        ):
            grant = self.env.ref(xmlid).sudo()
            self.assertEqual(grant._name, 'ir.access')
            grants = self.env['ir.access'].sudo().with_context(active_test=False).search([('model_id.model', '=', record._name)])
            self.assertEqual(grants, grant)
            self.assertEqual(grant.group_id, self.group_system)
            self.assertEqual(grant.operation, 'r')
            self.assertTrue(grant.active)
            self.assertFalse(grant.domain)
            key = record[key_field]

            for user in (self.ledger_owner, self.other_owner, self.portal, self.reader):
                with self.subTest(model=record._name, user=user.login), mute_logger('odoo.addons.base.models.ir_access'):
                    target = record.with_user(user)
                    self.assertFalse(target.env.su)
                    if user == self.reader:
                        self.assertEqual(target.read([key_field])[0][key_field], key)
                    else:
                        with self.assertRaises(AccessError):
                            target.read([key_field])
                    new_key = str(uuid4())
                    with self.assertRaises(AccessError):
                        target.create({key_field: new_key, 'user_id': user.id})
                    with self.assertRaises(AccessError):
                        target.write({key_field: new_key})
                    with self.assertRaises(AccessError):
                        target.unlink()
            self.env.invalidate_all()
            self.assertEqual(record[key_field], key)


class _CustomValidationError(ValidationError):

    def __init__(self, message, detail):
        super().__init__(message)
        self.context = {'detail': detail}


@tagged('post_install', '-at_install')
class TestCrmOfflineRefusalWire(BaseCommon, HttpCase):
    _test_user_groups = ('sales_team.group_sale_salesman',)

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.lead = cls.env['crm.lead'].create({
            'name': 'Unchanged opportunity', 'user_id': cls._test_user.id, 'company_id': cls.company.id,
        })

    def _rpc(self, url, params=None):
        payload = self.build_rpc_payload(params)
        response = self.url_open(url, json=payload)
        self.assertEqual(response.status_code, 200)
        reply = response.json()
        self.assertEqual(reply['id'], payload['id'])
        self.env.invalidate_all()
        return reply

    def _request_params(self):
        login = self._test_user.login
        self.authenticate(login, login)
        ready = self._rpc('/crm/offline/ready', {'owner': f'{self.cr.dbname}:{self._test_user.id}'})['result']
        self.assertTrue(ready['ready'])
        return {
            'model': 'crm.lead', 'method': 'web_save', 'args': [self.lead.ids, {'name': 'Saved opportunity'}],
            'kwargs': {'specification': {}, 'context': {'allowed_company_ids': self.company.ids}},
            'offline': {
                'v': ready['v'], 'ready': ready['registry_hash'], 'owner': f'{self.cr.dbname}:{self._test_user.id}',
                'op': str(uuid4()), 'journal': str(uuid4()), 'seq': 1, 'settled': 0, 'time': 1234,
                'resend': False, 'intake': 'online', 'trace': {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]},
            },
        }

    def _row(self, params):
        return self.env['crm.offline.operation'].sudo().search([('key', '=', params['offline']['op'])])

    def _assert_refusal_context(self, data, *, key, code, replay, **markers):
        context = data['context']
        self.assertEqual(context, {
            **markers,
            'offline_refusal': {'key': key, 'code': code, 'replay': replay},
        })
        self.assertIs(context['offline_refusal']['replay'], replay)

    def test_definitive_journal_mismatch_does_not_block_independent_action(self):
        params = self._request_params()
        route = '/crm/offline/call_kw/crm.lead/web_save'
        journal = self.env['crm.offline.journal'].sudo()
        ledger = self.env['crm.offline.operation'].sudo()
        for conflict in ('journal_owner', 'recorded_position'):
            with self.subTest(conflict=conflict):
                submitted = dict(params['offline'], op=str(uuid4()), journal=str(uuid4()))
                if conflict == 'journal_owner':
                    journal.create({'journal': submitted['journal'], 'user_id': self.env.ref('base.user_root').id})
                else:
                    ledger.create({
                        'key': submitted['op'], 'journal': str(uuid4()), 'sequence': 3,
                        'user_id': self._test_user.id, 'outcome': 'applied',
                    })
                with patch.object(offline, '_policy_refusal', return_value=None):
                    with patch.object(offline._Operation, 'execute') as execute:
                        failure = self._rpc(route, dict(params, offline=submitted))['error']['data']
                    execute.assert_not_called()
                    self.assertEqual(failure['arguments'], ['mismatch'])
                    self._assert_refusal_context(failure, key=submitted['op'], code='mismatch', replay=False)
                    next_journal = params['offline']['journal'] if conflict == 'journal_owner' else submitted['journal']
                    next_entry = dict(submitted, op=str(uuid4()), journal=next_journal, seq=2, settled=1)
                    following = dict(params, offline=next_entry)
                    self.assertEqual(self._rpc(route, following)['result'], [{'id': self.lead.id}])
                self.assertEqual(self._row(following).outcome, 'applied')

    def test_durable_refusal_replays_safe_class_and_discriminator(self):
        base_params = self._request_params()
        secret = 'Private validation detail'
        blocked = UnlinkBlockedError('A record blocks this delete')
        blocked.context = {'archivable': True, 'private': secret}
        for exc, rejection_code, proof_code, reason, arguments in (
            (RedirectWarning(secret, 99, secret), 'RedirectWarning', 'RedirectWarning', 'business', []),
            (_CustomValidationError(secret, secret), f'ValidationError:{__name__}._CustomValidationError',
             'ValidationError', 'business', []),
            (OfflineOperationRefused('state'), 'OfflineOperationRefused:state', 'state', 'guard', ['state']),
            (blocked, f'ValidationError:{UnlinkBlockedError.__module__}.UnlinkBlockedError', 'ValidationError', 'business', []),
        ):
            with self.subTest(error=type(exc).__name__):
                params = dict(base_params, offline=dict(base_params['offline'], op=str(uuid4())))
                if exc is blocked:
                    params.update(method='web_unlink', args=[self.lead.ids], kwargs={'context': base_params['kwargs']['context']})
                route = f'/crm/offline/call_kw/crm.lead/{params["method"]}'
                with (
                    patch.object(offline, '_policy_refusal', return_value=None),
                    patch.object(offline._Operation, 'execute', side_effect=exc) as apply,
                    patch.object(offline._Operation, 'insert', autospec=True, side_effect=offline._Operation.insert) as insert,
                ):
                    first = self._rpc(route, params)
                apply.assert_called_once_with()
                operation, rejecting_cr, outcome, recorded_code = insert.call_args.args
                self.assertIsNot(rejecting_cr, operation.cr)
                self.assertEqual((outcome, recorded_code), ('rejected', rejection_code))
                self.assertFalse(self._row(params))
                # In HttpCase, rollback to the outer HTTP savepoint undoes the nested rejection commit.
                # Restore the row that a separate connection would preserve in production.
                self.env['crm.offline.operation'].sudo().create({
                    'key': operation.key, 'user_id': self._test_user.id, 'journal': operation.journal,
                    'sequence': operation.sequence, 'fingerprint': operation.fingerprint,
                    'outcome': outcome, 'rejection_code': recorded_code,
                })
                params['offline']['resend'] = True
                with patch.object(offline._Operation, 'execute') as apply, self.assertLogs(offline.__name__) as logs:
                    repeated = self._rpc(route, params)
                apply.assert_not_called()
                [record] = logs.records
                guard_refusal = isinstance(exc, OfflineOperationRefused)
                self.assertEqual(record.event, f'refused:{proof_code}' if guard_refusal else f'rejected:{proof_code}')
                self.assertIs(record.replay, True)
                self.assertEqual(record.rejection_class, 'OfflineOperationRefused' if guard_refusal else proof_code)
                self.assertNotIn(secret, repr(vars(record)))
                for reply, replay in ((first, False), (repeated, True)):
                    data = reply['error']['data']
                    self.assertEqual(data['name'], f'{type(exc).__module__}.{type(exc).__name__}')
                    native = exc is blocked and not replay
                    self.assertEqual(data['arguments'], [str(blocked)] if native else arguments)
                    self._assert_refusal_context(
                        data, key=params['offline']['op'], code=proof_code, replay=replay,
                        crm_offline_rejection=reason, **({'archivable': True} if native else {}),
                    )
                    self.assertFalse(data['debug'])
                    self.assertNotIn(secret, str(reply))
                    if exc is blocked and replay:
                        self.assertNotIn(str(blocked), str(reply))
                row = self._row(params)
                self.assertEqual((row.outcome, row.rejection_code, row.duplicate_count), ('rejected', rejection_code, 0))

    def test_applied_and_fresh_keys_across_policy_flip(self):
        route = '/crm/offline/call_kw/crm.lead/web_save'
        native_insert = offline._Operation.insert
        for code in ('unsafe', 'onchange'):
            with self.subTest(code=code):
                params = self._request_params()
                params['offline']['intake'] = 'offline'
                with (
                    patch.object(offline, '_unsafe_intent', return_value=False) as unsafe,
                    patch.object(offline, '_onchange_fields', return_value=[]) as onchange,
                ):
                    self.assertEqual(self._rpc(route, params)['result'], [{'id': self.lead.id}])
                    row = self._row(params)
                    original = params['offline']
                    params['offline'] = dict(original, resend=True)
                    unsafe.return_value = code == 'unsafe'
                    onchange.return_value = ['name'] if code == 'onchange' else []
                    with self.assertLogs(offline.__name__, level='INFO') as logs, patch.object(offline._Operation, 'execute') as execute:
                        retry = dict(params, kwargs=dict(params['kwargs'], specification=[], next_id='unused'))
                        with patch.object(offline, '_validate_intent', wraps=offline._validate_intent) as validate:
                            unsafe.reset_mock()
                            onchange.reset_mock()
                            receipt = self._rpc(route, retry)['result']
                            validate.assert_not_called()
                            unsafe.assert_not_called()
                            onchange.assert_not_called()
                        self.assertEqual(receipt, {'offline_applied': {
                            'key': original['op'], 'res_ids': {'crm.lead': self.lead.ids}, 'withheld': False,
                        }})
                        self.assertEqual((row.outcome, row.duplicate_count), ('applied', 1))
                        self.assertTrue(row.last_duplicate_date)
                        rejected_key = str(uuid4())
                        params['offline'] = dict(original, op=rejected_key, seq=2)

                        def assert_not_emitted():
                            self.assertEqual([record.event for record in logs.records], ['duplicate'])

                        def insert(operation, cursor, outcome, rejection_code=None, **kwargs):
                            assert_not_emitted()
                            self.assertIsNot(cursor, operation.cr)
                            self.assertEqual((outcome, rejection_code), ('rejected', f'OfflineOperationRefused:{code}'))
                            cursor.postcommit.add(assert_not_emitted)
                            return native_insert(operation, cursor, outcome, rejection_code, **kwargs)

                        with (
                            patch.object(offline._Operation, 'insert', autospec=True, side_effect=insert) as reserve,
                            patch.object(offline, '_validate_intent', wraps=offline._validate_intent) as validate,
                        ):
                            terminal = self._rpc(route, params)
                        reserve.assert_called_once()
                        validate.assert_called_once()
                        self.assertFalse(self._row(params))
                        operation, _cursor, outcome, rejection_code = reserve.call_args.args
                        rejected = self.env['crm.offline.operation'].sudo().create({
                            'key': operation.key, 'user_id': self._test_user.id, 'journal': operation.journal,
                            'sequence': operation.sequence, 'fingerprint': operation.fingerprint,
                            'outcome': outcome, 'rejection_code': rejection_code,
                        })
                        unsafe.return_value = False
                        onchange.return_value = []
                        params['offline']['resend'] = True
                        repeated = self._rpc(route, params)
                        self.assertEqual(self._row(params), rejected)
                        self.assertEqual(rejected.duplicate_count, 0)
                        execute.assert_not_called()
                    for reply, replay in ((terminal, False), (repeated, True)):
                        self.assertNotIn('result', reply)
                        data = reply['error']['data']
                        self.assertEqual(data['name'], f'{offline.__name__}.OfflineOperationRefused')
                        self.assertEqual(data['arguments'], [code])
                        self._assert_refusal_context(data, key=rejected_key, code=code, replay=replay, crm_offline_rejection='guard')
                    self.assertEqual([record.event for record in logs.records], [
                        'duplicate', f'refused:{code}', f'refused:{code}',
                    ])
                    self.assertEqual(row.duplicate_count, 1)

    def test_failed_ineligible_settlement_only_logs_rollback(self):
        params = self._request_params()
        route = '/crm/offline/call_kw/crm.lead/web_save'
        native_insert = offline._Operation.insert
        failure = RuntimeError('Independent precommit failed')

        def fail_precommit():
            raise failure

        def insert(operation, cursor, outcome, rejection_code=None, **kwargs):
            self.assertIsNot(cursor, operation.cr)
            self.assertEqual(outcome, 'rejected')
            row_id = native_insert(operation, cursor, outcome, rejection_code, **kwargs)
            cursor.precommit.add(fail_precommit)
            return row_id

        with patch.object(offline, '_policy_refusal', return_value='unsafe'):
            with (patch.object(offline._Operation, 'insert', autospec=True, side_effect=insert),
                  self.assertLogs(offline.__name__) as aborted):
                data = self._rpc(route, params)['error']['data']
            self.assertEqual(data['context'], {})
            self.assertEqual([record.event for record in aborted.records], ['rolled_back'])
            self.assertFalse(self._row(params))
            self.assertFalse(self.env['crm.offline.journal'].sudo().search([('journal', '=', params['offline']['journal'])]))
            params['offline']['resend'] = True
            with self.assertLogs(offline.__name__) as committed:
                data = self._rpc(route, params)['error']['data']
            self._assert_refusal_context(data, key=params['offline']['op'], code='unsafe', replay=False,
                                         crm_offline_rejection='guard')
            self.assertEqual([record.event for record in committed.records], ['refused:unsafe'])

    def test_lost_create_reply_enables_dependent_move_until_read_access_is_revoked(self):
        params = self._request_params()
        route = '/crm/offline/call_kw/crm.lead/web_save'
        name = 'Created before policy changed'
        params['args'] = [[], {'name': name}]
        envelope = params['offline']
        stage = self.env['crm.stage'].sudo().create({'name': 'Stage after lost response', 'sequence': 99})
        with patch.object(offline, '_unsafe_intent', return_value=False) as unsafe:
            [created] = self._rpc(route, params)['result']
            row = self._row(params)
            self.assertEqual(row.res_ids, {'crm.lead': [created['id']]})
            unsafe.side_effect = lambda operation: operation.method == 'web_save' and not operation.args[0]
            retry = dict(params, offline=dict(envelope, resend=True))
            wrong_intent = dict(retry, args=[[], {'name': 'Different opportunity'}])
            with patch.object(offline, '_readable_ids', wraps=offline._readable_ids) as readable_ids:
                error = self._rpc(route, wrong_intent)['error']['data']
                self.assertEqual(error['arguments'], ['mismatch'])
                self._assert_refusal_context(error, key=envelope['op'], code='mismatch', replay=False)
                readable_ids.assert_not_called()
            with patch.object(offline._Operation, 'execute') as execute:
                receipt = self._rpc(route, retry)['result']['offline_applied']
                self.assertEqual(receipt, {'key': envelope['op'], 'res_ids': {'crm.lead': [created['id']]}, 'withheld': False})
                execute.assert_not_called()
            move = dict(params, args=[receipt['res_ids']['crm.lead'], {'stage_id': stage.id}],
                        offline=dict(envelope, op=str(uuid4()), seq=2, settled=1))
            self.assertEqual(self._rpc(route, move)['result'], [{'id': created['id']}])
            self.assertEqual(self.env['crm.lead'].browse(created['id']).stage_id, stage)
            self.assertEqual(self._row(move).outcome, 'applied')

            self.env['ir.access'].sudo().create({
                'name': 'Hide the created lead', 'model_id': self.env['ir.model']._get_id('crm.lead'),
                'operation': 'r', 'domain': repr([('id', '!=', created['id'])]),
            })
            with patch.object(offline._Operation, 'execute') as execute:
                receipt = self._rpc(route, retry)['result']['offline_applied']
                self.assertEqual(receipt, {'key': envelope['op'], 'res_ids': {'crm.lead': []}, 'withheld': True})
                execute.assert_not_called()
            self.assertEqual((row.outcome, row.rejection_code, row.duplicate_count), ('applied', False, 2))
            self.assertTrue(row.last_duplicate_date)
            later = {
                **params, 'method': 'action_archive', 'args': [self.lead.ids],
                'kwargs': {'context': params['kwargs']['context']},
                'offline': dict(envelope, op=str(uuid4()), seq=3, settled=2),
            }
            self.assertIn('result', self._rpc('/crm/offline/call_kw/crm.lead/action_archive', later))
        self.assertFalse(self.lead.active)
        self.assertEqual(self._row(later).outcome, 'applied')
        self.assertTrue(row.confirmed_date)
        self.assertEqual(self.env['crm.lead'].sudo().search([('name', '=', name)]).ids, [created['id']])

    def test_completed_activity_replay_does_not_log_a_second_rejection_commit(self):
        params = self._request_params()
        activity = self.env['mail.activity'].create({
            'res_model_id': self.env['ir.model']._get_id('crm.lead'), 'res_id': self.lead.id,
            'activity_type_id': self.env.ref('mail.mail_activity_data_todo').id, 'user_id': self._test_user.id,
        })
        activity.action_archive()
        self.assertTrue(activity.date_done)
        params.update(model='mail.activity', method='action_feedback', args=[activity.ids])
        params['kwargs'].pop('specification')
        route = '/crm/offline/call_kw/mail.activity/action_feedback'
        with patch.object(offline, '_policy_refusal', return_value=None), self.assertLogs(offline.__name__, level='INFO') as logs:
            self.assertIs(self._rpc(route, params)['result'], False)
            row = self._row(params)
            self.assertEqual((row.outcome, row.rejection_code), ('rejected', '_ActivityAlreadyDone'))
            params['offline']['resend'] = True
            with patch.object(offline._Operation, 'execute') as execute:
                self.assertIs(self._rpc(route, params)['result'], False)
            execute.assert_not_called()
        self.assertEqual(self._row(params), row)
        self.assertEqual(row.duplicate_count, 0)
        self.assertEqual([record.event for record in logs.records], [
            'rejected:_ActivityAlreadyDone', 'refused:state',
        ])
        self.assertIs(logs.records[1].replay, True)
        self.assertEqual(logs.records[1].rejection_class, '_ActivityAlreadyDone')

    def test_reverted_business_failure_does_not_block_the_next_entry(self):
        base_params = self._request_params()
        route = '/crm/offline/call_kw/crm.lead/web_save'
        native_execute = offline._Operation.execute
        native_insert = offline._Operation.insert
        next_lead = self.env['crm.lead'].create({
            'name': 'Independent opportunity', 'user_id': self._test_user.id, 'company_id': self.company.id,
        })
        private_detail = 'Private business data'

        for failure_point in ('method', 'precommit'):
            with self.subTest(failure_point=failure_point), patch.object(offline, '_policy_refusal', return_value=None):
                envelope = dict(base_params['offline'], op=str(uuid4()), journal=str(uuid4()))
                params = dict(base_params, offline=envelope)
                committed = []
                failures = []

                def fail():
                    failures.append(failure_point)
                    raise RuntimeError(private_detail)

                def fail_after_write(operation):
                    result = native_execute(operation)
                    if failure_point == 'method':
                        operation.cr.flush()
                        fail()
                    operation.cr.precommit.add(fail)
                    return result

                def observe_rollback(operation, cursor, outcome, code=None, **kwargs):
                    if outcome == 'rejected':
                        self.assertIsNot(cursor, operation.cr)
                        self.assertEqual(operation.env['crm.lead'].browse(self.lead.id).name, 'Unchanged opportunity')
                    row_id = native_insert(operation, cursor, outcome, code, **kwargs)
                    if outcome == 'rejected':
                        row = operation.existing(cursor)
                        cursor.postcommit.add(lambda: committed.append(row))
                    return row_id

                with (
                    patch.object(offline._Operation, 'execute', autospec=True, side_effect=fail_after_write) as execute,
                    patch.object(offline._Operation, 'insert', autospec=True, side_effect=observe_rollback),
                    self.assertLogs(offline.__name__) as logs,
                ):
                    first = self._rpc(route, params)
                    self.assertFalse(self._row(params))
                    self.assertEqual(len(committed), 1)
                    [row] = committed
                    self.assertEqual((row['outcome'], row['rejection_code']), ('rejected', 'OfflineOperationRefused:invalid'))
                    # The outer HTTP test savepoint undoes the nested commit.
                    # Restore its observed row so the resend sees the production disposition.
                    rejected = self.env['crm.offline.operation'].sudo().create({
                        'key': envelope['op'], 'user_id': row['user_id'], 'journal': row['journal'],
                        'sequence': row['sequence'], 'fingerprint': row['fingerprint'],
                        'outcome': row['outcome'], 'rejection_code': row['rejection_code'],
                    })
                    repeated = self._rpc(route, dict(params, offline=dict(envelope, resend=True)))
                execute.assert_called_once()
                self.assertEqual(failures, [failure_point])
                self.assertEqual([record.event for record in logs.records], ['rejected:OfflineOperationRefused', 'refused:invalid'])
                for reply, replay in ((first, False), (repeated, True)):
                    data = reply['error']['data']
                    self.assertEqual((data['name'], data['arguments'], data['debug']),
                                     (f'{offline.__name__}.OfflineOperationRefused', ['invalid'], ''))
                    self._assert_refusal_context(data, key=envelope['op'], code='invalid', replay=replay,
                                                 crm_offline_rejection='guard')
                    self.assertNotIn(private_detail, str(reply))
                self.assertEqual(self._row(params), rejected)
                self.assertEqual(rejected.duplicate_count, 0)
                next_name = f'Saved after {failure_point} failure'
                next_entry = dict(params, args=[next_lead.ids, {'name': next_name}],
                                  offline=dict(envelope, op=str(uuid4()), seq=2, settled=1, intake='offline'))
                self.assertEqual(self._rpc(route, next_entry)['result'], [{'id': next_lead.id}])
                self.assertEqual(self._row(next_entry).outcome, 'applied')
                self.assertTrue(rejected.confirmed_date)
                self.assertEqual(self.lead.name, 'Unchanged opportunity')
                self.assertEqual(next_lead.name, next_name)

    def test_failure_after_business_savepoint_leaves_same_key_unsettled(self):
        params = self._request_params()
        route = '/crm/offline/call_kw/crm.lead/web_save'
        with patch.object(offline, '_policy_refusal', return_value=None):
            with patch.object(offline._Operation, 'save_result', side_effect=RuntimeError('Cannot persist result')):
                data = self._rpc(route, params)['error']['data']
            self.assertEqual((data['name'], data['context'], data['debug']), ('builtins.RuntimeError', {}, ''))
            self.assertFalse(self._row(params))
            self.assertEqual(self.lead.name, 'Unchanged opportunity')
            params['offline']['resend'] = True
            self.assertEqual(self._rpc(route, params)['result'], [{'id': self.lead.id}])
        self.assertEqual(self._row(params).outcome, 'applied')
        self.assertEqual(self.lead.name, 'Saved opportunity')

    def test_native_retry_does_not_record_a_rejection(self):
        params = self._request_params()
        native_execute = offline._Operation.execute
        failure = ConcurrencyError('Retry the same transaction')
        observed = []

        def execute(operation):
            lead = operation.env['crm.lead'].browse(self.lead.id)
            observed.append(lead.name)
            if len(observed) == 1:
                lead.name = 'Rolled-back write'
                raise failure
            return native_execute(operation)

        with (
            patch.object(offline, '_policy_refusal', return_value=None),
            patch.object(offline._Operation, 'execute', execute),
            self.assertLogs(offline.__name__, level='INFO') as logs,
        ):
            reply = self._rpc('/crm/offline/call_kw/crm.lead/web_save', params)
        self.assertEqual(reply['result'], [{'id': self.lead.id}])
        self.assertEqual(observed, ['Unchanged opportunity'] * 2)
        self.assertEqual([record.event for record in logs.records], ['rolled_back', 'applied'])
        row = self._row(params)
        self.assertEqual((row.outcome, row.rejection_code, row.duplicate_count), ('applied', False, 0))
        self.assertEqual(self.lead.name, 'Saved opportunity')
