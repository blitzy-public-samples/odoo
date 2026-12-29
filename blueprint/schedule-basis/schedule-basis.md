# Schedule basis

## Benchmark inputs

Both approaches start at notice to proceed with the delivered Blueprint in hand. The same CRM capabilities, data, interfaces and access behavior reach sandbox acceptance and handoff.

Work includes analysis, fit-gap, Salesforce configuration and custom work, interface adaptation, data tooling and parity evidence. Production deployment, live cutover and hypercare are excluded.

Definitions, dispositions, gates and ownership remain with the delivered plans. Target design supplies the interface and configuration boundary. Requirements and acceptance supplies the evidence obligations.

### Footprint and sample

The reported Odoo 20.0 footprint at `ee8c13e` is 11.5M code lines across 40,258 files. About 9.54M lines are PO translation catalog entries.

That counter excludes documentation, tests and generated directories. It is context only, not a multiplier or a denominator.

CRM source is pinned at `e1c0e2abafef1ad03132db04037ac8a2d5bbd214`. The inventory baseline has 26 add-ons, 29 declared links and 730 current rules across 11 capabilities.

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
| Measured | cloc baseline and catalog citation boundary |
| Reported | Odoo repository footprint |
| Planning assumption | Productive hours per FTE-month and parallel lanes |
| Planning estimate | Phase hours, staffing and milestone finishes |
| Target scenario | Elapsed and average partner staffing targets |
| Reference | Large comparison and Project Guide documentation effort |
| Scope | Blueprint work items, evidence obligations and gates |
| To be verified | Exact PC-001 boundary, target branch or measured throughput |

## Slice-equivalent arithmetic

When comparable boundaries exist, divide first-project lines by proof-slice lines and round up. Subtract first-project lines from estate lines and divide and round up separately.

For bounds, divide by the upper proof boundary for the lowest equivalent count and by its lower boundary for the highest count.

Comparable first-project and proof boundaries are missing. The broader add-on count and cited evidence lines cannot substitute for implementation boundaries or measured throughput.

Slice equivalents, benchmark hours per slice, translation hours and empirical savings stay to be verified. The roadmaps use scoped work instead.

## Without Blitzy phase sizing

The integrator already uses static-analysis scripts, general-purpose language models and developer copilots. Its assumptions cover delivery work by people, with ordinary tool support.

Fixed effort covers readiness, environments, runtime setup, governance and closing. Scope-scaled effort covers rules, relative points, requirements, module assembly, interfaces and acceptance evidence.

Source triage and fit decisions for later waves stay in P1. Their build, contract adaptation, rehearsal and acceptance effort stays with the later phase.

Each cell rounds first: nearest 50 below 10,000 hours and nearest 100 from 10,000 hours. Add printed cells, not unrounded inputs. Sums are not rounded again.

The scenarios use complete assumption sets, not statistical bounds. Adding lows or highs assumes all corresponding drivers move together.

Low assumes simpler fits, fewer rehearsal cycles and ready reviewers. High allows harder fits, more reconciliation, leaner available capacity and longer approvals.


| Phase | Scenario | Months from notice | Phase duration | Fixed hours | Scope-scaled hours | Person-hours | FTE | Milestones |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P1 Discovery and target design | low | 0.0 to 1.3 | 1.3 months (5.6 weeks) | ~250 | ~2,300 | ~2,550 | 14.5 | M-01 |
| P1 Discovery and target design | base | 0.0 to 2.3 | 2.3 months (10.0 weeks) | ~400 | ~3,450 | ~3,850 | 13.4 | M-01 |
| P1 Discovery and target design | high | 0.0 to 5.2 | 5.2 months | ~650 | ~5,300 | ~5,950 | 10.4 | M-01 |
| P2 Salesforce foundation and lead conversion | low | 1.3 to 3.0 | 1.7 months (7.4 weeks) | ~450 | ~2,200 | ~2,650 | 11.5 | M-02; M-03 |
| P2 Salesforce foundation and lead conversion | base | 2.3 to 5.4 | 3.1 months | ~700 | ~3,650 | ~4,350 | 11.2 | M-02; M-03 |
| P2 Salesforce foundation and lead conversion | high | 5.2 to 12.0 (Q4) | 6.8 months | ~1,100 | ~6,350 | ~7,450 | 10.0 | M-02; M-03 |
| P3 Remaining CRM capability waves | low | 3.0 to 7.8 | 4.8 months | ~350 | ~7,650 | ~8,000 | 12.3 | M-04; M-05; M-06; M-07 |
| P3 Remaining CRM capability waves | base | 5.4 to 14.6 (Q5) | 9.2 months | ~550 | ~13,450 | ~14,000 | 12.2 | M-04; M-05; M-06; M-07 |
| P3 Remaining CRM capability waves | high | 12.0 to 36.1 (Q13) | 24.1 months | ~850 | ~24,200 | ~25,050 | 9.4 | M-04; M-05; M-06; M-07 |
| P4 Sandbox rehearsal, acceptance and handoff | low | 1.7 to 8.8 | 7.1 months | ~500 | ~1,750 | ~2,250 | 2.3 | M-08; M-09 |
| P4 Sandbox rehearsal, acceptance and handoff | base | 3.1 to 16.3 (Q6) | 13.2 months | ~750 | ~3,100 | ~3,850 | 2.3 | M-08; M-09 |
| P4 Sandbox rehearsal, acceptance and handoff | high | 6.8 to 39.2 (Q14) | 32.4 months | ~1,100 | ~5,750 | ~6,850 | 1.9 | M-08; M-09 |

**M-09 effort range, planning estimate:** ~15,450 to ~45,300 person-hours; base ~26,050.

**M-03 effort range, planning estimate:** ~5,200 to ~13,400 person-hours; base ~8,200.


| Phase | Scenario | Salesforce platform engineers hours / FTE | Data and integration engineers hours / FTE | Odoo CRM analysts hours / FTE | Parity and evidence engineers hours / FTE | Delivery and technical leads hours / FTE | Phase FTE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | low | ~600 / 3.4 | ~350 / 2.0 | ~850 / 4.8 | ~450 / 2.6 | ~300 / 1.7 | 14.5 |
| P2 | low | ~900 / 3.9 | ~600 / 2.6 | ~400 / 1.7 | ~500 / 2.2 | ~250 / 1.1 | 11.5 |
| P3 | low | ~2,500 / 3.8 | ~2,050 / 3.2 | ~1,350 / 2.1 | ~1,450 / 2.2 | ~650 / 1.0 | 12.3 |
| P4 | low | ~450 / 0.5 | ~650 / 0.7 | ~200 / 0.2 | ~600 / 0.6 | ~350 / 0.3 | 2.3 |
| P1 | base | ~900 / 3.1 | ~500 / 1.8 | ~1,300 / 4.5 | ~650 / 2.3 | ~500 / 1.7 | 13.4 |
| P2 | base | ~1,500 / 3.9 | ~950 / 2.4 | ~650 / 1.7 | ~850 / 2.2 | ~400 / 1.0 | 11.2 |
| P3 | base | ~4,350 / 3.8 | ~3,650 / 3.2 | ~2,400 / 2.1 | ~2,500 / 2.2 | ~1,100 / 0.9 | 12.2 |
| P4 | base | ~750 / 0.4 | ~1,150 / 0.7 | ~350 / 0.2 | ~1,000 / 0.6 | ~600 / 0.4 | 2.3 |
| P1 | high | ~1,350 / 2.4 | ~800 / 1.4 | ~2,000 / 3.5 | ~1,000 / 1.7 | ~800 / 1.4 | 10.4 |
| P2 | high | ~2,550 / 3.4 | ~1,650 / 2.2 | ~1,100 / 1.5 | ~1,500 / 2.0 | ~650 / 0.9 | 10.0 |
| P3 | high | ~7,800 / 2.9 | ~6,500 / 2.4 | ~4,250 / 1.6 | ~4,500 / 1.7 | ~2,000 / 0.8 | 9.4 |
| P4 | high | ~1,350 / 0.4 | ~2,050 / 0.6 | ~600 / 0.1 | ~1,800 / 0.5 | ~1,050 / 0.3 | 1.9 |


| Scenario | Productive hours per FTE-month | Average partner FTE | Concurrent peak FTE | Peak window | Cross-cutting FTE |
| --- | --- | --- | --- | --- | --- |
| low | 135 | 13.0 | 24.7 | Step 4 with cross-cutting | 1.9 |
| base | 125 | 12.8 | 16.6 | Step 4 with cross-cutting | 1.9 |
| high | 110 | 10.5 | 12.4 | Step 2 with cross-cutting | 1.6 |

**Worked P1, base.** Minimum provision starts at 150 hours and rounds to ~150. Governance and mobilization contribute ~250 fixed hours.

Scope-scaled cells add ~3,450 hours. Total: ~400 fixed plus ~3,450 scope-scaled equals ~3,850 person-hours.

The P1 staffing calculation uses 2.3 months and 125 productive hours per FTE-month. The result is 13.4 FTE.

## With Blitzy phase sizing and cycle arithmetic

Blitzy person-hours include only human decisions, integration, review, rework, evidence and governance. Autonomous build cycles consume elapsed time, not partner hours.

Each ready task occupies one lane for its scheduling weight times provisional cycle length. A lane releases only when that task finishes.

The customer decision wait is identical by step. Neither roadmap books it as delivery effort.


| Phase | Scenario | Months from notice | Phase duration | Fixed hours | Scope-scaled hours | Person-hours | FTE | Milestones |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P1 Discovery and target design | low | 0.0 to 1.2 | 1.2 months (5.2 weeks) | ~150 | ~1,300 | ~1,450 | 9.0 | M-01 |
| P1 Discovery and target design | base | 0.0 to 2.5 | 2.5 months (10.9 weeks) | ~250 | ~2,250 | ~2,500 | 8.0 | M-01 |
| P1 Discovery and target design | high | 0.0 to 6.6 | 6.6 months | ~400 | ~3,750 | ~4,150 | 5.7 | M-01 |
| P2 Salesforce foundation and lead conversion | low | 1.2 to 2.4 | 1.2 months (5.2 weeks) | ~300 | ~1,250 | ~1,550 | 9.6 | M-02; M-03 |
| P2 Salesforce foundation and lead conversion | base | 2.5 to 5.0 | 2.5 months (10.9 weeks) | ~450 | ~2,000 | ~2,450 | 7.8 | M-02; M-03 |
| P2 Salesforce foundation and lead conversion | high | 6.6 to 13.7 (Q5) | 7.1 months | ~800 | ~3,650 | ~4,450 | 5.7 | M-02; M-03 |
| P3 Remaining CRM capability waves | low | 2.4 to 5.3 | 2.9 months (12.6 weeks) | ~250 | ~3,900 | ~4,150 | 10.6 | M-04; M-05; M-06; M-07 |
| P3 Remaining CRM capability waves | base | 5.0 to 12.8 (Q5) | 7.8 months | ~400 | ~7,400 | ~7,800 | 8.0 | M-04; M-05; M-06; M-07 |
| P3 Remaining CRM capability waves | high | 13.7 to 39.8 (Q14) | 26.1 months | ~600 | ~14,450 | ~15,050 | 5.2 | M-04; M-05; M-06; M-07 |
| P4 Sandbox rehearsal, acceptance and handoff | low | 1.5 to 6.2 | 4.7 months | ~350 | ~950 | ~1,300 | 2.0 | M-08; M-09 |
| P4 Sandbox rehearsal, acceptance and handoff | base | 3.0 to 14.3 (Q5) | 11.3 months | ~550 | ~1,700 | ~2,250 | 1.6 | M-08; M-09 |
| P4 Sandbox rehearsal, acceptance and handoff | high | 8.2 to 42.5 (Q15) | 34.3 months | ~750 | ~3,450 | ~4,200 | 1.1 | M-08; M-09 |

**M-09 effort range, planning estimate:** ~8,450 to ~27,850 person-hours; base ~15,000.

**M-03 effort range, planning estimate:** ~3,000 to ~8,600 person-hours; base ~4,950.


| Phase | Scenario | Salesforce platform engineers hours / FTE | Data and integration engineers hours / FTE | Odoo CRM analysts hours / FTE | Parity and evidence engineers hours / FTE | Delivery and technical leads hours / FTE | Phase FTE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | low | ~300 / 1.9 | ~200 / 1.2 | ~500 / 3.1 | ~250 / 1.6 | ~200 / 1.2 | 9.0 |
| P2 | low | ~500 / 3.1 | ~350 / 2.2 | ~250 / 1.5 | ~300 / 1.9 | ~150 / 0.9 | 9.6 |
| P3 | low | ~1,300 / 3.3 | ~1,050 / 2.7 | ~700 / 1.8 | ~750 / 1.9 | ~350 / 0.9 | 10.6 |
| P4 | low | ~250 / 0.4 | ~400 / 0.6 | ~100 / 0.2 | ~350 / 0.5 | ~200 / 0.3 | 2.0 |
| P1 | base | ~600 / 1.9 | ~350 / 1.1 | ~850 / 2.7 | ~400 / 1.3 | ~300 / 1.0 | 8.0 |
| P2 | base | ~850 / 2.7 | ~550 / 1.8 | ~350 / 1.1 | ~500 / 1.6 | ~200 / 0.6 | 7.8 |
| P3 | base | ~2,400 / 2.5 | ~2,050 / 2.1 | ~1,350 / 1.4 | ~1,400 / 1.4 | ~600 / 0.6 | 8.0 |
| P4 | base | ~450 / 0.3 | ~650 / 0.5 | ~200 / 0.1 | ~600 / 0.4 | ~350 / 0.3 | 1.6 |
| P1 | high | ~950 / 1.3 | ~550 / 0.8 | ~1,400 / 1.9 | ~700 / 1.0 | ~550 / 0.7 | 5.7 |
| P2 | high | ~1,500 / 1.9 | ~1,000 / 1.3 | ~650 / 0.8 | ~900 / 1.2 | ~400 / 0.5 | 5.7 |
| P3 | high | ~4,700 / 1.6 | ~3,900 / 1.4 | ~2,550 / 0.9 | ~2,700 / 0.9 | ~1,200 / 0.4 | 5.2 |
| P4 | high | ~850 / 0.2 | ~1,250 / 0.3 | ~350 / 0.1 | ~1,100 / 0.3 | ~650 / 0.2 | 1.1 |


| Scenario | Productive hours per FTE-month | Average partner FTE | Concurrent peak FTE | Peak window | Cross-cutting FTE |
| --- | --- | --- | --- | --- | --- |
| low | 135 | 10.1 | 15.0 | Step 4 with cross-cutting | 1.6 |
| base | 125 | 8.4 | 9.9 | Step 2 with cross-cutting | 1.3 |
| high | 110 | 6.0 | 7.2 | Step 2 with cross-cutting | 0.9 |

**Worked P1, base.** Minimum provision starts at 88 hours and rounds to ~100. Governance and mobilization contribute ~150 fixed hours.

Scope-scaled cells add ~2,250 hours. Total: ~250 fixed plus ~2,250 scope-scaled equals ~2,500 person-hours.

The P1 staffing calculation uses 2.5 months and 125 productive hours per FTE-month. The result is 8.0 FTE.

### Dependency and staffing method

Steps close in program order. Within a step, ready backlog items share lanes only after their predecessors close. Wave lanes use manifest prerequisites and inventory priority.

BL-021 follows the proof and precedes BL-022. BL-002 precedes BL-003 and BL-004. Access acceptance may precede the other first-pass cases.

Sample matching uses the loaded customer copy. BL-023 precedes write-back checks. BL-024 waits for sample evidence and reconciliation; its sign-off closes M-03.

FSR-01 and FR-005 approval and recorded Odoo form comparisons precede the proof. M-02 requires FSR-02 through FSR-04 decisions and all mandatory access checks.

Only eligible first-pass cases may defer under M-02. The planning graph books them in their listed steps. A deferral uses later capacity, not relaxed acceptance.

Each step takes the longest of its lane path, staffed effort and review queue. The entry and exit waits surround that span.

Staffed days use allocated hours divided by productive daily capacity. Review days use the review-and-rework share of scoped hours and available daily reviewer hours.

Review and rework are part of the cell hours, not added again. If capacity is limiting, all node offsets stretch proportionally within that step.

Only cross-cutting implementation overlaps phases. It starts at SM-02. Wave 1 starts after M-03; each subsequent wave waits for the previous milestone.

Full rehearsal starts after both M-07 and shared-work readiness. Cross-cutting closes at M-08. Handoff follows M-08.

Lead and opportunity authority transfers in the sandbox at M-04; customer authority waits for M-05. Confirmed intake changes at M-07; role membership waits for M-08.

The ownership and interim-provider ledger remains unchanged. Interfaces can reach their target form before the related data changes authority.

P4 spans SM-02 to M-09. Its phase average includes early cross-cutting and later closing effort. Overall elapsed time is M-09 from notice to proceed.

FTE means full-time equivalent. Divide role or phase hours by phase months and productive hours per FTE-month. Role tenths reconcile to the rounded phase figure.

Average staffing divides all delivery hours by M-09 elapsed months and productive hours. Peak staffing uses the busiest foreground gate window plus concurrent shared work.

The model stretches tasks to fit the separate delivery and review capacities. Both team envelopes and role allocations remain provisional, not staffing commitments.

### Range drivers and sensitivity

Each row changes a single assumption from low to high, holding every other input at base. Hours and finishes are separate effects.

| Approach | Assumption | Input ID | Low to high inputs | Change in M-09 hours | M-09 months |
| --- | --- | --- | --- | --- | --- |
| Without Blitzy | Wave behavior effort per rule | i_estate_build | 5 to 12 | +4,800 | 15.8 to 17.2 |
| Without Blitzy | Wave fit effort per rule | i_estate_fit | 2.5 to 6 | +2,400 | 15.8 to 17.1 |
| Without Blitzy | Wave work or build cycle length | i_wave_task_days | 7 to 17 | +0 | 15.5 to 19.0 |
| Without Blitzy | Share of scope hours for review and rework | i_review_share | 0.15 to 0.3 | +0 | 15.4 to 18.8 |
| Without Blitzy | Review availability | i_review_hours_day | 26 to 16 | +0 | 15.8 to 18.4 |
| Without Blitzy | Wave staffed capacity | i_p3_capacity | 33 to 24 | +0 | 16.3 to 16.3 |
| Without Blitzy | Productive hours per FTE-month | productive_hours | 135 to 110 | +0 | 16.2 to 16.6 |
| With Blitzy | Wave behavior effort per rule | b_estate_build | 2.3 to 6.5 | +2,900 | 13.6 to 15.5 |
| With Blitzy | Wave fit effort per rule | b_estate_fit | 1.4 to 4.4 | +2,100 | 13.5 to 15.4 |
| With Blitzy | Wave work or build cycle length | b_wave_task_days | 3 to 9 | +0 | 14.3 to 14.9 |
| With Blitzy | Share of scope hours for review and rework | b_review_share | 0.26 to 0.48 | +0 | 12.6 to 17.3 |
| With Blitzy | Review availability | b_review_hours_day | 27 to 14 | +0 | 12.7 to 18.2 |
| With Blitzy | Wave staffed capacity | b_p3_capacity | 23 to 15 | +0 | 14.3 to 14.3 |
| With Blitzy | Productive hours per FTE-month | productive_hours | 135 to 110 | +0 | 14.1 to 14.7 |

Pending `contacts`, `website_partnership` and `website_customer` carry decision effort only under DEC-01. Customer data remains in scope regardless.

INT-07 and INT-08 also carry decision effort only. M-03 requires accepted evidence if retained, or an approved retirement, never presumed approval.


| Conditional input | Incremental estimate if all named items are approved |
| --- | --- |
| candidate_module_build | If all 3 are approved, versus 16.3 months in base; low: +600 hours, M-09 16.3 months; base: +1,050 hours, M-09 16.3 months; high: +1,800 hours, M-09 16.4 months |
| candidate_module_review | If all 3 are approved, versus 14.3 months in base; low: +350 hours, M-09 14.6 months; base: +650 hours, M-09 14.8 months; high: +1,100 hours, M-09 15.2 months |
| candidate_interface_build | If all 2 are approved, versus 16.3 months in base; low: +250 hours, M-09 16.4 months; base: +400 hours, M-09 16.5 months; high: +700 hours, M-09 16.6 months |
| candidate_interface_review | If all 2 are approved, versus 14.3 months in base; low: +150 hours, M-09 14.4 months; base: +250 hours, M-09 14.5 months; high: +450 hours, M-09 14.7 months |

Conditional finish sensitivities affect the labor floor only. Additional dependencies for approved adaptations require replanning.

### Targets beside the model

Discovery and planning maps approximately to P1 because that phase includes the proof. Implementation runs from M-01 through M-09.

Staffing compares average delivery-team FTE across the full elapsed horizon. Ratios and differences describe modeled planning estimates, not measured savings.

| Scenario | Metric | Planning target | Modeled result | Gap from target |
| --- | --- | --- | --- | --- |
| low | P1 elapsed, Without / With | 5× | 1.08× | 3.92× below |
| low | P2 to P4 elapsed, Without / With | 5× | 1.50× | 3.50× below |
| low | Average staffing, With / Without | 0.25 | 0.78 | 0.53 above |
| base | P1 elapsed, Without / With | 5× | 0.92× | 4.08× below |
| base | P2 to P4 elapsed, Without / With | 5× | 1.19× | 3.81× below |
| base | Average staffing, With / Without | 0.25 | 0.66 | 0.41 above |
| high | P1 elapsed, Without / With | 5× | 0.79× | 4.21× below |
| high | P2 to P4 elapsed, Without / With | 5× | 0.95× | 4.05× below |
| high | Average staffing, With / Without | 0.25 | 0.57 | 0.32 above |

With Blitzy finishes later in the high scenario. Limited reviewer capacity and higher review and rework demand stretch the gate path.

### Reasonableness check

The Large traditional migration reference lists 12 to 16 weeks of discovery, 12 to 18 months of implementation and 34,500 to 57,000 partner person-hours.

It covers wider scope with no sandbox-only split. No like-for-like comparison is available. None of these figures calibrates an estimate.

The Project Guide estimates 492 hours complete and 24 hours remaining for producing the Blueprint documentation. Neither figure enters the migration estimate.

## Milestone finishes under each approach

Finishes are planning estimates in months from notice to proceed. Sequence steps are ordinal. The shared exit criteria are preserved in [the finish register](data/milestone-finishes.csv).

| Milestone | Step | Finish basis | Without low / base / high | With low / base / high |
| --- | --- | --- | --- | --- |
| M-01 | 1 | PC-001 provision, SM-01 and exit decision | 1.3 / 2.3 / 5.2 | 1.2 / 2.5 / 6.6 |
| M-02 | 2 | SM-02, SM-03, BL-021 and BL-022; eligible deferrals only | 2.2 / 4.0 / 8.1 | 1.9 / 3.6 / 9.6 |
| **M-03** | 3 | SM-06 after BL-024; all sample checks accepted or approved retirement | **3.0 / 5.4 / 12.0** | **2.4 / 5.0 / 13.7** |
| M-04 | 4 | After M-03; accepted Wave 1 dispositions and launch of sandbox lead authority | 4.1 / 8.6 / 21.2 | 3.4 / 7.9 / 23.6 |
| M-05 | 5 | After M-04; customer authority and DEC-01 dispositions | 5.5 / 10.8 / 25.4 | 4.1 / 9.3 / 28.2 |
| M-06 | 6 | After M-05; retained quotation boundary and handoff | 6.2 / 11.9 / 28.2 | 4.5 / 10.2 / 31.2 |
| M-07 | 7 | After M-06; channel use and acceptance | 7.8 / 14.6 / 36.1 | 5.3 / 12.8 / 39.8 |
| M-08 | 8 | After M-07 and SM-02-started cross-cutting readiness; full rehearsal | 8.3 / 15.5 / 37.7 | 5.8 / 13.6 / 41.1 |
| **M-09** | 9 | After M-08; exception closure and business acceptance | **8.8 / 16.3 / 39.2** | **6.2 / 14.3 / 42.5** |
| SM-01 | 1 | After BL-001 proof comparisons, before M-01 classification closes | 1.2 / 2.2 / 5.0 | 1.1 / 2.4 / 6.4 |
| SM-02 | 2 | After BL-002, BL-003 and BL-004; opens cross-cutting | 1.7 / 3.1 / 6.8 | 1.5 / 3.0 / 8.2 |
| SM-03 | 2 | Other first-pass cases recorded or validly deferred | 2.1 / 3.8 / 7.9 | 1.8 / 3.5 / 9.3 |
| SM-04 | 3 | Exception, partner and conditional behavior evidence or approved retirements | 2.7 / 5.0 / 10.7 | 2.2 / 4.4 / 12.3 |
| SM-05 | 3 | BL-023 before write-back and reconciliation | 2.8 / 5.0 / 11.0 | 2.3 / 4.6 / 12.7 |
| SM-06 | 3 | After SM-04, SM-05 and BL-024; closes M-03 | 3.0 / 5.4 / 12.0 | 2.4 / 5.0 / 13.7 |

### Base staffing windows

Step staffing averages include gate waits. Cross-cutting staffing is separate and contributes to peak wherever the windows overlap.

| Approach | Window | Start month | Finish month | Allocated hours | Average FTE |
| --- | --- | --- | --- | --- | --- |
| Without Blitzy | 1 | 0.0 | 2.3 | ~3,850 | 13.2 |
| Without Blitzy | 2 | 2.3 | 4.0 | ~2,143 | 10.4 |
| Without Blitzy | 3 | 4.0 | 5.4 | ~2,207 | 12.5 |
| Without Blitzy | 4 | 5.4 | 8.6 | ~5,801 | 14.7 |
| Without Blitzy | 5 | 8.6 | 10.8 | ~2,185 | 7.8 |
| Without Blitzy | 6 | 10.8 | 11.9 | ~1,365 | 10.2 |
| Without Blitzy | 7 | 11.9 | 14.6 | ~4,649 | 13.9 |
| Without Blitzy | 8 | 14.6 | 15.5 | ~372 | 3.1 |
| Without Blitzy | 9 | 15.5 | 16.3 | ~500 | 4.9 |
| Without Blitzy | Cross-cutting | 3.1 | 15.5 | ~2,978 | 1.9 |
| With Blitzy | 1 | 0.0 | 2.5 | ~2,500 | 8.0 |
| With Blitzy | 2 | 2.5 | 3.6 | ~1,214 | 8.6 |
| With Blitzy | 3 | 3.6 | 5.0 | ~1,236 | 7.4 |
| With Blitzy | 4 | 5.0 | 7.9 | ~3,162 | 8.6 |
| With Blitzy | 5 | 7.9 | 9.3 | ~1,256 | 7.2 |
| With Blitzy | 6 | 9.3 | 10.2 | ~764 | 7.1 |
| With Blitzy | 7 | 10.2 | 12.8 | ~2,618 | 8.1 |
| With Blitzy | 8 | 12.8 | 13.6 | ~253 | 2.5 |
| With Blitzy | 9 | 13.6 | 14.3 | ~338 | 3.8 |
| With Blitzy | Cross-cutting | 3.0 | 13.6 | ~1,659 | 1.3 |

## Workstream hours behind the person-hours table

Totals sum the rounded phase-and-kind cells from [workstream hours](data/workstream-hours.csv). Each cell names its benchmark formula. These are delivery-team person-hours only.

| Workstream | Coverage | Without low / base / high | With low / base / high |
| --- | --- | --- | --- |
| proof slice | Minimum sandbox proof and single-match behavior; excludes reusable setup and test execution. | ~200 / ~300 / ~500 | ~100 / ~150 / ~250 |
| sample first pass | Access and conversion foundation and first-pass behavior; not interfaces or loads. | ~1,000 / ~1,550 / ~2,500 | ~550 / ~850 / ~1,450 |
| sample remainder | Sample exceptions and reusable bridge base; not per-interface contracts or parity checks. | ~600 / ~1,050 / ~1,900 | ~300 / ~550 / ~1,100 |
| wave 1 | Lead and opportunity fit and build; excludes separate interface, parity and load work. | ~3,200 / ~5,400 / ~8,700 | ~1,600 / ~2,900 / ~5,200 |
| wave 2 | Customer and partner fit and build; three candidates are decision-only. | ~1,100 / ~1,850 / ~3,200 | ~500 / ~1,050 / ~1,950 |
| wave 3 | Quoting and connected behavior; excludes retained quoting implementation. | ~550 / ~900 / ~1,800 | ~250 / ~500 / ~1,050 |
| wave 4 | Confirmed integration domain behavior; interface contracts and adaptations are separately sized. | ~2,200 / ~3,600 / ~5,950 | ~1,050 / ~2,000 / ~3,550 |
| cross-cutting shared data and access | Shared data and access configuration and automation; excludes data tooling and separate verification. | ~1,500 / ~2,450 / ~4,200 | ~750 / ~1,350 / ~2,500 |
| interfaces | Contracts, adapters and temporary dependency handling; no repeated behavior work. | ~1,200 / ~1,850 / ~3,000 | ~700 / ~1,100 / ~1,800 |
| recording and expert input | Consultation and evidence coordination; not rule analysis or check execution. | ~250 / ~550 / ~1,350 | ~200 / ~400 / ~1,000 |
| technical governance | Mobilization, gate packets and handoff; customer decision time excluded. | ~650 / ~1,100 / ~1,650 | ~500 / ~750 / ~1,150 |
| automated parity review | Reusable harness, recorded comparisons and handoff indexing; not build or load tooling. | ~2,000 / ~3,250 / ~5,100 | ~1,300 / ~2,050 / ~3,450 |
| data tooling | Mapping, loads, rehearsal and reconciliation tools; not adapter or access implementation. | ~1,000 / ~2,200 / ~5,450 | ~650 / ~1,350 / ~3,400 |
| **M-09 total** | Add all distinct workstreams | ~15,450 / ~26,050 / ~45,300 | ~8,450 / ~15,000 / ~27,850 |

## First project's slice and pod arithmetic

The first project is the full lead-to-opportunity sample and reusable runtime through M-03. It includes P1 discovery, including later-wave fit work, plus P2.

M-01 is only the proposed proof. The minimum BL-001 provision is a provisional fixed input, separate from the reusable environment and runtime.

| Minimum proof provision | Low | Base | High |
| --- | --- | --- | --- |
| Without Blitzy | ~100 | ~150 | ~225 |
| With Blitzy | ~60 | ~88 | ~140 |


| First project through M-03 | Low | Base | High |
| --- | --- | --- | --- |
| Salesforce platform engineers | ~800 | ~1,450 | ~2,450 |
| Data and integration engineers | ~550 | ~900 | ~1,550 |
| Odoo CRM analysts | ~750 | ~1,200 | ~2,050 |
| Parity and evidence engineers | ~550 | ~900 | ~1,600 |
| Delivery and technical leads | ~350 | ~500 | ~950 |
| **With Blitzy total** | ~3,000 | ~4,950 | ~8,600 |
| **Without Blitzy same-scope total** | ~5,200 | ~8,200 | ~13,400 |

The first-5% allocation is to be verified (OQ-25). It needs approved package sizes, validated provision effort and an agreed denominator.

## Arithmetic check results

[Arithmetic checks](data/arithmetic-check.csv) distinguish unrun and partial comparisons from actual mismatches. No arithmetic mismatch was found in the supported basis checks.

| Check | Result | Evidence |
| --- | --- | --- |
| Size figures | FAIL | Partly run: All supported size figures reconcile. Model, field and relationship inventory is missing (OQ-35). |
| Benchmark phase hours | FAIL | Not run: PC-001 boundaries and same-scope benchmark hours per slice are missing (OQ-38). |
| Supplied phase basis | FAIL | Not run: No approved sandbox-only phase basis, overlaps or fixed hours were supplied (OQ-45). |
| Phase and workstream totals | PASS | Rebuilt 228 rounded workstream values and compared all printed phase and workstream amounts in both forms. |
| Verification pod | PASS | Pod rows match both forms; base roles are 1,450, 900, 1,200, 900 and 500 hours. |
| Phase FTE | PASS | Computed FTE from ledger hours and durations. Additive role tenths reconcile in Markdown and PDF. |
| Benchmark stage days | FAIL | Not run: Analysis, implementation, verification and total calendar days are missing (OQ-38). |
| Measured savings | FAIL | Not run: Matched benchmark effort and calendar records are missing (OQ-38). |
| Milestone publication agreement | PASS | Compared phase bounds, gate IDs, order, exact register exits and scenario finishes. The step grid retains steps 1 to 9 and the With Blitzy base M-09 finish. |
| Scenario order | PASS | Checked both approaches across all scenarios. |
| Approach and scenario roll-up | PASS | Compared columns separately for low, base and high. |
| Fixed and scope-scaled split | PASS | Checked assignment by each workstream and effort kind. |
| Role hours | PASS | Used largest remainder with ties in phase CSV column order. Pod role sums equal P1 plus P2. |
| FTE and peak staffing | PASS | Phase and role tenths match publication; basis peaks use the concurrent step envelope with cross-cutting. |
| Dependencies and overlap | PASS | Replayed named cell equations, staffed and review paths, gate waits and the longest-path join at M-08. |
| Target independence | PASS | Only numeric scope, measurements and explicit planning assumptions feed the model; workstream and phase ratios vary. |
| Modeled comparison and numeric publication | PASS | Compared each printed number by table, row and field; ratios and differences use the shared modeled scope and are not benchmark savings. |

## Questions for human judgment

Approvals belong to the customer evidence owners. No provisional value grants approval, verifies the proof or changes the domain order.

The Implementation plan names the decision owner of each DEC and OQ item. Other roles listed here supply input.

| Decision or missing input | Who decides or supplies it | Effect on effort or finish |
| --- | --- | --- |
| DEC-01; OQ-17, OQ-18, OQ-34: installed, custom or licensed add-ons; three candidate module dispositions | Sales Operations Manager; CRM System Administrator | Changes build and test scope or holds M-05. Candidate inclusion is a separate sensitivity. |
| DEC-02; OQ-19: retained-system boundaries and interim authority | Sales Order Process Owner; Integration Owner | Changes adapter and reconciliation effort. Quoting boundary approval gates M-06. |
| DEC-03; OQ-37: target differences and standard/custom fit | Catalog decision owners; Salesforce platform owner | Changes configuration, custom build and approved retirement obligations. |
| DEC-04; OQ-20, OQ-35, OQ-36: model, field and relationship inventory; scope, volumes, history, quality and load windows | CRM System Administrator; Customer Data Steward | Changes mapping and repeating loads. Full data rehearsal and reconciliation gate M-08. |
| DEC-05; OQ-21, OQ-28: channel use, provider readiness and INT-07 / INT-08 retention under FSR-19 / FSR-20 | Integration Owner; Marketing Operations Manager; relevant rule owners | Changes contract scope. M-03 and M-07 require decisions and accepted evidence. |
| DEC-06; OQ-26, OQ-33: approved PC-001 expectations and recorded Odoo baselines; equivalent company and access roles | Sales Operations Manager; Security and Access Owner | Blocks M-01 entry and access acceptance. Sign-off owners still approve outcomes and exceptions through M-09. |
| OQ-44: authorized Salesforce sandbox, equivalent role fixtures and controlled sample data | Salesforce platform owner; Security and Access Owner; Customer Data Steward | Blocks proof readiness and validates what provisioning must include. |
| OQ-25: provision evidence and first-5% allocation | Sales Operations Manager; Engineering leads | Validates the BL-001 provision and approved package-size denominator. Changes proof effort or approved proof scope. |
| OQ-38: exact PC-001 source file and line boundary | Transformation lead; Integrator engineering lead | Required for comparable benchmark size and slice equivalents. Rule citations do not define this boundary. |
| OQ-38: recorded analysis, implementation and verification times, total calendar time, and both workflows’ human hours including review and rework | Transformation lead; Integrator engineering lead | Required for empirical throughput and measured savings. No benchmark figure feeds this plan. |
| OQ-43: target implementation repository and branch | Salesforce repository owner | Establishes target entry and reproducible handoff. The documentation branch is not the target. |
| OQ-45: sandbox-only integrator phase spans and allowed overlaps; fixed and closing effort by approach | Delivery planning lead; Both engineering leads | Validates start-to-finish spans, delivery caps, fixed hours and closing effort. Gates stay unchanged. |
| OQ-46: parallel Blitzy capacity and provisional autonomous cycle lengths | Transformation lead | Changes the longest path through ready sample and wave tasks. No empirical sequence step length is available. |
| OQ-47: delivery reviewers, customer decision availability and rework | Delivery planning lead; Customer decision owners | Changes the review queue and gate waits. Customer effort is not counted as partner labor. |
| OQ-48: productive hours per FTE-month | Engineering resource manager | Changes feasible throughput and the FTE calculated for the same effort. |
| OQ-39: approved domain order | Sales Operations Manager | Only the customer can change the order. Until then, modeled finishes follow the delivered gates. |
