# Part of Odoo. See LICENSE file for full copyright and licensing details.

import hashlib
import hmac as stdlib_hmac
import json
import logging
import re
from contextlib import suppress
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from functools import partial
from sys import float_info
from time import monotonic
from urllib.parse import unquote
from uuid import uuid4

from psycopg2 import Error as DatabaseError
from psycopg2 import IntegrityError
from werkzeug.exceptions import (
    Forbidden,
    HTTPException,
    InternalServerError,
    MethodNotAllowed,
    NotFound,
    abort,
)
from werkzeug.routing import RequestRedirect

from odoo import http, models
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
from odoo.http.session import SessionExpiredException
from odoo.modules.db import DB_NAME_RE
from odoo.modules.module import get_manifest
from odoo.sql_db import PG_CONCURRENCY_EXCEPTIONS_TO_RETRY
from odoo.tools import SQL, file_open, hmac
from odoo.tools.sql import table_exists

from odoo.addons.mail.controllers.thread import ThreadController
from odoo.addons.mail.controllers.webclient import WebclientController
from odoo.addons.mail.models.mail_message import _image_dataurl
from odoo.addons.mail.tools.discuss import Store
from odoo.addons.utm.models.utm_mixin import UtmMixin
from odoo.addons.web.controllers.dataset import DataSet
from odoo.addons.web.models.models import PENDING_ATTACHMENTS_KEY, UnlinkBlockedError

_CRM_WORKER_SCOPE = '/scoped_app/crm'
_PROTOCOL_VERSION = 1
_MAX_ID = 2**31 - 1
_UUID4 = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
_TRACE_ID = re.compile(r'(?!0{32})[0-9a-f]{32}')
_SPAN_ID = re.compile(r'(?!0{16})[0-9a-f]{16}')
_INVALID_WIRE_TEXT = re.compile(r'[\x00\ud800-\udfff]')
_SNAPSHOT_FIELDS = {'email_from': 'email', 'phone': 'phone'}

_INVALID = 'invalid'
_UNSUPPORTED = 'unsupported'
_ONCHANGE = 'onchange'
_UNSAFE = 'unsafe'
_STALE = 'stale'
_MISMATCH = 'mismatch'
_STATE = 'state'
_NOT_READY = 'not_ready'
_CHANGED = 'changed'
_REJECTION_IN_PROGRESS = 'Offline operation rejection is being recorded'
_DISPOSITION_NOT_VISIBLE = 'Offline operation disposition is not visible yet'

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
        self.commit_event = None
        self.rollback_level = logging.WARNING

    def committed(self):
        if self.commit_event:
            self.emit(self.commit_event)

    def rolled_back(self):
        self.emit('rolled_back', self.rollback_level)

    def set_envelope(self, envelope):
        self.fields.update(trace_id=envelope['trace']['trace_id'], parent_span_id=envelope['trace']['span_id'],
                           operation_key=envelope['op'], journal=envelope['journal'], sequence=envelope['seq'])

    def set_path(self, model, method):
        self.fields.update(model=model, method=method)

    def emit(self, event, level=None):
        if self.emitted:
            return
        self.emitted = True
        if level is None:
            level = logging.INFO if event in ('applied', 'noop', 'duplicate') else logging.WARNING
        with suppress(Exception):
            _logger.log(level, 'CRM offline attempt', extra=dict(
                self.fields, event=event, span_end=datetime.now(UTC).isoformat(), duration_ms=(monotonic() - self.started) * 1000,
            ))


_METRIC_HELP = {
    'crm_offline_guard_ready': 'Whether both offline ledger tables are available.',
    'crm_offline_unconfirmed_operations': 'Operations not yet confirmed by the client.',
    'crm_offline_oldest_unconfirmed_seconds': 'Age in seconds of the oldest unconfirmed operation.',
    'crm_offline_applied_24h': 'Operations applied or recorded as no-ops in the last 24 hours.',
    'crm_offline_applied_on_resend_24h': 'Applies and no-ops first recorded on resend in the last 24 hours.',
    'crm_offline_rejected_24h': 'Operations rejected in the last 24 hours.',
    'crm_offline_operations_with_duplicates_24h': 'Operations that received at least one duplicate in the last 24 hours.',
    'crm_offline_reported_delay_seconds': 'Delay on resend in seconds, measured against the client-reported time.',
}


def _prometheus_text(samples):
    lines = []
    seen = set()
    for name, labels, value in samples:
        if name not in seen:
            lines.extend((f'# HELP {name} {_METRIC_HELP[name]}\n', f'# TYPE {name} gauge\n'))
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
        ids, data = operation.args
        if operation.method == 'web_save':
            values = [data if ids else data | _create_defaults(operation.env.context, data)]
        else:
            values = data
        onchange = set(_onchange_fields(operation.env))
        if any(onchange.intersection(vals) for vals in values):
            return _ONCHANGE
    if _unsafe_intent(operation):
        return 'unsafe'
    return None


def _forced_fields(values, expect):
    return values.keys() & expect.keys() & _SNAPSHOT_FIELDS.keys()


def _single_save(path, args):
    return (path[2] == 'web_save' and isinstance(args, list) and len(args) == 2
            and _ids(args[0]) and len(args[0]) == 1 and isinstance(args[1], dict))


def _fingerprint(path, args, kwargs, expect=None, *, legacy=False):
    if path[0] == 'lost' and _ids(args[0]):
        args = [sorted(args[0]), *args[1:]]
    effect_kwargs = kwargs
    if path[2] in ('web_save', 'web_save_multi') and isinstance(kwargs, dict):
        effect_kwargs = {k: v for k, v in kwargs.items() if k not in ('specification', 'next_id')}
    intent = [*path, args, effect_kwargs]
    if not legacy and _single_save(path, args):
        expect = expect or {}
        forced = _forced_fields(args[1], expect)
        keys = {'partner_id', *forced, *(f'partner_{_SNAPSHOT_FIELDS[field]}' for field in forced)} if forced else set()
        intent.append({key: expect[key] for key in keys & expect.keys()})
    return hashlib.sha256(_canonical(intent).encode()).hexdigest()


class _ActivityAlreadyDone(Exception):
    __slots__ = ()


_BUSINESS_ERRORS = (UserError, RedirectWarning, NotFound)
_REFUSAL_BASES = (AccessDenied, AccessError, LockError, MissingError, ValidationError, UserError, RedirectWarning, NotFound)
_RECORDED_ERRORS = {cls.__name__: cls for cls in (*_REFUSAL_BASES, _ActivityAlreadyDone)}
_REFUSAL_CODES = frozenset({'invalid', 'unsupported', 'onchange', 'unsafe', 'stale', 'mismatch', 'state'})
_DURABLE_REASONS = ('guard', 'target', 'note', 'business')


def _error_name(cls):
    return f'{cls.__module__}.{cls.__name__}'


def _guard_refusal_code(exc):
    code = exc.args[0] if exc.args else None
    return code if isinstance(code, str) and code in _REFUSAL_CODES else _INVALID


def _rejection_code(exc):
    cls = type(exc)
    if isinstance(exc, OfflineOperationRefused):
        family = OfflineOperationRefused.__name__
        code = f'{family}:{_guard_refusal_code(exc)}'
        return code if cls is OfflineOperationRefused else f'{code}:{_error_name(cls)}'
    if _RECORDED_ERRORS.get(cls.__name__) is cls:
        return cls.__name__
    base = next(base for base in _REFUSAL_BASES if isinstance(exc, base))
    return f'{base.__name__}:{_error_name(cls)}'


def _refusal_class(base, name):
    pending = base.__subclasses__()
    while pending:
        cls = pending.pop()
        if _error_name(cls) == name:
            return cls
        pending.extend(cls.__subclasses__())
    module, _, name = name.rpartition('.')
    return type(name, (base,), {'__module__': module})


def _stored_refusal(code):
    if code in ('AlreadyDone', '_ActivityAlreadyDone'):
        return _ActivityAlreadyDone()
    if code in _REFUSAL_CODES:
        return OfflineOperationRefused(code)
    family, _, detail = (code or '').partition(':')
    if family == OfflineOperationRefused.__name__:
        discriminator, _, name = detail.partition(':')
        if discriminator in _REFUSAL_CODES:
            cls = _refusal_class(OfflineOperationRefused, name) if name else OfflineOperationRefused
            return BaseException.__new__(cls, discriminator)
    cls = _RECORDED_ERRORS.get(family, UserError)
    if detail:
        cls = _refusal_class(cls, detail)
    args = ('', False, '', None) if issubclass(cls, RedirectWarning) else ('',)
    return BaseException.__new__(cls, *args)


def _recordable_business_failure(exc):
    if isinstance(exc, IntegrityError):
        return exc.diag.table_name not in (None, 'crm_offline_operation', 'crm_offline_journal')
    if isinstance(exc, (ConcurrencyError, DatabaseError, LockError, OfflineGuardUnavailable, OfflineOwnerMismatch, SessionExpiredException)):
        return False
    return not isinstance(exc, HTTPException) or isinstance(exc, NotFound)


def _target_refusal(exc):
    exc._crm_offline_rejection = 'target'
    return exc


def _related_refusal(exc):
    exc._crm_offline_rejection = 'business'
    return exc


def _refusal_reason(exc):
    if reason := getattr(exc, '_crm_offline_rejection', None):
        return reason
    if isinstance(exc, OfflineOperationRefused):
        return 'guard'
    if isinstance(exc, (AccessDenied, AccessError, MissingError)):
        return 'target'
    if isinstance(exc, NotFound):
        return 'note'
    return 'business'


def _fenced_refusal(exc, key, *, replay=False, rejected=False):
    code = _guard_refusal_code(exc) if isinstance(exc, OfflineOperationRefused) else _rejection_code(exc).partition(':')[0]
    exc._crm_offline_proof = {'key': key, 'code': code, 'replay': replay}
    if rejected:
        exc._crm_offline_rejection = _refusal_reason(exc)
    return exc


class _Operation:

    def __init__(self, env, path, args, kwargs, envelope, apply):
        self.env = env
        self.cr = env.cr
        self.path = path
        self.kind, self.model, self.method = path
        self.supported_path = all(isinstance(part, str) for part in path) and path in _PATHS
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
        self.fingerprint = _fingerprint(path, args, kwargs, self.expect)
        self.targets = None
        self._feedback = None
        self.lock_id = SQL('hashtextextended(%s, 0)', f'crm.offline:{self.key}')
        self.apply = apply

    def _feedback_target(self):
        if self._feedback is None:
            activity = self.env['mail.activity'].browse(self.args[0]).exists()
            access = None
            if activity and activity.has_access('read'):
                access = next((mode for mode in ('write', 'unlink') if activity.has_access(mode)), None)
            self._feedback = activity, access
        return self._feedback

    def fence(self, cursor):
        cursor.execute(SQL('''
            SELECT user_id, settled_through FROM crm_offline_journal WHERE journal = %s FOR NO KEY UPDATE
        ''', self.journal))
        if row := cursor.fetchone():
            if row[0] != self.env.uid:
                raise _fenced_refusal(OfflineOperationRefused(_MISMATCH), self.key)
            return row[1]
        uid = self.env.uid
        # The unique index also detects fences inserted after the request snapshot.
        cursor.execute(SQL('''
            INSERT INTO crm_offline_journal (journal, user_id, settled_through, create_uid, create_date, write_uid, write_date)
            VALUES (%s, %s, 0, %s, timezone('UTC', now()), %s, timezone('UTC', now()))
            ON CONFLICT (journal) DO NOTHING RETURNING id
        ''', self.journal, uid, uid, uid))
        if not cursor.fetchone():
            raise ConcurrencyError(_DISPOSITION_NOT_VISIBLE)
        return 0

    def advance_fence(self, cursor, watermark):
        if self.settled <= watermark:
            return
        uid = self.env.uid
        cursor.execute(SQL('''
            INSERT INTO crm_offline_journal (journal, user_id, settled_through, create_uid, create_date, write_uid, write_date)
            VALUES (%s, %s, %s, %s, timezone('UTC', now()), %s, timezone('UTC', now()))
            ON CONFLICT (journal) DO UPDATE
               SET settled_through = EXCLUDED.settled_through, write_uid = EXCLUDED.write_uid, write_date = EXCLUDED.write_date
             WHERE crm_offline_journal.user_id = EXCLUDED.user_id
               AND crm_offline_journal.settled_through < EXCLUDED.settled_through
            RETURNING id
        ''', self.journal, uid, self.settled, uid, uid))
        if cursor.fetchone() and self.settled:
            cursor.execute(SQL('''
                UPDATE crm_offline_operation SET confirmed_date = timezone('UTC', now())
                 WHERE user_id = %s AND journal = %s AND sequence <= %s AND confirmed_date IS NULL
            ''', uid, self.journal, self.settled))

    def existing(self, cursor):
        cursor.execute(SQL('''
            SELECT id, user_id, journal, sequence, fingerprint, outcome, rejection_code, res_ids
              FROM crm_offline_operation WHERE key = %s
        ''', self.key))
        return cursor.dictfetchone()

    def insert(self, cursor, outcome, code=None, *, arbitrate=True):
        uid = self.env.uid
        query = SQL('''
            INSERT INTO crm_offline_operation (
                key, user_id, journal, sequence, fingerprint, route_kind, model_name, method, outcome, rejection_code,
                res_ids, applied_on_resend, client_time, duplicate_count, create_uid, create_date, write_uid, write_date
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, 0,
                      %s, timezone('UTC', now()), %s, timezone('UTC', now()))
            ON CONFLICT (key) DO NOTHING RETURNING id
        ''', self.key, uid, self.journal, self.sequence, self.fingerprint, self.kind,
            *(self.path[1:] if self.supported_path else (None, None)), outcome, code,
            _canonical(self.targets) if self.targets is not None else None, self.resend if outcome != 'rejected' else False,
            self.when, uid, uid)
        if arbitrate:
            query = SQL('WITH reserved AS (%s) SELECT id, pg_try_advisory_xact_lock(%s) FROM reserved', query, self.lock_id)
        cursor.execute(query)
        row = cursor.fetchone()
        if row and arbitrate and not row[1]:
            raise ConcurrencyError(_REJECTION_IN_PROGRESS)
        return row[0] if row else None

    def reject(self, exc, reservation):
        code = _rejection_code(exc)
        if getattr(exc, '_crm_offline_rejection', None) == 'business':
            self.targets = {}
        # The session lock survives releasing the reservation for the independent insert.
        self.cr.execute(SQL('SELECT pg_advisory_lock(%s)', self.lock_id))
        try:
            reservation.close()
            with self.env.registry.cursor() as cursor:
                watermark = self.fence(cursor)
                if self.sequence <= watermark and not self.existing(cursor):
                    raise _fenced_refusal(OfflineOperationRefused(_STALE), self.key)
                if not self.insert(cursor, 'rejected', code, arbitrate=False):
                    raise ConcurrencyError(_REJECTION_IN_PROGRESS)
                self.advance_fence(cursor, watermark)
        finally:
            self.cr.execute(SQL('SELECT pg_advisory_unlock(%s)', self.lock_id))

    def reject_ineligible(self, code, span):
        exc = OfflineOperationRefused(code)
        with self.env.registry.cursor() as cursor:
            watermark = self.fence(cursor)
            if self.existing(cursor):
                raise ConcurrencyError(_DISPOSITION_NOT_VISIBLE)
            if not (row_id := self.insert(cursor, 'rejected', _rejection_code(exc))):
                raise ConcurrencyError(_DISPOSITION_NOT_VISIBLE)
            if self.sequence <= watermark:
                cursor.execute(SQL("UPDATE crm_offline_operation SET confirmed_date = timezone('UTC', now()) WHERE id = %s", row_id))
            self.advance_fence(cursor, watermark)
        span.emit(f'refused:{code}')
        raise _fenced_refusal(exc, self.key, rejected=True)

    def matches_fingerprint(self, fingerprint):
        return fingerprint == self.fingerprint or (
            _single_save(self.path, self.args)
            and fingerprint == _fingerprint(self.path, self.args, self.kwargs, legacy=True)
        )

    def replay(self, row, watermark, span):
        if ((row['user_id'], row['journal'], row['sequence']) != (self.env.uid, self.journal, self.sequence)
                or not self.matches_fingerprint(row['fingerprint'])):
            raise _fenced_refusal(OfflineOperationRefused(_MISMATCH), self.key)
        if row['outcome'] == 'rejected':
            if self.settled > watermark:
                with self.env.registry.cursor() as cursor:
                    self.advance_fence(cursor, self.fence(cursor))
            exc = _stored_refusal(row['rejection_code'])
            if row['res_ids'] == {} and _refusal_reason(exc) == 'target':
                _related_refusal(exc)
            if isinstance(exc, _ActivityAlreadyDone):
                span.fields.update(replay=True, rejection_class=_ActivityAlreadyDone.__name__)
                span.emit(f'refused:{_STATE}')
                return False
            if isinstance(exc, OfflineOperationRefused):
                rejection_class = OfflineOperationRefused.__name__
                event = f'refused:{_guard_refusal_code(exc)}'
            else:
                family = (row['rejection_code'] or '').partition(':')[0]
                rejection_class = _RECORDED_ERRORS.get(family, UserError).__name__
                event = f'rejected:{rejection_class}'
            span.fields.update(replay=True, rejection_class=rejection_class)
            span.emit(event)
            raise _fenced_refusal(exc, self.key, replay=True, rejected=True)
        recorded_ids = row['res_ids'] or {}
        ids = _readable_ids(_effective_env(self.env, self.kind, self.kwargs), recorded_ids)
        self.cr.execute(SQL('''
            UPDATE crm_offline_operation SET duplicate_count = duplicate_count + 1,
                last_duplicate_date = timezone('UTC', now()), write_date = timezone('UTC', now()), write_uid = %s
             WHERE id = %s
        ''', self.env.uid, row['id']))
        self.advance_fence(self.cr, watermark)
        span.commit_event = 'duplicate'
        return {'offline_applied': {'key': self.key, 'res_ids': ids, 'withheld': ids != recorded_ids}}

    def save_result(self, row_id, event, ids):
        if self.targets is None:
            self.cr.execute(SQL('UPDATE crm_offline_operation SET outcome = %s, res_ids = %s::jsonb WHERE id = %s',
                                event, _canonical(ids), row_id))
        elif event == 'noop':
            self.cr.execute(SQL("UPDATE crm_offline_operation SET outcome = 'noop' WHERE id = %s", row_id))

    def policy(self, kwargs):
        if not self.supported_path:
            return _UNSUPPORTED
        try:
            _validate_intent(self.path, self.args, kwargs, self.intake)
        except OfflineOperationRefused as exc:
            return _guard_refusal_code(exc)
        self.env = _effective_env(self.env, self.kind, kwargs)
        if self.model == 'crm.lead' and self.kind != 'message_post' and self.args[0]:
            self.targets = {'crm.lead': self.args[0]}
        return _policy_refusal(self)

    def classify_failure(self, exc):
        if getattr(exc, '_crm_offline_rejection', None) or _refusal_reason(exc) != 'target':
            return
        if self.method == 'action_feedback':
            if self._feedback is not None and self._feedback[1] != 'write':
                return
        else:
            ids = [self.args[0]] if self.kind == 'message_post' else self.args[0]
            if ids and _readable_ids(self.env, {self.model: ids})[self.model] != ids:
                return
        _related_refusal(exc)

    def apply_reserved(self, row_id, reservation, watermark, span):
        failure = None
        with self.cr.savepoint() as business:
            try:
                result, event, ids = self.execute()
                self.cr.flush()
            except Exception as exc:
                if not _recordable_business_failure(exc):
                    raise
                failure = exc
            if failure is not None:
                business.close()
        if failure is not None:
            if isinstance(failure, IntegrityError):
                exc = _constraint_error(self.env, failure)
            elif isinstance(failure, (_ActivityAlreadyDone, *_BUSINESS_ERRORS)):
                exc = failure
            else:
                exc = OfflineOperationRefused(_INVALID)
            self.classify_failure(exc)
            self.reject(exc, reservation)
            span.emit(f'rejected:{type(exc).__name__}')
            if isinstance(exc, _ActivityAlreadyDone):
                return False
            if self.intake == 'online' and not self.resend:
                exc._crm_offline_native = (
                    type(exc) is UnlinkBlockedError if self.method == 'web_unlink'
                    else type(exc) in (UserError, ValidationError)
                )
            raise _fenced_refusal(exc, self.key, rejected=True)
        self.save_result(row_id, event, ids)
        self.advance_fence(self.cr, watermark)
        span.commit_event = event
        return result

    def run(self, span):
        with self.cr.savepoint(flush=False) as reservation:
            row = self.existing(self.cr)
            if not row and (refusal := self.policy(self.kwargs)):
                reservation.close()
                return self.reject_ineligible(refusal, span)
            watermark = self.fence(self.cr)
            if row:
                if row['outcome'] == 'rejected':
                    reservation.close()
                return self.replay(row, watermark, span)
            if self.sequence <= watermark:
                # A rejection can commit below the fence without updating the journal row.
                with self.env.registry.cursor() as cursor:
                    if self.existing(cursor):
                        raise ConcurrencyError(_DISPOSITION_NOT_VISIBLE)
                raise _fenced_refusal(OfflineOperationRefused(_STALE), self.key)
            if row_id := self.insert(self.cr, 'applied'):
                return self.apply_reserved(row_id, reservation, watermark, span)
            raise ConcurrencyError(_DISPOSITION_NOT_VISIBLE)

    def execute(self):
        _ = self.env.companies
        args, kwargs = deepcopy(self.args), deepcopy(self.kwargs)
        if self.kind == 'message_post':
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
    env.cr.postcommit.add(span.committed)
    env.cr.postrollback.add(span.rolled_back)
    try:
        _validate_envelope(envelope)
        span.set_envelope(envelope)
        _check_session_and_registry(env, envelope)
        try:
            operation = _Operation(env, (kind, model, method), args, kwargs, envelope, apply)
        except (ValueError, RecursionError) as exc:
            raise OfflineOperationRefused(_INVALID) from exc
        if operation.supported_path:
            span.set_path(model, method)
        return operation.run(span)
    except OfflineOperationRefused as exc:
        span.emit(f'refused:{_guard_refusal_code(exc)}')
        raise
    except (OfflineOwnerMismatch, OfflineGuardUnavailable) as exc:
        reason = type(exc).__name__ if isinstance(exc, OfflineOwnerMismatch) else exc.args[0]
        span.emit(f'refused:{reason}')
        raise
    except (ConcurrencyError, *PG_CONCURRENCY_EXCEPTIONS_TO_RETRY):
        raise
    except Exception:
        span.rollback_level = logging.ERROR
        raise


def _check_session_and_registry(env, envelope):
    _require_internal(env, envelope['owner'])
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


def _filter_crm_chatter_attachments(env, as_dict):
    data = as_dict()
    scheduled_ids = {
        message_id
        for thread in data.get('mail.thread', ()) if thread['model'] == 'crm.lead'
        for message_id in thread.get('scheduledMessages', ())
    }
    relations = []
    crm_ids = set()
    for model, field, thread_model_field in (
        ('mail.thread', 'attachments', 'model'),
        ('mail.message', 'attachment_ids', 'model'),
        ('mail.activity', 'attachment_ids', 'res_model'),
        ('mail.scheduled.message', 'attachment_ids', None),
    ):
        for row in data.get(model, ()):
            if not (ids := row.get(field)):
                continue
            relations.append((row, field))
            is_crm = row.get(thread_model_field) == 'crm.lead' if thread_model_field else row['id'] in scheduled_ids
            if is_crm:
                crm_ids.update(ids)
    if not crm_ids:
        return data

    attachment_rows = data.get('ir.attachment', ())
    materialized_ids = crm_ids.intersection(row['id'] for row in attachment_rows)
    try:
        env.companies  # Validate the company selection even on a read-cache hit.
        records = env['ir.attachment'].with_context(active_test=False).browse(materialized_ids)
        readable_ids = records._filtered_access('read').ids
    except (AccessError, MissingError):
        readable_ids = ()
    denied = crm_ids.difference(readable_ids)
    if denied:
        if attachments := [row for row in attachment_rows if row['id'] not in denied]:
            data['ir.attachment'] = attachments
        else:
            data.pop('ir.attachment', None)
        for row, field in relations:
            row[field] = [attachment_id for attachment_id in row[field] if attachment_id not in denied]
    return data


def _missing_record(env):
    return MissingError(env._('This record no longer exists.'))


def _require_records(records):
    if records.exists() != records:
        raise _missing_record(records.env)
    return records


def _lock(records, access):
    records.check_access(access)
    _lock_rows(records)


def _lock_rows(records):
    records.env.cr.execute(SQL('SELECT id FROM %s WHERE id IN %s ORDER BY id FOR UPDATE',
                               SQL.identifier(records._table), tuple(records.ids)))
    if len(records.env.cr.fetchall()) != len(records):
        raise _missing_record(records.env)


def _state_noop(lead, method):
    state_methods = ('action_archive', 'action_unarchive', 'action_set_won_rainbowman', 'action_restore')
    if method not in state_methods:
        return False
    lead.check_access('read')
    _lock(lead, 'write')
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
    next_id = kwargs.get('next_id')
    save_kwargs = kwargs
    if next_id:
        # With next_id, web_save returns the next record, not the one it creates.
        save_kwargs = dict(kwargs, specification={})
        del save_kwargs['next_id']
    result = operation.apply('crm.lead', 'web_save', args, save_kwargs)
    if len(result) != 1:
        raise ValidationError(operation.env._('The new opportunity could not be identified.'))
    created_ids = [result[0]['id']]
    if next_id:
        record = operation.env['crm.lead'].browse(next_id)
        if record.env.context.get(PENDING_ATTACHMENTS_KEY):
            context = dict(record.env.context)
            del context[PENDING_ATTACHMENTS_KEY]
            record = record.with_context(context)
        result = record.web_read(kwargs['specification'])
    return result, created_ids


def _drop_augmented(lead, values, expect):
    forced = _forced_fields(values, expect)
    if not forced:
        return values
    lead.check_access('write')
    try:
        _lock(lead, 'read')
        partner = lead.partner_id
        if not partner or partner.id != expect.get('partner_id'):
            return {k: v for k, v in values.items() if k not in forced}
        _lock(partner, 'read')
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
    cr = operation.cr
    activity, access = operation._feedback_target()
    if not activity:
        raise _target_refusal(_missing_record(operation.env))
    if not access or (access == 'unlink' and activity.date_done):
        raise _target_refusal(AccessError(activity.env._('Access Denied')))
    if activity.res_model != 'crm.lead':
        raise OfflineOperationRefused(_UNSUPPORTED)
    if access == 'write':
        try:
            _lock_rows(activity)
        except MissingError as exc:
            _target_refusal(exc)
            raise
    if activity.date_done:
        raise _ActivityAlreadyDone()
    # The request still commits after False, so rolled-back activity callbacks must not run.
    parent_callbacks = cr.postcommit
    cr.postcommit = type(parent_callbacks)()
    try:
        if not (result := operation.apply('mail.activity', 'action_feedback', args, kwargs)):
            # Native completion returns no message for an ongoing activity only if its lead is gone.
            raise _related_refusal(_missing_record(operation.env))
        if access != 'write':
            # Unlink access allows native orphan cleanup, not posting on a live lead.
            raise _target_refusal(AccessError(activity.env._('Access Denied')))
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


def _list_of(value, validator):
    return isinstance(value, list) and all(map(validator, value))


def _ids(value):
    return _list_of(value, _id) and len(set(value)) == len(value)


def _text(value, limit=None):
    return isinstance(value, str) and (limit is None or len(value) <= limit)


def _wire_text(value):
    return _text(value) and not _INVALID_WIRE_TEXT.search(value)


def _optional_wire_text(value):
    return value is False or value is None or _wire_text(value)


def _optional_id(value):
    return value is False or value is None or _id(value)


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


def _owner_shape(value):
    if not _text(value, 128):
        return False
    db, _, uid = value.partition(':')
    return (_matches(DB_NAME_RE, db) and uid.isascii() and uid.isdecimal()
            and uid[0] != '0' and _id(int(uid)))


_ENVELOPE = {
    'v': lambda value: type(value) is int,
    'op': lambda value: _matches(_UUID4, value),
    'owner': _owner_shape,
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


_LEAD_FIELDS = {
    'stage_id': _optional_id,
    'user_id': _optional_id,
    'tag_ids': lambda value: _list_of(value, _tag_delta),
    'email_from': _optional_wire_text,
    'phone': _optional_wire_text,
    'priority': _optional_wire_text,
    'name': _optional_wire_text,
    'expected_revenue': lambda value: value is False or (
        type(value) in (int, float) and abs(value) <= float_info.max
    ),
}
_CREATE_DEFAULT_FIELDS = {
    **_LEAD_FIELDS,
    'type': _wire_text,
    'team_id': _optional_id,
    'team_ids': _ids,
    'partner_id': _optional_id,
}


def _create_defaults(context, values):
    return {key[8:]: val for key, val in context.items() if key.startswith('default_') and key[8:] not in values}


def _values_match(values, fields):
    return all(name in fields and fields[name](val) for name, val in values.items())


def _lead_values(values, *, move=False):
    return (isinstance(values, dict) and (not move or values.keys() == {'stage_id'})
            and _values_match(values, _LEAD_FIELDS))


def _save_shape(args, kwargs):
    context = kwargs.get('context') or {}
    attachments, next_id = context.get(PENDING_ATTACHMENTS_KEY), kwargs.get('next_id')
    return (len(args) == 2 and _ids(args[0]) and _lead_values(args[1], move=len(args[0]) > 1)
            and kwargs.keys() <= {'context', 'next_id', 'specification'}
            and isinstance(kwargs.get('specification'), dict)
            and (next_id is None or next_id is False or (len(args[0]) <= 1 and _id(next_id)))
            and (attachments is None or attachments is False or _ids(attachments))
            and (bool(args[0]) or _values_match(_create_defaults(context, args[1]), _CREATE_DEFAULT_FIELDS)))


def _multi_shape(args, kwargs):
    return (len(args) == 2 and _ids(args[0]) and bool(args[0]) and isinstance(args[1], list)
            and len(args[0]) == len(args[1]) and all(_lead_values(vals, move=True) for vals in args[1])
            and kwargs.keys() <= {'context', 'specification'} and isinstance(kwargs.get('specification'), dict))


def _single_target(args, kwargs):
    return len(args) == 1 and _ids(args[0]) and len(args[0]) == 1 and kwargs.keys() <= {'context'}


def _lost_shape(args, kwargs):
    ids, reason, feedback = args
    return _ids(ids) and bool(ids) and (reason is False or _id(reason)) and (feedback is False or _text(feedback))


_NOTE_COLLECTIONS = {
    'attachment_ids': _ids,
    'attachment_tokens': lambda value: _list_of(value, _optional_wire_text),
    'partner_ids': _ids,
    'partner_cc_ids': _ids,
    'partner_emails': lambda value: _list_of(value, _wire_text),
    'partner_cc_emails': lambda value: _list_of(value, _wire_text),
    'role_ids': _ids,
}


def _note_shape(args, kwargs):
    thread_id, post = args
    return (_id(thread_id) and isinstance(post, dict) and post.get('subtype_xmlid') == 'mail.mt_note'
            and post.get('message_type', 'comment') == 'comment' and _wire_text(post.get('body', ''))
            and _optional_wire_text(post.get('subject')) and type(post.get('email_add_signature')) in (type(None), bool)
            and all((val := post.get(key)) is None or check(val) for key, check in _NOTE_COLLECTIONS.items())
            and _mention_tokens(post.get('partner_ids_mention_token', {}))
            and _list_of(kwargs.get('canned_response_ids', []), _id))


def _mention_tokens(value):
    return isinstance(value, dict) and all(map(_wire_text, value.values()))


def _activity_shape(args, kwargs):
    attachments = kwargs.get('attachment_ids')
    feedback = kwargs.get('feedback', False)
    return (kwargs.keys() <= {'context', 'feedback', 'attachment_ids'} and _single_target(args, {})
            and (attachments is None or _ids(attachments)) and (feedback is False or _text(feedback)))


_CONTACT_INVERSES = {'email_from': '_inverse_email_from', 'phone': '_inverse_phone'}
_TRACKED_TRANSITIONS = frozenset({'stage_id', 'user_id', 'team_id', 'type', 'active', 'probability', 'lost_reason_id'})
_SAVE_CREATE_HOOK = ('crm.lead', 'create')
_SAVE_TRACKING_HOOK = ('crm.lead', 'message_post')
_SAVE_ASSIGNMENT_HOOK = ('crm.lead', 'message_notify')
_SAVE_ATTACHMENT_HOOK = ('ir.attachment', 'write')
_SAVE_INTENT_PATHS = {
    _SAVE_CREATE_HOOK: ('create',),
    _SAVE_TRACKING_HOOK: tuple(f'field:{field}' for field in _TRACKED_TRANSITIONS),
    _SAVE_ASSIGNMENT_HOOK: ('other_assignee',),
    _SAVE_ATTACHMENT_HOOK: ('pending_attachments',),
}

_PATHS = {
    ('call_kw', 'crm.lead', 'web_save'): (
        _save_shape, {'crm.lead': ('web_save', 'write')},
    ),
    ('call_kw', 'crm.lead', 'web_save_multi'): (_multi_shape, {'crm.lead': ('web_save_multi', 'write', 'message_post')}),
    ('call_kw', 'crm.lead', 'web_unlink'): (_single_target, {'crm.lead': ('web_unlink', 'unlink')}),
    ('call_kw', 'crm.lead', 'action_archive'): (_single_target, {'crm.lead': ('action_archive', 'write', 'message_post')}),
    ('call_kw', 'crm.lead', 'action_unarchive'): (_single_target, {'crm.lead': ('action_unarchive', 'write', 'message_post')}),
    ('call_button', 'crm.lead', 'action_set_won_rainbowman'): (
        _single_target, {'crm.lead': ('action_set_won_rainbowman', 'action_set_won', 'action_unarchive', 'write', 'message_post')},
    ),
    ('call_button', 'crm.lead', 'action_restore'): (
        _single_target, {'crm.lead': ('action_restore', 'action_unarchive', 'write', 'message_post')},
    ),
    ('lost', 'crm.lead', 'action_set_lost'): (
        _lost_shape, {'crm.lead': ('action_set_lost', 'action_archive', '_track_set_log_message', 'write', 'message_post'),
                      'crm.lead.lost': ('web_save', 'create', 'action_lost_reason_apply')},
    ),
    ('message_post', 'crm.lead', 'message_post'): (
        _note_shape, {'crm.lead': ('message_post', '_get_allowed_message_params')},
    ),
    ('call_kw', 'mail.activity', 'action_feedback'): (
        _activity_shape, {'mail.activity': ('action_feedback', '_action_done', 'action_archive', 'write', 'unlink')},
    ),
}


def _offline_shape(path, args, kwargs):
    if path[0] == 'lost':
        return len(args[0]) == 1
    if path[0] == 'message_post':
        post = args[1]
        return not any(post.get(key) for key in _NOTE_COLLECTIONS) and not _image_dataurl.search(post.get('body', ''))
    return not kwargs.get('attachment_ids')


def _validate_intent(path, args, kwargs, intake):
    if not isinstance(args, list) or not isinstance(kwargs, dict):
        raise OfflineOperationRefused(_UNSUPPORTED)
    if kwargs.get('context') is not None and not isinstance(kwargs['context'], dict):
        raise OfflineOperationRefused(_INVALID)
    if not _ids((kwargs.get('context') or {}).get('allowed_company_ids', [])):
        raise OfflineOperationRefused(_INVALID)
    if not _PATHS[path][0](args, kwargs) or (intake == 'offline' and not _offline_shape(path, args, kwargs)):
        raise OfflineOperationRefused(_UNSUPPORTED)


_TRACED_MODULES = frozenset({
    'crm_livechat', 'crm_mail_plugin', 'crm_sale_project', 'crm_sms', 'event_crm', 'iap_crm', 'mass_mailing_crm',
    'partnership', 'sale_crm', 'survey_crm', 'test_crm_full', 'test_discuss_full', 'website_crm',
    'website_crm_partner_assign', 'website_crm_sms', 'test_main_flows', 'crm_iap_enrich', 'crm_iap_mine',
    'event_crm_sale', 'gamification_sale_crm', 'mass_mailing_crm_sms', 'test_event_full', 'test_website_modules',
    'website_crm_iap_reveal', 'website_crm_livechat', 'website_customer', 'website_event_crm', 'website_partnership',
})
# These stock hooks pass ordinary notifications through without sending SMS.
# Registries that can send SMS on the guarded path are refused below.
_SMS_NOTIFICATION_HOOKS = {
    'odoo.addons.sms.models.mail_thread': {'message_post', '_notify_thread', '_notify_thread_by_sms', '_get_notify_valid_parameters'},
    'odoo.addons.sms.models.mail_followers': {'_get_recipient_data'},
}
_SCORING_HOOKS = (('crm.lead.scoring.frequency', 'create'), ('crm.lead.scoring.frequency', 'write'))
_THREAD_MUTATIONS = {
    'create': (('mail.message', 'create'), ('mail.followers', 'create'), ('mail.followers', 'write')),
    'write': (('mail.message', 'create'), ('mail.followers', 'create'), ('mail.followers', 'write')),
    'unlink': (('mail.message', 'unlink'), ('mail.followers', 'unlink'), ('mail.scheduled.message', 'unlink')),
}
_ACTION_HOOKS = {
    'next_activity': (('mail.activity.schedule', 'create'), ('mail.activity.schedule', 'action_schedule_plan'),
                      ('mail.activity.schedule', 'action_schedule_activities'), ('mail.activity', 'create')),
    'mail_post': (('mail.mail', 'create'), ('mail.template', 'send_mail_batch'),
                  ('ir.attachment', 'create'), ('ir.attachment', 'write')),
    'log_note': (),
    'followers': (),
    'remove_followers': (),
    'webhook': (),
}


def _allowed_modules():
    dependencies = set()
    remaining = ['crm']
    while remaining:
        module = remaining.pop()
        if module not in dependencies:
            dependencies.add(module)
            remaining.extend(get_manifest(module).get('depends', ()))
    return _TRACED_MODULES | dependencies


def _untrusted_method(cls, name, allowed):
    for base in cls.__mro__:
        if name not in base.__dict__:
            continue
        method = base.__dict__[name]
        if getattr(method, '__module__', '') == 'odoo.addons.base_automation.models.base_automation' and hasattr(method, 'origin'):
            method = method.origin
        source = getattr(method, '__module__', '')
        if base.__module__ == source and name in _SMS_NOTIFICATION_HOOKS.get(source, ()):
            continue
        origin = source.split('.')
        if len(origin) > 2 and origin[:2] == ['odoo', 'addons'] and origin[2] not in allowed:
            return True
        if (module := base.__dict__.get('_module')) and module not in allowed and not getattr(base, '_is_registry_class', False):
            return True
    return False


def _write_field_hooks(registry, field, *, may_remove=True):
    model, name = field.model_name, field.name
    if (model, name) == ('mail.message', 'message_type') and 'sms.sms' in registry:
        return None
    hooks = [(model, 'write')]
    if model == 'crm.lead' and name in _TRACKED_TRANSITIONS:
        hooks.append((model, 'message_post'))
    if (name == 'user_id' and getattr(field, 'tracking', False) and getattr(field, 'comodel_name', None) == 'res.users'
            and issubclass(registry[model], registry['mail.thread'])):
        hooks.append((model, 'message_notify'))
    if field.inverse:
        if model == 'crm.lead' and field.inverse == _CONTACT_INVERSES.get(name):
            hooks.append((model, field.inverse))
        elif not field.related or field.inverse != field._inverse_related:
            return None
        else:
            related_hooks = _write_field_hooks(registry, field.related_field)
            if related_hooks is None:
                return None
            hooks.extend(related_hooks)
    if field.type == 'one2many' and field.store:
        inverse = registry[field.comodel_name]._fields[field.inverse_name]
        inverse_hooks = _write_field_hooks(registry, inverse)
        if inverse_hooks is None:
            return None
        hooks.extend(inverse_hooks)
        if may_remove and getattr(inverse, 'ondelete', None) == 'cascade':
            hooks.append((field.comodel_name, 'unlink'))
    return hooks


def _unproved_copy(field):
    copy = field.copy
    return callable(copy) and (getattr(copy, '__module__', None), getattr(copy, '__qualname__', None)) != (
        'odoo.tools.translate', 'mark_as_copy.<locals>._mark_as_copy',
    )


def _creation_action_hooks(env, model, method):
    cls = env.registry[model]
    if getattr(cls, method) is not getattr(models.BaseModel, method):
        return None
    if method == 'copy':
        return [(model, 'copy_data')]
    if method == 'name_create':
        field = cls._fields.get(cls._rec_name)
        hooks = _write_field_hooks(env.registry, field) if field and field.inverse else []
        return [(model, 'default_get'), *hooks] if hooks is not None else None
    if method == 'default_get':
        return _creation_default_hooks(env, cls)
    hooks = [(model, 'default_get')]
    for field in cls._fields.values():
        if not field.copy:
            continue
        if _unproved_copy(field):
            return None
        if field.type == 'one2many':
            hooks.extend(((field.comodel_name, 'copy_data'), (field.comodel_name, 'create')))
            inverse = env.registry[field.comodel_name]._fields[field.inverse_name]
            if inverse.inverse:
                inverse_hooks = _write_field_hooks(env.registry, inverse)
                if inverse_hooks is None:
                    return None
                hooks.extend(inverse_hooks)
        if field.inverse:
            field_hooks = _write_field_hooks(env.registry, field, may_remove=False)
            if field_hooks is None:
                return None
            hooks.extend(field_hooks)
    return hooks


def _creation_default_hooks(env, cls, *, guarded=False):
    hooks = [(parent, 'default_get') for parent in cls._inherits]
    expanding_types = ('one2many', 'many2many', 'properties') if guarded else ('one2many', 'many2many')
    fields = {field.name: field for field in cls._fields.values() if field.inverse or field.type in expanding_types}
    if not fields:
        return hooks
    configured = env['ir.default'].sudo().with_context({}).search([
        ('field_id.model', '=', cls._name), ('field_id.name', 'in', list(fields)),
    ]).field_id.mapped('name')
    for name, field in fields.items():
        context_default = f'default_{name}' in env.context
        if guarded and (cls._name, name) == ('crm.lead.lost', 'lead_ids'):
            # The Lost route supplies the validated lead IDs as this default.
            if field.type == 'many2many' and not field.inverse:
                continue
            return None
        if not (field.default or name in configured or context_default):
            continue
        # The guarded save boundary already restricts tag commands to links and unlinks.
        if guarded and cls._name == 'crm.lead' and context_default and name == 'tag_ids' and field.type == 'many2many' and not field.inverse:
            continue
        if field.type in expanding_types:
            return None
        field_hooks = _write_field_hooks(env.registry, field)
        if field_hooks is None:
            return None
        hooks.extend(field_hooks)
    return hooks


def _guarded_creation_default_hooks(env, cls, allowed):
    providers = (models.BaseModel.default_get,)
    if cls._name == 'crm.lead':
        providers += (UtmMixin.default_get,)
    if (_untrusted_method(cls, 'default_get', allowed)
            or any(base.__dict__['default_get'] not in providers for base in cls.__mro__ if 'default_get' in base.__dict__)):
        return None
    if any(field.default and not allowed.issuperset(field._modules) for field in cls._fields.values()):
        return None
    if (hooks := _creation_default_hooks(env, cls, guarded=True)) is None:
        return None
    hooks.extend((parent, 'write') for parent in cls._inherits)
    if cls.default_get is UtmMixin.default_get and (env.is_superuser() or not env.user.has_group('sales_team.group_sale_salesman')):
        hooks.extend((('utm.mixin', 'tracking_fields'), ('crm.lead', '_find_or_create_record')))
        for name in ('campaign_id', 'medium_id', 'source_id'):
            target = cls._fields[name].comodel_name
            hooks.extend(((target, 'create'), (target, 'default_get')))
    return hooks


def _object_write_hooks(action):
    if not action.update_path:
        return None
    registry = action.env.registry
    path = action.update_path.split('.')
    if action.update_property:
        path.pop()
    model = action.model_name
    for name in path[:-1]:
        field = registry[model]._fields.get(name) if model in registry else None
        if not field or not field.relational:
            return None
        model = field.comodel_name
    field = registry[model]._fields.get(path[-1]) if path and model in registry else None
    if not field or field.name != action.update_field_id.name:
        return None

    literal_add = action.evaluation_type == 'value' and action.update_m2m_operation == 'add'
    hooks = _write_field_hooks(registry, field, may_remove=not literal_add)
    if hooks is None:
        return None
    if action.evaluation_type == 'equation' and field.type in ('one2many', 'many2many'):
        # The expression can return ORM commands beyond the literal operation setting.
        hooks.extend((field.comodel_name, method) for method in ('create', 'write', 'unlink'))
    if action.update_property:
        hooks.append((action.model_name, 'write'))
    return hooks


def _action_hooks(action):
    state, model = action.state, action.model_name
    if state == 'object_write':
        return _object_write_hooks(action)
    if state in ('object_create', 'object_copy'):
        target = action.crud_model_name
        if not target:
            return None
        hooks = [(target, 'create'), (target, 'name_create' if state == 'object_create' else 'copy')]
        if action.link_field_id:
            registry = action.env.registry
            field = registry[model]._fields.get(action.link_field_id.name)
            if not field or (link_hooks := _write_field_hooks(registry, field, may_remove=False)) is None:
                return None
            hooks.extend(link_hooks)
        return hooks
    if state not in _ACTION_HOOKS:
        return None
    hooks = list(_ACTION_HOOKS[state])
    if state == 'mail_post' and action.model_id.is_mail_thread:
        hooks.append((model, 'message_post_with_source'))
    elif state == 'log_note':
        hooks.append((model, '_message_log_batch'))
        if _image_dataurl.search(action.log_note_note or ''):
            hooks.append(('ir.attachment', 'create'))
    elif state == 'followers':
        hooks.append((model, 'message_subscribe'))
    elif state == 'remove_followers':
        hooks.append((model, 'message_unsubscribe'))
    elif state == 'next_activity':
        hooks.extend(((model, 'message_subscribe'), (model, 'message_notify')))
    return hooks


def _native_hooks(env, model, method):
    cls = env.registry[model]
    if method in ('create', 'write'):
        yield from ((parent, method) for parent in cls._inherits)
        thread = env.registry['mail.thread']
        if issubclass(cls, thread):
            yield from _THREAD_MUTATIONS[method]
            yield model, '_message_auto_subscribe_followers'
            yield model, '_track_template_parameters'
            if cls._track_template_parameters != thread._track_template_parameters:
                yield model, 'message_post_with_source'
            if method == 'create':
                yield model, '_creation_subtype'
                if cls._creation_subtype != thread._creation_subtype:
                    yield model, 'message_post'
                if getattr(cls._fields.get('user_id'), 'tracking', False):
                    yield model, 'message_notify'
            else:
                yield model, '_track_log_get_default_subtype'
                if model != 'crm.lead' and cls._track_log_get_default_subtype != thread._track_log_get_default_subtype:
                    yield model, 'message_post'
        if model == 'crm.lead':
            yield from _SCORING_HOOKS
            yield model, '_message_log_batch'
            if method == 'create':
                yield from ((model, inverse) for inverse in _CONTACT_INVERSES.values())
        if method == 'create' and model in ('crm.lead', 'crm.lead.lost'):
            yield model, '_prepare_create_values'
            yield model, '_add_missing_default_values'
    elif method == 'unlink':
        if issubclass(cls, env.registry['mail.thread']):
            yield from _THREAD_MUTATIONS['unlink']
        if model == 'crm.lead':
            yield 'calendar.event', 'write'
        elif model == 'mail.message':
            yield 'ir.attachment', 'unlink'
    elif model == 'mail.activity' and method == '_action_done':
        yield 'crm.lead', 'message_post_with_source'
    elif method in _CONTACT_INVERSES.values() and model == 'crm.lead':
        yield 'res.partner', 'write'
    elif method == 'message_post_with_source':
        yield model, 'message_post'
    elif method in ('message_post', 'message_notify', '_message_log_batch'):
        yield 'mail.message', 'create'
        if method != '_message_log_batch':
            yield model, '_notify_thread'
            if 'sms.sms' in env:
                yield model, '_message_create'
        if method == 'message_post':
            yield model, 'message_subscribe'
            if 'sms.sms' in env:
                yield model, '_message_post_after_hook'
    elif method == '_notify_thread':
        if 'sms.sms' in env:
            yield model, '_get_notify_valid_parameters'
            yield model, '_notify_get_recipients'
            yield model, '_notify_thread_by_sms'
            yield 'mail.followers', '_get_recipient_data'
        yield model, '_notify_thread_by_web_push'
        yield 'mail.notification', 'create'
        yield 'mail.mail', 'create'
        yield 'mail.message.schedule', 'create'
    elif method == 'message_subscribe':
        yield 'mail.followers', 'create'
        yield 'mail.followers', 'write'
    elif method == 'message_unsubscribe':
        yield 'mail.followers', 'unlink'


def _web_push_configured(env):
    config = env['ir.config_parameter'].sudo()
    return (bool(config.get_str('mail.web_push_vapid_private_key'))
            and bool(config.get_str('mail.web_push_vapid_public_key'))
            and bool(env['mail.push.device'].sudo().search_count([], limit=1)))


def _hook_effects(env, pending, origin_models, allowed, rules):
    visited_hooks, visited_models = set(), set()
    while pending:
        model, method = hook = pending.pop()
        if hook in visited_hooks:
            continue
        visited_hooks.add(hook)
        if model not in env or ((model in origin_models or method == '_notify_thread_by_sms')
                                and _untrusted_method(env.registry[model], method, allowed)):
            return None
        if method == '_notify_thread_by_sms' and 'sms' in env['res.users']._fields['notification_type'].get_values(env):
            return None
        if model == 'crm.lead' and any(method == inverse and env.registry[model]._fields[name].inverse != inverse
                                       for name, inverse in _CONTACT_INVERSES.items()):
            return None
        if model in origin_models and method == '_add_missing_default_values' and model in ('crm.lead', 'crm.lead.lost'):
            if (default_hooks := _guarded_creation_default_hooks(env, env.registry[model], allowed)) is None:
                return None
            pending.extend(default_hooks)
        elif method in ('name_create', 'copy', 'copy_data', 'default_get'):
            if (creation_hooks := _creation_action_hooks(env, model, method)) is None:
                return None
            pending.extend(creation_hooks)
        pending.extend(_native_hooks(env, model, method))
        if model in visited_models or model not in rules:
            continue
        visited_models.add(model)
        actions = list(rules[model].action_server_ids)
        while actions:
            action = actions.pop()
            if action.state == 'multi':
                actions.extend(action.child_ids)
            elif (hooks := _action_hooks(action)) is None:
                return None
            else:
                pending.extend(hooks)
    can_notify = any(method == '_notify_thread_by_web_push' for _model, method in visited_hooks)
    can_enable_push = any(model in ('ir.config_parameter', 'mail.push.device') for model, _method in visited_hooks)
    return can_notify, can_enable_push


def _unsafe_hook_effects(env, effects, push_configured=None):
    if effects is None:
        return True
    can_notify, can_enable_push = effects
    return can_notify and (can_enable_push or (
        _web_push_configured(env) if push_configured is None else push_configured
    ))


def _unsafe_hooks(env, pending, origin_models, allowed, rules):
    return _unsafe_hook_effects(env, _hook_effects(env, pending, origin_models, allowed, rules))


def _active_automation(env):
    return (env['base.automation'].sudo().with_context({}).search([('active', '=', True)]).grouped('model_name')
            if 'base.automation' in env else {})


def _path_hooks(path):
    return [(model, method) for model, methods in _PATHS[path][1].items() for method in methods]


_CONTROLLER_PATHS = {
    'call_kw': ('call_kw/{target}', ('offline_call_kw', 'call_kw')),
    'call_button': ('call_button/{target}', ('offline_call_button', 'call_button')),
    'lost': ('lost', ('offline_lost', '_apply_offline_lost', 'call_kw', 'call_button')),
    'message_post': ('message_post', ('offline_message_post', '_apply_offline_note', 'mail_message_post',
                                      '_get_thread_with_access_for_post', '_get_thread_with_access', '_prepare_message_data')),
}
_CONTROLLER_HOOKS = {
    (__name__, 'CrmOfflineDataSet'): {'offline_call_kw', 'offline_call_button', 'offline_lost', '_apply_offline_lost'},
    (__name__, 'CrmOfflineThreadController'): {'offline_message_post', '_apply_offline_note'},
    ('odoo.addons.web.controllers.dataset', 'DataSet'): {'call_kw', 'call_button'},
    ('odoo.addons.mail.controllers.thread', 'ThreadController'): {
        'mail_message_post', '_get_thread_with_access_for_post', '_get_thread_with_access', '_prepare_message_data',
    },
    ('odoo.addons.im_livechat.controllers.thread', 'ThreadController'): {'mail_message_post'},
    ('odoo.addons.mail_bot.controllers.thread', 'ThreadController'): {'mail_message_post'},
    ('odoo.addons.portal.controllers.thread', 'PortalThreadController'): {'_prepare_message_data'},
    ('odoo.addons.website_sale.controllers.thread', 'ThreadController'): {'mail_message_post'},
}


def _controller_for_path(routing, kind, target):
    suffix, names = _CONTROLLER_PATHS[kind]
    try:
        endpoint, _args = routing.match(_OFFLINE_PREFIX + suffix.format(target=target), method='POST')
    except (NotFound, MethodNotAllowed, RequestRedirect):
        return None
    bound = getattr(endpoint, 'func', endpoint)
    return getattr(bound, '__self__', None) if getattr(bound, '__name__', None) == names[0] else None


def _unsafe_controller(kind, controller):
    if controller is None:
        return True
    _suffix, names = _CONTROLLER_PATHS[kind]
    for name in names:
        definitions = [(base, base.__dict__[name]) for base in type(controller).__mro__ if name in base.__dict__]
        if not definitions:
            return True
        for base, definition in definitions:
            function = getattr(definition, '__func__', definition)
            key = (base.__module__, base.__name__)
            if name not in _CONTROLLER_HOOKS.get(key, ()) or getattr(function, '__module__', None) != key[0]:
                return True
    return False


def _unsafe_paths(env, paths):
    allowed, rules = _allowed_modules(), _active_automation(env)
    push_configured = _web_push_configured(env)
    routing_env = request.env if request else env
    routing = routing_env['ir.http'].routing_map().bind('')
    for path in paths:
        kind, model, method = path
        name = f'{model}.{method}'
        if _unsafe_controller(kind, _controller_for_path(routing, kind, name)):
            yield name
            continue
        hooks = _path_hooks(path)
        origin_models = _PATHS[path][1]
        save = path == ('call_kw', 'crm.lead', 'web_save')
        effects = _hook_effects(env, hooks.copy(), origin_models, allowed, rules)
        base_unsafe = _unsafe_hook_effects(env, effects, push_configured)
        if base_unsafe:
            yield name
        if not save:
            continue
        intents = dict(_SAVE_INTENT_PATHS)
        if not base_unsafe:
            intents.update({('crm.lead', inverse): (f'field:{field}',) for field, inverse in _CONTACT_INVERSES.items()})
        notifies, enables_push = [], []
        for hook, suffixes in intents.items():
            effects = _hook_effects(env, [*hooks, hook], origin_models, allowed, rules)
            if _unsafe_hook_effects(env, effects, push_configured):
                yield from (f'{name}:{suffix}' for suffix in suffixes)
            elif not base_unsafe:
                can_notify, can_enable_push = effects
                if can_notify:
                    notifies.extend(suffixes)
                if can_enable_push:
                    enables_push.extend(suffixes)
        if notifies and enables_push:
            yield from (f'{name}:notifies:{suffix}' for suffix in notifies)
            yield from (f'{name}:enables_push:{suffix}' for suffix in enables_push)


def _save_intent_hooks(operation):
    ids, values = operation.args
    if not ids:
        values = values | _create_defaults(operation.env.context, values)
        yield _SAVE_CREATE_HOOK
    elif values.keys() & _TRACKED_TRANSITIONS:
        yield _SAVE_TRACKING_HOOK
    yield from (('crm.lead', _CONTACT_INVERSES[field]) for field in values.keys() & _CONTACT_INVERSES.keys())
    if values.get('user_id') and values['user_id'] != operation.env.uid:
        yield _SAVE_ASSIGNMENT_HOOK
    if len(ids) <= 1 and operation.env.context.get(PENDING_ATTACHMENTS_KEY):
        yield _SAVE_ATTACHMENT_HOOK


def _feedback_attachment_hooks(operation):
    if operation.kwargs.get('attachment_ids'):
        yield 'ir.attachment', 'write'
    activity, access = operation._feedback_target()
    if not access:
        return
    if access == 'unlink' or operation.env['ir.attachment'].sudo().search_count([
        ('res_model', '=', 'mail.activity'), ('res_id', 'in', activity.ids),
    ], limit=1):
        yield 'ir.attachment', 'write'
        yield 'ir.attachment', 'unlink'
        yield 'mail.message', 'write'


def _intent_hooks(operation):
    if operation.method == 'web_save':
        yield from _save_intent_hooks(operation)
    elif operation.kind == 'message_post':
        post = operation.args[1]
        if post.get('attachment_ids'):
            yield 'ir.attachment', 'write'
        if operation.intake == 'online' and _image_dataurl.search(post.get('body', '')):
            yield 'ir.attachment', 'create'
        if post.get('partner_emails') or post.get('partner_cc_emails'):
            yield 'res.partner', 'create'
    elif operation.kind == 'lost':
        if operation.env.context.get(PENDING_ATTACHMENTS_KEY):
            yield 'ir.attachment', 'write'
        if _image_dataurl.search(operation.args[2] or ''):
            yield 'ir.attachment', 'create'
    elif operation.method == 'action_feedback':
        yield from _feedback_attachment_hooks(operation)


def _unsafe_intent(operation):
    if _unsafe_controller(operation.path[0], getattr(operation.apply, '__self__', None)):
        return True
    env = operation.env
    hooks = _path_hooks(operation.path)
    hooks.extend(_intent_hooks(operation))
    return _unsafe_hooks(env, hooks, _PATHS[operation.path][1], _allowed_modules(), _active_automation(env))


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


def _owner_mismatch_message(env):
    return env._('Sign in as yourself to send these changes.')


def _require_internal(env, owner):
    if not env.user._is_internal() or owner != _owner(env):
        raise OfflineOwnerMismatch(_owner_mismatch_message(env))


def _readiness(env):
    [(count, latest)] = env['ir.access'].sudo().with_context(active_test=False)._read_group([], aggregates=['__count', 'write_date:max'])
    signature = (sorted(env.user._get_group_ids()), sorted(env.user._get_company_ids()), count, latest and latest.isoformat())
    secret = env['ir.config_parameter'].sudo().get_str('database.secret')
    return {
        'ready': _schema_ready(env),
        'registry_hash': _registry_hash(env),
        'v': _PROTOCOL_VERSION,
        'onchange_fields': _onchange_fields(env),
        'unsafe_paths': sorted(_unsafe_paths(env, _PATHS)),
        'access_signature': hmac(env(su=True), 'crm.offline.access', signature, secret=secret),
        'wrap_key': stdlib_hmac.digest(secret.encode(), f'crm.offline.queue:{_owner(env)}'.encode(), 'sha256').hex(),
    }


class OfflineOperationRefused(AccessError):
    """Carries a fixed disposition code, including for an already settled operation."""

    conceal_debug_traceback = True


class OfflineOwnerMismatch(AccessError):
    """Sending requires an internal session that matches the operation owner."""

    conceal_debug_traceback = True


class OfflineGuardUnavailable(UserError):
    """Resending requires a fresh readiness check."""

    conceal_debug_traceback = True


_OFFLINE_PREFIX = '/crm/offline/'
_METRICS_PATH = _OFFLINE_PREFIX + 'metrics'
_READY_PATH = _OFFLINE_PREFIX + 'ready'


def _reject_implicit_options():
    if request.httprequest.method == 'OPTIONS':
        abort(MethodNotAllowed(valid_methods=['POST']).get_response())


def _offline_log_path(path):
    if not isinstance(path, str) or not path.startswith(_OFFLINE_PREFIX):
        return None
    route, _, suffix = path.removeprefix(_OFFLINE_PREFIX).rstrip('/').partition('/')
    if route in ('lost', 'message_post', 'ready', 'metrics') and not suffix:
        return _OFFLINE_PREFIX + route
    if route in ('call_kw', 'call_button') and suffix:
        model, _, method = suffix.replace('/', '.').rpartition('.')
        if (route, model, method) in _PATHS and suffix in (f'{model}.{method}', f'{model}/{method}'):
            return _OFFLINE_PREFIX + route + '/' + suffix
        return _OFFLINE_PREFIX + route + '/<path>'
    return None


def _redact_metrics_access_log(record, method, version):
    method = method if method in ('GET', 'HEAD', 'POST', 'OPTIONS') else 'other'
    version = version if version in ('HTTP/1.0', 'HTTP/1.1') else 'HTTP/?'
    record.http_request_line = f'{method} {_METRICS_PATH} {version}'
    phase = record.msg.partition(' ')[0]
    prefix = f'{phase} ' if phase in ('[REQ]', '[100]', '[RES]') else ''
    record.msg = record.colored_message = (
        f'{prefix}"{record.http_request_line}" {record.http_response_status} {record.http_response_body} '
        f'{record.query_count} {record.query_time:.3f} {record.remaining_time:.3f} {record.cursor_mode}'
    )
    record.remote_addr = record.ident = '-'
    record.args = ()


def _filter_offline_access_log(record):
    method, _, rest = getattr(record, 'http_request_line', '').partition(' ')
    target, _, version = rest.partition(' ')
    path = _offline_log_path(unquote(target.partition('?')[0].partition('#')[0]))
    if path == _METRICS_PATH:
        _redact_metrics_access_log(record, method, version)
    elif path is not None:
        record.http_request_line = record.http_request_line.replace(target, path, 1)
        record.msg = record.msg.partition('\n')[0].replace(target, path, 1)
        record.colored_message = record.colored_message.partition('\n')[0].replace(target, path, 1)
    if path is not None:
        record.http_headers = ()
        record.exc_info = record.exc_text = record.stack_info = None
    return True


def _filter_offline_diagnostics(record):
    if record.name == 'odoo.http.server':
        return _filter_offline_access_log(record)
    if not request or _offline_log_path(request.httprequest.path) is None:
        return True
    if record.name in ('odoo.service.model', 'odoo.sql_db') and record.levelno <= logging.DEBUG:
        return False
    if record.name == 'odoo.service.model':
        return True
    if record.name == 'odoo.sql_db':
        record.msg = 'CRM offline database diagnostic'
    else:
        error_type = record.exc_info[0] if record.exc_info else type(record.msg) if isinstance(record.msg, Exception) else None
        record.msg = f'CRM offline request: {error_type.__name__}' if error_type else 'CRM offline request diagnostic'
    record.args = ()
    record.exc_info = record.exc_text = record.stack_info = None
    return True


for _native_logger in (
    'odoo.api', 'odoo.http', 'odoo.http.server', 'odoo.service.model', 'odoo.sql_db',
    'odoo.addons.base.models.ir_http', 'odoo.addons.base.models.ir_actions',
):
    logging.getLogger(_native_logger).addFilter(_filter_offline_diagnostics)


def _safe_rpc_arguments(exception):
    if isinstance(exception, OfflineOperationRefused):
        return [_guard_refusal_code(exception)]
    args = exception.args
    if len(args) != 1 or not isinstance(args[0], str):
        return []
    if type(exception) is OfflineGuardUnavailable and args[0] in (_NOT_READY, _CHANGED):
        return [args[0]]
    return []


def _offline_rpc_error(handle_error, exception):
    path = _offline_log_path(request.httprequest.path)
    reason = getattr(exception, '_crm_offline_rejection', None)
    target_error = None
    if path == _OFFLINE_PREFIX + 'message_post' and reason in ('target', 'note'):
        target_error, reason = NotFound, 'note'
    elif reason == 'target':
        target_error = AccessError
    error_type = target_error or type(exception)
    args = _safe_rpc_arguments(exception)
    if issubclass(error_type, NotFound):
        safe_error = NotFound('')
    elif isinstance(exception, SessionExpiredException):
        safe_error = SessionExpiredException()
    else:
        safe_error = Exception(*args)
    response = handle_error(request.dispatcher, safe_error)
    payload = response.get_json()
    name = f'{error_type.__module__}.{error_type.__name__}' if error_type.__module__ else error_type.__name__
    data = payload['error']['data']
    data.update(name=name, debug='', arguments=args, context={})
    if getattr(exception, '_crm_offline_native', False):
        data.update(message=str(exception), arguments=exception.args)
        if error_type is UnlinkBlockedError:
            context = getattr(exception, 'context', {})
            data['context'].update({key: context[key] for key in (
                'archivable', 'model_name', 'res_model', 'res_ids', 'blocked_ids',
            ) if key in context})
    if error_type is OfflineOwnerMismatch:
        data['message'] = _owner_mismatch_message(request.env)
    if reason in _DURABLE_REASONS:
        data['context']['crm_offline_rejection'] = reason
    elif isinstance(exception, OfflineOperationRefused) and getattr(exception, '_crm_offline_settled', None) is True:
        data['context']['crm_offline_settled'] = True
    if proof := getattr(exception, '_crm_offline_proof', None):
        data['context']['offline_refusal'] = dict(proof, code=target_error.__name__) if target_error else proof
    response.set_data(json.dumps(payload))
    if path == _READY_PATH:
        response.headers['Cache-Control'] = 'no-store'
    return response


def _offline_write_cursor(_controller, _rule, _args):
    # The router has selected the request dispatcher but has not authenticated yet.
    dispatcher = request.dispatcher
    dispatcher.handle_error = partial(_offline_rpc_error, type(dispatcher).handle_error)
    return False


class CrmOfflineDataSet(DataSet):

    @http.route('/crm/offline/call_kw/<path:path>', type='jsonrpc', auth='user', methods=['POST'], readonly=_offline_write_cursor)
    def offline_call_kw(self, model=None, method=None, args=None, kwargs=None, offline=None, path=None):
        _reject_implicit_options()
        return _guard('call_kw', model, method, args, kwargs, offline, self.call_kw)

    @http.route('/crm/offline/call_button/<path:path>', type='jsonrpc', auth='user', methods=['POST'], readonly=_offline_write_cursor)
    def offline_call_button(self, model=None, method=None, args=None, kwargs=None, offline=None, path=None):
        _reject_implicit_options()
        return _guard('call_button', model, method, args, kwargs, offline, self.call_button)

    @http.route('/crm/offline/lost', type='jsonrpc', auth='user', methods=['POST'], readonly=_offline_write_cursor)
    def offline_lost(self, lead_ids=None, lost_reason_id=False, lost_feedback=False, context=None, offline=None):
        _reject_implicit_options()
        return _guard('lost', 'crm.lead', 'action_set_lost', [lead_ids, lost_reason_id, lost_feedback],
                      {'context': context}, offline, self._apply_offline_lost)

    def _apply_offline_lost(self, model, method, args, kwargs):
        lead_ids, reason, feedback = args
        context = dict(kwargs['context'] or {}, active_model='crm.lead', active_ids=lead_ids, default_lead_ids=lead_ids)
        values = {'lost_reason_id': reason, 'lost_feedback': feedback}
        [wizard] = self.call_kw('crm.lead.lost', 'web_save', [[], values], {'context': context, 'specification': {}})
        saved = request.env['crm.lead.lost'].with_context(context).browse(wizard['id'])
        saved.fetch(['lead_ids'])
        # The relation cache includes leads that the recordset filters out.
        if set(saved._cache.get('lead_ids', ())) != set(lead_ids):
            raise OfflineOperationRefused(_STATE)
        return self.call_button('crm.lead.lost', 'action_lost_reason_apply', [[wizard['id']]], {'context': context})

    @http.route(_READY_PATH, type='jsonrpc', auth='user', methods=['POST'], readonly=_offline_write_cursor)
    def offline_ready(self, owner=None, menu_snapshot=False):
        request.future_response.headers.set('Cache-Control', 'no-store')
        _reject_implicit_options()
        env = request.env(su=False)
        _require_internal(env, owner)
        report = _readiness(env)
        if menu_snapshot is True:
            debug = request.session.debug
            report['menu_snapshot'] = {
                'owner': _owner(env),
                'debug': bool(debug),
                'menus': env['ir.ui.menu'].load_web_menus(debug),
            }
        return report


class CrmOfflineThreadController(ThreadController):

    @http.route('/crm/offline/message_post', type='jsonrpc', auth='user', methods=['POST'], readonly=_offline_write_cursor)
    def offline_message_post(self, thread_model=None, thread_id=None, post_data=None, offline=None, context=None, **kwargs):
        _reject_implicit_options()
        return _guard('message_post', thread_model, 'message_post', [thread_id, post_data],
                      dict(kwargs, context=context), offline, self._apply_offline_note)

    def _apply_offline_note(self, model, method, args, kwargs):
        env = request.env
        try:
            return self.mail_message_post(model, *args, **kwargs)
        finally:
            request.env = env


class CrmOfflineChatterController(WebclientController):

    def _process_request_loop(self, store, fetch_params):
        env = request.env(su=False)
        internal = env.user._is_internal()
        if internal:
            store._format_fields = partial(self._format_readable_chatter_fields, store._format_fields)
        super()._process_request_loop(store, fetch_params)
        if internal:
            store.as_dict = partial(_filter_crm_chatter_attachments, env, store.as_dict)

    @staticmethod
    def _format_readable_chatter_fields(format_fields, fields, records=None, fields_params=None):
        field_list = format_fields(fields, records, fields_params)
        if fields == '_store_thread_fields' and records._name == 'crm.lead':
            for field in field_list:
                if isinstance(field, Store.Many) and field.field_name == 'activities':
                    field.value = lambda thread, load=field.value: load(thread).sudo(False)._filtered_access('read')
        return field_list


class CrmOfflineController(http.Controller):

    @http.route(_METRICS_PATH, type='http', auth='bearer', bearer_scope='rpc', methods=['GET'], readonly=False)
    def offline_metrics(self):
        env = request.env(su=False)
        if not env.user.has_group('base.group_system'):
            raise Forbidden()
        ready = _schema_ready(env)
        samples = [('crm_offline_guard_ready', {}, int(ready))]
        if ready:
            try:
                samples.extend(env['crm.offline.operation']._get_offline_metric_samples())
            except UserError as exc:
                raise InternalServerError() from exc
        return request.make_response(_prometheus_text(samples), [
            ('Content-Type', 'text/plain; version=0.0.4; charset=utf-8'),
            ('Cache-Control', 'no-store'),
        ])

    @http.route('/crm/offline/service-worker.js', type='http', auth='public', methods=['GET'], readonly=True)
    def offline_service_worker(self):
        with file_open('web/static/src/service_worker.js', 'rb') as worker:
            return request.make_response(worker.read(), [
                ('Content-Type', 'text/javascript'),
                ('Service-Worker-Allowed', _CRM_WORKER_SCOPE),
            ])
