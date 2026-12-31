# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo import fields, models


class CrmOfflineJournal(models.Model):
    _name = 'crm.offline.journal'
    _description = 'CRM Offline Journal'

    journal = fields.Char(size=36, required=True)
    user_id = fields.Many2one('res.users', required=True, ondelete='cascade')
    settled_through = fields.Integer(default=0)

    _journal_unique = models.Constraint(
        'UNIQUE(journal)',
        'The offline journal ID must be unique.',
    )
