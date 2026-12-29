# 1. Status

The blueprint gives owners a plan for moving in-scope Odoo CRM to Salesforce Lightning, from a matched-customer lead-conversion proof through sandbox handoff. All 103 of 103 planned files are present, including four Markdown/PDF pairs and the internal schedule basis; the documentation release is **95.3% complete** (`92f2b200af7`, `blueprint/`). Before publishing, reproduce the full documentation checks and obtain owner approval to merge with the history and publication exceptions below; this change does not deploy or validate Salesforce.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'pie1': '#5B39F3', 'pie2': '#FFFFFF', 'pieStrokeColor': '#B23AF2', 'pieOuterStrokeColor': '#B23AF2'}}}%%
pie title Project Completion: 95.3%
    "Completed Work (492h)" : 492
    "Remaining Work (24h)" : 24
```

| Complete | Remaining | Tests passing | Blocking |
| --- | --- | --- | --- |
| 95.3% (492 h) | 24 h | 26 of 27 documentation check groups | 2 |

The hours estimate what an engineer working with an AI coding assistant would need, including testing, review and corrections. The check total excludes chart render runs and counts the failed five-commit history check. No application tests, security scans or sandbox cases were run; the unsupported estimate check (V8) was skipped as planned.

Future milestones are defined in [`5-milestones.csv`](blueprint/planning-docs/data/5-milestones.csv), not completed here. M-01 compares the proof; M-02 accepts the access foundation and records or defers eligible first-pass checks; M-03 signs off the full sample. M-04 reconciles leads and opportunities; M-05 reconciles customers and partner access; M-06 accepts quotation handoff; M-07 accepts confirmed channels; M-08 closes shared data, access and automation after full sandbox rehearsal; M-09 is business handoff on approved dispositions and sandbox evidence.

# 2. Work Completed

The package documents the full CRM estate but specifies check-level detail only for the lead-to-opportunity sample. Here, *parity* means comparing approved business outcomes across Odoo and Salesforce, not matching their implementations.

| Capability | Status | Hours | Proven by | Not covered |
| --- | --- | ---: | --- | --- |
| Business rules and security | Partial | 80 | 6 of 6 checks passed. The [catalog and assessment](blueprint/planning-docs/2-business-rules-and-security.md) reconcile 730 current rules to 30 future rules across five domains and document 11 conditional findings and 11 overlapping implementation constructs. The catalog was read from history at `8fb12c99bfa`, not restored. | The sentence-length policy for copied catalog text is unresolved. The repository does not establish deployed settings, behavior or actual exposure. |
| Target design and coexistence | Complete | 128 | 6 of 6 checks passed. The [design](blueprint/planning-docs/3-target-design.md) and [ownership register](blueprint/planning-docs/data/3-ownership.csv) describe nine sample components, 25 interfaces, 378 planned ownership states and 47 gaps. They distinguish which system owns data from when an interface takes its target form. | No Salesforce configuration, access model, interface or data exchange was exercised. Interface use and retained-system ownership remain decisions. |
| Requirements and acceptance | Complete | 73 | 6 of 6 checks passed. The [requirements and acceptance plan](blueprint/planning-docs/4-requirements-and-acceptance.md) and [trace register](blueprint/planning-docs/data/4-traceability.csv) join 100 requirements and 111 links to the future rules, with 85 planned checks in 76 cases and 38 open acceptance criteria. | Neither the Odoo form baseline nor the seven Salesforce checks of PC-001 have a recorded outcome. No sample parity verdict or business sign-off exists. |
| Implementation roadmap, migration and risks | Complete | 178 | 6 of 6 checks passed. The [implementation plan](blueprint/planning-docs/5-implementation-plan.md) and [inventory](blueprint/planning-docs/data/5-module-inventory.csv) distinguish 67 reviewed modules from 26 in the planning baseline. The plan contains 24 sample backlog items, 11 work packages, 29 declared links, nine program gates, and a sandbox migration, return path and risk register. | Data loads, rollback, interface transitions and the six sample milestones are plans, not rehearsed or accepted outcomes. The proof's first-5% allocation is not verified. |
| Internal schedule basis | Complete | 33 | 1 of 1 supported-structure check passed. The [schedule basis](blueprint/schedule-basis/schedule-basis.md) and [arithmetic ledger](blueprint/schedule-basis/data/arithmetic-check.csv) join milestone IDs and steps, phase records and workstreams, preserve unsupported values and verify that no staffing figure is published. | No measured inputs establish benchmark throughput, phase estimates, or elapsed finishes. Eight arithmetic rows are partial or unrun; none records a numerical mismatch. |

Across all four publications, 36 of 36 chart sources redrew pixel-for-pixel and their images matched the PDFs; all 29 embedded Markdown PNGs matched their chart files. The [published PDFs](blueprint/planning-docs/) passed tag, heading, font and link checks, and 100 pages were rendered and reviewed. The inventory check passed and the history check failed. The direct checks did not reproduce the original authoring gate, exact PDF pagination or browser navigation.

# 3. Work Remaining

P1 and P2 are required to publish the blueprint. The other rows identify customer inputs and future work the blueprint hands off; they do not hold up publication of a planning document.

| Task | Why it matters | Priority | Hours | Blocks release |
| --- | --- | --- | ---: | --- |
| **P1. Reproduce the documentation gate on the release revision.** The documentation maintainer should obtain or recreate the seven check helpers, four fact registers, four render logs and PDF print settings outside the checkout. Run the per-document checks and package gate against [`blueprint/`](blueprint/), including a fresh print and link/visual review. | This closes three open validation-input items affecting documents 3–5 and also restores the check for document 2. The original wrappers cannot start from a fresh checkout. Confirm the final text, figures and tags together; record any print-layout difference. | Medium | 8 | Yes |
| **P2. Review, decide and merge the documentation.** The repository and document owners should review the P1 results, accept or hold on the history exception, settle the copied-rule sentence policy and accept the print/figure choices in section 4. | The published branch does not meet the five-commit rule. The owners need to approve the existing packaging and wording before distributing the PDFs; do not rewrite the published branch. | Medium | 16 | Yes |
| **Record the deployment baseline.** Resolve the 13 questions OQ-01–04, OQ-17 and OQ-27–34 in the [business-rule evidence appendix](blueprint/planning-docs/2-business-rules-and-security.md) and the other document appendices. System, sales, data and security owners should confirm deployed configuration, add-ons, user roles, customer settings, open dispositions and missing scenarios; assess the conditional findings on retained systems. | The catalog does not say what this customer uses. Approving target behavior without these facts could miss access restrictions, deployment-specific behavior or data requirements. | High | — | No |
| **Settle target fit and ownership.** Customer owners should close the 24 questions OQ-05–16, OQ-18–24, OQ-37 and OQ-39–42 and record decisions under DEC-01–06. Use the [target design](blueprint/planning-docs/3-target-design.md) and [scope](blueprint/planning-docs/5-implementation-plan.md) for access, retention, data and integration boundaries, readiness and wave order. | The three disposition candidates (`contacts`, `website_customer`, `website_partnership`) have no assessed size. Unassigned ownership, partner access, retained systems, confirmed channels, temporary providers and customer-data authority are not approved. | High | — | No |
| **Authorize and run the future proof and acceptance work.** Resolve the two proof questions OQ-25 and OQ-26, confirm approved package size, provide the authorized sandbox, equivalent roles and controlled sample data, and approve FSR-01 and FR-005 before recording Odoo form outcomes and comparing PC-001. Carry the rest through the [case register](blueprint/planning-docs/data/4-parity-cases.csv), [acceptance criteria](blueprint/planning-docs/data/4-acceptance-criteria.csv) and later wave gates. | BL-001 alone scores 20 of 170 relative points before provision; that does not verify the allocation. The customer must narrow it or accept its size if the approved estimate exceeds the allocation. None of the planned reads, linkage, data reconciliation or rollback is acceptance evidence yet. | High | — | No |
| **Complete the numerical schedule when inputs exist.** Obtain the 13 judgments in the [schedule basis](blueprint/schedule-basis/schedule-basis.md), including OQ-35/36/38: verified source and schema inventory, data scope and quality, the benchmark record and like-for-like engineering measurements, phase and workstream allocations, pipeline count and step length, pod inputs, target branch, scope decisions and verified milestone finishes. Supply staffing inputs only if staffing is to be shown. | In the [ledger](blueprint/schedule-basis/data/arithmetic-check.csv), rows 1 and 9 cover supported size counts and milestone order only. Rows 2–5, 7 and 8 cannot check phase calculations, phase inputs, totals, pod allocation, benchmark stage durations and comparison rounding. Row 6 passes on the absence of staffing figures. Recheck the affected rows before treating the roadmaps as dated plans. | Medium | — | No |

A dash marks work outside the documentation release plan, which does not count toward completion. The publication requires no application environment or credentials.

# 4. Divergences

| Plan or rule said | Delivered | Why | Action |
| --- | --- | --- | --- |
| Start on `sfdc-blueprint` at the pristine baseline. | The literal branch check is false; the assigned branch ends at `92f2b200af7`, past `e1c0e2ab`, with `blueprint/` present. The pristine baseline itself remains in history. | Checkout instructions required preserving the assigned branch. | None. Keep the branch and report the literal mismatch. |
| Publish five named commits in order, with the schedule basis committed separately last (V9). | The branch has 48 commits after `e1c0e2ab`, and `004c21eb76f` contains the implementation PDF and two schedule CSVs. | The published history contains file-level additions and corrections; no history rewrite is authorized. | **P2:** Accept the exception or hold publication. |
| Verify the complete package with the prescribed documentation gate. | Independent checks cover the final [`blueprint/`](blueprint/) package. The exact wrappers exit at missing `check_structure.py` before any document test; an earlier check used recreated helpers. | The original authoring helpers, fact registers, render logs and matching print stylesheet are not supplied with this checkout. | **P1:** Reproduce the gate with owner-approved inputs; record any difference in the fresh print. |
| Keep sentences under 25 words and copy four prose fields from the historical catalog. | [`2-current-rules.csv`](blueprint/planning-docs/data/2-current-rules.csv) retains longer source-derived sentences. | The copy rule was applied to preserve catalog behavior; its relationship to the editorial limit is not explicit. | **P2:** Confirm that the copy rule takes precedence, or commission a wording-only pass and revalidate it. |
| Render the bar charts with the prescribed configuration and readable labels. | Seven bar-chart sources use adjusted lower axis bounds. The left axis marks the origin without a printed zero, for example in [`4-requirements-per-rule.mmd`](blueprint/planning-docs/charts/4-requirements-per-rule.mmd). The bar lengths are proportional and positive ticks and values are visible. | The adjusted bounds compensate for the renderer's tick offset without a private chart setting. | **P2:** Accept the presentation or request a labeled-zero chart. |
| Make the printed proof sequence legible at Letter size. | The sequence in [`3-target-design.pdf`](blueprint/planning-docs/3-target-design.pdf) uses small figure lettering (about 3.45 pt), with a text breakdown beneath it. | The full sequence was kept in one figure within the print size constraint. | **P2:** Confirm that the figure plus the breakdown is acceptable at the intended reading size. |
| Keep the print copy equivalent to Markdown except for replacing emoji figures. | Blank cells in the PDFs use a nonbreaking space while the [Markdown](blueprint/planning-docs/4-requirements-and-acceptance.md) leaves them blank. | This preserves the cell tags without changing the visible verdicts. | None unless the owner requires literal whitespace parity. |
| Keep the print copy equivalent to Markdown except for replacing emoji figures. | The Whitebox building-block table in the [implementation PDF](blueprint/planning-docs/5-implementation-plan.pdf) stacks plain labels beneath code names. | The reason for the print-only formatting is not recorded; both labels are present. | **P2:** Accept the alternate layout. |
| Compare milestone finishes visually when supported. | The [implementation plan](blueprint/planning-docs/5-implementation-plan.md) publishes the undated milestone sequence. | The plan authorizes this substitution because verified finishes are absent. | None for publication; supply verified finishes before charting dates. |
| Show sized work visually when supported. | The same plan uses a table only for unsized engineering workstreams. | The plan authorizes omitting the unsupported chart; the [basis ledger](blueprint/schedule-basis/data/workstream-hours.csv) has no measured values. | None for publication; complete the numerical schedule before plotting it. |
| Adapt the reference layout to the requested scope contract. | The [scope section](blueprint/planning-docs/5-implementation-plan.md#defined-scope-of-delivery) uses the six requested subsections and plain tables, not the reference's two subsections. | The requested structure takes precedence over the format example. | None. |

# 5. Run It

There is no application to start. Open any of the four PDFs in [`blueprint/planning-docs/`](blueprint/planning-docs/) and keep its `data/` folder beside it for the register links. The Markdown and CSVs can also be read directly in the checkout.

For the smoke check, use Bash, Git 2.56.1 with Git LFS 3.8.1, Python 3.13.18, Pandoc 3.14 and Poppler 24.02. Set `T` to the directory holding the documentation tools, `SCRATCH_DIR` to a private writable directory, and `CLONE_INDEX` to the assigned zero-based clone index (0 is valid). The commands set `CI` for unattended tool execution, `PYTHONPATH` for the documentation Python modules, and `PYTHONDONTWRITEBYTECODE` to avoid writing cache files. No project variables or secrets are needed.

Run this smoke check from the root of a clean checkout of the delivery branch. It compiles Markdown into a temporary directory and checks the committed PDFs without rebuilding or editing them.

```bash
set -euo pipefail
: "${T:?set the documentation tool prefix}"
: "${SCRATCH_DIR:?set a private scratch directory}"
: "${CLONE_INDEX:?set the assigned clone index; zero is valid}"
export CI=true PYTHONPATH="$T/py" PYTHONDONTWRITEBYTECODE=1
mkdir -p "$SCRATCH_DIR/docs-$CLONE_INDEX"
WORK=$(mktemp -d "$SCRATCH_DIR/docs-$CLONE_INDEX/run.XXXXXX")
trap 'rm -rf -- "$WORK"' EXIT
START=e1c0e2abafef1ad03132db04037ac8a2d5bbd214
CAT=8fb12c99bfa28269ac9834db3125e66a7496007e
for ext in csv md; do
  git show "$CAT:docs/current-state/business-rules-catalog.$ext" > "$WORK/catalog.$ext"
done
python3 -c 'import csv,sys; n=sum(1 for _ in csv.DictReader(open(sys.argv[1],encoding="utf-8"))); print(n,"catalog rows"); assert n==730' "$WORK/catalog.csv"
git diff --quiet ee8c13eaa57177845e36b2aee2d8717d013310dd "$START"
git diff --check "$START"
git diff --name-status "$START" | awk '$1!="A" || $2!~/^blueprint\// { bad=1 } END {print NR,"changed paths"; exit (bad || NR!=103)}'
git status --porcelain --untracked-files=all
git log --reverse --format=%s "$START"..HEAD | wc -l
pop() { local cmd=$1; shift; LD_LIBRARY_PATH="$T/poppler/usr/lib/x86_64-linux-gnu" "$T/poppler/usr/bin/$cmd" "$@"; }
for md in blueprint/planning-docs/*.md; do
  pdf=${md%.md}.pdf
  "$T/pandoc-3.14/bin/pandoc" "$md" -f markdown-implicit_figures -t html5 -o "$WORK/${md##*/}.html"
  pop pdfinfo "$pdf" | grep -E '^(Title|Tagged|Pages|Page size):'
  pop pdfinfo -struct "$pdf" > "$WORK/structure.txt"
  diff <(grep -oE '^#+ ' "$md" | awk '{print "H" length($1)}') \
       <(grep -oE '^ *H[1-6]' "$WORK/structure.txt" | tr -d ' ')
  pop pdfimages -list "$pdf" | awk 'NR>2 {if ($13<150 || $14<150) bad=1} END {print NR-2,"figures"; exit (bad || NR<3)}'
  pop pdftotext "$pdf" - | python3 -c 'import sys; p=sys.stdin.read().split("\f")[:-1]; assert p and all(x.strip() for x in p)'
done
python3 -c 'import collections,csv,sys; print(dict(collections.Counter(r["result"] for r in csv.DictReader(open(sys.argv[1],encoding="utf-8")))))' blueprint/schedule-basis/data/arithmetic-check.csv
```

Expect 730 catalog rows, 103 additions, clean status, and four tagged PDFs with 4, 12, 4 and 16 figures respectively. The history command reports 48 rather than five. The ledger prints one `PASS` and eight `FAIL` entries for unavailable schedule inputs, not arithmetic mismatches.

For a full rebuild, use Node 22.24.0, npm 11.21.3, Mermaid CLI 12.2.0 (Mermaid 12.4.1 and Puppeteer 25.19.0), Chrome 159.0.8154.58, vl-convert-python 1.9.0.post1 with Vega-Lite 5.21, pikepdf 10.19.0 and Pillow 13.0.0. Follow the documentation build order: registers, chart sources and PNGs, Markdown, then tagged PDF using a separate print copy. The full `docs_gate` and `docs_check` commands need the generated validation helpers, fact registers and render logs described in P1; they cannot run as shipped. Do not substitute application tests for publication checks.
