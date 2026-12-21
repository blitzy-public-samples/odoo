# Part of Odoo. See LICENSE file for full copyright and licensing details.

import json
from unittest.mock import patch
from urllib.parse import urlsplit

from odoo.tests.common import (
    ChromeBrowser,
    ChromeBrowserException,
    HttpCase,
    new_test_user,
    run,
    tagged,
)

_PIPELINE = "/odoo/crm"
_TOUR = "crm_offline_mobile_tour"
_READ = "/web/dataset/call_kw/crm.lead/web_read"
_SAVE = "/web/dataset/call_kw/crm.lead/web_save"
_GUARDED_SAVE = "/crm/offline/call_kw/crm.lead/web_save"
_DRAG = "Wait for the touch drag to Mobile Review."
_SWIPE = "Wait for the swipe to Mobile New."
_CUT_READS = (
    "Open the uncached lead before the read drops.",
    "Open the uncached lead before the second read drops.",
)
_CUT_SAVE = "Save the edit before the send drops."
_RESTORE = (
    "Wait for the connection after Back.",
    "Wait for the connection after the saved view.",
    "Wait for the saved edit.",
)
_UI = (
    ".o_crm_offline_status, .o_crm_offline_review, .o_crm_offline_helper, "
    ".o_crm_offline_card_status, [data-menu='crm_install']"
)

_BROWSER_OBSERVERS = """(config) => {
    const evidence = window.crmOfflineTest = { sends: [], active: new Set(), offlineUI: false };
    const committed = new Map();
    const intake = new WeakMap();
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
        const tx = transaction.apply(this, args);
        if (this.name === 'offline_queue' && tx.mode === 'readwrite' && tx.objectStoreNames.contains('queue')) {
            tx.addEventListener('complete', () => {
                if (intake.has(tx)) {
                    committed.set(intake.get(tx), tx.durability === 'strict');
                }
            });
        }
        return tx;
    };
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (entry, ...args) {
        if (this.transaction.db.name === 'offline_queue' && this.name === 'queue') {
            intake.set(this.transaction, entry.key);
        }
        return add.call(this, entry, ...args);
    };
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    const paths = new WeakMap();
    XMLHttpRequest.prototype.open = function (method, url, ...args) {
        const target = new URL(url, location.href);
        if (method === 'POST' && target.origin === location.origin) {
            paths.set(this, target.pathname);
        }
        return open.call(this, method, url, ...args);
    };
    XMLHttpRequest.prototype.send = function (body) {
        const path = paths.get(this);
        if (path === config.guardedSave) {
            const { op, resend } = JSON.parse(body).params.offline;
            evidence.sends.push({ op, resend, strict: committed.get(op) === true });
        }
        if (path) {
            evidence.active.add(this);
            this.addEventListener('loadend', () => evidence.active.delete(this), { once: true });
        }
        return send.call(this, body);
    };
    if (config.desktop) {
        new MutationObserver((changes) => {
            evidence.offlineUI ||= Boolean(document.querySelector(config.ui)) ||
                changes.some(({ addedNodes }) => [...addedNodes].some((node) =>
                    node instanceof Element && (node.matches(config.ui) || node.querySelector(config.ui))
                ));
        }).observe(document, { childList: true, subtree: true });
    }
    evidence.waitFor = (predicate, message) => new Promise((resolve, reject) => {
        const until = performance.now() + 8000;
        const check = () => {
            const result = predicate();
            if (result) {
                resolve(result);
            } else if (performance.now() >= until) {
                reject(new Error(message));
            } else {
                requestAnimationFrame(check);
            }
        };
        check();
    });
    evidence.snapshot = async () => {
        await evidence.waitFor(() => !evidence.active.size, 'CRM requests did not finish.');
        const db = await new Promise((resolve, reject) => {
            const open = indexedDB.open('offline_queue');
            open.onupgradeneeded = () => open.transaction.abort();
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
        });
        try {
            const keys = await new Promise((resolve, reject) => {
                const request = db.transaction('queue').objectStore('queue').getAllKeys();
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            return {
                keys, sends: evidence.sends, offlineUI: evidence.offlineUI,
                viewport: [innerWidth, innerHeight], touch: navigator.maxTouchPoints,
            };
        } finally {
            db.close();
        }
    };
}"""


class _CrmOfflineBrowser(ChromeBrowser):
    def __init__(self, test_case, **kwargs):
        self.origin = urlsplit(test_case.base_url()).netloc
        self.cut = None
        self.link_down = False
        self.traffic = []
        self.edits = []
        self.mobile = test_case.touch_enabled
        super().__init__(test_case, **kwargs)
        config = {'guardedSave': _GUARDED_SAVE, 'ui': _UI, 'desktop': not self.mobile}
        self._websocket_request('Page.addScriptToEvaluateOnNewDocument', params={
            'source': f'({_BROWSER_OBSERVERS})({json.dumps(config)});',
        })
        if self.mobile:
            width, height = map(int, test_case.browser_size.split(','))
            self._websocket_request('Emulation.setDeviceMetricsOverride', params={
                'mobile': True, 'width': width, 'height': height, 'deviceScaleFactor': 1,
            })
            self._websocket_request('Emulation.setTouchEmulationEnabled', params={
                'enabled': True, 'maxTouchPoints': 1,
            })
            self.cleanup.callback(self._set_link, True)

    def _spawn_chrome(self, cmd):
        if self.mobile:
            cmd = [cmd[0], '--window-size=900,1100', *cmd[1:]]
        return super()._spawn_chrome(cmd)

    def _handle_request_paused(self, **params):
        request = params['request']
        url = urlsplit(request['url'])
        if url.netloc == self.origin and request['method'] == 'POST':
            path = url.path
            payload = json.loads(request.get('postData') or '{}').get('params', {}) if (
                path in (_READ, _SAVE, _GUARDED_SAVE) or path.endswith('/search_read')
            ) else {}
            args = payload.get('args', [])
            matches_read = self.mobile and path == _READ and args and args[0] == [self.test_case.uncached_id]
            matches_edit = self.mobile and path == _GUARDED_SAVE and args == [
                [self.test_case.edit_id], {'name': 'Mobile Edit Lead Saved'},
            ]
            first_cut = (self.cut in _CUT_READS and matches_read) or (self.cut == _CUT_SAVE and matches_edit)
            blocked = bool(self.link_down or first_cut)
            self.traffic.append((path, blocked))
            if path.endswith('/search_read') and payload.get('kwargs', {}).get('limit') == 200:
                if payload.get('model') in ('crm.stage', 'crm.lost.reason', 'res.users'):
                    self.test_case.prime_reads.append(payload['model'])
            if matches_edit:
                self.edits.append((payload['offline'], blocked))
            if blocked:
                self._websocket_send('Fetch.failRequest', params={
                    'requestId': params['requestId'], 'errorReason': 'InternetDisconnected',
                })
                if first_cut and not self.link_down:
                    self.test_case.cuts.append(self.cut)
                    self.cut = None
                    self._set_link(False)
                return
        super()._handle_request_paused(**params)

    def _set_link(self, online):
        self.link_down = not online
        self._websocket_send('Network.overrideNetworkState', params={
            'offline': not online, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1,
        })

    def _handle_console(self, type, args=None, **kwargs):
        text = args[0].get('value', '') if args else ''
        if self.mobile and type == 'log' and isinstance(text, str) and f'Tour {_TOUR} ' in text:
            if any(step in text for step in _RESTORE):
                self._set_link(True)
            elif self.cut is None:
                self.cut = next((step for step in (*_CUT_READS, _CUT_SAVE) if step in text), None)
                if _DRAG in text or _SWIPE in text:
                    run(lambda: self._touch_gesture(drag=_DRAG in text))
        super()._handle_console(type, args=args, **kwargs)

    def _evaluate(self, expression):
        reply = yield self._websocket_send('Runtime.evaluate', params={
            'expression': expression, 'returnByValue': True, 'awaitPromise': True,
        }, with_future=True)
        if details := reply.get('exceptionDetails'):
            raise AssertionError(details.get('exception', {}).get('description') or details['text'])
        return reply['result'].get('value')

    def _touch(self, kind, x=0, y=0):
        return self._websocket_send('Input.dispatchTouchEvent', params={
            'type': kind, 'touchPoints': [{'x': x, 'y': y}] if kind in ('touchStart', 'touchMove') else [],
        }, with_future=True)

    def _touch_gesture(self, *, drag):
        try:
            if drag:
                yield from self._drag_card()
            else:
                yield from self._swipe_back()
        except (AssertionError, ChromeBrowserException) as error:
            self._touch('touchCancel')
            if not self._result.done():
                self._result.set_exception(ChromeBrowserException(str(error)))

    def _drag_card(self):
        x, y, edge = yield from self._evaluate("""(() => {
            const card = [...document.querySelectorAll('.o_opportunity_kanban .o_kanban_record')]
                .find((node) => node.textContent.includes('Mobile Drag Lead'));
            const rect = card.getBoundingClientRect();
            return [rect.left + rect.width / 2, rect.top + 18, innerWidth - 8];
        })()""")
        yield self._touch('touchStart', x, y)
        yield from self._evaluate('new Promise((resolve) => setTimeout(resolve, 350))')
        yield self._touch('touchMove', x + 24, y)
        yield from self._evaluate("crmOfflineTest.waitFor(() => document.querySelector('.o_dragged'), "
                                  "'The long press did not pick up the card.').then(() => true)")
        yield self._touch('touchMove', edge, y)
        target = yield from self._evaluate("""crmOfflineTest.waitFor(() => {
            const title = [...document.querySelectorAll('.o_kanban_group .o_column_title')]
                .find((node) => node.textContent.trim() === 'Mobile Review');
            const { left } = title.closest('.o_kanban_group').getBoundingClientRect();
            return left < innerWidth / 2 && Math.max(left + 60, innerWidth / 2);
        }, 'The drag did not scroll to Mobile Review.')""")
        yield self._touch('touchMove', target, y)
        yield self._touch('touchEnd')

    def _swipe_back(self):
        x, y, distance = yield from self._evaluate("""crmOfflineTest.waitFor(() => {
            const renderer = document.querySelector('.o_opportunity_kanban .o_kanban_renderer');
            if (crmOfflineTest.active.size || document.querySelector('.o_crm_offline_status')) {
                return false;
            }
            const rect = renderer.getBoundingClientRect();
            const x = rect.left + rect.width * 0.12;
            const y = rect.top + (Math.min(rect.bottom, innerHeight) - rect.top) * 0.6;
            if (!renderer.contains(document.elementFromPoint(x, y))) {
                return false;
            }
            return [x, y, Math.min(renderer.scrollLeft, rect.width * 0.82)];
        }, 'The kanban was not ready for the swipe.')""")
        yield self._touch('touchStart', x, y)
        for fraction in (0.15, 0.3, 0.5, 0.7, 0.85, 0.95, 1):
            yield self._touch('touchMove', x + distance * fraction, y)
            yield from self._evaluate('new Promise((resolve) => requestAnimationFrame(() => resolve()))')
        yield self._touch('touchEnd')

    def _wait_code_ok(self, *args, **kwargs):
        super()._wait_code_ok(*args, **kwargs)
        evidence = self._websocket_request('Runtime.evaluate', params={
            'expression': 'crmOfflineTest.snapshot()', 'returnByValue': True, 'awaitPromise': True,
        })
        self.test_case.assertNotIn('exceptionDetails', evidence)
        self.test_case.evidence = evidence['result']['value']
        self.test_case.traffic = self.traffic
        self.test_case.edits = self.edits


class _CrmOfflineUiFixture:
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.salesperson = new_test_user(
            cls.env, login='crm-offline-sales', groups='base.group_user,sales_team.group_sale_salesman',
            name='CRM Offline Salesperson', lang='en_US',
            **({'odoobot_state': 'disabled'} if 'odoobot_state' in cls.env['res.users']._fields else {}),
        )
        cls.team = cls.env['crm.team'].create({
            'name': 'Mobile CRM Team', 'use_opportunities': True,
            'user_id': cls.salesperson.id, 'member_ids': [(6, 0, cls.salesperson.ids)],
        })
        cls.other_team = cls.env['crm.team'].create({'name': 'Other CRM Team', 'use_opportunities': True})
        cls.stage_new, cls.stage_review = cls.env['crm.stage'].create([
            {'name': name, 'sequence': sequence, 'team_ids': [(6, 0, cls.team.ids)]}
            for sequence, name in enumerate(('Mobile New', 'Mobile Review'), -2)
        ])

    @classmethod
    def _opportunity(cls, name, stage):
        return cls.env['crm.lead'].create({
            'name': name, 'type': 'opportunity', 'user_id': cls.salesperson.id,
            'team_id': cls.team.id, 'stage_id': stage.id, 'expected_revenue': 100,
        })

    def setUp(self):
        super().setUp()
        self.cuts = []
        self.prime_reads = []
        self.enterContext(patch('odoo.tests.common.ChromeBrowser', _CrmOfflineBrowser))


@tagged('post_install', '-at_install')
class TestCrmOfflineMobile(_CrmOfflineUiFixture, HttpCase):
    touch_enabled = True

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.env['crm.stage'].search([('team_ids', '=', False)]).write({'team_ids': [(4, cls.other_team.id)]})
        cls.drag_lead = cls._opportunity('Mobile Drag Lead', cls.stage_new)
        cls.edit_lead = cls._opportunity('Mobile Edit Lead', cls.stage_new)
        cls.uncached_lead = cls._opportunity('Mobile Uncached Lead', cls.stage_new)
        cls._opportunity('Mobile Review Lead', cls.stage_review)
        cls.edit_lead.activity_schedule('mail.mail_activity_data_todo', user_id=cls.salesperson.id)

    def test_mobile_375x667(self):
        self._check_mobile('375x667')

    def test_mobile_412x915(self):
        self._check_mobile('412x915')

    def _check_mobile(self, viewport):
        self.browser_size = viewport
        self.uncached_id = self.uncached_lead.id
        self.edit_id = self.edit_lead.id
        self.start_tour('/odoo', _TOUR, login=self.salesperson.login, timeout=120, code=f"""
            (async () => {{
                const wait = crmOfflineTest.waitFor;
                const crm = await wait(() => odoo.__WOWL_DEBUG__?.root.env.crmOffline,
                    'The CRM client did not start.');
                await wait(() => crm.offline.getKeyedReadiness('crm')?.ready,
                    'The guarded route did not become ready.');
                const menu = crm.env.services.menu;
                await menu.selectMenu(menu.getAll().find((item) => item.xmlid === 'crm.menu_crm_opportunities'));
                const switcher = await wait(() => document.querySelector('.o_cp_team_switcher.o-dropdown-caret'),
                    'The pipeline did not show the team picker.');
                switcher.click();
                const team = await wait(() => [...document.querySelectorAll('.crm_team_switcher_dropdown .dropdown-item')]
                    .find((item) => item.textContent.trim() === 'Mobile CRM Team'), 'The team picker did not show the team.');
                team.click();
                await wait(() => crm.state.pipelines.some((entry) => entry.teamId === {self.team.id}),
                    'The client did not save the selected team pipeline.');
                odoo.startTour('{_TOUR}', {{ debug: false }});
            }})()
        """)
        self.assertEqual(self.evidence['viewport'], [int(size) for size in viewport.split('x')])
        self.assertGreater(self.evidence['touch'], 0, 'Chrome did not enable touch.')
        self.assertEqual(self.cuts, [*_CUT_READS, _CUT_SAVE])
        self.assertEqual(len(self.edits), 2, 'Expected one failed send and one delivered resend.')
        (first, cut), (retry, cut_again) = self.edits
        self.assertTrue(cut)
        self.assertFalse(cut_again)
        self.assertEqual(first['op'], retry['op'])
        self.assertFalse(first['resend'])
        self.assertTrue(retry['resend'])
        self.assertIn({'op': first['op'], 'resend': False, 'strict': True}, self.evidence['sends'],
                      'The edit reached the transport before its strict journal commit.')
        self.assertFalse(self.evidence['keys'], 'The journal still contains work after recovery.')
        operation = self.env['crm.offline.operation'].search([('key', '=', first['op'])])
        self.assertEqual(len(operation), 1)
        self.assertEqual(operation.user_id, self.salesperson)
        self.assertEqual(operation.outcome, 'applied')
        self.assertEqual((operation.route_kind, operation.model_name, operation.method), ('call_kw', 'crm.lead', 'web_save'))
        self.assertEqual(operation.res_ids, {'crm.lead': self.edit_lead.ids})
        self.assertTrue(operation.applied_on_resend)
        self.assertEqual(operation.duplicate_count, 0)
        self.assertEqual(self.edit_lead.name, 'Mobile Edit Lead Saved')
        self.assertEqual(self.drag_lead.stage_id, self.stage_review)
        created = self.env['crm.lead'].search([('team_id', '=', self.team.id), ('name', '=', 'Mobile Created Lead')])
        self.assertEqual(len(created), 1)
        self.assertEqual(created.stage_id, self.stage_new)
        self.assertEqual(created.user_id, self.salesperson)


@tagged('post_install', '-at_install')
class TestCrmOfflineDesktop(_CrmOfflineUiFixture, HttpCase):
    browser_size = '1920x1080'

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.lead = cls._opportunity('Desktop CRM Lead', cls.stage_new)

    def test_healthy_desktop_uses_normal_crm_routes(self):
        self.browser_js(_PIPELINE, """(async () => {
            const wait = crmOfflineTest.waitFor;
            const menu = document.querySelector('.o_user_menu');
            menu.click();
            await wait(() => menu.getAttribute('aria-expanded') === 'true', 'The user menu did not open.');
            if (document.querySelector('[data-menu="crm_install"]')) {
                throw new Error('The desktop user menu shows Install CRM.');
            }
            menu.click();
            const card = await wait(() => [...document.querySelectorAll('.o_opportunity_kanban .o_kanban_record')]
                .find((node) => node.textContent.includes('Desktop CRM Lead')), 'The pipeline did not show the lead.');
            card.click();
            const field = await wait(() => document.querySelector('.o_form_renderer [name="name"] textarea'),
                'The lead form did not open.');
            if (field.value !== 'Desktop CRM Lead') {
                throw new Error('The form opened the wrong lead.');
            }
            field.focus();
            field.value = 'Desktop CRM Lead Saved';
            field.dispatchEvent(new InputEvent('input', { bubbles: true }));
            field.dispatchEvent(new Event('change', { bubbles: true }));
            field.blur();
            const save = await wait(() => document.querySelector('.o_form_dirty') &&
                document.querySelector('.o_form_button_save:not(:disabled)'), 'The form did not enable Save.');
            save.click();
            await wait(() => !document.querySelector('.o_form_dirty') &&
                document.querySelector('.o_form_renderer.o_form_saved [name="name"] textarea')
                    ?.value === 'Desktop CRM Lead Saved', 'The form did not show the saved edit.');
            console.log('test successful');
        })()""", ready="Boolean(document.querySelector('.o_user_menu'))", login=self.salesperson.login)
        self.assertEqual(self.evidence['viewport'], [1920, 1080])
        self.assertEqual(self.evidence['touch'], 0)
        self.assertFalse(self.evidence['offlineUI'], 'Healthy desktop rendered CRM offline controls.')
        self.assertFalse(self.evidence['keys'], 'A desktop edit left a journal entry.')
        self.assertFalse(self.evidence['sends'], 'A desktop edit dispatched a journaled request.')
        paths = [path for path, _blocked in self.traffic]
        self.assertIn(_READ, paths)
        self.assertIn(_SAVE, paths)
        self.assertFalse([path for path in paths if path.startswith('/crm/offline/')])
        self.assertFalse(self.prime_reads, 'Healthy desktop fetched CRM offline prerequisites.')
        self.assertEqual(self.lead.name, 'Desktop CRM Lead Saved')
        self.assertFalse(self.env['crm.offline.operation'].search_count([('user_id', '=', self.salesperson.id)]))
