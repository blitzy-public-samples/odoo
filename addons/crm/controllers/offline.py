# Part of Odoo. See LICENSE file for full copyright and licensing details.

import hashlib
import hmac as stdlib_hmac
import json
import logging
import re
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from time import monotonic
from uuid import uuid4

from psycopg2 import IntegrityError
from werkzeug.exceptions import Forbidden, NotFound

from odoo import http
from odoo.exceptions import (
    AccessDenied,
    AccessError,
    ConcurrencyError,
    LockError,
    MissingError,
    RedirectWarning,
    UserError,
    ValidationError,
)
from odoo.fields import Command
from odoo.http import request
from odoo.tools import SQL, file_open, hmac
from odoo.tools.sql import table_exists

from odoo.addons.mail.controllers.thread import ThreadController
from odoo.addons.web.controllers.dataset import DataSet
from odoo.addons.web.models.models import PENDING_ATTACHMENTS_KEY

_PROTOCOL_VERSION = 1
_MAX_ID = 2**31 - 1
_UUID4 = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
_TRACE_ID = re.compile(r'(?!0{32})[0-9a-f]{32}')
_SPAN_ID = re.compile(r'(?!0{16})[0-9a-f]{16}')
_LEAD_FIELDS = frozenset({'stage_id', 'user_id', 'tag_ids', 'email_from', 'phone', 'priority', 'name', 'expected_revenue'})
_SNAPSHOT_FIELDS = {'email_from': 'email', 'phone': 'phone'}

_INVALID = 'invalid'
_UNSUPPORTED = 'unsupported'
_STALE = 'stale'
_MISMATCH = 'mismatch'
_STATE = 'state'
_NOT_READY = 'not_ready'
_CHANGED = 'changed'
_OWNER_MISMATCH = 'owner'
_KEY_ALREADY_RECORDED = 'Offline operation already recorded'
_KEY_NOT_VISIBLE = 'Offline operation not visible in this transaction'

_logger = logging.getLogger(__name__)


class _GuardSpan:

    def __init__(self, route_kind, database, user_id):
        self.started = monotonic()
        self.fields = {
            'span_start': datetime.now(UTC).isoformat(),
            'span_id': uuid4().hex[16:],
            'route_kind': route_kind,
            'database': database,
            'user_id': user_id,
            'trace_id': '',
            'parent_span_id': '',
            'operation_key': '',
            'journal': '',
            'sequence': 0,
            'model': '',
            'method': '',
        }
        self.emitted = False

    def set_envelope(self, envelope):
        self.fields.update(trace_id=envelope['trace']['trace_id'], parent_span_id=envelope['trace']['span_id'],
                           operation_key=envelope['op'], journal=envelope['journal'], sequence=envelope['seq'])

    def set_path(self, model, method):
        self.fields.update(model=model, method=method)

    def emit(self, event):
        if self.emitted:
            return
        self.emitted = True
        _logger.info('CRM offline attempt', extra=dict(
            self.fields, event=event, span_end=datetime.now(UTC).isoformat(), duration_ms=(monotonic() - self.started) * 1000,
        ))


_METRIC_HELP = {
    'crm_offline_guard_ready': 'Whether both offline ledger tables are available.',
    'crm_offline_unconfirmed_operations': 'Operations not yet confirmed by the client.',
    'crm_offline_oldest_unconfirmed_seconds': 'Age in seconds of the oldest unconfirmed operation.',
    'crm_offline_applied_24h': 'Operations applied or recorded as no-ops in the last 24 hours.',
    'crm_offline_applied_on_resend_24h': 'Operations first applied on resend in the last 24 hours.',
    'crm_offline_rejected_24h': 'Operations rejected in the last 24 hours.',
    'crm_offline_operations_with_duplicates_24h': 'Operations that received at least one duplicate in the last 24 hours.',
    'crm_offline_reported_delay_seconds': 'Delay on resend in seconds, measured against the client-reported time.',
}


def _prometheus_text(samples):
    lines = []
    seen = set()
    for name, labels, value in samples:
        if name not in seen:
            metric_type = 'summary' if name == 'crm_offline_reported_delay_seconds' else 'gauge'
            lines.extend((f'# HELP {name} {_METRIC_HELP[name]}\n', f'# TYPE {name} {metric_type}\n'))
            seen.add(name)
        tags = []
        for key, label in sorted(labels.items()):
            escaped = str(label).replace('\\', '\\\\').replace('\n', '\\n').replace('"', '\\"')
            tags.append(f'{key}="{escaped}"')
        suffix = '{' + ','.join(tags) + '}' if tags else ''
        lines.append(f'{name}{suffix} {value}\n')
    return ''.join(lines)


def _effective_env(env, kind, kwargs):
    context = dict(kwargs.get('context') or {})
    if kind == 'message_post':
        return env(context=dict(env.context, **context))
    for key in ('website_id', 'host_id'):
        if key not in context and (value := env.context.get(key)):
            context[key] = value
    return env['base'].with_context(context).env


def _policy_refusal(operation):
    if operation.intake == 'offline' and operation.method in ('web_save', 'web_save_multi'):
        values = [operation.args[1]] if operation.method == 'web_save' else operation.args[1]
        onchange = set(_onchange_fields(operation.env))
        if any(onchange.intersection(vals) for vals in values):
            return 'onchange'
    if next(_unsafe_paths(operation.env, [operation.path]), None):
        return 'unsafe'
    return None


def _fingerprint(path, args, kwargs):
    if path[0] == 'lost':
        args = [sorted(args[0]), *args[1:]]
    effect_kwargs = {k: v for k, v in kwargs.items() if k not in ('specification', 'next_id')} if path[2] in (
        'web_save', 'web_save_multi',
    ) else kwargs
    return hashlib.sha256(_canonical([*path, args, effect_kwargs]).encode()).hexdigest()


class _ActivityAlreadyDone(Exception):
    __slots__ = ()


_BUSINESS_ERRORS = (UserError, RedirectWarning, NotFound)
_RECORDED_ERRORS = {cls.__name__: cls for cls in (AccessDenied, AccessError, LockError, MissingError, UserError, ValidationError, NotFound)}
_REFUSAL_CODES = frozenset({'invalid', 'unsupported', 'onchange', 'unsafe', 'stale', 'mismatch', 'state'})


def _rejection_code(exc):
    if isinstance(exc, OfflineOperationRefused):
        return exc.args[0]
    if isinstance(exc, _ActivityAlreadyDone):
        return 'AlreadyDone'
    return type(exc).__name__ if type(exc).__name__ in _RECORDED_ERRORS else 'UserError'


def _repeat_refusal(code):
    if code == 'AlreadyDone':
        return False
    if code in _REFUSAL_CODES:
        raise OfflineOperationRefused(code)
    error_type = _RECORDED_ERRORS.get(code, UserError)
    message = ''
    raise error_type(message)


class _Operation:

    def __init__(self, env, path, args, kwargs, envelope, apply):
        self.env = env
        self.cr = env.cr
        self.path = path
        self.kind, self.model, self.method = path
        self.args = args
        self.kwargs = kwargs
        self.key = envelope['op']
        self.journal = envelope['journal']
        self.sequence = envelope['seq']
        self.settled = envelope['settled']
        self.when = datetime(1970, 1, 1) + timedelta(milliseconds=envelope['time'])
        self.resend = envelope['resend']
        self.intake = envelope['intake']
        self.expect = envelope.get('expect', {})
        self.fingerprint = _fingerprint(path, args, kwargs)
        self.apply = apply

    def lock_fence(self):
        self.cr.execute(SQL('SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))', f'crm.offline:{self.key}'))
        self.cr.execute(SQL('''
            INSERT INTO crm_offline_journal (journal, user_id, settled_through, create_uid, create_date, write_uid, write_date)
            VALUES (%s, %s, 0, %s, timezone('UTC', now()), %s, timezone('UTC', now()))
            ON CONFLICT (journal) DO NOTHING
        ''', self.journal, self.env.uid, self.env.uid, self.env.uid))
        self.cr.execute(SQL('SELECT user_id, settled_through FROM crm_offline_journal WHERE journal = %s FOR UPDATE', self.journal))
        uid, watermark = self.cr.fetchone()
        if uid != self.env.uid:
            raise OfflineOperationRefused(_MISMATCH)
        return watermark

    def advance_fence(self, watermark):
        if self.settled <= watermark:
            return
        self.cr.execute(SQL('''
            UPDATE crm_offline_journal SET settled_through = %s, write_uid = %s, write_date = timezone('UTC', now())
             WHERE journal = %s AND user_id = %s
        ''', self.settled, self.env.uid, self.journal, self.env.uid))
        self.cr.execute(SQL('''
            UPDATE crm_offline_operation SET confirmed_date = timezone('UTC', now())
             WHERE user_id = %s AND journal = %s AND sequence <= %s AND confirmed_date IS NULL
        ''', self.env.uid, self.journal, self.settled))

    def existing(self):
        self.cr.execute(SQL('''
            SELECT id, user_id, journal, sequence, fingerprint, outcome, rejection_code, res_ids
              FROM crm_offline_operation WHERE key = %s
        ''', self.key))
        return self.cr.dictfetchone()

    def insert(self, cursor, outcome, code=None):
        uid = self.env.uid
        cursor.execute(SQL('''
            INSERT INTO crm_offline_operation (
                key, user_id, journal, sequence, fingerprint, route_kind, model_name, method, outcome, rejection_code,
                applied_on_resend, client_time, duplicate_count, create_uid, create_date, write_uid, write_date
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 0, %s, timezone('UTC', now()), %s, timezone('UTC', now()))
            ON CONFLICT (key) DO NOTHING RETURNING id
        ''', self.key, uid, self.journal, self.sequence, self.fingerprint, *self.path, outcome, code,
            self.resend if outcome != 'rejected' else False, self.when, uid, uid))
        row = cursor.fetchone()
        return row[0] if row else None

    def reject(self, exc):
        code = _rejection_code(exc)
        # Keep the request's key lock through the refusal commit so a second copy cannot apply.
        with self.env.registry.cursor() as cursor:
            if not self.insert(cursor, 'rejected', code):
                raise ConcurrencyError(_KEY_ALREADY_RECORDED)
        return code

    def replay(self, row, span):
        if (row['user_id'], row['journal'], row['sequence'], row['fingerprint']) != (
            self.env.uid, self.journal, self.sequence, self.fingerprint,
        ):
            raise OfflineOperationRefused(_MISMATCH)
        if row['outcome'] == 'rejected':
            code = row['rejection_code']
            if code in ('onchange', 'unsafe'):
                span.emit(f'refused:{code}')
            elif code != 'AlreadyDone':
                span.emit(f'rejected:{OfflineOperationRefused.__name__ if code in _REFUSAL_CODES else code}')
            return _repeat_refusal(code)
        ids = _readable_ids(self.env, row['res_ids'] or {})
        self.cr.execute(SQL('''
            UPDATE crm_offline_operation SET duplicate_count = duplicate_count + 1,
                last_duplicate_date = timezone('UTC', now()), write_date = timezone('UTC', now()), write_uid = %s
             WHERE id = %s
        ''', self.env.uid, row['id']))
        return {'offline_applied': {'key': self.key, 'res_ids': ids, 'withheld': ids != (row['res_ids'] or {})}}

    def save_result(self, row_id, event, ids):
        self.cr.execute(SQL('UPDATE crm_offline_operation SET outcome = %s, res_ids = %s::jsonb WHERE id = %s',
                            event, _canonical(ids), row_id))

    def run(self, span):
        refusal = _policy_refusal(self)
        watermark = self.lock_fence()
        existing = self.existing()
        if existing is None and self.sequence <= watermark:
            raise OfflineOperationRefused(_STALE)
        row_id = None
        try:
            with self.cr.savepoint():
                row_id = None if existing else self.insert(self.cr, 'applied')
                if row_id is None:
                    row = existing or self.existing()
                    if row is None:
                        raise ConcurrencyError(_KEY_NOT_VISIBLE)
                    result = self.replay(row, span)
                    event = 'duplicate' if row['outcome'] != 'rejected' else 'rejected:AlreadyDone'
                else:
                    if refusal:
                        raise OfflineOperationRefused(refusal)
                    result, event, ids = self.execute()
                    self.cr.flush()
                    self.save_result(row_id, event, ids)
        except _ActivityAlreadyDone as exc:
            span.emit(f'rejected:{self.reject(exc)}')
            result = False
        except IntegrityError as exc:
            if not row_id or exc.diag.table_name in ('crm_offline_operation', 'crm_offline_journal'):
                raise
            validation = _constraint_error(self.env, exc)
            span.emit(f'rejected:{self.reject(validation)}')
            raise validation from exc
        except _BUSINESS_ERRORS as exc:
            if not row_id:
                raise
            code = self.reject(exc)
            event = f'refused:{code}' if refusal else f'rejected:{type(exc).__name__}'
            span.emit(event)
            raise
        else:
            self.cr.postcommit.add(lambda: span.emit(event))
        self.advance_fence(watermark)
        return result

    def execute(self):
        _ = self.env.companies
        args, kwargs = deepcopy(self.args), deepcopy(self.kwargs)
        if self.kind == 'message_post':
            lead = _require_records(self.env[self.model].browse(args[0]))
            lead.check_access(lead._mail_post_access)
            result = self.apply(self.model, self.method, args, kwargs)
            return result, 'applied', {'mail.message': [result['message_id']]}
        if self.method == 'action_feedback':
            result = _apply_feedback(self, args, kwargs)
            return result, 'applied', {'mail.message': [result]}
        leads = _require_records(self.env['crm.lead'].browse(args[0]))
        ids = {'crm.lead': leads.ids}
        if _state_noop(leads, self.method):
            return (False if self.kind == 'call_button' else None), 'noop', ids
        if self.method == 'web_save' and len(leads) == 1 and self.expect:
            args[1] = _drop_augmented(leads, args[1], self.expect)
        if self.method == 'web_save' and not leads:
            result, ids['crm.lead'] = _apply_create(self, args, kwargs)
        else:
            result = self.apply(self.model, self.method, args, kwargs)
        return result, 'applied', ids


def _guard(kind, model, method, args, kwargs, envelope, apply):
    env = request.env(su=False)
    span = _GuardSpan(kind, request.db, env.uid)
    env.cr.postrollback.add(lambda: span.emit('rolled_back'))
    try:
        _validate_envelope(envelope)
        span.set_envelope(envelope)
        _check_session_and_registry(env, envelope)
        path = (kind, model, method)
        _validate_intent(path, args, kwargs, envelope)
        span.set_path(model, method)
        env = _effective_env(env, kind, kwargs)
        try:
            operation = _Operation(env, path, args, kwargs, envelope, apply)
        except (ValueError, RecursionError) as exc:
            raise OfflineOperationRefused(_INVALID) from exc
        return operation.run(span)
    except (OfflineOperationRefused, OfflineOwnerMismatch, OfflineGuardUnavailable) as exc:
        span.emit(f'refused:{exc.args[0]}')
        raise


def _check_session_and_registry(env, envelope):
    _require_internal(env)
    if envelope['owner'] != _owner(env):
        raise OfflineOwnerMismatch(_OWNER_MISMATCH)
    if not _schema_ready(env):
        raise OfflineGuardUnavailable(_NOT_READY)
    if envelope['v'] != _PROTOCOL_VERSION or envelope['ready'] != _registry_hash(env):
        raise OfflineGuardUnavailable(_CHANGED)


def _constraint_error(env, exc):
    model = next((env[cls._name] for cls in env.registry.values() if cls._table == exc.diag.table_name), env['base'])
    return ValidationError(env._('The operation cannot be completed: %s', model._sql_error_to_message(exc)))


def _readable_ids(env, targets):
    try:
        env.companies  # Let native company validation reject a revoked selection.
    except AccessError:
        return {model: [] for model in targets}
    result = {}
    for model, ids in targets.items():
        records = env[model].with_context(active_test=False)
        try:
            visible = set(records.search([('id', 'in', ids)]).ids)
        except (AccessError, MissingError):
            visible = set()
        result[model] = [record_id for record_id in ids if record_id in visible]
    return result


def _require_records(records):
    if records.exists() != records:
        raise MissingError(records.env._('This record no longer exists.'))
    return records


def _lock(records):
    records.env.cr.execute(SQL('SELECT id FROM %s WHERE id IN %s ORDER BY id FOR UPDATE',
                               SQL.identifier(records._table), tuple(records.ids)))
    if len(records.env.cr.fetchall()) != len(records):
        raise MissingError(records.env._('This record no longer exists.'))


def _state_noop(lead, method):
    state_methods = ('action_archive', 'action_unarchive', 'action_set_won_rainbowman', 'action_restore')
    if method not in state_methods:
        return False
    _lock(lead)
    lead.check_access('write')
    if method == 'action_archive':
        return not lead.active
    if method == 'action_unarchive':
        return lead.active
    if method == 'action_restore':
        return lead.won_status != 'lost'
    if lead.won_status == 'won':
        return True
    if lead.type == 'lead':
        raise OfflineOperationRefused(_STATE)
    return False


def _apply_create(operation, args, kwargs):
    if not kwargs.get('next_id'):
        result = operation.apply('crm.lead', 'web_save', args, kwargs)
        return result, [result[0]['id']]
    next_id = kwargs.pop('next_id')
    specification = kwargs.get('specification', {})
    [created] = operation.apply('crm.lead', 'web_save', args, dict(kwargs, specification={}))
    context = dict(operation.env.context)
    if context.get(PENDING_ATTACHMENTS_KEY):
        del context[PENDING_ATTACHMENTS_KEY]
    next_lead = operation.env['crm.lead'].with_context(context).browse(next_id)
    return next_lead.web_read(specification), [created['id']]


def _drop_augmented(lead, values, expect):
    forced = values.keys() & expect.keys() & _SNAPSHOT_FIELDS.keys()
    if not forced:
        return values
    _lock(lead)
    try:
        partner = lead.partner_id
        if not partner or partner.id != expect.get('partner_id'):
            return {k: v for k, v in values.items() if k not in forced}
        _lock(partner)
    except (AccessError, MissingError):
        return {k: v for k, v in values.items() if k not in forced}
    return {k: v for k, v in values.items() if k not in forced or _snapshot_matches(lead, partner, k, expect)}


def _snapshot_matches(lead, partner, field, expect):
    partner_field = _SNAPSHOT_FIELDS[field]
    try:
        return (lead[field] or '') == expect[field] and (partner[partner_field] or '') == expect.get(f'partner_{partner_field}')
    except (AccessError, MissingError):
        return False


def _apply_feedback(operation, args, kwargs):
    env, cr = operation.env, operation.cr
    activity = _require_records(env['mail.activity'].browse(args[0]))
    _lock(activity)
    if activity.res_model != 'crm.lead':
        raise OfflineOperationRefused(_UNSUPPORTED)
    activity.check_access('write')
    if activity.date_done:
        raise _ActivityAlreadyDone()
    if attachments := kwargs.get('attachment_ids'):
        env['ir.attachment'].browse(attachments).check_access('read')
    # The request still commits after False, so rolled-back activity callbacks must not run.
    parent_callbacks = cr.postcommit
    cr.postcommit = type(parent_callbacks)()
    try:
        if not (result := operation.apply('mail.activity', 'action_feedback', args, kwargs)):
            raise _ActivityAlreadyDone()
        cr.flush()
        activity_callbacks = cr.postcommit
    finally:
        cr.postcommit = parent_callbacks
    if activity_callbacks:
        def run_activity_callbacks():
            cr.postcommit = activity_callbacks
            try:
                activity_callbacks.run()
            finally:
                cr.postcommit = parent_callbacks
        parent_callbacks.add(run_activity_callbacks)
    return result


def _integer(value, low, high):
    return type(value) is int and low <= value <= high


def _id(value):
    return _integer(value, 1, _MAX_ID)


def _ids(value):
    return isinstance(value, list) and all(map(_id, value)) and len(set(value)) == len(value)


def _text(value, limit=None):
    return isinstance(value, str) and (limit is None or len(value) <= limit)


def _matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _expect(value):
    return isinstance(value, dict) and all(
        (val is False or _id(val)) if field == 'partner_id' else
        field in {'email_from', 'phone', 'partner_email', 'partner_phone'} and _text(val, 254)
        for field, val in value.items()
    )


def _trace(value):
    return (isinstance(value, dict) and value.keys() == {'trace_id', 'span_id'}
            and _matches(_TRACE_ID, value['trace_id']) and _matches(_SPAN_ID, value['span_id']))


_ENVELOPE = {
    'v': lambda value: type(value) is int,
    'op': lambda value: _matches(_UUID4, value),
    'owner': lambda value: _text(value, 128),
    'journal': lambda value: _matches(_UUID4, value),
    'seq': _id,
    'settled': lambda value: _integer(value, 0, _MAX_ID - 1),
    'time': lambda value: _integer(value, 0, 253402300799999),
    'resend': lambda value: type(value) is bool,
    'intake': lambda value: value in ('online', 'offline'),
    'ready': lambda value: _text(value, 128),
    'trace': _trace,
    'expect': _expect,
}
_REQUIRED_ENVELOPE = _ENVELOPE.keys() - {'expect'}


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _validate_envelope(value):
    if (not isinstance(value, dict) or not _REQUIRED_ENVELOPE <= value.keys() <= _ENVELOPE.keys()
            or not all(_ENVELOPE[key](val) for key, val in value.items()) or value['settled'] >= value['seq']):
        raise OfflineOperationRefused(_INVALID)
    try:
        if len(json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode()) <= 4096:
            return
    except UnicodeEncodeError as exc:
        raise OfflineOperationRefused(_INVALID) from exc
    raise OfflineOperationRefused(_INVALID)


def _tag_delta(command):
    return (isinstance(command, list) and 2 <= len(command) <= 3 and type(command[0]) is int
            and command[0] in (Command.LINK, Command.UNLINK) and _id(command[1])
            and (len(command) == 2 or command[2] is False or _integer(command[2], 0, 0)))


def _lead_values(values, *, move=False):
    if not isinstance(values, dict) or (values.keys() != {'stage_id'} if move else not values.keys() <= _LEAD_FIELDS):
        return False
    return 'tag_ids' not in values or (isinstance(values['tag_ids'], list) and all(map(_tag_delta, values['tag_ids'])))


def _save_shape(args, kwargs):
    return (len(args) == 2 and _ids(args[0]) and _lead_values(args[1], move=len(args[0]) > 1)
            and kwargs.keys() <= {'context', 'next_id', 'specification'}
            and isinstance(kwargs.get('specification'), dict)
            and (kwargs.get('next_id') is None or kwargs['next_id'] is False
                 or (len(args[0]) <= 1 and _id(kwargs['next_id']))))


def _multi_shape(args, kwargs):
    return (len(args) == 2 and _ids(args[0]) and bool(args[0]) and isinstance(args[1], list)
            and len(args[0]) == len(args[1]) and all(_lead_values(vals, move=True) for vals in args[1])
            and kwargs.keys() <= {'context', 'specification'} and isinstance(kwargs.get('specification'), dict))


def _single_target(args, kwargs):
    return len(args) == 1 and _ids(args[0]) and len(args[0]) == 1 and kwargs.keys() <= {'context'}


def _lost_shape(args, kwargs):
    ids, reason, feedback = args
    return _ids(ids) and bool(ids) and (reason is False or _id(reason)) and (feedback is False or _text(feedback))


def _note_shape(args, kwargs):
    thread_id, post = args
    return (_id(thread_id) and isinstance(post, dict) and post.get('subtype_xmlid') == 'mail.mt_note'
            and post.get('message_type', 'comment') == 'comment' and _text(post.get('body', '')))


def _activity_shape(args, kwargs):
    attachments = kwargs.get('attachment_ids')
    feedback = kwargs.get('feedback', False)
    return (kwargs.keys() <= {'context', 'feedback', 'attachment_ids'} and _single_target(args, {})
            and (attachments is None or _ids(attachments)) and (feedback is False or _text(feedback)))


_PATHS = {
    ('call_kw', 'crm.lead', 'web_save'): (_save_shape, {'crm.lead': ('web_save', 'create', 'write')}),
    ('call_kw', 'crm.lead', 'web_save_multi'): (_multi_shape, {'crm.lead': ('web_save_multi', 'write')}),
    ('call_kw', 'crm.lead', 'web_unlink'): (_single_target, {'crm.lead': ('web_unlink', 'unlink')}),
    ('call_kw', 'crm.lead', 'action_archive'): (_single_target, {'crm.lead': ('action_archive', 'write')}),
    ('call_kw', 'crm.lead', 'action_unarchive'): (_single_target, {'crm.lead': ('action_unarchive', 'write')}),
    ('call_button', 'crm.lead', 'action_set_won_rainbowman'): (
        _single_target, {'crm.lead': ('action_set_won_rainbowman', 'action_set_won', 'action_unarchive', 'write')},
    ),
    ('call_button', 'crm.lead', 'action_restore'): (
        _single_target, {'crm.lead': ('action_restore', 'action_unarchive', 'write')},
    ),
    ('lost', 'crm.lead', 'action_set_lost'): (
        _lost_shape, {'crm.lead': ('action_set_lost', 'action_archive', '_track_set_log_message', 'write'),
                      'crm.lead.lost': ('web_save', 'create', 'action_lost_reason_apply')},
    ),
    ('message_post', 'crm.lead', 'message_post'): (
        _note_shape, {'crm.lead': ('message_post',), 'mail.message': ('create',)},
    ),
    ('call_kw', 'mail.activity', 'action_feedback'): (
        _activity_shape, {'mail.activity': ('action_feedback', '_action_done', 'action_archive', 'write', 'unlink'),
                          'crm.lead': ('message_post_with_source', 'message_post'), 'mail.message': ('create',)},
    ),
}


def _validate_intent(path, args, kwargs, envelope):
    if not all(isinstance(part, str) for part in path) or path not in _PATHS or not isinstance(args, list) or not isinstance(kwargs, dict):
        raise OfflineOperationRefused(_UNSUPPORTED)
    if kwargs.get('context') is not None and not isinstance(kwargs['context'], dict):
        raise OfflineOperationRefused(_INVALID)
    if not _ids((kwargs.get('context') or {}).get('allowed_company_ids', [])):
        raise OfflineOperationRefused(_INVALID)
    if not _PATHS[path][0](args, kwargs):
        raise OfflineOperationRefused(_UNSUPPORTED)
    post = args[1] if path[0] == 'message_post' else kwargs
    if envelope['intake'] == 'offline' and any(post.get(key) for key in ('attachment_ids', 'attachment_tokens')):
        raise OfflineOperationRefused(_UNSUPPORTED)


_TRACED_MODULES = frozenset({
    'crm_livechat', 'crm_mail_plugin', 'crm_sale_project', 'crm_sms', 'event_crm', 'iap_crm', 'mass_mailing_crm',
    'partnership', 'sale_crm', 'survey_crm', 'test_crm_full', 'test_discuss_full', 'website_crm',
    'website_crm_partner_assign', 'website_crm_sms', 'test_main_flows', 'crm_iap_enrich', 'crm_iap_mine',
    'event_crm_sale', 'gamification_sale_crm', 'mass_mailing_crm_sms', 'test_event_full', 'test_website_modules',
    'website_crm_iap_reveal', 'website_crm_livechat', 'website_customer', 'website_event_crm', 'website_partnership',
})
_SAFE_ACTIONS = frozenset({'object_write', 'object_create', 'object_copy', 'next_activity', 'mail_post',
                           'log_note', 'followers', 'remove_followers', 'webhook'})
_AUTOMATION_MODELS = ('crm.lead', 'mail.activity', 'mail.message')


def _allowed_modules(env):
    env.cr.execute(SQL('''
        WITH RECURSIVE dependencies(name) AS (
            VALUES ('crm'::varchar)
            UNION
            SELECT d.name FROM dependencies p
              JOIN ir_module_module m ON m.name = p.name
              JOIN ir_module_module_dependency d ON d.module_id = m.id
        ) SELECT name FROM dependencies
    '''))
    return _TRACED_MODULES.union(name for name, in env.cr.fetchall())


def _untrusted_method(cls, name, allowed):
    for base in cls.__mro__:
        if name not in base.__dict__:
            continue
        method = base.__dict__[name]
        if getattr(method, '__module__', '') == 'odoo.addons.base_automation.models.base_automation' and hasattr(method, 'origin'):
            method = method.origin
        source = getattr(method, '__module__', '')
        # The SMS wrapper only changes messages of type 'sms', never notes or activity feedback.
        if name == 'message_post' and source == base.__module__ == 'odoo.addons.sms.models.mail_thread':
            continue
        origin = source.split('.')
        if len(origin) > 2 and origin[:2] == ['odoo', 'addons'] and origin[2] not in allowed:
            return True
        if (module := base.__dict__.get('_module')) and module not in allowed and not getattr(base, '_is_registry_class', False):
            return True
    return False


def _unsafe_action(action):
    return any(map(_unsafe_action, action.child_ids)) if action.state == 'multi' else action.state not in _SAFE_ACTIONS


def _unsafe_paths(env, paths):
    allowed = _allowed_modules(env)
    unsafe_models = set()
    if 'base.automation' in env:
        rules = env['base.automation'].sudo().with_context({}).search([('model_name', 'in', _AUTOMATION_MODELS), ('active', '=', True)])
        unsafe_models = {rule.model_name for rule in rules if any(map(_unsafe_action, rule.action_server_ids))}
    for path in paths:
        hooks = _PATHS[path][1]
        if unsafe_models.intersection(hooks) or any(
            _untrusted_method(type(env[model]), method, allowed)
            for model, methods in hooks.items() for method in methods
        ):
            yield path


def _schema_ready(env):
    registry = env.registry
    if not hasattr(registry, '_crm_offline_schema_ready'):
        registry._crm_offline_schema_ready = all(table_exists(env.cr, table) for table in ('crm_offline_operation', 'crm_offline_journal'))
    return registry._crm_offline_schema_ready


def _registry_hash(env):
    return hmac(env(su=True), 'webclient-cache', env.registry.registry_sequence)


def _onchange_fields(env):
    return sorted(field for field in _LEAD_FIELDS if env['crm.lead']._onchange_methods.get(field))


def _owner(env):
    return f'{request.db}:{env.uid}'


def _require_internal(env):
    if not env.user._is_internal():
        raise OfflineOwnerMismatch(_OWNER_MISMATCH)


def _readiness(env):
    _require_internal(env)
    [(count, latest)] = env['ir.access'].sudo().with_context(active_test=False)._read_group([], aggregates=['__count', 'write_date:max'])
    signature = (sorted(env.user._get_group_ids()), sorted(env.user.company_ids.ids), count, latest and latest.isoformat())
    secret = env['ir.config_parameter'].sudo().get_str('database.secret')
    return {
        'ready': _schema_ready(env),
        'registry_hash': _registry_hash(env),
        'v': _PROTOCOL_VERSION,
        'onchange_fields': _onchange_fields(env),
        'lost_action_id': env.ref('crm.crm_lead_lost_action').id,
        'unsafe_paths': sorted(f'{model}.{method}' for _, model, method in _unsafe_paths(env, _PATHS)),
        'access_signature': hmac(env(su=True), 'crm.offline.access', signature, secret=secret),
        'wrap_key': stdlib_hmac.digest(secret.encode(), f'crm.offline.queue:{_owner(env)}'.encode(), 'sha256').hex(),
    }


class OfflineOperationRefused(AccessError):
    conceal_debug_traceback = True


class OfflineOwnerMismatch(AccessError):
    conceal_debug_traceback = True


class OfflineGuardUnavailable(UserError):
    conceal_debug_traceback = True


class CrmOfflineDataSet(DataSet):

    @http.route('/crm/offline/call_kw/<path:path>', type='jsonrpc', auth='user', readonly=False)
    def offline_call_kw(self, model, method, args, kwargs, offline=None, path=None):
        return _guard('call_kw', model, method, args, kwargs, offline, self.call_kw)

    @http.route('/crm/offline/call_button/<path:path>', type='jsonrpc', auth='user', readonly=False)
    def offline_call_button(self, model, method, args, kwargs, offline=None, path=None):
        return _guard('call_button', model, method, args, kwargs, offline, self.call_button)

    @http.route('/crm/offline/lost', type='jsonrpc', auth='user', readonly=False)
    def offline_lost(self, lead_ids, lost_reason_id=False, lost_feedback=False, context=None, offline=None):
        return _guard('lost', 'crm.lead', 'action_set_lost', [lead_ids, lost_reason_id, lost_feedback],
                      {'context': context}, offline, self._apply_offline_lost)

    def _apply_offline_lost(self, model, method, args, kwargs):
        lead_ids, reason, feedback = args
        context = dict(kwargs['context'] or {}, active_model='crm.lead', active_ids=lead_ids, default_lead_ids=lead_ids)
        values = {'lost_reason_id': reason, 'lost_feedback': feedback}
        [wizard] = self.call_kw('crm.lead.lost', 'web_save', [[], values], {'context': context, 'specification': {}})
        return self.call_button('crm.lead.lost', 'action_lost_reason_apply', [[wizard['id']]], {'context': context})

    @http.route('/crm/offline/ready', type='jsonrpc', auth='user', readonly=False)
    def offline_ready(self):
        return _readiness(request.env(su=False))


class CrmOfflineThreadController(ThreadController):

    @http.route('/crm/offline/message_post', type='jsonrpc', auth='user', methods=['POST'], readonly=False)
    def offline_message_post(self, thread_model, thread_id, post_data, offline=None, context=None, **kwargs):
        return _guard('message_post', thread_model, 'message_post', [thread_id, post_data],
                      dict(kwargs, context=context), offline, self._apply_offline_note)

    def _apply_offline_note(self, model, method, args, kwargs):
        env = request.env
        try:
            return self.mail_message_post(model, *args, **kwargs)
        finally:
            request.env = env


class CrmOfflineController(http.Controller):

    @http.route('/crm/offline/metrics', type='http', auth='bearer', bearer_scope='rpc', methods=['GET'], readonly=False)
    def offline_metrics(self):
        env = request.env(su=False)
        if not env.user.has_group('base.group_system'):
            raise Forbidden()
        ready = _schema_ready(env)
        samples = [('crm_offline_guard_ready', {}, int(ready))]
        if ready:
            samples.extend(env['crm.offline.operation']._get_offline_metric_samples())
        return request.make_response(_prometheus_text(samples), [('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')])

    @http.route('/crm/offline/service-worker.js', type='http', auth='public', methods=['GET'], readonly=True)
    def offline_service_worker(self):
        with file_open('web/static/src/service_worker.js', 'rb') as worker:
            return request.make_response(worker.read(), [
                ('Content-Type', 'text/javascript'),
                ('Service-Worker-Allowed', '/scoped_app/crm'),
            ])
