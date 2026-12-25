# CRM offline: pull request review

**Release blocked.** Desktop parity (P1), upgrade metadata (P2) and large-pipeline responsiveness (S4) failed. The pinned suite comparison (P3) is blocked by ancestry. Physical installation (F6) and dark mode (F10) remain unverified; F10 also failed the healthy-desktop rendering comparison.

See the [release report](offline_report.md) for the capability inventory, run setup, counts and limits; the [decision log](offline_decision_log.md) for alternatives and deviations; and the [traceability matrix](offline_traceability.md) for the persistence mapping. This review records what changed and what the evidence supports.

## Current feature scope and index history

The specification calls for `20.0-crm-offline` to start at `a240a91eb01223f59190f4853f748d675f68eaf2`. That pin is available, but it is not an ancestor of the assigned branch. The first feature commit descends from `ee8c13eaa57177845e36b2aee2d8717d013310dd`, the assigned checkout's base. The earlier linear submission had no merge commits in its compared range. The follow-up integrations do include merges. The branch stayed in place; the pin was used for comparison only.

Compared with the assigned base, the earlier integration and incoming parent `2ce212b585a` had **87 authored paths: 69 CRM and 18 Web**. The extra path was `addons/web/static/src/views/view_service.js`.

The cold boot fix restores `view_service.js` to the pin. Marked startup checks the route through the standard view service before mounting. The first validated CRM pipeline load can use its saved viewport view when the exact current view is missing. The disk-only read does not change online requests or stored keys. This source change does not update the earlier parity or index results.

The controls checkpoint restored `addons/crm/static/src/views/crm_kanban/crm_column_progress.xml` to the pinned blob. The current scope does not count it as authored. The CRM marker extension supplies the offline markup, and the progress component keeps the click guard. The earlier audit below counted the stock template instead of `view_service.js`.

The recorded pin-to-assigned-base comparison includes **4,633 inherited paths** (2 added, 4,626 modified, 5 deleted with rename detection off). None was in the authored set. The pin and assigned base agree on the original content of the authored paths, so the recorded before-side coordinates apply to both. The after-side coordinates belong to their respective checkpoints.

### Submission record

| Record | Revision and scope |
| --- | --- |
| Earlier release record | `a2cfe2298f5` recorded the original review, after `bc122da2b80` recorded the release report. See [Release evidence](#recorded-release-evidence) for the final verdicts. |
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

The current audit of planned updates found no formatting churn against `a240a91e`.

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

The locations below are from the recorded review.

- `controllers/offline.py:552–561` uses a single table-driven envelope check and a size limit. `_validate_intent` at `638–649` has 11 body lines for path, shape, company IDs and offline attachments. The ten-line rule is not certified; the audit also lacks a complete per-function review for duplicate checks and unnamed mechanisms. The envelope check and the ORM's authorization of company IDs test different things.
- Guarded calls reuse Odoo's dataset and mail handlers, the request user's authority, and `AccessError` and `UserError`. The ordinary routes keep their original signatures and dispatch. The optional button callback falls back to native RPC. Both logout hooks call the original POST after ending local ownership. The new service worker scope reuses the Web script; no second script or external sync package was added.
- The named additions are same-key resends on existing signals, owner-scoped cached reads and feature telemetry. The legacy ping remains; the harness's time limits are test budgets, not runtime timers. No product manifest, dependency, mail file or dependent add-on file changed in the feature delta. Those facts are not blanket approval of all new fallback or configuration branches.
- The [stable guideline](../../../skills/odoo-guidelines/guidelines/stable.md) normally rejects features and stored schema changes on released branches. REQ-6 names this feature and permits its two additive tables. The [access guideline](../../../skills/odoo-guidelines/guidelines/security.md) explains the default-deny and read-only grant; only `base.group_system` receives either new read grant. A server before `-u crm` kept ordinary online behavior and refused protected dispatch with `not_ready` in the scoped checks. The successful update exit did not make P2 pass.

### Decisions that govern the evidence

The [decision log](offline_decision_log.md) records alternatives, reasons and risks; the [traceability matrix](offline_traceability.md) maps stored data both ways (Explainability). The local dashboard proof is required, not inferred from the presence of a template (Observability). The Prose review below covers the new report text. The two comment rules and WIP - Minimal Change 2 require line-level review of the final delivery set; the scoped audit does not replace it.

Focused passes do not clear failed or unrun cells on another revision. S2 needs evidence for send, client migration and a server update with a pending batch. F10 needs Odoo's real dark palette; a test theme cannot supply that evidence.

<a id="recorded-release-evidence"></a>

## Release evidence

The [release report](offline_report.md#verification-evidence) gives the test setup, counts and comparison details. The final results below do not replace the historical audit or its recorded hunk locations.

| Gate | Verdict | Review evidence |
| --- | --- | --- |
| P1: desktop parity | **failed** | The single English light desktop sample differed from both references. No forbidden page requests occurred; timing was incomplete. |
| P2: clean upgrade | **failed** | Both configurations passed every check except metadata. Only the order of `res.partner.tz` values differed. |
| P3: unchanged tests | **blocked** | The pin is not an ancestor. See the [suite counts and comparison limits](offline_report.md#release-preconditions). |
| Checkpoints A–D | **passed** | Guard and schema, keyed writes, installed Chrome cold launch, and local dashboard and signals. |
| Primary reconnect matrix | **201 supported cells passed** | Includes browser termination and restart before the send and after commit for Won, Lost, a note and activity completion. The separate I9 and G5–G7 checks passed. |
| V7: multi-card stage moves | **eight gesture failures by design** | Stock kanban supplies one target stage per drop. The positional `web_save_multi` transport and shared-stage drag passed in all eight phone cells. |
| S1–S3: concurrency, interruptions and shared-device isolation | **passed** | S2 covered send, client migration and pending server update. All seven S3 cases passed. |
| S4: large-pipeline responsiveness | **failed** | First card, lead and waiting label missed their targets on every profile. Only the weak link missed its drain window. See the [measurements](offline_report.md#s2-and-s4-focused-measurements). |
| F1–F5, F7–F9 and F11 | **passed** | See the [further checks](offline_report.md#secondary-evidence-and-further-checks). |
| F6: physical installation | **unverified** | Desktop Chrome does not replace physical Android Chrome and iPhone Safari. |
| F10: Arabic and dark UI | **light passed; dark unverified; desktop comparison failed** | Offline light layouts and mirroring passed. The dark-named bundle still served the light palette. All six healthy-desktop comparisons with the pin differed. |

### Earlier browser follow-up

In the earlier I9 run, 20 entries from 19 variants retired in order within 2.73 seconds of the last restore, against a 51.78-second limit. The dependent move used the new lead ID, one priority webhook fired, and each of the three creates added one enrichment trigger.

The earlier I0 phone comparison failed after creation notices for the two grants shifted later message IDs. One stage sample also differed in duration tracking. The current code suppresses those notices only for the two grants during CRM loading, as recorded in the [decision log](offline_decision_log.md). The final I0 results are in the [reconnect matrix](offline_report.md#checkpoints-and-primary-gate).

On private seeded databases and loopback proxies, F1 passed on desktop and installed Chrome. Each run closed and relaunched the same profile under a real cut. Both restored saved list and kanban extents and opened three lead histories. All five isolated fallback cases passed in each class.

F2 passed on phone-class and degraded desktop Chrome. Each run checked 12 controls, protected Won, the unsafe edit, pre-upgrade refusal, and a held lead read. The browser showed the connection helper and Back before the proxy forwarded the read. After release, the requested form rendered. The two supplemental Hoot commands timed out before reporting a case outcome; the F1 and F2 verdicts come from the real browser runs.

| Working-tree change | Requirement | Follow-up source |
| --- | --- | --- |
| Restore saved lead forms at cold boot and show freshness after the CRM action mounts | REQ-1/4/5, INV-4/7 | `crm_offline_boot_check.js:116–125`, `crm_offline_service.js:228–236,1022–1032` |
| Protect the boot view and status handoff with regression cases | REQ-7, INV-7 | `crm_offline_search.test.js:569–602`, `crm_offline_status.test.js:68–96,190–205` |
| Compare cold views and fallbacks; exercise enforcement and held-read recovery | REQ-7, INV-5/7 | `scenarios.py` (`_f1_cold`, `_f2_enforcement`, `_f2_held_read`, and `_history_view`) |

The three comments in `_f2_enforcement` describe the competing shortcut, the replaced overlay anchor, and the missing aggregate badge. Each is retained as a one-line note.

Earlier F3, F7, F8 and F9 observations are recorded in the [release report](offline_report.md#secondary-evidence-and-further-checks). The hunk and comment tables below describe the earlier staged index unless marked current.

### P3 · Existing suite

The final pin comparison is blocked. An earlier comparison reported 882 → 924 Python passes, eight common failures, three → four skips and 12,170 → 12,614 successful Hoot cases. It recorded one increase and no decrease in assertions among the cases it compared. It missed one pinned `@web/core/autocomplete` case, “select option while a search is pending,” in both presets. The pin contains the case and the merge base does not. Those are two earlier preset IDs, not a count from a completed final comparison. A nonempty filter without a case verdict does not count as execution.

`addons/crm/tests/__init__.py` appends four imports only. All five new Python test classes choose `post_install` and remove `at_install`. No new HTTP test class runs at install. The harness scripts do not use `test_*.py` names and are not imported by the initializer. The focused test-registration and route lint checks passed (2/2). The [test guideline](../../../skills/odoo-guidelines/guidelines/tests.md), [import check](../../../odoo/addons/test_lint/tests/test_test_holes.py), [controller guideline](../../../skills/odoo-guidelines/guidelines/controllers.md) and [route lint](../../../odoo/addons/test_lint/tests/test_routes.py) support those checks, not functional or authorization claims. Checkpoint A separately exercised real authenticated routes, missing route (404), pre-update refusal, changed protocol/registry refusal and a guarded commit.

#### Pinned menu cases

The [menu service test file](../../web/static/tests/webclient/menu_service.test.js) is byte-identical to the pin. Both cases passed in an earlier integrated desktop selection (**149/149**, 1,382 assertions) that still used the debug-only key:

- “use stored menus, and don't update on load_menus return (if identical)”
- “use stored menus, and update on load_menus return”

Both cases seed `{debug:false}` and release the network reply after mount. They time out with the required `{debug, db, uid}` key: the legacy row is ineligible, and the tests hold the only authorized reply. The second case also expects a write under the legacy key. The tests stay unchanged, and the client neither reads nor writes legacy rows. The earlier pass does not establish P3 for this implementation.

In a separate retained-browser run, the desktop selection passed 83/84; the legacy progress bar mock channel failed. All 46 assigned capability cases passed, as did the prescribed headless selection in its scoped rerun. The mobile supplemental retry passed 71/71.

At integration, desktop Hoot failed 5/8 full branch runs; paired runs on the pre-feature base `ee8c13eaa57177845e36b2aee2d8717d013310dd` passed 5/5. Intermittent failures hit the kanban case “[Offline] keep facets name when coming back online”, the list case “[Offline] editable list (create)”, and the tag cases “[Offline] Many2ManyTagsField” and “[Offline] Many2ManyTagsField autopopulated”, followed by “Many2ManyTagsField with color: rendering and edition on desktop”. The store-settlement fix left the pinned tests unchanged; full desktop `@web` passed 4/4 runs with 6,576 cases each, and desktop Hoot also passed 1,568 `@mail` and 182 `@crm` cases. Mobile Hoot passed 4,025 `@web`, 78 `@mail` and 176 `@crm` cases; the CRM module suite passed 185/185, and the regression set had the same eight inherited failures in 941 cases. These runs are integration evidence, not a full P3 pin comparison: the harness rejects the branch because it does not descend from the required pin.

### F11 · Observability: local proof

The exact PostgreSQL catalog check and all 12 focused ledger and HTTP tests passed on the prescribed schema. In the scoped live rerun, Prometheus 3.5.5 and Grafana 12.4.17 agreed on readiness-only output and on all eight panels with an empty ready ledger, with seeded rows, and after cleanup. Cleanup kept the old operation with a recent duplicate and removed it only after that answer expired. See the [release report](offline_report.md#scoped-ledger-and-observability-checks) for the catalog and cleanup details.

**Historical D/F11:** [observability_check.py](../tests/offline_gate/observability_check.py) passed at `5b599f38161d309df6b7941f6c0699a0fb11d793`. It joined browser attempt spans to Odoo JSON guard logs and observed an interrupted attempt after Chrome restarted. It compared request, reply and effect counts separately. Prometheus 3.5.5 saw readiness go from 0 to 1 across the upgrade, and Grafana 12.4.17 queried all eight [dashboard](offline_dashboard.json) panels. That run exercised all required local signals.

On the `a2cfe2298f5` working tree, D passed and F11 passed on a separate fixture. The later ledger-only check did not repeat either run. The final evidence also records D and F11 passes. None of these runs verifies a production deployment.

### Scoped worker and logout checks

The [supporting runs](offline_report.md#supporting-runs-not-replacements-for-acceptance) record 128/128 Chrome cases (1,505 assertions) across six worker and boot suites, including five logout handoff cases. The phone search slice passed 8/8 cases (89 assertions). Neither replaces P3 or the separate pinned menu failures.

After one online warm and a real TCP cut, the root pipeline showed 10 cards. A foreign database reached the neutral page. Removing two exact action rows showed the fallback before mount. The browser sent no action POSTs, and only the matching readiness generation was retired. These checks did not cover the full F1 matrix.

In the two-tab root logout run, only the offline-owner channel was blocked. The peer hid its CRM UI before the POST completed and reached anonymous sign-in after success. After the failed POST, the peer stayed locked and offered a keyboard retry. Both successful POSTs kept their 303 redirects. That run did not cover full F7; see the separate five-case F7 pass above. Physical F6 remains unverified.

An earlier worker could make an unknown client's first eligible asset request wait while it read saved bindings after waking. That wait was outside the named desktop costs. The scoped desktop run saw no extra guard, readiness or session-probe requests and no extra RPC. It did not measure full traffic or speed parity.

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
| D4: unscoped menus and early fetch | The cache uses `{debug, db, uid}` under the registry hash. Reads also require the row's owner-epoch stamp. Marked boot checks the scoped input without an eager menu request. The legacy key stays unread. The stock menu response supplies no authenticated subject for the offline write; the local stamp does not prove who authorized the response. |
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
| Pinned divergence, absent autocomplete case, inherited protected test changes | The exact-release checks count them. Restoring unrelated upstream history or rewriting the branch is outside the authorized feature seams. No tests were skipped or weakened to make the comparison pass. |
| Legacy queue startup can receive no IndexedDB list. The pin calls `.map` on that result. | The feature’s claimed-model filter also expected a list. The touched consumer keeps the last list and does not replay or publish from a retired mount. The storage wrapper is unchanged. |
| Claimed legacy rows cannot be excluded before native retrieval. | The pinned store keeps the model only inside the JSON string, not in the key or an index. Keeping replay for unclaimed rows requires reading that string to identify its model. The claimed row is never decoded in full, listed, copied to the journal or replayed. A literal zero-retrieval guarantee needs a contract change for opaque legacy rows. |
| FE1-F14: two pinned menu timeouts | Both [unchanged cases](#pinned-menu-cases) failed in the final desktop Web suite. The client neither reads nor writes the legacy rows they expect. These case failures are separate from the ancestry blocker for P3. |
| Pinned desktop Hoot timing flakes: `@web/webclient/navbar` “can adapt with 'more' menu sections behavior” (extra adapt step); `@web/webclient/clickbot` “clickbot show rpc error when an error dialog is detected” (dialog clock one second later); `@web/webclient/barcode/barcode_scanner` “Barcode scanner crop overlay” (wait for the crop icon). | Paired focused runs reproduced all three on the pre-feature base. Reported, not fixed under Minimal Change: none of these paths contains feature code. |
| CRM initializers, Ruff 0.16.1: `controllers/__init__.py:3` (`I001`); `models/__init__.py:1` (`UP009`) and `:4` (`I001`); `tests/__init__.py:1` (`UP009`) and `:4` (`I001`). | All five import-order (`I001`) and encoding-header (`UP009`) diagnostics match at the pin and checkout. Declined formatting-only cleanup; the feature does not need it. |
| Native bearer-route comment describes NULL scope inaccurately; inherited AES-GCM options include an ignored `length` and a misleading counter comment | Not part of the new guard or the read-key integration. No unrelated auth or crypto cleanup. |
| RPC cache can join an expired pending read via `.then` on null; legacy cache change/failure logic uses truthiness | Reported. The requested timestamp/source seam does not authorize a broader cache behavior change. |
| Search autofill ID/name advisory, existing Probability field and Lost/identity wizard label or autocomplete diagnostics, stock Back target and quick-create Cancel/focus behavior | Reported. Changing pinned inputs, toolbar or shared accessibility behavior beyond the new controls would leave the authorized hooks. Source did not change to suppress Chrome diagnostics. |
| Shared autocomplete popup role at the pin | The combobox advertises `aria-haspopup="listbox"`, but its popup uses `role="menu"` with `role="option"` items (`addons/web/static/src/core/autocomplete/autocomplete.xml:13–29,64`). CRM reuses the picker. Minimal Change leaves that shared markup alone because the feature does not need to change it. |
| Background diagnostics on a cold offline start | The pinned localization plugin refreshes translations even with a saved copy (`addons/web/static/src/core/l10n/localization_plugin.js:74–85,102–110`). The stock Bus worker opens its WebSocket (`addons/bus/static/src/workers/websocket_worker.js:531–554`). Both baseline paths can report connection errors while the link is cut. In the CRM replay, the Bus worker failed to initialize while offline. The pinned initializer does not restart a worker in the `FAILED` state (`addons/bus/static/src/services/worker_plugin.js:73–90`). After the connection returned, live form and chatter reads succeeded, but real-time subscriptions did not resume in that tab. Minimal Change leaves the shared paths alone. Marked CRM boot uses its checked translation bundle (D5). |
| Baseline progress/rotting markup lacks a focusable reason | The historical audit failed exact scope because the stock template changed. The controls checkpoint restored that template and uses the CRM marker extension instead. Wider styling and unrelated markup cleanup were declined. |
| [Community webclient](../../web/models/ir_http.py) returns `light`; the dark-named bundle still uses the light palette | Reported. A separate CRM theme, global palette change or test palette would not verify native dark mode. The [F10 evidence](offline_report.md#f10-arabic-and-theme-evidence) separates the light-mode passes, unverified dark checks and failed healthy-desktop comparisons. |
| PLS invalid/empty-date cases differ at the UTC/Brussels date boundary on both trees | Reported. Private fixture alignment was used for the rerun; product date behavior and the test itself stayed unchanged. |
| Mail creation notices for the two new access grants | Suppressed only for those grants when CRM loads. P2 compares every row of every existing table and found no extra Mail messages. Ordinary access auditing is unchanged. |
| DB1-F04: index the duplicate-time metric | Declined under Minimal Change. AAP §§0.4.4 and 0.9.1 (P2) require the exact four operation indexes apart from the primary key, including plain `(create_date)`. The optimization would replace a required key or add an unplanned index. The exact duplicate count scans retained history by `last_duplicate_date`. |
| Test suite could not collect a direct `@web/start` import | Declined a manifest or shared test infrastructure change. The focused scope suite used available hooks instead. |
| The mobile app switcher is unavailable in degraded CRM. | Declined changing the shared navbar or the offline gate. The switcher targets Odoo's home route, not a saved CRM view. The disclosure still updates for supported controls and mounted menus. |
| Earlier Web router failure | Not independently reproduced on the pin. The earlier result does not establish a baseline failure. |
| Stock onboarding could not load `TourInteractive` on a warm test server | Reported. The error appeared before the CRM board mounted. The Pipeline replay regenerated the test database's bundles and used a fixture with onboarding off. The shared tour plugin is unchanged. |
| Q07-F07: reconnect retains destroyed form and chatter instances | Declined changes to the pinned [emoji plugin](../../html_editor/static/src/main/emoji_plugin.js) and [HTML field](../../html_editor/static/src/fields/html_field.js) under WIP - Minimal Change 2. A no-write reconnect reproduces retention. The plugin leaves a document listener registered, and the field leaves save and discard hooks registered on the form model. Post-GC heap rose from 41.39 to 81.42 MB over six drains. CRM still withholds data until access is checked; the heap result is not a pass. |
| The pinned CRM lead view logs `Missing widget: res_partner_many2one for field of type many2one` | Reported without changing the existing widget references or the view registry. Saved and online chatter still rendered. |
| BroadcastChannel unavailable to the whole page | The pinned `CheckIdentity` constructor also uses BroadcastChannel without a fallback. Reported separately; no shared identity-dialog rewrite. In the earlier root logout run, only the offline-owner channel was blocked. The peer-login placeholder race was separate and pre-existing. The focused result does not establish cross-tab redaction. |
| Touch drag test timing | In `81a0ecb2dd0`, the native tour waits for `.o_dragged` (`addons/crm/tests/test_crm_offline_ui.py:353–371`), but the matrix helper then sent touch points without checking for lift (`addons/crm/tests/offline_gate/scenarios.py:376–383`, `addons/crm/tests/offline_gate/cdp_client.py:817–821`). The incoming single-card matrix helper waits for lift before dropping in the next visible column (`scenarios.py`, `_Ui.drag_single_touch`). That source change is not a matrix verdict. |
| Canceled stage drag notice | On the earlier board, canceling a lifted drag could leave “Not saved on this device.” visible. This merge did not repeat the cancellation check. The notice does not establish whether a valid drop queues a move. |
| Phone full-form create transport | An earlier phone run sent an unkeyed save from `/odoo/crm/new`. The incoming form sends eligible creates through the guarded path and uses a pending card when the save is queued. That source behavior is separate from recovering a journaled card on cold boot (D3-F14). |
| Anonymous scoped installer opened a blank page | Checkpoint Chrome reproduced a Discuss startup error: the unchanged shared installer did not supply the server version it expected. The manifest and worker scope header matched. The shared installer and Mail are outside this fix; the header check does not establish installation. |
| Translation refresh logged a fetch error on a cold cut | The checkpoint build rendered saved terms but logged a failed network refresh. The landed marked-boot path passes the checked bundle directly to localization; the ordinary online refresh is unchanged. The checkpoint observation does not verify the combined boot. |

The earlier review recorded feature defects, **not** baseline exceptions: header-only cold boot in a separate tab, in-app Back refusing a saved pipeline, missing Review and Why controls, inert progress, and an old title after a queued rename. A [later root run](offline_report.md#supporting-runs-not-replacements-for-acceptance) reached the pipeline and handled saved-action eviction before mount. The final evidence records B, C and F1 passes; it does not change the earlier runs' verdicts.

Integrated Hoot passed 170/182 desktop and 154/176 mobile on one runner revision. The run did not establish that all failures were inherited. Earlier Rainbowman and form tour timeouts passed in later scoped or integrated reruns. Regenerating private fixtures cleared stale generated-asset references without product code changes or test exclusions.

<a id="feature-hunk-trace"></a>

## Feature hunk trace (recorded revisions)

**Form** labels the scoped working-tree review from `a9622381fe6`. That review used `git diff --unified=0 --diff-algorithm=minimal <pin>` for forms, quick create, Lost, saved-view recovery and settlement. **Integration** labels records carried by `7ed31275f7b`, including its `offline_plugin.js` hunks, `offline_store_scoping.test.js` extent and both review document lengths. Unlabeled entries are shared. The release review supplies the original coordinates, the controls review supersedes them where it checked a path, and the boot follow-up supplies the extra Web row. None of these coordinates certifies the final index.

In the modified-file table, each `-old +new` pair is a zero-context Git hunk coordinate. A comma gives the line count; an omitted count means one line. The requirement and integration point apply to each listed hunk unless a narrower span is given. Added files have one hunk each. The trace identifies the relevant points in §§0.2.6 and 0.7.1 or flags a path outside that map. The source notes below do not supply new coordinates or test verdicts.

After the source resolutions land, re-derive the authored path set and counts, hunk coordinates and added-file extents (including both documents). Recheck scope, name status, copies, churn, input guards and comment dispositions against the exact staged index. Bind the final prose review and audit records to that index. Keep earlier gate verdicts tied to the runs that produced them.

### Wave 1 cold boot hunk trace

`git diff --unified=0 --diff-algorithm=minimal 23308584f89 f8d2c5cd1dc -- '*.js'` captured these 66 checkpoint hunks, including the saved-lead round trip. They do not replace the pinned delivery audit. See the focused [cold-boot results](offline_report.md#f1-supporting-run-wave-1-cold-boot) and [saved-lead results](offline_report.md#f1-supporting-run-saved-leads-after-a-viewport-change).

| Path | Zero-context hunks | Requirement and integration point |
| --- | --- | --- |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `-0,0 +1`; `-5 +6`; `-18,2 +18,0`; `-21 +19,0`; `-41,0 +40`; `-83 +82`; `-88,2 +87,9`; `-91 +97,8`; `-95,0 +109,5`; `-99,0 +118,151` | REQ-1/4, INV-4/7 · Bind the first route and give the saved lead and original board only the checked metadata for their round trip. |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `-163 +332`; `-166 +335`; `-184 +353`; `-197 +366`; `-204 +373,11`; `-211,4 +390,22`; `-216,2 +413,2`; `-232 +429`; `-239 +436`; `-252,6 +449,8`; `-262,5 +461` | REQ-1/4, INV-4/7 · Use the standard service, prefer the exact view and allow only the viewport exception for a pipeline. |
| [CRM boot check](../static/src/offline/crm_offline_boot_check.js) | `-295 +490`; `-325,0 +521,32`; `-330 +557`; `-332 +559`; `-337 +564`; `-342 +569`; `-357 +584`; `-367 +594,2`; `-370 +598` | REQ-1/4, INV-4 · Check the route after services start, then bind it or return to the saved pipeline with a notice. |
| [CRM keyed ORM](../static/src/offline/crm_keyed_orm.js) | `-6,0 +7`; `-218,0 +220,15`; `-226 +242,6` | REQ-1/4, INV-4/7 · Restore only the checked board through exact saved group and page reads. |
| [CRM offline service](../static/src/offline/crm_offline_service.js) | `-2941 +2941` | REQ-1/4 · Check the matched saved state rather than an incidental URL for the form breadcrumb. |
| [CRM control panel](../static/src/views/crm_control_panel.js) | `-12 +12`; `-13,0 +14,3` | REQ-1 · Carry the checked view ID and scoped read to the restored board. |
| [CRM Form](../static/src/views/crm_form/crm_form.js) | `-17,0 +18`; `-1191,0 +1193,6`; `-1229,2 +1236,7`; `-1234,0 +1247,4`; `-1236,2 +1252`; `-1326,0 +1342,5`; `-1563,0 +1584,8` | REQ-1 · Pass the checked view ID to the form and route its Back controls to the original saved board. |
| [CRM Kanban](../static/src/views/crm_kanban/crm_kanban_view.js) | `-9,0 +10`; `-654,0 +656,5` | REQ-1/4 · Take the saved-form path only after the card passes the existing read checks. |
| [CRM List](../static/src/views/crm_list/crm_list_view.js) | `-2,0 +3`; `-803,2 +804`; `-806,0 +807`; `-919 +920,2`; `-927,2 +929,6` | REQ-1/4 · Use the active service for the saved-row check and route an eligible row to the checked form. |
| [CRM search Hoot tests](../static/tests/crm_offline_search.test.js) | `-1,0 +2`; `-10 +11`; `-45,0 +47`; `-273,0 +276`; `-299,0 +303`; `-1000,0 +1005,252` | REQ-1/7, INV-4/7 · Cover exact and alternate view reads, saved-lead open and return, missing metadata and the owner fence. |
| [RPC cache](../../web/static/src/core/network/rpc_cache.js) | `-7,0 +8,10`; `-197,0 +208,3`; `-357 +370,8` | REQ-1/4, INV-4/7 · Limit the marked checks to the recorded disk keys, including the one read after startup resumes the ordinary cache. |
| [Web startup](../../web/static/src/start.js) | `-1 +1`; `-4,0 +5`; `-125,0 +127,2`; `-143 +146,3`; `-178,6 +183,24` | REQ-1/4, INV-4/7 · Check the route before the root mounts. A refused check shows the existing boot fallback. |
| [Shared view service](../../web/static/src/views/view_service.js) | `-45,29 +44,0`; `-98,4 +69,37` | REQ-1, INV-7 · Restore the pinned implementation, removing the extra path from the feature delta. |

### Modified paths

| Path | Recorded hunks | Requirement and §0.7.1 integration |
| --- | --- | --- |
| `addons/crm/controllers/__init__.py` | `-4,0 +5` | REQ-3/4/5, INV-3/4 · register guarded routes |
| `addons/crm/models/__init__.py` | `-21,0 +22,2` | REQ-3/6, INV-3 · register ledger and fence |
| `addons/crm/security/ir.access.csv` | `-35,0 +36,2` | REQ-4, INV-4 · read-only administrative grants |
| `addons/crm/static/src/views/crm_control_panel.js` | **Form:** `-2,0 +3`; `-4,0 +6`; `-7,0 +10`; `-8,0 +12,31`<br>**Integration:** `-0,0 +1`; `-1,0 +3,3`; `-2,0 +7,12`; `-4,0 +21`; `-7,0 +25`; `-8,0 +27,100` | **Form:** REQ-1/3/5, INV-7 · status and missing-view mount<br>**Integration:** REQ-1/2/3/5, INV-5/7 · status, missing-view recovery and saved-only switching. On insecure HTTP, honor the stock leave veto before loading view descriptions. Keep the panel on a connection drop and pass the resolved view ID on success. |
| `addons/crm/static/src/views/crm_form/crm_form.js` | **Form:** `-0,0 +1,16`; `-1,0 +18,6`; `-2,0 +25,5`; `-4,0 +32,14`; `-6,17 +47,41`; `-24 +89`; `-27,5 +92,45`; `-33,4 +138,18`; `-38,2 +157,6`; `-41,2 +164,7`; `-43,0 +172`; `-45,2 +174,4`; `-47,0 +179,2`; `-49,3 +182,12`; `-53 +195`; `-63,0 +206,977`; `-69,0 +1189,2`<br>**Integration:** `-0,0 +1,16`; `-1,0 +18,6`; `-2,0 +25,5`; `-3,0 +31,32`; `-6,17 +65,86`; `-24 +152,9`; `-27,5 +163,33`; `-33,4 +197,14`; `-38,2 +212,3`; `-41,2 +216,8`; `-44,3 +225,5`; `-47,0 +231,2`; `-49,3 +234,17`; `-53 +252`; `-63,0 +263,1007`; `-69,0 +1276,3` | **Form:** REQ-1/2/3/4/5, INV-1/3/4/5/7, D13/D14/D17/D18 · CRM form record, model, saved read and action controller<br>**Integration:** REQ-1/2/3/4/5, INV-1/3/4/5/7, D13/D14/D17/D18 · form record, model, cache, field markers, eligible actions and Lost handoff |
| `addons/crm/static/src/views/crm_kanban/crm_column_progress.js` | **Form:** `-4,0 +5,4`; `-14 +18`; `-18,0 +23,56`<br>**Integration:** `-4,0 +5,2`; `-18,0 +21,33` | **Form:** REQ-1/2/5, INV-5, D14 · guard progress filtering; read saved permission before showing recurring revenue<br>**Integration:** REQ-2/5, INV-5, D14 · refuse progress filtering before an effect |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | **Form:** `-0,0 +1,13`; `-1,0 +15,5`; `-2,0 +21,34`; `-7,0 +60,685`; `-12,6 +748,0`; `-20 +750,0`; `-25 +755`; `-27,3 +757,25`; `-30,0 +783,148`; `-33,0 +934`<br>**Integration:** `-0,0 +1,14`; `-1,0 +16,5`; `-2,0 +22,34`; `-7,0 +61,720`; `-12,6 +784,0`; `-20 +786,0`; `-25 +791,9`; `-27,3 +801,10`; `-30,0 +812,155`; `-33,0 +970` | **Form:** REQ-1/2/3/4, INV-1/2/4/5, D13/D18 · restore saved board, project journal entries and settle grouped stage moves<br>**Integration:** REQ-1/2/3/4, INV-1/2/4/5, D13/D18 · keyed model, pending overlays, scoped reload and dependent stage moves. Keep the mounted board when an insecure refresh drops. |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_renderer.js` | **Form:** `-0,0 +1,4`; `-4,0 +9,2`; `-15,0 +22,2`; `-16,0 +25,111`<br>**Integration:** `-0,0 +1,4`; `-4,0 +9,2`; `-15,0 +22,2`; `-16,0 +25,112` | REQ-2/3/5, INV-4/5/7 · quick-create and record components, pending focus and stage-only sort |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_view.js` | **Form:** `-0,0 +1`; `-1,0 +3,4`; `-9,0 +15,57`; `-17,0 +80,30`; `-18,0 +111,201`; `-26,0 +320,71`<br>**Integration:** `-0,0 +1,2`; `-2 +4,6`; `-9,0 +17,57`; `-11,0 +76`; `-17,0 +83,131`; `-18,0 +215,149`; `-26,0 +372,93` | **Form:** REQ-1/2/4/5, INV-4/5/7 · Layout seam, saved-search recovery, New and quick-create guards<br>**Integration:** REQ-1/2/4/5, INV-4/5/7 · Layout, saved-search recovery, New and live quick-add guards; view props carry the resolved ID from the insecure switch. |
| `addons/crm/static/src/views/crm_list/crm_list_view.js` | **Form:** `-0,0 +1,5`; `-2,0 +8`; `-6,0 +13,731`; `-9,6 +746,2`<br>**Integration:** `-1 +1,6`; `-2,0 +8`; `-6,0 +13,733`; `-9,6 +748,3` | **Form:** REQ-1/2/3/4/5, INV-4/5/7, D18 · read-only list, keyed transport limits, cache and helper mount<br>**Integration:** REQ-1/2/3/4/5, INV-4/5/7, D18 · read-only list, keyed transport limits, cache and missing-state recovery; view props retain optional columns by resolved view ID. |
| `addons/crm/static/src/views/crm_search_model.js` | **Form:** `-3,0 +4`; `-6,0 +8,11`; `-21,0 +34,14`; `-24,3 +49,0`; `-28 +51,18`; `-38,4 +77,0`; `-43,2 +78,0`; `-45,0 +80,9`; `-46,0 +90,3`; `-50,4 +96,139`; `-64,4 +244,0`; `-69 +246,8`; `-77,6 +261,12`; `-86,2 +276,3`; `-99,6 +289,0`; `-105,0 +291,4`; `-115,10 +303,0`; `-126 +305`; `-129,2 +308,6`; `-133,0 +317`; `-135 +319`; `-143,2 +327,14`; `-148,4 +343,0`; `-152,0 +345,3`; `-192,5 +386,0`; `-197,0 +388,6`; `-210,3 +406,41`; `-214,4 +447,0`; `-219,2 +449,8`; `-223 +458,0`; `-231,5 +465,0`; `-236,0 +467,3`<br>**Integration:** `-6,0 +7,11`; `-21,0 +33,14`; `-24,3 +48,0`; `-28 +50,18`; `-38,4 +76,0`; `-43,2 +77,0`; `-45,0 +79,6`; `-46,0 +86,3`; `-50,4 +92,116`; `-64,4 +217,0`; `-69 +219,8`; `-77,6 +234,12`; `-86,2 +249,3`; `-99,6 +262,0`; `-105,0 +264,4`; `-115,10 +276,0`; `-126 +278`; `-129,2 +281,6`; `-135 +291`; `-143,2 +299,14`; `-148,4 +315,0`; `-152,0 +317,3`; `-192,5 +358,0`; `-197,0 +360,6`; `-210,3 +378,41`; `-214,4 +419,0`; `-219,2 +421,8`; `-223 +430,0`; `-231,5 +437,0`; `-236,0 +439,3` | **Form:** REQ-1/2/4, INV-4/5/7, D2 · restore saved team, search and extent, including history on Back<br>**Integration:** REQ-1/2/4, INV-4/5/7, D2 · restore snapshots, team scope and saved search provenance |
| `addons/crm/tests/__init__.py` | `-21,0 +22,4` | REQ-7 · import the four new offline test modules |
| `addons/crm/wizard/crm_lead_lost_views.xml` | `-7 +7` | REQ-2/3, INV-5/7 · Lost wizard controller selection |
| `addons/web/static/src/core/crypto.js` | `-5,0 +6,37`; `-9,8 +46,5` | REQ-1/4, INV-4, D3 · native read keys and key wrapping |
| `addons/web/static/src/core/network/rpc_cache.js` | **Form:** `-4,0 +5,14`; `-23,0 +38`; `-29,0 +45`; `-36,0 +53,4`; `-99,0 +120,15`; `-111,0 +147`; `-115,0 +152`; `-130,0 +168,13`; `-138 +188,4`; `-140,0 +194`; `-143 +197`; `-145,0 +200,8`; `-147,0 +210,2`; `-188,0 +253,3`; `-202,2 +269`; `-207,19 +273`; `-231,2 +279,4`<br>**Integration:** `-4,0 +5`; `-23,0 +25`; `-29,0 +32`; `-36,0 +40,4`; `-111,0 +119`; `-115,0 +124`; `-130,0 +140,13`; `-138 +160,4`; `-140,0 +166`; `-143 +169`; `-145,0 +172,8`; `-147,0 +182,2`; `-188,0 +225,3`; `-202,2 +241`; `-222,2 +260`; `-231,2 +268,4`<br>**Destination disk reference:** lines 9–12 within `-4,0 +5,30` | **Form:** REQ-1, INV-7, D18 · opt-in provenance and refresh handling; cache-only lookups share the existing disk read and invalidation<br>**Integration:** REQ-1, D18 · optional provenance and failed-refresh handling for opted-in reads<br>**Destination disk reference:** REQ-1 · share `getRPCDiskReference` with offline boot checks without changing the transport or stored keys |
| `addons/web/static/src/core/offline/offline_plugin.js` | **Form:** `-2 +1,0`; `-16,0 +16,14`; `-19,0 +33`; `-21 +35,2`; `-24,0 +40,24`; `-60,2 +99,2`; `-63,2 +102,17`; `-77 +131`; `-78,0 +133,3`; `-80,0 +138,27`; `-95,2 +179,21`; `-105,0 +209`; `-107 +211`; `-118 +222,6`; `-122,11 +231,2`; `-141 +240,0`; `-172,0 +272,2`; `-174,0 +276,2`; `-202,2 +305`; `-205,10 +306,0`; `-216,2 +308,30`; `-229,0 +350,7`; `-238 +365`; `-251,11 +378,7`; `-263 +386,42`; `-264,0 +429`; `-271,0 +437,3`; `-298 +466,3`; `-301,3 +471,5`; `-307,14 +479,7`; `-324 +489,7`; `-327,3 +498,5`; `-345 +518`; `-348 +521`; `-354 +527`; `-357 +530`; `-376,2 +549,73`; `-380,5 +623,0`; `-386,3 +625,19`; `-390,9 +645,10`; `-400 +656`; `-474,0 +731,483`; `-479 +1218,4`<br>**Integration:** `-2 +1,0`; `-6,0 +6`; `-12,0 +13`; `-16,0 +18,14`; `-19,0 +35,2`; `-21 +38,2`; `-24,0 +43,36`; `-50,0 +105`; `-60,2 +115,2`; `-63,2 +118,17`; `-77 +147`; `-78,0 +149,3`; `-80,0 +154,27`; `-95,2 +195,21`; `-105,0 +225`; `-107 +227`; `-118 +238,6`; `-122,11 +247,2`; `-141 +256,0`; `-172,0 +288`; `-174,0 +291,2`; `-202,2 +320`; `-205,10 +321,0`; `-216,2 +323,31`; `-229,0 +366,7`; `-238 +381`; `-251,11 +394,39`; `-263 +434,10`; `-264,0 +445`; `-271,0 +453,6`; `-296,0 +484,2`; `-298,2 +487,12`; `-301,3 +499,0`; `-306,2 +502,4`; `-309,0 +508,5`; `-311,10 +514,19`; `-324 +536,13`; `-327,3 +551,31`; `-345,7 +597,7`; `-354 +606`; `-357 +609`; `-376,2 +628,73`; `-380,5 +702,0`; `-386,3 +704,19`; `-390,8 +724,8`; `-398,0 +733,5`; `-400 +739,3`; `-474,0 +816,504`; `-479 +1324,4` | **Form:** REQ-1/3/4, INV-1/2/3/4/6, D2/D3/D11/D13 · journal sender, connectivity, scoped visits and many2x, legacy exclusion<br>**Integration:** REQ-1/3/4, INV-1/2/3/4/6, D2/D3/D11/D13 · journal sender, connectivity, scoped visits and many2x, legacy exclusion. REQ-3/REQ-4, D2: wait for saved visits and search writes (175–176, 285–286, 319–354, 393–446, 703–742). D3: wait for many2x writes, decode each label once and check the owner alongside the cache read (484–582, 597–604). REQ-2, INV-5: show a warning when the legacy queue refuses a claimed write (68–78, 452–458). REQ-3, INV-1/3: check eligibility before journal intake and call the retirement hook after settlement (902–939, 1275–1307). |
| `addons/web/static/src/core/session/check_identity.js` | `-3,0 +4`; `-143,0 +145` | REQ-4, INV-4, D16 · end owner before identity-dialog logout |
| `addons/web/static/src/service_worker.js` | **Current worker:** `-4,3 +4,2`; `-8 +7,20`; `-10,0 +29,16`; `-12,6 +46,20`<br>`-21,3 +69,32`; `-24,0 +102,3`; `-26,9 +106,35`; `-36,2 +142`; `-39,3 +144,2`; `-43,12 +147,4`; `-56,5 +152,11`; `-62,3 +164,26`; `-66,3 +191,82`; `-70 +274,44`<br>`-78,6 +325,30`; `-85,11 +356,19`; `-96,0 +376,2`; `-98,3 +379,135`; `-103 +516,8`; `-105 +525,177`<br>`-130,0 +727`; `-131,0 +729,17`; `-133,2 +747,2`; `-136 +750,25`; `-139,0 +778,27`<br>`-213,0 +879,543`; `-215,0 +1424`; `-231,2 +1440,6` | REQ-1/5, D15 · registration scope, cache name, install and activation<br>REQ-1/4, INV-4, D15 · authenticated shell, bounded manifest, offline document binding and asset reads<br>REQ-1/4/5, INV-4/7, D15/D16 · navigation, redirect authority and cache cleanup<br>REQ-1/4, INV-4/7, D15/D16 · navigation fallback, logout interception and offline-only asset routing<br>REQ-1/4/5, INV-4/7, D15/D16 · typed asset preparation and reuse, session messages and epoch teardown |
| `addons/web/static/src/start.js` | **Form:** `-3,0 +4,7`; `-7,2 +14`; `-36,2 +42,6`; `-41 +51,26`; `-65,0 +101,7`<br>**Integration:** `-3,0 +4,7`; `-36 +43,5`; `-41 +52,22`; `-65,0 +98,7` | **Form:** REQ-1/4, INV-4/7, D4/D5 · before-mount checks, offline read key, native cache opt-out and deferred owner registration<br>**Integration:** REQ-1/4, INV-4/7, D4/D5 · before-mount checks, offline read key and deferred owner registration |
| `addons/web/static/src/views/view_service.js` | **Historical integration:** `-44,0 +45,29`; `-69,37 +98,4` | The earlier integration extracted the view request builder outside the planned map. The cold boot fix restores the pinned file. |
| `addons/web/static/src/webclient/actions/action_plugin.js` | `-1627 +1627` | REQ-3, INV-3/7, D17 · optional callback at `call_button` |
| `addons/web/static/src/webclient/menus/menu_service.js` | `-1 +1`; `-2,0 +3,11`; `-4 +15`; `-48 +58,0`; `-50,2 +60,8`; `-52,0 +69,11`; `-54,2 +81,9`; `-57,3 +91,6`; `-64 +101,3`; `-70 +109` | REQ-4, INV-4, D4 · scoped cache version, row, refresh and late-response fence |
| `addons/web/static/src/webclient/user_menu/user_menu_items.js` | `-12,0 +13`; `-123,0 +125` | REQ-4, INV-4, D16 · end owner before user-menu logout |

The form record captures partner expectations before a strict save. The model attaches provenance and the controller gates actions. In **Form**, lines 47–195 cover draft merging, save acceptance and eligible edits (REQ-2/3/4). Lines 260–416 cover scoped revalidation and settlement reads (REQ-1/3/4). Lines 418–658 cover provenance, snapshots and pending values (REQ-1/2/3/4). Lines 866–1182 guard actions and handle Back (REQ-1/2/3/4/5). The kanban model restores the saved board and applies overlays before the grouped-move and reload hooks.

In the offline plugin, **Form** records setup, keys and connectivity at 16–276, scoped reads at 305–429 and 466–656, and legacy exclusions at 437–439 and 1218–1221. Guarded intake, sending and settlement are at 731–1213. **Integration** records setup, imports, error handling, keys and connectivity at 6–294. Scoped visits and many2x reads and writes are at 319–446, 484–582, 597–616 and 628–742. Legacy exclusions are at 452–458 and 1324–1327; guarded intake, sending and settlement are at 816–1318.

The worker row uses the current worker blob, not the earlier Form or Integration records. A private Git index seeded at the pin and overlaid with only `service_worker.js` (`e2e67c5dabf5`) gave **28 hunks and 0 churn lines** with `git diff --cached --unified=0 --diff-algorithm=minimal a240a91eb01223f59190f4853f748d675f68eaf2`. The churn check strips whitespace and compares each removed line with the added lines in its hunk.

The checker still flags four hunk locations against its integration map: the shell-reader replacement (`-26,9 +106,35`; `-36,2 +142`; `-39,3 +144,2`) and the fetch helper insertion (`-139,0 +778,27`). The first three replace the pinned response reader used to build the cached shell. The fourth implements tagged offline asset reads for the fetch listener. This is worker-only evidence, not a full staged audit or approval of those locations.

The source notes from `f09392d6a10` describe scoped cache and sender changes. They do not update the recorded line numbers. The result map preserves request scope for autocomplete and RPC cache callback copies. Search More must match the original reply's ordered IDs and labels. Related choice reads wait for pending writes to the same scoped table. They fence the disk read and recheck the durable owner before returning choices, even if the owner-end notice has not reached the tab.

`OfflinePlugin.setup` stops sending on a journal version change and offers a localized Reload in a sticky notification. The stock button stays usable offline and reloads only on selection. `bootKeyed` reconciles local work and checks readiness on desktop only when there is a backlog.

`OfflineJournal.intake` commits acceptance before sending. `startTrace` reserves the durable attempt marker; trace I/O does not control acceptance or settlement. `_sendKeyed` rechecks scope and readiness at launch. See the [journal mapping](offline_traceability.md#durable-write-journal) for the current keys, retry replacement and reply proof.

### Added paths

| Path | Recorded added lines | Requirement and §§0.2.6/0.7.1 role |
| --- | --- | --- |
| `addons/crm/controllers/offline.py` | 1–829 | REQ-3/4/5, INV-3/4/7 · guard, routes, readiness, metrics and worker |
| `addons/crm/doc/offline_dashboard.json` | 1–216 | REQ-7 · §0.10.2, one panel per metric |
| `addons/crm/doc/offline_decision_log.md` | **Form:** 1–101<br>**Integration:** 1–134 | **Form:** REQ-8 · §0.10.3, rationale and deviations<br>**Integration:** REQ-8 · §0.10.3, rationale and deviations, including fixed reasons by control kind and pending preview lifetime |
| `addons/crm/doc/offline_report.md` | 1–287 | REQ-8 · §0.11.1, release evidence and limits |
| `addons/crm/doc/offline_traceability.md` | 1–152 | REQ-4/6/8 · §0.10.3, both directions of persistence mapping |
| `addons/crm/models/crm_offline_journal.py` | 1–17 | REQ-3/6, INV-3 · server journal fence |
| `addons/crm/models/crm_offline_operation.py` | 1–82 | REQ-3/6, INV-3 · ledger, retention and metrics |
| `addons/crm/static/src/offline/crm_chatter_offline.js` | 1–735 | REQ-1/2/3/4, INV-4/5 · scoped capture, note and mark-done transport, pending badges |
| `addons/crm/static/src/offline/crm_chatter_offline.xml` | 1–52 | REQ-1/4/5, INV-4/7 · history/activities age and gaps; REQ-3/5 · pending or refused notes |
| `addons/crm/static/src/offline/crm_install_item.js` | **Form:** 1–53<br>**Integration:** 1–36 | **Form:** REQ-5 · small-screen item using the existing scoped installer<br>**Integration:** REQ-5 · native mobile menu link to the existing scoped installer, regardless of the current app |
| `addons/crm/static/src/offline/crm_kanban_quick_create.js` | **Form:** 1–201<br>**Integration:** 1–214 | **Form:** REQ-1/2/3/4/5, INV-1/4/5/7 · inline defaults, scoped acceptance, unload warning and saved-view refusal<br>**Integration:** REQ-2/3/5, INV-1/5/7 · inline create without offline onchange |
| `addons/crm/static/src/offline/crm_kanban_record.js` | **Form:** 1–165<br>**Integration:** 1–260 | **Form:** REQ-2/4/5, INV-4/5/7 · pending card and revocation guard<br>**Integration:** REQ-2/3/4/5, INV-4/5/7 · pending card, scope guard and eligible stage moves |
| `addons/crm/static/src/offline/crm_kanban_record.xml` | **Form:** 1–59<br>**Integration:** 1–73 | **Form:** REQ-2/4/5, INV-4/5/7 · badges and pending preview<br>**Integration:** REQ-2/4/5, INV-4/5/7 · pending state, named preview and keyboard stage controls |
| `addons/crm/static/src/offline/crm_keyed_orm.js` | **Form:** 1–260<br>**Integration:** 1–161 | **Form:** REQ-2/3/4, INV-1/3/4/5/7 · keyed transport, record-bound acceptance and ordinary reply-loss handling<br>**Integration:** REQ-2/3/4, INV-1/3/4/5/7 · keyed transport and ordinary fallback |
| `addons/crm/static/src/offline/crm_lead_lost_form.js` | 1–110 | **Form:** REQ-2/3/5, INV-1/3/5/7 · protected Lost intent and native wizard save without offline fallback<br>**Integration:** REQ-2/3/5, INV-1/3/5/7 · guarded mobile wizard intent and interrupted opening handoff |
| `addons/crm/static/src/offline/crm_lost_offline_dialog.js` | **Form:** 1–120<br>**Integration:** 1–109 | **Form:** REQ-2/3/4/5, INV-1/4/5 · scoped reasons, closing note and dismissal guard during intake<br>**Integration:** REQ-2/3/4/5, INV-1/4/5 · one lead, saved reasons and closing note |
| `addons/crm/static/src/offline/crm_lost_offline_dialog.xml` | **Form:** 1–56<br>**Integration:** 1–43 | **Form:** REQ-2/5, INV-5 · offline Lost focus and disabled close controls during intake<br>**Integration:** REQ-2/5, INV-5 · offline Lost modal and focus |
| `addons/crm/static/src/offline/crm_offline_boot_check.js` | **Form:** 1–142<br>**Integration:** 1–137 | **Form:** REQ-1/4/5, INV-4/7 · check readiness and resolve the saved route before mounting<br>**Integration:** REQ-1/4/5, INV-4/7 · recovery route and readiness before startup |
| `addons/crm/static/src/offline/crm_offline_capabilities.js` | 1–293 | REQ-2/4, INV-4/5/7 · capability and field decisions |
| `addons/crm/static/src/offline/crm_offline_gate.js` | **Form:** 1–402<br>**Integration:** 1–537 | **Form:** REQ-2/4/5, INV-5/7 · capture across views and overlays (F2)<br>**Integration:** REQ-2/4/5, INV-5/7 · capture across views and overlays (F2). Describe refused controls, not dialog containers, and group visible refusals by kind using the activation decision. |
| `addons/crm/static/src/offline/crm_offline_helper.js` | **Form:** 1–162<br>**Integration:** 1–138 | **Form:** REQ-1/4/5, INV-4/7 · saved action lookup, Back and unavailable-lead notice even online<br>**Integration:** REQ-1/4/5, INV-4/7 · saved alternatives and Back |
| `addons/crm/static/src/offline/crm_offline_helper.xml` | 1–22 | **Form:** REQ-1/4/5, INV-4/7 · missing-data recovery controls<br>**Integration:** REQ-1/2/4/5, INV-4/5/7 · missing-data recovery; mark the saved-search explanation for the reasons panel |
| `addons/crm/static/src/offline/crm_offline_markers.xml` | **Form:** 1–151<br>**Integration:** 1–213 | **Form:** REQ-2/4/5, INV-5/7 · mark eligible controls only<br>**Integration:** REQ-2/4/5, INV-5/7 · check degraded mode first and keep eligibility separate from refusal. Mark Quick Add at KanbanHeader, extend CRM progress, retain the saved rotting badge and wire the install link's menu-close callback. |
| `addons/crm/static/src/offline/crm_offline_operations.js` | **Form:** 1–434<br>**Integration:** 1–500 | **Form:** REQ-1/2/3/4, INV-2/3/4/5 · guarded intent/result mapping and scoped labels for pending edits<br>**Integration:** REQ-2/3/4, INV-2/3/4/5 · guarded request and result mapping; project pending batch fields by target and identify the blocked entry's prerequisite action |
| `addons/crm/static/src/offline/crm_offline_reasons.js` | **Form:** 1–195<br>**Integration:** 1–249 | **Form:** REQ-1/2/3/4/5 · translated reasons and freshness/status copy<br>**Integration:** REQ-1/2/3/4/5, INV-4/5 · fixed labels by control kind, 24-hour saved times, distinct pause terms and the rep's own refused selections |
| `addons/crm/static/src/offline/crm_offline_review.js` | **Form:** 1–160<br>**Integration:** 1–230 | **Form:** REQ-3/4/5, INV-4 · inspect, retry or discard; project Lost feedback as text<br>**Integration:** REQ-3/4/5, INV-2/4 · show the active send and authorized pending labels; render note and Lost feedback as text. Limit Open, retry and discard to the current scope and report failures in the row. |
| `addons/crm/static/src/offline/crm_offline_review.xml` | **Form:** 1–82<br>**Integration:** 1–87 | **Form:** REQ-3/4/5, INV-4/7 · review states and recovery actions<br>**Integration:** REQ-3/4/5, INV-4/7 · Review states and recovery actions; disable busy row controls and isolate the direction of notices and errors |
| `addons/crm/static/src/offline/crm_offline_service.js` | **Form:** 1–1581<br>**Integration:** 1–1661 | **Form:** REQ-1/3/4/5, INV-4/5/7 · startup prerequisites, scope revalidation, unavailable-lead invalidation and mounted settlement signals<br>**Integration:** REQ-1/2/3/4/5, INV-4/5/7 · revalidation, status, readiness, gate lifecycle and scoped worker. Filter Review targets by scope, recheck Open, expose the active send key and clear insecure loss state on reconnect. |
| `addons/crm/static/src/offline/crm_offline_status.js` | **Form:** 1–117<br>**Integration:** 1–115 | **Form:** REQ-1/3/4/5, INV-4/7 · queue status, age, reasons and review<br>**Integration:** REQ-1/2/3/4/5, INV-4/5/7 · queue, age and Review; refresh reasons from live controls and match pending fields to each batch target |
| `addons/crm/static/src/offline/crm_offline_status.scss` | 1–12 | REQ-5, INV-7 · offline status/review styles |
| `addons/crm/static/src/offline/crm_offline_status.xml` | **Form:** 1–55<br>**Integration:** 1–67 | **Form:** REQ-1/3/4/5, INV-4/7 · status and control panel mount<br>**Integration:** REQ-1/2/3/4/5, INV-4/5/7 · panel mount and labelled reason rows; unsaved view switches stay focusable without an availability marker |
| `addons/crm/static/src/offline/crm_offline_store.js` | 1–649 | REQ-1/4, INV-4/6 · encrypted saved data and epoch/company scope |
| `addons/crm/static/src/views/crm_form/crm_form.xml` | **Form:** 1–54<br>**Integration:** 1–38 | **Form:** REQ-1/4/5, INV-4/7 · status, withheld form and sanitized navigation<br>**Integration:** REQ-1/2/4/5, INV-4/5/7 · status slot, held or missing data recovery and eligible mobile form controls |
| `addons/crm/static/tests/crm_offline_capabilities.test.js` | **Form:** 1–964<br>**Integration:** 1–1829 | **Form:** REQ-1/2/5/7, INV-5 · F2 capability enforcement, phone pickers and offline progress<br>**Integration:** REQ-2/7, INV-5 · F2 checks for mounted controls, refused variants, and gate teardown. Live reasons stay separate by kind without repeats within a kind. |
| `addons/crm/static/tests/crm_offline_chatter.test.js` | **Form:** 1–607<br>**Integration:** 1–1380 | REQ-1/3/4/7 · F3, V18 and V19 client behavior |
| `addons/crm/static/tests/crm_offline_lost.test.js` | **Form:** 1–640<br>**Integration:** 1–664 | **Form:** REQ-2/3/4/7, INV-5/7 · protected Lost, dialog dismissal and dropped native replies<br>**Integration:** REQ-2/3/4/7, INV-5 · offline dialog, online Lost intent, mobile cutover, unchanged desktop wizard and refusal when lost reasons are not saved |
| `addons/crm/static/tests/crm_offline_operations.test.js` | **Form:** 1–1125<br>**Integration:** 1–1199 | **Form:** REQ-3/4/7, INV-1/3/4 · guarded requests, save acceptance, unload ownership and settlement<br>**Integration:** REQ-3/4/7, INV-3/4 · guarded requests and keyed settlement; check the active session-expiry sentence |
| `addons/crm/static/tests/crm_offline_quick_create.test.js` | **Form:** 1–783<br>**Integration:** 1–911 | **Form:** REQ-1/2/3/4/7, INV-1/4/5 · V8/V9 and G9 client coverage, defaults, unload and view-load failures<br>**Integration:** REQ-2/3/5/7, INV-5 · quick-add cutover, pending preview and dependent moves (V8/V9, G9) |
| `addons/crm/static/tests/crm_offline_search.test.js` | **Form:** 1–847<br>**Integration:** 1–696 | **Form:** REQ-1/4/7, INV-4/7 · saved extent, Back with both action cache keys and revoked-form recovery<br>**Integration:** REQ-1/2/4/5/7, INV-4/5/7 · saved extent, search and team scope. Check focusable refusal, HTTPS guidance without a readiness request, recovery after reconnect, the leave veto and optional columns under the resolved List view ID. |
| `addons/crm/static/tests/crm_offline_status.test.js` | **Form:** 1–1147<br>**Integration:** 1–1217 | **Form:** REQ-1/3/4/5/7, INV-4/7 · P1 visibility, F2/F4/F10, mounted settlement, draft discard and scoped form reads<br>**Integration:** REQ-1/3/4/5/7, INV-2/4/7 · visibility, reachable Review actions, scope and feedback, and dark/RTL checks (F2/F4/F10). Read the native journal independently to check tail retry, cascade discard and protection of pending or paused work. |
| `addons/crm/static/tests/tours/crm_offline_mobile_tour.js` | **Form:** 1–432<br>**Integration:** 1–413 | **Form:** REQ-5/7 · checkpoint B, F4/F5 mobile flow and Space activation of the pending preview<br>**Integration:** REQ-2/5/7, INV-5 · checkpoint B, F4 and F5 mobile flow; activate the install link by touch and exercise rotting refusal by touch and Enter |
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
| `addons/crm/tests/test_crm_offline_guard.py` | **Form:** 1–769<br>**Integration:** 1–954 | REQ-3/4/7, INV-3/4 · guard outcomes and effects |
| `addons/crm/tests/test_crm_offline_ledger.py` | 1–316 | REQ-3/4/6/7, INV-3 · ledger, fence, access and retention |
| `addons/crm/tests/test_crm_offline_routes.py` | 1–457 | REQ-4/5/7 · readiness, auth, worker and fail-closed F8 |
| `addons/crm/tests/test_crm_offline_ui.py` | **Form:** 1–485<br>**Integration:** 1–609 | **Form:** REQ-5/7, INV-7 · B plus F4/F5 mobile and desktop checks, including native Space and touch input<br>**Integration:** REQ-2/5/7, INV-5/7 · Chrome HttpCase checks the installer tab and no lead request on rotting refusal. On healthy desktop, detect any offline chatter UI, including attribute-only changes, and identify priming by request shape rather than page size. |
| `addons/web/static/src/core/offline/offline_journal.js` | 1–817 | REQ-3/4, INV-1/2/4/6, D1/D6/D9/D10 · durable intake, retirement and traces |
| `addons/web/static/src/core/offline/offline_scope.js` | 1–676 | REQ-1/4, INV-4, D2–D4/D16/D19 · owner, keys, boot and logout |
| `addons/web/static/tests/core/network/rpc_cache_provenance.test.js` | **Form:** 1–398<br>**Integration:** 1–364 | **Form:** REQ-1/7, INV-7, D18 · saved time/source, native default and cache-only lookup without network<br>**Integration:** REQ-1/7, D18 · saved time/source and native default |
| `addons/web/static/tests/core/offline/offline_journal.test.js` | 1–720 | REQ-3/4/7, INV-1/2/4/6 · journal transactions, format and traces |
| `addons/web/static/tests/core/offline/offline_keyed_queue.test.js` | 1–789 | REQ-3/4/7, INV-1/2/3/4/7 · sender eligibility and settlement |
| `addons/web/static/tests/core/offline/offline_scope.test.js` | 1–875 | REQ-1/4/7, INV-4 · epoch, boot, keys and logout |
| `addons/web/static/tests/core/offline/offline_store_scoping.test.js` | **Form:** 1–451<br>**Integration:** 1–724 | REQ-4/7, INV-4, D2–D4 · owner and company-scoped reads |
| `addons/web/static/tests/webclient/actions/action_button_rpc.test.js` | 1–238 | REQ-3/7, INV-7, D17 · injectable transport and native path |
| `addons/crm/doc/offline_pull_request.md` | **Form:** 1–313<br>**Integration:** 1–424 | **Form:** REQ-8 · §§0.10.4–0.10.5, review evidence<br>**Integration:** REQ-8 · §§0.10.4–0.10.5, review evidence and hunk trace |

### Pipeline and acceptance source notes

The notes describe the reviewed code and tests. The coordinates above belong to the earlier trace and do not locate these later changes.

| Area | Reviewed source and limits |
| --- | --- |
| Held Pipeline loads and List recovery | `crm_control_panel.js` tracks connection loss during a Pipeline view switch so an unrelated successful request cannot hide a held read. `crm_kanban_model.js`, `crm_kanban_view.js` and `crm_list_view.js` show the helper for missing or unusable pages without waiting for the held request (D5-F08, FE3-F08). Back and saved alternatives require the current scope. A saved empty List stays a normal empty list. CRM List tracks the matching refresh and keeps the helper when it fails. |
| Read-only List and mobile layout | `crm_list_view.js` refreshes the age label on mount, hides bulk selectors while degraded and never marks List New as available offline (QA1-F05, D2-F05). `crm_kanban_view.js` restores grouped mobile scroll after mount. |
| Cold Pipeline and Back | `crm_offline_boot_check.js`, `crm_offline_service.js`, `crm_offline_store.js` and `offline_scope.js` check scoped action and view data before mount. Readiness keeps the exact request parameters; replies stay in the existing RPC cache. The verified boot choice restores List, Kanban or a saved lead form. `crm_search_model.js` restores native facets and exact page options; `crm_offline_status.xml` reuses the Web facet template. The legacy team key is fenced for all CRM consumers, including late callbacks (QA4-F01, C4-F12). Back rechecks the selected view before leaving recovery. Offline progress omits recurring revenue if its permission is not saved. |
| Pending create and dependent settlement | `crm_kanban_model.js` reads pending creates from the owner journal at first load. `crm_kanban_view.js` and `crm_kanban_record.xml` use a read-only pending lane when a stage or board is missing. The pending card’s title button stays available and receives focus before the preview opens. An authorized board reload waits for dependent settlement rather than treating the create reply as final placement (D3-F14, QA1-F07). |
| Card admission, stage moves and saved totals | `crm_kanban_model.js` checks card fields before autosave mutates them and checks selected cards and destinations against the saved board (C4-F06, C4-F08). `crm_kanban_renderer.js` uses `canMoveRecords` for stage-only admission and checks the hit column. `crm_offline_status.scss` lets the pointer reach the column beneath a lifted card (D2-F04, QA4-F10). The renderer reports saved column gaps without counting pending cards (D5-F13). |
| Form and quick-create transport | `crm_form.js`, `crm_keyed_orm.js` and `crm_kanban_quick_create.js` bind local acceptance to the native record and save. Online drafts keep native onchange values; offline drafts leave untouched defaults to the server. A waiting caller handles its first response without a duplicate overlay. A mounted form refreshes through an authorized read after settlement, keeping dirty values and recomputing its evaluation context. These source checks do not replace a committed replay. |
| Shared cache provenance | `rpc_cache.js` declares the provenance type on one line and reports `savedAt` at fulfillment. Older rows fall back to `timestamp`; expiry still starts at request time (API1-F07, D1-F09). The Pipeline revision removes the shared refresh-error opt-in. The earlier Form and Integration hunk rows still describe that option (D2-F07). The comment table records the earlier type flags. |
| Focused regressions | CRM Hoot cases exercise card and destination guards, pending recovery and dependent settlement, saved column gaps, exact cold List and facets, team-key fencing, and held and unusable reads. Web provenance cases check late fulfillment, legacy timestamp fallback and request-based expiry. The native tour and the gate's single-card touch helper check different fixture boundaries. Hoot does not establish trusted touch or committed server effects. |

## Comment and docstring audit

The earlier staged audit tokenized Python, parsed JavaScript and XML, scanned SCSS, and compared the extracted text with pinned blobs. It reported no parse errors. It found 38 new or changed comment blocks and 66 new or changed docstrings, counting JSDoc metadata as docstrings. It matched 217 blocks to the pin and found 40 old entries removed or changed. Those counts are historical. License, encoding and loader directives are exempt. The [ASCII punctuation guideline](../../../skills/odoo-guidelines/guidelines/comments.md) governs source prose and commit text, not Markdown punctuation or fixture data.

The mechanical search checks both comment rules, including process or acceptance terms, banners, disabled code and ticket-tagged task markers. It flagged a standalone `@override` and a changed `@typedef` in the feature paths. They are tooling annotations, but the classifier did not exempt them. The full pin comparison also had unresolved flags.

The table uses the hunk trace's checkpoint labels. **Form** cites working-tree locations or retained index evidence; the **Integration** plugin row cites `7ed31275f7b`. These dispositions do not establish a clean audit of the merged index.

| File | Comment lines and disposition | Docstring lines and disposition |
| --- | --- | --- |
| `addons/crm/controllers/offline.py` | Kept: 247: key lock spans the independent refusal commit; 383: native authorization owns company refusal; 477: activity rollback must suppress callbacks even when the caller receives False; 685: SMS wrapper passes non-SMS feedback and notes through | None |
| `addons/crm/models/crm_offline_operation.py` | None | 51: kept for purpose, output or a caller constraint |
| `addons/crm/static/src/offline/crm_chatter_offline.js` | Kept: 473: normal mail insertion can mutate the response | None |
| `addons/crm/static/src/offline/crm_kanban_quick_create.js` | **Form:** Removed: the former placeholder note (earlier line 52); no authored comment remains<br>**Integration:** Kept: 52: placeholders are not explicit input | None |
| `addons/crm/static/src/offline/crm_keyed_orm.js` | **Form:** Kept: 71: the Web error service follows nested causes. Removed: the former save-catch note (earlier line 152).<br>**Integration:** Kept: 39: global error handling follows nested causes; 152: the inherited save catch does not forward its error | **Form:** 118: kept to explain when a baseline sender is optional<br>**Integration:** 82: kept for purpose, output or a caller constraint |
| `addons/crm/static/src/offline/crm_lead_lost_form.js` | **Form:** Kept: 73: the button callback gets evaluated context without saving a wizard<br>**Integration:** Kept: 87: the forward receives evaluated context without saving a wizard | None |
| `addons/crm/static/src/offline/crm_offline_capabilities.js` | None | 252: kept for purpose, output or a caller constraint |
| `addons/crm/static/src/offline/crm_offline_gate.js` | **Form:** Kept: 238: delegated handlers can act on non-controls; 270: shared commands can take shortcut precedence; 302: Tab must not select a refused suggestion<br>**Integration:** Kept: 350: delegated handlers can act on non-controls; 382: shared commands can take shortcut precedence; 414: Tab must not select a refused suggestion | **Form:** 152: kept for purpose, output or a caller constraint<br>**Integration:** 249: kept for the disposal contract |
| `addons/crm/static/src/offline/crm_offline_operations.js` | **Form:** Kept: 84: missing partner comparison drops the forced value; 379: Save and Next identifies the next lead, not the newly created one<br>**Integration:** Kept: 84: missing partner comparison drops the forced value; 376: Save and Next returns a different lead | None |
| `addons/crm/static/src/offline/crm_offline_reasons.js` | Kept: 163: paused owners must not see counts | None |
| `addons/crm/static/src/offline/crm_offline_store.js` | Kept: 144: WebCrypto can outlive an IndexedDB task | 304: kept for purpose, output or a caller constraint |
| `addons/crm/static/src/views/crm_kanban/crm_kanban_model.js` | **Form:** Kept: 694: the native multi-save catch consumes one shared slot synchronously<br>**Integration:** Kept: 730: native multi-save reuses one catch slot synchronously | None |
| `addons/crm/static/src/views/crm_list/crm_list_view.js` | Kept: 529: inherited fallback mounts without props | None |
| `addons/crm/static/src/views/crm_search_model.js` | None | **Form:** 234: kept `@override` metadata; the docstring check still flags it<br>**Integration:** 207: retained override metadata; mechanical flags remain |
| `addons/crm/static/tests/crm_offline_operations.test.js` | **Form:** Kept: 86: owner binding and connections last for the page; 1119: an ended epoch cannot rejoin<br>**Integration:** Kept: 85: storage lifetime follows the page; 1013: an ended epoch cannot rejoin | None |
| `addons/crm/static/tests/crm_offline_search.test.js` | **Form:** Kept: 801: mock history cannot change the native boot URL<br>**Integration:** Kept: 538: mock history cannot change the native boot URL | None |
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
| `addons/web/static/src/core/network/rpc_cache.js` | **Destination:** Kept: 9: disk lookups must match the transport's table and key | **Form:** 35–47: kept the cache options type and epoch units; the docstring check still flags the `@typedef`<br>**Integration:** 22–34: retained cache options type and epoch units; mechanical flags remain |
| `addons/web/static/src/core/offline/offline_journal.js` | Kept: 130: an idle transaction can close before WebCrypto finishes | None |
| `addons/web/static/src/core/offline/offline_plugin.js` | **Form:** Kept: 55: insertion order encodes search recency; 473: epoch scoping keeps queued cache writes in their partition; 1030: the next sender wakeup handles a failed journal read; 1088: transparent identity retry would bypass the journal<br>**Integration:** Kept: 58: insertion order encodes search recency; 739: the visited signal observes only top-level entries; 1124: the next sender wakeup handles a failed journal read; 1183: identity confirmation must not replay outside the journal | **Form:** Kept: 131: visited items belong to the current read scope; 230–235: controls use tab visits while saved visits load; 731: readiness follows authenticated revalidation<br>**Integration:** 147, 246–251, 816: kept for purpose, output or a caller constraint |
| `addons/web/static/src/core/offline/offline_scope.js` | Kept: 136: worker cleanup is not the authority fence; 168: an unbound worker navigation can expire before render; 253: storage failure cannot restore local access | None |
| `addons/web/static/src/service_worker.js` | **Current worker:** 747 keeps the local reason for checking `Accept` when browsers omit navigation mode. Directives: 1 and 3 unchanged; 4 declares `importScripts` to ESLint. Comments at 320–322, 704, 708 and 1427 match the pin. | Unchanged from the pin: 805–811, 814–821 and 838–851. The checker still flags the inherited `@type` entry at 810. |
| `addons/web/static/src/webclient/menus/menu_service.js` | Kept: 66: versioning prevents old owner data from being read | None |
| `addons/web/static/tests/core/offline/offline_journal.test.js` | Kept: 64: the fault must follow the schema writes | None |

Removed or replaced pinned blocks, by **old** line:
- `crm_form.js`: 6–22, 30, 31, 35, 36.
- `crm_kanban_model.js`: 12–17, 20, 28.
- `crm_search_model.js`: 24–26, 38–41, 43–44, 50–53, 64–67, 77–82, 86, 99–104, 115–124, 129, 148–151, 192–196, 210–212, 214–217, 219, 220, 223, 231–235.
- `offline_plugin.js`: 77, 121–135, 206, 211, 259, 260, 380–384, 388.
- `rpc_cache.js`: 21–31, 218–219.
- `service_worker.js` (current): removed the old install and cache notes at pinned lines 13, 15, 45 and 62. The shorter note at current line 747 keeps the reason from pinned line 133. The old line-3 directive stays unchanged and sits next to the new line-4 directive, though the parser reports them as one replaced block. The earlier opaque-redirect note is gone; the redirect rationale is in the decision log.

These removals are limited to the form, kanban, search, provenance, queue and worker changes. Neither the earlier audit nor the form checkpoint's recheck found prohibited process terms or non-ASCII punctuation in the feature comments they checked. The historical digest-bound rerun flagged tooling annotations at `crm_search_model.js:207` and `rpc_cache.js:22`; Form recorded the annotations at `crm_search_model.js:234` and `rpc_cache.js:35`. The earlier rerun left 63 comment records, 80 source-volume records and 85 other prose path records pending. It accepted the prose record for that index, not the whole-set gate.

## Prose validation

Technical review gives V2, V3, V6 and V7 priority, with V1 and V5 at reduced weight. Short-form review scores V2 (Do not ramble), V3 (Keep it simple) and V6 (Say what you mean). Code, inline code and credited quotations are excluded. This section is the validator record, not part of the prose scored for this review.

### Technical text: final release evidence

| Piece | Verdict | V1–V12 | A1–A10 |
| --- | --- | --- | --- |
| Pull request review | **CLEAN** | All pass | All applicable principles pass; A7 does not apply. |
| Release report | **CLEAN** | All pass | All applicable principles pass; A7 does not apply. |

The report draft scored **CLEAN** with one soft issue (V6, Say What You Mean): “No dark-mode check established a result on a true dark surface.” The revision reads, “These runs did not verify true dark mode.” It states what remains unverified without repeating the palette description. No violations remain in the revised passages.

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
| Pull request review · A8 Anticipate Reader Questions | “The earlier Form and Integration hunk and comment rows still record that option (D2-F07).” | “The earlier Form and Integration hunk rows still describe that option (D2-F07). The comment table records the earlier type flags.” Tells the reader which record supports each claim. |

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
| [Pull request trace](#wave-1-cold-boot-hunk-trace) | **CLEAN** | Names the checkpoint base and ties each hunk to its role. Does not imply a new audit of the delivery index. |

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

The review used exact blobs from a private index, not the delivery index. The staged parser read the decision log and release report, the changed PR paragraphs, and `run_gate.py`'s help epilog. Each scorecard matched the extracted text. Unchanged HTML line breaks in the historical PR tables prevent the parser from reading the whole PR. This is limited text evidence, not a final staged audit pass: the delivery branch does not descend from the pin.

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

For each message below, V2 (Do not ramble), V3 (Keep it simple) and V6 (Say what you mean) pass: **CLEAN**, no rewrites. `{0}` is the run label supplied at runtime. The direct rejection prints both lines on stderr and exits 1.

| Source | Exact operator text or template |
| --- | --- |
| `suite_report.py`, direct invocation | “Use the gate launcher from the checkout root:” then `python addons/crm/tests/offline_gate/run_gate.py --help`. |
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
| PR worker evidence · V2 Do not ramble; V7 Pity the reader (soft) | “A later verified shell for the same owner and registry version can restore access to it. Precache uses session credentials only for shell-declared versioned bundles and the two versioned Odoo icon fonts.” | Applied: “A verified shell requested after the redirect can clear the block for the same owner and registry version.”<br><br>“Precache uses session credentials only for shell-declared versioned JavaScript and CSS bundles, plus the two versioned Odoo icon fonts.” The rewrite names what lifts the block and starts the asset rules in a new paragraph. |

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

### Phone drag in the reconnection gate: prose review

**CLEAN.** Both decision-log rows pass V1–V12 and A1–A6/A8–A10; A7 does not apply. The two drop diagnostics pass V2, V3 and V6. They distinguish where the card appeared from where the replay committed it. No rewrites were needed.

### CRM cache clear during access checks: prose review

**CLEAN.** The decision row passes V1–V12 and A1–A6/A8–A10. A7 does not apply. The row distinguishes a successful purge from a successful access check. No rewrites were needed.

### Saved lead state buttons: prose review

**CLEAN.** The state-button decision passes V1–V12 and A1–A6/A8–A10. A7 does not apply. The row distinguishes opening a lead from saving its offline copy. No rewrites were needed.

### Disk-first boot test: prose review

**CLEAN.** The decision row passes V1–V12 and A1–A6/A8–A10. A7 does not apply. The row distinguishes the mobile action default from a view the rep selects. No violations remain.

### Current checkpoint delta: refusal-gate-and-strings copy

**Short-form · C07-F04 (RV-01, RV-03).** The ten reviewed strings score **NEEDS WORK → NEEDS WORK**: the final set has three hard and five soft findings, all on wording the AAP fixes. The two applied rewrites are **CLEAN** (V2, V3 and V6 pass for both). This review does not rescore the whole deliverable or update any gate result.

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

**AAP literals retained.** Rule 3 and AAP §0.10.4 require flagging unclear copy and recording a rewrite and reason. They do not authorize replacing text fixed by a more specific AAP section. The alternatives below are review evidence, not shipped copy.

| Principle | Exact retained copy | Suggested rewrite (not applied) | Why the rewrite reads better | Controlling AAP wording |
| --- | --- | --- | --- | --- |
| V3 Keep it simple (soft) | “Offline mode needs a secure (https) connection.” | “Connect over HTTPS to use offline mode.” | States the required protocol as an action. | §0.5.4, Insecure context: prescribes this status line on a dropped connection. |
| V3 Keep it simple (soft) | “The connection dropped before Odoo confirmed this change. It was not queued; check the lead once you're back online.” | “The connection dropped before Odoo confirmed your change. Odoo won't resend it. Check the lead when you're back online.” | Replaces queue jargon with what Odoo will do and what the rep should check. | §0.5, Unprotected online writes: prescribes this message when the connection drops before confirmation. |
| V6 Say what you mean (hard) | “Sends after your later changes.” | “This will send after the changes already waiting.” | Says which changes go first. | §0.4.2, Discard and try again: prescribes this label for appending a retried change. |
| V6 Say what you mean (hard) | “This needs the connection.” | “This view needs a working connection to load.” | Names what cannot load and what it needs. | §0.5.1, Missing data: prescribes this message for a degraded read with no saved copy; §0.9.4 (F2) checks it. |
| V6 Say what you mean (hard) | “Change this from the lead while you're offline.” | “Open the lead to make this change offline.” | Names the lead as the next place to go. | §0.5.2, Capability Inventory: prescribes this text for unavailable list writes. |
| V6 Say what you mean (soft) | “This change could not be matched with the one already recorded.” | “This change doesn't match the one Odoo recorded.” | States what did not match and names Odoo as the recorder. | §0.4.3, Replay Outcomes: prescribes this text for the mismatch refusal. |
| V6 Say what you mean (soft) | “This updates other information. Change it when connected.” | “Edit this field online. It also changes other data.” | Names the blocked edit and why it needs a connection. | §0.5.2, Capability Inventory: prescribes this text for fields outside the offline edit rule. |
| V6 Say what you mean (soft) | “Waits for: %s” | “Waiting for this change: %s” | Identifies the dependency as a change without losing the placeholder. | §0.4.3, Replay Outcomes: prescribes `Waits for: <the refused change>`; `%s` inserts that change. |

**Source comments (RV-01).** Removed the two process notes from `crm_offline_reasons.js`, above the reasons map (former line 14) and the blocked-label formatter (former line 210). They described copy review, not code behavior. Rule 4 keeps acceptance-criteria notes out of source and Rule 6 bars process commentary; AAP §0.10.4 puts the review record here instead.

### Current checkpoint delta: saved choices and lead navigation

**Technical · Q14-F08 and Q16-F09.** The three decision-log rows on card activation, the mobile switcher, and navigation notices are **CLEAN → CLEAN**. No user-facing strings changed.

| Principles | First pass | Final |
| --- | --- | --- |
| V3 Keep it simple; V6 Say what you mean | One soft finding | Pass |
| V1, V2, V4, V5, V7–V12; A1–A6, A8–A10 | Pass | Pass |
| A7 Functional Dialogue | Not applicable | Not applicable |

**Applied rewrite (V3/V6).** “If membership is unresolved, check the snapshot for this tap without publishing bulk membership.” became “If the board has not checked whether the lead is saved, check just that lead without changing the board's saved-lead list.” The rewrite explains both checks without requiring the reader to know how membership is stored.

### Technical text: saved reads, Lost and queue evidence

**CLEAN.** The revised decision rows and review notes pass V1–V12 and A1–A6/A8–A10. A7 does not apply. The text separates a live reply from a saved copy, names which view Back can restore, and distinguishes the Lost note format from the dialog's access checks. The queue evidence names where each status must appear without claiming a new test result.
