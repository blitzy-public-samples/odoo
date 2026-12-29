# Part of Odoo. See LICENSE file for full copyright and licensing details.

import json
import logging
from contextlib import ExitStack, contextmanager
from datetime import UTC, datetime, timedelta
from functools import wraps
from io import StringIO
from unittest.mock import patch
from uuid import uuid4

from freezegun import freeze_time
from lxml import html
from requests.exceptions import ConnectionError as RequestsConnectionError

from odoo import SUPERUSER_ID, Command
from odoo.exceptions import ConcurrencyError, ValidationError
from odoo.http.dispatcher import JsonRPCDispatcher
from odoo.http.routing_map import _generate_routing_rules
from odoo.logging import JSONFormatter
from odoo.tests import HttpCase, tagged
from odoo.tests.common import flushing_cursor, mute_logger, new_test_user
from odoo.tools import SQL, file_open

from .test_crm_offline_guard import OfflineEligibilityAssertions
from odoo.addons.base.models.res_users import INDEX_SIZE
from odoo.addons.base.tests.common import BaseCommon
from odoo.addons.crm.controllers import offline
from odoo.addons.web.controllers import dataset
from odoo.addons.web.controllers.home import Home

_READY = '/crm/offline/ready'
_GUARDED_SAVE = '/crm/offline/call_kw/crm.lead.web_save'
_METRICS = '/crm/offline/metrics'
_WORKER = '/crm/offline/service-worker.js'


@tagged('post_install', '-at_install')
class TestCrmOfflineRoutes(OfflineEligibilityAssertions, BaseCommon, HttpCase):
    _test_user_groups = ('sales_team.group_sale_salesman',)

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.other_rep = new_test_user(cls.env, login='route_other_rep', groups='sales_team.group_sale_salesman')
        cls.portal = new_test_user(cls.env, login='route_portal', groups='base.group_portal')
        cls.system_user = new_test_user(cls.env, login='route_system', groups='base.group_system')
        cls.lead = cls.env['crm.lead'].create({
            'name': 'Offline route opportunity',
            'type': 'opportunity',
            'user_id': cls._test_user.id,
            'company_id': cls.company.id,
            'team_id': False,
        })

    def _sign_in(self, user, password=None):
        login = user.sudo().login
        self.authenticate(login, password or login)

    def _rpc(self, url, params=None):
        payload = self.build_rpc_payload(params)
        response = self.url_open(url, json=payload, allow_redirects=False)
        self.assertEqual(response.status_code, 200)
        if url == _READY:
            self.assertEqual(response.headers.get('Cache-Control'), 'no-store')
        reply = response.json()
        self.assertEqual(reply['jsonrpc'], '2.0')
        if 'result' in reply or reply.get('id') is not None:
            self.assertEqual(reply['id'], payload['id'])
        self.env.invalidate_all()
        return reply

    def _result(self, url, params=None):
        reply = self._rpc(url, params)
        self.assertTrue('result' in reply, f'{url} did not return a JSON-RPC result')
        return reply['result']

    def _ready(self, user=None, **params):
        user = user or self._test_user
        return self._result(_READY, dict(params, owner=f'{self.env.cr.dbname}:{user.id}'))

    def _error(self, reply, name, code=None):
        self.assertFalse('result' in reply, 'Expected a JSON-RPC error')
        data = reply['error']['data']
        self.assertEqual(data['name'], name)
        if code is not None:
            self.assertEqual(data['arguments'], [code])

    def _refusal(self, reply, name, code):
        self._error(reply, f'{offline.__name__}.{name}', code)

    def _assert_owner_mismatch(self, reply):
        self._error(reply, f'{offline.__name__}.OfflineOwnerMismatch')
        data = reply['error']['data']
        self.assertEqual(data['arguments'], [])
        self.assertEqual(data['message'], 'Sign in as yourself to send these changes.')

    def _envelope(self, report, **values):
        return {
            'v': report['v'], 'ready': report['registry_hash'],
            'owner': f'{self.env.cr.dbname}:{self._test_user.id}',
            'op': str(uuid4()), 'journal': str(uuid4()), 'seq': 1, 'settled': 0,
            'intake': 'offline', 'resend': False, 'time': int(datetime.now().timestamp() * 1000),
            'trace': {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]},
            **values,
        }

    def _save(self, offline_envelope, values, **context):
        return self._rpc(_GUARDED_SAVE, {
            'model': 'crm.lead', 'method': 'web_save', 'args': [[self.lead.id], values],
            'kwargs': {'context': {'allowed_company_ids': [self.company.id], **context},
                       'specification': {field: {} for field in values}},
            'offline': offline_envelope,
        })

    def _ledger(self, envelope):
        return self.env['crm.offline.operation'].sudo().search([('key', '=', envelope['op'])])

    def _assert_no_dispatch(self, envelope, name):
        self.assertFalse(self._ledger(envelope))
        self.assertFalse(self.env['crm.offline.journal'].sudo().search([('journal', '=', envelope['journal'])]))
        self.assertEqual(self.lead.name, name)

    def _assert_unsupported_ledger(self, envelope, rows):
        self.assertEqual(len(rows), 1)
        [row] = rows
        self.assertEqual(row['outcome'], 'rejected')
        self.assertEqual(row['rejection_code'], 'OfflineOperationRefused:unsupported')
        self.assertEqual(row['user_id'], self._test_user.id)
        self.assertEqual(row['journal'], envelope['journal'])
        self.assertEqual(row['sequence'], envelope['seq'])
        self.assertFalse(row['res_ids'])

    def _assert_unsupported_refusal(self, url, params):
        envelope = params['offline']
        rows = []
        insert = offline._Operation.insert

        def observe_rejection(operation, cursor, outcome, code=None, **kwargs):
            self.assertIsNot(cursor, operation.cr)
            self.assertEqual(operation.key, envelope['op'])
            row_id = insert(operation, cursor, outcome, code, **kwargs)
            # The outer HTTP savepoint rolls back the nested TestCursor's writes.
            cursor.precommit.add(lambda: rows.append(operation.existing(cursor)))
            return row_id

        with patch.object(offline._Operation, 'insert', observe_rejection):
            reply = self._rpc(url, params)
        self._refusal(reply, 'OfflineOperationRefused', 'unsupported')
        proof = reply['error']['data']['context']['offline_refusal']
        self.assertEqual(proof, {'key': envelope['op'], 'code': 'unsupported', 'replay': False})
        self.assertIs(proof['replay'], False)
        self._assert_unsupported_ledger(envelope, rows)
        return reply

    def _assert_no_apply(self, envelope):
        self.assertFalse(self._ledger(envelope).filtered(lambda operation: operation.outcome != 'rejected'))

    def test_readiness_identity_and_wrap_key(self):
        self._sign_in(self._test_user)
        session = self._result('/web/session/get_session_info')
        ready = self._ready()
        self.assertEqual(ready.keys(), {
            'ready', 'registry_hash', 'v', 'onchange_fields', 'unsafe_paths', 'access_signature', 'wrap_key',
        })
        self.assertIs(ready['ready'], True)
        self.assertEqual(ready['registry_hash'], session['registry_hash'])
        self.assertEqual(session['uid'], self._test_user.id)
        self.assertEqual(session['db'], self.env.cr.dbname)
        self.assertEqual(ready['v'], 1)
        for key in ('onchange_fields', 'unsafe_paths'):
            self.assertIsInstance(ready[key], list)
            self.assertTrue(all(isinstance(item, str) for item in ready[key]))
        for key in ('access_signature', 'wrap_key'):
            value = ready[key]
            self.assertTrue(isinstance(value, str) and len(value) == 64, f'Invalid {key} length')
            self.assertTrue(all(char in '0123456789abcdef' for char in value), f'Invalid {key} encoding')

        new_password = f'route-fixture-{uuid4().hex}'
        self._test_user.sudo().password = new_password
        self._sign_in(self._test_user, new_password)
        with mute_logger('odoo.http'):
            supplied = self._ready(uid=self.other_rep.id)
            self.assertTrue(ready['wrap_key'] == supplied['wrap_key'], 'The same owner must recover the same key')
            self._sign_in(self.other_rep)
            other = self._ready(self.other_rep, uid=self._test_user.id)
        self.assertTrue(ready['wrap_key'] != other['wrap_key'], 'Different owners must receive different keys')

    def test_readiness_menu_snapshot_matches_native_menus_for_the_session(self):
        restricted_menu = self.env['ir.ui.menu'].sudo().create({
            'name': 'Private menu snapshot fixture',
            'action': f'ir.actions.act_window,{self.env.ref("base.action_partner_form").id}',
            'group_ids': [Command.set(self.env.ref('base.group_system').ids)],
        })
        for user, debug in ((self._test_user, False), (self.system_user, True)):
            with self.subTest(user=user.login, debug=debug):
                self._sign_in(user)
                shell = self.url_open(f'/odoo?debug={int(debug)}')
                self.assertEqual(shell.status_code, 200)
                native = self.url_open('/web/webclient/load_menus', allow_redirects=False)
                self.assertEqual(native.status_code, 200)
                report = self._ready(user, menu_snapshot=True)
                self.assertEqual(report.pop('menu_snapshot'), {
                    'owner': f'{self.env.cr.dbname}:{user.id}',
                    'debug': debug,
                    'menus': native.json(),
                })
                self.assertEqual(str(restricted_menu.id) in native.json(), user == self.system_user)
                self.assertEqual(report, self._ready(user))
                self.assertEqual(report, self._ready(user, menu_snapshot=1))

    def test_readiness_rejects_unbound_owner(self):
        self._sign_in(self._test_user)
        previous = self._result('/web/session/get_session_info')
        self._sign_in(self.other_rep)
        with mute_logger('odoo.http'), patch.object(offline, '_readiness', wraps=offline._readiness) as readiness:
            for params in (
                {},
                {'owner': None},
                {'owner': self.other_rep.id},
                {'owner': f'{previous["db"]}:{previous["uid"]}'},
                {'owner': f'{previous["db"]}_other:{self.other_rep.id}'},
            ):
                with self.subTest(params=params):
                    reply = self._rpc(_READY, dict(params, menu_snapshot=True))
                    self._assert_owner_mismatch(reply)
                    self.assertFalse({'wrap_key', 'access_signature', 'menu_snapshot'} & reply['error']['data'].keys())
            readiness.assert_not_called()

    def test_readiness_requires_internal_session(self):
        for user in (None, self.portal):
            with self.subTest(user=user), mute_logger('odoo.http'):
                if user:
                    self._sign_in(user)
                    result = self._rpc(_READY, {'owner': f'{self.env.cr.dbname}:{user.id}', 'menu_snapshot': True})
                else:
                    self.authenticate(None, None)
                    result = self._rpc(_READY, {'menu_snapshot': True})
                if user:
                    self._assert_owner_mismatch(result)
                else:
                    self._error(result, 'odoo.http.session.SessionExpiredException')
                self.assertFalse({'wrap_key', 'access_signature', 'menu_snapshot'} & result['error']['data'].keys())

    def test_access_signature_tracks_access_rows_groups_and_companies(self):
        self._sign_in(self._test_user)
        previous = self._ready()
        group = self.env['res.groups'].sudo().create({'name': 'Offline signature fixture'})
        self.env['ir.access'].sudo().create({
            'name': 'Offline signature fixture', 'group_id': group.id,
            'model_id': self.env['ir.model']._get_id('crm.lead'), 'operation': 'r',
        })
        current = self._ready()
        self.assertTrue(previous['access_signature'] != current['access_signature'], 'Access row changed')
        self._test_user.sudo().group_ids = [Command.link(group.id)]
        self._sign_in(self._test_user)
        previous, current = current, self._ready()
        self.assertTrue(previous['access_signature'] != current['access_signature'], 'Group membership changed')
        company = self.env['res.company'].sudo().create({'name': 'Offline signature company'})
        self._test_user.sudo().company_ids = [Command.link(company.id)]
        self._sign_in(self._test_user)
        previous, current = current, self._ready()
        self.assertTrue(previous['access_signature'] != current['access_signature'], 'Company access changed')
        self.assertTrue(previous['wrap_key'] == current['wrap_key'], 'Company access must not rotate the queue key')

        companies = self._result('/web/session/get_session_info')['user_companies']
        self.assertNotEqual(companies['current_company'], company.id)
        self.assertIn(str(company.id), companies['allowed_companies'])
        company.active = False
        self.assertIn(company, self._test_user.sudo().with_context(active_test=False).company_ids)
        allowed = self._result('/web/session/get_session_info')['user_companies']['allowed_companies']
        self.assertEqual(allowed.keys(), companies['allowed_companies'].keys() - {str(company.id)})
        archived = self._ready()
        self.assertTrue(current['access_signature'] != archived['access_signature'], 'Effective company access changed')
        self.assertTrue(current['wrap_key'] == archived['wrap_key'], 'Archiving a company must not rotate the queue key')

    def test_guarded_save_with_current_hash_after_compatibility_refusals(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        name = self.lead.name
        with mute_logger('odoo.http'):
            for changes in ({'ready': 'old-registry'}, {'v': ready['v'] + 1}):
                with self.subTest(changes=changes):
                    envelope = self._envelope(ready, **changes)
                    self._refusal(self._save(envelope, {'name': 'Not applied'}), 'OfflineGuardUnavailable', 'changed')
                    self._assert_no_dispatch(envelope, name)
        envelope = self._envelope(self._ready())
        reply = self._save(envelope, {'name': 'Saved by the current guard'})
        self.assertIn('result', reply, reply.get('error'))
        self.assertEqual(reply['result'], [{'id': self.lead.id, 'name': 'Saved by the current guard'}])
        self.assertEqual(self.lead.name, 'Saved by the current guard')
        operation = self._ledger(envelope)
        self.assertEqual(len(operation), 1)
        self.assertEqual(operation.outcome, 'applied')
        self.assertEqual(operation.user_id, self._test_user)

    def test_apply_and_receipt_check_disposition_without_dependency_queries(self):
        self._sign_in(self._test_user)
        envelope = self._envelope(self._ready())
        values = {'name': 'CRM edit with a recorded disposition'}
        receipt = {'offline_applied': {'key': envelope['op'], 'res_ids': {'crm.lead': self.lead.ids}, 'withheld': False}}
        for resend, result, expected in (
            (False, [{'id': self.lead.id, **values}], ['lookup', 'insert']),
            (True, receipt, ['lookup']),
        ):
            with self.subTest(resend=resend):
                queries = []
                with contextmanager(self._patchExecute)(queries, flush=False):
                    reply = self._save(dict(envelope, resend=resend), values)
                self.assertEqual(reply.get('result'), result, reply)
                ledger_queries = []
                for query in map(str, queries):
                    statement = ' '.join(query.lower().split())
                    self.assertNotIn('ir_module_module_dependency', statement)
                    if 'insert into crm_offline_operation' in statement:
                        ledger_queries.append('insert')
                    elif 'from crm_offline_operation where key =' in statement:
                        ledger_queries.append('lookup')
                self.assertEqual(ledger_queries, expected)
        self.assertEqual(self._ledger(envelope).duplicate_count, 1)

    def test_save_keeps_related_attachment_write_eligible(self):
        attachments = self.env['ir.attachment'].with_user(self._test_user)
        attachment = attachments.create({'name': 'Pending CRM attachment', 'raw': b'CRM', 'res_model': 'crm.lead'})
        self._sign_in(self._test_user)
        attachment_model = type(attachments)
        native_write = attachment_model.write
        reparented = []

        @wraps(native_write)
        def related_write(records, values):
            if attachment.id in records.ids and values.get('res_id') == self.lead.id:
                reparented.append(attachment.id)
            return native_write(records, values)

        related_write.__module__ = 'odoo.addons.offline_routes_test_extension.models.ir_attachment'
        with patch.object(attachment_model, 'write', related_write):
            ready = self._ready()
            self.assertNotIn('crm.lead.web_save:pending_attachments', ready['unsafe_paths'])
            for ids in ([], attachment.ids):
                with self.subTest(attachment_ids=ids):
                    envelope = self._envelope(ready, intake='online')
                    values = {'name': 'CRM edit with attachment' if ids else 'CRM edit without attachment'}
                    reply = self._save(envelope, values, pending_attachment_ids=ids)
                    self.assertEqual(reply.get('result'), [{'id': self.lead.id, **values}], reply)
                    self.assertEqual(self._ledger(envelope).outcome, 'applied')
                    self.assertEqual(attachment.res_id, self.lead.id if ids else 0)
                    self.assertEqual(reparented, ids)

    @mute_logger('odoo.http')
    def test_guarded_routes_validate_envelope_before_missing_members(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        self.assertIs(ready['ready'], True)
        lead_fields = ['name', 'active', 'probability', 'lost_reason_id', 'message_ids']
        lead_before = self.lead.read(lead_fields)
        models = (self.env['crm.lead'].sudo().with_context(active_test=False), self.env['crm.lead.lost'].sudo())
        counts_before = [model.search_count([]) for model in models]
        calls = {
            _GUARDED_SAVE: {
                'model': 'crm.lead', 'method': 'web_save', 'args': [self.lead.ids, {'name': 'Not applied'}],
                'kwargs': {'specification': {}},
            },
            '/crm/offline/call_button/crm.lead.action_restore': {
                'model': 'crm.lead', 'method': 'action_restore', 'args': [self.lead.ids], 'kwargs': {},
            },
            '/crm/offline/lost': {'lead_ids': self.lead.ids},
            '/crm/offline/message_post': {
                'thread_model': 'crm.lead', 'thread_id': self.lead.id,
                'post_data': {'body': 'Note not posted', 'subtype_xmlid': 'mail.mt_note'},
            },
        }
        for url, required in calls.items():
            for missing in required:
                params = {key: value for key, value in required.items() if key != missing}
                for code, bounds in (('invalid', {'seq': 0}), ('unsupported', {})):
                    with self.subTest(url=url, missing=missing, code=code):
                        envelope = self._envelope(ready, **bounds)
                        request_params = dict(params, offline=envelope)
                        if code == 'unsupported':
                            reply = self._assert_unsupported_refusal(url, request_params)
                        else:
                            reply = self._rpc(url, request_params)
                            self._refusal(reply, 'OfflineOperationRefused', code)
                            self.assertNotIn('offline_refusal', reply['error']['data']['context'])
                            self._assert_no_dispatch(envelope, lead_before[0]['name'])
                        self.assertNotIn('Traceback', reply['error']['data']['debug'])
                        self.assertEqual(self.lead.read(lead_fields), lead_before)
                        self.assertEqual([model.search_count([]) for model in models], counts_before)

    @mute_logger('odoo.http')
    def test_malformed_owner_is_invalid_not_a_session_mismatch(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        db, uid = self.env.cr.dbname, self._test_user.id
        name = self.lead.name
        for owner in ('', db, f':{uid}', f'{db}:', f'{db}:other:{uid}', f'{db}:user', f'{db}:+{uid}',
                      f'{db}:0', f'{db}:0{uid}', f'{db}:2147483648', f'{db}:١', f'{db} :{uid}'):
            with self.subTest(owner=owner):
                envelope = self._envelope(ready, owner=owner)
                reply = self._save(envelope, {'name': 'Not applied'})
                self._refusal(reply, 'OfflineOperationRefused', 'invalid')
                self.assertNotIn('offline_refusal', reply['error']['data']['context'])
                self._assert_no_dispatch(envelope, name)
        for owner in (f'{db}-other:{uid}', f'{db}:{self.other_rep.id}'):
            with self.subTest(owner=owner):
                envelope = self._envelope(ready, owner=owner)
                reply = self._save(envelope, {'name': 'Not applied'})
                self._assert_owner_mismatch(reply)
                self._assert_no_dispatch(envelope, name)

    @mute_logger('odoo.http')
    def test_offline_note_refuses_attachments_and_direct_recipients(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        params = {'thread_model': 'crm.lead', 'thread_id': self.lead.id}
        post = {'body': 'Offline route note', 'subtype_xmlid': 'mail.mt_note'}
        recipient = self.other_rep.partner_id
        messages_before = self.lead.message_ids
        partner_model = self.env['res.partner'].sudo()
        partner_count = partner_model.search_count([])
        attachments = self.env['ir.attachment'].sudo()
        attachment_domain = [('res_model', '=', 'crm.lead'), ('res_id', '=', self.lead.id)]
        attachment_count = attachments.search_count(attachment_domain)
        name = self.lead.name
        for field, value in (
            ('attachment_ids', [1]), ('attachment_ids', False), ('attachment_tokens', ['attachment-token']),
            ('partner_ids', recipient.ids), ('partner_cc_ids', recipient.ids), ('role_ids', [1]),
            ('partner_emails', ['note-to@example.test']), ('partner_cc_emails', ['note-cc@example.test']),
            ('body', '<p><img src="data:image/png;base64,AAAA"></p>'),
        ):
            with self.subTest(field=field, value=value):
                self._assert_unsupported_refusal('/crm/offline/message_post', {
                    **params, 'post_data': {**post, field: value}, 'offline': self._envelope(ready),
                })
                self.assertEqual(self.lead.name, name)
        self.assertEqual(self.lead.message_ids, messages_before)
        self.assertEqual(partner_model.search_count([]), partner_count)
        self.assertEqual(attachments.search_count(attachment_domain), attachment_count)

        result = self._result('/mail/message/post', dict(params, post_data=dict(post, partner_ids=recipient.ids)))
        message = self.env['mail.message'].sudo().browse(result['message_id'])
        self.assertEqual(message.partner_ids, recipient)
        self.assertEqual(message.subtype_id, self.env.ref('mail.mt_note'))

    @mute_logger('odoo.http')
    def test_offline_lost_refuses_list_selection_without_changing_online_lost(self):
        leads = self.lead | self.lead.copy({'name': 'Second offline route opportunity'})
        self._sign_in(self._test_user)
        ready = self._ready()
        context = {'active_model': 'crm.lead', 'active_ids': leads.ids, 'default_lead_ids': leads.ids}
        wizard_count = self.env['crm.lead.lost'].sudo().search_count([])
        messages_before = leads.message_ids
        name = self.lead.name
        envelope = self._envelope(ready)
        self._assert_unsupported_refusal('/crm/offline/lost', {
            'lead_ids': leads.ids, 'context': context, 'offline': envelope,
        })
        self.assertEqual(self.lead.name, name)
        self.assertTrue(all(leads.mapped('active')))
        self.assertEqual(leads.message_ids, messages_before)
        self.assertEqual(self.env['crm.lead.lost'].sudo().search_count([]), wizard_count)

        [wizard] = self._result('/web/dataset/call_kw/crm.lead.lost/web_save', {
            'model': 'crm.lead.lost', 'method': 'web_save', 'args': [[], {'lost_feedback': 'Online list loss'}],
            'kwargs': {'context': context, 'specification': {}},
        })
        self.assertIs(self._result('/web/dataset/call_button/crm.lead.lost/action_lost_reason_apply', {
            'model': 'crm.lead.lost', 'method': 'action_lost_reason_apply', 'args': [[wizard['id']]],
            'kwargs': {'context': context},
        }), False)
        self.assertEqual(leads.mapped('won_status'), ['lost', 'lost'])
        self.assertEqual(self.lead.name, name)
        self.assertFalse(self._ledger(envelope))

    @mute_logger('odoo.http')
    def test_lost_refuses_untraced_default_provider(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        path = 'crm.lead.action_set_lost'
        wizard = self.env['crm.lead.lost'].sudo()
        calls = []

        def untraced_defaults(records, fields):
            calls.append(fields)
            return {}

        untraced_defaults.__module__ = 'odoo.addons.offline_routes_test_extension.wizard.crm_lead_lost'
        self.assertNotIn(path, ready['unsafe_paths'])
        envelope = self._envelope(ready)
        with patch.object(type(wizard), 'default_get', untraced_defaults):
            self.assertIn(path, self._ready()['unsafe_paths'])
            self._assert_unsafe_dispatch(envelope, lambda: self._rpc('/crm/offline/lost', {
                'lead_ids': self.lead.ids, 'lost_feedback': 'Closing note', 'offline': envelope,
            }), lambda: (wizard.search_count([]), self._lead_effects(self.lead)))
        self.assertEqual(self._ready()['unsafe_paths'], ready['unsafe_paths'])
        self.assertFalse(calls)

    @mute_logger('odoo.http')
    def test_lost_checks_saved_wizard_targets_before_apply(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        other = self.lead.copy({'name': 'Other Lost test opportunity'})
        hidden = self.lead.sudo().copy({'name': 'Private Lost test opportunity', 'user_id': self.other_rep.id})
        self.assertFalse(hidden.with_user(self._test_user).has_access('read'))
        wizard = self.env['crm.lead.lost']
        native_save = type(wizard).web_save
        lead_field = wizard._fields['lead_ids']
        native_read = type(lead_field).read
        leads = self.lead | other | hidden.with_env(self.env)
        before = self._lead_effects(leads), wizard.search_count([])

        for targets in ([], other.ids, (self.lead | other).ids, [self.lead.id, hidden.id]):
            with self.subTest(targets=targets):
                saved_ids, read_authorities = [], []

                @wraps(native_save)
                def save(records, *args, **kwargs):
                    [result] = native_save(records, *args, **kwargs)
                    saved = records.browse(result['id'])
                    saved.sudo().lead_ids = [Command.set(targets)]
                    self.assertCountEqual(saved.lead_ids.ids, [lead_id for lead_id in targets if lead_id != hidden.id])
                    saved.invalidate_recordset(['lead_ids'])
                    saved_ids.extend(saved.ids)
                    return [result]

                def read(field, records):
                    if field is lead_field and records.ids == saved_ids:
                        read_authorities.append((records.env.uid, records.env.su))
                    return native_read(field, records)

                envelope = self._envelope(ready)
                with (patch.object(type(wizard), 'web_save', save),
                      patch.object(type(lead_field), 'read', read),
                      patch.object(dataset, 'call_kw', wraps=dataset.call_kw) as parent):
                    reply = self._rpc('/crm/offline/lost', {
                        'lead_ids': self.lead.ids, 'lost_feedback': 'Closing note', 'offline': envelope,
                    })
                self._refusal(reply, 'OfflineOperationRefused', 'state')
                self.assertEqual([call.args[1] for call in parent.call_args_list], ['web_save'])
                self.assertEqual(read_authorities, [(self._test_user.id, False)])
                self.assertEqual((self._lead_effects(leads), wizard.search_count([])), before)
                self._assert_no_apply(envelope)

    def test_readiness_with_either_table_missing(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        self.assertTrue(ready['ready'])
        real_table_exists = offline.table_exists
        name = self.lead.name
        for missing in ('crm_offline_operation', 'crm_offline_journal'):
            with self.subTest(table=missing), mute_logger('odoo.http'), \
                    patch.object(self.env.registry, '_crm_offline_schema_ready', None), \
                    patch.object(offline, 'table_exists', side_effect=lambda cr, table: table != missing and real_table_exists(cr, table)):
                del self.env.registry._crm_offline_schema_ready
                report = self._ready()
                self.assertIs(report['ready'], False)
                envelope = self._envelope(ready)
                self._refusal(self._save(envelope, {'name': 'Not applied'}), 'OfflineGuardUnavailable', 'not_ready')
                self._assert_no_dispatch(envelope, name)
        self.assertIs(self._ready()['ready'], True)

    def test_onchange_and_dependent_field_flags(self):
        self._sign_in(self._test_user)
        lead = self.lead
        self.assertTrue(lead._has_onchange(lead._fields['stage_id'], [lead._fields['probability']]))
        ready = self._ready()
        self.assertNotIn('stage_id', ready['onchange_fields'])
        self.assertNotIn('priority', ready['onchange_fields'])
        onchange = lead._onchange_methods
        priority = lead.priority
        with mute_logger('odoo.http'), patch.dict(onchange, {'priority': [lambda _record: None]}):
            self.assertIn('priority', self._ready()['onchange_fields'])
            envelope = self._envelope(ready)
            self._refusal(self._save(envelope, {'priority': '2'}), 'OfflineOperationRefused', 'onchange')
            self.assertEqual(lead.priority, priority)
            self.assertEqual(self._save(self._envelope(ready, intake='online'), {'priority': '2'})['result'][0]['priority'], '2')
        self.assertNotIn('priority', self._ready()['onchange_fields'])

    def test_readiness_detects_untraced_write_override(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        lead_model = type(self.lead)
        write = lead_model.write

        def external_write(records, values):
            return write(records, values)

        external_write.__module__ = 'odoo.addons.offline_routes_test_extension.models.crm_lead'
        with mute_logger('odoo.http'), patch.object(lead_model, 'write', external_write):
            self.assertIn('crm.lead.web_save', self._ready()['unsafe_paths'])
            name = self.lead.name
            envelope = self._envelope(ready)
            self._refusal(self._save(envelope, {'name': 'Not applied'}), 'OfflineOperationRefused', 'unsafe')
            self.assertEqual(self.lead.name, name)
        restored = self._ready()
        self.assertEqual(restored['unsafe_paths'], ready['unsafe_paths'])
        self.assertEqual(self._save(self._envelope(restored), {'name': 'Applied'})['result'][0]['name'], 'Applied')

    @mute_logger('odoo.http')
    def test_readiness_and_dispatch_refuse_untraced_native_batch_log(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        paths = {'crm.lead.web_save', 'crm.lead.web_save:create'}
        self.assertTrue(paths.isdisjoint(ready['unsafe_paths']))
        lead_model = type(self.lead)
        native_log = lead_model._message_log_batch
        calls = []

        @wraps(native_log)
        def untraced_log(records, *args, **kwargs):
            calls.append(records.ids)
            return native_log(records, *args, **kwargs)

        untraced_log.__module__ = 'odoo.addons.offline_routes_test_extension.models.crm_lead'
        with patch.object(lead_model, '_message_log_batch', untraced_log):
            report = self._ready()
            self.assertIn('crm.lead.web_save', report['unsafe_paths'])
            for ids, values in (([], {'name': 'Guarded batch log create'}),
                                (self.lead.ids, {'expected_revenue': 1200})):
                with self.subTest(lead_ids=ids):
                    envelope = self._envelope(report)
                    self._assert_unsafe_dispatch(envelope, lambda: self._rpc(_GUARDED_SAVE, {
                        'model': 'crm.lead', 'method': 'web_save', 'args': [ids, values],
                        'kwargs': {'specification': {}}, 'offline': envelope,
                    }), lambda: (self._lead_effects(self.lead), self.env['crm.lead'].sudo().search_count([])))
        self.assertFalse(calls)
        self.assertEqual(self._ready()['unsafe_paths'], ready['unsafe_paths'])

    @mute_logger('odoo.http')
    def test_readiness_and_dispatch_refuse_untraced_controller_override(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        name, messages = self.lead.name, self.lead.message_ids
        calls = []
        for controller, method, affected, dispatch in (
            (offline.CrmOfflineDataSet, 'call_kw', {'crm.lead.web_save', 'crm.lead.action_set_lost'},
             lambda envelope: self._save(envelope, {'name': 'Not applied'})),
            (offline.CrmOfflineThreadController, 'mail_message_post', {'crm.lead.message_post'}, self._post_eligibility_note),
        ):
            with self.subTest(method=method):
                native = getattr(controller, method)

                @wraps(native)
                def untraced(self, *args, **kwargs):
                    calls.append(method)
                    return native(self, *args, **kwargs)

                untraced.__module__ = __name__
                with patch.object(controller, method, untraced):
                    self.assertLessEqual(affected, set(self._ready()['unsafe_paths']))
                    envelope = self._envelope(ready)
                    self._refusal(dispatch(envelope), 'OfflineOperationRefused', 'unsafe')
                    self._assert_no_apply(envelope)
        self.assertEqual(self._ready()['unsafe_paths'], ready['unsafe_paths'])
        self.assertEqual(self.lead.name, name)
        self.assertEqual(self.lead.message_ids, messages)
        self.assertFalse(calls)

    @contextmanager
    def _stable_http_registry(self):
        # Per-request flushing would repeat the same outer transaction's registry signal.
        with flushing_cursor(self.cr), patch('odoo.tests.common._disable_flushing_cursor', True):
            yield

    def test_automation_eligibility_and_onchange_registration(self):
        ready = self._automation_save_report()
        model_id = self.env['ir.model']._get_id('crm.lead')
        automations = self.env['base.automation'].with_user(self.system_user)
        actions = self.env['ir.actions.server'].with_user(self.system_user)
        automation = automations.create({
            'name': 'Offline transactional rule', 'model_id': model_id, 'trigger': 'on_create_or_write',
            'filter_domain': repr([('id', '=', self.lead.id)]),
        })
        try:
            actions.create({
                'name': 'Set opportunity name', 'model_id': model_id, 'state': 'object_write',
                'base_automation_id': automation.id, 'usage': 'base_automation',
                'update_path': 'name', 'value': 'Name from transactional automation',
            })
            with self._stable_http_registry():
                current = self._ready()
                self.assertEqual(current['unsafe_paths'], ready['unsafe_paths'])
                self.assertEqual(self._save(self._envelope(current), {'expected_revenue': 300})['result'][0]['expected_revenue'], 300)
            self.assertEqual(self.lead.name, 'Name from transactional automation')
            outer = actions.create({
                'name': 'Outer action group', 'model_id': model_id, 'state': 'multi',
                'base_automation_id': automation.id, 'usage': 'base_automation',
            })
            inner = actions.create({'name': 'Inner action group', 'parent_id': outer.id, 'state': 'multi'})
            actions.create({'name': 'Code action', 'parent_id': inner.id, 'state': 'code', 'code': 'action = False'})
            with self._stable_http_registry(), mute_logger('odoo.http'):
                current = self._ready()
                self.assertIn('crm.lead.web_save', current['unsafe_paths'])
                self._refusal(self._save(self._envelope(current), {'expected_revenue': 400}), 'OfflineOperationRefused', 'unsafe')
                self.assertEqual(self.lead.expected_revenue, 300)

            automation.active = False
            field = automations.env['ir.model.fields']._get('crm.lead', 'priority')
            with patch.object(self.env.transaction, 'default_env', automations.env):
                onchange = automations.create({
                    'name': 'Offline live field rule', 'model_id': model_id, 'trigger': 'on_change',
                    'on_change_field_ids': [Command.link(field.id)],
                })
            try:
                actions.create({
                    'name': 'Live code action', 'model_id': model_id, 'state': 'code', 'code': 'action = False',
                    'base_automation_id': onchange.id, 'usage': 'base_automation',
                })
                with self._stable_http_registry(), mute_logger('odoo.http'):
                    current = self._ready()
                    self.assertIn('priority', current['onchange_fields'])
                    self.assertIn('crm.lead.web_save', current['unsafe_paths'])
                    self._refusal(self._save(self._envelope(current), {'priority': '3'}), 'OfflineOperationRefused', 'onchange')
                    self.assertNotEqual(self.lead.priority, '3')
            finally:
                onchange.unlink()
        finally:
            automation.unlink()
        restored = self._ready()
        self.assertEqual(restored['onchange_fields'], ready['onchange_fields'])
        self.assertEqual(restored['unsafe_paths'], ready['unsafe_paths'])

    def _policy_rule(self, model, *, trigger_field=None, **action_values):
        model_id = self.env['ir.model']._get_id(model)
        rule = self.env['base.automation'].with_user(self.system_user).create({
            'name': f'Offline reach from {model}', 'model_id': model_id, 'trigger': 'on_create_or_write',
        })
        self.addCleanup(rule.unlink)
        if trigger_field:
            rule.sudo().trigger_field_ids = [Command.link(trigger_field.id)]
        action = self.env['ir.actions.server'].with_user(self.system_user).create({
            'name': 'Offline automation eligibility', 'model_id': model_id, 'base_automation_id': rule.id,
            'usage': 'base_automation', **action_values,
        })
        return rule, action

    def _automation_save_report(self):
        if 'base.automation' not in self.env:
            self.skipTest('base_automation is not installed')
        self._sign_in(self._test_user)
        report = self._ready()
        self.assertTrue(report['ready'])
        return report

    @mute_logger('odoo.http')
    def test_contact_inverse_blocks_only_its_field_and_create(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        lead_model = type(self.lead)
        native_inverse = lead_model._inverse_phone

        @wraps(native_inverse)
        def external_inverse(records):
            return native_inverse(records)

        external_inverse.__module__ = 'odoo.addons.offline_routes_test_extension.models.crm_lead'
        with patch.object(lead_model, '_inverse_phone', external_inverse):
            report = self._ready()
            self.assertEqual(set(report['unsafe_paths']), {
                *ready['unsafe_paths'], 'crm.lead.web_save:create', 'crm.lead.web_save:field:phone',
            })
            envelope = self._envelope(report)
            self._assert_unsafe_dispatch(envelope, lambda: self._save(envelope, {'phone': '54321'}),
                                         lambda: self.lead.phone)
            values = {'email_from': 'contact@example.test', 'expected_revenue': 300}
            self.assertEqual(self._save(self._envelope(report), values)['result'], [{'id': self.lead.id, **values}])

    def test_contact_save_checks_partner_automation(self):
        ready = self._automation_save_report()
        self.assertNotIn('crm.lead.web_save', ready['unsafe_paths'])
        partner = self.env['res.partner'].create({'name': 'Offline contact', 'phone': '12345'})
        self.lead.partner_id = partner
        rule, _action = self._policy_rule('res.partner', state='code', code='action = False')
        contact_changes = (('phone', '54321', 'phone'), ('email_from', 'contact@example.test', 'email'))
        with self._stable_http_registry(), mute_logger('odoo.http'):
            report = self._ready()
            self.assertEqual(report.keys(), ready.keys())
            self.assertEqual(set(report['unsafe_paths']), {
                *ready['unsafe_paths'], 'crm.lead.web_save:create',
                *(f'crm.lead.web_save:field:{field}' for field, _value, _model_field in contact_changes),
            })
            values = {'expected_revenue': 300}
            self.assertEqual(self._save(self._envelope(report), values)['result'], [{'id': self.lead.id, **values}])
            for field, value, partner_field in contact_changes:
                with self.subTest(field=field):
                    previous = (self.lead[field], partner[partner_field])
                    envelope = self._envelope(report)
                    self._refusal(self._save(envelope, {field: value}), 'OfflineOperationRefused', 'unsafe')
                    self.assertEqual((self.lead[field], partner[partner_field]), previous)
                    self._assert_no_apply(envelope)
        rule.active = False
        with self._stable_http_registry():
            report = self._ready()
            self.assertEqual(report['unsafe_paths'], ready['unsafe_paths'])
            for field, value, partner_field in contact_changes:
                with self.subTest(field=field):
                    envelope = self._envelope(report)
                    reply = self._save(envelope, {field: value})
                    self.assertEqual(reply['result'][0][field], value)
                    self.assertEqual(partner[partner_field], value)

    def test_action_targets_are_checked_transitively(self):
        ready = self._automation_save_report()
        tags = self.env['crm.tag']
        tag = tags.create({'name': 'Related offline tag'})
        self.lead.tag_ids = [Command.link(tag.id)]
        self.env.flush_all()
        target_model = self.env['ir.model']._get_id(tags._name)
        priority_field = self.env['ir.model.fields']._get('crm.lead', 'priority')
        target, _action = self._policy_rule('crm.tag', state='object_create', crud_model_id=self.env['ir.model']._get_id('crm.stage'),
                                            value='Related offline stage')
        unsafe, _action = self._policy_rule('crm.stage', state='code', code='action = False')
        self.assertTrue(unsafe.active)
        for new_priority, action_values in (
            ('1', {'state': 'object_write', 'update_path': 'tag_ids.name', 'value': 'Changed by automation'}),
            ('2', {'state': 'object_create', 'crud_model_id': target_model, 'value': 'Created by automation'}),
            ('3', {'state': 'object_copy', 'crud_model_id': target_model, 'resource_ref': f'{tag._name},{tag.id}'}),
            ('0', {'state': 'object_write', 'update_path': 'tag_ids', 'evaluation_type': 'equation',
                   'value': "[(0, 0, {'name': 'Tag from computed update'})]"}),
        ):
            with self.subTest(state=action_values['state'], path=action_values.get('update_path')):
                source, _action = self._policy_rule('crm.lead', trigger_field=priority_field, **action_values)
                name, tag_count = tag.name, tags.search_count([])
                with self._stable_http_registry(), mute_logger('odoo.http'):
                    report = self._ready()
                    self.assertIn('crm.lead.web_save', report['unsafe_paths'])
                    envelope = self._envelope(report)
                    priority = self.lead.priority
                    self._refusal(self._save(envelope, {'priority': new_priority}), 'OfflineOperationRefused', 'unsafe')
                    self.assertEqual((self.lead.priority, tag.name, tags.search_count([])), (priority, name, tag_count))
                    self._assert_no_apply(envelope)
                target.active = False
                with self._stable_http_registry():
                    report = self._ready()
                    self.assertEqual(report['unsafe_paths'], ready['unsafe_paths'])
                    self.assertEqual(self._save(self._envelope(report), {'priority': new_priority})['result'][0]['priority'], new_priority)
                    if action_values.get('update_path') == 'tag_ids.name':
                        self.assertEqual(tag.name, action_values['value'])
                    else:
                        self.assertEqual(tags.search_count([]), tag_count + 1)
                source.active = False
                target.active = True

    def test_literal_action_rejects_unproved_calendar_inverse(self):
        self._automation_save_report()
        calendar = self.env['calendar.calendar'].with_user(self._test_user).create({'name': 'Offline policy calendar'})
        start = datetime(2026, 6, 17, 9)
        self.env['calendar.event'].with_user(self._test_user).create({
            'name': 'Offline policy meeting', 'start': start, 'stop': start + timedelta(hours=1),
            'opportunity_id': self.lead.id, 'calendar_id': calendar.id, 'user_id': self._test_user.id,
        })
        calendar.share_user_ids = [Command.link(self.system_user.id)]
        members = calendar.calendar_user_ids.ids
        self._policy_rule('calendar.user', state='code', code='action = False')
        for operation in ('add', 'clear'):
            with self.subTest(operation=operation):
                source, _action = self._policy_rule(
                    'crm.lead', state='object_write', update_path='calendar_event_ids.calendar_id.share_user_ids',
                    update_m2m_operation=operation, value=str(self.other_rep.id),
                )
                with self._stable_http_registry(), mute_logger('odoo.http'):
                    report = self._ready()
                    self.assertIn('crm.lead.web_save', report['unsafe_paths'])
                    envelope = self._envelope(report)
                    priority = self.lead.priority
                    self._refusal(self._save(envelope, {'priority': '2'}), 'OfflineOperationRefused', 'unsafe')
                    self.assertEqual(self.lead.priority, priority)
                    self.assertEqual(calendar.calendar_user_ids.ids, members)
                    self._assert_no_apply(envelope)
                source.active = False

    def test_literal_create_refuses_unproved_relational_default(self):
        ready = self._automation_save_report()
        stages = self.env['crm.stage']
        teams = self.env['crm.team']
        stage_name, team_name = 'Stage from offline automation', 'Team from relational default'
        self._policy_rule('crm.lead', state='object_create', crud_model_id=self.env['ir.model']._get_id(stages._name),
                          value=stage_name)
        default = self.env['ir.default'].with_user(self.system_user).create({
            'field_id': self.env['ir.model.fields']._get(stages._name, 'team_ids').id,
            'json_value': json.dumps([Command.create({'name': team_name})]),
        })
        with self._stable_http_registry(), mute_logger('odoo.http'):
            report = self._ready()
            self.assertIn('crm.lead.web_save', report['unsafe_paths'])
            envelope = self._envelope(report)
            priority = self.lead.priority
            self._refusal(self._save(envelope, {'priority': '2'}), 'OfflineOperationRefused', 'unsafe')
            self.assertEqual(self.lead.priority, priority)
            self.assertFalse(stages.search_count([('name', '=', stage_name)]))
            self.assertFalse(teams.search_count([('name', '=', team_name)]))
            self._assert_no_apply(envelope)
        default.unlink()
        with self._stable_http_registry():
            report = self._ready()
            self.assertEqual(report['unsafe_paths'], ready['unsafe_paths'])
            self.assertEqual(self._save(self._envelope(report), {'priority': '2'})['result'][0]['priority'], '2')
            self.assertEqual(stages.search_count([('name', '=', stage_name)]), 1)
            self.assertFalse(teams.search_count([('name', '=', team_name)]))

    def test_literal_action_link_checks_native_stage_notification(self):
        self._automation_save_report()
        stage_field = self.env['ir.model.fields']._get('crm.lead', 'stage_id')
        name = 'Offline linked stage'
        self._policy_rule('crm.lead', state='object_create', crud_model_id=self.env['ir.model']._get_id('crm.stage'),
                          link_field_id=stage_field.id, value=name)
        with (self._stable_http_registry(), mute_logger('odoo.http'),
              patch.object(offline, '_web_push_configured', return_value=True)):
            report = self._ready()
            self.assertIn('crm.lead.web_save', report['unsafe_paths'])
            envelope = self._envelope(report)
            self._refusal(self._save(envelope, {'priority': '2'}), 'OfflineOperationRefused', 'unsafe')
            self.assertFalse(self.env['crm.stage'].search_count([('name', '=', name)]))
            self._assert_no_apply(envelope)

    def test_object_write_equation_applies_even_as_a_multi_child(self):
        ready = self._automation_save_report()
        trigger = self.env['ir.model.fields']._get('crm.lead', 'expected_revenue')
        for nested, revenue in ((False, 100), (True, 200)):
            with self.subTest(nested=nested):
                values = {'state': 'object_write', 'update_path': 'description',
                          'evaluation_type': 'equation', 'value': 'record.name'}
                self.lead.description = False
                if nested:
                    rule, parent = self._policy_rule('crm.lead', trigger_field=trigger, state='multi')
                    parent.create(dict(values, name='Offline compute child', parent_id=parent.id, model_id=parent.model_id.id))
                else:
                    rule, _action = self._policy_rule('crm.lead', trigger_field=trigger, **values)
                with self._stable_http_registry():
                    report = self._ready()
                    self.assertEqual(report['unsafe_paths'], ready['unsafe_paths'])
                    envelope = self._envelope(report)
                    reply = self._save(envelope, {'expected_revenue': revenue})
                    self.assertEqual(reply['result'][0]['expected_revenue'], revenue)
                    self.assertIn(self.lead.name, self.lead.description)
                    self.assertEqual(self._ledger(envelope).outcome, 'applied')
                if nested:
                    parent.create({'name': 'Unsupported child', 'parent_id': parent.id, 'model_id': parent.model_id.id,
                                   'state': 'code', 'code': 'action = False'})
                    with self._stable_http_registry(), mute_logger('odoo.http'):
                        report = self._ready()
                        self.assertIn('crm.lead.web_save', report['unsafe_paths'])
                        envelope = self._envelope(report)
                        self._refusal(self._save(envelope, {'expected_revenue': 300}), 'OfflineOperationRefused', 'unsafe')
                        self.assertEqual(self.lead.expected_revenue, revenue)
                        self._assert_no_apply(envelope)
                rule.active = False

    def _post_eligibility_note(self, envelope):
        return self._rpc('/crm/offline/message_post', {
            'thread_model': 'crm.lead', 'thread_id': self.lead.id, 'offline': envelope,
            'context': {'allowed_company_ids': [self.company.id]},
            'post_data': {'body': 'Offline eligibility test note', 'subtype_xmlid': 'mail.mt_note'},
        })

    def _eligibility_activity(self):
        return self.env['mail.activity'].create({
            'res_model_id': self.env['ir.model']._get_id('crm.lead'), 'res_id': self.lead.id,
            'activity_type_id': self.env.ref('mail.mail_activity_data_todo').id, 'user_id': self._test_user.id,
        })

    def _post_eligibility_feedback(self, activity, envelope):
        return self._rpc('/crm/offline/call_kw/mail.activity.action_feedback', {
            'model': 'mail.activity', 'method': 'action_feedback', 'args': [activity.ids],
            'kwargs': {'context': {'allowed_company_ids': [self.company.id]}, 'feedback': 'Offline eligibility feedback'},
            'offline': envelope,
        })

    @mute_logger('odoo.http')
    def test_activity_feedback_checks_only_direct_model_origins(self):
        self._sign_in(self._test_user)
        activity = self._eligibility_activity()
        lead_model, activity_model = type(self.lead), type(activity)
        native_post, native_done = lead_model.message_post, activity_model._action_done
        posted = []

        @wraps(native_post)
        def related_post(records, *args, **kwargs):
            posted.extend(records.ids)
            return native_post(records, *args, **kwargs)

        @wraps(native_done)
        def direct_done(records, *args, **kwargs):
            return native_done(records, *args, **kwargs)

        related_post.__module__ = 'odoo.addons.offline_routes_test_extension.models.crm_lead'
        direct_done.__module__ = 'odoo.addons.offline_routes_test_extension.models.mail_activity'
        path = 'mail.activity.action_feedback'
        with patch.object(lead_model, 'message_post', related_post):
            ready = self._ready()
            self.assertNotIn(path, ready['unsafe_paths'])
            self.assertLessEqual({'crm.lead.message_post', 'crm.lead.action_set_lost'}, set(ready['unsafe_paths']))
            with patch.object(activity_model, '_action_done', direct_done):
                self.assertIn(path, self._ready()['unsafe_paths'])
                envelope = self._envelope(ready)
                self._assert_unsafe_dispatch(envelope, lambda: self._post_eligibility_feedback(activity, envelope),
                                             lambda: self._activity_effects(activity, self.lead))
            self.assertFalse(posted)
            envelope = self._envelope(ready)
            reply = self._post_eligibility_feedback(activity, envelope)
            self.assertIn(reply.get('result'), self.lead.message_ids.ids, reply)
            self.assertEqual(posted, self.lead.ids)
            self.assertFalse(activity.active)
            self.assertEqual(self._ledger(envelope).outcome, 'applied')

    def _check_base_notification_paths(self, ready, activity, *, apply_eligible):
        blocked = set()
        for path, dispatch in (
            ('crm.lead.message_post', self._post_eligibility_note),
            ('mail.activity.action_feedback', lambda envelope: self._post_eligibility_feedback(activity, envelope)),
        ):
            envelope = self._envelope(ready)
            if self._untraced_refusal(ready, path, envelope, lambda: dispatch(envelope),
                                      lambda: self._activity_effects(activity, self.lead)):
                blocked.add(path)
            elif apply_eligible:
                result = dispatch(envelope)['result']
                message_id = result['message_id'] if path == 'crm.lead.message_post' else result
                self.assertIn(message_id, self.lead.message_ids.ids)
                if path == 'mail.activity.action_feedback':
                    self.assertFalse(activity.active)
        return blocked

    def test_push_configuration_blocks_protected_notifications(self):
        self._sign_in(self._test_user)
        activity = self._eligibility_activity()
        self.lead.message_subscribe(partner_ids=self.other_rep.partner_id.ids, subtype_ids=[self.env.ref('mail.mt_note').id])
        config = self.env['ir.config_parameter'].sudo()
        config.set_str('mail.web_push_vapid_public_key', 'fixture public value')
        config.set_str('mail.web_push_vapid_private_key', 'fixture private value')
        with patch('odoo.addons.mail.models.mail_thread.push_to_end_point') as send:
            ready = self._ready()
            blocked = self._check_base_notification_paths(ready, activity, apply_eligible=True)
            self.env['mail.push.device'].sudo().create({
                'partner_id': self.other_rep.partner_id.id, 'endpoint': 'https://example.test/offline-eligibility', 'keys': '{}',
            })
            config.set_str('mail.web_push_vapid_private_key', '')
            self.assertEqual('crm.lead.message_post' in self._ready()['unsafe_paths'], 'crm.lead.message_post' in blocked)
            config.set_str('mail.web_push_vapid_private_key', 'fixture private value')
            report = self._ready()
            self.assertTrue({'crm.lead.message_post', 'mail.activity.action_feedback', 'crm.lead.action_set_lost'} <= set(report['unsafe_paths']))
            self.assertEqual('crm.lead.web_save' in report['unsafe_paths'], 'crm.lead.web_save' in ready['unsafe_paths'])
            envelope = self._envelope(ready)
            self._assert_unsafe_dispatch(envelope, lambda: self._post_eligibility_note(envelope),
                                         lambda: self._lead_effects(self.lead))
            self._assert_no_apply(envelope)
            self.assertEqual(self._save(self._envelope(report), {'priority': '2'})['result'][0]['priority'], '2')
            send.assert_not_called()

    @mute_logger('odoo.http')
    def test_installed_crm_sms_notification_eligibility(self):
        self._sign_in(self._test_user)
        activity = self._eligibility_activity()
        ready = self._ready()
        self.assertTrue(ready['ready'])
        self.assertNotIn('sms', offline._allowed_modules())
        if 'sms.sms' not in self.env:
            self._check_base_notification_paths(ready, activity, apply_eligible=True)
            return

        sms = self.env['sms.sms'].sudo()
        sms_count = sms.search_count([])
        with patch.object(type(sms), 'send', autospec=True) as send:
            self._check_base_notification_paths(ready, activity, apply_eligible=True)
            self.assertEqual(sms.search_count([]), sms_count)
            send.assert_not_called()
        if 'base.automation' not in self.env:
            return

        activity = self._eligibility_activity()
        messages = self.lead.message_ids
        paths = {'crm.lead.message_post', 'mail.activity.action_feedback'}
        for model, values in (
            ('crm.lead', {'state': 'sms'}),
            ('mail.message', {'state': 'object_write', 'update_path': 'message_type', 'value': 'sms'}),
        ):
            with self.subTest(model=model):
                rule, _action = self._policy_rule(model, **values)
                with self._stable_http_registry(), patch.object(type(sms), 'send', autospec=True) as send:
                    report = self._ready()
                    self.assertTrue(report['ready'])
                    self.assertLessEqual(paths, set(report['unsafe_paths']))
                    for dispatch in (self._post_eligibility_note, lambda env: self._post_eligibility_feedback(activity, env)):
                        envelope = self._envelope(report)
                        self._assert_unsafe_dispatch(envelope, lambda: dispatch(envelope),
                                                     lambda: self._activity_effects(activity, self.lead))
                        self._assert_no_apply(envelope)
                    self.assertEqual(self.lead.message_ids, messages)
                    self.assertTrue(activity.active)
                    self.assertEqual(sms.search_count([]), sms_count)
                    send.assert_not_called()
                rule.active = False

    @mute_logger('odoo.http')
    def test_sms_preference_and_untraced_sms_hook_block_notifications(self):
        if 'sms.sms' not in self.env:
            self.skipTest('sms is not installed')
        self._sign_in(self._test_user)
        activity = self._eligibility_activity()
        ready = self._ready()
        paths = {'crm.lead.message_post', 'mail.activity.action_feedback'}
        self.assertTrue(ready['ready'])
        self.assertTrue(paths.isdisjoint(ready['unsafe_paths']))
        notification_type = self.env['res.users']._fields['notification_type']

        def untraced_notify(*args, **kwargs):
            self.fail('An untraced SMS hook must not run')

        untraced_notify.__module__ = 'odoo.addons.offline_routes_test_extension.models.crm_lead'
        for policy, change in (
            ('sms preference', patch.object(notification_type, 'selection', [*notification_type.selection, ('sms', 'SMS')])),
            ('untraced hook', patch.object(type(self.lead), '_notify_thread_by_sms', untraced_notify)),
        ):
            with self.subTest(policy=policy), change:
                self.assertLessEqual(paths, set(self._ready()['unsafe_paths']))
                for dispatch in (self._post_eligibility_note, lambda env: self._post_eligibility_feedback(activity, env)):
                    envelope = self._envelope(ready)
                    self._assert_unsafe_dispatch(envelope, lambda: dispatch(envelope),
                                                 lambda: self._activity_effects(activity, self.lead))
                    self._assert_no_apply(envelope)

    def _bearer_key(self, user, scope='rpc'):
        expiration = datetime.now() + timedelta(hours=1)
        return self.env['res.users.apikeys'].with_user(user).sudo()._generate(scope, 'Offline metrics test', expiration)

    def _metrics(self, key):
        return self.url_open(_METRICS, headers={'Authorization': f'Bearer {key}'}, allow_redirects=False)

    @contextmanager
    def _native_diagnostics(self):
        output = StringIO()
        capture = logging.StreamHandler(output)
        capture.setFormatter(JSONFormatter())
        with ExitStack() as stack:
            stack.callback(capture.close)
            for name in (
                'odoo.api', 'odoo.http', 'odoo.http.server', 'odoo.http.server.headers', 'odoo.service.model',
                'odoo.sql_db', 'odoo.addons.base.models.ir_http',
            ):
                logger = logging.getLogger(name)
                stack.callback(logger.setLevel, logger.level)
                stack.enter_context(patch.object(logger, 'handlers', [capture]))
                stack.enter_context(patch.object(logger, 'propagate', False))
                logger.setLevel(logging.DEBUG)
            yield output

    def test_guarded_diagnostics_keep_business_values_private(self):
        self._sign_in(self._test_user)
        envelope = self._envelope(self._ready())
        marker = 'private-guard-diagnostic'
        values = {'name': marker}
        with self._native_diagnostics() as captured:
            self.assertIn('result', self._save(envelope, values))
            error = ValidationError(marker)
            error.context = {'note': marker}
            with patch.object(dataset, 'call_kw', side_effect=error):
                reply = self._save(self._envelope(self._ready()), values)
            self._error(reply, 'odoo.exceptions.ValidationError')
            self.assertEqual(reply['error']['data']['debug'], '')
            self.assertFalse(marker in repr(reply), 'The guarded error exposed a business value')
        logs = captured.getvalue()
        self.assertIn('CRM offline request: ValidationError', logs)
        self.assertIn(f'POST {_GUARDED_SAVE}', logs)
        self.assertFalse(marker in logs, 'Native diagnostics exposed a guarded business value')

        with self._native_diagnostics() as captured:
            self._result('/web/dataset/call_kw/crm.lead/web_save', {
                'model': 'crm.lead', 'method': 'web_save', 'args': [self.lead.ids, {'name': f'{marker}-online'}],
                'kwargs': {'specification': {}},
            })
        sources = {json.loads(line)['name'] for line in captured.getvalue().splitlines() if f'{marker}-online' in line}
        self.assertTrue({'odoo.service.model', 'odoo.sql_db'} <= sources,
                        'Expected ordinary RPC and SQL diagnostics to remain visible')

    def test_guarded_meeting_date_diagnostics_keep_context_private(self):
        start = datetime(2026, 6, 17, 9)
        self.env['calendar.event'].with_user(self._test_user).create({
            'name': 'Offline diagnostic meeting', 'start': start, 'stop': start + timedelta(hours=1),
            'opportunity_id': self.lead.id,
        })
        self._sign_in(self._test_user)
        envelope = self._envelope(self._ready())
        for url, priority in ((_GUARDED_SAVE, '2'), ('/web/dataset/call_kw/crm.lead/web_save', '3')):
            with self.subTest(url=url):
                marker = f'OfflineFixture/InvalidTimezone{priority}'
                params = {
                    'model': 'crm.lead', 'method': 'web_save', 'args': [self.lead.ids, {'priority': priority}],
                    'kwargs': {
                        'context': {'allowed_company_ids': [self.company.id], 'tz': marker},
                        'specification': {'meeting_display_date': {}},
                    },
                }
                if url == _GUARDED_SAVE:
                    params['offline'] = envelope
                with self._native_diagnostics() as captured:
                    self.assertEqual(self._result(url, params), [{
                        'id': self.lead.id, 'meeting_display_date': start.date().isoformat(),
                    }])
                logs = captured.getvalue()
                tz_logs = [record for record in map(json.loads, logs.splitlines())
                           if record['name'] == 'odoo.api' and record['funcName'] == 'tz']
                self.assertTrue(tz_logs, 'Expected an ORM timezone diagnostic')
                if url == _GUARDED_SAVE:
                    self.assertFalse(marker in logs, 'Native diagnostics exposed the guarded timezone')
                    for record in tz_logs:
                        self.assertFalse({'exc_info', 'exc_text', 'stack_info'} & record.keys())
                        self.assertNotIn('Traceback', record['message'])
                else:
                    self.assertTrue(any(
                        record['message'] == f'Invalid timezone {marker!r}' and marker in record.get('exc_info', '')
                        for record in tz_logs
                    ), 'Expected the ordinary timezone diagnostic and exception details')

    def test_guarded_webhook_diagnostics_keep_payload_private(self):
        initial = self._automation_save_report()
        name_field = self.env['ir.model.fields']._get('crm.lead', 'name')
        url = 'http://127.0.0.1:1/fixture-webhook-destination'
        rule, action = self._policy_rule('crm.lead', state='webhook', webhook_url=url)
        action.sudo().webhook_field_ids = [Command.link(name_field.id)]
        rule.filter_domain = repr([('id', '=', self.lead.id)])
        callback_detail = 'fixture-webhook-callback-detail'
        call_kw = dataset.call_kw
        should_retry = True

        def retry_once(*args, **kwargs):
            nonlocal should_retry
            result = call_kw(*args, **kwargs)
            if should_retry:
                should_retry = False
                raise ConcurrencyError
            return result

        with self._stable_http_registry():
            ready = self._ready()
            self.assertEqual(ready['unsafe_paths'], initial['unsafe_paths'])
            for guarded in (True, False):
                with self.subTest(guarded=guarded):
                    name = f'fixture-webhook-lead-{guarded}'
                    with (
                        self.assertLogs('odoo.addons.base.models.ir_actions', level='DEBUG') as logs,
                        patch('requests.post', side_effect=RequestsConnectionError(callback_detail)) as send,
                    ):
                        if guarded:
                            with patch.object(dataset, 'call_kw', side_effect=retry_once) as apply:
                                reply = self._save(self._envelope(ready), {'name': name})
                            self.assertEqual(apply.call_count, 2)
                            self.assertEqual(reply.get('result'), [{'id': self.lead.id, 'name': name}])
                        else:
                            self._result('/web/dataset/call_kw/crm.lead/web_save', {
                                'model': 'crm.lead', 'method': 'web_save', 'args': [self.lead.ids, {'name': name}],
                                'kwargs': {'context': {'allowed_company_ids': [self.company.id]}, 'specification': {}},
                            })
                    send.assert_called_once()
                    self.assertEqual(send.call_args.args, (url,))
                    body = send.call_args.kwargs['data']
                    self.assertEqual(json.loads(body)['name'], name)
                    messages = [record.getMessage() for record in logs.records]
                    if guarded:
                        self.assertFalse(any(value in line for value in (name, url, callback_detail) for line in logs.output),
                                         'Native webhook diagnostics exposed guarded data')
                        self.assertEqual({record.funcName for record in logs.records}, {
                            '_run_action_webhook', '_add_post_rollback', '_add_post_commit',
                        })
                    else:
                        self.assertEqual(messages, [
                            f'Webhook call to {url}', f'POST JSON data for webhook call: {body}',
                            f'Webhook call to {url} - start', f'Webhook call failed: {callback_detail}',
                        ])

    def test_metrics_bearer_diagnostics_keep_authorization_private(self):
        self.authenticate(None, None)
        key = self._bearer_key(self.system_user)
        marker = 'private-bearer-diagnostic'
        with self._native_diagnostics() as captured:
            response = self._metrics(key)
            with patch.object(type(self.env['res.users.apikeys']), '_check_credentials', side_effect=RuntimeError(marker)):
                refused = self._metrics(key)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(refused.status_code, 403)
        logs = captured.getvalue()
        self.assertIn(f'GET {_METRICS}', logs)
        self.assertIn('CRM offline request: RuntimeError', logs)
        self.assertFalse(key in logs or key[:INDEX_SIZE] in logs, 'Native diagnostics exposed bearer credentials')
        self.assertFalse(marker in logs or marker in refused.text, 'Authentication exposed a private diagnostic')
        self.assertNotIn('res_users_apikeys', logs)

    def test_metrics_failed_collection_keeps_query_private(self):
        self.authenticate(None, None)
        key = self._bearer_key(self.system_user)
        marker = 'private-metrics-query'
        model = type(self.env['crm.offline.operation'])

        def failed_collection(operations):
            return operations.env.execute_query(SQL('SELECT %s::integer', marker))

        with self._native_diagnostics() as captured, patch.object(model, '_get_offline_metric_samples', failed_collection):
            response = self._metrics(key)
        self.assertEqual(response.status_code, 500)
        logs = captured.getvalue()
        self.assertIn('CRM offline database diagnostic', logs)
        self.assertFalse(marker in logs or marker in response.text, 'The failed scrape exposed a query value')
        self.assertNotIn('bad query:', logs)
        self.assertNotIn('SELECT', response.text)
        self.assertEqual(self._metrics(key).status_code, 200)

    def test_metrics_bearer_authentication(self):
        self.assertNotEqual(self.system_user.id, SUPERUSER_ID)
        self.authenticate(None, None)
        with mute_logger('odoo.http'):
            missing_key = self.url_open(_METRICS, allow_redirects=False)
            self.assertEqual(missing_key.status_code, 401)
            self.assertEqual(missing_key.headers['WWW-Authenticate'].lower(), 'bearer')
            self.assertEqual(self._metrics(self._bearer_key(self.system_user, 'offline-routes-test')).status_code, 401)
            self.assertEqual(self._metrics(self._bearer_key(self._test_user)).status_code, 403)
        bearer = self._metrics(self._bearer_key(self.system_user))
        self.assertEqual(bearer.status_code, 200)
        self.assertEqual(bearer.headers['Cache-Control'], 'no-store')

        self._sign_in(self.system_user)
        self.assertEqual(self.url_open(_METRICS, allow_redirects=False).status_code, 401)
        navigation = self.url_open(_METRICS, allow_redirects=False, headers={
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-User': '?1',
        })
        self.assertEqual(navigation.status_code, 200)
        self.assertEqual(navigation.headers['Cache-Control'], 'no-store')
        self.assertEqual(navigation.headers['Content-Type'], bearer.headers['Content-Type'])

    def test_metrics_empty_ready_ledger(self):
        ledger = self.env['crm.offline.operation'].sudo()
        self.assertFalse(ledger.search_count([]))
        self.authenticate(None, None)
        key = self._bearer_key(self.system_user)
        expected = {
            'crm_offline_guard_ready': '1',
            'crm_offline_unconfirmed_operations': '0',
            'crm_offline_oldest_unconfirmed_seconds': '0',
            'crm_offline_operations_with_duplicates_24h': '0',
            'crm_offline_applied_on_resend_24h': '0',
            'crm_offline_applied_24h': '0',
            'crm_offline_rejected_24h': '0',
            **{f'crm_offline_reported_delay_seconds{{quantile="{quantile}"}}': 'NaN'
               for quantile in ('0.5', '0.95', '0.99')},
        }
        for populated in (False, True):
            with self.subTest(populated=populated):
                if populated:
                    ledger.create({
                        'user_id': self._test_user.id, 'outcome': 'noop', 'model_name': 'crm.lead',
                        'method': 'action_unarchive', 'applied_on_resend': True, 'confirmed_date': ledger.env.cr.now(),
                    })
                    ledger.create({
                        'user_id': self._test_user.id, 'outcome': 'rejected', 'rejection_code': 'unsafe',
                        'confirmed_date': ledger.env.cr.now(),
                    })
                    del expected['crm_offline_applied_24h'], expected['crm_offline_rejected_24h']
                    expected.update({
                        'crm_offline_applied_on_resend_24h': '1',
                        'crm_offline_applied_24h{method="action_unarchive",model="crm.lead"}': '1',
                        'crm_offline_rejected_24h{code="unsafe"}': '1',
                    })
                response = self._metrics(key)
                self.assertEqual(response.status_code, 200)
                self.assertCountEqual([line for line in response.text.splitlines() if not line.startswith('#')],
                                      [f'{name} {value}' for name, value in expected.items()])

    def test_metrics_samples_and_distinct_health(self):
        ledger = self.env['crm.offline.operation'].sudo()
        ledger.search([]).unlink()
        self._sign_in(self._test_user)
        ready = self._ready()
        now = datetime.now(UTC).replace(microsecond=0)
        reported = now - timedelta(seconds=90)
        envelope = self._envelope(ready, resend=True, time=int(reported.timestamp()) * 1000)
        self.assertIn('result', self._save(envelope, {'priority': '2'}))
        for _ in range(2):
            receipt = self._save(envelope, {'priority': '2'})['result']['offline_applied']
            self.assertEqual(receipt['key'], envelope['op'])
        applied = self._ledger(envelope)
        self.assertEqual(applied.duplicate_count, 2)

        now = now.replace(tzinfo=None)
        recent = now - timedelta(minutes=3)
        old = now - timedelta(days=2)
        defaults = {'user_id': self._test_user.id, 'route_kind': 'call_kw', 'model_name': 'crm.lead', 'method': 'web_save'}
        rows = (
            (recent, {'outcome': 'noop', 'method': 'action_unarchive', 'confirmed_date': now,
                      'applied_on_resend': True, 'client_time': recent - timedelta(seconds=75)}),
            (recent, {'outcome': 'applied', 'confirmed_date': now, 'client_time': recent - timedelta(minutes=5)}),
            (recent, {'outcome': 'rejected', 'rejection_code': 'ValidationError'}),
            (old, {'outcome': 'applied', 'applied_on_resend': True, 'client_time': old - timedelta(hours=1),
                   'duplicate_count': 3, 'last_duplicate_date': recent}),
            (old - timedelta(days=1), {'outcome': 'applied', 'confirmed_date': now,
                                       'duplicate_count': 4, 'last_duplicate_date': old}),
            (old, {'outcome': 'rejected', 'confirmed_date': now, 'rejection_code': 'ValidationError'}),
        )
        seeded = ledger.create([
            dict(defaults, key=str(uuid4()), journal=str(uuid4()), sequence=1, **row) for _created, row in rows
        ])
        ledger.flush_model()
        # The ORM owns create_date and ignores values supplied to create or write.
        for record, created in zip(applied + seeded, [now - timedelta(seconds=60), *(date for date, _row in rows)]):
            self.env.cr.execute(SQL('UPDATE crm_offline_operation SET create_date = %s WHERE id = %s', created, record.id))
        (applied + seeded).invalidate_recordset(['create_date'])
        self.authenticate(None, None)
        key = self._bearer_key(self.system_user)
        with freeze_time(now):
            response = self._metrics(key)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['Content-Type'], 'text/plain; version=0.0.4; charset=utf-8')
        self.assertIn('# TYPE crm_offline_reported_delay_seconds gauge', response.text.splitlines())
        self.assertIn(
            '# HELP crm_offline_applied_on_resend_24h Applies and no-ops first recorded on resend in the last 24 hours.',
            response.text.splitlines(),
        )
        samples = [line.rsplit(' ', 1) for line in response.text.splitlines() if not line.startswith('#')]
        self.assertEqual(len(samples), len(dict(samples)))
        self.assertEqual({sample: float(value) for sample, value in samples}, {
            'crm_offline_guard_ready': 1,
            'crm_offline_unconfirmed_operations': 3,
            'crm_offline_oldest_unconfirmed_seconds': 172800,
            'crm_offline_applied_24h{method="action_unarchive",model="crm.lead"}': 1,
            'crm_offline_applied_24h{method="web_save",model="crm.lead"}': 2,
            'crm_offline_applied_on_resend_24h': 2,
            'crm_offline_rejected_24h{code="ValidationError"}': 1,
            'crm_offline_operations_with_duplicates_24h': 2,
            'crm_offline_reported_delay_seconds{quantile="0.5"}': 30,
            'crm_offline_reported_delay_seconds{quantile="0.95"}': 75,
            'crm_offline_reported_delay_seconds{quantile="0.99"}': 75,
        })
        with patch.object(offline, 'table_exists', return_value=False), \
                patch.object(self.env.registry, '_crm_offline_schema_ready', None), \
                patch.object(type(self.env['crm.offline.operation']), '_get_offline_metric_samples') as collect:
            del self.env.registry._crm_offline_schema_ready
            response = self._metrics(key)
            self.assertEqual(response.status_code, 200)
            self.assertEqual([line for line in response.text.splitlines() if not line.startswith('#')],
                             ['crm_offline_guard_ready 0'])
            collect.assert_not_called()
            health = self.url_open('/web/health', allow_redirects=False)
            self.assertEqual(health.status_code, 200)
            self.assertEqual(health.json(), {'status': 'pass'})

    def test_public_worker_serves_the_shared_resource(self):
        self.authenticate(None, None)
        response = self.url_open(_WORKER, allow_redirects=False)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['Content-Type'].split(';')[0], 'text/javascript')
        self.assertEqual(response.headers['Service-Worker-Allowed'], '/scoped_app/crm')
        with file_open('web/static/src/service_worker.js', 'rb') as worker:
            self.assertTrue(response.content == worker.read(), 'Expected the shared web worker bytes')
        root_worker = self.url_open('/web/service-worker.js', allow_redirects=False)
        self.assertEqual(root_worker.status_code, 200)
        self.assertNotEqual(root_worker.headers.get('Service-Worker-Allowed'), '/scoped_app/crm')

    def test_web_shell_keeps_native_eager_menus(self):
        self._sign_in(self._test_user)
        action = self.env.ref('base.action_partner_form')
        shell = self.url_open(f'/odoo/action-{action.id}/{self._test_user.partner_id.id}', allow_redirects=False)
        self.assertEqual(shell.status_code, 200)
        marker = 'odoo.loadMenusPromise = odoo.reloadMenus();'
        script, = [text for text in html.fromstring(shell.content).xpath('//head/script/text()') if marker in text]
        self.assertEqual(script.count(marker), 1)
        self.assertIn('let menuURL = "/web/webclient/load_menus";', script)
        self.assertIn('menuURL += `&lang=${lang}`;', script)
        self.assertIn('odoo.reloadMenus = () => fetch(menuURL, { cache: "no-store" }).then(res => res.json());', script)
        self.assertNotIn('scopedMenuBootstrap', script)
        self.assertNotIn('X-Odoo-Menu-Owner', script)

        menu_url = '/web/webclient/load_menus'
        header = 'X-Odoo-Menu-Owner'
        ordinary = self.url_open(menu_url, allow_redirects=False)
        opted_in = self.url_open(menu_url, headers={header: '1'}, allow_redirects=False)
        inherited_lang = self.url_open(f'{menu_url}&lang=en_US', allow_redirects=False)
        self.assertEqual((ordinary.status_code, opted_in.status_code, inherited_lang.status_code), (200, 200, 404))
        for response in (ordinary, opted_in):
            self.assertNotIn(header, response.headers)
            self.assertEqual(response.headers['Cache-Control'], 'no-store')
        self.assertEqual(ordinary.content, opted_in.content)

    def test_crm_keeps_native_web_shell_and_menu_routes(self):
        routes = dict(_generate_routing_rules({'crm', 'web'}, nodb_only=False))
        self.assertIs(routes['/odoo'].func.__func__, Home.web_client)
        self.assertIs(routes['/scoped_app/<path:subpath>'].func.__func__, Home.web_client)
        self.assertIs(routes['/web/webclient/load_menus'].func.__func__, Home.web_load_menus)

    def test_scoped_installer_manifest_matches_worker_scope(self):
        self.authenticate(None, None)
        install = self.url_open('/scoped_app?app_id=crm&path=scoped_app%2Fcrm')
        manifest_url, = html.fromstring(install.content).xpath('//link[@rel="manifest"]/@href')
        manifest = self.url_open(manifest_url).json()
        scope = self.url_open(_WORKER).headers['Service-Worker-Allowed']
        self.assertEqual(manifest['scope'], scope)
        self.assertEqual(manifest['start_url'], scope)
        self.assertNotIn('id', manifest)

    def test_guarded_routes_return_404_without_controller(self):
        self._sign_in(self._test_user)
        ready = self._ready()
        context = {'allowed_company_ids': [self.company.id]}
        calls = {
            _GUARDED_SAVE: {
                'model': 'crm.lead', 'method': 'web_save', 'args': [self.lead.ids, {'priority': '2'}],
                'kwargs': {'context': context, 'specification': {}},
            },
            '/crm/offline/call_button/crm.lead.action_restore': {
                'model': 'crm.lead', 'method': 'action_restore', 'args': [self.lead.ids], 'kwargs': {'context': context},
            },
            '/crm/offline/message_post': {
                'thread_model': 'crm.lead', 'thread_id': self.lead.id, 'context': context,
                'post_data': {'body': 'Offline route note', 'subtype_xmlid': 'mail.mt_note'},
            },
            '/crm/offline/lost': {'lead_ids': self.lead.ids, 'context': context},
        }
        payloads = {path: self.build_rpc_payload(dict(params, offline=self._envelope(ready))) for path, params in calls.items()}
        ledger = self.env['crm.offline.operation'].sudo()
        count = ledger.search_count([])
        ir_http = type(self.env['ir.http'])
        generate_rules = ir_http._generate_routing_rules
        invalidate_routing = self.env.transaction.invalidate_ormcache

        def without_offline_controller(model, modules, converters):
            for url, endpoint in generate_rules(model, modules, converters):
                if endpoint.__module__ != offline.__name__:
                    yield url, endpoint

        try:
            with patch.object(ir_http, '_generate_routing_rules', without_offline_controller), mute_logger('odoo.http'):
                invalidate_routing('routing')
                for path, payload in payloads.items():
                    with self.subTest(path=path, controller_present=False):
                        response = self.url_open(path, json=payload, allow_redirects=False)
                        self.assertEqual(response.status_code, 404)
                        self.assertEqual(ledger.search_count([]), count)
        finally:
            invalidate_routing('routing')

        eligibility_paths = {
            '/crm/offline/call_button/crm.lead.action_restore': 'crm.lead.action_restore',
            '/crm/offline/message_post': 'crm.lead.message_post',
            '/crm/offline/lost': 'crm.lead.action_set_lost',
        }
        wizard = self.env['crm.lead.lost'].sudo()
        for path, payload in payloads.items():
            with self.subTest(path=path, controller_present=True):
                def dispatch():
                    response = self.url_open(path, json=payload, allow_redirects=False)
                    self.assertEqual(response.status_code, 200)
                    reply = response.json()
                    self.assertEqual(reply['id'], payload['id'])
                    self.env.invalidate_all()
                    return reply

                envelope = payload['params']['offline']
                if not self._untraced_refusal(ready, eligibility_paths.get(path), envelope, dispatch,
                                              lambda: (self._lead_effects(self.lead), wizard.search_count([]))):
                    reply = dispatch()
                    operation = self._ledger(envelope)
                    self.assertIn('result', reply)
                    self.assertEqual(operation.user_id, self._test_user)

    def test_offline_json_routes_require_post(self):
        self._sign_in(self._test_user)
        payload = self.build_rpc_payload()
        for path in (_READY, _GUARDED_SAVE, '/crm/offline/call_button/crm.lead.action_restore',
                     '/crm/offline/lost', '/crm/offline/message_post'):
            for method in ('GET', 'PUT', 'OPTIONS'):
                with self.subTest(path=path, method=method):
                    response = self.url_open(path, method=method, json=payload, allow_redirects=False)
                    self.assertEqual(response.status_code, 405)
                    self.assertIn('POST', response.headers['Allow'].split(', '))

    def test_route_contracts(self):
        installed = self.env['ir.module.module'].search([('state', '=', 'installed')]).mapped('name')
        routes = dict(_generate_routing_rules(set(installed), nodb_only=False))
        for path, kind, auth, methods, readonly, scope in (
            (_READY, 'jsonrpc', 'user', ['POST'], False, None),
            ('/crm/offline/call_kw/<path:path>', 'jsonrpc', 'user', ['POST'], False, None),
            ('/crm/offline/call_button/<path:path>', 'jsonrpc', 'user', ['POST'], False, None),
            ('/crm/offline/lost', 'jsonrpc', 'user', ['POST'], False, None),
            ('/crm/offline/message_post', 'jsonrpc', 'user', ['POST'], False, None),
            (_METRICS, 'http', 'bearer', ['GET'], False, 'rpc'),
            (_WORKER, 'http', 'public', ['GET'], True, None),
        ):
            with self.subTest(path=path):
                routing = routes[path].routing
                cursor_mode = routing['readonly']
                if kind == 'jsonrpc':
                    self.assertIs(cursor_mode, offline._offline_write_cursor)
                    with self.debug_mode():
                        request = offline.request._get_current_object()
                        request.dispatcher = JsonRPCDispatcher(request)
                        cursor_mode = cursor_mode(None, None, {})
                self.assertEqual((routing['type'], routing['auth'], routing['methods'], cursor_mode, routing.get('bearer_scope')),
                                 (kind, auth, methods, readonly, scope))
        for path, auth in (
            ('/web/dataset/call_kw/<path:path>', 'user'),
            ('/web/dataset/call_button/<path:path>', 'user'),
            ('/mail/message/post', 'public'),
        ):
            with self.subTest(path=path):
                endpoint = routes[path]
                self.assertNotEqual(endpoint.__module__, offline.__name__)
                self.assertEqual(endpoint.routing['type'], 'jsonrpc')
                self.assertEqual(endpoint.routing['auth'], auth)


@tagged('post_install', '-at_install')
class TestCrmOfflineChatterAccess(BaseCommon, HttpCase):
    _test_user_groups = ('sales_team.group_sale_salesman',)

    def setUp(self):
        super().setUp()
        self.authenticate(self._test_user.login, self._test_user.login)

    def _fetch_chatter(self, *threads, request_list=('attachments', 'display_name')):
        fetch_params = []
        for thread in threads:
            params = {'thread_model': thread._name, 'thread_id': thread.id}
            fetch_params.extend([
                ['mail.thread', dict(params, request_list=request_list), len(fetch_params) + 1],
                ['/mail/thread/messages', params, len(fetch_params) + 2],
            ])
        payload = self.build_rpc_payload({
            'fetch_params': fetch_params,
            'context': {'uid': self.env.uid, 'allowed_company_ids': self.company.ids},
        })
        response = self.url_open('/mail/store', json=payload, allow_redirects=False)
        self.assertEqual(response.status_code, 200)
        reply = response.json()
        self.assertIn('result', reply, (reply.get('error') or {}).get('message'))
        self.assertEqual(reply['id'], payload['id'])
        return response.text, reply['result']

    def _create_chatter_lead(self):
        return self.env['crm.lead'].create({
            'name': 'Readable Chatter lead', 'type': 'opportunity',
            'user_id': self.env.uid, 'company_id': self.company.id, 'team_id': False,
        })

    def test_chatter_reuses_native_attachment_reads(self):
        lead = self._create_chatter_lead()
        message_file_name = 'message-only-file.txt'
        thread_file, message_file = self.env['ir.attachment'].create([
            {'name': name, 'res_model': lead._name, 'res_id': lead.id}
            for name in ('thread-file.txt', message_file_name)
        ])
        note = lead.message_post(
            body='Readable CRM note', subtype_xmlid='mail.mt_note', attachment_ids=(thread_file | message_file).ids,
        )
        message_file.sudo()._unlink_from_thread_and_notify(note)
        filter_attachments = offline._filter_crm_chatter_attachments
        query_counts = []

        def measured_filter(env, as_dict):
            data = as_dict()
            before = env.cr.sql_log_count
            result = filter_attachments(env, lambda: data)
            query_counts.append(env.cr.sql_log_count - before)
            return result

        with patch.object(offline, '_filter_crm_chatter_attachments', measured_filter):
            for load_attachments in (True, False):
                with self.subTest(load_attachments=load_attachments):
                    request_list = ('attachments', 'display_name') if load_attachments else ('display_name',)
                    _, result = self._fetch_chatter(lead, request_list=request_list)
                    self.assertEqual(result['mail.message'][0]['attachment_ids'], (thread_file | message_file).ids)
                    self.assertEqual({row['id'] for row in result['ir.attachment']}, {thread_file.id, message_file.id})
                    if load_attachments:
                        self.assertEqual(result['mail.thread'][0]['attachments'], thread_file.ids)
                    else:
                        self.assertNotIn('attachments', result['mail.thread'][0])
        self.assertEqual(query_counts, [0, 0])

        self.env['ir.access'].sudo().create({
            'name': 'Revoke a message-only CRM attachment',
            'model_id': self.env['ir.model']._get_id('ir.attachment'),
            'operation': 'r',
            'domain': repr([('id', '!=', message_file.id)]),
        })
        self.assertTrue(note.has_access('read'))
        self.assertFalse(message_file.has_access('read'))
        wire, result = self._fetch_chatter(lead, request_list=('display_name',))
        self.assertNotIn(message_file_name, wire)
        self.assertEqual(result['mail.message'][0]['attachment_ids'], thread_file.ids)
        self.assertEqual([row['id'] for row in result['ir.attachment']], thread_file.ids)

    def test_chatter_omits_revoked_attachment_from_mixed_store(self):
        lead = self._create_chatter_lead()
        denied_name = 'revoked-crm-fixture.txt'
        allowed, denied, partner_attachment = self.env['ir.attachment'].create([
            {'name': 'permitted-crm-fixture.txt', 'res_model': lead._name, 'res_id': lead.id},
            {'name': denied_name, 'res_model': lead._name, 'res_id': lead.id},
            {'name': 'permitted-contact-fixture.txt', 'res_model': self.partner._name, 'res_id': self.partner.id},
        ])
        note = lead.message_post(body='Permitted CRM note', subtype_xmlid='mail.mt_note', attachment_ids=(allowed | denied).ids)
        partner_note = self.partner.message_post(
            body='Permitted contact note', subtype_xmlid='mail.mt_note', attachment_ids=partner_attachment.ids,
        )
        wire, _ = self._fetch_chatter(lead, self.partner)
        self.assertIn(denied_name, wire)

        self.env['ir.access'].sudo().create({
            'name': 'Revoke one Chatter attachment',
            'model_id': self.env['ir.model']._get_id('ir.attachment'),
            'operation': 'r',
            'domain': repr([('id', '!=', denied.id)]),
        })
        self.assertFalse(self.env.su)
        self.assertTrue(lead.has_access('read'))
        self.assertTrue(allowed.has_access('read'))
        self.assertFalse(denied.has_access('read'))

        for other_threads in ((), (self.partner,)):
            with self.subTest(mixed=bool(other_threads)):
                wire, result = self._fetch_chatter(lead, *other_threads)
                self.assertNotIn(denied_name, wire)
                self.assertIn('__store_version__', result)
                attachment_rows = {row['id']: row['name'] for row in result['ir.attachment']}
                message_rows = {row['id']: row for row in result['mail.message']}
                thread_rows = {(row['model'], row['id']): row for row in result['mail.thread']}
                self.assertNotIn(denied.id, attachment_rows)
                self.assertEqual(attachment_rows[allowed.id], allowed.name)
                self.assertEqual(message_rows[note.id]['attachment_ids'], allowed.ids)
                self.assertIn('Permitted CRM note', str(message_rows[note.id]['body']))
                self.assertEqual(result['DataResponse'][0]['messages'], note.ids)
                self.assertTrue(thread_rows[lead._name, lead.id]['hasReadAccess'])
                self.assertEqual(thread_rows[lead._name, lead.id]['attachments'], allowed.ids)
                if other_threads:
                    self.assertEqual(attachment_rows[partner_attachment.id], partner_attachment.name)
                    self.assertEqual(message_rows[partner_note.id]['attachment_ids'], partner_attachment.ids)
                    self.assertEqual(thread_rows[self.partner._name, self.partner.id]['attachments'], partner_attachment.ids)

    def test_chatter_keeps_readable_history_after_related_revocations(self):
        lead = self._create_chatter_lead()
        allowed_file, denied_file = self.env['ir.attachment'].create([
            {'name': name, 'res_model': lead._name, 'res_id': lead.id}
            for name in ('allowed-file.txt', 'denied-file.txt')
        ])
        note = lead.message_post(
            body='Still readable CRM note', subtype_xmlid='mail.mt_note', attachment_ids=(allowed_file | denied_file).ids,
        )
        allowed_activity, denied_activity, archived_activity = self.env['mail.activity'].create([
            {
                'res_model_id': self.env['ir.model']._get_id(lead._name), 'res_id': lead.id,
                'user_id': self.env.uid, 'summary': summary, 'active': active,
            }
            for summary, active in [('Allowed CRM activity', True), ('Denied CRM activity', True), ('Archived CRM activity', False)]
        ])
        request_list = ('activities', 'attachments', 'display_name')
        denied_metadata = (denied_file.name, denied_activity.summary)
        wire, before = self._fetch_chatter(lead, request_list=request_list)
        for value in denied_metadata:
            self.assertIn(value, wire)
        self.assertEqual(before['mail.thread'][0]['activities'], (allowed_activity | denied_activity).ids)
        self.assertTrue(archived_activity.has_access('read'))

        self.env['ir.access'].sudo().create([
            {
                'name': f'Revoke one Chatter {record._name}',
                'model_id': self.env['ir.model']._get_id(record._name),
                'operation': 'r', 'domain': repr([('id', '!=', record.id)]),
            }
            for record in (denied_file, denied_activity)
        ])
        for record in (lead, note, allowed_file, allowed_activity):
            self.assertTrue(record.has_access('read'))
        for record in (denied_file, denied_activity):
            self.assertFalse(record.has_access('read'))

        wire, after = self._fetch_chatter(lead, request_list=request_list)
        for value in denied_metadata:
            self.assertNotIn(value, wire)
        thread = after['mail.thread'][0]
        self.assertTrue(thread['hasReadAccess'])
        self.assertEqual(thread['display_name'], lead.display_name)
        self.assertEqual(thread['activities'], allowed_activity.ids)
        self.assertEqual(thread['attachments'], allowed_file.ids)
        self.assertEqual([(row['id'], row['summary']) for row in after['mail.activity']], [(allowed_activity.id, allowed_activity.summary)])
        self.assertEqual([(row['id'], row['name']) for row in after['ir.attachment']], [(allowed_file.id, allowed_file.name)])
        message, = after['mail.message']
        self.assertEqual(message['id'], note.id)
        self.assertIn('Still readable CRM note', str(message['body']))
        self.assertEqual(message['attachment_ids'], allowed_file.ids)
        self.assertEqual(after['DataResponse'][0]['messages'], note.ids)
