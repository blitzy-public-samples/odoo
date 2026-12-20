# Part of Odoo. See LICENSE file for full copyright and licensing details.

from datetime import UTC, datetime, timedelta

from odoo import api, fields, models
from odoo.tools.sql import table_exists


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

    @api.autovacuum
    def _gc_confirmed_operations(self):
        if table_exists(self.env.cr, self._table):
            cutoff = fields.Datetime.now() - timedelta(hours=24)
            self.search([('confirmed_date', '<', cutoff)]).unlink()

    def _get_offline_metric_samples(self):
        """Return ledger metric samples with nearest-rank quantiles for reported delays."""
        cutoff = fields.Datetime.now() - timedelta(hours=24)
        recent = [('create_date', '>=', cutoff)]
        applied = recent + [('outcome', 'in', ('applied', 'noop'))]
        resends = self.search_fetch(applied + [('applied_on_resend', '=', True)], ['create_date', 'client_time'])
        [(unconfirmed_count, oldest)] = self._read_group(
            [('confirmed_date', '=', False)], aggregates=['__count', 'create_date:min'],
        )
        duplicate_operations = self.search_count([('last_duplicate_date', '>=', cutoff)])
        now = datetime.now(UTC).replace(tzinfo=None)
        samples = [
            ('crm_offline_unconfirmed_operations', {}, unconfirmed_count),
            ('crm_offline_oldest_unconfirmed_seconds', {}, max(0, (now - oldest).total_seconds()) if oldest else 0),
            ('crm_offline_applied_on_resend_24h', {}, len(resends)),
            ('crm_offline_operations_with_duplicates_24h', {}, duplicate_operations),
        ]
        samples.extend(
            ('crm_offline_applied_24h', {'model': model_name, 'method': method}, count)
            for model_name, method, count in self._read_group(applied, ['model_name', 'method'], ['__count'])
        )
        samples.extend(
            ('crm_offline_rejected_24h', {'code': code}, count)
            for code, count in self._read_group(recent + [('outcome', '=', 'rejected')], ['rejection_code'], ['__count'])
        )
        delays = sorted((op.create_date - op.client_time).total_seconds() for op in resends if op.client_time)
        if delays:
            samples.extend(
                ('crm_offline_reported_delay_seconds', {'quantile': str(percentile / 100)},
                 delays[(len(delays) * percentile - 1) // 100])
                for percentile in (50, 95, 99)
            )
        return samples
