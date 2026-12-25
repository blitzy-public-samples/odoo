# Part of Odoo. See LICENSE file for full copyright and licensing details.

from datetime import UTC, datetime, timedelta
from itertools import groupby

from odoo import api, fields, models
from odoo.fields import Domain
from odoo.tools import SQL
from odoo.tools.sql import table_exists

_GC_BATCH_SIZE = 1000
_DELAY_QUANTILES = (0.5, 0.95, 0.99)
_OFFLINE_MODELS = {'crm.offline.operation', 'crm.offline.journal'}
_OFFLINE_ACCESS_XMLIDS = {'crm.access_crm_offline_operation_system', 'crm.access_crm_offline_journal_system'}


def _load_offline_access(self, data_list, update=False):
    access = self.env.registry['ir.access']
    if self.env.registry.ready or not self.env.is_superuser() or self.env.context.get('install_module') != 'crm':
        return super(access, self)._load_records(data_list, update)
    return self.browse().concat(
        super(access, self.with_context(mail_create_nolog=True) if offline else self)._load_records(list(rows), update)
        for offline, rows in groupby(data_list, key=lambda row: row.get('xml_id') in _OFFLINE_ACCESS_XMLIDS)
    )


@api.model
def _offline_utm_selection(self):
    selection = super(self.env.registry['utm.mixin'], self)._selection_target_model()
    return [(model, label) for model, label in selection if model not in _OFFLINE_MODELS]


@api.model
def _offline_filter_models(self):
    selection = super(self.env.registry['ir.filters'], self)._list_all_models()
    return [(model, label) for model, label in selection if model not in _OFFLINE_MODELS]


class CrmOfflineOperation(models.Model):
    _name = 'crm.offline.operation'
    _description = 'CRM Offline Operation'

    key = fields.Char('Operation Key', size=36)
    user_id = fields.Many2one('res.users', string='Owner', required=True, ondelete='cascade')
    journal = fields.Char(size=36)
    sequence = fields.Integer()
    fingerprint = fields.Char(size=64)
    route_kind = fields.Selection([
        ('call_kw', 'Model Call'),
        ('call_button', 'Button Call'),
        ('lost', 'Mark Lost'),
        ('message_post', 'Post Message'),
    ], string='Request Type')
    model_name = fields.Char('Model')
    method = fields.Char()
    outcome = fields.Selection([
        ('applied', 'Applied'),
        ('noop', 'No Change'),
        ('rejected', 'Rejected'),
    ])
    rejection_code = fields.Char()
    res_ids = fields.Json('Record IDs')
    applied_on_resend = fields.Boolean('Applied on Resend')
    client_time = fields.Datetime('Reported Time')
    duplicate_count = fields.Integer('Duplicate Answers', default=0)
    last_duplicate_date = fields.Datetime('Last Duplicate Answer')
    confirmed_date = fields.Datetime('Confirmed On')

    _key_unique = models.Constraint('UNIQUE(key)', 'This operation key already exists.')
    _owner_sequence_idx = models.Index('(user_id, journal, sequence)')
    _confirmed_date_idx = models.Index('(confirmed_date)')
    _create_date_idx = models.Index('(create_date)')

    def init(self):
        super().init()
        if not self.env.registry.ready and self.env.context.get('module') == 'crm':
            self.env.registry['ir.access']._load_records = _load_offline_access

    def _register_hook(self):
        super()._register_hook()
        access = self.env.registry['ir.access']
        if access.__dict__.get('_load_records') is _load_offline_access:
            del access._load_records
        self.env.registry['utm.mixin']._selection_target_model = _offline_utm_selection
        self.env.registry['ir.filters']._list_all_models = _offline_filter_models

    def _unregister_hook(self):
        utm = self.env.registry['utm.mixin']
        if utm.__dict__.get('_selection_target_model') is _offline_utm_selection:
            del utm._selection_target_model
        filters = self.env.registry['ir.filters']
        if filters.__dict__.get('_list_all_models') is _offline_filter_models:
            del filters._list_all_models
        super()._unregister_hook()

    @api.autovacuum
    def _gc_confirmed_operations(self):
        if not table_exists(self.env.cr, self._table):
            return 0, False
        cutoff = datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=24)
        expired = Domain.custom(to_sql=lambda table: SQL(
            '%s < %s AND (%s IS NULL OR %s < %s)', table['confirmed_date'], cutoff,
            table['last_duplicate_date'], table['last_duplicate_date'], cutoff,
        ))
        candidates = self.search(expired, order='confirmed_date', limit=_GC_BATCH_SIZE + 1)
        batch = candidates[:_GC_BATCH_SIZE]
        done = len(batch)
        batch.unlink()
        return done, len(candidates) > done

    def _offline_metric_window(self, field_name, cutoff):
        return Domain.custom(to_sql=lambda table: SQL('%s >= %s', table[field_name], cutoff))

    def _get_offline_metric_samples(self):
        """Return ledger metric samples with nearest-rank quantiles for reported delays."""
        now = datetime.now(UTC).replace(tzinfo=None)
        cutoff = now - timedelta(hours=24)
        recent = self._offline_metric_window('create_date', cutoff)
        applied = recent & Domain('outcome', 'in', ('applied', 'noop'))
        query = self._search(applied & Domain('applied_on_resend', '=', True))
        table = query.table
        delay = SQL('EXTRACT(EPOCH FROM (%s - %s))::double precision', table['create_date'], table['client_time'])
        [(resends, delays)] = self.env.execute_query(query.select(
            SQL('COUNT(*)'),
            SQL('percentile_disc(%s::double precision[]) WITHIN GROUP (ORDER BY %s)', list(_DELAY_QUANTILES), delay),
        ))
        [(unconfirmed_count, oldest)] = self._read_group(
            [('confirmed_date', '=', False)], aggregates=['__count', 'create_date:min'],
        )
        duplicate_operations = self.search_count(self._offline_metric_window('last_duplicate_date', cutoff))
        samples = [
            ('crm_offline_unconfirmed_operations', {}, unconfirmed_count),
            ('crm_offline_oldest_unconfirmed_seconds', {}, max(0, (now - oldest).total_seconds()) if oldest else 0),
            ('crm_offline_applied_on_resend_24h', {}, resends),
            ('crm_offline_operations_with_duplicates_24h', {}, duplicate_operations),
        ]
        applied_groups = self._read_group(applied, ['model_name', 'method'], ['__count'])
        samples.extend([
            ('crm_offline_applied_24h', {'model': model_name, 'method': method}, count)
            for model_name, method, count in applied_groups
        ] or [('crm_offline_applied_24h', {}, 0)])
        rejected_groups = self._read_group(recent & Domain('outcome', '=', 'rejected'), ['rejection_code'], ['__count'])
        samples.extend([
            ('crm_offline_rejected_24h', {'code': code}, count) for code, count in rejected_groups
        ] or [('crm_offline_rejected_24h', {}, 0)])
        samples.extend(
            ('crm_offline_reported_delay_seconds', {'quantile': str(quantile)}, delays[index] if delays else 'NaN')
            for index, quantile in enumerate(_DELAY_QUANTILES)
        )
        return samples
