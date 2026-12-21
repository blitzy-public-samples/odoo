# Part of Odoo. See LICENSE file for full copyright and licensing details.

import hashlib
import io
import json
import math
import random
import re
import statistics
import time
from collections import Counter, defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlencode

from cdp_client import ChromeSession, DevToolsError, Viewport
from fixtures import PIN, FixtureDatabase, GateFixtures
from pg_observer import PgObserver
from PIL import Image, ImageChops

CONFIGURATIONS = ('crm', 'dependents')
SAMPLES = 30
RESAMPLES = 10_000
SEED = 148
IDLE_SECONDS = 0.25
SETTLE_SECONDS = 30
_ASSET = re.compile(r'^(/web/assets/)[0-9a-f]+(/web\.assets_web(?:_dark)?\.min\.(?:js|css))$')
_SQL_TOKEN = re.compile(r"'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"|\$[a-zA-Z_]*\$|[a-zA-Z_][\w$]*|\d+(?:\.\d+)?|[^\s]")
_OFFLINE_ROUTE = re.compile(r'^/crm/offline(?:/|$)')
_PRIME_FIELDS = {
    'crm.stage': ['id', 'name', 'sequence', 'is_won', 'team_ids'],
    'crm.lost.reason': ['id', 'name'],
    'res.users': ['id', 'display_name'],
}
_BODY_KINDS = {'binary', 'form', 'html', 'json', 'text'}
_BACKGROUND_STORES = {'offline_queue', 'crm_offline', 'webclient_menu'}


class EvidenceError(RuntimeError):
    """No pass can be inferred from an incomplete observation."""


@dataclass(frozen=True)
class _Masked:
    value_type: type


def derive_aa_masks(first, second):
    """Return paths to typed leaves that differ between the two controls."""
    masks = {}

    def visit(left, right, path):
        if type(left) is not type(right) or _same(left, right):
            return
        if isinstance(left, dict):
            for key in (key for key in left if key in right):
                visit(left[key], right[key], (*path, key))
        elif isinstance(left, (list, tuple)):
            if len(left) == len(right):
                for index, (a, b) in enumerate(zip(left, right)):
                    visit(a, b, (*path, index))
        else:
            masks[path] = _Masked(type(left))

    visit(first, second, ())
    return masks


def apply_masks(value, masks):
    """Mask only recorded leaves of the same type, without changing shape."""
    def visit(item, path):
        if isinstance(item, dict):
            return {key: visit(child, (*path, key)) for key, child in item.items()}
        if isinstance(item, (list, tuple)):
            return type(item)(visit(child, (*path, index)) for index, child in enumerate(item))
        mask = masks.get(path)
        return mask if mask and type(item) is mask.value_type else item

    return visit(value, ())


def _json(value):
    return json.dumps(value, sort_keys=True, default=str, separators=(',', ':'))


def _digest(value):
    return hashlib.sha256(_json(value).encode()).hexdigest()


def _shape(value):
    if isinstance(value, dict):
        return {key: _shape(child) for key, child in value.items()}
    if isinstance(value, (list, tuple)):
        return [_shape(child) for child in value]
    if isinstance(value, str):
        return {'type': 'str', 'digest': _digest(value)}
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return {'type': type(value).__name__, 'digest': _digest(value)}


def _pixel_mask(first, second):
    with Image.open(io.BytesIO(first)) as a, Image.open(io.BytesIO(second)) as b:
        if a.size != b.size:
            message = 'The pinned screenshots have different dimensions.'
            raise EvidenceError(message)
        rgb = ImageChops.difference(a.convert('RGB'), b.convert('RGB'))
    r, g, blue = rgb.split()
    return ImageChops.lighter(ImageChops.lighter(r, g), blue).point([0] + [255] * 255)


def _pixel_delta(first, branch, mask):
    with Image.open(io.BytesIO(first)) as a, Image.open(io.BytesIO(branch)) as b:
        if a.size != b.size:
            return {'different_dimensions': True}
    changes = _pixel_mask(first, branch)
    missed = ImageChops.subtract(changes, mask)
    return {'changed': changes.histogram()[255], 'unmasked': missed.histogram()[255]}


def _same(left, right):
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(_same(value, right[key]) for key, value in left.items())
    if isinstance(left, (list, tuple)):
        return len(left) == len(right) and all(_same(a, b) for a, b in zip(left, right))
    return left == right


def _matched_mask(left, right, maskable):
    masks = {path: marker for path, marker in derive_aa_masks(left, right).items() if maskable(path)}
    return masks if _same(apply_masks(left, masks), apply_masks(right, masks)) else None


def _pair_leftovers(first, second, maskable):
    remaining = list(second)
    result = []
    for left in first:
        choices = [(len(mask), index, mask) for index, right in enumerate(remaining)
                   if (mask := _matched_mask(left, right, maskable)) is not None]
        if not choices:
            return None
        size, index, masks = min(choices)
        if any(other_size == size and (remaining[other] != remaining[index] or other_mask != masks)
               for other_size, other, other_mask in choices if other != index):
            return None
        result.append((left, masks))
        remaining.pop(index)
    return result


def _bag_masks(first, second, identity, maskable):
    grouped = defaultdict(lambda: ([], []))
    for index, rows in enumerate((first, second)):
        for row in rows:
            grouped[identity(row)][index].append(row)
    slots = {}
    for key, (left, right) in grouped.items():
        if len(left) != len(right):
            return None
        other = defaultdict(list)
        for row in right:
            other[_json(row)].append(row)
        exact, unmatched = [], []
        for row in left:
            matches = other[_json(row)]
            if matches:
                exact.append((row, {}))
                matches.pop()
            else:
                unmatched.append(row)
        derived = _pair_leftovers(unmatched, [row for group in other.values() for row in group], maskable)
        if derived is None:
            return None
        slots[key] = exact + derived
    return slots


def _bag_delta(slots, rows, identity):
    grouped = defaultdict(list)
    for row in rows:
        grouped[identity(row)].append(row)
    matched_count = 0
    for key, expected in slots.items():
        actual = grouped[key]
        occupied = {}

        def match(slot, seen):
            value, masks = expected[slot]
            masked = apply_masks(value, masks)
            for index, candidate in enumerate(actual):
                if index in seen or not _same(masked, apply_masks(candidate, masks)):
                    continue
                seen.add(index)
                if index not in occupied or match(occupied[index], seen):
                    occupied[index] = slot
                    return True
            return False

        matched_count += sum(match(slot, set()) for slot in range(len(expected)))
    return {'missing': sum(map(len, slots.values())) - matched_count, 'extra': len(rows) - matched_count}


def _interval(differences, rng):
    count = len(differences)
    medians = sorted(statistics.median(rng.choices(differences, k=count)) for _ in range(RESAMPLES))
    return [medians[math.floor((RESAMPLES - 1) * q)] for q in (.025, .975)]


def timing_verdict(pin, control, branch, *, seed=SEED):
    """Compare paired timings in milliseconds against the pinned resolution."""
    if not pin or len(pin) != len(control) or len(pin) != len(branch):
        message = 'Supply one pinned, control and branch timing for each pair.'
        raise ValueError(message)
    if any(not math.isfinite(value) or value < 0 for series in (pin, control, branch) for value in series):
        message = 'Supply finite, nonnegative timings in milliseconds.'
        raise ValueError(message)
    aa = [b - a for a, b in zip(pin, control)]
    ab = [b - a for a, b in zip(pin, branch)]
    rng = random.Random(seed)
    resolution, interval = _interval(aa, rng), _interval(ab, rng)
    verdict = 'failed' if interval[0] > 0 else 'passed' if interval[1] <= resolution[1] else 'unverified'
    return {'verdict': verdict, 'samples': len(pin), 'median_delta_ms': statistics.median(ab),
            'interval_ms': interval, 'aa_median_delta_ms': statistics.median(aa), 'aa_interval_ms': resolution}


@dataclass
class ParityTarget:
    """An isolated, running server and browser restored from the common dump."""

    fixtures: GateFixtures
    database: FixtureDatabase
    chrome: ChromeSession
    observer: PgObserver
    read_sql: Callable[[], Sequence[str]]
    revision: str
    dump_id: str
    server_options: Sequence[str]
    machine: str
    label: str
    cost_probe: Callable[[], dict] | None = None


@dataclass
class _Step:
    page: list
    sql: list
    state: dict
    dom: dict
    png: bytes
    worker: list
    storage: list
    timings: dict
    incomplete: list = field(default_factory=list)


def _sql_row(statement):
    return tuple(('literal', token) if token.startswith("'") or token[0].isdigit() else ('syntax', token)
                 for token in _SQL_TOKEN.findall(statement))


def _sql_identity(row):
    return tuple(None if kind == 'literal' else value for kind, value in row)


def _path(row):
    path = row.get('url', {}).get('path')
    return path if isinstance(path, str) else ''


def _asset(row):
    return _ASSET.fullmatch(_path(row)) if row['method'] == 'GET' else None


def _transport(row):
    value = {key: row[key] for key in ('method', 'url', 'status', 'state', 'post', 'body', 'network_error') if key in row}
    if asset := _asset(row):
        value['url'] = value['url'] | {'path': ''.join(asset.groups())}
        if row.get('body', {}).get('kind') in ('text', 'binary'):
            value['body'] = {'kind': row['body']['kind']}
    return value


def _page_identity(row):
    return row['method'], _json(row['url'].get('path')), row.get('status'), row['state']


def _page_maskable(path):
    if path[:2] == ('url', 'query'):
        return len(path) > 3 and path[3] == 1
    if path[:2] in (('post', 'value'), ('body', 'value'), ('body', 'session_shape')):
        return len(path) > 2 and path[2] not in ('jsonrpc', 'method', 'model')
    return False


def _successful(row):
    status = row.get('status', 0)
    if row['state'] == 'redirect':
        return 300 <= status < 400
    body = row.get('body', {})
    return 200 <= status < 300 and (body.get('kind') != 'json' or 'error' not in body.get('value', {}))


def _prime(row):
    match = re.fullmatch(r'/web/dataset/call_kw/([^/]+)/search_read', _path(row))
    if not match or match[1] not in _PRIME_FIELDS:
        return False
    data = row.get('post', {}).get('value', {}).get('params', {})
    fields = [_digest_primitive(field) for field in _PRIME_FIELDS[match[1]]]
    args, kwargs = data.get('args', []), data.get('kwargs', {})
    return 'limit' in kwargs and (kwargs.get('fields') == fields or (len(args) > 1 and args[1] == fields))


def _digest_primitive(value):
    return {'sha256': hashlib.sha256(value.encode()).hexdigest()}


def _forbidden(row):
    return bool(_OFFLINE_ROUTE.match(_path(row)) or _path(row) == '/web/session/get_session_info' or _prime(row))


def _capture_gaps(rows):
    gaps = []
    for row in rows:
        if row['state'] == 'started' and row.get('resource_type') not in ('WebSocket', 'EventSource'):
            gaps.append('Request did not settle.')
        if row.get('method') == 'POST' and not row.get('post', {}).get('kind'):
            gaps.append('No request body was captured.')
        body = row.get('body', {})
        if row['state'] == 'finished' and row['method'] != 'HEAD' and row.get('status') not in (204, 205, 304):
            if body.get('kind') not in _BODY_KINDS or body.get('observed') is False:
                gaps.append('No response body was captured.')
        if row.get('url', {}).get('other_origin'):
            gaps.append('A request left the fixture origin.')
    return sorted(set(gaps))


_FORM = '.o_form_view.o_lead_opportunity_form, .o_form_view:has(.o_lead_opportunity_form)'
_KANBAN = '.o_kanban_renderer'
_LIST = '.o_list_renderer'
_GROUP = '.o_kanban_group'
_CARD = '.o_kanban_record:not(.o_kanban_ghost)'
_SEARCH = 'input.o_searchview_input'
_SAVE = '.o_form_button_save'


class _Desktop:
    def __init__(self, target, *, capture, dark, language):
        self.target = target
        self.chrome = target.chrome
        self.database = target.database
        self.records = self.database.records
        self.capture = capture
        self.steps = {}
        self.timings = {}
        self.base_id = target.observer.lead_high_watermark() if capture else None
        self.chrome.configure_viewport(Viewport(dark=dark))
        self.language = language
        self.current = 'setup'
        self.tracking = self.chrome.track_storage() if capture else {}

    def _wait(self, probe):
        deadline = time.monotonic() + SETTLE_SECONDS
        while time.monotonic() < deadline:
            try:
                if value := self.chrome.evaluate(probe):
                    return value
            except DevToolsError as error:
                if error.method != 'Runtime.evaluate':
                    raise
            time.sleep(.05)
        message = 'The expected desktop view did not finish rendering.'
        raise EvidenceError(message)

    def _selector(self, selector, text=None, *, index=0):
        return (f'[...document.querySelectorAll({json.dumps(selector)})].filter(node => '
                f'node.getClientRects().length && ({json.dumps(text)} === null || '
                f'node.innerText.trim().includes({json.dumps(text)})))[{index}]')

    def visible(self, selector, text=None):
        self._wait(f'Boolean({self._selector(selector, text)})')

    def pointer(self, selector, text=None, *, index=0):
        element = self._selector(selector, text, index=index)
        self._wait(f'Boolean({element})')
        return self.chrome.evaluate(f'''(() => {{
            const node = {element};
            node.scrollIntoView({{block: 'nearest', inline: 'nearest'}});
            const r = node.getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2];
        }})()''')

    def click(self, selector, text=None, *, index=0):
        self.chrome.mouse([self.pointer(selector, text, index=index)])

    def edit(self, selector, text):
        self.click(selector)
        self.chrome.key('a', modifiers=2)
        self.chrome.type_text(text)

    def open(self, path, selector, text=None):
        self.chrome.navigate(path)
        self.visible(selector, text)

    def login(self, role):
        login, password = self.target.fixtures.credentials(role)
        query = urlencode({'db': self.database.name, 'redirect': '/web/login_successful'})
        self.open(f'/web/login?{query}', 'input[name=login]')
        self.edit('input[name=login]', login)
        self.edit('input[name=password]', password)
        self.click('form button[type=submit]')
        self._wait("location.pathname === '/web/login_successful' || Boolean(document.querySelector('.o_web_client'))")

    def pipeline(self):
        self.open(self.records['pipeline'], _KANBAN)

    def lead(self, case):
        self.open(f"{self.records['pipeline']}/{self.records['leads'][case]}", _FORM)
        self._wait(f'document.querySelector(".o_form_view [name=name] :is(input, textarea)")?.value === '
                   f'{json.dumps(self.records["selectors"][case])}')

    def save_contact(self):
        self.edit('.o_form_view [name=email_from] input', 'parity-contact@example.invalid')
        self.edit('.o_form_view [name=phone] input', '+1 202 555 0178')
        self.click(_SAVE)
        self._wait(f'!Boolean({self._selector(_SAVE)})')

    def choose_team(self):
        self.click('.o_cp_team_switcher')
        self.click('.crm_team_switcher_dropdown .dropdown-item', 'Offline Gate Sales Team')
        self.visible('.o_cp_team_switcher', 'Offline Gate Sales Team')

    def search(self):
        self.edit(_SEARCH, 'Offline Gate')
        self.chrome.key('Enter')
        self.visible('.o_searchview_facet', 'Offline Gate')

    def drag(self, names):
        first = self.pointer(_CARD, names[0])
        if len(names) > 1:
            self.chrome._page_call('Input.dispatchMouseEvent', {
                'type': 'mousePressed', 'x': first[0], 'y': first[1], 'button': 'left',
                'clickCount': 1, 'modifiers': 1,
            })
            self.chrome._page_call('Input.dispatchMouseEvent', {
                'type': 'mouseReleased', 'x': first[0], 'y': first[1], 'button': 'left',
                'clickCount': 1, 'modifiers': 1,
            })
            for name in names[1:]:
                self.click(_CARD, name)
            self._wait(f'document.querySelectorAll(".o_record_selected").length === {len(names)}')
        start = self.pointer(_CARD, names[-1])
        target = self.pointer(f'{_GROUP} .o_column_title', 'Offline Gate Qualified')
        end = [target[0], target[1] + 70]
        trail = [[start[0] + (end[0] - start[0]) * i / 16, start[1] + (end[1] - start[1]) * i / 16]
                 for i in range(1, 17)]
        self.chrome.mouse([start, *trail])
        for name in names:
            self._wait(f'''[...document.querySelectorAll('{_GROUP}')].some(group =>
                group.querySelector('.o_column_title')?.innerText.includes('Offline Gate Qualified') &&
                [...group.querySelectorAll('{_CARD}')].some(card => card.innerText.includes({json.dumps(name)})))''')

    def quick_create(self):
        self.click(f'{_GROUP} button.o_kanban_quick_add')
        self.edit('.o_kanban_quick_create [name=name] input', 'Offline Gate parity opportunity')
        self.click('.o_kanban_quick_create button.o_kanban_add')
        self.visible(_CARD, 'Offline Gate parity opportunity')

    def _translate(self, text):
        return self.chrome.evaluate(f'''odoo.loader.modules.get("@web/core/l10n/translation")._t({json.dumps(text)})''')

    def action_menu(self, label, *, confirm=True):
        self.click('.o_cp_action_menus button[data-hotkey=u]')
        self.click('.o_menu_item', self._translate(label))
        if confirm:
            self.click('.modal-footer .btn-primary')
            self._wait("!document.querySelector('.modal.show')")

    def lost(self):
        self.click('button[data-hotkey=l]')
        self.click('.modal [name=lost_reason_id] .o_selection_badge', 'Offline Gate Budget')
        self.edit('.modal [name=lost_feedback] textarea', 'Parity closing note')
        self.click('.modal button[name=action_lost_reason_apply]')
        self.visible('.ribbon', self._translate('Lost'))

    def note(self):
        self.click('.o-mail-Chatter-logNote')
        self.edit('.o-mail-Composer [contenteditable=true], textarea.o-mail-Composer-input', 'Parity note')
        self.click('.o-mail-Composer-send')
        self.visible('.o-mail-Message', 'Parity note')

    def activity(self):
        self.click('.o-mail-Activity-markDone')
        self.edit('.o-mail-ActivityMarkAsDone textarea', 'Parity activity feedback')
        self.click('.o-mail-ActivityMarkAsDone button.btn-primary.mx-2')
        self.visible('.o-mail-Message', 'Parity activity feedback')

    def list_view(self):
        self.pipeline()
        self.click('.o_switch_view.o_list')
        self.visible(_LIST)

    def _list_rows(self, cases):
        names = [self.records['selectors'][case] for case in cases]
        selectors = []
        for name in names:
            row = self._selector('.o_data_row', name)
            index = self._wait(f'({row}) && ([...({row}).parentElement.children].indexOf({row}) + 1)')
            selectors.append(f'.o_data_row:nth-child({index})')
        return selectors

    def multi_edit(self):
        rows = self._list_rows(('move', 'multi_move'))
        for row in rows:
            self.click(f'{row} .o_list_record_selector input')
        self.click(f'{rows[0]} td[name=expected_revenue]')
        self.edit(f'{rows[0]} [name=expected_revenue] input', '1700')
        self.chrome.key('Tab')
        self.click('.modal-footer .btn-primary')
        self._wait("!document.querySelector('.modal.show')")

    def list_archive(self):
        for row in self._list_rows(('move', 'multi_move')):
            selector = f'{row} .o_list_record_selector input'
            if not self.chrome.evaluate(f'document.querySelector({json.dumps(selector)}).checked'):
                self.click(selector)
        self.action_menu('Archive')

    def progress(self):
        self.click('.o_column_progress .progress-bar')
        self.visible('.o_column_progress .progress-bar-striped')

    def rotting(self):
        self.click('.o_kanban_group .badge.text-bg-danger.cursor-pointer')
        self.visible('.o_kanban_group .badge.text-bg-danger.cursor-pointer')

    def calendar(self):
        self.pipeline()
        self.click('.o_switch_view.o_calendar')
        self.visible('.o_calendar_renderer')

    def settings(self):
        self.open('/odoo/action-base_setup.action_general_configuration', '.o_setting_container')

    def contacts(self):
        action = '/odoo/action-contacts.action_contacts'
        self.open(f"{action}/{self.records['partners']['sync']}", '.o_form_view')
        self.visible('.o-mail-Chatter')

    def logout(self, *, identity=False):
        if identity:
            self.chrome.evaluate('''(() => {
                const service = odoo.__WOWL_DEBUG__.root.env.services.check_identity;
                void service.checkIdentity();
                return true;
            })()''')
            self.click('.modal .btn-close')
        else:
            self.click('.o_user_menu')
            self.click('[data-menu=logout]')
        self.visible('input[name=login]')

    def _settled(self, start):
        last_change = time.monotonic()
        previous = None
        while time.monotonic() - start < SETTLE_SECONDS:
            rows = self.chrome.network_records(target_type='page')
            current = [(r['request_id'], r['state']) for r in rows]
            if previous != current:
                last_change = time.monotonic()
                previous = current
            pending = any(r['state'] == 'started' and r.get('resource_type') not in ('WebSocket', 'EventSource')
                          for r in rows)
            if not pending and time.monotonic() - last_change >= IDLE_SECONDS:
                if self.chrome.evaluate('''new Promise(resolve => requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve(!document.querySelector('.o_blockUI')))))'''):
                    return
            time.sleep(.025)
        message = 'The desktop page did not go idle.'
        raise EvidenceError(message)

    def _committed(self):
        rec = self.records
        return self.target.observer.business_snapshot(
            rec['leads'].values(), team_ids=rec['teams'], partner_ids=rec['partners'].values(),
            activity_ids=rec['activities'].values(), attachment_ids=rec['attachments'].values(),
            cron_ids=[rec['enrichment_cron']] if rec['enrichment_cron'] else (), created_after_id=self.base_id,
        )

    def _dom(self):
        return self.chrome.evaluate('''({
            width: innerWidth, height: innerHeight, dir: document.documentElement.dir,
            lang: document.documentElement.lang,
            client: Boolean(document.querySelector('.o_web_client')),
            clientLang: window.odoo?.loader?.modules.get('@web/core/user')?.user.lang ?? null,
            clientDirection: getComputedStyle(document.body).direction,
            offline: Boolean(document.querySelector('.o_crm_offline_status, [data-crm-offline-status]')),
            progress: [...document.querySelectorAll('.o_kanban_group')].map(group => ({
                loaded: group.querySelectorAll('.o_kanban_record:not(.o_kanban_ghost)').length,
                more: group.querySelector('.o_kanban_load_more')?.innerText ?? null,
                bars: [...group.querySelectorAll('.o_column_progress .progress-bar')].map(bar => ({
                    tooltip: bar.dataset.tooltip ?? null, active: bar.classList.contains('progress-bar-striped'),
                })),
                rotting: group.querySelector('.badge.text-bg-danger')?.title ?? null,
                header: group.querySelector('.o_kanban_header')?.innerText ?? null,
            })),
        })''')

    def step(self, name, action, *, request=None):
        self.current = name
        network = len(self.chrome.network_records())
        storage = len(self.chrome.storage_events()) if self.capture else 0
        sql = len(self.target.read_sql()) if self.capture else 0
        before = self.chrome.performance()
        start = time.monotonic()
        action()
        self._settled(start)
        elapsed = (time.monotonic() - start) * 1000
        after = self.chrome.performance()
        long_tasks = after['long_tasks']
        if long_tasks is None:
            message = 'Chrome did not report main-thread long tasks.'
            raise EvidenceError(message)
        if after['now'] >= before['now'] and after['navigation'] == before['navigation']:
            long_tasks = [row for row in long_tasks if row['startTime'] >= before['now']]
        timings = {'elapsed_ms': elapsed, 'long_task_ms': sum(row['duration'] for row in long_tasks)}
        self.timings[name] = timings
        events = self.chrome.network_records(since=network)
        page = [row for row in events if row['target_type'] == 'page']
        if request and not any(re.search(request, _path(row)) and _successful(row) for row in page):
            message = 'The expected online request was not observed.'
            raise EvidenceError(message)
        if not self.capture:
            return
        worker = [row for row in events if row['target_type'] != 'page']
        dom = self._dom()
        if (dom['width'], dom['height']) != (1920, 1080):
            message = 'The desktop layout is not 1920 by 1080.'
            raise EvidenceError(message)
        if dom['client'] and not (dom['clientLang'] or '').replace('-', '_').startswith(self.language):
            message = 'The web client did not load the requested language.'
            raise EvidenceError(message)
        if dom['client'] and self.language.startswith('ar') and dom['clientDirection'] != 'rtl':
            message = 'The Arabic web client did not use a right-to-left layout.'
            raise EvidenceError(message)
        statements = self.target.read_sql()[sql:]
        incomplete = _capture_gaps(page)
        if request and not statements:
            incomplete.append('No server SQL reached the database log window.')
        self.steps[name] = _Step(page, [_sql_row(row) for row in statements], self._committed(), dom,
                                 self.chrome.screenshot(), worker, self.chrome.storage_events(since=storage),
                                 timings, incomplete)

    def run(self):
        rep = self.records['action_owners']['delete']
        self.chrome.navigate('/web/login')
        self.visible('input[name=login]')
        self.step('login', lambda: self.login(rep), request=r'^/web/login$')
        self.step('boot_pipeline', self.pipeline, request=r'/web/dataset/.*/crm\.lead/')
        self.step('switch_team', self.choose_team, request=r'/web/dataset/.*/crm\.lead/')
        self.step('search', self.search, request=r'/web/dataset/.*/crm\.lead/')
        self.step('load_more', lambda: self.click('.o_kanban_load_more button, .o_kanban_load_more a'),
                  request=r'/web/dataset/.*/crm\.lead/')
        self.step('progress_filter', self.progress, request=r'/web/dataset/.*/crm\.lead/')
        self.step('progress_clear', lambda: self.click('.o_column_progress .progress-bar-striped'),
                  request=r'/web/dataset/.*/crm\.lead/')
        self.step('rotting_filter', self.rotting, request=r'/web/dataset/.*/crm\.lead/')
        self.step('rotting_clear', self.rotting, request=r'/web/dataset/.*/crm\.lead/')
        self.step('open_lead', lambda: self.lead('contact'), request=r'/crm\.lead/web_read$')
        self.step('save_contact', self.save_contact, request=r'/crm\.lead/web_save$')
        self.step('open_stage_lead', lambda: self.lead('stage'), request=r'/crm\.lead/web_read$')
        self.step('statusbar_stage', lambda: self.click('button.o_arrow_button', 'Offline Gate Qualified'),
                  request=r'/crm\.lead/web_save$')
        self.step('return_to_pipeline', self.pipeline, request=r'/web/dataset/.*/crm\.lead/')
        self.step('single_drag', lambda: self.drag([self.records['selectors']['move']]),
                  request=r'/crm\.lead/web_save$')
        self.step('multiple_drag', lambda: self.drag([self.records['selectors'][case]
                                                     for case in ('salesperson', 'multi_move')]),
                  request=r'/crm\.lead/web_save(?:_multi)?$')
        self.step('quick_create', self.quick_create, request=r'/crm\.lead/web_save$')
        for name, action, request in (
            ('won', lambda: self.click('button[name=action_set_won_rainbowman]'), r'/action_set_won_rainbowman$'),
            ('lost', self.lost, r'/crm\.lead\.lost/action_lost_reason_apply$'),
            ('restore', lambda: self.click('button[name=action_restore]'), r'/action_restore$'),
            ('archive', lambda: self.action_menu('Archive'), r'/action_archive$'),
            ('delete', lambda: self.action_menu('Delete'), r'/crm\.lead/web_unlink$'),
            ('note', self.note, r'^/mail/message/post$'),
            ('activity', self.activity, r'/mail\.activity/action_feedback$'),
        ):
            self.step(f'open_{name}_lead', lambda: self.lead(name), request=r'/crm\.lead/web_read$')
            self.step(name, action, request=request)
        self.step('switch_to_list', self.list_view, request=r'/web/dataset/.*/crm\.lead/')
        self.step('list_multi_edit', self.multi_edit, request=r'/crm\.lead/web_save(?:_multi)?$')
        self.step('list_archive', self.list_archive, request=r'/action_archive$')
        self.step('calendar', self.calendar, request=r'/web/dataset/.*/crm\.lead/')
        self.step('forecast', lambda: self.open('/odoo/action-crm.crm_lead_action_forecast', _KANBAN),
                  request=r'/web/dataset/.*/crm\.lead/')
        self.step('contacts', self.contacts, request=r'/res\.partner/web_read$')
        self.step('discuss', lambda: self.open('/odoo/action-mail.action_discuss', '.o-mail-Discuss'))
        self.step('menu_logout', self.logout, request=r'^/web/session/logout$')
        self.step('admin_login', lambda: self.login('admin'), request=r'^/web/login$')
        self.step('settings', self.settings, request=r'/res\.config\.settings/')
        self.step('identity_logout', lambda: self.logout(identity=True), request=r'^/web/session/logout$')


@dataclass
class _Run:
    steps: dict
    timings: dict
    facts: dict
    background: dict
    problem: str = ''
    step: str = ''


def _facts(target, configuration, arm):
    if (arm != 'branch' and target.revision != PIN) or (arm == 'branch' and target.revision == PIN):
        message = 'The comparison did not use the declared revisions.'
        raise EvidenceError(message)
    if target.database.spec.preset != configuration:
        message = 'The fixture does not match the preset.'
        raise EvidenceError(message)
    browser = target.chrome.metadata()['versions']
    return {'revision': target.revision, 'database': target.database.name, 'label': target.label,
            'fixture': target.dump_id, 'modules': target.database.evidence['modules']['installed'],
            'server_options': list(target.server_options), 'machine': target.machine,
            'chrome': {key: browser[key] for key in ('product', 'revision', 'protocolVersion')},
            'viewport': [1920, 1080]}


def _environment_key(facts):
    return tuple(_json(facts[key]) for key in ('fixture', 'modules', 'server_options', 'machine', 'chrome', 'viewport'))


def _observe(target, configuration, arm, *, capture, dark, language):
    facts = _facts(target, configuration, arm)
    driver = _Desktop(target, capture=capture, dark=dark, language=language)
    try:
        driver.run()
    except (EvidenceError, DevToolsError, LookupError, TimeoutError) as error:
        problem = str(error) if type(error) is EvidenceError else type(error).__name__
        return _Run(driver.steps, driver.timings, facts, {}, problem, driver.current)
    network = target.chrome.network_records()
    unexpected = sum(_forbidden(row) for row in network if row['target_type'] == 'page')
    background = {'unexpected_page_requests': unexpected}
    if capture:
        background.update(
            assets=[row for row in network if _asset(row)],
            worker=[row for row in network if row['target_type'] != 'page'],
            events=target.chrome.storage_events(), tracking=driver.tracking,
            resources=[row['url'] for row in network if row['target_type'] == 'page' and row['method'] == 'GET'],
            probes=target.cost_probe() if target.cost_probe else {},
        )
    return _Run(driver.steps, driver.timings, facts, background)


def _background(pin, branch):
    def worker_requests(run):
        return Counter((row['method'], _json(row['url']), row.get('status')) for row in run['worker'])

    def stores(run):
        return Counter((row['type'], row.get('databaseName'), row.get('objectStoreName'), row.get('cacheName'))
                       for row in run['events'])

    good_precache = {_json(url) for url in branch['resources'] if isinstance(url.get('path'), str)}
    extra = worker_requests(branch) - worker_requests(pin)
    bad_worker = sum(count for (method, url, status), count in extra.items()
                     if method != 'GET' or status != 200 or count != 1 or url not in good_precache)
    bad_stores = 0
    for (kind, db, store, cache), count in (stores(branch) - stores(pin)).items():
        if db == 'offline_queue' and store in ('keys', 'scope'):
            continue
        if db in _BACKGROUND_STORES - {'offline_queue'} or cache == 'odoo-sw-cache':
            continue
        if db is None and cache is None and kind in ('Storage.indexedDBListUpdated', 'Storage.cacheStorageListUpdated'):
            continue
        bad_stores += count
    probes = branch['probes']
    missing = [name for name in ('bundle_parse_ms', 'marker_property_reads', 'changed_menu_fence_ms')
               if not isinstance(probes.get(name), (float, int)) or not math.isfinite(probes[name]) or probes[name] < 0]
    storage_observed = all(run['tracking'].get(domain, {}).get('available') for run in (pin, branch)
                           for domain in ('IndexedDB', 'CacheStorage'))
    verdict = 'failed' if bad_worker or bad_stores else 'passed' if storage_observed and not missing else 'unverified'
    return {'verdict': verdict, 'extra_worker_requests': sum(extra.values()), 'unexpected_worker_requests': bad_worker,
            'unexpected_storage_events': bad_stores, 'storage_observed': storage_observed, 'unmeasured': missing,
            'pin_bundle_bytes': sum(row.get('encoded_bytes', 0) for row in pin['assets']),
            'branch_bundle_bytes': sum(row.get('encoded_bytes', 0) for row in branch['assets']),
            'bundle_parse_ms': probes.get('bundle_parse_ms'), 'marker_property_reads': probes.get('marker_property_reads'),
            'changed_menu_fence_ms': probes.get('changed_menu_fence_ms')}


def _write(path, data, *, mode='x'):
    with path.open(mode, encoding='utf-8') as stream:
        json.dump(data, stream, default=str, sort_keys=True, indent=2)
        stream.write('\n')


def _compare_step(pin, control, branch, evidence_dir):
    evidence_dir.mkdir(mode=0o700)
    for name, step in zip(('pin', 'aa', 'branch'), (pin, control, branch)):
        (evidence_dir / f'{name}.png').write_bytes(step.png)
        _write(evidence_dir / f'{name}.json', {
            'page': step.page, 'worker': step.worker, 'storage': step.storage,
            'sql': _shape(step.sql), 'committed': _shape(step.state), 'dom': _shape(step.dom),
        })
    pixel_mask = _pixel_mask(pin.png, control.png)
    pixel_mask.save(evidence_dir / 'aa-pixels.png')
    pixel = _pixel_delta(pin.png, branch.png, pixel_mask)
    changes = {'pixels': pixel, 'pinned_variable_pixels': pixel_mask.histogram()[255]}
    bad = pixel.get('different_dimensions') or pixel.get('unmasked')
    unknown = {'capture': sorted(set(pin.incomplete + control.incomplete + branch.incomplete))}
    lineage = {}
    for kind in ('state', 'dom'):
        left, right, actual = (getattr(step, kind) for step in (pin, control, branch))
        protected = {'counts', 'width', 'height', 'dir', 'lang', 'client', 'clientLang', 'clientDirection',
                     'offline', 'loaded', 'active'}
        masks = _matched_mask(left, right, lambda path: not any(key in protected for key in path))
        if masks is None:
            unknown[kind] = 'The pinned controls differ in structure or fixed values.'
        else:
            lineage[kind] = [list(path) for path in masks]
            changes[kind] = not _same(apply_masks(left, masks), apply_masks(actual, masks))
            bad |= changes[kind]
    for kind, project, identity, allowed in (
        ('page', _transport, _page_identity, _page_maskable),
        ('sql', lambda row: row, _sql_identity, lambda path: len(path) == 2 and path[1] == 1),
    ):
        left, right, actual = ([project(row) for row in getattr(step, kind)] for step in (pin, control, branch))
        masks = _bag_masks(left, right, identity, allowed)
        changes[f'{kind}_counts'] = {'pin': len(left), 'aa': len(right), 'branch': len(actual)}
        if masks is None:
            unknown[kind] = 'The pinned multisets could not be matched without hiding stable differences.'
            bad |= len(left) == len(right) and len(actual) != len(left)
            continue
        lineage[kind] = [[list(path) for path in fields] for slots in masks.values() for _, fields in slots]
        delta = _bag_delta(masks, actual, identity)
        changes[kind] = delta
        bad |= bool(delta['extra'] or delta['missing'])
    if branch.dom['offline']:
        bad = True
        changes['offline_ui_on_desktop'] = True
    _write(evidence_dir / 'aa-mask-paths.json', lineage)
    incomplete = {key: value for key, value in unknown.items() if value}
    return {'verdict': 'failed' if bad else 'unverified' if incomplete else 'passed',
            'differences': changes, 'incomplete': incomplete, 'aa_mask_counts': {k: len(v) for k, v in lineage.items()}}


def _verdict(items):
    if 'failed' in items:
        return 'failed'
    return 'passed' if items and all(item == 'passed' for item in items) else 'unverified'


def _compare_runs(results, directory):
    pin, aa, branch = (results[name] for name in ('pin', 'aa', 'branch'))
    if set(pin.steps) != set(aa.steps) or not pin.steps or set(pin.steps) != set(branch.steps):
        return {'verdict': 'unverified', 'reason': 'The runs did not capture the same desktop steps.'}
    steps = {name: _compare_step(pin.steps[name], aa.steps[name], branch.steps[name], directory / name)
             for name in pin.steps}
    background = _background(pin.background, branch.background)
    forbidden = branch.background['unexpected_page_requests']
    return {'verdict': _verdict([*(step['verdict'] for step in steps.values()), background['verdict'],
                                'failed' if forbidden else 'passed']),
            'steps': steps, 'background': background, 'forbidden_page_requests': forbidden}


def _schedule(seed, count, configuration, round_number):
    randomizer = random.Random(f'{seed}/{configuration}/{round_number}')
    return [randomizer.sample(('pin', 'aa', 'branch'), 3) for _ in range(count)]


def _timings(runs, seed):
    names = tuple(runs[0]['pin'].timings)
    if not names or any(set(run[arm].timings) != set(names) for run in runs for arm in ('pin', 'aa', 'branch')):
        message = 'Timing runs did not exercise the same steps.'
        raise EvidenceError(message)
    return {name: {metric: timing_verdict(
        *([run[arm].timings[name][metric] for run in runs] for arm in ('pin', 'aa', 'branch')), seed=seed)
        for metric in ('elapsed_ms', 'long_task_ms')} for name in names}


def _timing_verdict(metrics):
    return _verdict([entry['verdict'] for step in metrics.values() for entry in step.values()])


def _execute_round(directory, open_target, configuration, schedule, *, round_number, dark=False,
                   language='en', full=True):
    samples, expected = [], None
    for index, order in enumerate(schedule):
        triple = {}
        for arm in order:
            with open_target(configuration, arm, round_number, index, dark=dark, language=language) as target:
                capture = index == 0 and round_number == 0
                observed = _observe(target, configuration, arm, capture=capture, dark=dark, language=language)
            triple[arm] = observed
            key = _environment_key(observed.facts)
            if expected is None:
                expected = key
            if key != expected:
                observed.problem = 'The fixture, Chrome build, server options or host changed between runs.'
            if observed.problem:
                break
        samples.append(triple)
        _write(directory / f'round-{round_number}-{index:02}.json', {
            arm: {'facts': run.facts, 'timings': run.timings, 'problem': run.problem, 'step': run.step,
                  'forbidden_page_requests': run.background.get('unexpected_page_requests')}
            for arm, run in triple.items()
        })
        if any(run.problem for run in triple.values()):
            return samples, {'verdict': 'unverified', 'round': round_number, 'sample': index,
                             'problems': {arm: {'step': run.step, 'reason': run.problem}
                                          for arm, run in triple.items() if run.problem}}
        if index == 0 and full and round_number == 0:
            comparison = _compare_runs(triple, directory)
            _write(directory / 'comparison.json', comparison)
    forbidden = sum(run['branch'].background['unexpected_page_requests'] for run in samples)
    return samples, {'verdict': 'failed' if forbidden else 'passed', 'forbidden_page_requests': forbidden}


def _configuration(directory, open_target, configuration, plan, seed):
    first, capture = _execute_round(directory, open_target, configuration, plan['initial'], round_number=0)
    comparison_path = directory / 'comparison.json'
    comparison = (json.loads(comparison_path.read_text(encoding='utf-8')) if comparison_path.exists()
                  else {'verdict': 'not run'})
    result = {'capture': capture, 'comparison': comparison, 'sample_count': len(first)}
    if len(first) != SAMPLES or any(run.problem for run in first[-1].values()):
        return result | {'verdict': _verdict([capture['verdict'], comparison['verdict']]),
                         'speed': {'verdict': 'unverified'}}
    measured = _timings(first, seed)
    result['speed'] = {'initial': measured}
    speed = _timing_verdict(measured)
    if any(entry['verdict'] == 'unverified' for step in measured.values() for entry in step.values()):
        rerun, repeated_capture = _execute_round(directory, open_target, configuration, plan['rerun'], round_number=1)
        result['rerun_count'] = len(rerun)
        result['speed']['rerun_capture'] = repeated_capture
        if len(rerun) == SAMPLES * 2 and not any(run.problem for run in rerun[-1].values()):
            if _environment_key(first[0]['pin'].facts) != _environment_key(rerun[0]['pin'].facts):
                result['speed']['verdict'] = _verdict([speed, 'unverified'])
                return result | {'verdict': _verdict([comparison['verdict'], result['speed']['verdict']])}
            repeated = _timings(rerun, seed)
            result['speed']['rerun'] = repeated
            speed = _verdict([repeated[name][metric]['verdict'] if value['verdict'] == 'unverified'
                              else value['verdict'] for name, step in measured.items() for metric, value in step.items()])
        speed = _verdict([speed, repeated_capture['verdict']])
    result['speed']['verdict'] = speed
    return result | {'verdict': _verdict([capture['verdict'], comparison['verdict'], speed])}


def _supplemental(probe, configuration):
    fields = {'first_upgrade_menu_ms', 'phone_strict_intake_ms', 'phone_readiness_requests',
              'phone_priming_requests', 'phone_guard_statements'}
    if probe is None:
        return {'verdict': 'not run', 'unmeasured': sorted(fields)}
    sample = probe(configuration)
    observed = {key: value for key, value in sample.items() if key in fields and type(value) in (int, float)
                and math.isfinite(value) and value >= 0}
    return {'verdict': 'passed' if fields == observed.keys() else 'unverified',
            'measurements': observed, 'unmeasured': sorted(fields - observed.keys())}


def run_p1(run_dir, open_target, *, seed=SEED, supplemental=None, render_variants=()):
    """Run desktop parity with fresh pin, control and branch targets from the same dump.

    :param open_target: Context manager factory taking preset, arm, round, sample, dark and language.
    :param render_variants: Pairs of dark-mode setting and language for separate rendering checks.
    :param supplemental: Collector for cold upgrade menus and protected phone costs.
    :return: Independent desktop and rendering verdicts with evidence under run_dir.
    """
    directory = Path(run_dir).resolve()
    render_variants = tuple(render_variants)
    if directory.is_relative_to(Path(__file__).resolve().parents[4]):
        message = 'Keep parity evidence outside the checkout.'
        raise ValueError(message)
    if any(not re.fullmatch(r'[a-z]{2,3}(?:_[A-Z0-9]{2,3})?', lang) for _, lang in render_variants):
        message = 'Use a language code such as en or ar_001.'
        raise ValueError(message)
    directory.mkdir(mode=0o700)
    plan = {name: {'initial': _schedule(seed, SAMPLES, name, 0), 'rerun': _schedule(seed, SAMPLES * 2, name, 1)}
            for name in CONFIGURATIONS}
    _write(directory / 'plan.json', {
        'pin': PIN, 'seed': seed, 'samples': SAMPLES, 'rerun_samples': SAMPLES * 2, 'resamples': RESAMPLES,
        'viewport': [1920, 1080], 'schedule': plan, 'render_variants': render_variants,
        'elapsed_ms': 'Time from input or navigation until the view renders and page requests settle.',
        'long_task_ms': 'Total main-thread long-task duration within the measured step.',
        'idle_seconds': IDLE_SECONDS, 'settle_seconds': SETTLE_SECONDS,
        'mask_lineage': 'Only differences within the same step of the two pinned runs can supply masks.',
    })
    configurations, rendering = {}, {}
    for name in CONFIGURATIONS:
        profile = directory / name
        profile.mkdir(mode=0o700)
        configurations[name] = _configuration(profile, open_target, name, plan[name], seed)
        configurations[name]['supplemental'] = _supplemental(supplemental, name)
        for dark, language in render_variants:
            label = f'{name}-{language}-{"dark" if dark else "light"}'
            variant = directory / label
            variant.mkdir(mode=0o700)
            _, captures = _execute_round(variant, open_target, name, plan[name]['initial'][:1], round_number=0,
                                          dark=dark, language=language)
            path = variant / 'comparison.json'
            rendering[label] = {'dark': dark, 'language': language, 'capture': captures,
                                'verdict': 'unverified'}
            if path.exists():
                comparisons = json.loads(path.read_text(encoding='utf-8'))['steps']
                pixels = [step['differences']['pixels'] for step in comparisons.values()]
                rendering[label]['verdict'] = ('failed' if any(row.get('unmasked') or row.get('different_dimensions')
                                                               for row in pixels) else 'passed')
    result = {'verdict': _verdict([item['verdict'] for item in configurations.values()]),
              'configurations': configurations,
              'f10_desktop_rendering': {'verdict': _verdict([item['verdict'] for item in rendering.values()])
                                        if rendering else 'not run', 'variants': rendering}}
    _write(directory / 'result.json', result)
    return result
