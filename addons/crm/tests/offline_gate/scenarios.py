# Part of Odoo. See LICENSE file for full copyright and licensing details.

if __name__ == '__main__':
    import sys

    usage = (
        'Usage: python addons/crm/tests/offline_gate/scenarios.py --help\n'
        'For gate options, run: python addons/crm/tests/offline_gate/run_gate.py --help'
    )
    if sys.argv[1:] == ['--help']:
        sys.stdout.write(f'{usage}\n')
        raise SystemExit(0)
    raise SystemExit(f'scenarios.py does not run the gate.\n{usage}')

import asyncio
import copy
import hashlib
import json
import random
import re
import shutil
import signal
import subprocess
from collections import Counter
from contextlib import (
    AsyncExitStack,
    ExitStack,
    asynccontextmanager,
    contextmanager,
    suppress,
)
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from functools import partial
from html import unescape
from pathlib import Path
from threading import Event
from time import monotonic, sleep
from urllib.parse import urlencode
from uuid import uuid4

import polib
from cdp_client import (
    JOURNAL_STORES,
    JOURNAL_VERSION,
    DevToolsError,
    TrustedInputError,
    Viewport,
    fixture_visibility_probe,
)
from fixtures import PIN, RESULT, FixtureEvidenceError
from observability_check import run_observability
from parity import apply_masks, derive_aa_masks
from pg_observer import _TRACKING_VALUE, AttachmentEvidenceError
from psycopg2 import Error as DatabaseError
from psycopg2 import sql
from tcp_proxy import CRM_PIPELINE_READ
from upgrade_check import _command_record

__all__ = [
    'COVERAGE', 'VARIANTS', 'assert_online_equivalence', 'drain_window',
    'measure_s4_profile', 'run_checkpoint_c', 'run_further', 'run_primary', 'run_secondary', 's4_parameters',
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
S4_VIEWPORT = Viewport(375, 667, touch=True, cpu_rate=4)
S4_LEADS = 10_000
S4_ENTRIES = 200
S4_BATCH_SETUP_SECONDS = 180
S4_LATE_OBSERVATION_SECONDS = 240
S4_PROFILES = {
    'weak': {'duration': 0, 'seed': SEED, 'rtt_ms': 400, 'loss': .01, 'bandwidth_kbit': 256},
    'flapping': {'duration': FLAP_SECONDS, 'seed': SEED},
    'cut': {'duration': PLANNED_OUTAGE},
}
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
    positional_diagnostic: bool = False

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
    Variant('V7', 'Drag several cards to different stages', 'multi_move', 'web_save_multi', pipeline=True),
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
_I2_CREATE_VARIANTS = ('V8', 'V9', 'V10')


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
        case _:
            return ''


def _coverage():
    for variant in VARIANTS:
        devices = ('phone', 'desktop') if variant.desktop else ('phone',)
        for device in devices:
            for interruption in (f'I{i}' for i in range(7)):
                restarts = ('before-forward', 'after-commit') + (('retirement',) if variant.id == 'V9' else ())
                for sample in (restarts if interruption == 'I5' else ('',)):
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


class EvidenceNotRun(EvidenceUnavailable):
    """Report that no live provider executed the check."""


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


_ONLINE_CLOCK_FIELDS = {
    'crm_lead': {'date_automation_last', 'date_closed', 'date_last_stage_update', 'date_open'},
    'ir_cron_trigger': {'call_at'},
    'mail_activity': {'date_done'},
    'mail_message': {'date'},
    'mail_notification': {'read_date'},
}
_MAIL_MESSAGE_ID = re.compile(r'<([0-9]+\.[0-9]+\.[0-9]+)(-openerp-[^<>\s@]+@[^<>\s@]+)>')


def _split_online_message_ids(snapshot):
    rows = snapshot.get('rows', {})
    if 'mail_message' not in rows:
        return snapshot
    messages = []
    for row in rows['mail_message']:
        message_id = row.get('message_id')
        generated = _MAIL_MESSAGE_ID.fullmatch(message_id) if isinstance(message_id, str) else None
        messages.append(row | {'message_id': generated.groups()} if generated else row)
    return snapshot | {'rows': rows | {'mail_message': messages}}


def _online_maskable(path):
    match path:
        case ('rows', table, _, field):
            return field in ('create_date', 'write_date') or field in _ONLINE_CLOCK_FIELDS.get(table, ())
        case ['rows', 'crm_lead', _, 'duration_tracking', 'd'] | ['rows', 'mail_message', _, 'message_id', 0]:
            return True
    return False


def _require_online_match(reference, candidate, message):
    if not _typed_eq(reference, candidate):
        paths = list(derive_aa_masks(reference, candidate))
        details = ', '.join('/'.join(map(str, path)) for path in paths[:8])
        reason = f'Unmasked paths: {details}.' if details else 'Snapshot shape or value type differs.'
        raise EvidenceFailure(f'{message} {reason}')


def assert_online_equivalence(first, second, actual):
    """Compare committed rows and relationships, masking only observed clock and message-header variation."""
    first, second, actual = map(_split_online_message_ids, (first, second, actual))
    _require(_typed_eq(first.get('attachment_payloads'), second.get('attachment_payloads')),
             'The pinned controls differ in attachment payloads.')
    masks = {path: mask for path, mask in derive_aa_masks(first, second).items() if _online_maskable(path)}
    reference = apply_masks(first, masks)
    _require_online_match(reference, apply_masks(second, masks), 'The pinned controls differ.')
    _require_online_match(reference, apply_masks(actual, masks), 'The committed result differs from the pinned controls.')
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
    if action is None:
        return _result(NOT_RUN, 'No live fixture was available.')
    try:
        return _result(PASS, **await action())
    except EvidenceNotRun as error:
        return _result(NOT_RUN, str(error))
    except EvidenceUnavailable as error:
        return _result(FAIL if primary else UNVERIFIED, str(error))
    except (EvidenceFailure, TimeoutError, TrustedInputError) as error:
        return _result(FAIL, str(error))
    except (AssertionError, AttributeError, LookupError, TypeError, ValueError, DevToolsError, OSError,
            RuntimeError, subprocess.SubprocessError, ExceptionGroup) as error:
        return _result(FAIL, f'Fixture stopped with {type(error).__name__}.')


_ACK_CHECKS = ('committed_applies', 'duplicate_answers', 'delivered_acknowledgements')
_DEPENDENCY_CHECKS = ('pending_placeholder', 'atomic_rewrite', 'committed_target')
_V7_GESTURE_UNAVAILABLE = (
    'A kanban drop sends the whole selection to one stage. No supported gesture sends different stages in one save.'
)


class _PrimaryAssertions:
    def __init__(self, cell):
        self.observed = {}
        if cell.interruption == 'I8':
            self.required = {'G3': ('refused_without_dispatch', 'refused_without_effects')}
            return
        effects = ('committed_keys', 'business_effects')
        if cell.interruption in ('I1', 'I2'):
            effects = ('no_effect_before_recovery', *effects)
        progress = ('automatic_dispatch', 'automatic_progress') if cell.interruption in ('I0', 'I4') else ('automatic_progress',)
        self.required = {'G1': progress, 'G2': ('intake_order',), 'G3': effects}
        if cell.variant is not None:
            self.required['G4'] = ('pinned_online_equivalence',)
        if cell.interruption in ('I3', 'I4', 'I5', 'I6', 'I7'):
            self.required['G8'] = _ACK_CHECKS
        if cell.variant is not None and cell.variant.id == 'V9':
            self.required['G9'] = _DEPENDENCY_CHECKS

    @contextmanager
    def observe(self, gate, name, *, continue_on_failure=False):
        evidence = {}
        try:
            yield evidence
        except asyncio.CancelledError:
            self.observed[gate, name] = _result(NOT_RUN, 'Interrupted before this assertion finished.', evidence=evidence)
            raise
        except Exception as error:
            reason = str(error) if isinstance(error, (EvidenceUnavailable, AssertionError, TimeoutError, TrustedInputError)) else ''
            verdict = NOT_RUN if isinstance(error, EvidenceNotRun) else FAIL
            self.observed[gate, name] = _result(verdict, reason or type(error).__name__, evidence=evidence)
            if not continue_on_failure or not isinstance(error, (EvidenceFailure, EvidenceNotRun, TimeoutError)):
                raise
        else:
            self.observed[gate, name] = _result(PASS, evidence=evidence)

    def results(self, prerequisite):
        return {gate: _aggregate({name: self.observed.get((gate, name), _result(NOT_RUN, prerequisite))
                                  for name in names}) for gate, names in self.required.items()}


async def _primary_control(open_target, variant, *, sequence_changes=None, **options):
    starts = {}

    async def samples():
        return {'samples': await _online_controls(open_target, variant, sequence_changes=sequence_changes,
                                                  sequence_starts=starts, **options)}

    result = await _collect(samples, primary=True)
    if sequence_changes:
        result['control_sequence_starts'] = starts
    return result


def _control_samples(control):
    if control['verdict'] != PASS:
        raise EvidenceNotRun(f'Pinned A/A controls {control["verdict"]}: {control["reason"]}')
    return control['samples']


_FORM = '.o_form_view'
_PIPELINE = '.o_opportunity_kanban .o_kanban_renderer'
_CARD = '.o_kanban_record:not(.o_kanban_ghost)'
_SAVE = '.o_form_button_save'
_STATUS = '.o_crm_offline_status'
_LIVE = f'{_STATUS} [role=status][aria-live=polite]'
_CREATED_NAME = 'Offline Gate New Opportunity'
_ACTIVITY_FEEDBACK = 'Fixture activity feedback'
_CONTACT_EMAIL = 'offline-updated@example.invalid'
_CONTACT_PHONE = '+1 202 555 0178'
_PRIORITY_TAG = 'Offline Gate Priority'
_SENDER_LOCK = 'offline-keyed-send'
_FAULTS = {
    'I0': 'pass', 'I1': 'drop_before_forward', 'I2': 'hold_before_forward',
    'I3': 'drop_after_reply', 'I4': 'duplicate', 'I6': 'hold_before_forward',
    'I7': 'hold_before_forward',
}


async def _eventually(probe, *, timeout, reason):
    deadline = monotonic() + timeout
    while monotonic() < deadline:
        if (outcome := await asyncio.to_thread(probe)) and monotonic() <= deadline:
            return outcome
        await asyncio.sleep(.05)
    raise EvidenceFailure(reason)


@dataclass(frozen=True)
class _RecoveryWindow:
    start: float
    seconds: float

    def remaining(self):
        left = self.start + self.seconds - monotonic()
        _require(left > 0, 'The recovery window elapsed before all settlement checks completed.')
        return left


def _durability_schedule(variant):
    rng = random.Random(f'{SEED}:{variant.id}')
    return tuple(rng.uniform(.05, .45) for _ in range(DURABILITY_CYCLES))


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
        self.chrome.click_node(self._find(css, text, index), touch=use_touch, target=self.tab, timeout=25)

    def choose(self, css, label=None):
        node = (f'[...document.querySelectorAll({json.dumps(css)})].find(element => element.getClientRects().length && '
                f'({json.dumps(label)} === null || element.textContent.trim() === {json.dumps(label)}))')
        self._choose_node(node)

    def _choose_node(self, node, *, align='nearest', touch=None):
        use_touch = self.viewport.touch if touch is None else touch
        self.chrome.click_node(node, align=align, touch=use_touch, stable=True, target=self.tab, timeout=25)

    def key(self, key, *, modifiers=0):
        self.chrome.key(key, modifiers=modifiers, target=self.tab)

    def edit(self, css, value, *, blur=True, hit_test=False, align='nearest'):
        if hit_test:
            self._choose_node(self._find(css), align=align)
            self.wait(f'Boolean({self._find(css)}?.contains(document.activeElement))')
        else:
            self.click(css)
        self.key('a', modifiers=2)
        self.chrome.type_text(value, target=self.tab)
        if blur:
            self.key('Tab')

    def open(self, path, css, text=None):
        self.chrome.navigate(path, target=self.tab)
        self.visible(css, text)

    def login(self, role, *, redirect=None, prefill_login=False, timeout=25):
        self.chrome.configure_viewport(self.viewport, target=self.tab)
        login, password = self.target.fixtures.credentials(role)
        params = {'db': self.target.database.name, 'redirect': redirect or self.records['pipeline']}
        if prefill_login:
            params['login'] = login
        query = urlencode(params)
        form = 'form.oe_login_form'
        self.open('/web/login?' + query, f'{form} input[name=login]')
        self.edit(f'{form} input[name=login]', login)
        self.edit(f'{form} input[name=password]', password)
        self.click(f'{form} button[type=submit]')
        self.wait(f'Boolean({self._find(".o_web_client")})', timeout=timeout)

    def pipeline(self):
        self.open(self.records['pipeline'], _PIPELINE)

    def lead(self, fixture):
        self.open(f'{self.records["pipeline"]}/{self.records["leads"][fixture]}', _FORM)
        self.visible(f'{_FORM} [name=name]')

    def ready(self, *, timeout=25):
        self.wait('''Boolean(odoo.__WOWL_DEBUG__?.root?.env?.crmOffline?.ownerActive &&
                             odoo.__WOWL_DEBUG__.root.env.crmOffline.offline.getKeyedReadiness('crm')?.ready)''',
                  timeout=timeout)

    def go_degraded(self):
        self.evaluate('odoo.__WOWL_DEBUG__.root.env.crmOffline.offline.checkConnection().then(() => true)')
        self.visible(_LIVE)

    def action_menu(self, label):
        toggle = '.o_cp_action_menus button[data-hotkey=u]:not(:disabled)'
        self.choose(toggle)
        self.visible(f'{toggle}[aria-expanded=true]')
        menu = ('.o_bottom_sheet_ready.o_bottom_sheet_snapping:not(.o_bottom_sheet_dismissing) '
                '.o-dropdown--menu.o_bottom_sheet_body, .o-dropdown--menu:not(.o_bottom_sheet_body)')
        self.choose(f':is({menu}) .o_menu_item', label)
        if label == 'Delete':
            self.choose('.modal-footer .btn-danger', 'Delete')
        elif label == 'Archive':
            self.choose('.modal-footer .btn-primary', 'Archive')

    def stage(self, name='Offline Gate Qualified'):
        inline = '.o_statusbar_status button[role=radio]:not(:disabled)'
        if self.evaluate(f'Boolean({self._find(inline, name)})'):
            self.choose(inline, name)
        else:
            toggle = '.o_statusbar_status button.dropdown-toggle:not(:disabled)'
            compact = f'{toggle}:not([aria-label])'
            if self.evaluate(f'Boolean({self._find(compact)})'):
                toggle = compact
            self.choose(toggle)
            # A tap can miss its target while the phone sheet is still moving.
            menu = ('.o_bottom_sheet_ready.o_bottom_sheet_snapping:not(.o_bottom_sheet_dismissing) .dropdown-item, '
                    '.o-dropdown--menu:not(.o_bottom_sheet_body) .dropdown-item')
            self.choose(menu, name)

    def focus_card_column(self, name):
        card = self._find(_CARD, name)
        self.wait(f'''(() => {{
            const column = {card}?.closest('.o_kanban_group');
            if (!column) return false;
            column.scrollIntoView({{block: 'nearest', inline: 'start', behavior: 'instant'}});
            return true;
        }})()''')

    def drag(self, names):
        if len(names) == 1 and self.viewport.touch:
            self.drag_single_touch(names[0])
            return self._check_drop_column(names[0])
        if len(names) > 1:
            source = self._find(_CARD, names[0])
            if self.viewport.touch:
                self.chrome.start_touch(self.chrome._input_aim(source, 'nearest', False), target=self.tab, timeout=25)
                try:
                    self.visible('.o_record_selected')
                    self.chrome.end_touch(target=self.tab)
                except BaseException:
                    with suppress(DevToolsError, TimeoutError):
                        self.chrome.cancel_touch(target=self.tab)
                    raise
            else:
                self.chrome.click_node(source, target=self.tab, timeout=25, modifiers=1)
            for name in names[1:]:
                self.click(_CARD, name)
            self.wait(f'document.querySelectorAll(".o_record_selected").length === {len(names)}')
        end = self.point('.o_kanban_group .o_column_title', 'Offline Gate Qualified')
        edge = self.viewport.width - 12

        def trail(start):
            x = (edge if end[0] > start[0] else 12) if self.viewport.touch else end[0]
            return [(start[0] + (x - start[0]) * i / 20, start[1] + (end[1] + 70 - start[1]) * i / 20)
                    for i in range(1, 21)]

        self.chrome.drag_node(self._find(_CARD, names[-1]), trail, target=self.tab, timeout=25,
                              touch=self.viewport.touch)
        if len(names) == 1:
            return self._check_drop_column(names[0])
        return None

    def _stage_column(self):
        stage = self.records['stages']['qualified']
        return f'''(() => {{
            const id = {_model_root(True)}?.groups.find(group => group.value === {stage})?.id;
            return [...document.querySelectorAll('{_PIPELINE} > .o_kanban_group:not(.o_column_folded)')]
                .find(column => column.dataset.id === id);
        }})()'''

    def _check_drop_column(self, name):
        card = self._find(f'{_CARD}:not(.o_dragged)', name)
        try:
            return self.wait(f'''(() => {{
                const card = {card};
                const column = {self._stage_column()};
                if (!column || card?.closest('.o_kanban_group') !== column) return null;
                card.scrollIntoView({{block: 'nearest', inline: 'nearest', behavior: 'instant'}});
                const r = card.getBoundingClientRect(), c = column.getBoundingClientRect();
                const left = Math.max(0, r.left, c.left), right = Math.min(innerWidth, r.right, c.right);
                const top = Math.max(0, r.top, c.top), bottom = Math.min(innerHeight, r.bottom, c.bottom);
                const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
                return left < right && top < bottom && card.contains(hit) ? {self.records['stages']['qualified']} : null;
            }})()''')
        except TimeoutError as error:
            actual = self.evaluate(f'''({card})?.closest('.o_kanban_group')
                ?.querySelector('.o_column_title')?.textContent.trim()''')
            message = f'The dropped card is not visible in Offline Gate Qualified (column: {actual or "not found"}).'
            raise EvidenceFailure(message) from error

    def drag_single_touch(self, name):
        selector = f'{_CARD}.o_draggable'
        card = self._find(selector, name)
        column = self._stage_column()
        self.visible(selector, name)
        self.focus_card_column(name)
        self.evaluate(f'''({card}).scrollIntoView({{
            block: 'center', inline: 'nearest', behavior: 'instant',
        }})''')
        aim = f'''(() => {{
            const card = {card};
            const source = card?.closest('.o_kanban_group');
            const destination = {column};
            if (!source || !destination || destination === source) return null;
            const rect = card.getBoundingClientRect();
            const x = (Math.max(1, rect.left) + Math.min(innerWidth - 1, rect.right)) / 2;
            const y = Math.min(innerHeight - 2, rect.bottom - 8);
            const pickupX = x + 12 * Math.sign(destination.getBoundingClientRect().left - source.getBoundingClientRect().left);
            return card.contains(document.elementFromPoint(x, y)) &&
                card.contains(document.elementFromPoint(pickupX, y)) ? [card, [x, y, pickupX]] : null;
        }})()'''

        def dispatch(kind, point=None):
            self.chrome._page_call('Input.dispatchTouchEvent', {
                'type': kind, 'touchPoints': [{'x': point[0], 'y': point[1]}] if point is not None else [],
            }, self.tab)

        _, y, pickup_x = self.chrome.start_touch(aim, target=self.tab, timeout=25)
        dropped = False
        try:
            pickup_deadline = monotonic() + 5
            self.wait(f'''({card})?.getAnimations().some(animation =>
                animation.animationName === 'o-draggable-bounce' && animation.playState === 'finished')''',
                      pickup_deadline - monotonic())
            dispatch('touchMove', (pickup_x, y))
            self.wait(f'''Boolean(({card})?.matches('.o_dragged'))''', pickup_deadline - monotonic())
            self.evaluate(f'''({column})?.scrollIntoView({{
                block: 'nearest', inline: 'center', behavior: 'instant',
            }})''')
            drop_x, drop_y = self.wait(f'''(() => {{
                const column = {column};
                if (!column) return null;
                const rect = column.parentElement.getBoundingClientRect();
                const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
                return document.elementFromPoint(x, y)?.closest('.o_kanban_group') === column ? [x, y] : null;
            }})()''')
            dispatch('touchMove', (drop_x, drop_y))
            self.wait(f'''(async () => {{
                const column = {column}, board = column?.parentElement;
                const hovered = () => column?.matches('.o_kanban_hover') &&
                    document.elementFromPoint({drop_x}, {drop_y})?.closest('.o_kanban_group') === column;
                if (!hovered()) return false;
                const position = () => {{
                    const {{left, top}} = column.getBoundingClientRect();
                    return [board.scrollLeft, column.scrollTop, left, top];
                }};
                const before = position();
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                return hovered() && position().every((value, index) => value === before[index]);
            }})()''')
            self.chrome.end_touch(target=self.tab)
            dropped = True
        finally:
            if not dropped:
                with suppress(DevToolsError, TimeoutError):
                    self.chrome.cancel_touch(target=self.tab)

    def open_quick_create(self, *, stage_id=None, offline=False):
        if offline:
            first_stage = self.evaluate(f'''(() => {{
                const groups = {_model_root(True)}?.groups;
                return (groups?.find(group => !group.isFolded) ?? groups?.[0])?.value;
            }})()''')
            _require(first_stage == stage_id, 'The New control does not target the fixture stage.')
            self.choose('.o-kanban-button-new[data-crm-offline-action=quick_create]')
        elif stage_id is None:
            self.choose('.o_kanban_group button.o_kanban_quick_add')
        else:
            node = f'''(() => {{
                const id = {_model_root(True)}?.groups.find(group => group.value === {stage_id})?.id;
                const column = [...document.querySelectorAll('.o_kanban_group')].find(group => group.dataset.id === id);
                column?.scrollIntoView({{block: 'nearest', inline: 'start', behavior: 'instant'}});
                return column?.querySelector('button.o_kanban_quick_add');
            }})()'''
            self._choose_node(node)
        self.visible('.o_kanban_quick_create [name=name] input')

    def quick_create(self, *, stage_id=None, offline=False):
        self.open_quick_create(stage_id=stage_id, offline=offline)
        name = '.o_kanban_quick_create [name=name] input'
        self.edit(name, _CREATED_NAME, blur=False, hit_test=True)
        self.wait(f'{self._find(name)}?.value === {json.dumps(_CREATED_NAME)}')
        self.choose('.o_kanban_quick_create button.o_kanban_add')

    def open_lost(self):
        button = 'button[data-hotkey=l]'
        if not self.evaluate(f'Boolean({self._find(button)})'):
            self.choose('.o_statusbar_buttons button.dropdown-toggle-split')
            button = (f'.o_bottom_sheet_ready.o_bottom_sheet_snapping:not(.o_bottom_sheet_dismissing) {button}, '
                      f'.o-dropdown--menu:not(.o_bottom_sheet_body) {button}')
        self.choose(button)

    def lost(self, offline):
        self.open_lost()
        if offline:
            selector = '.o_crm_lost_offline_dialog select[name=lost_reason_id]'
            reason = self.records['lost_reasons'][0]
            offset = self.wait(f'''(() => {{
                const options = [...({self._find(selector)}?.options ?? [])];
                const index = options.findIndex(option => option.value === {json.dumps(str(reason))});
                return index >= 0 ? [index] : null;
            }})()''')[0]
            self.choose(selector)
            self.key('Home')
            for _ in range(offset):
                self.key('ArrowDown')
            self.key('Enter')
            self.wait(f'Number({self._find(selector)}?.value) === {reason}')
            note = '.o_crm_lost_offline_dialog textarea[name=lost_feedback]'
            submit = '.modal button[form^=o_crm_lost_offline_]'
        else:
            self.choose('.modal [name=lost_reason_id] .o_selection_badge', 'Offline Gate Budget')
            note = '.modal [name=lost_feedback] .odoo-editor-editable'
            submit = '.modal button[name=action_lost_reason_apply]'
        self.edit(note, 'Fixture closing note', blur=False)
        self.choose(submit)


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


def _ready_for_primary(ui):
    ui.ready()
    ui.wait('''(() => {
        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        const facts = crm.capabilityContext({});
        return facts.ownerActive && facts.strictDurability && facts.keyAvailable && facts.readiness?.ready;
    })()''')


def _warm_tag_choice(ui, fixture):
    tag_id = ui.records['tags'][-1]
    saved_choice = f'''(async () => {{
        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        if (!crm.canCapture()) return false;
        const choices = await crm.offline.searchMany2XRecords('crm.tag', {json.dumps(_PRIORITY_TAG)});
        return choices.some(choice => choice.id === {tag_id} && choice.display_name === {json.dumps(_PRIORITY_TAG)})
            && {tag_id};
    }})()'''
    ui.lead('contact')
    ui.visible('[name=tag_ids] .o_tag', _PRIORITY_TAG)
    ui.wait(saved_choice)
    ui.lead(fixture)
    dialog = '.o_select_create_dialog_content'
    ui.choose('[name=tag_ids] input')
    ui.visible(f'{dialog} {_CARD}', _PRIORITY_TAG)
    ui.choose(f'.modal:has({dialog}) button[aria-label=Close]')
    ui.wait(f'!Boolean({ui._find(dialog)})')
    return ui.wait(saved_choice)


def _prepare(ui, variant, *, batch=False):
    ui.pipeline()
    if variant.id == 'V16' and ui.viewport.touch:
        reason = ui.records['lost_reasons'][0]
        ui.wait(f'''(() => {{
            const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
            return crm.state.lists.lostReasons?.some(({{id}}) => id === {reason});
        }})()''')
    if variant.fixture and not variant.pipeline:
        ui.lead(variant.fixture)
    if variant.id == 'V10':
        ui.open(f'{ui.records["pipeline"]}/new', _FORM)
        ui.wait(f'Boolean({_model_root(False)}?.isNew)')
    if variant.id == 'V4' or (batch and variant.pipeline):
        _show_all_pipeline(ui)


_MOUNTED_CRM_MODEL = '''
    const nodes = [odoo.__WOWL_DEBUG__.root.__owl__];
    for (const node of nodes) {
        nodes.push(...Object.values(node.children));
        const model = node.component?.model;
        if (model?.root?.resModel === 'crm.lead' && Boolean(model.root.isGrouped) === grouped) return model.root;
    }
    return null;
'''


def _model_root(grouped):
    return f'(() => {{ const grouped = {json.dumps(grouped)}; {_MOUNTED_CRM_MODEL} }})()'


def _positional_moves(records):
    return [(records['leads'][key], records['stages'][stage])
            for key, stage in (('move', 'qualified'), ('multi_move', 'proposal'))]


def _positional_move(ui):
    moves = _positional_moves(ui.records)
    _require(len({stage for _, stage in moves}) == len(moves), 'The positional fixture needs distinct target stages.')
    ui.wait(f'''(() => {{
        const list = {_model_root(True)};
        if (list?.groupByField?.name !== 'stage_id') return false;
        const moves = {json.dumps(moves)};
        const records = moves.map(([id]) => list.records.find(row => row.resId === id));
        if (records.some((row, i) => !row || row.data.stage_id?.id === moves[i][1]) ||
            moves.some(([, stage]) => !list.groups.some(group => group.value === stage))) return false;
        const ids = records.map(row => row.resId);
        const values = moves.map(([, stage]) => ({{stage_id: stage}}));
        window.__crmGatePositionalSave = null;
        void list.model.orm.webSaveMulti(list.resModel, ids, values, {{
            context: list.context, specification: {{stage_id: {{}}}},
        }}).then(
            rows => window.__crmGatePositionalSave = {{ids: rows.map(row => row.id)}},
            error => window.__crmGatePositionalSave = {{error: error.constructor.name}}
        );
        return true;
    }})()''')


def _check_contact_flags(ui):
    facts = ui.evaluate(f'''(() => {{
        const values = {_model_root(False)}?.data;
        return values && [values.partner_id?.id, values.partner_email_update, values.partner_phone_update];
    }})()''')
    _require(facts == [ui.records['partners']['sync'], True, True],
             'The fixture form did not expose both update flags for the same partner.')


def _prime_pending_create(ui):
    ui.open_quick_create(stage_id=ui.records['stages']['new'])
    ui.choose('.o_kanban_quick_create button.o_kanban_cancel')
    ui.wait(f'!Boolean({ui._find(".o_kanban_quick_create [name=name] input")})')


def _mounted_lead_chatter(lead):
    return f'''(() => {{
        const {{Chatter}} = odoo.loader.modules.get('@mail/chatter/web_portal_project/chatter');
        const nodes = [odoo.__WOWL_DEBUG__.root.__owl__];
        for (const node of nodes) {{
            nodes.push(...Object.values(node.children));
            const component = node.component;
            if (!(component instanceof Chatter) || !component.rootRef()?.isConnected) continue;
            const thread = component.thread();
            if (thread?.model === 'crm.lead' && thread.id === {lead}) return component;
        }}
        return null;
    }})()'''


def _native_note_fetch(chatter, note_id):
    return f'''(async () => {{
        const component = {chatter};
        if (!component) return null;
        const thread = component.thread();
        await component.load(thread, component.requestList);
        const {{messages}} = await thread.fetchMessagesData({{fetchParams: {{around: {note_id}}}}});
        const messageIds = messages.map(message => message?.id ?? message).filter(Number.isInteger);
        return {{message_ids: messageIds, can_post: Boolean(thread.canPostMessage)}};
    }})()'''


def _wait_primary_note(ui, lead):
    snapshot = ui.target.observer.business_snapshot([lead])
    notes = [row['id'] for row in snapshot['rows']['mail_message']
             if row['message_type'] == 'comment' and 'Fixture pipeline note' in (row['body'] or '')]
    _require(len(notes) == 1, 'The selected lead needs one committed fixture note.')
    note_id = notes[0]
    crm = 'odoo.__WOWL_DEBUG__.root.env.crmOffline'
    try:
        if not ui.viewport.touch:
            chatter = _mounted_lead_chatter(lead)
            ui.wait(f'{crm}.canCapture() && Boolean({chatter})')
            fetched = ui.evaluate(_native_note_fetch(chatter, note_id))
            _require(fetched and fetched['can_post'] and note_id in fetched['message_ids'],
                     'The desktop chatter did not return the fixture note with permission to post.')
        return ui.wait(f'''(async () => {{
            const crm = {crm};
            const history = await (await crm.getStore())?.getHistory({lead});
            const window = history?.windows.find(window => window.messages.some(message => message.id === {note_id}));
            const fields = history?.fields;
            const canPost = fields?.hasWriteAccess?.value.values.hasWriteAccess ||
                fields?.canPostOnReadonly?.value.values.canPostOnReadonly;
            return crm.canCapture() && crm.state.historyControls?.leadId === {lead} && window && canPost
                ? {{lead_id: {lead}, note_id: {note_id}, saved_at: window.savedAt}} : null;
        }})()''')
    except (TimeoutError, DevToolsError) as error:
        message = 'Chatter did not save the fixture note and posting permission before the cut.'
        raise EvidenceFailure(message) from error


def _ordinary_action(ui, variant, *, offline):
    ids = ui.records
    name = ids['selectors'].get(variant.fixture)
    match variant.id:
        case 'V1':
            ui.stage()
            stage = ids['stages']['qualified']
            ui.wait(f'{_model_root(False)}?.data.stage_id?.id === {stage}')
            values = ui.evaluate(f'{_model_root(False)}._getChanges()')
            allowed = {'stage_id'} if offline else {'stage_id', 'probability', 'automated_probability'}
            _require(values.get('stage_id') == stage and values.keys() <= allowed,
                     'The form did not produce the expected stage edit and permitted onchange values.')
            ui.choose(_SAVE)
            return [[ids['leads'][variant.fixture]], values]
        case 'V2':
            _check_contact_flags(ui)
            ui.edit(f'{_FORM} [name=expected_revenue] input', '1700', hit_test=True)
            ui.edit(f'{_FORM} [name=email_from] input', _CONTACT_EMAIL, hit_test=True)
            ui.edit(f'{_FORM} [name=phone] input', _CONTACT_PHONE, hit_test=True)
            _check_contact_flags(ui)
            ui.choose(_SAVE)
        case 'V3':
            if ui.viewport.touch:
                ui.focus_card_column(name)
            card = ui._find(_CARD, name)
            star = f'{card}?.querySelector(\'button.o_priority_star[role=radio]\')'
            if offline and ui.viewport.touch:
                saved_pipeline = ui._find('.o_control_panel button[data-crm-pipeline-team][aria-current=true]')
                star = f'{saved_pipeline} && {star}'
            ui._choose_node(star)
        case 'V4':
            card = ui._find(_CARD, name)
            if ui.viewport.touch:
                ui.focus_card_column(name)
            else:
                # The regular desktop card reveals its Assign link only on hover.
                x, y = ui.point(_CARD, name)
                ui.chrome._page_call('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': x, 'y': y}, ui.tab)
            assign = '[name=user_id] .o_quick_assign'
            if offline:
                current = ui._find('.o_control_panel button[data-crm-pipeline-team][aria-current=true]')
                ui._choose_node(f'{current} && {card}?.querySelector({json.dumps(assign + ":not([aria-disabled=true])")})')
            else:
                ui._choose_node(f'{card}?.querySelector({json.dumps(assign)})')
            label = f'Offline Rep {ids["action_owners"]["salesperson"].upper()}'
            if offline:
                picker = 'select[data-crm-offline-action=kanban_salesperson]'
                user_id = ids['users'][ids['action_owners']['salesperson']]
                offset = ui.wait(f'''(() => {{
                    const select = {ui._find(picker)};
                    if (!select || document.activeElement !== select) return null;
                    const options = [...select.options].filter(option => !option.disabled);
                    const index = options.findIndex(option =>
                        Number(option.value) === {user_id} && option.text === {json.dumps(label)});
                    return index < 0 ? null : [index];
                }})()''')[0]
                ui.key(' ')
                ui.chrome.key('Home', virtual_key=36, target=ui.tab)
                for _ in range(offset):
                    ui.key('ArrowDown')
                ui.key('Enter')
                return None
            popover = '.o_m2o_tags_avatar_field_popover'
            ui.edit(f'{popover} input[role=combobox]', label, blur=False)
            option = f'{popover} [role=option]'
            ui.visible(option, label)
            selected = f'{option}[aria-selected=true]'
            if not ui.evaluate(f'Boolean({ui._find(selected, label)})'):
                ui.key('ArrowDown')
            ui.visible(selected, label)
            ui.key('Enter')
        case 'V5':
            ui.choose('[name=tag_ids] .o_delete')
            if ui.viewport.touch and not offline:
                ui.choose('[name=tag_ids] input')
                ui.choose(f'.o_select_create_dialog_content {_CARD}', _PRIORITY_TAG)
                ui.wait('!document.querySelector(".o_select_create_dialog_content")')
            else:
                ui.edit('[name=tag_ids] input', _PRIORITY_TAG, blur=False, hit_test=True)
                ui.choose('.o-autocomplete--dropdown-item [role=option]', _PRIORITY_TAG)
            ui.visible('[name=tag_ids] .o_tag', _PRIORITY_TAG)
            ui.choose(_SAVE)
        case 'V6':
            if offline and not ui.viewport.touch:
                saved_pipeline = ui._find('.o_control_panel button[data-crm-pipeline-team][aria-current=true]')
                draggable = ui._find(f'{_CARD}.o_draggable[data-crm-stage-drag]', name)
                ui.wait(f'Boolean({saved_pipeline} && {draggable})')
            return ui.drag([name])
        case 'V7':
            _require(variant.positional_diagnostic, _V7_GESTURE_UNAVAILABLE)
            _positional_move(ui)
        case 'V8' | 'V9':
            if offline:
                ui.wait(f'({_create_facts(ui)})?.status === "protected_write"')
            ui.quick_create(stage_id=ids['stages']['new'], offline=offline)
            if variant.id == 'V9':
                ui.drag([_CREATED_NAME])
        case 'V10':
            ui.edit(f'{_FORM} [name=name] :is(input, textarea)', _CREATED_NAME, hit_test=True)
            ui.choose(_SAVE)
        case 'V11' | 'V12' | 'V13':
            ui.action_menu({'V11': 'Delete', 'V12': 'Archive', 'V13': 'Unarchive'}[variant.id])
        case 'V14':
            ui.choose('button[name=action_set_won_rainbowman]')
        case 'V15':
            ui.choose('button[name=action_restore]')
        case 'V16' | 'V17':
            ui.lost(offline and variant.id == 'V16')
        case 'V18':
            ui.choose('.o-mail-Chatter-logNote')
            ui.edit('.o-mail-Composer .odoo-editor-editable, textarea.o-mail-Composer-input',
                    'Fixture offline note :smile: & <em>literal</em>', hit_test=True)
            ui.choose('.o-mail-Composer-send:not(:disabled)')
        case 'V19':
            ui.choose('.o-mail-Activity-markDone')
            ui.edit('.o-mail-ActivityMarkAsDone textarea', _ACTIVITY_FEEDBACK, blur=False, hit_test=True)
            ui.choose('.o-mail-ActivityMarkAsDone button[aria-label="Done"]')
        case _:
            message = 'Unknown CRM fixture action.'
            raise ValueError(message)
    return None


def _journal(chrome, *, target=None):
    db = chrome.storage_snapshot(target=target)['indexeddb']
    _require(db['observed'] and db['journal'] is not None, 'The browser did not expose the fixture journal.')
    return db['journal']


def _keys(entries):
    return {entry['key'] for entry in entries}


def _key_digest(key):
    return {'sha256': hashlib.sha256(key.encode()).hexdigest()}


def _wire(chrome, key):
    marker = _key_digest(key)
    return [row for row in chrome.network_records(target_type='page')
            if row.get('post', {}).get('kind') == 'json' and isinstance(row['url'].get('path'), str)
            and row['url']['path'].startswith('/crm/offline/')
            and row['post']['value'].get('params', {}).get('offline', {}).get('op') == marker]


def _snap(observer, records, variant, high_watermark, *, filestore=None):
    selected = [variant.fixture] if variant.fixture else []
    if variant.id == 'V7':
        selected.append('move')
    lead_ids = [records['leads'][name] for name in selected]
    try:
        return observer.business_snapshot(
            lead_ids, team_ids=records['teams'], partner_ids=records['partners'].values(),
            activity_ids=[records['activities'][name] for name in selected if name in records['activities']],
            attachment_ids=[records['attachments'][name] for name in selected if name in records['attachments']],
            meeting_ids=[records['meetings'][name] for name in selected if name in records.get('meetings', {})],
            cron_ids=[records['enrichment_cron']] if records['enrichment_cron'] else [],
            created_after_id=high_watermark, filestore=filestore,
        )
    except (AttachmentEvidenceError, FixtureEvidenceError) as error:
        raise EvidenceFailure(str(error)) from error


_EFFECT_TABLES = ('crm_lead', 'mail_message', 'mail_notification', 'mail_mail', 'crm_lead_lost', 'ir_cron_trigger')


def _effect_rows(snapshot):
    rows = snapshot['rows']
    result = {table: {row['id'] for row in rows[table]} for table in _EFFECT_TABLES}
    result['archived_activities'] = {row['id'] for row in rows['mail_activity'] if row['active'] is False}
    result['tracking_values'] = {(row['id'], i) for row in rows['mail_message'] if row['message_type'] == 'tracking'
                                 for i, _ in enumerate(_TRACKING_VALUE.finditer((row['body'] or '').rsplit('<div>', 1)[-1]))}
    return result


def _effects(before, after, webhooks=0):
    old, current = _effect_rows(before), _effect_rows(after)
    return {key: [len(current[key] - ids), len(ids - current[key])] for key, ids in old.items()} | {
        'webhooks': [webhooks, 0],
    }


def _check_effects(action, effects, control, *, outcome='applied'):
    if outcome in ('rejected', 'noop'):
        _require(not any(amount for pair in effects.values() for amount in pair),
                 f'{action} produced a business effect despite its {outcome} outcome.')
        return
    if effects != control:
        differences = {name: {'actual': effects.get(name), 'control': control.get(name)}
                       for name in sorted(effects.keys() | control.keys()) if effects.get(name) != control.get(name)}
        message = f'{action} business effect additions and removals differ from its online control: {differences}'
        raise EvidenceFailure(message)
    match action:
        case 'V8' | 'V9-create' | 'V10':
            _require(effects['crm_lead'] == effects['ir_cron_trigger'] == [1, 0],
                     'The create did not insert one opportunity and one enrichment trigger.')
        case 'V11':
            _require(effects['crm_lead'] == [0, 1], 'Delete did not remove exactly one opportunity.')
        case 'V16' | 'V17':
            _require(effects['crm_lead_lost'] == [1, 0], 'Lost did not insert exactly one wizard.')
        case 'V18' | 'V19':
            _require(effects['mail_message'] == [1, 0], 'The chatter action did not post exactly one message.')
            if action == 'V19':
                _require(effects['archived_activities'] == [1, 0], 'Mark done did not archive exactly one activity.')


def _created_opportunity(snapshot, previous):
    existing = {row['id'] for row in previous['rows']['crm_lead']}
    created = [row for row in snapshot['rows']['crm_lead'] if row['id'] not in existing and row['name'] == _CREATED_NAME]
    _require(len(created) < 2, 'More than one opportunity was created for a single action.')
    return created[0] if created else None


def _check_committed_values(variant, records, before, after):
    leads = {row['id']: row for row in after['rows']['crm_lead']}
    if variant.id == 'V2':
        lead = leads[records['leads']['contact']]
        partner_id = records['partners']['sync']
        partner = next(row for row in after['rows']['res_partner'] if row['id'] == partner_id)
        _require(lead['partner_id'] == partner_id and lead['expected_revenue'] == 1700
                 and partner['email'] == lead['email_from'] == _CONTACT_EMAIL
                 and re.sub(r'\D', '', partner['phone'] or '') == re.sub(r'\D', '', lead['phone'] or '')
                 == re.sub(r'\D', '', _CONTACT_PHONE),
                 'The form save did not update revenue and both contacts on the expected partner.')
    elif variant.id == 'V7':
        _require(all(leads[lead]['stage_id'] == stage for lead, stage in _positional_moves(records)),
                 'The positional write did not move each card to its own stage.')
    elif variant.id == 'V11':
        meeting = records['meetings']['delete']
        initial = next((row for row in before['rows']['calendar_event'] if row['id'] == meeting), None)
        final = next((row for row in after['rows']['calendar_event'] if row['id'] == meeting), None)
        _require(initial and initial['res_id'] == initial['opportunity_id'] == records['leads']['delete']
                 and final and not any(final[field] for field in ('res_id', 'res_model_id', 'opportunity_id')),
                 'The fixture meeting was not preserved and detached when the lead was deleted.')


def _check_order(expected, ledger):
    _require([row['key'] for row in ledger] == [entry['key'] for entry in expected],
             'Ledger insertion order differs from intake order.')
    for entry, row in zip(expected, ledger):
        _require((row['journal'], row['sequence'], row['user_id']) == (entry['journal'], entry['seq'], entry['uid']),
                 'A committed operation has the wrong owner or journal position.')
        _require(row['outcome'] == 'applied', 'The protected fixture action did not apply.')


def _primary_ledger(assertions, entries, rows, final_states):
    with assertions.observe('G2', 'intake_order', continue_on_failure=True) as evidence:
        excluded = {key for key, state in final_states.items() if state in ('rejected', 'blocked')}
        excluded.update(row['key'] for row in rows if row['outcome'] == 'rejected')
        expected, inserted = {}, {}
        for entry in entries:
            if entry['key'] not in excluded:
                expected.setdefault(entry['uid'], []).append((entry['key'], entry['journal'], entry['seq']))
        for row in rows:
            if row['key'] not in excluded:
                inserted.setdefault(row['user_id'], []).append((row['key'], row['journal'], row['sequence']))
        evidence.update(intake=expected, inserted=inserted, excluded=sorted(excluded))
        keys = {key for group in inserted.values() for key, _, _ in group}
        _require(inserted == {uid: present for uid, group in expected.items()
                              if (present := [item for item in group if item[0] in keys])},
                 'The committed rows did not follow intake order and owner positions.')
        if inserted != expected:
            reason = 'Not all eligible keys have a committed row to compare in intake order.'
            raise EvidenceNotRun(reason)
    with assertions.observe('G3', 'committed_keys', continue_on_failure=True) as evidence:
        evidence.update(expected_keys=[entry['key'] for entry in entries],
                        ledger_outcomes=[(row['key'], row['outcome']) for row in rows])
        _require(Counter(evidence['ledger_outcomes']) == Counter((key, 'applied') for key in evidence['expected_keys']),
                 'The ledger did not record exactly one apply per accepted key.')


def _acknowledged_trace(row, owner):
    return (all(row[field] == owner[field] for field in ('db', 'uid', 'epoch')) and
            row.get('acknowledged') is True and row.get('endedAt') is not None)


async def _primary_progress(assertions, chrome, entries, window):
    keys = _keys(entries)
    owners = {(entry['db'], entry['uid']) for entry in entries}
    states = dict.fromkeys(keys, 'unknown')
    retirements = {}

    def final():
        journal = _journal(chrome)
        owner = journal['owner']
        retirements.clear()
        if not owner or owner['state'] != 'active' or owners != {(owner['db'], owner['uid'])}:
            states.update(dict.fromkeys(keys, 'unknown'))
            return None
        queued = {entry['key']: entry['state'] for entry in journal['queue'] if entry['key'] in keys}
        states.update(dict.fromkeys(keys, 'missing'))
        states.update(queued)
        for row in journal['trace']:
            key = row['key']
            if (key in keys and key not in queued and _acknowledged_trace(row, owner) and
                row.get('outcome') in ('retired', 'stale', 'policy_settled')):
                retirements[key] = {field: row[field] for field in ('attempt', 'endedAt', 'outcome')}
                states[key] = 'retired'
        if keys <= retirements.keys() | {key for key, state in queued.items() if state in ('rejected', 'blocked')}:
            return states
        return None

    with assertions.observe('G1', 'automatic_progress') as evidence:
        evidence.update(keys=sorted(keys), drain_window_seconds=window.seconds, last_observed_states=states,
                        retirement_traces=retirements)
        try:
            return await _eventually(final, timeout=window.remaining(),
                                     reason='The accepted changes did not reach a final state within the recovery window.')
        finally:
            evidence['elapsed_seconds'] = monotonic() - window.start


def _check_save_wire(variant, records, attempts, after, *, stage_args=None, guarded=None):
    if variant.id not in ('V1', 'V2', 'V7'):
        return
    ordinary = f'/web/dataset/call_kw/crm.lead/{variant.method}'
    routes = (variant.route,) if guarded else (ordinary,) if guarded is False else (ordinary, variant.route)
    saves = [row['post']['value']['params']['args'] for row in attempts
             if row['url']['path'] in routes and row.get('post', {}).get('kind') == 'json']
    _require(saves, 'Chrome did not capture the intended save route and RPC arguments.')
    if variant.id == 'V1':
        _require(stage_args and all(args == stage_args for args in saves),
                 'The stage save arguments did not match the guarded or native intent.')
        lead = next(row for row in after['rows']['crm_lead'] if row['id'] == stage_args[0][0])
        _require(all(lead[field] == value for field, value in stage_args[1].items()),
                 'The committed lead did not match the stage save arguments.')
    elif variant.id == 'V7':
        moves = _positional_moves(records)
        ids, stages = zip(*moves)
        expected = [list(ids), [{'stage_id': stage} for stage in stages]]
        _require(all(args == expected for args in saves), 'The positional wire values do not match the two intended moves.')
    else:
        lead = next(row for row in after['rows']['crm_lead'] if row['id'] == records['leads']['contact'])
        _require(all(ids == [lead['id']] and vals.get('expected_revenue') == 1700
                     and vals.get('email_from') == _key_digest(_CONTACT_EMAIL)
                     and vals.get('phone') in (_key_digest(lead['phone']), _key_digest(_CONTACT_PHONE))
                     for ids, vals in saves), 'The saved CRM operation did not carry revenue, e-mail and phone.')


def _check_create_move(entries, ledger, snapshot, stage):
    create, move = entries
    _require(create['creates'] and move['dependency'] == create['key'],
             'The stage move did not depend on the pending create key.')
    created_ids = ledger[0]['res_ids']['crm.lead']
    _require(len(created_ids) == 1 and ledger[1]['res_ids']['crm.lead'] == created_ids,
             'The dependent move did not target the ID returned by the create.')
    matches = [row for row in snapshot['rows']['crm_lead'] if row['id'] == created_ids[0]]
    _require(len(matches) == 1 and matches[0]['name'] == _CREATED_NAME and matches[0]['stage_id'] == stage,
             'The mapped opportunity did not commit at the dependent move’s target stage.')


def _primary_dependency_target(assertions, entries, ledger, snapshot, stage):
    by_key = {row['key']: row for row in ledger}
    with assertions.observe('G9', 'committed_target', continue_on_failure=True) as evidence:
        evidence.update(keys=[entry['key'] for entry in entries], target_stage=stage)
        if not _keys(entries) <= by_key.keys():
            reason = 'The create or dependent has no committed ledger row.'
            raise EvidenceNotRun(reason)
        rows = [by_key[entry['key']] for entry in entries]
        evidence['committed_targets'] = [row['res_ids'] for row in rows]
        _check_create_move(entries, rows, snapshot, stage)


def _dependency_state(ui, entries):
    create, move = entries
    namespace = [create['db'], create['uid']]
    return ui.chrome._storage_probe('''
        return withDB('offline_queue', async db => {
            if (db.version !== params.version) return null;
            const tx = db.transaction(['queue', 'placeholders']);
            const queue = tx.objectStore('queue');
            const [source, dependent, mapping] = await Promise.all([
                request(queue.get(params.create)), request(queue.get(params.move)),
                request(tx.objectStore('placeholders').getKey(params.mapping))
            ]);
            if ([source, dependent].some(row => row && row.epoch !== params.epoch)) return null;
            return {source: source?.state ?? null, dependent: dependent?.state ?? null,
                dependency: dependent?.dependency ?? null, mapping: mapping !== undefined};
        });
    ''', target=ui.tab, version=JOURNAL_VERSION, epoch=create['epoch'],
        create=[*namespace, create['key']], move=[*namespace, move['key']],
        mapping=[*namespace, create['epoch'], create['key']])


def _journal_args(ui, key):
    return ui.evaluate(f'''(async () => {{
        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        const entry = (await crm.offline.keyedEntries('crm')).find(row => row.key === {json.dumps(key)});
        return entry?.value?.request?.params?.args ?? null;
    }})()''')


def _check_pending_dependency(ui, entries, evidence, *, check_card=True):
    create, move = entries
    key = create['key']
    evidence.update(placeholder=key, visible_placeholder_checked=False)
    if check_card:
        _require(not key.isdecimal(), 'The pending opportunity has a numeric placeholder.')
        ui.visible(f'{_CARD}[data-id={json.dumps(key)}] button[data-crm-offline-action=pending_lead]', _CREATED_NAME)
        evidence['visible_placeholder_checked'] = True
    state = _dependency_state(ui, entries)
    evidence['journal_state'] = state
    _require(state == {'source': 'pending', 'dependent': 'pending', 'dependency': key, 'mapping': False},
             'The unacknowledged create and its dependent did not share the expected journal state.')
    arguments = _journal_args(ui, move['key'])
    evidence['args'] = arguments
    _require(isinstance(arguments, list) and len(arguments) == 2 and arguments[0] == [key],
             'Before retirement the dependent did not actually target the placeholder.')
    _require(arguments[1] == {'stage_id': ui.records['stages']['qualified']},
             'The pending card did not drop in the Qualified fixture stage.')


def _check_dependency_rewrite(state, arguments, ids, stage):
    _require(state == {'source': None, 'dependent': 'pending', 'dependency': None, 'mapping': True},
             'One journal transaction did not expose the removal, rewrite and mapping together.')
    _require(ids and len(ids) == 1 and type(ids[0]) is int and ids[0] > 0 and arguments == [ids, {'stage_id': stage}],
             'The durable dependent did not contain the real ID from the committed create.')


async def _observe_dependency(target, ui, entries, received, window, sample, evidence, *, pause_event='held'):
    create, move = entries
    proxy = target.proxy
    held = await proxy.wait_for(pause_event, op=move['key'], after=received.index, timeout=window.remaining())
    evidence['held_event'] = held.index
    rows = await asyncio.to_thread(target.observer.ledger, keys=[create['key'], move['key']])
    evidence['ledger_outcomes'] = [(row['key'], row['outcome']) for row in rows]
    _require(evidence['ledger_outcomes'] == [(create['key'], 'applied')],
             'The dependent reached Odoo before inspection of the committed create and journal rewrite.')
    ids = rows[0]['res_ids'].get('crm.lead')
    state = await asyncio.to_thread(_dependency_state, ui, entries)
    arguments = await asyncio.to_thread(_journal_args, ui, move['key'])
    evidence.update(committed_create_ids=ids, journal_state=state, args=arguments)
    _check_dependency_rewrite(state, arguments, ids, ui.records['stages']['qualified'])
    rpc_id = next(event.rpc_id for event in proxy.events
                  if event.kind == 'received' and event.request_id == held.request_id)
    evidence['wire_request'] = rpc_id
    attempt = await _eventually(lambda: _wire(target.chrome, move['key']), timeout=window.remaining(),
                                reason='Chrome did not capture the held dependent request.')
    _require(any(row['post']['value']['id'] == rpc_id and row['post']['value']['params']['args'] == arguments
                 for row in attempt), 'The dependent request did not dispatch the rewritten ID.')
    intermediate = await asyncio.to_thread(sample), target.fixtures.webhook.count
    if pause_event == 'held':
        proxy.release(move['key'])
    return intermediate


def _fresh_entries(chrome, previous, count):
    entries = sorted((entry for entry in _journal(chrome)['queue'] if entry['key'] not in previous),
                     key=lambda entry: entry['seq'])
    return entries if len(entries) >= count else None


def _entry_settled(chrome, entries):
    journal = _journal(chrome)
    return journal if not _keys(entries) & _keys(journal['queue']) else None


async def _no_commit(target, sample, before, entry, *, evidence=None):
    ledger = await asyncio.to_thread(target.observer.ledger, keys=[entry['key']])
    fence = await asyncio.to_thread(target.observer.fence, entry['journal'])
    current = await asyncio.to_thread(sample)
    result = {'ledger_rows': len(ledger), 'fence': fence, 'business_unchanged': _typed_eq(current, before)}
    if evidence is not None:
        evidence.update(result)
    _require(not ledger and result['business_unchanged'], 'A lost or rolled-back request changed committed state.')
    return result


def _check_fault_request(proxy, received, *, before=None):
    events = proxy.events if before is None else proxy.events[:before.index - 1]
    _require([event for event in events if event.kind == 'received' and event.op == received.op] == [received],
             'An extra browser request reached the proxy during the fault.')


async def _restart_with_intact_queue(target, ui, entries, received, held, seconds, sample, before, *, reply_hold):
    chrome, proxy = target.chrome, target.proxy
    keys = _keys(entries)
    with proxy.pause_replays(keys):
        await asyncio.to_thread(chrome.kill)
        window = _RecoveryWindow(monotonic(), seconds)
        _check_fault_request(proxy, received)
        reply_hold.close()
        wire_keys = {event.op for event in proxy.events if event.kind == 'received' and event.op
                     and event.index >= received.index}
        _require(held.op in wire_keys and wire_keys <= keys,
                 'The killed browser did not dispatch exactly the observed, accepted journal work.')
        await asyncio.to_thread(chrome.relaunch)
        for page in await asyncio.to_thread(chrome.targets):
            if page['kind'] == 'page' and page['attached'] and page['id'] != chrome.page:
                await asyncio.to_thread(chrome.close_tab, page['id'])
        await asyncio.to_thread(ui.open, '/odoo/offline', 'body')
        local = await _eventually(lambda: _journal(chrome), timeout=window.remaining(),
                                  reason='The persistent browser profile did not reopen its journal.')
        pending = {row['key']: row for row in local['queue'] if row['state'] == 'pending'}
        _require(wire_keys <= pending.keys() and all(row['key'] in pending and all(pending[row['key']][field] == row[field]
                     for field in ('db', 'journal', 'seq', 'uid')) for row in entries),
                 'An accepted operation was not durably pending after Chrome restarted.')
        _require(not any(event.kind == 'forwarded' and event.op in pending and event.index > held.index
                         for event in proxy.events), 'A resend reached Odoo before the durability check.')
        before_forward = (await _no_commit(target, sample, before, entries[0])
                          if held.detail == 'hold_before_forward' else {})
        await asyncio.to_thread(ui.pipeline)
        await asyncio.to_thread(ui.ready)
        if len(entries) == 2 and entries[0].get('creates') and entries[1].get('dependency') == entries[0]['key']:
            dependency = before_forward['dependency_after_restart'] = {}
            await asyncio.to_thread(_check_pending_dependency, ui, entries, dependency, check_card=False)
    window.remaining()
    return {'durable_after_restart': True, 'pending_before_replay': len(entries),
            'wire_keys_before_kill': sorted(wire_keys), 'journal_keys_before_replay': sorted(keys & pending.keys()),
            **before_forward}, window.start


async def _arm_retirement(chrome, entries):
    create, move = entries
    journal = await asyncio.to_thread(_journal, chrome)
    _require(not any(row['key'] in _keys(entries) for row in journal['trace'])
             and not any(row.get('attempted') for row in journal['queue'] if row['key'] in _keys(entries)),
             'The pending create or its dependent was attempted before its retirement boundary was armed.')
    await asyncio.to_thread(chrome.arm_storage_boundary, 'create_retirement', retirement_keys={
        'db': create['db'], 'uid': create['uid'], 'epoch': create['epoch'],
        'create': create['key'], 'dependents': [move['key']],
    })
    return journal


_RETIREMENT_ROW = ('db', 'uid', 'epoch', 'format', 'key', 'journal', 'seq', 'time', 'state', 'reason',
                   'dependency', 'creates')


def _retirement_state(before, after, state, entries):
    """Verify that killing inside create retirement rolled back the entire transaction."""
    create, move = entries
    old = {row['key']: row for row in before['queue']}
    new = {row['key']: row for row in (after or {}).get('queue', ())}

    def kept(key):
        return key in new and all(new[key].get(field) == old[key].get(field) for field in _RETIREMENT_ROW)

    attempts = [row for row in (after or {}).get('trace', ()) if row['key'] in _keys(entries)]
    _require(after and after['owner'] == before['owner'] and all(kept(key) for key in old.keys() - _keys(entries)),
             'The relaunched profile did not reopen the same owner journal.')
    _require(len(attempts) == 1 and attempts[0]['key'] == create['key'] and attempts[0]['acknowledged'] is True
             and move['key'] in new and not new[move['key']].get('attempted'),
             'The reopened journal does not show only the acknowledged create attempt.')
    _require(state == {'source': 'pending', 'dependent': 'pending', 'dependency': create['key'], 'mapping': False}
             and new.keys() == old.keys() and kept(create['key']) and new[create['key']].get('attempted') is True
             and kept(move['key']) and after['placeholders'] == before['placeholders']
             and after['counter'] == before['counter'],
             'Killing Chrome before retirement could commit did not roll back all journal writes.')
    return 'all-before'


async def _restart_in_retirement(target, ui, entries, received, window, journal, *, reply_hold):
    chrome, proxy = target.chrome, target.proxy
    create, move = entries
    keys = _keys(entries)
    boundary = await asyncio.to_thread(chrome.wait_storage_boundary, timeout=window.remaining())
    delivery = await proxy.wait_for('browser_delivery', op=create['key'], request_id=received.request_id, copy=1,
                                    timeout=window.remaining())
    rows = await asyncio.to_thread(target.observer.ledger, keys=[create['key'], move['key']])
    _require(delivery.result_class == 'result' and delivery.timestamp < boundary['observed_at']
             and [(row['key'], row['outcome']) for row in rows] == [(create['key'], 'applied')]
             and not any(event.kind == 'received' and event.op == move['key'] for event in proxy.events),
             'Chrome did not pause the create retirement after its committed reply and before the dependent.')
    ids = rows[0]['res_ids'].get('crm.lead')
    await _eventually(lambda: any(row.get('body', {}).get('kind') == 'json' for row in _wire(chrome, create['key'])),
                      timeout=window.remaining(), reason='Chrome did not capture the create reply before the kill.')
    process, profile = chrome.process, _s2_profile(chrome)
    launches, mark = len(chrome.metadata()['invocations']), len(proxy.events)
    await _finish_task(asyncio.create_task(asyncio.to_thread(chrome.kill)))
    restart = _RecoveryWindow(monotonic(), window.seconds)
    _check_fault_request(proxy, received)
    reply_hold.close()
    _require(chrome.process is None and process.returncode == -signal.SIGKILL,
             'The owned Chrome process did not exit on SIGKILL.')
    evidence = {'boundary': boundary, 'create_reply': delivery.index, 'committed_create': ids,
                'exit_status': process.returncode, 'proxy_events_at_kill': mark}
    _s2_record(target, 'retirement.json', evidence)
    async with AsyncExitStack() as fence:
        fence.enter_context(proxy.pause_replays(keys))
        await _finish_task(asyncio.create_task(asyncio.to_thread(chrome.relaunch)))
        _require(_s2_profile(chrome) == profile and len(chrome.metadata()['invocations']) == launches + 1,
                 'Chrome did not relaunch the killed profile.')
        await _s2_keep_tabs(chrome, chrome.page)
        holder = _Ui(target, ui.viewport, await asyncio.to_thread(chrome.new_tab))
        await asyncio.to_thread(holder.open, '/web/health', 'body')
        await asyncio.to_thread(chrome._page_call, 'Page.bringToFront')
        async with _hold_sender(holder):
            state = await asyncio.to_thread(_dependency_state, holder, entries)
            reopened = (await asyncio.to_thread(chrome.storage_snapshot, target=holder.tab))['indexeddb']['journal']
            evidence |= {'reopened_state': _retirement_state(journal, reopened, state, entries), 'physical': state}
            await asyncio.to_thread(ui.pipeline)
            await asyncio.to_thread(ui.ready)
            local = evidence['local'] = {}
            await asyncio.to_thread(_check_pending_dependency, ui, entries, local)
            wire = await asyncio.to_thread(lambda: [row for key in keys for row in _wire(chrome, key)])
            _require(not any(event.kind == 'received' and event.op in keys for event in proxy.events[mark:])
                     and not any(row['generation'] > boundary['generation'] for row in wire),
                     'A journal entry was dispatched before the reopened retirement state was checked.')
            restart.remaining()
            await fence.aclose()
        await asyncio.to_thread(chrome.close_tab, holder.tab)
    evidence['dispatch_before_check'] = 0
    _s2_record(target, 'retirement.json', evidence)
    return evidence, restart.start


async def _late_copy(target, held, window):
    proxy = target.proxy
    identity = {'request_id': held.request_id, 'copy': held.copy, 'op': held.op}
    proxy.release(held.op)
    released = await proxy.wait_for('released', after=held.index, timeout=window.remaining(), **identity)
    complete = await proxy.wait_for('upstream_response_complete', timeout=window.remaining(), **identity)
    terminal = await proxy.wait_for('terminal', after=released.index, timeout=window.remaining(), **identity)
    _require((complete.index < held.index if held.detail == 'hold_reply' else released.index < complete.index)
             and complete.index < terminal.index and complete.result_class in ('result', 'receipt'),
             'The late copy did not complete at the expected side of the release boundary.')
    return {'request_id': held.request_id, 'copy': held.copy, 'span_id': held.span_id, 'upstream_complete': complete.index,
            'released': released.index, 'terminal': terminal.index, 'disposition': terminal.disposition}


async def _i2_row(target, variant, entry, received, window):
    records = target.database.records
    match variant.id:
        case 'V19':
            return 'mail_activity', records['activities'][variant.fixture]
        case 'V18':
            user = records['users'][_role(records, variant)]
            _require(entry['uid'] == user, 'The note was not queued by the nominated fixture user.')
            return 'res_partner', await asyncio.to_thread(target.observer.user_partner, user)
        case 'V8' | 'V9' | 'V10':
            def captured_create():
                return next((rpc for row in _wire(target.chrome, entry['key']) if row['url']['path'] == variant.route
                             and (rpc := row['post']['value'])['id'] == received.rpc_id), None)

            rpc = await _eventually(captured_create, timeout=window.remaining(),
                                    reason='Chrome did not capture the held create request.')
            params = rpc['params']
            ids, values = params['args']
            _require(ids == [], 'The held save was not a new opportunity.')
            context = params['kwargs']['context']
            if variant.id in ('V8', 'V9'):
                stage = records['stages']['new']
                _require(values.get('stage_id', context.get('default_stage_id')) == stage
                         and params['offline']['intake'] == _key_digest('offline'),
                         'The quick create did not use offline intake in the fixture stage.')
                return 'crm_stage', stage
            team = values.get('team_id', context.get('default_team_id') or records['teams'][0])
            _require(team in records['teams'], 'The form create did not target a fixture team.')
            return 'crm_team', team
        case _:
            return 'crm_lead', records['leads'][variant.fixture]


def _business_sequence_positions(observer, tables):
    with observer._cursor() as cursor:
        cursor.execute('''
            SELECT sequencename, last_value FROM pg_catalog.pg_sequences
             WHERE schemaname = 'public' AND sequencename = ANY(%s)
             ORDER BY sequencename
        ''', ([f'{table}_id_seq' for table in tables],))
        return {row['sequencename']: row['last_value'] for row in cursor.fetchall()}


async def _before_resend(target, sample, before, cell, entries, received, ui, window, *, reply_hold, retirement_journal,
                         assertions):
    proxy, observer = target.proxy, target.observer
    entry = entries[0]
    key = entry['key']

    def wait(kind):
        return proxy.wait_for(kind, request_id=received.request_id, op=key, after=received.index, copy=1,
                              timeout=window.remaining() if window else drain_window(PLANNED_OUTAGE))

    facts = {}
    held = None
    recovered_at = None
    match cell.interruption:
        case 'I1':
            await wait('dropped')
            proxy.cut()
            try:
                with assertions.observe('G3', 'no_effect_before_recovery') as evidence:
                    await _no_commit(target, sample, before, entry, evidence=evidence)
                facts.update(evidence)
                _check_fault_request(proxy, received)
            finally:
                reply_hold.close()
                proxy.restore()
            recovered_at = proxy.events[-1].timestamp
        case 'I2':
            await wait('held')
            _require(received.route == cell.variant.route, 'The held request did not use the targeted guard route.')
            table, row_id = await _i2_row(target, cell.variant, entry, received, window)
            keys = _keys(entries)
            with proxy.pause_replays(keys), observer.lock_fixture_row(table, row_id) as lock:
                sequences_before = await asyncio.to_thread(_business_sequence_positions, observer, before['rows'])
                proxy.release(key)
                forwarded = await wait('forwarded')
                backend = await asyncio.to_thread(observer.wait_for_guarded_lock, lock, operation_key=key,
                                                  odoo_pid=target.process.pid, timeout=min(15, window.remaining()))
                _require([event for event in proxy.events if event.kind == 'forwarded' and event.op in keys]
                         == [forwarded], 'More than the held operation reached Odoo before rollback.')
                await target.stop_server(abrupt=True)
                await asyncio.to_thread(observer.wait_for_backend_exit, backend, timeout=15)
                proxy.cut()
                with assertions.observe('G3', 'no_effect_before_recovery') as evidence:
                    evidence.update(rollback_backend=backend, rollback_forwarded=forwarded.index)
                    await _no_commit(target, sample, before, entry, evidence=evidence)
                    if len(keys) > 1:
                        evidence['dependent_ledger_rows'] = len(await asyncio.to_thread(observer.ledger, keys=keys - {key}))
                        _require(not evidence['dependent_ledger_rows'], 'A dependent committed before the create was replayed.')
                facts.update(evidence)
                sequences_after = await asyncio.to_thread(_business_sequence_positions, observer, before['rows'])
                facts['business_sequence_changes'] = {
                    name: {'before': sequences_before[name], 'after': position}
                    for name, position in sequences_after.items() if position != sequences_before[name]
                }
                (target.directory / 'rollback.json').write_text(json.dumps(facts, default=str, indent=2) + '\n',
                                                               encoding='utf-8')
                _check_fault_request(proxy, received)
            reply_hold.close()
            await target.start_server()
            proxy.restore()
            recovered_at = proxy.events[-1].timestamp
        case 'I3':
            await wait('upstream_response_complete')
            await wait('dropped')
            proxy.cut()
            try:
                rows = await asyncio.to_thread(observer.ledger, keys=[key])
                committed = await asyncio.to_thread(sample)
                _require(len(rows) == 1 and rows[0]['outcome'] == 'applied' and not _typed_eq(committed, before),
                         'The dropped reply did not follow an apply.')
                _require(not any(event.op == key and (event.kind == 'browser_delivery' or
                                 (event.kind == 'forwarded' and event.request_id != received.request_id))
                                 for event in proxy.events), 'The dropped reply or a resend preceded inspection.')
                _check_fault_request(proxy, received)
            finally:
                reply_hold.close()
                proxy.restore()
            recovered_at = proxy.events[-1].timestamp
            facts['commit_before_resend'] = True
        case 'I4':
            replies = [await proxy.wait_for('upstream_response_complete', op=key, request_id=received.request_id,
                                            after=received.index, copy=copy, timeout=window.remaining())
                       for copy in (1, 2)]
            _require(all(reply.status == 200 for reply in replies), 'The server did not answer both copies.')
            facts['duplicate_replies'] = len(replies)
        case 'I5' if cell.sample == 'retirement':
            facts['retirement'], recovered_at = await _restart_in_retirement(
                target, ui, entries, received, window, retirement_journal, reply_hold=reply_hold,
            )
        case 'I5' | 'I7':
            held = await wait('held')
            if cell.sample == 'after-commit':
                complete = await wait('upstream_response_complete')
                rows = await asyncio.to_thread(observer.ledger, keys=[key])
                _require(complete.index < held.index and complete.result_class == 'result'
                         and len(rows) == 1 and rows[0]['outcome'] == 'applied',
                         'The held reply did not follow a committed apply before Chrome was killed.')
            restart, recovered_at = await _restart_with_intact_queue(
                target, ui, entries, received, held, window.seconds, sample, before, reply_hold=reply_hold,
            )
            facts.update(restart)
        case 'I6':
            held = await wait('held')
            lead = target.database.records['leads']['bare']
            route = '/web/dataset/call_kw/crm.lead/web_read'
            proxy.arm_read(route, lead)
            read = asyncio.create_task(asyncio.to_thread(ui.evaluate, f'''odoo.__WOWL_DEBUG__.root.env.services.orm
                .webRead('crm.lead', [{lead}], {{specification: {{name: {{}}}}}}).then(rows => rows.map(row => row.id))'''))
            try:
                pending_read = await proxy.wait_for('held', route=route, lead_id=lead, after=held.index)
                if cell.variant.id == 'V9':
                    proxy.arm(cell.variant.route, entries[1]['key'], 'hold_before_forward')
                proxy.release_read(route, lead)
                reply = await proxy.wait_for('browser_delivery', after=pending_read.index,
                                             request_id=pending_read.request_id, copy=pending_read.copy)
                _require(reply.status == 200 and await read == [lead], 'The recovery read did not succeed.')
                _check_fault_request(proxy, received, before=reply)
                facts['recovery_read_delivery'] = reply.index
                recovered_at = reply.timestamp
            finally:
                if not read.done():
                    reply_hold.close()
                    proxy.disarm()
                    await read
    return facts, held, recovered_at


_BASELINE_WRITE = re.compile(
    r'/web/dataset/(?:resequence|call_(?:kw|button)(?:/(?:crm\.lead|crm\.lead\.lost|mail\.activity)[/.]'
    r'(?:create|write|unlink|web_save(?:_multi)?|web_unlink|web_resequence|action_\w+))?)|/mail/message/post',
)


def _proxy_writes(proxy, after):
    return [event for event in proxy.events if event.index > after and event.kind == 'received'
            and event.method == 'POST' and (event.route.startswith('/crm/offline/call_')
                or event.route in ('/crm/offline/message_post', '/crm/offline/lost')
                or _BASELINE_WRITE.fullmatch(event.route))]


def _require_no_primary_write(proxy, after):
    if writes := _proxy_writes(proxy, after):
        raise EvidenceFailure(f'A write reached {writes[0].route} before sending was allowed.')


@contextmanager
def _pause_pending_writes(proxy, routes):
    mark = len(proxy.events)
    with proxy.pause_replays(routes):
        yield mark
        _require(all(routes.get(event.op) == event.route for event in _proxy_writes(proxy, mark)),
                 'An unexpected write reached the proxy while replay was paused.')
        _require(not any(event.kind == 'forwarded' and event.op in routes for event in proxy.events[mark:]),
                 'A paused write reached Odoo before replay was allowed.')


async def _wait_intake(chrome, proxy, previous, count, *, after, reason):
    def accepted():
        _require_no_primary_write(proxy, after)
        return _fresh_entries(chrome, previous, count)

    return await _eventually(accepted, timeout=20, reason=reason)


async def _quota_case(target, ui, variant, sample, before, assertions):
    original = await asyncio.to_thread(_journal, target.chrome)
    selected_stage = ('.o_statusbar_status [role=radio][aria-checked=true], '
                      '.o_statusbar_status button.dropdown-toggle:not([aria-label])')
    shown_stage = f'({ui._find(selected_stage)})?.innerText.trim()'
    watermark = len(target.proxy.events)
    stage = None
    if variant.id == 'V1':
        stage = await asyncio.to_thread(ui.wait, shown_stage)
        await asyncio.to_thread(ui.stage)
        await asyncio.to_thread(ui.wait, f'{_model_root(False)}?.data.stage_id?.id === {ui.records["stages"]["qualified"]}')
        submit = _SAVE
    elif variant.id == 'V8':
        await asyncio.to_thread(ui.open_quick_create, stage_id=ui.records['stages']['new'])
        await asyncio.to_thread(ui.edit, '.o_kanban_quick_create [name=name] input', _CREATED_NAME, blur=False)
        submit = '.o_kanban_quick_create button.o_kanban_add'
    else:
        await asyncio.to_thread(ui.choose, '.o-mail-Chatter-logNote')
        await asyncio.to_thread(ui.edit, '.o-mail-Composer [contenteditable=true], textarea.o-mail-Composer-input',
                                'Fixture offline note', blur=False)
        submit = '.o-mail-Composer-send'
    _require_no_primary_write(target.proxy, watermark)
    observer, sink = target.observer, target.fixtures.webhook
    _require(sink is not None, 'The quota fixture has no local webhook sink.')
    owner_id = original['owner']['uid']
    before_ledger, before_webhooks = await asyncio.to_thread(observer.ledger, user_id=owner_id), sink.count
    message = 'This change could not be saved on this device. It was not sent.'
    async with target.chrome.exhaust_quota() as quota:
        (target.directory / 'quota.json').write_text(json.dumps(quota, indent=2) + '\n', encoding='utf-8')
        if quota.get('observed') is not True:
            reason = f'Chromium did not reject a small durable IndexedDB write under the test quota: {quota}.'
            raise EvidenceUnavailable(reason)
        await asyncio.to_thread(target.chrome.watch_intake_abort, target=ui.tab)
        refusal_seen = False
        try:
            await asyncio.to_thread(ui.choose, submit)

            def response():
                if _proxy_writes(target.proxy, watermark):
                    return 'sent'
                selector = f'.o_notification_content, .o_dialog [role=alert] p, {_LIVE} span'
                if ui.evaluate(f'''[...document.querySelectorAll({json.dumps(selector)})]
                    .some(node => node.getClientRects().length && node.innerText.trim() === {json.dumps(message)})'''):
                    return 'refused'
                return None

            with suppress(EvidenceFailure):
                refusal_seen = await _eventually(response, timeout=25, reason='CRM did not show the native quota refusal.') == 'refused'
        finally:
            failures = await asyncio.to_thread(target.chrome.take_intake_aborts, target=ui.tab)
            (target.directory / 'intake-errors.json').write_text(json.dumps(failures) + '\n', encoding='utf-8')
        with assertions.observe('G3', 'refused_without_dispatch') as dispatch:
            dispatch['proxy_write_attempts'] = len(_proxy_writes(target.proxy, watermark))
            _require(not dispatch['proxy_write_attempts'], 'The failed intake sent a request.')
        _require(len(failures) == 1 and failures[0]['error'] == 'QuotaExceededError',
                 'The strict CRM intake did not abort after a native quota error.')
        if variant.id == 'V1':
            current = await asyncio.to_thread(ui.wait, shown_stage)
            dirty = await asyncio.to_thread(ui.evaluate, f'Boolean({_model_root(False)}?.dirty)')
            _require(current == stage or dirty, 'The form showed the refused stage as saved.')
        elif variant.id == 'V8':
            draft = ".o_kanban_quick_create [name=name] input"
            _require(await asyncio.to_thread(ui.evaluate, f'({ui._find(draft)})?.value') == _CREATED_NAME,
                     'The refused create did not keep the visible draft.')
            _require(not await asyncio.to_thread(ui.evaluate, f'Boolean({ui._find(_CARD, _CREATED_NAME)})'),
                     'The refused create left a card in the pipeline.')
        else:
            _require(not await asyncio.to_thread(ui.evaluate,
                         f'Boolean({ui._find(".o-mail-Message", "Fixture offline note")})'),
                     'The refused note appeared in the lead history.')
        window = _RecoveryWindow(monotonic(), 10)
        journal, settlement = await _settled_client(ui, (), _PIPELINE if variant.pipeline else _FORM, window)
    _require(all(original[field] == journal[field] for field in ('queue', 'counter', 'trace', 'placeholders')),
             'A failed durable intake changed the journal.')
    with assertions.observe('G3', 'refused_without_effects') as effects:
        effects.update(proxy_write_attempts=len(_proxy_writes(target.proxy, watermark)),
                       business_changed=not _typed_eq(await asyncio.to_thread(sample), before),
                       ledger_changed=await asyncio.to_thread(observer.ledger, user_id=owner_id) != before_ledger,
                       webhook_deliveries=sink.count - before_webhooks)
        _require(not any(effects.values()), 'The failed intake sent a request or changed committed state.')
    evidence = {'quota_rejection': quota, 'refusal': message if refusal_seen else None, 'queue_changed': False,
                'settlement': settlement, **effects}
    (target.directory / 'quota-settlement.json').write_text(json.dumps(evidence, indent=2) + '\n', encoding='utf-8')
    _require(refusal_seen, 'CRM did not show the native quota refusal.')
    return evidence


async def _wait_commit(target, entries, *, timeout):
    keys = [entry['key'] for entry in entries]

    def complete():
        rows = target.observer.ledger(keys=keys)
        return rows if len(rows) == len(keys) else None
    return await _eventually(complete, timeout=timeout, reason='Not all operations reached the committed ledger.')


def _proxy_copies(events, key):
    received = {}
    copies = {}
    for event in events:
        if event.op != key or event.request_id is None:
            continue
        if event.kind == 'received':
            received[event.request_id] = event
        elif event.kind in ('forwarded', 'terminal', 'upstream_response_complete', 'browser_delivery'):
            attempts = copies.setdefault((event.request_id, event.copy), {})
            _require(event.kind not in attempts, 'The same transport copy recorded an event twice.')
            attempts[event.kind] = event
    _require(received and {request_id for request_id, _ in copies} == received.keys(),
             'A guarded wire request has no tracked copy.')
    return received, copies


def _proxy_committed(copies, received):
    committed = Counter()
    for (request_id, _), attempts in copies.items():
        terminal = attempts.get('terminal')
        complete = attempts.get('upstream_response_complete')
        _require(terminal, 'The proxy copy has no terminal event.')
        if complete and complete.result_class:
            _require('forwarded' in attempts and attempts['forwarded'].index < complete.index < terminal.index
                     and complete.status == 200 and complete.rpc_id == received[request_id].rpc_id == terminal.rpc_id
                     and complete.result_class == terminal.result_class,
                     'The upstream reply did not correlate to its forwarded request and terminal state.')
            committed[complete.result_class] += 1
    return committed


def _proxy_delivered(copies, received):
    delivered = Counter()
    for (request_id, _), attempts in copies.items():
        terminal = attempts.get('terminal')
        complete = attempts.get('upstream_response_complete')
        delivery = attempts.get('browser_delivery')
        _require(terminal and (terminal.disposition == 'delivered') == bool(delivery),
                 'The proxy copy has no consistent terminal disposition.')
        if delivery:
            _require(complete and complete.index < delivery.index < terminal.index
                     and complete.result_class and delivery.rpc_id == complete.rpc_id
                     and delivery.span_id and delivery.span_id == received[request_id].span_id
                     and delivery.result_class == complete.result_class,
                     'A delivered reply has no matching complete JSON-RPC attempt.')
            delivered[_key_digest(delivery.span_id)['sha256'], delivery.rpc_id, delivery.result_class] += 1
    return delivered


def _browser_acknowledgements(requests, trace, key):
    finished, answered = Counter(), Counter()
    for request in requests:
        if request['state'] != 'finished' or request.get('status') != 200 or request.get('body', {}).get('kind') != 'json':
            continue
        post = request['post']['value']
        reply = request['body']['value']
        envelope = post['params']['offline']
        _require(isinstance(reply, dict) and reply.get('id') == post['id'] and ('error' in reply) != ('result' in reply),
                 'Chrome did not observe a response with the request’s JSON-RPC ID.')
        result = reply.get('result')
        receipt = result.get('offline_applied') if isinstance(result, dict) else None
        if receipt is not None:
            _require(isinstance(receipt, dict) and receipt.get('key') == _key_digest(key),
                     'Chrome observed a receipt for a different operation key.')
        response_class = 'error' if 'error' in reply else 'receipt' if receipt is not None else 'result'
        span = envelope['trace']['span_id']['sha256']
        finished[span, post['id'], response_class] += 1
        answered[envelope['trace']['trace_id']['sha256'], span] += 1
    acknowledged = Counter((hashlib.sha256(row['trace_id'].encode()).hexdigest(),
                            hashlib.sha256(row['span_id'].encode()).hexdigest())
                           for row in trace if row['key'] == key and row.get('acknowledged'))
    _require(answered == acknowledged, 'Observed Chrome replies do not match the acknowledged journal attempts.')
    return finished


def _ack_counts(assertions, rows, keys, proxy_events, requests, trace, spans, expected_duplicates):
    evidence = {key: {} for key in keys}
    for name in _ACK_CHECKS:
        with assertions.observe('G8', name, continue_on_failure=True) as observation:
            for key in keys:
                counts = observation[key] = {}
                row = rows.get(key)
                if name == 'committed_applies':
                    counts.update(ledger_applies=int(row is not None and row['outcome'] == 'applied'),
                                  guard_applies=spans[key]['committed_applies'])
                    _require(counts['ledger_applies'] == counts['guard_applies'] == 1,
                             'The ledger and guard do not establish exactly one committed apply.')
                elif name == 'duplicate_answers':
                    counts.update(ledger_duplicate_answers=(row['duplicate_count'] or 0) if row else None,
                                  guard_duplicate_answers=spans[key]['committed_duplicates'])
                    received, copies = _proxy_copies(proxy_events, key)
                    upstream = _proxy_committed(copies, received)
                    counts.update(proxy_normal_answers=upstream['result'], proxy_duplicate_answers=upstream['receipt'])
                    if key in expected_duplicates:
                        counts['expected_duplicate_answers'] = expected_duplicates[key]
                    _require(upstream['result'] <= 1, 'The proxy received more than one ordinary success for the key.')
                    _require(counts['ledger_duplicate_answers'] == counts['guard_duplicate_answers'] == upstream['receipt'],
                             'The ledger, guard log and proxy disagree on independently counted duplicate answers.')
                    if key in expected_duplicates:
                        _require(upstream['receipt'] == expected_duplicates[key],
                                 'The interruption did not produce the required duplicate answer.')
                else:
                    counts['journal_acknowledgements'] = sum(bool(item.get('acknowledged')) for item in trace if item['key'] == key)
                    received, copies = _proxy_copies(proxy_events, key)
                    delivered = _proxy_delivered(copies, received)
                    counts['proxy_deliveries'] = delivered.total()
                    browser = _browser_acknowledgements(requests[key], trace, key)
                    counts['browser_replies'] = browser.total()
                    _require(delivered and delivered == browser, 'Independent Chrome and proxy counts disagree on delivered RPC replies.')
                evidence[key].update(counts)
    return evidence


async def _wire_settlement(target, keys, window, assertions, *, expected_duplicates=None):
    while True:
        committed, (journal, requests) = await asyncio.gather(
            asyncio.to_thread(target.observer.ledger, keys=keys),
            asyncio.to_thread(lambda: (_journal(target.chrome), {key: _wire(target.chrome, key) for key in keys})),
        )
        spans = {key: await target.guard_spans(key) for key in keys}
        evidence = _ack_counts(assertions, {row['key']: row for row in committed}, keys,
                               tuple(target.proxy.events), requests, journal['trace'], spans, expected_duplicates or {})
        failures = [assertions.observed['G8', name]['reason'] for name in _ACK_CHECKS
                    if assertions.observed['G8', name]['verdict'] != PASS]
        if not failures:
            return evidence
        if window.start + window.seconds - monotonic() <= .05:
            raise EvidenceFailure('; '.join(failures))
        await asyncio.sleep(.05)


def _settlement(ui, screen):
    state = ui.evaluate(f'''(async () => {{
        const crm = window.odoo?.__WOWL_DEBUG__?.root?.env?.crmOffline;
        const screen = [...document.querySelectorAll({json.dumps(screen)})].some(node => node.getClientRects().length);
        if (!crm?.ownerActive || !crm.isCrmAction() || !screen) return null;
        const status = crm.getStatus();
        const review = [...document.querySelectorAll('.o_crm_offline_status_actions button')]
            .some(node => node.getClientRects().length && node.innerText.trim() === 'Review');
        const badges = [...document.querySelectorAll('.o_crm_offline_card_status, .o_crm_offline_note_status')]
            .map(node => node.innerText.trim());
        const live = [...document.querySelectorAll({json.dumps(_LIVE)})].map(node => node.innerText.trim());
        const rows = crm.getEntries();
        const overlays = await crm.getOverlays();
        return {{screen, review, badges, live, degraded: crm.isDegraded(),
            queue: rows.map(row => row.key), overlays: overlays.map(row => row.key),
            pending: status.pending, rejected: status.rejected, sending: Boolean(status.sending),
            paused: Boolean(status.paused), guard: Boolean(status.guardUnavailable),
            reviewEntries: document.querySelectorAll('.o_crm_offline_review_entry').length}};
    }})()''')
    if (state and not any(state[key] for key in ('degraded', 'queue', 'overlays', 'pending', 'rejected',
                                                 'sending', 'paused', 'guard', 'reviewEntries'))
            and not state['badges'] and not any(re.search(r'waiting to send|sending [0-9]|could not be sent', line, re.I)
                                               for line in state['live'])):
        return state
    return None


async def _settled_client(ui, entries, screen, window):
    def settled():
        storage = ui.chrome.storage_snapshot()['indexeddb']
        journal = storage['journal']
        owner = journal and journal['owner']
        if (owner and owner['state'] == 'active' and not journal['queue']
                and all((owner['db'], owner['uid']) == (row['db'], row['uid']) for row in entries)
                and 'crm_offline' in storage['inventory'] and (state := _settlement(ui, screen))):
            return journal, state | {'crm_store_records': len(storage['crm'])}
        return None

    journal, state = await _eventually(settled, timeout=window.remaining(),
                                       reason='The rendered CRM, journal, overlays, status or review did not settle.')
    if state['review']:
        await asyncio.to_thread(ui.click, '.o_crm_offline_status_actions button', 'Review')
        await asyncio.to_thread(ui.wait, 'Boolean(document.querySelector(".o_crm_offline_review"))', window.remaining())
        _require(not await asyncio.to_thread(ui.evaluate, 'document.querySelectorAll(".o_crm_offline_review_entry").length'),
                 'The final review panel still lists a change.')
        await asyncio.to_thread(ui.click, '.o_crm_offline_review button, .modal-footer button', 'Close')
    window.remaining()
    return journal, state


async def _wait_primary_saved_screen(ui, variant, facts):
    if variant.pipeline:
        stages = ui.records['stages']
        required = (stages['new'], stages['qualified']) if variant.id == 'V6' else ()
        try:
            await asyncio.to_thread(_wait_saved_kanban, ui, stages=required)
        except TimeoutError as error:
            message = 'The current Pipeline was not saved before the cut.'
            raise EvidenceFailure(message) from error
        return

    await _wait_saved_lead(ui, variant.fixture)
    lead = ui.records['leads'][variant.fixture]
    if variant.kind == 'message_post':
        facts['pre_cut_note_history'] = await asyncio.to_thread(_wait_primary_note, ui, lead)
    elif variant.model == 'mail.activity':
        activity = ui.records['activities'][variant.fixture]
        saved = f'''(async () => {{
            const history = await store.getHistory({lead});
            const controls = crm.state.historyControls;
            return controls?.leadId === {lead} && controls.activityIds.includes({activity}) &&
                history?.activities?.value.some(activity => activity.id === {activity});
        }})()'''
        await _eventually(lambda: _crm_store(ui, saved), timeout=25,
                          reason='Chatter did not save the fixture activity before the cut.')


def _primary_equivalence(controls, assertions, after):
    with assertions.observe('G4', 'pinned_online_equivalence', continue_on_failure=True) as evidence:
        evidence.update(control_verdict=controls['verdict'], sampled_tables=sorted(after['rows']))
        if 'control_sequence_starts' in controls:
            evidence['control_sequence_starts'] = controls['control_sequence_starts']
        first, second, _expected_effects = _control_samples(controls)
        evidence['aa_mask_paths'] = assert_online_equivalence(first, second, after)
    return evidence


def _primary_effect_counts(controls, evidence, entries, ledger):
    _first, _second, expected_effects = _control_samples(controls)
    evidence['online_effects_by_action'] = expected_effects
    effects = evidence['effects_by_action']
    _require(effects.keys() == expected_effects.keys(), 'The applied operation is missing an online effect count.')
    by_key = {row['key']: row for row in ledger}
    if not _keys(entries) <= by_key.keys():
        reason = 'No ledger outcome is available for one or more effects.'
        raise EvidenceNotRun(reason)
    for (action, counts), entry in zip(effects.items(), entries, strict=True):
        _check_effects(action, counts, expected_effects[action], outcome=by_key[entry['key']]['outcome'])


async def _primary_branch(target, cell, controls, assertions, deferred):
    variant = cell.variant
    ui = _Ui(target, cell.viewport)
    chrome, proxy, observer = target.chrome, target.proxy, target.observer
    await asyncio.to_thread(ui.login, _role(ui.records, variant))
    if cell.interruption in ('I5', 'I7'):
        await asyncio.to_thread(chrome.relaunch)
        await asyncio.to_thread(chrome._page_call, 'Page.bringToFront', target=ui.tab)
    await asyncio.to_thread(_prepare, ui, variant)
    if not cell.viewport.touch:
        proxy.cut()
        await asyncio.to_thread(ui.go_degraded)
        proxy.restore()
    await asyncio.to_thread(_ready_for_primary, ui)
    offline = (cell.interruption == 'I0' or variant.offline_only or not cell.viewport.touch
               or (cell.interruption == 'I2' and variant.id == 'V8'))
    facts = {}
    if offline:
        if variant.id in ('V3', 'V4'):
            await asyncio.to_thread(ui.visible, _CARD, ui.records['selectors'][variant.fixture])
        if variant.id == 'V4':
            salesperson = ui.records['users'][ui.records['action_owners']['salesperson']]
            saved = f"(await store.getPrimedList('salespeople'))?.some(person => person.id === {salesperson})"
            await _eventually(lambda: _crm_store(ui, saved), timeout=25,
                              reason='The fixture salesperson was not saved before the cut.')
        if variant.id == 'V16':
            lead = ui.records['leads'][variant.fixture]
            await asyncio.to_thread(ui.wait, f'''(() => {{
                const record = {_model_root(False)};
                return record?.resId === {lead} && record.model.crmRecordFacts().canWrite;
            }})()''')
        if variant.id in ('V8', 'V9'):
            await asyncio.to_thread(_prime_pending_create, ui)
        if variant.id == 'V5':
            facts['saved_tag_choice'] = await asyncio.to_thread(_warm_tag_choice, ui, variant.fixture)
        await _wait_primary_saved_screen(ui, variant, facts)
    desktop_note = variant.id == 'V18' and not cell.viewport.touch
    high = await asyncio.to_thread(observer.lead_high_watermark)
    filestore = None if cell.interruption == 'I8' else target.database.filestore

    def sample():
        return _snap(observer, ui.records, variant, high, filestore=filestore)
    before = await asyncio.to_thread(sample)
    if cell.interruption == 'I8':
        return await _quota_case(target, ui, variant, sample, before, assertions)
    webhook = target.fixtures.webhook
    if webhook is None:
        message = 'The fixture has no local webhook sink.'
        raise EvidenceUnavailable(message)
    webhook_before = webhook.count
    previous = _keys((await asyncio.to_thread(_journal, chrome))['queue'])
    count = 2 if variant.id == 'V9' else 1
    fault = _FAULTS.get(cell.interruption)
    if cell.interruption == 'I5':
        fault = {'after-commit': 'hold_reply', 'retirement': 'pass'}.get(cell.sample, 'hold_before_forward')
    if variant.id == 'V9' and cell.interruption == 'I0':
        fault = 'hold_before_forward'
    disconnected_at = retirement_journal = None
    timeout = drain_window(PLANNED_OUTAGE)
    if cell.interruption == 'I7':
        delay = _durability_schedule(variant)[int(cell.sample) - 1]
        facts.update(kill_seed=SEED, kill_cycle=int(cell.sample), dispatch_delay_seconds=delay)
    reply_hold = ExitStack()
    try:
        async with _hold_sender(ui):
            if offline:
                proxy.cut()
                disconnected_at = monotonic()
                await asyncio.to_thread(ui.go_degraded)
            if desktop_note:
                control = ui._find('.o-mail-Chatter-logNote[data-available-offline=note]:not(:disabled)')
                facts['degraded_note_control'] = await _eventually(
                    lambda: ui.evaluate(f'Boolean({control})'), timeout=25,
                    reason='Log note did not become available on the degraded desktop.',
                )
            mark = len(proxy.events)
            stage_args = await asyncio.to_thread(_ordinary_action, ui, variant, offline=offline)
            if variant.id == 'V6':
                facts['visible_drop_stage'] = stage_args
            entries = await _wait_intake(chrome, proxy, previous, count, after=mark,
                                         reason='The action did not commit its local intake.')
            _require(len(entries) == count and all(entry['state'] == 'pending' for entry in entries),
                     'The action did not leave the expected pending entries.')
            entry = entries[0]
            _require(not any(_wire(chrome, row['key']) for row in entries), 'An action bypassed the held sender.')
            receipt_key = entry['key']
            if variant.id == 'V4':
                user_id = ui.records['users'][ui.records['action_owners']['salesperson']]
                args = await asyncio.to_thread(_journal_args, ui, receipt_key)
                _require(args == [[ui.records['leads'][variant.fixture]], {'user_id': user_id}],
                         'The card assignment journaled a different salesperson or lead.')
                facts['journaled_salesperson'] = user_id
            if variant.id == 'V5':
                seed, _, priority = ui.records['tags']
                args = await asyncio.to_thread(_journal_args, ui, receipt_key)
                _require(args == [[ui.records['leads'][variant.fixture]], {'tag_ids': [[3, seed], [4, priority]]}],
                         'The journal did not unlink the seed tag and link the saved Priority tag on the intended lead.')
                facts['journaled_tag_commands'] = args[1]['tag_ids']
            if variant.id == 'V9':
                with assertions.observe('G9', 'pending_placeholder') as evidence:
                    await asyncio.to_thread(_check_pending_dependency, ui, entries, evidence)
                facts['dependency_before_send'] = evidence
            if cell.sample == 'retirement':
                retirement_journal = await _arm_retirement(chrome, entries)
            if offline:
                facts['before_restore'] = await _no_commit(target, sample, before, entry)
            proxy.arm(variant.route, receipt_key, fault)
            if disconnected_at is not None:
                await asyncio.sleep(max(0, PLANNED_OUTAGE - (monotonic() - disconnected_at)))
            if cell.interruption == 'I7':
                await asyncio.sleep(delay)
            restored_at = monotonic()
            if offline:
                _require(not any(event.kind == 'received' and event.op in _keys(entries) for event in proxy.events),
                         'A queued write reached the proxy before restore.')
                proxy.restore()
                restored_at = proxy.events[-1].timestamp
            if cell.interruption != 'I0':
                if offline:
                    await asyncio.to_thread(ui.wait, '''(() => {
                        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
                        return !crm.offline.isOffline() && crm.offline.getKeyedReadiness('crm')?.ready;
                    })()''', _RecoveryWindow(restored_at, timeout).remaining())
                    _require_no_primary_write(proxy, mark)
                reply_hold.enter_context(proxy.pause_unkeyed_post_replies())
        window = None if cell.interruption == 'I6' else _RecoveryWindow(restored_at, timeout)
        if cell.interruption in ('I0', 'I4'):
            with assertions.observe('G1', 'automatic_dispatch') as evidence:
                evidence.update(key=receipt_key, drain_window_seconds=timeout)
                received = await proxy.wait_for('received', op=receipt_key, timeout=window.remaining())
                evidence.update(proxy_event=received.index, elapsed_seconds=received.timestamp - window.start)
        else:
            received = await proxy.wait_for('received', op=receipt_key, timeout=window.remaining() if window else timeout)
        if variant.id == 'V9' and window is not None:
            proxy.arm(variant.route, entries[1]['key'], 'hold_before_forward')
            if cell.interruption == 'I0':
                await proxy.wait_for('held', request_id=received.request_id, copy=1, timeout=window.remaining())
                proxy.release(receipt_key)
        observed, held, recovered_at = await _before_resend(target, sample, before, cell, entries, received, ui, window,
                                                            reply_hold=reply_hold, retirement_journal=retirement_journal,
                                                            assertions=assertions)
        facts.update(observed)
        if recovered_at is not None:
            window = _RecoveryWindow(recovered_at, timeout)
        intermediate = None
        if variant.id == 'V9':
            with assertions.observe('G9', 'atomic_rewrite') as evidence:
                intermediate = await _observe_dependency(target, ui, entries, received, window, sample, evidence)
            facts['dependency_after_rewrite'] = evidence
        final_states = await _primary_progress(assertions, chrome, entries, window)
        keys = [entry['key'] for entry in entries]
        ledger = await asyncio.to_thread(observer.ledger, keys=keys)
        _primary_ledger(assertions, entries, ledger, final_states)
        if cell.interruption == 'I2':
            replay = await proxy.wait_for('forwarded', op=receipt_key, route=variant.route,
                                          after=facts['rollback_forwarded'], timeout=window.remaining())
            _require(replay.request_id != received.request_id and replay.timestamp >= recovered_at,
                     'The guarded request did not replay after Odoo recovered.')
            facts['rollback_replay'] = replay.index
        if held is not None:
            resend = await proxy.wait_for('forwarded', op=receipt_key, after=held.index, timeout=window.remaining())
            _require(resend.request_id != held.request_id, 'The restarted or stalled sender did not resend the same key.')
            if cell.interruption == 'I6':
                requests = [event.request_id for event in proxy.events if event.kind == 'received' and event.op == receipt_key]
                _require(requests == [received.request_id, resend.request_id], 'The recovery read did not trigger exactly one resend.')
            facts['late_copy'] = await _late_copy(target, held, window)
            if cell.interruption in ('I5', 'I7'):
                _require(facts['late_copy']['disposition'] != 'delivered', 'The killed browser received a late reply.')
        reply_hold.close()
        after = await asyncio.to_thread(sample)
        if variant.id == 'V9':
            _primary_dependency_target(assertions, entries, ledger, after, ui.records['stages']['qualified'])

        async def sample_effects():
            if variant.id == 'V3' and ui.records['webhook_rule']:
                await _priority_webhook(target, webhook_before, timeout=window.remaining())
            webhook_after = webhook.count
            return {'effects_by_action': _split_effects(variant, before, after, webhook_before, webhook_after, intermediate),
                    'webhook_deliveries': webhook_after - webhook_before}

        if cell.interruption == 'I2':
            comparison, effect_evidence = {}, {}
            deferred.update(after=after, entries=entries, ledger=ledger, changes=facts['business_sequence_changes'])
            try:
                deferred['effects'] = await sample_effects()
            except (EvidenceFailure, EvidenceNotRun, TimeoutError):
                with assertions.observe('G3', 'business_effects', continue_on_failure=True):
                    raise
        else:
            comparison = _primary_equivalence(controls, assertions, after)
            with assertions.observe('G3', 'business_effects', continue_on_failure=True) as effect_evidence:
                effect_evidence.update(await sample_effects())
                _primary_effect_counts(controls, effect_evidence, entries, ledger)
        expected_duplicates = {receipt_key: 1} if cell.interruption == 'I4' or cell.sample == 'retirement' else None
        acks = await _wire_settlement(target, keys, window, assertions, expected_duplicates=expected_duplicates)
        screen = (_PIPELINE if variant.pipeline or cell.interruption in ('I5', 'I7') or variant.id in ('V10', 'V11')
                  else _FORM)
        fresh_journal, settlement = await _settled_client(ui, entries, screen, window)
        if held is not None and cell.interruption in ('I5', 'I7'):
            old = [trace for trace in fresh_journal['trace'] if trace['key'] == receipt_key and trace['span_id'] == held.span_id]
            _require(len(old) == 1 and old[0]['outcome'] == 'interrupted' and not old[0]['acknowledged'],
                     'The dead browser’s attempt settled instead of remaining interrupted.')
        if variant.id == 'V6':
            lead_id = ui.records['leads'][variant.fixture]
            committed_stage = next(row['stage_id'] for row in after['rows']['crm_lead'] if row['id'] == lead_id)
            _require(committed_stage == ui.records['stages']['qualified'], 'The committed move did not reach Offline Gate Qualified.')
            facts['committed_drop_stage'] = committed_stage
        _check_committed_values(variant, ui.records, before, after)
        if cell.interruption == 'I2':
            _require(ledger[0]['applied_on_resend'], 'The ledger did not attribute the apply to a resend.')
            if variant.id in _I2_CREATE_VARIANTS:
                facts['replayed_lead_id'] = _check_i2_create(before, after, ledger[0])
            _check_i2_chatter(variant, ui.records, before, after, facts['rollback_backend'], ledger[0])
        attempts = _wire(chrome, receipt_key)
        if variant.id in ('V1', 'V7'):
            writes = _proxy_writes(proxy, mark)
            _require(writes and all(event.op == receipt_key and event.route == variant.route for event in writes),
                     'The stage save sent an ordinary or unrelated write.')
            if variant.id == 'V1':
                ids, generated = stage_args
                stage_args = [ids, {'stage_id': generated['stage_id']}]
                facts['guarded_stage_args'] = stage_args
            else:
                facts['guarded_positional_save'] = {
                    'route': variant.route, 'moves': _positional_moves(ui.records),
                }
        _check_save_wire(variant, ui.records, attempts, after, stage_args=stage_args, guarded=True)
        if cell.interruption == 'I4':
            _check_fault_request(proxy, received)
            spans = await target.guard_spans(receipt_key)
            _proof(spans, ('applied_and_duplicate', 'serialization_retry'))
        elapsed = window.seconds - window.remaining()
        result = {'elapsed_seconds': elapsed, 'drain_window_seconds': window.seconds,
                  'ordered_keys': [row['key'] for row in ledger], 'acknowledgements': acks, 'settlement': settlement,
                  'committed_duplicates': sum(item['guard_duplicate_answers'] for item in acks.values()),
                  **facts, **comparison, **effect_evidence}
        if cell.interruption != 'I2':
            _record_reconnection(target.directory, result)
        return result
    finally:
        reply_hold.close()
        proxy.disarm()
        proxy.restore()


def _record_reconnection(directory, evidence):
    (directory / 'reconnection.json').write_text(json.dumps(evidence, default=str, indent=2) + '\n', encoding='utf-8')


async def _primary_cell(open_target, cell, assertions, *, controls=None):
    shared = {} if controls is None else controls
    variant = cell.variant
    deferred = {}

    async def shared_control():
        if variant.id not in shared:
            shared[variant.id] = await _primary_control(open_target, variant)
        return shared[variant.id]

    async def compare_i2():
        if not deferred:
            return {}
        changes = deferred['changes']
        control = (await _primary_control(open_target, variant, sequence_changes=changes, label=cell.id)
                   if changes else await shared_control())
        comparison = _primary_equivalence(control, assertions, deferred['after'])
        if 'effects' not in deferred:
            return comparison
        with assertions.observe('G3', 'business_effects', continue_on_failure=True) as evidence:
            evidence.update(deferred['effects'])
            _primary_effect_counts(control, evidence, deferred['entries'], deferred['ledger'])
        return comparison | evidence

    control = None if cell.interruption in ('I2', 'I8') else await shared_control()
    try:
        async with open_target(cell.id, arm='branch', viewport=cell.viewport) as target:
            result = await _primary_branch(target, cell, control, assertions, deferred)
    except Exception:
        await compare_i2()
        raise
    if cell.interruption == 'I2':
        result.update(await compare_i2())
        _record_reconnection(target.directory, result)
    return result


def _check_i2_create(before, after, ledger_row):
    lead = _created_opportunity(after, before)
    _require(lead is not None and ledger_row['res_ids'].get('crm.lead') == [lead['id']],
             'The replay receipt did not identify the committed opportunity.')
    _require(all(row['res_id'] == lead['id'] for table in ('mail_message', 'mail_followers')
                 for row in after['rows'][table]),
             'The replayed messages and followers do not belong to the created opportunity.')
    return lead['id']


def _single_new_message(before, after):
    old_messages = {row['id'] for row in before['rows']['mail_message']}
    messages = [row for row in after['rows']['mail_message'] if row['id'] not in old_messages]
    _require(len(messages) == 1, 'The action did not post exactly one message.')
    return messages[0]


def _check_i2_chatter(variant, records, before, after, backend, ledger_row):
    if variant.id not in ('V18', 'V19'):
        return
    message = _single_new_message(before, after)
    _require(ledger_row['res_ids'].get('mail.message') == [message['id']],
             'The replay receipt did not identify the committed message.')
    if variant.id == 'V18':
        _require(message['author_id'] == backend['row_id'] and message['res_id'] == records['leads'][variant.fixture],
                 'The replayed note does not link the locked author partner and the fixture opportunity.')
    else:
        activity_id = backend['row_id']
        initial = next(row for row in before['rows']['mail_activity'] if row['id'] == activity_id)
        final = next((row for row in after['rows']['mail_activity'] if row['id'] == activity_id), None)
        _require(initial['active'] is True and final and final['active'] is False and final['date_done']
                 and final['feedback'] == _ACTIVITY_FEEDBACK and message['res_id'] == initial['res_id']
                 and message['mail_activity_type_id'] == initial['activity_type_id']
                 and _ACTIVITY_FEEDBACK in (message['body'] or ''),
                 'The replay did not archive the fixture activity and post its feedback.')


def _split_effects(variant, before, after, webhook_before, webhook_after, intermediate):
    if intermediate is None:
        return {variant.id: _effects(before, after, webhook_after - webhook_before)}
    created, webhook_created = intermediate
    return {'V9-create': _effects(before, created, webhook_created - webhook_before),
            'V9-move': _effects(created, after, webhook_after - webhook_created)}


async def _priority_webhook(target, offset, *, timeout):
    deliveries = await _eventually(lambda: target.fixtures.webhook.deliveries(offset), timeout=timeout,
                                   reason='The committed priority change did not deliver a webhook.')
    _require(deliveries == (target.database.records['leads']['priority'],),
             'The committed priority change did not deliver exactly one webhook for its lead.')


async def _pinned_sample(target, variant, *, batch=False, prepare_sequences=None):
    ui = _Ui(target, DESKTOP)
    role = ui.records['action_owners']['delete'] if batch else _role(ui.records, variant)
    await asyncio.to_thread(ui.login, role)
    await asyncio.to_thread(_prepare, ui, variant, batch=batch)
    if prepare_sequences is not None:
        await asyncio.to_thread(prepare_sequences, target.observer)
    high = await asyncio.to_thread(target.observer.lead_high_watermark)
    filestore = None if batch else target.database.filestore

    def sample():
        return _snap(target.observer, ui.records, variant, high, filestore=filestore)
    before = await asyncio.to_thread(sample)
    webhook = target.fixtures.webhook.count
    start = len(target.chrome.network_records())
    intermediate = None
    create_id = None
    stage_args = None
    if variant.id == 'V9':
        stages = ui.records['stages']
        await asyncio.to_thread(ui.quick_create, stage_id=stages['new'])
        await asyncio.to_thread(ui.visible, _CARD, _CREATED_NAME)
        created_snapshot = await asyncio.to_thread(sample)
        created = _created_opportunity(created_snapshot, before)
        _require(created and created['stage_id'] == stages['new'] and stages['new'] != stages['qualified'],
                 'The pinned create did not commit in the New stage before the move.')
        create_id = created['id']
        intermediate = created_snapshot, target.fixtures.webhook.count
        move_start = len(await asyncio.to_thread(target.chrome.network_records))
        await asyncio.to_thread(ui.drag, [_CREATED_NAME])

        def move_reply():
            route = '/web/dataset/call_kw/crm.lead/web_save'
            args = [[create_id], {'stage_id': stages['qualified']}]
            for row in target.chrome.network_records(target_type='page', since=move_start):
                if row['url']['path'] != route or row.get('status') != 200:
                    continue
                post, body = row.get('post', {}), row.get('body', {})
                if post.get('kind') == body.get('kind') == 'json':
                    rpc, reply = post['value'], body['value']
                    if rpc['params']['args'] == args and reply['id'] == rpc['id'] and 'result' in reply:
                        return {'route': route, 'rpc_id': rpc['id'], 'status': row['status']}
            return None

        delivered = await _eventually(move_reply, timeout=25, reason='The pinned stage move did not deliver a reply.')
        (target.directory / 'v9-control.json').write_text(json.dumps({
            'lead': create_id, 'from_stage': stages['new'], 'to_stage': stages['qualified'], 'move_reply': delivered,
        }, indent=2) + '\n', encoding='utf-8')
    else:
        stage_args = await asyncio.to_thread(_ordinary_action, ui, variant, offline=False)

    def committed():
        current = sample()
        if _typed_eq(current, before):
            return None
        if create_id is not None and not any(row['id'] == create_id and row['stage_id'] == ui.records['stages']['qualified']
                                              for row in current['rows']['crm_lead']):
            return None
        if variant.id == 'V7' and not all(any(row['id'] == lead and row['stage_id'] == stage
                                               for row in current['rows']['crm_lead'])
                                          for lead, stage in _positional_moves(ui.records)):
            return None
        if variant.id in ('V16', 'V17') and not any(
            row['id'] == ui.records['leads'][variant.fixture] and row['won_status'] == 'lost'
            and row['lost_reason_id'] == ui.records['lost_reasons'][0] for row in current['rows']['crm_lead']
        ):
            return None
        return current

    after = await _eventually(committed, timeout=25, reason='The pinned control did not commit the ordinary action.')
    if variant.id == 'V7':
        reply = await asyncio.to_thread(ui.wait, 'window.__crmGatePositionalSave')
        _require(reply.get('ids') == [lead for lead, _ in _positional_moves(ui.records)],
                 'The pinned positional save did not return the requested records in order.')
    _check_committed_values(variant, ui.records, before, after)
    _check_save_wire(variant, ui.records, target.chrome.network_records(since=start), after,
                     stage_args=stage_args, guarded=False)
    if variant.id == 'V3' and ui.records['webhook_rule']:
        await _priority_webhook(target, webhook, timeout=20)
    return after, _split_effects(variant, before, after, webhook, target.fixtures.webhook.count, intermediate)


async def _pinned_shared_drag(target):
    ui = _Ui(target, DESKTOP)
    records = ui.records
    await asyncio.to_thread(ui.login, records['action_owners']['default'])
    await asyncio.to_thread(ui.pipeline)
    ids = {records['leads'][key] for key in ('move', 'multi_move')}
    stage = records['stages']['qualified']
    route = '/web/dataset/call_kw/crm.lead/web_save'
    start = len(target.chrome.network_records())
    await asyncio.to_thread(ui.drag, [records['selectors'][key] for key in ('move', 'multi_move')])

    def committed():
        rows = target.observer.business_snapshot(ids)['rows']['crm_lead']
        return len(rows) == len(ids) and all(row['stage_id'] == stage for row in rows)

    await _eventually(committed, timeout=25, reason='The ordinary multi-card drag did not move both cards.')
    attempts = target.chrome.network_records(since=start)
    args = [row['post']['value']['params']['args'] for row in attempts if row['url']['path'] == route
            and row.get('post', {}).get('kind') == 'json']
    _require(len(args) == 1 and set(args[0][0]) == ids and args[0][1] == {'stage_id': stage}
             and not any(row['url']['path'] == route + '_multi' for row in attempts),
             'An ordinary common-stage drag did not use its one shared-value save.')
    return {'route': route, 'args': args[0]}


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
    }


async def _observed_case(probes, name, required, **parameters):
    probe = probes.get(name)
    if probe is None:
        message = f'No live fixture was available for {name}.'
        raise EvidenceNotRun(message)
    raw = await probe(**parameters)
    return {'observations': _proof(raw, required)}


def _set_rollback_sequences(observer, changes, positions, arm):
    with observer._cursor(readonly=False) as cursor:
        for name, change in changes.items():
            after, before = change['after'], change['before']
            sequence = sql.Identifier('public', name)
            state = sql.SQL('SELECT last_value, is_called FROM {}').format(sequence)
            try:
                cursor.execute(state)
                current = cursor.fetchone()
                _require(after is not None and (before is None or before < after) and current['last_value'] <= after,
                         f'Rollback sequence {name} would move backwards on {arm}: {current["last_value"]} to {after}.')
                cursor.execute('SELECT pg_catalog.setval(%s::pg_catalog.regclass, %s, true)', (sequence.as_string(cursor), after))
                cursor.execute(state)
                positions[name] = dict(cursor.fetchone())
            except DatabaseError as error:
                raise EvidenceFailure(f'Could not set rollback sequence {name} on {arm}.') from error
            _require(positions[name] == {'last_value': after, 'is_called': True},
                     f'Rollback sequence {name} on {arm} did not start at {after}.')


async def _online_controls(open_target, variant, *, batch=False, label=None,
                           sequence_changes=None, sequence_starts=None):
    samples = []
    if label is None:
        label = f'I9-{variant.id}' if batch else variant.id

    def prepare_sequences(observer):
        positions = sequence_starts[arm] = {}
        _set_rollback_sequences(observer, sequence_changes, positions, arm)
        if arm == 'pin-b':
            _require(positions == sequence_starts['pin-a'], 'The pinned controls disagree on starting business sequences.')

    for arm in ('pin-a', 'pin-b'):
        async with open_target(f'{label}-{arm}', arm=arm, viewport=DESKTOP) as target:
            samples.append(await _pinned_sample(target, variant, batch=batch,
                                                prepare_sequences=prepare_sequences if sequence_changes else None))
    (a, first_effects), (b, second_effects) = samples
    _require(first_effects == second_effects, 'The pinned controls disagree on business effect counts.')
    return a, b, first_effects


def _primary_result(result, assertions):
    reason = result.get('reason') or 'The cell did not reach this assertion.'
    checks = assertions.results(reason)
    supplemental = {f'{gate}/{name}': observation for (gate, name), observation in assertions.observed.items()
                    if gate not in assertions.required}
    if result['verdict'] == PASS:
        observed = {f'{gate}/{name}': check for gate, group in checks.items() for name, check in group['checks'].items()}
        incomplete = [f'{name}: {check["reason"]}' for name, check in (observed | supplemental).items() if check['verdict'] != PASS]
        if incomplete:
            result = result | {'verdict': FAIL, 'reason': '; '.join(incomplete)}
    return result | {'assertions': checks} | ({'supplemental_assertions': supplemental} if supplemental else {})


async def _run_primary_diagnostic(open_target, execute, evidence, *, origin, assertions=None):
    targets = []

    @asynccontextmanager
    async def open_diagnostic(label, *, arm, viewport):
        async with open_target(f'{label}-diagnostic', arm=arm, viewport=viewport) as target:
            targets.append((arm, target.directory))
            yield target

    result = _result(NOT_RUN, 'The diagnostic did not finish.')
    try:
        result = await _collect(lambda: execute(open_diagnostic), primary=True)
    finally:
        evidence.update(_primary_result(result, assertions) if assertions is not None else result,
                        input_origin=origin, qualifies=False, targets=[{
                            'arm': arm, 'directory': str(directory),
                            'artifacts': [str(directory / name) for name in (
                                'target.json', 'network.json', 'transport.json', 'reconnection.json',
                            ) if (directory / name).is_file()],
                        } for arm, directory in targets])


async def run_primary(open_target, *, isolated_target, enrichment_target, checkpoint_b, checkpoint_c, probes=None, progress=None):
    """Run reconnect cases and pinned controls in separate targets from the same fixture seed.

    :param open_target: Mixed fixture factory with SMS and automation.
    :param isolated_target: CRM and its required dependencies only.
    :param enrichment_target: SMS-free profile with enrichment and livechat.
    :param checkpoint_b: Verdict or result for the committed protected-write checkpoint.
    :param checkpoint_c: Verdict or result for scoped install and boot.
    :param probes: Named live fixtures for edge outcomes, queue review and batch intake.
    """
    probes = probes or {}
    checks, exclusions, controls = {}, {}, {}
    diagnostic_controls = {}
    shared_drag = None
    unmet = {label: _verdict(verdict) for label, verdict in (('B', checkpoint_b), ('C', checkpoint_c))
             if _verdict(verdict) != PASS}
    prerequisites = not unmet
    reason = 'Required checkpoints did not pass: ' + ', '.join(f'{label} ({verdict})' for label, verdict in unmet.items()) + '.'

    async def shared_drag_control(open_diagnostic):
        async with open_diagnostic('V7-pinned-shared-drag', arm='pin-a', viewport=DESKTOP) as target:
            return await _pinned_shared_drag(target)

    for cell in COVERAGE:
        if cell.exclusion:
            exclusions[cell.id] = cell.exclusion
            continue
        assertions = _PrimaryAssertions(cell)
        mixed = cell.variant is None
        positional = not mixed and cell.variant.id == 'V7'
        result = None

        try:
            if not prerequisites:
                result = _result(NOT_RUN, reason)
            elif positional or mixed:
                gap = f'I9 requires the V7 gesture. {_V7_GESTURE_UNAVAILABLE}' if mixed else _V7_GESTURE_UNAVAILABLE
                diagnostics = {}
                result = _result(FAIL, gap, diagnostics=diagnostics,
                                 multi_destination_drag=_result(NOT_RUN, _V7_GESTURE_UNAVAILABLE,
                                                                input_origin='required_user_drag'))
                diagnostic_assertions = _PrimaryAssertions(cell)
                if mixed:
                    await _run_primary_diagnostic(
                        open_target, partial(_i9_positional_diagnostic, probes=probes, assertions=diagnostic_assertions),
                        diagnostics.setdefault('mixed_with_positional_transport', {}),
                        origin='mixed_actions_with_direct_orm_web_save_multi_for_v7', assertions=diagnostic_assertions,
                    )
                else:
                    if shared_drag is None:
                        shared_drag = diagnostics['shared_stage_drag'] = {}
                        await _run_primary_diagnostic(isolated_target, shared_drag_control, shared_drag,
                                                      origin='pinned_user_drag_to_one_stage')
                    diagnostics['shared_stage_drag'] = shared_drag
                    probe_cell = replace(cell, variant=replace(cell.variant, positional_diagnostic=True))
                    await _run_primary_diagnostic(
                        open_target,
                        partial(_primary_cell, cell=probe_cell, assertions=diagnostic_assertions, controls=diagnostic_controls),
                        diagnostics.setdefault('positional_transport', {}),
                        origin='direct_orm_web_save_multi', assertions=diagnostic_assertions,
                    )
            else:
                result = await _collect(partial(_primary_cell, open_target, cell, assertions, controls=controls), primary=True)
        except asyncio.CancelledError:
            if progress is not None:
                interrupted = result if result is not None else _result(FAIL, 'Interrupted before this case finished.')
                progress('matrix', cell.id, _primary_result(interrupted, assertions))
            raise
        checks[cell.id] = _primary_result(result, assertions)
        if progress is not None:
            progress('matrix', cell.id, checks[cell.id])

    gates = {}
    for name in INVARIANTS:
        if not prerequisites:
            gates[name] = _result(NOT_RUN, reason)
        elif name == 'G5':
            gates[name] = await _g5(open_target, isolated_target, enrichment_target, probes)
        elif name in ('G6', 'G7'):
            factory = enrichment_target if name == 'G6' else open_target
            gates[name] = await _collect(lambda: _observed_case(probes, name, _g_requirements()[name],
                                                                open_target=factory), primary=True)
        else:
            gates[name] = _aggregate({key: cell['assertions'][name] for key, cell in checks.items()
                                      if name in cell['assertions']})
        if progress is not None:
            progress('invariants', name, gates[name])
    return _aggregate({**checks, **gates}) | {
        'matrix': checks, 'matrix_counts': _aggregate(checks)['counts'], 'invariants': gates,
        'inapplicable': exclusions,
        'parameters': {'seed': SEED, 'flap_seconds': FLAP_SECONDS, 'outage_seconds': PLANNED_OUTAGE,
                       'drain_window_seconds': drain_window(PLANNED_OUTAGE), 'durability_cycles': DURABILITY_CYCLES,
                       'durability_schedule_seconds': {variant.id: _durability_schedule(variant)
                                                       for variant in VARIANTS if variant.id in ('V1', 'V8', 'V18')}},
    }


_SCOPE = '/scoped_app/crm'
_INSTALL_PAGE = '/scoped_app?app_id=crm&path=scoped_app%2Fcrm'
_WORKER_PATH = '/crm/offline/service-worker.js'
_OFFLINE_PAGE = 'You are offline'
_BOOT_PAGE = "The CRM can't open offline on this device yet. Open it once while connected."


def _controlled(ui, scope):
    expected_script = _WORKER_PATH if scope == _SCOPE else '/web/service-worker.js'
    return ui.evaluate(f'''(async () => {{
        const worker = navigator.serviceWorker.controller;
        const registration = await navigator.serviceWorker.getRegistration(location.pathname);
        return worker && new URL(worker.scriptURL).pathname === {json.dumps(expected_script)} &&
            new URL(registration?.scope).pathname === {json.dumps(scope)};
    }})()''')


async def _warm_worker(ui, path, scope, *, refresh_pipeline=False):
    if path is not None:
        await asyncio.to_thread(ui.open, path, _PIPELINE)
    await asyncio.to_thread(ui.wait, f'''(async () => Boolean(
        (await navigator.serviceWorker.getRegistrations()).some(reg =>
            new URL(reg.scope).pathname === {json.dumps(scope)} && reg.active)))()''')
    await asyncio.to_thread(ui.chrome.reload, target=ui.tab)
    await asyncio.to_thread(ui.chrome.wait_for, f'''Boolean(document.querySelector({json.dumps(_PIPELINE)}) &&
        window.odoo?.__WOWL_DEBUG__?.root?.env?.services.action.currentController)''', target=ui.tab)
    await _eventually(lambda: _controlled(ui, scope), timeout=25, reason='The expected worker did not control the page.')
    alias = 'crm' if scope == _SCOPE or path == '/odoo/crm' else path.rsplit('/', 1)[-1].removeprefix('action-')
    action_loaded = await asyncio.to_thread(ui.evaluate, f'''(async () => {{
        const action = odoo.__WOWL_DEBUG__.root.env.services.action;
        const data = await action.loadAction({json.dumps(alias)});
        return data.res_model === 'crm.lead';
    }})()''')
    _require(action_loaded, f'The warm action {alias!r} did not load CRM leads.')
    if refresh_pipeline:
        await asyncio.to_thread(_refresh_crm_pipeline, ui)
    return await _persisted_pipeline_boot(ui, scope, alias)


async def _persisted_pipeline_boot(ui, scope, alias):
    missing = 'boot inputs not observed'

    def evidence():
        nonlocal missing
        boot = ui.chrome.boot_inputs(scope, target=ui.tab, diagnostics=True)
        if not boot.get('generation'):
            missing = boot.get('missing', 'published worker generation')
            return None
        persisted = ui.evaluate(f'''(async () => {{
            const crm = odoo.__WOWL_DEBUG__?.root?.env?.crmOffline;
            const store = await crm?.getStore();
            const pipeline = await store?.getPipeline();
            const owner = crm?.owner;
            const modules = odoo.loader.modules;
            const {{session}} = modules.get('@web/session');
            const {{getOfflineJournal, getReadKey}} = modules.get('@web/core/offline/offline_scope');
            const scope = {json.dumps(scope)};
            if (owner?.epoch !== {json.dumps(boot['epoch'])}) return {{missing: 'matching CRM owner epoch'}};
            if (pipeline?.path !== '/odoo/crm' || !pipeline.actionId) return {{missing: 'saved CRM pipeline'}};
            const journal = await getOfflineJournal();
            const published = await journal?.getBootReadiness(scope, owner.epoch);
            if (published?.generation !== {json.dumps(boot['generation'])} || published.registryHash !== session.registry_hash) {{
                return {{missing: 'matching published worker generation'}};
            }}
            const key = await getReadKey();
            if (!key) return {{missing: 'offline read key'}};
            if (!(await store.getReadiness({{...published, scope}}))) return {{missing: 'saved CRM readiness record'}};
            if (!(await indexedDB.databases()).some(db => db.name === 'rpc')) return {{missing: 'RPC disk cache'}};
            const {{makeContext}} = modules.get('@web/core/context');
            const {{user}} = modules.get('@web/core/user');
            const {{getRPCDiskReference, RPCCache}} = modules.get('@web/core/network/rpc_cache');
            const {{ConnectionLostError}} = modules.get('@web/core/network/rpc');
            const cache = RPCCache.forOfflineBoot('rpc', session.registry_hash, key);
            let savedAt;
            const alias = {json.dumps(alias)};
            const context = makeContext([user.context, {{}}]);
            delete context.params;
            const {{table, key: actionKey}} = getRPCDiskReference('/web/action/load', {{action_id: alias, context}});
            const actionInput = {{missing: `readable saved CRM action ${{alias}}`}};
            try {{
                const action = await cache.readDiskOnly(table, actionKey, {{
                    type: 'disk', onSource: (entry) => {{ savedAt = entry.savedAt; }},
                }});
                if (action?.id !== pipeline.actionId || action.res_model !== 'crm.lead' ||
                    action.type !== 'ir.actions.act_window' || !Number.isFinite(savedAt)) return actionInput;
                if ((await journal.getBootReadiness(scope, owner.epoch))?.generation !== published.generation) {{
                    return {{missing: 'stable published worker generation'}};
                }}
                return {{action_alias: alias, action_id: action.id, action_saved_at: savedAt,
                    view: pipeline.viewType, team: pipeline.teamId, pipeline_saved_at: pipeline.savedAt}};
            }} catch (error) {{
                if (error instanceof ConnectionLostError) return actionInput;
                throw error;
            }}
        }})()''')
        if 'missing' in persisted:
            missing = persisted['missing']
            return None
        return boot | persisted

    try:
        return await _eventually(evidence, timeout=40, reason='CRM offline boot inputs were not ready.')
    except EvidenceFailure as error:
        raise EvidenceFailure(f'CRM offline boot for {scope}: missing {missing}.') from error


async def _pwa_step(root, action):
    evidence = await asyncio.to_thread(root.chrome.pwa, action, target=root.tab)
    if not evidence['supported']:
        message = (f'Chrome does not expose the DevTools PWA {action} command. '
                   'Set --chrome-installed to a build with PWA.install and PWA.launch support, such as Chrome 159.')
        raise EvidenceUnavailable(message)
    _require(evidence['observed'], f'Chrome could not {action} the scoped CRM app ({evidence.get("error_code")}).')
    return evidence['result']


async def _launch_scoped(target, root):
    tab = (await _pwa_step(root, 'launch'))['pageTargetId']
    ui = _Ui(target, MOBILE, tab)
    try:
        await asyncio.to_thread(ui.wait, f'location.pathname === {json.dumps(_SCOPE)} && matchMedia("(display-mode: standalone)").matches')
    except TimeoutError as error:
        message = 'The installed CRM did not open as standalone at its start URL.'
        raise EvidenceFailure(message) from error
    return ui


async def _open_scoped(target, root):
    await asyncio.to_thread(root.chrome.navigate, _INSTALL_PAGE, target=root.tab)
    await asyncio.to_thread(root.wait, '''location.pathname === '/scoped_app' &&
        Boolean(document.querySelector('link[rel=manifest][href*="scoped_app_manifest"]'))''')
    data = await _pwa_step(root, 'manifest')
    expected = {'path': _SCOPE, 'query': []}
    _require('id' not in data and all(data.get(key) == expected for key in ('scope', 'start_url')),
             'The public install page did not link the CRM-scoped manifest.')
    await asyncio.to_thread(root.evaluate, f'fetch({json.dumps(_WORKER_PATH)}).then(reply => reply.status)')
    headers = await asyncio.to_thread(root.chrome.network_records)
    _require(any(row['url'].get('path') == _WORKER_PATH and row.get('status') == 200
                 and row['headers'].get('service-worker-allowed') == _SCOPE for row in headers),
             'The CRM worker response did not advertise its scoped path.')
    await _pwa_step(root, 'install')
    return await _launch_scoped(target, root)


async def _assert_boot_fallback(ui):
    await asyncio.to_thread(ui.visible, 'h1', _BOOT_PAGE)
    await asyncio.to_thread(ui.visible, 'button[data-available-offline]', 'Try again')


async def _fallback(ui, path, *, menu=False, redirect=False):
    await asyncio.to_thread(ui.chrome.navigate, path, target=ui.tab)
    if menu:
        await _assert_boot_fallback(ui)
    elif redirect:
        await asyncio.to_thread(ui.visible, _PIPELINE)
        await asyncio.to_thread(ui.visible, _LIVE, "That page isn't saved on this device.")
    else:
        await asyncio.to_thread(ui.visible, 'body', _OFFLINE_PAGE)
        _require(not await asyncio.to_thread(ui.evaluate, f'Boolean({ui._find(_PIPELINE)})'),
                 'The offline page displayed owned data for the wrong scope.')


async def _check_boot_generation(ui, expected):
    actual = await asyncio.to_thread(ui.evaluate, '''({epoch: document.documentElement.dataset.odooOfflineEpoch,
        generation: document.documentElement.dataset.odooOfflineGeneration})''')
    _require(actual == {name: expected[name] for name in ('epoch', 'generation')},
             'The offline document did not use the saved owner and boot generation.')
    return actual


async def _checkpoint_target(target):
    root = _Ui(target, MOBILE)
    await asyncio.to_thread(root.login, root.records['action_owners']['default'])
    app = await _open_scoped(target, root)
    scoped_inputs = await _warm_worker(app, None, _SCOPE, refresh_pipeline=True)
    warm_page = app.tab
    await asyncio.to_thread(target.chrome.close_tab, warm_page)
    try:
        target.proxy.cut()
        app = await _launch_scoped(target, root)
        _require(app.tab != warm_page, 'The offline launch reused the online app page.')
        await asyncio.to_thread(app.visible, _PIPELINE)
        _require(await asyncio.to_thread(_controlled, app, _SCOPE),
                 'The scoped worker did not control the offline launch.')
        await asyncio.to_thread(app.visible, _LIVE, 'Saved')
        cold_boot = await _check_boot_generation(app, scoped_inputs)
        await asyncio.to_thread(target.chrome.reload, target=app.tab)
        await asyncio.to_thread(target.chrome.wait_for, f'Boolean({app._find(_PIPELINE)})', target=app.tab)
        _require(await asyncio.to_thread(_controlled, app, _SCOPE),
                 'The scoped worker did not retain control after reload.')
        reloaded_boot = await _check_boot_generation(app, scoped_inputs)
        await _fallback(app, _SCOPE + '?db=offline_gate_other_database')
        await asyncio.to_thread(target.chrome.close_tab, app.tab)
        removed = await asyncio.to_thread(target.chrome.remove_boot_input, 'menus', scope=_SCOPE, target=root.tab)
        _require(removed['observed'] and removed['removed'] == 1, 'The owned menu entry was not removed.')
        app = await _launch_scoped(target, root)
        await _assert_boot_fallback(app)
        await _check_boot_generation(app, scoped_inputs)
    finally:
        target.proxy.restore()
    await asyncio.to_thread(target.chrome._page_call, 'Page.bringToFront', target=root.tab)
    root_inputs = await _warm_worker(root, root.records['pipeline'], '/odoo')
    _require(root_inputs['scope'] == '/odoo' and root_inputs['cache'] == 'odoo-sw-cache',
             'The root worker did not retain its scope and cache name.')
    _require(root_inputs['epoch'] == scoped_inputs['epoch'], 'The scoped and root workers did not bind the same owner.')
    return {'root': root_inputs, 'crm': scoped_inputs, 'cold_boot': cold_boot, 'reloaded_boot': reloaded_boot,
            'wrong_database': True, 'missing_menus': True, 'browser': target.chrome.metadata()}


async def run_checkpoint_c(open_target):
    """Check real worker scope, app control and launch fallbacks on an owned browser."""
    async def run():
        async with open_target('checkpoint-c', arm='branch', viewport=MOBILE) as target:
            return await _checkpoint_target(target)
    return await _collect(run)


def _pipeline_state(ui):
    return ui.wait('''(() => {
        const cardsIn = column => column.querySelectorAll('.o_kanban_record:not(.o_kanban_ghost)');
        const columns = [...document.querySelectorAll('.o_kanban_group')];
        const board = document.querySelector('.o_opportunity_kanban .o_kanban_renderer.o_kanban_grouped');
        let degraded, salespeople;
        if (board) {
            const nodes = [odoo.__WOWL_DEBUG__.root.__owl__];
            let renderer;
            for (const node of nodes) {
                const component = node.component;
                if (component?.crmCardMountLimit && component.rootRef() === board) {
                    renderer = component;
                    break;
                }
                nodes.push(...Object.values(node.children));
            }
            if (!renderer) return false;
            const limit = renderer.crmCardMountLimit() ?? Infinity;
            const rendered = new Map(columns.filter(column => column.parentElement === board)
                .map(column => [column.dataset.id, column]));
            const groups = renderer.props.list.groups;
            if (rendered.size !== groups.length || groups.some(group => {
                const count = group.isFolded ? 0 : group.list.records.length;
                const column = rendered.get(String(group.id));
                return count > limit || !column || cardsIn(column).length !== count;
            })) return false;
            degraded = renderer.env.crmKanbanController?.crmDegraded;
            if (!degraded) {
                salespeople = new Map(renderer.props.list.records.map(record => [String(record.id), record.data.user_id]));
            }
        }
        const presentation = `.o_field_many2one_avatar[name=user_id] > div > ${degraded ? 'bdi' : '.o-mail-Avatar'}`;
        const cardState = card => {
            const node = card.querySelector(presentation);
            if (!node) return {text: card.innerText, salesperson: null};
            let salesperson = node.checkVisibility({visibilityProperty: true}) ? node.innerText.trim() : '';
            const image = degraded ? null : node.querySelector('img');
            if (!salesperson && image?.checkVisibility({visibilityProperty: true})) {
                salesperson = [image.getAttribute('aria-label'), image.alt, image.title, image.dataset.tooltip,
                    node.getAttribute('aria-label'), node.title, node.dataset.tooltip]
                    .map(label => label?.trim()).find(Boolean) ?? '';
                const user = salespeople?.get(card.dataset.id);
                if (!salesperson && user && image.getAttribute('src')?.split('?')[0] ===
                        `/web/image/res.users/${user.id}/avatar_128`) {
                    salesperson = user.display_name?.trim() ?? '';
                }
            }
            const style = node.getAttribute('style');
            node.setAttribute('style', 'display: none !important');
            try {
                return {text: card.innerText, salesperson};
            } finally {
                if (style === null) node.removeAttribute('style');
                else node.setAttribute('style', style);
            }
        };
        return {
            url: location.pathname + location.search,
            teams: [...document.querySelectorAll('.o_cp_team_switcher')].map(node => node.innerText),
            facets: [...document.querySelectorAll('.o_searchview_facet')].map(node => node.innerText),
            groups: columns.map(node => ({
                title: node.querySelector('.o_column_title')?.innerText,
                cards: [...cardsIn(node)].map(cardState),
            })),
            list: [...document.querySelectorAll('.o_data_row, .o_pager_value, .o_pager_limit')].map(node => node.innerText),
        };
    })()''')


_F1_FALLBACKS = ('menus', 'readiness', 'bundle', 'other-db', 'unsaved-url')
_F1_TEAM = 'Offline Gate Sales Team'
_SAVED_FORMS = ('history', 'partial_history', 'activity')
_LIST = '.o_list_view .o_data_row'
_F1_PIPELINE = f'{_PIPELINE}, {_LIST}'


def _crm_store(ui, expression):
    return ui.evaluate(f'''(async () => {{
        const crm = odoo.__WOWL_DEBUG__?.root?.env?.crmOffline;
        const store = await crm?.getStore();
        return store ? ({expression}) : null;
    }})()''')


def _switch_view(ui, view):
    ui.evaluate(f'odoo.__WOWL_DEBUG__.root.env.services.action.switchView({json.dumps(view)})')


def _refresh_crm_pipeline(ui):
    ui.wait('odoo.__WOWL_DEBUG__.root.env.crmOffline.canCapture()')
    _switch_view(ui, 'list')
    ui.visible('.o_list_view .o_list_renderer')
    _switch_view(ui, 'kanban')
    ui.visible(_PIPELINE)


_CRM_SEARCH = '.o_control_panel :is(input.o_searchview_input,.o_offline_search_bar input[role=searchbox])'


def _expose_search(ui):
    if ui.viewport.touch and not ui.evaluate(f'Boolean({ui._find(_CRM_SEARCH)})'):
        ui.click('.o_control_panel button:has(> i.oi-fw[data-icon=search])')
    ui.wait(f'Boolean({ui._find(_CRM_SEARCH)})', timeout=10)


def _show_all_pipeline(ui):
    _expose_search(ui)
    mine = '.o_searchview_facet:has(.o_facet_value[title="My Opportunities"]) .o_facet_remove'
    if ui.evaluate(f'Boolean({ui._find(mine)})'):
        ui.choose(mine)
        ui.wait(f'!Boolean({ui._find(mine)})')
    if ui.viewport.touch:
        ui.choose('.o_control_panel button.active:has(> i.oi-fw[data-icon=search])')


def _f1_render(ui, *, readonly=False):
    state = _pipeline_state(ui)
    actual = ui.wait('''(() => {
        const app = odoo.__WOWL_DEBUG__.root;
        const controller = app.env.services.action.currentController;
        const view = controller.props.type;
        const nodes = [app.__owl__];
        let search;
        for (const node of nodes) {
            nodes.push(...Object.values(node.children));
            const component = node.component;
            if (component?.model?.root?.resModel === 'crm.lead' && component.env.config.viewType === view) {
                search = component.env.searchModel;
                break;
            }
        }
        const config = controller.getLocalState().modelState?.config;
        if (!search || !config) return false;
        const {groupBy, orderBy, offset, limit, groups} = config;
        return {view, team: search.switcherTeam()?.id ?? false,
            groupBy: JSON.parse(JSON.stringify(groupBy ?? [])), orderBy: JSON.parse(JSON.stringify(orderBy ?? [])), offset, limit,
            columns: Object.fromEntries(Object.entries(groups ?? {}).map(([key, group]) => [key, {
                offset: group.list.offset, limit: group.list.limit, folded: group.isFolded,
            }])),
            facets: search.facets.map(({type, title, values}) => ({type, title, values})),
            list: [...document.querySelectorAll('.o_list_view .o_data_row')].map(row =>
                [...row.querySelectorAll(':scope > .o_data_cell')]
                    .filter(cell => cell.getClientRects().length)
                    .map(cell => [cell.getAttribute('name'), cell.innerText])),
        };
    })()''')
    if readonly and actual['view'] == 'list':
        _require(not ui.evaluate('Boolean(document.querySelector(".o_list_view .o_list_record_selector"))'),
                 'The degraded list rendered record selectors.')
    return {'groups': state['groups']} | actual


def _f1_snapshot(ui, view, team, predicate):
    state = ui.wait(f'''(async () => {{
        const crm = odoo.__WOWL_DEBUG__?.root?.env?.crmOffline;
        const store = await crm?.getStore();
        const state = await store?.getPipeline({{path: '/odoo/crm', viewType: {json.dumps(view)}, teamId: {team}}});
        if (!state?.search.facets.some(facet => facet.values.includes('Offline Gate')) || !({predicate})) return false;
        const {{teamId, viewType, groupBy, orderBy, extent, leadIds, savedAt}} = state;
        return {{teamId, viewType, groupBy, orderBy, extent, leadIds, savedAt}};
    }})()''')
    return {'persisted': state, 'screen': _f1_render(ui)}


def _f1_online_extents(ui):
    team = ui.records['teams'][0]
    ui.click('.o_cp_team_switcher')
    ui.click('.crm_team_switcher_dropdown .dropdown-item', _F1_TEAM)
    ui.visible('.o_cp_team_switcher', _F1_TEAM)
    _expose_search(ui)
    ui.edit(_CRM_SEARCH, 'Offline Gate', blur=False)
    ui.click('.o_searchview_autocomplete .o-dropdown-item a:has(b.fst-italic)', 'Opportunity')
    ui.visible('.o_searchview_facet', 'Offline Gate')
    ui.visible(_CARD)
    initial = _f1_snapshot(ui, 'kanban', team, "state.groupBy[0]?.startsWith('stage_id')")
    ui.click('.o_kanban_load_more button', 'Load more')
    before = initial['persisted']['extent']['columns']
    loaded = _f1_snapshot(ui, 'kanban', team, f'''state.extent.columns.some((column, index) =>
        column.loadedCount > {json.dumps([column['loadedCount'] for column in before])}[index])''')
    _switch_view(ui, 'list')
    ui.visible(_LIST)
    ui.click('.o_list_view th[data-name=name]')
    _f1_snapshot(ui, 'list', team, 'state.orderBy[0]?.name === "name"')
    ui.click('.o_control_panel .o_pager_next:not(:disabled)')
    paged = _f1_snapshot(ui, 'list', team, 'state.extent.offset > 0 && state.orderBy[0]?.name === "name"')
    timestamp = paged['persisted']['savedAt']
    ui.wait(f'''(async () => {{
        const store = await odoo.__WOWL_DEBUG__.root.env.crmOffline.getStore();
        const latest = await store?.getPipeline();
        return latest?.viewType === 'list' && latest.teamId === {team} && latest.savedAt === {timestamp};
    }})()''')
    return {'kanban': loaded, 'list': paged}


async def _f1_launch(target, viewport, start, scoped, *, view=None):
    ui = _Ui(target, viewport)
    if scoped:
        ui = await _launch_scoped(target, ui)
    if not scoped or view:
        path = start + (f'?view_type={view}' if view else '')
        await asyncio.to_thread(ui.chrome.navigate, path, target=ui.tab)
    return ui


async def _f1_fallback(target, viewport, start, boot, kind, last_screen):
    source = target.chrome
    folder = target.directory / f'fallback-{kind}'
    folder.mkdir(mode=0o700)
    profile = folder / 'profile'
    await asyncio.to_thread(shutil.copytree, source.profile, profile, symlinks=True,
                            ignore=shutil.ignore_patterns('Singleton*', 'DevToolsActivePort', 'tmp'))
    clone = type(source)(source.origin, folder, profile=profile, chrome=source.chrome, viewport=viewport)
    ui = _Ui(target, viewport)
    ui.chrome = clone
    removed = None
    try:
        if kind in ('menus', 'readiness', 'bundle'):
            await asyncio.to_thread(clone.start)
            await asyncio.to_thread(ui.open, '/web/health', 'body', 'pass')
            options = {'scope': boot['scope']}
            if kind == 'bundle':
                assets = [path for path in boot['assets'] if path.startswith('/web/assets/') and path.endswith('.js')]
                _require(assets, 'The warm worker never stored a script bundle.')
                options.update(asset=assets[0], generation=boot['generation'])
            removed = await asyncio.to_thread(clone.remove_boot_input, kind, **options)
            _require(removed['observed'] and removed['removed'] >= 1, f'The profile copy did not contain {kind}.')
            await asyncio.to_thread(clone.close)
        path = start + {'other-db': '?db=offline_gate_other_database', 'unsaved-url': '?view_type=graph'}.get(kind, '')
        target.proxy.cut()
        await asyncio.to_thread(clone.start)
        if boot['scope'] == _SCOPE:
            ui.tab = (await _pwa_step(ui, 'launch'))['pageTargetId']
        if kind == 'unsaved-url':
            await asyncio.to_thread(ui.open, path, _F1_PIPELINE)
            observed = await asyncio.to_thread(_f1_render, ui, readonly=True)
            (folder / 'redirected-pipeline.json').write_text(json.dumps(observed, indent=2))
            _require(observed['view'] == 'list' and await asyncio.to_thread(
                ui.evaluate, 'new URLSearchParams(location.search).get("view_type")') == 'list',
                'The unsaved URL did not redirect to the most recently saved view.')
            await asyncio.to_thread(ui.visible, _LIVE, "That page isn't saved on this device.")
            _require(observed == last_screen, 'The unsaved URL did not restore the last pipeline state.')
        else:
            await _fallback(ui, path, menu=kind in ('menus', 'readiness'))
        await asyncio.to_thread(clone.screenshot, 'screen.png', target=ui.tab)
        return {'screen': str(folder / 'screen.png'), 'removed': removed, 'path': path}
    except Exception:
        if clone.process is not None:
            with suppress(DevToolsError, OSError, TimeoutError):
                await asyncio.to_thread(clone.screenshot, 'failed.png', target=ui.tab)
        raise
    finally:
        target.proxy.restore()
        try:
            await asyncio.to_thread(clone.close)
        finally:
            if clone.process is None:
                await asyncio.to_thread(shutil.rmtree, profile)


async def _f1_cold(target, scoped):
    viewport, start, scope = (MOBILE, _SCOPE, _SCOPE) if scoped else (DESKTOP, '/odoo/crm', '/odoo')
    chrome, proxy = target.chrome, target.proxy
    ui = _Ui(target, viewport)
    records = ui.records
    await _fixture_shell(target, 'f1-extent', f'''
lead = env['crm.lead'].browse({records['leads']['stage']})
seed = lead.copy_data()[0]
env['crm.lead'].with_context(tracking_disable=True).create([
    dict(seed, name='Offline Gate Extent %03d' % i, team_id={records['teams'][0]},
         stage_id={records['stages']['new']}) for i in range(170)
])
env.cr.commit()
''')
    await asyncio.to_thread(ui.login, records['action_owners']['default'], redirect='/odoo/crm')
    app = await _open_scoped(target, ui) if scoped else ui
    await _warm_worker(app, None if scoped else start, scope, refresh_pipeline=True)
    saved = {}
    for key in _SAVED_FORMS:
        lead_id = records['leads'][key]
        await asyncio.to_thread(_switch_lead, app, key)
        await asyncio.to_thread(app.visible, '.o-mail-Message-body', 'Fixture')
        await asyncio.to_thread(app.visible, '.o-mail-Activity', f'Offline Gate Call {key}')
        facts = await _eventually(lambda: _captured_history_page(app, lead_id), timeout=25,
                                  reason=f'No saved details, first history page and activities for {key}.')
        screen = await _saved_history_view(app, facts['first_page_count'], f'The warm lead {key}')
        saved[key] = {'screen': screen, 'ages': facts}
    await asyncio.to_thread(app.open, start, _PIPELINE)
    try:
        expected = await asyncio.to_thread(_f1_online_extents, app)
    except Exception:
        with suppress(DevToolsError, OSError, TimeoutError):
            await asyncio.to_thread(chrome.screenshot, 'warm-pipeline-failed.png', target=app.tab)
        raise
    boot = await _persisted_pipeline_boot(app, scope, 'crm')
    last = expected['list']['persisted']
    _require((boot['view'], boot['team'], boot['pipeline_saved_at']) == (last['viewType'], last['teamId'], last['savedAt']),
             'The final warm profile does not hold the paged list and its CRM action.')
    await asyncio.to_thread(app.wait, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.canCapture()')
    for key, lead in saved.items():
        refreshed = await asyncio.to_thread(_captured_history_page, app, records['leads'][key])
        _require(refreshed, f'The final warm profile is missing saved details, first history page or activities for {key}.')
        ages = {part: refreshed[part] for part in ('details', 'history', 'activities')}
        _require(lead['ages'] | ages == refreshed, f'The final warm profile changed the captured history or activities for {key}.')
        lead['ages'].update(ages)
    (target.directory / 'warm-profile.json').write_text(json.dumps({'boot': boot, 'views': expected, 'leads': saved}, indent=2))
    await asyncio.to_thread(chrome.close)
    fallbacks = {}
    for kind in _F1_FALLBACKS:
        fallbacks[kind] = await _collect(lambda kind=kind: _f1_fallback(
            target, viewport, start, boot, kind, expected['list']['screen']))
        (target.directory / f'fallback-{kind}.json').write_text(json.dumps(fallbacks[kind], indent=2))

    async def cold_case(name, check, *, explicit_view=None):
        _require(chrome.process is None, 'Chrome was still running at the start of a cold launch.')
        await asyncio.to_thread(chrome.start)
        try:
            fresh = await _f1_launch(target, viewport, start, scoped, view=explicit_view)
            try:
                await _eventually(lambda: _controlled(fresh, scope), timeout=25,
                                  reason='The cold launch did not reach the expected worker.')
                await asyncio.to_thread(fresh.wait, 'odoo.__WOWL_DEBUG__?.root?.env?.crmOffline?.ownerActive')
                await _check_boot_generation(fresh, boot)
                bookmark = await asyncio.to_thread(_crm_store, fresh, '''(async () => {
                    const pipeline = await store.getPipeline();
                    return pipeline && {view: pipeline.viewType, team: pipeline.teamId, extent: pipeline.extent};
                })()''')
                (target.directory / f'cold-{name}-bookmark.json').write_text(json.dumps(bookmark, indent=2))
                return await check(fresh)
            finally:
                with suppress(DevToolsError, OSError, TimeoutError):
                    await asyncio.to_thread(chrome.screenshot, f'cold-{name}.png', target=fresh.tab)
        finally:
            await asyncio.to_thread(chrome.close)

    async def cold_view(ui, view):
        await asyncio.to_thread(ui.visible, _F1_PIPELINE)
        restored = await asyncio.to_thread(_f1_render, ui, readonly=True)
        (target.directory / f'cold-{view}-screen.json').write_text(json.dumps(restored, indent=2))
        _require(restored['view'] == view, f'The cold pipeline rendered {restored["view"]} instead of {view}.')

        async def check_age():
            stamp = await asyncio.to_thread(ui.wait, '''(() => {
                const savedAt = odoo.__WOWL_DEBUG__.root.env.crmOffline.state.ages.view;
                return Number.isFinite(savedAt) && savedAt > 0 && savedAt <= Date.now() && savedAt;
            })()''')
            caption = await asyncio.to_thread(_saved_caption, ui, stamp)
            await asyncio.to_thread(ui.visible, _LIVE, caption)
            return {'caption': caption, 'saved_at': stamp}

        age = await _collect(check_age)
        (target.directory / f'cold-{view}-age.json').write_text(json.dumps(age, indent=2))
        _require(restored == expected[view]['screen'], f'The cold {view} changed the team, facets, group, order or extent.')
        _require(_verdict(age) == PASS, f'The cold {view} did not display its saved age; see cold-{view}-age.json.')
        if view == 'kanban':
            remaining = {column['count'] - column['loadedCount']
                         for column in expected[view]['persisted']['extent']['columns']
                         if not column['folded'] and column['count'] > column['loadedCount']}
            _require(remaining, 'The warm kanban has no unloaded column extent to verify.')
            for count in sorted(remaining):
                await asyncio.to_thread(ui.visible, '.o_crm_kanban_unsaved_count', f'{count} more not saved on this device.')
        return {'screen': restored, 'saved_age': age}

    async def cold_lead(ui, key):
        await asyncio.to_thread(ui.open, f'{start}/{records["leads"][key]}', _FORM)
        expected_lead = saved[key]
        actual = None
        try:
            await asyncio.to_thread(_f3_ages, ui, expected_lead['ages'])
            actual = await _saved_history_view(ui, expected_lead['ages']['first_page_count'], f'The cold lead {key}')
        finally:
            screen = actual if actual is not None else await asyncio.to_thread(ui.evaluate, _history_expression(ui))
            ages = {part: await asyncio.to_thread(ui.text, selector) for part, selector in (
                ('details', _LIVE), ('history', '.o_crm_offline_history_age'),
                ('activities', '.o_crm_offline_activity_age'),
            )}
            (target.directory / f'cold-lead-{key}-screen.json').write_text(json.dumps({
                'screen': screen, 'ages': ages,
            }, indent=2))
        _require(actual == expected_lead['screen'], f'Cold relaunch did not restore the saved lead and history of {key}.')
        return {'lead': key, 'ages': {part: expected_lead['ages'][part] for part in ('details', 'history', 'activities')}}

    restored = {}
    proxy.cut()
    try:
        for view, explicit in (('list', None), ('kanban', 'kanban')):
            restored[view] = await _collect(lambda view=view, explicit=explicit: cold_case(
                view, lambda ui: cold_view(ui, view), explicit_view=explicit))
        for key in saved:
            restored[key] = await _collect(lambda key=key: cold_case(f'lead-{key}', lambda ui: cold_lead(ui, key)))
    finally:
        proxy.restore()
    (target.directory / 'cold-profile.json').write_text(json.dumps(restored, indent=2))
    _require(all(_verdict(case) == PASS for case in (*fallbacks.values(), *restored.values())),
             'A cold-profile check failed; see the cold-profile and fallback JSON.')
    return {'viewports': chrome.metadata()['viewports'], 'scope': scope, 'boot': boot, 'cold_views': restored,
            'saved_leads': list(saved), 'fallbacks': fallbacks}


_READ_ROUTE = '/web/dataset/call_kw/crm.lead/web_read'
_FORM_WON = 'button[name=action_set_won_rainbowman]'
_FORM_CONVERT = 'button[name=action_convert_to_opportunity]'
_CRM_UNAVAILABLE = 'Not available offline.'
_NEEDS_CONNECTION = 'Needs a connection.'
_SEARCH_CONNECTION = 'Search needs a connection.'
_STAGE_GROUP_REQUIRED = 'The board must be grouped by stage to move cards.'
_FIELD_CONNECTION = 'This updates other information. Change it when connected.'
_GUARD_NOT_READY = "The server can't receive offline changes yet."
_BACKGROUND_RPC = {'/web/webclient/version_info', '/web/session/get_session_info'}


def _f2_input(ui, selector, mode, *, text=None, key=None):
    if mode == 'hotkey':
        ui.key(key, modifiers=1)
    elif mode == 'key':
        focused = ui.evaluate(f'''(() => {{
            const control = {ui._find(selector, text)};
            control.focus();
            return control.tabIndex >= 0 && document.activeElement === control;
        }})()''')
        _require(focused, f'The keyboard witness could not focus {selector}.')
        ui.key(key or 'Enter')
    else:
        ui._choose_node(ui._find(selector, text), touch=mode == 'touch')


def _f2_local(ui):
    return _pipeline_state(ui) | ui.evaluate('''({
        fields: [...document.querySelectorAll('.o_form_view .o_field_widget[name]')].map(node => {
            const field = node.querySelector('input:not([type=hidden]), textarea, select');
            return [node.getAttribute('name'), field?.value ?? node.innerText];
        }),
        search: document.querySelector('input.o_searchview_input')?.value ?? null,
        selected: [...document.querySelectorAll('.o_record_selected')].map(node => node.dataset.id),
        dialogs: [...document.querySelectorAll('.modal.show .modal-title')].map(node => node.innerText),
        menus: [...document.querySelectorAll(`.o_app_menu_sidebar, .o-mail-ActivityMenu, .o_lead_mining_menu_choices,
            .o-dropdown--kanban-record-menu, .o-dropdown--menu:has(.o_app[data-menu-xmlid])`)].filter(
                node => node.getClientRects().length).map(node => node.className),
    })''')


def _f2_accessible(ui, selector, reason, *, announce, text=None, overlay=None, described=False, why=None):
    def exact_text(selector, label=None):
        ui.wait(f'''[...document.querySelectorAll({json.dumps(selector)})].some(node =>
            node.getClientRects().length && node.textContent.trim() === {json.dumps(reason)} &&
            ({json.dumps(label)} === null ||
                node.closest('li')?.querySelector('strong')?.textContent.trim() === {json.dumps(label)}))''')

    if announce or overlay:
        status = f'{overlay} .o_crm_offline_overlay_status[role=status][aria-live=polite]' if overlay else _LIVE
        try:
            exact_text(status if overlay else f'{status} > span')
        except TimeoutError as error:
            actual = ui.text(status) or 'no status'
            raise EvidenceFailure(f'Expected the polite reason {reason!r}; saw {actual!r}.') from error
    description = ui.evaluate(f'''(() => {{
        const control = {ui._find(selector, text)};
        return control?.getAttribute('aria-disabled') === 'true' &&
            control.getAttribute('aria-describedby')?.split(/\\s+/)
                .some(id => document.getElementById(id)?.textContent === {json.dumps(reason)});
    }})()''')
    _require(description or not described, f'{selector} did not describe its refusal: {reason}')
    if why or not description:
        reasons = '.o_crm_offline_status_reasons'
        if not ui.evaluate(f'Boolean({ui._find(reasons)})'):
            ui.choose(f'{_STATUS} button', 'Why are some actions unavailable?')
        exact_text(f'{reasons} li bdi', label=why)
    nodes = ui.chrome.accessibility(target=ui.tab)
    _require(any(not node.get('ignored') and any(node.get(field, {}).get('value') == reason
                 for field in ('name', 'description', 'value')) for node in nodes),
             f'The accessibility tree did not expose the exact refusal reason: {reason}')
    return 'reasons control' if why or not description else 'aria-describedby'


def _f2_requests(target, transport_index, network_index, *, allowed=(), writes_only=False):
    excluded = _BACKGROUND_RPC | set(allowed)
    proxy = [event.route for event in target.proxy.events[transport_index:]
             if event.kind == 'received' and (not writes_only or event.method == 'POST')
             and event.route not in excluded]
    browser = [row['url'].get('path') for row in target.chrome.network_records(since=network_index, target_type='page')
               if (row['method'] == 'POST' or row.get('resource_type') == 'Document') and row['url'].get('path') not in excluded]
    _require(not proxy and not browser, f'The refused UI sent requests: proxy={proxy}; Chrome={browser}.')


async def _f2_block(ui, selector, mode, reason, *, text=None, key=None, native=False, readonly=False,
                    overlay=None, described=False, why=None):
    target = ui.target
    await asyncio.to_thread(ui.visible, selector, text)
    control = ui._find(selector, text)
    if native:
        await asyncio.to_thread(ui.wait, f'Boolean({control}?.matches(":disabled"))')
    if readonly:
        _require(not await asyncio.to_thread(ui.evaluate, f'''Boolean({control}?.querySelector(
            'input:not([disabled],[readonly]),textarea:not([disabled],[readonly]),[contenteditable=true]'))'''),
                 'The unsupported field was still editable.')
    before = await asyncio.to_thread(_f2_local, ui)
    journal = await asyncio.to_thread(_journal, target.chrome)
    indices = len(target.proxy.events), len(target.chrome.network_records())
    try:
        await asyncio.to_thread(_f2_input, ui, selector, mode, text=text, key=key)
        access = await asyncio.to_thread(_f2_accessible, ui, selector, reason,
                                         announce=mode == 'hotkey' or not (native or readonly), text=text,
                                         overlay=overlay, described=described, why=why)
    finally:
        _require(await asyncio.to_thread(_f2_local, ui) == before, 'An unavailable control changed the screen, fields or selection.')
        _require(await asyncio.to_thread(_journal, target.chrome) == journal, 'An unavailable control changed the journal.')
        _f2_requests(target, *indices)
    return {'input': mode, 'reason': reason, 'accessible_via': access, 'requests': 0, 'local_effects': 0}


def _f2_mount_card_menu(ui, selector, text):
    witness = ui.records['selectors']['history']
    try:
        ui.wait(f'''(async () => {{
            const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
            await frame();
            const card = {ui._find(_CARD, witness)};
            const target = card?.querySelector('button[title="Dropdown menu"]');
            if (!target) return false;
            const nodes = [odoo.__WOWL_DEBUG__.root.__owl__];
            for (const node of nodes) {{
                nodes.push(...Object.values(node.children));
                const dropdown = node.component;
                if (dropdown?.props?.menuClass !== 'o-dropdown--kanban-record-menu' || dropdown.target !== target) continue;
                if (!dropdown.state.isOpen) dropdown.state.open();
                await frame();
                const item = {ui._find(selector, text)};
                return target.isConnected && Boolean(dropdown.menuRef()?.contains(item));
            }}
            return false;
        }})()''')
    except TimeoutError as error:
        message = 'The saved card did not keep its real Edit overlay mounted.'
        raise EvidenceFailure(message) from error


def _f2_open_overlay(ui, kind):
    if kind == 'apps':
        if ui.viewport.touch:
            ui.choose('.o_main_navbar a.o_menu_toggle')
            ui.choose('.o_app_menu_sidebar a', 'All Apps')
        else:
            ui.choose('.o_navbar_apps_menu button')
        return '.o_app[data-menu-xmlid="mail.menu_root_discuss"]', None
    if kind == 'activity':
        ui.choose('button:has([aria-label=Activities])')
        return '.o-mail-ActivityMenu .list-group-item', 'View all activities'
    if kind == 'card-menu':
        witness = ui.records['selectors']['history']
        ui.visible(_CARD, witness)
        card = ui.evaluate(f'{ui._find(_CARD, witness)}.dataset.id')
        if not ui.viewport.touch:
            x, y = ui.point(_CARD, witness)
            ui.chrome._page_call('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': x, 'y': y}, ui.tab)
        ui.choose(f'{_CARD}[data-id={json.dumps(card)}] button[title="Dropdown menu"]')
        menu = '.o-dropdown--kanban-record-menu [role=menuitem]'
        ui.visible(menu, 'Edit')
        return menu, 'Edit'
    ui.evaluate('''odoo.__WOWL_DEBUG__.root.env.services.share_target.display([
        new File(['Local fixture'], 'offline-gate-share.txt', {type: 'text/plain'})
    ])''')
    ui.choose('[role=dialog] button', 'Lead')
    return '[role=dialog] button.btn-primary[data-hotkey=S]', 'Create'


async def _f2_wait_form(ui, fixture):
    lead_id = ui.records['leads'][fixture]
    await _eventually(lambda: _crm_store(ui, f'await store.getLead({lead_id})'), timeout=25,
                      reason=f'The F2 witness {fixture} did not have saved form details before the cut.')


async def _f2_with_cut(ui, verify, *, screenshot):
    ui.target.proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        await asyncio.to_thread(ui.wait, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.isDegraded()')
        result = await verify()
        await asyncio.to_thread(ui.chrome.screenshot, screenshot, target=ui.tab)
        return result | {'screenshot': str(ui.chrome.run_dir / screenshot)}
    except Exception:
        with suppress(DevToolsError, OSError, TimeoutError):
            await asyncio.to_thread(ui.chrome.screenshot, f'failed-{screenshot}', target=ui.tab)
        raise
    finally:
        ui.target.proxy.restore()


def _switch_lead(ui, fixture):
    lead_id = ui.records['leads'][fixture]
    ui.evaluate(f"odoo.__WOWL_DEBUG__.root.env.services.action.switchView('form', {{resId: {lead_id}}})")
    ui.wait(f'''[...document.querySelectorAll('.o_form_view [name=name]')].some(node =>
        (node.querySelector('input,textarea')?.value ?? node.textContent).trim() ===
            {json.dumps(ui.records['selectors'][fixture])})''')


def _recover_f2(ui):
    ui.evaluate('odoo.__WOWL_DEBUG__.root.env.crmOffline.offline.checkConnection().then(() => true)')
    ui.wait('!odoo.__WOWL_DEBUG__.root.env.crmOffline.isDegraded()')
    if ui.evaluate(f'Boolean({ui._find(".modal.show .btn-close")})'):
        ui.click('.modal.show .btn-close')
    ui.key('Escape')


def _f2_save_kanban(ui, *, group='stage_id', refresh=True, stages=()):
    if refresh:
        _refresh_crm_pipeline(ui)
    _wait_saved_kanban(ui, group=group, stages=stages)


def _wait_saved_kanban(ui, *, group='stage_id', stages=(), shared=False):
    ui.wait(f'''(async () => {{
        const app = odoo.__WOWL_DEBUG__.root;
        const crm = app.env.crmOffline;
        const shared = {json.dumps(shared)};
        const nodes = [app.__owl__];
        for (const node of nodes) {{
            nodes.push(...Object.values(node.children));
            const view = node.component;
            const model = view?.model;
            const root = model?.root;
            if (root?.resModel !== 'crm.lead' || view.env.config.viewType !== 'kanban') continue;
            const {{ config, searchModel }} = view.env;
            const token = model.crmLoad;
            const recorded = searchModel?._recordedPipeline;
            const scope = crm.savedPipelineScope();
            const isCurrent = () => crm.canCapture() && crm.savedPipelineScope() === scope &&
                model.root === root && (shared
                    ? token && model.crmLoad === token && crm.isLoadCurrent(token) && view.crmCanRender
                    : recorded?.scope === scope && searchModel._recordedPipeline === recorded);
            if (!isCurrent()) return false;
            const teamId = root.context.default_team_id || false;
            const key = shared ? {{path: '/odoo/crm', viewType: config.viewType, teamId}} : recorded.pipeline;
            const store = await crm.getStore();
            const saved = await store?.getPipeline(key, {{isCurrent}});
            if (!isCurrent() || !saved || saved.actionId !== config.actionId || saved.teamId !== teamId ||
                saved.search.key !== searchModel.getCurrentSearch().key ||
                saved.groupBy[0]?.split(':')[0] !== {json.dumps(group)}) return false;
            if (shared) {{
                const {{ matchesCrmPipelineReadState }} = odoo.loader.modules.get('@crm/offline/crm_offline_helper');
                const current = model._snapshotCrmPipeline(root, token, true);
                if (!matchesCrmPipelineReadState(saved, current) ||
                    JSON.stringify(saved.leadIds) !== JSON.stringify(current.leadIds)) return false;
            }} else if (saved.savedAt !== recorded.pipeline.savedAt ||
                JSON.stringify(saved.domain) !== JSON.stringify(root.domain) ||
                JSON.stringify(saved.groupBy) !== JSON.stringify(root.groupBy)) return false;
            const columns = saved.extent?.columns;
            return saved.leadIds.length > 0 && columns?.length >= 2 && {json.dumps(stages)}.every(stage =>
                columns.some(({{value, folded}}) => value === stage && !folded));
        }}
        return false;
    }})()''')


async def _f2_rotting_handler(ui, selector, reason):
    target = ui.target
    before = await asyncio.to_thread(_f2_local, ui)
    journal = await asyncio.to_thread(_journal, target.chrome)
    indices = len(target.proxy.events), len(target.chrome.network_records())
    called = await asyncio.to_thread(ui.evaluate, '''(async () => {
        const nodes = [odoo.__WOWL_DEBUG__.root.__owl__];
        for (const node of nodes) {
            nodes.push(...Object.values(node.children));
            const progress = node.component;
            if (progress?.constructor.template !== 'crm.ColumnProgress' ||
                !progress.getRottingGroupCount(progress.props.group).value) continue;
            await progress.onRottingIconClick();
            return true;
        }
        return false;
    })()''')
    _require(called, 'The saved column did not contain the seeded rotting lead.')
    access = await asyncio.to_thread(_f2_accessible, ui, selector, reason, announce=True)
    _require(await asyncio.to_thread(_f2_local, ui) == before, 'The rotting handler changed the displayed pipeline.')
    _require(await asyncio.to_thread(_journal, target.chrome) == journal, 'The rotting handler changed the journal.')
    _f2_requests(target, *indices)
    return {'input': 'handler', 'badge_visible': False, 'reason': reason, 'accessible_via': access,
            'requests': 0, 'local_effects': 0}


def _f2_salesperson_pipeline(ui):
    ui.evaluate('''odoo.__WOWL_DEBUG__.root.env.services.action.doAction('crm', {
        clearBreadcrumbs: true,
        additionalContext: {search_default_assigned_to_me: 0, search_default_salesperson: 1},
    })''')
    ui.visible(_PIPELINE)
    ui.visible(_CARD)
    _expose_search(ui)
    mine = '.o_searchview_facet:has(.o_facet_value[title="My Opportunities"]) .o_facet_remove'
    if ui.evaluate(f'Boolean({ui._find(mine)})'):
        ui.choose(mine)
    ui.visible('.o_searchview_facet', 'Salesperson')
    ui.visible(':nth-child(2 of .o_kanban_group) .o_column_title')
    _f2_save_kanban(ui, group='user_id', refresh=False)


async def _f2_enforcement(target, viewport):
    ui = _Ui(target, viewport)
    click = 'touch' if viewport.touch else 'mouse'
    records = ui.records
    await _fixture_shell(target, 'f2-lead', f'''
from datetime import timedelta
lead = env['crm.lead'].browse({records['leads']['bare']})
lead.type = 'lead'
env['crm.lead'].browse({records['leads']['salesperson']}).user_id = False
# Leave Alt+C unambiguous so it exercises Generate instead of the shared-shortcut refusal.
env['ir.ui.view'].create({{
    'name': 'Offline Gate Generate without New',
    'model': 'crm.lead',
    'inherit_id': env.ref('crm.crm_case_kanban_view_leads').id,
    'arch_db': '<kanban position="attributes"><attribute name="create">0</attribute></kanban>',
}})
rotting = env['crm.lead'].browse({records['leads']['stage']})
rotting.stage_id.rotting_threshold_days = 5
rotting.date_last_stage_update = env.cr.now() - timedelta(days=10)
env.cr.commit()
''')
    await asyncio.to_thread(ui.login, records['action_owners']['default'])
    await _warm_worker(ui, records['pipeline'], '/odoo', refresh_pipeline=True)
    await asyncio.to_thread(ui.open, '/web/health', 'body', 'pass')
    parts = {}

    async def run(name, callback, *args, **kwargs):
        chrome = target.chrome
        tab = await asyncio.to_thread(chrome.new_tab)
        control_ui = _Ui(target, viewport, tab)
        try:
            await asyncio.to_thread(control_ui.pipeline)
            if viewport.touch:
                await asyncio.to_thread(control_ui.ready)
            await asyncio.to_thread(control_ui.visible, _CARD)
            await asyncio.to_thread(control_ui.wait, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.canCapture()')
            return await callback(control_ui, *args, **kwargs)
        except Exception:
            with suppress(DevToolsError, OSError, TimeoutError):
                await asyncio.to_thread(chrome.screenshot, f'enforcement-{name}.png', target=tab)
            raise
        finally:
            await asyncio.to_thread(chrome.close_tab, tab)

    async def form_case(ui, selector, mode, reason, *, native=False, readonly=False, key=None):
        fixture = 'bare' if selector == _FORM_CONVERT else 'contact'
        await asyncio.to_thread(_switch_lead, ui, fixture)
        await _f2_wait_form(ui, fixture)
        why = 'Convert to Opportunity:' if selector == _FORM_CONVERT else 'Edit fields:'
        return await _f2_with_cut(ui, lambda: _f2_block(ui, selector, mode, reason, native=native,
                                                       readonly=readonly, key=key, why=why),
                                  screenshot=f'form-{fixture}-{mode}.png')

    parts['convert'] = await _collect(lambda: run('convert', form_case, _FORM_CONVERT, click,
                                                 _NEEDS_CONNECTION, native=True))
    parts['alt-v'] = await _collect(lambda: run('alt-v', form_case, _FORM_CONVERT, 'hotkey',
                                               _NEEDS_CONNECTION, key='v', native=True))
    parts['partner'] = await _collect(lambda: run('partner', form_case, '.o_field_widget[name=partner_id]', click,
                                                 _FIELD_CONNECTION, readonly=True))

    async def overlay_case(ui, kind, reason):
        if kind == 'card-menu':
            await asyncio.to_thread(_f2_save_kanban, ui)
        selector, text = await asyncio.to_thread(_f2_open_overlay, ui, kind)

        async def verify():
            if kind == 'card-menu':
                # The saved card can replace the original menu anchor.
                await asyncio.to_thread(_f2_mount_card_menu, ui, selector, text)
            native = kind == 'share-target'
            overlay = {
                'apps': ':is(.o_app_menu_sidebar, .o-dropdown--menu:has(.o_app[data-menu-xmlid]))',
                'activity': '.o-dropdown--menu.o-mail-DiscussSystray',
                'share-target': '.o_dialog',
            }.get(kind)
            options = {'text': text, 'native': native, 'overlay': overlay, 'described': bool(overlay)}
            result = {click: await _f2_block(ui, selector, click, reason, **options)}
            if native:
                result['hotkey'] = await _f2_block(ui, selector, 'hotkey', reason, key='s', **options)
            elif kind in ('apps', 'activity'):
                result['key'] = await _f2_block(ui, selector, 'key', reason, **options)
            return result

        return await _f2_with_cut(ui, verify, screenshot=f'overlay-{kind}.png')

    for kind, reason in (('apps', _CRM_UNAVAILABLE), ('activity', _CRM_UNAVAILABLE),
                         ('card-menu', _NEEDS_CONNECTION), ('share-target', _CRM_UNAVAILABLE)):
        parts[kind] = await _collect(lambda kind=kind, reason=reason: run(kind, overlay_case, kind, reason))

    async def pipeline_case(ui, name, online, offline, mode, reason, *, key=None):
        await asyncio.to_thread(_f2_save_kanban, ui)
        search = online == _CRM_SEARCH
        if search:
            await asyncio.to_thread(_expose_search, ui)
            await asyncio.to_thread(ui.choose, online)
        if name == 'lead-generation' and viewport.touch and not await asyncio.to_thread(
                ui.evaluate, f'Boolean({ui._find(online)})'):
            await asyncio.to_thread(ui.choose, 'button.o-control-panel-adaptive-dropdown[title=More]')
        await asyncio.to_thread(ui.visible, online)
        if name == 'progress' and not viewport.touch:
            # The saved layout can put a stage title under a parked pointer.
            await asyncio.to_thread(ui.chrome._page_call, 'Input.dispatchMouseEvent',
                                    {'type': 'mouseMoved', 'x': -1, 'y': -1}, ui.tab)

        async def verify():
            if name == 'rotting' and not await asyncio.to_thread(ui.evaluate, f'Boolean({ui._find(offline)})'):
                # The aggregate badge is omitted when progress counts are unavailable.
                return await _f2_rotting_handler(ui, offline, reason)
            if search:
                await asyncio.to_thread(ui.wait, f'document.activeElement === {ui._find(offline)} && !{ui._find(online)}')
            generate = name == 'lead-generation'
            return await _f2_block(ui, offline, mode, reason, key=key, native=generate, described=search,
                                   why='Generate:' if generate else None)

        return await _f2_with_cut(ui, verify, screenshot=f'pipeline-{name}.png')

    generate = 'button[accesskey=c]:not(.o-kanban-button-new)'
    rotting = '.o_kanban_header .badge.text-bg-danger[title]'
    search_refusal = '.o_control_panel [role=button][data-crm-offline-action=search][data-hotkey=q]'
    for name, online, offline, reason, mode, key in (
        ('lead-generation', generate, generate, _NEEDS_CONNECTION, 'hotkey', 'c'),
        ('progress', '.o_column_progress', '.o_column_progress .o_bar_has_records', _SEARCH_CONNECTION, click, None),
        ('rotting', rotting, f'{rotting}[data-crm-offline-action=progress_filter]', _SEARCH_CONNECTION, click, None),
        ('search', _CRM_SEARCH, search_refusal, _SEARCH_CONNECTION, 'key', None),
    ):
        parts[name] = await _collect(lambda name=name, online=online, offline=offline, mode=mode, reason=reason, key=key:
                                     run(name, pipeline_case, name, online, offline, mode, reason, key=key))

    async def grouped_drag(ui):
        await asyncio.to_thread(_f2_salesperson_pipeline, ui)

        async def drag():
            columns = await asyncio.to_thread(ui.wait, f'''(() => {{
                const groups = [...document.querySelectorAll('.o_kanban_group[data-id]')];
                const first = groups.findIndex(group => group.querySelector({json.dumps(_CARD)}));
                if (first < 0 || groups.length < 2) return false;
                const next = first > 0 ? first - 1 : first + 1;
                return {{from: groups[first].dataset.id, to: groups[next].dataset.id, left: next < first}};
            }})()''')
            source_card = f'.o_kanban_group[data-id={json.dumps(columns["from"])}] {_CARD}'
            target_title = f'.o_kanban_group[data-id={json.dumps(columns["to"])}] .o_column_title'
            _require(await asyncio.to_thread(ui.evaluate, f'{ui._find(source_card)}?.matches(":not(.o_draggable)")'),
                     'A salesperson-grouped card was still a drag source.')
            node = ui._find(source_card)
            before = await asyncio.to_thread(_f2_local, ui)
            journal = await asyncio.to_thread(_journal, target.chrome)
            indices = len(target.proxy.events), len(target.chrome.network_records())
            if viewport.touch:
                aim = target.chrome._input_aim(node, 'nearest', False)
                _, y = await asyncio.to_thread(target.chrome.start_touch, aim, target=ui.tab, timeout=25)
                destination = (12 if columns['left'] else viewport.width - 12, y + 20)
                try:
                    await asyncio.sleep(.35)
                    await asyncio.to_thread(target.chrome.end_touch, destination, target=ui.tab)
                except BaseException:
                    with suppress(DevToolsError, OSError, TimeoutError):
                        await asyncio.to_thread(target.chrome.cancel_touch, target=ui.tab)
                    raise
            else:
                destination = await asyncio.to_thread(ui.point, target_title)

                def trail(source):
                    return [tuple(start + (end - start) * step / 16 for start, end in zip(source, destination))
                            for step in range(1, 17)]

                await asyncio.to_thread(target.chrome.drag_node, node, trail, target=ui.tab, timeout=25)
            try:
                access = await asyncio.to_thread(_f2_accessible, ui, source_card, _STAGE_GROUP_REQUIRED,
                                                 announce=False, why='Move to another stage:')
            finally:
                _require(await asyncio.to_thread(_f2_local, ui) == before, 'Dragging a salesperson-grouped card moved it.')
                _require(await asyncio.to_thread(_journal, target.chrome) == journal, 'The refused drag created journal data.')
                _f2_requests(target, *indices)
            return {'group': 'Salesperson', 'input': click, 'reason': _STAGE_GROUP_REQUIRED, 'accessible_via': access,
                    'requests': 0, 'local_effects': 0}
        return await _f2_with_cut(ui, drag, screenshot='pipeline-salesperson-drag.png')

    parts['salesperson-drag'] = await _collect(lambda: run('salesperson-drag', grouped_drag))
    (target.directory / 'enforcement.json').write_text(json.dumps(parts, indent=2))
    _require(all(_verdict(part) == PASS for part in parts.values()), 'One or more disabled-control checks failed; see enforcement.json.')
    return {'controls': parts}


async def _f2_eligibility(target, viewport, *, not_ready=False):
    ui = _Ui(target, viewport)
    if not not_ready:
        rules = await asyncio.to_thread(target.fixtures.sentinel, target.database, 'F2', source=target.source)
        _require(bool(rules), 'No unsafe priority automation was installed before login.')
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.wait, '''(async () => (await navigator.serviceWorker.getRegistrations()).some(
        registration => registration.active && new URL(registration.scope).pathname === '/odoo'))()''')
    fixture = 'won' if not_ready else 'priority'
    direct_form = not_ready and viewport.touch
    if direct_form:
        await asyncio.to_thread(ui.lead, fixture)
    else:
        await asyncio.to_thread(ui.open, '/odoo/crm', _PIPELINE)
    await _eventually(lambda: _controlled(ui, '/odoo'), timeout=25,
                      reason='The CRM worker did not control the eligibility witness.')
    if not viewport.touch and not not_ready:
        target.proxy.cut()
        try:
            await asyncio.to_thread(ui.go_degraded)
        finally:
            target.proxy.restore()
        await asyncio.to_thread(_recover_f2, ui)
    if not not_ready:
        await asyncio.to_thread(ui.wait, '''odoo.__WOWL_DEBUG__.root.env.crmOffline.offline
            .getKeyedReadiness('crm')?.unsafe_paths?.includes('crm.lead.web_save')''')
    if not direct_form:
        await asyncio.to_thread(_switch_lead, ui, fixture)
    await _f2_wait_form(ui, fixture)
    mode = 'touch' if viewport.touch else 'mouse'
    if not not_ready:
        selector = f'{_FORM} .o_field_widget[name=priority] .o_priority_star[aria-checked=false]'
        return await _f2_with_cut(ui, lambda: _f2_block(ui, selector, mode, 'This change has to be made while connected.'),
                                  screenshot='eligibility-refused.png')

    await asyncio.to_thread(ui.visible, f'{_FORM_WON}:enabled')
    owner = ui.records['users'][ui.records['action_owners']['default']]
    readiness = await _f8_rpc(ui, '/crm/offline/ready', {'owner': f'{target.database.name}:{owner}'})
    tables = (await asyncio.to_thread(target.observer.readiness))['tables']
    _require(readiness['status'] == 200 and readiness.get('ready') is False and not any(tables.values()),
             'The live readiness route and database schema did not both show a guard awaiting update.')
    lead = ui.records['leads'][fixture]
    before = await asyncio.to_thread(target.observer.business_snapshot, [lead])
    _require(not (await asyncio.to_thread(_journal, target.chrome))['queue'], 'The not-ready witness started with queued work.')

    async def verify():
        _require(await asyncio.to_thread(ui.evaluate, '''odoo.__WOWL_DEBUG__.root.env.crmOffline.offline
            .getKeyedReadiness('crm')?.ready !== true'''), 'The client retained assurance for an unready guard.')
        control = ui._find(_FORM_WON)
        _require(await asyncio.to_thread(ui.evaluate, f'Boolean({control}?.matches(":not([data-available-offline])"))'),
                 'Won was not present without its offline marker.')
        refusal = await _f2_block(ui, _FORM_WON, mode, _GUARD_NOT_READY, native=True, why='Won:')
        _require(await asyncio.to_thread(target.observer.business_snapshot, [lead]) == before,
                 'The refused Won action changed committed CRM data.')
        return refusal | {'readiness': {'http_status': readiness['status'], 'ready': readiness['ready'], 'tables': tables},
                          'business_unchanged': True}

    return await _f2_with_cut(ui, verify, screenshot='guard-not-ready.png')


async def _f2_won_marker(target, viewport):
    ui = _Ui(target, viewport)
    proxy = target.proxy
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await _warm_worker(ui, '/odoo/crm', '/odoo', refresh_pipeline=True)
    if not viewport.touch:
        proxy.cut()
        try:
            await asyncio.to_thread(ui.go_degraded)
        finally:
            proxy.restore()
        await asyncio.to_thread(_recover_f2, ui)
    await asyncio.to_thread(_ready_for_primary, ui)
    await asyncio.to_thread(_switch_lead, ui, 'won')
    await _f2_wait_form(ui, 'won')
    mode = 'touch' if viewport.touch else 'hotkey'

    async def verify():
        control = ui._find(_FORM_WON)
        await asyncio.to_thread(ui.wait, f'{control}?.hasAttribute("data-available-offline") && !{control}.disabled')
        before = _keys((await asyncio.to_thread(_journal, target.chrome))['queue'])
        indices = len(proxy.events), len(target.chrome.network_records())
        if viewport.touch:
            await asyncio.to_thread(ui.choose, _FORM_WON, 'Won')
        else:
            await asyncio.to_thread(_f2_input, ui, _FORM_WON, mode, key='w')
        (entry,) = await _eventually(lambda: _fresh_entries(target.chrome, before, 1), timeout=20,
                                     reason='The marked Won control did not durably accept the offline action.')
        lead_id = ui.records['leads']['won']
        await asyncio.to_thread(ui.wait, f'''odoo.__WOWL_DEBUG__.root.env.crmOffline.getEntries().some(entry =>
            entry.key === {json.dumps(entry['key'])} && entry.leadId === {lead_id} && entry.action === 'won')''')
        _f2_requests(target, *indices, allowed=(_READ_ROUTE,))
        return {'input': mode, 'marked': True, 'queued': True, 'write_requests': 0}

    return await _f2_with_cut(ui, verify, screenshot='won-queued.png')


async def _f2_held_read(target, viewport=MOBILE):
    ui = _Ui(target, viewport)
    chrome, proxy = target.chrome, target.proxy
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await _warm_worker(ui, '/odoo/crm', '/odoo', refresh_pipeline=True)
    await asyncio.to_thread(_switch_lead, ui, 'history')
    await _f2_wait_form(ui, 'history')
    await asyncio.to_thread(_switch_view, ui, 'kanban')
    await asyncio.to_thread(ui.visible, _CARD)
    lead_id = ui.records['leads']['bare']
    _require(not await asyncio.to_thread(_crm_store, ui, f'store.getLead({lead_id})'),
             'The nominated lead already had a saved form.')
    proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        await asyncio.to_thread(ui.wait, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.isDegraded()')
        proxy.arm_read(_READ_ROUTE, lead_id)
        indices = len(proxy.events), len(chrome.network_records())
        journal = await asyncio.to_thread(_journal, chrome)
        proxy.restore()
        await asyncio.to_thread(ui.evaluate, f'''(() => {{
            void odoo.__WOWL_DEBUG__.root.env.services.action.switchView('form', {{resId: {lead_id}}});
            return true;
        }})()''')
        held = await proxy.wait_for('held', route=_READ_ROUTE, lead_id=lead_id, after=indices[0])
        helper = '.o_crm_offline_helper'
        reason = 'This needs the connection.'
        await asyncio.to_thread(ui.visible, f'{helper} [role=status]', reason)
        await asyncio.to_thread(ui.visible, f'{helper} button', 'Back')
        nodes = await asyncio.to_thread(chrome.accessibility, target=ui.tab)
        names = {node.get('name', {}).get('value') for node in nodes if not node.get('ignored')}
        _require({reason, 'Back'} <= names, 'The held-read reason and Back were not exposed to assistive technology.')
        _require(not await asyncio.to_thread(ui.evaluate, f'''Boolean({ui._find('.o_error_dialog, .o_crash_manager')})'''),
                 'The held lead read displayed an error instead of only the offline helper.')
        _require(not any(event.request_id == held.request_id and event.kind == 'forwarded' for event in proxy.events),
                 'The held lead read reached the server before the helper rendered.')
        _require(await asyncio.to_thread(_journal, chrome) == journal, 'Opening the held lead created a journal entry.')
        _f2_requests(target, *indices, allowed=(_READ_ROUTE, '/web/dataset/call_kw/crm.lead/read_progress_bar'),
                     writes_only=True)
        await asyncio.to_thread(chrome.screenshot, 'held-read.png')
        proxy.release_read(_READ_ROUTE, lead_id)
        delivered = await proxy.wait_for('browser_delivery', request_id=held.request_id, after=held.index)
        name = json.dumps(ui.records['selectors']['bare'])
        await asyncio.to_thread(ui.wait, f'''!{ui._find(helper)} &&
            [...document.querySelectorAll('.o_form_view [name=name]')].some(node =>
                (node.querySelector('input,textarea')?.value ?? node.textContent).trim() === {name})''')
        await asyncio.to_thread(chrome.screenshot, 'held-read-complete.png')
        return {'held_read_id': held.request_id, 'delivery': delivered.index, 'lead': lead_id,
                'helper_before_forward': True, 'write_requests': 0}
    except Exception:
        with suppress(DevToolsError, OSError, TimeoutError):
            await asyncio.to_thread(chrome.screenshot, 'failed-held-read.png')
        raise
    finally:
        proxy.disarm()
        proxy.cut()
        proxy.restore()


def _wait_chatter(ui, expression):
    busy = ui._find('.o-mail-Thread[aria-busy=true]')
    return ui.wait(f'!{busy} && ({expression})')


def _history_expression(ui):
    return f"!{ui._find('.o-mail-Thread[aria-busy=true]')} && " + '''(() => {
        const text = node => node?.innerText.trim().replace(/\\s+/g, ' ') ?? '';
        const fields = ['name', 'email_from', 'phone', 'expected_revenue'];
        return {
            details: Object.fromEntries(fields.map(name => {
                const node = document.querySelector(`.o_form_view .o_field_widget[name="${name}"]`);
                const monetary = node?.querySelector('.o_monetary_ghost_value')?.parentElement;
                const value = monetary ? text(monetary) :
                    node?.querySelector('input:not([type=hidden]),textarea')?.value.trim() || text(node);
                return [name, value];
            })),
            notes: [...document.querySelectorAll('.o-mail-Message-body')].map(text).filter(Boolean),
            activities: [...document.querySelectorAll('.o-mail-Activity')].map(row => [
                text(row.querySelector('.o-mail-Activity-info .fw-bolder.ps-2')),
                text(row.querySelector('.o-mail-Activity-user')),
                text(row.querySelector('.o-mail-Activity-note')),
            ]),
        };
    })()'''


def _history_view(ui):
    return ui.wait(_history_expression(ui))


async def _saved_history_view(ui, note_count, context):
    expression = _history_expression(ui)

    def rendered():
        screen = ui.evaluate(expression)
        return screen if screen and len(screen['notes']) >= note_count else None

    return await _eventually(rendered, timeout=25, reason=f'{context} did not show all {note_count} saved notes.')


def _f3_load_history(ui, *, capture_id=None):
    button = ui._find('.o-mail-Thread:not([aria-busy="true"]) button:not(:disabled)', 'Load More')
    bodies = "[...document.querySelectorAll('.o-mail-Message-body')].map(node => node.textContent.trim()).filter(Boolean)"
    for _ in range(4):
        page = ui.wait(f'''(() => {{
            const notes = {bodies};
            if (notes.includes('Fixture note 01')) return {{complete: true}};
            if ({button}) return {{count: notes.length, startedAt: Date.now()}};
            return false;
        }})()''')
        if page.get('complete'):
            return
        more_notes = f'{bodies}.length > {page["count"]}'
        ui.wait(f'''(() => {{
            if ({more_notes}) return true;
            const control = {button};
            if (!control) return false;
            control.scrollIntoView({{block: 'nearest', behavior: 'instant'}});
            return true;
        }})()''')
        ui.wait(more_notes)
        if capture_id:
            ui.wait(f'''(async () => {{
                const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
                const history = await (await crm.getStore())?.getHistory({capture_id});
                return history?.windows.some(window => window.before && window.savedAt >= {page["startedAt"]});
            }})()''')
    _require('Fixture note 01' in _history_view(ui)['notes'],
             'Paging the long history did not reach the oldest fixture note.')


def _f3_capture_facts(ui, lead_id):
    return _crm_store(ui, f'''(async () => {{
        const [lead, history] = await Promise.all([store.getLead({lead_id}), store.getHistory({lead_id})]);
        if (!lead || !history?.windows.length || !history.activities?.savedAt) return null;
        const limit = crm.mail.FETCH_LIMIT;
        const ids = new Set(history.messages.slice(0, limit).map(row => row.id));
        const head = history.windows.filter(window => window.messages.some(row => ids.has(row.id)));
        return {{
            details: lead.savedAt, history: Math.min(...head.map(window => window.savedAt)),
            activities: history.activities.savedAt, message_count: history.messages.length, gaps: history.gaps,
            newest_message: history.messages[0]?.id, activity_ids: history.activities.value.map(row => row.id),
            first_page_count: ids.size === limit || !history.gaps.length ? ids.size : null,
        }};
    }})()''')


def _captured_history_page(ui, lead_id):
    facts = _f3_capture_facts(ui, lead_id)
    return facts if facts and facts['first_page_count'] is not None else None


def _f3_ages(ui, saved):
    for channel, selector in (
        ('details', _LIVE), ('history', '.o_crm_offline_history_age bdi'),
        ('activities', '.o_crm_offline_activity_age bdi'),
    ):
        stamp = saved[channel]
        _require(isinstance(stamp, (int, float)) and stamp > 0, f'No persisted timestamp for {channel}.')
        ui.visible(selector, _saved_caption(ui, stamp))


async def _f3_online(ui, case, *, full=False, previous=None):
    await asyncio.to_thread(_switch_lead, ui, case)
    await asyncio.to_thread(ui.visible, '.o-mail-Message-body', 'Fixture note')
    await asyncio.to_thread(ui.visible, '.o-mail-Activity')
    lead_id = ui.records['leads'][case]
    facts = None
    capture = _f3_capture_facts if full else _captured_history_page

    def captured(*, complete=False):
        nonlocal facts
        facts = capture(ui, lead_id)
        if not facts or (complete and facts['gaps']):
            return None
        if previous and not (facts['details'] > previous['details'] and
                             facts['newest_message'] > previous['newest_message'] and
                             facts['activity_ids'] != previous['activity_ids']):
            return None
        return facts

    try:
        saved = await _eventually(captured, timeout=25, reason=f'The online {case} head did not settle.')
        if full:
            await asyncio.to_thread(_f3_load_history, ui, capture_id=lead_id)
            saved = await _eventually(lambda: captured(complete=True), timeout=25,
                                      reason='The full history still had unsaved windows after online pagination.')
            screen = await asyncio.to_thread(_history_view, ui)
        else:
            screen = await _saved_history_view(ui, saved['first_page_count'], f'The online lead {case}')
        _require(screen['details']['name'] and screen['details']['expected_revenue'] and screen['activities'] and screen['notes'],
                 'The online fixture did not show lead details, history and activities together.')
        return screen, saved
    except EvidenceFailure:
        (ui.target.directory / f'{case}-capture-failure.json').write_text(json.dumps(facts, indent=2))
        raise


async def _f3_capture(target):
    ui = _Ui(target, MOBILE)
    records = ui.records
    await asyncio.to_thread(ui.login, records['action_owners']['default'])
    await asyncio.to_thread(ui.visible, _PIPELINE)
    await asyncio.to_thread(ui.wait, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.canCapture()')
    original, original_facts = await _f3_online(ui, 'history', full=True)
    partial, partial_facts = await _f3_online(ui, 'partial_history')
    _require('Fixture note 64' in original['notes'] and 'Fixture note 01' in original['notes'],
             'The long online history did not show both the soon-deleted and oldest notes.')
    _require(partial_facts['gaps'] and 'Fixture note 01' not in partial['notes'],
             'The partial-history control already captured the full thread.')
    lead_id = records['leads']['history']
    await _fixture_shell(target, 'f3-refresh', f'''
from odoo.tools.mail import html2plaintext
lead = env['crm.lead'].browse({lead_id})
message = lead.message_ids.filtered(lambda row: html2plaintext(row.body or '').strip() == 'Fixture note 64')
if len(message) != 1:
    raise RuntimeError('The fixture note to delete was not unique.')
message.unlink()
activity = env['mail.activity'].browse({records['activities']['history']})
activity_type = activity.activity_type_id
activity.unlink()
lead.activity_schedule(activity_type_id=activity_type.id, user_id=lead.user_id.id,
                       summary='Offline Gate replacement activity')
lead.message_post(body='Offline Gate replacement note', subtype_xmlid='mail.mt_note')
lead.with_context(tracking_disable=True).expected_revenue = 83431
lead.env.cr.commit()
''')
    await asyncio.to_thread(ui.chrome.reload, target=ui.tab)
    await asyncio.to_thread(ui.visible, _FORM)
    await asyncio.to_thread(ui.wait, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.canCapture()')
    updated, updated_facts = await _f3_online(ui, 'history', full=True, previous=original_facts)
    _require('Offline Gate replacement note' in updated['notes'] and 'Fixture note 64' not in updated['notes'],
             'The server did not replace the previously captured notes.')
    _require(len(updated['activities']) == 1 and updated['activities'] != original['activities'] and
             updated['activities'][0][0] == 'Offline Gate replacement activity',
             'The server did not replace the complete activities list.')
    _require(updated['details'] != original['details'] and not updated_facts['gaps'],
             'The updated lead details or complete history were not saved.')
    partial_id = records['leads']['partial_history']

    def refreshed_partial():
        facts = _captured_history_page(ui, partial_id)
        if not facts or any(facts[channel] <= partial_facts[channel] for channel in ('details', 'history', 'activities')):
            return None
        return facts

    partial_facts = await _eventually(refreshed_partial, timeout=25,
                                      reason='Reload did not refresh the saved partial lead, history and activities.')
    for case, screen in (('history', updated), ('partial_history', partial)):
        (target.directory / f'{case}-online.json').write_text(json.dumps(screen, indent=2))
    await _eventually(lambda: _controlled(ui, '/odoo'), timeout=25,
                      reason='The root service worker did not control the F3 page before the cut.')
    target.proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        for name, online, facts in (('partial_history', partial, partial_facts), ('history', updated, updated_facts)):
            await asyncio.to_thread(_switch_lead, ui, name)
            await asyncio.to_thread(_f3_ages, ui, facts)
            if name == 'history':
                await asyncio.to_thread(_f3_load_history, ui)
                saved = await asyncio.to_thread(_history_view, ui)
            else:
                await asyncio.to_thread(ui.visible, '.o_crm_offline_helper', "Older messages aren't saved on this device.")
                saved = await _saved_history_view(ui, facts['first_page_count'], f'The offline lead {name}')
            (target.directory / f'{name}-offline.json').write_text(json.dumps(saved, indent=2))
            _require(saved == online, f'Offline details, notes or activities differ from the saved online DOM for {name}.')
            if name == 'history':
                _require(not await asyncio.to_thread(ui.evaluate, f'''Boolean({ui._find(
                    '.o_crm_offline_helper', "Older messages aren't saved on this device.")})'''),
                         'A complete saved history displayed a gap.')
            await asyncio.to_thread(target.chrome.screenshot, f'{name}-offline.png')
        had_history = await asyncio.to_thread(_crm_store, ui, f'''(async () => {{
            if (!(await store.getHistory({lead_id}))) return false;
            crm.invalidateLead({lead_id});
            return true;
        }})()''')
        _require(had_history, 'The nominated lead had no saved history before eviction.')
        eviction = await _eventually(lambda: _crm_store(ui, f'''(async () => {{
            const hasHistory = Boolean(await store.getHistory({lead_id}));
            const hasDetails = Boolean(await store.getLead({lead_id}));
            return !hasHistory && !hasDetails && {{hadHistory: true, hasHistory, hasDetails}};
        }})()'''), timeout=25, reason='The CRM eviction did not remove the saved lead and history.')
        await asyncio.to_thread(ui.visible, '.o_crm_offline_helper', 'This lead is no longer available to you.')
        _require(not (await asyncio.to_thread(_history_view, ui))['notes'], 'Evicted history was still visible as a complete thread.')
        await asyncio.to_thread(target.chrome.screenshot, 'history-evicted.png')
    finally:
        target.proxy.restore()
    return {'long_history': updated_facts, 'partial_history': partial_facts, 'eviction': eviction,
            'deleted_window_replaced': True, 'activity_list_replaced': True}


_F4_REVIEW = '.o_crm_offline_review'
_F4_STATUS_SURFACES = (
    f'{_STATUS},{_F4_REVIEW},.o_crm_offline_history_age,.o_crm_offline_activity_age,'
    '.o_crm_offline_card_status,.o_crm_offline_note_status,.o_crm_offline_helper'
)


async def _f4_live(ui, copy):
    visible = f'''[...document.querySelectorAll({json.dumps(_LIVE + ' > span')})].some(
        node => node.getClientRects().length && node.textContent.trim() === {json.dumps(copy)})'''

    def announced():
        if not ui.evaluate(visible):
            return False
        nodes = ui.chrome.accessibility(target=ui.tab)
        return any(not node.get('ignored') and node.get('name', {}).get('value') == copy for node in nodes)

    await _eventually(announced, timeout=25,
                      reason=f'The polite status was not visible and exposed to assistive technology: {copy}')


def _f4_open_review(ui):
    ui.click(f'{_STATUS} button', 'Review')
    ui.visible(_F4_REVIEW)
    if ui.viewport.touch:
        ui.wait(f'''[...document.querySelectorAll('[role=dialog][aria-label=Review]')]
            .some(dialog => dialog.contains(document.querySelector({json.dumps(_F4_REVIEW)})))''')
    else:
        ui.visible(f'.o_crm_offline_review_menu {_F4_REVIEW}')


def _f4_pending_rows(ui, entries, lead_names):
    ui.wait(f'''document.querySelectorAll({json.dumps(_REVIEW_ENTRY + ' button')}).length === {len(entries)}''')
    rows = _review_rows(ui)
    _require(len(rows) == len(entries), 'The review dialog and the durable journal disagree.')
    for row, entry, lead_name in zip(rows, entries, lead_names, strict=True):
        time = datetime.fromtimestamp(entry['time'] / 1000, UTC).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        expected = ['Edit a lead', lead_name, row['displayedTime'], 'Waiting to send', 'Open']
        _require(row['time'] == time and all(expected), 'A pending row did not display its intake time.')
        _require(row['text'] == ' '.join(expected) and row['buttons'] == ['Open'] and not row['input'],
                 'A pending row did not show exactly the action, authorized lead, time, waiting state and Open.')
    return rows


async def _f4_backlog(target, viewport=MOBILE):
    ui = _Ui(target, viewport)
    proxy, chrome = target.proxy, target.chrome
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.lead, 'stage')
    if not viewport.touch:
        proxy.cut()
        try:
            await asyncio.to_thread(ui.go_degraded)
        finally:
            proxy.restore()
        await asyncio.to_thread(ui.evaluate, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.offline.checkConnection()')
    await asyncio.to_thread(ui.ready)
    names = ('stage', 'tags', 'move')
    labels = [ui.records['selectors'][name] for name in names]
    for name in names:
        await asyncio.to_thread(_switch_lead, ui, name)
        lead_id = ui.records['leads'][name]
        await _eventually(lambda: _crm_store(ui, f'store.getLead({lead_id})'), timeout=20,
                          reason=f'No saved details for {name} before the cut.')
    proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        entries = []
        for name, value in zip(names, ('38101', '38102', '38103'), strict=True):
            await asyncio.to_thread(_switch_lead, ui, name)
            entries += [entry async for entry in _queue_changes(target, ui, {'expected_revenue': value})]
        await asyncio.to_thread(_switch_lead, ui, names[0])
        await _f4_live(ui, '3 changes waiting to send')
        await asyncio.to_thread(_f4_open_review, ui)
        rows = await asyncio.to_thread(_f4_pending_rows, ui, entries, labels)
        await asyncio.to_thread(chrome.screenshot, 'pending-review.png')

        async def open_lead():
            await asyncio.to_thread(ui._choose_node, ui._find(f'{_REVIEW_ENTRY} button', 'Open', index=len(entries) - 1))
            await asyncio.to_thread(ui.wait, f'!{ui._find(_F4_REVIEW)}')
            await asyncio.to_thread(ui.wait, f'''[...document.querySelectorAll('.o_form_view [name=name]')].some(node =>
                (node.querySelector('input,textarea')?.value ?? node.textContent).trim() === {json.dumps(labels[-1])})''')
            return {'opened': labels[-1]}

        open_result = await _collect(open_lead)
        await asyncio.to_thread(chrome.screenshot, 'review-open.png')
        if await asyncio.to_thread(ui.evaluate, f'Boolean({ui._find(_F4_REVIEW)})'):
            await asyncio.to_thread(ui._choose_node, ui._find(f'{_F4_REVIEW} button, .modal-footer button', 'Close'))
            await asyncio.to_thread(ui.wait, f'!{ui._find(_F4_REVIEW)}')
        routes = dict.fromkeys(_keys(entries), VARIANTS[0].route)
        with _pause_pending_writes(proxy, routes) as mark:
            proxy.restore()
            held = await proxy.wait_for('replay_paused', op=entries[0]['key'], after=mark,
                                        timeout=drain_window(PLANNED_OUTAGE))
            await _f4_live(ui, 'Sending 1 of 3')
            await asyncio.to_thread(chrome.screenshot, 'sending.png')

        async def settlement():
            ledger = await _assert_applied(target, entries, after=held.index)
            return {'applied': len(ledger)}

        settled = await _collect(settlement)
        evidence = {'pending_rows': rows, 'open': open_result, 'sending_status': 'Sending 1 of 3',
                    'held_request': held.request_id, 'settlement': settled}
        (target.directory / 'queue-review.json').write_text(json.dumps(evidence, indent=2))
        _require(all(_verdict(case) == PASS for case in (open_result, settled)),
                 'Review Open or backlog settlement failed; see queue-review.json.')
        return evidence
    finally:
        proxy.disarm()
        proxy.restore()


async def _f4_refused(target):
    ui = await _open_outcome_lead(target, 'stage')
    proxy = target.proxy
    lead_id = ui.records['leads']['stage']
    own_input = '25831'
    proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        (entry,) = [entry async for entry in _queue_changes(target, ui, {'expected_revenue': own_input})]
        key = entry['key']
        await _fixture_shell(target, 'f4-delete', f"env['crm.lead'].browse({lead_id}).unlink()\nenv.cr.commit()\n")
        proxy.restore()
        await _eventually(lambda: _pending_rows(target.chrome, [entry], 'rejected'), timeout=drain_window(PLANNED_OUTAGE),
                          reason='The deleted-lead edit never reached durable refusal.')
        await _f4_live(ui, '1 change could not be sent')
        await asyncio.to_thread(_f4_open_review, ui)
        await asyncio.to_thread(ui.visible, _REVIEW_ENTRY, 'Not sent')
        (row,) = await asyncio.to_thread(_review_rows, ui)
        _check_review(row, entry, action='Edit a lead', reason='This lead is no longer available to you.',
                      inputs=[f'Expected Revenue: {own_input}'], retry=True)
        ledger = await asyncio.to_thread(target.observer.ledger, keys=[key])
        _require(len(ledger) == 1 and ledger[0]['outcome'] == 'rejected', 'The refused review row had no rejection ledger.')
        await asyncio.to_thread(target.chrome.screenshot, 'refused-review.png')
        await asyncio.to_thread(ui.click, f'{_REVIEW_ENTRY} button', 'Discard')
        await _eventually(lambda: _entry_settled(target.chrome, [entry]), timeout=20,
                          reason='The review Discard did not remove the refused journal entry.')
        return {'refused_row': row, 'discarded': True}
    finally:
        proxy.restore()


async def _f4_paused(target):
    ui = await _open_outcome_lead(target, 'stage', warm_owner=True)
    proxy = target.proxy
    input_value = '38921'
    owner = ui.records['users'][ui.records['action_owners']['default']]
    proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        entries = [entry async for entry in _queue_changes(target, ui, {'expected_revenue': input_value})]
        await asyncio.to_thread(_f4_open_review, ui)
        key = entries[0]['key']
        await _expire_pending_replay(target, [key], owner)
        guidance = await asyncio.to_thread(_sign_in_guidance, ui)
        (paused,) = await asyncio.to_thread(_paused_journal, ui, entries)
        _require(paused['state'] == 'paused' and paused['reason'] == 'session_expired', 'The original work did not pause.')
        _require(not await asyncio.to_thread(ui.evaluate, f'''Boolean(document.querySelector({json.dumps(_REVIEW_ENTRY)})) ||
            document.body.innerText.includes({json.dumps(input_value)})'''), 'The ended session still showed a review entry or input.')
        _require(not await asyncio.to_thread(target.observer.ledger, keys=[key]), 'A paused entry was recorded as an apply.')
        await asyncio.to_thread(target.chrome.screenshot, 'paused-sign-in.png')
        evidence = {'guidance': guidance, 'state': paused['state'], 'reason': paused['reason'], 'private_rows': 0}
        (target.directory / 'paused-status.json').write_text(json.dumps(evidence, indent=2))
        _require(guidance == [_SIGN_IN], 'The paused owner did not see only sign-in guidance; see paused-status.json.')
        return evidence
    finally:
        proxy.restore()


async def _f4_saved_online(target, viewport):
    ui = _Ui(target, viewport)
    proxy = target.proxy
    lead_id = ui.records['leads']['stage']
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    if viewport.touch:
        await asyncio.to_thread(ui.visible, _CARD)
        await asyncio.to_thread(_switch_lead, ui, 'stage')
        await asyncio.to_thread(ui.ready)
        started_at = await asyncio.to_thread(ui.evaluate, 'Date.now()')
        await asyncio.to_thread(_switch_view, ui, 'kanban')
        saved_at = await _eventually(lambda: _crm_store(ui, f'''(async () => {{
            const pipeline = await store.getPipeline();
            return pipeline?.viewType === 'kanban' && pipeline.savedAt >= {started_at} && pipeline.savedAt;
        }})()'''), timeout=20, reason='The phone pipeline read did not reach the CRM store.')
        await asyncio.to_thread(_switch_lead, ui, 'stage')
        route, read_id, view, options, screen = CRM_PIPELINE_READ, None, 'kanban', {}, _CARD
    else:
        await asyncio.to_thread(ui.lead, 'stage')
        await asyncio.to_thread(_switch_view, ui, 'kanban')
        await asyncio.to_thread(ui.visible, _PIPELINE)
        route, read_id, view, options, screen = _READ_ROUTE, lead_id, 'form', {'resId': lead_id}, f'{_FORM} [name=name]'
    proxy.arm_read(route, read_id, reply=True)
    try:
        await asyncio.to_thread(ui.evaluate, f'''(() => {{
            void odoo.__WOWL_DEBUG__.root.env.services.action.switchView({json.dumps(view)}, {json.dumps(options)});
            return true;
        }})()''')
        held = await proxy.wait_for('held', route=route, lead_id=read_id)
        await asyncio.to_thread(ui.visible, screen)
        _require(not await asyncio.to_thread(ui.evaluate, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.isDegraded()'),
                 'The saved-data visibility check was not on a healthy link.')
        if viewport.touch:
            caption = await asyncio.to_thread(_saved_caption, ui, saved_at)
            try:
                await _f4_live(ui, caption)
            except EvidenceFailure as error:
                observed = await asyncio.to_thread(ui.text, _LIVE)
                raise EvidenceFailure(f'Expected the held pipeline to show {caption!r}, but saw {observed!r}.') from error
        else:
            _require(not await asyncio.to_thread(ui.evaluate, f'Boolean(document.querySelector({json.dumps(_F4_STATUS_SURFACES)}))'),
                     'Healthy desktop rendered new CRM offline UI while waiting for a reply.')
        _require(not any(event.request_id == held.request_id and event.kind == 'browser_delivery' for event in proxy.events),
                 'The held read already reached Chrome when the visibility check ran.')
        await asyncio.to_thread(target.chrome.screenshot, 'online-held-reply.png')
        proxy.release_read(route, read_id)
        await proxy.wait_for('browser_delivery', request_id=held.request_id, after=held.index)
        await asyncio.to_thread(ui.wait, f'!document.querySelector({json.dumps(_F4_STATUS_SURFACES)})')
        return {'held_reply': held.request_id, 'phone_age': viewport.touch, 'clear_after_reply': True}
    finally:
        proxy.disarm()
        proxy.cut()
        proxy.restore()


def _saved_caption(ui, stamp):
    return ui.evaluate(f'''(() => {{
        const when = luxon.DateTime.fromMillis({stamp});
        const time = [when.hour, when.minute].map(part => String(part).padStart(2, '0')).join(':');
        return when.hasSame(luxon.DateTime.now(), 'day') ? `Saved at ${{time}}` :
            `Saved ${{when.toLocaleString({{weekday: 'short'}})}} ${{time}}`;
    }})()''')


_F4_CASES = (
    ('pending-and-sending', _f4_backlog, MOBILE),
    ('desktop-review', lambda target: _f4_backlog(target, DESKTOP), DESKTOP),
    ('refused-review', _f4_refused, MOBILE),
    ('paused-session', _f4_paused, MOBILE),
    ('saved-online-phone', lambda target: _f4_saved_online(target, MOBILE), MOBILE),
    ('healthy-desktop', lambda target: _f4_saved_online(target, DESKTOP), DESKTOP),
)


_F7_MODES = ('root_menu_logout', 'scoped_logout', 'identity_logout', 'uncontrolled_page_logout', 'server_expiry')


async def _f7_end_session(mode, root, app, epoch):
    source = app if mode == 'scoped_logout' else root
    if mode == 'uncontrolled_page_logout':
        source = _Ui(root.target, DESKTOP, await asyncio.to_thread(root.chrome.new_tab))
        await asyncio.to_thread(root.chrome.configure_viewport, DESKTOP, target=source.tab)
        await asyncio.to_thread(source.open, '/web', '.o_web_client')
        await asyncio.to_thread(source.wait, f'''odoo.loader.modules.get('@web/core/offline/offline_scope')
            ?.getBoundOfflineOwner()?.epoch === {json.dumps(epoch)}''')
        _require(await asyncio.to_thread(source.evaluate, 'navigator.serviceWorker.controller === null'),
                 'The session-ending request must start on a page no worker controls.')
    if mode == 'server_expiry':
        uid = root.records['users'][root.records['action_owners']['default']]
        await _observe_server_expiry(root, 'f7-server-expiry', uid)
    elif mode == 'identity_logout':
        await asyncio.to_thread(source.evaluate, 'void odoo.__WOWL_DEBUG__.root.env.services.check_identity.checkIdentity()')
        await asyncio.to_thread(source.click, '.modal .btn-close')
    elif source.viewport.touch:
        await asyncio.to_thread(source.click, '.o_mobile_menu_toggle')
        await asyncio.to_thread(source.wait, f'''(() => {{
            const item = {source._find('.o_user_menu_mobile a', 'Log out')};
            const box = item?.getBoundingClientRect();
            return Boolean(box) && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === item;
        }})()''')
        await asyncio.to_thread(source.click, '.o_user_menu_mobile a', 'Log out')
    else:
        await asyncio.to_thread(source.click, '.o_user_menu')
        await asyncio.to_thread(source.click, '[data-menu=logout]')
    return source


async def _f7_logout(target, mode):
    _require(mode in _F7_MODES, 'Unknown session-ending fixture mode.')
    chrome = target.chrome
    root = _Ui(target, MOBILE)
    await asyncio.to_thread(root.login, root.records['action_owners']['default'], timeout=75)
    app = await _open_scoped(target, root)
    scoped = await _warm_worker(app, None, _SCOPE, refresh_pipeline=True)
    path = root.records['pipeline']
    boot = await _warm_worker(root, path, '/odoo', refresh_pipeline=True)
    epoch = boot['epoch']
    _require(scoped['epoch'] == epoch, 'The two populated caches must use the same owner epoch.')

    await asyncio.to_thread(root.lead, 'history')
    field = f'{_FORM} [name=name] :is(input, textarea)'
    await asyncio.to_thread(root.visible, field)
    title = await asyncio.to_thread(root.evaluate, f'{root._find(field)}.value')
    _require(title, 'The lead did not have a private fixture title.')
    await asyncio.to_thread(root.visible, '.o-mail-Message')
    await asyncio.to_thread(app.visible, _CARD)
    scoped_card = await asyncio.to_thread(app.text, _CARD)
    _require(scoped_card, 'The scoped tab did not display an owner card.')

    cache_names = {'/odoo': boot['cache'], _SCOPE: scoped['cache']}
    generations = {}
    for scope, tab in (('/odoo', root), (_SCOPE, app)):
        current = await asyncio.to_thread(chrome.boot_inputs, scope, target=tab.tab)
        _require(current and current['epoch'] == epoch and current['generation'],
                 f'The controlled page at {scope} lost its complete owner-bound generation before logout.')
        generations[scope] = current['generation']
    before = await asyncio.to_thread(chrome.storage_snapshot)
    populated = {
        scope: sorted({row['kind'] for row in before['caches']['entries'].get(name, ())
                       if row.get('epoch') == epoch and row.get('generation') == generations[scope]})
        for scope, name in cache_names.items()
    }
    _require(all({'boot', 'asset'} <= set(kinds) for kinds in populated.values())
             and await asyncio.to_thread(_controlled, root, '/odoo')
             and await asyncio.to_thread(_controlled, app, _SCOPE),
             'Both workers must hold their private boot manifest and assets and control their own page before logout.')
    start = len(await asyncio.to_thread(chrome.network_records))
    source = await _f7_end_session(mode, root, app, epoch)
    tabs = {'root': root, 'scoped': app}
    if source not in (root, app) and mode != 'server_expiry':
        tabs['uncontrolled'] = source
    dropped = {}
    for label, tab in tabs.items():
        await asyncio.to_thread(tab.visible, 'input[name=login]')
        marker = scoped_card if label == 'scoped' else title
        dropped[label] = await asyncio.to_thread(tab.evaluate, f'''(() => {{
            const store = window.odoo?.__WOWL_DEBUG__?.root?.env?.services?.['mail.store'];
            const messages = store ? [...store['mail.message'].records.values()] : [];
            return !document.querySelector({json.dumps(f'{_FORM}, {_PIPELINE}, .o-mail-Message, .o_crm_offline_review_entry')})
                && !document.body.innerText.includes({json.dumps(marker)})
                && !messages.some(message => message.thread?.model === 'crm.lead');
        }})()''')
    _require(all(dropped.values()), 'A signed-out tab retained an owner view, queue or in-memory mail store.')

    def ended():
        storage = chrome.storage_snapshot()
        journal = storage['indexeddb']['journal'] or {}
        owner = journal.get('owner') or {}
        caches = storage['caches']['entries']
        if not all(name in caches for name in cache_names.values()):
            return None
        remaining = {scope: sum(row.get('epoch') == epoch and row.get('kind') != 'retired'
                                for row in caches[name]) for scope, name in cache_names.items()}
        if (owner.get('epoch') == epoch and owner.get('state') == 'ended'
                and not any(remaining.values()) and not journal['boot']):
            return {'owner': owner, 'owned_cache_entries': remaining, 'remaining_worker_readiness': journal['boot']}
        return None

    retired = await _eventually(ended, timeout=20, reason='Both worker caches did not retire the ended epoch.')
    requests = await asyncio.to_thread(chrome.network_records, target_type='page', since=start)
    logout = [row for row in requests if row['method'] == 'POST' and row['url'].get('path') == '/web/session/logout']
    if mode == 'server_expiry':
        _require(not logout, 'Server expiry was masked by a separate logout POST.')
    else:
        _require(len(logout) == 1, 'The logout action did not send exactly one POST.')
        if mode == 'uncontrolled_page_logout':
            _require(logout[0].get('from_worker') is False, 'A worker handled the logout POST from the uncontrolled tab.')
    target.proxy.cut()
    try:
        start = len(await asyncio.to_thread(chrome.network_records))
        await _fallback(root, path)
        await _fallback(app, _SCOPE)
        responses = await asyncio.to_thread(chrome.network_records, target_type='page', since=start)
        neutral = {row['url'].get('path') for row in responses
                   if row.get('resource_type') == 'Document' and row.get('from_worker') and row.get('status') == 200}
        _require({path, _SCOPE} <= neutral, 'The neutral pages did not come from both real workers under the cut.')
    finally:
        target.proxy.restore()
    return retired | {'signed_out_tabs_without_owner_data': dropped, 'populated_scopes': populated,
                      'neutral_scopes': ['/odoo', _SCOPE], 'logout_post_observed': bool(logout)}


_F9_CLAIMED = 'crm-gate-crm-lead'


def _f9_queue(ui):
    return ui.evaluate('''Object.values(odoo.__WOWL_DEBUG__.root.env.services.offline.scheduledORM)
        .map(({key, value}) => ({key, model: value.model, method: value.method, ids: value.args[0],
                                 name: value.extras.displayName, error: value.extras.error ?? null}))''')


_F9_READ_PROBE = '''origin => {
    if (location.origin !== origin) return;
    const store = IDBObjectStore.prototype;
    const counts = new Map();
    const record = key => counts.set(key, (counts.get(key) ?? 0) + 1);
    window.__crmGateF9Reads = keys => ({
        document: performance.timeOrigin,
        counts: Object.fromEntries(Object.entries(keys).map(([model, key]) => [model, counts.get(key) ?? 0])),
    });
    for (const [method, keyMethod] of Object.entries({
        get: 'getKey', getAll: 'getAllKeys', getAllRecords: null, openCursor: null,
    })) {
        const read = store[method];
        if (!read) continue;
        const readKeys = store[keyMethod];
        store[method] = function (...args) {
            if (this.name !== 'orm-to-sync' || this.transaction.db.name !== 'offline') {
                return Reflect.apply(read, this, args);
            }
            const keys = readKeys && Reflect.apply(readKeys, this, args);
            const request = Reflect.apply(read, this, args);
            request.addEventListener('success', () => {
                if (keys) {
                    if (keys.error) return;
                    for (const key of method === 'get' ? [keys.result] : keys.result) record(key);
                } else if (method === 'getAllRecords') {
                    for (const row of request.result) record(row.primaryKey);
                } else if (request.result) {
                    record(request.result.primaryKey);
                }
            });
            return request;
        };
    }
}'''


def _f9_reads(ui, partner_key=None):
    keys = json.dumps({'crm.lead': _F9_CLAIMED, 'res.partner': partner_key})
    return ui.evaluate(f'window.__crmGateF9Reads?.({keys}) ?? null')


def _f9_claimed_not_read(reads):
    if any(sample and sample['counts']['crm.lead'] for sample in reads.values()):
        return False
    if (all(reads.values()) and len({sample['document'] for sample in reads.values()}) == 1
            and reads['refresh']['counts']['res.partner'] > reads['before_refresh']['counts']['res.partner']):
        return True
    return None


def _f9_legacy_table(chrome):
    legacy = chrome.storage_snapshot()['indexeddb']['legacy']
    _require(legacy is not None, 'The browser did not expose the existing offline queue table.')
    return legacy


def _f9_systray(ui):
    ui.click('.o_offline_systray')
    ui.visible('.o_offline_systray_content')
    listed = ui.evaluate('''(() => {
        const content = document.querySelector('.o_offline_systray_content');
        return {text: content.innerText, items: content.querySelectorAll('.o-dropdown-item, .dropdown-item').length};
    })()''')
    ui.key('Escape')
    return listed


def _f9_carries(value, marker):
    if value == marker:
        return True
    if isinstance(value, dict):
        return any(_f9_carries(item, marker) for item in value.values())
    if isinstance(value, list):
        return any(_f9_carries(item, marker) for item in value)
    return False


async def _f9_legacy(target):
    ui = _Ui(target, DESKTOP)
    observer, chrome, proxy = target.observer, target.chrome, target.proxy
    records = ui.records
    owner = records['action_owners']['default']
    lead, partner = records['leads']['stage'], records['partners']['sync']
    claimed, role = 'Offline Gate Legacy CRM Name', 'Offline Gate Legacy Partner Role'
    await asyncio.to_thread(ui.login, owner)
    await asyncio.to_thread(ui.open, f'/odoo/res.partner/{partner}', _FORM)
    before = await asyncio.to_thread(observer.business_snapshot, [lead], partner_ids=[partner])
    start = len(await asyncio.to_thread(chrome.network_records))
    wire_start = len(proxy.events)
    seeded = await asyncio.to_thread(chrome.seed_legacy_row, 'crm.lead', lead, name=claimed, uid=records['users'][owner],
                                     companies=records['companies'][:1])
    _require(seeded == {'observed': True, 'key': _F9_CLAIMED}, 'The claimed CRM legacy row was not injected.')
    source = f'({_F9_READ_PROBE})({json.dumps(chrome.origin)})'
    await asyncio.to_thread(chrome._page_call, 'Page.addScriptToEvaluateOnNewDocument', {'source': source}, ui.tab)
    await asyncio.to_thread(chrome.reload)
    await asyncio.to_thread(ui.visible, f'{_FORM} [name=function] input')
    await asyncio.to_thread(ui.wait, '''performance.now() > 5000 && navigator.serviceWorker.controller &&
        !odoo.__WOWL_DEBUG__.root.env.services.offline.syncingORM''')
    booted = {'queue': await asyncio.to_thread(_f9_queue, ui), 'table': await asyncio.to_thread(_f9_legacy_table, chrome)}
    reads = {'boot': await asyncio.to_thread(_f9_reads, ui)}
    _require(booted['queue'] == [] and booted['table'] == {'count': 1, 'fixture_keys': [_F9_CLAIMED]},
             'The deployed reader listed the claimed CRM row after loading the existing queue.')

    def queued_partner():
        return next((item for item in _f9_queue(ui) if item['model'] == 'res.partner'
                     and item['method'] == 'web_save' and item['ids'] == [partner]), None)

    await asyncio.to_thread(ui.edit, f'{_FORM} [name=function] input', role)
    proxy.cut()
    try:
        await asyncio.to_thread(ui.click, _SAVE)
        queued = await _eventually(queued_partner, timeout=20,
                                   reason='The partner save was not queued in the existing offline table.')
        partner_key = queued['key']
        reads['before_refresh'] = await asyncio.to_thread(_f9_reads, ui, partner_key)
        await asyncio.to_thread(ui.evaluate, 'odoo.__WOWL_DEBUG__.root.env.services.offline._updateScheduledORMList()')
        reads['refresh'] = await asyncio.to_thread(_f9_reads, ui, partner_key)
        queue = await asyncio.to_thread(_f9_queue, ui)
        await asyncio.to_thread(ui.visible, '.o_offline_systray', 'Working offline')
        offline = {'queue': queue, 'table': await asyncio.to_thread(_f9_legacy_table, chrome),
                   'systray': await asyncio.to_thread(_f9_systray, ui)}
        await asyncio.to_thread(chrome.screenshot, 'f9-systray-offline.png')
        restored = len(await asyncio.to_thread(chrome.network_records))
    finally:
        proxy.restore()
    _require(len(queue) == 1, 'The queue did not hold exactly one partner save.')
    row = queue[0]
    _require((row['model'], row['method'], row['ids'], row['error']) == ('res.partner', 'web_save', [partner], None)
             and offline['table'] == {'count': 2, 'fixture_keys': [_F9_CLAIMED]},
             'The queue did not hold exactly the partner save beside the injected CRM row.')
    _require(row['name'] in offline['systray']['text'] and claimed not in offline['systray']['text']
             and offline['systray']['items'] == 1, 'The systray did not list only the partner save.')

    def partner_synced():
        current = observer.business_snapshot([lead], partner_ids=[partner])
        return current if current['rows']['res_partner'][0]['function'] == role else None
    after = await _eventually(partner_synced, timeout=drain_window(PLANNED_OUTAGE),
                              reason='The partner save did not replay on reconnect.')
    await _eventually(lambda: not _f9_queue(ui), timeout=20, reason='The synced partner save stayed in the queue.')
    remaining = await asyncio.to_thread(_f9_legacy_table, chrome)
    requests = await asyncio.to_thread(chrome.network_records, since=start, target_type='page')
    partner_route = '/web/dataset/call_kw/res.partner/web_save'
    claimed_routes = ('/web/dataset/call_kw/crm.lead/write', '/crm/offline/call_kw/crm.lead/write')
    replays = [entry for entry in await asyncio.to_thread(chrome.network_records, since=restored, target_type='page')
               if entry['url'].get('path') == partner_route]
    claimed_requests = [entry['url'] for entry in requests if entry['url'].get('path') in claimed_routes
                        or _f9_carries(entry.get('post'), _key_digest(claimed))]
    forwarded = [event.route for event in proxy.events[wire_start:] if event.kind == 'forwarded'
                 and event.route in (partner_route, *claimed_routes)]
    reads['reconnect'] = await asyncio.to_thread(_f9_reads, ui, partner_key)
    checks = {
        'claimed_not_listed': (not any(item['model'] == 'crm.lead' for item in booted['queue'] + queue)
                               and claimed not in offline['systray']['text']),
        'claimed_not_read': _f9_claimed_not_read(reads),
        'claimed_not_sent': not claimed_requests and not any(route in claimed_routes for route in forwarded)
                            and after['rows']['crm_lead'] == before['rows']['crm_lead'],
        'other_model_listed': row['name'] in offline['systray']['text'] and offline['systray']['items'] == 1,
        'other_model_synced': forwarded == [partner_route] and len(replays) == 1
                              and 'offline' not in replays[0]['post']['value'].get('params', {}),
        'legacy_queue_after_replay': remaining == {'count': 1, 'fixture_keys': [_F9_CLAIMED]},
    }
    evidence = {'booted': booted, 'offline': offline, 'remaining': remaining, 'replays': replays, 'native_reads': reads,
                'claimed_requests': claimed_requests, 'forwarded_legacy_writes': forwarded, 'observations': checks}
    evidence_file = target.directory / 'f9-legacy.json'
    evidence_file.write_text(json.dumps(evidence, default=str, indent=2) + '\n')
    return {'observations': checks, 'evidence_file': str(evidence_file)}


_SECONDARY_PROOFS = {
    'S1': ('two_real_sessions', 'allowed_salesperson', 'before_and_during_dispatch', 'per_field_merge',
           'stale_augmented_values_removed', 'tracking_both_authors', 'no_prompt', 'one_commit_each'),
    'S2': ('fifty_mixed_entries', 'two_browser_kills', 'ordered_once_after_each_kill', 'migration_creation_interrupted',
           'old_cache_deletion_interrupted', 'crm_legacy_untouched', 'other_model_baseline_fate', 'mixed_tab_recorded',
           'twenty_pending_before_upgrade', 'active_module_work_observed', 'persisted_schema_state_hash',
           'no_early_apply', 'updated_hash_ready', 'ordered_once_after_upgrade'),
}
_FURTHER_PROOFS = {
    'F5': ('tour_passed_375x667', 'tour_passed_412x915', 'trusted_touch', 'no_horizontal_overflow', 'touch_targets'),
    'F8': ('pinned_404', 'pre_update_not_ready', 'hash_changed', 'unknown_protocol', 'no_unkeyed_fallback',
           'no_effect_before_ready', 'same_key_eventually_applied'),
    'F9': ('claimed_not_listed', 'claimed_not_read', 'claimed_not_sent', 'other_model_listed', 'other_model_synced',
           'legacy_queue_after_replay'),
}


async def _s4_thread(call, *args, **kwargs):
    return await _finish_task(asyncio.create_task(asyncio.to_thread(call, *args, **kwargs)))


def _s4_open(ui, path, selector, *, text=None):
    navigation = ui.chrome.navigate(path)
    _require(navigation['loaded'] is not False, 'Chrome did not receive the offline navigation.')
    return ui.chrome.wait_for(f'''(() => {{
        const node = {ui._find(selector, text)};
        if (node && document.documentElement.hasAttribute('data-odoo-offline-epoch')) {{
            return {{navigation_ms: performance.now(), path: location.pathname}};
        }}
    }})()''', timeout=S4_BATCH_SETUP_SECONDS)


def _s4_online(ui, path, selector):
    navigation = ui.chrome.navigate(path)
    _require(navigation['loaded'] is not False, 'Chrome did not receive the online setup navigation.')
    ui.chrome.wait_for(f'''location.pathname === {json.dumps(path)} && Boolean({ui._find(selector)}) &&
        !document.documentElement.hasAttribute('data-odoo-offline-epoch')''', timeout=S4_BATCH_SETUP_SECONDS)


_S4_LABEL_PROBE = r'''((save, status) => {
    const readLabels = () => {
        const labels = {visible: [], offscreen: [], hidden: []};
        for (const node of document.querySelectorAll(status)) {
            const text = node.textContent.trim();
            const variant = /^Waiting to send: .+/.test(text) ? 'fields'
                : text === '1 change waiting to send' ? 'queue'
                : /^Sending [\d,]+ of [\d,]+$/.test(text) ? 'sending'
                : text === 'Waiting for the connection.' ? 'connection' : null;
            if (!variant) continue;
            const rendered = node.checkVisibility({visibilityProperty: true, opacityProperty: true,
                                                    contentVisibilityAuto: true});
            const withinViewport = rendered && [...node.getClientRects()].some(rect =>
                rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
                rect.left < innerWidth && rect.top < innerHeight);
            const group = labels[withinViewport ? 'visible' : rendered ? 'offscreen' : 'hidden'];
            if (!group.includes(variant)) group.push(variant);
        }
        return labels;
    };
    const waiting = ({visible}) => visible.find(variant => variant === 'fields' || variant === 'queue');
    const evidence = {trusted_save: false, initial: readLabels(), transitions: []};
    const sample = window.__crmGateLabelSample = {evidence};
    if (waiting(evidence.initial)) return false;
    const control = new AbortController();
    let watcher, frame;
    sample.stop = () => {
        control.abort();
        watcher?.disconnect();
        cancelAnimationFrame(frame);
    };
    window.addEventListener('click', event => {
        if (!event.isTrusted || !event.target.closest(save) || evidence.trusted_save) return;
        evidence.trusted_save = true;
        let previous = JSON.stringify(evidence.initial);
        const measure = () => {
            if (frame !== undefined) return;
            frame = requestAnimationFrame(() => {
                frame = undefined;
                const labels = readLabels();
                const ms = performance.now() - event.timeStamp;
                const state = JSON.stringify(labels);
                if (previous !== state) {
                    previous = state;
                    if (evidence.transitions.length < 32) evidence.transitions.push({ms, ...labels});
                    else evidence.transitions_truncated = true;
                }
                const label = waiting(labels);
                if (label) {
                    sample.result = {ms, label};
                    sample.stop();
                }
            });
        };
        watcher = new MutationObserver(measure);
        watcher.observe(document.body, {subtree: true, childList: true, characterData: true, attributes: true});
        window.addEventListener('scroll', measure, {capture: true, passive: true, signal: control.signal});
        window.addEventListener('resize', measure, {passive: true, signal: control.signal});
        measure();
    }, {capture: true, signal: control.signal});
    return true;
})'''


def _s4_save(ui, lead, value, observation):
    field = f'{_FORM} [name=expected_revenue] input:not(:disabled):not([readonly])'
    save = f'{_SAVE}:not(:disabled)'
    root = _model_root(False)
    observation['stage'] = 'prepare_save'
    try:
        ui.wait(f'''(() => {{
            const record = {root};
            const crm = record?.model.crmOffline;
            return record?.resId === {lead} && !crm?.state.checking && !crm?.state.awaitingScope &&
                Boolean(crm?.offline.getKeyedIntakeReadiness('crm', crm.isDegraded())?.ready && {ui._find(field)});
        }})()''')
        ui.edit(field, str(value), hit_test=True)
        ui.wait(f'''(() => {{
            const record = {root};
            return record?.resId === {lead} && record._getChanges().expected_revenue === {value} &&
                Boolean({ui._find(save)});
        }})()''')
    except TimeoutError as error:
        message = 'The saved lead did not reach an editable, ready Save state.'
        raise EvidenceUnavailable(message) from error

    observation['stage'] = 'observe_save'
    try:
        armed = ui.evaluate(f'{_S4_LABEL_PROBE}({json.dumps(save)}, {json.dumps(f"{_LIVE} > span")})')
        _require(armed, 'A waiting label was already visible before the timed Save.')
        ui.choose(save)
        return ui.wait('window.__crmGateLabelSample?.result')
    except TimeoutError as error:
        message = 'No visible waiting label was sampled after arming the Save probe.'
        raise EvidenceUnavailable(message) from error
    finally:
        observation['browser_sample_available'] = False
        with suppress(DevToolsError, OSError, TimeoutError):
            snapshot = ui.evaluate('''(() => {
                const sample = window.__crmGateLabelSample;
                sample?.stop?.();
                delete window.__crmGateLabelSample;
                return sample?.evidence;
            })()''')
            if snapshot is not None:
                observation.update(snapshot, browser_sample_available=True)


_S4_INTAKE_STATE = '''(crm => {
    const degraded = crm.isDegraded();
    const {checking, awaitingScope, pauseReason} = crm.state;
    return {
        degraded, owner_active: crm.ownerActive, checking, awaiting_scope: awaitingScope,
        scope_blocked: crm.requiresNetworkRead(), scope_reason: crm.state.scopeReason || null,
        guard_ready: Boolean(crm.offline.getKeyedReadiness('crm')?.ready),
        intake_ready: Boolean(crm.offline.getKeyedIntakeReadiness('crm', degraded)?.ready),
        guard_hold: crm.offline.hasKeyedGuardHold('crm'),
        pause_reason: crm.offline.getKeyedPauseReason('crm') ?? pauseReason ?? null,
    };
})'''


def _s4_intake(ui, lead, start, count):
    return ui.evaluate(f'''(async () => {{
        const {{ CRM_OFFLINE_HANDLER }} = odoo.loader.modules.get('@crm/offline/crm_offline_operations');
        const {{ CRM_OFFLINE_STATUS }} = odoo.loader.modules.get('@crm/offline/crm_offline_capabilities');
        const {{ user }} = odoo.loader.modules.get('@web/core/user');
        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        const readState = {_S4_INTAKE_STATE};
        const revalidating = state => state.owner_active && !state.pause_reason &&
            (state.checking || state.awaiting_scope || !state.intake_ready);
        let accepted = 0;
        for (let value = {start}; value < {start + count}; value++) {{
            const state = readState(crm);
            if (revalidating(state)) return {{accepted, deferred: state}};
            const op = {{kind: 'call_kw', params: {{model: 'crm.lead', method: 'web_save',
                args: [[{lead}], {{expected_revenue: value}}],
                kwargs: {{context: user.context, specification: {{}}}}}}}};
            const {{status, reason, policy}} = crm.getWriteDecision(op, {{degraded: state.degraded}});
            if (status !== CRM_OFFLINE_STATUS.PROTECTED_WRITE) {{
                return {{accepted, refusal: {{reason: reason ?? status, state}}}};
            }}
            let committed = false;
            const answer = await crm.offline.submit(CRM_OFFLINE_HANDLER, {{
                ...op, policy, ...(state.degraded && {{intake: 'offline'}}),
                onQueued: () => {{ committed = true; }},
            }});
            if (!answer.queued || !committed) {{
                const after = readState(crm);
                const reason = answer.error?.code ?? (answer.refused ? 'refused' : 'not_queued');
                if (answer.refused && revalidating(after)) return {{accepted, deferred: {{...after, reason}}}};
                return {{accepted, refusal: {{reason, state: after}}}};
            }}
            accepted++;
        }}
        return {{accepted}};
    }})()''')


async def _s4_prepare_batch(ui, lead, first_value, entries, evidence):
    offset = 1
    deadline = monotonic() + S4_BATCH_SETUP_SECONDS
    evidence.update(additional_intakes=0, deferred_intake_batches=0)
    while offset < entries and monotonic() < deadline:
        count = min(20, entries - offset)
        batch = await _s4_thread(_s4_intake, ui, lead, first_value + offset, count)
        offset += batch['accepted']
        evidence['additional_intakes'] = offset - 1
        if state := batch.get('deferred'):
            evidence['deferred_intake_batches'] += 1
            evidence['last_intake_pause'] = state
            await asyncio.sleep(.2)
        elif batch['accepted'] != count:
            evidence['intake_refusal'] = batch['refusal']
            break


async def _s4_healthy_batch(ui, proxy, path, lead, first_value, entries, profile, options, evidence):
    state_expression = f'{_S4_INTAKE_STATE}(odoo.__WOWL_DEBUG__.root.env.crmOffline)'
    recovery = evidence['batch_setup_recovery'] = {'before': await _s4_thread(ui.evaluate, state_expression)}
    if profile == 'weak':
        proxy.clear_shape()
    async with _s4_link_phase(proxy, 'healthy', {}, evidence, 'batch_setup'):
        await _s4_thread(ui.chrome.relaunch)
        await _s4_thread(_s4_online, ui, f'{path}/{lead}', _FORM)
        recovery['ready'] = await _s4_thread(ui.wait, f'''(() => {{
            const state = {state_expression};
            if (state.owner_active && !state.degraded && !state.checking && !state.awaiting_scope &&
                state.intake_ready) return state;
        }})()''', timeout=S4_BATCH_SETUP_SECONDS)
        await _s4_prepare_batch(ui, lead, first_value, entries, evidence)
    if profile == 'weak':
        proxy.shape(**{key: value for key, value in options.items() if key != 'duration'})


async def _s4_transport(proxy, profile, options):
    if profile == 'flapping':
        await proxy.flap(**options)
    else:
        await asyncio.sleep(options['duration'])
        proxy.restore()


async def _s4_drain(target, entries, window, evidence, *, since):
    proxy, chrome, observer = target.proxy, target.chrome, target.observer
    keys = [entry['key'] for entry in entries]
    restore = (await proxy.wait_for('restored', after=since, timeout=window)).timestamp
    deadline = restore + window
    evidence.update(first_restore=restore, deadline=deadline, committed_by_deadline=0, drained_entries=0)
    rows = []
    while monotonic() <= deadline + S4_LATE_OBSERVATION_SECONDS:
        rows = await _s4_thread(observer.ledger, keys=keys)
        if monotonic() <= deadline:
            evidence['committed_by_deadline'] = len(rows)
        if len(rows) == len(keys):
            journal = await _s4_thread(_journal, chrome)
            evidence['remaining_entries'] = len(journal['queue'])
            if not journal['queue']:
                evidence.update(drain_seconds=monotonic() - restore, drained_entries=len(rows))
                return rows
        await asyncio.sleep(.2)
    journal = await _s4_thread(_journal, chrome)
    evidence['remaining_entries'] = len(journal['queue'])
    evidence['remaining_states'] = dict(Counter(row['state'] for row in journal['queue']))
    return rows


@asynccontextmanager
async def _s4_capture(chrome, evidence, key, *, name=None, navigation=False):
    workloads = evidence.get('workloads')
    if workloads is None:
        yield
        return

    def unavailable(step, error):
        return {'workload': {'name': name or key, 'observed': False, 'long_tasks': None,
                             'reason': f'Chrome could not {step} the workload capture ({type(error).__name__}).'}}

    try:
        workload = await _s4_thread(chrome.start_workload, name or key, navigation=navigation)
    except (DevToolsError, OSError, TimeoutError) as error:
        workloads[key] = unavailable('start', error)
        yield
        return
    completed = False
    try:
        yield
        completed = True
    finally:
        try:
            sample = {'workload': await _s4_thread(chrome.finish_workload, workload)}
        except (DevToolsError, OSError, TimeoutError, ValueError) as error:
            sample = unavailable('finish', error)
        if not completed and sample['workload']['observed']:
            sample['workload'].update(observed=False, reason='The workload ended before its action completed.')
        workloads[key] = sample


async def _s4_replay(target, queued, profile, options, window, evidence, *, release_intake):
    proxy, chrome = target.proxy, target.chrome
    async with _s4_link_phase(proxy, profile, options, evidence, 'drain', schedule_flaps=False) as since:
        schedule = None
        try:
            async with _s4_capture(chrome, evidence, 'drain'):
                proxy.cut()
                release_intake()
                schedule = asyncio.create_task(_s4_transport(proxy, profile, options))
                rows = await _s4_drain(target, queued, window, evidence, since=since)
            await schedule
            if profile == 'flapping':
                events = proxy.events[since:]
                _require(sum(event.kind == 'restored' for event in events) >= 2, 'The drain link did not flap.')
            return rows
        finally:
            if schedule is not None and not schedule.done():
                schedule.cancel()
                await asyncio.gather(schedule, return_exceptions=True)


@asynccontextmanager
async def _s4_link_phase(proxy, profile, options, evidence, name, *, schedule_flaps=True):
    since, before = len(proxy.events), proxy.shape_stats()
    started = monotonic()
    schedule = None
    try:
        if profile == 'cut' and name != 'drain':
            proxy.cut()
        elif profile == 'flapping' and schedule_flaps:
            active = asyncio.Event()
            schedule = asyncio.create_task(proxy.flap(None, seed=options['seed'], started=active))
            await active.wait()
        yield since
    finally:
        ended = monotonic()
        events = proxy.events[since:]
        evidence['phases'][name] = {
            'profile': profile, 'started': started, 'ended': ended, 'seconds': ended - started,
            'events': dict(Counter(event.kind for event in events)),
            'link_changes': [{'event': event.kind, 'at': event.timestamp, 'parameters': event.detail}
                             for event in events if event.kind in ('cut', 'restored', 'flap')],
            'shape': {direction: {key: value - before.get(direction, {}).get(key, 0) for key, value in lane.items()}
                      for direction, lane in proxy.shape_stats().items()},
        }
        if schedule is not None:
            schedule.cancel()
            await asyncio.gather(schedule, return_exceptions=True)
        proxy.restore()


async def _s4_lead(ui, proxy, path, lead, profile, options, evidence):
    label = ui.records['selectors']['history']
    title = f'{_CARD} .fw-bold.fs-5'
    await _s4_thread(ui.evaluate, f'''window.addEventListener('click', event => {{
        if (event.isTrusted && event.target.closest({json.dumps(title)})?.textContent.trim() === {json.dumps(label)}) {{
            window.__crmGateLeadStart = event.timeStamp;
        }}
    }}, {{capture: true, once: true}})''')
    source = 'disk' if profile == 'cut' else 'network'
    async with _s4_link_phase(proxy, profile, options, evidence, 'lead') as since:
        async with _s4_capture(ui.chrome, evidence, 'lead', name='saved_lead'):
            await _s4_thread(ui._choose_node, ui._find(title, label))
            evidence['lead_details_ms'] = await _s4_thread(ui.wait, f'''(() => {{
                const field = {ui._find(f'{_FORM} [name=name]')};
                const value = field?.querySelector('input,textarea')?.value ?? field?.textContent;
                const crm = window.odoo?.__WOWL_DEBUG__?.root?.env?.crmOffline;
                const offline = document.documentElement.hasAttribute('data-odoo-offline-epoch');
                const provenance = crm?.loads.get('view')?.network ? 'network' : offline ? 'disk' : null;
                if (value?.trim() === {json.dumps(label)} && location.pathname === {json.dumps(f'{path}/{lead}')} &&
                    provenance === {json.dumps(source)} && window.__crmGateLeadStart !== undefined) {{
                    return {{ms: performance.now() - window.__crmGateLeadStart, source: provenance}};
                }}
            }})()''')
            history = (ui._find('.o_crm_offline_history_age', 'Saved') if profile == 'cut'
                       else ui._find('.o-mail-Message', 'Fixture note'))
            latency = await _s4_thread(ui.wait, f'''(() => {{
                if ({history}) return {{ms: performance.now() - window.__crmGateLeadStart}};
            }})()''')
            delivered = {event.route for event in proxy.events[since:]
                         if event.kind == 'browser_delivery' and event.status == 200}
            evidence['lead_provenance'] = {'source': source, 'lead_read': '/web/dataset/call_kw/crm.lead/web_read' in delivered,
                                           'history_read': '/mail/store' in delivered}
            _require(profile == 'cut' or all(evidence['lead_provenance'][key] for key in ('lead_read', 'history_read')),
                     'The proxy did not deliver the lead and history reads during the online profile.')
            evidence.update(lead_ms=latency['ms'], saved_lead=True)
    return {}


async def _s4_cold_pipeline(ui, proxy, path, evidence):
    # Reading response bodies copies bundles on Chrome's throttled main thread.
    ui.chrome.response_body_filter = lambda _row: False
    await _s4_thread(ui.chrome.close)
    async with _s4_link_phase(proxy, 'cut', {}, evidence, 'pipeline'):
        launch_started = monotonic()
        await _s4_thread(ui.chrome.start)
        # Inspector stacks force V8 to reparse the bundle for source positions.
        await _s4_thread(ui.chrome._page_call, 'Runtime.setMaxCallStackSizeToCapture', {'size': 0})
        launch_seconds = monotonic() - launch_started
        async with _s4_capture(ui.chrome, evidence, 'pipeline', navigation=True):
            navigation_started = monotonic()
            evidence['pipeline'] = await _s4_thread(_s4_open, ui, path, _CARD, text='Offline Gate')
            navigation_seconds = monotonic() - navigation_started
            evidence['pipeline_ms'] = (launch_seconds + navigation_seconds) * 1000
            evidence['cold_launch'] = await _s4_thread(_controlled, ui, '/odoo')
    return {}


async def _s4_workload(target, profile, options, viewport, leads, entries, window, evidence):
    chrome, proxy = target.chrome, target.proxy
    ui = _Ui(target, viewport)
    path = '/odoo/crm'
    lead = ui.records['leads']['history']
    first_value = 100_000
    label_probe = evidence['label_probe'] = {'stage': 'not_armed', 'browser_sample_available': False}
    evidence.update(lead_count=target.database.evidence['snapshot']['leads'], stage='login')
    await _s4_thread(ui.login, ui.records['action_owners']['default'], redirect=path)

    async def warm():
        await _s4_thread(_s4_online, ui, f'{path}/{lead}', _FORM)
        await _s4_thread(ui.visible, '.o-mail-Message', 'Fixture note')
        evidence['lead_saved_at'] = await _s4_thread(ui.wait, f'''(async () => {{
            const store = await odoo.__WOWL_DEBUG__.root.env.crmOffline.getStore();
            const saved = await store?.getLead({lead});
            return saved && await store.getHistory({lead}) && saved.savedAt;
        }})()''')
        boot = evidence['boot'] = await _warm_worker(ui, path, '/odoo', refresh_pipeline=True)
        _require(boot['view'] == 'kanban' and boot['pipeline_saved_at'] >= evidence['lead_saved_at'],
                 'The performance profile did not persist the final warmed kanban.')
        evidence['pipeline_extent'] = await _s4_thread(ui.wait, '''(async () => {
            const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
            const saved = await (await crm.getStore())?.getPipeline();
            const columns = saved?.extent.columns;
            if (columns?.length) return columns.map(({count, loadedCount}) => ({count, loadedCount}));
        })()''')
        _require(sum(column['count'] for column in evidence['pipeline_extent']) >= leads * .9,
                 'The rep’s saved pipeline did not contain the large fixture.')
        return {}

    evidence['stage'] = 'verify persisted cold-launch inputs'
    evidence['cold_setup'] = await _collect(warm)
    evidence['stage'] = 'cold pipeline'
    evidence['cold_pipeline'] = await _collect(lambda: _s4_cold_pipeline(ui, proxy, path, evidence))
    evidence['stage'] = 'open saved lead'
    if profile != 'cut':
        await _s4_thread(_s4_online, ui, path, _CARD)
        if profile == 'weak':
            proxy.shape(**{key: value for key, value in options.items() if key != 'duration'})
    if profile != 'cut' or _verdict(evidence['cold_pipeline']) == PASS:
        evidence['lead_check'] = await _collect(lambda: _s4_lead(ui, proxy, path, lead, profile, options, evidence))
    else:
        evidence['lead_check'] = _result(NOT_RUN, 'The offline pipeline did not render.')

    evidence['stage'] = 'verify intake session'
    if profile == 'cut' or _verdict(evidence['lead_check']) != PASS:
        await _s4_thread(_s4_online, ui, f'{path}/{lead}', _FORM)
    await _s4_thread(ui.ready, timeout=S4_BATCH_SETUP_SECONDS)
    before = await _s4_thread(target.observer.business_snapshot, [lead])

    async def pending_label():
        sample = await _s4_thread(_s4_save, ui, lead, first_value, label_probe)
        evidence['label_ms'] = sample['ms']
        return {'label': sample['label']}

    evidence['stage'] = 'intake'
    with ExitStack() as intake_fence:
        intake_fence.enter_context(proxy.fence_guarded())
        async with _s4_link_phase(proxy, profile, options, evidence, 'intake') as since:
            if profile == 'cut':
                await _s4_thread(ui.go_degraded)
            async with _s4_capture(chrome, evidence, 'intake'):
                _require(not (await _s4_thread(_journal, chrome))['queue'], 'The timed Save started with pending work.')
                evidence['label_check'] = await _collect(pending_label)
                if 'label_ms' in evidence:
                    evidence['label_check'].update(_s4_timing(evidence, 'label_ms'))
                first = (await _s4_thread(_journal, chrome))['queue']
                label_probe['journal_states_after_sample'] = dict(Counter(row['state'] for row in first))
                fenced = [event for event in proxy.events[since:] if event.kind == 'intake_fenced']
                label_probe['fence'] = {
                    'transport_copies': dict(Counter(event.detail for event in fenced)),
                    'logical_attempts': len({(event.op, event.rpc_id, event.span_id) for event in fenced}),
                }
                _require(len(first) == 1 and first[0]['state'] == 'pending', 'The timed edit did not remain pending.')
                if profile == 'cut':
                    await _s4_prepare_batch(ui, lead, first_value, entries, evidence)
        if profile != 'cut':
            evidence['stage'] = 'untimed batch setup'
            await _s4_healthy_batch(ui, proxy, path, lead, first_value, entries, profile, options, evidence)
        queued = sorted((await _s4_thread(_journal, chrome))['queue'], key=lambda row: row['seq'])
        keys = _keys(queued)
        evidence['pending_entries'] = len(queued)
        _require(evidence['additional_intakes'] == entries - 1 and len(keys) == len(queued) == entries
                 and all(row['state'] == 'pending' for row in queued) and first[0]['key'] in keys,
                 'The browser did not durably queue every CRM edit before drain.')
        _require(not await _s4_thread(target.observer.ledger, keys=keys), 'An intake edit committed before drain.')
        evidence['queue'] = [row | {'key': _key_digest(row['key'])} for row in queued]
        writes = {'/web/dataset/call_kw/crm.lead/web_save', '/crm/offline/call_kw/crm.lead/web_save'}
        _require(not any(event.kind == 'forwarded' and event.route in writes for event in proxy.events[since:]),
                 'An intake write reached the upstream before drain.')

        evidence['stage'] = 'automatic drain'
        rows = await _s4_replay(target, queued, profile, options, window, evidence, release_intake=intake_fence.close)
    after = await _s4_thread(target.observer.business_snapshot, [lead])
    delta = after['counts']['tracking_values'] - before['counts']['tracking_values']
    final_value = after['rows']['crm_lead'][0]['expected_revenue']
    evidence.update(tracking_values=delta, final_expected_revenue=final_value,
                    committed_keys=[_key_digest(row['key']) for row in rows],
                    committed_outcomes=dict(Counter(row['outcome'] for row in rows)))
    evidence['automatic_drain'] = (evidence['drained_entries'] == entries == delta
                                   and final_value == first_value + entries - 1)
    if len(rows) == entries:
        _check_order(queued, rows)


def _s4_long_tasks(workloads):
    ceiling = PERFORMANCE_TARGETS['long_task_ms']
    coverage = {}
    confirmed, observed = [], []
    for phase in ('pipeline', 'lead', 'intake', 'drain'):
        sample = workloads.get(phase, {}).get('workload', {})
        tasks = sample.get('long_tasks')
        captured = sample.get('observed') is True and tasks is not None
        phase_coverage = coverage[phase] = {'observed_tasks': None, 'capture_complete': captured,
                                            'attribution_complete': False}
        if tasks is None:
            continue
        matched, unmatched = [], []
        for task in tasks:
            bucket = matched if task['attribution'] == 'crm_offline_script_observed' else unmatched
            bucket.append(task['duration'])
        confirmed.extend(matched)
        observed.extend(matched + unmatched)
        phase_coverage.update(observed_tasks=len(tasks), confirmed_tasks=len(matched),
                              unattributed_tasks=len(unmatched), longest_unattributed_ms=max(unmatched, default=None),
                              unattributed_over_target=sum(duration > ceiling for duration in unmatched),
                              attribution_complete=captured and not unmatched)
    complete = all(phase['attribution_complete'] for phase in coverage.values())
    captured = all(phase['capture_complete'] for phase in coverage.values())
    return {'long_task_ms': max(confirmed, default=0 if complete else None),
            'long_task_upper_bound_ms': max(observed, default=0) if captured else None,
            'long_task_attribution_complete': complete, 'long_task_coverage': coverage}


def _s4_link_measured(profile, phases):
    if not {'pipeline', 'lead', 'intake', 'drain'} <= phases.keys():
        return False
    pipelines = phases['pipeline']['events']
    if not pipelines.get('cut') or pipelines.get('forwarded'):
        return False
    lead, intake, drain = (phases[name] for name in ('lead', 'intake', 'drain'))
    if profile == 'weak':
        return (all(phase['shape'].get('up', {}).get('propagated_bytes', 0) > 0 for phase in (lead, intake, drain))
                and all(phase['shape'].get('down', {}).get('propagated_bytes', 0) > 0 for phase in (lead, drain))
                and intake['events'].get('intake_fenced', 0) > 0 and drain['events'].get('restored', 0) == 1)
    if profile == 'flapping':
        return (all(phase['events'].get('flap', 0) == 1 for phase in (lead, intake, drain))
                and drain['events'].get('restored', 0) >= 2)
    return all(phase['events'].get('cut', 0) == 1 and not phase['events'].get('forwarded') for phase in (lead, intake)) \
        and drain['events'].get('restored', 0) == 1


async def measure_s4_profile(target, *, profile, options, viewport, leads, entries, window, workloads=None):
    evidence = {'profile': profile, 'options': options, 'viewport': asdict(viewport), 'planned_leads': leads,
                'planned_entries': entries, 'drain_window_seconds': window, 'phases': {}}
    if workloads is not None:
        evidence['workloads'] = workloads

    async def run():
        await _s4_workload(target, profile, options, viewport, leads, entries, window, evidence)
        return {}

    with target.chrome.measure_memory() as memory:
        evidence['driver'] = await _collect(run)
        if _verdict(evidence['driver']) != PASS and target.chrome.process is not None:
            with suppress(DevToolsError, OSError, TimeoutError):
                evidence['screen'] = await _s4_thread(target.chrome.evaluate, f'''(() => {{
                    const crm = window.odoo?.__WOWL_DEBUG__?.root?.env?.crmOffline;
                    return {{...(crm && {_S4_INTAKE_STATE}(crm)), phone: crm?.isPhoneOrApp(),
                        pipeline: Boolean(document.querySelector({json.dumps(_PIPELINE)})),
                        form: Boolean(document.querySelector({json.dumps(_FORM)})),
                        helper: Boolean(document.querySelector('.o_crm_offline_helper')),
                        status: Boolean(document.querySelector({json.dumps(_LIVE)}))}};
                }})()''')
    evidence['memory'] = memory
    evidence['real_proxy'] = _s4_link_measured(profile, evidence['phases'])
    if memory['observed']:
        evidence['browser_peak_rss_bytes'] = memory['peak_rss_bytes']
    return evidence


def s4_parameters():
    return {
        name: {
            'options': options.copy(),
            'drain_window_seconds': drain_window(options['duration']),
            'batch_setup_seconds': S4_BATCH_SETUP_SECONDS,
            'late_observation_seconds': S4_LATE_OBSERVATION_SECONDS,
            **({'serial_rtt_floor_seconds': S4_ENTRIES * options['rtt_ms'] / 1000} if 'rtt_ms' in options else {}),
        }
        for name, options in S4_PROFILES.items()
    }


def _s4_timing(evidence, key):
    ceiling = PERFORMANCE_TARGETS[key]
    value = evidence.get(key)
    if key == 'long_task_ms':
        upper = evidence.get('long_task_upper_bound_ms')
        if value is not None and value > ceiling:
            status = _result(FAIL, 'A task with observed CRM offline code exceeded the target.')
        elif upper is not None and upper <= ceiling:
            status = _result(PASS, 'No renderer task exceeded the target, including tasks with unknown attribution.')
        elif upper is None:
            status = _result(UNVERIFIED, 'At least one workload lacks a complete renderer task trace.')
        else:
            status = _result(UNVERIFIED, 'A renderer task exceeded the target without confirmed CRM offline attribution.')
        return status | {'value': value, 'upper_bound': upper, 'target': ceiling}
    if type(value) not in (int, float):
        status = _result(UNVERIFIED, 'No measurement was captured.')
    else:
        status = _result(PASS if 0 <= value < ceiling else FAIL)
    return status | {'value': value, 'target': ceiling}


def _s4_metrics(evidence, window):
    checks = {key: _s4_timing(evidence, key) for key in PERFORMANCE_TARGETS}
    seconds = evidence.get('drain_seconds')
    checks['drain'] = _result(PASS if evidence.get('automatic_drain') is True
                             and evidence.get('drained_entries') == S4_ENTRIES
                             and seconds is not None and 0 <= seconds <= window else FAIL,
                             seconds=seconds, window=window)
    for key in ('real_proxy', 'cold_launch', 'saved_lead'):
        checks[key] = _result(PASS if evidence.get(key) is True else FAIL)
    checks['scale'] = _result(PASS if evidence.get('lead_count') == S4_LEADS else FAIL)
    checks['memory'] = _result(PASS if evidence.get('browser_peak_rss_bytes', 0) > 0 else UNVERIFIED)
    if 'cold_setup' in evidence:
        checks['cold_setup'] = evidence['cold_setup']
    return checks


async def _s4(probes):
    probe = probes.get('S4')
    if probe is None:
        return _result(NOT_RUN, 'No 10,000-lead performance provider was supplied.')

    async def capture(name, options, window):
        return {'evidence': await probe(profile=name, options=options, viewport=S4_VIEWPORT,
                                        leads=S4_LEADS, entries=S4_ENTRIES, window=window)}

    results = {}
    for name, parameters in s4_parameters().items():
        window = parameters['drain_window_seconds']
        collected = await _collect(lambda: capture(name, parameters['options'], window))
        if _verdict(collected) == PASS:
            evidence = collected['evidence']
            checks = _s4_metrics(evidence, window)
            if 'driver' in evidence:
                checks['driver'] = evidence['driver']
            collected = _aggregate(checks) | {'evidence': evidence}
        results[name] = collected | parameters
    return _result(_verdict(_aggregate(results)), profiles=results, targets=PERFORMANCE_TARGETS)


async def run_secondary(open_target=None, *, primary=None, probes=None, progress=None):
    """Secondary checks require a primary run with at least one observed case."""
    probes = probes or {}
    if primary is None or not any(case['verdict'] in (PASS, FAIL) for case in primary.get('matrix', {}).values()):
        return _aggregate({name: _result(NOT_RUN, 'Run the committed-state matrix first.') for name in SECONDARY})
    results = {}
    for name in SECONDARY:
        if name == 'S4':
            results[name] = await _s4(probes)
        elif name == 'S3':
            results[name] = await probes[name]() if name in probes else _result(NOT_RUN, 'No shared-device fixture was available.')
        elif name == 'S2' and 'S2-upgrade' in probes and open_target is not None:
            parts = {
                'mid_send': await _collect(lambda: _observed_case(probes, 'S2-mid-send', (), seed=SEED)),
                'client_migration': _result(NOT_RUN, 'The pinned migration has not started.'),
                'server_update': _result(NOT_RUN, 'The update has not started.'),
            }
            if progress is not None:
                progress(name, _aggregate(parts))
            if migration := probes.get('S2-client-migration'):
                parts['client_migration'] = await migration(open_target=open_target)
                if progress is not None:
                    progress(name, _aggregate(parts))
            try:
                parts['server_update'] = await _collect(lambda: _s2_update(open_target, probes['S2-upgrade']))
            except asyncio.CancelledError:
                if progress is not None:
                    parts['server_update'] = _result(FAIL, 'Interrupted before the update check finished.')
                    progress(name, _aggregate(parts))
                raise
            results[name] = _aggregate(parts)
        else:
            results[name] = await _collect(lambda: _observed_case(probes, name, _SECONDARY_PROOFS[name],
                                                                  open_target=open_target, seed=SEED))
        if progress is not None:
            progress(name, results[name])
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


_F10_ARABIC = {
    '%(filter)s unavailable: %(segment)s': '%(filter)s غير متاح: %(segment)s',
    '%s:': '%s:',
    'Add a tag': 'إضافة علامة تصنيف',
    'Add linked records': 'إضافة سجلات مرتبطة',
    'Changes to review': 'تغييرات للمراجعة',
    'Checking access and refreshing history…': 'جارٍ التحقق من صلاحية الوصول وتحديث السجل…',
    'Could not load changes. Close Review and open it again.': 'تعذّر تحميل التغييرات. أغلق نافذة المراجعة ثم افتحها مجددًا.',
    'Edit fields': 'تعديل الحقول',
    'Edit in list': 'التعديل في القائمة',
    'Loading changes...': 'جارٍ تحميل التغييرات...',
    'Loading pipeline results...': 'جارٍ تحميل نتائج مخطط سير العمل...',
    'Loading saved history…': 'جارٍ تحميل السجل المحفوظ…',
    'Move to stage': 'النقل إلى مرحلة',
    'Navigation': 'التنقّل',
    'Next changes': 'التغييرات التالية',
    'No changes on this page.': 'لا توجد تغييرات في هذه الصفحة.',
    "Odoo couldn't check your saved CRM data. Reopen CRM online.":
        'تعذّر على أودو التحقق من بيانات إدارة علاقات العملاء المحفوظة. أعد فتح التطبيق أثناء الاتصال.',
    "Odoo couldn't refresh all your saved CRM data.": 'تعذّر على أودو تحديث جميع بيانات إدارة علاقات العملاء المحفوظة.',
    'Offline change not sent.': 'لم يُرسل التغيير الذي أُجري دون اتصال.',
    'Offline storage changed. Reload this page to resume sending changes.':
        'تغيّرت مساحة التخزين للعمل دون اتصال. أعد تحميل هذه الصفحة لمتابعة إرسال التغييرات.',
    'Open lead': 'فتح الفرصة',
    'Other actions': 'إجراءات أخرى',
    'Pending opportunities': 'فرص بانتظار الإرسال',
    'Pending opportunity': 'فرصة بانتظار الإرسال',
    'Previous changes': 'التغييرات السابقة',
    'Quick Create': 'إنشاء سريع',
    'Remove a tag': 'إزالة علامة تصنيف',
    'Sending': 'جارٍ الإرسال',
    'Sign in again to send your changes.': 'سجّل الدخول مجددًا لإرسال تغييراتك.',
    'Switch view': 'تبديل طريقة العرض',
    'The board must be grouped by stage to move cards.': 'لنقل البطاقات، جمّعها حسب المرحلة.',
    'The new opportunity could not be identified.': 'تعذّر تحديد الفرصة الجديدة.',
    'This change could not be discarded.': 'تعذّر تجاهل هذا التغيير.',
    'This lead could not be opened.': 'تعذّر فتح هذه الفرصة.',
    '%(field)s: %(value)s': '%(field)s: %(value)s',
    '%(view)s: %(team)s': '%(view)s: %(team)s',
    '%s change could not be sent': 'تعذّر إرسال تغيير واحد (%s)',
    '%s change waiting to send': 'تغيير واحد (%s) بانتظار الإرسال',
    '%s changes could not be sent': 'تعذّر إرسال %s تغييرات',
    '%s changes waiting to send': '%s تغييرات بانتظار الإرسال',
    '%s more not saved on this device.': 'هناك %s أخرى غير محفوظة على هذا الجهاز.',
    'A change to this lead is waiting to be sent': 'هناك تغيير لهذه الفرصة بانتظار الإرسال',
    'Activities:': 'الأنشطة:',
    'Activities and other history details are unavailable.': 'الأنشطة وتفاصيل السجل الأخرى غير متاحة.',
    'All Teams': 'جميع الفرق',
    'Applied': 'طُبّق',
    'Applied on Resend': 'طُبّق عند إعادة الإرسال',
    'Archive a lead': 'أرشفة فرصة',
    'Available after this opportunity is sent.': 'يتاح بعد إرسال هذه الفرصة.',
    'Back': 'رجوع',
    'Button Call': 'استدعاء زر',
    'Bye-bye, record!': 'وداعًا أيها السجل!',
    'CRM Offline Journal': 'سجل تغييرات إدارة علاقات العملاء دون اتصال',
    'CRM Offline Operation': 'عملية إدارة علاقات العملاء دون اتصال',
    'Cancel': 'إلغاء',
    "Change this from the lead while you're offline.": 'عدّل هذا من صفحة الفرصة عندما تكون دون اتصال.',
    'Cleared: %s': 'أُفرغ الحقل: %s',
    'Close': 'إغلاق',
    'Confirm your identity to send your changes.': 'أكّد هويتك لإرسال تغييراتك.',
    'Confirmed On': 'تاريخ التأكيد',
    'Create an opportunity': 'إنشاء فرصة',
    'Delete a lead': 'حذف فرصة',
    'Discard': 'تجاهل',
    'Duplicate Answers': 'الردود المكرّرة',
    'Edit a lead': 'تعديل فرصة',
    'Fingerprint': 'البصمة',
    'Heads up! Your recent changes cannot be saved automatically while you are offline. '
    'Please click the %(uploadIcon)s button now to ensure your work is saved before you exit this tab.':
        'لا يمكن حفظ تغييراتك الأخيرة تلقائيًا دون اتصال. اضغط زر %(uploadIcon)s لحفظ عملك قبل إغلاق علامة التبويب.',
    'History is unavailable right now.': 'السجل غير متاح حاليًا.',
    "History isn't saved on this device.": 'السجل غير محفوظ على هذا الجهاز.',
    'History:': 'السجل:',
    'Install CRM': 'تثبيت تطبيق إدارة علاقات العملاء',
    'Journal': 'سجل التغييرات',
    'Last Duplicate Answer': 'آخر رد مكرّر',
    'List': 'القائمة',
    'Log a note': 'تسجيل ملاحظة',
    'Mark an activity done': 'تعيين نشاط كمكتمل',
    'Mark as lost': 'تعيين كمفقودة',
    'Mark as won': 'تعيين كرابحة',
    'Method': 'الطريقة',
    'Model': 'النموذج',
    'Model Call': 'استدعاء نموذج',
    'Move to another stage': 'النقل إلى مرحلة أخرى',
    'Name': 'الاسم',
    'Needs a connection.': 'يتطلب اتصالًا.',
    'New opportunity': 'فرصة جديدة',
    'No Change': 'دون تغيير',
    'No changes to review.': 'لا توجد تغييرات للمراجعة.',
    'No, keep it': 'لا، احتفظ به',
    'Not available offline.': 'غير متاح دون اتصال.',
    'Not saved on this device.': 'غير محفوظ على هذا الجهاز.',
    'Not sent': 'لم يُرسل',
    "Odoo refused this change. Open the lead when you're connected to see why.":
        'رفض أودو هذا التغيير. افتح الفرصة بعد الاتصال لمعرفة السبب.',
    'Offline mode needs a secure (https) connection.': 'يتطلب العمل دون اتصال اتصالًا آمنًا (HTTPS).',
    "Older messages aren't saved on this device.": 'الرسائل الأقدم غير محفوظة على هذا الجهاز.',
    'Open': 'فتح',
    'Operation Key': 'مفتاح العملية',
    'Other actions are available after this opportunity is sent.': 'تُتاح الإجراءات الأخرى بعد إرسال هذه الفرصة.',
    'Outcome': 'النتيجة',
    'Owner': 'المالك',
    'Post Message': 'نشر رسالة',
    'Progress filter': 'فلتر التقدم',
    'Record IDs': 'معرّفات السجلات',
    'Rejected': 'مرفوض',
    'Rejection Code': 'رمز الرفض',
    'Reported Time': 'الوقت المبلّغ عنه',
    'Request Type': 'نوع الطلب',
    'Restore a lead': 'استعادة فرصة',
    'Review': 'مراجعة',
    'Saved %(weekday)s %(time)s': 'حُفظ يوم %(weekday)s الساعة %(time)s',
    'Saved at %s': 'حُفظ الساعة %s',
    'Saved views': 'طرق العرض المحفوظة',
    'Search needs a connection.': 'يتطلب البحث اتصالًا.',
    'Sending %(current)s of %(total)s': 'جارٍ إرسال %(current)s من أصل %(total)s',
    'Sends after your later changes.': 'يُرسل بعد تغييراتك اللاحقة.',
    'Settled Through': 'آخر رقم تسلسلي تمت تسويته',
    'Sign in again to send your changes': 'سجّل الدخول مجددًا لإرسال تغييراتك',
    'Sign in as yourself to send these changes.': 'سجّل الدخول بحسابك لإرسال هذه التغييرات.',
    'Sign in while connected before saving offline changes.': 'سجّل الدخول أثناء الاتصال قبل حفظ تغييرات دون اتصال.',
    'Some attachments are unavailable.': 'بعض المرفقات غير متاحة.',
    "Some messages didn't load. Select Load More to try again.":
        'تعذّر تحميل بعض الرسائل. اختر «تحميل المزيد» للمحاولة مجددًا.',
    'Some older leads were removed from this device to free space': 'أُزيلت بعض الفرص القديمة من هذا الجهاز لتوفير مساحة',
    "That page isn't saved on this device.": 'هذه الصفحة غير محفوظة على هذا الجهاز.',
    "The CRM can't open offline on this device yet. Open it once while connected.":
        'لا يمكن فتح تطبيق إدارة علاقات العملاء دون اتصال على هذا الجهاز بعد. افتحه مرة واحدة أثناء الاتصال.',
    'The connection dropped before Odoo confirmed this change. It was not queued; '
    "check the lead once you're back online.":
        'انقطع الاتصال قبل أن يؤكد أودو هذا التغيير. لم يُضف إلى قائمة الانتظار؛ تحقق من الفرصة بعد عودة الاتصال.',
    'The new opportunity is no longer available to you.': 'لم تعد الفرصة الجديدة متاحة لك.',
    'The offline journal ID must be unique.': 'يجب أن يكون معرّف سجل العمل دون اتصال فريدًا.',
    'The operation cannot be completed: %s': 'تعذّر إكمال العملية: %s',
    "The server can't receive offline changes yet.": 'لا يمكن للخادم تلقي تغييرات العمل دون اتصال بعد.',
    "The server can't receive offline changes yet. They will be sent when it can.":
        'لا يمكن للخادم تلقي تغييرات العمل دون اتصال بعد. ستُرسل عندما يصبح جاهزًا.',
    'The server could not process this change.': 'لم يتمكن الخادم من معالجة هذا التغيير.',
    'This activity is no longer available to you.': 'لم يعد هذا النشاط متاحًا لك.',
    'This activity was already marked done. Your note was not added.':
        'هذا النشاط مكتمل بالفعل. لم تُضف ملاحظتك.',
    "This browser can't save offline changes reliably.": 'لا يمكن لهذا المتصفح حفظ تغييرات العمل دون اتصال بشكل موثوق.',
    'This browser may clear saved changes if the device runs low on space.':
        'قد يحذف هذا المتصفح التغييرات المحفوظة إذا أوشكت مساحة الجهاز على النفاد.',
    'This change could not be matched with the one already recorded.': 'لم يطابق هذا التغيير التغيير المسجّل سابقًا.',
    'This change could not be saved on this device. It was not sent.': 'تعذّر حفظ التغيير على هذا الجهاز. لم يُرسل.',
    'This change has to be made while connected.': 'يجب إجراء هذا التغيير أثناء الاتصال.',
    'This change needs a connection. It was not saved.': 'يتطلب هذا التغيير اتصالًا. لم يُحفظ.',
    'This change still could not be sent.': 'لا يزال إرسال هذا التغيير متعذرًا.',
    "This device can't save offline changes.": 'لا يمكن لهذا الجهاز حفظ تغييرات العمل دون اتصال.',
    'This lead has changed, so this action no longer applies.': 'تغيّرت هذه الفرصة، لذا لم يعد هذا الإجراء مناسبًا.',
    'This lead is no longer available to you.': 'لم تعد هذه الفرصة متاحة لك.',
    "This lead isn't saved on this device.": 'هذه الفرصة غير محفوظة على هذا الجهاز.',
    'This needs the connection.': 'يتطلب هذا اتصالًا.',
    'This operation key already exists.': 'مفتاح العملية هذا موجود بالفعل.',
    "This pipeline isn't saved on this device.": 'مخطط سير العمل هذا غير محفوظ على هذا الجهاز.',
    'This record no longer exists.': 'لم يعد هذا السجل موجودًا.',
    'This updates other information. Change it when connected.': 'يؤثر هذا على بيانات أخرى. عدّله أثناء الاتصال.',
    'Try again': 'حاول مجددًا',
    'Unarchive a lead': 'إلغاء أرشفة فرصة',
    'Waiting for the connection.': 'بانتظار الاتصال.',
    'Waiting to send': 'بانتظار الإرسال',
    'Waiting to send: %s': 'بانتظار الإرسال: %s',
    'Waits for: %s': 'بانتظار: %s',
    'Why are some actions unavailable?': 'لماذا لا تتاح بعض الإجراءات؟',
    "You don't have permission to view these pipeline results.": 'لا تملك صلاحية عرض نتائج مخطط سير العمل هذه.',
    'Your input': 'مدخلاتك',
}
_F10_FORMAT = re.compile(r'%%|%(?:\(\w+\))?[sd]')
_F10_FORMAT_ONLY = {'%(field)s: %(value)s', '%(view)s: %(team)s', '%s:'}
_F10_INHERITED_MODELS = {'model:ir.model,name:crm.model_ir_http', 'model:ir.model,name:crm.model_utm_mixin'}
_F10_NATIVE_JS = dict.fromkeys(('Archive', 'Assign', 'Load more', 'Log out', 'Save', 'Search', 'Unarchive'), 'web') | {
    'Log note': 'mail', 'Mark Done': 'mail',
}


def _f10_valid_translation(source, translation):
    if source in _F10_FORMAT_ONLY:
        return translation == source
    if not translation or not re.search(r'[\u0621-\u064a]', translation) or source.count('%') != translation.count('%'):
        return False
    original = _F10_FORMAT.findall(source)
    translated = _F10_FORMAT.findall(translation)
    return (Counter(original) == Counter(translated)
            and [arg for arg in original if arg in ('%s', '%d')] == [arg for arg in translated if arg in ('%s', '%d')])


def _f10_shipped(archive, module):
    return {term.msgid: term for term in polib.pofile(archive / f'addons/{module}/i18n/ar.po')
            if not term.obsolete and not term.fuzzy and term.msgstr}


def _f10_catalog(directory, archive):
    entries = {}
    for module in ('crm', 'web'):
        pin = {term.msgid for term in polib.pofile(directory / f'pin-{module}.pot')}
        for term in polib.pofile(directory / f'branch-{module}.pot'):
            offline = any(path.startswith(f'code:addons/{module}/static/src/' + ('offline/' if module == 'crm' else 'core/offline/'))
                          for path, _ in term.occurrences)
            if not offline and (module == 'web' or term.msgid in pin):
                continue
            if module == 'web' and term.msgid in pin:
                continue
            if term.occurrences and all(path in _F10_INHERITED_MODELS for path, _ in term.occurrences):
                continue
            entry = entries.setdefault(term.msgid, copy.copy(term))
            entry.occurrences = sorted(set(entry.occurrences + term.occurrences))
            entry.comment = '\n'.join(['module: crm', *sorted(set((entry.comment + '\n' + term.comment).splitlines())
                                                              & {'odoo-javascript', 'odoo-python'})])
    _require(bool(entries), 'Odoo exported no CRM offline terms.')
    shipped = {module: _f10_shipped(archive, module) for module in ('crm', 'mail', 'web')}
    missing, origins = [], {}
    for source, entry in entries.items():
        module = _F10_NATIVE_JS.get(source, 'mail' if source == 'Access Denied' else 'crm')
        native = shipped[module].get(source)
        if source in _F10_ARABIC:
            entry.msgstr = _F10_ARABIC[source]
            origins[source] = 'fixture'
        elif native and (source not in _F10_NATIVE_JS or 'odoo-javascript' in native.comment.splitlines()):
            entry.msgstr = native.msgstr
            origins[source] = module
        if not _f10_valid_translation(source, entry.msgstr):
            missing.append(source)
    _require(not missing, 'Missing Arabic text or format arguments: ' + ', '.join(sorted(missing)))
    stale = (_F10_ARABIC.keys() | _F10_NATIVE_JS.keys()) - entries.keys()
    _require(not stale, 'Arabic entries with no exported source: ' + ', '.join(sorted(stale)))
    output = archive / 'addons/crm/i18n_extra/ar_001.po'
    output.parent.mkdir(exist_ok=True)
    catalog = polib.POFile()
    catalog.metadata = {'Language': 'ar_001', 'Content-Type': 'text/plain; charset=UTF-8',
                        'Plural-Forms': 'nplurals=6; plural=(n==0?0:n==1?1:n==2?2:n%100>=3 && n%100<=10?3:n%100>=11?4:5);'}
    catalog.extend(entry for source, entry in entries.items() if source not in _F10_NATIVE_JS)
    with output.open('x', encoding='utf-8') as stream:
        stream.write(str(catalog))
    facts = {'terms': {source: {'arabic': entry.msgstr, 'references': entry.occurrences, 'kind': entry.comment,
                               'origin': origins[source]} for source, entry in entries.items()},
             'po_sha256': hashlib.sha256(output.read_bytes()).hexdigest()}
    (directory / 'catalog.json').write_text(json.dumps(facts, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return output, {source: entry.msgstr for source, entry in entries.items() if 'odoo-javascript' in entry.comment}


_F10_LANGUAGE = 'ar_001'
_F10_MODES = {f'{device}-{theme}': replace(viewport, dark=theme == 'dark')
              for device, viewport in (('phone', MOBILE), ('desktop', DESKTOP)) for theme in ('light', 'dark')}
_F10_THEME = '''(selector => {
    const paint = node => {
        if (!node) { return null; }
        const css = getComputedStyle(node);
        return {colour: css.color, background: css.backgroundColor, colorScheme: css.colorScheme,
            scheme: css.getPropertyValue('--o-webclient-color-scheme').trim()};
    };
    const body = paint(document.body);
    return {
        language: odoo.loader.modules.get('@web/core/user')?.user.lang,
        direction: getComputedStyle(document.body).direction,
        width: innerWidth, height: innerHeight, touch: navigator.maxTouchPoints > 0,
        bundles: [...document.styleSheets].filter(sheet => !sheet.disabled && matchMedia(sheet.media.mediaText).matches)
            .map(sheet => sheet.href).filter(url => url?.includes('/web/assets/')),
        bodyColour: body.colour, bodyBackground: body.background, scheme: body.scheme,
        pipeline: paint(document.querySelector(selector)),
        card: paint([...document.querySelectorAll(`${selector} .o_kanban_record`)].find(node => {
            const {top, right, bottom, left} = node.getBoundingClientRect();
            return node.checkVisibility({visibilityProperty: true, opacityProperty: true}) &&
                right > 0 && left < innerWidth && bottom > 0 && top < innerHeight;
        })),
        worker: navigator.serviceWorker.controller?.scriptURL,
    };
})'''
_F10_PAINT = r'''(selector => {
    const context = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
    const compose = (colour) => {
        context.fillStyle = colour;
        context.fillRect(0, 0, 1, 1);
    };
    const pixel = () => [...context.getImageData(0, 0, 1, 1).data];
    const luminance = ([r, g, b]) => [r, g, b].map(channel => channel / 255)
        .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
        .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
    const names = ['--body-color', '--body-color-rgb', '--body-bg', '--body-bg-rgb', '--heading-color', '--link-color',
        '--link-color-rgb',
        '--link-hover-color', '--link-hover-color-rgb', '--emphasis-color', '--emphasis-color-rgb', '--secondary-color',
        '--secondary-color-rgb', '--btn-color', '--btn-bg', '--btn-hover-color', '--btn-hover-bg', '--btn-active-color',
        '--btn-active-bg', '--modal-color', '--modal-bg', '--dropdown-color', '--dropdown-bg', '--dropdown-link-color',
        '--dropdown-link-hover-color', '--dropdown-link-hover-bg', '--secondary-rgb', '--danger-rgb', '--card-color', '--card-bg',
        '--color', '--background-color', '--badge-color', '--offcanvas-color', '--offcanvas-bg'];
    const tokens = names.flatMap(name => [name, '--bs-' + name.slice(2)]);
    function normaliseColour(value) {
        if (!CSS.supports('color', value)) { return null; }
        context.fillStyle = value;
        const translucent = context.fillStyle.match(/^rgba\((\d+), (\d+), (\d+),/);
        return translucent ? '#' + translucent.slice(1).map(n => Number(n).toString(16).padStart(2, '0')).join('')
            : context.fillStyle;
    }
    function binding(element, property) {
        if (!element) { return null; }
        const css = getComputedStyle(element);
        const before = css[property];
        const colour = normaliseColour(before);
        for (let owner = element; owner; owner = property === 'color' ? owner.parentElement : null) {
            const ownerStyle = getComputedStyle(owner);
            if (ownerStyle[property] !== before) { break; }
            for (const token of tokens) {
                const value = ownerStyle.getPropertyValue(token).trim();
                const isTriplet = token.endsWith('-rgb');
                if (!value || normaliseColour(isTriplet ? `rgb(${value})` : value) !== colour) { continue; }
                const previous = owner.getAttribute('style');
                const inlineValue = owner.style.getPropertyValue(token);
                const priority = owner.style.getPropertyPriority(token);
                try {
                    owner.style.setProperty('transition', 'none', 'important');
                    owner.style.setProperty(token, isTriplet ? '1, 2, 3' : 'rgb(1, 2, 3)', 'important');
                    if (css[property] !== before && css[property].includes('1, 2, 3')) {
                        return {token, value, property, owner: owner.tagName};
                    }
                } finally {
                    if (inlineValue) { owner.style.setProperty(token, inlineValue, priority); }
                    else { owner.style.removeProperty(token); }
                    void css[property];
                    if (previous === null) { owner.removeAttribute('style'); }
                    else { owner.setAttribute('style', previous); }
                }
            }
        }
        return null;
    }
    const inViewport = rect => rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
        && rect.top < innerHeight && rect.left < innerWidth;
    function readPaint(roots) {
        const samples = [];
        const seen = new Set();
        for (const root of roots) {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
                const node = walker.currentNode;
                const element = node.parentElement;
                const text = node.textContent.trim();
                if (!text || seen.has(node) || !element.checkVisibility({visibilityProperty: true, opacityProperty: true})
                        || getComputedStyle(element).clip === 'rect(0px, 0px, 0px, 0px)') {
                    continue;
                }
                const range = new Range();
                range.selectNodeContents(node);
                if (![...range.getClientRects()].some(inViewport)) { continue; }
                seen.add(node);
                const layers = [];
                let backgroundElement = null;
                let unsupported = null;
                for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
                    const style = getComputedStyle(ancestor);
                    const background = style.backgroundColor;
                    if (style.backgroundImage !== 'none' || style.opacity !== '1' || style.mixBlendMode !== 'normal') {
                        unsupported = 'Non-solid paint or group opacity';
                    }
                    layers.unshift(background);
                    if (!backgroundElement && background !== 'rgba(0, 0, 0, 0)') { backgroundElement = ancestor; }
                    if (background.startsWith('rgb(')) { break; }
                }
                samples.push({text, element, backgroundElement, layers, colour: getComputedStyle(element).color, unsupported});
            }
        }
        return samples;
    }
    function measure({text, element, backgroundElement, layers, colour, unsupported}) {
        context.clearRect(0, 0, 1, 1);
        compose('white');
        layers.forEach(compose);
        const background = pixel();
        compose(colour);
        const foreground = pixel();
        const lightness = [luminance(background), luminance(foreground)].sort((a, b) => b - a);
        const colourBinding = binding(element, 'color');
        return {text, foreground, background, colour, unsupported,
            ratio: unsupported ? null : (lightness[0] + .05) / (lightness[1] + .05),
            tokens: [colourBinding, binding(backgroundElement, 'backgroundColor')].filter(Boolean)};
    }
    const roots = [...document.querySelectorAll(selector)].filter(node => node.getClientRects().length);
    const animations = new Set(roots.flatMap(node => {
        const found = node.getAnimations({subtree: true});
        for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
            found.push(...ancestor.getAnimations());
        }
        return found;
    }));
    if (!roots.length || document.fonts.status !== 'loaded' || [...animations].some(animation =>
        (animation.pending || animation.playState === 'running') &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime))) {
        return null;
    }
    return readPaint(roots).map(measure);
})'''


def _f10_theme(ui, language):
    facts = ui.evaluate(f'{_F10_THEME}({json.dumps(_PIPELINE)})')
    expected = 'web.assets_web_dark' if ui.viewport.dark else 'web.assets_web'
    rtl = r'\.rtl' if language == _F10_LANGUAGE else ''
    _require(any(re.search(rf'/{expected}{rtl}(?:\.autoprefixed)?\.min\.css(?:$|\?)', url) for url in facts['bundles']),
             f'Odoo did not load the expected {expected} stylesheet for {language}.')
    _require((facts['language'] or '').replace('-', '_') == language
             and facts['direction'] == ('rtl' if language == _F10_LANGUAGE else 'ltr'),
             'The authenticated client did not use the requested language and direction.')
    _require((facts['width'], facts['height'], facts['touch']) == (ui.viewport.width, ui.viewport.height, ui.viewport.touch),
             'The document did not render in the prescribed viewport and input mode.')
    return facts


def _f10_geometry(ui, container, item):
    return ui.evaluate(f'''(() => {{
        const outer = document.querySelector({json.dumps(container)});
        const inner = outer?.querySelector({json.dumps(item)});
        if (!inner?.getClientRects().length) {{ return null; }}
        const bounds = outer.getBoundingClientRect(), child = inner.getBoundingClientRect();
        const style = getComputedStyle(inner);
        return {{left: child.left - bounds.left, right: bounds.right - child.right,
            width: child.width, parent: bounds.width, marginLeft: style.marginLeft, marginRight: style.marginRight}};
    }})()''')


def _f10_capture(ui, screen, css, expected, terms):
    tab = ui.tab
    if screen == 'history-helper':
        # The empty thread can show the gap before the first message patch sets aria-busy.
        _wait_chatter(ui, f'''Boolean({ui._find(css)}?.closest('.o-mail-Thread')
            ?.querySelector('.o-mail-Message-body'))''')
    else:
        ui.visible(css)
    ui.evaluate(f'{ui._find(css)}?.scrollIntoView({{block: "nearest", inline: "nearest", behavior: "instant"}})')
    try:
        paint = ui.chrome.wait_for(f'{_F10_PAINT}({json.dumps(css)})', target=tab)
    except TimeoutError as error:
        raise EvidenceFailure(f'{screen} did not settle for a paint sample.') from error
    ui.chrome.screenshot(f'{screen}.png', target=tab)
    view = ui.evaluate(f'''[...document.querySelectorAll({json.dumps(css)})]
        .filter(node => node.getClientRects().length).map(node => {{
            const control = ':is(button, select, a)[data-available-offline]:not(:disabled)';
            const bounds = node.getBoundingClientRect();
            const targets = [node, ...node.querySelectorAll(control)].filter(item =>
                item.matches(control) && item.getClientRects().length).map(item => {{
                    const {{width, height}} = item.getBoundingClientRect();
                    return {{label: item.innerText || item.getAttribute('aria-label'), width, height,
                        fullSize: item.matches('button.btn:not(.btn-close, .oi), select, [data-menu=crm_install]')}};
                }});
            return {{text: node.innerText, width: bounds.width, overflow: node.scrollWidth - node.clientWidth, targets,
                labels: [node, ...node.querySelectorAll('[aria-label], [placeholder]')]
                    .flatMap(item => [item.getAttribute('aria-label'), item.getAttribute('placeholder')]).filter(Boolean)}};
        }})''')
    observed = '\n'.join(value for node in view for value in (node['text'], *node['labels']) if value)

    def pattern(template):
        return '.+?'.join(map(re.escape, _F10_FORMAT.split(template)))

    missing = [source for source in expected if not re.search(pattern(terms[source]), observed)]
    untranslated = [source for source, translation in terms.items() if source != translation
                    and any(re.fullmatch(pattern(source), line.strip()) for line in observed.splitlines())]
    evidence = {'screen': screen, 'view': view, 'text_samples': paint, 'unrendered': missing, 'untranslated': untranslated,
                'lowest_contrast': min((row['ratio'] for row in paint if row['ratio'] is not None), default=None)}
    (ui.target.directory / f'{screen}.json').write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    _require(not (missing or untranslated), f'{screen} has missing or untranslated text: {", ".join(missing + untranslated)}.')
    _require(paint and all(row['ratio'] is not None and row['ratio'] >= 4.5 for row in paint),
             f'{screen} did not establish 4.5:1 text contrast for every sampled line.')
    _require(all(row['tokens'] for row in paint), f'{screen} has text without an observed Odoo colour token binding.')
    _require(all(node['width'] <= ui.viewport.width + 1 and node['overflow'] <= 1 for node in view),
             f'{screen} has horizontal overflow at the measured viewport.')
    if ui.viewport.touch:
        _require(all(min(target['width'], target['height']) >= (44 if target['fullSize'] else 24)
                     for node in view for target in node['targets']), f'{screen} has an undersized touch target.')
    return {'screenshot': f'{screen}.png', 'samples': len(paint), 'lowest_contrast': evidence['lowest_contrast']}


def _f10_pending_state(view, control):
    return view.evaluate(f'''(() => {{
        const crm = window.odoo?.__WOWL_DEBUG__?.root?.env?.crmOffline;
        const facts = crm?.capabilityContext({{}});
        const button = {view._find(control)};
        return {{path: location.pathname, visibility: document.visibilityState, focused: document.hasFocus(),
            degraded: crm?.isDegraded(), ownerActive: facts?.ownerActive, guardReady: Boolean(facts?.readiness?.ready),
            storageAvailable: facts?.storageAvailable, strictDurability: facts?.strictDurability,
            keyAvailable: facts?.keyAvailable, historyLead: crm?.state.historyControls?.leadId,
            control: button && {{action: button.dataset.crmOfflineAction, refusal: button.dataset.crmOfflineRefusal,
                disabled: button.matches(':disabled, [aria-disabled=true]')}},
            status: {view._find(_LIVE)}?.innerText}};
    }})()''')


async def _f10_mode(target, viewport, terms, *, language=_F10_LANGUAGE):
    chrome, proxy = target.chrome, target.proxy
    ui = _Ui(target, viewport, chrome.page)
    checks, layout = {}, {}

    async def focus(view):
        await asyncio.to_thread(chrome._page_call, 'Page.bringToFront', target=view.tab)

    async def step(name, exercise, requires=()):
        blocked = [key for key in requires if _verdict(checks[key]) != PASS]
        checks[name] = (_result(NOT_RUN, 'Blocked by ' + ', '.join(blocked) + '.', blocked_by=blocked)
                        if blocked else await _collect(exercise))
        return checks[name]

    async def degrade(name, view, requires=()):
        async def exercise():
            await focus(view)
            await asyncio.to_thread(view.go_degraded)
            await asyncio.to_thread(view.wait, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.isDegraded()')
            return {'path': await asyncio.to_thread(view.evaluate, 'location.pathname')}
        await step(name, exercise, requires)

    async def screen(name, css, expected, action=None, *, view=ui, requires=()):
        async def exercise():
            await focus(view)
            if action:
                await asyncio.to_thread(action)
            return await asyncio.to_thread(_f10_capture, view, name, css, expected, terms)
        if _verdict(await step(name, exercise, requires)) == FAIL:
            with suppress(DevToolsError, OSError, TimeoutError):
                await asyncio.to_thread(chrome.screenshot, f'{name}-failure.png', target=view.tab)

    async def clear_overlay(name, view, overlay, button, label=None, *, requires=()):
        async def exercise():
            await focus(view)
            visible = f'Boolean({view._find(overlay)})'
            if await asyncio.to_thread(view.evaluate, visible):
                await asyncio.to_thread(view.choose, button, label)
                await asyncio.to_thread(view.wait, f'!{visible}')
            return {}
        await step(name, exercise, requires)

    async def pending_screen(name, css, expected, control, action_marker, variant, *, view=ui, requires=()):
        async def exercise():
            evidence = {'target': view.tab, 'phase': 'readiness'}

            def queue():
                return _journal(chrome, target=view.tab)['queue']

            try:
                await focus(view)
                evidence['before'] = await asyncio.to_thread(_f10_pending_state, view, control)
                previous = _keys(await asyncio.to_thread(queue))
                evidence['queue_before'] = len(previous)
                eligible = f'{control}[data-crm-offline-action={action_marker}]:not(:disabled, [aria-disabled=true])'
                await asyncio.to_thread(view.visible, eligible)
                evidence['ready'] = await asyncio.to_thread(_f10_pending_state, view, control)
                _require(all(evidence['ready'].get(flag) for flag in (
                    'degraded', 'ownerActive', 'guardReady', 'storageAvailable', 'strictDurability', 'keyAvailable')),
                    f'{name} did not have usable offline intake.')
                evidence['phase'] = 'gesture'
                mark = len(proxy.events)
                await asyncio.to_thread(_ordinary_action, view, variant, offline=True)
                evidence['phase'] = 'journal'
                entries = await _eventually(lambda: [row for row in queue() if row['key'] not in previous], timeout=20,
                                            reason=f'{name} did not enter the durable journal.')
                _require_no_primary_write(proxy, mark)
                evidence['new_entries'] = [{key: row.get(key) for key in ('seq', 'state', 'reason', 'creates')} for row in entries]
                _require(len(entries) == 1 and entries[0]['state'] == 'pending',
                         f'{name} did not add exactly one pending journal entry.')
                evidence['phase'] = 'pending'
                return {'sequence': entries[0]['seq']}
            finally:
                if 'new_entries' not in evidence:
                    with suppress(EvidenceFailure, DevToolsError, TimeoutError):
                        evidence['queue_after'] = [[row['seq'], row['state']] for row in await asyncio.to_thread(queue)]
                with suppress(DevToolsError, TimeoutError):
                    evidence['after'] = await asyncio.to_thread(_f10_pending_state, view, control)
                (target.directory / f'{name}-transition.json').write_text(json.dumps(evidence, indent=2) + '\n', encoding='utf-8')

        transition = name + '-intake'
        if _verdict(await step(transition, exercise, requires)) == FAIL:
            with suppress(DevToolsError, OSError, TimeoutError):
                await asyncio.to_thread(chrome.screenshot, f'{transition}-failure.png', target=view.tab)
        await screen(name, css, expected, view=view, requires=(transition,))

    await focus(ui)
    await asyncio.to_thread(chrome._page_call, 'Network.setCookie', {
        'url': chrome.origin, 'name': 'color_scheme', 'value': 'dark' if viewport.dark else 'light', 'path': '/',
    }, ui.tab)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.visible, _PIPELINE)
    facts = await asyncio.to_thread(_f10_theme, ui, language)
    (target.directory / 'theme.json').write_text(json.dumps(facts, indent=2) + '\n', encoding='utf-8')
    if viewport.dark:
        pipeline_paint = facts['pipeline']
        dark = facts['scheme'] == 'dark' and pipeline_paint and pipeline_paint['colorScheme'] == 'dark'
        checks['dark-palette'] = (_result(PASS, pipeline=pipeline_paint) if dark else _result(
            UNVERIFIED, 'The selected native stylesheet did not paint the CRM pipeline in a dark scheme.',
            scheme=facts['scheme'], pipeline=pipeline_paint))
    if language == _F10_LANGUAGE:
        sources = {source: _F10_NATIVE_JS.get(source, 'crm') for source in terms}
        loaded = await asyncio.to_thread(ui.evaluate, f'''(() => {{
            const {{translatedTerms, appTranslateFn}} = odoo.loader.modules.get('@web/core/l10n/translation');
            return Object.fromEntries(Object.entries({json.dumps(sources)}).map(([source, module]) =>
                [source, [translatedTerms[module]?.[source], String(appTranslateFn(source, 'crm'))]]));
        }})()''')
        missing = sorted(source for source, translation in terms.items()
                         if loaded[source][0] != translation or not _f10_valid_translation(source, loaded[source][1]))
        checks['served_catalog'] = (_result(FAIL, 'The browser did not receive every generated code term.', missing=missing)
                                    if missing else _result(PASS, count=len(terms)))
    checks['worker'] = await _collect(lambda: _warm_worker(ui, ui.records['pipeline'], '/odoo'))
    if language == _F10_LANGUAGE and viewport.touch:
        await screen('install', '[data-menu=crm_install]', ('Install CRM',), lambda: ui.click('.o_mobile_menu_toggle'))
        await asyncio.to_thread(ui.pipeline)
    pipeline = _Ui(target, viewport, await asyncio.to_thread(chrome.new_tab))
    await asyncio.to_thread(chrome.configure_viewport, viewport, target=pipeline.tab)
    await focus(pipeline)
    await asyncio.to_thread(pipeline.pipeline)
    pages = (ui, pipeline)
    if not viewport.touch:
        proxy.cut()
        try:
            for index, view in enumerate(pages):
                await degrade(f'desktop-prime-{index}', view)
        finally:
            proxy.restore()

    for index, view in enumerate(pages):
        async def readiness(view=view):
            await focus(view)
            if not viewport.touch:
                await asyncio.to_thread(view.evaluate, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.offline.checkConnection()')
            await asyncio.to_thread(_ready_for_primary, view)
            await asyncio.to_thread(view.wait, 'odoo.__WOWL_DEBUG__.root.env.crmOffline.canCapture()')
            return {'path': await asyncio.to_thread(view.evaluate, 'location.pathname')}

        await step(f'readiness-{index}', readiness, () if viewport.touch else (f'desktop-prime-{index}',))

    async def warm_history():
        await focus(ui)
        _, saved = await _f3_online(ui, 'history')
        await asyncio.to_thread(ui.wait, 'document.fonts.status === "loaded"')
        return saved

    async def warm_partial_history():
        await focus(ui)
        _, saved = await _f3_online(ui, 'partial_history')
        return saved

    async def warm_quick_create():
        await focus(pipeline)
        await asyncio.to_thread(_wait_saved_kanban, pipeline, stages=(ui.records['stages']['new'],), shared=True)
        await asyncio.to_thread(_prime_pending_create, pipeline)
        await asyncio.to_thread(pipeline.wait, 'document.fonts.status === "loaded"')
        return {'stage': ui.records['stages']['new']}

    if language == _F10_LANGUAGE:
        await step('saved-partial-history', warm_partial_history)
    await step('saved-history', warm_history)
    await step('saved-quick-create', warm_quick_create)
    toggle = f'{_STATUS} button.btn-link[aria-expanded]'

    def toggle_reasons(*, opened):
        before, after = ('false', 'true') if opened else ('true', 'false')
        selector = f'{toggle}[aria-expanded={before}]'
        pipeline.visible(selector)
        focused = pipeline.evaluate(f'''(() => {{
            const button = {pipeline._find(selector)};
            button?.focus();
            return document.activeElement === button;
        }})()''')
        _require(focused, 'The unavailable-actions button did not take focus.')
        pipeline.key(' ')
        pipeline.visible(f'{toggle}[aria-expanded={after}]')

    def open_reasons():
        pipeline.visible('.o_crm_saved_facets .o_searchview_facet')
        toggle_reasons(opened=True)
        pipeline.visible('.o_crm_offline_status_reasons li strong')

    def wait_for_ages():
        ui.visible('.o_crm_offline_history_age')
        ui.visible('.o_crm_offline_activity_age')

    if not viewport.touch and language == _F10_LANGUAGE:
        async def warm_lost():
            await focus(ui)
            await asyncio.to_thread(ui.open_lost)
            try:
                await asyncio.to_thread(ui.visible, '.modal [name=lost_reason_id] .o_selection_badge', 'Offline Gate Budget')
                saved = await _eventually(lambda: _crm_store(ui, 'store.getPrimedList("lostReasons")'), timeout=25,
                                          reason='The desktop Lost wizard did not save the reason choices.')
                return {'reasons': len(saved)}
            finally:
                if await asyncio.to_thread(ui.evaluate, 'Boolean(document.querySelector(".modal [name=lost_reason_id]"))'):
                    await asyncio.to_thread(ui.choose, '.modal .modal-footer button[data-hotkey=x]')

        await step('saved-lost-reasons', warm_lost, ('saved-history',))

    proxy.cut()
    try:
        await degrade('degraded-lead', ui)
        lead = ('degraded-lead', 'saved-history')
        await screen('lead-ages', f'{_STATUS}, .o_crm_offline_history_age, .o_crm_offline_activity_age',
                     ('Saved at %s', 'History:', 'Activities:'), wait_for_ages, requires=lead)
        if language == _F10_LANGUAGE:
            await pending_screen('pending-note', '.o_crm_offline_note_status', ('Waiting to send',),
                                 '.o-mail-Chatter-logNote', 'note', VARIANTS[17], requires=(*lead, 'readiness-0'))
            lost = (*lead, 'saved-lost-reasons') if not viewport.touch else lead
            await screen('lost-dialog', '.o_crm_lost_offline_dialog',
                         ('Lost Lead', 'Lost Reason', 'Closing Note', 'Select a Lost Reason...',
                          'What went wrong?', 'Mark as Lost', 'Cancel'), ui.open_lost, requires=lost)
            await clear_overlay('lost-dialog-clear', ui, '.o_crm_lost_offline_dialog',
                                '.o_crm_lost_offline_dialog button[data-crm-offline-action=recovery]',
                                requires=('degraded-lead',))

            async def open_partial_history():
                await focus(ui)
                await asyncio.to_thread(_switch_lead, ui, 'partial_history')
                return {'path': await asyncio.to_thread(ui.evaluate, 'location.pathname')}

            await step('partial-history-form', open_partial_history, ('lost-dialog-clear', 'saved-partial-history'))
            await screen('history-helper', '.o_crm_offline_helper', ("Older messages aren't saved on this device.",),
                         requires=('partial-history-form',))
            await pending_screen('pending-form', _STATUS, ('Waiting to send: %s',), '.o_statusbar_status button',
                                 'statusbar_stage', VARIANTS[0], requires=('readiness-0', 'partial-history-form'))
        await degrade('degraded-pipeline', pipeline)
        await screen('reasons', f'{_STATUS} .o_crm_offline_status_actions, .o_crm_offline_status_reasons',
                     ('Why are some actions unavailable?',), open_reasons, view=pipeline, requires=('degraded-pipeline',))
        if _verdict(checks['degraded-pipeline']) == PASS:
            for name, parent, child in (('actions', '.o_crm_offline_status_actions', 'button:first-of-type'),
                                        ('reasons', '.o_crm_offline_status_reasons', 'li:first-child strong')):
                layout[name] = await asyncio.to_thread(_f10_geometry, pipeline, parent, child)
            if await asyncio.to_thread(pipeline.evaluate, f'Boolean({pipeline._find(toggle + "[aria-expanded=true]")})'):
                await asyncio.to_thread(toggle_reasons, opened=False)
        if language == _F10_LANGUAGE:
            await pending_screen('pending-card', '[data-crm-pending-preview] .o_crm_offline_card_status',
                                 ('Waiting to send',), '.o-kanban-button-new', 'quick_create', VARIANTS[7], view=pipeline,
                                 requires=('degraded-pipeline', 'readiness-1', 'saved-quick-create'))

            def open_preview():
                card = '[data-crm-offline-action=pending_lead]'
                if not pipeline.evaluate(f'Boolean({pipeline._find(card, _CREATED_NAME)})'):
                    message = 'The pending card did not render.'
                    raise EvidenceNotRun(message)
                pipeline.choose(card, _CREATED_NAME)

            await screen('pending-preview', '.modal-content', ('New opportunity', 'Waiting to send',
                         'Other actions are available after this opportunity is sent.', 'Back'), open_preview, view=pipeline,
                         requires=('pending-card-intake',))
            await clear_overlay('pending-preview-clear', pipeline, '.modal-content',
                                '.modal .modal-footer button[data-crm-offline-action=recovery]', terms['Back'],
                                requires=('degraded-pipeline',))

            def open_review():
                pipeline.choose(f'{_STATUS} button', terms['Review'])
                pipeline.visible(_REVIEW_ENTRY)

            intake = ('pending-note-intake', 'pending-form-intake', 'pending-card-intake')
            if any(_verdict(checks[name]) == PASS for name in intake):
                await screen('review', '.modal-content:has(.o_crm_offline_review)' if viewport.touch else '.o_crm_offline_review',
                             ('Waiting to send', 'Close'), open_review, view=pipeline, requires=('pending-preview-clear',))
            else:
                checks['review'] = _result(NOT_RUN, 'No action reached the pending journal.', blocked_by=list(intake))
    finally:
        proxy.restore()

    async def rewarm_worker():
        await focus(pipeline)
        await asyncio.to_thread(chrome.close_tab, ui.tab)
        return await _warm_worker(pipeline, fallback_path, '/odoo')

    async def fallback():
        cold = _Ui(target, viewport, await asyncio.to_thread(chrome.new_tab))
        await asyncio.to_thread(chrome.configure_viewport, viewport, target=cold.tab)
        proxy.cut()
        try:
            await focus(pipeline)
            removal = await asyncio.to_thread(chrome.remove_boot_input, 'menus', scope='/odoo', target=pipeline.tab)
            _require(removal == {'observed': True, 'removed': 1}, 'The fixture did not remove a saved menus entry.')
            await focus(cold)
            await asyncio.to_thread(chrome.navigate, fallback_path, target=cold.tab)
            await asyncio.to_thread(chrome.wait_for, 'Boolean(document.querySelector("body > main"))', target=cold.tab)
            await _check_boot_generation(cold, checks['boot-generation'])
            return await asyncio.to_thread(_f10_capture, cold, 'boot-fallback', 'body > main', (_BOOT_PAGE, 'Try again'), terms)
        except (EvidenceFailure, DevToolsError, TimeoutError):
            with suppress(DevToolsError, OSError, TimeoutError):
                await asyncio.to_thread(chrome.screenshot, 'boot-fallback-failure.png', target=cold.tab)
            raise
        finally:
            proxy.restore()

    if language == _F10_LANGUAGE:
        fallback_path = ui.records['pipeline'] if viewport.touch else '/odoo/crm'
        await step('boot-generation', rewarm_worker)
        await step('boot-fallback', fallback, ('boot-generation',))
    return _aggregate(checks) | {'theme': facts, 'layout': layout, 'directory': str(target.directory)}


async def _f10(probes):
    if (probe := probes.get('F10')) is None:
        return _result(NOT_RUN, 'No private-archive Arabic browser fixture was available.')
    return await probe()


def _f10_mirroring(control, arabic):
    pairs = {name: {'ltr': control.get('layout', {}).get(name), 'rtl': arabic.get('layout', {}).get(name)}
             for name in ('actions', 'reasons')}
    blocked = [direction for direction, mode in (('ltr', control), ('rtl', arabic))
               if _verdict(mode.get('checks', {}).get('reasons')) != PASS
               and not all(entry[direction] for entry in pairs.values())]
    if blocked:
        return _result(NOT_RUN, 'The reasons layout was not available in both directions.', blocked_by=blocked, anchors=pairs)
    for entry in pairs.values():
        ltr, rtl = entry['ltr'], entry['rtl']
        entry['mirrored'] = bool(ltr and rtl and ltr['left'] < ltr['right'] and rtl['right'] < rtl['left']
                                 and abs(ltr['left'] - rtl['right']) <= 2)
    return _result(PASS if all(entry['mirrored'] for entry in pairs.values()) else FAIL, anchors=pairs)


async def run_further(open_target, *, checkpoint_c=None, probes=None, fixtures=None, observability_options=None,
                      checkpoint_d=None, progress=None, installed_target=None, installed_unavailable=None):
    """Return one verdict per check, including checks that lacked prerequisites."""
    probes = probes or {}
    checks = {}
    for name in FURTHER:
        if name == 'F6':
            checks[name] = await _real_devices(probes)
            if progress is not None:
                progress(name, checks[name])
            continue
        if name == 'F11':
            if _verdict(checkpoint_d) != PASS:
                checks[name] = _result(NOT_RUN, 'Checkpoint D must pass before the delivered dashboard is tested.')
            elif (probe := probes.get('F11')) is not None:
                checks[name] = await probe()
            elif fixtures is None or observability_options is None:
                checks[name] = _result(NOT_RUN, 'The isolated observability services were not configured.')
            else:
                checks[name] = await run_observability(fixtures, **observability_options)
            if progress is not None:
                progress(name, checks[name])
            continue
        if open_target is None:
            checks[name] = _result(NOT_RUN, 'Checkpoints B and C did not both pass.')
            if progress is not None:
                progress(name, checks[name])
            continue
        parts = {}
        if name == 'F1':
            parts['desktop'] = await _live_check(open_target, 'F1-desktop', lambda target: _f1_cold(target, False), DESKTOP)
            parts['installed'] = (await _live_check(installed_target, 'F1-installed', lambda target: _f1_cold(target, True))
                                  if installed_target else installed_unavailable or _result(
                                      NOT_RUN, 'No installed-mode Chrome factory was configured.'))
            checks[name] = _aggregate(parts)
            if progress is not None:
                progress(name, checks[name])
            continue
        if name == 'F2':
            no_update = probes.get('F2-not-ready')
            for mode, viewport in (('phone', MOBILE), ('desktop', DESKTOP)):
                for case, callback in (('controls', _f2_enforcement), ('won-marker', _f2_won_marker),
                                       ('eligibility', _f2_eligibility), ('held-read', _f2_held_read)):
                    label = f'{mode}-{case}'
                    parts[label] = await _live_check(open_target, f'F2-{label}',
                                                    lambda target: callback(target, viewport), viewport)
                label = f'{mode}-not-ready'
                parts[label] = (await _live_check(no_update, f'F2-{label}',
                                                  lambda target: _f2_eligibility(target, viewport, not_ready=True), viewport)
                                if no_update else _result(NOT_RUN, 'No pre-update branch fixture was configured.'))
            checks[name] = _aggregate(parts)
            if progress is not None:
                progress(name, checks[name])
            continue
        if name == 'F3':
            parts['saved_history'] = await _live_check(open_target, 'F3-history', _f3_capture)
        elif name == 'F4':
            for case, callback, viewport in _F4_CASES:
                parts[case] = await _live_check(open_target, f'F4-{case}', callback, viewport)
        elif name == 'F7':
            probe = probes.get('F7')
            for mode in _F7_MODES:
                parts[mode] = await _collect(lambda: probe(mode=mode)) if probe else installed_unavailable or _result(
                    NOT_RUN, 'No installed CRM browser was configured for this session-ending event.')
        elif name == 'F9':
            legacy = await _live_check(open_target, 'F9-legacy', _f9_legacy, DESKTOP)
            if 'observations' in legacy:
                verdicts = {True: PASS, False: FAIL, None: UNVERIFIED}
                legacy.update(_aggregate({check: _result(verdicts[legacy['observations'][check]])
                                          for check in _FURTHER_PROOFS['F9']}))
            parts['legacy_replay'] = legacy
        if name == 'F10':
            parts['arabic_themes'] = await _f10(probes)
        elif name not in ('F3', 'F4', 'F7', 'F9'):
            parts['remaining'] = await _collect(lambda: _observed_case(probes, name, _FURTHER_PROOFS[name],
                                                                      open_target=open_target))
        checks[name] = _aggregate(parts)
        if progress is not None:
            progress(name, checks[name])
    return _aggregate(checks)


_G5_CASES = {
    'lead_deleted': ('V1', 'lead.unlink()', 'lead_unavailable', 'This lead is no longer available to you.'),
    'lead_revoked': ('V1', 'lead.user_id = other', 'lead_unavailable', 'This lead is no longer available to you.'),
    'activity_done': ('V19', 'activity.action_feedback()', 'activity_already_done',
                      'This activity was already marked done. Your note was not added.'),
    'activity_deleted': ('V19', 'activity.unlink()', 'activity_unavailable', 'This activity is no longer available to you.'),
    'won_state': ('V14', "lead.type = 'lead'", 'state', 'This lead has changed, so this action no longer applies.'),
    'won_noop': ('V14', 'lead.action_set_won()', None, None),
    'restore_noop': ('V15', 'lead.action_restore()', None, None),
    'archive_noop': ('V12', 'lead.action_archive()', None, None),
    'unarchive_noop': ('V13', 'lead.action_unarchive()', None, None),
    'unsafe_no_effect': ('V3', None, 'unsafe', 'This change has to be made while connected.'),
}


async def _fixture_shell(target, name, script):
    fixtures = target.fixtures
    command = fixtures.odoo_command(target.database.name, source=fixtures.repository, shell=True)
    async with _fixture_process(fixtures, command, target.directory / name, timeout=90, script=script) as (process, record):
        status = await asyncio.wait_for(process.wait(), record['timeout_seconds'])
        _require(status == 0, f'The fixture shell failed (exit {status}); see {name}.command.json.')


_S3_CRM = 'odoo.__WOWL_DEBUG__.root.env.crmOffline'
_S3_READ = '/web/dataset/call_kw/crm.lead/web_read'
_S3_END_EVIDENCE = 'crm-gate-s3-owner-end'
_S3_DISPATCH = ('/crm/offline/message_post', '/crm/offline/call_kw/crm.lead/web_save',
                '/mail/message/post', '/web/dataset/call_kw/crm.lead/web_save')


async def _s3_orm(target, name, operation, **values):
    source = Path(__file__).with_name('fixtures.py').resolve()
    await _fixture_shell(target, name, f'import runpy\nrunpy.run_path({str(source)!r})["_orm_entry"]('
                         f'env, {operation!r}, {values!r})\n')
    for line in (target.directory / f'{name}.stdout.log').read_text().splitlines():
        if line.startswith(RESULT):
            return json.loads(line.removeprefix(RESULT))
    raise EvidenceUnavailable(f'No committed fixture facts in {name}.stdout.log.')


def _s3_evidence(target, name, evidence):
    (target.directory / f's3-{name}.json').write_text(json.dumps(evidence, default=str, indent=2) + '\n')


def _s3_eval(ui, body, **data):
    return ui.evaluate(f'(async (data) => {{ const crm = {_S3_CRM}; const env = crm.env; '
                       f'{body} }})({json.dumps(data)})')


def _s3_markers(owner):
    id_, name = owner['lead'], owner['name']
    return {
        'lead': {'kind': 'lead', 'id': id_, 'text': name},
        'history': {'kind': 'history', 'id': id_, 'text': owner['history']},
        'menu': {'kind': 'menu', 'text': owner['menu']},
        'visited': {'kind': 'visited', 'action': owner['action'], 'view': 'form', 'id': id_},
        'choices': {'kind': 'many2x', 'model': 'crm.tag', 'id': owner['tag'], 'text': owner['choice']},
        'rpc': {'kind': 'rpc', 'id': id_, 'text': name, 'specification': {'name': {}}},
        'mail': {'kind': 'mail_message', 'id': owner['message'], 'text': owner['history']},
        'screen': {'kind': 'dom', 'text': owner['history']},
    }


def _s3_verify_visibility(name, markers, expected, facts):
    states = {label: row['state'] for label, row in facts['markers'].items()}
    wrong = [label for label, state in states.items() if state not in (expected, 'unavailable')]
    _require(not wrong, f'{name}: expected {expected} on {", ".join(wrong)}.')
    missing = [label for label in markers if states.get(label, 'unavailable') == 'unavailable']
    if missing:
        raise EvidenceUnavailable(f'{name}: could not observe {", ".join(missing)}.')


async def _s3_visibility(ui, name, markers, expected):
    facts = await asyncio.to_thread(ui.chrome.fixture_visibility, markers, target=ui.tab)
    _s3_evidence(ui.target, name, facts)
    _s3_verify_visibility(name, markers, expected, facts)
    return facts


async def _s3_storage(ui, name):
    facts = await asyncio.to_thread(ui.chrome.storage_snapshot, target=ui.tab)
    _s3_evidence(ui.target, name, facts)
    if not all(facts[kind]['observed'] for kind in ('indexeddb', 'caches')):
        message = 'Could not inspect IndexedDB and worker caches.'
        raise EvidenceUnavailable(message)
    return facts


def _s3_open(ui, lead, *, action=None):
    if action is None:
        ui.chrome.navigate(f'{ui.records["pipeline"]}/{lead}', target=ui.tab)
    else:
        _s3_eval(ui, '''await env.services.action.doAction(data.action, {viewType: 'form', props: {resId: data.lead}});
            return true;''', action=action, lead=lead)
    ui.chrome.wait_for(f'Boolean({ui._find(f"{_FORM} [name=name]")})', target=ui.tab)


async def _s3_warm(ui, role, owner):
    await asyncio.to_thread(ui.chrome._page_call, 'Page.bringToFront', target=ui.tab)
    await asyncio.to_thread(ui.login, role, prefill_login=True)
    await _eventually(lambda: ui.evaluate(f'Boolean({ui._find(_PIPELINE)})'), timeout=75,
                      reason='The online fixture pipeline did not render before starting S3.')
    await asyncio.to_thread(ui.wait, '''(async () => (await navigator.serviceWorker.getRegistrations())
        .some(reg => new URL(reg.scope).pathname === '/odoo' && reg.active))()''')
    try:
        boot = await _eventually(lambda: ui.chrome.boot_inputs('/odoo', target=ui.tab), timeout=40,
                                 reason='The shared profile did not publish its owner-bound boot generation.')
        await asyncio.to_thread(ui.chrome.reload, target=ui.tab)
        await asyncio.to_thread(ui.visible, _PIPELINE)
        await asyncio.to_thread(_ready_for_primary, ui)
        await _eventually(
            lambda: _controlled(ui, '/odoo') and _s3_eval(ui, '''
                return crm.ownerActive && crm.owner.db === data.db && crm.owner.uid === data.uid &&
                    crm.owner.epoch === data.epoch && crm.canCapture();
            ''', db=ui.target.database.name, uid=owner['uid'], epoch=boot['epoch']),
            timeout=25,
            reason=f'S3 user {role.upper()} did not reach worker-controlled online capture for the expected owner.',
        )
        current_boot = await asyncio.to_thread(ui.chrome.boot_inputs, '/odoo', target=ui.tab)
        _require(current_boot and current_boot['epoch'] == boot['epoch'],
                 'The shared tab reload did not retain the published owner boot data.')
    finally:
        await _s3_storage(ui, f'{role}-worker-warmup')
    await asyncio.to_thread(_s3_open, ui, owner['lead'], action=owner['action'])
    await asyncio.to_thread(ui.visible, '.o-mail-Chatter', owner['history'])
    warm = await asyncio.to_thread(_s3_eval, ui, '''
        const { orm } = env.services;
        const thread = env.services['mail.store']['mail.thread'].get({model: 'crm.lead', id: data.lead});
        await thread.fetchMessagesData({fetchParams: {limit: 30}});
        const values = await orm.call('crm.tag', 'web_name_search', [data.choice], {
            specification: {display_name: {}}, limit: 10,
        });
        await crm.offline.cacheMany2XSearch('crm.tag', values);
        const rows = await orm.cache({type: 'disk'}).call('crm.lead', 'web_read', [[data.lead]], {
            specification: {name: {}},
        });
        await crm.offline.setAvailableOffline(data.action, 'form', {resId: data.lead});
        return values.some(row => row.id === data.tag) && rows.some(row => row.name === data.name);
    ''', **owner)
    _require(warm and boot['uid'] == owner['uid'], 'The active profile did not warm its exact fixture markers.')
    await asyncio.to_thread(ui.wait, f'''(async () => {{
        const store = await {_S3_CRM}.getStore();
        const [lead, history] = await Promise.all([store.getLead({owner['lead']}), store.getHistory({owner['lead']})]);
        return JSON.stringify(lead)?.includes({json.dumps(owner['name'])}) &&
            JSON.stringify(history)?.includes({json.dumps(owner['history'])});
    }})()''')
    return boot['epoch']


async def _s3_saved_screen(ui, name, owner):
    first = last = None

    def rendered():
        nonlocal first, last
        last = _s3_eval(ui, f'''
            const record = {_model_root(False)};
            const visible = node => Boolean(node?.getClientRects().length);
            const field = document.querySelector({json.dumps(f'{_FORM} [name=name]')});
            const notes = document.querySelectorAll('.o-mail-Chatter .o-mail-Message-body');
            const age = document.querySelector('.o_crm_offline_history_age bdi');
            return {{
                owner_active: crm.ownerActive,
                degraded: crm.isDegraded(),
                scope_ready: !crm.state.checking && !crm.state.awaitingScope,
                lead_mounted: record?.resId === data.lead,
                lead_rendered: visible(field) &&
                    (field.querySelector('input, textarea')?.value ?? field.innerText).trim() === data.name,
                note_rendered: [...notes].some(note => visible(note) && note.innerText.trim() === data.history),
                history_age_rendered: visible(age) && Boolean(age.innerText.trim()),
            }};
        ''', lead=owner['lead'], name=owner['name'], history=owner['history'])
        if first is None:
            first = last
        return all(last.values())

    try:
        await _eventually(rendered, timeout=25, reason=f'{name}: the saved lead, note and history age did not render.')
    finally:
        _s3_evidence(ui.target, name, {'first': first, 'last': last})


def _s3_write(ui, owner, amount):
    form = _model_root(False)
    outcome = _s3_eval(ui, f'''
        const record = {form};
        const thread = env.services['mail.store']['mail.thread'].get({{model: 'crm.lead', id: data.lead}});
        const ready = crm.offline.getKeyedReadiness('crm');
        const evidence = {{
            step: 'mount',
            guard: {{
                ready: ready?.ready === true,
                revenue_unsafe: ready?.unsafe_paths?.includes('crm.lead.web_save') ?? null,
                revenue_onchange: ready?.onchange_fields?.includes('expected_revenue') ?? null,
                note_unsafe: ready?.unsafe_paths?.includes('crm.lead.message_post') ?? null,
            }},
            revenue_queued: false,
            note_queued: false,
        }};
        if (!crm.isDegraded() || record?.resId !== data.lead || !thread?.canPostMessage) {{
            return {{...evidence, error: 'The disconnected form and writable chatter are not mounted.'}};
        }}
        try {{
            evidence.step = 'revenue edit';
            await record.update({{expected_revenue: data.amount}});
            if (!await record.save() || record.data.expected_revenue !== data.amount) {{
                return {{...evidence, error: 'The form did not accept the offline edit.'}};
            }}
            const [edit] = await crm.offline.keyedEntries('crm');
            const params = edit?.value.request.params;
            evidence.revenue_queued = edit?.state === 'pending' && params.model === 'crm.lead' &&
                params.method === 'web_save' && params.args[0].length === 1 &&
                params.args[0][0] === data.lead && params.args[1].expected_revenue === data.amount;
            if (!evidence.revenue_queued) {{
                return {{...evidence, error: 'The exact revenue edit did not reach the journal.'}};
            }}
            evidence.step = 'note';
            await thread.post(data.note, {{isNote: true}});
            const [first, note] = await crm.offline.keyedEntries('crm');
            const post = note?.value.request.params;
            evidence.note_queued = first?.key === edit.key && note?.state === 'pending' &&
                note.seq > edit.seq && note.value.kind === 'message_post' &&
                post.thread_model === 'crm.lead' && post.thread_id === data.lead &&
                post.post_data.subtype_xmlid === 'mail.mt_note' && note.value.noteText === data.note;
            if (!evidence.note_queued) {{
                return {{...evidence, error: 'The exact note did not reach the journal after the edit.'}};
            }}
            return {{...evidence, step: 'complete', status: crm.getStatus()}};
        }} catch (error) {{
            return {{...evidence, error: error.message, status: crm.getStatus()}};
        }}
    ''', lead=owner['lead'], amount=amount, note=owner['pending'])
    _s3_evidence(ui.target, f'{owner["uid"]}-intake', outcome)
    _require(outcome.get('step') == 'complete', f'S3 offline intake failed at {outcome["step"]}: {outcome.get("error")}')
    ui.visible(_LIVE, '2 changes waiting to send')


async def _s3_pending(ui, owner, amount):
    baseline = await asyncio.to_thread(ui.target.observer.business_snapshot, [owner['lead']])
    await asyncio.to_thread(_s3_write, ui, owner, amount)
    storage = await _s3_storage(ui, f'{owner["uid"]}-queued')
    journal = storage['indexeddb']['journal']
    entries = sorted(journal['queue'], key=lambda row: row['seq'])
    _require(journal['owner']['uid'] == owner['uid'] and len(entries) == 2 and
             all(row['state'] == 'pending' for row in entries), 'Two actions did not remain pending for the active rep.')
    markers = {f'queue-{i}': {'kind': 'queue', 'key': row['key']} for i, row in enumerate(entries)}
    await _s3_visibility(ui, f'{owner["uid"]}-own-queue', markers, 'present')
    _require(await asyncio.to_thread(ui.target.observer.ledger, keys=list(_keys(entries))) == [],
             'An offline entry reached the ledger before reconnect.')
    return entries, markers, baseline


async def _s3_replay(ui, owner, entries, baseline, amount):
    target = ui.target
    ledger = await _wait_commit(target, entries, timeout=drain_window(PLANNED_OUTAGE))
    _check_order(entries, ledger)
    _require([(row['route_kind'], row['model_name'], row['method']) for row in ledger] ==
             [('call_kw', 'crm.lead', 'web_save'), ('message_post', 'crm.lead', 'message_post')] and
             all(row['user_id'] == row['create_uid'] == owner['uid'] for row in ledger),
             'The revenue edit and note did not commit under their owner.')
    await _eventually(lambda: _entry_settled(ui.chrome, entries), timeout=20,
                      reason='The committed entries did not retire.')
    result = (await asyncio.to_thread(target.observer.business_snapshot, [owner['lead']]))['rows']
    before = {row['id'] for row in baseline['rows']['mail_message']}
    messages = [row for row in result['mail_message'] if row['id'] not in before]
    notes = [row for row in messages if owner['pending'] in (row['body'] or '')]
    tracking = [row for row in messages if row['message_type'] == 'tracking']
    lead, = result['crm_lead']
    _s3_evidence(target, f'{owner["uid"]}-committed', {'lead': lead, 'ledger': ledger, 'messages': messages})
    _require(lead['expected_revenue'] == amount and lead['write_uid'] == owner['uid'] and len(notes) == 1 and
             len(tracking) == 1 and all(row['author_id'] == owner['author'] for row in notes + tracking),
             'The committed field, chatter tracking or note had the wrong value, count or author.')


_S3_LOGIN_PATH = '/web/login'
_S3_DB_SELECTOR_PATH = '/web/database/selector'


async def _observe_server_expiry(ui, name, uid):
    revoked = await _s3_orm(ui.target, name, 's3_expire', uid=uid)
    _require(revoked['revoked_sessions'] > 0, 'The server did not invalidate the fixture session.')
    db = json.dumps(ui.target.database.name)
    signed_out_paths = json.dumps((_S3_LOGIN_PATH, _S3_DB_SELECTOR_PATH))
    probe = f'''(async () => {{
        if ({signed_out_paths}.includes(location.pathname)) return null;
        const {{ rpc }} = odoo.loader.modules.get('@web/core/network/rpc');
        return rpc('/web/session/get_session_info', {{}}, {{silent: true, headers: {{'X-Odoo-Database': {db}}}}})
            .then(info => info?.uid === {json.dumps(uid)} && info.db === {db} ? 'still_authenticated' : null, error => {{
                if (error.exceptionName === 'odoo.http.session.SessionExpiredException') return 'probe';
                throw error;
            }});
    }})()'''
    for attempt in range(1, 4):
        if attempt > 1:
            await _fixture_shell(ui.target, f'{name}-retry-{attempt - 1}',
                                 'from odoo.http.session import session_store\n'
                                 f"logs = env['res.device.log'].search([('user_id', '=', {uid}), ('revoked', '=', True)])\n"
                                 "session_store().delete_from_identifiers(set(logs.mapped('session_identifier')))\n")
        try:
            observed = await asyncio.to_thread(ui.evaluate, probe)
        except DevToolsError as error:
            if not error.context_transition:
                raise
            observed = None
        if observed != 'still_authenticated':
            break
    expired = observed == 'probe'
    if not expired:
        await asyncio.to_thread(_s3_signed_out, ui, 'expiry')
    facts = revoked | {'browser_expired': expired, 'attempts': attempt, 'observed_by': 'probe' if expired else 'client'}
    (ui.target.directory / f'{name}-observed.json').write_text(json.dumps(facts, indent=2) + '\n')


def _s3_signed_out(ui, mode):
    login = '!!document.querySelector("input[name=login]")'
    if mode == 'expiry':
        signed_out = (f'(location.pathname === {json.dumps(_S3_LOGIN_PATH)} && {login}) || '
                      f'(location.pathname === {json.dumps(_S3_DB_SELECTOR_PATH)} && !document.querySelector(".o_web_client"))')
        ui.chrome.wait_for(signed_out, target=ui.tab, timeout=25)
    else:
        ui.wait(login)


async def _s3_logout(ui, mode, uid):
    if mode != 'expiry':
        await asyncio.to_thread(_s3_eval, ui, 'await crm.offline.checkConnection(); return true;')
        await asyncio.to_thread(ui.wait, f'!{_S3_CRM}.isDegraded()')
    if mode == 'identity':
        await asyncio.to_thread(ui.evaluate, 'void odoo.__WOWL_DEBUG__.root.env.services.check_identity.checkIdentity()')
        await asyncio.to_thread(ui.click, '.modal .btn-close')
    elif mode == 'expiry':
        await _observe_server_expiry(ui, 's3-server-expiry', uid)
    else:
        await asyncio.to_thread(ui.pipeline)
        menu = '.o_mobile_menu_toggle, button.o_user_menu'
        opened = await asyncio.to_thread(ui.wait, f'''(() => {{
            const button = {ui._find(menu)};
            if (!button) return false;
            button.click();
            return button.matches('.o_mobile_menu_toggle') ? 'mobile' : 'desktop';
        }})()''')
        await asyncio.to_thread(ui.wait, f'''(() => {{
            const logout = {ui._find('.o_user_menu_mobile a', 'Log out') if opened == 'mobile' else ui._find('[data-menu=logout]')};
            if (!logout) return false;
            logout.click();
            return true;
        }})()''')
    await asyncio.to_thread(_s3_signed_out, ui, mode)


def _s3_watch_stale_end(ui, lead, markers):
    return _s3_eval(ui, f'''
        const {{ registerLocalOwnerEnd }} = odoo.loader.modules.get('@web/core/offline/offline_scope');
        sessionStorage.removeItem(data.key);
        registerLocalOwnerEnd(async () => {{
            try {{
                const [lead, history, visibility] = await Promise.all([
                    crm.readSaved('getLead', [data.lead]), crm.readSaved('getHistory', [data.lead]),
                    {fixture_visibility_probe(markers, env='env')}, crm.offline._drainKeyed(),
                ]);
                void env.services.action.doAction({{type: 'ir.actions.act_window', res_model: 'crm.lead',
                    res_id: data.lead, views: [[false, 'form']]}}).catch(() => {{}});
                sessionStorage.setItem(data.key, JSON.stringify({{lead_denied: !lead, history_denied: !history, visibility}}));
            }} catch (error) {{
                sessionStorage.setItem(data.key, JSON.stringify({{probe_error: error.name}}));
            }}
        }});
        return true;
    ''', lead=lead, key=_S3_END_EVIDENCE)


async def _s3_foreign(ui, owner, foreign, epochs):
    await _s3_saved_screen(ui, f'{owner["uid"]}-own-screen', owner)
    await _s3_visibility(ui, f'{owner["uid"]}-own-markers', _s3_markers(owner), 'present')
    await _s3_visibility(ui, f'{owner["uid"]}-foreign-markers', foreign, 'absent')
    facts = await _s3_storage(ui, f'{owner["uid"]}-isolated-storage')
    journal = facts['indexeddb']['journal']
    owner_record = journal['owner']
    cache_rows = [row for rows in facts['caches']['entries'].values() for row in rows]
    status = await asyncio.to_thread(_s3_eval, ui, '''
        const { pending, sending, rejected } = crm.getStatus();
        return {pending, sending, rejected, review: !!document.querySelector('.o_crm_offline_review_entry'),
                status: document.querySelector('.o_crm_offline_status [role=status]')?.innerText ?? ''};
    ''')
    _s3_evidence(ui.target, f'{owner["uid"]}-isolated-status', status)
    _require(owner_record['state'] == 'active' and owner_record['uid'] == owner['uid'] and
             owner_record['db'] == ui.target.database.name and not journal['queue'] and
             not any(row.get('epoch') in epochs for row in cache_rows) and
             not (status['pending'] or status['rejected'] or status['sending'] or status['review'] or
                  re.search(r'\d+ changes?', status['status'])), 'The new owner could see foreign queued work or worker data.')


async def _s3_shared(target, peer, mode):
    chrome, proxy = target.chrome, target.proxy
    a, b = [await _s3_orm(target, f's3-owner-{role}', 's3_owner', role=role, uid=target.database.records['users'][role],
                         lead_id=target.database.records['leads'][fixture])
            for role, fixture in (('a', 'history'), ('b', 'concurrent'))]
    c = await _s3_orm(peer, 's3-owner-c', 's3_owner', role='c', uid=peer.database.records['users']['c'],
                      lead_id=peer.database.records['leads']['contact'])
    page, secondary = _Ui(target, MOBILE), _Ui(peer, MOBILE)
    epoch_a = await _s3_warm(page, 'a', a)
    stale_form = _Ui(target, MOBILE, await asyncio.to_thread(chrome.new_tab))
    await asyncio.to_thread(_s3_open, stale_form, a['lead'])
    await asyncio.to_thread(stale_form.visible, '.o-mail-Chatter', a['history'])
    stale = _Ui(target, MOBILE, await asyncio.to_thread(chrome.new_tab))
    await asyncio.to_thread(stale.open, '/odoo/discuss', '.o-mail-Discuss')
    await asyncio.to_thread(_ready_for_primary, stale)
    await asyncio.to_thread(stale.wait, f'{_S3_CRM}.ownerActive && {_S3_CRM}.owner.epoch === {json.dumps(epoch_a)}')
    markers_a = _s3_markers(a)
    stale_markers = {key: markers_a[key] for key in ('choices', 'mail')}
    await asyncio.to_thread(_s3_eval, stale, '''
        const thread = await env.services['mail.store']['mail.thread'].getOrFetch({model: 'crm.lead', id: data.lead});
        await thread?.fetchMessagesData({fetchParams: {around: data.message}});
    ''', lead=a['lead'], message=a['message'])
    before_end = await _s3_visibility(stale, 'a-stale-tab-before-end', stale_markers, 'present')
    _require(before_end['owner_active'] is True, 'The retained tab did not hold the active owner before logout.')
    lock = _Ui(target, MOBILE, await asyncio.to_thread(chrome.new_tab))
    await asyncio.to_thread(lock.open, '/web/login', 'body')
    async with _hold_sender(lock):
        await asyncio.to_thread(chrome._page_call, 'Page.bringToFront', target=page.tab)
        proxy.cut()
        await asyncio.to_thread(page.go_degraded)
        await _s3_saved_screen(page, 'a-warmed-screen', a)
        await _s3_visibility(page, 'a-warmed-controls', markers_a, 'present')
        entries_a, queued_a, before_a = await _s3_pending(page, a, 43001)
        screen = {'screen': markers_a['screen']}
        end_markers = stale_markers | screen | queued_a
        await asyncio.to_thread(_s3_watch_stale_end, stale, a['lead'], end_markers)
        start = len(proxy.events)
        network_start = len(await asyncio.to_thread(chrome.network_records))
        proxy.restore()
        await _s3_logout(page, mode, a['uid'])
    ended = await _s3_storage(page, 'a-ended')
    _require(ended['indexeddb']['journal']['owner'] == {'db': target.database.name, 'uid': a['uid'],
             'epoch': epoch_a, 'state': 'ended'}, 'The ending event did not retire the fixture owner epoch.')
    for tab, name in ((stale_form, 'a-stale-form'), (stale, 'a-stale-tab-signed-out')):
        await asyncio.to_thread(_s3_signed_out, tab, mode)
        signed_out = await _s3_visibility(tab, name, screen, 'absent')
        _require(signed_out['document'] != 'webclient', f'{name}: the stale tab did not leave the web client.')
    denied = await asyncio.to_thread(stale.evaluate,
                                     f'JSON.parse(sessionStorage.getItem({json.dumps(_S3_END_EVIDENCE)}))')
    _s3_evidence(target, 'a-stale-reads', denied)
    if denied is None:
        message = 'The stale tab navigated without reporting its ended-epoch checks.'
        raise EvidenceUnavailable(message)
    _require(not denied.get('probe_error'), f'The retained stale-tab readers failed: {denied.get("probe_error")}.')
    fenced = denied['visibility']
    _s3_verify_visibility('a-stale-tab', end_markers, 'absent', fenced)
    _require(fenced['owner_active'] is False and denied['lead_denied'] and denied['history_denied'],
             'The ended tab retained access to its saved lead or history.')
    epoch_b = await _s3_warm(page, 'b', b)
    proxy.cut()
    await asyncio.to_thread(page.go_degraded)
    await _s3_foreign(page, b, markers_a | queued_a, {epoch_a})
    await _fallback(page, f'{page.records["pipeline"]}?{urlencode({"db": peer.database.name})}')
    requests = await asyncio.to_thread(chrome.network_records, target_type='page', since=network_start)
    attempted = [row['url']['path'] for row in requests if row['target'] == stale.tab and
                 row['url'].get('path') in _S3_DISPATCH]
    forwarded = [event.route for event in proxy.events[start:] if event.route in _S3_DISPATCH]
    _s3_evidence(target, 'a-stale-dispatch', {'attempted': attempted, 'proxy': forwarded})
    _require(not attempted and not forwarded, 'The stale tab sent an offline write after ownership ended.')
    proxy.restore()
    await asyncio.to_thread(page.open, page.records['pipeline'], _PIPELINE)
    await asyncio.to_thread(_ready_for_primary, page)
    await asyncio.to_thread(_s3_open, page, b['lead'], action=b['action'])
    await asyncio.to_thread(page.visible, '.o-mail-Chatter', b['history'])
    proxy.cut()
    await asyncio.to_thread(page.go_degraded)
    await _s3_saved_screen(page, 'b-before-intake', b)
    entries_b, queued_b, before_b = await _s3_pending(page, b, 43002)
    proxy.restore()
    await _s3_replay(page, b, entries_b, before_b, 43002)
    _require(not await asyncio.to_thread(target.observer.ledger, keys=list(_keys(entries_a))),
             'A work reached the ledger under a different active user.')
    await _s3_logout(page, 'menu', b['uid'])
    await _s3_warm(secondary, 'c', c)
    proxy.cut()
    await asyncio.to_thread(secondary.go_degraded)
    foreign = {f'a-{key}': value for key, value in (markers_a | queued_a).items()}
    foreign.update({f'b-{key}': value for key, value in (_s3_markers(b) | queued_b).items()})
    await _s3_foreign(secondary, c, foreign, {epoch_a, epoch_b})
    proxy.restore()
    _require(not await asyncio.to_thread(peer.observer.ledger, keys=list(_keys(entries_a + entries_b))),
             'Work from the first database reached the second ledger.')
    await _s3_logout(secondary, 'menu', c['uid'])
    async with _hold_sender(lock):
        await asyncio.to_thread(page.login, 'a', prefill_login=True)
        await asyncio.to_thread(page.ready)
        await asyncio.to_thread(page.visible, _LIVE, '2 changes waiting to send')
        await _s3_visibility(page, 'a-recovered-queue', queued_a, 'present')
    await _s3_replay(page, a, entries_a, before_a, 43001)
    return {'mode': mode, 'owners': {'a': [target.database.name, a['uid']], 'b': [target.database.name, b['uid']],
                                    'c': [peer.database.name, c['uid']]}, 'evidence': str(target.directory)}


async def _s3_read_control(ui, lead, specification):
    def capture():
        return _s3_eval(ui, '''
            if (!crm.canCapture()) return false;
            const token = crm.beginLoad('s3-probe');
            const records = await env.services.orm.webRead('crm.lead', [data.lead], {specification: data.spec});
            const saved = await crm.capture('saveLead', [data.lead, {records, specification: data.spec}], token, Date.now());
            return saved ? records : false;
        ''', lead=lead, spec=specification)

    rows = await _eventually(capture, timeout=25, reason='The authorized control read never reached the saved snapshot.')
    _require(len(rows) == 1 and rows[0]['id'] == lead, 'The authorized control did not return the expected lead.')
    return rows


def _s3_watch_revalidation(ui, *, partner_lead=None):
    return _s3_eval(ui, '''
        window.__s3Revalidated = false;
        window.__s3Invalidated = [];
        window.__s3Fences = [];
        window.__s3PartnerReads = [];
        const {rpcBus} = odoo.loader.modules.get('@web/core/network/rpc');
        rpcBus.addEventListener('RPC:RESPONSE', ({detail}) => {
            const params = detail.data?.params;
            if (data.partnerLead && params?.model === 'crm.lead' &&
                params.method === 'web_read' && params.args?.[0]?.length === 1 &&
                params.args[0][0] === data.partnerLead && params.kwargs?.specification?.partner_id?.fields?.ref) {
                window.__s3PartnerReads.push({id: detail.data.id, error: detail.error?.exceptionName ?? null});
            }
        });
        rpcBus.addEventListener('RPC:REQUEST', ({detail}) => {
            if (detail.url === '/crm/offline/ready') {
                window.__s3Fences.push({checking: crm.state.checking, canReadSaved: crm.canUseSavedData()});
            }
        });
        env.bus.addEventListener('CRM_OFFLINE:READ_DATA_INVALIDATED', ({detail}) => {
            const observation = {all: !detail.ids, ids: detail.ids, checking: crm.state.checking,
                mail: [...env.services['mail.store']['mail.message'].records.values()]
                    .filter(message => message.thread?.model === 'crm.lead').map(message => message.id)};
            window.__s3Invalidated.push((async () => {
                const store = await crm.getStore();
                if (store) {
                    observation.savedLeads = await store.getSavedLeadIds();
                    observation.pipelines = (await store.listPipelineChoices())?.length;
                }
                return observation;
            })());
        });
        env.bus.addEventListener('CRM_OFFLINE:REVALIDATED', () => { window.__s3Revalidated = true; });
        return true;
    ''', partnerLead=partner_lead)


async def _s3_signature(ui):
    return await asyncio.to_thread(_s3_eval, ui, 'return (await crm.getStore()).getAccessSignature();')


def _s3_revocation_markers(case, facts):
    lead = facts['lead']
    if case in ('rules', 'late'):
        return {key: {'kind': 'history', 'id': lead, 'text': facts[f'{key}_text']}
                for key in ('activity', 'attachment')}
    value = 'opportunity_count' if case == 'group' else facts['partner_ref']
    return {case: {'kind': 'lead', 'id': lead, 'text': value}}


async def _s3_revocation(target, case):
    facts = await _s3_orm(target, f's3-{case}-prepare', 's3_revoke', case=case, phase='prepare', records=target.database.records)
    lead = facts['lead']
    ui, proxy = _Ui(target, MOBILE), target.proxy
    await asyncio.to_thread(ui.login, 'a')
    await asyncio.to_thread(ui.pipeline)
    await asyncio.to_thread(ui.ready)
    control = facts['control']
    _require(control != lead and facts['control_visible'], 'The independent fixture lead was not readable.')
    await _s3_read_control(ui, control, {'name': {}})
    await asyncio.to_thread(_s3_open, ui, lead)
    if case in ('group', 'partner'):
        # Retire the form's read without starting another boot refresh.
        await asyncio.to_thread(_s3_eval, ui, '''
            await env.services.action.doAction('crm.crm_lead_action_pipeline',
                {clearBreadcrumbs: true, forceLeave: true});
            return true;
        ''')
        await asyncio.to_thread(ui.visible, _PIPELINE)
        await asyncio.to_thread(ui.ready)
    if case == 'group':
        rows = await _s3_read_control(ui, lead, {'name': {}, 'partner_id': {'fields': {'opportunity_count': {}}}})
        expected_count = rows[0]['partner_id']['opportunity_count']
        actual = await asyncio.to_thread(_s3_eval, ui, '''
            const saved = await (await crm.getStore()).getLead(data.lead);
            return saved?.data.records.find(row => row.id === data.lead)?.partner_id?.opportunity_count;
        ''', lead=lead)
        _require(expected_count > 0 and actual == expected_count, 'The snapshot did not keep the authorized field value.')
    elif case == 'partner':
        rows = await _s3_read_control(ui, lead, {'name': {}, 'partner_id': {'fields': {'ref': {}}}})
        _require(rows[0]['partner_id']['ref'] == facts['partner_ref'], 'The lead read did not include the authorized partner value.')
    else:
        await asyncio.to_thread(ui.visible, '.o-mail-Chatter', facts['activity_text'])
        await asyncio.to_thread(ui.visible, '.o-mail-Chatter', facts['attachment_text'])
    markers = _s3_revocation_markers(case, facts)
    await _eventually(lambda: _s3_eval(ui, '''
        const store = await crm.getStore();
        if (!store) return false;
        for (const marker of data.markers) {
            const snapshot = await store[marker.kind === 'lead' ? 'getLead' : 'getHistory'](marker.id);
            if (!JSON.stringify(snapshot)?.includes(marker.text)) return false;
        }
        return true;
    ''', markers=list(markers.values())), timeout=25, reason='The live fixture did not persist the authorized values.')
    original = await _s3_signature(ui)
    await _s3_storage(ui, 'before-revocation')
    _require(original, 'The owner-checked store did not return an access signature.')
    controls = {'affected-lead': {'kind': 'lead', 'id': lead, 'text': facts['lead_name']},
                'independent-lead': {'kind': 'lead', 'id': control, 'text': facts['control_name']}}
    proxy.cut()
    await asyncio.to_thread(ui.go_degraded)
    await _s3_visibility(ui, 'before-revocation-markers', markers | controls, 'present')
    await asyncio.to_thread(_s3_watch_revalidation, ui, partner_lead=lead if case == 'partner' else None)
    revoked = await _s3_orm(target, f's3-{case}-commit', 's3_revoke', case=case, phase='revoke', records=target.database.records)
    denied = {'rules': ('activity_visible', 'attachment_visible'), 'group': ('field_visible',),
              'partner': ('partner_visible',)}[case]
    _require(revoked['lead_visible'] and revoked['control_visible'] and all(facts[k] and not revoked[k] for k in denied),
             'The committed fixture change did not revoke just the intended access while keeping both leads readable.')
    await _s3_visibility(ui, 'still-disconnected', markers, 'present')
    if case == 'partner':
        proxy.arm_read(_S3_READ, lead)
    proxy.restore()
    if case == 'partner':
        held = await proxy.wait_for('held', route=_S3_READ, lead_id=lead, timeout=30)
        at_refresh = await asyncio.to_thread(_s3_eval, ui, '''
            const saved = await (await crm.getStore()).getLead(data.lead);
            return {old_partner: saved?.data.records.find(row => row.id === data.lead)?.partner_id?.ref === data.ref,
                    can_show_saved: crm.canUseSavedData()};
        ''', lead=lead, ref=facts['partner_ref'])
        _s3_evidence(target, 'partner-before-refresh', {'held': asdict(held), 'browser': at_refresh})
        _require(at_refresh == {'old_partner': True, 'can_show_saved': False},
                 'The previous partner value did not stay withheld until the per-lead refresh.')
        proxy.release_read(_S3_READ, lead)
        await proxy.wait_for('browser_delivery', request_id=held.request_id, after=held.index)
    await asyncio.to_thread(ui.wait, 'window.__s3Revalidated === true', timeout=40)
    if case == 'partner':
        refresh = await _eventually(lambda: _s3_eval(ui, '''
            const store = await crm.getStore();
            const saved = await store.getLead(data.lead);
            const refreshed = saved?.data.records.find(row => row.id === data.lead);
            const independent = await store.getLead(data.control);
            const denied = window.__s3PartnerReads.filter(row => row.error === 'odoo.exceptions.AccessError');
            return refreshed?.name === data.name && !JSON.stringify(refreshed).includes(data.ref) &&
                independent?.data.records.some(row => row.id === data.control && row.name === data.controlName) &&
                denied.length > 0 && {denied, retained: [refreshed.id, data.control]};
        ''', lead=lead, name=facts['lead_name'], ref=facts['partner_ref'], control=control,
            controlName=facts['control_name']), timeout=40,
            reason='The background refresh did not replace the denied partner value and retain both authorized leads.')
        _s3_evidence(target, 'partner-after-refresh', refresh)
    signature = await _s3_signature(ui)
    await _s3_storage(ui, 'after-revalidation')
    invalidated = await asyncio.to_thread(ui.evaluate, 'Promise.all(window.__s3Invalidated)')
    fences = await asyncio.to_thread(ui.evaluate, 'window.__s3Fences')
    _s3_evidence(target, 'revalidation-order', {'invalidation': invalidated, 'fences': fences,
                                               'changed_signature': signature != original})
    _require(fences and all(row['checking'] and not row['canReadSaved'] for row in fences),
             'The client did not withhold saved reads while revalidating access.')
    if case == 'partner':
        _require(signature == original, 'Revoking only partner access changed the access signature.')
    else:
        _require(signature and signature != original and any(row['all'] and row['checking'] and not row['mail'] and
                 row.get('savedLeads') == [] and row.get('pipelines') == 0 for row in invalidated),
                 'A signature change did not clear all lead snapshots and in-memory chatter before revalidation finished.')
    await asyncio.to_thread(_s3_open, ui, lead)
    live = await asyncio.to_thread(_s3_eval, ui, '''
        const rows = await env.services.orm.webRead('crm.lead', data.leads.map(lead => lead.id),
            {specification: {name: {}}});
        return data.leads.every(lead => rows.some(row => row.id === lead.id && row.name === lead.text));
    ''', leads=list(controls.values()))
    _require(live, 'The normal authorized read did not return both leads.')
    screen = await asyncio.to_thread(ui.text, 'body')
    _require(all(marker['text'] not in screen for marker in markers.values()), 'The screen still showed revoked data.')
    proxy.cut()
    await asyncio.to_thread(ui.go_degraded)
    await _s3_visibility(ui, 'after-revalidation-markers', markers, 'absent')
    if case == 'partner':
        await _s3_visibility(ui, 'after-revalidation-controls', controls, 'present')
    proxy.restore()
    return {'case': case, 'lead': lead, 'signature_changed': signature != original, 'evidence': str(target.directory)}


async def _s3_late(target):
    facts = await _s3_orm(target, 's3-late-prepare', 's3_revoke', case='late', phase='prepare', records=target.database.records)
    ui, proxy = _Ui(target, MOBILE), target.proxy
    lead = facts['lead']
    await asyncio.to_thread(ui.login, 'a')
    await asyncio.to_thread(ui.pipeline)
    await asyncio.to_thread(ui.ready)
    await asyncio.to_thread(_s3_open, ui, lead)
    await asyncio.to_thread(ui.visible, '.o-mail-Chatter', facts['activity_text'])
    await asyncio.to_thread(_s3_watch_revalidation, ui)
    proxy.arm_read(_S3_READ, lead, reply=True)
    try:
        await asyncio.to_thread(_s3_eval, ui, '''
            const token = crm.beginLoad('s3-held-read');
            const specification = {name: {}, activity_ids: {fields: {summary: {}}}};
            window.__s3Late = env.services.orm.webRead('crm.lead', [data.lead], {specification}).then(async records => ({
                contains_old_activity: JSON.stringify(records).includes(data.text), current_load: crm.isLoadCurrent(token),
                saved: await crm.capture('saveLead', [data.lead, {records, specification}], token, Date.now()),
            }));
            return true;
        ''', lead=lead, text=facts['activity_text'])
        held = await proxy.wait_for('held', route=_S3_READ, lead_id=lead)
        response = await proxy.wait_for('upstream_response_complete', request_id=held.request_id)
        _require(response.status == 200 and response.index < held.index, 'The old read was not completed before revocation.')
        revoked = await _s3_orm(target, 's3-late-commit', 's3_revoke', case='late', phase='revoke', records=target.database.records)
        _require(revoked['lead_visible'] and not revoked['activity_visible'], 'The fixture did not revoke the old activity.')
        await asyncio.to_thread(_s3_eval, ui, 'await crm.offline.revalidateKeyed("crm"); return true;')
        await asyncio.to_thread(ui.wait, 'window.__s3Revalidated === true')
        proxy.release_read(_S3_READ, lead)
        delivered = await proxy.wait_for('browser_delivery', request_id=held.request_id, after=held.index)
        old = await asyncio.to_thread(ui.evaluate, 'window.__s3Late')
        _s3_evidence(target, 'held-reply', {'reply': asdict(delivered), 'client': old})
        _require(old == {'contains_old_activity': True, 'current_load': False, 'saved': False},
                 'The late old result was not positively observed and rejected as obsolete.')
        await asyncio.to_thread(_s3_open, ui, lead)
        _require(facts['activity_text'] not in await asyncio.to_thread(ui.text, 'body'),
                 'The late response restored a revoked activity to the screen.')
    finally:
        proxy.disarm()
    return {'request_id': held.request_id, 'evidence': str(target.directory)}


async def run_s3(open_target, open_shared, *, progress):
    checks = {}

    def save(name, result):
        checks[name] = result
        progress(_aggregate(checks))

    for mode in ('menu', 'identity', 'expiry'):
        async def shared():
            async with open_shared(f's3-{mode}') as (target, peer):
                return await _s3_shared(target, peer, mode)
        save(f'{mode}_shared_profile', await _collect(shared))
    for case in ('rules', 'group', 'partner'):
        save(f'{case}_revocation', await _live_check(open_target, f's3-{case}',
                                                   lambda target: _s3_revocation(target, case)))
    save('late_reply', await _live_check(open_target, 's3-late', _s3_late))
    return _aggregate(checks)


async def _arrange_outcome(target, variant, name, mutation):
    if name == 'unsafe_no_effect':
        fixture_file = Path(__file__).with_name('fixtures.py').resolve()
        script = f"import runpy\nrunpy.run_path({str(fixture_file)!r})['_orm_entry'](env, 'sentinel', {{'enabled': True}})\n"
    else:
        records = target.database.records
        lead = records['leads'][variant.fixture]
        activity = records['activities'].get(variant.fixture, 0)
        other = records['users']['b']
        script = (f"lead = env['crm.lead'].browse({lead})\nactivity = env['mail.activity'].browse({activity})\n"
                  f'other = {other}\n{mutation}\nenv.cr.commit()\n')
    await _fixture_shell(target, 'mutation', script)


_REVIEW_ENTRY = '.o_crm_offline_review_entry'
_GUARD_PENDING = "The server can't receive offline changes yet. They will be sent when it can."
_SIGN_IN = 'Sign in again to send your changes'
_G5_REVIEW = {
    'activity_done': ('Mark an activity done', ['Fixture activity feedback']),
    'activity_deleted': ('Mark an activity done', ['Fixture activity feedback']),
    'won_state': ('Mark as won', []),
    'unsafe_no_effect': ('Edit a lead', ['Priority: 1']),
}


def _outcome_evidence(target, **data):
    (target.directory / 'outcome.json').write_text(json.dumps(data, default=str, indent=2) + '\n')


def _review_rows(ui):
    return ui.evaluate(f'''[...document.querySelectorAll({json.dumps(_REVIEW_ENTRY)})]
        .filter(row => row.getClientRects().length).map(row => ({{
            action: row.querySelector('strong')?.textContent.trim(),
            time: row.querySelector('time')?.dateTime,
            displayedTime: row.querySelector('time')?.textContent.trim(),
            status: row.querySelector('time + span')?.textContent.trim(),
            reason: row.querySelector(':scope > div > p')?.textContent.trim(),
            input: [...row.querySelectorAll('.o_crm_offline_review_input')].map(node => node.textContent.trim()),
            buttons: [...row.querySelectorAll('button')].map(node => node.innerText.trim().replace(/\\s+/g, ' ')),
            text: row.innerText.trim().replace(/\\s+/g, ' '),
        }}))''')


def _check_review(row, entry, *, action, reason, inputs, retry):
    controls = ['Try again Sends after your later changes.', 'Discard'] if retry else ['Discard']
    timestamp = datetime.fromtimestamp(entry['time'] / 1000, UTC).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    _require(row.get('action') == action and row.get('status') == 'Not sent', 'Review has the wrong action or status.')
    _require(row.get('time') == timestamp and row.get('displayedTime'), 'Review did not show the time of intake.')
    _require(row.get('reason') == reason and row.get('input') == inputs, 'Review did not show the reason and only the rep’s input.')
    _require(row.get('buttons') == controls, 'Review offered the wrong controls.')
    expected = [action, row['displayedTime'], 'Not sent', reason]
    if inputs:
        expected.extend(['Your input', *inputs])
    _require(row['text'] == ' '.join([*expected, *controls]), 'Review exposed text outside its allowed fields.')


def _watch_outcome(ui):
    return ui.evaluate(f'''(() => {{
        const key = 'crm-gate-status-observed';
        const texts = new Set();
        const {{rpcBus}} = odoo.loader.modules.get('@web/core/network/rpc');
        const errors = [];
        sessionStorage.removeItem(key);
        sessionStorage.removeItem('crm-gate-guard-errors');
        rpcBus.addEventListener('RPC:RESPONSE', ({{detail: {{data, error}}}}) => {{
            const exception = error?.exceptionName;
            const reason = error?.data?.arguments?.[0];
            if (data?.params?.offline?.op && exception === 'odoo.addons.crm.controllers.offline.OfflineGuardUnavailable'
                && ['changed', 'not_ready'].includes(reason)) {{
                errors.push({{id: data.id, exception, reason}});
                sessionStorage.setItem('crm-gate-guard-errors', JSON.stringify(errors));
            }}
        }});
        new MutationObserver(() => {{
            const status = Array.from(document.querySelectorAll({json.dumps(_LIVE + ' > span')}),
                                      node => node.textContent.trim()).filter(Boolean).join('\\n');
            if (status && !texts.has(status)) {{
                texts.add(status);
                sessionStorage.setItem(key, JSON.stringify([...texts]));
            }}
        }}).observe(document.body, {{childList: true, subtree: true, characterData: true, attributes: true}});
        return true;
    }})()''')


def _outcome_copy(ui):
    return ui.evaluate('JSON.parse(sessionStorage.getItem("crm-gate-status-observed") || "[]")')


def _pending_rows(chrome, entries, state):
    rows = {row['key']: row for row in _journal(chrome)['queue']}
    keys = [entry['key'] for entry in entries]
    return [rows[key] for key in keys] if all(rows.get(key, {}).get('state') == state for key in keys) else None


async def _delivered(target, key, *, after=0):
    return await target.proxy.wait_for('terminal', op=key, after=after, timeout=drain_window(PLANNED_OUTAGE))


def _require_no_baseline_save(target, after):
    _require(not any(_BASELINE_WRITE.fullmatch(event.route) for event in _proxy_writes(target.proxy, after)),
             'The pending CRM write reached a baseline route.')


async def _wait_saved_lead(ui, fixture):
    lead = ui.records['leads'][fixture]
    saved = f'Boolean((await store.getLead({lead}))?.data.records.some(row => row.id === {lead}))'
    await _eventually(lambda: _crm_store(ui, saved), timeout=25,
                      reason=f'The lead form for {fixture} was not saved before the cut.')


def _open_capture_ready_form(ui, fixture, *, capture_pipeline=False):
    ui.visible(_PIPELINE)
    _ready_for_primary(ui)
    ui.wait('odoo.__WOWL_DEBUG__.root.env.crmOffline.canCapture()')
    if capture_pipeline:
        lead = ui.records['leads'][fixture]
        saved_pipeline = f'''(async () => {{
            const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
            const saved = await (await crm.getStore())?.getPipeline();
            return saved?.viewType === 'kanban' && saved.actionId === crm.action.currentController?.action.id &&
                saved.leadIds.includes({lead});
        }})()'''
        if not ui.evaluate(saved_pipeline):
            _refresh_crm_pipeline(ui)
            ui.wait(saved_pipeline)
    _switch_lead(ui, fixture)


async def _open_outcome_lead(target, fixture, *, capture_pipeline=False, warm_owner=False):
    ui = _Ui(target, DESKTOP if warm_owner else MOBILE)
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    if warm_owner:
        await asyncio.to_thread(ui.wait, '''(async () => {
            const crm = odoo.__WOWL_DEBUG__?.root?.env?.crmOffline;
            return Boolean(crm?.ownerActive && (await crm.getStore()));
        })()''')
        ui.viewport = MOBILE
        await asyncio.to_thread(target.chrome.configure_viewport, MOBILE)
        await asyncio.to_thread(ui.pipeline)
    await asyncio.to_thread(_open_capture_ready_form, ui, fixture, capture_pipeline=capture_pipeline)
    await _wait_saved_lead(ui, fixture)
    lead = ui.records['leads'][fixture]
    await asyncio.to_thread(ui.wait, f'''(() => {{
        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        const facts = crm.view?.operationFacts?.({{kind: 'call_kw', params: {{args: [[{lead}]]}}}});
        return facts?.recordKnown && facts.canWrite && {_model_root(False)}?.resId === {lead};
    }})()''')
    await asyncio.to_thread(_watch_outcome, ui)
    return ui


async def _save_values(ui, values, *, align='nearest', pointer=True):
    for name, value in values.items():
        selector = f'{_FORM} [name={name}] :is(input, textarea)'
        if pointer:
            await asyncio.to_thread(ui.edit, selector, value, hit_test=True, align=align)
        else:
            await asyncio.to_thread(ui.wait, f'''(() => {{
                const input = {ui._find(selector + ':not(:disabled,[readonly])')};
                input?.focus();
                return Boolean(input && document.activeElement === input);
            }})()''')
            await asyncio.to_thread(ui.key, 'a', modifiers=2)
            await asyncio.to_thread(ui.chrome.type_text, value, target=ui.tab)
            await asyncio.to_thread(ui.key, 'Tab')
    expected = {name: int(value) if name == 'expected_revenue' else value for name, value in values.items()}
    await asyncio.to_thread(ui.wait, f'''(() => {{
        const changes = {_model_root(False)}?._getChanges();
        return changes && Object.entries({json.dumps(expected)}).every(([name, value]) => changes[name] === value);
    }})()''')
    if pointer:
        await asyncio.to_thread(ui.choose, _SAVE)
    else:
        await asyncio.to_thread(ui.wait, f'''(() => {{
            const button = {ui._find(_SAVE + ':not(:disabled)')};
            if (!button || !button.checkVisibility({{visibilityProperty: true}})) return false;
            button.click();
            return true;
        }})()''')


async def _queue_changes(target, ui, *changes, align='nearest'):
    previous = _keys((await asyncio.to_thread(_journal, target.chrome))['queue'])
    for values in changes:
        try:
            await _save_values(ui, values, align=align)
            (entry,) = await _eventually(lambda: _fresh_entries(target.chrome, previous, 1), timeout=20,
                                         reason='The edit did not reach the durable journal.')
            if len(changes) > 1:
                await asyncio.to_thread(ui.wait, f'''(() => {{
                    const record = {_model_root(False)};
                    return record && !record.dirty && !record.model.crmSave;
                }})()''')
        except (EvidenceFailure, TimeoutError):
            facts = await asyncio.to_thread(ui.evaluate, f'''(() => {{
                const crm = odoo.__WOWL_DEBUG__?.root?.env?.crmOffline;
                const record = {_model_root(False)};
                const fields = {json.dumps(list(values))}.map(name => {{
                    const input = [...document.querySelectorAll(`.o_form_view [name="${{name}}"] :is(input, textarea)`)]
                        .find(element => element.getClientRects().length);
                    const bounds = input?.getBoundingClientRect();
                    const hit = bounds && document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
                    return {{name, value: input?.value, readOnly: input?.readOnly, disabled: input?.disabled,
                        bounds: bounds?.toJSON(), hit: hit && {{tag: hit.tagName, class: hit.getAttribute('class')}}}};
                }});
                return {{fields, status: document.querySelector({json.dumps(_LIVE)})?.innerText,
                    focus: document.activeElement?.closest('.o_field_widget')?.getAttribute('name'),
                    id: record?.resId, changes: record?._getChanges(), saving: Boolean(record?.model.crmSave),
                    dialogs: [...document.querySelectorAll('.o_dialog, .o_notification')].map(node => node.innerText),
                    degraded: crm?.isDegraded(), keyAvailable: crm?.state.keyAvailable,
                    savedLeadIds: [...(crm?.state.leadIds || [])]}};
            }})()''')
            _outcome_evidence(target, expected=values, form=facts, journal=await asyncio.to_thread(_journal, target.chrome))
            raise
        previous.add(entry['key'])
        yield entry


async def _queue_outcome_stage(target, ui, name, stage):
    previous = _keys((await asyncio.to_thread(_journal, target.chrome))['queue'])
    await asyncio.to_thread(ui.stage, name)
    await asyncio.to_thread(ui.wait, f'{_model_root(False)}?.data.stage_id?.id === {stage}')
    await asyncio.to_thread(ui.choose, _SAVE)
    (entry,) = await _eventually(lambda: _fresh_entries(target.chrome, previous, 1), timeout=20,
                                 reason='The second form change did not reach the durable journal.')
    return entry


async def _assert_applied(target, entries, *, after):
    rows = await _wait_commit(target, entries, timeout=drain_window(PLANNED_OUTAGE))
    _require([row['key'] for row in rows] == [entry['key'] for entry in entries]
             and all(row['outcome'] == 'applied' for row in rows), 'The original keys did not apply once in order.')
    await _eventually(lambda: _entry_settled(target.chrome, entries), timeout=drain_window(PLANNED_OUTAGE),
                      reason='Committed changes did not leave the browser queue.')
    _require_no_baseline_save(target, after)
    return rows


async def _g5_outcome(target, name, specification):
    variant_id, mutation, reason, copy = specification
    variant = next(variant for variant in VARIANTS if variant.id == variant_id)
    ui = _Ui(target, MOBILE)
    fixture, chrome, proxy = target.fixtures, target.chrome, target.proxy
    await asyncio.to_thread(ui.login, _role(ui.records, variant))
    unsafe = name == 'unsafe_no_effect'
    stage_move = variant.id == 'V1'
    if variant.fixture and (unsafe or not variant.pipeline):
        await asyncio.to_thread(_open_capture_ready_form, ui, variant.fixture, capture_pipeline=stage_move)
        await _wait_saved_lead(ui, variant.fixture)
    else:
        await asyncio.to_thread(_prepare, ui, variant)
        await asyncio.to_thread(_ready_for_primary, ui)
    if stage_move:
        previous_form = await asyncio.to_thread(ui.evaluate, f'''({{
            epoch: odoo.__WOWL_DEBUG__.root.env.crmOffline.owner.epoch,
            context: {_model_root(False)}.context,
        }})''')
    if variant.id == 'V19':
        await asyncio.to_thread(ui.visible, '.o-mail-Activity', f'Offline Gate Call {variant.fixture}')
    before = _keys((await asyncio.to_thread(_journal, chrome))['queue'])
    high = await asyncio.to_thread(target.observer.lead_high_watermark)

    async def intake(*, offline):
        mark = len(proxy.events)
        if unsafe:
            await asyncio.to_thread(ui.choose, f'{_FORM} [name=priority] button.o_priority_star')
            await asyncio.to_thread(ui.wait, f'{_model_root(False)}?.data.priority === "1"')
            await asyncio.to_thread(ui.click, _SAVE)
        else:
            await asyncio.to_thread(_ordinary_action, ui, variant, offline=offline)
        return await _wait_intake(chrome, proxy, before, 1, after=mark,
                                  reason='The ordinary action was not recorded before the fixture changed.')

    try:
        if variant.id in ('V3', 'V12', 'V19'):
            async with _hold_sender(ui):
                entries = await intake(offline=False)
                proxy.cut()
            await asyncio.to_thread(ui.go_degraded)
        else:
            proxy.cut()
            await asyncio.to_thread(ui.go_degraded)
            if stage_move:
                await asyncio.to_thread(_reopen_saved_stage_form, ui, variant.fixture, previous_form)
            entries = await intake(offline=True)
        (entry,) = entries
        await _arrange_outcome(target, variant, name, mutation)
        snapshot = await asyncio.to_thread(_snap, target.observer, ui.records, variant, high)
        webhook_before = fixture.webhook.count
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
        await asyncio.to_thread(ui.visible, _REVIEW_ENTRY, copy)
        review = await asyncio.to_thread(_review_rows, ui)
        if stage_move:
            action, inputs = 'Move to another stage', [f"Stage: {ui.records['stages']['qualified']:,}"]
        else:
            action, inputs = _G5_REVIEW[name]
        _require(len(review) == 1, 'Review did not retain exactly one rejection.')
        ledger = await _wait_commit(target, entries, timeout=window)
        _outcome_evidence(target, ledger=ledger, entry=row, review=review)
        _check_review(review[0], entry, action=action, reason=copy, inputs=inputs, retry=True)
        _require(ledger[0]['outcome'] == 'rejected', 'The business refusal was not recorded as rejected.')
    else:
        ledger = await _wait_commit(target, entries, timeout=window)
        _require(ledger[0]['outcome'] == 'noop', 'The current target state did not settle as a no-op.')
        await _eventually(lambda: _entry_settled(chrome, entries), timeout=window, reason='The no-op stayed queued.')
        status = await _eventually(lambda: _settlement(ui, f'{_FORM}, {_PIPELINE}'), timeout=window,
                                   reason='The retired no-op still showed a backlog or review entry.')
        alert = await asyncio.to_thread(ui.text, '.o_notification, .o_dialog [role=dialog]')
        _outcome_evidence(target, ledger=ledger, status=status, alert=alert)
        _require(not alert, 'A retired no-op showed an alert.')
    await _delivered(target, entry['key'])
    final = await asyncio.to_thread(_snap, target.observer, ui.records, variant, high)
    effects = _effects(snapshot, final, fixture.webhook.count - webhook_before)
    _check_effects(variant.id, effects, None, outcome=ledger[0]['outcome'])
    _require(_typed_eq(final, snapshot), 'The rejected or no-op attempt changed committed business state.')
    if sentinel is not None:
        final_count = await asyncio.to_thread(fixture.sentinel_count, target.database, source=fixture.repository)
        _require(final_count == sentinel, 'The guarded refusal ran the automation sentinel.')
    return {'outcome': reason or 'noop', 'business_unchanged': True, 'effects': effects, 'op': entry['key']}


async def _expire_session(target, owner):
    await _fixture_shell(target, 'expire-session',
                         f"sessions = env['res.session'].search([('user_id', '=', {owner}), ('revoked', '=', False)])\n"
                         'if len(sessions) != 1:\n    raise ValueError("Expected one active fixture session.")\n'
                         'sessions._revoke()\nenv.cr.commit()\n')


async def _expire_pending_replay(target, keys, owner):
    proxy = target.proxy
    window = drain_window(PLANNED_OUTAGE)
    with proxy.pause_replays(keys):
        proxy.restore()
        held = await proxy.wait_for('replay_paused', op=keys[0], timeout=window)
        await _expire_session(target, owner)
        _require(not any(event.kind == 'forwarded' and event.op in keys for event in proxy.events),
                 'A queued change reached Odoo before the session was revoked.')
    reply = await proxy.wait_for('browser_delivery', op=keys[0], after=held.index, timeout=window)
    delivery = await proxy.wait_for('terminal', op=keys[0], request_id=reply.request_id, after=reply.index, timeout=window)
    _require(delivery.disposition == 'delivered' and delivery.status == 200,
             'Replay did not receive the authentication reply.')
    return held, delivery


def _sign_in_guidance(ui):
    status = '.oe_login_form [role="status"]'
    ui.visible('input[name=login]')
    ui.visible(status)
    return [ui.text(status)]


def _paused_journal(ui, entries):
    return ui.evaluate(f'''new Promise((resolve, reject) => {{
        const open = indexedDB.open('offline_queue');
        open.onerror = () => reject(open.error);
        open.onupgradeneeded = () => open.transaction.abort();
        open.onsuccess = () => {{
            const db = open.result;
            const tx = db.transaction('queue');
            tx.oncomplete = () => db.close();
            tx.onabort = () => {{ db.close(); reject(tx.error); }};
            const rows = tx.objectStore('queue').getAll();
            rows.onsuccess = () => resolve(rows.result.filter(row => {json.dumps([e['key'] for e in entries])}
                .includes(row.key)).map(({{key, seq, state, reason}}) => ({{key, seq, state, reason}})));
        }};
    }})''')


async def _g5_session(target):
    ui = await _open_outcome_lead(target, 'stage', warm_owner=True)
    proxy, observer = target.proxy, target.observer
    lead = ui.records['leads']['stage']
    name = 'Offline Gate Resumed Opportunity'
    original = await asyncio.to_thread(observer.business_snapshot, [lead])
    proxy.cut()
    try:
        await asyncio.to_thread(ui.go_degraded)
        entries = [entry async for entry in _queue_changes(target, ui, {'expected_revenue': '38101'}, {'name': name})]
        keys = [entry['key'] for entry in entries]
        owner = ui.records['users'][ui.records['action_owners']['default']]
        held, delivery = await _expire_pending_replay(target, keys, owner)
    finally:
        proxy.restore()
    guidance = await asyncio.to_thread(_sign_in_guidance, ui)
    paused = sorted(await asyncio.to_thread(_paused_journal, ui, entries), key=lambda row: row['seq'])
    reply = {'transport': asdict(delivery), 'cdp': await asyncio.to_thread(_wire, target.chrome, keys[0])}
    _outcome_evidence(target, paused=paused, guidance=guidance, reply=reply)
    _require(paused == [dict(key=entry['key'], seq=entry['seq'], state='paused', reason='session_expired')
                        for entry in entries], 'Session expiry did not durably pause the original work in order.')
    retained = await asyncio.to_thread(_journal, target.chrome)
    _require(not retained['queue'], 'The signed-out browser could still read the queue as an active owner.')
    _require(_typed_eq(await asyncio.to_thread(observer.business_snapshot, [lead]), original)
             and not await asyncio.to_thread(observer.ledger, keys=keys),
             'A paused change had a server effect before sign-in.')
    _require(not any(event.kind == 'received' and event.op in keys[1:] for event in proxy.events),
             'A later queued change was sent before sign-in.')
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    ledger = await _assert_applied(target, entries, after=held.index)
    final = await asyncio.to_thread(observer.business_snapshot, [lead])
    lead_after = final['rows']['crm_lead'][0]
    _outcome_evidence(target, paused=paused, guidance=guidance, reply=reply, ledger=ledger, final=final)
    _require(lead_after['expected_revenue'] == 38101 and lead_after['name'] == name
             and all(row['user_id'] == owner and row['res_ids'] == {'crm.lead': [lead]} for row in ledger),
             'The original owner did not recover both changes.')
    _require(guidance == [_SIGN_IN], 'Session expiry did not show only sign-in guidance without a count or input.')
    return {'session_paused_resumed': True}


def _create_facts(ui):
    stage_id = ui.records['stages']['new']
    return f'''(() => {{
        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        const facts = crm.view?.quickCreateFacts?.({stage_id});
        return {{ ...facts, ...crm.getCapability('quick_create', facts), degraded: crm.isDegraded() }};
    }})()'''


def _prime_create_pipeline(ui):
    stages = ui.records['stages']
    _f2_save_kanban(ui, stages=(stages['new'], stages['qualified']))
    _prime_pending_create(ui)
    ui.wait(f'''(({{degraded, canWrite, status}}) =>
        !degraded && canWrite && status === 'protected_write')({_create_facts(ui)})''')


async def _open_create_pipeline(ui):
    await asyncio.to_thread(ui.login, ui.records['action_owners']['default'])
    await asyncio.to_thread(ui.visible, _PIPELINE)
    await asyncio.to_thread(_ready_for_primary, ui)
    await asyncio.to_thread(_prime_create_pipeline, ui)


async def _queue_create_move(target, ui):
    chrome, proxy = target.chrome, target.proxy
    variant = next(variant for variant in VARIANTS if variant.id == 'V9')
    previous = _keys((await asyncio.to_thread(_journal, chrome))['queue'])
    proxy.cut()
    mark = len(proxy.events)
    try:
        await asyncio.to_thread(ui.go_degraded)
        await asyncio.to_thread(_ordinary_action, ui, variant, offline=True)
        entries = await _wait_intake(chrome, proxy, previous, 2, after=mark,
                                     reason='Offline quick create and its stage move did not both reach the durable journal.')
        _require(len(entries) == 2, 'The two controls queued extra changes.')
        create, move = entries
        _require(create['creates'], 'Quick create queued an operation other than create.')
        _require(move.get('dependency') == create['key'], 'The stage move is not attached to the pending create.')
    except (EvidenceFailure, TimeoutError):
        projection = f'''(async () => {{
            const root = {_model_root(True)};
            const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
            const overlays = await crm.getOverlays();
            return {{team: root?.context.default_team_id, groupedBy: root?.groupByField?.name,
                canRefresh: root?.model._canRefreshCrmLoad(root.model.crmLoad),
                groups: root?.groups.map(group => ({{stage: group.value, folded: group.isFolded,
                    placeholders: group.records.filter(record => record.crmPlaceholder).map(record => record.crmPlaceholder)}})),
                creates: overlays.filter(row => row.creates).map(row => ({{key: row.key, state: row.state,
                    action: row.value.action, stage: row.value.request.params.args[1].stage_id,
                    defaultStage: row.value.request.params.kwargs.context.default_stage_id,
                    team: row.value.request.params.kwargs.context.default_team_id,
                    expectedInput: row.value.request.params.args[1].name === {json.dumps(_CREATED_NAME)}}})),
                visibleCards: [...document.querySelectorAll('.o_kanban_record')].filter(card =>
                    card.querySelector('[data-crm-offline-action="pending_lead"]')).map(card => card.className)}};
        }})()'''
        _outcome_evidence(target, create_facts=await asyncio.to_thread(ui.evaluate, _create_facts(ui)),
                          projection=await asyncio.to_thread(ui.evaluate, projection),
                          journal=await asyncio.to_thread(_journal, target.chrome),
                          status=await asyncio.to_thread(ui.text, _STATUS))
        raise
    return create, move


def _withheld_reply(chrome, key):
    for row in _wire(chrome, key):
        receipt = row.get('body', {}).get('value', {}).get('result', {}).get('offline_applied', {})
        if receipt.get('withheld') is True:
            return receipt
    return None


async def _g5_withheld(target):
    chrome, observer, proxy = target.chrome, target.observer, target.proxy
    ui = _Ui(target, MOBILE)
    await _open_create_pipeline(ui)
    high = await asyncio.to_thread(observer.lead_high_watermark)

    def created_leads():
        return observer.business_snapshot(team_ids=ui.records['teams'], created_after_id=high)

    with ExitStack() as replies:
        try:
            async with _hold_sender(ui):
                create, move = await _queue_create_move(target, ui)
                key = create['key']
                proxy.arm(VARIANTS[0].route, key, 'hold_reply')
                mark = len(proxy.events)
                proxy.restore()
                window = _RecoveryWindow(proxy.events[-1].timestamp, drain_window(PLANNED_OUTAGE))
                await asyncio.to_thread(ui.wait, '''(() => {
                    const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
                    return !crm.offline.isOffline() && crm.offline.getKeyedReadiness('crm')?.ready;
                })()''', window.remaining())
                _require_no_primary_write(proxy, mark)
                replies.enter_context(proxy.pause_unkeyed_post_replies())
        finally:
            proxy.restore()
        held = await proxy.wait_for('held', op=key, timeout=window.remaining())
        (created,) = (await asyncio.to_thread(created_leads))['rows']['crm_lead']
        _require(created['name'] == _CREATED_NAME, 'The withheld response did not follow the requested create.')
        ledger = await asyncio.to_thread(observer.ledger, keys=[key, move['key']])
        _require(len(ledger) == 1 and ledger[0]['key'] == key and ledger[0]['outcome'] == 'applied',
                 'The create did not commit independently of its dependent.')
        _require([event.request_id for event in _proxy_writes(proxy, mark)] == [held.request_id],
                 'An extra write reached the proxy before the create reply was lost.')
        proxy.cut()
    try:
        await _fixture_shell(target, 'revoke-created-lead',
                             f"env['crm.lead'].browse({created['id']}).write({{'user_id': {ui.records['users']['b']}}})\n"
                             'env.cr.commit()\n')
        revoked = await asyncio.to_thread(created_leads)
    finally:
        proxy.restore()
    receipt = await _eventually(lambda: _withheld_reply(chrome, key), timeout=drain_window(PLANNED_OUTAGE),
                                reason='The same-key resend did not deliver a withheld receipt.')
    _require(receipt == {'key': _key_digest(key), 'res_ids': {'crm.lead': []}, 'withheld': True},
             'The withheld receipt did not match the create key and empty lead ID list.')
    (dependent,) = await _eventually(lambda: _pending_rows(chrome, [move], 'rejected'), timeout=20,
                                     reason='The dependent did not become rejected.')
    journal = await asyncio.to_thread(_journal, chrome)
    resolution = await asyncio.to_thread(_dependency_state, ui, (create, move))
    if resolution is not None:
        resolution['placeholder_key_present'] = resolution.pop('mapping')
    stage = ui.records['stages']['qualified']
    arguments = await asyncio.to_thread(_journal_args, ui, move['key'])
    dependent_args_match = _typed_eq(arguments, [[key], {'stage_id': stage}])
    dependent_requests = sum(event.kind == 'received' and event.op == move['key'] for event in proxy.events)
    business_unchanged = _typed_eq(await asyncio.to_thread(created_leads), revoked)
    evidence = dict(received=receipt, journal=journal, resolution=resolution, lead=created,
                    dependent_args_match=dependent_args_match, dependent_requests=dependent_requests,
                    business_unchanged=business_unchanged)
    _outcome_evidence(target, **evidence, ledger=ledger)
    _require(dependent['reason'] == 'create_withheld' and _keys(journal['queue']) == {move['key']}
             and resolution == {'source': None, 'dependent': 'rejected', 'dependency': None, 'placeholder_key_present': True},
             'Withholding did not retire the create and leave a rejected, unlinked dependent and placeholder key.')
    _require(dependent_args_match, 'The rejected dependent did not retain the original placeholder and exact stage arguments.')
    _require(not dependent_requests and business_unchanged, 'The rejected dependent reached the server or had an effect.')
    _require_no_baseline_save(target, held.index)
    await asyncio.to_thread(ui.click, f'{_STATUS} button', 'Review')
    reason = 'The new opportunity is no longer available to you.'
    await asyncio.to_thread(ui.visible, _REVIEW_ENTRY, reason)
    review = await asyncio.to_thread(_review_rows, ui)
    ledger = await asyncio.to_thread(observer.ledger, keys=[key, move['key']])
    _outcome_evidence(target, **evidence, ledger=ledger, review=review)
    _require(len(ledger) == 1 and ledger[0]['duplicate_count'] == 1 and len(review) == 1,
             'The withheld replay did not have exactly one duplicate and one dependent rejection.')
    _check_review(review[0], move, action='Move to another stage', reason=reason,
                  inputs=[f'Stage: {stage:,}'], retry=False)
    return {'create_receipt_withheld': True, 'withheld_dependents_rejected': True}


def _guard_error(ui, held, reason):
    request = next(event for event in ui.target.proxy.events
                   if event.kind == 'received' and event.request_id == held.request_id)
    expected = {'id': request.rpc_id, 'exception': 'odoo.addons.crm.controllers.offline.OfflineGuardUnavailable',
                'reason': reason}
    return ui.evaluate(f'''JSON.parse(sessionStorage.getItem('crm-gate-guard-errors') || '[]').some(error =>
        error.id === {json.dumps(expected['id'])} && error.exception === {json.dumps(expected['exception'])}
        && error.reason === {json.dumps(expected['reason'])})''')


async def _guard_pending(target, ui, entry, lead, baseline, held, *, observer, reason):
    key = entry['key']
    reply = await target.proxy.wait_for('terminal', op=key, request_id=held.request_id, after=held.index,
                                        timeout=drain_window(PLANNED_OUTAGE))
    _require(reply.disposition == 'delivered', 'The refused guarded reply was not delivered.')
    if reason == 'gone':
        _require(reply.status == 404, 'The pinned process did not return HTTP 404 from the guarded URL.')
    else:
        _require(reply.status == 200, 'The guarded route did not return an HTTP 200 RPC reply.')
        await _eventually(lambda: _guard_error(ui, held, reason), timeout=15,
                          reason=f'The guarded route did not return {reason!r}.')
    (pending,) = await _eventually(lambda: _pending_rows(target.chrome, [entry], 'pending'), timeout=15,
                                   reason='The version refusal did not leave the original key pending.')
    _require(all(pending[field] == entry[field] for field in ('db', 'uid', 'epoch', 'journal', 'seq', 'time')),
             'The version refusal changed the pending entry’s owner or intake position.')
    _require(not await asyncio.to_thread(observer.ledger, keys=[key])
             and _typed_eq(await asyncio.to_thread(observer.business_snapshot, [lead]), baseline),
             'A compatibility refusal had a committed business effect.')
    _require_no_baseline_save(target, held.index)
    await _eventually(lambda: any(_GUARD_PENDING in status for status in _outcome_copy(ui)), timeout=15,
                      reason='The version refusal did not render the waiting copy.')
    return {'reply': asdict(reply), 'pending': pending, 'schema': await asyncio.to_thread(observer.readiness),
            'status': await asyncio.to_thread(_outcome_copy, ui)}


async def _read_after_registry_refusal(ui, lead):
    ids = await asyncio.to_thread(ui.evaluate, f'''odoo.__WOWL_DEBUG__.root.env.services.orm
        .webRead('crm.lead', [{lead}], {{specification: {{name: {{}}}}}}).then(rows => rows.map(row => row.id))''')
    _require(ids == [lead], 'The lead read did not succeed after the registry refusal.')


async def _g5_compatibility(target, reason, deployment):
    ui = await _open_outcome_lead(target, 'stage')
    lead = ui.records['leads']['stage']
    observer, proxy = target.observer, target.proxy
    baseline = await asyncio.to_thread(observer.business_snapshot, [lead])
    with ExitStack() as replay:
        try:
            async with _hold_sender(ui):
                (entry,) = [entry async for entry in _queue_changes(target, ui, {'expected_revenue': '38102'})]
                key = entry['key']
                proxy.cut()
                await asyncio.to_thread(ui.go_degraded)
                replay.enter_context(_pause_pending_writes(proxy, {key: VARIANTS[0].route}))
        finally:
            proxy.restore()
        held = await proxy.wait_for('replay_paused', op=key, timeout=drain_window(PLANNED_OUTAGE))
        if reason == 'changed':
            await _fixture_shell(target, 'change-registry', "env.registry._signal_changes(env.cr, {'registry'})\nenv.cr.commit()\n")
            with observer.lock_lead(lead):
                replay.close()
                refused = await _guard_pending(target, ui, entry, lead, baseline, held, observer=observer, reason=reason)
            await _read_after_registry_refusal(ui, lead)
        else:
            async with deployment(target, reason) as incompatible:
                before = await asyncio.to_thread(incompatible.business_snapshot, [lead])
                replay.close()
                refused = await _guard_pending(target, ui, entry, lead, before, held, observer=incompatible, reason=reason)
                if reason == 'not_ready':
                    _require(not any(refused['schema']['tables'].values()), 'The pre-update fixture already had an offline table.')
            await asyncio.to_thread(target.chrome.reload)
    ledger = await _assert_applied(target, [entry], after=held.index)
    _check_order([entry], ledger)
    final = await asyncio.to_thread(observer.business_snapshot, [lead])
    applied = final['rows']['crm_lead'][0]
    _require(final['counts']['tracking_values'] - baseline['counts']['tracking_values'] == 1,
             'The original key did not produce exactly one committed field change.')
    requests = await asyncio.to_thread(target.chrome.network_records, target_type='page')
    wire = await asyncio.to_thread(_wire, target.chrome, key)
    hashes = [row['post']['value']['params']['offline']['ready'] for row in wire]
    _outcome_evidence(target, refusal=refused, ledger=ledger, lead=applied, hashes=hashes,
                      readiness=[row for row in requests if row['url'].get('path') == '/crm/offline/ready'])
    _require(applied['expected_revenue'] == 38102, 'The original queued value did not apply on a compatible server.')
    _require(any(_GUARD_PENDING in status for status in refused['status']), 'The version refusal did not show the waiting copy.')
    if reason == 'changed':
        _require(len(hashes) >= 2 and hashes[0] != hashes[-1], 'The browser did not resend the key with the new registry hash.')
    return {'original_key_applied': True, 'refusal': reason}


_F8_PROBE_ID = 1480000


async def _f8_rpc(ui, route, params):
    return await asyncio.to_thread(ui.evaluate, f'''(async () => {{
        const reply = await fetch({json.dumps(route)}, {{method: 'POST', headers: {{'Content-Type': 'application/json'}},
            body: JSON.stringify({{jsonrpc: '2.0', id: {_F8_PROBE_ID}, method: 'call', params: {json.dumps(params)}}})}});
        if (!reply.ok) return {{status: reply.status}};
        const {{error, result}} = await reply.json();
        return {{status: reply.status, exception: error?.data?.name, code: error?.data?.arguments?.[0],
            ready: result?.ready, registry: result?.registry_hash}};
    }})()''')


async def _f8_refused(ui, observer, entry, lead, value, *, version, registry, reason):
    start = len(ui.target.proxy.events)
    before = await asyncio.to_thread(observer.business_snapshot, [lead])
    params = {'model': 'crm.lead', 'method': 'web_save', 'args': [[lead], {'expected_revenue': value}],
              'kwargs': {'specification': {}}, 'offline': {
                  'v': version, 'op': entry['key'], 'owner': f'{entry["db"]}:{entry["uid"]}',
                  'journal': entry['journal'], 'seq': entry['seq'], 'settled': 0, 'time': entry['time'],
                  'resend': True, 'intake': 'offline', 'ready': registry,
                  'trace': {'trace_id': uuid4().hex, 'span_id': uuid4().hex[:16]},
              }}
    reply = await _f8_rpc(ui, VARIANTS[0].route, params)
    _require(reply == {'status': 200, 'exception': 'odoo.addons.crm.controllers.offline.OfflineGuardUnavailable',
                       'code': reason}, 'The live browser did not receive the required compatibility refusal.')
    await _eventually(lambda: any(
        event.kind == 'terminal' and event.disposition == 'delivered' and event.status == 200
        and event.rpc_id == _F8_PROBE_ID and event.op == entry['key'] and event.result_class == 'error'
        for event in ui.target.proxy.events[start:]), timeout=10, reason='The proxy did not deliver the guarded refusal.')
    _require(not await asyncio.to_thread(observer.ledger, keys=[entry['key']])
             and await asyncio.to_thread(observer.business_snapshot, [lead]) == before,
             'A refused compatibility probe had a committed effect.')
    _require(await asyncio.to_thread(_pending_rows, ui.chrome, [entry], 'pending'),
             'A compatibility refusal changed the queued key.')
    _require_no_baseline_save(ui.target, start)
    return reply | {'version': version, 'registry': _key_digest(registry)}


def _f8_control_form(ui, lead, field):
    ui.wait(f'''(() => {{
        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        const nodes = [odoo.__WOWL_DEBUG__.root.__owl__];
        for (const node of nodes) {{
            nodes.push(...Object.values(node.children));
            const model = node.component?.model;
            if (model?.root?.resModel === 'crm.lead' && model.root.resId === {lead}) {{
                const load = model.crmFormLoad;
                const input = {ui._find(field)};
                return crm.ownerActive && crm.state.guardUnavailable && !crm.requiresNetworkRead() &&
                    Boolean(load?.authorized && !load.pending && !load.withheld && !model.crmFormState.helper &&
                            model.isCrmFormLoadCurrent(load) && input && !input.readOnly && !input.disabled);
            }}
        }}
        return false;
    }})()''')


async def _f8_pre_update(target, ui, observer, entry, lead, value):
    state = await _f8_rpc(ui, '/crm/offline/ready', {'owner': f'{entry["db"]}:{entry["uid"]}'})
    schema = await asyncio.to_thread(observer.readiness)
    _require(state.get('ready') is False and not any(schema['tables'].values()),
             'The pre-update browser was not backed by a genuine pre-update database.')
    forced = await _f8_refused(ui, observer, entry, lead, value, version=1, registry=state['registry'], reason='not_ready')
    control = 'contact'
    control_id = ui.records['leads'][control]
    context = await asyncio.to_thread(ui.chrome.new_context)
    field = f'{_FORM} [name=expected_revenue] input'
    try:
        tab = await asyncio.to_thread(ui.chrome.new_tab, context=context)
        other = _Ui(target, MOBILE, tab)
        await asyncio.to_thread(other.login, ui.records['action_owners']['default'],
                                redirect=f'{ui.records["pipeline"]}/{control_id}')
        await asyncio.to_thread(_f8_control_form, other, control_id, field)
        await _wait_saved_lead(other, control)
        control_before = await asyncio.to_thread(_journal, ui.chrome, target=tab)
        _require(not control_before['queue'], 'The pre-update control started with queued work.')
        pending_before = _keys((await asyncio.to_thread(_journal, ui.chrome))['queue'])
        before = await asyncio.to_thread(observer.business_snapshot, [lead, control_id])
        await asyncio.to_thread(_f8_control_form, other, control_id, field)
        start = len(target.proxy.events)
        target.proxy.cut()
        try:
            await asyncio.to_thread(other.go_degraded)
            await asyncio.to_thread(other.visible, f'{_FORM} [name=expected_revenue]')
            await asyncio.to_thread(other.click, f'{_STATUS} button', 'Why are some actions unavailable?')
            await asyncio.to_thread(other.visible, '.o_crm_offline_status_reasons', _GUARD_NOT_READY)
            _require(not await asyncio.to_thread(other.evaluate, f'Boolean({other._find(field)} && !{other._find(field)}.readOnly && !{other._find(field)}.disabled)'),
                     'A CRM field remained editable offline without the guard schema.')
            _require(not (await asyncio.to_thread(_journal, ui.chrome, target=tab))['queue']
                     and _keys((await asyncio.to_thread(_journal, ui.chrome))['queue']) == pending_before,
                     'The not-ready client changed the pending work or accepted another action.')
            _require(await asyncio.to_thread(observer.business_snapshot, [lead, control_id]) == before,
                     'An edit changed committed data while the guard was unavailable.')
        finally:
            target.proxy.restore()
        _require_no_baseline_save(target, start)
        await asyncio.to_thread(_recover_f2, other)
        await asyncio.to_thread(_f8_control_form, other, control_id, field)
        index = len(target.proxy.events)
        await _save_values(other, {'expected_revenue': '38105'}, pointer=False)

        def control_committed():
            rows = observer.business_snapshot([lead, control_id])['rows']['crm_lead']
            return rows if any(row['id'] == control_id and row['expected_revenue'] == 38105 for row in rows) else None

        after = await _eventually(control_committed, timeout=20, reason='The not-ready online control did not commit.')
        _require(next(row for row in after if row['id'] == lead) ==
                 next(row for row in before['rows']['crm_lead'] if row['id'] == lead),
                 'The not-ready online control changed the queued lead.')
        writes = _proxy_writes(target.proxy, index)
        _require(len(writes) == 1 and writes[0].route == '/web/dataset/call_kw/crm.lead/web_save' and not writes[0].op,
                 'The pre-update control did not make exactly one ordinary online write.')
        return {'schema': schema, 'guard_refusal': forced, 'refused_offline_intake': True, 'online_control': asdict(writes[0])}
    finally:
        await asyncio.to_thread(ui.chrome.close_context, context)
        await asyncio.to_thread(ui.chrome._page_call, 'Page.bringToFront', target=ui.tab)


def _f8_replay(chrome, key, old, new):
    marker, old, new = _key_digest(key), _key_digest(old), _key_digest(new)
    native = [(index, row) for index, row in enumerate(chrome.network_records(target_type='page'))
              if (row.get('post') or {}).get('kind') == 'json' and row['post']['value'].get('id') != _F8_PROBE_ID
              and isinstance(path := row['url'].get('path'), str) and path.startswith('/crm/offline/')]
    attempts = [(index, row['post']['value']['params']['offline']) for index, row in native
                if row['post']['value'].get('params', {}).get('offline', {}).get('op') == marker]
    checks = [index for index, row in native if row['url'].get('path') == '/crm/offline/ready']
    refused = [index for index, envelope in attempts if envelope['v'] == 1 and envelope['ready'] == old]
    retry = attempts[-1] if attempts else None
    _require(old != new and refused and retry and retry[1]['v'] == 1 and retry[1]['ready'] == new
             and any(refused[-1] < index < retry[0] for index in checks),
             'The client did not recheck readiness and replay the original key with the new registry hash.')
    return {'attempts': [{'v': envelope['v'], 'ready': envelope['ready']} for _, envelope in attempts],
            'readiness_checks_before_retry': sum(refused[-1] < index < retry[0] for index in checks)}


async def _f8_changed(target, ui, entry, lead, value, evidence, *, replay, after):
    proxy, observer, chrome = target.proxy, target.observer, target.chrome
    key = entry['key']
    held = await proxy.wait_for('replay_paused', op=key, after=after, timeout=drain_window(PLANNED_OUTAGE))
    old = await _f8_rpc(ui, '/crm/offline/ready', {'owner': f'{entry["db"]}:{entry["uid"]}'})
    await _fixture_shell(target, 'f8-install-module', '''module = env['ir.module.module'].search([
    ('name', '=', 'base_sparse_field'), ('state', '=', 'uninstalled')], limit=1)
module.ensure_one()
module.button_immediate_install()
''')
    new = await _f8_rpc(ui, '/crm/offline/ready', {'owner': f'{entry["db"]}:{entry["uid"]}'})
    _require(old.get('ready') and new.get('ready') and old['registry'] != new['registry'],
             'Installing the module did not change the ready registry hash.')
    before = await asyncio.to_thread(observer.business_snapshot, [lead])
    _require(before['rows']['crm_lead'][0]['expected_revenue'] != value,
             'The pending value committed before the changed-registry refusal.')
    with observer.lock_lead(lead):
        replay.close()
        evidence['changed'] = await _guard_pending(target, ui, entry, lead, before, held, observer=observer, reason='changed')
        evidence['unknown_protocol'] = await _f8_refused(
            ui, observer, entry, lead, value, version=2, registry=new['registry'], reason='changed')
    await _read_after_registry_refusal(ui, lead)
    ledger = await _assert_applied(target, [entry], after=held.index)
    _check_order([entry], ledger)
    after = await asyncio.to_thread(observer.business_snapshot, [lead])
    _require(after['rows']['crm_lead'][0]['expected_revenue'] == value
             and after['counts']['tracking_values'] - before['counts']['tracking_values'] == 1,
             'The original key did not produce exactly one committed field change.')
    applied = next((event for event in proxy.events[held.index:] if event.kind == 'terminal' and event.op == key
                    and event.result_class == 'result' and event.disposition == 'delivered'), None)
    _require(applied is not None, 'The applying reply did not reach the browser.')
    evidence.update(ledger=ledger, applied=asdict(applied), ready_hashes={
        'old': _key_digest(old['registry']), 'new': _key_digest(new['registry'])},
        replay=await asyncio.to_thread(_f8_replay, chrome, key, old['registry'], new['registry']))


async def run_f8_compatibility(target, *, deployment):
    ui = await _open_outcome_lead(target, 'stage')
    proxy, observer, chrome = target.proxy, target.observer, target.chrome
    lead = ui.records['leads']['stage']
    value = 38104
    evidence = {}
    try:
        with ExitStack() as replay:
            proxy.cut()
            try:
                await asyncio.to_thread(ui.go_degraded)
                (entry,) = [item async for item in _queue_changes(target, ui, {'expected_revenue': str(value)})]
                key = entry['key']
                _require(not await asyncio.to_thread(observer.ledger, keys=[key]), 'The queue applied under the cut.')
                routes = {key: VARIANTS[0].route}
                replay.enter_context(_pause_pending_writes(proxy, routes))
            finally:
                proxy.restore()
            held = await proxy.wait_for('replay_paused', op=key, timeout=drain_window(PLANNED_OUTAGE))
            lock = _Ui(target, MOBILE, await asyncio.to_thread(chrome.new_tab))
            try:
                await asyncio.to_thread(lock.open, '/web/health', 'body')
                await asyncio.to_thread(chrome._page_call, 'Page.bringToFront', target=ui.tab)
                async with AsyncExitStack() as sender:
                    async with deployment(target, 'gone') as pin:
                        before = await asyncio.to_thread(pin.business_snapshot, [lead])
                        replay.close()
                        evidence['pinned'] = await _guard_pending(target, ui, entry, lead, before, held, observer=pin,
                                                                  reason='gone')
                        await asyncio.to_thread(ui.visible, _STATUS, _GUARD_PENDING)
                        evidence['pinned']['status'] = await asyncio.to_thread(_outcome_copy, ui)
                        await sender.enter_async_context(_hold_sender(lock))
                    async with deployment(target, 'not_ready') as pre_update:
                        evidence['pre_update'] = await _f8_pre_update(target, ui, pre_update, entry, lead, value)
                    armed = replay.enter_context(_pause_pending_writes(proxy, routes))
                    await asyncio.to_thread(ui.lead, 'stage')
                    await asyncio.to_thread(ui.ready)
                    await asyncio.to_thread(_watch_outcome, ui)
            finally:
                await asyncio.to_thread(chrome.close_tab, lock.tab)
                await asyncio.to_thread(chrome._page_call, 'Page.bringToFront', target=ui.tab)
            await _f8_changed(target, ui, entry, lead, value, evidence, replay=replay, after=armed)
        control = evidence['pre_update']['online_control']['request_id']
        baseline = [asdict(event) for event in _proxy_writes(proxy, 0)
                    if _BASELINE_WRITE.fullmatch(event.route) and event.request_id != control]
        evidence['baseline_writes'] = baseline
        return {
            'pinned_404': evidence['pinned']['reply']['status'] == 404,
            'pre_update_not_ready': evidence['pre_update']['guard_refusal']['code'] == 'not_ready',
            'hash_changed': evidence['ready_hashes']['old'] != evidence['ready_hashes']['new'],
            'unknown_protocol': (evidence['unknown_protocol']['version'], evidence['unknown_protocol']['code']) == (2, 'changed'),
            'no_unkeyed_fallback': not baseline,
            'no_effect_before_ready': all(name in evidence for name in ('pinned', 'pre_update', 'changed', 'unknown_protocol')),
            'same_key_eventually_applied': [(row['key'], row['outcome']) for row in evidence['ledger']] == [(key, 'applied')],
            'evidence_file': str(target.directory / 'outcome.json'),
        }
    finally:
        _outcome_evidence(target, **evidence)


async def run_g5_remaining(target, case, *, deployment):
    if case == 'session_paused_resumed':
        return await _g5_session(target)
    if case == 'create_receipt_withheld':
        return await _g5_withheld(target)
    reason = {'guard_absent_pending': 'gone', 'schema_missing_pending': 'not_ready', 'registry_changed_pending': 'changed'}[case]
    return await _g5_compatibility(target, reason, deployment)


async def _g5(open_target, isolated_target, enrichment_target, probes):
    async def check(factory, name, callback):
        if factory is None:
            return await _collect(None)
        return await _live_check(factory, 'G5-' + name, callback)

    results = {}
    for name, specification in _G5_CASES.items():
        factory = open_target if name == 'unsafe_no_effect' else isolated_target
        results[name] = await check(factory, name, lambda target, name=name, specification=specification:
                                    _g5_outcome(target, name, specification))
    results['vacuum_and_stale'] = await check(isolated_target, 'vacuum', _g5_stale)
    remaining = probes.get('G5')
    for name in ('session_paused_resumed', 'guard_absent_pending', 'schema_missing_pending',
                 'registry_changed_pending', 'create_receipt_withheld'):
        if remaining is None:
            results[name] = _result(NOT_RUN, 'No live fixture was available for the remaining G5 cases.')
            continue
        factory = enrichment_target if name == 'create_receipt_withheld' else open_target
        results[name] = await check(factory, name, lambda target, name=name: remaining(target, name))
    return _aggregate(results) | {'collected_evidence': {
        'business_errors': 'test_crm_offline_guard.py', 'output_mapping': 'crm_offline_operations.test.js',
    }}


async def _g6_create_access(target, *, allow):
    name = 'Offline Gate G6 Refuse This Create'
    if allow:
        script = f"env['ir.access'].search([('name', '=', {name!r})]).unlink()\nenv.cr.commit()\n"
    else:
        domain = repr([('name', '!=', _CREATED_NAME)])
        script = (f"env['ir.access'].create({{'name': {name!r}, 'operation': 'c', 'domain': {domain!r}, "
                  "'model_id': env['ir.model']._get_id('crm.lead')})\nenv.cr.commit()\n")
    await _fixture_shell(target, 'allow-create' if allow else 'deny-create', script)


async def _g6_priority(target, ui, fixture):
    previous = _keys((await asyncio.to_thread(_journal, target.chrome))['queue'])
    card = ui._find(_CARD, ui.records['selectors'][fixture])
    control = f'''({card})?.querySelector('[name=priority] button.o_priority_star[role=radio]')'''
    try:
        await asyncio.to_thread(ui._choose_node, control, align='center')
        (entry,) = await _eventually(lambda: _fresh_entries(target.chrome, previous, 1), timeout=20,
                                     reason=f'The priority change for {fixture} did not reach the durable journal.')
    except (EvidenceFailure, TimeoutError):
        position = await asyncio.to_thread(ui.evaluate, f'''(() => {{
            const star = {control};
            const bounds = star?.getBoundingClientRect();
            if (!bounds) return null;
            const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
            return {{bounds: bounds.toJSON(), hit: hit?.className, disabled: star.disabled}};
        }})()''')
        _outcome_evidence(target, fixture=fixture, priority_control=position,
                          journal=await asyncio.to_thread(_journal, target.chrome),
                          status=await asyncio.to_thread(ui.text, _STATUS))
        raise
    return entry


async def _g6_rejection(target, ui):
    proxy, chrome = target.proxy, target.chrome
    try:
        async with _hold_sender(ui):
            create, dependent = await _queue_create_move(target, ui)
            independent = [await _g6_priority(target, ui, name) for name in ('priority', 'stage')]
            _require(create['seq'] < dependent['seq'] < independent[0]['seq'] < independent[1]['seq'],
                     'The fixture failed to queue the dependent before both independent edits.')
        await _g6_create_access(target, allow=False)
    finally:
        proxy.restore()
    ledger = await _wait_commit(target, [create, *independent], timeout=drain_window(PLANNED_OUTAGE))
    _require([(row['key'], row['outcome']) for row in ledger] == [
        (create['key'], 'rejected'), *((entry['key'], 'applied') for entry in independent),
    ], 'The rejection stopped progress or changed the order of independent commits.')
    (blocked,) = await _eventually(lambda: _pending_rows(chrome, [dependent], 'blocked'), timeout=20,
                                   reason='The rejected create did not block its dependent.')
    settled = await _eventually(lambda: _entry_settled(chrome, independent), timeout=20,
                                reason='The independent entries did not retire.')
    journal = sorted(settled['queue'], key=lambda entry: entry['seq'])
    _require([(row['key'], row['state'], row.get('dependency')) for row in journal] == [
        (create['key'], 'rejected', None), (dependent['key'], 'blocked', create['key']),
    ], 'The journal did not retain only the refused create and its blocked dependent.')
    _require(journal[0]['reason'] == 'server_error' and ledger[0]['rejection_code'] == 'AccessError'
             and ledger[0]['res_ids'] == {}, 'The persisted refusal did not match the intended access error.')
    _check_order(independent, ledger[1:])
    _require(not any(event.kind == 'received' and event.op == blocked['key'] for event in proxy.events),
             'The blocked dependent left Chrome.')
    return create, dependent, independent, ledger, journal


async def _g6_retry(target, ui, create, dependent, independent):
    chrome = target.chrome
    await _g6_create_access(target, allow=True)
    async with _hold_sender(ui):
        await asyncio.to_thread(ui.choose, '.o_dialog button', 'Close')
        later = await _g6_priority(target, ui, 'note')
        await asyncio.to_thread(ui.choose, f'{_STATUS} button', 'Review')
        previous = (await asyncio.to_thread(_journal, chrome))['queue']
        blocked_row = ui._find(_REVIEW_ENTRY, 'Move to another stage')
        discard = f'''[...(({blocked_row})?.querySelectorAll('button') ?? [])]
            .find(button => button.textContent.trim() === 'Discard')'''
        try_again = ui._find(f'{_REVIEW_ENTRY} button', 'Try again')
        try:
            await asyncio.to_thread(ui._choose_node, discard)
            after_discard = await _eventually(lambda: _entry_settled(chrome, [dependent]), timeout=20,
                                              reason='Discard did not remove the blocked move.')
            remaining = after_discard['queue']
            _require(remaining == [entry for entry in previous if entry['key'] != dependent['key']]
                     and {entry['key']: entry for entry in remaining} == {
                         create['key']: create, later['key']: later,
                     }, 'Discard changed work other than the blocked move.')
            await asyncio.to_thread(ui.wait, f'!({blocked_row}) && Boolean({try_again})')
            await asyncio.to_thread(ui._choose_node, try_again)
            (retry,) = await _eventually(lambda: _fresh_entries(chrome, _keys(previous), 1), timeout=20,
                                         reason='Try again did not append a fresh journal entry.')
            _require(retry['key'] not in _keys([create, dependent, *independent, later]) and retry['creates']
                     and retry['state'] == 'pending' and retry['journal'] == create['journal']
                     and retry['seq'] == later['seq'] + 1 and later['seq'] > independent[-1]['seq'],
                     'Retry did not append the same action at the tail with a new key.')
            queue = (await asyncio.to_thread(_journal, chrome))['queue']
            _require({entry['key']: entry for entry in queue} == {later['key']: later, retry['key']: retry},
                     'Retry did not retire the original locally or changed the waiting edit.')
        except (EvidenceFailure, TimeoutError):
            evidence = {'review': await asyncio.to_thread(_review_rows, ui), 'journal': await asyncio.to_thread(_journal, chrome),
                        'status': await asyncio.to_thread(ui.text, _STATUS)}
            (target.directory / 'retry-failure.json').write_text(json.dumps(evidence, indent=2) + '\n')
            raise
        await asyncio.to_thread(ui.choose, '.o_dialog button', 'Close')
    return later, retry


async def run_g6(*, open_target):
    async with open_target('G6-reject-retry-discard', arm='branch', viewport=MOBILE) as target:
        ui = _Ui(target, MOBILE)
        await _open_create_pipeline(ui)
        independent_ids = [ui.records['leads'][name] for name in ('priority', 'stage', 'note')]
        high = await asyncio.to_thread(target.observer.lead_high_watermark)
        after = len(target.proxy.events)
        sample = partial(target.observer.business_snapshot, independent_ids, team_ids=ui.records['teams'],
                         cron_ids=[ui.records['enrichment_cron']], created_after_id=high)
        before = await asyncio.to_thread(sample)
        webhook = target.fixtures.webhook.count
        create, dependent, independent, rejected, journal = await _g6_rejection(target, ui)
        progress = await asyncio.to_thread(sample)
        priorities = {row['id']: row['priority'] for row in progress['rows']['crm_lead']}
        webhook_posts = 2 if ui.records['webhook_rule'] else 0
        await _eventually(lambda: target.fixtures.webhook.count - webhook == webhook_posts, timeout=20,
                          reason='Webhook deliveries did not match the fixture rule and the two committed edits.')
        _require(priorities == dict(zip(independent_ids, ('1', '1', '3')))
                 and [row['res_ids'] for row in rejected[1:]] == [{'crm.lead': [lead]} for lead in independent_ids[:2]]
                 and progress['counts']['ir_cron_trigger'] == before['counts']['ir_cron_trigger'],
                 'The rejected create had an effect or the two independent edits did not each commit.')
        await asyncio.to_thread(ui.click, f'{_STATUS} button', 'Review')
        await asyncio.to_thread(ui.visible, _REVIEW_ENTRY, 'Waits for: Create an opportunity')
        review = await asyncio.to_thread(_review_rows, ui)
        _outcome_evidence(target, before=before, progress=progress, rejected=rejected, journal=journal, review=review)
        _require(len(review) == 2, 'Review did not show exactly the rejected create and blocked move.')
        _check_review(review[0], create, action='Create an opportunity', reason='The server could not process this change.',
                      inputs=[f'Name: {_CREATED_NAME}'], retry=True)
        _check_review(review[1], dependent, action='Move to another stage', reason='Waits for: Create an opportunity',
                      inputs=['Stage: Offline Gate Qualified'], retry=False)
        later, retry = await _g6_retry(target, ui, journal[0], dependent, independent)
        applied = await _assert_applied(target, [later, retry], after=after)
        _check_order([later, retry], applied)
        _require(applied[-1]['fingerprint'] == rejected[0]['fingerprint'], 'Try again changed the refused intent.')
        final = await asyncio.to_thread(sample)
        old = await asyncio.to_thread(target.observer.ledger, keys=[create['key'], dependent['key']])
        status = await _eventually(lambda: _settlement(ui, _PIPELINE), timeout=20,
                                   reason='Review or the pipeline retained a discarded or retired change.')
        _outcome_evidence(target, before=before, progress=progress, rejected=rejected, journal=journal, review=review,
                          final=final, applied=applied, discarded=[dependent['key']], retired_by_retry=create['key'],
                          retry_key=retry['key'], old_ledger=old, status=status)
        created = [row for row in final['rows']['crm_lead'] if row['id'] not in independent_ids]
        later_lead = next(row for row in final['rows']['crm_lead'] if row['id'] == independent_ids[-1])
        _require(later_lead['priority'] == '1' and applied[0]['res_ids'] == {'crm.lead': [later_lead['id']]}
                 and len(created) == 1 and created[0]['name'] == _CREATED_NAME and len(old) == 1
                 and old[0]['key'] == create['key'] and old[0]['outcome'] == 'rejected'
                 and old[0]['fingerprint'] == rejected[0]['fingerprint']
                 and old[0]['rejection_code'] == rejected[0]['rejection_code'] and old[0]['res_ids'] == rejected[0]['res_ids'],
                 'Retry did not create one opportunity or changed the old rejection.')
        _require(_entry_settled(target.chrome, [create, dependent, *independent, later, retry]),
                 'A discarded or applied entry remained in the journal.')
        return dict.fromkeys(_g_requirements()['G6'], True)


def _watch_prompts(ui):
    ui.evaluate('''(() => {
        window.crmGatePrompts = [];
        const seen = new Set();
        const observe = () => {
            for (const node of document.querySelectorAll('[role=alertdialog], [role=dialog], dialog[open], .modal.show')) {
                if (!node.getClientRects().length || !node.checkVisibility({visibilityProperty: true})) {
                    continue;
                }
                const role = node.getAttribute('role') || 'dialog';
                const title = node.querySelector('.modal-title, header, h1, h2')?.innerText.trim();
                const prompt = {role, title, classes: [...node.classList]};
                const fingerprint = JSON.stringify(prompt);
                if (!seen.has(fingerprint)) {
                    seen.add(fingerprint);
                    window.crmGatePrompts.push(prompt);
                }
            }
        };
        new MutationObserver(observe).observe(document.body, {childList: true, subtree: true, attributes: true});
        observe();
    })()''')


def _prompt_observations(ui):
    return {'dom': ui.evaluate('window.crmGatePrompts'), 'native': ui.chrome.metadata()['native_dialogs']}


def _lead_and_partners(target):
    records = target.database.records
    return target.observer.business_snapshot([records['leads']['contact']], partner_ids=records['partners'].values())


def _tracking_since(before, after):
    original = {row['id'] for row in before['rows']['mail_message']}
    return [row for row in after['rows']['mail_message'] if row['message_type'] == 'tracking' and row['id'] not in original]


_S1_OTHER = {'name': 'Other salesperson kept this title', 'expected_revenue': '48100',
             'email_from': 'concurrent-contact@example.invalid', 'phone': '+1 202 555 0194'}
_S1_REVENUE = '48101'


_S1_PARTNER = 'Xi'


def _select_concurrent_partner(ui):
    field = f'{_FORM} [name=partner_id] input'
    ui.edit(field, _S1_PARTNER, blur=False)
    ui.choose('.o-autocomplete--dropdown-item, .o-autocomplete--dropdown-menu .dropdown-item', _S1_PARTNER)
    ui.wait(f'''{_model_root(False)}?.data.partner_id?.id === {ui.records['partners']['alternate']}
        && ({ui._find(f'{_FORM} [name=email_from] input')})?.value === 'offline-alternate@example.invalid' ''')


async def _other_salesperson_edit(ui):
    since = len(await asyncio.to_thread(ui.chrome.network_records))
    await asyncio.to_thread(_watch_prompts, ui)
    await asyncio.to_thread(_select_concurrent_partner, ui)
    await _save_values(ui, _S1_OTHER)

    def reply():
        rows = [row for row in ui.chrome.network_records(since=since, target_type='page')
                if row['url'].get('path') == '/web/dataset/call_kw/crm.lead/web_save']
        return rows if rows and all(row['state'] == 'finished' and row.get('body', {}).get('kind') == 'json'
                                    for row in rows) else None

    rows = await _eventually(reply, timeout=25, reason='CDP did not capture the second salesperson’s complete baseline reply.')
    _require(len(rows) == 1 and rows[0]['status'] == 200 and 'result' in rows[0].get('body', {}).get('value', {}),
             'The second salesperson did not make exactly one successful baseline write.')
    return rows[0]


def _compare_concurrent(before, other, final, ledger, *, owner, concurrent, authors, alternate, stage):
    original = before['rows']['crm_lead'][0]
    peer = other['rows']['crm_lead'][0]
    saved = final['rows']['crm_lead'][0]
    _require(peer['partner_id'] == alternate != original['partner_id'] and peer['write_uid'] == concurrent
             and all(peer[field] == (int(value) if field == 'expected_revenue' else value)
                     for field, value in _S1_OTHER.items()), 'The second salesperson did not commit the required field changes.')
    _require(saved['expected_revenue'] == int(_S1_REVENUE) and saved['write_uid'] == owner
             and saved['stage_id'] == (stage if stage is not None else peer['stage_id'])
             and all(saved[field] == peer[field] for field in ('name', 'email_from', 'phone', 'partner_id')),
             'Replay overwrote an untouched field or failed to apply a rep edit.')
    partner = next(row for row in other['rows']['res_partner'] if row['id'] == alternate)
    _require(partner['email'] == _S1_OTHER['email_from'] and partner['phone'] == _S1_OTHER['phone']
             and final['rows']['res_partner'] == other['rows']['res_partner'],
             'An augmented field overwrote the new contact or changed the original partner.')
    peer_tracking = _tracking_since(before, other)
    replay_tracking = _tracking_since(other, final)
    _require([row['author_id'] for row in peer_tracking] == [authors[concurrent]]
             and [row['author_id'] for row in replay_tracking] == [authors[owner]] * len(ledger)
             and all(row['user_id'] == owner and row['res_ids'] == {'crm.lead': [original['id']]} for row in ledger),
             'Chatter and ledger did not show one committed write per action under its own author.')


async def _check_augmented_attempt(target, entry, original):
    attempts = await asyncio.to_thread(_wire, target.chrome, entry['key'])
    _require(attempts, 'The queued edit has no captured guarded browser request.')
    params = attempts[0]['post']['value']['params']
    expect = params['offline'].get('expect', {})
    sent = params['args'][1]
    _require(params['args'][0] == [original['id']] and sent.get('expected_revenue') == int(_S1_REVENUE)
             and expect.get('partner_id') == original['partner_id']
             and all(original[field] and sent.get(field) == expect.get(field) == _key_digest(original[field])
                     for field in ('email_from', 'phone')),
             'Both stale sync values must be present and marked as augmented in the real request.')
    return {'key': entry['key'], 'fields': sent, 'expect': expect}


def _reopen_saved_stage_form(ui, fixture, previous):
    lead_id = ui.records['leads'][fixture]
    _switch_view(ui, 'kanban')
    ui.wait(f'odoo.__WOWL_DEBUG__.root.env.crmOffline.state.leadIds.has({lead_id})')
    ui.choose(f'{_PIPELINE} {_CARD} .fw-bold.fs-5', ui.records['selectors'][fixture])
    marker = '.o_statusbar_status button[data-crm-offline-action="statusbar_stage"][data-available-offline]:not(:disabled)'
    restored = ui.wait(f'''(() => {{
        const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
        const record = {_model_root(False)};
        if (crm.canUseSavedData() && crm.owner.epoch === {json.dumps(previous['epoch'])} &&
            record?.resId === {lead_id} && record.model.crmFormLoad?.saved &&
            crm.state.leadIds.has({lead_id}) && {ui._find(marker)}) {{
            return {{context: record.context}};
        }}
    }})()''')
    _require(_typed_eq(restored['context'], previous['context']), 'Reopening the saved lead changed the form save context.')
    return {'lead_id': lead_id, 'owner_matched': True, 'stage_marker': True, 'context_unchanged': True}


async def _concurrent_case(target, second_browser, *, during):
    alternate = target.database.records['partners']['alternate']
    await _fixture_shell(target, 'local-partner-name',
                         f"env['res.partner'].browse({alternate}).name = {_S1_PARTNER!r}\nenv.cr.commit()\n")
    ui = await _open_outcome_lead(target, 'contact', capture_pipeline=during)
    stage = ui.records['stages']['new'] if during else None
    async with second_browser(target) as chrome:
        other_target = copy.copy(target)
        other_target.chrome = chrome
        other = _Ui(other_target, DESKTOP)
        await asyncio.to_thread(other.login, 'b')
        await asyncio.to_thread(other.lead, 'contact')
        before = await asyncio.to_thread(_lead_and_partners, target)
        lead = before['rows']['crm_lead'][0]
        users = ui.records['users']
        owner, concurrent = users[ui.records['action_owners']['default']], users['b']
        _require(owner != concurrent and lead['user_id'] == owner and target.chrome.profile != chrome.profile,
                 'Both edits must target the rep’s lead in independent authenticated sessions.')
        people = await asyncio.to_thread(target.observer.table_rows, 'res_users')
        authors = {row['id']: row['partner_id'] for row in people if row['id'] in (owner, concurrent)}
        transport_start = len(target.proxy.events)
        evidence = {'timing': 'mid-replay' if during else 'before-replay', 'authors': authors, 'before': before}
        try:
            target.proxy.cut()
            await asyncio.to_thread(ui.go_degraded)
            entries = [entry async for entry in _queue_changes(target, ui, {'expected_revenue': _S1_REVENUE})]
            if during:
                _require(lead['stage_id'] != stage, 'The mid-replay fixture needs a different stage to move to.')
                previous = await asyncio.to_thread(ui.wait, f'''(() => {{
                    const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
                    const record = {_model_root(False)};
                    if (crm.ownerActive && record?.resId === {lead['id']} && !record.dirty && !record.model.crmSave &&
                        record.data.expected_revenue === {int(_S1_REVENUE)}) {{
                        return {{epoch: crm.owner.epoch, context: record.context}};
                    }}
                }})()''')
                evidence['saved_form'] = await asyncio.to_thread(_reopen_saved_stage_form, ui, 'contact', previous)
                entries.append(await _queue_outcome_stage(target, ui, 'Offline Gate New', stage))
            await asyncio.to_thread(_watch_prompts, ui)
            keys = [row['key'] for row in entries]
            if during:
                with _pause_pending_writes(target.proxy, dict.fromkeys(keys, VARIANTS[0].route)):
                    target.proxy.restore()
                    held = await target.proxy.wait_for('replay_paused', op=keys[0], timeout=drain_window(PLANNED_OUTAGE))
                    evidence['held'] = asdict(held)
                    evidence['other_reply'] = await _other_salesperson_edit(other)
                    evidence['other'] = await asyncio.to_thread(_lead_and_partners, target)
                    _require(not await asyncio.to_thread(target.observer.ledger, keys=keys),
                             'A queued edit committed before the second salesperson’s mid-replay write.')
            else:
                evidence['other_reply'] = await _other_salesperson_edit(other)
                evidence['other'] = await asyncio.to_thread(_lead_and_partners, target)
                _require(not any(event.kind == 'received' and event.op in keys for event in target.proxy.events),
                         'The rep’s attempt reached the proxy before the before-replay edit committed.')
                target.proxy.restore()
            ledger = await _assert_applied(target, entries, after=transport_start)
            final = await asyncio.to_thread(_lead_and_partners, target)
            evidence.update(ledger=ledger, final=final)
            evidence['guarded_edit'] = await _check_augmented_attempt(target, entries[0], lead)
            evidence['status'] = await _eventually(lambda: _settlement(ui, _FORM), timeout=20,
                                                   reason='Concurrent replay left a pending form overlay or review entry.')
            prompts = {role: await asyncio.to_thread(_prompt_observations, page)
                       for role, page in (('rep', ui), ('other', other))}
            evidence['prompts'] = prompts
            _compare_concurrent(before, evidence['other'], final, ledger, owner=owner, concurrent=concurrent,
                                authors=authors, alternate=ui.records['partners']['alternate'], stage=stage)
            _require(all(observed == {'dom': [], 'native': []} for observed in prompts.values()),
                     'Concurrent editing showed a prompt to either salesperson.')
        finally:
            target.proxy.restore()
            _outcome_evidence(target, **evidence)
        return str(target.directory / 'outcome.json')


async def run_g7(*, open_target, second_browser):
    async with open_target('G7-concurrent-fields', arm='branch', viewport=MOBILE) as target:
        await _concurrent_case(target, second_browser, during=False)
    return dict.fromkeys(_g_requirements()['G7'], True)


async def run_s1(*, open_target, second_browser, seed):
    async def exercise(during):
        timing = 'mid-replay' if during else 'before-replay'
        async with open_target(f'S1-{timing}', arm='branch', viewport=MOBILE) as target:
            return {'file': await _concurrent_case(target, second_browser, during=during), 'seed': seed}

    checks = {timing: await _collect(lambda during=during: exercise(during))
              for timing, during in (('before', False), ('during', True))}
    failures = [f'{timing}: {result["reason"]}' for timing, result in checks.items() if result['verdict'] != PASS]
    _require(not failures, '; '.join(failures))
    return dict.fromkeys(_SECONDARY_PROOFS['S1'], True) | {'cases': checks}


def _batch_snapshots(target, variants):
    records = target.database.records
    return {name: _snap(target.observer, records, variant, None) for name, variant in variants.items()}


def _verify_batch_effects(target, plans, entries, ledger, before, high, deliveries, controls, create_boundary):
    records, observer = target.database.records, target.observer
    after = _batch_snapshots(target, plans)
    by_key = {row['key']: row for row in ledger}
    sink = Counter(target.fixtures.webhook.deliveries(deliveries))
    old_cron = {row['id'] for row in before['V8']['rows']['ir_cron_trigger']}
    creation_names = ('V8', 'V9', 'V10')
    created = {name: by_key[entries[name][0]['key']]['res_ids'].get('crm.lead') for name in creation_names}
    _require(all(ids and len(ids) == 1 and ids[0] > high for ids in created.values())
             and len({ids[0] for ids in created.values()}) == len(creation_names),
             'The mixed creates did not commit separate new opportunities.')
    new_leads = observer.business_snapshot(team_ids=records['teams'], created_after_id=high)['rows']['crm_lead']
    _require({row['id'] for row in new_leads} == {ids[0] for ids in created.values()},
             'The committed fixture contains a new opportunity with no owning action.')
    trigger_ids = set()
    action_leads = set()
    effects = {}
    for name, variant in plans.items():
        ids = set(created[name]) if name in created else {row['id'] for row in before[name]['rows']['crm_lead']}
        _require(ids and not action_leads.intersection(ids), f'{name} has an empty or overlapping business scope.')
        action_leads.update(ids)
        webhooks = sum(sink.pop(lead_id, 0) for lead_id in ids)
        detail = None
        if name in created:
            sampled = observer.business_snapshot(created[name], cron_ids=[records['enrichment_cron']])
            rows = sampled['rows']
            lead = rows['crm_lead'][0]
            matched = [row for row in rows['ir_cron_trigger'] if row['create_date'] == lead['create_date']]
            found = {row['id'] for row in matched}
            _require(len(found) == 1 and not found & trigger_ids, 'An enrichment trigger could not be attributed to one create.')
            trigger_ids |= found
            after[name] = {'rows': rows | {'ir_cron_trigger': matched}}
            if name == 'V9':
                snapshot, sink_after_create = create_boundary
                create_rows = snapshot['rows']
                _require([row['id'] for row in create_rows['crm_lead']] == created[name],
                         'The mixed V9 intermediate snapshot does not isolate the committed create.')
                create_triggers = [row for row in create_rows['ir_cron_trigger'] if row['id'] not in old_cron]
                _require({row['id'] for row in create_triggers} == found,
                         'The V9 create and final state do not attribute the same enrichment trigger.')
                detail = {'rows': create_rows | {'ir_cron_trigger': create_triggers}}, sink_after_create - deliveries
        else:
            after[name]['rows']['ir_cron_trigger'] = []
        before[name]['rows']['ir_cron_trigger'] = []
        per_action = _split_effects(variant, before[name], after[name], 0, webhooks, detail)
        if name in controls:
            for (action, counts), entry in zip(per_action.items(), entries[name], strict=True):
                _check_effects(action, counts, controls[name][action], outcome=by_key[entry['key']]['outcome'])
        effects.update(per_action)
    all_cron = {row['id'] for row in observer.business_snapshot(cron_ids=[records['enrichment_cron']])['rows']['ir_cron_trigger']}
    _require(all_cron - old_cron == trigger_ids and not sink,
             'The mixed batch left a cron trigger or webhook with no owning action.')
    return effects


async def _i9_positional_diagnostic(open_target, probes, assertions):
    plan = probes.get('I9')
    if plan is None:
        message = 'No browser fixture was available for the mixed diagnostic.'
        raise EvidenceNotRun(message)
    batch_overrides = {'V6': {'fixture': 'batch_move'}, 'V7': {'positional_diagnostic': True},
                       'V17': {'fixture': 'bare'}}
    variants = tuple(replace(variant, **batch_overrides[variant.id]) if variant.id in batch_overrides else variant
                     for variant in VARIANTS)
    controls, unavailable = {}, {}
    for variant in variants:
        control = await _primary_control(open_target, variant, batch=True)
        if control['verdict'] == PASS:
            controls[variant.id] = control['samples'][2]
        else:
            unavailable[variant.id] = control['reason']
    seconds = drain_window(FLAP_SECONDS)
    async with open_target('I9-mixed', arm='branch', viewport=MOBILE) as target:
        batch = await plan(target=target, variants=variants, controls=controls, assertions=assertions)
        entries = sorted(batch['entries'], key=lambda entry: (entry['uid'], entry['seq']))
        _require(set(batch['variants']) == {variant.id for variant in VARIANTS}, 'The flapping batch omitted a variant.')
        _require(len(_keys(entries)) == len(entries) >= len(VARIANTS), 'The mixed batch did not journal each action.')
        proxy = target.proxy
        start = max((event.index for event in proxy.events), default=0)
        create, move = batch['create_move']
        variant = next(variant for variant in VARIANTS if variant.id == 'V9')
        high = await asyncio.to_thread(target.observer.lead_high_watermark)
        boundary_window = _RecoveryWindow(monotonic(), FLAP_SECONDS + seconds)

        def sample():
            return _snap(target.observer, target.database.records, variant, high)

        async def observe_create():
            with (proxy.pause_replays([move['key']]),
                  assertions.observe('G9', 'atomic_rewrite', continue_on_failure=True) as evidence):
                received = await proxy.wait_for('received', op=create['key'], after=start, timeout=boundary_window.remaining())
                intermediate = await _observe_dependency(
                    target, _Ui(target, MOBILE), batch['create_move'], received, boundary_window,
                    sample, evidence, pause_event='replay_paused',
                )
                return intermediate, evidence
            return None, None

        async with asyncio.TaskGroup() as tasks:
            boundary = tasks.create_task(observe_create())
            await tasks.create_task(proxy.flap(FLAP_SECONDS, seed=SEED))
            events = [event for event in proxy.events if event.index > start]
            cuts = sum(event.kind == 'cut' for event in events)
            restores = [event for event in events if event.kind == 'restored']
            _require(cuts >= 2 and len(restores) >= 2, 'The fixture link did not flap.')
            window = _RecoveryWindow(restores[-1].timestamp, seconds)
            final_states = await _primary_progress(assertions, target.chrome, entries, window)
        intermediate, rewritten = boundary.result()
        keys = [entry['key'] for entry in entries]
        rows = await asyncio.to_thread(target.observer.ledger, keys=keys)
        _primary_ledger(assertions, entries, rows, final_states)
        final = await asyncio.to_thread(sample)
        _primary_dependency_target(assertions, batch['create_move'], rows, final, target.database.records['stages']['qualified'])
        with assertions.observe('G3', 'business_effects', continue_on_failure=True) as effect_evidence:
            effect_evidence['unavailable_online_effect_controls'] = unavailable
            if intermediate is None or not _keys(entries) <= {row['key'] for row in rows}:
                reason = 'The mixed effect counts need all ledger rows and the create boundary.'
                raise EvidenceNotRun(reason)
            await _priority_webhook(target, batch['webhook_offset'], timeout=window.remaining())
            effect_evidence['effects_by_action'] = await batch['verify'](rows, intermediate)
            if unavailable:
                raise EvidenceNotRun('Pinned A/A effect controls unavailable for ' + ', '.join(unavailable) + '.')
        acknowledgements = await _wire_settlement(target, keys, window, assertions)
        _, settlement = await _settled_client(_Ui(target, MOBILE), entries, f'{_PIPELINE}:has({_CARD})', window)
        return {'variants': list(batch['variants']), 'cut_events': cuts, 'committed_entries': len(rows),
                'elapsed_seconds': window.seconds - window.remaining(), 'drain_window_seconds': window.seconds,
                'recovery_restore_event': restores[-1].index, 'settlement': settlement,
                'acknowledgements': acknowledgements, 'dependency_after_rewrite': rewritten, **effect_evidence}


async def _finish_task(task):
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        settled = asyncio.gather(task, return_exceptions=True)
        while not settled.done():
            with suppress(asyncio.CancelledError):
                await asyncio.shield(settled)
        raise


async def _reap_fixture_process(process):
    if process.returncode is not None:
        return None
    try:
        process.terminate()
    except ProcessLookupError:
        await process.wait()
        return None
    action = 'cleanup_sigterm'
    try:
        await asyncio.wait_for(process.wait(), 15)
    except TimeoutError:
        try:
            process.kill()
        except ProcessLookupError:
            pass
        else:
            action = 'cleanup_sigkill'
        await process.wait()
    return action


@asynccontextmanager
async def _fixture_process(fixtures, command, evidence, *, timeout, script=None):
    env = fixtures.environment
    argv = _command_record(command)
    secrets = {raw[len(masked.removesuffix('[redacted]')):] for raw, masked in zip(command, argv) if raw != masked}
    secrets.update(env.get(key) for key in ('PGPASSWORD', 'ODOO_DB_PASSWORD'))
    secrets = sorted((value.encode() for value in secrets if value), key=len, reverse=True)

    def redact(data):
        for value in secrets:
            data = data.replace(value, b'[redacted]')
        return data

    manifest = evidence.with_suffix('.command.json')
    stdout = evidence.with_suffix('.stdout.log')
    stderr = evidence.with_suffix('.stderr.log')
    record = {'argv': argv, 'cwd': str(fixtures.repository), 'timeout_seconds': timeout,
              'stdout': stdout.name, 'stderr': stderr.name, 'status': 'starting', 'exit_code': None}
    if script is not None:
        source = evidence.with_suffix('.stdin.py')
        source.write_bytes(redact(script.encode()))
        record['stdin'] = source.name

    def write_record():
        manifest.write_text(json.dumps(record, indent=2, sort_keys=True) + '\n', encoding='utf-8')

    write_record()
    capture = None
    spawn = asyncio.create_task(asyncio.create_subprocess_exec(
        *command, cwd=fixtures.repository, env=env, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        stdin=asyncio.subprocess.PIPE if script is not None else subprocess.DEVNULL,
    ))

    async def cleanup():
        process, = await asyncio.gather(spawn, return_exceptions=True)
        output = errors = b''
        try:
            if not isinstance(process, BaseException):
                streams = capture if capture is not None else asyncio.create_task(process.communicate())
                record['cleanup'] = await _reap_fixture_process(process)
                record['exit_code'] = process.returncode
                output, errors = await streams
        finally:
            stdout.write_bytes(redact(output))
            stderr.write_bytes(redact(errors))
            write_record()

    try:
        process = await asyncio.shield(spawn)
        record['pid'] = process.pid
        capture = asyncio.create_task(process.communicate(script.encode() if script is not None else None))
        yield process, record
        record['status'] = 'interrupted' if 'verified_sigkill' in record else 'completed'
    except asyncio.CancelledError:
        record['status'] = 'cancelled'
        raise
    except TimeoutError:
        record['status'] = 'timed_out'
        raise
    except BaseException as error:
        record.update(status='failed', error_type=type(error).__name__)
        raise
    finally:
        await _finish_task(asyncio.create_task(cleanup()))


async def _interrupt_update(process, observer, record):
    stop = Event()
    observed = asyncio.create_task(asyncio.to_thread(
        observer.wait_for_module_work, odoo_pid=process.pid, timeout=record['timeout_seconds'], stop=stop,
    ))
    exited = asyncio.create_task(process.wait())
    try:
        await asyncio.wait((observed, exited), return_when=asyncio.FIRST_COMPLETED)
        _require(process.returncode is None, 'The update exited before active CRM work was verified.')
        work = observed.result()
        process.kill()
        record['verified_sigkill'] = work
        _require(await exited == -signal.SIGKILL, 'The verified CRM update did not exit from SIGKILL.')
        return work
    finally:
        stop.set()
        exited.cancel()
        await _finish_task(asyncio.gather(observed, exited, return_exceptions=True))


_S2_BATCH_SIZE = 50
_S2_CHECKPOINT = _S2_BATCH_SIZE // 2
_S2_SAVE_VARIANT = next(variant for variant in VARIANTS if variant.id == 'V2')
_S2_NOTE_VARIANT = next(variant for variant in VARIANTS if variant.id == 'V18')


@dataclass(frozen=True)
class _S2Action:
    variant: Variant
    value: str
    entry: dict

    @property
    def key(self):
        return self.entry['key']


def _s2_record(target, filename, evidence):
    (target.directory / filename).write_text(json.dumps(evidence, indent=2, sort_keys=True) + '\n', encoding='utf-8')


def _s2_effect_counts(before, after, actions):
    counts = Counter(action.variant.id for action in actions)
    expected = {
        'tracking_values': counts['V2'], 'mail_message': len(actions), 'mail_notification': counts['V18'],
        'mail_mail': 0, 'archived_activities': 0, 'crm_lead_lost': 0, 'ir_cron_trigger': 0,
    }
    deltas = {key: after['counts'][key] - before['counts'][key] for key in expected}
    _require(deltas == expected, f'Unexpected committed effects: {deltas}; expected {expected}.')
    old_ids = {row['id'] for row in before['rows']['mail_message']}
    new_messages = [row for row in after['rows']['mail_message'] if row['id'] not in old_ids]
    for action, message in zip(actions, new_messages, strict=True):
        body = re.sub(r'<[^>]*>', '', unescape(message['body'] or ''))
        notifications = sum(row['mail_message_id'] == message['id'] for row in after['rows']['mail_notification'])
        if action.variant == _S2_SAVE_VARIANT:
            _require(message['message_type'] == 'tracking' and
                     re.search(rf'(?<!\d){action.value}(?!\d)', body.rsplit('→', 1)[-1]) and not notifications,
                     'A revenue change lacks its own tracking value or sent an unexpected notification.')
        else:
            _require(action.value in body and notifications == 1,
                     'A note lacks its own committed message or inbox notification.')
    revenue = next(action.value for action in reversed(actions) if action.variant == _S2_SAVE_VARIANT)
    _require(after['rows']['crm_lead'][0]['expected_revenue'] == int(revenue),
             'The final revenue does not match the last replayed edit.')
    return deltas


async def _s2_intake(target, ui, evidence):
    entries, actions = set(), []
    for index in range(_S2_BATCH_SIZE):
        variant = _S2_NOTE_VARIANT if index % 2 else _S2_SAVE_VARIANT
        value = f'S2 offline note {index:02d}' if index % 2 else str(101 + index)
        lead = ui.records['leads']['note']
        payload = (dict(thread_model='crm.lead', thread_id=lead, post_data=dict(
            body=f'<p>{value}</p>', subtype_xmlid='mail.mt_note', message_type='comment', partner_ids=[]))
            if variant == _S2_NOTE_VARIANT else dict(model='crm.lead', method='web_save',
                                                args=[[lead], {'expected_revenue': int(value)}]))
        answer = await asyncio.to_thread(ui.evaluate, f'''(async op => {{
            const {{ submitCrmOperation }} = odoo.loader.modules.get('@crm/offline/crm_keyed_orm');
            const {{ user }} = odoo.loader.modules.get('@web/core/user');
            const crm = odoo.__WOWL_DEBUG__.root.env.crmOffline;
            if (op.kind === 'message_post') op.params.context = user.context;
            else op.params.kwargs = {{context: user.context, specification: {{}}}};
            const answer = await submitCrmOperation(crm, crm.offline, op);
            return {{queued: Boolean(answer.queued), reason: answer.error?.message}};
        }})({json.dumps({'kind': variant.kind, 'params': payload})})''')
        _require(answer['queued'], f'S2 action {index + 1} ({variant.id}) was not accepted: {answer.get("reason")}')
        fresh = await _eventually(lambda: _fresh_entries(target.chrome, entries, 1), timeout=15,
                                  reason=f'S2 action {index + 1} ({variant.id}) did not enter the durable queue.')
        _require(len(fresh) == 1, f'S2 action {index + 1} did not journal exactly one entry.')
        entry, = fresh
        entries.add(entry['key'])
        actions.append(_S2Action(variant, value, entry))
        evidence['intake'].append({'variant': variant.id, 'seq': entry['seq'], 'op': _key_digest(entry['key'])})
        _s2_record(target, 's2-mid-send.json', evidence)
    return actions


async def _s2_kill_at_hold(target, held, pending):
    proxy, chrome = target.proxy, target.chrome
    action = pending[0]
    _require(held.kind == 'replay_paused' and not any(
        event.request_id == held.request_id and event.kind == 'terminal' for event in proxy.events[held.index:]),
        'The requested attempt was no longer held when Chrome was killed.')
    before, process = chrome.metadata()['invocations'], chrome.process
    started, mark = monotonic(), len(proxy.events)
    await _finish_task(asyncio.create_task(asyncio.to_thread(chrome.kill)))
    _require(chrome.process is None and process.returncode == -9, 'The owned Chrome process did not exit on SIGKILL.')
    proxy.cut()
    keys = {item.key for item in pending}
    _require(not any(event.op in keys and (event.kind == 'forwarded' or
                 (event.kind == 'received' and (event.op != action.key or event.route != action.variant.route)))
                 for event in proxy.events), 'Unexpected queued traffic reached the interruption boundary.')
    return {'held': held.index, 'request_id': held.request_id, 'seq': action.entry['seq'],
            'previous_launch': len(before), 'killed_at': started, 'proxy_at_kill': mark}


def _s2_journal_v2(schema):
    return schema == {'version': JOURNAL_VERSION, 'stores': list(JOURNAL_STORES)}


_S2_ENTRY_IDENTITY = ('db', 'uid', 'epoch', 'key', 'journal', 'seq', 'format')
_S2_SETTLEMENT_PROBE = '''(origin, version, entries) => {
    if (location.origin !== origin || window !== window.top) return;
    const completed = window.__crmGateS2Settlements = [];
    const expected = new Map(entries.map(entry => [entry.key, entry]));
    const owner = entries[0];
    const active = new WeakSet();
    const matched = new WeakMap();
    const sameKey = (key, exact) => Array.isArray(key) && indexedDB.cmp(key, exact) === 0;
    const isSettlement = tx => tx.db.name === 'offline_queue' && tx.db.version === version &&
        tx.mode === 'readwrite' && tx.durability === 'strict' &&
        [...tx.objectStoreNames].join(' ') === 'counters placeholders queue scope';
    const nativeGet = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...args) {
        const request = Reflect.apply(nativeGet, this, args);
        const tx = this.transaction;
        if (!isSettlement(tx)) return request;
        const [key] = args;
        if (this.name === 'scope' && sameKey(key, ['active']) && !active.has(tx)) {
            request.addEventListener('success', () => {
                const row = request.result;
                if (row?.state === 'active' && ['db', 'uid', 'epoch'].every(field => row[field] === owner[field])) {
                    active.add(tx);
                }
            }, {once: true});
        } else if (this.name === 'queue' && active.has(tx)) {
            const entry = Array.isArray(key) && expected.get(key[2]);
            if (!entry || !sameKey(key, [entry.db, entry.uid, entry.key])) return request;
            request.addEventListener('success', () => {
                const row = request.result;
                if (!['pending', 'paused'].includes(row?.state) || row.dependency ||
                        !Object.keys(entry).every(field => row[field] === entry[field])) return;
                const deletion = {entry, queue: false, projection: false};
                matched.set(tx, deletion);
                tx.addEventListener('complete', event => {
                    if (event.isTrusted && deletion.queue && deletion.projection) {
                        completed.push({...entry, event: event.type, durability: tx.durability});
                    }
                }, {once: true});
            }, {once: true});
        }
        return request;
    };
    const nativeDelete = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (...args) {
        const request = Reflect.apply(nativeDelete, this, args);
        const deletion = matched.get(this.transaction);
        if (!deletion) return request;
        const {db, uid, key, format} = deletion.entry;
        if (this.name === 'queue' && sameKey(args[0], [db, uid, key])) {
            request.addEventListener('success', () => { deletion.queue = true; }, {once: true});
        } else if (this.name === 'counters' && sameKey(args[0], [db, uid, 'projection', format, 'rows', key])) {
            request.addEventListener('success', () => { deletion.projection = true; }, {once: true});
        }
        return request;
    };
}'''


def _s2_queue_identity(queue):
    return [tuple(row[field] for field in (*_S2_ENTRY_IDENTITY, 'state'))
            for row in sorted(queue, key=lambda row: row['seq'])]


def _s2_pending_before_replay(indexeddb, expected):
    schema = indexeddb['inventory'].get('offline_queue')
    journal = indexeddb['journal']
    _require(indexeddb['observed'] and _s2_journal_v2(schema) and journal is not None,
             'The restarted profile did not expose the complete deployed journal.')
    owner = {key: expected[0][key] for key in ('db', 'uid', 'epoch')}
    queue = sorted(journal['queue'], key=lambda row: row['seq'])
    _require(journal['owner'] == owner | {'state': 'active'} and queue and queue[0]['attempted'] is True
             and all(entry['state'] == 'pending' for entry in expected)
             and _s2_queue_identity(queue) == _s2_queue_identity(expected),
             'The killed profile did not reopen with exactly its unretired entries before replay.')
    return {'schema': schema, 'owner': owner, 'sequences': [row['seq'] for row in queue]}


def _s2_matching_settlements(entries, witnesses, launch):
    expected = {entry['key']: entry for entry in entries}
    matches = {row['key']: row for row in witnesses
               if row['key'] in expected and row.get('event') == 'complete' and row.get('durability') == 'strict'
               and row.get('launch') == launch
               and all(row.get(field) == expected[row['key']][field] for field in _S2_ENTRY_IDENTITY)}
    return matches if matches.keys() == expected.keys() else None


async def _s2_recover(target, ui, prefix, pending, window, proof, *, earlier_witnesses=()):
    chrome, observer, proxy = target.chrome, target.observer, target.proxy
    await _s2_keep_tabs(chrome, chrome.page)
    await _s2_chrome(ui.open, '/web/health', 'body')
    entries = [action.entry for action in prefix]
    pending_entries = [action.entry for action in pending]
    earlier = [entry for entry in entries if entry['seq'] < proof['seq']]
    recovering = [entry for entry in entries if entry['seq'] >= proof['seq']]
    disk = (await _s2_chrome(chrome.storage_snapshot))['indexeddb']
    proof['reopened_before_replay'] = _s2_pending_before_replay(disk, recovering + pending_entries)
    _require_no_primary_write(proxy, proof['proxy_at_kill'])
    launch = len(chrome.metadata()['invocations'])
    previous = _s2_matching_settlements(earlier, earlier_witnesses, launch - 1)
    _require(previous is not None, 'The earlier prefix lacks strict settlement evidence from its recovery launch.')
    watched = [{field: entry[field] for field in _S2_ENTRY_IDENTITY} for entry in recovering]
    source = f'(({_S2_SETTLEMENT_PROBE})({json.dumps(chrome.origin)}, {JOURNAL_VERSION}, {json.dumps(watched)}))'
    await _s2_chrome(chrome._page_call, 'Page.addScriptToEvaluateOnNewDocument', {'source': source}, ui.tab)
    await asyncio.to_thread(chrome.navigate, ui.records['pipeline'] + '/' + str(ui.records['leads']['note']))
    await asyncio.to_thread(ui.visible, _FORM)
    await asyncio.to_thread(ui.ready)
    rows = await _wait_commit(target, entries, timeout=window.remaining())
    keys = _keys(entries)
    pending_identity = _s2_queue_identity(pending_entries)
    owner = proof['reopened_before_replay']['owner'] | {'state': 'active'}

    def settled():
        journal = _journal(chrome)
        if journal['owner'] != owner or _s2_queue_identity(journal['queue']) != pending_identity:
            return None
        retirements = {
            row['key']: {field: row[field] for field in ('acknowledged', 'endedAt', 'outcome')}
            for row in journal['trace']
            if row['key'] in keys and _acknowledged_trace(row, owner) and row.get('outcome') == 'retired'
        }
        if retirements.keys() != keys:
            return None
        witnessed = ui.evaluate('window.__crmGateS2Settlements ?? []')
        fresh = _s2_matching_settlements(recovering, (row | {'launch': launch} for row in witnessed), launch)
        return (retirements, previous | fresh) if fresh is not None else None

    retirements, settlements = await _eventually(
        settled, timeout=window.remaining(),
        reason='The browser did not show strict settlement commits, acknowledgements and the exact pending suffix.')
    restarted = next(action for action in prefix if action.entry['seq'] == proof['seq'])
    resend = next((event for event in target.proxy.events[proof['held']:]
                   if event.kind == 'received' and event.op == restarted.key and event.timestamp > proof['killed_at']), None)
    _require(resend is not None, 'The interrupted operation did not resend with the same key.')
    proof['G1'] = {'seconds_since_restore': monotonic() - window.start, 'retired': len(settlements),
                   'remaining': len(pending), 'window_seconds': window.seconds, 'resend': resend.index,
                   'retirement_traces': [
                       {'seq': entry['seq'], 'op': _key_digest(entry['key'])} | retirements[entry['key']]
                       for entry in entries
                   ], 'settlement_witnesses': [
                       {'seq': entry['seq'], 'op': _key_digest(entry['key'])} |
                       {field: settlements[entry['key']][field] for field in ('launch', 'event', 'durability')}
                       for entry in entries
                   ]}
    all_rows = await asyncio.to_thread(observer.ledger, journal=entries[0]['journal'])
    _check_order(entries, all_rows)
    proof['G2'] = {'sequence': [row['sequence'] for row in all_rows]}
    route_counts = Counter((row['route_kind'], row['model_name'], row['method']) for row in rows)
    _require(route_counts == Counter((action.variant.kind, action.variant.model, action.variant.method)
                                     for action in prefix), 'S2 replay committed a different operation mix.')
    _require(all(row['id'] == proof_id for row, proof_id in zip(all_rows, proof.get('earlier_ids', ()))),
             'Second replay changed the earlier ledger prefix.')
    return [row['id'] for row in rows], list(settlements.values())


async def _s2_final_ui(ui, window):
    for screen in (_FORM, _PIPELINE):
        if screen == _PIPELINE:
            await asyncio.to_thread(ui.pipeline)
        await _eventually(lambda: _settlement(ui, screen), timeout=window.remaining(),
                          reason='The recovered CRM screen, review, status or overlays did not settle.')


async def _s2_warm_lead(ui, lead, note_id, evidence):
    proof = evidence['pre_cut'] = {}

    async def observe(name, expression, reason):
        try:
            proof[name] = await _s2_chrome(ui.chrome.wait_for, expression, target=ui.tab, timeout=25)
        except (TimeoutError, DevToolsError) as error:
            raise EvidenceFailure(reason) from error
        return proof[name]

    crm = 'odoo.__WOWL_DEBUG__.root.env.crmOffline'
    chatter = _mounted_lead_chatter(lead)
    try:
        await observe('form_write_ready', f'''(() => {{
            const facts = {crm}.view?.operationFacts?.({{
                kind: 'call_kw', params: {{model: 'crm.lead', method: 'web_save', args: [[{lead}]]}},
            }});
            return Boolean(facts?.recordKnown && facts.canWrite);
        }})()''', 'The mounted fixture lead did not become authorized for form saves before the cut.')
        await observe('capture_ready', f'{crm}.canCapture()',
                      'CRM scope did not become ready to capture online chatter before the cut.')
        await observe('chatter_mounted', f'Boolean({chatter})',
                      'The fixture lead did not mount its own chatter before the cut.')
        fetched = await observe('native_history', _native_note_fetch(chatter, note_id),
                                'The native fixture chatter fetch did not complete before the cut.')
        _require(note_id in fetched['message_ids'], 'The native chatter fetch did not return the committed fixture note.')
        _require(fetched['can_post'], 'The fixture chatter did not authorize posting a note.')
        await observe('saved_history', f'''(async () => {{
            const history = await (await {crm}.getStore())?.getHistory({lead});
            const window = history?.windows.find(window => window.messages.some(message => message.id === {note_id}));
            return window && {{note_id: {note_id}, saved_at: window.savedAt}};
        }})()''', 'The fetched fixture note did not reach the persisted CRM history store before the cut.')
        await observe('history_controls_ready', f'{crm}.state.historyControls?.leadId === {lead}',
                      'CRM did not recognize the persisted thread for offline note intake before the cut.')
    finally:
        _s2_record(ui.target, 's2-mid-send.json', evidence)


async def run_s2_mid_send(*, open_target, seed):
    async with open_target('S2-mid-send', arm='branch', viewport=MOBILE) as target:
        ui, proxy, chrome = _Ui(target, MOBILE), target.proxy, target.chrome
        lead = ui.records['leads']['note']
        cron = ui.records['enrichment_cron']

        def snapshot():
            return target.observer.business_snapshot([lead], cron_ids=[cron] if cron else [])

        window_seconds = drain_window(FLAP_SECONDS)
        evidence = {'batch_size': _S2_BATCH_SIZE, 'flap_seconds': FLAP_SECONDS, 'seeds': [seed, seed + 1],
                    'window_seconds': window_seconds, 'intake': [], 'recoveries': []}
        _s2_record(target, 's2-mid-send.json', evidence)
        await _s2_chrome(ui.login, ui.records['action_owners']['default'])
        profile = _s2_profile(chrome)
        await _s2_chrome(chrome.relaunch)
        await _s2_keep_tabs(chrome, chrome.page)
        await _s2_chrome(ui.pipeline)
        await _s2_chrome(ui.ready)
        await _s2_chrome(ui.lead, 'note')
        await _s2_chrome(ui.ready)
        guard = await _s2_chrome(ui.evaluate, '''(() => {
            const {ready, unsafe_paths, onchange_fields} =
                odoo.__WOWL_DEBUG__.root.env.crmOffline.offline.getKeyedReadiness('crm');
            return {ready, unsafe_paths, onchange_fields};
        })()''')
        evidence['readiness'] = guard
        _s2_record(target, 's2-mid-send.json', evidence)
        paths = {f'{variant.model}.{variant.method}' for variant in (_S2_SAVE_VARIANT, _S2_NOTE_VARIANT)}
        _require(guard['ready'] is True and paths.isdisjoint(guard['unsafe_paths']) and
                 'expected_revenue' not in guard['onchange_fields'],
                 'S2 needs a ready guard that accepts protected notes and offline revenue edits.')
        initial = await asyncio.to_thread(snapshot)
        notes = [row['id'] for row in initial['rows']['mail_message']
                 if row['message_type'] == 'comment' and 'Fixture pipeline note' in (row['body'] or '')]
        _require(len(notes) == 1, 'S2 needs one committed fixture note on the selected lead.')
        await _s2_warm_lead(ui, lead, notes[0], evidence)
        baseline_launches = len(chrome.metadata()['invocations'])
        before = await asyncio.to_thread(snapshot)
        webhook = target.fixtures.webhook
        _require(webhook is not None, 'S2 needs a running webhook sink to verify committed effects.')
        webhook_count = webhook.count
        holder = _Ui(target, MOBILE, await asyncio.to_thread(chrome.new_tab))
        await asyncio.to_thread(holder.open, '/web/health', 'body')
        await asyncio.to_thread(chrome._page_call, 'Page.bringToFront')
        async with asyncio.TaskGroup() as tasks, AsyncExitStack() as replay:
            async with _hold_sender(holder):
                start = len(proxy.events)
                proxy.cut()
                await asyncio.to_thread(ui.go_degraded)
                actions = await _s2_intake(target, ui, evidence)
                _require(not await asyncio.to_thread(target.observer.ledger, journal=actions[0].entry['journal']) and
                         not any(event.op for event in proxy.events[start:]), 'The sealed batch sent a request during the cut.')
                first, second = actions[0], actions[_S2_CHECKPOINT]
                flap_start = replay.enter_context(
                    _pause_pending_writes(proxy, {item.key: item.variant.route for item in actions}))
                tasks.create_task(proxy.flap(FLAP_SECONDS, seed=seed))
                cut = await proxy.wait_for('cut', after=flap_start, timeout=FLAP_SECONDS)
                await proxy.wait_for('restored', after=cut.index, timeout=FLAP_SECONDS)
            held = await proxy.wait_for('replay_paused', op=first.key, after=flap_start, timeout=FLAP_SECONDS)
            evidence['recoveries'].append(await _s2_kill_at_hold(target, held, actions))
            _s2_record(target, 's2-mid-send.json', evidence)
        _require(sum(event.kind == 'cut' for event in proxy.events[flap_start:]) >= 2 and
                 sum(event.kind == 'restored' for event in proxy.events[flap_start:]) >= 2,
                 'The first seeded link schedule did not flap.')
        prefix, suffix = actions[:_S2_CHECKPOINT], actions[_S2_CHECKPOINT:]
        async with AsyncExitStack() as replay:
            replay.enter_context(proxy.pause_replays(item.key for item in suffix))
            first_window = _RecoveryWindow(next(event.timestamp for event in reversed(proxy.events)
                                                if event.kind == 'restored'), window_seconds)
            await _finish_task(asyncio.create_task(asyncio.to_thread(chrome.relaunch)))
            recovered, witnesses = await _s2_recover(target, ui, prefix, suffix, first_window, evidence['recoveries'][0])
            middle = await asyncio.to_thread(snapshot)
            evidence['recoveries'][0]['G3'] = _s2_effect_counts(before, middle, prefix)
            _require(webhook.count == webhook_count, 'S2 revenue edits or notes sent a webhook.')
            _s2_record(target, 's2-mid-send.json', evidence)
            held = await proxy.wait_for('replay_paused', op=second.key, timeout=first_window.remaining())
            flap_start = len(proxy.events)
            async with asyncio.TaskGroup() as tasks:
                tasks.create_task(proxy.flap(FLAP_SECONDS, seed=seed + 1))
                await proxy.wait_for('flap', after=flap_start)
                evidence['recoveries'].append(await _s2_kill_at_hold(target, held, suffix))
                _s2_record(target, 's2-mid-send.json', evidence)
                await replay.aclose()
                await _finish_task(asyncio.create_task(asyncio.to_thread(chrome.relaunch)))
        second_window = _RecoveryWindow(next(event.timestamp for event in reversed(proxy.events)
                                             if event.kind == 'restored'), window_seconds)
        _require(sum(event.kind == 'restored' for event in proxy.events[flap_start:]) >= 2,
                 'The second seeded link schedule did not flap.')
        evidence['recoveries'][1]['earlier_ids'] = recovered
        await _s2_recover(target, ui, actions, [], second_window, evidence['recoveries'][1], earlier_witnesses=witnesses)
        after = await asyncio.to_thread(snapshot)
        evidence['recoveries'][1]['G3'] = _s2_effect_counts(middle, after, actions[_S2_CHECKPOINT:])
        _require(webhook.count == webhook_count, 'S2 revenue edits or notes sent a webhook.')
        _require(_s2_profile(chrome) == profile and len(chrome.metadata()['invocations']) == baseline_launches + 2,
                 'The run did not retain one profile across two relaunches.')
        await _s2_final_ui(ui, second_window)
        evidence['final_screen_settled'] = True
        _s2_record(target, 's2-mid-send.json', evidence)
        return evidence


_S2_LEGACY_MODELS = {'crm.lead': 'S2 queued pinned lead', 'res.partner': 'S2 queued pinned contact'}
_S2_BOUNDARIES = {'journal_creation': ('offline_queue', 'upgradeneeded'), 'legacy_deletion': ('offline', 'blocked')}
_S2_LEGACY_READ_PROBE = '''(origin, fixtures) => {
    if (location.origin !== origin) return;
    const evidence = window.__crmGateLegacyReads = { completed: 0, fixtureRows: [] };
    for (const method of ['get', 'getAll', 'getAllRecords']) {
        const native = IDBObjectStore.prototype[method];
        if (!native) continue;
        IDBObjectStore.prototype[method] = function (...args) {
            const query = Reflect.apply(native, this, args);
            if (this.name === 'orm-to-sync' && this.transaction.db.name === 'offline') {
                query.addEventListener('success', () => {
                    evidence.completed++;
                    for (const item of [query.result].flat()) {
                        const text = typeof item === 'string' ? item : item?.value;
                        const fixture = fixtures.find(({name}) => typeof text === 'string' && text.includes(name));
                        if (fixture) evidence.fixtureRows.push(fixture.model);
                    }
                }, {once: true});
            }
            return query;
        };
    }
}'''


async def _s2_chrome(operation, *args, **kwargs):
    return await _finish_task(asyncio.create_task(asyncio.to_thread(operation, *args, **kwargs)))


@asynccontextmanager
async def s2_activate_branch(runtime, target, run_owned):
    await target.stop_server()
    branch = runtime.target(target.fixtures, target.database, 'S2-migrated', branch=True)
    try:
        await run_owned(runtime.upgrade, branch.fixtures, branch.database, branch.directory)
        await branch.start_server()
        yield branch
    finally:
        await branch.stop_server()


def _s2_legacy_fixtures(target):
    records = target.database.records
    ids = {'crm.lead': records['leads']['stage'], 'res.partner': records['partners']['sync']}
    return [{'model': model, 'id': ids[model], 'name': name, 'key': 'crm-gate-' + model.replace('.', '-')}
            for model, name in _S2_LEGACY_MODELS.items()]


def _s2_profile(chrome):
    stat = chrome.profile.stat()
    return [str(chrome.profile), stat.st_dev, stat.st_ino]


async def _s2_keep_tabs(chrome, *keep):
    for page in await _s2_chrome(chrome.targets):
        if page['kind'] == 'page' and page['attached'] and page['id'] not in keep:
            await _s2_chrome(chrome.close_tab, page['id'])


def _s2_legacy_inventory(chrome, fixtures, *, target=None):
    return chrome._storage_probe('''
        return withDB('offline', async db => {
            const version = await read(db, '__DBVersion__', store => store.get('__version__'));
            const keys = await read(db, 'orm-to-sync', store => store.getAllKeys()) ?? [];
            const rows = await Promise.all(params.fixtures.map(async fixture => {
                const raw = await read(db, 'orm-to-sync', store => store.get(fixture.key));
                const row = raw && JSON.parse(raw);
                return {model: fixture.model, found: Boolean(row), matches: Boolean(row && row.model === fixture.model &&
                    row.method === 'write' && row.args[0][0] === fixture.id && row.args[1].name === fixture.name)};
            }));
            return {version, native_version: db.version, keys, rows};
        });
    ''', fixtures=fixtures, target=target)


async def _s2_pinned_profile(target, fixtures):
    chrome = target.chrome
    _require(target.source == await asyncio.to_thread(target.fixtures.export_pin),
             'The legacy profile was not served from the pinned archive.')
    ui = _Ui(target, MOBILE)
    await _s2_chrome(ui.login, ui.records['action_owners']['default'])
    await _s2_chrome(ui.visible, _PIPELINE)
    await _s2_chrome(chrome.relaunch)
    await _s2_keep_tabs(chrome, chrome.page)
    await _s2_chrome(ui.pipeline)
    await _s2_chrome(ui.wait, '''Boolean(odoo.__WOWL_DEBUG__?.root?.env?.services.offline?.scheduleORM &&
        !odoo.loader.modules.has('@crm/offline/crm_offline_service'))''')
    profile = _s2_profile(chrome)
    transport_start = len(target.proxy.events)
    target.proxy.cut()
    queued = await _s2_chrome(ui.evaluate, f'''(async fixtures => {{
        const offline = odoo.__WOWL_DEBUG__.root.env.services.offline;
        const {{ user }} = odoo.loader.modules.get('@web/core/user');
        await offline.checkConnection();
        if (!offline.offline) return null;
        return fixtures.map((fixture, index) => offline.scheduleORM(fixture.model, 'write',
            [[fixture.id], {{name: fixture.name}}], {{context: user.context}},
            {{id: fixture.key, extras: {{timeStamp: Date.now() + index}}}}));
    }})({json.dumps(fixtures)})''')
    keys = {row['key'] for row in fixtures}
    _require(queued is not None and set(queued) == keys, 'The pinned client did not queue both model writes offline.')

    def on_disk():
        state = _s2_legacy_inventory(chrome, fixtures)
        return state if state and set(state['keys']) == keys and all(row['matches'] for row in state['rows']) else None

    legacy = await _eventually(on_disk, timeout=15, reason='Both pinned offline rows did not reach native IndexedDB.')
    inventory = (await _s2_chrome(chrome.storage_snapshot))['indexeddb']['inventory']
    _require('offline_queue' not in inventory, 'The pinned profile already had a newer journal.')
    _require(not any(event.kind == 'received' and event.route in _s2_legacy_routes() for event in
                     target.proxy.events[transport_start:]), 'A pinned legacy write reached the proxy during the cut.')
    return profile, legacy


def _s2_legacy_routes():
    return {f'/web/dataset/call_kw/{model}/write' for model in _S2_LEGACY_MODELS}


def _s2_observe_legacy_reads(chrome, fixtures, tab):
    source = f'(({_S2_LEGACY_READ_PROBE})({json.dumps(chrome.origin)}, {json.dumps(fixtures)}))'
    chrome._page_call('Page.addScriptToEvaluateOnNewDocument', {'source': source}, tab)


def _s2_branch_network(chrome, tab, *, since):
    paths = _s2_legacy_routes() | {'/crm/offline/call_kw/crm.lead/web_save'}
    return [{key: row[key] for key in ('target', 'generation', 'method', 'state')}
            | {'route': row['url']['path'], 'status': row.get('status')}
            for row in chrome.network_records(target_type='page', since=since)
            if row['target'] == tab and row['method'] == 'POST' and row['url'].get('path') in paths]


def _s2_boundary_matches(event, boundary, tab, legacy_version):
    versions = (0, JOURNAL_VERSION, 'versionchange') if boundary == 'journal_creation' else (legacy_version, None, None)
    return (event['target'] == tab and (event['database'], event['event']) == _S2_BOUNDARIES[boundary]
            and (event['old_version'], event['new_version'], event['transaction']) == versions)


async def _s2_migration_boundary(target, upgrade, boundary):
    fixtures, chrome, proxy = _s2_legacy_fixtures(target), target.chrome, target.proxy
    profile, legacy = await _s2_pinned_profile(target, fixtures)
    uid = target.database.records['users'][target.database.records['action_owners']['default']]

    def names():
        rows = target.observer.business_snapshot([fixtures[0]['id']], partner_ids=[fixtures[1]['id']])['rows']
        return [rows['crm_lead'][0]['name'], rows['res_partner'][0]['name']]

    before = await asyncio.to_thread(names)
    evidence = {'pin': PIN, 'seeded': legacy, 'profile': profile, 'database': target.database.name}
    _s2_record(target, 's2-client-migration.json', evidence)
    async with upgrade(target) as branch:
        evidence['branch'] = branch.directory.name
        tab = await _s2_chrome(chrome.new_tab)
        await _s2_keep_tabs(chrome, tab)
        net_start = len(await _s2_chrome(chrome.network_records))
        transport_start = len(proxy.events)
        proxy.restore()
        blocker = None
        if boundary == 'legacy_deletion':
            blocker = await _s2_chrome(chrome.new_tab)
            await _s2_chrome(_Ui(target, MOBILE, blocker).open, '/web/health', 'body')
        await _s2_chrome(chrome.arm_storage_boundary, boundary, target=tab, blocker=blocker)
        await _s2_chrome(chrome._page_call, 'Page.bringToFront', target=tab)
        await _s2_chrome(chrome.navigate, target.database.records['pipeline'], target=tab)
        event = await _s2_chrome(chrome.wait_storage_boundary, target=tab)
        _require(_s2_boundary_matches(event, boundary, tab, legacy['native_version']),
                 'Chrome did not pause at the requested native migration boundary.')
        evidence['boundary'] = event
        _s2_record(target, 's2-client-migration.json', evidence)
        process = chrome.process
        await _s2_chrome(chrome.kill)
        _require(process.returncode == -9, 'Chrome did not die at the native migration boundary.')
        proxy.cut()
        await _s2_chrome(chrome.relaunch)
        _require(_s2_profile(chrome) == profile, 'Migration did not relaunch the pinned profile.')
        tab = chrome.page
        await _s2_keep_tabs(chrome, tab)
        proxy.restore()
        ui = _Ui(target, MOBILE, tab)
        await _s2_chrome(chrome.configure_viewport, MOBILE, target=tab)
        inspector = await _s2_chrome(chrome.new_tab)
        await _s2_chrome(_Ui(target, MOBILE, inspector).open, '/web/health', 'body')
        old = await _s2_chrome(_s2_legacy_inventory, chrome, fixtures, target=inspector)
        storage = await _s2_chrome(chrome.storage_snapshot, target=inspector)
        evidence['legacy_after_kill'] = old
        evidence['journal_after_kill'] = storage['indexeddb']['inventory'].get('offline_queue')
        _s2_record(target, 's2-client-migration.json', evidence)
        schema = evidence['journal_after_kill']
        if boundary == 'journal_creation':
            _require(schema is None, 'Killing Chrome before the first journal creation committed left a database.')
            _require(old is None or old == legacy or not old['keys'],
                     'The journal creation interruption left a partial legacy queue.')
        else:
            _require(old == legacy, 'Killing at the blocked deletion did not preserve the original legacy rows.')
            _require(schema is None or _s2_journal_v2(schema), 'The deletion interruption exposed a partial journal.')
        await _s2_chrome(_s2_observe_legacy_reads, chrome, fixtures, tab)
        await _s2_chrome(chrome._page_call, 'Page.bringToFront', target=tab)
        await _s2_chrome(ui.pipeline)
        await _s2_chrome(ui.ready)
        read = await _s2_chrome(ui.wait, '''(() => {
            const reads = window.__crmGateLegacyReads;
            const env = odoo.__WOWL_DEBUG__?.root?.env;
            if (!reads?.completed || !env?.services.offline) return null;
            return {reads, models: Object.values(env.services.offline.scheduledORM).map(row => row.value.model),
                visible: document.body.innerText};
        })()''')
        state = (await _s2_chrome(chrome.storage_snapshot, target=inspector))['indexeddb']
        after = await _s2_chrome(_s2_legacy_inventory, chrome, fixtures, target=inspector)
        app_traffic = await _s2_chrome(_s2_branch_network, chrome, tab, since=net_start)
        legacy_routes = _s2_legacy_routes()
        proxy_traffic = [entry.index for entry in proxy.events[transport_start:] if entry.kind == 'received'
                         and (entry.route in legacy_routes or entry.op)]
        journal = state['journal'] or {}
        owner = journal.get('owner') or {}
        schema = state['inventory'].get('offline_queue') or {}
        evidence.update(legacy_after_relaunch=after, branch_legacy_reads=read['reads'], branch_legacy_models=read['models'],
                        branch_writes=app_traffic, proxy_write_indices=proxy_traffic,
                        journal_stores=schema, journal_owner=owner)
        _s2_record(target, 's2-client-migration.json', evidence)
        _require(state['observed'] and _s2_journal_v2(schema) and
                 (owner.get('db'), owner.get('uid'), owner.get('state')) == (target.database.name, uid, 'active') and
                 owner.get('epoch') and not (journal['queue'] or journal['trace'] or journal['placeholders'] or journal['counter']),
                 'The reopened profile did not have a whole, empty journal bound to the pinned owner.')
        _require(after and after.get('version') and after['version'] != legacy['version'] and
                 not after['keys'] and not any(row['found'] for row in after['rows']),
                 'The version change did not retire both baseline rows with the legacy database.')
        _require(not read['reads']['fixtureRows'] and not read['models'] and
                 not any(row['name'] in read['visible'] for row in fixtures), 'The branch read or showed a pinned row.')
        _require(not app_traffic and not proxy_traffic and await asyncio.to_thread(names) == before,
                 'A pinned operation was forwarded, promoted, or changed committed data after relaunch.')
    return evidence


async def _s2_pinned_tab(target, upgrade):
    fixtures, chrome, proxy = _s2_legacy_fixtures(target), target.chrome, target.proxy
    profile, legacy = await _s2_pinned_profile(target, fixtures)
    pinned_tab = chrome.page
    async with upgrade(target) as branch:
        tab = await _s2_chrome(chrome.new_tab)
        await _s2_chrome(chrome.configure_viewport, MOBILE, target=tab)
        pinned = _Ui(target, MOBILE, pinned_tab)
        ui = _Ui(target, MOBILE, tab)
        net_start, transport_start = len(chrome.network_records()), len(proxy.events)
        proxy.restore()
        probe = await _s2_chrome(pinned.evaluate, '''(async () => {
            const offline = odoo.__WOWL_DEBUG__?.root?.env?.services.offline;
            if (!offline || odoo.loader.modules.has('@crm/offline/crm_offline_service')) return null;
            await offline.checkConnection();
            return {online: !offline.offline};
        })()''')
        _require(probe is not None and probe['online'], 'The open pinned tab did not attempt to reconnect.')
        await _s2_chrome(ui.pipeline)
        await _s2_chrome(ui.ready)
        await _s2_chrome(pinned.wait, '''(() => {
            const offline = odoo.__WOWL_DEBUG__?.root?.env?.services.offline;
            return Boolean(offline && !offline.syncingORM);
        })()''')
        evidence = {'pin': PIN, 'profile': profile, 'seeded': legacy, 'branch': branch.directory.name,
                    'pinned_tab': pinned_tab, 'branch_tab': tab, 'pinned_check_connection': probe,
                    'pinned_writes': await _s2_chrome(_s2_branch_network, chrome, pinned_tab, since=net_start),
                    'branch_writes': await _s2_chrome(_s2_branch_network, chrome, tab, since=net_start),
                    'proxy_writes': [{'route': row.route, 'index': row.index} for row in proxy.events[transport_start:]
                                     if row.kind == 'received' and row.route in _s2_legacy_routes()]}
        _s2_record(target, 's2-mixed-tab.json', evidence)
    return evidence


async def run_s2_client_migration(*, open_target, upgrade):
    async def run(label, callback):
        async with open_target(label, arm='pin', viewport=MOBILE) as target:
            return await callback(target)

    checks = {}
    for boundary in _S2_BOUNDARIES:
        checks[boundary] = await _collect(lambda: run(
            f'S2-{boundary}', lambda target: _s2_migration_boundary(target, upgrade, boundary)))
    observation = await _collect(lambda: run('S2-pinned-tab', lambda target: _s2_pinned_tab(target, upgrade)))
    return _aggregate(checks) | {'pinned_tab_observation': observation}


async def _s2_update(open_target, prepare):
    async with open_target('S2-update', arm='branch', viewport=MOBILE) as target:
        planned_outage = 600
        replay_seconds = drain_window(planned_outage)
        _s2_record(target, 'upgrade-plan.json', {'batch_size': 20, 'outage_seconds': planned_outage,
                                                'replay_seconds': replay_seconds})
        batch = await prepare(target=target, count=20)
        cut = await target.proxy.wait_for('cut')
        journal = await asyncio.to_thread(_journal, target.chrome)
        entries = sorted(journal['queue'], key=lambda entry: entry['seq'])
        _require(len(entries) == 20 and all(entry['state'] == 'pending' for entry in entries),
                 'The upgrade fixture did not retain 20 pending changes.')
        keys = [entry['key'] for entry in entries]
        fixtures, observer = target.fixtures, target.observer
        command = fixtures.odoo_command(target.database.name, '-u', 'crm', '--stop-after-init', '--no-http',
                                        source=fixtures.repository)
        interrupted = [*command, '--db_app_name=odoo-{pid}', '--pre-upgrade-scripts',
                       str(Path(__file__).with_name('pg_observer.py').resolve())]
        target.proxy.cut()
        await target.stop_server(abrupt=False)
        async with _fixture_process(fixtures, interrupted, target.directory / 'interrupted-update',
                                    timeout=30) as (update, record):
            work = await _interrupt_update(update, observer, record)
        await asyncio.to_thread(observer.wait_for_backend_exit, work, timeout=15)

        async def require_pending():
            current = sorted((await asyncio.to_thread(_journal, target.chrome))['queue'], key=lambda entry: entry['seq'])
            _require(current == entries, 'The same journal entries did not stay pending across the update interruption.')
            _require_no_primary_write(target.proxy, cut.index)
            _require(not await asyncio.to_thread(observer.ledger, keys=keys), 'Pending work applied before replay was allowed.')
            return current

        persisted = {'module_state': await asyncio.to_thread(observer.module_state),
                     'schema': await asyncio.to_thread(observer.readiness)}
        try:
            persisted['pending'] = await require_pending()
            persisted['registry_hash'] = await batch['inspect_interrupted_registry']()
            _require(persisted['registry_hash'], 'The interrupted registry hash was not observed.')
            await require_pending()
        finally:
            _s2_record(target, 'interrupted-state.json', persisted)
        async with _fixture_process(fixtures, command, target.directory / 'recovery-update', timeout=180) as (update, record):
            status = await asyncio.wait_for(update.wait(), record['timeout_seconds'])
            _require(status == 0, f'The recovery upgrade failed (exit {status}); see recovery-update.command.json.')
        await target.start_server()
        await require_pending()
        target.proxy.restore()
        restored = await target.proxy.wait_for('restored', after=cut.index)
        _require(restored.timestamp - cut.timestamp <= planned_outage, 'The server update exceeded the planned outage.')
        window = _RecoveryWindow(restored.timestamp, replay_seconds)
        rows = await _wait_commit(target, entries, timeout=window.remaining())
        _check_order(entries, rows)
        final_journal, client = await _settled_client(batch['ui'], entries, _FORM, window)
        _s2_record(target, 'upgrade-settlement.json', {'client': client, 'journal': final_journal,
                                                      'seconds_since_restore': monotonic() - window.start})
        facts = await batch['verify'](rows, persisted['registry_hash'])
        return {'observed_upgrade_work': work, 'persisted_after_kill': persisted, 'replayed': len(rows),
                'observations': _proof(facts, ('new_hash_ready', 'once_only_business_effects'))}


async def _g5_stale(target):
    variant = VARIANTS[0]
    ui = _Ui(target, MOBILE)
    observer, chrome, proxy = target.observer, target.chrome, target.proxy
    await asyncio.to_thread(ui.login, _role(ui.records, variant))
    await asyncio.to_thread(_prepare, ui, variant)
    await asyncio.to_thread(_ready_for_primary, ui)
    async with _hold_sender(ui):
        await asyncio.to_thread(_ordinary_action, ui, variant, offline=False)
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
    await asyncio.to_thread(ui.edit, f'{_FORM} [name=expected_revenue] input', '50001', hit_test=True)
    await asyncio.to_thread(ui.wait, f'{_model_root(False)}?.data.expected_revenue === 50001')
    await asyncio.to_thread(ui.choose, _SAVE)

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
    await _fixture_shell(target, 'vacuum', script)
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
