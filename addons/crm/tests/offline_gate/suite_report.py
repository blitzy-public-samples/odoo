# Part of Odoo. See LICENSE file for full copyright and licensing details.

import ast
import hashlib
import importlib.abc
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tokenize
from collections import Counter
from functools import wraps
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from xml.parsers import expat

from fixtures import PIN, FixtureSpec, module_inventory

_MARKER = 'CRM_SUITE_EVIDENCE '
_INIT = 'addons/crm/tests/__init__.py'
_PYTHON_TESTS = frozenset(f'test_crm_offline_{name}' for name in ('guard', 'ledger', 'routes', 'ui'))
_JS_TESTS = frozenset(
    f'addons/crm/static/tests/crm_offline_{name}.test.js'
    for name in ('operations', 'capabilities', 'status', 'chatter', 'quick_create', 'search', 'lost')
) | frozenset(f'addons/web/static/tests/{name}.test.js' for name in (
    'core/offline/offline_journal', 'core/offline/offline_keyed_queue', 'core/offline/offline_scope',
    'core/offline/offline_store_scoping', 'core/network/rpc_cache_provenance', 'webclient/actions/action_button_rpc',
))
_TOUR = 'addons/crm/static/tests/tours/crm_offline_mobile_tour.js'
_ADD_TESTS = _JS_TESTS | {_TOUR} | {f'addons/crm/tests/{name}.py' for name in _PYTHON_TESTS}
_PRESETS = ('desktop', 'mobile')
_CHROME = re.compile(r'\.test_unit_(desktop|mobile): Browser version: ((?:Headless)?Chrome/[\d.]+)')
_LINT_CASES = {
    ('RoutesLinter', 'test_routes_definition'), ('TestTestHoles', 'test_check_tests'),
    ('TestESLint', 'test_eslint'), ('TestPyLint', 'test_pylint'),
}

_HOOT_PROBE = r'''
(() => {
    const url = new URL(location.href);
    if (url.pathname !== "/web/tests") return;
    const send = console.log.bind(console);
    const report = (kind, data) => send("CRM_SUITE_EVIDENCE " + JSON.stringify({kind, ...data}));
    const attach = () => {
        const modules = globalThis.odoo?.loader?.modules;
        const runner = modules?.get("@web/../lib/hoot/main_runner")?.mainRunner();
        if (!runner) return;
        observer.disconnect();
        document.removeEventListener("readystatechange", attach);
        const preset = url.searchParams.get("preset");
        report("browser", {preset, filters: url.searchParams.getAll("id"), seed: runner.config.random()});
        const erase = runner._erase;
        runner._erase = function (job, removeFromParent) {
            if (removeFromParent && job.config.skip) {
                report("hoot_skip", {preset, id: job.fullName, reason: "Hoot skip tag"});
            }
            return erase.call(this, job, removeFromParent);
        };
        runner.afterPostTest((test) => {
            const result = test.lastResults;
            const mockName = "@web/../tests/_framework/mock_server/mock_server";
            const mock = globalThis.odoo.loader.modules.get(mockName)?.MockServer?.current;
            report("hoot", {
                preset, id: test.fullName, iteration: test.runCount,
                result: result.pass ? "passed" : "failed",
                assertions: result.counts.assertion ?? 0, declared: result.expectedAssertions,
                fixtures: Object.keys(mock?._models || {}).sort(),
            });
        });
        runner.afterAll(() => report("browser_end", {preset}));
    };
    const observer = new MutationObserver(attach);
    observer.observe(document, {childList: true, subtree: true});
    document.addEventListener("readystatechange", attach);
})();
'''

_INVENTORY = '''
import json
import shutil
import subprocess
from importlib.metadata import PackageNotFoundError, version
from odoo.tests.common import _find_executable

def package(name):
    try:
        return version(name)
    except PackageNotFoundError:
        return None

def executable(command):
    if not command:
        return None
    result = subprocess.run([command, '--version'], capture_output=True, text=True, check=False)
    return result.stdout.strip() if result.returncode == 0 else None

assets = env['ir.qweb']
print('CRM_SUITE_EVIDENCE ' + json.dumps({
    'kind': 'inventory',
    'modules': env['ir.module.module'].search([('state', '=', 'installed')]).mapped('name'),
    'demo': env['ir.module.module'].search([('state', '=', 'installed'), ('demo', '=', True)]).mapped('name'),
    'bundles': {name: [asset['url'] for asset in assets._get_asset_content(name)[0]]
                for name in ('web.assets_unit_tests', 'web.assets_tests')},
    'tools': {'chrome': executable(_find_executable()), 'eslint': executable(shutil.which('eslint')),
              'websocket-client': package('websocket-client'), 'pylint': package('pylint')},
}))
'''


def _emit(kind, **fields):
    sys.stdout.write(_MARKER + json.dumps({'kind': kind, **fields}) + '\n')
    sys.stdout.flush()


def _test_id(test):
    test = getattr(test, 'test_case', None) or test
    return getattr(test, 'canonical_tag', None) or test.id()


def _observe_result(result_type, method, outcome):
    original = getattr(result_type, method)

    @wraps(original)
    def observed(result, test, *args):
        value = original(result, test, *args)
        if not result._soft_fail:
            reason = str(args[0]) if outcome == 'skipped' else None
            subtest = test.id() if getattr(test, 'test_case', None) is not None else None
            _emit('python', id=_test_id(test), result=outcome, reason=reason, subtest=subtest)
        return value

    setattr(result_type, method, observed)


def _observe_browser(browser):
    navigate, console = browser.navigate_to, browser._handle_console

    @wraps(navigate)
    def observed_navigation(self, url, *args, **kwargs):
        parsed = urlsplit(url)
        if parsed.path == '/web/tests':
            _emit('navigation', preset=parse_qs(parsed.query).get('preset', [None])[0], url=url)
            self._websocket_request('Page.addScriptToEvaluateOnNewDocument', params={'source': _HOOT_PROBE})
        return navigate(self, url, *args, **kwargs)

    @wraps(console)
    def observed_console(self, type, args=None, **kwargs):
        if args and str(args[0].get('value', '')).startswith(_MARKER):
            sys.stdout.write(args[0]['value'] + '\n')
            sys.stdout.flush()
        else:
            return console(self, type, args, **kwargs)
        return None

    browser.navigate_to = observed_navigation
    browser._handle_console = observed_console


class _ObserveLoader(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == 'odoo.tests.loader':
            spec = importlib.machinery.PathFinder.find_spec(fullname, path, target)
            self.original = spec.loader
            spec.loader = self
            return spec
        return None

    def exec_module(self, module):
        self.original.exec_module(module)
        sys.meta_path.remove(self)
        result_type = module.OdooTestResult
        for method, outcome in (('addSuccess', 'passed'), ('addSkip', 'skipped'),
                                ('addError', 'failed'), ('addFailure', 'failed')):
            _observe_result(result_type, method, outcome)
        _observe_browser(sys.modules['odoo.tests.common'].ChromeBrowser)
        make_suite = module.make_suite

        @wraps(make_suite)
        def observed_collection(*args, **kwargs):
            suite = make_suite(*args, **kwargs)
            _emit('collection', ids=[_test_id(test) for test in suite])
            return suite

        module.make_suite = observed_collection


def _observe_odoo():
    sys.meta_path.insert(0, _ObserveLoader())


def _git(repo, *args):
    return subprocess.check_output(('git', '--no-pager', *args), cwd=repo)


def _private_dir(run_dir, repository):
    directory = Path(run_dir).resolve()
    if directory.is_relative_to(Path(repository).resolve()):
        message = 'Keep evidence outside the checkout.'
        raise ValueError(message)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.stat().st_mode & 0o077:
        message = 'Set the evidence directory to owner-only permissions.'
        raise ValueError(message)
    return directory


def _write(directory, name, value):
    with (directory / name).open('x', encoding='utf-8') as stream:
        json.dump(value, stream, indent=2, sort_keys=True)
        stream.write('\n')


def _records(log):
    records, errors = [], []
    with Path(log).open(encoding='utf-8', errors='replace') as stream:
        for line, text in enumerate(stream, 1):
            if not text.startswith(_MARKER):
                if match := _CHROME.search(text):
                    records.append({'kind': 'chrome_version', 'preset': match[1], 'version': match[2]})
                continue
            try:
                record = json.loads(text.removeprefix(_MARKER))
            except json.JSONDecodeError:
                record = None
            if isinstance(record, dict) and isinstance(record.get('kind'), str):
                records.append(record)
            else:
                errors.append(f'{Path(log).name}:{line}: invalid evidence record')
    return records, errors


def _file_addon(path):
    match = re.match(r'/?(?:odoo/)?(?:addons/)?([^/]+)/', path)
    return match[1] if match else ''


def _hash_module(module):
    value = 0
    for char in '@' + module:
        value = (value * 31 + ord(char)) & 0xffffffff
    return f'{value:08x}'


def _unique(mapping, key, value, errors):
    if key in mapping:
        errors.append(f'Duplicate result: {key}')
    else:
        mapping[key] = value


def _python_evidence(records):
    collected = Counter()
    cases, errors = {}, []
    for row in records:
        if row['kind'] == 'collection':
            ids = row.get('ids')
            if isinstance(ids, list) and all(isinstance(case, str) and case for case in ids):
                collected.update(ids)
            else:
                errors.append('Python collection has invalid IDs.')
        if row['kind'] != 'python':
            continue
        key, outcome = row.get('id'), row.get('result')
        if not isinstance(key, str) or not key or outcome not in ('passed', 'failed', 'skipped'):
            errors.append('Python result has no ID or valid outcome.')
        elif outcome == 'skipped' and not isinstance(row.get('reason'), str):
            errors.append(f'Python skip lacks a reason field: {key}')
        elif row.get('subtest') and key in cases and cases[key]['result'] == 'failed':
            cases[key]['subtests'].append(row['subtest'])
        else:
            _unique(cases, key, row | {'subtests': [row['subtest']] if row.get('subtest') else []}, errors)
    missing = sorted(collected.keys() - cases.keys())
    if missing:
        errors.append('Some collected Python cases have no result.')
    if not collected or not cases:
        errors.append('The Python runner reported no collected or executed cases.')
    if any(count != 1 for count in collected.values()):
        errors.append('Python collection contains repeated IDs.')
    return {'cases': cases, 'collected': sorted(collected), 'missing_results': missing, 'errors': errors}


def _hoot_evidence(records, modules):
    versions, visits, runs, ends = {}, {}, {}, Counter()
    tests, skips, errors = {}, {}, []
    for row in records:
        kind, preset = row['kind'], row.get('preset')
        if kind not in ('chrome_version', 'navigation', 'browser', 'browser_end', 'hoot', 'hoot_skip'):
            continue
        if preset not in _PRESETS:
            errors.append(f'Unknown browser preset: {preset}')
        elif kind == 'chrome_version':
            _unique(versions, preset, row['version'], errors)
        elif kind == 'navigation':
            _unique(visits, preset, row, errors)
        elif kind == 'browser':
            _unique(runs, preset, row, errors)
        elif kind == 'browser_end':
            ends[preset] += 1
        elif not re.match(r'^@\w+(?:/|$)', str(row.get('id', ''))):
            errors.append('Hoot result has no canonical ID.')
        elif kind == 'hoot_skip':
            if row['id'].split('/', 1)[0][1:] in modules:
                _unique(skips, f'{preset}:{row["id"]}', row, errors)
        elif (type(row.get('assertions')) is not int or row['assertions'] < 0
              or type(row.get('iteration')) is not int or row['iteration'] < 0
              or row.get('result') not in ('passed', 'failed') or not isinstance(row.get('fixtures'), list)):
            errors.append(f'Incomplete Hoot result: {row["id"]}')
        else:
            _unique(tests, f'{preset}:{row["id"]}#{row["iteration"]}', row, errors)

    counts = Counter((row['preset'], row['id'].split('/', 1)[0][1:]) for row in tests.values())
    expected = {_hash_module(module) for module in modules}
    if versions.keys() != set(_PRESETS) or len(set(versions.values())) != 1:
        errors.append('Both presets must report the same Chrome version.')
    if any(module not in modules for _, module in counts):
        errors.append('The browser ran tests outside the selected modules.')
    for preset in _PRESETS:
        visit = visits.get(preset, {})
        params = parse_qs(urlsplit(visit.get('url', '')).query)
        browser_filters = runs.get(preset, {}).get('filters', ())
        if not expected or set(params.get('id', ())) != expected or set(browser_filters) != expected:
            errors.append(f'{preset}: no matching nonempty module filters in navigation and browser.')
        if ends[preset] != 1:
            errors.append(f'{preset}: expected one completed native Hoot run.')
        for module in sorted(modules):
            if not counts[preset, module]:
                errors.append(f'{preset}: no executed Hoot cases for {module}.')
    return {'cases': tests, 'skips': skips, 'navigation': visits, 'browser': runs, 'errors': errors,
            'chrome_versions': versions,
            'counts': {preset: {module: counts[preset, module] for module in sorted(modules)} for preset in _PRESETS}}


def _cases_diff(baseline, branch, repeat=None):
    baseline_failures = sorted(key for key, row in baseline.items() if row['result'] == 'failed')
    missing = sorted(baseline.keys() - branch.keys())
    common = baseline.keys() & branch.keys()

    def skips(cases):
        return {key: row.get('reason') for key, row in cases.items() if row['result'] == 'skipped'}

    decreases, increases, fixtures = {}, {}, {}
    for key in sorted(common):
        before, after = baseline[key], branch[key]
        if 'assertions' in before and 'assertions' in after:
            counts = [before['assertions'], after['assertions']]
            if counts[0] != counts[1]:
                (decreases if counts[0] > counts[1] else increases)[key] = counts
            extra = set(after['fixtures']) - set(before['fixtures'])
            lost = set(before['fixtures']) - set(after['fixtures'])
            if extra or lost:
                fixtures[key] = {'added': sorted(extra), 'removed': sorted(lost)}
    regressions = sorted(key for key in common if baseline[key]['result'] == 'passed' and branch[key]['result'] != 'passed')
    added_failures = sorted(key for key in branch.keys() - baseline.keys() if branch[key]['result'] == 'failed')
    repeatable = [key for key in baseline_failures if (repeat or {}).get(key, {}).get('result') == 'failed']
    return {'missing': missing, 'regressions': regressions, 'new_failures': added_failures,
            'skip_changes': skips(baseline) != skips(branch), 'expectation_decreases': decreases,
            'expectation_increases': increases, 'fixture_changes': fixtures,
            'pin_failures': baseline_failures, 'repeatable_pin_failures': repeatable,
            'unconfirmed_pin_failures': sorted(set(baseline_failures) - set(repeatable)),
            'verdict': 'failed' if (missing or regressions or added_failures or decreases or fixtures
                                    or skips(baseline) != skips(branch)) else 'passed'}


def _test_path(path):
    parts = Path(path).parts
    return 'tests' in parts or path.startswith(('addons/web/static/lib/hoot', 'odoo/tests/'))


def _init_additions(old, new):
    existing = iter(map(ast.dump, ast.parse(old).body))
    expected = next(existing, None)
    additions = []
    for node in ast.parse(new).body:
        if ast.dump(node) == expected:
            expected = next(existing, None)
        else:
            additions.append(node)
    if (expected is not None or len(additions) != len(_PYTHON_TESTS) or not all(
        isinstance(node, ast.ImportFrom) and node.level == 1 and node.module is None and node.lineno == node.end_lineno
        and len(node.names) == 1 and node.names[0].asname is None for node in additions
    )):
        return False
    import_lines = {node.lineno: f'from . import {node.names[0].name}'.encode() for node in additions}
    lines = new.splitlines(keepends=True)
    return ({node.names[0].name for node in additions} == _PYTHON_TESTS
            and all(lines[number - 1].rstrip(b'\r\n') == text for number, text in import_lines.items())
            and b''.join(line for number, line in enumerate(lines, 1) if number not in import_lines) == old)


def _name_status(data):
    fields = iter(data.decode('utf-8', errors='surrogateescape').rstrip('\0').split('\0'))
    for status in fields:
        if status:
            count = 2 if status[0] in 'RC' else 1
            yield status, tuple(next(fields) for _ in range(count))


def _detect_changes(repo, *args, exhaustive):
    result = subprocess.run(('git', 'diff', '--name-status', '-z', '--find-renames', '--find-copies-harder',
                             *(['-l0'] if exhaustive else []), *args), cwd=repo, capture_output=True, check=True)
    return list(_name_status(result.stdout)), result.stderr.decode(errors='replace').splitlines()


def _protected_surface(repo, revision):
    preliminary = list(_name_status(_git(repo, 'diff', '--name-status', '-z', '--no-renames', PIN, revision)))
    changes, diagnostics = _detect_changes(repo, PIN, revision, exhaustive=len(preliminary) <= len(_NEW) + len(_UPDATES))
    new_test_paths = _ADD_TESTS | {path for path in _NEW if path.startswith('addons/crm/tests/offline_gate/')}
    findings = [dict(status=status, paths=paths) for status, paths in changes if any(
        (path.endswith('/__manifest__.py') or _test_path(path))
        and not ((status == 'A' and path in new_test_paths) or (status == 'M' and path == _INIT))
        for path in paths)]
    try:
        init_ok = _init_additions(_git(repo, 'show', f'{PIN}:{_INIT}'), _git(repo, 'show', f'{revision}:{_INIT}'))
    except SyntaxError:
        init_ok = False
    missing = sorted(_ADD_TESTS - {paths[0] for status, paths in changes if status == 'A'})
    verdict = 'failed' if not init_ok or findings or missing else ('unverified' if diagnostics else 'passed')
    return {'verdict': verdict, 'init_imports_only': init_ok, 'protected_changes': findings,
            'missing_new_tests': missing, 'copy_detection_diagnostics': diagnostics}


def _inventory_diff(pin, branch, selected):
    absent = {side: sorted(set(selected) - set(inventory.get('modules', ())))
              for side, inventory in [('pin', pin), ('branch', branch)]}
    delta = {}
    for name in ('web.assets_unit_tests', 'web.assets_tests'):
        before = pin.get('bundles', {}).get(name, [])
        after = branch.get('bundles', {}).get(name, [])
        allowed = _JS_TESTS if name == 'web.assets_unit_tests' else {_TOUR}
        permit = {'/' + path.removeprefix('addons/') for path in allowed}
        delta[name] = {'added': sorted(set(after) - set(before)), 'removed': sorted(set(before) - set(after)),
                       'unchanged_order': before == [item for item in after if item not in permit],
                       'missing_planned': sorted(permit - set(after))}
    same_install = set(pin.get('modules', ())) == set(branch.get('modules', ())) and set(pin.get('demo', ())) == set(branch.get('demo', ()))
    same_tools = pin.get('tools') == branch.get('tools')
    tools_ready = all(pin.get('tools', {}).get(tool) for tool in ('chrome', 'eslint', 'websocket-client', 'pylint'))
    unchanged = all(row['unchanged_order'] and not row['missing_planned'] for row in delta.values())
    verdict = 'failed' if pin and branch and (any(absent.values()) or not (same_install and same_tools and unchanged)) else (
        'passed' if pin and branch and tools_ready else 'unverified')
    return {'verdict': verdict, 'missing_modules': absent, 'same_install': same_install, 'same_tools': same_tools,
            'tools_available': tools_ready, 'bundles': delta}


def _run_command(directory, fixtures, label, source, database, args, *, probe_dir=None, statement=None):
    command = fixtures.odoo_command(database, *args, source=source, shell=statement is not None)
    env = fixtures.environment | {'PYTHONDONTWRITEBYTECODE': '1'}
    if probe_dir is not None:
        env['PYTHONPATH'] = os.pathsep.join(filter(None, (str(probe_dir), env.get('PYTHONPATH'))))
    log = directory / f'{label}.log'
    with log.open('x', encoding='utf-8') as stream:
        result = subprocess.run(command, cwd=source, env=env, text=True, stdout=stream, stderr=subprocess.STDOUT,
                                input=statement, check=False)
    rows, errors = _records(log)
    return rows, {'command': command, 'log': str(log), 'exit': result.returncode, 'errors': errors}


def _run_side(directory, fixtures, label, source, selected, probe_dir):
    database = fixtures._new_database(label)
    tags = ','.join(f'/{module}' for module in selected)
    common = ('--test-enable', '--stop-after-init', '--log-level=test')
    python_rows, python_run = _run_command(directory, fixtures, f'{label}-python', source, database,
                                           ('-i', ','.join(selected), '--with-demo', '--test-tags', f'{tags},-hoot', *common),
                                           probe_dir=probe_dir)
    rows, config_run = _run_command(directory, fixtures, f'{label}-inventory', source, database,
                                    ('--log-level=warn',), statement=_INVENTORY)
    inventories = [row for row in rows if row['kind'] == 'inventory']
    inventory = inventories[0] if len(inventories) == 1 and config_run['exit'] == 0 else {}
    assets = inventory.get('bundles', {}).get('web.assets_unit_tests', ())
    actual = {_file_addon(path) for path in assets if path.endswith('.test.js')}
    expected = {module for module in selected if any(
        next((source / root / module / 'static/tests').rglob('*.test.js'), None) is not None
        for root in ('addons', 'odoo/addons')
    )}
    hoot_tags = ','.join(f'/{module}:{cls}.{method}' for module in selected
                         for cls, method in [('WebSuite', 'test_unit_desktop'), ('MobileWebSuite', 'test_unit_mobile')])
    browser_rows, browser_run = _run_command(directory, fixtures, f'{label}-hoot', source, database,
                                            ('--test-tags', hoot_tags, *common), probe_dir=probe_dir)
    hoot = _hoot_evidence(browser_rows, (set(selected) & actual) | expected)
    if inventory and set(hoot['chrome_versions']) == set(_PRESETS):
        inventory['tools']['chrome'] = hoot['chrome_versions']['desktop']
    return {'database': database, 'inventory': inventory, 'python': _python_evidence(python_rows), 'hoot': hoot,
            'runs': {'python': python_run, 'inventory': config_run, 'hoot': browser_run}}


def _side_errors(side):
    errors = [*side['python']['errors'], *side['hoot']['errors']]
    for name, run in side['runs'].items():
        errors.extend(run['errors'])
        observed = side.get(name, {}).get('cases', {}).values()
        if run['exit'] and not any(case['result'] == 'failed' for case in observed):
            errors.append(f'{name}: Odoo exited {run["exit"]} without a failed case.')
    passed_lint = {tuple(case_id.rsplit(':', 1)[-1].split('.')) for case_id, row in side['python']['cases'].items()
                   if case_id.startswith('/test_lint/') and row['result'] == 'passed'}
    errors.extend(f'{cls}.{method} did not pass.' for cls, method in sorted(_LINT_CASES - passed_lint))
    return errors


def _classes_diff(pin, branch):
    def classes(side):
        return {test.rsplit('.', 1)[0] for test in side['python']['collected']}

    before, after = classes(pin), classes(branch)
    removed = sorted(before - after)
    added = sorted(after - before)
    allowed = {f'/crm/tests/{name}.py' for name in _PYTHON_TESTS}
    unexpected = [name for name in added if name.split(':', 1)[0] not in allowed]
    absent = sorted(allowed - {name.split(':', 1)[0] for name in after})
    return {'verdict': 'failed' if removed or unexpected or absent else 'passed',
            'added': added, 'removed': removed, 'unplanned': unexpected, 'missing_new': absent}


def _browser_cases(side):
    return side['hoot']['cases'] | {f'{key}#skip': row | {'result': 'skipped'}
                                  for key, row in side['hoot']['skips'].items()}


def _probe_directory(directory):
    probe = directory / 'suite-observer'
    probe.mkdir(mode=0o700)
    location = str(Path(__file__).resolve().parent)
    (probe / 'sitecustomize.py').write_text(
        f'import sys\nsys.path.insert(0, {location!r})\n'
        'from suite_report import _observe_odoo\n_observe_odoo()\n', encoding='utf-8')
    return probe


def run_p3(run_dir, fixtures):
    """Compare the native regression suites in fresh databases.

    :param run_dir: Private directory for commands, logs and results.
    :param fixtures: Owner of the databases and source trees.
    :return: The comparison and paths to the raw logs.
    """
    directory = _private_dir(run_dir, fixtures.repository)
    source = fixtures.export_pin()
    revision = _git(fixtures.repository, 'rev-parse', 'HEAD').decode().strip()
    before = _git(fixtures.repository, 'status', '--porcelain=v1', '--untracked-files=normal')
    selection = module_inventory(source, FixtureSpec(preset='dependents'))
    selected = sorted(set(selection['selected']) | {'crm', 'web', 'mail', 'test_lint'})
    probe = _probe_directory(directory)
    pin = _run_side(directory, fixtures, 'p3_pin', source, selected, probe)
    branch = _run_side(directory, fixtures, 'p3_branch', fixtures.repository, selected, probe)
    repeat = None
    outcomes = [*pin['python']['cases'].values(), *pin['hoot']['cases'].values()]
    if not pin['python']['errors'] and not pin['hoot']['errors'] and any(row['result'] == 'failed' for row in outcomes):
        repeat = _run_side(directory, fixtures, 'p3_pin_repeat', source, selected, probe)
    protected = _protected_surface(fixtures.repository, revision)
    inventory = _inventory_diff(pin['inventory'], branch['inventory'], selected)
    classes = _classes_diff(pin, branch)
    python = _cases_diff(pin['python']['cases'], branch['python']['cases'], repeat['python']['cases'] if repeat else None)
    hoot = _cases_diff(_browser_cases(pin), _browser_cases(branch), _browser_cases(repeat) if repeat else None)
    errors = {label: _side_errors(side) for label, side in [('pin', pin), ('branch', branch)]}
    if repeat:
        errors['pin_repeat'] = _side_errors(repeat)
        errors['pin_repeat'].extend(f'Pin failure did not repeat: {key}'
                                    for check in (python, hoot) for key in check['unconfirmed_pin_failures'])
    after = _git(fixtures.repository, 'status', '--porcelain=v1', '--untracked-files=normal')
    if before or after or revision != _git(fixtures.repository, 'rev-parse', 'HEAD').decode().strip():
        errors['checkout'] = ['The branch checkout was not clean at a fixed revision.']
    checks = {'effective_bundles': inventory, 'protected_tests': protected, 'python_classes': classes,
              'python_cases': python, 'hoot_cases': hoot}
    statuses = {check['verdict'] for check in checks.values()}
    verdict = 'failed' if 'failed' in statuses else ('unverified' if any(errors.values()) or 'unverified' in statuses else 'passed')
    result = {'verdict': verdict, 'baseline_commit': PIN, 'branch_commit': revision, 'modules': selected,
              'excluded_modules': selection['excluded'], 'pin': pin, 'branch': branch, 'pin_repeat': repeat,
              'checks': checks, 'evidence_errors': errors}
    _write(directory, 'p3.json', result)
    return result


_UPDATES = {
    'addons/web/static/src/core/offline/offline_plugin.js': 'OfflinePlugin keyed writes and scoped reads',
    'addons/web/static/src/core/crypto.js': 'CryptoKey support and queue key wrapping',
    'addons/web/static/src/start.js': 'Owner registration and offline boot checks',
    'addons/web/static/src/core/network/rpc_cache.js': 'RPC cache provenance callback',
    'addons/web/static/src/webclient/actions/action_plugin.js': 'doActionButton transport selection',
    'addons/web/static/src/service_worker.js': 'Scoped worker, owner checks and precache',
    'addons/web/static/src/webclient/menus/menu_service.js': 'Owner-scoped menu key',
    'addons/web/static/src/webclient/user_menu/user_menu_items.js': 'User-menu logout',
    'addons/web/static/src/core/session/check_identity.js': 'Identity-dialog logout',
    'addons/crm/models/__init__.py': 'Ledger model registration',
    'addons/crm/controllers/__init__.py': 'Offline controller registration',
    'addons/crm/security/ir.access.csv': 'Read access to the ledger and fence',
    'addons/crm/wizard/crm_lead_lost_views.xml': 'Lost wizard js_class',
    'addons/crm/static/src/views/crm_form/crm_form.js': 'CRM form model, record and controller',
    'addons/crm/static/src/views/crm_kanban/crm_kanban_model.js': 'Kanban keyed writes and overlays',
    'addons/crm/static/src/views/crm_kanban/crm_kanban_renderer.js': 'Kanban renderer component and move hooks',
    'addons/crm/static/src/views/crm_kanban/crm_kanban_view.js': 'Kanban controller availability',
    'addons/crm/static/src/views/crm_kanban/crm_column_progress.js': 'Progress bar activation',
    'addons/crm/static/src/views/crm_list/crm_list_view.js': 'CRM list read-only fallback and provenance',
    'addons/crm/static/src/views/crm_search_model.js': 'Last-seen search and team selection',
    'addons/crm/static/src/views/crm_control_panel.js': 'CRM control panel status mount',
    _INIT: 'Four direct imports for the CRM offline Python tests',
}
_NEW = _ADD_TESTS | frozenset({
    'addons/web/static/src/core/offline/offline_journal.js',
    'addons/web/static/src/core/offline/offline_scope.js',
    'addons/crm/models/crm_offline_operation.py',
    'addons/crm/models/crm_offline_journal.py',
    'addons/crm/controllers/offline.py',
    'addons/crm/static/src/views/crm_form/crm_form.xml',
}) | frozenset(f'addons/crm/static/src/offline/{name}' for name in (
    'crm_offline_service.js', 'crm_offline_operations.js', 'crm_offline_capabilities.js',
    'crm_offline_reasons.js', 'crm_offline_store.js', 'crm_keyed_orm.js', 'crm_offline_gate.js',
    'crm_chatter_offline.js', 'crm_chatter_offline.xml', 'crm_offline_markers.xml', 'crm_offline_boot_check.js',
    'crm_offline_status.js', 'crm_offline_status.xml', 'crm_offline_review.js', 'crm_offline_review.xml',
    'crm_offline_status.scss', 'crm_lost_offline_dialog.js', 'crm_lost_offline_dialog.xml', 'crm_lead_lost_form.js',
    'crm_kanban_quick_create.js', 'crm_kanban_record.js', 'crm_kanban_record.xml', 'crm_offline_helper.js',
    'crm_offline_helper.xml', 'crm_install_item.js',
)) | frozenset(f'addons/crm/tests/offline_gate/{name}.py' for name in (
    'run_gate', 'tcp_proxy', 'cdp_client', 'pg_observer', 'fixtures', 'scenarios', 'parity',
    'upgrade_check', 'suite_report', 'observability_check',
)) | frozenset(f'addons/crm/doc/offline_{name}' for name in (
    'report.md', 'decision_log.md', 'traceability.md', 'dashboard.json', 'pull_request.md',
))

_HUNK = re.compile(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@')
_REQUIREMENT = re.compile(r'(?:REQ-[1-8]|INV-[1-7]|D(?:[1-9]|1[0-9]))\Z')
_PROCESS = re.compile(r'acceptance criteri|business requirement|\b(?:AC|BR|BFD)-|as requested|per the spec|'
                      r'per the requirement|\b(?:added|updated|now handles|coverage)\b|'
                      r'\b(?:test|plan)\s+(?:case|name|section|\d+)|\btest_[\w]+', re.I)
_BANNER = re.compile(r'^(?:[-=*_#~]{4,}|[-=*_#~]{3,}\s*.+\s*[-=*_#~]{3,})$')
_CODE = re.compile(r'^(?:import\s+\S+|from\s+\S+\s+import\b|(?:def|class|const|let|var|function)\s+\w+\s*[=(:{]|'
                   r'(?:if|while|for|return|raise)\b[^.]*[;:{]$|\w+(?:\.\w+)*\s*=\s*[^=]|<\/?\w+[^>]*>)')
_FIELDS = re.compile(r'^(?::(?:param(?:\s+\w+)?\s+\w+|returns?|raises?\s+[\w.]+):|'
                     r'(?:Args|Arguments|Parameters|Returns?|Raises?):)')
_SCSS = re.compile(r'''url\(\s*[^"'\s][^)]*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|/\*.*?\*/|//[^\n]*''', re.S)
_LANGUAGES = {'.py', '.js', '.xml', '.scss'}


def _snapshot(repo):
    return hashlib.sha256(_git(repo, 'ls-files', '--stage', '-z')).hexdigest()


def _git_path(raw):
    return ast.literal_eval(raw) if raw.startswith('"') else raw.rstrip('\t')


def _hunks(patch):
    current = None
    path = old_path = None
    for text in patch.decode('utf-8', errors='replace').split('\n'):
        if text.startswith(('diff --git ', '@@ ')) and current is not None:
            yield current
            current = None
        if text.startswith('diff --git '):
            path = old_path = None
        elif current is None and text.startswith('--- '):
            old_path = _git_path(text[4:])
        elif current is None and text.startswith('+++ '):
            path = _git_path(text[4:])
        elif match := _HUNK.match(text):
            left, removed, right, added = (int(item or '1') for item in match.groups())
            current = {'path': old_path if path == '/dev/null' else path, 'old': [left, removed],
                       'new': [right, added], 'removed_lines': [], 'added_lines': []}
        elif current is not None and text.startswith(('-', '+')):
            current['removed_lines' if text[0] == '-' else 'added_lines'].append(text[1:])
    if current is not None:
        yield current


def _hunk_audit(hunks, review):
    for hunk in hunks:
        path = hunk['path']
        old, new = hunk['old'], hunk['new']
        key = f'{path}:{old[0]},{old[1]}:{new[0]},{new[1]}'
        record = review.get(key, {})
        added = {''.join(line.split()) for line in hunk.pop('added_lines')}
        churn = [old[0] + i for i, line in enumerate(hunk.pop('removed_lines')) if ''.join(line.split()) in added]
        trace = record.get('requirements', ())
        traced = bool(trace) and all(_REQUIREMENT.fullmatch(item) for item in trace)
        traced = traced or bool(str(record.get('introduced_defect', '')).strip())
        yield hunk | {'id': key, 'churn_lines': churn, 'planned_integration': _UPDATES.get(path),
                      'review': record, 'traced': bool(traced and record.get('integration_point') and record.get('approved') is True)}


def _read_blobs(repo, refs):
    if not refs:
        return {}
    output = subprocess.check_output(('git', 'cat-file', '--batch'), cwd=repo,
                                     input=('\n'.join(refs) + '\n').encode())
    stream = io.BytesIO(output)
    blobs = {}
    for ref in refs:
        header = stream.readline().split()
        if len(header) != 3 or header[1] != b'blob':
            raise ValueError(f'Cannot read Git blob: {ref}')
        blobs[ref] = stream.read(int(header[2]))
        if stream.read(1) != b'\n':
            raise ValueError(f'Incomplete Git blob: {ref}')
    return blobs


def _item(line, end, text, kind='comment', standalone=False):
    return {'line': line, 'end': end, 'text': text, 'kind': kind, 'standalone': standalone}


def _blocks(items):
    groups = []
    for item in sorted(items, key=lambda row: row['line']):
        if (groups and item['line'] == groups[-1]['end'] + 1 and item['standalone']
                and groups[-1]['standalone'] and groups[-1]['kind'] == item['kind']):
            groups[-1]['end'] = item['end']
            groups[-1]['text'] += '\n' + item['text']
        else:
            groups.append(item)
    return groups


def _python_comments(raw):
    result = []
    for token in tokenize.tokenize(io.BytesIO(raw).readline):
        if token.type == tokenize.COMMENT:
            line, offset = token.start
            result.append(_item(line, line, token.string[1:].lstrip(), standalone=not token.line[:offset].strip()))
    for node in ast.walk(ast.parse(raw)):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            doc = ast.get_docstring(node)
            if doc is not None:
                start = node.body[0]
                result.append(_item(start.lineno, start.end_lineno, doc, kind='docstring'))
    return _blocks(result)


def _xml_comments(raw):
    result = []
    parser = expat.ParserCreate()

    def comment(text):
        line = parser.CurrentLineNumber
        result.append(_item(line, line + text.count('\n'), text.strip()))

    parser.CommentHandler = comment
    parser.Parse(raw, True)
    return result


def _scss_comments(raw):
    items = []
    source = raw.decode('utf-8-sig')
    last, line = 0, 1
    for token in _SCSS.finditer(source):
        start = token.start()
        line += source.count('\n', last, start)
        last = start
        if token[0].startswith('//'):
            left = source.rfind('\n', 0, start) + 1
            items.append(_item(line, line, token[0][2:].strip(), standalone=not source[left:start].strip()))
        elif token[0].startswith('/*'):
            items.append(_item(line, line + token[0].count('\n'), token[0][2:-2].strip()))
    return _blocks(items)


_ESLINT_COMMENTS = r'''
const fs = require("node:fs");
const path = require("node:path");
const tool = path.dirname(fs.realpathSync(process.argv[1]));
const parser = require(require.resolve("espree", {paths: [tool]}));
const sources = JSON.parse(fs.readFileSync(0, "utf8"));
const result = Object.fromEntries(Object.entries(sources).map(([ref, source]) => {
    const options = {ecmaVersion: "latest", comment: true, loc: true};
    try {
        let parsed;
        try {
            parsed = parser.parse(source, {...options, sourceType: "module"});
        } catch {
            parsed = parser.parse(source, {...options, sourceType: "script"});
        }
        return [ref, {comments: parsed.comments.map(({value, type, loc}) => ({value, type, loc}))}];
    } catch (error) {
        return [ref, {error: `JavaScript parse failed at ${error.lineNumber}:${error.column}.`}];
    }
}));
process.stdout.write(JSON.stringify(result));
'''


def _js_comments(blobs, eslint):
    if not blobs:
        return {}
    node, eslint = shutil.which('node'), eslint or shutil.which('eslint')
    if not node or not eslint:
        return {ref: {'error': 'Node and the project ESLint parser are required.'} for ref in blobs}
    inputs = {key: raw.decode('utf-8-sig') for key, raw in blobs.items()}
    result = subprocess.run((node, '-e', _ESLINT_COMMENTS, str(eslint)), input=json.dumps(inputs),
                            text=True, capture_output=True, check=False)
    if result.returncode:
        return {ref: {'error': f'The ESLint parser exited {result.returncode}.'} for ref in blobs}
    return json.loads(result.stdout)


def _javascript_blocks(raw, comments):
    lines = raw.decode('utf-8-sig').splitlines()
    result = []
    for comment in comments:
        start, end = comment['loc']['start'], comment['loc']['end']
        value = comment['value']
        doc = comment['type'] == 'Block' and value.startswith('*') and not value.startswith('**')
        text = '\n'.join(re.sub(r'^\s*\*\s?', '', line) for line in value.splitlines()).strip()
        standalone = comment['type'] == 'Line' and not lines[start['line'] - 1][:start['column']].strip()
        result.append(_item(start['line'], end['line'], text, 'docstring' if doc else 'comment', standalone))
    return _blocks(result)


def _doc_flags(text):
    flags = []
    body = text.splitlines()
    field = re.compile(r'^@(?:param|returns?|throws|raises)\b')
    index = next((i for i, line in enumerate(body) if _FIELDS.match(line) or field.match(line)), len(body))
    head = '\n'.join(body[:index]).strip()
    sentences = re.split(r'[.!?](?:\s+|$)', head)
    if sum(bool(sentence.strip()) for sentence in sentences) > 4:
        flags.append('Docstring prose exceeds four sentences.')
    if re.search(r'\n\s*\n', head):
        flags.append('Docstring has prose after its first paragraph.')
    if any(line.strip() and not (line[0].isspace() or _FIELDS.match(line) or field.match(line)) for line in body[index:]):
        flags.append('Docstring has prose after its parameter, return or raise entries.')
    if any(line.lstrip().startswith(('@', ':')) and not (_FIELDS.match(line.lstrip()) or field.match(line.lstrip()))
           for line in body):
        flags.append('Docstring has an unsupported entry.')
    if not head or head.startswith(('@', ':')):
        flags.append('Docstring has no purpose paragraph.')
    return flags


def _comment_flags(item):
    text = item['text']
    if re.match(r'^(?:Part of Odoo\.|SPDX-License-Identifier:|Copyright\b|!\/|[-* ]*coding[:=]|@odoo-module\b)', text, re.I):
        return []
    flags = _doc_flags(text) if item['kind'] == 'docstring' else []
    if item['kind'] == 'comment' and item['end'] - item['line'] >= 2:
        flags.append('Comment spans more than two lines.')
    if match := _PROCESS.search(text):
        flags.append(f'Process wording: {match[0]}')
    if re.search(r'\b(?:TODO|FIXME)\b[^\n]*\b[A-Z]+-\d+', text):
        flags.append('Comment contains a ticketed task.')
    if any(_BANNER.fullmatch(line.strip()) for line in text.splitlines()):
        flags.append('Comment contains a section divider.')
    if item['kind'] == 'comment' and any(_CODE.match(line.strip()) for line in text.splitlines()):
        flags.append('Comment resembles disabled code; review its purpose.')
    if re.search(r'[\u2010-\u201f\u2026]', text):
        flags.append('Comment uses non-ASCII punctuation.')
    return flags


def _comment_rows(repo, status, review, eslint):
    refs = {names[-1]: (f':{names[-1]}', f'{PIN}:{names[0]}' if code != 'A' else None)
            for code, names in status if code[0] in 'MARC' and Path(names[-1]).suffix in _LANGUAGES}
    blobs = _read_blobs(repo, [ref for pair in refs.values() for ref in pair if ref])
    javascript = _js_comments({ref: data for ref, data in blobs.items() if ref.endswith('.js')}, eslint)
    comments, errors, removals = [], [], []

    def parse(ref, suffix):
        if ref is None:
            return []
        if suffix == '.js':
            if 'error' in javascript[ref]:
                raise ValueError(javascript[ref]['error'])
            return _javascript_blocks(blobs[ref], javascript[ref]['comments'])
        return {'.py': _python_comments, '.xml': _xml_comments, '.scss': _scss_comments}[suffix](blobs[ref])

    for path, (target, original) in refs.items():
        suffix = Path(path).suffix
        try:
            new = parse(target, suffix)
            old = parse(original, suffix) if original and original.endswith(suffix) else []
        except (SyntaxError, ValueError, tokenize.TokenError, expat.ExpatError) as error:
            errors.append({'path': path, 'message': str(error)})
            continue

        def identity(row):
            return row['kind'], row['text']

        remaining = Counter(map(identity, old))
        for item in new:
            key = identity(item)
            inherited = remaining[key] > 0
            remaining[key] -= inherited
            if re.match(r'^(?:Part of Odoo\.|SPDX-License-Identifier:|Copyright\b|!\/|[-* ]*coding[:=]|@odoo-module\b)', item['text'], re.I):
                continue
            reference = f'{path}:{item["line"]}'
            flags = _comment_flags(item)
            disposition = review.get(reference, {})
            comments.append(item | {'path': path, 'id': reference, 'inherited': inherited, 'flags': flags,
                                    'review': disposition})
        for item in old:
            key = identity(item)
            if remaining[key] > 0:
                remaining[key] -= 1
                removals.append(item | {'path': path, 'id': f'{path}:{item["line"]}'})
    return comments, removals, errors


def _prose_pass(pass_record, text_class):
    severity = ('pass', 'soft', 'hard')
    principles = {'V2', 'V3', 'V6'} if text_class == 'short-form' else {
        *(f'V{i}' for i in range(1, 9)), *(f'A{i}' for i in range(1, 11)),
    }
    scores = pass_record.get('scorecard', {})
    if not principles <= scores.keys() or any(scores[key].get('severity') not in severity for key in principles):
        return False
    violations = pass_record.get('violations', ())
    reported = {row.get('principle') for row in violations}
    if not all(row.get('quote') and row['quote'] in pass_record.get('text', '') and row.get('name')
               and row.get('rewrite') and row.get('reason') for row in violations):
        return False
    nonpassing = {key for key in principles if scores[key]['severity'] != 'pass'}
    if nonpassing != reported or any(not scores[key].get('worst_quote') or
        not any(row.get('principle') == key and row.get('quote') == scores[key]['worst_quote'] for row in violations)
        for key in nonpassing):
        return False
    hard = sum(scores[key]['severity'] == 'hard' for key in principles)
    soft = sum(scores[key]['severity'] == 'soft' for key in principles)
    expected = 'ROUGH DRAFT' if hard >= 4 else ('NEEDS WORK' if hard or soft >= 4 else ('CLEAN' if soft <= 2 else None))
    return expected is not None and pass_record.get('verdict') == expected


def _prose_complete(entry, current):
    text_class, passes = entry.get('class'), entry.get('passes', ())
    if text_class not in ('short-form', 'technical') or not passes or len(passes) > 2:
        return False
    if not all(item.get('text') and _prose_pass(item, text_class) for item in passes):
        return False
    if (passes[0]['verdict'] == 'CLEAN') != (len(passes) == 1):
        return False
    return passes[-1]['text'] in current and (len(passes) == 1 or passes[0]['text'] != passes[1]['text'])


def _prose_audit(repo, paths, review):
    sources = _read_blobs(repo, [f':{path}' for path in paths])
    findings = []
    for path in paths:
        entries = review.get('prose', {}).get(path, ())
        if entries and all(_prose_complete(entry, sources[f':{path}'].decode('utf-8-sig')) for entry in entries):
            continue
        if not entries and path not in _DOCUMENTS and review.get('no_prose', {}).get(path):
            continue
        findings.append(path)
    return findings


_DOCUMENTS = {path for path in _NEW if '/doc/' in path}


def run_staged_audit(repository, run_dir, *, review=None, eslint=None):
    """Audit the Git index against the pinned baseline.

    :param repository: Checkout that owns the index.
    :param run_dir: Private directory for the audit result.
    :param review: Reviewer records bound to the reported index digest.
    :param eslint: ESLint executable used to locate its JavaScript parser.
    :return: Hunk, comment and prose findings with a verdict.
    """
    repo = Path(repository).resolve()
    directory = _private_dir(run_dir, repo)
    digest = _snapshot(repo)
    review = review or {}
    current_review = review if review.get('index') == digest else {}
    paths = set(_git(repo, 'diff', '--cached', '--name-only', '-z', PIN).decode().split('\0')) - {''}
    approved = _NEW | _UPDATES.keys()
    status, diagnostics = _detect_changes(repo, '--cached', PIN, exhaustive=len(paths) <= len(approved))
    scope = [dict(status=code, paths=names) for code, names in status if not (
        (code == 'A' and names[0] in _NEW) or (code == 'M' and names[0] in _UPDATES)
    )]
    patch = _git(repo, '-c', 'core.quotePath=false', 'diff', '--cached', '--no-prefix', '--no-color',
                 '--no-ext-diff', '--no-textconv', '--unified=0', '--diff-algorithm=minimal', PIN)
    hunks = list(_hunk_audit(_hunks(patch), current_review.get('hunks', {})))
    comments, removals, parse_errors = _comment_rows(repo, status, current_review.get('comments', {}), eslint)
    retained = {names[0] for code, names in status if code in ('A', 'M') and names[0] in approved}
    prose_pending = _prose_audit(repo, sorted(retained), current_review)
    missing = sorted(approved - paths)
    volume_review = current_review.get('source', {})
    volume_pending = sorted(path for path in retained if Path(path).suffix in _LANGUAGES and not (
        volume_review.get(path, {}).get('reason')
        and type(volume_review[path].get('max_input_guard_lines')) is int
        and isinstance(volume_review[path].get('revalidation'), list)
        and isinstance(volume_review[path].get('unnamed_mechanisms'), list)
    ))
    volume_violations = sorted(path for path in retained if path in volume_review and (
        volume_review[path].get('max_input_guard_lines', 0) > 10
        or volume_review[path].get('revalidation') or volume_review[path].get('unnamed_mechanisms')
    ))
    introduced = [item for item in comments if not item['inherited']]
    comment_pending = [item['id'] for item in introduced if not (item['review'].get('reason') and
                       item['review'].get('disposition') in ('kept', 'trimmed', 'violation'))]
    comment_violations = [item['id'] for item in introduced if item['review'].get('disposition') == 'violation'
                          or any(not (flag.startswith('Comment resembles disabled code')
                                  and flag in item['review'].get('false_positives', ()) and item['review'].get('reason'))
                                 for flag in item['flags'])]
    removed_review = current_review.get('removed_comments', {})
    for item in removals:
        item['review'] = removed_review.get(item['id'], {})
        if item['path'] in retained and not (item['review'].get('reason') and
                item['review'].get('disposition') in ('trimmed', 'removed')):
            comment_pending.append(item['id'])
    missing_patch = sorted(retained - {hunk['path'] for hunk in hunks})
    failed = (scope or missing or missing_patch or volume_violations or comment_violations
              or any(hunk['churn_lines'] or hunk['review'].get('approved') is False for hunk in hunks))
    incomplete = (diagnostics or parse_errors or volume_pending or prose_pending or comment_pending
                  or not all(hunk['traced'] for hunk in hunks)
                  or not isinstance(current_review.get('declined_qa_findings'), list)
                  or not isinstance(current_review.get('preexisting_defects'), list))
    if _snapshot(repo) != digest:
        message = 'The index changed during the audit. Run it again on the final snapshot.'
        raise RuntimeError(message)
    verdict = 'failed' if failed else ('unverified' if incomplete else 'passed')
    result = {'verdict': verdict, 'pin': PIN, 'index': digest, 'paths': sorted(paths), 'scope_findings': scope,
              'missing_files': missing, 'missing_patch': missing_patch, 'hunks': hunks, 'comments': comments,
              'removed_comments': removals, 'parse_errors': parse_errors, 'comment_review_pending': comment_pending,
              'comment_violations': comment_violations, 'source_review_pending': volume_pending,
              'source_violations': volume_violations, 'prose_review_pending': prose_pending,
              'copy_detection_diagnostics': diagnostics, 'review_matches_index': bool(current_review),
              'review': current_review}
    _write(directory, 'staged-audit.json', result)
    return result
