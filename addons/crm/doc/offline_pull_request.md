# CRM offline: pull request review

**Release blocked.** The [December 31 live gate](offline_report.md#december-31-2026-final-run) failed. P1 failed in both configurations; P3 stopped at ancestry. P2 passed. The reconnection matrix, S4, F9 and F10 failed. F11 failed in the gate and passed in four standalone runs after the check was fixed. Physical installation and the native dark palette remain unverified.

See the [release report](offline_report.md) for the capability inventory, run setup, counts and limits; the [decision log](offline_decision_log.md) for alternatives and deviations; and the [traceability matrix](offline_traceability.md) for the persistence mapping. This review records what changed and what the evidence supports.

## Current feature scope and index history

The release pin is `a240a91eb01223f59190f4853f748d675f68eaf2`. The assigned base, `ee8c13eaa57177845e36b2aee2d8717d013310dd`, is also the merge base. It is 36 upstream commits behind the pin and is the parent of the first feature commit, `fea95b2e2e5`. `git merge-base --is-ancestor <pin> HEAD` exits 1: the pin is not an ancestor of the assigned branch.

The release owner still needs to prepare a separate linear `20.0-crm-offline` delivery from the pin. On that branch, verify ancestry, the first commit's parent and the exact file set, then rerun the affected acceptance checks. Do not switch or rewrite the assigned branch or change its refs.

`git diff --name-status --no-renames ee8c13eaa57177845e36b2aee2d8717d013310dd` lists **88 tracked paths: 64 added and 24 modified**. There are 69 under `addons/crm/`, 19 under `addons/web/` and none elsewhere. Web has 12 source paths (2 added, 10 modified) and 7 test paths (6 added, 1 modified). All 86 planned paths have the planned mode. The only extras are `addons/web/static/src/core/autocomplete/autocomplete.js` and `addons/web/static/tests/core/autocomplete.test.js`; both restore the pin's exact bytes.

From the pin to this tree, the same comparison lists **4,717 paths: 66 added, 5 deleted and 4,646 modified**. Of those, 4,600 are outside CRM. From the pin to the assigned base, it lists **4,633 paths: 2 added, 5 deleted and 4,626 modified**. The two restorations account for the difference between 4,633 inherited paths at the base and 4,631 in this tree. The other 86 paths in the pin comparison are the planned feature changes. The current tree does not pass the exact release file-set check.

The shipped `run_gate.py --staged-review` returned `failed` at ancestry: “The branch does not descend from the pinned commit. Use a checkout based on the pin.” The gate reported `pin_to_merge_base` = 4,633, `merge_base_to_revision` = 88 and `head_to_index` = 0. The staged audit and P3 both stop at ancestry by design. The staged checks against the pin did not run.

An earlier audit against the assigned base found no missing planned path, but flagged the two autocomplete restorations as outside the plan. See the current [comment audit](#comment-and-docstring-audit) and the [earlier source-volume record](#source-volume-and-reuse-record). Neither replaces the exact-pin release audit.

The earlier comparison of `ee8c13ea` to `ea5d47cf4a9` counted **97 paths: 72 added and 25 modified**. In addition to `addons/web/controllers/home.py` and the two autocomplete paths, that revision added eight standalone files under `addons/crm/static/tests/`:

- `crm_kanban_first_mount.test.js`: first card mount.
- `crm_kanban_render_parity.test.js`: board render counts.
- `crm_list_render.test.js`: list render counts.
- `crm_offline_form.test.js`: form saves and recovery.
- `crm_offline_form_paging.test.js`: saved pages and references.
- `crm_offline_inpage_parity.test.js`: work during healthy in-page use.
- `crm_offline_readiness.test.js`: replay and key checks.
- `crm_offline_worker.test.js`: worker activation and boot assets.

The current source keeps those cases in the [planned CRM Hoot suites](#current-crm-hoot-suites), not in standalone files.

The `2ce212b585a` comparison counted **87 paths** against the assigned base, including `view_service.js`. A separate 87-path audit counted the stock progress template instead. Both files were restored. The later private-index audit counted **100 paths** against the base and **99** against the pin. The pin-to-base comparison counted 4,633 inherited paths separately. Since the 100-path audit, `addons/web/controllers/home.py`, `addons/web/static/src/core/browser/browser.js`, `addons/web/static/src/views/fields/relational_utils.js` and `addons/web/views/webclient_templates.xml` no longer differ from the assigned base.

### Submission record

| Record | Revision and scope |
| --- | --- |
| Earlier release record | `a2cfe2298f5` recorded the original review, after `bc122da2b80` recorded the release report. See [Release evidence](#release-evidence) for the final verdicts. |
| Worker and guard follow-ups | `7a7d6889f3f` records owner-scoped boot and logout. `d2f10b41098` records write acceptance and reply settlement. The incoming integration `804a2f9d72d` carries both. The focused runs do not replace the full gates. |
| Controls checkpoint | `e11b5704322` records mounted controls, pending stage moves and the stock progress restoration. `d49af3e1d26` is its integrated checkpoint record. Its offsets were checked on that revision, not on the final merged index. |
| Reconnection evidence | `ae700d95845` records focused committed-fixture evidence, including the V9 retirement trial. The focused measurements do not establish an integrated acceptance pass. |
| Form and quick-create checkpoint | `a9622381fe6` records the form, saved-view recovery, quick-create and Lost changes. Its scoped trace used the working tree, not a new index audit. `987ffd3efe8` carries that record alongside `7ed31275f7b`. |
| Store-settlement integration | `7ed31275f7b` carries the owner and controls work. It retains the post-settlement plugin and store-scoping evidence. |
| Sender and scope integration | `f09392d6a10` carries `d615c855733`'s sender and journal follow-up through `ee986543a2e`, with the owner, boot and controls integration from `f42736d206c`. Its source notes do not update the index audit or gate verdicts. |

The Pipeline review from `603d0179590` and the incoming acceptance integration `23e48afc3f5` add source notes below. The recorded runs keep their own verdicts.

### Historical index audit

The earlier audit used Git's index. It failed across 4,720 paths (66 added, 4,649 modified, 5 deleted), with 100,837 hunks and 4,634 scope findings. Its **87 feature paths** (70 CRM and 17 Web) accounted for 251 hunks. The feature set included all 86 planned paths plus the then-modified stock progress template (`-5,0 +6,6`; `-8,0 +15`; `-13,0 +21,6`). The extra template served REQ-2/5 and INV-5 but failed the exact scope check. That audit did not include the later `view_service.js` change. The full hunk, name/status and comment results are in `staged-audit.json`, kept outside Git. These are not results for the current checkout.

The audit used `git diff --cached --unified=0 --diff-algorithm=minimal <pin>` and `git diff --cached --name-status --find-renames --find-copies-harder <pin>` via [suite_report.py](../tests/offline_gate/suite_report.py). It found only additions and modifications in the feature delta, not in the full pin comparison. Git limited the copy search, so the audit did not rule out all copies.

Run the staged audit from the checkout root with `$odoo_python`, the Python executable in your Odoo environment. Install Odoo's Python requirements there, including `psycopg2`. You do not need Chrome or websocket-client for this command.

Set `$scratch` to an existing directory you own outside the checkout. Set `$review` to a regular reviewer JSON file owned by you or root, with an `index` digest that matches the staged index. Neither input may be writable by others or reached through a symlink. Run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --staged-review "$review"`.

The earlier churn scan matched old lines in five feature hunks: `offline_plugin.js` old lines 311, 313, 393, 396 and 398; `service_worker.js` old lines 41, 87, 91, 96 and 102. The matches include repeated delimiters and control-flow lines in the many2x/visited rewrites and worker navigation replacements. At `7ed31275f7b`, a later scan of those two files matched three hunks. In `offline_plugin.js`, old line 393 is the form-visit conditional (`-390,8 +724,8`). In `service_worker.js`, old line 41 closes the response reader (`-39,3 +100,22`), and old line 96 closes the cached-navigation response check (`-85,12 +277,18`). A clean churn result is **not** claimed.

### Earlier scoped audit

The [shipped checker](../tests/offline_gate/suite_report.py) read a private index seeded from the pin and overlaid with the tracked CRM and Web feature delta. Its reviewer record was bound to that index and covered the two closing documents only. The shared index stayed unchanged. This scope excludes inherited pin-to-branch differences and untracked artifacts.

| Scoped check | Observed result |
| --- | --- |
| File set and hunks | 87 paths (64 additions, 23 modifications), 252 hunks, no missing planned path. The extra progress template still fails the file map. Git limited copy detection, so there is no exhaustive no-copy claim. |
| Closing documents | Each is one added hunk against the pin, mapped to REQ-8 and the delivery documentation. Neither introduced whitespace churn, source comments or docstrings. |
| Source mechanics | No comment parser errors. Three feature hunks matched the whitespace-churn rule. The checker still flagged `crm_search_model.js:207` and `rpc_cache.js:22`; the scoped run did not give those flags a new substantive disposition. |
| Final boundary | The scoped audit returned **failed**. It neither supplies the full hunk, comment and source-volume review nor certifies the final delivery comparison. Run the global audit once the exact delivery files and their matching reviewer record are ready. Keep `staged-audit.json` private. |

### Service and store checkpoint

The checkpoint at `9f3dfe7930c` adds the following source changes to the landed owner, sender and worker protocols. These notes do not replace the recorded hunk coordinates or change any gate verdict.

| Requirement | Checkpoint conclusion |
| --- | --- |
| REQ-1/4, INV-4 · saved reads | The store separates pipeline summaries, retained lead IDs and bounded history windows. Reconnect checks each retained company set before it releases saved reads or replay. It refreshes details and chatter afterward, starting with the visible pipeline. A failed durable purge does not advance access assurance. |
| REQ-2/4, INV-4/5 · availability | Offline intake can use a saved guard report and a provisioned queue key. It cannot send without fresh authenticated assurance. Desktop Lost and Assign use scoped choices from ordinary online loads; mobile priming gets salespeople from team memberships. Degraded CRM configuration actions show the gate's reason. |
| REQ-3/4/5, INV-2/4/7 · pending work | Status counts the owner's queue across company selections. Review pages the entries; record details stay scoped. Overlays read only matching entries. The shared sender alone decides which keyed attempt can change CRM connectivity. A healthy desktop refuses a new stage move on a placeholder until a server ID exists. |
| REQ-1/4/5, INV-4/7 · cold startup and owner end | Typed boot assets and exact RPC disk checks complement the landed worker's generation and session checks. The marked pipeline takes its saved age on first render. On expiry, the checkpoint pauses pending work and uses generic sign-in guidance without exposing another owner's queue. The landed logout handoff still waits for confirmed sign-out before opening login. |

The reuse contract requires identical sets of resource URLs and types. CRM may save new, verified action, view or page references for the same worker generation without fetching the assets again. The [persistence matrix](offline_traceability.md#combined-provider-checks) separates these checks from queue intake and replay. This documentation integration did not run the combined worker, rerun the release checks or test a physical device.

#### Trust boundary

Offline reads use copies the active owner could see when they were saved. An offline device cannot tell who is holding it or learn that access was revoked. Someone who controls the browser profile or can run code on the same origin can read active-owner copies. The worker keeps session material, including the CSRF token, but no read secret or decryption key.

Ending an epoch withholds its data and removes its usable keys. Inactive owners' queued work stays encrypted, with the wrapped key available for recovery when the same owner signs in again. The server checks the live authenticated owner and business access before replay. Saved eligibility cannot authorize dispatch.

### Boundary and compatibility review

- The earlier report of no over-limit input guard was wrong. The earlier check against the assigned base found 23 JavaScript functions with guards of 11 to 17 lines and one whitespace-churn hunk in `service_worker.js`. The fixes targeted the guards and formatting without changing behavior. The earlier audit did not find either afterward.

  In `controllers/offline.py`, `_validate_envelope` has nine body lines (897–905) and `_validate_intent` has eight (1056–1063). Envelope checks and the ORM's authorization of company IDs test different things. See the [source volume and reuse record](#source-volume-and-reuse-record).
- Guarded calls reuse Odoo's dataset and mail handlers, the request user's authority, and `AccessError` and `UserError`. The ordinary routes keep their original signatures and dispatch. The optional button callback falls back to native RPC. Both logout hooks call the original POST after ending local ownership. The new service worker scope reuses the Web script; no second script or external sync package was added.
- The named additions are same-key resends on existing signals, owner-scoped cached reads and feature telemetry. The legacy ping remains; the harness's time limits are test budgets, not runtime timers. No product manifest, dependency, mail file or dependent add-on file changed in the feature delta. Those facts are not blanket approval of all new fallback or configuration branches.
- The [stable guideline](../../../skills/odoo-guidelines/guidelines/stable.md) normally rejects features and stored schema changes on released branches. REQ-6 names this feature and permits its two additive tables. The [access guideline](../../../skills/odoo-guidelines/guidelines/security.md) explains the default-deny and read-only grant; only `base.group_system` receives either new read grant. A server before `-u crm` kept ordinary online behavior and refused protected dispatch with `not_ready` in the scoped checks. The scoped update exit alone was not evidence for P2.

### Decisions that govern the evidence

The [decision log](offline_decision_log.md) records alternatives, reasons and risks; the [traceability matrix](offline_traceability.md) maps stored data both ways (Explainability). The local dashboard proof is required, not inferred from the presence of a template (Observability). The prose review below covers the four Markdown documents, dashboard text, shipped copy and prior commit messages. The two comment rules and WIP - Minimal Change 2 require line-level review of the final delivery set; the scoped audit does not replace it.

Focused passes do not clear failed or unrun cells on another revision. S2 needs evidence for send, client migration and a server update with a pending batch. F10 needs Odoo's real dark palette; a test theme cannot supply that evidence.

## Release evidence

The [December 31 live gate](offline_report.md#december-31-2026-final-run) ran in one invocation on the delivered product code. The table reports its results, not those of the earlier focused checks or the separate native suites.

| Gate | Verdict | Review evidence |
| --- | --- | --- |
| P1: desktop parity | **failed** | [P1 comparison](offline_report.md#december-31-p1): CRM passed 20 steps and failed 22; dependents passed 21 and failed 21. All 42 screenshots matched in each configuration. Page traffic, SQL, storage, end state and speed differed. |
| P2: clean upgrade | **passed** | [Both configurations](offline_report.md#december-31-p2) passed all seven checks. CRM kept 54 files and 64 references per arm; dependents kept 1,460 files and 2,213 references. |
| P3: unchanged tests | **failed** | [P3 stopped at ancestry](offline_report.md#december-31-p3). The pin differs from the merge base by 4,633 paths, and the branch differs from it by 88. Neither suite arm ran. |
| Checkpoints A–D | **passed** | [Checkpoints](offline_report.md#december-31-checkpoints) verified the guard, keyed writes, installed Chrome launch and local observability. Installed Chrome does not verify F6. |
| Primary reconnect matrix | **failed** | [193 passed, 9 failed, 0 not run, 2 inapplicable](offline_report.md#december-31-primary-matrix). Eight V7 cells and mixed I9 lacked a supported multi-stage drag. |
| G1–G4 and G8 | **not run** | [Passed / failed / not run](offline_report.md#december-31-primary-matrix): G1 and G2 each 190 / 0 / 9; G3 193 / 0 / 9; G4 190 / 0 / 8; G8 126 / 0 / 5. The missing evidence is from V7 or I9. |
| G5, G6, G7 and G9 | **passed** | [Assertions](offline_report.md#december-31-primary-matrix): G5 16/16, G6 5/5, G7 4/4 and G9 9/9. |
| I5: whole-browser interruption | 45 passed, 2 failed | [I5 killed and relaunched Chrome](offline_report.md#december-31-primary-matrix) before forwarding and after commit. The two V7 cases failed before replay because the gesture was missing. |
| S1: concurrent edits | **passed** | Edits before and during replay committed once each. Tracking showed both authors, and the rep's edits won without a prompt. |
| S2: interrupted send and upgrade | **passed** | Send restart, client migration and interrupted server update passed. After restore, the first 25 keys settled in 4.29 s, all 50 in 5.21 s, and the separate 20 update changes in 6.01 s. |
| S3: shared-device isolation | **passed** | All seven shared-device and revocation cases passed. |
| S4: large-pipeline responsiveness | **failed** | [S4](offline_report.md#december-31-secondary-checks) missed first-card, lead and long-task targets on all links. The waiting label passed on cut (107.7 ms) but not on flapping (364.5 ms) or weak (623.0 ms). Only the weak link missed the drain window: 116.74 s against 32 s; 43 of 200 applied on time. |
| S4 peak browser memory | Measured; no target | [Peak RSS](offline_report.md#december-31-secondary-checks): 1,932,935,168 bytes on cut, 1,972,871,168 on flapping and 1,816,469,504 on weak. |
| F1, F4, F5 and F7 | **passed** | [Further checks](offline_report.md#december-31-further-checks): desktop and installed Chrome cold launches, six freshness and queue states, both native viewport tours and five session endings. |
| F2: missing data and refusals | **passed** | Ten cases passed across phone-sized and degraded desktop Chrome. |
| F3: saved lead context | **passed** | Saved details and history matched, including gaps and eviction. |
| F6: physical installation | **unverified** | No Android Chrome or iPhone Safari recordings. |
| F8: guard compatibility | **passed** | Pending work stayed on the guarded path. |
| F9: legacy queue exclusion | **failed** | Only the native no-read assertion failed. IndexedDB returned the legacy CRM row, but the queue did not list or send it. The partner row synced. |
| F10: Arabic and dark UI | **failed** | Only the four dark Discuss comparisons differed: 54,963 pixels in English and 54,986 in Arabic per configuration. Light, mirroring and Arabic desktop intake checks passed; six native dark checks remain unverified. |
| F11: observability | **failed** | The dashboard query ended before the first post-upgrade scrape. Checkpoint D and the [four corrected local runs](#f11-local-proof) passed. |

### Desktop timing

**P1 speed failed in both configurations.** The December 31 comparison used 30 interleaved rounds and one 60-round follow-up for inconclusive measures. No round was repeated.

| Configuration | Passed | Failed | Unverified |
| --- | ---: | ---: | ---: |
| CRM (84 measures) | 49 | 29 | 6 |
| Dependents (84 measures) | 53 | 22 | 9 |

The first Pipeline boot took 233.8 ms longer in CRM (95% interval: 141.7 to 316.5 ms) and 134.8 ms longer in dependents (83.0 to 199.3 ms) at the median. The two pinned controls (A/A) gave intervals of −25.6 to 117.5 ms and −125.2 to 42.0 ms, respectively. The [P1 timing table](offline_report.md#december-31-p1) lists all 51 failed and 15 unverified measures.

The CRM bundle grew from 7,787,154 to 8,696,277 bytes. The dependents bundle grew from 10,648,496 to 11,557,265 bytes. Cold-boot parsing took 118.8 ms against 102.1 ms on the pin in CRM, and 147.9 ms against 121.1 ms in dependents. The timing comparison does not isolate the cause of every slowdown.

### Earlier browser follow-up

The earlier I9 diagnostic used a model call in place of the required drag. It retired 20 entries from 19 variants in order within 2.73 seconds of the last restore, against a 51.78-second limit. The dependent move used the new lead ID, one priority webhook fired, and each of the three creates added one enrichment trigger. The diagnostic does not replace the [December 31 I9 failure](offline_report.md#december-31-primary-matrix).

The earlier I0 phone comparison failed after creation notices for the two grants shifted later message IDs. One stage sample also differed in duration tracking. The current code suppresses those notices only for the two grants during CRM loading, as recorded in the [decision log](offline_decision_log.md). See the [December 31 matrix](offline_report.md#december-31-primary-matrix) for the current verdicts.

F1 passed on desktop and in the installed app on `faec2fb05bd` (`gate-smoke11`). Both restored saved list and Kanban pages and opened three lead histories after relaunch without a connection. Each passed five fallback cases. F3 passed its 66-message history, gap, replacement and eviction checks. Two earlier checks read the chatter before it finished rendering. The same rerun passed all six F4 checks, all seven S3 cases and the [focused shared-view and replay cases](offline_report.md#supporting-runs-not-replacements-for-acceptance).

F2 passed on phone-class and degraded desktop Chrome. Each run checked 12 controls, protected Won, the unsafe edit, pre-upgrade refusal, and a held lead read. The browser showed the connection helper and Back before the proxy forwarded the read. After release, the requested form rendered. The two supplemental Hoot commands timed out before reporting any case outcomes. The earlier F1 and F2 passes came from the real browser runs described here.

| Earlier working-tree change | Requirement | Source at that checkpoint |
| --- | --- | --- |
| Restore saved lead forms at cold boot and show freshness after the CRM action mounts | REQ-1/4/5, INV-4/7 | `crm_offline_boot_check.js:116–125`, `crm_offline_service.js:228–236,1022–1032` |
| Protect the boot view and status handoff with regression cases | REQ-7, INV-7 | `crm_offline_search.test.js:569–602`, `crm_offline_status.test.js:68–96,190–205` |
| Compare cold views and fallbacks; exercise enforcement and held-read recovery | REQ-7, INV-5/7 | `scenarios.py` (`_f1_cold`, `_f2_enforcement`, `_f2_held_read`, and `_history_view`) |

Four one-line notes in `_f2_enforcement` explain the competing shortcut, the replaced overlay anchor, the parked pointer over a stage title, and the missing aggregate badge.

See the [release report](offline_report.md#secondary-evidence-and-further-checks) for F3, F7, F8 and F9. The earlier F9 probe measured full-row parsing, not native retrieval. The later native probe recorded the read and failed F9. The delivered tables below preserve the original checkpoints and their follow-ups, including the [earlier menu proof hook trace](#earlier-menu-proof-hook-trace).

### P3 · Existing suite

[P3 stopped at the ancestry check](offline_report.md#december-31-p3) before either comparison arm ran. The [release owner step](#current-feature-scope-and-index-history) stays open.

The [December 31 standalone suites](offline_report.md#december-31-suite-results) used the same product code, fresh demo databases and Chrome for Testing 152.0.7977.82. These are native suite results, not a P3 comparison.

| Selection | Failures / errors / total | Browser cases | Distinct results |
| --- | --- | --- | --- |
| CRM with auto-installs | 0 / 0 / 265 | Desktop: 1,097 (11,925 assertions); mobile: 997 (11,052 assertions) | Eight route tests skipped without `base_automation`. Desktop ran in 02:13; mobile in 02:06. |
| `TestCrmOffline` classes with `base_automation` | 0 / 0 / 126 | Not selected | No skips. |
| `HootSuite.test_check_suite` | 0 / 0 / 1 | Not selected | Web suite registration passed. |
| Test Lint | 1 / 0 / 42 | Not selected | `TestIndex.test_index_on_dependency` failed. |
| Web | 2 / 0 / 122 | Desktop: 6,905 passed, 2 failed; mobile: 4,295 (21,463 assertions) | Cloc and the desktop Hoot method failed. Only the two stored-menu cases failed in Hoot. |
| 29 dependents with `base_automation` | 3 / 0 / 598 | Desktop: 1,573 (11,542 assertions); mobile: 78 (308 assertions) | Two Website shop SQL-budget failures and the mobile main-flow tour at step 221 of 315. |

`addons/crm/tests/__init__.py` appends four imports only. All five new Python test classes choose `post_install` and remove `at_install`. No new HTTP test class runs at install. The harness scripts do not use `test_*.py` names and are not imported by the initializer. The focused test-registration and route lint checks passed (2/2). The [test guideline](../../../skills/odoo-guidelines/guidelines/tests.md), [import check](../../../odoo/addons/test_lint/tests/test_test_holes.py), [controller guideline](../../../skills/odoo-guidelines/guidelines/controllers.md) and [route lint](../../../odoo/addons/test_lint/tests/test_routes.py) support those checks, not functional or authorization claims. Checkpoint A separately exercised real authenticated routes, missing route (404), pre-update refusal, changed protocol/registry refusal and a guarded commit.

#### Pinned menu cases

The [menu service test file](../../web/static/tests/webclient/menu_service.test.js) is byte-identical to the pin. Both cases passed in the saved desktop Web Hoot run at `a240a91eb01`. Each timed out after 15 s in the Web suite before the tag change:

- “use stored menus, and don't update on load_menus return (if identical)”
- “use stored menus, and update on load_menus return”

Both fixtures seed `{debug:false}` and hold the network reply until the client mounts from stored menus. The client does not read that legacy entry. The second fixture also expects a write to the legacy key. No unscoped fallback, fixture edit or skip was added. These failures block P3 independently of ancestry.

The [December 31 Web suite](offline_report.md#december-31-suite-results) repeated both timeouts and the Cloc failure.

Before the tag change, the dependents run stopped at step 221 of 315 in the unchanged mobile main-flow tour (`reg.log`). Earlier runs at the pin, on the assigned base and after the menu startup repair (`gate2_reg.log`) stopped there too. The earlier stops at step 6 or 11 came from the feature restoring the previous action.

### F11 local proof

**The December 31 gate F11 failed.** Grafana rounded the query end down to before the first post-upgrade scrape. The browser and activity-rejection checks did not run in that F11 attempt. Checkpoint D passed in the same gate. Rounding the range end up to the next one-second boundary fixed the check; four standalone runs then passed all five checks. See `further.json` and the corrected runs’ `observability/result.json` (`after-first` and `after`).

**Earlier F11 proof: passed locally in 118.182 s.** That run exercised all five signals at clean commit `0e764d051dc69144ea687f2d5f4b1ceb7a33ddae` with real TCP cuts, committed PostgreSQL fixtures, Prometheus 3.5.5 and Grafana 12.4.17.

QA recorded this local F11 observability run. The table names its private output files, which are not in this repository.

| Signal | Local observation | Artifact |
| --- | --- | --- |
| Structured logs with correlation IDs | CRM adds guard records to Odoo's existing JSON logging. The main run counted 7 requests and 7 invocations of the guard. It recorded 1 rollback, 2 applies, 1 no-op, 1 committed rejection, 1 duplicate and 4 delivered acknowledgements. A separate witness covered activity rejection. QA saw no private fixture values in the logs. | `events.jsonl`, `result.json` |
| Browser-to-guard tracing | CRM adds browser attempt spans and guard child spans. The probe matched each guard span to its browser parent and checked start and end times on both sides and guard durations. Killing and relaunching Chrome with the same profile produced one interrupted attempt. The trace counted four delivered acknowledgements separately from committed effects. | `browser.json`, `attempts.json`, `events.jsonl` |
| Metrics endpoint | CRM adds `/crm/offline/metrics`. Prometheus authenticated and scraped all eight families after the upgrade. Samples matched the committed ledger fixture. | `metrics-after.txt`, `result.json` |
| Health and readiness | Odoo's existing `/web/health?db_server_status=1` confirmed web and database liveness. CRM adds guard readiness: the same target's metric changed from 0 to 1 after the CRM upgrade, and the ready control reported 1. | `metrics-before.txt`, `metrics-after.txt`, `result.json` |
| Grafana dashboard template | The Grafana query API ran the new CRM [dashboard](offline_dashboard.json) against local Prometheus. It returned one readiness frame before the upgrade and populated all eight panels after it. | `scrape-before.json`, `scrape-after.json` |

**Not delivered locally: none** (`not_delivered: []`). QA ran the committed F11 probe separately from the aggregate release gate. This proves local observability, not a production deployment or a release-gate pass.

**Historical D/F11:** At `5b599f38161d309df6b7941f6c0699a0fb11d793`, [observability_check.py](../tests/offline_gate/observability_check.py) exercised all five signals, including an interrupted browser attempt, correlated JSON logs, the 0-to-1 readiness transition and all eight Grafana queries. Its 9 guard invocations and 3 rollbacks belong to that run, not the closing QA fixture. On the later working tree based on the December 21, 2026 commit `a2cfe2298f5`, D passed and F11 passed on a separate fixture (`focused-D.json`, `focused-F11.json`).

**Ledger-only follow-up:** The PostgreSQL catalog check and all 12 focused ledger and HTTP tests passed. Prometheus 3.5.5 and Grafana 12.4.17 agreed on readiness-only output and on all eight panels with an empty ready ledger, with seeded rows and after cleanup. Cleanup kept the old operation with a recent duplicate until that duplicate aged out. This follow-up did not repeat browser tracing or the readiness upgrade transition. See [scoped ledger and observability checks](offline_report.md#scoped-ledger-and-observability-checks).

### Scoped worker and logout checks

The [supporting runs](offline_report.md#supporting-runs-not-replacements-for-acceptance) record 128/128 Chrome cases (1,505 assertions) across six worker and boot suites, including five logout handoff cases. The phone search slice passed 8/8 cases (89 assertions). Neither replaces P3 or the separate pinned menu failures.

After one online warm and a real TCP cut, the root pipeline showed 10 cards. A foreign database reached the neutral page. Removing two exact action rows showed the fallback before mount. The browser sent no action POSTs, and only the matching readiness generation was retired. These checks did not cover the full F1 matrix.

In the two-tab root logout run, only the offline-owner channel was blocked. The peer hid its CRM UI before the POST completed and reached anonymous sign-in after success. After the failed POST, the peer stayed locked and offered a keyboard retry. Both successful POSTs kept their 303 redirects. That run did not cover full F7; see the separate five-case F7 pass above. Physical F6 remains unverified.

An earlier worker could make an unknown client's first eligible asset request wait while it read saved bindings after waking. That wait was outside the named desktop costs. The scoped desktop run saw no extra guard, readiness or session-probe requests and no extra RPC. It did not measure full traffic or speed; the [later P1 run](#desktop-timing) found regressions.

The current worker leaves ordinary online asset requests to the browser. An opaque redirect in the bound scope blocks new protected boots without probing the session or deleting the ready generation. A verified shell requested after the redirect can clear the block for the same owner and registry version.

Precache uses session credentials only for shell-declared versioned JavaScript and CSS bundles, plus the two versioned Odoo icon fonts. It requires public, immutable responses for those requests. It rejects inventories over 256 resources. When late assets expand a same-version inventory, the worker fetches only assets without a valid saved response.

The worker fixtures in [offline_scope.test.js](../../web/static/tests/core/offline/offline_scope.test.js) use browser Cache Storage and simulated fetch and navigation responses. They check response identity, same-version asset reuse, oversized inventories, redirect recovery across scopes, and boot without native `randomUUID`. The Chrome results above are from earlier runs. This audit did not rerun Hoot, live two-database precache or the reload trace. It does not establish P1, P3 or F6.

## Pinned offline gaps: disposition

“Addressed” identifies the required feature seam, not a passed acceptance test. “Reported” leaves the stated baseline behavior in place.

| Gap | Disposition |
| --- | --- |
| D1: version changes delete pending writes | Addressed for protected CRM. The combined `offline_queue` uses IndexedDB version 3 and writes entry format 2; CRM still sends wire version 1. The [journal mapping](offline_traceability.md#durable-write-journal) distinguishes the two v2 layouts and explains why original v1 rows stay opaque. Pinned CRM `orm-to-sync` rows are not imported. Old tabs stop and offer a localized Reload button in a sticky notification; they do not reload automatically. |
| D2: unscoped visited state | Addressed. Owner-scoped state prevents reading another user's visit or search history. |
| D3: unscoped many2x and live-secret dependency | Addressed. Choices are scoped to owner and companies, and boot can use the persisted read key. |
| D4: unscoped menus and early fetch | Owner-backed pages use `{debug, db, uid}` under the registry hash and captured epoch. They ignore legacy rows and show valid saved menus first. The native GET does not name its session. After publication, a changed reply can save only under the active epoch. Another user’s online boot ends the epoch and purges its row. On phone or CRM app first save, the authenticated readiness snapshot supplies the final row. |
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
| D15: incomplete offline boot and root-only scope | The same service worker serves both scopes and binds the saved shell and assets to the owner. F1 failed in the earlier staged review and passed in the final runs. Physical F6 remains unverified. |
| D16: logout can bypass worker | Addressed by ending the page-side epoch before either original POST and notifying both registrations. |
| D17: button and chatter transports bypass ORM | Addressed with the optional button RPC seam and CRM-local mail hooks so accepted writes travel through the journal sender. |
| D18: saved RPC values have no source or time | Addressed with opt-in provenance. `savedAt` records fulfillment; old rows fall back to `timestamp`. Expiry still starts at the request. CRM handles a lost view refresh without changing the default cache error or quota behavior. |
| D19: `session.uid` removed at module load | Existing behavior preserved. Owner selection uses `user.userId` rather than reintroducing the removed field. |

## Reported issues and declined changes

| Finding | Disposition under WIP - Minimal Change 2 |
| --- | --- |
| Pinned divergence and inherited protected test changes | The pin is not an ancestor. The [release owner](#current-feature-scope-and-index-history) must prepare a separate pinned delivery; the assigned branch stays unchanged. See the [P3 ancestry stop](offline_report.md#december-31-p3). The frozen autocomplete module, including the pending-search case, matches the exact pin. |
| Inherited asset drift in P1 | Declined unrelated source changes under Minimal Change. The assigned base lacks pinned asset changes, including Mail bubble styling. The parity gate still compares against the exact pin and keeps unexplained traffic and snapshot differences visible. |
| Desktop parity evidence | The [December 31 comparison](offline_report.md#december-31-p1) matched all screenshots. Page requests, SQL, storage, end state and timing still fail. |
| Selection order in `get_views` | Earlier fixtures used different database collations. The matched-collation comparison did not reproduce the unexpected `utm_reference` order. No product change or additional mask was needed for selection order. |
| Legacy queue startup can receive no IndexedDB list. The pin calls `.map` on that result. | The feature’s claimed-model filter also expected a list. The touched consumer keeps the last list and does not replay or publish from a retired mount. The storage wrapper is unchanged. |
| Claimed legacy rows are returned by the native bulk read | Declined a legacy queue rewrite under Minimal Change (Changes to existing code). The pinned format has no model metadata outside the JSON string. Rekeying old rows would still read them, and dropping the queue would lose unclaimed work. The plugin decodes only the top-level model selector for claimed rows; it does not parse their payload, list them, copy them to the journal or send them. Unclaimed replay and the shared wrapper stay unchanged. F9 still fails the native no-read condition. |
| Two stock menu timeouts | Both [unchanged cases](#pinned-menu-cases) passed in the exact-pin selection and timed out in the branch's focused run. They also failed in the [December 31 desktop Web suite](offline_report.md#december-31-suite-results). The client neither reads nor writes the legacy rows they expect. These failures block P3 independently of ancestry. |
| First-start desktop menu request count | The [earlier proof path](#earlier-menu-proof-hook-trace) sent two GETs on first start. The [adapter](#earlier-first-start-menu-fetch-trace) cut that to one by asking for proof on the eager GET. The separate [December 28 native probe](offline_report.md#december-28-native-menu-probe) saw one stock GET without an owner header on each boot. On the first boot it read one stale version, skipped the old menu row and recorded one write after decode. The next boot hit the cache and wrote nothing. This was not a P1 run. |
| Menu controller outside the frozen file map | **Closed.** [`home.py`](../../web/controllers/home.py) and the [bootstrap template](../../web/views/webclient_templates.xml) match the exact pin and the assigned base. The proof header and the CRM render hook are gone. |
| Blanket refusal when stock `sms` is installed | Declined. The offline scope and reconnect gate require supported actions on the combined registry. `base_automation` installs `sms`. The guard rules, read literally, would refuse notes when stock `sms` is installed. The guard admits only the traced stock pass-through hooks. It still refuses SMS notification types, SMS actions, automation that sets `message_type` to `sms`, notes posted as SMS, and untraced overrides, including the hook reached by activity feedback. |
| Pinned desktop Hoot timing flakes: `@web/webclient/navbar` “can adapt with 'more' menu sections behavior” (extra adapt step); `@web/webclient/clickbot` “clickbot show rpc error when an error dialog is detected” (dialog clock one second later); `@web/webclient/barcode/barcode_scanner` “Barcode scanner crop overlay” (wait for the crop icon). | Paired focused runs reproduced all three on the pre-feature base. Reported, not fixed under Minimal Change: none of these paths contains feature code. |
| [Hoot lock mock](../../web/static/lib/hoot/mock/navigator.js): `MockLockManager.request` calls the callback but resolves to `undefined` without waiting for a promise the callback returns. A native Web Locks request resolves with the callback's result, waiting for a returned promise to settle. | Reported, not fixed. The mock matches the pin byte for byte. The WIP - Minimal Change 2 pre-existing-defect clause leaves this test infrastructure unchanged. |
| Strict JavaScript formatting | The strict formatter first reported 31 errors. It now reports 30: 28 on upstream lines and two where changed lines meet upstream code (`crm_search_model.js:546` and `core/crypto.js:50`). The remaining formatting changes would rewrite upstream lines. The earlier check found 7,673 Prettier diagnostics. Compiled assets had identical syntax trees before and after the earlier formatting pass. |
| CRM initializers, Ruff 0.16.1: `controllers/__init__.py:3` (`I001`); `models/__init__.py:1` (`UP009`) and `:4` (`I001`); `tests/__init__.py:1` (`UP009`) and `:4` (`I001`). | All five import-order (`I001`) and encoding-header (`UP009`) diagnostics match at the pin and checkout. Declined formatting-only cleanup; the feature does not need it. |
| Native bearer-route comment describes NULL scope inaccurately; inherited AES-GCM options include an ignored `length` and a misleading counter comment | Not part of the new guard or the read-key integration. No unrelated auth or crypto cleanup. |
| RPC cache can join an expired pending read via `.then` on null; legacy cache change/failure logic uses truthiness | Reported. The requested timestamp/source seam does not authorize a broader cache behavior change. |
| Search autofill ID/name advisory, existing Probability field and Lost/identity wizard label or autocomplete diagnostics, stock Back target and quick-create Cancel/focus behavior, no explicit selected state on the compact statusbar’s current row | Reported. Changing pinned inputs, toolbar or shared accessibility behavior beyond the new controls would leave the authorized hooks. Source did not change to suppress Chrome diagnostics. |
| Shared autocomplete popup role at the pin | The combobox advertises `aria-haspopup="listbox"`, but its popup uses `role="menu"` with `role="option"` items (`addons/web/static/src/core/autocomplete/autocomplete.xml:13–29,64`). CRM reuses the picker. Minimal Change leaves that shared markup alone because the feature does not need to change it. |
| Selected team in the pinned online CRM menu | The toggle names the current team. The menu item shows a checkmark but exposes no selection state to assistive technology. The [stock template](../static/src/components/team_switcher/team_switcher.xml) stays unchanged. The offline picker sets `aria-current` on the active saved search. |
| Background diagnostics on a cold offline start | The pinned localization plugin refreshes translations even with a saved copy (`addons/web/static/src/core/l10n/localization_plugin.js:74–85,102–110`). The stock Bus worker opens its WebSocket (`addons/bus/static/src/workers/websocket_worker.js:531–554`). Both baseline paths can report connection errors during a cut. In the CRM replay, the Bus worker failed to initialize while offline. The pinned initializer does not restart a worker in the `FAILED` state (`addons/bus/static/src/services/worker_plugin.js:73–90`). Live form and chatter reads recovered on reconnect, but subscriptions did not resume in that tab. Review declined rewriting the shared translation refresh or suppressing its exceptions globally; Rule 5 preserves those paths. Marked CRM boot uses its checked translation bundle (D5). |
| Mail rejections on cold offline List startup | Declined under Minimal Change (Rule 5, pre-existing defects). At the pin, Mail rejects each promise in a failed `/mail/store` batch (`addons/mail/static/src/core/common/store_service.js:251–269,346–390`). Mail’s Web startup calls `failures` and `systray_get_activities` without a rejection handler (`addons/mail/static/src/core/web/store_service_patch.js:66–72`). CRM keeps Mail’s batching and error handling for requests outside lead history. Two cold reloads through a TCP cut each triggered four Mail promise rejections from one batch. The saved List rendered without a blocking error, and live chatter returned on reconnect. A separate onboarding-tour read also failed during both cuts. That path is unchanged from the pin and remains outside the CRM fix (`addons/web_tour/static/src/tour_plugin.js:127–134`). |
| Pending chatter notes wait for the current queue projection. | Declined changing the shared projection API under Minimal Change. Desktop and mobile tests see one coalesced projection read, then a read of only the open lead's note keys. |
| HTML editor collaboration can report an uncaught ICE-server read failure during a connection cut. | The collaboration startup and request are unchanged from the pin. Saved lead fields, notes and activities do not depend on this request. Reported, not fixed under Minimal Change. |
| Baseline progress/rotting markup lacks a focusable reason | The historical audit failed exact scope because the stock template changed. The controls checkpoint restored that template and uses the CRM marker extension instead. Wider styling and unrelated markup cleanup were declined. |
| [Community webclient](../../web/models/ir_http.py) returns `light`; the dark-named bundle still uses the light palette | Neither compared build rendered a native dark palette. Minimal Change leaves the shared theme alone. The six unverified [F10 dark checks](offline_report.md#december-31-further-checks) need a build with native dark colors, not a test palette. |
| PLS invalid/empty-date cases differ at the UTC/Brussels date boundary on both trees | Reported. Private fixture alignment was used for the rerun; product date behavior and the test itself stayed unchanged. |
| Mail creation notices for the two new access grants | Suppressed only for those grants when CRM loads. P2 compares every row of every existing table and found no extra Mail messages. Ordinary access auditing is unchanged. |
| Index the duplicate-time metric | Declined under Minimal Change. The ledger schema and P2 require the exact four operation indexes apart from the primary key, including plain `(create_date)`. The optimization would replace a required key or add an unplanned index. The exact duplicate count scans retained history by `last_duplicate_date`. |
| Cold Pipeline startup | **failed** in the [December 31 run](offline_report.md#december-31-secondary-checks). The [cold-stage follow-up](#cold-stage-benchmark-follow-up) separates benchmark overhead from product work. Cold launch still misses the 2,000 ms target. Rule 5 leaves a separate startup entry out of scope. |
| Shared worker JSDoc for the message resolver | Reported, not edited under Rule 5. In [the worker](../../web/static/src/service_worker.js), the blocks for `nextMessageMap` (988–994), `forgetMessage` (997–1004) and `waitingMessage` (1021–1034) match the pin. The worker checkpoint did not change these blocks. |
| Test suite could not collect a direct `@web/start` import | Declined a manifest or shared test infrastructure change. The focused scope suite used available hooks instead. |
| The mobile app switcher is unavailable in degraded CRM. | Declined changing the shared navbar or the offline gate. The switcher targets Odoo's home route, not a saved CRM view. The disclosure still updates for supported controls and mounted menus. |
| Earlier Web router failure | Not independently reproduced on the pin. The earlier result does not establish a baseline failure. |
| Stock onboarding could not load `TourInteractive` on a warm test server | Reported. The error appeared before the CRM board mounted. The Pipeline replay regenerated the test database's bundles and used a fixture with onboarding off. The shared tour plugin is unchanged. |
| Reconnect retains destroyed form and chatter instances | Declined changes to the pinned [emoji plugin](../../html_editor/static/src/main/emoji_plugin.js) and [HTML field](../../html_editor/static/src/fields/html_field.js) under WIP - Minimal Change 2. A no-write reconnect reproduces retention. The plugin leaves a document listener registered, and the field leaves save and discard hooks registered on the form model. Post-GC heap rose from 41.39 to 81.42 MB over six drains. CRM still withholds data until access is checked; the heap result is not a pass. |
| The pinned CRM lead view logs `Missing widget: res_partner_many2one for field of type many2one` | The CRM-only fixture omits `partner_autocomplete`, which registers the widget. The form falls back to the default contact field. Saved and online chatter still rendered. No dependency, view or registry change for this warning. |
| BroadcastChannel unavailable to the whole page | The pinned `CheckIdentity` constructor also uses BroadcastChannel without a fallback. Reported separately; no shared identity-dialog rewrite. In the earlier root logout run, only the offline-owner channel was blocked. The peer-login placeholder race was separate and pre-existing. The focused result does not establish cross-tab redaction. |
| Single-card stage drop | [V6 passed all 16 cells](offline_report.md#december-31-primary-matrix): eight with trusted desktop mouse input and eight with trusted phone touch. This does not cover V7. |
| Multi-stage drag in V7 and mixed I9 | Declined under Minimal Change (Rule 5, Changes to existing code). A kanban drag sends all selected cards to one stage. V7 needs one save that sends cards to different stages. The offline scope excludes a new batch editor and keeps list and property edits unavailable offline. See “V7 and mixed I9 qualification” in the [decision log](offline_decision_log.md). |
| Canceled stage drag notice | On the earlier board, canceling a lifted drag could leave “Not saved on this device.” visible. This merge did not repeat the cancellation check. The notice does not establish whether a valid drop queues a move. |
| Phone full-form create transport | An earlier phone run sent an unkeyed save from `/odoo/crm/new`. The incoming form sends eligible creates through the guarded path and uses a pending card when the save is queued. That source behavior is separate from recovering a journaled card on cold boot. |
| Anonymous scoped installer opened a blank page | Checkpoint Chrome reproduced a Discuss startup error: the unchanged shared installer did not supply the server version it expected. The manifest and worker scope header matched. The shared installer and Mail are outside this fix; the header check does not establish installation. |
| Translation refresh logged a fetch error on a cold cut | The checkpoint build rendered saved terms but logged a failed network refresh. The landed marked-boot path passes the checked bundle directly to localization; the ordinary online refresh is unchanged. The checkpoint observation does not verify the combined boot. |
| Offline code in public JavaScript | Declined under Minimal Change: Rule 5 bars bundle optimizations that the feature does not need. The inherited `web/static/src/core/**/*` glob in `web.assets_frontend` matches the updated `offline_plugin.js` and the new `offline_journal.js` and `offline_scope.js`. Public login and website layouts use `web.assets_frontend_lazy`, which includes that bundle. The file map and scope forbid manifest edits and specify the module paths. |
| Public-page diagnostics in the checkpoint fixture | Before these fixes, two versioned icon font requests hit redirect loops on both login and Website. The static fallback fonts loaded. Dismissing Website Search with Escape also raised a focus warning. The pages and the controls tested worked. The asset redirects and Website dialog are outside this checkpoint. |

### Earlier review and QA dispositions

The first column names each issue and who raised it. “Reported” means the baseline reproduced the behavior or review found the same code there. It does not mean the branch passed the corresponding gate. Rule 5 refers to WIP - Minimal Change 2.

| Topic and source | Baseline observation or proposed change | Disposition and controlling clause |
| --- | --- | --- |
| QA · Activity summary and chatter error disclosure | The exact pin exposed an activity summary through the native pipeline tooltip and accessible name after activity-read access was removed. Its native chatter error exposed record identifiers and suppressed authorized history. | Reported for separate access-control maintenance. Rule 5's pre-existing-defect clause leaves native Web and Mail behavior unchanged. This does not settle any distinct branch disclosure. |
| QA · Remembered account names in the login picker | The pinned login picker displays remembered account names across sign-ins on the same profile. QA observed no CRM content in that picker. | Reported, not fixed. Rule 5 preserves unrelated authentication and interface behavior. |
| Review · Canned-response usage timestamp access | Native Mail canned-response bookkeeping does not enforce the response record's access check for a usage timestamp update. Review traced it to inherited Mail code, not the new guard. | Reported for separate authorization review. The delivery scope preserves native effects and excludes Mail edits; Rule 5's pre-existing-defect clause applies. |
| QA · Quick Create error labeling and focus | Stock Quick Create shows a visual blank-name error but does not associate required or invalid state with the input programmatically. Focus stays on Add. Both occurred at the exact pin. | Reported; declined changing the shared validation control under Rule 5. New offline intake validation remains in scope. |
| QA · Zero amounts on cards and breadcrumb accessibility | The stock card hides a zero amount that the form shows as $0.00. The stock breadcrumb has an icon-derived accessible name and weak focus visibility in the sampled theme. | Reported as stock behavior. Rule 5 leaves the native card and breadcrumb alone; offline Back failures remain feature findings. |
| QA · Duplicate Alt+C shortcuts | New and Generate both advertise Alt+C when both stock controls are visible. The pin reproduced the conflict. | Declined redesigning the shortcut under Rule 5. QA exercised the unique Generate binding separately; the collision is not a new refusal failure. |
| QA · Mail delivery labels, outbound mail and presence errors | The unchanged Mail delivery indicator says “Delivery failure” in its accessible label even for a delivered notification. A separate fixture saw outbound mail failure after a successful chatter post and a presence serialization error during a pinned WebSocket handoff. | Reported; the first is inherited UI copy and the latter two are fixture observations, not failed CRM commits. Rule 5 excludes redesigning Mail and Bus. |
| QA · Rich-text wizard, note and activity controls | The stock rich-text wizard handles Tab inside the editor. The inline note uses its toggle instead of a separate Cancel button. The activity popover uses placeholder text as the feedback field's label, has small controls and returns focus to the document on Escape. | Reported as inherited. Rule 5 preserves these controls. QA found no difference in write behavior; this disposition does not settle the new offline dialog. |
| QA · Clipped Mail toolbar controls | In a 375 px viewport, the 351 px Mail toolbar contains 406 px of scrollable content. Attach is clipped and Followers starts offscreen on both the exact pin and the branch. | Reported as inherited, not a new CRM layout regression. Rule 5 leaves the shared toolbar unchanged. |
| QA · Menu icon timestamp on CRM upgrade | CRM update changes the existing menu icon attachment's modification time; the exact-pin and branch controls matched, with file bytes and remaining attachment data intact. | Reported. P2 permits the matching control-derived mask for this field only. Rule 5 excludes changing core menu handling. |
| QA · Web, Mail and CRM failures on an installed database | Matched installed-fixture nonpasses: Web Login, Users and Session Info class setup errors, plus the Web Router action-triple mismatch; Mail Personal Server limit and many-recipient failures and the portal-group error; CRM Performance mixed batch, form address and single-partner failures. The same three setup errors did not occur on fresh install. | Seven method nonpasses and three setup errors in that comparison, not ten new failures or ten passes. Three separate skips were unchanged. Rule 5 preserves existing tests and fixture-qualified results. The earlier unpaired router run alone did not establish this baseline. |
| QA · Mobile hotkey-sharing test wait | Pinned mobile hotkey-sharing test `8cddc32b` has an existing TODO for the record-selector wait; the branch and pin both recorded one TODO, not a pass or a skip. | Reported. P3 and Rule 5 prohibit changing the existing test or its disposition. |
| Review and QA · Menu owner proof and test teardown | After integration, QA saw a mock menu response without owner proof and noted a generic teardown issue after startup failed. An earlier proposal would change the shared Hoot mock server for menu tests. | Reported the teardown issue and left shared test infrastructure unchanged under P3 and Rule 5. The menu fix stayed in production menu code. Four new CRM suites fixed their own fixtures without bypassing owner proof. The desktop and mobile Hoot runs passed without touching the shared mock. |
| QA · Menu URL language override | The stock language override puts the language in the menu URL path instead of the query string. Chrome recorded one HTTP 404 on warm startup, with no retry or cache write. The verified menu stayed visible. | Reported the inherited defect. Rule 5 leaves it unchanged; INV-7 and P1 require the pinned request. |
| QA · Menu proof after a CRM-only upgrade | QA tested the earlier proof adapter after upgrading only CRM on a database with the stock shell. That adapter relied on the stock assignment that starts the menu fetch. | Declined extending the adapter to Web-only shells or custom or stale templates under Rule 5. The delivered code no longer uses the adapter. |
| Review and QA · Unscoped menu fallback and pinned fixtures | Proposed using the old unscoped menu key or altering the pinned fixtures to clear their failures. The two cases pass at the pin and fail on the branch. | Declined fallback, fixture changes and skips under the ownership boundary, P3 and Rule 5. The two cases are regressions, not inherited nonpasses; P3 remains blocked. |
| QA · Stock UI focus, labels and clipping | Matched stock UI observations: Plugins modal lets Tab reach background controls; team tooltip can obscure its menu and consume Escape; facet removal is not in the normal Tab order; the activity toggle has no name. Small targets, pale placeholders, stock form-label warnings, narrow Settings and Discuss clipping, and the neutral fallback's inherited controls and offline favicon were also noted. | Reported, not fixed. Rule 5 preserves the standard views and neutral fallback. New controls are judged separately. |
| QA · Public installer startup failure | Public installer startup fails on both pin and branch in the matched 91-module fixture. A CRM-only pin fixture rendered the page. | Reported as configuration-dependent, not as a new failure or proof of installation. Rule 5 and F6 preserve the shared installer and require real devices. |
| Review and QA · Lost from Won and unchanged reasons | Pinned CRM rejects Lost from a Won stage and does not produce a new tracking note when the selected reason is unchanged. | Declined forcing those effects offline. The protected write rules require the native result and no partial write; Rule 5 preserves the native constraint. |
| Review · Thread read markers, Composer errors and RPC refresh | Native thread fetch marks messages read, and general Composer error handling and RPC refresh assumptions predate the feature. | Declined changing the shared route, Composer or cache outside the feature seam. Rule 5 preserves the native paths; CRM-local errors and new provenance still need their own fixes. |
| QA · Null replies in the generic RPC parser | The generic RPC parser does not handle a JSON `null` response separately. | Kept the unkeyed parser unchanged and added response validation only for keyed writes. Rule 5 preserves unrelated RPC behavior. |
| Review and QA · Generic queue, aborts and ping timing | Generic queue behavior for unclaimed models, non-keyed abort handling, silent stalls and ping backoff predate the feature. Earlier alternatives capped the timer, changed the sender for the benchmark or widened S4 targets. | Declined under Rule 5's existing-behavior and unnamed-timer clauses. Same-key resends use existing signals. S4 still fails on all three links. |
| Review and QA · Bundle size, render speed and stock styling | Proposed shrinking allowed bundle costs, tuning the stock group render, optimizing for a Lighthouse score, or redesigning stock controls and Community dark mode. | Declined unrelated performance and styling changes under Rule 5. Required P1 performance and F10 palette evidence are not waived. |
| Review · Inherited source cleanup and console output | Legacy offline-plugin TODO and banner, untouched CRM search and shared worker comments, stock search autofill and inherited scoring diagnostics. Review also noted three inherited native console calls with potentially sensitive output. | Declined unrelated source cleanup and native log changes under Rule 5. The earlier log review distinguished native output from the new harness capture sinks, which were in scope. |
| Review · Dependency upgrades, DevTools transport and cached previews | Proposed upgrading tool or dependency pins, replacing DevTools WebSocket transport with a pipe, or forcing every age-labelled cached preview to wait for the network. | Declined under Rule 5's scoped-change clauses. The harness uses private isolation; previews still require revalidation and revocation fencing. |
| Review · Native online Web Push delivery | Native online Web Push already delivers directly on the pin. Review distinguished it from Web Push effects of protected CRM writes. | Declined changes to native online delivery. The protected write rules require the CRM guard to exclude or isolate the external effect and leave ordinary Mail behavior unchanged. Rule 5 preserves the native path. |
| Review · Worker precache timeouts and backoff | Review considered worker precache timeouts, backoff, circuit breakers and network aborts. | Declined under Rule 5's limits on new resilience mechanisms. Fix worker lifecycle and negative acknowledgements instead. This decision concerns precache, not the existing ping schedule (D12). |
| Review · Shared Mail timeline, separate CRM sender and session wording | Proposed global Mail timeline inheritance, a separate CRM fingerprint/sender/timer, and a punctuation-only variant of the prescribed session-expiry status. | Declined duplicate or wider code under Rule 5. The CRM gap notice, shared sender and reused status remain. |
| Review · Ledger index and access audit notices | Proposed a fifth operation index or broadly suppressing native ACL audit notices or masking their data differences. | Declined. The ledger schema and P2 fix the index and access-row delta; Rule 5 preserves ordinary auditing. The narrowly scoped handling for the two new rows above is not a blanket suppression or mask. |
| QA · Protected test drift from the pin | QA traced 26 modified and one deleted protected test path to the assigned starting tree. The separate backend continuity comparison found 61 inherited translation and Mail browser/test paths with no assigned-base delta. | Reported as pin-to-base drift, not test edits attributed to this feature. The release checks still require the exact pin and unchanged suite; Rule 5 excludes wholesale upstream cleanup. |
| QA · Index, Website, mobile and Cloc failures; [December 31 suite results](offline_report.md#december-31-suite-results) | Earlier native results recorded `TestIndex.test_index_on_dependency`, two pre-existing Website shop SQL-budget failures and the stock mobile tour stopping at step 221 of 315. `TestCloc.test_cloc_user_space` failed intermittently at the pin and an earlier branch revision, and failed again in the [December 31 Web run](offline_report.md#december-31-suite-results). | Reported separately from new failures; a clean rerun does not erase an intermittent failure. P3 requires per-ID comparison, and Rule 5 excludes changing inherited tests or product behavior to clear these results. |

### Service and saved leads: checkpoint dispositions

| Finding | Disposition and evidence |
| --- | --- |
| Replay before refresh | The CRM service waits for the authorized ID check and the bounded form and history reads before publishing readiness. Hoot holds the history reply and checks that nothing is sent. A second loss keeps the change pending and makes only ID-checked copies available offline. |
| Saved form after Won | Settlement refreshes the saved form through `web_read` if the form is not mounted. The store compares request start order and uses reply time for the saved age. The Hoot cases resolve the earlier read before and after the new form read. Both check that the saved stage, status, probability and age reflect Won. |
| Stock write reason | Stock Save, Archive and Merge wizard mutations reuse “This change needs a connection. It was not saved.” A verified stock Merge binding in the list uses the same reason. The focused Capabilities run covers pointer and keyboard refusal and checks that unrelated bindings retain their ordinary reason. |
| Stock Merge first use · First use of the stock Merge list item | Before the exact stock wizard has opened in the current tab, the item is still blocked and says “Needs a connection.” The [Stock CRM write refusals decision](offline_decision_log.md) explains why CRM uses the wizard's action ID instead of guessing from the label or changing the toolbar response. |
| Review Open while offline | On `ea5d47cf4a9`, Review keeps the form for the same lead. It runs the normal form leave step before loading a different saved lead in that form. Board and list still use the saved pipeline route. Three Status cases check desktop history, desktop breadcrumb and mobile Back: each returns to the pipeline without a view request. |
| Desktop key after drain | The CRM callback ignores key checks that outlive the owner or assurance. On `ea5d47cf4a9`, a real TCP test accepted and sent a note in each of two outages in one desktop tab. The queue drained between them. After drain the wrapped copy was absent and the active key still worked. No readiness request preceded the second intake. PostgreSQL recorded one applied row and one message per note. |
| Sole first attempt and weak-link label | Set aside a standalone label for one live first attempt with no other visibility trigger. The status rules exclude that attempt from backlog. The responsiveness rules treat the S4 target as a benchmark, not a runtime timer. The [December 31 weak-link label](offline_report.md#december-31-secondary-checks) **failed** at 623.0 ms against a target under 200 ms. |
| Revoked company selection | CRM purges the affected saved sets, then reloads with a selection the session still allows. The normal company flow rebuilds the selector and request context. The [decision log](offline_decision_log.md) states why CRM does not rewrite the shared company catalogue. |
| Mounted form after peer replay | A peer cache revocation replaces an interrupted check, and a matched settlement can recheck a blocked scope. With a real TCP cut, Archive, Unarchive and Delete all committed in order. The original Unarchive tab showed the active lead on focus after the queue drained, without a reload. |
| Overlay lint | `getOverlays` uses an expression callback. The owner check, current-load check and company filter stay in place. |

Before integration, the six scoped CRM Hoot modules passed 668 desktop and 644 mobile cases. After integration, the same selection passed 681 desktop and 656 mobile cases, and the Web journal and keyed sender passed 116 more. Real TCP tests confirmed the distinct Merge and Send email reasons and the integrated list and wizard feedback. These are checkpoint checks, not a release-gate verdict.

The earlier review recorded feature defects, **not** baseline exceptions: header-only cold boot in a separate tab, in-app Back refusing a saved pipeline, missing Review and Why controls, inert progress, and an old title after a queued rename. A [later root run](offline_report.md#supporting-runs-not-replacements-for-acceptance) reached the pipeline and handled saved-action eviction before mount. The December 31 evidence records B, C and F1 passes; it does not change the earlier runs' verdicts.

Integrated Hoot passed 170/182 desktop and 154/176 mobile on one runner revision. The run did not establish that all failures were inherited. Earlier Rainbowman and form tour timeouts passed in later scoped or integrated reruns. Regenerating private fixtures cleared stale generated-asset references without product code changes or test exclusions.

## Delivered hunk trace

`git diff --unified=0 --diff-algorithm=minimal --no-renames ee8c13eaa57177845e36b2aee2d8717d013310dd` counts **347 hunks across 88 paths**. The [modified paths](#modified-paths) account for 283 hunks across 24 files. The [64 added files](#added-paths) have one hunk each. Before the cases from eight standalone files moved into the [CRM Hoot suites](#current-crm-hoot-suites), the same comparison counted 347 hunks across 97 paths.

The navigation error list and fallback are at `service_worker.js:760–781` (`fetchErrorMessages` and `displayOfflinePage`). One Kanban move hunk (`-19,4 +1948,86`) repeats the target-group lookup after stripping whitespace. The assigned-base check does not replace the release audit.

Each `-old +new` pair gives the start line and, after a comma, the line count. An omitted count means one line. “Outside the planned hooks” marks work beyond the plan's integration points. “Mixed” marks a hunk that contains both planned work and a departure. Naming a requirement explains the change; it does not approve a departure. See the [decision log](offline_decision_log.md) for alternatives and risks.

The release pin `a240a91eb01223f59190f4853f748d675f68eaf2` is not an ancestor of the branch. The destination comparison does not stand in for the pin-based staged audit, P3 or any release gate. A `trace_candidate` matches only the path and pin-side lines and remains unverified.

### Offline startup and worker checkpoint hunk trace

`git diff --unified=0 --diff-algorithm=minimal 92f7bff245e -- <paths below>` compares the checkpoint working tree with its HEAD. The table records 44 hunks across six paths. S4 changes the decision and disposition only; it does not change startup code.

The audit rows in this file belong to [Reported issues and declined changes](#reported-issues-and-declined-changes), this trace, and [Prose validation](#prose-validation). They are not inputs to this checkpoint table. The final staged audit against `a240a91eb01223f59190f4853f748d675f68eaf2` is separate.

| Path | Zero-context hunks | Requirement and integration point |
| --- | --- | --- |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `-6 +6`; `-23 +23`; `-26,0 +27,2`; `-30 +31,0` | REQ-1/4, INV-4 · Share the Pipeline view reader and keep the existing URL export. |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `-184 +185`; `-186,3 +187,6`; `-189,0 +194`; `-192,3 +197,7`; `-196,3 +205,10`; `-206,2 +222,3`; `-209,2 +226,2`; `-213,2 +230,3` | REQ-1/4, INV-4/7 · Extend saved Form opening to the mounted degraded Kanban. Check the selected lead, owner, companies and view before opening it. |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `-219,2 +237`; `-224,3 +241,3`; `-229 +246,2`; `-231 +249`; `-238 +256` | REQ-1/4, INV-4 · Bind Back to the current Form and original board. Check the route again before returning. |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `-243 +261`; `-247,7 +265,2`; `-254,0 +268`; `-256,5 +270,8`; `-264,2 +281,2`; `-267,0 +285,3`; `-269 +289,2` | REQ-1/4, INV-4/7 · Use the existing view loader for saved metadata. Keep the cold boot's selected keys, check the expected view, and distinguish a missing definition from a loader that cannot start the saved read. |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `-282,2 +303,2`; `-287 +308,3` | REQ-1/4, INV-4 · Read views for Back through the same check. Keep the extra saved-board read hook on cold boots only. |
| [CRM offline helper](../static/src/offline/crm_offline_helper.js) | `-15,0 +16`; `-65,2 +66,12`; `-70 +81`; `-74,3 +85,11`; `-78 +97`; `-93 +112,3` | REQ-1/4, INV-4 · Use the shared reader for saved Pipeline navigation. Try the exact request first; only a cache miss can try the matching key for the other viewport. |
| [CRM Kanban view](../static/src/views/crm_kanban/crm_kanban_view.js) | `-753,0 +754,5`; `-756,2 +760,0`; `-759,3 +762`; `-777 +778,4` | REQ-1/4, INV-4/7 · At card activation, keep the selection tied to the live board and load. Preserve native opening if the saved path does not apply or cannot start and the selection is still current. |
| [Web service worker](../../web/static/src/service_worker.js) | `-275,0 +276,53` | REQ-1, D15 · Provide the stock SVG as a response the worker does not cache. |
| [Web service worker](../../web/static/src/service_worker.js) | `-290,0 +344`; `-291,0 +346,3`; `-298 +355` | REQ-1/4, INV-4, D15 · Serve it only for the stock image URL from a bound offline document. Missing observed artwork still invalidates readiness. |
| [Web scope Hoot test](../../web/static/tests/core/offline/offline_scope.test.js) | `-1872 +1872`; `-2328,0 +2329,79` | REQ-1/4/7, INV-4, D15 · Supply stock bytes in the worker fixture. Check both scopes for observed artwork, boot refusal after eviction, and the response-only fallback for the active owner. |
| [Decision log](offline_decision_log.md) | `-193 +193,2` | REQ-1/4/8 · Record the viewport and artwork decisions in the decision table. |
| [Decision log](offline_decision_log.md) | `-324,0 +326` | REQ-7/8 · Record the benchmark miss and the alternatives to the existing startup path. |

### Service and saved leads: checkpoint hunk trace

`git diff --unified=0 --diff-algorithm=minimal c7b14113a5f37e6c62c1ad0c07ebbc85cb4ac056` compares the tracked working tree with the checkpoint base. The table lists 125 hunks outside this PR description. Each row names its AAP integration point; blank path cells continue the preceding path. This is not a new staged audit against the pin.

| Path | Zero-context hunks | Requirement and integration point |
| --- | --- | --- |
| [Decision log](offline_decision_log.md) | `-14,0 +15` | REQ-4/8, INV-4 · Decision table: revoked companies in the selector. |
| | `-52 +53` | REQ-2/8, INV-5 · Decision table: stock write refusals and the Merge first-use limit. |
| | `-280 +281` | REQ-1/4/8, INV-4 · Decision table: when Review can open a saved lead. |
| | `-417,0 +419` | REQ-1/3/4/8, INV-2/4 · Decision table: replay barrier and peer recovery. |
| | `-440,0 +443` | REQ-1/3/8, INV-4 · Decision table: authorized saved form refresh after settlement. |
| [Traceability matrix](offline_traceability.md) | `-134 +134` | REQ-1/4/8, INV-4 · Persistence matrix: C02 lead snapshot age, request order and access version. |
| | `-150 +150` | REQ-1/3/4/8, INV-2/4 · Persistence matrix: reconnect checks, refresh and offline reuse after a second cut. |
| [CRM offline service](../static/src/offline/crm_offline_service.js) | `-2,0 +3` | REQ-4, INV-4 · Revalidation: company selection cookie for the existing reload flow. |
| | `-13,0 +15` | REQ-3/4, INV-2/4 · Revalidation: current-scope RPC wrapper. |
| | `-47,0 +50`; `-52,0 +56` | REQ-2, INV-5 · Gate installation: stock list menu and wizard hooks. |
| | `-59,0 +64` | REQ-1/4, INV-4 · Saved routes: reuse the saved pipeline navigator. |
| | `-88,0 +94,3`; `-379,0 +388,25`; `-510,0 +544` | REQ-2, INV-5/7 · Gate installation: learn the stock Merge action ID from the wizard and mark only that list binding without another request. |
| | `-550 +584`; `-554 +588,11` | REQ-3/4/5, INV-1/4/7 · Readiness: under the same owner, companies and assurance, report the journal key on desktop without a readiness round trip. |
| | `-698,0 +743,3` | REQ-3/4, INV-2/4 · Revalidation: invalidate readiness on a second loss after the ID check. |
| | `-1002,0 +1050`; `-1353 +1401` | REQ-1/4, INV-4 · Saved reads: stop a retired load from publishing a snapshot. |
| | `-1485,0 +1534`; `-1532,0 +1582` | REQ-1/4, INV-4 · Revalidation: clear pending saved form refreshes on changes to the owner or companies. |
| | `-1856 +1906`; `-1863 +1913,2`; `-1865 +1916` | REQ-1/3/4, INV-2/4 · Revalidation: replace only the still-current interrupted check. |
| | `-1884 +1935`; `-1907,2 +1958,6`; `-1933 +1988,3` | REQ-1/3/4, INV-2/4 · Revalidation: track completed ID checks, distinguish a second loss from failed authorization, and reject replies from before the loss. |
| | `-1974,2 +2031`; `-1977 +2032,0`; `-1979 +2034,3`; `-1983 +2040,2`; `-1985,0 +2044,3`; `-1986,0 +2048`; `-1988,4 +2050` | REQ-1/3/4, INV-2/4 · Revalidation: await refresh and verify the access version before releasing the scope; start any deferred settlement refresh once the scope reopens. |
| | `-1994,0 +2054,23`; `-1995,0 +2078`; `-2025 +2108,5` | REQ-4, INV-4 · Revalidation: purge first, verify the owner and selection again, then reload in an allowed selection. |
| | `-2075,0 +2163,6`; `-2080,0 +2174,25` | REQ-1/3/4, INV-4 · Saved reads: refresh a state change's saved form when no mounted form handles settlement. |
| | `-2139,0 +2258`; `-2261,0 +2381,9` | REQ-1/3/4, INV-2/4 · Revalidation: recover a blocked scope on a matching peer settlement or replace its interrupted check after cache revocation. |
| | `-2310,0 +2439`; `-2335 +2464` | REQ-1/4, INV-4 · Revalidation: bind the lead ID search to the current scope. |
| | `-2364,2 +2493,2`; `-2370 +2499`; `-2379 +2508`; `-2383,0 +2513`; `-2385 +2515,4`; `-2387,0 +2521` | REQ-1/3/4, INV-2/4 · Revalidation: make bounded refresh report completion, interruption or failure before replay. |
| | `-2402 +2536,6`; `-2404,3 +2543`; `-2412 +2549` | REQ-1/3/4, INV-2/4 · Revalidation: bind refresh RPCs to the current scope and mark them as readiness reads. |
| | `-2424,0 +2562`; `-2426 +2564`; `-2431 +2569`; `-2464 +2602`; `-2485,2 +2623,2`; `-2524,2 +2662`; `-2532,2 +2669`; `-2537 +2673` | REQ-1/3/4, INV-4 · Saved reads: pass request order and reply age through full and partial form reads; use detail-only refresh on settlement. |
| | `-2556 +2692`; `-2566 +2702`; `-2574,5 +2710` | REQ-1/3/4, INV-2/4 · Revalidation: defer form reload during the scope check, skip history for a settlement-only form refresh, and propagate loss from the denied-ID recheck. |
| | `-2650,0 +2783,3` | REQ-1/4, INV-4 · Revalidation: revoke offline reuse if refresh cannot establish safe saved data. |
| | `-2688 +2823` | REQ-1/4, INV-4 · Saved reads: keep request order when reading just the permitted fields. |
| | `-2715 +2850`; `-2723 +2858` | REQ-1/3/4, INV-2/4 · Revalidation: bind the saved Mail history request to the current scope. |
| | `-3560,5 +3695`; `-3568,4 +3699,3`; `-3584,4 +3714,12` | REQ-1/4, INV-4 · Status and Review: recheck the pending lead and use the mounted form or saved route. |
| | `-4069,0 +4208,30`; `-4070,0 +4239,3`; `-4074,3 +4244,0` | REQ-2, INV-5/7 · Gate installation: classify known stock writes before the generic refusal; do not change connected decisions. |
| [CRM offline store](../static/src/offline/crm_offline_store.js) | `-870 +870,2`; `-875 +876,3`; `-876,0 +880,2`; `-881,2 +886,2`; `-891 +896` | REQ-1/3/4, INV-4 · CRM store: compare snapshot request order inside the owner and access checks; store reply age separately. |
| | `-1176,13 +1181,11` | REQ-3/4, INV-4 · CRM store: satisfy lint in `getOverlays` without changing its owner or company scope. |
| [Capabilities Hoot](../static/tests/crm_offline_capabilities.test.js) | `-1102 +1102,7`; `-1113,0 +1120,215` | REQ-2/7, INV-5/7 · Gate tests: exercise stock controls and verify that Merge uses the specific reason only after proof; check unrelated bindings. |
| | `-3465,0 +3687,2` | REQ-1/4/7, INV-4 · Capability fixture: represent the empty saved detail and history set now read before reconnect completes. |
| [Chatter Hoot](../static/tests/crm_offline_chatter.test.js) | `-2748,7 +2748,7` | REQ-1/3/4/7, INV-2/4 · Chatter tests: finish required reconnect reads before the replay, then hold only the optional follow-up refresh. |
| [Operations Hoot](../static/tests/crm_offline_operations.test.js) | `-892 +892`; `-906,6 +906`; `-921 +916`; `-923,0 +919`; `-928 +924`; `-931 +927,2` | REQ-1/3/4/7, INV-2/4 · Replay tests: a second cut preserves ID-checked data but grants no sender assurance. |
| | `-936 +933,57`; `-944,7 +996,0`; `-953 +999`; `-956,4 +1002,2`; `-962,6 +1006,3` | REQ-1/3/4/7, INV-2/4 · Replay tests: hold history to check readiness ordering, loss before refresh and failed eviction. |
| | `-1522,0 +1564,82` | REQ-1/3/4/7, INV-4 · Settlement tests: verify saved Won fields and age in either response order without a mounted form. |
| | `-2867,0 +2991,31`; `-2912 +3066`; `-2938 +3092,3` | REQ-1/3/4/7, INV-2/4 · Settlement tests: reopen a mounted form after peer revocation and reject a late snapshot from a retired load. |
| Readiness Hoot (historical offsets; see [Operations: 6738–7122](../static/tests/crm_offline_operations.test.js#L6738-L7122)) | `-2 +2`; `-12,0 +13`; `-23,0 +25`; `-56 +58`; `-78 +80,7`; `-81 +89,8`; `-83,2 +97,0`; `-92,0 +106`; `-129 +143,4`; `-134 +151`; `-149,4 +165,0`; `-174 +187`; `-178,0 +192,4`; `-182 +199` | REQ-3/4/7, INV-1/2/4/7 · Service readiness tests: check the access version and order key preparation, ID checks and refresh before completion. |
| | `-193 +210,59` | REQ-3/4/5/7, INV-1/2/4/7 · Service readiness tests: check the unready refresh, desktop post-drain key report and late-read checks, and existing phone renewal. |
| [Status Hoot](../static/tests/crm_offline_status.test.js) | `-3544,3 +3544,11`; `-3552,0 +3561`; `-3559,3 +3567,0`; `-3563,0 +3570,3`; `-3569,0 +3579,3`; `-3574 +3586,3`; `-3578,21 +3592,31`; `-3601,2 +3625,7`; `-3604 +3633,2`; `-3607 +3637,3`; `-3615,8 +3647,19` | REQ-1/4/5/7, INV-4 · Status and Review tests: open the saved or already mounted form; confirm an uncached route reports failure without a view request. |

This PR description uses section ranges instead of line offsets so the inventory does not move its own references:

| Changed range in this document | Requirement and integration point |
| --- | --- |
| [Service and saved leads: checkpoint dispositions](#service-and-saved-leads-checkpoint-dispositions), heading through scoped Hoot results | REQ-7/8 · PR description: finding dispositions and limits of the runs. |
| [Service and saved leads: checkpoint hunk trace](#service-and-saved-leads-checkpoint-hunk-trace), heading through this table | REQ-8 · PR description: the scoped hunk inventory. |
| [Technical text: Stock CRM write refusals](#technical-text-stock-crm-write-refusals), heading and its verdict paragraph | REQ-8 · PR description: Stock write refusal prose validation. |
| [Technical text: service and saved leads checkpoint](#technical-text-service-and-saved-leads-checkpoint), heading through the end of the scorecard | REQ-8 · PR description: Saved-lead checkpoint prose validation. |

### Lead-opening checkpoint hunk trace

The lead-opening audit records 42 hunks across eight paths in the tracked working tree. The comparison starts at the earlier lead-opening base, `a8e642f2d93daed640c9156aa3df84e5b9957fc9`. This scope does not replace the staged release audit against the pin or change earlier counts.

```sh
git diff --unified=0 a8e642f2d93daed640c9156aa3df84e5b9957fc9 -- \
    addons/crm/static/src addons/crm/static/tests addons/crm/doc/offline_decision_log.md
```

| Path | Zero-context hunks | Requirement and integration point |
| --- | --- | --- |
| [Decision log](offline_decision_log.md) | `-45 +45,3` | REQ-1/5/7/8, INV-7 · Decision table: parallel saved reads, Pipeline card preflight and native desktop request order. |
| | `-502,0 +505` | REQ-1/2/4/8, INV-4/5 · Decision table: limit prepared chatter and action availability to the current mounted form. |
| [CRM chatter](../static/src/offline/crm_chatter_offline.js) | `-277,2 +277,3`; `-285 +286,4` | REQ-1/2/4, INV-4/5 · Chatter patch: prepare the saved page and metadata without publishing action availability during the read. |
| | `-330 +334`; `-332,0 +337`; `-381 +386` | REQ-1/2/4, INV-4/5 · Chatter patch: check the prepared load before restoring the thread or messages; publish action availability only after that check. |
| | `-2375,2 +2380,4`; `-2378 +2385,7`; `-2381,0 +2395` | REQ-1/2/4, INV-4/5 · Chatter patch: bind prepared reads to the current mounted chatter and the authorized form load. |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `-341,5 +341,7`; `-347,3 +349,3` | Saved lead opening, REQ-1/4, INV-4 · Saved CRM navigation: start the scoped membership and saved view reads together. Leave the full lead read to the form. |
| | `-411 +413`; `-412,0 +415`; `-416,0 +420`; `-418 +422`; `-420,7 +424,5`; `-428,3 +430,3`; `-431,0 +434,4`; `-434,0 +441,3` | Saved lead opening, REQ-1/4, INV-4 · Saved CRM navigation: give a missing lead priority over the view result or error. Recheck owner and selection before using the result. |
| [CRM offline service](../static/src/offline/crm_offline_service.js) | `-1386 +1386`; `-1447,3 +1447,12` | REQ-1/2/4, INV-4/5 · Saved reads: let prepared chatter defer publication and recheck scope when it publishes. Other callers keep immediate publication. |
| [CRM lead form](../static/src/views/crm_form/crm_form.js) | `-1082 +1082,4`; `-1084 +1087`; `-1096 +1099` | Desktop lead opening, REQ-1/5, INV-7 · Form model: distinguish an ordinary RPC preview from a helper, saved snapshot or locally altered record. Let the native refresh update changed previews without a second form notification on healthy desktop. |
| | `-1193 +1195,0`; `-1194,0 +1197`; `-1218 +1221,3` | Desktop lead opening, REQ-1/5, INV-7 · Form model: skip the chatter check on the healthy desktop read path and track whether a local projection changed the record. |
| | `-1269 +1274,4`; `-1279 +1286,0`; `-1841 +1848` | Saved lead opening, REQ-1/4, INV-4 · Form model and controller: start history alongside the saved detail read only when allowed and the form has chatter. |
| [Chatter Hoot](../static/tests/crm_offline_chatter.test.js) | `-1880 +1880`; `-1887 +1887`; `-1898,2 +1898,7` | REQ-1/4/7, INV-4 · Chatter tests: pass the read options through the fixture and check that parallel reads start before chatter renders. |
| | `-1977,0 +1983,94` | REQ-1/2/4/7, INV-4/5 · Chatter tests: release the first lead's held history after the second lead opens. Check that no old message or activity appears and that the new lead keeps its note and activity controls. |
| [Search Hoot](../static/tests/crm_offline_search.test.js) | `-3979,0 +3980`; `-4131,0 +4133,34`; `-4133 +4168,12`; `-4143,0 +4190` | Saved lead opening, REQ-1/4/7, INV-4 · Saved Pipeline tests: cover the list and Kanban paths. A miss reports the missing lead while views are pending; a hit reads the full snapshot once. |
| [Status Hoot](../static/tests/crm_offline_status.test.js) | `-2961,0 +2962,128` | Desktop lead opening, REQ-1/4/5/7, INV-4/7 · Form tests: compare equal and changed desktop previews. Check that revalidation during a pending saved detail read prevents prepared chatter from rendering. |
| | `-6360,0 +6489`; `-6390,11 +6519,7` | Saved lead opening, REQ-1/7 · Form tests: provide the chatter predicate and check that the history reads start before either the saved hit or the network fallback. |

The PR edits cover this section, the [technical inventory pointer](#technical-inventory-documents-and-dashboard) and the [lead-opening scorecard](#technical-text-lead-opening-delivery). All three serve REQ-8 at the PR-description integration point.

#### Lead-opening diagnostics

- **Desktop lead opening and request order:** Across six warm desktop pairs against the exact pin, the branch's median lead-opening time was 52.9 ms slower. In each arm, one of seven openings sent the boot `/mail/store` batch before `get_views`; both instances had a cold action-cache miss. That sample cannot settle the original request-order comparison. It is not [P1](offline_report.md#december-31-p1).
- **Saved lead opening:** On the 10,000-lead fixture with a real network proxy and 4× CPU throttling, the cut took 1,368 ms to show the name and 1,791.5 ms to show the note on a cold opening. The note took 1,101.8 ms when opening overlapped a flapping interval. On the weak link it took 822.8 ms from cache and 1,112.2 ms live. These timings do not establish the full [S4](offline_report.md#december-31-secondary-checks) verdict or its 200 ms long-task limit.
- **Delayed history after a lead switch:** The controlled race passed. Releasing the previous lead's delayed history after opening another lead did not publish stale messages or activities or disable the current lead's note and activity controls.

Desktop parity and saved-lead responsiveness remain open. These diagnostics do not replace the release report or change its verdicts.

### Modified paths

| Path | Base and delivered hunk lines | Requirement and integration point or departure |
| --- | --- | --- |
| `addons/crm/controllers/__init__.py` | `-4,0 +5` | REQ-3/4, INV-3/4 · CRM server: register the guarded controllers. |
| `addons/crm/models/__init__.py` | `-21,0 +22,2` | REQ-3/6, INV-3 · CRM server: register the ledger and journal models. |
| `addons/crm/security/ir.access.csv` | `-35,0 +36,2` | REQ-4, INV-4 · CRM server: grant system administrators read-only access to the ledger and fence. |
| `addons/crm/static/src/views/crm_control_panel.js` | `-0,0 +1,2`; `-4,0 +37`; `-7,0 +41` | REQ-1/2/5, INV-5/7 · Control panel status template and component. |
| `addons/crm/static/src/views/crm_control_panel.js` | `-2,0 +5,30` | REQ-1/5, INV-7 · Outside the planned hooks: pass the verified view ID and boot wait to the first saved Pipeline load. Pass the saved record limit to the native view as well. |
| `addons/crm/static/src/views/crm_control_panel.js` | `-8,0 +43,144` | REQ-1/2/5, INV-5/7 · Outside the planned hooks: limit degraded switches to saved Pipeline views and show recovery if a connected switch loses its connection. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | `-0,0 +1,48`; `-1,0 +50,14`; `-2,0 +65,6`; `-3,0 +72,48` | REQ-1/2/3/4/5 · Form record, model and controller: dependencies for saved reads, keyed actions, recovery and the separate Save indicator. A helper clears stale Phone formatting. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | `-6,17 +122,146`; `-24 +269`; `-27,5 +272,106` | REQ-2/3/4, INV-1/3/4/5, D13 · Form record: preserve the native save for other models, bind accepted CRM saves to their record and capture partner values for augmented fields. Project a durably queued edit and clear stale phone formatting. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | `-33,4 +379,13` | REQ-2/3/4/5, INV-1/4/7 · Form record: clear relation commands after applying a queued edit. Preserve the native create result. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | `-38,2 +393,13`; `-41,2 +407,7`; `-43,0 +415`; `-45,2 +417,9`; `-47,0 +427,2`; `-49,3 +430,20`; `-53 +451` | REQ-2/3/4, INV-4/5/7 · Form record: restrict degraded field edits, choices, onchange and pending values. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | `-63,0 +462,2237` | REQ-1/2/3/4/5, INV-1/4/5/7, D14/D17/D18 · Form model and controller: scoped reads and settlement, pending field display, eligibility, guarded buttons and saved Back. Desktop uses the minimal action facts. On a phone, related choices wait for idle and the small status component mounts on first use. Compare the underlying records to bind saves and partner snapshots across proxies. Start live Chatter early on an eligible phone or app form without a highlighted message. Skip the overlay read only when the current queue revision shows no pending edit, move or create for the lead. Review can open another saved lead in the mounted form after clearing unsaved changes and rechecking the target. Keep dirty-state rendering in the Save indicator. On a saved read miss, show recovery and observe only a still-current request. Skip unload saving only for the clean, withheld record during company reload. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | `-68,0 +2704,8`; `-69,0 +2713,3` | REQ-1/2/5, INV-5/7 · Form view registration: connect CRM view props and controller/rendering hooks. |
| `addons/crm/static/src/views/crm_kanban/crm_column_progress.js` | `-4,0 +5,4`; `-18,0 +23,65` | REQ-1/2/4/5, INV-4/5, D14 · Progress click guards and reason; also hosts the saved recurring-revenue permission check outside the click hook. Only degraded rendering inspects saved permission. |
| `addons/crm/static/src/views/crm_kanban/crm_column_progress.js` | `-14 +18` | REQ-1/4, INV-4 · Outside the planned hooks: recurring revenue needs a scoped permission at render, before any click. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | `-0,0 +1,33`; `-1,0 +35,10`; `-7,0 +123,1818`; `-33,0 +2190` | REQ-1/2/3/4/5, INV-1/4/5/7, D13/D18 · Kanban model and record: keyed saves, provenance and pending overlays. Keep the create key for settlement without projecting a card while the editor waits for its first guarded reply. A tag restored by a later pending edit keeps its saved label and color on the card (REQ-1/2, INV-4/5). Healthy desktop publishes the root without waiting for the search panel; capture prepares the latest raw snapshot at idle after renderer confirmation, except that a checked network board saves after render without waiting for idle. Restore the saved search and column extent only in the current scope. After a lost refresh, reuse the preview only if its request and extent match the saved board. A grouped access refusal during recovery withholds the old root until a fresh authorized result replaces it. For INV-7, a healthy board with no pending work skips the overlay refresh. New cards on healthy grouped desktop boards prepare their data before becoming reactive. Related lists keep the published parent for later updates. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | `-2,0 +46,72` | REQ-1/2/3/4, INV-4/5/7, D13/D18 · Kanban model and grouped moves: add saved-read and stage helpers, reject incomplete or duplicate selections, and look for dragged placeholders only in loaded groups. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | `-12,6 +1945,2`; `-19,4 +1948,86`; `-23,0 +2035,57`; `-25 +2093,24`; `-27,3 +2118,9`; `-30,0 +2128,59` | REQ-2/3, INV-1/2/5/7, D13 · Grouped moves use the native desktop path and check the first moved lead in display order for the stage reward. Protected moves check the current saved destination, journal dependent moves and apply returned records to the current columns. Degraded moves do not show the reward. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_renderer.js` | `-0,0 +1,15`; `-3,0 +19,11`; `-12,0 +43`; `-15,0 +47,2` | REQ-2/3/5, INV-5 · Kanban renderer component hooks: wire pending records and quick create. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_renderer.js` | `-9,0 +36,4` | REQ-1/5, INV-7 · Outside the planned hooks: skip the stage description request in the CRM column header while degraded. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_renderer.js` | `-16,0 +50,600` | REQ-1/2/3/5, INV-4/5/7 · Kanban renderer: stage-only drag, saved destination checks, pending focus and column notices. The four guarded getters return `undefined` when no value is available. A disk-cold phone board paints one card per open column before mounting the rest in frames. A healthy desktop board does not batch cards. For INV-7, fill the progress cache before a new network-confirmed desktop board renders, which avoids a second render pass. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_view.js` | `-0,0 +1,19`; `-2 +21,21`; `-9,0 +49,212`; `-18,0 +392,467`; `-26,0 +867,183` | REQ-1/2/4/5, INV-4/5/7 · Kanban controller and templates: gate New and Quick Add, scope saved navigation, and show search and recovery. Withhold old cards after a grouped refusal. Show loading during a replacement read and pause card batches while a phone opens a lead. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_view.js` | `-11,0 +263,8` | REQ-1/5, INV-7 · Outside the planned hooks: view props pass the verified view ID, boot wait and scroll state before the model loads. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_view.js` | `-17,0 +277,114` | REQ-1/2/4/5, INV-4/5/7 · Mixed: set up CRM controls, saved choices and recovery. Outside the mapped controller hooks, `crmAwaitBootData` makes the verified first board load non-lazy. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_view.js` | `-30 +1053,21` | REQ-1/5, INV-7 · Outside the planned hooks: the registered renderer confirms the displayed board for desktop capture and first phone priming. |
| `addons/crm/static/src/views/crm_list/crm_list_view.js` | `-1 +1,31`; `-2,0 +33,6`; `-3,0 +40`; `-6,0 +44,1366`; `-9,6 +1412,4` | REQ-1/2/4/5, INV-4/5/7, D18 · Mixed: the model and controller supply saved rows, age, read-only controls and recovery. View props carry `crmAwaitBootData` outside the planned hooks. The first verified List waits for saved rows. Back restores the saved offset, search and focus instead of opening a retired view. |
| `addons/crm/static/src/views/crm_search_model.js` | `-3,0 +4,8`; `-6 +14,94`; `-10,0 +112,6`; `-38,4 +183,0`; `-87 +466`; `-99,6 +477,0`; `-115,10 +492,10`; `-126 +503,5`; `-129,2 +510,37`; `-133,0 +550`; `-135 +552,5`; `-138 +559`; `-141,2 +562,25`; `-145 +589`; `-148,10 +592,24`; `-159,5 +617,33`; `-164,0 +651,12`; `-167,3 +665,8`; `-192,5 +694,0`; `-197,0 +696,10`; `-200,5 +708,4`; `-210,3 +717,71`; `-214,4 +788,0`; `-218,0 +790,8`; `-231,5 +809,0`; `-236,0 +811,3` | REQ-1/4, INV-4/7, D2 · Search model: fence the online team key and offer only saved teams while degraded. |
| `addons/crm/static/src/views/crm_search_model.js` | `-16,0 +124`; `-21,0 +130,19`; `-24,3 +150,0`; `-28 +152,23`; `-45,0 +188,12`; `-46,0 +201,3`; `-49,0 +207,203`; `-64,4 +423,0`; `-69 +425,12`; `-76,0 +444,12`; `-105,0 +479,4` | REQ-1/2/4, INV-4/5/7, D2 · Search model: restore exact search, domain and extent instead of fetching or recomputing unsaved choices. |
| `addons/crm/tests/__init__.py` | `-21,0 +22,4` | REQ-7 · Tests: import the four CRM offline Python modules. |
| `addons/crm/wizard/crm_lead_lost_views.xml` | `-7 +7` | REQ-2/3, INV-5/7 · CRM server: select the CRM Lost wizard controller. |
| `addons/web/static/src/core/autocomplete/autocomplete.js` | `-174,0 +175,9` | REQ-7, INV-7 · Inherited from the pin: cancel pending search when the input no longer needs a search. |
| `addons/web/static/src/core/autocomplete/autocomplete.js` | `-251,0 +261` | REQ-7, INV-7 · Inherited from the pin: clear pending input when an option is selected. |
| `addons/web/static/src/core/crypto.js` | `-5,0 +6,37`; `-9,8 +46,5` | REQ-1/4, INV-4, D3 · Crypto constructor and helpers: accept the persisted key object and wrap or unwrap the journal key. |
| `addons/web/static/src/core/network/rpc_cache.js` | `-1 +1,7`; `-3,0 +10`; `-83 +485,7`; `-86 +494,2`; `-89 +498,2`; `-238,0 +1188,3`; `-239,0 +1192,5` | REQ-1/4, INV-4/7, D18 · Outside the planned hooks: set up the cache access version and retirement state. The read cache opens `rpc` with `CacheIndexedDB`. Invalidation drops the boot handoff and pending RAM writes. |
| `addons/web/static/src/core/network/rpc_cache.js` | `-4,0 +12,379` | REQ-1/4, INV-4/7, D18 · Mixed: report saved age and add scope checks beyond `onSource`. `prepareRPCDiskHandoff` lets the first current boot route reuse exact, verified disk rows and clears them after the load. The per-database lock gives table upgrades and deletion exclusive access. Ordinary opens, including direct RPC entry clears, share the lock. Revocation uses the same cache wrapper even before an RPC cache is installed. |
| `addons/web/static/src/core/network/rpc_cache.js` | `-21,11 +407,13` | REQ-1/4, INV-4/7, D3/D18 · Mixed: define provenance plus disk and error options. The callback-copy observer lets the choice cache keep the original request scope. |
| `addons/web/static/src/core/network/rpc_cache.js` | `-47,0 +436,14`; `-247,0 +1205,11` | REQ-1/4, INV-4/7, D18 · Outside the planned hooks: register disk-read observers and construct a read-only boot cache without the online size check. |
| `addons/web/static/src/core/network/rpc_cache.js` | `-99,0 +510,203` | REQ-1/4, INV-4/7, D18 · Mixed: keep `savedAt` separate from request-based expiry. Check access, expiry and per-key invalidation before reusing a handoff row or reading disk. Discarding a denied scoped entry drops the handoff and can revoke shared disk access. |
| `addons/web/static/src/core/network/rpc_cache.js` | `-106 +719,10`; `-111 +733,6`; `-116 +743,4`; `-118 +748,29`; `-120 +778,3`; `-123,0 +784,38`; `-127 +825,6`; `-130,2 +833,27`; `-136,0 +865`; `-138 +867,8`; `-140,0 +877,4`; `-143 +883`; `-145,0 +886,18`; `-146,0 +905,9`; `-147,0 +915,4`; `-154,0 +940,3`; `-156 +944`; `-160 +948,6`; `-162,11 +955,46`; `-178,0 +1007,36`; `-179,0 +1044,3`; `-180,0 +1048,5`; `-182,3 +1054,3`; `-185,0 +1058`; `-187,5 +1060`; `-193 +1062,6`; `-202,2 +1076`; `-206,21 +1079,8` | REQ-1/4, INV-4/7, D18 · Mixed: `read()` reports RAM, disk and network provenance to opt-in readers. It timestamps network fulfillment and falls back to `timestamp` for older rows. The same code also handles disk-commit observation, scoped denial and reply retirement. |
| `addons/web/static/src/core/network/rpc_cache.js` | `-149,3 +920,17` | REQ-1/4/5, INV-4/7, D3/D18 · Outside the planned hooks: compare and copy results for refresh callbacks only while current, and carry choice scope across the copy. |
| `addons/web/static/src/core/network/rpc_cache.js` | `-231,2 +1091,86`; `-233,0 +1178`; `-235 +1180,5` | REQ-1/4, INV-4/7, D18 · Mixed: report the source and age of cached returns. The disk-only path checks access before reusing an eligible RAM entry or verified boot row; owner retirement clears RAM. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-2 +1,0`; `-6,0 +6,2`; `-10 +11,2`; `-12,0 +15`; `-16,0 +20,35`; `-20,2 +58,6`; `-24,0 +67,200`; `-50,0 +372,2`; `-60,2 +383,2`; `-63,2 +386,30`; `-77 +427,0`; `-78,0 +429,4`; `-80,0 +435,46`; `-118 +576,8` | REQ-1/3/4, INV-1/4/6, D2/D3/D13 · Mixed: set up the keyed sender and scoped stores. Import the locked cache wrapper instead of the shared wrapper. Setup also guards stock form saves and stops saved reads and sends at teardown. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-41,0 +284,77` | REQ-1/4, INV-4, D3 · Outside the planned hooks: the adapter checks reused searches and scopes option publication in the stock picker. It leaves the widget source files unchanged. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-48 +367,3` | REQ-2/3, INV-6, D14 · Outside the planned hooks: leave Reload available offline after a journal version change. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-54 +377` | REQ-1/4, INV-4, D2/D3 · Outside the planned hooks: use `CacheIndexedDB` for `offline` so peer opens wait behind its table upgrades and deletion. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-95,2 +495,51` | REQ-1/3/4, INV-2/3/4, D3/D11 · Mixed: exclude keyed replies from ordinary connectivity handling and update the sender from current signals. The listeners also track the scope of choice requests and results. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-101 +550,3`; `-105 +556,2`; `-107 +559,4` | REQ-1/4, INV-4, D2/D3 · Outside the planned hooks: retire scoped reads when the cache-clear event fires. An action-load clear invalidates legacy choice data and the bound owner's choice table without clearing other owners' tables. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-111 +566`; `-113,0 +569,3`; `-437 +1895`; `-443,0 +1902,3`; `-445,0 +1907,4`; `-452,0 +1918,3` | REQ-4, INV-4/7 · Outside the planned hooks: stop a destroyed client from starting or continuing a legacy drain. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-141 +605,0`; `-172,0 +628,2` | REQ-1/4, INV-4, D2/D3 · Outside the planned hooks: keep scoped visits in memory across transitions and retire saved choices when the connection returns. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-159,10 +623`; `-174,0 +632,4`; `-177,0 +639,21` | REQ-3/4, INV-2/4, D11/D12 · Outside the planned hooks: one current ping timer reschedules with the stock backoff. A real connection loss withdraws replay assurance until access is checked again. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-202,2 +684`; `-205,9 +686,24`; `-214,0 +711,44`; `-216,2 +755,0`; `-229,0 +768,14`; `-238 +790`; `-251,11 +803,67`; `-263 +871,13`; `-266,0 +887,12`; `-376,2 +1654,115`; `-386,3 +1777,35`; `-390,8 +1813,6`; `-398,0 +1820`; `-400 +1822,37` | REQ-1/4, INV-4, D2 · Visited state: bind reads, keys and writes to the owner. Serialize competing visit updates. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-270,0 +903,36` | REQ-2/3, INV-3/5, D13 · Outside the planned hooks: stock CRM form saves that lose the connection warn instead of queuing. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-271,0 +940,3`; `-476 +3136,9` | REQ-2/3, INV-3/5, D13 · `scheduleORM` refuses claimed models, and the legacy load leaves out their rows. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-297,2 +968,69`; `-301,3 +1039,243`; `-307 +1285,85`; `-311,10 +1505,8`; `-324 +1516,21`; `-327,3 +1539,41`; `-351 +1622,0`; `-354 +1625,10`; `-357,3 +1637` | REQ-1/4, INV-4, D3 · Mixed: scope many2x reads and formatting. The same hooks associate results with the original request, batch writes at idle, flush before a matching read, and track session and durable choice lifetimes. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-309,0 +1372,132` | REQ-1/4, INV-4, D3 · Outside the planned hooks: validate saved choices before showing or selecting them. Recheck reused online searches offline and remove displayed choices when their scope ends. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-342,0 +1593,18`; `-345,5 +1613,9` | REQ-3/4, INV-4/6, D12 · Outside the planned hooks: forget the cleared ping timer and update the keyed busy flag on owner end. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-474,0 +1943,1192` | REQ-3/4, INV-1/2/3/4/6, D7/D8/D11 · `submit` and keyed sender: commit intake before dispatch, send under the owner lock, retry with the same key and match each settlement to its attempt. A local change restarts an overlapping peer hold read. Loss on the first attempt exposes the waiting state before trace storage finishes. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-361 +1639` | REQ-1/4, INV-4, D3 · Use the shared choice label when encrypting saved options. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-373,2 +1651,2` | REQ-1/4, INV-4, D2 · Keep the owner epoch in the saved visit key and document its two-part return value. |
| `addons/web/static/src/core/offline/offline_plugin.js` | `-521,0 +3190,10` | REQ-4, INV-4 · Purge saved reads after the journal records that the owner ended. |
| `addons/web/static/src/core/session/check_identity.js` | `-3,0 +4`; `-143 +144,2`; `-144,0 +147`; `-146 +149` | REQ-4, INV-4, D16 · Identity-dialog dismissal: end the offline owner around the existing logout request. |
| `addons/web/static/src/service_worker.js` | `-4,3 +4,2`; `-8 +7,20`; `-10,0 +29,20`; `-12,6 +50,23` | REQ-1/5, INV-7, D15 · Worker registration scope, cache name, install and activation. |
| `addons/web/static/src/service_worker.js` | `-21,3 +76,34`; `-24,0 +111,3`; `-26,9 +115,26`; `-36,2 +142`; `-39,3 +144,2`; `-54 +285`; `-66,3 +396,19` | REQ-1/4, INV-4, D15 · Verify the shell and typed manifest, bind the offline document to its owner and cache generation, and serve only eligible assets. Recheck the generation and owner before returning the shell. |
| `addons/web/static/src/service_worker.js` | `-43,10 +147,137` | REQ-1/4, INV-4, D15 · Build the offline document from the current owner’s verified shell and manifest. Check the replacement document before publishing its binding. |
| `addons/web/static/src/service_worker.js` | `-56,5 +287,87`; `-62 +375,15`; `-64 +391,4` | REQ-1/4, INV-4, D15 · Check the saved resource list in batches. Serve current-epoch, correctly typed assets; withdraw readiness if an expected asset is missing. |
| `addons/web/static/src/service_worker.js` | `-70 +416,343` | REQ-1/4/5, INV-4/7, D15/D16 · Recover client bindings, check login redirects and retain generations still in use. Start the cache and owner reads together, then check the predecessor alongside the client inventory. |
| `addons/web/static/src/service_worker.js` | `-78,6 +766,12`; `-85,11 +779,21` | REQ-1/4/5, INV-4/7, D15/D16 · On a navigation fetch failure, use the verified offline document or the neutral page. Start shell capture only inside the worker's scope; distinguish sign-out from an opaque redirect. |
| `addons/web/static/src/service_worker.js` | `-96,0 +801,9`; `-98,3 +811,17`; `-101,0 +829,10`; `-103 +839,0`; `-105 +841,8` | REQ-1/4/5, INV-4/7, D15/D16 · Shell capture: reject redirected and debug responses and check the prior epoch before binding or recovering a shell. Keep a bounded set of candidates and remove failed ones. |
| `addons/web/static/src/service_worker.js` | `-130,0 +874`; `-131,0 +876,17`; `-134 +895`; `-136 +897,38`; `-139,0 +938,32` | REQ-1/4, INV-4/7, D15/D16 · Fetch: serve the neutral page or scoped assets, and detect logout. |
| `addons/web/static/src/service_worker.js` | `-213,0 +1044,812`; `-215,0 +1858`; `-231,2 +1874,6` | REQ-1/4/5, INV-4/7, D15/D16 · Worker messages: validate asset origin, path and type, prepare the manifest, publish a checked session and retire an ended epoch. A reconnected offline document can re-verify the generation it used. The worker checks the active owner, document binding and all required assets before publishing readiness again. |
| `addons/web/static/src/start.js` | `-1 +1`; `-3,0 +4,20`; `-4,0 +25`; `-7,3 +27,0`; `-36,2 +338,7`; `-39,3 +345,0` | REQ-1/4, INV-4/7, D4/D5 · Startup RPC cache, owner capture and offline boot checks before root mount. |
| `addons/web/static/src/start.js` | `-11,7 +29,285` | REQ-1/4, INV-4, D4/D5/D16 · Mixed, outside the planned hooks: load the read key alongside document readiness and tear down a mounted client at owner end. On a healthy desktop, signal when its first view has drawn so idle work can follow it. |
| `addons/web/static/src/start.js` | `-27,0 +324,6` | REQ-5/7, INV-7 · Outside the planned hooks: put the existing iOS meta tag in the real entry point, away from the testable mount. |
| `addons/web/static/src/webclient/actions/action_plugin.js` | `-20 +20,2`; `-2001,0 +2005` | REQ-1/4, INV-4, D3 · Outside the planned hooks: import and install `installMany2XChoiceLifetime` on the stock `Many2XAutocomplete` when the action module loads. |
| `addons/web/static/src/webclient/actions/action_plugin.js` | `-1627 +1628,3` | REQ-3, INV-3/7, D17 · `doActionButton`: select the optional transport at `call_button`. |
| `addons/web/static/src/webclient/menus/menu_service.js` | `-1 +1,2`; `-2,0 +4,22`; `-4,2 +27`; `-48,4 +71,7`; `-52,0 +79,50` | REQ-4, INV-4, D4 · Mixed: use the shared menu store and track the owner until teardown. Scope the first desktop menu read without waiting for its read key. |
| `addons/web/static/src/webclient/menus/menu_service.js` | `-10,3 +32,3`; `-14,2 +36,2`; `-17,2 +39,2`; `-21 +43` | REQ-1/4/5, INV-4/7, D4 · Outside the planned hooks: hold the stock eager promise from startup. Reuse it on the first load and send the ordinary GET on reload. |
| `addons/web/static/src/webclient/menus/menu_service.js` | `-28 +50`; `-36 +58`; `-46 +68,2`; `-82 +357`; `-93 +368` | REQ-1/4, INV-4/7, D4 · Outside the planned hooks: start with empty menus, handle missing entries, and stop app changes and menu actions at owner end. |
| `addons/web/static/src/webclient/menus/menu_service.js` | `-54,8 +130,120`; `-64,0 +253,67`; `-66 +321,12`; `-68,4 +334,13`; `-88,2 +363`; `-90,0 +365` | REQ-1/4/5, INV-4/7, D4 · Mixed: show valid saved menus first. Save a changed native boot reply after showing it, under the captured active epoch. `prepareOfflineSnapshot` checks the authenticated owner, debug mode, registry and epoch. Its snapshot supplies the final row when a phone tab or the CRM app first saves menus. It can refresh the row on reconnect. An empty cache saves version, payload and owner stamp without clearing empty stores. Reload does not write. Offline startup requires saved menus. |
| `addons/web/static/src/webclient/user_menu/user_menu_items.js` | `-12,0 +13`; `-123 +124,2`; `-125,0 +128`; `-127 +130` | REQ-4, INV-4, D16 · User-menu logout: end the offline owner around the existing logout request. |
| `addons/web/static/tests/core/autocomplete.test.js` | `-17 +17`; `-162,0 +163,34` | REQ-7, INV-7 · Outside path map; restored from the pin: import the stock signal and restore the case for selection during a pending search. |

### Exact-pin widget correction

`git diff --cached <revision> -- <paths below>` compares the two widget files and their existing Hoot test with the pin and the assigned base.

| Path | Compared with `a240a91e` | Compared with `ee8c13ea` |
| --- | --- | --- |
| `addons/web/static/src/core/autocomplete/autocomplete.js` | No diff | Upstream pending-input cancellation on option selection. |
| `addons/web/static/src/views/fields/relational_utils.js` | No diff | No diff. |
| `addons/web/static/tests/core/autocomplete.test.js` | No diff | Upstream pending-search selection case and its import. |

The feature installs its saved-choice adapter from `action_plugin.js` and implements it in `offline_plugin.js`. Both files appear in the plan; the adapter itself is outside their planned hooks.

### Menu reply ownership follow-up

This historical table records the menu-only delta against `92f7bff245e`. The later timing variant for a CRM-only upgrade is in `093862f56de`. See [Modified paths](#modified-paths) for current coordinates.

| Path | Zero-context hunks | Requirement and integration point |
| --- | --- | --- |
| [`addons/web/controllers/home.py`](../../web/controllers/home.py) | `-104,0 +105` | REQ-4, INV-4, D4 · Add the authenticated database and user ID to the existing menu GET response headers. |
| [`addons/web/views/webclient_templates.xml`](../../web/views/webclient_templates.xml) | `-294 +294,4` | REQ-4, INV-4, D4 · Give `odoo.loadMenusPromise` access to the response that produced its JSON, without a second fetch. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | `-17,0 +18`; `-18,0 +20`; `-22,0 +25,11`; `-25,0 +39,2`; `-30,2 +45,10`; `-33,3 +56,3`; `-37 +60`; `-171 +194`; `-175 +198`; `-180 +203`; `-212 +235`; `-214,0 +238,3`; `-218 +243,0`; `-248 +273`; `-256,3 +281,3`; `-267 +292`; `-291 +316` | REQ-4, INV-4, D4 · Read proof from the eager or direct reply and reject a different owner. Carry matching proof through startup and refresh to the fenced save. Apply the reply check on explicit reload without writing the cache. |
| [`addons/web/static/src/core/offline/offline_scope.js`](../../web/static/src/core/offline/offline_scope.js) | `-94 +94`; `-102 +102`; `-1159 +1159,5`; `-1188 +1192` | REQ-4, INV-4, D4 · Share the trusted shell identity and comparator. Commit the verification stamp with the row and require it before reading the payload. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | `-704,0 +705,2`; `-708 +710,2`; `-713,2 +716,9`; `-755 +765`; `-1035,0 +1046,65`; `-1038 +1113`; `-1047,0 +1123`; `-1051 +1127`; `-1054 +1130,43` | REQ-4/7, INV-4, D4 · Test the proof on the response itself for both fetch paths, exclusion of old rows, deferred saving and mismatch handling on refresh and reload. |

Both the controller and bootstrap hooks were outside the map in that revision. The earlier variant added only the owner header; the later variant also sent timing proof. Neither added a request or changed authentication or menu JSON. See the [historical runs](offline_report.md#historical-menu-evidence) for the upgrade checks and timeouts. They do not establish P1 or P3.

### Added paths

Each added file has one hunk against the assigned base. Its range covers the whole file.

| Path | Delivered lines | Requirement and role |
| --- | --- | --- |
| `addons/crm/controllers/offline.py` | 1–1903 | REQ-2/3/4/5/7, INV-3/4/5 · Server: guarded routes, readiness, metrics and worker endpoint. Admit only the listed stock SMS hooks on ordinary notification paths. Refuse SMS-specific or untraced paths. |
| `addons/crm/doc/offline_dashboard.json` | 1–216 | REQ-7/8 · Documents: Grafana template for the required local signals. |
| `addons/crm/doc/offline_decision_log.md` | 1–554 | REQ-8 · Documents: alternatives, reasons, risks and deviations. See the Cache database changes, Separate the phone’s older-message request, and Saved-history paging rows. |
| `addons/crm/doc/offline_pull_request.md` | 1–3249 | REQ-8 · Documents: hunk and prose evidence, reported defects and declines. |
| `addons/crm/doc/offline_report.md` | 1–1169 | REQ-8 · Documents: capabilities, external paths, data changes, evidence and limits. |
| `addons/crm/doc/offline_traceability.md` | 1–226 | REQ-4/6/8 · Documents: map persisted records and keys in both directions. |
| `addons/crm/models/crm_offline_journal.py` | 1–17 | REQ-3/6, INV-3/6 · CRM server: journal sequence fence. |
| `addons/crm/models/crm_offline_operation.py` | 1–150 | REQ-3/6/7, INV-3 · CRM server: unique operation ledger, retention and metric queries. |
| `addons/crm/static/src/offline/crm_chatter_offline.js` | 1–2788 | REQ-1/2/3/4, INV-3/4/5 · Kernel: scoped chatter capture and reads, notes and activity completion. The age patch avoids offline checks on a healthy desktop. For REQ-1, `finishCrmOpeningPage` keeps the older phone message request off the first paint. `Thread.fetchMessagesData` sends it separately from metadata through the scoped Mail path. `MailThread.crmCanLoadOlderOffline` allows Load More only for a current, readable thread. |
| `addons/crm/static/src/offline/crm_chatter_offline.xml` | 1–165 | REQ-1/3/5, INV-4 · UI: show saved history age, gaps and note status. Compile the history labels on first use and let the rep close an open chatter search offline. For REQ-1, the `mail.Thread.loadOlder` extension marks the native button for offline use when the saved CRM thread passes the eligibility check (122–127). |
| `addons/crm/static/src/offline/crm_install_item.js` | 1–59 | REQ-5 · UI: small-screen menu item opens the existing scoped installer. |
| `addons/crm/static/src/offline/crm_kanban_quick_create.js` | 1–233 | REQ-1/2/3/5, INV-1/5/7 · UI: keyed create with saved stage defaults and no offline onchange. |
| `addons/crm/static/src/offline/crm_kanban_record.js` | 1–439 | REQ-2/3/4/5, INV-4/5 · UI: pending and refused cards, read-only previews and eligible stage moves. The card marker checks the connection before reading saved membership; retired cards still cannot expose controls. |
| `addons/crm/static/src/offline/crm_kanban_record.xml` | 1–150 | REQ-2/3/5 · UI: show pending and refused cards and their preview controls. On degraded boards, show the saved salesperson name instead of the avatar. |
| `addons/crm/static/src/offline/crm_keyed_orm.js` | 1–398 | REQ-1/2/3/4, INV-1/3/4/5/7 · Kernel: scoped reads and keyed transport with record-bound acceptance. |
| `addons/crm/static/src/offline/crm_lead_lost_form.js` | 1–151 | REQ-2/3/5, INV-1/3/5/7 · UI: submit one guarded wizard intent while keeping the native desktop path. Record the native Lost wizard reply for its scoped saved-reason write. |
| `addons/crm/static/src/offline/crm_lost_offline_dialog.js` | 1–160 | REQ-2/3/4, INV-1/4/5 · UI: submit a saved reason and closing note as one intent. Isolate the background while the dialog is active and release it on close. |
| `addons/crm/static/src/offline/crm_lost_offline_dialog.xml` | 1–61 | REQ-2/5, INV-5 · UI: label the active Lost modal and keep its controls tied to pending intake. |
| `addons/crm/static/src/offline/crm_offline_boot_check.js` | 1–1000 | REQ-1/4/5, INV-4/7 · Check saved route data at boot and pass verified disk rows to the first Pipeline load. Open saved leads from Kanban or List and restore their original page on Back. |
| `addons/crm/static/src/offline/crm_offline_capabilities.js` | 1–375 | REQ-2/4/5, INV-4/5 · Kernel: classify actions and eligible fields under current scope. |
| `addons/crm/static/src/offline/crm_offline_gate.js` | 1–1101 | REQ-2/4/5, INV-5 · Kernel: refuse unsupported activation across views, menus and overlays. While a phone is idle, add passive annotations; check focus and activation without waiting. |
| `addons/crm/static/src/offline/crm_offline_helper.js` | 1–747 | REQ-1/4/5, INV-4 · Verify the saved page and restore its search and page state. Offer verified alternatives only while saved navigation is allowed. A grouped permission refusal is terminal for that read: no saved alternatives or Back in the helper. Batch healthy desktop relation choices through the shared plugin. |
| `addons/crm/static/src/offline/crm_offline_helper.xml` | 1–41 | REQ-1/5 · UI: missing-data and Back controls. |
| `addons/crm/static/src/offline/crm_offline_markers.xml` | 1–269 | REQ-2/5, INV-5/7, D14 · Kernel: mark eligible controls and name refusals. For degraded progress, only counted segments and the rotting filter offer a focusable refusal reason. An empty track is not a control. |
| `addons/crm/static/src/offline/crm_offline_operations.js` | 1–885 | REQ-2/3/4, INV-2/3/4/5 · Kernel: build guarded intents and map their outcomes and pending projections. |
| `addons/crm/static/src/offline/crm_offline_reasons.js` | 1–269 | REQ-1/2/3/5 · Kernel: translated freshness, status and refusal text. Give a pending live Pipeline search its own loading message, distinct from the permission and connection messages. Review says “Add a tag” or “Remove a tag” instead of showing a tag ID. |
| `addons/crm/static/src/offline/crm_offline_review.js` | 1–449 | REQ-3/4/5, INV-2/4 · UI: inspect, open, retry and discard scoped work. |
| `addons/crm/static/src/offline/crm_offline_review.xml` | 1–110 | REQ-3/4/5, INV-4 · UI: review states and recovery controls. |
| `addons/crm/static/src/offline/crm_offline_service.js` | 1–5706 | REQ-1/2/3/4/5, INV-4/5/7 · Kernel: device class, readiness, revalidation, priming, gate and scoped worker. Prime a phone only after the current Kanban renderer confirms its board. Recheck access before replay after a real loss. On a reconnected offline boot, preserve verified request keys and let the worker re-verify the saved generation. |
| `addons/crm/static/src/offline/crm_offline_status.js` | 1–189 | REQ-1/2/3/5, INV-7 · UI: show age, pending fields, reasons and Review. |
| `addons/crm/static/src/offline/crm_offline_status.scss` | 1–119 | REQ-5, INV-7 · UI: status, review and offline view styles. |
| `addons/crm/static/src/offline/crm_offline_status.xml` | 1–90 | REQ-1/2/3/5, INV-5/7 · UI: status and control-panel mount, saved alternatives and reason labels. |
| `addons/crm/static/src/offline/crm_offline_store.js` | 1–1569 | REQ-1/4, INV-4/6 · Kernel: scoped saved CRM records, readiness and overlays. Update only changed lead references inside the snapshot transaction. |
| `addons/crm/static/src/views/crm_form/crm_form.xml` | 1–120 | REQ-1/4/5, INV-4/7 · CRM views: form status slot, withheld and missing-data recovery, and saved navigation. Compile offline-only templates on first use; keep Review alive after the status hides. |
| `addons/crm/static/tests/crm_offline_capabilities.test.js` | 1–6134 | REQ-2/4/5/7, INV-5 · Tests: supported controls, refusal reasons and gate lifecycle. |
| `addons/crm/static/tests/crm_offline_chatter.test.js` | 1–5590 | REQ-1/3/4/7 · Tests: saved history and gaps, notes, and activity completion (F3, V18, V19). The mounted pager test opens three saved windows without a thread RPC. The continuation cases check separate activity reads, Load More retry and a late failure after opening another lead. The earlier native Hoot selection passed 128 cases and 1,590 assertions in each preset. The exact desktop selection passed both cases and 33 assertions in each mode, headless and interactive. |
| `addons/crm/static/tests/crm_offline_lost.test.js` | 1–1341 | REQ-2/3/4/7, INV-5/7 · Tests: offline dialog, protected wizard and healthy desktop wizard. |
| `addons/crm/static/tests/crm_offline_operations.test.js` | 1–7322 | REQ-2/3/4/7, INV-1/2/3/4/5 · Tests: guarded intent routing, keyed intake, retries and settlement. Also covers form behavior and replay readiness. |
| `addons/crm/static/tests/crm_offline_quick_create.test.js` | 1–1988 | REQ-1/2/3/4/7, INV-1/4/5 · Tests: inline create, pending preview, dependent move and withheld receipt (V8/V9, G9). |
| `addons/crm/static/tests/crm_offline_search.test.js` | 1–9502 | REQ-1/4/5/7, INV-4/7 · Test saved search, teams, loaded pages, cold startup, phone-width Back, and priming after mount. Check desktop publication before panel mount, idle capture on ordinary loads and capture without idle after an access check. Exercise grouped refusal with and without RPC cache, live progress, repeat refusal and normal application errors. Check that a successful replacement shows fresh cards and that transport loss shows the connection message. Also checks that updates to related lists reach the reactive parent of both network and disk cards. |
| `addons/crm/static/tests/crm_offline_status.test.js` | 1–7001 | REQ-1/2/3/4/5/7, INV-2/4/7 · Tests: freshness, visibility, review actions, scoped labels and direction/theme classes. Wait for the mounted form and the current saved data after a scope change. Also covers worker startup and boot resources. |
| `addons/crm/static/tests/tours/crm_offline_mobile_tour.js` | 1–784 | REQ-2/5/7, INV-5 · Tests: mobile status, install link, pending controls and refusal behavior. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1–2770 | REQ-7 · Gate harness: drive Chrome, restart the profile and read client evidence. Time cold launch without copying unused bodies. Match traced tasks to their renderer and workload without retaining the raw trace. |
| `addons/crm/tests/offline_gate/fixtures.py` | 1–1250 | REQ-7 · Gate harness: build isolated baseline and candidate fixtures. |
| `addons/crm/tests/offline_gate/observability_check.py` | 1–1787 | REQ-7 · Gate harness: exercise local logs, traces, metrics, readiness and the dashboard. Round the end of Grafana range queries up to the scrape step. Report missing or unexpected series and values that disagree with the ledger. |
| `addons/crm/tests/offline_gate/parity.py` | 1–3651 | REQ-5/7, INV-7 · Compare desktop rendering, traffic, SQL and timing. Wait for login readiness in each arm and collect only expected JSON in timing arms. Repeat incomplete pinned timing rounds within fixed limits. Credit exact lead-reference deletes only with proof of both pipeline saves. Credit a native menu write before page binding only when the observed owner read and written stamp match. On first save, match version, payload and stamp in one committed transaction. If a reset cleared a store with rows, require the clear in order before those writes; do not require a clear of an empty store. Pair unsaved-view markers only when both arms wrote them for the same view and user. Credit a saved Lost-reason row only with its server reply, drawn wizard and commit. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 1–653 | REQ-7, INV-3 · Gate harness: observe committed state, locks and replay effects. |
| `addons/crm/tests/offline_gate/run_gate.py` | 1–2838 | REQ-7/8 · Gate harness: run the checks and record independent verdicts. Probe the native GET without an owner header, stale version check, post-decode write and warm hit with no write. Restore separate S4 fixtures and profiles for timing and renderer tracing. |
| `addons/crm/tests/offline_gate/scenarios.py` | 1–9484 | REQ-7 · Run the reconnection matrix and other offline checks. Read chatter after it renders, and wait for Review controls to stop moving before tapping. For REQ-1 and F3, `_f3_load_history` waits for an enabled Load More button and checks for the oldest note (4027–4055). `_f3_capture` confirms worker control before the cut, checks saved ages and text, and checks eviction (4177–4211). It waits for the partial lead’s first saved page before comparing history. F1 records the saved times just before closing Chrome, after its last online refresh. |
| `addons/crm/tests/offline_gate/suite_report.py` | 1–3960 | REQ-7/8 · Gate harness: compare suites, file scope, hunks, comments and prose. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 1–1011 | REQ-7 · Gate harness: control real connectivity and delivery of requests and replies. |
| `addons/crm/tests/offline_gate/upgrade_check.py` | 1–790 | REQ-6/7 · Gate harness: compare data, relationships, metadata and schema after upgrade (P2). |
| `addons/crm/tests/test_crm_offline_guard.py` | 1–1877 | REQ-3/4/7, INV-3/4 · Tests: guard steps, business effects, rejection rollback, receipts and unchanged unkeyed routes. |
| `addons/crm/tests/test_crm_offline_ledger.py` | 1–1233 | REQ-3/4/6/7, INV-3 · Tests: ledger constraints, access, fence and retention. |
| `addons/crm/tests/test_crm_offline_routes.py` | 1–1788 | REQ-2/4/5/7, INV-5 · Tests: readiness, eligibility, metrics authorization, worker headers and compatibility. `test_installed_crm_sms_notification_eligibility` replaces `test_installed_crm_sms_blocks_message_post_and_feedback`. `test_sms_preference_and_untraced_sms_hook_block_notifications` checks both refusals. |
| `addons/crm/tests/test_crm_offline_ui.py` | 1–873 | REQ-2/5/7, INV-5/7 · Tests: native browser tours and healthy desktop behavior. |
| `addons/web/static/src/core/offline/offline_journal.js` | 1–2243 | REQ-3/4, INV-1/2/4/6, D1/D6/D9/D10 · Web offline service: durable intake, settlement, epoch and trace stores. |
| `addons/web/static/src/core/offline/offline_scope.js` | 1–2235 | REQ-1/4, INV-4, D2/D3/D4/D16/D19 · Web offline service: owner state, keys, purge, boot checks and logout. Direct `rpc` opens take the same shared lock as ordinary cache reads. |
| `addons/web/static/tests/core/network/rpc_cache_provenance.test.js` | 1–2180 | REQ-1/4/7, INV-4/7, D18 · Tests: saved source and time, exact disk reads and default cache behavior. Check that a denied refresh revokes peer RAM and disk copies. Seven cases cover the order of upgrades, deletion and reset, concurrent table creation, quota errors and unavailable locks. |
| `addons/web/static/tests/core/offline/offline_journal.test.js` | 1–2031 | REQ-3/4/7, INV-1/2/4/6 · Tests: strict transactions, watermark, epoch and format changes. |
| `addons/web/static/tests/core/offline/offline_keyed_queue.test.js` | 1–3426 | REQ-3/4/7, INV-1/2/3/4/7 · Tests: keyed sender, late replies, claim exclusion and legacy queue. |
| `addons/web/static/tests/core/offline/offline_scope.test.js` | 1–4949 | REQ-1/4/7, INV-4 · Tests: epoch, logout, key recovery and boot fallback. Native fixtures use locks named for their own cache databases and take the lock for cache deletion. |
| `addons/web/static/tests/core/offline/offline_store_scoping.test.js` | 1–2484 | REQ-4/7, INV-4, D2/D3/D4 · Tests: owner and company separation, saved-first menus, changed-only native save, snapshot precedence, owner end during publication and reload without a write. |
| `addons/web/static/tests/webclient/actions/action_button_rpc.test.js` | 1–238 | REQ-3/7, INV-7, D17 · Tests: injected transport and native fallback. |

### Current CRM Hoot suites

The seven CRM Hoot files in [Added paths](#added-paths) match the planned suites. The table locates the cases from eight former files. Eleven unused owner-header mocks were removed from the capability, chatter, Lost, operations, search and status suites.

| Former file | Receiving suite and lines | Coverage |
| --- | --- | --- |
| `crm_kanban_first_mount.test.js` | [Search: 8556–8645](../static/tests/crm_offline_search.test.js#L8556-L8645) | First card setup and search focus, with early and held replies. |
| `crm_kanban_render_parity.test.js` | [Search: 8647–8724](../static/tests/crm_offline_search.test.js#L8647-L8724) | Healthy card render counts on load and after search. |
| `crm_list_render.test.js` | [Search: 8726–8860](../static/tests/crm_offline_search.test.js#L8726-L8860) | Stock List comparison on load, Archive and unchanged replies. |
| `crm_offline_form_paging.test.js` | [Search: 8862–9096](../static/tests/crm_offline_search.test.js#L8862-L9096) | Saved page order, incremental lead references and deferred form status and history. |
| `crm_offline_inpage_parity.test.js` | [Search: 9098–9502](../static/tests/crm_offline_search.test.js#L9098-L9502) | In-page work: markers, overlays, choice batching, drag guards and snapshot capture. |
| `crm_offline_form.test.js` | [Operations: 5980–6736](../static/tests/crm_offline_operations.test.js#L5980-L6736) | Queued Won, reconnect reads, saved Back and form field behavior. |
| `crm_offline_readiness.test.js` | [Operations: 6738–7122](../static/tests/crm_offline_operations.test.js#L6738-L7122) | Queue-key preparation, ID checks and refresh ordering before replay. |
| `crm_offline_worker.test.js` | [Status: 6382–6572](../static/tests/crm_offline_status.test.js#L6382-L6572) | Simulated activation, boot resources and the insecure Pipeline switch. |

The [full-form lost-reply case: 5240–5508](../static/tests/crm_offline_operations.test.js#L5240-L5508) uses mock `get_views` and `onchange` replies. It still checks the guarded request, pending card and final refusal. Hoot does not verify live registry behavior or committed replay.

### Native menu probe trace

The December 28 run exercised the earlier form of these hooks in Chrome. The table points to the delivered probe and comparison code, not a full P1 run.

| Path | Lines | Requirement and integration point |
| --- | --- | --- |
| [`run_gate.py`](../tests/offline_gate/run_gate.py#L1113-L1240) | 1113–1240 | REQ-7, INV-7 · `_p1_install_menu_probe` records the native GET and decode, stale version reads, menu row reads and transaction commits. |
| [`run_gate.py`](../tests/offline_gate/run_gate.py#L1352-L1384) | 1352–1384 | REQ-7, INV-4/7, D4 · `_p1_menu_costs` checks the native GET and post-decode write on upgrade, then a warm hit with no write. |
| [`parity.py`](../tests/offline_gate/parity.py#L259-L286) | 113–124, 149–176, 259–286 | REQ-7, INV-4/7, D4 · Capture the owner read and transaction commit. Match the payload and owner stamp to the document’s native reply and active epoch. |

### Earlier menu proof hook trace

The table records the December 27, 2026 menu patch, including its startup repair, against `c7b14113a5f`. The path-scoped `git diff --unified=0 --diff-algorithm=minimal c7b14113a5f -- <paths below>` recorded 75 hunks across five changed Web files. The line groups, which include the lines next to deletions, locate the hooks in that patch, not on the merged tree. This comparison does not update the historical index counts or certify the frozen file map.

| Path | Patched lines (hunks) | Requirement and integration point |
| --- | --- | --- |
| [`home.py`](../../web/controllers/home.py) | 103–106 (1) | REQ-4, INV-4, D4 · Outside the planned hooks. Return authenticated owner proof only on opt-in. Keep the ordinary response unchanged and remove `Server-Timing`. The shared route also serves Web-only installations. |
| [`offline_scope.js`](../../web/static/src/core/offline/offline_scope.js) | 58–59, 397–437, 466–469, 1314–1318 (8) | REQ-1/4, INV-4, D4 · Expose the owner-backed start marker. On that online path, allow ordinary menus only when journal storage is unsupported or denied and no owner fence exists. |
| [`menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | 5–11, 35–64, 96–134, 149–171, 189–215, 219–260, 280–293, 310 (32) | REQ-1/4, INV-4, D4 · Select scope from how the page started, not from later owner binding. On a warm start, publish the verified saved menu and use the eager JSON only to detect a change. A first start, a changed eager reply or a refresh without an eager promise needs a proof GET. Explicit reload checks proof and the active epoch without writing the cache. |
| [`offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | 707–712, 793–826, 871–937, 1080–1354, 1392–1396, 1426–1447 (33) | REQ-4/7, INV-4, D4 · Cover eager comparison, missing or wrong proof, and owner binding before or during ordinary startup. Keep the storage fallback, owner end, late reply and reload-without-write checks. |
| [`webclient_templates.xml`](../../web/views/webclient_templates.xml) | 294 (1) | REQ-4/5, INV-4/7, D4 · Restore the stock eager JSON promise. The full template blob equals the exact pin. |
| [Stock menu cases](../../web/static/tests/webclient/menu_service.test.js) | No hunks | REQ-7 · The fixture blob equals the exact pin. Its two failures are not waived. |

The [December 27 evidence](offline_report.md#earlier-proof-header-and-shell-adapter) records two GETs on the first start and one on warm starts for that patch. The [later proof adapter](#earlier-first-start-menu-fetch-trace) checked proof on the first reply, so a stock CRM first start needed only one GET. The [delivered menu path](offline_report.md#scoped-menu-reply-evidence) keeps the single stock eager GET without the proof header or adapter.

The harness at that revision matched the verified menu cache write to the GET that supplied it (`parity.py:112,243,471,2226–2263`). The upgrade probe closed the restored tab before the upgraded server started. It then checked owner proof, the cache write and the warm start (`run_gate.py:1011–1018,1113–1145,1196–1234`).

### Earlier first-start menu fetch trace

This historical trace compares the proof adapter's working tree with checkpoint `11afa7e881f`, not the release pin. Each row records one hunk from `git diff --unified=0 --diff-algorithm=minimal 11afa7e881f`. Negative ranges refer to the checkpoint; positive ranges refer to that working tree. See [Modified paths](#modified-paths) for the delivered menu hunks. The [earlier menu trace](#earlier-menu-proof-hook-trace) covers the two-GET patch.

| Path | Hunk range | Requirement or defect · integration point |
| --- | --- | --- |
| [`addons/crm/controllers/offline.py`](../controllers/offline.py) | `-16,0 +17` | REQ-5 · CRM shell adapter imports `Markup` to preserve the rendered HTML type. |
| [`addons/crm/controllers/offline.py`](../controllers/offline.py) | `-52,0 +54` | REQ-5 · CRM controller imports `Home` to inherit the existing shell route. |
| [`addons/crm/controllers/offline.py`](../controllers/offline.py) | `-55,0 +58,30` | INV-4, INV-7 · The CRM render adapter matches the stock eager code. It pairs the opted-in response with its JSON promise and keeps the stock URL and offline assignment marker. |
| [`addons/crm/controllers/offline.py`](../controllers/offline.py) | `-1719,0 +1752,17` | REQ-4/5 · `CrmOfflineHome.web_client` wraps the individual bootstrap response's renderer after `super()` and leaves it lazy. |
| [`addons/crm/tests/offline_gate/run_gate.py`](../tests/offline_gate/run_gate.py) | `-1212,3 +1212,2` | REQ-7, INV-7 · The P1 menu-cost probe requires exactly one HTTP 200 with the owner header on the first upgraded boot. |
| [`addons/crm/tests/offline_gate/run_gate.py`](../tests/offline_gate/run_gate.py) | `-1216 +1215` | REQ-7, INV-7 · The probe checks that the sole response arrives and decodes before the Pipeline renders. |
| [`addons/crm/tests/offline_gate/run_gate.py`](../tests/offline_gate/run_gate.py) | `-1222,3 +1221,2` | REQ-7, INV-4, D4 · The probe checks that the save follows decode and that no menu payload read starts by then. The separate stale-version check remains. |
| [`addons/crm/tests/offline_gate/run_gate.py`](../tests/offline_gate/run_gate.py) | `-1232 +1230` | REQ-7, INV-7 · The warm-start probe expects the owner header on the sole HTTP 200. |
| [`addons/crm/tests/test_crm_offline_routes.py`](../tests/test_crm_offline_routes.py) | `-16 +16` | REQ-7 · The HTTP suite imports the response type for the lazy-render test. |
| [`addons/crm/tests/test_crm_offline_routes.py`](../tests/test_crm_offline_routes.py) | `-1395,0 +1396,52` | REQ-7, INV-4/7 · Two CRM HTTP tests check the rendered bootstrap, request status and headers, and template and context changes made after `super()`. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | `-43,0 +44,2` | INV-4 · Menu service startup accepts the paired response only for the exact eager promise. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | `-47 +49,2` | INV-4/7 · `fetchMenus()` selects the pair only at startup. The ordinary eager JSON shortcut applies only without a pair and without a captured owner. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | `-52 +55` | INV-7 · `fetchMenus()` builds direct opt-in options only when it cannot reuse the pair. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | `-61 +64` | INV-7 · `fetchMenus()` awaits the eager HTTP response instead of issuing another GET. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | `-65,2 +68,5` | REQ-4, INV-4, D4 · `fetchMenus()` reads proof from the response that supplied the menus. It reuses the already parsed eager JSON. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | `-232 +238` | INV-7 · `updateMenus()` keeps the legacy warm-start comparison only when no paired response exists. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | `-252,5 +258,7` | REQ-4, INV-4, D4 · The publish callback checks proof against the captured owner, or the trusted shell identity when storage is unavailable and no fence exists. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | `-5,0 +6` | REQ-7 · The mapped Web store-scoping suite imports the mock-server helper to start the eager request before mounting. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | `-971 +972` | REQ-7 · The held menu fetch helper accepts an HTTP status for reply-failure coverage. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | `-976 +977` | REQ-7 · The held menu fetch helper sets that status on the mock response. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | `-1357,0 +1359,73` | REQ-7, INV-4/7 · Scoped startup cases assert one fetch and check publication and persistence for matching, missing, malformed and different-owner proof. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | `-1528,0 +1603,48` | REQ-7, INV-4/7 · Storage-denial cases accept only a successful, matching paired reply; none opens the menu cache. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | `-1756,4 +1878,6` | REQ-7, INV-4, D4 · The retired-owner cases add an opted-in warm start alongside the existing cache-hit and cache-miss cases. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | `-1773,0 +1898,3` | REQ-7, INV-4, D4 · The opted-in case starts the eager fetch before testing whether a late reply can publish or write after owner end. |

The earlier adapter changed the rendered bootstrap on CRM databases only when it found the stock eager fetch. Custom or stale templates without that fetch kept their ordinary path. The adapter left the bare `&lang` suffix unchanged. [`home.py`](../../web/controllers/home.py), the stored [bootstrap template](../../web/views/webclient_templates.xml) and the shared [Hoot mock](../../web/static/tests/_framework/mock_server/mock_server.js) had no checkpoint hunks.

The proof header was still in Home. The loader could raise “Menu reply has no owner proof” or “Menu reply belongs to a different owner”. The delivered code in `a8e642f2d93` removed the adapter, the header and both diagnostics. The [December 28 native probe](offline_report.md#december-28-native-menu-probe) is separate from these earlier results.

### Pipeline and acceptance source notes

These source notes describe the reviewed behavior and test limits. They do not establish new test results.

The plugin scopes saved choices to the original request, waits for pending writes to the same table and checks the durable owner before returning choices. Search More matches the original reply's ordered IDs and labels, including when the RPC cache copies a callback result. On a journal version change, setup stops sending and offers a localized Reload. `bootKeyed` checks desktop readiness only for a backlog.

The journal commits intake before dispatch. In a later transaction it commits the attempt marker and trace start together. The sender checks scope and readiness again at launch. Before retirement it tries to save reply evidence, falling back to the scope store if the trace writes fail. Verified owner and identity holds do not wait for those writes.

| Decision | Current source |
| --- | --- |
| Saved choices beyond the store | `action_plugin.js` registers the adapter from `offline_plugin.js`. The stock picker still builds searches and options. Offline reuse of an online memo reads from the scoped cache. Both the durable and session-only paths retire visible options when their scope ends. |
| Worker-boot reconnect | A successful ping starts revalidation on a worker-booted tab. The first scope check skips the wait for the saved form to paint. Replay still waits for authenticated scope and guard readiness. |
| Guard registry change | The sender saves the `changed` hold, then refreshes readiness once for that key while online. The refresh clears only the hold it checked, and only if the guard is ready with the authenticated registry hash and held wire version. If the refresh fails, the sender waits for an existing wake signal. |
| Trace write failure | A proven success or matching receipt can retire the entry even if all reply evidence writes fail. At boot the journal marks only the attempt that retired the entry `unresolved`, with no acknowledgement. An abandoned peer attempt remains `interrupted`, even for the same operation key. |

In the [journal mapping](offline_traceability.md#durable-write-journal), J02's owner counter at `[db,uid]` can store `retiredTraces`. If all J06 reply evidence writes fail, retirement can record `{attempt,epoch,endedAt}` by trace row ID in the same transaction, even when the watermark cannot advance. When the journal adds a marker, it drops markers for trace rows it has already pruned. Older counters need no migration. A journal that cannot commit retirement cannot save the marker either.

The worker’s shell reader and tagged asset fetch helper implement the scoped worker hooks mapped above. The [Wave 1 cold-boot run](offline_report.md#f1-supporting-run-wave-1-cold-boot) and [saved-lead viewport run](offline_report.md#f1-supporting-run-saved-leads-after-a-viewport-change) remain scoped evidence.

| Area | Reviewed source and limits |
| --- | --- |
| Held Pipeline loads and List recovery | `crm_control_panel.js` tracks connection loss during a Pipeline view switch so an unrelated successful request cannot hide a held read. `crm_kanban_model.js`, `crm_kanban_view.js` and `crm_list_view.js` show the helper for missing or unusable pages without waiting for the held request. Back and saved alternatives require the current scope. A saved empty List stays a normal empty list. CRM List tracks the matching refresh and keeps the helper when it fails. |
| Read-only List and mobile layout | `crm_list_view.js` refreshes the age label on mount, hides bulk selectors while degraded and never marks List New as available offline. `crm_kanban_view.js` restores grouped mobile scroll after mount. |
| Cold Pipeline and Back | `crm_offline_boot_check.js`, `crm_offline_service.js`, `crm_offline_store.js` and `offline_scope.js` check scoped action and view data before mount. Readiness keeps the exact request parameters; replies stay in the existing RPC cache. The verified boot choice restores List, Kanban or a saved lead form. `crm_search_model.js` restores native facets and exact page options; `crm_offline_status.xml` reuses the Web facet template. The legacy team key is fenced for all CRM consumers, including late callbacks. Back rechecks the selected view before leaving recovery. Offline progress omits recurring revenue if its permission is not saved. |
| Pending create and dependent settlement | `crm_kanban_model.js` reads pending creates from the owner journal at first load. `crm_kanban_view.js` and `crm_kanban_record.xml` use a read-only pending lane when a stage or board is missing. The pending card’s title button stays available and receives focus before the preview opens. An authorized board reload waits for dependent settlement rather than treating the create reply as final placement. |
| Card admission, stage moves and saved totals | `crm_kanban_model.js` checks card fields before autosave mutates them and checks selected cards and destinations against the saved board. `crm_kanban_renderer.js` uses `canMoveRecords` for stage-only admission and checks the hit column. `crm_offline_status.scss` lets the pointer reach the column beneath a lifted card. The renderer reports saved column gaps without counting pending cards. |
| Form and quick-create transport | `crm_form.js`, `crm_keyed_orm.js` and `crm_kanban_quick_create.js` bind local acceptance to the native record and save. Online drafts keep native onchange values; offline drafts leave untouched defaults to the server. A waiting caller handles its first response without a duplicate overlay. A mounted form refreshes through an authorized read after settlement, keeping dirty values and recomputing its evaluation context. These source checks do not replace a committed replay. |
| Shared cache provenance | `rpc_cache.js` records `savedAt` when a reply arrives. Older rows fall back to `timestamp`; expiry still starts at request time. CRM supplies per-read refresh and denial rules. Cold Pipeline startup reuses verified disk rows only while the route and access checks still hold. A separate [cache database lock](offline_decision_log.md#L208) keeps participating tabs from reopening `offline` or `rpc` while an upgrade or deletion is pending. |
| Focused regressions | CRM Hoot cases exercise card and destination guards, pending recovery and dependent settlement, saved column gaps, exact cold List and facets, team-key fencing, and held and unusable reads. Web provenance cases check late fulfillment, legacy timestamp fallback and request-based expiry. The native tour and the gate's single-card touch helper check different fixture boundaries. Hoot does not establish trusted touch or committed server effects. |

## Comment and docstring audit

The current source has **224 new or changed blocks** compared with `ee8c13eaa57177845e36b2aee2d8717d013310dd`: 114 comments and 110 docstrings. The parser also found **40 baseline blocks that were removed or changed**.

The parser reported no errors. It flagged one changed docstring and 73 of 245 inherited blocks. The changed Web docstring uses an unsupported `@private` entry and restates the action, view and record keys the method already names. This audit is separate from the staged audit against the release pin.

The table gives 234 live source locators plus four removal sites, including restored baseline blocks. “Pin” marks an original line in the pinned tree. “Site” marks where a removed block used to apply. Ten restored blocks match the baseline source. Four keep the baseline text on changed source lines, so the comparison counts them on both sides. The [ASCII punctuation guideline](../../../skills/odoo-guidelines/guidelines/comments.md) applies to source prose.

| File | Lines | Kind | Disposition | Requirement | Reason |
| --- | --- | --- | --- | --- | --- |
| `addons/crm/controllers/offline.py` | 347 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | Unique index sees fences beyond the request snapshot. |
| `addons/crm/controllers/offline.py` | 408 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | Session lock spans the independent rejection insert. |
| `addons/crm/controllers/offline.py` | 556 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | A committed rejection below the fence can be invisible to the request snapshot. |
| `addons/crm/controllers/offline.py` | 632 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | Native company validation owns the access refusal. |
| `addons/crm/controllers/offline.py` | 674 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | A cached attachment check could otherwise skip authorization of the requested companies. |
| `addons/crm/controllers/offline.py` | 735 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | Save and Next returns a different record from the create. |
| `addons/crm/controllers/offline.py` | 793 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | The request still commits after a false result, so rolled-back activity callbacks must not run. |
| `addons/crm/controllers/offline.py` | 798 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | An ongoing activity returns no message only for a missing lead. |
| `addons/crm/controllers/offline.py` | 801 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | Orphan cleanup and posting require different permissions. |
| `addons/crm/controllers/offline.py` | 1073–1074 | Comment | Kept | REQ-2/3, INV-3/5 | The hook names do not show that ordinary notifications pass through without sending SMS. |
| `addons/crm/controllers/offline.py` | 1210 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | The Lost route supplies validated lead IDs as the wizard default. |
| `addons/crm/controllers/offline.py` | 1216 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | Guard validation has already bounded tag commands. |
| `addons/crm/controllers/offline.py` | 1270 | Comment | Kept | REQ-2/3/4, INV-3/5 | A relational equation can return commands outside the configured operation. |
| `addons/crm/controllers/offline.py` | 1637 | Docstring | Kept | REQ-3/4/5/7, INV-3/4 | The disposition also applies to a settled operation. |
| `addons/crm/controllers/offline.py` | 1643 | Docstring | Kept | REQ-3/4/5/7, INV-3/4 | Replay requires an internal session for the original owner. |
| `addons/crm/controllers/offline.py` | 1649 | Docstring | Kept | REQ-3/4/5/7, INV-3/4 | The refusal requires fresh readiness, not a blind resend. |
| `addons/crm/controllers/offline.py` | 1788 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | The error hook runs after routing and before authentication. |
| `addons/crm/controllers/offline.py` | 1819 | Comment | Kept | REQ-3/4/5/7, INV-3/4 | The wizard recordset can hide leads still present in the cached relation. |
| `addons/crm/models/crm_offline_operation.py` | 115 | Docstring | Kept | REQ-3/6/7, INV-3 | Reported-delay quantiles use nearest rank. |
| `addons/crm/static/src/offline/crm_keyed_orm.js` | 80 | Comment | Kept | REQ-1/2/3/4, INV-1/3/4/5/7 | The web error service unwraps causes before choosing a handler. |
| `addons/crm/static/src/offline/crm_keyed_orm.js` | 193 | Docstring | Kept | REQ-1/2/3/4, INV-1/3/4/5/7 | Some intents have no standalone online request. |
| `addons/crm/static/src/offline/crm_lost_offline_dialog.js` | 27 | Comment | Kept | REQ-2/3/4, INV-1/4/5 | Offline HTML must match the editor's saved containers and spacing. |
| `addons/crm/static/src/offline/crm_offline_boot_check.js` | 779 | Comment | Kept | REQ-1/4/5, INV-4/7 | A newer pagination bookmark can precede shell proof. |
| `addons/crm/static/src/offline/crm_offline_capabilities.js` | 364 | Docstring | Kept | REQ-2/4/5, INV-4/5 | Saved facts must come from the authorized view and company scope. |
| `addons/crm/static/src/offline/crm_offline_gate.js` | 597 | Comment | Kept | REQ-2/4/5, INV-5 | Delegated actions can fire on elements without controls. |
| `addons/crm/static/src/offline/crm_offline_gate.js` | 634 | Comment | Kept | REQ-2/4/5, INV-5 | Shared command priority can override a DOM shortcut. |
| `addons/crm/static/src/offline/crm_offline_gate.js` | 692 | Comment | Kept | REQ-2/4/5, INV-5 | An empty dropdown still captures Tab. |
| `addons/crm/static/src/offline/crm_offline_gate.js` | 740 | Comment | Kept | REQ-2/4/5, INV-5 | Tab must move focus without selecting a refused suggestion. |
| `addons/crm/static/src/offline/crm_offline_operations.js` | 147 | Comment | Kept | REQ-2/3/4, INV-2/3/4/5 | The guard drops forced values without a partner comparison. |
| `addons/crm/static/src/offline/crm_offline_service.js` | 2064 | Comment | Kept | REQ-1/2/3/4/5, INV-4/5/7 | Desktop invalidation waits for ordinary reads instead of starting a refill. |
| `addons/crm/static/src/offline/crm_offline_service.js` | 2330 | Comment | Kept | REQ-1/2/3/4/5, INV-4/5/7 | Intake stays closed unless both persisted readiness and the key survive restoration. |
| `addons/crm/static/src/offline/crm_offline_service.js` | 2352 | Comment | Kept | REQ-1/2/3/4/5, INV-4/5/7 | An uncommitted eligibility record cannot authorize intake. |
| `addons/crm/static/src/offline/crm_offline_service.js` | 2447 | Comment | Kept | REQ-1/2/3/4/5, INV-4/5/7 | A failed key preparation cannot bypass the intake transaction's key check. |
| `addons/crm/static/src/offline/crm_offline_store.js` | 138 | Comment | Kept | REQ-1/4, INV-4/6 | Crypto can finish after IndexedDB would close an idle transaction. |
| `addons/crm/static/src/views/crm_control_panel.js` | 183 | Comment | Kept | REQ-1/2/5, INV-5/7 | A failed native transition can strand the mounted panel. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | 1882 | Comment | Kept | REQ-1/2/3/4, INV-1/4/5, D13/D18 | The native multi-save handler consumes the shared slot synchronously. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | 1833 | Comment | Kept | REQ-1/5, INV-7 | Related-list callbacks retain the reactive parent when a new desktop or disk-cold card skips setup work. |
| `addons/crm/static/src/views/crm_list/crm_list_view.js` | 1023 | Comment | Kept | REQ-1/2/4/5, INV-4/5/7, D18 | The inherited view mounts the fallback with no props. |
| `addons/crm/static/tests/crm_offline_capabilities.test.js` | 826 | Comment | Kept | REQ-2/4/5/7, INV-5 | Database deletion must release a cached open connection. |
| `addons/crm/static/tests/crm_offline_chatter.test.js` | 3879 | Comment | Kept | REQ-1/3/4/7 | A successful reconnect read could send the pending note early. |
| `addons/crm/static/tests/crm_offline_quick_create.test.js` | 1162 | Comment | Kept | REQ-1/2/3/4/7, INV-1/4/5 | A late read can wake a sender after the fixture considers it stalled. |
| `addons/crm/static/tests/crm_offline_search.test.js` | 7066 | Comment | Kept | REQ-1/4/5/7, INV-4/7 | The Hoot history mock cannot set the URL used by the boot check. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 247 | Docstring | Kept | REQ-7 | Equality tokens are local to one run and omit the input. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 2359 | Comment | Kept | REQ-7 | Chrome emits samples off-thread and scopes each profile ID to its process. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 2343 | Comment | Kept | REQ-7 | The navigation timestamp may fall in idle time between tasks. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1839 | Docstring | Kept | REQ-7 | Callers get task attribution, not raw trace data. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1791 | Docstring | Kept | REQ-7 | The workload may begin in a fresh document rather than the attached one. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 315 | Docstring | Kept | REQ-7 | Separates fixture startup failure from failures after Chrome starts. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 319 | Docstring | Kept | REQ-7 | A native gesture failure can leave its initial events delivered. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 451 | Docstring | Kept | REQ-7 | The recorded bodies fill gaps when DevTools cannot return them. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 501 | Docstring | Kept | REQ-7 | Bundle inputs are reported in resolved order for each version. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 513 | Comment | Kept | REQ-7 | Archive extraction can change times without changing bytes. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 884 | Comment | Kept | REQ-7 | Passing a socket does not change the namespace it belongs to. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 956 | Comment | Kept | REQ-7 | A detached-target error can omit the session ID. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1088 | Docstring | Kept | REQ-7 | Storage notifications do not prove transaction commits. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1100 | Docstring | Kept | REQ-7 | The pause is at a native request in an owned tab. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1166 | Docstring | Kept | REQ-7 | Boundary evidence is valid only while the browser is paused. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1250 | Comment | Kept | REQ-7 | Chrome splits one worker script request across two targets. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1355 | Docstring | Kept | REQ-7 | Transport observations are sanitized and do not prove server outcomes. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1724 | Docstring | Kept | REQ-7 | The accessibility tree is private evidence, not a report artifact. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1729 | Docstring | Kept | REQ-7 | Optional PNG output cannot overwrite evidence or escape the run directory. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1871 | Docstring | Kept | REQ-7 | Peak memory sums a simultaneous sample across the owned process tree. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1982 | Docstring | Kept | REQ-7 | Killing Chrome keeps the profile lock for relaunch. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 2006 | Docstring | Kept | REQ-7 | Returns live visibility for fixture markers, not an inventory of stored data. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 2098 | Docstring | Kept | REQ-7 | Observations target the deployed journal transaction, not a probe write. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 2106 | Docstring | Kept | REQ-7 | A refused strict probe write is the proof that quota enforcement took effect. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 2127 | Comment | Kept | REQ-7 | Chromium can temporarily reuse a previous quota grant. |
| `addons/crm/tests/offline_gate/fixtures.py` | 319 | Docstring | Kept | REQ-7 | Classifies missing database evidence rather than a failed product assertion. |
| `addons/crm/tests/offline_gate/fixtures.py` | 323 | Docstring | Kept | REQ-7 | Fixture databases, profiles and evidence remain outside the checkout. |
| `addons/crm/tests/offline_gate/fixtures.py` | 558 | Docstring | Kept | REQ-7 | Wrapper commands must run from the chosen source tree. |
| `addons/crm/tests/offline_gate/fixtures.py` | 659 | Docstring | Kept | REQ-7 | Sequence alignment changes future allocations without modifying fixture rows. |
| `addons/crm/tests/offline_gate/fixtures.py` | 684 | Docstring | Kept | REQ-7 | Clears only the current stage interval, leaving other timing data. |
| `addons/crm/tests/offline_gate/fixtures.py` | 991 | Comment | Kept | REQ-7 | An unassigned card exposes the native Assign control. |
| `addons/crm/tests/offline_gate/fixtures.py` | 1231 | Comment | Kept | REQ-7 | Preseeding avoids depending on asynchronous bus presence. |
| `addons/crm/tests/offline_gate/fixtures.py` | 1235 | Comment | Kept | REQ-7 | Both arms need the same Discuss read state despite focus timing. |
| `addons/crm/tests/offline_gate/observability_check.py` | 69 | Docstring | Kept | REQ-7 | Observability failures must not expose request data. |
| `addons/crm/tests/offline_gate/observability_check.py` | 277 | Docstring | Kept | REQ-7 | Odoo can log a scrape before CRM registers its own filter. |
| `addons/crm/tests/offline_gate/observability_check.py` | 814 | Comment | Kept | REQ-7 | Grafana’s rounding can hide the first scrape unless the range end reaches the next step. |
| `addons/crm/tests/offline_gate/observability_check.py` | 1064 | Comment | Kept | REQ-7 | Chrome must persist the sign-in cookie before it can be interrupted. |
| `addons/crm/tests/offline_gate/observability_check.py` | 1660–1665 | Docstring | Kept | REQ-7 | Independent observer options stay out of evidence; results are per signal. |
| `addons/crm/tests/offline_gate/parity.py` | 878 | Docstring | Kept | REQ-5/7, INV-7 | Incomplete observations cannot yield a pass. |
| `addons/crm/tests/offline_gate/parity.py` | 896 | Docstring | Kept | REQ-5/7, INV-7 | Masks only actual variation between same-type control leaves. |
| `addons/crm/tests/offline_gate/parity.py` | 920 | Docstring | Kept | REQ-5/7, INV-7 | Recorded masks apply only to values of the observed type. |
| `addons/crm/tests/offline_gate/parity.py` | 1032 | Comment | Kept | REQ-5/7, INV-7 | Differences erased by both control masks do not make equivalent matches ambiguous. |
| `addons/crm/tests/offline_gate/parity.py` | 1100 | Docstring | Kept | REQ-5/7, INV-7 | Paired samples use milliseconds and the pin's control resolution. |
| `addons/crm/tests/offline_gate/parity.py` | 1115 | Docstring | Kept | REQ-5/7, INV-7 | All isolated targets start from the same fixture dump. |
| `addons/crm/tests/offline_gate/parity.py` | 1516 | Comment | Kept | REQ-5/7, INV-7 | Editing access does not make fixture opportunities visible under the ownership facet. |
| `addons/crm/tests/offline_gate/parity.py` | 1582 | Comment | Kept | REQ-5/7, INV-7 | The appended card anchors the check without depending on scroll restoration. |
| `addons/crm/tests/offline_gate/parity.py` | 1751 | Comment | Kept | REQ-5/7, INV-7 | A logout redirect proves browser completion without a response body. |
| `addons/crm/tests/offline_gate/parity.py` | 1759 | Comment | Kept | REQ-5/7, INV-7 | The extra idle allowance covers the bus's 500 ms navigation batch. |
| `addons/crm/tests/offline_gate/parity.py` | 1770 | Comment | Kept | REQ-5/7, INV-7 | Browser completion does not fill or mask missing DevTools bodies. |
| `addons/crm/tests/offline_gate/parity.py` | 1911 | Comment | Kept | REQ-5/7, INV-7 | Continuous SQL windows include asynchronous work up to the captured frame. |
| `addons/crm/tests/offline_gate/parity.py` | 2475 | Comment | Kept | REQ-5/7, INV-7 | Each incoming boundary can split an existing range. |
| `addons/crm/tests/offline_gate/parity.py` | 3323 | Docstring | Kept | REQ-5/7, INV-7 | Phone overhead uses a disposable upgraded fixture. |
| `addons/crm/tests/offline_gate/parity.py` | 3491 | Comment | Kept | REQ-5/7, INV-7 | Debouncing can leave a green icon after presence changes. |
| `addons/crm/tests/offline_gate/parity.py` | 3600–3606 | Docstring | Kept | REQ-5/7, INV-7 | All three arms use one dump; desktop and rendering verdicts stay independent. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 49 | Docstring | Kept | REQ-7, INV-3 | Schema progress is witnessed in the loader's transaction. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 60 | Comment | Kept | REQ-7, INV-3 | Only the loader can observe its uncommitted module state. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 127 | Docstring | Kept | REQ-7, INV-3 | Identifies missing, unreadable or inconsistent attachment evidence. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 189–192 | Docstring | Kept | REQ-7, INV-3 | Reads use an independent connection to a known fixture database. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 221 | Docstring | Kept | REQ-7, INV-3 | Committed table presence does not prove registry readiness. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 227 | Docstring | Kept | REQ-7, INV-3 | Ledger results include rejections and use ledger ID order. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 247 | Docstring | Kept | REQ-7, INV-3 | A missing watermark is distinct from a returned fence row. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 255 | Docstring | Kept | REQ-7, INV-3 | Lead allocation boundary is independent of operation receipts. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 263–269 | Docstring | Kept | REQ-7, INV-3 | Business evidence does not use receipts to select rows and can include detached meetings. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 371 | Docstring | Kept | REQ-7, INV-3 | Exact decimals survive private checksum diagnosis. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 388 | Docstring | Kept | REQ-7, INV-3 | The snapshot preserves duplicate rows and covers every public table. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 399 | Docstring | Kept | REQ-7, INV-3 | Counts and hashes cover every stored column without returning values. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 419 | Docstring | Kept | REQ-7, INV-3 | Catalog comparison omits database-local object IDs and table data. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 461 | Docstring | Kept | REQ-7, INV-3 | Orphans are counted even for unvalidated foreign keys. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 509 | Docstring | Kept | REQ-7, INV-3 | The yielded lock identity lasts until context exit. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 521 | Docstring | Kept | REQ-7, INV-3 | The observer identifies the guard waiting directly on the held row. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 579 | Docstring | Kept | REQ-7, INV-3 | Observation identifies the blocked Odoo backend, not merely a locked row. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 604 | Docstring | Kept | REQ-7, INV-3 | A reused process ID does not keep the original backend alive. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 624 | Docstring | Kept | REQ-7, INV-3 | The visible state is CRM's state from an independent transaction. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 629 | Docstring | Kept | REQ-7, INV-3 | The state witness belongs to the observed backend's transaction. |
| `addons/crm/tests/offline_gate/run_gate.py` | 445 | Comment | Kept | REQ-7/8 | Chrome's Unix socket path has a fixed length limit. |
| `addons/crm/tests/offline_gate/run_gate.py` | 988 | Comment | Kept | REQ-7/8 | Module set iteration affects translation fallbacks. |
| `addons/crm/tests/offline_gate/run_gate.py` | 1024 | Comment | Kept | REQ-7, INV-7 | A restored tab can consume the stale menu cache before the probe reads it. |
| `addons/crm/tests/offline_gate/run_gate.py` | 2282 | Comment | Kept | REQ-7/8 | Durable intake can precede the form's permission to navigate. |
| `addons/crm/tests/offline_gate/scenarios.py` | 180 | Docstring | Kept | REQ-7 | The recovery window covers the next ping plus drain time in seconds. |
| `addons/crm/tests/offline_gate/scenarios.py` | 5169 | Comment | Kept | REQ-7 | Inspector stacks make V8 parse bundles again for source positions. |
| `addons/crm/tests/offline_gate/scenarios.py` | 5163 | Comment | Kept | REQ-7 | Copying response bodies adds work to Chrome’s throttled main thread. |
| `addons/crm/tests/offline_gate/scenarios.py` | 201 | Docstring | Kept | REQ-7 | Failure evidence excludes fixture field values. |
| `addons/crm/tests/offline_gate/scenarios.py` | 205 | Docstring | Kept | REQ-7 | Separates an unobservable proof from a failed assertion. |
| `addons/crm/tests/offline_gate/scenarios.py` | 209 | Docstring | Kept | REQ-7 | Separates a missing provider from one that ran without proof. |
| `addons/crm/tests/offline_gate/scenarios.py` | 287 | Docstring | Kept | REQ-7 | Only observed clock and message-header differences between the two pinned controls can be masked. |
| `addons/crm/tests/offline_gate/scenarios.py` | 981 | Comment | Kept | REQ-7 | The native desktop Assign link requires hover. |
| `addons/crm/tests/offline_gate/scenarios.py` | 1476 | Docstring | Kept | REQ-7 | Rollback must cover the entire retirement transaction after a browser kill. |
| `addons/crm/tests/offline_gate/scenarios.py` | 2646–2654 | Docstring | Kept | REQ-7 | Reconnect cases and controls share a seed but use different fixture profiles. |
| `addons/crm/tests/offline_gate/scenarios.py` | 2952 | Docstring | Kept | REQ-7 | The scoped worker and launch checks require an owned real browser. |
| `addons/crm/tests/offline_gate/scenarios.py` | 3754 | Comment | Kept | REQ-7 | A parked pointer can cover the wrong target after a layout change. |
| `addons/crm/tests/offline_gate/scenarios.py` | 3760 | Comment | Kept | REQ-7 | Unavailable counts suppress the aggregate badge. |
| `addons/crm/tests/offline_gate/scenarios.py` | 5914 | Comment | Kept | REQ-7 | The history gap can appear before the thread reports that it is busy. |
| `addons/crm/tests/offline_gate/scenarios.py` | 6952 | Comment | Kept | REQ-7 | The form's reconnect read could replace the snapshot being inspected. |
| `addons/crm/tests/offline_gate/suite_report.py` | 1448–1456 | Docstring | Kept | REQ-7/8 | Native comparisons use fresh databases and a cancellable process group. |
| `addons/crm/tests/offline_gate/suite_report.py` | 3888–3895 | Docstring | Kept | REQ-7/8 | Review records bind to an index digest and rejection returns ancestry evidence. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 72 | Docstring | Kept | REQ-7 | Event correlation does not retain request or response bodies. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 136 | Docstring | Kept | REQ-7 | Framing errors omit wire data. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 219 | Docstring | Kept | REQ-7 | An idle keep-alive differs from a partial header without reading private stream buffers. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 417 | Docstring | Kept | REQ-7 | One browser and loopback target share the caller's event loop. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 494 | Docstring | Kept | REQ-7 | The exact guarded POST receives one fault; unrelated traffic proceeds. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 501 | Docstring | Kept | REQ-7 | Read holds can apply before forwarding or before reply delivery. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 516 | Docstring | Kept | REQ-7 | Disarming affects only an unmatched fault. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 523 | Docstring | Kept | REQ-7 | A new replay hold does not release or cancel existing holds. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 539 | Docstring | Kept | REQ-7 | Guarded attempts and explicitly matched reads bypass the ordinary reply pause. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 563 | Docstring | Kept | REQ-7 | A cut resets existing sockets and also refuses new connections. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 575 | Docstring | Kept | REQ-7 | Both directions share one rate; seeded loss acts on virtual segments. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 587 | Docstring | Kept | REQ-7 | Statistics count attempts, losses and bytes separately per direction. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 597 | Docstring | Kept | REQ-7 | The two actions differ: Chrome must see the first request fail, while later requests must stay pending. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 608 | Docstring | Kept | REQ-7 | An open-ended flap schedule stops on cancellation. |
| `addons/crm/tests/offline_gate/tcp_proxy.py` | 639 | Docstring | Kept | REQ-7 | The first match must come after the specified event index. |
| `addons/crm/tests/offline_gate/upgrade_check.py` | 756–764 | Docstring | Kept | REQ-6/7 | Two pinned controls are the upgrade comparison; evidence stays private. |
| `addons/crm/tests/test_crm_offline_guard.py` | 69 | Comment | Kept | REQ-3/4/7, INV-3/4 | The outer savepoint undoes writes from the separate test cursor. |
| `addons/crm/tests/test_crm_offline_guard.py` | 73 | Comment | Kept | REQ-3/4/7, INV-3/4 | Fixture tracking must finish before the effects baseline is read. |
| `addons/crm/tests/test_crm_offline_guard.py` | 229 | Comment | Kept | REQ-3/4/7, INV-3/4 | The fixture loses the independent insert, and the ORM would store an empty object as `NULL`. |
| `addons/crm/tests/test_crm_offline_guard.py` | 747–748 | Comment | Kept | REQ-3/4/7, INV-3/4 | The test savepoint undoes the independent commit production preserves. |
| `addons/crm/tests/test_crm_offline_guard.py` | 1473–1474 | Comment | Kept | REQ-3/4/7, INV-3/4 | The test savepoint undoes the independent commit production preserves. |
| `addons/crm/tests/test_crm_offline_guard.py` | 1607 | Comment | Kept | REQ-3/4/7, INV-3/4 | Deleting a lead through the ORM would delete the activity needed as an orphan. |
| `addons/crm/tests/test_crm_offline_ledger.py` | 899–900 | Comment | Kept | REQ-3/4/6/7, INV-3 | The test savepoint undoes the independent commit production preserves. |
| `addons/crm/tests/test_crm_offline_ledger.py` | 1165–1166 | Comment | Kept | REQ-3/4/6/7, INV-3 | The test savepoint undoes the independent commit production preserves. |
| `addons/crm/tests/test_crm_offline_routes.py` | 143 | Comment | Kept | REQ-4/5/7 | The outer savepoint undoes writes from the nested test cursor. |
| `addons/crm/tests/test_crm_offline_routes.py` | 662 | Comment | Kept | REQ-4/5/7 | Per-request flushes would emit the outer transaction's registry signal more than once. |
| `addons/crm/tests/test_crm_offline_routes.py` | 1404 | Comment | Kept | REQ-4/5/7 | ORM audit timestamps cannot be set with create or write. |
| `addons/web/static/src/core/network/rpc_cache.js` | 17 | Comment | Kept | REQ-1/4, INV-4/7, D18 | RPC event identity uses the caller's object reference. |
| `addons/web/static/src/core/network/rpc_cache.js` | 67–68 | Comment | Kept | REQ-1/4, INV-4 | The two lines name the Chromium reopen stall that the lock modes alone cannot explain. |
| `addons/web/static/src/core/network/rpc_cache.js` | 306 | Comment | Kept | REQ-1/4, INV-4/7, D18 | Disk references must match the RPC transport's table and key. |
| `addons/web/static/src/core/network/rpc_cache.js` | 407 | Docstring | Kept | REQ-1/4, INV-4/7, D3/D18 | The disk reference types the commit receipt used by readers. |
| `addons/web/static/src/core/network/rpc_cache.js` | 408 | Docstring | Kept | REQ-1/4, INV-4/7, D3/D18 | The error policy types the pre-discard decision and optional notification. |
| `addons/web/static/src/core/network/rpc_cache.js` | 409–410 | Docstring | Kept | REQ-1/4, INV-4/7, D3/D18 | The settings type records cache options and callback shapes. |
| `addons/web/static/src/core/network/rpc_cache.js` | 412 | Comment | Kept | REQ-1/4, INV-4/7, D3/D18 | Provenance time is Unix epoch milliseconds, not request duration. |
| `addons/web/static/src/core/network/rpc_cache.js` | 413 | Docstring | Kept | REQ-1/4, INV-4/7, D3/D18 | The provenance type fixes the three allowed source labels. |
| `addons/web/static/src/core/offline/offline_journal.js` | 204 | Comment | Kept | REQ-3/4, INV-1/2/4/6, D1/D6/D9/D10 | The idle transaction could commit before crypto finishes. |
| `addons/web/static/src/core/offline/offline_journal.js` | 672 | Comment | Kept | REQ-3/4, INV-1/2/4/6, D1/D6/D9/D10 | An unreadable entry must not expose codec errors or unverified metadata. |
| `addons/web/static/src/core/offline/offline_journal.js` | 838–841 | Docstring | Kept | REQ-3/4, INV-1/2/4/6, D1/D6/D9/D10 | Intake succeeds only after a strict commit. |
| `addons/web/static/src/core/offline/offline_journal.js` | 1304–1307 | Docstring | Kept | REQ-3/4, INV-1/2/4/6, D1/D6/D9/D10 | False means no eligible settlement; true means it committed. |
| `addons/web/static/src/core/offline/offline_journal.js` | 2098–2101 | Docstring | Kept | REQ-3/4, INV-1/2/4/6, D1/D6/D9/D10 | Opening can reject, and the version callback receives a closed connection. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 82 | Comment | Kept | REQ-1/3/4, INV-1/4/6, D2/D3/D13 | Replay can change header sizes; a hash character can need six JSON bytes. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 1644–1653 | Docstring | Flagged | REQ-1/4, INV-4, D2 | The return type changed. The inherited prose repeats the key shape, and `@private` is not a parameter, return or raise entry. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 224 | Comment | Kept | REQ-1/3/4, INV-1/4/6, D2/D3/D13 | Opaque keys do not identify the model. The exclusion check decodes only the top-level model selector. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 1856 | Comment | Kept | REQ-1/4, INV-4, D2 | The visited signal does not observe nested mutations. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 1951 | Docstring | Kept | REQ-3/4, INV-1/2/3/4/6, D7/D8/D11 | Readiness requires fresh authentication and the handler's access checks. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 2177–2182 | Docstring | Kept | REQ-3/4, INV-1/2/3/4/6, D7/D8/D11 | Queued means locally committed; only an ineligible refusal allows online fallback. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 2097 | Comment | Kept | REQ-1/3/4, INV-4 | The first scope check cannot wait for a form that needs that check to finish painting. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 2886 | Comment | Kept | REQ-3/4, INV-1/2/3/4/6, D7/D8/D11 | Transparent identity replay would bypass journal settlement. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 2893 | Comment | Kept | REQ-3/4, INV-1/2/3/4/6, D7/D8/D11 | Setup can reject before an RPC response event exists. |
| `addons/web/static/src/core/offline/offline_scope.js` | 132–135 | Docstring | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | The cleanup hook cannot await the ending promise it was passed. |
| `addons/web/static/src/core/offline/offline_scope.js` | 250 | Comment | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | Keeping the client mounted leaves the journal reload control visible. |
| `addons/web/static/src/core/offline/offline_scope.js` | 482 | Comment | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | An unscoped preference must not cross owner epochs. |
| `addons/web/static/src/core/offline/offline_scope.js` | 529 | Comment | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | Local preference storage can fail while the other browser stores work. |
| `addons/web/static/src/core/offline/offline_scope.js` | 679 | Comment | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | The worker binding may disappear before CRM renders. |
| `addons/web/static/src/core/offline/offline_scope.js` | 798 | Docstring | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | A tab-local binding does not prove active ownership. |
| `addons/web/static/src/core/offline/offline_scope.js` | 815 | Docstring | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | The owner lookup excludes retired shell epochs. |
| `addons/web/static/src/core/offline/offline_scope.js` | 853 | Comment | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | Work after the snapshot needs a separate owner proof. |
| `addons/web/static/src/core/offline/offline_scope.js` | 859 | Comment | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | Unreadable authority must fail closed. |
| `addons/web/static/src/core/offline/offline_scope.js` | 937–940 | Docstring | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | Ending preserves queued work; later sign-out confirmation may return no epoch. |
| `addons/web/static/src/core/offline/offline_scope.js` | 1230 | Comment | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | A routing page is neither a connection failure nor authentication proof. |
| `addons/web/static/src/core/offline/offline_scope.js` | 1300–1303 | Docstring | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | An unproved owner yields null; transport failure rejects. |
| `addons/web/static/src/core/offline/offline_scope.js` | 1496 | Comment | Kept | REQ-1/4, INV-4, D2/D3/D4/D16/D19 | Aborting the first upgrade can strand concurrent Chromium opens. |
| `addons/web/static/src/start.js` | 324 | Comment | Kept | REQ-5/7, INV-7 | The meta tag name does not explain the iOS rendering fault. |
| `addons/web/static/tests/core/offline/offline_journal.test.js` | 100 | Comment | Kept | REQ-3/4/7, INV-1/2/4/6 | The fault listener must run after the schema writes. |
| `addons/web/static/tests/core/offline/offline_scope.test.js` | 4572 | Comment | Kept | REQ-1/4/7, INV-4 | The mock must not share user-bus events between tabs. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | 1885 | Comment | Kept | REQ-5, INV-7 | A hidden status must not destroy its open Review dialog. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_view.js` | 510 | Comment | Kept | REQ-5, INV-7 | The stock notification makes a second desktop subscription unnecessary. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 1226 | Comment | Kept | REQ-1/4/5, INV-4/7, D3 | The idle batch cannot overwrite choices from a newer reply. |
| `addons/crm/static/src/offline/crm_keyed_orm.js` | 301–303 | Docstring | Trimmed | REQ-1/2/3/4, INV-1/3/4/5/7 | Distinguishes queued save, delete and archive results without restating live behavior. |
| `addons/crm/static/src/offline/crm_offline_gate.js` | 337 | Docstring | Trimmed | REQ-2/4/5, INV-5 | Disposal releases listeners and restores control annotations. |
| `addons/crm/static/src/offline/crm_offline_service.js` | 3003 | Comment | Trimmed | REQ-1/2/3/4/5, INV-4/5/7 | Names localStorage as the independent failure point. |
| `addons/crm/static/src/offline/crm_offline_store.js` | 384 | Docstring | Trimmed | REQ-1/4, INV-4/6 | Keeps live company ordering and the null result; drops per-load call instructions. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | 592 | Comment | Trimmed | REQ-1/2/3/4/5, INV-1/4/5/7, D14/D17/D18 | Rejection or pause can release a deferred read. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 722 | Docstring | Trimmed | REQ-7 | Keeps the persistent fixture scope and the limit on browser evidence. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1483 | Docstring | Trimmed | REQ-7 | Warns that the returned value is not redacted; drops the method description. |
| `addons/crm/tests/offline_gate/cdp_client.py` | 1994 | Docstring | Trimmed | REQ-7 | Separates stored inventory from what the selected tab can read. |
| `addons/crm/tests/offline_gate/parity.py` | 882 | Docstring | Trimmed | REQ-5/7, INV-7 | Distinguishes a contradicted setup assertion from missing evidence. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 570 | Docstring | Trimmed | REQ-7, INV-3 | Keeps the lock lifetime; drops the caller's optional rollback sampling. |
| `addons/crm/tests/offline_gate/run_gate.py` | 2818 | Docstring | Trimmed | REQ-7/8 | Keeps the nonzero exit contract; drops the CLI command summary. |
| `addons/crm/tests/offline_gate/scenarios.py` | 562 | Comment | Trimmed | REQ-7 | Explains why the phone sheet is not ready for a tap during its animation. |
| `addons/crm/tests/offline_gate/scenarios.py` | 3721 | Comment | Trimmed | REQ-7 | Explains why the offline card menu may need to be reopened. |
| `addons/crm/tests/offline_gate/scenarios.py` | 5437 | Docstring | Trimmed | REQ-7 | Names the primary-run prerequisite instead of listing checks. |
| `addons/crm/tests/offline_gate/scenarios.py` | 6300 | Docstring | Trimmed | REQ-7 | Keeps the per-check verdicts and distinguishes missing prerequisites. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 414 (site) | Docstring | Removed | REQ-7, INV-3 | The method name and one snapshot query already explain the contract. |
| `addons/crm/tests/offline_gate/pg_observer.py` | 498 (site) | Docstring | Removed | REQ-7, INV-3 | The observer contract and method name already identify the committed lookup. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 209 (site) | Comment | Removed | REQ-1/3/4, INV-1/4/6, D2/D3/D13 | The exact pinned delete-and-reinsert explanation replaces this paraphrase. |
| `addons/web/static/src/service_worker.js` | 917 (site) | Comment | Removed | REQ-1/4/5, INV-4/7, D15/D16 | The exact pinned browser fallback note replaces this paraphrase. |
| `addons/crm/static/src/views/crm_search_model.js` | 465 (pin 86) | Comment | Restored from pin | REQ-1/4, INV-4/7, D2 | The context flag still tells the view whether to render the native team switcher. |
| `addons/crm/static/src/views/crm_search_model.js` | 798 (pin 219) | Comment | Restored from pin | REQ-1/4, INV-4/7, D2 | The online branch still restores non-team facets separately. |
| `addons/crm/static/src/views/crm_search_model.js` | 799 (pin 220) | Comment | Restored from pin | REQ-1/4, INV-4/7, D2 | The online branch still suppresses intermediate notifications during facet restoration. |
| `addons/crm/static/src/views/crm_search_model.js` | 802 (pin 223) | Comment | Restored from pin | REQ-1/4, INV-4/7, D2 | The online branch still restores the team after restoring the other facets. |
| `addons/web/static/src/core/network/rpc_cache.js` | 1209 (pin 89) | Comment | Restored from pin | REQ-1/4, INV-4/7, D18 | The ordinary RPC cache constructor still enforces the disk budget. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 212 | Comment | Restored from pin | REQ-1/3/4, INV-1/4/6, D2/D3/D13 | Deleting and reinserting a search still records recency. Pin line 260. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 215 | Comment | Restored from pin | REQ-1/3/4, INV-1/4/6, D2/D3/D13 | A repeated visit still keeps the first saved search instead of a custom-filter version. Pin line 259. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 416 (pin 65) | Comment | Restored from pin | REQ-1/3/4, INV-1/4/6, D2/D3/D13 | The same timeout slot still tracks repeated offline pings. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 586–600 (pin 121–135) | Docstring | Restored from pin | REQ-1/3/4, INV-1/4/6, D2/D3/D13 | The method still sets the status, starts the UI and connection checks, and reads saved visits. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 622 (pin 158) | Comment | Restored from pin | REQ-3, INV-2/4, D11/D12 | Going offline still starts repeat reachability checks. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 652 | Comment | Restored from pin | REQ-3, INV-2/4, D11/D12 | The ping delay still grows by the same randomized backoff formula. Pin line 163. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 721 | Comment | Restored from pin | REQ-1/4, INV-4, D2 | Reversal still makes the newer visit win ties between equal counts. Pin line 211. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 1771–1775 (pin 380–384) | Docstring | Restored from pin | REQ-1/4, INV-4, D2 | The plugin still fills the visited structure from IndexedDB for the relevant owner. |
| `addons/web/static/src/service_worker.js` | 894 (pin 133) | Comment | Restored from pin | REQ-1/4, INV-4/7, D15/D16 | The Accept fallback still covers browsers that omit navigation mode. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | 6–22 (pin) | Docstring | Removed from pin | REQ-2/3/4, INV-1/3/4/5, D13 | Partner augmentation has its own helper; offline and urgent saves do not follow the old reward path. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | 30 (pin), 31 (pin), 35 (pin), 36 (pin) | Comment | Removed from pin | REQ-2/3/4, INV-1/3/4/5, D13 | One shared flag expression replaces the separate email and phone branches. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | 12–17 (pin) | Docstring | Removed from pin | REQ-2/3, INV-1/2/5, D13 | A move can now fail, queue or return another record ID; the effect is online-only. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | 20 (pin) | Comment | Removed from pin | REQ-2/3, INV-7, D13 | The code now looks for one moved lead, so the comment on collecting them no longer applies. |
| `addons/crm/static/src/views/crm_search_model.js` | 24–26 (pin) | Docstring | Removed from pin | REQ-1/2/4, INV-4/5/7, D2 | Native switcher visibility now depends on scope and whether a saved switcher takes its place. |
| `addons/crm/static/src/views/crm_search_model.js` | 38–41 (pin) | Docstring | Removed from pin | REQ-1/4, INV-4/7, D2 | The load can restore a saved pipeline without initializing the legacy switcher. |
| `addons/crm/static/src/views/crm_search_model.js` | 64–67 (pin) | Docstring | Removed from pin | REQ-1/2/4, INV-4/5/7, D2 | Degraded import can substitute the saved search, grouping and sort rather than trust the supplied state. |
| `addons/crm/static/src/views/crm_search_model.js` | 99–104 (pin) | Docstring | Removed from pin | REQ-1/4, INV-4/7, D2 | An exact saved domain can replace the legacy live team-domain calculation. |
| `addons/crm/static/src/views/crm_search_model.js` | 115–124 (pin) | Docstring | Removed from pin | REQ-1/4, INV-4/7, D2 | Restoration now depends on mode and live scope, not only the presence of imported state. |
| `addons/crm/static/src/views/crm_search_model.js` | 129 (pin) | Comment | Removed from pin | REQ-1/4, INV-4/7, D2 | Team data is now read through the scoped or legacy branch rather than one cached ORM call. |
| `addons/crm/static/src/views/crm_search_model.js` | 148–151 (pin) | Docstring | Removed from pin | REQ-1/4, INV-4/7, D2 | The selection helper takes a scoped preference instead of reading localStorage itself. |
| `addons/crm/static/src/views/crm_search_model.js` | 156 (pin) | Comment | Removed from pin | REQ-1/4, INV-4/7, D2 | A missing team match now yields no ID directly; the explicit fallback branch is gone. |
| `addons/crm/static/src/views/crm_search_model.js` | 160–161 (pin) | Comment | Removed from pin | REQ-1/4, INV-4/7, D2 | The same-team early return went away; the scoped initializer controls when to notify. |
| `addons/crm/static/src/views/crm_search_model.js` | 167–168 (pin) | Comment | Removed from pin | REQ-1/4, INV-4/7, D2 | Initialization no longer calls the old update-and-notify helper; it notifies separately after validating scope. |
| `addons/crm/static/src/views/crm_search_model.js` | 192–196 (pin) | Docstring | Removed from pin | REQ-1/4, INV-4/7, D2 | Degraded selection now looks up saved state instead of setting and notifying the online team directly. |
| `addons/crm/static/src/views/crm_search_model.js` | 210–212 (pin) | Comment | Removed from pin | REQ-1/4, INV-4/7, D2 | The old offline-only section became separate saved and online branches. |
| `addons/crm/static/src/views/crm_search_model.js` | 214–217 (pin) | Docstring | Removed from pin | REQ-1/4, INV-4/7, D2 | The degraded branch selects a saved pipeline instead of applying the legacy switcher state. |
| `addons/crm/static/src/views/crm_search_model.js` | 231–235 (pin) | Docstring | Removed from pin | REQ-1/4, INV-4/7, D2 | The degraded view uses a saved pipeline search instead of synthesizing a facet from the current switcher. |
| `addons/web/static/src/core/network/rpc_cache.js` | 21–31 (pin) | Docstring | Removed from pin | REQ-1/4, INV-4/7, D3/D18 | The cache options type now includes provenance, receipt and error callbacks. |
| `addons/web/static/src/core/network/rpc_cache.js` | 184 (pin) | Comment | Removed from pin | REQ-1/4, INV-4/7, D18 | Request cleanup no longer deletes the RAM promise through the old unconditional branch. |
| `addons/web/static/src/core/network/rpc_cache.js` | 188 (pin) | Comment | Removed from pin | REQ-1/4, INV-4/7, D18 | Rejection handling now distinguishes an invalidated or stale preview from one still usable. |
| `addons/web/static/src/core/network/rpc_cache.js` | 218–219 (pin) | Comment | Removed from pin | REQ-1/4, INV-4/7, D18 | The shared disk read can run without a refresh; decryption failure no longer implies replacement under a new key. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 77 (pin) | Docstring | Removed from pin | REQ-1/3/4, INV-1/4/6, D2/D3/D13 | The visited structure can also be filled online for the current tab or owner. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 206 (pin) | Comment | Removed from pin | REQ-1/4, INV-4, D2 | The read map can hold an in-flight scoped read and the session-only path does not read IndexedDB. |
| `addons/web/static/src/core/offline/offline_plugin.js` | 388 (pin) | Comment | Removed from pin | REQ-1/4, INV-4, D2 | Visit publication can stop on stale scope or replaced reads, not just a connection change. |
| `addons/web/static/src/service_worker.js` | 13 (pin) | Comment | Removed from pin | REQ-1/5, INV-7, D15 | Installation no longer makes the same unconditional homepage fetch to backfill the cache. |
| `addons/web/static/src/service_worker.js` | 15 (pin) | Comment | Removed from pin | REQ-1/5, INV-7, D15 | Installation now fetches and validates the offline page before caching it; the original cache-add call is gone. |
| `addons/web/static/src/service_worker.js` | 45 (pin) | Comment | Removed from pin | REQ-1/4, INV-4, D15 | Session information belongs to an owner-bound shell generation, not a single worker variable. |
| `addons/web/static/src/service_worker.js` | 62 (pin) | Comment | Removed from pin | REQ-1/4, INV-4, D15 | Offline navigation checks a verified generation and falls back to the neutral page instead of recursively reading the homepage. |
| `addons/web/static/src/start.js` | 11–13 (pin) | Comment | Removed from pin | REQ-1/4, INV-4, D4/D5/D16 | The tag now goes in when the client starts. A one-line note moved with it. |
| `addons/web/static/src/webclient/menus/menu_service.js` | 10–12 (pin) | Docstring | Removed from pin | REQ-1/4, INV-4, D4 | The declaration already shows the reload argument. The caller now gates scoped publication and caching. |

### Source volume and reuse record

The earlier reviewer record covered 80 source files, excluding the two autocomplete restorations. It counted 368 guards, 616 uses of existing providers, 434 comment blocks and 343 hunks. No guard exceeded ten lines in that run. Those counts belong to that record, not to this tree. See [Delivered hunk trace](#delivered-hunk-trace) and [Comment and docstring audit](#comment-and-docstring-audit) for the current inventories. The pin-based audit still stops at ancestry.

Beyond the 23 guards noted above, the review found validators of 11 to 24 lines, values checked twice in one call and local copies of Web helpers. The repairs split validators by what they check and remove duplicate checks without changing behavior. Source code uses `isObject`, `shallowEqual`, `deepCopy` and `getRPCDiskReference`; tests reuse `deepCopy`, `getRPCDiskReference` and `makeServerError`. The browser list formatter stays because the shared formatter gives different text before the locale loads.

Some checks look repeated but protect different states. The operation fingerprint reads arguments before admission, and intake checks the operation because callers can bypass the router and call the queue directly. The capability table checks readiness that may come from disk. The Lost route checks the reason against the current list. Both the page and worker can call journal settlement, so it checks the IDs. The worker validates asset URLs the shell parser only normalizes. The log hook checks the path type because test doubles replace the request.

The plan calls for another read of a denied batch in smaller parts to find the lead to evict. The board and list load again after access is confirmed. A missing queue key is prepared once, and a multi-database origin names its database in a second step. If logout needs another try, the rep presses “Retry logout”; the code does not retry it.

## Cold-stage benchmark follow-up

**The first saved card still misses the 2,000 ms target.** The [earlier cold-stage measurements](offline_report.md#cold-stage-benchmark-follow-up) were 5,281 ms, 5,295 ms and 5,103 ms for the cut, flapping and weak presets. The proxy was cut for each sample. These were not full S4 or release-gate runs.

The benchmark itself added work to the throttled browser. Copying response bodies cost about 1.9 s. Stack capture made V8 parse the bundles again for source positions, costing about 0.35 s. In a later comparison, the renderer trace added a median 583 ms.

The gate skips response bodies and stack capture for cold timing. It uses a separate browser profile and a copy of the same seed database for the renderer trace. The target and verdict rules did not change. The overhead figures come from separate comparisons; they do not give a corrected time for the earlier samples.

The online reference used a 375×667 touch viewport, 4× CPU slowdown and 10,000 leads. In five healthy-link runs at the exact pin, the median time to the first card was 5,096 ms with a warm HTTP cache (5,008–5,238 ms). From tap to first lead message, it was 1,359 ms (1,267–1,583 ms). From Save to the painted saved state, it was 217 ms (216–248 ms). The branch’s online first card took 2,624 ms. The offline targets stand.

The earlier cold-stage run tested parent `a8e642f2d93` plus the four working-tree blobs below, recorded in `tested-js-git-blobs.txt`. The ranges come from `git diff --unified=0 --diff-algorithm=minimal --no-renames a8e642f2d93` restricted to the listed paths. They describe this follow-up, not the pin-based staged audit.

| Tested source | Git blob | Zero-context hunks | Requirement and AAP integration point |
| --- | --- | --- | --- |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `07279d7109b4d05cc82fd81ae2ad48df0a148ae8` | `-820,3 +820,2`; `-825 +824`; `-827,0 +827` | REQ-1/4, INV-4 · The CRM boot check reads the saved Pipeline and readiness together. It still requires the read key and current boot scope. |
| [CRM offline store](../static/src/offline/crm_offline_store.js) | `4b7797c6685fbf1c4df20c38d145b7162c04d90f` | `-511,0 +512,19`; `-980,8 +999,3`; `-1405 +1419,2`; `-1410,7 +1425`; `-1419,0 +1429,17` | REQ-1/4, INV-4 · The saved-data store shares the existing lookup and readiness match. Boot reads both records in one owner- and company-scoped transaction. |
| [Web service worker](../../web/static/src/service_worker.js) | `10e93da4dd21c6d59cccb216035b0139e733282c` | `-471,3 +471,5`; `-475 +476,0` | REQ-1/4, INV-4, D15 · Offline navigation opens the cache alongside the owner lookup. It then loads the client inventory alongside the predecessor check. The shell still requires the owner and scope checks. |
| [Web startup](../../web/static/src/start.js) | `094082b6c9b6f9f4c26e9918907c2332d0f68be7` | `-180 +180`; `-194 +194`; `-294,0 +295` | REQ-1/4, INV-4 · Startup looks up the offline read key while the document loads. The web client still mounts only after the document is ready. |

| Documentation | Locator | Requirement |
| --- | --- | --- |
| [Decision log](offline_decision_log.md) | S4 first saved card; S4 long-task evidence | REQ-1/7/8 · Records what the benchmark removes, why timing and tracing use separate passes, and what the evidence still cannot show. |
| [Release report follow-up](offline_report.md#cold-stage-benchmark-follow-up) | Cold-stage benchmark follow-up | REQ-7/8 · Records the consolidation run, the timing boundary and the missed target. |
| This PR follow-up and its [prose review](#technical-text-cold-stage-benchmark-follow-up) | Cold-stage source trace and scorecard | REQ-7/8 · Records the tested source, disposition and editorial check. |

## Prose validation

### Closing prose review: scope and scoring

This is an editorial record, not a runtime or staged release audit. The PR inventory covers the full narrative before `## Prose validation`; that heading and everything after it are the validator's record. The project Markdown extractor reads the narrative directly, including prose around table line breaks. The document and dashboard inventory identifies the exact versions reviewed. The shipped-copy, operator and diagnostic locators point to the delivered source. The authored test-title snapshot and the historical scorecards retain their own revisions. The commit-message review uses the assigned history through the closing QA source. Code syntax, attributed quotations, dynamic values and markup that produces no copy do not receive a prose score. Source comments and docstrings have a separate audit above.

A profile applies **to every** located heading, authored paragraph, list item, table cell, dashboard field, copy occurrence, or commit part in its row, except for the specific overrides. A Markdown line range is inclusive; relative paths are from `addons/crm/doc/` unless otherwise indicated. `{...}`, `%s` and named substitutions retain their meaning and are not prose on their own. A technical title does not need narrative development or dialogue to be clear.

| Profile | Class | Principle-by-principle score | Verdict |
| --- | --- | --- | --- |
| T | Technical, Asimov review with V2, V3, V6 and V7 weighted highest; V1 and V5 reduced | V1–V12 pass; A1–A6 and A8–A10 pass. A7 does not apply: no dialogue. | CLEAN |
| S | Short-form: UI labels and messages, short CLI help and diagnostics, test labels, commit subjects and bodies | V2, V3 and V6 pass; other principles do not apply. | CLEAN |

An override changes only the named scores; its excerpt is the worst instance of each marked violation. A soft violation can still be CLEAN. Each NEEDS WORK item has a second score after one revision. A candidate was reviewed as text but not applied. Its second score applies to the candidate, not the sibling document, shipped copy, test or immutable commit. The initial score still describes that source, and its listed violations remain. No candidate establishes a code change, rerun or release approval.

### Technical inventory: documents and dashboard

This inventory describes earlier copies. See the [final document inventory](#final-document-prose-inventory) for the current locations. Git blob IDs identify the earlier copies reviewed: report `7d3013e47c7fec9874a5464fa8838d942619f7d7`, decision log `4540109a6771cdfccf83578c5c92a5a445cf3612`, dashboard `aa6086ba8ea7dfe01cf19b4a9e55641110a65902` and traceability matrix `2ecc9ae21cfc8dd1e9149dadc200032d0b3829ef`. The [read-invalidation review](#final-technical-prose-evidence-verdicts-and-read-invalidation-mapping) covers S12 and B20.

See the [lead-opening review](#technical-text-lead-opening-delivery) for the scoped replay and the decision-log snapshot.

The earlier PR narrative spans lines 1–984, including the blank line before `## Prose validation` at line 985. Those lines alone hash to Git blob `72702d5d11aa1311fab12ef31a66c87f4896e7b6`. The Markdown extractor found 2,315 narrative text locations. Each range below is inclusive.

| Source and complete locator | Text locations | Score for each piece, except listed overrides | Editorial check |
| --- | ---: | --- | --- |
| `offline_pull_request.md:1–96`: opening, scope, audits and boundaries | 77 | T; PR-1 and PR-2 below | Separates the exact pin, assigned base and historical checkpoints. |
| `offline_pull_request.md:97–223`: release results, timing, browser and suite evidence, F11 and logout | 159 | T | Separates current runs from earlier ones. The F11 rows name each observation and artifact. |
| `offline_pull_request.md:224–353`: pinned gaps, reported issues, declined changes and service dispositions | 241 | T | The online Web Push and worker precache rows (326–327) name what was declined and why. Archive locators and finding IDs are references, not prose. |
| `offline_pull_request.md:354–711`: hunk trace, pin comparison, menu proofs and source notes | 518 | T | The table format makes hunks easy to find. Each menu trace names its comparison point. |
| `offline_pull_request.md:712–984`: comment and docstring audit | 1,320 | T | Defines the line conventions before the dispositions. Reproduced comments are evidence, not new copy. |
| `offline_report.md:1–66`: saved work, online-only controls and screen copy | 106 | T; RP-1 below | Explains ages, pending work and refusal before implementation details. |
| `offline_report.md:67–159`: Web changes, menu evidence and database upgrade/access | 105 | T | Separates the two new tables from the unchanged business schema. |
| `offline_report.md:160–351`: verdicts, run setup, preconditions and suite counts | 161 | T | Separates verdicts from conditions and command examples. |
| `offline_report.md:352–548`: checkpoints, primary gate, S1–S4, F1–F11 and focused runs | 490 | T | Links gate verdicts to their runs and labels focused checks separately. |
| `offline_report.md:549–768`: supporting runs, device protocol and fixture records | 240 | T | Keeps supporting measurements separate from gate evidence. |
| `offline_report.md:769–788`: agreement deviations and remaining limits | 17 | T | Separates the choices needing agreement from device and release limits. |
| `offline_traceability.md:1–68`: source mappings and browser targets | 127 | T; TR-1 below; S12 and B20 use the linked read-invalidation review | Gives the reading direction and separates unchanged, unread and not carried over. |
| `offline_traceability.md:69–171`: durable journal, CRM read cache and provider checks | 113 | T; TR-2 below | Uses stable row IDs and separates authorization, display and sends. |
| `offline_traceability.md:172–226`: server tables, metadata, access and verification | 88 | T | Keeps test references separate from pass verdicts. |
| `offline_decision_log.md:1–521`: heading and all 515 decision rows, all five columns | 2,582 | T; DL-1 and the tag decisions below | Reads decision, alternative, rationale, risk and deviation separately. Repeated `None` cells are lookup labels. |
| `offline_dashboard.json:1–216`: `/title`, `/templating/list/0/label`, `/panels/0..7/{title,description}` and `/panels/0/fieldConfig/defaults/mappings/0/options/{0,1}/text` | 20 | T; DB-1 and DB-2 below | “Not ready” and “Ready” label 0 and 1. The empty-sample description does not claim either state. Panel legends are substitution formats, not additional descriptions. |

| Item and exact locator | Initial → revision | Principle and exact excerpt | Revision and why |
| --- | --- | --- | --- |
| PR-1 · `offline_pull_request.md:3`, opening draft | CLEAN → CLEAN (T after applied edit) | V6 Say what you mean, soft: “Some revisions cited here are working commits outside the delivery branch's history.” | “Some results cite checkpoint commits outside the assigned branch's history.” Names what cites the revisions and which branch the comparison concerns. |
| PR-2 · `offline_pull_request.md:93`, opening of the evidence policy, draft | CLEAN → CLEAN (T after applied edit) | A8 Anticipate Reader Questions, soft: “The Prose review below covers the new report text.” | “The prose review below covers the four Markdown documents, dashboard text, shipped copy and prior commit messages.” Lists the actual review scope instead of implying one report. |
| RP-1 · `offline_report.md:61`, review action sentence | CLEAN → CLEAN (T candidate) | V6 Say what you mean, soft: “Only rejected or blocked work can be discarded; Try again submits a new change after later accepted work.” | “Discard only rejected or blocked work. Try again puts a new change behind work already accepted.” Makes the user actions distinct and explains the retry order. |
| RP-2 · `offline_report.md:162`, earlier verification legend draft | NEEDS WORK → CLEAN (T candidate) | A1 Plate Glass Clarity, hard: “**Blocked** means a prerequisite prevented the check, **skipped** means a selected check did not execute, and **not run** means no qualifying run started.” | “A selected check that did not execute is **skipped**. If no qualifying run started, use **not run**. Name any unmet prerequisite in the evidence, not in the verdict.” Keeps the explanation without introducing a sixth verdict. |
| TR-1 · `offline_traceability.md:3`, first sentence (rendered wording) | CLEAN → CLEAN (T candidate) | A1 Plate Glass Clarity, soft: “This matrix maps persistence in the pinned Odoo tree to the combined providers.” | “This matrix maps each pinned Odoo store to the component that now reads or writes it.” Explains what “providers” means before the row prefixes appear. |
| TR-2 · `offline_traceability.md:163`, provider handoff introduction | NEEDS WORK → CLEAN (applied; T, zero violations) | A8 Anticipate Reader Questions, hard: “The providers use three distinct checks:” | “The table shows four handoffs, from shell precaching to pipeline access denial.” Matches the four rows directly below. |
| DL-1 · `offline_decision_log.md:341`, P1 page cost attribution, decision cell | CLEAN → CLEAN (T candidate) | A2 Short Words, Simple Structures, soft: “Count exact lead-reference deletes as idle work only when the current transaction commits a pipeline save and a previous save proves the reference budget for the same owner epoch and pipeline address.” | “Count exact lead-reference deletes as idle work only for a committed pipeline save. Require an earlier save that proves the budget for the same owner epoch and pipeline address.” Splits the two proof obligations without losing either. |
| DB-1 · `/panels/3/description` and `/panels/5/description`, same phrase in each | CLEAN → CLEAN (T candidate for each) | V3 Keep it simple, soft: “A ready guard reports one unlabeled zero when no rows match.” | “If the guard is ready but no rows match, it reports one zero without labels.” States the condition before the type of sample. |
| DB-2 · `offline_dashboard.json:198`, `/panels/7/description`, opening sentence | NEEDS WORK → CLEAN (applied; T, zero violations) | A2 Short Words, Simple Structures, hard: “Nearest-rank percentiles of ledger creation time minus client-reported time for operations first applied on resend in the past 24 hours.” | “For operations first applied on resend in the past 24 hours, subtract the reported client time from the ledger creation time. Show the nearest-rank percentiles of those delays.” Gives the calculation before naming the statistic. |

### Short-form inventory: shipped copy

Paths below are relative to the named directory. The inventory locates 216 extracted occurrences before exclusions, including 124 in the CRM reason catalogue. A line or range covers all variants and attributes there, not just the first on-screen form. The score excludes markup slots, label expressions and attributed stock text.

| Directory | Exact source and occurrence | Per-occurrence score |
| --- | --- | --- |
| `addons/crm/static/src/offline/` | `crm_offline_reasons.js:8–81` reason/status/button literals; `:101,103` ages; `:110–120` action names; `:124–149` control labels; `:155` both label terms; `:161–169` field labels; `:178,195,199–201,217,221,225,247,256–257,264–265` formatting literals; `:182` both tag commands | S except UI-1, UI-2, UI-3, UI-4 and UI-5. The [tag wording review](#pending-tags-and-delivery-evidence-prose-review) covers both commands. |
| Same | `crm_chatter_offline.xml:8,11,14,76–79,86,89,132,156–157`; `crm_kanban_record.xml:59–61` (two attributes at 61), `:75,87,101`; `crm_lost_offline_dialog.xml:21,31,36,43–44,54,57`; `crm_offline_helper.xml:9` | S except UI-6. Includes accessible labels, the Lost title and placeholder, and submit and cancel choices. The two `$0` slots at `crm_kanban_record.xml:23,52` are not prose. |
| Same | `crm_offline_review.xml:24,46,84–87,93,98`; `crm_install_item.js:40` | S. The `crm_offline_review.xml:5` expression reads the already scored Review label. |
| Same | `crm_keyed_orm.js:42`; `crm_offline_gate.js:180` | Attributed stock copy: see UI-7 below. The gate matches the existing “Log out” menu entry; it does not author the label. |
| Same | `crm_offline_markers.xml:218–219`; `crm_offline_status.xml` | No new literal prose. The two `$0` slots, state values and roles are markup; Status displays the scored catalogue terms. |
| `addons/crm/static/src/views/` | `crm_form/crm_form.xml:96`; `crm_kanban/crm_kanban_view.js:64`; `crm_kanban/crm_column_progress.js:72` | S except UI-8. `crm_form.xml:24,82` are `$0` slots. `crm_form.js:2690–2692` retains stock deletion copy from pinned `addons/web/static/src/views/view_hook.js:198–202`; `crm_search_model.js:823` and `crm_column_progress.js:97` retain pinned CRM labels. |
| `addons/web/static/src/` | `core/offline/offline_scope.js:2225,2231` boot page; `start.js:37,43,48` (both choices), `:128` lock and relogin text; `core/offline/offline_plugin.js:450,456,921,932,2362` reload and save/refusal text | S except UI-5 and UI-9. Unchanged generic offline warnings are outside the authored set. |
| `addons/crm/wizard/` | `crm_lead_lost_views.xml:7` | Retains the pinned form title “Lost Lead.” The `js_class` edit does not change the native copy. |
| `addons/crm/controllers/`, `addons/crm/models/`, `addons/crm/security/` | `offline.py:627,691,740,782,802,1613`; `crm_offline_operation.py:41,43–69` and `crm_offline_journal.py:8–16` for model, field and selection labels and constraint copy; `ir.access.csv:36–37` for the two grant names | S except UI-1 and UI-10. Route names, protocol codes, SQL and client record values are not prose. |

| Item and exact locator | Initial → revision | Principle and exact excerpt | Candidate and why |
| --- | --- | --- | --- |
| UI-1 · `crm_offline_reasons.js:32`, `controllers/offline.py:1613` | CLEAN → CLEAN (S for both candidates) | V6 Say what you mean, soft: “Sign in as yourself to send these changes.” | “Sign in with the account that saved these changes.” Tells the rep which account must sign in. |
| UI-2 · `crm_offline_reasons.js:45` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “Sends after your later changes.” | “This change goes to the end of the queue.” Explains the retry's placement without an unclear subject. |
| UI-3 · `crm_offline_reasons.js:60` | CLEAN → CLEAN (S candidate) | V3 Keep it simple, soft: “This needs the connection.” | “This needs a connection.” Uses natural wording without changing the reason. |
| UI-4 · `crm_offline_reasons.js:69` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “This updates other information. Change it when connected.” | “Editing this field also changes other data. Edit it when you're online.” Names the step and why it needs the server. |
| UI-5 · `crm_offline_reasons.js:27`, `core/offline/offline_plugin.js:921` | CLEAN → CLEAN (S for both candidates) | V3 Keep it simple, soft: “The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.” | “The connection dropped before Odoo confirmed this change. Odoo didn't queue it. Check the lead when you're back online.” Separates uncertainty, the absence of a queued retry and the next step. |
| UI-6 · `crm_kanban_record.xml:87` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “Other actions are available after this opportunity is sent.” | “You can use other actions once Odoo sends this opportunity.” Names what the rep can do and when. |
| UI-7 · `crm_keyed_orm.js:42` | Excluded: attributed stock Web copy | Verbatim from `a240a91eb01223f59190f4853f748d675f68eaf2:addons/web/static/src/model/relational_model/record.js:1262`: “Heads up! Your recent changes cannot be saved automatically while you are offline. Please click the %(uploadIcon)s button now to ensure your work is saved before you exit this tab.” | Preserved with its translation placeholder. Rule 3 permits skipping attributed copy. Rule 5 and the AAP's stock-behavior requirement take priority over editing the shared warning; the CRM integration does not require a new warning here. |
| UI-8 · `crm_column_progress.js:72` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “%(filter)s unavailable: %(segment)s” | “%(filter)s: %(segment)s is unavailable” Places the segment with the status meant to describe it. |
| UI-9 · `core/offline/offline_scope.js:2225` | CLEAN → CLEAN (S candidate) | V2 Do not ramble, soft: “The CRM can't open offline on this device yet. Open it once while connected.” | “Open CRM online once before using it offline on this device.” Gives the recovery step first and keeps the device limit. |
| UI-10 · `controllers/offline.py:627` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “The operation cannot be completed: %s” | “Odoo couldn't complete the change: %s” Names the actor and lets the inserted detail explain why. |

### Pending tags and delivery evidence: prose review

T and S use the scorecards above. Each override names its violations; all other applicable principles pass. Candidate rewrites do not change the decision log or Hoot titles.

| Text and locator | Verdict and scorecard | Exact passage, rewrite and reason |
| --- | --- | --- |
| `offline_decision_log.md:310`, Pending Kanban tag labels | CLEAN → CLEAN (T candidate); A1 Plate Glass Clarity, soft | “Keep each affected card's saved tag details through the pending edit fold.” → “Keep each card's saved tag details while applying pending edits in order.” Explains “fold” as the sequence of edits. |
| `offline_decision_log.md:311`, Refused tag edits in Review | CLEAN (T) | The row states what Review shows, why it omits the ID and what detail the rep loses. |
| `crm_offline_reasons.js:182`, “Add a tag” and “Remove a tag” | CLEAN (S for each) | Both start with the action and name its object without exposing an ID. |
| `crm_offline_search.test.js:2017`, “Pending Kanban tags” | CLEAN (S) | Names the card context and the state under test. |
| `crm_offline_search.test.js:2018`, test title | CLEAN → CLEAN (S candidate); V6 Say what you mean, soft | “Restore the saved tag after ordered unlink and link, including on return” → “Show the re-added tag offline, then show it again when Kanban reopens”. Names both times the test checks the tag. |
| `crm_offline_operations.test.js:6677`, group title | CLEAN → CLEAN (S candidate); V3 Keep it simple, soft | “Readiness and replay preflight” → “Readiness checks before replay”. Puts the checks in order without “preflight”. |
| Revised scope, hunk wording, locators, suite results and focused runs in this PR, the report and the traceability matrix | CLEAN → CLEAN (T after applied edit); A6 No Ornamental Language, soft in the hunk summary draft | “Before the CRM Hoot suites absorbed eight standalone files” → “Before the cases from eight standalone files moved into the CRM Hoot suites”. Says what moved and where. The final text distinguishes current results, earlier records and focused passes. |
| Report tag result and device limit; PR S1–S3 and Readiness Hoot rows, locators and inventory | NEEDS WORK → CLEAN (T after applied edits); A8 Anticipate Reader Questions was hard in the earlier tag and S1–S3 results; A9 Efficiency Over Polish was soft in the Hoot label | “Adding it back in a second save showed both tags on the card and form with their original labels and colors.” → “After the second save added the tag back, the card showed both tags with their original labels and colors. The form showed the same labels and colors when reopened from the card while still offline. The form where the rep picked the tag showed the right label but the default color.” This separates the three observed views.<br>“On the current source, S2 send restart passed the stricter check.” “Both client migration cases and all seven S3 cases passed on the current source.” “The pending server update also passed on the current source: all 20 queued changes applied once in order.” → “The focused send and client migration runs passed the stricter restart check and both client migration cases.” “The focused S3 run (`s3.json`) and the run on `faec2fb05bd` each passed all seven cases.” “In the focused server update on `d7d25766741`, all 20 queued changes applied once in order.” These name the runs rather than extending their results to later source.<br>“historical offsets; see the Operations: 6613–6935” → “historical offsets; see Operations: 6613–6935”. The link label reads as a title without the article. |

### Operator and CLI text inventory

Run `suite_report.py`’s `_gate_python_prose` on the current gate scripts. A locator is `line:column:field:variant`. Each range covers all extracted variants of the named field. Across the ten scripts the extractor resolves 1,150 occurrences: 1,111 diagnostics, 23 console messages, 14 help variants, one description and one epilog. Group scores apply to each occurrence. Forwarded exceptions, machine labels, example commands and runtime values are not authored prose.

| Source under `addons/crm/tests/offline_gate/` | Locators and count | Score and editorial check |
| --- | --- | --- |
| `cdp_client.py` | `44,46:console` (2); `262–2214:diagnostic` (48) | S. Distinguishes browser launch, profile ownership, transport and cleanup failures. |
| `fixtures.py` | `29,31:console` (2); `63–1229:diagnostic` (40) | S. Names the failed fixture input, startup step or cleanup step. |
| `observability_check.py` | `1776,1781,1785,1787:console` (4); `101–1764:diagnostic` (151) | S. Direct invocation points to the gate. The diagnostics identify the log, span, scrape or fixture check that failed. |
| `parity.py` | `27,29:console` (2); `960–3613:diagnostic` (34) | S. Separates comparison inputs from control mismatches and branch failures. |
| `pg_observer.py` | `20,22:console` (2); `112–653:diagnostic` (27) | S except OP-1. Distinguishes a missing database or attachment from samples the observer could not read. |
| `run_gate.py` | `39,2827,2829:console` (3); `229–2812:diagnostic` (118) | S, including OP-2 below. Names a prerequisite, the failing stage or where to find evidence. |
| `run_gate.py` | `2707:description` (1); `2720,2723,2724,2735,2737:help` (14) | S except OP-3. Includes all ten defaults substituted at line 2735. The flags name the directory, tool or mode they select. |
| `run_gate.py` | `2709:epilog` (1) | T with V7 and A8 soft, **CLEAN**. Exact excerpts, candidates and reasons are in [the historical epilog scorecard](#final-gate-prose-technical-scorecards) below. Those two passages also occur in this snapshot. |
| `scenarios.py` | `11,13:console` (2); `182–9483:diagnostic` (592) | S. Applies to every primary, secondary and further-check diagnostic: outage and result inputs; browser observations; committed effects; update and restart checks. Scenario IDs point to the gate's case inventory. |
| `suite_report.py` | `344–3883:diagnostic` (70); `38,40:console` (2) | S. Separates native-suite evidence from the index preflight and its extraction or comparison errors. |
| `tcp_proxy.py` | `19,21:console` (2); `144–988:diagnostic` (30) | S. Names malformed inputs or the fixture operation the proxy cannot carry out. |
| `upgrade_check.py` | `18,20:console` (2); `634–773:diagnostic` (3) | S except OP-4. Distinguishes direct invocation, fixture requirements and the browser smoke run. |

| Item and exact locator | Initial → revision | Principle and exact excerpt | Candidate and why |
| --- | --- | --- | --- |
| OP-1 · `pg_observer.py:200:23:diagnostic:0` | CLEAN → CLEAN (S candidate) | V3 Keep it simple, soft: “Use the name and OID of a database created by the fixture run.” | “Use the name and object ID of a database this fixture run created.” Spells out the database term and names the run that owns it. |
| OP-2 · `run_gate.py:2672:14:diagnostic:0`, `_check_ancestor` | CLEAN (S, no revision) | “Live mode needs trusted ancestors. Use a private directory under your home or another path where every group- or world-writable ancestor is sticky.” V2, V3 and V6 pass. | The next sentence defines the restriction and gives the operator a usable path. “Sticky” names the permission bit this live-mode check requires; the preceding ownership check separately names root or the operator. |
| OP-3 · `run_gate.py:2735:34:help:1` | CLEAN → CLEAN (S candidate) | V3 Keep it simple, soft: “Chrome for ordinary CDP checks. Default: {0}.” | “Chrome for standard DevTools checks. Default: {0}.” Names the browser interface and distinguishes it from the installed-app Chrome option. |
| OP-4 · `upgrade_check.py:634:49:diagnostic:0` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “No browser runtime supplied.” | “The browser smoke check did not run: no browser runtime was configured.” Names the consequence and why it happened. |

Three diagnostic locations forward runtime text rather than adding a new message: `observability_check.py:874`, `scenarios.py:360` and `scenarios.py:1998`.

### Source diagnostics beyond the project extractor

The earlier scan covered added or changed text in 60 JavaScript and 21 Python paths through `0e764d051dc`. It includes errors, console lines, test failure messages, synthetic error replies and browser code embedded in Python. The project extractor covers translated terms and CLI/report text; a separate syntax scan and source review cover these other message producers and trace arguments back to literals. Every located human message receives profile S (Short-form; V2, V3 and V6 pass), unless an override below says otherwise. The supplemental scan located 307 standalone JavaScript, 40 injected JavaScript and 65 non-gate Python message arguments before exclusions. Source review also followed indirect messages to their definitions. These are source locations, not unique strings or executed cases. The locators below point to the delivered tree. The scan totals describe the earlier snapshot. Protocol keys, stock quotations, runner control tokens, test operands, and forwarded or interpolated values are not scored as new prose.

#### Runtime diagnostics

| Source | Locators and context | Score |
| --- | --- | --- |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) (delivered) | `41`: “Error while fetching menus” on a non-OK direct GET. `331`: “Saved menus are unavailable” when offline startup cannot load or show saved menus. | The direct fetch error is stock. S for the saved-menus error. The two [earlier proof errors](#earlier-first-start-menu-fetch-trace) do not ship. |
| `addons/web/static/src/service_worker.js` | `32`: “Offline page unavailable” when installation cannot fetch the offline page. | S; names the missing fallback. The message-type error at `1019` is inherited. |
| `addons/crm/static/src/offline/crm_offline_service.js` | `4554`: “Review projection unavailable” when Review cannot get the queue projection. | S. The registration error prefix at `551` is attributed to the pinned `addons/web/static/src/webclient/webclient.js:197`; the appended exception is runtime data. |
| `addons/crm/static/src/views/` | `crm_form/crm_form.js:94`: “CRM form load retired”; `crm_kanban/crm_kanban_model.js:53`: “CRM kanban load retired”. These exceptions signal that a superseded load cannot publish. | S for each terse internal signal. |
| `addons/crm/controllers/offline.py` | `75–76`: “Offline operation rejection is being recorded” and “Offline operation disposition is not visible yet”; the guard raises these as `ConcurrencyError` when rejection is in progress or the outcome cannot be read in the current transaction. `124`: “CRM offline attempt”; structured fields carry its outcome. `627,691,740,782,802,1613`: translated exception text, scored in the shipped-copy inventory above. | S except DX-1 and the shipped-copy overrides. |

The eight `offline_queue:` console occurrences in `addons/web/static/src/core/offline/offline_journal.js:453,1084,1243,1911,1935,1963` and `offline_plugin.js:2679,2681` are event keys and payloads. Journal error codes (`OfflineJournalError` in `offline_journal.js`) are machine selectors; the caller displays text from the already scored reason catalogue. `rpc_cache.js:294` supplies a method key, and the chatter hook at `crm_chatter_offline.js:2235,2244` supplies `history` and `metadata` keys. The insecure-context warning at `start.js:348–352` is stock Web copy.

#### JavaScript test diagnostics

Each listed line covers all prose variants passed to an error, reply, message or console call there. Protocol codes and expected stock response labels alongside these strings are test data. Test names and tour instructions have their own inventory below.

| Source directory | File and exact lines | Score and context |
| --- | --- | --- |
| `addons/crm/static/tests/` | `crm_offline_capabilities.test.js:838,2333,2995,3581,4479,5457,5598,5608` | S; fixture cleanup, failed writes and expected list capture. |
| Same | `crm_offline_chatter.test.js:2159,2905,3068,3351,4355,5003,5006,5045,5137,5543`; `crm_offline_operations.test.js:6268`; `crm_offline_search.test.js:9050`; `crm_offline_lost.test.js:70,73,237,511` | S; names the relevant fetch, field, fixture, or synthetic response. `crm_offline_chatter.test.js:3865` is a route operand; the refusal repeated at `5045` uses the catalogue score. |
| Same | `crm_offline_operations.test.js:1295,1468,1567,1746,1859,1983,2512,2918,2953,3200,3415,3429,3436,3441,3983,4627,4638,4689,4831,5362,5368,5371,5450,5663,5666,5815,5819,5878` | S; distinguishes a failed test precondition from a simulated refusal, transport failure, or successful native effect. References at `2308,2314,3374,3405,3432` are protocol values. |
| Same | `crm_offline_quick_create.test.js:251,301,363,420,435,465,470,549,886,1165,1205,1244,1440,1513,1606,1609,1615,1644,1650,1657,1662,1691,1694,1706,1781,1848,1896,1948`; `crm_offline_operations.test.js:7108` | S; checks eligibility, the held send, replay, saved focus and readback. `366,887` in Quick Create are a refusal code and route, respectively. |
| Same | `crm_offline_search.test.js:357,503,511,526,813,821,1031,1034,1202,1422,1545,1896,2034,2093,2596,2892,2931,3490,3585,3655,4604,4622,4712,4723,4802,5954,6017,6452,6982,6998,7534,7614,7634,7681,8323,8335` | S; distinguishes saved, live, denied and unverified reads. `6850` supplies a route, not a message. |
| Same | `crm_offline_status.test.js:494,708,868,875,883,914,1055,1904,1940,1952,2920,2927,2983,3098,5199,5824,5886,6203` | S; names the Review action, scope check, fixture error or local recovery. `6137,6200` are route operands. |
| `addons/crm/static/tests/tours/` | `crm_offline_mobile_tour.js:58,70,77,101,157,199,206,226,229,257,269,296,319–320,328,430,456,485,492,504,508,529,548,551,560,575,580,631,658,673,705,708,720,736,761,778` | S except DX-2; gives the exact blocked action, viewport, query or checkpoint. The six console lines are prompts or milestones. |
| `addons/web/static/tests/core/network/` | `rpc_cache_provenance.test.js:819,849,1107,1444,1512,1559,1602,1672,1701,1732,1758,1838,1866,1934` | S; separates a failed purge, read, refresh and cleanup; `1424,1797,1863,1901` are test routes. |
| `addons/web/static/tests/core/offline/` | `offline_journal.test.js:235,1764,1839,1861,1954`; `offline_keyed_queue.test.js:149,220,450,758,760,820,858,871,1019,1081,1173,1429,1463,1479,1484,1606,1624,1683,1691,1831,2064,2581,3044,3279,3305,3358,3363` | S; names the fault injected or the send and trace checkpoint. The deliberately malformed text “Both” at `760` is fixture input. `1534,1972` are refusal codes. |
| Same | `offline_scope.test.js:97,947,989,1192,1297,1434,1751,2017,2055,2074,2145,2175,3886,3890,4722,4824`; `offline_store_scoping.test.js:1453,2078–2080,2130` | S; covers session, browser, cache and test cleanup failures. The last three labels in the scoping table also supply the error at `2088`; the first label never reaches that throw. Route operands at `offline_scope.test.js:4356,4517` and `offline_store_scoping.test.js:213,321` are not copy. |
| `addons/web/static/tests/webclient/actions/` | `action_button_rpc.test.js:131,156` | S; distinguishes confirmed and refused button replies. |

The delivered tests also name unreadable partner and phone fields (`crm_offline_chatter.test.js:2907,3070`), a private server detail and an internal lead-read failure (`crm_offline_operations.test.js:1468,6268`), a wrong Kanban card count (`crm_offline_search.test.js:3112`), a failed capture (`crm_offline_status.test.js:6599,6651`) and denied journal access (`offline_store_scoping.test.js:2136`). These messages use profile S; the private detail is fixture input, not new user copy.

#### Python test diagnostics and embedded JavaScript

The class or helper explains what a short failure message can assume. Gate Python output keeps its separate operator inventory above. The extra JavaScript sources in the gate scripts are listed here because the Python extractor does not read their string bodies.

| Source under `addons/crm/tests/` | Exact lines and source context | Per-location score |
| --- | --- | --- |
| `test_crm_offline_guard.py` | `58,144,689,719` (two error messages), `1160,1404`: eligibility, failure injection, an absent enrichment module, and a synthetic native log. `1209–1213` name expected exception classes. | S for the prose; class names are test operands. |
| `test_crm_offline_ledger.py` | `817–818,952,1062,1136,1149`: deliberate constraint, private detail, precommit, persistence and transaction-retry errors; `1062` supplies the exception raised at `1073`. | S; injected details are fixtures, not output endorsed for users. |
| `test_crm_offline_routes.py` | `74,82,175–176,183,186,230,234,239–240,250–251,716,1098,1102,1111,1140,1142,1150,1198,1221–1222,1239,1391`: JSON-RPC, key stability, unchanged access, installation skip, diagnostic filtering and worker response assertions. The marker inputs at `1088,1123,1159,1211,1228` are test operands used to check redaction. | S for the assertion and skip messages. |
| `test_crm_offline_ui.py`: Python observer and test assertions | `417,439,446–447,451,453–455,466,469,471,474,604,609–610,614,747,753–754,761,765–766,774–775,864–866,871`. `_CrmOfflineBrowser` records touch and page target checks; `TestCrmOfflineMobile` and `TestCrmOfflineDesktop` check fixture eligibility, send state and routing. | S. The two log lines at `455,471` report what happened to the installer target. `396` forwards Chromium's exception. |
| Same: injected browser observers and touch helpers | `163,189,208,215,217,221,225,230,411,421,449,499,506,523`. These are the CRM request wait, mobile startup and pipeline/team checks, and real tap, keyboard, drag and swipe waits. `155` relays the helper's message, and `198–202` appends runtime context without new copy. | S; says which wait, menu, or touch step failed. |
| Same: `TestCrmOfflineMobile._check_mobile_write_controls` and `_start_mobile_tour` | `662,664,668,670–671,678,682,687,689,694,697,704,725`. The first helper checks setup, cut, saved lead, guard eligibility, keyboard refusal and preservation of the pipeline; the second requires the install test to start outside CRM. `669` logs the prompt at `33`; `706` is a runner success token. | S except DX-3 and DX-4. The exact 682–704 messages and checks are below. |
| Same: `TestCrmOfflineDesktop.test_healthy_desktop_uses_normal_crm_routes` | `811,816,818,822–823,826,828,833,843,853,857`. Checks startup, desktop menu, selected lead, visible and saved chatter, and the saved edit; `858` is the runner success token. | S; names each expected state. |
| `offline_gate/cdp_client.py` and `offline_gate/suite_report.py`: embedded JavaScript | `cdp_client.py:1489,2108,2628,2630` checks origin and the fixture marker. `suite_report.py:3134,3143` names two unsupported JavaScript prose expressions. | S. Error objects without text and forwarded exceptions in other injected scripts add no prose. |

In `_check_mobile_write_controls`, the strings at `682–704` have the following Short-form scores. The user-facing reason, action labels, and Why button text at `679,681,684` are quoted CRM copy used as assertions; the tour does not author alternatives to them.

| Line | Exact test diagnostic | Score and expected evidence |
| --- | --- | --- |
| 682 | “The pipeline did not offer to explain unavailable actions.” | CLEAN (S with V6 soft; DX-3). The wait looks for the Why button on the saved pipeline. |
| 687 | “The reasons did not match the guard eligibility.” | CLEAN (S). Each displayed reason must match whether the corresponding action was blocked. |
| 689 | “Stage dragging did not match the guard eligibility.” | CLEAN (S). The card may carry the drag marker only when the guard permits it. |
| 694 | “The gate did not refuse the stage drag shortcut.” | CLEAN (S). Space must be prevented on a card whose stage move is blocked. |
| 697 | “Pressing Space did not announce the stage move reason.” | CLEAN (S). After the refusal the live region must contain that reason. |
| 704 | “An unsafe control opened or left the pipeline.” | CLEAN (S with V6 soft; DX-4). Quick Create must stay closed, the card mounted, and CRM offline. |

| Item and exact locator | Initial → revision | Principle and exact excerpt | Candidate and why |
| --- | --- | --- | --- |
| DX-1 · `addons/crm/controllers/offline.py:76` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “Offline operation disposition is not visible yet” | “The current transaction cannot see the offline operation's outcome yet” Explains what cannot see the result without suggesting the operation failed. |
| DX-2 · `addons/crm/static/tests/tours/crm_offline_mobile_tour.js:328` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “The saved card is not in its new stage only.” | “The saved card should appear in the new stage, not the original stage.” Names both columns the test checks. |
| DX-3 · `addons/crm/tests/test_crm_offline_ui.py:682` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “The pipeline did not offer to explain unavailable actions.” | “The saved pipeline did not show the Why button.” Names the control the test waits for. |
| DX-4 · `addons/crm/tests/test_crm_offline_ui.py:704` | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “An unsafe control opened or left the pipeline.” | “Quick Create opened, the saved card disappeared, or CRM left offline mode after an unsafe action.” Names the three checks rather than making the control the actor. |

### Authored test titles and tour instructions

At the closing QA commit, the ranges below locate 693 `test(...)` title sites and six `describe(...)` titles in new Hoot sources. The count is of call sites, not expanded cases. Each site includes all authored branches, loop label lists and template fragments supplying that title. The individual title score is S unless the table names an override. The [publication checkpoint](#technical-text-publication-merge) and [saved RPC reply checkpoint](#prose-validation-saved-rpc-replies) retain their earlier title reviews; this table also covers cases those passages did not review.

| Test path (relative to directory shown) | Title locators by line and call count | Editorial check |
| --- | --- | --- |
| `addons/crm/static/tests/`: `crm_kanban_first_mount.test.js`, `crm_kanban_render_parity.test.js`, `crm_list_render.test.js` | `45` (1), `46` (1), `100–130` (2) | Distinguishes first mount, parity and list renders. |
| Same: `crm_offline_capabilities.test.js` | `108–6001` (86 tests, 3 groups) | Identifies the action or markup and the expected refusal, marker or native fallback. |
| Same: `crm_offline_chatter.test.js` | `198–5190` (69 tests, 1 group) | Distinguishes saved history, fresh replies and pending notes. |
| Same: `crm_offline_form.test.js`, `crm_offline_form_paging.test.js`, `crm_offline_inpage_parity.test.js` | `48–676` (12), `39–158` (3), `63–304` (7) | Names the form, page or native interaction and its expected result. |
| Same: `crm_offline_lost.test.js`, `crm_offline_operations.test.js`, `crm_offline_quick_create.test.js` | `537–1318` (21), `370–5888` (84), `565–1820` (24) | Names the protected action and the outcome, including refusal or no send. |
| Same: `crm_offline_readiness.test.js`, `crm_offline_worker.test.js` | `150–315` (8), `27–145` (4) | Identifies readiness and worker lifecycle conditions. |
| Same: `crm_offline_search.test.js`, `crm_offline_status.test.js` | `551–7314` (75 tests, 1 group), `252–5672` (84 tests, 1 group) | Separates saved and live views, restored state and what the rep sees. See TS-1. |
| `addons/web/static/tests/`: `core/network/rpc_cache_provenance.test.js` | `183–1975` (43) | Distinguishes source, value and delivery after refresh or revocation. |
| Same: `core/offline/offline_journal.test.js`, `core/offline/offline_keyed_queue.test.js` | `43–1965` (37), `368–3343` (33) | Names the boundary under test: intake, queue order, recovery, or settlement. |
| Same: `core/offline/offline_scope.test.js`, `core/offline/offline_store_scoping.test.js` | `254–4682` (72), `142–1883` (21) | Identifies which owner, store or cache the case checks. |
| Same: `webclient/actions/action_button_rpc.test.js` | `102–215` (6) | Distinguishes button hooks from the default transport. |
| `addons/crm/static/tests/tours/crm_offline_mobile_tour.js` | `174–778`: 47 `content` phrases, including the three text arguments of each `missingLeadSteps(...)` call; six console prompts or milestones | S per phrase. Names the tap, key, scroll, outage or on-screen result. Tour registration names are test selectors. |
| `addons/crm/tests/test_crm_offline_ui.py` | `29–52` tour message constants, `455,471` operator logs, and the injected prompt at `669` sourced from line 33 | S. Constants quoting the tour carry the same scores; the unsafe-controls prompt names when to cut the connection. The two `test successful` tokens at `706,858` are runner signals. |

| Item and exact locator | Initial → revision | Principle and exact passage | Candidate and why |
| --- | --- | --- | --- |
| TS-1 · `addons/crm/static/tests/crm_offline_search.test.js:4004` | CLEAN (S, no revision) | “Cold boot restores a committed column expansion before shell proof republication” · V2, V3 and V6 pass. | The test persists the expansion, confirms that readiness still carries the original proof, then boots from the expanded disk state. “Committed” and “shell proof republication” distinguish those two states and state the tested order. Keep the test identity. |

Python class and method identifiers, Hoot tags, fixture labels, selectors and assertion operands are test code. Quoted UI messages stay tied to their source, not counted again as test authorship. The modified `addons/web/static/tests/core/autocomplete.test.js` is identical to the pin, so its restored titles are attributed to pinned Web rather than scored as new copy.

### Short-form inventory: immutable commit messages

The locators below are unique commit prefixes from `git log --reverse --format='%h%n%s%n%b' ee8c13eaa57..0e764d051dc`. The inventory contains **52 subjects and 43 nonempty bodies**, including all 34 messages before `a2cfe2298f5`, and all 51 before the previous PR edit at `0e764d051dc`. “Full body” includes every non-code paragraph and list item; a short subject does not exempt a long body. Each hash receives S for the subject and, if present, for the body, except for the exact overrides below. A bodyless entry has a subject score only.

| Message order | Exact commit locators | Parts per listed commit |
| --- | --- | --- |
| 1–8 | `fea95b2e2e5`, `499c46a39ac`, `5794e178e3e`, `bef6de3ef41`, `f2dcb342bba`, `32a6d33dca8`, `28043f1c7da`, `6ff0bece325` | Subject and full body, S each except CM-1–CM-3 |
| 9, 13 | `136df63fcdd`, `99d81454d86` | Subject only, S |
| 10–12 | `d47738620b2`, `b1435b7a022`, `a86ccc752e8` | Subject and full body, S each except CM-4 |
| 14–22 | `8414525284a`, `61620b1518f`, `16c7d7c0468`, `ca009d3acb7`, `38fd4430079`, `d50529b2933`, `973d663b1be`, `fe69dcfa132`, `cb9ab3c753a` | Subject and full body, S each except CM-5 |
| 23–26, 28–29 | `39cec01f667`, `cdef2d22ed8`, `d0bcd335cd4`, `bb22408e35b`, `c37b085975c`, `48956712002` | Subject and full body, S each except CM-6–CM-8 |
| 27, 30–35 | `ad3144a4c6c`, `ddefa2f81a0`, `94d1b7df864`, `2b5552b5f18`, `dd40392bf01`, `bc122da2b80`, `a2cfe2298f5` | Subject only, S |
| 36–42 | `8ec8fc82737`, `b6a21dcf0ee`, `66ab3d941f4`, `23308584f89`, `d9fe7cc8ddd`, `4f58db3fbfb`, `1960f2a1a63` | Subject and full body, S each except CM-9–CM-11 |
| 43–52 | `92f7bff245e`, `4c42fdad291`, `093862f56de`, `c2592d92fbe`, `c7b14113a5f`, `38d8ec57788`, `38cfed1ab08`, `11afa7e881f`, `94e3dbb2d9d`, `0e764d051dc` | Subject and full body, S each except CM-12–CM-13 |

Quoted body excerpts join Git's soft line wraps with spaces; no words or punctuation change. For each below-CLEAN part, the second verdict scores the whole part with only the quoted passage replaced. The original messages remain in immutable history with their initial scores. Apply these candidates only to future message drafts, not by rewriting these commits.

| Item and exact commit part | Initial → revision | Principle and exact quoted passage | Revalidated candidate and why |
| --- | --- | --- | --- |
| CM-1 · `fea95b2e2e5`, body, first CRM bullet after the inline model name | NEEDS WORK → CLEAN (S candidate) | V3 Keep it simple, hard: “one row per protected offline operation (owner, journal, sequence, fingerprint, request type, model and method, outcome and rejection code, record IDs, resend and duplicate tracking, confirmation date), with a unique operation key, indexes on owner/journal/sequence, confirmation and creation dates, an autovacuum that drops rows confirmed more than 24 hours ago, and a helper returning metric samples (counts per model/method and rejection code, unconfirmed age, nearest-rank reported-delay quantiles).” | “Record one row per protected operation: owner, journal, sequence, fingerprint, request type, model and method, outcome and rejection code, record IDs, resend and duplicate tracking, and confirmation date. Use a unique key and indexes for owner/journal/sequence, confirmation date and creation date. Autovacuum drops rows confirmed more than 24 hours ago. The metrics helper reports counts by model, method and rejection code, unconfirmed age, and nearest-rank quantiles of reported delay.” Gives storage, cleanup and metrics their own sentences. |
| CM-2 · `5794e178e3e`, subject | CLEAN → CLEAN (S candidate) | V2 Do not ramble, soft: “[IMP] crm, web: grant admins read access to the offline ledger and bind worker boot to the active owner” | “[IMP] crm, web: let admins read the offline ledger and limit worker boot to the active owner” Shortens the two actions and clarifies the boot restriction. |
| CM-3 · `6ff0bece325`, subject | NEEDS WORK → CLEAN (S candidate) | V3 Keep it simple, hard; V2 Do not ramble, soft: “[IMP] web: bind offline review discards to the active owner, fence menu refreshes, allow custom button RPC” | “[IMP] web: scope offline discards and menu refreshes to the owner; allow custom button RPC” Plainly separates owner checks from the optional button transport. |
| CM-4 · `a86ccc752e8`, body, second paragraph | NEEDS WORK → CLEAN (S candidate) | V3 Keep it simple, hard: “Add the document-level offline gate (crm_offline_gate.js) that, while the CRM is degraded, classifies every activatable control, link, shortcut and access key, refuses unavailable ones before any effect with a spoken reason and aria-disabled/aria-describedby markers, and keeps recovery controls such as cancel, close, the mobile menu toggle and logout usable.” | “Add a document-level gate (crm_offline_gate.js) for degraded CRM. It checks each control, link, shortcut and access key. It blocks unavailable actions before they take effect and gives a spoken reason using aria-disabled and aria-describedby. Cancel, close, the mobile menu toggle and logout still work.” Separates scope, refusal, accessibility and recovery. |
| CM-5 · `38fd4430079`, body, first sentence | NEEDS WORK → CLEAN (S candidate) | V3 Keep it simple, hard: “Save and replay CRM chatter offline: authorized message windows, thread fields and activities of crm.lead threads are captured after each online fetch, restored while degraded, and notes and activity completion go through the keyed offline operations.” | “Save authorized message pages, thread fields and activities after each online lead fetch. Restore them while degraded. Send notes and completed activities through keyed offline operations.” Separates saved reads from protected writes. |
| CM-6 · `39cec01f667`, body, Shared offline code paragraph | CLEAN → CLEAN (S candidate) | V2 Do not ramble, soft: “Shared offline code: send the owner message when an online page binds so the worker keeps the shell after an idle restart; drop the unused homepage fetch at worker install, which could restore a session after logout; stop a torn-down offline plugin from restarting its polling; do not hold a journal transaction while many2x choices are cached; let root kanban and list reads ignore a lost connection after a saved copy was delivered.” | “Shared offline code: Report the owner when an online page binds so the worker retains the shell after an idle restart. Drop the install-time homepage fetch: it could restore a logged-out session. Stop polling after plugin teardown. Cache many2x choices outside the journal transaction. If a saved copy reached the root kanban or list, ignore the failed refresh.” Keeps the five distinct behaviors in scan order. |
| CM-7 · `d0bcd335cd4`, body, first bullet after suite name | NEEDS WORK → CLEAN (S candidate) | V3 Keep it simple, hard: “the Lost intent from the offline dialog and from the registered wizard through the real form and list action hooks; one guarded submission with the saved reason, the escaped closing note and the evaluated context; refusal keeps both inputs, Cancel sends no write, missing reasons or an unready guard keep Lost unavailable; desktop, unready phone and single-selection list keep the ordinary wizard save and apply, and a degraded list applies nothing.” | “Test Lost from the offline dialog and the registered wizard through the real form and list hooks. Check one guarded request with the saved reason, escaped closing note and evaluated context. Refusal keeps both inputs. Cancel sends nothing. Lost stays unavailable without saved reasons or a ready guard. Desktop, unready phones and single-selection lists retain the normal wizard save and apply. A degraded list applies nothing.” Separates the guarded path, refusal checks and ordinary paths. |
| CM-8 · `bb22408e35b`, subject | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “[IMP] crm, web: finish the offline phone pipeline flow and its tests” | “[IMP] crm, web: fix offline phone Back and editing; test the pipeline flow” Replaces “finish” with two behaviors exercised by the commit. |
| CM-9 · `8ec8fc82737`, body, first paragraph after file prefix | NEEDS WORK → CLEAN (S candidate) | V3 Keep it simple, hard: “replace the run-setup example with a run_odoo helper using the configured Odoo Python, define the P3 module selection and the Python and Hoot test tags from the pinned manifests, require Pylint in the Odoo environment, give the staged index audit its reviewer JSON operand, and locate the native P3.json and suites/results/p3.json files separately from the independent comparison artifact.” | “Show run_odoo with the configured Odoo Python. Derive the P3 modules and Python and Hoot tags from the pinned manifests. Require Pylint in that environment. Pass the review JSON to the staged audit. List the native P3.json and suites/results/p3.json separately from the independent comparison.” Groups the changes by what an operator runs or reads. |
| CM-10 · `66ab3d941f4`, `23308584f89` and `4f58db3fbfb`, subjects | CLEAN → CLEAN (S for each candidate) | V6 Say what you mean, soft in each: “harden offline CRM writes, chatter and owner-scoped stores”; “harden offline CRM reconnect, saved views and keyed sender”; “scope offline menus per user and harden saved CRM navigation” | “verify CRM write replies and scope saved chatter and offline stores”; “check owner and guard before resending; restore saved CRM views on reconnect”; “scope offline menus per user and restore saved CRM routes”. Each replaces “harden” with an action named in its body. |
| CM-11 · `1960f2a1a63`, subject | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “[FIX] crm, web: harden the offline gate harness and lost Kanban refreshes” | “[FIX] crm, web: recover the offline gate after startup errors and retain saved Kanban after a lost refresh” Names the two failure modes instead of using “harden.” |
| CM-12 · `92f7bff245e` and `c7b14113a5f`, subjects | CLEAN → CLEAN (S for each candidate) | V6 Say what you mean, soft in each: “make offline CRM hold up across cuts, restarts and sign-outs”; “harden offline leads and restore connected desktop speed” | “keep saved CRM reads through reconnects and restarts; clear them on sign-out”; “keep saved leads and draw healthy desktop views once per load”. Names the changed behavior and avoids implying desktop speed already meets parity. |
| CM-13 · `11afa7e881f`, subject | CLEAN → CLEAN (S candidate) | V6 Say what you mean, soft: “[FIX] crm, web: make offline leads safer to replay, read and review” | “[FIX] crm, web: recheck saved leads before replay and open authorized leads from Review” Describes the access and replay changes concretely. |

### Historical checkpoint scorecards

The entries from here to the end retain the earlier reviews, at their original scope. They do not add to, replace, or certify the closing inventory or the release index above.

### Pipeline publication and permission recovery

| Text | Verdict | Scorecard |
|---|---|---|
| First desktop render and grouped refusal (decision log and controller trace) | **CLEAN** | V1–V12 and A1–A6, A8–A10 pass. A7 does not apply. The text distinguishes the reply from the panel mount and the denied read from a lost connection. |
| “You don't have permission to view these pipeline results.” (helper) | **CLEAN** | V2: one sentence. V3: plain words. V6: names the permission problem without suggesting the connection is down. |
| “Loading pipeline results...” (live search after refusal) | **CLEAN** | V2 passes: three words. V3 passes: familiar terms. V6 passes: says the live search is still running, not that access was refused or the connection was lost. |

Technical review gives V2, V3, V6 and V7 priority, with V1 and V5 at reduced weight. Short-form review scores V2 (Do not ramble), V3 (Keep it simple) and V6 (Say what you mean). Code, inline code and credited quotations are excluded. This section is the validator record, not part of the prose scored for this review.

### Technical text: CRM Hoot delivery evidence

**Final verdict: CLEAN.** The review covers the amended PR map and test links, the two [Hoot decisions](offline_decision_log.md), the [verification references](offline_traceability.md#verification-references) and the [release report's Hoot evidence](offline_report.md#full-crm-hoot-after-consolidation). It does not rescore the surrounding documents or change the release verdict. The first pass was also **CLEAN**, with two soft violations corrected below. The review uses Asimov for technical text. It weights V2, V3, V6 and V7 most, and V1 and V5 less.

| Principles | Final result for all four excerpts |
| --- | --- |
| V2 Do not ramble; V3 Keep it simple | Pass. The excerpts state the file map, test purpose and results without repeating the earlier run record. |
| V6 Say what you mean; V7 Pity the reader | Pass. Each count names its run, and the revised links point to the cases rather than the old filenames. |
| V1 Find a subject you care about; V5 Sound like yourself | Pass. The text states what changed and what the evidence cannot prove. |
| V4 Have the guts to cut; V8 Start close to the end | Pass. The current map and scoped verdict come first in their respective passages. |
| V9 The Dignity Test; V10 The Indifference Detector; V11 The Indianapolis Test; V12 Humor as Trust Signal | Pass. The excerpts use direct, matter-of-fact language; humor would not help here. |
| A1 Plate Glass Clarity; A2 Short Words, Simple Structures; A3 Logical Sequence | Pass. The historical and current records are separate. The decision, links and results follow that order where both revisions matter. |
| A4 Ideas Carry the Weight; A5 Conversational Informality; A6 No Ornamental Language | Pass. The text names the cases and what they check in plain terms. |
| A7 Functional Dialogue | Not applicable; no dialogue. |
| A8 Anticipate Reader Questions; A9 Efficiency Over Polish; A10 Respect the Reader's Intelligence | Pass. Readers can find the source ranges and run facts without mistaking Hoot for the full P3 comparison. |

| First-pass principle | Exact passage | Applied rewrite and reason |
| --- | --- | --- |
| V3 Keep it simple (soft) | “Kanban first mount and Kanban and List render counts” | “the first Kanban mount and board and list render counts” removes a repeated term and distinguishes setup from render counts. |
| V6 Say what you mean (soft) | “Neither preset used an install or update flag.” | “Odoo did not install or update any modules during the run.” names the process and what it did. |

### Technical text: menu startup and final evidence

**CLEAN.** This historical review covers the report, decision log, traceability matrix and PR text for the earlier menu proof path. It gives V2, V3, V6 and V7 the most weight and V1 and V5 less. The first pass also scored **CLEAN**, with two soft passages to shorten or split.

| Principles | Final score | Basis |
| --- | --- | --- |
| V2–V4, V6; A1–A2, A9 | Pass | The text distinguishes eager comparison from owner proof and first start from warm start. |
| V7–V8; A3, A8, A10 | Pass | Results name the logs, keep the focused runs separate from the release gates and state which limits remain open. Trace rows pair the source and target keys. |
| V1, V5, V9–V12; A4–A6 | Pass | The decisions name the reason and risk without overstating the evidence. |
| A7 | Not applicable | No dialogue. |

The sentences revised to merge this text with the later offline fixes also score **CLEAN**. They tie each recorded count to its revision and do not present it as a result for the merged tree.

| First-pass passage and score | Applied rewrite | Why |
| --- | --- | --- |
| “The scoped path serves worker-marked offline boots and secure pages that `startWebClient` marks as owner-backed and that have a trusted shell identity.” · A2 Short Words, Simple Structures (soft) | “Worker-served offline boots use scoped menus. So do secure pages with a trusted shell identity that `startWebClient` marks as owner-backed.” | Puts the two ways to enter the scoped path in separate sentences. |
| “An owner-backed online shell can fall back to the ordinary flow if journal storage is unsupported or denied and the shell has never established an owner fence.” · V3 Keep it simple (soft) | “If the browser lacks or denies journal storage, an owner-backed online shell can use ordinary menus. A shell that ever established an owner fence cannot use this fallback.” | Separates the storage failure that allows fallback from the fence that rules it out. |

### Technical text: final menu delivery record

**CLEAN.** This historical review covers the report's menu evidence and inventory, the PR's audit notes, and two menu decisions for the proof-header revision. It does not change the release verdicts. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less.

| Principles | Score | Basis |
| --- | --- | --- |
| V2–V4, V6; A1–A2, A9 | Pass | The tables keep the ordinary response, scoped proof and request count separate. The text states what startup, refresh and reload do. |
| V7–V8; A3, A8, A10 | Pass | The record puts current evidence first, names earlier revisions and links each open limit to the evidence or source. |
| V1, V5, V9–V12; A4–A6 | Pass | The text names observed behavior and constraints without offering reassurance the tests do not support. |
| A7 | Not applicable | No dialogue. |

No prose violations remain. No rewrites were required by the review.

### Technical text: eager menu proof and request count

**CLEAN (Technical, Asimov).** This historical review covers the PR, report, decision log and traceability matrix for the earlier eager proof adapter.

| Principles | Score | Basis |
| --- | --- | --- |
| V2–V4, V6; A1–A2, A9 | Pass | The trace gives each hunk one job. The report distinguishes the request, its proof and the cache write. |
| V7–V8; A3, A8, A10 | Pass | The current trace names its checkpoint. The report separates source behavior, test assertions and earlier measurements. |
| V1, V5, V9–V12; A4–A6 | Pass | The decision log names the alternatives, why the transform stays in CRM and what it does not cover. |
| A7 | Not applicable | No dialogue. |

No prose violations remain.

### Technical text: final P1 results and trace

This Asimov review covers the final P1 report and pull request, the two harness decisions, and the revised hunk and persistence references. After the rewrite below, all four documents score **CLEAN** for the changed text.

| Principles | Final verdict | What the review checked |
| --- | --- | --- |
| V2, V3, V6, V7; A1–A3, A8–A10 | Pass | The release verdict comes first. The method defines the timing measures and pass rule. The tables separate counts, observed delays and missing evidence. The decision rows distinguish the conditions for repeating a round and crediting a delete. |
| V1, V4, V5, V8–V12; A4–A6 | Pass | The report names the slowdown and its causes without downplaying it. The trace separates the integrated comparison from the failed pin ancestry check. |
| A7 | Not applicable | No dialogue. |

| First-pass passage and score | Applied rewrite | Why |
| --- | --- | --- |
| “Selected remaining failures, including the largest elapsed and long-task slowdowns.” · V6 Say what you mean and A9 Efficiency Over Polish (soft; first pass **CLEAN**) | “These steps still take longer on desktop.” | States the result without repeating both timing measures from the headings. |

### Technical text: desktop speed repair and evidence

The earlier Asimov review covers the desktop repair documentation before the final P1 results and leaves prior audit records unchanged. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. The final wording passes V1–V12, A1–A6 and A8–A10 for each document. A7 does not apply: none of the passages uses dialogue.

| Document | Verdict | What the review checked |
| --- | --- | --- |
| Release report | **CLEAN** | Keeps the earlier slowdown distinct from the repaired timing run. Names the revision for each suite and separates F10 passes, unverified checks and failed comparisons. |
| Decision log | **CLEAN → CLEAN** | Gives each choice its alternative and cost. Distinguishes publishing a read, drawing a view and saving the copy. |
| Pull request review | **CLEAN** | Gives the exact scope and counts. Separates the integration hunk trace from the pin’s ancestry and scope failures. |
| Traceability matrix | **CLEAN** | Names the providers of the same keys. Separates saving a board from confirming its mount and revoking a read from deleting it. |

The first pass found one soft issue in the Pipeline preview decision (V6, Say what you mean; A1, Plate Glass Clarity): “Withholding only that key keeps other queries intact.” The revised row says, “The purge drops other scoped RPC copies. Later authorized replies refill them.” The rewrite names the wider purge and separates it from the fallback for a denied entry. No violations remain.

### Technical text: final list and release evidence

The Asimov review covers the four documents' changed wording: the saved list and its cache, the test decisions, the results and the source audit.

| Text | First pass | Recheck |
| --- | --- | --- |
| Release report | **NEEDS WORK**: V3 and A2 hard on the S4 timing paragraph. All other applicable principles pass. | **CLEAN**: the timings and their limits are clear. V1–V12, A1–A6 and A8–A10 pass. |
| Decision log, traceability matrix and pull request | **CLEAN**: V1–V12, A1–A6 and A8–A10 pass. | No rewrite needed. |

A7 does not apply: none of the new text uses dialogue.

| Principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| V3 Keep it simple; A2 Short Words, Simple Structures (hard) | “In a real cut with the same viewport, lead count and CPU slowdown, the first card took 3.1 to 3.2 s in fresh tabs in a kept browser process, versus 5.2 to 5.4 s after a cold relaunch (target: under 2 s). Opening a saved lead took 1.8 to 3.3 s, including live lead and chatter replies on the connected profiles (under 1 s); the first waiting label took 649 ms after Save on the weak link (under 200 ms). All three checks still failed.” | “Follow-up timings: failed. With the same viewport, lead count and CPU slowdown, the first card took 3.1 to 3.2 s in fresh tabs under a real cut without restarting Chrome, versus 5.2 to 5.4 s cold (target: under 2 s). The saved lead took 1.8 to 3.3 s, including live replies when connected (target: under 1 s); the weak-link waiting label took 649 ms after Save (target: under 200 ms).” | Leads with the failed result and distinguishes a fresh tab from a cold browser start. |

### Technical text: delivered comment dispositions

**CLEAN → CLEAN.** The Asimov review covers the audit counts, line locators and disposition reasons. The draft had one soft violation; the final text has none. This review does not change the release verdict or rescore earlier entries.

| Principles | Score |
| --- | --- |
| V2, V3, V6, V7 | Pass. Counts distinguish authored blocks from restored pin text. Locators distinguish delivered lines, removal sites and pin lines. |
| V1, V4, V5, V8–V12 | Pass. The summary leads with the delivered result and keeps the exception beside the counts. |
| A1–A6, A8–A10 | Pass on reread. Each reason names a behavior, a contract or the code that no longer needs the old note. |
| A7 | Not applicable: no dialogue. |

| Principle | Exact passage | Rewrite and reason |
| --- | --- | --- |
| A9 Efficiency Over Polish (soft, corrected) | “Names the document-listener lifetime rather than instructing callers to call a disposer.” | “Disposal releases listeners and restores control annotations.” The rewrite drops the critique and gives the cleanup contract directly. |

### Technical text: delivered trace after integration

**CLEAN** on the first pass, with no violations or rewrites. This Asimov review covers the path counts, the trace introduction and its new or changed reasons, one comment disposition, and the Web inventory introduction and P3 row in the report. It does not rescore earlier entries or change a gate verdict.

| Principles | Score |
| --- | --- |
| V2, V3, V6, V7 | Pass. The counts name what the audit lists only as inventory failures. Each new reason says what the hunk does. |
| V1, V4, V5, V8–V12 | Pass. The planned and extra paths stay apart, and the P3 row dates its comparison. |
| A1–A6, A8–A10 | Pass. The menu rows separate the owner check from the scoped store and from publication. |
| A7 | Not applicable: no dialogue. |

### Technical text: audit measurement decisions

**CLEAN** for the Input guard measurement and Tooling annotations decision rows. This Asimov review covers only those rows. No violations or rewrites. Earlier scorecards and gate verdicts stand.

| Principles | Input guard measurement | Tooling annotations |
| --- | --- | --- |
| V2, V3, V6, V7 | Pass. Says which checks count, which do not, and why. | Pass. Names what is exempt and what still gets checked. |
| V1, V4, V5, V8–V12 | Pass. States the limit and what it can miss. | Pass. States the scope and its one open risk. |
| A1–A6, A8–A10 | Pass. Separates caller input from live state before giving the rule. | Pass. Explains why trailing text stays in review. |
| A7 | Not applicable: no dialogue. | Not applicable: no dialogue. |

### Technical text: P1 decision log

Asimov review of the two P1 rows below in `offline_decision_log.md`. A7 (Functional Dialogue) does not apply. These are prose verdicts, not parity results.

| Decision | Verdict | Principle scorecard |
| --- | --- | --- |
| P1 scoped menu writes | **CLEAN** | V1–V12, A1–A6 and A8–A10 pass. No rewrite needed. |
| P1 missing evidence | **NEEDS WORK → CLEAN** | First pass: V6 and A1 hard; V2, V7, A8 and A9 soft; all other applicable principles pass. Final: V1–V12, A1–A6 and A8–A10 pass. |

| Principle | Exact original | Applied rewrite | Why |
| --- | --- | --- | --- |
| V6 Say what you mean; A1 Plate Glass Clarity (hard) | “When the controls disagree on a request count, report counts outside both controls as regressions. Otherwise leave the group unverified.” | “If control request counts differ, flag branch counts below both or above both as regressions. Otherwise leave the group unverified.” | A count between the controls can differ from both without being a regression. |
| V7 Pity the reader; A8 Anticipate Reader Questions (soft) | “Count timing samples only when all three arms complete, and require both measures at the same steps.” | “Count a timing sample only if both controls and the branch finish with elapsed and total long-task time at matching steps.” | Names the runs and both measures so the reader can tell what makes a sample complete. |
| V2 Do not ramble; A9 Efficiency Over Polish (soft) | “A request count that falls outside both controls is a mismatch even without a usable mask. A partial timing sample cannot show parity.” | “Control counts set bounds without a mask. Partial timings cannot show parity.” | Explains what the counts prove without restating the regression rule. |

### Technical text: hunk audit and Hoot lock mock

**CLEAN.** This Asimov review covers the scoped hunk replay, the Hoot disposition, and the punctuation and link edits. No prose violations or rewrites. The Markdown extraction check does not renew earlier scorecards or establish a release verdict.

| Principles | Score |
| --- | --- |
| V2, V3, V6, V7 | Pass. The notes say which hunks map, what the mock drops, and what stays unchanged. |
| V1, V4, V5, V8–V12 | Pass. The edits keep the historical variants distinct and leave the evidence in place. |
| A1–A6, A8–A10 | Pass. The notes separate traceability from approval, and the mock's behavior from the native contract. |
| A7 | Not applicable: no dialogue. |

### Technical text: unverified hunk candidates

**CLEAN** for the revised PR hunk trace and the Hunk trace candidates decision row. This Asimov review covers only those passages. No violations or rewrites. Earlier scorecards and gate verdicts stand.

| Principles | PR hunk trace | Decision row |
| --- | --- | --- |
| V2, V3, V6, V7 | Pass. Separates what the diff shows from what a coordinate match suggests. | Pass. Names the alternatives, the limit of range matching, and the checks that still apply. |
| V1, V4, V5, V8–V12 | Pass. Keeps the trace specific to its revision and does not claim an approval. | Pass. Gives the risk and scope limit without repeating the trace. |
| A1–A6, A8–A10 | Pass. The unrelated export shows why matching coordinates is not proof. | Pass. Explains what reviewers gain and why the result remains unverified. |
| A7 | Not applicable: no dialogue. | Not applicable: no dialogue. |

### Technical text: delivered trace, Web inventory and scope decisions

**CLEAN.** This Asimov review covers the delivered trace and its updated references, the outside-CRM inventory, and the associated scope decisions. The draft was CLEAN with two soft findings. No violations remain. Earlier verdicts still describe their own revisions.

| Draft passage | Principle | Rewrite | Why |
| --- | --- | --- | --- |
| “when their owner-scoped result expires” | V6: Say what you mean (soft) | “when the client invalidates their owner-scoped result” | Names the trigger without implying a timer. |
| “A stale dropdown closes its options without a new request.” | A1: Plate Glass Clarity (soft) | “Invalidation clears the saved options without a new request.” | Says what disappears without implying the dropdown itself closes. |

| Principles | Score |
| --- | --- |
| V2, V3, V6, V7 | Pass. Names the index inputs, defines the coordinates and explains why each extra hook is needed. |
| V1, V4, V5, V8–V12 | Pass. Reports the inventory and ancestry failures directly. Keeps historical runs separate from current evidence. |
| A1–A6, A8–A10 | Pass. Separates inherited lines, candidate matches, deliberate departures and definitive audit results. |
| A7 | Not applicable: no dialogue. |

### Technical text: final release evidence

| Piece | Verdict | V1–V12 | A1–A10 |
| --- | --- | --- | --- |
| Pull request review | **CLEAN** | All pass | All applicable principles pass; A7 does not apply. |
| Release report | **CLEAN** | All pass | All applicable principles pass; A7 does not apply. |

The report draft scored **CLEAN** with one soft issue (V6, Say What You Mean): “No dark-mode check established a result on a true dark surface.” The revision reads, “These runs did not verify true dark mode.” It states what remains unverified without repeating the palette description. No violations remain in the revised passages.

### Technical text: S4 weak-link evidence

| Piece | Verdict | Scorecard |
| --- | --- | --- |
| [S4 weak-link drain decision](offline_decision_log.md) | **CLEAN** | V2 (Do not ramble) and A9 (Efficiency Over Polish): soft on the same passage. V1, V3–V12, A1–A6, A8 and A10 pass. |
| [S4 release evidence](offline_report.md#s2-and-s4-focused-measurements) | **CLEAN** | V1–V12, A1–A6 and A8–A10 pass. |

Asimov technical review: A7 does not apply; neither piece uses dialogue. The report separates the missed deadline from eventual replay and carries forward the earlier cut and flapping results without claiming a rerun.

**Optional rewrite (V2, A9).** “The weak drain must miss the target even if all 200 entries settle once. A late completion still fails the timing check.” → “Even if all 200 entries settle once, the weak drain cannot pass the timing check.” The rewrite keeps the distinction between correctness and speed without stating the timing failure twice.

### Technical text: F10 settled frames

The [capture decision](offline_decision_log.md) and [comparison results](offline_report.md#f10-arabic-and-theme-evidence) score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The text separates the fixed stale-total artifact, the remaining pixel difference, and the unavailable dark palette. No rewrites are needed.

### Technical text: first Kanban render and automation refusal

The decision row and the focused-run report score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The decision explains what releases the view's wait. The report distinguishes the refusal and unchanged business records from a full gate result.

### Technical text: readiness routing

The Readiness routing decision scores **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The row distinguishes the environment used for routing from the one used for model eligibility and states what direct-call tests must supply. No rewrites were needed.

### Technical text: session and observability fixture decisions

The two decision-log rows score **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The rows state when each hold ends, why holding only the first request is insufficient, and which trace check still rejects an extra request.

### Technical text: replay fixture decisions

The six revised decision rows score **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The rows name the replay boundaries and distinguish a valid resend from a premature write. No rewrites were needed.

### Technical text: form action taps

The decision-log row scores **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The row distinguishes an open menu from a settled menu and names the condition that still fails the case.

### Browser startup and boot evidence: prose review

The six decision rows score **CLEAN → CLEAN**. The first pass found one soft V6 (Say what you mean) and A1 (Plate Glass Clarity) issue in the same sentence: “Retaining it lets the worker warm without repeating the read or holding the initial render.” The revision reads: “Keeping the reply lets the worker prepare the offline shell without another board read or a slower first render.” The revision names the reply and the work it enables. On reread, V1–V12, A1–A6 and A8–A10 pass; A7 does not apply.

The new boot diagnostics and test titles score **CLEAN** on V2, V3 and V6. They name the missing input or the event under test. Keep the comment by the `networkSource` assignment in the [Kanban model](../static/src/views/crm_kanban/crm_kanban_model.js). The callback alone does not show that the source notification can arrive after it.

### Technical text: historical reviews

The recorded reviews check whether the text respects people (V9), helps readers find what matters (V10), uses words a colleague would say (V11) and speaks frankly about limits (V12). A7 checks functional dialogue; none of the reviewed pieces contains authored dialogue.

| Piece | Earlier verdict and scorecard | V9–V12 | A7 | Scope |
| --- | --- | --- | --- | --- |
| [Release report](offline_report.md) | **NEEDS WORK → CLEAN**. First pass: V3, V6, V7 and A8 soft; remaining V1–V8/A1–A10 passed. Revised: all 18 scored principles passed. | Pass | Not applicable | The earlier harness validated its review record. The report names the release blockers first and distinguishes the rep's choices from system limits. |
| [Decision log](offline_decision_log.md) | **NEEDS WORK → CLEAN**. The earlier handoff reports three applied rewrites; it does not supply the draft quotes or individual scores. | Pass | Not applicable | The table gives alternatives, reasons, risks and deviations, including what each decision means for reps. |
| CRM history and form recovery decisions | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass. | Pass | Not applicable | Four rows cover scope checks, saved pipeline Back, cold-start prerequisites and mounted form settlement. Each names the alternatives and risks. |
| Earlier guard and form decision-log and traceability edits | **CLEAN**. V1–V8 and A1–A6/A8–A10 passed. | Pass | Not applicable | That review covered pending and rejected entries, contact reads and journal values. It does not score the revised guard decisions below. |
| P1, P2 and F11 gate decisions | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass; no violations. | Pass | Not applicable | Revised gate decision rows only, not full gate results. |
| Overlapping history entry and cache mapping | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass. | Pass | Not applicable | The decision and matrix distinguish request order from saved age and state the limit of cross-page clock ties. |
| Scoped chatter drafts and first-use note text | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass. | Pass | Not applicable | The decisions distinguish editor recovery from accepted work. The matrix maps editor text to the journal and the wire body to the server. |
| [Traceability matrix](offline_traceability.md) | **NEEDS WORK → CLEAN**. First pass: V2/A9 soft, V3/A2 hard. Revised: V1–V12 and A1–A6/A8–A10 passed; A7 did not apply. | Pass | Not applicable | The earlier document check covered 48 families, 67 table rows and 27 links, with schema and access checks. It was not a runtime check. The matrix gives readers a key for following the mappings in either direction. |
| [Dashboard](offline_dashboard.json) | **CLEAN**. V1–V8 and A1–A10 passed for all 20 items; no violations or rewrites. | Pass | Not applicable | Title line 2, datasource line 8, readiness labels 30–31 and panel titles/descriptions 19–20, 56–57, 80–81, 101–102, 125–126, 149–150, 173–174 and 197–198. No annotation copy. The text says what each panel can show and when data is absent. |
| Revised ledger passages in the decision log, release report, traceability matrix and pull request | **CLEAN** for the earlier ledger review. V1–V8 and A1–A6/A8–A10 passed; A7 did not apply. | Pass | Not applicable | **CLEAN** after the ledger wording revision: V1–V12 and A1–A6/A8–A10 pass. The text states the scan cost, what was checked after restoration and which proof is historical. |
| Pull request review | **NEEDS WORK → CLEAN**. First pass: V7/A8 hard on the registration sentence below; V3/A2 soft on the pin sentence. Revised: V1–V12 and A1–A6/A8–A10 passed; A7 did not apply. | Pass | Not applicable | Narrative, evidence tables and dispositions, excluding the validator record. Other scored principles passed in the first review. The review says why the branch is not ready to release. |
| Checkpoint evidence and mounted settlement decision | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass. No violations remain. | Pass | Not applicable | Historical evidence labels, scoped hunk and comment rows, both baseline issue entries, and the mounted-form settlement decision. |
| Feature scope and trace update | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass; no rewrites needed. | Pass | Not applicable | The checkpoint review covered the 86-path scope correction, historical evidence labels, and hunk and comment rows on that revision. |
| Harness evidence and run definitions | **CLEAN** for the earlier CDP, parity, upgrade and scenario review. V2/V3/V6/V7 and applicable A1–A10 passed except one retained V3 soft in scenario diagnostics. | Pass | Not applicable | Only the recorded excerpts and run definitions; no complete scorecard was supplied for other harness output. The excerpts name test conditions or describe what the reader should check. |
| Browser and worker updates to the report, decision log, traceability matrix and PR | **CLEAN** for each changed section. V1–V8 and A1–A6/A8–A10 pass. No retained violations. | V9–V11 pass; V12 did not apply. | Not applicable | Put the observed result before the gate limit. Keep exact keys in the matrix and name open test and device checks in the report. Earlier wording and replacements follow. |
| Menu storage and lifetime edits in the decision log, matrix, report and pull request | **CLEAN** for all four. V1–V8 and A1–A6/A8–A10 pass. A7 does not apply. | V9–V11 pass; V12 does not apply. | Not applicable | Separates the row key from the owner fence and the focused test result from the full P3 comparison. No rewrites needed. |
| Held reads, List refresh and cold pipeline launch decisions | **CLEAN → CLEAN**. First pass: V6/A1 soft (below). Revised: V1–V12 and A1–A6/A8–A10 passed. | Pass | Not applicable | Earlier review of the three decision rows. |
| Touch timing, canceled drag and phone form dispositions | **CLEAN**. V1–V12 and A1–A6/A8–A10 passed; no violations or rewrites. | Pass | Not applicable | Earlier review of the three dispositions, not of the release verdicts. |
| Focused F1/F2 follow-up and revised decision rows | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass; no violations. | Pass | Not applicable | Earlier working-tree prose review. |
| Legacy queue and healthy desktop cache decisions | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass. No rewrites needed. | V9–V11 pass; V12 does not apply. | Not applicable | Changed rows explain why the legacy model must be inspected, why an unavailable list cannot authorize replay, and why cache pairing still rejects extra operations. |
| Legacy queue decision, S03 mapping and PR disposition | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass. No violations or rewrites. | V9–V11 pass; V12 does not apply. | Not applicable | The changed text separates whole-value retrieval from model-only decoding, preserves unclaimed replay, and explains why the earlier F9 probe could not show zero reads. |
| Checkpoint release evidence wording | **CLEAN**. V1–V8 and A1–A6/A8–A10 pass; no violations. | Pass | Not applicable | The revised report and PR name the measured figures and separate them from missing proof. The review did not score unchanged sibling text. |

The quotes and rewrites below are from the earlier reviews. No new violation or rewrite was recorded for V9–V12 or A7.

| Piece and principle | Exact passage | Rewrite and reason |
| --- | --- | --- |
| Report · V3 Keep it simple | “Neither the first scoped-menu wait nor the other named costs were quantified end to end: bundle bytes and parse, marker reads, idle cache writes, background precache and worker update.” | “No final measurements cover the named desktop costs: bundle download and parsing, marker reads, first scoped-menu wait, idle cache writes, precache or worker update.” Names the missing measurements first. |
| Report · V6 Say what you mean | “Chrome 152.0.7977.82 survived a real test restart after `SIGKILL`; the trace store marked one interrupted attempt before replay.” | “After the test killed Chrome 152.0.7977.82 with `SIGKILL`, the same profile reopened. Its trace store marked one attempt interrupted before replay.” Distinguishes the killed process from the saved profile. |
| Report · V7 Pity the reader | “On a physical iPhone, open that scoped install page in Safari and tap Share → Add to Home Screen.” | “On a physical iPhone, open `/scoped_app?app_id=crm&path=scoped_app%2Fcrm` in Safari, then tap Share → Add to Home Screen.” Gives the exact address. |
| Report · A8 Anticipate Reader Questions | “The full gate entry point is `python addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --port-base "$port_base"`; the harness also accepts `--staged-review` instead of `--port-base` for an index audit.” | Index-audit rewrite: “To audit the Git index, set `$review` to the path of an existing reviewer JSON file whose `index` digest matches the exact staged index. Run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --staged-review "$review"`.” Names the required file and uses the configured Odoo interpreter. The earlier full-gate rewrite was: “To rerun the gate, use `python addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --port-base "$port_base"`. Reserve ten loopback ports starting at `$port_base` and use a private directory outside the checkout. For an index audit, use `--staged-review` instead of `--port-base`.” It names the full gate's port and scratch prerequisites. |
| Matrix · V2 Do not ramble; A9 Efficiency Over Polish | The format-1 draft opened with “`offline_journal.js` owns `offline_queue`, IndexedDB version 1 and entry format 1.” and ended with “A version change closes the old connection and stops the sender; incompatible code cannot migrate or drain the newer format.” The supplied review did not include the complete initial passage. | That review split strict intake from the format-change explanation. It told readers when work could go out and what happened during an upgrade. The [current journal section](offline_traceability.md#durable-write-journal) documents format 2. |
| Matrix · V3 Keep it simple; A2 Short Words, Simple Structures | “Confirmed render supplies `actionId`, canonical `/odoo/crm` path, `viewType`, `teamId` (`false` for All Teams), `search`, native `searchState`, `domain`, `groupBy`, `orderBy`, `searchOrderBy`, `orderByCount`, `extent`, `leadIds` and `savedAt`.” | “A confirmed render supplies `actionId`, canonical `/odoo/crm` path, `viewType` and `teamId` (`false` for All Teams). It also supplies `search`, native `searchState`, `domain`, `groupBy`, `orderBy`, `searchOrderBy`, `orderByCount`, `extent`, `leadIds` and `savedAt`.” Separates routing from saved search and paging. |
| PR · V7 Pity the reader; A8 Anticipate Reader Questions | “All five new Python test classes choose `post_install` and remove `at_install`; neither `HttpCase` runs at install.” | “All five new Python test classes choose `post_install` and remove `at_install`. No new HTTP test class runs at install.” Removes the misleading implication that the suite has only two HTTP test classes. |
| PR · V3 Keep it simple; A2 Short Words, Simple Structures | “The documented feature paths do not overlap the paths that differ between the common ancestor and the pin.” | “The pin and the common ancestor agree on every feature path.” Says directly why the hunk coordinates match. |
| Parity · V6 Say what you mean | “First input or navigation through the expected render and page network idle.” | “Time from input or navigation until the view renders and page requests settle.” Names the two observed end conditions. |
| CDP quota docstring · V6 Say what you mean | “Override fixture quota and prove that Chromium rejects a real IndexedDB write.” | “Report whether Chromium rejects an IndexedDB write under the fixture quota.” Distinguishes the probe from its result. |
| Scenario diagnostic · V3 Keep it simple (retained soft) | “The journal acknowledgement lacks a delivered browser response.” | “The browser did not receive a reply for the recorded acknowledgement.” Puts browser and reply first; this revision is a review suggestion, not a source change. |
| List refresh · V6 Say what you mean; A1 Plate Glass Clarity (soft, revised) | “If the refresh fails, the helper stays instead of waiting for a success callback.” | “If the refresh fails, CRM List keeps the helper visible and stops waiting for the success callback.” Names the model as the part that waits. |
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

### Technical text: form and store-settlement documentation merge

| Reviewed changes | Verdict and scorecard | Scope |
| --- | --- | --- |
| Decision log | **CLEAN → CLEAN**. First pass: one soft V7; other scored principles passed. Final: V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. | The merged decisions keep each alternative, rationale, risk and deviation with its decision. |
| Pull request review | **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. | The scope and trace identify both checkpoints, preserve their limits, and state which records need the final index. No gate result was revalidated here. |

The draft decision “A matching online boot joins its epoch; a newer user or database ends the epoch.” had a soft V7 (Pity the reader) finding. The revision reads: “A matching online boot joins its epoch. A later boot for another user or database ends the epoch.” It makes clear that the timing belongs to the boot, not the user. No violations remain in the changed prose.

### Technical text: sender and store conflict resolution

| Piece | Verdict and scorecard | Scope |
| --- | --- | --- |
| Decision log | **CLEAN**. V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. | Separates permission to save a choice from permission to return it later. |
| Pull request review | **CLEAN**. V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. | Names the revision for recorded coordinates and describes the combined code separately. |

No prose violations remain in the revised passages. This check does not update the historical index audit or suite verdicts.

### Technical text: landing-slot document merge

Both documents scored **CLEAN → CLEAN** for the merge wording only. The first pass found one soft V7 (Pity the reader) issue in each document. On recheck, V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. This review does not validate the final index or a release gate.

| Piece | Exact draft | Rewrite and reason |
| --- | --- | --- |
| Decision log · V7 | “Rewrite entries after deleting the create, guess numeric IDs or clear mappings with the empty queue's keys as before.” | “Rewrite entries after deleting the create, guess numeric IDs, or clear mappings when the queue empties as in the form-side record.” Names the record that used the earlier cleanup. |
| Pull request review · V7 | “The landing-side source notes at `f09392d6a10` describe separate changes, not new trace coordinates.” | “The source notes from `f09392d6a10` describe scoped cache and sender changes. They do not update the recorded line numbers.” Names the changes and distinguishes them from the line-number evidence. |

### Technical text: release-evidence merge

The Asimov review from `4e8f01f5dde` covers that merge’s wording, not the earlier audits or product runs. Verdict: **CLEAN** before and after revision for each document. The draft findings below were soft. On reread, all four documents pass V1–V12, A1–A6 and A8–A10 for the merged text. A7 does not apply: the text contains no dialogue.

| Document | First-pass exceptions | Draft wording | Revision and reason |
| --- | --- | --- | --- |
| Release report | V7 · Pity the reader; A8 · Anticipate Reader Questions | “The matrix below lists the checkpoint’s 196 required cells, not 196 executed tests.” | “The checkpoint requires 196 cells; the full run executed none.” Gives the required and executed counts together. |
| Decision log | V6 · Say what you mean; A2 · Short Words, Simple Structures | “The earlier runner had no S4 performance probe; its parameters were not measurements.” | “The earlier runner declared the profiles but did not run the benchmark.” Names what the runner did and did not do. |
| Traceability matrix | V3 · Keep it simple; A2 · Short Words, Simple Structures | “The encrypted `J01` value has `kind`, `request: {url,params}`, `name`, `intake` and, when needed, `expect`, `activityLeadId` or `pendingStageId`.” | “The encrypted `J01` value has `kind`, `request: {url,params}`, `name`, `intake` and optional fields for specific intents.” The following sentences define the optional fields and separate them from what the sender transmits. |
| Pull request review | V2 · Do not ramble; A9 · Efficiency Over Polish | “Summing runs across snapshots would hide failed or missing cells, and combining the S2 components would omit the pending-batch server update.” | “Focused passes do not clear failed or unrun cells on another revision. S2 needs evidence for send, client migration and a server update with a pending batch.” States the scope rule and the three checks directly. |

### Technical text: second integration reconciliation

This review covers only the three reconciled documents. Each is **CLEAN**. V1–V12 and A1–A6/A8–A10 pass on the final wording; A7 does not apply because there is no dialogue. This is not a review of the final index or a gate rerun.

| Piece | First pass | Revision and reason |
| --- | --- | --- |
| Decision log | **CLEAN** | No violation. Superseded choices remain alternatives; the decisions distinguish the guarded transport from the stock drag. |
| Pull request review | **CLEAN**; soft V7 (Pity the reader) and A8 (Anticipate Reader Questions) | “See S2 measurements, not P2.” became “The S2 measurements show recovery, not P2 data equality.” The revision explains why the successful update does not clear the failed comparison. |
| Traceability matrix | **CLEAN**; soft A2 (Short Words, Simple Structures) | “`activityLeadId` links feedback to its lead; `pendingStageId` comes from the form's initial stage and places the pending card.” became “`activityLeadId` links feedback to its lead. `pendingStageId` places the pending card in the form's initial stage.” Each sentence explains one local field. |

### Short-form text: historical reviews

For every row marked all pass, V2 passes for brevity, V3 for ordinary words or necessary technical names, and V6 for naming an action, state or visible outcome. This groups pieces with identical scores without hiding the retained findings.

| Pieces | Verdict | Score or exceptions |
| --- | --- | --- |
| CRM reasons and status, saved-time labels, pending-field labels, review controls/storage notices and Lost reasons | **CLEAN** | V2 passes. V3 and V6 each have one soft finding on fixed terms below; other reviewed terms pass. The reasons lane extracted 59 terms. |
| Chatter and kanban copy | **CLEAN** | All pass: “History:”, “Activities:”, “Waiting to send”, “Not sent”, “New opportunity” and reused refused-card copy. |
| Gate and pending card fixes | **CLEAN** | “Move to stage” passes V2, V3 and V6: it names the action in three words. The checkpoint's decision-log rows passed V1–V12 and A1–A6/A8–A10; A7 did not apply. No rewrites needed. |
| Pending preview copy | **CLEAN** | “Other actions are available after this opportunity is sent.” passes V2 (one sentence), V3 (plain words) and V6 (names what must wait). The status “Waiting to send” describes the title button; “Not saved on this device.” remains the reason for unsaved details. No rewrites needed. |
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
| “Touch drag test timing”, “Canceled stage drag notice” and “Phone full-form create transport” | **CLEAN** | All pass V2/V3/V6; no violations or rewrites. The quoted UI notice is not new copy. |

| Piece and principle | Exact passage | Rewrite and reason |
| --- | --- | --- |
| CRM reasons · V3 Keep it simple (retained soft) | “The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.” | “The connection dropped before Odoo confirmed this change. Odoo won't send it again. Check the lead when you're back online.” Uses ordinary words; kept the specified fixed term. |
| CRM reasons · V6 Say what you mean (retained soft) | “This change could not be matched with the one already recorded.” | “Odoo couldn't match this change to the one it already recorded.” Names the actor without revealing data; kept the specified fixed term. |
| Scope test title · V3 Keep it simple; V6 Say what you mean | “Only a matching worker end message makes a backed end visible to the page” | “Only the controlling worker can report that the current epoch ended” names the sender and outcome. |
| Scope test title · V6 Say what you mean | “Offline startup offers Try again without registered check” | “A failed boot check offers Try again” states that a check ran and refused. |
| Quick-create test titles · V3 Keep it simple; V6 Say what you mean | “A dependent move follows the create save”; “A dependent move follows the create receipt”; “A dependent move follows the create withheld” | “Send the move after a successful create”; “Send the move using the ID in a duplicate receipt”; “Refuse the move when a receipt withholds the ID”. Names each distinct outcome rather than labeling all three as dependent. |
| Observability diagnostics · V3 Keep it simple; V6 Say what you mean | “The disconnected browser did not accept the fixture intent.”; “The interrupted intent did not apply once as a resend.” | “The browser did not queue the change while offline.”; “The server did not apply the interrupted change once on retry.” Names who queues or applies the change and when. |

### Journal format prose update (V04)

This review applies to the sender and journal revision `d615c855733`.

| Piece | Final verdict and scorecard |
| --- | --- |
| Journal paragraphs and rows in the traceability matrix (technical) | **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The first pass flagged V3/A2 (soft) on the upgrade sentence below. |
| Journal decisions and pull request notes (technical) | **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. |
| Reload notice and button (short-form, existing copy) | **CLEAN**. V2, V3 and V6 pass: the notice says what changed and what to do, and the button names the action. |

| Principle | Exact draft | Rewrite and reason |
| --- | --- | --- |
| V3 Keep it simple; A2 Short Words, Simple Structures | “The v1-to-v2 upgrade moves key slots from the physical `keys` store into `scope` and removes `keys` in the same IndexedDB version-change transaction.” | “The v1-to-v2 upgrade moves slots to `scope` and drops the `keys` store in one IndexedDB version-change transaction.” Drops a qualifier and avoids repeating the store name without losing the atomicity guarantee. |

### Technical text: sender and scope documentation merge

This review covers the changed prose in these three documents, not the recorded runs or the staged audit. V1–V12 and A1–A6/A8–A10 pass on the final text; A7 does not apply.

| Piece | Verdict | Scope |
| --- | --- | --- |
| Decision log | **CLEAN** | Separates guard proof from atomic retry, and a sender wake from permission to send. |
| Pull request review | **CLEAN** | Names the revisions for historical evidence and distinguishes source notes from recorded offsets. |
| Traceability matrix | **CLEAN** | Distinguishes owner handoff, boot readiness, and sender holds. The first pass was CLEAN with one soft V2/A2 finding, revised below. |

| Principle | Exact draft | Rewrite and reason |
| --- | --- | --- |
| V2 Do not ramble; A2 Short Words, Simple Structures | “One strict intake transaction appends the replacement, relinks its dependent moves if it was a create, removes the refusal and advances the watermark as allowed.” | “In one strict intake transaction, the journal appends the replacement, relinks a create's dependent moves and removes the refusal. It then advances the watermark as far as the remaining entries allow.” Separates the write from its effect on the watermark without implying a second transaction. |

### Technical text: earlier Pipeline documentation merge

This review covers only the wording changed in this merge. The historical verdicts stand. Final scorecard for each piece: V1–V12 and A1–A6/A8–A10 pass. A7 does not apply.

| Piece | Verdict | Scope |
| --- | --- | --- |
| Decision log | **CLEAN** | Separates a held read from a saved page, and pending placement from the settled server stage. |
| Pull request review | **CLEAN → CLEAN** | Two soft findings in the first pass, revised below. Separates earlier observations from the incoming source and keeps test coverage distinct from outcomes. |
| Traceability matrix | **CLEAN** | Distinguishes request start, saved time and expiry. Names the readiness key and identifies where the replies live. |

| Principle | Exact draft | Rewrite and reason |
| --- | --- | --- |
| V6 Say what you mean | “Refresh freshness when the List mounts.” | “Refresh the age label when the List mounts.” Names what the user sees. |
| A8 Anticipate Reader Questions | “A failed switch carries its connection state into the destination view; unrelated replies do not resolve that view’s read.” | “Track connection loss during a Pipeline view switch so an unrelated successful request cannot hide a held read.” Distinguishes the tracked connection loss from a failed navigation. |

### Technical text: two-document conflict resolution

This review covers the conflict edits, not the rest of either document, a new exact-index audit, or a gate rerun. On reread, V1–V12 and A1–A6/A8–A10 pass for both pieces. A7 does not apply.

| Piece | Verdict | Scope |
| --- | --- | --- |
| Decision log | **CLEAN → CLEAN** | One soft finding on recovery wording. The final text separates saved view selection, exact request data and Back. |
| Pull request review | **CLEAN → CLEAN** | Two soft findings on source descriptions. The final text keeps the old offsets and scores separate from the later source notes. |

| Piece and principle | Exact draft | Rewrite and reason |
| --- | --- | --- |
| Decision log · V7 Pity the reader; A1 Plate Glass Clarity | “Match the breadcrumb by view, team and search; recheck the chosen descriptor before leaving.” | “Before Back leaves recovery, verify the saved view, team and search.” Names the action and the data it checks. |
| Pull request review · V6 Say what you mean | “The dialog title stays available and receives focus before the preview opens.” | “The pending card’s title button stays available and receives focus before the preview opens.” Identifies the button that opens the dialog. |
| Pull request review · A8 Anticipate Reader Questions | “The earlier Form and Integration hunk and comment rows still record that option.” | “The earlier Form and Integration hunk rows still describe that option. The comment table records the earlier type flags.” Tells the reader which record supports each claim. |

### Verifier prose audit

The earlier verifier reviewed the checkpoint’s decisions, persistence notes and user copy. The scores below apply to that revision, not to runtime results or the merged index. The review excluded code, inline identifiers and attributed quotations.

| Technical text | First pass | After revision |
| --- | --- | --- |
| [Changed decision rows](offline_decision_log.md) | **NEEDS WORK**: V3 soft; V6 and A1 hard. | **CLEAN**: all applicable principles pass. |
| [Changed traceability rows and notes](offline_traceability.md#target--source) | **CLEAN**: V6 and A8 soft. | **CLEAN**: all applicable principles pass. |
| New pre-existing defect dispositions | **CLEAN**: all applicable principles pass. | No revisions. Each row names the symptom, source and scope limit. |

For both rows, V1–V12 and A1–A6/A8–A10 pass except as noted. A7 does not apply: neither document uses dialogue. The review gives V2, V3, V6 and V7 the most weight and V1 and V5 less.

| Principle | Exact passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| Decision · V3 Keep it simple | “Treat absence of the browser API as persistence not granted on an eligible secure device.” | “On eligible secure devices, show the storage warning if the browser has no storage API.” | Names the visible result instead of expressing missing support as a double negative. |
| Decision · V6 Say what you mean; A1 Plate Glass Clarity | “A cold launch cannot know that the server rejected a request it never received. A known denial still tells the rep why sending is blocked.” | “A cold start has no live reply yet. An explicit denial tells the rep why sending stopped.” | Separates a missing reply from a known denial without implying that the server refused an unseen request. |
| Matrix · A8 Anticipate Reader Questions | “The `B06` proof checks the action, view and exact `C01` data keys before publishing and on cold boot.” | “CRM checks the `B06` action, view and `C01` page entries on disk before publishing readiness and before mounting offline.” | Names what runs the checks, where the entries are and what each check precedes. |
| Matrix · V6 Say what you mean | “Any `CLEAR-CACHES` retires provenance.” | “Any `CLEAR-CACHES` retires the current load tokens, so late replies cannot update the saved-data age.” | Explains what the clear invalidates and what a late reply can no longer change. |

| Short-form user copy | Verdict | V2 Do not ramble | V3 Keep it simple | V6 Say what you mean |
| --- | --- | --- | --- | --- |
| [Recheck and refresh notices](../static/src/offline/crm_offline_reasons.js) | **CLEAN** | Pass: no setup before the result. | Pass: ordinary words, no policy terms. | Pass: the recheck notice tells the rep how to try again; the refresh notice says not all data could be refreshed. |
| [Review loading and page controls](../static/src/offline/crm_offline_review.xml) | **CLEAN** | Pass: each label does one job. | Pass: familiar loading and navigation terms. | Pass: identifies the list being loaded or paged. |
| Review focus and recovery: `Changes to review`, `Loading changes...`, `Could not load changes. Close Review and open it again.`, `No changes on this page.` | **CLEAN** | Pass: gives the state or next step without preamble. | Pass: uses familiar words. | Pass: distinguishes a failed read from an empty page and gives a way to recover. |
| [Kanban Assign control](../static/src/views/crm_kanban/crm_kanban_view.js) and [worker sign-in notice](../../web/static/src/service_worker.js) | **CLEAN** | Pass: state the action first. | Pass: reuse familiar terms. | Pass: name the command or the action needed to resume sending. |
| Reused waiting and queue status, pending-create refusal, configuration refusal and storage notice | **CLEAN** | Pass: concise status or instruction. | Pass: no implementation detail. | Pass: say what is waiting, what is unavailable or what the browser may remove. |

#### Guard decision follow-up

**Technical · NEEDS WORK → CLEAN.** The four revised decision rows had two hard and two soft findings. The new Waiting native text row was **CLEAN** on its first pass. This Asimov and Vonnegut review covers only these five rows in `offline_decision_log.md`.

| Principles | First pass | Recheck |
| --- | --- | --- |
| V2, V3, V7; A2–A3, A8–A10 | Pass | Pass: short sentences separate the guarded target from the related record, and the first reply from replay. |
| V6; A1 | V6: one hard, two soft. A1: one hard. See the exact passages below. | Pass: the rows name what rolls back, what the ledger stores, and when the rep sees native text. |
| V1, V4, V5, V8–V12; A4–A6 | Pass | Pass: the rows lead with the choice and state its cost without ornament. |
| A7 | Not applicable | No dialogue. |

| Principle | Exact earlier passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| Related record errors · A1 Plate Glass Clarity (hard) | “Store the business reason with its exception code when a readable target was not the cause.” | “For a target-family error classified as `business`, store an empty JSON object (`{}`) in `res_ids`.” | Names the stored marker without implying that the exception code changes. |
| Concurrent fields and activities · V6 Say what you mean (hard) | “Preserve native `False` for completed activities; roll back orphan cleanup and report the activity as unavailable.” | “Keep native `False` for activities already marked done. Roll back cleanup if the lead is gone.” | Separates an already-completed activity from a related failure on a readable activity. |
| Refusals, retry and discard · V6 Say what you mean (soft) | “Protected form and kanban callers get a local failure with the fixed reason, so the UI cannot show server diagnostics.” | “The sender keeps the live business error separate from the fixed reason used in Review.” | Distinguishes the waiting caller's explanation from the reason kept for later. |
| Queued note callbacks and first refusals · V6 Say what you mean (soft) | “A protected refusal shows a fixed reason rather than the server's detailed explanation.” | “Deferred notes and activity completions show only the fixed reason.” | Limits the claim to deferred work instead of implying that CRM hides every first refusal. |

The path eligibility, defaults, readiness, fixture, deduplication, fence, and diagnostic decisions also score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass: the rows distinguish stock overrides from unsafe automation, the retained result from new admission, and guarded log filtering from ordinary logging. A7 does not apply. No rewrites were required for those final rows.

### Technical text: Review decisions

**CLEAN → CLEAN.** This Asimov review covers only “Review focus and isolation” and “Review page recovery” in `offline_decision_log.md`. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less.

| Principles | First pass | Final |
| --- | --- | --- |
| V2, V3 | Pass | Pass: short sentences with terms suited to the decisions. |
| V6 | Soft: focus and page-recovery wording below. | Pass: names what the panel focuses and who decides to go back. |
| V7 | Soft: focus wording below. | Pass: names where focus returns on close. |
| V1, V4, V5, V8 | Pass | Pass: leads with the choices and states their costs without filler. |
| V9–V11 | Pass | Pass: describes what the rep can do and keeps the limits visible. |
| A1–A6, A8–A10 | Pass | Pass: separates each choice, its alternatives and its tradeoffs without ornament or digression. |
| V12, A7 | Not applicable | Not applicable: neither humor nor dialogue is called for in these decision rows. |

| Principle | Exact passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| V6 Say what you mean; V7 Pity the reader | “Make only the active phone Review modal, and keep the stock focus trap and return. Place focus at the page heading while a focused action is disabled or a page changes. Restore an action only if the rep has not moved focus and the button is still available.” | “Make only the active phone Review modal. Keep Odoo's focus trap and return focus to the launcher on close. Focus the page heading when the focused button is disabled or the page changes. Refocus the button only if it's still available and the rep hasn't moved focus.” | Names where focus goes on close and makes clear that Review restores focus, not the action. |
| V6 Say what you mean | “Queue changes on a later page do not make it useful to scan the earlier pages automatically.” | “When a later page empties, let the rep choose whether to go back.” | States who decides whether to go back instead of arguing against an automatic scan. |

### Technical text: service and store documentation merge

This review covers only the prose authored for the merge. It does not renew the earlier audits or their results. All three pieces are **CLEAN**: V1–V12, A1–A6 and A8–A10 pass. A7 does not apply because there is no dialogue. No violations remain.

| Piece | What the review checked |
| --- | --- |
| Decision log | Keeps the agreement numbers and gives reasons and limits for the new choices. |
| Pull request review | Names the checkpoint source separately from observed browser results and unchanged release verdicts. |
| Traceability matrix | Distinguishes landed fields, checkpoint fields, and the contracts that still need the combined providers. |

### Technical text: second-push document integration

The review covers only the new or reconciled prose. It does not rerun or rescore the evidence above. Each piece was CLEAN on the first pass with one soft finding. On reread, V1–V12 and A1–A6/A8–A10 pass for all three pieces; A7 does not apply.

| Piece | Verdict | Principle | Exact draft | Applied rewrite and reason |
| --- | --- | --- | --- | --- |
| Decision log | **CLEAN → CLEAN** | V7 Pity the reader | “A board can render before IndexedDB commits. Checking the actual disk keys catches that gap without delaying render or fetching assets again.” | “A board can render before IndexedDB commits its replies. Checking the disk keys keeps rendering fast and avoids fetching unchanged assets.” Names what IndexedDB commits and why the check matters. |
| Pull request review | **CLEAN → CLEAN** | V3 Keep it simple | “A cut device cannot identify who is holding it or learn about new revocations.” | “An offline device cannot tell who is holding it or learn that access was revoked.” Uses ordinary words for the connection and permission limits. |
| Traceability matrix | **CLEAN → CLEAN** | A2 Short Words, Simple Structures | “`observeRPCDiskReads(table, callback)` reports disk references and their commit handles.” | “`observeRPCDiskReads(table, callback)` reports each disk reference and how to wait for its write.” Says what the callback lets the caller do. |

### Technical text: RPC disk-reference correction

The changed passages in this review, the release report, the decision log and the traceability matrix each score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The passages name where the helper lives, what stays unchanged and which counts describe the destination. No violations or rewrites were recorded.

### Technical text: earlier gate fixture decisions

**Overall: NEEDS WORK → CLEAN.** This Asimov review covered the five decision rows on the earlier split-fixture revision. Gate registry profiles had two hard findings and one soft finding; the other four rows were CLEAN with one soft finding each. All five scored CLEAN after that revision. The registry assessment below records the old design, not the current combined fixture or a gate verdict.

| Principle | Draft | Final |
| --- | --- | --- |
| V1–V5, V8–V12 | Pass | Pass: the choices lead each row, and the alternatives and risks earn their space. |
| V6 Say what you mean | Soft; worst: the registry eligibility wording below. | Pass: the prose names the guard rules, the work done before startup, and when replay can resume. |
| V7 Pity the reader | Hard on the registry assignment; soft on batch intake. | Pass: readers can match each B check to a fixture and each batch variant to a control. |
| A1 Plate Glass Clarity | Soft on the G6 retry. | Pass: the journal replacement and unchanged server rejection are distinct. |
| A2–A6, A9–A10 | Pass | Pass: the rows move from choices to consequences without belaboring the rationale. |
| A7 Functional Dialogue | Not applicable | Not applicable: no dialogue. |
| A8 Anticipate Reader Questions | Hard on the Checkpoint A profile pair. | Pass: both fixtures and the cross-fixture pass rule are explicit. |

| Decision and principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| Gate registry profiles · V7 Pity the reader (hard) | “Use CRM with demo data and no auto-installed modules for Checkpoint B, the stage controls, both S1 timings and replays that need stock hooks, including notes and activity feedback. Use enrichment and livechat without SMS for creates and the flapping batch. Keep the mixed seed for SMS refusals, the webhook and the unsafe code action.” | “Use CRM with demo data and no auto-installed modules for Checkpoint B's positive checks, stage controls, both S1 timings and replay that needs stock hooks, including notes and activity feedback. Use SMS-free enrichment and livechat for creates and the flapping batch. Keep the mixed seed for the webhook, the unsafe code action, and Checkpoint B's SMS browser test and committed refusals.” | Names the separate SMS browser and committed checks without dropping the other fixture uses. |
| Gate registry profiles · A8 Anticipate Reader Questions (hard) | “Checkpoint A runs its native suite on both profiles. A skipped case must pass on the other; any failure on either profile fails the checkpoint.” | “Checkpoint A runs native tests on enrichment and mixed seeds. Each case must pass at least once and never fail.” | Names the two seeds and makes clear that a pass cannot cancel a failure. |
| Gate registry profiles · V6 Say what you mean (soft) | “The split changes neither guard eligibility nor the tours.” | “Guard eligibility rules stay unchanged.” | Distinguishes the unchanged rules from different eligibility results and the corrected tour setup. |
| Batch quick create · V7 Pity the reader (soft) | “Open the stage's quick-create view online, then use the same control offline for V8 and V9 in the flapping batch. Leave V10 and V17 online at intake.” | “Open the stage's quick-create view online. In the flapping batch, use that control offline to create (V8) and to create then move (V9). Start the full-form create (V10) and native Lost wizard (V17) online.” | Names the four actions where it states their connection requirements. |
| First backend bundle · V6 Say what you mean (soft) | “Server-side compilation moves that wait out of browser startup without priming Chrome or changing the source each arm serves.” | “Prebuilding on the server removes compilation from startup without warming Chrome or changing either revision's assets.” | Names what happens before startup and what stays unchanged. |
| S1 stage edit and replay · V6 Say what you mean (soft) | “Hold the first send and pause retries until the peer commits.” “The case fails if the saved form cannot move stages, its context changes, or a rep attempt reaches Odoo too soon.” | “Hold the first send and pause retries until the second salesperson commits.” “Fail if the form cannot move stages, reopening changes its save context, or a rep's request reaches Odoo before that commit.” | Names the commit the proxy waits for and the save context that must survive reopening. |
| G6 Discard and Try again · A1 Plate Glass Clarity (soft) | “Then retry the refused create and verify that the new key retires the old local entry.” | “Verify Try again replaces the local refusal with a new entry and key.” | Makes Try again the action that replaces the local entry, not the new key. |

### Technical text: fixture and runner remediation

**Overall: CLEAN → CLEAN.** Reviewed the final decision rows for webhook evidence, fixture startup, launcher port checks and launcher interruption. This record covers the wording, not an acceptance verdict.

| Principles | Draft | Final |
| --- | --- | --- |
| V1–V6, V8–V12 | Pass | Pass: each row names the choice, alternatives, practical reason and remaining risk. |
| V7 Pity the reader | Soft on the port-check rationale below. | Pass: the text explains what `TIME-WAIT` means at restart. |
| A1–A6, A8–A10 | Pass | Pass: the text separates credential scope, startup rollback, port availability and interruption. |
| A7 Functional Dialogue | Not applicable | Not applicable: no dialogue. |

| Principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| V7 Pity the reader | “A closed connection can leave TIME-WAIT after the runner reaps its child.” | “TCP can report a closed connection as `TIME-WAIT` after Odoo exits.” | Names the socket state and the process without assuming the reader knows what the runner reaps. |

### Technical text: Checkpoint B integration

On that revision, the Gate registry profiles and Mobile Back fixture rows each scored **CLEAN**. V1–V12 and A1–A6/A8–A10 passed; A7 did not apply. The registry review described the earlier SMS refusal and test split. The Back row distinguished rendering the updated board from saving it. Neither score applies to current runtime results.

### Technical text: guard contract and combined fixture

**Decision log: NEEDS WORK → CLEAN.** This Asimov review covers only the changed guard decision rows. It gives V2, V3, V6 and V7 the most weight and V1 and V5 less. The first pass found hard violations in the stage and secondary-fixture rows and soft violations in the gate and business-failure rows. The revised wording, including the fixture correction below, passed. Neither review ran or scored the full matrix.

| Principles | First pass | Final |
| --- | --- | --- |
| V1–V5, V8–V12 | Pass | Pass |
| V6 Say what you mean | Hard: stage, S3 and S2, and fixture setup in the follow-up. Soft: business failures. | Pass |
| V7 Pity the reader | Soft: gate registry profiles (quoted below). | Pass |
| A1–A6, A8–A10 | Pass | Pass |
| A7 Functional Dialogue | Not applicable: no dialogue. | Not applicable |

| Decision and principle | Exact passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| Stage scoring · V6 Say what you mean (hard) | “Keep the probability values from the stock stage onchange on a guarded save of an existing lead. The guard checks them against Odoo's calculation before applying the write.” | “In guarded stage saves, send only the eight allowed lead fields. Remove scores filled by the stock stage onchange before intake. The guard refuses `probability` and `automated_probability` as `unsupported`.” | Separates the rep's edits from scores Odoo calculates when it applies the stage change. |
| Comparison seed history · V6 Say what you mean (hard) | “For G4, deploy the branch to the seed once. Restore the same deployed dump for both pinned controls and the branch.” | “Restore the same seed for the branch and pin. Run each version's native CRM update once, then restore the branch dump for replay and the pinned dump for both online controls.” | Recorded the native-upgrade setup before shared sequences were aligned. The revision kept the branch's audit rows and did not claim full G4 or P2. |
| Gate registry profiles · V7 Pity the reader (soft) | “Use the combined webhook, enrichment, and livechat registry for the primary variant matrix and its online controls.” | “Use the combined webhook, enrichment and livechat registry for the primary matrix, including the I9 flapping batch, and its online controls.” | Names the flapping batch and the fixture its controls use. |
| Shared-device seed · V6 Say what you mean (hard) | “The general seed installs `base_automation`, which requires `sms`. Its mail hook makes notes ineligible. S3 needs both a real edit and a real note to check their authors.” | “The small fixture isolates the authorship and owner-change checks. Installing stock SMS does not by itself make text notes unsafe.” | Explains the isolated fixture without implying stock SMS disables text notes. |
| S2 mid-send seed · V6 Say what you mean (hard) | “`base_automation` pulls in `sms`, whose mail hook makes protected notes unsafe. The isolated copy lets the real guard accept both edits and notes.” | “The small fixture tests both edits and notes across the two browser kills without effects from optional add-ons.” | States what the fixture isolates instead of attributing an eligibility rule to module installation. |
| Business failures before commit · V6 Say what you mean (soft) | “Record unexpected business-call errors as a generic refusal.” “Concurrency, infrastructure and unclassified flush failures do not establish a rejection.” | “Record other application errors from either step as a generic `invalid` refusal.” “Database retries and infrastructure failures do not produce a rejection.” | Includes application failures from the explicit flush without treating infrastructure errors as settled. |

The readiness request, root-create defaults, journal fence, settled-write receipts, Save and Next, Mobile Back, and phone tour decisions also scored CLEAN. The **Stage and Lost controls on an open form** decision also scores **CLEAN**. The row distinguishes current form authorization and saved choices from a stored lead snapshot.

The updated release-evidence text and the two focused browser paragraphs score **CLEAN** on the same scorecard. **Combined I9** ties retirement within 2.73 seconds to the final restore in that run. **Combined I0-phone** keeps the failed pinned comparison for all five cases despite their committed changes. The text distinguishes the two unmasked audit allocations before the actions from the separate stage duration difference. These scores concern wording, not test or release verdicts.

**Traceability matrix: NEEDS WORK → CLEAN.** V6 failed on two stale claims; all other scores match the table above except V7, which passed on both checks.

| Principle | Exact passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| V6 Say what you mean (hard) | “The guard gets their values in the native request, not the local list or either local ID.” | “The guard does not accept derived scores; the native stage write recomputes them.” | Distinguishes local metadata from the accepted server fields. |
| V6 Say what you mean (hard) | “Live policy can instead return `crm_offline_settled` for a prior apply or no-op, with no record IDs.” | “Current eligibility does not change the receipt; current read access decides which IDs it can include.” | Names the access check that still applies to a receipt. |

### Technical text: comparison seeds

The comparison-seed and stage-clock decisions and the release report's seeding paragraphs score **CLEAN**.

| Principles | Verdict | Check |
| --- | --- | --- |
| V1–V5, V8–V11 | Pass | The text leads with the choices and gives their costs without repeating prior results. |
| V6, V7 | Pass | The text distinguishes sequence positions from existing row IDs and explains why the stage fixture starts without a clock. |
| A1–A6, A8–A10 | Pass | The text separates past evidence from the current setup and shows why P2 keeps the original upgrade results. |
| V12, A7 | Not applicable | No humor or dialogue is needed. |

### Technical text: saved navigation and read-cache documentation

This Asimov review covers the decision rows below, the amended Bus passage, and C02, C04 and C08 with their cross-references. For each piece, V1–V12 and A1–A6/A8–A10 pass except where noted. A7 does not apply: none of the text uses dialogue.

| Piece | First pass | Final |
| --- | --- | --- |
| Decision: Opening a saved lead | **CLEAN**: V6 and V7 soft | **CLEAN**: both retained |
| Decision: Navigation refusals | **CLEAN**: V6 soft | **CLEAN**: V6 soft retained |
| Decision: Returning from a saved form | **CLEAN** | **CLEAN**; the final row distinguishes the exact List or Kanban breadcrumb from the direct-link recovery helper |
| Decision: Reloading an open saved form | **CLEAN**: V7 soft | **CLEAN**: V7 soft retained |
| Decision: Refreshing chatter after the Form remounts | **CLEAN**: V7 soft | **CLEAN**: V7 soft retained |
| Decision: Testing an empty Kanban | **CLEAN** | **CLEAN**; no rewrite |
| PR: Bus cold-start disposition | **CLEAN**: V3 and A8 soft | **CLEAN**; both pass |
| Matrix: C02 and cold-route reference | **CLEAN**: V6 soft | **CLEAN**; V6 passes |
| Matrix: C04 and membership API reference | **NEEDS WORK**: A8 hard, V6 soft | **CLEAN**; both pass |
| Decision: Access comparison across cache clears | **CLEAN** | **CLEAN**; states what survives, why, and when the next boot still purges reads |
| Matrix: C08 access signature | **CLEAN** | **CLEAN**; separates generic cache clears from owner teardown and access changes |

| Piece and principle | Exact passage | Rewrite and reason |
| --- | --- | --- |
| Opening a saved lead · V6 Say what you mean | “Rely on generic visits or the history index, or relax the current-request check.” | Suggested: “Rely on generic visits or the saved-lead index, or relax the current-request check.” Names the index without implying it contains only leads with saved history. |
| Opening a saved lead · V7 Pity the reader | “Keep request identity intact when List publishes the scoped result.” | Suggested: “When List publishes which leads are saved, keep the original load token.” Names the result and the token that ties it to the load. |
| Navigation refusals · V6 Say what you mean | “Clear a refused navigation after an allowed activation or a view change.” | Suggested: “Clear the navigation refusal notice after an allowed action or a view change.” Makes clear that CRM clears the notice, not the navigation. |
| Reloading an open saved form · V7 Pity the reader | “The held notice stays visible while the read finishes.” | Suggested: “Keep the connection notice visible while the form reloads.” Names the message and the read it waits for. |
| Refreshing chatter after the Form remounts · V7 Pity the reader | “Keep a refresh request for the same lead on its Form controller while its renderer is withheld. Hand it to the replacement chatter.” | Suggested: “While the form hides its renderer, keep that lead’s refresh request on the form controller. Pass the request to the replacement chatter.” Distinguishes the controller that keeps the request from the chatter that receives it. |
| Bus cold-start disposition · V3 Keep it simple; A8 Anticipate Reader Questions | “In the CRM replay, a Bus worker that failed to start during the cut stayed failed after restore, as the pinned initializer does not retry (`addons/bus/static/src/services/worker_plugin.js:73–90`). Live Form and chatter reads still succeeded; real-time subscriptions did not resume in that tab.” | Applied: “In the CRM replay, the Bus worker failed to initialize while offline. The pinned initializer does not restart a worker in the `FAILED` state (`addons/bus/static/src/services/worker_plugin.js:73–90`). After the connection returned, live form and chatter reads succeeded, but real-time subscriptions did not resume in that tab.” Limits the no-restart claim to the `FAILED` state and separates the two outcomes after reconnection. |
| C02 and cold-route reference · V6 Say what you mean | “A saved lead needs its own snapshot.” “A missing record removes the snapshot.” | Applied: “Opening a saved lead directly requires its saved form details (`C02`).” “Revalidation removes the saved copy if the server no longer returns that lead.” Names the details needed to open a form and the check that removes them. |
| C04 · A8 Anticipate Reader Questions | “The view checks a visible card by its snapshot key.” | Applied in C02: “Before a visible Kanban card or List row can open a saved form, CRM checks that this scoped key exists without reading its payload.” Applied in C04: “These keys track retained lead IDs; they do not decide whether a card or row can open.” Separates the two store lookups and names both entry points. |
| C04 membership API reference · V6 Say what you mean | “`getSnapshotMembership` checks visible IDs” | Applied: “Despite its name, `getSnapshotMembership` checks the scoped `lead` detail keys for visible IDs (`C02`).” Names the keys the method reads so its name does not suggest a snapshot lookup. |

### Technical text: cold boot scope and viewport

The changed passages in the decision log, release report and pull request each score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The text separates the first disk-only load from online behavior and the current scope from earlier evidence.

### Technical text: cold boot checkpoint handoff

The Asimov review covers only the passages below. V1–V12, A1–A6 and A8–A10 pass on each final passage. A7 does not apply: none contains dialogue. No violations remain. Earlier scorecards and gate verdicts stand.

| Piece | Verdict | What the review checked |
| --- | --- | --- |
| [Persistence matrix](offline_traceability.md#b06-cold-boot-viewport-exception) | **CLEAN** | Separates the exact stored keys from the allowed viewport match and names the inputs that must still match. |
| [Decision log](offline_decision_log.md) | **CLEAN** | Explains the choice between handing a checked description to the form and changing the cache. States what happens if metadata is missing. |
| [Release report](offline_report.md#f1-supporting-run-saved-leads-after-a-viewport-change) | **CLEAN** | Names the real cut, observed screens and separate test counts. States what the runs do not prove. |
| Historical Wave 1 trace | **CLEAN** | Names the checkpoint base and ties each hunk to its role. Does not imply a new audit of the delivery index. |

### Technical text: saved CRM route corrections

| Piece | Verdict | What the review checked |
| --- | --- | --- |
| Decision log: cold routes, tab recovery, viewport changes and expanded pipelines | **CLEAN** | Names the alternatives, the remaining cache checks and when a normal action must reload. |
| Persistence matrix: B16, B17 and the viewport exception | **CLEAN** | Separates the tab marker from action data, and the viewport exception from the owner and company checks. |

The Asimov review found no violations: V1–V12, A1–A6 and A8–A10 pass. A7 does not apply; the text has no dialogue. The changes introduce no new user-facing strings.

### Technical text: legacy note previews

The decision-log row scores **CLEAN → CLEAN**. On reread, V1–V12 and A1–A6/A8–A10 pass; A7 does not apply.

| Principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| V6 Say what you mean (soft) | “Keep status only when there is no text.” | “If there is no text, show only the status.” | Makes clear that notes with text still show their status. |

### Technical text: Kanban capture and Back

The Kanban decision rows and onboarding disposition score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The rows name the choices and costs. The onboarding note separates the test setup from the unchanged shared code. No violations or rewrites were recorded.

### Technical text: menu keys and saved autocomplete choices

| Piece | Verdict | Review |
| --- | --- | --- |
| Menu and autocomplete decisions | **CLEAN** | Distinguishes the row key from its version and stamp, and temporary hiding from confirmed teardown. Names the unchanged recovery paths. |
| Menu traceability, S04 and B04 | **CLEAN** | Maps the legacy key to its replacement and states why the first boot may need the network. |
| Release report and pull request review | **CLEAN** | Names the active key and distinguishes the earlier pinned-case pass from the current conflict. |

V1–V12, A1–A6 and A8–A10 pass for all three pieces. A7 does not apply. No violations or rewrites were recorded.

### Historical prose validation: menu reply ownership

The review recorded in `093862f56de` covers the S04/B04 rows, the Web inventory and scoped results in the report, and the PR's D4 note and menu-proof hunk trace on that revision. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less.

| Principles | Traceability | Report | Pull request |
| --- | --- | --- | --- |
| V2 Do not ramble; V3 Keep it simple; V6 Say what you mean; V7 Pity the reader | Pass: follows one reply to one row and names the checks. | Pass: separates the wire change, browser observations and test counts. | Pass: names each hook and distinguishes this trace from the earlier one. |
| V1, V4, V5, V8–V12 | Pass | Pass | Pass |
| A1–A6, A8–A10 | Pass | Pass | Pass |
| A7 Functional Dialogue | Not applicable | Not applicable | Not applicable |
| Verdict | **CLEAN** | **CLEAN** | **CLEAN** |

Short-form review: the new diagnostic “Menu reply belongs to a different owner” and the new Hoot case titles score **CLEAN** on V2, V3 and V6. The diagnostic names the rejected reply without revealing either owner. The case titles name the fetch path and proof case, or the refresh and reload outcome. No menu labels changed. No violations remain in the reviewed text.

### Historical technical text: menu proof after a CRM-only upgrade

The decision log, report, S04/B04 and trace changes recorded in `093862f56de` score **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The text separates the normal and older bootstrap paths, names the save condition and distinguishes the scoped probe from release parity. No rewrites are needed.

### Technical text: late refresh replies and denied fields

The late refresh decision row, the C02/C03 rows and the Kanban header hunk row score **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The text says which saved copies a refresh keeps and why removing one lead field does not withhold saved chatter. No rewrites are needed.

### Technical text: Stock CRM write refusals

The revised decision row scores **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The row names the missing toolbar metadata, explains where the wizard supplies it, and states what the user sees before that happens. No rewrites are needed.

### Technical text: CRM Hoot fixture timing

Rule 3 (Asimov): the [offline Hoot fixture timing decision](offline_decision_log.md) and the [scoped CRM Hoot fixture replay](offline_report.md#scoped-crm-hoot-fixture-replay) each score **CLEAN**. The decision names what the fixtures control and what stays native. The replay record separates the observed counts from P3 and states what the run does not prove. The review weights V2, V3, V6 and V7 most, and V1 and V5 less.

| Principles | Timing decision | Replay record |
| --- | --- | --- |
| V2 Do not ramble; V3 Keep it simple; V7 Pity the reader | Pass | Pass |
| V6 Say what you mean | Soft (below) | Pass |
| V1 Find a subject you care about; V5 Sound like yourself | Pass | Pass |
| V4 Have the guts to cut; V8 Start close to the end; V9 The Dignity Test; V10 The Indifference Detector; V11 The Indianapolis Test; V12 Humor as Trust Signal | Pass | Pass |
| A1 Plate Glass Clarity; A2 Short Words, Simple Structures; A3 Logical Sequence; A4 Ideas Carry the Weight; A5 Conversational Informality; A6 No Ornamental Language | Pass | Pass |
| A8 Anticipate Reader Questions; A9 Efficiency Over Polish; A10 Respect the Reader's Intelligence | Pass | Pass |
| A7 Functional Dialogue | n/a (no dialogue) | n/a (no dialogue) |

| Principle | Exact passage | Suggested rewrite and reason |
| --- | --- | --- |
| V6 Say what you mean (soft, retained) | “In saved-form and cold-note cases, wait for Mail startup and counters before the cut and fail version checks during it.” | “Await Mail startup and counters first; return HTTP 502 for version requests during saved-form and cold-note cuts.” Names the simulated reply without suggesting a Hoot assertion fails. |

The Saved Kanban test clicks row scores **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The row distinguishes a finished save from a rendered column and says what the test requires from the renderer. No violations or rewrites were recorded.

The Lost refresh for saved Kanban groups row scores **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The row names who already reported the outage and which errors still surface. No violations or rewrites were recorded.

The Saved screens for offline replay decision scores **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The row separates saved-screen setup, layout settling and replay. No rewrites were needed.

The Blank form revalidation test row scores **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The row names the race and explains why the fixture blocks the write rather than mocking the read. No violations or rewrites were recorded.

### Technical text: saved overlay revision

The new decision row scores **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The row separates a journal change from a view scope change and names the risk of waiting for a stable revision. No revisions were needed.

### Online quick create: prose review

**CLEAN.** The three quick-create decision rows pass V1–V12 and A1–A6/A8–A10. A7 does not apply. The rows distinguish the journal request from the native fallback and explain why the flapping batch still starts its creates offline. No violations or rewrites.

### Technical text: online team preference

The decision-log row and matrix row `B12` each score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The rows distinguish the first query, the owner's saved choice and the offline store.

| Principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| V6 Say what you mean (soft) | “Use it only if the check finishes before the native result.” | “On desktop, use it only if the owner check finishes before the normal team lookup returns and the reply includes that team.” | Names the platform, the lookup and the condition for using the saved ID. |

### Technical text: saved form fixtures

The decision row scores **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The row explains why the overlay tests wait for authorized capture. No revisions were needed.

### Form review: decisions and labels

The form and progress [decision rows](offline_decision_log.md) score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. Each row names the alternative and the cost. The neutral breadcrumb `Lead` and the progress label `Progress filter unavailable: 1 Planned` score **CLEAN** for V2, V3 and V6. The filter label names the action and keeps the count. No revisions were needed.

### Offline control feedback: prose review

The three [decision rows](offline_decision_log.md) on refused actions, the Why region and chatter search score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. Each row names the alternative and what it would cost the rep. The changes reuse existing translated UI copy.

### Technical text: saved chatter repair

The revised decision rows and the two new dispositions score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The rows separate measured retention from its pinned causes, state what the repair preserves, and do not claim a performance pass. No revisions were needed.

### Technical text: offline status and Review repairs

The five decision rows and the mobile app-switcher disposition score **CLEAN**. V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The rows state what changed and which limits remain. The UI retains its existing translated strings, so there is no new user-facing copy to score.

### Technical text: pending cards and quick-create decisions

This Asimov review covers only the three decision-log rows below. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. All applicable draft scores pass except where listed. A7 does not apply to any row: there is no dialogue. The final scores are for the prose, not runtime outcomes.

| Decision | Draft verdict and exceptions | Final verdict and scores |
| --- | --- | --- |
| Keep the preview after a stage move | **NEEDS WORK**: V6 hard; V7 and A1 soft. | **CLEAN**: V1–V12, A1–A6 and A8–A10 pass. |
| Quick-create drafts after a cut | **CLEAN**: V6 soft. | **CLEAN**: V1–V12, A1–A6 and A8–A10 pass. |
| Legible pipeline status | **CLEAN**: A1 and V6 soft. | **CLEAN**: V1–V12, A1–A6 and A8–A10 pass. |

| Decision and principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| Preview · V7 Pity the reader (soft) | “Find the opportunity by its journal key and restore focus to the relocated title. After create acknowledgement, use the board's replay mapping and the authorized pending move to keep inspection available.” | “On close, refocus and reveal the title by journal key. After the create reply, follow that key to the board's pending move to keep the preview open.” | Names what the key connects and when focus returns. |
| Preview · V6 Say what you mean (hard) | “The queue confirms that the moved lead is still in scope; it does not grant another move.” | “The read-only preview still checks owner and board scope and offers no second move.” | Makes clear that pending work does not establish access or unlock another move. |
| Preview · A1 Plate Glass Clarity (soft) | “If the title is no longer visible, focus returns to a board recovery control.” | “If the title can't take focus, try a board recovery control.” | Distinguishes an offscreen title that can be scrolled into view from a title that cannot receive focus. |
| Quick create · V6 Say what you mean (soft) | “Use draft edits and the original column context when a mounted form goes offline. Show local refusals by error type.” | “For offline saves, submit only draft edits with the original column context. Catch only `OfflineUnavailableError`.” | Names the error the controller handles instead of implying that the error type changes the displayed text. |
| Pipeline status · A1 Plate Glass Clarity (soft) | “Color does not decide access: the gate still blocks unsaved detail. Its status can stay legible without changing card layout.” | “The badge stays legible in place; the gate still blocks unsaved lead details.” | Names the badge and separates its appearance from permission to open the lead. |
| Pipeline status · V6 Say what you mean (soft) | “A queued card with unsaved detail looks undimmed; opening it still explains why the detail is unavailable.” | “An undimmed card can look available; trying to open unsaved details shows why they're blocked.” | Distinguishes the attempt to open a lead from an open that actually succeeds. |

The technical decision **Readable queued note bodies** scores **CLEAN**: V1–V12, A1–A6 and A8–A10 pass; A7 does not apply. The row identifies the CRM-only condition, distinguishes contrast from delivery state, and names the remaining visual trade-off. No rewrite was needed.

### Final gate prose: technical scorecards

This historical review used exact blobs from a private index, not the delivery index. The parser read the decision log and release report, selected PR paragraphs, and `run_gate.py`'s help epilog. Raw HTML line breaks limited what that earlier pass could extract. The inventory above covers the earlier PR narrative up to `## Prose validation`. Neither review is a final staged audit pass: the delivery branch does not descend from the pin.

A7 (Functional Dialogue) does not apply to any piece below. There is no dialogue.

| Final piece | Verdict | V1–V12 | A1–A10 | What the review checked |
| --- | --- | --- | --- | --- |
| Decision log · Fixture browser control | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | Names the private CDP connection and separates the fixture origin relay from the native database relay. |
| Decision log · Fixture browser cleanup | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | Defines pidfd and says which process receives the signal and which children a sample can miss. |
| Decision log · Staged gate prose | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | Separates operator text from fixture inputs and code. Names the result if extraction fails. |
| Release report · Command examples | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | Keeps command templates distinct from run results and names the Python environment. |
| Release report · Live browser prerequisites | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | Names Chrome, the WebSocket client and the Linux tools before the live command. |
| Release report · Staged audit command | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | Names the review input and separates the audit from the browser prerequisites. |
| Release report · Standalone Chrome | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | Names where the debugger listens, what the only relay can reach, and how the gate confirms Chrome has stopped. |
| Release report · Native Odoo and observer | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | Identifies the unchanged driver and the only relayed service. |
| PR · Staged audit prerequisites | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | States what the interpreter needs and which live tools the audit does not need. |
| PR · Staged audit inputs | **CLEAN** | V1–V12 pass | A1–A6 and A8–A10 pass; A7 n/a | Names the two inputs, their ownership requirements and the command that reads them. |
| Gate help · `run_gate.py`, `_arguments` epilog | **CLEAN** | V7 soft; V1–V6 and V8–V12 pass | A8 soft; A1–A6 and A9–A10 pass; A7 n/a | Puts requirements before the example and names the tools each live check uses. The two suggestions below are not source changes. |

| Principle | Exact help passage | Suggested rewrite | Why |
| --- | --- | --- | --- |
| V7 Pity the reader (soft) | “CDP checks need websocket-client.” | “Chrome DevTools checks need websocket-client.” | Names the browser interface without asking readers to decode an acronym. |
| A8 Anticipate Reader Questions (soft) | “Standalone Chrome uses private Linux namespaces and needs unshare, pidfds, and iproute2.” | “Standalone Chrome runs in private Linux namespaces. It needs unshare, iproute2, and kernel process handles (pidfds). The staged audit needs neither Chrome nor websocket-client.” | Tells an audit operator which live prerequisites do not apply. |

### Final gate prose: short-form scorecards

For each message below, V2 (Do not ramble), V3 (Keep it simple) and V6 (Say what you mean) pass: **CLEAN**, no rewrites. `{0}` is the run label supplied at runtime.

For each companion, `-h` or `--help` alone exits 0 and prints both lines to stdout; stderr is empty. Unsupported invocations exit 2 and print both lines to stderr; stdout is empty.

Both outputs end with `For gate options, run: python addons/crm/tests/offline_gate/run_gate.py --help`.

| Companion         | Help: exact first line                         | Rejection: exact first line                       |
| ----------------- | ---------------------------------------------- | ------------------------------------------------- |
| `suite_report.py` | `usage: python suite_report.py (-h \| --help)` | `suite_report.py does not run the gate directly.` |
| `cdp_client.py`   | `usage: python cdp_client.py (-h \| --help)`   | `cdp_client.py does not run the gate directly.`   |
| `fixtures.py`     | `usage: python fixtures.py (-h \| --help)`     | `fixtures.py does not run the gate directly.`     |
| `pg_observer.py`  | `usage: python pg_observer.py (-h \| --help)`  | `pg_observer.py does not run the gate directly.`  |
| `tcp_proxy.py`    | `usage: python tcp_proxy.py (-h \| --help)`    | `tcp_proxy.py does not run the gate directly.`    |

| Source | Exact operator text or template |
| --- | --- |
| `run_gate.py`, `_arguments` description | “Test CRM offline on owned Odoo fixtures.” |
| `run_gate.py`, `_Runtime._database_options` | “Set db_port to a number from 1 to 65535 in the Odoo configuration.” |
| `cdp_client.py`, `_namespace_fds` | “Chrome could not set up its private PID and network namespaces.” |
| `cdp_client.py`, `ChromeSession._start` | “Chrome did not answer on its private DevTools WebSocket.” |
| `cdp_client.py`, `ChromeSession._launch` prerequisite check | “Chrome needs unshare, ip from iproute2, and Linux pidfd support.” |
| `cdp_client.py`, `ChromeSession._launch` connection failure | “Could not connect to Chrome in its private PID and network namespaces.” |
| `cdp_client.py`, `ChromeSession._debug_endpoint` | “Chrome did not open its private DevTools socket.” |
| `cdp_client.py`, `ChromeSession._receive` | “Chrome closed its DevTools WebSocket.” |
| `cdp_client.py`, `ChromeSession._stop` | “The owned Chrome session is still alive. Its profile remains locked.” |
| `suite_report.py`, `_launch_chrome` | “Run native Chrome in a private network namespace.” |
| `suite_report.py`, `_run_command` | “{0}: Odoo could not start its private network.” |
| `suite_report.py`, `_gate_text` | “Unclosed code fence in gate operator text.” |
| `suite_report.py`, `_prose_audit` | “Cannot extract gate operator text.” |

### Technical text: fixture proxy decisions

**Overall: NEEDS WORK → CLEAN.** This Asimov review covers only the Fixture fault seeds, Fixture route evidence, and Fixture resource limits rows in the [decision log](offline_decision_log.md). The draft had one hard and two soft violations; all three final rows are CLEAN with none. This verdict is for the prose, not the gate. Inline code is not scored.

| Principles | Weight | Draft | Final |
| --- | --- | --- | --- |
| V2 Do not ramble; V3 Keep it simple | Highest | Pass | Pass: short sentences keep the decisions separate from their trade-offs. |
| V6 Say what you mean | Highest | Soft (fault seeds) | Pass: names what a seed repeats and what can still vary. |
| V7 Pity the reader | Highest | Soft (route evidence) | Pass: names the categories and distinguishes evidence from forwarding. |
| V1 Find a subject you care about; V5 Sound like yourself | Reduced | Pass | Pass: direct statements without hedges or jargon for its own sake. |
| V4, V8–V12 | Standard | Pass | Pass: the choices come first, with only the detail needed to explain their limits. |
| A1–A6, A9–A10 | Standard | Pass | Pass: each row moves from the choice to its reasons and practical limits, with no ornament. |
| A7 Functional Dialogue | Not applicable | Not applicable | Not applicable: no dialogue. |
| A8 Anticipate Reader Questions | Standard | Hard (resource limits) | Pass: states when reclamation occurs, which connections it spares, and what invalidates the capture. |

| Decision and principle | Exact draft passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| Fixture fault seeds · V6 Say what you mean (soft) | “An omitted or mistyped seed should not start a run that cannot be reproduced as requested.” | “With the seed recorded, another run can repeat the planned cut and restore intervals and the sequence of loss draws.” | Names what repeats instead of describing what should not happen. |
| Fixture route evidence · V7 Pity the reader (soft) | “Record other requests by category and leave the forwarded request unchanged.” | “Group other guarded calls under `/crm/offline/call_other` and recognized stock writes by their base dataset route. Record the rest as `other`. These labels do not change forwarding or fault matching.” | Names the categories without suggesting that recording a label changes the request. |
| Fixture resource limits · A8 Anticipate Reader Questions (hard) | “Admit up to 32 client connections. Give headers and body reads separate 30-second budgets. Fail the run if it exceeds 100,000 evidence events.” | “Admit at most 32 clients. At capacity, refuse the incoming socket and close the oldest connection with incomplete request intake, if any. If the body is still incomplete, the connection remains eligible even while the proxy waits to connect to Odoo or flush earlier bytes. Keep at most 100,000 evidence events. Invalidate the capture if another event arrives.” | Replaces a deadline the proxy does not use with what happens at capacity and when the capture becomes invalid. |

### Technical text: F11 observability decisions and D01 sentinel

**Final verdict: CLEAN for both passages as written.** This Asimov review covers the six changed F11 rows in the [decision log](offline_decision_log.md) and the changed D01 sentinel wording in the [traceability matrix](offline_traceability.md). The F11 rows score zero hard and two soft violations; D01 scores zero hard and zero soft. The optional rewrites below were not applied. This review does not change any gate verdict.

| Principle | F11 decision rows | D01 sentinel |
| --- | --- | --- |
| V2 Do not ramble; V3 Keep it simple; V7 Pity the reader | Pass | Pass |
| V6 Say what you mean | Soft in browser fixtures and monitoring evidence; exact passages below | Pass |
| V1 Find a subject you care about; V5 Sound like yourself | Pass | Pass |
| V4 Have the guts to cut; V8 Start close to the end; V9 The Dignity Test; V10 The Indifference Detector; V11 The Indianapolis Test; V12 Humor as Trust Signal | Pass | Pass |
| A1 Plate Glass Clarity; A2 Short Words, Simple Structures; A3 Logical Sequence; A4 Ideas Carry the Weight; A5 Conversational Informality; A6 No Ornamental Language | Pass | Pass |
| A7 Functional Dialogue | Not applicable: no dialogue | Not applicable: no dialogue |
| A8 Anticipate Reader Questions; A9 Efficiency Over Polish; A10 Respect the Reader's Intelligence | Pass | Pass |

The request and log row distinguishes server completions, database commits and browser acknowledgements. The activity row separates a first rejection from replay and from browser counts. The readiness and cleanup rows name the separate control, the temporary files and what the run cannot recover later. D01 distinguishes the written sentinel from the legacy read alias.

| Decision and principle | Exact passage | Suggested rewrite | Why |
| --- | --- | --- | --- |
| F11 browser fixtures · V6 Say what you mean (soft, retained) | “Hold the existing sender lock until both the durable entry and its proxy fault are ready.” | “Hold the sender lock through journal commit and proxy fault setup.” | Names the two events that must finish before the sender lock is released. |
| F11 monitoring evidence · V6 Say what you mean (soft, retained) | “Check those artifacts again before closing the run.” | “Rescan the saved files at teardown.” | Specifies that the final check scans the files already written. |

**Browser restart decision: CLEAN.** V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. The revised row names the boot checks that finish before the reply hold and explains why a second resend fails the join. No prose violations remain.

### Technical text: current worker delivery audit

The Asimov review covers the changed worker decisions (IDs, publication, redirects, typed assets and the response fixture), persistence rows B09–B11 and B18, and this PR's worker evidence, hunk trace and comment dispositions. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. This scorecard does not rescore historical records or bind a reviewer record to the full index.

| Principles | Decision log | Traceability matrix | Pull request review |
| --- | --- | --- | --- |
| V2 Do not ramble; V3 Keep it simple; V6 Say what you mean; V7 Pity the reader | V3 soft; others pass | V6 soft; others pass | V2 and V7 soft in the draft; all pass on reread |
| V1, V4, V5, V8–V12 | Pass | Pass | Pass |
| A1–A6, A8–A10 | Pass | Pass | Pass |
| A7 Functional Dialogue | Not applicable | Not applicable | Not applicable |
| Verdict | **CLEAN**; one soft finding retained | **CLEAN**; one soft finding retained | **CLEAN → CLEAN**; no violations remain |

| Piece and principle | Exact passage | Rewrite and reason |
| --- | --- | --- |
| Worker IDs · V3 Keep it simple (soft) | “Both realms can use the existing provider without relaxing the journal's durability checks.” | Suggested: “The page and worker share the helper. The journal still requires strict durability.” Names both callers in plain terms. |
| B10 · V6 Say what you mean (soft) | “An incomplete shell cannot use the journal pointer.” | Suggested: “The worker rejects incomplete shells even when the journal marks them ready.” Names who rejects the shell and when. |
| PR worker evidence · V2 Do not ramble; V7 Pity the reader (soft) | “A later verified shell for the same owner and registry version can restore access to it. Precache uses session credentials only for shell-declared versioned bundles and the two versioned Odoo icon fonts.” | Applied: “A verified shell requested after the redirect can clear the block for the same owner and registry version.” “Precache uses session credentials only for shell-declared versioned JavaScript and CSS bundles, plus the two versioned Odoo icon fonts.” The rewrite names what lifts the block and starts the asset rules in a new paragraph. |

### Pending view read at logout: prose review

**CLEAN.** This technical review covers the decision-log row for the pending view read. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply because there is no dialogue. No violations or rewrites. The row distinguishes canceling delivery to a destroyed view from hiding connection failures in an active client.

### Action cache and report: prose review

The Asimov review covers the action-plugin report row and the two decision rows for saved action evidence and forced lead eviction. Earlier gate verdicts stand.

| Piece | Verdict and scorecard |
| --- | --- |
| Action-plugin report row | **NEEDS WORK → CLEAN.** V6 and A8 failed before the rewrite; the other applicable principles passed. Final: V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. |
| Saved action and forced eviction decisions | **CLEAN.** V1–V12 and A1–A6/A8–A10 pass. A7 does not apply; no rewrites. |

| Piece and principle | Exact passage | Rewrite and reason |
| --- | --- | --- |
| Action-plugin report · V6 Say what you mean; A8 Anticipate reader questions (hard) | “Marked preflight reuses the action request and window-view options used by ordinary routing.” | Applied: “For cold startup, CRM's boot check passes the verified action description to the native action manager.” Names the handoff and does not imply that the action plugin supplies boot helpers. |

### Reconnection comparison: prose review

**CLEAN.** The stage clock and generated ID decisions and the reconnection report changes pass V1–V12 and A1–A6/A8–A10. A7 does not apply. The text distinguishes fixture preparation from native writes and the focused checks from a full matrix run.

### Reconnection evidence integrity: prose review

| Text | Verdict | Principle scores |
| --- | --- | --- |
| Invariant, retry attribution, rollback and legacy-read decisions; matrix and F9 evidence | **CLEAN** | V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. The text separates observed failures, unreached assertions and prior diagnostic runs. |
| New gate diagnostics | **CLEAN** | V2, V3 and V6 pass. Each diagnostic identifies the missing observation or the comparison that failed. |

### Phone drag in the reconnection gate: prose review

**CLEAN.** Both decision-log rows pass V1–V12 and A1–A6/A8–A10; A7 does not apply. The two drop diagnostics pass V2, V3 and V6. They distinguish where the card appeared from where the replay committed it. No rewrites were needed.

### CRM cache clear during access checks: prose review

**CLEAN.** The decision row passes V1–V12 and A1–A6/A8–A10. A7 does not apply. The row distinguishes a successful purge from a successful access check. No rewrites were needed.

### Saved lead state buttons: prose review

**CLEAN.** The state-button decision passes V1–V12 and A1–A6/A8–A10. A7 does not apply. The row distinguishes opening a lead from saving its offline copy. No rewrites were needed.

### Disk-first boot test: prose review

**CLEAN.** The decision row passes V1–V12 and A1–A6/A8–A10. A7 does not apply. The row distinguishes the mobile action default from a view the rep selects. No violations remain.

### Current checkpoint delta: refusal-gate-and-strings copy

**Short-form · Refusal reasons and status labels.** The ten reviewed strings score **NEEDS WORK → NEEDS WORK**: the final set has three hard and five soft findings, all on wording the AAP fixes. The two applied rewrites are **CLEAN** (V2, V3 and V6 pass for both). This review does not rescore the whole deliverable or update any gate result.

| Principle | First pass | Final | Worst exact quote |
| --- | --- | --- | --- |
| V2 Do not ramble | 1 soft | Pass | First pass only: “Odoo couldn't check your saved CRM data. Use CRM while connected to check again.” |
| V3 Keep it simple | 3 soft | 2 soft | Both reviews: “The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.” |
| V6 Say what you mean | 3 hard, 3 soft | 3 hard, 3 soft | Both reviews: “Sends after your later changes.” |

**Applied rewrites**

| Principle | Exact original | Final copy | Why |
| --- | --- | --- | --- |
| V2 Do not ramble (soft) | “Odoo couldn't check your saved CRM data. Use CRM while connected to check again.” | “Odoo couldn't check your saved CRM data. Reopen CRM online.” | Gives the next step without repeating the failed check. |
| V3 Keep it simple (soft) | “Create related records” | “Add linked records” | Uses shorter, more familiar words for the same action. |

**AAP literals retained.** Rule 3 requires a rewrite and a reason when copy is unclear. It does not override prescribed wording. The alternatives below are review evidence, not shipped copy.

| Principle | Exact retained copy | Suggested rewrite (not applied) | Why the rewrite reads better | Controlling AAP wording |
| --- | --- | --- | --- | --- |
| V3 Keep it simple (soft) | “Offline mode needs a secure (https) connection.” | “Connect over HTTPS to use offline mode.” | States the required protocol as an action. | Insecure context: prescribes this status line on a dropped connection. |
| V3 Keep it simple (soft) | “The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.” | “The connection dropped before Odoo confirmed your change. Odoo won't resend it. Check the lead when you're back online.” | Replaces queue jargon with what Odoo will do and what the rep should check. | Unprotected online writes: prescribes this message when the connection drops before confirmation. |
| V6 Say what you mean (hard) | “Sends after your later changes.” | “This will send after the changes already waiting.” | Says which changes go first. | Discard and try again: prescribes this label for appending a retried change. |
| V6 Say what you mean (hard) | “This needs the connection.” | “This view needs a working connection to load.” | Names what cannot load and what it needs. | Missing data: prescribes this message for a degraded read with no saved copy; F2 checks it. |
| V6 Say what you mean (hard) | “Change this from the lead while you're offline.” | “Open the lead to make this change offline.” | Names the lead as the next place to go. | Capability inventory: prescribes this text for unavailable list writes. |
| V6 Say what you mean (soft) | “This change could not be matched with the one already recorded.” | “This change doesn't match the one Odoo recorded.” | States what did not match and names Odoo as the recorder. | Replay outcomes: prescribes this text for the mismatch refusal. |
| V6 Say what you mean (soft) | “This updates other information. Change it when connected.” | “Edit this field online. It also changes other data.” | Names the blocked edit and why it needs a connection. | Capability inventory: prescribes this text for fields outside the offline edit rule. |
| V6 Say what you mean (soft) | “Waits for: %s” | “Waiting for this change: %s” | Identifies the dependency as a change without losing the placeholder. | Replay outcomes: prescribes `Waits for: <the refused change>`; `%s` inserts that change. |

**Source comments.** Removed the two process notes from `crm_offline_reasons.js`, above the reasons map (former line 14) and the blocked-label formatter (former line 210). They described copy review, not code behavior. Rule 4 keeps acceptance-criteria notes out of source and Rule 6 bars process commentary; this document keeps the review record here instead.

### Current checkpoint delta: saved choices and lead navigation

**Technical · Saved choices and lead navigation.** The three decision-log rows on card activation, the mobile switcher, and navigation notices are **CLEAN → CLEAN**. No user-facing strings changed.

| Principles | First pass | Final |
| --- | --- | --- |
| V3 Keep it simple; V6 Say what you mean | One soft finding | Pass |
| V1, V2, V4, V5, V7–V12; A1–A6, A8–A10 | Pass | Pass |
| A7 Functional Dialogue | Not applicable | Not applicable |

**Applied rewrite (V3/V6).** “If membership is unresolved, check the snapshot for this tap without publishing bulk membership.” became “If the board has not checked whether the lead is saved, check just that lead without changing the board's saved-lead list.” The rewrite explains both checks without requiring the reader to know how membership is stored.

### Technical text: keyed sender and saved choices

**Verdict: CLEAN for each passage.** This pre-merge Asimov review covers six decision rows, the J02 mapping and this PR's matching notes. Row names identify the passages below; the original line numbers refer to the review revision. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. V1–V12 and A1–A6/A8–A10 pass for each passage except as noted. A7 does not apply because there is no dialogue. These are prose scores, not runtime results.

| Text | Verdict | Scorecard |
| --- | --- | --- |
| Saved autocomplete choices (`offline_decision_log.md:171`) | **CLEAN** | No violations. The row distinguishes in-memory session choices from durable owner choices and states what closes the menu. |
| Trace and launch boundaries (`offline_decision_log.md:106`) | **CLEAN** | V7 (Pity the reader): soft. The sender tries to save reply evidence before retirement but does not require those writes to succeed. |
| Saved choices beyond the store (`offline_decision_log.md:318`) | **CLEAN** | V3 (Keep it simple): soft. The row names the action module and what the stock picker still does. |
| Worker-boot reconnect (`offline_decision_log.md:319`) | **CLEAN** | V7 (Pity the reader): soft. The decision separates the first scope check from the paint wait on later checks. |
| Guard registry change (`offline_decision_log.md:320`) | **CLEAN** | No violations. The decision names the trigger, the checks that release the hold and what happens if the refresh fails. |
| Trace write failure (`offline_decision_log.md:321`) | **CLEAN** | A2 (Short Words, Simple Structures): soft. The row distinguishes the attempt that retired the entry from an abandoned peer attempt. |
| Traceability matrix, J02 | **CLEAN** | No violations. The row names the counter key and marker fields and separates retirement from acknowledgement. |
| PR source notes, exact-pin correction and first-paint disposition | **CLEAN** | No violations. The notes separate source behavior from runtime evidence and the current comparison from the historical audit. |

| Principle | Exact passage | Suggested rewrite | Why |
| --- | --- | --- | --- |
| V7 Pity the reader (soft) | “If the trace writes fail, try the existing scope fallback and reconcile it at boot.” | “If the trace writes fail, try saving the reply evidence in the scope store and read it back at boot.” | Names what the fallback stores and what boot recovers. |
| V3 Keep it simple (soft) | “Bind it to the stock relational picker and guard the publication of its saved results.” | “Use the adapter in the stock relational picker to check saved results before showing them.” | Says when the check runs in plain terms. |
| V7 Pity the reader (soft) | “Later checks still wait for the render.” | “Later checks wait for mounted views to hide saved data.” | Names what the paint wait lets the views do. |
| A2 Short Words, Simple Structures (soft) | “A reply without either a committed retirement marker or durable trace evidence cannot be distinguished from another unfinished attempt once its writer disappears.” | “After its writer exits, only a committed retirement marker or saved trace evidence distinguishes the reply from an unfinished attempt.” | Puts the condition first and names the two records that can resolve the doubt. |

### Technical text: saved reads, Lost and queue evidence

**CLEAN.** The revised decision rows and review notes pass V1–V12 and A1–A6/A8–A10. A7 does not apply. The text separates a live reply from a saved copy, names which view Back can restore, and distinguishes the Lost note format from the dialog's access checks. The queue evidence names where each status must appear without claiming a new test result.

### Technical text: offline startup and worker checkpoint

The Asimov review covers the three [decision rows](offline_decision_log.md), the S4 and worker comment rows in [Reported issues and declined changes](#reported-issues-and-declined-changes), and the [checkpoint hunk trace](#offline-startup-and-worker-checkpoint-hunk-trace). V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. The review excludes inline code and leaves historical scorecards, counts and evidence unchanged.

| Principle | Decision rows | S4 and comment dispositions | Hunk trace |
| --- | --- | --- | --- |
| V2 Do not ramble | Pass | Pass | Pass |
| V3 Keep it simple | Pass | Pass | Pass |
| V6 Say what you mean | Hard in draft; pass on reread | Pass | Pass |
| V7 Pity the reader | Pass | Soft in draft; pass on reread | Pass |
| V1, V4, V5, V8–V12 | Pass | Pass | Pass |
| A1–A6, A9–A10 | Pass | Pass | Pass |
| A8 Anticipate Reader Questions | Hard in draft; pass on reread | Soft in draft; pass on reread | Pass |
| A7 Functional Dialogue | Not applicable | Not applicable | Not applicable |
| Overall | **NEEDS WORK → CLEAN** | **CLEAN → CLEAN** | **CLEAN** |

| Piece and principle | Exact draft passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| Artwork decision · V6 Say what you mean; A8 Anticipate Reader Questions (hard) | “Losing decorative art cannot block boot.” | “The worker still precaches observed artwork and requires it for boot; if the page did not load it online, the worker serves the fallback without caching it.” | States which case can block boot and which only uses the fallback. |
| S4 disposition · V7 Pity the reader; A8 Anticipate Reader Questions (soft) | “The benchmark still fails.” | “Failed: 5.16–5.36 s across cut, flapping and weak links with 10,000 leads and 4× CPU slowdown.” | Gives the measured times and setup before the explanation for deferring the startup work. |

No violations remain on reread. The resolver disposition reports unchanged pinned comments, and the trace names the working-tree base without claiming a final index audit or new runtime results.

### Technical text: pipeline search checkpoint

This Asimov review covers only the Hoot timing decision and the two stock dispositions below. It gives V2, V3, V6 and V7 the most weight and V1 and V5 less.

| Passage | First verdict | Final verdict |
| --- | --- | --- |
| Hoot pipeline timing decision | **CLEAN** (two soft scores) | **CLEAN** |
| Stock team picker disposition | **CLEAN** (two soft scores) | **CLEAN** |
| Pinned contact-widget disposition, including its duplicate | **NEEDS WORK** (two hard scores) | **CLEAN** |

| Principle | Hoot timing, first pass | Team picker, first pass | Contact widget, first pass |
| --- | --- | --- | --- |
| V2 | Pass | Pass | Hard: duplicate below |
| V3 | Pass | Pass | Pass |
| V6 | Pass | Soft: selection below | Pass |
| V7 | Soft: waits below | Pass | Pass |
| V1, V5 | Pass | Pass | Pass |
| V4, V8–V12 | Pass | Pass | Pass |
| A1 | Pass | Soft: selection below | Pass |
| A2–A6, A10 | Pass | Pass | Pass |
| A8 | Soft: waits below | Pass | Pass |
| A9 | Pass | Pass | Hard: duplicate below |
| A7 | Not applicable | Not applicable | Not applicable |

| Finding and principle | Exact draft passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| Waits: V7 Pity the reader; A8 Anticipate Reader Questions | “Wait for the initial route check, committed cache writes, mounted views, and completed reconnect where each case needs them.” | “Run the first online route through its access check, then wait for cache commits before cold boot. Check breadcrumbs after the expected view mounts. Check tab shortcuts after CRM revalidates access on a successful ping.” | Tells the reader which event releases each case instead of leaving the mapping to guesswork. |
| Selection: V6 Say what you mean; A1 Plate Glass Clarity | “The toggle names the current team, but the menu item shows a checkmark without announcing selection.” | “The toggle names the current team. The menu item shows a checkmark but exposes no selection state to assistive technology.” | Describes what the markup exposes without predicting what a screen reader will say. |
| Duplicate: V2 Do not ramble; A9 Efficiency Over Polish | “CRM lead form warns about a missing contact widget” repeated “The pinned CRM lead view logs `Missing widget: res_partner_many2one for field of type many2one`”. | Delete the short row and keep the pinned warning with this disposition: “The CRM-only fixture omits `partner_autocomplete`, which registers the widget. The form falls back to the default contact field. Saved and online chatter still rendered. No dependency, view or registry change for this warning.” | Keeps the fixture and rendering evidence together without counting one warning twice. |

On reread, each final passage passes V1–V12, A1–A6 and A8–A10 with no remaining violations. A7 does not apply because none of the passages contains dialogue. This review did not rerun Hoot or the release gates.

### Technical text: stock saves, cache revocation and public pages

**Rule 3.** Asimov review of the five passages below. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. On the first pass, all applicable principles not listed as violations passed. On recheck, every piece is **CLEAN**: V1–V12 and A1–A6/A8–A10 pass, with no remaining violations. A7 does not apply because none of the pieces contains dialogue.

| Piece | First pass → final | First-pass exceptions |
| --- | --- | --- |
| Decision log · Unconfirmed stock form saves | **NEEDS WORK → CLEAN** | V6 and A1 hard; V3, A2 and V6 soft. |
| Decision log · Revocation without native UUIDs | **NEEDS WORK → CLEAN** | V7 and A8 soft for unnamed notice channels; V6 and A1 soft for the token description. |
| PR · Offline code in public JavaScript | **CLEAN → CLEAN** | None. The row names the glob, traces how the modules enter both bundles, and explains why the manifest stays unchanged. |
| PR · Public-page diagnostics in the checkpoint fixture | **CLEAN → CLEAN** | V6 and A1 soft. |
| Traceability matrix · J10 | **NEEDS WORK → CLEAN** | V6 and A1 hard; V3, A2 and V7 soft. |

| Piece and principle | Exact original | Applied rewrite and reason |
| --- | --- | --- |
| Stock saves · V3 Keep it simple; A2 Short Words, Simple Structures (soft) | “Choose the warning around the stock request for a claimed model. Refuse while already offline; after a lost response tell the rep that the result is unknown and no retry was queued.” | “While offline, the plugin blocks stock saves for claimed models before sending. If a reply is lost, it warns that Odoo can't confirm the save and didn't queue a retry.” This names the plugin and distinguishes a save that never went out from one with no reply. |
| Stock saves · V6 Say what you mean; A1 Plate Glass Clarity (hard) | “The plugin has the outcome of this particular save. The stock record stays unchanged, and a concurrent request cannot pick the warning.” | “The plugin catches this save's connection error without changing the stock record or consulting other requests.” This says what the plugin knows without implying it knows whether the server saved the change. |
| Stock saves · V6 Say what you mean (soft) | “The form keeps its draft after a lost reply even if the server committed. Check the saved lead before trying again.” | “After a lost reply, the form keeps its draft even if Odoo saved the change. Check the lead online before trying again.” This tells the rep where to check without assuming the save succeeded. |
| Revocation · V7 Pity the reader; A8 Anticipate Reader Questions (soft) | “Both notification paths need a fresh opaque value, not a specific UUID format. The Web helper needs no offline dependency.” | “Storage events and `BroadcastChannel` notices need a fresh opaque token, not a UUID. The helper adds no offline dependency.” This names both ways tabs receive the notice. |
| Revocation · V6 Say what you mean; A1 Plate Glass Clarity (soft) | “The fallback has a shorter identifier space and still requires browser randomness. It carries no credentials or CRM data.” | “The fallback draws from fewer possible tokens and still needs browser randomness. The token carries no credentials or CRM data.” This distinguishes the number of possible tokens from their length and names what carries no data. |
| Public-page diagnostics · V6 Say what you mean; A1 Plate Glass Clarity (soft) | “Before these fixes, login and Website each looped through redirects for two versioned icon fonts; their static fallbacks loaded.” | “Before these fixes, two versioned icon font requests hit redirect loops on both login and Website. The static fallback fonts loaded.” This makes clear that the font requests looped, not the page navigations. |
| J10 · V6 Say what you mean; A1 Plate Glass Clarity (hard) | “the stored report can qualify intake only for the matching scope and a usable queue key.” | “CRM uses this report to accept offline changes only if the owner epoch, registry hash and ordered company list match and the queue key is usable.” This names what must match and makes key usability a separate condition. |
| J10 · V3 Keep it simple; A2 Short Words, Simple Structures; V7 Pity the reader (soft) | “It contains no wrap value and never supplies replay assurance. Owner end removes it.” | “The report stores no wrapping material and cannot authorize replay. The journal deletes it when the owner epoch ends.” This states what the report cannot do and names who deletes it and when. |

The stock save warning keeps its existing short-form assessment in “Current checkpoint delta: refusal-gate-and-strings copy,” under “AAP literals retained”: V3 soft, with the prescribed copy retained. The warning was not rescored or changed here.

### Technical text: saved List opening and stage descriptions

This Asimov review covers only two rows in `offline_decision_log.md`. On recheck, both rows pass V1–V12, A1–A6 and A8–A10. A7 (Functional Dialogue) does not apply to either pass: there is no dialogue.

| Decision | First pass | Recheck |
| --- | --- | --- |
| Saved List lead opening | **NEEDS WORK**: V6 hard; V3, A1 and A2 soft once each; V7 soft twice. V1, V2, V4, V5, V8–V12, A3–A6 and A8–A10 pass. | **CLEAN**: no violations. |
| Stage descriptions while degraded | **NEEDS WORK**: V6 hard; A1 soft. V1–V5, V7–V12 and A2–A6, A8–A10 pass. | **CLEAN**: no violations. |

| Decision and principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| List · V6 Say what you mean (hard); V3 Keep it simple, A1 Plate Glass Clarity and A2 Short Words, Simple Structures (soft) | “Defer the gate's decision for a row open with unknown membership. Check just that lead in the existing scoped store.” | “When CRM is degraded and doesn't know whether a lead is saved, let the row action check just that lead. Use the existing store for the current owner and companies.” | Names what the gate lets through and whose saved copy the check can use. |
| List · V7 Pity the reader (soft) | “Wait for the whole page's lookup or treat its pending entries as unsaved.” | “Wait for the page-wide check or treat unchecked leads as unsaved.” | Distinguishes leads the check hasn't reached from changes waiting to send. |
| List · V7 Pity the reader (soft, worst) | “A new activation or a stale scope cancels the result.” | “Ignore the result after another open attempt or a change of view, route, owner, companies or access.” | Names the events that make the local result unsafe to use. |
| Stage descriptions · A1 Plate Glass Clarity (soft) | “Check connectivity in the CRM header when the stock hover delay ends.” | “Skip the tooltip in the CRM header if CRM is degraded when the hover delay ends.” | States the existing CRM condition and what the header does without suggesting a network probe. |
| Stage descriptions · V6 Say what you mean (hard) | “The description is not shown while degraded, even after an earlier online hover.” | “While degraded, new hovers can't show even previously loaded descriptions.” | Limits the claim to new hovers rather than implying the header dismisses a tooltip already open. |

### Lead form and Chatter prose validation

**Technical · Asimov.** These seven [decision rows](offline_decision_log.md) pass V1–V12 and A1–A6/A8–A10 on recheck. A7 (Functional Dialogue) does not apply. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less.

| Decision | Final verdict | What the review checked |
| --- | --- | --- |
| Stock form create payload | **CLEAN** | Separates draft matching, guarded values and the ordinary online fallback. |
| Pending phone display | **CLEAN** | Distinguishes the accepted value from the old formatting and covers clearing the number. |
| Per-fetch chatter | **CLEAN** | Distinguishes saved reads from live replacements and names when other details may arrive. |
| Chatter read refusal | **CLEAN** | Names what stays usable and what a scoped attachment read can establish. |
| Healthy desktop Chatter transcript | **CLEAN** | Limits the native transcript to ordinary healthy desktop use; scoped reads still filter files. |
| First paint of CRM chatter | **CLEAN** | Separates early messages, saved rendering and the queue check without claiming a measured speedup. |
| Retry a failed opening page | **CLEAN** | Names the button, the condition that clears the notice and the limit on a late failure. |

Two draft passages had soft violations; each row was **CLEAN → CLEAN**. The other principles passed on the first review.

| Decision and principle | Exact draft passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| Chatter read refusal · V6 Say what you mean; A8 Anticipate Reader Questions | “A current attachment reply provides proof without another request.” | “In scoped history, use the current attachment list to check linked files without another request.” | Names what the reply can establish and limits the claim to the scoped path. |
| First paint · V3 Keep it simple; A2 Short Words, Simple Structures | “Hydrate the first saved rows separately and mount older widgets in frame-sized batches.” | “Restore the newest saved messages first and add older ones in later frames.” | Names the messages and their order without making readers translate widget jargon. |

**Technical · Asimov.** The `Mail rejections on a cold start` row is **CLEAN**. V1–V12 and A1–A6/A8–A10 pass; A7 does not apply. No rewrites needed. The row names the inherited behavior and distinguishes the reported replay from the scope decision.

**Short-form · Vonnegut.** All four added strings in `crm_chatter_offline.xml` pass V2 (Do not ramble), V3 (Keep it simple) and V6 (Say what you mean). No rewrites.

| Status | Exact UI copy | Verdict |
| --- | --- | --- |
| Other Chatter details unavailable | Activities and other history details are unavailable. | **CLEAN** |
| Some files unavailable | Some attachments are unavailable. | **CLEAN** |
| Whole history unavailable | History is unavailable right now. | **CLEAN** |
| Older page failed | Some messages didn't load. Select Load More to try again. | **CLEAN** |

S4 remains **failed**. This prose review does not establish desktop release parity.

**Desktop peer history refresh · CLEAN.** The merged decision row passes V1–V12 and A1–A6/A8–A10. A7 does not apply. It names the late reply, the scope check and the cost of the extra ordering. No rewrites or new UI copy.

### Technical text: focused F3 evidence and Chatter decisions

The Asimov review covers the two decision-log rows, the report's secondary-evidence overview and F3 row, and this PR's release overview, F3 summary and Chatter inventory entries. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. Every unlisted initial score passes. On recheck, V1–V12, A1–A6 and A8–A10 pass for every item. A7 (Functional Dialogue) does not apply. The scores judge clarity, not gate results.

| Text | Initial verdict and principle scores | Final verdict |
| --- | --- | --- |
| Decision log, phone older-message request (281) | **NEEDS WORK**: V3, V6, V7, A1 and A2 soft. | **CLEAN** |
| Decision log, saved-history paging (424) | **NEEDS WORK**: V3, V6, V7, A1 and A2 soft. | **CLEAN** |
| Report, secondary-evidence overview | **NEEDS WORK**: V6 and A8 hard. | **CLEAN** |
| Report, F3 row | **NEEDS WORK**: V6, V7, A1 and A8 soft. | **CLEAN** |
| PR, Release evidence overview and F3 summary | **NEEDS WORK**: V6 and A8 hard, V7 soft. | **CLEAN** |
| PR, Chatter additions under Added paths | **CLEAN**: no violations in the final inventory prose. | **CLEAN** |

| Text and principle | Exact draft passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| Phone request · V3 Keep it simple; V7 Pity the reader; A2 Short Words, Simple Structures (soft) | “Send the background continuation separately through the same scoped Mail path.” “Wait for lead metadata before starting the continuation, or catch errors in the metadata read.” “A phone opening can send one extra envelope when the reads would have shared a batch.” | “When a lead opens on a phone, fetch older messages in their own Mail request under the same CRM scope.” “Wait for thread details before fetching older messages, or handle the error when loading those details.” “Opening the lead on a phone can send one more request if Mail would have batched the reads.” | Names what the request reads, what the alternatives wait for, and the extra request they may avoid. |
| Phone request · V6 Say what you mean; A1 Plate Glass Clarity (soft) | “A failed continuation cannot reject the metadata request in the same batch. Metadata can still load without waiting for the continuation.” | “Activities and other thread details can load without waiting for older messages, even if the older-message request fails.” | Describes the outcomes directly instead of asking readers to reason about a batch the decision splits. |
| Paging · V6 Say what you mean; V7 Pity the reader (soft) | “Mark Mail's existing Load More button only for a readable saved CRM thread.” “Add a second button, mark all Mail threads, or count each burst of notes painted during the first render.” | “Allow Mail's Load More button offline only for a current, readable saved CRM thread.” “Add a second button, enable offline paging for every Mail thread, or count each batch of notes drawn during the first render as a page.” | Names the offline control and explains why rendering a batch of notes does not count as loading a page. |
| Paging · V3 Keep it simple; A1 Plate Glass Clarity; A2 Short Words, Simple Structures (soft) | “The native pager keeps its saved cursor and input behavior. Staging can paint one saved page in several bursts.” | “Mail's button keeps the saved paging position and responds to the same input. The first page can appear in batches without loading an older page.” | Distinguishes the saved paging position from how one page appears on screen. |
| Report overview · V6 Say what you mean; A8 Anticipate Reader Questions (hard) | “F1, S2 send restart and client migration, S3 and the menu cost probe ran once each on the current source.” “No other live case was rerun.” | “F3 passed in both focused replays; neither reran the full release gate.” | Separates the focused F3 passes from the closing QA verdicts without claiming a full-gate rerun. |
| Report F3 · V6 Say what you mean; V7 Pity the reader; A1 Plate Glass Clarity; A8 Anticipate Reader Questions (soft) | “Chrome 152 at 375×667 ran under the root worker and a real TCP cut.” “Both matched the captured details and activities and showed the saved ages.” | “Chrome for Testing 152.0.7977.82 ran at 375×667. The root service worker controlled the page before the proxy cut the connection. In both runs, the offline screen matched the online capture for lead details, notes and activities.” The row reports ages separately: “Both showed the saved ages.” | Names the browser, separates the worker check from the cut, and states which rendered content matched. |
| PR Release evidence · V6 Say what you mean; A8 Anticipate Reader Questions (hard); V7 Pity the reader (soft) | “So did F1, S2 send restart and client migration, S3 and the menu cost probe. Those live checks ran once each, outside the full gate.” “F2, F3, F4 (6/6), F7 (5/5) and F8 keep their passes on `ea5d47cf4a9`.” | “F3 passed in both focused replays with the Chatter changes later committed in `013e108bcd1`.” “None of these focused runs replaced the full release gate.” “Both focused replays passed saved-history paging and eviction under a real TCP cut.” “Closing QA matched the partial history offline but could not reach the oldest note in the full thread.” | States what passed, what the historical run missed, and why the focused replays do not clear the release gate. |

### Technical text: service and saved leads checkpoint

The Asimov review covers the five changed rows in the [decision log](offline_decision_log.md), C02 and the reconnect paragraph in the [traceability matrix](offline_traceability.md), and this PR's [dispositions](#service-and-saved-leads-checkpoint-dispositions) and [hunk trace](#service-and-saved-leads-checkpoint-hunk-trace). V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. The wave changes no shipped user-facing strings. The gate reuses existing `_t` reasons.

| Principle | Decision log | Persistence trace | PR dispositions and hunk trace |
| --- | --- | --- | --- |
| V1 Find a subject you care about; V5 Sound like yourself | Pass | Pass | Pass |
| V2 Do not ramble; V4 Have the guts to cut | Pass | Pass | Pass |
| V3 Keep it simple | Pass | One soft finding | Pass |
| V6 Say what you mean | Pass | Pass | Pass |
| V7 Pity the reader; V8 Start close to the end | Pass | Pass | Pass |
| V9 Dignity; V10 Indifference; V11 Indianapolis; V12 Humor as trust signal | Pass | Pass | Pass |
| A1 Plate Glass Clarity | Pass | Pass | Pass |
| A2 Short Words, Simple Structures | Pass | One soft finding | Pass |
| A3 Logical Sequence; A4 Ideas Carry the Weight; A5 Conversational Informality; A6 No Ornamental Language | Pass | Pass | Pass |
| A7 Functional Dialogue | Not applicable | Not applicable | Not applicable |
| A8 Anticipate Reader Questions; A9 Efficiency Over Polish; A10 Respect the Reader's Intelligence | Pass | Pass | Pass |
| Overall | **CLEAN** | **CLEAN** | **CLEAN** |

**C02 · V3 Keep it simple and A2 Short Words, Simple Structures (soft).** “A last-settled write can replace an older copy only under the checked access version or one that its own field removals replaced.” Suggested rewrite: “After a write settles, a fresh form read can replace the older copy. The access version must still match, unless that refresh advanced it by removing denied fields.” The rewrite separates what updates the copy from the check that allows the update. This review leaves the matrix unchanged.

### Technical text: viewport tour fixtures and results

This review covers the Phone tour fixture and P3 mobile tour fixture [decisions](offline_decision_log.md), the [report](offline_report.md#run-setup) commands and results, and the [delivered hunk trace](#delivered-hunk-trace). V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. All unlisted first-pass principles and all applicable principles on recheck (V1–V12, A1–A6 and A8–A10) pass. A7 does not apply: no dialogue.

| Piece | First pass | Recheck |
| --- | --- | --- |
| P3 mobile tour fixture decision | **CLEAN**: V6 and A1 soft. | **CLEAN**: no violations. |
| Report commands, CRM counts and F5 | **CLEAN**: V2 and A9 soft in F5. | **CLEAN**: no violations. |
| Phone tour fixture decision and hunk trace | **CLEAN**: no violations. | **CLEAN**: no rewrites needed. |

| Piece and principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| P3 decision · V6 Say what you mean; A1 Plate Glass Clarity (soft) | “Fixed selectors keep the same fixtures and comparison rules.” | “The fixtures and comparison rules stay unchanged.” | States what stays the same without making test selectors sound like fixture settings. |
| F5 · V2 Do not ramble; A9 Efficiency Over Polish (soft) | “Both viewport tours (375×667 and 412×915) completed all 43 steps, including the pending-card check on the mounted pipeline before replay. They passed on stock CRM in the `/crm` run above and on a separate `--skip-auto-install` registry.” | “Both viewport tours (375×667 and 412×915) completed all 43 steps on stock CRM in the `/crm` run above and on a separate `--skip-auto-install` registry. The tours checked the pending card on the mounted pipeline before replay.” | Puts the step count and both fixtures in one place instead of stating the pass twice. |

### Technical text: merged menu trace and ranges

**CLEAN.** The menu integration's Asimov review covered the introductions to the [delivered hunk trace](#delivered-hunk-trace) and its added paths, the menu coordinates and test scope, and the `/crm` revision label in the [report](offline_report.md#release-preconditions). V2, V3, V6 and V7 carried the most weight; V1 and V5 carried less. V1–V12, A1–A6 and A8–A10 passed. A7 did not apply: no dialogue. The review distinguished the two recorded counts and named the three rows the menu trace replaced. It found no rewrites necessary.

### Technical text: current hunk trace

**CLEAN.** The technical prose review covers the [delivered hunk trace](#delivered-hunk-trace) and the strict JavaScript lint result. Inline code is excluded.

| Principles | Verdict | Evidence |
| --- | --- | --- |
| V2, V3, V6, V7; A1–A3, A8–A10 | Pass | The trace leads with the current counts and command and separates the historical baselines. The lint row states the count and why the remaining files stay as they are. |
| V1, V4, V5, V8–V12; A4–A6 | Pass | Short, direct descriptions state the behavior without treating scope departures as approvals. |
| A7 | Not applicable | No dialogue. |

### Technical text: current comment audit

**CLEAN.** V1–V12, A1–A6 and A8–A10 pass for the [comment audit](#comment-and-docstring-audit) and the release, timing, F2 and progress notes. A7 does not apply: no dialogue. The audit names the source revision and base. The notes distinguish current behavior from recorded verdicts.

| Piece and principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| Baseline count · V6 Say what you mean; A1 Plate Glass Clarity (soft) | “It also found 36 baseline differences on the removed side.” | “It also found 37 baseline blocks that were removed or changed.” | Names what the parser counts and gives the current total. |

### Prose validation: journal keys and trace cleanup

The Asimov review covers only the trace cleanup and queue-key decision rows in `offline_decision_log.md` and the J05 row and drain notes in `offline_traceability.md`. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. These are wording verdicts, not test results.

| Technical text | First pass | Recheck |
| --- | --- | --- |
| Trace cleanup when a send does not start | **NEEDS WORK**: V2, V6, V7, A1, A8 and A9 soft. | **CLEAN**: separates the dispatch result, the two cleanup writes and the boot fallback. |
| Queue key after drain | **NEEDS WORK**: V6 and A1 hard; V7 and A8 soft. | **CLEAN**: distinguishes clearing recovery at drain from retaining it for queued work when the epoch ends. |
| J05 and drain notes | **NEEDS WORK**: V6 and A1 hard; V7 and A8 soft. The one-retry note passed without a rewrite. | **CLEAN**: names the sources, slots and checks before the wrapped copy can return. |

All applicable first-pass principles pass except those listed above. On reread, each technical piece scores as follows:

| Principles | Final score |
| --- | --- |
| V2 Do not ramble; V3 Keep it simple; V6 Say what you mean; V7 Pity the reader | Pass. Each sentence names an action or condition; the first cell of each row gives the decision or mapping. |
| V1 Find a subject you care about; V4 Have the guts to cut; V5 Sound like yourself; V8 Start close to the end | Pass. The rows lead with the change and state the risk without hedging or padding. |
| V9 The Dignity Test; V10 The Indifference Detector; V11 The Indianapolis Test; V12 Humor as Trust Signal | Pass. The explanation treats the owner as a person, uses the terms teammates use, and states the limits plainly. |
| A1 Plate Glass Clarity; A2 Short Words, Simple Structures; A3 Logical Sequence | Pass. The text names what is cleared or kept before it explains the next send or sign-in. |
| A4 Ideas Carry the Weight; A5 Conversational Informality; A6 No Ornamental Language | Pass. Direct verbs carry the explanation without formality or ornament. |
| A7 Functional Dialogue | Not applicable: no dialogue. |
| A8 Anticipate Reader Questions; A9 Efficiency Over Polish; A10 Respect the Reader's Intelligence | Pass. The text explains what happens when cleanup fails or a page lacks the in-memory pair, without re-explaining IndexedDB. |

| Passage and principle | Exact draft | Applied rewrite | Why |
| --- | --- | --- | --- |
| Trace cleanup · V6 Say what you mean; A1 Plate Glass Clarity (soft) | “`startTrace` tries queue cancellation and trace settlement separately.” | “`startTrace` tries two separate writes: clear the attempt marker and record `cancelled` in the trace.” | Names the two writes rather than implying cancellation drops the queued change. |
| Trace cleanup · V6 Say what you mean (soft) | “Warnings report the error name and trace and span IDs, plus fixed status fields for trace writes.” | “Warnings give the error name, trace ID and span ID. Trace warnings also give the fixed outcome and acknowledgement flag.” | Names the fields and which warnings carry them. |
| Trace cleanup · V7 Pity the reader; A8 Anticipate Reader Questions (soft) | “If no trace outcome can be saved, the next boot can mark the span interrupted.” | “At boot, the journal checks spans with no saved outcome. It can mark a span `interrupted` if it belongs to an older epoch or its writer is gone.” | Explains why a boot leaves an active writer's current-epoch span open. |
| Trace cleanup · V2 Do not ramble; A9 Efficiency Over Polish (soft) | “No request deviation. Trace cleanup is best effort when storage fails.” | “None.” | The risk cell already explains what happens if either write fails. |
| Queue key · V6 Say what you mean; A1 Plate Glass Clarity (hard) | “On drain, keep the active epoch's usable key and remove the durable wrap. A page with the matching pair in memory restores the wrap in the strict transaction that accepts the next change.” | “After a drain, keep the active owner's usable key but delete both stored recovery slots. A page can restore the wrapped copy from memory only in the strict transaction that accepts the next change.” | Distinguishes the key that remains usable from the two recovery slots the journal clears. |
| Queue key · V7 Pity the reader; A8 Anticipate Reader Questions (soft) | “The queue must be empty, and the epoch and key generation must match.” | “To restore the wrapped copy, the transaction checks that the owner's queue is empty and that the pair matches the active epoch and key generation.” | Names what must match the active epoch and generation, and when the journal checks it. |
| Queue key · V6 Say what you mean; A1 Plate Glass Clarity (hard) | “A page without the pair needs authenticated readiness if no durable wrap remains. Pending work still needs the same user to sign in after the epoch ends.” | “Without a stored wrapped copy or a matching pair in memory, the page needs an authenticated readiness check before accepting a change. Ending the epoch removes the usable key but keeps stored recovery for queued work. The same owner must sign in online to recover that work.” | Separates the next intake from recovering changes already queued before the epoch ended. |
| J05 · V7 Pity the reader; A8 Anticipate Reader Questions (soft) | “`readKey` commits with the shell's time (`J04`).” | “The journal saves `readKey`, imported from the online shell's secret, with the shell's time (`J04`).” | Restores the source of the key to the mapping instead of making readers infer it from the source IDs. |
| J05 · V6 Say what you mean; A1 Plate Glass Clarity (soft) | “`revision` fences concurrent writes. `queueGeneration` stores the revision of the last queue-key update and fences the in-memory pair.” | “The integer `revision` detects concurrent slot updates. When `updateKeys` changes the usable key or a recovery slot, it saves the new revision as `queueGeneration`. Drain and intake leave that generation unchanged. The journal rejects an in-memory pair from a different owner epoch or key generation.” | Separates the write-revision check from the generation check that rejects an old in-memory pair. |

### Technical text: publication merge

**CLEAN on recheck.** The Asimov review covers the reconciled decision log, PR, report and traceability passages, not the historical text they quote. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. A7 does not apply because there is no dialogue.

| Passage | First pass | Recheck |
| --- | --- | --- |
| Decision and traceability | **CLEAN**: V7 and A8 soft for the fallback description. | **CLEAN**: the text names the stored evidence and specifies which attempt boot can close. |
| PR and report | **CLEAN**: V7 and A8 soft for the scope of recorded counts. | **CLEAN**: the text ties the counts to their revision and distinguishes a native read from a payload parse. |

All unlisted first-pass principles and all applicable principles on recheck (V1–V12, A1–A6 and A8–A10) pass.

| Exact passage | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “If the trace writes fail, try the existing scope fallback and reconcile it at boot.” | V7 Pity the reader; A8 Anticipate Reader Questions | “If the trace writes fail, try saving the reply evidence in the scope store and read it back at boot.” | Names what the fallback saves and what boot recovers. |
| “The same diff of the current files gives **357 hunks across 99 paths**: `home.py` and `menu_service.js` each have one hunk fewer, and `webclient_templates.xml` matches the base again.” | V7 Pity the reader; A8 Anticipate Reader Questions | “The December 27, 2026 menu integration recorded **357 hunks across 99 paths**: `home.py` and `menu_service.js` each had one fewer hunk, and `webclient_templates.xml` matched the base again.” | Ties the count to the menu record without implying the merged tree was recounted. |
| Drain notes · V6 Say what you mean; A1 Plate Glass Clarity (hard) | “Intake does not create a key without a durable wrap.” | “Every accepted change commits with a wrapped queue key.” | States the guarantee at intake commit, not a rule about when a key is created. |
| Drain notes · V6 Say what you mean; A1 Plate Glass Clarity (hard) | “A page can restore the pair from memory in the strict transaction that accepts a new entry.” | “The page can restore the wrapped copy from memory only in the strict transaction that accepts the next change.” | Names what the transaction restores without implying that it can proceed if the usable key is missing. |

The titles for the 15 new or revised Hoot cases below score **CLEAN** for V2 (Do not ramble), V3 (Keep it simple) and V6 (Say what you mean). Each names the condition and expected result without test setup or internal slot names. No prose rewrites were needed.

| Hoot file and case | Exact title |
| --- | --- |
| `offline_journal.test.js` · drain | “A drained journal keeps the active key and mappings for the next protected intake” |
| `offline_journal.test.js` · ending | “An empty journal drops the volatile handoff on logout”; “An empty journal drops the volatile handoff on owner replacement” |
| `offline_journal.test.js` · stale or missing recovery | “Replacing the key fences a warmed peer from restoring its old wrap”; “A missing wrap cannot be restored or replaced while unknown work is present”; “Legacy unwrapped key material does not authorize a new intake” |
| `offline_journal.test.js` · trace cleanup | “Journal preserves the dispatch error when both cleanups fail”; “Journal preserves a declined dispatch when both cleanups fail”; “Journal clears the attempt when cancellation succeeds”; “Journal keeps an attempt when the launch callback throws” |
| `offline_keyed_queue.test.js` · second outage | “An assured page queues through a second outage without storing an idle wrapped copy” |
| `offline_keyed_queue.test.js` · dependent move | “A peer accepts a dependent move after drain: key retained”; “A peer accepts a dependent move after drain: key lost” |
| `crm_offline_operations.test.js` · CRM readiness and replay | “CRM readiness prepares and recovers the queue key without enqueuing work”; “Desktop replay keeps the queue key for the next outage” |

### Prose validation: saved RPC replies

| Text | Class | Verdict | Scorecard |
| --- | --- | --- | --- |
| Shared storage and cold boot decisions, RPC traceability rows, Web change summary and S4 follow-up | Technical | CLEAN | V1–V12, A1–A6 and A8–A10 pass. A7 is not applicable: there is no dialogue. The report separates verified page reuse from the failed timing target. |
| New RPC provenance and cold pipeline test titles | Short-form | CLEAN | V2, V3 and V6 pass. Each title identifies the behavior or input under test. |

### Technical text: pending-preview fixture and P3 selection

**CLEAN.** The scoped Asimov review covers the report's fixture instructions, focused native results, and the two mobile fixture decisions. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. Code and inline code are excluded.

| Text | Scorecard | What the reader can verify |
| --- | --- | --- |
| Eligible-fixture and P3 instructions | V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. | The preview needs only quick create. P3 omits three specific cases, and installing Accounting alone does not decide eligibility. |
| Focused native results | V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. | The report distinguishes the expected preflight failure, the two selected mixed-fixture passes, and the eligible run that completed the preview and settled the create. |
| Phone tour fixture and P3 mobile tour fixture decisions | V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. | The rows explain why refusal is a separate check and why the expanded fixture stays in P3. |
| Pull request hunk trace and comment audit introductions | V1–V12 and A1–A6/A8–A10 pass. A7 does not apply. | That version of the notes named four file rows and two docstring rows that used later line numbers. |

### Technical text: trace, comment audit and S2 retirement proof

| Text | Verdict | Scorecard |
| --- | --- | --- |
| Delivered hunk trace, menu status and comment audit | CLEAN → CLEAN | V6 and A1 were soft in the draft. V1–V12, A1–A6 and A8–A10 pass after the rewrite. |
| S2 retirement proof in the [decision log](offline_decision_log.md) | NEEDS WORK → CLEAN | V7 and A1 were hard violations. The rewrite below was applied. V1–V12, A1–A6 and A8–A10 pass after the rewrite. |

A7 does not apply: no dialogue.

| Exact passage | Principle | Rewrite | Why |
| --- | --- | --- | --- |
| “The harness matches each cache write to its menu request” | V6 Say what you mean; A1 Plate Glass Clarity | “The harness matches the verified menu cache write to the GET that supplied it” | Names the write the probe verifies, not every cache write. |
| “Keep the first recovery's witnesses in the host harness and match them to the earlier batch prefix on the next launch.” | V7 Pity the reader; A1 Plate Glass Clarity | “Keep the first recovery's commit records in the harness. On the second restart, match them to the first 25 entries.” | Names what the harness keeps, which entries it checks and when. |

### Technical text: suite, live and menu results

The Asimov review covers the revised evidence in the report and these notes. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. A7 does not apply. Unlisted principles pass on the first read. V1–V12, A1–A6 and A8–A10 pass after the rewrites.

| Text | Verdict | Scorecard |
| --- | --- | --- |
| Release verdicts, suite counts, cold launch, client migration and shared-device results | CLEAN | Dates and revisions separate new runs from earlier evidence. The text keeps the saved pin results and states what did not run again. |
| Menu cost probe | CLEAN → CLEAN | V6 was soft in the draft. The revision names the browser's check and keeps the measured time separate from parity. |
| Live-run summaries in the report and pull request | CLEAN | The report's historical list excludes the server update. The report and pull request both list it with the later focused runs and claim no full-gate run. |
| S2 send restart and server update in the report | NEEDS WORK → CLEAN | A1 was hard in the send-restart draft. The revision distinguishes the trace from the transaction. V6 was hard in the stale server-update wording. The revised row, closing QA paragraph and measurements separate the 2.84 s, 4.37 s and earlier 12.23 s passes. |
| Combined S2 evidence: verdict row, closing QA paragraph, focused-run setup, and the pull request's run summary | CLEAN | V1–V12, A1–A6 and A8–A10 pass on the first read. The verdict rests on one tested commit, and each timing names its run. |
| S1–S3 release evidence row | NEEDS WORK → CLEAN | V6 was hard in the old server-update sentence. The earlier rewrite linked the server update result to its focused measurements. |

| Exact passage | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “The new menu saved only after the reply proved its owner.” | V6 Say what you mean (soft) | “The browser saved the new menu only after checking the owner proof.” | Names what checks proof before saving. |
| “The stricter check needs a trace that confirms the reply arrived and ended, plus the browser's trusted completion event for each key's strict retirement transaction.” | A1 Plate Glass Clarity (hard) | “For each key, the stricter check needs two things: an ended trace that records the acknowledgement and the browser's trusted completion event for the strict retirement transaction.” | Makes clear that the trace ends and that the browser supplies separate proof of the commit. |
| “It was not rerun.” | V6 Say what you mean (hard) | “The pending server update passed: all 20 original changes applied once in order. The queue settled in 2.84 s against a 336.8 s limit.” | Gives the new result and timing in the evidence column. |
| “earlier pass, not rerun” | V6 Say what you mean (hard) | “later focused pass” | Puts the new result in the heading. The body names the tested commit and keeps the earlier time. |
| “keeps its [earlier S2 pass](offline_report.md#s2-and-s4-focused-measurements)” | V6 Say what you mean (hard) | “The [pending server update](offline_report.md#s2-and-s4-focused-measurements) also passed on the current source: all 20 queued changes applied once in order.” | Linked the reported result to the focused measurements. |

### Final Technical prose: evidence verdicts and read-invalidation mapping

This Asimov review covers the authored [report evidence](offline_report.md#verification-evidence) and the [S12](offline_traceability.md#source--target) and [B20](offline_traceability.md#shared-browser-stores-and-worker-caches) rows. It gives V2, V3, V6 and V7 the most weight and V1 and V5 less. Code, inline code, attributed quotes and this review record are excluded. Blog rules do not apply to release documentation.

| Technical piece | First pass | Final read |
| --- | --- | --- |
| Report evidence: verdicts, run records and supporting counts | **NEEDS WORK**: four soft ratings, no hard violations. | **CLEAN**: no violations. |
| Traceability S12 and B20: source, key, event and scope | **CLEAN**: one soft rating in S12, none in B20. | **CLEAN**: S12 retains the soft point below; B20 passes. Neither row required a change to its implementation wording. |

| Principle | Report first → final | S12/B20 first → final | Basis on the final read |
| --- | --- | --- | --- |
| V1 · Find a subject you care about | Pass | Pass | Names the evidence gaps directly. |
| V2 · Do not ramble | Soft → Pass | Pass | Gives the coverage gap once before the diagnostic counts. |
| V3 · Keep it simple | Soft → Pass | Pass | Names the missing run facts in one list; the mapping uses exact notice forms. |
| V4 · Have the guts to cut | Pass | Pass | Keeps counts and qualifiers that change how to read a result. |
| V5 · Sound like yourself | Pass | Pass | Uses engineering terms for concrete behavior, not sales language. |
| V6 · Say what you mean | Pass | S12 soft; B20 pass | Verdicts say what the records prove; S12's shorthand still needs its linked context. |
| V7 · Pity the reader | Pass | Pass | Links each affected result to its run notes and both mapping entries to the implementation. |
| V8 · Start close to the end | Pass | Pass | Leads with the release outcome and puts the exact key at the start of B20. |
| V9 · The Dignity Test | Pass | Pass | Describes the rep's actions without blaming them for gaps in a test or cache. |
| V10 · The Indifference Detector | Pass | Pass | Headings, rows and links make the evidence and mapping easy to find. |
| V11 · The Indianapolis Test | Pass | Pass | Uses direct sentences around the necessary test IDs and storage terms. |
| V12 · Humor as Trust Signal | Pass | Pass | The record earns trust by naming limits plainly; it does not need a joke. |
| A1 · Plate Glass Clarity | Pass | Pass | A reported historical pass is not the evidence verdict; the mapping distinguishes three notice forms. |
| A2 · Short Words, Simple Structures | Soft → Pass | Pass | Separates missing facts from replay totals and the gate outcome. |
| A3 · Logical Sequence | Pass | Pass | Gives the verdict key before results and the notice send path before the receive checks. |
| A4 · Ideas Carry the Weight | Pass | Pass | Counts, conditions and effects do the work. |
| A5 · Conversational Informality | Pass | Pass | Says what ran and what the CRM tab does without a formal preamble. |
| A6 · No Ornamental Language | Pass | Pass | Uses literal descriptions; storage and test terms carry technical meaning. |
| A7 · Functional Dialogue | Not applicable | Not applicable | Neither piece contains dialogue. |
| A8 · Anticipate Reader Questions | Pass | Pass | Explains why other counts do not establish a verdict and why the listener ignores deletion events. |
| A9 · Efficiency Over Polish | Soft → Pass | Pass | States the gesture gap before the diagnostic, without a second explanation. |
| A10 · Respect the Reader's Intelligence | Pass | Pass | Gives the limits and exact tokens without restating Odoo or browser basics. |

| Exact first-pass passage | Principle and rating | Rewrite | Why |
| --- | --- | --- | --- |
| “The mounted model and the online control sent two different stages through `web_save_multi`. The shared-stage drag used `web_save`. Neither substitutes for the required gesture in the eight V7 trials or the mixed I9 batch. The [earlier I9 diagnostic](offline_pull_request.md#earlier-browser-follow-up), marked `P` above, retired 20 entries from 19 variants in order in 2.73 s after the last restore (51.78 s limit). The dependent move used the new lead ID. The run recorded one priority webhook and three enrichment triggers. That batch does not qualify for I9 because it used the model call in place of the gesture.” | V2 Do not ramble and A9 Efficiency Over Polish (soft) | Applied: “The eight V7 trials and the mixed I9 batch did not exercise the required gesture. The mounted model and online control sent two different stages through `web_save_multi`. The shared-stage drag used `web_save`; the I9 batch used the model call.” Then: “The [earlier I9 diagnostic](offline_pull_request.md#earlier-browser-follow-up), marked `P` above, retired 20 entries from 19 variants in order. It took 2.73 s after the last restore (51.78 s limit). The dependent move used the new lead ID. The run recorded one priority webhook and three enrichment triggers.” | Leads with the coverage gap and keeps the diagnostic counts without restating why they do not clear I9. |
| “The earlier matrix does not name the candidate revision, exact setup or command, or give per-check case and assertion counts.” | V3 Keep it simple and A2 Short Words, Simple Structures (soft) | Applied: “The earlier matrix lacks the tested revision, exact setup, command, and per-check case and assertion counts.” | One verb introduces all the missing facts. |
| “The read paths fence stale work before cleanup; the write journal is not a read cache.” | V6 Say what you mean (soft, S12) | Suggested, not applied: “CRM invalidates stale reads before cleanup; the write journal stays separate.” | Names the actor and action; the linked B20 row already makes the original precise enough to keep. |

### Technical text: closing F1–F11 evidence

Class: Technical. This Asimov review covers the revised openings, release and run evidence, limits, and inventory prose in the two documents. First verdict: **NEEDS WORK** (one hard and three soft ratings). Final verdict after one revision: **CLEAN** (no violations).

| Principle | First pass | Final pass |
| --- | --- | --- |
| V1, V2, V4, V5, V7–V12 | Pass | Pass |
| V3 · Keep it simple | Soft | Pass |
| V6 · Say what you mean | Hard | Pass |
| A1, A3–A6, A9–A10 | Pass | Pass |
| A2 · Short Words, Simple Structures | Soft | Pass |
| A7 · Functional Dialogue | Not applicable: no dialogue | Not applicable |
| A8 · Anticipate Reader Questions | Soft | Pass |

| Exact first-pass passage | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “A private driver completed the ordered execution of the checks by calling `run_further` once; this invocation did not constitute a run of the release gate.” | V3 Keep it simple and A2 Short Words, Simple Structures (soft) | “A private driver called `run_further` once to run the checks in order. This was not the release gate.” | Two short sentences say what ran and what did not. |
| “The refused controls had no effect, and the held read showed a reason and Back before the proxy forwarded it.” | A8 Anticipate Reader Questions (soft) | “The refused controls had no effect, and the held read showed an explanation before the proxy forwarded it.” | The closing QA summary supports the explanation and its timing; the explicit Back observation stays with its historical run. |
| “The guard allowed no early effect or unkeyed fallback, and the same key later applied.” | V6 Say what you mean (hard) | “The pending work had no early effect and never fell back to an unkeyed route; it later applied with the same key.” | The observation concerns the work and its route, not a decision by the guard to send it. |

### Technical text: gate scenario decisions

**GS-V02 · Rule 3.** Asimov review of seven decision rows and the focused evidence in `offline_report.md`. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. Code, inline code and attributed quotes are excluded. A7 does not apply because the text has no dialogue. All applicable first-pass principles pass except those listed.

| Decision | First pass | Final verdict | V1–V12 | A1–A10 | What the review checked |
| --- | --- | --- | --- | --- | --- |
| V7 and mixed I9 qualification | **CLEAN**; V6 and A1 soft | **CLEAN** | All pass | A1–A6 and A8–A10 pass; A7 n/a | Separates required actions from diagnostics and says why the runs fail. |
| P1 phone login target | **CLEAN** | **CLEAN** | All pass | A1–A6 and A8–A10 pass; A7 n/a | Explains why the Search button has a layout box but cannot receive a tap. |
| S4 responsiveness | **NEEDS WORK**; V3, V6, A1 and A2 soft | **CLEAN** | All pass | A1–A6 and A8–A10 pass; A7 n/a | Separates setup from replay and a confirmed timing failure from incomplete attribution. |
| S4 weak and flapping batch setup | **CLEAN** | **CLEAN** | All pass | A1–A6 and A8–A10 pass; A7 n/a | Explains why later edits use a healthy link and which measures use the declared profile. |
| S4 waiting label | **CLEAN** | **CLEAN** | All pass | A1–A6 and A8–A10 pass; A7 n/a | Defines both ends of the sample and keeps readiness outside the timer. |
| F10 transition evidence | **CLEAN** | **CLEAN** | All pass | A1–A6 and A8–A10 pass; A7 n/a | Separates readiness, intake and rendering without treating bundle selection as proof of dark mode. |
| P1 phone guard actions | **CLEAN** | **CLEAN** | All pass | A1–A6 and A8–A10 pass; A7 n/a | Names the two saves and states what the results cannot cover. |
| Focused phone, S4 and F10 evidence | **CLEAN** | **CLEAN** | All pass | A1–A6 and A8–A10 pass; A7 n/a | Distinguishes measured results, missing proof and the earlier release verdicts. |

| Decision and principle | Exact draft passage | Applied rewrite | Why |
| --- | --- | --- | --- |
| V7 and mixed I9 · V6 Say what you mean; A1 Plate Glass Clarity (soft) | “Keep all eight V7 phone cases and mixed I9 required and failed when evaluated.” | “Keep all eight V7 phone cases and the I9 mixed batch required. Without a drag that assigns different stages, they fail when run.” | Distinguishes mandatory coverage from the missing gesture that causes the failures. |
| S4 responsiveness · V3 Keep it simple; A2 Short Words, Simple Structures (soft) | “Fence guarded writes until the replay cut. Reset every transport copy of the first logical RPC so Chrome reports the loss. Hold distinct CRM retries so the test does not keep forcing revalidation.” | “Until the replay cut, block guarded writes: reset all copies of the first request so Chrome sees the loss, and hold later CRM retries to avoid repeated revalidation.” | Shows that resetting the first request and holding later retries are two parts of the same write block. |
| S4 responsiveness · V6 Say what you mean; A1 Plate Glass Clarity (soft) | “A confirmed CRM-offline task can fail the ceiling even if Chrome cannot attribute other tasks. A partial maximum at or below the ceiling is unverified, not a pass.” | “A confirmed CRM offline task over 200 ms fails. With incomplete attribution, a reading of 200 ms or less is unverified.” | States what the confirmed task can prove and why a lower reading cannot prove a pass. |

### Technical text: boot and board speed

The [closing diagnostics](offline_report.md#boot-and-board-speed-closing-diagnostics) record the cold-cut timing miss, three paired desktop samples, the board interaction checks and the selected Hoot results. They leave the historical release verdicts unchanged.

The technical review uses the Asimov lens. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. A7 does not apply because there is no dialogue. The review skips code (including inline code), attributed quotations and the scorecard itself.

| Text | Verdict | Scorecard |
| --- | --- | --- |
| Healthy client binding, Idle Kanban overlays and Loaded Kanban records in the [decision log](offline_decision_log.md) | **CLEAN** | V1–V12, A1–A6 and A8–A10 pass. The rows name the proof, the work skipped and the conditions that still require it. |
| Offline boot reads in the decision log | **CLEAN** | V6 and A1 are soft; V1–V5, V7–V12, A2–A6 and A8–A10 pass. The row keeps the boot checks and the timing target in force. |
| Cold pipeline disk reads and Cold route viewport changes in the decision log | **CLEAN** | V1–V12, A1–A6 and A8–A10 pass. These rows distinguish the view reread from the page handoff and explain which viewport takes precedence. |
| Closing diagnostics in the release report | **CLEAN** | V1–V12, A1–A6 and A8–A10 pass. The cold result gives its target, the desktop table names each endpoint, and the Hoot counts stay separate from the release suite. |
| Closing diagnostics summary in this pull request | **CLEAN** | V1–V12, A1–A6 and A8–A10 pass. The summary points to the measurements without giving them a release verdict. |

| Exact passage | Principle | Suggested rewrite | Why |
| --- | --- | --- | --- |
| “Read independent safeguards and saved inputs concurrently.” | V6 Say what you mean; A1 Plate Glass Clarity (soft) | “Run independent boot checks alongside saved-data reads.” | Names the checks as work the client runs, not data it reads. |

### Technical text: gate decisions and asset drift

**NEEDS WORK → CLEAN.** Asimov review of four decision-log rows and the PR’s inherited asset disposition found one hard and four soft violations on the first read and none after revision. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. Inline code and attributed quotes are excluded. On each row, V1–V12, A1–A6 and A8–A10 pass except as noted on the first read. A7 does not apply: there is no dialogue. These are prose verdicts, not release verdicts.

| Text | Verdict: first → final | First-read exceptions | What the final text makes clear |
| --- | --- | --- | --- |
| P1 deployment clock | CLEAN → CLEAN | V7 soft | The clock aligns Settings menu timestamps at seed upgrade; P2 and browser timing keep their normal clocks. |
| P1 capture raster | CLEAN → CLEAN | V3 soft | Full raster applies to the three desktop captures, not timing samples or phone probes; the pinned mask still governs. |
| P1 SQL log scope | NEEDS WORK → CLEAN | A1 hard | The filter uses the fixture server's start time and exact database, application and user fields. |
| P2 timezone order | CLEAN → CLEAN | V3 and A1 soft | One recorded seed covers fixture creation and each upgrade run; selection-order changes still fail. |
| Inherited asset drift in P1 | CLEAN | None; no rewrite | Minimal Change declines unrelated source edits; the gate still checks the exact pin and reports unexplained differences. |

| Text | Principle | Exact passage | Applied rewrite | Why |
| --- | --- | --- | --- | --- |
| P1 deployment clock | V7 Pity the reader (soft) | “Both upgrades can stamp a row before Chrome opens it.” | “Either upgrade can timestamp the Settings menu row before Chrome opens Settings.” | The rewrite names the row that gets a timestamp and the screen Chrome opens. |
| P1 capture raster | V3 Keep it simple (soft) | “Disable partial raster in all three desktop capture arms, as in F10.” | “Use F10's full raster for all three desktop captures.” | The rewrite names the rendering mode and the captures that use it without comparison jargon. |
| P1 SQL log scope | A1 Plate Glass Clarity (hard) | “Read the configured PostgreSQL prefix in database, application, user order. Match all three values exactly and read only from the target's start time.” | “Read PostgreSQL logs from the fixture server's recorded start. Match the configured prefix: exact database, application and user, in order.” | The rewrite distinguishes the log's time cutoff from the exact fields and order the filter requires. |
| P2 timezone order | V3 Keep it simple (soft) | “Use and record the same Python hash seed for fixture creation and all upgrade arms.” | “Set and record one Python hash seed for fixture creation and upgrades.” | The rewrite uses ordinary words to show that fixture creation and every upgrade share one seed. |
| P2 timezone order | A1 Plate Glass Clarity (soft) | “Change the product sort or mask selection sequences.” | “Change Odoo's sort or mask selection order.” | The rewrite names the order that would be masked rather than leaving “sequences” open to a database reading. |

### Technical text: merged menu, suite and scope evidence

This historical Asimov review predates [native menu persistence](offline_report.md#scoped-menu-reply-evidence). It covers text from the chatter, guard, recovery and gate merge. In this PR it covers the scope, first-start menu request count, controller restoration, menu hunks and traces, and the P3 summary. In the report it covers menu evidence, suite records and device limits. It also covers traceability rows S04 and B04.

V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. A7 does not apply. On the final read, V1–V12, A1–A6 and A8–A10 passed for every item.

| Text | First pass | Final verdict |
| --- | --- | --- |
| Current scope, MENU rows, hunk rows and trace introductions | **CLEAN** | **CLEAN** |
| Report, menu evidence | **NEEDS WORK**: V6 hard | **CLEAN** |
| Report and PR, CRM suite results | **NEEDS WORK**: A8 hard | **CLEAN** |
| Traceability rows S04 and B04 | **CLEAN** | **CLEAN** |

| Exact passage | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “A fresh healthy desktop session sends no readiness request, so it saves no menus for an offline cold launch.” | V6 Say what you mean (hard) | “A healthy desktop start does not request them, so a fresh profile has no saved menus for an offline cold launch.” | The limit is that this start does not ask for menus, not that desktop never contacts the readiness route. |
| “CRM reported no failures or errors, both CRM Hoot presets passed, and the Hoot suite check passed.” | A8 Anticipate Reader Questions (hard) | “With auto-installs, the CRM run failed 11 test methods because the guard now refuses protected writes when `sms` is installed. The same server and tour tests had no failures without auto-installs.” | Gives the current result, its cause and the installation it depends on. |

### Technical prose: December 28 release record

**CLEAN.** The Asimov review covers the changed technical text in all four documents: SMS eligibility and the declined blanket refusal, native menu persistence and its limits, the quick-create flash, suite and live results, and the source tables. Earlier reviews retain the copies and runs they describe. No dashboard text changed.

| Principles | Final verdict | Check |
| --- | --- | --- |
| V2, V3, V6, V7 | Pass | The decision rows name the action, the alternative and the risk. The report gives results before limits and says which run produced each result. |
| V1, V4, V5, V8–V12 | Pass | The opening states the release block. The remaining text uses concrete verbs and omits process detail. |
| A1–A6, A8–A10 | Pass | The write boundary, snapshot precedence and evidence scope are explicit. The tables keep earlier failures separate from the focused passes. |
| A7 | Not applicable | No dialogue. |

| Earlier text | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “The save succeeded, but its pending card stayed on the board.” | V6 Say what you mean (hard; NEEDS WORK before revision) | “The save succeeded. The trace shows the pending card for about 2–3 ms after settlement (`quick-create-timing.log`).” | Gives the measured duration and distinguishes a brief flash from a card that remains. |

### Technical text: closing inventories and lineage

**NEEDS WORK → CLEAN.** The Asimov review covers the changed text about file inventories, delivery lineage, the test freeze, the staged stop and the input guards. Earlier reviews still describe their own versions.

| Principles | Final verdict | Check |
| --- | --- | --- |
| V2, V3, V6, V7 | Pass | The prose names the comparison before giving its count. Separate tables distinguish feature changes from upstream restorations. |
| V1, V4, V5, V8–V12 | Pass | The text states the release limits directly and names who must act next. |
| A1–A6, A8–A10 | Pass | The path reasons, ancestry stop and guard counts each identify their evidence. No diagnostic is presented as a release pass. |
| A7 | Not applicable | No dialogue. |

| Earlier text | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “The table lists the Web feature changes.” | V7 Pity the reader; A8 Anticipate Reader Questions (hard) | “The Web count includes 17 feature paths and two restorations that match the pin.” | Explains why the feature table alone cannot account for all 19 paths. |
| “Neither release condition is met.” | V6 Say what you mean (hard) | “The pin is not an ancestor of the assigned branch. The [88-path comparison](offline_pull_request.md#current-feature-scope-and-index-history) includes all 86 planned paths and two Web restorations; it does not prove the exact release file set.” | Names both unmet conditions and distinguishes the assigned-base count from release proof. |
| “The staged checker flagged no over-limit input guard.” | V6 Say what you mean; A8 Anticipate Reader Questions (hard) | “The earlier check against the assigned base found 23 JavaScript functions with guards of 11 to 17 lines and one whitespace-churn hunk in `service_worker.js`. Both findings were repaired without changing behavior. The current base-relative rerun finds neither.” | Corrects the earlier claim and identifies which comparison produced the clean counts. |

Copies containing these changes: report blob `de7d9be5328055d91bc52be0120a70663b4a6d91` and pull request narrative blob `573f93cd3c5af9fa6f99dc59db854831187bb20e`.

### Technical text: closing trace and ranges

**CLEAN.** The Asimov review covers only the changed trace and comment wording, source and document locators, and strict-format notes. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less.

| Principles | Verdict | Check |
| --- | --- | --- |
| V2, V3, V6, V7 | Pass | The totals distinguish added and modified files. The formatting notes distinguish diagnostics on changed and unchanged lines. |
| V1, V4, V5, V8–V12 | Pass | The prose names what each changed hook does without repeating source syntax or restating release results. |
| A1–A6, A8–A10 | Pass | The source ranges lead to the named hooks, blocks and suites. The blob record identifies the narrative separately from its scores. |
| A7 | Not applicable | No dialogue. |

### Technical text: source volume record and design rows

**CLEAN.** The Asimov review covers the source volume record and design rows. The final review also covers the December 29 evidence, release dispositions, lineage wording and updated decision and trace rows. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. No violations remain in the revised text.

| Principles | Verdict | Check |
| --- | --- | --- |
| V2, V3, V6, V7 | Pass | Current evidence leads with the verdict. The tables keep missing observations separate from failures. P1 separates matching screenshots from the request, storage, SQL and timing failures. |
| V1, V4, V5, V8–V12 | Pass | The prose separates product behavior, fixture behavior and release evidence. |
| A1–A6, A8–A10 | Pass | The rows name the branch check, state what disqualified the dark samples and explain the weak-link limit. The suite figures do not stand in for P3. |
| A7 | Not applicable | No dialogue. |

The December 29 draft scored **CLEAN** with two soft findings. The P1 draft scored **CLEAN** with one soft finding. Unlisted principles passed. All three rewrites passed on reread.

| Draft | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “Of 204 cells, 193 passed, 9 failed, 0 were not run, and 2 were inapplicable.” | A2 · Short Words, Simple Structures | “The 204 cells break down as 193 passed, 9 failed, 0 not run and 2 inapplicable.” | Gives each count the same form for easier scanning. |
| “The two V7 cells failed for lack of the required gesture, not for loss on restart.” | A8 · Anticipate Reader Questions | “The two V7 cells lacked the required gesture; they did not reach replay.” | Says why these cases provide no restart evidence. |
| “No pixel differed in all 42 steps of either configuration.” | V6 · Say what you mean | “Rendering matched in all 42 steps of both configurations. Not one unmasked pixel differed.” | Makes clear that every step matched, not just that no pixel differed at every step. |

#### Storage lifecycle prose recheck

**CLEAN as written for both documents:** zero hard and two soft violations in each. This Rule 3 technical Asimov review covers only “Target many2x action clears,” “Retired read rows” and “Logout and boot cleanup” in the [decision log](offline_decision_log.md), and B01 and B02 in the [traceability matrix](offline_traceability.md#shared-browser-stores-and-worker-caches). V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. Inline code and attributed quotes were not scored. The suggested rewrites were not applied.

| Principles | Decision rows | Traceability rows |
| --- | --- | --- |
| V2 | Pass: separates each decision from its alternatives and risks. | Pass: separates keys from read and cleanup rules. |
| V3 | Pass | Soft in B01; otherwise pass. |
| V6 | Soft in Retired read rows; otherwise pass. | Pass |
| V7 | Soft in Logout and boot cleanup; otherwise pass. | Soft in B02; otherwise pass. |
| V1, V4, V5, V8–V12 | Pass | Pass |
| A1–A6, A8–A10 | Pass: names what stays in place and what can still cost storage work. | Pass: maps the old sources to the new keys and distinguishes row cleanup from a database reset. |
| A7 | Not applicable: no dialogue. | Not applicable: no dialogue. |

| Row | Exact passage | Principle | Suggested rewrite | Why |
| --- | --- | --- | --- | --- |
| Retired read rows | “Row ranges keep legacy work available and other epochs unread.” | V6 · Say what you mean (soft) | “Range deletes preserve the legacy queue without reading other epochs.” | Names the operation and the queue it leaves intact. |
| Logout and boot cleanup | “Skip a menu probe when native discovery shows the database is absent, and clear only nonempty stores at initialization.” | V7 · Pity the reader (soft) | “Skip the menu probe if the browser's database list lacks the cache. At initialization, clear only nonempty stores.” | Explains what discovery checks and separates it from initialization. |
| B01 | “Hydration reads keys only in the active epoch and skips malformed visit keys.” | V3 · Keep it simple (soft) | “Restoring visits reads only active-epoch keys and skips malformed ones.” | Names what is restored without repeating “keys.” |
| B02 | “A named action-cache clear with a bound owner deletes the active epoch's rows and clears legacy tables.” | V7 · Pity the reader (soft) | “With a bound owner, clearing `/web/action/load` deletes active-epoch rows and clears legacy choice tables.” | Identifies the named cache-clear event and the tables it clears. |

Reviewed row blobs: decision log `b9e646eba60e08931722efb95be3c089c78bed52`; traceability matrix `ede2a5b32c0d8af3d7eb0717c5649dab174de737`. Each blob hashes only the named rows in file order, with a line feed after each.

Preceding review snapshots: report `83bc88111bd1e91110134bea30048423fb35b649`, decision log `c107556d6a46dfab46c0ac0c783a5e0a2cb8868f`, traceability matrix `c28168393dbd8010e35befbb8891eeac75b0803a`, and unchanged dashboard `aa6086ba8ea7dfe01cf19b4a9e55641110a65902`. The pull request narrative spans lines 1–1014, before `## Prose validation` at line 1015. Its blob is `f2619c11673fb08a8e233b916558ed4a44ba82bf`.

### Technical text: lead-opening delivery

**CLEAN.** This Asimov review covers the [lead-opening trace and diagnostics](#lead-opening-checkpoint-hunk-trace), the technical inventory pointer and four decision-log rows.

The trace's working-tree command was for the pre-merge checkout. To reproduce its 42 hunks, compare the earlier lead-opening base with its commit:

```sh
git diff --unified=0 \
    a8e642f2d93daed640c9156aa3df84e5b9957fc9 \
    99c82b58b189a6d620673d1c9899cf866fc4b631 -- \
    addons/crm/static/src addons/crm/static/tests addons/crm/doc/offline_decision_log.md
```

`git rev-parse 99c82b58b189a6d620673d1c9899cf866fc4b631:addons/crm/doc/offline_decision_log.md` returns the reviewed blob `5ec4b132d56db9fa2b791ae4445a4384852c1fcd`. The line numbers are historical offsets in that blob, not in the merged decision log. Lines 45–47 cover Form read work, Opening a saved Pipeline card and Healthy desktop request order. Line 505 covers Saved chatter eligibility. The preceding review's `c107556d6a46dfab46c0ac0c783a5e0a2cb8868f` identifies the unit-start copy. Earlier document blobs and scores remain as recorded.

The review gives V2, V3, V6 and V7 the most weight and V1 and V5 less. Code, inline code, attributed quotes and this scorecard are excluded. No violations or rewrites.

| Principle | Verdict | Check |
| --- | --- | --- |
| A1 · Plate Glass Clarity | Pass | Each hunk row names what changed at its integration point. |
| A2 · Short Words, Simple Structures | Pass | The timing note separates cut, flapping and weak results. |
| A3 · Logical Sequence | Pass | The trace names the base before the ranges and reports diagnostics after the changes they cover. |
| A4 · Ideas Carry the Weight | Pass | The decision rows name alternatives and trade-offs. |
| A5 · Conversational Informality | Pass | The trace uses direct verbs for the reads and checks. |
| A6 · No Ornamental Language | Pass | The text describes what each load reads or shows without figurative language. |
| A7 · Functional Dialogue | Not applicable | There is no dialogue. |
| A8 · Anticipate Reader Questions | Pass | Each diagnostic names its setup and says what it cannot prove. |
| A9 · Efficiency Over Polish | Pass | The delta lists each hunk once and keeps rationale in the decision log. |
| A10 · Respect the Reader's Intelligence | Pass | The text distinguishes the old and current review copies without retelling the release history. |
| V2, V3, V6, V7 | Pass | The text separates the controlled race from the performance measurements and states which requirements remain open. |
| V1, V4, V5, V8–V12 | Pass | The trace leads with the scoped result and leaves earlier records intact. |

**Short-form · CLEAN.** The new Chatter, Search and Status Hoot titles and case labels pass V2, V3 and V6. They name the preview, missing snapshot or retired load under test. The source changes add no user-facing copy.

### Technical text: closing verdicts and native menu lineage

**NEEDS WORK → CLEAN.** This review covers the revised release evidence, menu history, delivery inventory, and menu rows in the traceability matrix and decision log. It does not change a test verdict or rescore earlier snapshots. Technical prose uses the Asimov rubric, with V2, V3, V6 and V7 weighted highest. The retained stock error is not new copy; the saved-menus diagnostic passes short-form V2, V3 and V6.

| Principles | Final score | Basis |
| --- | --- | --- |
| V2, V3, V6, V7; A1–A3, A8–A10 | Pass | Each check names its run. The menu rows separate live JSON, the tab's owner epoch and the authenticated snapshot. |
| V1, V4, V5, V8–V12; A4–A6 | Pass | The notes lead with the release verdict and preserve earlier observations without giving them a new verdict. |
| A7 | Not applicable | No dialogue. |

The first read found the following issues. Unlisted principles passed. No issues remain in the revised passages.

| Draft | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “In the earlier I9 run, 20 entries from 19 variants retired in order within 2.73 seconds of the last restore, against a 51.78-second limit.” | A8 · Anticipate Reader Questions (soft) | “The earlier I9 diagnostic used a model call in place of the required drag. It retired 20 entries from 19 variants in order within 2.73 seconds of the last restore, against a 51.78-second limit.” | Explains why the earlier result does not satisfy the acceptance condition. |
| “Without a verified saved menu or a proved reply, the scoped path cannot publish a menu.” | V6 · Say what you mean (hard) | “Without a verified saved menu, the scoped path can show the native GET's JSON only while the captured owner epoch is active. An authenticated readiness snapshot can supply the saved row but does not publish menus directly.” | Names the authority for live publication and the distinct source of the snapshot. |

### Technical text: run setup, S2 evidence and menu lineage

**NEEDS WORK → CLEAN.** Scope: the December 29 setup note, the December 27 S2 note and the reciprocal menu rows. For technical text, V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less.

| Principles | Final score | Basis |
| --- | --- | --- |
| V2, V3, V6, V7; A1–A3, A8–A10 | Pass | The report separates known results from code settings and leads with what a rerun must capture. The matrix names both inputs to the saved menu row. |
| V1, V4, V5, V8–V12; A4–A6 | Pass | The S2 note keeps the measurements and points to the current verdict. The setup table groups checks that use the same fixture. |
| A7 | Not applicable | No dialogue. |

| Earlier passage | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “To fill these gaps, retrieve the driver and launch records” | V7 · Pity the reader (hard) | “The December 29 run outputs were not kept, and the fixture databases were dropped. The exact driver, commands, database names, installed module lists and effective server options cannot be recovered. A rerun is needed to record those details.” | Tells readers what is missing and what can be recorded on a new run. |
| “in the checkpoint archive” | V7 · Pity the reader (hard) | “QA stopped the gate after the secondary checks. The December 29 result supplied the verdict at that point.” | Drops the inaccessible citation and keeps the usable reference. |
| “**New** owner authority and boot pointer, `J04`; key slots, `J05`; notification pulse, `B14`; worker retirement marker, `B15`; redirect fence and later shell proof, `B18`.” | A8 · Anticipate Reader Questions (soft) | “For the menu cache (`B04`), the shell supplies the database and user for the key, and the active owner record (`J04`) supplies the epoch stamp.” | Names the two inputs where readers look for the owner's downstream uses. |

### Technical text: earlier findings and F11 evidence

**NEEDS WORK → CLEAN.** Scope: the earlier dispositions table and its introduction, the review decline and the F11 note. For technical text, V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less.

| Principles | Final score | Basis |
| --- | --- | --- |
| V2, V3, V6, V7; A1–A3, A8–A10 | Pass | The labels name each issue and its source. The F11 note says which files are not in the repository. |
| V1, V4, V5, V8–V12; A4–A6 | Pass | The edits keep the evidence and decisions intact. |
| A7 | Not applicable | No dialogue. |

| Earlier passage | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “relative to the checkpoint's review and QA archive” | V7 · Pity the reader (hard) | “The first column names each issue and who raised it.” Example: “QA · Activity summary and chatter error disclosure” | Readers can identify each issue without opening a separate report. |
| “The run record is” | V7 · Pity the reader (hard) | “QA recorded this local F11 observability run. The table names its private output files, which are not in this repository.” | Readers know the filenames describe outputs they cannot open here. |
| “Review declined rewriting the shared translation refresh or suppressing its exceptions globally” | V7 · Pity the reader (hard) | “Review declined rewriting the shared translation refresh or suppressing its exceptions globally; Rule 5 preserves those paths.” | The sentence keeps the decision and its basis without pointing to an unavailable report. |

### Technical text: delivered source inventories

**CLEAN → CLEAN.** The review covers the revised hunk and file purposes, comment dispositions, source and operator references, suite results and cold-start attribution. The earlier prose left one soft ambiguity. The rewrite passes on reread. Code, attributed text and this scorecard are excluded.

| Principles | Final verdict | Check |
| --- | --- | --- |
| V2, V3, V6, V7 | Pass | The prose leads with the scope or result and names the code, the evidence and the timer boundary. |
| V1, V4, V5, V8–V12 | Pass | Each row says what its change does. The text does not repeat release verdicts or turn a diagnostic into a pass. |
| A1–A6, A8–A10 | Pass | Current locators and historical measurements stay distinct. The benchmark costs are not subtracted from earlier samples. |
| A7 | Not applicable | No dialogue. |

| Earlier passage | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “The target is under 2,000 ms. The proxy was cut for each sample; this was not a full S4 or release-gate run.” | A8 · Anticipate Reader Questions (soft) | “The overhead figures come from separate comparisons; they do not give a corrected time for the earlier samples.” | Prevents readers from subtracting measurements from unrelated launches. |

### Final document prose inventory

Ranges are inclusive. `suite_report.py` extracts the text counts. The Git blob IDs identify exactly those bytes. The PR hashes only its narrative through the blank line before `## Prose validation`, so the digest excludes its own row and the validator record.

| Document | Lines | Git blob ID | Text locations |
| --- | --- | --- | ---: |
| `offline_report.md` | 1–1169 | `62fe1ff42a42ba1ae2b3446d82fd04a87e1f2cc7` | 2,019 |
| `offline_decision_log.md` | 1–554 | `6d85d0befde65d32e9205ada80c7c36205543afb` | 2,747 |
| `offline_traceability.md` | 1–226 | `d9f1a755abce4d8542088c3670a91298b8b3b84f` | 328 |
| `offline_pull_request.md` | 1–1105 | `5ca2172e8e6e716af90fe74e454572e116ab4d2a` | 2,499 |
| `offline_dashboard.json` | 1–216 | `aa6086ba8ea7dfe01cf19b4a9e55641110a65902` | 20 |

### Technical text: December 31 evidence and inventories

Asimov review of the changed Markdown in all four documents. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. Inline code and attributed quotes are excluded. The [inventory above](#final-document-prose-inventory) identifies the final text.

| Text | Verdict | Principle scorecard |
| --- | --- | --- |
| Release report | **CLEAN → CLEAN** | A8 was soft in the draft. In the revision, V1–V12, A1–A6 and A8–A10 pass. The report states the gate result before the setup and names the missing phone costs. |
| Pull request notes | **CLEAN** | V1–V12, A1–A6 and A8–A10 pass. The inventory names symbols and what their changes prove. Gate and standalone verdicts stay separate. |
| Decision log | **CLEAN** | V1–V12, A1–A6 and A8–A10 pass. The rows separate alternatives, reasons, risks and deviations. |
| Traceability verification references | **CLEAN** | V1–V12, A1–A6 and A8–A10 pass. Links identify the run without changing the persistence mapping. |

A7 does not apply: there is no dialogue.

| Draft passage | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “A result still outside that resolution after the follow-up is unverified.” | A8 · Anticipate Reader Questions (soft) | “If the follow-up is still inconclusive, the result is unverified.” | Keeps failed positive intervals separate from inconclusive results. |

The two new desktop test-title variants name the network and disk cases. The new metrics diagnostics identify missing or unexpected series and show actual and expected values when a series differs. Both are short-form **CLEAN**: V2, V3 and V6 pass. The three unresolved extractor locators forward runtime values, not new prose: `observability_check.py:881` forwards a filename and log error; `scenarios.py:360` forwards a reason or exception type; `scenarios.py:1998` joins existing failure reasons.

### Technical text: menu attribution and chatter fixture addendum

**CLEAN as written.** This Asimov review (Rule 3) covers only the Menu write attribution and Checkpoint B chatter profiles rows in `offline_decision_log.md`. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. Inline code and attributed quotes are excluded. A7 (Functional Dialogue) does not apply to either row. These prose verdicts do not change the source volume and design review or the gate results.

Reviewed version: Git blob ID `c965b1defeda0a2ec80563e2971e55e67beb1d5e` for the two complete Markdown rows in the order named above, with a line feed after each and no other text.

| Decision row | Verdict | Scorecard | Editorial check |
| --- | --- | --- | --- |
| Menu write attribution | **CLEAN**: 0 hard, 0 soft | V1–V12, A1–A6 and A8–A10 pass. | The row distinguishes the two reply sources and says when a write remains unproved. |
| Checkpoint B chatter profiles | **CLEAN**: 0 hard, 1 soft | V1–V6, V8–V12, A1–A6 and A8–A10 pass. V7 is soft. | The row distinguishes refusal from a committed write and limits the success claim to the isolated fixture. |

**V7 (Pity the reader), soft:** “Check the SMS refusal on the mixed fixture and prove that text notes and feedback commit once on the isolated fixture.” Suggested rewrite, not applied: “Verify that the mixed fixture rejects an SMS note. On the isolated fixture, verify one commit each for a text note and activity feedback.” The rewrite names the refused operation and the kind of feedback without relying on the preceding row.

### Technical text: Cold-stage benchmark follow-up

The Asimov review covers only the [report follow-up](offline_report.md#cold-stage-benchmark-follow-up) and [PR follow-up](#cold-stage-benchmark-follow-up). The earlier blob inventory does not include these additions. V2, V3, V6 and V7 carry the most weight; V1 and V5 carry less. Code and quoted text are excluded.

| Text | Verdict | Principle scorecard |
| --- | --- | --- |
| Report follow-up | **CLEAN → CLEAN** | V3 and A2 were soft in the draft. Both pass after the rewrite below. V2 gives the verdict first; V6 names when each timer starts; V7 separates preset names from the link used. V1, V5 and all other applicable principles pass. |
| PR follow-up | **CLEAN** | V2 states what remains open; V3 keeps the source trace in a table; V6 names each changed boot step; V7 links the measurements and distinguishes the tested parent from the release pin. V1, V5 and all other applicable principles pass. |

A7 does not apply: there is no dialogue.

| Draft passage | Principle | Applied rewrite | Why |
| --- | --- | --- | --- |
| “Under `s4-consolidation/fixture/`, the `0003-S4-cold-cut`, `0002-S4-cold-flapping` and `0001-S4-cold-weak` case directories each contain `browser.json` for the two launches, `target.json` for the restored database and module list, and `commands.json` for the server invocation.” | V3 · Keep it simple; A2 · Short Words, Simple Structures (soft) | “Under `s4-consolidation/fixture/`, see `0003-S4-cold-cut`, `0002-S4-cold-flapping` and `0001-S4-cold-weak`. Each case has `browser.json` for both launches, `target.json` for the restored database and module list, and `commands.json` for the server invocation.” | Separates the case locations from the records each one contains. |

### Technical text: final S3 and S4 evidence

**CLEAN.** Asimov review of the decision log’s fixture browser link, S3 warm-up, amended S4 responsiveness, S4 link evidence and S4 long-task evidence, plus the report addendum and the PR pointer and Rule 5 entry. Two soft findings and no hard findings; both soft findings are in the decision log. The report and PR prose have no violations. Code and attributed quotes are excluded.

| Principle | Verdict | Check |
| --- | --- | --- |
| A1 · Plate Glass Clarity; V6 · Say what you mean | Soft | Two S4 clauses leave the comparison threshold or the subject of the verdict implicit. |
| A2 · Short Words, Simple Structures | Pass | Browser and renderer terms describe specific mechanisms. |
| A3 · Logical Sequence | Pass | The report gives the verdict, setup, measurements and limits in that order. |
| A4 · Ideas Carry the Weight | Pass | Each decision gives a reason or names a limit. |
| A5 · Conversational Informality | Pass | The prose names what Chrome, the proxy and the runner do. |
| A6 · No Ornamental Language | Pass | The account uses literal descriptions. |
| A7 · Functional Dialogue | Not applicable | No dialogue. |
| A8 · Anticipate Reader Questions | Pass | The new evidence separates the first-card stopwatch from tracing and the duration trace from script attribution. |
| A9 · Efficiency Over Polish | Pass | The PR points to the results without duplicating the table. |
| A10 · Respect the Reader’s Intelligence | Pass | The report names the private records and explains why the rerun does not settle release acceptance. |
| V2, V3, V7 | Pass | The report leads with the result and keeps the comparison and measurement context close to the numbers. |
| V1, V4, V5, V8–V12 | Pass | The prose stays direct and within the scope of the evidence. |

These suggested rewrites do not change the decision log.

| Decision and principle | Exact wording | Suggested rewrite | Why |
| --- | --- | --- | --- |
| S4 responsiveness · A1 Plate Glass Clarity; V6 Say what you mean | “A lower bound of 200 ms or less is unverified unless the full renderer trace rules out a longer task.” | “For a lower bound ≤200 ms, pass only if a complete renderer trace shows no task exceeded 200 ms.” | Names the ceiling rather than asking the reader what “longer” compares with. |
| S4 long-task evidence · A1 Plate Glass Clarity; V6 Say what you mean | “A task over 200 ms with unknown source stays unverified unless another task proves a breach.” | “If only unattributed tasks exceed 200 ms, the long-task check is unverified.” | Makes clear that a confirmed breach changes the check’s verdict, not another task’s attribution. |

## Pipeline board audit supplement · December 29, 2026

This supplement records the nine Pipeline source, test and decision-log paths as reviewed at `6855f320fabb178c01e8eb96aaddade5ad46972e`. Its ranges refer to that commit. Its focused checks do not replace the December 31 release verdicts.

### Scoped hunk trace

`git diff --unified=0 a8e642f2d93daed640c9156aa3df84e5b9957fc9 6855f320fabb178c01e8eb96aaddade5ad46972e -- <nine paths below>` gives 47 hunks. The pairs use Git's start line and count; an omitted count means one line. Paths are relative to `addons/crm/`. The table names the source hooks and decision rows.

| Path | Zero-context hunks | Requirement and hook |
| --- | --- | --- |
| `doc/offline_decision_log.md` | `-522,0 +523,2` | REQ-5/8, INV-7 · Decision table: record the desktop move and card-render choices. |
| `doc/offline_decision_log.md` | `-523,0 +526,2` | REQ-1/3/4/8, INV-4 · Decision table: record mounted-board recovery and the native activity disposition. |
| `static/src/offline/crm_kanban_record.js` | `-24,0 +25,16`; `-95,18 +111,2`; `-138 +137,0`; `-140 +138,0` | REQ-2/5, INV-7 · `CrmKanbanRecord` uses shared card state instead of an effect on each card. The stage-drag check still tests the selected card. |
| `static/src/offline/crm_kanban_record.js` | `-155,7 +153`; `-208 +200`; `-210,8 +202` | REQ-4/5, INV-4/7 · `CrmKanbanRecord` keeps the scope and lead checks. The template decides whether to read badge state. |
| `static/src/offline/crm_kanban_record.xml` | `-8,2 +8,3`; `-18 +19,2` | REQ-2/4/5, INV-4/7 · The inherited card template binds the offline action and skips badge or stage-drag work when not needed. |
| `static/src/offline/crm_kanban_record.xml` | `-116 +118`; `-125 +127`; `-128 +130` | REQ-2/5, INV-7 · The CRM renderer template evaluates resequence eligibility once and keeps the grouped and ungrouped processing checks. |
| `static/src/views/crm_kanban/crm_kanban_model.js` | `-1 +1,9`; `-167,28 +176`; `-195,0 +178`; `-196,0 +180,5`; `-203 +190,0`; `-219,0 +207,44` | REQ-1/3/4, INV-4 · `CrmKanbanModel` routes revalidation and read revision changes through one authorized reload. It joins requests for the same load and revision and ignores superseded results. |
| `static/src/views/crm_kanban/crm_kanban_model.js` | `-123,0 +132`; `-1303,2 +1334,3`; `-1306 +1338` | REQ-3/5, INV-7 · The model reuses the overlay restore list and undoes projections in reverse order. |
| `static/src/views/crm_kanban/crm_kanban_model.js` | `-1842,4 +1874,15`; `-1849,2 +1892`; `-1866 +1908,2` | REQ-2/5, INV-5/7 · The grouped move walks loaded cards in display order for the native stage reward and skips placeholder scans when there are no projections. |
| `static/src/views/crm_kanban/crm_kanban_renderer.js` | `-12 +12`; `-18,0 +19`; `-19,0 +21`; `-49,0 +52,5` | REQ-2/4/5, INV-4/7 · `CrmKanbanRenderer` shares card state with its record components without replacing the card component. |
| `static/src/views/crm_kanban/crm_kanban_view.js` | `-535,3 +535,2` | REQ-1/4, INV-4 · The controller's `crmPendingReplacement` uses the existing loading status while a fresh network read is pending. |
| `static/src/views/crm_kanban/crm_kanban_view.js` | `-1011 +1010,5` | REQ-1/5, INV-7 · The Pipeline renderer confirms each loaded root once before saved-board capture. |
| `static/tests/crm_offline_capabilities.test.js` | `-3179,0 +3180,8`; `-3196,2 +3203,0`; `-3213,0 +3220` | REQ-4/7, INV-4 · The existing card-activation test holds membership refresh and proves membership is unresolved before testing a retired click. |
| `static/tests/crm_offline_operations.test.js` | `-24,0 +25`; `-53,0 +55`; `-57,0 +60`; `-7059,0 +7064,195` | REQ-1/2/3/4/5/7, INV-4/7 · The operations suite mounts the CRM board for the five new cases below. |
| `static/tests/crm_offline_operations.test.js` | `-6748,0 +6752` | REQ-3/7 · The readiness fixture gets its own services resource. It does not add a test case. |
| `static/tests/crm_offline_search.test.js` | `-8363,3 +8363,6`; `-8370,3 +8373,6`; `-8375 +8381`; `-8377,0 +8384,4`; `-8395 +8405,2`; `-8397,2 +8408,8`; `-8441 +8458` | REQ-2/5/7, INV-7 · Existing render tests check shared state and skip unused card lookups. The reconnect fixture waits for the marker to clear as well as for connectivity. |

The grouped move drops the old rainbowman comment (`crm_kanban_model.js`, checkpoint line 1850). The scoped delta adds no source comments or docstrings.

### Focused validation evidence

Five desktop-tagged cases in `crm_offline_operations.test.js:7065–7258` passed (`final-renderer-hoot.log:559–564`). The mobile preset does not select them.

| Case | Current source | What it checks |
| --- | --- | --- |
| Multi-card stage move | `7119–7140` | The native save moves the selection. CRM checks the first moved card in board order for the stage reward. |
| Rotting filter | `7143–7162` | Applying and clearing the filter sends the native column domains and restores the cards. |
| Revoked card | `7165–7177` | The revoked card disappears; the other card keeps its original DOM node. |
| Late replay invalidation; newer invalidation during a pending read | `7179–7257` | While reads are held, the board shows loading, not retired cards. A current reply recovers the authorized card; an older reply cannot bring the removed card back. Revalidation does not duplicate the current read. |

The existing search fixtures (`crm_offline_search.test.js:8363–8419,8421–8461`) ran in both presets (`final-renderer-hoot.log:802–803,1572–1573`). So did the existing capability fixture (`crm_offline_capabilities.test.js:3166–3237`; log lines 158 and 987).

| CRM Hoot preset | Passed | Assertions | `final-renderer-hoot.log` |
| --- | ---: | ---: | --- |
| `WebSuite.test_unit_desktop` | 748 | 7,913 | 849–850 |
| `MobileWebSuite.test_unit_mobile` | 668 | 7,363 | 1589–1590 |

The runner reported zero failures and zero errors across the two methods (line 1602). Hoot checks the client logic with mocked replies; it does not measure desktop timing or prove server commits.

In the closing 412×915 browser replay, the mounted All Teams board recovered after reconnect without a page reload. It showed Board QA Retained and one refused change (`pipeline-closing-replay.png`). The server log records the two guarded saves, the refusal and the subsequent grouped reads (`consolidation-branch.log:488–501`). The committed database rows show sequence 1 applied for lead 10075 and sequence 2 refused with `AccessError`. Lead 10075 ended with user 9; lead 10074 stayed with user 8 (`consolidation-committed-state.txt:3–11`).

### Technical prose validation

`git rev-parse 6855f320fabb178c01e8eb96aaddade5ad46972e:addons/crm/doc/offline_decision_log.md` identifies `05bb3b9e3ddc2a76525af061c1064fb3b77cbb47`. The scoped review covers four rows in that blob: Desktop Kanban move and render work, Healthy Kanban cards, Mounted Kanban after replay, and Inherited card activity summary (`523–524,526–527`).

| Text | Class and verdict | Principle scores |
| --- | --- | --- |
| Four decision-log rows above | Technical · **CLEAN** | V1–V12 and A1–A6, A8–A10 pass. A7 does not apply: no dialogue. |
| Supplement scope, hunk trace and evidence | Technical · **CLEAN** | V1–V12 and A1–A6, A8–A10 pass. A7 does not apply: no dialogue. |

The Asimov review weights V2, V3, V6 and V7 highest and gives V1 and V5 less weight. The decision rows name the choices and their limits. The supplement separates source coverage, mocked assertions and committed outcomes. The review skips inline code and the scorecard itself. No hard or soft violations.
