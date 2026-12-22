# CRM offline: pull request review

**Do not release as accepted.** In the recorded checks, cold launch and the combined mobile flow failed. The upgrade and existing-suite comparisons also failed. Desktop parity was unverified, and the committed reconnection matrix did not run. The local observability check passed on a separate revision; it does not clear those blockers.

See the [release report](offline_report.md) for the capability inventory, run setup, counts and limits; the [decision log](offline_decision_log.md) for alternatives and deviations; and the [traceability matrix](offline_traceability.md) for the persistence mapping. This review records what changed and what the evidence supports.

## Current feature scope and index history

The specification calls for `20.0-crm-offline` to start at `a240a91eb01223f59190f4853f748d675f68eaf2`. That pin is available, but it is not an ancestor of the assigned branch. The first feature commit descends from `ee8c13eaa57177845e36b2aee2d8717d013310dd`, the assigned checkout's base. The earlier linear submission had no merge commits in its compared range. The follow-up integrations do include merges. The branch stayed in place; the pin was used for comparison only.

Against the assigned base, the merge has **87 authored paths: 69 CRM and 18 Web**. These are the 86 planned paths plus `addons/web/static/src/views/view_service.js`, an extra authored integration outside the original map. Marked startup uses its existing view request builder to check the exact cache key before mount. Ordinary view loading still uses that builder; this source comparison does not establish desktop parity.

The controls checkpoint restored `addons/crm/static/src/views/crm_kanban/crm_column_progress.xml` to the pinned blob. It is not an authored change in the merge. The CRM marker extension supplies the offline markup, and the progress component keeps the click guard.

The pin-to-assigned-base comparison includes **4,633 inherited paths** (2 added, 4,626 modified, 5 deleted with rename detection off). None is in the authored set. The pin and assigned base agree on the original content of the authored paths. That makes the same before-side coordinates applicable to both references, not the historical after-side offsets applicable to the merge.

### Submission record

| Record | Revision and scope |
| --- | --- |
| Final release record | `a2cfe2298f5` recorded the original review, after `bc122da2b80` recorded the release report. The full-gate verdicts below are historical. |
| Worker and guard follow-ups | `7a7d6889f3f` records owner-scoped boot and logout. `d2f10b41098` records write acceptance and reply settlement. The incoming integration `804a2f9d72d` carries both. The focused runs do not replace the full gates. |
| Controls checkpoint | `e11b5704322` records mounted controls, pending stage moves and the stock progress restoration. `d49af3e1d26` is its integrated checkpoint record. Its offsets were checked on that revision, not on the final merged index. |

### Historical index audit

The earlier audit used Git's index. It failed across 4,720 paths (66 added, 4,649 modified, 5 deleted), with 100,837 hunks and 4,634 scope findings. Its 87 feature paths accounted for 251 hunks: all 86 planned paths plus the then-modified stock progress template (`-5,0 +6,6`; `-8,0 +15`; `-13,0 +21,6`). That audit did not include the later `view_service.js` change. The full hunk, name/status and comment results are in `staged-audit.json`, kept outside Git. These are not results for the current checkout.

The audit used `git diff --cached --unified=0 --diff-algorithm=minimal <pin>` and `git diff --cached --name-status --find-renames --find-copies-harder <pin>` via [suite_report.py](../tests/offline_gate/suite_report.py). It found only additions and modifications in the feature delta, not in the full pin comparison. Git limited the copy search, so the audit did not rule out all copies.

To repeat the checker, work from the checkout root. Set `$odoo_python` to the Python executable in your Odoo environment, for example `odoo_python=/opt/odoo-venv/bin/python`. That environment needs Odoo's Python requirements, including `psycopg2`, and the gate also needs `websocket-client`. Set `$scratch` to an existing private writable directory outside the checkout and `$review` to an existing reviewer JSON file whose `index` digest matches the exact staged index. Run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --staged-review "$review"`.

The earlier churn scan matched old lines in five feature hunks: `offline_plugin.js` old lines 311, 313, 393, 396 and 398; `service_worker.js` old lines 41, 87, 91, 96 and 102. The matches include repeated delimiters and control-flow lines in the many2x/visited rewrites and worker navigation replacements. On the merged tree after the store-settlement fix, the scan of those two files matched three hunks. In `offline_plugin.js`, old line 393 is the form-visit conditional (`-390,8 +724,8`). In `service_worker.js`, old line 41 closes the response reader (`-39,3 +100,22`), and old line 96 closes the cached-navigation response check (`-85,12 +277,18`). A clean churn result is **not** claimed.

### Boundary and compatibility review

The locations below are from the recorded review.

- `controllers/offline.py:552–561` uses a single table-driven envelope check and a size limit. `_validate_intent` at `638–649` has 11 body lines for path, shape, company IDs and offline attachments. The ten-line rule is not certified; the audit also lacks a complete per-function review for duplicate checks and unnamed mechanisms. The envelope check and the ORM's authorization of company IDs test different things.
- Guarded calls reuse Odoo's dataset and mail handlers, the request user's authority, and `AccessError` and `UserError`. The ordinary routes keep their original signatures and dispatch. The optional button callback falls back to native RPC. Both logout hooks call the original POST after ending local ownership. The new service worker scope reuses the Web script; no second script or external sync package was added.
- The named additions are same-key resends on existing signals, owner-scoped cached reads and feature telemetry. The legacy ping remains; the harness's time limits are test budgets, not runtime timers. No product manifest, dependency, mail file or dependent add-on file changed in the feature delta. Those facts are not blanket approval of all new fallback or configuration branches.
- The [stable guideline](../../../skills/odoo-guidelines/guidelines/stable.md) normally rejects features and stored schema changes on released branches. REQ-6 names this feature and permits its two additive tables. The [access guideline](../../../skills/odoo-guidelines/guidelines/security.md) explains the default-deny and read-only grant; only `base.group_system` receives either new read grant. A server before `-u crm` kept ordinary online behavior and refused protected dispatch with `not_ready` in the scoped checks. The successful update exit did not make P2 pass.

## Recorded release evidence

The table preserves the historical full-gate verdicts. The focused follow-ups below cover only their named cases. The scoped ledger recheck did not rerun P2 or P3; this documentation resolution did not rerun integration acceptance.

Run the positive phone tours in a fresh database initialized with `-i crm --skip-auto-install --with-demo`. With automatic installation enabled, `sms` adds an untraced Mail notification hook. The guard refuses writes that reach that hook, including a stage move. The CRM guard tests check that refusal separately; the positive tours do not change the guard.

| Gate | Verdict | Review evidence |
| --- | --- | --- |
| P1 · Desktop online parity | **unverified** | An ordinary save matched in PostgreSQL, and the pipeline pixels matched. The lead differed by 112 unmasked pixels. Full traffic, SQL and timing comparisons are absent. |
| P2 · Clean upgrade | **failed** | Both fixture families passed schema, relationship and filestore checks. Unmasked Mail audit rows, the Lost view change, a cron timestamp and legacy selection sequences prevented data or metadata equality. |
| P3 · Existing suite | **failed** | The comparison recorded 30 protected path differences, two missing pinned Hoot IDs, a changed skip set and gaps in positive module/preset execution. |
| B/C: flows and cold launch | **failed** | The native UI run had errors and reached its cap. An independent real cut left the root CRM header without the board or a useful fallback. A manifest and worker-header check does not prove offline relaunch. |
| Primary gate: Reconnection invariants | **not run** | B and C did not pass. Zero of 195 required cells ran. |
| F6 · Install and launch on devices; F10 · Dark mode, right-to-left and translations | **unverified** | Chrome and synthetic theme fixtures are supporting observations, not F6 or F10. |

### P3 · Existing suite

The P3 result comes from recorded Python test IDs, Hoot case results and the effective bundle and fixture comparison, not the process exit. The run reported 882 → 924 Python passes, eight common failures, three → four skips, and 12,170 → 12,614 successful Hoot cases. It reported one increased assertion count and no drop among the compared IDs, but the pinned `@web/core/autocomplete` case “select option while a search is pending” was missing in both presets. The pin contains that test in `addons/web/static/tests/core/autocomplete.test.js`; the branch difference is inherited. The effective `web.assets_unit_tests` and `web.assets_tests` and fixture checks do not establish positive coverage for every selected module. A nonempty filter that stops before a case verdict does not count.

`addons/crm/tests/__init__.py` appends four imports only. All five new Python test classes choose `post_install` and remove `at_install`. No new HTTP test class runs at install. The harness scripts do not use `test_*.py` names and are not imported by the initializer. The focused test-registration and route lint checks passed (2/2). The [test guideline](../../../skills/odoo-guidelines/guidelines/tests.md), [import check](../../../odoo/addons/test_lint/tests/test_test_holes.py), [controller guideline](../../../skills/odoo-guidelines/guidelines/controllers.md) and [route lint](../../../odoo/addons/test_lint/tests/test_routes.py) support those checks, not functional or authorization claims. Checkpoint A separately exercised real authenticated routes, missing route (404), pre-update refusal, changed protocol/registry refusal and a guarded commit.

#### Pinned menu cases

The [menu service test file](../../web/static/tests/webclient/menu_service.test.js) is byte-identical to the pin. Both cases passed in the integrated desktop selection (**149/149**, 1,382 assertions):

- “use stored menus, and don't update on load_menus return (if identical)”
- “use stored menus, and update on load_menus return”

Both seed `{debug:false}` through the test IndexedDB adapter and release the network reply after mount. The composite-key implementation missed both rows and timed out before any assertion. The restored debug key preserves the adapter contract; native reads still require a matching owner, registry and epoch. This focused run does not replace the failed P3 comparison.

In a separate retained-browser run, the desktop selection passed 83/84; the legacy progress bar mock channel failed. All 46 assigned capability cases passed, as did the prescribed headless selection in its scoped rerun. The mobile supplemental retry passed 71/71.

At integration, desktop Hoot failed 5/8 full branch runs; paired runs on the pre-feature base `ee8c13eaa57177845e36b2aee2d8717d013310dd` passed 5/5. Intermittent failures hit the kanban case “[Offline] keep facets name when coming back online”, the list case “[Offline] editable list (create)”, and the tag cases “[Offline] Many2ManyTagsField” and “[Offline] Many2ManyTagsField autopopulated”, followed by “Many2ManyTagsField with color: rendering and edition on desktop”. The store-settlement fix left the pinned tests unchanged; full desktop `@web` passed 4/4 runs with 6,576 cases each, and desktop Hoot also passed 1,568 `@mail` and 182 `@crm` cases. Mobile Hoot passed 4,025 `@web`, 78 `@mail` and 176 `@crm` cases; the CRM module suite passed 185/185, and the regression set had the same eight inherited failures in 941 cases. These runs are integration evidence, not a full P3 pin comparison: the harness rejects the branch because it does not descend from the required pin.

### F11 · Observability: local proof

The exact PostgreSQL catalog check and all 12 focused ledger and HTTP tests passed on the prescribed schema. In the scoped live rerun, Prometheus 3.5.5 and Grafana 12.4.17 agreed on readiness-only output and on all eight panels with an empty ready ledger, with seeded rows, and after cleanup. Cleanup kept the old operation with a recent duplicate and removed it only after that answer expired. See the [release report](offline_report.md#scoped-ledger-and-observability-checks) for the catalog and cleanup details.

**Historical D/F11:** [observability_check.py](../tests/offline_gate/observability_check.py) passed at `5b599f38161d309df6b7941f6c0699a0fb11d793`. It joined browser attempt spans to Odoo JSON guard logs and observed an interrupted attempt after Chrome restarted. It compared request, reply and effect counts separately. Prometheus 3.5.5 saw readiness go from 0 to 1 across the upgrade, and Grafana 12.4.17 queried all eight [dashboard](offline_dashboard.json) panels. No full D/F11 rerun or production monitoring deployment is claimed.

### Scoped worker and logout checks

The [supporting runs](offline_report.md#supporting-runs-not-replacements-for-acceptance) record 128/128 Chrome cases (1,505 assertions) across six worker and boot suites, including five logout handoff cases. The phone search slice passed 8/8 cases (89 assertions). Neither replaces P3 or the separate pinned menu failures.

After one online warm and a real TCP cut, the root pipeline showed 10 cards. A foreign database reached the neutral page. Removing two exact action rows showed the fallback before mount. The browser sent no action POSTs, and only the matching readiness generation was retired. These checks did not cover the full F1 matrix.

In the two-tab root logout run, only the offline-owner channel was blocked. The peer hid its CRM UI before the POST completed and reached anonymous sign-in after success. After the failed POST, the peer stayed locked and offered a keyboard retry. Both successful POSTs kept their 303 redirects. Full F7 and physical F6 remain unverified.

Known online clients bypass the worker's asset handler. After a worker wake, the first eligible image or static request from an unknown client can wait while the worker reads its saved bindings. That wait is outside the named desktop costs. The scoped desktop run saw no extra guard, readiness or session-probe requests and no extra RPC. It did not measure full traffic or speed parity.

## Pinned offline gaps: disposition

“Addressed” identifies the required feature seam, not a passed acceptance test. “Reported” leaves the stated baseline behavior in place.

| Gap | Disposition |
| --- | --- |
| D1: version changes delete pending writes | Addressed for protected CRM. The separate journal keeps its own schema version so read-cache updates cannot delete accepted work. Legacy queues are not migrated. |
| D2: unscoped visited state | Addressed. Owner-scoped state prevents reading another user's visit or search history. |
| D3: unscoped many2x and live-secret dependency | Addressed. Choices are scoped to owner and companies, and boot can use the persisted read key. |
| D4: unscoped menus and early fetch | The cache uses `{debug}` under a version scoped to the registry, database and user. Reads also require the row's owner-epoch stamp. Marked boot checks the scoped input without an eager menu request. Rows from legacy versions stay unread. |
| D5: translation miss awaits network | Marked boot passes the checked translation bundle to localization. The marked path no longer rereads the bundle or starts a refresh. The normal online refresh is unchanged. |
| D6: plaintext queued writes | Addressed for CRM by encrypted journal entries; reported for unclaimed models. |
| D7: replay without deduplication | Addressed for CRM by guarded attempts, receipts and a fence; reported for the generic sender. |
| D8: raw errors and discard only | Addressed for CRM by plain refusal reasons, review and tail retry; the legacy path is unchanged. |
| D9: timestamp order and merge | Addressed for CRM by transactional sequences; the legacy sender is unchanged. |
| D10: relaxed IndexedDB writes and silent open errors | Addressed at protected intake through strict transactions and refusal. The shared wrapper is unchanged. |
| D11: unrelated connectivity changes from keyed replies | Addressed. The sender settles tracked attempts; the ordinary connectivity listener ignores them. |
| D12: ping can stall or grow without bound | Reported. WIP - Minimal Change 2 excludes an unnamed runtime timer; the plan preserves the existing schedule. |
| D13: generic fallback after ambiguous send | Addressed for claimed models. The queue refuses them before local effect; protected CRM writes journal first. |
| D14: generic rule only covers some buttons | Addressed by CRM markers, capture and handler guards; the ordinary button rule stays in place. |
| D15: incomplete worker boot and root-only scope | The same worker serves both scopes and binds the saved shell and assets to the owner. A focused root launch passed after a single connected visit and a real TCP cut. It does not change the recorded F1 failure; F6 remains unverified without the physical install check. |
| D16: logout can bypass worker | Addressed by ending the page-side epoch before either original POST and notifying both registrations. |
| D17: button and chatter transports bypass ORM | Addressed with the optional button RPC seam and CRM-local mail hooks so accepted writes travel through the journal sender. |
| D18: saved RPC values have no source or time | Addressed with opt-in provenance; default reads and the quota purge keep their roles. |
| D19: `session.uid` removed at module load | Existing behavior preserved. Owner selection uses `user.userId` rather than reintroducing the removed field. |

## Reported issues and declined changes

| Finding | Disposition under WIP - Minimal Change 2 |
| --- | --- |
| Pinned divergence, absent autocomplete case, inherited protected test changes | The exact-release checks count them. Restoring unrelated upstream history or rewriting the branch is outside the authorized feature seams. No tests were skipped or weakened to make the comparison pass. |
| FE1-F14: two pinned menu timeouts | Resolved in the [focused run](#pinned-menu-cases), with both tests unchanged. The native cache still rejects unscoped reads. P3 remains failed for the separate comparison above. |
| Pinned desktop Hoot timing flakes: `@web/webclient/navbar` “can adapt with 'more' menu sections behavior” (extra adapt step); `@web/webclient/clickbot` “clickbot show rpc error when an error dialog is detected” (dialog clock one second later); `@web/webclient/barcode/barcode_scanner` “Barcode scanner crop overlay” (wait for the crop icon). | Paired focused runs reproduced all three on the pre-feature base. Reported, not fixed under Minimal Change: none of these paths contains feature code. |
| CRM initializers, Ruff 0.16.1: `controllers/__init__.py:3` (`I001`); `models/__init__.py:1` (`UP009`) and `:4` (`I001`); `tests/__init__.py:1` (`UP009`) and `:4` (`I001`). | All five import-order (`I001`) and encoding-header (`UP009`) diagnostics match at the pin and checkout. Declined formatting-only cleanup; the feature does not need it. |
| Native bearer-route comment describes NULL scope inaccurately; inherited AES-GCM options include an ignored `length` and a misleading counter comment | Not part of the new guard or the read-key integration. No unrelated auth or crypto cleanup. |
| RPC cache can join an expired pending read via `.then` on null; legacy cache change/failure logic uses truthiness | Reported. The requested timestamp/source seam does not authorize a broader cache behavior change. |
| Search autofill ID/name advisory, existing Probability field and Lost/identity wizard label or autocomplete diagnostics, stock Back target and quick-create Cancel/focus behavior | Reported. Changing pinned inputs, toolbar or shared accessibility behavior beyond the new controls would leave the authorized hooks. Source did not change to suppress Chrome diagnostics. |
| Baseline progress/rotting markup lacks a focusable reason | The CRM marker extension exposes the reason in degraded CRM without editing the stock template. Wider styling and unrelated markup cleanup were declined. |
| Community dark-named bundle retains light surfaces and `color_scheme()` returns light | Reported. No parallel CRM theme or global palette change. Synthetic token and RTL checks did not prove F10. |
| PLS invalid/empty-date cases differ at the UTC/Brussels date boundary on both trees | Reported. Private fixture alignment was used for the rerun; product date behavior and the test itself stayed unchanged. |
| Normal Mail auditing of new access records, plus legacy sequence variance | Kept native audit behavior. Focused journal/ACL checks saw one or two messages for one or two grants; the P2 comparison did not mask them. Suppressing existing audit effects is outside the requested schema addition. |
| DB1-F04: index the duplicate-time metric | Declined under Minimal Change. AAP §§0.4.4 and 0.9.1 (P2) require the exact four operation indexes apart from the primary key, including plain `(create_date)`. The optimization would replace a required key or add an unplanned index. The exact duplicate count scans retained history by `last_duplicate_date`. |
| Test suite could not collect a direct `@web/start` import | Declined a manifest or shared test infrastructure change. The focused scope suite used available hooks instead. |
| Older Web router failure seen on the worker lane | Not independently reproduced on the pin. Reported without calling it a baseline failure or a passed broad Web suite. |
| BroadcastChannel unavailable to the whole page | The pinned `CheckIdentity` constructor also uses BroadcastChannel without a fallback. Reported separately; no shared identity-dialog rewrite. In the earlier root logout run, only the offline-owner channel was blocked. The peer-login placeholder race was separate and pre-existing. The focused result does not establish cross-tab redaction. |

The earlier review recorded feature defects, **not** baseline exceptions: header-only cold boot in an independent tab, in-app Back refusing a saved pipeline that native Back could reach, missing Review and Why controls, inert progress, and an old lead name when reopening a pending rename. The later [focused root run](offline_report.md#supporting-runs-not-replacements-for-acceptance) reached the pipeline and handled exact action eviction before mount. It did not rerun all of F1. The recorded B, C and F1 verdicts remain failed.

Integrated Hoot passed 170/182 desktop and 154/176 mobile on one runner revision. The run did not establish that all failures were inherited. Earlier Rainbowman and form tour timeouts passed in later scoped or integrated reruns. Regenerating private fixtures cleared stale generated-asset references without product code changes or test exclusions.

## Feature hunk trace

Read the trace in order: the final release record supplies the original coordinates, and the controls checkpoint supersedes them where it checked its touched paths. The extra Web row records the boot follow-up; the two reconciled document rows use their merged lengths. The tables trace the authored paths to §§0.2.6 and 0.7.1, or flag an integration outside that map. The `offline_plugin.js` hunks and the `offline_store_scoping.test.js` extent use the pin-to-merged-tree diff after the store-settlement fix. The tables do not certify the merged index: recheck source coordinates after the integration for the other rows.

In the modified-file table, each `-old +new` pair is a zero-context Git hunk coordinate. A comma gives the line count; one line is implied when the count is omitted. The requirement and integration point at right apply to each listed hunk unless a narrower span is given. Added files have one hunk each.

### Modified paths

| Path | Recorded hunks | Requirement and §0.7.1 integration |
| --- | --- | --- |
| `addons/crm/controllers/__init__.py` | `-4,0 +5` | REQ-3/4/5, INV-3/4 · register guarded routes |
| `addons/crm/models/__init__.py` | `-21,0 +22,2` | REQ-3/6, INV-3 · register ledger and fence |
| `addons/crm/security/ir.access.csv` | `-35,0 +36,2` | REQ-4, INV-4 · read-only administrative grants |
| `addons/crm/static/src/views/crm_control_panel.js` | `-0,0 +1`; `-1,0 +3,3`; `-2,0 +7,12`; `-4,0 +21`; `-7,0 +25`; `-8,0 +27,100` | REQ-1/2/3/5, INV-5/7 · status, missing-view recovery and saved-only switching. On insecure HTTP, honor the stock leave veto before loading view descriptions. Keep the panel on a connection drop and pass the resolved view ID on success. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | `-0,0 +1,16`; `-1,0 +18,6`; `-2,0 +25,5`; `-3,0 +31,32`; `-6,17 +65,86`; `-24 +152,9`; `-27,5 +163,33`; `-33,4 +197,14`; `-38,2 +212,3`; `-41,2 +216,8`; `-44,3 +225,5`; `-47,0 +231,2`; `-49,3 +234,17`; `-53 +252`; `-63,0 +263,1007`; `-69,0 +1276,3` | REQ-1/2/3/4/5, INV-1/3/4/5/7, D13/D14/D17/D18 · form record, model, cache, field markers, eligible actions and Lost handoff |
| `addons/crm/static/src/views/crm_kanban/crm_column_progress.js` | `-4,0 +5,2`; `-18,0 +21,33` | REQ-2/5, INV-5, D14 · refuse progress filtering before an effect |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | `-0,0 +1,14`; `-1,0 +16,5`; `-2,0 +22,34`; `-7,0 +61,720`; `-12,6 +784,0`; `-20 +786,0`; `-25 +791,9`; `-27,3 +801,10`; `-30,0 +812,155`; `-33,0 +970` | REQ-1/2/3/4, INV-1/2/4/5, D13/D18 · keyed model, pending overlays, scoped reload and dependent stage moves. Keep the mounted board when an insecure refresh drops. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_renderer.js` | `-0,0 +1,4`; `-4,0 +9,2`; `-15,0 +22,2`; `-16,0 +25,112` | REQ-2/3/5, INV-4/5/7 · quick-create and record components, pending focus and stage-only sort |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_view.js` | `-0,0 +1,2`; `-2 +4,6`; `-9,0 +17,57`; `-11,0 +76`; `-17,0 +83,131`; `-18,0 +215,149`; `-26,0 +372,93` | REQ-1/2/4/5, INV-4/5/7 · Layout, saved-search recovery, New and live quick-add guards; view props carry the resolved ID from the insecure switch. |
| `addons/crm/static/src/views/crm_list/crm_list_view.js` | `-1 +1,6`; `-2,0 +8`; `-6,0 +13,733`; `-9,6 +748,3` | REQ-1/2/3/4/5, INV-4/5/7, D18 · read-only list, keyed transport limits, cache and missing-state recovery; view props retain optional columns by resolved view ID. |
| `addons/crm/static/src/views/crm_search_model.js` | `-6,0 +7,11`; `-21,0 +33,14`; `-24,3 +48,0`; `-28 +50,18`; `-38,4 +76,0`; `-43,2 +77,0`; `-45,0 +79,6`; `-46,0 +86,3`; `-50,4 +92,116`; `-64,4 +217,0`; `-69 +219,8`; `-77,6 +234,12`; `-86,2 +249,3`; `-99,6 +262,0`; `-105,0 +264,4`; `-115,10 +276,0`; `-126 +278`; `-129,2 +281,6`; `-135 +291`; `-143,2 +299,14`; `-148,4 +315,0`; `-152,0 +317,3`; `-192,5 +358,0`; `-197,0 +360,6`; `-210,3 +378,41`; `-214,4 +419,0`; `-219,2 +421,8`; `-223 +430,0`; `-231,5 +437,0`; `-236,0 +439,3` | REQ-1/2/4, INV-4/5/7, D2 · restore snapshots, team scope and saved search provenance |
| `addons/crm/tests/__init__.py` | `-21,0 +22,4` | REQ-7 · import the four new offline test modules |
| `addons/crm/wizard/crm_lead_lost_views.xml` | `-7 +7` | REQ-2/3, INV-5/7 · Lost wizard controller selection |
| `addons/web/static/src/core/crypto.js` | `-5,0 +6,37`; `-9,8 +46,5` | REQ-1/4, INV-4, D3 · native read keys and key wrapping |
| `addons/web/static/src/core/network/rpc_cache.js` | `-4,0 +5`; `-23,0 +25`; `-29,0 +32`; `-36,0 +40,4`; `-111,0 +119`; `-115,0 +124`; `-130,0 +140,13`; `-138 +160,4`; `-140,0 +166`; `-143 +169`; `-145,0 +172,8`; `-147,0 +182,2`; `-188,0 +225,3`; `-202,2 +241`; `-222,2 +260`; `-231,2 +268,4` | REQ-1, D18 · optional provenance and failed-refresh handling for opted-in reads |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-2 +1,0`; `-6,0 +6`; `-12,0 +13`; `-16,0 +18,14`; `-19,0 +35,2`; `-21 +38,2`; `-24,0 +43,36`; `-50,0 +105`; `-60,2 +115,2`; `-63,2 +118,17`; `-77 +147`; `-78,0 +149,3`; `-80,0 +154,27`; `-95,2 +195,21`; `-105,0 +225`; `-107 +227`; `-118 +238,6`; `-122,11 +247,2`; `-141 +256,0`; `-172,0 +288`; `-174,0 +291,2`; `-202,2 +320`; `-205,10 +321,0`; `-216,2 +323,31`; `-229,0 +366,7`; `-238 +381`; `-251,11 +394,39`; `-263 +434,10`; `-264,0 +445`; `-271,0 +453,6`; `-296,0 +484,2`; `-298,2 +487,12`; `-301,3 +499,0`; `-306,2 +502,4`; `-309,0 +508,5`; `-311,10 +514,19`; `-324 +536,13`; `-327,3 +551,31`; `-345,7 +597,7`; `-354 +606`; `-357 +609`; `-376,2 +628,73`; `-380,5 +702,0`; `-386,3 +704,19`; `-390,8 +724,8`; `-398,0 +733,5`; `-400 +739,3`; `-474,0 +816,504`; `-479 +1324,4` | REQ-1/3/4, INV-1/2/3/4/6, D2/D3/D11/D13 · journal sender, connectivity, scoped visits and many2x, legacy exclusion. REQ-3/REQ-4, D2: wait for saved visits and search writes (175–176, 285–286, 319–354, 393–446, 703–742). D3: wait for many2x writes, decode each label once and check the owner alongside the cache read (484–582, 597–604). REQ-2, INV-5: show a warning when the legacy queue refuses a claimed write (68–78, 452–458). REQ-3, INV-1/3: check eligibility before journal intake and call the retirement hook after settlement (902–939, 1275–1307). |
| `addons/web/static/src/core/session/check_identity.js` | `-3,0 +4`; `-143,0 +145` | REQ-4, INV-4, D16 · end owner before identity-dialog logout |
| `addons/web/static/src/service_worker.js` | `-4,3 +4,2`; `-8 +7,8`; `-11,8 +17`; `-21,4 +20,3`; `-26,12 +24,26`; `-39,3 +51,24`; `-43,10 +76,21`; `-54,3 +98,3`; `-58,3 +102,5`; `-62,3 +108,8`; `-66,5 +117,8`; `-78,6 +132,10`; `-85,12 +143,65`; `-98,3 +209,2`; `-102,2 +212,10`; `-105 +223,2`; `-130,0 +250`; `-131,0 +252,17`; `-133,2 +270`; `-136 +272,20`; `-213,0 +369,197`; `-215,0 +568`; `-231,2 +584,6` | REQ-1/4/5, INV-4/7, D15/D16 · scope, navigation and owner binding, fetch, precache and logout messages |
| `addons/web/static/src/start.js` | `-3,0 +4,7`; `-36 +43,5`; `-41 +52,22`; `-65,0 +98,7` | REQ-1/4, INV-4/7, D4/D5 · before-mount checks, offline read key and deferred owner registration |
| `addons/web/static/src/views/view_service.js` | `-44,0 +45,29`; `-69,37 +98,4` | REQ-1, INV-4 · extra Web integration outside the §0.7.1 map. Shares the existing `get_views` request builder with marked boot so preflight checks the same cache key as the normal view load. |
| `addons/web/static/src/webclient/actions/action_plugin.js` | `-1627 +1627` | REQ-3, INV-3/7, D17 · optional callback at `call_button` |
| `addons/web/static/src/webclient/menus/menu_service.js` | `-1 +1`; `-2,0 +3,11`; `-4 +15`; `-48 +58,0`; `-50,2 +60,8`; `-52,0 +69,11`; `-54,2 +81,9`; `-57,3 +91,6`; `-64 +101,3`; `-70 +109` | REQ-4, INV-4, D4 · scoped cache version, row, refresh and late-response fence |
| `addons/web/static/src/webclient/user_menu/user_menu_items.js` | `-12,0 +13`; `-123,0 +125` | REQ-4, INV-4, D16 · end owner before user-menu logout |

Read the largest changed seams as follows: the form record captures partner expectations and handles strict saves before the model attaches provenance and the controller gates actions. The kanban model applies overlays before the grouped-move and reload hooks.

In the offline plugin, lines 6–294 cover imports, error handling, setup, keys and connectivity. Lines 319–446, 484–582, 597–616 and 628–742 cover scoped visits and many2x reads and writes. Lines 452–458 and 1324–1327 exclude claimed writes and rows from the legacy queue. Lines 816–1318 implement guarded intake, sending and settlement.

The worker hunks at 4–124 define its scoped cache and shell reads; 132–224 bind navigation and logout; 250–291 route fetches; 369–589 handle resource publication and owner messages.

### Added paths

| Path | Recorded added lines | Requirement and §§0.2.6/0.7.1 role |
| --- | --- | --- |
| `addons/crm/controllers/offline.py` | 1–829 | REQ-3/4/5, INV-3/4/7 · guard, routes, readiness, metrics and worker |
| `addons/crm/doc/offline_dashboard.json` | 1–216 | REQ-7 · §0.10.2, one panel per metric |
| `addons/crm/doc/offline_decision_log.md` | 1–134 | REQ-8 · §0.10.3, rationale and deviations, including fixed reasons by control kind and pending preview lifetime |
| `addons/crm/doc/offline_report.md` | 1–287 | REQ-8 · §0.11.1, release evidence and limits |
| `addons/crm/doc/offline_traceability.md` | 1–152 | REQ-4/6/8 · §0.10.3, both directions of persistence mapping |
| `addons/crm/models/crm_offline_journal.py` | 1–17 | REQ-3/6, INV-3 · server journal fence |
| `addons/crm/models/crm_offline_operation.py` | 1–82 | REQ-3/6, INV-3 · ledger, retention and metrics |
| `addons/crm/static/src/offline/crm_chatter_offline.js` | 1–735 | REQ-1/2/3/4, INV-4/5 · scoped capture, note and mark-done transport, pending badges |
| `addons/crm/static/src/offline/crm_chatter_offline.xml` | 1–52 | REQ-1/4/5, INV-4/7 · history/activities age and gaps; REQ-3/5 · pending or refused notes |
| `addons/crm/static/src/offline/crm_install_item.js` | 1–36 | REQ-5 · native mobile menu link to the existing scoped installer, regardless of the current app |
| `addons/crm/static/src/offline/crm_kanban_quick_create.js` | 1–214 | REQ-2/3/5, INV-1/5/7 · inline create without offline onchange |
| `addons/crm/static/src/offline/crm_kanban_record.js` | 1–260 | REQ-2/3/4/5, INV-4/5/7 · pending card, scope guard and eligible stage moves |
| `addons/crm/static/src/offline/crm_kanban_record.xml` | 1–73 | REQ-2/4/5, INV-4/5/7 · pending state, named preview and keyboard stage controls |
| `addons/crm/static/src/offline/crm_keyed_orm.js` | 1–161 | REQ-2/3/4, INV-1/3/4/5/7 · keyed transport and ordinary fallback |
| `addons/crm/static/src/offline/crm_lead_lost_form.js` | 1–110 | REQ-2/3/5, INV-1/3/5/7 · guarded mobile wizard intent and interrupted opening handoff |
| `addons/crm/static/src/offline/crm_lost_offline_dialog.js` | 1–109 | REQ-2/3/4/5, INV-1/4/5 · one lead, saved reasons and closing note |
| `addons/crm/static/src/offline/crm_lost_offline_dialog.xml` | 1–43 | REQ-2/5, INV-5 · offline Lost modal and focus |
| `addons/crm/static/src/offline/crm_offline_boot_check.js` | 1–137 | REQ-1/4/5, INV-4/7 · recovery route and readiness before startup |
| `addons/crm/static/src/offline/crm_offline_capabilities.js` | 1–293 | REQ-2/4, INV-4/5/7 · capability and field decisions |
| `addons/crm/static/src/offline/crm_offline_gate.js` | 1–537 | REQ-2/4/5, INV-5/7 · capture across views and overlays (F2). Describe refused controls, not dialog containers, and group visible refusals by kind using the activation decision. |
| `addons/crm/static/src/offline/crm_offline_helper.js` | 1–138 | REQ-1/4/5, INV-4/7 · saved alternatives and Back |
| `addons/crm/static/src/offline/crm_offline_helper.xml` | 1–22 | REQ-1/2/4/5, INV-4/5/7 · missing-data recovery; mark the saved-search explanation for the reasons panel |
| `addons/crm/static/src/offline/crm_offline_markers.xml` | 1–213 | REQ-2/4/5, INV-5/7 · check degraded mode first and keep eligibility separate from refusal. Mark Quick Add at KanbanHeader, extend CRM progress, retain the saved rotting badge and wire the install link's menu-close callback. |
| `addons/crm/static/src/offline/crm_offline_operations.js` | 1–500 | REQ-2/3/4, INV-2/3/4/5 · guarded request and result mapping; project pending batch fields by target and identify the blocked entry's prerequisite action |
| `addons/crm/static/src/offline/crm_offline_reasons.js` | 1–249 | REQ-1/2/3/4/5, INV-4/5 · fixed labels by control kind, 24-hour saved times, distinct pause terms and the rep's own refused selections |
| `addons/crm/static/src/offline/crm_offline_review.js` | 1–230 | REQ-3/4/5, INV-2/4 · show the active send and authorized pending labels; render note and Lost feedback as text. Limit Open, retry and discard to the current scope and report failures in the row. |
| `addons/crm/static/src/offline/crm_offline_review.xml` | 1–87 | REQ-3/4/5, INV-4/7 · Review states and recovery actions; disable busy row controls and isolate the direction of notices and errors |
| `addons/crm/static/src/offline/crm_offline_service.js` | 1–1661 | REQ-1/2/3/4/5, INV-4/5/7 · revalidation, status, readiness, gate lifecycle and scoped worker. Filter Review targets by scope, recheck Open, expose the active send key and clear insecure loss state on reconnect. |
| `addons/crm/static/src/offline/crm_offline_status.js` | 1–115 | REQ-1/2/3/4/5, INV-4/5/7 · queue, age and Review; refresh reasons from live controls and match pending fields to each batch target |
| `addons/crm/static/src/offline/crm_offline_status.scss` | 1–12 | REQ-5, INV-7 · offline status/review styles |
| `addons/crm/static/src/offline/crm_offline_status.xml` | 1–67 | REQ-1/2/3/4/5, INV-4/5/7 · panel mount and labelled reason rows; unsaved view switches stay focusable without an availability marker |
| `addons/crm/static/src/offline/crm_offline_store.js` | 1–649 | REQ-1/4, INV-4/6 · encrypted saved data and epoch/company scope |
| `addons/crm/static/src/views/crm_form/crm_form.xml` | 1–38 | REQ-1/2/4/5, INV-4/5/7 · status slot, held or missing data recovery and eligible mobile form controls |
| `addons/crm/static/tests/crm_offline_capabilities.test.js` | 1–1829 | REQ-2/7, INV-5 · F2 checks for mounted controls, refused variants, and gate teardown. Live reasons stay separate by kind without repeats within a kind. |
| `addons/crm/static/tests/crm_offline_chatter.test.js` | 1–1380 | REQ-1/3/4/7 · F3, V18 and V19 client behavior |
| `addons/crm/static/tests/crm_offline_lost.test.js` | 1–664 | REQ-2/3/4/7, INV-5 · offline dialog, online Lost intent, mobile cutover, unchanged desktop wizard and refusal when lost reasons are not saved |
| `addons/crm/static/tests/crm_offline_operations.test.js` | 1–1199 | REQ-3/4/7, INV-3/4 · guarded requests and keyed settlement; check the active session-expiry sentence |
| `addons/crm/static/tests/crm_offline_quick_create.test.js` | 1–911 | REQ-2/3/5/7, INV-5 · quick-add cutover, pending preview and dependent moves (V8/V9, G9) |
| `addons/crm/static/tests/crm_offline_search.test.js` | 1–696 | REQ-1/2/4/5/7, INV-4/5/7 · saved extent, search and team scope. Check focusable refusal, HTTPS guidance without a readiness request, recovery after reconnect, the leave veto and optional columns under the resolved List view ID. |
| `addons/crm/static/tests/crm_offline_status.test.js` | 1–1217 | REQ-1/3/4/5/7, INV-2/4/7 · visibility, reachable Review actions, scope and feedback, and dark/RTL checks (F2/F4/F10). Read the native journal independently to check tail retry, cascade discard and protection of pending or paused work. |
| `addons/crm/static/tests/tours/crm_offline_mobile_tour.js` | 1–413 | REQ-2/5/7, INV-5 · checkpoint B, F4 and F5 mobile flow; activate the install link by touch and exercise rotting refusal by touch and Enter |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1–908 | REQ-7 · real fixture Chrome, restart and client evidence |
| `addons/crm/tests/offline_gate/fixtures.py` | 1–654 | REQ-7 · isolate baseline and candidate fixtures |
| `addons/crm/tests/offline_gate/observability_check.py` | 1–829 | REQ-7 · checkpoint D/F11 local signals and dashboard |
| `addons/crm/tests/offline_gate/parity.py` | 1–1015 | REQ-7, INV-7 · P1 traffic, rendering and timing |
| `addons/crm/tests/offline_gate/pg_observer.py` | 1–454 | REQ-7, INV-3 · committed business/ledger observations |
| `addons/crm/tests/offline_gate/run_gate.py` | 1–968 | REQ-7/8 · isolate and record independent gates and checkpoints |
| `addons/crm/tests/offline_gate/scenarios.py` | 1–1633 | REQ-7 · real-cut, secondary and further scenario matrix |
| `addons/crm/tests/offline_gate/suite_report.py` | 1–1018 | REQ-7/8 · P3 comparison and exact-index review |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 1–549 | REQ-7 · controlled connection cuts and dispatch/reply evidence |
| `addons/crm/tests/offline_gate/upgrade_check.py` | 1–584 | REQ-6/7 · P2 pinned controls, data, metadata, schema and filestore |
| `addons/crm/tests/test_crm_offline_guard.py` | 1–954 | REQ-3/4/7, INV-3/4 · guard outcomes and effects |
| `addons/crm/tests/test_crm_offline_ledger.py` | 1–316 | REQ-3/4/6/7, INV-3 · ledger, fence, access and retention |
| `addons/crm/tests/test_crm_offline_routes.py` | 1–457 | REQ-4/5/7 · readiness, auth, worker and fail-closed F8 |
| `addons/crm/tests/test_crm_offline_ui.py` | 1–609 | REQ-2/5/7, INV-5/7 · Chrome HttpCase checks the installer tab and no lead request on rotting refusal. On healthy desktop, detect any offline chatter UI, including attribute-only changes, and identify priming by request shape rather than page size. |
| `addons/web/static/src/core/offline/offline_journal.js` | 1–817 | REQ-3/4, INV-1/2/4/6, D1/D6/D9/D10 · durable intake, retirement and traces |
| `addons/web/static/src/core/offline/offline_scope.js` | 1–676 | REQ-1/4, INV-4, D2–D4/D16/D19 · owner, keys, boot and logout |
| `addons/web/static/tests/core/network/rpc_cache_provenance.test.js` | 1–364 | REQ-1/7, D18 · saved time/source and native default |
| `addons/web/static/tests/core/offline/offline_journal.test.js` | 1–720 | REQ-3/4/7, INV-1/2/4/6 · journal transactions, format and traces |
| `addons/web/static/tests/core/offline/offline_keyed_queue.test.js` | 1–789 | REQ-3/4/7, INV-1/2/3/4/7 · sender eligibility and settlement |
| `addons/web/static/tests/core/offline/offline_scope.test.js` | 1–875 | REQ-1/4/7, INV-4 · epoch, boot, keys and logout |
| `addons/web/static/tests/core/offline/offline_store_scoping.test.js` | 1–724 | REQ-4/7, INV-4, D2–D4 · owner and company-scoped reads |
| `addons/web/static/tests/webclient/actions/action_button_rpc.test.js` | 1–238 | REQ-3/7, INV-7, D17 · injectable transport and native path |
| `addons/crm/doc/offline_pull_request.md` | 1–424 | REQ-8 · §§0.10.4–0.10.5, review evidence and hunk trace |

## Comment and docstring audit

The earlier staged audit reported no parse errors. In the feature paths, it found 38 new or changed comment blocks and 66 new or changed docstrings, counting JSDoc metadata as docstrings. It matched 217 blocks to the pin and found 40 old entries removed or changed. These counts are historical. License, encoding and loader directives are exempt. The `offline_plugin.js` row cites merged source lines after the store-settlement fix. The [ASCII punctuation guideline](../../../skills/odoo-guidelines/guidelines/comments.md) governs source prose and commit text, not Markdown punctuation or fixture data.

The mechanical search checks both comment rules, including process or acceptance terms, banners, disabled code and ticket-tagged task markers. It flagged a standalone `@override` and a changed `@typedef` in the feature paths. They are tooling annotations, but the classifier did not exempt them. The full pin comparison also had unresolved flags. The table preserves the dispositions; only the `offline_plugin.js` row uses final merged line numbers. It does not establish a clean whole-set audit.

| File | Comment lines and disposition | Docstring lines and disposition |
| --- | --- | --- |
| `addons/crm/controllers/offline.py` | Kept: 247: key lock spans the independent refusal commit; 383: native authorization owns company refusal; 477: activity rollback must suppress callbacks even when the caller receives False; 685: SMS wrapper passes non-SMS feedback and notes through | None |
| `addons/crm/models/crm_offline_operation.py` | None | 51: kept for purpose, output or a caller constraint |
| `addons/crm/static/src/offline/crm_chatter_offline.js` | Kept: 473: normal mail insertion can mutate the response | None |
| `addons/crm/static/src/offline/crm_kanban_quick_create.js` | Kept: 52: placeholders are not explicit input | None |
| `addons/crm/static/src/offline/crm_keyed_orm.js` | Kept: 39: global error handling follows nested causes; 152: the inherited save catch does not forward its error | 82: kept for purpose, output or a caller constraint |
| `addons/crm/static/src/offline/crm_lead_lost_form.js` | Kept: 87: the forward receives evaluated context without saving a wizard | None |
| `addons/crm/static/src/offline/crm_offline_capabilities.js` | None | 252: kept for purpose, output or a caller constraint |
| `addons/crm/static/src/offline/crm_offline_gate.js` | Kept: 350: delegated handlers can act on non-controls; 382: shared commands can take shortcut precedence; 414: Tab must not select a refused suggestion | 249: kept for the disposal contract |
| `addons/crm/static/src/offline/crm_offline_operations.js` | Kept: 84: missing partner comparison drops the forced value; 376: Save and Next returns a different lead | None |
| `addons/crm/static/src/offline/crm_offline_reasons.js` | Kept: 163: paused owners must not see counts | None |
| `addons/crm/static/src/offline/crm_offline_store.js` | Kept: 144: WebCrypto can outlive an IndexedDB task | 304: kept for purpose, output or a caller constraint |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | Kept: 730: native multi-save reuses one catch slot synchronously | None |
| `addons/crm/static/src/views/crm_list/crm_list_view.js` | Kept: 529: inherited fallback mounts without props | None |
| `addons/crm/static/src/views/crm_search_model.js` | None | 207: retained override metadata; mechanical flags remain |
| `addons/crm/static/tests/crm_offline_operations.test.js` | Kept: 85: storage lifetime follows the page; 1013: an ended epoch cannot rejoin | None |
| `addons/crm/static/tests/crm_offline_search.test.js` | Kept: 538: mock history cannot change the native boot URL | None |
| `addons/crm/tests/offline_gate/cdp_client.py` | Kept: 298: detached-target errors can omit a session ID | 149, 353, 422, 507, 582, 587, 662, 674, 746: kept for purpose, output or a caller constraint |
| `addons/crm/tests/offline_gate/fixtures.py` | None | 163, 266: kept for purpose, output or a caller constraint |
| `addons/crm/tests/offline_gate/observability_check.py` | Kept: 211: column legend for the metrics fixture; 480: sign-in cookie must survive the Chrome kill | 57, 751–755: kept for purpose, output or a caller constraint |
| `addons/crm/tests/offline_gate/parity.py` | None | 41, 50, 71, 213, 231, 964–970: kept for purpose, output or a caller constraint |
| `addons/crm/tests/offline_gate/pg_observer.py` | None | 80–83, 112, 118, 138, 146, 153–158, 257, 269, 285, 290, 332, 371, 380, 405, 425, 430–433: kept for purpose, output or a caller constraint |
| `addons/crm/tests/offline_gate/run_gate.py` | Kept: 261: Chrome IPC has a path-length limit | 939: kept for purpose, output or a caller constraint |
| `addons/crm/tests/offline_gate/scenarios.py` | None | 135, 156, 160, 199, 846–853, 1023, 1317, 1367: kept for purpose, output or a caller constraint |
| `addons/crm/tests/offline_gate/suite_report.py` | None | 531–536, 949–956: kept for purpose, output or a caller constraint |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | None | 27, 48, 163, 221, 232, 244, 256, 268, 290: kept for purpose, output or a caller constraint |
| `addons/crm/tests/offline_gate/upgrade_check.py` | None | 553–561: kept for purpose, output or a caller constraint |
| `addons/crm/tests/test_crm_offline_routes.py` | Kept: 242: repeated flushing would repeat the outer registry signal | None |
| `addons/web/static/src/core/network/rpc_cache.js` | None | 22–34: retained cache options type and epoch units; mechanical flags remain |
| `addons/web/static/src/core/offline/offline_journal.js` | Kept: 130: an idle transaction can close before WebCrypto finishes | None |
| `addons/web/static/src/core/offline/offline_plugin.js` | Kept: 58: insertion order encodes search recency; 739: the visited signal observes only top-level entries; 1124: the next sender wakeup handles a failed journal read; 1183: identity confirmation must not replay outside the journal | 147, 246–251, 816: kept for purpose, output or a caller constraint |
| `addons/web/static/src/core/offline/offline_scope.js` | Kept: 136: worker cleanup is not the authority fence; 168: an unbound worker navigation can expire before render; 253: storage failure cannot restore local access | None |
| `addons/web/static/src/service_worker.js` | Kept: 4: ESLint global directive, not explanatory prose; 175–176: opaque redirects hide the Location needed to identify expiry | None |
| `addons/web/static/src/webclient/menus/menu_service.js` | Kept: 66: versioning prevents old owner data from being read | None |
| `addons/web/static/tests/core/offline/offline_journal.test.js` | Kept: 64: the fault must follow the schema writes | None |

Removed or replaced pinned blocks, by **old** line:
- `crm_form.js`: 6–22, 30, 31, 35, 36.
- `crm_kanban_model.js`: 12–17, 20, 28.
- `crm_search_model.js`: 24–26, 38–41, 43–44, 50–53, 64–67, 77–82, 86, 99–104, 115–124, 129, 148–151, 192–196, 210–212, 214–217, 219, 220, 223, 231–235.
- `offline_plugin.js`: 77, 121–135, 206, 211, 259, 260, 380–384, 388.
- `rpc_cache.js`: 21–31.
- `service_worker.js`: 13, 15, 45, 62, 133.

These removals are limited to the changed form, kanban, search, provenance, queue and worker seams. In the earlier audit, no feature comment matched the prohibited process terms or the non-ASCII punctuation scan. The historical digest-bound rerun still flagged `crm_search_model.js:207` and `rpc_cache.js:22` and left 63 comment records, 80 source-volume records and 85 other prose path records pending. It accepted the earlier prose record, not the whole-set gate.

## Prose validation

Technical review gives V2, V3, V6 and V7 priority, with V1 and V5 at reduced weight. Short-form review scores V2 (Do not ramble), V3 (Keep it simple) and V6 (Say what you mean). Code, inline code and credited quotations are excluded. This section is the validator record, not part of the prose scored for this review.

### Technical text: historical reviews

The recorded reviews check whether the text respects people (V9), helps readers find what matters (V10), uses words a colleague would say (V11) and speaks frankly about limits (V12). A7 checks functional dialogue; none of the reviewed pieces contains authored dialogue.

| Piece | Earlier verdict and scorecard | V9–V12 | A7 | Scope |
| --- | --- | --- | --- | --- |
| [Release report](offline_report.md) | **NEEDS WORK → CLEAN**. First pass: V3, V6, V7 and A8 soft; remaining V1–V8/A1–A10 passed. Revised: all 18 scored principles passed. | Pass | Not applicable | The earlier harness validated its review record. The report names the release blockers first and distinguishes the rep's choices from system limits. |
| [Decision log](offline_decision_log.md) | **NEEDS WORK → CLEAN**. The earlier handoff reports three applied rewrites; it does not supply the draft quotes or individual scores. | Pass | Not applicable | The table gives alternatives, reasons, risks and deviations, including what each decision means for reps. |
| Guard and form decision-log and traceability edits | **CLEAN**. V1–V8 and A1–A6/A8–A10 passed. | Pass | Not applicable | The earlier review distinguished pending from rejected, explained the contact-read limit, and identified the source of each new journal value. |
| P1, P2 and F11 gate decisions | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass; no violations. | Pass | Not applicable | Revised gate decision rows only, not full gate results. |
| Overlapping history entry and cache mapping | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass. | Pass | Not applicable | The decision and matrix distinguish request order from saved age and state the limit of cross-page clock ties. |
| Scoped chatter drafts and first-use note text | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass. | Pass | Not applicable | The decisions distinguish editor recovery from accepted work. The matrix maps editor text to the journal and the wire body to the server. |
| [Traceability matrix](offline_traceability.md) | **NEEDS WORK → CLEAN**. First pass: V2/A9 soft, V3/A2 hard. Revised: V1–V12 and A1–A6/A8–A10 passed; A7 did not apply. | Pass | Not applicable | The earlier document check covered 48 families, 67 table rows and 27 links, with schema and access checks. It was not a runtime check. The matrix gives readers a key for following the mappings in either direction. |
| [Dashboard](offline_dashboard.json) | **CLEAN**. V1–V8 and A1–A10 passed for all 20 items; no violations or rewrites. | Pass | Not applicable | Title line 2, datasource line 8, readiness labels 30–31 and panel titles/descriptions 19–20, 56–57, 80–81, 101–102, 125–126, 149–150, 173–174 and 197–198. No annotation copy. The text says what each panel can show and when data is absent. |
| Revised ledger passages in the decision log, release report, traceability matrix and pull request | **CLEAN** for the earlier ledger review. V1–V8 and A1–A6/A8–A10 passed; A7 did not apply. | Pass | Not applicable | **CLEAN** after the ledger wording revision: V1–V12 and A1–A6/A8–A10 pass. The text states the scan cost, what was checked after restoration and which proof is historical. |
| Pull request review | **NEEDS WORK → CLEAN**. First pass: V7/A8 hard on the registration sentence below; V3/A2 soft on the pin sentence. Revised: V1–V12 and A1–A6/A8–A10 passed; A7 did not apply. | Pass | Not applicable | Narrative, evidence tables and dispositions, excluding the validator record. Other scored principles passed in the first review. The review says why the branch is not ready to release. |
| Feature scope and trace update | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass; no rewrites needed. | Pass | Not applicable | The checkpoint review covered the 86-path scope correction, historical evidence labels, and hunk and comment rows on that revision. |
| Harness evidence and run definitions | **CLEAN** for the earlier CDP, parity, upgrade and scenario review. V2/V3/V6/V7 and applicable A1–A10 passed except one retained V3 soft in scenario diagnostics. | Pass | Not applicable | Only the recorded excerpts and run definitions; no complete scorecard was supplied for other harness output. The excerpts name test conditions or describe what the reader should check. |
| Browser and worker updates to the report, decision log, traceability matrix and PR | **CLEAN** for each changed section. V1–V8 and A1–A6/A8–A10 pass. No retained violations. | V9–V11 pass; V12 did not apply. | Not applicable | Put the observed result before the gate limit. Keep exact keys in the matrix and name open test and device checks in the report. Earlier wording and replacements follow. |
| Menu storage and lifetime edits in the decision log, matrix, report and pull request | **CLEAN** for all four. V1–V8 and A1–A6/A8–A10 pass. A7 does not apply. | V9–V11 pass; V12 does not apply. | Not applicable | Separates the row key from the owner fence and the focused test result from the full P3 comparison. No rewrites needed. |

The quotes and rewrites below are from the earlier reviews. No new violation or rewrite was recorded for V9–V12 or A7.

| Piece and principle | Exact passage | Rewrite and reason |
| --- | --- | --- |
| Report · V3 Keep it simple | “Neither the first scoped-menu wait nor the other named costs were quantified end to end: bundle bytes and parse, marker reads, idle cache writes, background precache and worker update.” | “No final measurements cover the named desktop costs: bundle download and parsing, marker reads, first scoped-menu wait, idle cache writes, precache or worker update.” Names the missing measurements first. |
| Report · V6 Say what you mean | “Chrome 152.0.7977.82 survived a real test restart after `SIGKILL`; the trace store marked one interrupted attempt before replay.” | “After the test killed Chrome 152.0.7977.82 with `SIGKILL`, the same profile reopened. Its trace store marked one attempt interrupted before replay.” Distinguishes the killed process from the saved profile. |
| Report · V7 Pity the reader | “On a physical iPhone, open that scoped install page in Safari and tap Share → Add to Home Screen.” | “On a physical iPhone, open `/scoped_app?app_id=crm&path=scoped_app%2Fcrm` in Safari, then tap Share → Add to Home Screen.” Gives the exact address. |
| Report · A8 Anticipate Reader Questions | “The full gate entry point is `python addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --port-base "$port_base"`; the harness also accepts `--staged-review` instead of `--port-base` for an index audit.” | Index-audit rewrite: “To audit the Git index, set `$review` to the path of an existing reviewer JSON file whose `index` digest matches the exact staged index. Run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --staged-review "$review"`.” Names the required file and uses the configured Odoo interpreter. The earlier full-gate rewrite was: “To rerun the gate, use `python addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --port-base "$port_base"`. Reserve ten loopback ports starting at `$port_base` and use a private directory outside the checkout. For an index audit, use `--staged-review` instead of `--port-base`.” It names the full gate's port and scratch prerequisites. |
| Matrix · V2 Do not ramble; A9 Efficiency Over Polish | The draft paragraph opened with “`offline_journal.js` owns `offline_queue`, IndexedDB version 1 and entry format 1.” and ended with “A version change closes the old connection and stops the sender; incompatible code cannot migrate or drain the newer format.” The supplied review did not include the complete initial passage. | The final [journal section](offline_traceability.md#durable-write-journal) splits ownership and strict intake from changes in storage format. The split separates when an action can go out from what happens during an upgrade. |
| Matrix · V3 Keep it simple; A2 Short Words, Simple Structures | “Confirmed render supplies `actionId`, canonical `/odoo/crm` path, `viewType`, `teamId` (`false` for All Teams), `search`, native `searchState`, `domain`, `groupBy`, `orderBy`, `searchOrderBy`, `orderByCount`, `extent`, `leadIds` and `savedAt`.” | “A confirmed render supplies `actionId`, canonical `/odoo/crm` path, `viewType` and `teamId` (`false` for All Teams). It also supplies `search`, native `searchState`, `domain`, `groupBy`, `orderBy`, `searchOrderBy`, `orderByCount`, `extent`, `leadIds` and `savedAt`.” Separates routing from saved search and paging. |
| PR · V7 Pity the reader; A8 Anticipate Reader Questions | “All five new Python test classes choose `post_install` and remove `at_install`; neither `HttpCase` runs at install.” | “All five new Python test classes choose `post_install` and remove `at_install`. No new HTTP test class runs at install.” Removes the misleading implication that the suite has only two HTTP test classes. |
| PR · V3 Keep it simple; A2 Short Words, Simple Structures | “The documented feature paths do not overlap the paths that differ between the common ancestor and the pin.” | “The pin and the common ancestor agree on every feature path.” Says directly why the hunk coordinates match. |
| Parity · V6 Say what you mean | “First input or navigation through the expected render and page network idle.” | “Time from input or navigation until the view renders and page requests settle.” Names the two observed end conditions. |
| CDP quota docstring · V6 Say what you mean | “Override fixture quota and prove that Chromium rejects a real IndexedDB write.” | “Report whether Chromium rejects an IndexedDB write under the fixture quota.” Distinguishes the probe from its result. |
| Scenario diagnostic · V3 Keep it simple (retained soft) | “The journal acknowledgement lacks a delivered browser response.” | “The browser did not receive a reply for the recorded acknowledgement.” Puts browser and reply first; this revision is a review suggestion, not a source change. |
| Report · V6 Say what you mean | “The failed cold launches below show that the fallback does not cover every run yet.” | “An earlier real cut reached only the header; another run opened saved Kanban in both scopes and checked missing asset, menu and readiness fallbacks.” Names the observed outcomes and separates the runs. |
| Decision log · A8 Anticipate Reader Questions | “A first launch needs a subsequent controlled online navigation.” | “The first online visit can prepare the shell without saving session material before the owner is known.” Explains how one visit can warm the shell without treating unbound HTML as ready. |
| Matrix · V7 Pity the reader | “The version and row wrapper fence the identity instead of changing the key.” | “The version and stamp must both match before a disk row is read.” Separates the version check from the exact scoped row key in the adjacent column. |
| PR · A8 Anticipate Reader Questions | “Later versioned-store checks passed both unchanged fixtures.” | “A prior pass with the owner-versioned store does not describe the current implementation; P3 remains failed.” Makes clear which result applies to the candidate. |

### Technical text: earlier documentation corrections

The earlier review scores above are unchanged. This Asimov review covers only the revised wording, not the full documents or the staged audit. For each piece, V1–V12, A1–A6 and A8–A10 pass. A7 does not apply: there is no dialogue. No prose violations remain in the reviewed wording.

| Piece | Verdict | What the review checked |
| --- | --- | --- |
| Release report | **CLEAN** | Names the runtime and review inputs before use, separates the P3 commands from P2 and checkpoint examples, and distinguishes native P3 files from the independent evidence. States which Python environment needs Pylint and which executables must be on `PATH`. |
| Pull request review | **CLEAN** | Gives all five inherited diagnostic locations and the reason for leaving source alone. The audit rewrite names the review file, uses the configured Odoo interpreter and keeps the original quotation. |
| Decision log | **CLEAN** | Uses the same check names and numbered agreement captions as the report. The shorter labels do not replace the alternatives, reasons or risks. |

### Technical text: historical merge reviews

The reviews below apply only to the changed prose on their respective revisions. Each piece scored **CLEAN**: V1–V12 and A1–A6/A8–A10 passed. A7 did not apply. The controls review recorded no violations or rewrites.

| Review and piece | What the review checked |
| --- | --- |
| Controls checkpoint · decision log | Distinguished the earlier Lost identity choice, eligible mobile controls and what Review shows. |
| Controls checkpoint · pull request review | Separated current scope from the historical audit, kept the release verdicts and named when to refresh the offsets. |
| Worker follow-up · decision log | Kept one row per agreement and named the desktop worker cost and why it is not an exception. |
| Worker follow-up · pull request review | Separated the menu failures, the earlier pass and the P3 verdict. Excluded the extra view integration from the historical index audit. |
| Worker follow-up · release report | Kept each gate verdict and named the connection cut, the observed result and what remains unverified. |

The worker review's first pass was **CLEAN** with one soft V6 (Say what you mean) finding. “The focused Chrome rerun with the registry-versioned cache passed **0/2**.” became “Both cases failed (**0/2** passed) in the focused Chrome run with the registry-versioned cache.” The rewrite leads with the outcome rather than the pass count. No violations remained after that rewrite.

### Technical text: second merge

| Changed prose | Verdict and scorecard | Scope |
| --- | --- | --- |
| Decision log | **CLEAN**. V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. | Separates draft acceptance, preview lifetime and accessible stage moves. |
| Pull request review | **CLEAN**. V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. | Distinguishes inherited paths from authored work, names the trace revisions and states what the focused runs cannot prove. |

No violations remain in the reviewed wording. This review neither reran the gates nor verified the historical scorecards against the merged index.

### Technical text: store-settlement fix

The earlier review recorded passes for V1–V12, A1–A6 and A8–A10; A7 did not apply. It covered only the store-settlement wording listed below.

| Piece | Verdict | What the review checked |
| --- | --- | --- |
| Pull request review · store audit | **CLEAN** | Separates the current hunk coordinates, test extent and comment locations from the earlier audit. Ties the changed ranges and the churn hit to their source. |
| Pull request review and release report · P3 evidence | **CLEAN** | Names the affected cases and gives the counts before and after the fix. Keeps the integration results separate from the required pin comparison. |
| Pull request review · reported timing flakes | **CLEAN** | Names the three cases, what failed, where it failed again, and why the cases stay unchanged. |

### Short-form text: historical reviews

For every row marked all pass, V2 passes for brevity, V3 for ordinary words or necessary technical names, and V6 for naming an action, state or visible outcome. This groups pieces with identical scores without hiding the retained findings.

| Pieces | Verdict | Score or exceptions |
| --- | --- | --- |
| CRM reasons and status, saved-time labels, pending-field labels, review controls/storage notices and Lost reasons | **CLEAN** | V2 passes. V3 and V6 each have one soft finding on fixed terms below; other reviewed terms pass. The reasons lane extracted 59 terms. |
| Chatter and kanban copy | **CLEAN** | All pass: “History:”, “Activities:”, “Waiting to send”, “Not sent”, “New opportunity” and reused refused-card copy. |
| Gate and pending card fixes | **CLEAN** | “Move to stage” passes V2, V3 and V6: it names the action in three words. The checkpoint's decision-log rows passed V1–V12 and A1–A6/A8–A10; A7 did not apply. No rewrites needed. |
| “This lead is no longer available to you.” | **CLEAN** | V2 pass: one direct sentence. V3 pass: familiar words. V6 pass: tells the reader they can no longer see the lead. |
| “Loading saved history…” | **CLEAN** | V2 pass: three words. V3 pass: plain language. V6 pass: says the chatter is loading the saved copy. |
| “Checking access and refreshing history…” | **CLEAN** | V2 pass: both actions fit in a short line. V3 pass: familiar terms in context. V6 pass: names the access check and the history update. |
| Recovery and ready-to-install copy | **CLEAN** | All pass: “Install CRM”, “Saved views”, “Back”, Pipeline/List/All Teams format, “That page isn't saved on this device.”, the boot fallback and Try again. |
| Peer logout recovery copy | **CLEAN** | V2/V3/V6 pass on “Odoo is locked in this tab.”, “Retry logout”, “Sign in” and “Open Odoo”. The heading names the affected tab and each button states what it does. |
| Status and review templates | **CLEAN** | All pass: “Review”, “Why are some actions unavailable?” and “Your input”. The earlier review recorded no empty-panel copy; the worker follow-up also checked “No changes to review.” |
| Review and active pause fixes | **CLEAN** | V2/V3/V6 pass on “Sending”, “Add %s”, “Remove %s”, “This lead could not be opened.”, and “This change could not be discarded.”. The active and ended sign-in terms use the punctuation set by the plan. |
| Static reason kind names and label format | **CLEAN** | V2: brief labels. V3: plain names such as “Search” and “Progress filter”. V6: the translated “%s:” format names the kind, not the target, as in “Mark Done:” and “Other actions:”. |
| Lost dialog | **CLEAN** | All pass: “Lost Lead”, “Lost Reason”, “Select a Lost Reason...”, “Closing Note”, “What went wrong?”, “Mark as Lost” and “Cancel”. |
| Ledger/journal labels, controller refusal/metric text, scoped-menu diagnostics | **CLEAN** | All pass: both offline `system` grant labels, model/constraint/field labels, metric HELP and “Saved menus are unavailable”. |
| CRM tests and tour | **CLEAN** | All pass on final operation, capability, chatter, status, search, Lost and quick-create titles and fixture diagnostics covered by their reviews. Expected UI strings are quotations. Quick-create draft rewrites below. The capability handoff did not include its draft quotations. |
| Web tests | **CLEAN** | All pass on final journal, sender, scope, store, provenance and button-transport titles. Scope rewrites are below. Original provenance and action-button draft title quotes were not supplied; no reconstructed quotes are recorded. |
| Focused harness and route/UI diagnostics | **CLEAN** | V2/V3/V6 pass on final reviewed text; two observability rewrites below. |
| Recorded component commit subjects/bodies | **CLEAN** | The supplied short-form reviews pass V2/V3/V6, including the three sibling Markdown documents and the dashboard. This is not a review of unknown commits. This review's commit is assessed before use and recorded in handoff. |

| Piece and principle | Exact passage | Rewrite and reason |
| --- | --- | --- |
| CRM reasons · V3 Keep it simple (retained soft) | “The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.” | “The connection dropped before Odoo confirmed this change. Odoo won't send it again. Check the lead when you're back online.” Uses ordinary words; kept the specified fixed term. |
| CRM reasons · V6 Say what you mean (retained soft) | “This change could not be matched with the one already recorded.” | “Odoo couldn't match this change to the one it already recorded.” Names the actor without revealing data; kept the specified fixed term. |
| Scope test title · V3 Keep it simple; V6 Say what you mean | “Only a matching worker end message makes a backed end visible to the page” | “Only the controlling worker can report that the current epoch ended” names the sender and outcome. |
| Scope test title · V6 Say what you mean | “Offline startup offers Try again without registered check” | “A failed boot check offers Try again” states that a check ran and refused. |
| Quick-create test titles · V3 Keep it simple; V6 Say what you mean | “A dependent move follows the create save”; “A dependent move follows the create receipt”; “A dependent move follows the create withheld” | “Send the move after a successful create”; “Send the move using the ID in a duplicate receipt”; “Refuse the move when a receipt withholds the ID”. Names each distinct outcome rather than labeling all three as dependent. |
| Observability diagnostics · V3 Keep it simple; V6 Say what you mean | “The disconnected browser did not accept the fixture intent.”; “The interrupted intent did not apply once as a resend.” | “The browser did not queue the change while offline.”; “The server did not apply the interrupted change once on retry.” Names who queues or applies the change and when. |
