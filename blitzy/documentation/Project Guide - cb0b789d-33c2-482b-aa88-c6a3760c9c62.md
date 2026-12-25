# 1. Executive Summary

## 1.1 Project Overview

The current-state catalog and filterable register document how Odoo 20.0 CRM behaves across eleven business capabilities, from lead intake through quotation handoff. Business owners can review what to keep, change, or retire before the Salesforce Lightning migration; architects and QA can trace each rule to the pinned implementation and use the proposed scenarios to plan validation. The documents distinguish shipped behavior from the customer's actual configuration. They change no application behavior or migration decisions.

## 1.2 Completion Status

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'pie1': '#5B39F3', 'pie2': '#FFFFFF', 'pieStrokeColor': '#B23AF2', 'pieOuterStrokeColor': '#B23AF2'}}}%%
pie title Project Completion — 96.95% Complete
    "Completed Work (254h)" : 254
    "Remaining Work (8h)" : 8
```

| Metric | Value |
|---|---:|
| Total Hours | 262 |
| Completed Hours (Baseline: Human with agentic-assist) | 254 |
| Remaining Hours | 8 |

**254 hours completed out of 262 total hours = 96.95% complete.** `254 ÷ (254 + 8) × 100`, rounded to two decimal places, includes the scoped documentation and publication sign-off only.

## 1.3 Key Accomplishments

- [x] Put the executive summary and eleven capability briefs first, with full records and open decisions in the final Evidence appendix.
- [x] Relocated the unchanged register beside the catalog and verified every rule’s cross-file projection.
- [x] Verified owner-to-rule and coverage-to-evidence journeys in the browser, including narrow-screen reading.
- [x] Preserved the pinned inventory and five representative traces, distinguishing source-only behavior from existing test assertions.

## 1.4 Critical Unresolved Issues

**0 of 27 refinement requirements are open.** The catalog flags **10 of 730 underlying rule records** for owner review, plus **one publication gate**. The flags do not prevent sharing the catalog for business review; sign off their treatment before formal publication (§5.2). The ordinary migration decisions are intentionally pending.

| Issue | Impact | Owner | ETA |
|---|---|---|---:|
| T1 · 3 applicability labels | Default-only filters can include paths that ship off. | Sales Operations Manager | 2h |
| T2 · 7 wording cases | Unexplained or inconsistent technical terms can obscure the business conditions. | Sales Operations Manager; Security and Access Owner | 2h |
| T3 · Target publication | The intended viewer and spreadsheet import are not yet accepted. | Release Owner and QA | 4h after T1/T2 disposition |

## 1.5 Access Issues

No access issues identified. The checkout, both revisions and both artifacts were readable. Customer deployment evidence is a separate migration input, not an access prerequisite for this documentation.

## 1.6 Recommended Next Steps

1. [High] Review the three off-by-default paths before relying on default-only filters.
2. [Medium] Agree how to handle the seven terminology cases without altering the preserved source of record.
3. [Medium] Verify the intended viewer and spreadsheet import or approve a raw-file fallback; sign off the handoff.

# 2. Project Hours Breakdown

## 2.1 Completed Work Detail

| Component | Hours | Description |
|---|---:|---|
| R01 — Deliverable scope | 5 | Publish the documentation pair and relocate the register without touching unrelated files. |
| R02 — Pinned discovery | 26 | Screen core, manifest dependencies, outside references and runtime mechanisms; check loading and precedence. |
| R03 — CRM workflows | 95 | Trace the eleven capabilities, including extension gates and quotation handoff, and write the linked business summaries. |
| R04 — Coverage inventory | 18 | Map workflows, add-ons, install gates, exclusions and evidence gaps; make all six groups readable. |
| R05 — Owner review structure | 21 | Organize the owner questions and deployment requests; surface the applicability exceptions for review. |
| R06 — Rule records | 20 | Consolidate equivalent rules, separate material variants and preserve the fixed fields and stable IDs. |
| R07 — Evidence appendix | 25 | Tie enforcement, context, source conflicts and test corroboration to pinned locators; retain both anchors per rule. |
| R08 — Decisions and scenarios | 12 | Assign decision roles and questions and write the proposed characterizations without inventing approvals. |
| R09 — Register and projection | 9 | Deliver the ordered schema and verify text, full projection and byte-preserving relocation. |
| R10 — Static acceptance | 17 | Verify structure, links, change scope and data integrity; exercise the documentation reader flows and document the checks and limits. |
| R11 — Representative source cases | 6 | Trace outcomes and exceptions and distinguish source statements from existing assertions. |
| R12 — Execution exclusions | 0 | Scope constraint; no separate engineering effort. |
| **Total** | **254** | |

## 2.2 Remaining Work Detail

| Category | Hours | Priority |
|---|---:|---|
| **T1 · R05 — Applicability disposition.** Sales Operations Manager: check the three documented off-by-default options and record whether to accept the flagged labels for this publication or authorize a separate paired correction. Done when reviewers have a clear exception for their default-only filters. | 2 | High |
| **T2 · R06 — Wording disposition.** CRM Documentation Maintainer: agree plain-language terms with Sales Operations and Security and Access; record an acceptance note or an authorized follow-up covering each of the seven IDs. Keep the current records and register untouched. | 2 | Medium |
| **T3 · P1 (path to publication) — Intended viewer and import.** Release Owner and QA: allow 2h for target rendering, navigation and download; 1h for all-column text import and cell comparison by `rule_id`; 1h for reviewer access and handoff or approval of a raw-file fallback. Close after T1 and T2 disposition. | 4 | Medium |
| **Total** | **8** | |

## 2.3 Estimation Basis

Estimates represent equivalent engineering effort, not elapsed time. The original catalog and static validation account for 230 delivered hours; summary drafting, documentation layout, relocation and verification add 24. R05 has 21 of 23 estimated hours delivered, and R06 has 20 of 22; P1 on the intended channels has not started. Confidence is high on delivered artifact scope and medium on the remaining work: allow 3–6h for owner disposition and 2–6h for publication, with the point estimates above used for planning. Later changes to rule data, customer evidence collection, Odoo operations and Salesforce implementation are excluded.

# 3. Test Results

The full documentation gate passed on `db1899a2e92`. Coverage below describes the artifacts checked; application code coverage was not collected.

| Area / Category | Framework | Tests | Passed | Failed | Coverage | What This Proves |
|---|---|---:|---:|---:|---|---|
| Register format and relocation | Python `unittest` + Git | 1 | 1 | 0 | 1,232,430 bytes; 730 × 17 | The relocated register is byte-identical to the original, parses strictly and round-trips without loss. |
| Rule records and cross-file parity | Python `unittest` | 1 | 1 | 0 | 730 IDs, 12,410 fields, 677 proposals, 37 conflict notes | Records match the original, and their projected fields match the register in order. |
| Evidence preservation | Python `unittest` | 1 | 1 | 0 | 730 evidence tables, 2,950 locators | Evidence cells and role labels are intact and each record links to its own evidence. |
| Coverage inventory | Python `unittest` | 1 | 1 | 0 | 87 rows in six groups, 11 retired IDs | Coverage spans the same rule set, retains reasons and does not reuse retired IDs. |
| Owner review and traces | Python `unittest` | 1 | 1 | 0 | 729 questions, 27 requests, six terms, five traces | The original questions, ownership, evidence requests and trace text are preserved. |
| Outline, limits and navigation | Python `unittest` | 1 | 1 | 0 | 1,796 visible body words; 770 tables, max 50 data rows; 1,471 explicit anchors and 3,663 internal links | The business-review structure meets the presentation limits and links to the appendix, records and companion register. |
| Change scope | Python `unittest` + Git | 1 | 1 | 0 | Committed diff and tracked, staged and untracked snapshots | The Markdown modification and unchanged CSV rename are the only refinement changes. |
| **Full gate** | | **7** | **7** | **0** | | |

**Not Covered**

- No changed documentation capability was left wholly untested. The intended publication host and spreadsheet acceptance remain outside the gate; exercise both under T3.
- These checks establish preservation and parity, not current deployment behavior. The source locators and five traces retain their original pinned scope. No Odoo application test or proposed scenario was executed. Validate real installation, permissions and configured behavior only under separately authorized migration acceptance.

# 4. Runtime Validation & UI Verification

- ✅ **Catalog reading and navigation:** The local Chrome preview displayed all eleven capability groups. Contents links, rule and evidence bookmarks, keyboard activation, history and reload worked. The five representative scenarios led to visible cited test locators, not to test execution.
- ✅ **Owner decisions:** All five role-to-rule-to-evidence journeys and both links on the shared question for CRM-BR-287/288 worked. At 375, 768 and 1280 CSS px, no owner ID split, clipped or caused sideways page scroll.
- ✅ **Coverage and revision:** The six named coverage regions support localized keyboard scrolling at 375 px, exposing the rightmost column without moving the page. The revision remained selectable, long evidence locators readable and the preview recorded no document console errors or unexpected request failures.
- ✅ **Register access and lookup:** The appendix link requested the sibling CSV with HTTP 200; the old preview URL returned 404. Served bytes matched the original, and filtering and rule lookup worked, including CRM-BR-108. Calc preserved the identical bytes’ text values in an earlier import; the intended reader still needs acceptance.
- ⚠ **Publication:** The final pair was not exercised on the intended document host or in its chosen spreadsheet application. Local preview and CSV delivery do not establish hosted rendering, styling, reviewer access or text import there.
- ⚠ **Application runtime not exercised by design:** No Odoo startup, sign-in, database, lead or quotation journey, job, mail/SMS delivery, external provider or Salesforce interaction was run. There is no application endpoint or new UI to deploy.

# 5. Compliance & Quality Review

## 5.1 Compliance Matrix

The catalog cites Odoo 20.0 at `ee8c13eaa57177845e36b2aee2d8717d013310dd`. `M` below refers to `docs/current-state/business-rules-catalog.md`, and `C` to `docs/current-state/business-rules-catalog.csv`.

| Plan requirement | Benchmark and evidence | Verdict |
|---|---|---|
| R01 · §§0.5, 0.8; D1.4, D2.6 | Git shows only M and a content-identical rename of C from `2c6081939ce` to `db1899a2e92`; no code, tests, configuration or data changed. | ✅ Pass — Completed |
| R02 · §§0.2, 0.9.1; D1.2, D1.5 | First-run discovery screened core, 657 manifests, 28 dependents and 75 outside-reference add-ons, plus generic runtime mechanisms. Import, manifest-data and asset checks distinguish loadable paths from candidate references (M:157–171, 20278–20290). | ✅ Pass — Completed |
| R03 · §§0.1, 0.3.1; D1.1, D3.2–D3.3 | Eleven briefs link to matching groups. The narrative distinguishes intake gates, team and stage precedence, Lost refusal, ordinary versus bulk scoring, and quotation project proposal versus order linking (M:20–151). | ✅ Pass — Completed |
| R04 · §§0.3.1, 0.7.1; D3.6–D3.7 | Inventory tracks 120 named add-ons, all workflows and generic runtime mechanisms, with gaps and exclusions visible (M:1047–1248). | ✅ Pass — Completed |
| R05 · §§0.3.2, 0.4.1; D3.1, D3.4–D3.5 | Contents, sentence-case outline, owner tables and separate evidence suppliers make review navigable; three inherited applicability labels carry owner caveats (M:151–1045). | ⚠ Partial — Partially Completed |
| R06 · §§0.4.2, 0.9.2; D1.3, D3.9 | Stable IDs, full labels, UI/server variants and neutral summaries are retained; seven inherited reader-facing records carry wording caveats (M:193–194, 1250–20254). | ⚠ Partial — Partially Completed |
| R07 · §§0.4.2, 0.6.2, 0.7; D4.2–D4.3 | Same-ID record and evidence anchors; ordered locator roles distinguish enforcement, context, conflicts and test corroboration. First-run locator validation checked names and ranges in 401 pinned files (M:1250–20254, 20285). | ✅ Pass — Completed |
| R08 · §§0.3.2, 0.4.2; D1.3 | Owner roles, open questions and proposed scenarios are intact, no migration decision is approved, and 231 proposals cite existing test evidence (M:20271–20273, 20292). | ✅ Pass — Completed |
| R09 · §§0.4.2, 0.9.1; D2.1–D2.5, D3.10, D4.1 | Exact 17-column schema and full projection verified. Only the original CSV existed at baseline; no competing or missing input required action. Byte preservation governs this delivery (C:1–731). | ✅ Pass — Completed under the refinement directive |
| R10 · §§0.7.1–0.7.2, 0.9.1; D4.4–D4.6 | The appendix distinguishes current artifact checks from completed first-run source checks. Inherited concerns are surfaced without changing the source of record (M:186–194, 20255–20306). | ✅ Pass — Completed |
| R11 · §0.7.3; D1.5 | Won, Lost, assignment opt-out, merge and visibility traces preserve outcomes, exceptions and source-versus-test distinctions (M:20294–20300). | ✅ Pass — Completed |
| R12 · §§0.2, 0.8.2, 0.10; D1.4–D1.5 | No new dependencies, site, visual assets, Odoo execution, Salesforce implementation or external source research (Git diff; M:20302–20306). | ✅ Pass — Completed |

The workflow trace goes beyond the five representative cases. Creation distinguishes screen and import defaults from inbound mail, website, chat, event and enrichment gates. Scoring distinguishes manual override, history-based estimates and bulk refresh; conversion separates form eligibility from server-side assignment and customer linkage. The quotation rules stop at defaults, linked-record visibility, CRM revenue and immediate project effects. Mail, activity and meeting rules trace recipient selection, separate chatter controls and the visitor SMS composer without claiming provider behavior.

## 5.2 AAP & Rule Divergences and Gaps

No separate user rules applied. The sanctioned changes below supersede the original plan and are not defects. The inherited items concern catalog content, not parity between the files.

| What the AAP/Rule Required | What Was Delivered Instead | Why It Diverged | Impact | Remediation |
|---|---|---|---|---|
| **O1 · Register path** (§§0.1.3, 0.5, 0.8.1): use the legacy CSV path. | C is beside M; the old path is absent (`7245b40180b`). | **Sanctioned:** D2.2, line 14, required the move. | Consumers must use the sibling path. | None in scope. |
| **O2 · Register link** (§§0.4.1, 0.6.2): link to the original register from section 1. | M:155 links to the sibling CSV from the appendix. | **Sanctioned:** D2.1, D3.5 and D4.2, lines 13, 20, 28. | The catalog link resolves at its new location. | None. |
| **O3 · Document outline** (§§0.1.3, 0.4.1, 0.5.2): six numbered sections in order. | Executive summary, capability briefs, then a final Evidence appendix (M:20–151). | **Sanctioned:** D3.2–D3.5, line 20, specified the business-review outline. | Earlier numbered references are historical. | Use the current contents and IDs. |
| **O4 · Heading case** (§0.4.1): fixed Title Case catalog title. | `Legacy CRM business rules catalog` and sentence-case headings (M:1–151). | **Sanctioned:** D3.4, line 20; fixed names retain their casing. | Presentation only. | None. |
| **O5 · Coverage layout** (§§0.1.3, 0.3.1, 0.4.1): one table after decisions. | Six same-schema tables in the appendix (M:1047–1233). | **Sanctioned:** D3.6–D3.7, line 22, imposed the row cap. | No inventory loss; layout is easier to navigate. | None. |
| **O6 · Rule and owner material** (§§0.3.2, 0.4.1–0.4.2): full records in section 4, questions and requests in section 2. | Full records and evidence are co-located with paired anchors; questions and requests are in the appendix (M:173–1045, 1250–20254). | **Sanctioned:** D3.7–D3.9, line 22, imposed the body ceiling and allowed moving detail. | The short body links to the complete record; a redundant back-link is unnecessary. | None. |
| **O7 · Validation placement** (§§0.4.1, 0.5.2, 0.7.2): close with standalone section 6. | Results and limitations conclude the appendix (M:20255–20306). | **Sanctioned:** D3.5, line 20, required the appendix to be last. | Readers find checks with the evidence. | None. |
| **O8 · Regeneration** (§§0.4.2, 0.7.2): recreate both outputs from the same working set for content changes. | The register is moved, not regenerated; rule data remain intact (M:20271–20276). | **Sanctioned:** D2.2, D3.10, D4.6, lines 14, 24, 30, required byte preservation and disclosure rather than correction. | Parity does not establish the correctness of every inherited statement. | Do not regenerate this release. |
| **O9 · Source checks** (§§0.2.2, 0.7.2–0.7.3, 0.9.1): validate discovery, locators, outcomes and traces against the pin. | Pinned results and traces are retained as historical source validation; current checks compare the artifacts (M:20255–20306). | **Sanctioned:** D1.5, line 5, prohibits repeating analysis and reassessing rules. | No new claim about legacy source or installation. | None in this refinement. |
| **O10 · Change scope** (§§0.5, 0.7.2, 0.8.1): two new files. | One Markdown update and one exact rename in `2c6081939ce..db1899a2e92`; earlier reference material is untouched. | **Sanctioned:** D2.6, line 16, limited changes to the pair. | Earlier reference material can still name the original path. | Use M and C for current review; no unrelated changes. |
| **Historical R09 · Generation method** (§§0.4.2, 0.9.1): derive rule updates from one ID-keyed working set. | Earlier rule edits were paired directly in both projections (`d8a4989ce28`, `c3b1a551095`); present parity is complete (M:20275). | Matching output edits were used; no further reason for the original method difference is documented. | Agreement does not certify a common-source procedure. | No release task under O8. Use one keyed source on the next separately authorized content change. |
| **CRM-BR-084 · §0.3.2:** classify the path as optional when its gate ships off. | Customer matching requires **Link to matching customers**, but Applicability says Enforced by default (M:10262–10266). | Inherited class; D4.6 preserves the record while disclosing the discrepancy (M:192). | Default-only review can overstate customer matching. | T1 · Sales Operations Manager. |
| **CRM-BR-390 · §0.3.2:** classify the path as optional when its gate ships off. | Replacing a salesperson requires **Even if assigned**, but Applicability says Enforced by default (M:10435–10439). | Inherited class; preserved and disclosed under D4.6 (M:192). | Default-only review can overstate reassignment. | T1 · Sales Operations Manager. |
| **CRM-BR-723 · §0.3.2:** classify the path as optional when its gate ships off. | Invitation requires **Notify Recipients**, but Applicability says Enforced by default (M:20058–20062). | Inherited class; preserved and disclosed under D4.6 (M:192). | Default follower behavior can be mistaken for notification. | T1 · Sales Operations Manager. |
| **CRM-BR-003 · §0.9.2:** use business terms in owner questions. | The question exposes `ir.default` alongside the requested field defaults (M:1331). | Inherited wording; preserved and disclosed under D4.6 (M:193). | A reader may not recognize the setting being requested. | T2 · Sales Operations Manager. |
| **CRM-BR-301 · §0.9.2:** put technical setting names in technical fields. | Exceptions use the internal assignment bundle setting name (M:7382). | Inherited wording; preserved and disclosed under D4.6 (M:193). | The setting that controls assignment batch size is less clear. | T2 · Sales Operations Manager. |
| **CRM-BR-555 · §0.9.2:** describe user-facing exceptions and questions plainly. | The Rotting rule names the raw lookback parameter in Exceptions and in its question (M:15256, 15265). | Inherited wording; preserved and disclosed under D4.6 (M:194). | The name alone does not explain the window for search results. | T2 · Security and Access Owner; CRM System Administrator supplies the setting. |
| **CRM-BR-581 · §0.9.2:** keep internal model identifiers in technical fields. | The activity-plan rule condition uses `crm.lead` (M:15881). | Inherited wording; preserved and disclosed under D4.6 (M:194). | Readers have to infer the covered records. | T2 · Security and Access Owner. |
| **CRM-BR-583 · §0.9.2:** keep internal model identifiers in technical fields. | The activity-plan template condition uses `crm.lead` (M:15931). | Inherited wording; preserved and disclosed under D4.6 (M:194). | Readers have to infer the parent plan's scope. | T2 · Security and Access Owner. |
| **CRM-BR-594 · §0.9.2:** use business terms and consistent terminology. | The Outlook rule outcome uses `crm.lead`; the rule and exception call one list “whitelist” and “allowlist” (M:16200–16201). | Inherited wording; preserved and disclosed under D4.6 (M:194). | Reviewers may read one allowed-model list as two distinct controls. | T2 · Security and Access Owner. |
| **CRM-BR-597 · §0.9.2:** keep internal model identifiers in technical fields. | The activity-menu condition uses `crm.lead` (M:16273). | Inherited wording; preserved and disclosed under D4.6 (M:194). | The business boundary of the activity group is less obvious. | T2 · Security and Access Owner. |
| **P1 · Publication gap:** accept the final reading and import channels. | The files support local reading; the target host and spreadsheet have not been exercised (§4). | The original plan does not prescribe those channels; target acceptance is separate from the local gate. | The viewer may suppress styles or decline to render the file, and a spreadsheet may coerce cells. | T3 · Verify target behavior and sign off or approve a fallback. |

**Applicability decision (T1).** The class definition at M:159 separates a shipped default from a path that needs a gate enabled. For CRM-BR-084, CRM-BR-390 and CRM-BR-723, the Exceptions text states each option ships off. Both files reproduce the same applicability labels, so a parity check cannot detect the misleading default filter. Follow the linked owner notice before using the register to propose migration behavior. The Sales Operations Manager should record whether the visible caveat is sufficient for publication or authorize a separate paired update.

**Wording decision (T2).** Retaining the exact Rule, Exceptions and Question text preserves the source of record but also preserves the seven wording concerns at M:193–194. The owner of CRM-BR-555 is the Security and Access Owner; the administrator supplies the configured value but does not decide the rule. Ask the named owners to agree wording and disposition by ID. Keep technical identifiers in reference fields and preserve conditions, outcomes and access scope in any later, separately authorized publication of new rule data.

**Publication decision (T3).** The catalog is about 2.1 MB, and its responsive owner and coverage tables depend on document-local styles (M:196–204 and Coverage). A local preview does not demonstrate that a document host will render its full content or preserve its layout. Test the chosen host at narrow and desktop widths, navigate from an owner question through its rule to the evidence, download the sibling register and compare a text-preserving import by `rule_id`. If rendering fails, sign off a usable raw-file or trusted local-preview route before handoff.

# 6. Risk Assessment

| Risk | Category | Severity | Probability | Mitigation | Status |
|---|---|---|---|---|---|
| A default-only filter selects an opt-in path even though both artifacts agree. | Technical | High | Medium | Attach the owner disposition to the affected IDs before using that filter in migration decisions (T1). | Open for owner review |
| A future content edit changes one projection or alters meaning in both. | Technical | Medium | Medium | For a separately authorized edit, render from one ID-keyed set, preserve evidence links and verify changed meanings and complete parity. | Managed maintenance risk |
| A document host limits full-file rendering or sanitizes layout and anchor markup. | Operational | Medium | Medium | Verify target navigation and layout at review widths and approve a usable fallback if necessary (T3). | Open for sign-off |
| The intended spreadsheet coerces literal values or misreads encoding. | Integration | Medium | Low | Import all columns as text and compare by rule ID against the downloaded CSV (T3). | Open for sign-off |
| Shipped grants are mistaken for effective customer access, or customer exports are shared too widely. | Security | High | Medium | Have the Security and Access Owner verify actual groups, enabled companies and overrides before migration design. Keep customer exports and credentials out of both documents. | Managed scope limit |
| An optional add-on, configured job or provider outcome is assumed active because the source implements it. | Integration | High | Medium | Use the catalog's deployment evidence requests before converting the affected rules into migration requirements. | Managed scope limit |

# 7. Visual Project Status

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'pie1': '#5B39F3', 'pie2': '#FFFFFF', 'pieStrokeColor': '#B23AF2', 'pieOuterStrokeColor': '#B23AF2'}}}%%
pie title Project Hours Breakdown
    "Completed Work (254h)" : 254
    "Remaining Work (8h)" : 8
```

| Remaining priority | Hours |
|---|---:|
| High — Applicability disposition | 2 |
| Medium — Wording disposition and publication | 6 |

# 8. Summary & Recommendations

The documentation effort is **96.95% complete**, and the pair is ready for source-based business review. The catalog now opens with an executive summary and linked capability briefs; the detailed rules and original evidence remain searchable by ID, and the companion register is unchanged. No application rollout, data migration or service dependency is required.

For formal publication, record the disposition of the flagged applicability and wording cases, then verify the intended reading channels. Acceptance means a two-artifact diff, a passing documentation gate, working owner-to-evidence routes and a usable register download that preserves cell values as text. A raw-file fallback is acceptable if reviewers can open and navigate both files.

Treat the catalog as a baseline, not a statement of what runs in the customer instance. In particular, CRM-BR-108 identifies configured automation whose effects require evidence from the CRM System Administrator. Keep migration decisions pending until the named owners review the relevant deployment evidence and decide what the target should preserve.

# 9. Development Guide

**1. Check prerequisites and scope.** Run these commands in Bash from a checkout containing the first-run baseline and analyzed revision. The verified Linux setup used Python 3.14.4, Git 2.56.1 and GNU grep 3.12. Only the standard library is needed. There is no package installation, virtual environment, documentation build, application startup, database or port for this change.

```bash
cd "$(git rev-parse --show-toplevel)"
python3.14 --version
git --version
grep --version | head -1
export PIN=ee8c13eaa57177845e36b2aee2d8717d013310dd
export BASE=2c6081939cee08c3c3c5c087adc87cbe654422ab
git cat-file -t "$PIN"
git cat-file -t "$BASE"
git diff --name-status -M "$BASE"...HEAD
git diff --check "$BASE"...HEAD
```

Expect two `commit` results, an `R100` CSV rename, an `M` for the Markdown, and no output from the last command. If either commit is absent, use a complete clone or fetch the recorded revision through the authorized repository remote. The pin identifies the original evidence; do not reopen Odoo source or use the current application tree as a substitute during this refinement.

**2. Capture a baseline before editing.** Set `TMPDIR` to your assigned private writable scratch directory first. The example uses clone index `0`; use your assigned index for parallel validation. Keep snapshots and checkers private; do not add files to the checkout.

```bash
export DOC_WORK="$(mktemp -d "${TMPDIR:?Set TMPDIR to your private scratch directory}/crm-catalog.XXXXXX")/crm-catalog-0"
mkdir -p "$DOC_WORK/baseline"
START=$(git rev-parse HEAD)
printf '%s\n' "$START" > "$DOC_WORK/baseline/HEAD"
git diff "$START" > "$DOC_WORK/baseline/tracked.diff"
git diff --cached "$START" > "$DOC_WORK/baseline/staged.diff"
git ls-files --others --exclude-standard > "$DOC_WORK/baseline/untracked.names"
git ls-files --others --exclude-standard | git hash-object --stdin-paths > "$DOC_WORK/baseline/untracked.hashes"
```

**3. Verify and use the delivered pair.** Run this dependency-free smoke check from the same shell. It checks the moved bytes, schema, ID/status/decision parity and body limit, then prints an example. The full gate also compares all projected fields, table contents and links.

```bash
TMPDIR="$DOC_WORK" python3.14 -I -B -S - "$BASE" <<'PY'
import csv
import io
import re
import subprocess
import sys
from pathlib import Path

folder = Path('docs/current-state')
old = 'docs/legacy-crm-business-rules-catalog.csv'
md = (folder / 'business-rules-catalog.md').read_text(encoding='utf-8')
raw = (folder / 'business-rules-catalog.csv').read_bytes()
assert not Path(old).exists()
assert raw == subprocess.check_output(['git', 'show', f'{sys.argv[1]}:{old}'])
assert not raw.startswith(b'\xef\xbb\xbf') and b'\r' not in raw and raw.endswith(b'\n')
reader = csv.DictReader(io.StringIO(raw.decode('utf-8'), newline=''), strict=True)
rows = list(reader)
expected = ('rule_id,business_capability,rule_name,trigger,conditions,outcome,exceptions,actor,entry_point,'
            'applicability,side_effects,evidence_status,source_references,migration_decision,owner_role,'
            'open_question,characterization_scenario').split(',')
assert reader.fieldnames == expected
assert all(None not in row and None not in row.values() for row in rows)
body, appendix = md.split('\n## Evidence appendix\n', 1)
assert '[CSV rule register](business-rules-catalog.csv)' in appendix
entries = re.split(r'^##### (CRM-BR-\d{3}) — [^\n]+\n', appendix, flags=re.M)
ids = entries[1::2]
assert len(ids) == len(set(ids)) == len(rows) == 730
for row, rule_id, record in zip(rows, ids, entries[2::2], strict=True):
    assert row['rule_id'] == rule_id
    assert f'id="{rule_id.lower()}"' in appendix and f'id="evidence-{rule_id.lower()}"' in record
    assert f'- **Evidence status:** {row["evidence_status"]}\n' in record
    assert f'- **Migration decision:** {row["migration_decision"]}\n' in record
text = re.sub(r'^\s*\|(?:\s*:?-+:?\s*\|)+\s*$', '', body, flags=re.M)
text = re.sub(r'<[^>]*>', '', text)
text = re.sub(r'\[([^\]\n]+)\]\([^)\s]+\)', r'\1', text)
words = sum(any(ch.isalnum() for ch in token) for token in text.replace('|', ' ').split())
assert words <= 1800
print(f'{len(rows)} ordered rules; {len(reader.fieldnames)} columns; {words:,} visible body words')
example = next(row for row in rows if row['rule_id'] == 'CRM-BR-108')
print(example['rule_id'], example['evidence_status'], example['migration_decision'], sep=' | ')
PY
```

Expect `730 ordered rules; 17 columns; 1,796 visible body words` and `CRM-BR-108 | Unverified | Pending review`. In a trusted Markdown reader, open the Evidence appendix, follow the companion link, filter for `CRM-BR-108`, and use that ID to return to its record and adjacent evidence. This shows the documented evidence gap, not what a live instance does.

**4. Revalidate documentation changes.** Prepare `validate_catalog.py` in `DOC_WORK` using the standard library and the check contract under [Static validation results and limitations](docs/current-state/business-rules-catalog.md#static-validation-results-and-limitations). It is not a repository dependency. Compare the first-run source-of-record blobs and current artifacts, all projected fields, ordered records and evidence, coverage, owner material, structure and link targets. In full mode also compare the saved Git snapshots. Use the full check for presentation changes if only one mode is available. Do not regenerate the register or revalidate legacy behavior for this refinement.

```bash
TMPDIR="$DOC_WORK" python3.14 -I -B -S "$DOC_WORK/validate_catalog.py" --pin "$PIN" --mode changed
TMPDIR="$DOC_WORK" python3.14 -I -B -S "$DOC_WORK/validate_catalog.py" --pin "$PIN" --mode full --baseline "$DOC_WORK/baseline"
```

- **ID, field or byte mismatch:** Preserve the files, identify the differences by ID and have the owner review them. Do not overwrite differing copies or rewrite the frozen data to make the checks pass.
- **Spreadsheet changes values:** Import as UTF-8, comma-delimited, with double-quote text qualification and all columns treated as text. Compare by `rule_id`, not sheet position after sorting.
- **Preview clips a table or omits an anchor:** Try a trusted Markdown reader with table and anchor support. Keep both files together, and confirm the approved publication route before sending them.

# 10. Appendices

## A. Command Reference

| Command | Use |
|---|---|
| `git log --oneline 2c6081939cee..HEAD` | List the four refinement commits. |
| `git diff --numstat -M 2c6081939cee...HEAD` | Verify Markdown +9,301/−9,706 lines and zero CSV content changes. |
| `git show --stat --oneline db1899a2e92` | Identify the final refinement revision and the affected artifact. |

## C. Key File Locations

| Location | Use |
|---|---|
| `docs/current-state/business-rules-catalog.md` | Executive summary, capability briefs and the Evidence appendix with owner questions, coverage, rule records and checks. |
| `docs/current-state/business-rules-catalog.csv` | Filter by `business_capability`, `owner_role`, `evidence_status` or `migration_decision`; join to the catalog by `rule_id`. |
| `addons/crm/`, `addons/sales_team/`, `addons/sale_crm/` | Pinned lead behavior, sales-team membership and permissions, and the quotation contract. |
| `addons/mail/`, `addons/calendar/`, `odoo/addons/base/` | Pinned evidence for routing, follow-up, meetings, contacts and access controls. |
| `odoo/orm/`, `odoo/modules/` | Pinned evidence for defaults, access composition, inheritance and module loading. |

## D. Technology Versions

| Technology | Version or role |
|---|---|
| Odoo | 20.0.0 at the analyzed commit (`odoo/release.py:15`); evidence only. |
| Python | 3.14.4 for the isolated standard-library checks. |
| Git | 2.56.1 for pinned reads and scope checks. |
| GNU grep | 3.12 for search and inspection. |

## E. Environment Variable Reference

| Variable | Use |
|---|---|
| `PIN` | Analyzed source revision, set in §9. |
| `BASE` | First-run documentation revision used for byte and path comparisons. |
| `TMPDIR` | Private writable scratch for validation; no shared service is used. |
| `DOC_WORK` | Private working directory created in §9. No secrets are required. |

## F. Developer Tools Guide

| Tool | Use |
|---|---|
| Browser and trusted Markdown reader | Review navigation, evidence copy and table behavior at the intended display widths. |
| Spreadsheet application | Import the register as text and check ID-based filters and literal value preservation. |

## G. Glossary

| Term | Meaning |
|---|---|
| Source-confirmed | Pinned non-test code or shipped data enforces the stated behavior; its live activation is a separate question. |
| Unverified | The outcome depends on facts that the pinned source does not establish. |
| Characterization scenario | Proposed Given/When/Then case describing current behavior and exceptions; it is not an executed test. |
| Install gate | Manifest dependencies or automatic-install conditions; not proof the customer enabled the add-on. |
