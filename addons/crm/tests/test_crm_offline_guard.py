# Part of Odoo. See LICENSE file for full copyright and licensing details.

from datetime import datetime
from unittest.mock import patch
from uuid import uuid4

from odoo import Command
from odoo.exceptions import UserError, ValidationError
from odoo.tests import HttpCase, tagged
from odoo.tests.common import new_test_user
from odoo.tools import mute_logger

from odoo.addons.base.tests.common import BaseCommon
from odoo.addons.crm.controllers import offline

_GUARD = offline.__name__
_CONTEXT = {
    'mail_notify_force_send': False,
    'mail_create_nolog': True,
    'mail_create_nosubscribe': True,
}


def _with_eligible_paths(*paths):
    def decorate(test):
        test._eligible_paths = frozenset(paths)
        return test
    return decorate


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
        test = getattr(self, self._testMethodName)
        eligible_paths = getattr(test, '_eligible_paths', None)
        if eligible_paths:
            unsafe_paths = offline._unsafe_paths

            def unsafe_remaining_paths(env, paths):
                return unsafe_paths(env, (path for path in paths if f'{path[1]}.{path[2]}' not in eligible_paths))

            self.patch(offline, '_unsafe_paths', unsafe_remaining_paths)
        self._sign_in(self._test_user)
        ready = self._result(self._rpc('/crm/offline/ready', {}))
        self.assertTrue(ready['ready'])
        if eligible_paths:
            self.assertFalse(eligible_paths.intersection(ready['unsafe_paths']))
        self.registry_hash = ready['registry_hash']
        self.context = dict(_CONTEXT, allowed_company_ids=[self.company.id])

    def _sign_in(self, user):
        login = user.sudo().login
        self.authenticate(login, login)
        self.session_user = user

    def _rpc(self, url, params):
        response = self.url_open(url, json={'jsonrpc': '2.0', 'id': 1, 'method': 'call', 'params': params})
        self.assertEqual(response.status_code, 200)
        reply = response.json()
        self.env.invalidate_all()
        return reply

    def _result(self, response):
        self.assertNotIn('error', response)
        self.assertEqual(response['id'], 1)
        return response['result']

    def _error(self, response, name, code=None):
        self.assertNotIn('result', response)
        error = response['error']['data']
        self.assertEqual(error['name'], name)
        self.assertEqual(response['id'], None if name.startswith('odoo.http.session.') else 1)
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
                ('v', True), ('op', uuid4().hex), ('journal', str(uuid4()).upper()), ('owner', 'x' * 129),
                ('seq', 0), ('seq', 2147483648), ('seq', True), ('settled', -1), ('settled', 2147483647),
                ('time', -1), ('time', 253402300800000), ('time', 0.5), ('resend', 0), ('intake', 'pending'),
                ('ready', 'x' * 129), ('expect', {'partner_id': True}), ('expect', {'phone': 'x' * 255}),
                ('expect', dict.fromkeys(('phone', 'email_from', 'partner_email', 'partner_phone'), '\U0001f642' * 254)),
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
                self._error(self._dataset(method, args, envelope, **kwargs), f'{_GUARD}.OfflineOperationRefused', 'unsupported')
                self.assertFalse(self._operation(envelope))
        envelope = self._envelope()
        self._error(self._note(envelope, subtype='mail.mt_comment'), f'{_GUARD}.OfflineOperationRefused', 'unsupported')
        self.assertFalse(self._operation(envelope))
        self.assertEqual(self.lead.name, original)
        self.assertFalse(self.lead.tag_ids)
        self.assertEqual(self.lead.stage_id, self.stage)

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

    @_with_eligible_paths('crm.lead.web_save')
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

    @_with_eligible_paths('crm.lead.web_save')
    @mute_logger('odoo.http')
    def test_retry_keeps_intent_and_filters_created_id(self):
        envelope = self._envelope()
        lead_model = self.env['crm.lead']
        values = {'name': 'Guarded new opportunity', 'expected_revenue': 80}
        context = dict(self.context, default_type='opportunity', default_team_id=self.team.id)
        result = self._result(self._save(
            envelope, values, lead=lead_model, context=context, specification={'name': {}}, next_id=self.twin.id,
        ))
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

    @_with_eligible_paths('crm.lead.web_save')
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
        return self.env['mail.activity'].sudo().create({
            'res_model_id': self.env['ir.model']._get_id('crm.lead'), 'res_id': lead.id,
            'activity_type_id': self.env.ref('mail.mail_activity_data_todo').id, 'user_id': assignee.id,
        })

    def _tracking(self, lead, field):
        label = lead._fields[field].string
        return self._messages(lead).filtered(
            lambda message: message.message_type == 'tracking' and f'<i>({label})</i>' in message.body,
        )

    @_with_eligible_paths('crm.lead.web_save', 'crm.lead.web_save_multi')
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
                self.assertEqual(self._result(self._dataset(method, args, envelope, specification={})),
                                 [{'id': lead_id} for lead_id in leads.ids])
                self._receipt(self._dataset(method, args, envelope, specification={}), envelope, {'crm.lead': leads.ids})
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

    @_with_eligible_paths('crm.lead.web_save')
    def test_quick_create_reparents_attachment_and_keeps_single_trigger(self):
        attachment = self.env['ir.attachment'].with_user(self.session_user).create({
            'name': 'Opportunity details', 'raw': b'Opportunity details', 'res_model': 'crm.lead',
        })
        context = dict(self.context, default_type='opportunity', default_team_id=self.team.id,
                       default_stage_id=self.next_stage.id, pending_attachment_ids=attachment.ids)
        lead_model = self.env['crm.lead']
        trigger = self.env['ir.cron.trigger'].sudo()
        cron = self.env.ref('crm_iap_enrich.ir_cron_lead_enrichment', raise_if_not_found=False)
        if cron:
            cron.sudo().active = True
            self.env['ir.config_parameter'].sudo().set_str('crm.iap.lead.enrich.setting', 'auto')
            domain = [('cron_id', '=', cron.id)]
            triggers_before = trigger.search_count(domain)
        envelope = self._envelope(intake='online')
        values = {'name': 'Quick opportunity', 'priority': '1'}
        [result] = self._result(self._save(envelope, values, lead=lead_model, context=context, specification={'name': {}}))
        created = lead_model.browse(result['id'])
        self.assertEqual(result['name'], values['name'])
        self.assertEqual(created.stage_id, self.next_stage)
        self.assertEqual(created.type, 'opportunity')
        self.assertEqual(attachment.res_model, 'crm.lead')
        self.assertEqual(attachment.res_id, created.id)
        self._receipt(self._save(envelope, values, lead=lead_model, context=context), envelope, {'crm.lead': created.ids})
        self.assertEqual(lead_model.search_count([('name', '=', values['name'])]), 1)
        if cron:
            self.assertEqual(trigger.search_count(domain), triggers_before + 1)

    @_with_eligible_paths('crm.lead.web_unlink', 'crm.lead.message_post')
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
        self._error(self._note(self._envelope()), 'odoo.exceptions.MissingError')
        self.twin.sudo().write({'team_id': False, 'company_id': self.other_company.id})
        self.assertEqual(self.twin.sudo().company_id, self.other_company)
        self._error(self._dataset('web_unlink', [self.twin.ids], self._envelope()), 'odoo.exceptions.AccessError')
        self.assertTrue(self.twin.exists())

    def _assert_state_action(self, lead, method, *, outcome, first_result, button=False):
        envelope = self._envelope()
        args = [lead.ids]
        result = self._result(self._dataset(method, args, envelope, button=button))
        if isinstance(first_result, dict):
            self.assertEqual(result['effect']['type'], first_result['effect']['type'])
        else:
            self.assertEqual(result, first_result)
        self._receipt(self._dataset(method, args, envelope, button=button), envelope, {'crm.lead': lead.ids}, outcome=outcome)

    def _score(self, metric):
        return sum(self.env['crm.lead.scoring.frequency'].sudo().search([
            ('team_id', '=', self.team.id), ('variable', '=', 'stage_id'),
        ]).mapped(metric))

    @_with_eligible_paths(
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

    @_with_eligible_paths('crm.lead.action_set_lost')
    @mute_logger('odoo.http')
    def test_lost_records_closing_note_and_normalizes_lead_set(self):
        leads = self.lead | self.twin
        self.twin.sudo().action_set_lost()
        self.env.cr.flush()
        message_before = self._messages(leads)
        wizard = self.env['crm.lead.lost'].sudo()
        before = wizard.search_count([])
        envelope = self._envelope()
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

    @_with_eligible_paths('crm.lead.action_set_lost')
    @mute_logger('odoo.http')
    def test_lost_in_won_stage_matches_native_validation(self):
        (self.lead | self.twin).sudo().action_set_won()
        wizard_model = self.env['crm.lead.lost']
        online_wizard = wizard_model.create({
            'lead_ids': [Command.link(self.twin.id)], 'lost_reason_id': self.reason.id, 'lost_feedback': 'Budget moved',
        })
        self.env.cr.flush()
        initial_wizards = wizard_model.sudo().search_count([])
        initial_messages = self._messages(self.lead | self.twin)
        baseline = self._error(self._dataset('action_lost_reason_apply', [online_wizard.ids], button=True,
                                            model=wizard_model._name), 'odoo.exceptions.ValidationError')
        guarded = self._error(self._lost(self._envelope(), self.lead.ids), 'odoo.exceptions.ValidationError')
        self.assertEqual(guarded['arguments'], baseline['arguments'])
        self.assertEqual((self.lead | self.twin).mapped('won_status'), ['won', 'won'])
        self.assertEqual(self._messages(self.lead | self.twin), initial_messages)
        self.assertEqual(wizard_model.sudo().search_count([]), initial_wizards)

    @_with_eligible_paths('crm.lead.action_set_lost')
    @mute_logger('odoo.http')
    def test_lost_business_failure_rolls_back_wizard_and_effects(self):
        wizard = self.env['crm.lead.lost'].sudo()
        wizard_type = type(wizard)
        native_apply = wizard_type.action_lost_reason_apply
        reject = offline._Operation.reject
        before = wizard.search_count([])
        messages_before = self._messages(self.lead)
        score_before = self._score('lost_count')
        seen_rejections = []

        def observe_rejection(operation, exc):
            code = reject(operation, exc)
            row = operation.existing()
            seen_rejections.append((row['outcome'], row['rejection_code']))
            return code

        refusal = 'Closing note refused'
        for error in (UserError, ValidationError):
            with self.subTest(error=error.__name__):

                def fail_after_apply(wizards):
                    native_apply(wizards)
                    wizards.env.flush_all()
                    self.assertFalse(wizards.lead_ids.active)
                    raise error(refusal)

                envelope = self._envelope()
                with (patch.object(wizard_type, 'action_lost_reason_apply', fail_after_apply),
                      patch.object(offline._Operation, 'reject', observe_rejection),
                      self.assertLogs(_GUARD, level='INFO') as logs):
                    response = self._lost(envelope, self.lead.ids)
                self._error(response, f'odoo.exceptions.{error.__name__}', refusal)
                self.assertEqual(seen_rejections[-1], ('rejected', error.__name__))
                self.assertEqual([record.event for record in logs.records], [f'rejected:{error.__name__}'])
                self.assertTrue(self.lead.active)
                self.assertFalse(self.lead.lost_reason_id or self.lead.date_closed)
                self.assertEqual(self._messages(self.lead), messages_before)
                self.assertEqual(self._score('lost_count'), score_before)
                self.assertEqual(wizard.search_count([]), before)

    @_with_eligible_paths('crm.lead.message_post', 'mail.activity.action_feedback')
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
        message_id = self._result(self._dataset('action_feedback', [activity.ids], envelope, **request))
        self._receipt(self._dataset('action_feedback', [activity.ids], envelope, **request), envelope, {'mail.message': [message_id]})
        message = message_model.browse(message_id)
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
        self.assertEqual(self._operation(already_done).rejection_code, 'AlreadyDone')
        self.assertEqual(self._messages(self.lead), messages)

    @_with_eligible_paths('crm.lead.web_unlink', 'crm.lead.message_post', 'mail.activity.action_feedback')
    @mute_logger('odoo.http')
    def test_hidden_targets_cannot_be_changed_or_disclosed(self):
        activity = self._activity(self.twin, self.other_user)
        self.twin.sudo().user_id = self.other_user
        self.env.cr.flush()
        messages = self._messages(self.twin)
        requests = (
            (self._dataset('web_unlink', [self.twin.ids], self._envelope()), 'odoo.exceptions.AccessError'),
            (self._note(self._envelope(), lead=self.twin), 'odoo.exceptions.AccessError'),
            (self._dataset('action_feedback', [activity.ids], self._envelope(), model='mail.activity'), 'odoo.exceptions.AccessError'),
        )
        for response, error in requests:
            self._error(response, error)
        self.assertTrue(self.twin.exists())
        self.assertTrue(activity.active)
        self.assertEqual(self._messages(self.twin), messages)

    @_with_eligible_paths('crm.lead.web_save')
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

    @_with_eligible_paths('crm.lead.web_save')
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
                if changed in ('lead_email', 'partner_email'):
                    envelope['expect'].pop('phone')
                self._result(self._save(envelope, values))
                self._receipt(self._save(dict(envelope, resend=True), values), envelope, {'crm.lead': self.lead.ids})
                expected_phone = values['phone'] if changed in ('lead_email', 'partner_email') else retained_phone
                self.assertEqual(actual.name, values['name'])
                self.assertEqual(target.email, retained_email)
                self.assertEqual(actual.email_from, retained_lead_email)
                self.assertEqual(target.phone, expected_phone)
                self.assertEqual(actual.phone, values['phone'] if 'phone' not in envelope['expect'] else retained_lead_phone)
                self.lead.sudo().partner_id = False
                partner.write({'company_id': False, 'email': 'original@example.test', 'phone': '12345678'})
