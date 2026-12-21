# Part of Odoo. See LICENSE file for full copyright and licensing details.

from contextlib import contextmanager
from datetime import datetime, timedelta
from unittest.mock import patch
from uuid import uuid4

from odoo import SUPERUSER_ID, Command
from odoo.http.routing_map import _generate_routing_rules
from odoo.tests import HttpCase, tagged
from odoo.tests.common import flushing_cursor, mute_logger, new_test_user
from odoo.tools import file_open

from odoo.addons.base.tests.common import BaseCommon
from odoo.addons.crm.controllers import offline

_READY = '/crm/offline/ready'
_GUARDED_SAVE = '/crm/offline/call_kw/crm.lead.web_save'
_METRICS = '/crm/offline/metrics'
_WORKER = '/crm/offline/service-worker.js'


@tagged('post_install', '-at_install')
class TestCrmOfflineRoutes(BaseCommon, HttpCase):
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

    def _error(self, reply, name, code=None):
        self.assertFalse('result' in reply, 'Expected a JSON-RPC error')
        data = reply['error']['data']
        self.assertEqual(data['name'], name)
        if code is not None:
            self.assertEqual(data['arguments'], [code])

    def _refusal(self, reply, name, code):
        self._error(reply, f'{offline.__name__}.{name}', code)

    def _envelope(self, report, **values):
        return {
            'v': report['v'], 'ready': report['registry_hash'],
            'owner': f'{self.env.cr.dbname}:{self._test_user.id}',
            'op': str(uuid4()), 'journal': str(uuid4()), 'seq': 1, 'settled': 0,
            'intake': 'offline', 'resend': False, 'time': int(datetime.now().timestamp() * 1000),
            'trace': {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]},
            **values,
        }

    def _save(self, offline_envelope, values):
        return self._rpc(_GUARDED_SAVE, {
            'model': 'crm.lead', 'method': 'web_save', 'args': [[self.lead.id], values],
            'kwargs': {'context': {'allowed_company_ids': [self.company.id]},
                       'specification': {field: {} for field in values}},
            'offline': offline_envelope,
        })

    def _ledger(self, envelope):
        return self.env['crm.offline.operation'].sudo().search([('key', '=', envelope['op'])])

    def _assert_no_dispatch(self, envelope, name):
        self.assertFalse(self._ledger(envelope))
        self.assertFalse(self.env['crm.offline.journal'].sudo().search([('journal', '=', envelope['journal'])]))
        self.assertEqual(self.lead.name, name)

    def test_readiness_identity_and_wrap_key(self):
        self._sign_in(self._test_user)
        session = self._result('/web/session/get_session_info')
        ready = self._result(_READY)
        self.assertEqual(ready.keys(), {
            'ready', 'registry_hash', 'v', 'onchange_fields', 'unsafe_paths', 'access_signature', 'wrap_key',
            'lost_action_id',
        })
        self.assertEqual(ready['lost_action_id'], self.env.ref('crm.crm_lead_lost_action').id)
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
            supplied = self._result(_READY, {'uid': self.other_rep.id, 'owner': f'{self.env.cr.dbname}:{self.other_rep.id}'})
            self.assertTrue(ready['wrap_key'] == supplied['wrap_key'], 'The same owner must recover the same key')
            self._sign_in(self.other_rep)
            other = self._result(_READY, {'uid': self._test_user.id})
        self.assertTrue(ready['wrap_key'] != other['wrap_key'], 'Different owners must receive different keys')

    def test_readiness_requires_internal_session(self):
        for user, error, code in (
            (None, 'odoo.http.session.SessionExpiredException', None),
            (self.portal, f'{offline.__name__}.OfflineOwnerMismatch', 'owner'),
        ):
            with self.subTest(error=error), mute_logger('odoo.http'):
                if user:
                    self._sign_in(user)
                else:
                    self.authenticate(None, None)
                result = self._rpc(_READY)
                self._error(result, error, code)
                self.assertFalse({'wrap_key', 'access_signature'} & result['error']['data'].keys())

    def test_access_signature_tracks_access_rows_groups_and_companies(self):
        self._sign_in(self._test_user)
        previous = self._result(_READY)
        group = self.env['res.groups'].sudo().create({'name': 'Offline signature fixture'})
        self.env['ir.access'].sudo().create({
            'name': 'Offline signature fixture', 'group_id': group.id,
            'model_id': self.env['ir.model']._get_id('crm.lead'), 'operation': 'r',
        })
        current = self._result(_READY)
        self.assertTrue(previous['access_signature'] != current['access_signature'], 'Access row changed')
        self._test_user.sudo().group_ids = [Command.link(group.id)]
        self._sign_in(self._test_user)
        previous, current = current, self._result(_READY)
        self.assertTrue(previous['access_signature'] != current['access_signature'], 'Group membership changed')
        company = self.env['res.company'].sudo().create({'name': 'Offline signature company'})
        self._test_user.sudo().company_ids = [Command.link(company.id)]
        self._sign_in(self._test_user)
        previous, current = current, self._result(_READY)
        self.assertTrue(previous['access_signature'] != current['access_signature'], 'Company access changed')
        self.assertTrue(previous['wrap_key'] == current['wrap_key'], 'Company access must not rotate the queue key')

    def test_guarded_save_with_current_hash_after_compatibility_refusals(self):
        self._sign_in(self._test_user)
        ready = self._result(_READY)
        name = self.lead.name
        for changes, exception, code in (
            ({'ready': 'old-registry'}, 'OfflineGuardUnavailable', 'changed'),
            ({'v': ready['v'] + 1}, 'OfflineGuardUnavailable', 'changed'),
            ({'owner': f'{self.env.cr.dbname}:{self.other_rep.id}'}, 'OfflineOwnerMismatch', 'owner'),
        ):
            with self.subTest(changes=changes), mute_logger('odoo.http'):
                envelope = self._envelope(ready, **changes)
                self._refusal(self._save(envelope, {'name': 'Not applied'}), exception, code)
                self._assert_no_dispatch(envelope, name)
        envelope = self._envelope(self._result(_READY))
        reply = self._save(envelope, {'name': 'Saved by the current guard'})
        self.assertEqual(reply['result'], [{'id': self.lead.id, 'name': 'Saved by the current guard'}])
        self.assertEqual(self.lead.name, 'Saved by the current guard')
        operation = self._ledger(envelope)
        self.assertEqual(len(operation), 1)
        self.assertEqual(operation.outcome, 'applied')
        self.assertEqual(operation.user_id, self._test_user)

    def test_readiness_with_either_table_missing(self):
        self._sign_in(self._test_user)
        ready = self._result(_READY)
        self.assertTrue(ready['ready'])
        real_table_exists = offline.table_exists
        name = self.lead.name
        for missing in ('crm_offline_operation', 'crm_offline_journal'):
            with self.subTest(table=missing), mute_logger('odoo.http'), \
                    patch.object(self.env.registry, '_crm_offline_schema_ready', None), \
                    patch.object(offline, 'table_exists', side_effect=lambda cr, table: table != missing and real_table_exists(cr, table)):
                del self.env.registry._crm_offline_schema_ready
                report = self._result(_READY)
                self.assertIs(report['ready'], False)
                envelope = self._envelope(ready)
                self._refusal(self._save(envelope, {'name': 'Not applied'}), 'OfflineGuardUnavailable', 'not_ready')
                self._assert_no_dispatch(envelope, name)
        self.assertIs(self._result(_READY)['ready'], True)

    def test_onchange_and_dependent_field_flags(self):
        self._sign_in(self._test_user)
        lead = self.lead
        self.assertTrue(lead._has_onchange(lead._fields['stage_id'], [lead._fields['probability']]))
        ready = self._result(_READY)
        self.assertNotIn('stage_id', ready['onchange_fields'])
        self.assertNotIn('priority', ready['onchange_fields'])
        onchange = lead._onchange_methods
        priority = lead.priority
        with mute_logger('odoo.http'), patch.dict(onchange, {'priority': [lambda _record: None]}):
            self.assertIn('priority', self._result(_READY)['onchange_fields'])
            envelope = self._envelope(ready)
            self._refusal(self._save(envelope, {'priority': '2'}), 'OfflineOperationRefused', 'onchange')
            self.assertEqual(lead.priority, priority)
            self.assertEqual(self._save(self._envelope(ready, intake='online'), {'priority': '2'})['result'][0]['priority'], '2')
        self.assertNotIn('priority', self._result(_READY)['onchange_fields'])

    def test_readiness_detects_untraced_write_override(self):
        self._sign_in(self._test_user)
        ready = self._result(_READY)
        self.assertNotIn('crm.lead.web_save', ready['unsafe_paths'])
        lead_model = type(self.lead)
        write = lead_model.write

        def external_write(records, values):
            return write(records, values)

        external_write.__module__ = 'odoo.addons.offline_routes_test_extension.models.crm_lead'
        with mute_logger('odoo.http'), patch.object(lead_model, 'write', external_write):
            self.assertIn('crm.lead.web_save', self._result(_READY)['unsafe_paths'])
            name = self.lead.name
            envelope = self._envelope(ready)
            self._refusal(self._save(envelope, {'name': 'Not applied'}), 'OfflineOperationRefused', 'unsafe')
            self.assertEqual(self.lead.name, name)
        self.assertNotIn('crm.lead.web_save', self._result(_READY)['unsafe_paths'])

    @contextmanager
    def _stable_http_registry(self):
        # Per-request flushing would repeat the same outer transaction's registry signal.
        with flushing_cursor(self.cr), patch('odoo.tests.common._disable_flushing_cursor', True):
            yield

    def test_automation_eligibility_and_onchange_registration(self):
        if 'base.automation' not in self.env:
            self.skipTest('base_automation is not installed')
        self._sign_in(self._test_user)
        ready = self._result(_READY)
        self.assertNotIn('crm.lead.web_save', ready['unsafe_paths'])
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
                current = self._result(_READY)
                self.assertNotIn('crm.lead.web_save', current['unsafe_paths'])
                self.assertEqual(self._save(self._envelope(current), {'expected_revenue': 300})['result'][0]['expected_revenue'], 300)
            self.assertEqual(self.lead.name, 'Name from transactional automation')
            outer = actions.create({
                'name': 'Outer action group', 'model_id': model_id, 'state': 'multi',
                'base_automation_id': automation.id, 'usage': 'base_automation',
            })
            inner = actions.create({'name': 'Inner action group', 'parent_id': outer.id, 'state': 'multi'})
            actions.create({'name': 'Code action', 'parent_id': inner.id, 'state': 'code', 'code': 'action = False'})
            with self._stable_http_registry(), mute_logger('odoo.http'):
                current = self._result(_READY)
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
                    current = self._result(_READY)
                    self.assertIn('priority', current['onchange_fields'])
                    self.assertIn('crm.lead.web_save', current['unsafe_paths'])
                    self._refusal(self._save(self._envelope(current), {'priority': '3'}), 'OfflineOperationRefused', 'onchange')
                    self.assertNotEqual(self.lead.priority, '3')
            finally:
                onchange.unlink()
        finally:
            automation.unlink()
        restored = self._result(_READY)
        self.assertEqual(restored['onchange_fields'], ready['onchange_fields'])
        self.assertEqual(restored['unsafe_paths'], ready['unsafe_paths'])

    def _bearer_key(self, user, scope='rpc'):
        expiration = datetime.now() + timedelta(hours=1)
        return self.env['res.users.apikeys'].with_user(user).sudo()._generate(scope, 'Offline metrics test', expiration)

    def _metrics(self, key):
        return self.url_open(_METRICS, headers={'Authorization': f'Bearer {key}'}, allow_redirects=False)

    def test_metrics_bearer_authentication(self):
        self.assertNotEqual(self.system_user.id, SUPERUSER_ID)
        self.authenticate(None, None)
        with mute_logger('odoo.http'):
            missing_key = self.url_open(_METRICS, allow_redirects=False)
            self.assertEqual(missing_key.status_code, 401)
            self.assertEqual(missing_key.headers['WWW-Authenticate'].lower(), 'bearer')
            self.assertEqual(self._metrics(self._bearer_key(self.system_user, 'offline-routes-test')).status_code, 401)
            self.assertEqual(self._metrics(self._bearer_key(self._test_user)).status_code, 403)
        self.assertEqual(self._metrics(self._bearer_key(self.system_user)).status_code, 200)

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
        self._sign_in(self._test_user)
        ready = self._result(_READY)
        envelope = self._envelope(ready, resend=True, time=0)
        self.assertIn('result', self._save(envelope, {'priority': '2'}))
        self.assertIn('offline_applied', self._save(envelope, {'priority': '2'})['result'])
        self.env['crm.offline.operation'].sudo().create({
            'key': str(uuid4()), 'journal': envelope['journal'], 'sequence': 2, 'user_id': self._test_user.id,
            'outcome': 'rejected', 'rejection_code': 'unsafe', 'route_kind': 'call_kw',
            'model_name': 'crm.lead', 'method': 'web_save', 'create_date': datetime.now() - timedelta(minutes=1),
        })
        self.authenticate(None, None)
        key = self._bearer_key(self.system_user)
        response = self._metrics(key)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['Content-Type'], 'text/plain; version=0.0.4; charset=utf-8')
        samples = dict(line.rsplit(' ', 1) for line in response.text.splitlines() if not line.startswith('#'))
        self.assertEqual(samples['crm_offline_guard_ready'], '1')
        for sample in (
            'crm_offline_unconfirmed_operations',
            'crm_offline_oldest_unconfirmed_seconds',
            'crm_offline_applied_24h{method="web_save",model="crm.lead"}',
            'crm_offline_applied_on_resend_24h',
            'crm_offline_rejected_24h{code="unsafe"}',
            'crm_offline_operations_with_duplicates_24h',
            'crm_offline_reported_delay_seconds{quantile="0.5"}',
            'crm_offline_reported_delay_seconds{quantile="0.95"}',
            'crm_offline_reported_delay_seconds{quantile="0.99"}',
        ):
            with self.subTest(sample=sample):
                self.assertGreater(float(samples[sample]), 0)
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

    def test_guarded_routes_return_404_without_controller(self):
        self._sign_in(self._test_user)
        ready = self._result(_READY)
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

        for path, payload in payloads.items():
            with self.subTest(path=path, controller_present=True):
                response = self.url_open(path, json=payload, allow_redirects=False)
                self.assertEqual(response.status_code, 200)
                reply = response.json()
                self.assertEqual(reply['id'], payload['id'])
                self.assertIn('result', reply)
                self.assertEqual(self._ledger(payload['params']['offline']).user_id, self._test_user)

    def test_route_contracts(self):
        installed = self.env['ir.module.module'].search([('state', '=', 'installed')]).mapped('name')
        routes = dict(_generate_routing_rules(set(installed), nodb_only=False))
        for path, kind, auth, methods, readonly, scope in (
            (_READY, 'jsonrpc', 'user', None, False, None),
            ('/crm/offline/call_kw/<path:path>', 'jsonrpc', 'user', None, False, None),
            ('/crm/offline/call_button/<path:path>', 'jsonrpc', 'user', None, False, None),
            ('/crm/offline/lost', 'jsonrpc', 'user', None, False, None),
            ('/crm/offline/message_post', 'jsonrpc', 'user', ['POST'], False, None),
            (_METRICS, 'http', 'bearer', ['GET'], False, 'rpc'),
            (_WORKER, 'http', 'public', ['GET'], True, None),
        ):
            with self.subTest(path=path):
                routing = routes[path].routing
                self.assertEqual((routing['type'], routing['auth'], routing['methods'], routing['readonly'], routing.get('bearer_scope')),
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
