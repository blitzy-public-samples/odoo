# Schedule basis

## Benchmark inputs

[Benchmark inputs](data/benchmark.csv) records the known scope and the unavailable sizing inputs. The estate has 26 modules, 29 declared links and 730 catalog rules across 11 capabilities. The CRM access ledger has 34 rows. The first project covers 47 selected rules and 24 proposed backlog items. These are inventory and planning counts, not measures of code size or engineering throughput.

| Input | Present state |
| --- | --- |
| Estate and first-project source inventory | Lines, source files, models, fields and relationships are to be verified. |
| Benchmark slice | Slice definition and measured lines are to be verified. |
| Benchmark calendar days | The total and the analysis, implementation and verification stage durations are to be verified. |
| Benchmark person-hours | Integrator engineering hours and autonomous benchmark review hours for the same slice are to be verified. |
| Target | Salesforce Lightning; standard capabilities and declarative configuration first. Retained-system boundaries require approval. The target branch is to be verified. |
| Schedule inputs | No phase basis; pipeline count and sequence step length are to be verified. Staffing is not given; hours per full-time-equivalent month are to be verified. |

Both approaches cover the full in-scope CRM and schema through sandbox acceptance. They include source behavior and dependency analysis, target fit-gap, configuration and custom implementation, migration tooling, interface adaptation and parity verification. Production deployment, live cutover and hypercare are excluded from both. The integrator and autonomous approaches must close the same scope against the same gates and evidence.

## Slice-equivalent arithmetic

**1. Slice equivalents.** Divide the first project's recorded lines by the benchmark slice's recorded lines and round up. Subtract first-project lines from estate lines, divide the remainder by the same slice size and round up. If slice size is a range, divide by its upper bound for the minimum equivalent count and its lower bound for the maximum.

**Stop.** Estate, first-project and benchmark slice line counts are unavailable. First-project and remaining slice equivalents are to be verified. Rule counts and relative points cannot substitute for lines.

## Without Blitzy phase sizing

[Phase sizing](data/phase-sizing.csv) holds four rows for the integrator and four for the autonomous approach. P1 covers discovery, target design and the proof slice with its minimum provision through M-01. P2 covers the foundation and whole-sample completion through M-02 and M-03. P3 covers the four capability waves through M-04 to M-07. P4 covers cross-cutting closure, full rehearsal and handoff at M-08 and M-09.

**2. Phase person-hours.** For either approach, add fixed hours to the phase's slice equivalents multiplied by that approach's benchmark hours per slice. P2 carries the first-project slices; P3 carries the remaining slices. Fixed hours come from the phase basis and do not scale with slice count.

**Stop.** The phase basis supplies no fixed hours or integrator spans. Slice equivalents and integrator benchmark hours are also missing. Integrator phase hours and bounds remain to be verified.

## With Blitzy phase sizing and cycle arithmetic

**3. With Blitzy durations.** Pipeline the first-project slices. For the waves, divide remaining slice equivalents by the parallel pipeline count and round up; each cycle takes the benchmark's recorded calendar days. Follow the waves with the closing phase for automated parity and data tooling. The slice count, pipeline count, benchmark days and closing phase basis are missing; cycle count, range and finish are to be verified. Assisted phase hours also wait for fixed inputs and an assisted benchmark rate under step 2.

**4. Without Blitzy durations.** Use the integrator's phase-basis month spans, including overlaps, without scaling them by slices. Those spans are missing, so the durations are to be verified.

**5. Totals.** Add phase hours for each approach; first-project hours are P1 plus P2. Measure elapsed duration from the first start to the last finish without adding overlapping spans. Missing phase hours and bounds leave both totals and the first-project totals to be verified.

**6. Savings.** Subtract With Blitzy hours from Without Blitzy hours for like scope, per phase, major milestone and total. For first-project packages, multiply the first project's slice count by benchmark hours saved per slice. For elapsed compression, compare the two approaches at the same milestone. Use the rounded displayed baseline and comparison values for percentages. Matching hours, slice equivalents and milestone finishes are missing, so savings and percentages are to be verified.

**7. Supported values.** Derive totals and savings from their rows rather than entering totals separately. A missing source row or operand leaves every dependent result to be verified; it does not contribute zero. No additive total is computed from the unsized rows.

**8. Staffing, only if supplied.** For full-time equivalents (FTEs), divide hours by (months × hours per FTE-month) and round to a whole FTE. If a supplied count differs by more than 5%, retain the hours, use the computed count and report the difference in the pull request. Peak staffing is the largest sum across concurrent phases. Staffing and hours per FTE-month are not supplied. All eight internal `fte` cells are blank; the public schedule has no staffing figures or fields.

## Milestone finishes under each approach

**9. Finish checks.** For each approach independently, check that verified finishes rise in step order, fall within their phase bounds and agree wherever repeated. [Milestone finishes](data/milestone-finishes.csv) supplies one row per ID. The public milestone catalog and comparison list only program milestones; Implementation sequencing shows the sample milestones without finishes. Sequence steps are ordinal, not elapsed time. SM-02, SM-04 and SM-05 can close before the program milestone in their step. No verified finish or phase bound is available, so only IDs, steps and order reconcile now.

| ID | Step | Common gate evidence | With Blitzy | Without Blitzy |
| --- | --- | --- | --- | --- |
| M-01 | 1 | Record and compare all seven PC-001 checks in the sandbox. Classify every difference; no check may be deferred. | to be verified | to be verified |
| M-02 | 2 | Before M-02 closes, FSR-02, FSR-03 and FSR-04 must be decided and all 12 access checks in BL-002 to BL-004 must be accepted. BL-021 and BL-022 must also be ready. At closure, every other first-pass check is recorded or listed as a permitted move to step 3 under the [M-02 deferral rule](data/milestone-finishes.csv). | to be verified | to be verified |
| M-03 | 3 | Record each sample comparison or approve retirement of its rule; reconcile data and bridge; close at SM-06. | to be verified | to be verified |
| M-04 | 4 | Accept lead and opportunity requirements and reconcile their records. | to be verified | to be verified |
| M-05 | 5 | Reconcile customer records; reconcile partner access to the approved model. | to be verified | to be verified |
| M-06 | 6 | Accept the quotation handoff. | to be verified | to be verified |
| M-07 | 7 | Accept each confirmed channel. | to be verified | to be verified |
| M-08 | 8 | After M-07, accept reference data, access and automation and reconcile the full sandbox rehearsal. | to be verified | to be verified |
| M-09 | 9 | Each exception is resolved or formally accepted by its owner. Every in-scope capability has an approved disposition. The business signs off on the handoff based on sandbox evidence. | to be verified | to be verified |
| SM-01 | 1 | Record and compare the PC-001 sandbox outcomes against the Odoo form outcomes. | to be verified | to be verified |
| SM-02 | 2 | Accept all 12 access checks in BL-002 to BL-004. | to be verified | to be verified |
| SM-03 | 2 | Record each of the other 18 first-pass checks or list it for step 3 under the M-02 rule. | to be verified | to be verified |
| SM-04 | 3 | Record exception, partner and retained route checks or obtain approved retirements. | to be verified | to be verified |
| SM-05 | 3 | Reconcile sample records, relationships and interim bridge exchanges. | to be verified | to be verified |
| SM-06 | 3 | Accept the whole sample evidence under BL-024; closes M-03. | to be verified | to be verified |

Before comparing a check, decide its disposition, approve its expectation and record its Odoo outcome. A test can support an expectation but cannot replace the recorded outcome. At M-01, approve FSR-01 and FR-005 for assigned records without waiting for the unassigned-record decision in FSR-03. M-02 requires FSR-02 through FSR-04 decisions and all 12 access checks; only the other eligible first-pass checks may move for an undecided rule or missing Odoo outcome. M-04 waits for M-03. Cross-cutting starts when SM-02 closes at step 2 and closes at M-08 only after M-07.

**10. Units.** Measure elapsed time from notice to proceed, in weeks under three months and then months to one decimal. From 12 months, show the quarter beside the month. Do not use calendar dates. Display person-hours with `~`, rounded to the nearest 50 below 10,000 and the nearest 100 from 10,000. The step length is to be verified; do not convert the sequence to elapsed time.

**11. Evidence.** Treat the benchmark as a recorded result for its slice, not for the estate. Extrapolations are design intent. In the public evidence appendix, tag a provider-stated benchmark figure `INFERRED` unless its run record is in the repository. A missing benchmark figure stays a `NOT VERIFIED` open question. No benchmark result is available.

## Workstream hours behind the person-hours table

[Workstream hours](data/workstream-hours.csv) has 13 rows, all marked `sized=no`. Hours for both approaches remain to be verified in each row. The workstream total and its reconciliation to phase hours wait for sizing under both approaches. The three domain ranges also need the allocation under Questions for human judgment.

| Workstream | Missing input |
| --- | --- |
| Proof slice | Benchmark |
| Sample first pass | Benchmark |
| Sample remainder | Benchmark |
| Wave 1 | Benchmark |
| Wave 2 | Benchmark |
| Wave 3 | Benchmark |
| Wave 4 | Benchmark |
| Cross-cutting shared data and access | Benchmark |
| Interfaces | Benchmark and phase basis |
| Recording and expert input | Benchmark and phase basis |
| Technical governance | Benchmark and phase basis |
| Automated parity review | Benchmark |
| Data tooling | Benchmark and phase basis |

## First project's slice and pod arithmetic

The first project is the whole lead-to-opportunity conversion sample in `crm`, `website_crm_partner_assign` and `gamification_sale_crm`. It includes the reusable runtime and spans P1 plus P2 through M-03. PC-001 is the smaller proof at M-01, not the first project's finish.

The sample extrapolation uses the slice-equivalent count and the three benchmark stages: source behavior and dependency analysis, target configuration and custom implementation, then data reconciliation and parity verification. The slice count, stage durations and first-project package savings are to be verified.

The verification pod totals the hours of Salesforce platform engineers, data and integration engineers, Odoo CRM analysts, and parity and evidence engineers. That total must equal With Blitzy P1 plus P2. The same-scope integrator total also uses its P1 plus P2. Without role allocations, benchmark or phase basis, pod hours, both approach totals and finish week W are to be verified.

## Arithmetic check results

[Arithmetic check results](data/arithmetic-check.csv) records the nine checks below. No numeric mismatch was observed on the parts that could run.

| Check | Recorded state | Evidence and missing inputs |
| --- | --- | --- |
| Size figures | `FAIL` (`Partly run:`) | Available counts match the pinned inputs or owning tables. Estate and sample line and source-file counts, complete model and field counts, and the relationship inventory are missing. |
| Phase-hours formula | `FAIL` (`Not run:`) | Fixed hours from the phase basis, measured line counts, and benchmark hours per slice for both approaches are missing. |
| Phase-basis match | `FAIL` (`Not run:`) | No phase basis supplies fixed hours for both approaches or integrator starts and finishes with overlaps. |
| Phase and workstream totals | `FAIL` (`Not run:`) | The benchmark and phase basis needed to size the phase rows and all 13 workstreams under both approaches are missing. Unsized rows are not zero. |
| Pod reconciliation | `FAIL` (`Not run:`) | Pod role-hour allocations and the benchmark and phase basis to size With Blitzy P1 and P2 are missing. |
| FTE counts or absence | `PASS` | Staffing is not given. All eight internal `fte` cells are blank, and the four public schedule sections have no staffing figures or fields. |
| Benchmark stage-day sum | `FAIL` (`Not run:`) | No benchmark run record supplies the total calendar days and the three stage durations. |
| Savings and rounding | `FAIL` (`Not run:`) | Matched benchmark hours, verified phase and workstream hours, and verified milestone finishes are missing for both approaches. |
| Milestone finish order, bounds and agreement | `FAIL` (`Partly run:`) | The ledgers and public schedule agree on IDs, steps and order. Verified milestone finishes and phase bounds are missing for both approaches. |

## Questions for human judgment

| Input or decision needed | What waits for it | Who can supply it |
| --- | --- | --- |
| Verified estate and sample source lines, source files and model, field and relationship inventory | Source size reconciliation and first-project and remaining slice equivalents | CRM System Administrator |
| Benchmark run record: exact slice, recorded lines, three stage durations and total calendar days | Slice equivalents, duration check, assisted cycles and finish range | Transformation lead |
| Same-slice integrator engineering hours and autonomous review hours | Hours per slice, sized phase and workstream hours, and benchmark savings | Integrator engineering lead and Transformation lead |
| Phase basis: fixed hours for both approaches, integrator start and finish spans with overlaps, and assisted closing-phase basis | Phase totals, elapsed spans, workstream reconciliation and finish bounds | Delivery planning lead with both engineering leads |
| Parallel autonomous pipeline count and benchmark-backed sequence step length | Wave cycles and any elapsed-time labels for sequence steps | Transformation lead and Delivery planning lead |
| Per-role pod hours and supporting workstream allocations for the same scope | Pod and workstream reconciliation to phase totals | Delivery planning lead and the responsible engineering leads |
| Domain allocation of hours from the 13 workstreams for both approaches, including shared, interface and sample effort without double counting | Person-hour ranges for Lead and opportunity management, Integrations, and Shared data and access | Delivery planning lead |
| Staffing inputs and hours per FTE-month, if staffing is to be shown | FTE and peak overlap checks | Engineering resource manager |
| Target implementation branch | Repeatable target reference | Salesforce repository owner |
| Approved retained-system boundaries | Comparable scope | Sales Order Process Owner and Integration Owner |
| Which data do the migration and sandbox rehearsal include or exclude? | Migration and rehearsal scope, effort sizing, and reconciliation of record counts and relationships | Repository and migration owners |
| Verified phase bounds and finish evidence for each approach | Elapsed finishes by milestone, phase containment checks and compression at M-03 and M-09 | Delivery planning lead and milestone sign-off owners |
| Approved package sizes and provision effort for BL-001 | First-5% proof allocation; relative points alone do not verify it | Sales Operations Manager |

If a later schedule conflicts with the agreed IDs, steps, order or gates, retain the sequence and bring the conflict to the responsible owners. Record the decision needed here and in the pull request. Only the customer can change domain order. Revise the affected schedule assumptions rather than moving a gate to fit an elapsed target.
