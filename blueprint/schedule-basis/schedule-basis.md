# Schedule basis

## Benchmark inputs

Both approaches start at notice to proceed with the delivered Blueprint in hand. The same CRM capabilities, data, interfaces and access behavior reach sandbox acceptance and handoff.

Work includes analysis, fit-gap, Salesforce configuration and custom work, interface adaptation, data tooling and parity evidence. Production deployment, live cutover and hypercare are excluded.

Definitions, dispositions, gates and ownership remain with the delivered plans. Target design supplies the interface and configuration boundary. Requirements and acceptance supplies the evidence obligations.

### Footprint and sample

The reported Odoo 20.0 footprint at `ee8c13e` is 11.5M code lines across 40,258 files. The reported counter classifies about 9.54M lines in PO translation catalogs as code.

That counter excludes documentation, tests and generated directories. It is context only, not a multiplier or a denominator.

CRM source is pinned at `e1c0e2abafef1ad03132db04037ac8a2d5bbd214`. The planning baseline has 26 add-ons and 29 declared links. The full CRM catalog covers 730 current rules across 11 capabilities, including connected platform and framework behavior.

cloc 2.10 counts tracked Python, XML, JavaScript, TypeScript, SCSS and CSV and excludes blank and comment lines. It skips byte-identical files.

The count includes test paths, unlike the repository counter. These counts use different rules and do not share a ratio.


| Count boundary | Code lines | Files | Lines under tests | Files under tests |
| --- | --- | --- | --- | --- |
| Wave 1 | 17,124 | 157 | 7,196 | 32 |
| Wave 2 including candidates | 5,368 | 113 | 711 | 16 |
| Wave 3 | 912 | 33 | 296 | 7 |
| Wave 4 | 6,657 | 197 | 2,039 | 45 |
| Cross-cutting | 1,684 | 25 | 667 | 8 |
| CRM planning baseline | 31,745 | 525 | 10,909 | 108 |
| Three sample-bearing add-ons alone | 20,099 | 197 | 7,613 | 36 |
| Same add-ons inside estate pass | 20,098 | 196 | 7,613 | 36 |

Wave fit uses non-test code lines for source triage only. Candidate source stays out of this operand until DEC-01. Test code provides evidence, not code to move.

The sample covers 47 rules and 24 proposed backlog items through M-03. The three add-ons are `crm`, `website_crm_partner_assign` and `gamification_sale_crm`.

Their cloc count includes behavior outside the sample. A byte-identical file skipped in the estate pass explains the one-file difference.

The pinned catalog cites 935 distinct lines in 15 non-test files across the three add-ons. This is rule evidence, not sample implementation size.

Each inclusive cited range is unioned by path across the selected rules. The input ledger records the catalog pin, selector and per-file counts.

### Proposed benchmark candidate

PC-001 / BL-001 through M-01 converts a lead matched to an existing customer. It checks the opportunity linkage and role-based visibility in a Salesforce sandbox.

It also checks that conversion creates no duplicate customer. The proof is proposed; no result is recorded. BL-001 rule citations point to behavior, not the exact proof boundary.

[Benchmark inputs](data/benchmark.csv) separates the following kinds of value. Its named cells and dependency records contain the operands and formulas for both roadmaps.

| Kind | Example or interpretation |
| --- | --- |
| Measured | Pinned catalog and per-wave rule rows, estate manifests and links, physical access rows, cloc baseline and catalog citation boundary. Wave and sample groupings are proposed. |
| Reported | Odoo repository footprint |
| Planning assumption | Productive hours per FTE-month and parallel lanes |
| Planning estimate | Phase hours, staffing and milestone finishes |
| Target scenario | Elapsed and average partner staffing targets |
| Reference | Large comparison and Project Guide documentation effort |
| Scope | Blueprint work items, evidence obligations and gates |
| To be verified | Exact PC-001 boundary, target branch or measured throughput |

## Slice-equivalent arithmetic

The transformation lead and integrator engineering lead supply comparable proof, first-project and remaining-estate implementation file and line boundaries and a common counting method (OQ-38). Neither the broader add-on count nor the cited rule evidence defines those boundaries.

First-project slice equivalents equal first-project lines divided by proof-slice lines, rounded up. Remaining-estate lines exclude the first-project lines from the comparable estate boundary. Remaining-estate slice equivalents use that remainder and the same rounded-up calculation. For bounds, the upper proof line count gives the low estimate and the lower count gives the high estimate.

The following calculations apply only after the inputs are available:

- **Phase effort.** Each approach uses its own recorded human hours per slice, including review and rework. Phase hours equal approved fixed hours plus slice equivalents times that rate. P2 carries the first-project slices; P3 carries the remaining-estate slices. Fixed work does not scale.
- **First-project package comparison.** Package hours saved equal first-project slice equivalents × (integrator hours per slice minus Blitzy hours per slice). This comparison excludes fixed work. Its percentage uses the rounded hours shown.
- **With Blitzy elapsed time.** First-project slices run in verified parallel pipelines as their sample gates allow. Within each ready group, cycles equal its slices divided by available pipelines, rounded up. Estate wave cycles equal remaining slice equivalents divided by the verified pipeline count, rounded up. Each cycle uses the benchmark’s recorded elapsed days. The closing phase covers automated parity and data tooling. The overall finish follows the gates and joins allowed overlaps.
- **Without Blitzy elapsed time.** Approved sandbox phase spans and overlaps determine the finish without scaling those spans by slice count (OQ-45). Fixed and closing effort also require the phase basis (OQ-45); parallel capacity requires OQ-46.

The slice equivalents, hours per slice, translation hours, package savings and benchmark-derived finishes stay to be verified. The current roadmaps use scoped work instead.

## Without Blitzy phase sizing

The integrator already uses static-analysis scripts, general-purpose language models and developer copilots. Its assumptions cover delivery work by people, with ordinary tool support.

Fixed effort covers readiness, environments, runtime setup, governance and closing. Scope-scaled effort covers rules, relative points, requirements, module assembly, interfaces and acceptance evidence.

**Labor activity boundaries.**

Both approaches fund the same outputs. The integrator uses scripts, language models and copilots to navigate source, draft changes and prepare fixtures. People integrate the output, resolve exceptions and record evidence.

Autonomous transformation can draft target changes and produce reconciliation evidence. People set the boundaries, validate the output, correct exceptions and own delivery sign-off. Customer decisions remain outside delivery-team hours.

| Charge | Distinct output |
| --- | --- |
| Source triage and rule fit | The source-path index locates prerequisites. Rule fit recommends an outcome for approval. Neither builds it or records a completed retirement. |
| Rule closeout | Each remaining rule gets a delivered component revision link or an approved retirement record. The existing `i_estate_build` and `b_estate_build` keys price only this entry. |
| Standard and custom blocks | Standard blocks deliver reusable Lightning metadata and its rule parameters. Custom blocks deliver justified extensions and their local checks. Both exclude already priced implementation. |
| Requirement and access trace | Requirements get delivery and evidence references. Access rows get sharing mappings. Neither configures permissions or records the delivered rule's release or retirement. |
| Sample points and module assembly | Sample points price caller wiring, including proof-only composition. Module assembly registers versioned bundles and dependencies. Neither rewrites behavior already built in a block. |
| Data, adapters and parity | Data tooling maps and reconciles loads. Adapters implement distinct exchange contracts on shared transport. Parity records outcomes; the handoff index references them without re-execution. |

Block counts are provisional groupings of behavior, not approved customizations. The Salesforce platform owner checks coverage at fit approval. Missing evidence on the actual mix keeps throughput and benchmark-based savings open.

The ledger gives the human work components and scenario bounds for each rate. Review and rework are included in labor. A shared reviewer queue schedules their effort without adding it again.

P1 analyzes the proof scope and its source dependencies. P3 opens with funded estate triage and fit dossiers before Wave 1 disposition approval. This preparation is not wave implementation.

Hour displays use 50-hour quanta below 10,000 and 100-hour quanta from 10,000. Each positive cell can take its surrounding multiples, with a 50-hour minimum. The allocation first preserves the nearest half-up values for as many phases as possible, then minimizes phase displacement. Next it minimizes deviation from the independently rounded horizon, then absolute constituent error. Where the quanta prevent an exact match, the reconciliation below identifies the residue. The same quanta apply separately to each phase total, each phase's fixed and scope-scaled subtotals, and the approach-wide fixed and scope-scaled totals. Published totals sum their displayed cells without another rounding step. Elapsed scheduling uses raw labor and does not consume the display allocation.

**Rounding residue versus independent nearest hours.** Without Blitzy low: P4 +50; Without Blitzy base: M-09 -100; Without Blitzy high: P1 -50; With Blitzy low: P1 +50, M-09 +50; With Blitzy base: P1 +50; With Blitzy high: M-09 -100. These are display adjustments, not changes to raw work. The higher-increment horizon and additive kind totals can require one 50-hour phase adjustment or a different nearest horizon.

The scenarios use complete assumption sets, not statistical bounds. Adding lows or highs assumes all corresponding drivers move together.

Low assumes simpler fits, fewer rehearsal cycles and ready reviewers. High allows harder fits, more reconciliation, leaner available capacity and longer approvals.

Swipe left for more columns, or focus the table with Tab and press Right Arrow.

| Phase | Scenario | Span from notice | Phase duration | Fixed hours | Scope-scaled hours | Person-hours | FTE | Milestones |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P1 Discovery and target design | low | Notice to proceed to 2.2 weeks | 2.2 weeks | ~250 | ~200 | ~450 | 6.7 | M-01 |
| P1 Discovery and target design | base | Notice to proceed to 4.8 weeks | 4.8 weeks | ~400 | ~250 | ~650 | 4.7 | M-01 |
| P1 Discovery and target design | high | Notice to proceed to 10.4 weeks | 10.4 weeks | ~550 | ~450 | ~1,000 | 3.8 | M-01 |
| P2 Salesforce foundation and lead conversion | low | 2.2 weeks to 10.4 weeks | 8.3 weeks | ~450 | ~2,200 | ~2,650 | 10.3 | M-02; M-03 |
| P2 Salesforce foundation and lead conversion | base | 4.8 weeks to 5.4 months | 4.3 months | ~700 | ~3,650 | ~4,350 | 8.1 | M-02; M-03 |
| P2 Salesforce foundation and lead conversion | high | 10.4 weeks to 13.6 months (Q5) | 11.2 months | ~1,050 | ~6,350 | ~7,400 | 6.0 | M-02; M-03 |
| P3 Remaining CRM capability waves | low | 10.4 weeks to 7.3 months | 4.9 months | ~350 | ~7,500 | ~7,850 | 11.9 | M-04; M-05; M-06; M-07 |
| P3 Remaining CRM capability waves | base | 5.4 months to 16.8 months (Q6) | 11.4 months | ~600 | ~13,200 | ~13,800 | 9.7 | M-04; M-05; M-06; M-07 |
| P3 Remaining CRM capability waves | high | 13.6 months (Q5) to 49.1 months (Q17) | 35.5 months (Q12) | ~900 | ~24,200 | ~25,100 | 6.4 | M-04; M-05; M-06; M-07 |
| P4 Sandbox rehearsal, acceptance and handoff | low | 4.3 weeks to 8.6 months | 7.6 months | ~450 | ~1,200 | ~1,650 | 1.6 | M-08; M-09 |
| P4 Sandbox rehearsal, acceptance and handoff | base | 10.4 weeks to 19.2 months (Q7) | 16.8 months (Q6) | ~700 | ~2,300 | ~3,000 | 1.4 | M-08; M-09 |
| P4 Sandbox rehearsal, acceptance and handoff | high | 6.0 months to 53.9 months (Q18) | 47.9 months (Q16) | ~1,100 | ~4,600 | ~5,700 | 1.1 | M-08; M-09 |

**M-09 effort range, planning estimate:** ~12,600 to ~39,200 person-hours (base ~21,800).

**M-03 effort range, planning estimate:** ~3,100 to ~8,400 person-hours (base ~5,000).

Swipe left for more columns, or focus the table with Tab and press Right Arrow.

| Phase | Scenario | Salesforce platform engineers hours / FTE | Data and integration engineers hours / FTE | Odoo CRM analysts hours / FTE | Parity and evidence engineers hours / FTE | Delivery and technical leads hours / FTE | Phase FTE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | low | ~100 / 1.5 | ~50 / 0.8 | ~150 / 2.2 | ~100 / 1.5 | ~50 / 0.7 | 6.7 |
| P2 | low | ~900 / 3.5 | ~600 / 2.3 | ~400 / 1.6 | ~500 / 1.9 | ~250 / 1.0 | 10.3 |
| P3 | low | ~2,450 / 3.7 | ~2,050 / 3.1 | ~1,350 / 2.1 | ~1,400 / 2.1 | ~600 / 0.9 | 11.9 |
| P4 | low | ~350 / 0.3 | ~500 / 0.5 | ~150 / 0.2 | ~400 / 0.4 | ~250 / 0.2 | 1.6 |
| P1 | base | ~150 / 1.1 | ~100 / 0.7 | ~200 / 1.5 | ~100 / 0.7 | ~100 / 0.7 | 4.7 |
| P2 | base | ~1,500 / 2.8 | ~950 / 1.8 | ~650 / 1.2 | ~850 / 1.6 | ~400 / 0.7 | 8.1 |
| P3 | base | ~4,250 / 3.0 | ~3,600 / 2.5 | ~2,350 / 1.6 | ~2,500 / 1.8 | ~1,100 / 0.8 | 9.7 |
| P4 | base | ~600 / 0.3 | ~900 / 0.4 | ~250 / 0.1 | ~800 / 0.4 | ~450 / 0.2 | 1.4 |
| P1 | high | ~250 / 0.9 | ~150 / 0.6 | ~350 / 1.3 | ~150 / 0.6 | ~100 / 0.4 | 3.8 |
| P2 | high | ~2,500 / 2.0 | ~1,650 / 1.4 | ~1,100 / 0.9 | ~1,500 / 1.2 | ~650 / 0.5 | 6.0 |
| P3 | high | ~7,800 / 2.0 | ~6,550 / 1.7 | ~4,250 / 1.1 | ~4,500 / 1.1 | ~2,000 / 0.5 | 6.4 |
| P4 | high | ~1,150 / 0.2 | ~1,700 / 0.3 | ~500 / 0.1 | ~1,500 / 0.3 | ~850 / 0.2 | 1.1 |

**Worked P1, base.** The minimum proof provision input is 150 hours. The rounded allocation is ~150 hours for provision and ~250 hours for governance and mobilization.

~400 fixed plus ~250 scope-scaled equals ~650 person-hours. At 4.8 weeks / 1.1 months and 125 productive hours per FTE-month, P1 averages 4.7 FTE.

## With Blitzy phase sizing and cycle arithmetic

Blitzy person-hours include only human decisions, integration, review, rework, evidence and governance. Autonomous build cycles consume elapsed time, not partner hours.

A ready task takes one lane for at least its scheduling weight times the provisional cycle length. Labor, review or a longer minimum can keep the lane occupied.

The customer decision wait is identical by step. Neither roadmap books it as delivery effort.

Swipe left for more columns, or focus the table with Tab and press Right Arrow.

| Phase | Scenario | Span from notice | Phase duration | Fixed hours | Scope-scaled hours | Person-hours | FTE | Milestones |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P1 Discovery and target design | low | Notice to proceed to 1.7 weeks | 1.7 weeks | ~150 | ~150 | ~300 | 5.6 | M-01 |
| P1 Discovery and target design | base | Notice to proceed to 4.3 weeks | 4.3 weeks | ~300 | ~150 | ~450 | 3.6 | M-01 |
| P1 Discovery and target design | high | Notice to proceed to 9.6 weeks | 9.6 weeks | ~400 | ~300 | ~700 | 2.9 | M-01 |
| P2 Salesforce foundation and lead conversion | low | 1.7 weeks to 9.1 weeks | 7.4 weeks | ~300 | ~1,200 | ~1,500 | 6.5 | M-02; M-03 |
| P2 Salesforce foundation and lead conversion | base | 4.3 weeks to 4.8 months | 3.8 months | ~450 | ~2,000 | ~2,450 | 5.2 | M-02; M-03 |
| P2 Salesforce foundation and lead conversion | high | 9.6 weeks to 16.9 months (Q6) | 14.7 months (Q5) | ~750 | ~3,700 | ~4,450 | 2.8 | M-02; M-03 |
| P3 Remaining CRM capability waves | low | 9.1 weeks to 6.4 months | 4.3 months | ~250 | ~4,200 | ~4,450 | 7.7 | M-04; M-05; M-06; M-07 |
| P3 Remaining CRM capability waves | base | 4.8 months to 19.0 months (Q7) | 14.2 months (Q5) | ~400 | ~7,950 | ~8,350 | 4.7 | M-04; M-05; M-06; M-07 |
| P3 Remaining CRM capability waves | high | 16.9 months (Q6) to 76.8 months (Q26) | 59.9 months (Q20) | ~600 | ~15,400 | ~16,000 | 2.4 | M-04; M-05; M-06; M-07 |
| P4 Sandbox rehearsal, acceptance and handoff | low | 3.9 weeks to 7.4 months | 6.5 months | ~350 | ~650 | ~1,000 | 1.1 | M-08; M-09 |
| P4 Sandbox rehearsal, acceptance and handoff | base | 10.0 weeks to 20.9 months (Q7) | 18.6 months (Q7) | ~550 | ~1,300 | ~1,850 | 0.8 | M-08; M-09 |
| P4 Sandbox rehearsal, acceptance and handoff | high | 7.7 months to 86.1 months (Q29) | 78.4 months (Q27) | ~750 | ~2,900 | ~3,650 | 0.4 | M-08; M-09 |

**M-09 effort range, planning estimate:** ~7,250 to ~24,800 person-hours (base ~13,100).

**M-03 effort range, planning estimate:** ~1,800 to ~5,150 person-hours (base ~2,900).

Swipe left for more columns, or focus the table with Tab and press Right Arrow.

| Phase | Scenario | Salesforce platform engineers hours / FTE | Data and integration engineers hours / FTE | Odoo CRM analysts hours / FTE | Parity and evidence engineers hours / FTE | Delivery and technical leads hours / FTE | Phase FTE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | low | ~50 / 1.0 | ~50 / 0.9 | ~100 / 1.9 | ~50 / 0.9 | ~50 / 0.9 | 5.6 |
| P2 | low | ~500 / 2.2 | ~350 / 1.5 | ~200 / 0.9 | ~300 / 1.3 | ~150 / 0.6 | 6.5 |
| P3 | low | ~1,400 / 2.4 | ~1,150 / 2.0 | ~750 / 1.3 | ~800 / 1.4 | ~350 / 0.6 | 7.7 |
| P4 | low | ~200 / 0.2 | ~300 / 0.3 | ~100 / 0.1 | ~250 / 0.3 | ~150 / 0.2 | 1.1 |
| P1 | base | ~100 / 0.8 | ~50 / 0.4 | ~150 / 1.2 | ~100 / 0.8 | ~50 / 0.4 | 3.6 |
| P2 | base | ~850 / 1.8 | ~550 / 1.2 | ~350 / 0.7 | ~500 / 1.1 | ~200 / 0.4 | 5.2 |
| P3 | base | ~2,600 / 1.5 | ~2,200 / 1.2 | ~1,400 / 0.8 | ~1,500 / 0.8 | ~650 / 0.4 | 4.7 |
| P4 | base | ~350 / 0.2 | ~550 / 0.2 | ~150 / 0.1 | ~500 / 0.2 | ~300 / 0.1 | 0.8 |
| P1 | high | ~150 / 0.6 | ~100 / 0.4 | ~250 / 1.1 | ~100 / 0.4 | ~100 / 0.4 | 2.9 |
| P2 | high | ~1,500 / 0.9 | ~1,000 / 0.6 | ~650 / 0.4 | ~900 / 0.6 | ~400 / 0.3 | 2.8 |
| P3 | high | ~4,950 / 0.8 | ~4,150 / 0.6 | ~2,700 / 0.4 | ~2,900 / 0.4 | ~1,300 / 0.2 | 2.4 |
| P4 | high | ~750 / 0.1 | ~1,100 / 0.1 | ~300 / 0.0 | ~950 / 0.1 | ~550 / 0.1 | 0.4 |

**Worked P1, base.** The minimum proof provision input is 88 hours. The rounded allocation is ~100 hours for provision and ~200 hours for governance and mobilization.

~300 fixed plus ~150 scope-scaled equals ~450 person-hours. At 4.3 weeks / 1.0 months and 125 productive hours per FTE-month, P1 averages 3.6 FTE.

### Dependency and staffing method

**Graph and waits.** Each `node_<step>_<id>` row names its predecessors and its weight or clock. `node_XC_*` denotes the reserved shared-work roster. A node becomes ready when all predecessors finish. Weighted nodes use the approach's sample task days in steps 1 to 3 and wave task days in steps 4 to 8, times the scenario weight. The shared, rehearsal and handoff nodes use their named minimum days. Mobilization has labor but no minimum clock. Customer waits and joins use no lane, book no labor and start immediately when ready. Each wait uses its named entry or exit clock; the combined step budget is not a timing operand.

Admission takes ready execution nodes in ledger row order, which preserves relative inventory order among ready wave modules. Each uses one lane in its step until its engineering, review and minimum clock all finish. The sample and wave limits come from the ledger; handoff and shared work have one lane each. All events at the same time complete before new admissions. No delivery capacity carries across intervals.

**Proof and sample.** Authorized proof provision, FSR-01 and FR-005 approvals, and all seven recorded Odoo form outcomes precede the sandbox comparison. SM-01 precedes difference classification and M-01 sign-off. Portfolio fit is not a proof or sample acceptance condition. P1 ends with M-01. After M-03, portfolio triage and fit use P3 staffing and supply the existing Wave 1 disposition gate. Step 2 requires the access decisions and evidence before access work. SM-02 accepts the 12 access checks; M-02 also requires BL-021, BL-022 and SM-03. The baseline schedules all first-pass checks as listed. SM-03 lists any permitted moves for an undecided rule or missing Odoo outcome. Each move transfers the funded baseline preparation and comparison to step 3. Step 3 handles the early FSR decisions first and requires an approved expectation and Odoo outcome before each comparison. Approved retirements replace comparisons only for retired rules. BL-024 follows SM-04 and SM-05; SM-06 closes M-03.

For an isolated deferral check, moving all 18 eligible comparisons transfers raw allocations of 81 and 45 hours to step 3, respectively. Without Blitzy: M-02 3.1 months; M-03 5.5 months; M-09 19.3 months (Q7). With Blitzy: M-02 12.2 weeks; M-03 4.8 months; M-09 21.0 months (Q7). Total labor does not change; each moved check still needs an approved deferral reason.

**Wave entry and interface transitions.** Each wave waits for the previous milestone and its entry approvals. Wave 2 starts only after customer authority and all three DEC-01 dispositions are recorded. The base funds decision work, not candidate implementation. P3 entry preparation produces candidate dossiers. The Wave 2 gate allowance funds entry records (40% at base), with the balance assigned to the closing packet before M-05. The inclusion sensitivity adds separate implementation paths in manifest order. Customer data stays in scope either way. Selected interim intake paths through BL-023 must work before M-04. Confirmed target channels replace their forwarding at M-07. Shared preparation starts at SM-02 on the reserved roster. After reviewed portfolio fit, record applicable dispositions, approved expectations and Odoo outcomes before shared delivery and comparison. M-08 entry joins M-07 and both shared branches. Stage and rehearse INT-04 through the existing bridge; reconcile ID links, role memberships and deltas before full rehearsal. Only M-08 closure accepts Salesforce reference and role membership authority and ends Odoo interim provision. After M-08, engineering triages and closes technical exceptions. Owners formally accept any remaining exceptions before entry clears. Then transfer instructions, verify the handoff, index criteria and submit the gate packet.

**Shared and handoff splits.** Early shared work takes skeleton setup and one quarter of consultation and path days at base. Post-fit prerequisites take the remaining consultation and one quarter of evidence labor and the remaining clock; delivery takes the balance. This reuses funded hours and the reserved roster. After M-08, technical closure takes triage plus 60% of the mixed closure/transfer allowance, in both labor and days. Post-entry transfer and verification take the balance. The split reserves more of the mixed allowance for closing issues than for handing over instructions; the owner wait carries no delivery labor.

**Labor allocation.** Evaluate `cell_*` terms by step and kind before rounding. The ledger's `Allocation:` rows name exact reservations and recipient groups. Subtract reservations from each step and kind, then distribute its residue among the named recipients in proportion to their base node weights. Holding these allocation weights fixed isolates elapsed-floor changes from changes in human effort. For each check, the approach's tier rate funds preparation and comparison; `parity_preparation_share` splits them. Proof preparation is its recorded Odoo outcome. Conditional routing of those hours follows the ledger and never duplicates a check.

**Service and dispatch.** At each event, serve review first: a node enters review after all its engineering roles finish. Its simultaneous role mix is its share of the normalized `review_role_*` points. In order of foreground before shared work, review-ready time and then ledger order, give each review the smallest remaining limit: shared aggregate cap, its roster's aggregate cap, or either set of role caps divided by their respective mix fractions. Deduct that rate and its role consumption before considering the next review. Shared work can use spare review capacity, including during customer waits.

After review, each roster shares every remaining role rate equally among its admitted nodes with unfinished hours for that role. If eligible role rates sum to more than the roster's remaining aggregate rate, scale all eligible rates proportionally first. Use constant rates until the earliest engineering-role balance, review balance or minimum or wait clock expires. Repeat with all ties handled at that event. This shares specialists without inventing per-node staffing caps or letting a late-arriving node jump a lane queue.

**Staffing.** Role ceilings and aggregate roster FTE multiply productive hours per working day to give service limits. Each node's five phase-role shares apply to its total fixed plus scope-scaled labor. Review uses the approach's review fraction of scope-scaled labor. Subtract its role-mixed review from each role's total to obtain engineering demand. These are staffed hours, not extra review effort. Average phase FTE uses displayed hours divided by (displayed phase months × productive hours per FTE-month); role tenths reconcile to the phase total. Average partner FTE uses displayed estate effort and the full displayed M-09 horizon. The active peak is the largest simultaneous sum of actual role hours per day divided by productive hours per day; use the first interval if tied. Capacity and availability remain provisional under OQ-45 through OQ-48.

**Replay trace.** In the ledger, `replay_node_<approach>_<node>` rows give all admitted baseline nodes, by scenario. A payload lists admission, engineering completion, review completion and final completion in working days; fixed and scope-scaled hours; five engineering-role hour amounts; then total review hours. The separators are ` | ` between groups and `; ` within a group. The `replay_intervals_<approach>_<scenario>_<batch>` rows hold consecutive half-open intervals in order. Each semicolon-separated interval is `start:end|step:platform:data:crm:parity:leads:review`, with another step group after `|` when both rosters work. Rates are hours per working day; `XC` denotes shared work. Idle intervals have no step group. Adjacent identical rate profiles are combined. The trace uses eight decimals to retain short intervals; source projections use unrounded arithmetic. Trace rows are outputs, not scheduling inputs.

### Range drivers and sensitivity

Each row changes one assumption from low to high with all other inputs at base. The pool sweep treats all five role ceilings as one proportional availability change. Each base role ceiling is multiplied by the override divided by the base aggregate. This represents more or less time from the same reviewer roster, with no change in review mix. The CRM-only sweep changes only the CRM ceiling. Hours and finishes are separate effects.

Swipe left for more columns, or focus the table with Tab and press Right Arrow.

| Approach | Assumption | M-09 finish | Change in M-09 hours | Low to high inputs | Input ID |
| --- | --- | --- | --- | --- | --- |
| Without Blitzy | Estate rule fit | 18.4 months (Q7) to 20.3 months (Q7) | +~2,400 | 2.5 to 6 | `i_estate_fit` |
| Without Blitzy | Estate acceptance evidence | 18.8 months (Q7) to 19.8 months (Q7) | +~2,300 | 2 to 5.2 | `i_estate_evidence` |
| Without Blitzy | Rule closeout | 19.0 months (Q7) to 19.6 months (Q7) | +~1,400 | 0.8 to 2.75 | `i_estate_build` |
| Without Blitzy | Custom implementation blocks | 19.1 months (Q7) to 19.6 months (Q7) | +~1,400 | 65 to 155 | `i_custom` |
| Without Blitzy | Wave task minimum | 18.6 months (Q7) to 21.9 months (Q8) | unchanged | 7 to 17 | `i_wave_task_days` |
| Without Blitzy | Sample task minimum | 18.1 months (Q7) to 20.7 months (Q7) | unchanged | 3 to 8 | `i_sample_task_days` |
| Without Blitzy | Review and rework share | 17.8 months (Q6) to 22.0 months (Q8) | unchanged | 0.15 to 0.3 | `i_review_share` |
| Without Blitzy | Delivery reviewer availability | 18.2 months (Q7) to 21.7 months (Q8) | unchanged | 26 to 16 | `i_review_hours_day` |
| Without Blitzy | CRM analyst reviewer availability | 19.2 months (Q7) to 22.7 months (Q8) | unchanged | 4 to 2 | `i_review_hours_day_role_3` |
| Without Blitzy | Productive hours per FTE-month | 18.8 months (Q7) to 19.6 months (Q7) | unchanged | 135 to 110 | `productive_hours` |
| Without Blitzy | Technical handoff minimum | 19.1 months (Q7) to 19.4 months (Q7) | unchanged | 7 to 18 | `i_handoff_days` |
| With Blitzy | Estate rule fit | 19.5 months (Q7) to 23.1 months (Q8) | +~2,000 | 1.4 to 4.4 | `b_estate_fit` |
| With Blitzy | Estate acceptance evidence | 20.2 months (Q7) to 22.2 months (Q8) | +~1,600 | 1.25 to 3.6 | `b_estate_evidence` |
| With Blitzy | Rule closeout | 20.6 months (Q7) to 21.6 months (Q8) | +~800 | 0.5 to 1.7 | `b_estate_build` |
| With Blitzy | Custom implementation blocks | 20.6 months (Q7) to 21.5 months (Q8) | +~800 | 30 to 84 | `b_custom` |
| With Blitzy | Wave task minimum | 20.8 months (Q7) to 21.2 months (Q8) | unchanged | 3 to 9 | `b_wave_task_days` |
| With Blitzy | Sample task minimum | 20.8 months (Q7) to 21.8 months (Q8) | unchanged | 1.8 to 5 | `b_sample_task_days` |
| With Blitzy | Review and rework share | 18.2 months (Q7) to 24.7 months (Q9) | unchanged | 0.26 to 0.48 | `b_review_share` |
| With Blitzy | Delivery reviewer availability | 18.0 months (Q6) to 26.3 months (Q9) | unchanged | 27 to 14 | `b_review_hours_day` |
| With Blitzy | CRM analyst reviewer availability | 18.7 months (Q7) to 34.1 months (Q12) | unchanged | 3 to 1 | `b_review_hours_day_role_3` |
| With Blitzy | Productive hours per FTE-month | 20.6 months (Q7) to 21.6 months (Q8) | unchanged | 135 to 110 | `productive_hours` |
| With Blitzy | Technical handoff minimum | 20.9 months (Q7) to 21.1 months (Q8) | unchanged | 5 to 15 | `b_handoff_days` |
| Without Blitzy | Shared early preparation share | 19.2 months (Q7) to 19.2 months (Q7) | unchanged | 20% to 35% | `xc_early_share` |
| Without Blitzy | Shared post-fit prerequisites share | 19.2 months (Q7) to 19.2 months (Q7) | unchanged | 15% to 35% | `xc_prerequisite_share` |
| Without Blitzy | Wave 2 entry packet share | 19.2 months (Q7) to 19.2 months (Q7) | unchanged | 25% to 60% | `wave2_entry_governance_share` |
| Without Blitzy | Wave 2 standard bundles, no directories | 19.2 months (Q7) to 19.2 months (Q7) | +~100 | 3 to 7 | `w2_decl` |
| Without Blitzy | Technical exception-closure share of mixed handoff work | 19.2 months (Q7) to 19.2 months (Q7) | unchanged | 35% to 75% | `handoff_exception_share` |
| With Blitzy | Shared early preparation share | 20.9 months (Q7) to 20.9 months (Q7) | unchanged | 20% to 35% | `xc_early_share` |
| With Blitzy | Shared post-fit prerequisites share | 20.9 months (Q7) to 20.9 months (Q7) | unchanged | 15% to 35% | `xc_prerequisite_share` |
| With Blitzy | Wave 2 entry packet share | 20.9 months (Q7) to 20.9 months (Q7) | unchanged | 25% to 60% | `wave2_entry_governance_share` |
| With Blitzy | Wave 2 standard bundles, no directories | 20.9 months (Q7) to 21.0 months (Q7) | unchanged | 3 to 7 | `w2_decl` |
| With Blitzy | Technical exception-closure share of mixed handoff work | 20.9 months (Q7) to 20.9 months (Q7) | unchanged | 35% to 75% | `handoff_exception_share` |

Pending `contacts`, `website_partnership` and `website_customer` carry decision effort only under DEC-01. Customer data remains in scope regardless.

INT-07 and INT-08 also carry decision effort only. M-03 requires accepted evidence if retained, or an approved retirement, never presumed approval.

| Conditional input | Approach | Incremental estimate and finishes (low / base / high rates) |
| --- | --- | --- |
| DEC-01 includes all three candidates in migration | Without Blitzy | +~600 hours; M-03 5.4 months; M-09 20.6 months (Q7) / +~1,050 hours; M-03 5.4 months; M-09 20.7 months (Q7) / +~1,800 hours; M-03 5.4 months; M-09 20.9 months (Q7) |
| DEC-01 includes all three candidates in migration | With Blitzy | +~350 hours; M-03 4.8 months; M-09 21.6 months (Q8) / +~650 hours; M-03 4.8 months; M-09 22.1 months (Q8) / +~1,100 hours; M-03 4.8 months; M-09 22.8 months (Q8) |
| INT-07 and INT-08 are both retained | Without Blitzy | +~250 hours; M-03 5.5 months; M-09 19.3 months (Q7) / +~400 hours; M-03 5.6 months; M-09 19.5 months (Q7) / +~700 hours; M-03 5.9 months; M-09 19.7 months (Q7) |
| INT-07 and INT-08 are both retained | With Blitzy | +~150 hours; M-03 5.0 months; M-09 21.1 months (Q8) / +~250 hours; M-03 5.1 months; M-09 21.3 months (Q8) / +~450 hours; M-03 5.4 months; M-09 21.6 months (Q8) |

**Intake use sensitivity (OQ-21 and OQ-28).** The baseline allows all seven types provisionally. If Surveys, Inbound mail gateway and Spreadsheet import are not used, keep INT-09 to INT-12 only. Remove the other three interim and target paths from the M-04 and M-07 joins. M-07 entry still confirms channels in use.

- **Without Blitzy:** 288 fewer raw hours (~300 fewer displayed M-09 hours); M-04 11.1 months to 10.9 months; M-07 16.8 months (Q6) to 16.5 months (Q6); M-09 19.2 months (Q7) to 18.8 months (Q7).
- **With Blitzy:** 171 fewer raw hours (~200 fewer displayed M-09 hours); M-04 12.2 months (Q5) to 12.1 months (Q5); M-07 19.0 months (Q7) to 18.7 months (Q7); M-09 20.9 months (Q7) to 20.7 months (Q7).

Conditional comparisons keep the other inputs at base and add approved-scope work to its dependency paths. Actual scope or additional dependencies require replanning.

### Targets beside the model

Discovery and planning maps approximately to P1 because that phase includes the proof. Implementation runs from M-01 through M-09.

Staffing compares average delivery-team FTE across the full elapsed horizon. Ratios and differences describe modeled planning estimates, not measured savings.

| Scenario | Metric | Planning target | Modeled result | Gap from target |
| --- | --- | --- | --- | --- |
| low | P1 elapsed, Without / With | 5× | 1.29× | 3.71× below |
| low | P2 to P4 elapsed, Without / With | 5× | 1.16× | 3.84× below |
| low | Average staffing, With / Without | 0.25 | 0.67 | 0.42 above |
| base | P1 elapsed, Without / With | 5× | 1.12× | 3.88× below |
| base | P2 to P4 elapsed, Without / With | 5× | 0.91× | 4.09× below |
| base | Average staffing, With / Without | 0.25 | 0.55 | 0.30 above |
| high | P1 elapsed, Without / With | 5× | 1.08× | 3.92× below |
| high | P2 to P4 elapsed, Without / With | 5× | 0.61× | 4.39× below |
| high | Average staffing, With / Without | 0.25 | 0.39 | 0.14 above |

With Blitzy reaches M-03 later in the high scenario. At M-09 it finishes earlier in low and later in base and high. No scenario reaches a planning target.

### Modeled labor differences

Each difference uses displayed hours: Without Blitzy less With Blitzy. The percentage divides by the Without Blitzy hours shown. M-03 adds P1 and P2; M-09 adds all four phases. No result is a measured saving.

| Scope | Without low / base / high | With low / base / high | Low difference | Base difference | High difference |
| --- | ---: | ---: | ---: | ---: | ---: |
| P1 | ~450 / ~650 / ~1,000 | ~300 / ~450 / ~700 | ~150 (33.3%) | ~200 (30.8%) | ~300 (30.0%) |
| P2 | ~2,650 / ~4,350 / ~7,400 | ~1,500 / ~2,450 / ~4,450 | ~1,150 (43.4%) | ~1,900 (43.7%) | ~2,950 (39.9%) |
| P3 | ~7,850 / ~13,800 / ~25,100 | ~4,450 / ~8,350 / ~16,000 | ~3,400 (43.3%) | ~5,450 (39.5%) | ~9,100 (36.3%) |
| P4 | ~1,650 / ~3,000 / ~5,700 | ~1,000 / ~1,850 / ~3,650 | ~650 (39.4%) | ~1,150 (38.3%) | ~2,050 (36.0%) |
| M-03 | ~3,100 / ~5,000 / ~8,400 | ~1,800 / ~2,900 / ~5,150 | ~1,300 (41.9%) | ~2,100 (42.0%) | ~3,250 (38.7%) |
| M-09 | ~12,600 / ~21,800 / ~39,200 | ~7,250 / ~13,100 / ~24,800 | ~5,350 (42.5%) | ~8,700 (39.9%) | ~14,400 (36.7%) |

### Reasonableness check

The Large traditional migration reference lists 12 to 16 weeks of discovery, 12 to 18 months of implementation and 34,500 to 57,000 partner person-hours.

It covers wider scope with no sandbox-only split. Its reported implementation window does not establish a floor, ceiling or validation for either modeled sandbox finish. No like-for-like comparison is available, and none of these figures calibrates an estimate.

The Project Guide estimates 492 hours complete and 24 hours remaining for producing the Blueprint documentation. Neither figure enters the migration estimate.

## Milestone finishes under each approach

Finishes are planning estimates from notice to proceed. Sequence steps are ordinal. The shared exit criteria are preserved in [the finish register](data/milestone-finishes.csv).

| Milestone | Step | Finish basis | Without low / base / high | With low / base / high |
| --- | --- | --- | --- | --- |
| M-01 | 1 | Authorized proof provision, seven Odoo form outcomes and FSR-01 / FR-005 approvals precede PC-001; after SM-01, classify differences and accept the proof. | 2.2 weeks / 4.8 weeks / 10.4 weeks | 1.7 weeks / 4.3 weeks / 9.6 weeks |
| M-02 | 2 | Accept all 12 access checks at SM-02 and require BL-021, BL-022 and SM-03 evidence or listed eligible moves before first-pass closure. | 6.5 weeks / 3.2 months / 7.5 months | 5.6 weeks / 12.2 weeks / 8.5 months |
| **M-03** | 3 | After M-02, close applicable decisions, approve expectations and record Odoo outcomes before comparisons. SM-04 and SM-05 precede BL-024 and SM-06. | **10.4 weeks / 5.4 months / 13.6 months (Q5)** | **9.1 weeks / 4.8 months / 16.9 months (Q6)** |
| M-04 | 4 | After M-03, fund P3 triage and fit dossiers for disposition approval; reconcile leads, opportunities and selected interim intake forwarding over BL-023. | 4.7 months / 11.1 months / 30.5 months (Q11) | 4.3 months / 12.2 months (Q5) / 47.1 months (Q16) |
| M-05 | 5 | After M-04, resolve customer authority and all three DEC-01 dispositions before Wave 2 starts. Reconcile customers and partner access, complete the funded closing packet, then obtain acceptance. | 5.6 months / 12.9 months (Q5) / 36.3 months (Q13) | 4.9 months / 14.3 months (Q5) / 55.5 months (Q19) |
| M-06 | 6 | After M-05 and approval of the retained quoting boundary, accept the quotation handoff. | 6.1 months / 13.9 months (Q5) / 39.8 months (Q14) | 5.4 months / 15.5 months (Q6) / 61.3 months (Q21) |
| M-07 | 7 | After M-06, confirm channels in use at entry; accept each confirmed target interface and end its interim forwarding. | 7.3 months / 16.8 months (Q6) / 49.1 months (Q17) | 6.4 months / 19.0 months (Q7) / 76.8 months (Q26) |
| M-08 | 8 | Join M-07 and both shared branches. Stage and rehearse INT-04 and reconcile links, memberships and deltas over BL-023 before full rehearsal. M-08 closure accepts Salesforce reference and role membership authority and ends interim mode. | 8.0 months / 18.1 months (Q7) / 51.8 months (Q18) | 7.0 months / 20.0 months (Q7) / 83.9 months (Q28) |
| **M-09** | 9 | After M-08, triage and close technical exceptions. Owners formally accept any remaining exceptions before entry clears. Transfer instructions, verify handoff, index criteria and submit the gate packet before sandbox acceptance. | **8.6 months / 19.2 months (Q7) / 53.9 months (Q18)** | **7.4 months / 20.9 months (Q7) / 86.1 months (Q29)** |
| SM-01 | 1 | Record the seven PC-001 Salesforce outcomes and compare them to the seven recorded Odoo form outcomes after approvals and readiness. | 1.7 weeks / 3.5 weeks / 8.7 weeks | 1.3 weeks / 3.5 weeks / 7.8 weeks |
| SM-02 | 2 | After FSR-02 to FSR-04 decisions and Odoo evidence, accept all 12 access checks; release early shared preparation. | 4.3 weeks / 10.4 weeks / 6.0 months | 3.9 weeks / 10.0 weeks / 7.7 months |
| SM-03 | 2 | Record all 18 non-access first-pass comparisons in the baseline; list any eligible checks moved for undecided rules or missing Odoo outcomes. | 6.1 weeks / 3.0 months / 7.2 months | 5.2 weeks / 11.3 weeks / 8.2 months |
| SM-04 | 3 | Close exception, partner and applicable route cases, including any moved checks; unretained rules require approved retirement. | 9.6 weeks / 5.0 months / 12.8 months (Q5) | 8.3 weeks / 4.5 months / 16.1 months (Q6) |
| SM-05 | 3 | Reconcile sample data and bridge exchanges after BL-023 and write-back evidence. | 8.7 weeks / 4.2 months / 10.1 months | 7.8 weeks / 3.8 months / 12.4 months (Q5) |
| SM-06 | 3 | Accept full sample evidence under BL-024 after SM-04 and SM-05; this sign-off closes M-03. | 10.4 weeks / 5.4 months / 13.6 months (Q5) | 9.1 weeks / 4.8 months / 16.9 months (Q6) |

### Active staffing peaks

Average partner FTE includes waits. Active peak FTE is the simultaneous total at the busiest staffed interval. Role tenths are rounded independently in this peak table.

Swipe left for more columns, or focus the table with Tab and press Right Arrow.

| Approach | Scenario | Average FTE | Peak FTE | Active work at peak | Platform | Data | CRM | Parity | Leads | Review hours/day at peak / cap |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Without Blitzy | low | 10.9 | 41.0 | step 4 + cross-cutting | 13.0 | 10.0 | 7.0 | 7.0 | 4.0 | 0.0 / 26.0 |
| Without Blitzy | base | 9.1 | 36.0 | step 4 + cross-cutting | 11.0 | 9.0 | 6.0 | 6.0 | 4.0 | 0.0 / 21.0 |
| Without Blitzy | high | 6.6 | 30.0 | step 4 + cross-cutting | 10.0 | 7.0 | 5.0 | 5.0 | 3.0 | 0.0 / 16.0 |
| With Blitzy | low | 7.3 | 29.0 | step 4 + cross-cutting | 8.0 | 7.0 | 5.0 | 6.0 | 3.0 | 0.0 / 27.0 |
| With Blitzy | base | 5.0 | 24.0 | step 4 + cross-cutting | 7.0 | 6.0 | 3.0 | 5.0 | 3.0 | 0.0 / 20.0 |
| With Blitzy | high | 2.6 | 19.0 | step 5 + cross-cutting | 5.0 | 5.0 | 2.5 | 5.0 | 1.5 | 0.0 / 14.0 |

### Base staffing windows

Hours are raw allocation inputs. Active working days count only intervals with positive delivery labor. Average FTE includes waits; active peak FTE is the largest staffed demand in that individual window. Peaks in different windows need not coincide.

| Approach | Window | Start | Finish | Active working days | Allocated hours (raw) | Average FTE | Active peak FTE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Without Blitzy | 1 | Notice to proceed | 4.8 weeks | 11.1 | 671.7 | 5.1 | 15.0 |
| Without Blitzy | 2 | 4.8 weeks | 3.2 months | 28.1 | 2163.7 | 8.0 | 21.0 |
| Without Blitzy | 3 | 3.2 months | 5.4 months | 28.7 | 2205.2 | 8.3 | 21.0 |
| Without Blitzy | 4 | 5.4 months | 11.1 months | 108.1 | 7088.8 | 9.9 | 29.0 |
| Without Blitzy | 5 | 11.1 months | 12.9 months (Q5) | 24.5 | 1775.9 | 8.1 | 29.0 |
| Without Blitzy | 6 | 12.9 months (Q5) | 13.9 months (Q5) | 16.3 | 1193.7 | 8.9 | 29.0 |
| Without Blitzy | 7 | 13.9 months (Q5) | 16.8 months (Q6) | 47.4 | 3774.5 | 10.5 | 29.0 |
| Without Blitzy | 8 | 16.8 months (Q6) | 18.1 months (Q7) | 12.0 | 420.0 | 2.6 | 8.0 |
| Without Blitzy | 9 | 18.1 months (Q7) | 19.2 months (Q7) | 13.5 | 478.0 | 3.7 | 8.0 |
| Without Blitzy | Cross-cutting | 10.4 weeks | 13.0 months (Q5) | 93.6 | 2090.7 | 1.6 | 7.0 |
| With Blitzy | 1 | Notice to proceed | 4.3 weeks | 14.4 | 408.4 | 3.3 | 9.0 |
| With Blitzy | 2 | 4.3 weeks | 12.2 weeks | 29.2 | 1210.3 | 5.4 | 13.0 |
| With Blitzy | 3 | 12.2 weeks | 4.8 months | 33.3 | 1241.2 | 5.0 | 13.0 |
| With Blitzy | 4 | 4.8 months | 12.2 months (Q5) | 149.5 | 4404.2 | 4.7 | 19.0 |
| With Blitzy | 5 | 12.2 months (Q5) | 14.3 months (Q5) | 32.1 | 1045.3 | 4.1 | 19.0 |
| With Blitzy | 6 | 14.3 months (Q5) | 15.5 months (Q6) | 21.1 | 700.4 | 4.3 | 19.0 |
| With Blitzy | 7 | 15.5 months (Q6) | 19.0 months (Q7) | 63.5 | 2216.8 | 5.1 | 19.0 |
| With Blitzy | 8 | 19.0 months (Q7) | 20.0 months (Q7) | 10.8 | 278.0 | 2.2 | 7.0 |
| With Blitzy | 9 | 20.0 months (Q7) | 20.9 months (Q7) | 12.6 | 328.6 | 2.8 | 7.0 |
| With Blitzy | Cross-cutting | 10.0 weeks | 14.5 months (Q5) | 79.8 | 1265.9 | 0.8 | 5.0 |

## Workstream hours behind the person-hours table

Totals sum the rounded phase-and-kind cells from [workstream hours](data/workstream-hours.csv). Each cell names its benchmark formula. These are delivery-team person-hours only.

| Workstream | Coverage | Without low / base / high | With low / base / high |
| --- | --- | --- | --- |
| proof slice | Minimum sandbox proof and single-match behavior; excludes reusable setup and test execution. | ~200 / ~300 / ~400 | ~100 / ~150 / ~300 |
| sample first pass | Access and conversion foundation and first-pass behavior; not interfaces or loads. | ~1,000 / ~1,550 / ~2,500 | ~500 / ~850 / ~1,500 |
| sample remainder | Sample exceptions and reusable bridge base; not per-interface contracts or parity checks. | ~600 / ~1,050 / ~1,900 | ~300 / ~550 / ~1,050 |
| wave 1 | Lead and opportunity fit and build; excludes separate interface, parity and load work. | ~1,850 / ~3,250 / ~5,700 | ~1,000 / ~1,950 / ~3,650 |
| wave 2 | Customer and partner fit and build; three candidates are decision-only. | ~850 / ~1,400 / ~2,600 | ~450 / ~800 / ~1,600 |
| wave 3 | Quoting and connected behavior; excludes retained quoting implementation. | ~400 / ~750 / ~1,550 | ~200 / ~400 / ~900 |
| wave 4 | Confirmed integration domain behavior; interface contracts and adaptations are separately sized. | ~1,600 / ~2,750 / ~4,750 | ~850 / ~1,600 / ~2,900 |
| cross-cutting shared data and access | Shared data and access configuration and automation; excludes data tooling and separate verification. | ~950 / ~1,600 / ~2,900 | ~500 / ~950 / ~1,850 |
| interfaces | Contracts, adapters and temporary dependency handling; no repeated behavior work. | ~1,300 / ~2,050 / ~3,400 | ~800 / ~1,250 / ~2,100 |
| recording and expert input | Consultation and evidence coordination; not rule analysis or check execution. | ~250 / ~550 / ~1,350 | ~200 / ~400 / ~1,000 |
| technical governance | Mobilization, gate packets and handoff; customer decision time excluded. | ~650 / ~1,050 / ~1,600 | ~500 / ~800 / ~1,150 |
| automated parity review | Reusable harness, recorded comparisons and handoff indexing; not build or load tooling. | ~2,000 / ~3,250 / ~5,100 | ~1,300 / ~2,050 / ~3,400 |
| data tooling | Mapping, loads, rehearsal and reconciliation tools; not adapter or access implementation. | ~950 / ~2,250 / ~5,450 | ~550 / ~1,350 / ~3,400 |
| **M-09 total** | Add all distinct workstreams | ~12,600 / ~21,800 / ~39,200 | ~7,250 / ~13,100 / ~24,800 |

## First project's slice and pod arithmetic

The first project is the full lead-to-opportunity sample and reusable runtime through M-03. It includes proof-scope discovery in P1 and the remaining sample in P2. Estate triage and fit belong to P3.

M-01 is only the proposed proof. The minimum BL-001 provision is a provisional fixed input, separate from the reusable environment and runtime.

| Minimum proof provision input (raw hours) | Low | Base | High |
| --- | --- | --- | --- |
| Without Blitzy | 100 | 150 | 225 |
| With Blitzy | 60 | 88 | 140 |


| First project through M-03 | Low | Base | High |
| --- | --- | --- | --- |
| Salesforce platform engineers | ~550 | ~950 | ~1,650 |
| Data and integration engineers | ~400 | ~600 | ~1,100 |
| Odoo CRM analysts | ~300 | ~500 | ~900 |
| Parity and evidence engineers | ~350 | ~600 | ~1,000 |
| Delivery and technical leads | ~200 | ~250 | ~500 |
| **With Blitzy total** | ~1,800 | ~2,900 | ~5,150 |
| **Without Blitzy same-scope total** | ~3,100 | ~5,000 | ~8,400 |
| **Modeled difference** | ~1,300 (41.9%) | ~2,100 (42.0%) | ~3,250 (38.7%) |

The first-5% allocation is to be verified (OQ-25). It needs approved package sizes, validated provision effort and an agreed denominator.

## Arithmetic check results

[Arithmetic checks](data/arithmetic-check.csv) distinguish missing inputs from mismatches. The checks reconcile modeled operands with Document 5 and its two milestone figures.

| Check | Expected | Actual | Result | Note |
| --- | --- | --- | --- | --- |
| Every size figure in the four sections equals the repository's counts | Reconcile sizes against pinned records and source publication | Estate 31,745 / 525; sample add-ons 20,099 / 197; cited boundary 935 / 15; 26 add-ons; 730 rules; 47 sample rules; 24 backlog items; 11.5M / 40,258 reported | FAIL | Partly run: Pinned records reconcile 26 estate manifests, 29 internal links, 730 rules and every per-wave rule and access count; the documented file and line boundaries remain distinct. Model, field and relationship inventory is missing (OQ-35). |
| Each phase's hours equal fixed hours plus slices times rate, with one rate per approach | Benchmark fixed-plus-slice arithmetic when measured | Work-breakdown fixed and scope-scaled estimates are populated instead | FAIL | Not run: PC-001 boundaries and same-scope benchmark hours per slice are missing (OQ-38). |
| No fixed hours and no Without Blitzy span differ from the phase basis | Compare actual phase basis if supplied | Provisional fixed hours and dependency-based spans only | FAIL | Not run: No approved sandbox-only phase basis, overlaps or fixed hours were supplied (OQ-45). |
| Phase rows sum to their Total, and workstream hours sum to the same totals | Phase, workstream and Markdown hours reconcile by approach and scenario | Without 12,600 / 21,800 / 39,200; With 7,250 / 13,100 / 24,800 | PASS | Compared 204 rounded workstream values and all phase sums in six approach/scenario pairs. |
| The pod total equals P1 plus P2 With Blitzy | Five pod roles add to P1 plus P2 With Blitzy in each scenario | 1,800 / 2,900 / 5,150 person-hours | PASS | The pod equals P1 plus P2. Base role hours: 950, 600, 500, 600, 250. |
| FTE counts match hours, or no FTE count appears when staffing is not given | 24 phase and 120 role FTE values agree across the CSV and both publications; role values add to the phase quotient. | 24 phase FTE and 120 role FTE values match the CSV and published tables | PASS | Compared the basis table and both forms of Document 5. Role tenths sum to each displayed phase FTE and the phase quotient follows the shown hours and capacity. |
| The three stage durations sum to the benchmark days | Sum recorded PC-001 stage and total days | No benchmark calendar record | FAIL | Not run: Analysis, implementation, verification and total calendar days are missing (OQ-38). |
| Every saving equals its difference, and percentages match the rounded figures | Verify modeled and matched benchmark differences and percentages | Modeled phase, milestone and total differences only | FAIL | Partly run: Modeled differences and percentages use the displayed operands. Matched benchmark effort and calendar records are missing (OQ-38). |
| Milestone finishes rise in step order, sit inside their phases and match across catalog, chart and comparison | All 45 basis rows preserve gate order and agree with catalog and figure sources | 90 scenario finishes in gate order and in phase | PASS | All 45 basis rows match the replay; the nine program milestone catalog and comparison rows match the refreshed figures and tagged PDF. |
| Scenario order | Low <= base <= high for modeled horizon and phase hours and milestone finishes | Both approaches preserve scenario ordering | PASS | Compared all phase totals and milestone finishes inside each approach; scenarios are not confidence intervals. |
| Approach and scenario workstream totals | Phase total equals all rounded workstream cells | Six independent total comparisons agree | PASS | Compared each approach and scenario separately. |
| Fixed and scope-scaled split | Each phase and its workstream effort kinds reconcile | 24 fixed and scope-scaled phase splits | PASS | Grouped worksheet cells by phase and effort kind. |
| Role hours against phase hours | Role hours sum to phase hours, and P1 plus P2 role totals form the pod | 120 phase role-hour allocations | PASS | Role allocations use 50-hour units. Each phase and all five pod groups add up. |
| FTE from hours, months and capacity | Phase and average FTE follow displayed effort, span and productive capacity; active peaks stay within both rosters and one shared review pool | 24 phase FTE, 120 additive role FTE and six active peaks; base peaks 36.0 Without Blitzy and 24.0 With Blitzy | PASS | Integrated 6,183 staffed or idle intervals; no role, roster or reviewer ceiling was exceeded. Exported role tenths sum to each phase FTE. |
| Finish dependencies and overlaps | P1 ends at M-01; P3 estate fit follows M-03; waves are sequential; shared work runs from SM-02 and joins before M-08 | 90 milestone finishes and 1,692 node timings respect the corrected graph | PASS | Verified reviewed fit and XC prerequisites, Wave 2 closing, owner exception entry and foreground/shared ordering. |
| Independence from target ratios | Targets and wider references are not calendar or effort operands | Only measured or scope operands and provisional planning assumptions feed the replay | PASS | Targets are applied only after independent schedules and staffing are calculated. |
| Modeled differences, comparison targets and cross-form numeric cells | Replay outcomes agree with the source tables and chart labels; base and sensitivity arithmetic use the same rules | Six baseline runs, nine target comparisons, 452 isolated approach/input pairs and 16 conditional cases | PASS | Published phase and workstream hours, modeled differences, staffing, finishes, pod and selected sensitivity results match the underlying replay. |
| Rendered figure and PDF publication agreement | Agreement of the two milestone figures and printed schedule values with their sources | Two milestone figures and the tagged PDF match the published schedule | PASS | The figure labels and captions match their sources. All 537 printable Markdown table rows reconcile with the tagged PDF. |

## Questions for human judgment

Approvals belong to the customer evidence owners. No provisional value grants approval, verifies the proof or changes the domain order.

The Implementation plan names the decision owner of each DEC and OQ item. Other roles listed here supply input.

| Decision or missing input | Who decides or supplies it | Effect on effort or finish |
| --- | --- | --- |
| DEC-01; OQ-17, OQ-18, OQ-34: installed, custom or licensed add-ons; three candidate module dispositions | Sales Operations Manager; CRM System Administrator | Changes build and test scope or holds M-05. Candidate inclusion is a separate sensitivity. |
| DEC-02; OQ-19: retained-system boundaries and interim authority | Sales Order Process Owner; Integration Owner | Changes adapter and reconciliation effort. Quoting boundary approval gates M-06. |
| DEC-03; OQ-37: target differences and standard/custom fit | Catalog decision owners; Salesforce platform owner | Changes configuration, custom build and approved retirement obligations. |
| DEC-04; OQ-20, OQ-35, OQ-36: model, field and relationship inventory; scope, volumes, history, quality and load windows | CRM System Administrator; Customer Data Steward | Changes mapping and repeating loads. Full data rehearsal and reconciliation gate M-08. |
| DEC-05; FSR-19 / OQ-15 and FSR-20 / OQ-16: INT-07 and INT-08 retention | Sales Operations Manager | M-03 requires accepted checks or approved retirement. If retained, the interim Odoo providers serve through M-04. |
| DEC-05; OQ-21 and OQ-28: channel use and provider readiness | Integration Owner; Marketing Operations Manager | Channel and provider decisions determine contract scope. M-07 requires accepted evidence for the confirmed channels. |
| DEC-06; OQ-26, OQ-33: approved PC-001 expectations and recorded Odoo baselines; equivalent company and access roles | Sales Operations Manager; Security and Access Owner | Blocks M-01 entry and access acceptance. Sign-off owners still approve outcomes and exceptions through M-09. |
| OQ-44: authorized Salesforce sandbox, equivalent role fixtures and controlled sample data | Salesforce platform owner; Security and Access Owner; Customer Data Steward | Blocks proof readiness and validates what provisioning must include. |
| OQ-25: provision evidence and first-5% allocation | Sales Operations Manager; Engineering leads | Validates the BL-001 provision and approved package-size denominator. Changes proof effort or approved proof scope. |
| OQ-38: exact PC-001 file and line boundary | Transformation lead; Integrator engineering lead | Establishes the proof line count, the denominator for both slice-equivalent calculations. Rule citations do not define this boundary. |
| OQ-38: comparable first-project and remaining-estate implementation file and line boundaries and common counting method | Transformation lead; Integrator engineering lead | Supplies the two slice-equivalent numerators. Neither the three-add-on count nor the cited rule lines is an implementation boundary. |
| OQ-38: recorded analysis, implementation and verification times, total calendar time, and both workflows’ human hours including review and rework | Transformation lead; Integrator engineering lead | Supports empirical throughput, benchmark-based phase sizing and measured savings. No benchmark figure feeds the work-breakdown estimates. |
| OQ-43: target implementation repository and branch | Salesforce repository owner | Establishes target entry and reproducible handoff. The documentation branch is not the target. |
| OQ-45: sandbox-only integrator phase spans and allowed overlaps; fixed and closing effort by approach | Delivery planning lead; Both engineering leads | Validates start-to-finish spans, delivery caps, fixed hours and closing effort. Gates stay unchanged. |
| OQ-46: parallel Blitzy capacity and provisional autonomous cycle lengths | Transformation lead | Changes the longest path through ready sample and wave tasks. No empirical sequence step length is available. |
| OQ-47: delivery-team availability for technical review and rework | Delivery planning lead | Review capacity changes the queue length. Customer decision owners supply gate availability separately; their effort does not count as delivery-team labor. |
| OQ-48: productive hours per FTE-month | Engineering resource manager | Changes feasible throughput and the FTE calculated for the same effort. |
| OQ-39: approved domain order | Sales Operations Manager | Only the customer can change the order. Until then, modeled finishes follow the delivered gates. |
