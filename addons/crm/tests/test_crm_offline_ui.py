# Part of Odoo. See LICENSE file for full copyright and licensing details.

import json
from datetime import timedelta
from functools import wraps
from time import monotonic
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

_TOUR = "crm_offline_mobile_tour"
_HELPER_TOUR = "crm_offline_mobile_helper_back_tour"
_PREVIEW_TOUR = "crm_offline_pending_preview_tour"
_READ = "/web/dataset/call_kw/crm.lead/web_read"
_SAVE = "/web/dataset/call_kw/crm.lead/web_save"
_GUARDED_SAVE = "/crm/offline/call_kw/crm.lead/web_save"
_PRIME_MODELS_BY_PATH = {
    f'/web/dataset/call_kw/{model}/search_read': model
    for model in ('crm.stage', 'crm.lost.reason', 'res.users')
}
_DRAG = "Wait for the touch drag to Mobile Review."
_SWIPE = "Wait for the swipe to Mobile New."
_PREVIEW_LEAD = "Mobile Pending Preview"
_CUT_PREVIEW = "Cut the connection before creating the pending opportunity."
_CUT_UNSAFE = "Cut the connection before exercising unsafe CRM controls."
_RESTORE_PREVIEW = "Restore the connection after the pending preview closes."
_PENDING_PREVIEW_SPACE = "Press Space on the pending opportunity preview."
_PENDING_PREVIEW_TAP = "Tap the pending opportunity preview."
_INSTALL_ONLINE = "Touch Install CRM online."
_INSTALL_DEGRADED = "Touch Install CRM while offline."
_INSTALL_URL = '/scoped_app?app_id=crm&path=scoped_app%2Fcrm'
_ROTTING_TOUCH = 'Touch the rotting filter while offline.'
_ROTTING_KEY = 'Press Enter on the rotting filter while offline.'
_ROTTING_DONE = 'Check both rotting refusals before trying the progress filter.'
_CUT_READS = (
    "Open the uncached lead before the read drops.",
    "Open the uncached lead before the second read drops.",
)
_CUT_SAVE = "Save the edit before the send drops."
_PENDING_CARD = "CRM offline tour rendered the pending edit."
_RESTORE = (
    "Wait for the connection after Back.",
    "Wait for the connection after the saved view.",
    "Wait for the saved edit.",
)
_UI = (
    ".o_crm_offline_status, .o_crm_offline_review, .o_crm_offline_helper, "
    ".o_crm_offline_card_status, .o_crm_offline_history_age, .o_crm_offline_activity_age, "
    ".o_crm_offline_note_status, [data-menu='crm_install']"
)

_BROWSER_OBSERVERS = """(config) => {
    const evidence = window.crmOfflineTest = { intakes: 0, sends: [], active: new Set(), offlineUI: false };
    if (!config.desktop) {
        // Chrome reports offline on loopback even while the test server is reachable.
        let online = true;
        Object.defineProperty(navigator, 'onLine', { get: () => online });
        evidence.setLinkOnline = (connected) => {
            if (online !== connected) {
                online = connected;
                window.dispatchEvent(new Event(online ? 'online' : 'offline'));
            }
        };
    }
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
            evidence.intakes++;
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
        if (!config.desktop && path === '/web/dataset/call_kw/crm.team/get_team_switcher_data') {
            this.addEventListener('load', () => {
                const data = this.status === 200 && JSON.parse(this.response).result;
                evidence.teamSwitcher = {
                    status: this.status, available: data?.available,
                    teams: data?.teams?.map(({ id, name }) => ({ id, name })),
                };
            }, { once: true });
        }
        if (path === config.guardedSave) {
            const { args: [ids, values], offline: { op, resend } } = JSON.parse(body).params;
            evidence.sends.push({ op, resend, strict: committed.get(op) === true });
            if (ids.length === 1 && ids[0] === config.dragLead && values.stage_id === config.reviewStage) {
                this.addEventListener('loadend', () => {
                    const { result, error } = this.status === 200 ? JSON.parse(this.response) : {};
                    evidence.dragReply = {
                        status: this.status,
                        applied: result?.[0]?.id === config.dragLead,
                        refusal: error?.data?.arguments?.[0],
                    };
                }, { once: true });
            }
        }
        if (path) {
            evidence.active.add(this);
            this.addEventListener('loadend', () => evidence.active.delete(this), { once: true });
        }
        return send.call(this, body);
    };
    if (config.desktop) {
        evidence.offlineUI = Boolean(document.querySelector(config.ui));
        new MutationObserver((changes) => {
            evidence.offlineUI ||= changes.some(({ type, target, addedNodes }) =>
                type === 'attributes' ? target.matches(config.ui) : [...addedNodes].some((node) =>
                    node instanceof Element && (node.matches(config.ui) || node.querySelector(config.ui))
                )
            );
        }).observe(document, {
            childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-menu'],
        });
    }
    evidence.waitFor = (predicate, message, timeout = 8000) => new Promise((resolve, reject) => {
        const until = performance.now() + timeout;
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
                keys, intakes: evidence.intakes, sends: evidence.sends, offlineUI: evidence.offlineUI,
                viewport: [innerWidth, innerHeight], touch: navigator.maxTouchPoints,
            };
        } finally {
            db.close();
        }
    };
}"""

_MOBILE_STARTUP = """async (teamId, teamName, run) => {
    const evidence = crmOfflineTest;
    const crm = await evidence.waitFor(() => window.odoo?.__WOWL_DEBUG__?.root?.env?.crmOffline,
        'The CRM client did not start.');
    const menu = crm.env.services.menu;
    const picker = () => document.querySelector('.o_cp_team_switcher');
    const choices = () => [...document.querySelectorAll('.crm_team_switcher_dropdown .dropdown-item')];
    const wait = async (predicate, message, timeout) => {
        try {
            return await evidence.waitFor(predicate, message, timeout);
        } catch (error) {
            const { action, config } = crm.action.currentController ?? {};
            throw new Error(`${error.message} ${JSON.stringify({
                path: location.pathname, action: action?.xml_id, view: config?.viewType,
                ownerActive: crm.ownerActive, ready: !!crm.getOfflineIntake()?.ready, degraded: crm.isDegraded(),
                teams: evidence.teamSwitcher, picker: picker()?.outerHTML, options: choices().map((el) => el.textContent.trim()),
            })}`);
        }
    };
    const select = async (xmlid) => {
        const item = menu.getAll().find((entry) => entry.xmlid === xmlid);
        if (!item?.actionID) {
            throw new Error(`The mobile menu does not offer ${xmlid}.`);
        }
        await menu.selectMenu(item);
    };
    const startupDeadline = performance.now() + 60_000;
    const waitForStartup = (predicate, message) => wait(predicate, message, startupDeadline - performance.now());
    await waitForStartup(() => crm.action.currentController && menu.getCurrentApp(),
        'The first mobile action did not load.');
    await waitForStartup(() => crm.ownerActive && crm.canCapture() && crm.getOfflineIntake()?.ready &&
        crm.offline.getKeyedReadiness('crm')?.ready, 'The mobile CRM owner and offline guard did not become ready.');
    evidence.openPipeline = async (savedSince = 0) => {
        await select('crm.menu_crm_opportunities');
        const switcher = await wait(() => picker()?.matches('.o-dropdown-caret') && picker(),
            'The pipeline did not show the team picker.');
        if (switcher.textContent.trim() !== teamName) {
            switcher.click();
            const team = await wait(() => choices().find((item) => item.textContent.trim() === teamName),
                `The team picker did not offer ${teamName} (${teamId}).`);
            team.click();
        }
        await wait(() => picker()?.textContent.trim() === teamName && crm.state.pipelines.some((entry) =>
            entry.teamId === teamId && entry.viewType === 'kanban' && entry.savedAt >= savedSince),
            `The client did not save the ${teamName} pipeline.`);
    };
    await run(crm, wait, select);
}"""


def _is_prime_request(model, payload):
    if payload.get('model') != model or payload.get('method') != 'search_read':
        return False
    match model, payload.get('kwargs'):
        case 'crm.stage', {
            'domain': ['|', ['team_ids', '=', False], ['team_ids', 'in', list()]],
            'fields': ['id', 'name', 'sequence', 'is_won', 'team_ids'],
        }:
            return True
        case 'crm.lost.reason', {'domain': [['active', '=', True]], 'fields': ['id', 'name']}:
            return True
        case 'res.users', {
            'domain': [['share', '=', False], ['crm_team_ids', 'in', list()]],
            'fields': ['id', 'display_name'],
        }:
            return True
    return False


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
        if self.mobile:
            config.update(dragLead=test_case.drag_lead.id, reviewStage=test_case.stage_review.id)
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
            self.page_targets = {}
            self._handlers['Target.targetCreated'] = self._record_page_target
            self._handlers['Target.targetInfoChanged'] = self._record_page_target
            self._websocket_request('Target.setDiscoverTargets', params={
                'discover': True, 'filter': [{'type': 'page'}, {'exclude': True}],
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
            request_id = params['requestId']
            if 'responseStatusCode' in params or 'responseErrorReason' in params:
                if self.link_down:
                    self._websocket_send('Fetch.failRequest', params={
                        'requestId': request_id, 'errorReason': 'InternetDisconnected',
                    })
                else:
                    self._websocket_send('Fetch.continueResponse', params={'requestId': request_id})
                return
            path = url.path
            prime_model = None if self.mobile else _PRIME_MODELS_BY_PATH.get(path)
            payload = json.loads(request.get('postData') or '{}').get('params', {}) if (
                path in (_READ, _SAVE, _GUARDED_SAVE) or prime_model
            ) else {}
            args = payload.get('args', [])
            matches_read = self.mobile and path == _READ and args and args[0] == [self.test_case.uncached_id]
            matches_edit = self.mobile and path == _GUARDED_SAVE and args == [
                [self.test_case.edit_id], {'name': 'Mobile Edit Lead Saved'},
            ]
            first_cut = (self.cut in _CUT_READS and matches_read) or (self.cut == _CUT_SAVE and matches_edit)
            blocked = bool(self.link_down or first_cut)
            self.traffic.append((path, blocked))
            if prime_model and _is_prime_request(prime_model, payload):
                self.test_case.prime_reads.append(prime_model)
            if matches_edit:
                self.edits.append((payload['offline'], blocked))
            if blocked:
                if first_cut and not self.link_down:
                    self.test_case.cuts.append(self.cut)
                    self.cut = None
                    self._set_link(False)
                self._websocket_send('Fetch.failRequest', params={
                    'requestId': request_id, 'errorReason': 'InternetDisconnected',
                })
                return
            if self.mobile:
                self._websocket_send('Fetch.continueRequest', params={
                    'requestId': request_id, 'interceptResponse': True,
                })
                return
        super()._handle_request_paused(**params)

    def _set_link(self, online):
        self.link_down = not online
        self._websocket_send('Runtime.evaluate', params={
            'expression': f'window.crmOfflineTest?.setLinkOnline({json.dumps(online)})',
        })

    def _handle_console(self, type, args=None, **kwargs):
        text = args[0].get('value', '') if args else ''
        if self.mobile and type == 'log' and isinstance(text, str):
            if text == _PENDING_CARD:
                self.test_case.pending_cards.append((self.link_down, len(self.edits)))
            elif text == _PENDING_PREVIEW_SPACE:
                run(self._activate_preview)
            elif text == _PENDING_PREVIEW_TAP:
                run(lambda: self._activate_preview((args[1]['value'], args[2]['value'])))
            elif text in (_CUT_PREVIEW, _CUT_UNSAFE):
                self.test_case.cuts.append(text)
                self._set_link(False)
            elif text == _RESTORE_PREVIEW:
                self._set_link(True)
            elif any(f'Tour {tour} ' in text for tour in (_TOUR, _HELPER_TOUR)):
                if any(step in text for step in _RESTORE):
                    self._set_link(True)
                elif _INSTALL_ONLINE in text or _INSTALL_DEGRADED in text:
                    run(lambda: self._touch_install(degraded=_INSTALL_DEGRADED in text))
                elif _ROTTING_TOUCH in text or _ROTTING_KEY in text:
                    if _ROTTING_TOUCH in text:
                        self.rotting_traffic_start = len(self.traffic)
                    run(lambda: self._activate_rotting(keyboard=_ROTTING_KEY in text))
                elif _ROTTING_DONE in text:
                    self.test_case.rotting_traffic = self.traffic[self.rotting_traffic_start:]
                elif self.cut is None:
                    self.cut = next((step for step in (*_CUT_READS, _CUT_SAVE) if step in text), None)
                    if _DRAG in text or _SWIPE in text:
                        run(lambda: self._touch_gesture(drag=_DRAG in text))
        super()._handle_console(type, args=args, **kwargs)

    def _activate_preview(self, touch_point=None):
        try:
            if touch_point:
                yield self._touch('touchStart', *touch_point)
                yield self._touch('touchEnd')
            else:
                keys = {'key': ' ', 'code': 'Space', 'windowsVirtualKeyCode': 32}
                yield self._websocket_send('Input.dispatchKeyEvent', params={
                    'type': 'keyDown', 'text': ' ', **keys,
                }, with_future=True)
                yield self._websocket_send('Input.dispatchKeyEvent', params={
                    'type': 'keyUp', **keys,
                }, with_future=True)
        except ChromeBrowserException as error:
            if not self._result.done():
                self._result.set_exception(error)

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

    def _tap_control(self, element):
        x, y = yield from self._evaluate(f"""crmOfflineTest.waitFor(() => {{
            const target = {element};
            if (target?.isConnected) {{
                const {{ left, top, width, height }} = target.getBoundingClientRect();
                return [left + width / 2, top + height / 2];
            }}
        }}, 'The control was not ready for touch.')""")
        yield self._touch('touchStart', x, y)
        yield self._touch('touchEnd')

    def _activate_rotting(self, *, keyboard):
        try:
            self.test_case.assertTrue(self.link_down, 'The rotting filter was exercised online.')
            if keyboard:
                yield from self._evaluate("""crmOfflineTest.waitFor(
                    () => crmOfflineTest.rottingTarget === document.activeElement,
                    'The rotting filter did not take keyboard focus.')""")
                for kind in ('keyDown', 'keyUp'):
                    yield self._websocket_send('Input.dispatchKeyEvent', params={
                        'type': kind, 'key': 'Enter', 'code': 'Enter', 'windowsVirtualKeyCode': 13,
                    }, with_future=True)
            else:
                yield from self._tap_control('crmOfflineTest.rottingTarget')
        except (AssertionError, ChromeBrowserException) as error:
            if not self._result.done():
                self._result.set_exception(ChromeBrowserException(str(error)))

    def _record_page_target(self, targetInfo):
        self.page_targets[targetInfo['targetId']] = targetInfo['url']

    def _touch_install(self, *, degraded):
        known = set(self.page_targets)
        cuts = self.test_case.cuts.copy()
        try:
            self.test_case.assertEqual(self.link_down, degraded, 'Install CRM was tapped in the wrong connection state.')
            yield from self._tap_control('crmOfflineTest.install?.link')
            if not degraded:
                yield from self._close_install_target(known)
            touches, activated = yield from self._evaluate("""[
                crmOfflineTest.install.touches, crmOfflineTest.install.activated ?? false,
            ]""")
            self.test_case.assertEqual(touches, ['touchstart', 'touchend'], 'Install CRM did not receive native touch.')
            self.test_case.assertTrue(activated, 'Install CRM did not receive a trusted, unprevented click.')
            yield from self._evaluate("""crmOfflineTest.waitFor(() => !document.querySelector('.o_burger_menu'),
                'Install CRM touch did not close the menu.')""")
            self.test_case.assertEqual(len(self.page_targets.keys() - known), int(not degraded),
                                       'Install CRM opened an unexpected tab.')
            if degraded:
                self.test_case.assertTrue(self.link_down, 'Install CRM restored the connection.')
                self.test_case.assertEqual(self.test_case.cuts, cuts, 'Install CRM made another connection cut.')
                self._logger.info('Degraded Install CRM touch passed the gate with no target or connection change.')
            yield from self._evaluate('crmOfflineTest.install.resolve()')
        except (AssertionError, ChromeBrowserException) as error:
            if not self._result.done():
                self._result.set_exception(ChromeBrowserException(str(error)))

    def _close_install_target(self, known):
        expected_url = self.test_case.base_url() + _INSTALL_URL
        deadline = monotonic() + 8
        while True:
            opened = self.page_targets.keys() - known
            self.test_case.assertLessEqual(len(opened), 1, 'Install CRM touch opened more than one tab.')
            if opened and self.page_targets[target := next(iter(opened))] == expected_url:
                result = yield self._websocket_send('Target.closeTarget', params={'targetId': target}, with_future=True)
                self.test_case.assertTrue(result['success'], 'Chrome did not close the CRM installer tab.')
                yield self._websocket_send('Page.bringToFront', with_future=True)
                self._logger.info('Install CRM touch opened and closed %s.', expected_url)
                return
            self.test_case.assertLess(monotonic(), deadline,
                                      f'Install CRM did not open {expected_url}: {[self.page_targets[id_] for id_ in opened]}')
            yield from self._evaluate('new Promise((resolve) => setTimeout(resolve, 50))')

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
            if (!renderer?.scrollLeft || crmOfflineTest.active.size || document.querySelector('.o_crm_offline_status')) {
                return false;
            }
            const rect = renderer.getBoundingClientRect();
            const x = rect.left + rect.width * 0.20;
            const y = rect.top + (Math.min(rect.bottom, innerHeight) - rect.top) * 0.6;
            if (!renderer.contains(document.elementFromPoint(x, y))) {
                return false;
            }
            return [x, y, Math.min(renderer.scrollLeft, rect.width * 0.74)];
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
        cls.stage_new.rotting_threshold_days = 1
        cls.rotting_lead = cls._opportunity('Mobile Rotting Lead', cls.stage_new)
        cls.rotting_lead.date_last_stage_update = cls.env.cr.now() - timedelta(days=3)
        cls.drag_lead = cls._opportunity('Mobile Drag Lead', cls.stage_new)
        cls.edit_lead = cls._opportunity('Mobile Edit Lead', cls.stage_new)
        cls.uncached_lead = cls._opportunity('Mobile Uncached Lead', cls.stage_new)
        cls._opportunity('Mobile Review Lead', cls.stage_review)
        cls.edit_lead.activity_schedule('mail.mail_activity_data_todo', user_id=cls.salesperson.id)

    def test_mobile_375x667(self):
        self._check_mobile('375x667')

    def test_mobile_412x915(self):
        self._check_mobile('412x915')

    def test_mobile_helper_back_412x915(self):
        self.env['crm.lead'].create([{
            'name': f'Mobile Scroll Lead {index + 1}', 'type': 'opportunity',
            'user_id': self.salesperson.id, 'team_id': self.team.id, 'stage_id': self.stage_review.id,
        } for index in range(12)])
        self._start_mobile_tour('412x915', _HELPER_TOUR)
        self.assertEqual(self.cuts, [_CUT_READS[0]])
        self.assertFalse(self.evidence['sends'], 'Returning to the pipeline sent a guarded write.')

    def test_pending_preview_space_and_touch(self):
        self.assertNotIn(
            'create', self._blocked_mobile_writes(),
            'Offline quick create is blocked. '
            'Install CRM on a fresh database with -i crm --skip-auto-install and no extra add-ons.',
        )
        self._start_mobile_tour('412x915', _PREVIEW_TOUR)
        self.assertEqual(self.cuts, [_CUT_PREVIEW])
        self.assertFalse(self.evidence['keys'], 'The pending create did not settle after reconnection.')
        created = self.env['crm.lead'].search([('team_id', '=', self.team.id), ('name', '=', _PREVIEW_LEAD)])
        self.assertEqual(len(created), 1)
        self.assertEqual(created.stage_id, self.stage_new)

    def test_sms_blocks_offline_stage_and_quick_create_controls(self):
        blocked = {'stage', 'create'}
        if self._blocked_mobile_writes() == blocked:
            self._check_mobile_write_controls('375x667', blocked)
            return
        lead_model = type(self.drag_lead)
        message_post = lead_model.message_post

        @wraps(message_post)
        def untraced_message_post(records, *args, **kwargs):
            return message_post(records, *args, **kwargs)

        untraced_message_post.__module__ = 'odoo.addons.offline_ui_test_extension.models.crm_lead'
        with patch.object(lead_model, 'message_post', untraced_message_post):
            self.assertEqual(self._blocked_mobile_writes(), blocked)
            self._check_mobile_write_controls('375x667', blocked)

    def _blocked_mobile_writes(self):
        login = self.salesperson.login
        self.authenticate(login, login)
        payload = self.build_rpc_payload({'owner': f'{self.env.cr.dbname}:{self.salesperson.id}'})
        response = self.url_open('/crm/offline/ready', json=payload)
        self.assertEqual(response.status_code, 200)
        reply = response.json()
        self.assertNotIn('error', reply)
        report = reply['result']
        self.assertTrue(report['ready'])
        unsafe = set(report['unsafe_paths'])
        path = 'crm.lead.web_save'
        return {action for action, suffix in (('stage', 'field:stage_id'), ('create', 'create'))
                if path in unsafe or f'{path}:{suffix}' in unsafe}

    def _check_mobile_write_controls(self, viewport, blocked):
        leads = self.env['crm.lead']
        team_domain = [('team_id', '=', self.team.id)]
        original_ids = leads.search(team_domain).ids
        self._run_mobile(viewport, """
            const blocked = %s;
            await crmOfflineTest.openPipeline();
            const dragCard = () => [...document.querySelectorAll('.o_opportunity_kanban .o_kanban_record')]
                .find((node) => node.textContent.includes('Mobile Drag Lead'));
            const quickAddButton = () => dragCard()?.closest('.o_kanban_group')?.querySelector('.o_kanban_quick_add');
            if (!blocked.includes('create')) {
                (await wait(quickAddButton, 'The stage did not show quick add online.')).click();
                (await wait(() => document.querySelector('.o_kanban_quick_create .o_kanban_cancel'),
                    'Quick create did not open online.')).click();
            }
            await wait(() => crm.state.keyAvailable && crm.state.lists.stages?.length &&
                crm.getOfflineIntake()?.ready && !document.querySelector('.o_kanban_quick_create') &&
                !crmOfflineTest.active.size, 'The selected pipeline did not finish preparing for offline use.');
            console.log(%s);
            await wait(() => !navigator.onLine && crm.isDegraded(), 'CRM did not detect the offline connection.');
            const card = await wait(dragCard, 'The saved lead did not render.');
            const quickAdd = await wait(() => {
                const button = quickAddButton();
                return (blocked.includes('create')
                    ? button?.classList.contains('o_disabled_offline')
                    : button?.hasAttribute('data-available-offline') && !button.classList.contains('o_disabled_offline'))
                    && button;
            }, 'Quick add did not match the guard eligibility.');
            const reason = 'This change has to be made while connected.';
            const why = await wait(() => [...document.querySelectorAll('.o_crm_offline_status button')]
                .find((button) => button.textContent.includes('Why are some actions unavailable?')),
                'The pipeline did not offer to explain unavailable actions.');
            why.click();
            await wait(() => Object.entries({ stage: 'Move to another stage:', create: 'Quick Create:' })
                .every(([action, label]) => [...document.querySelectorAll('.o_crm_offline_status_reasons li')]
                    .some((row) => row.textContent.includes(label) && row.textContent.includes(reason))
                    === blocked.includes(action)), 'The reasons did not match the guard eligibility.');
            if (card.hasAttribute('data-crm-stage-drag') === blocked.includes('stage')) {
                throw new Error('Stage dragging did not match the guard eligibility.');
            }
            if (blocked.includes('stage')) {
                const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
                if (card.dispatchEvent(space)) {
                    throw new Error('The gate did not refuse the stage drag shortcut.');
                }
                await wait(() => document.querySelector('.o_crm_offline_status [role="status"][aria-live="polite"]')
                    ?.textContent.includes(reason), 'Pressing Space did not announce the stage move reason.');
            }
            if (blocked.includes('create')) {
                quickAdd.click();
            }
            await new Promise(requestAnimationFrame);
            if (document.querySelector('.o_kanban_quick_create') || !card.isConnected || !crm.isDegraded()) {
                throw new Error('An unsafe control opened or left the pipeline.');
            }
            console.log('test successful');
        """ % (json.dumps(sorted(blocked)), json.dumps(_CUT_UNSAFE)))
        self.assertEqual(self.cuts, [_CUT_UNSAFE])
        self.assertEqual(self.evidence['intakes'], 0)
        self.assertFalse(self.evidence['keys'])
        self.assertFalse([path for path, _blocked in self.traffic if path in {
            _SAVE, _GUARDED_SAVE, f'{_SAVE}_multi', f'{_GUARDED_SAVE}_multi',
        }])
        self.assertEqual(self.drag_lead.stage_id, self.stage_new)
        self.assertEqual(self.edit_lead.name, 'Mobile Edit Lead')
        self.assertEqual(leads.search(team_domain).ids, original_ids)
        self.assertFalse(self.env['crm.offline.operation'].search_count([('user_id', '=', self.salesperson.id)]))

    def _start_mobile_tour(self, viewport, tour):
        self._run_mobile(viewport, f"""
            const tour = '{tour}';
            if (tour === '{_TOUR}') {{
                await select('mail.menu_root_discuss');
                if (crm.env.services.menu.getCurrentApp()?.xmlid !== 'mail.menu_root_discuss') {{
                    throw new Error('Install eligibility must be tested outside CRM.');
                }}
            }} else {{
                await crmOfflineTest.openPipeline();
            }}
            odoo.startTour(tour, {{ debug: false }});
        """, tour=tour)

    def _run_mobile(self, viewport, code, *, tour=None):
        self.browser_size = viewport
        self.uncached_id = self.uncached_lead.id
        self.edit_id = self.edit_lead.id
        self.pending_cards = []
        script = f"""({_MOBILE_STARTUP})({self.team.id}, {json.dumps(self.team.name)}, async (crm, wait, select) => {{
            {code}
        }});"""
        if tour:
            self.start_tour('/odoo', tour, login=self.salesperson.login, timeout=120, code=script)
        else:
            self.browser_js('/odoo', script, login=self.salesperson.login, timeout=120,
                            ready='Boolean(window.odoo?.__WOWL_DEBUG__?.root?.env?.crmOffline)')
        self.assertEqual(self.evidence['viewport'], [int(size) for size in viewport.split('x')])
        self.assertGreater(self.evidence['touch'], 0, 'Chrome did not enable touch.')

    def _check_mobile(self, viewport):
        blocked = self._blocked_mobile_writes()
        self.assertFalse(
            blocked,
            f"Blocked mobile writes: {', '.join(sorted(blocked))}. "
            'Install CRM on a fresh database with -i crm --skip-auto-install and no extra add-ons.',
        )
        self.assertTrue(self.rotting_lead.is_rotting)
        self.assertFalse(self.edit_lead.is_rotting)
        self._start_mobile_tour(viewport, _TOUR)
        self.assertEqual(self.cuts, [*_CUT_READS, _CUT_SAVE])
        self.assertEqual(self.pending_cards, [(True, 1)],
                         'The pending card did not render while disconnected, before the resend.')
        self.assertFalse([
            path for path, _blocked in self.rotting_traffic
            if path.startswith(('/web/dataset/call_kw/crm.lead/', '/crm/offline/call_kw/crm.lead/'))
        ], 'The offline rotting filter sent a CRM lead request.')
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
        cls.note = cls.lead.with_user(cls.salesperson).message_post(
            body='Desktop CRM History Note', subtype_xmlid='mail.mt_note',
        )
        cls.activity = cls.lead.activity_schedule(
            'mail.mail_activity_data_todo', summary='Desktop CRM Activity', user_id=cls.salesperson.id,
        )

    def test_healthy_desktop_uses_normal_crm_routes(self):
        self.browser_js('/odoo', """(async (leadId, noteId, activityId) => {
            const wait = crmOfflineTest.waitFor;
            const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
            await wait(() => crm.canCapture(), 'The desktop CRM could not save online data.');
            const menus = crm.env.services.menu;
            await menus.selectMenu(menus.getAll().find((item) => item.xmlid === 'crm.menu_crm_opportunities'));
            const menu = document.querySelector('.o_user_menu');
            menu.click();
            await wait(() => menu.getAttribute('aria-expanded') === 'true', 'The user menu did not open.');
            if (document.querySelector('[data-menu="crm_install"]')) {
                throw new Error('The desktop user menu shows Install CRM.');
            }
            menu.click();
            const card = await wait(() => [...document.querySelectorAll('.o_opportunity_kanban .o_kanban_record')]
                .find((node) => node.textContent.includes('Desktop CRM Lead')), 'The pipeline did not show the lead.');
            await wait(() => crm.state.pipelines.length, 'The desktop pipeline did not finish saving.');
            card.click();
            const field = await wait(() => document.querySelector('.o_form_renderer [name="name"] textarea'),
                'The lead form did not open.');
            if (field.value !== 'Desktop CRM Lead') {
                throw new Error('The form opened the wrong lead.');
            }
            const chatterHas = (selector, text) => [...document.querySelectorAll(`.o-mail-Chatter ${selector}`)]
                .some((node) => node.textContent.includes(text));
            await wait(() => chatterHas('.o-mail-Message-body', 'Desktop CRM History Note') &&
                chatterHas('.o-mail-Activity-info', 'Desktop CRM Activity'), 'The chatter did not show the note and activity.');
            const store = await crm.getStore();
            const until = performance.now() + 8000;
            for (;;) {
                const history = await store.getHistory(leadId);
                if (history?.messages.some(({ id }) => id === noteId) &&
                    history.activities?.value.some(({ id }) => id === activityId)) {
                    break;
                }
                if (performance.now() >= until) {
                    throw new Error('The CRM did not save the note and activity.');
                }
                await new Promise(requestAnimationFrame);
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
        })""" + f'({self.lead.id}, {self.note.id}, {self.activity.id})',
            ready="Boolean(document.querySelector('.o_user_menu'))", login=self.salesperson.login,
        )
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
