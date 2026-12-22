# CRM offline release report

**Do not release as accepted.** An earlier combined run failed cold launch. A later focused root run reopened the pipeline after one online warm and a real network cut; the full cold-launch gate has not passed. The upgrade and regression comparisons failed, and the committed reconnection matrix did not run. Focused real-connection tests showed individual edits, notes and activity completions can replay; they do not establish the release guarantees.

The requested delivery branch is `20.0-crm-offline`, starting at Odoo 20.0 commit `a240a91eb01223f59190f4853f748d675f68eaf2`. The assigned integration branch does not descend from that pin. Its common ancestor with the pin is `ee8c13eaa57177845e36b2aee2d8717d013310dd`. The pin served as the read-only comparison source. The assigned branch stayed in place; no branch switch, history rewrite or external push was used for this report. The required pinned parent and exact 86-path delivery are **not met**. The compared history has no merge commits, but that does not establish the requested lineage.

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

This table covers the Web paths in the feature delta, not the inherited differences from the pin. It includes the 17 planned Web paths and one extra path, `view_service.js`, which lets the offline check reuse the real view request builder. No Mail or CRM-dependent add-on file, manifest, dependency, migration script or deployment changed in the feature delta. The stock CRM progress template is unchanged. The CRM offline template extension links degraded progress controls to a focusable reason.

| Web path | Mode and requirement | Integration point or test scope |
| --- | --- | --- |
| `addons/web/static/src/core/offline/offline_plugin.js` | Updated · REQ-3/4, D2/D3/D11/D13 | Adds the keyed sender and claim check at the existing queue and response seams. Scopes visited and many2x reads; unclaimed models keep the legacy sender. |
| `addons/web/static/src/core/offline/offline_journal.js` | Created · REQ-3, INV-1/2/6, D1/D6/D9/D10 | Owns `offline_queue`, strict transactions, sequence, placeholder settlement, format changes and client attempt traces. The generic IndexedDB wrapper stays in place. |
| `addons/web/static/src/core/offline/offline_scope.js` | Created · REQ-1/4, INV-4, D2–D4/D16/D19 | Owns the device epoch, boot checks, keys, scoped menus, logout broadcast and worker messages. |
| `addons/web/static/src/core/crypto.js` | Updated · REQ-1/4, D3 | Accepts a native key and adds queue-key wrap and unwrap. Retains the online hex read-key codec. |
| `addons/web/static/src/start.js` | Updated · REQ-1/4, D4/D5 | Checks saved inputs and opens the persisted read key before mounting a worker-marked boot. Captures the online shell for the menu service to bind after render. |
| `addons/web/static/src/core/network/rpc_cache.js` | Updated · REQ-1, D18 | Reports RAM, disk or network source and saved time to opt-in readers. CRM lists and boards can keep a saved result on a failed refresh. |
| `addons/web/static/src/webclient/actions/action_plugin.js` | Updated · REQ-1/3, D17 | Keeps the optional `call_button` transport. Marked preflight reuses the action request and window-view options used by ordinary routing. |
| `addons/web/static/src/views/view_service.js` | Updated · REQ-1 | Shares the existing `get_views` request builder with marked preflight. The check uses the same action, company, language and viewport cache inputs as the renderer. |
| `addons/web/static/src/service_worker.js` | Updated · REQ-1/4/5, D15/D16 | Uses the same script for both scopes. Binds the saved shell and assets to the active epoch and handles logout; retains `/odoo/offline` and the root cache name. |
| `addons/web/static/src/webclient/menus/menu_service.js` | Updated · REQ-4, INV-4, D4 | Keeps raw menu JSON under `{debug}` in a cache versioned by registry, database and user. Reads require the active epoch stamp. Ends deferred menu work when the client is destroyed. |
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
| Recorded gate runner and controls | Gate runner revision `94d1b7df864a17627ffeba49f242f82e786217aa`; comparison pin above. Native Checkpoint B had errors and hit its 840 s cap. An independent Hoot run found a CRM desktop filter but stopped before any CRM case verdict. The runner records revisions, arguments, tool versions, selected/installed modules and per-case results in `plan.json`, `checkpoints.json`, `offline.json` and `P1.json`–`P3.json`. |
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

Run either gate command from the checkout that contains the harness. Set `$scratch` to an existing directory outside that checkout that only you can write to. To rerun the live gate, start with a clean, committed checkout. Reserve ten loopback ports starting at `$port_base` and run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --port-base "$port_base"`.

To audit the Git index, set `$review` to the path of an existing reviewer JSON file whose `index` digest matches the exact staged index. Run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --staged-review "$review"`.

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

Both unchanged pinned menu cases passed in the integrated desktop selection (**149/149**, 1,382 assertions). They had timed out before any assertion when the composite cache key missed their seeded rows. See the [exact case names and cache contract](offline_pull_request.md#pinned-menu-cases). The focused run does not replace the failed P3 comparison.

At integration, desktop Hoot failed 5/8 full branch runs; paired runs on the pre-feature base `ee8c13eaa57177845e36b2aee2d8717d013310dd` passed 5/5. Intermittent failures hit the kanban case “[Offline] keep facets name when coming back online”, the list case “[Offline] editable list (create)”, and the tag cases “[Offline] Many2ManyTagsField” and “[Offline] Many2ManyTagsField autopopulated”, followed by “Many2ManyTagsField with color: rendering and edition on desktop”. The store-settlement fix left the pinned tests unchanged; full desktop `@web` passed 4/4 runs with 6,576 cases each, and desktop Hoot also passed 1,568 `@mail` and 182 `@crm` cases. Mobile Hoot passed 4,025 `@web`, 78 `@mail` and 176 `@crm` cases; the CRM module suite passed 185/185, and the regression set had the same eight inherited failures in 941 cases. These runs are integration evidence, not a full P3 pin comparison: the harness rejects the branch because it does not descend from the required pin.

### Checkpoints and primary gate

| Check | Verdict | Evidence |
| --- | --- | --- |
| A · Guard and schema contract | **passed** | 40 server cases and real HTTP distinctions: pin without route (404), branch before update (`not_ready`) and upgraded branch ready. The ready server rejected changed registry/protocol without applying; a valid dispatch committed. |
| B · Keyed write end to end | **failed** | The gate run saw both mobile errors and a desktop UI test error before the native run timed out. Separate committed mobile resend and healthy desktop save smokes passed. The three earlier Chrome `HttpCase` cases at `ad3144a4c6c24979ef512edd5a53b4109383b82e` also passed; they do not override the gate result or prove committed state. |
| C · Install, worker and cold bootstrap | **failed** | The runner did not establish a cold start with the required data and fallbacks. A separate Chrome visit verified the public install page, scoped manifest and worker header. Those observations do not prove offline relaunch. |
| D · Dashboard and signals | **not run** after the ledger schema restoration | The full local observability check passed at `5b599f38161d309df6b7941f6c0699a0fb11d793`. The scoped checks below do not repeat it. |
| Primary gate: Reconnection invariants | **not run** | B and C did not pass. Of 195 required cells, 195 were not run and zero passed. Eight structural exclusions are outside that denominator. |

A matrix cell represents a real cut or interruption and a normal-server commit check. `N` means required and not run, `—` means structurally excluded, and `·` means not selected for that extra trial. Rows are phone unless a desktop row is listed. Columns: I0 queue during a cut; I1 drop before arrival; I2 roll back while the server waits on the lead lock; I3 lose the committed reply; I4 duplicate concurrent copies; I5 kill Chrome before forwarding and after commit; I6 hold an unanswered request until a later read; I7 kill at first received bytes; I8 refuse intake under quota; I9 seeded flapping.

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
| V9 Quick create, then move | N | N | — | N | N | N×2 | N | · | · | · |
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

I0 excludes V10 and V17 because Form New and the online Lost wizard cannot start offline. I2 excludes V8, V9 and V10 because the create has no existing lead row to lock, both V18 device cases because this note fixture writes Mail rows, and V19 because the fixture writes activity and Mail rows. The I7 process-death trials do not model power loss. The attempted quota override in a separate fixture did not force a real intake failure.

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

| Check | Verdict | Observation or missing proof |
| --- | --- | --- |
| S1 · Concurrent edit from another session | **not run** | No qualifying two-session, real-cut comparison of authorship and field-level outcomes. |
| S2 · Interruptions mid-send and mid-upgrade with work pending | **not run** | No combined 50-entry batch restart, legacy-profile migration interruption or interrupted server update with 20 pending entries. The F11 kill is one separate case. |
| S3 · Reads and replay attribution on a shared device | **not run** | Focused key, menu and owner tests do not cover users A/B in one database, C in another, and the three real revocation cases. |
| S4 · Responsiveness with about 10,000 leads under weak or flapping connectivity | **not run** | A 10,000-lead fixture exists, but no benchmark result was supplied. Planned: 4× CPU slowdown, 400 ms round trip, 1% loss at 256 kbit/s (the proxy models loss by connection resets), 36 s seeded flapping with 2–10 s intervals, and a cut. Targets: pipeline <2 s, lead <1 s, pending label <200 ms, no task >200 ms, 200 entries within W. Peak memory was not measured. |
| F1 · Offline cold launch after prior use | **failed** | In an earlier real root cut, the header and “Working offline” appeared without a board or useful fallback. Action and translation requests reset; restoring the link and reloading recovered the card. A separate real cut opened saved Kanban in both scopes and checked foreign-database, missing-asset, menu and readiness fallbacks. Chrome used a display-mode override, not a physical install. The focused single-warm root run below also passed its cases. No run covered the full list, team and history restore in both scopes. |
| F2 · Missing data and unavailable actions | **not run** | Capability Hoot and selected live controls exercised refusal, but not all harness layers with mouse, touch, keyboard and accessibility tree. A saved-stage drop in a partial build did not queue. No completed held-read gate. |
| F3 · Full saved lead context | **unverified** | A first-open cut missed a fetched message. A warmed repeat showed the saved notes and activities through reconnect. Neither established all message ranges, eviction and exact online/offline content together. |
| F4 · Visible freshness and queue state | **unverified** | Component runs showed queue and age text, review and owner redaction. The full state sweep in the committed flow was not completed. |
| F5 · Phone layout and touch | **unverified** | Earlier Chrome tours passed at 375×667 and 412×915, with trusted touch and no viewport overflow; the later gate's native UI run did not complete successfully. Component touch and contrast checks are supporting evidence only. |
| F6 · Install and launch on devices | **unverified** | No Android Chrome or iPhone Safari recordings. The scoped manifest and touch handoff in Chrome are not a real installed launch. |
| F7 · Logout and session end | **unverified** | Focused tests checked owner cleanup before the original POST. In an earlier real root run with the offline-owner channel blocked, logout ended the owner and removed its shell. A fresh cut reached the neutral page, but a separate peer-login race still showed a placeholder. The two-tab success and failed-POST retry below add root evidence, not coverage of both production scopes, server expiry and every uncontrolled or stale tab. |
| F8 · Fail-closed dispatch and compatibility | **unverified** | Checkpoint A proved direct HTTP 404, `not_ready`, `changed` and ready with committed state. The completed browser sequence with pending entries across every server transition was not observed. |
| F9 · Claimed-model exclusion in the existing queue | **not run** | Hoot exercised claimed/unclaimed rows. No qualifying real Chrome cut-and-reconnect case with both legacy row types was completed. |
| F10 · Dark mode, right-to-left and translations | **unverified** | Isolated RTL and contrast checks, including a synthetic alternate palette, passed their cases. The Community dark-named bundle still showed light surfaces. No complete Arabic translation export and real-app, both-theme parity and contrast run. |
| F11 · Observability | **not run** after the ledger schema restoration | The historical full local pass, with real Odoo, PostgreSQL, Chrome, Prometheus and Grafana, is described below. Scoped scrape checks do not repeat the browser trace or upgrade transition. |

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

An earlier dashboard probe also queried all eight panels on live Odoo and verified datasource binding and populated panels in Chrome. It used a temporary route import and joined six fixture HTTP spans, not browser journal spans. Only the run at the revision above supports the historical D/F11 verdicts.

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
| Focused worker and boot Hoot | Native Chrome at 1366×768: 128/128 cases and 1,505 assertions across six selected suites, including five logout handoff cases. CRM search at 375×667 passed 8/8 cases and 89 assertions. The later integrated desktop selection also passed both unchanged pinned menu cases. These counts do not replace P3. |
| Root two-tab logout on production assets | With the peer's owner channel blocked, an in-flight logout removed the peer's CRM UI before sending it to login. The original POST completed, then the peer opened the anonymous login form. When the POST failed, the peer remained locked and could retry with the keyboard. Both successful POSTs kept the 303 redirect chain. |
| Focused root worker, real TCP cut | Warmed once online with no extra reload. A fresh `/odoo`-scope launch booted the marked shell and showed 10 cards after the cut; a foreign `db` got the neutral page. After deleting two exact saved action rows, a fresh cut reached the CRM fallback before mount, made zero action POSTs and retired only the matching readiness generation. These are root-only cold-boot observations. |
| Web focused Hoot | Journal: 18 new cases per preset; sender: 2 per preset; scope: 18 per preset; store scoping: 7 per preset; provenance: 12/218 desktop; action-button transport: 9 per preset. The provenance comparison preserved all 47 original desktop cases and their individual assertions; actions parity retained 317 desktop and 117 mobile cases in its narrower slice. The broader Web run still missed the pinned autocomplete case on both presets. |
| Web scope, crypto and logout | Native key/storage compatibility and owner fencing passed in focused Chrome runs. Both dialog and menu paths waited for owner cleanup before the original logout POST in scoped checks. A stale epoch could not clear a newer owner's worker cache; active root cleanup led to the neutral offline page on the next genuine cut. Missing-key and disabled-cache startup fallbacks passed. These results did not cover full shared-device attribution. |
| Harness tools and setup | Five browser-driver unit checks and a real synthetic proxy cut/restart passed; they did not exercise a CRM commit. Fixture checks confirmed the existing `base_automation` webhook ran only for the committed priority change and the IAP trigger survived create. Fresh databases/filestores resolved stale generated-asset references found in some isolated runs. No product bypass or disabled lint check was used for those reruns. |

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
- Cold start, the combined mobile flow and the pinned release comparisons remain blockers. Confirm physical installations and full Arabic/dark rendering before promising them. The local observability proof does not substitute for those checks or certify a production monitoring deployment.
- The staged release audit must still run with the exact delivery set and the pull request review record. A source change after acceptance requires a rerun of the affected checks. Keep the run logs, screenshots and recordings outside the checkout; use the final handoff for the actual commit log and commit-message review.
