# Part of Odoo. See LICENSE file for full copyright and licensing details.

import asyncio
import hashlib
import json
import re
import subprocess
from collections import Counter
from contextlib import asynccontextmanager
from dataclasses import dataclass
from time import monotonic, sleep
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from cdp_client import DevToolsError, Viewport
from observability_check import run_observability
from parity import apply_masks, derive_aa_masks

__all__ = [
    'COVERAGE', 'VARIANTS', 'assert_online_equivalence', 'drain_window',
    'run_checkpoint_c', 'run_further', 'run_primary', 'run_secondary',
]

PASS, FAIL, SKIP, NOT_RUN, UNVERIFIED = 'passed', 'failed', 'skipped', 'not run', 'unverified'
VERDICTS = (PASS, FAIL, SKIP, NOT_RUN, UNVERIFIED)
SEED = 148
PLANNED_OUTAGE = 10
FLAP_SECONDS = 36
DURABILITY_CYCLES = 5
MOBILE = Viewport(375, 667, touch=True)
DESKTOP = Viewport()
PERFORMANCE_TARGETS = {'pipeline_ms': 2000, 'lead_ms': 1000, 'label_ms': 200, 'long_task_ms': 200}
FURTHER = tuple(f'F{i}' for i in range(1, 12))
SECONDARY = ('S1', 'S2', 'S3', 'S4')
INVARIANTS = tuple(f'G{i}' for i in range(1, 10))


@dataclass(frozen=True)
class Variant:
    id: str
    title: str
    fixture: str
    method: str = 'web_save'
    kind: str = 'call_kw'
    model: str = 'crm.lead'
    desktop: bool = False
    offline_only: bool = False
    pipeline: bool = False

    @property
    def route(self):
        if self.kind in ('lost', 'message_post'):
            return f'/crm/offline/{self.kind}'
        return f'/crm/offline/{self.kind}/{self.model}/{self.method}'


VARIANTS = (
    Variant('V1', 'Change the form stage', 'stage', desktop=True),
    Variant('V2', 'Save fields with partner sync', 'contact'),
    Variant('V3', 'Change card priority', 'priority', pipeline=True),
    Variant('V4', 'Change card salesperson', 'salesperson', pipeline=True),
    Variant('V5', 'Link and unlink existing tags', 'tags'),
    Variant('V6', 'Move one card', 'move', desktop=True, pipeline=True),
    Variant('V7', 'Move several cards with positional values', 'multi_move', 'web_save_multi', pipeline=True),
    Variant('V8', 'Quick-create an opportunity', '', pipeline=True),
    Variant('V9', 'Quick-create and move a pending opportunity', '', offline_only=True, pipeline=True),
    Variant('V10', 'Create an opportunity from the form', ''),
    Variant('V11', 'Delete from the form', 'delete', 'web_unlink'),
    Variant('V12', 'Archive from the form', 'archive', 'action_archive'),
    Variant('V13', 'Unarchive from the form', 'unarchive', 'action_unarchive'),
    Variant('V14', 'Mark won', 'won', 'action_set_won_rainbowman', 'call_button', desktop=True),
    Variant('V15', 'Restore a lost opportunity', 'restore', 'action_restore', 'call_button'),
    Variant('V16', 'Mark lost from the offline dialog', 'lost', 'action_set_lost', 'lost', offline_only=True),
    Variant('V17', 'Mark lost from the online wizard', 'lost', 'action_set_lost', 'lost'),
    Variant('V18', 'Log a text note on a lead with followers', 'note', 'message_post', 'message_post', desktop=True),
    Variant('V19', 'Mark an activity done with feedback', 'activity', 'action_feedback', model='mail.activity'),
)


@dataclass(frozen=True)
class Cell:
    variant: Variant | None
    interruption: str
    device: str
    sample: str = ''
    exclusion: str = ''

    @property
    def id(self):
        action = self.variant.id if self.variant else 'mixed'
        return '-'.join(filter(None, (action, self.interruption, self.device, self.sample)))

    @property
    def viewport(self):
        return MOBILE if self.device == 'phone' else DESKTOP


def _exclusion(variant, interruption):
    match interruption, variant.id:
        case 'I0', 'V10':
            return 'Form New is unavailable during a cut.'
        case 'I0', 'V17':
            return 'The online Lost wizard is unavailable during a cut; V16 covers the offline dialog.'
        case 'I2', 'V8':
            return 'Quick create inserts a lead without updating an existing fixture lead row.'
        case 'I2', 'V9':
            return 'The targeted create inserts a lead. Its dependent move has no row to lock before that create.'
        case 'I2', 'V10':
            return 'Form New inserts a lead; there is no existing lead row to lock.'
        case 'I2', 'V18':
            return 'The fixture note has no explicit recipients and writes mail rows, not the lead row.'
        case 'I2', 'V19':
            return 'The fixture completion archives an activity and writes mail rows, not the lead row.'
        case _:
            return ''


def _coverage():
    for variant in VARIANTS:
        devices = ('phone', 'desktop') if variant.desktop else ('phone',)
        for device in devices:
            for interruption in (f'I{i}' for i in range(7)):
                for sample in (('before-forward', 'after-commit') if interruption == 'I5' else ('',)):
                    yield Cell(variant, interruption, device, sample, _exclusion(variant, interruption))
        if variant.id in ('V1', 'V8', 'V18'):
            for cycle in range(1, DURABILITY_CYCLES + 1):
                yield Cell(variant, 'I7', 'phone', str(cycle))
            yield Cell(variant, 'I8', 'phone')
    yield Cell(None, 'I9', 'phone')


COVERAGE = tuple(_coverage())


def drain_window(planned_outage):
    """Return the maximum next-ping delay plus the drain allowance, in seconds."""
    if not 0 <= planned_outage < float('inf'):
        message = 'Use a finite outage duration of zero seconds or more.'
        raise ValueError(message)
    elapsed, delay, longest, completed = 0, 2, 2, 0
    while elapsed + delay <= planned_outage:
        elapsed += delay
        reserve, factor, cost, increase = planned_outage - elapsed, 1, 1, 0
        for _ in range(completed):
            jitter = min(.5, reserve / cost)
            reserve -= jitter * cost
            increase += jitter * factor
            factor *= 1.5
            cost += factor
        longest = max(longest, 1.5 * (delay + increase) + .5)
        delay *= 1.5
        completed += 1
    return longest + 30


class EvidenceFailure(AssertionError):
    """Report a failed assertion without including fixture field values."""


class EvidenceUnavailable(RuntimeError):
    """Report a proof the fixture cannot observe."""


def _require(condition, reason):
    if not condition:
        raise EvidenceFailure(reason)


def _result(verdict, reason='', **observations):
    return {'verdict': verdict, **({'reason': reason} if reason else {}), **observations}


def _verdict(result):
    return result.get('verdict') if isinstance(result, dict) else result


def _aggregate(checks):
    counts = Counter(item['verdict'] for item in checks.values())
    if counts.keys() - set(VERDICTS):
        message = 'Unknown evidence verdict.'
        raise ValueError(message)
    if checks and counts[PASS] == len(checks):
        verdict = PASS
    else:
        verdict = next((value for value in (FAIL, NOT_RUN, UNVERIFIED, SKIP) if counts[value]), NOT_RUN)
    return _result(verdict, checks=checks, counts={value: counts[value] for value in VERDICTS})


def _typed_eq(left, right):
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(_typed_eq(value, right[key]) for key, value in left.items())
    if isinstance(left, (list, tuple)):
        return len(left) == len(right) and all(_typed_eq(a, b) for a, b in zip(left, right))
    return left == right


def assert_online_equivalence(first, second, actual):
    """Compare full committed snapshots using only the variation in the two pinned controls."""
    masks = derive_aa_masks(first, second)
    reference = apply_masks(first, masks)
    _require(_typed_eq(reference, apply_masks(second, masks)), 'The pinned controls differ in shape or value type.')
    _require(_typed_eq(reference, apply_masks(actual, masks)), 'The committed result differs from the pinned controls.')
    return [list(path) for path in masks]


def _proof(checks, required):
    missing = [name for name in required if name not in checks]
    if missing:
        message = 'Missing observations: ' + ', '.join(missing) + '.'
        raise EvidenceUnavailable(message)
    for name in required:
        _require(checks[name] is True, f'Observation failed: {name}.')
    return {name: checks[name] for name in required}


async def _collect(action, *, primary=False):
    try:
        facts = await action()
    except EvidenceUnavailable as error:
        return _result(NOT_RUN if primary else UNVERIFIED, str(error))
    except (EvidenceFailure, TimeoutError) as error:
        return _result(FAIL, str(error))
    except (DevToolsError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        return _result(FAIL, f'Fixture stopped with {type(error).__name__}.')
    return _result(PASS, **facts)


_FORM = '.o_form_view'
_PIPELINE = '.o_opportunity_kanban .o_kanban_renderer'
_CARD = '.o_kanban_record:not(.o_kanban_ghost)'
_SAVE = '.o_form_button_save'
_STATUS = '.o_crm_offline_status'
_LIVE = f'{_STATUS} [role=status][aria-live=polite]'
_CREATED_NAME = 'Offline Gate New Opportunity'
_SENDER_LOCK = 'offline-keyed-send'
_FAULTS = {
    'I0': 'pass', 'I1': 'drop_before_forward', 'I2': 'hold_before_forward',
    'I3': 'drop_after_reply', 'I4': 'duplicate', 'I6': 'hold_before_forward',
    'I7': 'hold_before_forward',
}


async def _eventually(probe, *, timeout, reason):
    deadline = monotonic() + timeout
    while monotonic() < deadline:
        if outcome := await asyncio.to_thread(probe):
            return outcome
        await asyncio.sleep(.05)
    raise EvidenceFailure(reason)


class _Ui:
    def __init__(self, target, viewport, tab=None):
        self.chrome = target.chrome
        self.target = target
        self.records = target.database.records
        self.viewport = viewport
        self.tab = tab

    def evaluate(self, expression):
        return self.chrome.evaluate(expression, target=self.tab)

    def wait(self, expression, timeout=25):
        deadline = monotonic() + timeout
        while monotonic() < deadline:
            try:
                if result := self.evaluate(expression):
                    return result
            except DevToolsError as error:
                if error.method != 'Runtime.evaluate':
                    raise
            sleep(.05)
        message = 'The expected CRM screen did not render.'
        raise TimeoutError(message)

    def _find(self, css, text=None, index=0):
        return (f'[...document.querySelectorAll({json.dumps(css)})].filter(node => '
                f'node.getClientRects().length && ({json.dumps(text)} === null || '
                f'node.textContent.trim().includes({json.dumps(text)})))[{index}]')

    def visible(self, css, text=None):
        self.wait(f'Boolean({self._find(css, text)})')

    def text(self, css):
        return self.evaluate(f'{self._find(css)}?.innerText ?? ""')

    def point(self, css, text=None, *, index=0):
        node = self._find(css, text, index)
        self.wait(f'Boolean({node})')
        return self.evaluate(f'''(() => {{
            const element = {node};
            element.scrollIntoView({{ block: 'nearest', inline: 'nearest' }});
            const r = element.getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2];
        }})()''')

    def click(self, css, text=None, *, index=0, touch=None):
        use_touch = self.viewport.touch if touch is None else touch
        (self.chrome.touch if use_touch else self.chrome.mouse)([self.point(css, text, index=index)], target=self.tab)

    def key(self, key, *, modifiers=0):
        self.chrome.key(key, modifiers=modifiers, target=self.tab)

    def edit(self, css, value, *, blur=True):
        self.click(css)
        self.key('a', modifiers=2)
        self.chrome.type_text(value, target=self.tab)
        if blur:
            self.key('Tab')

    def open(self, path, css, text=None):
        self.chrome.navigate(path, target=self.tab)
        self.visible(css, text)

    def login(self, role, *, redirect=None):
        self.chrome.configure_viewport(self.viewport, target=self.tab)
        login, password = self.target.fixtures.credentials(role)
        query = urlencode({'db': self.target.database.name, 'redirect': redirect or self.records['pipeline']})
        self.open('/web/login?' + query, 'input[name=login]')
        self.edit('input[name=login]', login)
        self.edit('input[name=password]', password)
        self.click('form button[type=submit]')
        self.visible('.o_web_client')

    def pipeline(self):
        self.open(self.records['pipeline'], _PIPELINE)

    def lead(self, fixture):
        self.open(f'{self.records["pipeline"]}/{self.records["leads"][fixture]}', _FORM)
        self.visible(f'{_FORM} [name=name]')

    def ready(self):
        self.wait('''Boolean(odoo.__WOWL_DEBUG__?.root?.env?.crmOffline?.ownerActive &&
                             odoo.__WOWL_DEBUG__.root.env.crmOffline.offline.getKeyedReadiness('crm')?.ready)''')

    def go_degraded(self):
        self.evaluate('odoo.__WOWL_DEBUG__.root.env.crmOffline.offline.checkConnection().then(() => true)')
        self.visible(_LIVE)

    def action_menu(self, label):
        self.click('.o_cp_action_menus button[data-hotkey=u], button.o_menu_toggle')
        self.click('.o_menu_item, .dropdown-item', label)
        if label != 'Unarchive' or self.evaluate('Boolean(document.querySelector(".modal.show .modal-footer .btn-primary"))'):
            self.click('.modal-footer .btn-primary')

    def stage(self):
        inline = '.o_statusbar_status button[role=radio]:not(:disabled)'
        if self.evaluate(f'Boolean({self._find(inline, "Offline Gate Qualified")})'):
            self.click(inline, 'Offline Gate Qualified')
        else:
            self.click('.o_statusbar_status button.dropdown-toggle:not(:disabled)')
            self.click('.o-dropdown--menu .dropdown-item, .dropdown-menu .dropdown-item', 'Offline Gate Qualified')

    def drag(self, names):
        if len(names) > 1:
            source = self.point(_CARD, names[0])
            if self.viewport.touch:
                self.chrome._page_call('Input.dispatchTouchEvent', {
                    'type': 'touchStart', 'touchPoints': [{'x': source[0], 'y': source[1]}],
                }, self.tab)
                self.visible('.o_record_selected')
                self.chrome._page_call('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}, self.tab)
            else:
                self.chrome._page_call('Input.dispatchMouseEvent', {
                    'type': 'mousePressed', 'x': source[0], 'y': source[1], 'button': 'left',
                    'clickCount': 1, 'modifiers': 1,
                }, self.tab)
                self.chrome._page_call('Input.dispatchMouseEvent', {
                    'type': 'mouseReleased', 'x': source[0], 'y': source[1], 'button': 'left',
                    'clickCount': 1, 'modifiers': 1,
                }, self.tab)
            for name in names[1:]:
                self.click(_CARD, name)
            self.wait(f'document.querySelectorAll(".o_record_selected").length === {len(names)}')
        end = self.point('.o_kanban_group .o_column_title', 'Offline Gate Qualified')
        start = self.point(_CARD, names[-1])
        if self.viewport.touch:
            end[0] = self.evaluate('innerWidth - 12') if end[0] > start[0] else 12
        end[1] += 70
        trail = [(start[0] + (end[0] - start[0]) * i / 20, start[1] + (end[1] - start[1]) * i / 20)
                 for i in range(1, 21)]
        (self.chrome.touch if self.viewport.touch else self.chrome.mouse)([start, *trail], target=self.tab)

    def quick_create(self):
        self.click('.o_kanban_group button.o_kanban_quick_add')
        self.edit('.o_kanban_quick_create [name=name] input', _CREATED_NAME)
        self.click('.o_kanban_quick_create button.o_kanban_add')

    def lost(self, offline):
        self.click('button[data-hotkey=l]')
        if offline:
            self.click('.o_crm_lost_offline_dialog select')
            self.key('ArrowDown')
            self.key('Enter')
        else:
            self.click('.modal [name=lost_reason_id] .o_selection_badge', 'Offline Gate Budget')
        self.edit('.modal [name=lost_feedback] textarea', 'Fixture closing note')
        submit = '.modal button[form^=o_crm_lost_offline_]' if offline else '.modal button[name=action_lost_reason_apply]'
        self.click(submit)


@asynccontextmanager
async def _hold_sender(ui):
    await asyncio.to_thread(ui.evaluate, f'''new Promise(resolve => {{
        navigator.locks.request({json.dumps(_SENDER_LOCK)}, () => new Promise(release => {{
            window.__crmGateReleaseSender = release;
            resolve(true);
        }}));
    }})''')
    try:
        yield
    finally:
        await asyncio.to_thread(ui.evaluate, 'window.__crmGateReleaseSender(), delete window.__crmGateReleaseSender')


def _role(records, variant):
    owners = records['action_owners']
    return owners['delete' if variant.id == 'V11' else 'default']


def _prepare(ui, variant):
    ui.pipeline()
    if variant.fixture and not variant.pipeline:
        ui.lead(variant.fixture)
    if variant.id == 'V10':
        ui.click('.o-kanban-button-new, .o_kanban_button_new')
        ui.visible(_FORM)


def _ordinary_action(ui, variant, *, offline):
    ids = ui.records
    name = ids['selectors'].get(variant.fixture)
    match variant.id:
        case 'V1':
            ui.stage()
        case 'V2':
            ui.edit(f'{_FORM} [name=expected_revenue] input', '1700')
            ui.edit(f'{_FORM} [name=phone] input', '+1 202 555 0178')
            ui.click(_SAVE)
        case 'V3':
            card = ui._find(_CARD, name)
            ui.wait(f'Boolean({card})')
            ui.evaluate(f'({card}).setAttribute("data-gate-target", "priority")')
            ui.click('[data-gate-target=priority] [name=priority] [role=radio]', index=0)
        case 'V4':
            card = ui._find(_CARD, name)
            ui.wait(f'Boolean({card})')
            ui.evaluate(f'({card}).setAttribute("data-gate-target", "salesperson")')
            ui.click('[data-gate-target=salesperson] [name=user_id]')
            label = f'Offline Rep {ids["action_owners"]["salesperson"].upper()}'
            ui.click('.o-autocomplete--dropdown-item, .o-autocomplete--dropdown-menu .dropdown-item', label)
        case 'V5':
            ui.click('[name=tag_ids] .o_delete', index=0)
            ui.edit('[name=tag_ids] input', 'Offline Gate Priority', blur=False)
            ui.click('.o-autocomplete--dropdown-item, .o-autocomplete--dropdown-menu .dropdown-item', 'Offline Gate Priority')
            ui.click(_SAVE)
        case 'V6' | 'V7':
            ui.drag([name] if variant.id == 'V6' else [ids['selectors']['move'], name])
        case 'V8' | 'V9':
            ui.quick_create()
            if variant.id == 'V9':
                ui.visible(_CARD, _CREATED_NAME)
                ui.drag([_CREATED_NAME])
        case 'V10':
            ui.edit(f'{_FORM} [name=name] :is(input, textarea)', _CREATED_NAME)
            ui.click(_SAVE)
        case 'V11' | 'V12' | 'V13':
            ui.action_menu({'V11': 'Delete', 'V12': 'Archive', 'V13': 'Unarchive'}[variant.id])
        case 'V14':
            ui.click('button[name=action_set_won_rainbowman]')
        case 'V15':
            ui.click('button[name=action_restore]')
        case 'V16' | 'V17':
            ui.lost(offline and variant.id == 'V16')
        case 'V18':
            ui.click('.o-mail-Chatter-logNote')
            ui.edit('.o-mail-Composer [contenteditable=true], textarea.o-mail-Composer-input', 'Fixture offline note')
            ui.click('.o-mail-Composer-send')
        case 'V19':
            ui.click('.o-mail-Activity-markDone')
            ui.edit('.o-mail-ActivityMarkAsDone textarea', 'Fixture activity feedback')
            ui.click('.o-mail-ActivityMarkAsDone button.btn-primary.mx-2')
        case _:
            message = 'Unknown CRM fixture action.'
            raise ValueError(message)


def _journal(chrome):
    db = chrome.storage_snapshot()['indexeddb']
    _require(db['observed'] and db['journal'] is not None, 'The browser did not expose the fixture journal.')
    return db['journal']


def _keys(entries):
    return {entry['key'] for entry in entries}


def _key_digest(key):
    return {'sha256': hashlib.sha256(key.encode()).hexdigest()}


def _wire(chrome, key):
    marker = _key_digest(key)
    return [row for row in chrome.network_records(target_type='page')
            if row.get('post', {}).get('kind') == 'json' and row['url'].get('path', '').startswith('/crm/offline/')
            and row['post']['value'].get('params', {}).get('offline', {}).get('op') == marker]


def _snap(observer, records, variant, high_watermark):
    selected = [variant.fixture] if variant.fixture else []
    if variant.id == 'V7':
        selected.append('move')
    lead_ids = [records['leads'][name] for name in selected]
    return observer.business_snapshot(
        lead_ids, team_ids=records['teams'], partner_ids=records['partners'].values(),
        activity_ids=[records['activities'][name] for name in selected if name in records['activities']],
        attachment_ids=[records['attachments'][name] for name in selected if name in records['attachments']],
        cron_ids=[records['enrichment_cron']] if records['enrichment_cron'] else [],
        created_after_id=high_watermark,
    )


def _effects(before, after):
    return {name: count - before['counts'][name] for name, count in after['counts'].items()}


def _check_effects(variant, delta):
    match variant.id:
        case 'V8' | 'V9' | 'V10':
            _require(delta['crm_lead'] == 1, 'The create did not commit exactly one lead.')
            _require(delta['ir_cron_trigger'] == 1, 'The create did not schedule enrichment exactly once.')
        case 'V11':
            _require(delta['crm_lead'] == -1, 'Delete did not remove exactly one lead.')
        case 'V16' | 'V17':
            _require(delta['crm_lead_lost'] == 1, 'Lost did not leave exactly one wizard row.')
        case 'V18':
            _require(delta['mail_message'] == 1, 'Log Note did not post exactly one message.')
        case 'V19':
            _require(delta['mail_message'] == delta['archived_activities'] == 1,
                     'Activity completion did not post one message and archive one activity.')


def _check_order(expected, ledger):
    _require([row['key'] for row in ledger] == [entry['key'] for entry in expected],
             'Ledger insertion order differs from intake order.')
    for entry, row in zip(expected, ledger):
        _require((row['journal'], row['sequence'], row['user_id']) == (entry['journal'], entry['seq'], entry['uid']),
                 'A committed operation has the wrong owner or journal position.')
        _require(row['outcome'] == 'applied', 'The protected fixture action did not apply.')


def _check_create_move(entries, ledger, snapshot):
    create, move = entries
    _require(create['creates'] and move['dependency'] == create['key'],
             'The stage move did not depend on the pending create key.')
    created_ids = ledger[0]['res_ids']['crm.lead']
    _require(len(created_ids) == 1 and ledger[1]['res_ids']['crm.lead'] == created_ids,
             'The dependent move did not target the ID returned by the create.')
    matches = [row for row in snapshot['rows']['crm_lead'] if row['id'] == created_ids[0]]
    _require(len(matches) == 1 and matches[0]['name'] == _CREATED_NAME, 'The mapped lead is absent from the database.')


async def _observe_dependency(target, entries, received, timeout):
    create, move = entries
    proxy = target.proxy
    await proxy.wait_for('held', op=move['key'], after=received.index, timeout=timeout)
    local = await asyncio.to_thread(_journal, target.chrome)
    pending = {row['key']: row for row in local['queue']}
    _require(create['key'] not in pending and create['key'] in local['placeholders'] and
             move['key'] in pending and not pending[move['key']].get('dependency'),
             'The journal did not retire the create and resolve the dependency together.')
    proxy.release(move['key'])


def _fresh_entries(chrome, previous, count):
    entries = sorted((entry for entry in _journal(chrome)['queue'] if entry['key'] not in previous),
                     key=lambda entry: entry['seq'])
    return entries if len(entries) >= count else None


def _entry_settled(chrome, entries):
    journal = _journal(chrome)
    return journal if not _keys(entries) & _keys(journal['queue']) else None


async def _no_commit(target, sample, before, entry):
    ledger = await asyncio.to_thread(target.observer.ledger, keys=[entry['key']])
    fence = await asyncio.to_thread(target.observer.fence, entry['journal'])
    current = await asyncio.to_thread(sample)
    _require(not ledger and _typed_eq(current, before), 'A lost or rolled-back request changed committed state.')
    return {'ledger_rows': len(ledger), 'fence': fence, 'business_unchanged': True}


async def _before_resend(target, sample, before, cell, entry, received, ui):
    proxy, observer, chrome = target.proxy, target.observer, target.chrome
    key = entry['key']

    def wait(kind):
        return proxy.wait_for(kind, op=key, after=received.index)

    facts = {}
    match cell.interruption:
        case 'I1':
            await wait('dropped')
            facts.update(await _no_commit(target, sample, before, entry))
        case 'I2':
            await wait('held')
            lead = target.database.records['leads'][cell.variant.fixture]
            with observer.lock_lead(lead) as lock:
                proxy.release(key)
                await wait('forwarded')
                backend = await asyncio.to_thread(observer.wait_for_lock, lock, odoo_pid=target.process.pid, timeout=15)
                await target.stop_server(abrupt=True)
                await asyncio.to_thread(observer.wait_for_backend_exit, backend, timeout=15)
                facts.update(await _no_commit(target, sample, before, entry), rollback_backend=backend)
            await target.start_server()
        case 'I3':
            await wait('upstream_response_complete')
            await wait('dropped')
            rows = await asyncio.to_thread(observer.ledger, keys=[key])
            committed = await asyncio.to_thread(sample)
            _require(len(rows) == 1 and not _typed_eq(committed, before), 'The dropped reply did not follow a commit.')
            _require(not any(event.op == key and event.kind == 'browser_delivery' for event in proxy.events),
                     'The proxy delivered the reply it was meant to drop.')
            facts['commit_before_resend'] = True
        case 'I4':
            replies = [await proxy.wait_for('upstream_response_complete', op=key, after=received.index, copy=copy)
                       for copy in (1, 2)]
            _require(all(reply.status == 200 for reply in replies), 'The server did not answer both copies.')
            facts['duplicate_replies'] = len(replies)
        case 'I5' | 'I7':
            await wait('held')
            if cell.sample == 'after-commit':
                rows = await asyncio.to_thread(observer.ledger, keys=[key])
                _require(len(rows) == 1, 'The server had not committed before Chrome was killed.')
            else:
                facts.update(await _no_commit(target, sample, before, entry))
            await asyncio.to_thread(chrome.kill)
            await asyncio.to_thread(chrome.relaunch)
            await asyncio.to_thread(chrome.navigate, target.database.records['pipeline'])
            local = await _eventually(lambda: _journal(chrome), timeout=20,
                                      reason='The persistent browser profile did not reopen its journal.')
            attempts = [row for row in local['trace'] if row['key'] == key]
            _require(key in _keys(local['queue']) or any(row.get('acknowledged') for row in attempts),
                     'The operation seen on the wire was missing after browser restart.')
            facts['durable_after_restart'] = True
        case 'I6':
            await wait('held')
            lead = target.database.records['leads'].get(cell.variant.fixture)
            lead = lead or target.database.records['leads']['stage']
            await asyncio.to_thread(ui.evaluate, f'''odoo.__WOWL_DEBUG__.root.env.services.orm
                .webRead('crm.lead', [{lead}], {{specification: {{name: {{}}}}}}).then(rows => rows.length)''')
            _require(len(await _eventually(lambda: _wire(chrome, key) if len(_wire(chrome, key)) >= 2 else None,
                                           timeout=drain_window(PLANNED_OUTAGE),
                                           reason='A later successful read did not wake the stalled send.')) >= 2,
                     'The stalled send did not retry the same operation.')
    return facts


async def _quota_case(target, ui, variant, sample, before):
    original = await asyncio.to_thread(_journal, target.chrome)
    count = len(target.chrome.network_records())
    with target.chrome.exhaust_quota() as quota:
        if quota.get('observed') is not True:
            message = 'Chromium did not reject a real IndexedDB write under the test quota.'
            raise EvidenceUnavailable(message)
        await asyncio.to_thread(_ordinary_action, ui, variant, offline=False)
        await asyncio.to_thread(ui.visible, 'body', 'This change could not be saved on this device.')
    journal = await asyncio.to_thread(_journal, target.chrome)
    _require(original['queue'] == journal['queue'], 'A failed durable intake left a queue entry.')
    _require(not any(row['url'].get('path') == variant.route for row in target.chrome.network_records(since=count)),
             'A guarded request left the device despite the intake failure.')
    _require(_typed_eq(await asyncio.to_thread(sample), before), 'The failed intake changed the business records.')
    return {'quota_rejection': True, 'queue_changed': False, 'guarded_attempts': 0}


async def _wait_commit(target, entries, *, timeout):
    keys = [entry['key'] for entry in entries]

    def complete():
        rows = target.observer.ledger(keys=keys)
        return rows if len(rows) == len(keys) else None
    return await _eventually(complete, timeout=timeout, reason='Not all operations reached the committed ledger.')


def _acknowledgements(chrome, journal, entries):
    counts = Counter(row['key'] for row in journal['trace'] if row.get('acknowledged'))
    for entry in entries:
        key = entry['key']
        responses = [row for row in _wire(chrome, key) if row['state'] == 'finished' and row.get('status') == 200]
        _require(counts[key] == 1 and responses, 'The journal acknowledgement lacks a delivered browser response.')
    return {entry['key']: counts[entry['key']] for entry in entries}


async def _primary_cell(target, cell, controls):
    variant = cell.variant
    ui = _Ui(target, cell.viewport)
    chrome, proxy, observer = target.chrome, target.proxy, target.observer
    await asyncio.to_thread(ui.login, _role(ui.records, variant))
    await asyncio.to_thread(_prepare, ui, variant)
    if not cell.viewport.touch:
        proxy.cut()
        await asyncio.to_thread(ui.go_degraded)
        proxy.restore()
    await asyncio.to_thread(ui.ready)
    offline = cell.interruption == 'I0' or variant.offline_only or not cell.viewport.touch
    high = await asyncio.to_thread(observer.lead_high_watermark)

    def sample():
        return _snap(observer, ui.records, variant, high)
    before = await asyncio.to_thread(sample)
    if cell.interruption == 'I8':
        return await _quota_case(target, ui, variant, sample, before)
    webhook = target.fixtures.webhook
    if webhook is None:
        message = 'The fixture has no local webhook sink.'
        raise EvidenceUnavailable(message)
    webhook_before = webhook.count
    previous = _keys((await asyncio.to_thread(_journal, chrome))['queue'])
    count = 2 if variant.id == 'V9' else 1
    fault = _FAULTS.get(cell.interruption)
    if cell.interruption == 'I5':
        fault = 'hold_reply' if cell.sample == 'after-commit' else 'hold_before_forward'
    facts = {}
    disconnected_at = None
    try:
        async with _hold_sender(ui):
            if offline:
                proxy.cut()
                disconnected_at = monotonic()
                await asyncio.to_thread(ui.go_degraded)
            await asyncio.to_thread(_ordinary_action, ui, variant, offline=offline)
            entries = await _eventually(lambda: _fresh_entries(chrome, previous, count), timeout=20,
                                        reason='The ordinary UI action did not commit its local intake.')
            _require(len(entries) == count and all(entry['state'] == 'pending' for entry in entries),
                     'The action did not leave the expected pending entries.')
            entry = entries[0]
            _require(not any(_wire(chrome, row['key']) for row in entries), 'An action bypassed the held sender.')
            receipt_key = entry['key']
            if offline:
                facts['before_restore'] = await _no_commit(target, sample, before, entry)
            proxy.arm(variant.route, receipt_key, fault)
            if disconnected_at is not None:
                await asyncio.sleep(max(0, PLANNED_OUTAGE - (monotonic() - disconnected_at)))
        restored_at = monotonic()
        proxy.restore()
        timeout = drain_window(PLANNED_OUTAGE)
        received = await proxy.wait_for('received', op=receipt_key, timeout=timeout)
        if variant.id == 'V9':
            proxy.arm(variant.route, entries[1]['key'], 'hold_before_forward')
        facts.update(await _before_resend(target, sample, before, cell, entry, received, ui))
        if cell.interruption in ('I2', 'I5', 'I6', 'I7'):
            restored_at = monotonic()
        if variant.id == 'V9':
            await _observe_dependency(target, entries, received, timeout)
        left = max(.1, timeout - (monotonic() - restored_at))
        ledger = await _wait_commit(target, entries, timeout=left)
        journal = await _eventually(lambda: _entry_settled(chrome, entries), timeout=max(.1, timeout - (monotonic() - restored_at)),
                                    reason='The browser did not retire the accepted changes within the drain window.')
        drain_elapsed = monotonic() - restored_at
        _require(drain_elapsed <= timeout, 'The acceptance window elapsed before the browser settled all changes.')
        if cell.interruption in ('I5', 'I6', 'I7'):
            proxy.release(receipt_key)
            released = await proxy.wait_for('released', op=receipt_key, after=received.index)
            await proxy.wait_for('upstream_response_complete', op=receipt_key, after=released.index)
            _require(len(_wire(chrome, receipt_key)) >= 2, 'The restarted or stalled sender did not resend the same key.')
        ledger = await asyncio.to_thread(observer.ledger, keys=[row['key'] for row in entries])
        _check_order(entries, ledger)
        after = await asyncio.to_thread(sample)
        delta = _effects(before, after)
        _check_effects(variant, delta)
        first, second, webhooks = controls
        masks = assert_online_equivalence(first, second, after)
        actual_webhooks = webhook.count - webhook_before
        _require(actual_webhooks == webhooks, 'The webhook sink count differs from the online controls.')
        if cell.interruption == 'I4':
            _require(ledger[0]['duplicate_count'] == 1, 'The second copy did not commit one duplicate answer.')
            spans = await target.guard_spans(receipt_key)
            _proof(spans, ('applied_and_duplicate', 'serialization_retry'))
        if cell.interruption in ('I3', 'I5', 'I6', 'I7'):
            _require(not _keys(journal['queue']) & _keys(entries), 'A late response resurrected a retired change.')
        if variant.id == 'V9':
            _check_create_move(entries, ledger, after)
        acks = _acknowledgements(chrome, journal, entries)
        await asyncio.to_thread(ui.wait, '!(document.querySelector(".o_crm_offline_card_status")?.innerText || "").includes("Waiting to send")')
        return {'elapsed_seconds': drain_elapsed, 'drain_window_seconds': timeout,
                'ordered_keys': [row['key'] for row in ledger], 'effect_deltas': delta, 'aa_mask_paths': masks,
                'webhook_deliveries': actual_webhooks, 'acknowledgements': acks,
                'committed_duplicates': sum(row['duplicate_count'] or 0 for row in ledger), **facts}
    finally:
        proxy.disarm()
        proxy.restore()


async def _pinned_sample(target, cell):
    variant = cell.variant
    ui = _Ui(target, DESKTOP)
    await asyncio.to_thread(ui.login, _role(ui.records, variant))
    await asyncio.to_thread(_prepare, ui, variant)
    high = await asyncio.to_thread(target.observer.lead_high_watermark)

    def sample():
        return _snap(target.observer, ui.records, variant, high)
    before = await asyncio.to_thread(sample)
    webhook = target.fixtures.webhook.count
    await asyncio.to_thread(_ordinary_action, ui, variant, offline=False)

    def committed():
        current = sample()
        if _typed_eq(current, before):
            return None
        if variant.id == 'V9' and not any(row['stage_id'] == ui.records['stages']['qualified']
                                         for row in current['rows']['crm_lead']):
            return None
        return current
    after = await _eventually(committed, timeout=25, reason='The pinned control did not commit the ordinary action.')
    return after, target.fixtures.webhook.count - webhook


def _g_requirements():
    return {
        'G5': ('lead_deleted', 'lead_revoked', 'activity_done', 'activity_deleted', 'won_state',
               'won_noop', 'restore_noop', 'archive_noop', 'unarchive_noop', 'unsafe_no_effect',
               'session_paused_resumed', 'guard_absent_pending', 'schema_missing_pending',
               'registry_changed_pending', 'create_receipt_withheld', 'withheld_dependents_rejected',
               'vacuumed_key_stale', 'retained_fence', 'rejection_displays_own_input_only'),
        'G6': ('rejected_kept', 'dependent_blocked', 'independent_applied_in_order',
               'discard_removed', 'try_again_new_key_at_tail'),
        'G7': ('edited_fields_win', 'untouched_fields_remain', 'stale_augmented_fields_dropped', 'no_prompt'),
        'G8': ('duplicate_answers_equal_committed_count', 'committed_applies_counted_separately',
               'delivered_acknowledgements_equal_client_trace'),
        'G9': ('non_numeric_placeholder', 'dependent_rewritten_atomically', 'dependent_targets_created_id'),
    }


async def _observed_case(probes, name, required, **parameters):
    probe = probes.get(name)
    if probe is None:
        raise EvidenceUnavailable(f'No live fixture was available for {name}.')
    raw = await probe(**parameters)
    return {'observations': _proof(raw, required)}


async def run_primary(open_target, *, checkpoint_b, checkpoint_c, probes=None):
    """Run the declared reconnect matrix on isolated targets restored from one pinned dump.

    :param open_target: Async factory for (label, *, arm, viewport); yields an owned Chrome,
        proxy, observer, database, fixtures and restartable Odoo process.
    :param checkpoint_b: Verdict or result for the committed protected-write checkpoint.
    :param checkpoint_c: Verdict or result for scoped install and boot.
    :param probes: Named live fixtures for edge outcomes, queue review and batch intake.
    """
    probes = probes or {}
    checks, exclusions, controls = {}, {}, {}
    prerequisites = _verdict(checkpoint_b) == _verdict(checkpoint_c) == PASS
    reason = 'Checkpoints B and C must pass before committed-state acceptance.'
    for cell in COVERAGE:
        if cell.exclusion:
            exclusions[cell.id] = cell.exclusion
            continue
        if not prerequisites:
            checks[cell.id] = _result(NOT_RUN, reason)
            continue

        async def execute(cell=cell):
            if cell.variant is None:
                return await _i9(open_target, probes)
            variant = cell.variant
            if variant.id not in controls and cell.interruption != 'I8':
                samples = []
                for arm in ('pin-a', 'pin-b'):
                    async with open_target(f'{variant.id}-{arm}', arm=arm, viewport=DESKTOP) as target:
                        samples.append(await _pinned_sample(target, cell))
                (a, a_count), (b, b_count) = samples
                _require(a_count == b_count, 'The pinned controls disagree on webhook deliveries.')
                controls[variant.id] = a, b, a_count
            async with open_target(cell.id, arm='branch', viewport=cell.viewport) as target:
                return await _primary_cell(target, cell, controls.get(variant.id))
        checks[cell.id] = await _collect(execute, primary=True)

    gates = {}
    for name in INVARIANTS:
        if not prerequisites:
            gates[name] = _result(NOT_RUN, reason)
        elif name == 'G5':
            gates[name] = await _g5(open_target, probes)
        elif name == 'G8':
            gates[name] = _aggregate({key: value for key, value in checks.items()
                                      if re.search(r'-I[34567]-', key)})
        elif name == 'G9':
            gates[name] = _aggregate({key: value for key, value in checks.items() if key.startswith('V9-')})
        elif name in _g_requirements():
            gates[name] = await _collect(lambda: _observed_case(probes, name, _g_requirements()[name],
                                                                open_target=open_target), primary=True)
        else:
            cases = {key: value for key, value in checks.items() if '-I8-' not in key}
            gates[name] = _aggregate(cases)
    return _aggregate({**checks, **gates}) | {
        'matrix': checks, 'matrix_counts': _aggregate(checks)['counts'], 'invariants': gates,
        'inapplicable': exclusions,
        'parameters': {'seed': SEED, 'flap_seconds': FLAP_SECONDS, 'outage_seconds': PLANNED_OUTAGE,
                       'drain_window_seconds': drain_window(PLANNED_OUTAGE), 'durability_cycles': DURABILITY_CYCLES},
    }


_SCOPE = '/scoped_app/crm'
_INSTALL_PAGE = '/scoped_app?app_id=crm&path=scoped_app%2Fcrm'
_WORKER_PATH = '/crm/offline/service-worker.js'
_CACHE_NAMES = {'/odoo': 'odoo-sw-cache', _SCOPE: 'odoo-sw-cache:/scoped_app/crm'}
_OFFLINE_PAGE = 'You are offline'
_BOOT_PAGE = "The CRM can't open offline on this device yet. Open it once while connected."


def _boot_inputs(chrome, scope, tab=None):
    evidence = chrome.storage_snapshot(target=tab)
    journal = evidence['indexeddb']['journal'] or {}
    owner = journal.get('owner') or {}
    cache = evidence['caches']['entries'].get(_CACHE_NAMES[scope], [])
    owned = [row for row in cache if row.get('epoch') == owner.get('epoch')]
    kinds = {row['kind'] for row in owned}
    if scope not in journal.get('boot', ()) or not {'boot', 'asset'} <= kinds:
        return None
    return {'epoch': owner['epoch'], 'uid': owner['uid'], 'scope': scope, 'cache': _CACHE_NAMES[scope],
            'assets': [row['url']['path'] for row in owned if row['kind'] == 'asset' and 'path' in row['url']]}


def _controlled(ui, scope):
    expected_script = _WORKER_PATH if scope == _SCOPE else '/web/service-worker.js'
    return ui.evaluate(f'''(async () => {{
        const worker = navigator.serviceWorker.controller;
        const registration = await navigator.serviceWorker.getRegistration(location.pathname);
        return worker && new URL(worker.scriptURL).pathname === {json.dumps(expected_script)} &&
            new URL(registration?.scope).pathname === {json.dumps(scope)};
    }})()''')


async def _warm_worker(ui, path, scope):
    await asyncio.to_thread(ui.open, path, _PIPELINE)
    await asyncio.to_thread(ui.wait, f'''(async () => Boolean(
        (await navigator.serviceWorker.getRegistrations()).some(reg =>
            new URL(reg.scope).pathname === {json.dumps(scope)} && reg.active)))()''')
    await asyncio.to_thread(ui.chrome.reload, target=ui.tab)
    await asyncio.to_thread(ui.visible, _PIPELINE)
    await _eventually(lambda: _controlled(ui, scope), timeout=25, reason='The expected worker did not control the page.')
    return await _eventually(lambda: _boot_inputs(ui.chrome, scope, ui.tab), timeout=40,
                             reason='The controlled pipeline did not persist all boot inputs.')


async def _open_scoped(target, root):
    chrome = root.chrome
    await asyncio.to_thread(root.open, _INSTALL_PAGE, '.o_install_scoped_app')
    manifest = await asyncio.to_thread(chrome.pwa, 'manifest')
    data = manifest.get('result', {})
    _require(all(data.get(key, {}).get('path') == _SCOPE for key in ('scope', 'start_url')),
             'The public install page did not link the CRM-scoped manifest.')
    await asyncio.to_thread(root.evaluate, f'fetch({json.dumps(_WORKER_PATH)}).then(reply => reply.status)')
    headers = chrome.network_records()
    _require(any(row['url'].get('path') == _WORKER_PATH and row.get('status') == 200
                 and row['headers'].get('service-worker-allowed') == _SCOPE for row in headers),
             'The CRM worker response did not advertise its scoped path.')
    if install := getattr(target, 'open_scoped_app', None):
        tab = await install()
    else:
        old_tabs = {tab['id'] for tab in chrome.targets() if tab['kind'] == 'page'}
        installed = await asyncio.to_thread(chrome.pwa, 'install')
        launched = await asyncio.to_thread(chrome.pwa, 'launch')
        if not (installed.get('observed') and launched.get('observed')):
            message = 'This browser could not launch the scoped CRM app.'
            raise EvidenceUnavailable(message)
        tab = await _eventually(lambda: next((row['id'] for row in chrome.targets()
                                             if row['kind'] == 'page' and row['id'] not in old_tabs), None),
                                timeout=20, reason='Installing CRM did not open an app target.')
    ui = _Ui(target, MOBILE, tab)
    await asyncio.to_thread(chrome.configure_viewport, MOBILE, target=tab)
    await asyncio.to_thread(ui.visible, _PIPELINE)
    _require(await asyncio.to_thread(ui.evaluate, f'location.pathname === {json.dumps(_SCOPE)} && matchMedia("(display-mode: standalone)").matches'),
             'The installed CRM did not open its standalone pipeline.')
    return ui


async def _fallback(ui, path, *, menu=False, redirect=False):
    await asyncio.to_thread(ui.chrome.navigate, path, target=ui.tab)
    if menu:
        await asyncio.to_thread(ui.visible, 'h1', _BOOT_PAGE)
        await asyncio.to_thread(ui.visible, 'button[data-available-offline]', 'Try again')
    elif redirect:
        await asyncio.to_thread(ui.visible, _PIPELINE)
        await asyncio.to_thread(ui.visible, _LIVE, "That page isn't saved on this device.")
    else:
        await asyncio.to_thread(ui.visible, 'body', _OFFLINE_PAGE)
        _require(not await asyncio.to_thread(ui.evaluate, f'Boolean({ui._find(_PIPELINE)})'),
                 'The offline page displayed owned data for the wrong scope.')


async def _checkpoint_target(target):
    root = _Ui(target, MOBILE)
    await asyncio.to_thread(root.login, root.records['action_owners']['default'])
    root_inputs = await _warm_worker(root, root.records['pipeline'], '/odoo')
    app = await _open_scoped(target, root)
    scoped_inputs = await _warm_worker(app, _SCOPE, _SCOPE)
    _require(root_inputs['epoch'] == scoped_inputs['epoch'], 'The scoped and root workers did not bind the same owner.')
    try:
        target.proxy.cut()
        await asyncio.to_thread(app.open, _SCOPE, _PIPELINE)
        await asyncio.to_thread(app.visible, _LIVE, 'Saved')
        await _fallback(app, _SCOPE + '?db=offline_gate_other_database')
    finally:
        target.proxy.restore()
    await asyncio.to_thread(app.open, _SCOPE, _PIPELINE)
    removed = await asyncio.to_thread(target.chrome.remove_boot_input, 'menus', target=app.tab)
    _require(removed['observed'] and removed['removed'] == 1, 'The owned menu entry was not removed.')
    try:
        target.proxy.cut()
        await _fallback(app, _SCOPE, menu=True)
    finally:
        target.proxy.restore()
    return {'root': root_inputs, 'crm': scoped_inputs, 'wrong_database': True, 'missing_menus': True,
            'browser': target.chrome.metadata()}


async def run_checkpoint_c(open_target):
    """Check real worker scope, app control and launch fallbacks on an owned browser."""
    async def run():
        async with open_target('checkpoint-c', arm='branch', viewport=MOBILE) as target:
            return await _checkpoint_target(target)
    return await _collect(run)


def _pipeline_state(ui):
    return ui.evaluate('''({url: location.pathname + location.search,
        teams: [...document.querySelectorAll('.o_cp_team_switcher')].map(node => node.innerText),
        facets: [...document.querySelectorAll('.o_searchview_facet')].map(node => node.innerText),
        groups: [...document.querySelectorAll('.o_kanban_group')].map(node => ({
            title: node.querySelector('.o_column_title')?.innerText,
            cards: [...node.querySelectorAll('.o_kanban_record:not(.o_kanban_ghost)')].map(card => card.innerText),
        })),
        list: [...document.querySelectorAll('.o_data_row, .o_pager_value, .o_pager_limit')].map(node => node.innerText),
    })''')


async def _f1_root(target):
    ui = _Ui(target, DESKTOP)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await _warm_worker(ui, ui.records['pipeline'], '/odoo')
    await asyncio.to_thread(ui.click, '.o_cp_team_switcher')
    await asyncio.to_thread(ui.click, '.crm_team_switcher_dropdown .dropdown-item', 'Offline Gate Sales Team')
    await asyncio.to_thread(ui.visible, '.o_cp_team_switcher', 'Offline Gate Sales Team')
    await asyncio.to_thread(ui.edit, 'input.o_searchview_input', 'Offline Gate')
    await asyncio.to_thread(ui.key, 'Enter')
    await asyncio.to_thread(ui.visible, '.o_searchview_facet', 'Offline Gate')
    await asyncio.to_thread(ui.visible, _CARD)
    state = await asyncio.to_thread(_pipeline_state, ui)
    for lead in ('history', 'partial_history', 'activity'):
        await asyncio.to_thread(ui.lead, lead)
        await asyncio.to_thread(ui.visible, '.o-mail-Message')
    await asyncio.to_thread(ui.open, state['url'], _PIPELINE)
    target.proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        await asyncio.to_thread(ui.visible, _CARD)
        await asyncio.to_thread(ui.visible, _STATUS, 'Why are some actions unavailable?')
        pipeline_url = urlsplit(state['url'])
        query = dict(parse_qsl(pipeline_url.query)) | {'view_type': 'list'}
        list_path = urlunsplit(pipeline_url._replace(query=urlencode(query)))
        for name, path in (('unvisited-list', list_path), ('saved-kanban', state['url'])):
            tab = await asyncio.to_thread(target.chrome.new_tab)
            fresh = _Ui(target, DESKTOP, tab)
            try:
                await asyncio.to_thread(fresh.open, path, _PIPELINE)
                await asyncio.to_thread(fresh.visible, _CARD)
                await asyncio.to_thread(fresh.visible, _LIVE, 'Saved')
                if name == 'unvisited-list':
                    await asyncio.to_thread(fresh.visible, _LIVE, "That page isn't saved on this device.")
                restored = await asyncio.to_thread(_pipeline_state, fresh)
                _require(restored['teams'] == state['teams'] and restored['facets'] == state['facets'],
                         'The independent offline tab did not restore the selected team and search.')
            finally:
                await asyncio.to_thread(target.chrome.close_tab, tab)
    finally:
        target.proxy.restore()
    return {'same_profile_independent_tabs': ['unvisited-list', 'saved-kanban'],
            'saved_team': bool(state['teams']), 'saved_search': bool(state['facets']), 'checked_leads': 3}


async def _f1_boot_input(target, kind):
    ui = _Ui(target, DESKTOP)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    boot = await _warm_worker(ui, ui.records['pipeline'], '/odoo')
    options = {'scope': '/odoo'}
    if kind == 'bundle':
        bundles = [path for path in boot['assets'] if path.startswith('/web/assets/') and path.endswith('.js')]
        _require(bundles, 'No boot script was captured in the worker cache.')
        options['asset'] = bundles[0]
    removed = await asyncio.to_thread(target.chrome.remove_boot_input, kind, **options)
    _require(removed['observed'] and removed['removed'] >= 1, 'The selected boot input was not removed.')
    target.proxy.cut()
    try:
        await _fallback(ui, ui.records['pipeline'], menu=kind != 'bundle')
    finally:
        target.proxy.restore()
    return {'removed': removed['removed']}


async def _f2_progress(target):
    viewport = Viewport(412, 915, touch=True)
    ui = _Ui(target, viewport)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.visible, _PIPELINE)
    selector = '.o_column_progress .progress-bar, .o_kanban_group .badge.text-bg-danger.cursor-pointer'
    await asyncio.to_thread(ui.visible, '.o_column_progress .progress-bar')
    target.proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        before = await asyncio.to_thread(_pipeline_state, ui)
        index = len(target.chrome.network_records())
        for control in ('.o_column_progress .progress-bar', '.o_kanban_group .badge.text-bg-danger.cursor-pointer'):
            await asyncio.to_thread(ui.visible, control)
            await asyncio.to_thread(ui.click, control)
            await asyncio.to_thread(ui.visible, _LIVE, 'Search needs a connection.')
            _require(await asyncio.to_thread(_pipeline_state, ui) == before, 'An unavailable progress filter changed the view.')
        await asyncio.to_thread(ui.click, f'{_STATUS} button', 'Why are some actions unavailable?')
        await asyncio.to_thread(ui.visible, '.o_crm_offline_status_reasons', 'Search needs a connection.')
        nodes = await asyncio.to_thread(target.chrome.accessibility)
        _require('Search needs a connection.' in json.dumps(nodes), 'The progress filter reason was absent from the accessibility tree.')
        traffic = target.chrome.network_records(since=index, target_type='page')
        _require(not any(str(row['url'].get('path', '')).startswith('/web/dataset/call_kw/crm.lead/') for row in traffic),
                 'An unavailable progress filter triggered a lead RPC.')
    finally:
        target.proxy.restore()
    await asyncio.to_thread(ui.wait, f'Boolean({ui._find(selector)})')
    return {'cards_and_facets_unchanged': True, 'filter_rpcs': 0, 'announced_reason': True}


def _history_view(ui):
    return ui.evaluate('''({
        notes: [...document.querySelectorAll('.o-mail-Message')].map(row => row.innerText),
        activities: [...document.querySelectorAll('.o-mail-Activity')].map(row => row.innerText),
    })''')


async def _f3_capture(target):
    ui = _Ui(target, MOBILE)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    original = {}
    for name in ('history', 'partial_history'):
        await asyncio.to_thread(ui.lead, name)
        await asyncio.to_thread(ui.visible, '.o-mail-Message')
        await asyncio.to_thread(ui.visible, '.o-mail-Activity')
        original[name] = await asyncio.to_thread(_history_view, ui)
        _require(original[name]['notes'] and original[name]['activities'], 'The fixture history did not render before the cut.')
    target.proxy.cut()
    try:
        for name, online in original.items():
            await asyncio.to_thread(ui.lead, name)
            await asyncio.to_thread(ui.visible, '.o_crm_offline_history_age', 'Saved')
            await asyncio.to_thread(ui.visible, '.o_crm_offline_activity_age', 'Saved')
            await asyncio.to_thread(ui.visible, _LIVE, 'Saved')
            saved = await asyncio.to_thread(_history_view, ui)
            _require(saved == online, 'Saved notes or activities differ from the captured online view.')
        await asyncio.to_thread(ui.visible, '.o_crm_offline_helper', "Older messages aren't saved on this device.")
    finally:
        target.proxy.restore()
    return {'lead_snapshots': len(original), 'separate_ages': True, 'history_gap': True}


async def _f4_pending(target):
    ui = _Ui(target, MOBILE)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.lead, 'stage')
    await asyncio.to_thread(ui.ready)
    target.proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        await asyncio.to_thread(ui.stage)
        await asyncio.to_thread(ui.visible, _LIVE, '1 change waiting to send')
        await asyncio.to_thread(ui.click, f'{_STATUS} button', 'Review')
        await asyncio.to_thread(ui.visible, '.o_crm_offline_review_entry', 'Waiting to send')
        _require(not await asyncio.to_thread(ui.evaluate, '''Boolean([...document.querySelectorAll(
            '.o_crm_offline_review_actions button')].find(button => button.innerText === 'Discard'))'''),
            'The review panel offered Discard for an unsettled change.')
        local = await asyncio.to_thread(_journal, target.chrome)
        _require(len(local['queue']) == 1, 'Review and the committed browser journal disagree.')
    finally:
        target.proxy.restore()
    return {'pending_entries': len(local['queue']), 'live_status': True, 'pending_discard_offered': False}


async def _f7_root_logout(target, identity):
    ui = _Ui(target, DESKTOP)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    boot = await _warm_worker(ui, ui.records['pipeline'], '/odoo')
    chrome = target.chrome
    tab = await asyncio.to_thread(chrome.new_tab)
    other = _Ui(target, DESKTOP, tab)
    await asyncio.to_thread(other.open, ui.records['pipeline'], _PIPELINE)
    if identity:
        await asyncio.to_thread(ui.evaluate, 'void odoo.__WOWL_DEBUG__.root.env.services.check_identity.checkIdentity()')
        await asyncio.to_thread(ui.click, '.modal .btn-close')
    else:
        await asyncio.to_thread(ui.click, '.o_user_menu')
        await asyncio.to_thread(ui.click, '[data-menu=logout]')
    await asyncio.to_thread(ui.visible, 'input[name=login]')
    await asyncio.to_thread(other.visible, 'input[name=login]')

    def ended():
        storage = chrome.storage_snapshot()
        owner = storage['indexeddb']['journal']['owner']
        caches = storage['caches']['entries'].values()
        owner_cache = any(row.get('epoch') == boot['epoch'] for cache in caches for row in cache)
        return owner['epoch'] == boot['epoch'] and owner['state'] == 'ended' and not owner_cache
    await _eventually(ended, timeout=15, reason='Logout did not end the owner and remove its worker material.')
    target.proxy.cut()
    try:
        await _fallback(other, ui.records['pipeline'])
    finally:
        target.proxy.restore()
        await asyncio.to_thread(chrome.close_tab, tab)
    return {'ended_epoch': boot['epoch'], 'stale_tab_signed_out': True, 'neutral_relaunch': True}


async def _f9_legacy(target):
    ui = _Ui(target, MOBILE)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.visible, _PIPELINE)
    observer, chrome = target.observer, target.chrome
    uid = ui.records['users'][ui.records['action_owners']['default']]
    lead, partner = ui.records['leads']['stage'], ui.records['partners']['sync']
    before = await asyncio.to_thread(observer.business_snapshot, [lead], partner_ids=[partner])
    names = {'crm.lead': 'Offline Gate Legacy CRM Name', 'res.partner': 'Offline Gate Legacy Partner Name'}
    target.proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        for model, record in (('crm.lead', lead), ('res.partner', partner)):
            seeded = await asyncio.to_thread(chrome.seed_legacy_row, model, record, name=names[model],
                                             uid=uid, companies=ui.records['companies'][:1])
            _require(seeded['observed'], 'A named fixture legacy row was not seeded.')
        storage = await asyncio.to_thread(chrome.storage_snapshot)
        _require(set(storage['indexeddb']['legacy']['fixture_keys']) == {'crm-gate-crm-lead', 'crm-gate-res-partner'},
                 'The browser did not retain both named fixture rows.')
        index = len(chrome.network_records())
    finally:
        target.proxy.restore()

    def legacy_synced():
        current = observer.business_snapshot([lead], partner_ids=[partner])
        return current if current['rows']['res_partner'][0]['name'] == names['res.partner'] else None
    after = await _eventually(legacy_synced, timeout=drain_window(PLANNED_OUTAGE),
                              reason='The unclaimed partner row did not replay on reconnect.')
    _require(after['rows']['crm_lead'] == before['rows']['crm_lead'], 'The claimed legacy lead row changed the database.')
    requests = chrome.network_records(since=index, target_type='page')
    _require(not any(row['url'].get('path') in ('/web/dataset/call_kw/crm.lead/write', '/crm/offline/call_kw/crm.lead/web_save')
                     for row in requests), 'The claimed CRM row was sent during reconnect.')
    return {'unclaimed_partner_synced': True, 'claimed_lead_changed': False, 'claimed_write_requests': 0}


_SECONDARY_PROOFS = {
    'S1': ('two_real_sessions', 'allowed_salesperson', 'before_and_during_dispatch', 'per_field_merge',
           'stale_augmented_values_removed', 'tracking_both_authors', 'no_prompt', 'one_commit_each'),
    'S2': ('fifty_mixed_entries', 'two_browser_kills', 'ordered_once_after_each_kill', 'migration_creation_interrupted',
           'old_cache_deletion_interrupted', 'crm_legacy_untouched', 'other_model_baseline_fate', 'mixed_tab_recorded',
           'twenty_pending_before_upgrade', 'active_module_work_observed', 'persisted_schema_state_hash',
           'no_early_apply', 'updated_hash_ready', 'ordered_once_after_upgrade'),
    'S3': ('three_users_two_databases', 'menu_logout', 'identity_logout', 'server_expiry', 'stale_tab_fenced',
           'wrong_database_neutral', 'all_reachable_stores_isolated', 'no_foreign_queue_count', 'correct_replay_authors',
           'activity_attachment_rule_purge', 'field_group_purge', 'partner_company_refresh', 'ignored_late_response'),
}
_FURTHER_PROOFS = {
    'F1': ('phone_scoped_cold_launch', 'closed_profile_reopened', 'group_order_kanban_extent', 'list_offset_extent',
           'saved_lead_history', 'no_unhandled_error', 'saved_search_usable', 'review_usable', 'quick_create_eligible'),
    'F2': ('button_and_marker', 'overlay_systray_share', 'hotkeys_and_access_keys', 'handler_guards',
           'unsupported_field', 'unsafe_and_not_ready', 'held_read_useful_helper', 'mouse_touch_and_keyboard',
           'accessible_reasons', 'no_rpc_and_no_local_effect'),
    'F3': ('new_window_replaces_deleted_messages', 'activities_replace_whole_list', 'eviction_gaps'),
    'F4': ('sending', 'refused', 'paused', 'saved_phone_online', 'healthy_desktop_absence', 'review_actions'),
    'F5': ('tour_passed_375x667', 'tour_passed_412x915', 'trusted_touch', 'no_horizontal_overflow', 'touch_targets'),
    'F7': ('scoped_logout', 'uncontrolled_page_logout', 'server_expiry', 'both_caches_purged', 'worker_readiness_retired'),
    'F8': ('pinned_404', 'pre_update_not_ready', 'hash_changed', 'unknown_protocol', 'no_unkeyed_fallback',
           'no_effect_before_ready', 'same_key_eventually_applied'),
    'F9': ('claimed_not_listed', 'other_model_listed'),
    'F10': ('source_export_private', 'terms_exported', 'arabic_rtl', 'light_and_dark', 'phone_and_degraded_desktop',
            'all_terms_translated', 'logical_layout_mirrored', 'uses_odoo_variables', 'desktop_parity_in_arabic_dark'),
}


async def _s4(probes):
    probe = probes.get('S4')
    if probe is None:
        message = 'No 10,000-lead performance fixture was available.'
        raise EvidenceUnavailable(message)
    profiles = {
        'weak': {'rtt_ms': 400, 'loss': .01, 'bandwidth_kbit': 256},
        'flapping': {'duration': FLAP_SECONDS, 'seed': SEED},
        'cut': {'duration': PLANNED_OUTAGE},
    }
    window = drain_window(FLAP_SECONDS)
    results = {}
    for name, options in profiles.items():
        evidence = await probe(profile=name, options=options, viewport=Viewport(375, 667, touch=True, cpu_rate=4),
                               leads=10_000, entries=200, window=window)
        _proof(evidence, ('real_proxy', 'cold_launch', 'saved_lead', 'automatic_drain'))
        for key, ceiling in PERFORMANCE_TARGETS.items():
            value = evidence.get(key)
            if type(value) not in (int, float):
                raise EvidenceUnavailable(f'The {name} profile did not measure {key}.')
            _require(0 <= value <= ceiling if key == 'long_task_ms' else 0 <= value < ceiling,
                     f'The {name} profile exceeded the target for {key}.')
        _require(evidence.get('lead_count') == 10_000 and evidence.get('drained_entries') == 200,
                 f'The {name} profile did not use the declared fixture or drain all entries.')
        _require(0 <= evidence.get('drain_seconds', float('inf')) <= window, f'The {name} profile missed the drain window.')
        _require(evidence.get('browser_peak_rss_bytes', 0) > 0, f'The {name} profile did not measure peak memory.')
        results[name] = evidence
    return {'profiles': results, 'targets': PERFORMANCE_TARGETS, 'drain_window_seconds': window}


async def run_secondary(open_target=None, *, primary=None, probes=None):
    """Run the concurrent edit, interruption, isolation and large-pipeline checks in order."""
    probes = probes or {}
    if primary is None or not any(case['verdict'] in (PASS, FAIL) for case in primary.get('matrix', {}).values()):
        return _aggregate({name: _result(NOT_RUN, 'Run the committed-state matrix first.') for name in SECONDARY})
    results = {}
    for name in SECONDARY:
        if name == 'S4':
            results[name] = await _collect(lambda: _s4(probes))
        elif name == 'S2' and 'S2-upgrade' in probes and open_target is not None:
            other = await _collect(lambda: _observed_case(probes, name, _SECONDARY_PROOFS[name][:8],
                                                                  open_target=open_target, seed=SEED))
            update = await _collect(lambda: _s2_update(open_target, probes['S2-upgrade']))
            results[name] = _aggregate({'browser_interruptions': other, 'server_update': update})
        else:
            results[name] = await _collect(lambda: _observed_case(probes, name, _SECONDARY_PROOFS[name],
                                                                  open_target=open_target, seed=SEED))
    return _aggregate(results)


async def _live_check(open_target, name, callback, viewport=MOBILE):
    async def execute():
        async with open_target(name, arm='branch', viewport=viewport) as target:
            return await callback(target)
    return await _collect(execute)


async def _real_devices(probes):
    if 'F6' not in probes:
        return _result(UNVERIFIED, 'Android Chrome and iPhone Safari device recordings were not available.')
    return await _collect(lambda: _observed_case(probes, 'F6', (
        'android_chrome_real_device', 'iphone_safari_real_device', 'https', 'installed_standalone',
        'scoped_worker_control', 'airplane_mode_pipeline', 'both_recordings')))


async def _f10(probes):
    result = await _observed_case(probes, 'F10', _FURTHER_PROOFS['F10'], render_variants=((True, 'ar_001'),))
    probe = probes.get('F10-contrast')
    if probe is None:
        message = 'No measured contrast was available for the Arabic screens.'
        raise EvidenceUnavailable(message)
    samples = await probe()
    expected = {'phone-light', 'phone-dark', 'desktop-light', 'desktop-dark'}
    _require(set(samples) == expected, 'Contrast was not measured in all four Arabic screen modes.')
    _require(all(values and all(type(value) in (int, float) and 4.5 <= value <= 21 for value in values)
                 for values in samples.values()), 'A text contrast ratio falls below 4.5:1.')
    return result | {'lowest_contrast': {mode: min(values) for mode, values in samples.items()}}


async def run_further(open_target, *, checkpoint_c=None, probes=None, fixtures=None, observability_options=None,
                      checkpoint_d=None):
    """Collect the browser, device, compatibility and observability checks separately."""
    probes = probes or {}
    checks = {}
    for name in FURTHER:
        if name == 'F6':
            checks[name] = await _real_devices(probes)
            continue
        if name == 'F11':
            if checkpoint_d is not None:
                checks[name] = checkpoint_d
            elif fixtures is None or observability_options is None:
                checks[name] = _result(NOT_RUN, 'The isolated observability services were not configured.')
            else:
                checks[name] = await run_observability(fixtures, **observability_options)
            continue
        parts = {}
        if name == 'F1':
            parts['scoped_checkpoint'] = checkpoint_c or _result(NOT_RUN, 'Run checkpoint C before testing scoped boot.')
            parts['independent_tabs'] = await _live_check(open_target, 'F1-root', _f1_root, DESKTOP)
            for kind in ('menus', 'readiness', 'bundle'):
                parts[kind] = await _live_check(open_target, f'F1-without-{kind}',
                                                lambda target, kind=kind: _f1_boot_input(target, kind), DESKTOP)
        elif name == 'F2':
            parts['progress_and_rotting'] = await _live_check(open_target, 'F2-progress', _f2_progress)
        elif name == 'F3':
            parts['saved_history'] = await _live_check(open_target, 'F3-history', _f3_capture)
        elif name == 'F4':
            parts['pending_review'] = await _live_check(open_target, 'F4-pending', _f4_pending)
        elif name == 'F7':
            for mode in ('user-menu', 'identity'):
                parts[mode] = await _live_check(open_target, f'F7-{mode}',
                                                lambda target, mode=mode: _f7_root_logout(target, mode == 'identity'), DESKTOP)
        elif name == 'F9':
            parts['legacy_replay'] = await _live_check(open_target, 'F9-legacy', _f9_legacy)
        if name == 'F10':
            parts['arabic_themes'] = await _collect(lambda: _f10(probes))
        else:
            parts['remaining'] = await _collect(lambda: _observed_case(probes, name, _FURTHER_PROOFS[name],
                                                                      open_target=open_target))
        checks[name] = _aggregate(parts)
    return _aggregate(checks)


_G5_CASES = {
    'lead_deleted': ('V1', 'lead.unlink()', 'lead_unavailable', 'This lead is no longer available to you.'),
    'lead_revoked': ('V1', 'lead.user_id = other', 'lead_unavailable', 'This lead is no longer available to you.'),
    'activity_done': ('V19', 'activity.action_feedback()', 'activity_already_done', 'This activity was already marked done.'),
    'activity_deleted': ('V19', 'activity.unlink()', 'activity_unavailable', 'This activity is no longer available to you.'),
    'won_state': ('V14', "lead.type = 'lead'", 'state', 'This lead has changed, so this action no longer applies.'),
    'won_noop': ('V14', 'lead.action_set_won()', None, None),
    'restore_noop': ('V15', 'lead.action_restore()', None, None),
    'archive_noop': ('V12', 'lead.action_archive()', None, None),
    'unarchive_noop': ('V13', 'lead.action_unarchive()', None, None),
    'unsafe_no_effect': ('V3', None, 'unsafe', 'This change has to be made while connected.'),
}


def _arrange_outcome(target, variant, name, mutation):
    fixtures, database = target.fixtures, target.database
    if name == 'unsafe_no_effect':
        fixtures.sentinel(database, 'G5', source=fixtures.repository)
        return
    records = database.records
    lead = records['leads'][variant.fixture]
    activity = records['activities'].get(variant.fixture, 0)
    other = records['users']['b']
    script = (f"lead = env['crm.lead'].browse({lead})\nactivity = env['mail.activity'].browse({activity})\n"
              f'other = {other}\n{mutation}\nenv.cr.commit()\n')
    subprocess.run(fixtures.odoo_command(database.name, source=fixtures.repository, shell=True),
                   cwd=fixtures.repository, env=fixtures.environment, input=script, text=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90, check=True)


async def _g5_outcome(target, name, specification):
    variant_id, mutation, reason, copy = specification
    variant = next(variant for variant in VARIANTS if variant.id == variant_id)
    ui = _Ui(target, MOBILE)
    fixture, chrome, proxy = target.fixtures, target.chrome, target.proxy
    await asyncio.to_thread(ui.login, _role(ui.records, variant))
    await asyncio.to_thread(_prepare, ui, variant)
    await asyncio.to_thread(ui.ready)
    before = _keys((await asyncio.to_thread(_journal, chrome))['queue'])
    high = await asyncio.to_thread(target.observer.lead_high_watermark)
    proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        await asyncio.to_thread(_ordinary_action, ui, variant, offline=True)
        entries = await _eventually(lambda: _fresh_entries(chrome, before, 1), timeout=20,
                                    reason='The ordinary action was not recorded before the fixture changed.')
        entry = entries[0]
        await asyncio.to_thread(_arrange_outcome, target, variant, name, mutation)
        snapshot = await asyncio.to_thread(_snap, target.observer, ui.records, variant, high)
        sentinel = await asyncio.to_thread(fixture.sentinel_count, target.database, source=fixture.repository) if name == 'unsafe_no_effect' else None
    finally:
        proxy.restore()
    window = drain_window(PLANNED_OUTAGE)
    if reason:
        def rejected():
            return next((row for row in _journal(chrome)['queue'] if row['key'] == entry['key']
                         and row['state'] == 'rejected'), None)
        row = await _eventually(rejected, timeout=window, reason='The unavailable change did not stay in the review queue.')
        _require(row['reason'] == reason, 'The rejection has the wrong reason.')
        await asyncio.to_thread(ui.visible, _STATUS, 'could not be sent')
        await asyncio.to_thread(ui.click, f'{_STATUS} button', 'Review')
        await asyncio.to_thread(ui.visible, '.o_crm_offline_review_entry', copy)
        if name in ('lead_deleted', 'lead_revoked'):
            text = await asyncio.to_thread(ui.text, '.o_crm_offline_review_entry')
            _require(ui.records['selectors'][variant.fixture] not in text, 'Review revealed an unavailable lead name.')
    else:
        ledger = await _wait_commit(target, entries, timeout=window)
        _require(ledger[0]['outcome'] == 'noop', 'The current target state did not settle as a no-op.')
        await _eventually(lambda: _entry_settled(chrome, entries), timeout=window, reason='The no-op stayed queued.')
    final = await asyncio.to_thread(_snap, target.observer, ui.records, variant, high)
    _require(_typed_eq(final, snapshot), 'The rejected or no-op attempt changed committed business state.')
    if sentinel is not None:
        final_count = await asyncio.to_thread(fixture.sentinel_count, target.database, source=fixture.repository)
        _require(final_count == sentinel, 'The guarded refusal ran the automation sentinel.')
    return {'outcome': reason or 'noop', 'business_unchanged': True, 'op': entry['key']}


async def _g5(open_target, probes):
    results = {}
    for name, specification in _G5_CASES.items():
        results[name] = await _live_check(open_target, 'G5-' + name,
                                         lambda target, name=name, specification=specification: _g5_outcome(target, name, specification))
        if results[name]['verdict'] in (UNVERIFIED, SKIP):
            results[name] = _result(NOT_RUN, results[name].get('reason', 'No live evidence was available.'))
    results['vacuum_and_stale'] = await _live_check(open_target, 'G5-vacuum', _g5_stale)
    if results['vacuum_and_stale']['verdict'] in (UNVERIFIED, SKIP):
        results['vacuum_and_stale']['verdict'] = NOT_RUN
    checked = _G5_CASES.keys() | {'vacuumed_key_stale', 'retained_fence'}
    remaining = tuple(name for name in _g_requirements()['G5'] if name not in checked)
    results['remaining'] = await _collect(lambda: _observed_case(probes, 'G5', remaining, open_target=open_target), primary=True)
    return _aggregate(results) | {'collected_evidence': {
        'business_errors': 'test_crm_offline_guard.py', 'output_mapping': 'crm_offline_operations.test.js',
    }}


async def _i9(open_target, probes):
    plan = probes.get('I9')
    if plan is None:
        message = 'No mixed-action browser fixture was available for I9.'
        raise EvidenceUnavailable(message)
    async with open_target('I9-mixed', arm='branch', viewport=MOBILE) as target:
        batch = await plan(target=target, variants=VARIANTS)
        entries = sorted(batch['entries'], key=lambda entry: (entry['uid'], entry['seq']))
        _require(set(batch['variants']) == {variant.id for variant in VARIANTS}, 'The flapping batch omitted a variant.')
        _require(len(_keys(entries)) == len(entries) >= len(VARIANTS), 'The mixed batch did not journal each action.')
        proxy = target.proxy
        start = max((event.index for event in proxy.events), default=0)
        await proxy.flap(FLAP_SECONDS, seed=SEED)
        events = [event.kind for event in proxy.events if event.index > start]
        _require(events.count('cut') >= 2 and events.count('restored') >= 2, 'The fixture link did not flap.')
        rows = await _wait_commit(target, entries, timeout=drain_window(FLAP_SECONDS))
        for uid in {entry['uid'] for entry in entries}:
            _check_order([entry for entry in entries if entry['uid'] == uid], [row for row in rows if row['user_id'] == uid])
        facts = await batch['verify'](rows)
        return {'variants': list(batch['variants']), 'cut_events': events.count('cut'), 'committed_entries': len(rows),
                'observations': _proof(facts, ('one_effect_per_action', 'automatic_progress', 'retired_all_entries'))}


async def _s2_update(open_target, prepare):
    async with open_target('S2-update', arm='branch', viewport=MOBILE) as target:
        batch = await prepare(target=target, count=20)
        journal = await asyncio.to_thread(_journal, target.chrome)
        entries = sorted(journal['queue'], key=lambda entry: entry['seq'])
        _require(len(entries) == 20 and all(entry['state'] == 'pending' for entry in entries),
                 'The upgrade fixture did not retain 20 pending changes.')
        keys = [entry['key'] for entry in entries]
        fixtures, observer = target.fixtures, target.observer
        log = fixtures.run_dir / f'{target.database.name}-interrupted-update.log'
        command = fixtures.odoo_command(target.database.name, '-u', 'crm', '--stop-after-init', '--no-http',
                                        source=fixtures.repository)
        target.proxy.cut()
        await target.stop_server(abrupt=False)
        with log.open('xb') as output:
            update = await asyncio.create_subprocess_exec(*command, cwd=fixtures.repository, env=fixtures.environment,
                                                          stdout=output, stderr=subprocess.STDOUT)
            try:
                def loader_started():
                    return 'module crm: creating or updating database tables' in log.read_text(errors='replace')
                work = await asyncio.to_thread(observer.wait_for_module_work, odoo_pid=update.pid, timeout=30,
                                                upgrade_started=loader_started)
            finally:
                if update.returncode is None:
                    update.kill()
                await update.wait()
        _require(update.returncode == -9, 'The update exited without being interrupted during CRM work.')
        await asyncio.to_thread(observer.wait_for_backend_exit, work, timeout=15)
        persisted = {'module_state': await asyncio.to_thread(observer.module_state),
                     'schema': await asyncio.to_thread(observer.readiness)}
        _require(not await asyncio.to_thread(observer.ledger, keys=keys), 'Pending work applied during the interrupted update.')
        persisted['registry_hash'] = await batch['inspect_interrupted_registry']()
        _require(persisted['registry_hash'], 'The interrupted registry hash was not observed.')
        with log.with_suffix('.finished.log').open('xb') as output:
            await asyncio.to_thread(subprocess.run, command, cwd=fixtures.repository, env=fixtures.environment,
                                    stdout=output, stderr=subprocess.STDOUT, timeout=180, check=True)
        await target.start_server()
        _require(not await asyncio.to_thread(observer.ledger, keys=keys), 'Work applied while the proxy was still cut.')
        target.proxy.restore()
        rows = await _wait_commit(target, entries, timeout=drain_window(PLANNED_OUTAGE))
        _check_order(entries, rows)
        await _eventually(lambda: _entry_settled(target.chrome, entries), timeout=drain_window(PLANNED_OUTAGE),
                          reason='The upgraded server did not retire all pending changes.')
        facts = await batch['verify'](rows)
        return {'observed_upgrade_work': work, 'persisted_after_kill': persisted, 'replayed': len(rows),
                'observations': _proof(facts, ('new_hash_ready', 'once_only_business_effects'))}


async def _g5_stale(target):
    variant = VARIANTS[0]
    ui = _Ui(target, MOBILE)
    observer, chrome, proxy = target.observer, target.chrome, target.proxy
    fixture, database = target.fixtures, target.database
    await asyncio.to_thread(ui.login, _role(ui.records, variant))
    await asyncio.to_thread(ui.lead, 'stage')
    await asyncio.to_thread(ui.ready)
    async with _hold_sender(ui):
        await asyncio.to_thread(ui.stage)
        entries = await _eventually(lambda: _fresh_entries(chrome, set(), 1), timeout=20,
                                    reason='The stage change was not accepted.')
        original = entries[0]
        key = original['key']
        proxy.arm(variant.route, key, 'hold_before_forward')
    await proxy.wait_for('held', op=key)
    lead = ui.records['leads']['stage']
    await asyncio.to_thread(ui.evaluate, f'''odoo.__WOWL_DEBUG__.root.env.services.orm
        .webRead('crm.lead', [{lead}], {{specification: {{name: {{}}}}}}).then(rows => rows.length)''')
    await _eventually(lambda: _entry_settled(chrome, entries), timeout=drain_window(PLANNED_OUTAGE),
                      reason='The copy sent on a later read did not retire the stage entry.')
    await asyncio.to_thread(ui.edit, f'{_FORM} [name=expected_revenue] input', '50001')
    await asyncio.to_thread(ui.click, _SAVE)

    def confirmed():
        rows = observer.ledger(keys=[key])
        fence = observer.fence(original['journal'])
        if rows and rows[0]['confirmed_date'] and fence and fence['settled_through'] >= original['seq']:
            return rows[0], fence
        return None

    row, fence = await _eventually(confirmed, timeout=20, reason='The next send did not confirm the earlier ledger row.')
    script = ("from datetime import timedelta\nfrom odoo import fields\n"
              "ledger = env['crm.offline.operation']\n"
              f"ledger.browse({row['id']}).confirmed_date = fields.Datetime.now() - timedelta(hours=25)\n"
              'ledger._gc_confirmed_operations()\nenv.cr.commit()\n')
    await asyncio.to_thread(subprocess.run, fixture.odoo_command(database.name, source=fixture.repository, shell=True),
                            cwd=fixture.repository, env=fixture.environment, input=script, text=True,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90, check=True)
    _require(not await asyncio.to_thread(observer.ledger, keys=[key]), 'Vacuum did not remove the confirmed ledger row.')
    before = await asyncio.to_thread(observer.business_snapshot, [lead])
    proxy.release(key)
    released = await proxy.wait_for('released', op=key)
    await proxy.wait_for('upstream_response_complete', op=key, after=released.index)

    def stale_reply():
        for attempt in _wire(chrome, key):
            detail = attempt.get('body', {}).get('value', {}).get('error', {}).get('data', {})
            if detail.get('arguments') == [_key_digest('stale')]:
                return True
        return False

    await _eventually(stale_reply, timeout=10, reason='The held fixture request did not receive a stale refusal.')
    after = await asyncio.to_thread(observer.business_snapshot, [lead])
    _require(_typed_eq(before, after), 'The vacuumed operation reapplied its business effect.')
    _require(await asyncio.to_thread(observer.fence, original['journal']) == fence, 'Vacuum or replay removed the fence.')
    _require(not await asyncio.to_thread(observer.ledger, keys=[key]), 'The refused stale key recreated a ledger row.')
    return {'confirmed_sequence': row['sequence'], 'settled_through': fence['settled_through'], 'stale': True}
