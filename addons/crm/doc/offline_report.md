# CRM offline release report

**Do not release as accepted.** The full reconnection matrix did not run. The earlier upgrade and suite comparisons failed, desktop parity remains unverified, and S4 missed its targets. Focused installed Chrome and replay checks verify individual cases, not the release guarantees.

The requested delivery branch is `20.0-crm-offline`, starting at Odoo 20.0 commit `a240a91eb01223f59190f4853f748d675f68eaf2`. The assigned integration branch does not descend from that pin. Its common ancestor with the pin is `ee8c13eaa57177845e36b2aee2d8717d013310dd`. The pin served as the read-only comparison source. The assigned branch stayed in place; no branch switch, history rewrite or external push was used for this report. The required pinned parent and exact 86-path delivery are **not met**. The earlier submission was linear; the later integrations include merges. Neither establishes the requested lineage.

See the [decision log](offline_decision_log.md) for alternatives and risks, the [traceability matrix](offline_traceability.md) for both directions of the persistence mapping, the [Grafana dashboard](offline_dashboard.json) for the shipped queries, and the [pull request audit](offline_pull_request.md) for hunk, comment and prose review.

## What a rep can do

The table describes the controls the current code permits, not a claim that every path passed acceptance. Saved reads require prior online use and a current device owner. The database, user and ordered company set determine which copies the client can use. A disconnected device cannot learn that the server has revoked access. After reconnecting, the client checks the current session and access before replay or renewed use of saved data.

| Device and connection | Read and write behavior |
| --- | --- |
| Healthy desktop tab, including the root Odoo app on a large screen | Uses ordinary server routes for writes. No guard, priming or reconnect access check on a healthy interaction. No new status unless there is a backlog. A write whose reply is lost is not queued; check the lead online. |
| Degraded desktop tab | Reads saved CRM data and can journal eligible changes only if this session has verified the guard and can recover its key. Uses choices saved during ordinary use, not mobile priming. |
| Phone-sized tab or standalone CRM app | Uses protected writes for eligible actions when the device and guard are ready, including while connected. An online boot can prime stages, lost reasons and salespeople. If protection is unavailable while healthy, ordinary online writes can still run. |

For protected intake, the browser needs a secure context, working IndexedDB with strict durability, an active owner epoch, a recoverable queue key and matching guard readiness. The journal must commit before the UI accepts the change or sends it. A failed commit leaves the change unsaved and unsent. A read-cache purge does not remove the journal. The sender takes work in order and uses the same operation key after an uncertain reply; it never falls back to a baseline write for journaled work.

### Saved reads and supported changes

| Action | Offline class | Prerequisite and result |
| --- | --- | --- |
| Open pipeline in kanban or list | Saved read | Uses the saved action, team, order and loaded extent for the current scope. A saved empty pipeline stays empty. Totals can include cards not saved on the device; the client does not fetch all 10,000 leads. |
| Reapply a saved view state or switch teams | Saved read | Choose a saved state or team from the recovery controls. An unseen team or extent is not substituted for the one requested. |
| Open a lead's details | Saved read | Requires a saved form snapshot. Shows its own saved time; an unsaved lead gives a reason and Back. |
| Read history, notes and activities | Saved read | Requires the saved lead thread and captured parts. History and activities have separate ages. Only captured message windows appear; a gap or missing history is labelled. The latest captured activity list replaces the old list. Reading it does not mark messages read. |
| Edit a saved lead | Protected write | Requires permission, an eligible widget, no related record creation and no live onchange method for that field. Allowed fields: `stage_id`, `user_id`, `tag_ids`, `email_from`, `phone`, `priority`, `name`, `expected_revenue`. Dependent display values can stay at their saved values until settlement. |
| Change the stage in the statusbar | Protected write | Needs a saved stage list and an editable record; queues the selected stage. |
| Change kanban priority | Protected write | Needs an editable saved card; shows the pending value. |
| Change kanban salesperson | Protected write | Needs saved choices for the owner and companies; does not create a salesperson. |
| Link or unlink existing tags | Protected write | Needs saved tag choices. Uses `LINK` and `UNLINK` only, so unrelated concurrent tag edits remain. |
| Drag one or several cards to another stage | Protected write | Needs a pipeline grouped by `stage_id`, explicitly chosen loaded cards and a saved target stage. Pending cards appear in the destination column. No reorder within a column while degraded. |
| Quick-create an opportunity | Protected write | Needs the saved inline form and stage column. Takes name, email, phone, expected revenue and priority from the rep or allowed column defaults. The server fills the other defaults. |
| Open or move a pending create | Local read / protected move | Opens a read-only preview marked “Waiting to send.” A stage move is the only follow-up. It depends on the create and uses the real ID only after an authorized receipt or result. If the ID is withheld, the move is rejected. |
| Won or Restore from the form | Protected write | Respects button visibility, current state and permissions. Another pending state action blocks a second one. An already satisfied transition can retire without a write. |
| Mark Lost from the form | Protected write | Needs saved reasons. The offline dialog submits one lead, an optional reason and closing note. The guarded wizard create and apply commit together. A Won-stage lead can still get the native validation refusal. |
| Archive, unarchive or delete from the form | Protected write | Requires an eligible saved lead and action. The delete confirmation stays in place. A pending state action prevents a conflicting transition. |
| Log a text note | Protected write | Needs a saved lead thread. Shows a pending note, then reconciles it with the posted message under current access. Attachments and sending a regular message are not supported. |
| Mark an activity done with feedback | Protected write | Needs the saved activity in the chatter. No attachments offline. If another session already completed it, no second feedback message is posted. |

On an eligible connected phone or scoped app, a new lead saved from the normal form and the lead form's online Lost wizard can also use protection. The wizard sends the intent rather than saving a transient wizard ID on the device. The healthy desktop keeps the standard wizard; Lost from a list is not protected.

### Controls that need a connection

| Action | Offline class | What the rep sees or can do instead |
| --- | --- | --- |
| List multi-edit, archive or delete a selection or whole domain; list Lost | Unavailable | The list is read-only. Change a saved lead from its form or reconnect for bulk work. List writes stay unprotected online. |
| Form New, Convert to opportunity, Schedule meeting, Similar leads, automated-probability links | Unavailable | Need a connection. Use saved inline quick-create where available. |
| Partner, team, company, type, probability, source, properties, one2many, other unsupported fields; create a tag, partner or other related record | Unavailable | Read-only or blocked. These changes can affect other records or require online computations. |
| Send message, email or SMS; enrichment; lead generation; controls from CRM-dependent add-ons | Unavailable | Need a connection. A saved thread supports only the text-note write listed above. |
| Schedule, edit or cancel activities; Done and schedule next; kanban activity popover actions; attachments, followers, message edit, delete or reactions | Unavailable | Need a connection. Use the saved activity's Done control in the chatter when eligible. |
| New search text, filters, grouping or favorites; unseen teams; Load more; progress-bar filtering | Unavailable | Search needs a connection. Only saved state, team and pages can be opened offline. |
| Graph, pivot, forecast, calendar and activity views; reporting, configuration and other app menus; systray and share-target actions | Unavailable | These are not saved CRM entry points. The capture gate also covers menus, overlays and shortcuts outside the view. |
| Kanban card menu (color, edit, delete), column settings, folding, resequencing cards or stages; list header actions, import, export, print, duplicate and server actions | Unavailable | Need a connection. Supported edits and state actions remain on the saved lead form. |
| Rainbowman, avatars and images | Decorative omission | No offline rainbow effect. The worker can use a neutral placeholder for images. |

### What the screen tells the rep

Saved details, history and activities show “Saved at” with the time or day of their own copy. A failed refresh leaves that time in place. “Waiting to send,” “Sending” and “could not be sent” distinguish a backlog from a refusal. Review offers Open when the target is still accessible. Only rejected or blocked work can be discarded; Try again submits a new change after later accepted work. Review does not reveal inaccessible names or another owner's work or counts. A paused owner sees sign-in guidance.

The focusable “Why are some actions unavailable?” control explains disabled buttons. Blocked links and menu items have an announced reason. Recovery controls, including Back and Review, remain usable by keyboard and touch. The UI uses translatable terms, logical spacing and Odoo theme tokens. Device, full theme and translation acceptance are separate checks below.

The worker serves the neutral offline page when it cannot prove the current owner and complete saved shell. Marked startup checks the menus, translations, read key, encrypted readiness and the selected route's action and view data before mounting. A missing input shows the CRM fallback with Try again. An unsaved CRM route can return to the saved pipeline with a notice. Inside a running view, a missing or held read can show a reason, Back and saved alternatives while the request remains open.

## What changed outside CRM

This table covers the 17 planned Web paths in the feature delta, not the inherited differences from the pin. Marked cold boot uses the pinned view service without editing it. No Mail or CRM-dependent add-on file, manifest, dependency, migration script or deployment changed in the feature delta. The stock CRM progress template is unchanged. The CRM offline template extension links degraded progress controls to a focusable reason.

| Web path | Mode and requirement | Integration point or test scope |
| --- | --- | --- |
| `addons/web/static/src/core/offline/offline_plugin.js` | Updated · REQ-3/4, D2/D3/D11/D13 | Adds the keyed sender and claim check at the existing queue and response seams. Scopes visited and many2x reads; unclaimed models keep the legacy sender. |
| `addons/web/static/src/core/offline/offline_journal.js` | Created · REQ-3, INV-1/2/6, D1/D6/D9/D10 | Owns `offline_queue`, strict transactions, sequence, placeholder settlement, format changes and client attempt traces. The generic IndexedDB wrapper stays in place. |
| `addons/web/static/src/core/offline/offline_scope.js` | Created · REQ-1/4, INV-4, D2–D4/D16/D19 | Owns the device epoch, boot checks, keys, scoped menus, logout broadcast and worker messages. |
| `addons/web/static/src/core/crypto.js` | Updated · REQ-1/4, D3 | Accepts a native key and adds queue-key wrap and unwrap. Retains the online hex read-key codec. |
| `addons/web/static/src/start.js` | Updated · REQ-1/4, D4/D5 | Opens the saved read key and uses the started services to check the route before root mount. Captures the online shell for menu binding. Checks the owner before returning memoized autocomplete choices. Hides the page while checking an end notice, then tears down the old client if the end is confirmed. |
| `addons/web/static/src/core/network/rpc_cache.js` | Updated · REQ-1, D18 | Reports saved time and source to opt-in readers. CRM lists and boards can keep a saved result on a failed refresh. Marked startup and the saved-lead round trip read the validated view through existing disk keys without writing an alias. `rpc.js` is unchanged. |
| `addons/web/static/src/webclient/actions/action_plugin.js` | Updated · REQ-1/3, D17 | Keeps the optional `call_button` transport. Marked preflight reuses the action request and window-view options used by ordinary routing. |
| `addons/web/static/src/service_worker.js` | Updated · REQ-1/4/5, D15/D16 | Uses the same script for both scopes. Binds the saved shell and assets to the active epoch and handles logout; retains `/odoo/offline` and the root cache name. |
| `addons/web/static/src/webclient/menus/menu_service.js` | Updated · REQ-4, INV-4, D4 | Keeps raw menu JSON under `{debug, db, uid}` in a cache versioned by registry, database and user. Reads require the active epoch stamp. Ends deferred menu work when the client is destroyed. |
| `addons/web/static/src/webclient/user_menu/user_menu_items.js` | Updated · REQ-4, D16 | Ends the local epoch before the original menu logout POST. |
| `addons/web/static/src/core/session/check_identity.js` | Updated · REQ-4, D16 | Ends the local epoch before the identity dialog's original logout POST, even without a controlling worker. |
| `addons/web/static/tests/core/offline/offline_journal.test.js` | Created · REQ-3/7, INV-1/2/6 | Focused Hoot checks cover strict intake, cross-connection order, epoch fencing, placeholder retirement, watermark, version changes and traces. |
| `addons/web/static/tests/core/offline/offline_keyed_queue.test.js` | Created · REQ-3/7, INV-2/3 | Focused cases cover serialized sends, stall and late replies, claim exclusion and the unclaimed queue's behavior. |
| `addons/web/static/tests/core/offline/offline_scope.test.js` | Created · REQ-1/4/7, INV-4 | Focused cases cover epoch lifecycle, same-owner key recovery, logout order, missing boot inputs and use of the persisted key. |
| `addons/web/static/tests/core/offline/offline_store_scoping.test.js` | Created · REQ-4/7, INV-4 | Focused cases cover scoped visits, many2x and menus and reject unscoped entries. |
| `addons/web/static/tests/core/network/rpc_cache_provenance.test.js` | Created · REQ-1/7, D18 | Focused cases cover RAM/disk/network times and the unobserved read contract. The new suite is headless-tagged. |
| `addons/web/static/tests/webclient/actions/action_button_rpc.test.js` | Created · REQ-3/7, D17 | Focused cases cover the optional button transport, native fallback when absent, and result/error handling. |

## Database upgrade and access

`-u crm` creates two tables through the ORM. The guard records the operation and business effect in the same transaction; an independent transaction records terminal refusals after rollback. The journal fence preserves duplicate protection after a confirmed ledger row is removed. Before the update, readiness is false and guarded writes cannot apply. Ordinary online paths still work. A server without the guarded route returns 404; a pending entry waits instead of being sent to an unkeyed route.

| Model / PostgreSQL table | Stored fields |
| --- | --- |
| `crm.offline.operation` / `crm_offline_operation` | `key` (`varchar(36)`), request `user_id`, `journal` (`varchar(36)`), integer `sequence`, `fingerprint` (`varchar(64)`), `route_kind` (`call_kw`, `call_button`, `lost`, `message_post`), `model_name`, `method`, `outcome` (`applied`, `noop`, `rejected`), `rejection_code`, `res_ids` (JSON by model), `applied_on_resend`, `client_time`, `duplicate_count`, `last_duplicate_date`, and `confirmed_date`. |
| `crm.offline.journal` / `crm_offline_journal` | Unique, required `journal` (`varchar(36)`), request `user_id`, integer `settled_through` (starts at zero, only advances). |
| Both models | `id` primary key and sequence; `create_uid`, `write_uid`, `create_date`, `write_date` cover the request user and server audit time. `user_id` is required and cascades on user deletion; audit-user foreign keys set null. ORM `display_name` is not stored. |

The operation key has a unique constraint; the guard requires a UUID even though the column is nullable. The journal has a separate unique constraint on its ID. Beyond the primary and unique indexes, the ledger has three query indexes. They use `(user_id, journal, sequence)` for the watermark, `confirmed_date` for retention and plain `(create_date)` for metrics based on creation time. The duplicate metric scans retained ledger history by `last_duplicate_date`, so it includes recent answers to old operations. The cost grows with retained history. The intent digest covers the request and its effect-bearing context, not the output-only save options. Duplicate receipts filter result IDs by current access; reported client time never sets the lead's business dates.

The fence marks rows confirmed only after the client reports a contiguous settled watermark. Autovacuum removes at most 1,000 rows per batch. A row qualifies only if confirmation and any latest duplicate answer are both **more than** 24 hours old. Unconfirmed rows have no time-based expiry, and the journal fence survives until its user is deleted. Already settled keys with no remaining operation row are refused as stale.

The [access CSV](../security/ir.access.csv) adds exactly two unified `ir.access` rows: `crm.access_crm_offline_operation_system` and `crm.access_crm_offline_journal_system`. Both grant read only (`r`, no domain) to `base.group_system`. They do not grant create, write or delete, or change business permissions. In the scoped upgrade check, a non-superuser system administrator could inspect the models and read ORM metrics; internal, salesperson, sales manager, portal and public users were denied. The guard writes its own ledger infrastructure but invokes business operations under the authenticated user's ordinary rights.

The [stable-branch guideline](../../../skills/odoo-guidelines/guidelines/stable.md) normally excludes features and new stored columns; REQ-6 expressly allows these two tables in 20.0. No existing business column, constraint, grant, public model signature, XML ID or translatable source term changes for this feature. The Lost wizard's existing view gains the client `js_class`; the server does not depend on that attribute before update. The normal loader creates model, field, selection and index metadata. The P2 findings below distinguish those additions from unmasked changes to existing data and metadata.

## Verification evidence

Only `passed` satisfies a check. `failed` means a condition did not hold; `skipped` means a selected check did not execute; `not run` means no qualifying run started; `unverified` means available observations cannot answer the full check. The tables give one verdict per check in its recorded run. All results below are historical; this merge did not rerun the gates. Component runs are not replacements for the full comparisons. Artifact names identify evidence kept outside Git; private paths, credentials, session values and raw traces are not included here.

### Run setup

| Evidence | Observed setup and scope |
| --- | --- |
| Earlier integrated runner and controls | Gate runner revision `94d1b7df864a17627ffeba49f242f82e786217aa`; comparison pin above. Native Checkpoint B had errors and hit its 840 s cap. An independent Hoot run found a CRM desktop filter but stopped before any CRM case verdict. The runner records revisions, arguments, tool versions, selected/installed modules and per-case results in `plan.json`, `checkpoints.json`, `offline.json` and `P1.json`–`P3.json`. The checkout for the later focused runs was `a2cfe2298f5` with working-tree changes, not one clean delivery commit. |
| Runtime | Odoo 20.0 and Python 3.14.4, PostgreSQL and matching dump tools 16.16, Chrome for Testing 152.0.7977.82, `websocket-client` 1.9.2, Node 22.24.0 and ESLint 8.57.1. Pylint 4.0.5 was available in shared tooling. Some delegated component browser checks used Chrome 159; they are not the controlled Chrome 152 runs. Normal fixture servers had `--workers=0`, `--max-cron-threads=0`, private loopback ports and database/filestore copies. Committed checks observed SQL from an independent connection. |
| Pinned fixtures | The focused demo security restore had 50 installed modules. The separate committed large fixture had 10,000 leads, four linked attachments and 56 installed modules. The demo dependents fixture selected 16 direct and 12 indirect CRM dependents, installed 226 modules, had no exclusions or missing demos and restored all 1,464 filestore files. These are separate configurations, not identical installed sets. |
| Selected modules | The fixture contract starts from `crm`; the reconnect preset adds `base_automation`, `crm_iap_enrich` and `crm_livechat`. Its local webhook fires on committed priority changes, not on rollback; an enrichment trigger persisted on create. The compatible dependents preset adds the two lists below. P3 also selects `web`, `mail` and `test_lint`. Resolved module and demo names belong to each run's private catalog; a complete installed list was not present in the supplied results. |
| Test parameters | Desktop 1920×1080; touch 375×667 and 412×915. Seed 148. The reconnect windows specified by the harness are 38 s for a 10 s outage and about 51.78 s for 36 s of flapping; both include 30 s for sending. These are test budgets, not product timers. |

Direct dependent selection: `crm_livechat`, `crm_mail_plugin`, `crm_sale_project`, `crm_sms`, `event_crm`, `iap_crm`, `mass_mailing_crm`, `partnership`, `sale_crm`, `survey_crm`, `test_crm_full`, `test_discuss_full`, `test_main_flows`, `website_crm`, `website_crm_partner_assign`, `website_crm_sms`.

Indirect dependent selection: `crm_iap_enrich`, `crm_iap_mine`, `event_crm_sale`, `gamification_sale_crm`, `mass_mailing_crm_sms`, `test_event_full`, `test_website_modules`, `website_crm_iap_reveal`, `website_crm_livechat`, `website_customer`, `website_event_crm`, `website_partnership`.

These are argument templates, not run results. Set `$odoo_python` to the Python executable in your Odoo environment, for example `/opt/odoo-venv/bin/python`. Install Odoo's Python requirements in that environment, including `psycopg2`. The gate also needs `websocket-client`.

Work from each arm's source root and run only the commands for the check you want to repeat. Set `$odoo_config` to the Odoo config file for the fixture server. Set `$db`, `$data_dir`, `$http_port` and `$gevent_port` to the arm's database, private data directory and reserved loopback ports. Export `ODOO_BROWSER_BIN` with the path to the controlled Chrome build.

Define the shared helper in each arm's shell:

```sh
run_odoo() {
    "$odoo_python" ./odoo-bin -c "$odoo_config" -d "$db" --data-dir "$data_dir" \
        --http-interface 127.0.0.1 --http-port "$http_port" --gevent-port "$gevent_port" \
        --workers 0 --max-cron-threads 0 "$@"
}
```

P2, scoped CRM and checkpoint examples:

```sh
# Three P2 arms per seed: two from the exact pin, one from the candidate.
run_odoo -u crm --stop-after-init
# Scoped CRM update and positive CRM Hoot selection (no update on the Hoot run).
run_odoo -u crm --test-enable --test-tags /crm --stop-after-init --log-level=test
run_odoo --test-enable --test-tags /crm:WebSuite.test_unit_desktop,/crm:MobileWebSuite.test_unit_mobile,/web:HootSuite.test_check_suite --stop-after-init --log-level=test
# Native checkpoint class selectors.
run_odoo -u crm --test-enable --stop-after-init --log-level=test --test-tags /crm:TestCrmOfflineGuard,/crm:TestCrmOfflineLedger,/crm:TestCrmOfflineRoutes
run_odoo -u crm --test-enable --stop-after-init --log-level=test --test-tags /crm:TestCrmOfflineMobile,/crm:TestCrmOfflineDesktop
```

For P3, use the `run_odoo` definition above and skip the P2 and checkpoint examples. Set `$gate_tree` to the absolute path of the checkout containing the harness. Set `$pin_tree` to the absolute path of the directory where you extracted `git archive` output from the pin. Both arms select the same installable direct and indirect CRM dependents from the pin and add `crm`, `web`, `mail` and `test_lint`.

For P3 reruns, use Pylint 4.0.5 installed in `$odoo_python`'s environment. Odoo skips the Pylint test if that Python cannot import `pylint`, even if the command is on `PATH`. In both arms, put the directories for that installation's `pylint` executable and ESLint 8.57.1 on `PATH`. P3 requires both lint tests to pass.

Use the same fresh database and data directory for the Python and Hoot runs within each arm. For each selected module with Hoot tests, check for a nonempty filter and a positive test count in both presets. A zero exit code does not prove those tests ran.

```sh
selected=$(
    PYTHONPATH="$gate_tree/addons/crm/tests/offline_gate" "$odoo_python" -B - "$pin_tree" <<'PY'
import sys
from pathlib import Path

from fixtures import FixtureSpec, module_inventory

inventory = module_inventory(Path(sys.argv[1]), FixtureSpec(preset='dependents'))
sys.stdout.write(','.join(sorted(set(inventory['selected']) | {'crm', 'web', 'mail', 'test_lint'})))
PY
) || exit
: "${selected:?P3 module selection is empty}"
python_tags=$(printf '%s\n' "$selected" | sed 's@^@/@; s@,@,/@g')
hoot_tags=$(printf '%s\n' "$python_tags" | sed 's@/\([^,]*\)@/\1:WebSuite.test_unit_desktop,/\1:MobileWebSuite.test_unit_mobile@g')
run_odoo -i "$selected" --with-demo --test-tags "$python_tags,-hoot" --test-enable --stop-after-init --log-level=test
run_odoo --test-tags "$hoot_tags" --test-enable --stop-after-init --log-level=test
```

Run either gate command from the checkout that contains the harness. Use an existing scratch directory you own outside the checkout. Do not use symlinks or allow other users to write to it. To rerun the live gate, start with a clean, committed checkout. Every scratch ancestor must be owned by you or root; group- or world-writable ancestors must be sticky. Reserve ten loopback ports starting at `$port_base` and run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --port-base "$port_base"`.

To audit the Git index, set `$review` to the path of an existing reviewer JSON file whose `index` digest matches the exact staged index. Use a regular file owned by you or root, not writable by others. The audit keeps the evidence directory open and does not require writable ancestors to be sticky. Run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --staged-review "$review"`.

The real link cuts used a loopback TCP proxy and a persistent Chrome profile. Browser Offline emulation, Hoot's controlled RPC and `HttpCase` cursors are not substitutes for normal-process commits during a cut.

### Earlier release preconditions

These verdicts describe the full comparisons already recorded. The scoped ledger checks below did not rerun P2 or P3.

| Check | Verdict | Evidence and limit |
| --- | --- | --- |
| P1 · Desktop online parity | **unverified** | In the same-dump 1920×1080 smoke, both pinned controls and the branch saved lead 45 revenue 314 through the ordinary path. PostgreSQL agreed on value, writer and message count. Pipeline pixels matched; the lead had **112 unmasked differing pixels**. That smoke does not certify visual parity. No complete page traffic, SQL, end-state or performance comparison is available. |
| P2 · Clean upgrade | **failed** | Both three-arm runs (CRM and demo dependents) completed their upgrades and passed schema, relationship and filestore comparison. Both failed data and existing metadata equality. Evidence: the PG16 recheck's `plan.json`, per-fixture `result.json`, `checksums.json`, `catalogs.json` and `filestores.json`. |
| P3 · Existing suite | **failed** | The pinned and candidate comparison lost two pinned autocomplete preset IDs, changed skips and did not establish positive execution for every eligible add-on and preset. The protected surface also differed from the pin. Evidence: the independent suite comparison (external artifact `p3-comparison.json`) and its native Python/Hoot logs. |

In a live gate run, `P3.json` is at the root of the `crm-offline-*` run directory under `$scratch`. When the native suite comparison completes, it also writes `suites/results/p3.json` beside its Python and Hoot logs.

**P1 · Desktop online parity: measurement limits.** The protocol masks only values or pixel positions that differ between two pinned runs (A/A). It specifies 30 interleaved pairs per configuration, 10,000 bootstrap resamples for a 95% interval around median differences, and one 60-pair rerun for inconclusive measures. No final interval was supplied for interaction, boot or long tasks. No final measurements cover the named desktop costs: bundle download and parsing, marker reads, first scoped-menu wait, idle cache writes, precache or worker update. The guard's SQL and strict intake latency on phones were not measured as part of P1.

**Desktop worker residual.** Known online clients bypass the asset handler. After a worker wakes, an eligible same-origin image or static request from an unknown client can wait while the worker inventories Cache Storage. The worker must call `respondWith` synchronously and recover saved offline bindings before choosing cache or network. That wait is outside the named P1 costs.

Fresh menus can mount from the network without waiting for the journal; only saved menus require an owner check before display. On a healthy desktop, CRM defers owner setup and saved-data reads until idle after render. Historical focused checks found no extra guard, readiness, session probe or RPC on the ordinary healthy path. They did not establish speed or full traffic parity.

**P2 · Clean upgrade: comparison detail.** `-u crm --stop-after-init` exited successfully on both controls and the candidate for both seeds. Relationships (including orphan checks), schema objects and referenced and present filestore files matched the permitted surface. Data and metadata did not: two ordinary Mail notices targeted the new access records; the Lost view's `arch_db` changed; one cron timestamp was outside the mask window; and existing Selection sequence values differed. These differences were not masked. The approved new ledger objects and grants do not make existing metadata equal. Delegated Chrome opened the pipeline and a lead with chatter and checked readiness on both upgraded seeds. The automated smoke inside that P2 invocation was not run because it had no browser provider.

In the narrower demo ACL restore, 383 old grants and 44 lead projections stayed unchanged, with precisely two new grants and the scoped offline schema. The two audit messages, IDs 367 and 368 targeting grants 384 and 385 in that fixture, remained. The focused journal comparison checked five existing tables and 144 filestore files and likewise observed the ordinary audit side effect from its access row. The pre-upgrade browser and ordinary ORM smoke passed without the new tables. None of those bounded comparisons overrides P2.

**P3 · Existing suite: comparison detail.** Pin → candidate: 882 → 924 Python passes, 8 common failures and 3 → 4 skips; 12,170 → 12,614 successful executed Hoot cases. The inherited `@web/core/autocomplete` case “select option while a search is pending” was absent under both browser presets. The comparison recorded one increased assertion count, unchanged observed fixture loading and positive-run gaps for some module/preset pairs. It identified 30 protected path differences against the pin; inherited differences still count in the comparison. A separate automation route test passed with `base_automation` present; it does not change the compared skip set.

Both unchanged pinned menu cases passed in an earlier integrated desktop selection (**149/149**, 1,382 assertions) that used the debug-only key. A focused rerun with `{debug, db, uid}` timed out in both cases before the first assertion. The fixtures seed only the debug key and hold the network reply until mount; the scoped client cannot use those rows. See the [exact case names and cache contract](offline_pull_request.md#pinned-menu-cases). P3 remains failed.

At integration, desktop Hoot failed 5/8 full branch runs; paired runs on the pre-feature base `ee8c13eaa57177845e36b2aee2d8717d013310dd` passed 5/5. Intermittent failures hit the kanban case “[Offline] keep facets name when coming back online”, the list case “[Offline] editable list (create)”, and the tag cases “[Offline] Many2ManyTagsField” and “[Offline] Many2ManyTagsField autopopulated”, followed by “Many2ManyTagsField with color: rendering and edition on desktop”. The store-settlement fix left the pinned tests unchanged; full desktop `@web` passed 4/4 runs with 6,576 cases each, and desktop Hoot also passed 1,568 `@mail` and 182 `@crm` cases. Mobile Hoot passed 4,025 `@web`, 78 `@mail` and 176 `@crm` cases; the CRM module suite passed 185/185, and the regression set had the same eight inherited failures in 941 cases. These runs are integration evidence, not a full P3 pin comparison: the harness rejects the branch because it does not descend from the required pin.

### Checkpoints and primary gate

| Check | Verdict | Evidence |
| --- | --- | --- |
| A · Guard and schema contract | **passed** | 40 server cases and real HTTP distinctions: pin without route (404), branch before update (`not_ready`) and upgraded branch ready. The ready server rejected changed registry/protocol without applying; a valid dispatch committed. |
| B · Keyed write end to end | **failed** | The gate run saw both mobile errors and a desktop UI test error before the native run timed out. Separate committed mobile resend and healthy desktop save smokes passed. The three earlier Chrome `HttpCase` cases at `ad3144a4c6c24979ef512edd5a53b4109383b82e` also passed; they do not override the gate result or prove committed state. |
| C · Install, worker and cold bootstrap (integrated) | **failed** | The runner did not establish cold launch with required data and fallbacks. A separate visit checked the public install page, scoped manifest and worker header without an offline relaunch. |
| C · Installed Chrome 159 (focused) | **passed** | After the manifest and worker header, verified scoped control, cold launch under a real cut, foreign-database and missing-menu fallbacks, then the original root scope and cache. |
| D · Dashboard and signals (historical and focused) | **passed** | Local runs at `5b599f38161d309df6b7941f6c0699a0fb11d793` and separately on the `a2cfe2298f5` working tree. The ledger schema restoration had a scoped scrape check, not a full D rerun. |
| Full primary reconnection matrix | **not run** | B and C failed in the earlier integrated invocation; zero of its 195 required cells ran. The checkpoint adds a third V9 I5 sample for journal retirement, bringing the requirement to 196 cells. Eight structural exclusions are outside both denominators. No run covers the full current matrix. |

The checkpoint requires 196 cells; the full run executed none. `N` marks a required cell not run in the matrix; `N×n` marks multiple trials. The earlier 195-cell plan lacked the V9 retirement trial. `—` marks a structural exclusion and `·` an extra trial not selected. Rows are phone unless a desktop row is listed. Columns: I0 queue during a cut; I1 drop before arrival; I2 roll back while the server waits on the lead lock; I3 lose the committed reply; I4 duplicate concurrent copies; I5 kill Chrome before forwarding and after commit, and for V9 also inside the create's local retirement; I6 hold an unanswered request until a later read; I7 kill at first received bytes; I8 refuse intake under quota; I9 seeded flapping.

| Variant | I0 | I1 | I2 | I3 | I4 | I5 | I6 | I7 | I8 | I9 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| V1 Form stage | N | N | N | N | N | N×2 | N | N×5 | N | · |
| V1 Degraded desktop | N | N | N | N | N | N×2 | N | · | · | · |
| V2 Form edit with contact sync | N | N | N | N | N | N×2 | N | · | · | · |
| V3 Card priority | N | N | N | N | N | N×2 | N | · | · | · |
| V4 Card salesperson | N | N | N | N | N | N×2 | N | · | · | · |
| V5 Link/unlink tags | N | N | N | N | N | N×2 | N | · | · | · |
| V6 Move one card | N | N | N | N | N | N×2 | N | · | · | · |
| V6 Degraded desktop | N | N | N | N | N | N×2 | N | · | · | · |
| V7 Move several cards, positional values | N | N | N | N | N | N×2 | N | · | · | · |
| V8 Quick create | N | N | — | N | N | N×2 | N | N×5 | N | · |
| V9 Quick create, then move | N | N | — | N | N | N×3 | N | · | · | · |
| V10 New from connected form | — | N | — | N | N | N×2 | N | · | · | · |
| V11 Form delete | N | N | N | N | N | N×2 | N | · | · | · |
| V12 Form archive | N | N | N | N | N | N×2 | N | · | · | · |
| V13 Form unarchive | N | N | N | N | N | N×2 | N | · | · | · |
| V14 Won | N | N | N | N | N | N×2 | N | · | · | · |
| V14 Degraded desktop | N | N | N | N | N | N×2 | N | · | · | · |
| V15 Restore | N | N | N | N | N | N×2 | N | · | · | · |
| V16 Offline Lost dialog | N | N | N | N | N | N×2 | N | · | · | · |
| V17 Online Lost wizard | — | N | N | N | N | N×2 | N | · | · | · |
| V18 Log note | N | N | — | N | N | N×2 | N | N×5 | N | · |
| V18 Degraded desktop | N | N | — | N | N | N×2 | N | · | · | · |
| V19 Done with feedback | N | N | — | N | N | N×2 | N | · | · | · |
| Mixed V1–V19 batch | · | · | · | · | · | · | · | · | · | N |

I0 excludes V10 and V17 because Form New and the online Lost wizard cannot start offline. I2 excludes V8, V9 and V10 because the create has no existing lead row to lock, both V18 device cases because this note fixture writes Mail rows, and V19 because the fixture writes activity and Mail rows. The I7 process-death trials do not model power loss.

Focused runs passed V1 stage replay, all five seeded V1 I7 cycles, native quota refusal for V1 and V8, and the V9 I5 before-forward and after-commit cases. The V9 retirement trial killed Chrome during the native mapping, dependent rewrite and create removal transaction. The same profile reopened before all three changes, sent nothing before inspection, and then replayed the move to the committed lead. An earlier comparison failed because CRM upgrade advanced only the branch's message and cron sequences. The matched deployed dump made V9 I0 and I5 retirement agree with the pinned controls without masking IDs. V11 preserved the detached meeting.

Eight matched V7 transport samples passed. The mounted model sent two different stage values through positional `web_save_multi`; the online control used the same save path. A separate real drag saved both cards to one stage through `web_save`. Stock kanban has no single drag to two destinations, so the transport pass does not cover the required V7 gesture. These focused runs do not add up to a primary gate pass. The table below records the earlier integrated invocation.

| Check | Verdict | Required evidence not obtained by the matrix |
| --- | --- | --- |
| G1 · Automatic progress | **not run** | Drain after each restore inside the fixed window, without another rep action. |
| G2 · Order | **not run** | Committed writes follow intake order; independent work can pass rejected or blocked items. |
| G3 · Exactly once | **not run** | Ledger, tracking, messages, mail, activities, Lost wizards, enrichment triggers and webhook counts agree independently. |
| G4 · Online equivalence | **not run** | Compare each replay to a committed online twin, with only pinned A/A masks. |
| G5 · Outcomes | **not run** | Observe all server-caused refusals, no-ops, pauses and resume, withheld-create cases and late stale copies in the review flow. |
| G6 · Rejection does not stop the rest | **not run** | Later work applies; review exposes blocked dependents, tail retry and discard. |
| G7 · The rep's change wins | **not run** | Rep's explicit fields win, untouched values remain and forced contact fields do not overwrite changed partner data. |
| G8 · Duplicate copies and acknowledgements | **not run** | Reconcile the proxy, committed guard replies and browser acknowledgements for the entire required matrix. |
| G9 · Create then use | **not run** | Prove a dependent targets the committed authorized ID, never a guessed ID. |

### Secondary evidence and further checks

| Check | Focused verdict | Focused evidence and limit | Earlier record |
| --- | --- | --- | --- |
| S1 · Concurrent edit from a second session | **passed** | Focused two-session runs before and during replay preserved each rep’s changed fields, the other rep’s untouched fields, and both tracking authors. Neither session prompted. | **not run**. No qualifying two-session, real-cut comparison. |
| S2 · Interrupt send and upgrade | **passed** | Focused runs passed the 50-entry mid-send, both legacy migration trials, and a browser-backed server update with all 20 entries pending. The full release gate did not run. | **not run**. The separate F11 kill did not cover the batch, profile migration or pending server update. |
| S3 · Shared-device isolation and attribution | **passed** | Separate focused runs covered three session endings, both database identities, three revocations and a late reply. Store and ledger evidence confirmed the owner fence and authorship. Earlier attempts failed before those observations. | **not run**. Key, menu and owner checks did not exercise the three users or three revocations. |
| S4 · Large pipeline responsiveness | **failed** | All three profiles missed the pipeline, lead, label and drain targets. Browser script attribution was incomplete, so the long-task target is unverified. See the profile measurements below. | **not run**. A large fixture and preset targets existed, but there were no timings or memory samples. The earlier loss model reset connections. |
| F1 · Cold launch and saved pipeline | **passed** | Focused real cuts on desktop and installed Chrome closed and relaunched the same profile. Both restored saved kanban and list extents and opened three saved histories. Each passed five isolated fallback cases. The earlier integrated cold launch failed; the focused runs are not F6. | **failed**. Root boot showed only the header and “Working offline”; action and translation requests reset. Reconnecting and reloading restored the card. A separate display-mode override run opened saved Kanban and checked fallbacks in both scopes, without the full restore or installed launch. |
| F2 · Missing data and pre-effect refusals | **passed** | Focused phone and degraded desktop runs checked 12 controls plus protected Won, an unsafe edit, pre-update refusal and a held lead read. The helper and Back appeared before forwarding; the requested form rendered after release. Supplemental Hoot commands did not report a case verdict. | **not run**. Component and selected live refusal checks did not cover all layers or a held read. A saved-stage drop in a partial build did not queue. |
| F3 · Full saved lead context | **passed** | A focused browser run compared saved details, notes and activities, with 66 messages in its long history and 30 in its partial history. It preserved the visible gap, replaced deleted messages and activities on refresh, and showed the missing-history helper after eviction. The first-open cut in an earlier run missed a fetched message. | **unverified**. The first-open cut missed a message; a warmed repeat showed notes and activities but did not prove exact saved content and eviction. |
| F4 · Freshness and queue state | **passed** | Focused runs observed pending, sending, refused and paused states, saved-on-phone age, and no offline UI on healthy desktop. Review showed safe rows and opened the saved lead. | **unverified**. Component checks did not cover every state in a committed flow. |
| F5 · Touch layout | **passed** | Targeted native tours passed at 375×667 and 412×915, including the pending card on the mounted pipeline before replay. The earlier combined run failed. | **unverified**. Earlier trusted touch tours at both sizes saw no viewport overflow, but the combined native UI run did not pass. |
| F6 · Install and relaunch on physical devices | **unverified** | No Android Chrome or iPhone Safari recordings. The desktop Chrome installed launch does not prove installation or airplane-mode relaunch on either phone. | **unverified** on both snapshots. No physical device recordings. |
| F7 · Logout and session end | **passed** | Five focused cases covered root and scoped menu logout, the identity dialog, uncontrolled-page logout and server expiry. Each cleared both caches and reopened both scopes on the neutral page. | **unverified**. Root cleanup reached neutral boot with the owner channel blocked. A separate peer-login race showed a placeholder. The root two-tab success and failed-POST retry below did not cover both scopes or all five endings. |
| F8 · Guard compatibility and fail-closed dispatch | **passed** | The focused pending-profile run saw pinned 404, pre-update `not_ready`, a changed registry and unknown protocol. It saw neither an unkeyed fallback nor an early effect, then observed the same key apply. Evidence: `focused-F8.json`. | **unverified**. Checkpoint A proved direct 404, `not_ready`, `changed` and ready; it did not follow a pending browser profile. |
| F9 · Legacy queue exclusion | **passed** | The focused browser run did not list, read or send the legacy CRM row. It listed and synced the other model's row. Evidence: `focused-F9.json`. | **not run**. Hoot covered both row types without a qualifying real cut and reconnect. |
| F10 · Dark mode, right-to-left and translations | **unverified** | A private branch archive and generated Arabic catalog gave real RTL and contrast evidence for the pending-note label. The Community webclient did not supply a true dark palette. The all-element checks and masked desktop rendering comparison were not established. | **unverified**. Isolated RTL and contrast checks used a synthetic alternate palette; the real dark-named bundle still showed light surfaces. |
| F11 · Observability | **passed** | Real Odoo, Prometheus, Grafana, PostgreSQL and Chrome exercised the listed signals locally. This is not a pass for the reconnection matrix. | **not run** in the ledger-restoration follow-up. The scoped scrapes did not rerun browser traces or the upgrade transition. |

### F1 supporting run: Wave 1 cold boot

The independent run used local Odoo 20.0 in normal server mode on `crm_c41` with CRM demo data (50 installed modules). Chrome reached Odoo through the project's [FixtureProxy](../tests/offline_gate/tcp_proxy.py), which cut real connections. The [Wave 1 trace](offline_pull_request.md#wave-1-cold-boot-hunk-trace) identifies the working-tree source and its checkpoint base, `23308584f89`.

| Check | Observed result |
| --- | --- |
| Mobile warm → desktop cold | The 375×667 warm saved `options.mobile: true`; the desktop view key was absent. At 1440×900 after the cut, the pipeline showed the same 11 cards and a saved-data age label. |
| Desktop warm → mobile cold; same viewport | The reverse launch also restored the 11-card pipeline and the age label. A same-viewport cold launch worked too. |
| Unsaved record URL | A cold URL for an unsaved ID returned to the saved pipeline with “That page isn't saved on this device.” |
| Missing required view | Deleting the exact view entry named by readiness produced the boot fallback. “Try again” had keyboard focus, and no pipeline cards rendered. |
| Healthy desktop | The `get_views` POST returned HTTP 200 without the `mobile` option. The browser sent no guarded or readiness calls and showed no saved-data UI. |

The browser log showed no unexpected HTTP status of 400 or higher and no runtime exceptions. The run verified that all four expected `/mail/store` `ConnectionLostError` rejection events were canceled.

The independent verification recorded the following separate checks. Test logs remain outside Git. Hoot counts are cases and assertions, not Odoo runner counts.

| Check | Desktop | Mobile |
| --- | --- | --- |
| CRM Hoot: `@crm/crm_offline_search` | 60 cases, 760 assertions | 49 cases, 602 assertions |
| Web Hoot: `@web/core/offline/offline_scope` and `@web/core/network/rpc_cache_provenance` | 99 cases, 948 assertions | 84 cases, 657 assertions |

The CRM module runner recorded 220 checks, with zero failures or errors. The Hoot runs reported positive runner counts, and the `HootSuite` asset check passed. Changed-file ESLint, Node syntax checks, and module and tree compilation passed; compilation reported zero warnings.

These results cover viewport changes, two recovery cases and a healthy-desktop smoke. They do not establish full F1, the P1 parity comparison or the P3 suite comparison. No physical Android or iPhone ran. The earlier verdicts stand.

### F1 supporting run: saved leads after a viewport change

On the restarted Odoo development server, Chrome warmed the same demo opportunity at 375×667, first from Kanban and then from List in a separate profile. Both profiles had a saved mobile view and no matching desktop entry. After a real proxy cut, the rep selected the saved card or row on the 1440×900 pipeline. Both opened the same native form with the saved contact, revenue, chatter and ages. Neither sent a `get_views` request.

With the connection still cut, removing the one view entry after pipeline mount kept the card or row visible and announced “This needs the connection.” No form opened and no uncaught exception appeared.

A second real-cut run checked the return from the form in both viewport directions. The native breadcrumb, mobile Back arrow by touch and browser Back restored the same 11 Kanban cards, team, filter, saved time and clean URL without reloading the page. No return sent a view, group or page request. Removing the required view entry after opening the form kept the form visible and announced the connection requirement.

The final CRM Hoot rerun passed 66 desktop cases (886 assertions) and 55 mobile cases (728 assertions). The continuation cases cover Kanban and List, return navigation, missing metadata and an unreadable owner. These checks add to the focused run above; they are not a release-gate rerun.

### S2 and S4 focused measurements

In the S2 browser fixture, Chrome was killed twice during a mixed batch of 25 edits and 25 notes. The first relaunch retired 25 entries in 4.78 s; the second retired all 50 by 6.66 s after its restore. The driver checked order and effects after each relaunch. The migration fixture observed the first `offline_queue` version change and a blocked legacy database deletion on separate profiles. Both recovered a whole journal without reading or sending the legacy CRM rows. The control with an open pinned tab did send legacy writes. In the browser-backed server update, PostgreSQL observed CRM work with the module in `to upgrade`. The updater exited on SIGKILL, the recovery update exited 0, and all 20 original keys applied in order after readiness at the new hash. Recovery took 12.23 s, with 20 tracking values and an empty journal.

S4 used 10,000 fixture leads, Chrome for Testing 152 with 4× CPU slowdown at 375×667, and 200 queued edits per profile. The proxy used seed 148 for 36 s of flapping (2–10 s intervals) and the weak profile (400 ms round trip, 1% configured loss at 256 kbit/s). The cut lasted 10 s. Values are from one comparable three-profile run (`plan.json`, `s4.json` and per-profile `performance.json`). RSS is the peak resident memory sampled across the browser processes; there was no memory target.

| Profile | Pipeline (<2 s) | Lead (<1 s) | Label (<200 ms) | Longest CRM offline task (≤200 ms) | Committed by W / by end of observation | Peak RSS |
| --- | ---: | ---: | ---: | --- | --- | ---: |
| Weak | 22.38 s | 18.62 s | 1,505 ms | Unverified | 6 / 76 of 200; W = 32 s | 2.01 GiB |
| Flapping | 19.22 s | 21.84 s | 1,225 ms | Unverified | 10 / 101 of 200; W = 51.78 s | 2.07 GiB |
| Cut | 17.51 s | 4.31 s | 1,698 ms | Unverified | 13 / 113 of 200; W = 38 s | 1.91 GiB |

Each cold launch used a real cut. The lead and intake then ran under the profile's link conditions. Before drain, the journal held all 200 entries, and the observer saw no business writes. Incomplete debugger source evidence could not attribute tasks to CRM, so the harness did not record zero. Counts observed after W do not change the three failing drain verdicts.

### F10: Arabic and theme evidence

The focused browser runs used a `git archive` of `a2cfe2298f5` with the [pending-note stylesheet change](../static/src/offline/crm_offline_status.scss) overlaid in the private export. The harness compared the pinned and branch translation exports and generated `addons/crm/i18n_extra/ar_001.po` with 133 terms in the export, not in the checkout. The live label rendered in Arabic with computed right-to-left (RTL) direction at 375×667 touch and 1920×1080 degraded desktop. Its text matched Odoo's `--body-color` token and measured **14.63:1** against the sampled light surface (target **at least 4.5:1**). A separate browser sweep found 105 catalog terms in the served translations and recorded right-aligned positions for sampled controls. Some other elements did not render, translate or establish token binding. The observations do not establish all strings, contrast samples or mirrored layouts.

The fixture selected the stock dark-named bundle in both viewports. The bundle still computed foreground `#212529` and background `#f8f9fa`, the same as light mode. The [Community webclient renderer](../../web/models/ir_http.py) returns `light`; the [bundle definition](../../web/__manifest__.py) adds component overrides but did not yield a dark CRM surface in this configuration. A selector or synthetic palette cannot establish real dark contrast. A limited masked desktop smoke matched the login screen but found pipeline pixel differences; the later comparison stopped before producing pixels. F10 stays unverified until a supported dark webclient is available and the complete masked rendering comparison runs in Arabic and dark mode. Private evidence includes `archive.json`, `catalog.json`, `focused-results.json`, `theme.json` and `pending-note-paint.json`.

### F6 · Install and launch on devices: protocol

1. Serve a test CRM fixture over trusted HTTPS. Use a returning salesperson and a team with a lead, note and activity. Record the build, device, operating system and browser versions. Start online.
2. On physical Android Chrome, open CRM at phone size. In the CRM user menu choose the install item, follow the hosted installer and accept the install prompt. On a physical iPhone, open `/scoped_app?app_id=crm&path=scoped_app%2Fcrm` in Safari, then tap Share → Add to Home Screen.
3. Launch from each home-screen icon. Sign in if needed and verify a standalone launch under `/scoped_app/crm`. Open the team pipeline and the fixture lead online. Verify that the scoped worker controls the page and reported a complete precache. Safari and its Home Screen app do not share storage.
4. Close the installed app, enable airplane mode and relaunch from its icon. Verify the saved team pipeline, saved age and lead history instead of a login or empty screen. Keep the recordings and sanitized worker and screen evidence outside the repository. Both physical runs must pass to mark F6 passed.

### F11 · Observability: local proof

The feature reuses Odoo's JSON logger and `/web/health?db_server_status=1`. It adds correlated browser/guard attempt spans, internal `/crm/offline/ready` and a system-admin bearer route at `/crm/offline/metrics`. Logs carry validated correlation fields, timings and outcomes, not CRM field values. Browser journal traces track acknowledgements and interrupted attempts independently of PostgreSQL effects. No global format change, hosted collector or production dashboard was deployed.

#### Scoped ledger and observability checks

After restoring the plain index, the ledger tests and two metrics HTTP tests passed (12/12) on a private CRM database. The PostgreSQL catalog matched both models' expected definitions, and all indexes were valid. On a 30,003-row fixture, PostgreSQL used `(create_date)` for the creation window and `(confirmed_date)` for the ordered cleanup limit. The duplicate window scanned the table and counted a recent duplicate of an old operation without rounding the cutoff. Autovacuum tests checked batch limits, the remaining-work flag, exact cutoffs and the surviving fence. HTTP tests checked empty and seeded samples, readiness-only output when not ready and separate web liveness.

On the final schema, the scoped live run returned HTTP 200 in all four states (`final-live.log`). Prometheus 3.5.5 and Grafana 12.4.17 matched one readiness sample when not ready and ten samples across eight panels when ready-empty, seeded or after cleanup. The empty ledger returned two unlabeled zero counts and three `NaN` delay values. On the seeded ledger, all three resends counted, including one with no client time. The delay ranks were −2, 7 and 7 seconds. Cleanup returned `(1000, True)` then `(1, False)` and kept the abandoned row, journal fence and old operation with a recent duplicate. An expiry check removed that operation when its latest duplicate aged out; the duplicate count dropped from one to zero. These are not full P2, P3 or D/F11 runs.

#### Historical full D/F11 run

At `5b599f38161d309df6b7941f6c0699a0fb11d793`, the pinned CRM fixture stayed on the same PostgreSQL 16.16 database and scrape target across `odoo-bin -u crm --stop-after-init --no-http`. Odoo ran with `--log-config` set to a private JSON config. Prometheus 3.5.5 scraped before and after the update; Grafana 12.4.17 loaded the shipped dashboard and ran all eight queries through its API. Readiness went from 0 to 1 while web and database liveness stayed healthy. Unconfirmed count and age, applied counts, applied-on-resend, refusals, operations with duplicates and reported delay all matched committed ledger evidence. The reported delay included a −15 s median from the fixture's clock skew. It is not a server latency measure.

After the test killed Chrome 152.0.7977.82 with `SIGKILL`, the same profile reopened. Its trace store marked one attempt interrupted before replay. Client traces joined to guard logs by trace and parent span. The run counted **7 guarded HTTP requests, 9 guard invocations, 3 rollbacks, 2 applies, 1 no-op, 1 committed rejection, 1 committed duplicate answer and 4 delivered acknowledgements**. One request stopped at authentication; invalid metadata produced a guard refusal without echo. Healthy desktop retained its ordinary write and produced no feature trace. No F11 signal was undelivered in that run. The private evidence includes `observability/result.json`, `scrape-before.json`, `scrape-after.json`, `browser.json` and `proxy.json`.

An earlier dashboard probe checked datasource binding and all eight panels on live Odoo. It used a temporary route import and joined six fixture HTTP spans, not browser journal spans.

The focused follow-up on the `a2cfe2298f5` working tree passed D, then ran F11 on a separate fixture. F11 again verified the readiness transition, dashboard queries and browser-to-guard traces. `focused-D.json` and `focused-F11.json` record the two passes. The ledger-restoration scoped scrapes above did not repeat either full run. None of this establishes production deployment or a primary gate pass.

### Supporting runs, not replacements for acceptance

Counts below are historical and scoped to the named runs. Hoot shows cases and, where available, assertion counts. Odoo native test counts are not Hoot counts, and different branch snapshots cannot be added together.

| Scope | Observed result |
| --- | --- |
| Integrated mobile and desktop UI, `ad3144a4c6c` | Three named Chrome cases passed. CRM reported 180 native cases with no failures or errors; Hoot 182 desktop / 1,491 assertions and 176 mobile / 1,490. In separate normal Odoo over a real TCP cut, an offline rename had zero committed ledger rows before restore and one after replay; the queue emptied. An idle cut went unnoticed for 55 s until a read; replay took about 8.8 s after restore. |
| Scenario runner, `48956712002` | CRM 180/180; Hoot desktop 170 passed and 12 failed, mobile 154 passed and 22 failed. The real root cold-start smoke failed as described under F1. Retain those run results separately from the earlier passing UI revision, not as a trend or as P3 counts. |
| Guard and ledger | Focused guard tests passed 19 methods in a 158-case selection, with `crm_iap_enrich` installed. A normal-server race on PostgreSQL observed serialization retries, one applied key with one tracked effect and one duplicate receipt. A separate key recorded a refusal without effect and stayed refused after the target state changed. Eight ledger tests also passed; a two-connection check observed the monotone fence, cleanup, stale refusal and user cascade. These runs did not observe browser acknowledgements. |
| Form and Lost | Real proxy cuts queued Name and Qualified edits without sending, then applied each once; committed ledger rows had zero duplicates. The separate phone Lost test sent one guarded request with no client transient write. Archive Cancel left the journal unchanged. Wizard and dialog components passed focused keyboard tests; touch-only native select commitment was not established in headless Chrome. |
| Ops transport, `dd1647665a4` | A guarded save committed before a TCP reset. A deliberate same-key resend omitted `next_id`, used empty `specification`, received a matching receipt and retired. PostgreSQL showed one apply, duplicate count one and no second write timestamp change. With `base_automation` installed, guard/ledger/routes ran 40/40 including the earlier skipped automation case. Not automatic replay for I3 across all variants. |
| Chatter, real 412×915 cut | Note and activity completion queued with no sends during the cut. The final activity replay made one guarded POST, cleared its row and popover, rendered feedback and replaced saved activities with an empty list without reload. Independent PostgreSQL checks across the smokes counted one applied note, two applies for different activity cases and one corresponding message for each. The mixed early history result remains in F3. |
| CRM focused Hoot | Capability suite 46 cases per preset (88 desktop and 75 mobile in its CRM runs); operations 64/558 per preset; chatter 9/113 per preset; status 4/49 desktop and 4/43 mobile; search 7/94 desktop and 6/80 mobile; Lost 13/83 desktop and 16/110 mobile; quick create 7/138 per preset. The quick-create and Lost slices retained all 39 pinned CRM preset-specific IDs within scope; this is not the full P3 comparison. |
| CRM view and component smoke | Form, Kanban and search used ordinary healthy desktop RPCs in focused browser runs. A saved List reopened in the same document over a real cut with 18 rows, saved age, and New and sort disabled. Isolated review, status, helper, kanban record and install checks covered keyboard or trusted emulated touch, wrapping, RTL and owner redaction. At one measured contrast boundary, a badge reached 4.5275:1. These probes do not establish theme or physical-device support. |
| CRM storage and boot, earlier runs | Native browser storage, 28 store assertions and three reload checks passed in a scoped test with synthetic quota. Real worker cuts exercised saved Kanban and neutral or pre-mount fallbacks, including missing menu, readiness and CSS. A separate fresh-tab cut produced only the CRM header in saved and rewritten routes. |
| Focused worker and boot Hoot | Native Chrome at 1366×768: 128/128 cases and 1,505 assertions across six selected suites, including five logout handoff cases. CRM search at 375×667 passed 8/8 cases and 89 assertions. These counts do not replace P3. |
| Root two-tab logout on production assets | With the peer's owner channel blocked, an in-flight logout removed the peer's CRM UI before sending it to login. The original POST completed, then the peer opened the anonymous login form. When the POST failed, the peer remained locked and could retry with the keyboard. Both successful POSTs kept the 303 redirect chain. |
| Focused root worker, real TCP cut | Warmed once online with no extra reload. A fresh `/odoo`-scope launch booted the marked shell and showed 10 cards after the cut; a foreign `db` got the neutral page. After deleting two exact saved action rows, a fresh cut reached the CRM fallback before mount, made zero action POSTs and retired only the matching readiness generation. These are root-only cold-boot observations. |
| Web focused Hoot | Journal: 18 new cases per preset; sender: 2 per preset; scope: 18 per preset; store scoping: 7 per preset; provenance: 12/218 desktop; action-button transport: 9 per preset. The provenance comparison preserved all 47 original desktop cases and their individual assertions; actions parity retained 317 desktop and 117 mobile cases in its narrower slice. The broader Web run still missed the pinned autocomplete case on both presets. |
| Web scope, crypto and logout | Native key/storage compatibility and owner fencing passed in focused Chrome runs. Both dialog and menu paths waited for owner cleanup before the original logout POST in scoped checks. A stale epoch could not clear a newer owner's worker cache; active root cleanup led to the neutral offline page on the next genuine cut. Missing-key and disabled-cache startup fallbacks passed. These results did not cover full shared-device attribution. |
| Harness tools and setup | Five browser-driver unit checks and a real synthetic proxy cut/restart passed; they did not exercise a CRM commit. Fixture checks confirmed the existing `base_automation` webhook ran only for the committed priority change and the IAP trigger survived create. Fresh databases/filestores resolved stale generated-asset references found in some isolated runs. No product bypass or disabled lint check was used for those reruns. |

#### Scoped CRM Hoot fixture replay

Both CRM Hoot presets and the bundle check passed in the independent fixture replay. The run used Chrome for Testing 152.0.7977.82 on a database with CRM initialized and updated. Hoot selected CRM with `id=001e999e` and kept the 15 s per-test limit. The original Odoo test arguments were:

```text
--test-tags '/crm:WebSuite.test_unit_desktop,/crm:MobileWebSuite.test_unit_mobile,/web:HootSuite.test_check_suite' --stop-after-init --log-level=test
```

| Preset | Unchanged branch baseline (`23308584f89`) | Final fixture replay | Replay time (mm:ss) |
| --- | --- | --- | --- |
| Desktop | 534 tests, 5,696 assertions | 534/534 passed, 5,698 assertions | 08:12 |
| Mobile | 509 tests, 5,465 assertions | 509/509 passed, 5,467 assertions | 08:17 |

All executed test IDs matched the baseline. Each preset ran exactly two additional assertions, both in [`@crm/crm_offline_chatter/Log a first offline text note without waiting for cold emoji data`](../static/tests/crm_offline_chatter.test.js). The test checks that the composer closes and CRM still reports offline before the fixture reconnects.

A fresh focused replay covered nine changed flows plus status and Team Switcher. Desktop passed 58/58 with 778 assertions; mobile passed 50/50 with 692 assertions.

The presets mocked RPC and used native browser storage. They did not cut the network or verify server commits. The timings describe this run, not a speed comparison or a guarantee at every host load. The earlier P3 verdict and counts stand.

## Limits that need agreement

- **Agreement 1 · Desktop write in flight.** A healthy desktop write that loses its reply is not queued. The result is uncertain; the rep should check the lead online.
- **Agreement 2 · List writes.** Bulk edits, archive, delete and Lost from a list stay online and unprotected. Offline, change one saved lead from its form.
- **Agreement 3 · Baseline queue.** The upgrade does not recover legacy queued CRM work. A tab still running the baseline can send its own old requests.
- **Agreement 4 · Silent stalls and ping backoff.** No new timer bounds either. An unanswered send waits for the browser or another existing signal; after a long outage the next ping can be far away.
- **Agreement 5 · No desktop priming.** If a rep has never loaded a prerequisite list on desktop, that action may be unavailable at the first cut. A never-verified guard can also block intake on that outage.
- **Agreement 6 · Revocation is not immediate offline.** A disconnected tab cannot learn about a server revocation. Revalidation withholds data on reconnect. If a lead stays visible and a related partner's access changes without a new signature, that saved detail needs its own refresh.
- **Agreement 7 · Unwrapped desktop key window.** The plan allowed an extractable key until wrapping became possible. Current intake instead refuses new work until it can wrap the key. Any previous extractable recovery copy remains protected only by the profile, owner fence and server identity check until rewrapped.
- **Agreement 8 · Healthy desktop costs.** Added bundle bytes and marker reads, the first scoped-menu fetch, idle owner and snapshot writes, the worker update and background precache still cost time or space. No other parity difference is allowed, and P1 did not establish that boundary.

### Device and remaining release limits

- Site-data clearing removes local work, even when the browser granted persistence. Without persistence, the browser can evict storage under pressure. Old read snapshots can also be removed to free space without dropping the journal.
- Insecure contexts and browsers without strict IndexedDB durability cannot accept protected work. Chrome 83, iOS/Safari 15 and Firefox 126 are durability baselines, not guarantees of the whole feature. Both worker scopes need one completed online warm. The scoped install warms `/scoped_app/crm` without storing unbound HTML. When the browser omits a distinct resulting client ID, the worker can bind the offline document using a grant. No physical iPhone was available for the check.
- Anyone with access to the active browser profile can reach that owner's saved copy. On iPhone the Home Screen app uses different storage from Safari. A browser-reported strict commit and process-kill tests do not prove survival of hardware failure or arbitrary power loss.
- The combined mobile flow, full reconnection matrix, S4 targets and pinned release comparisons remain release blockers. Confirm physical installations and full Arabic/dark rendering on a supported webclient. The local observability proof does not substitute for those checks or certify a production deployment.
- The [pull request review](offline_pull_request.md#current-feature-scope-and-index-history) separates the historical index audit and current scoped checks. The final global boundary audit still needs the exact delivery index and its matching reviewer record. A source change after acceptance requires rerunning the affected checks. Keep raw logs, screenshots and recordings outside the checkout.
