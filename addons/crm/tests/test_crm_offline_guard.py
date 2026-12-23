# Part of Odoo. See LICENSE file for full copyright and licensing details.

import json
from contextlib import nullcontext
from copy import deepcopy
from datetime import datetime
from functools import wraps
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from odoo import Command
from odoo.exceptions import MissingError, UserError, ValidationError
from odoo.tests import HttpCase, tagged
from odoo.tests.common import new_test_user
from odoo.tools import mute_logger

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


def _allow_create_fixture_extensions(test):
    @wraps(test)
    def run(self, *args, **kwargs):
        extensions = {name for name in ('sms', 'account', 'account_edi_ubl_cii') if self._module_installed(name)}
        if not extensions:
            return test(self, *args, **kwargs)
        with patch.object(offline, '_allowed_modules', return_value=offline._allowed_modules() | extensions):
            return test(self, *args, **kwargs)
    return run


@tagged('post_install', '-at_install')
class TestCrmOfflineGuard(BaseCommon, HttpCase):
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
        self.ready = self._result(self._rpc('/crm/offline/ready', {}))
        self.assertTrue(self.ready['ready'])
        self.registry_hash = self.ready['registry_hash']
        self.context = dict(_CONTEXT, allowed_company_ids=[self.company.id])
        test = getattr(self, self._testMethodName)
        blocked = set(self.ready['unsafe_paths']).intersection(getattr(test, '_required_paths', ()))
        if blocked and self._module_installed('sms'):
            self.skipTest(f'This fixture has SMS and refuses: {", ".join(sorted(blocked))}')
        self.assertFalse(blocked, f'Expected eligible paths: {blocked}')

    def _module_installed(self, name):
        return bool(self.env['ir.module.module'].sudo().search_count([('name', '=', name), ('state', '=', 'installed')]))

    def _sign_in(self, user):
        login = user.sudo().login
        self.authenticate(login, login)
        self.session_user = user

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

    def _use_stock_stage_tracking(self):
        for model in type(self.lead).__mro__:
            if model.__module__ != 'odoo.addons.sms.models.mail_thread':
                continue
            for name in ('message_post', '_notify_thread'):
                if name in model.__dict__:
                    self.addCleanup(setattr, model, name, model.__dict__[name])
                    delattr(model, name)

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

    @_requires_paths('crm.lead.web_save')
    def test_guard_preserves_stage_onchange_values_and_receipt(self):
        self._use_stock_stage_tracking()
        self._seed_stage_scoring()
        for manual in (False, True):
            with self.subTest(manual=manual):
                (self.lead | self.twin).sudo().write({
                    'stage_id': self.stage.id, 'probability': 17, 'automated_probability': 18 if manual else 17,
                })
                values = self._stage_onchange_values(self.lead, manual=manual)
                self.assertEqual(values, self._stage_onchange_values(self.twin, manual=manual))
                kwargs = {'context': self.context, 'specification': {
                    'stage_id': {}, 'probability': {}, 'automated_probability': {},
                }}
                self._result(self._unkeyed('/web/dataset/call_kw/crm.lead/web_save', {
                    'model': 'crm.lead', 'method': 'web_save', 'args': [self.twin.ids, values], 'kwargs': kwargs,
                }))
                envelope = self._envelope(intake='online')
                self._result(self._save(envelope, values, **kwargs))
                fields = kwargs['specification']
                guarded, ordinary = (record.read(list(fields))[0] for record in (self.lead, self.twin))
                self.assertEqual({field: guarded[field] for field in fields}, {field: ordinary[field] for field in fields})
                self.assertEqual(self.lead.probability, values.get('probability', 17))
                self.assertEqual(self.lead.automated_probability, values['automated_probability'])
                self._receipt(self._save(dict(envelope, resend=True), values), envelope, {'crm.lead': self.lead.ids})

    @_requires_paths('crm.lead.web_save')
    @mute_logger('odoo.http')
    def test_guard_refuses_unproven_stage_computes(self):
        self._use_stock_stage_tracking()
        self._seed_stage_scoring()
        self.lead.sudo().write({'probability': 17, 'automated_probability': 17})
        values = self._stage_onchange_values(self.lead)
        for intake, payload, code in (
            ('online', dict(values, probability=0 if values['probability'] else 100), 'unsupported'),
            ('online', dict(values, automated_probability=0 if values['automated_probability'] else 100), 'unsupported'),
            ('online', {'probability': values['probability']}, 'unsupported'),
            ('offline', values, 'onchange'),
        ):
            with self.subTest(intake=intake, payload=payload):
                envelope = self._envelope(intake=intake)
                self._error(self._save(envelope, payload), f'{_GUARD}.OfflineOperationRefused', code)
                self.assertNotEqual(self._operation(envelope).outcome, 'applied')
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
        self._receipt(self._save(dict(applied, resend=True), values, specification=[]),
                      applied, {'crm.lead': self.lead.ids})
        later = self._envelope(settled=applied['seq'])
        self._result(self._save(later, {'name': 'Later change'}))
        self._operation(applied).unlink()
        self._error(self._save(applied, values, specification=[]), f'{_GUARD}.OfflineOperationRefused', 'stale')
        self.assertEqual(self.lead.name, 'Later change')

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
            ready = self._result(self._rpc('/crm/offline/ready', {}))
            self.assertIn('name', ready['onchange_fields'])
            self._error(self._save(envelope, {'name': 'Not applied'}), f'{_GUARD}.OfflineOperationRefused', 'onchange')
            self.assertEqual(self.lead.name, frozen)
            self._result(self._save(self._envelope(intake='online'), {'name': 'Online edit'}))
        self.assertEqual(self.lead.name, 'Online edit')

        def unsafe_write(record, values):
            self.fail('The guard called an ineligible write.')

        unsafe_write.__module__ = 'odoo.addons.external_sales.models.crm_lead'
        with patch.object(lead_model, 'write', unsafe_write):
            ready = self._result(self._rpc('/crm/offline/ready', {}))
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

        for intake, resend, fenced in (('online', False, True), ('offline', False, True),
                                       ('online', True, True), ('online', False, False)):
            with self.subTest(intake=intake, resend=resend, fenced=fenced):
                envelope = self._envelope(intake=intake, resend=resend)
                error = UnlinkBlockedError('Blocking record name') if fenced else RuntimeError('Unexpected failure')
                error.context = {
                    'archivable': True, 'model_name': 'Blocking model', 'res_model': 'crm.lead',
                    'res_ids': self.lead.ids, 'blocked_ids': self.lead.ids, 'private': 'Not part of the delete dialog',
                }

                def refuse(records):
                    raise error

                with (patch.object(lead_type, 'web_unlink', refuse),
                      patch.object(offline._Operation, 'insert', observe_rejection)):
                    response = self._dataset('web_unlink', args, envelope)
                    self.assertEqual(response['error']['code'], 0)
                    reply = self._error(response, f'{type(error).__module__}.{type(error).__name__}')
                immediate = fenced and intake == 'online' and not resend
                self.assertEqual(reply['arguments'], [str(error)] if immediate else [])
                expected_context = {key: value for key, value in error.context.items() if key != 'private'} if immediate else {}
                self.assertEqual({key: value for key, value in reply['context'].items()
                                  if key not in ('offline_refusal', 'crm_offline_rejection')}, expected_context)
                self.assertFalse(reply['debug'])
                self.assertTrue(self.lead.exists())
                repeated = dict(envelope, resend=True)
                if fenced:
                    self.assertEqual(reply['context']['offline_refusal'], {
                        'key': envelope['op'], 'code': 'ValidationError', 'replay': False,
                    })
                    [row] = recorded
                    recorded.clear()
                    self.assertEqual((row['outcome'], row['rejection_code']), ('rejected', 'ValidationError'))
                    # HttpCase rolls back the nested cursor with the HTTP failure.
                    self.assertFalse(self._operation(envelope))
                    self.env['crm.offline.operation'].sudo().create({
                        **{field: value for field, value in row.items() if field != 'id'}, 'key': envelope['op'],
                    })
                    replay = self._error(self._dataset('web_unlink', args, repeated), 'odoo.exceptions.ValidationError')
                    self.assertEqual(replay['arguments'], [])
                    self.assertEqual(replay['context'], {'crm_offline_rejection': 'business', 'offline_refusal': {
                        'key': envelope['op'], 'code': 'ValidationError', 'replay': True,
                    }})
                    self.assertTrue(self.lead.exists())
                else:
                    self.assertNotIn('offline_refusal', reply['context'])
                    self.assertFalse(self._operation(envelope))
                    self.assertIs(self._result(self._dataset('web_unlink', args, repeated)), True)
                    self.assertFalse(self.lead.exists())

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
                        operation = SimpleNamespace(env=env, path=path, method='web_save', args=[ids, values])
                        self.assertEqual(offline._unsafe_intent(operation), conflicts or (configured and notifies))

    @mute_logger('odoo.http')
    def test_sms_registry_refuses_notifying_paths(self):
        if not self._module_installed('sms'):
            self.skipTest('The SMS message_post wrapper is not installed.')
        activity = self._activity(self.lead, self.session_user)
        before = self._messages(self.lead)
        for path, dispatch in (
            ('crm.lead.message_post', self._note),
            ('mail.activity.action_feedback', lambda envelope: self._dataset(
                'action_feedback', [activity.ids], envelope, model='mail.activity', feedback='Not posted',
            )),
        ):
            with self.subTest(path=path):
                self.assertIn(path, self.ready['unsafe_paths'])
                self._error(dispatch(self._envelope()), f'{_GUARD}.OfflineOperationRefused', 'unsafe')
        for intake in ('online', 'offline'):
            with self.subTest(intake=intake):
                self._error(self._save(self._envelope(intake=intake), {'stage_id': self.next_stage.id}),
                            f'{_GUARD}.OfflineOperationRefused', 'unsafe')
        self._seed_stage_scoring()
        self.lead.sudo().write({'probability': 17, 'automated_probability': 17})
        values = self._stage_onchange_values(self.lead)
        for intake, code in (('online', 'unsafe'), ('offline', 'onchange')):
            with self.subTest(intake=intake):
                self._error(self._save(self._envelope(intake=intake), values),
                            f'{_GUARD}.OfflineOperationRefused', code)
        self.assertEqual(self.lead.stage_id, self.stage)
        self.assertEqual(self._messages(self.lead), before)
        self.assertTrue(activity.active)
        self._result(self._note())

        values = {'name': 'Unsafe SMS create'}
        context = dict(self.context, default_type='opportunity', default_team_id=self.team.id)
        self._error(self._save(self._envelope(), values, lead=self.env['crm.lead'], context=context),
                    f'{_GUARD}.OfflineOperationRefused', 'unsafe')
        self.assertFalse(self.env['crm.lead'].sudo().search_count([('name', '=', values['name'])]))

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

    @_requires_paths('crm.lead.web_save')
    @_allow_create_fixture_extensions
    @mute_logger('odoo.http')
    def test_retry_keeps_intent_and_filters_created_id(self):
        envelope = self._envelope()
        lead_model = self.env['crm.lead']
        values = {'name': 'Guarded new opportunity', 'expected_revenue': 80}
        context = dict(self.context, default_type='opportunity', default_team_id=self.team.id)
        options = {'context': context, 'specification': {'name': {}}, 'next_id': self.twin.id}
        native_call_kw = dataset.call_kw
        calls = []

        def record_call(model, method, args, kwargs):
            calls.append((model._name, method, deepcopy(args), deepcopy(kwargs)))
            return native_call_kw(model, method, args, kwargs)

        with patch.object(dataset, 'call_kw', side_effect=record_call):
            result = self._result(self._save(envelope, values, lead=lead_model, **options))
        self.assertEqual(calls, [('crm.lead', 'web_save', [[], values], options)])
        self.assertEqual(result, [{'id': self.twin.id, 'name': self.twin.name}])
        created = lead_model.search([('name', '=', values['name'])])
        self.assertEqual(len(created), 1)
        self.assertNotEqual(created, self.twin)
        self.assertEqual(created.type, 'opportunity')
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

    @_requires_paths('crm.lead.web_save', 'crm.lead.web_save_multi')
    def test_form_edits_and_stage_moves_match_online(self):
        initial_messages = self._messages(self.lead | self.twin)
        old_stage_date = datetime(2000, 1, 1)
        (self.lead | self.twin).sudo().date_last_stage_update = old_stage_date
        contacts = self.env['res.partner'].sudo().create([{'name': 'Offline contact'}, {'name': 'Online contact'}])
        self.lead.sudo().partner_id, self.twin.sudo().partner_id = contacts
        stage_values = {'stage_id': self.next_stage.id}
        edit_values = {
            'name': 'Edited', 'priority': '2', 'expected_revenue': 125,
            'email_from': 'rep@example.test', 'phone': '0123456789', 'tag_ids': [Command.link(self.tags[0].id)],
        }
        for values in (stage_values, edit_values):
            with self.subTest(fields=tuple(values)):
                envelope = self._envelope()
                result = self._result(self._save(envelope, values, specification={'priority': {}, 'expected_revenue': {}}))
                baseline = self._result(self._save(
                    None, values, lead=self.twin, specification={'priority': {}, 'expected_revenue': {}},
                ))
                self.assertEqual(result, [dict(baseline[0], id=self.lead.id)])
                self._receipt(self._save(envelope, values), envelope, {'crm.lead': self.lead.ids})
        self.assertEqual(self.lead.stage_id, self.next_stage)
        self.assertGreater(self.lead.date_last_stage_update, old_stage_date)
        self.assertEqual(self.lead.name, self.twin.name)
        self.assertEqual(self.lead.tag_ids, self.twin.tag_ids)
        self.assertEqual(contacts.mapped('email'), [edit_values['email_from']] * 2)
        self.assertEqual(contacts.mapped('phone'), [edit_values['phone']] * 2)
        for field in ('stage_id', 'expected_revenue'):
            messages = self._tracking(self.lead, field) - initial_messages
            self.assertEqual(len(messages), 1)
            self.assertEqual(messages.author_id.id, self._test_user.partner_id.id)

        leads = self.lead | self.twin
        for method, values, stages in (
            ('web_save', {'stage_id': self.stage.id}, [self.stage.id, self.stage.id]),
            ('web_save_multi', [{'stage_id': self.next_stage.id}, {'stage_id': self.won_stage.id}],
             [self.next_stage.id, self.won_stage.id]),
        ):
            with self.subTest(method=method):
                envelope = self._envelope()
                args = [leads.ids, values]
                before = self._messages(leads)
                with patch.object(dataset, 'call_kw', wraps=dataset.call_kw) as parent:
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
        envelope = self._envelope()
        self._result(self._save(envelope, {'user_id': False}))
        self._receipt(self._save(envelope, {'user_id': False}), envelope, {'crm.lead': self.lead.ids})
        self.assertFalse(self.lead.date_open)
        envelope = self._envelope()
        self._result(self._save(envelope, {'user_id': self.session_user.id}))
        self._receipt(self._save(envelope, {'user_id': self.session_user.id}), envelope, {'crm.lead': self.lead.ids})
        self.assertEqual(self.lead.user_id, self.session_user)
        self.assertGreater(self.lead.date_open, old_stage_date)

    @_allow_create_fixture_extensions
    def _save_create_fixture(self, envelope, values, **kwargs):
        return self._save(envelope, values, lead=self.env['crm.lead'], **kwargs)

    def _assert_quick_create_refused(self, envelope, values, hook, **kwargs):
        model, method, module = hook
        cls = self.env.registry[model]
        allowed = offline._allowed_modules()
        source = next((
            origin for base in cls.__mro__
            if method in base.__dict__ and (origin := base.__dict__.get('_module')) and origin not in allowed
        ), None)
        self.assertEqual(source, module)
        leads = self.env['crm.lead']
        with patch.object(offline, '_untrusted_method', wraps=offline._untrusted_method) as check:
            error = self._error(self._save(envelope, values, lead=leads, **kwargs),
                                f'{_GUARD}.OfflineOperationRefused', 'unsafe')
        self.assertEqual(check.call_args.args[:2], (cls, method))
        self.assertEqual(error['context']['offline_refusal'], {'key': envelope['op'], 'code': 'unsafe', 'replay': False})
        self.assertFalse(self._operation(envelope).filtered(lambda operation: operation.outcome != 'rejected'))
        self.assertFalse(leads.sudo().search_count([('name', '=', values['name'])]))

    def test_quick_create_reparents_attachment(self):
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
        values = {'name': 'Quick opportunity', 'priority': '1'}
        options = {'context': context, 'specification': {'name': {}}}
        if self._module_installed('account'):
            self._assert_quick_create_refused(envelope, values, ('ir.attachment', 'write', 'account'), **options)
            self.assertEqual(attachment.res_model, 'crm.lead')
            self.assertFalse(attachment.res_id)
            if cron:
                self.assertEqual(triggers.search(enrichment), before)
            return
        [result] = self._result(self._save_create_fixture(envelope, values, **options))
        created = lead_model.browse(result['id'])
        self.assertEqual(result['name'], values['name'])
        self.assertEqual(created.stage_id, self.next_stage)
        self.assertEqual(created.type, 'opportunity')
        self.assertEqual(attachment.res_model, 'crm.lead')
        self.assertEqual(attachment.res_id, created.id)
        if cron:
            after = triggers.search(enrichment) - before
            self.assertEqual(len(after), 1)
        self._receipt(self._save_create_fixture(envelope, values, context=context), envelope, {'crm.lead': created.ids})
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
        if self._module_installed('website_sale'):
            self._assert_quick_create_refused(envelope, values, ('res.partner', 'write', 'website_sale'), context=context)
            self.assertEqual(trigger.search(domain), before)
            return
        if self._module_installed('sms'):
            self.assertIn('crm.lead.web_save:create', self.ready['unsafe_paths'])
            self._error(self._save(envelope, values, lead=self.env['crm.lead'], context=context),
                        f'{_GUARD}.OfflineOperationRefused', 'unsafe')
            self.assertFalse(self._operation(envelope).filtered(lambda operation: operation.outcome != 'rejected'))
            self.assertFalse(self.env['crm.lead'].sudo().search_count([('name', '=', values['name'])]))
            self.assertEqual(trigger.search(domain), before)
            return
        [created] = self._result(self._save_create_fixture(envelope, values, context=context))
        after = trigger.search(domain) - before
        self.assertEqual(len(after), 1)
        self._receipt(self._save_create_fixture(envelope, values, context=context), envelope, {'crm.lead': [created['id']]})
        self.assertEqual(trigger.search(domain) - before, after)

    @_requires_paths('crm.lead.web_unlink', 'crm.lead.message_post')
    @mute_logger('odoo.http')
    def test_delete_detaches_meetings_and_stale_targets_refuse(self):
        self._sign_in(self.other_user)
        meeting = self.env['calendar.event'].sudo().create({
            'name': 'CRM meeting', 'start': '2026-02-01 09:00:00', 'stop': '2026-02-01 09:30:00',
            'res_model_id': self.env['ir.model']._get_id('crm.lead'), 'res_id': self.lead.id,
            'user_id': self.other_user.id,
        })
        envelope = self._envelope()
        self.assertIs(self._result(self._dataset('web_unlink', [self.lead.ids], envelope)), True)
        self._receipt(self._dataset('web_unlink', [self.lead.ids], envelope), envelope, {'crm.lead': []}, withheld=True)
        self.assertFalse(self.lead.exists())
        self.assertTrue(meeting.exists())
        self.assertFalse(meeting.res_id or meeting.res_model_id)
        self._error(self._dataset('web_unlink', [self.lead.ids], self._envelope()), 'odoo.exceptions.MissingError')
        self._error(self._note(self._envelope()), 'werkzeug.exceptions.NotFound')
        self.twin.sudo().write({'team_id': False, 'company_id': self.other_company.id})
        self.assertEqual(self.twin.sudo().company_id, self.other_company)
        self._error(self._dataset('web_unlink', [self.twin.ids], self._envelope()), 'odoo.exceptions.AccessError')
        self.assertTrue(self.twin.exists())

    def _assert_state_action(self, lead, method, *, outcome, first_result, button=False):
        envelope = self._envelope()
        args = [lead.ids]
        before = (self._messages(lead), self._score('won_count'), self._score('lost_count'))
        with patch.object(dataset, 'call_kw', wraps=dataset.call_kw) as parent:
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

    def _score(self, metric):
        return sum(self.env['crm.lead.scoring.frequency'].sudo().search([
            ('team_id', '=', self.team.id), ('variable', '=', 'stage_id'),
        ]).mapped(metric))

    @_requires_paths(
        'crm.lead.action_set_won_rainbowman', 'crm.lead.action_restore',
        'crm.lead.action_archive', 'crm.lead.action_unarchive',
    )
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
        self._assert_state_action(self.lead, won, outcome='applied', first_result=baseline, button=True)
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
        self._error(self._dataset(won, [self.twin.ids], self._envelope(), button=True),
                    f'{_GUARD}.OfflineOperationRefused', 'state')
        self.assertEqual(self.twin.stage_id, self.stage)
        self.twin.sudo().action_set_lost(lost_reason_id=self.reason.id)
        self._assert_state_action(self.twin, restore, outcome='applied', first_result=False, button=True)
        self.assertTrue(self.twin.active)
        self.assertFalse(self.twin.lost_reason_id)
        self.assertEqual(self.twin.probability, self.twin.automated_probability)
        for method, active in (('action_archive', False), ('action_unarchive', True)):
            with self.subTest(method=method):
                self._assert_state_action(self.twin, method, outcome='applied', first_result=None)
                self._assert_state_action(self.twin, method, outcome='noop', first_result=None)
                self.assertEqual(self.twin.active, active)
        self.twin.sudo().write({'type': 'opportunity', 'user_id': False})
        self.assertEqual(self.twin.won_status, 'pending')
        self._assert_state_action(self.twin, won, outcome='applied', first_result=False, button=True)
        self.assertEqual(self.twin.won_status, 'won')

    @_requires_paths('crm.lead.action_set_lost')
    @mute_logger('odoo.http')
    def test_lost_records_closing_note_and_normalizes_lead_set(self):
        leads = self.lead | self.twin
        self.twin.sudo().action_set_lost()
        self.env.cr.flush()
        message_before = self._messages(leads)
        wizard = self.env['crm.lead.lost'].sudo()
        before = wizard.search_count([])
        envelope = self._envelope(intake='online')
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

    @_requires_paths('crm.lead.action_set_lost')
    @mute_logger('odoo.http')
    def test_lost_in_won_stage_matches_native_validation(self):
        envelope = self._envelope()
        self._sign_in(self.other_user)
        for lead in self.lead | self.twin:
            self._result(self._dataset('action_set_won_rainbowman', [lead.ids], button=True))
            self.assertEqual(lead.won_status, 'won')
        self._sign_in(self._test_user)
        wizard = self.env['crm.lead.lost'].create({
            'lead_ids': [Command.link(self.twin.id)], 'lost_reason_id': self.reason.id, 'lost_feedback': 'Budget moved',
        })
        self._error(self._dataset('action_lost_reason_apply', [wizard.ids], button=True,
                                 model=wizard._name), 'odoo.exceptions.ValidationError')
        self.assertEqual(self.twin.won_status, 'won')

        def move_out_of_won():
            self._sign_in(self.other_user)
            self._result(self._save(None, {'stage_id': self.next_stage.id}))
            self.assertEqual(self.lead.stage_id, self.next_stage)
            self.assertEqual(self.lead.won_status, 'pending')
            self._sign_in(self._test_user)

        self._assert_lost_refusal(envelope, ValidationError, before_replay=move_out_of_won)

    @_requires_paths('crm.lead.action_set_lost')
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

                injected = patch.object(wizard_type, 'action_lost_reason_apply', fail_after_apply)
                self._assert_lost_refusal(self._envelope(), error, injected=injected)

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

        # HttpCase rolls back the nested cursor with the HTTP failure.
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

    @_requires_paths('crm.lead.message_post', 'mail.activity.action_feedback')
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

    @_requires_paths('crm.lead.web_unlink', 'crm.lead.message_post', 'mail.activity.action_feedback')
    @mute_logger('odoo.http')
    def test_hidden_targets_cannot_be_changed_or_disclosed(self):
        lead_name = 'HiddenOfflineLeadSentinel4218'
        activity_summary = 'HiddenOfflineActivitySentinel6793'
        activity = self._activity(self.twin, self.other_user)
        activity.sudo().summary = activity_summary
        self.twin.sudo().write({'name': lead_name, 'user_id': self.other_user.id})
        self.env.cr.flush()
        self.assertFalse(activity.with_user(self.session_user).with_context(self.context).has_access('write'))
        messages = self._messages(self.twin)
        requests = (
            (self._dataset('web_unlink', [self.twin.ids], self._envelope()), 'odoo.exceptions.AccessError'),
            (self._note(self._envelope(), lead=self.twin), 'werkzeug.exceptions.NotFound'),
            (self._dataset('action_feedback', [activity.ids], self._envelope(), model='mail.activity'), 'odoo.exceptions.AccessError'),
        )
        for response, name in requests:
            with self.subTest(error=name):
                error = self._error(response, name)
                self.assertEqual(error['arguments'], [])
                self.assertEqual(error['debug'], '')
                wire = json.dumps(response)
                self.assertNotIn(lead_name, wire)
                self.assertNotIn(activity_summary, wire)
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
        account_installed = self._module_installed('account')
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
                retained_lead_email, retained_lead_phone, original_name = actual.email_from, actual.phone, actual.name
                values = {'name': f'Edited {changed}', 'email_from': 'augmented@example.test', 'phone': '45678901'}
                edited_phone = changed in ('lead_email', 'partner_email')
                if edited_phone:
                    envelope['expect'].pop('phone')
                response = self._save(envelope, values)
                if account_installed:
                    self._error(response, f'{_GUARD}.OfflineOperationRefused', 'unsafe')
                    self.assertEqual(actual.name, original_name)
                else:
                    self._result(response)
                    self._receipt(self._save(dict(envelope, resend=True), values), envelope, {'crm.lead': self.lead.ids})
                    self.assertEqual(actual.name, values['name'])
                phone_applied = edited_phone and not account_installed
                self.assertEqual(target.email, retained_email)
                self.assertEqual(actual.email_from, retained_lead_email)
                self.assertEqual(target.phone, values['phone'] if phone_applied else retained_phone)
                self.assertEqual(actual.phone, values['phone'] if phone_applied else retained_lead_phone)
                self.lead.sudo().partner_id = False
                partner.write({'company_id': False, 'email': 'original@example.test', 'phone': '12345678'})


@tagged('post_install', '-at_install')
class TestCrmOfflineDeletedActivity(BaseCommon):
    _test_user_groups = ('sales_team.group_sale_salesman',)

    def test_deleted_activity_has_durable_refusal(self):
        controller = offline.CrmOfflineDataSet()
        with self.debug_mode():
            ready = controller.offline_ready()
        if 'mail.activity.action_feedback' in ready['unsafe_paths']:
            self.skipTest('This registry does not support protected activity feedback.')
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
        self.assertEqual([record.event for record in logs.records], ['rejected:MissingError', 'replayed_rejection:MissingError'])
        self.assertEqual(messages.search(domain), before)
