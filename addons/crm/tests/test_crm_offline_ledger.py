# Part of Odoo. See LICENSE file for full copyright and licensing details.

from datetime import UTC, datetime, timedelta
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from psycopg2.errors import UniqueViolation

from odoo import Command
from odoo.exceptions import AccessError
from odoo.tests.common import new_test_user, tagged
from odoo.tools import SQL, mute_logger

from odoo.addons.base.models.ir_autovacuum import is_autovacuum
from odoo.addons.base.tests.common import BaseCommon
from odoo.addons.crm.controllers.offline import (
    CrmOfflineDataSet,
    OfflineOperationRefused,
    OfflineOwnerMismatch,
)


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

    def _envelope(self, journal, sequence, *, settled=0, resend=False):
        with self.debug_mode():
            readiness = CrmOfflineDataSet().offline_ready()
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

    def test_registered_columns_and_indexes(self):
        audit_columns = {'id', 'create_uid', 'create_date', 'write_uid', 'write_date'}
        operation_columns = {
            'key', 'user_id', 'journal', 'sequence', 'fingerprint', 'route_kind', 'model_name', 'method',
            'outcome', 'rejection_code', 'res_ids', 'applied_on_resend', 'client_time', 'duplicate_count',
            'last_duplicate_date', 'confirmed_date',
        }
        for model, table, fields in (
            (self.operation, 'crm_offline_operation', operation_columns),
            (self.journal, 'crm_offline_journal', {'journal', 'user_id', 'settled_through'}),
        ):
            with self.subTest(model=model._name):
                self.assertEqual(model._table, table)
                expected = fields | audit_columns
                self.assertLessEqual(expected, model._fields.keys())
                columns = dict(self.env.execute_query(SQL('''
                    SELECT column_name, is_nullable FROM information_schema.columns
                    WHERE table_schema = current_schema() AND table_name = %s
                ''', table)))
                self.assertLessEqual(expected, columns.keys())
                self.assertEqual(columns['user_id'], 'NO')
                owner_field = model._fields['user_id']
                self.assertEqual((owner_field.comodel_name, owner_field.required, owner_field.ondelete),
                                 ('res.users', True, 'cascade'))

        indexes = self.env.execute_query(SQL('''
            SELECT c.relname, pg_get_indexdef(i.indexrelid), obj_description(i.indexrelid, 'pg_class'), i.indisvalid
            FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE i.indrelid = to_regclass(%s)
        ''', self.operation._table))
        table = self.operation._table
        expected_indexes = (
            ('pkey', 'id', True), ('key_unique', 'key', True),
            ('owner_sequence_idx', 'user_id, journal, sequence', False),
            ('confirmed_date_idx', 'confirmed_date', False),
            ('create_date_idx', 'create_date', False),
        )
        self.assertEqual(set(indexes), {
            (f'{table}_{name}', (f'CREATE {"UNIQUE " if unique else ""}INDEX {table}_{name} '
                                f'ON public.{table} USING btree ({expression})'),
             None if unique else f'INDEX ({expression})', True)
            for name, expression, unique in expected_indexes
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

    def test_fence_confirms_only_owner_journal_and_sequence(self):
        journal_id = str(uuid4())
        applied, noop, rejected = (self._envelope(journal_id, seq) for seq in (1, 2, 3))
        create_args = [[], {'name': 'Created once at the fence'}]
        [created] = self._attempt(applied, 'web_save', create_args, specification={})
        self._attempt(noop, 'action_unarchive', [self.lead.ids])
        with self.registry_test_mode(), TestCase.assertRaisesRegex(self, OfflineOperationRefused, '^state$'):
            self._attempt(rejected, 'action_set_won_rainbowman', [self.lead.ids], button=True)

        records = [self._operation_for(entry) for entry in (applied, noop, rejected)]
        self.assertEqual([row.outcome for row in records], ['applied', 'noop', 'rejected'])
        self.assertEqual(records[2].rejection_code, 'state')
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

    def test_purged_key_is_stale_without_reapplying(self):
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
