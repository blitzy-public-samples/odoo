# CRM offline release report

**Release blocked.** The [December 31 live gate](#december-31-2026-final-run) failed. [P1](#december-31-p1) failed in both configurations, and [P3](#december-31-p3) stopped at ancestry. [P2](#december-31-p2) passed. The [reconnection matrix](#december-31-primary-matrix), S4, F9 and F10 also failed. F11 failed in the gate; the corrected check passed four standalone runs. Physical installation and the native dark palette remain unverified.

The release pin `a240a91eb01223f59190f4853f748d675f68eaf2` is not an ancestor of the assigned branch. P3 and the [staged audit](offline_pull_request.md#current-feature-scope-and-index-history) stop there by design. Leave the assigned branch and its history unchanged. The release owner must prepare a separate linear `20.0-crm-offline` delivery from the pin, verify ancestry, the first commit's parent and the exact file set, and rerun the affected acceptance checks.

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
| Edit a saved lead | Protected write | Requires permission, an eligible widget, no related record creation and no live onchange method for that field. Allowed fields: `stage_id`, `user_id`, `tag_ids`, `email_from`, `phone`, `priority`, `name`, `expected_revenue`. Pending text edits update both the card and the conditions that use its text. Dependent fields can keep their saved values until settlement. |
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

Saved details, history and activities show “Saved at” with the time or day of their own copy. A failed refresh leaves that time in place. A live first send does not show “Waiting to send.” Once the sender detects that the first attempt lost its connection, the committed change can show the label without waiting for the trace write. “Sending” shows replay in progress; “could not be sent” indicates a refusal. Review offers Open when the target is still accessible. Only rejected or blocked work can be discarded; Try again submits a new change after later accepted work. Review does not reveal inaccessible names or another owner's work or counts. A paused owner sees sign-in guidance.

The focusable “Why are some actions unavailable?” control explains disabled buttons. Blocked links and menu items have an announced reason. Recovery controls, including Back and Review, remain usable by keyboard and touch. The UI uses translatable terms, logical spacing and Odoo theme tokens. Device, full theme and translation acceptance are separate checks below.

The worker serves the neutral offline page when it cannot prove the current owner and complete saved shell. Marked startup checks the menus, translations, read key, encrypted readiness and the selected route's action and view data before mounting. A missing input shows the CRM fallback with Try again. An unsaved CRM route can return to the saved pipeline with a notice. Inside a running view, a missing or held read can show a reason, Back and saved alternatives while the request remains open.

A page that started offline can publish readiness again after reconnect. The worker rechecks the active owner, the generation it served and its required assets. The page checks fresh Pipeline inputs before publishing. In a focused run, readiness returned within 0.7 s of replay on phone and 0.3 s on desktop. The saved board opened on the second cut on both devices, after an applied or a refused edit. Before the repair, the phone still lacked readiness 16 s after replay and showed the generic Offline page.

## What changed outside CRM

Compared with the assigned base, 88 paths changed (64 added, 24 modified): 69 in CRM and 19 in Web. The Web count includes 17 feature paths and two restorations that match the pin. Compared with the pin, 4,717 paths differ (4,600 outside CRM): the 86 feature paths and 4,631 inherited paths.

The [Web Home controller](../../web/controllers/home.py) is no longer changed and matches both the assigned base and the pin. The [bootstrap template](../../web/views/webclient_templates.xml), [stock menu fixture](../../web/static/tests/webclient/menu_service.test.js), stock relational autocomplete helpers and stock browser wrapper also match the pin. Marked cold boot uses the pinned view service as is. No feature change touches a Mail or CRM-dependent add-on file, manifest, dependency, migration script or deployment. While degraded, counted progress segments and the rotting badge offer a focusable reason. An empty track has no focus stop. The stock progress template is unchanged.

### Web feature paths

| Web path | Mode and requirement | Integration point or test scope |
| --- | --- | --- |
| `addons/web/static/src/core/offline/offline_plugin.js` | Updated · REQ-1/3/4, INV-4, D2/D3/D11/D13 | Adds the keyed sender and claim check at the existing queue and response seams. Scopes visited and many2x reads, and supplies the saved-choice adapter that retires visible options when their scope ends. Opens `offline` through the locked cache wrapper so a tab cannot reopen it ahead of a pending table change. CRM desktop batches choice writes and flushes them before a saved read. Unclaimed models keep the legacy sender. |
| `addons/web/static/src/core/offline/offline_journal.js` | Created · REQ-3, INV-1/2/6, D1/D6/D9/D10 | Owns `offline_queue`, strict transactions, sequence, placeholder settlement, format changes and client attempt traces. The generic IndexedDB wrapper stays in place. |
| [`addons/web/static/src/core/offline/offline_scope.js`](../../web/static/src/core/offline/offline_scope.js) | Created · REQ-1/4, INV-4, D2–D4/D16/D19 | Owns the device epoch, boot checks, keys, scoped menus and owner-end notices. Exposes the owner-backed start marker. Scoped reads require the matching epoch, registry hash and verified stamp. Direct `rpc` probes share the cache database lock. Writes commit the menu payload and stamp together. If journal storage is unsupported or denied, an owner-backed online shell without a fence may load menus without saving them. |
| `addons/web/static/src/core/crypto.js` | Updated · REQ-1/4, D3 | Accepts a native key and adds queue-key wrap and unwrap. Retains the online hex read-key codec. |
| `addons/web/static/src/start.js` | Updated · REQ-1/4, D4/D5 | Opens the saved read key and checks the route before mounting the root. Captures the online shell for menu binding. Hides the page while checking an owner-end notice, then tears down the old client when the end is confirmed. |
| `addons/web/static/src/core/network/rpc_cache.js` | Updated · REQ-1/4/5, INV-4, D18 | Reports response capture time and source to opt-in readers without changing expiry. It uses native shared storage for cross-tab invalidation and rejects the per-tab fallback. A separate Web Lock for each of `offline` and `rpc` keeps ordinary opens and RPC entry clears from stalling upgrades or database deletion. The cache skips unused callback copies and revokes shared access when a scoped pipeline read is denied. Cold boot passes checked page replies to the first matching pipeline load; saved-lead navigation keeps its disk checks. `rpc.js` and the shared IndexedDB wrapper are unchanged. |
| `addons/web/static/src/webclient/actions/action_plugin.js` | Updated · REQ-3/4, D3/D17 | Adds the optional `call_button` transport and installs the offline plugin's adapter on the stock relational picker. For cold startup, CRM's boot check passes the verified action description to the native action manager. |
| `addons/web/static/src/service_worker.js` | Updated · REQ-1/4/5, D15/D16 | Uses the same script for both scopes. Binds the saved shell and assets to the active epoch and handles logout; retains `/odoo/offline` and the root cache name. |
| [`addons/web/static/src/webclient/menus/menu_service.js`](../../web/static/src/webclient/menus/menu_service.js) | Updated · REQ-4, INV-4, D4 | On a scoped boot, shows valid saved menus first. Saves a changed native boot reply under `{debug, db, uid}` after showing it and while the captured epoch is active. The authenticated readiness snapshot wins on phone or CRM app first save. An identical native reply or explicit reload writes nothing. |
| `addons/web/static/src/webclient/user_menu/user_menu_items.js` | Updated · REQ-4, D16 | Ends the local epoch before the original menu logout POST. |
| `addons/web/static/src/core/session/check_identity.js` | Updated · REQ-4, D16 | Ends the local epoch before the identity dialog's original logout POST, even without a controlling worker. |
| `addons/web/static/tests/core/offline/offline_journal.test.js` | Created · REQ-3/7, INV-1/2/6 | Focused Hoot checks cover strict intake, cross-connection order, epoch fencing, placeholder retirement, watermark, version changes and traces. |
| `addons/web/static/tests/core/offline/offline_keyed_queue.test.js` | Created · REQ-3/7, INV-2/3 | Focused cases cover serialized sends, stall and late replies, claim exclusion and the unclaimed queue's behavior. |
| `addons/web/static/tests/core/offline/offline_scope.test.js` | Created · REQ-1/4/7, INV-4 | Focused cases cover epoch lifecycle, same-owner key recovery, logout order, missing boot inputs and use of the persisted key. |
| [`addons/web/static/tests/core/offline/offline_store_scoping.test.js`](../../web/static/tests/core/offline/offline_store_scoping.test.js) | Created · REQ-4/7, INV-4, D4 | Covers scoped visits, many2x and menus. Menu tests cover saved-first ordering, one stock GET, changed replies saved and identical replies not saved. They check snapshot precedence, owner end during publication, ordinary startup, storage fallback, legacy-row rejection and reload without a write. |
| `addons/web/static/tests/core/network/rpc_cache_provenance.test.js` | Created · REQ-1/4/7, INV-4, D18 | Focused headless cases cover RAM, disk and network provenance and check that a denied scoped refresh discards peer copies. Cache lock cases check upgrade, deletion and reset ordering, competing table creation, quota errors and unavailable locks. |
| `addons/web/static/tests/webclient/actions/action_button_rpc.test.js` | Created · REQ-3/7, D17 | Focused cases cover the optional button transport, native fallback when absent, and result/error handling. |

### Web paths restored to the pin

| Web path | Mode against the assigned base | Reason |
| --- | --- | --- |
| `addons/web/static/src/core/autocomplete/autocomplete.js` | Updated (upstream restoration) | Restores the pin's cancellation of a pending search when the user selects an option. |
| `addons/web/static/tests/core/autocomplete.test.js` | Updated (upstream restoration) | Restores the pin's test that selects an option during a pending search and checks that the dropdown stays closed. |

See the [exact-pin widget comparisons](offline_pull_request.md#exact-pin-widget-correction).

### Scoped menu reply evidence

Worker-served offline boots use saved scoped menus. Secure online pages that `startWebClient` marks as owner-backed use scoped menus if they have a trusted shell identity. Other pages keep their ordinary menu path without opening the scoped cache. Both paths clear their menus when the local owner ends.

The stock bootstrap starts the GET to `/web/webclient/load_menus` and gives the menu service its JSON promise. Neither the proof header nor the CRM shell adapter ships. A warm start shows valid saved menus first. After showing a changed native reply, the service can save it in `webclient_menu` under `{debug, db, uid}` while the captured epoch is active. An identical reply or explicit reload writes nothing.

The GET does not name the session that produced it. Another person's online boot ends the old epoch and purges its menu row. If journal storage is unavailable and the page never established an owner fence, it can use ordinary live menus without saving them.

A fresh healthy desktop can save menus without a readiness request. The first native save on an uninitialized cache commits the version, menu JSON and owner stamp together. It does not clear empty stores. On a phone or in the CRM app, the authenticated [readiness snapshot](../controllers/offline.py#L1824-L1838) supplies the final row when menus are first saved. The service checks the owner, epoch, debug mode and registry. A late native reply in the same tab cannot replace that row. Readiness can refresh it on reconnect.

An earlier Chrome review found zero verified menu rows on a fresh healthy desktop, even though Contacts still opened online. That observation predates native boot saves. The [December 31 F1 run](#december-31-further-checks) tested cold launch after online use, not from an empty profile. Before the cut, the run waited for the [saved pipeline and lead inputs to commit](../tests/offline_gate/scenarios.py#L3235-L3257).

#### December 28 native menu probe

The focused Chrome run passed `_p1_menu_costs` and the parity write-attribution probe (`probe-smoke.log`). The first upgraded boot saw one stale version read and no stale menu row read. One native GET returned HTTP 200 with no owner header. One menu transaction committed after decode. The next boot hit the cache, made one HTTP 200 GET and wrote nothing. The parity probe credited the first write in the same document as the GET, before the page bound its owner. See `upgrade-menu-events.json` and `warm-menu-events.json`. This was not a P1 run.

#### Earlier proof header and shell adapter

These runs examined the earlier proof-header path. The delivered change in `a8e642f2d93` removed the `X-Odoo-Menu-Owner` header from `home.py` and the CRM shell adapter that used it. The earlier runs do not verify the native path.

The cost probe passed; the record does not identify its tested revision. It used the large CRM fixture from the pin, updated with `-u crm`. The first upgraded start sent one menu GET. The response returned HTTP 200 with owner proof. Decoding finished 38.7 ms after the request began.

The probe saw one stale cache version read. The browser saved the new menu only after checking the owner proof. The warm start hit the cache and sent one proved GET (`menu-costs.json`). This probe does not establish full P1 parity.

A separate Chrome replay of the CRM adapter in `f3eea580f3a` covered other start paths. With journal access denied, the Pipeline rendered from one proved GET without creating a menu cache. Sales navigation added no menu requests. A warm start with a language override got the inherited `&lang` HTTP 404. It kept the verified menu without saving it again or sending another GET.

The observations below come from the December 27, 2026 menu record, before the shell began using the first reply as proof. See the [December 31 suite results](#december-31-suite-results) for the current Web suite.

| Earlier check | Observed result |
| --- | --- |
| Ordinary HTTP against the exact pin | Authenticated GETs with and without `?lang=en_US` returned HTTP 200 with byte-identical JSON and matching normalized headers, including `Cache-Control: no-store`. Neither reply had `X-Odoo-Menu-Owner` or `Server-Timing`. The POST control still returned HTTP 405. The comparison omits per-request dates and cookies and ignores the order of `Allow` methods. See `menu-closure-contract.log`. |
| Opted-in HTTP | The shared route returned HTTP 200 and the same JSON and cache policy as the ordinary GET. `X-Odoo-Menu-Owner` matched the authenticated database and user. See `scoped-menu.headers` and `scoped-menu.body`. |
| Focused Web offline Hoot | Desktop and mobile each passed 286 Web offline cases, including 44 store-scoping cases (`w1_focused.log`). The menu cases cover eager comparison, proof failures, ordinary startup and owner end, and explicit reload without a cache write. |
| Chrome with journal storage denied | A fresh authenticated tab denied the `offline_queue` open. CRM and Contacts still rendered. Startup and public menu reload each sent one ordinary GET and received HTTP 200, without requesting proof. |
| **Earlier first-start desktop regression** | On the large CRM fixture, the pin and branch each sent one menu GET on each warm Pipeline start. On the first start, the pin sent one and the branch sent two. All replies returned HTTP 200. The harness matched the branch cache write and version reset to the proved reply (`smoke_p1.log`). |
| **Frozen file map, now closed** | The opt-in response header in `home.py` was outside the file map. `home.py` matches the pin again. |

See the [first-start trace](offline_pull_request.md#earlier-first-start-menu-fetch-trace) and the [menu hook trace](offline_pull_request.md#earlier-menu-proof-hook-trace) for these earlier changes. The [stock menu cases](offline_pull_request.md#pinned-menu-cases) still block P3 alongside the ancestry failure.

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

The [stable-branch guideline](../../../skills/odoo-guidelines/guidelines/stable.md) normally excludes features and new stored columns; REQ-6 expressly allows these two tables in 20.0. No existing business column, constraint, grant, public model signature, XML ID or translatable source term changes for this feature. The Lost wizard's existing view gains the client `js_class`; the server does not depend on that attribute before update. The normal loader creates model, field, selection and index metadata. The [final P2 comparison](#december-31-p2) checks those additions separately from existing data and metadata.

## Verification evidence

A check has one verdict: **passed** (meets the condition), **failed** (does not meet it), **skipped** (selected but did not execute), **not run** (no qualifying run started), or **unverified** (observations lack the proof the check needs). Only **passed** counts as a pass, and only for the run and revision cited.

### December 31, 2026 final run

**Failed.** The complete gate ran once on the delivered product code, from 05:27:49 to 20:38:50 UTC (54,681 s). The host had 112 cores and a load of 1 to 4. Only the observability check and these documents changed afterward. The comparison used the exact release pin named above.

Run `crm-offline-_2ahc2iq` keeps `plan.json` (tool versions, seed, ports, viewports and targets) and `result.json` (final verdicts). `checkpoints.json`, `primary.json`, `secondary.json`, `further.json` and `P1.json`–`P3.json` hold the detailed observations. Each fixture's `target.json` gives its database and full installed module list; `commands.json` gives its actual invocation and `browser.json` records browser activity when a browser is used. Paths in the commands below are expressed as variables.

The launcher used base port 20640. This command started the run from a clean checkout of the delivered code. `$scratch` is an existing private directory and `$live_gate` is the supplied Odoo live-gate launcher:

```sh
CLONE_INDEX=64 ODOO_CLONE_ROOT="$scratch" "$live_gate"
```

The launcher sets the toolchain environment and then runs:

```sh
"$odoo_python" addons/crm/tests/offline_gate/run_gate.py --scratch "$scratch/gate" --port-base 20640
```

The run used seed 148, Python 3.14.4, PostgreSQL and `pg_dump` 16.16, Chrome for Testing 152.0.7977.82 for ordinary browser checks and tours, and Chrome 159.0.8154.58 for installed-app checks. The plan records websocket-client 1.9.2, Prometheus 3.5.5, Grafana 12.4.17, Pylint 4.0.5 and ESLint 8.57.1. P3 stopped before running lint or the compared suites.

Desktop used 1920×1080. The touch viewports were 375×667 and 412×915. The gate used 10 s cuts, a 36 s flap schedule and five durability cycles, with the precise case windows in `plan.json`. S4 uses 4× CPU slowdown; its targets and results are below.

| Fixture | Database | Installed modules | Evidence |
| --- | --- | ---: | --- |
| Checkpoint A, upgraded | `crm_gate_d94c90fb252f_target_3` | 21 | `reconnection/0003-upgraded/target.json` |
| P1 CRM seed, branch and pin | `crm_gate_95d8402bcc00_target_408`, `crm_gate_95d8402bcc00_target_409` | 50 per arm | `parity/0408-crm-parity-seed/target.json`, `parity/0409-crm-parity-pin-seed/target.json` |
| P1 dependents seed, branch and pin | `crm_gate_95d8402bcc00_target_687`, `crm_gate_95d8402bcc00_target_688` | 226 per arm | `parity/0687-dependents-parity-seed/target.json`, `parity/0688-dependents-parity-pin-seed/target.json` |
| P2 branch arms, CRM and dependents | `crm_gate_8740dc15971e_p2_crm_br`, `crm_gate_8740dc15971e_p2_dependents_br` | 50 and 226 | `upgrade/0965-upgrade-smoke/target.json`, `upgrade/0966-upgrade-smoke/target.json` |

The `crm` seed selects CRM and its normal installs. The `dependents` seed adds the compatible CRM dependents listed under [Run setup](#run-setup). The reconnect preset adds `base_automation`, `crm_iap_enrich` and `crm_livechat`; the named fixture's `target.json` is the module record for each case. The complete parity and upgrade arm names are in `P1.json`–`P2.json` and the linked fixture records.

For example, `reconnection/0003-upgraded/commands.json` records this server with `PGOPTIONS='-c client_connection_check_interval=100ms'`:

```sh
"$odoo_python" -B "$gate_tree/odoo-bin" server -c "$odoo_config" \
    --no-database-list --gevent-port=20641 --skip-auto-install \
    --log-config "$run/reconnection/0003-upgraded/logging.json" \
    -d crm_gate_d94c90fb252f_target_3 --db-filter '^(crm_gate_d94c90fb252f_target_3)$' \
    --data-dir "$run/reconnection/data" --http-interface 127.0.0.1 --http-port 20640 \
    --workers 0 --max-cron-threads 0
```

`$run` is the evidence directory and `$gate_tree` is the checkout. The fixture manifests list modules and options for each arm. P1 enables SQL logging for the fixtures it measures, not for the whole host.

#### December 31 checkpoints

- **A passed.** The pin, before-update, after-update and server-only checks all passed.
- **B passed.** Phone and desktop keyed writes, native mobile and desktop tests, the SMS browser test and SMS refusals all passed.
- **C passed.** Installed Chrome verified scoped service-worker control and a cold launch during a real cut. It also checked the wrong-database and missing-menu fallbacks and the root registration.
- **D passed.** Browser, activity refusal, before-update, after-update and ready-control checks passed.

#### December 31 primary matrix

**Failed.** The 204 cells break down as 193 passed, 9 failed, 0 not run and 2 inapplicable. The failures were the eight V7 cells (I0–I4, I5 before forwarding, I5 after commit, and I6) and the mixed I9 batch, which needs V7. A Kanban drop sends the whole selection to one stage. No supported gesture assigns different stages in one save.

V10 I0 is inapplicable because Form New is unavailable during a cut. V17 I0 is inapplicable because the online Lost wizard is unavailable during a cut; V16 covers the offline dialog.

I5 killed the Chrome process with SIGKILL and relaunched the same profile. It passed 45 of 47 cells across the before-forwarding and after-commit cases and the V9 retirement case. The two failures were V7's missing gesture. V6 single-card drag passed all 16 cells: eight with trusted mouse input on desktop and eight with trusted touch on phone.

| Invariant | Passed | Failed | Not run | Verdict |
| --- | ---: | ---: | ---: | --- |
| G1 · Automatic progress | 190 | 0 | 9 | **not run** |
| G2 · Intake order | 190 | 0 | 9 | **not run** |
| G3 · Exactly once | 193 | 0 | 9 | **not run** |
| G4 · Online equivalence | 190 | 0 | 8 | **not run** |
| G5 · Outcomes | 16 | 0 | 0 | **passed** |
| G6 · Rejection does not stop the rest | 5 | 0 | 0 | **passed** |
| G7 · The rep's change wins | 4 | 0 | 0 | **passed** |
| G8 · Duplicates and acknowledgements | 126 | 0 | 5 | **not run** |
| G9 · Create then use | 9 | 0 | 0 | **passed** |

G1–G3 lack observations from the eight V7 cells and I9. G4 lacks the eight V7 observations. G8 lacks V7's I3, I4, both I5 cases and I6. No observed assertion failed in these invariants. G6 checked blocking, discard, independent replay in order, retention of the rejected change and a new retry key at the tail. G7 checked edited fields, untouched fields, stale augmented values and the absence of a prompt.

#### December 31 secondary checks

- **S1 passed.** A second salesperson edited the lead before and during replay. Each write committed once, tracking kept both authors, and the rep's changes won field by field without a prompt.
- **S2 passed.** Send restart, client migration and the interrupted server update all passed in this run. After the link returned, the first 25 keys settled in 4.29 s and all 50 in 5.21 s (limit 51.78 s). After the interrupted server update, all 20 changes settled in 6.01 s. See `s2-mid-send.json`, `s2-client-migration.json` and `upgrade-settlement.json` under `reconnection/`.
- **S3 passed.** All seven shared-device and revocation cases passed.
- **S4 failed.** Each profile used 10,000 leads, a 375×667 viewport, 4× CPU slowdown and 200 edits. Each cold launch began with the link cut. The profiles used a 10 s cut, 36 s of flapping, or a weak link with a 400 ms round trip, 1% loss and 256 kbit/s. See the per-profile `performance.json` files. Peak resident memory (RSS) has no target.

| Profile | First card (<2 s) | Lead (<1 s) | Waiting label (<200 ms) | Longest confirmed CRM task (≤200 ms) | Drain / window | Applied by deadline | Peak RSS |
| --- | ---: | ---: | ---: | --- | --- | ---: | ---: |
| Cut | 2.27 s, failed | 1.14 s, failed | 107.7 ms, passed | 657.87 ms, failed | 20.03 s / 38 s, passed | 200/200 | 1,932,935,168 bytes |
| Flapping | 2.27 s, failed | 1.18 s, failed | 364.5 ms, failed | At least 643.69 ms, failed | 43.76 s / 51.78 s, passed | 200/200 | 1,972,871,168 bytes |
| Weak | 2.20 s, failed | 1.32 s, failed | 623.0 ms, failed | At least 351.73 ms, failed | 116.74 s / 32 s, failed | 43/200 | 1,816,469,504 bytes |

All three profiles eventually drained all 200 edits. On flapping and weak links, the longest confirmed task exceeds the ceiling even without an upper bound. See [Agreement 9](#limits-that-need-agreement) for the missed drain target.

#### December 31 further checks

| Check | Verdict | Observation |
| --- | --- | --- |
| F1 · Cold launch | **passed** | Desktop and installed Chrome. |
| F2 · Missing data and refusals | **passed** | Ten cases: five in phone-sized Chrome and five in degraded desktop Chrome. |
| F3 · Saved lead context | **passed** | Saved details and history, including gaps and eviction. |
| F4 · Freshness and queue state | **passed** | Six states. |
| F5 · Touch layout | **passed** | Both native viewport tours. |
| F6 · Physical installation | **unverified** | No recordings from Android Chrome or iPhone Safari. Installed Chrome in C and F1 does not replace the [device protocol](#f6--install-and-launch-on-devices-protocol). |
| F7 · Logout and session end | **passed** | Five session endings. |
| F8 · Guard compatibility | **passed** | Pending work stayed on the guarded path. |
| F9 · Legacy queue exclusion | **failed** | Five of six assertions passed. Only `claimed_not_read` failed: IndexedDB returned the old client's queued CRM row. The queue did not list or send it, and the partner row synced. |
| F10 · Arabic and dark UI | **failed** | See the light, dark and exact-pin results below. |
| F11 · Observability | **failed** | The dashboard query ended before the first post-upgrade scrape. The ready control and pre-upgrade check passed. The browser and activity-rejection checks did not run in F11. |

F10 light modes and all four mirror checks passed on phone and desktop in Arabic and English. The Arabic desktop note, form edit and card all entered the journal in both modes. The `desktop-dark`, `desktop-dark-ltr`, `phone-dark`, `phone-dark-ltr` and two dark palette checks are **unverified**: the native dark bundle painted the pipeline bright.

Of the 20 F10 checks, 10 passed, 4 failed and 6 were unverified. Arabic light desktop matched the pin in both CRM and the dependents. All four dark desktop comparisons **failed**, differing only at Discuss: 54,986 pixels in Arabic and 54,963 in English in each configuration. Upstream commit `7a9448a472f` changed Discuss's dark chat bubble colors. The detailed checks are in `f10/results.json`.

The same observability routine passed as Checkpoint D. After the gate check failed, the query end was rounded up to its one-second step. All five checks passed in each of four standalone runs (`after-first` and `after`, each run's `observability/result.json`). The corrected local proof does not change the gate verdict.

#### December 31 P1

**Failed in both configurations.** We compared the branch with two pinned controls restored from the same fixture dump. Chrome captured 42 steps at 1920×1080 in English, light mode and on a healthy link. See `P1.json` in the December 31 run.

| Configuration | Steps passed / failed / unverified | Unmasked pixels | Page requests missing / extra | SQL statements missing / extra | Unexpected storage events |
| --- | ---: | ---: | ---: | ---: | ---: |
| CRM | 20 / 22 / 0 | 0 | 84 / 84 | 29 / 29 | 34 |
| Dependents | 21 / 21 / 0 | 0 | 94 / 94 | 40 / 40 | 37 |

- **Rendering passed.** All 42 screenshots in each configuration matched the pin outside the masks from the two pinned controls (A/A).
- **Page requests and responses failed.** HTML and its asset URLs and bodies differ from the pin, including frontend bundles on the login screens. No healthy desktop step sent a guard, readiness or priming request. Quick create passed in both configurations in this capture.
- **SQL failed.** The differences include asset rows and view metadata reads. CRM's **Edit several leads in List** failed this comparison for the first time. All three arms made the same four page requests. The branch executed 26 statements; each pinned arm executed 33. The seven statements present only on the pin were two `BEGIN`s, two registry signalling checks, one `ROLLBACK`, one `COMMIT` and one `DISCARD ALL`. No business statement or pixel differed in that step.
- **Storage failed.** Two early owner-record puts (boot and Settings) fell outside the allowed idle window in each configuration. When pages closed, the worker deleted cached bindings (16 events in each configuration). Sign-out removed menu and version rows in both logout paths, plus the visited row and many-to-one choice tables in user-menu logout (16 events in CRM, 19 in dependents). Those are the 34 and 37 unexpected events. The comparator separately counted 1,368 exact lead-reference deletes per configuration as allowed cleanup tied to pipeline saves. It matched native menu saves to their replies and commits. It also paired unsaved-view markers with matching pinned writes, and credited saved Lost reasons only after the wizard rendered and the write committed.
- **End state failed.** Only `ir_attachment` differed after masking; the recorded differences concern generated assets, not lead or related business records.

| Desktop cost | CRM, branch / pin unless noted | Dependents, branch / pin unless noted |
| --- | ---: | ---: |
| Bundle bytes | 8,696,277 / 7,787,154 | 11,557,265 / 10,648,496 |
| Cold-boot bundle parse | 118.8 / 102.1 ms | 147.9 / 121.1 ms |
| First post-upgrade menu fetch and decode, branch | 46.3 ms | 90.7 ms |
| Time to paint changed menus | 15.9 / 10.0 ms | 14.8 / 9.2 ms |
| Offline marker reads, branch | 1,265 | 1,319 |

Each configuration recorded one worker installation and activation, seven precache requests (one shell fetch and six HTTP-cache hits), and no unexpected worker requests. Bundle growth was 909,123 bytes in CRM and 908,769 bytes in dependents.

| Phone cost (outside desktop parity) | CRM | Dependents |
| --- | ---: | ---: |
| Guard SQL statements | 14 | Not measured |
| Priming reads | 3 | 3 |
| Readiness requests | 1 | 1 |
| Strict journal intake | 10.85 ms | Not measured |
| Committed menu writes (native / readiness) | 1 / 1 | 1 / 1 |

The dependent phone probe could not send Won through the keyed transport. It did not return a guard SQL count or an intake time. Neither missing value is a zero.

**Desktop timing failed.** The gate measured elapsed time through render and network idle, and total main-thread long-task time. It used 30 interleaved rounds and one 60-round follow-up for inconclusive measures. No round had to be repeated.

| Configuration | Passed | Failed | Unverified |
| --- | ---: | ---: | ---: |
| CRM (84 measures) | 49 | 29 | 6 |
| Dependents (84 measures) | 53 | 22 | 9 |

The table lists every measure that did not pass. Values are median differences and bootstrap 95% intervals in milliseconds. The difference is branch minus pin; A/A compares two pinned controls. An interval wholly above zero fails, even when its lower bound rounds to zero. Otherwise the upper bound must be within A/A resolution to pass. If the follow-up is still inconclusive, the result is unverified.

| Configuration | Step | Measure | Difference [95% interval] | A/A [95% interval] | Rounds | Verdict |
| --- | --- | --- | ---: | ---: | ---: | --- |
| CRM | Archive | Elapsed | 17.3 [-2.9, 48.9] | -2.4 [-31.6, 15.6] | 60 | unverified |
| CRM | First Pipeline boot | Elapsed | 233.8 [141.7, 316.5] | 32.4 [-25.6, 117.5] | 30 | failed |
| CRM | First Pipeline boot | Long tasks | 40.0 [6.5, 60.5] | 23.5 [-2.0, 40.5] | 30 | failed |
| CRM | Open Contacts | Elapsed | 17.2 [1.0, 45.9] | 9.1 [-6.9, 31.9] | 60 | failed |
| CRM | Open Contacts | Long tasks | 4.0 [2.0, 5.0] | 0.5 [-2.0, 2.0] | 30 | failed |
| CRM | Open Discuss | Elapsed | 30.7 [6.8, 43.1] | -1.4 [-27.3, 13.2] | 60 | failed |
| CRM | Sign out through the identity dialog | Elapsed | 7.1 [-2.7, 15.3] | -0.8 [-12.0, 8.7] | 60 | unverified |
| CRM | Archive from List | Long tasks | 8.5 [2.0, 17.5] | -2.5 [-8.0, 6.5] | 30 | failed |
| CRM | Edit several leads in List | Elapsed | 25.1 [0.1, 40.3] | -10.9 [-32.5, 9.2] | 30 | failed |
| CRM | Sign in | Elapsed | 47.8 [14.6, 77.8] | -13.9 [-51.6, 13.4] | 30 | failed |
| CRM | Sign out through the user menu | Elapsed | 18.4 [-2.5, 33.7] | 3.6 [-7.1, 33.0] | 60 | unverified |
| CRM | Log a note | Elapsed | 15.8 [5.6, 45.7] | 4.9 [-17.5, 23.5] | 30 | failed |
| CRM | Open a lead to mark an activity done | Elapsed | 17.4 [0.7, 32.6] | 0.8 [-13.8, 25.9] | 60 | failed |
| CRM | Open a lead to mark an activity done | Long tasks | 6.0 [3.5, 9.5] | 0.0 [-2.0, 3.5] | 30 | failed |
| CRM | Open a lead to archive it | Elapsed | 32.3 [16.0, 68.8] | 2.0 [-12.2, 19.3] | 30 | failed |
| CRM | Open a lead to archive it | Long tasks | 9.0 [5.5, 12.0] | -0.5 [-2.0, 1.0] | 30 | failed |
| CRM | Open a lead to delete it | Elapsed | 35.4 [1.5, 51.4] | -2.3 [-17.7, 11.5] | 30 | failed |
| CRM | Open a lead to delete it | Long tasks | 9.5 [3.5, 13.0] | 2.0 [-0.5, 4.0] | 30 | failed |
| CRM | Open a lead | Elapsed | 49.7 [37.2, 60.7] | 13.5 [-16.7, 25.6] | 30 | failed |
| CRM | Open a lead | Long tasks | 17.0 [15.5, 20.0] | -0.5 [-4.0, 2.5] | 30 | failed |
| CRM | Open a lead to mark it lost | Elapsed | 49.4 [18.2, 65.2] | -1.7 [-16.4, 17.3] | 30 | failed |
| CRM | Open a lead to mark it lost | Long tasks | 6.5 [2.0, 8.0] | 0.5 [-2.0, 2.0] | 30 | failed |
| CRM | Open a lead to log a note | Elapsed | 20.6 [2.1, 34.3] | 2.9 [-18.9, 17.1] | 60 | failed |
| CRM | Open a lead to log a note | Long tasks | 3.5 [1.0, 7.0] | -1.5 [-6.5, 1.5] | 30 | failed |
| CRM | Open a lead to restore it | Elapsed | 34.3 [9.1, 66.6] | -2.4 [-32.1, 14.9] | 30 | failed |
| CRM | Open a lead to restore it | Long tasks | 6.0 [5.0, 8.0] | 0.0 [-4.0, 1.0] | 30 | failed |
| CRM | Open a lead to change its stage | Long tasks | 4.0 [0.5, 8.5] | -1.5 [-4.0, 2.0] | 30 | failed |
| CRM | Open a lead to mark it won | Elapsed | 34.1 [14.9, 41.3] | 0.6 [-16.1, 15.4] | 60 | failed |
| CRM | Open a lead to mark it won | Long tasks | 6.0 [4.0, 8.5] | 0.0 [-4.0, 2.0] | 30 | failed |
| CRM | Clear the progress filter | Elapsed | 18.5 [2.0, 33.8] | 0.6 [-10.7, 18.2] | 60 | failed |
| CRM | Quick create | Elapsed | 13.2 [-0.8, 17.7] | 2.5 [-0.9, 14.4] | 60 | unverified |
| CRM | Apply the rotting filter | Long tasks | 6.0 [-1.0, 12.0] | 1.5 [-5.0, 7.0] | 60 | unverified |
| CRM | Save a contact | Elapsed | 2.2 [-2.1, 15.2] | -1.9 [-14.0, 1.2] | 60 | unverified |
| CRM | Open Settings | Elapsed | 51.0 [20.2, 62.5] | -22.1 [-37.9, -6.3] | 30 | failed |
| CRM | Move one card | Long tasks | 39.0 [2.0, 56.0] | -5.0 [-39.0, 14.0] | 30 | failed |
| Dependents | Mark an activity done | Elapsed | 0.7 [-1.2, 3.1] | 0.1 [-1.8, 1.2] | 60 | unverified |
| Dependents | First Pipeline boot | Elapsed | 134.8 [83.0, 199.3] | -18.2 [-125.2, 42.0] | 30 | failed |
| Dependents | First Pipeline boot | Long tasks | 27.5 [4.5, 43.5] | -4.5 [-21.0, 14.0] | 30 | failed |
| Dependents | Sign out through the identity dialog | Elapsed | 17.5 [6.9, 35.9] | 1.7 [-18.8, 33.3] | 60 | failed |
| Dependents | Edit several leads in List | Elapsed | 3.7 [-14.9, 19.0] | -2.4 [-17.2, 4.8] | 60 | unverified |
| Dependents | Move several cards | Elapsed | 46.2 [14.1, 101.7] | 7.8 [-16.8, 45.2] | 30 | failed |
| Dependents | Move several cards | Long tasks | 28.0 [12.5, 61.5] | -4.5 [-45.5, 14.0] | 30 | failed |
| Dependents | Open a lead to mark an activity done | Long tasks | 5.5 [2.5, 8.0] | -1.5 [-2.5, 0.5] | 30 | failed |
| Dependents | Open a lead to archive it | Long tasks | 6.0 [2.0, 10.0] | -1.0 [-3.0, 1.0] | 30 | failed |
| Dependents | Open a lead to delete it | Elapsed | 18.0 [14.1, 33.3] | -0.8 [-22.9, 2.5] | 30 | failed |
| Dependents | Open a lead to delete it | Long tasks | 8.0 [4.5, 35.0] | -1.0 [-2.5, 1.5] | 30 | failed |
| Dependents | Open a lead | Elapsed | 34.0 [17.4, 59.6] | 3.2 [-15.4, 20.4] | 30 | failed |
| Dependents | Open a lead | Long tasks | 9.0 [6.0, 14.5] | -3.5 [-8.0, 4.5] | 30 | failed |
| Dependents | Open a lead to mark it lost | Long tasks | 3.0 [0.5, 5.0] | -1.0 [-5.0, 1.5] | 30 | failed |
| Dependents | Open a lead to log a note | Long tasks | 8.0 [6.0, 9.0] | 0.0 [-1.0, 2.0] | 60 | failed |
| Dependents | Open a lead to restore it | Elapsed | 16.3 [4.4, 29.2] | -0.5 [-17.5, 15.6] | 60 | failed |
| Dependents | Open a lead to restore it | Long tasks | 7.0 [5.5, 9.5] | -0.5 [-2.5, 2.0] | 30 | failed |
| Dependents | Open a lead to change its stage | Elapsed | 15.8 [-1.1, 18.5] | -14.5 [-24.7, 0.7] | 60 | unverified |
| Dependents | Open a lead to change its stage | Long tasks | 4.0 [2.5, 8.0] | 2.5 [-2.0, 7.5] | 30 | failed |
| Dependents | Quick create | Elapsed | 14.8 [0.0, 57.7] | 1.9 [-3.2, 14.8] | 60 | failed |
| Dependents | Restore | Elapsed | 2.5 [0.2, 14.1] | -0.1 [-14.2, 11.3] | 60 | failed |
| Dependents | Clear the rotting filter | Elapsed | 17.5 [-0.3, 42.6] | -0.5 [-16.8, 15.0] | 60 | unverified |
| Dependents | Clear the rotting filter | Long tasks | 20.5 [-6.5, 43.0] | -4.0 [-10.0, 8.5] | 60 | unverified |
| Dependents | Apply the rotting filter | Elapsed | 16.9 [1.1, 27.4] | 0.4 [-9.1, 9.3] | 30 | failed |
| Dependents | Apply the rotting filter | Long tasks | 10.0 [5.0, 16.0] | 2.5 [-0.5, 7.0] | 30 | failed |
| Dependents | Open Settings | Long tasks | 3.5 [-3.0, 7.0] | -1.5 [-6.5, 5.0] | 60 | unverified |
| Dependents | Move one card | Elapsed | 33.3 [-2.6, 48.6] | -15.9 [-30.8, 13.1] | 60 | unverified |
| Dependents | Move one card | Long tasks | 58.5 [25.5, 73.0] | 4.5 [-22.0, 21.0] | 30 | failed |
| Dependents | Change stage from the statusbar | Elapsed | 8.2 [2.0, 33.9] | 1.2 [-0.7, 2.1] | 60 | failed |
| Dependents | Switch to List | Elapsed | -1.4 [-31.5, 53.3] | -9.1 [-21.7, 8.3] | 60 | unverified |
| Dependents | Switch to List | Long tasks | 26.0 [-30.0, 53.0] | -3.0 [-18.0, 7.0] | 60 | unverified |

#### December 31 P2

**Passed** in both configurations. Upgrade, data, relationships, filestore, schema, metadata and browser smoke all passed. Each configuration used two pinned controls and one candidate restored from the same dump.

| Configuration | Files per arm | Attachment references per arm |
| --- | ---: | ---: |
| CRM | 54 | 64 |
| Dependents | 1,460 | 2,213 |

No file or reference changed. Earlier runs failed only on metadata: the order of `res.partner.tz` selection values. The upgrade comparison uses one recorded Python hash seed for fixture creation and all upgrades so it can compare that order without masking it.

#### December 31 P3

**Failed.** `pinned_ancestry` was the only check: “The branch does not descend from the pinned commit.” There were 4,633 changed paths from the pin to the merge base and 88 from the merge base to the branch. Neither suite arm ran. There are no per-suite counts, skips or expectation deltas for P3.

#### December 31 suite results

These native suites used the same product code as the live gate, on fresh demo databases with `--workers=0 --max-cron-threads=0` and Chrome for Testing 152.0.7977.82. Odoo counts test methods; Hoot counts browser cases. A dash means Hoot was not selected. These suites do not replace P3.

| Selection | Odoo failed / errors / tests | Desktop Hoot | Mobile Hoot | Run log |
| --- | ---: | ---: | ---: | --- |
| `/crm` with auto-installs | 0 / 0 / 265 | 1,097 (11,925 assertions; 02:13) | 997 (11,052 assertions; 02:06) | `crm.log` |
| All `TestCrmOffline` classes with `base_automation` | 0 / 0 / 126 | — | — | `autom.log` |
| `/web:HootSuite.test_check_suite` | 0 / 0 / 1 | — | — | `hootcheck.log` |
| `/test_lint` | 1 / 0 / 42 | — | — | `lint.log` |
| `/web` | 2 / 0 / 122 | 6,905 passed, 2 failed | 4,295 (21,463 assertions) | `web.log` |
| 29 dependent add-ons with `base_automation` | 3 / 0 / 598 | 1,573 (11,542 assertions) | 78 (308 assertions) | `reg.log` |

Eight CRM route tests skipped in `crm_c64_gate` because `base_automation` was not installed. All 126 `TestCrmOffline` tests ran without skips in `crm_c64_autom`. The other database names are in the suite logs. Web failed `TestCloc.test_cloc_user_space` and the desktop Hoot method, where only the [two unchanged stored-menu cases](offline_pull_request.md#pinned-menu-cases) failed. Lint failed `TestIndex.test_index_on_dependency`. The dependents run failed `TestWebsiteAllPerformance.test_perf_sql_queries_shop`, `TestWebsiteAllPerformanceShop.test_perf_sql_queries_shop` and the mobile main-flow tour at step 221 of 315.

### Run setup

The setup notes and examples below describe how to run the checks. The older results that follow are historical. Artifact names label private run outputs, not repository files.

For older runs only, unlisted details are unavailable: exact command, database name, installed modules, tool versions, server options, seed or counts. The general environment note names Linux and PostgreSQL 16.16 but does not identify which runs used them. Examples and fixture defaults do not fill gaps in a run record.

| Record | Observed setup and scope |
| --- | --- |
| Earlier integrated runner | Runner revision `94d1b7df864a17627ffeba49f242f82e786217aa`; comparison pin named at the top of this report. Native Checkpoint B had errors and hit its 840 s cap. An independent Hoot run found a CRM desktop filter but stopped before any CRM case verdict. The runner records setup and results in `plan.json`, `checkpoints.json`, `offline.json` and `P1.json`–`P3.json`. These are not the records of the later focused runs. |
| Earlier pinned fixture inventory | The demo security restore had 50 installed modules. The separate committed large fixture had 10,000 leads, four linked attachments and 56 installed modules. The demo dependents fixture selected 16 direct and 12 indirect dependents, installed 226 modules and restored all 1,464 filestore files, with no exclusions or missing demos. These inventories are not defaults for every run. |
| Harness defaults, not run results | The reconnect preset starts from `crm` and adds `base_automation`, `crm_iap_enrich` and `crm_livechat`. Its fixture checks observed a webhook only after commit, and an enrichment trigger on create. The harness defines 1920×1080 desktop and 375×667 and 412×915 touch viewports. Its seed-148 examples allow 38 s for recovery after a 10 s outage and about 51.78 s after 36 s of flapping, including 30 s for sending. P3 selects `crm`, `web`, `mail`, `test_lint` and the compatible dependents below. |

Direct dependent selection: `crm_livechat`, `crm_mail_plugin`, `crm_sale_project`, `crm_sms`, `event_crm`, `iap_crm`, `mass_mailing_crm`, `partnership`, `sale_crm`, `survey_crm`, `test_crm_full`, `test_discuss_full`, `test_main_flows`, `website_crm`, `website_crm_partner_assign`, `website_crm_sms`.

Indirect dependent selection: `crm_iap_enrich`, `crm_iap_mine`, `event_crm_sale`, `gamification_sale_crm`, `mass_mailing_crm_sms`, `test_event_full`, `test_website_modules`, `website_crm_iap_reveal`, `website_crm_livechat`, `website_customer`, `website_event_crm`, `website_partnership`.

These commands are examples, not run results. Set `$odoo_python` to the project’s Python executable. Install Odoo's Python requirements there, including `psycopg2`.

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

### Requirements and release evidence

| Requirement | Evidence and remaining limit |
| --- | --- |
| REQ-1 · Reach and read | F1 and F3 passed. The large-pipeline check S4 missed first-card and lead targets on all links. |
| REQ-2 · Day-to-day work | F2 and F4 passed. See the [capability inventory](#saved-reads-and-supported-changes) for online-only actions. The positional multi-stage gesture remains unavailable. |
| REQ-3 · Reconnection | S1 and S2 passed. The [primary matrix](#december-31-primary-matrix) still failed; F9 did not prove that legacy CRM rows stay unread. |
| REQ-4 · Shared devices | S3 and F7 passed. [Agreement 6](#limits-that-need-agreement) records what reconnect can and cannot revoke. |
| REQ-5 · Mobile and parity | Installed Chrome and both touch tours passed. F6 and the native dark palette remain unverified. P1 and F10 failed. |
| REQ-6 · Change scope and upgrade | P2 passed. The [release file-set check](offline_pull_request.md#current-feature-scope-and-index-history) remains open on the assigned branch. |
| REQ-7 · Acceptance | P1, P3, the primary matrix and S4 did not pass. The [PR evidence table](offline_pull_request.md#release-evidence) keeps the complete set of verdicts. |
| REQ-8 · Delivery | This report records capabilities, changes, results and the agreements below. The release owner still needs a verified delivery branch from the pin. |

### Release preconditions

| Check | Verdict | Evidence and limit |
| --- | --- | --- |
| P1 · Desktop online parity | **failed** | [December 31 P1](#december-31-p1) matched every screenshot. Page traffic, SQL, storage and generated asset rows differed in both configurations. Timing failed 29 of 84 CRM measures and 22 of 84 dependent measures. |
| P2 · Clean upgrade | **passed** | [December 31 upgrade comparison](#december-31-p2). |
| P3 · Existing suite | **failed** | [December 31 ancestry stop](#december-31-p3). |

#### P1 traffic and rendering

**History · December 27 record.** This capture predates the [December 31 result](#december-31-p1). It does not identify the candidate revision. Each configuration ran one English, light-mode capture with the branch and two with the pin. CRM matched the pin on 18 of 42 steps; 24 differed. Dependents matched on 19 of 42; 23 differed. Neither configuration sent a forbidden page request or an unexpected worker request. The capture counted 1,368 exact lead-reference deletes per configuration as idle storage work, leaving 54 unexpected storage events in CRM and 57 in dependents.

An earlier merge-base comparison also found SQL differences for the two required administrator grants and generated asset rows, JSON-RPC IDs, and isolated pixels one color-channel level apart. Some observations remained unverified where the controls disagreed. Six upstream commits missing from the branch changed bundles or response bodies against the pin: `87a1773bda6`, `c7f7429776e`, `fa509aa8d90`, `7a9448a472f`, `9b1a92e38db` and `ee5e95bff65`.

#### P1 desktop timing

**History · December 27 record.** Speed failed before and after the desktop repairs. Both configurations completed 30 interleaved rounds and a 60-round repeat. CRM ran on `faec2fb05bd`. Dependents ran on `ab7cbed19e9`, with the same product code and two harness fixes. See [December 31 P1](#december-31-p1) for the final timing results.

| Configuration | Before repairs (`6adf3afb457`) | After repairs |
| --- | --- | --- |
| CRM (84 measures) | 51 failed, 25 passed, 8 unverified | 39 failed, 32 passed, 13 unverified |
| Dependents (84 measures) | 45 failed, 21 passed, 18 unverified | 36 failed, 40 passed, 8 unverified |

These steps took longer in the December 27 record. Values are median differences with 95% intervals, in milliseconds. “Passed” means no slowdown detected under the A/A rule.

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

**What the repairs changed.** Kanban and List stopped drawing the same load twice. Pipeline cards could appear before the search panel mounted. The client deferred related-choice writes, updated only changed lead references, and skipped unused RPC result copies and offline-only form and chatter work. Before the repairs, CRM search, returning to the Pipeline and opening List took 624, 607 and 141 ms longer at the median. After the repairs, search and opening List passed on elapsed time in that run. Returning to the Pipeline was unverified: +23 ms [−18, 69].

Earlier CPU profiles showed a major garbage collection while clearing the progress filter on the branch. On the pin it came later. Those profiles describe that run, not the cause of every slowdown. The [December 31 comparison](#december-31-p1) measured larger bundles and longer parsing at first boot in both configurations.

In an earlier 1920×1080 smoke, the pipeline pixels and a lead's saved revenue, writer and message count matched. The lead screen differed by 112 unmasked pixels. That run did not compare full traffic or timing.

**Dependents phone cost supplement.** Both 375×667 touch probes signed in and reached Pipeline; each made one readiness request and three priming reads. The action probe measured strict intake of 6.60 ms and 5.60 ms for two native contact form saves. PostgreSQL recorded both applies and a duplicate receipt. The shared SQL reader did not recognize the server's log prefix. An independent count filtered by the exact fixture database, Odoo application and run interval found two readiness catalog checks. The two applies and the duplicate used 6, 5 and 4 guard statements, respectively. These include the fence, reservation, record locks, confirmation and receipt access. This supplement covers form saves, not Won, and carries no speed verdict (`checks/phone-wave/result.json` and `exact-prefix-sql-counts.json`).

#### P2 upgrade comparison

In the earlier run, the `upgrade_check.py` comparison used two configurations, CRM-only and the compatible demo dependents. Each ran `-u crm --stop-after-init` in three copies of its pinned dump: two controls at the exact pin and one candidate. The record does not identify the candidate revision.

In both configurations, the browser smoke opened the pipeline and a lead with history and confirmed guard readiness. No CRM XML IDs for `ir.http` or `utm.mixin` and no extra Mail messages remained. CRM loading suppresses only creation notices for the two new grants. Metadata failed in that earlier run: `res.partner.tz` selection order differed in both configurations and between the pinned controls. See the [December 31 P2 verdict](#december-31-p2).

#### P3 suite records

The [December 31 suite results](#december-31-suite-results) are separate from the [P3 ancestry stop](#december-31-p3). The tables below record the earlier selections.

A separate direct file comparison using the gate's test path rules found inherited changes to paths protected by the exact-pin test freeze. Twenty-six existing test paths differ from the pin, and `addons/l10n_hu_edi/tests/invoice_xmls/invoice_simple_full_discount.xml` is missing. All 27 match the assigned base: the 26 files have the same bytes, and the same fixture is absent.

The feature's only edits to existing tests append four imports to `addons/crm/tests/__init__.py` and restore `addons/web/static/tests/core/autocomplete.test.js` to the pin. The feature did not weaken any existing test.

The December 28 integrated run used fresh demo databases, `--workers=0 --max-cron-threads=0`, and Chrome for Testing 152.0.7977.82. Odoo counts suite methods; Hoot counts individual cases. A dash means the selection did not report a Hoot count.

| Selection | Odoo failed / errors / tests | Desktop Hoot | Mobile Hoot passed | Run log |
| --- | ---: | ---: | ---: | --- |
| `/crm` with auto-installs | 0 / 0 / 265 | 1,008 (11,092 assertions; 02:05) | 939 (10,432 assertions; 01:59) | `crm.log` |
| CRM guard, routes, deleted-activity and ledger classes with `base_automation` | 0 / 0 / 108 | — | — | `auto.log` |
| `/web:HootSuite.test_check_suite` | 0 / 0 / 1 | — | — | `hootcheck.log` |
| `/test_lint` | 1 / 0 / 42 | — | — | `lint.log` |
| `/web` | 2 / 0 / 122 | 6,878 passed, 2 failed | 4,275 (21,233 assertions) | `web.log` |
| 29 dependent add-ons with `base_automation` | 3 / 0 / 598 | 1,573 (11,542 assertions) | 78 (308 assertions) | `reg.log` |

Eight CRM tests skipped because `base_automation` was absent. None skipped in the 108-test selection. The route tests check stock notification eligibility, SMS actions and `message_type`, the SMS preference, and untraced hooks. Stock `sms` no longer blocks ordinary protected creates, stage moves, Won, Restore, Lost, archive, notes or activity feedback. SMS sends and untraced overrides remain ineligible.

Web failed `WebSuite.test_unit_desktop` and `TestCloc.test_cloc_user_space`. Only the two [pinned stored-menu cases](offline_pull_request.md#pinned-menu-cases) failed in desktop Hoot. Cloc hit the recorded TypeError: “Cannot read properties of undefined (reading 'info')”. Lint failed `TestIndex.test_index_on_dependency`. The three inherited dependent failures recurred: the two Website query-budget tests and the mobile main-flow tour. The counts do not establish the exact-pin comparison of test IDs, skips and assertions.

##### Earlier suite selections

The earlier December 28 CRM and lint runs used fresh demo databases, before the boot and board fixes. Auto-installs were on unless the table says otherwise. The server used `--workers=0 --max-cron-threads=0`. Chrome for Testing 152.0.7977.82 ran the browser suites.

| Selection | Odoo failed / errors / tests | Desktop Hoot | Mobile Hoot passed | Run log |
| --- | ---: | ---: | ---: | --- |
| `/crm` with auto-installs (`-i crm --with-demo --test-enable --test-tags /crm`) | 16 / 0 / 264 | 1,003 (11,049 assertions) | 937 (10,427 assertions) | `crm.log` |
| `/crm` server and tour tests with `--skip-auto-install` | 0 / 0 / 262 | — | — | `crm-nosms.log` |
| `/web:HootSuite.test_check_suite` | 0 / 0 / 1 | — | — | `hootcheck.log` |
| `/test_lint` (`-i crm,test_lint --with-demo --test-enable --test-tags /test_lint`) | 1 / 0 / 42 | — | — | `lint.log` |
| `/web` (earlier) | 1 / 0 / 122 | 6,883 passed, 2 failed | 4,280 (21,248 assertions) | `web.log` |
| `/web` at the exact pin (earlier) | 1 / 0 / 122 | 6,507 (29,658 assertions) | 3,969 (16,823 assertions) | `pinweb.log` |
| 29 dependent add-ons with `base_automation` (earlier) | 3 / 0 / 598 | 1,573 (11,542 assertions) | 78 (308 assertions) | `reg.log` |

**The earlier CRM run with auto-installs failed.** That registry loaded 50 modules, including `sms`, `crm_sms` and `calendar_sms`. At that point the guard refused the stock SMS overrides, blocking creates, stage moves, Lost, notes and activity feedback. Eleven methods failed; the 16 failures include subtests. The same tests passed or skipped without auto-installs. Both Hoot presets passed in the earlier run.

In that earlier CRM run eight tests skipped without `base_automation`. Without auto-installs, the enrichment test skipped too. The earlier automation selection passed 105 tests without skips. It installed `crm`, `base_automation`, `crm_iap_enrich`, `crm_livechat`, `sale_crm` and `website_crm_partner_assign` (`auto.log`).

The earlier Web run and the exact pin each passed 198 `HootSuite` cases. In that Web run, only desktop Hoot failed: the two unchanged stored-menu cases timed out after 15 s each. Cloc passed in that run but failed at the pin and on `ea5d47cf4a9` with the same TypeError as the December 28 integrated run.

The inherited lint failure is `TestIndex.test_index_on_dependency` on `resource.resource.calendar_id`. The same three inherited failures recurred among the dependents. `TestWebsiteAllPerformance.test_perf_sql_queries_shop` ran 45 queries against a limit of 44. `TestWebsiteAllPerformanceShop.test_perf_sql_queries_shop` ran 50 against 47. The mobile main-flow tour stopped at step 221 of 315, as on the pin and the assigned base.

**Focused autocomplete rerun.** The exact pinned case `@web/core/autocomplete/select option while a search is pending` passed in both native Hoot presets, with six assertions each (`autocomplete-exact-case.log`). The focused pass does not satisfy P3.

#### Full CRM Hoot after consolidation

Both native CRM Hoot presets **passed** in the [December 31 `/crm` run](#december-31-suite-results). The December 28 counts are in the [historical table](#p3-suite-records). Hoot proves browser logic, not committed replay.

The earlier full run passed 1,003 desktop cases (11,049 assertions; 02:03) and 937 mobile cases (10,427 assertions; 02:02).

In an intervening run, `@crm/crm_offline_quick_create/Protected healthy quick create sends native defaults and onchange values` failed in both presets and in two desktop repeats. The save succeeded. The trace shows the pending card for about 2–3 ms after settlement (`quick-create-timing.log`). The other 1,007 desktop and 938 mobile cases passed (`hoot2.log`). The board now keeps the replay key without projecting the card while the editor waits for its first guarded reply. The case passed in the December 28 integrated run.

### December 28 focused live checks

These checks used the gate's fixtures, live Odoo and PostgreSQL, Chrome for Testing 152.0.7977.82, and real proxy cuts. They did not rerun the full gate.

| Evidence | Focused checks | Result |
| --- | --- | --- |
| `crm-offline-2y2qhrnq`: `smoke.json` | Combined registry (enrichment, livechat and `base_automation`): SMS boundary; V1 I0 phone, V14 I0 desktop, V8 I0, V8 I3, V9 I0, V16 I0, V18 I0 and V19 I3. The last six entries in this list use phone Chrome. | **passed**. Readiness reported no unsafe paths for the fixture's ordinary actions. The guard refused a note posted as SMS without changing business data. All eight replay cells passed. |
| `crm-offline-2y2qhrnq`: `smoke.json` | S3 shared-device isolation and attribution. | **passed**, 7 of 7. |
| `crm-offline-2y2qhrnq`: `smoke.json` | First F1–F4 selection: two cold launches, two control checks, saved history and two queue-state checks. | **failed**. The fixture stopped all seven cases with `TypeError`. |
| `crm-offline-o48izfy9`: `smoke.json` | F1 desktop and installed Chrome, with five fallbacks each; F2 phone and desktop controls; F3 saved history; F4 healthy desktop and pending-and-sending. | **passed**, 7 of 7. |

These checks do not replace the [December 31 record](#december-31-2026-final-run).

### Checkpoints and primary gate

| Check | Verdict | Evidence |
| --- | --- | --- |
| A · Guard and schema contract | **passed** | [December 31 checkpoints](#december-31-checkpoints). |
| B · Keyed write end to end | **passed** | [December 31 checkpoints](#december-31-checkpoints). |
| C · Install, service worker and cold bootstrap | **passed** | [December 31 checkpoints](#december-31-checkpoints). |
| D · Dashboard and signals | **passed** | [December 31 checkpoints](#december-31-checkpoints). |
| Primary reconnection matrix | **failed** | [December 31 matrix and invariant counts](#december-31-primary-matrix). |

#### Selected replay executions

In an earlier run on `ea5d47cf4a9`, the `scenarios.py` selection used real proxy cuts and separate PostgreSQL observation of committed effects. It passed 52 executions. Entries use a phone viewport unless noted. `×2` or `×3` counts separate I5 trials, not extra variants.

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

The earlier matrix does not give separate invariant counts. Use the [December 31 table](#december-31-primary-matrix) for current verdicts.

#### Focused native results: pending preview and P3 exclusions

These earlier reruns cover pending-preview eligibility and the P3 exclusions. They do not replace the Checkpoint B or F5 results, change any release verdict, or verify installation on physical devices (F6).

| Native selection | Fixture | Result |
| --- | --- | --- |
| Explicit preview preflight (`TestCrmOfflineMobile.test_pending_preview_space_and_touch`) | CRM and Accounting with an active `base_automation` rule | **failed** as expected (1 of 1, exit 1). Readiness blocked offline quick create, so Chrome did not start and the tour did not run. |
| Focused P3 selection (`TestCrmOfflineMobile`) | Same fixture, using the shared P3 exclusions | **passed**: the helper's Back tour and the dedicated stage-move and quick-create refusal test (2 of 2). The two viewport tours and the preview test were not selected. |
| Eligible native UI (`TestCrmOfflineMobile` and `TestCrmOfflineDesktop`) | CRM installed with `-i crm --skip-auto-install`; Chrome 152.0.7977.82 | **passed** (6 of 6). The 14-step tour at 412×915 opened the read-only preview with trusted Space and touch input. After reconnecting, the test verified an empty journal and exactly one matching lead in the expected stage. |

### Secondary evidence and further checks

| Check | Verdict | Evidence |
| --- | --- | --- |
| S1 · Concurrent edit from a second session | **passed** | [December 31 secondary checks](#december-31-secondary-checks). |
| S2 · Interrupt send and upgrade | **passed** | [December 31 secondary checks](#december-31-secondary-checks). |
| S3 · Shared-device isolation and attribution | **passed** | [December 31 secondary checks](#december-31-secondary-checks). |
| S4 · Large-pipeline responsiveness | **failed** | [December 31 secondary checks](#december-31-secondary-checks). |
| F1 · Cold launch and saved pipeline | **passed** | [December 31 further checks](#december-31-further-checks). |
| F2 · Missing data and pre-effect refusals | **passed** | [December 31 further checks](#december-31-further-checks). |
| F3 · Full saved lead context | **passed** | [December 31 further checks](#december-31-further-checks). |
| F4 · Freshness and queue state | **passed** | [December 31 further checks](#december-31-further-checks). |
| F5 · Touch layout | **passed** | [December 31 further checks](#december-31-further-checks). |
| F6 · Install and relaunch on physical devices | **unverified** | [December 31 further checks](#december-31-further-checks). |
| F7 · Logout and session end | **passed** | [December 31 further checks](#december-31-further-checks). |
| F8 · Guard compatibility and fail-closed dispatch | **passed** | [December 31 further checks](#december-31-further-checks). |
| F9 · Legacy queue exclusion | **failed** | [December 31 further checks](#december-31-further-checks). |
| F10 · Dark mode, right-to-left and translations | **failed** | [December 31 further checks](#december-31-further-checks). |
| F11 · Observability | **failed** | [December 31 further checks](#december-31-further-checks). |

#### Closing QA run of F1–F11

This earlier F1–F11 run tested commit `0e764d051dc69144ea687f2d5f4b1ceb7a33ddae` against the exact pin `a240a91eb01223f59190f4853f748d675f68eaf2`. QA used seed 148, committed PostgreSQL 16.16 fixtures and real TCP cuts. Browser runs used Chrome for Testing 152.0.7977.82 and installed-app Chrome 159.0.8154.58. F11 used Prometheus 3.5.5 and Grafana 12.4.17. The environment also recorded pg_dump 16.16, Python 3.14.4, websocket-client 1.9.2, Pylint 4.0.5 and ESLint 8.57.1.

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

Two focused runs on December 28, 2026 used the `crm_only` fixture and seed 148, before the chatter, menu, recovery and guard changes merged. Both used real Odoo, Chrome and PostgreSQL with a TCP proxy that cut the connection. Neither was a release-gate run.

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

**December 27 QA: S2 passed.** On `0e764d051dc`, send restart, client migration and the interrupted server update passed in one run. After the link returned, the first 25 keys retired in 4.60 s and all 50 in 5.85 s. In the update case, all 20 changes settled 4.37 s after reconnection.

QA stopped the gate after the secondary checks. The [December 31 result](#december-31-secondary-checks) supplies the current verdict.

S4 used 10,000 leads, a 375×667 touch viewport, 4× CPU slowdown and 200 queued edits per profile. Each cold launch started under a real cut. The profiles were a 10 s cut, 36 s of flapping at 2–10 s intervals, and a weak link with a 400 ms round trip, 1% loss and 256 kbit/s. Only the weak-only run identifies its tested revision; its artifacts are listed below. Peak resident memory had no pass target.

| Profile | First card (<2 s) | Lead (<1 s) | Label (<200 ms) | Longest confirmed CRM task (≤200 ms) | Drain time / limit | Peak RSS |
| --- | ---: | ---: | ---: | --- | --- | ---: |
| Cut | 5.36 s | 1.84 s | 200 ms (rounded down) | 338 ms, failed | 17.9 s / 38 s | 1.69 GiB |
| Flapping | 5.28 s | 1.95 s | 239 ms | At least 197 ms, unverified | 42.6 s / 51.8 s | 1.84 GiB |
| Weak (earlier weak-only run) | 5.631 s | 3.519 s | 922 ms | At least 207 ms, failed | 117.848 s / 32 s, failed | 1.743 GiB (1,872,064,512 bytes) |

**Earlier weak-only run: failed.** By the 32 s deadline, 48 of 200 edits had committed. All 200 eventually applied once, produced 200 tracking values and left the browser journal empty. Chrome could not attribute every long task, but the confirmed 207 ms task already exceeded the ceiling. At 400 ms per round trip, 200 serial sends need at least 80 s before browser or server work. The [decision log](offline_decision_log.md) explains why the 32 s target still stands.

Only the weak profile ran on checkout `92f7bff245e` with a benchmark-evidence-only diff. The [scenario](../tests/offline_gate/scenarios.py) recorded the 80 s floor without changing the target or sender. The cut and flapping figures in that table came from separate runs. The weak-only run used Chrome 152.0.7977.82 and a committed PostgreSQL database restored from the large `gate` fixture (seed 148, 29 installed modules). The real proxy used seed 148 for loss. The batch had 180 s for setup and up to 240 s of observation after the deadline.

The private `focused-gate.py` driver called the S4 provider and metric checks with `weak` and the run directory. The invocation below uses variables for local paths. The driver set `--port-base 20290`.

```sh
PYTHONPATH="$PWD/addons/crm/tests/offline_gate" \
    "$odoo_python" "$driver" weak "$scratch/focused-weak-closing"
```

The private run retained `focused-results.json` and `weak/0001-S4-weak/performance.json`. In that case directory, `commands.json` records the exact server invocation and `target.json` lists the modules. The server used `--skip-auto-install --workers 0 --max-cron-threads 0`.

**Follow-up timings: failed.** With the same viewport, lead count and CPU slowdown, the first card took 3.1 to 3.2 s in fresh tabs under a real cut without restarting Chrome, versus 5.2 to 5.4 s cold (target: under 2 s). The saved lead took 1.8 to 3.3 s, including live replies when connected (target: under 1 s); the weak-link waiting label took 649 ms after Save (target: under 200 ms).

After the first-load handoff stopped the repeated page reads, two runs of the unchanged S4 cut profile took 5.30 s and 5.28 s to show the first card. Chrome recorded `DOMContentLoaded` at 2.89 s and 2.88 s from navigation. The first run opened the saved lead in 2.95 s; the second could not reach the fixture control for that measurement. The waiting label took 341 ms and 304 ms. The first run measured an attributed offline task of at least 312 ms; attribution remained incomplete in both runs. All 200 queued edits drained in 11.02 s and 15.93 s against a 38 s window. Both cuts restored the saved pipeline, but neither met the first-card target. The other S4 profiles were not rerun for this fix.

#### Earlier S4 long-task evidence (focused runs)

| Profile | Longest task with confirmed CRM offline work (≤200 ms) | Confirmed / measured tasks | Unattributed tasks over 200 ms | Task verdict | Run artifact |
| --- | ---: | ---: | --- | --- | --- |
| Weak | At least 193 ms | 3 / 28 | 2 pipeline, 2 lead | **unverified** | `checks/s4-close/result.json` |
| Cut | At least 366 ms | 66 / 113 | 2 pipeline, 2 lead, 1 intake | **failed** | `checks/s4-cut-wave/result.json` |
| Flapping | At least 202 ms | 15 / 61 | 2 pipeline, 2 lead | **failed** | `checks/s4-flapping-final/result.json` |

Attribution was incomplete in all three runs. The confirmed 366 ms and 202 ms tasks exceed the ceiling in the cut and flapping profiles, respectively. An earlier flapping run stopped at 6 of 200 pending edits. After isolating the untimed setup, the same profile drained all 200 in 46.05 s against a 51.78125 s window. The cut run drained all 200 in 30.12 s against 38 s. Weak-link replay committed 56 by its 32 s deadline and all 200 after 112.88 s. The waiting labels took 1,026.8 ms, 631.9 ms and 438.4 ms on weak, cut and flapping links, respectively. All three missed the 200 ms target.

In the weak-link run, three of the four unattributed tasks over the ceiling had a non-CRM script entry point; the fourth had an unresolved entry. Chrome's frame timing reports entry points, not nested calls. The saved runs contain no task stacks that could show whether those entries called CRM offline code.

The runs used the S4 provider on `0e764d051dc` with local harness changes. They used Chrome 152.0.7977.82, a 375×667 touch viewport at 4× CPU slowdown and fresh copies of the 10,000-lead fixture (seed 148, 29 modules). The profile settings and 200-edit target were unchanged. Alongside `performance.json`, each case directory lists the database and modules in `target.json`, the server command in `commands.json` and Chrome options in `browser.json`.

Earlier incomplete weak-link samples had confirmed lower bounds of 192, 194, 195 and 196 ms. Neither those samples nor the focused 193 ms result establishes a pass. See the [December 31 benchmark](#december-31-secondary-checks) for the final result.

### F10: Arabic and theme evidence

[Closing QA](#closing-qa-run-of-f1f11) failed F10: degraded Arabic desktop in dark mode did not reach the pending card, form or note, and the bright background did not verify native dark contrast. All four dark comparisons differed only in Discuss, with the same pixel counts as the earlier run below.

A later focused run (`checks/f10-close/result.json`) reopened both Arabic desktop modes at 1920×1080 from a private archive and cut the link through the fixture proxy. The note, form edit and new card each entered the journal. All seven previously blocked surfaces rendered, including the preview, Review, history helper and boot fallback. Both modes passed 29 checks, but dark selection still painted the pipeline bright. The focused run did not repeat healthy desktop parity or establish native dark coverage.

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

The [December 31 gate F11 check](#december-31-further-checks) failed at the Grafana query. Four local runs passed after the query fix. The [pull request's F11 local proof](offline_pull_request.md#f11-local-proof) also keeps the earlier detailed witness and artifacts.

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

#### Boot and board speed: closing diagnostics

**Cold saved Pipeline: 3,179.7 ms to the first visible card.** The run included the saved view reread at mount and still missed the target of under 2,000 ms. This was one cut sample, not a full S4 rerun.

Stock Chrome 159.0.8154.58 used a 375×667 touch viewport, device pixel ratio 1 and 4× CPU slowdown, without network shaping. The QA South fixture had 10,000 opportunities. HEAD and GET probes hit connection resets during the proxy cut. After restoration, the HTTP probe returned 200. The browser saved the board online, then reloaded normally under service-worker control in the same profile during the cut.

Timing began at navigation start. An animation-frame probe installed at document start hit-tested the first card in the viewport. The board showed its saved age, the QA South team and the My Opportunities and QA Priority search facets. The mounted model restored all 320 saved cards: 160 in QA Stage 1 and 80 in each of the other two QA stages. No uncaught error occurred. Screenshot: `mounted_view_freshness_cold_pipeline.png`.

**Healthy desktop: three paired CRM-only samples.** The warm servers ran the branch and an archive of the exact pin `a240a91eb01223f59190f4853f748d675f68eaf2`. Both used stock Chrome 159.0.8154.58 at 1920×1080. The pin is not an ancestor of the assigned branch. These medians describe the diagnostic only; they do not establish a P1 verdict.

| Timing (ms) | Branch median | Pin median |
| --- | ---: | ---: |
| Login POST | 313.4 | 327.2 |
| Login click to visibly styled card | 1,065.9 | 1,020.5 |
| Reload to visible card | 404.7 | 391.9 |

The progress filter applied and cleared. A write made a card eligible for the Rotting filter, which also applied and cleared. Single- and multi-card drags and their reversals restored the original board. A separate cut check opened a saved lead and returned to the saved board with Back.

After Load more, the DOM went from 80 to 160 cards in 457.7 ms. The one ordinary request took 33.9 ms. The healthy desktop run sent no guarded, readiness or priming requests.

**Interleaved desktop diagnostics.** The CRM configuration ran 12 interleaved rounds. The table gives median differences and 95% intervals in milliseconds. The assigned base against the exact pin shows inherited differences. The branch against the assigned base shows differences since that base. Neither comparison replaces P1.

| Comparison | Measure | Difference (ms) |
| --- | --- | ---: |
| Assigned base minus pin | First Pipeline card | −74 [−85, 33] |
| Assigned base minus pin | Sign-in | +44 [17, 161] |
| Assigned base minus pin | Lead opening | −34 [−118, 32] |
| Branch minus assigned base | First Pipeline card | +99 [8, 225] |
| Branch minus assigned base | Lead opening | +41 [17, 74] |
| Branch minus assigned base | Load more: elapsed / long tasks | +12 [−24, 50] / +24 [4, 38] |
| Branch minus assigned base | Clear progress filter: elapsed / long tasks | +36 [17, 67] / +37 [24, 54] |
| Branch minus assigned base | Navigation bar | +104 [36, 208] |
| Identical code in both arms | First Pipeline card | +92 [33, 174] |
| Identical code in both arms | Clear progress filter | +25 [8, 49] |

First Pipeline startup loaded 906,083 more JavaScript bytes than the assigned base. In a separate probe, switching off 643 KB of CRM code made the first start 117 ms faster (95% interval: 33 to 251 ms). The identical-code runs show how much a small diagnostic can vary. P1 decides whether desktop parity holds.

**Selected native Hoot results.** On a private database, the desktop selection `/crm:WebSuite.test_unit_desktop[@crm/crm_offline_search]` passed 170 tests and 2,087 assertions after the saved-view freshness fix. The table gives the other selected counts, not P3 totals.

| Hoot filter | Tests passed |
| --- | ---: |
| `@crm/crm_kanban_progress_bar_mrr_sum_field` | 4 |
| `@crm/crm_offline_inpage_parity` | 13 |
| `@crm/crm_rainbowman` | 14 |
| `@crm/forecast_kanban` | 5 |
| `@web/core/offline/offline_scope` | 127 |
| `@web/core/network/rpc_cache_provenance` | 67 |

#### Closing S3 and S4 checkpoint reruns

S3 passed; S4 failed on all three links. These focused reruns do not replace the [December 31 checks](#december-31-secondary-checks) or count as release acceptance. They used `a8e642f2d93daed640c9156aa3df84e5b9957fc9` plus the pending checkpoint diff. The comparison pin remains `a240a91eb01223f59190f4853f748d675f68eaf2`; these reruns had no reference arm. The pin is not an ancestor, and the required V7 and mixed I9 cases remain blocked by the missing gesture.

Chrome for Testing 152.0.7977.82 used a 375×667 touch viewport through a real TCP proxy. Odoo ran as a normal server with `--workers 0 --max-cron-threads 0`. An independent PostgreSQL connection read committed state.

**S3: 7/7 passed.** The warm-up waited for worker control and read capture for the expected database, user and boot epoch before opening a lead. A and B used one profile and database; C reused that profile on a second database at the same origin. User-menu logout, identity-dialog logout, session expiry, revocation by rule, group and partner access, and a late reply all passed. The focused fixture had 21 installed modules (seed 148).

**S4: all profiles missed the first-card, saved-lead, waiting-label and long-task targets.** Each run used a fresh 10,000-lead fixture (29 modules, seed 148), 4× CPU slowdown and 200 edits. Cold launch always began with a real cut. The profiles used a 10 s cut, flapping at 2–10 s intervals for the 36 s drain schedule, or a weak link with a 400 ms round trip, 1% loss and 256 kbit/s per direction. The flap schedule and weak-link loss used seed 148. The proxy logged no forwarded requests during cold launch, four restores during flapping drain and ten lost virtual segments during weak drain.

| Profile | First card (<2 s) | Saved lead (<1 s) | Waiting label (<200 ms) | Task with CRM offline code (≤200 ms) | Drain / window | Applied by deadline | Peak RSS |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| Weak | 5.245 s | 1.580 s | 1,069.0 ms | ≥1,079.065 ms | 111.713 s / 32 s, failed | 57/200 | 2.410 GiB |
| Cut | 5.535 s | 1.969 s | 408.5 ms | ≥1,202.197 ms | 36.821 s / 38 s, passed | 200/200 | 2.202 GiB |
| Flapping | 5.416 s | 1.922 s | 542.1 ms | ≥1,098.293 ms | 50.355 s / 51.78125 s, passed | 200/200 | 2.443 GiB |

Each profile eventually applied all 200 edits and emptied the journal. Only weak missed its drain window. Peak resident memory (RSS) includes Chrome and its subprocesses and has no target.

First-card time adds Chrome launch and navigation to the first card. It excludes trace setup and cleanup (`verified-stopwatch.log`: six checks passed). Weak and flapping recorded complete renderer task durations in all measured phases. Only cut lacked a complete renderer trace for opening the lead; its lead timing still failed. Script attribution remained incomplete in all three profiles, but each trace confirmed a task over 200 ms in which CRM offline code ran. The table gives lower bounds on the longest task with CRM offline code, not time spent in CRM code.

To repeat, set `$odoo_python` to the Odoo Python executable, `$driver` to the private `focused.py` runner and `$evidence_dir` to a private output directory. From the checkout with the tested diff:

```sh
export PYTHONPATH="$PWD/addons/crm/tests/offline_gate"
"$odoo_python" "$driver" S3 "$evidence_dir/closing-S3"
"$odoo_python" "$driver" weak,cut,flapping "$evidence_dir/final-s4"
```

The private output holds `closing-S3/S3.json`, `final-s4/S4-{weak,cut,flapping}.json` and a `run.json` for each invocation. S3 target records are under `closing-S3/s3/`. S4 case records are in `s4/0001-S4-weak/`, `s4/0002-S4-cut/` and `s4/0003-S4-flapping/` under `final-s4/`. Each S4 case has `performance.json` for measured phases and traffic, `target.json` for database and modules, `commands.json` for the Odoo invocation and `browser.json` for Chrome options.

## Limits that need agreement

- **Agreement 1 · Desktop write in flight.** A healthy desktop write that loses its reply is not queued. The result is uncertain; the rep should check the lead online.
- **Agreement 2 · List writes.** Bulk edits, archive, delete and Lost from a list stay online and unprotected. Offline, change one saved lead from its form.
- **Agreement 3 · Baseline queue.** The upgrade does not recover legacy queued CRM work. A tab still running the baseline can send its own old requests.
- **Agreement 4 · Silent stalls and ping backoff.** No new timer bounds either. An unanswered send waits for the browser or another existing signal; after a long outage the next ping can be far away.
- **Agreement 5 · No desktop priming.** If a rep has never loaded a prerequisite list on desktop, that action may be unavailable at the first cut. A never-verified guard can also block intake on that outage.
- **Agreement 6 · Revocation is not immediate offline.** A disconnected tab cannot learn about a server revocation. Revalidation withholds data on reconnect. If a lead stays visible and a related partner's access changes without a new signature, that saved detail needs its own refresh.
- **Agreement 7 · Unwrapped desktop key window.** The plan allowed an extractable key until wrapping became possible. Current intake instead refuses new work until it can wrap the key. Any previous extractable recovery copy remains protected only by the profile, owner fence and server identity check until rewrapped.
- **Agreement 8 · Healthy desktop costs.** The plan lists bundle bytes and marker reads, a one-time menu wait, idle writes, the worker update and background precache. The [connected menu path](#scoped-menu-reply-evidence) keeps the stock eager GET and saves a changed reply after showing it. A fresh healthy desktop binds its owner before publishing menus. The read key and CRM initialization normally wait until after the first view. The [P1 comparison](#december-31-p1) counted 34 unexpected storage events in CRM and 37 in dependents. The first menu fetch and decode after upgrade took 46.3 ms in CRM and 90.7 ms in dependents. Ordinary `offline` and `rpc` opens also make one Web Lock request when the browser supports it; tabs with older assets do not take it.

- **Agreement 9 · Weak-link drain.** The [benchmark](#december-31-secondary-checks) took 116.74 s; 43 of 200 edits applied by the unchanged 32 s deadline. At a 400 ms round trip, 200 ordered serial sends need at least 80 s before browser or server work. Accept the limit or change the target or the ordering rule.

- **Agreement 10 · Desktop speed.** The [interleaved diagnostics](#boot-and-board-speed-closing-diagnostics) separate inherited timing, branch timing and measurement noise. No slowdown is allowed: [P1 failed](#december-31-p1). The delivered code keeps the owner and menu checks on address-based lead openings.

### Device and remaining release limits

- Site-data clearing removes local work, even when the browser granted persistence. Without persistence, the browser can evict storage under pressure. Old read snapshots can also be removed to free space without dropping the journal.
- Insecure contexts and browsers without strict IndexedDB durability cannot accept protected work. Chrome 83, iOS/Safari 15 and Firefox 126 are durability baselines, not guarantees of the whole feature. Both worker scopes need one completed online warm. The scoped install warms `/scoped_app/crm` without storing unbound HTML. When the browser omits a distinct resulting client ID, the worker can bind the offline document using a grant. No physical iPhone was available for the check.
- Anyone with access to the active browser profile can reach that owner's saved copy. On iPhone the Home Screen app uses different storage from Safari. A browser-reported strict commit and process-kill tests do not prove survival of hardware failure or arbitrary power loss.
- A tag picked offline uses the default color on the open form until the rep reopens it. The color does not affect the saved change.
- [Physical installation](#f6--install-and-launch-on-devices-protocol) still needs Android Chrome and iPhone Safari over HTTPS. [F10 contrast](#december-31-further-checks) still needs a native dark build. [F11](#f11--observability-local-proof) proves local signals, not production deployment.
- The [assigned-base file comparison](offline_pull_request.md#current-feature-scope-and-index-history) still exceeds the plan. It is not the staged audit, which needs the exact delivery index and its matching reviewer record. Rerun any acceptance check affected by later code changes. Keep raw evidence outside the checkout.

## Cold-stage benchmark follow-up

The first-card, lead and long-task targets remain unmet. The [December 31 run](#december-31-secondary-checks) met the waiting-label target on cut only. Most of the extra time in the earlier cold-start diagnostic came from DevTools, not Odoo startup. Copying DevTools response bodies added about 1.9 s. Stack capture added about 0.35 s by making V8 parse the bundle again. In a later comparison, the renderer trace added a median 583 ms to the first card. The gate now uses an untraced pass for timing and a separate traced pass for long tasks. It does not subtract estimated overhead or change the targets.

On the same 375×667 touch profile with 4× CPU slowdown and 10,000 leads, the exact pin ran online on a healthy link. These figures give context only; they waive none of the S4 targets.

| Exact pin measure | Median (ms) | Range across five runs (ms) |
| --- | ---: | ---: |
| First Pipeline card with a warm HTTP cache | 5,096 | 5,008–5,238 |
| Tap a lead to its first message | 1,359 | 1,267–1,583 |
| Save to the painted saved state | 217 | 216–248 |

A connected branch sample reached the first card in 2,624 ms. Saving online is not the same as showing a waiting label offline.

**Earlier cold-only check: failed.** The saved Pipeline opened, but all three samples missed the first-card target of under 2,000 ms. The run tested parent `a8e642f2d93` plus the four working-tree source blobs in the [PR hunk trace](offline_pull_request.md#cold-stage-benchmark-follow-up).

| S4 preset | First saved card (ms) | `DOMContentLoaded` from navigation (ms) | Private result |
| --- | ---: | ---: | --- |
| Cut | 5,281 | 2,886 | `s4-consolidation/cut.json` |
| Flapping | 5,295 | 2,859 | `s4-consolidation/flapping.json` |
| Weak | 5,103 | 2,752 | `s4-consolidation/weak.json` |

Each sample used a fresh restore of the large `gate` fixture: seed 148, 10,000 leads and 29 installed modules. Headless Chrome for Testing 152.0.7977.82 used a 375×667 touch viewport at 4× CPU slowdown. The driver saved lead history and the Kanban online before closing Chrome.

`check_s4_cold.py` called the original [`_s4_cold_pipeline`](../tests/offline_gate/scenarios.py). The helper cut the real TCP proxy and started the first-card timer before relaunching Chrome. It then navigated to `/odoo/crm` in the same profile and waited for a saved card. `DOMContentLoaded` is a separate timing from navigation. The proxy stayed cut for the cold stage in all three presets; the run did not exercise weak or flapping traffic, the other S4 stages, or the release gate.

Equivalent driver invocation from the source root, with local paths replaced by variables:

```sh
PYTHONPATH="$PWD/addons/crm/tests/offline_gate:$PWD" \
    "$odoo_python" "$scratch/check_s4_cold.py" "$scratch/s4-consolidation" weak flapping cut
```

The raw evidence stays outside the checkout. `s4-consolidation.log` records the three cold timings. Under `s4-consolidation/fixture/`, see `0003-S4-cold-cut`, `0002-S4-cold-flapping` and `0001-S4-cold-weak`. Each case has `browser.json` for both launches, `target.json` for the restored database and module list, and `commands.json` for the server invocation. Odoo ran with `--skip-auto-install --workers 0 --max-cron-threads 0 --db_maxconn=16`.
