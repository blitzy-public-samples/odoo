# Part of Odoo. See LICENSE file for full copyright and licensing details.

import hashlib
import json
import re
import subprocess
from collections import Counter
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlencode

if __name__ == '__main__':
    import sys

    options = 'For gate options, run:\n  python addons/crm/tests/offline_gate/run_gate.py --help'
    if sys.argv[1:] == ['--help']:
        sys.stdout.write(f'usage: python addons/crm/tests/offline_gate/upgrade_check.py --help\n\n{options}\n')
        raise SystemExit(0)
    raise SystemExit(f'upgrade_check.py cannot run the gate directly.\n{options}')

from cdp_client import DevToolsError
from fixtures import PIN
from parity import apply_masks, derive_aa_masks
from psycopg2 import Error as PostgresError

_OPERATION = 'crm_offline_operation'
_JOURNAL = 'crm_offline_journal'
_MODELS = {_OPERATION: 'CRM Offline Operation', _JOURNAL: 'CRM Offline Journal'}
_CHAR = 'character varying'
_DATETIME = 'timestamp without time zone'
_AUDIT_USERS = {'create_uid': ('integer', 'Created by'), 'write_uid': ('integer', 'Last Updated by')}
_AUDIT_DATES = {'create_date': (_DATETIME, 'Created on'), 'write_date': (_DATETIME, 'Last Updated on')}
_COLUMNS = {
    _OPERATION: {
        'id': ('integer', None),
        'user_id': ('integer', 'Owner'),
        'sequence': ('integer', 'Sequence'),
        'duplicate_count': ('integer', 'Duplicate Answers'),
        **_AUDIT_USERS,
        'key': (f'{_CHAR}(36)', 'Operation Key'),
        'journal': (f'{_CHAR}(36)', 'Journal'),
        'fingerprint': (f'{_CHAR}(64)', 'Fingerprint'),
        'route_kind': (_CHAR, 'Request Type'),
        'model_name': (_CHAR, 'Model'),
        'method': (_CHAR, 'Method'),
        'outcome': (_CHAR, 'Outcome'),
        'rejection_code': (_CHAR, 'Rejection Code'),
        'res_ids': ('jsonb', 'Record IDs'),
        'applied_on_resend': ('boolean', 'Applied on Resend'),
        'client_time': (_DATETIME, 'Reported Time'),
        'last_duplicate_date': (_DATETIME, 'Last Duplicate Answer'),
        'confirmed_date': (_DATETIME, 'Confirmed On'),
        **_AUDIT_DATES,
    },
    _JOURNAL: {
        'id': ('integer', None),
        'user_id': ('integer', 'User'),
        'settled_through': ('integer', 'Settled Through'),
        **_AUDIT_USERS,
        'journal': (f'{_CHAR}(36)', 'Journal'),
        **_AUDIT_DATES,
    },
}
_UNIQUE = {_OPERATION: 'key', _JOURNAL: 'journal'}
_INDEXES = {'owner_sequence_idx': 'user_id, journal, sequence',
            'confirmed_date_idx': 'confirmed_date', 'create_date_idx': 'create_date'}
_FKS = {'user_id': 'CASCADE', 'create_uid': 'SET NULL', 'write_uid': 'SET NULL'}
_CHOICES = {
    'route_kind': {'call_kw': 'Model Call', 'call_button': 'Button Call', 'lost': 'Mark Lost', 'message_post': 'Post Message'},
    'outcome': {'applied': 'Applied', 'noop': 'No Change', 'rejected': 'Rejected'},
}
_METADATA = ('ir_model', 'ir_model_fields', 'ir_model_fields_selection', 'ir_model_constraint', 'ir_model_data', 'ir_access')
_PRESETS = ('crm', 'dependents')
_CHECKS = ('upgrade', 'data', 'relationships', 'filestore', 'schema', 'metadata', 'smoke')
_UPGRADE_TIMEOUT = 300
_HEADER = re.compile(r'^--\n-- Name: (.+); Type: (.+); Schema: (.+); Owner: (.*)\n--\n', re.MULTILINE)
_LOG = re.compile(r'^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[,\.]\d+ \d+ (\w+) \S+ (.*)$')
_STAMP = re.compile(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?')
_SIGNAL_TIMES = {'orm_signaling_' + name: {'date'}
                 for name in ('registry', 'default', 'assets', 'stable', 'templates', 'routing', 'groups')}
_CLOCK_COLUMNS = _SIGNAL_TIMES | {'ir_cron_trigger': {'call_at'}}
_VACUUM_DELAY = timedelta(minutes=1)
_LOST_FORM_OPENING = re.compile(r'^(\s*<form string="[^"]*")>')
_LOST_FORM_CLASS = 'crm_lead_lost_form'


def _write(directory, name, result):
    with (directory / name).open('x', encoding='utf-8') as stream:
        json.dump(result, stream, sort_keys=True, indent=2)
        stream.write('\n')


def _check(ok, **details):
    return {'verdict': 'passed' if ok else 'failed', **details}


def _verdict(checks):
    verdicts = {item['verdict'] for item in checks}
    for verdict in ('failed', 'not run', 'skipped', 'unverified'):
        if verdict in verdicts:
            return verdict
    return 'passed'


def _canonical(value):
    if isinstance(value, dict):
        return '{' + ','.join(f'{json.dumps(key)}:{_canonical(value[key])}' for key in sorted(value)) + '}'
    if isinstance(value, (list, tuple)):
        return '[' + ','.join(map(_canonical, value)) + ']'
    if isinstance(value, Decimal):
        return str(value)
    return json.dumps(value, ensure_ascii=True, separators=(',', ':'))


def _row_checksums(rows):
    digest = hashlib.sha256()
    for row in rows:
        digest.update(_canonical(row).encode() + b'\n')
    return {'rows': len(rows), 'sha256': digest.hexdigest()}


def _in_window(value, window):
    return isinstance(value, str) and _STAMP.fullmatch(value) and (not window or window[0] <= value <= window[1])


def _different_columns(left, right):
    if [row.get('id') for row in left] != [row.get('id') for row in right] or any('id' not in row for row in left):
        return {}
    return dict(Counter(column for a, b in zip(left, right) for column in a.keys() | b.keys()
                        if column not in a or column not in b or _canonical(a[column]) != _canonical(b[column])))


def _compare_rows(left, control, branch, *, table=None, windows=(None, None, None), vacuum_cron_id=None):
    masks = {}
    ids = [row.get('id') for row in left]
    timestamp_columns = {'create_date', 'write_date'} | _CLOCK_COLUMNS.get(table, set())

    def in_window(row, column, window):
        if (window and column == 'call_at' and table == 'ir_cron_trigger'
                and vacuum_cron_id is not None and row.get('cron_id') == vacuum_cron_id):
            window = tuple((datetime.fromisoformat(edge) + _VACUUM_DELAY).isoformat() for edge in window)
        return _in_window(row.get(column), window)

    if ids and None not in ids and len(ids) == len(set(ids)) and ids == [row.get('id') for row in control]:
        masks = {path: marker for path, marker in derive_aa_masks(left, control).items()
                 if len(path) == 2 and path[1] in timestamp_columns and
                 all(in_window(rows[path[0]], path[1], window) for rows, window in zip((left, control), windows))}
    mask_by_id = {(ids[index], column): marker for (index, column), marker in masks.items()}
    sums, normalized = [], []
    for rows, window in zip((left, control, branch), windows):
        projected = {(index, column): mask_by_id[row.get('id'), column] for index, row in enumerate(rows)
                     for column in sorted(timestamp_columns) if (row.get('id'), column) in mask_by_id
                     and in_window(row, column, window)}
        masked = apply_masks(rows, projected)
        for position in projected:
            index, column = position
            masked[index][column] = None
        normalized.append(masked)
        sums.append(_row_checksums(masked) | {'masked': len(projected), 'mask_positions': _row_checksums(tuple(projected))['sha256']})
    matched = sums[0] == sums[1] == sums[2]
    return _check(matched, checksums=sums, masks=[{'id': record, 'column': column} for record, column in sorted(mask_by_id)],
                  **({} if matched else {'control_columns': _different_columns(*normalized[:2]),
                                         'branch_columns': _different_columns(normalized[0], normalized[2])}))


def _lost_wizard_change(arms, view_id):
    left, control, branch = arms
    before, other, after = (next((row['arch_db'] for row in rows if row['id'] == view_id), None) for rows in arms)
    if not before or before != other:
        return arms, False
    expected = {lang: _LOST_FORM_OPENING.sub(rf'\1 js_class="{_LOST_FORM_CLASS}">', arch, count=1)
                for lang, arch in before.items()}
    if after != expected or any(before[lang] == arch for lang, arch in expected.items()):
        return arms, False
    return (left, control, [dict(row, arch_db=before) if row['id'] == view_id else row for row in branch]), True


def _data(observers, checksums, windows, *, vacuum_cron_id, lost_view_id):
    left, control, branch = checksums
    tables = set(left) - set(_METADATA)
    missing = sorted((set(left) - set(control)) | (set(left) - set(branch)))
    unexpected = sorted((set(control) - set(left)) | (set(branch) - set(left) - _MODELS.keys()))
    comparisons = {}
    for table in sorted(tables & control.keys() & branch.keys()):
        values = [sample[table] for sample in checksums]
        if table != 'ir_ui_view' and values[0] == values[1] == values[2]:
            comparisons[table] = _check(True, checksums=values, masks=[])
        elif len({value['rows'] for value in values}) != 1:
            comparisons[table] = _check(False, checksums=values, masks=[])
        else:
            rows = [observer.table_rows(table, limit=value['rows']) for observer, value in zip(observers, values)]
            if table == 'ir_ui_view':
                rows, verified = _lost_wizard_change(rows, lost_view_id)
            result = comparisons[table] = _compare_rows(*rows, table=table, windows=windows, vacuum_cron_id=vacuum_cron_id)
            if table == 'ir_ui_view':
                result['lost_wizard'] = _check(verified, id=lost_view_id, js_class=_LOST_FORM_CLASS)
                if not verified:
                    result['verdict'] = 'failed'
    changed = [table for table, result in comparisons.items() if result['verdict'] != 'passed']
    populated = [table for table in sorted(_MODELS.keys() & branch.keys()) if branch[table]['rows']]
    return _check(bool(comparisons) and not (changed or missing or unexpected or populated),
                  tables=comparisons, changed=changed, missing=missing, unexpected=unexpected, nonempty_new=populated)


def _constraints(table):
    unique = _UNIQUE[table]
    return {f'{table}_pkey': ('p', 'PRIMARY KEY (id)'),
            f'{table}_{unique}_unique': ('u', f'UNIQUE ({unique})'),
            **{f'{table}_{field}_fkey': ('f', f'FOREIGN KEY ({field}) REFERENCES public.res_users(id) ON DELETE {delete}')
               for field, delete in _FKS.items()}}


def _indexes(table):
    return {name: ((f'CREATE UNIQUE INDEX {name} ON public.{table} USING btree '
                   f'({"id" if kind == "p" else _UNIQUE[table]})'), name, None)
            for name, (kind, _) in _constraints(table).items() if kind in ('p', 'u')} | {
        f'{table}_{name}': (f'CREATE INDEX {table}_{name} ON public.{table} USING btree ({columns})',
                            None, f'INDEX ({columns})')
        for name, columns in (_INDEXES.items() if table == _OPERATION else ())
    }


def _required_columns(table):
    return {'id', 'user_id', 'journal'} if table == _JOURNAL else {'id', 'user_id'}


def _new_catalog(table):
    sequence = f'{table}_id_seq'
    required = _required_columns(table)
    unique = _UNIQUE[table]
    return {
        'tables': {(table,): {'kind': 'r', 'comment': _MODELS[table]}},
        'columns': {
            (table, name): {'type': kind, 'not_null': name in required, 'position': position,
                            'default': f"nextval('public.{sequence}'::regclass)" if name == 'id' else None,
                            'identity': '', 'generated': '', 'comment': label}
            for position, (name, (kind, label)) in enumerate(_COLUMNS[table].items(), start=1)
        },
        'constraints': {
            (table, name): {'type': kind, 'definition': definition, 'validated': True,
                            'comment': f'UNIQUE({unique})' if kind == 'u' else None}
            for name, (kind, definition) in _constraints(table).items()
        },
        'indexes': {
            (table, name): {'definition': definition, 'constraint': constraint, 'comment': comment, 'valid': True}
            for name, (definition, constraint, comment) in _indexes(table).items()
        },
        'sequences': {(sequence,): {'type': 'integer', 'start_value': 1, 'min_value': 1, 'max_value': 2147483647,
                                    'increment_by': 1, 'cycle': False, 'cache_size': 1, 'comment': None}},
    }


def _catalog_objects(catalog):
    return {kind: {(row['table'], row['name']) if 'table' in row else (row['name'],):
                   {key: value for key, value in row.items() if key not in ('table', 'name')}
                   for row in rows} for kind, rows in catalog.items()}


def _catalog_differences(expected, actual):
    return {kind: sorted(name for name in rows.keys() | actual[kind].keys() if rows.get(name) != actual[kind].get(name))
            for kind, rows in expected.items()}


def _dump_sections(text):
    parts = _HEADER.split(text)
    header = re.sub(r'^\\(?:un)?restrict \w+$', '', parts[0], flags=re.MULTILINE).strip()
    result = Counter({(('', 'HEADER', '', ''), header): 1})
    for start in range(1, len(parts), 5):
        name, kind, schema, owner, body = parts[start:start + 5]
        body = re.sub(r'\n--\n-- PostgreSQL database dump complete\n--\s*(?:\\unrestrict \w+)?\s*$', '', body)
        result[(name, kind, schema, owner), body.strip()] += 1
    return result


def _dump_additions(owner):
    sections = {}
    role = owner if re.fullmatch(r'[a-z_][a-z_0-9]*', owner) else '"' + owner.replace('"', '""') + '"'
    for table, description in _MODELS.items():
        relation = f'public.{table}'
        sequence = f'{table}_id_seq'
        full_sequence = f'public.{sequence}'
        required = _required_columns(table)
        definitions = ',\n'.join(f'    {name} {kind}' + (' NOT NULL' if name in required else '')
                                  for name, (kind, _) in _COLUMNS[table].items())
        sections[table, 'TABLE'] = f'CREATE TABLE {relation} (\n{definitions}\n);\n\n\nALTER TABLE {relation} OWNER TO {role};'
        sections[sequence, 'SEQUENCE'] = (f'CREATE SEQUENCE {full_sequence}\n    AS integer\n    START WITH 1\n'
                                         '    INCREMENT BY 1\n    NO MINVALUE\n    NO MAXVALUE\n    CACHE 1;\n\n\n'
                                         f'ALTER SEQUENCE {full_sequence} OWNER TO {role};')
        sections[sequence, 'SEQUENCE OWNED BY'] = f'ALTER SEQUENCE {full_sequence} OWNED BY {relation}.id;'
        sections[f'{table} id', 'DEFAULT'] = (f'ALTER TABLE ONLY {relation} ALTER COLUMN id '
                                              f"SET DEFAULT nextval('{full_sequence}'::regclass);")
        comments = {f'TABLE {table}': (f'TABLE {relation}', description)}
        comments.update({f'COLUMN {table}.{name}': (f'COLUMN {relation}.{name}', label)
                         for name, (_, label) in _COLUMNS[table].items() if label is not None})
        unique = _UNIQUE[table]
        key = f'{table}_{unique}_unique'
        comments[f'CONSTRAINT {key} ON {table}'] = (f'CONSTRAINT {key} ON {relation}', f'UNIQUE({unique})')
        for name, (kind, definition) in _constraints(table).items():
            sections[f'{table} {name}', 'FK CONSTRAINT' if kind == 'f' else 'CONSTRAINT'] = (
                f'ALTER TABLE ONLY {relation}\n    ADD CONSTRAINT {name} {definition};')
        for name, (definition, constraint, comment) in _indexes(table).items():
            if not constraint:
                sections[name, 'INDEX'] = f'{definition};'
                comments[f'INDEX {name}'] = (f'INDEX public.{name}', comment)
        for name, (target, text) in comments.items():
            escaped = text.replace("'", "''")
            sections[name, 'COMMENT'] = f"COMMENT ON {target} IS '{escaped}';"
    return Counter({((name, kind, 'public', owner), text): 1 for (name, kind), text in sections.items()})


def _schema(dumps, catalogs):
    left, control, branch = map(_dump_sections, dumps)
    owner = next((header[3] for header, _ in left if header[:3] == ('crm_lead', 'TABLE', 'public')), '')
    added = branch - left
    expected = _dump_additions(owner)
    missing = [list(header) for header, _ in (left - branch)]
    extra = [list(header) for header, _ in (added - expected)]
    absent = [list(header) for header, _ in (expected - added)]
    baseline_catalog, control_catalog, branch_catalog = map(_catalog_objects, catalogs)
    operation_catalog = _new_catalog(_OPERATION)
    journal_catalog = _new_catalog(_JOURNAL)
    expected_catalog = {kind: rows | operation_catalog[kind] | journal_catalog[kind]
                        for kind, rows in baseline_catalog.items()}
    mismatches = {'control': _catalog_differences(baseline_catalog, control_catalog),
                  'branch': _catalog_differences(expected_catalog, branch_catalog)}
    objects = {table: {
        'table': (table,) not in mismatches['branch']['tables'],
        'sequence': (f'{table}_id_seq',) not in mismatches['branch']['sequences'],
        **{kind: not any(parent == table for parent, _ in mismatches['branch'][kind])
           for kind in ('columns', 'constraints', 'indexes')},
    } for table in _MODELS}
    control_match = left == control and not any(mismatches['control'].values())
    return _check(bool(owner) and control_match and not (missing or extra or absent) and
                  not any(mismatches['branch'].values()), control_match=control_match,
                  missing=sorted(missing), unexpected=sorted(extra), missing_additions=sorted(absent),
                  additions=sorted({header for header, _ in added}), catalog=objects, catalog_mismatches=mismatches)


def _registry_rows(observers, checksums):
    return [{table: instance.table_rows(table, limit=counts[table]['rows']) for table in _METADATA}
            for instance, counts in zip(observers, checksums)]


_REFLECTED_MODEL_INFO = (
    'Main super-class for regular database-persisted Odoo models.\n\n'
    'Odoo models are created by inheriting from this class::\n\n'
    '    class ResUsers(Model):\n        ...\n\n'
    'The system will later instantiate the class once per database (on\n'
    "which the class' module is installed).\n"
)
_REFLECTION_CLOCKS = ('create_date', 'write_date')
_REFLECTION_UNLOGGED = dict.fromkeys((*_REFLECTION_CLOCKS, 'create_uid', 'write_uid'))
_REFLECTED_FIELD_DEFAULTS = _REFLECTION_UNLOGGED | dict.fromkeys((
    'column1', 'column2', 'compute', 'currency_field', 'depends', 'domain', 'group_expand', 'help', 'index',
    'related', 'related_field_id', 'relation_field', 'relation_field_id', 'relation_model_field', 'relation_table',
    'sanitize', 'sanitize_attributes', 'sanitize_form', 'sanitize_overridable', 'sanitize_style', 'sanitize_tags',
    'strip_classes', 'strip_style', 'tracking', 'translate',
))
_REFLECTED_FIELD_TYPES = {
    'id': 'integer', 'sequence': 'integer', 'duplicate_count': 'integer', 'settled_through': 'integer',
    'user_id': 'many2one', 'create_uid': 'many2one', 'write_uid': 'many2one',
    'create_date': 'datetime', 'write_date': 'datetime', 'client_time': 'datetime',
    'last_duplicate_date': 'datetime', 'confirmed_date': 'datetime',
    'route_kind': 'selection', 'outcome': 'selection', 'res_ids': 'json', 'applied_on_resend': 'boolean',
}
_REFLECTED_CONSTRAINT_MESSAGES = {
    _OPERATION: 'This operation key already exists.',
    _JOURNAL: 'The offline journal ID must be unique.',
}


def _reflected_fields(table, model, model_id):
    columns = _COLUMNS[table] | {'display_name': (_CHAR, 'Display Name')}
    return {
        name: _REFLECTED_FIELD_DEFAULTS | {
            'name': name, 'model': model, 'model_id': model_id, 'state': 'base',
            'field_description': {'en_US': label or 'ID'}, 'ttype': _REFLECTED_FIELD_TYPES.get(name, 'char'),
            'size': int(sql_type[len(_CHAR) + 1:-1]) if sql_type.startswith(f'{_CHAR}(') else None,
            'required': name == 'user_id' or (table == _JOURNAL and name == 'journal'),
            'relation': 'res.users' if name in _FKS else None,
            'on_delete': _FKS[name].lower() if name in _FKS else None,
            'readonly': name in {'id', 'display_name'} or name in _AUDIT_USERS or name in _AUDIT_DATES,
            'store': name != 'display_name', 'copied': name != 'display_name',
            'selectable': True, 'company_dependent': False,
        }
        for name, (sql_type, label) in columns.items()
    }


def _reflected_constraints(table, model_id, module_id):
    unique = _UNIQUE[table]
    objects = {f'{unique}_unique': ('u', f'UNIQUE({unique})', _REFLECTED_CONSTRAINT_MESSAGES[table])}
    if table == _OPERATION:
        objects.update({name: ('i', f'INDEX ({columns})', None) for name, columns in _INDEXES.items()})
    objects.update({f'{field}_fkey': ('f', None, None) for field in _FKS})
    return {
        f'{table}_{name}': {'name': f'{table}_{name}', 'model': model_id, 'module': module_id, 'type': kind,
                           'definition': definition, 'message': {'en_US': message}, 'create_uid': 1, 'write_uid': 1}
        for name, (kind, definition, message) in objects.items()
    }


def _match_reflection(rows, expected, *, key=lambda row: row['name'], clocked=False, optional=None, window=None):
    matched = {}
    for row in rows:
        name = key(row)
        if name not in expected:
            continue
        attributes = {column: value for column, value in row.items() if column != 'id'}
        if clocked and not all(_in_window(attributes.pop(column, None), window) for column in _REFLECTION_CLOCKS):
            continue
        wanted = expected[name] | {column: value for column, value in (optional or {}).items() if column in attributes}
        if _canonical(attributes) == _canonical(wanted):
            matched[name] = row['id']
    return len(matched) == len(rows) == len(expected), matched


def _model_additions(table, new, group_id, module_id, *, window=None):
    model = table.replace('_', '.')
    models = [row for row in new['ir_model'] if row['model'] == model]
    if len(models) != 1:
        return {'model': False}, {}
    model_id = models[0]['id']
    checked, ids = {}, {}

    def compare(check, kind, rows, expected, **options):
        checked[check], matched = _match_reflection(rows, expected, window=window, **options)
        ids[kind] = set(matched.values())
        return matched

    model_row = _REFLECTION_UNLOGGED | {
        'model': model, 'state': 'base', 'name': {'en_US': _MODELS[table]}, 'order': 'id', 'fold_name': 'fold',
        'info': _REFLECTED_MODEL_INFO, 'explanation': 'false', 'abstract': False, 'transient': False,
        'is_mail_thread': False, 'is_mail_activity': False, 'is_mail_blacklist': False,
    }
    model_ids = compare('model', 'ir_model', models, {model: model_row}, key=lambda row: row['model'],
                        optional=dict.fromkeys(('website_form_access', 'website_form_default_field_id',
                                                'website_form_label', 'website_form_key')))
    fields = [row for row in new['ir_model_fields'] if row['model_id'] == model_id]
    field_ids = compare('fields', 'ir_model_fields', fields, _reflected_fields(table, model, model_id),
                        optional={'website_form_blacklisted': True})
    field_names = {row['id']: row['name'] for row in fields}
    choice_rows = [row for row in new['ir_model_fields_selection'] if row['field_id'] in field_names]
    choices = {
        (field_ids[field], value): _REFLECTION_UNLOGGED | {
            'field_id': field_ids[field], 'value': value, 'name': {'en_US': label}, 'sequence': position,
        }
        for field, values in (_CHOICES.items() if table == _OPERATION else ()) if field in field_ids
        for position, (value, label) in enumerate(values.items())
    }
    choice_ids = compare('selections', 'ir_model_fields_selection', choice_rows, choices,
                         key=lambda row: (row['field_id'], row['value']))
    constraints = [row for row in new['ir_model_constraint'] if row['model'] == model_id]
    expected_constraints = _reflected_constraints(table, model_id, module_id)
    constraint_ids = compare('constraints', 'ir_model_constraint', constraints, expected_constraints, clocked=True)
    grants = [row for row in new['ir_access'] if row['model_id'] == model_id]
    access_name = f'{model} system'
    access = {access_name: {'name': access_name, 'model_id': model_id, 'group_id': group_id, 'active': True,
                            'operation': 'r', 'domain': None, 'note': None, 'create_uid': 1, 'write_uid': 1}}
    grant_ids = compare('access', 'ir_access', grants, access if group_id is not None else {}, clocked=True)
    checked['access'] &= group_id is not None

    targets = {f'model_{table}': ('ir.model', model_ids[model])} if model in model_ids else {}
    targets.update({f'field_{table}__{name}': ('ir.model.fields', record) for name, record in field_ids.items()})
    targets.update({f'constraint_{name}': ('ir.model.constraint', record) for name, record in constraint_ids.items()
                    if expected_constraints[name]['type'] != 'f'})
    targets.update({f'selection__{table}__{field_names[field]}__{value}': ('ir.model.fields.selection', record)
                    for (field, value), record in choice_ids.items()})
    if access_name in grant_ids:
        targets[f'access_{table}_system'] = ('ir.access', grant_ids[access_name])
    xmlids = {name: {'name': name, 'module': 'crm', 'noupdate': False, 'model': kind, 'res_id': record,
                     'create_uid': None, 'write_uid': None}
              for name, (kind, record) in targets.items()}
    rows = [row for row in new['ir_model_data'] if row['module'] == 'crm' and row['name'] in targets]
    compare('xmlids', 'ir_model_data', rows, xmlids, clocked=True)
    return checked, ids


def _metadata(rows, module_id, *, windows=(None, None, None)):
    left, control, branch = rows
    group_id = next((row['res_id'] for row in left['ir_model_data']
                     if (row['module'], row['name'], row['model']) == ('base', 'group_system', 'res.groups')), None)
    live_ids = {table: {row['id'] for row in left[table]} for table in _METADATA}
    new = {table: [row for row in branch[table] if row['id'] not in live_ids[table]] for table in _METADATA}
    mapping, allowed = {}, {table: set() for table in _METADATA}
    for table in _MODELS:
        checks, ids = _model_additions(table, new, group_id, module_id, window=windows[2])
        mapping[table.replace('_', '.')] = {'checks': checks, 'row_ids': {kind: sorted(values) for kind, values in ids.items()}}
        for kind, values in ids.items():
            allowed[kind].update(values)
    existing = {table: _compare_rows(left[table], control[table],
                                      [row for row in branch[table] if row['id'] not in allowed[table]], windows=windows)
                for table in _METADATA}
    extras = {table: sorted({row['id'] for row in additions} - allowed[table]) for table, additions in new.items()}
    return _check(all(all(model['checks'].values()) for model in mapping.values()) and not any(extras.values()) and
                  _verdict(existing.values()) == 'passed', existing=existing, models=mapping, unexpected=extras)


def _relationships(foreign_keys, checksums, fields):
    expected = {name for table in _MODELS for name, (kind, _) in _constraints(table).items() if kind == 'f'}
    inventories = [{(item['child'], item['name']): item for item in keys} for keys in foreign_keys]
    left, control, branch = inventories
    unchanged = left == control == {key: item for key, item in branch.items() if key[0] not in _MODELS}
    clean = all(all(item['validated'] and not item['orphans'] for item in keys) and bool(keys) for keys in foreign_keys)
    added = {key[1] for key in branch if key[0] in _MODELS}
    relations = {row['relation_table'] for row in fields if row['ttype'] == 'many2many' and row['store']}
    links = {table: [sample.get(table) for sample in checksums] for table in sorted(relations)}
    changed = [table for table, snapshots in links.items() if None in snapshots or not snapshots[0] == snapshots[1] == snapshots[2]]
    return _check(clean and unchanged and added == expected and bool(links) and not changed,
                  foreign_keys=foreign_keys, existing_keys_match=unchanged, expected_new_keys=sorted(expected),
                  many2many=links, changed_many2many=changed)


def _filestore(root, attachments):
    root = root.resolve(strict=True)
    paths, problems = {}, []
    for path in sorted(root.rglob('*')):
        name = path.relative_to(root).as_posix()
        if path.is_symlink():
            problems.append(f'Unexpected symlink: {name}')
        elif path.is_file():
            with path.open('rb') as stream:
                paths[name] = {'sha256': hashlib.file_digest(stream, 'sha256').hexdigest(), 'size': path.stat().st_size}
    references = {}
    verified = {}
    for row in attachments:
        name, checksum, size = row['store_fname'], row['checksum'], row['file_size']
        references[str(row['id'])] = [name, checksum, size]
        if not name:
            continue
        if name not in paths:
            problems.append(f'Attachment {row["id"]} references a missing file.')
            continue
        if name not in verified:
            with (root / name).open('rb') as stream:
                verified[name] = hashlib.file_digest(stream, 'sha1').hexdigest()
        if verified[name] != checksum or paths[name]['size'] != size:
            problems.append(f'Attachment {row["id"]} does not match its file.')
    return {'files': paths, 'references': references, 'problems': problems}


def _compare_filestores(snapshots):
    left, control, branch = snapshots
    return _check(left == control == branch and not any(item['problems'] for item in snapshots),
                  counts=[{'files': len(item['files']), 'references': len(item['references'])} for item in snapshots],
                  problems=[item['problems'] for item in snapshots],
                  changed_files=sorted(key for key in left['files'].keys() | branch['files'].keys()
                                       if left['files'].get(key) != branch['files'].get(key)),
                  changed_references=sorted(key for key in left['references'].keys() | branch['references'].keys()
                                            if left['references'].get(key) != branch['references'].get(key)),
                  control_match=left == control)


def _log_errors(path, source):
    entries, active = Counter(), []
    for line in path.read_text(encoding='utf-8', errors='replace').splitlines():
        if record := _LOG.match(line):
            if active:
                entries[tuple(active)] += 1
            active = [record[1], record[2].replace(str(source), '<source>')] if record[1] in ('ERROR', 'CRITICAL') else []
        elif active:
            active.append(line.replace(str(source), '<source>'))
    if active:
        entries[tuple(active)] += 1
    return entries


def _upgrade_exited_zero(arm):
    return arm['exit_code'] == 0 and 'timeout_seconds' not in arm


def _upgrade_check(arms, errors):
    left, control, branch = errors
    unexplained = branch - (left & control)
    return _check(all(map(_upgrade_exited_zero, arms)) and not unexplained,
                  errors=[sum(entries.values()) for entries in errors],
                  unexplained=[{'level': entry[0], 'sha256': _row_checksums(entry)['sha256'], 'count': count}
                               for entry, count in sorted(unexplained.items())])


def _command_record(command):
    def secret_option(value):
        return value == '-w' or re.fullmatch(r'--[\w-]*(?:password|passwd|token|secret|api[-_]key)', value, re.IGNORECASE)

    redacted = []
    hide_next = False
    for value in command:
        option, equals, _argument = value.partition('=')
        if hide_next:
            hide_next = False
            redacted.append('[redacted]')
        elif secret_option(option):
            hide_next = not equals
            redacted.append(option + '=[redacted]' if equals else option)
        elif value.startswith('-w') and len(value) > 2:
            redacted.append('-w[redacted]')
        else:
            redacted.append(value)
    return redacted


def _run_upgrade(fixtures, database, source, revision, directory, arm):
    command = fixtures.odoo_command(database.name, '-u', 'crm', '--stop-after-init', source=source)
    path = directory / f'{arm}-upgrade.log'
    started = datetime.now(UTC).replace(tzinfo=None, microsecond=0).isoformat()
    timeout = {}
    with path.open('xb') as log, subprocess.Popen(
        command, cwd=source, env=fixtures.environment, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
    ) as process:
        try:
            process.wait(timeout=_UPGRADE_TIMEOUT)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            timeout['timeout_seconds'] = _UPGRADE_TIMEOUT
    finished = datetime.now(UTC).replace(tzinfo=None).isoformat(timespec='microseconds')
    with path.open(encoding='utf-8', errors='replace') as log:
        version = next((match[1] for line in log if (match := re.search(r'\bOdoo version ([\w.+~-]+)', line))), None)
    return {'database': database.name, 'revision': revision, 'command': _command_record(command),
            'log': str(path), 'exit_code': process.returncode, 'odoo_version': version, 'utc_window': [started, finished],
            **timeout}, _log_errors(path, source)


def _schema_dump(fixtures, database, directory, arm):
    path = directory / f'{arm}-schema.sql'
    with path.open('xb') as output:
        fixtures._postgres('pg_dump', '--schema-only', '-d', database.name, stdout=output)
    return path.read_text(encoding='utf-8')


def _smoke(fixtures, database, directory, open_smoke):
    if open_smoke is None:
        return {'verdict': 'not run', 'reason': 'No browser runtime supplied.'}
    facts = {}
    try:
        with open_smoke(database, directory) as chrome:
            facts['browser'] = chrome.metadata()['versions']
            records = database.records
            login, password = fixtures.credentials(records['action_owners']['default'])
            query = urlencode({'db': database.name, 'redirect': records['pipeline']})
            chrome.navigate(f'/web/login?{query}')
            form = '.oe_login_form'
            chrome.wait_for(f'Boolean(document.querySelector("{form} input[name=password]")?.getBoundingClientRect().width)')
            for name, value in (('login', login), ('password', password)):
                chrome.click(f'{form} input[name={name}]')
                chrome.type_text(value)
            chrome.click(f'{form} button[type=submit]')
            facts['pipeline'] = chrome.wait_for("!!document.querySelector('.o_kanban_renderer .o_kanban_record')")
            facts['session'] = chrome.evaluate('''(async () => {
                const response = await fetch('/web/session/get_session_info', {method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({jsonrpc: '2.0', method: 'call', id: 1, params: {}})});
                const {result} = await response.json();
                return {db: result?.db, uid: result?.uid};
            })()''')
            chrome.navigate(f"{records['pipeline']}/{records['leads']['history']}")
            name = json.dumps(records['selectors']['history'])
            facts['lead'] = chrome.wait_for(f'document.querySelector(".o_form_view [name=name] :is(input, textarea)")?.value === {name}')
            facts['history'] = chrome.wait_for("document.querySelector('.o-mail-Chatter')?.innerText.includes('Fixture note with attachment')")
            owner = records['action_owners']['default']
            subject = json.dumps(f'{database.name}:{records["users"][owner]}')
            facts['readiness'] = chrome.evaluate(f'''(async () => {{
                const response = await fetch('/crm/offline/ready', {{method: 'POST',
                    headers: {{'Content-Type': 'application/json'}},
                    body: JSON.stringify({{jsonrpc: '2.0', method: 'call', id: 1, params: {{owner: {subject}}}}})}});
                const {{result, error}} = await response.json();
                return {{status: response.status, ready: result?.ready === true, version: result?.v,
                        registry_hash: result?.registry_hash, error: error?.data?.name}};
            }})()''')
            ready = facts['readiness']
            correct_session = facts['session'] == {'db': database.name, 'uid': records['users'][owner]}
            return _check(correct_session and ready['status'] == 200 and ready['ready'] and ready.get('version') == 1
                          and bool(ready.get('registry_hash')), **facts)
    except (DevToolsError, LookupError, OSError, RuntimeError) as error:
        return _check(False, **facts, error=type(error).__name__)


def _file_check(databases, observers, checksums, directory):
    files = [_filestore(database.filestore, observer.table_rows('ir_attachment', limit=counts['ir_attachment']['rows']))
             for database, observer, counts in zip(databases, observers, checksums)]
    _write(directory, 'filestores.json', files)
    return _compare_filestores(files)


def _schema_check(fixtures, databases, observers, directory):
    captures = [_schema_dump(fixtures, database, directory, arm)
                for database, arm in zip(databases, ('control-a', 'control-b', 'branch'))]
    catalogs = [observer.schema_snapshot() for observer in observers]
    _write(directory, 'catalogs.json', catalogs)
    return _schema(captures, catalogs)


def _compare(fixtures, databases, observers, directory, checks, windows):
    checksums = [observer.table_checksums() for observer in observers]
    _write(directory, 'checksums.json', checksums)
    rows = _registry_rows(observers, checksums)
    module_lists = [observer.table_rows('ir_module_module') for observer in observers]
    crm_id = next(row['id'] for row in module_lists[0] if row['name'] == 'crm')

    def xmlid(module, name, model):
        return next((row['res_id'] for row in rows[0]['ir_model_data']
                     if (row['module'], row['name'], row['model']) == (module, name, model)), None)

    operations = {
        'data': lambda: _data(observers, checksums, windows, vacuum_cron_id=xmlid('base', 'autovacuum_job', 'ir.cron'),
                              lost_view_id=xmlid('crm', 'crm_lead_lost_view_form', 'ir.ui.view')),
        'metadata': lambda: _metadata(rows, crm_id, windows=windows),
        'relationships': lambda: _relationships([observer.foreign_keys() for observer in observers], checksums,
                                                 rows[0]['ir_model_fields']),
        'filestore': lambda: _file_check(databases, observers, checksums, directory),
        'schema': lambda: _schema_check(fixtures, databases, observers, directory),
    }
    for name, operation in operations.items():
        try:
            checks[name] = operation()
        except (OSError, PostgresError, ValueError, subprocess.SubprocessError) as error:
            checks[name] = _check(False, error=type(error).__name__)
    return [sorted(row['name'] for row in modules if row['state'] == 'installed') for modules in module_lists]


def _fixture(directory, fixtures, seed, observer, open_smoke, revision, smoke_prerequisite):
    directory.mkdir(mode=0o700)
    checks = {name: {'verdict': 'not run'} for name in _CHECKS}
    arms, errors = [], []
    facts = {'seed': seed.evidence['spec'], 'baseline_modules': seed.evidence['modules'], 'checks': checks, 'arms': arms}
    try:
        dump = fixtures.dump(seed)
        pin = fixtures.export_pin()
        databases = []
        for suffix, arm, source, commit in (('aa', 'control-a', pin, PIN), ('ab', 'control-b', pin, PIN),
                                             ('br', 'branch', fixtures.repository, revision)):
            database = fixtures.restore(dump, f'p2_{seed.spec.preset}_{suffix}')
            databases.append(database)
            result, logs = _run_upgrade(fixtures, database, source, commit, directory, arm)
            arms.append(result)
            errors.append(logs)
        checks['upgrade'] = _upgrade_check(arms, errors)
        if all(map(_upgrade_exited_zero, arms)):
            installed = _compare(fixtures, databases, [observer(database) for database in databases], directory, checks,
                                 [arm['utc_window'] for arm in arms])
            for arm, modules in zip(arms, installed):
                arm['installed_modules'] = modules
            checks['smoke'] = smoke_prerequisite or _smoke(fixtures, databases[-1], directory, open_smoke)
            _write(directory, 'smoke.json', checks['smoke'])
    except (OSError, RuntimeError, ValueError, PostgresError, subprocess.SubprocessError) as error:
        facts['error'] = type(error).__name__
        facts['verdict'] = 'failed'
    else:
        facts['verdict'] = _verdict(checks.values())
    _write(directory, 'result.json', facts)
    return facts


def run_p2(run_dir, fixtures, seeds, *, observer, open_smoke=None, smoke_prerequisite=None):
    """Compare isolated CRM upgrades with two pinned controls and retain private evidence.

    :param run_dir: New private directory for upgrade evidence, outside the checkout.
    :param fixtures: Owner of the pinned seeds and test processes.
    :param seeds: Mapping of crm and dependents to pinned fixture databases.
    :param observer: Factory for a committed PostgreSQL observer for each restore.
    :param open_smoke: Context manager factory taking a branch restore and evidence directory and yielding Chrome.
    :return: The overall upgrade verdict and separate results for each fixture.
    """
    directory = Path(run_dir).resolve()
    if directory.is_relative_to(fixtures.repository) or set(seeds) != set(_PRESETS):
        message = 'Provide both P2 fixtures and keep evidence outside the checkout.'
        raise ValueError(message)
    for preset, seed in seeds.items():
        if (fixtures.databases.get(seed.name) is not seed or seed.evidence['revision'] != PIN or seed.spec.preset != preset
                or (preset == 'crm' and seed.spec.size != 'large')
                or (preset == 'dependents' and not seed.evidence['modules']['demo'])):
            raise ValueError(f'Use an owned, pinned {preset} fixture with the required size and demo data.')
    directory.mkdir(mode=0o700)
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=fixtures.repository, text=True).strip()
    postgres = fixtures._postgres('psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-d', seeds['crm'].name,
                                 '-c', 'SHOW server_version', capture_output=True, text=True).stdout.strip()
    dump_version = subprocess.check_output([*fixtures._pg_command, 'pg_dump', '--version'],
                                           cwd=fixtures.run_dir, env=fixtures.environment, text=True).strip()
    _write(directory, 'plan.json', {'pin': PIN, 'revision': revision, 'postgres': postgres, 'pg_dump': dump_version,
                                    'upgrade_timeout_seconds': _UPGRADE_TIMEOUT,
                                    'python_hash_seed': fixtures.environment['PYTHONHASHSEED'],
                                    'mask_scope': 'Matching row IDs and observed clock cells within each upgrade window, '
                                                  'shifted by one minute for the autovacuum schedule.'})
    configurations = {preset: _fixture(directory / preset, fixtures, seeds[preset], observer, open_smoke, revision,
                                       smoke_prerequisite) for preset in _PRESETS}
    result = {'verdict': _verdict(configurations.values()), 'configurations': configurations,
              'pin': PIN, 'revision': revision, 'postgres': postgres, 'pg_dump': dump_version}
    _write(directory, 'result.json', result)
    return result
