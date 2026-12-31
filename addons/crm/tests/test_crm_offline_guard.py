# Part of Odoo. See LICENSE file for full copyright and licensing details.

import json
from contextlib import contextmanager, nullcontext
from copy import deepcopy
from datetime import datetime
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from odoo import Command
from odoo.exceptions import AccessError, MissingError, UserError, ValidationError
from odoo.http import request
from odoo.tests import HttpCase, tagged
from odoo.tests.common import new_test_user
from odoo.tools import SQL, mute_logger

from odoo.addons.base.tests.common import BaseCommon
from odoo.addons.crm.controllers import offline
from odoo.addons.web.controllers import dataset
from odoo.addons.web.models.models import UnlinkBlockedError

_GUARD = offline.__name__
_CONTEXT = {
    'mail_notify_force_send': False,
    'mail_create_nolog': True,
    'mail_create_nosubscribe': True,
}


def _requires_paths(*paths):
    def decorate(test):
        test._required_paths = frozenset(paths)
        return test
    return decorate


class OfflineEligibilityAssertions:
    def _untraced_refusal(self, ready, path, envelope, dispatch, effects):
        if path not in ready['unsafe_paths']:
            return None
        untrusted_method = offline._untrusted_method
        installed = set(self.env['ir.module.module'].sudo().search([('state', '=', 'installed')]).mapped('name'))
        untraced = installed - offline._allowed_modules()
        owners = set()

        def observe_method(cls, name, allowed):
            unsafe = untrusted_method(cls, name, allowed)
            if unsafe:
                owners.update(base.__dict__.get('_module') for base in cls.__mro__
                              if name in base.__dict__ and not getattr(base, '_is_registry_class', False)
                              and name not in offline._SMS_NOTIFICATION_HOOKS.get(base.__module__, ()))
            return unsafe

        with patch.object(offline, '_untrusted_method', observe_method):
            response = self._assert_unsafe_dispatch(envelope, dispatch, effects)
        self.assertTrue(owners & untraced, f'{path} is unsafe without an installed untraced hook')
        return response

    def _assert_unsafe_dispatch(self, envelope, dispatch, effects):
        insert = offline._Operation.insert
        rows = []

        def observe_insert(operation, cursor, outcome, code=None, **kwargs):
            self.assertIsNot(cursor, operation.cr)
            self.assertEqual(operation.key, envelope['op'])
            row_id = insert(operation, cursor, outcome, code, **kwargs)
            # The outer HTTP savepoint rolls back the separate TestCursor's writes.
            cursor.precommit.add(lambda: rows.append(operation.existing(cursor)))
            return row_id

        # Flush tracking from fixture writes before taking the snapshot.
        self.env.cr.flush()
        before = effects()
        with patch.object(offline._Operation, 'insert', observe_insert):
            response = dispatch()
        self._error(response, f'{_GUARD}.OfflineOperationRefused', 'unsafe')
        self.assertEqual(response['error']['data']['context'], {
            'crm_offline_rejection': 'guard',
            'offline_refusal': {'key': envelope['op'], 'code': 'unsafe', 'replay': False},
        })
        self.assertEqual(len(rows), 1)
        [row] = rows
        self.assertEqual((row['outcome'], row['rejection_code']), ('rejected', 'OfflineOperationRefused:unsafe'))
        self.assertEqual((row['user_id'], row['journal'], row['sequence']),
                         (int(envelope['owner'].rsplit(':', 1)[1]), envelope['journal'], envelope['seq']))
        self.assertEqual(effects(), before)
        return response

    def _lead_effects(self, leads):
        return leads.sudo().exists().read([
            'name', 'active', 'stage_id', 'date_last_stage_update', 'date_open', 'date_closed', 'lost_reason_id',
            'probability', 'automated_probability', 'user_id', 'priority', 'expected_revenue', 'tag_ids', 'message_ids',
            'company_id', 'email_from', 'phone', 'type',
        ], load=None)

    def _activity_effects(self, activity, leads):
        fields = ['active', 'date_done', 'feedback', 'res_id', 'summary']
        return activity.sudo().exists().read(fields, load=None), self._lead_effects(leads)


@tagged('post_install', '-at_install')
class TestCrmOfflineGuard(OfflineEligibilityAssertions, BaseCommon, HttpCase):
    _test_user_groups = ('sales_team.group_sale_salesman',)

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.other_company = cls.env['res.company'].create({'name': 'Second Sales Company'})
        cls._test_user.company_ids += cls.other_company
        cls.other_user = new_test_user(
            cls.env, login='offline_other_rep', groups='sales_team.group_sale_manager',
            company_id=cls.company.id,
        )
        cls.team = cls.env['crm.team'].create({'name': 'Offline Sales', 'company_id': cls.company.id})
        cls.stage, cls.next_stage, cls.won_stage = cls.env['crm.stage'].create([
            {'name': 'Initial', 'sequence': 10, 'team_ids': [Command.link(cls.team.id)]},
            {'name': 'Qualified', 'sequence': 20, 'team_ids': [Command.link(cls.team.id)]},
            {'name': 'Won', 'sequence': 30, 'is_won': True, 'team_ids': [Command.link(cls.team.id)]},
        ])
        cls.lead, cls.twin = cls.env['crm.lead'].with_context(_CONTEXT).create([
            {
                'name': name, 'type': 'opportunity', 'stage_id': cls.stage.id,
                'team_id': cls.team.id, 'user_id': cls._test_user.id, 'company_id': cls.company.id,
            }
            for name in ('Offline Opportunity', 'Online Opportunity')
        ])
        cls.tags = cls.env['crm.tag'].create([{'name': name} for name in ('Old', 'New', 'Concurrent')])
        cls.reason = cls.env['crm.lost.reason'].create({'name': 'Plans changed'})
        cls.portal_user = new_test_user(cls.env, login='offline_portal', groups='base.group_portal')

    def setUp(self):
        super().setUp()
        self.journal = str(uuid4())
        self.sequence = 0
        self._sign_in(self._test_user)
        self.ready = self._ready_report()
        self.assertTrue(self.ready['ready'])
        self.registry_hash = self.ready['registry_hash']
        self.context = dict(_CONTEXT, allowed_company_ids=[self.company.id])
        test = getattr(self, self._testMethodName)
        blocked = set(self.ready['unsafe_paths']).intersection(getattr(test, '_required_paths', ()))
        self.assertFalse(blocked, f'Expected eligible paths: {blocked}')

    def _module_installed(self, name):
        return bool(self.env['ir.module.module'].sudo().search_count([('name', '=', name), ('state', '=', 'installed')]))

    def _sign_in(self, user):
        login = user.sudo().login
        self.authenticate(login, login)
        self.session_user = user

    def _ready_report(self):
        return self._result(self._rpc('/crm/offline/ready', {'owner': f'{self.env.cr.dbname}:{self.session_user.id}'}))

    def _rpc(self, url, params):
        payload = self.build_rpc_payload(params)
        response = self.url_open(url, json=payload)
        self.assertEqual(response.status_code, 200)
        reply = response.json()
        error_name = reply.get('error', {}).get('data', {}).get('name', '')
        self.assertEqual(reply['id'], None if error_name.startswith('odoo.http.session.') else payload['id'])
        self.env.invalidate_all()
        return reply

    def _result(self, response):
        self.assertNotIn('error', response, response.get('error'))
        return response['result']

    def _error(self, response, name, code=None):
        self.assertNotIn('result', response)
        error = response['error']['data']
        self.assertEqual(error['name'], name)
        if code is not None:
            self.assertEqual(error['arguments'], [code])
        return error

    def _envelope(self, **overrides):
        self.sequence += 1
        return {
            'v': 1, 'op': str(uuid4()), 'owner': f'{self.env.cr.dbname}:{self.session_user.id}',
            'journal': self.journal, 'seq': self.sequence, 'settled': 0, 'time': 0,
            'resend': False, 'intake': 'offline', 'ready': self.registry_hash,
            'trace': {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]},
            **overrides,
        }

    def _dataset(self, method, args, envelope=None, *, model='crm.lead', button=False, **kwargs):
        kind = 'call_button' if button else 'call_kw'
        prefix = '/web/dataset' if envelope is None else '/crm/offline'
        params = {'model': model, 'method': method, 'args': args, 'kwargs': {'context': self.context, **kwargs}}
        url = f'{prefix}/{kind}/{model}.{method}'
        if envelope is None:
            return self._unkeyed(url, params)
        params['offline'] = envelope
        return self._rpc(url, params)

    def _unkeyed(self, url, params):
        ledger = self.env['crm.offline.operation'].sudo()
        owner = [('user_id', '=', self.session_user.id)]
        count = ledger.search_count(owner)
        response = self._rpc(url, params)
        self.assertEqual(ledger.search_count(owner), count)
        return response

    def _save(self, envelope, values, *, lead=None, **kwargs):
        lead = self.lead if lead is None else lead
        return self._dataset('web_save', [lead.ids, values], envelope, **{'specification': {}, **kwargs})

    def _operation(self, envelope):
        return self.env['crm.offline.operation'].sudo().search([('key', '=', envelope['op'])])

    def _recorded_rejection(self, envelope, dispatch):
        insert = offline._Operation.insert
        recorded = []

        def observe_rejection(operation, cursor, outcome, code=None, **kwargs):
            row_id = insert(operation, cursor, outcome, code, **kwargs)
            if outcome == 'rejected':
                self.assertIsNot(cursor, operation.cr)
                recorded.append(operation.existing(cursor))
            return row_id

        with patch.object(offline._Operation, 'insert', observe_rejection):
            reply = dispatch()
        [row] = recorded
        self.assertFalse(self._operation(envelope))
        # HttpCase rolls back the independent insert; the ORM Json setter turns {} into NULL.
        ledger = self.env['crm.offline.operation'].sudo().create({
            **{field: value for field, value in row.items() if field not in ('id', 'res_ids')}, 'key': envelope['op'],
        })
        self.env.cr.execute(SQL('UPDATE crm_offline_operation SET res_ids = %s::jsonb WHERE id = %s',
                                json.dumps(row['res_ids']) if row['res_ids'] is not None else None, ledger.id))
        return reply, row, ledger

    def _receipt(self, response, envelope, targets, *, withheld=False, outcome='applied'):
        self.assertEqual(self._result(response), {
            'offline_applied': {'key': envelope['op'], 'res_ids': targets, 'withheld': withheld},
        })
        entry = self._operation(envelope)
        self.assertEqual(len(entry), 1)
        self.assertEqual(entry.outcome, outcome)
        self.assertEqual(entry.user_id.id, self.session_user.id)
        self.assertEqual(entry.create_uid.id, self.session_user.id)
        self.assertEqual(entry.duplicate_count, 1)
        self.assertTrue(entry.last_duplicate_date)
        return entry

    @mute_logger('odoo.http')
    def test_envelope_limits_and_fail_closed_registry(self):
        original = self.lead.name
        missing = self._envelope()
        del missing['trace']
        test_cases = [
            ('missing field', missing, 'OfflineOperationRefused', 'invalid'),
            *[(field, self._envelope(**{field: value}), 'OfflineOperationRefused', 'invalid') for field, value in (
                ('v', True), ('op', uuid4().hex), ('journal', str(uuid4()).upper()), ('journal', ''), ('owner', 'x' * 129),
                ('seq', 0), ('seq', 2147483648), ('seq', True), ('settled', -1), ('settled', 2147483647),
                ('time', -1), ('time', 253402300800000), ('time', 0.5), ('resend', 0), ('intake', 'pending'),
                ('ready', 'x' * 129), ('expect', {'partner_id': True}), ('expect', {'phone': 'x' * 255}),
                ('trace', {'trace_id': '0' * 32, 'span_id': 'a' * 16}),
                ('trace', {'trace_id': 'a' * 32, 'span_id': 'a' * 15}),
            )],
            ('watermark equals sequence', self._envelope(seq=8, settled=8), 'OfflineOperationRefused', 'invalid'),
            ('new protocol', self._envelope(v=2), 'OfflineGuardUnavailable', 'changed'),
            ('new registry', self._envelope(ready='previous registry'), 'OfflineGuardUnavailable', 'changed'),
        ]
        for label, envelope, error, code in test_cases:
            with self.subTest(case=label):
                self._error(self._save(envelope, {'name': 'Not applied'}), f'{_GUARD}.{error}', code)
                self.assertFalse(self._operation(envelope))
                self.assertEqual(self.lead.name, original)
        envelope = self._envelope(seq=2147483647, settled=2147483646, time=253402300799999)
        with patch.object(offline, '_schema_ready', return_value=False):
            self._error(self._save(envelope, {'name': 'Not applied'}), f'{_GUARD}.OfflineGuardUnavailable', 'not_ready')
        self.assertFalse(self._operation(envelope))
        self.assertEqual(self.lead.name, original)

        previous = self._envelope(seq=envelope['settled'])
        self._result(self._save(previous, {'name': 'Before the maximum sequence'}))
        self.assertFalse(self._operation(previous).confirmed_date)
        expect_fields = ('phone', 'email_from', 'partner_email', 'partner_phone')
        base = dict(envelope, expect=dict.fromkeys(expect_fields, ''))

        def byte_length(value):
            return len(json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode('utf-8'))

        for bound in (4097, 4096):
            with self.subTest(bytes=bound):
                fours, singles = divmod(bound - byte_length(base), 4)
                padding = '\U0001f642' * fours + 'x' * singles
                candidate = dict(base, expect={
                    field: padding[i * 254:(i + 1) * 254] for i, field in enumerate(expect_fields)
                })
                self.assertEqual(byte_length(candidate), bound)
                response = self._save(candidate, {'name': 'Exactly at the limit'})
                if bound == 4097:
                    self._error(response, f'{_GUARD}.OfflineOperationRefused', 'invalid')
                    self.assertFalse(self._operation(candidate))
                    self.assertEqual(self.lead.name, 'Before the maximum sequence')
                else:
                    self._result(response)
                    self.assertEqual(self.lead.name, 'Exactly at the limit')
        operation = self._operation(envelope)
        self.assertEqual(operation.sequence, 2147483647)
        self.assertEqual(operation.client_time, datetime(9999, 12, 31, 23, 59, 59, 999000))
        fence = self.env['crm.offline.journal'].sudo().search([('journal', '=', self.journal)])
        self.assertEqual(fence.settled_through, 2147483646)
        self.assertTrue(self._operation(previous).confirmed_date)
        self.assertFalse(operation.confirmed_date)

    @mute_logger('odoo.http')
    def test_authentication_and_owner_before_business_call(self):
        original = self.lead.name
        envelope = self._envelope()
        with self.assertNoLogs(_GUARD, level='INFO'):
            self.authenticate(None, None)
            self._error(self._save(envelope, {'name': 'Not applied'}), 'odoo.http.session.SessionExpiredException')
            self._sign_in(self._test_user)
            with patch.object(type(self.env['ir.http']), '_must_check_identity', return_value={'check_identity': True}):
                self._error(self._save(envelope, {'name': 'Not applied'}), 'odoo.http.session.CheckIdentityException')
        for owner in (f'{self.env.cr.dbname}:{self.other_user.id}', f'other_db:{self.session_user.id}'):
            with self.subTest(owner=owner):
                self._error(self._save(dict(envelope, owner=owner), {'name': 'Not applied'}), f'{_GUARD}.OfflineOwnerMismatch')
        self._sign_in(self.portal_user)
        portal_envelope = self._envelope()
        self._error(self._save(portal_envelope, {'name': 'Not applied'}), f'{_GUARD}.OfflineOwnerMismatch')
        self.assertFalse(self._operation(envelope) | self._operation(portal_envelope))
        self.assertEqual(self.lead.sudo().name, original)

    @mute_logger('odoo.http')
    def test_supported_intent_boundary(self):
        original = self.lead.name
        cases = (
            ('web_save', [self.lead.ids, {'description': 'Not a supported edit'}], {'specification': {}}),
            ('web_save', [self.lead.ids, {'tag_ids': [Command.set(self.tags.ids)]}], {'specification': {}}),
            ('web_save_multi', [(self.lead | self.twin).ids, [{'stage_id': self.next_stage.id}]], {'specification': {}}),
            ('web_save', [self.lead.ids, {'name': original}], {'specification': {}, 'button': True}),
            ('web_save', [self.partner.ids, {'name': self.partner.name}], {'specification': {}, 'model': 'res.partner'}),
            ('web_read', [self.lead.ids, {}], {}),
        )
        for method, args, kwargs in cases:
            with self.subTest(method=method, options=kwargs):
                envelope = self._envelope()
                error = self._error(self._dataset(method, args, envelope, **kwargs),
                                    f'{_GUARD}.OfflineOperationRefused', 'unsupported')
                self.assertEqual(error['context']['offline_refusal'], {
                    'key': envelope['op'], 'code': 'unsupported', 'replay': False,
                })
        envelope = self._envelope()
        error = self._error(self._note(envelope, subtype='mail.mt_comment'), f'{_GUARD}.OfflineOperationRefused', 'unsupported')
        self.assertEqual(error['context']['offline_refusal'], {
            'key': envelope['op'], 'code': 'unsupported', 'replay': False,
        })
        self.assertEqual(self.lead.name, original)
        self.assertFalse(self.lead.tag_ids)
        self.assertEqual(self.lead.stage_id, self.stage)

    @mute_logger('odoo.http')
    def test_guard_refuses_unsupported_create_defaults(self):
        values = {'name': 'Guarded default check'}
        leads = self.env['crm.lead']
        for defaults in ({'default_description': 'Not an allowed default'}, {'default_user_id': []},
                         {'default_tag_ids': 'Not a command list'}):
            with self.subTest(defaults=defaults), patch.object(dataset, 'call_kw') as parent:
                envelope = self._envelope(intake='online')
                context = dict(self.context, default_type='opportunity', default_team_id=self.team.id, **defaults)
                error = self._error(self._save(envelope, values, lead=leads, context=context),
                                    f'{_GUARD}.OfflineOperationRefused', 'unsupported')
                self.assertEqual(error['context']['offline_refusal']['key'], envelope['op'])
                parent.assert_not_called()
        self.assertFalse(leads.sudo().search_count([('name', '=', values['name'])]))

    def test_guard_checks_effective_create_default_hooks(self):
        context = dict(self.context, default_user_id=self.other_user.id, default_phone='12345')
        env = self.env(user=self.session_user.id, context=context)
        operation = SimpleNamespace(env=env, args=[[], {'name': 'Guarded default check'}], method='web_save', intake='offline')
        hooks = set(offline._save_intent_hooks(operation))
        self.assertIn(('crm.lead', '_inverse_phone'), hooks)
        self.assertIn(('crm.lead', 'message_notify'), hooks)
        with (patch.object(offline, '_onchange_fields', return_value=['user_id']),
              patch.object(offline, '_unsafe_intent', return_value=False)):
            self.assertEqual(offline._policy_refusal(operation), 'onchange')
            operation.args = [self.lead.ids, operation.args[1]]
            self.assertIsNone(offline._policy_refusal(operation))
        operation.args = [[], dict(operation.args[1], user_id=self.session_user.id)]
        self.assertNotIn(('crm.lead', 'message_notify'), set(offline._save_intent_hooks(operation)))

    @mute_logger('odoo.http')
    def test_create_refuses_untraced_default_provider(self):
        leads = self.env['crm.lead']
        create_path = 'crm.lead.web_save:create'
        ready = self._ready_report()
        envelope = self._envelope()
        values = {'name': 'Opportunity with untraced defaults'}
        if self._untraced_create_refusal(ready, envelope, values):
            return
        self.assertNotIn(create_path, ready['unsafe_paths'])
        calls = []

        def external_defaults(records, fields):
            calls.append(fields)
            return {}

        external_defaults.__module__ = 'odoo.addons.external_sales.models.crm_lead'
        with patch.object(type(leads), 'default_get', external_defaults):
            self.assertIn(create_path, self._ready_report()['unsafe_paths'])
            self._error(self._save(envelope, values, lead=leads), f'{_GUARD}.OfflineOperationRefused', 'unsafe')
        self.assertFalse(calls)
        self.assertFalse(leads.sudo().search_count([('name', '=', values['name'])]))

    @mute_logger('odoo.http')
    def test_create_refuses_unproved_relational_default(self):
        leads = self.env['crm.lead']
        create_path = 'crm.lead.web_save:create'
        ready = self._ready_report()
        envelope = self._envelope()
        values = {'name': 'Opportunity with a tag-creation default'}
        if self._untraced_create_refusal(ready, envelope, values):
            return
        self.assertNotIn(create_path, ready['unsafe_paths'])
        tag_name = 'Configured opportunity tag'
        self.env['ir.default'].sudo().set('crm.lead', 'tag_ids', [Command.create({'name': tag_name})])
        self.assertIn(create_path, self._ready_report()['unsafe_paths'])
        self._error(self._save(envelope, values, lead=leads), f'{_GUARD}.OfflineOperationRefused', 'unsafe')
        self.assertFalse(leads.sudo().search_count([('name', '=', values['name'])]))
        self.assertFalse(self.env['crm.tag'].sudo().search_count([('name', '=', tag_name)]))

    def test_create_keeps_native_and_column_defaults(self):
        self.env['ir.default'].sudo().set('crm.lead', 'priority', '2', user_id=self.session_user.id)
        tag = self.tags[0]
        context = dict(self.context, default_type='opportunity', default_team_id=self.team.id,
                       default_stage_id=self.next_stage.id, default_tag_ids=[Command.link(tag.id)])
        leads = self.env['crm.lead']
        envelope = self._envelope()
        values = {'name': 'Opportunity with native defaults'}
        if self._untraced_create_refusal(self._ready_report(), envelope, values, context=context):
            return
        [result] = self._result(self._save(envelope, values, lead=leads, context=context))
        created = leads.browse(result['id'])
        self.assertEqual(created.type, 'opportunity')
        self.assertEqual(created.team_id, self.team)
        self.assertEqual(created.stage_id, self.next_stage)
        self.assertEqual(created.tag_ids, tag)
        self.assertEqual(created.user_id, self.session_user)
        self.assertEqual(created.priority, '2')

    @mute_logger('odoo.http')
    def test_guard_refuses_malformed_save_and_move_values(self):
        leads = (self.lead | self.twin).ids
        before = self.lead.read(['name', 'stage_id', 'expected_revenue'])
        for method, args, context in (
            ('web_save', [self.lead.ids, {'name': []}], self.context),
            ('web_save', [self.lead.ids, {'expected_revenue': 'not a number'}], self.context),
            ('web_save', [self.lead.ids, {'user_id': [self.session_user.id]}], self.context),
            ('web_save', [self.lead.ids, {'phone': False}], dict(self.context, pending_attachment_ids={})),
            ('web_save', [leads, {'stage_id': {'id': self.next_stage.id}}], self.context),
            ('web_save_multi', [leads, [{'stage_id': True}, {'stage_id': self.stage.id}]], self.context),
        ):
            with self.subTest(method=method, args=args, context=context), patch.object(dataset, 'call_kw') as parent:
                envelope = self._envelope()
                response = self._dataset(method, args, envelope, specification={}, context=context)
                error = self._error(response, f'{_GUARD}.OfflineOperationRefused', 'unsupported')
                self.assertEqual(error['context']['offline_refusal']['key'], envelope['op'])
                parent.assert_not_called()
        self.assertEqual(self.lead.read(['name', 'stage_id', 'expected_revenue']), before)

    @mute_logger('odoo.http')
    def test_guard_refuses_malformed_note_inputs(self):
        before = self._messages(self.lead)
        for data, kwargs in (
            ({'attachment_ids': 17}, {}),
            ({'attachment_tokens': {}}, {}),
            ({'partner_ids': [True]}, {}),
            ({'partner_emails': [False]}, {}),
            ({'role_ids': 'not a list'}, {}),
            ({'partner_ids_mention_token': []}, {}),
            ({'email_add_signature': 1}, {}),
            ({}, {'canned_response_ids': None}),
        ):
            with self.subTest(data=data, kwargs=kwargs), patch.object(offline.CrmOfflineThreadController, '_apply_offline_note') as parent:
                envelope = self._envelope(intake='online')
                response = self._rpc('/crm/offline/message_post', {
                    'thread_model': 'crm.lead', 'thread_id': self.lead.id,
                    'post_data': {'subtype_xmlid': 'mail.mt_note', 'body': 'A note', **data},
                    'context': self.context, 'offline': envelope, **kwargs,
                })
                error = self._error(response, f'{_GUARD}.OfflineOperationRefused', 'unsupported')
                self.assertEqual(error['context']['offline_refusal']['key'], envelope['op'])
                parent.assert_not_called()
        self.assertEqual(self._messages(self.lead), before)

    def _seed_stage_scoring(self):
        first = self.env['crm.stage'].search([('team_ids', '=', False)], order='sequence, id', limit=1)
        self.env['crm.lead.scoring.frequency'].sudo().create([
            {'variable': 'stage_id', 'value': str(stage.id), 'team_id': self.team.id,
             'won_count': 10, 'lost_count': lost}
            for stage, lost in ((first, 10), (self.next_stage, 2))
        ])

    def _stage_onchange_values(self, lead, *, manual=False):
        fields_spec = {'probability': {}, 'automated_probability': {}}
        result = self._result(self._rpc('/web/dataset/call_kw/crm.lead/onchange', {
            'model': 'crm.lead', 'method': 'onchange',
            'args': [lead.ids, {'stage_id': self.next_stage.id}, ['stage_id'], fields_spec],
            'kwargs': {'context': self.context},
        }))
        expected = {'automated_probability'} if manual else fields_spec.keys()
        self.assertEqual(result['value'].keys(), expected)
        return {'stage_id': self.next_stage.id, **result['value']}

    def _untraced_create_refusal(self, ready, envelope, values, **options):
        leads = self.env['crm.lead']
        return self._untraced_refusal(
            ready, 'crm.lead.web_save:create', envelope,
            lambda: self._save(envelope, values, lead=leads, **options),
            lambda: leads.sudo().search([('name', '=', values['name'])]),
        )

    def test_guard_preserves_stage_onchange_values_and_receipt(self):
        self._seed_stage_scoring()
        for manual in (False, True):
            with self.subTest(manual=manual):
                leads = self.lead | self.twin
                leads.sudo().write({
                    'stage_id': self.stage.id, 'probability': 17, 'automated_probability': 17 if manual else 18,
                })
                envelope = self._envelope(intake='online')
                stale_scores = self._stage_onchange_values(self.lead, manual=not manual)
                leads.sudo().write({'probability': 21 if manual else 18})
                current_scores = self._stage_onchange_values(self.lead, manual=manual)
                self.assertNotEqual(stale_scores, current_scores)
                values = {'stage_id': self.next_stage.id}
                specification = {'stage_id': {}, 'probability': {}, 'automated_probability': {}}
                baseline = self._result(self._save(None, values, lead=self.twin, specification=specification))
                if self._untraced_refusal(self.ready, 'crm.lead.web_save:field:stage_id', envelope,
                                          lambda: self._save(envelope, values, specification=specification),
                                          lambda: self._lead_effects(self.lead)):
                    continue
                result = self._result(self._save(envelope, values, specification=specification))
                self.assertEqual(result, [dict(baseline[0], id=self.lead.id)])
                self.assertEqual(self.lead.probability, current_scores.get('probability', 21))
                self.assertEqual(self.lead.automated_probability, current_scores['automated_probability'])
                self._receipt(self._save(dict(envelope, resend=True), values), envelope, {'crm.lead': self.lead.ids})

    @mute_logger('odoo.http')
    def test_guard_refuses_unproven_stage_computes(self):
        self.lead.sudo().write({'probability': 17, 'automated_probability': 17})
        for intake in ('online', 'offline'):
            for field in ('probability', 'automated_probability'):
                with self.subTest(intake=intake, field=field):
                    envelope = self._envelope(intake=intake)
                    values = {'stage_id': self.next_stage.id, field: 17}
                    error = self._error(self._save(envelope, values), f'{_GUARD}.OfflineOperationRefused', 'unsupported')
                    self.assertEqual(error['context']['offline_refusal']['key'], envelope['op'])
                    self.assertEqual(self.lead.stage_id, self.stage)
                    self.assertEqual(self.lead.probability, 17)
                    self.assertEqual(self.lead.automated_probability, 17)

    @_requires_paths('crm.lead.web_save')
    @mute_logger('odoo.http')
    def test_immutable_refusal_keeps_precedence_after_registry_change(self):
        original = self.lead.name
        records = []
        insert = offline._Operation.insert

        def capture_rejection(operation, cursor, outcome, code=None, **kwargs):
            row_id = insert(operation, cursor, outcome, code, **kwargs)
            self.assertIsNot(cursor, operation.cr)
            records.append(operation.existing(cursor))
            return row_id

        for options, code in (({}, 'unsupported'), ({'specification': []}, 'unsupported'),
                              ({'specification': {}, 'context': []}, 'invalid')):
            with self.subTest(options=options):
                first = self._envelope()
                args = [self.lead.ids, {'name': 'Never applied'}]
                with patch.object(offline._Operation, 'insert', capture_rejection):
                    error = self._error(self._dataset('web_save', args, first, **options),
                                        f'{_GUARD}.OfflineOperationRefused', code)
                self.assertEqual(error['context']['offline_refusal'], {'key': first['op'], 'code': code, 'replay': False})
                [row] = records
                records.clear()
                self.assertEqual((row['outcome'], row['rejection_code']), ('rejected', f'OfflineOperationRefused:{code}'))
                repaired_output = dict(options, specification={})
                with (patch.object(offline._Operation, 'existing', return_value=row),
                      patch.object(offline, '_registry_hash', return_value='new-registry')):
                    self._error(self._dataset('web_save', args, first, **repaired_output),
                                f'{_GUARD}.OfflineGuardUnavailable', 'changed')
                    resend = dict(first, ready='new-registry', resend=True)
                    error = self._error(self._dataset('web_save', args, resend, **repaired_output),
                                        f'{_GUARD}.OfflineOperationRefused', code)
                self.assertEqual(error['context']['offline_refusal'], {'key': first['op'], 'code': code, 'replay': True})
                self.assertEqual(self.lead.name, original)

        applied = self._envelope()
        values = {'name': 'Applied before the reply was lost'}
        self._result(self._save(applied, values))
        later = self._envelope(settled=applied['seq'])
        later_name = 'Later change'
        self._result(self._save(later, {'name': later_name}))
        row = self._receipt(self._save(dict(applied, resend=True), values, specification=[]),
                            applied, {'crm.lead': self.lead.ids})
        self.assertTrue(row.confirmed_date)
        self.assertEqual(self.lead.name, later_name)
        row.unlink()

        refused = f'{_GUARD}.OfflineOperationRefused'
        self._error(self._save(applied, values), refused, 'stale')
        self.assertFalse(self._operation(applied))
        self.assertEqual(self.lead.name, later_name)

        for code, options in (('invalid', {'context': []}), ('unsupported', {'specification': []})):
            with self.subTest(code=code):
                attempt = self._envelope(seq=applied['seq'])
                error = self._error(self._save(attempt, values, **options), refused, code)
                self.assertEqual(error['context'], {
                    'crm_offline_rejection': 'guard',
                    'offline_refusal': {'key': attempt['op'], 'code': code, 'replay': False},
                })
                self.assertEqual(self.lead.name, later_name)

    def test_fingerprint_effect_inputs(self):
        path = ('call_kw', 'crm.lead', 'web_save')
        args = [self.lead.ids, {'name': 'Saved', 'priority': '2'}]
        context = {'allowed_company_ids': (self.company | self.other_company).ids, 'default_type': 'opportunity'}
        fingerprint = offline._fingerprint(path, args, {'context': context, 'specification': {'name': {}}})
        self.assertRegex(fingerprint, r'^[0-9a-f]{64}$')
        self.assertEqual(fingerprint, offline._fingerprint(
            path, [args[0], {'priority': '2', 'name': 'Saved'}],
            {'next_id': self.twin.id, 'specification': {}, 'context': dict(reversed(tuple(context.items())))},
        ))
        for changed in (
            dict(context, allowed_company_ids=context['allowed_company_ids'][::-1]),
            dict(context, pending_attachment_ids=[7]),
            dict(context, default_type='lead'),
        ):
            self.assertNotEqual(fingerprint, offline._fingerprint(path, args, {'context': changed}))
        for changed_path in (('call_button', *path[1:]), (path[0], 'res.partner', path[2])):
            self.assertNotEqual(fingerprint, offline._fingerprint(changed_path, args, {'context': context}))
        changes = (
            (('call_kw', 'crm.lead', 'web_save_multi'),
             [(self.lead | self.twin).ids, [{'stage_id': self.stage.id}, {'stage_id': self.next_stage.id}]], {},
             [(self.twin | self.lead).ids, [{'stage_id': self.next_stage.id}, {'stage_id': self.stage.id}]], {}),
            (('message_post', 'crm.lead', 'message_post'), [self.lead.id, {'body': 'A'}], {},
             [self.lead.id, {'body': 'B'}], {}),
            (('call_kw', 'mail.activity', 'action_feedback'), [[1]], {'feedback': 'A', 'attachment_ids': [3]},
             [[1]], {'feedback': 'B', 'attachment_ids': [3]}),
            (('call_kw', 'mail.activity', 'action_feedback'), [[1]], {'feedback': 'A', 'attachment_ids': [3]},
             [[1]], {'feedback': 'A', 'attachment_ids': [4]}),
        )
        for path, args, kwargs, changed_args, changed_kwargs in changes:
            with self.subTest(path=path):
                self.assertNotEqual(offline._fingerprint(path, args, kwargs), offline._fingerprint(path, changed_args, changed_kwargs))

    def _note(self, envelope=None, *, lead=None, body='Rep note', subtype='mail.mt_note'):
        lead = self.lead if lead is None else lead
        params = {
            'thread_model': 'crm.lead', 'thread_id': lead.id, 'context': self.context,
            'post_data': {'body': body, 'message_type': 'comment', 'subtype_xmlid': subtype},
        }
        if envelope is None:
            return self._unkeyed('/mail/message/post', params)
        params['offline'] = envelope
        return self._rpc('/crm/offline/message_post', params)

    def _lost(self, envelope, lead_ids, **kwargs):
        return self._rpc('/crm/offline/lost', {
            'lead_ids': lead_ids, 'lost_reason_id': self.reason.id,
            'lost_feedback': 'Budget moved', 'context': self.context, 'offline': envelope, **kwargs,
        })

    @mute_logger('odoo.http')
    def test_policy_is_checked_at_dispatch(self):
        frozen = self.lead.name
        envelope = self._envelope()
        lead_model = type(self.env['crm.lead'])
        methods = dict(lead_model._onchange_methods, name=[lead_model._compute_partner_name])
        with patch.object(lead_model, '_onchange_methods', methods):
            ready = self._ready_report()
            self.assertIn('name', ready['onchange_fields'])
            self._error(self._save(envelope, {'name': 'Not applied'}), f'{_GUARD}.OfflineOperationRefused', 'onchange')
            self.assertEqual(self.lead.name, frozen)
            self._result(self._save(self._envelope(intake='online'), {'name': 'Online edit'}))
        self.assertEqual(self.lead.name, 'Online edit')

        def unsafe_write(record, values):
            self.fail('The guard called an ineligible write.')

        unsafe_write.__module__ = 'odoo.addons.external_sales.models.crm_lead'
        with patch.object(lead_model, 'write', unsafe_write):
            ready = self._ready_report()
            self.assertIn('crm.lead.web_save', ready['unsafe_paths'])
            self._error(self._save(self._envelope(), {'name': 'Not applied'}), f'{_GUARD}.OfflineOperationRefused', 'unsafe')
        self.assertEqual(self.lead.name, 'Online edit')

    @patch.object(offline, '_unsafe_intent', return_value=False)
    @mute_logger('odoo.http')
    def test_refusal_proof_distinguishes_native_fenced_and_unexpected_errors(self, _allowed):
        self._sign_in(self.other_user)
        lead_type = type(self.lead)
        args = [self.lead.ids]
        recorded = []
        insert = offline._Operation.insert

        def observe_rejection(operation, cursor, outcome, code=None, **kwargs):
            row_id = insert(operation, cursor, outcome, code, **kwargs)
            if outcome == 'rejected':
                self.assertIsNot(cursor, operation.cr)
                recorded.append(operation.existing(cursor))
            return row_id

        unlink_type = f'{UnlinkBlockedError.__module__}.{UnlinkBlockedError.__name__}'
        for intake, resend, unlink_blocked in (('online', False, True), ('offline', False, True),
                                               ('online', True, True), ('online', False, False)):
            with self.subTest(intake=intake, resend=resend, unlink_blocked=unlink_blocked):
                envelope = self._envelope(intake=intake, resend=resend)
                error = UnlinkBlockedError('Blocking record name') if unlink_blocked else RuntimeError('Unexpected failure')
                error.context = {
                    'archivable': True, 'model_name': 'Blocking model', 'res_model': 'crm.lead',
                    'res_ids': self.lead.ids, 'blocked_ids': self.lead.ids, 'private': 'Not part of the delete dialog',
                }

                def refuse(records):
                    raise error

                name = unlink_type if unlink_blocked else f'{_GUARD}.OfflineOperationRefused'
                code, reason = ('ValidationError', 'business') if unlink_blocked else ('invalid', 'guard')
                with (patch.object(lead_type, 'web_unlink', refuse),
                      patch.object(offline._Operation, 'insert', observe_rejection)):
                    response = self._dataset('web_unlink', args, envelope)
                    self.assertEqual(response['error']['code'], 0)
                    reply = self._error(response, name)
                immediate = unlink_blocked and intake == 'online' and not resend
                public_arguments = [] if unlink_blocked else [code]
                self.assertEqual(reply['arguments'], [str(error)] if immediate else public_arguments)
                expected_context = {key: value for key, value in error.context.items() if key != 'private'} if immediate else {}
                self.assertEqual(reply['context'], dict(expected_context, crm_offline_rejection=reason, offline_refusal={
                    'key': envelope['op'], 'code': code, 'replay': False,
                }))
                self.assertFalse(reply['debug'])
                [row] = recorded
                recorded.clear()
                rejection_code = f'ValidationError:{unlink_type}' if unlink_blocked else 'OfflineOperationRefused:invalid'
                self.assertEqual((row['outcome'], row['rejection_code']), ('rejected', rejection_code))
                # In HttpCase, rollback to the outer HTTP savepoint undoes the nested rejection commit.
                # Restore the row that a separate connection would preserve in production.
                self.assertFalse(self._operation(envelope))
                self.env['crm.offline.operation'].sudo().create({
                    **{field: value for field, value in row.items() if field != 'id'}, 'key': envelope['op'],
                })
                replay = self._error(self._dataset('web_unlink', args, dict(envelope, resend=True)), name)
                self.assertEqual(replay['arguments'], public_arguments)
                self.assertEqual(replay['context'], {'crm_offline_rejection': reason, 'offline_refusal': {
                    'key': envelope['op'], 'code': code, 'replay': True,
                }})
                self.assertTrue(self.lead.exists())

    def test_save_readiness_composes_notification_and_push_hooks(self):
        path = ('call_kw', 'crm.lead', 'web_save')
        name = 'crm.lead.web_save'
        can_notify = [('crm.lead', '_notify_thread_by_web_push')]
        can_enable_push = [('mail.push.device', 'write')]
        graph = {
            ('crm.lead', 'create'): can_notify,
            ('crm.lead', 'message_post'): can_notify,
            ('crm.lead', 'message_notify'): can_notify,
            ('crm.lead', '_inverse_email_from'): can_enable_push,
            ('crm.lead', '_inverse_phone'): can_enable_push,
            ('ir.attachment', 'write'): can_enable_push,
        }
        own = {'user_id': self.env.uid}
        cases = (
            (self.lead.ids, {'email_from': 'contact@example.test'}, False, False, False),
            (self.lead.ids, {'phone': '12345'}, False, False, False),
            (self.lead.ids, {'stage_id': self.next_stage.id}, False, True, False),
            (self.lead.ids, {'name': 'Harbor'}, True, False, False),
            (self.lead.ids, {**own, 'phone': '12345'}, False, True, True),
            (self.lead.ids, {'stage_id': self.next_stage.id, 'email_from': 'contact@example.test'}, False, True, True),
            (self.lead.ids, {'user_id': self.env.uid + 1, 'phone': '12345'}, False, True, True),
            (self.lead.ids, {'stage_id': self.next_stage.id}, True, True, True),
            ([], {'name': 'Harbor'}, False, True, False),
            ([], {'name': 'Harbor'}, True, True, True),
        )
        for configured in (False, True):
            with (
                self.subTest(configured=configured),
                patch.object(offline, '_native_hooks', side_effect=lambda _env, model, method: graph.get((model, method), ())),
                patch.object(offline, '_untrusted_method', return_value=False),
                patch.object(offline, '_active_automation', return_value={}),
                patch.object(offline, '_web_push_configured', return_value=configured) as push_configured,
            ):
                notify_suffixes = {'create', 'other_assignee', *(f'field:{field}' for field in offline._TRACKED_TRANSITIONS)}
                blocked = set(offline._unsafe_paths(self.env, [path]))
                push_configured.assert_called_once_with(self.env)
                expected = {f'{name}:{suffix}' for suffix in notify_suffixes} if configured else {
                    *(f'{name}:notifies:{suffix}' for suffix in notify_suffixes),
                    f'{name}:enables_push:field:email_from', f'{name}:enables_push:field:phone',
                    f'{name}:enables_push:pending_attachments',
                }
                self.assertEqual(blocked, expected)
                for ids, values, attachments, notifies, conflicts in cases:
                    with self.subTest(ids=ids, values=values, attachments=attachments):
                        env = self.env(context={offline.PENDING_ATTACHMENTS_KEY: [1]} if attachments else {})
                        operation = SimpleNamespace(env=env, path=path, method='web_save', args=[ids, values],
                                                    apply=offline.CrmOfflineDataSet().call_kw)
                        self.assertEqual(offline._unsafe_intent(operation), conflicts or (configured and notifies))

    @mute_logger('odoo.http')
    def test_sms_registry_refuses_notifying_paths(self):
        activity = self._activity(self.lead, self.session_user)
        self.lead.message_subscribe(partner_ids=self.other_user.partner_id.ids, subtype_ids=[self.env.ref('mail.mt_note').id])
        sms = self.env.registry['sms.sms'] if 'sms.sms' in self.env else None
        with patch.object(sms, 'send', autospec=True) if sms is not None else nullcontext() as send:
            before = self._messages(self.lead)
            envelope = self._envelope()
            if not self._untraced_refusal(self.ready, 'crm.lead.message_post', envelope, lambda: self._note(envelope),
                                          lambda: self._lead_effects(self.lead)):
                note = self._result(self._note(envelope))
                self.assertIn(note['message_id'], (self._messages(self.lead) - before).ids)

            def complete(attempt):
                return self._dataset('action_feedback', [activity.ids], attempt, model='mail.activity', feedback='Completed')

            envelope = self._envelope()
            if not self._untraced_refusal(self.ready, 'mail.activity.action_feedback', envelope, lambda: complete(envelope),
                                          lambda: self._activity_effects(activity, self.lead)):
                feedback = self._result(complete(envelope))
                self.assertIn(feedback, (self._messages(self.lead) - before).ids)
                self.assertFalse(activity.active)
            for intake, stage in (('online', self.next_stage), ('offline', self.stage)):
                with self.subTest(intake=intake):
                    envelope = self._envelope(intake=intake)
                    values = {'stage_id': stage.id}
                    if not self._untraced_refusal(self.ready, 'crm.lead.web_save:field:stage_id', envelope,
                                                  lambda: self._save(envelope, values), lambda: self._lead_effects(self.lead)):
                        self._result(self._save(envelope, values))
                        self.assertEqual(self.lead.stage_id, stage)
                    before_sms = self._messages(self.lead)
                    envelope = self._envelope(intake=intake)
                    reply = self._rpc('/crm/offline/message_post', {
                        'thread_model': 'crm.lead', 'thread_id': self.lead.id, 'offline': envelope,
                        'context': self.context,
                        'post_data': {'body': 'Not sent', 'message_type': 'sms', 'subtype_xmlid': 'mail.mt_note'},
                    })
                    self._error(reply, f'{_GUARD}.OfflineOperationRefused', 'unsupported')
                    self.assertEqual(self._messages(self.lead), before_sms)
            if send is not None:
                send.assert_not_called()

    @_requires_paths('crm.lead.web_save')
    @mute_logger('odoo.http')
    def test_fence_retires_old_key_without_reapplying(self):
        first = self._envelope()
        self._result(self._save(first, {'name': 'First change'}))
        second = self._envelope(settled=first['seq'], resend=True)
        self._result(self._save(second, {'name': 'Later change'}))
        row = self._operation(first)
        self.assertTrue(row.confirmed_date)
        self.assertEqual(self._operation(second).client_time, datetime(1970, 1, 1))
        self.assertTrue(self._operation(second).applied_on_resend)
        row.unlink()
        self._error(self._save(first, {'name': 'First change'}), f'{_GUARD}.OfflineOperationRefused', 'stale')
        self.assertEqual(self.lead.name, 'Later change')
        self.assertFalse(self._operation(first))

    @mute_logger('odoo.http')
    def test_retry_keeps_intent_and_filters_created_id(self):
        envelope = self._envelope()
        lead_model = self.env['crm.lead']
        values = {'name': 'Guarded new opportunity', 'expected_revenue': 80}
        context = dict(self.context, default_type='opportunity', default_team_id=self.team.id,
                       default_team_ids=self.team.ids, default_user_id=self.session_user.id)
        options = {'context': context, 'specification': {'name': {}}, 'next_id': self.twin.id}
        native_call_kw = dataset.call_kw
        calls = []

        def record_call(model, method, args, kwargs):
            calls.append((model._name, method, deepcopy(args), deepcopy(kwargs)))
            return native_call_kw(model, method, args, kwargs)

        with patch.object(dataset, 'call_kw', side_effect=record_call):
            if self._untraced_create_refusal(self._ready_report(), envelope, values, **options):
                self.assertFalse(calls)
                return
            result = self._result(self._save(envelope, values, lead=lead_model, **options))
        self.assertEqual(calls, [('crm.lead', 'web_save', [[], values], {'context': context, 'specification': {}})])
        self.assertEqual(result, [{'id': self.twin.id, 'name': self.twin.name}])
        created = lead_model.search([('name', '=', values['name'])])
        self.assertEqual(len(created), 1)
        self.assertNotEqual(created, self.twin)
        self.assertEqual(created.type, 'opportunity')
        self.assertEqual(created.team_id, self.team)
        self.assertEqual(created.user_id, self.session_user)
        self.assertEqual(created.priority, '0')
        self.assertEqual(created.create_uid.id, self.session_user.id)
        self.assertEqual(self._operation(envelope).res_ids, {'crm.lead': created.ids})
        self._error(self._save(envelope, dict(values, expected_revenue=90), lead=lead_model, context=context),
                    f'{_GUARD}.OfflineOperationRefused', 'mismatch')
        self._error(self._save(envelope, values, lead=lead_model, context=dict(context, default_type='lead')),
                    f'{_GUARD}.OfflineOperationRefused', 'mismatch')
        self.assertEqual(created.expected_revenue, 80)
        created.sudo().user_id = self.other_user
        self.env.cr.flush()
        self.assertEqual(created.sudo().user_id.id, self.other_user.id)
        self.assertFalse(lead_model.with_context(self.context).search([('id', '=', created.id)]))
        self._receipt(self._save(dict(envelope, resend=True), values, lead=lead_model, context=context),
                      envelope, {'crm.lead': []}, withheld=True)
        self.assertEqual(lead_model.sudo().search_count([('name', '=', values['name'])]), 1)

        self.twin.sudo().user_id = self.other_user
        hidden = {'name': 'Create with unreadable next record'}
        self._error(self._save(None, hidden, lead=lead_model, **options), 'odoo.exceptions.AccessError')
        self._error(self._save(self._envelope(), hidden, lead=lead_model, **options), 'odoo.exceptions.AccessError')
        self.assertFalse(lead_model.sudo().search_count([('name', '=', hidden['name'])]))

    @_requires_paths('crm.lead.web_save')
    @mute_logger('odoo.http')
    def test_native_record_and_company_rules(self):
        foreign = self.lead.sudo().copy({'name': 'Other Company Opportunity', 'team_id': False,
                                       'company_id': self.other_company.id, 'user_id': self.session_user.id})
        self.twin.sudo().user_id = self.other_user
        for lead in (self.twin, foreign):
            with self.subTest(lead=lead.id):
                original = lead.sudo().name
                self._error(self._save(None, {'name': 'Not applied'}, lead=lead), 'odoo.exceptions.AccessError')
                self._error(self._save(self._envelope(), {'name': 'Not applied'}, lead=lead), 'odoo.exceptions.AccessError')
                self.assertEqual(lead.sudo().name, original)
        self.assertEqual(self.lead.name, 'Offline Opportunity')

    def _messages(self, leads):
        return self.env['mail.message'].sudo().search([('model', '=', 'crm.lead'), ('res_id', 'in', leads.ids)])

    def _activity(self, lead, assignee):
        return self.env['mail.activity'].with_user(assignee).sudo().create({
            'res_model_id': self.env['ir.model']._get_id('crm.lead'), 'res_id': lead.id,
            'activity_type_id': self.env.ref('mail.mail_activity_data_todo').id, 'user_id': assignee.id,
        })

    def _tracking(self, lead, field):
        label = lead._fields[field].string
        return self._messages(lead).filtered(
            lambda message: message.message_type == 'tracking' and f'<i>({label})</i>' in message.body,
        )

    def test_stage_replay_recomputes_with_current_scoring(self):
        self._seed_stage_scoring()
        self._result(self._save(None, {'stage_id': self.next_stage.id}, lead=self.twin))
        previous = self._stage_onchange_values(self.lead)
        self.assertEqual(previous, {
            'stage_id': self.next_stage.id, 'probability': 83.33, 'automated_probability': 83.33,
        })
        values = {'stage_id': previous['stage_id']}
        envelope = self._envelope(intake='online')

        self._sign_in(self.other_user)
        self._result(self._dataset('action_set_lost', [self.twin.ids]))
        self._sign_in(self._test_user)
        fresh = self._stage_onchange_values(self.lead)
        self.assertEqual(fresh, {
            'stage_id': self.next_stage.id, 'probability': 76.92, 'automated_probability': 76.92,
        })
        self.assertEqual(self.lead.stage_id, self.stage)
        self.assertFalse(self._operation(envelope))

        resend = dict(envelope, resend=True)
        if self._untraced_refusal(self.ready, 'crm.lead.web_save:field:stage_id', resend,
                                  lambda: self._save(resend, values), lambda: self._lead_effects(self.lead)):
            return
        self.assertEqual(self._result(self._save(resend, values)), [{'id': self.lead.id}])
        self.assertEqual(self.lead.read(list(fresh), load=None), [{'id': self.lead.id, **fresh}])
        entry = self._operation(envelope)
        self.assertEqual(len(entry), 1)
        self.assertEqual((entry.outcome, entry.applied_on_resend, entry.res_ids),
                         ('applied', True, {'crm.lead': self.lead.ids}))
        self._receipt(self._save(resend, values), envelope, {'crm.lead': self.lead.ids})

    @_requires_paths('crm.lead.web_save')
    @mute_logger('odoo.http')
    def test_refused_related_stage_does_not_make_lead_unavailable(self):
        deleted, hidden = self.env['crm.stage'].sudo().create([{'name': 'Deleted'}, {'name': 'Hidden'}])
        self.env['ir.access'].sudo().create({
            'name': 'Hide the related stage',
            'model_id': self.env['ir.model']._get_id('crm.stage'),
            'operation': 'r',
            'domain': repr([('id', '!=', hidden.id)]),
        })
        before = self._lead_effects(self.lead)
        for stage, code in ((deleted, 'MissingError'), (hidden, 'AccessError')):
            with self.subTest(code=code):
                envelope = self._envelope()
                values = {'stage_id': stage.id}
                if stage == deleted:
                    stage.unlink()
                name = f'odoo.exceptions.{code}'
                response, row, ledger = self._recorded_rejection(envelope, lambda: self._save(envelope, values))
                first = self._error(response, name)
                self.assertEqual((row['outcome'], row['rejection_code'], row['res_ids']), ('rejected', code, {}))
                resend = dict(envelope, resend=True)
                with patch.object(dataset, 'call_kw', wraps=dataset.call_kw) as parent:
                    replay = self._error(self._save(resend, values), name)
                    ledger.res_ids = {'crm.lead': self.lead.ids}
                    legacy = self._error(self._save(resend, values), 'odoo.exceptions.AccessError')
                    parent.assert_not_called()
                for reply, reason, proof_code, replayed in (
                    (first, 'business', code, False), (replay, 'business', code, True),
                    (legacy, 'target', 'AccessError', True),
                ):
                    self.assertFalse(reply['debug'])
                    self.assertFalse(reply['message'])
                    self.assertEqual(reply['arguments'], [])
                    self.assertEqual(reply['context'], {'crm_offline_rejection': reason, 'offline_refusal': {
                        'key': envelope['op'], 'code': proof_code, 'replay': replayed,
                    }})
                self.assertEqual(self._result(self._dataset('web_read', [self.lead.ids], specification={'name': {}})),
                                 [{'id': self.lead.id, 'name': self.lead.name}])
                self.assertEqual(self._lead_effects(self.lead), before)

    def test_form_edits_and_stage_moves_match_online(self):
        initial_messages = self._messages(self.lead | self.twin)
        old_stage_date = datetime(2000, 1, 1)
        (self.lead | self.twin).sudo().date_last_stage_update = old_stage_date
        contacts = self.env['res.partner'].sudo().create([{'name': 'Offline contact'}, {'name': 'Online contact'}])
        self.lead.sudo().partner_id, self.twin.sudo().partner_id = contacts
        stage_values = {'stage_id': self.next_stage.id}
        edit_values = {
            'name': 'Edited', 'priority': '2', 'expected_revenue': 125, 'tag_ids': [Command.link(self.tags[0].id)],
        }
        contact_values = {'email_from': 'rep@example.test', 'phone': '0123456789'}
        with mute_logger('odoo.http'):
            envelope = self._envelope()
            blocked = set(self.ready['unsafe_paths'])
            contact_path = next((path for field in contact_values if (path := f'crm.lead.web_save:field:{field}') in blocked),
                                'crm.lead.web_save')
            contacts_blocked = self._untraced_refusal(
                self.ready, contact_path, envelope,
                lambda: self._save(envelope, dict(edit_values, **contact_values)),
                lambda: (self._lead_effects(self.lead), contacts.read(['email', 'phone'])),
            )
        if contacts_blocked:
            self.assertFalse(any(contacts.mapped('email') + contacts.mapped('phone')))
        else:
            edit_values.update(contact_values)
        stage_blocked = False
        for values in (stage_values, edit_values):
            with self.subTest(fields=tuple(values)):
                envelope = self._envelope()
                specification = {'priority': {}, 'expected_revenue': {}}
                if values is stage_values and self._untraced_refusal(
                    self.ready, 'crm.lead.web_save:field:stage_id', envelope,
                    lambda: self._save(envelope, values, specification=specification),
                    lambda: self._lead_effects(self.lead),
                ):
                    stage_blocked = True
                    continue
                result = self._result(self._save(envelope, values, specification=specification))
                baseline = self._result(self._save(None, values, lead=self.twin, specification=specification))
                self.assertEqual(result, [dict(baseline[0], id=self.lead.id)])
                self._receipt(self._save(envelope, values), envelope, {'crm.lead': self.lead.ids})
        if not stage_blocked:
            self.assertEqual(self.lead.stage_id, self.next_stage)
            self.assertGreater(self.lead.date_last_stage_update, old_stage_date)
        self.assertEqual(self.lead.name, self.twin.name)
        self.assertEqual(self.lead.tag_ids, self.twin.tag_ids)
        self.assertEqual(contacts.mapped('email'), [edit_values.get('email_from', False)] * 2)
        self.assertEqual(contacts.mapped('phone'), [edit_values.get('phone', False)] * 2)
        for field in ('stage_id', 'expected_revenue'):
            messages = self._tracking(self.lead, field) - initial_messages
            self.assertEqual(len(messages), 0 if field == 'stage_id' and stage_blocked else 1)
            if messages:
                self.assertEqual(messages.author_id.id, self._test_user.partner_id.id)

        leads = self.lead | self.twin
        if stage_blocked:
            leads.sudo().stage_id = self.next_stage
        for method, values, stages in (
            ('web_save', {'stage_id': self.stage.id}, [self.stage.id, self.stage.id]),
            ('web_save_multi', [{'stage_id': self.next_stage.id}, {'stage_id': self.won_stage.id}],
             [self.next_stage.id, self.won_stage.id]),
        ):
            with self.subTest(method=method):
                envelope = self._envelope()
                args = [leads.ids, values]
                before = self._messages(leads)
                path = 'crm.lead.web_save:field:stage_id' if method == 'web_save' else 'crm.lead.web_save_multi'
                with patch.object(dataset, 'call_kw', wraps=dataset.call_kw) as parent:
                    if self._untraced_refusal(self.ready, path, envelope,
                                              lambda: self._dataset(method, args, envelope, specification={}),
                                              lambda: self._lead_effects(leads)):
                        parent.assert_not_called()
                        continue
                    self.assertEqual(self._result(self._dataset(method, args, envelope, specification={})),
                                     [{'id': lead_id} for lead_id in leads.ids])
                    after = self._messages(leads)
                    self.assertTrue(after - before)
                    self._receipt(self._dataset(method, args, envelope, specification={}), envelope, {'crm.lead': leads.ids})
                parent.assert_called_once()
                self.assertEqual(parent.call_args.args[1], method)
                self.assertEqual(parent.call_args.args[2][0], leads.ids)
                self.assertEqual(self._messages(leads), after)
                self.assertEqual([lead.stage_id.id for lead in leads], stages)
        for user_id in (False, self.session_user.id):
            with self.subTest(user_id=user_id):
                envelope = self._envelope()
                values = {'user_id': user_id}
                if self._untraced_refusal(self.ready, 'crm.lead.web_save:field:user_id', envelope,
                                          lambda: self._save(envelope, values), lambda: self._lead_effects(self.lead)):
                    continue
                self._result(self._save(envelope, values))
                self._receipt(self._save(envelope, values), envelope, {'crm.lead': self.lead.ids})
                if user_id:
                    self.assertEqual(self.lead.user_id, self.session_user)
                    self.assertGreater(self.lead.date_open, old_stage_date)
                else:
                    self.assertFalse(self.lead.date_open)

    def test_quick_create_reparents_attachment(self):
        for next_id in (None, self.twin.id):
            with self.subTest(next_id=next_id):
                self._check_create_reparents_attachment(next_id)

    def _check_create_reparents_attachment(self, next_id):
        attachment = self.env['ir.attachment'].with_user(self.session_user).create({
            'name': 'Opportunity details', 'raw': b'Opportunity details', 'res_model': 'crm.lead',
        })
        context = dict(self.context, default_type='opportunity', default_team_id=self.team.id,
                       default_stage_id=self.next_stage.id, pending_attachment_ids=attachment.ids)
        lead_model = self.env['crm.lead']
        cron = self.env.ref('crm_iap_enrich.ir_cron_lead_enrichment', raise_if_not_found=False)
        if cron:
            cron.sudo().active = True
            self.env['ir.config_parameter'].sudo().set_str('crm.iap.lead.enrich.setting', 'auto')
            triggers = self.env['ir.cron.trigger'].sudo()
            enrichment = [('cron_id', '=', cron.id)]
            before = triggers.search(enrichment)
        envelope = self._envelope(intake='online')
        values = {'name': 'Quick opportunity with next record' if next_id else 'Quick opportunity', 'priority': '1'}
        options = {'context': context, 'specification': {'name': {}}, 'next_id': next_id}
        [result] = self._result(self._save(envelope, values, lead=lead_model, **options))
        created = lead_model.browse(self._operation(envelope).res_ids['crm.lead'])
        self.assertEqual(len(created), 1)
        self.assertEqual(created.name, values['name'])
        expected = self.twin if next_id else created
        self.assertEqual(result, {'id': expected.id, 'name': expected.name})
        self.assertEqual(created.stage_id, self.next_stage)
        self.assertEqual(created.type, 'opportunity')
        self.assertEqual(attachment.res_model, 'crm.lead')
        self.assertEqual(attachment.res_id, created.id)
        if cron:
            after = triggers.search(enrichment) - before
            self.assertEqual(len(after), 1)
        self._receipt(self._save(envelope, values, lead=lead_model, context=context), envelope, {'crm.lead': created.ids})
        self.assertEqual(lead_model.search_count([('name', '=', values['name'])]), 1)
        if cron:
            self.assertEqual(triggers.search(enrichment) - before, after)

    def test_quick_create_keeps_single_enrichment_trigger(self):
        if not self._module_installed('crm_iap_enrich'):
            self.skipTest('The CRM enrichment cron is only installed with crm_iap_enrich.')
        cron = self.env.ref('crm_iap_enrich.ir_cron_lead_enrichment').sudo()
        cron.active = True
        self.env['ir.config_parameter'].sudo().set_str('crm.iap.lead.enrich.setting', 'auto')
        trigger = self.env['ir.cron.trigger'].sudo()
        domain = [('cron_id', '=', cron.id)]
        before = trigger.search(domain)
        envelope = self._envelope(intake='online')
        values = {'name': 'Opportunity with enrichment'}
        context = dict(self.context, default_type='opportunity', default_team_id=self.team.id)
        leads = self.env['crm.lead']
        [created] = self._result(self._save(envelope, values, lead=leads, context=context))
        after = trigger.search(domain) - before
        self.assertEqual(len(after), 1)
        self._receipt(self._save(envelope, values, lead=leads, context=context), envelope, {'crm.lead': [created['id']]})
        self.assertEqual(trigger.search(domain) - before, after)

    @mute_logger('odoo.http')
    def test_delete_detaches_meetings_and_stale_targets_refuse(self):
        self._sign_in(self.other_user)
        ready = self._ready_report()
        meeting = self.env['calendar.event'].sudo().create({
            'name': 'CRM meeting', 'start': '2026-02-01 09:00:00', 'stop': '2026-02-01 09:30:00',
            'res_model_id': self.env['ir.model']._get_id('crm.lead'), 'res_id': self.lead.id,
            'user_id': self.other_user.id,
        })
        envelope = self._envelope()

        def effects():
            return self._lead_effects(self.lead), meeting.sudo().exists().read(['res_id', 'res_model_id'], load=None)

        def unlink(lead, attempt):
            return self._dataset('web_unlink', [lead.ids], attempt)

        if self._untraced_refusal(ready, 'crm.lead.web_unlink', envelope, lambda: unlink(self.lead, envelope), effects):
            self.assertIs(self._result(unlink(self.lead, None)), True)
        else:
            self.assertIs(self._result(unlink(self.lead, envelope)), True)
            self._receipt(unlink(self.lead, envelope), envelope, {'crm.lead': []}, withheld=True)
        self.assertFalse(self.lead.exists())
        self.assertTrue(meeting.exists())
        self.assertFalse(meeting.res_id or meeting.res_model_id)

        def assert_target_refusal(path, send, error):
            attempt = self._envelope()
            if not self._untraced_refusal(ready, path, attempt, lambda: send(attempt),
                                          lambda: self._lead_effects(self.lead | self.twin)):
                self._error(send(attempt), error)

        assert_target_refusal('crm.lead.web_unlink', lambda attempt: unlink(self.lead, attempt), 'odoo.exceptions.AccessError')
        assert_target_refusal('crm.lead.message_post', self._note, 'werkzeug.exceptions.NotFound')
        self.twin.sudo().write({'team_id': False, 'company_id': self.other_company.id})
        self.assertEqual(self.twin.sudo().company_id, self.other_company)
        assert_target_refusal('crm.lead.web_unlink', lambda attempt: unlink(self.twin, attempt), 'odoo.exceptions.AccessError')
        self.assertTrue(self.twin.exists())

    def _assert_state_action(self, lead, method, *, outcome, first_result, button=False):
        envelope = self._envelope()
        args = [lead.ids]
        before = (self._messages(lead), self._score('won_count'), self._score('lost_count'))
        with patch.object(dataset, 'call_kw', wraps=dataset.call_kw) as parent:
            if self._untraced_refusal(self.ready, f'crm.lead.{method}', envelope,
                                      lambda: self._dataset(method, args, envelope, button=button),
                                      lambda: (self._lead_effects(lead), self._score('won_count'), self._score('lost_count'))):
                parent.assert_not_called()
                return False
            result = self._result(self._dataset(method, args, envelope, button=button))
            if isinstance(first_result, dict):
                self.assertEqual(result['effect']['type'], first_result['effect']['type'])
            else:
                self.assertEqual(result, first_result)
            after = (self._messages(lead), self._score('won_count'), self._score('lost_count'))
            self._receipt(self._dataset(method, args, envelope, button=button), envelope, {'crm.lead': lead.ids}, outcome=outcome)
        if outcome == 'applied':
            parent.assert_called_once()
            self.assertEqual(parent.call_args.args[1:3], (method, args))
        else:
            parent.assert_not_called()
            self.assertEqual(after, before)
        self.assertEqual((self._messages(lead), self._score('won_count'), self._score('lost_count')), after)
        return True

    def _score(self, metric):
        return sum(self.env['crm.lead.scoring.frequency'].sudo().search([
            ('team_id', '=', self.team.id), ('variable', '=', 'stage_id'),
        ]).mapped(metric))

    @mute_logger('odoo.http')
    def test_won_restore_archive_and_unarchive(self):
        won = 'action_set_won_rainbowman'
        restore = 'action_restore'
        self.lead.sudo().action_set_lost(lost_reason_id=self.reason.id)
        self.twin.sudo().action_set_lost(lost_reason_id=self.reason.id)
        self.assertEqual(self.lead.won_status, 'lost')
        self.assertFalse(self.lead.active)
        baseline = self._result(self._dataset(won, [self.twin.ids], button=True))
        self.twin.sudo().stage_id = self.stage
        self.twin.sudo().action_set_lost(lost_reason_id=self.reason.id)
        score_before = self._score('won_count')
        if not self._assert_state_action(self.lead, won, outcome='applied', first_result=baseline, button=True):
            self._result(self._dataset(won, [self.lead.ids], button=True))
        self.assertEqual(self.lead.won_status, 'won')
        self.assertTrue(self.lead.stage_id.is_won)
        self.assertEqual(self.lead.probability, 100)
        self.assertTrue(self.lead.active and self.lead.date_closed)
        self.assertGreater(self._score('won_count'), score_before)
        closed, score = self.lead.date_closed, self._score('won_count')
        self._assert_state_action(self.lead, won, outcome='noop', first_result=False, button=True)
        self._assert_state_action(self.lead, restore, outcome='noop', first_result=False, button=True)
        self.assertEqual(self.lead.date_closed, closed)
        self.assertEqual(self._score('won_count'), score)

        self.twin.sudo().write({'stage_id': self.stage.id, 'type': 'lead'})
        envelope = self._envelope()
        if not self._untraced_refusal(self.ready, f'crm.lead.{won}', envelope,
                                      lambda: self._dataset(won, [self.twin.ids], envelope, button=True),
                                      lambda: self._lead_effects(self.twin)):
            self._error(self._dataset(won, [self.twin.ids], envelope, button=True),
                        f'{_GUARD}.OfflineOperationRefused', 'state')
        self.assertEqual(self.twin.stage_id, self.stage)
        self.twin.sudo().action_set_lost(lost_reason_id=self.reason.id)
        if not self._assert_state_action(self.twin, restore, outcome='applied', first_result=False, button=True):
            self._result(self._dataset(restore, [self.twin.ids], button=True))
        self.assertTrue(self.twin.active)
        self.assertFalse(self.twin.lost_reason_id)
        self.assertEqual(self.twin.probability, self.twin.automated_probability)
        for method, active in (('action_archive', False), ('action_unarchive', True)):
            with self.subTest(method=method):
                if not self._assert_state_action(self.twin, method, outcome='applied', first_result=None):
                    self._result(self._dataset(method, [self.twin.ids]))
                self._assert_state_action(self.twin, method, outcome='noop', first_result=None)
                self.assertEqual(self.twin.active, active)
        self.twin.sudo().write({'type': 'opportunity', 'user_id': False})
        self.assertEqual(self.twin.won_status, 'pending')
        if self._assert_state_action(self.twin, won, outcome='applied', first_result=False, button=True):
            self.assertEqual(self.twin.won_status, 'won')

    def _untraced_lost_refusal(self, envelope, leads):
        wizard = self.env['crm.lead.lost'].sudo()
        return self._untraced_refusal(
            self.ready, 'crm.lead.action_set_lost', envelope, lambda: self._lost(envelope, leads.ids),
            lambda: (self._lead_effects(leads), wizard.search_count([]), self._score('lost_count')),
        )

    @mute_logger('odoo.http')
    def test_lost_records_closing_note_and_normalizes_lead_set(self):
        leads = self.lead | self.twin
        self.twin.sudo().action_set_lost()
        self.env.cr.flush()
        message_before = self._messages(leads)
        wizard = self.env['crm.lead.lost'].sudo()
        before = wizard.search_count([])
        envelope = self._envelope(intake='online')
        if self._untraced_lost_refusal(envelope, leads):
            return
        self.assertIs(self._result(self._lost(envelope, leads.ids)), False)
        self._receipt(self._lost(envelope, leads.ids[::-1]), envelope, {'crm.lead': leads.ids})
        for changes in (
            {'lost_reason_id': False}, {'lost_feedback': 'Different note'}, {'context': dict(self.context, lang='en_US')},
        ):
            self._error(self._lost(envelope, leads.ids, **changes), f'{_GUARD}.OfflineOperationRefused', 'mismatch')
        self.assertEqual(wizard.search_count([]), before + 1)
        self.assertEqual(leads.mapped('won_status'), ['lost', 'lost'])
        self.assertEqual(leads.lost_reason_id, self.reason)
        new_notes = (self._messages(leads) - message_before).filtered(lambda message: 'Budget moved' in message.body)
        self.assertCountEqual(new_notes.mapped('res_id'), leads.ids)
        self.assertEqual(new_notes.author_id.id, self.session_user.partner_id.id)
        self.assertTrue(all(leads.mapped('date_closed')))

    @mute_logger('odoo.http')
    def test_lost_in_won_stage_matches_native_validation(self):
        envelope = self._envelope(intake='online')
        self._sign_in(self.other_user)
        for lead in self.lead | self.twin:
            self._result(self._dataset('action_set_won_rainbowman', [lead.ids], button=True))
            self.assertEqual(lead.won_status, 'won')
        self._sign_in(self._test_user)
        wizard = self.env['crm.lead.lost'].create({
            'lead_ids': [Command.link(self.twin.id)], 'lost_reason_id': self.reason.id, 'lost_feedback': 'Budget moved',
        })
        error_name = 'odoo.exceptions.ValidationError'
        native = self._error(self._dataset('action_lost_reason_apply', [wizard.ids], button=True,
                                          model=wizard._name), error_name)
        self.assertTrue(native['message'])
        self.assertEqual(self.twin.won_status, 'won')

        def move_out_of_won():
            self._sign_in(self.other_user)
            self._result(self._save(None, {'stage_id': self.next_stage.id}))
            self.assertEqual(self.lead.stage_id, self.next_stage)
            self.assertEqual(self.lead.won_status, 'pending')
            self._sign_in(self._test_user)

        if not self._untraced_lost_refusal(envelope, self.lead):
            guarded = self._error(self._lost(envelope, self.lead.ids), error_name)
            self.assertEqual(guarded['message'], native['message'])
            self.assertEqual(guarded['arguments'], native['arguments'])
            self.assertFalse(guarded['debug'])
            self.assertEqual(guarded['context'], {'crm_offline_rejection': 'business', 'offline_refusal': {
                'key': envelope['op'], 'code': 'ValidationError', 'replay': False,
            }})
            self._assert_lost_refusal(self._envelope(), ValidationError, before_replay=move_out_of_won)

    @mute_logger('odoo.http')
    def test_lost_business_failure_rolls_back_wizard_and_effects(self):
        wizard_type = type(self.env['crm.lead.lost'])
        native_apply = wizard_type.action_lost_reason_apply
        refusal = 'Private closing note refusal'
        for error in (UserError, ValidationError):
            with self.subTest(error=error.__name__):

                def fail_after_apply(wizards):
                    native_apply(wizards)
                    wizards.env.flush_all()
                    self.assertFalse(wizards.lead_ids.active)
                    raise error(refusal)

                envelope = self._envelope()
                if not self._untraced_lost_refusal(envelope, self.lead):
                    injected = patch.object(wizard_type, 'action_lost_reason_apply', fail_after_apply)
                    self._assert_lost_refusal(envelope, error, injected=injected)

    @mute_logger('odoo.http')
    def test_first_online_button_archive_and_activity_refusals_keep_native_text(self):
        self.twin.sudo().action_set_lost(lost_reason_id=self.reason.id)
        activity = self._activity(self.lead, self.session_user)
        for method, target, button, error in (
            ('action_set_won_rainbowman', self.lead, True, ValidationError),
            ('action_restore', self.twin, True, UserError),
            ('action_archive', self.lead, False, UserError),
            ('action_unarchive', self.twin, False, ValidationError),
            ('action_feedback', activity, False, UserError),
        ):
            with self.subTest(method=method):
                def send(envelope):
                    return self._dataset(method, [target.ids], envelope, model=target._name, button=button)

                first = self._envelope(intake='online')
                if self._untraced_refusal(self.ready, f'{target._name}.{method}', first, lambda: send(first),
                                          lambda: self._activity_effects(activity, self.lead | self.twin)):
                    continue

                def refuse(_records, called_method, *_args, **_kwargs):
                    self.assertEqual(called_method, method)
                    exc = error('Native business explanation')
                    exc.context = {'private': 'Not part of the guarded response'}
                    raise exc

                name = f'odoo.exceptions.{error.__name__}'
                with patch.object(dataset, 'call_kw', side_effect=refuse):
                    native = self._error(send(None), name)
                    self.assertTrue(native['message'])
                    for attempt in (first, self._envelope(intake='online', resend=True), self._envelope()):
                        with self.subTest(intake=attempt['intake'], resend=attempt['resend']):
                            guarded = self._error(send(attempt), name)
                            immediate = attempt is first
                            self.assertEqual(guarded['message'], native['message'] if immediate else '')
                            self.assertEqual(guarded['arguments'], native['arguments'] if immediate else [])
                            self.assertFalse(guarded['debug'])
                            self.assertEqual(guarded['context'], {'crm_offline_rejection': 'business', 'offline_refusal': {
                                'key': attempt['op'], 'code': error.__name__, 'replay': False,
                            }})

    def _assert_lost_refusal(self, envelope, error, *, injected=None, before_replay=None):
        reject, insert = offline._Operation.reject, offline._Operation.insert
        wizard = self.env['crm.lead.lost'].sudo()
        ledger = self.env['crm.offline.operation'].sudo()
        fields = ['key', 'user_id', 'journal', 'sequence', 'fingerprint', 'route_kind', 'model_name', 'method',
                  'outcome', 'rejection_code', 'res_ids', 'client_time']
        state_fields = ['active', 'stage_id', 'lost_reason_id', 'date_closed', 'probability']
        recorded, reservations = [], []

        def effects():
            return self.lead.read(state_fields), self._messages(self.lead), self._score('lost_count'), wizard.search([])

        before = effects()

        def observe_reject(operation, exc, reservation):
            self.assertIs(type(exc), error)
            self.assertFalse(reservation.closed)
            reservations.append(reservation)
            self.assertEqual(operation.env[wizard._name].sudo().search([]).ids, before[-1].ids)
            return reject(operation, exc, reservation)

        def observe_insert(operation, cursor, outcome, code=None, **kwargs):
            if outcome != 'rejected':
                return insert(operation, cursor, outcome, code, **kwargs)
            self.assertIsNot(cursor, operation.cr)
            self.assertTrue(reservations[-1].closed)
            self.assertIsNone(operation.existing(cursor))
            row_id = insert(operation, cursor, outcome, code, **kwargs)
            [row] = operation.env(cr=cursor, su=True)[ledger._name].browse(row_id).read(fields, load=None)
            recorded.append({field: row[field] for field in fields})
            return row_id

        error_name = f'odoo.exceptions.{error.__name__}'
        with (injected or nullcontext(),
              patch.object(offline._Operation, 'reject', observe_reject),
              patch.object(offline._Operation, 'insert', observe_insert),
              patch.object(dataset, 'call_kw', wraps=dataset.call_kw) as parent,
              self.assertLogs(_GUARD, level='INFO') as logs):
            first = self._error(self._lost(envelope, self.lead.ids), error_name)
        self.assertEqual(first['arguments'], [])
        self.assertEqual(first['debug'], '')
        self.assertEqual([call.args[1] for call in parent.call_args_list], ['web_save', 'action_lost_reason_apply'])
        self.assertEqual([record.event for record in logs.records], [f'rejected:{error.__name__}'])
        self.assertEqual(len(reservations), 1)
        self.assertEqual(len(recorded), 1)
        self.assertEqual(recorded[0]['key'], envelope['op'])
        self.assertEqual(recorded[0]['outcome'], 'rejected')
        self.assertEqual(recorded[0]['rejection_code'], error.__name__)
        self.assertEqual(effects(), before)

        # In HttpCase, rollback to the outer HTTP savepoint undoes the nested rejection commit.
        # Restore the row that a separate connection would preserve in production.
        self.assertFalse(self._operation(envelope))
        row = ledger.create(recorded[0])
        if before_replay is not None:
            before_replay()
        before = effects()
        with patch.object(dataset, 'call_kw', wraps=dataset.call_kw) as parent:
            replay = self._error(self._lost(dict(envelope, resend=True), self.lead.ids), error_name)
        parent.assert_not_called()
        for field in ('name', 'arguments', 'debug', 'message'):
            self.assertEqual(replay[field], first[field])
        for data, replayed in ((first, False), (replay, True)):
            self.assertEqual(data['context'], {'crm_offline_rejection': 'business', 'offline_refusal': {
                'key': envelope['op'], 'code': error.__name__, 'replay': replayed,
            }})
        self.assertEqual(self._operation(envelope), row)
        self.assertEqual(row.duplicate_count, 0)
        self.assertEqual(effects(), before)

    @mute_logger('odoo.http')
    def test_note_and_feedback_authorship_and_duplication(self):
        leads = self.lead | self.twin
        observer = self.other_user.partner_id
        leads.sudo().message_subscribe(
            partner_ids=observer.ids,
            subtype_ids=[self.env.ref('mail.mt_note').id, self.env.ref('mail.mt_activities').id],
        )
        message_model = self.env['mail.message'].sudo()
        unguarded = self._result(self._note(lead=self.twin))
        envelope = self._envelope()
        if not self._untraced_refusal(self.ready, 'crm.lead.message_post', envelope, lambda: self._note(envelope),
                                      lambda: self._lead_effects(self.lead)):
            with self.assertLogs(_GUARD, level='INFO') as logs:
                result = self._result(self._note(envelope))
                self.assertEqual(result.keys(), unguarded.keys())
                for reply, lead in ((result, self.lead), (unguarded, self.twin)):
                    [message] = [row for row in reply['store_data']['mail.message'] if row['id'] == reply['message_id']]
                    self.assertEqual((message['model'], message['res_id']), ('crm.lead', lead.id))
                self._receipt(self._note(envelope), envelope, {'mail.message': [result['message_id']]})
            self.assertEqual([record.event for record in logs.records], ['applied', 'duplicate'])
            for log in logs.records:
                self.assertEqual(log.trace_id, envelope['trace']['trace_id'])
                self.assertEqual(log.parent_span_id, envelope['trace']['span_id'])
                self.assertEqual(log.operation_key, envelope['op'])
                self.assertNotIn('Rep note', repr(vars(log)))
            note = message_model.browse(result['message_id'])
            twin = message_model.browse(unguarded['message_id'])
            self.assertEqual(note.subtype_id, self.env.ref('mail.mt_note'))
            self.assertEqual(note.body, twin.body)
            self.assertEqual(note.notified_partner_ids, twin.notified_partner_ids)
            self.assertEqual(note.author_id.id, self.session_user.partner_id.id)
            self.assertEqual(len(self._messages(self.lead).filtered(lambda message: 'Rep note' in message.body)), 1)

        activity = self._activity(self.lead, self.session_user)
        attachment = self.env['ir.attachment'].sudo().create({
            'name': 'Activity details', 'raw': b'Activity details', 'res_model': 'mail.activity', 'res_id': activity.id,
        })
        envelope = self._envelope()
        request = {'model': 'mail.activity', 'feedback': 'Discussion complete'}
        before = self._messages(self.lead)
        if self._untraced_refusal(
            self.ready, 'mail.activity.action_feedback', envelope,
            lambda: self._dataset('action_feedback', [activity.ids], envelope, **request),
            lambda: (self._activity_effects(activity, self.lead), attachment.read(['res_model', 'res_id'], load=None)),
        ):
            return
        with patch.object(dataset, 'call_kw', wraps=dataset.call_kw) as parent:
            message_id = self._result(self._dataset('action_feedback', [activity.ids], envelope, **request))
            after = self._messages(self.lead)
            self._receipt(self._dataset('action_feedback', [activity.ids], envelope, **request), envelope, {'mail.message': [message_id]})
        parent.assert_called_once()
        self.assertEqual(parent.call_args.args[1:3], ('action_feedback', [activity.ids]))
        message = message_model.browse(message_id)
        self.assertEqual(after - before, message)
        self.assertEqual(self._messages(self.lead), after)
        self.assertIn(request['feedback'], message.body)
        self.assertEqual(message.author_id.id, self.session_user.partner_id.id)
        self.assertEqual(message.notified_partner_ids, observer)
        self.assertTrue(activity.date_done)
        self.assertFalse(activity.active)
        self.assertEqual(activity.feedback, request['feedback'])
        self.assertEqual(attachment.res_model, 'mail.message')
        self.assertEqual(attachment.res_id, message_id)
        self.assertIn(attachment, message.attachment_ids)

        messages = self._messages(self.lead)
        already_done = self._envelope()
        for _attempt in range(2):
            self.assertIs(self._result(self._dataset('action_feedback', [activity.ids], already_done, **request)), False)
        self.assertEqual(self._operation(already_done).outcome, 'rejected')
        self.assertEqual(self._operation(already_done).rejection_code, '_ActivityAlreadyDone')
        self.assertEqual(self._messages(self.lead), messages)

    def test_feedback_assignee_without_lead_read_reuses_lookups(self):
        self.twin.sudo().user_id = self.other_user
        native = self._activity(self.twin, self.session_user)
        guarded = self._activity(self.twin, self.session_user)
        self.assertFalse(self.twin.with_user(self.session_user).with_context(self.context).has_access('read'))
        request = {'model': 'mail.activity', 'feedback': 'Assignee feedback'}
        native_id = self._result(self._dataset('action_feedback', [native.ids], **request))
        before = self._messages(self.twin)
        envelope = self._envelope()
        if self._untraced_refusal(self.ready, 'mail.activity.action_feedback', envelope,
                                  lambda: self._dataset('action_feedback', [guarded.ids], envelope, **request),
                                  lambda: self._activity_effects(guarded, self.twin)):
            return
        queries = []
        with contextmanager(self._patchExecute)(queries):
            message_id = self._result(self._dataset('action_feedback', [guarded.ids], envelope, **request))
        for table in ('mail_activity', 'crm_lead'):
            self.assertEqual(queries.count(f'SELECT "{table}"."id" FROM "{table}" WHERE "{table}"."id" IN %s'), 1)
        self.assertEqual(queries.count('SELECT id FROM "mail_activity" WHERE id IN %s ORDER BY id FOR UPDATE'), 1)
        message = self.env['mail.message'].sudo().browse(message_id)
        native_message = message.browse(native_id)
        self.assertEqual(self._messages(self.twin) - before, message)
        self.assertEqual(message.author_id, native_message.author_id)
        self.assertEqual(message.author_id, self.session_user.partner_id)
        self.assertIn(request['feedback'], message.body)
        self.assertFalse(guarded.active)
        self.assertTrue(guarded.date_done)
        self.assertEqual(guarded.feedback, native.feedback)
        row = self._operation(envelope)
        self.assertEqual((row.outcome, row.res_ids), ('applied', {'mail.message': [message_id]}))

    @mute_logger('odoo.http')
    def test_guarded_feedback_does_not_commit_unlink_only_effects(self):
        live = self._activity(self.lead, self.session_user)
        orphan = self._activity(self.lead, self.session_user)
        writable_orphan = self._activity(self.lead, self.session_user)
        deleted = self.env['crm.lead'].with_context(_CONTEXT).create({'name': 'Removed parent'})
        deleted.sudo().unlink()
        orphans = orphan | writable_orphan
        orphans.flush_recordset()
        # ORM lead deletion also removes its activities, so prepare the orphans directly.
        self.env.cr.execute(SQL('UPDATE mail_activity SET res_id = %s WHERE id IN %s', deleted.id, tuple(orphans.ids)))
        orphans.invalidate_recordset(['res_id'])
        self.env['ir.access'].sudo().create({
            'name': 'Prevent writes to feedback fixtures',
            'model_id': self.env['ir.model']._get_id('mail.activity'),
            'operation': 'u',
            'domain': repr([('id', 'not in', (live | orphan).ids)]),
        })
        before = self._messages(self.lead)
        for activity, code, reason, targets, can_write in (
            (live, 'AccessError', 'target', None, False),
            (orphan, 'MissingError', 'business', {}, False),
            (writable_orphan, 'MissingError', 'business', {}, True),
        ):
            with self.subTest(reason=reason, can_write=can_write):
                self.assertEqual(activity.with_user(self.session_user).has_access('write'), can_write)
                self.assertTrue(activity.with_user(self.session_user).has_access('unlink'))
                envelope = self._envelope()
                args = [activity.ids]

                def send(attempt=envelope):
                    return self._dataset('action_feedback', args, attempt, model='mail.activity', feedback='Work complete')

                if self._untraced_refusal(self.ready, 'mail.activity.action_feedback', envelope, send,
                                          lambda: self._activity_effects(activity, self.lead)):
                    continue
                snapshots = self._activity_effects(activity, self.lead)
                with self.assertLogs(_GUARD) as logs:
                    response, row, ledger = self._recorded_rejection(envelope, send)
                self.assertEqual([record.event for record in logs.records], [f'rejected:{code}'])
                self.assertEqual((row['outcome'], row['rejection_code'], row['res_ids']), ('rejected', code, targets))
                with patch.object(offline._Operation, 'execute') as execute:
                    retry = send(dict(envelope, resend=True))
                execute.assert_not_called()
                for reply, replay in ((response, False), (retry, True)):
                    error = self._error(reply, f'odoo.exceptions.{code}')
                    self.assertEqual(error['context'], {'crm_offline_rejection': reason, 'offline_refusal': {
                        'key': envelope['op'], 'code': code, 'replay': replay,
                    }})
                    self.assertFalse(error['debug'])
                self.assertEqual(self._operation(envelope), ledger)
                self.assertEqual(ledger.duplicate_count, 0)
                self.assertEqual(self._activity_effects(activity, self.lead), snapshots)
                self.assertEqual(self._result(self._dataset('web_read', args, model='mail.activity',
                                                            specification={'active': {}, 'res_id': {}})),
                                 [{'id': activity.id, 'active': True, 'res_id': activity.res_id}])
        if 'mail.activity.action_feedback' not in self.ready['unsafe_paths']:
            metric = offline._prometheus_text(self.env['crm.offline.operation'].sudo()._get_offline_metric_samples())
            self.assertCountEqual([line for line in metric.splitlines() if line.startswith('crm_offline_rejected_24h')], [
                'crm_offline_rejected_24h{code="AccessError"} 1',
                'crm_offline_rejected_24h{code="MissingError"} 2',
            ])
        self.assertEqual(self._messages(self.lead), before)

    @mute_logger('odoo.http')
    def test_guarded_feedback_keeps_related_failures_business(self):
        activity = self._activity(self.lead, self.session_user)
        self.assertTrue(activity.with_user(self.session_user).with_context(self.context).has_access('write'))
        before = self._activity_effects(activity, self.lead)
        native_call = dataset.call_kw
        refusal = 'Related record unavailable'
        for error_type in (AccessError, MissingError):
            with self.subTest(error=error_type.__name__):
                envelope = self._envelope()

                def send():
                    return self._dataset('action_feedback', [activity.ids], envelope, model='mail.activity')

                if self._untraced_refusal(self.ready, 'mail.activity.action_feedback', envelope, send,
                                          lambda: self._activity_effects(activity, self.lead)):
                    continue

                def fail_after_feedback(*args, **kwargs):
                    self.assertTrue(native_call(*args, **kwargs))
                    raise error_type(refusal)

                with patch.object(dataset, 'call_kw', side_effect=fail_after_feedback):
                    error = self._error(send(), f'odoo.exceptions.{error_type.__name__}')
                self.assertEqual(error['context'], {'crm_offline_rejection': 'business', 'offline_refusal': {
                    'key': envelope['op'], 'code': error_type.__name__, 'replay': False,
                }})
                self.assertEqual(self._activity_effects(activity, self.lead), before)

    @mute_logger('odoo.http')
    def test_hidden_targets_cannot_be_changed_or_disclosed(self):
        lead_name = 'HiddenOfflineLeadSentinel4218'
        activity_summary = 'HiddenOfflineActivitySentinel6793'
        activity = self._activity(self.twin, self.other_user)
        activity.sudo().summary = activity_summary
        self.twin.sudo().write({'name': lead_name, 'user_id': self.other_user.id})
        deleted_lead = self.env['crm.lead'].with_context(_CONTEXT).create({'name': 'Deleted target'})
        deleted_activity = self._activity(deleted_lead, self.session_user)
        deleted_lead.sudo().unlink()
        self.env.cr.flush()
        self.assertFalse(deleted_activity.exists())
        self.assertFalse(activity.with_user(self.session_user).with_context(self.context).has_access('write'))
        messages = self._messages(self.twin)
        requests = (
            ('delete', 'crm.lead.web_unlink', lambda target, envelope: self._dataset('web_unlink', [target.ids], envelope),
             self.twin, deleted_lead, 'odoo.exceptions.AccessError', 'target'),
            ('note', 'crm.lead.message_post', lambda target, envelope: self._note(envelope, lead=target),
             self.twin, deleted_lead, 'werkzeug.exceptions.NotFound', 'note'),
            ('feedback', 'mail.activity.action_feedback',
             lambda target, envelope: self._dataset('action_feedback', [target.ids], envelope, model='mail.activity'),
             activity, deleted_activity, 'odoo.exceptions.AccessError', 'target'),
        )
        for operation, path, send, hidden, deleted, name, reason in requests:
            with self.subTest(operation=operation):
                replies = []
                for target in (hidden, deleted):
                    envelope = self._envelope()
                    response = self._untraced_refusal(
                        self.ready, path, envelope, lambda: send(target, envelope),
                        lambda: self._activity_effects(activity | deleted_activity, self.twin | deleted_lead),
                    )
                    if response is None:
                        response = send(target, envelope)
                        error = self._error(response, name)
                        self.assertEqual(error['arguments'], [])
                        self.assertEqual(error['context'], {'crm_offline_rejection': reason, 'offline_refusal': {
                            'key': envelope['op'], 'code': name.rsplit('.', 1)[1], 'replay': False,
                        }})
                    error = response['error']['data']
                    self.assertEqual(error['debug'], '')
                    wire = json.dumps(response['error'])
                    self.assertNotIn(lead_name, wire)
                    self.assertNotIn(activity_summary, wire)
                    self.assertIs(type(error['timestamp']), int)
                    comparable = dict(response['error'], data=dict(error, timestamp=0))
                    replies.append(json.dumps(comparable).replace(envelope['op'], '<operation key>'))
                self.assertEqual(*replies)
        self.assertEqual(self.twin.sudo().name, lead_name)
        self.assertTrue(activity.active)
        self.assertEqual(activity.sudo().summary, activity_summary)
        self.assertEqual(self._messages(self.twin), messages)

    @_requires_paths('crm.lead.web_save')
    def test_delayed_edits_win_and_tag_deltas_merge(self):
        old, new, concurrent = self.tags
        self.lead.sudo().tag_ids = old
        envelope = self._envelope()
        self._sign_in(self.other_user)
        self._result(self._save(None, {
            'name': 'Concurrent edit', 'expected_revenue': 42, 'priority': '3', 'tag_ids': [Command.link(concurrent.id)],
        }))
        self._sign_in(self._test_user)
        values = {'name': 'Rep edit', 'expected_revenue': 99, 'tag_ids': [Command.unlink(old.id), Command.link(new.id)]}
        self._result(self._save(envelope, values))
        self._receipt(self._save(dict(envelope, resend=True), values), envelope, {'crm.lead': self.lead.ids})
        self.assertEqual(self.lead.name, 'Rep edit')
        self.assertEqual(self.lead.expected_revenue, 99)
        self.assertEqual(self.lead.priority, '3')
        self.assertEqual(self.lead.tag_ids, new | concurrent)
        self.assertCountEqual(self._tracking(self.lead, 'expected_revenue').mapped('author_id').ids,
                              (self.other_user.partner_id | self.session_user.partner_id).ids)

    @_requires_paths('crm.lead.web_save')
    @mute_logger('odoo.http')
    def test_augmented_fields_sync_only_when_partner_comparison_is_available(self):
        values = {'email_from': 'lead@example.test', 'phone': '12345678'}
        partner = self.env['res.partner'].create({'name': 'Partner to synchronize'})
        self.lead.write({'partner_id': partner.id, **values})
        for available in (('partner_email', 'partner_phone'), ('partner_phone',)):
            with self.subTest(available=available):
                partner.write({'email': False, 'phone': False})
                self.assertTrue(self.lead.partner_email_update and self.lead.partner_phone_update)
                expect = {'partner_id': partner.id, **values, **dict.fromkeys(available, '')}
                envelope = self._envelope(expect=expect)
                self._result(self._save(envelope, {'name': 'Other edit', **values}))
                self.assertEqual(partner.email, values['email_from'] if 'partner_email' in available else False)
                self.assertEqual(partner.phone, values['phone'])

    @_requires_paths('crm.lead.web_save')
    def test_augmented_fields_do_not_overwrite_new_partner_data(self):
        partners = self.env['res.partner'].sudo().create([
            {'name': 'Original contact', 'email': 'original@example.test', 'phone': '12345678'},
            {'name': 'New contact', 'email': 'new@example.test', 'phone': '23456789'},
        ])
        for changed, resend in (('partner_id', False), ('lead_email', True), ('partner_email', False), ('partner_access', True)):
            with self.subTest(changed=changed, resend=resend), self.env.cr.savepoint():
                partner, replacement = partners
                self.lead.sudo().partner_id = partner
                expect = {
                    'partner_id': partner.id, 'email_from': self.lead.email_from or '', 'phone': self.lead.phone or '',
                    'partner_email': partner.email, 'partner_phone': partner.phone,
                }
                envelope = self._envelope(expect=expect, resend=resend)
                second_session = self.lead.with_user(self.other_user).with_context(self.context)
                if changed == 'partner_id':
                    second_session.partner_id = replacement
                elif changed == 'lead_email':
                    second_session.email_from = False
                    self.assertEqual(partner.email, expect['partner_email'])
                elif changed == 'partner_email':
                    partner.with_user(self.other_user).email = f"Contact <{expect['partner_email']}>"
                    self.assertEqual(self.lead.email_from, expect['email_from'])
                else:
                    partner.company_id = self.other_company
                    self.assertFalse(partner.with_user(self.session_user).with_context(self.context).has_access('read'))
                self.env.flush_all()
                actual = self.lead.sudo()
                target = actual.partner_id
                retained_email, retained_phone = target.email, target.phone
                retained_lead_email, retained_lead_phone = actual.email_from, actual.phone
                values = {'name': f'Edited {changed}', 'email_from': 'augmented@example.test', 'phone': '45678901'}
                edited_phone = changed in ('lead_email', 'partner_email')
                if edited_phone:
                    envelope['expect'].pop('phone')
                self._result(self._save(envelope, values))
                self._receipt(self._save(dict(envelope, resend=True), values), envelope, {'crm.lead': self.lead.ids})
                self.assertEqual(actual.name, values['name'])
                self.assertEqual(target.email, retained_email)
                self.assertEqual(actual.email_from, retained_lead_email)
                self.assertEqual(target.phone, values['phone'] if edited_phone else retained_phone)
                self.assertEqual(actual.phone, values['phone'] if edited_phone else retained_lead_phone)
                self.lead.sudo().partner_id = False
                partner.write({'company_id': False, 'email': 'original@example.test', 'phone': '12345678'})


@tagged('post_install', '-at_install')
class TestCrmOfflineDeletedActivity(BaseCommon):
    _test_user_groups = ('sales_team.group_sale_salesman',)

    def test_deleted_activity_has_durable_refusal(self):
        controller = offline.CrmOfflineDataSet()
        with self.debug_mode():
            http = request.env['ir.http']
            request.env = http.with_context(host_id=http._get_host_id_from_domain(request.httprequest.host)).env
            ready = controller.offline_ready(owner=f'{self.env.cr.dbname}:{self.env.uid}')
        self.assertNotIn('mail.activity.action_feedback', ready['unsafe_paths'])
        lead = self.env['crm.lead'].create({'name': 'Opportunity with canceled activity', 'user_id': self.env.uid})
        activity = self.env['mail.activity'].create({
            'res_model_id': self.env['ir.model']._get_id('crm.lead'), 'res_id': lead.id,
            'activity_type_id': self.env.ref('mail.mail_activity_data_todo').id, 'user_id': self.env.uid,
        })
        args = [activity.ids]
        activity.unlink()
        messages = self.env['mail.message'].sudo()
        domain = [('model', '=', 'crm.lead'), ('res_id', '=', lead.id)]
        before = messages.search(domain)
        key = str(uuid4())
        envelope = {
            'v': ready['v'], 'ready': ready['registry_hash'], 'owner': f'{self.env.cr.dbname}:{self.env.uid}',
            'op': key, 'journal': str(uuid4()), 'seq': 1, 'settled': 0, 'time': 0, 'intake': 'offline',
            'trace': {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]},
        }
        ledger = self.env['crm.offline.operation'].sudo()
        kwargs = {'feedback': 'Work complete', 'context': dict(self.env.context)}
        with self.registry_test_mode(), self.debug_mode(), self.assertLogs(_GUARD, level='INFO') as logs:
            for resend in (False, True):
                with self.subTest(resend=resend):
                    with TestCase.assertRaises(self, MissingError) as caught:
                        controller.offline_call_kw('mail.activity', 'action_feedback', args, kwargs,
                                                   offline=dict(envelope, resend=resend))
                    self.assertEqual(caught.exception._crm_offline_rejection, 'target')
                    self.assertEqual(caught.exception._crm_offline_proof, {
                        'key': key, 'code': 'MissingError', 'replay': resend,
                    })
                    row = ledger.search([('key', '=', key)])
                    self.assertEqual(len(row), 1)
                    self.assertEqual((row.outcome, row.rejection_code, row.duplicate_count), ('rejected', 'MissingError', 0))
                    self.assertIs(row.res_ids, False)
        original, replay = logs.records
        self.assertEqual(original.event, 'rejected:MissingError')
        self.assertFalse(hasattr(original, 'replay'))
        self.assertEqual(replay.event, 'rejected:MissingError')
        self.assertIs(replay.replay, True)
        self.assertEqual(replay.rejection_class, 'MissingError')
        self.assertFalse(activity.exists())
        self.assertEqual(messages.search(domain), before)
