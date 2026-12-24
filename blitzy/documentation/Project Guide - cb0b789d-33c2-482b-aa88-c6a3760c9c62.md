# 1. Executive Summary

## 1.1 Project Overview

The current-state catalog and filterable register document how Odoo 20.0 CRM behaves across eleven business capabilities, from lead intake through quotation handoff. Business owners can review what to keep, change, or retire before the Salesforce Lightning migration; architects and QA can trace each rule to the pinned implementation and use the proposed scenarios to plan validation. The documents distinguish shipped behavior from the customer's actual configuration. They change no application behavior or migration decisions.

## 1.2 Completion Status

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'pie1': '#5B39F3', 'pie2': '#FFFFFF', 'pieStrokeColor': '#B23AF2', 'pieOuterStrokeColor': '#B23AF2'}}}%%
pie title Project Completion — 95.83% Complete
    "Completed Work (230h)" : 230
    "Remaining Work (10h)" : 10
```

| Metric | Value |
|---|---:|
| Total Hours | 240 |
| Completed Hours (Baseline: Human with agentic-assist) | 230 |
| Remaining Hours | 10 |

**230 hours completed out of 240 total hours = 95.83% complete.** The calculation is `230 ÷ (230 + 10) × 100`, rounded to two decimal places. It includes only planned documentation work and its publication sign-off.

## 1.3 Key Accomplishments

- [x] Published the pinned, source-linked catalog and a strict UTF-8 register with 730 matching rules.
- [x] Indexed all eleven CRM capabilities and the screened add-ons, with exclusions and deployment gaps visible.
- [x] Linked owner questions, coverage entries, rules and source evidence by stable ID.
- [x] Traced five representative CRM cases and distinguished source-only behavior from existing test assertions.

## 1.4 Critical Unresolved Issues

**1 of 12 plan requirements remains open for acceptance**, plus **1 publication gate**. Neither requires changes to Odoo. See §5.2 for the distinction.

| Issue | Impact | Owner | ETA |
|---|---|---|---:|
| R09 — Canonical generation | Output parity is established; the required regeneration method has not been applied to every rule update. | CRM Documentation Maintainer | 6h |
| P1 — Target publication | Final validation on the chosen document host and in its intended spreadsheet reader is outstanding. | Release Owner and QA | 4h after R09 or an approved exception |

## 1.5 Access Issues

No access issues identified. The checkout, source pin and both artifacts were readable. Customer deployment evidence is a separate migration input, not an access prerequisite for this documentation.

## 1.6 Recommended Next Steps

1. [High] Re-render both artifacts from a single ID-keyed source, or obtain explicit acceptance of the generation exception.
2. [High] Run the complete documentation gate on the publication pair and confirm the planned two-file scope.
3. [Medium] Validate the target preview and spreadsheet import, or provide an approved raw-file fallback, then sign off the handoff.

# 2. Project Hours Breakdown

## 2.1 Completed Work Detail

| Component | Hours | Description |
|---|---:|---|
| R01 — Deliverable scope | 4 | Publish the Markdown catalog and CSV as the only repository additions. |
| R02 — Pinned discovery | 26 | Screen core, manifest dependencies, outside references and runtime mechanisms; check loading and precedence. |
| R03 — CRM workflows | 88 | Trace and write the eleven capabilities, including extensions and the quotation boundary. |
| R04 — Coverage inventory | 16 | Map reviewed workflows, add-ons, install gates, evidence gaps and exclusions. |
| R05 — Owner review structure | 16 | Organize the catalog, deployment evidence requests and behavior classifications. |
| R06 — Rule records | 20 | Consolidate equivalent rules, split material variants, preserve IDs and standardize terminology. |
| R07 — Evidence appendix | 23 | Tie implementation, shipped defaults, UI restrictions, conflicts and test corroboration to source locators. |
| R08 — Decisions and scenarios | 12 | Assign decision roles and questions, and write the required proposed characterizations. |
| R09 — Register and projection | 8 | Implement the ordered 17-column register and verify all-field parity; only the regeneration procedure remains. |
| R10 — Static acceptance | 11 | Verify structure, evidence, change scope and cross-file integrity; document results and limitations. |
| R11 — Representative source cases | 6 | Trace expected outcomes and exceptions and distinguish source from test assertions. |
| R12 — Execution exclusions | 0 | Scope constraint; no separate engineering effort. |
| **Total** | **230** | |

## 2.2 Remaining Work Detail

| Category | Hours | Priority |
|---|---:|---|
| T1 · R09 — Canonical generation: CRM Documentation Maintainer and QA allocate 2h to assemble a private ID-keyed dataset, 2h to render both outputs, and 2h to compare all values and run the acceptance gate. Done when rule identities, semantics and links are preserved and only the two deliverables are in the publication diff. An explicit owner exception is an alternative to re-rendering. | 6 | High |
| T2 · P1 — Publication: Release Owner and QA allocate 2h for the intended host and final download, 1h for spreadsheet import as text and ID-based comparison, and 1h for owner access and sign-off or approval of the raw-file fallback. Start after T1 or its exception. | 4 | Medium |
| **Total** | **10** | |

## 2.3 Estimation Basis

Estimates represent equivalent engineering effort, not elapsed time. Workflow tracing is sized separately from record editing, evidence indexing and verification. The only incomplete plan item, R09, has 8 of 14 estimated hours delivered. The remaining estimates have medium confidence: canonical regeneration is sized at 4–8h depending on the usable source data, and publication at 2–6h depending on renderer and spreadsheet behavior. The planning totals use the point estimates above. No effort is included for gathering customer deployment data, operating Odoo or implementing Salesforce.

# 3. Test Results

| Area / Category | Framework | Tests | Passed | Failed | Coverage | What This Proves |
|---|---|---:|---:|---:|---|---|
| Rule records and scenarios | Python `unittest` | 3 | 3 | 0 | 730 records, 677 proposed scenarios | IDs, fixed labels, allowed values and scenario format hold. |
| Discovery and navigation | Python `unittest` + Git | 3 | 3 | 0 | 87 coverage rows, 1,460 anchors, 4,268 internal links | Required workflows and discovered modules are represented, ID sets agree and links resolve. |
| Pinned evidence | Python `unittest` + Git | 2 | 2 | 0 | 2,950 locators across 401 files | Locators resolve within pinned files, enforcement-role citations exist where required, and unverified behavior names its evidence supplier. |
| Register and parity | Python `unittest` + `csv` | 2 | 2 | 0 | 730 rows × 17 columns, 12,410 data fields | Strict CSV parsing, byte-for-byte round trip and full Markdown/CSV field parity hold. |
| Change scope | Python `unittest` + Git | 1 | 1 | 0 | All tracked, staged and untracked baseline dimensions | The two documents are the only additions over the pin and the worktree stays unchanged. |
| **Full gate** | | **11** | **11** | **0** | Code coverage not collected | |

The changed-file gate also passed 9 of 9 overlapping checks; they are not added to the full-gate total. The catalog's [static results](docs/current-state/business-rules-catalog.md#6-static-validation-results-and-limitations) also document five manual source traces, not application test executions: Won stage selection and fallback; Lost archive and Won-stage refusal; assignment rotation and quota exceptions; merge survivor and deletion boundaries; and visibility by ownership and enabled company.

**Not Covered**

- The target document host and a spreadsheet import of the final publication bytes were not tested. Check both at handoff (T2); local renderer and prior spreadsheet behavior are documented in §4.
- Odoo execution, deployment settings, effective permissions and external responses were not tested. None of the proposed scenarios or cited application tests ran. This is intentional: use sanitized deployment evidence and a separately authorized acceptance plan before making migration assertions.

# 4. Runtime Validation & UI Verification

- ✅ **Catalog reading and navigation:** Chrome displayed the ordered sections and followed owner and coverage links through a rule to its own appendix and back. Deep links, keyboard activation, browser history and verbatim copying of long source locators worked in the local previews.
- ✅ **Coverage table in preview:** At 375, 768, 1280 and 1920 px, status and reason columns remained readable, with narrow-screen scrolling confined to the table. The final catalog also rendered locally with GitHub's Markdown library; that is not a check of the GitHub website.
- ✅ **Register use in preview:** The relative link completed a native CSV download; the visitor SMS row filtered by capability and ID matched its rule and appendix. In Calc on `423587cadc6`, imported cells retained their text and filters by capability, owner, evidence status and decision matched strict CSV parsing.
- ⚠ **Publication channel:** The final files were not opened on the intended host or re-imported as final bytes into the intended spreadsheet reader. Local reading and parsing do not establish that either target will handle the large catalog and its styles or preserve every cell.
- ⚠ **Application runtime not exercised by design:** No Odoo startup, sign-in, database, user journey, assignment or scoring job, quotation flow, mail/SMS delivery, external provider or Salesforce interaction was run. There is no application endpoint or new UI to deploy.

# 5. Compliance & Quality Review

## 5.1 Compliance Matrix

The catalog cites Odoo 20.0 at `ee8c13eaa57177845e36b2aee2d8717d013310dd`. Catalog line references below are to `docs/current-state/business-rules-catalog.md`.

| Plan requirement | Benchmark and evidence | Verdict |
|---|---|---|
| R01 · §§0.5, 0.8 | Both named documents and no other paths differ from the source pin in `c3b1a551095`. | ✅ Pass — Completed |
| R02 · §§0.2, 0.9.1 | Four discovery passes at the pin; imports, manifest data and asset loading checked; framework precedence explained at catalog lines 7–21. | ✅ Pass — Completed |
| R03 · §§0.1, 0.3.1 | All eleven fixed workflows traced within the review boundaries, starting at catalog line 969. | ✅ Pass — Completed |
| R04 · §§0.3.1, 0.7.1 | Coverage lists 120 add-ons plus workflows and runtime mechanisms, with install gates and stated gaps for non-Covered rows (catalog lines 812–953). | ✅ Pass — Completed |
| R05 · §§0.3.2, 0.4.1 | Six ordered sections; deployed applicability, evidence status and policy intent are separate. The decisions section lists 27 evidence requests with purpose and supplier. | ✅ Pass — Completed |
| R06 · §§0.4.2, 0.9.2 | Fixed record labels, separate UI and server behavior, neutral business wording and stable IDs; eleven retired IDs remain reserved (catalog lines 955–967). | ✅ Pass — Completed |
| R07 · §§0.4.2, 0.6.2, 0.7 | Same-ID evidence navigation and pinned locators distinguish enforcement, context, source conflicts and test assertions (catalog §5). | ✅ Pass — Completed |
| R08 · §0.4.2 | `owner_role`, `open_question` and scenario fields are usable by role and ID; all decisions are Pending review; 231 proposed cases cite existing tests. | ✅ Pass — Completed |
| R09 · §§0.4.2, 0.9.1 | Exact register schema and full projection verified; the required common-source regeneration procedure is not fully met (§5.2). | ⚠ Fail on method — Partially Completed |
| R10 · §§0.7.1–0.7.2, 0.9.1 | Static checks, change scope, observed counts and limits recorded in catalog §6; no validation dependency added to the repository. | ✅ Pass — Completed |
| R11 · §0.7.3 | Five source traces document normal and exception paths and distinguish source-only claims from test assertions (catalog lines 20702–20706). | ✅ Pass — Completed |
| R12 · §§0.2, 0.8.2 | Read-only Odoo evidence; no live systems, app tests, site build, visual assets or Salesforce implementation. | ✅ Pass — Completed |

The workflow trace goes beyond the five representative cases. Creation distinguishes screen and import defaults from inbound mail, website, chat, event and enrichment gates. Scoring distinguishes manual override, history-based estimates and bulk refresh; conversion separates form eligibility from server-side assignment and customer linkage. The quotation rules stop at defaults, linked-record visibility, CRM revenue and immediate project effects. The mail, activity and meeting rules trace recipient selection, separate chatter controls and the visitor SMS composer without claiming provider behavior.

## 5.2 AAP & Rule Divergences and Gaps

No user-specific rules were supplied. The generation method is a plan departure; the publication gate is a separate release gap.

| What the AAP/Rule Required | What Was Delivered Instead | Why It Diverged | Impact | Remediation |
|---|---|---|---|---|
| **R09 — AAP §§0.4.2, 0.9.1:** Make rule changes only in one private ID-keyed working set and regenerate both files. | Some rule updates were applied as matching edits to the two outputs. The delivered data agree in full (`d8a4989ce28`, `c3b1a551095`; catalog §6, “CSV parity”). | Targeted editing of both outputs was used in place of regeneration for those updates. No further reason or approved exception is documented. | The pair is consistent now, but matching text does not establish that the required generation procedure was followed. Future edits could drift. | **T1:** Independently render both files from one private dataset and rerun acceptance, or record explicit owner approval of the procedural exception. |
| **P1 — Publication gap:** Confirm readable coverage, navigable evidence and usable import in the chosen delivery channels; the AAP does not prescribe a host or spreadsheet. | Coverage layout uses a document-local stylesheet (`docs/current-state/business-rules-catalog.md:831–857`); local browser checks and an earlier complete Calc import establish consumer behavior only in those settings (§4). | The chosen host and final-byte spreadsheet acceptance were not exercised; no specific publication channel was prescribed. | A host may suppress styles or decline to render the full catalog, and a spreadsheet may coerce cell values. | **T2:** Confirm final publication, including text-preserving import and a usable download fallback. |

For **R09**, byte-identical CSV reserialization and field-by-field parity support using the current pair; they are not a substitute for the generation procedure. The final goal, chatter and SMS statements appear in both files in `c3b1a551095`. Use the checked pair as the comparison target for a fresh render from one keyed dataset, preserving rule and evidence IDs. If the owner accepts the historical departure instead, record that decision and require common-source generation and full parity for the next content edit.

For **P1**, the catalog is about 2.1 MB and its coverage table relies on document-local styles for readable column widths. A local rendering with GitHub's library does not demonstrate the behavior of a hosted file viewer. The release owner should test the chosen host at narrow and desktop widths, follow a rule through its evidence, download the exact register and verify a text-preserving import. If the host cannot render it acceptably, approve and distribute an accessible raw-file or local-preview route before handoff.

# 6. Risk Assessment

| Risk | Category | Severity | Probability | Mitigation | Status |
|---|---|---|---|---|---|
| A future hand edit changes one projection or leaves the same factual error in both. | Technical | High | Medium | Keep an ID-keyed working set, regenerate both files, and compare changed statements with pinned source as well as checking full parity (T1). | Open for sign-off |
| A document host limits file rendering or sanitizes the coverage stylesheet. | Operational | Medium | Medium | Check the target host on desktop and narrow screens and publish a usable fallback if necessary (T2). | Open for sign-off |
| The target spreadsheet changes literal values through type coercion or encoding. | Integration | Medium | Low | Import all columns as text and compare final cells and keyed filters with the strict CSV (T2). | Open for sign-off |
| Shipped grants or elevated indicators are mistaken for effective customer access; customer exports are shared too widely. | Security | High | Medium | Have the Security and Access Owner verify actual groups, enabled companies and overrides before migration design. Keep customer exports and credentials out of both documents. | Managed scope limit |
| An optional add-on, configured job or provider outcome is assumed to be active just because the source implements it. | Integration | High | Medium | Use the catalog's deployment evidence requests before converting the affected rules into migration requirements. | Managed scope limit |

# 7. Visual Project Status

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'pie1': '#5B39F3', 'pie2': '#FFFFFF', 'pieStrokeColor': '#B23AF2', 'pieOuterStrokeColor': '#B23AF2'}}}%%
pie title Project Hours Breakdown
    "Completed Work (230h)" : 230
    "Remaining Work (10h)" : 10
```

| Remaining priority | Hours |
|---|---:|
| High — Canonical generation | 6 |
| Medium — Publication | 4 |

# 8. Summary & Recommendations

The documentation is **95.83% complete** and suitable for source-based business review. Both artifacts agree on which rules exist, what they say and how to find their evidence. The committed change has no application rollout, data migration or service dependencies.

For formal publication, close the generation procedure or explicitly accept the exception, then sign off the intended reading channels. Acceptance means a clean two-document diff, a passing static gate, intact same-ID links, and a verified final download that keeps the CSV values as text. A raw-file handoff is acceptable if the release owner confirms that reviewers can open and navigate both documents.

Treat the catalog as a baseline, not a statement of what runs in the customer instance. In particular, CRM-BR-108 identifies configured automation whose effects require evidence from the CRM System Administrator. Keep migration decisions pending until the named owners review the relevant deployment evidence and decide what the target should preserve.

# 9. Development Guide

**1. Check prerequisites and scope.** Run the commands below from the repository root in Bash. The verified Linux setup used Python 3.14.4, Git 2.56.1 and GNU grep 3.12. Use a clone that contains the analyzed commit. Only the Python standard library is needed; there is no package installation, virtual environment, documentation build, service startup, database or port for this change.

```bash
python3.14 --version
git --version
grep --version | head -1
export PIN=ee8c13eaa57177845e36b2aee2d8717d013310dd
git cat-file -t "$PIN"
git diff --name-status "$PIN"...HEAD
git diff --check "$PIN"...HEAD
```

Expect `commit`, two `A` entries for the catalog and register, and no output from the final command. If the pin does not resolve, fetch the analyzed revision through the authorized repository remote or use a complete clone. Do not substitute the checkout's current application files for the pin.

**2. Capture a baseline before editing.** Set `TMPDIR` to your private scratch directory first. Keep the working dataset, generator, checker and output there, outside the checkout. The baseline compares later edits with your starting tree; the pin comparison above establishes the delivered scope.

```bash
export DOC_WORK="$(mktemp -d "${TMPDIR:?Set TMPDIR to your private scratch directory}/crm-catalog.XXXXXX")"
mkdir -p "$DOC_WORK/baseline"
START=$(git rev-parse HEAD)
printf '%s\n' "$START" > "$DOC_WORK/baseline/HEAD"
git diff "$START" > "$DOC_WORK/baseline/tracked.diff"
git diff --cached "$START" > "$DOC_WORK/baseline/staged.diff"
git ls-files --others --exclude-standard > "$DOC_WORK/baseline/untracked.names"
git ls-files --others --exclude-standard | git hash-object --stdin-paths > "$DOC_WORK/baseline/untracked.hashes"
```

**3. Inspect evidence at the pin.** The file list and search supply discovery inputs, not proof that an add-on changes CRM behavior. Check imports, manifest dependencies, shipped data and assets, then follow callers and effects. For example, inspect the Won action without importing Odoo:

```bash
git ls-tree -r --name-only "$PIN" -- addons odoo > "$DOC_WORK/pinned-paths.txt"
git grep --threads=1 -nE '\b(crm|sales_team)\.' "$PIN" -- 'addons/*.py' 'addons/*.xml' 'addons/*.csv' 'addons/*.js' 'odoo/addons/*.py' 'odoo/addons/*.xml' 'odoo/addons/*.csv' 'odoo/addons/*.js' > "$DOC_WORK/crm-references.txt"
git show "$PIN:addons/crm/models/crm_lead.py" | sed -n '1057,1081p'
```

**4. Verify and use the pair.** Run this dependency-free smoke check. It verifies encoding, row shape and ordering, then shows the register entry for configured automation. Search for the same ID in catalog §4 and follow its evidence link in §5.

```bash
TMPDIR="$DOC_WORK" python3.14 -I -B -S - <<'PY'
import csv
import io
import re
from pathlib import Path

markdown = Path('docs/current-state/business-rules-catalog.md').read_text(encoding='utf-8')
raw = Path('docs/legacy-crm-business-rules-catalog.csv').read_bytes()
assert not raw.startswith(b'\xef\xbb\xbf') and b'\r' not in raw and raw.endswith(b'\n')
reader = csv.DictReader(io.StringIO(raw.decode('utf-8'), newline=''), strict=True)
rows = list(reader)
ids = re.findall(r'^#### (CRM-BR-\d{3}) — ', markdown, re.M)
assert len(reader.fieldnames) == 17 and reader.fieldnames[0] == 'rule_id'
assert all(None not in row and None not in row.values() for row in rows)
assert ids == [row['rule_id'] for row in rows] and len(set(ids)) == len(ids)
print(f'{len(rows)} ordered rules; {len(reader.fieldnames)} columns')
example = next(row for row in rows if row['rule_id'] == 'CRM-BR-108')
print(example['rule_id'], example['evidence_status'], example['migration_decision'], sep=' | ')
PY
```

Expected: `730 ordered rules; 17 columns` and `CRM-BR-108 | Unverified | Pending review`.

**5. Revalidate changes.** Edit a single private rule set, regenerate both artifacts, and preserve assigned IDs. The full checker is not a repository dependency: prepare `validate_catalog.py` in `DOC_WORK` before running the commands below. Implement the checks listed in the catalog's §6, including exact header and field parity, evidence validation against the pin, and all four baseline comparisons. Review the five representative cases manually; the smoke check is not a replacement for those checks.

```bash
TMPDIR="$DOC_WORK" python3.14 -I -B -S "$DOC_WORK/validate_catalog.py" --pin "$PIN" --mode changed
TMPDIR="$DOC_WORK" python3.14 -I -B -S "$DOC_WORK/validate_catalog.py" --pin "$PIN" --mode full --baseline "$DOC_WORK/baseline"
```

- **ID or value mismatch:** Correct the source record, regenerate both artifacts, and repeat the gate. Write the catalog's validation results last, then check the finished pair again.
- **Spreadsheet changes values:** Import as UTF-8, comma-delimited, with double-quote text qualification and all columns treated as text. Compare by `rule_id`, not sheet position after sorting.
- **Preview clips a table or omits an anchor:** Try a trusted local Markdown reader with table and anchor support; keep the relative CSV path intact. Confirm the supported publication path before sending the files.

# 10. Appendices

## A. Command Reference

| Command | Use |
|---|---|
| `git log --oneline origin/20.0..HEAD` | List the seven documentation commits. |
| `git diff --numstat origin/20.0...HEAD` | Confirm 20,711 new Markdown lines and 731 new CSV lines, with no removed lines. |
| `git show c3b1a551095 --stat` | Identify the tip and the affected artifacts. |

## C. Key File Locations

| Location | Use |
|---|---|
| `docs/current-state/business-rules-catalog.md` | Scope (§1), owner questions (§2), inventory (§3), rule records (§4), evidence (§5) and static acceptance (§6). |
| `docs/legacy-crm-business-rules-catalog.csv` | Filter by `business_capability`, `owner_role`, `evidence_status` or `migration_decision`; join to the catalog by `rule_id`. |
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
| `TMPDIR` | Private writable scratch for validation and generation; no shared service is used. |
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
