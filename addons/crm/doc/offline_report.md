# CRM offline release report

**Release blocked.** The earlier failures in desktop parity (P1), upgrade metadata (P2) and large-pipeline responsiveness (S4) still stand. Two unchanged stored-menu tests timed out in the later Web run, so P3 fails even apart from ancestry. The reconnection matrix is incomplete. Some revisions cited here are working commits outside the delivery branch's history. In [closing QA](#closing-qa-run-of-f1f11), F3 failed because offline paging did not reach the oldest note. F9 failed the native no-read check on `ea5d47cf4a9` and F10 failed dark desktop rendering parity on `eee51baeffe`; both failed again in closing QA. Physical installation (F6) and native dark contrast remain unverified. See the [release preconditions](#release-preconditions).

The requested `20.0-crm-offline` branch starts at `a240a91eb01223f59190f4853f748d675f68eaf2`. The assigned branch and the pin share ancestor `ee8c13eaa57177845e36b2aee2d8717d013310dd`. The pin is not an ancestor of the current source. The [89-path comparison](offline_pull_request.md#current-feature-scope-and-index-history) includes all 86 planned paths and three extra Web paths. Neither release condition is met.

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

The [bootstrap template](../../web/views/webclient_templates.xml) and [stock menu fixture](../../web/static/tests/webclient/menu_service.test.js) match the pin byte for byte. So do both stock autocomplete source files and the existing Hoot module; see the [three exact-pin comparisons](offline_pull_request.md#exact-pin-widget-correction). The stock browser wrapper also matches the pin. The table lists the Web feature changes. Marked cold boot uses the pinned view service as is. No Mail or CRM-dependent add-on file, manifest, dependency, migration script or deployment changed. While degraded, counted progress segments and the rotting badge offer a focusable reason. An empty track has no focus stop. The stock progress template is unchanged.

| Web path | Mode and requirement | Integration point or test scope |
| --- | --- | --- |
| [`addons/web/controllers/home.py`](../../web/controllers/home.py) | Earlier change outside the frozen file map · REQ-4, INV-4, D4 | The authenticated menu route returns `X-Odoo-Menu-Owner` only on opt-in. The header names the request's database and user. `home.py` is unchanged from `11afa7e881f`; it does not render the new eager hook. |
| `addons/web/static/src/core/offline/offline_plugin.js` | Updated · REQ-3/4, D2/D3/D11/D13 | Adds the keyed sender and claim check at the existing queue and response seams. Scopes visited and many2x reads, and supplies the saved-choice adapter that retires visible options when their scope ends. CRM desktop batches choice writes and flushes them before a saved read. Unclaimed models keep the legacy sender. |
| `addons/web/static/src/core/offline/offline_journal.js` | Created · REQ-3, INV-1/2/6, D1/D6/D9/D10 | Owns `offline_queue`, strict transactions, sequence, placeholder settlement, format changes and client attempt traces. The generic IndexedDB wrapper stays in place. |
| [`addons/web/static/src/core/offline/offline_scope.js`](../../web/static/src/core/offline/offline_scope.js) | Created · REQ-1/4, INV-4, D2–D4/D16/D19 | Owns the device epoch, boot checks, keys, scoped menus and owner-end notices. Exposes the owner-backed start marker. Scoped reads require the matching epoch, registry hash and verified stamp. Writes commit the payload and stamp together. If journal storage is unsupported or denied, an owner-backed online shell without a fence may load menus without saving them. |
| `addons/web/static/src/core/crypto.js` | Updated · REQ-1/4, D3 | Accepts a native key and adds queue-key wrap and unwrap. Retains the online hex read-key codec. |
| `addons/web/static/src/start.js` | Updated · REQ-1/4, D4/D5 | Opens the saved read key and checks the route before mounting the root. Captures the online shell for menu binding. Hides the page while checking an owner-end notice, then tears down the old client when the end is confirmed. |
| `addons/web/static/src/core/network/rpc_cache.js` | Updated · REQ-1/4/5, D18 | Reports response capture time and source to opt-in readers without changing expiry. It uses native shared storage for cross-tab invalidation and rejects the per-tab fallback. The cache skips unused callback copies and revokes shared access when a scoped pipeline read is denied. Cold boot passes checked page replies to the first matching pipeline load; saved-lead navigation keeps its disk checks. `rpc.js` is unchanged. |
| `addons/web/static/src/webclient/actions/action_plugin.js` | Updated · REQ-3/4, D3/D17 | Adds the optional `call_button` transport and installs the offline plugin's adapter on the stock relational picker. For cold startup, CRM's boot check passes the verified action description to the native action manager. |
| `addons/web/static/src/service_worker.js` | Updated · REQ-1/4/5, D15/D16 | Uses the same script for both scopes. Binds the saved shell and assets to the active epoch and handles logout; retains `/odoo/offline` and the root cache name. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | Updated · REQ-4, INV-4, D4 | Chooses the scoped or stock path from how the page started. Shows verified saved menus first. Checks the opted-in eager reply's proof and the active epoch before publishing or saving under `{debug,db,uid}`. Explicit scoped reload checks proof but does not write the cache. |
| `addons/web/static/src/webclient/user_menu/user_menu_items.js` | Updated · REQ-4, D16 | Ends the local epoch before the original menu logout POST. |
| `addons/web/static/src/core/session/check_identity.js` | Updated · REQ-4, D16 | Ends the local epoch before the identity dialog's original logout POST, even without a controlling worker. |
| `addons/web/static/tests/core/offline/offline_journal.test.js` | Created · REQ-3/7, INV-1/2/6 | Focused Hoot checks cover strict intake, cross-connection order, epoch fencing, placeholder retirement, watermark, version changes and traces. |
| `addons/web/static/tests/core/offline/offline_keyed_queue.test.js` | Created · REQ-3/7, INV-2/3 | Focused cases cover serialized sends, stall and late replies, claim exclusion and the unclaimed queue's behavior. |
| `addons/web/static/tests/core/offline/offline_scope.test.js` | Created · REQ-1/4/7, INV-4 | Focused cases cover epoch lifecycle, same-owner key recovery, logout order, missing boot inputs and use of the persisted key. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | Created · REQ-4/7, INV-4, D4 | Covers scoped visits, many2x and menus. Menu cases check saved-first ordering, eager replies that match, differ, return empty or fail, and proof that is missing or wrong. They also cover an ended epoch, stock startup with an owner already bound or binding in flight, storage fallback, legacy-row rejection and reload without a cache write. |
| `addons/web/static/tests/core/network/rpc_cache_provenance.test.js` | Created · REQ-1/7, D18 | Focused headless cases cover RAM, disk and network provenance, and prove a denied scoped refresh discards peer copies. |
| `addons/web/static/tests/webclient/actions/action_button_rpc.test.js` | Created · REQ-3/7, D17 | Focused cases cover the optional button transport, native fallback when absent, and result/error handling. |

### Scoped menu reply evidence

Worker-served offline boots use saved scoped menus. Secure online pages that `startWebClient` marks as owner-backed use scoped menus if they have a trusted shell identity. Other pages keep their ordinary menu path without opening the scoped cache. Both paths clear their menus when the local owner ends.

On a CRM-installed database, [`CrmOfflineHome`](../controllers/offline.py) adds the eager opt-in at lazy render time for each stock bootstrap response. It does not update the stored Web template. On a healthy, secure start without a language override, the shell sends one eager GET with `X-Odoo-Menu-Owner: 1`. It pairs the HTTP response with the JSON promise so the menu service can check the status and owner without sending a second GET.

The adapter leaves the stock bare `&lang` suffix alone. It does not cover Web-only shells or custom or stale templates that lack the stock eager code. The worker still suppresses the eager load on offline boots. Explicit scoped reload sends a separate proof GET and does not write the cache.

A warm start can show verified saved menus while the eager request runs. A first start waits for a proved reply. A captured epoch must still be active before the service publishes or saves that reply. When journal storage is unsupported or denied and the shell has never established a fence, a paired reply must still succeed and prove the shell's identity. Without a pair, that fallback uses ordinary menus. Neither fallback opens or populates the menu cache.

Two [focused CRM HTTP tests](../tests/test_crm_offline_routes.py) cover this integration. One checks the rendered shell and compares ordinary and opted-in menu GET status, headers and body. It also checks the inherited bare `&lang` path returns 404. The other checks that a controller can still change the template and context after `super()` and have those changes appear at render time.

The later cost probe passed; the record does not identify its tested revision. It used the large CRM fixture from the pin, updated with `-u crm`. The first upgraded start sent one menu GET. The response returned HTTP 200 with owner proof. Decoding finished 38.7 ms after the request began.

The probe saw one stale cache version read. The browser saved the new menu only after checking the owner proof. The warm start hit the cache and sent one proved GET (`menu-costs.json`). This probe does not establish full P1 parity.

A separate Chrome replay of the CRM adapter in `f3eea580f3a` covered other start paths. With journal access denied, the Pipeline rendered from one proved GET without creating a menu cache. Sales navigation added no menu requests. A warm start with a language override got the inherited `&lang` HTTP 404. It kept the verified menu without saving it again or sending another GET.

The observations below come from the December 27, 2026 menu record, before the shell began using the first reply as proof. See [release preconditions](#release-preconditions) for the current Web suite.

| Earlier check | Observed result |
| --- | --- |
| Ordinary HTTP against the exact pin | Authenticated GETs with and without `?lang=en_US` returned HTTP 200 with byte-identical JSON and matching normalized headers, including `Cache-Control: no-store`. Neither reply had `X-Odoo-Menu-Owner` or `Server-Timing`. The POST control still returned HTTP 405. The comparison omits per-request dates and cookies and ignores the order of `Allow` methods. See `menu-closure-contract.log`. |
| Opted-in HTTP | The shared route returned HTTP 200 and the same JSON and cache policy as the ordinary GET. `X-Odoo-Menu-Owner` matched the authenticated database and user. See `scoped-menu.headers` and `scoped-menu.body`. |
| Focused Web offline Hoot | Desktop and mobile each passed 286 Web offline cases, including 44 store-scoping cases (`w1_focused.log`). The menu cases cover eager comparison, proof failures, ordinary startup and owner end, and explicit reload without a cache write. |
| Chrome with journal storage denied | A fresh authenticated tab denied the `offline_queue` open. CRM and Contacts still rendered. Startup and public menu reload each sent one ordinary GET and received HTTP 200, without requesting proof. |
| **MENU-01 · Earlier first-start desktop regression** | On the large CRM fixture, the pin and branch each sent one menu GET on each warm Pipeline start. On the first start, the pin sent one and the branch sent two. All replies returned HTTP 200. The harness matched the branch cache write and version reset to the proved reply (`smoke_p1.log`). |
| **MENU-03 · Frozen file map remains open** | The earlier opt-in response header in `home.py` remains outside the file map. It still serves Web-only installations and is separate from the CRM shell adapter. |

See the [current first-start trace](offline_pull_request.md#current-first-start-menu-fetch-trace) and the [earlier menu hook trace](offline_pull_request.md#final-menu-proof-hook-trace) for their separate changes. The [stock menu cases](offline_pull_request.md#pinned-menu-cases) still block P3 alongside the ancestry failure.

#### Historical menu evidence

The one-GET, timing and CRM-only upgrade runs below were recorded in `093862f56de`. They describe the previous proof path, not the final patch.

| Historical check | Recorded result |
| --- | --- |
| Authenticated HTTP after restart | Users 2 and 5 received distinct owner headers on HTTP 200 JSON responses with `Cache-Control: no-store`. Both normalized body digests matched their baseline counterparts. See `menu-wire-before.json` and `menu-wire-consolidated.json`. |
| Chrome after restart | The administrator switched CRM → Contacts → CRM in one document. Chrome sent one startup GET and one GET for an explicit reload. The saved row had `ownerVerified: true`. The salesperson's fresh and warm documents each sent one startup GET with matching proof and no in-app refetch. |
| Native Odoo and route lint | The Web store-scoping and offline-scope selection passed 160 tests and 1,620 assertions per preset. Odoo passed 3/3 tests, including route lint. See `menu-consolidated-suite.log`. |
| CRM-only upgrade in Chrome | On `crm_c64_up`, Chrome 152.0.7977.82 saw no eager `.response`, one menu timing entry per boot and one `ownerVerified: true` row. Phone and desktop profiles each showed 10 cards after relaunch with the proxy cut. The GET carried proof with and without worker interception. |
| Delayed reply on the upgraded database | The proxy held the reply until the bundle started the menu service. Boot completed both when Chrome supplied timing as usual and when the probe withheld it until save. Both runs saw one HTTP 200 GET, one stale version read before render, a committed write and a warm cache hit. |
| Upgrade proof Hoot checks | Both presets passed 170 tests and 1,705 assertions, including 10 timing cases per preset. Odoo passed 3/3 tests, including the Hoot suite check. See `w1_hoot-final.log`. |
| Earlier scoped Hoot | Desktop and mobile each passed 165 cases and 1,716 assertions (`menu-final-hoot.log`). |
| Two-GET revision | Before the eager comparison, a matched Chrome warm start sent one menu GET at the pin and two on the branch. See `pin-live-final.log` and `branch-live-final.log`. |
| Stock menu cases | Both cases timed out after 15 s. See `menu-frozen-suite.log`. |
| Initial focused menu proof patch on `c7b14113a5f` with working-tree changes | Desktop Hoot passed 34 store-scoping tests (470 assertions) and 127 offline-scope tests (1,218 assertions). See `branch-menu-scoped.log` and `branch-menu-scope.log`. |
| Separate native stock selection | The exact pin passed both cases (12 assertions; `pin-menu-hoot.log`). The initial proof patch on `c7b14113a5f` timed out twice after 15 s (`branch-menu-stock.log`). |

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

A check has one verdict: **passed** (meets the condition), **failed** (does not meet it), **skipped** (selected but did not execute), **not run** (no qualifying run started), or **unverified** (observations lack the proof the check needs). Only **passed** counts as a pass, and only for the run and revision cited.

### Run setup

The linked run records below name the source revision when known. “Current source” alone does not identify a commit. Artifact names label private run outputs, not repository files.

Unlisted run details are unavailable: exact command, database name, installed modules, tool versions, server options, seed or counts. The general environment note names Linux and PostgreSQL 16.16 but does not identify which runs used them. Examples and fixture defaults do not fill gaps in a run record.

| Record | Observed setup and scope |
| --- | --- |
| Earlier integrated runner | Runner revision `94d1b7df864a17627ffeba49f242f82e786217aa`; comparison pin named at the top of this report. Native Checkpoint B had errors and hit its 840 s cap. An independent Hoot run found a CRM desktop filter but stopped before any CRM case verdict. The runner records setup and results in `plan.json`, `checkpoints.json`, `offline.json` and `P1.json`–`P3.json`. These are not the records of the later focused runs. |
| Pinned fixture inventory | The demo security restore had 50 installed modules. The separate committed large fixture had 10,000 leads, four linked attachments and 56 installed modules. The demo dependents fixture selected 16 direct and 12 indirect dependents, installed 226 modules and restored all 1,464 filestore files, with no exclusions or missing demos. These inventories are not defaults for every run. |
| Harness defaults, not run results | The reconnect preset starts from `crm` and adds `base_automation`, `crm_iap_enrich` and `crm_livechat`. Its fixture checks observed a webhook only after commit, and an enrichment trigger on create. The harness defines 1920×1080 desktop and 375×667 and 412×915 touch viewports. Its seed-148 examples allow 38 s for recovery after a 10 s outage and about 51.78 s after 36 s of flapping, including 30 s for sending. P3 selects `crm`, `web`, `mail`, `test_lint` and the compatible dependents below. |

Direct dependent selection: `crm_livechat`, `crm_mail_plugin`, `crm_sale_project`, `crm_sms`, `event_crm`, `iap_crm`, `mass_mailing_crm`, `partnership`, `sale_crm`, `survey_crm`, `test_crm_full`, `test_discuss_full`, `test_main_flows`, `website_crm`, `website_crm_partner_assign`, `website_crm_sms`.

Indirect dependent selection: `crm_iap_enrich`, `crm_iap_mine`, `event_crm_sale`, `gamification_sale_crm`, `mass_mailing_crm_sms`, `test_event_full`, `test_website_modules`, `website_crm_iap_reveal`, `website_crm_livechat`, `website_customer`, `website_event_crm`, `website_partnership`.

These commands are examples, not run results. Set `$odoo_python` to the Python executable in your Odoo environment, for example `/opt/odoo-venv/bin/python`. Install Odoo's Python requirements there, including `psycopg2`.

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

The `/crm` and Checkpoint B commands below include two viewport tests that need offline stage moves and quick create. The pending-preview test needs only offline quick create. Use a fresh database initialized with `-i crm --skip-auto-install` and no extra add-ons.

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

P3 excludes the two viewport tests and the pending-preview test on the pin, branch and pin repeat. The expanded dependents fixture can block writes these tests require. A fresh CRM and Accounting install can still allow quick create. [Checkpoint B](#checkpoints-and-primary-gate) runs all three on an eligible fixture and checks refusal separately.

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
viewport_375='-/crm:TestCrmOfflineMobile.test_mobile_375x667'
viewport_412='-/crm:TestCrmOfflineMobile.test_mobile_412x915'
pending_preview='-/crm:TestCrmOfflineMobile.test_pending_preview_space_and_touch'
run_odoo -i "$selected" --with-demo --test-tags "$python_tags,-hoot,$viewport_375,$viewport_412,$pending_preview" \
    --test-enable --stop-after-init --log-level=test
run_odoo --test-tags "$hoot_tags" --test-enable --stop-after-init --log-level=test
```

Native browser tests and the live gate's standalone browser checks need Chrome and websocket-client. The live gate also needs Linux with network and PID namespaces, `unshare`, `ip` from iproute2, and pidfd support for process cleanup.

Run either gate command from the checkout that contains the harness. Use an existing scratch directory you own outside the checkout. Do not use symlinks or allow other users to write to it. To rerun the live gate, start with a clean, committed checkout. Every scratch ancestor must be owned by you or root; group- or world-writable ancestors must be sticky. Reserve ten loopback ports starting at `$port_base` and run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --port-base "$port_base"`.

To audit the Git index, set `$review` to the path of an existing reviewer JSON file whose `index` digest matches the exact staged index. Use a regular file owned by you or root, not writable by others. The audit keeps the evidence directory open and does not require writable ancestors to be sticky. It needs neither Chrome nor websocket-client. Run `"$odoo_python" -B addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch" --staged-review "$review"`.

In the live gate, standalone Chrome listens for the Chrome DevTools Protocol (CDP) only on its private loopback. The gate uses websocket-client with a connection socket created inside the private network. The only relay for non-CDP traffic goes to that session's loopback fixture origin. Chrome runs as PID 1 in its private PID namespace. The gate uses a pidfd, a stable kernel handle, to signal Chrome and confirm its exit.

Native Odoo tests and the suite observer run in their own private network namespace. The tests keep Odoo's original driver, and the observer keeps its DevTools WebSocket. The gate relays only the configured PostgreSQL endpoint. Neither browser path exposes a debugger on host loopback.

The real link cuts used a loopback TCP proxy and a persistent Chrome profile. Browser Offline emulation, Hoot's controlled RPC and `HttpCase` cursors are not substitutes for normal-process commits during a cut.

### Release preconditions

All three preconditions still block release. The full gate did not run after the shell and menu service changed to use one proved GET. The [menu cost probe](#scoped-menu-reply-evidence) does not repeat P1, and the newer suite selections do not repeat P3.

| Check | Verdict | Evidence and limit |
| --- | --- | --- |
| P1 · Desktop online parity | **failed** | Earlier [traffic and rendering](#p1-traffic-and-rendering) differed on 24/42 CRM steps and 23/42 dependent steps. [Desktop timing](#p1-desktop-timing) found regressions in 39/84 CRM and 36/84 dependent measures after repairs. |
| P2 · Clean upgrade | **failed** | The [upgrade comparison](#p2-upgrade-comparison) passed upgrade, data, relationships, filestore, schema and browser smoke in both configurations. Metadata failed in both. |
| P3 · Existing suite | **failed** | The [ancestry check and suite records](#p3-suite-records) show two independent blockers: the ancestry check stopped the gate, and two unchanged desktop menu cases passed at the pin but timed out in the later Web selection. |

#### P1 traffic and rendering

The `parity.py` capture record does not identify the candidate revision. Each configuration ran one English, light-mode capture with the branch and two with the pin. CRM matched the pin on 18 of 42 steps; 24 differed. Dependents matched on 19 of 42; 23 differed. Neither configuration sent a forbidden page request or an unexpected worker request. The capture counted 1,368 exact lead-reference deletes per configuration as idle storage work, leaving 54 unexpected storage events in CRM and 57 in dependents.

An earlier merge-base comparison also found SQL differences for the two required administrator grants and generated asset rows, JSON-RPC IDs, and isolated pixels one color-channel level apart. Some observations remained unverified where the controls disagreed. Six upstream commits missing from the branch changed bundles or response bodies against the pin: `87a1773bda6`, `c7f7429776e`, `fa509aa8d90`, `7a9448a472f`, `9b1a92e38db` and `ee5e95bff65`.

#### P1 desktop timing

**P1 speed: failed.** On the same host, Chrome used a healthy connection and a 1920×1080 viewport. Both pinned controls and the branch used databases restored from the same fixture dump and ran with the same server options. The protocol uses 30 interleaved rounds per configuration, with one 60-round repeat for inconclusive measures. Both configurations completed both sets. CRM ran on `faec2fb05bd`. Dependents ran on `ab7cbed19e9`, with the same product code and two harness fixes.

For each step, the harness measured time from input or navigation until the view rendered and page requests settled. It also measured total main-thread long-task time in that window. It computed a bootstrap 95% interval for each median branch-minus-pin difference. An interval wholly above zero fails; a pass also requires an upper bound no higher than the one from comparing the two pinned controls (A/A). In timing rounds, the harness copies only the JSON needed to detect RPC errors returned with HTTP 200. The separate traffic capture keeps response bodies for comparison.

| Configuration | Before repairs (`6adf3afb457`) | After repairs |
| --- | --- | --- |
| CRM (84 measures) | 51 failed, 25 passed, 8 unverified | 39 failed, 32 passed, 13 unverified |
| Dependents (84 measures) | 45 failed, 21 passed, 18 unverified | 36 failed, 40 passed, 8 unverified |

These steps still take longer on desktop. Values are median differences with 95% intervals, in milliseconds. “Passed” means no detected regression for that measurement under the A/A rule.

| Configuration and step | Elapsed | Main-thread long tasks |
| --- | ---: | ---: |
| CRM · First Pipeline boot | +83 [58, 184] | +51 [22, 70] |
| CRM · Login | +65 [12, 78] | — |
| CRM · Delete | +36 [17, 68] | — |
| CRM · Move several cards | +35 [3, 48] | +44 [16, 71] |
| CRM · Clear the progress filter | +33 [18, 67] | +63 [36, 109] |
| CRM · Search | Passed | +60 [18, 79] |
| CRM · Open a lead | +17 [1, 50] | +22 [16, 28] |
| Dependents · First Pipeline boot | +125 [17, 267] | +17 [4, 41] |
| Dependents · Search | Passed | +66 [4, 92] |
| Dependents · Restore a lead | +50 [7, 66] | — |
| Dependents · Open a lead to archive it | — | +55 [12, 62] |

A dash means the table does not list that measurement. The timing logs are `p1crm3-final.txt` and `p1dep5-final.txt`.

**What the repairs changed.** Kanban and List no longer draw the same load twice. On a healthy desktop, Pipeline cards can appear before the search panel mounts. The client defers related-choice writes, updates only changed lead references, and skips unused RPC result copies and offline-only form and chatter work. The earlier CRM elapsed penalties were +624 ms for search, +607 ms for returning to the Pipeline and +141 ms for opening List. Search and opening List now pass on elapsed time. Returning to the Pipeline is still unverified: +23 ms [−18, 69].

**Why desktop is still slower.** The CRM backend JavaScript bundle grew from 6.72 MB to 7.53 MB and the frontend bundle from 1.82 MB to 1.99 MB. In the dependents capture, measured bundle bytes rose from 10.65 MB to 11.47 MB. CPU profiles show that the larger heap brings a major garbage collection into the step that clears the progress filter; on the pin it comes later. Template and offline-marker work also add a few milliseconds per page. The plan lists bundle growth as a risk and requires a revised plan to reduce it. Measuring that cost does not exempt the slowdown from P1.

In an earlier 1920×1080 smoke, the pipeline pixels and a lead's saved revenue, writer and message count matched. The lead screen differed by 112 unmasked pixels. That run did not compare full traffic or timing.

#### P2 upgrade comparison

The `upgrade_check.py` comparison used two configurations, CRM-only and the compatible demo dependents. Each ran `-u crm --stop-after-init` in three copies of its pinned dump: two controls at the exact pin and one candidate. The record does not identify the candidate revision.

In both configurations, the browser smoke opened the pipeline and a lead with history and confirmed guard readiness. No CRM XML IDs for `ir.http` or `utm.mixin` and no extra Mail messages remained. CRM loading suppresses only creation notices for the two new grants. Metadata still failed: `res.partner.tz` selection order differed in both configurations, and the pinned controls differed from each other as well.

#### P3 suite records

The [recorded ancestry command](offline_pull_request.md#p3--existing-suite), `git merge-base --is-ancestor a240a91eb01223f59190f4853f748d675f68eaf2 ea5d47cf4a9`, exited 1. The assigned base `ee8c13ea` is 36 upstream commits behind the pin. No full suite comparison ran after that stop.

On December 28, 2026, CRM and lint ran on fresh databases with demo data and auto-installs enabled. The server used `--workers=0 --max-cron-threads=0`. Chrome for Testing 152.0.7977.82 ran the browser suites. Odoo totals count suite methods; Hoot counts individual cases. A dash means no Hoot count for that selection.

| Selection | Odoo failed / errors / tests | Desktop Hoot | Mobile Hoot passed | Run log |
| --- | ---: | ---: | ---: | --- |
| `/crm` (`-i crm --with-demo --test-enable --test-tags /crm`) | 0 / 0 / 259 | 997 (10,982 assertions) | 935 (10,404 assertions) | `crm.log` |
| `/web:HootSuite.test_check_suite` | 0 / 0 / 1 | — | — | `hootcheck.log` |
| `/test_lint` (`-i crm,test_lint --with-demo --test-enable --test-tags /test_lint`) | 1 / 0 / 42 | — | — | `lint.log` |
| `/web` (earlier) | 1 / 0 / 122 | 6,883 passed, 2 failed | 4,280 (21,248 assertions) | `web.log` |
| `/web` at the exact pin (earlier) | 1 / 0 / 122 | 6,507 (29,658 assertions) | 3,969 (16,823 assertions) | `pinweb.log` |
| 29 dependent add-ons with `base_automation` (earlier) | 3 / 0 / 598 | 1,573 (11,542 assertions) | 78 (308 assertions) | `reg.log` |

The CRM run loaded 50 modules. Eight tests skipped because `base_automation` was not installed. The separate automation run predates the tag change and was not repeated. It ran 105 route, guard, ledger and deleted-activity tests with `crm`, `base_automation`, `crm_iap_enrich`, `crm_livechat`, `sale_crm` and `website_crm_partner_assign` (`auto.log`). None skipped, failed or raised an error.

The Web, dependent-add-on and pinned Web selections also predate the tag change and were not rerun. Web's earlier full selection passed 198 `HootSuite` cases, as did the exact pin. Its only failing suite method was `WebSuite.test_unit_desktop`: two [unchanged stored-menu cases](offline_pull_request.md#pinned-menu-cases) timed out after 15 s each. Both passed at the exact pin. `TestCloc.test_cloc_user_space` passed in that Web run. It failed intermittently at the pin and on `ea5d47cf4a9` with “Cannot read properties of undefined (reading 'info')”. These runs do not replace the full P3 comparison of IDs, skips and assertions.

The inherited lint failure is `TestIndex.test_index_on_dependency` on `resource.resource.calendar_id`. The same three inherited failures recurred among the dependents. `TestWebsiteAllPerformance.test_perf_sql_queries_shop` ran 45 queries against a limit of 44. `TestWebsiteAllPerformanceShop.test_perf_sql_queries_shop` ran 50 against 47. The mobile main-flow tour stopped at step 221 of 315, as on the pin and the assigned base.

Of the earlier live runs, those from `2275da1c404` through `ea5d47cf4a9` saw only one product change: the reason shown for a refused create. The checks for that reason ran again then. Since `ea5d47cf4a9`, the CRM shell and menu service changed to use one proved GET. The earlier P1, P2, reconnection matrix, S1, S4 and F2–F11 live results predate that change. [Closing QA](#closing-qa-run-of-f1f11) then ran F1–F11 again on `0e764d051dc`. That run did not repeat the preconditions, reconnection matrix or secondary checks.

**Focused autocomplete rerun.** The exact pinned case `@web/core/autocomplete/select option while a search is pending` passed in both native Hoot presets, with six assertions each (`autocomplete-exact-case.log`). The focused pass does not satisfy P3.

#### Full CRM Hoot after consolidation

Both native CRM Hoot presets **passed** in the December 28 `/crm` run on the current source (`crm.log`). The desktop and mobile runs selected the full CRM module (`id=001e999e`); mobile excluded the `headless` tag.

| Preset | Cases passed | Assertions | Elapsed (mm:ss) |
| --- | ---: | ---: | ---: |
| Desktop | 997 | 10,982 | 02:09 |
| Mobile | 935 | 10,404 | 02:02 |

Hoot checked browser logic with mocked CRM requests, not committed replay. This run does not replace the exact-pin comparison. P3 remains failed.

### Checkpoints and primary gate

| Check | Verdict | Evidence |
| --- | --- | --- |
| A · Guard and schema contract | **passed** | The historical record does not identify the candidate revision or test total. Native tests and authenticated HTTP checks distinguished pinned 404, pre-update `not_ready`, protocol and registry refusal, and a valid guarded commit. |
| B · Keyed write end to end | **passed** | The historical record does not identify the candidate revision or test total. Mobile and desktop tests covered committed browser writes and SMS refusals. An earlier native run had UI errors and timed out. |
| C · Install, service worker and cold bootstrap | **passed** | The run in installed Chrome 159 does not identify the candidate revision. It verified scoped control and cold launch under a real cut, two fallbacks (foreign database and missing menus) and an intact root scope and cache. An earlier check did not establish cold launch. |
| D · Dashboard and signals | **passed** | Historical local proof only. See the [D and F11 run record](#historical-full-d-and-f11-run) for revisions and signal counts. |
| Primary reconnection matrix | **failed** | The [selected replay executions](#selected-replay-executions) passed 52/52; V7 and I9 did not run in that selection. The [earlier matrix](#earlier-reconnection-matrix) reports 201 passes but lacks the required V7 gesture, including in I9. Neither run clears the gate. |

#### Selected replay executions

On `ea5d47cf4a9`, the recorded `scenarios.py` selection used real proxy cuts and separate PostgreSQL observation of committed effects. It passed 52 executions. Entries use a phone viewport unless noted. `×2` or `×3` counts separate I5 trials, not extra variants.

- V1: I0 (phone and desktop), I2, I4, I5×2, I6, I8. V2: I0, I3, I5×2. V3: I0. V4: I2, I3. V5: I0. V6: I0 (phone and desktop).
- V8: I0, I2. V9: I0, I2, I5×3. V10: I2, I3, I4, I5×2. V11: I0. V12: I0. V13: I3.
- V14: I0 and I2 (phone and desktop), I3. V15: I0. V16: I0, I2, I3. V17: I2, I3. V18: I0 and I2 (phone and desktop), I5×2. V19: I0, I2.

The follow-up also reported passes for G5, G6 and G7. It did not identify their tested revision, fixture, command or counts. The 52 selected executions do not supply those counts or replace the full matrix.

#### Earlier reconnection matrix

The candidate revision for the 201 reported passes is not identified. This record describes real browser runs through the proxy with committed PostgreSQL checks. It does not give a per-invariant count. `P` marks a reported cell pass; `T` marks two passing probes (positional `web_save_multi` and shared-stage drag) without the required gesture. `×n` counts trials, `—` marks an exclusion and `·` means not selected. Rows use phone viewports unless marked desktop.

I0 queues during a cut; I1 drops before arrival; I2 rolls back during a row-lock wait; I3 loses the committed reply; I4 sends concurrent copies. I5 kills Chrome before forwarding and after commit, with a third V9 kill during local retirement. I6 holds the request until a later read, I7 kills Chrome at the first received bytes, I8 refuses intake at quota and I9 tests flapping.

| Variant | I0 | I1 | I2 | I3 | I4 | I5 | I6 | I7 | I8 | I9 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| V1 Form stage | P | P | P | P | P | P×2 | P | P×5 | P | · |
| V1 Degraded desktop | P | P | P | P | P | P×2 | P | · | · | · |
| V2 Form edit with contact sync | P | P | P | P | P | P×2 | P | · | · | · |
| V3 Card priority | P | P | P | P | P | P×2 | P | · | · | · |
| V4 Card salesperson | P | P | P | P | P | P×2 | P | · | · | · |
| V5 Link/unlink tags | P | P | P | P | P | P×2 | P | · | · | · |
| V6 Move one card | P | P | P | P | P | P×2 | P | · | · | · |
| V6 Degraded desktop | P | P | P | P | P | P×2 | P | · | · | · |
| V7 Move several cards | T | T | T | T | T | T×2 | T | · | · | · |
| V8 Quick create | P | P | P | P | P | P×2 | P | P×5 | P | · |
| V9 Quick create, then move | P | P | P | P | P | P×3 | P | · | · | · |
| V10 New from connected form | — | P | P | P | P | P×2 | P | · | · | · |
| V11 Form delete | P | P | P | P | P | P×2 | P | · | · | · |
| V12 Form archive | P | P | P | P | P | P×2 | P | · | · | · |
| V13 Form unarchive | P | P | P | P | P | P×2 | P | · | · | · |
| V14 Won | P | P | P | P | P | P×2 | P | · | · | · |
| V14 Degraded desktop | P | P | P | P | P | P×2 | P | · | · | · |
| V15 Restore | P | P | P | P | P | P×2 | P | · | · | · |
| V16 Offline Lost dialog | P | P | P | P | P | P×2 | P | · | · | · |
| V17 Online Lost wizard | — | P | P | P | P | P×2 | P | · | · | · |
| V18 Log note | P | P | P | P | P | P×2 | P | P×5 | P | · |
| V18 Degraded desktop | P | P | P | P | P | P×2 | P | · | · | · |
| V19 Done with feedback | P | P | P | P | P | P×2 | P | · | · | · |
| Mixed V1–V19 batch | · | · | · | · | · | · | · | · | · | P |

I0 excludes V10 and V17 because Form New and the online Lost wizard cannot start offline. I2 uses a stage or team lock for creates, an author partner lock for notes, and an activity lock for feedback. Other I2 trials lock the fixture lead. The I7 process-death trials do not model power loss.

Focused runs passed V1 stage replay, all five seeded V1 I7 cycles, native quota refusal for V1 and V8, and the V9 I5 before-forward and after-commit cases. The V9 retirement trial killed Chrome during the native mapping, dependent rewrite and create removal transaction. The same profile reopened before all three changes, sent nothing before inspection, and then replayed the move to the committed lead. V11 preserved the detached meeting.

An earlier CRM update advanced only the branch's message and cron sequences. Using one upgraded dump made the V9 I0 and I5 retirement comparisons agree without masking IDs.

The current gate runs a native update for each revision. It aligns shared sequences before dumping both seeds without renumbering existing rows. Both seeds keep past stage totals but omit the start of each lead's current stage. Replay and online saves still record the new stage and its start time.

A rollback can consume IDs without leaving committed rows. In I2, the gate records which sequences advanced on the branch. It sets and verifies those positions on both pinned twins before each runs the same online action. Unchanged dump positions or a rollback on just one twin would leave unequal starts. Matching the starts keeps IDs and links exact without adding masks.

All 13 focused reruns passed, including both desktop cases, I2 cases with no sequence changes, and V8 without a rollback. In V8 I2, the branch lead sequence advanced from 48 to 49; both controls started at 49. A separate check still rejected a wrong follower link and an extra row.

Earlier focused runs passed all seven V4 phone samples across I1–I6, all eight V6 samples on each device class, and all 19 phone I2 cells. V6 phone I0 and V9 phone I2 passed on rerun after the first attempts stopped before intake. Those runs used an extra rollback in one pinned I2 control. The historical G4 result predates the use of equivalent rollback controls.

The eight V7 trials and the mixed I9 batch did not exercise the required gesture. The mounted model and online control sent two different stages through `web_save_multi`. The shared-stage drag used `web_save`; the I9 batch used the model call.

The [earlier I9 diagnostic](offline_pull_request.md#earlier-browser-follow-up), marked `P` above, retired 20 entries from 19 variants in order. It took 2.73 s after the last restore (51.78 s limit). The dependent move used the new lead ID. The run recorded one priority webhook and three enrichment triggers.

G1–G9 are `unverified`. The earlier matrix lacks the tested revision, exact setup, command, and per-check case and assertion counts. The 201 reported passes and 52 later selected executions count replays, not G checks.

The earlier failures cited the missing V7 gesture, not failed assertions. Assertions that required the V7 or I9 gesture were `not run`. The gate still fails.

| Check | Verdict | Historical result and evidence limit |
| --- | --- | --- |
| G1 · Automatic progress | **unverified** | The [earlier matrix](#earlier-reconnection-matrix) reported a failure for V7 only. The check measures drain without another rep action. The I9 timing is diagnostic; there is no separate progress count. |
| G2 · Order | **unverified** | The [earlier matrix](#earlier-reconnection-matrix) reported a failure for V7 only. The check compares committed order with intake order and lets independent work pass rejected or blocked entries. There is no separate order count. |
| G3 · Exactly once | **unverified** | The [earlier matrix](#earlier-reconnection-matrix) reported a failure for V7 only. The check compares ledger rows with business effects, including tracking, mail, activities, Lost wizards, enrichment and webhooks. The record lacks separate apply and effect totals. |
| G4 · Online equivalence | **unverified** | The [earlier matrix](#earlier-reconnection-matrix) reported a failure for V7 only, before equivalent rollback controls. The check compares committed replay with an online twin, masking only differences between the two pinned controls. There is no separate comparison count. |
| G5 · Outcomes | **unverified** | The [earlier matrix](#earlier-reconnection-matrix) and [later follow-up](#selected-replay-executions) reported a pass. The check covers refusals, no-ops, pauses, resume, withheld creates and stale copies. Neither record gives the result and count for each case. |
| G6 · Rejection does not stop the rest | **unverified** | The [earlier matrix](#earlier-reconnection-matrix) and [later follow-up](#selected-replay-executions) reported a pass. Later work applies; Review offers discard and retry for eligible entries. Neither record gives case or assertion counts. |
| G7 · The rep's change wins | **unverified** | The [earlier matrix](#earlier-reconnection-matrix) and [later follow-up](#selected-replay-executions) reported a pass. Explicit edits win, untouched values remain, and stale contact values do not overwrite partner changes. Neither record gives case or assertion counts. |
| G8 · Duplicate copies and acknowledgements | **unverified** | The [earlier matrix](#earlier-reconnection-matrix) reported a failure for V7 only. The record lacks separate counts for forwarded copies, committed applies, committed duplicate replies and browser acknowledgements. |
| G9 · Create then use | **unverified** | The [earlier matrix](#earlier-reconnection-matrix) reported a pass: the move used the committed, authorized lead ID. The [later selection](#selected-replay-executions) reports five V9 executions on `ea5d47cf4a9`, not a separate G9 assertion count. |

#### Focused native results: pending preview and P3 exclusions

These earlier reruns cover pending-preview eligibility and the P3 exclusions. They do not replace the Checkpoint B or F5 results, change any release verdict, or verify installation on physical devices (F6).

| Native selection | Fixture | Result |
| --- | --- | --- |
| Explicit preview preflight (`TestCrmOfflineMobile.test_pending_preview_space_and_touch`) | CRM and Accounting with an active `base_automation` rule | **failed** as expected (1 of 1, exit 1). Readiness blocked offline quick create, so Chrome did not start and the tour did not run. |
| Focused P3 selection (`TestCrmOfflineMobile`) | Same fixture, using the shared P3 exclusions | **passed**: the helper's Back tour and the dedicated stage-move and quick-create refusal test (2 of 2). The two viewport tours and the preview test were not selected. |
| Eligible native UI (`TestCrmOfflineMobile` and `TestCrmOfflineDesktop`) | CRM installed with `-i crm --skip-auto-install`; Chrome 152.0.7977.82 | **passed** (6 of 6). The 14-step tour at 412×915 opened the read-only preview with trusted Space and touch input. After reconnecting, the test verified an empty journal and exactly one matching lead in the expected stage. |

### Secondary evidence and further checks

The S rows retain their cited runs. After the menu-fetch change, all three S2 checks, S3 and the menu cost probe ran outside the full gate. Closing QA also ran all three S2 checks together. The F verdicts come from the separate [closing QA run](#closing-qa-run-of-f1f11); the earlier F results remain as history.

| Check | Verdict | Run evidence and limit |
| --- | --- | --- |
| S1 · Concurrent edit from a second session | **passed** | The [two-session replay](#s1-two-session-replay) on `ea5d47cf4a9` covered edits before and during replay. The initial record had no run. |
| S2 · Interrupt send and upgrade | **passed** | Closing QA passed all three parts in one run on `0e764d051dc`, as described below. The [later focused runs](#later-focused-live-runs) passed [two send interruptions and two client migration boundaries](#s2-and-s4-focused-measurements). The pending server update passed: all 20 original changes applied once in order. The queue settled in 2.84 s against a 336.8 s limit. The send restart pass on `ea5d47cf4a9` used a weaker check and no longer counts. |
| S3 · Shared-device isolation and attribution | **passed** | The [later focused run](#later-focused-live-runs) passed all seven cases: three session endings, three revocations and a late reply (`s3.json`). All seven also passed on `faec2fb05bd`. |
| S4 · Large-pipeline responsiveness | **failed** | In the [three profile results](#s2-and-s4-focused-measurements), all missed the first-card, lead and label targets. Cut and weak exceeded the long-task ceiling; only weak missed its drain window. The initial record had no run; the full benchmark was not rerun. |
| F1 · Cold launch and saved pipeline | **passed** | [Closing QA](#closing-qa-run-of-f1f11). The [earlier focused runs](#later-focused-live-runs) also passed five fallbacks each on desktop and installed Chrome; their revision is unknown. On `faec2fb05bd`, Chrome also restored saved List and Kanban pages and three lead histories. An [earlier root boot](#supporting-runs-not-replacements-for-acceptance) on `48956712002` showed only the header. |
| F2 · Missing data and pre-effect refusals | **passed** | [Closing QA](#closing-qa-run-of-f1f11). The [historical F2 pass](#f2-refusals) on `ea5d47cf4a9` lacks setup, command and counts. A run with no named revision checked 12 controls per device class. |
| F3 · Full saved lead context | **failed** | [Closing QA](#closing-qa-run-of-f1f11). The [historical F3 pass](#f3-saved-history) on `ea5d47cf4a9` lacks setup, command and counts. The earlier 66- and 30-message matches were on `faec2fb05bd`. |
| F4 · Freshness and queue state | **passed** | [Closing QA](#closing-qa-run-of-f1f11). The [earlier F4 runs](#f4-freshness-and-queue-state) passed six cases each on `ea5d47cf4a9` and `faec2fb05bd`. |
| F5 · Touch layout | **passed** | [Closing QA](#closing-qa-run-of-f1f11). The 375×667 and 412×915 tours also passed on `ea5d47cf4a9`, in the earlier [`/crm` selection](#p3-suite-records) (`crm.log`, revision unknown), and on a separate eligible `--skip-auto-install` registry. The earlier combined fixture with Accounting blocked the required actions; see the [native fixture checks](#focused-native-results-pending-preview-and-p3-exclusions). |
| F6 · Install and relaunch on physical devices | **unverified** | [Closing QA](#closing-qa-run-of-f1f11). No run has qualifying device recordings. Desktop Chrome cannot substitute for the [Android Chrome and iPhone Safari checks over HTTPS](#f6--install-and-launch-on-devices-protocol). |
| F7 · Logout and session end | **passed** | [Closing QA](#closing-qa-run-of-f1f11). The [earlier F7 run](#f7-session-end) on `ea5d47cf4a9` passed five session endings. A narrower root test did not cover all five. |
| F8 · Guard compatibility and fail-closed dispatch | **passed** | [Closing QA](#closing-qa-run-of-f1f11). The [historical F8 pass](#f8-guard-compatibility) on `ea5d47cf4a9` lacks setup, command and counts. A run with no named revision covered four pending-profile cases. |
| F9 · Legacy queue exclusion | **failed** | [Closing QA](#closing-qa-run-of-f1f11). In the [earlier run](#f9-legacy-native-read) on `ea5d47cf4a9`, only the native no-read check failed: IndexedDB returned the raw CRM row. |
| F10 · Dark mode, right-to-left and translations | **failed** | [Closing QA](#closing-qa-run-of-f1f11). On `eee51baeffe`, [eight light and mirroring checks passed](#f10-arabic-and-theme-evidence) and six palette checks lacked proof. Two Arabic light comparisons matched the pin; four dark comparisons differed only in Discuss. All six desktop comparisons on `faec2fb05bd` differed. |
| F11 · Observability | **passed** | [Closing QA](#closing-qa-run-of-f1f11). The earlier [scoped scrape](#scoped-ledger-and-observability-checks) returned HTTP 200 in all four states but did not exercise all five signals. The [historical full run](#historical-full-d-and-f11-run) passed at `5b599f38161d309df6b7941f6c0699a0fb11d793`. |

The S2 verdict rests on one run, because the focused passes come from separate revisions. Closing QA ran all three S2 parts through the live gate on clean commit `0e764d051dc`, and all passed. After the link came back, the first 25 keys retired in 4.60 s, all 50 in 5.85 s and the 20 changes from the update run in 4.37 s. QA stopped the launcher once the secondary checks finished, so this was not a full gate run. The record is `qa/testing/o003_d35fd724307270d4.md:40,52–57,172–182` in the checkpoint's review and QA archive.

#### Closing QA run of F1–F11

[Closing QA evidence](offline_pull_request.md#release-evidence) covers clean commit `0e764d051dc69144ea687f2d5f4b1ceb7a33ddae` against the exact pin `a240a91eb01223f59190f4853f748d675f68eaf2`. QA used seed 148, committed PostgreSQL 16.16 fixtures and real TCP cuts. Browser runs used Chrome for Testing 152.0.7977.82 and installed-app Chrome 159.0.8154.58. F11 used Prometheus 3.5.5 and Grafana 12.4.17. The environment also recorded pg_dump 16.16, Python 3.14.4, websocket-client 1.9.2, Pylint 4.0.5 and ESLint 8.57.1.

A private driver called `run_further` once to run the checks in order. This was not the release gate. The driver exited 1 after 4,597.184 s: seven checks passed, three failed and one remained unverified. The later `695aa9b6b67` changed command-line guards in five harness files, not product source.

| Check | Verdict | Time (s) | Cases and observations |
| --- | --- | ---: | --- |
| F1 | **passed** | 161.298 | Desktop and installed Chrome both restored saved views and history; five fallbacks passed in each. |
| F2 | **passed** | 398.203 | Ten phone and desktop cases. |
| F3 | **failed** | 33.980 | One history scenario. The partial history (30 notes and one activity) matched the online JSON byte for byte. The run stopped before full-history equality and eviction. |
| F4 | **passed** | 190.534 | Six freshness and queue states. |
| F5 | **passed** | 68.901 | Two native viewport tours. |
| F6 | **unverified** | 0.002 | Availability check only; no physical devices. |
| F7 | **passed** | 204.059 | Five session endings. |
| F8 | **passed** | 64.393 | Seven compatibility assertions. |
| F9 | **failed** | 34.625 | Only `claimed_not_read` failed, out of six assertions. |
| F10 | **failed** | 3,276.682 | Ten passed, five failed and five unverified. See [Arabic and theme evidence](#f10-arabic-and-theme-evidence). |
| F11 | **passed** | 118.182 | Five signals; see the [local proof](offline_pull_request.md#f11-local-proof). |

#### Later focused live runs

The Git record `0e764d051dc` describes the focused F1, S2 send and client migration, S3 and menu-cost runs as using “current source” but does not identify the tested revision. It does not give database names, installed module lists or exact driver commands. The driver called each scenario once, outside the release gate. It used Chrome for Testing 152.0.7977.82 and Chrome 159.0.8154.58 for the installed F1 run. For checks of committed effects, the browser reached normal Odoo through the proxy and the observer read PostgreSQL separately.

- F1: desktop root and installed CRM cold launch after a real cut, with five fallbacks each (`F1-desktop.json`, `F1-installed.json`). Neither was a physical phone run.
- S2: [restart during a 50-entry batch and two client migration boundaries](#s2-and-s4-focused-measurements) (`S2-mid-send.json`, `S2-client-migration.json`). The control used the exact pin for legacy rows.
- S2, afterward: [one interrupted server update with 20 pending changes](#s2-and-s4-focused-measurements) on the code of `d7d25766741`. That commit adds command-line guards to five harness files and changes no product source. The run's command records give the database name and server options.
- S3: seven cases using a shared browser profile and two databases (`s3.json`). The third tab waits for the access check before it fetches. S3 and F7 allow up to three revocation attempts if an in-flight request restores the session file.

Two focused runs on December 28, 2026 used the current source, the `crm_only` fixture and seed 148. Both used real Odoo, Chrome and PostgreSQL with a TCP proxy that cut the connection. Neither was a release-gate run.

- **Pending and refused tag edits (`tags.json`).** On a 375×667 phone viewport, removing a tag offline left one tag on the card. After the second save added the tag back, the card showed both tags with their original labels and colors. The form showed the same labels and colors when reopened from the card while still offline. The form where the rep picked the tag showed the right label but the default color. The offline picker saves the tag's ID and name, but not its color. On reconnection, both edits applied in order and the committed tag set was unchanged. For a third save, the rep lost access to the lead during the cut. The server refused the save with `AccessError`. Review showed “Tags: Remove a tag and Add a tag” and “This lead is no longer available to you.” without showing a tag ID.
- **F10 phone light mode (`results.json`).** All 17 Arabic checks passed, including the served translations for both new tag strings and the Review screen. All seven English control checks passed, as did mirroring. The run did not cover desktop, dark mode or parity with the pin. F10 remains failed.

#### S1 two-session replay

The `run_s1` scenario on `ea5d47cf4a9` used two salesperson sessions and a real proxy cut. The two timings were before and during replay. Edits preserved both reps' changed fields and tracking authors, left untouched values alone and showed no prompt. The summary gives no independent request or assertion counts.

#### F2 refusals

[Closing QA](#closing-qa-run-of-f1f11) passed F2 on phone and desktop. The refused controls had no effect, and the held read showed an explanation before the proxy forwarded it.

The historical summary reports that the live F2 scenario in `scenarios.py` passed on `ea5d47cf4a9`. It does not give the fixture manifest, browser build, exact command or case and assertion counts for that run.

The [earlier F2 run](offline_pull_request.md#earlier-browser-follow-up) reported a pass on phone and degraded desktop. Each checked 12 controls, protected Won, an unsafe edit, pre-update refusal and a held lead read. The browser showed the helper and Back before the proxy forwarded the read. The requested form rendered after release. Two supplemental Hoot commands timed out before reporting any case verdict. The earlier candidate revision is not identified.

#### F3 saved history

[Closing QA](#closing-qa-run-of-f1f11) failed F3 when offline paging did not reach the oldest note in the 66-note thread. The run did not show whether the page was missing from storage or the pager did not display it.

The historical summary reports that the live F3 scenario in `scenarios.py` passed on `ea5d47cf4a9`. It does not give the fixture manifest, browser build, exact command or case and assertion counts for that run.

The [earlier `gate-smoke11` run](#supporting-runs-not-replacements-for-acceptance) on `faec2fb05bd` passed. It matched details, notes and activities and checked a 66-message history, a 30-message partial history, gaps, refresh and eviction. Earlier F1 and F3 checks read chatter before it finished rendering; the harness now waits for `aria-busy` to clear.

#### F4 freshness and queue state

The live F4 scenario in `scenarios.py` passed six cases on `ea5d47cf4a9`: pending and sending, desktop Review, refused changes, paused changes, saved-on-phone age and no offline UI on healthy desktop. The [earlier `gate-smoke11` run](#supporting-runs-not-replacements-for-acceptance) on `faec2fb05bd` passed the same six.

#### F7 session end

The live F7 scenario in `scenarios.py` passed five endings on `ea5d47cf4a9`: root logout, scoped logout, identity-dialog logout, uncontrolled-page logout and server expiry. The [earlier root two-tab check](#supporting-runs-not-replacements-for-acceptance) did not cover both scopes or all five endings.

#### F8 guard compatibility

[Closing QA](#closing-qa-run-of-f1f11) passed F8. The pending work had no early effect and never fell back to an unkeyed route; it later applied with the same key.

The historical summary reports that the live F8 scenario in `scenarios.py` passed on `ea5d47cf4a9`. It does not give the fixture manifest, browser build, exact command or case and assertion counts for that run.

The Git record `23308584f89` cites `focused-F8.json` for the earlier run with pending entries but does not identify the tested revision. That run covered four cases: pinned 404, pre-update `not_ready`, a changed registry and an unknown protocol. It saw no unkeyed fallback or early effect, then observed the same key apply.

#### F9 legacy native read

[Closing QA](#closing-qa-run-of-f1f11) failed F9 because IndexedDB returned the claimed CRM row. The queue did not list or send it; only the unclaimed partner write reached the server and committed.

The earlier F9 legacy replay scenario on `ea5d47cf4a9` tested two seeded rows. IndexedDB returned the full raw `crm.lead` row, which failed the native no-read condition. The queue decoded the model selector but did not parse the payload, list the row or send it. The partner row was retrieved, listed and synced. An earlier native probe (`f9-legacy.json`, candidate revision unidentified) recorded the same read.

### F1 supporting run: Wave 1 cold boot

The independent run used local Odoo 20.0 in normal server mode on `crm_c41` with CRM demo data (50 installed modules). Chrome reached Odoo through the project's [FixtureProxy](../tests/offline_gate/tcp_proxy.py), which cut real connections. The run used the Wave 1 checkpoint from `23308584f89` through `f8d2c5cd1dc`. The [delivered hunk trace](offline_pull_request.md#delivered-hunk-trace) covers the integrated files, not that historical test tree.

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

This supporting run covered viewport changes, two recovery cases and a healthy-desktop smoke. It did not test physical devices or establish the full F1, P1 or P3 results.

### F1 supporting run: saved leads after a viewport change

On the restarted Odoo development server, Chrome warmed the same demo opportunity at 375×667, first from Kanban and then from List in a separate profile. Both profiles had a saved mobile view and no matching desktop entry. After a real proxy cut, the rep selected the saved card or row on the 1440×900 pipeline. Both opened the same native form with the saved contact, revenue, chatter and ages. Neither sent a `get_views` request.

With the connection still cut, removing the one view entry after pipeline mount kept the card or row visible and announced “This needs the connection.” No form opened and no uncaught exception appeared.

A second real-cut run checked the return from the form in both viewport directions. The native breadcrumb, mobile Back arrow by touch and browser Back restored the same 11 Kanban cards, team, filter, saved time and clean URL without reloading the page. No return sent a view, group or page request. Removing the required view entry after opening the form kept the form visible and announced the connection requirement.

The final CRM Hoot rerun passed 66 desktop cases (886 assertions) and 55 mobile cases (728 assertions). The continuation cases cover Kanban and List, return navigation, missing metadata and an unreadable owner. These checks add to the focused run above; they are not a release-gate rerun.

### S2 and S4 focused measurements

**S2 send restart: later focused pass.** The earlier pass on `ea5d47cf4a9` used a check that counted a committed ledger row and a missing queue row as retirement. A key lost on the device could pass. The earlier timing record reported 25 retirements in 4.78 s and all 50 in 6.66 s. Those timings do not prove retirement. The stricter check needs an ended trace with the acknowledgement and the browser's trusted completion event for each strict retirement transaction.

The batch held 25 revenue edits and 25 notes. The link flapped with seeds 148 and 149. After the first kill, 25 keys retired with 25 matching commit records and 25 stayed pending, 4.56 s after the link came back. After the second kill, all 50 retired with 50 matching records and none stayed pending, 5.67 s after the link came back. Both recoveries fit the 51.78 s window.

Ledger order and counts matched. So did the tracking, message and notification counts. The final form and pipeline settled (`S2-mid-send.json`).

**S2 client migration: later focused pass.** The harness started with profiles containing rows from the exact pin. It interrupted two separate profiles: one at the first `offline_queue` version change, the other at blocked deletion of the legacy database. Both reopened with a complete journal. The version change removed both baseline rows. Neither row appeared in IndexedDB read results after relaunch.

The client did not list, promote or send either row. This does not test a legacy row that remains in the store. The control with an open pinned tab did send legacy writes (`S2-client-migration.json`).

**S2 pending server update: later focused pass.** The run on the code of `d7d25766741` used Odoo, PostgreSQL and Chrome for Testing 152.0.7977.82 with a real connection cut. PostgreSQL showed CRM update work while the module was in `to upgrade`. The updater was killed with SIGKILL. The recovery update exited 0 (`interrupted-update.command.json`, `recovery-update.command.json`).

All 20 original changes stayed pending through the interruption (`interrupted-state.json`). After readiness returned with a new registry hash, each applied once in order, with ledger sequences 1–20. The replay produced 20 tracking values and 20 messages (`upgrade-replay.json`). The queue was empty 2.84 s after the link came back, within the 336.8 s limit (`upgrade-settlement.json`, `upgrade-plan.json`).

An earlier run took 12.23 s. The report at `23308584f89` records it but does not identify the tested candidate. PostgreSQL again showed CRM update work with the module in `to upgrade`. The updater exited on SIGKILL and the recovery update exited 0. All 20 original keys applied in order after readiness returned with the new hash, leaving 20 tracking values and an empty journal.

S4 used 10,000 leads, a 375×667 touch viewport, 4× CPU slowdown and 200 queued edits per profile. Each cold launch started under a real cut. The profiles were a 10 s cut, 36 s of flapping at 2–10 s intervals, and a weak link with a 400 ms round trip, 1% loss and 256 kbit/s. Only the closing weak run identifies its tested revision; its artifacts are listed below. Peak resident memory had no pass target.

| Profile | First card (<2 s) | Lead (<1 s) | Label (<200 ms) | Longest confirmed CRM task (≤200 ms) | Drain time / limit | Peak RSS |
| --- | ---: | ---: | ---: | --- | --- | ---: |
| Cut | 5.36 s | 1.84 s | 200 ms (rounded down) | 338 ms, failed | 17.9 s / 38 s | 1.69 GiB |
| Flapping | 5.28 s | 1.95 s | 239 ms | At least 197 ms, unverified | 42.6 s / 51.8 s | 1.84 GiB |
| Weak (closing run) | 5.631 s | 3.519 s | 922 ms | At least 207 ms, failed | 117.848 s / 32 s, failed | 1.743 GiB (1,872,064,512 bytes) |

**Closing weak run: failed.** By the 32 s deadline, 48 of 200 edits had committed. All 200 eventually applied once, produced 200 tracking values and left the browser journal empty. Chrome could not attribute every long task, but the confirmed 207 ms task already exceeded the ceiling. At 400 ms per round trip, 200 serial sends need at least 80 s before browser or server work. The [decision log](offline_decision_log.md) explains why the 32 s target still stands.

Only the weak profile ran on checkout `92f7bff245e` with a benchmark-evidence-only diff. The [scenario](../tests/offline_gate/scenarios.py) recorded the 80 s floor without changing the target or sender. Cut and flapping retain their earlier results. The run used Chrome 152.0.7977.82 and a committed PostgreSQL database restored from the large `gate` fixture (seed 148, 29 installed modules). The real proxy used seed 148 for loss. The batch had 180 s for setup and up to 240 s of observation after the deadline.

The private `focused-gate.py` driver called the S4 provider and metric checks with `weak` and the run directory. The invocation below uses variables for local paths. The driver set `--port-base 20290`.

```sh
PYTHONPATH="$PWD/addons/crm/tests/offline_gate" \
    "$odoo_python" "$driver" weak "$scratch/focused-weak-closing"
```

The private run retained `focused-results.json` and `weak/0001-S4-weak/performance.json`. In that case directory, `commands.json` records the exact server invocation and `target.json` lists the modules. The server used `--skip-auto-install --workers 0 --max-cron-threads 0`.

**Follow-up timings: failed.** With the same viewport, lead count and CPU slowdown, the first card took 3.1 to 3.2 s in fresh tabs under a real cut without restarting Chrome, versus 5.2 to 5.4 s cold (target: under 2 s). The saved lead took 1.8 to 3.3 s, including live replies when connected (target: under 1 s); the weak-link waiting label took 649 ms after Save (target: under 200 ms).

After the first-load handoff stopped the repeated page reads, two runs of the unchanged S4 cut profile took 5.30 s and 5.28 s to show the first card. Chrome recorded `DOMContentLoaded` at 2.89 s and 2.88 s from navigation. The first run opened the saved lead in 2.95 s; the second could not reach the fixture control for that measurement. The waiting label took 341 ms and 304 ms. The first run measured an attributed offline task of at least 312 ms; attribution remained incomplete in both runs. All 200 queued edits drained in 11.02 s and 15.93 s against a 38 s window. Both cuts restored the saved pipeline, but neither met the first-card target. The other S4 profiles were not rerun for this fix.

### F10: Arabic and theme evidence

[Closing QA](#closing-qa-run-of-f1f11) failed F10: degraded Arabic desktop in dark mode did not reach the pending card, form or note, and the bright background did not verify native dark contrast. All four dark comparisons differed only in Discuss, with the same pixel counts as the earlier run below.

The earlier Arabic and theme scenario in `scenarios.py` ran on `eee51baeffe`. Eight light-mode and mirroring checks passed on phone and degraded desktop in Arabic and English. The lowest measured contrast was 5.28:1. Six palette checks lacked proof because neither Community build used in that run shipped native dark colors.

The earlier healthy-desktop comparison with `a240a91eb01` captured 42 steps per mode. No pixel differed between the two pinned runs. The comparison masked no pixels. Disabling Chrome's partial raster removed the capture noise from the earlier run. The pixel counts below come from `f10-pixels.md`.

| Fixture | Language and theme | Steps with different pixels | Discuss pixels different | Verdict |
| --- | --- | ---: | ---: | --- |
| CRM | Arabic light | 0 | 0 | **passed** |
| CRM | Arabic dark | 1 | 54,986 | **failed** |
| CRM | English dark | 1 | 54,963 | **failed** |
| Dependents | Arabic light | 0 | 0 | **passed** |
| Dependents | Arabic dark | 1 | 54,986 | **failed** |
| Dependents | English dark | 1 | 54,963 | **failed** |

Discuss was the only step with differences. Upstream commit `7a9448a472f` changed dark chat bubble colors and is absent from the assigned branch. The [capture decisions](offline_decision_log.md) explain how the harness settles each frame and verifies the saved board.

### F6 · Install and launch on devices: protocol

1. Serve a test CRM fixture over trusted HTTPS. Use a returning salesperson and a team with a lead, note and activity. Record the build, device, operating system and browser versions. Start online.
2. On physical Android Chrome, open CRM at phone size. In the CRM user menu choose the install item, follow the hosted installer and accept the install prompt. On a physical iPhone, open `/scoped_app?app_id=crm&path=scoped_app%2Fcrm` in Safari, then tap Share → Add to Home Screen.
3. Launch from each home-screen icon. Sign in if needed and verify a standalone launch under `/scoped_app/crm`. Open the team pipeline and the fixture lead online. Verify that the scoped worker controls the page and reported a complete precache. Safari and its Home Screen app do not share storage.
4. Close the installed app, enable airplane mode and relaunch from its icon. Verify the saved team pipeline, saved age and lead history instead of a login or empty screen. Keep the recordings and sanitized worker and screen evidence outside the repository. Both physical runs must pass to mark F6 passed.

### F11 · Observability: local proof

Closing QA proved all five signals on `0e764d051dc`; none was undelivered (`not_delivered: []`). See the [pull request's F11 local proof](offline_pull_request.md#f11-local-proof) for counts and artifacts.

The feature reuses Odoo's JSON logger and `/web/health?db_server_status=1`. It adds correlated browser/guard attempt spans, internal `/crm/offline/ready` and a system-admin bearer route at `/crm/offline/metrics`. Logs carry validated correlation fields, timings and outcomes, not CRM field values. Browser journal traces track acknowledgements and interrupted attempts independently of PostgreSQL effects. No global format change, hosted collector or production dashboard was deployed.

#### Scoped ledger and observability checks

After restoring the plain index, the ledger tests and two metrics HTTP tests passed (12/12) on a private CRM database. The PostgreSQL catalog matched both models' expected definitions, and all indexes were valid. On a 30,003-row fixture, PostgreSQL used `(create_date)` for the creation window and `(confirmed_date)` for the ordered cleanup limit. The duplicate window scanned the table and counted a recent duplicate of an old operation without rounding the cutoff. Autovacuum tests checked batch limits, the remaining-work flag, exact cutoffs and the surviving fence. HTTP tests checked empty and seeded samples, readiness-only output when not ready and separate web liveness.

The scoped final-schema run returned HTTP 200 in all four states (`final-live.log`). The record identifies the schema, not the source revision or exact command. Prometheus 3.5.5 and Grafana 12.4.17 matched one readiness sample when not ready, and ten samples across eight panels in each ready state: empty, seeded and after cleanup. The empty ledger returned two unlabeled zero counts and three `NaN` delay values. On the seeded ledger, all three resends counted, including one with no client time. The delay ranks were −2, 7 and 7 seconds. Cleanup returned `(1000, True)` then `(1, False)` and kept the abandoned row, journal fence and old operation with a recent duplicate. An expiry check removed that operation when its latest duplicate aged out; the duplicate count dropped from one to zero. These results do not establish P2, P3 or full D/F11.

The scoped scrapes did not join browser traces to guard logs, observe an interrupted attempt after Chrome restarted, or test the readiness transition across `-u crm` on the same target. The historical run below exercised all three on an earlier revision.

#### Historical full D and F11 run

D and F11 both passed at `5b599f38161d309df6b7941f6c0699a0fb11d793` using `observability_check.py`. The pinned CRM fixture kept the same PostgreSQL 16.16 database and scrape target across `odoo-bin -u crm --stop-after-init --no-http`. Odoo used a private JSON config with `--log-config`. Prometheus 3.5.5 scraped before and after the update. Grafana 12.4.17 loaded the shipped dashboard and ran all eight queries through its API. Readiness went from 0 to 1 while web and database liveness stayed healthy. Unconfirmed count and age, applied counts, applied-on-resend, refusals, operations with duplicates and reported delay all matched committed ledger evidence. The reported delay included a −15 s median from the fixture's clock skew, not server latency.

After the test killed Chrome 152.0.7977.82 with `SIGKILL`, the same profile reopened. Its trace store marked one attempt interrupted before replay. Client traces joined to guard logs by trace and parent span. The run counted **7 guarded HTTP requests, 9 guard invocations, 3 rollbacks, 2 applies, 1 no-op, 1 committed rejection, 1 committed duplicate answer and 4 delivered acknowledgements**. One request stopped at authentication; invalid metadata produced a guard refusal without echo. Healthy desktop retained its ordinary write and produced no feature trace. No F11 signal was undelivered in that run. The private evidence includes `observability/result.json`, `scrape-before.json`, `scrape-after.json`, `browser.json` and `proxy.json`.

An earlier dashboard probe checked datasource binding and all eight panels on live Odoo. It used a temporary route import and joined six fixture HTTP spans, not browser journal spans.

The focused follow-up on the `a2cfe2298f5` working tree passed D, then ran F11 on a separate fixture. F11 again verified the readiness transition, dashboard queries and browser-to-guard traces. `focused-D.json` and `focused-F11.json` record the two passes. The ledger-restoration scoped scrapes above did not repeat either full run. None of this establishes production deployment or a primary gate pass.

### Supporting runs, not replacements for acceptance

The `gate-smoke11` run on `faec2fb05bd` passed 20 checks, including F1 desktop and installed Chrome, F3, all six F4 cases and all seven S3 subcases. It also passed V1 I0 on desktop and V2 I3, V18 I0/I3 and V19 I0/I3 on phone. I0 queues work during a cut; I3 loses the reply after the server commits. Four integration checks passed: reuse a saved view at phone width; refuse an unsaved lead in an offline List and then open a saved one; return to that List with Back at phone width; and show replay progress in a second tab. This was not a full replay of the reconnect matrix.

The remaining counts below apply only to the named runs. Hoot shows cases and, where available, assertion counts. Odoo native test counts are not Hoot counts, and different branch snapshots cannot be added together.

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

The presets mocked RPC and used native browser storage. They did not cut the network or verify server commits. Their timings describe this run only, and their counts do not replace the pinned P3 comparison.

## Limits that need agreement

- **Agreement 1 · Desktop write in flight.** A healthy desktop write that loses its reply is not queued. The result is uncertain; the rep should check the lead online.
- **Agreement 2 · List writes.** Bulk edits, archive, delete and Lost from a list stay online and unprotected. Offline, change one saved lead from its form.
- **Agreement 3 · Baseline queue.** The upgrade does not recover legacy queued CRM work. A tab still running the baseline can send its own old requests.
- **Agreement 4 · Silent stalls and ping backoff.** No new timer bounds either. An unanswered send waits for the browser or another existing signal; after a long outage the next ping can be far away.
- **Agreement 5 · No desktop priming.** If a rep has never loaded a prerequisite list on desktop, that action may be unavailable at the first cut. A never-verified guard can also block intake on that outage.
- **Agreement 6 · Revocation is not immediate offline.** A disconnected tab cannot learn about a server revocation. Revalidation withholds data on reconnect. If a lead stays visible and a related partner's access changes without a new signature, that saved detail needs its own refresh.
- **Agreement 7 · Unwrapped desktop key window.** The plan allowed an extractable key until wrapping became possible. Current intake instead refuses new work until it can wrap the key. Any previous extractable recovery copy remains protected only by the profile, owner fence and server identity check until rewrapped.
- **Agreement 8 · Healthy desktop costs.** The plan lists added bundle bytes and marker reads, a one-time menu wait, idle owner and snapshot writes, the worker update and background precache. On the [stock CRM shell](#scoped-menu-reply-evidence), the eager menu response supplies its own proof without a second GET. The [earlier P1 timing runs](#p1-desktop-timing) found a slowdown. The plan requires a revision to reduce bundle growth and does not waive the slowdown.

### Device and remaining release limits

- Site-data clearing removes local work, even when the browser granted persistence. Without persistence, the browser can evict storage under pressure. Old read snapshots can also be removed to free space without dropping the journal.
- Insecure contexts and browsers without strict IndexedDB durability cannot accept protected work. Chrome 83, iOS/Safari 15 and Firefox 126 are durability baselines, not guarantees of the whole feature. Both worker scopes need one completed online warm. The scoped install warms `/scoped_app/crm` without storing unbound HTML. When the browser omits a distinct resulting client ID, the worker can bind the offline document using a grant. No physical iPhone was available for the check.
- Anyone with access to the active browser profile can reach that owner's saved copy. On iPhone the Home Screen app uses different storage from Safari. A browser-reported strict commit and process-kill tests do not prove survival of hardware failure or arbitrary power loss.
- A tag picked offline uses the default color on the open form until the rep reopens it. The color does not affect the saved change.
- In [F3](#f3-saved-history), a long saved history did not page to its oldest note offline.
- [Physical installation](#f6--install-and-launch-on-devices-protocol) still needs Android Chrome and iPhone Safari over HTTPS. [F10 contrast](#f10-arabic-and-theme-evidence) still needs a native dark build. [F11](#f11--observability-local-proof) proves local signals, not production deployment.
- The [merged file comparison](offline_pull_request.md#current-feature-scope-and-index-history) still exceeds the plan. It is not the staged audit, which needs the exact delivery index and its matching reviewer record. Rerun any acceptance check affected by later code changes. Keep raw evidence outside the checkout.
